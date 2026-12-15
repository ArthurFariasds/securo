"""Accounts retyped as "investment" show up on the portfolio.

Scenario: a payment account that pays a daily yield, synced as checking and
switched to investment by hand. Its balance joins the invested total and its
yield (every movement that is not money moving in or out) is its return.
"""
import uuid
from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_clock import app_today
from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction
from app.services.asset_service import get_portfolio_trend
from app.services.dashboard_service import get_summary
from app.services.investment_account_service import list_investment_account_holdings


async def _yield_account(session: AsyncSession, user, account_type: str = "investment") -> Account:
    today = app_today()
    account = Account(
        id=uuid.uuid4(), user_id=user.id, name="Conta remunerada",
        type=account_type, balance=Decimal("0"), currency="BRL",
    )
    checking = Account(
        id=uuid.uuid4(), user_id=user.id, name="Corrente",
        type="checking", balance=Decimal("0"), currency="BRL",
    )
    moving = Category(id=uuid.uuid4(), user_id=user.id, name="Transferências", treat_as_transfer=True)
    session.add_all([account, checking, moving])
    await session.flush()

    def tx(acc, description, amount, days_ago, type_="credit", **kw):
        return Transaction(
            id=uuid.uuid4(), user_id=user.id, account_id=acc.id, description=description,
            amount=Decimal(amount), date=today - timedelta(days=days_ago), type=type_,
            currency="BRL", status="posted", source=kw.pop("source", "sync"), **kw,
        )

    out_id, in_id = uuid.uuid4(), uuid.uuid4()
    session.add_all([
        tx(account, "Saldo inicial", "1000.00", 10, source="opening_balance"),
        tx(checking, "Saldo inicial", "600.00", 10, source="opening_balance"),
        # A paired transfer in from checking: a contribution, not a return.
        Transaction(
            id=out_id, user_id=user.id, account_id=checking.id, description="PIX enviado",
            amount=Decimal("500.00"), date=today - timedelta(days=5), type="debit",
            currency="BRL", status="posted", source="sync", transfer_pair_id=in_id,
        ),
        Transaction(
            id=in_id, user_id=user.id, account_id=account.id, description="PIX recebido",
            amount=Decimal("500.00"), date=today - timedelta(days=5), type="credit",
            currency="BRL", status="posted", source="sync", transfer_pair_id=out_id,
        ),
        # A one-sided deposit in a transfer-like category: also a contribution.
        tx(account, "PIX recebido", "100.00", 4, category_id=moving.id),
        # The daily yield.
        tx(account, "Rendimento de Conta de Pagamento", "2.00", 2),
        tx(account, "Rendimento de Conta de Pagamento", "3.00", 1),
    ])
    await session.commit()
    return account


@pytest.mark.asyncio
async def test_holding_reports_balance_and_yield(session: AsyncSession, test_user, test_workspace):
    account = await _yield_account(session, test_user)

    [holding] = await list_investment_account_holdings(session, test_workspace.id, "BRL")

    assert holding["id"] == account.id
    assert holding["current_value"] == 1605.00
    assert holding["gain_loss"] == 5.00
    assert holding["total_invested"] == 1600.00


@pytest.mark.asyncio
async def test_other_account_types_are_not_holdings(session: AsyncSession, test_user, test_workspace):
    await _yield_account(session, test_user, account_type="checking")

    assert await list_investment_account_holdings(session, test_workspace.id, "BRL") == []


@pytest.mark.asyncio
async def test_portfolio_trend_includes_the_account(session: AsyncSession, test_user, test_workspace):
    account = await _yield_account(session, test_user)

    result = await get_portfolio_trend(session, test_workspace.id, test_user.id)

    [meta] = result["assets"]
    assert meta["id"] == str(account.id)
    assert meta["account_id"] == str(account.id)
    assert result["total"] == 1605.00
    by_date = {row["date"]: row[str(account.id)] for row in result["trend"]}
    assert by_date[(app_today() - timedelta(days=10)).isoformat()] == 1000.00
    assert by_date[(app_today() - timedelta(days=2)).isoformat()] == 1602.00


@pytest.mark.asyncio
async def test_dashboard_counts_the_account_as_invested_once(
    session: AsyncSession, test_user, test_workspace
):
    await _yield_account(session, test_user)

    summary = await get_summary(session, test_workspace.id, test_user.id)

    assert summary.assets_value_primary == 1605.00
    # Checking (600 - 500) plus the investment account, not counted twice.
    assert summary.total_balance_primary == 1705.00
