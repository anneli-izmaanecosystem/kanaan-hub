// Dispatch trips (the Transfers tab) for the MCP tools: read them for the daily check-in
// list, and add the transfers that were arranged outside the WhatsApp chat, such as an
// airport run booked by email. The trips live in the WhatsApp service, not in this app's
// database, so every call goes through its /dashboard API (lib/bot.ts).
//
// Adding a trip messages nobody. It lands on the board as "Waiting on you"; allocating a
// driver there is what confirms it to the guest and briefs the driver, as for a chat booking.

import { callBot } from '@/lib/bot'

export class TripError extends Error {}

const SA_TZ = 'Africa/Johannesburg'
const DIRECTIONS = ['pickup', 'drop'] as const
/** One-tap places the chat offers; anything else goes by name (saved destinations first). */
export const TRIP_PRESETS = ['airport', 'perrys', 'lowveld'] as const

const STATUS_LABEL: Record<string, string> = {
  draft: 'Abandoned chat',
  requested: 'Waiting on a driver',
  declined: 'No car',
  allocated: 'Driver allocated',
  driver_en_route: 'Driver on the way',
  driver_waiting: 'Driver at pickup',
  in_progress: 'On the trip',
  completed: 'Completed',
  cancelled: 'Cancelled',
  no_show: 'No show',
}
const FINISHED = new Set(['draft', 'declined', 'completed', 'cancelled', 'no_show'])

type BotTrip = {
  id: number; ref: string; direction: string; status: string
  guestPhone: string; guestName: string | null; roomLabel: string | null
  placeName: string | null; pickupName: string | null
  distanceKm: string | number | null; durationMin: number | null
  scheduledAt: string | null; fare: string | number | null
  driver?: { name: string; phone: string; plate: string; vehicle: string | null } | null
  driverId?: number | null
  passengers?: number | null
  addedByHand?: boolean
  flightNumber?: string | null; flightArrivesAt?: string | null; notes?: string | null
  events?: { actor: string; event: string; detail: string | null; at: string }[]
}

async function bot<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  const answer = await callBot(method, path, body)
  if (!answer.ok) {
    // An older WhatsApp service has no route for adding trips: say what is missing.
    if (answer.status === 404 && method === 'POST') {
      throw new TripError('The WhatsApp service does not take trips added by hand yet: it needs redeploying with this change (whatsapp-backend/deploy/k8s/DEPLOY.md).')
    }
    throw new TripError(answer.error)
  }
  return answer.json as T
}

/** '2027-01-11T14:50:00.000Z' -> { date: '2027-01-11', time: '16:50' } in South African time. */
function sa(iso: string | null): { date: string | null; time: string | null } {
  if (!iso) return { date: null, time: null }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { date: null, time: null }
  return {
    date: d.toLocaleDateString('en-CA', { timeZone: SA_TZ }),
    time: d.toLocaleTimeString('en-GB', { timeZone: SA_TZ, hour: '2-digit', minute: '2-digit', hour12: false }),
  }
}

const num = (v: string | number | null | undefined) => (v == null || v === '' ? null : Number(v))

/** A trip as the tools show it: snake_case, times in South African time, both ends named. */
function shape(t: BotTrip) {
  const { date, time } = sa(t.scheduledAt)
  const place = t.placeName ?? null
  const farm = 'Kanaan Guest Farm'
  return {
    id: t.id,
    ref: t.ref,
    status: t.status,
    status_label: STATUS_LABEL[t.status] ?? t.status,
    direction: t.direction,
    date,
    time,
    scheduled_at: t.scheduledAt,
    from: t.direction === 'pickup' ? place : (t.pickupName ?? farm),
    to: t.direction === 'pickup' ? farm : place,
    guest_name: t.guestName,
    guest_phone: t.guestPhone,
    room_label: t.roomLabel,
    fare: num(t.fare),
    distance_km: num(t.distanceKm),
    duration_min: t.durationMin ?? null,
    driver: t.driver ? { name: t.driver.name, phone: t.driver.phone, plate: t.driver.plate, vehicle: t.driver.vehicle } : null,
    passengers: t.passengers ?? null,
    flight_number: t.flightNumber ?? null,
    // When the flight lands (pickup) or leaves (drop), South African time.
    flight_at: t.flightArrivesAt ? `${sa(t.flightArrivesAt).date}T${sa(t.flightArrivesAt).time}` : null,
    notes: t.notes ?? null,
    // Entered on the board or with create_trip rather than booked in the WhatsApp chat.
    added_by_hand: t.addedByHand ?? false,
    ...(t.events ? { events: t.events.map(e => ({ at: e.at, by: e.actor, event: e.event, detail: e.detail })) } : {}),
  }
}

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

/**
 * Trips departing between two dates (South African time, both inclusive), soonest first.
 * Cancelled, declined and no-show trips and abandoned chats are left out unless
 * include_finished; completed trips are kept, so a past day reads in full.
 */
export async function listTrips(a: { from?: string; to?: string; include_finished?: boolean }) {
  const from = a.from ?? new Date().toLocaleDateString('en-CA', { timeZone: SA_TZ })
  const to = a.to ?? from
  if (!isDate(from) || !isDate(to)) throw new TripError('from and to must be dates as YYYY-MM-DD')
  if (to < from) throw new TripError('to must be on or after from')

  // The service returns the 200 trips with the latest departure times, newest first.
  const all = await bot<BotTrip[]>('GET', '/dashboard/trips?scope=all')
  const trips = all
    .filter(t => {
      const { date } = sa(t.scheduledAt)
      if (!date || date < from || date > to) return false
      return a.include_finished || t.status === 'completed' || !FINISHED.has(t.status)
    })
    .sort((x, y) => Date.parse(x.scheduledAt ?? '') - Date.parse(y.scheduledAt ?? ''))
    .map(shape)
  return { from, to, count: trips.length, trips }
}

export async function getTrip(id: number) {
  if (!Number.isInteger(id)) throw new TripError('id must be a trip id from list_trips')
  return shape(await bot<BotTrip>('GET', `/dashboard/trips/${id}`))
}

/** Tool fields (snake_case) to the service's (camelCase), checking what can be checked here. */
function toBody(a: Record<string, unknown>, partial: boolean) {
  const problems: string[] = []
  const body: Record<string, unknown> = {}
  const need = (key: string) => !partial || key in a

  if (need('direction')) {
    if (DIRECTIONS.includes(a.direction as never)) body.direction = a.direction
    else problems.push('direction must be pickup (collect the guest at the place and bring them to the farm) or drop (take the guest from the farm to the place)')
  }
  if (need('guest_name')) {
    if (typeof a.guest_name === 'string' && a.guest_name.trim()) body.guestName = a.guest_name.trim()
    else problems.push('guest_name is required')
  }
  if (need('guest_phone')) {
    if (typeof a.guest_phone === 'string' && /\d{8,}/.test(a.guest_phone.replace(/[\s()+-]/g, ''))) body.guestPhone = a.guest_phone
    else problems.push('guest_phone must be the guest\'s phone number: the driver calls it, and the guest is messaged on it once a driver is allocated')
  }
  if (need('date') || need('time')) {
    const date = a.date, time = a.time
    if (!isDate(date)) problems.push('date must be YYYY-MM-DD')
    if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) problems.push('time must be HH:MM, 24-hour, South African time')
    // The service reads a time without an offset as South African time.
    if (isDate(date) && typeof time === 'string') body.scheduledAt = `${date}T${time}`
  }
  if (need('place')) {
    const place = typeof a.place === 'string' ? a.place.trim() : ''
    if (!place) problems.push(`place is required: ${TRIP_PRESETS.join(', ')}, or a place name`)
    else if (TRIP_PRESETS.includes(place.toLowerCase() as never)) body.preset = place.toLowerCase()
    else body.placeName = place
  }
  if ('fare' in a && a.fare != null) {
    if (typeof a.fare === 'number' && a.fare >= 0) body.fare = a.fare
    else problems.push('fare must be an amount in rand, 0 or more')
  }
  if ('room_label' in a) body.roomLabel = a.room_label ?? null
  if ('flight_number' in a) body.flightNumber = typeof a.flight_number === 'string' ? a.flight_number : ''
  if ('flight_at' in a) {
    const at = a.flight_at
    if (at == null || at === '') body.flightArrivesAt = ''
    else if (typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(at)) body.flightArrivesAt = at
    else problems.push('flight_at must be YYYY-MM-DDTHH:MM, South African time')
  }
  if ('notes' in a) body.notes = typeof a.notes === 'string' ? a.notes : ''
  if (typeof a.note === 'string' && a.note.trim()) body.note = a.note.trim()
  if (problems.length) throw new TripError(`Not saved:\n- ${problems.join('\n- ')}`)
  return body
}

/**
 * A transfer arranged outside the chat. Nobody is messaged; it waits on the board for a
 * driver. Without a fare it gets the chat's tariff for the place.
 */
export async function createTrip(a: Record<string, unknown>) {
  const body = toBody(a, false)
  const res = await bot<{ dryRun: boolean; trip: BotTrip; note: string | null }>('POST', '/dashboard/trips', { ...body, dryRun: Boolean(a.dry_run) })
  return {
    saved: !res.dryRun,
    trip: shape({ ...res.trip, id: res.trip.id ?? null } as BotTrip),  // a dry run has no id yet
    note: res.note,
    next: res.dryRun
      ? 'Nothing saved. Run again without dry_run to save it.'
      : 'It shows on the Transfers board as Waiting on you. Allocating a driver there confirms it to the guest and briefs the driver on WhatsApp.',
  }
}

/** Changes to a trip: flight details and notes on any trip; the rest only on a trip added
 * by hand that still waits for a driver (the WhatsApp service says which when it refuses). */
export async function updateTrip(a: { id: number; changes: Record<string, unknown>; dry_run?: boolean }) {
  if (!Number.isInteger(a.id)) throw new TripError('id must be a trip id from list_trips')
  const changes = a.changes ?? {}
  if (('date' in changes) !== ('time' in changes)) throw new TripError('Send date and time together')
  const body = toBody(changes, true)
  if (!Object.keys(body).length) throw new TripError('Nothing to change')
  const res = await bot<{ dryRun: boolean; trip: BotTrip; note: string | null }>('PATCH', `/dashboard/trips/${a.id}`, {
    action: 'edit', changes: body, dryRun: Boolean(a.dry_run),
  })
  return { saved: !res.dryRun, trip: shape(res.trip), note: res.note }
}
