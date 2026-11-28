'use client'

import { useState, useEffect } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { fmt, fmtDate } from '@/lib/utils'
import { Printer } from 'lucide-react'
import { ALPHEUS_ONSITE_RATE, ALPHEUS_OFFSITE_RATE, ALPHEUS_MIN_MONTHLY } from '@/lib/payroll'

type Entity = {
  name: string; tradingName: string | null; registrationNo: string | null
  uifRef: string | null; payeRef: string | null; address: string | null
}
type Worker = {
  name: string; idNumber: string | null; bankName: string | null
  bankAccount: string | null; workerType: string; payStructure: string
  position: string | null; department: string | null
  hourlyRate?: string | null; dailyRate?: string | null; dayBonus?: string | null
}
type Entry = {
  ordinaryHours: string; saturdayHours: string; sundayHours: string; phHours: string
  daysWorked: string; saturdayDays: string; sundayDays: string
  basicPay: string; saturdayPay: string; sundayPay: string; phPay: string
  bonus: string; otherAdditions: string; dayAdjustments?: string; dayBonusPay?: string
  salaryAdvance: string; shopDeductions: string; partDayDeductions?: string; loanDeduction: string; leavePay: string
  uifEmployee: string; uifEmployer: string; otherDeductions: string
  grossPay: string; netPay: string
  annualLeaveDaysTaken: string; sickLeaveDaysTaken: string
  contractorInvoiceNo: string | null; engagementDescription: string | null
  notes: string | null
  tlbReconSummary: string | null
}
type Run = { periodStart: string; periodEnd: string; status: string }
type Leave = {
  method: 'hours' | 'days'; unit: 'hrs' | 'days'
  earnedThisPeriod: number; takenThisPeriod: number
  balance: number; balanceDays: number; hoursPerLeaveDay: number; projected: boolean
} | null
type LoanLine = { loanId: number; reason: string | null; amount: number; loanAmount: number; balanceAfter: number }

const n2 = (v: number) => v.toLocaleString('en-ZA', { maximumFractionDigits: 2 })

function r(n: string | number | null | undefined) {
  return fmt(parseFloat(String(n ?? '0')))
}

function Row({ label, value, red }: { label: string; value: string | number; red?: boolean }) {
  return (
    <tr className="border-b border-gray-50">
      <td className="py-1.5 pr-4 text-gray-600">{label}</td>
      <td className={`py-1.5 text-right font-medium ${red ? 'text-red-600' : 'text-gray-900'}`}>
        {red ? `(${r(value)})` : r(value)}
      </td>
    </tr>
  )
}

export default function PayslipPage() {
  const { runId, employeeId } = useParams<{ runId: string; employeeId: string }>()
  const [data,    setData]    = useState<{ run: Run; entity: Entity; worker: Worker; entry: Entry; leave: Leave; loans: LoanLine[] } | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch(`/api/payroll/${runId}/payslip/${employeeId}`)
      .then(res => res.json())
      .then(d => { setData(d); setLoading(false) })
  }, [runId, employeeId])

  if (loading) return <div className="p-8 text-sm text-gray-400">Loading…</div>
  if (!data)   return <div className="p-8 text-sm text-red-500">Not found.</div>

  const { run, entity, worker, entry, leave, loans = [] } = data
  const isContractor = worker.workerType === 'contractor'
  // Fuel-log day-rate worker (Alpheus): tlbReconSummary is set during import
  const isFuelLog = worker.payStructure === 'floor' && !!entry.tlbReconSummary
  // Day bonus (per day worked on top of the normal day rate) — its own line, see calculatePayroll
  const dayBonusPay  = parseFloat(entry.dayBonusPay ?? '0')
  const dayBonusRate = parseFloat(worker.dayBonus ?? '0')
  const dayBonusDays = dayBonusRate > 0 ? Math.round(dayBonusPay / dayBonusRate * 10) / 10 : 0

  // Sunday multiplier: employees always ×2 (BCEA s16); contractors only for Sundays marked "pay ×2"
  const sundayBase = worker.payStructure === 'hourly'
    ? parseFloat(entry.sundayHours) * parseFloat(worker.hourlyRate ?? '0')
    : parseFloat(entry.sundayDays)  * parseFloat(worker.dailyRate  ?? '0')
  const sundayX = !isContractor || (sundayBase > 0 && parseFloat(entry.sundayPay) > sundayBase + 0.005) ? ' × 2' : ''

  const hasDeductions = [entry.salaryAdvance, entry.shopDeductions, entry.partDayDeductions ?? '0', entry.loanDeduction ?? '0', entry.uifEmployee, entry.otherDeductions]
    .some(v => parseFloat(v) > 0)

  return (
    <div className="min-h-screen bg-gray-100 p-6">
      {/* Nav — hidden on print */}
      <div className="print:hidden flex items-center justify-between mb-6 max-w-2xl mx-auto">
        <div className="flex items-center gap-2 text-sm text-gray-500">
          <Link href="/dashboard/payroll" className="hover:text-gray-700">Payroll</Link>
          <span>/</span>
          <Link href={`/dashboard/payroll/${runId}`} className="hover:text-gray-700">Run #{runId}</Link>
          <span>/</span>
          <Link href={`/dashboard/payroll/${runId}/attendance/${employeeId}`} className="hover:text-gray-700">← Edit attendance</Link>
          <span>/</span>
          <span className="text-gray-700">{isContractor ? 'Invoice' : 'Payslip'} — {worker.name}</span>
        </div>
        <button onClick={() => window.print()}
          className="flex items-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700">
          <Printer size={14} /> Print / Save PDF
        </button>
      </div>

      {/* Document */}
      <div className="max-w-2xl mx-auto bg-white shadow-sm rounded-xl print:shadow-none print:rounded-none print:max-w-full">

        {/* Header */}
        <div className="border-b border-gray-200 px-8 py-6 flex items-start justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-gray-400 mb-1">
              {isContractor ? 'Tax Invoice' : 'Payslip'}
            </p>
            <h1 className="text-xl font-bold text-gray-900">{entity.tradingName ?? entity.name}</h1>
            {entity.address && <p className="text-xs text-gray-500 mt-1 whitespace-pre-line">{entity.address}</p>}
            <div className="mt-2 space-y-0.5 text-xs text-gray-500">
              {entity.registrationNo && <p>Reg: {entity.registrationNo}</p>}
              {!isContractor && entity.uifRef && <p>UIF Ref: {entity.uifRef}</p>}
              {entity.payeRef && <p>PAYE Ref: {entity.payeRef}</p>}
            </div>
          </div>
          <div className="text-right">
            <p className="text-xs text-gray-400 mb-1">Pay period</p>
            <p className="text-sm font-semibold text-gray-800">
              {fmtDate(run.periodStart)} – {fmtDate(run.periodEnd)}
            </p>
            {isContractor && entry.contractorInvoiceNo && (
              <p className="text-xs text-gray-500 mt-1">Invoice #{entry.contractorInvoiceNo}</p>
            )}
          </div>
        </div>

        {/* Worker / contractor details */}
        <div className="px-8 py-5 border-b border-gray-100 grid grid-cols-2 gap-6 text-sm">
          <div>
            <p className="text-xs text-gray-400 mb-1">{isContractor ? 'Contractor' : 'Employee'}</p>
            <p className="font-semibold text-gray-900">{worker.name}</p>
            {worker.position   && <p className="text-xs text-gray-500">{worker.position}</p>}
            {worker.department && <p className="text-xs text-gray-500">{worker.department}</p>}
            {!isContractor && worker.idNumber && (
              <p className="text-xs text-gray-400 mt-1">ID: {worker.idNumber}</p>
            )}
          </div>
          {!isContractor && (worker.bankName || worker.bankAccount) ? (
            <div className="text-right">
              <p className="text-xs text-gray-400 mb-1">Payment</p>
              {worker.bankName    && <p className="text-xs text-gray-600">{worker.bankName}</p>}
              {worker.bankAccount && <p className="text-xs text-gray-600">Acc: {worker.bankAccount}</p>}
            </div>
          ) : isContractor && entry.engagementDescription ? (
            <div>
              <p className="text-xs text-gray-400 mb-1">Services rendered</p>
              <p className="text-xs text-gray-700">{entry.engagementDescription}</p>
            </div>
          ) : null}
        </div>

        {/* Earnings */}
        <div className="px-8 py-6">
          <p className="text-xs font-semibold uppercase tracking-widest text-gray-400 mb-3">Earnings</p>
          <table className="w-full text-sm">
            <tbody className="divide-y divide-gray-50">
              {parseFloat(entry.basicPay) > 0 && (
                <Row label={
                  worker.payStructure === 'hourly' ? `Basic pay (${entry.ordinaryHours} hrs)`
                  : worker.payStructure === 'daily' && dayBonusPay > 0 ? `Normal pay (${entry.daysWorked} days × R${n2(parseFloat(worker.dailyRate ?? '0'))})`
                  : worker.payStructure === 'daily' ? `Basic pay (${entry.daysWorked} days)`
                  : isFuelLog
                    ? `Day-rate wages (${entry.daysWorked} weekday${parseInt(entry.daysWorked) !== 1 ? 's' : ''})`
                    : 'Floor salary'
                } value={entry.basicPay} />
              )}
              {parseFloat(entry.saturdayPay) > 0 && (
                <Row label={
                  worker.payStructure === 'hourly'
                    ? `Saturday pay (${entry.saturdayHours} hrs)`
                    : isFuelLog
                      ? `Saturday (${entry.saturdayDays} day${parseInt(entry.saturdayDays) !== 1 ? 's' : ''})`
                      : worker.payStructure === 'daily' && dayBonusPay > 0
                        ? `Saturday (${entry.saturdayDays} day${parseFloat(entry.saturdayDays) !== 1 ? 's' : ''} × R${n2(parseFloat(worker.dailyRate ?? '0'))})`
                        : `Saturday on-site (${entry.saturdayDays} day(s))`
                } value={entry.saturdayPay} />
              )}
              {parseFloat(entry.sundayPay)       > 0 && (
                <Row label={
                  worker.payStructure === 'hourly' ? `Sunday pay (${entry.sundayHours} hrs${sundayX})`
                    : `Sunday (${entry.sundayDays} day(s)${sundayX})`
                } value={entry.sundayPay} />
              )}
              {parseFloat(entry.phPay)          > 0 && <Row label="Public holiday pay (× 2.0)"  value={entry.phPay} />}
              {parseFloat(entry.leavePay ?? '0') > 0 && (
                <Row label={`Annual leave pay (${entry.annualLeaveDaysTaken} day${parseFloat(entry.annualLeaveDaysTaken) !== 1 ? 's' : ''})`} value={entry.leavePay} />
              )}
              {dayBonusPay > 0 && (
                <Row label={`Bonus (${n2(dayBonusDays)} day${dayBonusDays !== 1 ? 's' : ''} × R${n2(dayBonusRate)})`} value={dayBonusPay} />
              )}
              {parseFloat(entry.bonus)           > 0 && <Row label="Bonus"                       value={entry.bonus} />}
              {parseFloat(entry.otherAdditions)  > 0 && <Row label="Other additions"             value={entry.otherAdditions} />}
              {Math.abs(parseFloat(entry.dayAdjustments ?? '0')) >= 0.01 && <Row label="Day amount adjustments" value={entry.dayAdjustments!} />}
            </tbody>
          </table>
          <div className="border-t border-gray-200 mt-3 pt-3 flex justify-between font-semibold text-sm">
            <span className="text-gray-700">Gross pay</span>
            <span className="text-gray-900">{r(entry.grossPay)}</span>
          </div>
          {isFuelLog && (
            <p className="mt-2 text-[11px] text-gray-400">
              On-site R{ALPHEUS_ONSITE_RATE}/day · Off-site R{ALPHEUS_OFFSITE_RATE}/day · Partial apportioned
              {' · '}R{ALPHEUS_MIN_MONTHLY.toLocaleString('en-ZA')}/month minimum (weekdays)
              {parseFloat(entry.saturdayPay) > 0 ? ' · Saturday paid at day rate on top' : ''}
            </p>
          )}
        </div>

        {/* Deductions */}
        {hasDeductions && (
          <div className="px-8 py-5 border-t border-gray-100">
            <p className="text-xs font-semibold uppercase tracking-widest text-gray-400 mb-3">Deductions</p>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-gray-50">
                {parseFloat(entry.salaryAdvance)  > 0 && <Row label="Salary advance"    value={entry.salaryAdvance}  red />}
                {parseFloat(entry.shopDeductions) > 0 && <Row label="Shop deductions"   value={entry.shopDeductions} red />}
                {parseFloat(entry.partDayDeductions ?? '0') > 0 && <Row label="Part day" value={entry.partDayDeductions!} red />}
                {loans.filter(l => l.amount > 0).map(l => (
                  <Row key={l.loanId} label={`Loan repayment${l.reason ? ` — ${l.reason}` : ''}`} value={l.amount} red />
                ))}
                {parseFloat(entry.uifEmployee)    > 0 && <Row label="UIF (employee 1%)" value={entry.uifEmployee}    red />}
                {parseFloat(entry.otherDeductions)> 0 && <Row label="Other deductions"  value={entry.otherDeductions}red />}
              </tbody>
            </table>
          </div>
        )}

        {/* Net pay */}
        <div className="px-8 py-6 border-t-2 border-gray-900 flex justify-between items-baseline">
          <span className="text-base font-bold text-gray-900">{isContractor ? 'Total due' : 'Net pay'}</span>
          <span className={`text-3xl font-bold ${parseFloat(entry.netPay) < 0 ? 'text-red-700' : 'text-gray-900'}`}>{r(entry.netPay)}</span>
        </div>
        {parseFloat(entry.netPay) < 0 && (
          <p className="px-8 pb-4 -mt-2 text-xs font-medium text-red-700">
            ⚠ Deductions exceed earnings this period — resolve before paying out.
          </p>
        )}

        {/* Employer UIF info line */}
        {!isContractor && parseFloat(entry.uifEmployer) > 0 && (
          <div className="px-8 py-3 bg-gray-50 border-t border-gray-100 flex justify-between text-xs text-gray-500">
            <span>Employer UIF (1%) — payable to SARS, not deducted from employee</span>
            <span className="font-medium">{r(entry.uifEmployer)}</span>
          </div>
        )}

        {/* Loan balances */}
        {loans.length > 0 && (
          <div className="px-8 py-4 border-t border-gray-100">
            <p className="text-xs font-semibold uppercase tracking-widest text-gray-400 mb-2">Staff loan</p>
            <div className="space-y-1 text-sm text-gray-600">
              {loans.map(l => (
                <div key={l.loanId} className="flex justify-between">
                  <span>{l.reason ?? 'Loan'} ({r(l.loanAmount)})</span>
                  <span>Balance after this payslip: <span className="font-semibold text-gray-900">{r(l.balanceAfter)}</span></span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Leave */}
        {!isContractor && (leave || parseFloat(entry.annualLeaveDaysTaken) > 0 || parseFloat(entry.sickLeaveDaysTaken) > 0) && (
          <div className="px-8 py-4 border-t border-gray-100">
            <p className="text-xs font-semibold uppercase tracking-widest text-gray-400 mb-2">Leave</p>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-600">
              {leave && <span>Annual leave earned: {n2(leave.earnedThisPeriod)} {leave.unit}</span>}
              {parseFloat(entry.annualLeaveDaysTaken) > 0 && <span>Annual leave taken: {entry.annualLeaveDaysTaken} day(s)</span>}
              {parseFloat(entry.sickLeaveDaysTaken)   > 0 && <span>Sick leave: {entry.sickLeaveDaysTaken} day(s)</span>}
            </div>
            {leave && (
              <p className="mt-2 text-sm text-gray-700">
                Annual leave balance:{' '}
                <span className="font-semibold text-gray-900">
                  {leave.unit === 'hrs'
                    ? `${n2(leave.balance)} hrs (${n2(leave.balanceDays)} days of ${n2(leave.hoursPerLeaveDay)} hrs)`
                    : `${n2(leave.balance)} days`}
                </span>
              </p>
            )}
            {leave?.projected && run.status !== 'finalised' && (
              <p className="print:hidden mt-1 text-[11px] text-gray-400">Preview — recorded when the run is finalised.</p>
            )}
          </div>
        )}

        {entry.notes && (
          <div className="px-8 py-3 border-t border-gray-100 text-xs text-gray-400">{entry.notes}</div>
        )}

        {/* Legal footer */}
        <div className="px-8 py-5 border-t border-gray-100 text-center text-xs text-gray-400 leading-5">
          {isContractor
            ? 'This invoice is rendered by an independent contractor. No employment relationship is created or implied.'
            : 'Issued in accordance with the Basic Conditions of Employment Act 75 of 1997 and the Unemployment Insurance Act.'}
        </div>
      </div>

      <style>{`
        @media print {
          body { background: white !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .print\\:hidden { display: none !important; }
          @page { margin: 1.5cm; size: A4 portrait; }
          table { width: 100%; border-collapse: collapse; }
          td, th { padding: 6px 0; }
        }
      `}</style>
    </div>
  )
}
