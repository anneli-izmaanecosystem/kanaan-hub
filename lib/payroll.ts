// ── Alpheus day-rate constants ────────────────────────────────────────────────
export const ALPHEUS_ONSITE_RATE   = 300   // R/day on-site at Kanaan
export const ALPHEUS_OFFSITE_RATE  = 500   // R/day off-site with client
export const ALPHEUS_MIN_MONTHLY   = 8000  // guaranteed floor for weekday portion
// Floor applies only when effective days (weekdays + Saturdays) reach this threshold.
// Allows e.g. 20 weekdays + 2 Saturdays in a 22-weekday month to still qualify.
export const ALPHEUS_FLOOR_MIN_DAYS = 20

export interface AlpheusDayInput {
  dayType:      'onsite' | 'offsite' | 'partial'
  onsiteHours:  string | null  // for partial days — hours at Kanaan
  offsiteHours: number         // sum of client hours (partial) or 0
  isSaturday?:  boolean        // Saturday days: paid at face value on top of weekday floor
}

export interface AlpheusSalaryResult {
  onsiteDays:       number
  offsiteDays:      number
  partialDays:      number
  saturdayDays:     number
  weekdayDaysWorked: number
  onsitePay:        number
  offsitePay:       number
  partialPay:       number
  saturdayEarned:   number
  weekdayEarned:    number
  subtotal:         number  // = weekdayEarned (kept for display compat)
  guaranteed:       number
  finalPay:         number  // weekday gross (floor if needed) + saturdayEarned
  floorApplied:     boolean
}

export function calculateAlpheusSalary(days: AlpheusDayInput[]): AlpheusSalaryResult {
  // Type totals (ALL days, including Saturday) — used for display counts
  let onsiteDays  = 0, offsiteDays  = 0, partialDays  = 0
  let onsitePay   = 0, offsitePay   = 0, partialPay   = 0
  // Weekday / Saturday split — used for floor logic
  let saturdayDays = 0, weekdayDaysWorked = 0
  let weekdayEarned = 0, saturdayEarned = 0

  for (const d of days) {
    let dayEarned = 0
    if (d.dayType === 'onsite') {
      dayEarned = ALPHEUS_ONSITE_RATE
      onsiteDays++; onsitePay += dayEarned
    } else if (d.dayType === 'offsite') {
      dayEarned = ALPHEUS_OFFSITE_RATE
      offsiteDays++; offsitePay += dayEarned
    } else {
      // partial — apportion by hours
      const onHrs  = parseFloat(d.onsiteHours ?? '0') || 0
      const offHrs = d.offsiteHours
      const total  = onHrs + offHrs
      if (total > 0) dayEarned = round2((onHrs / total) * ALPHEUS_ONSITE_RATE + (offHrs / total) * ALPHEUS_OFFSITE_RATE)
      partialDays++; partialPay += dayEarned
    }

    // Split weekday vs Saturday for floor calculation
    if (d.isSaturday) { saturdayDays++;      saturdayEarned += dayEarned }
    else              { weekdayDaysWorked++; weekdayEarned  += dayEarned }
  }

  saturdayEarned = round2(saturdayEarned)
  weekdayEarned  = round2(weekdayEarned)

  // Floor applies to weekday portion only. Saturday days count toward the
  // effective-days threshold so a long weekend still qualifies.
  const effectiveDays = weekdayDaysWorked + saturdayDays
  const floorApplied  = effectiveDays >= ALPHEUS_FLOOR_MIN_DAYS && weekdayEarned < ALPHEUS_MIN_MONTHLY
  const weekdayGross  = floorApplied ? ALPHEUS_MIN_MONTHLY : weekdayEarned

  const finalPay = round2(weekdayGross + saturdayEarned)
  const subtotal = weekdayEarned

  return {
    onsiteDays, offsiteDays, partialDays, saturdayDays, weekdayDaysWorked,
    onsitePay:  round2(onsitePay),
    offsitePay: round2(offsitePay),
    partialPay: round2(partialPay),
    saturdayEarned, weekdayEarned, subtotal,
    guaranteed: ALPHEUS_MIN_MONTHLY,
    finalPay, floorApplied,
  }
}

// SA BCEA compliance constants
const UIF_RATE = 0.01
const UIF_CAP  = 177.12  // 1% of R17,712 ceiling wage
const NMW_HOURLY = 30.23  // effective 1 March 2026
const PAYE_ANNUAL_THRESHOLD = 95750  // 2025/26 tax year

// Saturdays are paid at normal rate, not the BCEA s.10 1.5x premium — the farm
// keeps weekly hours within the 45h/week (3-month average) threshold so no
// overtime premium is owed; this is a deliberate policy, not an oversight.
// PH multiplier for employees (BCEA s.18)
export const PH_MULTIPLIER = 2.0
// Sunday multiplier for employees not ordinarily rostered on Sundays (BCEA s.16).
// Unlike Saturdays, this isn't covered by the 45h/week averaging argument above —
// confirmed 2026-09-05 after a real underpayment was found (attendance-page preview
// showed 2x, the persisted payroll calc silently paid 1x — see payroll-sync.ts).
export const SUNDAY_MULTIPLIER = 2.0

export type PayStructure = 'hourly' | 'daily' | 'floor'
export type WorkerType   = 'employee' | 'contractor'

export interface WorkerForPayroll {
  workerType:   WorkerType
  payStructure: PayStructure
  // hourly
  hourlyRate?:     string | null
  stdHoursPerDay?: string | null
  // daily
  dailyRate?: string | null
  // floor (Alpheus)
  floorSalary?:  string | null
  saturdayRate?: string | null
  // paid annual leave — hours one leave day is worth (hourly workers)
  hoursPerLeaveDay?: string | null
  // paid annual leave — fixed rand value per leave day, overriding the current rate
  leaveDayRate?: string | null
  // daily — bonus per day worked on top of dailyRate (not paid on leave days)
  dayBonus?: string | null
}

export interface EntryInput {
  // hours-based (hourly workers)
  ordinaryHours: number
  saturdayHours: number
  sundayHours:   number   // BCEA s.16 — employees only, paid at SUNDAY_MULTIPLIER
  sundayDoubleHours: number  // contractors: Sunday hours marked "pay ×2" (subset of sundayHours)
  phHours:       number   // public holiday hours — employee only, if confirmed double
  // days-based (daily & floor workers)
  daysWorked:    number
  saturdayDays:  number
  sundayDays:    number   // BCEA s.16 — employees only, paid at SUNDAY_MULTIPLIER
  sundayDoubleDays:  number  // contractors: Sundays marked "pay ×2" (subset of sundayDays)
  phDays:        number   // public holiday days — daily workers only, if confirmed double
  unpaidLeaveDays: number  // floor workers: days to deduct from floor
  // additions
  bonus:          number
  otherAdditions: number
  dayAdjustments: number   // Σ (edited day amount − standard) from attendance amount overrides
  dayBonusOff:    boolean  // this run pays the normal rate only (quiet months)
  // deductions
  salaryAdvance:   number
  shopDeductions:  number
  partDayDeductions: number  // unworked share of part-worked days ('part_day' advances)
  otherDeductions: number
  loanDeduction:   number   // Σ this run's staff-loan repayments (lib/loans.ts)
  // leave tracking
  annualLeaveDaysTaken: number
  sickLeaveDaysTaken:   number
}

export interface PayrollResult {
  basicPay:       number
  saturdayPay:    number
  sundayPay:      number
  phPay:          number
  leavePay:       number
  dayBonusPay:    number
  grossPay:       number
  uifEmployee:    number
  uifEmployer:    number
  netPay:         number
  // warnings
  belowNmw:           boolean
  payeThresholdFlag:  boolean  // gross × 12 > PAYE_ANNUAL_THRESHOLD
}

export function calculatePayroll(worker: WorkerForPayroll, entry: EntryInput): PayrollResult {
  const isEmployee   = worker.workerType === 'employee'
  let basicPay       = 0
  let saturdayPay    = 0
  let sundayPay      = 0
  let phPay          = 0

  if (worker.payStructure === 'hourly') {
    const rate = parseFloat(worker.hourlyRate ?? '0')
    basicPay    = entry.ordinaryHours * rate
    saturdayPay = entry.saturdayHours * rate   // normal rate — hours within 45h/week average
    // Sunday: double pay for employees (BCEA s.16); contractors are paid their normal
    // rate for a Sunday they actually worked (no BCEA premium, but not R0 either).
    // ... unless a contractor's Sunday was marked "pay ×2" on the attendance page.
    sundayPay = isEmployee ? entry.sundayHours * rate * SUNDAY_MULTIPLIER
                           : (entry.sundayHours + entry.sundayDoubleHours) * rate
    // PH: double pay for employees only, zero for contractors
    phPay = isEmployee ? entry.phHours * rate * PH_MULTIPLIER : 0

  } else if (worker.payStructure === 'daily') {
    const rate = parseFloat(worker.dailyRate ?? '0')
    basicPay    = entry.daysWorked    * rate
    saturdayPay = entry.saturdayDays  * rate  // flat day rate on Saturdays (per actual practice)
    // Sunday: double day rate for employees (BCEA s.16), normal day rate for contractors
    sundayPay = isEmployee ? entry.sundayDays * rate * SUNDAY_MULTIPLIER
                           : (entry.sundayDays + entry.sundayDoubleDays) * rate
    // PH: double day rate for employees once confirmed, zero for contractors (BCEA s.18)
    phPay = isEmployee ? entry.phDays * rate * PH_MULTIPLIER : 0

  } else if (worker.payStructure === 'floor') {
    // Floor absorbs all ordinary weekdays. Deduct unpaid leave at daily equivalent.
    const floor = parseFloat(worker.floorSalary ?? '0')
    const satR  = parseFloat(worker.saturdayRate ?? '0')
    // Use 21.67 as average working days/month for daily equivalent
    const dailyEquiv = floor / 21.67
    basicPay    = floor - entry.unpaidLeaveDays * dailyEquiv
    saturdayPay = entry.saturdayDays * satR
  }

  // Paid annual leave (BCEA s21): normal pay for the leave taken. Employees only; the
  // floor salary already covers a floor worker's leave days.
  let leavePay = 0
  const leaveDayRate = parseFloat(worker.leaveDayRate ?? '')
  if (isEmployee && entry.annualLeaveDaysTaken > 0 && worker.payStructure !== 'floor' && leaveDayRate > 0) {
    leavePay = entry.annualLeaveDaysTaken * leaveDayRate
  } else if (isEmployee && entry.annualLeaveDaysTaken > 0) {
    if (worker.payStructure === 'hourly') {
      const leaveHrs = parseFloat(worker.hoursPerLeaveDay ?? '') || parseFloat(worker.stdHoursPerDay ?? '') || 8
      leavePay = entry.annualLeaveDaysTaken * leaveHrs * parseFloat(worker.hourlyRate ?? '0')
    } else if (worker.payStructure === 'daily') {
      leavePay = entry.annualLeaveDaysTaken * parseFloat(worker.dailyRate ?? '0')
    }
  }

  // Day bonus: a flat amount per day worked (any day type) on top of the normal day rate.
  // Leave days don't earn it — leave is paid at the normal rate.
  const dayBonusPay = worker.payStructure === 'daily' && !entry.dayBonusOff
    ? (entry.daysWorked + entry.saturdayDays + entry.sundayDays + entry.phDays) * (parseFloat(worker.dayBonus ?? '') || 0)
    : 0

  const grossPay = basicPay + saturdayPay + sundayPay + phPay + leavePay + dayBonusPay + entry.bonus + entry.otherAdditions + entry.dayAdjustments

  // UIF: employees only, 1% each side, capped
  const uifEmployee = isEmployee ? Math.min(grossPay * UIF_RATE, UIF_CAP) : 0
  const uifEmployer = isEmployee ? Math.min(grossPay * UIF_RATE, UIF_CAP) : 0

  const netPay = grossPay - uifEmployee - entry.salaryAdvance - entry.shopDeductions - entry.partDayDeductions - entry.otherDeductions - entry.loanDeduction

  // NMW guard (hourly workers only)
  const effectiveHourly = worker.payStructure === 'hourly'
    ? parseFloat(worker.hourlyRate ?? '0')
    : 0
  const belowNmw = worker.payStructure === 'hourly' && effectiveHourly < NMW_HOURLY

  // PAYE threshold flag (annualised gross)
  const payeThresholdFlag = grossPay * 12 > PAYE_ANNUAL_THRESHOLD

  return {
    basicPay:            round2(basicPay),
    saturdayPay:         round2(saturdayPay),
    sundayPay:           round2(sundayPay),
    phPay:               round2(phPay),
    leavePay:            round2(leavePay),
    dayBonusPay:         round2(dayBonusPay),
    grossPay:            round2(grossPay),
    uifEmployee:         round2(uifEmployee),
    uifEmployer:         round2(uifEmployer),
    netPay:              round2(netPay),
    belowNmw,
    payeThresholdFlag,
  }
}

export function defaultEntry(): EntryInput {
  return {
    ordinaryHours:        0,
    saturdayHours:        0,
    sundayHours:          0,
    sundayDoubleHours:    0,
    phHours:              0,
    daysWorked:           0,
    saturdayDays:         0,
    sundayDays:           0,
    sundayDoubleDays:     0,
    phDays:               0,
    unpaidLeaveDays:      0,
    bonus:                0,
    otherAdditions:       0,
    dayAdjustments:       0,
    dayBonusOff:          false,
    salaryAdvance:        0,
    shopDeductions:       0,
    partDayDeductions:    0,
    otherDeductions:      0,
    loanDeduction:        0,
    annualLeaveDaysTaken: 0,
    sickLeaveDaysTaken:   0,
  }
}

export function round2(n: number) { return Math.round(n * 100) / 100 }
