// Annual leave calculator — the Kanaan_Annual_Leave_Calculator workbook, in the app.
//
// Two accrual methods, set per worker (workers.leaveMethod):
//   'hours' — 1 hr leave per 17 hrs actually worked (BCEA s20(2)(c)). All hours worked
//             count at 1×, incl. Saturday, Sunday and public-holiday hours (not the ×2
//             pay multiplier). Balance kept in hours; days = hours ÷ hoursPerLeaveDay.
//   'days'  — 1.25 days per completed month (15 working days per 12-month cycle, s20).
//
// The ledger (leave_ledger) holds one row per worker per payroll month. Finalising a run
// writes that run's rows; reopening it removes them, so re-finalising never double counts.
// Runs ending before LEAVE_LEDGER_FROM are covered by the history imported from the
// workbook (scripts/import-leave-history.ts), so they never write rows of their own.
//
// Leave taken comes from attendance days marked 'annual_leave' (payrollEntries.annual
// LeaveDaysTaken) and is paid at normal pay (BCEA s21) — see calculatePayroll.

import { db, leaveLedger, payrollEntries, payrollRuns, workers } from '@/lib/db'
import { and, eq, lte } from 'drizzle-orm'

export const LEAVE_DAYS_PER_MONTH        = 1.25
export const HOURS_WORKED_PER_LEAVE_HOUR = 17
export const LEAVE_LEDGER_FROM           = '2026-10-01'

export type LeaveMethod = 'hours' | 'days'
export type LeaveUnit   = 'hrs' | 'days'

type WorkerLeave = {
  workerType: string
  leaveMethod: string | null
  leaveStartDate: string | null
  hoursPerLeaveDay: string | null
  stdHoursPerDay?: string | null
}
type EntryLeave = {
  ordinaryHours: string; saturdayHours: string; sundayHours: string; phHours: string
  daysWorked: string; saturdayDays: string; sundayDays: string
  annualLeaveDaysTaken: string
}
type RunLeave = { id: number; periodStart: string; periodEnd: string }

const num = (v: unknown) => parseFloat(String(v ?? '0')) || 0
const r4  = (n: number) => Math.round(n * 10000) / 10000
const ymd = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10)

export const isLeaveMethod = (v: unknown): v is LeaveMethod => v === 'hours' || v === 'days'
export const leaveUnit     = (m: LeaveMethod): LeaveUnit => (m === 'days' ? 'days' : 'hrs')

/** Payroll month a run belongs to: the first of the month its period ends in. */
export const runMonth = (periodEnd: string) => ymd(periodEnd).slice(0, 7) + '-01'

/** Hours a worker's leave day is worth (ladies: 8, confirmed by Anneli). */
export function hoursPerLeaveDay(w: Pick<WorkerLeave, 'hoursPerLeaveDay' | 'stdHoursPerDay'>) {
  return num(w.hoursPerLeaveDay) || num(w.stdHoursPerDay) || 8
}

/** Whether this run accrues leave for the worker at all. */
export function accruesLeave(w: WorkerLeave, run: Pick<RunLeave, 'periodEnd'>) {
  if (w.workerType !== 'employee' || !isLeaveMethod(w.leaveMethod)) return false
  if (ymd(run.periodEnd) < LEAVE_LEDGER_FROM) return false
  if (w.leaveStartDate && ymd(w.leaveStartDate) > ymd(run.periodEnd)) return false
  return true
}

/** Leave earned and taken for one payroll entry — the workbook's Monthly Log row. */
export function leaveForEntry(w: WorkerLeave, e: EntryLeave) {
  const method = w.leaveMethod as LeaveMethod
  const unit   = leaveUnit(method)
  const daysTaken = num(e.annualLeaveDaysTaken)

  if (method === 'days') {
    return { unit, hoursWorked: null as number | null, earned: LEAVE_DAYS_PER_MONTH, taken: daysTaken }
  }

  let hoursWorked = num(e.ordinaryHours) + num(e.saturdayHours) + num(e.sundayHours) + num(e.phHours)
  // Day-paid worker on the hours method: count their days at a standard day
  if (hoursWorked === 0) {
    const days = num(e.daysWorked) + num(e.saturdayDays) + num(e.sundayDays)
    hoursWorked = days * (num(w.stdHoursPerDay) || hoursPerLeaveDay(w))
  }
  return {
    unit,
    hoursWorked: Math.round(hoursWorked * 100) / 100,
    earned: r4(hoursWorked / HOURS_WORKED_PER_LEAVE_HOUR),
    taken:  r4(daysTaken * hoursPerLeaveDay(w)),
  }
}

/** Finalise: write one ledger row per leave-accruing employee in the run. */
export async function writeLeaveForRun(runId: number) {
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId))
  if (!run) return 0
  const rows = await db
    .select({ entry: payrollEntries, worker: workers })
    .from(payrollEntries)
    .innerJoin(workers, eq(payrollEntries.workerId, workers.id))
    .where(eq(payrollEntries.runId, runId))

  let written = 0
  for (const { entry, worker } of rows) {
    if (!accruesLeave(worker, run)) continue
    const l = leaveForEntry(worker, entry)
    await db.insert(leaveLedger).values({
      workerId:    worker.id,
      runId,
      month:       runMonth(run.periodEnd),
      source:      `Run #${runId}`,
      hoursWorked: l.hoursWorked == null ? null : String(l.hoursWorked),
      earned:      String(l.earned),
      taken:       String(l.taken),
      unit:        l.unit,
      status:      'actual',
    }).onConflictDoUpdate({
      target: [leaveLedger.workerId, leaveLedger.runId],
      set: {
        month:       runMonth(run.periodEnd),
        hoursWorked: l.hoursWorked == null ? null : String(l.hoursWorked),
        earned:      String(l.earned),
        taken:       String(l.taken),
        unit:        l.unit,
      },
    })
    written++
  }
  return written
}

/** Reopen: drop the run's ledger rows; finalising again writes them afresh. */
export async function removeLeaveForRun(runId: number) {
  await db.delete(leaveLedger).where(eq(leaveLedger.runId, runId))
}

export type LeaveBalance = {
  method: LeaveMethod | null
  unit: LeaveUnit
  hoursWorked: number
  earned: number
  taken: number
  balance: number
  balanceDays: number
  hoursPerLeaveDay: number
  months: number
  estimates: number
}

/** Sum ledger rows into a balance — the workbook's Leave Balances sheet. */
export function summariseLedger(
  w: Pick<WorkerLeave, 'leaveMethod' | 'hoursPerLeaveDay' | 'stdHoursPerDay'>,
  rows: { earned: string; taken: string; hoursWorked: string | null; status: string }[],
): LeaveBalance {
  const method = isLeaveMethod(w.leaveMethod) ? w.leaveMethod : null
  const unit   = method ? leaveUnit(method) : 'days'
  const earned = r4(rows.reduce((s, r) => s + num(r.earned), 0))
  const taken  = r4(rows.reduce((s, r) => s + num(r.taken),  0))
  const balance = r4(earned - taken)
  const hpd = hoursPerLeaveDay(w)
  return {
    method, unit, earned, taken, balance, hoursPerLeaveDay: hpd,
    hoursWorked: Math.round(rows.reduce((s, r) => s + num(r.hoursWorked), 0) * 100) / 100,
    balanceDays: unit === 'days' ? balance : r4(balance / hpd),
    months:    rows.length,
    estimates: rows.filter(r => r.status === 'estimate').length,
  }
}

/** Balance as at a date (inclusive of that month). */
export async function leaveBalanceFor(workerId: number, asAt?: string) {
  const [worker] = await db.select().from(workers).where(eq(workers.id, workerId))
  if (!worker) return null
  const rows = await db.select().from(leaveLedger).where(and(
    eq(leaveLedger.workerId, workerId),
    asAt ? lte(leaveLedger.month, asAt.slice(0, 7) + '-01') : undefined,
  ))
  return summariseLedger(worker, rows)
}

/**
 * Leave block for a payslip: this period's earned/taken and the balance after it.
 * A finalised run already has its ledger row; a draft run's row is projected so the
 * payslip previews what finalising will record.
 */
export async function leaveForPayslip(workerId: number, run: RunLeave) {
  const [[worker], [entry]] = await Promise.all([
    db.select().from(workers).where(eq(workers.id, workerId)),
    db.select().from(payrollEntries).where(and(eq(payrollEntries.runId, run.id), eq(payrollEntries.workerId, workerId))),
  ])
  if (!worker || !entry || worker.workerType !== 'employee' || !isLeaveMethod(worker.leaveMethod)) return null

  const month = runMonth(run.periodEnd)
  const rows = await db.select().from(leaveLedger)
    .where(and(eq(leaveLedger.workerId, workerId), lte(leaveLedger.month, month)))

  // Rows from other runs in the same or a later month don't belong before this payslip
  const before = rows.filter(r => r.runId !== run.id)
  const own    = rows.find(r => r.runId === run.id)
  const proj   = accruesLeave(worker, run) ? leaveForEntry(worker, entry) : null
  const thisRun = own
    ? { earned: num(own.earned), taken: num(own.taken) }
    : proj ? { earned: proj.earned, taken: proj.taken } : { earned: 0, taken: 0 }

  const prior = summariseLedger(worker, before)
  const balance = r4(prior.balance + thisRun.earned - thisRun.taken)
  return {
    method: prior.method!,
    unit: prior.unit,
    earnedThisPeriod: thisRun.earned,
    takenThisPeriod:  thisRun.taken,
    balance,
    balanceDays: prior.unit === 'days' ? balance : r4(balance / prior.hoursPerLeaveDay),
    hoursPerLeaveDay: prior.hoursPerLeaveDay,
    projected: !own,
  }
}

/** Manual ledger row values from a form (POST and PATCH /api/leave): hours worked, earned, taken, status, note. */
export function ledgerValues(body: Record<string, unknown>, method: 'hours' | 'days') {
  const n = (v: unknown) => (v === '' || v == null ? null : parseFloat(String(v)))
  const hours = n(body.hoursWorked)
  let earned  = n(body.earned)
  const taken = n(body.taken) ?? 0
  if (earned == null) earned = method === 'hours'
    ? (hours != null ? Math.round(hours / HOURS_WORKED_PER_LEAVE_HOUR * 10000) / 10000 : 0)
    : 0
  if ([hours, earned, taken].some(v => v != null && isNaN(v)))
    return { error: 'Hours, earned and taken must be numbers' } as const
  return {
    hoursWorked: hours == null ? null : String(hours),
    earned:      String(earned),
    taken:       String(taken),
    status:      body.status === 'estimate' ? 'estimate' : 'actual',
    note:        typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null,
  }
}
