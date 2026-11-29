import { NextRequest, NextResponse } from 'next/server'
import { auth, currentUser } from '@/lib/auth'
import { addCashInput, BudgetError, listCashInputs } from '@/lib/budget'

// GET — cash inputs, optionally for one month (?month=YYYY-MM)
export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    return NextResponse.json(await listCashInputs(req.nextUrl.searchParams.get('month') ?? undefined))
  } catch (e) {
    if (e instanceof BudgetError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}

// POST — record money in or out that never went through QuickBooks
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const user = await currentUser()
  try {
    const row = await addCashInput(
      { ...body, amount: Number(body.amount) },
      user?.primaryEmailAddress?.emailAddress ?? userId,
    )
    return NextResponse.json(row, { status: 201 })
  } catch (e) {
    if (e instanceof BudgetError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
