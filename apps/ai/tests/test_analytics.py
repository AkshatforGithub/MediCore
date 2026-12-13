from fastapi.testclient import TestClient

from medicore_ai.main import app
from tests.conftest import headers

client = TestClient(app)


def test_population_counts_every_patient():
    r = client.get("/analytics/population", headers=headers(7, "admin"))
    assert r.status_code == 200
    body = r.json()["data"]
    assert body["total"] == 6
    assert sum(b["patients"] for b in body["ageBands"]) == 6


def test_utilization_and_turnaround_shapes():
    u = client.get("/analytics/utilization", headers=headers(1, "doctor")).json()["data"]
    assert {row["doctor"] for row in u} == {"Dr. Asha Rao", "Dr. Vikram Shah"}
    assert all(0 <= float(row["utilization"]) <= 1 for row in u)
    lab = client.get("/analytics/lab-turnaround", headers=headers(7, "admin")).json()["data"]
    assert {row["test_code"] for row in lab} >= {"LIPID", "CBC"}


def test_wait_times():
    w = client.get("/analytics/wait-times", headers=headers(7, "admin")).json()["data"]
    assert w["visits"] == 3
    assert w["avg_wait_minutes"] == 12.0
    assert w["avg_lead_days"] > 0


def test_roles_and_validation():
    assert client.get("/analytics/population", headers=headers(4, "nurse")).status_code == 403
    assert client.get("/analytics/population").status_code == 401
    r = client.get("/analytics/utilization?start=2026-05-01&end=2026-01-01", headers=headers(7, "admin"))
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"


def test_csv_upload_endpoint():
    files = {"file": ("labs.csv", b"mrn,test_code,value,unit,collected_at\nMC-1,TSH,2,mIU/L,2026-01-01T00:00:00Z\n", "text/csv")}
    r = client.post("/process/labs", files=files, headers=headers(5, "lab_tech"))
    assert r.status_code == 200 and r.json()["data"]["summary"]["accepted"] == 1
    bad = client.post("/process/labs", files={"file": ("x.csv", b"", "text/csv")}, headers=headers(5, "lab_tech"))
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "INVALID_FILE"
    assert client.post("/process/labs", files=files, headers=headers(6, "billing")).status_code == 403
