import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, staffLoans, loanRepayments } from '@/lib/db'
import { eq, inArray } from 'drizzle-orm'
import { repaymentsFor, refreshWorkerDraftRuns } from '@/lib/loans'

type Params = { params: Promise<{ id: string }> }

/** Instalments sitting on draft runs come off when a loan is cancelled or deleted. */
async function dropDraftRepayments(loanId: number) {
  const drafts = (await repaymentsFor([loanId])).filter(r => r.runStatus === 'draft')
  if (drafts.length) await db.delete(loanRepayments).where(inArray(loanRepayments.id, drafts.map(r => r.id)))
}

// PATCH — change the plan (instalment, first deduction, reason) or cancel/reactivate
export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const [loan] = await db.select().from(staffLoans).where(eq(staffLoans.id, parseInt(id)))
  if (!loan) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = await req.json()
  const set: Partial<typeof staffLoans.$inferInsert> = {}
  if (body.instalment != null) {
    const ins = parseFloat(String(body.instalment))
    if (!(ins > 0)) return NextResponse.json({ error: 'Instalment must be more than 0' }, { status: 400 })
    set.instalment = String(ins)
  }
  if (body.amount != null) {
    const amt = parseFloat(String(body.amount))
    if (!(amt > 0)) return NextResponse.json({ error: 'Amount must be more than 0' }, { status: 400 })
    set.amount = String(amt)
  }
  if (body.firstDeductionDate) set.firstDeductionDate = body.firstDeductionDate
  if (body.issuedDate)         set.issuedDate = body.issuedDate
  if (body.reason !== undefined) set.reason = body.reason?.trim() || null
  if (body.status === 'cancelled' || body.status === 'active') set.status = body.status

  const [updated] = await db.update(staffLoans).set(set).where(eq(staffLoans.id, loan.id)).returning()
  if (updated.status === 'cancelled') await dropDraftRepayments(loan.id)
  await refreshWorkerDraftRuns(loan.workerId)

  return NextResponse.json(updated)
}

// DELETE — only a loan nothing has been repaid on yet (on a finalised run or directly);
// otherwise cancel it so the repayment history stays.
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const [loan] = await db.select().from(staffLoans).where(eq(staffLoans.id, parseInt(id)))
  if (!loan) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const reps = await repaymentsFor([loan.id])
  if (reps.some(r => r.runStatus !== 'draft'))
    return NextResponse.json({ error: 'This loan has repayments on finalised payslips or paid directly — cancel it instead of deleting' }, { status: 409 })

  await dropDraftRepayments(loan.id)
  await db.delete(staffLoans).where(eq(staffLoans.id, loan.id))
  await refreshWorkerDraftRuns(loan.workerId)
  return NextResponse.json({ ok: true })
}

