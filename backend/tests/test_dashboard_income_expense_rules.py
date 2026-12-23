"""What the dashboard counts as the month's income and expenses.

A yield on an investment account is a return on money already in the
balance, not income (`is_investment_yield_row`). A refund on a credit card
nets against its purchases, as the card's bill does, instead of passing
as income.
"""
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import pytest

from app.core.app_clock import app_today
from app.models.account import Account
from app.models.transaction import Transaction
from app.services.dashboard_service import get_summary


async def _account(session, user, workspace, type_: str) -> Account:
    account = Account(
        id=uuid.uuid4(), user_id=user.id, workspace_id=workspace.id, name=type_, type=type_,
        balance=Decimal("0"), currency="BRL",
    )
    session.add(account)
    await session.commit()
    return account


async def _tx(session, account, amount: str, type_: str = "credit", **extra) -> None:
    session.add(Transaction(
        id=uuid.uuid4(), user_id=account.user_id, account_id=account.id,
        workspace_id=account.workspace_id,
        description="row", amount=Decimal(amount), amount_primary=Decimal(amount),
        date=app_today(), type=type_, source="sync", status=extra.pop("status", "posted"),
        currency="BRL", created_at=datetime.now(timezone.utc), **extra,
    ))
    await session.commit()


@pytest.mark.asyncio
async def test_monthly_income_leaves_out_investment_yields(session, test_user, test_workspace):
    investment = await _account(session, test_user, test_workspace, "investment")
    checking = await _account(session, test_user, test_workspace, "checking")

    await _tx(session, checking, "1000")                   # salary
    await _tx(session, investment, "5")                    # daily yield
    await _tx(session, investment, "7", raw_data={"categoryId": "03060000"})
    await _tx(session, investment, "3", type_="debit")     # fee: still an expense
    await _tx(session, investment, "9", status="pending")  # forecast yield

    summary = await get_summary(session, test_workspace.id, test_user.id)

    assert summary.monthly_income == pytest.approx(1000)
    assert summary.monthly_income_primary == pytest.approx(1000)
    assert summary.projected_income == pytest.approx(1000)
    assert summary.projected_income_primary == pytest.approx(1000)
    assert summary.monthly_expenses == pytest.approx(3)


@pytest.mark.asyncio
async def test_card_refunds_lower_expenses_instead_of_counting_as_income(
    session, test_user, test_workspace,
):
    """A refund on a card nets against its purchases, as the card's bill does."""
    card = await _account(session, test_user, test_workspace, "credit_card")
    checking = await _account(session, test_user, test_workspace, "checking")

    await _tx(session, checking, "1000")                   # salary
    await _tx(session, card, "300", type_="debit")         # purchase
    await _tx(session, card, "50")                         # refund
    await _tx(session, card, "200", type_="debit", status="pending")
    await _tx(session, card, "20", status="pending")       # pending refund
    await _tx(session, card, "300", transfer_pair_id=uuid.uuid4())  # bill payment

    summary = await get_summary(session, test_workspace.id, test_user.id)

    assert summary.monthly_income == pytest.approx(1000)
    assert summary.monthly_income_primary == pytest.approx(1000)
    assert summary.monthly_expenses == pytest.approx(250)
    assert summary.monthly_expenses_primary == pytest.approx(250)
    assert summary.projected_income_primary == pytest.approx(1000)
    assert summary.projected_expenses == pytest.approx(430)
    assert summary.projected_expenses_primary == pytest.approx(430)


@pytest.mark.asyncio
async def test_card_refunds_that_outweigh_purchases_net_below_zero(
    session, test_user, test_workspace,
):
    """Like the bill, which shows a credit balance: the sign is kept."""
    card = await _account(session, test_user, test_workspace, "credit_card")
    await _tx(session, card, "40", type_="debit")
    await _tx(session, card, "100")

    summary = await get_summary(session, test_workspace.id, test_user.id)

    assert summary.monthly_expenses == pytest.approx(-60)
    assert summary.monthly_expenses_primary == pytest.approx(-60)
    assert summary.monthly_income == 0
