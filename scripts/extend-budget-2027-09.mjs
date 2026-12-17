// Budget reset (2026-11-30), approved by Anneli: extend the Kanaan cash-flow budget by three
// quarters (Jan–Sep 2027) with the Lodge, Restaurant, Ginger and TLB isolated, so the Lodge's
// path to breakeven can be tracked. Source: the "Kanaan Budget Reset" review artifact.
//
//  - plan.months runs to 2027-09 (cashMonths, the 6-month view, is left at Jul–Dec 2026)
//  - new lines: rest (Restaurant meal sales), gingerlab (Ginger farm labour),
//    restcost (Restaurant food cost), gingerinp (Ginger inputs - placeholder until the crop plan)
//  - every line gets a Jan–Sep 2027 budget; Jul–Dec 2026 budgets are not touched
//  - equity = the month's shortfall, as in the rest of the plan
//  - mappings: Bheki, Michael, Richard -> gingerlab; Guest Food & Beverages, Purchases -> restcost;
//    a rule for meal items -> rest
//
//   node --env-file=.env.local scripts/extend-budget-2027-09.mjs           (dry run)
//   node --env-file=.env.local scripts/extend-budget-2027-09.mjs --apply

import { neon } from '@neondatabase/serverless'

const apply = process.argv.includes('--apply')
const sql = neon(process.env.POSTGRES_URL)

const MONTHS = ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09']
const OCC = [34, 28, 34, 33, 28, 30, 36, 34, 42] // lodge occupancy %, seasonal (Easter 28 Mar 2027, Sep peak)
const ADR = 235, UNITS = 1620                    // ADR after a ~10% rate increase on 1 Jan 2027
const lodge = OCC.map(o => Math.round(UNITS * o / 100 * ADR / 100) * 100)
const rest = [8, 8, 8, 10, 10, 10, 12, 12, 12].map(x => x * 1000)
const restcost = rest.map(r => Math.round(r * 0.4))
const capex = [10000, 10000, 30000, 30000, 10000, 10000, 10000, 10000, 10000]
const flat = v => MONTHS.map(() => v)

// Monthly budget per line key. Lodge running costs R97.2k; TLB R27k; Ginger R20k (incl. power).
const OUT = {
  ladies: flat(15000),                     // housekeeping, rostered to occupancy
  g250: flat(5500),                        // Joseph (grounds)
  g300: flat(6000),                        // Lucas
  nmw: flat(4100),                         // Patrick (grounds team total R22k)
  g320: flat(6400),                        // Walter
  ea: flat(0),
  driver: flat(8000),
  gingerlab: flat(13000),                  // Bheki, Michael, Richard
  bond: flat(50000),
  tlbhp: flat(6900),
  ins: flat(8800),                         // lodge 7 700 + TLB 1 100
  tlbfuel: flat(9000),
  elec: flat(21000),                       // lodge 17k + restaurant 2k + ginger irrigation 2k
  wifi: flat(3500),
  laundry: flat(4500),
  diesel: flat(2500),
  cont: flat(27000),                       // lodge R&M 12k + supplies 8k + fees 5k, TLB repairs 2k
  restcost,                                // 40% food cost
  gingerinp: flat(5000),                   // placeholder until Matthew's crop plan
  capex,
  xbond: flat(0),                          // paused until the lodge covers the bond
  xbondtlb: flat(0),
}
const IN = { lodge, rest, tlb: flat(25000), tevele: flat(0) }
const sum = a => a.reduce((s, v) => s + v, 0)
IN.equity = MONTHS.map((_, i) => sum(Object.values(OUT).map(a => a[i])) - sum(Object.values(IN).filter(Boolean).map(a => a[i])))

const NEW_LINES = {
  rest: { label: 'Restaurant meal sales', section: 'in' },
  gingerlab: { label: 'Ginger farm labour (Bheki, Michael, Richard)', section: 'pay' },
  restcost: { label: 'Restaurant food cost', section: 'fix' },
  gingerinp: { label: 'Ginger inputs (seed, fertiliser, chemicals)', section: 'fix' },
}
// Display order: new lines sit next to the lines they belong with.
const ORDER = ['equity', 'tlb', 'lodge', 'rest', 'tevele',
  'ladies', 'g250', 'g300', 'nmw', 'g320', 'ea', 'driver', 'gingerlab',
  'bond', 'tlbhp', 'ins', 'tlbfuel', 'elec', 'wifi', 'laundry', 'diesel', 'cont', 'restcost', 'gingerinp',
  'capex', 'xbond', 'xbondtlb']

const [plan] = await sql`select * from budget_plans where key = 'kanaan'`
const lines = await sql`select * from budget_lines where plan_id = ${plan.id}`
const have = new Set(lines.map(l => l.key))
const budgets = { ...IN, ...OUT }
for (const k of ORDER) if (!have.has(k) && !NEW_LINES[k]) throw new Error(`Line ${k} missing from the plan`)
for (const l of lines) if (!ORDER.includes(l.key)) throw new Error(`Plan line ${l.key} not placed in ORDER`)

const months = [...new Set([...plan.months, ...MONTHS])].sort()
const capexAllocation = { ...plan.capex_allocation }
MONTHS.forEach((m, i) => { capexAllocation[m] = capex[i] })
const wealthPlan = { ...plan.wealth_plan, adrTarget: ADR, occTarget: { ...(plan.wealth_plan.occTarget ?? {}) } }
MONTHS.forEach((m, i) => { wealthPlan.occTarget[m] = OCC[i] })

const table = ORDER.map(k => ({ line: k, ...Object.fromEntries(MONTHS.map((m, i) => [m.slice(2), budgets[k][i]])) }))
console.log(`${apply ? 'APPLYING' : 'DRY RUN'}: plan months ${plan.months[0]}..${plan.months.at(-1)} -> ${months[0]}..${months.at(-1)}`)
console.table(table)
const net = MONTHS.map((_, i) => sum(Object.values(IN).map(a => a[i])) - sum(Object.values(OUT).map(a => a[i])))
console.log('Net per month (must be 0, equity fills the gap):', net.join(', '))
console.log('Equity needed Jan–Sep 2027:', sum(IN.equity))

const MAP_CHANGES = [
  ['hub_worker', 'Bheki Khosa', 'Bheki Khosa', 'line', 'gingerlab', 'Gross pay from the Hub payroll run ending in the month (Ginger)'],
  ['hub_worker', 'Michael', 'Michael', 'line', 'gingerlab', 'Gross pay from the Hub payroll run ending in the month (Ginger)'],
  ['hub_worker', 'Richard', 'Richard', 'line', 'gingerlab', 'Gross pay from the Hub payroll run ending in the month (Ginger)'],
  ['qbo_account', '1150040052', 'Guest Food & Beverages', 'line', 'restcost', 'Restaurant food cost'],
  ['qbo_account', '1150040051', 'Purchases account', 'line', 'restcost', 'Restaurant food cost'],
  ['rule', 'Restaurant meal sales', 'Restaurant meal sales', 'split', 'rest',
    "Meal items on Services (Meal Option, Meal Option- Breakfast, Meal Option- Dinner) -> rest, not lodge. Use Sales by Product/Service for the month"],
]

if (!apply) { console.log('Dry run only. Pass --apply to write.'); process.exit(0) }

const q = [
  sql`update budget_plans set months = ${JSON.stringify(months)}::jsonb, capex_allocation = ${JSON.stringify(capexAllocation)}::jsonb,
      wealth_plan = ${JSON.stringify(wealthPlan)}::jsonb, updated_at = now() where id = ${plan.id}`,
]
ORDER.forEach((k, sort) => {
  const existing = lines.find(l => l.key === k)
  const budget = { ...(existing?.budget ?? {}) }
  MONTHS.forEach((m, i) => { budget[m] = budgets[k][i] })
  q.push(existing
    ? sql`update budget_lines set budget = ${JSON.stringify(budget)}::jsonb, sort = ${sort} where id = ${existing.id}`
    : sql`insert into budget_lines (plan_id, key, label, section, sort, budget)
          values (${plan.id}, ${k}, ${NEW_LINES[k].label}, ${NEW_LINES[k].section}, ${sort}, ${JSON.stringify(budget)}::jsonb)`)
})
for (const [sys, ref, name, kind, key, rule] of MAP_CHANGES)
  q.push(sql`insert into budget_mappings (plan_id, source_system, source_ref, source_name, target_kind, target_key, rule, active, updated_at)
    values (${plan.id}, ${sys}, ${ref}, ${name}, ${kind}, ${key}, ${rule}, true, now())
    on conflict (plan_id, source_system, source_ref) do update set source_name = excluded.source_name, target_kind = excluded.target_kind,
      target_key = excluded.target_key, rule = excluded.rule, active = true, updated_at = now()`)
await sql.transaction(q)
console.log(`Done: ${q.length} statements in one transaction.`)
