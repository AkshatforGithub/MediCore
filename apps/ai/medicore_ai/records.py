"""Reads a patient's record as numbered facts, each tied to the row it came from."""
from dataclasses import dataclass

from psycopg import Connection

from .safety import neutralise

LAB_NAMES = {"LIPID": "LDL cholesterol", "HBA1C": "HbA1c", "CBC": "Haemoglobin", "TROP": "Troponin I",
             "TSH": "TSH", "GLU": "Fasting glucose"}


@dataclass
class Fact:
    text: str
    source_type: str
    source_id: int
    label: str

    def ref(self) -> dict:
        return {"type": self.source_type, "id": self.source_id, "label": self.label}


def patient_label(conn: Connection, patient_id: int) -> str | None:
    row = conn.execute("SELECT mrn, date_of_birth, sex FROM patients WHERE id = %s", (patient_id,)).fetchone()
    if not row:
        return None
    return f"{row['mrn']}, born {row['date_of_birth']:%Y}, {row['sex'] or 'sex not recorded'}"


def ai_consent(conn: Connection, patient_id: int) -> bool:
    row = conn.execute("SELECT status FROM consents WHERE patient_id = %s AND scope = 'ai_processing'", (patient_id,)).fetchone()
    return bool(row and row["status"] == "granted")


def load_facts(conn: Connection, patient_id: int) -> list[Fact]:
    facts: list[Fact] = []
    for e in conn.execute(
        """SELECT id, reason, notes, status, coalesce(started_at, created_at) AS at FROM encounters
           WHERE patient_id = %s ORDER BY coalesce(started_at, created_at) DESC LIMIT 5""", (patient_id,)):
        text = f"Visit on {e['at']:%d %b %Y} for {e['reason'] or 'unspecified reason'} ({e['status'].replace('_', ' ')})"
        if e["notes"]:
            text += f": {e['notes']}"
        facts.append(Fact(neutralise(text), "encounter", e["id"], f"Encounter {e['id']}"))
    for d in conn.execute(
        """SELECT d.id, d.code, d.description FROM diagnoses d JOIN encounters e ON e.id = d.encounter_id
           WHERE e.patient_id = %s ORDER BY d.id""", (patient_id,)):
        facts.append(Fact(neutralise(f"Diagnosis {d['code']}: {d['description']}"), "diagnosis", d["id"], f"Diagnosis {d['code']}"))
    for p in conn.execute(
        "SELECT id, medication, dose, frequency, status FROM prescriptions WHERE patient_id = %s ORDER BY id", (patient_id,)):
        facts.append(Fact(neutralise(f"{p['medication']} {p['dose']} {p['frequency'].lower()}, status {p['status']}"),
                          "prescription", p["id"], f"Prescription {p['id']}"))
    for lab in conn.execute(
        """SELECT o.id, o.test_code, o.status, o.ordered_at, r.value, r.unit, r.flag, r.ref_low, r.ref_high
           FROM lab_orders o LEFT JOIN lab_results r ON r.lab_order_id = o.id
           WHERE o.patient_id = %s ORDER BY o.ordered_at DESC""", (patient_id,)):
        name = LAB_NAMES.get(lab["test_code"], lab["test_code"])
        if lab["value"] is not None:
            text = (f"{name} was {float(lab['value']):g} {lab['unit']} ({lab['flag']}, reference "
                    f"{float(lab['ref_low']):g}-{float(lab['ref_high']):g})")
        else:
            text = f"{name} ordered on {lab['ordered_at']:%d %b %Y}, result pending ({lab['status']})"
        facts.append(Fact(text, "lab_order", lab["id"], f"Lab order {lab['id']}"))
    return facts
