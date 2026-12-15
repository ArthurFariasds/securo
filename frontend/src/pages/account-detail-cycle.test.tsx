/**
 * The cycle window a credit card's date fields produce, and what it makes the
 * page ask the API for.
 *
 * `lib/credit-card-cycle.test.ts` covers the arithmetic. This covers the wiring,
 * which is where the bug actually lived: the page decided it was on the open
 * cycle whenever the window matched no bill, so touching a date field made it
 * request unbilled transactions only over a period that had already closed,
 * and the charges those bills carry disappeared from a window that had just
 * been made wider.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'

import AccountDetailPage from '@/pages/account-detail'
import { renderWithProviders } from '@/test/utils'

const api = vi.hoisted(() => ({
  accounts: {
    get: vi.fn(),
    bills: vi.fn(),
    billStatuses: vi.fn(),
    summary: vi.fn(),
    list: vi.fn(),
    update: vi.fn(),
  },
  transactions: { list: vi.fn(), update: vi.fn(), delete: vi.fn(), create: vi.fn() },
  dashboard: { projectedTransactions: vi.fn() },
  categories: { list: vi.fn() },
  categoryGroups: { list: vi.fn() },
}))

vi.mock('@/lib/api', () => ({
  accounts: api.accounts,
  transactions: api.transactions,
  dashboard: api.dashboard,
  categories: api.categories,
  categoryGroups: api.categoryGroups,
}))

vi.mock('@/hooks/use-display-locale', () => ({
  useDisplayLocale: () => 'en-US',
  useDateLocale: () => 'en-US',
}))

vi.mock('@/hooks/use-privacy-mode', () => ({
  usePrivacyMode: () => ({ mask: (value: string) => value, privacyMode: false, MASK: '***' }),
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ user: { preferences: { currency_display: 'BRL' } } }),
}))

vi.mock('@/contexts/workspace-context', () => ({
  useWorkspace: () => ({ canWrite: true }),
}))

// Closes on the 30th, bills due on the 10th. The newest bill is due
// 2026-05-10, so the cycle that is still open starts on 2026-04-30.
const account = {
  id: 'acc-1',
  name: 'Card',
  type: 'credit_card',
  currency: 'BRL',
  balance: -280,
  is_active: true,
  credit_limit: 5000,
  statement_close_day: 30,
  payment_due_day: 10,
}

const bills = [
  { id: 'bill-apr', account_id: 'acc-1', external_id: 'a', due_date: '2026-04-10', total_amount: 125, currency: 'BRL', minimum_payment: null },
  { id: 'bill-may', account_id: 'acc-1', external_id: 'b', due_date: '2026-05-10', total_amount: 280, currency: 'BRL', minimum_payment: null },
]

/** What `/bill-statuses` says about a bill (null: one the bank has not sent). */
function status(bill: (typeof bills)[number] | null, extra: { is_paid?: boolean }) {
  return {
    bill_id: bill?.id ?? null,
    estimated: bill == null,
    due_date: bill?.due_date ?? '',
    closing_date: null,
    total_amount: bill?.total_amount ?? 0,
    paid_amount: extra.is_paid ? bill?.total_amount ?? 0 : 0,
    remaining_amount: extra.is_paid ? 0 : bill?.total_amount ?? 0,
    is_paid: extra.is_paid ?? false,
  }
}

/** The cycle header. Matching on the month alone is ambiguous: the timeline
 *  bar for the same cycle carries the same text. */
function cycleHeader() {
  return screen
    .getAllByRole('button')
    .find((b) => b.getAttribute('aria-haspopup') === 'dialog' && /\d{4}|-/.test(b.textContent ?? ''))!
}

/** Every `transactions.list` call the page has made, oldest first. */
function txCalls() {
  return api.transactions.list.mock.calls.map(([args]) => args as Record<string, unknown>)
}

beforeEach(() => {
  vi.clearAllMocks()
  // After the newest bill's due date, inside the cycle that follows it.
  vi.setSystemTime(new Date('2026-05-20T12:00:00'))
  api.accounts.get.mockResolvedValue(account)
  api.accounts.bills.mockResolvedValue(bills)
  api.accounts.list.mockResolvedValue([account])
  api.accounts.billStatuses.mockResolvedValue([])
  api.accounts.summary.mockResolvedValue({
    monthly_income: 0, monthly_expenses: 0, projected_income: 0, projected_expenses: 0,
  })
  api.transactions.list.mockResolvedValue({ items: [], total: 0 })
  api.dashboard.projectedTransactions.mockResolvedValue([])
  api.categories.list.mockResolvedValue([])
  api.categoryGroups.list.mockResolvedValue([])
})

async function renderPage() {
  const rendered = renderWithProviders(<AccountDetailPage />, {
    route: '/accounts/acc-1',
    path: '/accounts/:id',
  })
  await waitFor(() => expect(api.transactions.list).toHaveBeenCalled())
  return rendered
}

describe('credit card cycle window', () => {
  it('asks for unbilled transactions only on the cycle that is still open', async () => {
    await renderPage()

    // No bill is due after today, so the page opens on the trailing cycle.
    // Excluding already-billed rows there is the whole point of the flag:
    // the window overlaps the newest closed bill's range.
    await waitFor(() => {
      const last = txCalls().at(-1)!
      expect(last.unbilled_only).toBe(true)
      expect(last.statement_view).toBe(true)
      expect(String(last.from) >= '2026-04-30').toBe(true)
    })
  })

  it('does not ask for unbilled transactions only on a bill cycle', async () => {
    const { user } = await renderPage()

    await user.click(await screen.findByTitle('Previous cycle'))

    await waitFor(() => {
      const last = txCalls().at(-1)!
      expect(last.bill_id).toBe('bill-may')
      expect(last.unbilled_only).toBeUndefined()
    })
  })

  it('does not ask for unbilled transactions only on a hand-picked range', async () => {
    const { user } = await renderPage()

    // Land on a real bill first, then move the end date off it. The window
    // still covers everything the bill cycle did, so nothing about the edit
    // may remove a transaction from the answer.
    await user.click(await screen.findByTitle('Previous cycle'))
    await waitFor(() => expect(txCalls().at(-1)!.bill_id).toBe('bill-may'))

    await user.click(cycleHeader())
    await user.click(await screen.findByRole('button', { name: '4/29/2026' }))
    // The grid also shows 30 Mar; the last "30" is 30 Apr.
    await user.click((await screen.findAllByRole('button', { name: '30' })).at(-1)!)

    await waitFor(() => {
      const last = txCalls().at(-1)!
      expect(last.to).toBe('2026-04-30')
      expect(last.bill_id).toBeUndefined()
      // The regression: this used to be `true`, and the R$280 bill's charges
      // vanished from a window one day wider than the one that showed them.
      expect(last.unbilled_only).toBeUndefined()
    })
  })

  it('names a hand-picked range by its own dates instead of a statement month', async () => {
    const { user } = await renderPage()

    await user.click(await screen.findByTitle('Previous cycle'))
    await user.click(cycleHeader())
    await user.click(await screen.findByRole('button', { name: '4/29/2026' }))
    // The grid also shows 30 Mar; the last "30" is 30 Apr.
    await user.click((await screen.findAllByRole('button', { name: '30' })).at(-1)!)

    // Before the fix this read "Jun 2026", naming the window after a bill it
    // has no claim to.
    await waitFor(() => expect(cycleHeader().textContent).toMatch(/30 Mar - 30 Apr/i))
  })
})

describe('a closed cycle whose bill the provider has not delivered yet', () => {
  // June bill (due 2026-06-10) closed on 2026-05-30, but the newest bill the
  // provider sent is May's. Today the open cycle is the July one.
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-06-05T12:00:00'))
  })

  it('gets its own bar between the newest bill and the open cycle', async () => {
    await renderPage()

    await waitFor(() => {
      const windows = api.accounts.summary.mock.calls.map(([, from, to]) => `${from}..${to}`)
      expect(windows).toContain('2026-03-30..2026-04-29') // May bill
      expect(windows).toContain('2026-04-30..2026-05-29') // June, not delivered
      expect(windows).toContain('2026-05-30..2026-06-29') // July, open
    })
  })

  it('opens on it, as the bill due this month', async () => {
    await renderPage()

    await waitFor(() => {
      const last = txCalls().at(-1)!
      expect(last.from).toBe('2026-04-30')
      expect(last.to).toBe('2026-05-29')
      expect(last.bill_id).toBeUndefined()
      expect(last.unbilled_only).toBe(true)
    })
  })

  it('is the step after the newest bill, not the open cycle', async () => {
    const { user } = await renderPage()

    await user.click(await screen.findByTitle('Previous cycle'))
    await waitFor(() => expect(txCalls().at(-1)!.bill_id).toBe('bill-may'))

    await user.click(await screen.findByTitle('Next cycle'))
    await waitFor(() => expect(txCalls().at(-1)!.to).toBe('2026-05-29'))
  })
})

describe('a paid bill', () => {
  beforeEach(() => {
    api.accounts.billStatuses.mockResolvedValue([
      status(bills[0], { is_paid: true }),
      status(bills[1], { is_paid: true }),
      { ...status(null, {}), due_date: '2026-06-10' },
    ])
  })

  it('reads Paid instead of counting down to its due date', async () => {
    const { user } = await renderPage()

    // The open cycle has no bill yet, so nothing is paid there.
    expect(screen.queryByText('Paid')).toBeNull()

    await user.click(await screen.findByTitle('Previous cycle'))
    await waitFor(() => expect(txCalls().at(-1)!.bill_id).toBe('bill-may'))
    expect((await screen.findAllByText('Paid')).length).toBeGreaterThan(0)
  })

  it('reads Paid on a cycle the bank has not sent as a bill yet', async () => {
    api.accounts.billStatuses.mockResolvedValue([
      status(bills[1], {}),
      { ...status(null, { is_paid: true }), due_date: '2026-06-10', total_amount: 90, paid_amount: 90 },
    ])
    await renderPage()

    // The open cycle, due 2026-06-10: paid before the bank sent its bill.
    expect((await screen.findAllByText('Paid')).length).toBeGreaterThan(0)
  })

  it('keeps the countdown on a bill that is not paid', async () => {
    api.accounts.billStatuses.mockResolvedValue([status(bills[1], {})])
    // A day before the May bill is due, so the page opens on it.
    vi.setSystemTime(new Date('2026-05-05T12:00:00'))
    await renderPage()

    await waitFor(() => expect(txCalls().at(-1)!.bill_id).toBe('bill-may'))
    expect(screen.queryByText('Paid')).toBeNull()
    expect((await screen.findAllByText('Due in 5 days')).length).toBeGreaterThan(0)
  })
})

describe('the next-cycle arrow', () => {
  it('stops at the open cycle when nothing is due after it', async () => {
    const { user } = await renderPage()

    const next = await screen.findByTitle('Next cycle')
    await waitFor(() => expect(next).toBeDisabled())

    await user.click(await screen.findByTitle('Previous cycle'))
    await waitFor(() => expect(screen.getByTitle('Next cycle')).toBeEnabled())
  })
})
