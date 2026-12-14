import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db, bookings, rooms, bookingRooms } from '@/lib/db'
import { bookingClashMessage } from '@/lib/booking-clash'
import { eq, and, gt, gte, lt, lte, sql, inArray } from 'drizzle-orm'
import { checkRatelimit } from '@/lib/ratelimit'
import { monthEndDate, todaySA } from '@/lib/date-sa'
import { cleanPayments, summarisePayments, type BookingPayment } from '@/lib/booking-payments'
import { paymentsFor, replacePayments } from '@/lib/booking-payments-db'

export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const from  = req.nextUrl.searchParams.get('from') // YYYY-MM-DD
  const to    = req.nextUrl.searchParams.get('to')    // YYYY-MM-DD
  const month = req.nextUrl.searchParams.get('month') // YYYY-MM — kept for any other caller
  let query = db
    .select({ booking: bookings, room: rooms })
    .from(bookings)
    .innerJoin(rooms, eq(bookings.roomId, rooms.id))

  if (from && to) {
    query = query.where(and(
      lte(bookings.checkIn, to),
      gte(bookings.checkOut, from),
    )) as typeof query
  } else if (month) {
    const start = `${month}-01`
    const end   = monthEndDate(month)
    query = query.where(and(
      lte(bookings.checkIn, end),
      gte(bookings.checkOut, start),
    )) as typeof query
  }

  const rows = await (query as any).orderBy(bookings.checkIn)

  const bookingIds = rows.map((r: any) => r.booking.id)
  const allRoomLinks = bookingIds.length
    ? await db
        .select({ bookingId: bookingRooms.bookingId, room: rooms })
        .from(bookingRooms)
        .innerJoin(rooms, eq(bookingRooms.roomId, rooms.id))
        .where(inArray(bookingRooms.bookingId, bookingIds))
    : []

  const payments = await paymentsFor(bookingIds)

  const result = rows.map((r: any) => {
    const linked = allRoomLinks.filter(l => l.bookingId === r.booking.id).map(l => l.room)
    return { ...r, rooms: linked.length ? linked : [r.room], payments: payments.get(r.booking.id) ?? [] }
  })

  return NextResponse.json(result)
}

export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const allowed = await checkRatelimit(userId)
  if (!allowed) return NextResponse.json({ error: 'Too many requests' }, { status: 429 })

  try {
    const body = await req.json()
    const { roomId, roomIds, guestName, contact, idNumber, checkIn, checkOut, adults, children,
            totalAmount, depositPaid, vatIncluded, commissionAmount, specialRequests, status, source, sourceOther,
            paymentMethod, invoiceNumber, payDate, notes, payments: rawPayments } = body

    const selectedRoomIds: number[] = Array.isArray(roomIds) && roomIds.length
      ? roomIds.map((id: any) => parseInt(id))
      : roomId ? [parseInt(roomId)] : []

    if (!guestName || !checkIn)
      return NextResponse.json({ error: 'Guest name and check-in date are required' }, { status: 400 })

    if (!selectedRoomIds.length)
      return NextResponse.json({ error: 'At least one room is required' }, { status: 400 })

    if (checkOut && checkOut <= checkIn)
      return NextResponse.json({ error: 'Check-out must be after check-in' }, { status: 400 })

    // Conflict check across every selected room (only if checkout provided)
    const conflict = selectedRoomIds.length && checkOut ? await db
      .select({ id: bookingRooms.bookingId })
      .from(bookingRooms)
      .innerJoin(bookings, eq(bookingRooms.bookingId, bookings.id))
      .where(and(
        inArray(bookingRooms.roomId, selectedRoomIds),
        lt(bookings.checkIn, checkOut),
        gt(bookings.checkOut, checkIn),
        sql`${bookings.status} != 'cancelled'`,
      ))
      .limit(1) : []

    if (conflict.length > 0)
      return NextResponse.json({ error: 'One or more rooms are not available for those dates' }, { status: 409 })

    const nights  = checkOut ? Math.ceil((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 86_400_000) : 0
    // '??' doesn't catch an empty string — an unset amount field must fall back to '0'
    // too, or parseFloat('') produces NaN, which Postgres numeric happily stores as-is.
    const total   = parseFloat(totalAmount || '0')

    // The form sends each payment (amount, date, method). An older caller that only sends
    // depositPaid gets that recorded as one payment, dated payDate or today.
    let payments: BookingPayment[]
    if (Array.isArray(rawPayments)) {
      const checked = cleanPayments(rawPayments)
      if (checked.errors.length) return NextResponse.json({ error: checked.errors.join(' ') }, { status: 400 })
      payments = checked.payments
    } else {
      const legacy = parseFloat(depositPaid || '0')
      payments = legacy > 0 ? [{ amount: legacy, paidOn: payDate || todaySA(), method: paymentMethod || null, note: null }] : []
    }
    const summary = summarisePayments(payments, total)
    const latestMethod = [...payments].reverse().find(p => p.method)?.method ?? null

    const [booking] = await db.insert(bookings).values({
      roomId:   selectedRoomIds[0] ?? null,
      guestName,
      contact:  contact || guestName,
      idNumber: idNumber ?? null,
      checkIn,
      checkOut: checkOut || checkIn,
      adults:   parseInt(adults || '1'),
      children: parseInt(children || '0'),
      nights,
      totalAmount:  String(total),
      depositPaid:  String(summary.depositPaid),
      balanceDue:   String(summary.balanceDue),
      vatIncluded:  vatIncluded ?? true,
      commissionAmount: commissionAmount || null,
      specialRequests, notes,
      source:        source || null,
      sourceOther:   source === 'other' ? (sourceOther || null) : null,
      status:        status ?? 'unpaid_quoted',
      paymentMethod: paymentMethod || latestMethod,
      invoiceNumber: invoiceNumber ?? null,
      payDate:       summary.payDate,
    }).returning()

    // The database's clash guard catches what the check above can miss (two saves at
    // once) — undo the half-made booking and report it like the check would.
    try {
      await db.insert(bookingRooms).values(
        selectedRoomIds.map(rid => ({ bookingId: booking.id, roomId: rid }))
      )
    } catch (err) {
      const clash = bookingClashMessage(err)
      if (!clash) throw err
      await db.delete(bookings).where(eq(bookings.id, booking.id))
      return NextResponse.json({ error: clash }, { status: 409 })
    }
    await replacePayments(booking.id, payments)

    return NextResponse.json(booking, { status: 201 })
  } catch (err: any) {
    console.error('[bookings POST]', err)
    return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
  }
}
