"""The provider ingestion date an incremental sync fetches from.

A synced row is fetched again only while its provider `createdAt` is inside
the window, and that is the only way a PENDING row learns it POSTED. A credit
card charge stays pending until its bill closes, often well past the 14-day
rewind: a Claro Flex charge Pluggy created on 2026-11-08 posted on 2026-12-02,
and with the plain rewind it stayed pending here forever.
"""
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest

from app.models.transaction import Transaction
from app.services.connection_service import _incremental_since

LAST_SYNC = datetime(2026, 12, 2, 18, 0, tzinfo=timezone.utc)


async def _tx(session, account, tx_date, status, *, stored=None, source="sync", ignored=False):
    tx = Transaction(
        id=uuid.uuid4(),
        user_id=account.user_id,
        account_id=account.id,
        external_id=str(uuid.uuid4()),
        description="Claro Flex",
        amount=Decimal("44.99"),
        currency="BRL",
        date=tx_date,
        type="debit",
        source=source,
        status=status,
        is_ignored=ignored,
        created_at=stored or datetime(tx_date.year, tx_date.month, tx_date.day, tzinfo=timezone.utc),
    )
    session.add(tx)
    await session.commit()
    return tx


@pytest.mark.asyncio
async def test_first_sync_fetches_everything(session, test_account):
    assert await _incremental_since(session, test_account.id, None) is None


@pytest.mark.asyncio
async def test_plain_rewind_without_pending_rows(session, test_account):
    await _tx(session, test_account, date(2026, 10, 31), "posted")
    assert await _incremental_since(session, test_account.id, LAST_SYNC) == date(2026, 11, 18)


@pytest.mark.asyncio
async def test_reaches_back_to_the_oldest_pending_row(session, test_account):
    # Purchased 10-31, stored 11-08: the provider created it in between, so
    # the window starts at the purchase date.
    await _tx(
        session, test_account, date(2026, 10, 31), "pending",
        stored=datetime(2026, 11, 8, 18, 0, tzinfo=timezone.utc),
    )
    assert await _incremental_since(session, test_account.id, LAST_SYNC) == date(2026, 10, 31)


@pytest.mark.asyncio
async def test_a_recent_pending_row_keeps_the_plain_rewind(session, test_account):
    await _tx(session, test_account, date(2026, 11, 28), "pending")
    assert await _incremental_since(session, test_account.id, LAST_SYNC) == date(2026, 11, 18)


@pytest.mark.asyncio
async def test_rows_that_cannot_post_do_not_widen_it(session, test_account):
    await _tx(session, test_account, date(2026, 10, 1), "pending", source="manual")
    await _tx(session, test_account, date(2026, 10, 1), "pending", ignored=True)
    assert await _incremental_since(session, test_account.id, LAST_SYNC) == date(2026, 11, 18)


@pytest.mark.asyncio
async def test_a_pending_row_the_bank_dropped_cannot_widen_it_forever(session, test_account):
    await _tx(session, test_account, date(2025, 1, 10), "pending")
    assert await _incremental_since(session, test_account.id, LAST_SYNC) == date(2026, 8, 4)
