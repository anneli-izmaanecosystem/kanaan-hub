'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Wallet } from 'lucide-react'
import { cn, getJson } from '@/lib/utils'

type Amounts = Record<string, number>
type Section = 'in' | 'pay' | 'fix' | 'cap'
type Line = { key: string; label: string; section: Section; budget: Amounts }
type CapexItem = { key: string; label: string; category: string | null; budget: Amounts }
type Actual = {
  month: string; values: Amounts; capex: Amounts; bankEnd: number | null
  note: string | null; status: 'final' | 'provisional'; source: string | null; updatedBy: string | null; updatedAt: string
  report?: string | null; reportAt?: string | null
}
type Budget = {
  plan: { title: string; source: string | null; months: string[]; cashMonths?: string[]; opening: Amounts; openingNote: string | null; capexAllocation: Amounts; updatedAt: string }
  lines: Line[]
  capexItems: CapexItem[]
  actuals: Actual[]
  cashTotals: Record<string, { values: Amounts; capex: Amounts }>
}

const SECTIONS: { key: Section; label: string }[] = [
  { key: 'in', label: 'Cash in' },
  { key: 'pay', label: 'Payroll' },
  { key: 'fix', label: 'Fixed and running costs' },
  { key: 'cap', label: 'Capex and extra bond payments' },
]

const R = (n: number | null | undefined) =>
  n == null ? '–' : new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 }).format(n)
const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(y, mo - 1, 1).toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })
}
const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((s, x) => s + (x ?? 0), 0)

/** Positive variance is good: more cash in, or less cash out, than budgeted. */
function Variance({ budget, actual, isIn }: { budget: number | null; actual: number | null; isIn: boolean }) {
  if (actual == null || budget == null) return <td className="px-3 py-2 text-right text-gray-300">–</td>
  const v = isIn ? actual - budget : budget - actual
  return <td className={cn('px-3 py-2 text-right tabular-nums', v >= 0 ? 'text-emerald-700' : 'text-red-600')}>{v >= 0 ? '+' : ''}{R(v)}</td>
}

function AmountInput({ value, onSave }: { value: number | null; onSave: (v: number | null) => void }) {
  const [text, setText] = useState(value == null ? '' : String(value))
  useEffect(() => { setText(value == null ? '' : String(value)) }, [value])
  return (
    <input
      inputMode="decimal"
      value={text}
      placeholder="Actual"
      onChange={e => setText(e.target.value)}
      onBlur={() => {
        const cleaned = text.replace(/[\sR,]/g, '')
        const next = cleaned === '' ? null : Number(cleaned)
        if (next !== null && !Number.isFinite(next)) { setText(value == null ? '' : String(value)); return }
        if (next !== value) onSave(next)
      }}
      className="w-32 rounded-md border border-gray-200 px-2 py-1 text-right text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-gray-300"
    />
  )
}

type QboStatus = {
  configured: boolean; connected: boolean; companyName?: string | null; realmId?: string
  reconnectBy?: string; expired?: boolean
}

const QBO_RESULT: Record<string, string> = {
  connected: 'QuickBooks connected.',
  denied: 'QuickBooks access was not approved.',
  invalid: 'The QuickBooks connection could not be verified. Please try again.',
  failed: 'Connecting QuickBooks failed. Please try again.',
}

/** QuickBooks connection for the budget agent's read-only QBO tools. */
function QuickBooksConnection() {
  const [status, setStatus] = useState<QboStatus | null>(null)
  const [result, setResult] = useState('')
  useEffect(() => {
    getJson<QboStatus>('/api/qbo/status').then(setStatus).catch(() => setStatus(null))
    const r = new URLSearchParams(window.location.search).get('qbo')
    if (r && QBO_RESULT[r]) setResult(QBO_RESULT[r])
  }, [])
  if (!status?.configured) return null
  // A full page navigation, not a client-side link: the route redirects to Intuit.
  const connect = (label: string) => (
    <a href="/api/qbo/connect" className="rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">{label}</a>
  )
  const renewSoon = status.reconnectBy && new Date(status.reconnectBy).getTime() - Date.now() < 14 * 864e5
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
      {result && <span className={result === QBO_RESULT.connected ? 'text-emerald-700' : 'text-red-600'}>{result}</span>}
      {!status.connected ? (
        <>QuickBooks is not connected. {connect('Connect QuickBooks')}</>
      ) : status.expired ? (
        <span className="text-red-600">QuickBooks connection expired. {connect('Reconnect')}</span>
      ) : (
        <>
          QuickBooks: {status.companyName ?? status.realmId}
          {renewSoon && <span className="text-amber-700"> · renew by {new Date(status.reconnectBy!).toLocaleDateString('en-ZA')}</span>}
          {renewSoon && connect('Reconnect')}
        </>
      )}
    </div>
  )
}

const VIEW_KEY = 'budget-view'

/**
 * The six cash-flow months side by side, like the budget workbook's 6-Month Summary:
 * each cell is the actual with the budget under it, coloured by variance. "To date"
 * compares actual with budget over the months that have actuals only, so a month not
 * yet recorded doesn't read as a saving.
 */
function SixMonthView({ data, closings, onOpenMonth }: {
  data: Budget; closings: Record<string, number>; onOpenMonth: (m: string) => void
}) {
  const months = data.plan.cashMonths?.length ? data.plan.cashMonths : data.plan.months.slice(0, 6)
  const act = (m: string) => data.actuals.find(a => a.month === m)
  const recorded = months.filter(m => Object.keys(act(m)?.values ?? {}).length > 0)
  const sign = (s: Section) => (s === 'in' ? 1 : -1)

  const lineBudget = (l: Line, m: string) => (typeof l.budget[m] === 'number' ? l.budget[m] : null)
  const lineActual = (l: Line, m: string) => {
    const v = act(m)?.values[l.key]
    return typeof v === 'number' ? v : null
  }
  const total = (ls: Line[], m: string, which: 'b' | 'a', signed = false) =>
    sum(ls.map(l => (signed ? sign(l.section) : 1) * ((which === 'b' ? lineBudget(l, m) : lineActual(l, m)) ?? 0)))

  /** Actual over budget; red when worse than budget, green when better. */
  const Cell = ({ a, b, isIn, strong }: { a: number | null; b: number | null; isIn: boolean; strong?: boolean }) => {
    const v = a != null && b != null ? (isIn ? a - b : b - a) : null
    return (
      <td className="px-3 py-1.5 text-right align-top">
        <div className={cn('tabular-nums', strong && 'font-semibold', v == null ? 'text-gray-900' : v >= 0 ? 'text-emerald-700' : 'text-red-600')}>{a == null ? '–' : R(a)}</div>
        <div className="text-[11px] tabular-nums text-gray-400">{b == null ? '' : `B ${R(b)}`}</div>
      </td>
    )
  }
  const ToDate = ({ ls, signed, isIn, strong }: { ls: Line[]; signed?: boolean; isIn: boolean; strong?: boolean }) => {
    const a = sum(recorded.map(m => total(ls, m, 'a', signed)))
    const b = sum(recorded.map(m => total(ls, m, 'b', signed)))
    return recorded.length ? <Cell a={a} b={b} isIn={isIn} strong={strong} /> : <td className="px-3 py-1.5 text-right text-gray-300">–</td>
  }
  const Budget6 = ({ ls, signed }: { ls: Line[]; signed?: boolean }) => (
    <td className="px-3 py-1.5 text-right align-top tabular-nums text-gray-500">{R(sum(months.map(m => total(ls, m, 'b', signed))))}</td>
  )

  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-gray-100 px-5 py-3">
        <h2 className="text-sm font-semibold text-gray-900">6-month view · {monthLabel(months[0])} – {monthLabel(months[months.length - 1])}</h2>
        <span className="text-xs text-gray-400">Actual on top, budget (B) underneath · green better than budget, red worse · click a month to open it</span>
      </div>
      <table className="w-full min-w-[1100px] text-sm">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wide text-gray-500">
            <th className="sticky left-0 bg-white px-5 py-2">Line</th>
            {months.map(m => (
              <th key={m} className="px-3 py-2 text-right">
                <button onClick={() => onOpenMonth(m)} className="uppercase hover:text-gray-900 hover:underline">{monthLabel(m)}</button>
                {act(m)?.status === 'provisional' && <div className="normal-case text-amber-600">provisional</div>}
              </th>
            ))}
            <th className="border-l border-gray-100 px-3 py-2 text-right">To date<div className="normal-case text-gray-400">{recorded.length} {recorded.length === 1 ? 'month' : 'months'}</div></th>
            <th className="px-3 py-2 text-right">6-month budget</th>
          </tr>
        </thead>
        <tbody>
          {SECTIONS.map(s => {
            const L = data.lines.filter(l => l.section === s.key)
            if (!L.length) return null
            const isIn = s.key === 'in'
            return [
              <tr key={s.key} className="bg-gray-50"><td colSpan={months.length + 3} className="sticky left-0 px-5 py-1.5 text-xs font-semibold text-gray-600">{s.label}</td></tr>,
              ...L.map(l => (
                <tr key={l.key} className="border-t border-gray-50">
                  <td className="sticky left-0 bg-white px-5 py-1.5 text-gray-700">{l.label}</td>
                  {months.map(m => <Cell key={m} a={lineActual(l, m)} b={lineBudget(l, m)} isIn={isIn} />)}
                  <ToDate ls={[l]} isIn={isIn} />
                  <Budget6 ls={[l]} />
                </tr>
              )),
              <tr key={`${s.key}-t`} className="border-t border-gray-200">
                <td className="sticky left-0 bg-white px-5 py-1.5 font-medium text-gray-900">Total {s.label.toLowerCase()}</td>
                {months.map(m => <Cell key={m} a={recorded.includes(m) ? total(L, m, 'a') : null} b={total(L, m, 'b')} isIn={isIn} strong />)}
                <ToDate ls={L} isIn={isIn} strong />
                <Budget6 ls={L} />
              </tr>,
            ]
          })}
          <tr className="border-t-2 border-gray-300">
            <td className="sticky left-0 bg-white px-5 py-2 font-semibold">Net cash flow</td>
            {months.map(m => <Cell key={m} a={recorded.includes(m) ? total(data.lines, m, 'a', true) : null} b={total(data.lines, m, 'b', true)} isIn strong />)}
            <ToDate ls={data.lines} signed isIn strong />
            <Budget6 ls={data.lines} signed />
          </tr>
          <tr className="border-t border-gray-100">
            <td className="sticky left-0 bg-white px-5 py-1.5 text-gray-700">Closing cash (actual bank)</td>
            {months.map(m => <Cell key={m} a={act(m)?.bankEnd ?? null} b={closings[m] ?? null} isIn />)}
            <td className="border-l border-gray-100" /><td />
          </tr>
          <tr className="border-t border-gray-100">
            <td className="sticky left-0 bg-white px-5 py-1.5 text-gray-700">Capex vs allocation</td>
            {months.map(m => {
              const a = act(m)
              return <Cell key={m} a={a && Object.keys(a.capex).length ? sum(Object.values(a.capex)) : null} b={data.plan.capexAllocation[m] ?? 0} isIn={false} />
            })}
            {(() => {
              const a = sum(recorded.map(m => sum(Object.values(act(m)?.capex ?? {}))))
              const b = sum(recorded.map(m => data.plan.capexAllocation[m] ?? 0))
              return recorded.length ? <Cell a={a} b={b} isIn={false} /> : <td />
            })()}
            <td className="px-3 py-1.5 text-right align-top tabular-nums text-gray-500">{R(sum(months.map(m => data.plan.capexAllocation[m] ?? 0)))}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

export default function BudgetPage() {
  const [data, setData] = useState<Budget | null>(null)
  const [error, setError] = useState('')
  const [sel, setSel] = useState('')
  const [view, setView] = useState<'month' | 'six'>('month')
  // Remember the chosen view for this browser; storage can be unavailable (private mode)
  useEffect(() => {
    try { if (localStorage.getItem(VIEW_KEY) === 'six') setView('six') } catch {}
  }, [])
  const chooseView = (v: 'month' | 'six') => {
    setView(v)
    try { localStorage.setItem(VIEW_KEY, v) } catch {}
  }
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    getJson<Budget>('/api/budget').then(d => {
      setData(d)
      // Open on the latest month with actuals, else the first budget month
      const recorded = d.actuals.filter(a => Object.keys(a.values).length || a.bankEnd != null).map(a => a.month)
      setSel(recorded.at(-1) ?? d.plan.months[0] ?? '')
    }).catch(e => setError(e.message))
  }, [])

  const actualFor = (m: string) => data?.actuals.find(a => a.month === m)

  async function save(month: string, patch: Partial<{ values: Record<string, number | null>; capex: Record<string, number | null>; bankEnd: number | null; note: string; status: string }>) {
    setSaving(true); setError('')
    try {
      const res = await fetch(`/api/budget/actuals/${month}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      })
      const body = await res.json()
      if (!res.ok) { setError(body.error ?? 'Save failed'); return }
      setData(d => d && ({ ...d, actuals: [...d.actuals.filter(a => a.month !== month), body].sort((a, b) => a.month.localeCompare(b.month)) }))
    } finally { setSaving(false) }
  }

  // Budget closing cash, chained month to month from the plan's opening balance
  const closings = useMemo(() => {
    const out: Record<string, number> = {}
    if (!data) return out
    let bal = 0
    for (const m of data.plan.months) {
      if (typeof data.plan.opening[m] === 'number') bal = data.plan.opening[m]
      const hasBudget = data.lines.some(l => l.budget[m] != null)
      if (!hasBudget) continue
      bal += sum(data.lines.map(l => (l.section === 'in' ? 1 : -1) * (l.budget[m] ?? 0)))
      out[m] = bal
    }
    return out
  }, [data])

  if (error && !data) return <div className="p-6"><p className="text-sm text-red-600">Could not load the budget: {error}</p></div>
  if (!data) return <div className="p-6"><p className="text-sm text-gray-400">Loading…</p></div>

  const act = actualFor(sel)
  const cash = data.cashTotals[sel] ?? { values: {}, capex: {} }
  const a = (key: string) => (act && typeof act.values[key] === 'number' ? act.values[key] : null)
  const b = (l: Line) => (typeof l.budget[sel] === 'number' ? l.budget[sel] : null)
  const budIn = sum(data.lines.filter(l => l.section === 'in').map(b))
  const budOut = sum(data.lines.filter(l => l.section !== 'in').map(b))
  const actIn = sum(data.lines.filter(l => l.section === 'in').map(l => a(l.key)))
  const actOut = sum(data.lines.filter(l => l.section !== 'in').map(l => a(l.key)))
  const capexActual = sum(Object.values(act?.capex ?? {}))
  const capexAlloc = data.plan.capexAllocation[sel] ?? 0
  const capexRows = data.capexItems.filter(c => (c.budget[sel] ?? 0) > 0 || act?.capex[c.key] != null || cash.capex[c.key] != null)

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Wallet size={22} className="text-gray-400" />
          <div>
            <h1 className="text-2xl font-semibold text-gray-900">Budget</h1>
            <p className="text-xs text-gray-400">{data.plan.title}{data.plan.source ? ` · ${data.plan.source}` : ''}</p>
            <QuickBooksConnection />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/dashboard/budget/cash" className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">Cash inputs</Link>
          <div className="flex rounded-lg border border-gray-200 bg-white p-0.5 text-sm">
            {(['month', 'six'] as const).map(v => (
              <button key={v} onClick={() => chooseView(v)}
                className={cn('rounded-md px-3 py-1.5', view === v ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50')}>
                {v === 'month' ? 'Month' : '6 months'}
              </button>
            ))}
          </div>
          {view === 'month' && <select value={sel} onChange={e => setSel(e.target.value)} className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm">
            {data.plan.months.map(m => (
              <option key={m} value={m}>{monthLabel(m)}{actualFor(m)?.status === 'provisional' ? ' (provisional)' : ''}</option>
            ))}
          </select>}
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {view === 'six' ? (
        <SixMonthView data={data} closings={closings} onOpenMonth={m => { setSel(m); setView('month') }} />
      ) : (<>
      {act?.status === 'provisional' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          {monthLabel(sel)} is provisional: the books for this month are not complete yet.
        </div>
      )}

      {/* Tiles */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Cash in', value: R(act ? actIn : null), sub: `Budget ${R(budIn)}` },
          { label: 'Cash out', value: R(act ? actOut : null), sub: `Budget ${R(budOut)}` },
          { label: 'Closing cash', value: R(act?.bankEnd ?? null), sub: `Budget ${R(closings[sel] ?? null)} · actual is bank and cash at month end` },
          { label: 'Capex', value: R(act ? capexActual : null), sub: `Allocation ${R(capexAlloc)}`, bad: capexActual > capexAlloc },
        ].map(t => (
          <div key={t.label} className="rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-sm">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">{t.label}</p>
            <p className={cn('mt-1 text-xl font-semibold tabular-nums', t.bad ? 'text-red-600' : 'text-gray-900')}>{t.value}</p>
            <p className="mt-0.5 text-xs text-gray-400">{t.sub}</p>
          </div>
        ))}
      </div>

      {/* Cash flow */}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
          <h2 className="text-sm font-semibold text-gray-900">Cash flow · {monthLabel(sel)}</h2>
          <span className="text-xs text-gray-400">{saving ? 'Saving…' : 'Edit an actual and it saves when you leave the box'}</span>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[10px] uppercase tracking-wide text-gray-500">
              <th className="px-5 py-2">Line</th>
              <th className="px-3 py-2 text-right">Budget</th>
              <th className="px-3 py-2 text-right">Actual</th>
              <th className="px-3 py-2 text-right">Variance</th>
              <th className="px-3 py-2 text-right">Cash inputs</th>
            </tr>
          </thead>
          <tbody>
            {SECTIONS.map(s => {
              const L = data.lines.filter(l => l.section === s.key)
              if (!L.length) return null
              const sb = sum(L.map(b)), sa = sum(L.map(l => a(l.key))), na = L.filter(l => a(l.key) != null).length
              return [
                <tr key={s.key} className="bg-gray-50"><td colSpan={5} className="px-5 py-1.5 text-xs font-semibold text-gray-600">{s.label}</td></tr>,
                ...L.map(l => (
                  <tr key={l.key} className="border-t border-gray-50">
                    <td className="px-5 py-1.5 text-gray-700">{l.label}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-gray-500">{R(b(l))}</td>
                    <td className="px-3 py-1.5 text-right">
                      {l.key === 'capex'
                        // Totals the capex schedule below; entered per item there
                        ? <span className="pr-2 tabular-nums text-gray-700" title="Total of the capex items below">{R(a(l.key))}</span>
                        : <AmountInput value={a(l.key)} onSave={v => save(sel, { values: { [l.key]: v } })} />}
                    </td>
                    <Variance budget={b(l)} actual={a(l.key)} isIn={s.key === 'in'} />
                    <td className="px-3 py-1.5 text-right tabular-nums text-gray-400">{cash.values[l.key] ? R(cash.values[l.key]) : ''}</td>
                  </tr>
                )),
                <tr key={`${s.key}-t`} className="border-t border-gray-200 font-medium">
                  <td className="px-5 py-1.5 text-gray-900">Total {s.label.toLowerCase()}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{R(sb)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{na ? R(sa) : '–'}</td>
                  {na === L.length ? <Variance budget={sb} actual={sa} isIn={s.key === 'in'} /> : <td className="px-3 py-1.5 text-right text-xs text-gray-400">{na ? `${na} of ${L.length} lines` : '–'}</td>}
                  <td />
                </tr>,
              ]
            })}
            <tr className="border-t-2 border-gray-300 font-semibold">
              <td className="px-5 py-2">Net cash flow</td>
              <td className="px-3 py-2 text-right tabular-nums">{R(budIn - budOut)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{act ? R(actIn - actOut) : '–'}</td>
              {act ? <Variance budget={budIn - budOut} actual={actIn - actOut} isIn /> : <td />}
              <td />
            </tr>
          </tbody>
        </table>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Capex */}
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Capex · {monthLabel(sel)}</h2>
            <p className="text-xs text-gray-400">Funded from the monthly allocation, separate from operating cash.</p>
          </div>
          <table className="w-full text-sm">
            <tbody>
              {capexRows.map(c => {
                const ca = act && typeof act.capex[c.key] === 'number' ? act.capex[c.key] : null
                return (
                  <tr key={c.key} className="border-t border-gray-50">
                    <td className="px-5 py-1.5 text-gray-700">{c.label}<div className="text-[11px] text-gray-400">{c.category}</div></td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-gray-500">{R(c.budget[sel] ?? 0)}</td>
                    <td className="px-3 py-1.5 text-right"><AmountInput value={ca} onSave={v => save(sel, { capex: { [c.key]: v } })} /></td>
                    <Variance budget={c.budget[sel] ?? 0} actual={ca} isIn={false} />
                  </tr>
                )
              })}
              {!capexRows.length && <tr><td className="px-5 py-3 text-sm text-gray-400">No capex scheduled or recorded this month.</td></tr>}
            </tbody>
          </table>
        </div>

        {/* Month end */}
        <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-gray-900">Month end · {monthLabel(sel)}</h2>
          <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-500">Bank and cash at month end (actual)</label>
          <AmountInput value={act?.bankEnd ?? null} onSave={v => save(sel, { bankEnd: v })} />
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={act?.status === 'provisional'} onChange={e => save(sel, { status: e.target.checked ? 'provisional' : 'final' })} />
            Provisional (books not complete)
          </label>
          <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-500">Notes for this month</label>
          <textarea
            key={sel + (act?.updatedAt ?? '')}
            defaultValue={act?.note ?? ''}
            onBlur={e => { if (e.target.value !== (act?.note ?? '')) save(sel, { note: e.target.value }) }}
            rows={6}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300"
          />
          {act && <p className="text-xs text-gray-400">Last updated by {act.updatedBy ?? act.source ?? 'unknown'} · {new Date(act.updatedAt).toLocaleString('en-ZA')}</p>}
        </div>
      </div>

      {/* The budget agent's report for the month */}
      {act?.report && (
        <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-gray-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Agent report · {monthLabel(sel)}</h2>
            {act.reportAt && <span className="text-xs text-gray-400">Written {new Date(act.reportAt).toLocaleString('en-ZA')}</span>}
          </div>
          <div className="max-h-[32rem] overflow-y-auto whitespace-pre-wrap px-5 py-4 text-sm leading-relaxed text-gray-700">{act.report}</div>
        </div>
      )}

      {/* Six-month run */}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-5 py-3"><h2 className="text-sm font-semibold text-gray-900">Month by month</h2></div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[10px] uppercase tracking-wide text-gray-500">
              <th className="px-5 py-2">Month</th><th className="px-3 py-2 text-right">Budget net</th><th className="px-3 py-2 text-right">Actual net</th>
              <th className="px-3 py-2 text-right">Budget closing</th><th className="px-3 py-2 text-right">Actual bank</th><th className="px-3 py-2 text-right">Capex vs allocation</th>
            </tr>
          </thead>
          <tbody>
            {data.plan.months.map(m => {
              const ac = actualFor(m)
              const bn = sum(data.lines.map(l => (l.section === 'in' ? 1 : -1) * (l.budget[m] ?? 0)))
              const an = ac ? sum(data.lines.map(l => (l.section === 'in' ? 1 : -1) * (ac.values[l.key] ?? 0))) : null
              const hasBud = data.lines.some(l => l.budget[m] != null)
              const cx = ac ? sum(Object.values(ac.capex)) : null
              const al = data.plan.capexAllocation[m] ?? 0
              return (
                <tr key={m} onClick={() => setSel(m)} className={cn('cursor-pointer border-t border-gray-50 hover:bg-gray-50', m === sel && 'bg-gray-50')}>
                  <td className="px-5 py-1.5">{monthLabel(m)}{ac?.status === 'provisional' && <span className="ml-1 text-xs text-amber-600">prov.</span>}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{hasBud ? R(bn) : '–'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{an != null && Object.keys(ac!.values).length ? R(an) : '–'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{R(closings[m] ?? null)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{R(ac?.bankEnd ?? null)}</td>
                  <td className={cn('px-3 py-1.5 text-right tabular-nums', cx != null && cx > al ? 'text-red-600' : 'text-gray-700')}>{cx != null ? `${R(cx)} of ${R(al)}` : R(al)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      </>)}

      {data.plan.openingNote && <p className="text-xs text-gray-400">{data.plan.openingNote} Budget updated {data.plan.updatedAt?.slice(0, 10)}.</p>}
    </div>
  )
}
