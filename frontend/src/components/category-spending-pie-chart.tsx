import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip as RechartsTooltip } from 'recharts'
import { formatCurrency } from '@/lib/format'
import { usePrivacyMode } from '@/hooks/use-privacy-mode'
import { Skeleton } from '@/components/ui/skeleton'
import { buildCategorySlices, type CategorySpendingSlice, type PieSlice } from '@/lib/category-slices'

interface CategorySpendingPieChartProps {
  categories: CategorySpendingSlice[]
  loading: boolean
  currency: string
  locale: string
  /** Opens the month's transactions of a category. Not offered on Others. */
  onCategoryClick?: (categoryId: string) => void
}

/**
 * The month's spending split by category: each slice is a category's share
 * of the total. Names and percentages sit in the legend beside the pie, so
 * a slice is never told apart by colour alone.
 */
export function CategorySpendingPieChart({
  categories, loading, currency, locale, onCategoryClick,
}: CategorySpendingPieChartProps) {
  const { t } = useTranslation()
  const { mask, privacyMode, MASK } = usePrivacyMode()

  const slices = useMemo(
    () => buildCategorySlices(categories, t('dashboard.otherCategories')),
    [categories, t],
  )
  const total = slices.reduce((sum, s) => sum + s.value, 0)
  const pct = (p: number) =>
    `${p.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
  const clickable = (s: PieSlice) => !!onCategoryClick && s.categoryIds.length === 1

  return (
    <div className="bg-card rounded-xl border border-border shadow-sm flex flex-col max-h-[420px]">
      <div className="px-5 py-4 border-b border-border shrink-0">
        <p className="text-sm font-semibold text-foreground">{t('dashboard.spendingShareByCategory')}</p>
      </div>
      <div className="p-4 flex-1 min-h-0">
        {loading ? (
          <Skeleton className="h-full w-full min-h-[260px]" />
        ) : slices.length === 0 ? (
          <p className="text-muted-foreground text-sm text-center py-12">{t('dashboard.noData')}</p>
        ) : (
          <div className="flex flex-col sm:flex-row items-center gap-4 h-full">
            <div className="relative w-full sm:w-1/2 h-[220px] sm:h-full sm:min-h-[260px] shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={slices}
                    dataKey="value"
                    nameKey="name"
                    innerRadius="58%"
                    outerRadius="92%"
                    paddingAngle={0}
                    // A 2px surface gap between neighbouring slices.
                    stroke="var(--card)"
                    strokeWidth={2}
                    isAnimationActive={false}
                    onClick={(_, index) => {
                      const s = slices[index]
                      if (s && clickable(s)) onCategoryClick?.(s.categoryIds[0])
                    }}
                  >
                    {slices.map((s) => (
                      <Cell
                        key={s.key}
                        fill={s.color}
                        className={clickable(s) ? 'cursor-pointer outline-none' : 'outline-none'}
                      />
                    ))}
                  </Pie>
                  <RechartsTooltip
                    // Above the total printed in the hole, which sits over the chart.
                    wrapperStyle={{ zIndex: 20, outline: 'none' }}
                    content={({ active, payload }) => {
                      const slice = active ? (payload?.[0]?.payload as PieSlice | undefined) : undefined
                      if (!slice) return null
                      // The app's own tooltip look, inverted against the page: a
                      // card-coloured box sat on the card and vanished, and the
                      // default text took the slice colour, near black for dark
                      // categories. The colour stays as a swatch beside the name.
                      return (
                        <div className="bg-foreground text-background rounded-lg px-3 py-2 text-xs shadow-lg">
                          <div className="flex items-center gap-2 font-semibold">
                            <span
                              className="inline-block w-2.5 h-2.5 rounded-full shrink-0 ring-2 ring-background/40"
                              style={{ background: slice.color }}
                            />
                            {slice.name}
                          </div>
                          <div className="mt-1 tabular-nums">
                            {privacyMode ? MASK : formatCurrency(slice.value, currency, locale)}
                            <span className="opacity-70"> · {pct(slice.percent)}</span>
                          </div>
                        </div>
                      )
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
              {/* The month's total in the hole, the number the shares add up to. */}
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t('dashboard.total')}
                </span>
                <span className="text-sm font-bold tabular-nums text-foreground">
                  {mask(formatCurrency(total, currency, locale))}
                </span>
              </div>
            </div>
            <ul className="w-full sm:w-1/2 space-y-1 overflow-y-auto self-stretch sm:py-2" aria-label={t('dashboard.spendingShareByCategory')}>
              {slices.map((s) => {
                const content = (
                  <>
                    <span className="inline-block w-2.5 h-2.5 rounded-full shrink-0" style={{ background: s.color }} />
                    <span className="flex-1 min-w-0 truncate text-sm text-foreground">{s.name}</span>
                    <span className="text-sm font-semibold tabular-nums text-foreground shrink-0">{pct(s.percent)}</span>
                  </>
                )
                return (
                  <li key={s.key}>
                    {clickable(s) ? (
                      <button
                        type="button"
                        className="w-full flex items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted/50 transition-colors cursor-pointer"
                        onClick={() => onCategoryClick?.(s.categoryIds[0])}
                      >
                        {content}
                      </button>
                    ) : (
                      <div className="flex items-center gap-2 px-2 py-1">{content}</div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}
