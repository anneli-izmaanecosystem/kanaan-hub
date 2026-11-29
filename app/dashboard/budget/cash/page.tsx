'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronLeft, Trash2 } from 'lucide-react'
import { cn, fmt, fmtDate, getJson } from '@/lib/utils'

type Line = { key: string; label: string; section: 'in' | 'pay' | 'fix' | 'cap' }
type CapexItem = { key: string; label: string }
type Entry = {
  id: number; entryDate: string; description: string; direction: 'in' | 'out'; amount: number
  targetKind: 'line' | 'capex'; targetKey: string; paidBy: string; notes: string | null; createdBy: string | null
}

const PAID_BY = [
  { value: 'cash', label: 'Petty cash / till' },
  { value: 'anneli', label: 'Anneli personally' },
  { value: 'matthew', label: 'Matthew personally' },
  { value: 'other', label: 'Other' },
]

const input = 'mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300'
const label = 'text-[10px] uppercase tracking-wide font-semibold text-gray-500'

export default function CashInputsPage() {
  const today = new Date().toISOString().slice(0, 10)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [lines, setLines] = useState<Line[]>([])
  const [capexItems, setCapexItems] = useState<CapexItem[]>([])
  const [entries, setEntries] = useState<Entry[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState({
    entryDate: today, description: '', direction: 'out' as 'in' | 'out', amount: '',
    target: '', paidBy: 'cash', notes: '',
  })

  useEffect(() => {
    getJson<{ lines: Line[]; capexItems: CapexItem[] }>('/api/budget')
      .then(d => { setLines(d.lines); setCapexItems(d.capexItems) })
      .catch(e => setError(e.message))
  }, [])

  useEffect(() => {
    setLoading(true)
    getJson<Entry[]>(`/api/budget/cash-inputs?month=${month}`)
      .then(setEntries).catch(e => setError(e.message)).finally(() => setLoading(false))
  }, [month])

  const set = (k: keyof typeof form, v: string) => setForm(f => ({ ...f, [k]: v }))
  // Only targets that fit the direction: money in goes to a cash-in line; money out to
  // an expense line or a capex item.
  // The 'capex' line is the total of the capex items, so capex is tagged per item.
  const lineOptions = lines.filter(l => l.key !== 'capex' && (form.direction === 'in') === (l.section === 'in'))
  const targetLabel = (e: Entry) =>
    e.targetKind === 'capex' ? `Capex · ${capexItems.find(c => c.key === e.targetKey)?.label ?? e.targetKey}`
      : lines.find(l => l.key === e.targetKey)?.label ?? e.targetKey

  async function save() {
    const [targetKind, targetKey] = form.target.split(':')
    if (!form.description.trim() || !form.amount || !targetKey) { setError('Date, description, amount and budget line are required'); return }
    setSaving(true); setError('')
    try {
      const res = await fetch('/api/budget/cash-inputs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entryDate: form.entryDate, description: form.description, direction: form.direction,
          amount: parseFloat(form.amount), targetKind, targetKey, paidBy: form.paidBy, notes: form.notes || null,
        }),
      })
      const body = await res.json()
      if (!res.ok) { setError(body.error ?? 'Save failed'); return }
      if (body.entryDate.slice(0, 7) === month) setEntries(prev => [...prev, body].sort((a, b) => a.entryDate.localeCompare(b.entryDate)))
      setForm(f => ({ ...f, description: '', amount: '', notes: '' }))
    } finally { setSaving(false) }
  }

  async function remove(id: number) {
    if (!confirm('Delete this cash input?')) return
    const res = await fetch(`/api/budget/cash-inputs/${id}`, { method: 'DELETE' })
    if (res.ok) setEntries(prev => prev.filter(e => e.id !== id))
    else setError((await res.json()).error ?? 'Delete failed')
  }

  const totalIn = entries.filter(e => e.direction === 'in').reduce((s, e) => s + e.amount, 0)
  const totalOut = entries.filter(e => e.direction === 'out').reduce((s, e) => s + e.amount, 0)

  return (
    <div className="p-6">
      <div className="mb-5 flex items-center gap-3">
        <Link href="/dashboard/budget" className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900">
          <ChevronLeft size={15} /> Budget
        </Link>
        <span className="text-gray-300">/</span>
        <h1 className="text-2xl font-semibold text-gray-900">Cash inputs</h1>
      </div>
      <p className="mb-6 max-w-3xl text-sm text-gray-500">
        Money in or out that never goes through QuickBooks or the rest of the Hub: cash wages, a bowser fill paid
        personally, cash from a guest. Tag each one to its budget line; the monthly budget run adds these to the
        QuickBooks figures.
      </p>

      <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
        <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-5 py-4"><h2 className="text-sm font-semibold text-gray-900">Add a cash input</h2></div>
          <div className="space-y-4 px-5 py-4">
            <div className="grid grid-cols-2 gap-3">
              <div><label className={label}>Date</label><input type="date" value={form.entryDate} onChange={e => set('entryDate', e.target.value)} className={input} /></div>
              <div>
                <label className={label}>Direction</label>
                <select value={form.direction} onChange={e => setForm(f => ({ ...f, direction: e.target.value as 'in' | 'out', target: '' }))} className={input}>
                  <option value="out">Money out</option><option value="in">Money in</option>
                </select>
              </div>
            </div>
            <div><label className={label}>Description</label><input value={form.description} onChange={e => set('description', e.target.value)} placeholder="e.g. Cash wages - Lucas, week 2" className={input} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className={label}>Amount (R)</label><input type="number" step="0.01" value={form.amount} onChange={e => set('amount', e.target.value)} className={input} /></div>
              <div>
                <label className={label}>Paid by / from</label>
                <select value={form.paidBy} onChange={e => set('paidBy', e.target.value)} className={input}>
                  {PAID_BY.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className={label}>Budget line</label>
              <select value={form.target} onChange={e => set('target', e.target.value)} className={input}>
                <option value="">Choose…</option>
                <optgroup label="Budget lines">{lineOptions.map(l => <option key={l.key} value={`line:${l.key}`}>{l.label}</option>)}</optgroup>
                {form.direction === 'out' && <optgroup label="Capex">{capexItems.map(c => <option key={c.key} value={`capex:${c.key}`}>{c.label}</option>)}</optgroup>}
              </select>
            </div>
            <div><label className={label}>Notes</label><input value={form.notes} onChange={e => set('notes', e.target.value)} className={input} /></div>
            {error && <p className="text-xs text-red-600">{error}</p>}
            <button onClick={save} disabled={saving} className="w-full rounded-lg bg-gray-900 py-2.5 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-40">
              {saving ? 'Saving…' : 'Save cash input'}
            </button>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
            <input type="month" value={month} onChange={e => setMonth(e.target.value)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm" />
            <span className="text-xs text-gray-500">In {fmt(totalIn)} · Out {fmt(totalOut)}</span>
          </div>
          {loading ? <p className="p-6 text-sm text-gray-400">Loading…</p> : entries.length === 0 ? (
            <p className="p-6 text-sm text-gray-400">No cash inputs for this month.</p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {entries.map(e => (
                  <tr key={e.id} className="border-t border-gray-50">
                    <td className="px-5 py-2 text-gray-500">{fmtDate(e.entryDate)}</td>
                    <td className="px-3 py-2">
                      <div className="text-gray-900">{e.description}</div>
                      <div className="text-xs text-gray-400">{targetLabel(e)} · {PAID_BY.find(p => p.value === e.paidBy)?.label ?? e.paidBy}{e.notes ? ` · ${e.notes}` : ''}</div>
                    </td>
                    <td className={cn('px-3 py-2 text-right tabular-nums', e.direction === 'in' ? 'text-emerald-700' : 'text-gray-900')}>{e.direction === 'in' ? '+' : '−'}{fmt(e.amount)}</td>
                    <td className="px-3 py-2 text-right">
                      <button onClick={() => remove(e.id)} title="Delete" className="text-gray-300 hover:text-red-600"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}
