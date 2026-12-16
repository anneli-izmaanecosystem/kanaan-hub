// BCEA monthly time record: the printable sheet staff sign each day. One A4
// landscape page per period, generated on request (never stored), as Word via
// `docx` here and as PDF via lib/timesheet-pdf.tsx. Both read the same layout
// numbers below so the two files print the same.

import {
  AlignmentType, BorderStyle, Document, HeightRule, Packer, PageOrientation, Paragraph,
  ShadingType, Table, TableCell, TableLayoutType, TableRow, TextRun, VerticalAlign, WidthType,
} from 'docx'
import { addDaysSA, currentMonthSA, monthEndDate } from '@/lib/date-sa'

export const GREEN = '1F4E3D'
export const WEEKEND = 'EDEDED'
export const EMPLOYER = 'Simba Ventures (Pty) Ltd t/a Kanaan Guest Farm'

// A custom period longer than this cannot be read at a legible row height.
export const MAX_DAYS = 35

export const COLUMNS = [
  'Date', 'Time Started', 'Meal Break Start', 'Meal Break End', 'Time Ended',
  'Ordinary Hours', 'Overtime Hours', 'Employee Signature', 'Supervisor Signature',
]
// Relative widths (twips at full width). Signature columns are the widest.
export const COLUMN_WIDTHS = [1090, 1440, 1440, 1440, 1440, 1440, 1440, 3120, 3120]

export const FOOTER =
  "Declaration: the employee's daily signature confirms the hours shown are a true reflection of hours worked; " +
  "the supervisor's signature confirms verification. Shaded rows are weekends. Kept per BCEA s31 " +
  '(record-keeping, 3-year retention). Ordinary hours ≤45/week (s9); overtime by agreement only, ≤10hrs/week, ' +
  'paid at 1.5x, or 2x on Sundays/public holidays unless normally worked (s10); meal interval ≥60 min after ' +
  '5 continuous hours, reducible to 30 min by written agreement (s14).'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export type Day = { iso: string; label: string; weekend: boolean }

export type Sheet = {
  title: string                  // "MONTHLY TIME RECORD — DECEMBER 2026"
  periodLabel: string            // value printed in the "Month" field
  fileBase: string               // "BCEA_Timesheet_December_2026"
  days: Day[]
  employeeName?: string
  jobTitle?: string
}

const isIso = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T12:00:00Z'))
const dayOf = (iso: string) => new Date(iso + 'T12:00:00Z')

export function monthName(ym: string) {
  return MONTHS[Number(ym.slice(5, 7)) - 1]
}

// The current month and the next two, by the farm's clock, not UTC.
export function rollingMonths(count = 3, from = currentMonthSA()): string[] {
  let [y, m] = from.split('-').map(Number)
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    if (++m > 12) { m = 1; y++ }
  }
  return out
}

function buildDays(start: string, end: string): Day[] {
  const crossesMonth = start.slice(0, 7) !== end.slice(0, 7)
  const days: Day[] = []
  for (let iso = start; iso <= end; iso = addDaysSA(iso, 1)) {
    const d = dayOf(iso)
    const dd = iso.slice(8, 10)
    const dow = DOW[d.getUTCDay()]
    days.push({
      iso,
      // "01 Tue" within a month; "31 Aug Mon" when the period spans months.
      label: crossesMonth ? `${dd} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${dow}` : `${dd} ${dow}`,
      weekend: d.getUTCDay() === 0 || d.getUTCDay() === 6,
    })
  }
  return days
}

export function monthSheet(ym: string): Sheet {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new Error('Month must look like 2026-12')
  const name = monthName(ym)
  const year = ym.slice(0, 4)
  return {
    title: `MONTHLY TIME RECORD — ${name.toUpperCase()} ${year}`,
    periodLabel: `${name} ${year}`,
    fileBase: `BCEA_Timesheet_${name}_${year}`,
    days: buildDays(`${ym}-01`, monthEndDate(ym)),
  }
}

function shortDate(iso: string, withYear: boolean) {
  const d = dayOf(iso)
  return `${iso.slice(8, 10)} ${MONTHS[d.getUTCMonth()].slice(0, 3)}${withYear ? ' ' + iso.slice(0, 4) : ''}`
}

export function periodSheet(start: string, end: string): Sheet {
  if (!isIso(start) || !isIso(end)) throw new Error('Start and end must be dates like 2026-08-31')
  if (end < start) throw new Error('End date is before start date')
  const days = buildDays(start, end)
  if (days.length > MAX_DAYS) throw new Error(`A custom period can be at most ${MAX_DAYS} days`)
  const sameYear = start.slice(0, 4) === end.slice(0, 4)
  const range = `${shortDate(start, !sameYear)} – ${shortDate(end, true)}`
  return {
    title: `MONTHLY TIME RECORD — ${range.toUpperCase()}`,
    periodLabel: range,
    fileBase: `BCEA_Timesheet_${start}_to_${end}`,
    days,
  }
}

export function withEmployee(sheet: Sheet, name?: string | null, jobTitle?: string | null): Sheet {
  if (!name) return sheet
  const safe = name.trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')
  return { ...sheet, employeeName: name.trim(), jobTitle: jobTitle?.trim() || undefined, fileBase: `${sheet.fileBase}_${safe}` }
}

export function fieldRows(sheet: Sheet): [string, string][][] {
  return [
    [['Employer / Business', EMPLOYER], ['Employee full name', sheet.employeeName ?? ''], ['ID / Employee no.', '']],
    [['Job title / occupation', sheet.jobTitle ?? ''], ['Agreed ordinary hrs/wk', ''], ['Month', sheet.periodLabel]],
  ]
}

// ── Layout, in points, shared by Word and PDF ──────────────────────────────
// A4 landscape is 841.9 x 595.3 pt. Margins: 0.25 in top/bottom, 0.3 in sides.
export const PAGE = { marginY: 18, marginX: 21.6 }
const USABLE_H = 595.3 - 2 * PAGE.marginY
// Everything that is not a day row: title, field block, gaps, header row, footer,
// plus slack so Word's and LibreOffice's line metrics never push onto page 2.
const FIXED_H = 21 + 30 + 6 + 20 + 30 + 18
export const HEADER_ROW_H = 20
export const FIELD_ROW_H = 15
// Rows fill the page, so short months get roomier rows; capped at 18 pt.
export function rowHeight(nRows: number) {
  return Math.min(18, Math.floor(((USABLE_H - FIXED_H) / nRows) * 10) / 10)
}
// Field block column widths (twips): label, value x 3.
export const FIELD_WIDTHS = [1750, 3950, 1900, 3350, 1500, 3520]
export const TABLE_W = COLUMN_WIDTHS.reduce((a, b) => a + b, 0) // 15970 twips = 11.09 in

// ── Word ────────────────────────────────────────────────────────────────────
const tw = (pt: number) => Math.round(pt * 20)
const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
const noBorders = { top: none, bottom: none, left: none, right: none }
const thin = { style: BorderStyle.SINGLE, size: 4, color: '808080' }
const grid = { top: thin, bottom: thin, left: thin, right: thin }

function cellPara(text: string, opts: { bold?: boolean; color?: string; size?: number; center?: boolean } = {}) {
  return new Paragraph({
    alignment: opts.center ? AlignmentType.CENTER : AlignmentType.LEFT,
    spacing: { before: 0, after: 0 },
    children: [new TextRun({ text, bold: opts.bold, color: opts.color, size: opts.size ?? 15 })],
  })
}

function fieldTable(sheet: Sheet) {
  const underline = { ...none, bottom: { style: BorderStyle.SINGLE, size: 6, color: '000000' } }
  return new Table({
    layout: TableLayoutType.FIXED,
    width: { size: TABLE_W, type: WidthType.DXA },
    columnWidths: FIELD_WIDTHS,
    borders: { ...noBorders, insideHorizontal: none, insideVertical: none },
    rows: fieldRows(sheet).map(row => new TableRow({
      height: { value: tw(FIELD_ROW_H), rule: HeightRule.EXACT },
      children: row.flatMap(([label, value], i) => [
        new TableCell({
          width: { size: FIELD_WIDTHS[i * 2], type: WidthType.DXA },
          borders: noBorders, verticalAlign: VerticalAlign.BOTTOM,
          margins: { left: i === 0 ? 0 : 200, right: 60, top: 0, bottom: 0 },
          children: [cellPara(label, { bold: true, size: 16 })],
        }),
        new TableCell({
          width: { size: FIELD_WIDTHS[i * 2 + 1], type: WidthType.DXA },
          borders: underline, verticalAlign: VerticalAlign.BOTTOM,
          margins: { left: 40, right: 200, top: 0, bottom: 0 },
          children: [cellPara(value, { size: 16 })],
        }),
      ]),
    })),
  })
}

function mainTable(sheet: Sheet) {
  const h = tw(rowHeight(sheet.days.length))
  const header = new TableRow({
    tableHeader: true,
    height: { value: tw(HEADER_ROW_H), rule: HeightRule.EXACT },
    children: COLUMNS.map((c, i) => new TableCell({
      width: { size: COLUMN_WIDTHS[i], type: WidthType.DXA },
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: GREEN },
      verticalAlign: VerticalAlign.CENTER, borders: grid,
      children: [cellPara(c, { bold: true, color: 'FFFFFF', center: true })],
    })),
  })
  const rows = sheet.days.map(d => new TableRow({
    cantSplit: true,
    height: { value: h, rule: HeightRule.EXACT },
    children: COLUMNS.map((_, i) => new TableCell({
      width: { size: COLUMN_WIDTHS[i], type: WidthType.DXA },
      shading: d.weekend ? { type: ShadingType.CLEAR, color: 'auto', fill: WEEKEND } : undefined,
      verticalAlign: VerticalAlign.CENTER, borders: grid,
      children: [cellPara(i === 0 ? d.label : '', { bold: i === 0 })],
    })),
  }))
  return new Table({
    layout: TableLayoutType.FIXED,
    width: { size: TABLE_W, type: WidthType.DXA },
    columnWidths: COLUMN_WIDTHS,
    margins: { top: 0, bottom: 0, left: 50, right: 50 },
    rows: [header, ...rows],
  })
}

export async function timesheetDocx(sheet: Sheet): Promise<Buffer> {
  const doc = new Document({
    creator: 'Kanaan Hub',
    title: sheet.title,
    styles: { default: { document: { run: { font: 'Calibri', size: 15 }, paragraph: { spacing: { before: 0, after: 0 } } } } },
    sections: [{
      properties: {
        page: {
          // docx swaps width/height itself for LANDSCAPE, so pass the portrait A4 size.
          size: { width: 11906, height: 16838, orientation: PageOrientation.LANDSCAPE },
          margin: { top: tw(PAGE.marginY), bottom: tw(PAGE.marginY), left: tw(PAGE.marginX), right: tw(PAGE.marginX), header: 0, footer: 0 },
        },
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 0, after: 80 },
          children: [new TextRun({ text: sheet.title, bold: true, color: GREEN, size: 28 })],
        }),
        fieldTable(sheet),
        new Paragraph({ spacing: { before: 0, after: 0 }, children: [new TextRun({ text: '', size: 10 })] }),
        mainTable(sheet),
        new Paragraph({
          spacing: { before: 60, after: 0 },
          children: [new TextRun({ text: FOOTER, size: 13, color: '404040' })],
        }),
      ],
    }],
  })
  return Packer.toBuffer(doc)
}
