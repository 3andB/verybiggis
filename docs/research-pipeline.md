# Live research pipeline (Ask verybiggis → GeoAmCan → SubQ Savant)

## Flow
1. **Snapshot** — `flask build-health-context` pulls a national healthcare-access dataset from
   GeoAmCan (~4,400 API calls, ~15 min) into Postgres: `context_snapshots`, `county_health`,
   `health_facilities`, `tract_vulnerability`. A snapshot goes live only when complete
   (`health_context.latest_snapshot()`); partial test builds: `--states 28,01`.
2. **Package** — `research_context.get_package()` serialises the snapshot into one long-context
   document (methodology + legend + CSV sections: counties, hospitals, health-center sites, nursing
   homes, tracts). Cached per worker; identical prefix for every question. If it would exceed
   `CONTEXT_TOKEN_BUDGET`, sections are dropped from the end (tracts first) and that is disclosed.
3. **Ask** — `POST /api/research` (SSE). Cache → per-IP limit → global concurrency cap → a
   background thread calls SubQ (`subq_client.chat_json`, streaming, strict JSON schema) while the
   stream sends `stage` events with live context size, elapsed time and streamed-token progress.
   The thread saves its own result, so a closed tab still fills the cache.
4. **Validate** — `research._validate()` drops unknown FIPS, clamps lists, attaches evidence and the
   **context meter** (`result.context`: SubQ-measured `prompt_tokens`, sections, rows, latency).

## Fast chat + routing (OpenAI)
Every turn first goes to OpenAI (`openai_client.py`, default `gpt-6.1-terra` at `reasoning_effort=high`)
with a small context: indicator legend, the selected county's full row, the previous answer's counties,
and the conversation. It returns `route`:
- `chat` — answered immediately (definitions, how it works, explaining results, facts about the
  selected/previous counties). Streamed as `event: reply`, logged with status `chat`.
- `analyze` — OpenAI rewrites the request as a standalone question (resolving "this county", "those")
  and SubQ runs the full national analysis as below. If the router fails, the turn goes to SubQ.
Chat turns don't count toward the SubQ per-IP limit; when that limit or the concurrency cap is hit,
the user gets a friendly chat reply instead of an error.

## Context meter
`static/js/components/research/ContextMeter.js` shows, for every request, how much SubQ is reading:
an estimate while the request runs (chars ÷ chars-per-token, self-calibrated from SubQ's measured
`usage.prompt_tokens` on past requests) and the exact measured count once the answer returns, as a
share of Savant's 4M-token window with a per-section breakdown.

## Data in the package (per county unless noted)
CDC/ATSDR SVI 2022 (county + every tract), HRSA AHRF (primary-care physicians, NPs, PAs, dentists,
psychiatrists, hospitals, beds, RHCs, nursing facilities, HPSA codes, RUCC), CMS hospitals (type,
ER, beds, stars, location), HRSA health-center sites, CMS nursing homes, Census Gazetteer internal
points. Derived: `providers` (PCPs per 10k), `drive` (straight-line miles to nearest ER hospital),
`shortage` (access-gap index; formula stored in `context_snapshots.sources.formulas`).

## Real map layers
`GET /api/geo/health-layers` and `GET /api/geo/facilities` feed `applyRealData()` in
`static/js/data/model.js`, replacing the illustrative values for: shortage, providers, drive,
share65, poverty, uninsured, density, plus facility points. Counties without a match (e.g. the
map's pre-2022 Connecticut counties vs. SVI's planning regions) render grey as "no data".

## Settings (.env)
| Var | Default | Meaning |
|---|---|---|
| `RESEARCH_MODE` | `live` | `demo` restores the simulated Ask panel |
| `REAL_HEALTH_LAYERS` | `1` | `0` restores illustrative map layers |
| `SUBQ_MODEL` | `subq-savant-1.4` | |
| `SUBQ_REASONING_EFFORT` | `high` | `low` is faster |
| `CONTEXT_TOKEN_BUDGET` | `3000000` | max package size (tokens) |
| `RESEARCH_PER_IP_HOUR` | `5` | uncached questions per visitor per hour |
| `RESEARCH_MAX_CONCURRENT` | `2` | SubQ calls in flight across all workers |
| `OPENAI_MODEL` | `gpt-6.1-terra` | fast chat / router model |
| `OPENAI_REASONING_EFFORT` | `high` | |
| `CHAT_ROUTER` | `1` | `0` sends every turn straight to SubQ |
| `CHAT_PER_IP_HOUR` | `60` | chat turns per visitor per hour |

## Ops
- gunicorn runs `gthread` workers (`--threads 8 --timeout 900`); nginx `location = /api/research`
  has buffering off and 900s timeouts. Backups of both configs are in `/root/`.
- Admin: `/admin/research` lists every question with measured tokens, latency and errors.

## GeoAmCan context exports (`/v1/export/context`)

`geoamcan_export.py` runs the full export lifecycle server-side:
create (with `Idempotency-Key`) → poll (honours `poll_after_seconds`) → read every manifest page
(`next_offset`) → download each listed file, verify sha256, safely unzip into `data/exports/<job_id>/`.
Jobs are stored in `context_exports` (job id, idempotency key, request, manifest, local path, 24h expiry),
so a retry or restart resumes the same job, and an identical request reuses a finished export.
A Postgres advisory lock keeps us to GeoAmCan's one-active-job-per-tenant rule. 429/503 back off.
Error bodies are reduced to code/message/request_id; keys and download headers are never logged.

Access check: `FLASK_APP=app venv/bin/flask geoamcan-export-check` (Bannock County 16005, `acs`, 10k tokens).

**Status (2026-12-12):** entitlement granted. The Bannock check completes: 12 ACS records, release 2024,
4,916 cl100k tokens, context.zip sha256 verified. Direct `GET /files/{id}` still returns 403 for our key, so
downloads fall back to `POST /download-reference` and send its one-use header only to the returned GeoAmCan URL.
Layout: `context/<dataset>.tsv` (evidence_id is a JSON array `[dataset, release_id, resolution, geoid, period,
naics, component]`; metrics and margins_of_error are JSON objects), `<dataset>.meta.json`, `<dataset>.dictionary.json`.
`purge_expired()` deletes local copies of expired jobs.

## SubQ output budget

At ~2.8M input tokens Savant can spend 24k+ tokens reasoning before it writes anything, so
`SUBQ_MAX_TOKENS` defaults to 100000 and `SUBQ_REASONING_EFFORT=low` is set in `.env`.
Savant streams one empty `{"reasoning": null}` chunk per reasoning step; the meter shows these as
"≈ N reasoning tokens". gunicorn and nginx time out at 1500s.

## Public analysis line (SubQ concurrency)

SubQ caps *concurrent input tokens* per account, and one ~2.8M-token national package fills it (a second
request gets HTTP 429 "Concurrent input tokens limit exceeded"). So:

- **Chat is per visitor and instant** (OpenAI router; each browser keeps its own history).
- **Map analyses share one public, Postgres-backed FIFO line** (`research_requests.status = 'queued'`).
  One runs at a time (`SUBQ_CONCURRENT`, default 1); the next starts `SUBQ_COOLDOWN_S` (default 120) seconds
  after the previous one finished. Waiting streams refresh `heartbeat_at` every 3s and get `stage {id:"queue",
  position, cooldown}` events; a closed tab drops out of line after 60s. Max wait `SUBQ_QUEUE_MAX` (1500s).
- **Identical questions share one run**: a request with the same cache key as a queued or running one follows it
  and replays its result.
- `subq_client` also retries 429/503 with backoff (`SUBQ_RETRY_MAX`, 600s) for capacity used elsewhere.
- The map banner shows the question whose answer is on the map.
