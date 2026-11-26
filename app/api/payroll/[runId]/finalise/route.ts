import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, payrollRuns, payrollEntries, leaveBalances, workers } from '@/lib/db'
import { eq, and } from 'drizzle-orm'
import { writeLeaveForRun } from '@/lib/leave'
import { missingLoanInstalments } from '@/lib/loans'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { runId } = await params
  const id = parseInt(runId)
  const force = new URL(req.url).searchParams.get('force') === 'true'

  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, id))
  if (!run)                      return NextResponse.json({ error: 'Not found' },        { status: 404 })
  if (run.status === 'finalised') return NextResponse.json({ error: 'Already finalised' }, { status: 400 })

  const entries = await db
    .select({ entry: payrollEntries, worker: workers })
    .from(payrollEntries)
    .innerJoin(workers, eq(payrollEntries.workerId, workers.id))
    .where(eq(payrollEntries.runId, id))

  // Fix 2: warn if any entry has zero/null grossPay (unless ?force=true)
  if (!force) {
    const zeroPay = entries.filter(({ entry }) => {
      const g = parseFloat(entry.grossPay ?? '0')
      return isNaN(g) || g === 0
    })
    if (zeroPay.length > 0) {
      const names = zeroPay.map(({ worker }) => worker.name).join(', ')
      return NextResponse.json(
        { error: `The following workers have R 0 gross pay — check attendance first: ${names}` },
        { status: 422 },
      )
    }

    const negativePay = entries.filter(({ entry }) => parseFloat(entry.netPay ?? '0') < 0)
    if (negativePay.length > 0) {
      const names = negativePay.map(({ worker }) => worker.name).join(', ')
      return NextResponse.json(
        { error: `The following workers have negative net pay — deductions exceed earnings, check advances/deductions first: ${names}` },
        { status: 422 },
      )
    }
  }

  // Loan instalments are added when a worker's pay is recalculated. A worker whose pay
  // hasn't been recalculated since a loan was issued (or changed) would be paid without
  // the deduction — not overridable with force, since the numbers would be wrong.
  const loanGaps = await missingLoanInstalments(id)
  if (loanGaps.length > 0) {
    const names = entries.filter(({ worker }) => loanGaps.includes(worker.id)).map(({ worker }) => worker.name).join(', ')
    return NextResponse.json(
      { error: `Loan repayments are not on this run yet for: ${names}. Click "Recalculate All", check the payslips, then finalise.`, code: 'loans' },
      { status: 409 },
    )
  }

  const year = new Date(run.periodEnd).getFullYear()

  // Update leave balances for employees only
  for (const { entry, worker } of entries) {
    if (worker.workerType !== 'employee') continue

    const annualTaken = parseFloat(entry.annualLeaveDaysTaken ?? '0')
    const sickTaken   = parseFloat(entry.sickLeaveDaysTaken   ?? '0')
    if (annualTaken === 0 && sickTaken === 0) continue

    const [existing] = await db
      .select()
      .from(leaveBalances)
      .where(and(eq(leaveBalances.workerId, entry.workerId), eq(leaveBalances.year, year)))

    if (existing) {
      await db.update(leaveBalances).set({
        annualDaysTaken: String(parseFloat(existing.annualDaysTaken) + annualTaken),
        sickDaysTaken:   String(parseFloat(existing.sickDaysTaken)   + sickTaken),
      }).where(eq(leaveBalances.id, existing.id))
    } else {
      await db.insert(leaveBalances).values({
        workerId: entry.workerId,
        year,
        annualDaysTaken: String(annualTaken),
        sickDaysTaken:   String(sickTaken),
      })
    }
  }

  // Annual leave ledger: this run's earned/taken per employee (lib/leave.ts)
  await writeLeaveForRun(id)

  const [updated] = await db
    .update(payrollRuns)
    .set({ status: 'finalised' })
    .where(eq(payrollRuns.id, id))
    .returning()

  return NextResponse.json(updated)
}
