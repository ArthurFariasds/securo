"""The dashboard's balance-over-time chart: money in the accounts, month by month.

The balance is the money sitting in the spending accounts (checking,
savings, wallets...). Credit cards are not netted against it: a card's
spending leaves the accounts only when its bill is due, so the forecast
takes each bill off in the month it is due. Investment accounts stay out
entirely.

Past months show the real balance at each month end. The current month
shows today's balance and where it should end the month. From there the
forecast walks forward with:

- recurring rules on the accounts (transfer-like ones excluded, so a
  scheduled bill payment never counts twice with the bill itself);
- transactions already booked on the accounts for a future date;
- what is still to pay on each card bill (see ``bill_status_service``):
  every bill due after today less what already paid it, so a bill paid
  early is not taken off twice, and the latest bill already due if it is
  not fully paid, taken off this month. A bill the bank has not sent yet
  is valued as on the credit cards page: its purchases plus the
  installments still to come (see ``installment_projection_service``).
"""
import calendar
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_clock import app_today
from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction
from app.services.bill_status_service import add_months, card_bill_statuses, outstanding_bills
from app.services.fx_rate_service import convert

INVESTMENT_ACCOUNT_TYPE = "investment"


_add_months = add_months


def _month_label(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


async def get_balance_over_time(
    session: AsyncSession,
    workspace_id: uuid.UUID,
    currency: str,
    center: Optional[date] = None,
    span: int = 6,
    account_ids: Optional[list[uuid.UUID]] = None,
) -> list[dict]:
    """One point per month, ``span`` months each side of ``center``.

    Months before the current one carry ``actual`` (the balance at month
    end); months after it carry ``projected``; the current month carries
    both (today's balance and where the month should end). The window
    follows the month the dashboard is showing, so it may lie wholly in
    the past or wholly in the future.
    """
    from app.services.dashboard_service import _balance_at, _get_recurring_projections

    today = app_today()
    first_of_month = today.replace(day=1)
    center = (center or today).replace(day=1)
    window_start = _add_months(center, -span)
    window_end_month = _add_months(center, span)
    months = [_add_months(window_start, i) for i in range(2 * span + 1)]

    # The forecast walks from today, so it must reach the window's last month.
    last_month = max(window_end_month, first_of_month)
    end = last_month.replace(day=calendar.monthrange(last_month.year, last_month.month)[1])
    forecast_months = (last_month.year - first_of_month.year) * 12 + last_month.month - first_of_month.month

    stmt = select(Account).where(
        Account.workspace_id == workspace_id,
        Account.type != INVESTMENT_ACCOUNT_TYPE,
    )
    if account_ids is not None:
        stmt = stmt.where(Account.id.in_(account_ids))
    accounts = list((await session.execute(stmt)).scalars().all())
    cash_ids = [a.id for a in accounts if a.type != "credit_card"]
    cards = [a for a in accounts if a.type == "credit_card" and not a.is_closed]

    async def to_primary(amount: Decimal, ccy: str) -> float:
        if ccy == currency:
            return float(amount)
        converted, _ = await convert(session, amount, ccy, currency)
        return float(converted)

    async def balance_at(cutoff: date) -> float:
        return await _balance_at(
            session, workspace_id, cutoff, primary_currency_hint=currency, account_ids=cash_ids,
        )

    points: dict[str, dict] = {}
    for month_start in months:
        if month_start >= first_of_month:
            continue
        month_end = month_start.replace(day=calendar.monthrange(month_start.year, month_start.month)[1])
        points[_month_label(month_start)] = {
            "month": _month_label(month_start),
            "actual": round(await balance_at(month_end), 2),
            "projected": None,
        }

    if window_end_month < first_of_month:
        return [points[_month_label(m)] for m in months]

    # Net movement expected in each month, from tomorrow on.
    flows: dict[str, float] = {}

    def add_flow(d: date, amount: float) -> None:
        if today < d <= end:
            flows[_month_label(d)] = flows.get(_month_label(d), 0.0) + amount

    for proj in await _get_recurring_projections(
        session, workspace_id, today + timedelta(days=1), end + timedelta(days=1), cash_ids,
    ):
        amount = await to_primary(Decimal(str(proj["amount"])), proj["currency"])
        add_flow(proj["date"], amount if proj["type"] == "credit" else -amount)

    if cash_ids:
        booked = await session.execute(
            select(Transaction)
            .outerjoin(Category, Transaction.category_id == Category.id)
            .where(
                Transaction.account_id.in_(cash_ids),
                Transaction.date > today,
                Transaction.date <= end,
                Transaction.source != "opening_balance",
                Transaction.is_ignored == False,  # noqa: E712
                or_(Transaction.category_id.is_(None), Category.is_ignored.is_not(True)),
                or_(Transaction.category_id.is_(None), Category.treat_as_transfer.is_not(True)),
            )
        )
        for tx in booked.scalars().all():
            if tx.amount_primary is not None and tx.currency != currency:
                amount = abs(float(tx.amount_primary))
            else:
                amount = abs(await to_primary(Decimal(str(tx.amount)), tx.currency))
            add_flow(tx.date, amount if tx.type == "credit" else -amount)

    # Each bill comes off for what is still to pay on it: a bill paid early
    # already left the accounts, and one overdue still has to. An overdue
    # bill comes off this month.
    overdue = 0.0
    for card in cards:
        statuses = await card_bill_statuses(session, card, workspace_id, through=end, today=today)
        for status in outstanding_bills(statuses, today):
            amount = -await to_primary(status.remaining, card.currency)
            if status.due_date <= today:
                overdue += amount
            else:
                add_flow(status.due_date, amount)

    today_balance = round(await balance_at(today), 2)
    running = today_balance + overdue
    for offset in range(0, forecast_months + 1):
        label = _month_label(_add_months(first_of_month, offset))
        running += flows.get(label, 0.0)
        points[label] = {
            "month": label,
            "actual": today_balance if offset == 0 else None,
            "projected": round(running, 2),
        }
    return [points[_month_label(m)] for m in months]
