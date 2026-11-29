// One-off: move the cash-flow budget out of the claude.ai "Kanaan Budget Tracker"
// artifact into the Hub, and seed the mapping rules approved for the first load
// (Jul–Nov 2026, agreed with Anneli on 2026-11-29).
//
//   npx tsx scripts/import-budget-tracker.ts --dir=<export folder>           (dry run)
//   npx tsx scripts/import-budget-tracker.ts --dir=<export folder> --apply
//
// The export folder is the artifact database saved as JSON: <dir>/plan/kanaan.json and
// <dir>/actuals/YYYY-MM.json. It is not committed (it holds the farm's figures).
// Idempotent: the plan, its lines and capex items are upserted by key, actuals by month,
// mappings by source. Existing actuals are overwritten with the artifact's copy.

import { config } from 'dotenv'
config({ path: '.env.local' })
import { readFileSync, readdirSync, existsSync } from 'fs'
import path from 'path'
import { sql } from 'drizzle-orm'
import { db, budgetPlans, budgetLines, budgetCapexItems, budgetActuals, budgetMappings } from '../lib/db'

type Amounts = Record<string, number>
type ArtifactPlan = {
  title: string; source?: string; months: string[]; cashMonths?: string[]; opening?: Amounts; openingNote?: string
  fx?: number; capexAllocation?: Amounts; wealthPlan?: Record<string, unknown>
  lines: { id: string; label: string; section: 'in' | 'pay' | 'fix' | 'cap'; budget: Amounts }[]
  capexItems: { id: string; label: string; category?: string; budget: Amounts }[]
}
type ArtifactActual = { values?: Amounts; capex?: Amounts; bankEnd?: number; note?: string }

const apply = process.argv.includes('--apply')
const dirArg = process.argv.find(a => a.startsWith('--dir='))?.slice(6)
if (!dirArg) { console.error('Pass --dir=<artifact export folder>'); process.exit(1) }
const dir = path.resolve(dirArg)
const planFile = path.join(dir, 'plan', 'kanaan.json')
if (!existsSync(planFile)) { console.error(`Not found: ${planFile}`); process.exit(1) }

const plan: ArtifactPlan = JSON.parse(readFileSync(planFile, 'utf8'))
const actualsDir = path.join(dir, 'actuals')
const actuals: [string, ArtifactActual][] = existsSync(actualsDir)
  ? readdirSync(actualsDir).filter(f => /^\d{4}-\d{2}\.json$/.test(f))
      .map(f => [f.slice(0, 7), JSON.parse(readFileSync(path.join(actualsDir, f), 'utf8'))])
  : []

// Months whose books were incomplete when they were loaded.
const PROVISIONAL = new Set(['2026-10', '2026-11'])

type Mapping = { sourceSystem: string; sourceRef: string; sourceName: string; targetKind: string; targetKey?: string; rule?: string }
const q = (sourceRef: string, sourceName: string, targetKind: string, targetKey?: string, rule?: string): Mapping =>
  ({ sourceSystem: 'qbo_account', sourceRef, sourceName, targetKind, targetKey, rule })
const w = (name: string, line: string): Mapping =>
  ({ sourceSystem: 'hub_worker', sourceRef: name, sourceName: name, targetKind: 'line', targetKey: line, rule: 'Gross pay from the Hub payroll run ending in the month' })

const CONT = 'Contingency: everything opex not on its own line'
const MAPPINGS: Mapping[] = [
  // Cash in
  q('1', 'Services', 'line', 'lodge'),
  q('1150040032', 'Short Stays', 'line', 'lodge'),
  q('1150040031', 'Long Stay 30+Days', 'line', 'lodge', 'Except the Booyse rent (R8 500 incl VAT a month): that is Matthew\'s Tevele contribution, not revenue - record it ex VAT on tevele'),
  q('1150040029', 'Events', 'line', 'lodge'),
  q('18', 'Revenue - General', 'line', 'lodge'),
  q('89', 'Discounts given', 'line', 'lodge'),
  q('1150040017', 'Guest Refunds', 'line', 'lodge'),
  q('76', 'Unapplied Cash Payment Income', 'line', 'lodge'),
  q('73', 'Sales of Product Income', 'line', 'lodge'),
  q('19', 'Other operating income (expenses)', 'line', 'lodge'),
  q('1150040058', 'Equipment Rental Income', 'line', 'tlb'),
  q('1150040028', 'TLB Hire', 'line', 'tlb'),
  q('1150040023', 'Consulting Income', 'line', 'equity', "Income to Simba; whatever of it is used for Kanaan is Simba's own equity investment"),
  q('1150040034', 'Farm Produce', 'line', 'equity', 'The Hermanus Schoeman deposits (Jul 2026) are Simba\'s own investment, classed with consulting income'),
  q('1150040037', 'Insurance Payout', 'line', 'cont', 'Offsets security expense, so it reduces contingency'),
  // Payroll comes from the Hub, not QuickBooks
  q('1150040007', 'Staff Wages', 'exclude', undefined, 'Use gross pay per worker from the Hub (get_payroll), not QBO net pay'),
  q('1150040033', 'UIF', 'exclude', undefined, 'Employer UIF from the Hub payroll goes to cont'),
  q('1150040019', 'Contractors', 'split', undefined, 'WB Letswele = Walter (Hub, g320) - skip here; Etly -> ea; Gap Tours & Transfers -> net against lodge; other contract work for lodge R&M -> capex c24'),
  // Running costs
  q('83', 'Electricity', 'line', 'elec'),
  q('1150040009', 'Telecommunication', 'line', 'wifi'),
  q('85', 'Laundry', 'line', 'laundry'),
  q('38', 'Insurance - General', 'line', 'ins'),
  q('1150040049', "COIDA / Workmen's Compensation", 'line', 'ins'),
  q('1150040012', 'Fuel & Transport', 'line', 'cont', 'Garage fuel. Bowser diesel comes from Hub fuel usage (tlbfuel / diesel), not QBO'),
  q('1150040021', 'Oil & Lubricants', 'line', 'cont'),
  q('53', 'Repairs and Maintenance', 'line', 'cont', 'Review each line for capex: building/drainage/sand/tiles and lodge-wide R&M projects -> c24; gas fittings/COC -> c5 or c12; irrigation pipe -> c8; chainsaw -> c11. Hilux/vehicle R&M stays opex'),
  q('59', 'Supplies', 'line', 'cont', 'Review for capex: linen / Amenity Haus -> c22; Jayvac -> c13; gas cylinders/regulators -> c12; building materials -> c24'),
  q('1150040005', 'Plumbing Expense', 'line', 'cont', 'Review for capex: drainage and building plumbing -> c24; gas fittings -> c12; irrigation -> c8'),
  q('81', 'Electrical Repair', 'line', 'cont', 'Ceiling fans -> capex c17 (aircon houthuis)'),
  ...[
    ['44', 'Bank charges'], ['1150040000', 'Cleaning Supplies'], ['30', 'Commissions and fees'], ['45', 'Dues and subscriptions'],
    ['48', 'Legal and professional fees'], ['49', 'Meals and entertainment'], ['1150040020', 'Security Expense'],
    ['1150040056', 'Staff Training & Development'], ['1150040025', 'TLB repairs and maint'],
    ['8', 'Travel expenses - general and admin expenses'], ['4', 'Uncategorised Expense'], ['58', 'Utilities'],
    ['1150040052', 'Guest Food & Beverages'], ['1150040051', 'Purchases account'], ['1150040024', 'Vehicles'],
  ].map(([id, name]) => q(id, name, 'line', 'cont', CONT)),
  q('1150040054', 'Ginger', 'capex', 'c23'),
  q('82', 'Machinery and equipment', 'split', undefined, 'Capex by item: pumps -> c8; aircon -> c17; gas geyser -> c24 (restaurant)'),
  // Financing (balance sheet)
  q('1150040008', 'Mortgage- Bond Payment', 'line', 'bond', 'Instalment = capital (drop in this account) + interest from the monthly ABSA journal; the R128 fee stays in bank charges'),
  q('47', 'Interest expense', 'split', undefined, 'ABSA term-loan interest -> bond (with capital); ABSA VF interest -> tlbhp'),
  q('1150040035', 'Loan Advance (Property)', 'line', 'xbond', 'Net increase in the month = extra paid onto the bond (consulting money held there as savings)'),
  q('1150040036', 'Loan Advance (Vehicles)', 'line', 'xbondtlb', 'Payments into the vehicle advance are the extra TLB payments'),
  q('1150040016', 'JCB Hire Purchase', 'line', 'tlbhp', 'Capital reduction in the month, plus the VF interest'),
  q('1150040003', 'Loan from AK NEL', 'line', 'equity', 'Cash movements only; skip non-cash journal reversals'),
  q('1150040040', 'A Nel – Cash Expenses Clearing', 'line', 'equity', 'Net movement = expenses Anneli paid personally (repayments reduce it)'),
  q('1150040057', 'Loan from M Promnitz', 'exclude', undefined, 'Separate loan from Matthew for ginger; non-cash (he paid the supplier). The cost sits in c23'),
  ...[['77', 'ABSA Cheque 6019 & 0592'], ['1150040006', 'Capitec'], ['1150040014', 'Capitec Business Account 0310 & 6632']]
    .map(([id, name]) => q(id, name, 'bank', undefined, 'Month-end balance counts toward bankEnd')),
  // Hub workers
  ...['Flora Masikhanyile', 'Judith Nozipho', 'Lilian Malumane', 'Mathabo Makhubela'].map(n => w(n, 'ladies')),
  ...['Joseph Nyathi', 'Zweli', 'Michael', 'Richard'].map(n => w(n, 'g250')),
  w('Lucas', 'g300'), w('Walter', 'g320'), w('Bheki Khosa', 'nmw'), w('Patrick', 'nmw'), w('Alpheus Mlambo', 'driver'),
  // Hub fuel
  ...['TLB/JCB', 'TLB'].map(v => ({ sourceSystem: 'hub_fuel', sourceRef: v, sourceName: v, targetKind: 'line', targetKey: 'tlbfuel', rule: 'Bowser usage x captured rate (the bulk delivery itself is not the cost)' })),
  ...['Bakkie', 'Pickup'].map(v => ({ sourceSystem: 'hub_fuel', sourceRef: v, sourceName: v, targetKind: 'line', targetKey: 'diesel', rule: 'Hilux / bakkie bowser usage' })),
  // Rules that span sources
  { sourceSystem: 'rule', sourceRef: 'personal-funding', sourceName: 'Costs paid personally or in cash', targetKind: 'split',
    rule: 'Bowser deliveries and Investment Project wages (except Walter) were paid personally; record them through Cash Inputs. Line totals will not tie to the bank movement until they are.' },
  { sourceSystem: 'rule', sourceRef: 'provisional-month', sourceName: 'Incomplete books', targetKind: 'split',
    rule: "Write a month as 'provisional' while its bond journal, telecoms or UIF are not in QBO; write bank balance only for a month with no expenses booked." },
]

async function main() {
  console.log(`${apply ? 'APPLYING' : 'DRY RUN'}: plan '${plan.title}', ${plan.lines.length} lines, ${plan.capexItems.length} capex items, ${actuals.length} months of actuals, ${MAPPINGS.length} mappings`)
  for (const [m, a] of actuals) console.log(`  ${m}: ${Object.keys(a.values ?? {}).length} values, ${Object.keys(a.capex ?? {}).length} capex, bankEnd ${a.bankEnd ?? '–'}${PROVISIONAL.has(m) ? ' (provisional)' : ''}`)
  if (!apply) { console.log('Nothing written. Re-run with --apply.'); return }

  const planRow = {
    key: 'kanaan', title: plan.title, source: plan.source ?? null, months: plan.months, cashMonths: plan.cashMonths ?? [],
    opening: plan.opening ?? {}, openingNote: plan.openingNote ?? null, fx: plan.fx != null ? String(plan.fx) : null,
    capexAllocation: plan.capexAllocation ?? {}, wealthPlan: plan.wealthPlan ?? {}, updatedAt: new Date(),
  }
  const [p] = await db.insert(budgetPlans).values(planRow)
    .onConflictDoUpdate({ target: budgetPlans.key, set: planRow }).returning()

  for (const [i, l] of plan.lines.entries()) {
    const row = { planId: p.id, key: l.id, label: l.label, section: l.section, sort: i, budget: l.budget ?? {} }
    await db.insert(budgetLines).values(row).onConflictDoUpdate({ target: [budgetLines.planId, budgetLines.key], set: row })
  }
  for (const [i, c] of plan.capexItems.entries()) {
    const row = { planId: p.id, key: c.id, label: c.label, category: c.category ?? null, sort: i, budget: c.budget ?? {} }
    await db.insert(budgetCapexItems).values(row).onConflictDoUpdate({ target: [budgetCapexItems.planId, budgetCapexItems.key], set: row })
  }
  for (const [m, a] of actuals) {
    const row = {
      planId: p.id, month: m, values: a.values ?? {}, capex: a.capex ?? {},
      bankEnd: typeof a.bankEnd === 'number' ? String(a.bankEnd) : null, note: a.note ?? null,
      status: PROVISIONAL.has(m) ? 'provisional' : 'final', source: 'import', updatedBy: 'import from claude.ai tracker', updatedAt: new Date(),
    }
    await db.insert(budgetActuals).values(row).onConflictDoUpdate({ target: [budgetActuals.planId, budgetActuals.month], set: row })
  }
  for (const mp of MAPPINGS) {
    const row = { planId: p.id, ...mp, targetKey: mp.targetKey ?? null, rule: mp.rule ?? null, active: true, updatedAt: new Date() }
    await db.insert(budgetMappings).values(row)
      .onConflictDoUpdate({ target: [budgetMappings.planId, budgetMappings.sourceSystem, budgetMappings.sourceRef], set: row })
  }
  const [{ n }] = await db.execute<{ n: number }>(sql`select count(*)::int n from budget_actuals where plan_id = ${p.id}`).then(r => ('rows' in r ? r.rows : r) as { n: number }[])
  console.log(`Done. Plan id ${p.id}; ${n} months of actuals stored.`)
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1) })
