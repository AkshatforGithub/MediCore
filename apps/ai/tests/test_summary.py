import json

from fastapi.testclient import TestClient

from medicore_ai import main
from medicore_ai.config import get_settings
from medicore_ai.providers.base import ProviderError
from medicore_ai.providers.mock import MockProvider
from medicore_ai.providers.resilient import Resilient
from tests.conftest import headers

client = TestClient(main.app)


def events(text: str) -> list[tuple[str, dict]]:
    out = []
    for block in text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines())
        out.append((lines["event"], json.loads(lines["data"])))
    return out


def test_streams_a_grounded_summary_with_sources():
    r = client.post("/assist/summary", json={"patient_id": 1}, headers=headers(1, "doctor", "1,2,3"))
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    ev = events(r.text)
    assert ev[0][0] == "meta" and len(ev[0][1]["sources"]) > 3
    assert ev[0][1]["promptVersion"] == "summary.v1"
    assert [e for e, _ in ev].count("token") > 5
    assert ev[-1][0] == "done" and ev[-1][1]["grounded"] is True


def test_refuses_patients_outside_scope():
    r = client.post("/assist/summary", json={"patient_id": 1}, headers=headers(2, "doctor", "4,5"))
    assert r.status_code == 403


class Down:
    name, model = "down", "d"

    def complete(self, *a):
        raise ProviderError("down")

    def stream(self, *a):
        raise ProviderError("down")


def test_reports_provider_outage_as_an_event():
    main.app.dependency_overrides[main.get_llm] = lambda: Resilient(Down(), None, retries=0, sleep=lambda s: None)
    try:
        ev = events(client.post("/assist/summary", json={"patient_id": 1}, headers=headers(1, "doctor")).text)
    finally:
        main.app.dependency_overrides.clear()
    assert ev[-1] == ("error", {"code": "AI_UNAVAILABLE", "message": "The assistant is unavailable. The record itself is still available."})


def test_degrades_to_fallback_provider():
    main.app.dependency_overrides[main.get_llm] = lambda: Resilient(Down(), MockProvider(), retries=0, sleep=lambda s: None)
    try:
        ev = events(client.post("/assist/summary", json={"patient_id": 1}, headers=headers(1, "doctor")).text)
    finally:
        main.app.dependency_overrides.clear()
    assert ev[-1][0] == "done" and ev[-1][1]["degraded"] is True


def test_can_be_switched_off(monkeypatch):
    monkeypatch.setattr(get_settings(), "ai_enabled", False)
    r = client.post("/assist/summary", json={"patient_id": 1}, headers=headers(1, "doctor"))
    assert r.status_code == 503 and r.json()["error"]["code"] == "AI_UNAVAILABLE"
    assert client.get("/analytics/population", headers=headers(7, "admin")).status_code == 200
