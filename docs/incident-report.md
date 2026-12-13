# Incident report: drill of 13 Dec 2026

Three incidents were run on purpose against the Docker Compose stack to check that MediCore detects, contains and records each one. Times are UTC. Request ids were set by hand (`X-Request-Id`) so the log lines and audit rows can be matched.

| # | Incident | Severity | Result |
|---|---|---|---|
| 1 | Two receptionists book the same slot at the same moment | Low | One booking stored, the other refused with `409 SLOT_TAKEN` |
| 2 | Staff and a patient open records outside their access | Medium | Both refused with `403`, both written to the audit log |
| 3 | Database stops for 42 seconds | High | API stays up, returns `503`, recovers by itself |

---

## 1. Appointment conflict

**What happened.** At 09:25:16 two booking requests for Dr. Asha Rao, 14 Dec 11:00–11:30, were sent in parallel (`demo-conflict-a`, `demo-conflict-b`).

**What the system did.**

```text
demo-conflict-b  201  {"data":{"id":8,"patientId":4,"doctorId":1,"startsAt":"2026-12-14T11:00:00.000Z","status":"booked", …}}
demo-conflict-a  409  {"error":{"code":"SLOT_TAKEN","message":"Dr. Asha Rao already has an appointment at that time","requestId":"demo-conflict-a"}}
```

Both requests passed the schedule check at the same time. The database's exclusion constraint on `(doctor_id, tstzrange(starts_at, ends_at))` let only the first insert commit; the second raised `23P01`, which the booking service turned into `SLOT_TAKEN`. Exactly one appointment row exists for that slot, and one confirmation (`appt-8-booked-sms`) was queued and sent.

**User impact.** The second receptionist sees "Dr. Asha Rao already has an appointment at that time" with the option to pick another slot or add the patient to the waitlist. The slot list refreshes after the error.

**Follow-up.** None needed.

---

## 2. Unauthorized access attempts

**What happened.** At 09:25:16:

- Ravi Kumar (nurse, id 4) requested the clinical record of Arjun (patient 3), who is not on Ravi's care team (`demo-denied-1`).
- John Mathew (patient, id 8) requested Sara Thomas's details (patient 2) (`demo-denied-2`).

**What the system did.** Both got `403 FORBIDDEN` with no patient data in the body:

```text
{"error":{"code":"FORBIDDEN","message":"You do not have access to this record","requestId":"demo-denied-1"}}
{"error":{"code":"FORBIDDEN","message":"You do not have access to this record","requestId":"demo-denied-2"}}
```

API log (warning level):

```json
{"level":40,"requestId":"demo-denied-1","actorId":4,"action":"view_clinical_record","resource":"patient","resourceId":"3","msg":"access denied"}
```

Audit log, Admin page filtered to **Denied only**:

| id | at | actor | action | patient | reason | request id |
|---|---|---|---|---|---|---|
| 2 | 09:25:16.381 | Ravi Kumar (nurse) | view_clinical_record | 3 | no_care_relationship | demo-denied-1 |
| 3 | 09:25:16.392 | John Mathew (patient) | view_patient | 2 | not_own_record | demo-denied-2 |

**Follow-up.** An admin reviewing the audit log can see who tried, what they tried, and why it was refused, and can trace each attempt to its log lines by request id.

---

## 3. Database outage

**What happened.** At 09:28:42 the `db` container was stopped (`docker compose stop db`) and started again at 09:29:20.

**Timeline.**

| Time | Event |
|---|---|
| 09:28:42 | `db` stopped. API logs `database connection lost` for the idle pooled connection. |
| 09:28:44 | `GET /ready` → `503 {"status":"not_ready","database":"down"}` (`demo-outage-1`) |
| 09:28:44 | `GET /v1/patients` → `503 SERVICE_UNAVAILABLE` "Database is unavailable, try again shortly" (`demo-outage-2`) |
| 09:28:44 | `GET /health` → `200`; the API process keeps running. The AI service `/ready` also returns `503`. |
| 09:29:20 | `db` started and healthy. |
| 09:29:26 | `/ready` → `200`; `GET /v1/patients` → `200`. No restart of `api`, `ai` or `web`. |

API log lines:

```json
{"level":50,"err":"terminating connection due to administrator command","msg":"database connection lost"}
{"level":30,"req":{"id":"demo-outage-1","method":"GET","url":"/ready"},"res":{"statusCode":503}}
{"level":50,"req":{"id":"demo-outage-2","method":"GET","url":"/v1/patients"},"err":{"type":"DrizzleQueryError", …}}
```

**Root cause found during the drill.** The first run of this drill stopped the API container: the Postgres pool emitted an `error` event for its idle connection and nothing handled it, so Node exited. Requests made during the outage also came back as `500 INTERNAL_ERROR`, because the error handler looked for the connection error code on the outer query error rather than on its cause.

**Fixes made.**

1. The pool now handles `error` events by logging them; the next query opens a new connection.
2. Connections time out after 3 seconds, so requests fail quickly instead of hanging.
3. Connection errors (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ETIMEDOUT`, `ECONNRESET`, `57P01`, `57P03`, `08001`, `08006`, and connection timeouts) are recognised on the error or its cause and returned as `503 SERVICE_UNAVAILABLE`.
4. `api`, `ai` and `web` have `restart: unless-stopped` in Compose.

The timeline above is from the run after these fixes.

**User impact during the outage.** Pages show "Database is unavailable, try again shortly". Nothing is half-written: every change runs in a transaction, and notifications sit in the outbox until they can be sent.

---

## How to repeat the drill

```bash
D=$(date -u -d tomorrow +%F)
# 1. conflict
for k in a b; do
  curl -s -X POST localhost:4000/v1/appointments -H 'x-user-id: 3' -H 'content-type: application/json' \
    -H "x-request-id: demo-conflict-$k" \
    -d "{\"patientId\":4,\"doctorId\":1,\"startsAt\":\"${D}T11:00:00Z\",\"endsAt\":\"${D}T11:30:00Z\"}" &
done; wait

# 2. unauthorized access
curl -s localhost:4000/v1/patients/3/record -H 'x-user-id: 4'
curl -s localhost:4000/v1/patients/2 -H 'x-user-id: 8'
curl -s 'localhost:4000/v1/audit-logs?outcome=denied' -H 'x-user-id: 7'

# 3. outage
docker compose stop db
curl -s localhost:4000/ready; curl -s localhost:4000/v1/patients -H 'x-user-id: 3'
docker compose start db
docker compose logs api --since 2m | grep -E 'demo-|connection lost'
```
