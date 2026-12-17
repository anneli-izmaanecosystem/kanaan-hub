import { connection } from 'next/server'
import { FileText } from 'lucide-react'
import { monthEndDate } from '@/lib/date-sa'
import { monthName, rollingMonths } from '@/lib/timesheet'
import { TemplatesClient } from './TemplatesClient'

export default async function TemplatesPage() {
  // Render per request: the three months roll over on the 1st by the farm's
  // clock (Africa/Johannesburg), so a build-time snapshot would go stale.
  await connection()
  const months = rollingMonths().map(ym => ({
    ym,
    name: monthName(ym),
    year: ym.slice(0, 4),
    days: Number(monthEndDate(ym).slice(8, 10)),
  }))

  return (
    <div className="p-8 max-w-5xl">
      <div className="mb-6 flex items-center gap-3">
        <FileText size={20} className="text-gray-600" />
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Templates</h1>
          <p className="text-sm text-gray-500">Printable BCEA monthly time records, one A4 landscape page each.</p>
        </div>
      </div>
      <TemplatesClient months={months} />
    </div>
  )
}
