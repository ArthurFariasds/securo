"""Accounts the user marked as investments, valued like holdings.

An account whose type is "investment" (for example a payment account that
pays a daily yield, switched from "checking" by hand) is part of the
portfolio: its balance counts toward the invested total and its yield is
its return. It stays an Account, so its balance is already part of net
worth; callers only use these numbers to show it next to the Assets.

The yield is every posted movement that is not money moving in or out:
the same transfer rule the reports use (paired transfers and
``treat_as_transfer`` categories), plus the opening balance. What remains
in an investment account is what it earned, net of fees.
"""
import uuid
from datetime import date
from decimal import Decimal
from typing import Any, Optional

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_clock import app_today
from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction
from app.services._query_filters import is_not_transfer
from app.services.dashboard_service import (
    _account_balance_at,
    _get_open_accounts,
    _signed_balance_expr,
)
from app.services.fx_rate_service import convert, convert_or_none

INVESTMENT_ACCOUNT_TYPE = "investment"


def _counts_in_balance():
    """Rows that move the account balance (same rule as `_account_balance_at`)."""
    return [
        Transaction.status == "posted",
        Transaction.is_ignored == False,  # noqa: E712
        or_(Transaction.category_id.is_(None), Category.is_ignored == False),  # noqa: E712
    ]


async def get_investment_accounts(
    session: AsyncSession,
    workspace_id: uuid.UUID,
    account_ids: Optional[list[uuid.UUID]] = None,
) -> list[Account]:
    accounts = await _get_open_accounts(session, workspace_id, account_ids)
    return sorted(
        (a for a in accounts if a.type == INVESTMENT_ACCOUNT_TYPE),
        key=lambda a: (a.display_name or a.name).lower(),
    )


async def _account_yield(session: AsyncSession, account: Account, as_of: date) -> float:
    result = await session.scalar(
        select(func.coalesce(func.sum(_signed_balance_expr(account.currency)), 0))
        .outerjoin(Category, Transaction.category_id == Category.id)
        .where(
            Transaction.account_id == account.id,
            Transaction.date <= as_of,
            Transaction.source != "opening_balance",
            is_not_transfer(Transaction.category_id),
            *_counts_in_balance(),
        )
    )
    return float(result or 0)


async def list_investment_account_holdings(
    session: AsyncSession,
    workspace_id: uuid.UUID,
    primary_currency: str,
    account_ids: Optional[list[uuid.UUID]] = None,
) -> list[dict[str, Any]]:
    """One holding-like row per investment account: balance, yield, cost."""
    today = app_today()
    rows: list[dict[str, Any]] = []
    for account in await get_investment_accounts(session, workspace_id, account_ids):
        balance = round(await _account_balance_at(session, account, today), 2)
        gain = round(await _account_yield(session, account, today), 2)
        # Left NULL when no FX rate exists, like an Asset (issue #574).
        if account.currency == primary_currency:
            balance_primary: Optional[float] = None
        else:
            converted, _ = await convert_or_none(
                session, Decimal(str(balance)), account.currency, primary_currency
            )
            balance_primary = float(converted) if converted is not None else None
        rows.append({
            "id": account.id,
            "name": account.display_name or account.name,
            "currency": account.currency,
            "current_value": balance,
            "current_value_primary": balance_primary,
            "gain_loss": gain,
            "total_invested": round(balance - gain, 2),
            "connection_id": account.connection_id,
        })
    return rows


async def get_investment_account_values_at(
    session: AsyncSession,
    workspace_id: uuid.UUID,
    as_of_date: date,
    primary_currency: str,
    account_ids: Optional[list[uuid.UUID]] = None,
) -> tuple[dict[str, float], float]:
    """(per_currency_totals, primary_total), shaped like `get_asset_values_at`."""
    totals: dict[str, float] = {}
    primary_total = 0.0
    for account in await get_investment_accounts(session, workspace_id, account_ids):
        amount = await _account_balance_at(session, account, as_of_date)
        if not amount:
            continue
        totals[account.currency] = totals.get(account.currency, 0.0) + amount
        converted, _ = await convert(
            session, Decimal(str(amount)), account.currency, primary_currency, as_of_date
        )
        primary_total += float(converted)
    return totals, primary_total


async def get_investment_account_series(
    session: AsyncSession, account: Account
) -> list[tuple[date, float]]:
    """End-of-day balance on every day the account moved, oldest first.

    Walks back from today's balance so a connected account keeps matching
    the provider's number at the end of the series.
    """
    today = app_today()
    result = await session.execute(
        select(Transaction.date, func.sum(_signed_balance_expr(account.currency)))
        .outerjoin(Category, Transaction.category_id == Category.id)
        .where(
            Transaction.account_id == account.id,
            Transaction.date <= today,
            *_counts_in_balance(),
        )
        .group_by(Transaction.date)
        .order_by(Transaction.date.desc())
    )
    current = await _account_balance_at(session, account, today)
    balance = current
    series: list[tuple[date, float]] = []
    for tx_date, delta in result.all():
        series.append((tx_date, round(balance, 2)))
        balance -= float(delta or 0)
    series.reverse()
    if not series or series[-1][0] != today:
        series.append((today, round(current, 2)))
    return series
