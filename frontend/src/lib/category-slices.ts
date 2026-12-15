/** Slices of the dashboard's category share pie: the month's spending split
 * by category. Kept apart from the chart so it can be tested on its own. */

/** Slices shown on their own; the rest fold into one "Others" slice, so the
 * chart never needs more colours than a reader can tell apart. */
const MAX_SLICES = 7
const OTHERS_COLOR = '#9CA3AF'
const FALLBACK_COLOR = '#6B7280'

export interface CategorySpendingSlice {
  category_id: string
  category_name: string
  category_color: string | null
  actual: number
}

export interface PieSlice {
  key: string
  name: string
  color: string
  value: number
  percent: number
  /** The categories behind the slice: one, or every folded one for Others. */
  categoryIds: string[]
}

/** Largest first, the tail folded into Others, each with its share of the
 * month's spending. Categories with nothing spent are left out. */
export function buildCategorySlices(
  categories: CategorySpendingSlice[],
  othersLabel: string,
): PieSlice[] {
  const spent = categories
    .filter((c) => c.actual > 0)
    .sort((a, b) => b.actual - a.actual)
  const total = spent.reduce((sum, c) => sum + c.actual, 0)
  if (total <= 0) return []

  const shown = spent.length > MAX_SLICES ? spent.slice(0, MAX_SLICES - 1) : spent
  const folded = spent.length > MAX_SLICES ? spent.slice(MAX_SLICES - 1) : []
  const slices: PieSlice[] = shown.map((c) => ({
    key: c.category_id,
    name: c.category_name,
    color: c.category_color || FALLBACK_COLOR,
    value: c.actual,
    percent: (c.actual / total) * 100,
    categoryIds: [c.category_id],
  }))
  if (folded.length > 0) {
    const value = folded.reduce((sum, c) => sum + c.actual, 0)
    slices.push({
      key: '__others__',
      name: othersLabel,
      color: OTHERS_COLOR,
      value,
      percent: (value / total) * 100,
      categoryIds: folded.map((c) => c.category_id),
    })
  }
  return slices
}

