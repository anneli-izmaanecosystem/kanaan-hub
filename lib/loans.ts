// Staff loans with a repayment plan.
//
// A loan has an amount and a monthly instalment. Each payroll run ending on or after the
// loan's firstDeductionDate gets a loan_repayments row for it (amount = the instalment,
// or what is left if that is less) — the "Loan repayment" line on the payslip. That row
// counts against the loan balance straight away; it can be changed on the worker's
// attendance page while the run is a draft (0 = skip this month, more = pay extra).
// Repayments without a run are money paid back directly.
//
// Balance = amount − Σ repayments. A loan is settled when its balance reaches 0.

import { db, staffLoans, loanRepayments, payrollRuns, payrollEntries } from '@/lib/db'
import { and, eq, inArray, lte } from 'drizzle-orm'

const num = (v: unknown) => parseFloat(String(v ?? '0')) || 0
const r2  = (n: number) => Math.round(n * 100) / 100
const ymd = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10)

export type Loan = typeof staffLoans.$inferSelect
export type Repayment = typeof loanRepayments.$inferSelect & {
  runStatus: string | null
  runPeriodEnd: string | null
}

/** Repayments for a set of loans, each with its run's status (null = paid directly). */
export async function repaymentsFor(loanIds: number[]): Promise<Repayment[]> {
  if (loanIds.length === 0) return []
  const rows = await db
    .select({ r: loanRepayments, runStatus: payrollRuns.status, runPeriodEnd: payrollRuns.periodEnd })
    .from(loanRepayments)
    .leftJoin(payrollRuns, eq(loanRepayments.runId, payrollRuns.id))
    .where(inArray(loanRepayments.loanId, loanIds))
  return rows
    .map(({ r, runStatus, runPeriodEnd }) => ({ ...r, runStatus: runStatus ?? null, runPeriodEnd: runPeriodEnd ?? null }))
    .sort((a, b) => ymd(a.date).localeCompare(ymd(b.date)) || a.id - b.id)
}

/** Loan figures: repaid so far, balance, and how much of that sits on draft runs. */
export function loanSummary(loan: Loan, reps: Repayment[]) {
  const mine    = reps.filter(r => r.loanId === loan.id)
  const repaid  = r2(mine.reduce((s, r) => s + num(r.amount), 0))
  const pending = r2(mine.filter(r => r.runStatus === 'draft').reduce((s, r) => s + num(r.amount), 0))
  const balance = r2(num(loan.amount) - repaid)
  const status  = loan.status === 'cancelled' ? 'cancelled' : balance <= 0 ? 'settled' : 'active'
  return { repaid, pending, balance, status, repayments: mine }
}

/**
 * Repayment plan: the instalments still to come, one per month from the later of the
 * first deduction month and the month after the last repayment.
 */
export function repaymentPlan(loan: Loan, reps: Repayment[]) {
  const { balance, repayments } = loanSummary(loan, reps)
  const instalment = num(loan.instalment)
  if (balance <= 0 || instalment <= 0 || loan.status === 'cancelled') return []

  const last  = repayments.filter(r => r.runId).at(-1)
  const first = ymd(loan.firstDeductionDate).slice(0, 7)
  let month   = last ? nextMonth(ymd(last.date).slice(0, 7)) : first
  if (month < first) month = first

  const plan: { month: string; amount: number; balanceAfter: number }[] = []
  let left = balance
  while (left > 0 && plan.length < 120) {
    const amt = r2(Math.min(instalment, left))
    left = r2(left - amt)
    plan.push({ month, amount: amt, balanceAfter: left })
    month = nextMonth(month)
  }
  return plan
}

function nextMonth(ym: string) {
  const [y, m] = ym.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

/** Active loans of a worker that a run ending on periodEnd should deduct for. */
async function dueLoans(workerId: number, periodEnd: string) {
  return db.select().from(staffLoans).where(and(
    eq(staffLoans.workerId, workerId),
    eq(staffLoans.status, 'active'),
    lte(staffLoans.firstDeductionDate, ymd(periodEnd)),
  ))
}

/**
 * Make sure every loan due on this run has its repayment row, then return the run's
 * total loan deduction for the worker. Existing rows are left as they are, so an amount
 * changed by hand (or set to 0 to skip a month) is kept.
 */
export async function syncLoanDeductions(runId: number, workerId: number): Promise<number> {
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId))
  if (!run) return 0

  const loans = await dueLoans(workerId, run.periodEnd)
  const reps  = await repaymentsFor(loans.map(l => l.id))

  for (const loan of loans) {
    if (reps.some(r => r.loanId === loan.id && r.runId === runId)) continue
    const { balance } = loanSummary(loan, reps)
    if (balance <= 0) continue
    await db.insert(loanRepayments).values({
      loanId: loan.id,
      runId,
      date:   ymd(run.periodEnd),
      amount: String(r2(Math.min(num(loan.instalment), balance))),
    }).onConflictDoNothing()
  }

  return runLoanTotal(runId, workerId)
}

/** Σ this run's repayment rows across all of the worker's loans. */
export async function runLoanTotal(runId: number, workerId: number) {
  const rows = await db
    .select({ amount: loanRepayments.amount })
    .from(loanRepayments)
    .innerJoin(staffLoans, eq(loanRepayments.loanId, staffLoans.id))
    .where(and(eq(loanRepayments.runId, runId), eq(staffLoans.workerId, workerId)))
  return r2(rows.reduce((s, r) => s + num(r.amount), 0))
}

/** Loan lines for a payslip: this run's deduction and the balance after it. */
export async function loanLinesForPayslip(runId: number, workerId: number) {
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId))
  if (!run) return []
  const loans = await db.select().from(staffLoans).where(eq(staffLoans.workerId, workerId))
  const reps  = await repaymentsFor(loans.map(l => l.id))
  const end   = ymd(run.periodEnd)

  return loans.flatMap(loan => {
    const mine = reps.filter(r => r.loanId === loan.id)
    const own  = mine.find(r => r.runId === runId)
    if (!own) return []
    // Everything repaid up to and including this payslip, in date order
    const upTo = mine.filter(r => r.runId === runId || ymd(r.runPeriodEnd ?? r.date) <= end)
    const repaid = r2(upTo.reduce((s, r) => s + num(r.amount), 0))
    return [{
      loanId: loan.id,
      reason: loan.reason,
      amount: num(own.amount),
      loanAmount: num(loan.amount),
      balanceAfter: r2(Math.max(0, num(loan.amount) - repaid)),
    }]
  })
}

/** Workers in a run with a loan instalment due that isn't on the run yet. */
export async function missingLoanInstalments(runId: number) {
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId))
  if (!run) return []
  const entries = await db.select({ workerId: payrollEntries.workerId, loanDeduction: payrollEntries.loanDeduction })
    .from(payrollEntries).where(eq(payrollEntries.runId, runId))

  const missing: number[] = []
  for (const e of entries) {
    // The entry's stored deduction must match its repayment rows
    const stale = r2(num(e.loanDeduction)) !== await runLoanTotal(runId, e.workerId)
    const loans = await dueLoans(e.workerId, run.periodEnd)
    const reps  = await repaymentsFor(loans.map(l => l.id))
    const notOnRun = loans.some(l =>
      !reps.some(r => r.loanId === l.id && r.runId === runId) && loanSummary(l, reps).balance > 0)
    if (notOnRun || stale) missing.push(e.workerId)
  }
  return missing
}

/** A worker taken off a run: their instalments for it go back onto the loan balance. */
export async function removeRunRepayments(runId: number, workerId: number) {
  const loans = await db.select({ id: staffLoans.id }).from(staffLoans).where(eq(staffLoans.workerId, workerId))
  if (loans.length === 0) return
  await db.delete(loanRepayments).where(and(
    eq(loanRepayments.runId, runId),
    inArray(loanRepayments.loanId, loans.map(l => l.id)),
  ))
}

/**
 * Bring a draft entry's loan deduction in line with its repayment rows (adding any that
 * are due) and move net pay by the difference. Leaves the rest of the entry untouched,
 * so it is safe to call after any loan change. Finalised runs are never touched.
 */
export async function refreshEntryLoanDeduction(runId: number, workerId: number) {
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId))
  if (!run || run.status !== 'draft') return
  const [entry] = await db.select().from(payrollEntries)
    .where(and(eq(payrollEntries.runId, runId), eq(payrollEntries.workerId, workerId)))
  if (!entry) return

  const total = await syncLoanDeductions(runId, workerId)
  const old   = num(entry.loanDeduction)
  if (r2(old) === total) return
  await db.update(payrollEntries).set({
    loanDeduction: String(total),
    netPay:        String(r2(num(entry.netPay) + old - total)),
  }).where(eq(payrollEntries.id, entry.id))
}

/** Every draft run the worker is on — used after a loan is issued or changed. */
export async function refreshWorkerDraftRuns(workerId: number) {
  const rows = await db.select({ runId: payrollEntries.runId })
    .from(payrollEntries)
    .innerJoin(payrollRuns, eq(payrollEntries.runId, payrollRuns.id))
    .where(and(eq(payrollEntries.workerId, workerId), eq(payrollRuns.status, 'draft')))
  for (const { runId } of rows) await refreshEntryLoanDeduction(runId, workerId)
}
