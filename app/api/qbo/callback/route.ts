import { NextRequest, NextResponse } from 'next/server'
import { auth, currentUser } from '@/lib/auth'
import { completeConnection } from '@/lib/qbo'

const STATE_COOKIE = 'qbo_oauth_state'

// GET — Intuit sends the user back here with a code; swap it for tokens and store them.
export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const p = req.nextUrl.searchParams
  const back = (result: string) => {
    const res = NextResponse.redirect(new URL(`/dashboard/budget?qbo=${result}`, req.nextUrl.origin))
    res.cookies.delete({ name: STATE_COOKIE, path: '/api/qbo' })
    return res
  }

  if (p.get('error')) return back('denied')
  const state = p.get('state'), code = p.get('code'), realmId = p.get('realmId')
  if (!state || state !== req.cookies.get(STATE_COOKIE)?.value || !code || !realmId) return back('invalid')

  try {
    const user = await currentUser()
    await completeConnection(code, realmId, req.nextUrl.origin, user?.primaryEmailAddress?.emailAddress ?? userId)
    return back('connected')
  } catch (e) {
    console.error('[qbo] connect failed', e)
    return back('failed')
  }
}
