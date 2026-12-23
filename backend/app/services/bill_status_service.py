"""Where each credit-card bill stands: its total, what paid it, what is left.

One source for every screen that asks whether a bill is paid (the card
page, the credit cards page) and for the balance forecast, which takes off
only what is still to pay.

A card's bills are the ones the provider sent plus, after the newest of
them, the cycles still to come, estimated from the card's close and due
days (as the credit cards page shows them). A bill is paid by what comes
into the card after it closes and before the next bill closes: a payment
made after the next close goes to that next bill, which by then carries
whatever was left of this one as its previous balance, as banks do.
"""
import calendar
import uuid
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.category import Category
from app.models.credit_card_bill import CreditCardBill
from app.models.transaction import Transaction
from app.services.credit_card_service import bill_closing_date, provider_bill_payments

# Cents of rounding between the bank's total and the payment.
PAID_TOLERANCE = Decimal("0.01")


def add_months(d: date, months: int) -> date:
    total = d.year * 12 + (d.month - 1) + months
    year, month = divmod(total, 12)
    return date(year, month + 1, min(d.day, calendar.monthrange(year, month + 1)[1]))


def clamp(year: int, month: int, day: int) -> date:
    return date(year, month, min(day, calendar.monthrange(year, month)[1]))


def close_date_for_bill(due: date, close_day: Optional[int]) -> date:
    """The last close day on or before the bill's due date."""
    if not close_day:
        return due
    same_month = clamp(due.year, due.month, close_day)
    if same_month <= due:
        return same_month
    prev = add_months(due.replace(day=1), -1)
    return clamp(prev.year, prev.month, close_day)


@dataclass
class BillWindow:
    start: date
    end: date
    due: Optional[date]
    bill_id: Optional[uuid.UUID]
    unbilled_only: bool


def bill_window_for_month(
    month_start: date,
    close_day: Optional[int],
    due_day: Optional[int],
    bills_asc: list[CreditCardBill],
) -> BillWindow:
    """The bill a card has due in a month, and the window that sums it.

    Mirrors ``billWindowForMonth`` on the frontend (credit cards page), so
    the amounts here are the ones shown there for each bill.
    """
    y, m = month_start.year, month_start.month
    for idx, bill in enumerate(bills_asc):
        if (bill.due_date.year, bill.due_date.month) == (y, m):
            prev = bills_asc[idx - 1] if idx > 0 else None
            start = prev.due_date + timedelta(days=1) if prev else bill.due_date - timedelta(days=45)
            return BillWindow(start, bill.due_date, bill.due_date, bill.id, False)
    if close_day:
        due = clamp(y, m, due_day) if due_day else None
        close = close_date_for_bill(due, close_day) if due else clamp(y, m, close_day)
        prev_month = add_months(close.replace(day=1), -1)
        start = clamp(prev_month.year, prev_month.month, close_day)
        newest = bills_asc[-1] if bills_asc else None
        unbilled = bool(newest) and start >= close_date_for_bill(newest.due_date, close_day)
        return BillWindow(start, close - timedelta(days=1), due, None, unbilled)
    last = calendar.monthrange(y, m)[1]
    due = clamp(y, m, due_day) if due_day else None
    return BillWindow(date(y, m, 1), date(y, m, last), due, None, False)


@dataclass
class BillStatus:
    due_date: date
    closing_date: Optional[date]
    # The provider's bill; None for a cycle it has not sent yet.
    bill: Optional[CreditCardBill]
    window: Optional[BillWindow]
    total: Decimal = Decimal("0")
    paid: Decimal = Decimal("0")

    @property
    def estimated(self) -> bool:
        return self.bill is None

    @property
    def remaining(self) -> Decimal:
        return max(self.total - self.paid, Decimal("0"))

    @property
    def is_paid(self) -> bool:
        """Paid once what came in covers the total. A bill with nothing to
        pay is not reported as paid."""
        return self.total > 0 and self.paid >= self.total - PAID_TOLERANCE


async def card_payments(
    session: AsyncSession, account_id: uuid.UUID, since: date,
) -> list[tuple[date, Decimal]]:
    """The card's own payment rows from ``since`` on, as (date, amount):
    credits that are one leg of a transfer, or that sit in a transfer-like
    category (a payment whose paying account is not connected)."""
    transfer_category_ids = select(Category.id).where(Category.treat_as_transfer == True)  # noqa: E712
    result = await session.execute(
        select(Transaction.date, Transaction.amount).where(
            Transaction.account_id == account_id,
            Transaction.type == "credit",
            Transaction.source != "opening_balance",
            Transaction.is_ignored == False,  # noqa: E712
            Transaction.date >= since,
            or_(
                Transaction.transfer_pair_id.is_not(None),
                Transaction.category_id.in_(transfer_category_ids),
            ),
        )
    )
    return [(row.date, abs(Decimal(row.amount))) for row in result.all()]


def assign_payments(
    statuses: list[BillStatus],
    ledger: list[tuple[date, Decimal]],
    reported: list[tuple[date, Decimal]],
) -> None:
    """Fill ``paid`` on bills sorted oldest first.

    Each bill takes the payments between its close and the next bill's
    close (the newest bill's window stays open). Two sources count, the
    card's rows and the payments the provider lists on its bills, and the
    larger sum wins, since either can miss a payment.
    """
    starts = [s.closing_date for s in statuses]

    def paid_in(payments, start, end) -> Decimal:
        return sum(
            (amount for when, amount in payments if when >= start and (end is None or when < end)),
            Decimal("0"),
        )

    for i, status in enumerate(statuses):
        start = starts[i]
        end = starts[i + 1] if i + 1 < len(starts) else None
        status.paid = max(paid_in(ledger, start, end), paid_in(reported, start, end))


async def card_bill_statuses(
    session: AsyncSession,
    card: Account,
    workspace_id: uuid.UUID,
    *,
    through: date,
    today: date,
    bills_asc: Optional[list[CreditCardBill]] = None,
    with_estimated_totals: bool = True,
) -> list[BillStatus]:
    """Every bill of ``card`` due up to ``through``, oldest first.

    The provider's bills, then the cycles after the newest of them (or from
    last month, for a card with no bills) estimated from the card's close
    and due days; a cycle with no due day is left out. Totals: the bank's
    total for a sent bill, and for an estimated one the amount the credit
    cards page shows (its purchases plus the installments still to come),
    unless ``with_estimated_totals`` is False and only the windows matter.
    """
    from app.services.account_service import get_account_summary

    if bills_asc is None:
        bills_asc = list((await session.execute(
            select(CreditCardBill)
            .where(CreditCardBill.account_id == card.id)
            .order_by(CreditCardBill.due_date)
        )).scalars().all())
    close_day = card.statement_close_day

    statuses: list[BillStatus] = []
    for i, bill in enumerate(bills_asc):
        closing = bill_closing_date(bill, close_day)
        if closing is None:
            closing = (
                bills_asc[i - 1].due_date + timedelta(days=1)
                if i > 0 else bill.due_date - timedelta(days=30)
            )
        statuses.append(BillStatus(
            due_date=bill.due_date, closing_date=closing, bill=bill, window=None,
            total=Decimal(bill.total_amount),
        ))

    month = (
        add_months(bills_asc[-1].due_date.replace(day=1), 1)
        if bills_asc else add_months(today.replace(day=1), -1)
    )
    while month <= through.replace(day=1):
        window = bill_window_for_month(month, close_day, card.payment_due_day, bills_asc)
        month = add_months(month, 1)
        if window.bill_id is not None or window.due is None:
            continue
        status = BillStatus(
            due_date=window.due, closing_date=window.end + timedelta(days=1),
            bill=None, window=window,
        )
        if with_estimated_totals:
            summary = await get_account_summary(
                session, card.id, workspace_id, window.start, window.end, None, window.unbilled_only,
            )
            amount = (summary or {}).get("projected_expenses")
            if amount is None:
                amount = (summary or {}).get("monthly_expenses") or 0
            status.total = Decimal(str(amount))
        statuses.append(status)

    if statuses:
        # Every status above gets a closing date; the due date only keeps
        # the type honest.
        since = statuses[0].closing_date or statuses[0].due_date
        ledger = await card_payments(session, card.id, since)
        assign_payments(statuses, ledger, provider_bill_payments(bills_asc))
    return statuses


def outstanding_bills(statuses: list[BillStatus], today: date) -> list[BillStatus]:
    """The bills the money in the accounts still has to pay, with what is
    left on each: every bill due after today, and the latest one already
    due if it is not fully paid (it is overdue; the ones before it have been
    rolled into it as its previous balance)."""
    past = [s for s in statuses if s.due_date <= today]
    upcoming = [s for s in statuses if s.due_date > today]
    out = [past[-1]] if past and past[-1].remaining > 0 else []
    return out + [s for s in upcoming if s.remaining > 0]
