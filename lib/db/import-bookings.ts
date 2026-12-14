import { config } from 'dotenv'
config({ path: '.env.local' })
import { readFileSync } from 'fs'
import { db, bookings, bookingPayments, rooms } from './index'

const CSV_PATH = 'C:\\Users\\annel\\izmaan-ecosystem\\Kanaan Guest Farm\\New Booking Sheet - Bookings (2).csv'

function parseMoney(val: string): string {
  if (!val) return '0'
  const n = parseFloat(val.replace(/[R\s,]/g, '').replace(/^-/, '')) || 0
  return String(n)
}

function normalizeRoomName(name: string): string {
  const n = name.trim()
  if (n === 'Camping' || n === 'Camp') return 'Camping A'
  if (n === 'Room 6-New') return 'Room 6'
  if (n === 'Room 3-New') return 'Room 3'
  if (n === 'Room 15') return 'Room 15 (Dorm)'
  return n
}

function normalizeStatus(s: string): 'booking_site' | 'unpaid_quoted' | 'deposit_paid' | 'fully_paid' | 'cancelled' {
  switch ((s ?? '').toLowerCase().trim()) {
    case 'cancelled':      return 'cancelled'
    case 'fully paid':     return 'fully_paid'
    case 'partially paid': return 'deposit_paid'
    case 'quote sent':
    case 'unpaid':
    default:               return 'unpaid_quoted'
  }
}

function normalizeSource(s: string): { source: 'direct_walkin' | 'booking_com' | 'lekkaslaap' | 'other' | null; sourceOther: string | null } {
  const v = (s ?? '').trim()
  if (!v) return { source: null, sourceOther: null }
  const lower = v.toLowerCase()
  if (lower.startsWith('booking.com') || lower === 'booking site') return { source: 'booking_com', sourceOther: null }
  if (lower.startsWith('lekkaslaap'))                              return { source: 'lekkaslaap', sourceOther: null }
  if (['walk-in', 'direct', 'phone', 'mobile'].includes(lower))    return { source: 'direct_walkin', sourceOther: null }
  return { source: 'other', sourceOther: v }
}

function parseDate(val: string): string | null {
  if (!val?.trim()) return null
  const d = new Date(val.trim())
  if (isNaN(d.getTime())) return null
  return d.toISOString().split('T')[0]
}

function parseCSV(content: string): Record<string, string>[] {
  // Split into logical lines respecting quoted multi-line fields
  const logicalLines: string[] = []
  let cur = ''; let inQuote = false
  for (const ch of content.replace(/\r/g, '')) {
    if (ch === '"') { inQuote = !inQuote; cur += ch }
    else if (ch === '\n' && !inQuote) { logicalLines.push(cur); cur = '' }
    else { cur += ch }
  }
  if (cur.trim()) logicalLines.push(cur)

  const nonEmpty = logicalLines.filter(l => l.trim())
  const headers  = nonEmpty[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''))

  return nonEmpty.slice(1).map(line => {
    const fields: string[] = []
    let f = ''; let q = false
    for (const ch of line) {
      if (ch === '"') { q = !q }
      else if (ch === ',' && !q) { fields.push(f); f = '' }
      else { f += ch }
    }
    fields.push(f)
    return Object.fromEntries(
      headers.map((h, i) => [h, (fields[i] ?? '').replace(/^"|"$/g, '').replace(/\n/g, ' ').trim()])
    )
  })
}

async function main() {
  const content = readFileSync(CSV_PATH, 'utf-8')
  const rows = parseCSV(content)
  console.log(`Parsed ${rows.length} rows`)

  // Build room name → id map
  const allRooms = await db.select({ id: rooms.id, name: rooms.name }).from(rooms)
  const roomMap = new Map(allRooms.map(r => [r.name, r.id]))

  let inserted = 0; let skipped = 0
  for (const row of rows) {
    const guestName = row['Guest']?.trim()
    const roomName  = normalizeRoomName(row['Room'] ?? '')
    const checkIn   = parseDate(row['Check-in'])
    const checkOut  = parseDate(row['Check-out'])
    const payDate   = parseDate(row['PayDate'])

    if (!guestName || !checkIn || !checkOut) { skipped++; continue }

    const roomId = roomMap.get(roomName)
    if (!roomId) { console.warn(`  Unknown room: "${row['Room']}" — skipping`); skipped++; continue }

    const total   = parseMoney(row['Total'])
    const deposit = parseMoney(row['Deposit'])
    const balance = parseMoney(row['Balance Due'])
    const nights  = parseInt(row['Nights']) || Math.ceil((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 86_400_000)
    const adults  = parseInt(row['Pax']) || 1

    try {
      const [saved] = await db.insert(bookings).values({
        roomId,
        guestName,
        contact:       guestName,
        checkIn,
        checkOut,
        adults,
        children:      0,
        nights,
        totalAmount:   total,
        depositPaid:   deposit,
        balanceDue:    balance,
        status:        normalizeStatus(row['Status']),
        ...normalizeSource(row['Source']),
        paymentMethod: row['Payment']?.trim() || null,
        invoiceNumber: row['Invoice']?.trim() || null,
        payDate:       payDate,
        notes:         row['Notes']?.trim() || null,
      }).returning({ id: bookings.id })
      // The sheet has one deposit per booking: it becomes the booking's first payment.
      if (parseFloat(deposit) > 0)
        await db.insert(bookingPayments).values({
          bookingId: saved.id, amount: deposit, paidOn: payDate ?? checkIn,
          method: row['Payment']?.trim() || null,
          note: payDate ? null : 'Imported deposit; no pay date in the sheet',
        })
      inserted++
    } catch (err: any) {
      console.warn(`  SKIP row — Guest: "${guestName}", Room: "${row['Room']}", Check-in: ${checkIn}, CheckOut: ${checkOut}, Adults: ${adults}, Total: ${total}, Balance: ${balance}`)
      console.warn(`    Reason: ${err.message}`)
      skipped++
    }
  }

  console.log(`Done — inserted: ${inserted}, skipped: ${skipped}`)
  process.exit(0)
}

main().catch(err => { console.error(err); process.exit(1) })
