"""Forecast the installments of a card purchase the bank has not sent yet.

Some connectors (XP through Open Finance, for one) only send a parcel once
it lands on a bill, so a 5x purchase shows up one parcel at a time and the
upcoming bills look smaller than they will be. This module fills that gap
with *virtual* rows: nothing is written to the database. Each series is
read from the parcels already on the account, and every later parcel that
is missing is projected onto the bills that follow the newest known one.

A projection disappears on its own once the real parcel arrives, because
the series' newest known parcel moves forward with it.

Only credit-card accounts are projected. Manual series already hold every
parcel (see `create_installment_series`), so they never project anything.
"""
from __future__ import annotations

import calendar
import re
import uuid
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.account import Account
from app.models.credit_card_bill import CreditCardBill
from app.models.transaction import Transaction
from app.services._query_filters import counts_on_bill
from app.services.loan_schedule import add_months


@dataclass(frozen=True)
class ProjectedInstallment:
    # Stable across requests, so the UI can key rows on it.
    id: str
    account_id: uuid.UUID
    source_transaction_id: uuid.UUID
    description: str
    # In the account's currency, like a bill total.
    amount: Decimal
    currency: str
    # The day the bank would date the parcel (the purchase day N-1 months on)
    # and the due date of the bill it is expected on.
    date: date
    effective_date: date
    installment_number: int
    total_installments: int
    installment_total_amount: Optional[Decimal]
    installment_purchase_date: Optional[date]
    category_id: Optional[uuid.UUID]
    category_name: Optional[str]
    category_icon: Optional[str]
    category_color: Optional[str]


# The "03/12" a bank appends to a parcel's description changes every month.
_PARCEL_SUFFIX = re.compile(r"\s*\d{1,2}\s*/\s*\d{1,2}\s*$")


def _series_key(tx: Transaction) -> tuple:
    """What ties the parcels of one purchase together.

    Pluggy sends the purchase date, parcel count and total on every parcel,
    which identifies the series without the description. Some connectors
    leave the purchase date out, and then the description (minus the parcel
    suffix) stands in for it."""
    if tx.installment_series_id is not None:
        return ("series", tx.installment_series_id)
    if tx.installment_purchase_date is not None:
        return (
            "purchase",
            tx.installment_purchase_date,
            tx.total_installments,
            tx.installment_total_amount,
        )
    description = _PARCEL_SUFFIX.sub("", (tx.description or "").strip()).lower()
    return ("description", description, tx.total_installments)


def _with_day(d: date, day: int) -> date:
    return d.replace(day=min(day, calendar.monthrange(d.year, d.month)[1]))


async def project_missing_installments(
    session: AsyncSession, account: Account,
) -> list[ProjectedInstallment]:
    """Every parcel still to come on `account` that the bank has not sent."""
    if account.type != "credit_card":
        return []

    rows = (await session.execute(
        select(Transaction)
        .options(selectinload(Transaction.category))
        .where(
            Transaction.account_id == account.id,
            Transaction.type == "debit",
            Transaction.installment_number.is_not(None),
            Transaction.total_installments.is_not(None),
            Transaction.source != "opening_balance",
            counts_on_bill(),
        )
    )).scalars().all()
    if not rows:
        return []

    # A parcel due on or before the newest bill the bank has already issued
    # would have come with that bill, so only later bills get projections.
    newest_bill_due = (await session.execute(
        select(func.max(CreditCardBill.due_date)).where(
            CreditCardBill.account_id == account.id,
        )
    )).scalar()

    # The newest parcel of each series, with its number and count (the
    # query only returns rows that have both).
    latest: dict[tuple, tuple[Transaction, int, int]] = {}
    for tx in rows:
        if tx.installment_number is None or tx.total_installments is None:
            continue
        key = _series_key(tx)
        current = latest.get(key)
        if current is None or tx.installment_number > current[1]:
            latest[key] = (tx, tx.installment_number, tx.total_installments)

    projections: list[ProjectedInstallment] = []
    for tx, installment_number, total_installments in latest.values():
        if installment_number >= total_installments:
            continue
        amount = (
            tx.amount if tx.currency == account.currency
            else (tx.amount_primary if tx.amount_primary is not None else tx.amount)
        )
        base_due = tx.effective_bill_date or tx.effective_date or tx.date
        category = tx.category
        for number in range(installment_number + 1, total_installments + 1):
            step = number - installment_number
            due = add_months(base_due, step)
            if account.payment_due_day:
                due = _with_day(due, account.payment_due_day)
            if newest_bill_due is not None and due <= newest_bill_due:
                continue
            projections.append(ProjectedInstallment(
                id=f"installment-{tx.id}-{number}",
                account_id=account.id,
                source_transaction_id=tx.id,
                description=_PARCEL_SUFFIX.sub("", tx.description or "").strip() or tx.description,
                amount=Decimal(str(amount)),
                currency=account.currency,
                date=add_months(tx.date, step),
                effective_date=due,
                installment_number=number,
                total_installments=total_installments,
                installment_total_amount=tx.installment_total_amount,
                installment_purchase_date=tx.installment_purchase_date,
                category_id=tx.category_id,
                category_name=category.name if category else None,
                category_icon=category.icon if category else None,
                category_color=category.color if category else None,
            ))
    projections.sort(key=lambda p: (p.date, p.description))
    return projections


def in_window(
    projection: ProjectedInstallment,
    date_from: Optional[date],
    date_to: Optional[date],
    bill_due: Optional[date],
) -> bool:
    """Whether a projection belongs to the window a bill view asked for.

    A view anchored on a real bill takes the parcels expected on that
    bill's month, since the bank names a bill after its due month and
    shifts the exact day around weekends. Any other window buckets by date,
    the way it buckets the real rows."""
    if bill_due is not None:
        return (projection.effective_date.year, projection.effective_date.month) == (
            bill_due.year, bill_due.month,
        )
    if date_from is not None and projection.date < date_from:
        return False
    if date_to is not None and projection.date > date_to:
        return False
    return True


async def projections_for_window(
    session: AsyncSession,
    account: Account,
    date_from: Optional[date],
    date_to: Optional[date],
    bill_id: Optional[uuid.UUID],
) -> list[ProjectedInstallment]:
    """The projections a summary or list over this window should include."""
    projections = await project_missing_installments(session, account)
    if not projections:
        return []
    bill_due = None
    if bill_id is not None:
        bill = await session.get(CreditCardBill, bill_id)
        if bill is None or bill.account_id != account.id:
            return []
        bill_due = bill.due_date
    return [p for p in projections if in_window(p, date_from, date_to, bill_due)]


def _report_date(
    projection: ProjectedInstallment, source: Transaction, accounting_mode: str,
) -> date:
    """The day a projection is bucketed on in period aggregations.

    Mirrors `reporting_date_col`: a hand-set bill on the source parcel wins
    in either mode (its later parcels follow that bill), then the bill's due
    date in accrual mode or the purchase day in cash mode."""
    if source.effective_bill_date is not None or accounting_mode == "accrual":
        return projection.effective_date
    return projection.date


async def projections_for_period(
    session: AsyncSession,
    workspace_id: uuid.UUID,
    range_start: date,
    range_end: date,
    accounting_mode: str,
    account_ids: Optional[list[uuid.UUID]] = None,
) -> list[tuple[ProjectedInstallment, Transaction]]:
    """Projections of every open card in the workspace for `[start, end)`.

    Each comes with the parcel it was projected from, loaded with its
    category and category lines, so dashboard aggregations can apply the
    same P/L and split rules they apply to real rows."""
    if account_ids is not None and len(account_ids) == 0:
        return []
    stmt = select(Account).where(
        Account.workspace_id == workspace_id,
        Account.type == "credit_card",
        Account.is_closed == False,  # noqa: E712
    )
    if account_ids:
        stmt = stmt.where(Account.id.in_(account_ids))
    accounts = (await session.execute(stmt)).scalars().all()

    projections: list[ProjectedInstallment] = []
    for account in accounts:
        projections.extend(await project_missing_installments(session, account))
    if not projections:
        return []

    source_ids = {p.source_transaction_id for p in projections}
    sources = {
        tx.id: tx
        for tx in (await session.execute(
            select(Transaction)
            .options(selectinload(Transaction.category))
            .where(Transaction.id.in_(source_ids))
        )).scalars().all()
    }
    result: list[tuple[ProjectedInstallment, Transaction]] = []
    for projection in projections:
        source = sources.get(projection.source_transaction_id)
        if source is None:
            continue
        bucket = _report_date(projection, source, accounting_mode)
        if range_start <= bucket < range_end:
            result.append((projection, source))
    return result
