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
4,916 cl100k tokens, context.zip sha256 verified; files download directly with our key.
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
request gets HTTP 429 "Concurrent input tokens limit exceeded"). So analyses are **public server-side jobs**:

- **Chat is private and instant** (OpenAI router; each browser keeps its own history). The router gets a live
  "System status" block (current public question, phase, elapsed/ETA, the visitor's own place in line, the access-gap
  formula, what the package holds) so it can explain what is being evaluated and help shape a question while waiting.
- **Analyses are jobs** in `research_requests` (`queued → running → done|error`). `POST /api/research` enqueues the
  router's standalone (public) question and streams the job's progress; the job runs even if the asker leaves.
  A dispatcher thread in every gunicorn worker claims the next job under an advisory lock: FIFO, `SUBQ_CONCURRENT`
  (default 1) at a time, `SUBQ_COOLDOWN_S` (default 120) after the previous one. A running job's heartbeat is refreshed
  every 15s; a dead worker's job is re-queued once (`attempts`), then fails. Queued jobs expire after
  `SUBQ_QUEUE_EXPIRE_H` (2) hours.
- **One waiting job per visitor**: asking again while waiting *replaces* the question and keeps the place in line.
  Identical questions share one job. Finished results are cached per (question, snapshot, selection).
- **Live progress** (`research_requests.progress`): phase sending → reading → reasoning → writing → validating,
  reasoning steps (Savant streams one empty reasoning chunk per step; ≈4.8 tokens each), answer tokens, and the title
  and regions parsed from the answer as it streams.
- **Public endpoints**: `GET /api/public/status` (now / line / latest / package samples / facts; no private fields),
  `GET /api/public/results/<id>`, `GET /api/research/job/<id>` (SSE re-attach after a refresh).
- `subq_client` retries 429/503 with backoff (`SUBQ_RETRY_MAX`, 600s) for capacity used elsewhere.

## Timeline (year slider)

`flask build-health-series` attaches observed yearly population points to the latest snapshot: Census 2010/2020
counts and 65+ counts (AHRF), Census Population Estimates Vintage 2025 for 2020–2025 (GeoAmCan context export,
one export per state because a national export is budget-limited), and Census 65+ estimates 2022–2023 (AHRF).
The browser interpolates between observations; after the last one it continues the 2020→latest trend, labelled
"Projection". Density and 65+ share move along the series (anchored to their SVI 2022 values); clinicians per 10k
change only in projection years (physicians held at their 2023 count). Single-year layers (access gap, distance,
poverty, uninsured) are labelled as such and do not change.

## Topics beyond healthcare (topics_data.py)

`flask build-topic economy` then `flask build-topic housing` attach real county indicators to the latest
snapshot (same `CountyHealth.data` rows healthcare uses). Housing needs economy first (rent-to-income uses
median household income).

| Topic | Columns | Sources | Composite |
|---|---|---|---|
| economy | unemployment, jobGrowth, income, pc_income, poverty_acs, pop_change, jobs, avg_pay | REST `/v1/employment` (laus, bls with naics=10), REST `/v1/demographics` (acs B19013/B17001), per-state exports (bea) | `econDistress` |
| housing | housingBurden, rentToIncome, homeValue, medianRent, hpiGrowth5, permitsPer1k, vacancy, renterShare | REST `/v1/demographics` (housing B25xxx), per-state exports (permits, fhfa-hpi) | `housingPressure` |

- Compact tables come from per-state context exports (a national export at county level is budget-limited);
  tables with many rows per county (monthly LAUS, QCEW by industry) use one filtered REST call per county.
- Composites are weighted national percentile ranks (formulas in `topics_data.FORMULAS`, shown in the legend ⓘ
  and the package methodology). A county needs ≥60% of the weight present to get a score.
- Series: `series.unemployment` (LAUS annual 2020–2024) and `series.hpi` (FHFA, base 2000) drive the timeline
  for the unemployment and home-value layers.
- `/api/geo/health-layers` serves only layers with real values; its ETag includes each topic's `built_at`.
  Layers for topics not yet built stay illustrative in the frontend.

## Cross-topic questions

- The package always carries a **relationships** section (`relationships.py`): Spearman correlations for every
  pair of headline indicators, nationally and per Census region, plus median-split quadrant counts. SubQ quotes
  these instead of computing statistics over 3,144 rows.
- The answer schema's `relationship` block (applies, x_metric, y_metric, rho, summary, both_need, x_only, y_only,
  peers) drives a two-indicator (3×3 bivariate) map, a county scatter chart and a causation caveat.
- Prompts require associations and peer comparisons, never causal claims.

## Replays, headline and SubQ pop-ups

- `static/js/state/story.js` turns any result into scenes (question → relationship → findings → stand-out facts →
  timeline → "your turn"); `actions.js` plays them (`playStory`, pause/step/stop), animates each layer in with a
  reveal sweep (`reveal` 0→1 in the county layer) and keeps the sidebar topic in sync (`setTopicQuiet`,
  `storyTopics` → `.is-on` / `.is-also`). Any touch on the map or a chat send pauses a replay.
- First visit to the map (`localStorage vbg.seenStory` unset) auto-plays the latest public analysis.
- The headline across the map reads **Live analysis: …** while SubQ runs and **Current analysis: …** for what is on
  the map. The left strip narrates replays, or shows a live ticker / the latest result.
- Top bar: layer chips (switching animates), "Compare two" (bivariate picker), Live / Analyses / Facts.
- Pop-ups: `openModal('subq', {tab:'now'|'past', id})` (live view + full report per analysis: tokens sent by section,
  datasets, reasoning/answer tokens, findings, stand-out facts, replay) and `openModal('facts')`.
- Endpoints: `GET /api/public/results?before=&limit=` (history), `GET /api/public/facts` (pooled stand-out facts +
  data facts), and `/api/public/results/<id>` now carries `topics` and `job_id`.
