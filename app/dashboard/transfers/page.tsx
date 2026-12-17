'use client'

import { useState, useEffect, useCallback } from 'react'
import { Phone, MapPin, CreditCard, AlertTriangle, Plus, Plane, StickyNote } from 'lucide-react'
import { cn, formatPhone, getJson } from '@/lib/utils'
import { TripForm, type EditableTrip } from './trip-form'

type Driver = { name: string; phone: string; plate: string; vehicle: string | null }
type Trip = {
  id: number; ref: string; direction: string; status: string
  guestPhone: string; guestName: string | null; roomLabel: string | null
  placeName: string | null; pickupName: string | null; distanceKm: string | null
  scheduledAt: string | null; createdAt: string; completedAt: string | null; fare: string | null
  heldAt: string | null; capturedAt: string | null; releasedAt: string | null
  paymentMethod: 'card' | 'paystack' | null  // how a paid trip was paid: the driver's card machine, or Paystack
  passengers: number | null  // what the driver typed at the pickup; null until then
  driver: Driver | null
  addedByHand?: boolean  // entered on this board for a guest who phoned or emailed
  // The owner's own details, editable on any trip (app/dashboard/transfers/trip-form.tsx).
  flightNumber?: string | null; flightArrivesAt?: string | null; notes?: string | null
}
type DriverRow = { id: number; name: string; plate: string; onDuty: boolean; active: boolean }

// Colour carries the same meaning as the word, so a glance down the column is enough:
// amber wants a decision, blue is moving, green is done, grey is over.
const STATUS: Record<string, { label: string; tag: string }> = {
  requested:       { label: 'Waiting on you',   tag: 'bg-amber-100 text-amber-800' },
  allocated:       { label: 'Driver allocated', tag: 'bg-blue-100 text-blue-800' },
  driver_en_route: { label: 'On the way',       tag: 'bg-blue-100 text-blue-800' },
  driver_waiting:  { label: 'At pickup',        tag: 'bg-blue-100 text-blue-800' },
  in_progress:     { label: 'On the trip',      tag: 'bg-indigo-100 text-indigo-800' },
  completed:       { label: 'Completed',        tag: 'bg-green-100 text-green-800' },
  cancelled:       { label: 'Cancelled',        tag: 'bg-gray-100 text-gray-600' },
  declined:        { label: 'No car',           tag: 'bg-gray-100 text-gray-600' },
  no_show:         { label: 'No show',          tag: 'bg-red-100 text-red-800' },
  draft:           { label: 'Abandoned',        tag: 'bg-gray-100 text-gray-500' },
}

const NEEDS_ACTION = new Set(['requested', 'no_show'])
const LIVE = new Set(['requested', 'allocated', 'driver_en_route', 'driver_waiting', 'in_progress'])

const STATUS_FILTERS = [
  { value: 'all',       label: 'All' },
  { value: 'upcoming',  label: 'Upcoming' },
  { value: 'running',   label: 'Running' },
  { value: 'completed', label: 'Completed' },
] as const
type StatusFilter = (typeof STATUS_FILTERS)[number]['value']

/** The driver has set off: the ride is under way whatever the booked time. */
const MOVING = new Set(['driver_en_route', 'driver_waiting', 'in_progress'])

/**
 * Which Status filter lists a trip at `now`. A ride runs once a driver is assigned and its
 * pickup time arrives (or the driver has set off); a request with no driver stays Upcoming
 * until one is assigned. Cancelled, declined and no-show trips are listed under All only.
 */
function groupOf(t: Trip, now: number): StatusFilter | null {
  if (t.status === 'completed') return 'completed'
  if (MOVING.has(t.status)) return 'running'
  if (t.status === 'allocated') return t.scheduledAt && Date.parse(t.scheduledAt) <= now ? 'running' : 'upcoming'
  if (t.status === 'requested') return 'upcoming'
  return null
}

const SAST = 'Africa/Johannesburg'
const filterBox = 'rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-sm text-gray-800 focus:outline-none focus:ring-1 focus:ring-gray-400'

/** 'Wed 7 Oct · 07:20' in farm time. */
function when(iso: string | null) {
  if (!iso) return 'time not set'
  const d = new Date(iso)
  const day = d.toLocaleDateString('en-ZA', { timeZone: SAST, weekday: 'short', day: 'numeric', month: 'short' })
  const time = d.toLocaleTimeString('en-ZA', { timeZone: SAST, hour: '2-digit', minute: '2-digit', hour12: false })
  return `${day} · ${time}`
}

function money(v: string | null) {
  return v == null ? '—' : `R ${Number(v).toLocaleString('en-ZA', { minimumFractionDigits: 0 })}`
}

/** What is happening to the guest's money, in words rather than three timestamps. */
function holdState(t: Trip): { label: string; tone: string } {
  if (t.capturedAt) return { label: t.paymentMethod === 'card' ? 'Paid — Card' : 'Paid — Paystack', tone: 'text-green-700' }
  if (t.releasedAt) return { label: 'Released', tone: 'text-gray-500' }
  if (t.heldAt)     return { label: 'Held',     tone: 'text-amber-700' }
  return { label: 'Not held', tone: 'text-gray-400' }
}

export default function TransfersTodayPage() {
  const [trips, setTrips] = useState<Trip[]>([])
  const [drivers, setDrivers] = useState<DriverRow[]>([])
  const [status, setStatus] = useState<StatusFilter>('all')
  // When the board last loaded: Upcoming and Running are worked out as of then, so the
  // 30s refresh moves a ride to Running once its pickup time arrives.
  const [now, setNow] = useState(() => Date.now())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Kept apart from `error` (a refused action) so the 30s refresh does not clear that.
  const [loadError, setLoadError] = useState<string | null>(null)
  // The Add / Edit trip form: null when closed, 'new' to add, or the trip being corrected.
  const [form, setForm] = useState<EditableTrip | 'new' | null>(null)

  // Every trip comes back; the status filter and the order are applied below, so switching
  // the filter needs no reload.
  const load = useCallback(async () => {
    try {
      const [t, d] = await Promise.all([
        getJson<Trip[]>('/api/trips'),
        getJson<DriverRow[]>('/api/drivers'),
      ])
      setTrips(t); setDrivers(d); setNow(Date.now()); setLoadError(null)
    } catch (err) {
      // The last board that loaded stays up under the warning.
      setLoadError((err as Error).message)
    }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // The board is left open while trips run, so it refreshes itself rather than making
  // the owner reload to find out a driver has set off.
  useEffect(() => {
    const id = setInterval(load, 30_000)
    return () => clearInterval(id)
  }, [load])

  async function act(tripId: number, action: string, extra: Record<string, unknown> = {}) {
    setBusy(tripId); setError(null)
    const res = await fetch(`/api/trips/${tripId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'That did not work')
    else await load()
    setBusy(null)
  }

  if (loading) return <div className="text-sm text-gray-400">Loading…</div>

  const onDuty = drivers.filter(d => d.active && d.onDuty)
  // Bookings only (abandoned chats left out), newest request first.
  const bookings = trips
    .filter(t => t.status !== 'draft')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id)
  const inFilter = (f: StatusFilter) => f === 'all' ? bookings : bookings.filter(t => groupOf(t, now) === f)
  const shown = inFilter(status)

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-1.5 text-xs text-gray-500">
          Status
          <select className={filterBox} value={status} onChange={e => setStatus(e.target.value as StatusFilter)}>
            {STATUS_FILTERS.map(f => <option key={f.value} value={f.value}>{f.label} ({inFilter(f.value).length})</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-3">
        <p className="text-xs text-gray-400">
          {shown.length} trip{shown.length === 1 ? '' : 's'}, newest request first ·{' '}
          {onDuty.length} driver{onDuty.length === 1 ? '' : 's'} on duty · refreshes every 30s
        </p>
        <button onClick={() => setForm('new')}
          className="flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-700">
          <Plus size={14} /> Add trip
        </button>
        </div>
      </div>

      {loadError && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" /> Could not load the board: {loadError}
        </div>
      )}

      {error && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {error}
        </div>
      )}

      {!loadError && onDuty.length === 0 && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          No drivers are on duty, so there is nobody to allocate a request to.
        </div>
      )}

      {!loadError && shown.length === 0 && (
        <div className="rounded-xl border border-gray-200 bg-white p-10 text-center">
          <p className="text-sm text-gray-500">{status === 'all' ? 'No trips yet.' : `No ${status} trips.`}</p>
          <p className="mt-1 text-xs text-gray-400">
            Trips appear here the moment a guest finishes booking on WhatsApp. Use Add trip for a guest who phones or emails.
          </p>
        </div>
      )}

      <TripList trips={shown} drivers={onDuty} act={act} busy={busy} edit={t => setForm(t)} />

      {form && (
        <TripForm
          trip={form === 'new' ? null : form}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); load() }}
        />
      )}
    </div>
  )
}

function TripList({
  trips, drivers, act, busy, edit,
}: {
  trips: Trip[]
  drivers: DriverRow[]
  act: (id: number, action: string, extra?: Record<string, unknown>) => void
  busy: number | null
  edit: (t: Trip) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      {trips.map(t => {
        const s = STATUS[t.status] ?? { label: t.status, tag: 'bg-gray-100 text-gray-600' }
        const hold = holdState(t)
        // Amber wants a decision; a trip that is over fades back.
        const highlight = NEEDS_ACTION.has(t.status)
        const muted = !highlight && !LIVE.has(t.status)
        // Added here and not yet confirmed to anyone: it can still be corrected, and taking
        // it off sends the guest nothing.
        const quiet = !!t.addedByHand && t.status === 'requested' && !t.driver

        return (
          <div
            key={t.id}
            className={cn(
              'rounded-xl border bg-white p-4 shadow-sm',
              highlight ? 'border-amber-300' : 'border-gray-200',
              muted && 'opacity-70',
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-gray-900">{t.ref}</span>
                  <span className={cn('rounded px-2 py-0.5 text-[11px] font-medium', s.tag)}>{s.label}</span>
                  {t.status === 'completed' && t.completedAt && (
                    <span className="text-xs font-medium text-green-700">{when(t.completedAt)}</span>
                  )}
                  <span className="text-xs text-gray-400 capitalize">{t.direction}</span>
                  {t.addedByHand && <span className="text-xs text-gray-400">· added by hand</span>}
                  <span className="text-xs text-gray-400">· requested {when(t.createdAt)}</span>
                </div>

                <p className="mt-1.5 flex items-center gap-1.5 text-sm text-gray-800">
                  <MapPin size={13} className="shrink-0 text-gray-400" />
                  {/* Set only for a trip between two other points; otherwise one end is the farm. */}
                  {t.pickupName && <span className="text-gray-500">{t.pickupName} →</span>}
                  {t.placeName ?? 'destination not set'}
                  {t.distanceKm && <span className="text-gray-400">· {Number(t.distanceKm)} km</span>}
                </p>

                <p className="mt-0.5 text-xs text-gray-500">
                  <span className="font-medium text-gray-700">{when(t.scheduledAt)}</span> ·{' '}
                  {t.guestName && <><span className="font-medium text-gray-700">{t.guestName}</span> · </>}
                  {t.passengers != null && (
                    <><span className="font-medium text-gray-700">{t.passengers} {t.passengers === 1 ? 'passenger' : 'passengers'}</span> · </>
                  )}
                  {t.roomLabel ?? 'room not given'} ·{' '}
                  <a href={`tel:${t.guestPhone}`} className="hover:text-gray-800 hover:underline">{formatPhone(t.guestPhone)}</a>
                </p>

                {(t.flightNumber || t.flightArrivesAt) && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-sky-800">
                    <Plane size={12} className="shrink-0 text-sky-500" />
                    {t.flightNumber && <span className="font-mono font-medium">{t.flightNumber}</span>}
                    {t.flightNumber && t.flightArrivesAt && ' · '}
                    {t.flightArrivesAt && <span>{t.direction === 'pickup' ? 'lands' : 'flight at'} {when(t.flightArrivesAt)}</span>}
                  </p>
                )}

                {t.notes && (
                  <p className="mt-1 flex items-start gap-1.5 text-xs text-gray-600">
                    <StickyNote size={12} className="mt-0.5 shrink-0 text-gray-400" />
                    <span className="whitespace-pre-line">{t.notes}</span>
                  </p>
                )}

                {t.driver && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-gray-600">
                    <Phone size={12} className="shrink-0 text-gray-400" />
                    {t.driver.name} ·{' '}
                    <a href={`tel:${t.driver.phone}`} className="hover:text-gray-800 hover:underline">{formatPhone(t.driver.phone)}</a>
                    {' '}· {t.driver.plate}
                    {t.driver.vehicle && <span className="text-gray-400">· {t.driver.vehicle}</span>}
                  </p>
                )}
              </div>

              <div className="text-right">
                <p className="text-sm font-semibold text-gray-900">{money(t.fare)}</p>
                <p className={cn('flex items-center justify-end gap-1 text-[11px]', hold.tone)}>
                  <CreditCard size={11} /> {hold.label}
                </p>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
              {t.status === 'requested' && (
                <select
                  className="rounded border border-gray-200 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-gray-400"
                  defaultValue=""
                  disabled={busy === t.id || drivers.length === 0}
                  onChange={e => e.target.value && act(t.id, 'allocate', { driverId: Number(e.target.value) })}
                >
                  <option value="">Allocate a driver…</option>
                  {drivers.map(d => (
                    <option key={d.id} value={d.id}>{d.name} — {d.plate}</option>
                  ))}
                </select>
              )}

              {LIVE.has(t.status) && (
                <>
                  <Action onClick={() => act(t.id, 'complete')} disabled={busy === t.id}>Mark complete</Action>
                  <Action onClick={() => act(t.id, 'no_show')} disabled={busy === t.id}>No show</Action>
                  {/* Every trip takes flight details and notes; only a quiet one takes the rest. */}
                  <Action onClick={() => edit(t)} disabled={busy === t.id}>{quiet ? 'Edit' : 'Edit details'}</Action>
                  <Action onClick={() => act(t.id, 'cancel')} disabled={busy === t.id} danger>
                    {quiet ? 'Remove trip' : 'Cancel trip'}
                  </Action>
                </>
              )}

              {!LIVE.has(t.status) && (
                <Action onClick={() => edit(t)} disabled={busy === t.id}>{t.notes ? 'Edit notes' : 'Add notes'}</Action>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Action({
  onClick, disabled, danger, children,
}: {
  onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-40',
        danger
          ? 'border-red-200 text-red-700 hover:bg-red-50'
          : 'border-gray-200 text-gray-700 hover:bg-gray-50',
      )}
    >
      {children}
    </button>
  )
}
