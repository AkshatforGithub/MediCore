# Architecture

## Services

```mermaid
flowchart LR
  user([Browser])
  subgraph frontend [frontend network]
    web[web<br/>Next.js :3000]
  end
  subgraph backend [backend network]
    api[api<br/>Express :4000]
    ai[ai<br/>FastAPI :8001]
    db[(db<br/>Postgres 16 + pgvector)]
    worker[[notification worker<br/>inside api]]
  end
  llm[(LLM endpoint<br/>when AI_PROVIDER=openai)]

  user -->|pages| web
  user -->|JSON + X-User-Id| api
  api -->|SQL| db
  api -->|actor id, role, allowed patients| ai
  ai -->|read-only SQL, vectors| db
  ai -->|tool calls as the doctor| api
  ai -.-> llm
  worker -->|outbox| db
```

| Service | Responsibility |
|---|---|
| `web` | Login screen and role-based pages. Holds no data of its own; every read and write goes to the API. |
| `api` | The only service that changes clinical, scheduling or billing data. Resolves the caller, enforces role, record and consent rules, writes the audit log, runs state machines and the notification outbox. Proxies `/v1/ai/*` to the AI service. |
| `ai` | Analytics, CSV processing, retrieval, summaries and the booking agent. Reads the database; changes data only by calling the API as the signed-in doctor. |
| `db` | One Postgres database with the `vector` and `btree_gist` extensions. |

Each container runs as a non-root user, has a health check, a memory limit and `restart: unless-stopped`. `web` starts after `api` is healthy, and `api` and `ai` start after `db` is healthy.

## Request path

1. The browser sends `X-User-Id` with every `/v1` call.
2. `resolveActor` loads that user (and their patient id, for patients). Unknown ids get `401`.
3. Route guards check the role (`requireRole`), then `assertPatientAccess` checks the record:
   - patients see only themselves;
   - doctors see patients they are primary doctor for, or have an appointment or encounter with;
   - nurses see patients on their care team;
   - reception, lab and billing see the demographics and records their job needs;
   - clinical access also needs the patient's `treatment` consent.
4. Clinical reads and every denial are written to `audit_logs` with the request id.
5. Errors leave through one handler that returns `{error:{code,message,requestId}}`.

## Data model

```mermaid
erDiagram
  departments ||--o{ users : has
  users ||--o| patients : "is (patient role)"
  users ||--o{ provider_schedules : works
  patients }o--|| users : "primary doctor"
  patients ||--o{ care_team : ""
  users ||--o{ care_team : nurse
  patients ||--o{ appointments : books
  users ||--o{ appointments : doctor
  patients ||--o{ waitlist : waits
  appointments ||--o| encounters : "checked in to"
  patients ||--o{ encounters : ""
  encounters ||--o{ diagnoses : ""
  encounters ||--o{ prescriptions : ""
  encounters ||--o{ lab_orders : ""
  lab_orders ||--o| lab_results : ""
  patients ||--o{ invoices : ""
  invoices ||--o{ invoice_items : ""
  invoices ||--o{ payments : ""
  patients ||--o{ consents : ""
  users ||--o{ audit_logs : actor
  patients ||--o{ notifications : ""
  patients ||--o{ document_chunks : indexed
  users ||--o{ agent_runs : starts
  users ||--o{ ai_requests : ""
  ai_requests ||--o{ ai_feedback : rated
```

Rules held by the database itself:

| Rule | How |
|---|---|
| A doctor cannot have two active appointments that overlap | `EXCLUDE USING gist (doctor_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE status IN ('booked','checked_in')` |
| One active prescription per medicine per patient | partial unique index on `(patient_id, lower(medication)) WHERE status = 'active'` |
| A booking or payment request is stored once | unique `idempotency_key` on `appointments` and `payments` |
| One notification per event | unique `dedupe_key` on `notifications` |
| Amounts and times are sane | `CHECK` constraints: positive item and payment amounts, `ends_at > starts_at`, weekday 0–6 |

All timestamps are stored as `timestamptz` in UTC.

## State machines

```mermaid
stateDiagram-v2
  direction LR
  state Appointment {
    [*] --> booked
    booked --> checked_in
    booked --> cancelled
    booked --> no_show
    checked_in --> completed
    checked_in --> cancelled
  }
  state Encounter {
    [*] --> scheduled
    scheduled --> in_progress
    in_progress --> completed
  }
  state Prescription {
    [*] --> draft
    draft --> active
    draft --> cancelled
    active --> completed
    active --> cancelled
  }
  state LabOrder {
    [*] --> ordered
    ordered --> collected
    collected --> resulted
    ordered --> cancelled
    collected --> cancelled
  }
```

Any other move returns `409 INVALID_TRANSITION`.

## Data flows

### Booking

```mermaid
sequenceDiagram
  participant W as web
  participant A as api
  participant D as db
  W->>A: POST /v1/appointments (Idempotency-Key)
  A->>D: existing row with this key?
  alt key seen before
    A-->>W: 200 same appointment (replayed)
  else new
    A->>D: BEGIN, check schedule, INSERT appointment
    A->>D: INSERT notifications (email + sms)
    A->>D: COMMIT
    alt overlap (exclusion constraint)
      A-->>W: 409 SLOT_TAKEN
    else
      A-->>W: 201 appointment
    end
  end
```

Cancelling runs in one transaction: the appointment becomes `cancelled`, and the first waitlist entry for that doctor and date is booked into the freed slot.

### Notifications

Notifications are written to the `notifications` table in the same transaction as the change that caused them. A worker inside the API polls every few seconds, claims rows with `FOR UPDATE SKIP LOCKED`, sends them through the sandbox sender (which logs the message), and marks them `sent`. A failed send stays `pending` and is retried on the next poll, up to 5 attempts,, then marked `failed`; an admin can queue failed ones again.

### Payments

`POST /v1/invoices/:id/payments` needs an `Idempotency-Key`. The invoice row is locked with `SELECT … FOR UPDATE`, the amount is checked against what is outstanding, and the payment and the invoice's new status are saved together. A repeated key returns the first payment with `meta.replayed: true`.

### AI summary

```mermaid
sequenceDiagram
  participant W as web
  participant A as api
  participant I as ai
  participant D as db
  W->>A: POST /v1/ai/patients/1/summary
  A->>A: role, record access, ai_processing consent
  A->>I: forward with actor id, role, allowed patient ids
  I->>D: read encounters, diagnoses, prescriptions, labs
  I->>I: number facts, neutralise injected text, build prompt summary.v1
  I-->>W: SSE meta (sources)
  I-->>W: SSE token … token
  I->>I: check every sentence cites a source
  I->>D: INSERT ai_requests (latency, tokens, outcome)
  I-->>W: SSE done (grounded, degraded)
```

## FHIR

`/v1/fhir/{Patient|Appointment|Encounter|Observation}/:id` returns FHIR R4 JSON (`application/fhir+json`) mapped from MediCore records. The same access rules and auditing apply. `POST /v1/fhir/Patient` imports a Patient resource; invalid input returns an `OperationOutcome`.

## Logging and health

- API and AI service write JSON logs with the request id. Phone numbers, emails and dates of birth are redacted from API logs, and phone numbers and emails from AI service logs.
- `/health` reports that the process is up; `/ready` checks the database and returns `503` when it cannot be reached.
- When the database is unreachable, API calls return `503 SERVICE_UNAVAILABLE` and recover on their own once it is back.
