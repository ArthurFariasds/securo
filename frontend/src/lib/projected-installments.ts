import type { ProjectedInstallment, Transaction } from '../types'

/**
 * A card parcel the bank has not sent yet, as a virtual list row. `virtual`
 * makes lists show the "projected" badge and keeps the row out of editing
 * and selection. Status is "posted" so no pending/post-today control shows
 * on a row that does not exist. The id is stable per parcel, and the row
 * goes away by itself once the real parcel syncs.
 */
export function projectedInstallmentToTransaction(p: ProjectedInstallment): Transaction {
  return {
    id: p.id,
    user_id: '',
    account_id: p.account_id,
    category_id: p.category_id,
    category: p.category_name || p.category_icon || p.category_color
      ? {
          id: p.category_id ?? '',
          user_id: '',
          group_id: null,
          name: p.category_name ?? '',
          icon: p.category_icon ?? '',
          color: p.category_color ?? '',
          is_system: false,
          is_hidden: false,
          treat_as_transfer: false,
          is_ignored: false,
        }
      : null,
    external_id: null,
    description: p.description,
    original_description: null,
    amount: p.amount,
    currency: p.currency,
    date: p.date,
    type: 'debit',
    source: 'projected',
    status: 'posted',
    payee: null,
    payee_id: null,
    payee_name: null,
    notes: null,
    transfer_pair_id: null,
    amount_primary: null,
    fx_rate_used: null,
    fx_fallback: false,
    installment_series_id: null,
    installment_number: p.installment_number,
    total_installments: p.total_installments,
    installment_total_amount: p.installment_total_amount,
    installment_purchase_date: p.installment_purchase_date,
    bill_id: null,
    effective_bill_date: null,
    recurring_transaction_id: null,
    splits: [],
    is_ignored: false,
    virtual: true,
  }
}

/** `combine` for useQueries over several cards: one flat list. Module-level
 * so its identity is stable and TanStack only recombines on new data. */
export function flattenProjectedInstallments(
  results: { data?: ProjectedInstallment[] }[],
): ProjectedInstallment[] {
  return results.flatMap(r => r.data ?? [])
}

/** Merge virtual rows into a list sorted newest first, keeping that order. */
export function mergeNewestFirst(items: Transaction[], projected: Transaction[]): Transaction[] {
  if (projected.length === 0) return items
  return [...items, ...projected].sort((a, b) => b.date.localeCompare(a.date))
}
