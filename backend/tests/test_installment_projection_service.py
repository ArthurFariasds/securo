"""Forecast of card parcels the bank has not sent yet."""
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.credit_card_bill import CreditCardBill
from app.models.transaction import Transaction
from app.services.account_service import get_account_summary
from app.services.installment_projection_service import (
    in_window,
    project_missing_installments,
    projections_for_window,
)


async def _card(session: AsyncSession, user_id: uuid.UUID, acc_type: str = "credit_card") -> Account:
    account = Account(
        id=uuid.uuid4(), user_id=user_id, name="XP", type=acc_type,
        balance=Decimal("0"), currency="BRL", payment_due_day=10,
    )
    session.add(account)
    await session.commit()
    await session.refresh(account)
    return account


async def _parcel(
    session: AsyncSession, account: Account, number: int, total: int, txn_date: date,
    effective: date, *, amount: str = "578.33", description: str = "SUPERCASA DESIGN EIREL",
    purchase: date | None = date(2026, 9, 5), is_ignored: bool = False,
) -> Transaction:
    tx = Transaction(
        id=uuid.uuid4(), user_id=account.user_id, account_id=account.id,
        description=description, amount=Decimal(amount), date=txn_date,
        effective_date=effective, type="debit", source="sync", status="posted",
        currency="BRL", installment_number=number, total_installments=total,
        installment_purchase_date=purchase, is_ignored=is_ignored,
        created_at=datetime.now(timezone.utc),
    )
    session.add(tx)
    await session.commit()
    return tx


async def _bill(session: AsyncSession, account: Account, due: date) -> CreditCardBill:
    bill = CreditCardBill(
        user_id=account.user_id, account_id=account.id, external_id=f"bill-{due}",
        due_date=due, total_amount=Decimal("0"), currency="BRL",
        created_at=datetime.now(timezone.utc), updated_at=datetime.now(timezone.utc),
    )
    session.add(bill)
    await session.commit()
    await session.refresh(bill)
    return bill


@pytest.mark.asyncio
async def test_projects_the_parcels_after_the_newest_known_one(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    await _parcel(session, card, 1, 5, date(2026, 9, 5), date(2026, 10, 10), amount="578.36")
    await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))

    projected = await project_missing_installments(session, card)

    assert [(p.installment_number, p.date, p.effective_date, p.amount) for p in projected] == [
        (3, date(2026, 11, 6), date(2026, 12, 10), Decimal("578.33")),
        (4, date(2026, 12, 6), date(2027, 1, 10), Decimal("578.33")),
        (5, date(2027, 1, 6), date(2027, 2, 10), Decimal("578.33")),
    ]


@pytest.mark.asyncio
async def test_a_parcel_that_arrives_replaces_its_projection(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))
    await _parcel(session, card, 3, 5, date(2026, 11, 6), date(2026, 12, 10))

    projected = await project_missing_installments(session, card)

    assert [p.installment_number for p in projected] == [4, 5]


@pytest.mark.asyncio
async def test_a_complete_series_projects_nothing(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    for n in (1, 2, 3):
        await _parcel(session, card, n, 3, date(2026, 6 + n, 1), date(2026, 7 + n, 10))

    assert await project_missing_installments(session, card) == []


@pytest.mark.asyncio
async def test_bills_already_issued_get_no_projection(session, test_user, test_workspace):
    """A parcel due on a bill the bank already issued would have come with it."""
    card = await _card(session, test_user.id)
    await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))
    await _bill(session, card, date(2026, 12, 10))

    projected = await project_missing_installments(session, card)

    assert [p.installment_number for p in projected] == [4, 5]


@pytest.mark.asyncio
async def test_without_purchase_date_the_description_ties_the_series(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    await _parcel(session, card, 1, 3, date(2026, 10, 1), date(2026, 10, 10),
                  description="LOJA X 01/03", purchase=None)
    await _parcel(session, card, 2, 3, date(2026, 11, 1), date(2026, 11, 10),
                  description="LOJA X 02/03", purchase=None)

    projected = await project_missing_installments(session, card)

    assert [(p.installment_number, p.description) for p in projected] == [(3, "LOJA X")]


@pytest.mark.asyncio
async def test_ignored_parcels_and_other_account_types_project_nothing(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    await _parcel(session, card, 1, 3, date(2026, 10, 1), date(2026, 10, 10), is_ignored=True)
    checking = await _card(session, test_user.id, acc_type="checking")
    await _parcel(session, checking, 1, 3, date(2026, 10, 1), date(2026, 10, 1))

    assert await project_missing_installments(session, card) == []
    assert await project_missing_installments(session, checking) == []


@pytest.mark.asyncio
async def test_a_bill_view_takes_the_parcels_expected_in_its_month(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))
    projected = await project_missing_installments(session, card)
    third = projected[0]

    # The bank may move a due date around a weekend: the month decides.
    assert in_window(third, None, None, date(2026, 12, 11))
    assert not in_window(third, None, None, date(2027, 1, 10))
    # Any other window buckets by date, like the real rows.
    assert in_window(third, date(2026, 11, 1), date(2026, 11, 30), None)
    assert not in_window(third, date(2026, 12, 1), date(2026, 12, 31), None)


@pytest.mark.asyncio
async def test_the_bill_forecast_counts_the_projected_parcels(session, test_user, test_workspace):
    card = await _card(session, test_user.id)
    await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))
    await _bill(session, card, date(2026, 11, 10))

    summary = await get_account_summary(
        session, card.id, test_workspace.id, date(2026, 11, 1), date(2026, 11, 30), None, True,
    )
    listed = await projections_for_window(session, card, date(2026, 11, 1), date(2026, 11, 30), None)

    assert [p.installment_number for p in listed] == [3]
    assert summary is not None
    assert summary["projected_expenses"] == pytest.approx(578.33)


@pytest.mark.asyncio
@pytest.mark.parametrize("mode, month", [("accrual", date(2026, 12, 1)), ("cash", date(2026, 11, 1))])
async def test_home_breakdown_forecasts_the_projected_parcels_under_their_category(
    session, test_user, test_workspace, test_categories, mode, month,
):
    from app.services import admin_service, dashboard_service

    food = test_categories[0]
    card = await _card(session, test_user.id)
    source = await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))
    source.category_id = food.id
    await session.commit()
    await admin_service.set_app_setting(session, "credit_card_accounting_mode", mode)

    spending = await dashboard_service.get_spending_by_category(
        session, test_workspace.id, test_user.id, month=month,
    )
    summary = await dashboard_service.get_summary(
        session, test_workspace.id, test_user.id, month=month,
    )

    # Parcel 3/5: purchase day Nov 6, bill due Dec 10.
    food_row = next(row for row in spending if row.category_id == str(food.id))
    assert food_row.total == 0.0
    assert food_row.projected_total == pytest.approx(578.33)
    assert summary.projected_expenses_primary - summary.monthly_expenses_primary == pytest.approx(578.33)


@pytest.mark.asyncio
async def test_home_breakdown_skips_projections_of_ignored_categories(
    session, test_user, test_workspace, test_categories,
):
    from app.services import admin_service, dashboard_service

    food = test_categories[0]
    food.is_ignored = True
    card = await _card(session, test_user.id)
    source = await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))
    source.category_id = food.id
    await session.commit()
    await admin_service.set_app_setting(session, "credit_card_accounting_mode", "accrual")

    spending = await dashboard_service.get_spending_by_category(
        session, test_workspace.id, test_user.id, month=date(2026, 12, 1),
    )

    assert all(row.category_id != str(food.id) for row in spending)


@pytest.mark.asyncio
async def test_home_list_shows_the_projected_parcels_but_account_view_does_not(
    session, test_user, test_workspace, test_categories,
):
    from app.services import admin_service, dashboard_service

    food = test_categories[0]
    card = await _card(session, test_user.id)
    source = await _parcel(session, card, 2, 5, date(2026, 10, 6), date(2026, 11, 10))
    source.category_id = food.id
    await session.commit()
    await admin_service.set_app_setting(session, "credit_card_accounting_mode", "accrual")

    listed = await dashboard_service.get_projected_transactions(
        session, test_workspace.id, test_user.id, date(2026, 12, 1),
    )
    by_account = await dashboard_service.get_projected_transactions(
        session, test_workspace.id, test_user.id,
        account_id=card.id, from_date=date(2026, 12, 1), to_date=date(2026, 12, 31),
    )

    parcels = [p for p in listed if p.installment_id]
    assert [(p.installment_number, p.total_installments, p.date, p.amount, p.category_id)
            for p in parcels] == [(3, 5, "2026-12-10", pytest.approx(578.33), str(food.id))]
    assert parcels[0].recurring_id is None
    assert parcels[0].description == "SUPERCASA DESIGN EIREL"
    # Account Detail gets them from /accounts/{id}/projected-installments.
    assert not any(p.installment_id for p in by_account)
