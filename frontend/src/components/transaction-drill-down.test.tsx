import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'

import { TransactionDrillDown } from '@/components/transaction-drill-down'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { accounts, admin, dashboard, transactions } from '@/lib/api'
import { renderWithProviders } from '@/test/utils'

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ user: { preferences: { currency_display: 'USD' } } }),
}))

vi.mock('@/lib/api', () => ({
  accounts: { list: vi.fn() },
  transactions: { list: vi.fn() },
  dashboard: { projectedTransactions: vi.fn() },
  admin: { accountingMode: vi.fn() },
}))

const filter = { title: 'Uncategorized', uncategorized: true }

function renderPanel({ dialogOpen }: { dialogOpen: boolean }) {
  const onClose = vi.fn()
  const result = renderWithProviders(
    <>
      <TransactionDrillDown filter={filter} onClose={onClose} />
      <Dialog open={dialogOpen}>
        <DialogContent>
          <DialogTitle>Edit transaction</DialogTitle>
          <button type="button">Category</button>
        </DialogContent>
      </Dialog>
    </>,
  )
  return { ...result, onClose }
}

// The outside-click listener is attached after a short delay so the click
// that opened the panel does not close it.
async function waitForOutsideClickListener() {
  await new Promise(resolve => setTimeout(resolve, 150))
}

describe('TransactionDrillDown', () => {
  beforeEach(() => {
    vi.mocked(transactions.list).mockResolvedValue({ items: [], total: 0 } as never)
    vi.mocked(dashboard.projectedTransactions).mockResolvedValue([])
    vi.mocked(admin.accountingMode).mockResolvedValue({ mode: 'cash' } as never)
    vi.mocked(accounts.list).mockResolvedValue([])
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  it('closes on a click outside the panel', async () => {
    const { onClose } = renderPanel({ dialogOpen: false })
    await waitForOutsideClickListener()

    fireEvent.mouseDown(document.body)

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open while the user clicks inside a dialog opened from it', async () => {
    const { onClose } = renderPanel({ dialogOpen: true })
    await waitForOutsideClickListener()

    fireEvent.mouseDown(await screen.findByRole('button', { name: 'Category' }))

    expect(onClose).not.toHaveBeenCalled()
  })

  it('leaves Escape to the open dialog', async () => {
    const { onClose } = renderPanel({ dialogOpen: true })
    await screen.findByRole('dialog')

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes on Escape when no dialog is open', async () => {
    const { onClose } = renderPanel({ dialogOpen: false })

    fireEvent.keyDown(document, { key: 'Escape' })

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

describe('TransactionDrillDown row details', () => {
  beforeEach(() => {
    vi.mocked(dashboard.projectedTransactions).mockResolvedValue([])
    vi.mocked(admin.accountingMode).mockResolvedValue({ mode: 'cash' } as never)
    vi.mocked(accounts.list).mockResolvedValue([
      { id: 'acc-card', name: 'Visa Platinum', display_name: null },
      { id: 'acc-closed', name: 'Old Card', display_name: 'Card I closed', is_closed: true },
    ] as never)
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  function tx(id: string, accountId: string) {
    return {
      id, description: `Purchase ${id}`, date: '2026-11-05', type: 'debit', amount: 50,
      amount_primary: null, currency: 'USD', status: 'posted', account_id: accountId,
      category: { id: 'cat-food', name: 'Food', icon: 'utensils', color: '#f59e0b' },
      category_lines: [], attachment_count: 0,
    }
  }

  it('names the account or card each purchase was made with, after the category', async () => {
    vi.mocked(transactions.list).mockResolvedValue({
      items: [tx('a', 'acc-card'), tx('b', 'acc-closed')], total: 2,
    } as never)
    renderWithProviders(
      <TransactionDrillDown filter={{ title: 'Food', category_id: 'cat-food' }} onClose={vi.fn()} />,
    )
    const date = new Date('2026-11-05T00:00:00').toLocaleDateString('en-US')
    expect(await screen.findByText(`${date} · Food · Visa Platinum`)).toBeInTheDocument()
    // A closed card is still named, by the name the user gave it.
    expect(screen.getByText(`${date} · Food · Card I closed`)).toBeInTheDocument()
    expect(accounts.list).toHaveBeenCalledWith(true)
  })
})
