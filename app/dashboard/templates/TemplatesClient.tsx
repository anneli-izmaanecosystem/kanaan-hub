'use client'

import { useEffect, useState } from 'react'
import { CalendarRange, Download } from 'lucide-react'

type Month = { ym: string; name: string; year: string; days: number }
type Worker = { id: number; name: string; active: boolean }

const MAX_DAYS = 35 // matches lib/timesheet.ts
const inp = 'rounded border border-gray-200 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-gray-400 bg-white'
const btnDark = 'inline-flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700'
const btnLight = 'inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50'

function spanDays(start: string, end: string) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1
}

export function TemplatesClient({ months }: { months: Month[] }) {
  const [staff, setStaff] = useState<Worker[]>([])
  const [workerId, setWorkerId] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')

  useEffect(() => {
    fetch('/api/workers')
      .then(r => (r.ok ? r.json() : []))
      .then((rows: any[]) => setStaff(rows.map(r => r.worker ?? r).filter((w: Worker) => w.active)))
      .catch(() => setStaff([]))
  }, [])

  const href = (params: Record<string, string>, format: 'docx' | 'pdf') => {
    const q = new URLSearchParams({ ...params, format })
    if (workerId) q.set('workerId', workerId)
    return `/api/templates/timesheet?${q}`
  }

  const days = start && end ? spanDays(start, end) : 0
  const periodError = !start || !end ? '' : days < 1 ? 'End date is before start date.' : days > MAX_DAYS ? `At most ${MAX_DAYS} days.` : ''
  const periodReady = !!start && !!end && !periodError

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
        <label className="text-sm font-medium text-gray-700" htmlFor="staff">Prefill employee</label>
        <select id="staff" className={`${inp} min-w-56`} value={workerId} onChange={e => setWorkerId(e.target.value)}>
          <option value="">Blank (no name)</option>
          {staff.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <span className="text-xs text-gray-400">Applies to every download below.</span>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {months.map((m, i) => (
          <div key={m.ym} className="flex flex-col rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-gray-400">{i === 0 ? 'Current month' : 'Upcoming'}</p>
            <p className="mt-1 text-lg font-semibold text-gray-900">{m.name} {m.year}</p>
            <p className="mb-4 text-sm text-gray-500">Monthly time record · {m.days} days</p>
            <div className="mt-auto flex gap-2">
              <a className={btnDark} href={href({ month: m.ym }, 'docx')} download><Download size={14} /> Download</a>
              <a className={btnLight} href={href({ month: m.ym }, 'pdf')} download>PDF</a>
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="mb-1 flex items-center gap-2">
          <CalendarRange size={16} className="text-gray-600" />
          <p className="text-sm font-semibold text-gray-800">Custom period</p>
        </div>
        <p className="mb-4 text-sm text-gray-500">For a pay period that does not match the calendar month, e.g. 31 Aug to 2 Oct (up to {MAX_DAYS} days).</p>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1 block text-xs text-gray-500" htmlFor="start">Start date</label>
            <input id="start" type="date" className={inp} value={start} onChange={e => setStart(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-gray-500" htmlFor="end">End date</label>
            <input id="end" type="date" className={inp} value={end} min={start || undefined} onChange={e => setEnd(e.target.value)} />
          </div>
          {periodReady ? (
            <>
              <a className={btnDark} href={href({ start, end }, 'docx')} download><Download size={14} /> Download</a>
              <a className={btnLight} href={href({ start, end }, 'pdf')} download>PDF</a>
            </>
          ) : (
            <span className="pb-2 text-sm text-gray-400">{periodError || 'Pick both dates.'}</span>
          )}
          {periodReady && <span className="pb-2 text-xs text-gray-400">{days} days</span>}
        </div>
      </div>
    </div>
  )
}
