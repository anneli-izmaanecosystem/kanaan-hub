// Extra charges on a booking: food and drinks, day trips and transfers. Pure (no
// database) so the booking page, the API routes and the MCP tools all add them up the same
// way. lib/booking-extras-db.ts reads and writes them.
//
// Rules (Anneli, 16 Dec 2026):
//   - Food and drinks is Kanaan's own revenue.
//   - A day trip or transfer: only sto_received (the commission Kanaan keeps) is revenue.
//     The rest (amount less sto_received) is owed to the vendor and is not revenue.
//   - The guest owes the room balance plus whatever is unpaid on the extras.
// The room's total_amount, deposit_paid and balance_due are not changed by any of this.

import { PAYMENT_METHOD_OPTIONS } from '@/lib/booking-payments'

export const EXTRA_TYPES = ['food_drinks', 'day_trip', 'transfer'] as const
export type ExtraType = (typeof EXTRA_TYPES)[number]

export const EXTRA_TYPE_LABELS: Record<ExtraType, string> = {
  food_drinks: 'Food and drinks', day_trip: 'Day trip', transfer: 'Transfer',
}

export const isTripOrTransfer = (t: ExtraType) => t === 'day_trip' || t === 'transfer'

/** One extra charge as the Hub works with it: amounts in rand, dates YYYY-MM-DD. */
export type BookingExtra = {
  type: ExtraType
  description: string
  chargeDate: string
  amount: number
  vendorName: string | null
  vendorVatRegistered: boolean | null
  stoReceived: number | null
  paidAmount: number
  paidOn: string | null
  paidMethod: string | null
}

/** A stored row (numerics come back as strings). */
export type StoredExtra = {
  id: number
  bookingId: number
  type: ExtraType
  description: string
  chargeDate: string
  amount: string
  vendorName: string | null
  vendorVatRegistered: boolean | null
  stoReceived: string | null
  paidAmount: string
  paidOn: string | null
  paidMethod: string | null
}

export const round2 = (n: number) => Math.round(n * 100) / 100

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
const blank = (v: unknown) => v == null || String(v).trim() === ''
const money = (v: unknown) => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[R\s,]/g, '')))

/**
 * Checks a list of extras as sent by the form, a route or a tool. Accepts camelCase
 * (chargeDate) or snake_case (charge_date). A row left completely blank is dropped.
 */
export function cleanExtras(raw: unknown): { extras: BookingExtra[]; errors: string[] } {
  const errors: string[] = []
  if (raw == null) return { extras: [], errors }
  if (!Array.isArray(raw)) return { extras: [], errors: ['extras must be a list.'] }

  const extras: BookingExtra[] = []
  raw.forEach((row, i) => {
    if (row == null || typeof row !== 'object') { errors.push(`Extra ${i + 1} is not a charge.`); return }
    const r = row as Record<string, unknown>
    const get = (camel: string, snake: string) => (r[camel] !== undefined ? r[camel] : r[snake])
    const description = text(r.description)
    const rawAmount = r.amount
    const rawDate = get('chargeDate', 'charge_date')
    if (!description && blank(rawAmount) && blank(rawDate)) return

    const label = `Extra ${i + 1}${description ? ` (${description})` : ''}`
    const problems: string[] = []
    const type = text(r.type) as ExtraType | null
    if (!type || !EXTRA_TYPES.includes(type)) problems.push(`the type must be one of ${EXTRA_TYPES.join(', ')}`)
    if (!description) problems.push('a description is required')
    if (!isIsoDate(rawDate)) problems.push('the date is required, as a real date (YYYY-MM-DD)')
    const amount = money(rawAmount)
    if (blank(rawAmount) || !Number.isFinite(amount) || amount <= 0) problems.push('the amount charged must be more than R0')

    let vendorName: string | null = null
    let vendorVatRegistered: boolean | null = null
    let stoReceived: number | null = null
    if (type && isTripOrTransfer(type)) {
      vendorName = text(get('vendorName', 'vendor_name'))
      if (!vendorName) problems.push("the vendor's name is required for a day trip or transfer")
      const vat = get('vendorVatRegistered', 'vendor_vat_registered')
      vendorVatRegistered = vat === true || vat === 'true' || vat === 'yes'
      const rawSto = get('stoReceived', 'sto_received')
      stoReceived = blank(rawSto) ? NaN : money(rawSto)
      if (!Number.isFinite(stoReceived) || stoReceived < 0)
        problems.push('STO received is required for a day trip or transfer (R0 when the trip is passed through with no commission)')
      else if (Number.isFinite(amount) && stoReceived > amount) problems.push('STO received cannot be more than the amount charged')
    }

    const rawPaid = get('paidAmount', 'paid_amount')
    const paidAmount = blank(rawPaid) ? 0 : money(rawPaid)
    const paidOn = text(get('paidOn', 'paid_on'))
    const paidMethod = text(get('paidMethod', 'paid_method'))
    if (!Number.isFinite(paidAmount) || paidAmount < 0) problems.push('the amount paid must be R0 or more')
    else if (Number.isFinite(amount) && paidAmount > amount) problems.push('the amount paid cannot be more than the amount charged')
    if (paidAmount > 0 && !isIsoDate(paidOn)) problems.push('the date paid is required once something is paid')
    else if (paidOn && !isIsoDate(paidOn)) problems.push('the date paid must be a real date (YYYY-MM-DD)')
    if (paidMethod && !(PAYMENT_METHOD_OPTIONS as readonly string[]).includes(paidMethod))
      problems.push(`the payment method must be one of ${PAYMENT_METHOD_OPTIONS.join(', ')}`)

    if (problems.length) { errors.push(`${label}: ${problems.join('; ')}.`); return }
    extras.push({
      type: type!,
      description: description!,
      chargeDate: rawDate as string,
      amount: round2(amount),
      vendorName,
      vendorVatRegistered,
      stoReceived: stoReceived == null ? null : round2(stoReceived),
      paidAmount: round2(paidAmount),
      paidOn: paidAmount > 0 ? paidOn : null,
      paidMethod: paidAmount > 0 ? paidMethod : null,
    })
  })
  extras.sort((a, b) => a.chargeDate.localeCompare(b.chargeDate))
  return { extras, errors }
}

export function fromStoredExtra(e: StoredExtra): BookingExtra & { id: number } {
  return {
    id: e.id,
    type: e.type,
    description: e.description,
    chargeDate: e.chargeDate,
    amount: Number(e.amount),
    vendorName: e.vendorName,
    vendorVatRegistered: e.vendorVatRegistered,
    stoReceived: e.stoReceived == null ? null : Number(e.stoReceived),
    paidAmount: Number(e.paidAmount),
    paidOn: e.paidOn,
    paidMethod: e.paidMethod,
  }
}

/** What is owed to the vendor on a day trip or transfer: the amount less STO received. */
export const owedToVendor = (e: Pick<BookingExtra, 'type' | 'amount' | 'stoReceived'>) =>
  isTripOrTransfer(e.type) ? round2(e.amount - (e.stoReceived ?? 0)) : 0

type Part = { charged: number; paid: number; balance: number }

export type BookingTotals = {
  room: Part
  foodAndDrinks: Part
  tripsAndTransfers: Part & { stoReceived: number; owedToVendors: number }
  /** Everything the guest still owes: room balance plus unpaid extras. */
  balanceOwed: number
}

/** The booking's totals: the room as recorded, plus its extras. */
export function bookingTotals(
  room: { totalAmount: number | string; depositPaid: number | string; balanceDue: number | string },
  extras: Pick<BookingExtra, 'type' | 'amount' | 'paidAmount' | 'stoReceived'>[],
): BookingTotals {
  const part = (list: typeof extras): Part => {
    const charged = round2(list.reduce((s, e) => s + e.amount, 0))
    const paid = round2(list.reduce((s, e) => s + e.paidAmount, 0))
    return { charged, paid, balance: round2(charged - paid) }
  }
  const food = part(extras.filter(e => e.type === 'food_drinks'))
  const tripList = extras.filter(e => isTripOrTransfer(e.type))
  const trips = {
    ...part(tripList),
    stoReceived: round2(tripList.reduce((s, e) => s + (e.stoReceived ?? 0), 0)),
    owedToVendors: round2(tripList.reduce((s, e) => s + owedToVendor(e), 0)),
  }
  const roomPart = { charged: Number(room.totalAmount) || 0, paid: Number(room.depositPaid) || 0, balance: Number(room.balanceDue) || 0 }
  return {
    room: roomPart,
    foodAndDrinks: food,
    tripsAndTransfers: trips,
    balanceOwed: round2(roomPart.balance + food.balance + trips.balance),
  }
}

export type ReportLine = BookingExtra & { bookingId: number; guestName: string }

export type ExtrasReport = {
  month: string
  foodAndDrinksRevenue: number
  stoReceived: number
  vendors: { vendorName: string; vatRegistered: boolean; charged: number; stoReceived: number; owed: number; trips: number }[]
  owedToVendorsTotal: number
  lines: ReportLine[]
}

/** The month's figures from the extras charged in it (by charge date). Amounts as charged. */
export function extrasReport(month: string, lines: ReportLine[]): ExtrasReport {
  const inMonth = lines.filter(l => l.chargeDate.startsWith(month)).sort((a, b) => a.chargeDate.localeCompare(b.chargeDate))
  const vendors = new Map<string, ExtrasReport['vendors'][number]>()
  for (const l of inMonth) {
    if (!isTripOrTransfer(l.type)) continue
    const name = l.vendorName ?? 'Vendor not named'
    const v = vendors.get(name) ?? { vendorName: name, vatRegistered: !!l.vendorVatRegistered, charged: 0, stoReceived: 0, owed: 0, trips: 0 }
    v.charged = round2(v.charged + l.amount)
    v.stoReceived = round2(v.stoReceived + (l.stoReceived ?? 0))
    v.owed = round2(v.owed + owedToVendor(l))
    v.trips += 1
    v.vatRegistered = v.vatRegistered || !!l.vendorVatRegistered
    vendors.set(name, v)
  }
  const vendorList = [...vendors.values()].sort((a, b) => b.owed - a.owed)
  return {
    month,
    foodAndDrinksRevenue: round2(inMonth.filter(l => l.type === 'food_drinks').reduce((s, l) => s + l.amount, 0)),
    stoReceived: round2(inMonth.filter(l => isTripOrTransfer(l.type)).reduce((s, l) => s + (l.stoReceived ?? 0), 0)),
    vendors: vendorList,
    owedToVendorsTotal: round2(vendorList.reduce((s, v) => s + v.owed, 0)),
    lines: inMonth,
  }
}
