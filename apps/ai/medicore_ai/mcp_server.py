"""MCP server exposing MediCore's scheduling tools to MCP clients.

Run:  MEDICORE_USER_ID=1 uv run python -m medicore_ai.mcp_server
The tools act as that user, and the core API applies that user's permissions to every call.
"""
import os

from mcp.server.mcpserver import MCPServer

from .api_client import ApiClient, ApiError
from .tools import ToolArgsInvalid, ToolDenied, ToolGateway

mcp = MCPServer("medicore")
_gateway = ToolGateway(ApiClient())


def _user() -> int:
    uid = os.environ.get("MEDICORE_USER_ID", "")
    if not uid.isdigit():
        raise RuntimeError("Set MEDICORE_USER_ID to the MediCore user this server acts as")
    return int(uid)


def _call(name: str, args: dict, approved: bool = False) -> dict:
    try:
        return {"ok": True, "result": _gateway.call(name, args, user_id=_user(), approved=approved)}
    except (ToolDenied, ToolArgsInvalid) as e:
        return {"ok": False, "error": {"code": "TOOL_REJECTED", "message": str(e)}}
    except ApiError as e:
        return {"ok": False, "error": {"code": e.code, "message": e.message}}


@mcp.tool()
def search_slots(doctor_id: int, date: str) -> dict:
    """Read only. Lists a doctor's free 30-minute appointment slots on a date (YYYY-MM-DD, UTC)."""
    return _call("search_slots", {"doctor_id": doctor_id, "date": date})


@mcp.tool()
def book_appointment(patient_id: int, doctor_id: int, starts_at: str, ends_at: str, idempotency_key: str,
                     approved_by_user: bool, reason: str = "Follow-up") -> dict:
    """Write. Books an appointment. Only call after the user has explicitly approved this exact slot,
    and pass approved_by_user=true. Reusing the same idempotency_key never creates a second booking."""
    return _call("book_appointment", {"patient_id": patient_id, "doctor_id": doctor_id, "starts_at": starts_at,
                                      "ends_at": ends_at, "reason": reason, "idempotency_key": idempotency_key},
                 approved=approved_by_user is True)


if __name__ == "__main__":
    mcp.run()
