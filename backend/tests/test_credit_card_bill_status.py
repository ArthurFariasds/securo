"""Paid state of credit-card bills, and payments made on a bill's close day.

A bill is paid by what comes into the card between its close and the next
bill's close. Banks shift the close around weekends, so the provider's own
closing date wins over the account's close day: with the close set to the
25th and the bill closed on the 24th, paying it on the 24th used to take its
whole total off as an "intermediate payment", and the bill read as empty.
"""

import uuid
from collections.abc import Sequence
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.credit_card_bill import CreditCardBill
from app.models.transaction import Transaction
from app.services.account_service import (
    get_account_summary,
    get_credit_card_bill_statuses,
    get_credit_card_bills_with_status,
)


async def _card(session: AsyncSession, user_id) -> Account:
    account = Account(
        id=uuid.uuid4(), user_id=user_id, name="Card", type="credit_card",
        balance=Decimal("0"), currency="BRL",
        statement_close_day=25, payment_due_day=1,
    )
    session.add(account)
    await session.commit()
    await session.refresh(account)
    return account


async def _bill(
    session: AsyncSession, user_id, account_id, due: date, total: str,
    *, closing: date | None = None, payments: Sequence[tuple[date, str]] = (),
) -> CreditCardBill:
    raw = {"payments": [
        {"id": str(uuid.uuid4()), "paymentDate": f"{d.isoformat()}T00:00:00.000Z", "amount": float(a)}
        for d, a in payments
    ]}
    if closing is not None:
        raw["billClosingDate"] = f"{closing.isoformat()}T00:00:00.000Z"
    bill = CreditCardBill(
        user_id=user_id, account_id=account_id, external_id=str(uuid.uuid4()),
        due_date=due, total_amount=Decimal(total), currency="BRL", raw_data=raw,
        created_at=datetime.now(timezone.utc), updated_at=datetime.now(timezone.utc),
    )
    session.add(bill)
    await session.commit()
    return bill


async def _txn(
    session: AsyncSession, user_id, account_id, amount: str, txn_type: str, when: date,
    *, paired: bool = False, bill_id=None,
) -> Transaction:
    txn = Transaction(
        id=uuid.uuid4(), user_id=user_id, account_id=account_id,
        description=f"{txn_type} {amount}", amount=Decimal(amount), date=when,
        type=txn_type, source="manual", status="posted", currency="BRL",
        transfer_pair_id=uuid.uuid4() if paired else None, bill_id=bill_id,
        created_at=datetime.now(timezone.utc),
    )
    session.add(txn)
    await session.commit()
    return txn


@pytest.mark.asyncio
async def test_payment_on_provider_close_day_does_not_empty_the_bill(
    session: AsyncSession, test_user, test_workspace,
):
    """The bill closed on the 24th (provider), the account says the 25th.
    The payment on the 24th pays this bill, so its total stays."""
    account = await _card(session, test_user.id)
    await _bill(session, test_user.id, account.id, date(2025, 11, 3), "10", closing=date(2025, 10, 25))
    bill = await _bill(session, test_user.id, account.id, date(2025, 12, 1), "44.99", closing=date(2025, 11, 24))
    await _txn(session, test_user.id, account.id, "44.99", "debit", date(2025, 10, 31), bill_id=bill.id)
    await _txn(session, test_user.id, account.id, "44.99", "credit", date(2025, 11, 24), paired=True)

    summary = await get_account_summary(
        session, account.id, test_workspace.id,
        date(2025, 10, 25), date(2025, 11, 24), bill_id=bill.id,
    )
    assert summary is not None
    assert summary["monthly_expenses"] == pytest.approx(44.99)
    assert summary["projected_expenses"] == pytest.approx(44.99)


@pytest.mark.asyncio
async def test_payment_before_close_still_nets_the_bill(
    session: AsyncSession, test_user, test_workspace,
):
    """Without a provider close the bill closes on the account's close day,
    so a payment the day before is inside the cycle and nets its total, as
    before (issue #668)."""
    account = await _card(session, test_user.id)
    bill = await _bill(session, test_user.id, account.id, date(2025, 12, 1), "100")
    await _txn(session, test_user.id, account.id, "100", "debit", date(2025, 10, 31), bill_id=bill.id)
    await _txn(session, test_user.id, account.id, "40", "credit", date(2025, 11, 24), paired=True)

    summary = await get_account_summary(
        session, account.id, test_workspace.id,
        date(2025, 10, 25), date(2025, 11, 24), bill_id=bill.id,
    )
    assert summary is not None
    assert summary["monthly_expenses"] == pytest.approx(60.0)


@pytest.mark.asyncio
async def test_bill_is_paid_by_payments_between_its_close_and_the_next(
    session: AsyncSession, test_user, test_workspace,
):
    account = await _card(session, test_user.id)
    november = await _bill(session, test_user.id, account.id, date(2025, 11, 3), "100", closing=date(2025, 10, 25))
    december = await _bill(session, test_user.id, account.id, date(2025, 12, 1), "200", closing=date(2025, 11, 24))
    january = await _bill(session, test_user.id, account.id, date(2026, 1, 1), "300", closing=date(2025, 12, 24))
    # Pays November, after it closed.
    await _txn(session, test_user.id, account.id, "100", "credit", date(2025, 10, 28), paired=True)
    # Pays December on its close day.
    await _txn(session, test_user.id, account.id, "200", "credit", date(2025, 11, 24), paired=True)
    # A refund is not a payment.
    await _txn(session, test_user.id, account.id, "999", "credit", date(2025, 11, 30))

    bills = await get_credit_card_bills_with_status(session, account.id, test_workspace.id)
    assert bills is not None
    by_id = {b["id"]: b for b in bills}
    assert [b["id"] for b in bills] == [january.id, december.id, november.id]

    assert by_id[november.id]["is_paid"] is True
    assert by_id[november.id]["paid_amount"] == pytest.approx(100.0)
    assert by_id[december.id]["is_paid"] is True
    assert by_id[december.id]["paid_amount"] == pytest.approx(200.0)
    assert by_id[december.id]["closing_date"] == date(2025, 11, 24)
    assert by_id[january.id]["is_paid"] is False
    assert by_id[january.id]["paid_amount"] == pytest.approx(0.0)


@pytest.mark.asyncio
async def test_bill_paid_from_provider_payments_counted_once(
    session: AsyncSession, test_user, test_workspace,
):
    """The provider lists a payment the card's rows miss (the paying account
    is not connected), and repeats it on two bills under different ids."""
    account = await _card(session, test_user.id)
    payment = (date(2025, 11, 26), "200")
    await _bill(session, test_user.id, account.id, date(2025, 12, 1), "200",
                closing=date(2025, 11, 24), payments=[payment])
    later = await _bill(session, test_user.id, account.id, date(2026, 1, 1), "50",
                        closing=date(2025, 12, 24), payments=[payment])

    bills = await get_credit_card_bills_with_status(session, account.id, test_workspace.id)
    assert bills is not None
    december = next(b for b in bills if b["due_date"] == date(2025, 12, 1))
    assert december["is_paid"] is True
    assert december["paid_amount"] == pytest.approx(200.0)
    # Made before the January bill closed, so it pays December only.
    january = next(b for b in bills if b["id"] == later.id)
    assert january["is_paid"] is False


@pytest.mark.asyncio
async def test_bill_with_nothing_to_pay_is_not_reported_paid(
    session: AsyncSession, test_user, test_workspace,
):
    account = await _card(session, test_user.id)
    await _bill(session, test_user.id, account.id, date(2025, 12, 1), "0", closing=date(2025, 11, 24))

    bills = await get_credit_card_bills_with_status(session, account.id, test_workspace.id)
    assert bills is not None
    assert bills[0]["is_paid"] is False


@pytest.mark.asyncio
async def test_statuses_cover_the_bill_the_bank_has_not_sent(
    session: AsyncSession, test_user, test_workspace,
):
    """The bank sent the bill due 12-01 only. The next one (closing 12-25,
    the account's close day) is estimated, and a payment after that close
    pays it instead of the bill the bank sent."""
    from unittest.mock import patch

    account = await _card(session, test_user.id)
    sent = await _bill(session, test_user.id, account.id, date(2025, 12, 1), "100", closing=date(2025, 11, 24))
    await _txn(session, test_user.id, account.id, "100", "debit", date(2025, 11, 5), bill_id=sent.id)
    await _txn(session, test_user.id, account.id, "100", "credit", date(2025, 11, 28), paired=True)
    await _txn(session, test_user.id, account.id, "80", "debit", date(2025, 12, 3))
    await _txn(session, test_user.id, account.id, "80", "credit", date(2025, 12, 27), paired=True)

    with patch("app.services.account_service.app_today", return_value=date(2025, 12, 28)):
        statuses = await get_credit_card_bill_statuses(session, account.id, test_workspace.id)
        bills = await get_credit_card_bills_with_status(session, account.id, test_workspace.id)

    assert statuses is not None and bills is not None
    first, estimated = statuses[0], statuses[1]
    assert first["bill_id"] == sent.id and first["is_paid"] is True
    assert first["paid_amount"] == pytest.approx(100.0)
    assert estimated["estimated"] is True and estimated["bill_id"] is None
    assert estimated["due_date"] == date(2026, 1, 1)
    assert estimated["closing_date"] == date(2025, 12, 25)
    assert estimated["total_amount"] == pytest.approx(80.0)
    assert estimated["is_paid"] is True
    assert estimated["remaining_amount"] == pytest.approx(0.0)
    # The bills list agrees: the later payment is not the sent bill's.
    assert bills[0]["paid_amount"] == pytest.approx(100.0)


@pytest.mark.asyncio
async def test_statuses_report_what_is_left_on_a_partly_paid_bill(
    session: AsyncSession, test_user, test_workspace,
):
    from unittest.mock import patch

    account = await _card(session, test_user.id)
    await _bill(session, test_user.id, account.id, date(2025, 12, 1), "100", closing=date(2025, 11, 24))
    await _txn(session, test_user.id, account.id, "30", "credit", date(2025, 11, 28), paired=True)

    with patch("app.services.account_service.app_today", return_value=date(2025, 12, 5)):
        statuses = await get_credit_card_bill_statuses(session, account.id, test_workspace.id)

    assert statuses is not None
    assert statuses[0]["is_paid"] is False
    assert statuses[0]["remaining_amount"] == pytest.approx(70.0)
