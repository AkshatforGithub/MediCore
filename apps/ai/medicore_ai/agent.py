"""Follow-up booking agent: an explicit state machine with a saved checkpoint after every step.

States
  planning -> searching -> awaiting_approval -> booking -> done
                      \\-> escalated (no free slot)     \\-> searching (slot taken, bounded) / failed
  awaiting_approval -> rejected
"""
from datetime import datetime, timedelta, timezone

from psycopg.types.json import Jsonb

from .api_client import ApiError
from .config import get_settings
from .context import Caller
from .db import connect
from .tools import ToolArgsInvalid, ToolDenied, ToolGateway

MAX_STEPS = 12
TERMINAL = {"done", "rejected", "escalated", "failed"}


class AgentError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _save(conn, run: dict) -> None:
    conn.execute(
        """UPDATE agent_runs SET status = %s, step = %s, state = %s, proposal = %s, approved_by = %s,
           approved_at = %s, updated_at = now() WHERE id = %s""",
        (run["status"], run["step"], Jsonb(run["state"]), Jsonb(run["proposal"]) if run["proposal"] else None,
         run.get("approved_by"), run.get("approved_at"), run["id"]))


def _log(run: dict, event: str, **data) -> None:
    run["state"].setdefault("history", []).append({"at": _now(), "event": event, **data})


def _advance(conn, run: dict, gateway: ToolGateway, actor_id: int) -> dict:
    """Runs steps until the run needs a person or reaches an end state. Each step is checkpointed."""
    s = run["state"]
    while run["status"] not in TERMINAL and run["status"] != "awaiting_approval":
        if run["step"] >= MAX_STEPS:
            run["status"] = "escalated"
            _log(run, "step_limit_reached")
            break
        run["step"] += 1

        if run["status"] == "planning":
            s["plan"] = ["search_slots", "propose", "await_approval", "book_appointment"]
            run["status"] = "searching"
            _log(run, "planned")

        elif run["status"] == "searching":
            found = None
            start = datetime.now(timezone.utc).date() + timedelta(days=1)
            for offset in range(get_settings().agent_max_search_days):
                day = start + timedelta(days=offset)
                try:
                    slots = gateway.call("search_slots", {"doctor_id": s["doctor_id"], "date": day.isoformat()}, user_id=actor_id)
                except ApiError as e:
                    run["status"] = "failed"
                    _log(run, "tool_failed", tool="search_slots", code=e.code)
                    break
                taken = set(s.get("rejected_slots", []))
                free = [x for x in slots if x["startsAt"] not in taken]
                if free:
                    found = free[0]
                    break
            if run["status"] == "failed":
                break
            if found is None:
                run["status"] = "escalated"
                _log(run, "no_slot_found", days=get_settings().agent_max_search_days)
            else:
                run["proposal"] = {"patientId": s["patient_id"], "doctorId": s["doctor_id"], "startsAt": found["startsAt"],
                                   "endsAt": found["endsAt"], "reason": s["reason"]}
                run["status"] = "awaiting_approval"
                _log(run, "proposed", startsAt=found["startsAt"])
        _save(conn, run)
    _save(conn, run)
    return run


def _row_to_run(row: dict) -> dict:
    return {k: row[k] for k in ("id", "actor_id", "patient_id", "goal", "status", "step", "state", "proposal",
                                "approved_by", "approved_at", "created_at", "updated_at")}


def start(caller: Caller, patient_id: int, reason: str, gateway: ToolGateway) -> dict:
    if caller.role != "doctor":
        raise AgentError(403, "FORBIDDEN", "Only doctors can start this workflow")
    if not caller.may_read(patient_id):
        raise AgentError(403, "FORBIDDEN", "You do not have access to this patient")
    state = {"patient_id": patient_id, "doctor_id": caller.actor_id, "reason": reason[:200], "booking_attempts": 0}
    with connect() as conn:
        row = conn.execute(
            """INSERT INTO agent_runs (actor_id, patient_id, goal, status, step, state)
               VALUES (%s,%s,'book_follow_up','planning',0,%s) RETURNING *""",
            (caller.actor_id, patient_id, Jsonb(state))).fetchone()
        run = _row_to_run(row)
        _log(run, "started")
        return _advance(conn, run, gateway, caller.actor_id)


def get(caller: Caller, run_id: int) -> dict:
    with connect() as conn:
        row = conn.execute("SELECT * FROM agent_runs WHERE id = %s", (run_id,)).fetchone()
    if not row or (row["actor_id"] != caller.actor_id and caller.role != "admin"):
        raise AgentError(404, "NOT_FOUND", "Agent run not found")
    return _row_to_run(row)


def decide(caller: Caller, run_id: int, decision: str, gateway: ToolGateway) -> dict:
    """Approve or reject the proposal. Repeating an approval never books twice."""
    with connect() as conn:
        with conn.transaction():
            row = conn.execute("SELECT * FROM agent_runs WHERE id = %s FOR UPDATE", (run_id,)).fetchone()
            if not row or row["actor_id"] != caller.actor_id:
                raise AgentError(404, "NOT_FOUND", "Agent run not found")
            run = _row_to_run(row)
            if run["status"] == "done" and decision == "approve":
                return run
            if run["status"] != "awaiting_approval":
                raise AgentError(409, "INVALID_STATE", f"Run is {run['status']}, nothing to {decision}")

            if decision == "reject":
                run["status"] = "rejected"
                _log(run, "rejected", by=caller.actor_id)
                _save(conn, run)
                return run

            run["approved_by"], run["approved_at"] = caller.actor_id, datetime.now(timezone.utc)
            run["status"] = "booking"
            run["step"] += 1
            p = run["proposal"]
            _log(run, "approved", by=caller.actor_id, startsAt=p["startsAt"])
            _save(conn, run)
            key = f"agent-run-{run['id']}-{run['state']['booking_attempts']}"
            try:
                result = gateway.call("book_appointment", {
                    "patient_id": p["patientId"], "doctor_id": p["doctorId"], "starts_at": p["startsAt"],
                    "ends_at": p["endsAt"], "reason": p["reason"], "idempotency_key": key,
                }, user_id=caller.actor_id, approved=True)
                run["state"]["result"] = result
                run["status"] = "done"
                _log(run, "booked", appointmentId=result["appointmentId"])
            except ApiError as e:
                run["state"]["booking_attempts"] += 1
                if e.code == "SLOT_TAKEN" and run["state"]["booking_attempts"] < get_settings().agent_max_booking_attempts:
                    run["state"].setdefault("rejected_slots", []).append(p["startsAt"])
                    run["proposal"] = None
                    run["status"] = "searching"
                    _log(run, "slot_taken_searching_again")
                    _save(conn, run)
                    return _advance(conn, run, gateway, caller.actor_id)
                run["status"] = "failed" if e.code != "SLOT_TAKEN" else "escalated"
                _log(run, "booking_failed", code=e.code)
            except (ToolDenied, ToolArgsInvalid) as e:
                run["status"] = "failed"
                _log(run, "tool_rejected", error=str(e)[:200])
            _save(conn, run)
            return run
