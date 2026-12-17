"""What the Next.js dashboard shows on its Transportation and WhatsApp tabs.

The dashboard runs on Vercel with its own database and no connection to kanaan_hub, so
these tabs read and edit the bot's data here instead: its API routes forward to these
with X-Internal-Secret (lib/bot.ts) and hand the JSON straight to the browser. The shapes
are what those routes returned when they queried the tables with Drizzle - camelCase
keys, numerics as strings, times as ISO UTC - so the pages did not change.

Writes that message people (allocating a driver, cancelling) run the same code as the
WhatsApp buttons, so the guest, driver and Anneli are told exactly as they would be there.
"""

import math
import re
import uuid
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy import or_, select, text
from sqlalchemy.exc import IntegrityError

from app.bot import hub_db
from app.bot import trip as T
from app.bot.hub_db import db_time, now
from app.bot.places import PRESETS, distance_from_farm, preset_place, resolve_place, round_trip_km
from app.bot.roles import to_e164
from app.bot.settings_store import fare_for, load_settings
from app.routers.bot import _require_bot
from app.routers.internal import require_internal_secret

router = APIRouter(
    prefix="/dashboard", tags=["dashboard"],
    dependencies=[Depends(require_internal_secret), Depends(_require_bot)],
)

OPEN_STATUSES = ("requested", "allocated", "driver_en_route", "driver_waiting", "in_progress")
# A driver on one of these has been named to the guest, so they cannot be removed.
LIVE_STATUSES = ("allocated", "driver_en_route", "driver_waiting", "in_progress")
TRIP_ACTIONS = ("allocate", "cancel", "complete", "no_show", "edit")


# ── JSON in Drizzle's shape ──────────────────────────────────────────────────


def _camel(key: str) -> str:
    head, *rest = key.split("_")
    return head + "".join(part.title() for part in rest)


def _snake(key: str) -> str:
    return re.sub(r"[A-Z]", lambda m: f"_{m.group(0).lower()}", key)


def _value(v: Any) -> Any:
    if isinstance(v, datetime):
        # The columns hold naive UTC; JSON gets what JavaScript's Date.toJSON would.
        aware = v if v.tzinfo else v.replace(tzinfo=timezone.utc)
        return aware.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    if isinstance(v, Decimal):
        return str(v)  # node-postgres hands numerics over as strings, and the pages expect that
    return v


def _out(mapping: Any) -> dict[str, Any]:
    items = vars(mapping).items() if isinstance(mapping, hub_db.Row) else mapping.items()
    return {_camel(k): _value(v) for k, v in items}


def _text(v: Any) -> str:
    return "" if v is None else str(v).strip()


def _number(v: Any) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return math.nan


def normalise_phone(value: Any) -> Optional[str]:
    """Accepts 072 118 4460, 27721184460 or +27721184460 and returns E.164. WhatsApp
    identifies people by number, so a driver saved in the wrong shape never matches."""
    raw = re.sub(r"[\s()-]", "", _text(value))
    if not raw:
        return None
    if raw.startswith("+"):
        return raw if re.fullmatch(r"\+\d{8,15}", raw) else None
    if raw.startswith("0"):
        return f"+27{raw[1:]}"  # South African local form
    if raw.startswith("27"):
        return f"+{raw}"
    return f"+{raw}" if re.fullmatch(r"\d{8,15}", raw) else None


# ── WhatsApp tab ─────────────────────────────────────────────────────────────
# Read-only: the guests' and the drivers' chats with the bot. Anneli's own chat stays out.

# What the tab shows of a trip (the page's Trip type) - no card or payment fields.
THREAD_TRIP_COLUMNS = ("id", "ref", "status", "direction", "guest_name", "place_name", "scheduled_at", "fare")


def _event_out(e: Any) -> dict[str, Any]:
    """A trip event for the timeline. A pickup code's details (its salt and HMAC) stay in
    the database: the code is for the guest alone."""
    event = _out(e)
    if event["event"].startswith("pickup_code"):
        event["detail"] = None
    return event


@router.get("/conversations")
def conversations():
    """One row per guest or driver who has ever exchanged a message, newest activity first,
    named as the driver list or the guest's latest booking has them."""
    with hub_db.begin() as c:
        rs = c.execute(text("""
            with latest as (
                select phone, max(created_at) as last_at, count(*)::int as count,
                       count(*) filter (where direction = 'inbound')::int as inbound
                from wa_messages where role in ('guest', 'driver') group by phone
            )
            select l.phone, l.last_at, l.count, l.inbound,
                   m.body as last_body, m.direction::text as last_direction, m.role::text as role,
                   wc.step, wc.trip_id,
                   coalesce(
                       (select d.name from drivers d where d.phone = l.phone),
                       (select t.guest_name from trips t where t.guest_phone = l.phone and t.guest_name is not null
                         order by t.id desc limit 1)
                   ) as name,
                   ct.ref as trip_ref, ct.status::text as trip_status
            from latest l
            left join lateral (
                select body, direction, role from wa_messages m
                where m.phone = l.phone and m.role in ('guest', 'driver')
                order by m.created_at desc, m.id desc limit 1
            ) m on true
            left join wa_conversations wc on wc.phone = l.phone and wc.role = m.role
            left join trips ct on ct.id = wc.trip_id
            order by l.last_at desc
        """)).mappings().all()

    out = []
    for r in rs:
        row = dict(r)
        ref, status = row.pop("trip_ref"), row.pop("trip_status")
        out.append({**_out(row), "trip": {"ref": ref, "status": status} if ref else None})
    return out


@router.get("/conversations/{phone}")
def conversation(phone: str):
    """The full thread with one guest or driver, oldest first, where their conversation sits,
    and their trips: the ones a guest booked, or the ones a driver was given."""
    phone = to_e164(phone.strip())
    M, Tr, E, WC, D = hub_db.wa_messages, hub_db.trips, hub_db.trip_events, hub_db.wa_conversations, hub_db.drivers
    with hub_db.begin() as c:
        messages = c.execute(
            select(M.c.id, M.c.wa_message_id, M.c.direction, M.c.role, M.c.kind, M.c.template_name,
                   M.c.body, M.c.payload, M.c.trip_id, M.c.created_at)
            .where(M.c.phone == phone, M.c.role.in_(("guest", "driver"))).order_by(M.c.created_at, M.c.id)
        ).mappings().all()
        role = messages[-1]["role"] if messages else "guest"
        convo = c.execute(
            select(WC.c.step, WC.c.trip_id).where(WC.c.phone == phone, WC.c.role == role)
        ).mappings().first()
        driver = c.execute(select(D.c.id, D.c.name).where(D.c.phone == phone)).mappings().first()
        mine = Tr.c.guest_phone == phone
        if driver:
            mine = or_(mine, Tr.c.driver_id == driver["id"])
        trips = c.execute(
            select(*(Tr.c[k] for k in THREAD_TRIP_COLUMNS)).where(mine).order_by(Tr.c.id.desc()).limit(10)
        ).mappings().all()
        events = c.execute(
            select(E).where(E.c.trip_id.in_([t["id"] for t in trips])).order_by(E.c.at, E.c.id)
        ).mappings().all() if trips else []

    by_trip: dict[int, list[dict[str, Any]]] = {}
    for e in events:
        by_trip.setdefault(e["trip_id"], []).append(_event_out(e))
    return {
        "phone": phone,
        "role": role,
        "name": driver["name"] if driver else next((t["guest_name"] for t in trips if t["guest_name"]), None),
        "messages": [_out(m) for m in messages],
        "conversation": _out(convo) if convo else None,
        "trips": [{**_out(t), "events": by_trip.get(t["id"], [])} for t in trips],
    }


# ── dispatch board ───────────────────────────────────────────────────────────


@router.get("/trips")
def list_trips(scope: str = "today"):
    """scope=today: departing today (SAST); open: not finished, any date; all: everything."""
    Tr, D = hub_db.trips, hub_db.drivers
    stmt = select(
        Tr, D.c.name.label("driver_name"), D.c.phone.label("driver_phone"),
        D.c.plate.label("driver_plate"), D.c.vehicle.label("driver_vehicle"),
    ).select_from(Tr.outerjoin(D, Tr.c.driver_id == D.c.id))

    if scope == "today":
        # SAST is UTC+2 with no DST, so the owner's day is a fixed UTC window. The end is
        # exclusive: a trip at exactly midnight belongs to tomorrow.
        sast = now() + timedelta(hours=2)
        start = datetime(sast.year, sast.month, sast.day) - timedelta(hours=2)
        stmt = stmt.where(Tr.c.scheduled_at >= start, Tr.c.scheduled_at < start + timedelta(days=1))
    elif scope == "open":
        stmt = stmt.where(Tr.c.status.in_(OPEN_STATUSES))

    with hub_db.begin() as c:
        rs = c.execute(stmt.order_by(Tr.c.scheduled_at.desc()).limit(200)).mappings().all()
    by_card = _card_paid(r["id"] for r in rs if r["captured_at"])
    passengers = _passengers(r["id"] for r in rs)
    by_hand = _added_by_hand(r["id"] for r in rs)

    out = []
    for r in rs:
        row = dict(r)
        driver = {k: row.pop(f"driver_{k}") for k in ("name", "phone", "plate", "vehicle")}
        # A draft is a guest who abandoned the chat part-way: real, but not a booking.
        if row["status"] == "draft" and scope != "all":
            continue
        out.append({**_out(row), "paymentMethod": _payment_method(row["id"], row["captured_at"], by_card),
                    "passengers": passengers.get(row["id"]), "driver": driver if driver["name"] else None,
                    "addedByHand": row["id"] in by_hand})
    return out


def _passengers(trip_ids: Any) -> dict[int, int]:
    """How many passengers the driver said got in, per trip - the last number he typed."""
    ids = list(trip_ids)
    if not ids:
        return {}
    E = hub_db.trip_events
    with hub_db.begin() as c:
        rows = c.execute(select(E.c.trip_id, E.c.detail).where(E.c.trip_id.in_(ids), E.c.event == T.PASSENGERS)
                         .order_by(E.c.at, E.c.id)).all()
    return {trip_id: int(detail) for trip_id, detail in rows}


def _added_by_hand(trip_ids: Any) -> set[int]:
    """Which of these trips were added on the board or by the Hub's tools, not booked in the chat."""
    ids = list(trip_ids)
    if not ids:
        return set()
    E = hub_db.trip_events
    with hub_db.begin() as c:
        return set(c.execute(select(E.c.trip_id).where(E.c.trip_id.in_(ids), E.c.event == ADDED_BY_HAND)).scalars())


def _card_paid(trip_ids: Any) -> set[int]:
    """Which of these paid trips were paid on the driver's card machine - the rest via Paystack."""
    ids = list(trip_ids)
    if not ids:
        return set()
    E = hub_db.trip_events
    with hub_db.begin() as c:
        return set(c.execute(select(E.c.trip_id).where(E.c.trip_id.in_(ids), E.c.event == T.CARD_PAID_EVENT)).scalars())


def _payment_method(trip_id: int, captured_at: Any, by_card: set[int]) -> Optional[str]:
    """How a paid trip was paid: "card" (the driver's card machine) or "paystack"."""
    if not captured_at:
        return None
    return "card" if trip_id in by_card else "paystack"


def _trip_or_404(trip_id: int) -> hub_db.Row:
    trip = T.get_trip(trip_id)
    if not trip:
        raise HTTPException(404, "Not found")
    return trip


@router.get("/trips/{trip_id}")
def get_trip(trip_id: int):
    trip = _trip_or_404(trip_id)
    events = T.events_for(trip.id)
    by_card = {trip.id} if any(e.event == T.CARD_PAID_EVENT for e in events) else set()
    return {**_out(trip), "paymentMethod": _payment_method(trip.id, trip.captured_at, by_card),
            "passengers": T.passenger_count(trip), "events": [_event_out(e) for e in events],
            "addedByHand": any(e.event == ADDED_BY_HAND for e in events)}


@router.patch("/trips/{trip_id}")
def act_on_trip(trip_id: int, body: dict[str, Any] = Body(...)):
    """Manual intervention from the board, for what the chat cannot reach: a guest who
    phones instead of replying, a trip wedged because nobody tapped a button."""
    action = body.get("action")
    if action not in TRIP_ACTIONS:
        raise HTTPException(400, f"Unknown action. One of: {', '.join(TRIP_ACTIONS)}")
    trip = _trip_or_404(trip_id)

    if action == "edit":
        return _edit_trip_by_hand(trip, body.get("changes") or {}, bool(body.get("dryRun")))

    if action == "allocate":
        driver_id = _number(body.get("driverId"))
        driver = T.get_driver(int(driver_id)) if driver_id.is_integer() else None
        if not driver:
            raise HTTPException(400, "Driver not found")
        # Same transition as Anneli's pick on WhatsApp: guest confirmed, driver briefed.
        T.allocate_driver(trip.id, driver.id, "board", reassign=bool(trip.driver_id))
    elif action == "cancel" and _quiet_to_cancel(trip):
        # Added by hand and never confirmed: the guest has heard nothing from the bot, so a
        # WhatsApp "your trip has been cancelled" would only confuse them. Taken off quietly.
        if T.claim_status(trip.id, ("requested",), "cancelled", cancelled_at=now()):
            T.record(trip.id, "ops", "cancelled", body.get("reason") or "removed from the board before a driver was allocated")
    elif action == "cancel":
        T.cancel_trip(trip.id, "ops", body.get("reason") or "cancelled from the board")
    elif action == "complete":
        T.set_status(trip.id, "completed", completed_at=now())
        T.record(trip.id, "ops", "completed", "closed from the board")
    else:
        T.set_status(trip.id, "no_show")
        T.record(trip.id, "ops", "no_show", body.get("reason") or "marked from the board")

    return _out(T.get_trip(trip.id))


# ── trips added by hand ──────────────────────────────────────────────────────
# Transfers arranged outside the chat: an airport run booked by email, a guest who phoned.
# The trip is written as a waiting request and nobody is told. With no "sent_to_ops"
# event the scheduler never chases Anneli or the guest about it (scheduler._run), so it
# sits on the board as "Waiting on you" until she allocates a driver there - which then
# confirms to the guest and briefs the driver exactly as for a WhatsApp booking.

ADDED_BY_HAND = "added_by_hand"
EDITED_BY_HAND = "edited_by_hand"
SAST = timezone(timedelta(hours=2))


def _when(value: Any, field: str = "scheduledAt") -> datetime:
    """An ISO date and time; without an offset it is South African time."""
    raw = _text(value)
    if not raw:
        raise ValueError(f"{field} is required")
    try:
        at = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"{field} must be an ISO date and time, e.g. 2027-01-11T16:50 (South African time)") from None
    return (at if at.tzinfo else at.replace(tzinfo=SAST)).astimezone(timezone.utc)


def _place_by_hand(body: dict[str, Any]) -> dict[str, Any]:
    """The far end of the trip: a preset ('airport', 'perrys', 'lowveld') or a place found
    by name the way the chat finds one (saved destinations first)."""
    preset = _text(body.get("preset")).lower()
    if preset:
        place = preset_place(preset)
        if not place:
            raise ValueError(f"preset must be one of: {', '.join(PRESETS)}")
        return place
    name = _text(body.get("placeName"))
    if not name:
        raise ValueError("Give the place: preset (e.g. airport) or placeName")
    place = resolve_place(name)
    if not place:
        raise ValueError(f"Could not find '{name}'. Use a preset, or add it under Transfers > Settings first")
    return place


def _trip_values(body: dict[str, Any], current: Optional[hub_db.Row] = None) -> tuple[dict[str, Any], list[str]]:
    """The columns for a trip added by hand, from camelCase fields. With `current`, only
    the fields sent change. Returns the values and every problem found."""
    problems: list[str] = []
    values: dict[str, Any] = {}
    sent = lambda key: current is None or key in body  # noqa: E731

    if sent("direction"):
        direction = _text(body.get("direction"))
        if direction in ("pickup", "drop"):
            values["direction"] = direction
        else:
            problems.append("direction must be pickup (collect the guest at the place, bring them to the farm) "
                            "or drop (take the guest from the farm to the place)")
    if sent("guestName"):
        name = _text(body.get("guestName"))[:60]
        if name:
            values["guest_name"] = name
        else:
            problems.append("guestName is required")
    if sent("guestPhone"):
        phone = normalise_phone(body.get("guestPhone"))
        if phone:
            values["guest_phone"] = phone
        else:
            problems.append("guestPhone must be a phone number, e.g. +27721184460 or 072 118 4460: the driver calls it, "
                            "and the guest is messaged on it once a driver is allocated")
    if "roomLabel" in body:
        values["room_label"] = _text(body.get("roomLabel"))[:60] or None
    if sent("scheduledAt"):
        try:
            at = _when(body.get("scheduledAt"))
            if at <= now():
                problems.append("scheduledAt is in the past")
            else:
                values["scheduled_at"] = db_time(at)
        except ValueError as err:
            problems.append(str(err))

    place = None
    if current is None or "preset" in body or "placeName" in body:
        try:
            place = _place_by_hand(body)
            values.update(place_name=place["name"], place_lat=place["lat"], place_lng=place["lng"],
                          distance_km=place["distanceKm"], duration_min=place["durationMin"])
        except ValueError as err:
            problems.append(str(err))

    if body.get("fare") is not None:
        fare = _number(body.get("fare"))
        if math.isnan(fare) or fare < 0:
            problems.append("fare must be an amount in rand, 0 or more")
        else:
            values["fare"] = fare
    elif place is not None:
        # The chat's tariff: every km the car drives, farm to place and back, which is the
        # same either way round, or the place's fixed fare.
        values["fare"] = fare_for(round_trip_km(place, None), load_settings(), place.get("fixedFare"))
    return values, problems


# Details the owner keeps for herself: they message nobody and the guest was quoted none
# of them, so unlike the rest of a trip they can be changed on any trip, chat bookings and
# trips that already have a driver included.
DETAIL_FIELDS = ("flightNumber", "flightArrivesAt", "notes")


def _detail_values(body: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """The detail columns among the camelCase fields sent. Blank clears one."""
    values: dict[str, Any] = {}
    problems: list[str] = []
    if "flightNumber" in body:
        values["flight_number"] = re.sub(r"\s+", " ", _text(body.get("flightNumber"))).upper()[:12] or None
    if "flightArrivesAt" in body:
        if not _text(body.get("flightArrivesAt")):
            values["flight_arrives_at"] = None
        else:
            try:
                values["flight_arrives_at"] = db_time(_when(body.get("flightArrivesAt"), "flightArrivesAt"))
            except ValueError as err:
                problems.append(str(err))
    if "notes" in body:
        values["notes"] = _text(body.get("notes"))[:1000] or None
    return values, problems


@router.post("/trips")
def add_trip_by_hand(body: dict[str, Any] = Body(...)):
    """A trip arranged outside the chat. Body: direction, guestName, guestPhone,
    scheduledAt, preset or placeName, and optionally roomLabel, fare (default: the chat's
    tariff), flightNumber, flightArrivesAt, notes, note (for the history) and dryRun.
    Sends no message."""
    values, problems = _trip_values(body)
    note = _text(body.get("note"))[:500] or None
    # A caller that only knows `note` (older Claude tools) still gets it on the trip.
    details, detail_problems = _detail_values(body if "notes" in body or not note else {**body, "notes": note})
    problems += detail_problems
    if problems:
        raise HTTPException(400, "; ".join(problems))
    values.update(details)
    if body.get("dryRun"):
        return {"dryRun": True, "trip": _out({"ref": None, "status": "requested", **values}), "note": note}

    stamp = db_time(now())
    with hub_db.begin() as c:
        trip_id = c.execute(hub_db.trips.insert().values(
            ref=f"pending-{uuid.uuid4()}", status="requested", created_at=stamp, updated_at=stamp, **values,
        ).returning(hub_db.trips.c.id)).scalar_one()
        # Same KN- reference as a chat booking, which needs the id (conversation.create_trip).
        c.execute(hub_db.trips.update().where(hub_db.trips.c.id == trip_id).values(ref=f"KN-{1000 + trip_id}"))
    T.record(trip_id, "ops", ADDED_BY_HAND, note or "added from the Hub")
    return {"dryRun": False, "trip": _out(T.get_trip(trip_id)), "note": note}


def _quiet_to_cancel(trip: hub_db.Row) -> bool:
    """A trip added from the Hub that still waits for a driver: nobody has been told of it."""
    return (trip.status == "requested" and not trip.driver_id
            and any(e.event == ADDED_BY_HAND for e in T.events_for(trip.id)))


def _edit_trip_by_hand(trip: hub_db.Row, changes: dict[str, Any], dry_run: bool) -> dict[str, Any]:
    """Changes from the board. Flight details and notes (DETAIL_FIELDS) change on any trip.
    The rest - where, when, who, the fare - only on a trip added by hand that still waits
    for a driver: a chat booking's guest was quoted in the chat, and a driver has been
    briefed, and nobody would be told of the change."""
    if not isinstance(changes, dict) or not changes:
        raise HTTPException(400, "Nothing to change")
    trip_fields = sorted(k for k in changes if k not in DETAIL_FIELDS and k != "note")
    if trip_fields:
        details_only = f"only the flight number, landing time and notes can change ({', '.join(trip_fields)} sent)"
        if not any(e.event == ADDED_BY_HAND for e in T.events_for(trip.id)):
            raise HTTPException(400, f"{trip.ref} was booked in the WhatsApp chat: {details_only}")
        if trip.status != "requested" or trip.driver_id:
            raise HTTPException(400, f"{trip.ref} already has a driver or has moved on ({trip.status}): {details_only}. "
                                     "To change the rest, cancel it and add it again")
        values, problems = _trip_values(changes, trip)
    else:
        values, problems = {}, []
    details, detail_problems = _detail_values(changes)
    problems += detail_problems
    if problems:
        raise HTTPException(400, "; ".join(problems))
    values.update(details)
    if not values:
        raise HTTPException(400, "Nothing to change")
    note = _text(changes.get("note"))[:500] or None
    after = {**vars(trip), **values}
    if dry_run:
        return {"dryRun": True, "trip": _out(after), "note": note}

    stmt = hub_db.trips.update().where(hub_db.trips.c.id == trip.id)
    if trip_fields:
        # Not if a driver was allocated meanwhile: the trip fields are only free until then.
        stmt = stmt.where(hub_db.trips.c.status == "requested", hub_db.trips.c.driver_id.is_(None))
    with hub_db.begin() as c:
        if c.execute(stmt.values(**values, updated_at=db_time(now()))).rowcount == 0:
            raise HTTPException(409, f"{trip.ref} changed meanwhile (a driver was allocated?): reload the board and try again")
    changed = ", ".join(sorted(_camel(k) for k in values)) or "nothing"
    T.record(trip.id, "ops", EDITED_BY_HAND, f"{changed}{f' - {note}' if note else ''}")
    return {"dryRun": False, "trip": _out(T.get_trip(trip.id)), "note": note}


# ── day trip requests ────────────────────────────────────────────────────────


@router.get("/day-trips")
def day_trip_requests():
    """Guests who asked for a Day Trip in the chat (not offered yet - they were told "coming
    soon"): how many in all, and the latest, newest first - who asked, for what day and
    time, and where each request stands."""
    from sqlalchemy import func

    from app.db import SessionLocal  # kept in the service's own database (migrations/003)
    from app.models import DayTripRequest as D

    with SessionLocal() as db:
        count = db.scalar(select(func.count()).select_from(D))
        rows = db.scalars(select(D).order_by(D.created_at.desc()).limit(500)).all()
    return {"count": count, "requests": [{
        "id": r.id, "phone": r.phone_number, "guestName": r.guest_name, "requestType": r.request_type,
        "status": r.status, "requestedFor": _value(r.requested_for), "leaveNow": r.leave_now, "createdAt": _value(r.created_at),
    } for r in rows]}


# ── drivers ──────────────────────────────────────────────────────────────────


@router.get("/drivers")
def list_drivers():
    D = hub_db.drivers
    with hub_db.begin() as c:
        return [_out(r) for r in c.execute(select(D).order_by(D.c.name)).mappings()]


@router.post("/drivers")
def add_driver(body: dict[str, Any] = Body(...)):
    name, plate = _text(body.get("name")), _text(body.get("plate"))
    phone = normalise_phone(body.get("phone"))
    if not name:
        raise HTTPException(400, "Name is required")
    if not plate:
        raise HTTPException(400, "Registration is required")
    if not phone:
        raise HTTPException(400, "A valid WhatsApp number is required")

    D = hub_db.drivers
    values = {
        "name": name, "plate": plate, "phone": phone,
        "vehicle": _text(body.get("vehicle")) or None,
        "active": True if body.get("active") is None else bool(body["active"]),
        "on_duty": True if body.get("onDuty") is None else bool(body["onDuty"]),
    }
    try:
        with hub_db.begin() as c:
            return _out(c.execute(D.insert().values(**values).returning(D)).mappings().one())
    except IntegrityError:
        # phone is unique: two drivers on one number would make their replies ambiguous.
        raise HTTPException(409, "A driver with that number already exists")


@router.patch("/drivers/{driver_id}")
def edit_driver(driver_id: int, body: dict[str, Any] = Body(...)):
    patch: dict[str, Any] = {}
    for key in ("name", "plate"):
        if key in body:
            patch[key] = _text(body[key])
    if "vehicle" in body:
        patch["vehicle"] = _text(body["vehicle"]) or None
    if "active" in body:
        patch["active"] = bool(body["active"])
    if "onDuty" in body:
        patch["on_duty"] = bool(body["onDuty"])
    if "phone" in body:
        phone = normalise_phone(body["phone"])
        if not phone:
            raise HTTPException(400, "A valid WhatsApp number is required")
        patch["phone"] = phone

    D = hub_db.drivers
    try:
        with hub_db.begin() as c:
            if patch:
                r = c.execute(D.update().where(D.c.id == driver_id).values(**patch).returning(D)).mappings().first()
            else:
                r = c.execute(select(D).where(D.c.id == driver_id)).mappings().first()
    except IntegrityError:
        raise HTTPException(409, "A driver with that number already exists")
    if not r:
        raise HTTPException(404, "Not found")
    return _out(r)


@router.delete("/drivers/{driver_id}")
def remove_driver(driver_id: int):
    """Deactivates rather than deletes: trips reference the driver, and the history has to
    stay readable. A driver on a live trip has been named to the guest, so not them."""
    D, Tr = hub_db.drivers, hub_db.trips
    with hub_db.begin() as c:
        live = c.execute(
            select(Tr.c.ref).where(Tr.c.driver_id == driver_id, Tr.c.status.in_(LIVE_STATUSES))
        ).scalars().all()
        if live:
            raise HTTPException(
                409, f"Still on {len(live)} live trip(s): {', '.join(live)}. Set them off duty instead.")
        r = c.execute(
            D.update().where(D.c.id == driver_id).values(active=False, on_duty=False).returning(D)
        ).mappings().first()
    if not r:
        raise HTTPException(404, "Not found")
    return _out(r)


# ── destinations ─────────────────────────────────────────────────────────────


def clean_aliases(value: Any) -> Optional[str]:
    """Lowercased and de-duplicated: the matcher compares against lowercase guest text."""
    aliases = [a.strip().lower() for a in _text(value).split(",")]
    unique = list(dict.fromkeys(a for a in aliases if a))
    return ", ".join(unique) if unique else None


def _fixed_fare(value: Any) -> Optional[float]:
    if value is None or value == "":
        return None
    fare = _number(value)
    if not math.isfinite(fare) or fare < 0:
        raise HTTPException(400, "Fixed fare must be a positive amount")
    return fare


def _coordinate(body: dict[str, Any], key: str) -> float:
    low, high = (-90, 90) if key == "lat" else (-180, 180)
    v = _number(body.get(key))
    if not math.isfinite(v) or v < low or v > high:
        raise HTTPException(400, f"{key} must be between {low} and {high}")
    return v


def _with_distance(r: Any) -> dict[str, Any]:
    # Derived from the coordinates on read, so moving the farm pin corrects every
    # destination at once. Google Routes answers are cached in places.py.
    return {**_out(r), **distance_from_farm(float(r["lat"]), float(r["lng"]))}


@router.get("/destinations")
def list_destinations():
    Ds = hub_db.destinations
    with hub_db.begin() as c:
        rs = c.execute(select(Ds).order_by(Ds.c.name)).mappings().all()
    return [_with_distance(r) for r in rs]


@router.post("/destinations")
def add_destination(body: dict[str, Any] = Body(...)):
    name = _text(body.get("name"))
    if not name:
        raise HTTPException(400, "Name is required")
    values = {
        "name": name,
        "aliases": clean_aliases(body.get("aliases")),
        "lat": _coordinate(body, "lat"),
        "lng": _coordinate(body, "lng"),
        "fixed_fare": _fixed_fare(body.get("fixedFare")),
        "active": True if body.get("active") is None else bool(body["active"]),
    }
    Ds = hub_db.destinations
    try:
        with hub_db.begin() as c:
            r = c.execute(Ds.insert().values(**values).returning(Ds)).mappings().one()
    except IntegrityError:
        raise HTTPException(409, "A destination with that name already exists")
    return _with_distance(r)


@router.patch("/destinations/{destination_id}")
def edit_destination(destination_id: int, body: dict[str, Any] = Body(...)):
    patch: dict[str, Any] = {}
    if "name" in body:
        patch["name"] = _text(body["name"])
    if "aliases" in body:
        patch["aliases"] = clean_aliases(body["aliases"])
    if "active" in body:
        patch["active"] = bool(body["active"])
    if "fixedFare" in body:
        patch["fixed_fare"] = _fixed_fare(body["fixedFare"])
    for key in ("lat", "lng"):
        if key in body:
            patch[key] = _coordinate(body, key)

    Ds = hub_db.destinations
    try:
        with hub_db.begin() as c:
            if patch:
                r = c.execute(Ds.update().where(Ds.c.id == destination_id).values(**patch).returning(Ds)).mappings().first()
            else:
                r = c.execute(select(Ds).where(Ds.c.id == destination_id)).mappings().first()
    except IntegrityError:
        raise HTTPException(409, "A destination with that name already exists")
    if not r:
        raise HTTPException(404, "Not found")
    return _with_distance(r)


@router.delete("/destinations/{destination_id}")
def remove_destination(destination_id: int):
    # Trips keep the place as text, not a reference, so no past trip is orphaned.
    Ds = hub_db.destinations
    with hub_db.begin() as c:
        r = c.execute(Ds.delete().where(Ds.c.id == destination_id).returning(Ds.c.id)).first()
    if not r:
        raise HTTPException(404, "Not found")
    return {"ok": True}


# ── rates & rules ────────────────────────────────────────────────────────────

MONEY = ("farePerKm", "fareMinimum", "noShowFee")
WHOLE = ("maxChatKm", "opsResponseMin", "noShowWaitMin", "holdBeforeMin", "driverNudgeMin", "maxLeadDays")
FLAGS = ("chargeNoShow", "muteOpsCommentary")
PHONES = ("opsWhatsapp", "opsEscalationWhatsapp")
HHMM = re.compile(r"([01]\d|2[0-3]):[0-5]\d")


def _settings_out() -> dict[str, Any]:
    return {_camel(k): v for k, v in asdict(load_settings()).items()}


@router.get("/transfer-settings")
def get_transfer_settings():
    return _settings_out()


@router.patch("/transfer-settings")
def edit_transfer_settings(body: dict[str, Any] = Body(...)):
    patch: dict[str, Any] = {}

    for key in MONEY:
        if key not in body:
            continue
        if body[key] is None or body[key] == "":
            patch[key] = None
            continue
        v = _number(body[key])
        if not math.isfinite(v) or v < 0:
            raise HTTPException(400, f"{key} must be a positive amount")
        patch[key] = v

    for key in WHOLE:
        if key not in body:
            continue
        v = _number(body[key])
        if not v.is_integer() or v < 0:
            raise HTTPException(400, f"{key} must be a whole number of minutes, km or days")
        patch[key] = int(v)

    # Zero would leave no ride able to start.
    if "maxPassengers" in body:
        v = _number(body["maxPassengers"])
        if not v.is_integer() or v < 1:
            raise HTTPException(400, "maxPassengers must be a whole number of at least 1")
        patch["maxPassengers"] = int(v)

    for key in FLAGS:
        if key in body:
            patch[key] = bool(body[key])

    for key in PHONES:
        if key not in body:
            continue
        if not body[key]:
            patch[key] = None
            continue
        phone = normalise_phone(body[key])
        if not phone:
            raise HTTPException(400, f"{key} is not a valid number")
        patch[key] = phone

    if "opsPhone" in body:
        patch["opsPhone"] = _text(body["opsPhone"]) or None

    for key in ("serviceStart", "serviceEnd"):
        if key not in body:
            continue
        if not body[key]:
            patch[key] = None
            continue
        if not HHMM.fullmatch(str(body[key])):
            raise HTTPException(400, f"{key} must be HH:MM")
        patch[key] = str(body[key])

    # Charging a no-show with no fee set would take the full fare by accident.
    merged = {**_settings_out(), **patch}
    if merged["chargeNoShow"] and not merged["noShowFee"]:
        raise HTTPException(400, "Set a no-show fee before switching no-show charging on")

    S = hub_db.transfer_settings
    values = {_snake(k): v for k, v in patch.items()}
    with hub_db.begin() as c:
        # One row: created on the first save, updated after.
        existing = c.execute(select(S.c.id).order_by(S.c.id).limit(1)).scalar()
        if existing is None:
            c.execute(S.insert().values(**values))
        else:
            c.execute(S.update().where(S.c.id == existing).values(**values, updated_at=db_time(now())))
    return _settings_out()
