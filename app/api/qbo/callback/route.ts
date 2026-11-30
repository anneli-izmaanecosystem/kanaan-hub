import { NextRequest, NextResponse } from 'next/server'
import { auth, currentUser } from '@/lib/auth'
import { checkState, completeConnection } from '@/lib/qbo'

// GET — Intuit sends the user back here with a code; swap it for tokens and store them.
export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const p = req.nextUrl.searchParams
  const back = (result: string) => NextResponse.redirect(new URL(`/dashboard/budget?qbo=${result}`, req.nextUrl.origin))

  if (p.get('error')) {
    console.warn('[qbo] connect declined at Intuit', { error: p.get('error') })
    return back('denied')
  }
  const code = p.get('code'), realmId = p.get('realmId')
  const stateProblem = checkState(p.get('state'), userId)
  if (stateProblem || !code || !realmId) {
    // Say which check failed, so a failed connect can be diagnosed from the logs
    console.warn('[qbo] connect callback rejected', { stateProblem, hasCode: !!code, hasRealmId: !!realmId })
    return back('invalid')
  }

  try {
    const user = await currentUser()
    await completeConnection(code, realmId, req.nextUrl.origin, user?.primaryEmailAddress?.emailAddress ?? userId)
    return back('connected')
  } catch (e) {
    console.error('[qbo] connect failed', e)
    return back('failed')
  }
}
