# VeryBigGIS architecture

This document goes deeper than the README into how a snapshot is built, how a question flows through the system, and what each component is responsible for.

## 1. Snapshot build (offline, Flask CLI)

| Command | Module | What it does |
|---|---|---|
| `flask build-health-context [--states FIPS,...]` | `health_context.Builder` | Pulls and stores, per state:<br>• CDC/ATSDR SVI for counties and tracts<br>• HRSA AHRF workforce and facility counts<br>• CMS hospitals and nursing homes<br>• HRSA health-center sites<br><br>Then computes the derived indicators (per-10,000 rates, straight-line distance to the nearest hospital with emergency services, the access-gap composite) and marks the snapshot `ready`. |
| `flask build-health-series` | `health_series` | Attaches yearly county population series (2010–2025) from AHRF and the population context export. |
| `flask build-topic <name>` | `topics_data.build_topic` | Adds one topic's county indicators and composite index to the latest snapshot. Topics: economy, housing, energy, environment, education, resilience, investment.<br><br>Sources come from GeoAmCan REST reads and per-state context exports. Energy and environment also write point layers (`data/energy_plants.json`, `data/env_sites.json`). |
| `flask geoamcan-export-check` | `geoamcan_export` | Small end-to-end check of the export lifecycle with your key. |

**Composite indexes** (access gap, economic distress, housing pressure, education gap, resilience risk, investment gap, environmental burden, energy transition):
- built from national percentile ranks with documented weights
- every formula is written into `snapshot.sources["formulas"]`, which places it in the package's methodology section

**Correlations:** `relationships.build_section` computes Spearman correlations between the headline county indicators, nationally and within each Census region. It also gives median-split quadrant counts for the national rows. The result is the package's `relationships` table, which lets Savant quote a correlation instead of estimating one.

## 2. Context package

`research_context.get_package(snapshot, scope=None)`:

1. `build_sections(snapshot_id, states)` reads the counties, facilities and tracts, plus the plant and site files, and filters them by state when a scope names states.
2. Each table is serialised as compact CSV. Tracts are grouped under `@<county FIPS>` lines; coordinates are rounded to 0.01 degrees and tract percentages to whole numbers.
3. A heading, the methodology (formulas and dataset releases) and a column legend are prepended. Scoped packages say which places and tables they cover.
4. If the estimated size exceeds `CONTEXT_TOKEN_BUDGET`, whole sections are dropped in a fixed order (tracts, Superfund sites, power plants, nursing homes, health centers). Each omission is recorded in `pkg["notes"]`.
5. The result is cached in a small LRU of four entries per worker, keyed by snapshot, budget and scope.

**Token estimates** use `chars_per_token()`: the ratio of characters sent to prompt tokens measured by SubQ across past requests, clamped to 1.2–4.0 (starting value 1.75). Measured counts replace the estimates once a request finishes.

## 3. Request flow

`POST /api/research` returns Server-Sent Events.

1. **Router (optional).** If `OPENAI_API_KEY` is set and `CHAT_ROUTER=1`, the turn first goes to a small OpenAI request (`openai_client.chat_json`, strict schema `ROUTER_SCHEMA`). That request carries:
   - the indicator legend
   - the selected county's row
   - the counties from the previous answer
   - the conversation

   It returns `chat`, which is answered immediately and logged as status `chat`, or `analyze`, with a standalone rewrite of the question. If the router fails, the question goes to the queue.
2. **Enqueue** (`_enqueue`). The cache key is the question, snapshot, selection and scope.
   - A finished identical analysis is replayed from cache.
   - An identical analysis already in progress is shared.
   - A visitor's own waiting question is replaced in place, keeping their position in the line.
   - Otherwise a new `queued` row is added.
3. **Dispatcher** (a background thread in each worker, enabled by `RESEARCH_DISPATCHER=1`).
   - Claims the oldest queued job with a Postgres advisory lock.
   - Respects `SUBQ_CONCURRENT` (1) and the `SUBQ_COOLDOWN_S` pause after the previous run.
   - Keeps a heartbeat on the running job. A job whose heartbeat stops (for example after a restart) goes back into the line at its original position. After a second interruption it is marked as an error.
   - Visitor questions expire after `SUBQ_QUEUE_EXPIRE_H` hours in line; curated studies (`flask queue-studies`) never do.
4. **Execute** (`_execute`). Builds the messages: the system prompt, then the package text followed by the question tail. It then calls `subq_client.chat_json`:
   - streaming, with a strict JSON schema
   - `reasoning_effort` from `SUBQ_REASONING_EFFORT`
   - retries on 429 and 503 with backoff

   Progress callbacks (connected, reasoning chunks, first token, partial content) are saved to `research_requests.progress`, which `/api/public/status` exposes to every visitor.
5. **Validate** (`_validate`). Applies the checks listed in the README. It attaches the context record: model, measured `prompt_tokens`, estimated tokens, characters, reasoning and completion tokens, latency, the sections with their row counts, the snapshot and the scope. The row is stored as `done`.
6. **Follow** (`_follow_job`). The visitor's stream reports their place in line, then live progress, then the result. A page refresh can re-attach with `GET /api/research/job/<id>`.

## 4. Public endpoints

All are read-only, and none expose IP hashes or private fields (covered by tests).

| Endpoint | Returns |
|---|---|
| `GET /api/public/status` | The running job (question, phase, elapsed time, its own package size and tables), the line, the cooldown, a run-time estimate, the latest results, and the full package's size, sections and sample lines |
| `GET /api/public/results` | Paginated history (title, topics, measured tokens, scope, latency, number of stand-out facts) |
| `GET /api/public/results/<id>` | One full validated result |
| `GET /api/public/facts` | Stand-out facts across analyses, each with its analysis's SubQ statistics |
| `GET /api/geo/health-layers` | County values and yearly series for every map layer in the latest snapshot |
| `GET /api/geo/facilities`, `/api/geo/energy-plants`, `/api/geo/env-sites` | Point layers |

## 5. Frontend

The frontend is plain ES modules served by Flask, with no build step. All libraries are vendored in `static/vendor`.

- `static/js/pages`: the homepage (hero, study library, worked example, context-window section), the workspace (the map), and the library.
- `static/js/components/map`:
  - MapLibre base map, with optional AWS terrain shading
  - deck.gl layers: county fill coloured by quantile rank, finding outlines and pulses, labels, facility and plant points, heat map
  - map controls and key
- `static/js/components/research`:
  - title bar, public stage and queue
  - SubQ analysis window and pop-up
  - stand-out fact views
  - private chat (`AskPanel`)
- `static/js/state`: the store, the router (`#explore`, `#play-<id>`, ...), story and replay logic, and screenshot mode (`?shot=map|ui`, used by `scripts/shots.py`).

In **demo mode** (`FRONTEND_MODE=demo`) the frontend uses the illustrative data model in `static/js/data`, so the interface works without a database snapshot.

## 6. Data model

See `models.py` and `migrations/versions/`. The public repository ships one squashed initial migration. PostGIS must be enabled in the database before running it.
