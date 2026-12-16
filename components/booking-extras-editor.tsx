'use client'

import { Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PAYMENT_METHOD_OPTIONS } from '@/lib/booking-payments'
import {
  EXTRA_TYPES, EXTRA_TYPE_LABELS, bookingTotals, isTripOrTransfer, owedToVendor, round2, type ExtraType,
} from '@/lib/booking-extras'

/** An extra as the form holds it: strings, so half-typed amounts stay as typed. */
export type ExtraDraft = {
  type: ExtraType; description: string; chargeDate: string; amount: string
  vendorName: string; vendorVatRegistered: boolean; stoReceived: string
  paidAmount: string; paidOn: string; paidMethod: string
}

export const emptyExtra = (type: ExtraType, chargeDate: string): ExtraDraft => ({
  type, description: '', chargeDate, amount: '', vendorName: '', vendorVatRegistered: false, stoReceived: '',
  paidAmount: '', paidOn: '', paidMethod: '',
})

/** A stored extra (as GET /api/bookings/[id]/extras returns it) as a form row. */
export function extraToDraft(e: {
  type: ExtraType; description: string; chargeDate: string; amount: number; vendorName: string | null
  vendorVatRegistered: boolean | null; stoReceived: number | null; paidAmount: number; paidOn: string | null; paidMethod: string | null
}): ExtraDraft {
  return {
    type: e.type, description: e.description, chargeDate: e.chargeDate, amount: String(e.amount),
    vendorName: e.vendorName ?? '', vendorVatRegistered: !!e.vendorVatRegistered,
    stoReceived: e.stoReceived == null ? '' : String(e.stoReceived),
    paidAmount: e.paidAmount ? String(e.paidAmount) : '', paidOn: e.paidOn ?? '', paidMethod: e.paidMethod ?? '',
  }
}

/** What the form sends: rows with anything typed in (blank rows left out). */
export function extrasToPayload(drafts: ExtraDraft[]) {
  return drafts
    .filter(d => d.description.trim() !== '' || d.amount.trim() !== '')
    .map(d => {
      const trip = isTripOrTransfer(d.type)
      return {
        type: d.type,
        description: d.description.trim(),
        chargeDate: d.chargeDate,
        amount: d.amount,
        vendorName: trip ? d.vendorName.trim() || null : null,
        vendorVatRegistered: trip ? d.vendorVatRegistered : null,
        stoReceived: trip ? d.stoReceived : null,
        paidAmount: d.paidAmount || '0',
        paidOn: d.paidOn || null,
        paidMethod: d.paidMethod || null,
      }
    })
}

const num = (s: string) => parseFloat(s) || 0
const R = (n: number) => `R ${n.toFixed(2)}`

/**
 * Extra charges on a booking, each with what has been paid on it, and the booking's
 * totals: the room, food and drinks, day trips and transfers, and what the guest owes.
 */
export function BookingExtrasEditor({ extras, onChange, room, today }: {
  extras: ExtraDraft[]
  onChange: (next: ExtraDraft[]) => void
  room: { totalAmount: number; paid: number }
  today: string
}) {
  const inp = 'w-full rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300'
  const lbl = 'block text-[10px] font-semibold uppercase text-gray-400 mb-0.5'

  const update = <K extends keyof ExtraDraft>(i: number, k: K, v: ExtraDraft[K]) =>
    onChange(extras.map((e, j) => {
      if (j !== i) return e
      const next = { ...e, [k]: v }
      // Paying an amount usually means paying it today, by the usual method.
      if (k === 'paidAmount' && num(v as string) > 0 && !e.paidOn) next.paidOn = today
      return next
    }))
  const remove = (i: number) => onChange(extras.filter((_, j) => j !== i))

  const totals = bookingTotals(
    { totalAmount: room.totalAmount, depositPaid: room.paid, balanceDue: round2(room.totalAmount - room.paid) },
    extras.filter(e => e.amount.trim() !== '').map(e => ({
      type: e.type, amount: num(e.amount), paidAmount: num(e.paidAmount), stoReceived: isTripOrTransfer(e.type) ? num(e.stoReceived) : null,
    })),
  )

  return (
    <div className="rounded-lg border border-gray-200">
      <div className="flex items-center justify-between border-b border-gray-100 px-3 py-2">
        <span className="text-xs font-medium text-gray-600">Extra charges <span className="font-normal text-gray-400">(food and drinks, day trips, transfers)</span></span>
        <span className="text-xs text-gray-400">{extras.length === 0 ? 'None' : `${extras.length} charge${extras.length === 1 ? '' : 's'}`}</span>
      </div>

      <div className="divide-y divide-gray-100">
        {extras.map((e, i) => {
          const trip = isTripOrTransfer(e.type)
          const owed = trip ? owedToVendor({ type: e.type, amount: num(e.amount), stoReceived: num(e.stoReceived) }) : 0
          const balance = round2(num(e.amount) - num(e.paidAmount))
          return (
            <div key={i} className="space-y-2 px-3 py-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1.4fr_1.5fr_1fr_0.9fr_2rem]">
                <div>
                  <label className={lbl}>Type</label>
                  <select className={inp} value={e.type} onChange={ev => update(i, 'type', ev.target.value as ExtraType)}>
                    {EXTRA_TYPES.map(t => <option key={t} value={t}>{EXTRA_TYPE_LABELS[t]}</option>)}
                  </select>
                </div>
                <div>
                  <label className={lbl}>Description</label>
                  <input className={inp} value={e.description} onChange={ev => update(i, 'description', ev.target.value)}
                    placeholder={trip ? 'e.g. Kruger day trip' : 'e.g. Breakfast'} />
                </div>
                <div>
                  <label className={lbl}>Date</label>
                  <input type="date" className={inp} value={e.chargeDate} onChange={ev => update(i, 'chargeDate', ev.target.value)} />
                </div>
                <div>
                  <label className={lbl}>Charged (R)</label>
                  <input type="number" step="0.01" min={0} inputMode="decimal" onFocus={ev => ev.target.select()} className={inp}
                    value={e.amount} onChange={ev => update(i, 'amount', ev.target.value)} />
                </div>
                <button type="button" onClick={() => remove(i)} title="Remove this charge"
                  className="self-end justify-self-end rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600">
                  <Trash2 size={14} />
                </button>
              </div>

              {trip && (
                <div className="grid grid-cols-2 gap-2 rounded-md bg-gray-50 p-2 sm:grid-cols-[1.6fr_1fr_1fr_1fr]">
                  <div>
                    <label className={lbl}>Vendor</label>
                    <input className={inp} value={e.vendorName} onChange={ev => update(i, 'vendorName', ev.target.value)} placeholder="Who runs it" />
                  </div>
                  <label className="flex items-end gap-1.5 pb-2 text-xs text-gray-600">
                    <input type="checkbox" checked={e.vendorVatRegistered} onChange={ev => update(i, 'vendorVatRegistered', ev.target.checked)} />
                    Vendor VAT registered
                  </label>
                  <div>
                    <label className={lbl}>STO received (R)</label>
                    <input type="number" step="0.01" min={0} inputMode="decimal" onFocus={ev => ev.target.select()} className={inp}
                      value={e.stoReceived} onChange={ev => update(i, 'stoReceived', ev.target.value)} placeholder="0 if none" />
                  </div>
                  <div className="pb-2 text-xs text-gray-500 self-end">
                    Owed to vendor <span className="font-medium text-gray-900">{R(owed)}</span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_1fr_1fr]">
                <div>
                  <label className={lbl}>Paid (R)</label>
                  <input type="number" step="0.01" min={0} inputMode="decimal" onFocus={ev => ev.target.select()} className={inp}
                    value={e.paidAmount} onChange={ev => update(i, 'paidAmount', ev.target.value)} placeholder="0" />
                </div>
                <div>
                  <label className={lbl}>Date paid</label>
                  <input type="date" className={inp} value={e.paidOn} onChange={ev => update(i, 'paidOn', ev.target.value)} />
                </div>
                <div>
                  <label className={lbl}>Method</label>
                  <select className={inp} value={e.paidMethod} onChange={ev => update(i, 'paidMethod', ev.target.value)}>
                    <option value="">— Method —</option>
                    {PAYMENT_METHOD_OPTIONS.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
                <div className={cn('self-end pb-2 text-xs font-medium', balance > 0 ? 'text-red-600' : 'text-green-600')}>
                  Still owed {R(Math.max(balance, 0))}
                </div>
              </div>
            </div>
          )
        })}
      </div>

      <div className="flex flex-wrap gap-2 border-t border-gray-100 px-3 py-2">
        {EXTRA_TYPES.map(t => (
          <button key={t} type="button" onClick={() => onChange([...extras, emptyExtra(t, today)])}
            className="flex items-center gap-1 rounded-md border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50 hover:text-gray-900">
            <Plus size={12} /> {EXTRA_TYPE_LABELS[t]}
          </button>
        ))}
      </div>

      <div className="border-t border-gray-100 px-3 py-2 text-xs">
        <table className="w-full">
          <thead>
            <tr className="text-left text-[10px] font-semibold uppercase text-gray-400">
              <th className="py-1" /><th className="py-1 text-right">Charged</th><th className="py-1 text-right">Paid</th><th className="py-1 text-right">Balance</th>
            </tr>
          </thead>
          <tbody className="text-gray-700">
            {([
              ['Room', totals.room],
              ['Food and drinks', totals.foodAndDrinks],
              ['Day trips and transfers', totals.tripsAndTransfers],
            ] as const).map(([label, p]) => (
              <tr key={label}>
                <td className="py-0.5">{label}</td>
                <td className="py-0.5 text-right">{R(p.charged)}</td>
                <td className="py-0.5 text-right">{R(p.paid)}</td>
                <td className="py-0.5 text-right">{R(p.balance)}</td>
              </tr>
            ))}
            <tr className={cn('border-t border-gray-100 font-semibold', totals.balanceOwed > 0 ? 'text-red-700' : 'text-green-700')}>
              <td className="pt-1">Guest owes in total</td><td /><td />
              <td className="pt-1 text-right">{R(totals.balanceOwed)}</td>
            </tr>
          </tbody>
        </table>
        {totals.tripsAndTransfers.charged > 0 && (
          <p className="mt-1 text-gray-400">
            Of the trips and transfers, {R(totals.tripsAndTransfers.stoReceived)} is STO received (Kanaan revenue) and {R(totals.tripsAndTransfers.owedToVendors)} is owed to vendors.
          </p>
        )}
      </div>
    </div>
  )
}
