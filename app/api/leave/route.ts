import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, leaveLedger, workers, entities } from '@/lib/db'
import { eq, and, isNotNull, asc } from 'drizzle-orm'
import { summariseLedger, isLeaveMethod, leaveUnit, ledgerValues, HOURS_WORKED_PER_LEAVE_HOUR, LEAVE_DAYS_PER_MONTH } from '@/lib/leave'

// GET ?asAt=YYYY-MM-DD — balances per employee (the workbook's Leave Balances sheet)
// plus each employee's ledger rows (its Monthly Log)
export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const asAt  = new URL(req.url).searchParams.get('asAt') || new Date().toISOString().slice(0, 10)
  const month = asAt.slice(0, 7) + '-01'

  const staff = await db
    .select({ worker: workers, entity: { name: entities.name } })
    .from(workers)
    .innerJoin(entities, eq(workers.entityId, entities.id))
    .where(and(eq(workers.workerType, 'employee'), isNotNull(workers.leaveMethod)))
    .orderBy(asc(workers.name))

  const rows = await db.select().from(leaveLedger).orderBy(asc(leaveLedger.month), asc(leaveLedger.id))

  return NextResponse.json({
    asAt,
    rules: { hoursWorkedPerLeaveHour: HOURS_WORKED_PER_LEAVE_HOUR, daysPerMonth: LEAVE_DAYS_PER_MONTH },
    staff: staff.map(({ worker, entity }) => {
      const mine = rows.filter(r => r.workerId === worker.id)
      const upTo = mine.filter(r => String(r.month).slice(0, 10) <= month)
      return {
        worker: {
          id: worker.id, name: worker.name, position: worker.position, active: worker.active,
          leaveMethod: worker.leaveMethod, leaveStartDate: worker.leaveStartDate,
          hoursPerLeaveDay: worker.hoursPerLeaveDay,
        },
        entity,
        balance: summariseLedger(worker, upTo),
        rows: mine,
      }
    }),
  })
}

// POST — a manual ledger row: leave taken outside payroll, a correction, or a month
// the import missed. Earned is worked out from hours for the hours method if not given.
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const body = await req.json()
  const [worker] = await db.select().from(workers).where(eq(workers.id, parseInt(body.workerId)))
  if (!worker) return NextResponse.json({ error: 'Worker not found' }, { status: 404 })
  if (!isLeaveMethod(worker.leaveMethod))
    return NextResponse.json({ error: 'Set this worker\'s leave method on the Employees page first' }, { status: 400 })
  if (!body.month) return NextResponse.json({ error: 'Month is required' }, { status: 400 })

  const values = ledgerValues(body, worker.leaveMethod)
  if ('error' in values) return NextResponse.json(values, { status: 400 })

  const [row] = await db.insert(leaveLedger).values({
    workerId: worker.id,
    runId:    null,
    month:    String(body.month).slice(0, 7) + '-01',
    source:   body.source?.trim() || 'Manual',
    unit:     leaveUnit(worker.leaveMethod),
    ...values,
  }).returning()
  return NextResponse.json(row, { status: 201 })
}
