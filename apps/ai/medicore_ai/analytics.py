"""Operational reports. Read-only, aggregate figures only: no diagnoses or treatment advice."""
from datetime import date

from psycopg import Connection


def utilization(conn: Connection, start: date, end: date) -> list[dict]:
    """Booked share of scheduled slot capacity per doctor between start and end (inclusive)."""
    return conn.execute(
        """
        WITH days AS (SELECT d::date AS day FROM generate_series(%(s)s::date, %(e)s::date, '1 day') d),
        capacity AS (
          SELECT ps.doctor_id, SUM(((EXTRACT(EPOCH FROM (ps.end_time::time - ps.start_time::time)) / 60) / ps.slot_minutes))::int AS slots
          FROM provider_schedules ps JOIN days ON EXTRACT(DOW FROM days.day) = ps.weekday GROUP BY ps.doctor_id),
        used AS (
          SELECT doctor_id,
                 COUNT(*) FILTER (WHERE status IN ('booked','checked_in','completed')) AS booked,
                 COUNT(*) FILTER (WHERE status = 'no_show') AS no_shows,
                 COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled
          FROM appointments WHERE starts_at::date BETWEEN %(s)s AND %(e)s GROUP BY doctor_id)
        SELECT u.id AS doctor_id, u.name AS doctor, COALESCE(c.slots, 0) AS capacity,
               COALESCE(x.booked, 0) AS booked, COALESCE(x.no_shows, 0) AS no_shows, COALESCE(x.cancelled, 0) AS cancelled,
               CASE WHEN COALESCE(c.slots, 0) = 0 THEN 0 ELSE ROUND(COALESCE(x.booked, 0)::numeric / c.slots, 3) END AS utilization
        FROM users u LEFT JOIN capacity c ON c.doctor_id = u.id LEFT JOIN used x ON x.doctor_id = u.id
        WHERE u.role = 'doctor' ORDER BY u.name""", {"s": start, "e": end}).fetchall()


def wait_times(conn: Connection, start: date, end: date) -> dict:
    """Days from booking to visit, and minutes from scheduled start to the doctor starting the encounter."""
    row = conn.execute(
        """
        SELECT COUNT(*) AS visits,
               ROUND(AVG(EXTRACT(EPOCH FROM (a.starts_at - a.created_at)) / 86400)::numeric, 1) AS avg_lead_days,
               ROUND(AVG(GREATEST(0, EXTRACT(EPOCH FROM (e.started_at - a.starts_at)) / 60))::numeric, 1) AS avg_wait_minutes,
               ROUND((PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (e.started_at - a.starts_at)) / 60)))::numeric, 1) AS p90_wait_minutes
        FROM appointments a LEFT JOIN encounters e ON e.appointment_id = a.id
        WHERE a.status = 'completed' AND a.starts_at::date BETWEEN %(s)s AND %(e)s""", {"s": start, "e": end}).fetchone()
    return {k: (float(v) if v is not None and k != "visits" else v) for k, v in row.items()}


def lab_turnaround(conn: Connection, start: date, end: date) -> list[dict]:
    return conn.execute(
        """
        SELECT test_code, COUNT(*) AS resulted,
               ROUND(AVG(EXTRACT(EPOCH FROM (resulted_at - ordered_at)) / 3600)::numeric, 1) AS avg_hours,
               ROUND(MAX(EXTRACT(EPOCH FROM (resulted_at - ordered_at)) / 3600)::numeric, 1) AS max_hours,
               (SELECT COUNT(*) FROM lab_orders p WHERE p.test_code = o.test_code AND p.status IN ('ordered','collected')) AS pending
        FROM lab_orders o WHERE status = 'resulted' AND ordered_at::date BETWEEN %(s)s AND %(e)s
        GROUP BY test_code ORDER BY test_code""", {"s": start, "e": end}).fetchall()


def population(conn: Connection) -> dict:
    bands = conn.execute(
        """
        SELECT CASE WHEN age < 18 THEN '0-17' WHEN age < 40 THEN '18-39' WHEN age < 65 THEN '40-64' ELSE '65+' END AS band,
               COUNT(*) AS patients
        FROM (SELECT DATE_PART('year', AGE(date_of_birth))::int AS age FROM patients) x GROUP BY 1 ORDER BY 1""").fetchall()
    sex = conn.execute("SELECT COALESCE(sex, 'not recorded') AS sex, COUNT(*) AS patients FROM patients GROUP BY 1 ORDER BY 1").fetchall()
    total = conn.execute("SELECT COUNT(*) AS n FROM patients").fetchone()["n"]
    return {"total": total, "ageBands": bands, "sex": sex}
