"""The only actions the agent (and the MCP server) can take. Each has a schema, a kind and a timeout."""
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

from pydantic import BaseModel, Field, PositiveInt, ValidationError, field_validator

from .api_client import ApiClient


class SearchSlotsArgs(BaseModel):
    doctor_id: PositiveInt
    date: date

    @field_validator("date")
    @classmethod
    def within_range(cls, v: date) -> date:
        today = datetime.now(timezone.utc).date()
        if v < today or v > today + timedelta(days=60):
            raise ValueError("date must be within the next 60 days")
        return v


class Slot(BaseModel):
    startsAt: datetime
    endsAt: datetime


class BookAppointmentArgs(BaseModel):
    patient_id: PositiveInt
    doctor_id: PositiveInt
    starts_at: datetime
    ends_at: datetime
    reason: str = Field(default="Follow-up", max_length=200)
    idempotency_key: str = Field(pattern=r"^[\w-]{8,100}$")


class ToolDenied(Exception):
    pass


class ToolArgsInvalid(Exception):
    pass


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    kind: str  # read | write
    args: type[BaseModel]
    requires_approval: bool
    run: Callable[[ApiClient, int, Any], Any]


def _search(api: ApiClient, user_id: int, a: SearchSlotsArgs) -> list[dict]:
    raw = api.free_slots(user_id, a.doctor_id, a.date.isoformat())
    return [Slot.model_validate(s).model_dump(mode="json") for s in raw][:50]


def _book(api: ApiClient, user_id: int, a: BookAppointmentArgs) -> dict:
    body = {"patientId": a.patient_id, "doctorId": a.doctor_id, "startsAt": a.starts_at.isoformat(),
            "endsAt": a.ends_at.isoformat(), "reason": a.reason}
    res = api.book(user_id, body, a.idempotency_key)
    appt = res["data"]
    return {"appointmentId": int(appt["id"]), "startsAt": appt["startsAt"], "replayed": bool(res.get("meta", {}).get("replayed"))}


TOOLS: dict[str, Tool] = {
    "search_slots": Tool("search_slots", "List a doctor's free appointment slots on one day.", "read", SearchSlotsArgs, False, _search),
    "book_appointment": Tool("book_appointment", "Book an appointment. Needs a person's approval first.", "write", BookAppointmentArgs, True, _book),
}


class ToolGateway:
    """Validates every call against the allowlist and schema and enforces approval for writes."""

    def __init__(self, api: ApiClient, allowed: set[str] | None = None):
        self.api = api
        self.allowed = allowed if allowed is not None else set(TOOLS)

    def call(self, name: str, args: dict, *, user_id: int, approved: bool = False):
        tool = TOOLS.get(name)
        if tool is None or name not in self.allowed:
            raise ToolDenied(f"tool {name!r} is not allowed")
        if tool.requires_approval and not approved:
            raise ToolDenied(f"tool {name!r} needs human approval")
        try:
            parsed = tool.args.model_validate(args)
        except ValidationError as e:
            raise ToolArgsInvalid(str(e.errors()[0]["msg"])) from e
        return tool.run(self.api, user_id, parsed)


def json_schemas() -> list[dict]:
    return [{"name": t.name, "description": t.description, "kind": t.kind, "requiresApproval": t.requires_approval,
             "inputSchema": t.args.model_json_schema()} for t in TOOLS.values()]
