'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Pencil } from 'lucide-react'
import { fmtDate } from '@/lib/utils'
import type { RecordsHealth } from '@/lib/records-health'

// Staff and field-record sections of the Actions page, from /api/records-health. Bookings
// are listed by the page itself (with its month filter), so they are not repeated here.
export default function RecordsHealthPanel() {
  const [data, setData] = useState<RecordsHealth | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    fetch('/api/records-health', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(setData)
      .catch(() => setFailed(true))
  }, [])

  return (
    <div className="mt-10 space-y-10">
      <section>
        <h2 className="text-lg font-semibold text-gray-900">Staff records</h2>
        <p className="mt-1 mb-4 text-sm text-gray-500">
          Active staff with blank details. ID number and bank details are only checked for employees.
        </p>
        {failed ? (
          <p className="text-sm text-red-600">Couldn&apos;t load the records check.</p>
        ) : !data ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : data.staff.length === 0 ? (
          <p className="text-sm text-gray-400 py-4 text-center">Every active staff record is complete.</p>
        ) : (
          <div className="rounded-xl border border-gray-200 bg-white overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs border-b border-gray-200">
                <tr>
                  <th className="px-4 py-3 text-left text-gray-500 font-medium">Name</th>
                  <th className="px-4 py-3 text-left text-gray-500 font-medium">Entity</th>
                  <th className="px-4 py-3 text-left text-gray-500 font-medium">Missing</th>
                  <th className="px-3 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.staff.map(w => (
                  <tr key={w.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-medium text-gray-900">{w.name}</td>
                    <td className="px-4 py-3 text-gray-600">{w.entity}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {w.gaps.map(g => (
                          <span key={g} className="rounded-full px-2 py-0.5 text-xs font-medium bg-orange-100 text-orange-700">{g}</span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <Link href={w.href}
                        className="flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-100 hover:text-gray-900 whitespace-nowrap w-fit">
                        <Pencil size={11} /> Staff
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold text-gray-900">Field records waiting</h2>
        <p className="mt-1 mb-4 text-sm text-gray-500">
          Captured on the phone app or uploaded, and not yet finalised or processed.
        </p>
        {failed ? null : !data ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : data.field_records.length === 0 ? (
          <p className="text-sm text-gray-400 py-4 text-center">Nothing is waiting.</p>
        ) : (
          <div className="space-y-4">
            {data.field_records.map(c => (
              <div key={c.key} className="rounded-xl border border-gray-200 bg-white shadow-sm">
                <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
                  <div>
                    <p className="text-sm font-medium text-gray-900">{c.label}</p>
                    <p className="text-xs text-gray-500">
                      {c.count} waiting{c.oldest ? `, oldest ${fmtDate(c.oldest)}` : ''}
                    </p>
                  </div>
                  <Link href={c.href}
                    className="rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-100 hover:text-gray-900 whitespace-nowrap">
                    Open
                  </Link>
                </div>
                <ul className="divide-y divide-gray-100 text-sm">
                  {c.items.map(i => (
                    <li key={i.id} className="flex items-center justify-between px-4 py-2">
                      <span className="text-gray-700">{i.text}</span>
                      <Link href={i.href} className="text-xs text-gray-500 hover:text-gray-900">{fmtDate(i.date)}</Link>
                    </li>
                  ))}
                  {c.count > c.items.length && (
                    <li className="px-4 py-2 text-xs text-gray-400">and {c.count - c.items.length} more</li>
                  )}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
