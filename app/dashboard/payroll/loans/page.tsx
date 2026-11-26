'use client'

import { useState, useEffect, useCallback, Fragment } from 'react'
import Link from 'next/link'
import { fmt, fmtDate } from '@/lib/utils'
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react'

type Repayment = {
  id: number; runId: number | null; date: string; amount: string; note: string | null
  runStatus: string | null
}
type LoanRow = {
  loan: {
    id: number; workerId: number; issuedDate: string; amount: string; instalment: string
    firstDeductionDate: string; reason: string | null; status: string
  }
  worker: { id: number; name: string }
  entity: { name: string }
  repaid: number; pending: number; balance: number; status: 'active' | 'settled' | 'cancelled'
  repayments: Repayment[]
  plan: { month: string; amount: number; balanceAfter: number }[]
}
type WorkerOpt = { worker: { id: number; name: string; active: boolean }; entity: { name: string } }

const today = () => new Date().toISOString().slice(0, 10)
const monthLabel = (ym: string) =>
  new Date(ym.slice(0, 7) + '-15T12:00:00Z').toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })

const STATUS: Record<string, string> = {
  active:    'bg-amber-100 text-amber-800',
  settled:   'bg-green-100 text-green-800',
  cancelled: 'bg-gray-100 text-gray-500',
}

export default function LoansPage() {
  const [loans,   setLoans]   = useState<LoanRow[]>([])
  const [staff,   setStaff]   = useState<WorkerOpt[]>([])
  const [open,    setOpen]    = useState<number | null>(null)
  const [showNew, setShowNew] = useState(false)
  const [filter,  setFilter]  = useState<'open' | 'all'>('open')
  const [form,    setForm]    = useState({ workerId: '', issuedDate: today(), amount: '', instalment: '', firstDeductionDate: today(), reason: '' })
  const [error,   setError]   = useState('')
  const [saving,  setSaving]  = useState(false)

  const load = useCallback(() => { fetch('/api/loans').then(r => r.json()).then(setLoans) }, [])
  useEffect(() => {
    load()
    fetch('/api/workers').then(r => r.json()).then((rows: WorkerOpt[]) => setStaff(rows.filter(r => r.worker.active)))
  }, [load])

  const amt = parseFloat(form.amount) || 0
  const ins = parseFloat(form.instalment) || 0
  const months = amt > 0 && ins > 0 ? Math.ceil(amt / ins) : 0

  async function issue(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError('')
    const res = await fetch('/api/loans', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
    })
    setSaving(false)
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Could not save'); return }
    const loan = await res.json()
    setShowNew(false); setOpen(loan.id)
    setForm({ workerId: '', issuedDate: today(), amount: '', instalment: '', firstDeductionDate: today(), reason: '' })
    load()
  }

  const shown = filter === 'open' ? loans.filter(l => l.status === 'active') : loans
  const totalOut = loans.filter(l => l.status === 'active').reduce((s, l) => s + l.balance, 0)

  const inp = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-300'
  const lbl = 'block text-xs font-medium text-gray-600 mb-1'

  return (
    <div className="p-8 max-w-5xl">
      <div className="flex items-center gap-2 mb-1">
        <Link href="/dashboard/payroll" className="text-sm text-gray-400 hover:text-gray-600">Payroll</Link>
        <span className="text-gray-300">/</span>
        <span className="text-sm text-gray-600">Loans</span>
      </div>
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-2xl font-semibold text-gray-900">Staff Loans</h1>
        <button onClick={() => { setShowNew(true); setError('') }}
          className="flex items-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700">
          <Plus size={15} /> Issue Loan
        </button>
      </div>
      <p className="text-sm text-gray-500 mb-6">
        Each payroll run from the first deduction date takes the monthly instalment off the worker&apos;s pay as a
        &ldquo;Loan repayment&rdquo; line, and it comes off the balance straight away. Change or skip a month on the worker&apos;s attendance page while the run is a draft.
      </p>

      <div className="flex items-center justify-between mb-3">
        <div className="flex gap-2">
          {(['open', 'all'] as const).map(f => (
            <button key={f} onClick={() => setFilter(f)}
              className={`rounded-full px-3 py-1 text-xs font-medium ${filter === f ? 'bg-gray-900 text-white' : 'border border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
              {f === 'open' ? 'Being repaid' : 'All loans'}
            </button>
          ))}
        </div>
        <p className="text-sm text-gray-600">Outstanding: <span className="font-semibold text-gray-900">{fmt(totalOut)}</span></p>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="px-4 py-2.5 text-left font-medium">Worker</th>
              <th className="px-4 py-2.5 text-left font-medium">Issued</th>
              <th className="px-4 py-2.5 text-right font-medium">Loan</th>
              <th className="px-4 py-2.5 text-right font-medium">Per month</th>
              <th className="px-4 py-2.5 text-right font-medium">Repaid</th>
              <th className="px-4 py-2.5 text-right font-medium">Balance</th>
              <th className="px-4 py-2.5 text-center font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-sm text-gray-400">
                {filter === 'open' ? 'No loans being repaid.' : 'No loans yet.'}
              </td></tr>
            )}
            {shown.map(l => {
              const isOpen = open === l.loan.id
              return (
                <Fragment key={l.loan.id}>
                  <tr className="hover:bg-gray-50 cursor-pointer" onClick={() => setOpen(isOpen ? null : l.loan.id)}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        {isOpen ? <ChevronDown size={14} className="text-gray-400" /> : <ChevronRight size={14} className="text-gray-400" />}
                        <span className="font-medium text-gray-900">{l.worker.name}</span>
                      </div>
                      <p className="ml-5 text-xs text-gray-400">{l.loan.reason ?? l.entity.name}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-600">{fmtDate(l.loan.issuedDate)}</td>
                    <td className="px-4 py-3 text-right text-gray-700">{fmt(parseFloat(l.loan.amount))}</td>
                    <td className="px-4 py-3 text-right text-gray-700">{fmt(parseFloat(l.loan.instalment))}</td>
                    <td className="px-4 py-3 text-right text-gray-700">{fmt(l.repaid)}</td>
                    <td className="px-4 py-3 text-right font-semibold text-gray-900">
                      {fmt(l.balance)}
                      {l.pending > 0 && <p className="text-[10px] font-normal text-gray-400">incl. {fmt(l.pending)} on a draft run</p>}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS[l.status]}`}>{l.status}</span>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr><td colSpan={7} className="bg-gray-50 px-6 py-4"><LoanDetail l={l} onChange={load} /></td></tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      {showNew && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="w-full max-w-lg rounded-2xl bg-white p-8 shadow-xl">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-lg font-semibold">Issue a Loan</h2>
              <button onClick={() => setShowNew(false)}><X size={20} /></button>
            </div>
            <form onSubmit={issue} className="space-y-4">
              <div>
                <label className={lbl}>Worker *</label>
                <select className={inp} required value={form.workerId} onChange={e => setForm({ ...form, workerId: e.target.value })}>
                  <option value="">Select…</option>
                  {staff.map(s => <option key={s.worker.id} value={s.worker.id}>{s.worker.name} — {s.entity.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={lbl}>Loan amount (R) *</label>
                  <input type="number" step="0.01" min="0.01" required className={inp} value={form.amount}
                    onChange={e => setForm({ ...form, amount: e.target.value })} />
                </div>
                <div>
                  <label className={lbl}>Repay per month (R) *</label>
                  <input type="number" step="0.01" min="0.01" required className={inp} value={form.instalment}
                    onChange={e => setForm({ ...form, instalment: e.target.value })} />
                </div>
                <div>
                  <label className={lbl}>Date issued *</label>
                  <input type="date" required className={inp} value={form.issuedDate}
                    onChange={e => setForm({ ...form, issuedDate: e.target.value, firstDeductionDate: form.firstDeductionDate < e.target.value ? e.target.value : form.firstDeductionDate })} />
                </div>
                <div>
                  <label className={lbl}>First deduction from *</label>
                  <input type="date" required className={inp} value={form.firstDeductionDate} min={form.issuedDate}
                    onChange={e => setForm({ ...form, firstDeductionDate: e.target.value })} />
                  <p className="mt-1 text-[11px] text-gray-400">The first payroll run ending on or after this date deducts.</p>
                </div>
              </div>
              <div>
                <label className={lbl}>Reason</label>
                <input className={inp} placeholder="e.g. School fees" value={form.reason}
                  onChange={e => setForm({ ...form, reason: e.target.value })} />
              </div>
              {months > 0 && (
                <p className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-600">
                  Repaid over <span className="font-semibold">{months} month{months !== 1 ? 's' : ''}</span>
                  {amt % ins > 0.001 && <> ({months - 1} × {fmt(ins)} + a last instalment of {fmt(Math.round((amt - ins * (months - 1)) * 100) / 100)})</>}.
                </p>
              )}
              {error && <p className="text-sm text-red-600">{error}</p>}
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowNew(false)}
                  className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50">Cancel</button>
                <button type="submit" disabled={saving}
                  className="rounded-lg bg-gray-900 px-6 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Issue Loan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

function LoanDetail({ l, onChange }: { l: LoanRow; onChange: () => void }) {
  const [mode,  setMode]  = useState<'none' | 'repay' | 'edit'>('none')
  const [repay, setRepay] = useState({ date: today(), amount: '', note: '' })
  const [edit,  setEdit]  = useState({ instalment: l.loan.instalment, firstDeductionDate: l.loan.firstDeductionDate, reason: l.loan.reason ?? '' })
  const [error, setError] = useState('')

  async function call(url: string, method: string, body?: unknown) {
    setError('')
    const res = await fetch(url, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Could not save'); return false }
    setMode('none'); onChange(); return true
  }

  const inp = 'rounded border border-gray-200 px-2 py-1 text-xs'
  let running = parseFloat(l.loan.amount)

  return (
    <div className="grid grid-cols-2 gap-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">Repayments</p>
        <table className="w-full text-xs">
          <tbody className="divide-y divide-gray-100">
            <tr><td className="py-1 text-gray-500">{fmtDate(l.loan.issuedDate)}</td><td className="py-1 text-gray-500">Loan issued</td>
              <td /><td className="py-1 text-right font-medium text-gray-800">{fmt(running)}</td></tr>
            {l.repayments.map(r => {
              running = Math.round((running - parseFloat(r.amount)) * 100) / 100
              return (
                <tr key={r.id}>
                  <td className="py-1 text-gray-500">{fmtDate(r.date)}</td>
                  <td className="py-1 text-gray-600">
                    {r.runId
                      ? <Link href={`/dashboard/payroll/${r.runId}/payslip/${l.worker.id}`} className="text-blue-600 hover:underline">Payslip, run #{r.runId}</Link>
                      : (r.note ?? 'Paid directly')}
                    {r.runStatus === 'draft' && <span className="ml-1 text-amber-600">(draft)</span>}
                  </td>
                  <td className="py-1 text-right text-red-600">-{fmt(parseFloat(r.amount))}</td>
                  <td className="py-1 text-right font-medium text-gray-800">
                    {fmt(running)}
                    {r.runId == null && (
                      <button title="Remove" onClick={() => confirm('Remove this direct repayment?') && call(`/api/loans/${l.loan.id}/repayments?repaymentId=${r.id}`, 'DELETE')}
                        className="ml-2 text-gray-300 hover:text-red-500">✕</button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">Repayment plan</p>
        {l.plan.length === 0 ? (
          <p className="text-xs text-gray-400">{l.status === 'settled' ? 'Fully repaid.' : l.status === 'cancelled' ? 'Cancelled — no further deductions.' : 'Nothing scheduled.'}</p>
        ) : (
          <table className="w-full text-xs">
            <tbody className="divide-y divide-gray-100">
              {l.plan.map(p => (
                <tr key={p.month}>
                  <td className="py-1 text-gray-600">{monthLabel(p.month)}</td>
                  <td className="py-1 text-right text-gray-600">-{fmt(p.amount)}</td>
                  <td className="py-1 text-right text-gray-400">{fmt(p.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          {l.status === 'active' && (
            <>
              <button onClick={() => setMode(mode === 'repay' ? 'none' : 'repay')}
                className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50">Record direct repayment</button>
              <button onClick={() => setMode(mode === 'edit' ? 'none' : 'edit')}
                className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50">Change plan</button>
              <button onClick={() => confirm(`Cancel this loan? No further deductions will be made; the balance of ${fmt(l.balance)} is written off.`) && call(`/api/loans/${l.loan.id}`, 'PATCH', { status: 'cancelled' })}
                className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs text-red-600 hover:bg-red-50">Cancel loan</button>
            </>
          )}
          {l.status === 'cancelled' && (
            <button onClick={() => call(`/api/loans/${l.loan.id}`, 'PATCH', { status: 'active' })}
              className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50">Reactivate</button>
          )}
          {l.repayments.every(r => r.runStatus === 'draft') && (
            <button onClick={() => confirm('Delete this loan? Use this only for a loan entered by mistake.') && call(`/api/loans/${l.loan.id}`, 'DELETE')}
              className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs text-red-600 hover:bg-red-50">Delete</button>
          )}
        </div>

        {mode === 'repay' && (
          <form onSubmit={e => { e.preventDefault(); call(`/api/loans/${l.loan.id}/repayments`, 'POST', repay) }}
            className="mt-3 flex flex-wrap items-end gap-2">
            <input type="date" required className={inp} value={repay.date} onChange={e => setRepay({ ...repay, date: e.target.value })} />
            <input type="number" step="0.01" min="0.01" required placeholder="Amount" className={`${inp} w-24`}
              value={repay.amount} onChange={e => setRepay({ ...repay, amount: e.target.value })} />
            <input placeholder="Note (e.g. cash)" className={inp} value={repay.note} onChange={e => setRepay({ ...repay, note: e.target.value })} />
            <button className="rounded bg-gray-900 px-3 py-1 text-xs text-white">Save</button>
          </form>
        )}
        {mode === 'edit' && (
          <form onSubmit={e => { e.preventDefault(); call(`/api/loans/${l.loan.id}`, 'PATCH', edit) }}
            className="mt-3 flex flex-wrap items-end gap-2 text-xs">
            <label className="text-gray-500">Per month<br />
              <input type="number" step="0.01" min="0.01" required className={`${inp} w-24`} value={edit.instalment}
                onChange={e => setEdit({ ...edit, instalment: e.target.value })} /></label>
            <label className="text-gray-500">First deduction<br />
              <input type="date" required className={inp} value={edit.firstDeductionDate}
                onChange={e => setEdit({ ...edit, firstDeductionDate: e.target.value })} /></label>
            <label className="text-gray-500">Reason<br />
              <input className={inp} value={edit.reason} onChange={e => setEdit({ ...edit, reason: e.target.value })} /></label>
            <button className="rounded bg-gray-900 px-3 py-1 text-xs text-white">Save</button>
            <p className="w-full text-[11px] text-gray-400">A new monthly amount applies from the next run; change a draft run&apos;s amount on its attendance page.</p>
          </form>
        )}
        {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      </div>
    </div>
  )
}
