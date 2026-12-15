"""The dashboard's balance-over-time chart: money in the accounts, with
card bills taken off in the month they are due."""
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from unittest.mock import patch

import pytest

from app.models.account import Account
from app.models.credit_card_bill import CreditCardBill
from app.models.transaction import Transaction
from app.services.balance_over_time_service import get_balance_over_time

TODAY = date(2026, 11, 21)


async def _account(session, user_id, type_: str, **extra) -> Account:
    account = Account(
        id=uuid.uuid4(), user_id=user_id, name=type_, type=type_,
        balance=Decimal("0"), currency="BRL", **extra,
    )
    session.add(account)
    await session.commit()
    return account


async def _tx(session, account, amount: str, on: date, type_: str = "credit") -> None:
    session.add(Transaction(
        id=uuid.uuid4(), user_id=account.user_id, account_id=account.id,
        description="tx", amount=Decimal(amount), date=on,
        type=type_, source="manual", status="posted", currency="BRL",
        created_at=datetime.now(timezone.utc),
    ))
    await session.commit()


async def _points(session, workspace, **kwargs) -> dict:
    with patch("app.services.balance_over_time_service.app_today", return_value=TODAY), \
         patch("app.services.dashboard_service.app_today", return_value=TODAY), \
         patch("app.services.account_service.app_today", return_value=TODAY):
        points = await get_balance_over_time(session, workspace.id, "BRL", **kwargs)
    return {p["month"]: p for p in points}


@pytest.mark.asyncio
async def test_card_bills_leave_the_balance_on_their_due_month(session, test_user, test_workspace):
    checking = await _account(session, test_user.id, "checking")
    await _tx(session, checking, "500", date(2026, 10, 15))
    investment = await _account(session, test_user.id, "investment")
    await _tx(session, investment, "9000", date(2026, 10, 15))
    card = await _account(
        session, test_user.id, "credit_card", statement_close_day=30, payment_due_day=10,
    )
    # Closes 11-30, so it is on the bill due 2026-12-10.
    await _tx(session, card, "200", date(2026, 11, 5), type_="debit")

    by_month = await _points(session, test_workspace, center=TODAY, span=2)

    # Only the money in the accounts: no investment, no card debt.
    assert by_month["2026-09"]["actual"] == 0
    assert by_month["2026-10"]["actual"] == pytest.approx(500)
    assert by_month["2026-11"]["actual"] == pytest.approx(500)
    assert by_month["2026-11"]["projected"] == pytest.approx(500)
    # The bill comes off when it is due.
    assert by_month["2026-12"]["projected"] == pytest.approx(300)
    assert by_month["2027-01"]["projected"] == pytest.approx(300)
    assert list(by_month) == ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01"]


@pytest.mark.asyncio
async def test_the_window_follows_the_month_being_viewed(session, test_user, test_workspace):
    checking = await _account(session, test_user.id, "checking")
    await _tx(session, checking, "500", date(2026, 3, 15))

    past = await _points(session, test_workspace, center=date(2026, 5, 1), span=1)
    future = await _points(session, test_workspace, center=date(2027, 5, 1), span=1)

    assert list(past) == ["2026-04", "2026-05", "2026-06"]
    assert all(p["projected"] is None and p["actual"] == pytest.approx(500) for p in past.values())
    assert list(future) == ["2027-04", "2027-05", "2027-06"]
    assert all(p["actual"] is None and p["projected"] == pytest.approx(500) for p in future.values())


@pytest.mark.asyncio
async def test_a_collection_of_only_investments_shows_nothing(session, test_user, test_workspace):
    investment = await _account(session, test_user.id, "investment")
    await _tx(session, investment, "9000", date(2026, 10, 15))

    by_month = await _points(
        session, test_workspace, center=TODAY, span=1, account_ids=[investment.id],
    )

    assert all((p["actual"] or 0) == 0 and (p["projected"] or 0) == 0 for p in by_month.values())


# --- Bills come off for what is still to pay on them ------------------------
#
# The card closes on the 15th and its bills are due on the 1st. Today is
# 2026-11-21: the bill due 2026-12-01 closed on 11-15 and can be paid now.


async def _card_with_bill(session, user_id, due: date, total: str, closing: date):
    card = await _account(
        session, user_id, "credit_card", statement_close_day=15, payment_due_day=1,
    )
    session.add(CreditCardBill(
        user_id=user_id, account_id=card.id, external_id=str(uuid.uuid4()),
        due_date=due, total_amount=Decimal(total), currency="BRL",
        raw_data={"billClosingDate": f"{closing.isoformat()}T00:00:00.000Z"},
        created_at=datetime.now(timezone.utc), updated_at=datetime.now(timezone.utc),
    ))
    await session.commit()
    return card


async def _payment(session, card, amount: str, on: date) -> None:
    """A payment into the card: one leg of a transfer from an account."""
    session.add(Transaction(
        id=uuid.uuid4(), user_id=card.user_id, account_id=card.id,
        description="Pagamento recebido", amount=Decimal(amount), date=on,
        type="credit", source="manual", status="posted", currency="BRL",
        transfer_pair_id=uuid.uuid4(), created_at=datetime.now(timezone.utc),
    ))
    await session.commit()


async def _checking_with(session, user_id, amount: str) -> None:
    checking = await _account(session, user_id, "checking")
    await _tx(session, checking, amount, date(2026, 10, 1))


@pytest.mark.asyncio
async def test_a_bill_paid_before_its_due_date_is_not_taken_off_again(
    session, test_user, test_workspace,
):
    """The money already left the accounts when it was paid."""
    await _checking_with(session, test_user.id, "1000")
    card = await _card_with_bill(session, test_user.id, date(2026, 12, 1), "200", date(2026, 11, 15))
    await _payment(session, card, "200", date(2026, 11, 20))

    by_month = await _points(session, test_workspace, center=TODAY, span=1)

    assert by_month["2026-12"]["projected"] == pytest.approx(1000)


@pytest.mark.asyncio
async def test_a_partly_paid_bill_takes_off_what_is_left(session, test_user, test_workspace):
    await _checking_with(session, test_user.id, "1000")
    card = await _card_with_bill(session, test_user.id, date(2026, 12, 1), "200", date(2026, 11, 15))
    await _payment(session, card, "50", date(2026, 11, 20))

    by_month = await _points(session, test_workspace, center=TODAY, span=1)

    assert by_month["2026-12"]["projected"] == pytest.approx(850)


@pytest.mark.asyncio
async def test_an_unpaid_bill_past_its_due_date_still_comes_off_this_month(
    session, test_user, test_workspace,
):
    """Due 11-10, not paid: still owed, so it stays in the forecast instead
    of dropping out the day after it was due."""
    await _checking_with(session, test_user.id, "1000")
    await _card_with_bill(session, test_user.id, date(2026, 11, 10), "300", date(2026, 10, 15))

    by_month = await _points(session, test_workspace, center=TODAY, span=1)

    assert by_month["2026-11"]["actual"] == pytest.approx(1000)
    assert by_month["2026-11"]["projected"] == pytest.approx(700)
    assert by_month["2026-12"]["projected"] == pytest.approx(700)


@pytest.mark.asyncio
async def test_a_paid_bill_past_its_due_date_comes_off_nothing(session, test_user, test_workspace):
    await _checking_with(session, test_user.id, "1000")
    card = await _card_with_bill(session, test_user.id, date(2026, 11, 10), "300", date(2026, 10, 15))
    await _payment(session, card, "300", date(2026, 11, 9))

    by_month = await _points(session, test_workspace, center=TODAY, span=1)

    assert by_month["2026-11"]["projected"] == pytest.approx(1000)


@pytest.mark.asyncio
async def test_a_bill_the_bank_has_not_sent_counts_its_payment_too(
    session, test_user, test_workspace,
):
    """The bank sent the bill due 11-01 only. The one due 12-01 (closed
    11-15) is estimated from the card's purchases, and its payment on 11-20
    pays it, not the bill before."""
    await _checking_with(session, test_user.id, "1000")
    card = await _card_with_bill(session, test_user.id, date(2026, 11, 1), "100", date(2026, 10, 15))
    await _payment(session, card, "100", date(2026, 10, 25))
    await _tx(session, card, "250", date(2026, 11, 3), type_="debit")
    await _payment(session, card, "250", date(2026, 11, 20))

    by_month = await _points(session, test_workspace, center=TODAY, span=1)

    assert by_month["2026-11"]["projected"] == pytest.approx(1000)
    assert by_month["2026-12"]["projected"] == pytest.approx(1000)
