"""The transactions page's Income and Expense filters leave out transfers.

Transfers between the user's own accounts have a filter of their own, so
`income` and `expense` mean credits and debits that are not transfers:
neither a matched pair nor in a transfer-like category. `credit` and
`debit` still mean every row of that direction.
"""
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest

from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction
from app.services.transaction_service import get_transactions


async def _tx(session, account, description: str, type_: str, **extra) -> None:
    session.add(Transaction(
        id=uuid.uuid4(), user_id=account.user_id, account_id=account.id,
        description=description, amount=Decimal("10"), date=date(2026, 11, 10),
        type=type_, source="manual", status="posted", currency="BRL",
        created_at=datetime.now(timezone.utc), **extra,
    ))
    await session.commit()


@pytest.mark.asyncio
async def test_income_and_expense_leave_out_transfers(session, test_user, test_workspace):
    account = Account(
        id=uuid.uuid4(), user_id=test_user.id, workspace_id=test_workspace.id,
        name="Checking", type="checking", balance=Decimal("0"), currency="BRL",
    )
    salary = Category(id=uuid.uuid4(), user_id=test_user.id, workspace_id=test_workspace.id, name="Salário")
    moves = Category(
        id=uuid.uuid4(), user_id=test_user.id, workspace_id=test_workspace.id,
        name="Transferências", treat_as_transfer=True,
    )
    session.add_all([account, salary, moves])
    await session.commit()

    await _tx(session, account, "Salary", "credit", category_id=salary.id)
    await _tx(session, account, "Uncategorized credit", "credit")
    await _tx(session, account, "Pix from my other bank", "credit", transfer_pair_id=uuid.uuid4())
    await _tx(session, account, "Pix in a transfer category", "credit", category_id=moves.id)
    await _tx(session, account, "Groceries", "debit")
    await _tx(session, account, "Pix to my other bank", "debit", transfer_pair_id=uuid.uuid4())

    async def shown(txn_type: str) -> set[str]:
        rows, _, _ = await get_transactions(session, test_workspace.id, test_user.id, txn_type=txn_type)
        return {t.description for t in rows}

    assert await shown("income") == {"Salary", "Uncategorized credit"}
    assert await shown("expense") == {"Groceries"}
    assert len(await shown("credit")) == 4
