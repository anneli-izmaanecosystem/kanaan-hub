'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronLeft } from 'lucide-react'
import { cn, fmt, fmtDate, getJson } from '@/lib/utils'
import { currentMonthSA } from '@/lib/date-sa'
import { EXTRA_TYPE_LABELS, owedToVendor, type ExtrasReport } from '@/lib/booking-extras'

// The month's extras by charge date: food and drinks revenue, STO received on day trips
// and transfers, and what is owed to each vendor. Cancelled bookings are left out.

function shiftMonth(ym: string, by: number) {
  const [y, m] = ym.split('-').map(Number)
  const t = y * 12 + (m - 1) + by
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}

function monthLabel(ym: string) {
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })
}

export default function ExtrasReportPage() {
  const [month, setMonth] = useState(currentMonthSA())
  const [report, setReport] = useState<ExtrasReport | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setReport(null); setError('')
    getJson<ExtrasReport>(`/api/bookings/extras-report?month=${month}`)
      .then(setReport)
      .catch(e => setError(e instanceof Error ? e.message : String(e)))
  }, [month])

  return (
    <div className="p-8 max-w-5xl">
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <Link href="/dashboard/bookings" className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100"><ChevronLeft size={18} /></Link>
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Extras report</h1>
          <p className="text-sm text-gray-500">Food and drinks, day trips and transfers charged in the month, as charged.</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={() => setMonth(m => shiftMonth(m, -1))} className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm hover:bg-gray-50">‹</button>
          <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)}
            className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm" />
          <button onClick={() => setMonth(m => shiftMonth(m, 1))} className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm hover:bg-gray-50">›</button>
        </div>
      </div>

      {error ? <p className="text-sm text-red-600">The report didn&apos;t load: {error}</p>
        : !report ? <p className="text-sm text-gray-400">Loading…</p>
        : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Tile label="Food and drinks revenue" value={report.foodAndDrinksRevenue} note="Kanaan revenue" />
              <Tile label="STO received" value={report.stoReceived} note="Commission on trips and transfers; Kanaan revenue" />
              <Tile label="Owed to vendors" value={report.owedToVendorsTotal} note="Not revenue" />
            </div>

            <section className="rounded-xl border border-gray-200 bg-white">
              <h2 className="border-b border-gray-100 px-4 py-3 text-sm font-semibold text-gray-900">Owed to each vendor, {monthLabel(month)}</h2>
              {report.vendors.length === 0 ? <p className="px-4 py-3 text-sm text-gray-400">No day trips or transfers this month.</p> : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] font-semibold uppercase text-gray-400">
                      <th className="px-4 py-2">Vendor</th><th className="px-4 py-2">VAT registered</th><th className="px-4 py-2 text-right">Trips</th>
                      <th className="px-4 py-2 text-right">Charged to guests</th><th className="px-4 py-2 text-right">STO received</th><th className="px-4 py-2 text-right">Owed to vendor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {report.vendors.map(v => (
                      <tr key={v.vendorName}>
                        <td className="px-4 py-2 font-medium text-gray-900">{v.vendorName}</td>
                        <td className="px-4 py-2 text-gray-600">{v.vatRegistered ? 'Yes' : 'No'}</td>
                        <td className="px-4 py-2 text-right text-gray-600">{v.trips}</td>
                        <td className="px-4 py-2 text-right">{fmt(v.charged)}</td>
                        <td className="px-4 py-2 text-right">{fmt(v.stoReceived)}</td>
                        <td className="px-4 py-2 text-right font-medium">{fmt(v.owed)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="rounded-xl border border-gray-200 bg-white">
              <h2 className="border-b border-gray-100 px-4 py-3 text-sm font-semibold text-gray-900">Every charge</h2>
              {report.lines.length === 0 ? <p className="px-4 py-3 text-sm text-gray-400">No extras charged this month.</p> : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] font-semibold uppercase text-gray-400">
                      <th className="px-4 py-2">Date</th><th className="px-4 py-2">Guest</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Description</th>
                      <th className="px-4 py-2 text-right">Charged</th><th className="px-4 py-2 text-right">Kanaan revenue</th><th className="px-4 py-2 text-right">Still owed by guest</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {report.lines.map((l, i) => {
                      const revenue = l.type === 'food_drinks' ? l.amount : (l.stoReceived ?? 0)
                      const owed = Math.round((l.amount - l.paidAmount) * 100) / 100
                      return (
                        <tr key={i}>
                          <td className="px-4 py-2 whitespace-nowrap text-gray-600">{fmtDate(l.chargeDate)}</td>
                          <td className="px-4 py-2"><Link href={`/dashboard/bookings/${l.bookingId}`} className="text-gray-900 hover:underline">{l.guestName}</Link></td>
                          <td className="px-4 py-2 text-gray-600">{EXTRA_TYPE_LABELS[l.type]}</td>
                          <td className="px-4 py-2 text-gray-700">
                            {l.description}
                            {l.vendorName && <span className="ml-1 text-xs text-gray-400">({l.vendorName}, owed {fmt(owedToVendor(l))})</span>}
                          </td>
                          <td className="px-4 py-2 text-right">{fmt(l.amount)}</td>
                          <td className="px-4 py-2 text-right">{fmt(revenue)}</td>
                          <td className={cn('px-4 py-2 text-right', owed > 0 ? 'text-red-600' : 'text-gray-400')}>{fmt(owed)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </section>
          </div>
        )}
    </div>
  )
}

function Tile({ label, value, note }: { label: string; value: number; note: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-xl font-semibold text-gray-900">{fmt(value)}</p>
      <p className="text-[11px] text-gray-400">{note}</p>
    </div>
  )
}
