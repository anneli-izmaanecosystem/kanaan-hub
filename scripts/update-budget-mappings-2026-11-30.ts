// Budget mapping change agreed with Anneli on 2026-11-30:
//   lodge  <- the CRM (Hub bookings), not QuickBooks income
//   payroll <- Hub payroll at gross
//   cash   <- Cash Inputs
//   the rest <- QuickBooks amounts (approved mappings)
//   equity <- the balancing figure that ties the month to the actual bank
// Dry run unless --apply. Idempotent (upserts by source).
//
//   npx tsx scripts/update-budget-mappings-2026-11-30.ts [--apply]

import { config } from 'dotenv'
config({ path: '.env.local', quiet: true })
import { and, eq } from 'drizzle-orm'
import { db, budgetMappings } from '../lib/db'
import { getPlanRow } from '../lib/budget'

const apply = process.argv.includes('--apply')
type M = { sourceSystem: string; sourceRef: string; sourceName: string; targetKind: string; targetKey: string | null; rule: string }

const LODGE_RULE = 'Lodge income comes from the CRM (get_lodge_income), not this account; any difference with the CRM ends up in the equity balancing figure.'
const EQUITY_RULE = 'Not added to any line: equity is the balancing figure that ties the month to the bank. Use this account to explain the equity figure in the report.'

const CHANGES: M[] = [
  ...[['1', 'Services'], ['1150040032', 'Short Stays'], ['1150040029', 'Events'], ['18', 'Revenue - General'],
     ['89', 'Discounts given'], ['1150040017', 'Guest Refunds'], ['76', 'Unapplied Cash Payment Income'],
     ['73', 'Sales of Product Income'], ['19', 'Other operating income (expenses)']]
    .map(([ref, name]) => ({ sourceSystem: 'qbo_account', sourceRef: ref, sourceName: name, targetKind: 'exclude', targetKey: null, rule: LODGE_RULE })),
  { sourceSystem: 'qbo_account', sourceRef: '1150040031', sourceName: 'Long Stay 30+Days', targetKind: 'split', targetKey: null,
    rule: "Booyse rent (R8 500 incl VAT a month) is Matthew's Tevele contribution: record it ex VAT on tevele. Other long stays are lodge income, which comes from the CRM." },
  ...[['1150040023', 'Consulting Income'], ['1150040034', 'Farm Produce'], ['1150040003', 'Loan from AK NEL'], ['1150040040', 'A Nel – Cash Expenses Clearing']]
    .map(([ref, name]) => ({ sourceSystem: 'qbo_account', sourceRef: ref, sourceName: name, targetKind: 'exclude', targetKey: null, rule: EQUITY_RULE })),
  { sourceSystem: 'qbo_account', sourceRef: '1150040019', sourceName: 'Contractors', targetKind: 'split', targetKey: null,
    rule: 'WB Letswele = Walter (Hub payroll, g320) - skip here; Etly -> ea; Gap Tours & Transfers -> cont; other contract work for lodge R&M -> capex c24' },
  { sourceSystem: 'hub_crm', sourceRef: 'bookings', sourceName: 'CRM stays (Hub bookings)', targetKind: 'line', targetKey: 'lodge',
    rule: 'get_lodge_income: lodgeIncomeExVat (stays checking in during the month, excl VAT, cancelled excluded; unpaid quotes flagged).' },
  { sourceSystem: 'rule', sourceRef: 'source-of-each-line', sourceName: 'Where each line comes from', targetKind: 'split', targetKey: null,
    rule: 'Lodge from the CRM; payroll from Hub payroll at gross; cash from Cash Inputs; fuel from Hub bowser usage; every other line from QuickBooks via these mappings; equity is the balancing figure.' },
  { sourceSystem: 'rule', sourceRef: 'equity-balancing', sourceName: 'Equity is the balancing figure', targetKind: 'line', targetKey: 'equity',
    rule: 'equity = bank_end - opening bank (previous month bank_end, or plan opening) - other cash-in lines + all cash-out lines (incl. capex total). Explain it in the report: owner money in, CRM vs books lodge difference, payroll and fuel timing, unexplained.' },
]

;(async () => {
  const plan = await getPlanRow()
  for (const c of CHANGES) {
    const [cur] = await db.select().from(budgetMappings).where(and(
      eq(budgetMappings.planId, plan.id), eq(budgetMappings.sourceSystem, c.sourceSystem), eq(budgetMappings.sourceRef, c.sourceRef)))
    const what = cur ? `${cur.targetKind}:${cur.targetKey ?? '-'} -> ${c.targetKind}:${c.targetKey ?? '-'}` : `new ${c.targetKind}:${c.targetKey ?? '-'}`
    console.log(`${apply ? 'apply' : 'plan '}  ${c.sourceSystem} ${c.sourceRef} (${c.sourceName}): ${what}`)
    if (!apply) continue
    const row = { planId: plan.id, ...c, active: true, updatedAt: new Date() }
    await db.insert(budgetMappings).values(row)
      .onConflictDoUpdate({ target: [budgetMappings.planId, budgetMappings.sourceSystem, budgetMappings.sourceRef], set: row })
  }
  console.log(apply ? 'Done.' : 'Dry run - nothing written. Re-run with --apply.')
  process.exit(0)
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
