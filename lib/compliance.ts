// Compliance calendar: the rules, with no database, so the page, the API routes and the
// CSV import all agree. lib/db/schema.ts has the table; app/api/compliance does the saving.

export const COMPLIANCE_ENTITIES = [
  'Simba Ventures (Kanaan Guest Farm)',
  'Maroi Boerdery BK',
  'Izmaan Property Developments',
  'Labour Link Software',
  'Maroi Vidyayatan Technologies',
  'AK Nel Legacy Trust',
  'Anneli (personal)',
] as const

export const COMPLIANCE_STATUSES = ['open', 'submitted', 'paid'] as const
export type ComplianceStatus = (typeof COMPLIANCE_STATUSES)[number]

export const RECURRENCES = ['none', 'monthly', 'bimonthly', 'yearly'] as const
export type Recurrence = (typeof RECURRENCES)[number]

export const RECURRENCE_LABELS: Record<Recurrence, string> = {
  none: 'Once', monthly: 'Monthly', bimonthly: 'Every 2 months', yearly: 'Yearly',
}
export const STATUS_LABELS: Record<ComplianceStatus, string> = {
  open: 'Open', submitted: 'Submitted', paid: 'Paid',
}

const MONTHS_BY_RECURRENCE: Record<Recurrence, number> = { none: 0, monthly: 1, bimonthly: 2, yearly: 12 }

/** An item as the page and the routes work with it. */
export type ComplianceItem = {
  id: number
  entity: string
  obligation: string
  period: string | null
  dueDate: string | null
  status: ComplianceStatus
  handledBy: string | null
  notes: string | null
  recurrence: Recurrence
  nextDateKnown: boolean
  /** The day of the month a repeat is due (31 = the last day); the date itself may sit earlier, moved off a weekend or holiday. */
  dueDay: number | null
  nextItemId: number | null
  completedOn: string | null
}

export type ComplianceInput = Omit<ComplianceItem, 'id' | 'nextItemId' | 'completedOn'>

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(v + 'T12:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

const lastDayOf = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate() // m is 1-12

/**
 * The date `months` later. A month-end date stays a month-end (31 Jan → 28 Feb → 31 Mar),
 * and a day that the target month lacks lands on its last day.
 */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const total = y * 12 + (m - 1) + months
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  const day = d === lastDayOf(y, m) ? lastDayOf(ny, nm) : Math.min(d, lastDayOf(ny, nm))
  return `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Easter Sunday (Gregorian), as YYYY-MM-DD. */
function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const shiftDays = (iso: string, days: number) => {
  const d = new Date(iso + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * South African public holidays in a year (Public Holidays Act): the fixed days, the Monday
 * after one that falls on a Sunday, Good Friday and Family Day. Once-off holidays the
 * President declares aren't known in advance and aren't included.
 */
export function publicHolidaysSA(y: number): Set<string> {
  const fixed = ['01-01', '03-21', '04-27', '05-01', '06-16', '08-09', '09-24', '12-16', '12-25', '12-26'].map(md => `${y}-${md}`)
  const days = new Set(fixed)
  for (const d of fixed) if (new Date(d + 'T12:00:00Z').getUTCDay() === 0) days.add(shiftDays(d, 1))
  const e = easter(y)
  days.add(shiftDays(e, -2)) // Good Friday
  days.add(shiftDays(e, 1))  // Family Day
  return days
}

/** The date itself if it is a business day, else the last business day before it (SARS's rule). */
export function businessDayOnOrBefore(iso: string): string {
  let d = iso
  for (;;) {
    const dow = new Date(d + 'T12:00:00Z').getUTCDay()
    if (dow !== 0 && dow !== 6 && !publicHolidaysSA(Number(d.slice(0, 4))).has(d)) return d
    d = shiftDays(d, -1)
  }
}

/** The day of the month a date stands for: its day, or 31 for the last day of the month. */
export function dueDayOf(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return d === lastDayOf(y, m) ? 31 : d
}

/** In the month `months` after `iso`'s month, the `dueDay` (31 = last day), moved back to a business day. */
export function nextDueDate(iso: string, months: number, dueDay: number): string {
  const [y, m] = iso.split('-').map(Number)
  const total = y * 12 + (m - 1) + months
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  const day = Math.min(dueDay, lastDayOf(ny, nm))
  return businessDayOnOrBefore(`${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The period label moved on by `months`: 'Dec 2026' → 'Jan 2027', 'Mar 2026 to Feb 2027'
 * → 'Mar 2027 to Feb 2028', '2027' → '2028' for a yearly item. A month written without a
 * year takes the year of the next dated month in the label ('Nov to Dec 2026'). Anything
 * it can't read is returned as it was, for Anneli to adjust.
 */
export function shiftPeriod(period: string | null, months: number): string | null {
  if (!period || months === 0) return period
  // A month (with its year, if written) or a year on its own.
  const tokenRe = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b\.?(?:\s+(\d{4}))?|\b((?:19|20)\d{2})\b/gi
  const tokens = [...period.matchAll(tokenRe)]
  const monthTokens = tokens.filter(t => t[1])
  if (!monthTokens.length && months % 12 !== 0) return period

  // A month written without a year takes the year of the next month that has one (or else
  // the previous one).
  const years: (number | null)[] = monthTokens.map(t => (t[2] ? Number(t[2]) : null))
  for (let i = years.length - 1, next: number | null = null; i >= 0; i--) {
    if (years[i] != null) next = years[i]
    else years[i] = next
  }
  for (let i = 0, prev: number | null = null; i < years.length; i++) {
    if (years[i] != null) prev = years[i]
    else years[i] = prev
  }

  let i = 0
  return period.replace(tokenRe, (all, mon?: string, yr?: string, bareYear?: string) => {
    if (bareYear) return months % 12 === 0 ? String(Number(bareYear) + months / 12) : all
    const idx = MONTH_NAMES.findIndex(n => n.toLowerCase() === mon!.slice(0, 3).toLowerCase())
    const year = years[i++]
    if (year == null) return MONTH_NAMES[(idx + (months % 12) + 12) % 12]
    const total = year * 12 + idx + months
    const name = MONTH_NAMES[total % 12]
    return yr ? `${name} ${Math.floor(total / 12)}` : name
  })
}

/** The item that follows `item` once it is ticked off, or null for a one-off. */
export function nextOccurrence(item: ComplianceInput): ComplianceInput | null {
  const months = MONTHS_BY_RECURRENCE[item.recurrence]
  if (!months) return null
  // Only the item's own fields carry over (not its id, completion or link to a repeat).
  return {
    entity: item.entity,
    obligation: item.obligation,
    handledBy: item.handledBy,
    notes: item.notes,
    recurrence: item.recurrence,
    nextDateKnown: item.nextDateKnown,
    dueDay: item.dueDay,
    status: 'open',
    period: shiftPeriod(item.period, months),
    dueDate: item.dueDate && item.nextDateKnown ? nextDueDate(item.dueDate, months, item.dueDay ?? dueDayOf(item.dueDate)) : null,
  }
}

export type Bucket = 'overdue' | 'this_month' | 'next_month' | 'later' | 'no_date' | 'done'

export const BUCKET_LABELS: Record<Bucket, string> = {
  overdue: 'Overdue',
  this_month: 'Due this month',
  next_month: 'Due next month',
  later: 'Later',
  no_date: 'Date not set yet',
  done: 'Done',
}

/** Which section of the page an item belongs in, on `today` (YYYY-MM-DD, Johannesburg). */
export function bucketOf(item: Pick<ComplianceItem, 'status' | 'dueDate'>, today: string): Bucket {
  if (item.status !== 'open') return 'done'
  if (!item.dueDate) return 'no_date'
  if (item.dueDate < today) return 'overdue'
  const thisMonth = today.slice(0, 7)
  const nextMonth = addMonths(thisMonth + '-01', 1).slice(0, 7)
  if (item.dueDate.slice(0, 7) === thisMonth) return 'this_month'
  if (item.dueDate.slice(0, 7) === nextMonth) return 'next_month'
  return 'later'
}

const text = (v: unknown): string | null => {
  if (v == null) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

/** Accepts '2027-01-07', '07/01/2027' or '7 Jan 2027'. Returns null for blank, undefined for unreadable. */
export function readDate(v: unknown): string | null | undefined {
  const s = text(v)
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isIsoDate(s) ? s : undefined
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/) // SA order: day/month/year
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
    return isIsoDate(iso) ? iso : undefined
  }
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/)
  if (m) {
    const idx = MONTH_NAMES.findIndex(n => n.toLowerCase() === m![2].toLowerCase())
    if (idx < 0) return undefined
    const iso = `${m[3]}-${String(idx + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`
    return isIsoDate(iso) ? iso : undefined
  }
  return undefined
}

/**
 * Checks one item as sent by the form, the API or a CSV row (camelCase or snake_case).
 * `partial` checks only the fields present, for an edit.
 */
export function cleanItem(raw: Record<string, unknown>, partial = false): { item: Partial<ComplianceInput>; errors: string[] } {
  const errors: string[] = []
  const item: Partial<ComplianceInput> = {}
  const has = (...keys: string[]) => keys.some(k => k in raw)
  const get = (...keys: string[]) => keys.map(k => raw[k]).find(v => v !== undefined)

  if (!partial || has('entity')) {
    const v = text(get('entity'))
    if (!v) errors.push('Entity is required.')
    else item.entity = v
  }
  if (!partial || has('obligation')) {
    const v = text(get('obligation'))
    if (!v) errors.push('Obligation is required.')
    else item.obligation = v
  }
  if (!partial || has('period')) item.period = text(get('period'))
  if (!partial || has('dueDate', 'due_date', 'due')) {
    const d = readDate(get('dueDate', 'due_date', 'due'))
    if (d === undefined) errors.push('The due date must be a real date (YYYY-MM-DD or DD/MM/YYYY), or left blank.')
    else item.dueDate = d
  }
  if (!partial || has('status')) {
    const v = (text(get('status')) ?? 'open').toLowerCase()
    if (!(COMPLIANCE_STATUSES as readonly string[]).includes(v)) errors.push(`Status must be one of ${COMPLIANCE_STATUSES.join(', ')}.`)
    else item.status = v as ComplianceStatus
  }
  if (!partial || has('handledBy', 'handled_by', 'who')) item.handledBy = text(get('handledBy', 'handled_by', 'who'))
  if (!partial || has('notes')) item.notes = text(get('notes'))
  if (!partial || has('recurrence', 'repeats')) {
    const v = (text(get('recurrence', 'repeats')) ?? 'none').toLowerCase().replace(/[\s-]/g, '')
    const alias: Record<string, Recurrence> = {
      none: 'none', once: 'none', no: 'none', monthly: 'monthly', bimonthly: 'bimonthly', every2months: 'bimonthly', yearly: 'yearly', annually: 'yearly', annual: 'yearly',
    }
    if (!alias[v]) errors.push('Repeats must be once, monthly, bimonthly or yearly.')
    else item.recurrence = alias[v]
  }
  if (!partial || has('dueDay', 'due_day')) {
    const raw = text(get('dueDay', 'due_day'))
    if (!raw) item.dueDay = item.dueDate ? dueDayOf(item.dueDate) : null
    else if (/^(last|end|month end|31)$/i.test(raw)) item.dueDay = 31
    else if (/^\d{1,2}$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 31) item.dueDay = Number(raw)
    else errors.push('The repeat day must be a day of the month (1 to 31) or "last".')
  }
  if (!partial || has('nextDateKnown', 'next_date_known')) {
    const v = get('nextDateKnown', 'next_date_known')
    item.nextDateKnown = v === undefined || v === null || v === '' ? true : !['false', 'no', '0'].includes(String(v).toLowerCase())
  }
  return { item, errors }
}

/** Splits CSV text into rows of cells (quotes, commas and line breaks in quotes handled). */
export function parseCsv(textIn: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const s = textIn.replace(/^﻿/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',' || c === ';') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some(x => x.trim() !== '')) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some(x => x.trim() !== '')) rows.push(row)
  return rows
}

export const CSV_COLUMNS = ['entity', 'obligation', 'period', 'due_date', 'status', 'handled_by', 'repeats', 'due_day', 'notes'] as const

/** CSV rows (with a header row naming the columns) turned into items, or the problems per line. */
export function itemsFromCsv(csv: string): { items: ComplianceInput[]; errors: string[] } {
  const rows = parseCsv(csv)
  if (rows.length < 2) return { items: [], errors: ['The CSV needs a header row and at least one item.'] }
  const header = rows[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'))
  if (!header.includes('entity') || !header.includes('obligation'))
    return { items: [], errors: [`The header row must name the columns, at least entity and obligation (all: ${CSV_COLUMNS.join(', ')}).`] }
  const items: ComplianceInput[] = []
  const errors: string[] = []
  rows.slice(1).forEach((cells, i) => {
    const raw: Record<string, unknown> = {}
    header.forEach((h, j) => { raw[h] = cells[j] })
    const { item, errors: e } = cleanItem(raw)
    if (e.length) errors.push(`Line ${i + 2}: ${e.join(' ')}`)
    else items.push(item as ComplianceInput)
  })
  return { items, errors }
}
