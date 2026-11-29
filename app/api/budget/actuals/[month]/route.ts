import { NextRequest, NextResponse } from 'next/server'
import { auth, currentUser } from '@/lib/auth'
import { BudgetError, upsertActuals } from '@/lib/budget'

type Params = { params: Promise<{ month: string }> }

// PATCH — change figures for one month from the tracker page. Merges key by key, so a
// single edited cell never clears the rest of the month; null removes a figure.
export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { month } = await params
  const body = await req.json().catch(() => ({}))
  const user = await currentUser()
  try {
    const result = await upsertActuals({
      month,
      values: body.values, capex: body.capex, bankEnd: body.bankEnd, note: body.note, status: body.status,
      source: 'manual',
      updatedBy: user?.primaryEmailAddress?.emailAddress ?? userId,
    })
    return NextResponse.json(result.actual)
  } catch (e) {
    if (e instanceof BudgetError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
