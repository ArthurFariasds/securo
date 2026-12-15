import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'

import DashboardPage from '@/pages/dashboard'
import { TooltipProvider } from '@/components/ui/tooltip'
import { formatCurrency } from '@/lib/format'
import { renderWithProviders, t } from '@/test/utils'
import type { Account, DashboardSummary } from '@/types'

const api = vi.hoisted(() => ({
  dashboard: {
    summary: vi.fn(),
    spendingByCategory: vi.fn(),
    balanceOverTime: vi.fn(),
    projectedTransactions: vi.fn(),
  },
  transactions: { list: vi.fn(), calendar: vi.fn() },
  budgets: { comparison: vi.fn() },
  categories: { list: vi.fn(), listIncludingHidden: vi.fn() },
  categoryGroups: { list: vi.fn(), listIncludingHidden: vi.fn() },
  accounts: { list: vi.fn() },
  assets: { list: vi.fn() },
  currencies: { list: vi.fn() },
  mortgagePayments: { get: vi.fn() },
  goals: { summary: vi.fn() },
  groups: { list: vi.fn() },
  payees: { list: vi.fn() },
  rules: { create: vi.fn(), list: vi.fn() },
  settings: { attachments: vi.fn() },
}))

vi.mock('@/lib/api', () => api)

vi.mock('@/hooks/use-display-locale', () => ({
  useDisplayLocale: () => 'en-US',
  useDateLocale: () => 'en-US',
}))

vi.mock('@/hooks/use-privacy-mode', () => ({
  usePrivacyMode: () => ({ mask: (value: string) => value, privacyMode: false, MASK: '••••' }),
}))

const preferences = vi.hoisted(() => ({ currency_display: 'USD' }))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ user: { preferences } }),
}))

vi.mock('@/contexts/collection-filter-context', () => ({
  useCollectionFilter: () => ({ activeAccountIds: null, activeWalletIds: null }),
}))

function account(overrides: Partial<Account>): Account {
  return {
    id: 'acc',
    user_id: 'user-1',
    connection_id: null,
    external_id: null,
    name: 'Account',
    display_name: null,
    masked_number: null,
    institution_name: null,
    institution_logo_url: null,
    type: 'checking',
    balance: 0,
    current_balance: 0,
    previous_balance: null,
    balance_primary: null,
    currency: 'USD',
    credit_limit: null,
    available_credit: null,
    statement_close_day: null,
    payment_due_day: null,
    next_close_date: null,
    next_due_date: null,
    minimum_payment: null,
    card_brand: null,
    card_level: null,
    shared_balance_group: null,
    is_closed: false,
    closed_at: null,
    ...overrides,
  }
}

// Two cards on one shared credit line both report the line's full -300.
const accounts = [
  account({ id: 'checking', name: 'Checking', current_balance: 1000 }),
  account({ id: 'card-a', name: 'Card A', type: 'credit_card', current_balance: -300, shared_balance_group: 'line-1' }),
  account({ id: 'card-b', name: 'Card B', type: 'credit_card', current_balance: -300, shared_balance_group: 'line-1' }),
  account({ id: 'card-c', name: 'Card C', type: 'credit_card', current_balance: -200 }),
]

const summary: DashboardSummary = {
  total_balance: { USD: 500 },
  total_balance_primary: 500,
  projected_balance: { USD: 500 },
  projected_balance_primary: 500,
  balance_date: '2026-09-12',
  monthly_income: 0,
  monthly_expenses: 0,
  monthly_income_primary: 0,
  monthly_expenses_primary: 0,
  accounts_count: accounts.length,
  pending_categorization: 0,
  pending_categorization_amount: 0,
  assets_value: {},
  assets_value_primary: 0,
  primary_currency: 'USD',
  pending_shares_net: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  preferences.currency_display = 'USD'
  api.dashboard.summary.mockResolvedValue(summary)
  api.dashboard.spendingByCategory.mockResolvedValue([])
  api.dashboard.balanceOverTime.mockResolvedValue([])
  api.dashboard.projectedTransactions.mockResolvedValue([])
  api.transactions.list.mockResolvedValue({ items: [], total: 0 })
  api.budgets.comparison.mockResolvedValue([])
  api.categories.list.mockResolvedValue([])
  api.categories.listIncludingHidden.mockResolvedValue([])
  api.categoryGroups.list.mockResolvedValue([])
  api.categoryGroups.listIncludingHidden.mockResolvedValue([])
  api.accounts.list.mockResolvedValue(accounts)
  api.assets.list.mockResolvedValue([{ id: 'home', name: 'PR review home' }])
  api.currencies.list.mockResolvedValue([])
  api.mortgagePayments.get.mockResolvedValue({
    payment_transaction_id: 'payment-1',
    payment_amount: 250,
    currency: 'USD',
    payment_account_name: 'Checking',
    allocations: [],
    principal_total: 0,
    interest_total: 0,
    principal_percentage: 0,
    interest_percentage: 0,
  })
  api.goals.summary.mockResolvedValue([])
  api.groups.list.mockResolvedValue([])
  api.payees.list.mockResolvedValue([])
  api.rules.list.mockResolvedValue([])
  api.settings.attachments.mockResolvedValue({ enabled: false })
})

describe('Dashboard net worth breakdown', () => {
  it('counts a shared credit line once in the credit card total', async () => {
    const { user } = renderWithProviders(
      <TooltipProvider delayDuration={0}>
        <DashboardPage />
      </TooltipProvider>,
    )

    await screen.findByText(formatCurrency(500, 'USD', 'en-US'))
    await user.hover(screen.getByRole('button', { name: 'i' }))

    const tooltip = await screen.findByRole('tooltip')
    const cardRow = within(tooltip).getByText(t('dashboard.creditCardBalance')).parentElement!
    expect(cardRow).toHaveTextContent(formatCurrency(-500, 'USD', 'en-US'))
  })

  it('lists mortgage debt as its own row instead of available balance', async () => {
    api.accounts.list.mockResolvedValue([
      ...accounts,
      account({ id: 'mortgage', name: 'Mortgage', type: 'loan', current_balance: -40000 }),
    ])
    const { user } = renderWithProviders(
      <TooltipProvider delayDuration={0}>
        <DashboardPage />
      </TooltipProvider>,
    )

    await screen.findByText(formatCurrency(500, 'USD', 'en-US'))
    await user.hover(screen.getByRole('button', { name: 'i' }))

    const tooltip = await screen.findByRole('tooltip')
    const availableRow = within(tooltip).getByText(t('dashboard.availableBalance')).parentElement!
    expect(availableRow).toHaveTextContent(formatCurrency(1000, 'USD', 'en-US'))
    const loanRow = within(tooltip).getByText(t('dashboard.loanBalance')).parentElement!
    expect(loanRow).toHaveTextContent(formatCurrency(-40000, 'USD', 'en-US'))
  })
})

it('shows the mortgage breakdown editor for a payment opened from the dashboard', async () => {
  const loan = account({
    id: 'mortgage',
    name: 'Mortgage',
    type: 'loan',
    secured_asset_id: 'home',
  })
  api.accounts.list.mockResolvedValue([...accounts, loan])
  api.transactions.list.mockResolvedValue({
    items: [{
      id: 'payment-1', user_id: 'user-1', account_id: 'checking', category_id: null,
      category: null, external_id: null, description: 'Mortgage payment', original_description: null,
      amount: 250, currency: 'USD', date: '2026-10-05', type: 'debit', source: 'manual',
      status: 'posted', payee: null, payee_id: null, payee_name: null, notes: null,
      transfer_pair_id: null, amount_primary: null, fx_rate_used: null, fx_fallback: false,
      installment_number: null, total_installments: null, installment_total_amount: null,
      installment_purchase_date: null, installment_series_id: null, bill_id: null,
      effective_bill_date: null, splits: [], is_ignored: false,
    }],
    total: 1,
    page: 1,
    limit: 500,
  })
  const { user } = renderWithProviders(
    <TooltipProvider delayDuration={0}>
      <DashboardPage />
    </TooltipProvider>,
  )

  await user.click(await screen.findByText('Mortgage payment'))
  await user.click(await screen.findByRole('button', { name: t('transactions.mortgageAllocation') }))

  expect(await screen.findByText(/Enter all parts in USD/)).toBeInTheDocument()
  expect(screen.getByLabelText(t('transactions.mortgagePrincipal'))).toBeInTheDocument()
  expect(screen.getByLabelText(t('transactions.mortgageInterest'))).toBeInTheDocument()
})

describe('Dashboard available balance without an FX rate', () => {
  const renderDashboard = () => renderWithProviders(
    <TooltipProvider delayDuration={0}>
      <DashboardPage />
    </TooltipProvider>,
  )

  it('shows an unconverted account in its own currency and flags the total', async () => {
    api.accounts.list.mockResolvedValue([
      account({ id: 'checking', name: 'Checking', current_balance: 1000 }),
      account({ id: 'eur', name: 'Euro Savings', type: 'savings', currency: 'EUR', current_balance: 100, fx_fallback: true }),
    ])
    renderDashboard()

    const chip = (await screen.findByText('Euro Savings')).closest('a')!
    expect(chip).toHaveTextContent(formatCurrency(100, 'EUR', 'en-US'))
    expect(screen.getByText(t('transactions.fxFallbackBanner'))).toBeInTheDocument()
  })

  it('does not flag the total when every account is converted', async () => {
    renderDashboard()

    await screen.findByText('Checking')
    expect(screen.queryByText(t('transactions.fxFallbackBanner'))).not.toBeInTheDocument()
  })
})

describe('Dashboard balance over time', () => {
  const money = (value: number) => formatCurrency(value, 'USD', 'en-US')

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 21, 12))
  })
  afterEach(() => vi.useRealTimers())

  const short = (y: number, m: number) =>
    new Date(y, m - 1, 2).toLocaleDateString('en', { month: 'short', year: '2-digit' })
  const window = [
    { month: '2026-09', actual: 700, projected: null },
    { month: '2026-10', actual: 900, projected: null },
    { month: '2026-11', actual: 1000, projected: 1000 },
    { month: '2026-12', actual: null, projected: 1250 },
    { month: '2027-01', actual: null, projected: 1100 },
  ]

  function renderMonth(month: string) {
    return renderWithProviders(
      <TooltipProvider delayDuration={0}>
        <DashboardPage />
      </TooltipProvider>,
      { route: `/?month=${month}` },
    )
  }

  it('is centred on the viewed month and shows its forecast', async () => {
    api.dashboard.balanceOverTime.mockResolvedValue(window)
    renderMonth('2027-01')

    expect(await screen.findByText(t('dashboard.balanceProjectedAt', { month: short(2027, 1) }))).toBeInTheDocument()
    // The headline and the label on the month's point, both in full rather
    // than compact ("$1.1K").
    expect(screen.getAllByText(money(1100))).toHaveLength(2)
    expect(screen.getByText(money(-150))).toBeInTheDocument()
    expect(screen.getByText(t('dashboard.balanceVsPrevMonth'))).toBeInTheDocument()
    expect(api.dashboard.balanceOverTime).toHaveBeenCalledWith('2027-01-01', undefined)
  })

  it('shows the real month-end balance for a month that has passed', async () => {
    api.dashboard.balanceOverTime.mockResolvedValue(window)
    renderMonth('2026-10')

    expect(await screen.findByText(t('dashboard.balanceAt', { month: short(2026, 10) }))).toBeInTheDocument()
    expect(screen.getByText(`+${money(200)}`)).toBeInTheDocument()
    expect(api.dashboard.balanceOverTime).toHaveBeenCalledWith('2026-10-01', undefined)
  })

  it('shows an empty state when there is no balance data', async () => {
    renderWithProviders(
      <TooltipProvider delayDuration={0}>
        <DashboardPage />
      </TooltipProvider>,
    )

    await waitFor(() => expect(api.dashboard.balanceOverTime).toHaveBeenCalled())
    expect(screen.queryByText(t('dashboard.balanceActualLegend'))).toBeInTheDocument()
    expect(screen.queryByText(t('dashboard.balanceVsPrevMonth'))).not.toBeInTheDocument()
  })
})

describe('Dashboard net worth without an FX rate', () => {
  const renderDashboard = () => renderWithProviders(
    <TooltipProvider delayDuration={0}>
      <DashboardPage />
    </TooltipProvider>,
  )

  it('flags the net worth total when the summary carried a fallback', async () => {
    api.dashboard.summary.mockResolvedValue({ ...summary, fx_fallback: true })
    renderDashboard()

    await screen.findByText(formatCurrency(500, 'USD', 'en-US'))
    expect(screen.getByText(t('transactions.fxFallbackBanner'))).toBeInTheDocument()
  })

  it('keeps the net worth quiet when every bucket was converted', async () => {
    renderDashboard()

    await screen.findByText('Checking')
    expect(screen.queryByText(t('transactions.fxFallbackBanner'))).not.toBeInTheDocument()
  })
})

describe('Dashboard refresh button', () => {
  it('refetches page data when the refresh button is clicked', async () => {
    const { user, queryClient } = renderWithProviders(
      <TooltipProvider delayDuration={0}>
        <DashboardPage />
      </TooltipProvider>,
    )

    const refetch = vi.spyOn(queryClient, 'refetchQueries')

    const button = screen.getByRole('button', { name: 'Refresh' })
    await user.click(button)

    expect(refetch).toHaveBeenCalledTimes(1)
    // Only the queries on screen: a refresh must not refetch every page visited earlier.
    expect(refetch).toHaveBeenCalledWith({ type: 'active' })
  })
})

describe('Dashboard spending share by category', () => {
  it('shows each category with its share of the month', async () => {
    api.dashboard.spendingByCategory.mockResolvedValue([
      { category_id: 'food', category_name: 'Food', category_icon: 'utensils', category_color: '#f97316', total: 300, projected_total: 300 },
      { category_id: 'home', category_name: 'Home', category_icon: 'home', category_color: '#6366f1', total: 100, projected_total: 100 },
    ])
    renderWithProviders(
      <TooltipProvider delayDuration={0}>
        <DashboardPage />
      </TooltipProvider>,
    )

    const legend = await screen.findByRole('list', { name: t('dashboard.spendingShareByCategory') })
    expect(within(legend).getByText('Food')).toBeInTheDocument()
    expect(within(legend).getByText('75.0%')).toBeInTheDocument()
    expect(within(legend).getByText('25.0%')).toBeInTheDocument()
  })
})
