import { asc, eq, inArray } from 'drizzle-orm'
import { db, bookingPayments } from '@/lib/db'
import { fromStored, type BookingPayment } from '@/lib/booking-payments'

// Reads and writes the booking_payments rows. The arithmetic is in lib/booking-payments.ts.

export type PaymentRow = BookingPayment & { id: number }

/** Every payment of these bookings, oldest first, keyed by booking id. */
export async function paymentsFor(bookingIds: number[]): Promise<Map<number, PaymentRow[]>> {
  const map = new Map<number, PaymentRow[]>()
  if (!bookingIds.length) return map
  const rows = await db.select().from(bookingPayments)
    .where(inArray(bookingPayments.bookingId, bookingIds))
    .orderBy(asc(bookingPayments.paidOn), asc(bookingPayments.id))
  for (const r of rows) map.set(r.bookingId, [...(map.get(r.bookingId) ?? []), fromStored(r)])
  return map
}

/** The booking's payments become exactly `payments` (an empty list removes them all). */
export async function replacePayments(bookingId: number, payments: BookingPayment[]) {
  await db.delete(bookingPayments).where(eq(bookingPayments.bookingId, bookingId))
  if (payments.length)
    await db.insert(bookingPayments).values(payments.map(p => ({
      bookingId,
      amount: String(p.amount),
      paidOn: p.paidOn,
      method: p.method,
      note: p.note,
    })))
}
