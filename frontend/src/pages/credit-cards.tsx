import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CreditCard } from 'lucide-react'
import { accounts } from '@/lib/api'
import { formatAccountMask, getAccountName } from '@/lib/account-utils'
import { format } from 'date-fns'
import { billWindowForMonth, isBillPaid, lastBillMonth } from '@/lib/credit-card-cycle'
import { formatCurrency } from '@/lib/format'
import { currentMonth } from '@/lib/month-utils'
import { useDisplayLocale } from '@/hooks/use-display-locale'
import { usePrivacyMode } from '@/hooks/use-privacy-mode'
import { useCollectionFilter } from '@/contexts/collection-filter-context'
import { AccountIcon } from '@/components/account-icon'
import { MonthStepper } from '@/components/month-stepper'
import { PageHeader } from '@/components/page-header'
import { PageRefreshButton } from '@/components/page-refresh-button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { Account, AccountSummary } from '@/types'

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/

function daysUntil(dateStr: string): number {
  const due = new Date(dateStr + 'T00:00:00')
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return Math.round((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
}

/**
 * How much of the limit is taken today. limit - available matches the
 * backend, which also holds future installments of a manual card against
 * the limit. A card's balance is negative when it carries debt.
 */
function limitUsed(acc: Account): number | null {
  if (acc.credit_limit == null) return null
  const limit = Number(acc.credit_limit)
  if (acc.available_credit != null) return limit - Number(acc.available_credit)
  return Math.max(0, -Number(acc.current_balance))
}

/** Same reading of a bill total as the account page's "Total da fatura". */
function billTotal(summary: AccountSummary | undefined): number | null {
  if (!summary) return null
  return Number(summary.projected_expenses ?? summary.monthly_expenses ?? 0)
}

interface CurrencyTotals {
  currency: string
  bill: number
  limit: number
  available: number
}

export default function CreditCardsPage() {
  const { t } = useTranslation()
  const locale = useDisplayLocale()
  const { mask } = usePrivacyMode()
  const { activeAccountIds } = useCollectionFilter()
  const queryClient = useQueryClient()

  // The month lives in the URL so coming back from a card lands on it again.
  const [searchParams, setSearchParams] = useSearchParams()
  const monthParam = searchParams.get('month')
  const month = monthParam && MONTH_PATTERN.test(monthParam) ? monthParam : currentMonth()
  const setMonth = (m: string) => setSearchParams({ month: m }, { replace: true })

  const { data: accountsList, isLoading, isFetching } = useQuery({
    queryKey: ['accounts'],
    queryFn: () => accounts.list(),
  })

  const cards = useMemo(
    () =>
      (accountsList ?? [])
        .filter((a) => a.type === 'credit_card' && !a.is_closed)
        .filter((a) => !activeAccountIds || activeAccountIds.includes(a.id)),
    [accountsList, activeAccountIds],
  )

  // Query keys match the account page's, so both share the cache.
  const billsQueries = useQueries({
    queries: cards.map((acc) => ({
      queryKey: ['accounts', acc.id, 'bills'],
      queryFn: () => accounts.bills(acc.id, 24),
    })),
  })

  // Every parcel still to come, per card: the furthest one bounds how far
  // ahead the month stepper goes. Same key as the account page's strip.
  const projectedQueries = useQueries({
    queries: cards.map((acc) => ({
      queryKey: ['accounts', acc.id, 'projected-installments', 'all'],
      queryFn: () => accounts.projectedInstallments(acc.id),
    })),
  })

  const windows = cards.map((acc, i) => {
    const billsData = billsQueries[i]?.data
    if (!billsData) return null
    const billsAsc = [...billsData].sort((a, b) => a.due_date.localeCompare(b.due_date))
    return billWindowForMonth(month, acc.statement_close_day, acc.payment_due_day, billsAsc)
  })

  // Each card's bills with what paid them, the ones the bank has not sent
  // yet included, for the paid state of the month's bill.
  const statusQueries = useQueries({
    queries: cards.map((acc) => ({
      queryKey: ['accounts', acc.id, 'bill-statuses'],
      queryFn: () => accounts.billStatuses(acc.id),
    })),
  })

  // Months after the last bill any card has (sent, still accruing, or
  // carrying a projected installment) are empty, so the stepper stops there.
  // Unset until every card's bills and projections are in, so it never
  // stops short while they load.
  const maxMonth = useMemo(() => {
    if (cards.length === 0) return undefined
    if (billsQueries.some((q) => !q.data) || projectedQueries.some((q) => !q.data)) return undefined
    const today = format(new Date(), 'yyyy-MM-dd')
    const months = cards.map((acc, i) => {
      const dues = (projectedQueries[i].data ?? []).map((p) => p.effective_date).sort()
      return lastBillMonth({
        bills: billsQueries[i].data ?? [],
        closeDay: acc.statement_close_day,
        dueDay: acc.payment_due_day,
        lastProjectedDue: dues.length > 0 ? dues[dues.length - 1] : null,
        today,
      })
    })
    return months.reduce((a, b) => (b > a ? b : a))
  }, [cards, billsQueries, projectedQueries])

  const summaryQueries = useQueries({
    queries: cards.map((acc, i) => {
      const w = windows[i]
      return {
        queryKey: w?.billId
          ? ['accounts', acc.id, 'summary', { bill_id: w.billId, from: w.start, to: w.end }]
          : ['accounts', acc.id, 'summary', w?.start, w?.end, { unbilled_only: w?.unbilledOnly ?? false }],
        queryFn: () => accounts.summary(acc.id, w!.start, w!.end, w!.billId, w!.unbilledOnly || undefined),
        enabled: !!w,
      }
    }),
  })

  const rows = cards
    .map((acc, i) => ({
      acc,
      window: windows[i],
      bill: billTotal(summaryQueries[i]?.data),
      paid: isBillPaid(statusQueries[i]?.data, windows[i]?.dueDate),
    }))
    .sort((a, b) => (b.bill ?? 0) - (a.bill ?? 0))

  // Cards can be in different currencies, so totals are kept per currency
  // instead of adding amounts that do not share a unit.
  const totalsByCurrency = new Map<string, CurrencyTotals>()
  for (const { acc, bill } of rows) {
    const row = totalsByCurrency.get(acc.currency) ?? { currency: acc.currency, bill: 0, limit: 0, available: 0 }
    row.bill += bill ?? 0
    row.limit += Number(acc.credit_limit ?? 0)
    row.available += Number(acc.available_credit ?? 0)
    totalsByCurrency.set(acc.currency, row)
  }
  const totals = [...totalsByCurrency.values()]
  const billsLoading = summaryQueries.some((q) => q.isLoading) || billsQueries.some((q) => q.isLoading)

  const formatDate = (d: string) =>
    new Date(d + 'T00:00:00').toLocaleDateString(locale, { day: '2-digit', month: 'short' })

  return (
    <div className="space-y-6">
      <PageHeader
        section={t('nav.groupAccounts')}
        title={t('creditCards.title')}
        action={
          <div className="flex items-center gap-2">
            <MonthStepper
              value={month}
              onChange={setMonth}
              locale={locale}
              prevLabel={t('creditCards.prevMonth')}
              nextLabel={t('creditCards.nextMonth')}
              max={maxMonth}
            />
            <PageRefreshButton
              onRefresh={() => queryClient.refetchQueries({ type: 'active' })}
              refreshing={isFetching}
            />
          </div>
        }
      />

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
        </div>
      ) : cards.length === 0 ? (
        <div className="bg-card rounded-xl border border-border shadow-sm px-5 py-12 text-center">
          <CreditCard className="mx-auto mb-3 text-muted-foreground" size={28} />
          <p className="text-sm text-muted-foreground">{t('creditCards.empty')}</p>
          <Link to="/accounts" className="mt-3 inline-block text-sm font-medium text-primary hover:underline">
            {t('creditCards.goToAccounts')}
          </Link>
        </div>
      ) : (
        <>
          {totals.map((tot) => (
            <div key={tot.currency} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <SummaryTile
                label={t('creditCards.totalBill')}
                value={billsLoading ? null : mask(formatCurrency(tot.bill, tot.currency, locale))}
                tone={tot.bill > 0 ? 'negative' : 'neutral'}
              />
              <SummaryTile label={t('creditCards.totalLimit')} value={mask(formatCurrency(tot.limit, tot.currency, locale))} />
              <SummaryTile label={t('creditCards.totalAvailable')} value={mask(formatCurrency(tot.available, tot.currency, locale))} />
            </div>
          ))}

          <div className="bg-card rounded-xl border border-border shadow-sm">
            <div className="px-5 py-3.5 border-b border-border">
              <h2 className="text-sm font-medium text-muted-foreground">{t('creditCards.yourCards')}</h2>
            </div>
            <div className="divide-y divide-muted">
              {rows.map(({ acc, window: w, bill, paid }) => {
                const limit = acc.credit_limit != null ? Number(acc.credit_limit) : null
                const used = limitUsed(acc)
                const usedPct = limit && limit > 0 && used != null ? Math.min(100, Math.max(0, (used / limit) * 100)) : null
                const dueIn = w?.dueDate ? daysUntil(w.dueDate) : null
                const accountMask = formatAccountMask(acc)
                const details = [
                  accountMask,
                  acc.card_brand,
                  w?.closeDate ? t('creditCards.closesOn', { date: formatDate(w.closeDate) }) : null,
                  w?.dueDate ? t('creditCards.dueOn', { date: formatDate(w.dueDate) }) : null,
                ].filter(Boolean)

                return (
                  <Link
                    key={acc.id}
                    to={`/accounts/${acc.id}`}
                    // The account page opens on this month's bill and its back
                    // link returns here, on the same month.
                    state={{ backTo: `/credit-cards?month=${month}`, billMonth: month }}
                    className="group flex items-center gap-3 px-5 py-4 hover:bg-muted/50 transition-colors"
                  >
                    <AccountIcon account={acc} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="text-sm font-medium text-foreground truncate">{getAccountName(acc)}</p>
                        {bill == null ? (
                          <Skeleton className="h-4 w-20" />
                        ) : (
                          <p className={cn('text-sm font-semibold tabular-nums shrink-0', bill > 0 ? 'text-rose-500' : 'text-foreground')}>
                            {mask(formatCurrency(bill, acc.currency, locale))}
                          </p>
                        )}
                      </div>
                      <div className="flex items-baseline justify-between gap-3 mt-0.5">
                        <p className="text-xs text-muted-foreground truncate">
                          {details.join(' · ')}
                          {paid ? (
                            <>
                              {details.length > 0 && ' · '}
                              <span className="font-medium text-emerald-600">{t('accounts.billPaid')}</span>
                            </>
                          ) : dueIn != null && dueIn >= 0 && dueIn <= 7 && (
                            <>
                              {details.length > 0 && ' · '}
                              <span className="text-amber-600">
                                {dueIn === 0 ? t('accounts.dueToday') : t('accounts.dueIn', { count: dueIn })}
                              </span>
                            </>
                          )}
                        </p>
                        {acc.available_credit != null && (
                          <p className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                            {t('accounts.availableCredit')}: {mask(formatCurrency(Number(acc.available_credit), acc.currency, locale))}
                          </p>
                        )}
                      </div>
                      {usedPct != null && (
                        <div className="mt-2 flex items-center gap-2">
                          <div className="h-1.5 flex-1 rounded-full bg-muted overflow-hidden">
                            <div
                              className={cn('h-full rounded-full', usedPct >= 90 ? 'bg-rose-500' : usedPct >= 70 ? 'bg-amber-500' : 'bg-primary')}
                              style={{ width: `${usedPct}%` }}
                            />
                          </div>
                          <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                            {t('creditCards.limitUsed', { percent: Math.round(usedPct) })}
                          </span>
                        </div>
                      )}
                    </div>
                    <ChevronRight size={16} className="shrink-0 text-muted-foreground group-hover:text-foreground transition-colors" />
                  </Link>
                )
              })}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function SummaryTile({ label, value, tone = 'neutral' }: { label: string; value: string | null; tone?: 'neutral' | 'negative' }) {
  return (
    <div className="bg-card rounded-xl border border-border shadow-sm px-5 py-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      {value == null ? (
        <Skeleton className="mt-2 h-6 w-28" />
      ) : (
        <p className={cn('mt-1 text-lg font-semibold tabular-nums', tone === 'negative' ? 'text-rose-500' : 'text-foreground')}>{value}</p>
      )}
    </div>
  )
}
