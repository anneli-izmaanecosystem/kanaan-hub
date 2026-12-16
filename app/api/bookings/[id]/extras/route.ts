import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db, bookings } from '@/lib/db'
import { bookingTotals, cleanExtras } from '@/lib/booking-extras'
import { extrasFor, replaceExtras } from '@/lib/booking-extras-db'

// A booking's extra charges (food and drinks, day trips, transfers) and its totals. Kept
// apart from /api/bookings/[id] so the room fields and their checks are not touched.

async function current(bookingId: number) {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId))
  if (!b) return null
  const extras = (await extrasFor([bookingId])).get(bookingId) ?? []
  return { extras, totals: bookingTotals(b, extras) }
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const result = await current(Number((await params).id))
  if (!result) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(result)
}

/** Body: { extras: [...] }, the booking's full list of extras (replaces what is there). */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const bookingId = Number((await params).id)

  const body = await req.json().catch(() => null)
  const { extras, errors } = cleanExtras(body?.extras)
  if (errors.length) return NextResponse.json({ error: errors.join(' ') }, { status: 400 })

  const [b] = await db.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, bookingId))
  if (!b) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await replaceExtras(bookingId, extras)
  return NextResponse.json(await current(bookingId))
}
