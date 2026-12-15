import { describe, expect, it } from 'vitest'

import {
  isBillPaid,
  billDueDateForMonth,
  billRange,
  billWindowForMonth,
  closeDateForBill,
  currentBillMonth,
  cycleBillDueDate,
  isOpenCycleWindow,
  lastBillMonth,
  resolveBillOverride,
} from './credit-card-cycle'

describe('closeDateForBill', () => {
  it('takes the close day of the due date month when it falls on or before the due date', () => {
    expect(closeDateForBill('2026-03-25', 16)).toBe('2026-03-16')
  })

  it('falls back to the previous month when the close day is after the due date', () => {
    expect(closeDateForBill('2026-03-05', 28)).toBe('2026-02-28')
  })

  it('clamps a close day that the month does not have', () => {
    expect(closeDateForBill('2026-03-05', 31)).toBe('2026-02-28')
  })

  it('crosses the year boundary', () => {
    expect(closeDateForBill('2026-01-05', 20)).toBe('2025-12-20')
  })

  it('returns the due date when no close day is configured', () => {
    expect(closeDateForBill('2026-03-25', null)).toBe('2026-03-25')
  })
})

describe('isOpenCycleWindow', () => {
  // Card closing on the 16th, bill due on the 25th. The newest bill is due
  // 2026-03-25, so the open cycle runs from 2026-03-16.
  const newestDue = '2026-03-25'
  const closeDay = 16

  it('accepts the cycle-math window the next-cycle arrow produces', () => {
    expect(isOpenCycleWindow('2026-03-16', newestDue, closeDay)).toBe(true)
  })

  it('accepts a window that starts inside the open cycle', () => {
    expect(isOpenCycleWindow('2026-03-20', newestDue, closeDay)).toBe(true)
  })

  it('rejects a hand-edited window that reaches back into billed history', () => {
    // Regression: picking 19/02 to 20/03 used to be read as the open cycle
    // because the end date matched no bill, and the resulting unbilled_only
    // hid every transaction the closed bills already carry.
    expect(isOpenCycleWindow('2026-02-19', newestDue, closeDay)).toBe(false)
  })

  it('rejects a window covering the whole history', () => {
    expect(isOpenCycleWindow('2025-01-01', newestDue, closeDay)).toBe(false)
  })

  it('rejects the day before the open cycle starts', () => {
    expect(isOpenCycleWindow('2026-03-15', newestDue, closeDay)).toBe(false)
  })

  it('handles a close day later in the month than the due day', () => {
    // Closes on the 28th, due on the 5th of the next month: the open cycle
    // starts 2026-02-28, before the newest bill's own due date.
    expect(isOpenCycleWindow('2026-02-28', '2026-03-05', 28)).toBe(true)
    expect(isOpenCycleWindow('2026-02-01', '2026-03-05', 28)).toBe(false)
  })

  it('falls back to the due date when the account has no close day', () => {
    expect(isOpenCycleWindow('2026-03-26', newestDue, null)).toBe(true)
    expect(isOpenCycleWindow('2026-03-20', newestDue, null)).toBe(false)
  })

  it('is false without a window start', () => {
    expect(isOpenCycleWindow('', newestDue, closeDay)).toBe(false)
  })
})

describe('cycleBillDueDate', () => {
  it('puts a purchase before the close into the bill due after that close', () => {
    // close 25 / due 5: a purchase on 10-20 closes 10-25, due 11-05
    expect(cycleBillDueDate('2026-10-20', 25, 5)).toBe('2026-11-05')
  })

  it('puts a purchase on the close day into the next bill', () => {
    expect(cycleBillDueDate('2026-10-25', 25, 5)).toBe('2026-12-05')
  })

  it('puts a late-month purchase into the following month when the close is early', () => {
    // close 28 / due 10: 10-27 makes the November bill, 10-30 already the December one
    expect(cycleBillDueDate('2026-10-30', 28, 10)).toBe('2026-12-10')
    expect(cycleBillDueDate('2026-10-27', 28, 10)).toBe('2026-11-10')
  })

  it('clamps days the month does not have and crosses the year', () => {
    expect(cycleBillDueDate('2026-12-31', 31, 30)).toBe('2027-02-28')
    expect(cycleBillDueDate('2027-01-31', 31, 30)).toBe('2027-03-30')
  })

  it('returns null without both cycle days', () => {
    expect(cycleBillDueDate('2026-10-20', null, 5)).toBeNull()
    expect(cycleBillDueDate('2026-10-20', 25, undefined)).toBeNull()
  })
})

describe('currentBillMonth', () => {
  const bills = [{ id: 'b1', due_date: '2026-11-08' }]

  it('prefers the manual override', () => {
    expect(currentBillMonth(
      { date: '2026-10-20', effective_bill_date: '2027-01-05', bill_id: 'b1' }, bills, 25, 5,
    )).toBe('2027-01')
  })

  it('uses the linked provider bill over cycle math', () => {
    expect(currentBillMonth(
      { date: '2026-10-28', effective_bill_date: null, bill_id: 'b1' }, bills, 25, 5,
    )).toBe('2026-11')
  })

  it('falls back to cycle math', () => {
    expect(currentBillMonth(
      { date: '2026-10-28', effective_bill_date: null, bill_id: null }, bills, 25, 5,
    )).toBe('2026-12')
  })
})

describe('billDueDateForMonth', () => {
  const bills = [{ due_date: '2026-11-08' }]

  it('names a provider bill by its own due date', () => {
    expect(billDueDateForMonth('2026-11', bills, 5)).toBe('2026-11-08')
  })

  it('uses the due day for months with no provider bill', () => {
    expect(billDueDateForMonth('2026-12', bills, 5)).toBe('2026-12-05')
    expect(billDueDateForMonth('2027-02', [], 31)).toBe('2027-02-28')
  })

  it('returns null with no bill and no due day', () => {
    expect(billDueDateForMonth('2026-12', bills, null)).toBeNull()
  })
})

describe('resolveBillOverride', () => {
  const base = { autoMonth: '2026-12', originalOverride: null, bills: [{ due_date: '2026-11-08' }], dueDay: 10 }

  it('keeps the existing override when no month was picked', () => {
    expect(resolveBillOverride({ ...base, chosenMonth: null })).toBeNull()
    expect(resolveBillOverride({ ...base, chosenMonth: null, originalOverride: '2027-01-10' })).toBe('2027-01-10')
  })

  it('leaves no override when the automatic month is picked', () => {
    expect(resolveBillOverride({ ...base, chosenMonth: '2026-12' })).toBeNull()
    expect(resolveBillOverride({ ...base, chosenMonth: '2026-12', originalOverride: '2027-01-10' })).toBeNull()
  })

  it('keeps an override whose month is picked again', () => {
    expect(resolveBillOverride({ ...base, chosenMonth: '2027-01', originalOverride: '2027-01-12' })).toBe('2027-01-12')
  })

  it('names another month by its bill due date', () => {
    expect(resolveBillOverride({ ...base, chosenMonth: '2026-11' })).toBe('2026-11-08')
    expect(resolveBillOverride({ ...base, chosenMonth: '2027-02' })).toBe('2027-02-10')
  })
})

describe('billWindowForMonth', () => {
  const bills = [
    { id: 'b1', due_date: '2026-09-10' },
    { id: 'b2', due_date: '2026-10-10' },
  ]

  it('uses the provider bill due that month, bounded by its cycle closes', () => {
    expect(billWindowForMonth('2026-10', 3, 10, bills)).toEqual({
      start: '2026-09-03',
      end: '2026-10-02',
      billId: 'b2',
      unbilledOnly: false,
      dueDate: '2026-10-10',
      closeDate: '2026-10-03',
    })
  })

  it('starts the oldest bill one cycle before its close', () => {
    expect(billWindowForMonth('2026-09', 3, 10, bills).start).toBe('2026-08-03')
  })

  it('falls back to cycle math after the newest bill and asks for unbilled rows only', () => {
    expect(billWindowForMonth('2026-11', 3, 10, bills)).toEqual({
      start: '2026-10-03',
      end: '2026-11-02',
      unbilledOnly: true,
      dueDate: '2026-11-10',
      closeDate: '2026-11-03',
    })
  })

  it('keeps billed history when the cycle-math window predates the newest bill', () => {
    expect(billWindowForMonth('2026-08', 3, 10, bills).unbilledOnly).toBe(false)
  })

  it('closes in the previous month when the due day comes before the close day', () => {
    const w = billWindowForMonth('2026-03', 28, 5, [])
    expect(w.closeDate).toBe('2026-02-28')
    expect(w.start).toBe('2026-01-28')
    expect(w.end).toBe('2026-02-27')
  })

  it('uses the calendar month without a close day', () => {
    expect(billWindowForMonth('2026-02', null, null, [])).toMatchObject({
      start: '2026-02-01',
      end: '2026-02-28',
      unbilledOnly: false,
    })
  })
})

describe('billRange', () => {
  // Closes on the 30th, due on the 10th: the bill due 2026-12-10 closes on
  // 2026-11-30 and covers purchases from the previous close, 2026-10-30.
  const nov = { due_date: '2026-11-10' }
  const dec = { due_date: '2026-12-10' }

  it('runs from the previous close to the day before its own close', () => {
    expect(billRange(dec, nov, 30)).toEqual({ start: '2026-10-30', end: '2026-11-29' })
  })

  it('does not start after the previous due date, which dropped the purchases before it', () => {
    expect(billRange(dec, nov, 30).start < '2026-11-11').toBe(true)
  })

  it('matches the cycle-math window of the same cycle', () => {
    // Same range the open-cycle math gives for a date inside that cycle.
    expect(billRange(dec, null, 30)).toEqual(billRange(dec, nov, 30))
  })

  it('keeps the due-date window without a close day', () => {
    expect(billRange(dec, nov, null)).toEqual({ start: '2026-11-11', end: '2026-12-10' })
    expect(billRange(dec, null, null).start).toBe('2026-10-26')
  })
})

describe('lastBillMonth', () => {
  const base = { closeDay: 25, dueDay: 1, lastProjectedDue: null, today: '2026-12-05' }

  it('is the bill still accruing when nothing comes after it', () => {
    // Bought on 5 Dec, closes on 25 Dec, due on 1 Jan.
    expect(lastBillMonth({ ...base, bills: [{ due_date: '2026-12-01' }] })).toBe('2027-01')
  })

  it('reaches the bill the last projected installment falls on', () => {
    expect(lastBillMonth({ ...base, bills: [], lastProjectedDue: '2027-06-01' })).toBe('2027-06')
  })

  it('reaches a bill the provider already sent further ahead', () => {
    expect(lastBillMonth({ ...base, bills: [{ due_date: '2027-02-01' }] })).toBe('2027-02')
  })

  it('falls back to this month without a close and due day', () => {
    expect(lastBillMonth({ ...base, closeDay: null, dueDay: null, bills: [] })).toBe('2026-12')
  })
})

describe('isBillPaid', () => {
  const statuses = [
    { due_date: '2026-11-10', is_paid: true },
    { due_date: '2026-12-10', is_paid: false },
  ]

  it('finds the bill due in the same month, whatever the day', () => {
    expect(isBillPaid(statuses, '2026-11-08')).toBe(true)
    expect(isBillPaid(statuses, '2026-12-10')).toBe(false)
  })

  it('is false when the bill or the due date is not known', () => {
    expect(isBillPaid(statuses, '2027-01-10')).toBe(false)
    expect(isBillPaid(statuses, null)).toBe(false)
    expect(isBillPaid(undefined, '2026-11-10')).toBe(false)
  })
})
