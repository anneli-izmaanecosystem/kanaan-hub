// Several payments per booking: a deposit, then the balance, often on different dates and
// by different methods. Pure (no database) so the booking forms, the API routes and the
// MCP tools all add them up the same way. lib/booking-payments-db.ts reads and writes them.
//
// bookings.depositPaid, balanceDue and payDate stay on the booking as the summary of its
// payments, so the list, the CSV and everything else that reads them keeps working:
//   depositPaid = sum of the payments
//   balanceDue  = totalAmount − depositPaid
//   payDate     = the latest payment's date (null with no payments)

export const PAYMENT_METHOD_OPTIONS = ['Card', 'Cash', 'EFT', 'Online'] as const

/** One payment as the Hub works with it: amount in rand, date YYYY-MM-DD. */
export type BookingPayment = {
  amount: number
  paidOn: string
  method: string | null
  note: string | null
}

/** A payment as a stored row returns it (numeric comes back as a string). */
export type StoredPayment = {
  id: number
  bookingId: number
  amount: string
  paidOn: string
  method: string | null
  note: string | null
}

const round2 = (n: number) => Math.round(n * 100) / 100

function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(v + 'T12:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

const text = (v: unknown): string | null => {
  if (v == null) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

/**
 * Checks a list of payments as sent by a form, a route or a tool. Accepts camelCase
 * (paidOn) or snake_case (paid_on). A row left completely blank (no amount, no date) is
 * dropped, so an empty row in the form doesn't block a save. Returned oldest first.
 */
export function cleanPayments(raw: unknown): { payments: BookingPayment[]; errors: string[] } {
  const errors: string[] = []
  if (raw == null) return { payments: [], errors }
  if (!Array.isArray(raw)) return { payments: [], errors: ['payments must be a list.'] }

  const payments: BookingPayment[] = []
  raw.forEach((row, i) => {
    const label = `Payment ${i + 1}`
    if (row == null || typeof row !== 'object') { errors.push(`${label} is not a payment.`); return }
    const r = row as Record<string, unknown>
    const rawAmount = r.amount
    const rawDate = r.paidOn ?? r.paid_on
    const blank = (v: unknown) => v == null || String(v).trim() === ''
    if (blank(rawAmount) && blank(rawDate)) return

    const amount = typeof rawAmount === 'number' ? rawAmount : Number(String(rawAmount ?? '').replace(/[R\s,]/g, ''))
    if (blank(rawAmount) || !Number.isFinite(amount) || amount <= 0) errors.push(`${label}: the amount must be more than R0.`)
    if (!isIsoDate(rawDate)) errors.push(`${label}: the date paid is required, as a real date (YYYY-MM-DD).`)
    const method = text(r.method)
    if (method && !(PAYMENT_METHOD_OPTIONS as readonly string[]).includes(method))
      errors.push(`${label}: the method must be one of ${PAYMENT_METHOD_OPTIONS.join(', ')}.`)

    if (Number.isFinite(amount) && amount > 0 && isIsoDate(rawDate))
      payments.push({ amount: round2(amount), paidOn: rawDate, method, note: text(r.note) })
  })
  payments.sort((a, b) => a.paidOn.localeCompare(b.paidOn))
  return { payments, errors }
}

/** The booking's summary columns for a set of payments and a total. */
export function summarisePayments(payments: { amount: number | string; paidOn: string }[], totalAmount: number | string) {
  const paid = round2(payments.reduce((s, p) => s + (Number(p.amount) || 0), 0))
  const total = Number(totalAmount) || 0
  const payDate = payments.reduce<string | null>((latest, p) => (!latest || p.paidOn > latest ? p.paidOn : latest), null)
  return { depositPaid: paid, balanceDue: round2(total - paid), payDate }
}

/**
 * The payment-stage status that matches the money: nothing paid → unpaid_quoted, part →
 * deposit_paid, all → fully_paid. Booking-site and cancelled bookings keep their status.
 */
export function statusForPayments(current: string, paid: number, total: number): string {
  if (current === 'booking_site' || current === 'cancelled') return current
  if (paid <= 0) return 'unpaid_quoted'
  if (paid >= total && total > 0) return 'fully_paid'
  return 'deposit_paid'
}

/** A stored row in the shape above. */
export function fromStored(p: StoredPayment): BookingPayment & { id: number } {
  return { id: p.id, amount: Number(p.amount), paidOn: p.paidOn, method: p.method, note: p.note }
}
