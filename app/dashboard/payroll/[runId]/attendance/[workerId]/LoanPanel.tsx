'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { fmt } from '@/lib/utils'
import { Pencil } from 'lucide-react'

type RunLoan = {
  loan: { id: number; amount: string; instalment: string; reason: string | null }
  balance: number
  status: string
  thisRun: number | null
}

/**
 * Staff loans on this run: the instalment each loan deducts, editable while the run is
 * a draft (0 skips this month). Reports the run's total loan deduction upwards so the
 * page's pay summary can include it.
 */
export default function LoanPanel({ runId, workerId, locked, onTotal }: {
  runId: string; workerId: string; locked: boolean; onTotal: (total: number) => void
}) {
  const [loans,   setLoans]   = useState<RunLoan[]>([])
  const [editing, setEditing] = useState<number | null>(null)
  const [value,   setValue]   = useState('')
  const [error,   setError]   = useState('')
  const [saving,  setSaving]  = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/payroll/${runId}/loans/${workerId}`)
    const rows: RunLoan[] = res.ok ? await res.json() : []
    setLoans(rows)
    onTotal(rows.reduce((s, l) => s + (l.thisRun ?? 0), 0))
  }, [runId, workerId, onTotal])

  useEffect(() => { load() }, [load])

  async function save(loanId: number) {
    setSaving(true); setError('')
    const res = await fetch(`/api/payroll/${runId}/loans/${workerId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loanId, amount: value === '' ? 0 : value }),
    })
    if (res.ok) { setEditing(null); await load() }
    else setError((await res.json().catch(() => ({}))).error ?? 'Could not save')
    setSaving(false)
  }

  if (loans.length === 0) return null

  return (
    <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 bg-gray-50">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Staff Loans</p>
        <Link href="/dashboard/payroll/loans" className="text-xs text-blue-600 hover:underline">All loans</Link>
      </div>
      <div className="divide-y divide-gray-50">
        {loans.map(l => (
          <div key={l.loan.id} className="px-4 py-2">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-gray-800">{l.loan.reason ?? 'Loan'} · {fmt(parseFloat(l.loan.amount))}</p>
                <p className="text-xs text-gray-400">
                  Balance {fmt(l.balance)} · plan {fmt(parseFloat(l.loan.instalment))}/month
                </p>
              </div>
              {editing === l.loan.id ? (
                <div className="flex items-center gap-1">
                  <input type="number" step="0.01" min="0" value={value} autoFocus
                    onChange={e => setValue(e.target.value)}
                    className="w-20 rounded border border-gray-200 px-1.5 py-1 text-xs" />
                  <button onClick={() => save(l.loan.id)} disabled={saving}
                    className="rounded bg-gray-900 px-2 py-1 text-xs text-white disabled:opacity-50">Save</button>
                  <button onClick={() => { setEditing(null); setError('') }}
                    className="rounded px-1 py-1 text-xs text-gray-500">✕</button>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <span className="text-sm font-medium text-red-600">
                    {l.thisRun == null ? <span className="text-xs text-gray-400">not due</span> : `-${fmt(l.thisRun)}`}
                  </span>
                  {!locked && (
                    <button title="Change this month's repayment"
                      onClick={() => { setEditing(l.loan.id); setValue(String(l.thisRun ?? l.loan.instalment)); setError('') }}
                      className="rounded p-1 text-gray-300 hover:text-gray-600 hover:bg-gray-50">
                      <Pencil size={12} />
                    </button>
                  )}
                </div>
              )}
            </div>
            {editing === l.loan.id && error && <p className="mt-1 text-xs text-red-600">{error}</p>}
          </div>
        ))}
      </div>
    </div>
  )
}
