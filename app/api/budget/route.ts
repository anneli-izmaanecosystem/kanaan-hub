import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { BudgetError, getActuals, getPlan, listCashInputs, totalCashInputs } from '@/lib/budget'

// GET — the plan, every month's actuals, and cash inputs summed per month
export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    const [plan, actuals, cash] = await Promise.all([getPlan(), getActuals(), listCashInputs()])
    return NextResponse.json({ ...plan, actuals, cashTotals: totalCashInputs(cash) })
  } catch (e) {
    if (e instanceof BudgetError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
