import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { recordsHealth } from '@/lib/records-health'

// The weekly records check for the Actions page: incomplete bookings and staff records,
// and field records still waiting to be processed. Read-only.
export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  return NextResponse.json(await recordsHealth())
}
