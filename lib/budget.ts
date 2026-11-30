import { and, asc, eq, sql } from 'drizzle-orm'
import {
  db, budgetPlans, budgetLines, budgetCapexItems, budgetActuals, budgetMappings, cashInputs,
  payrollEntries, payrollRuns, workers, entities, fuelFills, fuelPurchases, bookings, bookingRooms, rooms,
  type MonthAmounts,
} from '@/lib/db'

// Shared by the dashboard routes and the /api/mcp tools, so the page and the monthly
// budget agent read and write the tracker through exactly the same rules.

export const DEFAULT_PLAN = 'kanaan'
/** The cash-flow line that totals the capex schedule; derived, never entered directly. */
export const CAPEX_TOTAL_LINE = 'capex'
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export class BudgetError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

const num = (v: string | number | null | undefined) => (v == null ? null : Number(v))
const round2 = (n: number) => Math.round(n * 100) / 100

export function assertMonth(month: unknown): string {
  if (typeof month !== 'string' || !MONTH_RE.test(month))
    throw new BudgetError(`month must be 'YYYY-MM', got ${JSON.stringify(month)}`)
  return month
}

/** First and last day of a 'YYYY-MM' month, as ISO dates. */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, '0')}` }
}

export async function getPlanRow(key = DEFAULT_PLAN) {
  const [plan] = await db.select().from(budgetPlans).where(eq(budgetPlans.key, key))
  if (!plan) throw new BudgetError(`No budget plan '${key}'. Import one first (scripts/import-budget-tracker.ts).`, 404)
  return plan
}

/** The plan with its lines and capex items, in display order. */
export async function getPlan(key = DEFAULT_PLAN) {
  const plan = await getPlanRow(key)
  const [lines, capexItems] = await Promise.all([
    db.select().from(budgetLines).where(eq(budgetLines.planId, plan.id)).orderBy(asc(budgetLines.sort), asc(budgetLines.id)),
    db.select().from(budgetCapexItems).where(eq(budgetCapexItems.planId, plan.id)).orderBy(asc(budgetCapexItems.sort), asc(budgetCapexItems.id)),
  ])
  return {
    plan: { ...plan, fx: num(plan.fx) },
    lines: lines.map(l => ({ key: l.key, label: l.label, section: l.section, budget: l.budget })),
    capexItems: capexItems.map(c => ({ key: c.key, label: c.label, category: c.category, budget: c.budget })),
  }
}

function shapeActual(a: typeof budgetActuals.$inferSelect) {
  return {
    month: a.month, values: a.values, capex: a.capex, bankEnd: num(a.bankEnd),
    note: a.note, status: a.status, source: a.source, updatedBy: a.updatedBy, updatedAt: a.updatedAt,
    report: a.report, reportAt: a.reportAt,
  }
}

/** Stores the budget agent's report for a month (Markdown), shown on the Budget page. */
export async function saveReport(month: string, report: string, key = DEFAULT_PLAN) {
  assertMonth(month)
  if (typeof report !== 'string' || !report.trim()) throw new BudgetError('report must be non-empty Markdown text')
  if (report.length > 100_000) throw new BudgetError('report is too long (max 100 000 characters)')
  const plan = await getPlanRow(key)
  const now = new Date()
  const [row] = await db.insert(budgetActuals)
    .values({ planId: plan.id, month, report, reportAt: now, source: 'agent', updatedBy: 'budget-agent (mcp)', updatedAt: now, status: 'provisional' })
    .onConflictDoUpdate({ target: [budgetActuals.planId, budgetActuals.month], set: { report, reportAt: now } })
    .returning({ month: budgetActuals.month, reportAt: budgetActuals.reportAt })
  return { month: row.month, savedAt: row.reportAt, characters: report.length }
}

export async function getActuals(key = DEFAULT_PLAN, month?: string) {
  const plan = await getPlanRow(key)
  const where = month
    ? and(eq(budgetActuals.planId, plan.id), eq(budgetActuals.month, assertMonth(month)))
    : eq(budgetActuals.planId, plan.id)
  const rows = await db.select().from(budgetActuals).where(where).orderBy(asc(budgetActuals.month))
  return rows.map(shapeActual)
}

export type ActualsInput = {
  month: string
  values?: Record<string, number | null>
  capex?: Record<string, number | null>
  bankEnd?: number | null
  note?: string | null
  status?: 'final' | 'provisional'
  /** true: replace the month's values/capex wholesale. false: merge key by key (null removes a key). */
  replace?: boolean
  source: 'manual' | 'agent' | 'import'
  updatedBy: string
}

function cleanAmounts(input: Record<string, number | null> | undefined, allowed: Set<string>, what: string) {
  const out: Record<string, number | null> = {}
  for (const [k, v] of Object.entries(input ?? {})) {
    if (!allowed.has(k)) throw new BudgetError(`Unknown ${what} '${k}'. Valid: ${[...allowed].join(', ')}`)
    if (v === null) { out[k] = null; continue }
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new BudgetError(`${what} '${k}' must be a number or null`)
    out[k] = round2(v)
  }
  return out
}

function applyAmounts(base: MonthAmounts, patch: Record<string, number | null>, replace: boolean): MonthAmounts {
  const next: MonthAmounts = replace ? {} : { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete next[k]
    else next[k] = v
  }
  return next
}

/**
 * Writes one month of actuals. Line and capex keys must exist on the plan, so a typo
 * can't create a figure the tracker never shows. Returns the stored month and what changed.
 */
export async function upsertActuals(input: ActualsInput, key = DEFAULT_PLAN) {
  const month = assertMonth(input.month)
  const { plan, lines, capexItems } = await getPlan(key)
  const values = cleanAmounts(input.values, new Set(lines.map(l => l.key)), 'line')
  const capex = cleanAmounts(input.capex, new Set(capexItems.map(c => c.key)), 'capex item')
  if (input.bankEnd != null && !Number.isFinite(input.bankEnd)) throw new BudgetError('bankEnd must be a number or null')
  if (input.status && input.status !== 'final' && input.status !== 'provisional')
    throw new BudgetError("status must be 'final' or 'provisional'")

  const [existing] = await db.select().from(budgetActuals)
    .where(and(eq(budgetActuals.planId, plan.id), eq(budgetActuals.month, month)))
  if (CAPEX_TOTAL_LINE in values)
    throw new BudgetError(`'${CAPEX_TOTAL_LINE}' is the total of the capex items and is calculated from them; record capex per item instead`)
  const replace = !!input.replace
  const nextValues = applyAmounts(existing?.values ?? {}, values, replace)
  const nextCapex = applyAmounts(existing?.capex ?? {}, capex, replace)
  // Keep the capex line equal to its items, so the cash flow and the capex schedule
  // can never disagree.
  if (lines.some(l => l.key === CAPEX_TOTAL_LINE)) {
    if (Object.keys(nextCapex).length) nextValues[CAPEX_TOTAL_LINE] = round2(Object.values(nextCapex).reduce((s, v) => s + v, 0))
    else delete nextValues[CAPEX_TOTAL_LINE]
  }
  const bankEnd = input.bankEnd === undefined ? (existing?.bankEnd ?? null) : (input.bankEnd === null ? null : String(round2(input.bankEnd)))
  const note = input.note === undefined ? (existing?.note ?? null) : input.note
  const status = input.status ?? existing?.status ?? 'final'

  const row = {
    planId: plan.id, month, values: nextValues, capex: nextCapex, bankEnd, note, status,
    source: input.source, updatedBy: input.updatedBy, updatedAt: new Date(),
  }
  const [saved] = await db.insert(budgetActuals).values(row)
    .onConflictDoUpdate({ target: [budgetActuals.planId, budgetActuals.month], set: row })
    .returning()

  const changed: string[] = []
  const diff = (label: string, a: MonthAmounts, b: MonthAmounts) => {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (a[k] !== b[k]) changed.push(`${label}.${k}: ${a[k] ?? '–'} → ${b[k] ?? '–'}`)
  }
  diff('values', existing?.values ?? {}, nextValues)
  diff('capex', existing?.capex ?? {}, nextCapex)
  if ((num(existing?.bankEnd) ?? null) !== num(bankEnd)) changed.push(`bankEnd: ${num(existing?.bankEnd) ?? '–'} → ${num(bankEnd) ?? '–'}`)
  return { actual: shapeActual(saved), created: !existing, changed }
}

export async function listMappings(key = DEFAULT_PLAN) {
  const plan = await getPlanRow(key)
  const rows = await db.select().from(budgetMappings)
    .where(and(eq(budgetMappings.planId, plan.id), eq(budgetMappings.active, true)))
    .orderBy(asc(budgetMappings.sourceSystem), asc(budgetMappings.sourceName))
  return rows.map(r => ({
    sourceSystem: r.sourceSystem, sourceRef: r.sourceRef, sourceName: r.sourceName,
    targetKind: r.targetKind, targetKey: r.targetKey, rule: r.rule,
  }))
}

/**
 * Gross pay per worker for runs ending in the month, with the budget line each worker
 * maps to (hub_worker mappings). Draft runs are included and flagged - a month is often
 * reported before every run is finalised.
 */
export async function payrollByWorker(month: string, key = DEFAULT_PLAN) {
  assertMonth(month)
  const plan = await getPlanRow(key)
  const rows = await db.select({
    worker: workers.name, workerType: workers.workerType, position: workers.position,
    entity: entities.name, runStatus: payrollRuns.status,
    gross: payrollEntries.grossPay, net: payrollEntries.netPay,
    uifEmployer: payrollEntries.uifEmployer, uifEmployee: payrollEntries.uifEmployee,
  })
    .from(payrollEntries)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollEntries.runId))
    .innerJoin(workers, eq(workers.id, payrollEntries.workerId))
    .innerJoin(entities, eq(entities.id, payrollRuns.entityId))
    .where(sql`to_char(${payrollRuns.periodEnd}, 'YYYY-MM') = ${month}`)
    .orderBy(asc(entities.name), asc(workers.name))

  const maps = await db.select().from(budgetMappings).where(and(
    eq(budgetMappings.planId, plan.id), eq(budgetMappings.sourceSystem, 'hub_worker'), eq(budgetMappings.active, true)))
  const lineFor = new Map(maps.map(m => [m.sourceRef.toLowerCase(), m.targetKey]))

  const people = rows.map(r => ({
    ...r, gross: Number(r.gross), net: Number(r.net),
    uifEmployer: Number(r.uifEmployer), uifEmployee: Number(r.uifEmployee),
    budgetLine: lineFor.get(r.worker.toLowerCase()) ?? null,
  }))
  const byLine: Record<string, number> = {}
  for (const p of people) {
    const k = p.budgetLine ?? 'UNMAPPED'
    byLine[k] = round2((byLine[k] ?? 0) + p.gross)
  }
  return {
    month, people, grossByLine: byLine,
    uifEmployerTotal: round2(people.reduce((s, p) => s + p.uifEmployer, 0)),
    draftRuns: [...new Set(people.filter(p => p.runStatus === 'draft').map(p => p.entity))],
    unmapped: people.filter(p => !p.budgetLine && p.gross > 0).map(p => p.worker),
  }
}

/** Bowser usage (fills x the rate snapshotted at capture) by vehicle, plus bulk deliveries. */
export async function fuelUsage(month: string) {
  const { start, end } = monthRange(assertMonth(month))
  const fills = await db.select({
    vehicle: fuelFills.vehicle,
    fills: sql<number>`count(*)::int`,
    litres: sql<string>`sum(${fuelFills.litres})`,
    cost: sql<string>`round(sum(${fuelFills.litres} * ${fuelFills.ratePerLitre}), 2)`,
    drafts: sql<number>`count(*) filter (where ${fuelFills.status} = 'draft')::int`,
  }).from(fuelFills)
    .where(sql`${fuelFills.fillDate} between ${start} and ${end}`)
    .groupBy(fuelFills.vehicle).orderBy(asc(fuelFills.vehicle))
  const purchases = await db.select().from(fuelPurchases)
    .where(sql`${fuelPurchases.purchaseDate} between ${start} and ${end}`)
    .orderBy(asc(fuelPurchases.purchaseDate))
  return {
    month,
    usageByVehicle: fills.map(f => ({ ...f, litres: Number(f.litres), cost: Number(f.cost) })),
    deliveries: purchases.map(p => ({
      date: p.purchaseDate, supplier: p.supplier, invoiceNo: p.invoiceNo, litres: Number(p.litres),
      pricePerLitre: Number(p.pricePerLitre), totalExclVat: Number(p.totalExclVat), totalInclVat: Number(p.totalInclVat),
    })),
  }
}

export async function listCashInputs(month?: string, key = DEFAULT_PLAN) {
  const plan = await getPlanRow(key)
  const conds = [eq(cashInputs.planId, plan.id)]
  if (month) {
    const { start, end } = monthRange(assertMonth(month))
    conds.push(sql`${cashInputs.entryDate} between ${start} and ${end}`)
  }
  const rows = await db.select().from(cashInputs).where(and(...conds)).orderBy(asc(cashInputs.entryDate), asc(cashInputs.id))
  return rows.map(r => ({ ...r, amount: Number(r.amount) }))
}

/** Cash inputs summed per month and target, signed: money in positive, money out positive on its out line. */
export function totalCashInputs(rows: Awaited<ReturnType<typeof listCashInputs>>) {
  const out: Record<string, { values: MonthAmounts; capex: MonthAmounts }> = {}
  for (const r of rows) {
    const m = String(r.entryDate).slice(0, 7)
    const bucket = (out[m] ??= { values: {}, capex: {} })
    const target = r.targetKind === 'capex' ? bucket.capex : bucket.values
    target[r.targetKey] = round2((target[r.targetKey] ?? 0) + r.amount)
  }
  return out
}

export type CashInputInput = {
  entryDate: string; description: string; direction: 'in' | 'out'; amount: number
  targetKind: 'line' | 'capex'; targetKey: string; paidBy?: string; notes?: string | null
}

export async function addCashInput(input: CashInputInput, createdBy: string, key = DEFAULT_PLAN) {
  const { plan, lines, capexItems } = await getPlan(key)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.entryDate ?? '')) throw new BudgetError('entryDate must be YYYY-MM-DD')
  if (!input.description?.trim()) throw new BudgetError('A description is required')
  if (input.direction !== 'in' && input.direction !== 'out') throw new BudgetError("direction must be 'in' or 'out'")
  if (!(typeof input.amount === 'number' && input.amount > 0)) throw new BudgetError('amount must be more than 0')
  if (input.targetKind === 'line') {
    if (input.targetKey === CAPEX_TOTAL_LINE) throw new BudgetError('Tag capex to its capex item, not the capex total line')
    const line = lines.find(l => l.key === input.targetKey)
    if (!line) throw new BudgetError(`Unknown budget line '${input.targetKey}'`)
    if ((line.section === 'in') !== (input.direction === 'in'))
      throw new BudgetError(`'${line.label}' is a cash-${line.section === 'in' ? 'in' : 'out'} line; this entry is money ${input.direction}`)
  } else if (input.targetKind === 'capex') {
    if (!capexItems.some(c => c.key === input.targetKey)) throw new BudgetError(`Unknown capex item '${input.targetKey}'`)
    if (input.direction !== 'out') throw new BudgetError('Capex is always money out')
  } else throw new BudgetError("targetKind must be 'line' or 'capex'")

  const [row] = await db.insert(cashInputs).values({
    planId: plan.id, entryDate: input.entryDate, description: input.description.trim(),
    direction: input.direction, amount: String(round2(input.amount)),
    targetKind: input.targetKind, targetKey: input.targetKey,
    paidBy: input.paidBy?.trim() || 'cash', notes: input.notes?.trim() || null, createdBy,
  }).returning()
  return { ...row, amount: Number(row.amount) }
}

export async function deleteCashInput(id: number, key = DEFAULT_PLAN) {
  const plan = await getPlanRow(key)
  const [row] = await db.delete(cashInputs).where(and(eq(cashInputs.id, id), eq(cashInputs.planId, plan.id))).returning()
  if (!row) throw new BudgetError('Cash input not found', 404)
  return row
}

const VAT_RATE = 0.15

/**
 * Lodge income from the CRM (Hub bookings): non-cancelled stays checking in during the
 * month, valued excl VAT (booking values are usually VAT-inclusive). Unpaid quotes are
 * counted but shown separately, since a quote that was never paid may not have happened.
 * Also gives occupied room-nights (rooms x nights) and guest-nights (guests x nights); the
 * Wealth Plan's capacity and occupancy targets are in guest-nights.
 */
export async function lodgeIncome(month: string) {
  const { start, end } = monthRange(assertMonth(month))
  const rows = await db.select({
    id: bookings.id, guest: bookings.guestName, checkIn: bookings.checkIn, checkOut: bookings.checkOut,
    nights: bookings.nights, adults: bookings.adults, children: bookings.children,
    total: bookings.totalAmount, vatIncluded: bookings.vatIncluded,
    commission: bookings.commissionAmount, status: bookings.status, source: bookings.source,
    rooms: sql<string>`coalesce((select string_agg(r.name, ', ' order by r.name) from ${bookingRooms} br join ${rooms} r on r.id = br.room_id where br.booking_id = "bookings"."id"), '')`,
    roomCount: sql<number>`greatest((select count(*) from ${bookingRooms} br where br.booking_id = "bookings"."id"), 1)::int`,
  }).from(bookings)
    .where(sql`${bookings.checkIn} between ${start} and ${end} and ${bookings.status} <> 'cancelled'`)
    .orderBy(asc(bookings.checkIn), asc(bookings.id))

  const stays = rows.map(r => {
    const total = Number(r.total)
    const exVat = round2(r.vatIncluded ? total / (1 + VAT_RATE) : total)
    return { ...r, total, exVat, commission: r.commission == null ? null : Number(r.commission), roomNights: r.nights * r.roomCount, guestNights: r.nights * (r.adults + r.children) }
  })
  const sumEx = (xs: typeof stays) => round2(xs.reduce((s, x) => s + x.exVat, 0))
  const unpaid = stays.filter(s => s.status === 'unpaid_quoted')
  return {
    month, basis: 'stays checking in during the month, excl VAT, cancelled excluded',
    lodgeIncomeExVat: sumEx(stays),
    unpaidQuotesExVat: sumEx(unpaid), unpaidQuotes: unpaid.length,
    otaCommissionInclVat: round2(stays.reduce((s, x) => s + (x.commission ?? 0), 0)),
    bookings: stays.length,
    roomNights: stays.reduce((s, x) => s + x.roomNights, 0),
    guestNights: stays.reduce((s, x) => s + x.guestNights, 0),
    stays,
  }
}
