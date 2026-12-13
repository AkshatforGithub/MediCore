"""Validates and reports on synthetic lab and appointment CSV files."""
import csv
import io
import json
import statistics
from datetime import datetime
from pathlib import Path

REFERENCE = json.loads((Path(__file__).parent.parent / "data" / "reference_ranges.json").read_text())
MAX_ROWS = 50_000


def _parse_dt(v: str) -> datetime:
    return datetime.fromisoformat(v.strip().replace("Z", "+00:00"))


def _reader(raw: bytes):
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValueError("File is not UTF-8 text")
    if not text.strip():
        raise ValueError("File is empty")
    return csv.DictReader(io.StringIO(text))


def process_labs(raw: bytes) -> dict:
    reader = _reader(raw)
    need = {"mrn", "test_code", "value", "unit", "collected_at"}
    missing = need - set(reader.fieldnames or [])
    if missing:
        raise ValueError(f"Missing columns: {', '.join(sorted(missing))}")

    clean, rejected, seen = [], [], set()
    for line, row in enumerate(reader, start=2):
        if line - 1 > MAX_ROWS:
            raise ValueError(f"Too many rows (limit {MAX_ROWS})")
        errors = []
        mrn, code, unit = (row.get("mrn") or "").strip(), (row.get("test_code") or "").strip().upper(), (row.get("unit") or "").strip()
        ref = REFERENCE.get(code)
        if not mrn:
            errors.append("mrn is missing")
        if ref is None:
            errors.append(f"unknown test {code or '(blank)'}")
        value = None
        try:
            value = float((row.get("value") or "").strip())
        except ValueError:
            errors.append("value is not a number")
        try:
            collected = _parse_dt(row.get("collected_at") or "")
        except ValueError:
            errors.append("collected_at is not a date-time")
            collected = None
        if ref and unit not in ref["units"]:
            errors.append(f"unit {unit or '(blank)'} not valid for {code}, expected {'/'.join(ref['units'])}")
        if ref and value is not None and not (ref["min"] <= value <= ref["max"]):
            errors.append(f"value {value:g} outside plausible range {ref['min']}-{ref['max']}")
        key = (mrn, code, row.get("collected_at"))
        if not errors and key in seen:
            errors.append("duplicate of an earlier row")
        if errors:
            rejected.append({"line": line, "errors": errors})
            continue
        seen.add(key)
        flag = "low" if value < ref["low"] else "high" if value > ref["high"] else "normal"
        clean.append({"mrn": mrn, "test_code": code, "value": value, "unit": unit, "collected_at": collected.isoformat(), "flag": flag})

    by_test: dict[str, list[dict]] = {}
    for r in clean:
        by_test.setdefault(r["test_code"], []).append(r)
    report = [{
        "test_code": code, "count": len(rows),
        "mean": round(statistics.fmean(r["value"] for r in rows), 2),
        "abnormal_share": round(sum(r["flag"] != "normal" for r in rows) / len(rows), 3),
    } for code, rows in sorted(by_test.items())]
    return {"summary": {"rows": len(clean) + len(rejected), "accepted": len(clean), "rejected": len(rejected)},
            "report": report, "rejected": rejected[:500], "rows": clean[:1000]}


def process_appointments(raw: bytes) -> dict:
    reader = _reader(raw)
    need = {"appointment_id", "doctor", "scheduled_at", "status"}
    missing = need - set(reader.fieldnames or [])
    if missing:
        raise ValueError(f"Missing columns: {', '.join(sorted(missing))}")
    statuses = {"completed", "cancelled", "no_show", "booked"}
    ok, rejected, ids = [], [], set()
    for line, row in enumerate(reader, start=2):
        errors = []
        aid = (row.get("appointment_id") or "").strip()
        status = (row.get("status") or "").strip().lower()
        if not aid:
            errors.append("appointment_id is missing")
        elif aid in ids:
            errors.append("duplicate appointment_id")
        if status not in statuses:
            errors.append(f"unknown status {status or '(blank)'}")
        try:
            sched = _parse_dt(row.get("scheduled_at") or "")
        except ValueError:
            errors.append("scheduled_at is not a date-time")
            sched = None
        wait = None
        seen_at = (row.get("seen_at") or "").strip()
        if seen_at and sched:
            try:
                wait = (_parse_dt(seen_at) - sched).total_seconds() / 60
                if wait < -60:
                    errors.append("seen_at is before scheduled_at")
            except ValueError:
                errors.append("seen_at is not a date-time")
        if errors:
            rejected.append({"line": line, "errors": errors})
            continue
        ids.add(aid)
        ok.append({"doctor": (row.get("doctor") or "unknown").strip(), "status": status, "wait": max(0.0, wait) if wait is not None else None})

    doctors: dict[str, list[dict]] = {}
    for r in ok:
        doctors.setdefault(r["doctor"], []).append(r)
    report = []
    for doc, rows in sorted(doctors.items()):
        waits = [r["wait"] for r in rows if r["wait"] is not None]
        report.append({"doctor": doc, "appointments": len(rows),
                       "no_show_rate": round(sum(r["status"] == "no_show" for r in rows) / len(rows), 3),
                       "avg_wait_minutes": round(statistics.fmean(waits), 1) if waits else None})
    return {"summary": {"rows": len(ok) + len(rejected), "accepted": len(ok), "rejected": len(rejected)},
            "report": report, "rejected": rejected[:500]}
