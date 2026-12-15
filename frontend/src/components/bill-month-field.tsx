import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { format } from 'date-fns'
import { Label } from '@/components/ui/label'
import { resolveDateFnsLocale } from '@/lib/date-fns-locale'

/** Years offered on each side of the selected one. */
const YEARS_EACH_SIDE = 3

const selectClass =
  'w-full border border-border rounded-md px-3 py-2 text-sm bg-card h-9 capitalize disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-ring/30 focus-visible:ring-[2px]'

/** The credit-card bill a transaction belongs to, picked as a month and a
 * year. `value` and `onChange` use `yyyy-MM`. */
export function BillMonthField({
  value,
  onChange,
  disabled,
}: {
  value: string
  onChange: (month: string) => void
  disabled?: boolean
}) {
  const { t, i18n } = useTranslation()
  const [year, month] = value.split('-').map(Number)
  const dateFnsLocale = resolveDateFnsLocale(i18n.language)

  const monthNames = useMemo(
    () => Array.from({ length: 12 }, (_, i) => format(new Date(2000, i, 1), 'LLLL', { locale: dateFnsLocale })),
    [dateFnsLocale],
  )
  const years = Array.from({ length: YEARS_EACH_SIDE * 2 + 1 }, (_, i) => year - YEARS_EACH_SIDE + i)
  const emit = (y: number, m: number) => onChange(`${y}-${String(m).padStart(2, '0')}`)

  return (
    <div className="space-y-2">
      <Label>
        {t('transactions.billMonth')}{' '}
        <span className="text-muted-foreground font-normal text-xs">({t('transactions.billMonthHint')})</span>
      </Label>
      <div className="grid grid-cols-2 gap-2">
        <select
          aria-label={t('transactions.billMonthMonth')}
          className={selectClass}
          value={month}
          disabled={disabled}
          onChange={e => emit(year, Number(e.target.value))}
        >
          {monthNames.map((name, i) => (
            <option key={i + 1} value={i + 1}>{name}</option>
          ))}
        </select>
        <select
          aria-label={t('transactions.billMonthYear')}
          className={selectClass}
          value={year}
          disabled={disabled}
          onChange={e => emit(Number(e.target.value), month)}
        >
          {years.map(y => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>
      </div>
    </div>
  )
}
