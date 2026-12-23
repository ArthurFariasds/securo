"""A purchase moved onto a bill by hand belongs to that bill only.

Open and future cycles (`unbilled_only`) used to match the override, a due
date, against the cycle's purchase window. With close 30 / due 10 the Dec
bill is due 12-10, inside the Jan bill's 11-30 to 12-29 window, so a row
moved onto the Dec bill also showed on the Jan bill.
"""
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from unittest.mock import patch

import pytest

from app.models.account import Account
from app.models.transaction import Transaction
from app.services.account_service import get_account_summary
from app.services.transaction_service import get_transactions

DEC_CYCLE = (date(2026, 10, 30), date(2026, 11, 29))  # bill due 2026-12-10
JAN_CYCLE = (date(2026, 11, 30), date(2026, 12, 29))  # bill due 2027-01-10
TODAY = date(2026, 11, 21)


async def _card(session, user_id) -> Account:
    account = Account(
        id=uuid.uuid4(), user_id=user_id, name="Amex", type="credit_card",
        balance=Decimal("0"), currency="BRL",
        statement_close_day=30, payment_due_day=10,
    )
    session.add(account)
    await session.commit()
    await session.refresh(account)
    return account


async def _moved(session, account, override: date, amount="16.98") -> Transaction:
    tx = Transaction(
        id=uuid.uuid4(), user_id=account.user_id, account_id=account.id,
        description="ASSAI", amount=Decimal(amount), date=date(2026, 10, 28),
        effective_date=override, effective_bill_date=override,
        type="debit", source="sync", status="pending", currency="BRL",
        created_at=datetime.now(timezone.utc),
    )
    session.add(tx)
    await session.commit()
    return tx


async def _listed(session, workspace, user, account, window) -> set:
    txs, _, _ = await get_transactions(
        session, workspace.id, user.id, account_id=account.id,
        from_date=window[0], to_date=window[1], unbilled_only=True,
        statement_view=True, accounting_mode="cash",
    )
    return {t.id for t in txs}


async def _bill_total(session, workspace, account, window) -> float:
    summary = await get_account_summary(
        session, account.id, workspace.id, window[0], window[1], None, True,
    )
    assert summary is not None
    return summary["projected_expenses"]


@pytest.mark.asyncio
async def test_a_row_moved_onto_the_open_bill_stays_off_the_next_one(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    tx = await _moved(session, card, date(2026, 12, 10))

    with patch("app.services.transaction_service.app_today", return_value=TODAY), \
         patch("app.services.account_service.app_today", return_value=TODAY):
        assert tx.id in await _listed(session, test_workspace, test_user, card, DEC_CYCLE)
        assert tx.id not in await _listed(session, test_workspace, test_user, card, JAN_CYCLE)
        assert await _bill_total(session, test_workspace, card, DEC_CYCLE) == pytest.approx(16.98)
        assert await _bill_total(session, test_workspace, card, JAN_CYCLE) == pytest.approx(0)


@pytest.mark.asyncio
async def test_a_row_moved_onto_a_future_bill_shows_there_and_on_the_open_one(session, test_user, test_workspace):
    """Issue #162: the cycle open today still catches overrides past it, so
    they stay on screen. The future bill they name lists them too, and no
    other future bill does."""
    card = await _card(session, test_user.id)
    tx = await _moved(session, card, date(2027, 1, 10))
    feb_cycle = (date(2026, 12, 30), date(2027, 1, 29))

    with patch("app.services.transaction_service.app_today", return_value=TODAY), \
         patch("app.services.account_service.app_today", return_value=TODAY):
        assert tx.id in await _listed(session, test_workspace, test_user, card, DEC_CYCLE)
        assert tx.id in await _listed(session, test_workspace, test_user, card, JAN_CYCLE)
        assert tx.id not in await _listed(session, test_workspace, test_user, card, feb_cycle)
        assert await _bill_total(session, test_workspace, card, feb_cycle) == pytest.approx(0)
