// One-off: bring the Excel leave calculator (Kanaan_Annual_Leave_Calculator.xlsx) into
// the app, so balances carry on from the workbook's 30/09/2026 position.
//
//   1. Sets each employee's leave method, leave start date and hours per leave day.
//   2. Inserts the workbook's Monthly Log as leave_ledger history (no run; estimates
//      stay flagged as estimates, notes kept).
//   3. Writes ledger rows for payroll runs already finalised on/after LEAVE_LEDGER_FROM
//      (October 2026 onwards) — the rows finalising would have written had this existed.
//
// Idempotent: settings already in place and history rows already imported are skipped.
// Dry run unless --apply is given. Data: scripts/data/leave-history-2026-09.json,
// extracted from the workbook (Employees + Monthly Log sheets; ID numbers left out).
//
// Run with:  npx tsx --env-file=.env.local scripts/import-leave-history.ts [--apply]

import { readFileSync } from 'node:fs'
import { db, workers, workerAliases, leaveLedger, payrollRuns } from '@/lib/db'
import { and, eq, gte, isNull } from 'drizzle-orm'
import { HOURS_WORKED_PER_LEAVE_HOUR, LEAVE_DAYS_PER_MONTH, LEAVE_LEDGER_FROM, writeLeaveForRun } from '@/lib/leave'

type Data = {
  balanceAsAt: string
  hoursWorkedPerLeaveHour: number
  daysPerMonth: number
  employees: { name: string; method: 'hours' | 'days'; leaveStartDate: string; hoursPerLeaveDay: number }[]
  rows: { name: string; month: string; source: string; hoursWorked: number | null; taken: number; status: string; note: string | null }[]
}

async function main() {
  const apply = process.argv.includes('--apply')
  const file  = process.argv.find(a => a.endsWith('.json')) ?? 'scripts/data/leave-history-2026-09.json'
  const data: Data = JSON.parse(readFileSync(file, 'utf8'))

  if (!process.env.POSTGRES_URL) throw new Error('POSTGRES_URL is not set')
  console.log(`Database: ${new URL(process.env.POSTGRES_URL).hostname}   Mode: ${apply ? 'APPLY' : 'dry run (add --apply to write)'}`)

  if (data.hoursWorkedPerLeaveHour !== HOURS_WORKED_PER_LEAVE_HOUR || data.daysPerMonth !== LEAVE_DAYS_PER_MONTH)
    throw new Error('Workbook accrual settings differ from lib/leave.ts — check before importing')

  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
  const r4   = (n: number) => Math.round(n * 10000) / 10000

  const allWorkers = await db.select().from(workers)
  const aliases    = await db.select().from(workerAliases)

  function findWorker(name: string) {
    const n = norm(name)
    const exact = allWorkers.filter(w => norm(w.name) === n)
    if (exact.length === 1) return exact[0]
    const viaAlias = aliases.filter(a => norm(a.alias) === n).map(a => allWorkers.find(w => w.id === a.workerId)!)
    if (viaAlias.length === 1) return viaAlias[0]
    // First + last name, ignoring middle names ("Judith Nozipho X" ↔ "Judith Nozipho")
    const [first, ...rest] = n.split(' ')
    const last = rest.at(-1)
    const loose = allWorkers.filter(w => {
      const p = norm(w.name).split(' ')
      return p[0] === first && (!last || p.includes(last))
    })
    return loose.length === 1 ? loose[0] : null
  }

  // ── 1. Worker leave settings ────────────────────────────────────────────────
  const matched = new Map<string, typeof allWorkers[number]>()
  let problems = 0
  for (const e of data.employees) {
    const w = findWorker(e.name)
    if (!w) { console.log(`  ✗ No single worker matches "${e.name}"`); problems++; continue }
    if (w.workerType !== 'employee') { console.log(`  ✗ ${w.name} is a ${w.workerType}, not an employee`); problems++; continue }
    matched.set(e.name, w)

    const want = { leaveMethod: e.method, leaveStartDate: e.leaveStartDate, hoursPerLeaveDay: String(e.hoursPerLeaveDay) }
    const same = w.leaveMethod === want.leaveMethod && String(w.leaveStartDate ?? '').slice(0, 10) === want.leaveStartDate
      && parseFloat(w.hoursPerLeaveDay ?? '0') === e.hoursPerLeaveDay
    console.log(`  ${same ? '=' : '→'} ${e.name.padEnd(20)} worker #${w.id} ${w.name.padEnd(20)} ${e.method}, from ${e.leaveStartDate}, ${e.hoursPerLeaveDay} hrs/day`)
    if (!same && apply) await db.update(workers).set(want).where(eq(workers.id, w.id))
  }
  if (problems) { console.log(`\n${problems} employee(s) could not be matched — nothing imported.`); process.exitCode = 1; return }

  // ── 2. Monthly Log history ──────────────────────────────────────────────────
  const existing = await db.select().from(leaveLedger).where(isNull(leaveLedger.runId))
  let added = 0, skipped = 0
  const totals = new Map<string, { earned: number; taken: number; unit: string }>()
  for (const r of data.rows) {
    const w = matched.get(r.name)!
    const e = data.employees.find(x => x.name === r.name)!
    const unit   = e.method === 'days' ? 'days' : 'hrs'
    const earned = e.method === 'days' ? LEAVE_DAYS_PER_MONTH : r4((r.hoursWorked ?? 0) / HOURS_WORKED_PER_LEAVE_HOUR)
    const taken  = r.taken  // the workbook records leave taken in the worker's own unit

    const t = totals.get(r.name) ?? { earned: 0, taken: 0, unit }
    t.earned = r4(t.earned + earned); t.taken = r4(t.taken + taken); totals.set(r.name, t)

    const dup = existing.find(x => x.workerId === w.id && String(x.month).slice(0, 10) === r.month && x.source === r.source)
    if (dup) { skipped++; continue }
    added++
    if (apply) await db.insert(leaveLedger).values({
      workerId: w.id, runId: null, month: r.month, source: r.source,
      hoursWorked: r.hoursWorked == null ? null : String(r.hoursWorked),
      earned: String(earned), taken: String(taken), unit,
      status: r.status === 'estimate' ? 'estimate' : 'actual',
      note: r.note,
    })
  }
  console.log(`\nHistory rows: ${added} to add, ${skipped} already there`)
  console.log(`Balances at ${data.balanceAsAt} (should match the workbook's Leave Balances sheet):`)
  for (const [name, t] of totals) {
    const e = data.employees.find(x => x.name === name)!
    const bal = r4(t.earned - t.taken)
    console.log(`  ${name.padEnd(20)} ${String(bal).padStart(9)} ${t.unit}${t.unit === 'hrs' ? `  = ${r4(bal / e.hoursPerLeaveDay)} days` : ''}`)
  }

  // ── 3. Runs finalised since the workbook ────────────────────────────────────
  const runs = await db.select().from(payrollRuns)
    .where(and(eq(payrollRuns.status, 'finalised'), gte(payrollRuns.periodEnd, LEAVE_LEDGER_FROM)))
  console.log(`\nFinalised runs ending on/after ${LEAVE_LEDGER_FROM}: ${runs.length ? runs.map(r => `#${r.id} (${r.periodStart}–${r.periodEnd})`).join(', ') : 'none'}`)
  if (apply) for (const r of runs) console.log(`  run #${r.id}: ${await writeLeaveForRun(r.id)} ledger row(s) written`)

  console.log(apply ? '\nDone.' : '\nDry run only — nothing was written.')
}

main().then(() => process.exit(process.exitCode ?? 0), err => { console.error(err); process.exit(1) })
