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
