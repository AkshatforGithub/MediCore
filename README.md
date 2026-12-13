# MediCore

Hospital appointment and patient-care platform: patient registration, scheduling with a waitlist, encounters with diagnoses, prescriptions and lab orders, lab results, billing, consent, audit logging, FHIR R4 mapping, notifications and an AI assistant for summaries, record search and follow-up booking.

All data in this repository is synthetic.

## Contents

| Path | What it is |
|---|---|
| `apps/api` | REST API: Express, TypeScript, zod, Drizzle ORM |
| `apps/ai` | AI and data service: FastAPI, Python, pgvector |
| `apps/web` | Web app: Next.js, React, Tailwind, TanStack Query |
| `infra/db` | Database init script (extensions and the test database) |
| `docs/` | Architecture, AI guide, incident report, Postman collection |

## Run everything with Docker

```bash
cp .env.example .env          # set POSTGRES_PASSWORD
docker compose up --build -d
docker compose exec api node dist/db/seed.js
```

The API applies migrations on start. Once every service reports `healthy` in `docker compose ps`:

| Service | URL |
|---|---|
| Web app | http://localhost:3000 |
| API | http://localhost:4000 |
| API reference (Swagger UI) | http://localhost:4000/docs |
| Database | localhost:5433 |

The AI service is reachable only from the API, on the internal network.

## Run for development

Requirements: Node 24, npm, [uv](https://docs.astral.sh/uv/), Docker.

```bash
cp .env.example .env
docker compose up -d db
npm install

# API
cp apps/api/.env.example apps/api/.env
npm run db:migrate -w @medicore/api
npm run db:seed -w @medicore/api
npm run dev -w @medicore/api              # http://localhost:4000

# AI service
cd apps/ai && cp .env.example .env && uv sync
uv run uvicorn medicore_ai.main:app --port 8001

# Web
npm run dev -w @medicore/web              # http://localhost:3000
```

## Signing in

The login page lists the seeded users. Pick one and press **Continue**. The web app then sends that user's id in the `X-User-Id` header on every request, and the API looks up the user's role and applies role, record and consent rules on the server.

| Id | User | Role | Sees |
|---|---|---|---|
| 1 | Dr. Asha Rao | Doctor (Cardiology) | Own patients, encounters, assistant |
| 2 | Dr. Vikram Shah | Doctor (General Medicine) | Own patients, encounters, assistant |
| 3 | Neha Singh | Receptionist | Registration, booking, waitlist, check-in |
| 4 | Ravi Kumar | Nurse | Care-team patients, check-in |
| 5 | Imran Shaikh | Lab technician | Lab worklist and results |
| 6 | Priya Menon | Billing | Invoices and payments |
| 7 | Admin User | Admin | Analytics, audit log, notifications |
| 8 | John Mathew | Patient | Own record, appointments, bills |
| 9 | Sara Thomas | Patient | Own record, appointments, bills |

## Demo walkthrough

1. **Neha (reception):** book Sara with Dr. Asha Rao, then try the same slot for another patient. The second booking is refused with `SLOT_TAKEN`. Add Kabir to the waitlist and cancel a booking: the freed slot goes to the first patient waiting.
2. **Dr. Asha Rao:** open John's record, start an encounter, add a diagnosis, prescribe, and order a lab test.
3. **Imran (lab):** mark the sample collected and enter the result. A wrong unit or an impossible value is rejected; the result gets a low, normal or high flag.
4. **Priya (billing):** record a payment on John's invoice. Sending the same request twice records it once.
5. **Ravi (nurse):** try to open Arjun's record, who is not in Ravi's care. Access is denied.
6. **Admin:** see utilisation, wait times and lab turnaround, and filter the audit log to denied actions to find Ravi's attempt.
7. **Dr. Asha Rao, Assistant:** stream a summary of John's record with numbered sources, search the record, then start the follow-up agent and approve its proposed slot.

## Hosted on Vercel

Live at **https://medicore-flame.vercel.app**.

`vercel.json` deploys the three apps as services of one Vercel project:

| Service | Root | Public routes |
|---|---|---|
| `web` | `apps/web` | everything not listed below |
| `api` | `apps/api` (entry `src/index.ts`) | `/v1/*`, `/docs`, `/openapi.json`, `/health`, `/ready` |
| `ai` | `apps/ai` (`medicore_ai.main:app`) | none; the API reaches it through a service binding (`AI_SERVICE_URL`) |

The database is a Neon Postgres connected to the project, which provides `DATABASE_URL`. The project also sets `AI_ENABLED`, `AI_PROVIDER` and `DB_CONNECT_TIMEOUT_MS`. On Vercel the notification outbox is sent after each request that changes data.

To deploy, migrate and seed:

```bash
vercel deploy --prod
vercel env pull .env.local
cd apps/api
DATABASE_URL="<DATABASE_URL_UNPOOLED from .env.local>" npm run db:migrate
DATABASE_URL="<DATABASE_URL_UNPOOLED from .env.local>" npm run db:seed
```

## Tests

```bash
npm test -w @medicore/api        # Vitest + Supertest against the medicore_test database
cd apps/ai && uv run pytest      # pytest against the same test database
cd apps/ai && uv run python -m evals.run   # AI evaluation set
```

The database container must be running. Tests reset and reseed `medicore_test`, never the development database.

## API

- Swagger UI at `/docs`; the spec is `apps/api/openapi.yaml` and is also served at `/openapi.json`.
- Postman: import `docs/postman/MediCore.postman_collection.json`. Each request already carries the `X-User-Id` of a user allowed to make it.
- Every error has the shape `{"error": {"code", "message", "requestId"}}`. Validation errors add `details` with one entry per field.
- Every response carries `X-Request-Id`; send your own to trace a request through the API and AI service logs.

## Configuration

Root `.env` (Docker Compose):

| Variable | Default | Meaning |
|---|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `medicore` / – / `medicore` | Database credentials |
| `DB_PORT`, `API_PORT`, `WEB_PORT` | 5433, 4000, 3000 | Host ports (bound to 127.0.0.1) |
| `AI_ENABLED` | `true` | `false` turns off every AI feature; the rest of the app works the same |
| `AI_PROVIDER` | `mock` | `mock` or `openai` (any OpenAI-compatible endpoint) |
| `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY` | empty | Used when `AI_PROVIDER=openai` |

Full documentation (PDF): [docs/MediCore-Documentation.pdf](docs/MediCore-Documentation.pdf) · Demo video: [docs/MediCore-Demo.mp4](docs/MediCore-Demo.mp4)

More detail: [Architecture](docs/architecture.md) · [AI features](docs/ai.md) · [Incident report](docs/incident-report.md)
