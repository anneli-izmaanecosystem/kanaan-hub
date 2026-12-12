// MCP tools for the Kanaan WhatsApp number and Kanaan Transfers, so an agent (Duet) can see
// every guest conversation and transfer request and answer before an opportunity goes cold.
//
// The messages, trips, drivers and day-trip requests live in the whatsapp-backend service's
// database, not the Hub's, so every tool here calls that service's /dashboard API with
// KANAAN_BOT_URL + KANAAN_BOT_SECRET — the same route the dashboard's WhatsApp and
// Transportation tabs take (lib/bot.ts).

export class WhatsAppToolError extends Error {}

type Json = Record<string, unknown>

async function callBot<T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const base = process.env.KANAAN_BOT_URL
  const secret = process.env.KANAAN_BOT_SECRET
  if (!base || !secret) throw new WhatsAppToolError('The WhatsApp service is not configured on the Hub (KANAAN_BOT_URL / KANAAN_BOT_SECRET)')

  let res: Response
  try {
    res = await fetch(`${base.replace(/\/$/, '')}${path}`, {
      method,
      headers: { 'X-Internal-Secret': secret, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    throw new WhatsAppToolError(`WhatsApp service unreachable: ${(err as Error).message}`)
  }
  const json = await res.json().catch(() => null)
  if (res.ok) return json as T
  const detail = (json as { detail?: unknown } | null)?.detail
  if (res.status === 401) throw new WhatsAppToolError('The WhatsApp service refused the Hub\'s secret (KANAAN_BOT_SECRET)')
  throw new WhatsAppToolError(typeof detail === 'string' ? detail : `WhatsApp service: ${res.status} ${res.statusText}`)
}

const HOUR = 3_600_000
const hoursSince = (iso: string | null | undefined) => (iso ? Math.round(((Date.now() - Date.parse(iso)) / HOUR) * 10) / 10 : null)
const phoneArg = { type: 'string', description: "The person's WhatsApp number in international format, e.g. +27821234567" }

type Conversation = {
  phone: string; name: string | null; role: 'guest' | 'driver'; lastAt: string; lastBody: string | null
  lastDirection: 'inbound' | 'outbound'; count: number; inbound: number; step: string | null
  trip: { ref: string; status: string } | null
}
type Trip = { id: number; ref: string; status: string; guestName: string | null; guestPhone: string | null; scheduledAt: string | null; createdAt?: string; updatedAt?: string }
type DayTrips = { count: number; requests: { status: string; createdAt: string }[] }

/** A conversation as the agent needs it: who, the last thing said, and whether it is waiting on Kanaan. */
function summarise(c: Conversation) {
  const waiting = c.lastDirection === 'inbound'
  const hours = hoursSince(c.lastAt)
  return {
    phone: c.phone,
    name: c.name,
    role: c.role,
    lastMessage: c.lastBody,
    lastFrom: waiting ? 'them' : 'kanaan',
    lastAt: c.lastAt,
    hoursAgo: hours,
    awaitingReply: waiting,
    // When they spoke last, the window runs from that message; otherwise we cannot tell here.
    replyWindowOpen: waiting ? (hours ?? 99) < 24 : null,
    botStep: c.step,
    trip: c.trip,
  }
}

export const WHATSAPP_INSTRUCTIONS =
  ' WhatsApp and Kanaan Transfers (whatsapp_* and transfers_* tools): the farm\'s WhatsApp number, where guests message the ' +
  'farm and book cars, and the trips that come from it. Start with whatsapp_inbox to see who is waiting on a reply and ' +
  'transfers_opportunities for transfer requests and lost bookings. Read the thread (whatsapp_get_conversation) before replying. ' +
  'The booking bot answers transfer chats on its own: do not reply over it mid-flow (botStep set) unless the guest is stuck or asks ' +
  'something it cannot handle. Free-text replies only go through within 24 hours of the guest\'s last message. To find the guest\'s ' +
  'stay, search find_bookings by their name. Show the owner a reply before sending it unless she has said to send directly.'

export const WHATSAPP_TOOLS = [
  {
    name: 'whatsapp_inbox',
    title: 'WhatsApp inbox',
    description:
      'Every guest and driver who has messaged the Kanaan WhatsApp number, newest first, with their last message, whether it is ' +
      'waiting on a reply from Kanaan, hours since, whether the 24-hour reply window is still open, and any transfer trip. ' +
      'awaiting_only (default true) keeps just the ones whose last message came from them.',
    inputSchema: {
      type: 'object',
      properties: {
        awaiting_only: { type: 'boolean', default: true, description: 'Only conversations waiting on Kanaan' },
        role: { type: 'string', enum: ['guest', 'driver'], description: 'Only guests or only drivers' },
        within_hours: { type: 'number', minimum: 1, description: 'Only activity in the last N hours' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: async (a: Json) => {
      const rows = (await callBot<Conversation[]>('GET', '/dashboard/conversations')).map(summarise)
      const awaitingOnly = a.awaiting_only !== false
      const out = rows
        .filter(r => !awaitingOnly || r.awaitingReply)
        .filter(r => !a.role || r.role === a.role)
        .filter(r => !a.within_hours || (r.hoursAgo ?? Infinity) <= Number(a.within_hours))
        .slice(0, Number(a.limit ?? 50))
      return {
        count: out.length,
        awaitingReply: rows.filter(r => r.awaitingReply).length,
        windowClosingSoon: rows.filter(r => r.awaitingReply && r.replyWindowOpen && (r.hoursAgo ?? 0) >= 18).map(r => r.phone),
        conversations: out,
      }
    },
  },
  {
    name: 'whatsapp_get_conversation',
    title: 'One WhatsApp conversation',
    description:
      'The full thread with one number, oldest first (each message: direction, kind, body, time), where the booking bot has the ' +
      'conversation, their transfer trips with events, and whether a free-text reply can still be sent.',
    inputSchema: { type: 'object', properties: { phone: phoneArg }, required: ['phone'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async (a: Json) => {
      const t = await callBot<{ messages: { direction: string; createdAt: string; kind: string; body: string | null; templateName: string | null }[] } & Json>(
        'GET', `/dashboard/conversations/${encodeURIComponent(String(a.phone))}`,
      )
      const lastIn = [...t.messages].reverse().find(m => m.direction === 'inbound')
      const hours = hoursSince(lastIn?.createdAt)
      return {
        ...t,
        // The raw JSON payloads are noise for a reader; the body is what was said.
        messages: t.messages.map(m => ({ direction: m.direction, at: m.createdAt, kind: m.kind, template: m.templateName, body: m.body })),
        replyWindow: lastIn
          ? { open: (hours ?? 99) < 24, hoursSinceTheirLastMessage: hours, closesAt: new Date(Date.parse(lastIn.createdAt) + 24 * HOUR).toISOString() }
          : { open: false, hoursSinceTheirLastMessage: null, closesAt: null },
      }
    },
  },
  {
    name: 'whatsapp_send_reply',
    title: 'Reply on WhatsApp',
    description:
      'Send a free-text WhatsApp message from the Kanaan number to someone who has messaged it in the last 24 hours. Refused outside ' +
      'that window (WhatsApp then allows only approved templates). The message shows in the thread like every other send. ' +
      'Write as Kanaan Guest Farm, warmly and briefly, in the guest\'s language.',
    inputSchema: {
      type: 'object',
      properties: { phone: phoneArg, text: { type: 'string', minLength: 1, maxLength: 4096, description: 'The message to send' } },
      required: ['phone', 'text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    run: (a: Json) => callBot('POST', `/dashboard/conversations/${encodeURIComponent(String(a.phone))}/reply`, { text: a.text }),
  },
  {
    name: 'transfers_opportunities',
    title: 'Transfer opportunities',
    description:
      'Kanaan Transfers work that could be lost if nobody acts: trips waiting on the owner to accept (requested), chats where a guest ' +
      'started booking a car and stopped (drafts, last 14 days by default), and Day Trip requests from guests. Each trip has the ' +
      'guest\'s phone so the conversation can be opened and followed up.',
    inputSchema: {
      type: 'object',
      properties: { abandoned_days: { type: 'integer', minimum: 1, maximum: 90, default: 14, description: 'How far back to look for abandoned chats' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: async (a: Json) => {
      const days = Number(a.abandoned_days ?? 14)
      const [all, dayTrips] = await Promise.all([
        callBot<Trip[]>('GET', '/dashboard/trips?scope=all'),
        callBot<DayTrips>('GET', '/dashboard/day-trips'),
      ])
      const recent = (t: Trip) => (hoursSince(t.updatedAt ?? t.createdAt) ?? Infinity) <= days * 24
      const brief = (t: Trip) => ({
        id: t.id, ref: t.ref, status: t.status, guestName: t.guestName, guestPhone: t.guestPhone, scheduledAt: t.scheduledAt,
        hoursSinceUpdate: hoursSince(t.updatedAt ?? t.createdAt),
      })
      return {
        awaitingOwner: all.filter(t => t.status === 'requested').map(brief),
        abandonedChats: all.filter(t => t.status === 'draft' && recent(t)).map(brief),
        dayTripRequests: { total: dayTrips.count, latest: dayTrips.requests.slice(0, 20) },
      }
    },
  },
  {
    name: 'transfers_list_trips',
    title: 'Transfer trips',
    description: 'Kanaan Transfers trips with driver, fare and payment. scope: today (departing today, SAST), open (not finished, any date) or all.',
    inputSchema: {
      type: 'object',
      properties: { scope: { type: 'string', enum: ['today', 'open', 'all'], default: 'open' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: (a: Json) => callBot('GET', `/dashboard/trips?scope=${encodeURIComponent(String(a.scope ?? 'open'))}`),
  },
  {
    name: 'transfers_get_trip',
    title: 'One transfer trip',
    description: 'One trip in full, with every event in its timeline (requested, allocated, en route, paid, ...).',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: (a: Json) => callBot('GET', `/dashboard/trips/${Number(a.id)}`),
  },
  {
    name: 'transfers_list_drivers',
    title: 'Transfer drivers',
    description: 'The drivers Kanaan Transfers can allocate, with phone, vehicle and plate.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: () => callBot('GET', '/dashboard/drivers'),
  },
]
