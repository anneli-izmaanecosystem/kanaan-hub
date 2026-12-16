import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { extrasReport } from '@/lib/booking-extras'
import { extrasBetween } from '@/lib/booking-extras-db'
import { currentMonthSA, monthEndDate } from '@/lib/date-sa'

// The month's extras: food and drinks revenue, STO received, and what is owed to each
// day-trip and transfer vendor. ?month=YYYY-MM (default this month).

export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const month = req.nextUrl.searchParams.get('month') ?? currentMonthSA()
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ error: 'month must be YYYY-MM' }, { status: 400 })
  const lines = await extrasBetween(`${month}-01`, monthEndDate(month))
  return NextResponse.json(extrasReport(month, lines))
}
