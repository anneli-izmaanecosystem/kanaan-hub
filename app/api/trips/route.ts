import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { forwardToBot } from '@/lib/bot'

/**
 * GET /api/trips — every trip from the WhatsApp service (lib/bot.ts), abandoned drafts included.
 * The Dispatch page sorts and filters them itself (app/dashboard/transfers/page.tsx).
 */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  return forwardToBot('GET', '/dashboard/trips?scope=all')
}

/**
 * POST /api/trips — a trip arranged outside the chat (a guest who phoned or emailed).
 * Body: { direction, guestName, guestPhone, scheduledAt, preset | placeName, roomLabel?,
 * fare?, flightNumber?, flightArrivesAt?, notes?, note?, dryRun? }. Nobody is messaged: it
 * waits on the board for a driver.
 */
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  return forwardToBot('POST', '/dashboard/trips', await req.json().catch(() => null))
}
