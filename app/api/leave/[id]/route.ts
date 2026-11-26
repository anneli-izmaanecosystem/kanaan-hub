import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, leaveLedger, workers } from '@/lib/db'
import { eq } from 'drizzle-orm'
import { isLeaveMethod, ledgerValues } from '@/lib/leave'

type Params = { params: Promise<{ id: string }> }

// Rows written by a finalised payroll run follow that run: reopen it to change them.
async function editableRow(id: string) {
  const [row] = await db.select().from(leaveLedger).where(eq(leaveLedger.id, parseInt(id)))
  if (!row) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  if (row.runId != null)
    return { error: NextResponse.json({ error: `This row comes from payroll run #${row.runId} — reopen the run to change it` }, { status: 409 }) }
  return { row }
}

// PATCH — correct a manual/imported row (e.g. replace an estimate with actual hours)
export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const { row, error } = await editableRow(id)
  if (error) return error

  const [worker] = await db.select().from(workers).where(eq(workers.id, row.workerId))
  const method = isLeaveMethod(worker?.leaveMethod) ? worker.leaveMethod : (row.unit === 'days' ? 'days' : 'hours')

  const body = await req.json()
  const values = ledgerValues({
    hoursWorked: row.hoursWorked, taken: row.taken, status: row.status, note: row.note,
    ...body,
    // A new hours figure recalculates earned unless earned itself was sent
    earned: body.earned !== undefined ? body.earned
      : body.hoursWorked !== undefined && method === 'hours' ? null : row.earned,
  }, method)
  if ('error' in values) return NextResponse.json(values, { status: 400 })

  const [updated] = await db.update(leaveLedger).set({
    ...values,
    ...(body.month  ? { month: String(body.month).slice(0, 7) + '-01' } : {}),
    ...(body.source !== undefined ? { source: body.source?.trim() || null } : {}),
  }).where(eq(leaveLedger.id, row.id)).returning()
  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const { row, error } = await editableRow(id)
  if (error) return error
  await db.delete(leaveLedger).where(eq(leaveLedger.id, row.id))
  return NextResponse.json({ ok: true })
}
