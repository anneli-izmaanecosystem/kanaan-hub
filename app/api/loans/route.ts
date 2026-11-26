import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, staffLoans, workers, entities } from '@/lib/db'
import { eq, desc } from 'drizzle-orm'
import { repaymentsFor, loanSummary, repaymentPlan, refreshWorkerDraftRuns } from '@/lib/loans'

// GET — every loan with its balance, repayments and the plan still to come
export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const rows = await db
    .select({ loan: staffLoans, worker: { id: workers.id, name: workers.name }, entity: { name: entities.name } })
    .from(staffLoans)
    .innerJoin(workers, eq(staffLoans.workerId, workers.id))
    .innerJoin(entities, eq(workers.entityId, entities.id))
    .orderBy(desc(staffLoans.issuedDate), desc(staffLoans.id))

  const reps = await repaymentsFor(rows.map(r => r.loan.id))
  return NextResponse.json(rows.map(({ loan, worker, entity }) => ({
    loan, worker, entity,
    ...loanSummary(loan, reps),
    plan: repaymentPlan(loan, reps),
  })))
}

// POST — issue a loan
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { workerId, issuedDate, amount, instalment, firstDeductionDate, reason } = await req.json()
  const amt = parseFloat(String(amount))
  const ins = parseFloat(String(instalment))
  if (!workerId || !issuedDate || !firstDeductionDate || !(amt > 0) || !(ins > 0))
    return NextResponse.json({ error: 'Worker, dates, amount and monthly instalment are required' }, { status: 400 })
  if (ins > amt)
    return NextResponse.json({ error: 'Monthly instalment cannot be more than the loan amount' }, { status: 400 })
  if (firstDeductionDate < issuedDate)
    return NextResponse.json({ error: 'First deduction cannot be before the loan is issued' }, { status: 400 })

  const [worker] = await db.select().from(workers).where(eq(workers.id, parseInt(workerId)))
  if (!worker) return NextResponse.json({ error: 'Worker not found' }, { status: 404 })

  const [loan] = await db.insert(staffLoans).values({
    workerId: worker.id,
    issuedDate,
    amount: String(amt),
    instalment: String(ins),
    firstDeductionDate,
    reason: reason?.trim() || null,
  }).returning()

  // A draft run already open for this period picks up the first instalment now
  await refreshWorkerDraftRuns(worker.id)

  return NextResponse.json(loan, { status: 201 })
}
