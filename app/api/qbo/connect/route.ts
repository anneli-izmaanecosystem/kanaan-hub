import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { authorizeUrl, createState, QboError } from '@/lib/qbo'

// GET — start "Connect QuickBooks": send the signed-in user to Intuit to approve access.
// The state is signed and tied to this user (lib/qbo.ts), and checked on the way back.
export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    return NextResponse.redirect(authorizeUrl(createState(userId), req.nextUrl.origin))
  } catch (e) {
    if (e instanceof QboError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
