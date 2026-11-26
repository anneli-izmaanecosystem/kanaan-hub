import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, staffLoans, loanRepayments, payrollRuns } from '@/lib/db'
import { eq, and } from 'drizzle-orm'
import { repaymentsFor, loanSummary, refreshEntryLoanDeduction } from '@/lib/loans'

type Params = { params: Promise<{ runId: string; workerId: string }> }

// GET — the worker's loans with what this run deducts for each
export async function GET(_req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { runId, workerId } = await params
  const rid = parseInt(runId)
  const loans = await db.select().from(staffLoans).where(eq(staffLoans.workerId, parseInt(workerId)))
  const reps  = await repaymentsFor(loans.map(l => l.id))

  return NextResponse.json(loans
    .map(loan => {
      const s   = loanSummary(loan, reps)
      const own = s.repayments.find(r => r.runId === rid)
      return {
        loan,
        balance: s.balance,
        status:  s.status,
        thisRun: own ? parseFloat(own.amount) : null,
      }
    })
    // Loans that matter for this run: deducting on it, or still being repaid
    .filter(l => l.thisRun != null || l.status === 'active'))
}

// PUT { loanId, amount } — change this run's instalment (0 skips the month)
export async function PUT(req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { runId, workerId } = await params
  const rid = parseInt(runId)
  const wid = parseInt(workerId)

  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, rid))
  if (!run) return NextResponse.json({ error: 'Run not found' }, { status: 404 })
  if (run.status === 'finalised')
    return NextResponse.json({ error: 'Run is finalised — reopen it to change loan repayments' }, { status: 403 })

  const { loanId, amount } = await req.json()
  const amt = parseFloat(String(amount))
  if (!(amt >= 0)) return NextResponse.json({ error: 'Invalid amount' }, { status: 400 })

  const [loan] = await db.select().from(staffLoans)
    .where(and(eq(staffLoans.id, parseInt(loanId)), eq(staffLoans.workerId, wid)))
  if (!loan) return NextResponse.json({ error: 'Loan not found for this worker' }, { status: 404 })

  const reps = await repaymentsFor([loan.id])
  const own  = reps.find(r => r.runId === rid)
  const { balance } = loanSummary(loan, reps)
  const maxHere = balance + (own ? parseFloat(own.amount) : 0)
  if (amt > maxHere + 0.001)
    return NextResponse.json({ error: `That is more than the balance of R ${maxHere.toFixed(2)}` }, { status: 400 })

  await db.insert(loanRepayments).values({
    loanId: loan.id, runId: rid, date: String(run.periodEnd).slice(0, 10), amount: String(amt),
    note: own ? own.note : 'Changed on the run',
  }).onConflictDoUpdate({
    target: [loanRepayments.loanId, loanRepayments.runId],
    set: { amount: String(amt) },
  })

  await refreshEntryLoanDeduction(rid, wid)
  return NextResponse.json({ ok: true })
}
