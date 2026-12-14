// The house rules for a complete, correct booking, used by the MCP booking tools before
// anything is saved. Pure and synchronous (no database, no imports) so the same rules can
// be checked on a dry run and tested on their own.
//
// Every field on the booking form is compulsory at Kanaan. The database and the web form
// only enforce guest name, check-in, at least one room, check-out after check-in and no
// double booking; everything else here is what the front desk is expected to get right.
// Errors stop a save. Warnings are saved with the booking and shown back, so they can be
// fixed or confirmed with the owner.

import { cleanPayments, summarisePayments, type BookingPayment } from './booking-payments'

export const BOOKING_STATUSES = ['unpaid_quoted', 'deposit_paid', 'fully_paid', 'booking_site', 'cancelled'] as const
export const BOOKING_SOURCES = ['direct_walkin', 'booking_com', 'lekkaslaap', 'other'] as const
export const PAYMENT_METHODS = ['Card', 'Cash', 'EFT', 'Online'] as const
/** Stored in invoiceNumber when the booking deliberately has no invoice (the form's "No Invoice"). */
export const NO_INVOICE = 'N/A'

export type BookingStatus = (typeof BOOKING_STATUSES)[number]
export type BookingSource = (typeof BOOKING_SOURCES)[number]

const OTA_SOURCES: readonly string[] = ['booking_com', 'lekkaslaap']

/** A booking as the tools take it: snake_case, amounts in rand, dates as YYYY-MM-DD. */
export type BookingInput = {
  room_ids?: unknown
  guest_name?: unknown
  contact?: unknown
  id_number?: unknown
  check_in?: unknown
  check_out?: unknown
  adults?: unknown
  children?: unknown
  total_amount?: unknown
  deposit_paid?: unknown
  vat_included?: unknown
  commission_amount?: unknown
  status?: unknown
  source?: unknown
  source_other?: unknown
  payment_method?: unknown
  pay_date?: unknown
  /** Each payment received: [{ amount, paid_on, method?, note? }]. When given, deposit_paid and pay_date follow from it. */
  payments?: unknown
  invoice_number?: unknown
  special_requests?: unknown
  notes?: unknown
}

export type RoomInfo = { id: number; name: string; capacity: number; active: boolean }

/** The booking in the shape the bookings table stores, once every check has passed. */
export type CleanBooking = {
  roomIds: number[]
  guestName: string
  contact: string
  idNumber: string | null
  checkIn: string
  checkOut: string
  nights: number
  adults: number
  children: number
  totalAmount: number
  depositPaid: number
  balanceDue: number
  vatIncluded: boolean
  commissionAmount: number | null
  status: BookingStatus
  source: BookingSource
  sourceOther: string | null
  paymentMethod: string | null
  payDate: string | null
  /** Every payment the booking should have once saved, oldest first. */
  payments: BookingPayment[]
  invoiceNumber: string | null
  specialRequests: string | null
  notes: string | null
}

export type BookingCheck = {
  ok: boolean
  errors: string[]
  warnings: string[]
  booking: CleanBooking | null
}

const text = (v: unknown): string | null => {
  if (v == null) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[R\s,]/g, ''))
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN
}

/** A real calendar date written YYYY-MM-DD (rejects 2026-02-30). */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(v + 'T12:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.round((Date.parse(checkOut + 'T12:00:00Z') - Date.parse(checkIn + 'T12:00:00Z')) / 86_400_000)
}

// Same soft rule as lib/pricing.ts minOccupancy: a room isn't normally sold below
// capacity minus one unless the front desk has agreed to it.
const minOccupancy = (capacity: number) => Math.max(1, capacity - 1)

const looksLikeContact = (s: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) || s.replace(/\D/g, '').length >= 9

/**
 * Checks a whole booking against the house rules. `rooms` is the Hub's room list (active
 * and inactive), `today` is the date in South Africa (YYYY-MM-DD).
 */
export function checkBooking(input: BookingInput, rooms: RoomInfo[], today: string): BookingCheck {
  const errors: string[] = []
  const warnings: string[] = []
  const err = (m: string) => errors.push(m)
  const warn = (m: string) => warnings.push(m)

  // Rooms
  const rawRooms = Array.isArray(input.room_ids) ? input.room_ids : []
  const roomIds = [...new Set(rawRooms.map(r => Number(r)))]
  const chosen: RoomInfo[] = []
  if (roomIds.length === 0) err('room_ids: at least one room is required (see list_rooms).')
  for (const id of roomIds) {
    const room = rooms.find(r => r.id === id)
    if (!Number.isInteger(id) || !room) err(`room_ids: there is no room with id ${String(id)} (see list_rooms).`)
    else if (!room.active) err(`room_ids: ${room.name} is not in use any more.`)
    else chosen.push(room)
  }

  // Guest
  const guestName = text(input.guest_name)
  if (!guestName) err('guest_name is required.')
  const contact = text(input.contact)
  if (!contact) err('contact is required: the guest\'s phone number or email address.')
  else if (!looksLikeContact(contact)) err(`contact "${contact}" is not a phone number or an email address.`)
  const idNumber = text(input.id_number)

  // Dates
  const checkIn = input.check_in
  const checkOut = input.check_out
  if (!isIsoDate(checkIn)) err('check_in is required, as a real date written YYYY-MM-DD.')
  if (!isIsoDate(checkOut)) err('check_out is required, as a real date written YYYY-MM-DD.')
  let nights = 0
  if (isIsoDate(checkIn) && isIsoDate(checkOut)) {
    nights = nightsBetween(checkIn, checkOut)
    if (nights < 1) err('check_out must be after check_in.')
    else if (nights > 60) warn(`The stay is ${nights} nights; check the dates.`)
    if (checkIn < today) warn(`check_in ${checkIn} is in the past; fine when recording an earlier stay.`)
  }

  // Guests and capacity
  const adults = num(input.adults)
  const children = input.children == null || input.children === '' ? 0 : num(input.children)
  if (adults == null || !Number.isInteger(adults) || adults < 1) err('adults is required: a whole number, at least 1.')
  if (children == null || !Number.isInteger(children) || children < 0) err('children must be a whole number, 0 or more.')
  if (chosen.length && adults != null && Number.isInteger(adults) && Number.isInteger(children)) {
    const capacity = chosen.reduce((s, r) => s + r.capacity, 0)
    const people = adults + (children as number)
    if (people > capacity) warn(`${people} guests is more than the ${capacity} the chosen room(s) sleep.`)
    if (chosen.length === 1 && adults < minOccupancy(chosen[0].capacity))
      warn(`${chosen[0].name} isn't normally booked below ${minOccupancy(chosen[0].capacity)} adults; only if the front desk agreed.`)
  }

  // Status and source
  const status = text(input.status) as BookingStatus | null
  if (!status || !BOOKING_STATUSES.includes(status)) err(`status is required, one of: ${BOOKING_STATUSES.join(', ')}.`)
  const source = text(input.source) as BookingSource | null
  if (!source || !BOOKING_SOURCES.includes(source)) err(`source is required, one of: ${BOOKING_SOURCES.join(', ')}.`)
  const sourceOther = source === 'other' ? text(input.source_other) : null
  if (source === 'other' && !sourceOther) err('source_other is required when source is other: say where the booking came from.')
  const isOta = !!source && OTA_SOURCES.includes(source)
  if (status === 'booking_site' && source && !isOta)
    err('status booking_site is only for Booking.com or LekkeSlaap bookings (source booking_com or lekkaslaap).')
  if (isOta && status && status !== 'booking_site' && status !== 'cancelled')
    warn(`A ${source} booking is normally status booking_site, because the site takes the payment.`)

  // Amounts
  const total = num(input.total_amount)
  // Payments: either the list of payments (each with its own date), or the older single
  // deposit_paid + pay_date, which is saved as one payment.
  const itemised = input.payments !== undefined && input.payments !== null
  const checkedPayments = itemised ? cleanPayments(input.payments) : { payments: [], errors: [] }
  for (const e of checkedPayments.errors) err(`payments: ${e}`)
  const fromPayments = itemised ? summarisePayments(checkedPayments.payments, 0) : null
  const givenDeposit = input.deposit_paid == null || input.deposit_paid === '' ? null : num(input.deposit_paid)
  if (fromPayments && givenDeposit != null && !Number.isNaN(givenDeposit) && givenDeposit !== fromPayments.depositPaid)
    err(`deposit_paid (R${givenDeposit}) doesn't match the payments, which add up to R${fromPayments.depositPaid}. Leave deposit_paid out; it follows from the payments.`)
  const deposit = fromPayments ? fromPayments.depositPaid : (givenDeposit ?? 0)
  const commission = num(input.commission_amount)
  if (total == null || Number.isNaN(total)) err('total_amount is required, in rand.')
  else if (total <= 0 && status !== 'cancelled') err('total_amount must be more than R0.')
  if (deposit == null || Number.isNaN(deposit) || deposit < 0) err('deposit_paid must be an amount in rand, 0 or more.')
  else if (total != null && !Number.isNaN(total) && deposit > total) err('deposit_paid can\'t be more than total_amount.')
  if (typeof input.vat_included !== 'boolean') err('vat_included is required: true if total_amount includes VAT.')
  if (commission != null && (Number.isNaN(commission) || commission < 0)) err('commission_amount must be an amount in rand, 0 or more.')
  if (isOta && status !== 'cancelled' && (commission == null || commission <= 0))
    err(`commission_amount is required for a ${source} booking: the site's commission incl VAT.`)
  if (!isOta && commission != null && commission > 0) warn('commission_amount is set on a booking that did not come from a booking site.')

  // Status must match the money
  const money = total != null && !Number.isNaN(total) && deposit != null && !Number.isNaN(deposit)
  if (money && status === 'unpaid_quoted' && deposit! > 0)
    err('status unpaid_quoted means nothing is paid, but deposit_paid is more than R0. Use deposit_paid or fully_paid.')
  if (money && status === 'deposit_paid' && (deposit! <= 0 || deposit! >= total!))
    err('status deposit_paid needs a deposit above R0 and below the total. A full payment is fully_paid.')
  if (money && status === 'fully_paid' && deposit !== total)
    err('status fully_paid needs deposit_paid equal to total_amount.')

  // Payment
  const paymentMethod = text(input.payment_method)
  const paid = status === 'deposit_paid' || status === 'fully_paid' || status === 'booking_site'
  if (paymentMethod && !(PAYMENT_METHODS as readonly string[]).includes(paymentMethod))
    err(`payment_method must be one of: ${PAYMENT_METHODS.join(', ')}.`)
  else if (!paymentMethod && paid) err(`payment_method is required for status ${status}: ${PAYMENT_METHODS.join(', ')}.`)
  else if (!paymentMethod && status === 'unpaid_quoted') warn('payment_method is still blank; fill it in when the guest pays.')

  const payDate = fromPayments
    ? fromPayments.payDate
    : input.pay_date == null || input.pay_date === '' ? null : input.pay_date
  if (fromPayments) {
    for (const p of checkedPayments.payments) if (p.paidOn > today) warn(`A payment is dated ${p.paidOn}, in the future.`)
  } else if (payDate != null && !isIsoDate(payDate)) err('pay_date must be a real date written YYYY-MM-DD.')
  else if (!payDate && (status === 'deposit_paid' || status === 'fully_paid')) err(`pay_date is required for status ${status}.`)
  else if (payDate && (payDate as string) > today) warn(`pay_date ${payDate} is in the future.`)
  const payments: BookingPayment[] = fromPayments
    ? checkedPayments.payments
    : deposit != null && !Number.isNaN(deposit) && deposit > 0
      ? [{ amount: deposit, paidOn: (isIsoDate(payDate) ? payDate : today), method: paymentMethod, note: null }]
      : []

  // Invoice
  const invoiceNumber = text(input.invoice_number)
  if (!invoiceNumber && status !== 'cancelled')
    warn(`invoice_number is blank. Give the invoice number, or "${NO_INVOICE}" for no invoice; the Hub flags it 2 days after check-out.`)

  const ok = errors.length === 0
  return {
    ok,
    errors,
    warnings,
    booking: ok
      ? {
          roomIds: chosen.map(r => r.id),
          guestName: guestName!,
          contact: contact!,
          idNumber,
          checkIn: checkIn as string,
          checkOut: checkOut as string,
          nights,
          adults: adults!,
          children: children as number,
          totalAmount: total!,
          depositPaid: deposit!,
          balanceDue: Math.round((total! - deposit!) * 100) / 100,
          vatIncluded: input.vat_included as boolean,
          commissionAmount: commission,
          status: status!,
          source: source!,
          sourceOther,
          paymentMethod,
          payDate: payDate as string | null,
          payments,
          invoiceNumber,
          specialRequests: text(input.special_requests),
          notes: text(input.notes),
        }
      : null,
  }
}
