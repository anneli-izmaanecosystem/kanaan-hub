import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { BudgetError, deleteCashInput } from '@/lib/budget'

type Params = { params: Promise<{ id: string }> }

// DELETE — remove a cash input captured by mistake
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { id } = await params
  try {
    await deleteCashInput(parseInt(id))
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof BudgetError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
