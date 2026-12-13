import asyncio

from medicore_ai import mcp_server


def test_tools_are_registered_with_schemas():
    tools = {t.name: t for t in asyncio.run(mcp_server.mcp.list_tools())}
    assert set(tools) == {"search_slots", "book_appointment"}
    assert "approved_by_user" in tools["book_appointment"].input_schema["required"]


def test_write_tool_refuses_without_approval(monkeypatch):
    monkeypatch.setenv("MEDICORE_USER_ID", "1")
    out = mcp_server.book_appointment(1, 1, "2030-01-01T09:00:00Z", "2030-01-01T09:30:00Z", "mcp-key-0001", approved_by_user=False)
    assert out == {"ok": False, "error": {"code": "TOOL_REJECTED", "message": "tool 'book_appointment' needs human approval"}}


def test_bad_arguments_are_rejected_before_any_call(monkeypatch):
    monkeypatch.setenv("MEDICORE_USER_ID", "1")
    out = mcp_server.search_slots(-3, "not-a-date")
    assert out["ok"] is False and out["error"]["code"] == "TOOL_REJECTED"
