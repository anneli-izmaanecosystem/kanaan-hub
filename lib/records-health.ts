import { and, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm'
import {
  db, alpheusDays, attendanceDays, bookingRooms, bookings, entities, fuelAllocations, fuelFills,
  invoiceUploads, payrollRuns, rooms, staffLogEntries, workers,
} from '@/lib/db'
import { addDaysSA, todaySA } from '@/lib/date-sa'
import {
  BOOKING_LOOKAHEAD_DAYS, STALE_AFTER_DAYS, bookingNeedsAttention, workerGaps,
} from '@/lib/records-health-rules'

// The weekly records check: every Hub record that is still incomplete or still waiting
// to be processed, in one report. Read-only. Used by /api/records-health (Actions page)
// and the records_health MCP tool. What counts as a gap lives in lib/records-health-rules.ts.

const ITEM_LIMIT = 25

export type FieldItem = { id: number; date: string; text: string; href: string }
export type FieldCheck = {
  key: string
  label: string
  href: string
  count: number
  oldest: string | null
  items: FieldItem[]
}

export type RecordsHealth = Awaited<ReturnType<typeof recordsHealth>>

function fieldCheck(key: string, label: string, href: string, items: FieldItem[]): FieldCheck {
  const sorted = [...items].sort((a, b) => a.date.localeCompare(b.date))
  return { key, label, href, count: sorted.length, oldest: sorted[0]?.date ?? null, items: sorted.slice(0, ITEM_LIMIT) }
}

async function bookingSection(today: string) {
  // Only cancelled bookings are skipped in SQL; the window and the "already flagged"
  // rule are applied by bookingNeedsAttention so the page and this report agree.
  const rows = await db
    .select()
    .from(bookings)
    .where(and(ne(bookings.status, 'cancelled'), lte(bookings.checkIn, addDaysSA(today, BOOKING_LOOKAHEAD_DAYS))))
  const flagged = rows
    .map(b => ({ b, gaps: bookingNeedsAttention(b, today) }))
    .filter(r => r.gaps.length > 0)
    .sort((x, y) => x.b.checkIn.localeCompare(y.b.checkIn))

  const ids = flagged.map(r => r.b.id)
  const roomNames = new Map<number, string[]>()
  if (ids.length) {
    const links = await db
      .select({ bookingId: bookingRooms.bookingId, name: rooms.name })
      .from(bookingRooms)
      .innerJoin(rooms, eq(bookingRooms.roomId, rooms.id))
      .where(inArray(bookingRooms.bookingId, ids))
    for (const l of links) roomNames.set(l.bookingId, [...(roomNames.get(l.bookingId) ?? []), l.name])
  }

  return flagged.map(({ b, gaps }) => ({
    id: b.id,
    guest_name: b.guestName,
    rooms: roomNames.get(b.id) ?? [],
    check_in: b.checkIn,
    check_out: b.checkOut,
    status: b.status,
    gaps: gaps.map(g => g.label),
    gap_keys: gaps.map(g => g.key),
    href: `/dashboard/bookings/${b.id}`,
  }))
}

async function staffSection() {
  const rows = await db
    .select({ worker: workers, entityName: entities.name, entityTradingName: entities.tradingName })
    .from(workers)
    .innerJoin(entities, eq(workers.entityId, entities.id))
    .where(eq(workers.active, true))
  return rows
    .map(({ worker, entityName, entityTradingName }) => ({
      id: worker.id,
      name: worker.name,
      entity: entityTradingName || entityName,
      worker_type: worker.workerType,
      gaps: workerGaps(worker).map(g => g.label),
      href: '/dashboard/staff',
    }))
    .filter(w => w.gaps.length > 0)
    .sort((a, b) => a.entity.localeCompare(b.entity) || a.name.localeCompare(b.name))
}

async function fieldSection(today: string): Promise<FieldCheck[]> {
  const logCutoff = addDaysSA(today, -STALE_AFTER_DAYS.staffLog)
  const draftCutoff = addDaysSA(today, -STALE_AFTER_DAYS.draft)
  const inboxCutoff = addDaysSA(today, -STALE_AFTER_DAYS.inbox)

  const [logs, fills, days, inbox, holidays, offsite] = await Promise.all([
    db.select({ id: staffLogEntries.id, date: staffLogEntries.logDate, worker: staffLogEntries.workerName, type: staffLogEntries.logType })
      .from(staffLogEntries)
      .where(and(isNull(staffLogEntries.processedAt), lte(staffLogEntries.logDate, logCutoff))),
    db.select({ id: fuelFills.id, date: fuelFills.fillDate, driver: fuelFills.driverName, vehicle: fuelFills.vehicle })
      .from(fuelFills)
      .where(and(eq(fuelFills.status, 'draft'), lte(fuelFills.fillDate, draftCutoff))),
    db.select({ id: alpheusDays.id, date: alpheusDays.dayDate, type: alpheusDays.dayType })
      .from(alpheusDays)
      .where(and(eq(alpheusDays.status, 'draft'), lte(alpheusDays.dayDate, draftCutoff))),
    db.select({ id: invoiceUploads.id, createdAt: invoiceUploads.createdAt })
      .from(invoiceUploads)
      .where(and(eq(invoiceUploads.status, 'pending'), lte(invoiceUploads.createdAt, new Date(inboxCutoff + 'T23:59:59+02:00')))),
    db.select({ id: attendanceDays.id, date: attendanceDays.date, runId: attendanceDays.runId, workerId: workers.id, worker: workers.name })
      .from(attendanceDays)
      .innerJoin(workers, eq(attendanceDays.workerId, workers.id))
      .innerJoin(payrollRuns, eq(attendanceDays.runId, payrollRuns.id))
      .where(and(
        eq(attendanceDays.dayType, 'public_holiday'),
        eq(attendanceDays.absent, false),
        isNull(attendanceDays.phDoubleConfirmed),
        eq(payrollRuns.status, 'draft'),
      )),
    db.select({ id: fuelAllocations.id, date: fuelFills.fillDate, driver: fuelFills.driverName })
      .from(fuelAllocations)
      .innerJoin(fuelFills, eq(fuelAllocations.fillId, fuelFills.id))
      .where(and(
        eq(fuelAllocations.allocType, 'offsite'),
        or(isNull(fuelAllocations.clientName), sql`trim(${fuelAllocations.clientName}) = ''`),
        gte(fuelFills.fillDate, addDaysSA(today, -365)),
      )),
  ])

  const checks = [
    fieldCheck('staff_log', `Staff log entries not processed into payroll after ${STALE_AFTER_DAYS.staffLog} days`, '/dashboard/payroll',
      logs.map(l => ({ id: l.id, date: l.date, text: `${l.worker}: ${l.type.replace('_', ' ')}`, href: '/dashboard/payroll' }))),
    fieldCheck('fuel_fills', `Fuel fills still in draft after ${STALE_AFTER_DAYS.draft} days`, '/dashboard/fuel',
      fills.map(f => ({ id: f.id, date: f.date, text: `${f.driver}, ${f.vehicle}`, href: '/dashboard/fuel' }))),
    fieldCheck('alpheus_days', `TLB operator days still in draft after ${STALE_AFTER_DAYS.draft} days`, '/dashboard/fuel/alpheus',
      days.map(d => ({ id: d.id, date: d.date, text: d.type, href: '/dashboard/fuel/alpheus' }))),
    fieldCheck('invoice_inbox', `Invoice photos still pending after ${STALE_AFTER_DAYS.inbox} days`, '/dashboard/invoices-inbox',
      inbox.map(i => {
        const date = i.createdAt.toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' })
        return { id: i.id, date, text: 'Invoice photo', href: '/dashboard/invoices-inbox' }
      })),
    fieldCheck('public_holiday_pay', 'Public holiday double pay not yet confirmed (open payroll runs)', '/dashboard/payroll',
      holidays.map(h => ({ id: h.id, date: h.date, text: h.worker, href: `/dashboard/payroll/${h.runId}/attendance/${h.workerId}` }))),
    fieldCheck('offsite_fuel_client', 'Off-site fuel with no client name', '/dashboard/fuel/offsite',
      offsite.map(o => ({ id: o.id, date: o.date, text: o.driver, href: '/dashboard/fuel/offsite' }))),
  ]
  return checks.filter(c => c.count > 0)
}

/** Every incomplete or waiting record across bookings, staff and field capture. */
export async function recordsHealth() {
  const today = todaySA()
  const [bookingRows, staffRows, fieldRows] = await Promise.all([bookingSection(today), staffSection(), fieldSection(today)])
  return {
    as_of: today,
    summary: {
      bookings: bookingRows.length,
      staff: staffRows.length,
      field_records: fieldRows.reduce((s, c) => s + c.count, 0),
    },
    bookings: bookingRows,
    staff: staffRows,
    field_records: fieldRows,
  }
}
