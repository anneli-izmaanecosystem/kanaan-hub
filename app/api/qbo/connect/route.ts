import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { authorizeUrl, QboError } from '@/lib/qbo'

const STATE_COOKIE = 'qbo_oauth_state'

// GET — start "Connect QuickBooks": send the signed-in user to Intuit to approve access.
// The state value is kept in a short-lived cookie and checked on the way back.
export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const state = randomBytes(24).toString('base64url')
  try {
    const res = NextResponse.redirect(authorizeUrl(state, req.nextUrl.origin))
    res.cookies.set(STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: 'lax', path: '/api/qbo', maxAge: 600 })
    return res
  } catch (e) {
    if (e instanceof QboError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
