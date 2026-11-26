'use client'

import { useState, useEffect, useCallback, Fragment } from 'react'
import Link from 'next/link'
import { fmtDate } from '@/lib/utils'
import { ChevronDown, ChevronRight, Plus, Pencil, Trash2, X } from 'lucide-react'

type Balance = {
  method: 'hours' | 'days' | null; unit: 'hrs' | 'days'
  hoursWorked: number; earned: number; taken: number; balance: number
  balanceDays: number; hoursPerLeaveDay: number; months: number; estimates: number
}
type Row = {
  id: number; workerId: number; runId: number | null; month: string; source: string | null
  hoursWorked: string | null; earned: string; taken: string; unit: string; status: string; note: string | null
}
type Staff = {
  worker: {
    id: number; name: string; position: string | null; active: boolean
    leaveMethod: 'hours' | 'days'; leaveStartDate: string | null; hoursPerLeaveDay: string
  }
  entity: { name: string }
  balance: Balance
  rows: Row[]
}
type Data = { asAt: string; rules: { hoursWorkedPerLeaveHour: number; daysPerMonth: number }; staff: Staff[] }

const n2 = (v: number | string | null | undefined) =>
  v == null || v === '' ? '—' : Number(v).toLocaleString('en-ZA', { maximumFractionDigits: 2 })
const monthLabel = (m: string) =>
  new Date(String(m).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })

const blankRow = { month: '', source: '', hoursWorked: '', earned: '', taken: '', status: 'actual', note: '' }

export default function LeavePage() {
  const [asAt,    setAsAt]    = useState(() => new Date().toISOString().slice(0, 10))
  const [data,    setData]    = useState<Data | null>(null)
  const [open,    setOpen]    = useState<number | null>(null)
  const [form,    setForm]    = useState<{ workerId: number; rowId: number | null; v: typeof blankRow } | null>(null)
  const [error,   setError]   = useState('')
  const [saving,  setSaving]  = useState(false)

  const load = useCallback(() => {
    fetch(`/api/leave?asAt=${asAt}`).then(r => r.json()).then(setData)
  }, [asAt])
  useEffect(() => { load() }, [load])

  function startAdd(workerId: number) {
    setError('')
    setForm({ workerId, rowId: null, v: { ...blankRow, month: new Date().toISOString().slice(0, 7) } })
  }
  function startEdit(r: Row) {
    setError('')
    setForm({ workerId: r.workerId, rowId: r.id, v: {
      month: String(r.month).slice(0, 7), source: r.source ?? '', hoursWorked: r.hoursWorked ?? '',
      earned: r.earned, taken: r.taken, status: r.status, note: r.note ?? '',
    } })
  }

  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!form) return
    setSaving(true); setError('')
    const body: Record<string, string | number> = { ...form.v, month: form.v.month + '-01', workerId: form.workerId }
    // Editing hours without touching earned → let the server recalculate earned
    if (form.rowId) {
      const before = data?.staff.flatMap(s => s.rows).find(r => r.id === form.rowId)
      if (before && Number(before.earned) === Number(form.v.earned) && (before.hoursWorked ?? '') !== form.v.hoursWorked) delete body.earned
    } else if (form.v.earned === '') delete body.earned
    const res = await fetch(form.rowId ? `/api/leave/${form.rowId}` : '/api/leave', {
      method: form.rowId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    setSaving(false)
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Could not save'); return }
    setForm(null); load()
  }

  async function remove(r: Row) {
    if (!confirm(`Delete the ${monthLabel(r.month)} row (${r.source ?? 'manual'})?`)) return
    const res = await fetch(`/api/leave/${r.id}`, { method: 'DELETE' })
    if (!res.ok) alert((await res.json().catch(() => ({}))).error ?? 'Could not delete')
    load()
  }

  const inp = 'w-full rounded-lg border border-gray-200 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300'
  const th  = 'px-3 py-2.5 text-right font-medium'

  return (
    <div className="p-8 max-w-6xl">
      <div className="flex items-center gap-2 mb-1">
        <Link href="/dashboard/payroll" className="text-sm text-gray-400 hover:text-gray-600">Payroll</Link>
        <span className="text-gray-300">/</span>
        <span className="text-sm text-gray-600">Leave</span>
      </div>
      <div className="flex items-end justify-between mb-2">
        <h1 className="text-2xl font-semibold text-gray-900">Annual Leave Balances</h1>
        <label className="flex items-center gap-2 text-sm text-gray-600">
          Balance as at
          <input type="date" value={asAt} onChange={e => setAsAt(e.target.value)}
            className="rounded-lg border border-gray-200 px-2 py-1.5 text-sm" />
        </label>
      </div>
      <p className="text-sm text-gray-500 mb-6">
        Hours method: 1 hr leave per {data?.rules.hoursWorkedPerLeaveHour ?? 17} hrs worked (all hours at 1×, incl. Saturday, Sunday and public holidays).
        Days method: {data?.rules.daysPerMonth ?? 1.25} days per month. Each finalised payroll run adds a row; leave taken comes from attendance days marked
        &ldquo;Annual leave&rdquo;, which are paid at normal pay.
      </p>

      {!data ? <p className="text-sm text-gray-400">Loading…</p> : data.staff.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-500">
          No employees have a leave method yet. Set it under <Link href="/dashboard/payroll/employees" className="text-blue-600 hover:underline">Workers</Link> → edit → Annual Leave.
        </div>
      ) : (
        <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-500">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">Employee</th>
                <th className="px-3 py-2.5 text-left font-medium">Method</th>
                <th className="px-3 py-2.5 text-left font-medium">Start</th>
                <th className={th}>Hours worked</th>
                <th className={th}>Earned</th>
                <th className={th}>Taken</th>
                <th className={th}>Balance</th>
                <th className={th}>Balance (days)</th>
                <th className={th}>Months</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.staff.map(s => {
                const b = s.balance
                const isOpen = open === s.worker.id
                return (
                  <Fragment key={s.worker.id}>
                    <tr className="hover:bg-gray-50 cursor-pointer" onClick={() => setOpen(isOpen ? null : s.worker.id)}>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          {isOpen ? <ChevronDown size={14} className="text-gray-400" /> : <ChevronRight size={14} className="text-gray-400" />}
                          <span className="font-medium text-gray-900">{s.worker.name}</span>
                          {!s.worker.active && <span className="rounded-full bg-gray-100 px-1.5 text-[10px] text-gray-500">inactive</span>}
                        </div>
                        <p className="ml-5 text-xs text-gray-400">{s.worker.position ?? s.entity.name}</p>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-gray-600 capitalize">{s.worker.leaveMethod}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-600">{s.worker.leaveStartDate ? fmtDate(s.worker.leaveStartDate) : '—'}</td>
                      <td className="px-3 py-2.5 text-right text-gray-600">{b.method === 'hours' ? n2(b.hoursWorked) : '—'}</td>
                      <td className="px-3 py-2.5 text-right text-gray-600">{n2(b.earned)}</td>
                      <td className="px-3 py-2.5 text-right text-gray-600">{n2(b.taken)}</td>
                      <td className="px-3 py-2.5 text-right font-semibold text-gray-900">{n2(b.balance)} {b.unit}</td>
                      <td className="px-3 py-2.5 text-right font-semibold text-green-800">{n2(b.balanceDays)}</td>
                      <td className="px-3 py-2.5 text-right text-xs text-gray-500">
                        {b.months}
                        {b.estimates > 0 && <span className="ml-1 rounded-full bg-orange-100 px-1.5 text-[10px] text-orange-700">{b.estimates} est.</span>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={9} className="bg-gray-50 px-6 py-4">
                          <LedgerTable s={s} asAt={data.asAt} onEdit={startEdit} onDelete={remove} />
                          {form?.workerId === s.worker.id ? (
                            <form onSubmit={save} className="mt-3 rounded-lg border border-gray-200 bg-white p-3">
                              <div className="flex items-center justify-between mb-2">
                                <p className="text-xs font-semibold text-gray-600">{form.rowId ? 'Edit row' : 'Add a row'} — {s.worker.name}</p>
                                <button type="button" onClick={() => setForm(null)}><X size={14} className="text-gray-400" /></button>
                              </div>
                              <div className="grid grid-cols-7 gap-2 text-xs">
                                <label>Month<input type="month" required className={inp} value={form.v.month}
                                  onChange={e => setForm({ ...form, v: { ...form.v, month: e.target.value } })} /></label>
                                <label>Source<input className={inp} placeholder="Manual" value={form.v.source}
                                  onChange={e => setForm({ ...form, v: { ...form.v, source: e.target.value } })} /></label>
                                {s.worker.leaveMethod === 'hours' && (
                                  <label>Hours worked<input type="number" step="0.01" className={inp} value={form.v.hoursWorked}
                                    onChange={e => setForm({ ...form, v: { ...form.v, hoursWorked: e.target.value } })} /></label>
                                )}
                                <label>Earned ({s.balance.unit})<input type="number" step="0.0001" className={inp}
                                  placeholder={s.worker.leaveMethod === 'hours' ? 'from hours' : '0'} value={form.v.earned}
                                  onChange={e => setForm({ ...form, v: { ...form.v, earned: e.target.value } })} /></label>
                                <label>Taken ({s.balance.unit})<input type="number" step="0.01" className={inp} value={form.v.taken}
                                  onChange={e => setForm({ ...form, v: { ...form.v, taken: e.target.value } })} /></label>
                                <label>Status<select className={inp} value={form.v.status}
                                  onChange={e => setForm({ ...form, v: { ...form.v, status: e.target.value } })}>
                                  <option value="actual">Actual</option><option value="estimate">Estimate</option></select></label>
                                <label>Note<input className={inp} value={form.v.note}
                                  onChange={e => setForm({ ...form, v: { ...form.v, note: e.target.value } })} /></label>
                              </div>
                              {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
                              <div className="mt-2 flex justify-end">
                                <button type="submit" disabled={saving}
                                  className="rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                                  {saving ? 'Saving…' : 'Save'}
                                </button>
                              </div>
                            </form>
                          ) : (
                            <button onClick={() => startAdd(s.worker.id)}
                              className="mt-3 flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50">
                              <Plus size={12} /> Add row (leave taken outside payroll, correction)
                            </button>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function LedgerTable({ s, asAt, onEdit, onDelete }: {
  s: Staff; asAt: string; onEdit: (r: Row) => void; onDelete: (r: Row) => void
}) {
  const cutoff = asAt.slice(0, 7) + '-01'
  let running = 0
  return (
    <table className="w-full text-xs">
      <thead className="text-gray-400">
        <tr>
          <th className="py-1 text-left font-medium">Month</th>
          <th className="py-1 text-left font-medium">Source</th>
          {s.worker.leaveMethod === 'hours' && <th className="py-1 text-right font-medium">Hours worked</th>}
          <th className="py-1 text-right font-medium">Earned</th>
          <th className="py-1 text-right font-medium">Taken</th>
          <th className="py-1 text-right font-medium">Balance</th>
          <th className="py-1 pl-4 text-left font-medium">Note</th>
          <th />
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-100">
        {s.rows.length === 0 && <tr><td colSpan={8} className="py-2 text-gray-400">No rows yet.</td></tr>}
        {s.rows.map(r => {
          running += Number(r.earned) - Number(r.taken)
          const after = String(r.month).slice(0, 10) > cutoff
          return (
            <tr key={r.id} className={`${r.status === 'estimate' ? 'bg-orange-50' : ''} ${after ? 'opacity-40' : ''}`}>
              <td className="py-1.5 text-gray-700">{monthLabel(r.month)}</td>
              <td className="py-1.5 text-gray-500">
                {r.runId ? <Link href={`/dashboard/payroll/${r.runId}`} className="text-blue-600 hover:underline">{r.source}</Link> : r.source}
                {r.status === 'estimate' && <span className="ml-1 text-orange-700">(estimate)</span>}
              </td>
              {s.worker.leaveMethod === 'hours' && <td className="py-1.5 text-right text-gray-600">{n2(r.hoursWorked)}</td>}
              <td className="py-1.5 text-right text-gray-600">{n2(r.earned)}</td>
              <td className="py-1.5 text-right text-gray-600">{Number(r.taken) ? n2(r.taken) : ''}</td>
              <td className="py-1.5 text-right font-medium text-gray-800">{n2(running)}</td>
              <td className="py-1.5 pl-4 text-gray-400 max-w-xs truncate" title={r.note ?? ''}>{r.note}</td>
              <td className="py-1.5 text-right whitespace-nowrap">
                {r.runId == null ? (
                  <>
                    <button onClick={() => onEdit(r)} className="rounded p-1 text-gray-300 hover:text-gray-600"><Pencil size={12} /></button>
                    <button onClick={() => onDelete(r)} className="rounded p-1 text-gray-300 hover:text-red-500"><Trash2 size={12} /></button>
                  </>
                ) : <span className="text-[10px] text-gray-300">payroll</span>}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
