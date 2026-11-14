"""Test scenarios you can watch: each one plays a booking through the three simulator
phones at a readable pace and checks what each person sees. Every check is tagged with
the correction(s) it proves (corrections.json), so the tracker shows live which of the
user's corrections are verified.

Runs in a background thread inside the simulator; the page polls /sim/scenarios/status.
"""

import json
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

from sqlalchemy import text

from app.bot import hub_db, trip as T
from app.config import get_settings

HERE = Path(__file__).parent
PACE = 0.9  # seconds between taps, so the chat can be followed live

state: dict[str, Any] = {"running": False, "current": None, "results": [], "finished_at": None}
_run_lock = threading.Lock()


def corrections() -> list[dict[str, Any]]:
    return json.loads((HERE / "corrections.json").read_text(encoding="utf-8"))


# ── driving the phones ───────────────────────────────────────────────────────


def _sim():
    import app.sim as sim  # late: app.sim imports this module
    return sim


def _mark() -> int:
    return len(_sim()._log)


def _since(i: int) -> list[dict[str, Any]]:
    with _sim()._lock:
        return list(_sim()._log[i:])


def _out(ms: list[dict[str, Any]], role: str, pred: Callable[[dict[str, Any]], bool] = lambda m: True) -> Optional[dict[str, Any]]:
    xs = [m for m in ms if m["dir"] == "out" and m["role"] == role and pred(m)]
    return xs[-1] if xs else None


def _do(role: str, pause: bool = True, **kw) -> list[dict[str, Any]]:
    if pause:
        time.sleep(PACE)
    i = _mark()
    sim = _sim()
    sim.send(sim.Send(role=role, **kw))
    return _since(i)


def _pay(ms: list[dict[str, Any]], outcome: str) -> list[dict[str, Any]]:
    link = _out(ms, "guest", lambda m: m.get("cta"))
    time.sleep(PACE)
    i = _mark()
    _sim().pay(link["cta"]["url"].rsplit("/", 1)[1], outcome)
    return _since(i)


def _ids(m: Optional[dict[str, Any]]) -> list[str]:
    return [b["id"] for b in (m or {}).get("buttons", [])]


def _google_review(m: dict[str, Any]) -> bool:
    """The ride's last message to the guest: the Google review card, its button opening
    Kanaan's review page on Google Maps."""
    return (m.get("template") == T.GOOGLE_REVIEW_TEMPLATE and bool(m.get("cta"))
            and m["cta"]["url"] == get_settings().kanaan_google_review_url)


def _rows(m: Optional[dict[str, Any]]) -> list[str]:
    return [r["id"] for r in ((m or {}).get("list") or {}).get("rows", [])]


def _check(name: str, ok: bool, ids: list[str]) -> None:
    state["results"].append({"scenario": state["current"], "check": name, "ok": bool(ok), "corrections": ids})


def _latest_trip() -> Any:
    with hub_db.begin() as c:
        return c.execute(text("select * from trips order by id desc limit 1")).mappings().first()


def _close_leftovers() -> None:
    """Quietly ends any trip a previous run left open, so each scenario starts clean."""
    with hub_db.begin() as c:
        c.execute(text("update trips set status = 'cancelled' where status in "
                       "('draft','requested','allocated','driver_en_route','driver_waiting','in_progress')"))


def _book(to_id: str, to_title: str, frm_id: str = "from:farm", frm_title: str = "Kanaan Guest Farm",
          name: str = "Sam Botha") -> list[dict[str, Any]]:
    """Guest: hi -> Book a car -> Now -> One Way Trip -> pickup -> drop-off -> Yes -> name. Returns all messages."""
    log: list[dict[str, Any]] = []
    ms = _do("guest", kind="text", text="hi"); log += ms
    ms = _do("guest", kind="button", id="book", title="Book a car", context=_out(ms, "guest")["wamid"]); log += ms
    ms = _do("guest", kind="button", id="when:now", title="Now", context=_out(ms, "guest")["wamid"]); log += ms
    ms = _do("guest", kind="button", id="trip:one_way", title="One Way Trip", context=_out(ms, "guest", lambda m: m["buttons"])["wamid"]); log += ms
    ms = _do("guest", kind="list", id=frm_id, title=frm_title, context=_out(ms, "guest", lambda m: m.get("list"))["wamid"]); log += ms
    ms = _do("guest", kind="list", id=to_id, title=to_title, context=_out(ms, "guest", lambda m: m.get("list"))["wamid"]); log += ms
    ms = _do("guest", kind="button", id="place:yes", title="Yes, that one", context=_out(ms, "guest", lambda m: m["buttons"])["wamid"]); log += ms
    ms = _do("guest", kind="text", text=name); log += ms
    return log


def _accept(ms: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Guest sends the request, Anneli accepts and picks the driver."""
    log: list[dict[str, Any]] = []
    ms = _do("guest", kind="button", id="quote:confirm", title="Send request", context=_out(ms, "guest", lambda m: m["buttons"])["wamid"]); log += ms
    card = _out(ms, "ops", lambda m: m.get("template"))
    ms = _do("ops", kind="template", title="Accept", context=card["wamid"]); log += ms
    ms = _do("ops", kind="list", id="driver:1", title="Test Driver - MP 1166", context=_out(ms, "ops", lambda m: m.get("list"))["wamid"]); log += ms
    return log


def _code(ms: list[dict[str, Any]]) -> Optional[str]:
    """The pickup code in the guest's 'Driver Verification' message."""
    m = _out(ms, "guest", lambda m: m["text"].startswith("Driver Verification"))
    found = re.search(r"\b(\d{6})\b", m["text"]) if m else None
    return found.group(1) if found else None


def _consent(url: str) -> tuple[Any, Any]:
    """The page the guest's Pay now opens, and what tapping Agree on it does."""
    from fastapi.testclient import TestClient
    from app.main import app
    client = TestClient(app)
    return client.get(url), client.post(url, follow_redirects=False)


def _board_method(trip_id: int) -> Optional[str]:
    """How the admin board says the trip was paid."""
    from app.routers.dashboard import list_trips
    return next((t["paymentMethod"] for t in list_trips("all") if t["id"] == trip_id), None)


def _no_duplicates(log: list[dict[str, Any]]) -> bool:
    return not any("DUPLICATE" in (m.get("warn") or "") for m in log)


# ── the scenarios ────────────────────────────────────────────────────────────


def s_farm_pay_now() -> None:
    """Farm -> Perry's Bridge, pay now after acceptance, full ride and review."""
    from app.routers.dashboard import day_trip_requests
    day_trips_before = day_trip_requests()["count"]
    log = _book("to:preset:perrys", "Perry's Bridge")
    _check("One Way Trip: no Day Trip request is kept", day_trip_requests()["count"] == day_trips_before, ["C40"])
    pickup_q = next(m for m in log if m["dir"] == "out" and "Where should the driver collect you?" in m["text"])
    _check("Pickup is a dropdown with Kanaan, Perry's Bridge, Lowveld Mall (Engen), the airport, my location, somewhere else",
           _rows(pickup_q) == ["from:farm", "from:preset:perrys", "from:preset:lowveld", "from:preset:airport", "from:location", "from:other"],
           ["C10"])
    dest_q = next(m for m in log if m["dir"] == "out" and "Where are you going?" in m["text"])
    _check("Drop-off is the same dropdown (without the pickup)", "to:preset:perrys" in _rows(dest_q) and "to:farm" not in _rows(dest_q), ["C15", "C10"])
    _check("Choosing Perry's Bridge shares its map pin", any(m["kind"] == "location" and "Perry's Bridge" in m["text"] for m in log), ["C10"])
    quote = _out(log, "guest", lambda m: "Please confirm" in m["text"])
    _check("Quote shows Name and Phone", "Name: Sam Botha" in quote["text"] and "Phone: +27 00 000 0003" in quote["text"], ["C12"])
    _check("Quote wording: 'We are checking driver availability ... No payment is required until your car is confirmed.'",
           "We are checking driver availability and will confirm your booking as soon as possible. No payment is required until your car is confirmed."
           in quote["text"], ["C09"])
    # The drives the bot measured (road distance with an OpenRouteService key, else the
    # straight-line estimate) and the fare the rate makes of the whole round trip.
    from app.bot.places import PRESETS, distance_from_farm, round_trip_km
    from app.bot.settings_store import fare_for, load_settings
    leg = distance_from_farm(PRESETS["perrys"]["lat"], PRESETS["perrys"]["lng"])
    loop = round_trip_km(None, PRESETS["perrys"])
    fare = f"{fare_for(loop, load_settings()):g}"
    _check(f"Fare R {fare}: the per-km rate on the {loop:g} km {'road' if not leg['estimated'] else 'estimated'} round trip "
           "Kanaan -> Perry's Bridge -> Kanaan, no base fare, never below the minimum",
           f"Fare: R {fare}\n" in quote["text"], ["C13", "C41", "C46"])
    _check(f"The quote shows the fare and the {leg['durationMin']}-minute drive, but no km",
           f"About {leg['durationMin']} minutes" in quote["text"] and " km" not in quote["text"], ["C46"])
    _check("No payment button before the request is accepted", not any(i.startswith("guest:pay") for m in log for i in _ids(m)), ["C01"])
    ms = _accept(log); log += ms
    confirmed = _out(ms, "guest", lambda m: (m.get("template") or "").startswith("kn_guest_trip_confirmed"))
    offer = _out(ms, "guest", lambda m: "guest:pay:now" in _ids(m))
    _check("Payment is offered only after Anneli accepts", offer is not None, ["C01"])
    _check("'Your car is confirmed' comes first, then the fare with 'Pay now' and 'Pay later'",
           bool(confirmed and offer and ms.index(confirmed) < ms.index(offer) and _ids(offer) == ["guest:pay:now", "guest:pay:later"]), ["C29", "C38"])
    _check("The confirmation has no cancel button (kn_guest_trip_confirmed_v4)",
           bool(confirmed and confirmed["template"] == "kn_guest_trip_confirmed_v4" and not confirmed["buttons"]), ["C28"])
    after_confirmed = ms[ms.index(confirmed):] if confirmed else ms
    _check("No cancel button anywhere on the guest's screen once the car is confirmed",
           not any("cancel" in b["title"].lower() for m in after_confirmed if m["role"] == "guest" for b in m["buttons"]), ["C28"])
    card = _out(ms, "driver", lambda m: (m.get("template") or "").startswith("kn_driver_new_trip"))
    _check("Driver's new-trip card has only 'Noted' (no 'I cannot take it')",
           card and card["template"] == "kn_driver_new_trip_v2" and [b["title"] for b in card["buttons"]] == ["Noted"], ["C04"])
    _check("Driver's new-trip card shows the guest's full name and phone number",
           bool(card and "Guest: Sam Botha - +27 00 000 0003" in card["text"]), ["C25"])
    pins = [m for m in ms if m["role"] == "driver" and m["kind"] == "location"]
    _check("After the new-trip card, only the guest's pickup point is shown (Kanaan Guest Farm), not the drop-off",
           bool(card and len(pins) == 1 and "Pickup: Kanaan Guest Farm" in pins[0]["text"] and ms.index(card) < ms.index(pins[0])), ["C26"])
    reminder = _out(ms, "driver", lambda m: (m.get("template") or "").startswith("kn_driver_trip_reminder"))
    _check("Driver's 'I have left' card has no 'I cannot make it' button",
           bool(reminder and [b["title"] for b in reminder["buttons"]] == ["I have left"]), ["C27"])
    ms = _do("guest", kind="text", text="cancel"); log += ms
    _check("Typing 'cancel' once confirmed: turned down (call Anneli), Anneli told, the trip stands",
           bool(_out(ms, "guest", lambda m: "can no longer be cancelled" in m["text"]) and _out(ms, "ops", lambda m: "asked to cancel" in m["text"])
                and _latest_trip()["status"] == "allocated"), ["C28"])
    ms = _do("guest", kind="button", id="guest:pay:now", title="Pay now", context=offer["wamid"]); log += ms
    from app.routers.payments import PAYSTACK_PRIVACY_URL
    link = _out(ms, "guest", lambda m: m.get("cta"))
    page, agreed = _consent(link["cta"]["url"]) if link else (None, None)
    _check("'Pay now' opens a page with Paystack's privacy policy and an 'Agree' button - not Paystack straight away",
           bool(link and link["cta"]["url"].startswith("/payments/pay/") and page.status_code == 200
                and PAYSTACK_PRIVACY_URL in page.text and ">Agree</button>" in page.text), ["C38"])
    _check("'Agree' goes on to Paystack's payment page (here, the simulated one)",
           bool(agreed is not None and agreed.status_code == 303 and agreed.headers["location"].startswith("/sim/pay/")), ["C38"])
    ms = _pay(ms, "success"); log += ms
    _check("Paid: guest, driver and Anneli are each told",
           _out(ms, "guest", lambda m: f"Payment of R {fare} received" in m["text"]) and _out(ms, "driver", lambda m: "has paid" in m["text"])
           and _out(ms, "ops", lambda m: "paid by card" in m["text"]), ["C06"])
    ms = _do("driver", kind="template", title="I have left"); log += ms
    ms = _do("driver", kind="button", id="driver:arrived", title="I have arrived", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    arrived = _out(ms, "guest", lambda m: m.get("template"))
    _check("'I have arrived': the guest is asked 'Can you see him?' and the driver gets no 'Ride started' yet",
           bool(arrived and arrived["template"] == "kn_guest_driver_arrived")
           and not any("driver:started" in _ids(m) for m in ms if m["role"] == "driver"), ["C30"])
    ms = _do("guest", kind="template", title="Yes, I can see him", context=arrived["wamid"]); log += ms
    code = _code(ms)
    _check("'Yes, I can see him': the guest - and only the guest - gets a 6-digit verification code; no 'Ride started' yet",
           bool(code) and not any(code in m["text"] for m in ms if m["role"] != "guest")
           and _latest_trip()["status"] == "driver_waiting" and not any("driver:started" in _ids(m) for m in ms), ["C37"])
    _check("The driver is asked to type the code", _out(ms, "driver", lambda m: "Guest Pickup Verification" in m["text"]), ["C37"])
    _check("The driver is asked how many passengers are getting in, with the maximum",
           _out(ms, "driver", lambda m: "Guest Pickup Verification" in m["text"] and "How many passengers are getting in?" in m["text"]
                and "(maximum " in m["text"]), ["C42"])
    ms = _do("driver", kind="text", text=f"{(int(code or 0) + 1) % 1_000_000:06d}"); log += ms
    _check("A wrong code is refused ('Invalid verification code'); the ride does not move",
           _out(ms, "driver", lambda m: "Invalid verification code" in m["text"]) and _latest_trip()["status"] == "driver_waiting", ["C37"])
    ms = _do("driver", kind="text", text="2"); log += ms
    _check("The driver types 2 passengers: noted, and he is asked for the code - no 'Ride started' yet",
           _out(ms, "driver", lambda m: m["text"].startswith("2 passengers noted.")) and not any("driver:started" in _ids(m) for m in ms), ["C42"])
    ms = _do("driver", kind="text", text=code or ""); log += ms
    _check("The right code: 'Pickup Verified', the driver gets 'Ride started' - and the ride has still not started",
           _latest_trip()["status"] == "driver_waiting" and _ids(_out(ms, "driver", lambda m: m["buttons"])) == ["driver:started"]
           and _out(ms, "driver", lambda m: m["text"].startswith("Pickup Verified")), ["C37", "C17", "C07"])
    _check("'Ride started' reaches the driver once in the whole trip",
           sum(1 for m in log if m["role"] == "driver" and "driver:started" in _ids(m)) == 1, ["C30", "C14"])
    ms = _do("driver", kind="button", id="driver:started", title="Ride started", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    _check("Driver's 'Ride started': guest is told the ride started", _out(ms, "guest", lambda m: m.get("template") == "kn_guest_ride_started"), ["C07"])
    _check("After 'Ride started' the driver gets 'Reached destination' (not 'Ride complete')",
           _ids(_out(ms, "driver", lambda m: m["buttons"])) == ["driver:reached"], ["C31"])
    _check("The drop-off pin comes with 'Ride started', for directions",
           _out(ms, "driver", lambda m: m["kind"] == "location" and "Drop-off: Perry's Bridge" in m["text"]) is not None, ["C26"])
    ms = _do("driver", kind="button", id="driver:reached", title="Reached destination", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    _check("Already paid: no 'Pay now' for the guest at the destination; the driver gets 'Ride complete'",
           not _out(ms, "guest", lambda m: m.get("cta")) and _ids(_out(ms, "driver", lambda m: m["buttons"])) == ["driver:complete"], ["C31", "C18"])
    ms = _do("driver", kind="button", id="driver:complete", title="Ride complete", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    review = _out(ms, "guest", _google_review)
    _check("Paid, so the Google Maps review button comes at ride complete - no 1-5 star rating",
           bool(review) and not _out(ms, "guest", lambda m: m.get("list")), ["C05", "C47"])
    on_way = next((m for m in log if m.get("template") == "kn_guest_driver_on_way_v2"), None)
    closed = _out(ms, "ops", lambda m: m.get("template") == "kn_ops_trip_closed_v3")
    _check("New template wording is what is sent: driver on the way (no 'Good morning'), Anneli's trip closed (driver closed the ride)",
           bool(on_way and "Good morning" not in on_way["text"] and closed and "driver has closed the ride" in closed["text"]), ["C22"])
    _check("The ride's last message has something to tap: 'Review us on Google' opens Kanaan's Google Maps review page",
           bool(review) and review["cta"]["label"] == "Review us on Google" and _out(log, "guest") is review, ["C08", "C47"])
    _check("No duplicate messages in this booking", _no_duplicates(log), ["C14", "C19"])


def s_between_places_pay_at_destination() -> None:
    """Airport -> Perry's Bridge (neither the farm), paid at the destination, old-button tap."""
    log = _book("to:preset:perrys", "Perry's Bridge", "from:preset:airport", "Kruger Intl Airport")
    dest_q = next(m for m in log if m["dir"] == "out" and "Where are you going?" in m["text"])
    _check("Airport pickup: drop-off dropdown offers Kanaan and the other places, not the airport",
           "to:farm" in _rows(dest_q) and "to:preset:perrys" in _rows(dest_q) and "to:preset:airport" not in _rows(dest_q), ["C15"])
    _check("'We will collect you at ...' shows no distance from Kanaan", " km" not in dest_q["text"], ["C11"])
    from app.bot.places import PRESETS, distance_between, distance_from_farm
    from app.bot.when import format_duration
    eta = next((m for m in log if m["dir"] == "out" and m["text"].startswith("Estimated Driver Arrival")), None)
    drive = distance_from_farm(PRESETS["airport"]["lat"], PRESETS["airport"]["lng"])["durationMin"]
    _check("Car wanted now from the airport: 'Your driver is estimated to reach your pickup location at HH:MM South Africa time'",
           bool(eta and re.search(r"at \d{2}:\d{2} (South Africa time|on .+\(South Africa time\))\.", eta["text"])), ["C36"])
    _check(f"The estimate uses the existing {drive}-minute drive to the pickup, shown as the travel time",
           bool(eta and f"Estimated travel time: {format_duration(drive)}." in eta["text"]), ["C36"])
    _check("The estimate comes before 'Where are you going?'", bool(eta and log.index(eta) < log.index(dest_q)), ["C36"])
    confirm = next(m for m in log if m["dir"] == "out" and "Is this the right spot?" in m["text"])
    leg = distance_between(PRESETS["airport"]["lat"], PRESETS["airport"]["lng"], PRESETS["perrys"]["lat"], PRESETS["perrys"]["lng"])
    _check(f"Airport -> Perry's Bridge confirmed with the {leg['durationMin']}-minute drive between them, not from the farm - and no km",
           "Perry's Bridge" in confirm["text"] and f"About {leg['durationMin']} minutes" in confirm["text"] and " km" not in confirm["text"],
           ["C15", "C46"])
    from app.bot.places import round_trip_km
    from app.bot.settings_store import fare_for, load_settings
    loop = round_trip_km(PRESETS["airport"], PRESETS["perrys"])
    fare = f"{fare_for(loop, load_settings()):g}"
    quote = _out(log, "guest", lambda m: "Please confirm" in m["text"])
    _check(f"Fare R {fare} on the {loop:g} km round trip: Kanaan -> the airport (empty) -> Perry's Bridge (with the guest) "
           "-> Kanaan (empty)", bool(quote) and f"Fare: R {fare}\n" in quote["text"], ["C46"])
    ms = _accept(log); log += ms
    pins = [m for m in ms if m["role"] == "driver" and m["kind"] == "location"]
    _check("Driver gets only the pickup pin (the airport), not the drop-off",
           len(pins) == 1 and "Pickup: Kruger" in pins[0]["text"], ["C26", "C15"])
    _check("The fare message has 'Pay now' and 'Pay later'",
           _ids(_out(ms, "guest", lambda m: m["buttons"])) == ["guest:pay:now", "guest:pay:later"], ["C29", "C38"])
    # The guest does not pay up front.
    ms = _do("driver", kind="template", title="I have left"); log += ms
    arrived_q = _out(ms, "driver", lambda m: m["buttons"])
    ms = _do("driver", kind="button", id="driver:arrived", title="I have arrived", context=arrived_q["wamid"]); log += ms
    arrived = _out(ms, "guest", lambda m: m.get("template"))
    ms = _do("guest", kind="template", title="Yes, I can see him", context=arrived["wamid"]); log += ms
    code = _code(ms)
    ms = _do("driver", kind="text", text="2"); log += ms
    ms = _do("driver", kind="text", text=code or ""); log += ms
    ms = _do("driver", kind="button", id="driver:started", title="Ride started", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    _check("Ride started unpaid: no payment link yet - it comes at the destination", not _out(ms, "guest", lambda m: m.get("cta")), ["C31"])
    reached_q = _out(ms, "driver", lambda m: m["buttons"])
    _check("Ride started: the drop-off pin (Perry's Bridge), then 'Reached destination'",
           bool(_out(ms, "driver", lambda m: m["kind"] == "location" and "Drop-off: Perry's Bridge" in m["text"]))
           and _ids(reached_q) == ["driver:reached"], ["C26", "C31"])
    ms = _do("driver", kind="button", id="driver:arrived", title="I have arrived", context=arrived_q["wamid"]); log += ms
    _check("'I have arrived' tapped again on its old message: refused, and 'Reached destination' sent again",
           bool(_out(ms, "driver", lambda m: "earlier message" in m["text"])) and _ids(_out(ms, "driver", lambda m: m["buttons"])) == ["driver:reached"], ["C16"])
    ms = _do("driver", kind="button", id="driver:reached", title="Reached destination", context=reached_q["wamid"]); log += ms
    link = _out(ms, "guest", lambda m: m.get("cta"))
    _check("'Reached destination': the unpaid guest gets 'Pay now'", bool(link and link["cta"]["label"] == "Pay now"), ["C31"])
    _check("No 'Ride complete' for the driver before payment", not any("driver:complete" in _ids(m) for m in ms if m["role"] == "driver"), ["C18", "C31"])
    pay_msgs = ms
    ms = _do("driver", kind="text", text="Ride complete"); log += ms
    _check("A 'Ride complete' before payment is refused", bool(_out(ms, "driver", lambda m: "has not paid" in m["text"])) and _latest_trip()["status"] == "in_progress", ["C18"])
    ms = _pay(pay_msgs, "success"); log += ms
    complete = _out(ms, "driver", lambda m: "driver:complete" in _ids(m))
    _check("Paid: only now does the driver get 'Ride complete' (once)", bool(complete) and sum(1 for m in ms if "driver:complete" in _ids(m)) == 1, ["C18", "C31"])
    ms = _do("driver", kind="button", id="driver:complete", title="Ride complete", context=complete["wamid"]); log += ms
    _check("Ride completed, Google review offered", _latest_trip()["status"] == "completed" and _out(ms, "guest", _google_review), ["C05", "C47"])
    _check("No duplicate messages in this booking", _no_duplicates(log), ["C14", "C19"])


def s_pickup_too_far() -> None:
    """Pickup shared from far away is refused; then a pickup within range."""
    log: list[dict[str, Any]] = []
    ms = _do("guest", kind="text", text="hi"); log += ms
    ms = _do("guest", kind="button", id="book", title="Book a car", context=_out(ms, "guest")["wamid"]); log += ms
    ms = _do("guest", kind="button", id="when:now", title="Now", context=_out(ms, "guest")["wamid"]); log += ms
    ms = _do("guest", kind="button", id="trip:one_way", title="One Way Trip", context=_out(ms, "guest", lambda m: m["buttons"])["wamid"]); log += ms
    ms = _do("guest", kind="list", id="from:location", title="Share my location", context=_out(ms, "guest", lambda m: m.get("list"))["wamid"]); log += ms
    _check("'Share my location' opens the location picker", _out(ms, "guest", lambda m: m.get("location_request")), ["C02"])
    ms = _do("guest", kind="location", lat=19.0760, lng=72.8777); log += ms
    refuse = _out(ms, "guest", lambda m: m["buttons"])
    _check("Pickup past 50 km: 'we can only book within 50 km', with 'Pick within 50 km' / 'End'",
           refuse and "within 50 km of the farm" in refuse["text"] and _ids(refuse) == ["from:closer", "from:end"], ["C02"])
    ms = _do("guest", kind="button", id="from:closer", title="Pick within 50 km", context=refuse["wamid"]); log += ms
    ms = _do("guest", kind="location", lat=-25.0450, lng=31.1250); log += ms
    dest_q = _out(ms, "guest", lambda m: m.get("list"))
    _check("Pickup within range: drop-off dropdown, with no distance from Kanaan", dest_q and " km" not in dest_q["text"], ["C02", "C11", "C15"])
    ms = _do("guest", kind="text", text="cancel"); log += ms
    _check("Cancelling offers 'Book a car'", _ids(_out(ms, "guest")) == ["book"], ["C08"])


def s_payment_outcomes() -> None:
    """Card declined, then payment page closed, then paid - everyone told each time."""
    log = _book("to:preset:lowveld", "Lowveld Mall (Engen)")
    ms = _accept(log); log += ms
    offer = _out(ms, "guest", lambda m: "guest:pay:now" in _ids(m))
    ms = _do("guest", kind="button", id="guest:pay:now", title="Pay now", context=offer["wamid"]); log += ms
    ms = _pay(ms, "failed"); log += ms
    retry = _out(ms, "guest", lambda m: m["buttons"])
    _check("Declined: guest told why, with 'Try again' and 'Pay later'",
           retry and "did not go through (Declined)" in retry["text"] and _ids(retry) == ["guest:pay:now", "guest:pay:later"], ["C06", "C38"])
    _check("Declined: driver and Anneli told", _out(ms, "driver", lambda m: "did not go through" in m["text"]) and _out(ms, "ops", lambda m: "failed" in m["text"]), ["C06"])
    ms = _do("guest", kind="button", id="guest:pay:now", title="Try again", context=retry["wamid"]); log += ms
    ms = _pay(ms, "cancelled"); log += ms
    cancelled = _out(ms, "guest", lambda m: m["buttons"])
    _check("Payment page closed: guest told nothing was taken and the booking is still confirmed",
           cancelled and "nothing was taken" in cancelled["text"] and "still confirmed" in cancelled["text"], ["C06", "C14"])
    _check("Payment page closed: driver told the trip is still on", _out(ms, "driver", lambda m: "is still on" in m["text"]), ["C06", "C14"])
    ms = _do("guest", kind="button", id="guest:pay:now", title="Pay now", context=cancelled["wamid"]); log += ms
    ms = _pay(ms, "success"); log += ms
    _check("Paid: guest, driver and Anneli told",
           _out(ms, "guest", lambda m: "received" in m["text"]) and _out(ms, "driver", lambda m: "has paid" in m["text"]) and _out(ms, "ops", lambda m: "paid by card" in m["text"]),
           ["C06"])
    # "Cancel this trip" on a confirmation sent before the button was taken off.
    ms = _do("guest", kind="template", title="Cancel this trip"); log += ms
    _check("'Cancel this trip' on an older confirmation: turned down, the trip stands",
           bool(_out(ms, "guest", lambda m: "can no longer be cancelled" in m["text"])) and _latest_trip()["status"] == "allocated", ["C28"])
    T.cancel_trip(_latest_trip()["id"], "ops", "scenario cleanup")
    _check("No duplicate messages in this booking", _no_duplicates(log), ["C14", "C19"])


def _ride_to_destination(log: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """The driver leaves, arrives, types the passenger count and the guest's code, starts the
    ride and reaches the destination. Returns what Ride started and Reached destination sent."""
    ms = _do("driver", kind="template", title="I have left"); log += ms
    ms = _do("driver", kind="button", id="driver:arrived", title="I have arrived", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    ms = _do("guest", kind="template", title="Yes, I can see him", context=_out(ms, "guest", lambda m: m.get("template"))["wamid"]); log += ms
    code = _code(ms)
    ms = _do("driver", kind="text", text="2"); log += ms
    ms = _do("driver", kind="text", text=code or ""); log += ms
    started = _do("driver", kind="button", id="driver:started", title="Ride started", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += started
    reached = _do("driver", kind="button", id="driver:reached", title="Reached destination",
                  context=_out(started, "driver", lambda m: m["buttons"])["wamid"]); log += reached
    return started, reached


def s_pay_later_card() -> None:
    """Pay later -> Card payment: the driver takes the fare on his card machine at the drop-off."""
    log = _book("to:preset:perrys", "Perry's Bridge")
    ms = _accept(log); log += ms
    offer = _out(ms, "guest", lambda m: "guest:pay:later" in _ids(m))
    ms = _do("guest", kind="button", id="guest:pay:later", title="Pay later", context=offer["wamid"]); log += ms
    how = _out(ms, "guest", lambda m: m["buttons"])
    _check("'Pay later' offers two ways to pay: 'Card payment' and 'Paystack payment'",
           _ids(how) == ["guest:pay:card", "guest:pay:paystack"], ["C38"])
    ms = _do("guest", kind="button", id="guest:pay:card", title="Card payment", context=how["wamid"]); log += ms
    _check("'Card payment': the guest pays by card on the driver's card machine at the destination - nothing charged now",
           bool(_out(ms, "guest", lambda m: "card machine when you reach your destination" in m["text"]))
           and not _out(ms, "guest", lambda m: m.get("cta")) and _latest_trip()["captured_at"] is None, ["C38"])
    _check("'Card payment': the driver is told to have his card machine, and Anneli is told",
           bool(_out(ms, "driver", lambda m: "on your card machine at the drop-off" in m["text"]) and _out(ms, "ops", lambda m: "card machine" in m["text"])), ["C38"])
    started, ms = _ride_to_destination(log)
    _check("'Ride started' reminds the driver the guest pays on his card machine",
           bool(_out(started, "driver", lambda m: m["text"].startswith("Ride started.") and "card machine" in m["text"])), ["C38"])
    card_q = _out(ms, "driver", lambda m: m["buttons"])
    _check("At the destination: no Paystack link - the guest is asked to pay on the driver's card machine",
           not _out(ms, "guest", lambda m: m.get("cta")) and bool(_out(ms, "guest", lambda m: "by card on the driver's card machine" in m["text"])), ["C38"])
    _check("At the destination: the driver gets 'Card payment done', not 'Ride complete' yet",
           _ids(card_q) == ["driver:card_paid"] and not any("driver:complete" in _ids(m) for m in ms), ["C38", "C18"])
    ms = _do("driver", kind="text", text="Ride complete"); log += ms
    _check("A 'Ride complete' before the card payment is refused",
           bool(_out(ms, "driver", lambda m: "has not paid" in m["text"])) and _latest_trip()["status"] == "in_progress", ["C38", "C18"])
    tap = {"kind": "button", "id": "driver:card_paid", "title": "Card payment done", "context": card_q["wamid"] if card_q else None}
    ms = _together(("driver", tap), ("driver", tap)); log += ms
    _check("Card payment done - guest: 'Payment received via Card.' (once, though tapped twice)",
           sum(1 for m in ms if m["role"] == "guest" and m["text"].startswith("Payment received via Card.")) == 1, ["C38", "C14"])
    _check("Card payment done - Anneli: 'Payment received — Card Payment.'",
           sum(1 for m in ms if m["role"] == "ops" and m["text"].startswith("Payment received — Card Payment.")) == 1, ["C38"])
    complete = _out(ms, "driver", lambda m: "driver:complete" in _ids(m))
    _check("Card payment done - driver: 'Payment Status: Paid — Card Payment.' with 'Ride complete', as after any payment",
           bool(complete and complete["text"].startswith("Payment Status: Paid — Card Payment."))
           and sum(1 for m in ms if "driver:complete" in _ids(m)) == 1, ["C38", "C18"])
    _check("The trip is paid, and the admin board shows it paid by card",
           _latest_trip()["captured_at"] is not None and _board_method(_latest_trip()["id"]) == "card", ["C38"])
    ms = _do("driver", kind="button", id="driver:complete", title="Ride complete", context=complete["wamid"] if complete else None); log += ms
    closed = _out(ms, "ops", lambda m: m.get("template") == "kn_ops_trip_closed_v3")
    _check("Ride complete: trip closed, Google review offered; Anneli's closing card says paid on the card machine",
           _latest_trip()["status"] == "completed" and bool(_out(ms, "guest", _google_review))
           and bool(closed and "paid by card on the driver's card machine" in closed["text"]), ["C38", "C05"])
    _check("No duplicate messages in this booking", _no_duplicates(log), ["C14", "C19"])


def s_pay_later_paystack() -> None:
    """Pay later -> Paystack payment: the link at the destination, through Paystack's privacy page."""
    log = _book("to:preset:lowveld", "Lowveld Mall (Engen)")
    ms = _accept(log); log += ms
    offer = _out(ms, "guest", lambda m: "guest:pay:later" in _ids(m))
    ms = _do("guest", kind="button", id="guest:pay:later", title="Pay later", context=offer["wamid"]); log += ms
    how = _out(ms, "guest", lambda m: m["buttons"])
    ms = _do("guest", kind="button", id="guest:pay:paystack", title="Paystack payment", context=how["wamid"]); log += ms
    _check("'Paystack payment': the Paystack link will come at the destination - nothing sent or charged now",
           bool(_out(ms, "guest", lambda m: m["text"].startswith("No problem. We will send you the Paystack payment link")))
           and not _out(ms, "guest", lambda m: m.get("cta")) and _latest_trip()["captured_at"] is None, ["C38"])
    started, ms = _ride_to_destination(log)
    link = _out(ms, "guest", lambda m: m.get("cta"))
    page, agreed = _consent(link["cta"]["url"]) if link else (None, None)
    _check("At the destination: 'Pay now' opens Paystack's privacy page with 'Agree'; the driver waits",
           bool(link and page.status_code == 200 and ">Agree</button>" in page.text) and not _out(ms, "driver", lambda m: m["buttons"]), ["C38", "C31"])
    _check("'Agree' goes on to Paystack", bool(agreed is not None and agreed.status_code == 303), ["C38"])
    ms = _pay(ms, "success"); log += ms
    _check("Paid by Paystack: guest, driver ('Ride complete') and Anneli told; the admin board shows Paystack",
           bool(_out(ms, "guest", lambda m: "received" in m["text"]) and _ids(_out(ms, "driver", lambda m: m["buttons"])) == ["driver:complete"]
                and _out(ms, "ops", lambda m: "via Paystack" in m["text"])) and _board_method(_latest_trip()["id"]) == "paystack", ["C38", "C06"])
    page, _ = _consent(link["cta"]["url"]) if link else (None, None)
    _check("The paid link cannot be paid again", bool(page and ">Agree</button>" not in page.text and "already" in page.text), ["C38"])
    ms = _do("driver", kind="button", id="driver:complete", title="Ride complete", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    _check("Ride complete: trip closed, Google review offered", _latest_trip()["status"] == "completed" and bool(_out(ms, "guest", _google_review)), ["C38", "C05"])
    _check("No duplicate messages in this booking", _no_duplicates(log), ["C14", "C19"])


def _together(*taps: tuple[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Delivers the taps at the same instant; returns everything sent meanwhile."""
    time.sleep(PACE)
    i = _mark()
    ts = [threading.Thread(target=_do, args=(role,), kwargs={"pause": False, **kw}) for role, kw in taps]
    [t.start() for t in ts]; [t.join() for t in ts]
    return _since(i)


def s_double_taps() -> None:
    """The KN-1012 case: taps landing together act once; old buttons are refused."""
    with hub_db.begin() as c:
        before = c.execute(text("select coalesce(max(id), 0) from trips")).scalar()
    log = _book("to:preset:perrys", "Perry's Bridge")
    quote = _out(log, "guest", lambda m: "Please confirm" in m["text"])
    ms = _accept(log); log += ms
    ms = _do("guest", kind="button", id="quote:confirm", title="Send request", context=quote["wamid"]); log += ms
    with hub_db.begin() as c:
        trips_made = c.execute(text("select count(*) from trips where id > :b"), {"b": before}).scalar()
    _check("Tapping the old 'Send request' again is refused as an earlier question - still one trip",
           trips_made == 1 and _out(ms, "guest", lambda m: "earlier message" in m["text"]), ["C16", "C14"])
    offer = _out(log, "guest", lambda m: "guest:pay:now" in _ids(m))
    ms = _do("guest", kind="button", id="guest:pay:now", title="Pay now", context=offer["wamid"]); log += ms
    ms = _pay(ms, "success"); log += ms
    ms = _do("driver", kind="template", title="I have left"); log += ms
    ms = _do("driver", kind="button", id="driver:arrived", title="I have arrived", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    arrived = _out(ms, "guest", lambda m: m.get("template"))
    see = {"kind": "template", "title": "Yes, I can see him", "context": arrived["wamid"]}
    ms = _together(("guest", see), ("guest", see)); log += ms
    _check("'Yes, I can see him' tapped twice at once: ONE verification code",
           sum(1 for m in ms if m["role"] == "guest" and m["text"].startswith("Driver Verification")) == 1, ["C37", "C14"])
    entry = {"kind": "text", "text": _code(ms) or ""}
    ms = _do("driver", kind="text", text="2"); log += ms
    ms = _together(("driver", entry), ("driver", entry)); log += ms
    started = [m for m in ms if m["role"] == "driver" and "driver:started" in _ids(m)]
    _check("The right code typed twice at once: verified once, the driver gets ONE 'Ride started'", len(started) == 1, ["C37", "C30", "C14"])
    tap_started = {"kind": "button", "id": "driver:started", "title": "Ride started", "context": started[0]["wamid"] if started else None}
    ms = _together(("driver", tap_started), ("driver", tap_started)); log += ms
    reached = [m for m in ms if m["role"] == "driver" and "driver:reached" in _ids(m)]
    _check("'Ride started' double-tapped: one trip-started card to Anneli, ONE 'Reached destination'",
           sum(1 for m in ms if m["role"] == "ops" and m.get("template") == "kn_ops_trip_started") == 1 and len(reached) == 1, ["C14", "C31"])
    tap_reached = {"kind": "button", "id": "driver:reached", "title": "Reached destination", "context": reached[0]["wamid"] if reached else None}
    ms = _together(("driver", tap_reached), ("driver", tap_reached)); log += ms
    complete = _out(ms, "driver", lambda m: "driver:complete" in _ids(m))
    _check("'Reached destination' double-tapped (fare paid): exactly one 'Ride complete', and it is the driver's last question",
           complete and sum(1 for m in ms if "driver:complete" in _ids(m)) == 1
           and _ids(_out(log, "driver", lambda m: m["buttons"])) == ["driver:complete"], ["C14", "C23", "C31"])
    tap_complete = {"kind": "button", "id": "driver:complete", "title": "Ride complete", "context": complete["wamid"] if complete else None}
    ms = _together(("driver", tap_complete), ("driver", tap_complete)); log += ms
    _check("'Ride complete' double-tapped: trip closed once, one Google review card, one closed card",
           _latest_trip()["status"] == "completed" and sum(1 for m in ms if m["role"] == "guest" and _google_review(m)) == 1
           and sum(1 for m in ms if m["role"] == "ops" and m.get("template")) == 1, ["C14", "C23"])
    ms = _do("driver", kind="button", id="driver:complete", title="Ride complete", context=complete["wamid"] if complete else None); log += ms
    _check("A later tap on the closed trip says 'already closed' (not 'guest has not confirmed the pickup')",
           _out(ms, "driver", lambda m: "already closed" in m["text"]) and not any("has not confirmed the pickup" in m["text"] for m in log), ["C14"])
    _check("No button reaches the driver twice in this trip",
           all(sum(1 for m in log if m["role"] == "driver" and b in _ids(m)) <= 1
               for b in ("driver:started", "driver:reached", "driver:complete")), ["C30", "C14"])


def _to_pickup_seen(log: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], Optional[str]]:
    """Booked and accepted: the driver leaves and arrives, and the guest can see him.
    Returns what "Yes, I can see him" sent, and the guest's code."""
    ms = _do("driver", kind="template", title="I have left"); log += ms
    ms = _do("driver", kind="button", id="driver:arrived", title="I have arrived", context=_out(ms, "driver", lambda m: m["buttons"])["wamid"]); log += ms
    ms = _do("guest", kind="template", title="Yes, I can see him", context=_out(ms, "guest", lambda m: m.get("template"))["wamid"]); log += ms
    return ms, _code(ms)


def _over_limit_card(ms: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    return _out(ms, "ops", lambda m: m.get("template") == T.OVER_LIMIT_TEMPLATE)


def s_passengers() -> None:
    """The driver types how many passengers are getting in; more than the maximum on Rates &
    rules goes to Anneli, who allows the ride - and the Dispatch board shows the count."""
    from app.bot.settings_store import load_settings
    from app.routers.dashboard import list_trips
    most = load_settings().max_passengers
    log = _book("to:preset:perrys", "Perry's Bridge")
    ms = _accept(log); log += ms
    ms, code = _to_pickup_seen(log)
    _check(f"'Yes, I can see him': the driver is asked how many passengers are getting in (maximum {most}) - no 'Ride started' yet",
           _out(ms, "driver", lambda m: f"How many passengers are getting in? Type the number here (maximum {most})." in m["text"])
           and not any("driver:started" in _ids(m) for m in ms), ["C42"])
    ms = _do("driver", kind="text", text=code or ""); log += ms
    _check("The right code with no count yet: verified, but no 'Ride started' until the count is in",
           _out(ms, "driver", lambda m: m["text"].startswith("Pickup Verified") and "How many passengers" in m["text"])
           and not any("driver:started" in _ids(m) for m in ms), ["C42", "C37"])
    ms = _do("driver", kind="text", text="Ride started"); log += ms
    _check("A typed 'Ride started' without the count is refused",
           _latest_trip()["status"] == "driver_waiting" and _out(ms, "driver", lambda m: "number of passengers" in m["text"]), ["C42"])
    over = most + 1
    ms = _do("driver", kind="text", text=str(over)); log += ms
    _check(f"{over} passengers, over the maximum: the driver is told Anneli is deciding - no 'Ride started'",
           _out(ms, "driver", lambda m: m["text"].startswith("Too many passengers") and f"Anneli has been asked whether {over} passengers" in m["text"])
           and _latest_trip()["status"] == "driver_waiting" and not any("driver:started" in _ids(m) for m in ms), ["C43", "C42"])
    card = _over_limit_card(ms)
    trip = _latest_trip()
    _check("Anneli gets the ride's details and the number of passengers, with 'Allow the ride' / 'Cancel the ride'",
           bool(card and f"Too many passengers - trip {trip['ref']}" in card["text"] and "Guest: Sam Botha" in card["text"]
                and "To: Perry's Bridge" in card["text"] and "Driver: Test Driver (MP 1166)" in card["text"]
                and f"The driver says {over} passengers are getting in - the maximum is {most}." in card["text"]
                and [b["title"] for b in card["buttons"]] == ["Allow the ride", "Cancel the ride"]), ["C43"])
    _check("That card is a proposed template - shown here, not created on Meta",
           bool(card and "proposed - not created on Meta" in (card.get("warn") or "")), ["C43"])
    ms = _do("ops", kind="template", title="Allow the ride", context=card["wamid"] if card else None); log += ms
    started = _out(ms, "driver", lambda m: "driver:started" in _ids(m))
    _check("Anneli taps 'Allow the ride': the driver is told and gets 'Ride started'; Anneli is told it is done",
           bool(started and started["text"].startswith(f"Anneli has allowed {over} passengers"))
           and _out(ms, "ops", lambda m: m["text"].startswith(f"Allowed: trip {trip['ref']} goes ahead with {over} passengers")), ["C43"])
    shown = next((t["passengers"] for t in list_trips("all") if t["id"] == trip["id"]), None)
    _check(f"Transportation > Dispatch shows the ride with its {over} passengers", shown == over, ["C42", "C43"])
    ms = _do("driver", kind="button", id="driver:started", title="Ride started", context=started["wamid"] if started else None); log += ms
    _check("'Ride started' then starts the ride", _latest_trip()["status"] == "in_progress", ["C42", "C43"])
    T.cancel_trip(trip["id"], "ops", "scenario cleanup")
    _check("No duplicate messages in this booking", _no_duplicates(log), ["C14", "C19"])


def _leave_behind(trip_id: int, days: int, phone: str) -> None:
    """Makes the guest's trip one left open `days` ago on another guest's number - as
    KN-1023 and KN-1024 were on the live bot - and lets the guest book again."""
    with hub_db.begin() as c:
        c.execute(text("update trips set guest_phone = :p, scheduled_at = scheduled_at - make_interval(days => :d) where id = :t"),
                  {"p": phone, "d": days, "t": trip_id})
        c.execute(text("update trip_events set at = at - make_interval(days => :d) where trip_id = :t"), {"d": days, "t": trip_id})
        c.execute(text("delete from wa_conversations where phone = :p"), {"p": _sim().GUEST})


def _driver_to_pickup(trip_id: int) -> list[dict[str, Any]]:
    """The driver leaves and arrives for this trip (as from its own cards)."""
    i = _mark()
    driver = T.get_driver(1)
    T.driver_left(trip_id, driver)
    T.driver_arrived(trip_id, driver)
    return _since(i)


def s_old_trips_left_open() -> None:
    """The driver has a trip allocated a month ago and never closed, and one stuck at the
    pickup for ten days (KN-1023 and KN-1024 on the live bot). At the pickup of today's
    trip, his typed passenger count and code must reach today's trip."""
    log: list[dict[str, Any]] = []

    def booked(name: str) -> dict[str, Any]:
        nonlocal log
        ms = _book("to:preset:perrys", "Perry's Bridge", name=name); log += ms
        log += _accept(ms)
        return _latest_trip()

    def guest_sees_driver(trip_id: int) -> list[dict[str, Any]]:
        nonlocal log
        ms = _driver_to_pickup(trip_id); log += ms
        ms = _do("guest", kind="template", title="Yes, I can see him", context=_out(ms, "guest", lambda m: m.get("template"))["wamid"]); log += ms
        return ms

    old = booked("Madelaine Test")
    _leave_behind(old["id"], 35, "+27000000091")
    stuck = booked("Takaya Test")
    guest_sees_driver(stuck["id"])
    _leave_behind(stuck["id"], 10, "+27000000092")
    today = booked("Ray Test")
    code = _code(guest_sees_driver(today["id"]))
    states = [T.get_trip(t["id"]).status for t in (old, stuck, today)]
    _check("Set-up: the driver has a month-old allocated trip, a ten-day-old trip at the pickup, and today's trip at the pickup",
           states == ["allocated", "driver_waiting", "driver_waiting"], ["C48"])
    ms = _do("driver", kind="text", text="1"); log += ms
    _check("His typed passenger count goes to today's trip - not 'Use the buttons for trip' an older one",
           not _out(ms, "driver", lambda m: "Use the buttons for trip" in m["text"])
           and T.passenger_count(T.get_trip(today["id"])) == 1 and T.passenger_count(T.get_trip(stuck["id"])) is None, ["C48", "C42"])
    ms = _do("driver", kind="text", text=code or ""); log += ms
    started = _out(ms, "driver", lambda m: "driver:started" in _ids(m))
    _check("His typed code is checked against today's trip: 'Pickup Verified', with 'Ride started'",
           bool(started and started["text"].startswith("Pickup Verified")) and T.pickup_verified(T.get_trip(today["id"])), ["C48", "C37"])
    _check("The older trips are left as they were",
           T.get_trip(old["id"]).status == "allocated" and not T.pickup_verified(T.get_trip(stuck["id"])), ["C48"])
    ms = _do("driver", kind="button", id="driver:started", title="Ride started", context=started["wamid"] if started else None); log += ms
    _check("'Ride started' starts today's trip", T.get_trip(today["id"]).status == "in_progress", ["C48"])
    T.cancel_trip(today["id"], "ops", "scenario cleanup")
    _close_leftovers()  # the two old trips, quietly - nobody to tell


def s_passengers_cancel() -> None:
    """More than the maximum, and Anneli cancels the ride: the guest and the driver are
    told why."""
    from app.bot.settings_store import load_settings
    most = load_settings().max_passengers
    log = _book("to:preset:perrys", "Perry's Bridge")
    ms = _accept(log); log += ms
    ms, code = _to_pickup_seen(log)
    over = most + 2
    ms = _do("driver", kind="text", text=str(over)); log += ms
    card = _over_limit_card(ms)
    _check(f"{over} passengers: Anneli gets the card with the ride and the count", bool(card and f"The driver says {over} passengers" in card["text"]), ["C43"])
    trip = _latest_trip()
    ms = _do("ops", kind="template", title="Cancel the ride", context=card["wamid"] if card else None); log += ms
    why = f"{over} passengers is more than the {most} a ride can take."
    _check("Anneli taps 'Cancel the ride': the trip is cancelled", _latest_trip()["status"] == "cancelled", ["C43"])
    _check("The guest is told it is cancelled, and why",
           _out(ms, "guest", lambda m: m["text"].startswith(f"Trip {trip['ref']} has been cancelled by Anneli. {why}")), ["C43"])
    _check("The driver is told why, as a message (not the 'cancelled by the guest' card)",
           _out(ms, "driver", lambda m: m["kind"] == "text" and why in m["text"]) and not _out(ms, "driver", lambda m: m.get("template")), ["C43"])
    _check("Anneli is told it is done", _out(ms, "ops", lambda m: m["text"] == f"Trip {trip['ref']} cancelled. The guest and the driver have been told."), ["C43"])
    ms = _do("ops", kind="template", title="Cancel the ride", context=card["wamid"] if card else None); log += ms
    _check("'Cancel the ride' tapped again: already cancelled, nobody told twice",
           _out(ms, "ops", lambda m: "already cancelled - nothing to decide" in m["text"]) and not _out(ms, "guest"), ["C43", "C14"])
    _check("No duplicate messages in this booking", _no_duplicates(log), ["C14", "C19"])


def s_date_time_picker() -> None:
    """'Pick a day and time' opens the calendar with hour and minutes."""
    from datetime import timedelta
    from app.bot.when import SAST
    log: list[dict[str, Any]] = []
    ms = _do("guest", kind="text", text="hi"); log += ms
    ms = _do("guest", kind="button", id="book", title="Book a car", context=_out(ms, "guest")["wamid"]); log += ms
    ms = _do("guest", kind="button", id="when:later", title="Pick a day and time", context=_out(ms, "guest")["wamid"]); log += ms
    flow = _out(ms, "guest", lambda m: m.get("flow"))
    data = (flow or {}).get("flow", {}).get("data", {})
    _check("'Pick a day and time' opens the calendar", bool(flow and data.get("min_date") and data.get("max_date")), ["C03"])
    _check("Time picker has hour and minutes (00, 05 ... 55)",
           [x["id"] for x in data.get("minutes", [])] == [f"{m:02d}" for m in range(0, 60, 5)] and len(data.get("hours", [])) > 0, ["C03"])
    tomorrow = (hub_db.now().astimezone(SAST) + timedelta(days=1)).date().isoformat()
    ms = _do("guest", kind="flow", date=tomorrow, hour="10", minute="25"); log += ms
    ms = _do("guest", kind="button", id="trip:one_way", title="One Way Trip", context=_out(ms, "guest", lambda m: m["buttons"])["wamid"]); log += ms
    ms = _do("guest", kind="list", id="from:farm", title="Kanaan Guest Farm", context=_out(ms, "guest", lambda m: m.get("list"))["wamid"]); log += ms
    ms = _do("guest", kind="list", id="to:preset:perrys", title="Perry's Bridge", context=_out(ms, "guest", lambda m: m.get("list"))["wamid"]); log += ms
    ms = _do("guest", kind="button", id="place:yes", title="Yes, that one", context=_out(ms, "guest", lambda m: m["buttons"])["wamid"]); log += ms
    ms = _do("guest", kind="text", text="Sam Botha"); log += ms
    _check("The picked time (10:25) is on the quote", _out(ms, "guest", lambda m: "at 10:25" in m["text"]), ["C03"])
    _check("A car booked for later: no 'now + drive' arrival estimate",
           not any(m["dir"] == "out" and m["text"].startswith("Estimated Driver Arrival") for m in log), ["C36"])
    ms = _do("guest", kind="text", text="cancel"); log += ms


def s_trip_type() -> None:
    """Day Trip is answered 'coming soon' with nothing booked; One Way Trip carries on."""
    log: list[dict[str, Any]] = []
    ms = _do("guest", kind="text", text="hi"); log += ms
    ms = _do("guest", kind="button", id="book", title="Book a car", context=_out(ms, "guest")["wamid"]); log += ms
    ms = _do("guest", kind="button", id="when:now", title="Now", context=_out(ms, "guest")["wamid"]); log += ms
    trip_q = _out(ms, "guest", lambda m: m["buttons"])
    _check("After the time, the trip type comes before the pickup: 'Day Trip' / 'One Way Trip'",
           _ids(trip_q) == ["trip:day", "trip:one_way"] and not _out(ms, "guest", lambda m: m.get("list")), ["C35"])
    before = _latest_trip()
    from app.bot.conversation import known_name
    from app.routers.dashboard import day_trip_requests
    named = known_name(_sim().GUEST, {})  # known from an earlier run's trip or request
    count_before = day_trip_requests()["count"]
    ms = _do("guest", kind="button", id="trip:day", title="Day Trip", context=trip_q["wamid"]); log += ms
    if named:
        _check("Day Trip from a guest the chat already knows: their name is not asked again",
               not _out(ms, "guest", lambda m: m["text"] == "What is your full name?"), ["C40"])
    else:
        _check("Day Trip from a new guest: their full name is asked first - nothing kept before it",
               bool(_out(ms, "guest", lambda m: m["text"] == "What is your full name?")) and day_trip_requests()["count"] == count_before, ["C40"])
        ms = _do("guest", kind="text", text="Sam Botha"); log += ms
    data = day_trip_requests()
    mine = [r for r in data["requests"] if r["phone"] == _sim().GUEST]
    _check("Day Trip: kept for the Day Trip Requests tab - full name, WhatsApp number, Day Trip, status, time (Now) - count up by one",
           data["count"] == count_before + 1 and bool(mine) and mine[0]["guestName"] == (named or "Sam Botha")
           and mine[0]["requestType"] == "DAY_TRIP" and mine[0]["status"] == "requested" and mine[0]["leaveNow"] is True, ["C39", "C40"])
    soon = _out(ms, "guest", lambda m: m["buttons"])
    _check("Day Trip: 'Day Trip Service – Coming Soon', with only 'One Way Trip' to carry on",
           soon and soon["text"].startswith("Day Trip Service – Coming Soon") and _ids(soon) == ["trip:one_way"], ["C35"])
    after = _latest_trip()
    _check("Day Trip: no pickup or destination list, no fare, no trip created",
           not _out(ms, "guest", lambda m: m.get("list")) and not _out(ms, "guest", lambda m: "Fare" in m["text"])
           and (after["id"] if after else None) == (before["id"] if before else None), ["C35"])
    ms = _do("guest", kind="button", id="trip:one_way", title="One Way Trip", context=soon["wamid"]); log += ms
    _check("One Way Trip after 'coming soon': the usual pickup dropdown",
           _rows(_out(ms, "guest", lambda m: m.get("list")))[:1] == ["from:farm"], ["C35"])
    ms = _do("guest", kind="text", text="cancel"); log += ms


def s_any_message_starts() -> None:
    """A guest who writes a long question instead of 'hi' is answered with the booking flow."""
    log: list[dict[str, Any]] = []
    ms = _do("guest", kind="text", text="hi"); log += ms
    hi = _out(ms, "guest")
    _check("'hi': the Welcome message reads 'Welcome to Kanaan Transfers.' with 'Book a car'",
           bool(hi) and hi["text"] == "Welcome to Kanaan Transfers.\nI can arrange a car for you." and _ids(hi) == ["book"], ["C45"])
    ms = _do("guest", kind="text", text="cancel"); log += ms  # back outside a booking
    before = _latest_trip()
    ms = _do("guest", kind="text", text=(
        "Dear Kanaan Guest Farm,\n\nI've booked a room from 2026-10-27 to 2026-10-30 and asked for transport "
        "options from the airport to the hostel. Could you tell me the price and what else should be considered?\n\nBest,\nMalin")); log += ms
    welcome = _out(ms, "guest")
    _check("A long message instead of 'hi': the Welcome message with 'Book a car', as 'hi' gives",
           bool(welcome) and welcome["text"].startswith("Welcome to Kanaan Transfers.") and _ids(welcome) == ["book"], ["C44"])
    after = _latest_trip()
    _check("Nothing is booked by the message itself", (after["id"] if after else None) == (before["id"] if before else None), ["C44"])
    ms = _do("guest", kind="button", id="book", title="Book a car", context=welcome["wamid"] if welcome else None); log += ms
    _check("'Book a car' then carries on as usual: 'When do you need the car?'",
           bool(_out(ms, "guest", lambda m: m["text"] == "When do you need the car?")), ["C44"])
    ms = _do("guest", kind="text", text="cancel"); log += ms


SCENARIOS: dict[str, tuple[str, Callable[[], None]]] = {
    "any_message": ("A long message instead of 'hi' starts the booking", s_any_message_starts),
    "trip_type": ("Trip type: Day Trip coming soon, then One Way Trip", s_trip_type),
    "farm_pay_now": ("Farm -> Perry's Bridge, pay now, full ride", s_farm_pay_now),
    "between_places": ("Airport -> Perry's Bridge, paid at the destination", s_between_places_pay_at_destination),
    "too_far": ("Pickup past 50 km, then within range", s_pickup_too_far),
    "payments": ("Card declined, page closed, then paid", s_payment_outcomes),
    "pay_later_card": ("Pay later: card on the driver's card machine", s_pay_later_card),
    "pay_later_paystack": ("Pay later: Paystack link at the destination", s_pay_later_paystack),
    "double_taps": ("Double taps and old buttons (KN-1012)", s_double_taps),
    "passengers": ("Passengers over the maximum: Anneli allows the ride", s_passengers),
    "passengers_cancel": ("Passengers over the maximum: Anneli cancels the ride", s_passengers_cancel),
    "old_trips": ("Older trips left open do not take the driver's typed count and code", s_old_trips_left_open),
    "date_time": ("Date and time picker with minutes", s_date_time_picker),
}


def _conversation_checks() -> None:
    """Across the whole run: every guest message either has something to tap or is one
    that needs a typed answer / nothing from the guest."""
    allowed = ("What is your full name", "Payment of R", "Thank you. ", "Your ride has started", "Your ride with",
               "No problem. We will send you the payment link", "That option is from an earlier message", "Sorry, I did not catch",
               "Your car (",  # a cancel turned down: the next step is a call to Anneli
               "Estimated Driver Arrival",  # always followed by "Where are you going?"
               "Driver Verification",  # the next step is reading the code out to the driver
               "Noted - you will pay", "No problem. We will send you the Paystack payment link",  # Pay later: nothing until the destination
               "You have reached", "Please pay the R",  # pay on the driver's card machine, in person
               "Payment received via Card.")
    sim = _sim()
    with sim._lock:
        dead = [m["text"].splitlines()[0][:60] for m in sim._log
                if m["dir"] == "out" and m["role"] == "guest" and m["kind"] == "text" and not m["text"].startswith(allowed)]
    state["current"] = "Whole run"
    _check("No guest message leaves them with nothing to do" + (f" (check: {dead[:3]})" if dead else ""), not dead, ["C08"])
    with sim._lock:
        used = {m["template"] for m in sim._log if m.get("template")}
    missing = sorted(n for n in used if n not in sim.TEMPLATES)
    _check("Every template used is on Meta or written up as a proposal - none unknown" + (f" (missing: {missing})" if missing else ""),
           not missing, ["C20", "C08"])
    # A template not yet approved (in Meta's review, or only proposed) cannot be sent live:
    # the bot falls back to an approved earlier version of it, so the flow still works.
    waiting = sorted(n for n in used if (sim.TEMPLATES.get(n) or {}).get("status") in ("PENDING", "PROPOSED"))
    approved = {n for n, t in sim.TEMPLATES.items() if t["status"] == "APPROVED"}
    no_fallback = [n for n in waiting if not any(re.sub(r"_v\d+$", "", a) == re.sub(r"_v\d+$", "", n) for a in approved)]
    no_fallback = [n for n in no_fallback if not sim.TEMPLATES[n].get("until_created")]
    _check(f"Templates not yet approved on Meta: {waiting or 'none'}; "
           "each has an approved earlier version - or the same text as a message - that goes live until then"
           + (f" (no fallback: {no_fallback})" if no_fallback else ""),
           not no_fallback, ["C20", "C27", "C28"])


def run(keys: list[str]) -> bool:
    if not _run_lock.acquire(blocking=False):
        return False

    def go():
        try:
            state.update(running=True, results=[], finished_at=None)
            state["current"] = "Simulator"
            try:
                _sim()._require_database()
                db_ok = True
            except Exception:
                db_ok = False
            _check("Simulator database is up - messages are answered, no 'Internal Server Error'", db_ok, ["C21"])
            if not db_ok:
                return
            for key in keys:
                title, fn = SCENARIOS[key]
                state["current"] = title
                _close_leftovers()
                try:
                    fn()
                except Exception as err:  # a crash is a failed check, not a stuck run
                    _check(f"Scenario crashed: {err}", False, [])
            if len(keys) > 1:
                _conversation_checks()
        finally:
            state.update(running=False, current=None, finished_at=time.strftime("%H:%M:%S"))
            _run_lock.release()

    threading.Thread(target=go, name="sim-scenarios", daemon=True).start()
    return True


def tracker() -> list[dict[str, Any]]:
    """Each correction with its verification status from the latest run."""
    out = []
    for c in corrections():
        checks = [r for r in state["results"] if c["id"] in r["corrections"]]
        status = "not run" if not checks else ("verified" if all(r["ok"] for r in checks) else "failing")
        out.append({**c, "verification": status, "checks": len(checks), "failed": [r["check"] for r in checks if not r["ok"]]})
    return out
