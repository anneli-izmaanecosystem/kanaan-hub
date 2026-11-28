import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, payrollEntries } from '@/lib/db'
import { eq, and } from 'drizzle-orm'
import { recalculatePayrollEntry } from '@/lib/payroll-sync'

type Params = { params: Promise<{ runId: string; workerId: string }> }

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { runId, workerId } = await params
  const [entry] = await db.select().from(payrollEntries)
    .where(and(eq(payrollEntries.runId, parseInt(runId)), eq(payrollEntries.workerId, parseInt(workerId))))
  if (!entry) return NextResponse.json(null)
  return NextResponse.json({ markedReady: entry.markedReady, markedReadyAt: entry.markedReadyAt, dayBonusOff: entry.dayBonusOff })
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { runId, workerId } = await params
  const body = await req.json()
  const rid = parseInt(runId), wid = parseInt(workerId)
  const where = and(eq(payrollEntries.runId, rid), eq(payrollEntries.workerId, wid))

  // Day bonus on/off for this run (quiet months revert to the normal rate) — recalculates pay
  if (typeof body.dayBonusOff === 'boolean') {
    await db.update(payrollEntries).set({ dayBonusOff: body.dayBonusOff }).where(where)
    const recalc = await recalculatePayrollEntry(rid, wid)
    if (!recalc.ok) return NextResponse.json({ error: recalc.error }, { status: recalc.status })
  }
  if (typeof body.markedReady === 'boolean')
    await db.update(payrollEntries)
      .set({ markedReady: body.markedReady, markedReadyAt: body.markedReady ? new Date() : null })
      .where(where)

  const [updated] = await db.select().from(payrollEntries).where(where)
  return NextResponse.json({ markedReady: updated.markedReady, markedReadyAt: updated.markedReadyAt, dayBonusOff: updated.dayBonusOff })
}
