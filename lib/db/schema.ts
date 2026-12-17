import {
  pgTable, serial, text, integer, numeric, boolean,
  timestamp, date, pgEnum, unique, jsonb,
} from 'drizzle-orm/pg-core'

// ── Unchanged enums ───────────────────────────────────────────────────────────
export const roomTypeEnum  = pgEnum('room_type',  ['premium', 'budget', 'dorm', 'camping'])
export const pricingModeEnum = pgEnum('pricing_mode', ['flat', 'per_pax'])
// Streamlined 2026-08: collapsed from 9 workflow/payment statuses down to a single
// payment-stage status, plus 'cancelled'. 'booking_site' marks a booking taken over an
// OTA (Booking.com / Lekkaslaap) where payment is handled externally.
export const bookingStatus = pgEnum('booking_status', [
  'booking_site', 'unpaid_quoted', 'deposit_paid', 'fully_paid', 'cancelled',
])
// Streamlined 2026-08: replaces the old free-text source field. 'other' pairs with
// bookings.sourceOther for a free-text value the front desk can enter.
export const bookingSourceEnum = pgEnum('booking_source', [
  'direct_walkin', 'booking_com', 'lekkaslaap', 'other',
])
export const payrollStatus = pgEnum('payroll_status', ['draft', 'finalised'])

// ── New enums ─────────────────────────────────────────────────────────────────
export const entityTypeEnum   = pgEnum('entity_type',   ['kanaan', 'plant_hire', 'investment_project'])
export const workerTypeEnum   = pgEnum('worker_type',   ['employee', 'contractor'])
export const payStructureEnum = pgEnum('pay_structure', ['hourly', 'daily', 'floor'])
export const dayTypeEnum      = pgEnum('day_type',      ['weekday', 'saturday', 'sunday', 'public_holiday'])
export const advanceTypeEnum  = pgEnum('advance_type',  ['cash_advance', 'shop_deduction', 'part_day'])
export const dataSourceEnum   = pgEnum('data_source',   ['whatsapp', 'photo_timesheet', 'manual'])
export const documentCategoryEnum = pgEnum('document_category', ['coida', 'uif', 'payroll', 'other'])

// ── Rooms & Bookings (unchanged) ──────────────────────────────────────────────
export const rooms = pgTable('rooms', {
  id:       serial('id').primaryKey(),
  name:     text('name').notNull(),
  type:     roomTypeEnum('type').notNull(),
  capacity: integer('capacity').notNull().default(2),
  // ratePp = standard/full nightly rate. Under pricing_mode 'per_pax' it is multiplied by
  // adult count (e.g. backpackers, joined-room combos); under 'flat' it is the flat room rate.
  ratePp:      numeric('rate_pp',   { precision: 10, scale: 2 }).notNull(),
  rateSolo:    numeric('rate_solo', { precision: 10, scale: 2 }), // discounted 1-pax rate, flat rooms only
  pricingMode: pricingModeEnum('pricing_mode').notNull().default('flat'),
  category:    text('category'), // display grouping for the pricelist, e.g. 'Premium (Self Catering)'
  bedConfig:   text('bed_config'), // e.g. '1 double, 2 twin'
  active:   boolean('active').notNull().default(true),
  icalUrl:  text('ical_url'), // Booking.com per-room calendar export URL, for availability sync
}, t => [unique().on(t.name)])

// Joined-room configurations that get their own pricing when booked together as a set
// (e.g. Room 3 + Room 6 combined into a 5-sleeper at a per-pax rate).
export const roomCombos = pgTable('room_combos', {
  id:          serial('id').primaryKey(),
  name:        text('name').notNull(),
  capacity:    integer('capacity').notNull(),
  rate:        numeric('rate', { precision: 10, scale: 2 }).notNull(),
  pricingMode: pricingModeEnum('pricing_mode').notNull().default('per_pax'),
  active:      boolean('active').notNull().default(true),
})

export const roomComboMembers = pgTable('room_combo_members', {
  id:      serial('id').primaryKey(),
  comboId: integer('combo_id').notNull().references(() => roomCombos.id, { onDelete: 'cascade' }),
  roomId:  integer('room_id').notNull().references(() => rooms.id, { onDelete: 'cascade' }),
}, t => [unique().on(t.comboId, t.roomId)])

export const bookings = pgTable('bookings', {
  id:              serial('id').primaryKey(),
  roomId:          integer('room_id').notNull().references(() => rooms.id), // primary/first room — kept for legacy single-room flows (iCal sync, invoices)
  guestName:       text('guest_name').notNull(),
  contact:         text('contact').notNull(),
  idNumber:        text('id_number'),
  checkIn:         date('check_in').notNull(),
  checkOut:        date('check_out').notNull(),
  adults:          integer('adults').notNull().default(1),
  children:        integer('children').notNull().default(0),
  nights:          integer('nights').notNull(),
  totalAmount:     numeric('total_amount',  { precision: 10, scale: 2 }).notNull(),
  depositPaid:     numeric('deposit_paid',  { precision: 10, scale: 2 }).notNull().default('0'),
  balanceDue:      numeric('balance_due',   { precision: 10, scale: 2 }).notNull(),
  vatIncluded:     boolean('vat_included').notNull().default(true), // whether totalAmount already includes VAT
  commissionAmount: numeric('commission_amount', { precision: 10, scale: 2 }), // OTA/booking-site commission, incl. VAT
  specialRequests: text('special_requests'),
  status:          bookingStatus('status').notNull().default('unpaid_quoted'),
  source:          bookingSourceEnum('source'),
  sourceOther:     text('source_other'), // free-text value when source = 'other'
  paymentMethod:   text('payment_method'),
  invoiceNumber:   text('invoice_number'),
  payDate:         date('pay_date'),
  notes:           text('notes'),
  externalId:      text('external_id'), // iCal UID, set for bookings imported from an external calendar (e.g. Booking.com)
  createdAt:       timestamp('created_at').notNull().defaultNow(),
  updatedAt:       timestamp('updated_at').notNull().defaultNow(),
}, t => [unique().on(t.externalId)])

// All rooms occupied by a booking, including its primary room — lets one booking span
// multiple rooms (e.g. a family taking Room 1 and Room 4 for the same stay).
export const bookingRooms = pgTable('booking_rooms', {
  id:        serial('id').primaryKey(),
  bookingId: integer('booking_id').notNull().references(() => bookings.id, { onDelete: 'cascade' }),
  roomId:    integer('room_id').notNull().references(() => rooms.id),
}, t => [unique().on(t.bookingId, t.roomId)])

// Each payment a guest makes towards a booking (a deposit, then the balance, often on
// different dates and by different methods). bookings.depositPaid, balanceDue and payDate
// are kept as the running summary of these rows: the sum, total minus the sum, and the
// latest payment date. lib/booking-payments.ts does the arithmetic.
export const bookingPayments = pgTable('booking_payments', {
  id:        serial('id').primaryKey(),
  bookingId: integer('booking_id').notNull().references(() => bookings.id, { onDelete: 'cascade' }),
  amount:    numeric('amount', { precision: 10, scale: 2 }).notNull(),
  paidOn:    date('paid_on').notNull(),
  method:    text('method'), // 'Card' | 'Cash' | 'EFT' | 'Online'
  note:      text('note'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// ── Entities (Kanaan / Plant Hire / Investment Project) ───────────────────────
export const entities = pgTable('entities', {
  id:             serial('id').primaryKey(),
  name:           text('name').notNull(),           // legal name
  tradingName:    text('trading_name'),
  registrationNo: text('registration_no'),
  uifRef:         text('uif_ref'),
  payeRef:        text('paye_ref'),
  coidRef:        text('coid_ref'),  // Compensation Fund (COIDA) registration number
  entityType:     entityTypeEnum('entity_type').notNull(),
  address:        text('address'),
  active:         boolean('active').notNull().default(true),
})

// ── Workers (replaces employees — covers all 3 entities) ──────────────────────
export const workers = pgTable('workers', {
  id:           serial('id').primaryKey(),
  entityId:     integer('entity_id').notNull().references(() => entities.id),
  name:         text('name').notNull(),
  idNumber:     text('id_number'),           // employees only; contractors informal
  bankAccount:  text('bank_account'),
  bankName:     text('bank_name'),
  workerType:   workerTypeEnum('worker_type').notNull(),
  payStructure: payStructureEnum('pay_structure').notNull(),

  // hourly (Flora, Lilian, Judith, Mathabo, Patrick, Bheki)
  hourlyRate:     numeric('hourly_rate',      { precision: 10, scale: 2 }),
  stdHoursPerDay: numeric('std_hours_per_day',{ precision: 4,  scale: 2 }), // 6.5 or 8

  // daily (Joseph, Zweli, Lucas, Walter)
  dailyRate: numeric('daily_rate', { precision: 10, scale: 2 }),

  // floor (Alpheus — R8 000 floor + R300/on-site Saturday)
  floorSalary:  numeric('floor_salary',  { precision: 10, scale: 2 }),
  saturdayRate: numeric('saturday_rate', { precision: 10, scale: 2 }),

  department: text('department'),
  position:   text('position'),
  startDate:  date('start_date'),
  active:     boolean('active').notNull().default(true),
  notes:      text('notes'),

  // Annual leave (employees only) — see lib/leave.ts.
  // 'hours': 1 hr leave per 17 hrs worked (BCEA s20(2)(c)); 'days': 1.25 days per month.
  // null = no leave accrual tracked for this worker.
  leaveMethod:      text('leave_method'),
  leaveStartDate:   date('leave_start_date'),
  hoursPerLeaveDay: numeric('hours_per_leave_day', { precision: 4, scale: 2 }).notNull().default('8'),
  // Rand value of one paid leave day, when it isn't the worker's current rate — e.g. leave
  // mostly earned before a pay increase. null = current rate.
  leaveDayRate:     numeric('leave_day_rate', { precision: 10, scale: 2 }),
  // Day-paid workers: a bonus per day worked on top of the normal day rate (dailyRate).
  // Shown as its own Bonus line on the payslip; leave pays at the normal rate only, and a
  // run can switch it off (payrollEntries.dayBonusOff) for quiet months. null = none.
  dayBonus:         numeric('day_bonus', { precision: 10, scale: 2 }),
})

// ── Worker aliases (WhatsApp informal name variants) ──────────────────────────
export const workerAliases = pgTable('worker_aliases', {
  id:       serial('id').primaryKey(),
  workerId: integer('worker_id').notNull().references(() => workers.id),
  alias:    text('alias').notNull(),   // e.g. 'Alfos', 'Florah', 'Lukas', 'Zwele', 'Patric'
})

// ── SA Public Holidays ────────────────────────────────────────────────────────
export const publicHolidays = pgTable('public_holidays', {
  id:   serial('id').primaryKey(),
  date: date('date').notNull().unique(),
  name: text('name').notNull(),
  year: integer('year').notNull(),
})

// ── Payroll runs (entity-scoped) ──────────────────────────────────────────────
export const payrollRuns = pgTable('payroll_runs', {
  id:          serial('id').primaryKey(),
  entityId:    integer('entity_id').notNull().references(() => entities.id),
  periodStart: date('period_start').notNull(),
  periodEnd:   date('period_end').notNull(),
  status:      payrollStatus('status').notNull().default('draft'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
})

// ── Attendance days (per worker, per day) ─────────────────────────────────────
export const attendanceDays = pgTable('attendance_days', {
  id:                serial('id').primaryKey(),
  workerId:          integer('worker_id').notNull().references(() => workers.id),
  runId:             integer('run_id').references(() => payrollRuns.id),
  date:              date('date').notNull(),
  dayType:           dayTypeEnum('day_type').notNull(),
  hoursWorked:       numeric('hours_worked',        { precision: 5, scale: 2 }),
  absent:            boolean('absent').notNull().default(false),
  absenceReason:     text('absence_reason'),         // 'sick' | 'annual_leave' | 'unpaid' | 'other'
  calculatedAmount:  numeric('calculated_amount',    { precision: 10, scale: 2 }),
  amountOverride:    numeric('amount_override',      { precision: 10, scale: 2 }), // typed over on the attendance page; null = standard
  phDoubleConfirmed: boolean('ph_double_confirmed'), // null=pending, true=pay double, false=normal
  source:            dataSourceEnum('source').notNull().default('manual'),
  note:              text('note'),
}, t => [unique('attendance_days_worker_run_date_unique').on(t.workerId, t.runId, t.date)])

// ── Advances & shop deductions (running ledger per worker) ────────────────────
export const advances = pgTable('advances', {
  id:          serial('id').primaryKey(),
  workerId:    integer('worker_id').notNull().references(() => workers.id),
  runId:       integer('run_id').references(() => payrollRuns.id),
  date:        date('date').notNull(),
  amount:      numeric('amount', { precision: 10, scale: 2 }).notNull(),
  advanceType: advanceTypeEnum('advance_type').notNull(),
  note:        text('note'),
  source:      dataSourceEnum('source').notNull().default('manual'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
})

// ── WhatsApp chat parse records ───────────────────────────────────────────────
export const whatsappParses = pgTable('whatsapp_parses', {
  id:            serial('id').primaryKey(),
  rawText:       text('raw_text').notNull(),
  parsedMonth:   text('parsed_month'),     // '2026-06'
  extractedJson: text('extracted_json'),   // JSON: [{date, workerName, event, amount}]
  confirmedAt:   timestamp('confirmed_at'),
  createdAt:     timestamp('created_at').notNull().defaultNow(),
})

// ── Timesheet photo uploads ───────────────────────────────────────────────────
export const timesheetUploads = pgTable('timesheet_uploads', {
  id:          serial('id').primaryKey(),
  workerId:    integer('worker_id').references(() => workers.id),
  imageUrl:    text('image_url'),
  ocrRaw:      text('ocr_raw'),
  parsedJson:  text('parsed_json'),  // JSON: [{date, hoursWorked, note}]
  confirmedAt: timestamp('confirmed_at'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
})

// ── Payroll entries ───────────────────────────────────────────────────────────
export const payrollEntries = pgTable('payroll_entries', {
  id:       serial('id').primaryKey(),
  runId:    integer('run_id').notNull().references(() => payrollRuns.id),
  workerId: integer('worker_id').notNull().references(() => workers.id),

  // hours / days worked
  ordinaryHours: numeric('ordinary_hours', { precision: 6, scale: 2 }).notNull().default('0'),
  saturdayHours: numeric('saturday_hours', { precision: 6, scale: 2 }).notNull().default('0'),
  sundayHours:   numeric('sunday_hours',   { precision: 6, scale: 2 }).notNull().default('0'),
  phHours:       numeric('ph_hours',       { precision: 6, scale: 2 }).notNull().default('0'),
  daysWorked:    numeric('days_worked',    { precision: 5, scale: 1 }).notNull().default('0'),
  saturdayDays:  numeric('saturday_days',  { precision: 4, scale: 1 }).notNull().default('0'),
  sundayDays:    numeric('sunday_days',    { precision: 4, scale: 1 }).notNull().default('0'),

  // earnings
  basicPay:       numeric('basic_pay',       { precision: 10, scale: 2 }).notNull().default('0'),
  saturdayPay:    numeric('saturday_pay',    { precision: 10, scale: 2 }).notNull().default('0'),
  sundayPay:      numeric('sunday_pay',      { precision: 10, scale: 2 }).notNull().default('0'), // BCEA s.16 — 2x for employees not ordinarily rostered on Sundays
  phPay:          numeric('ph_pay',          { precision: 10, scale: 2 }).notNull().default('0'),
  bonus:          numeric('bonus',           { precision: 10, scale: 2 }).notNull().default('0'),
  otherAdditions: numeric('other_additions', { precision: 10, scale: 2 }).notNull().default('0'),

  // deductions
  salaryAdvance:  numeric('salary_advance',  { precision: 10, scale: 2 }).notNull().default('0'),
  shopDeductions: numeric('shop_deductions', { precision: 10, scale: 2 }).notNull().default('0'),
  // Unworked share of a part-worked day (advances rows of type 'part_day')
  partDayDeductions: numeric('part_day_deductions', { precision: 10, scale: 2 }).notNull().default('0'),
  dayAdjustments: numeric('day_adjustments', { precision: 10, scale: 2 }).notNull().default('0'), // Σ (edited day amount − standard)
  dayBonusPay:    numeric('day_bonus_pay',   { precision: 10, scale: 2 }).notNull().default('0'), // days worked × workers.dayBonus
  dayBonusOff:    boolean('day_bonus_off').notNull().default(false), // this run reverts to the normal rate
  uifEmployee:    numeric('uif_employee',    { precision: 10, scale: 2 }).notNull().default('0'),
  uifEmployer:    numeric('uif_employer',    { precision: 10, scale: 2 }).notNull().default('0'),
  otherDeductions:numeric('other_deductions',{ precision: 10, scale: 2 }).notNull().default('0'),
  // Sum of this run's loan_repayments for the worker — see lib/loans.ts
  loanDeduction:  numeric('loan_deduction',  { precision: 10, scale: 2 }).notNull().default('0'),

  // totals
  grossPay: numeric('gross_pay', { precision: 10, scale: 2 }).notNull().default('0'),
  netPay:   numeric('net_pay',   { precision: 10, scale: 2 }).notNull().default('0'),

  // leave (employees only)
  annualLeaveDaysTaken: numeric('annual_leave_days_taken', { precision: 4, scale: 1 }).notNull().default('0'),
  sickLeaveDaysTaken:   numeric('sick_leave_days_taken',   { precision: 4, scale: 1 }).notNull().default('0'),
  // Paid annual leave (BCEA s21): normal pay for the leave hours/days taken
  leavePay:             numeric('leave_pay', { precision: 10, scale: 2 }).notNull().default('0'),

  // contractor invoice fields
  contractorInvoiceNo:   text('contractor_invoice_no'),
  engagementDescription: text('engagement_description'),

  // Alpheus TLB — placeholder until Fuel Recon module is built
  tlbReconSummary: text('tlb_recon_summary'), // JSON: {offSiteHours, clients, dieselLitres}

  // PAYE monitoring (Plant Hire / Alpheus)
  payeTaxableAmount: numeric('paye_taxable_amount', { precision: 10, scale: 2 }),

  // Setup: timesheet vs default hours
  usesTimesheet:     boolean('uses_timesheet').notNull().default(true),
  defaultHoursPerDay:  numeric('default_hours_per_day',  { precision: 4, scale: 2 }),
  defaultDaysInPeriod: integer('default_days_in_period'),
  defaultsApplied:   boolean('defaults_applied').notNull().default(false),

  notes: text('notes'),

  // Attendance sign-off
  markedReady:   boolean('marked_ready').notNull().default(false),
  markedReadyAt: timestamp('marked_ready_at'),
}, t => [unique('payroll_entries_run_worker_unique').on(t.runId, t.workerId)])

// ── Fuel logs (legacy stub — superseded by fuelFills below) ──────────────────
export const fuelLogs = pgTable('fuel_logs', {
  id:        serial('id').primaryKey(),
  logDate:   date('log_date').notNull(),
  vehicle:   text('vehicle').notNull(),
  openReading:  numeric('open_reading',  { precision: 10, scale: 2 }),
  closeReading: numeric('close_reading', { precision: 10, scale: 2 }),
  litres:    numeric('litres', { precision: 8, scale: 2 }).notNull(),
  purpose:   text('purpose'),
  notes:     text('notes'),
  createdBy: text('created_by'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// ── Fuel Log v2 ───────────────────────────────────────────────────────────────

export const fuelFillStatusEnum = pgEnum('fuel_fill_status', ['draft', 'final'])
export const fuelFillFlagEnum   = pgEnum('fuel_fill_flag',   ['ok', 'estimated', 'delivery', 'shortage'])
export const fuelAllocTypeEnum  = pgEnum('fuel_alloc_type',  ['onsite', 'offsite'])
export const alpheusDayTypeEnum = pgEnum('alpheus_day_type', ['onsite', 'offsite', 'partial'])
export const invoiceStatusEnum  = pgEnum('invoice_status',   ['unpaid', 'paid_cash', 'paid_eft', 'overdue'])

// Active R/litre rate is derived from the most recent fuel_purchases row.
// A fill's cost = fill.litres * fill.rate_per_litre (snapshotted at capture time).

export const fuelFills = pgTable('fuel_fills', {
  id:            serial('id').primaryKey(),
  fillDate:      date('fill_date').notNull(),
  driverId:      integer('driver_id').references(() => workers.id),   // nullable — allow unknown driver
  driverName:    text('driver_name').notNull(),                        // denormalised for quick display
  vehicle:       text('vehicle').notNull(),                            // 'TLB/JCB' | 'Pickup' | 'Bakkie' | 'Other'
  openReading:   numeric('open_reading',  { precision: 10, scale: 2 }),
  closeReading:  numeric('close_reading', { precision: 10, scale: 2 }),
  litres:        numeric('litres',        { precision: 8,  scale: 2 }).notNull(),
  isEstimated:   boolean('is_estimated').notNull().default(false),
  ratePerLitre:  numeric('rate_per_litre', { precision: 8, scale: 2 }).notNull(),
  photoUrl:      text('photo_url'),
  notes:         text('notes'),
  status:        fuelFillStatusEnum('status').notNull().default('draft'),
  flag:          fuelFillFlagEnum('flag').notNull().default('ok'),
  createdBy:     text('created_by'),
  createdAt:     timestamp('created_at').notNull().defaultNow(),
  updatedAt:     timestamp('updated_at').notNull().defaultNow(),
})

// One fill can be split across multiple allocations (on-site + off-site same day).
// litres across all allocations for a fill must sum to fill.litres.
// day_id links to alpheus_days when the match is confirmed (auto-match by date+driver).
export const fuelAllocations = pgTable('fuel_allocations', {
  id:          serial('id').primaryKey(),
  fillId:      integer('fill_id').notNull().references(() => fuelFills.id, { onDelete: 'cascade' }),
  dayId:       integer('day_id').references(() => alpheusDays.id),    // null until matched
  allocType:   fuelAllocTypeEnum('alloc_type').notNull(),
  clientName:  text('client_name'),    // required when offsite
  billingInfo: text('billing_info'),
  hoursWorked: numeric('hours_worked', { precision: 5, scale: 2 }),
  litres:      numeric('litres',       { precision: 8, scale: 2 }).notNull(),
  cost:        numeric('cost',         { precision: 10, scale: 2 }).notNull(), // litres * rate snapshotted
  notes:       text('notes'),
  paid:        boolean('paid').notNull().default(false), // per-job "cash received" flag, separate from the client invoice's own payment status
})

// Alpheus's working days — captured by manager.
// Matched to fuel fills where driverName = 'Alpheus' and fillDate is either dayDate
// or dayDate + 1 (he fills in the morning or evening, so the fill often lands the
// calendar day after the workday) — see lib/alpheus-match.ts.
export const alpheusDays = pgTable('alpheus_days', {
  id:          serial('id').primaryKey(),
  dayDate:     date('day_date').notNull(),
  dayType:     alpheusDayTypeEnum('day_type').notNull(),
  onsiteHours: numeric('onsite_hours', { precision: 5, scale: 2 }), // partial days: hours spent at Kanaan
  notes:       text('notes'),
  status:      fuelFillStatusEnum('status').notNull().default('draft'),  // reuse draft/final
  createdBy:   text('created_by'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
  updatedAt:   timestamp('updated_at').notNull().defaultNow(),
})

// Per-client blocks within an Alpheus day (a partial day can have multiple clients).
export const alpheusDayClients = pgTable('alpheus_day_clients', {
  id:          serial('id').primaryKey(),
  dayId:       integer('day_id').notNull().references(() => alpheusDays.id, { onDelete: 'cascade' }),
  clientName:  text('client_name').notNull(),
  billingInfo: text('billing_info'),
  hoursWorked: numeric('hours_worked', { precision: 5, scale: 2 }).notNull(),
})

// Bulk diesel deliveries — saving a row updates the active R/litre rate.
export const fuelPurchases = pgTable('fuel_purchases', {
  id:            serial('id').primaryKey(),
  purchaseDate:  date('purchase_date').notNull(),
  supplier:      text('supplier').notNull().default('Bosbok Gas Nelspruit'),
  invoiceNo:     text('invoice_no'),
  docketNo:      text('docket_no'),
  litres:        numeric('litres',          { precision: 10, scale: 2 }).notNull(),
  pricePerLitre: numeric('price_per_litre', { precision: 8,  scale: 2 }).notNull(),
  totalExclVat:  numeric('total_excl_vat',  { precision: 12, scale: 2 }).notNull(),
  vatRate:       numeric('vat_rate',        { precision: 5,  scale: 2 }).notNull().default('0'),
  totalInclVat:  numeric('total_incl_vat',  { precision: 12, scale: 2 }).notNull(),
  notes:         text('notes'),
  createdBy:     text('created_by'),
  createdAt:     timestamp('created_at').notNull().defaultNow(),
})

// Client invoices generated from off-site summary.
// Not synced to QBO — used for reference and payment tracking only.
export const fuelInvoices = pgTable('fuel_invoices', {
  id:             serial('id').primaryKey(),
  invoiceNumber:  text('invoice_number').notNull().unique(),  // auto: INV-YYYY-NNNN
  clientName:     text('client_name').notNull(),
  billingInfo:    text('billing_info'),
  periodStart:    date('period_start').notNull(),
  periodEnd:      date('period_end').notNull(),
  hours:          numeric('hours',          { precision: 6, scale: 2 }).notNull(),
  tlbRate:        numeric('tlb_rate',       { precision: 8, scale: 2 }).notNull(),
  labourExclVat:  numeric('labour_excl_vat',{ precision: 12, scale: 2 }).notNull(),
  dieselLitres:   numeric('diesel_litres',  { precision: 8, scale: 2 }).notNull(),
  dieselRate:     numeric('diesel_rate',    { precision: 8, scale: 2 }).notNull(),
  dieselCost:     numeric('diesel_cost',    { precision: 12, scale: 2 }).notNull(),
  vatRate:        numeric('vat_rate',       { precision: 5, scale: 2 }).notNull().default('15'), // 0 for cash
  vatAmount:      numeric('vat_amount',     { precision: 12, scale: 2 }).notNull(),
  totalDue:       numeric('total_due',      { precision: 12, scale: 2 }).notNull(),
  paymentStatus:  invoiceStatusEnum('payment_status').notNull().default('unpaid'),
  paidAt:         timestamp('paid_at'),
  paymentMethod:  text('payment_method'),   // 'cash' | 'eft'
  notes:          text('notes'),
  createdBy:      text('created_by'),
  createdAt:      timestamp('created_at').notNull().defaultNow(),
})

// ── Staff log (mobile freetext entries for payroll prep) ──────────────────────
export const staffLogTypeEnum = pgEnum('staff_log_type', [
  'hours', 'advance', 'shop_purchase', 'note',
])

export const staffLogEntries = pgTable('staff_log_entries', {
  id:          serial('id').primaryKey(),
  workerId:    integer('worker_id').references(() => workers.id),
  workerName:  text('worker_name').notNull(),
  logType:     staffLogTypeEnum('log_type').notNull().default('note'),
  logDate:     date('log_date').notNull(),
  message:     text('message').notNull(),
  amount:      numeric('amount', { precision: 10, scale: 2 }),
  createdBy:   text('created_by'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
  processedAt: timestamp('processed_at'),
})

// ── Leave balances (employees only) ──────────────────────────────────────────
export const leaveBalances = pgTable('leave_balances', {
  id:                serial('id').primaryKey(),
  workerId:          integer('worker_id').notNull().references(() => workers.id),
  year:              integer('year').notNull(),
  annualDaysAccrued: numeric('annual_days_accrued', { precision: 5, scale: 2 }).notNull().default('0'),
  annualDaysTaken:   numeric('annual_days_taken',   { precision: 5, scale: 2 }).notNull().default('0'),
  sickDaysTaken:     numeric('sick_days_taken',     { precision: 5, scale: 2 }).notNull().default('0'),
  toilHours:         numeric('toil_hours',           { precision: 6, scale: 2 }).notNull().default('0'),
})

// ── Annual leave ledger (one row per worker per month; replaces the Excel calculator) ──
// Rows with runId are written when that payroll run is finalised and removed when it is
// reopened. Rows without runId are history imported from the Excel calculator (to
// 30/09/2026) or manual entries (leave taken outside payroll, adjustments).
export const leaveLedger = pgTable('leave_ledger', {
  id:          serial('id').primaryKey(),
  workerId:    integer('worker_id').notNull().references(() => workers.id),
  runId:       integer('run_id').references(() => payrollRuns.id),
  month:       date('month').notNull(),            // first day of the payroll month
  source:      text('source'),                     // 'Run #29', 'Bank (est.)', 'Manual'
  hoursWorked: numeric('hours_worked', { precision: 7, scale: 2 }),
  earned:      numeric('earned', { precision: 9, scale: 4 }).notNull().default('0'),
  taken:       numeric('taken',  { precision: 9, scale: 4 }).notNull().default('0'),
  unit:        text('unit').notNull(),             // 'hrs' | 'days'
  status:      text('status').notNull().default('actual'), // 'actual' | 'estimate'
  note:        text('note'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
}, t => [unique('leave_ledger_worker_run_unique').on(t.workerId, t.runId)])

// ── Staff loans with a repayment plan ────────────────────────────────────────
// Balance = amount − Σ loan_repayments. A repayment with runId is the loan line on that
// run's payslip (payroll_entries.loanDeduction); one without runId was paid back directly.
export const staffLoans = pgTable('staff_loans', {
  id:                 serial('id').primaryKey(),
  workerId:           integer('worker_id').notNull().references(() => workers.id),
  issuedDate:         date('issued_date').notNull(),
  amount:             numeric('amount',     { precision: 10, scale: 2 }).notNull(),
  instalment:         numeric('instalment', { precision: 10, scale: 2 }).notNull(),
  firstDeductionDate: date('first_deduction_date').notNull(), // first run ending on/after this deducts
  reason:             text('reason'),
  status:             text('status').notNull().default('active'), // 'active' | 'cancelled'
  createdAt:          timestamp('created_at').notNull().defaultNow(),
})

export const loanRepayments = pgTable('loan_repayments', {
  id:        serial('id').primaryKey(),
  loanId:    integer('loan_id').notNull().references(() => staffLoans.id, { onDelete: 'cascade' }),
  runId:     integer('run_id').references(() => payrollRuns.id),
  date:      date('date').notNull(),
  amount:    numeric('amount', { precision: 10, scale: 2 }).notNull(),
  note:      text('note'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => [unique('loan_repayments_loan_run_unique').on(t.loanId, t.runId)])

// ── Invoice photo inbox (mobile: field capture of paper invoices) ────────────
export const invoiceUploadStatusEnum = pgEnum('invoice_upload_status', ['pending', 'processed'])

export const invoiceUploads = pgTable('invoice_uploads', {
  id:          serial('id').primaryKey(),
  imageUrl:    text('image_url').notNull(),
  note:        text('note'),
  status:      invoiceUploadStatusEnum('status').notNull().default('pending'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
  processedAt: timestamp('processed_at'),
})

// ── Compliance documents (COIDA / UIF certificates, filings, etc.) ───────────
// Actual filed/received paperwork — distinct from payrollEntries, which holds the
// numbers those documents are based on. Filed under an entity, optionally tagged
// with the period the document covers.
export const documents = pgTable('documents', {
  id:          serial('id').primaryKey(),
  entityId:    integer('entity_id').notNull().references(() => entities.id),
  category:    documentCategoryEnum('category').notNull().default('other'),
  title:       text('title').notNull(),
  periodLabel: text('period_label'),  // free text, e.g. 'Aug 2025 – Feb 2026' or 'FY2026'
  fileUrl:     text('file_url').notNull(),
  fileName:    text('file_name').notNull(),
  fileType:    text('file_type'),
  notes:       text('notes'),
  uploadedBy:  text('uploaded_by'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
})

// ── WhatsApp car booking ──────────────────────────────────────────────────────
// The guest books a car by chatting to the farm's WhatsApp number. Anneli allocates a
// driver, the driver marks each stage, and the fare is held before pickup and charged
// once both sides confirm arrival. See docs/kanaan-whatsapp-templates.xlsx for the
// message set these states drive.

export const tripDirectionEnum = pgEnum('trip_direction', ['pickup', 'drop'])

// One status per stage the conversation can rest in. Every transition is also written
// to tripEvents, so this column is the current state and that table is how it got here.
export const tripStatusEnum = pgEnum('trip_status', [
  'draft',           // guest still answering questions; nothing sent to Anneli yet
  'requested',       // waiting on Anneli to accept or decline
  'declined',        // no car free — nothing was ever held
  'allocated',       // driver assigned and confirmed to the guest
  'driver_en_route', // driver has set off
  'driver_waiting',  // driver at pickup, waiting for the guest to confirm
  'in_progress',     // guest on board
  'completed',       // both sides confirmed arrival, fare captured
  'cancelled',
  'no_show',         // driver waited, guest never appeared
])

export const waRoleEnum      = pgEnum('wa_role',      ['guest', 'ops', 'driver'])
export const waDirectionEnum = pgEnum('wa_direction', ['inbound', 'outbound'])
export const tripActorEnum   = pgEnum('trip_actor',   ['guest', 'ops', 'driver', 'system'])

export const drivers = pgTable('drivers', {
  id:      serial('id').primaryKey(),
  name:    text('name').notNull(),
  phone:   text('phone').notNull(),   // E.164, e.g. +27721184460 — the WhatsApp identity
  plate:   text('plate').notNull(),   // e.g. 'JHV 421 MP'
  vehicle: text('vehicle'),           // e.g. 'white Toyota Quantum'
  active:  boolean('active').notNull().default(true),
  // Distinct from `active`: active means "still drives for us", onDuty means "available
  // today". Only on-duty drivers appear in the allocation picker, which WhatsApp caps
  // at 10 rows.
  onDuty:  boolean('on_duty').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => [unique().on(t.phone)])

export const trips = pgTable('trips', {
  id:        serial('id').primaryKey(),
  ref:       text('ref').notNull(),   // 'KN-1187' — the reference quoted to all three parties
  direction: tripDirectionEnum('direction').notNull(),
  status:    tripStatusEnum('status').notNull().default('draft'),

  guestPhone: text('guest_phone').notNull(),  // E.164
  guestName:  text('guest_name'),
  // Guests answer with whatever they call their room ('Lodge 4', 'the second campsite'),
  // so the free text is authoritative and roomId is only set when it resolves to a room.
  roomLabel:  text('room_label'),
  roomId:     integer('room_id').references(() => rooms.id),
  bookingId:  integer('booking_id').references(() => bookings.id),

  placeName:  text('place_name'),     // as returned by the geocoder
  placeLat:   numeric('place_lat', { precision: 10, scale: 7 }),
  placeLng:   numeric('place_lng', { precision: 10, scale: 7 }),
  distanceKm: numeric('distance_km', { precision: 6, scale: 2 }),
  durationMin: integer('duration_min'),

  // Where the guest is collected when that is neither the farm nor `place` - a trip
  // between two other points (direction 'drop', to `place`). Null means the farm (drop)
  // or `place` itself (pickup), as before. distanceKm is then the drive between the two.
  pickupName: text('pickup_name'),
  pickupLat:  numeric('pickup_lat', { precision: 10, scale: 7 }),
  pickupLng:  numeric('pickup_lng', { precision: 10, scale: 7 }),

  scheduledAt: timestamp('scheduled_at'),  // when the guest wants to leave

  // For collecting a guest off a flight, and anything else the owner wants on the trip.
  // Kept apart from scheduledAt: the pickup can be a little after landing. Editable on any
  // trip, chat bookings and trips with a driver included, as they message nobody.
  flightNumber:    text('flight_number'),
  flightArrivesAt: timestamp('flight_arrives_at'),
  notes:           text('notes'),
  fare:        numeric('fare', { precision: 10, scale: 2 }),
  driverId:    integer('driver_id').references(() => drivers.id),

  // Stripe. The card is tokenised at booking, authorised (held) an hour before pickup
  // and captured once the trip closes — so a hold that is never captured is released,
  // never charged.
  stripeCustomerId:      text('stripe_customer_id'),
  stripePaymentMethodId: text('stripe_payment_method_id'),
  stripePaymentIntentId: text('stripe_payment_intent_id'),
  // Paystack, which is what is actually wired up. Nothing is taken at booking: when the
  // guest confirms the trip is complete they are sent a payment link for the fare, and
  // capturedAt is set once Paystack confirms it. The card_* columns are from an earlier
  // save-the-card design and are no longer written.
  cardAuthorizationCode: text('card_authorization_code'),
  cardEmail:             text('card_email'),
  cardLast4:             text('card_last4'),
  paymentRef:            text('payment_ref'),  // last Paystack payment link reference
  heldAt:      timestamp('held_at'),
  capturedAt:  timestamp('captured_at'),
  releasedAt:  timestamp('released_at'),

  cancelledAt: timestamp('cancelled_at'),
  completedAt: timestamp('completed_at'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
  updatedAt:   timestamp('updated_at').notNull().defaultNow(),
}, t => [unique().on(t.ref)])

// Append-only audit of how a trip reached its current status. Money moves on the back of
// these transitions, so "who said what, when" has to survive a disputed fare.
export const tripEvents = pgTable('trip_events', {
  id:     serial('id').primaryKey(),
  tripId: integer('trip_id').notNull().references(() => trips.id, { onDelete: 'cascade' }),
  actor:  tripActorEnum('actor').notNull(),
  event:  text('event').notNull(),   // 'driver_allocated', 'hold_placed', 'guest_confirmed_pickup'
  detail: text('detail'),            // JSON or free text
  at:     timestamp('at').notNull().defaultNow(),
})

// Where each phone number currently sits in the conversation. One row per number, not
// per trip: a guest part-way through booking has no trip yet, and `draft` holds the
// answers collected so far until there is a row to write them to.
export const waConversations = pgTable('wa_conversations', {
  id:     serial('id').primaryKey(),
  phone:  text('phone').notNull(),
  role:   waRoleEnum('role').notNull().default('guest'),
  step:   text('step').notNull(),    // 'awaiting_room', 'awaiting_place', 'idle'
  draft:  text('draft'),             // JSON of answers gathered so far
  tripId: integer('trip_id').references(() => trips.id),
  // Last inbound message from this number. The 24-hour service window is measured from
  // here, and it decides whether the next send may be free-form or must be a template.
  lastInboundAt: timestamp('last_inbound_at'),
  updatedAt:     timestamp('updated_at').notNull().defaultNow(),
}, t => [unique().on(t.phone)])

// Every message in and out. `waMessageId` is Meta's wamid and is what makes the webhook
// idempotent — Meta retries delivery, and a retry must not re-run the state machine.
export const waMessages = pgTable('wa_messages', {
  id:           serial('id').primaryKey(),
  waMessageId:  text('wa_message_id'),
  phone:        text('phone').notNull(),
  role:         waRoleEnum('role').notNull(),
  direction:    waDirectionEnum('direction').notNull(),
  kind:         text('kind').notNull(),     // 'text' | 'interactive' | 'template' | 'location'
  templateName: text('template_name'),      // set only for approved templates
  body:         text('body'),               // rendered text, for reading the thread back
  payload:      text('payload'),            // JSON actually sent or received
  tripId:       integer('trip_id').references(() => trips.id),
  createdAt:    timestamp('created_at').notNull().defaultNow(),
}, t => [unique().on(t.waMessageId)])

// Places guests ask for by name. Guests phrase the same destination a dozen ways
// ('phabeni', 'the gate', 'kruger gate'), so aliases are what the matcher searches and
// the admin keeps adding to as new phrasings turn up in the logs.
export const destinations = pgTable('destinations', {
  id:      serial('id').primaryKey(),
  name:    text('name').notNull(),          // quoted back to the guest to confirm
  aliases: text('aliases'),                 // comma-separated, lowercase
  lat:     numeric('lat', { precision: 10, scale: 7 }).notNull(),
  lng:     numeric('lng', { precision: 10, scale: 7 }).notNull(),
  // Overrides the per-km calculation. A run to the same gate costing the same every
  // time removes a whole class of "why is it different today" complaints.
  fixedFare: numeric('fixed_fare', { precision: 10, scale: 2 }),
  active:    boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => [unique().on(t.name)])

// Single-row table holding the tariff and the policy numbers. These were env vars, but
// they are decisions the owner changes — a fare rise should not need a deploy.
export const transferSettings = pgTable('transfer_settings', {
  id: serial('id').primaryKey(),

  // Per km on the whole round trip the car drives (no base fare), never below the minimum.
  farePerKm:   numeric('fare_per_km',  { precision: 10, scale: 2 }).notNull().default('11.75'),
  fareMinimum: numeric('fare_minimum', { precision: 10, scale: 2 }).notNull().default('150'),

  maxChatKm:       integer('max_chat_km').notNull().default(50),
  opsResponseMin:  integer('ops_response_min').notNull().default(15),
  noShowWaitMin:   integer('no_show_wait_min').notNull().default(12),
  holdBeforeMin:   integer('hold_before_min').notNull().default(60),
  driverNudgeMin:  integer('driver_nudge_min').notNull().default(25),

  // Undecided in the workbook. Until chargeNoShow is turned on, a hold on a guest who
  // never appeared is released rather than taken.
  chargeNoShow: boolean('charge_no_show').notNull().default(false),
  noShowFee:    numeric('no_show_fee', { precision: 10, scale: 2 }),

  // Outside these hours the bot takes no booking. Null means no restriction.
  serviceStart: text('service_start'),  // 'HH:MM' SAST
  serviceEnd:   text('service_end'),
  maxLeadDays:  integer('max_lead_days').notNull().default(60),

  opsWhatsapp: text('ops_whatsapp'),   // E.164 — where NEW REQUEST lands
  opsPhone:    text('ops_phone'),      // as quoted to guests
  // Second number chased when the first has not answered within opsResponseMin. Without
  // it a sleeping owner means the guest simply waits.
  opsEscalationWhatsapp: text('ops_escalation_whatsapp'),

  // The four per-trip status pings are informational. At ten trips a day that is forty
  // notifications the owner cannot act on, each one a billable template.
  muteOpsCommentary: boolean('mute_ops_commentary').notNull().default(false),

  // At the pickup the driver types how many passengers are getting in; more than this and
  // the ride cannot start.
  maxPassengers: integer('max_passengers').notNull().default(4),

  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

// ── Budget tracker (cash-flow budget vs actual) ───────────────────────────────
// Moved here from the claude.ai "Kanaan Budget Tracker" artifact (2026-11) so the
// monthly budget agent can read and write it through /api/mcp. Budgets and actuals are
// month-keyed maps ('YYYY-MM' -> rand), the same shape the artifact used, so a budget
// that spans a new set of months needs no schema change.

/** 'YYYY-MM' -> amount in rand. */
export type MonthAmounts = Record<string, number>

export const budgetSectionEnum = pgEnum('budget_section', ['in', 'pay', 'fix', 'cap'])

export const budgetPlans = pgTable('budget_plans', {
  id:              serial('id').primaryKey(),
  key:             text('key').notNull().unique(),          // 'kanaan'
  title:           text('title').notNull(),
  source:          text('source'),                          // the spreadsheet it came from
  months:          jsonb('months').$type<string[]>().notNull().default([]),
  cashMonths:      jsonb('cash_months').$type<string[]>().notNull().default([]),
  opening:         jsonb('opening').$type<MonthAmounts>().notNull().default({}),
  openingNote:     text('opening_note'),
  fx:              numeric('fx', { precision: 10, scale: 4 }),
  capexAllocation: jsonb('capex_allocation').$type<MonthAmounts>().notNull().default({}),
  // Wealth Plan link: occupancy targets, ADR, capacity, monthly contribution
  wealthPlan:      jsonb('wealth_plan').$type<Record<string, unknown>>().notNull().default({}),
  updatedAt:       timestamp('updated_at').notNull().defaultNow(),
})

export const budgetLines = pgTable('budget_lines', {
  id:      serial('id').primaryKey(),
  planId:  integer('plan_id').notNull().references(() => budgetPlans.id, { onDelete: 'cascade' }),
  key:     text('key').notNull(),                           // 'lodge', 'g250', 'tevele' …
  label:   text('label').notNull(),
  section: budgetSectionEnum('section').notNull(),          // in = cash in; the rest are cash out
  sort:    integer('sort').notNull().default(0),
  budget:  jsonb('budget').$type<MonthAmounts>().notNull().default({}),
}, t => [unique('budget_lines_plan_key_unique').on(t.planId, t.key)])

export const budgetCapexItems = pgTable('budget_capex_items', {
  id:       serial('id').primaryKey(),
  planId:   integer('plan_id').notNull().references(() => budgetPlans.id, { onDelete: 'cascade' }),
  key:      text('key').notNull(),                          // 'c5' … 'c24'
  label:    text('label').notNull(),
  category: text('category'),
  sort:     integer('sort').notNull().default(0),
  budget:   jsonb('budget').$type<MonthAmounts>().notNull().default({}),
}, t => [unique('budget_capex_items_plan_key_unique').on(t.planId, t.key)])

// One row per month. `values` is keyed by budget line key, `capex` by capex item key.
// status 'provisional' marks a month whose books are not complete yet.
export const budgetActuals = pgTable('budget_actuals', {
  id:        serial('id').primaryKey(),
  planId:    integer('plan_id').notNull().references(() => budgetPlans.id, { onDelete: 'cascade' }),
  month:     text('month').notNull(),                       // 'YYYY-MM'
  values:    jsonb('values').$type<MonthAmounts>().notNull().default({}),
  capex:     jsonb('capex').$type<MonthAmounts>().notNull().default({}),
  bankEnd:   numeric('bank_end', { precision: 14, scale: 2 }),
  note:      text('note'),
  status:    text('status').notNull().default('final'),   // 'final' | 'provisional'
  source:    text('source'),                                // 'manual' | 'agent' | 'import'
  report:    text('report'),                                // the budget agent's month report (Markdown)
  reportAt:  timestamp('report_at'),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, t => [unique('budget_actuals_plan_month_unique').on(t.planId, t.month)])

// The approved rules for turning source data into budget lines - the monthly agent
// reads these instead of re-deciding each month, and flags anything not covered.
// sourceSystem: 'qbo_account' (sourceRef = QBO account id), 'hub_worker' (worker name),
// 'hub_fuel' (vehicle), 'rule' (a free-text rule that spans several sources).
export const budgetMappings = pgTable('budget_mappings', {
  id:           serial('id').primaryKey(),
  planId:       integer('plan_id').notNull().references(() => budgetPlans.id, { onDelete: 'cascade' }),
  sourceSystem: text('source_system').notNull(),
  sourceRef:    text('source_ref').notNull(),
  sourceName:   text('source_name'),
  targetKind:   text('target_kind').notNull(),              // 'line' | 'capex' | 'exclude' | 'split'
  targetKey:    text('target_key'),                         // line/capex key; null for exclude/split
  rule:         text('rule'),                               // how, when it isn't a straight mapping
  active:       boolean('active').notNull().default(true),
  updatedAt:    timestamp('updated_at').notNull().defaultNow(),
}, t => [unique('budget_mappings_plan_source_unique').on(t.planId, t.sourceSystem, t.sourceRef)])

// Cash Input sheet: money in or out that never touches QuickBooks or the rest of the
// Hub - cash wages, a bowser fill paid personally, cash from a guest. Each entry is
// tagged to a budget line or capex item so the monthly run can add it to the actuals.
export const cashInputs = pgTable('cash_inputs', {
  id:          serial('id').primaryKey(),
  planId:      integer('plan_id').notNull().references(() => budgetPlans.id, { onDelete: 'cascade' }),
  entryDate:   date('entry_date').notNull(),
  description: text('description').notNull(),
  direction:   text('direction').notNull(),                // 'in' | 'out'
  amount:      numeric('amount', { precision: 12, scale: 2 }).notNull(), // always positive
  targetKind:  text('target_kind').notNull(),              // 'line' | 'capex'
  targetKey:   text('target_key').notNull(),
  paidBy:      text('paid_by').notNull().default('cash'),  // 'cash' | 'anneli' | 'matthew' | 'other'
  notes:       text('notes'),
  createdBy:   text('created_by'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
})

// ── QuickBooks Online connection (read-only use) ──────────────────────────────
// One row per connected QBO company. The budget agent reads QBO through /api/mcp,
// which uses these tokens; the Hub only ever sends GET requests to QBO. Tokens are
// encrypted at rest with QBO_TOKEN_KEY (lib/qbo.ts). Intuit rotates the refresh token
// on every refresh, so the latest one must always be written back.
export const qboConnections = pgTable('qbo_connections', {
  id:               serial('id').primaryKey(),
  realmId:          text('realm_id').notNull().unique(),
  companyName:      text('company_name'),
  accessToken:      text('access_token').notNull(),       // encrypted
  refreshToken:     text('refresh_token').notNull(),      // encrypted
  accessExpiresAt:  timestamp('access_expires_at').notNull(),
  refreshExpiresAt: timestamp('refresh_expires_at').notNull(),
  connectedBy:      text('connected_by'),
  connectedAt:      timestamp('connected_at').notNull().defaultNow(),
  updatedAt:        timestamp('updated_at').notNull().defaultNow(),
})

// ── Compliance calendar (SARS, CIPC and payroll deadlines per entity) ─────────
// A to-do list of filing deadlines, not a filing tool: nothing here talks to SARS or CIPC.
// The entity is free text (the six companies and the trust are listed in lib/compliance.ts)
// because these are legal entities, not the payroll entities in the `entities` table.
export const complianceStatusEnum = pgEnum('compliance_status', ['open', 'submitted', 'paid'])
export const complianceRecurrenceEnum = pgEnum('compliance_recurrence', ['none', 'monthly', 'bimonthly', 'yearly'])

export const complianceItems = pgTable('compliance_items', {
  id:         serial('id').primaryKey(),
  entity:     text('entity').notNull(),
  obligation: text('obligation').notNull(),
  period:     text('period'),            // e.g. 'Dec 2026', 'Year ended Feb 2026'
  dueDate:    date('due_date'),          // blank when not confirmed yet, never guessed
  status:     complianceStatusEnum('status').notNull().default('open'),
  handledBy:  text('handled_by'),
  notes:      text('notes'),
  recurrence: complianceRecurrenceEnum('recurrence').notNull().default('none'),
  // When false, the next item is made with a blank due date: SARS announces the date each
  // year (e.g. the trust ITR12T deadline), so copying this one forward would be a guess.
  nextDateKnown: boolean('next_date_known').notNull().default(true),
  // The day of the month a repeat falls due (31 = last day). The date itself can sit a few
  // days earlier when it was moved off a weekend or public holiday, so repeats work from this.
  dueDay:      integer('due_day'),
  nextItemId:  integer('next_item_id'),  // the repeat made when this one was ticked off
  completedOn: date('completed_on'),
  createdAt:   timestamp('created_at').notNull().defaultNow(),
  updatedAt:   timestamp('updated_at').notNull().defaultNow(),
})

// ── Extra charges on bookings ─────────────────────────────────────────────────
// What a guest owes beyond the room: food and drinks, and day trips and transfers booked
// through Kanaan. The room's own total_amount, deposit_paid and balance_due are untouched.
// For a day trip or transfer only sto_received (the commission Kanaan keeps) is Kanaan's
// revenue; the rest of the amount is owed to the vendor. lib/booking-extras.ts has the sums.
export const bookingExtraTypeEnum = pgEnum('booking_extra_type', ['food_drinks', 'day_trip', 'transfer'])

export const bookingExtras = pgTable('booking_extras', {
  id:          serial('id').primaryKey(),
  bookingId:   integer('booking_id').notNull().references(() => bookings.id, { onDelete: 'cascade' }),
  type:        bookingExtraTypeEnum('type').notNull(),
  description: text('description').notNull(),   // e.g. 'Breakfast', 'Kruger day trip'
  chargeDate:  date('charge_date').notNull(),
  amount:      numeric('amount', { precision: 10, scale: 2 }).notNull(), // what the guest pays
  // Day trips and transfers only:
  vendorName:          text('vendor_name'),
  vendorVatRegistered: boolean('vendor_vat_registered'),
  stoReceived:         numeric('sto_received', { precision: 10, scale: 2 }),
  // What the guest has paid towards this charge:
  paidAmount: numeric('paid_amount', { precision: 10, scale: 2 }).notNull().default('0'),
  paidOn:     date('paid_on'),
  paidMethod: text('paid_method'),
  createdAt:  timestamp('created_at').notNull().defaultNow(),
})
