"""Transaction lists can leave out what investment accounts earn.

A yield account posts a credit every day, which drowns the transactions
page and the dashboard's period list. Deposits and withdrawals are
transfers and stay, as does everything on other accounts.
"""
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest

from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction
from app.services.transaction_service import get_transactions


async def _account(session, user, workspace, type_: str) -> Account:
    account = Account(
        id=uuid.uuid4(), user_id=user.id, workspace_id=workspace.id, name=type_, type=type_,
        balance=Decimal("0"), currency="BRL",
    )
    session.add(account)
    await session.commit()
    return account


async def _tx(session, account, description: str, type_: str = "credit", **extra) -> Transaction:
    tx = Transaction(
        id=uuid.uuid4(), user_id=account.user_id, account_id=account.id,
        description=description, amount=Decimal("10"), date=date(2026, 11, 10),
        type=type_, source=extra.pop("source", "sync"), status="posted", currency="BRL",
        created_at=datetime.now(timezone.utc), **extra,
    )
    session.add(tx)
    await session.commit()
    return tx


@pytest.mark.asyncio
async def test_lists_can_leave_out_investment_yields(session, test_user, test_workspace):
    transfers = Category(
        id=uuid.uuid4(), user_id=test_user.id, workspace_id=test_workspace.id,
        name="Investimentos", treat_as_transfer=True,
    )
    session.add(transfers)
    await session.commit()
    investment = await _account(session, test_user, test_workspace, "investment")
    checking = await _account(session, test_user, test_workspace, "checking")

    await _tx(session, investment, "Rendimento")
    await _tx(session, investment, "Rendimento in a transfer category", category_id=transfers.id,
              raw_data={"categoryId": "03060000"})
    await _tx(session, investment, "Saldo inicial", source="opening_balance")
    await _tx(session, investment, "PIX recebido (paired)", transfer_pair_id=uuid.uuid4())
    await _tx(session, investment, "PIX recebido (transfer category)", category_id=transfers.id)
    await _tx(session, investment, "PIX enviado", type_="debit")
    await _tx(session, checking, "RENTAB. on checking")

    rows, _, _ = await get_transactions(
        session, test_workspace.id, test_user.id,
        include_opening_balance=True, exclude_investment_yield=True,
    )
    shown = {t.description for t in rows}

    assert shown == {
        "Saldo inicial", "PIX recebido (paired)", "PIX recebido (transfer category)",
        "PIX enviado", "RENTAB. on checking",
    }

    everything, _, _ = await get_transactions(
        session, test_workspace.id, test_user.id, include_opening_balance=True,
    )
    assert len(everything) == 7
