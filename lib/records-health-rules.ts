// What "incomplete" means for each kind of Hub record, for the weekly records check
// (Actions page, /api/records-health and the records_health MCP tool). Pure and
// synchronous, so the page, the API and the tool all flag exactly the same things.
//
// Every booking field is compulsory at Kanaan, but the database only enforces a few of
// them (see lib/booking-rules.ts). These checks follow the same house rules the booking
// tools apply before a save, read back against what is already stored.
//
// Staff ID and bank fields are personal data: the checks only say whether they are
// filled, and never return their values.

import { addDaysSA } from './date-sa'
import { isBookingIncomplete } from './booking-completeness'
import { looksLikeContact, OTA_SOURCES } from './booking-rules'

/** How far back a booking's check-out can be and still be checked (older stays are history). */
export const BOOKING_LOOKBACK_DAYS = 90
/** How far ahead a booking's check-in can be and still be checked. */
export const BOOKING_LOOKAHEAD_DAYS = 60
/** Field records older than this many days and still waiting are listed. */
export const STALE_AFTER_DAYS = { staffLog: 7, draft: 3, inbox: 3 } as const

export type Gap = { key: string; label: string }

export type BookingForCheck = {
  status: string
  checkIn: string
  checkOut: string
  guestName: string
  contact: string | null
  source: string | null
  sourceOther: string | null
  paymentMethod: string | null
  payDate: string | null
  invoiceNumber: string | null
  totalAmount: string | number | null
  depositPaid: string | number | null
  balanceDue: string | number | null
  commissionAmount: string | number | null
}

const blank = (v: string | null | undefined) => v == null || v.trim() === ''
const amount = (v: string | number | null | undefined) => (v == null || v === '' ? 0 : Number(v) || 0)
const rand = (n: number) => `R${n.toLocaleString('en-ZA', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`

/** Everything still missing or inconsistent on one booking. Cancelled bookings have none. */
export function bookingGaps(b: BookingForCheck, today: string): Gap[] {
  if (b.status === 'cancelled') return []
  const gaps: Gap[] = []
  const add = (key: string, label: string) => gaps.push({ key, label })

  const contact = (b.contact ?? '').trim()
  if (!contact || contact.toLowerCase() === b.guestName.trim().toLowerCase() || !looksLikeContact(contact))
    add('contact', 'Phone or email')

  if (blank(b.source)) add('source', 'Source')
  else if (b.source === 'other' && blank(b.sourceOther)) add('source', 'Source description')

  const total = amount(b.totalAmount)
  const deposit = amount(b.depositPaid)
  const balance = amount(b.balanceDue)
  if (total <= 0) add('total', 'Total amount')

  const isOta = !!b.source && OTA_SOURCES.includes(b.source)
  if (isOta && amount(b.commissionAmount) <= 0) add('commission', 'Commission')

  const endedTwoDaysAgo = addDaysSA(b.checkOut, 2) <= today
  const paid = deposit > 0 || ['deposit_paid', 'fully_paid', 'booking_site'].includes(b.status)

  if (blank(b.paymentMethod) && (paid || endedTwoDaysAgo)) add('payment_method', 'Payment method')
  if (blank(b.payDate) && (deposit > 0 || b.status === 'deposit_paid' || b.status === 'fully_paid'))
    add('pay_date', 'Payment date')
  if (blank(b.invoiceNumber) && (endedTwoDaysAgo || b.status === 'fully_paid')) add('invoice', 'Invoice # (or No Invoice)')

  if (b.status === 'unpaid_quoted' && deposit > 0) add('status', 'Still Quoted, but a payment is recorded')
  if (b.status === 'deposit_paid' && deposit <= 0) add('status', 'Deposit Paid, but no deposit amount')
  if (b.status === 'fully_paid' && balance > 0.009) add('status', `Fully Paid, but ${rand(balance)} still open`)
  else if (b.status !== 'booking_site' && b.checkOut < today && total > 0 && balance > 0.009)
    add('balance', `${rand(balance)} still owed after check-out`)

  return gaps
}

/** Whether a booking falls inside the window the weekly check looks at. */
export function inBookingWindow(b: Pick<BookingForCheck, 'checkIn' | 'checkOut'>, today: string): boolean {
  return b.checkOut >= addDaysSA(today, -BOOKING_LOOKBACK_DAYS) && b.checkIn <= addDaysSA(today, BOOKING_LOOKAHEAD_DAYS)
}

/**
 * Whether a booking belongs on the list: it has gaps and is recent or coming up, or it is
 * one the Hub already flags (payment method, source or invoice blank 2 days after
 * check-out), however old, so nothing the Actions page showed before drops off.
 */
export function bookingNeedsAttention(b: BookingForCheck, today: string): Gap[] {
  const gaps = bookingGaps(b, today)
  if (!gaps.length) return []
  return inBookingWindow(b, today) || isBookingIncomplete(b, today) ? gaps : []
}

export type WorkerForCheck = {
  workerType: string
  payStructure: string
  hourlyRate: string | null
  dailyRate: string | null
  floorSalary: string | null
  idNumber: string | null
  bankName: string | null
  bankAccount: string | null
  department: string | null
  position: string | null
  startDate: string | null
}

/** Blank fields on an active staff record. Labels only: never the values themselves. */
export function workerGaps(w: WorkerForCheck): Gap[] {
  const gaps: Gap[] = []
  const add = (key: string, label: string) => gaps.push({ key, label })
  const rate = w.payStructure === 'hourly' ? w.hourlyRate : w.payStructure === 'daily' ? w.dailyRate : w.floorSalary
  if (amount(rate) <= 0)
    add('rate', w.payStructure === 'hourly' ? 'Hourly rate' : w.payStructure === 'daily' ? 'Day rate' : 'Floor salary')
  if (blank(w.startDate)) add('start_date', 'Start date')
  if (blank(w.department)) add('department', 'Department')
  if (blank(w.position)) add('position', 'Position')
  // Contractors are paid informally, so ID and bank details are only required for employees.
  if (w.workerType === 'employee') {
    if (blank(w.idNumber)) add('id_number', 'ID number')
    if (blank(w.bankName) || blank(w.bankAccount)) add('bank', 'Bank details')
  }
  return gaps
}
