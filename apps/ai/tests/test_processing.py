import time
from pathlib import Path

import pytest

from medicore_ai.processing import process_appointments, process_labs

DATA = Path(__file__).resolve().parents[1] / "data"


def test_sample_lab_file_accepts_good_rows_and_explains_bad_ones():
    out = process_labs((DATA / "sample_labs.csv").read_bytes())
    assert out["summary"] == {"rows": 14, "accepted": 7, "rejected": 7}
    errors = {r["line"]: " ".join(r["errors"]) for r in out["rejected"]}
    assert "duplicate" in errors[9]
    assert "unit mg not valid" in errors[10]
    assert "not a number" in errors[11]
    assert "mrn is missing" in errors[12]
    assert "unknown test XRAY" in errors[13]
    assert "plausible range" in errors[14]
    assert "not a date-time" in errors[15]
    lipid = next(r for r in out["report"] if r["test_code"] == "LIPID")
    assert lipid["count"] == 2 and lipid["abnormal_share"] == 0.5


def test_flags_against_reference_range():
    rows = process_labs(b"mrn,test_code,value,unit,collected_at\nX,CBC,10.9,g/dL,2026-01-01T00:00:00Z\n")["rows"]
    assert rows[0]["flag"] == "low"


@pytest.mark.parametrize("raw,msg", [
    (b"", "empty"),
    (b"mrn,value\nX,1\n", "Missing columns"),
    (b"\xff\xfe\x00bad", "UTF-8"),
])
def test_rejects_unusable_files(raw, msg):
    with pytest.raises(ValueError, match=msg):
        process_labs(raw)


def test_appointment_report():
    out = process_appointments((DATA / "sample_appointments.csv").read_bytes())
    assert out["summary"]["accepted"] == 6
    assert out["summary"]["rejected"] == 3
    asha = next(r for r in out["report"] if r["doctor"] == "Dr. Asha Rao")
    assert asha["no_show_rate"] == pytest.approx(1 / 3, abs=0.001)
    assert asha["avg_wait_minutes"] == 16.5


def test_processes_twenty_thousand_rows_quickly():
    lines = ["mrn,test_code,value,unit,collected_at"]
    lines += [f"MC-{i},GLU,{70 + i % 60},mg/dL,2026-01-01T{i % 24:02d}:{i % 60:02d}:00Z" for i in range(20_000)]
    start = time.perf_counter()
    out = process_labs("\n".join(lines).encode())
    elapsed = time.perf_counter() - start
    assert out["summary"]["accepted"] == 20_000
    assert elapsed < 3.0, f"took {elapsed:.2f}s"
