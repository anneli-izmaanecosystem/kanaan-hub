'use client'

import { Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PAYMENT_METHOD_OPTIONS } from '@/lib/booking-payments'

/** A payment row as the form holds it: strings, so half-typed amounts stay as typed. */
export type PaymentDraft = { amount: string; paidOn: string; method: string; note: string }

export const emptyPayment = (method = '', paidOn = ''): PaymentDraft => ({ amount: '', paidOn, method, note: '' })

/** The payments the form will save: rows with an amount or a date (blank rows are left out). */
export function draftsToPayload(drafts: PaymentDraft[]) {
  return drafts
    .filter(d => d.amount.trim() !== '' || d.paidOn !== '')
    .map(d => ({ amount: d.amount, paidOn: d.paidOn, method: d.method || null, note: d.note.trim() || null }))
}

export function paidTotal(drafts: PaymentDraft[]) {
  return Math.round(drafts.reduce((s, d) => s + (parseFloat(d.amount) || 0), 0) * 100) / 100
}

/**
 * The booking's payments, one row each (amount, date paid, method, note). A booking can
 * have any number; a deposit and then the balance is the usual pair.
 */
export function BookingPaymentsEditor({ payments, onChange, totalAmount, defaultMethod, today }: {
  payments: PaymentDraft[]
  onChange: (next: PaymentDraft[]) => void
  totalAmount: string
  defaultMethod: string
  today: string
}) {
  const inp = 'w-full rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300'
  const total = parseFloat(totalAmount) || 0
  const paid = paidTotal(payments)
  const balance = Math.round((total - paid) * 100) / 100

  const update = (i: number, k: keyof PaymentDraft, v: string) =>
    onChange(payments.map((p, j) => (j === i ? { ...p, [k]: v } : p)))
  const remove = (i: number) => onChange(payments.filter((_, j) => j !== i))
  const add = () => {
    // A new payment starts as "the rest of the balance, today", the usual case.
    const next = emptyPayment(defaultMethod, today)
    if (balance > 0) next.amount = String(balance)
    onChange([...payments, next])
  }

  return (
    <div className="rounded-lg border border-gray-200">
      <div className="flex items-center justify-between border-b border-gray-100 px-3 py-2">
        <span className="text-xs font-medium text-gray-600">Payments received</span>
        <span className="text-xs text-gray-400">
          {payments.length === 0 ? 'None yet' : `${payments.length} payment${payments.length === 1 ? '' : 's'}`}
        </span>
      </div>

      {payments.length > 0 && (
        <div className="divide-y divide-gray-100">
          <div className="hidden sm:grid grid-cols-[2rem_1fr_1fr_1fr_1.4fr_2rem] gap-2 px-3 pt-2 text-[10px] font-semibold uppercase text-gray-400">
            <span>#</span><span>Amount (R)</span><span>Date paid</span><span>Method</span><span>Note</span><span />
          </div>
          {payments.map((p, i) => (
            <div key={i} className="grid grid-cols-2 sm:grid-cols-[2rem_1fr_1fr_1fr_1.4fr_2rem] items-center gap-2 px-3 py-2">
              <span className="hidden sm:block text-xs text-gray-400">{i + 1}</span>
              <input type="number" step="0.01" inputMode="decimal" min={0} placeholder="Amount"
                aria-label={`Payment ${i + 1} amount`} onFocus={e => e.target.select()}
                className={inp} value={p.amount} onChange={e => update(i, 'amount', e.target.value)} />
              <input type="date" aria-label={`Payment ${i + 1} date`}
                className={inp} value={p.paidOn} onChange={e => update(i, 'paidOn', e.target.value)} />
              <select aria-label={`Payment ${i + 1} method`} className={inp} value={p.method} onChange={e => update(i, 'method', e.target.value)}>
                <option value="">— Method —</option>
                {PAYMENT_METHOD_OPTIONS.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
              <input placeholder="Note (optional)" aria-label={`Payment ${i + 1} note`}
                className={inp} value={p.note} onChange={e => update(i, 'note', e.target.value)} />
              <button type="button" onClick={() => remove(i)} title="Remove this payment"
                className="justify-self-end rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600">
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-gray-100 px-3 py-2">
        <button type="button" onClick={add}
          className="flex items-center gap-1 rounded-md border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50 hover:text-gray-900">
          <Plus size={12} /> Add payment
        </button>
        <div className="flex items-center gap-4 text-xs">
          <span className="text-gray-500">Paid <span className="font-medium text-gray-900">R {paid.toFixed(2)}</span></span>
          {totalAmount !== '' && (
            <span className={cn('font-medium', balance > 0 ? 'text-red-600' : 'text-green-600')}>
              Balance R {balance.toFixed(2)}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
