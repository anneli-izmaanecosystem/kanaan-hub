import { timingSafeEqual } from 'crypto'
import {
  BudgetError, fuelUsage, getActuals, getPlan, listCashInputs, listMappings, lodgeIncome, payrollByWorker,
  saveReport, totalCashInputs, upsertActuals,
} from '@/lib/budget'
import { accountLines, balanceSheet, connectionStatus, profitAndLoss, QboError, query as qboQuery } from '@/lib/qbo'
import { BookingError, addBookingPayment, checkAvailability, createBooking, findBookings, getBooking, listRooms, updateBooking } from '@/lib/booking-tools'
import { BOOKING_SOURCES, BOOKING_STATUSES, PAYMENT_METHODS, NO_INVOICE } from '@/lib/booking-rules'
import { TripError, TRIP_PRESETS, createTrip, getTrip, listTrips, updateTrip } from '@/lib/trip-tools'

// A minimal MCP server (Streamable HTTP, stateless, JSON responses only) for the monthly
// budget agent, and for Claude to look up and enter guest bookings (the booking tools). Stateless means every POST stands alone: there is no session id and no
// SSE stream, which the spec allows and which suits a serverless function. Managed
// Agents connects with `Authorization: Bearer <MCP_API_TOKEN>` from its vault.

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const SERVER_INFO = { name: 'kanaan-hub', version: '1.3.0' }
const INSTRUCTIONS =
  'Kanaan Hub: cash-flow budget tracker for Kanaan Guest Farm (Simba Ventures), plus the Hub data ' +
  'the monthly budget run needs (gross payroll per worker, bowser fuel usage, cash inputs) and ' +
  'read-only QuickBooks Online (qbo_* tools: reports, account lines, queries; nothing can be changed ' +
  'in QuickBooks from here). Read list_mappings before mapping anything: it holds the rules the owner ' +
  'approved, keyed by QuickBooks account id. Amounts are ZAR. ' +
  'Guest bookings (the CRM): list_rooms, check_availability, find_bookings and get_booking read; create_booking, ' +
  'update_booking and add_booking_payment write, and refuse any booking that breaks the house rules, listing every problem. Every booking field ' +
  'is compulsory at Kanaan: fill them all, run with dry_run first, show the owner the booking and any warnings, then save. ' +
  'A booking can have several payments on different dates (deposit, then balance): each is kept with its own amount, date ' +
  'and method; record a new one with add_booking_payment. Extra charges (food and drinks, day trips, transfers) are kept apart ' +
  'from the room in extras (update_booking); totals.balance_owed is what the guest owes in all. ' +
  'Transfers (Dispatch board, the WhatsApp car service): list_trips and get_trip read; create_trip adds a transfer arranged ' +
  'outside the chat (phone, email) and update_trip changes one: flight number, flight time and notes on any trip, the rest only while a trip ' +
  'added by hand still waits for a driver. Both send nobody anything: ' +
  'the trip waits on the board until the owner allocates a driver there. Times are South African. Run with dry_run first, ' +
  'show the owner the trip, then save.'

export function checkMcpAuth(header: string | null): boolean {
  const expected = process.env.MCP_API_TOKEN
  if (!expected || !header?.startsWith('Bearer ')) return false
  const got = Buffer.from(header.slice(7))
  const want = Buffer.from(expected)
  return got.length === want.length && timingSafeEqual(got, want)
}

type Json = Record<string, unknown>
type Tool = {
  name: string
  title: string
  description: string
  inputSchema: Json
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean }
  run: (args: Json) => Promise<unknown>
}

const month = { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', description: "Month as 'YYYY-MM'" }
const date = (what: string) => ({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: `${what} as YYYY-MM-DD` })
const accountingMethod = { type: 'string', enum: ['Cash', 'Accrual'], default: 'Cash', description: 'Reporting basis; the budget is cash' }
const amounts = (what: string) => ({
  type: 'object',
  description: `${what} -> amount in rand (positive). null removes a figure.`,
  additionalProperties: { type: ['number', 'null'] },
})

export const TOOLS: Tool[] = [
  {
    name: 'get_budget_plan',
    title: 'Budget plan',
    description: 'The cash-flow budget: lines (key, label, section in/pay/fix/cap, monthly budget), capex items, capex allocation, opening balance and Wealth Plan targets.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: () => getPlan(),
  },
  {
    name: 'get_actuals',
    title: 'Recorded actuals',
    description: 'Actuals already recorded in the tracker, one entry per month (values by line key, capex by item key, bankEnd, note, status). Omit month for all months.',
    inputSchema: { type: 'object', properties: { month }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: a => getActuals(undefined, a.month as string | undefined),
  },
  {
    name: 'list_mappings',
    title: 'Approved mapping rules',
    description: 'The owner-approved rules for turning QuickBooks accounts, Hub workers and fuel into budget lines and capex items. Apply these; flag anything they do not cover instead of guessing.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: () => listMappings(),
  },
  {
    name: 'get_payroll',
    title: 'Gross payroll by worker',
    description: 'Gross pay per worker for payroll runs ending in the month (all Hub entities), the budget line each worker maps to, totals per line, draft runs and unmapped workers. Use gross, not net.',
    inputSchema: { type: 'object', properties: { month }, required: ['month'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: a => payrollByWorker(a.month as string),
  },
  {
    name: 'get_fuel_usage',
    title: 'Bowser fuel usage',
    description: 'Diesel drawn from the bowser in the month, by vehicle (litres and cost at the rate captured on each fill), plus bulk deliveries. TLB usage feeds tlbfuel; Bakkie/Hilux feeds diesel.',
    inputSchema: { type: 'object', properties: { month }, required: ['month'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: a => fuelUsage(a.month as string),
  },
  {
    name: 'get_lodge_income',
    title: 'Lodge income from the CRM',
    description: 'Lodge income for the month from Hub bookings (the CRM): non-cancelled stays checking in during the month, excl VAT, with unpaid quotes shown separately, OTA commission, and occupied room-nights for occupancy. This is the source of the lodge line.',
    inputSchema: { type: 'object', properties: { month }, required: ['month'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: a => lodgeIncome(a.month as string),
  },
  {
    name: 'get_cash_inputs',
    title: 'Cash inputs',
    description: 'Money in or out that never went through QuickBooks (Cash Input page), each tagged to a budget line or capex item, with totals per target. Add these to the month\'s QuickBooks figures.',
    inputSchema: { type: 'object', properties: { month }, required: ['month'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async a => {
      const rows = await listCashInputs(a.month as string)
      return { entries: rows, totals: totalCashInputs(rows)[a.month as string] ?? { values: {}, capex: {} } }
    },
  },
  {
    name: 'qbo_status',
    title: 'QuickBooks connection',
    description: 'Whether QuickBooks Online is connected, which company (confirm it is Simba Ventures / Kanaan Guest Farm before using any figures), and when the connection must be renewed.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: () => connectionStatus(),
  },
  {
    name: 'qbo_profit_and_loss',
    title: 'QuickBooks Profit and Loss',
    description: 'Profit and Loss for a date range, one column per month by default. Rows are flattened: kind Data/Header/Summary, label, id (the QuickBooks account id), path (parent sections) and values per column.',
    inputSchema: {
      type: 'object',
      properties: { start_date: date('First day'), end_date: date('Last day'), accounting_method: accountingMethod, by_month: { type: 'boolean', default: true } },
      required: ['start_date', 'end_date'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: a => profitAndLoss(a as Parameters<typeof profitAndLoss>[0]),
  },
  {
    name: 'qbo_balance_sheet',
    title: 'QuickBooks Balance Sheet',
    description: 'Balance Sheet with one column per month end by default (bank balances, loans, bond, advances, clearing accounts). Same flattened row shape as qbo_profit_and_loss.',
    inputSchema: {
      type: 'object',
      properties: { start_date: date('First day'), end_date: date('Last day'), accounting_method: accountingMethod, by_month: { type: 'boolean', default: true } },
      required: ['start_date', 'end_date'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: a => balanceSheet(a as Parameters<typeof balanceSheet>[0]),
  },
  {
    name: 'qbo_account_lines',
    title: 'QuickBooks account lines',
    description: 'Every posting to one account in the period (General Ledger): date, transaction type, number, name, memo, the other account, amount. Use it to see what sits in R&M, Supplies, Contractors and the like before mapping parts of it to capex.',
    inputSchema: {
      type: 'object',
      properties: { account_id: { type: 'string', description: 'QuickBooks account id' }, start_date: date('First day'), end_date: date('Last day'), accounting_method: accountingMethod },
      required: ['account_id', 'start_date', 'end_date'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: a => accountLines(a as Parameters<typeof accountLines>[0]),
  },
  {
    name: 'qbo_query',
    title: 'QuickBooks query',
    description: "Read QuickBooks records with its query language, SELECT only, e.g. \"SELECT * FROM JournalEntry WHERE TxnDate >= '2026-10-01' AND TxnDate <= '2026-10-31'\". Capped at 200 rows unless MAXRESULTS is given.",
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: a => qboQuery(a.query as string),
  },
  {
    name: 'save_report',
    title: 'Save the month report',
    description: "Store the month's budget report (Markdown) in the Hub, shown with the month on the Budget page. Replaces any earlier report for that month. Write it after write_actuals.",
    inputSchema: {
      type: 'object',
      properties: { month, report: { type: 'string', description: 'The report in Markdown' } },
      required: ['month', 'report'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    run: a => saveReport(a.month as string, a.report as string),
  },
  {
    name: 'write_actuals',
    title: 'Write a month of actuals',
    description:
      'Record actuals for one month. values are keyed by budget line key, capex by capex item key (see get_budget_plan); unknown keys are rejected. ' +
      'By default figures merge into what is stored; set replace=true to replace the month\'s values and capex wholesale. ' +
      "Set status 'provisional' while the month's books are incomplete. The 'capex' line is calculated from the capex items; " +
      'do not send it in values. Returns what changed.',
    inputSchema: {
      type: 'object',
      properties: {
        month,
        values: amounts('Budget line key'),
        capex: amounts('Capex item key'),
        bank_end: { type: ['number', 'null'], description: 'Bank and cash at month end' },
        note: { type: ['string', 'null'], description: 'Notes for the month: sources, gaps, open questions' },
        status: { type: 'string', enum: ['final', 'provisional'] },
        replace: { type: 'boolean', default: false },
      },
      required: ['month'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    run: a => upsertActuals({
      month: a.month as string,
      values: a.values as Record<string, number | null> | undefined,
      capex: a.capex as Record<string, number | null> | undefined,
      bankEnd: a.bank_end as number | null | undefined,
      note: a.note as string | null | undefined,
      status: a.status as 'final' | 'provisional' | undefined,
      replace: a.replace as boolean | undefined,
      source: 'agent',
      updatedBy: 'budget-agent (mcp)',
    }),
  },
]

const roomIds = { type: 'array', items: { type: 'integer' }, minItems: 1, description: 'Room ids from list_rooms; several for one party across rooms' }
const bookingFields = {
  room_ids: roomIds,
  guest_name: { type: 'string', description: 'Lead guest\'s full name' },
  contact: { type: 'string', description: 'Guest\'s phone number or email address' },
  id_number: { type: 'string', description: 'Guest\'s ID or passport number, if given' },
  check_in: date('Arrival date'),
  check_out: date('Departure date (after check_in)'),
  adults: { type: 'integer', minimum: 1 },
  children: { type: 'integer', minimum: 0, default: 0 },
  total_amount: { type: 'number', description: 'Total for the stay in rand' },
  deposit_paid: { type: 'number', default: 0, description: 'Paid so far in rand; equals total_amount when fully paid. Prefer payments, which keeps each payment\'s date; this is the sum of them' },
  vat_included: { type: 'boolean', description: 'Whether total_amount includes VAT' },
  commission_amount: { type: ['number', 'null'], description: 'Booking.com / LekkeSlaap commission incl VAT; required for those sources' },
  status: { type: 'string', enum: [...BOOKING_STATUSES], description: 'unpaid_quoted = nothing paid; deposit_paid = part paid; fully_paid; booking_site = Booking.com/LekkeSlaap took payment; cancelled' },
  source: { type: 'string', enum: [...BOOKING_SOURCES] },
  source_other: { type: ['string', 'null'], description: 'Where the booking came from, when source is other' },
  payment_method: { type: ['string', 'null'], enum: [...PAYMENT_METHODS, null] },
  pay_date: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Date paid, YYYY-MM-DD, with deposit_paid; required once anything is paid. With payments it is the latest payment\'s date' },
  payments: {
    type: 'array',
    description: 'Every payment received, each with its own date (e.g. a deposit, then the balance). Replaces the booking\'s payments; deposit_paid and pay_date follow from it',
    items: {
      type: 'object',
      properties: {
        amount: { type: 'number', exclusiveMinimum: 0, description: 'Rand' },
        paid_on: date('Date the money came in'),
        method: { type: ['string', 'null'], enum: [...PAYMENT_METHODS, null] },
        note: { type: ['string', 'null'] },
      },
      required: ['amount', 'paid_on'],
      additionalProperties: false,
    },
  },
  invoice_number: { type: ['string', 'null'], description: `Invoice number, or "${NO_INVOICE}" for no invoice` },
  special_requests: { type: ['string', 'null'] },
  notes: { type: ['string', 'null'], description: 'Internal notes' },
}
const dryRun = { type: 'boolean', default: false, description: 'Check everything and show what would be saved, without saving' }

// Extra charges beyond the room. Their own list, so total_amount, deposit_paid and
// balance_due keep meaning the room only.
const extrasField = {
  type: 'array',
  description:
    'Extra charges beyond the room: food and drinks, day trips, transfers. Replaces the booking\'s extras (send the full list; [] removes them). ' +
    'Food and drinks is Kanaan revenue. For a day trip or transfer only sto_received (Kanaan\'s commission) is revenue; the rest is owed to the vendor. ' +
    'Changing extras alone leaves the room fields as they are',
  items: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['food_drinks', 'day_trip', 'transfer'] },
      description: { type: 'string', description: 'e.g. Breakfast, Beer, Kruger day trip' },
      charge_date: date('Date of the charge'),
      amount: { type: 'number', exclusiveMinimum: 0, description: 'What the guest pays, rand' },
      vendor_name: { type: ['string', 'null'], description: 'Day trips and transfers: who runs it (required for those)' },
      vendor_vat_registered: { type: ['boolean', 'null'], description: 'Day trips and transfers: whether the vendor is VAT registered' },
      sto_received: { type: ['number', 'null'], minimum: 0, description: 'Day trips and transfers: the commission Kanaan keeps, rand (0 when passed through with none). Required for those' },
      paid_amount: { type: 'number', minimum: 0, default: 0, description: 'Paid by the guest towards this charge, rand' },
      paid_on: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Date paid, required once something is paid' },
      paid_method: { type: ['string', 'null'], enum: [...PAYMENT_METHODS, null] },
    },
    required: ['type', 'description', 'charge_date', 'amount'],
    additionalProperties: false,
  },
}

const BOOKING_TOOLS: Tool[] = [
  {
    name: 'list_rooms',
    title: 'Rooms and rates',
    description: 'The rooms in use (id, name, type, beds, capacity, rate and pricing mode) and joined-room combos. Use the ids in room_ids.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: () => listRooms(),
  },
  {
    name: 'check_availability',
    title: 'Room availability',
    description: 'Which rooms are free for a stay, and who holds the taken ones. Cancelled bookings don\'t count.',
    inputSchema: {
      type: 'object',
      properties: { check_in: date('Arrival date'), check_out: date('Departure date'), room_ids: { type: 'array', items: { type: 'integer' }, description: 'Only these rooms (default all)' } },
      required: ['check_in', 'check_out'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: a => checkAvailability(a as Parameters<typeof checkAvailability>[0]),
  },
  {
    name: 'find_bookings',
    title: 'Find bookings',
    description: 'Bookings overlapping a date range and/or matching a guest name or status, newest first, each with the fields the Hub flags as missing, its extra charges and its totals (room, food and drinks, trips and transfers, balance_owed). incomplete_only lists bookings still missing payment method, source or invoice.',
    inputSchema: {
      type: 'object',
      properties: {
        from: date('Stays ending on or after'), to: date('Stays starting on or before'),
        guest: { type: 'string', description: 'Part of the guest name' },
        status: { type: 'string', enum: [...BOOKING_STATUSES] },
        incomplete_only: { type: 'boolean', default: false },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: a => findBookings(a as Parameters<typeof findBookings>[0]),
  },
  {
    name: 'get_booking',
    title: 'One booking',
    description: 'One booking in full, with its rooms, missing fields, extra charges (food and drinks, day trips, transfers) and totals. totals.balance_owed is everything the guest still owes: the room balance plus unpaid extras.',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: a => getBooking(a.id as number),
  },
  {
    name: 'create_booking',
    title: 'Create a booking',
    description:
      'Save a new booking. Every field is checked against the house rules first: status must match the money ' +
      '(unpaid_quoted = no deposit, deposit_paid = part, fully_paid = deposit equals total), Booking.com/LekkeSlaap need commission, ' +
      'paid bookings need payment_method and pay_date, contact must be a phone or email, and the rooms must be free. ' +
      'Anything wrong is refused with the full list. Warnings (e.g. no invoice number yet) are returned with the saved booking.',
    inputSchema: {
      type: 'object',
      properties: { ...bookingFields, dry_run: dryRun },
      required: ['room_ids', 'guest_name', 'contact', 'check_in', 'check_out', 'adults', 'total_amount', 'vat_included', 'status', 'source'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    run: a => createBooking(a),
  },
  {
    name: 'update_booking',
    title: 'Change a booking',
    description:
      'Change fields on a booking (e.g. correct its payments, fill in an invoice number, move dates or rooms, cancel with status cancelled, record extras). ' +
      'The booking is checked as a whole after the change, so gaps on an older booking must be filled in the same call. ' +
      'Send only the fields that change.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        changes: { type: 'object', properties: { ...bookingFields, extras: extrasField }, additionalProperties: false },
        dry_run: dryRun,
      },
      required: ['id', 'changes'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    run: a => updateBooking(a as Parameters<typeof updateBooking>[0]),
  },
  {
    name: 'add_booking_payment',
    title: 'Record a payment on a booking',
    description:
      'Add one payment to a booking (a deposit, a part payment or the balance), keeping the earlier payments and their dates. ' +
      'The paid amount, balance and status follow: part paid = deposit_paid, all paid = fully_paid. Checked like update_booking.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        amount: { type: 'number', exclusiveMinimum: 0, description: 'Rand received' },
        paid_on: date('Date the money came in'),
        method: { type: ['string', 'null'], enum: [...PAYMENT_METHODS, null], description: 'Defaults to the booking\'s payment method' },
        note: { type: ['string', 'null'] },
        dry_run: dryRun,
      },
      required: ['id', 'amount', 'paid_on'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    run: a => addBookingPayment(a as Parameters<typeof addBookingPayment>[0]),
  },
]

TOOLS.push(...BOOKING_TOOLS)

const tripPlace = {
  type: 'string',
  description: `Where the car collects the guest (pickup) or takes them (drop): ${TRIP_PRESETS.join(', ')} (airport = Kruger Mpumalanga International Airport, MQP), or a place name such as a saved destination`,
}
const tripFields = {
  direction: { type: 'string', enum: ['pickup', 'drop'], description: 'pickup: collect the guest at the place and bring them to the farm. drop: take the guest from the farm to the place' },
  place: tripPlace,
  date: date('Day of the trip, South African time'),
  time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'HH:MM, 24-hour, South African time: when the car collects the guest (pickup), or leaves the farm (drop)' },
  guest_name: { type: 'string' },
  guest_phone: { type: 'string', description: 'The guest\'s phone, e.g. +27721184460: the driver calls it, and the guest is messaged on it once a driver is allocated' },
  room_label: { type: ['string', 'null'], description: 'Room, e.g. Room 4' },
  fare: { type: ['number', 'null'], minimum: 0, description: 'Rand. Leave out for the chat\'s tariff for the place' },
  flight_number: { type: ['string', 'null'], description: 'The guest\'s flight, e.g. FA 123; null clears it' },
  flight_at: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}T([01]\\d|2[0-3]):[0-5]\\d$', description: 'YYYY-MM-DDTHH:MM, South African time: when the flight lands (pickup) or leaves (drop); null clears it' },
  notes: { type: ['string', 'null'], description: 'The owner\'s notes, shown on the trip card, e.g. bags, how it was booked. Replaces any earlier notes (read them with get_trip first); null clears them. Nobody is sent them' },
  note: { type: 'string', description: 'Why, for the trip\'s history only (not shown on the card), e.g. "guest emailed a new flight"' },
}

const TRIP_TOOLS: Tool[] = [
  {
    name: 'list_trips',
    title: 'Transfers on the Dispatch board',
    description:
      'Transfers departing between two dates (South African time, both inclusive; default today), soonest first: ' +
      'direction, from and to, time, guest, room, phone, fare, flight, notes, status and driver. Cancelled, declined and no-show trips are left out unless include_finished.',
    inputSchema: {
      type: 'object',
      properties: { from: date('First day'), to: date('Last day'), include_finished: { type: 'boolean', default: false } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: a => listTrips(a as Parameters<typeof listTrips>[0]),
  },
  {
    name: 'get_trip',
    title: 'One transfer',
    description: 'One transfer in full, with its history.',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: a => getTrip(Number((a as { id: unknown }).id)),
  },
  {
    name: 'create_trip',
    title: 'Add a transfer',
    description:
      'Add a transfer arranged outside the WhatsApp chat (a guest who phoned or emailed). Nobody is messaged: it waits on the ' +
      'Dispatch board as Waiting on you, and allocating a driver there confirms it to the guest and briefs the driver. ' +
      'For an airport drop, time is when the car leaves the farm, not the flight time.',
    inputSchema: {
      type: 'object',
      properties: { ...tripFields, dry_run: dryRun },
      required: ['direction', 'place', 'date', 'time', 'guest_name', 'guest_phone'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    run: a => createTrip(a as Record<string, unknown>),
  },
  {
    name: 'update_trip',
    title: 'Correct a transfer',
    description:
      'Change a transfer; only the fields given change (date and time go together). flight_number, flight_at and notes change on any trip, ' +
      'chat bookings and trips with a driver included, and message nobody. The other fields change only on a trip added by hand that ' +
      'still waits for a driver; for anything else cancel it on the board and add it again.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        changes: { type: 'object', properties: tripFields, additionalProperties: false, minProperties: 1 },
        dry_run: dryRun,
      },
      required: ['id', 'changes'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    run: a => updateTrip(a as Parameters<typeof updateTrip>[0]),
  },
]

TOOLS.push(...TRIP_TOOLS)

export type RpcRequest = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Json }
type RpcResponse = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } }

const ok = (id: RpcRequest['id'], result: unknown): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, result })
const fail = (id: RpcRequest['id'], code: number, message: string): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

/** Handles one JSON-RPC message. Returns null for notifications (no reply is sent). */
export async function handleRpc(msg: RpcRequest): Promise<RpcResponse | null> {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg?.id, -32600, 'Invalid Request')
  const isNotification = msg.id === undefined
  if (isNotification) return null

  switch (msg.method) {
    case 'initialize': {
      const requested = String(msg.params?.protocolVersion ?? '')
      return ok(msg.id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return ok(msg.id, {})
    case 'tools/list':
      return ok(msg.id, { tools: TOOLS.map(({ run: _run, ...t }) => t) })
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === msg.params?.name)
      if (!tool) return fail(msg.id, -32602, `Unknown tool: ${String(msg.params?.name)}`)
      try {
        const result = await tool.run((msg.params?.arguments as Json) ?? {})
        return ok(msg.id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: Array.isArray(result) ? { items: result } : result,
          isError: false,
        })
      } catch (e) {
        // Input problems go back to the model as a tool error it can read and fix;
        // anything else is a server fault.
        if (e instanceof BudgetError || e instanceof QboError || e instanceof BookingError || e instanceof TripError) {
          return ok(msg.id, { content: [{ type: 'text', text: e.message }], isError: true })
        }
        console.error('[mcp] tool failed', tool.name, e)
        return ok(msg.id, { content: [{ type: 'text', text: `Internal error running ${tool.name}` }], isError: true })
      }
    }
    default:
      return fail(msg.id, -32601, `Method not found: ${msg.method}`)
  }
}
