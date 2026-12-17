import { and, desc, eq, gt, gte, ilike, inArray, lt, lte, ne, sql } from 'drizzle-orm'
import { db, bookings, bookingRooms, rooms, roomCombos, roomComboMembers } from '@/lib/db'
import { bookingClashMessage } from '@/lib/booking-clash'
import { missingBookingFields, FIELD_LABELS } from '@/lib/booking-completeness'
import { todaySA } from '@/lib/date-sa'
import { checkBooking, isIsoDate, type BookingInput, type CleanBooking } from '@/lib/booking-rules'
import { statusForPayments, summarisePayments, type BookingPayment } from '@/lib/booking-payments'
import { paymentsFor, replacePayments } from '@/lib/booking-payments-db'
import { bookingTotals, cleanExtras, owedToVendor, type BookingExtra } from '@/lib/booking-extras'
import { extrasFor, replaceExtras } from '@/lib/booking-extras-db'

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

/** A payment in the tools' shape. */
const paymentOut = (p: BookingPayment) => ({ amount: p.amount, paid_on: p.paidOn, method: p.method, note: p.note })

/** An extra charge in the tools' shape. */
const extraOut = (e: BookingExtra) => ({
  type: e.type,
  description: e.description,
  charge_date: e.chargeDate,
  amount: e.amount,
  vendor_name: e.vendorName,
  vendor_vat_registered: e.vendorVatRegistered,
  sto_received: e.stoReceived,
  owed_to_vendor: owedToVendor(e),
  paid_amount: e.paidAmount,
  paid_on: e.paidOn,
  paid_method: e.paidMethod,
})

/** The booking's totals in the tools' shape: room, food and drinks, trips and transfers, and what the guest owes. */
function totalsOut(b: BookingRow, extras: BookingExtra[]) {
  const t = bookingTotals(b, extras)
  return {
    room: t.room,
    food_and_drinks: t.foodAndDrinks,
    trips_and_transfers: {
      charged: t.tripsAndTransfers.charged, paid: t.tripsAndTransfers.paid, balance: t.tripsAndTransfers.balance,
      sto_received: t.tripsAndTransfers.stoReceived, owed_to_vendors: t.tripsAndTransfers.owedToVendors,
    },
    balance_owed: t.balanceOwed,
  }
}

/** A stored booking in the tools' shape, with the fields the Hub would flag as missing. */
function present(b: BookingRow, roomsOf: { id: number; name: string }[], payments: BookingPayment[], extras: BookingExtra[] = []) {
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
    payments: payments.map(paymentOut),
    invoice_number: b.invoiceNumber,
    special_requests: b.specialRequests,
    notes: b.notes,
    imported_from_calendar: !!b.externalId,
    missing: missingBookingFields(b).map(f => FIELD_LABELS[f]),
    extras: extras.map(extraOut),
    totals: totalsOut(b, extras),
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
  const payMap = await paymentsFor(rows.map(r => r.id))
  const extraMap = await extrasFor(rows.map(r => r.id))
  let out = rows.map(r => present(r, roomMap.get(r.id) ?? [], payMap.get(r.id) ?? [], extraMap.get(r.id) ?? []))
  if (a.incomplete_only) out = out.filter(b => b.status !== 'cancelled' && b.missing.length > 0).slice(0, limit)
  return { count: out.length, bookings: out }
}

export async function getBooking(id: number) {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, id))
  if (!b) throw new BookingError(`There is no booking with id ${id}.`)
  const roomMap = await roomIdsFor([b.id])
  const payMap = await paymentsFor([b.id])
  const extraMap = await extrasFor([b.id])
  return present(b, roomMap.get(b.id) ?? [], payMap.get(b.id) ?? [], extraMap.get(b.id) ?? [])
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
  await replacePayments(row.id, c.payments)
  return { saved: true, warnings: check.warnings, booking: await getBooking(row.id) }
}

export async function updateBooking(input: { id: number; changes: BookingInput & { extras?: unknown }; dry_run?: boolean }) {
  const [before] = await db.select().from(bookings).where(eq(bookings.id, input.id))
  if (!before) throw new BookingError(`There is no booking with id ${input.id}.`)

  // Extras (food and drinks, day trips, transfers) are checked on their own and replace the
  // booking's list. A change of extras alone leaves the room fields, and their checks, alone.
  const { extras: rawExtras, ...bookingChanges } = (input.changes ?? {}) as BookingInput & { extras?: unknown }
  let extras: BookingExtra[] | undefined
  if (rawExtras !== undefined) {
    const checked = cleanExtras(rawExtras)
    if (checked.errors.length) refuse(checked.errors)
    extras = checked.extras
  }
  if (extras && Object.keys(bookingChanges).length === 0) {
    if (input.dry_run)
      return { saved: false, checks_passed: true, warnings: [], extras: extras.map(extraOut), totals: totalsOut(before, extras) }
    await replaceExtras(input.id, extras)
    return { saved: true, warnings: [], booking: await getBooking(input.id) }
  }

  const links = await db.select({ roomId: bookingRooms.roomId }).from(bookingRooms).where(eq(bookingRooms.bookingId, input.id))
  const oldRoomIds = links.length ? links.map(l => l.roomId) : [before.roomId]

  // The edited booking is checked as a whole, so an older booking with gaps has to have
  // them filled in by the same edit.
  const changes: BookingInput = { ...bookingChanges }
  const merged: BookingInput = { ...asInput(before, oldRoomIds) }

  // Payments: the booking's recorded payments carry over unless `payments` replaces them.
  // A change to deposit_paid alone (the older way to record money) adds the difference as
  // a new payment dated pay_date (or today); it can't take money off, since that would
  // mean guessing which payment to change.
  const existing = (await paymentsFor([input.id])).get(input.id) ?? []
  if (changes.payments !== undefined) {
    delete merged.deposit_paid
    delete merged.pay_date
  } else if (existing.length || Number(before.depositPaid) === 0) {
    const list = existing.map(paymentOut) as Record<string, unknown>[]
    const have = summarisePayments(existing, 0).depositPaid
    if (changes.deposit_paid !== undefined && changes.deposit_paid !== null && changes.deposit_paid !== '') {
      const want = Number(changes.deposit_paid)
      if (!Number.isFinite(want)) refuse(['deposit_paid must be an amount in rand.'])
      if (want < have)
        refuse([`deposit_paid R${want} is less than the R${have} already recorded in payments. Send payments with the corrected list instead.`])
      if (want > have)
        list.push({
          amount: Math.round((want - have) * 100) / 100,
          paid_on: changes.pay_date || todaySA(),
          method: changes.payment_method ?? before.paymentMethod,
          note: null,
        })
    } else if (changes.pay_date !== undefined) {
      refuse(['pay_date comes from the payments. To change when something was paid, send payments with the corrected list (see get_booking).'])
    }
    merged.payments = list
    delete merged.deposit_paid
    delete merged.pay_date
    delete changes.deposit_paid
    delete changes.pay_date
  }
  for (const [k, v] of Object.entries(changes)) if (v !== undefined) (merged as Record<string, unknown>)[k] = v
  const check = checkBooking(merged, await roomList(), todaySA())
  if (!check.ok) refuse(check.errors)
  const c = check.booking!

  if (c.status !== 'cancelled') {
    const taken = await clashes(c.roomIds, c.checkIn, c.checkOut, input.id)
    if (taken.length) refuse(taken.map(t => `${t.room} is already booked by ${t.guestName} (booking ${t.bookingId}, ${t.checkIn} to ${t.checkOut}).`))
  }

  if (input.dry_run)
    return { saved: false, checks_passed: true, warnings: check.warnings, booking: c, ...(extras ? { extras: extras.map(extraOut) } : {}) }

  const roomsChanged = c.roomIds.length !== oldRoomIds.length || c.roomIds.some(id => !oldRoomIds.includes(id))
  // Same order as PATCH /api/bookings/[id]: rooms off first, then the booking, then the new
  // rooms; if the clash guard refuses, put the booking back exactly as it was.
  try {
    if (roomsChanged) await db.delete(bookingRooms).where(eq(bookingRooms.bookingId, input.id))
    await db.update(bookings).set({ ...columns(c), updatedAt: new Date() }).where(eq(bookings.id, input.id))
    if (roomsChanged) await db.insert(bookingRooms).values(c.roomIds.map(roomId => ({ bookingId: input.id, roomId })))
    await replacePayments(input.id, c.payments)
    if (extras) await replaceExtras(input.id, extras)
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

/**
 * Records one more payment on a booking (e.g. the balance arriving after the deposit). The
 * status moves with the money: part paid → deposit_paid, all paid → fully_paid.
 */
export async function addBookingPayment(a: { id: number; amount: number; paid_on: string; method?: string | null; note?: string | null; dry_run?: boolean }) {
  const [before] = await db.select().from(bookings).where(eq(bookings.id, a.id))
  if (!before) throw new BookingError(`There is no booking with id ${a.id}.`)
  const existing = (await paymentsFor([a.id])).get(a.id) ?? []
  const payments = [
    ...existing.map(paymentOut),
    { amount: a.amount, paid_on: a.paid_on, method: a.method ?? before.paymentMethod, note: a.note ?? null },
  ]
  const paid = summarisePayments(existing, 0).depositPaid + (Number(a.amount) || 0)
  const status = statusForPayments(before.status, paid, Number(before.totalAmount))
  return updateBooking({
    id: a.id,
    changes: {
      payments,
      status,
      ...(before.paymentMethod ? {} : { payment_method: a.method ?? null }),
    },
    dry_run: a.dry_run,
  })
}
