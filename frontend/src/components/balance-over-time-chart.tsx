import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import {
  Area,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { dashboard } from '@/lib/api'
import { formatCurrency } from '@/lib/format'
import { currentMonth } from '@/lib/month-utils'
import { usePrivacyMode } from '@/hooks/use-privacy-mode'
import { Skeleton } from '@/components/ui/skeleton'
import type { BalanceOverTimePoint } from '@/types'

// Validated pair (light and dark surfaces): real balance and its forecast.
// The forecast is also dashed, so the two never rely on colour alone.
const ACTUAL_COLOR = '#059669'
const PROJECTED_COLOR = '#8B5CF6'

type Series = 'actual' | 'projected'

interface BalanceOverTimeChartProps {
  /** The month the dashboard shows (YYYY-MM); the chart is centred on it. */
  month: string
  accountIds?: string[]
  enabled: boolean
  currency: string
  locale: string
  /** BCP-47 tag for month names. */
  uiLocale: string
  /** Opens the dashboard on another month. */
  onMonthClick?: (month: string) => void
  /** Sizing for the card; defaults to the height cap it has in a grid cell. */
  className?: string
}

/** The balance a month ends with: the forecast from the current month on,
 * the real month-end balance before it. */
function monthValue(point: BalanceOverTimePoint | undefined): number | null {
  if (!point) return null
  return point.projected ?? point.actual
}

/**
 * Balance over time around the month being viewed: the money in the
 * accounts at each past month end, then the forecast with card bills taken
 * off when due (see `/dashboard/balance-over-time`).
 */
export function BalanceOverTimeChart({
  month, accountIds, enabled, currency, locale, uiLocale, onMonthClick, className,
}: BalanceOverTimeChartProps) {
  const { t } = useTranslation()
  const { mask, privacyMode, MASK } = usePrivacyMode()
  const thisMonth = currentMonth()

  const { data, isLoading } = useQuery({
    queryKey: ['dashboard', 'balance-over-time', month, accountIds ?? null],
    queryFn: () => dashboard.balanceOverTime(`${month}-01`, accountIds),
    enabled,
    placeholderData: (previous) => previous,
  })

  const points = useMemo(() => data ?? [], [data])
  const monthShort = (value: string) => {
    const [y, m] = value.split('-').map(Number)
    return new Date(y, m - 1, 2).toLocaleDateString(uiLocale, { month: 'short', year: '2-digit' })
  }
  const monthLong = (value: string) => {
    const [y, m] = value.split('-').map(Number)
    return new Date(y, m - 1, 2).toLocaleDateString(uiLocale, { month: 'long', year: 'numeric' })
  }
  const fmt = (v: number) => (privacyMode ? MASK : formatCurrency(v, currency, locale))

  const selectedIndex = points.findIndex((p) => p.month === month)
  const selected = selectedIndex >= 0 ? points[selectedIndex] : undefined
  const selectedValue = monthValue(selected)
  const previousValue = selectedIndex > 0 ? monthValue(points[selectedIndex - 1]) : null
  const change = selectedValue != null && previousValue != null ? selectedValue - previousValue : null
  const isForecast = month >= thisMonth
  // In the current month both series have a point; the selection marks the
  // forecast, which is the month-end figure the headline shows.
  const selectedSeries: Series = isForecast ? 'projected' : 'actual'

  const renderDot = (series: Series, color: string) =>
    function Dot(props: { cx?: number; cy?: number; index?: number; payload?: BalanceOverTimePoint }) {
      const { cx, cy, index, payload } = props
      const value = payload?.[series]
      const key = `${series}-${index}`
      if (cx == null || cy == null || value == null || Number.isNaN(cy)) return <g key={key} />
      if (payload?.month !== month || series !== selectedSeries) {
        return <circle key={key} cx={cx} cy={cy} r={3} fill={color} stroke="var(--card)" strokeWidth={1.5} />
      }
      return (
        <g key={key}>
          <circle cx={cx} cy={cy} r={10} fill={color} fillOpacity={0.15} />
          <circle cx={cx} cy={cy} r={6} fill="var(--card)" stroke={color} strokeWidth={3} />
          <text x={cx} y={cy - 16} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--foreground)">
            {privacyMode ? MASK : formatCurrency(value, currency, locale)}
          </text>
        </g>
      )
    }

  return (
    <div className={`bg-card rounded-xl border border-border shadow-sm flex flex-col ${className ?? 'max-h-[420px]'}`}>
      <div className="px-5 pt-5 pb-3 shrink-0">
        <div className="flex items-start justify-between gap-3 mb-0.5">
          <div>
            <p className="text-base font-bold text-foreground">{t('dashboard.balanceFlow')}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{t('dashboard.balanceOverTimeSubtitle')}</p>
          </div>
          {!isLoading && selectedValue != null && (
            <div className="text-right shrink-0">
              <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide">
                {t(isForecast ? 'dashboard.balanceProjectedAt' : 'dashboard.balanceAt', { month: monthShort(month) })}
              </p>
              <p className="text-lg font-bold tabular-nums text-foreground">
                {mask(formatCurrency(selectedValue, currency, locale))}
              </p>
              {change != null && (
                <p className={`text-[11px] font-medium tabular-nums ${change >= 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                  {mask(`${change > 0 ? '+' : ''}${formatCurrency(change, currency, locale)}`)}
                  {' '}
                  <span className="text-muted-foreground font-normal">{t('dashboard.balanceVsPrevMonth')}</span>
                </p>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 mt-2">
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="inline-block w-3 h-0.5 rounded-full" style={{ background: ACTUAL_COLOR }} />
            {t('dashboard.balanceActualLegend')}
          </span>
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="inline-block w-3 border-t-2 border-dashed" style={{ borderColor: PROJECTED_COLOR }} />
            {t('dashboard.balanceProjectedLegend')}
          </span>
        </div>
      </div>
      <div className="px-1 pb-4 flex-1 min-h-[220px]">
        {isLoading ? (
          <Skeleton className="h-full w-full" />
        ) : points.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={points}
              margin={{ top: 28, right: 16, left: 0, bottom: 0 }}
              className={onMonthClick ? 'cursor-pointer' : undefined}
              onClick={(state) => {
                const idx = Number((state as { activeTooltipIndex?: number | string } | null)?.activeTooltipIndex)
                const point = Number.isInteger(idx) ? points[idx] : undefined
                if (point && point.month !== month) onMonthClick?.(point.month)
              }}
            >
              <defs>
                <linearGradient id="balanceActualGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={ACTUAL_COLOR} stopOpacity={0.18} />
                  <stop offset="95%" stopColor={ACTUAL_COLOR} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <XAxis
                dataKey="month"
                tickFormatter={monthShort}
                tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }}
                axisLine={false}
                tickLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                tickFormatter={(v) => (privacyMode ? '' : v === 0 ? '0' : formatCurrency(v, currency, locale))}
                tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }}
                axisLine={false}
                tickLine={false}
                width={92}
                tickCount={5}
                domain={[
                  (dataMin: number) => Math.min(0, Math.floor(dataMin / 100) * 100),
                  (dataMax: number) => Math.max(0, Math.ceil(dataMax / 100) * 100),
                ]}
              />
              <ReferenceLine
                x={thisMonth}
                stroke="var(--border)"
                strokeDasharray="3 3"
                label={{ value: t('dashboard.balanceToday'), position: 'insideTopLeft', fontSize: 10, fill: 'var(--muted-foreground)' }}
              />
              <RechartsTooltip
                cursor={{ stroke: 'var(--muted-foreground)', strokeOpacity: 0.4 }}
                formatter={(value, name) => [
                  value != null ? fmt(Number(value)) : '—',
                  name === 'actual'
                    ? t('dashboard.balanceActualLegend')
                    : t('dashboard.balanceProjectedLegend'),
                ]}
                labelFormatter={(value) => monthLong(String(value))}
                contentStyle={{
                  background: 'var(--card)',
                  color: 'var(--foreground)',
                  border: '1px solid var(--border)',
                  borderRadius: '0.75rem',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                  fontSize: '12px',
                }}
              />
              <Area
                type="monotone"
                dataKey="actual"
                stroke={ACTUAL_COLOR}
                strokeWidth={2}
                fill="url(#balanceActualGrad)"
                dot={renderDot('actual', ACTUAL_COLOR)}
                activeDot={{ r: 5, fill: ACTUAL_COLOR, stroke: 'var(--card)', strokeWidth: 2 }}
                connectNulls={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="projected"
                stroke={PROJECTED_COLOR}
                strokeWidth={2}
                strokeDasharray="5 4"
                dot={renderDot('projected', PROJECTED_COLOR)}
                activeDot={{ r: 5, fill: PROJECTED_COLOR, stroke: 'var(--card)', strokeWidth: 2 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <p className="text-muted-foreground text-sm text-center py-12">{t('dashboard.noData')}</p>
        )}
      </div>
    </div>
  )
}
