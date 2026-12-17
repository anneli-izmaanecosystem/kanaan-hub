import { and, asc, eq, gte, inArray, lte, ne } from 'drizzle-orm'
import { db, bookings, bookingExtras } from '@/lib/db'
import { fromStoredExtra, type BookingExtra, type ReportLine } from '@/lib/booking-extras'

// Reads and writes the booking_extras rows. The arithmetic is in lib/booking-extras.ts.

export type ExtraRow = BookingExtra & { id: number }

/** Every extra of these bookings, oldest first, keyed by booking id. */
export async function extrasFor(bookingIds: number[]): Promise<Map<number, ExtraRow[]>> {
  const map = new Map<number, ExtraRow[]>()
  if (!bookingIds.length) return map
  const rows = await db.select().from(bookingExtras)
    .where(inArray(bookingExtras.bookingId, bookingIds))
    .orderBy(asc(bookingExtras.chargeDate), asc(bookingExtras.id))
  for (const r of rows) map.set(r.bookingId, [...(map.get(r.bookingId) ?? []), fromStoredExtra(r)])
  return map
}

/** The booking's extras become exactly `extras` (an empty list removes them all). */
export async function replaceExtras(bookingId: number, extras: BookingExtra[]) {
  await db.delete(bookingExtras).where(eq(bookingExtras.bookingId, bookingId))
  if (extras.length)
    await db.insert(bookingExtras).values(extras.map(e => ({
      bookingId,
      type: e.type,
      description: e.description,
      chargeDate: e.chargeDate,
      amount: String(e.amount),
      vendorName: e.vendorName,
      vendorVatRegistered: e.vendorVatRegistered,
      stoReceived: e.stoReceived == null ? null : String(e.stoReceived),
      paidAmount: String(e.paidAmount),
      paidOn: e.paidOn,
      paidMethod: e.paidMethod,
    })))
}

/** Extras charged between two dates (inclusive) on bookings that aren't cancelled. */
export async function extrasBetween(from: string, to: string): Promise<ReportLine[]> {
  const rows = await db
    .select({ extra: bookingExtras, guestName: bookings.guestName })
    .from(bookingExtras)
    .innerJoin(bookings, eq(bookingExtras.bookingId, bookings.id))
    .where(and(gte(bookingExtras.chargeDate, from), lte(bookingExtras.chargeDate, to), ne(bookings.status, 'cancelled')))
    .orderBy(asc(bookingExtras.chargeDate), asc(bookingExtras.id))
  return rows.map(r => ({ ...fromStoredExtra(r.extra), bookingId: r.extra.bookingId, guestName: r.guestName }))
}
