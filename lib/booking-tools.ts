import { and, desc, eq, gt, gte, ilike, inArray, lt, lte, ne, sql } from 'drizzle-orm'
import { db, bookings, bookingRooms, rooms, roomCombos, roomComboMembers } from '@/lib/db'
import { bookingClashMessage } from '@/lib/booking-clash'
import { missingBookingFields, FIELD_LABELS } from '@/lib/booking-completeness'
import { todaySA } from '@/lib/date-sa'
import { checkBooking, isIsoDate, type BookingInput, type CleanBooking } from '@/lib/booking-rules'

// Booking tools for the MCP endpoint (lib/mcp.ts). They do what the booking form and
// /api/bookings do, with the house rules in lib/booking-rules.ts checked first: a booking
// that breaks a rule is refused with every problem listed, and nothing is half-saved.

/** An input problem the caller can fix; lib/mcp.ts returns it as a readable tool error. */
export class BookingError extends Error {}

type BookingRow = typeof bookings.$inferSelect

const n = (v: string | null) => (v == null ? null : Number(v))

async function roomList() {
  return db.select({ id: rooms.id, name: rooms.name, capacity: rooms.capacity, active: rooms.active }).from(rooms)
}

async function roomIdsFor(bookingIds: number[]) {
  if (!bookingIds.length) return new Map<number, { id: number; name: string }[]>()
  const links = await db
    .select({ bookingId: bookingRooms.bookingId, id: rooms.id, name: rooms.name })
    .from(bookingRooms)
    .innerJoin(rooms, eq(bookingRooms.roomId, rooms.id))
    .where(inArray(bookingRooms.bookingId, bookingIds))
  const map = new Map<number, { id: number; name: string }[]>()
  for (const l of links) map.set(l.bookingId, [...(map.get(l.bookingId) ?? []), { id: l.id, name: l.name }])
  return map
}

/** A stored booking in the tools' shape, with the fields the Hub would flag as missing. */
function present(b: BookingRow, roomsOf: { id: number; name: string }[]) {
  return {
    id: b.id,
    rooms: roomsOf,
    guest_name: b.guestName,
    contact: b.contact,
    id_number: b.idNumber,
    check_in: b.checkIn,
    check_out: b.checkOut,
    nights: b.nights,
    adults: b.adults,
    children: b.children,
    total_amount: n(b.totalAmount),
    deposit_paid: n(b.depositPaid),
    balance_due: n(b.balanceDue),
    vat_included: b.vatIncluded,
    commission_amount: n(b.commissionAmount),
    status: b.status,
    source: b.source,
    source_other: b.sourceOther,
    payment_method: b.paymentMethod,
    pay_date: b.payDate,
    invoice_number: b.invoiceNumber,
    special_requests: b.specialRequests,
    notes: b.notes,
    imported_from_calendar: !!b.externalId,
    missing: missingBookingFields(b).map(f => FIELD_LABELS[f]),
  }
}

/** A stored booking turned back into tool input, so an edit can be checked as a whole. */
function asInput(b: BookingRow, roomIds: number[]): BookingInput {
  return {
    room_ids: roomIds,
    guest_name: b.guestName,
    contact: b.contact,
    id_number: b.idNumber,
    check_in: b.checkIn,
    check_out: b.checkOut,
    adults: b.adults,
    children: b.children,
    total_amount: n(b.totalAmount),
    deposit_paid: n(b.depositPaid),
    vat_included: b.vatIncluded,
    commission_amount: n(b.commissionAmount),
    status: b.status,
    source: b.source,
    source_other: b.sourceOther,
    payment_method: b.paymentMethod,
    pay_date: b.payDate,
    invoice_number: b.invoiceNumber,
    special_requests: b.specialRequests,
    notes: b.notes,
  }
}

function columns(c: CleanBooking) {
  return {
    roomId: c.roomIds[0],
    guestName: c.guestName,
    contact: c.contact,
    idNumber: c.idNumber,
    checkIn: c.checkIn,
    checkOut: c.checkOut,
    nights: c.nights,
    adults: c.adults,
    children: c.children,
    totalAmount: String(c.totalAmount),
    depositPaid: String(c.depositPaid),
    balanceDue: String(c.balanceDue),
    vatIncluded: c.vatIncluded,
    commissionAmount: c.commissionAmount == null ? null : String(c.commissionAmount),
    status: c.status,
    source: c.source,
    sourceOther: c.sourceOther,
    paymentMethod: c.paymentMethod,
    payDate: c.payDate,
    invoiceNumber: c.invoiceNumber,
    specialRequests: c.specialRequests,
    notes: c.notes,
  }
}

/** Active bookings in any of these rooms on any night of the stay, other than `exceptId`. */
async function clashes(roomIds: number[], checkIn: string, checkOut: string, exceptId?: number) {
  const where = [
    inArray(bookingRooms.roomId, roomIds),
    lt(bookings.checkIn, checkOut),
    gt(bookings.checkOut, checkIn),
    sql`${bookings.status} != 'cancelled'`,
  ]
  if (exceptId != null) where.push(ne(bookings.id, exceptId))
  return db
    .select({ bookingId: bookings.id, guestName: bookings.guestName, roomId: rooms.id, room: rooms.name, checkIn: bookings.checkIn, checkOut: bookings.checkOut })
    .from(bookingRooms)
    .innerJoin(bookings, eq(bookingRooms.bookingId, bookings.id))
    .innerJoin(rooms, eq(bookingRooms.roomId, rooms.id))
    .where(and(...where))
}

function refuse(errors: string[]): never {
  throw new BookingError(`Not saved. Fix these and try again:\n- ${errors.join('\n- ')}`)
}

// ── Read ──────────────────────────────────────────────────────────────────────

export async function listRooms() {
  const all = await db.select().from(rooms).where(eq(rooms.active, true)).orderBy(rooms.id)
  const combos = await db.select().from(roomCombos).where(eq(roomCombos.active, true))
  const members = combos.length
    ? await db.select().from(roomComboMembers).where(inArray(roomComboMembers.comboId, combos.map(c => c.id)))
    : []
  return {
    note: 'Rates are guidance for quoting; the booking total is entered by hand. flat = rate per room per night (rate_solo for one adult); per_pax = rate per adult per night.',
    rooms: all.map(r => ({
      id: r.id, name: r.name, type: r.type, category: r.category, bed_config: r.bedConfig, capacity: r.capacity,
      pricing_mode: r.pricingMode, rate: n(r.ratePp), rate_solo: n(r.rateSolo),
    })),
    combos: combos.map(c => ({
      name: c.name, capacity: c.capacity, pricing_mode: c.pricingMode, rate: n(c.rate),
      room_ids: members.filter(m => m.comboId === c.id).map(m => m.roomId),
    })),
  }
}

export async function checkAvailability(a: { check_in: string; check_out: string; room_ids?: number[] }) {
  if (!isIsoDate(a.check_in) || !isIsoDate(a.check_out) || a.check_out <= a.check_in)
    throw new BookingError('check_in and check_out must be real dates written YYYY-MM-DD, check_out after check_in.')
  const active = await db.select({ id: rooms.id, name: rooms.name, capacity: rooms.capacity }).from(rooms).where(eq(rooms.active, true)).orderBy(rooms.id)
  const wanted = a.room_ids?.length ? active.filter(r => a.room_ids!.includes(r.id)) : active
  const busy = wanted.length ? await clashes(wanted.map(r => r.id), a.check_in, a.check_out) : []
  return {
    check_in: a.check_in,
    check_out: a.check_out,
    free: wanted.filter(r => !busy.some(b => b.roomId === r.id)),
    taken: wanted.filter(r => busy.some(b => b.roomId === r.id)).map(r => ({
      ...r,
      by: busy.filter(b => b.roomId === r.id).map(b => ({ booking_id: b.bookingId, guest_name: b.guestName, check_in: b.checkIn, check_out: b.checkOut })),
    })),
  }
}

export async function findBookings(a: { from?: string; to?: string; guest?: string; status?: string; incomplete_only?: boolean; limit?: number }) {
  const where = []
  if (a.from) where.push(gte(bookings.checkOut, a.from))
  if (a.to) where.push(lte(bookings.checkIn, a.to))
  if (a.guest) where.push(ilike(bookings.guestName, `%${a.guest.replace(/[%_]/g, m => '\\' + m)}%`))
  if (a.status) where.push(eq(bookings.status, a.status as BookingRow['status']))
  const limit = Math.min(Math.max(a.limit ?? 50, 1), 200)
  const rows = await db.select().from(bookings).where(where.length ? and(...where) : undefined)
    .orderBy(desc(bookings.checkIn)).limit(a.incomplete_only ? 1000 : limit)
  const roomMap = await roomIdsFor(rows.map(r => r.id))
  let out = rows.map(r => present(r, roomMap.get(r.id) ?? []))
  if (a.incomplete_only) out = out.filter(b => b.status !== 'cancelled' && b.missing.length > 0).slice(0, limit)
  return { count: out.length, bookings: out }
}

export async function getBooking(id: number) {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, id))
  if (!b) throw new BookingError(`There is no booking with id ${id}.`)
  const roomMap = await roomIdsFor([b.id])
  return present(b, roomMap.get(b.id) ?? [])
}

// ── Write ─────────────────────────────────────────────────────────────────────

export async function createBooking(input: BookingInput & { dry_run?: boolean }) {
  const check = checkBooking(input, await roomList(), todaySA())
  if (!check.ok) refuse(check.errors)
  const c = check.booking!

  const taken = await clashes(c.roomIds, c.checkIn, c.checkOut)
  if (taken.length && c.status !== 'cancelled')
    refuse(taken.map(t => `${t.room} is already booked by ${t.guestName} (booking ${t.bookingId}, ${t.checkIn} to ${t.checkOut}).`))

  if (input.dry_run) return { saved: false, checks_passed: true, warnings: check.warnings, booking: c }

  const [row] = await db.insert(bookings).values(columns(c)).returning()
  // The database's clash guard catches two saves at once; undo the half-made booking.
  try {
    await db.insert(bookingRooms).values(c.roomIds.map(roomId => ({ bookingId: row.id, roomId })))
  } catch (e) {
    await db.delete(bookings).where(eq(bookings.id, row.id))
    const clash = bookingClashMessage(e)
    if (clash) throw new BookingError(`Not saved: ${clash}`)
    throw e
  }
  return { saved: true, warnings: check.warnings, booking: await getBooking(row.id) }
}

export async function updateBooking(input: { id: number; changes: BookingInput; dry_run?: boolean }) {
  const [before] = await db.select().from(bookings).where(eq(bookings.id, input.id))
  if (!before) throw new BookingError(`There is no booking with id ${input.id}.`)
  const links = await db.select({ roomId: bookingRooms.roomId }).from(bookingRooms).where(eq(bookingRooms.bookingId, input.id))
  const oldRoomIds = links.length ? links.map(l => l.roomId) : [before.roomId]

  // The edited booking is checked as a whole, so an older booking with gaps has to have
  // them filled in by the same edit.
  const merged: BookingInput = { ...asInput(before, oldRoomIds) }
  for (const [k, v] of Object.entries(input.changes ?? {})) if (v !== undefined) (merged as Record<string, unknown>)[k] = v
  const check = checkBooking(merged, await roomList(), todaySA())
  if (!check.ok) refuse(check.errors)
  const c = check.booking!

  if (c.status !== 'cancelled') {
    const taken = await clashes(c.roomIds, c.checkIn, c.checkOut, input.id)
    if (taken.length) refuse(taken.map(t => `${t.room} is already booked by ${t.guestName} (booking ${t.bookingId}, ${t.checkIn} to ${t.checkOut}).`))
  }

  if (input.dry_run) return { saved: false, checks_passed: true, warnings: check.warnings, booking: c }

  const roomsChanged = c.roomIds.length !== oldRoomIds.length || c.roomIds.some(id => !oldRoomIds.includes(id))
  // Same order as PATCH /api/bookings/[id]: rooms off first, then the booking, then the new
  // rooms; if the clash guard refuses, put the booking back exactly as it was.
  try {
    if (roomsChanged) await db.delete(bookingRooms).where(eq(bookingRooms.bookingId, input.id))
    await db.update(bookings).set({ ...columns(c), updatedAt: new Date() }).where(eq(bookings.id, input.id))
    if (roomsChanged) await db.insert(bookingRooms).values(c.roomIds.map(roomId => ({ bookingId: input.id, roomId })))
  } catch (e) {
    const clash = bookingClashMessage(e)
    if (!clash) throw e
    const { id: _id, ...previous } = before
    if (roomsChanged) await db.delete(bookingRooms).where(eq(bookingRooms.bookingId, input.id))
    await db.update(bookings).set(previous).where(eq(bookings.id, input.id))
    if (roomsChanged && links.length) await db.insert(bookingRooms).values(links.map(l => ({ bookingId: input.id, roomId: l.roomId })))
    throw new BookingError(`Not saved: ${clash}`)
  }
  return { saved: true, warnings: check.warnings, booking: await getBooking(input.id) }
}
