'use client'

import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Pencil, Plus, RotateCcw, Trash2, Upload, X } from 'lucide-react'
import { cn, fmtDate, getJson } from '@/lib/utils'
import { todaySA } from '@/lib/date-sa'
import {
  BUCKET_LABELS, COMPLIANCE_ENTITIES, CSV_COLUMNS, RECURRENCES, RECURRENCE_LABELS, STATUS_LABELS,
  bucketOf, type Bucket, type ComplianceItem, type ComplianceStatus, type Recurrence,
} from '@/lib/compliance'

// Deadlines per entity (SARS, CIPC, payroll). Overdue first, then this month and next;
// later, undated and done items sit below, folded away. Ticking a repeating item off adds
// the next one. Nothing here files anything with SARS or CIPC.

type Draft = {
  entity: string; obligation: string; period: string; dueDate: string; status: ComplianceStatus
  handledBy: string; notes: string; recurrence: Recurrence; nextDateKnown: boolean; dueDay: string
}

const emptyDraft = (): Draft => ({
  entity: COMPLIANCE_ENTITIES[0], obligation: '', period: '', dueDate: '', status: 'open',
  handledBy: '', notes: '', recurrence: 'none', nextDateKnown: true, dueDay: '',
})

const toDraft = (i: ComplianceItem): Draft => ({
  entity: i.entity, obligation: i.obligation, period: i.period ?? '', dueDate: i.dueDate ?? '', status: i.status,
  handledBy: i.handledBy ?? '', notes: i.notes ?? '', recurrence: i.recurrence, nextDateKnown: i.nextDateKnown,
  dueDay: i.dueDay == null ? '' : String(i.dueDay),
})

const ORDER: Bucket[] = ['overdue', 'this_month', 'next_month', 'later', 'no_date', 'done']
const OPEN_BY_DEFAULT: Record<Bucket, boolean> = {
  overdue: true, this_month: true, next_month: true, later: false, no_date: false, done: false,
}

const STATUS_STYLE: Record<ComplianceStatus, string> = {
  open: 'bg-gray-100 text-gray-700',
  submitted: 'bg-blue-50 text-blue-700',
  paid: 'bg-green-50 text-green-700',
}

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong')
  return data
}

export default function CompliancePage() {
  const today = todaySA()
  const [items, setItems] = useState<ComplianceItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [entity, setEntity] = useState('')
  const [open, setOpen] = useState(OPEN_BY_DEFAULT)
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  async function load() {
    try {
      setItems(await getJson<ComplianceItem[]>('/api/compliance'))
      setLoadError('')
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load the calendar')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { load() }, [])

  const entities = useMemo(
    () => [...new Set([...COMPLIANCE_ENTITIES, ...items.map(i => i.entity)])],
    [items],
  )

  const grouped = useMemo(() => {
    const g: Record<Bucket, ComplianceItem[]> = { overdue: [], this_month: [], next_month: [], later: [], no_date: [], done: [] }
    for (const i of items) if (!entity || i.entity === entity) g[bucketOf(i, today)].push(i)
    const byDue = (a: ComplianceItem, b: ComplianceItem) =>
      (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.entity.localeCompare(b.entity) || a.id - b.id
    for (const k of ORDER) g[k].sort(byDue)
    g.done.sort((a, b) => (b.completedOn ?? '').localeCompare(a.completedOn ?? '') || b.id - a.id)
    return g
  }, [items, entity, today])

  async function setStatus(item: ComplianceItem, status: ComplianceStatus) {
    setError(''); setNotice('')
    try {
      const { created } = await send(`/api/compliance/${item.id}`, 'PATCH', { status })
      if (created) setNotice(`Next one added: ${created.obligation} (${created.entity})${created.dueDate ? `, due ${fmtDate(created.dueDate)}` : ', date to fill in'}.`)
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  async function remove(item: ComplianceItem) {
    if (!confirm(`Remove "${item.obligation}" for ${item.entity}? This can't be undone.`)) return
    setError(''); setNotice('')
    try { await send(`/api/compliance/${item.id}`, 'DELETE'); await load() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const counts = { overdue: grouped.overdue.length, this_month: grouped.this_month.length, next_month: grouped.next_month.length }

  return (
    <div className="p-8 max-w-7xl">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Compliance</h1>
          <p className="mt-1 text-sm text-gray-500">
            SARS, CIPC and payroll deadlines per entity. Tick an item off once it is submitted or paid; a repeating item then adds the next one.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select value={entity} onChange={e => setEntity(e.target.value)}
            className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm">
            <option value="">All entities</option>
            {entities.map(e => <option key={e} value={e}>{e}</option>)}
          </select>
          <button onClick={() => { setShowImport(v => !v); setEditing(null) }}
            className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">
            <Upload size={14} /> Import CSV
          </button>
          <button onClick={() => { setEditing('new'); setShowImport(false) }}
            className="flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700">
            <Plus size={14} /> Add item
          </button>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-3 gap-3 max-w-xl">
        {(['overdue', 'this_month', 'next_month'] as const).map(k => (
          <div key={k} className={cn('rounded-lg border px-4 py-3', k === 'overdue' && counts.overdue ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-white')}>
            <p className="text-xs text-gray-500">{BUCKET_LABELS[k]}</p>
            <p className={cn('text-xl font-semibold', k === 'overdue' && counts.overdue ? 'text-red-700' : 'text-gray-900')}>{counts[k]}</p>
          </div>
        ))}
      </div>

      {notice && <Banner tone="green" onClose={() => setNotice('')}>{notice}</Banner>}
      {error && <Banner tone="red" onClose={() => setError('')}>{error}</Banner>}

      {editing === 'new' && (
        <ItemForm title="Add an item" initial={{ ...emptyDraft(), entity: entity || COMPLIANCE_ENTITIES[0] }} entities={entities}
          onCancel={() => setEditing(null)}
          onSave={async d => { await send('/api/compliance', 'POST', d); setEditing(null); await load() }} />
      )}
      {showImport && <CsvImport onDone={async n => { setShowImport(false); setNotice(`${n} item${n === 1 ? '' : 's'} imported.`); await load() }} onCancel={() => setShowImport(false)} />}

      {loading ? <p className="text-sm text-gray-400">Loading…</p>
        : loadError ? <p className="text-sm text-red-600">The calendar didn&apos;t load: {loadError}</p>
        : items.length === 0 ? <p className="text-sm text-gray-500">No items yet. If the database was just updated, run the migration (POST /api/migrate) to add the starting deadlines.</p>
        : (
          <div className="space-y-4">
            {ORDER.map(b => {
              const list = grouped[b]
              if (!list.length && b !== 'overdue' && b !== 'this_month' && b !== 'next_month') return null
              return (
                <section key={b} className="rounded-xl border border-gray-200 bg-white">
                  <button onClick={() => setOpen(o => ({ ...o, [b]: !o[b] }))}
                    className="flex w-full items-center gap-2 px-4 py-3 text-left">
                    {open[b] ? <ChevronDown size={16} className="text-gray-400" /> : <ChevronRight size={16} className="text-gray-400" />}
                    <span className={cn('text-sm font-semibold', b === 'overdue' && list.length ? 'text-red-700' : 'text-gray-900')}>{BUCKET_LABELS[b]}</span>
                    <span className="text-xs text-gray-400">{list.length}</span>
                  </button>
                  {open[b] && (list.length === 0
                    ? <p className="border-t border-gray-100 px-4 py-3 text-sm text-gray-400">Nothing here.</p>
                    : (
                      <div className="overflow-x-auto border-t border-gray-100">
                        <table className="w-full min-w-[1000px] table-fixed text-sm">
                          <colgroup>
                            <col className="w-[14%]" /><col className="w-[15%]" /><col className="w-[12%]" /><col className="w-[9%]" />
                            <col className="w-[8%]" /><col className="w-[8%]" /><col /><col className="w-[200px]" />
                          </colgroup>
                          <thead>
                            <tr className="text-left text-[11px] font-semibold uppercase text-gray-400">
                              <th className="px-4 py-2">Entity</th><th className="px-4 py-2">Obligation</th><th className="px-4 py-2">Period</th>
                              <th className="px-4 py-2">Due</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Who</th>
                              <th className="px-4 py-2">Notes</th><th className="px-4 py-2" />
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {list.map(i => editing === i.id ? (
                              <tr key={i.id}><td colSpan={8} className="p-3">
                                <ItemForm title="Edit item" initial={toDraft(i)} entities={entities}
                                  onCancel={() => setEditing(null)}
                                  onSave={async d => {
                                    const { created } = await send(`/api/compliance/${i.id}`, 'PATCH', d)
                                    if (created) setNotice(`Next one added: ${created.obligation} (${created.entity}).`)
                                    setEditing(null); await load()
                                  }} />
                              </td></tr>
                            ) : (
                              <tr key={i.id} className="align-top">
                                <td className="px-4 py-2.5 text-gray-700">{i.entity}</td>
                                <td className="px-4 py-2.5 font-medium text-gray-900">
                                  {i.obligation}
                                  {i.recurrence !== 'none' && <span className="ml-2 text-[11px] font-normal text-gray-400">{RECURRENCE_LABELS[i.recurrence]}</span>}
                                </td>
                                <td className="px-4 py-2.5 text-gray-600">{i.period}</td>
                                <td className={cn('px-4 py-2.5 whitespace-nowrap', b === 'overdue' ? 'font-medium text-red-700' : 'text-gray-700')}>
                                  {i.dueDate ? fmtDate(i.dueDate) : <span className="text-gray-400">Not set</span>}
                                </td>
                                <td className="px-4 py-2.5">
                                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLE[i.status])}>{STATUS_LABELS[i.status]}</span>
                                  {i.completedOn && <div className="mt-1 text-[11px] text-gray-400">{fmtDate(i.completedOn)}</div>}
                                </td>
                                <td className="px-4 py-2.5 text-gray-600">{i.handledBy}</td>
                                <td className="px-4 py-2.5 text-xs text-gray-500">{i.notes}</td>
                                <td className="px-4 py-2.5">
                                  <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                                    {i.status === 'open' && (
                                      <button onClick={() => setStatus(i, 'submitted')} title="Mark as submitted"
                                        className="flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">
                                        <Check size={12} /> Submitted
                                      </button>
                                    )}
                                    {i.status !== 'paid' && (
                                      <button onClick={() => setStatus(i, 'paid')} title="Mark as paid"
                                        className="flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">
                                        <Check size={12} /> Paid
                                      </button>
                                    )}
                                    {i.status !== 'open' && (
                                      <button onClick={() => setStatus(i, 'open')} title="Reopen"
                                        className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><RotateCcw size={14} /></button>
                                    )}
                                    <button onClick={() => { setEditing(i.id); setShowImport(false) }} title="Edit"
                                      className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><Pencil size={14} /></button>
                                    <button onClick={() => remove(i)} title="Remove"
                                      className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600"><Trash2 size={14} /></button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ))}
                </section>
              )
            })}
          </div>
        )}
    </div>
  )
}

function Banner({ tone, children, onClose }: { tone: 'green' | 'red'; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className={cn('mb-4 flex items-start justify-between gap-3 rounded-lg px-4 py-2.5 text-sm',
      tone === 'green' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700')}>
      <span>{children}</span>
      <button onClick={onClose} className="opacity-60 hover:opacity-100"><X size={14} /></button>
    </div>
  )
}

function ItemForm({ title, initial, entities, onSave, onCancel }: {
  title: string; initial: Draft; entities: string[]
  onSave: (d: Draft) => Promise<void>; onCancel: () => void
}) {
  const [d, setD] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD(x => ({ ...x, [k]: v }))
  const inp = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300'
  const lbl = 'block text-xs font-medium text-gray-600 mb-1'

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true); setError('')
    try { await onSave(d) } catch (err) { setError(err instanceof Error ? err.message : String(err)); setSaving(false) }
  }

  return (
    <form onSubmit={submit} className="mb-4 rounded-xl border border-gray-200 bg-white p-4">
      <p className="mb-3 text-sm font-semibold text-gray-900">{title}</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div>
          <label className={lbl}>Entity *</label>
          <input list="compliance-entities" className={inp} value={d.entity} onChange={e => set('entity', e.target.value)} required />
          <datalist id="compliance-entities">{entities.map(e => <option key={e} value={e} />)}</datalist>
        </div>
        <div>
          <label className={lbl}>Obligation *</label>
          <input className={inp} value={d.obligation} onChange={e => set('obligation', e.target.value)} placeholder="e.g. EMP201" required />
        </div>
        <div>
          <label className={lbl}>Period</label>
          <input className={inp} value={d.period} onChange={e => set('period', e.target.value)} placeholder="e.g. Jan 2027" />
        </div>
        <div>
          <label className={lbl}>Due date <span className="font-normal text-gray-400">(leave blank if not confirmed)</span></label>
          <input type="date" className={inp} value={d.dueDate} onChange={e => set('dueDate', e.target.value)} />
        </div>
        <div>
          <label className={lbl}>Status</label>
          <select className={inp} value={d.status} onChange={e => set('status', e.target.value as ComplianceStatus)}>
            {Object.entries(STATUS_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className={lbl}>Who handles it</label>
          <input className={inp} value={d.handledBy} onChange={e => set('handledBy', e.target.value)} placeholder="e.g. Proforum" />
        </div>
        <div>
          <label className={lbl}>Repeats</label>
          <select className={inp} value={d.recurrence} onChange={e => set('recurrence', e.target.value as Recurrence)}>
            {RECURRENCES.map(r => <option key={r} value={r}>{RECURRENCE_LABELS[r]}</option>)}
          </select>
          {d.recurrence !== 'none' && (
            <>
              <label className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-600">
                <input type="checkbox" checked={d.nextDateKnown} onChange={e => set('nextDateKnown', e.target.checked)} />
                Next one has a known date (untick if SARS announces it each year)
              </label>
              {d.nextDateKnown && (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-600">
                  Due on
                  <select className="rounded border border-gray-200 px-1.5 py-0.5 text-xs" value={d.dueDay} onChange={e => set('dueDay', e.target.value)}>
                    <option value="">the same day as this one</option>
                    {Array.from({ length: 28 }, (_, n) => <option key={n + 1} value={String(n + 1)}>day {n + 1}</option>)}
                    <option value="31">the last day of the month</option>
                  </select>
                  , moved back to a business day
                </div>
              )}
            </>
          )}
        </div>
        <div className="md:col-span-2">
          <label className={lbl}>Notes</label>
          <textarea className={inp} rows={2} value={d.notes} onChange={e => set('notes', e.target.value)} />
        </div>
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={saving} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50">Cancel</button>
      </div>
    </form>
  )
}

function CsvImport({ onDone, onCancel }: { onDone: (n: number) => Promise<void>; onCancel: () => void }) {
  const [csv, setCsv] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function importIt() {
    setBusy(true); setError('')
    try {
      const { created } = await send('/api/compliance', 'POST', { csv })
      await onDone(created.length)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false) }
  }

  return (
    <div className="mb-4 rounded-xl border border-gray-200 bg-white p-4">
      <p className="text-sm font-semibold text-gray-900">Import from CSV</p>
      <p className="mt-1 text-xs text-gray-500">
        First row names the columns: <span className="font-mono">{CSV_COLUMNS.join(', ')}</span>. Only entity and obligation are required.
        Dates as 2027-01-07 or 07/01/2027; repeats as once, monthly, bimonthly or yearly. If any row is wrong, nothing is imported.
      </p>
      <input type="file" accept=".csv,text/csv" className="mt-3 block text-sm"
        onChange={async e => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()) }} />
      <textarea className="mt-2 w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-xs" rows={6} value={csv}
        onChange={e => setCsv(e.target.value)}
        placeholder={'entity,obligation,period,due_date,status,handled_by,repeats,notes\nSimba Ventures (Kanaan Guest Farm),EMP201,Jan 2027,2027-02-05,open,,monthly,'} />
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button onClick={importIt} disabled={busy || !csv.trim()} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50">
          {busy ? 'Importing…' : 'Import'}
        </button>
        <button onClick={onCancel} className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50">Cancel</button>
      </div>
    </div>
  )
}
