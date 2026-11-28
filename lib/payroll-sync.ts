import { db, payrollRuns, payrollEntries, workers, attendanceDays, advances, publicHolidays } from '@/lib/db'
import { eq, and, between } from 'drizzle-orm'
import { calculatePayroll, defaultEntry, round2, ALPHEUS_MIN_MONTHLY, ALPHEUS_FLOOR_MIN_DAYS, SUNDAY_MULTIPLIER, PH_MULTIPLIER, type WorkerForPayroll } from '@/lib/payroll'
import { syncLoanDeductions } from '@/lib/loans'

export type RecalcResult =
  | { ok: true; grossPay: number; netPay: number }
  | { ok: false; status: number; error: string }

// Normalise a date value that may be a Date object or ISO/YYYY-MM-DD string → YYYY-MM-DD
const toDateStr = (v: unknown): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)

type SyncDay = {
  date: string; dayType: string; absent: boolean; absenceReason: string | null;
  hoursWorked: string | null; phDoubleConfirmed: boolean | null; hasRecord: boolean;
  amountOverride: string | null;
}

// What calculatePayroll pays for one present day of an hourly/daily worker (0 when the
// day isn't counted, e.g. an hourly Saturday with no hours). Mirrors the counting rules
// in the loop below and the rates in calculatePayroll — used to turn a typed-over day
// amount into an adjustment (override − standard).
function standardDayAmount(worker: WorkerForPayroll, d: SyncDay): number {
  const emp = worker.workerType === 'employee'
  if (worker.payStructure === 'hourly') {
    if ((d.dayType === 'saturday' || d.dayType === 'sunday') && d.hoursWorked === null) return 0
    const rate = parseFloat(worker.hourlyRate ?? '0')
    const hrs  = parseFloat(d.hoursWorked ?? worker.stdHoursPerDay ?? '0')
    if (d.dayType === 'sunday')         return hrs * rate * (emp ? SUNDAY_MULTIPLIER : d.phDoubleConfirmed ? 2 : 1)
    if (d.dayType === 'public_holiday') return d.phDoubleConfirmed ? (emp ? hrs * rate * PH_MULTIPLIER : 0) : hrs * rate
    return hrs * rate
  }
  if (worker.payStructure === 'daily') {
    if ((d.dayType === 'saturday' || d.dayType === 'sunday') && !d.hasRecord) return 0
    const rate = parseFloat(worker.dailyRate ?? '0')
    if (d.dayType === 'sunday')         return rate * (emp ? SUNDAY_MULTIPLIER : d.phDoubleConfirmed ? 2 : 1)
    if (d.dayType === 'public_holiday') return d.phDoubleConfirmed ? (emp ? rate * PH_MULTIPLIER : 0) : rate
    return rate
  }
  if (worker.payStructure === 'floor' && d.dayType === 'saturday') return parseFloat(worker.saturdayRate ?? '0')
  return 0
}

// A saved day's amount as shown on the attendance page: the typed-over amount if any
const dayAmount = (d: { amountOverride: string | null; calculatedAmount: string | null }) =>
  parseFloat(String(d.amountOverride ?? d.calculatedAmount ?? '0'))

// Recalculate a worker's payrollEntry from saved attendance + advances.
// Single source of truth — called from both the attendance-sync route and the
// staff-log review route so the two paths can never drift out of sync again.
export async function recalculatePayrollEntry(rid: number, wid: number): Promise<RecalcResult> {
  const [[run], [worker], savedDays, advRows, [entry]] = await Promise.all([
    db.select().from(payrollRuns).where(eq(payrollRuns.id, rid)),
    db.select().from(workers).where(eq(workers.id, wid)),
    db.select().from(attendanceDays).where(and(eq(attendanceDays.runId, rid), eq(attendanceDays.workerId, wid))),
    db.select().from(advances).where(and(eq(advances.runId, rid), eq(advances.workerId, wid))),
    db.select().from(payrollEntries).where(and(eq(payrollEntries.runId, rid), eq(payrollEntries.workerId, wid))),
  ])

  if (!run)    return { ok: false, status: 404, error: 'Run not found' }
  if (run.status === 'finalised') return { ok: false, status: 403, error: 'Run is finalised — attendance/advances can no longer change its numbers' }
  if (!worker) return { ok: false, status: 404, error: 'Worker not found' }
  if (!entry)  return { ok: false, status: 404, error: 'No payroll entry for this worker in this run' }

  // Build full period calendar — same logic as the attendance GET route
  // so that unsaved days (default: present, stdHoursPerDay) are included
  const holidays = await db.select().from(publicHolidays)
    .where(between(publicHolidays.date, run.periodStart, run.periodEnd))
  const holidayDates = new Set(holidays.map(h => toDateStr(h.date)))

  const allDays: SyncDay[] = []

  const periodStart = toDateStr(run.periodStart)
  const periodEnd   = toDateStr(run.periodEnd)

  for (let d = new Date(periodStart); d <= new Date(periodEnd); d.setUTCDate(d.getUTCDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0]
    const dow     = d.getUTCDay()
    const dayType = holidayDates.has(dateStr) ? 'public_holiday'
      : dow === 0 ? 'sunday'
      : dow === 6 ? 'saturday'
      : 'weekday'

    const saved = savedDays.find(s => toDateStr(s.date) === dateStr)
    allDays.push({
      date:               dateStr,
      dayType,
      absent:             saved?.absent ?? false,
      absenceReason:      saved?.absenceReason ?? null,
      hoursWorked:        saved?.hoursWorked ?? null,
      phDoubleConfirmed:  saved?.phDoubleConfirmed ?? null,
      hasRecord:          !!saved,
      amountOverride:     saved?.amountOverride ?? null,
    })
  }

  // Preserve all manually-entered values that are not rebuilt from attendance/advances
  const ei = defaultEntry()
  ei.bonus           = parseFloat(entry.bonus           ?? '0')
  ei.dayBonusOff     = entry.dayBonusOff
  ei.otherAdditions  = parseFloat(entry.otherAdditions  ?? '0')
  ei.otherDeductions = parseFloat(entry.otherDeductions ?? '0')
  // Staff loan instalments due on this run — adds any missing repayment rows first
  ei.loanDeduction   = await syncLoanDeductions(rid, wid)
  // Shop deductions and advances: rebuilt from advances table below.
  // If no advances rows exist for a given type, preserve the existing entry value
  // so manually-entered amounts survive a recalculate.
  const hasShopAdvances = advRows.some(a => a.advanceType === 'shop_deduction')
  const hasCashAdvances = advRows.some(a => a.advanceType === 'cash_advance')
  ei.shopDeductions = hasShopAdvances ? 0 : parseFloat(entry.shopDeductions ?? '0')
  ei.salaryAdvance  = hasCashAdvances ? 0 : parseFloat(entry.salaryAdvance  ?? '0')
  // Part-day deductions only ever come from advances rows
  ei.partDayDeductions = 0

  // Sum advances/shop deductions from the advances table now, before either the
  // floor (Alpheus fuel-log) or standard branch below uses ei.salaryAdvance/shopDeductions.
  for (const a of advRows) {
    const amt = parseFloat(a.amount ?? '0')
    if (a.advanceType === 'cash_advance')   ei.salaryAdvance  += amt
    if (a.advanceType === 'shop_deduction') ei.shopDeductions += amt
    if (a.advanceType === 'part_day')       ei.partDayDeductions += amt
  }

  // If any day was imported from a photo timesheet, that timesheet is the source of truth.
  // Only count explicitly saved days — unsaved days contribute 0 (not stdHoursPerDay default).
  const timesheetMode = savedDays.some(d => d.source === 'photo_timesheet')
  const savedDates    = new Set(savedDays.map(s => toDateStr(s.date)))

  for (const d of allDays) {
    // In timesheet mode, skip days not saved to DB — they were not on the timesheet
    if (timesheetMode && !savedDates.has(d.date)) continue

    // Typed-over day amount: pay the difference from the standard amount. Floor workers'
    // weekdays are covered by the floor and fuel-log days are summed directly below.
    if (!d.absent && d.amountOverride !== null) {
      const isFuelLog = savedDays.some(s => toDateStr(s.date) === d.date && typeof s.note === 'string' && s.note.startsWith('[Fuel]'))
      if (worker.payStructure !== 'floor' || (d.dayType === 'saturday' && !isFuelLog))
        ei.dayAdjustments += parseFloat(d.amountOverride) - standardDayAmount(worker, d)
    }

    if (d.absent) {
      if (d.absenceReason === 'unpaid')       ei.unpaidLeaveDays      += 1
      if (d.absenceReason === 'annual_leave') ei.annualLeaveDaysTaken += 1
      if (d.absenceReason === 'sick')         ei.sickLeaveDaysTaken   += 1
      continue
    }

    // Sundays aren't worked by default. Hourly: count only once hours are entered.
    // Daily: count once the day is ticked present (a saved row) — daily workers have
    // no hours box, so the old hours-only rule meant a daily Sunday could never be paid.
    if (d.dayType === 'sunday' && d.hoursWorked === null
        && !(worker.payStructure === 'daily' && d.hasRecord)) continue

    // Hourly workers aren't expected to work Saturdays by default — skip unless hours
    // were explicitly entered, so an unset Saturday contributes R0, not a full std day.
    if (worker.payStructure === 'hourly' && d.dayType === 'saturday' && d.hoursWorked === null) continue

    // Daily workers aren't expected to work Saturdays by default either — skip unless
    // an attendance row was actually saved for that date (explicit presence).
    if (worker.payStructure === 'daily' && d.dayType === 'saturday' && !d.hasRecord) continue

    if (worker.payStructure === 'hourly') {
      const hrs = parseFloat(d.hoursWorked ?? worker.stdHoursPerDay ?? '0')
      if      (d.dayType === 'saturday')       ei.saturdayHours += hrs
      // Sunday: BCEA s.16 premium (2x for employees) — kept out of ordinaryHours so
      // it isn't silently paid at 1x. Fixed 2026-09-05 after a real underpayment.
      else if (d.dayType === 'sunday') {
        ei.sundayHours += hrs
        if (d.phDoubleConfirmed) ei.sundayDoubleHours += hrs  // contractor Sunday marked "pay ×2"
      }
      else if (d.dayType === 'public_holiday') {
        // Only accumulate in phHours (×2) when user confirmed double pay
        if (d.phDoubleConfirmed) ei.phHours       += hrs
        else                     ei.ordinaryHours += hrs
      }
      else                                     ei.ordinaryHours += hrs

    } else if (worker.payStructure === 'daily') {
      if      (d.dayType === 'saturday')       ei.saturdayDays += 1
      // Sunday: BCEA s.16 premium (2x for employees) — previously unpaid entirely.
      // Fixed 2026-09-05 after a real underpayment was found on the hourly path.
      else if (d.dayType === 'sunday') {
        ei.sundayDays += 1
        if (d.phDoubleConfirmed) ei.sundayDoubleDays += 1  // contractor Sunday marked "pay ×2"
      }
      else if (d.dayType === 'public_holiday') {
        // Only pay double (BCEA s.18) once confirmed; otherwise normal day rate.
        if (d.phDoubleConfirmed) ei.phDays    += 1
        else                     ei.daysWorked += 1
      }
      else                                     ei.daysWorked   += 1

    } else if (worker.payStructure === 'floor') {
      // Only count Saturday top-up for non-fuel-log days.
      // Fuel-log Saturdays are already included in the fuelDays sum below.
      const savedDay = savedDays.find(s => toDateStr(s.date) === d.date)
      const isFuelLog = typeof savedDay?.note === 'string' && (savedDay.note as string).startsWith('[Fuel]')
      if (d.dayType === 'saturday' && !isFuelLog) ei.saturdayDays += 1
    }
  }

  // ── Alpheus: day-rate pay from fuel log ──────────────────────────────────────
  // If any saved day has a [Fuel] note, this is an Alpheus-style run.
  // Sum per-day calculatedAmounts and apply the R8000 monthly floor.
  const fuelDays = savedDays.filter(d => !d.absent && typeof d.note === 'string' && (d.note as string).startsWith('[Fuel]'))
  if (worker.payStructure === 'floor' && fuelDays.length > 0) {
    // Split fuel days into weekdays and Saturdays.
    // Exclude zero-amount days (e.g. orphaned records from deleted fuel-log entries).
    const fuelWeekdays  = fuelDays.filter(d => new Date(toDateStr(d.date) + 'T12:00:00Z').getUTCDay() !== 6 && dayAmount(d) > 0)
    const fuelSaturdays = fuelDays.filter(d => new Date(toDateStr(d.date) + 'T12:00:00Z').getUTCDay() === 6 && dayAmount(d) > 0)

    // Sum stored per-day amounts (set on import, correctly apportioned for partials)
    // (a typed-over amount replaces the imported one)
    const weekdayEarned  = round2(fuelWeekdays.reduce((s, d)  => s + dayAmount(d), 0))
    const saturdayEarned = round2(fuelSaturdays.reduce((s, d) => s + dayAmount(d), 0))

    // Floor applies to weekday portion only if effective days >= 20. Paid annual leave
    // days count as days worked (BCEA s21), so taking leave can't cost him the floor.
    const effectiveDays  = fuelWeekdays.length + fuelSaturdays.length + ei.annualLeaveDaysTaken
    const floorApplied   = effectiveDays >= ALPHEUS_FLOOR_MIN_DAYS && weekdayEarned < ALPHEUS_MIN_MONTHLY
    const weekdayGross   = floorApplied ? ALPHEUS_MIN_MONTHLY : weekdayEarned
    const grossOverride  = round2(weekdayGross + saturdayEarned)

    // saturdayPay stored separately for payslip transparency
    const saturdayPay = saturdayEarned

    const uifEmployee = worker.workerType === 'employee' ? Math.min(grossOverride * 0.01, 177.12) : 0
    const uifEmployer = uifEmployee
    const totalDeds   = ei.salaryAdvance + ei.shopDeductions + ei.partDayDeductions + ei.otherDeductions + ei.loanDeduction + uifEmployee
    const netPay      = round2(grossOverride - totalDeds)

    await db
      .update(payrollEntries)
      .set({
        daysWorked:           String(fuelWeekdays.length),
        saturdayDays:         String(fuelSaturdays.length),
        salaryAdvance:        String(ei.salaryAdvance),
        shopDeductions:       String(ei.shopDeductions),
        partDayDeductions:    String(ei.partDayDeductions),
        otherDeductions:      String(ei.otherDeductions),
        loanDeduction:        String(ei.loanDeduction),
        annualLeaveDaysTaken: String(ei.annualLeaveDaysTaken),
        sickLeaveDaysTaken:   String(ei.sickLeaveDaysTaken),
        leavePay:             '0',
        basicPay:             String(weekdayGross),
        saturdayPay:          String(saturdayPay),
        phPay:                '0',
        dayAdjustments:       '0',  // edited fuel-log days are already in the sums above
        dayBonusPay:          '0',
        grossPay:             String(grossOverride),
        uifEmployee:          String(uifEmployee),
        uifEmployer:          String(uifEmployer),
        netPay:               String(netPay),
        payeTaxableAmount:    null, // variable day-rate — annualising one month is not meaningful
      })
      .where(eq(payrollEntries.id, entry.id))

    return { ok: true, grossPay: grossOverride, netPay }
  }

  const calc = calculatePayroll(worker, ei)

  await db
    .update(payrollEntries)
    .set({
      ordinaryHours:        String(ei.ordinaryHours),
      saturdayHours:        String(ei.saturdayHours),
      sundayHours:          String(ei.sundayHours),
      phHours:              String(ei.phHours),
      daysWorked:           String(ei.daysWorked),
      saturdayDays:         String(ei.saturdayDays),
      sundayDays:           String(ei.sundayDays),
      salaryAdvance:        String(ei.salaryAdvance),
      shopDeductions:       String(ei.shopDeductions),
      partDayDeductions:    String(ei.partDayDeductions),
      otherDeductions:      String(ei.otherDeductions),
      loanDeduction:        String(ei.loanDeduction),
      annualLeaveDaysTaken: String(ei.annualLeaveDaysTaken),
      sickLeaveDaysTaken:   String(ei.sickLeaveDaysTaken),
      leavePay:             String(calc.leavePay),
      basicPay:             String(calc.basicPay),
      saturdayPay:          String(calc.saturdayPay),
      sundayPay:            String(calc.sundayPay),
      phPay:                String(calc.phPay),
      dayAdjustments:       String(round2(ei.dayAdjustments)),
      dayBonusPay:          String(calc.dayBonusPay),
      grossPay:             String(calc.grossPay),
      uifEmployee:          String(calc.uifEmployee),
      uifEmployer:          String(calc.uifEmployer),
      netPay:               String(calc.netPay),
      payeTaxableAmount:    calc.payeThresholdFlag ? String(calc.grossPay) : null,
    })
    .where(eq(payrollEntries.id, entry.id))

  return { ok: true, grossPay: calc.grossPay, netPay: calc.netPay }
}
