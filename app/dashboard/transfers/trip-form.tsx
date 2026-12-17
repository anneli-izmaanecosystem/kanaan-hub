'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import { PhoneInput } from '@/components/phone-input'

// Adding a transfer that did not come through the WhatsApp chat (a guest who phoned or
// emailed), and correcting one while it still waits for a driver. Saving messages nobody:
// the trip waits on the board as "Waiting on you", and allocating a driver there is what
// tells the guest and the driver, exactly as for a chat booking.

const SAST = 'Africa/Johannesburg'

/** The chat's one-tap places (whatsapp-backend/app/bot/places.py PRESETS). */
const PRESETS = [
  { key: 'airport', label: 'Kruger Intl Airport (MQP)', name: 'Kruger Mpumalanga International Airport' },
  { key: 'perrys',  label: "Perry's Bridge, Hazyview",  name: "Perry's Bridge Trading Post, Hazyview" },
  { key: 'lowveld', label: 'Lowveld Mall (Engen)',     name: 'Lowveld Mall (Engen), Hazyview' },
] as const

export type EditableTrip = {
  id: number; ref: string; direction: string
  guestName: string | null; guestPhone: string; roomLabel: string | null
  placeName: string | null; scheduledAt: string | null; fare: string | null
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
  note: string
}

function fromTrip(t: EditableTrip | null): Form {
  const preset = PRESETS.find(p => p.name === t?.placeName)
  const at = t?.scheduledAt ? new Date(t.scheduledAt) : null
  return {
    direction: t?.direction === 'drop' ? 'drop' : 'pickup',
    place: t ? (preset?.key ?? 'other') : 'airport',
    placeName: t && !preset ? (t.placeName ?? '') : '',
    date: at ? at.toLocaleDateString('en-CA', { timeZone: SAST }) : '',
    time: at ? at.toLocaleTimeString('en-GB', { timeZone: SAST, hour: '2-digit', minute: '2-digit', hour12: false }) : '',
    guestName: t?.guestName ?? '',
    guestPhone: t?.guestPhone ?? '',
    roomLabel: t?.roomLabel ?? '',
    fare: t?.fare != null ? String(Number(t.fare)) : '',
    note: '',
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
    ...(f.note.trim() ? { note: f.note.trim() } : {}),
  }
}

// Adding and editing trips lives in the WhatsApp service, which is deployed apart from the
// Hub: until it is redeployed it answers 404 (add) or "Unknown action" (edit).
async function problem(res: Response, fallback: string) {
  const error: string = (await res.json().catch(() => ({}))).error ?? ''
  if (res.status === 404 || error.startsWith('Unknown action'))
    return 'The WhatsApp service needs redeploying before trips can be added or edited here (whatsapp-backend/deploy/k8s/DEPLOY.md).'
  return error || fallback
}

export function TripForm({ trip, onClose, onSaved }: { trip: EditableTrip | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<Form>(() => fromTrip(trip))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fareNote, setFareNote] = useState('')
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm(f => ({ ...f, [k]: v }))

  async function send(dryRun: boolean, withFare: boolean) {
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
          <h2 className="text-lg font-semibold">{trip ? `Edit ${trip.ref}` : 'Add a trip'}</h2>
          <button onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        <form onSubmit={save} className="space-y-4">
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
          <div>
            <label className={lbl}>Note</label>
            <input className={inp} placeholder="e.g. Flight FA 123, booked by email" value={form.note} onChange={e => set('note', e.target.value)} />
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
          <p className="text-[11px] text-gray-400">Saving sends no message. Allocate a driver on the board when you are ready to confirm it.</p>
        </form>
      </div>
    </div>
  )
}
