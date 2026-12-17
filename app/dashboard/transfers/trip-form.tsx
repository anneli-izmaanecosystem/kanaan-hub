'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import { PhoneInput } from '@/components/phone-input'

// Adding a transfer that did not come through the WhatsApp chat (a guest who phoned or
// emailed), and changing one. Saving messages nobody: a new trip waits on the board as
// "Waiting on you", and allocating a driver there is what tells the guest and the driver,
// exactly as for a chat booking.
//
// The flight number, landing time and notes are the owner's own and change on any trip.
// Where, when, who and the fare change only on a trip added here that still waits for a
// driver: otherwise the guest was quoted them, or a driver briefed, and nobody would be told.

const SAST = 'Africa/Johannesburg'

/** The chat's one-tap places (whatsapp-backend/app/bot/places.py PRESETS). */
const PRESETS = [
  { key: 'airport', label: 'Kruger Intl Airport (MQP)', name: 'Kruger Mpumalanga International Airport' },
  { key: 'perrys',  label: "Perry's Bridge, Hazyview",  name: "Perry's Bridge Trading Post, Hazyview" },
  { key: 'lowveld', label: 'Lowveld Mall (Engen)',     name: 'Lowveld Mall (Engen), Hazyview' },
] as const

export type EditableTrip = {
  id: number; ref: string; direction: string; status?: string
  guestName: string | null; guestPhone: string; roomLabel: string | null
  placeName: string | null; scheduledAt: string | null; fare: string | null
  addedByHand?: boolean; driver?: unknown
  flightNumber?: string | null; flightArrivesAt?: string | null; notes?: string | null
}

/** Added on the board and confirmed to nobody yet: everything about it can still change. */
export function fullyEditable(t: EditableTrip) {
  return !!t.addedByHand && t.status === 'requested' && !t.driver
}

type Form = {
  direction: 'pickup' | 'drop'
  place: string        // a preset key, or 'other'
  placeName: string    // with 'other'
  date: string
  time: string
  guestName: string
  guestPhone: string
  roomLabel: string
  fare: string         // blank: the chat's tariff
  flightNumber: string
  landDate: string     // blank: the pickup date
  landTime: string
  notes: string
}

/** An ISO time as the date and time inputs want it, in farm time. */
function sast(iso: string | null | undefined) {
  if (!iso) return { date: '', time: '' }
  const at = new Date(iso)
  return {
    date: at.toLocaleDateString('en-CA', { timeZone: SAST }),
    time: at.toLocaleTimeString('en-GB', { timeZone: SAST, hour: '2-digit', minute: '2-digit', hour12: false }),
  }
}

function fromTrip(t: EditableTrip | null): Form {
  const preset = PRESETS.find(p => p.name === t?.placeName)
  const at = sast(t?.scheduledAt)
  const lands = sast(t?.flightArrivesAt)
  return {
    direction: t?.direction === 'drop' ? 'drop' : 'pickup',
    place: t ? (preset?.key ?? 'other') : 'airport',
    placeName: t && !preset ? (t.placeName ?? '') : '',
    date: at.date,
    time: at.time,
    guestName: t?.guestName ?? '',
    guestPhone: t?.guestPhone ?? '',
    roomLabel: t?.roomLabel ?? '',
    fare: t?.fare != null ? String(Number(t.fare)) : '',
    flightNumber: t?.flightNumber ?? '',
    landDate: lands.date && lands.date !== at.date ? lands.date : '',
    landTime: lands.time,
    notes: t?.notes ?? '',
  }
}

/** The details that change on any trip. Blank clears one. A time with no offset is SAST. */
function detailsBody(f: Form, pickupDate: string) {
  const landDate = f.landDate || pickupDate
  return {
    flightNumber: f.flightNumber.trim(),
    flightArrivesAt: f.landTime && landDate ? `${landDate}T${f.landTime}` : '',
    notes: f.notes.trim(),
  }
}

/** The service's camelCase body. A time with no offset is read as South African time. */
function toBody(f: Form, withFare: boolean) {
  return {
    direction: f.direction,
    ...(f.place === 'other' ? { placeName: f.placeName.trim() } : { preset: f.place }),
    scheduledAt: `${f.date}T${f.time}`,
    guestName: f.guestName.trim(),
    guestPhone: f.guestPhone,
    roomLabel: f.roomLabel.trim() || null,
    ...(withFare && f.fare.trim() !== '' ? { fare: Number(f.fare) } : {}),
    ...detailsBody(f, f.date),
  }
}

// Adding and editing trips lives in the WhatsApp service, which is deployed apart from the
// Hub: until it is redeployed it answers 404 (add) or "Unknown action" (edit), and a
// service from before flight details refuses every edit but a quiet trip's, in older words.
const OLD_SERVICE = [/^Unknown action/, /only trips added by hand can be edited/, /cancel it and add it again instead$/]
async function problem(res: Response, fallback: string) {
  const error: string = (await res.json().catch(() => ({}))).error ?? ''
  if (res.status === 404 || OLD_SERVICE.some(re => re.test(error)))
    return 'The WhatsApp service needs redeploying before trips can be added or edited here (whatsapp-backend/deploy/k8s/DEPLOY.md).'
  return error || fallback
}

export function TripForm({ trip, onClose, onSaved }: { trip: EditableTrip | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<Form>(() => fromTrip(trip))
  // Only the flight details and notes, for a chat booking or a trip with a driver.
  const detailsOnly = !!trip && !fullyEditable(trip)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fareNote, setFareNote] = useState('')
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm(f => ({ ...f, [k]: v }))

  async function send(dryRun: boolean, withFare: boolean) {
    if (trip && detailsOnly) {
      return fetch(`/api/trips/${trip.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'edit', changes: detailsBody(form, sast(trip.scheduledAt).date), dryRun }) })
    }
    const body = toBody(form, withFare)
    return trip
      ? fetch(`/api/trips/${trip.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'edit', changes: body, dryRun }) })
      : fetch('/api/trips', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, dryRun }) })
  }

  // A dry run without a fare returns the chat's tariff for the place, distance included.
  async function workOutFare() {
    setError(''); setFareNote(''); setSaving(true)
    const res = await send(true, false)
    setSaving(false)
    if (!res.ok) { setError(await problem(res, 'Could not work out the fare')); return }
    const json = await res.json().catch(() => ({}))
    const t = json.trip ?? {}
    set('fare', t.fare != null ? String(Math.round(Number(t.fare))) : '')
    setFareNote(t.distanceKm != null ? `${Number(t.distanceKm)} km from the farm, priced on the drive there and back.` : '')
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setError(''); setSaving(true)
    const res = await send(false, true)
    setSaving(false)
    if (!res.ok) { setError(await problem(res, 'Could not save')); return }
    onSaved()
  }

  const lbl = 'mb-1 block text-xs font-medium text-gray-600'
  const inp = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-400'
  const today = new Date().toLocaleDateString('en-CA', { timeZone: SAST })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-8 shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{!trip ? 'Add a trip' : detailsOnly ? `${trip.ref}: flight & notes` : `Edit ${trip.ref}`}</h2>
          <button onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        <form onSubmit={save} className="space-y-4">
          {detailsOnly && trip && (
            <div className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
              <p className="font-medium text-gray-800">
                {trip.guestName ?? 'Guest'} · {trip.direction === 'pickup' ? 'from' : 'to'} {trip.placeName ?? 'place not set'}
              </p>
              <p>{sast(trip.scheduledAt).date} {sast(trip.scheduledAt).time}</p>
              <p className="mt-1 text-gray-500">
                {trip.addedByHand
                  ? 'A driver has this trip, so only the flight details and notes change here. To change the rest, cancel it and add it again.'
                  : 'Booked in the WhatsApp chat, so only the flight details and notes change here: the guest was quoted the rest.'}
              </p>
            </div>
          )}
          {!detailsOnly && <>
          <div>
            <label className={lbl}>Trip *</label>
            <select className={inp} value={form.direction} onChange={e => set('direction', e.target.value as Form['direction'])}>
              <option value="pickup">Collect the guest and bring them to the farm</option>
              <option value="drop">Take the guest from the farm</option>
            </select>
          </div>
          <div>
            <label className={lbl}>{form.direction === 'pickup' ? 'Collect from *' : 'Take to *'}</label>
            <select className={inp} value={form.place} onChange={e => set('place', e.target.value)}>
              {PRESETS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
              <option value="other">Somewhere else…</option>
            </select>
            {form.place === 'other' && (
              <input className={`${inp} mt-2`} required placeholder="e.g. Phabeni Gate, or a saved destination"
                value={form.placeName} onChange={e => set('placeName', e.target.value)} />
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={lbl}>{form.direction === 'pickup' ? 'Pickup date *' : 'Leave the farm on *'}</label>
              <input type="date" required min={today} className={inp} value={form.date} onChange={e => set('date', e.target.value)} />
            </div>
            <div>
              <label className={lbl}>{form.direction === 'pickup' ? 'Pickup time *' : 'Leave the farm at *'}</label>
              <input type="time" required className={inp} value={form.time} onChange={e => set('time', e.target.value)} />
            </div>
          </div>
          {form.direction === 'pickup' && form.place === 'airport' && (
            <p className="-mt-2 text-[11px] text-gray-400">Use the flight&apos;s landing time, or a little after it.</p>
          )}
          <div>
            <label className={lbl}>Guest name *</label>
            <input className={inp} required value={form.guestName} onChange={e => set('guestName', e.target.value)} />
          </div>
          <div>
            <label className={lbl}>Guest phone *</label>
            <PhoneInput value={form.guestPhone} onChange={v => set('guestPhone', v)} />
            <p className="mt-1 text-[11px] text-gray-400">The driver calls this number, and the guest gets the WhatsApp confirmation on it once you allocate a driver.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={lbl}>Room</label>
              <input className={inp} placeholder="e.g. Room 4" value={form.roomLabel} onChange={e => set('roomLabel', e.target.value)} />
            </div>
            <div>
              <label className={lbl}>Fare (R)</label>
              <div className="flex gap-2">
                <input type="number" min="0" step="1" className={inp} placeholder="Rates & rules"
                  value={form.fare} onChange={e => { set('fare', e.target.value); setFareNote('') }} />
                <button type="button" onClick={workOutFare} disabled={saving}
                  className="shrink-0 rounded-lg border border-gray-200 px-2 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-40">
                  Work out
                </button>
              </div>
            </div>
          </div>
          {fareNote && <p className="-mt-2 text-[11px] text-gray-500">{fareNote}</p>}
          {!form.fare && <p className="-mt-2 text-[11px] text-gray-400">Left blank, the fare comes from Rates &amp; rules, as for a WhatsApp booking.</p>}
          </>}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={lbl}>Flight number</label>
              <input className={`${inp} uppercase`} placeholder="e.g. FA 123" maxLength={12}
                value={form.flightNumber} onChange={e => set('flightNumber', e.target.value)} />
            </div>
            <div>
              <label className={lbl}>{form.direction === 'pickup' ? 'Lands at' : 'Flight time'}</label>
              <input type="time" className={inp} value={form.landTime}
                onChange={e => {
                  const v = e.target.value
                  // A new airport pickup is usually collected as the flight lands.
                  setForm(f => ({ ...f, landTime: v, ...(!trip && f.direction === 'pickup' && !f.time ? { time: v } : {}) }))
                }} />
            </div>
            <div>
              <label className={lbl}>On (if not the trip date)</label>
              <input type="date" className={inp} value={form.landDate} onChange={e => set('landDate', e.target.value)} />
            </div>
          </div>
          <div>
            <label className={lbl}>Notes</label>
            <textarea className={inp} rows={3} maxLength={1000}
              placeholder="e.g. 2 adults, 3 bags. Booked by email. Call on landing."
              value={form.notes} onChange={e => set('notes', e.target.value)} />
            <p className="mt-1 text-[11px] text-gray-400">Shown on the board for you. Nobody is sent these.</p>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose}
              className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={saving}
              className="rounded-lg bg-gray-900 px-6 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50">
              {saving ? 'Saving…' : trip ? 'Save changes' : 'Add trip'}
            </button>
          </div>
          <p className="text-[11px] text-gray-400">{detailsOnly ? 'Saving sends no message.' : 'Saving sends no message. Allocate a driver on the board when you are ready to confirm it.'}</p>
        </form>
      </div>
    </div>
  )
}
