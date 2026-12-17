import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db, dbConfigured, workers } from '@/lib/db'
import { monthSheet, periodSheet, timesheetDocx, withEmployee, type Sheet } from '@/lib/timesheet'
import { timesheetPdf } from '@/lib/timesheet-pdf'

// GET /api/templates/timesheet?month=2026-12            → Word
//     ...&format=pdf                                      → PDF
//     ?start=2026-08-31&end=2026-10-02                    → custom pay period
//     ...&workerId=12                                     → prefilled with that staff member's name
// Generated per request, so nothing is stored and the list never goes stale.
export async function GET(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const q = req.nextUrl.searchParams
  const format = q.get('format') === 'pdf' ? 'pdf' : 'docx'

  let sheet: Sheet
  try {
    const month = q.get('month')
    const start = q.get('start')
    const end = q.get('end')
    if (month) sheet = monthSheet(month)
    else if (start && end) sheet = periodSheet(start, end)
    else return NextResponse.json({ error: 'Give month=YYYY-MM, or start and end dates' }, { status: 400 })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }

  const workerId = Number(q.get('workerId'))
  if (workerId && dbConfigured) {
    const [w] = await db.select({ name: workers.name, position: workers.position }).from(workers).where(eq(workers.id, workerId))
    if (!w) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 })
    sheet = withEmployee(sheet, w.name, w.position)
  }

  const body = format === 'pdf' ? await timesheetPdf(sheet) : await timesheetDocx(sheet)
  return new NextResponse(new Uint8Array(body), {
    headers: {
      'Content-Type': format === 'pdf'
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${sheet.fileBase}.${format}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
