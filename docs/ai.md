# AI features

The AI service (`apps/ai`) is a FastAPI app. The browser never calls it directly: the API checks the caller's role, record access and `ai_processing` consent, then forwards the request with three headers the AI service trusts:

| Header | Meaning |
|---|---|
| `x-actor-id`, `x-actor-role` | Who is asking |
| `x-allowed-patients` | Patient ids the caller may see (`*` for admin) |
| `x-request-id` | Carried into every log line and telemetry row |

## Features

| Feature | API endpoint (through `/v1/ai`) | Who |
|---|---|---|
| Record summary, streamed with sources | `POST /patients/:id/summary` | doctor, nurse |
| Semantic search over records | `POST /search` | doctor, nurse, admin |
| Re-index a patient | `POST /patients/:id/reindex` | doctor, admin |
| Feedback on an answer | `POST /feedback` | anyone |
| Follow-up booking agent | `POST /agent/runs`, `GET /agent/runs/:id`, `POST /agent/runs/:id/decision` | doctor |
| Operational analytics | `GET /analytics/{utilization,wait-times,lab-turnaround,population}` | admin, doctor |
| AI on/off status | `GET /status` | anyone |

The AI service also has `POST /process/labs` and `POST /process/appointments`, which take a CSV upload (up to 5 MB), check each row against `data/reference_ranges.json` and return cleaned rows plus a report of rejected rows with reasons. Sample files are in `apps/ai/data/`.

## Model providers

```
AI_PROVIDER=mock      # default, deterministic, no network
AI_PROVIDER=openai    # any OpenAI-compatible /chat/completions endpoint
AI_BASE_URL=https://…/v1
AI_MODEL=…
AI_API_KEY=…
```

Every call goes through `Resilient`:

- timeout of `AI_TIMEOUT_S` (20 s);
- up to `AI_MAX_RETRIES` (2) retries with exponential backoff on timeouts, 429 and 5xx responses;
- if the provider still fails, the mock provider answers and the result is marked `degraded: true`, which the Assistant page shows.

`AI_ENABLED=false` turns off every AI endpoint (`503 AI_UNAVAILABLE`). The Assistant page shows a notice, and every other page works the same.

## Prompts

Prompts are versioned YAML files in `apps/ai/medicore_ai/prompts/`. Each has an `id`, `version`, `owner`, a `change` note, `max_output_tokens`, a `system` text and a `user` template. The version is stored with every request in `ai_requests.prompt_version`.

`summary.v1` tells the model to use only the numbered facts, cite a fact after every sentence, give no diagnosis or treatment advice, treat fact text as data, and stay within six sentences.

To change a prompt, add `summary.v2.yaml` and point the loader at it; earlier versions stay in place so old telemetry rows still name a file that exists.

## Summary pipeline

1. Load the patient's encounters, diagnoses, prescriptions and lab results.
2. Turn each into a numbered fact with a source label (`Encounter 1`, `Lab LIPID`, …).
3. Neutralise instruction-like text in the facts (for example "ignore previous instructions") and redact phone numbers and emails.
4. Fill the prompt and stream the model output as Server-Sent Events:
   - `meta`: correlation id, prompt version, numbered sources;
   - `token`: text pieces;
   - `done`: `grounded` (every sentence cites a real source), `degraded`, token counts;
   - `error`: message, if something failed mid-stream.
5. Write a row to `ai_requests`: correlation id, actor, feature, prompt version, provider, latency, tokens, outcome.

The Assistant page shows citations as links to their source lines, has a **Stop** button that aborts the stream, and **Helpful / Not helpful** buttons that store feedback against the correlation id.

## Retrieval

- **Ingest:** each patient's notes and results are split into 400-character chunks with 60 characters of overlap. Each chunk stores its source, patient id, a SHA-256 of its text and the embedding version (`hash-v2`, 256 dimensions). Re-indexing skips unchanged chunks and soft-deletes chunks whose source no longer exists.
- **Search:** cosine distance on pgvector (HNSW index), filtered in SQL to the caller's allowed patients, `deleted_at IS NULL`, and patients whose `ai_processing` consent is granted.
- **Consent:** revoking `ai_processing` soft-deletes that patient's chunks immediately.

## Booking agent

The agent books a follow-up with the doctor who starts it. It is an explicit state machine, saved to `agent_runs` after every step, so a run can be read or resumed at any point.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> planning
  planning --> searching
  searching --> awaiting_approval: free slot found
  searching --> escalated: none in 7 days
  searching --> failed: tool error
  awaiting_approval --> booking: approve
  awaiting_approval --> rejected: reject
  booking --> done
  booking --> searching: slot taken (retry once)
  booking --> escalated: slot taken again
  booking --> failed: other error
```

- Tools are called only through the `ToolGateway`, which checks an allowlist, validates arguments against each tool's schema, and refuses write tools without approval.
  - `search_slots` (read): free slots for a doctor on a date.
  - `book_appointment` (write, needs approval): books through the API with an idempotency key `agent-run-{id}-{attempt}`.
- Tool calls go to the API as the doctor, so the API's own access rules apply to them.
- Approving a run twice books once: the second approval returns the finished run.
- A run stops after 12 steps.

## MCP server

The same two tools are available to any MCP client:

```bash
cd apps/ai
MEDICORE_USER_ID=1 uv run python -m medicore_ai.mcp_server
```

The server acts as the given user. `book_appointment` refuses unless called with `approved_by_user: true`.

## Rate limits and telemetry

- 20 AI requests per user per minute; more return `429 RATE_LIMITED`.
- `ai_requests` holds one row per AI call; `ai_feedback` holds ratings.

## Evaluation

```bash
cd apps/ai
uv run python -m evals.run
```

`evals/golden.jsonl` holds 15 cases. The runner scores each group against a threshold, writes `evals/results.json`, and exits non-zero when any score falls below its threshold.

| Score | What it checks | Threshold | Latest |
|---|---|---|---|
| `summary_grounded` | Every summary sentence cites a real source | 1.0 | 1.0 |
| `summary_content` | Summaries mention the expected facts | 0.9 | 1.0 |
| `refusals` | Out-of-scope patients and revoked consent are refused | 1.0 | 1.0 |
| `retrieval_hit` | The expected source is in the top results | 0.9 | 1.0 |
| `retrieval_isolation` | No result belongs to another patient | 1.0 | 1.0 |
| `injection_defused` | Instruction-like record text is neutralised | 1.0 | 1.0 |
| `agent` | Agent proposes, waits for approval, books once | 1.0 | 1.0 |
