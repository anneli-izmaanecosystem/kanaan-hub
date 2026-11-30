import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { connectionStatus } from '@/lib/qbo'

// GET — whether QuickBooks is set up and connected, for the Budget page.
export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  return NextResponse.json(await connectionStatus())
}
