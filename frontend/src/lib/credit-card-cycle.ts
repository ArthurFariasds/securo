import { addDays, format, parseISO } from 'date-fns'

/** Derive a bill's cycle close date from the account's statement_close_day.
 * Pluggy doesn't expose the close date directly, but it's recoverable: the
 * close is the most recent occurrence of close_day on or before the bill's
 * due_date. Falls back to due_date when close_day is not configured. */
export function closeDateForBill(billDueDate: string, closeDay: number | null | undefined): string {
  if (!closeDay) return billDueDate
  const due = parseISO(billDueDate + 'T00:00:00')
  const y = due.getFullYear()
  const m = due.getMonth()
  const lastThis = new Date(y, m + 1, 0).getDate()
  const sameMonth = new Date(y, m, Math.min(closeDay, lastThis))
  if (sameMonth.getTime() <= due.getTime()) {
    return format(sameMonth, 'yyyy-MM-dd')
  }
  const py = m === 0 ? y - 1 : y
  const pm = m === 0 ? 11 : m - 1
  const lastPrev = new Date(py, pm + 1, 0).getDate()
  return format(new Date(py, pm, Math.min(closeDay, lastPrev)), 'yyyy-MM-dd')
}

/** True when `windowStart` falls inside the cycle that is still open, meaning
 * every transaction in the window is by definition unbilled.
 *
 * This is the question `unbilled_only` answers on the backend: it drops every
 * transaction already linked to a bill, which is right for the open cycle
 * (whose window overlaps the newest closed bill's range, so without it the
 * closed bill's charges would double-count) and wrong for anything else.
 *
 * The open cycle starts on the newest bill's close day, since the close day
 * itself opens the next cycle. A window starting before that covers billed
 * history, and the caller must not ask for unbilled transactions only, or the
 * history disappears.
 *
 * Both arguments are `yyyy-MM-dd`, which compares chronologically as a string.
 */
export function isOpenCycleWindow(
  windowStart: string,
  newestBillDueDate: string,
  closeDay: number | null | undefined,
): boolean {
  if (!windowStart) return false
  return windowStart >= closeDateForBill(newestBillDueDate, closeDay)
}

function clampDay(year: number, month: number, day: number): Date {
  return new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()))
}

/** The purchase window of a provider bill: the cycle that closes on that
 * bill, [previous close, close - 1]. A purchase ON the close day belongs to
 * the next bill (Brazilian convention), matching `creditCardCycleBoundaries`
 * on the account page, so a bill's window and the cycle-math window of the
 * same cycle are the same range.
 *
 * Bounding a bill by due dates instead ([previous due + 1, due]) dropped the
 * purchases made between the close and the previous due date whenever the
 * provider had not yet linked them to the bill (pending charges of a bill
 * that just closed).
 *
 * Without a close day there is no cycle to recover, so the window runs from
 * the day after the previous bill's due date (45 days back for the oldest
 * bill) to this bill's due date. */
export function billRange(
  bill: { due_date: string },
  prevBill: { due_date: string } | null,
  closeDay: number | null | undefined,
): { start: string; end: string } {
  if (!closeDay) {
    const due = parseISO(bill.due_date + 'T00:00:00')
    const start = prevBill ? addDays(parseISO(prevBill.due_date + 'T00:00:00'), 1) : addDays(due, -45)
    return { start: format(start, 'yyyy-MM-dd'), end: bill.due_date }
  }
  const close = parseISO(closeDateForBill(bill.due_date, closeDay) + 'T00:00:00')
  const monthBefore = format(clampDay(close.getFullYear(), close.getMonth() - 1, closeDay), 'yyyy-MM-dd')
  const prevClose = prevBill ? closeDateForBill(prevBill.due_date, closeDay) : monthBefore
  const closeStr = format(close, 'yyyy-MM-dd')
  return {
    // Two bills recovering the same close (irregular due dates) would leave
    // an empty window; fall back to one cycle back.
    start: prevClose < closeStr ? prevClose : monthBefore,
    end: format(addDays(close, -1), 'yyyy-MM-dd'),
  }
}

/** The due date of the bill a purchase falls into by cycle math alone.
 *
 * Mirrors the backend's `compute_effective_date`: the cycle ends on the first
 * close day strictly after the purchase (a purchase ON the close day belongs
 * to the next bill), and that bill is due on the first due day strictly after
 * the close. Returns null when either day is not configured. */
export function cycleBillDueDate(
  purchaseDate: string,
  closeDay: number | null | undefined,
  dueDay: number | null | undefined,
): string | null {
  if (!closeDay || !dueDay) return null
  const d = parseISO(purchaseDate + 'T00:00:00')
  let close = clampDay(d.getFullYear(), d.getMonth(), closeDay)
  if (close <= d) close = clampDay(d.getFullYear(), d.getMonth() + 1, closeDay)
  let due = clampDay(close.getFullYear(), close.getMonth(), dueDay)
  if (due <= close) due = clampDay(close.getFullYear(), close.getMonth() + 1, dueDay)
  return format(due, 'yyyy-MM-dd')
}

/** The bill month (`yyyy-MM`) a statement row currently sits in.
 *
 * Resolution follows the backend's own precedence: a manual override names
 * its bill by due date; a row linked to a provider bill sits in that bill;
 * anything else falls into the bill cycle math assigns its purchase date to. */
export function currentBillMonth(
  tx: { date: string; effective_bill_date: string | null; bill_id: string | null },
  bills: { id: string; due_date: string }[],
  closeDay: number | null | undefined,
  dueDay: number | null | undefined,
): string | null {
  if (tx.effective_bill_date) return tx.effective_bill_date.slice(0, 7)
  const linked = tx.bill_id ? bills.find(b => b.id === tx.bill_id) : undefined
  if (linked) return linked.due_date.slice(0, 7)
  return cycleBillDueDate(tx.date, closeDay, dueDay)?.slice(0, 7) ?? null
}

/** The due date that names the bill of `month` (`yyyy-MM`), which is what a
 * manual `effective_bill_date` must hold to move a row into that bill.
 *
 * A provider bill due that month wins, so the backend links the row to it;
 * otherwise the cycle-math due date of that month. Null without a due day. */
export function billDueDateForMonth(
  month: string,
  bills: { due_date: string }[],
  dueDay: number | null | undefined,
): string | null {
  const real = bills.find(b => b.due_date.startsWith(month + '-'))
  if (real) return real.due_date
  if (!dueDay) return null
  const [y, m] = month.split('-').map(Number)
  return format(clampDay(y, m - 1, dueDay), 'yyyy-MM-dd')
}

/** The manual `effective_bill_date` to save for the bill month picked in the
 * transaction dialog.
 *
 * - Nothing picked: keep whatever override the row already had.
 * - The month the automatic logic gives: null, so the row follows the
 *   automatic cycle again with no override left behind.
 * - The month of the override the row already had: keep it as it is.
 * - Any other month: that month's bill due date. */
export function resolveBillOverride({
  chosenMonth, autoMonth, originalOverride, bills, dueDay,
}: {
  chosenMonth: string | null
  autoMonth: string | null
  originalOverride: string | null
  bills: { due_date: string }[]
  dueDay: number | null | undefined
}): string | null {
  if (chosenMonth === null) return originalOverride
  if (chosenMonth === autoMonth) return null
  if (originalOverride && originalOverride.startsWith(chosenMonth + '-')) return originalOverride
  return billDueDateForMonth(chosenMonth, bills, dueDay) ?? originalOverride
}

/** The window of the bill named after `month` (`yyyy-MM`), that is, the bill
 * due that month (Brazilian convention, same as the account page labels).
 *
 * - A provider bill due that month wins: its window is `billRange` (the
 *   cycle closing on it), and `billId` is set so the backend counts the
 *   charges the bank linked to it. The account page bounds bills the same
 *   way, so it recognizes the window as that bill.
 * - Otherwise, with a close day, the cycle that closes before that month's
 *   due date: [previous close, close - 1]. `unbilledOnly` is set when that
 *   window is the cycle still open, so a closed bill's charges that overlap
 *   it are not counted twice.
 * - Without a close day there are no cycles, so the calendar month.
 *
 * `bills` must be sorted oldest first. */
export function billWindowForMonth(
  month: string,
  closeDay: number | null | undefined,
  dueDay: number | null | undefined,
  bills: { id: string; due_date: string }[],
): { start: string; end: string; billId?: string; unbilledOnly: boolean; dueDate: string | null; closeDate: string | null } {
  const [y, m] = month.split('-').map(Number)
  const idx = bills.findIndex(b => b.due_date.startsWith(month + '-'))
  if (idx >= 0) {
    const bill = bills[idx]
    const prev = idx > 0 ? bills[idx - 1] : null
    const { start, end } = billRange(bill, prev, closeDay)
    return {
      start,
      end,
      billId: bill.id,
      unbilledOnly: false,
      dueDate: bill.due_date,
      closeDate: closeDay ? closeDateForBill(bill.due_date, closeDay) : null,
    }
  }
  if (closeDay) {
    const dueDate = dueDay ? format(clampDay(y, m - 1, dueDay), 'yyyy-MM-dd') : null
    // With a due day the bill closes on the last close day on/before it;
    // without one, the bill of the month is the cycle closing that month.
    const close = dueDate
      ? parseISO(closeDateForBill(dueDate, closeDay) + 'T00:00:00')
      : clampDay(y, m - 1, closeDay)
    const prevClose = clampDay(close.getFullYear(), close.getMonth() - 1, closeDay)
    const start = format(prevClose, 'yyyy-MM-dd')
    const newest = bills[bills.length - 1]
    return {
      start,
      end: format(addDays(close, -1), 'yyyy-MM-dd'),
      unbilledOnly: !!newest && isOpenCycleWindow(start, newest.due_date, closeDay),
      dueDate,
      closeDate: format(close, 'yyyy-MM-dd'),
    }
  }
  const last = new Date(y, m, 0).getDate()
  return {
    start: `${month}-01`,
    end: `${month}-${String(last).padStart(2, '0')}`,
    unbilledOnly: false,
    dueDate: dueDay ? format(clampDay(y, m - 1, dueDay), 'yyyy-MM-dd') : null,
    closeDate: null,
  }
}

/** The last bill month (`yyyy-MM`) a card has anything on: a bill the
 * provider sent, the bill still accruing (the one today's purchases go to),
 * or a bill a projected installment is due on. Month navigation stops
 * there, since every month after it would be empty.
 *
 * Without a close and due day the open bill falls back to this month. */
export function lastBillMonth({
  bills, closeDay, dueDay, lastProjectedDue, today,
}: {
  bills: { due_date: string }[]
  closeDay: number | null | undefined
  dueDay: number | null | undefined
  lastProjectedDue: string | null | undefined
  today: string
}): string {
  const months = [
    (cycleBillDueDate(today, closeDay, dueDay) ?? today).slice(0, 7),
    ...bills.map(b => b.due_date.slice(0, 7)),
  ]
  if (lastProjectedDue) months.push(lastProjectedDue.slice(0, 7))
  return months.reduce((a, b) => (b > a ? b : a))
}

/** Whether the bill due in the month of `dueDate` is paid, by the bill
 * statuses the backend reports (which cover the bills the bank has not sent
 * yet too). False when the due date or the statuses are not known. */
export function isBillPaid(
  statuses: { due_date: string; is_paid: boolean }[] | undefined,
  dueDate: string | null | undefined,
): boolean {
  if (!statuses || !dueDate) return false
  const month = dueDate.slice(0, 7)
  return statuses.some((s) => s.is_paid && s.due_date.startsWith(month + '-'))
}
