import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, bookings, bookingRooms } from '@/lib/db'
import { eq, and, gt, lt, sql, inArray, ne } from 'drizzle-orm'
import { bookingClashMessage } from '@/lib/booking-clash'
import { cleanPayments, summarisePayments, type BookingPayment } from '@/lib/booking-payments'
import { paymentsFor, replacePayments } from '@/lib/booking-payments-db'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, parseInt(id)))
  if (!booking) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const links = await db.select().from(bookingRooms).where(eq(bookingRooms.bookingId, booking.id))
  const roomIds = links.length ? links.map(l => l.roomId) : [booking.roomId]
  const payments = (await paymentsFor([booking.id])).get(booking.id) ?? []
  return NextResponse.json({ ...booking, roomIds, payments })
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const bookingId = parseInt(id)
  try {
    const body = await req.json()
    const { roomIds, payments: rawPayments, ...rest } = body

    if (rest.checkIn && rest.checkOut && rest.checkOut <= rest.checkIn)
      return NextResponse.json({ error: 'Check-out must be after check-in' }, { status: 400 })

    if (Array.isArray(roomIds) && roomIds.length === 0)
      return NextResponse.json({ error: 'At least one room is required' }, { status: 400 })

    // Empty strings from the edit form aren't valid Postgres date literals — treat as "unset".
    if (rest.payDate === '') rest.payDate = null
    // checkOut, totalAmount, depositPaid, balanceDue are NOT NULL columns — mirror the POST
    // route's fallback instead of letting an empty string hit the DB as an invalid literal.
    if (rest.checkOut === '') rest.checkOut = rest.checkIn
    if (rest.totalAmount === '') rest.totalAmount = '0'
    if (rest.depositPaid === '') rest.depositPaid = '0'
    if (rest.balanceDue === '') rest.balanceDue = '0'
    // commissionAmount is nullable (unlike the amounts above) — an empty field means "none".
    if (rest.commissionAmount === '') rest.commissionAmount = null
    // '' isn't a valid booking_source enum value — an unset dropdown means "no source".
    // Only touch sourceOther when this request is actually changing source (e.g. the
    // pay-toggle button only patches status/depositPaid/balanceDue and must leave it alone).
    if ('source' in rest) {
      if (rest.source === '') rest.source = null
      if (rest.source !== 'other') rest.sourceOther = null
    }

    const selectedRoomIds: number[] | undefined = Array.isArray(roomIds) && roomIds.length
      ? roomIds.map((rid: any) => parseInt(rid))
      : undefined

    const [before] = await db.select().from(bookings).where(eq(bookings.id, bookingId))
    if (!before) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const oldLinks = await db.select({ roomId: bookingRooms.roomId }).from(bookingRooms)
      .where(eq(bookingRooms.bookingId, bookingId))

    // Check the booking as it will be after this edit — a request that changes only the
    // dates, only the rooms, or re-activates a cancelled booking must be checked too.
    const finalRoomIds = selectedRoomIds ?? (oldLinks.length ? oldLinks.map(l => l.roomId) : [before.roomId])
    const finalCheckIn  = rest.checkIn  ?? before.checkIn
    const finalCheckOut = rest.checkOut ?? before.checkOut
    const finalStatus   = rest.status   ?? before.status
    if (finalStatus !== 'cancelled') {
      const conflict = await db
        .select({ id: bookingRooms.bookingId })
        .from(bookingRooms)
        .innerJoin(bookings, eq(bookingRooms.bookingId, bookings.id))
        .where(and(
          inArray(bookingRooms.roomId, finalRoomIds),
          ne(bookings.id, bookingId),
          lt(bookings.checkIn, finalCheckOut),
          gt(bookings.checkOut, finalCheckIn),
          sql`${bookings.status} != 'cancelled'`,
        ))
        .limit(1)
      if (conflict.length > 0)
        return NextResponse.json({ error: 'One or more rooms are not available for those dates' }, { status: 409 })
    }

    // A request with `payments` replaces the booking's payments, and the booking's paid
    // amount, balance and pay date are worked out from them (whatever else was sent).
    let payments: BookingPayment[] | undefined
    if (rawPayments !== undefined) {
      const checked = cleanPayments(rawPayments)
      if (checked.errors.length) return NextResponse.json({ error: checked.errors.join(' ') }, { status: 400 })
      payments = checked.payments
      const summary = summarisePayments(payments, rest.totalAmount ?? before.totalAmount)
      rest.depositPaid = String(summary.depositPaid)
      rest.balanceDue  = String(summary.balanceDue)
      rest.payDate     = summary.payDate
      const latestMethod = [...payments].reverse().find(p => p.method)?.method
      if (!(rest.paymentMethod ?? before.paymentMethod) && latestMethod) rest.paymentMethod = latestMethod
    }
    if (rest.paymentMethod === '') rest.paymentMethod = null

    const patch = selectedRoomIds ? { ...rest, roomId: selectedRoomIds[0] } : rest

    // Rooms come off first so the date change is checked against the new rooms only, not
    // the ones being left. If the database's clash guard still refuses (another save got
    // there first), put the booking back exactly as it was.
    try {
      if (selectedRoomIds) await db.delete(bookingRooms).where(eq(bookingRooms.bookingId, bookingId))
      const [updated] = await db
        .update(bookings)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(bookings.id, bookingId))
        .returning()
      if (selectedRoomIds)
        await db.insert(bookingRooms).values(selectedRoomIds.map(rid => ({ bookingId, roomId: rid })))
      if (payments) await replacePayments(bookingId, payments)
      return NextResponse.json({ ...updated, ...(payments ? { payments } : {}) })
    } catch (err) {
      const clash = bookingClashMessage(err)
      if (!clash) throw err
      const { id: _id, ...previous } = before
      if (selectedRoomIds) await db.delete(bookingRooms).where(eq(bookingRooms.bookingId, bookingId))
      await db.update(bookings).set(previous).where(eq(bookings.id, bookingId))
      if (selectedRoomIds && oldLinks.length)
        await db.insert(bookingRooms).values(oldLinks.map(l => ({ bookingId, roomId: l.roomId })))
      return NextResponse.json({ error: clash }, { status: 409 })
    }
  } catch (err: any) {
    console.error('[bookings PATCH]', err)
    return NextResponse.json({ error: 'Failed to update booking' }, { status: 500 })
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const { id } = await params
  const [updated] = await db
    .update(bookings)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(eq(bookings.id, parseInt(id)))
    .returning()
  if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
