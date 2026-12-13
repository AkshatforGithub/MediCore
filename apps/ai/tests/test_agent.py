from datetime import datetime, timedelta, timezone

import pytest

from medicore_ai import agent
from medicore_ai.api_client import ApiError
from medicore_ai.context import Caller
from medicore_ai.tools import ToolArgsInvalid, ToolDenied, ToolGateway, json_schemas

ASHA = Caller(actor_id=1, role="doctor", request_id="t", allowed_patients=frozenset({1, 2, 3}))
VIKRAM = Caller(actor_id=2, role="doctor", request_id="t", allowed_patients=frozenset({4, 5}))


def slot(day_offset: int, hh: int) -> dict:
    d = (datetime.now(timezone.utc) + timedelta(days=day_offset)).replace(hour=hh, minute=0, second=0, microsecond=0)
    return {"startsAt": d.isoformat(), "endsAt": (d + timedelta(minutes=30)).isoformat()}


class FakeApi:
    """Stands in for the core API: fixed free slots, records bookings, honours idempotency keys."""

    def __init__(self, slots: list[dict] | None = None, taken_first: int = 0, fail: str | None = None):
        self.slots = slots if slots is not None else [slot(1, 10), slot(1, 11)]
        self.taken_first = taken_first
        self.fail = fail
        self.bookings: dict[str, dict] = {}
        self.book_calls = 0

    def free_slots(self, user_id, doctor_id, date):
        return [s for s in self.slots if s["startsAt"][:10] == date]

    def book(self, user_id, body, key):
        self.book_calls += 1
        if self.fail:
            raise ApiError(503, self.fail, "down")
        if self.taken_first > 0:
            self.taken_first -= 1
            raise ApiError(409, "SLOT_TAKEN", "taken")
        if key in self.bookings:
            return {"data": self.bookings[key], "meta": {"replayed": True}}
        appt = {"id": 100 + len(self.bookings), "startsAt": body["startsAt"]}
        self.bookings[key] = appt
        return {"data": appt, "meta": {"replayed": False}}


def test_proposes_a_slot_and_waits_for_approval():
    api = FakeApi()
    run = agent.start(ASHA, 1, "Follow-up", ToolGateway(api))
    assert run["status"] == "awaiting_approval"
    proposed = datetime.fromisoformat(run["proposal"]["startsAt"].replace("Z", "+00:00"))
    assert proposed == datetime.fromisoformat(api.slots[0]["startsAt"])
    assert api.book_calls == 0, "nothing is booked before approval"


def test_approval_books_once_even_if_repeated():
    api = FakeApi()
    gw = ToolGateway(api)
    run = agent.start(ASHA, 1, "Follow-up", gw)
    done = agent.decide(ASHA, run["id"], "approve", gw)
    assert done["status"] == "done" and done["state"]["result"]["appointmentId"] == 100
    again = agent.decide(ASHA, run["id"], "approve", gw)
    assert again["status"] == "done" and api.book_calls == 1 and len(api.bookings) == 1


def test_rejection_ends_the_run():
    gw = ToolGateway(FakeApi())
    run = agent.start(ASHA, 1, "Follow-up", gw)
    assert agent.decide(ASHA, run["id"], "reject", gw)["status"] == "rejected"
    with pytest.raises(agent.AgentError) as e:
        agent.decide(ASHA, run["id"], "approve", gw)
    assert e.value.code == "INVALID_STATE"


def test_slot_taken_proposes_another_and_asks_again():
    api = FakeApi(taken_first=1)
    gw = ToolGateway(api)
    run = agent.start(ASHA, 1, "Follow-up", gw)
    first = run["proposal"]["startsAt"]
    again = agent.decide(ASHA, run["id"], "approve", gw)
    assert again["status"] == "awaiting_approval"
    assert again["proposal"]["startsAt"] != first
    assert agent.decide(ASHA, run["id"], "approve", gw)["status"] == "done"


def test_escalates_when_no_slot_is_free():
    run = agent.start(ASHA, 1, "Follow-up", ToolGateway(FakeApi(slots=[])))
    assert run["status"] == "escalated"


def test_booking_outage_fails_safely():
    gw = ToolGateway(FakeApi(fail="API_UNAVAILABLE"))
    run = agent.start(ASHA, 1, "Follow-up", gw)
    assert agent.decide(ASHA, run["id"], "approve", gw)["status"] == "failed"


def test_permissions():
    gw = ToolGateway(FakeApi())
    with pytest.raises(agent.AgentError):
        agent.start(VIKRAM, 1, "Follow-up", gw)
    nurse = Caller(actor_id=4, role="nurse", request_id="t", allowed_patients=frozenset({1}))
    with pytest.raises(agent.AgentError):
        agent.start(nurse, 1, "Follow-up", gw)
    run = agent.start(ASHA, 1, "Follow-up", gw)
    with pytest.raises(agent.AgentError) as e:
        agent.decide(VIKRAM, run["id"], "approve", gw)
    assert e.value.status == 404


def test_every_step_is_checkpointed():
    run = agent.start(ASHA, 1, "Follow-up", ToolGateway(FakeApi()))
    saved = agent.get(ASHA, run["id"])
    assert [h["event"] for h in saved["state"]["history"]] == ["started", "planned", "proposed"]


def test_tool_gateway_rules():
    gw = ToolGateway(FakeApi(), allowed={"search_slots"})
    with pytest.raises(ToolDenied):
        gw.call("book_appointment", {}, user_id=1, approved=True)
    with pytest.raises(ToolDenied):
        gw.call("run_sql", {"q": "drop table"}, user_id=1)
    with pytest.raises(ToolArgsInvalid):
        gw.call("search_slots", {"doctor_id": -1, "date": "2026-01-01"}, user_id=1)
    full = ToolGateway(FakeApi())
    with pytest.raises(ToolDenied):
        full.call("book_appointment", {"patient_id": 1}, user_id=1, approved=False)


def test_tool_schemas_are_published():
    names = {t["name"]: t for t in json_schemas()}
    assert names["book_appointment"]["kind"] == "write" and names["book_appointment"]["requiresApproval"]
    assert "doctor_id" in names["search_slots"]["inputSchema"]["properties"]
