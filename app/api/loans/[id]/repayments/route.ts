import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, staffLoans, loanRepayments } from '@/lib/db'
import { eq, and, isNull } from 'drizzle-orm'
import { repaymentsFor, loanSummary, refreshWorkerDraftRuns } from '@/lib/loans'

type Params = { params: Promise<{ id: string }> }

// POST — money paid back directly (not through a payslip)
export async function POST(req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const [loan] = await db.select().from(staffLoans).where(eq(staffLoans.id, parseInt(id)))
  if (!loan) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const { date, amount, note } = await req.json()
  const amt = parseFloat(String(amount))
  if (!date || !(amt > 0)) return NextResponse.json({ error: 'Date and amount are required' }, { status: 400 })

  const { balance } = loanSummary(loan, await repaymentsFor([loan.id]))
  if (amt > balance + 0.001)
    return NextResponse.json({ error: `That is more than the balance of R ${balance.toFixed(2)}` }, { status: 400 })

  const [row] = await db.insert(loanRepayments).values({
    loanId: loan.id, runId: null, date, amount: String(amt), note: note?.trim() || 'Paid directly',
  }).returning()

  // A smaller balance can shrink the instalment on an open draft run
  await refreshWorkerDraftRuns(loan.workerId)
  return NextResponse.json(row, { status: 201 })
}

// DELETE ?repaymentId= — only direct repayments; payslip lines are changed on the run
export async function DELETE(req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const repaymentId = new URL(req.url).searchParams.get('repaymentId')
  if (!repaymentId) return NextResponse.json({ error: 'Missing repaymentId' }, { status: 400 })

  const [loan] = await db.select().from(staffLoans).where(eq(staffLoans.id, parseInt(id)))
  if (!loan) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const [deleted] = await db.delete(loanRepayments).where(and(
    eq(loanRepayments.id, parseInt(repaymentId)),
    eq(loanRepayments.loanId, loan.id),
    isNull(loanRepayments.runId),
  )).returning()
  if (!deleted) return NextResponse.json({ error: 'Only direct repayments can be removed here' }, { status: 404 })

  await refreshWorkerDraftRuns(loan.workerId)
  return NextResponse.json({ ok: true })
}
