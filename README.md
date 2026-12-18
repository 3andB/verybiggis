# VeryBigGIS

## See America Differently.

**What if AI could read the public record of an entire country before answering a single question?**

VeryBigGIS is a geographic intelligence application. A question about American communities goes to SubQ Savant together with one complete, source-cited evidence package: every U.S. county, every census tract, and every hospital, health center, nursing home, power plant and Superfund site. Savant reads all of it in a single context, and its answer comes back as an interactive map that you can replay, inspect and question.

**New: State Intelligence Studies.** A National | State switch opens any state, with eight cross-dataset studies per state built from 39 GeoAmCan datasets. Each study sends that state's evidence for one topic, down to tracts, clinics and ZIP codes, to Savant in a single request. The largest state request SubQ measured was **4,063,541 tokens** (California healthcare), and the state studies were run side by side through a token-aware scheduler to test SubQ's rate limits as well as its context window.

- Live application: **https://verybiggis.com/**
- Live map and analyses: **https://verybiggis.com/#explore**
- Study library (National and State tabs): **https://verybiggis.com/#studies**
- State View, e.g. Idaho: **https://verybiggis.com/#explore-state-id**
- Library with a live map of every state's study progress: **https://verybiggis.com/#library-state**
- The story of the state run (timings, concurrency, screenshots): **https://verybiggis.com/subq-runner**
- How it works: **https://verybiggis.com/#how**

![A SubQ Savant finding replayed on the live map](docs/images/live-map-finding.webp)

Built by 3andB, Inc. for the Subquadratic Contextmaxxing Competition. Data is supplied by the GeoAmCan API (api.geoamcan.com), and long-context analysis by SubQ Savant (`subq-savant-1.4`).

---

## Contents

1. [What VeryBigGIS does](#what-verybiggis-does)
2. [Why we built it](#why-we-built-it)
3. [Live demonstration](#live-demonstration)
4. [State Intelligence Studies](#state-intelligence-studies)
5. [How we use SubQ Savant](#how-we-use-subq-savant)
6. [Why long context matters](#why-long-context-matters)
7. [Geographic data architecture](#geographic-data-architecture)
8. [How GeoAmCan supplies the evidence](#how-geoamcan-supplies-the-evidence)
9. [How geographic context is assembled](#how-geographic-context-is-assembled)
10. [How a question becomes an interactive map](#how-a-question-becomes-an-interactive-map)
11. [Example research questions](#example-research-questions)
12. [Best discoveries (checked against the source records)](#best-discoveries-checked-against-the-source-records)
13. [Real findings and case studies](#real-findings-and-case-studies)
14. [Data sources and provenance](#data-sources-and-provenance)
15. [Architecture](#architecture)
16. [Installation](#installation)
17. [Configuration](#configuration)
18. [Testing](#testing)
19. [Limitations](#limitations)
20. [Privacy and security](#privacy-and-security)
21. [Third-party acknowledgments](#third-party-acknowledgments)
22. [License](#license)

---

## What VeryBigGIS does

- **Answers national questions about communities.** You ask in plain language, for example "If small hospitals closed in shortage counties, who loses their only emergency department?" or "Where do health-care gaps, job loss and disaster risk stack up?". The application covers eight topics: healthcare, economy, housing, energy, environment, education, community resilience and public investment.
- **Sends the whole evidence base to Savant.** Each analysis receives the complete package in one prompt. There is no retrieval step, and no pre-selection of which counties or rows the model gets to see.
- **Turns each answer into a map.** Findings, flagged counties, stand-out facts and cross-topic relationships are validated against the package and drawn as county-level layers, with captions, highlights and a guided replay.
- **Keeps a public library.** Every analysis is saved and replayable. The map loops through past studies like a show until a visitor takes over.
- **Shows its work.** Each result records the tables Savant read, the token count SubQ measured, reasoning and answer tokens, run time, the datasets cited and the stated limitations.

## Why we built it

Questions about where to invest in health care, housing or resilience are geographic and cut across several topics. The evidence is public, but it is scattered across dozens of federal releases at different scales: counties, tracts, facilities and plants.

Conventional AI systems answer these questions by retrieving a handful of passages. A retriever chooses which places to look at before the model has reasoned about anything, so the outlier county, the hidden tract or the facility that is a single point of failure is easy to miss.

Long context changes this. With a four-million-token window, the whole national evidence package fits in one prompt, and the model can compare every county with every other before it answers. VeryBigGIS is our test of whether that produces better, more checkable geographic analysis, presented so that non-specialists can explore it.

## Live demonstration

![VeryBigGIS homepage](docs/images/homepage.webp)

- **https://verybiggis.com/**: the homepage. A live indicator shows whether Savant is reading right now, alongside a facts ribbon, the study library, a worked analysis and an explanation of the context window.
- **https://verybiggis.com/#explore**: the map. It opens by replaying the latest analysis finding by finding, with a countdown to the next finding and the next analysis. Visitors can step through analyses, switch topic layers, open the SubQ analysis panel, compare two counties, or ask their own question in a private chat.
- **https://verybiggis.com/#studies**: every completed study, with screenshots. Clicking one opens the map and starts the replay from that study.

Visitor questions join a public line. Savant runs one analysis at a time, with a two-minute pause between runs. Each visitor's chat is private, but the analysis itself, and the question being analysed, are shown to everyone.

## State Intelligence Studies

![State View for Idaho: the replay, the GeoAmCan evidence card, stand-out facts and the SubQ Savant window](docs/images/state-view.webp)

State studies go deeper than a filtered national map. Each state gets eight studies, each combining several complementary datasets:

| Study | Example datasets combined |
|---|---|
| Healthcare Access | HRSA AHRF workforce, HPSA and MUA/P designations, CMS care facilities, SAMHSA treatment facilities, HRSA health centers, CDC PLACES, ACS insurance |
| Housing and Affordability | HUD Small Area FMRs, LIHTC properties, FHFA house prices, building permits, ACS housing tables |
| Economic Opportunity | BEA income, BLS LAUS, SBA loans, IRS migration, Census Business Formation Statistics, County Business Patterns |
| Environmental Resilience | USFS wildfire risk, FEMA declarations and risk, NOAA storm events, EPA Superfund and brownfields, CDC SVI |
| Education and Workforce | NCES schools, Census SAIPE, BLS OEWS wages, LEHD LODES jobs |
| Transportation and Energy | AFDC EV chargers, BTS NTAD layers, EIA utilities, FHWA traffic counts |
| Food Security | USDA SRAM, USDA Census of Agriculture, CDC SVI |
| Community Investment | NMTC eligibility, Opportunity Zones, Treasury CDFIs, Grants.gov opportunities |

**How a state study runs**

1. **GeoAmCan ingestion** (`state_evidence.py`, `state_dedicated.py`, `geoamcan_export.py`). Datasets are pulled per state through `POST /v1/export` (resumable NDJSON with checkpoints saved after durable writes, accepted only after the final `complete` event), state-scoped context exports, and each dataset's native endpoint where bulk export is not offered. Grants.gov is pulled nationally once per release. Native identifiers, release dates, units, geographic vintages and missing-value markers are kept; missing values are never treated as zero. Records from neighbouring states are filtered out, and personal fields (for example SBA borrower names and addresses, EPA staff contacts, private airstrip owners' phone numbers) are dropped on arrival. So far: **30,929,296 records** (31.9 GB) across 57 states and territories.
2. **One package per study** (`state_context.py`). Every row of every dataset in the study, as text tables with a provenance header naming each source and release. If a package would not fit one request, its scope is narrowed in documented steps (coarser geography, latest period only, then dropping complementary datasets) and the study records exactly what was narrowed. Records are never silently truncated.
3. **One request to SubQ Savant** (`state_runner.py`, `research.py`). The package goes to `subq-savant-1.4` in a single long-context request: no retrieval, sampling or intermediate summaries. Savant returns structured discoveries, each labelled *documented*, *correlation* or *hypothesis*, with the counties and tracts involved, supporting evidence, stand-out facts and chart data.
4. **Validation before publishing.** Geographic identifiers are checked against the state's real counties and tracts; cited values are matched against the stored records; places outside the state, unverifiable discoveries and failing chart rows are removed, and the counts are published with the study.
5. **Saved and replayed.** Completed studies load instantly from saved results; each map layer has its own colour scale so layers are never confused. The map replays each study finding by finding, a narrator introduces it with one discovery SubQ made, and the state chat answers from that state's evidence.

![The SubQ window for one Idaho study: measured tokens, the package, scheduling, validation](docs/images/state-subq-popup.webp)

**Measured results (production database, 2026-12-18, at publication)**

| Statistic | Value |
|---|---|
| Completed state studies | 139, across 31 states (183 more queued and still running after publication) |
| Input tokens read by Savant for state studies | 239,756,821 |
| Largest single state request | 4,063,541 tokens (California healthcare, 32,017 records, 8 datasets) |
| Median state request | 1,725,568 tokens |
| State studies over 1M / 2M / 3M tokens | 94 / 56 / 17 |
| Studies that sent their complete package | 65 (the rest were narrowed and say so) |
| Evidence records analysed in state studies | 3,509,842 |
| Median run time, request to validated answer | about 6 minutes |
| National studies | 62, reading 203,934,450 tokens (largest 3,820,868) |
| Combined | 201 studies, about 443.7 million input tokens read by SubQ Savant |
| Recorded narrations | 362 voice-overs (one per completed study), each 18–28 seconds, ending on a discovery SubQ made |

These figures update as the run continues; the live numbers are on https://verybiggis.com/subq-runner.

### Rate limits: how the run was scheduled

All state studies go through a token-aware scheduler (`subq_limits.py`). A study is admitted only if it fits every limit at once: requests per minute, input, output and combined tokens per minute, concurrent requests, concurrent input tokens and the 4M context window. Visitor questions are served before background studies. Each limit is a setting, so it can match the organisation's real allocation.

- **Retry-After is always honoured.** Every 429 is logged with its Retry-After and the request waits. Nothing is retried faster or routed around a limit. When a 429 states an exact limit, the runner adopts it for 15 minutes.
- **Watchdog.** A study whose stream goes silent for 4 minutes, or runs past 20 minutes, is cancelled and re-queued (up to 3 attempts) without disturbing the others.
- **Concurrency.** Up to **5 state studies** were in progress at once (some waiting on Retry-After), with **8.2M input tokens** scheduled together.
- **What we learned about SubQ's limits.**
  - On the Start tier, SubQ counted each request's output allowance (`max_tokens`) toward its 5M concurrent-input limit, so the scheduler now counts it too and caps the allowance at 100k (the largest answer used 84k).
  - After moving to the Build tier on deadline day, the API enforced a **1,000,000-token concurrent-input limit** where the published Build limit is 10M. The final studies were therefore narrowed to fit under 1M; each one discloses this.
  - 603 rate-limit responses were received during the run; all were honoured.

## How we use SubQ Savant

### What Savant receives

Each analysis is a single chat-completion request to `subq-savant-1.4` with streaming and a strict JSON schema.

1. **System prompt** (`SYSTEM_PROMPT` in `research.py`). It sets the analyst role and the rules:
   - use only the package and never invent numbers
   - cite exact 5-digit county FIPS codes
   - describe associations, not causes
   - pick the map layer that best shows the answer
   - return exactly five stand-out facts
   - state uncertainty honestly
2. **User message.** The full context package (see [below](#how-geographic-context-is-assembled)), followed by a short tail: the question, an optional map selection, and for scoped studies one line saying which places and tables the package covers.

The largest request to date carried **6,800,308 characters**, which SubQ measured at **3,820,852 prompt tokens**.

### What Savant analyses

Savant has everything in front of it at once:
- 3,144 county rows, with about 90 indicators each across the eight topics
- 950 precomputed cross-topic Spearman correlations, nationally and by Census region
- 5,370 hospitals, 17,813 health-center sites, 14,676 nursing homes, 15,249 power plants and 1,870 Superfund sites
- 84,120 census-tract vulnerability profiles

It decides which of these matter for the question. It then compares places, finds regional patterns and outliers, and drills into tracts or facilities where they sharpen a finding.

### What Savant returns

A JSON object matching `SCHEMA` in `research.py`:
- `title`, `summary` and `answerable`
- 2–5 `findings`, each with supporting counties
- `flagged` counties
- the `metric`, i.e. the map layer that best shows the answer
- headline `stats` and a comparison `chart`
- `needs` and `further` questions
- `datasets_used` and `limitations`
- a `relationship` block for cross-topic questions
- exactly five `standouts` (title, one-sentence fact, why it matters, the counties involved and a layer)

### What the application does with it (conventional code, not AI)

**Validation:** `research._validate()` checks the response before anything is shown:
- normalises every FIPS code and drops any not present in the package
- de-duplicates and caps the lists
- replaces an unknown map layer with a sensible default
- keeps only stand-out facts that name real counties
- maps cited dataset keys to the catalogue
- attaches a context record: SubQ-measured `prompt_tokens`, reasoning and completion tokens, latency, and the tables and row counts sent

**Visualisation:** the frontend (Preact, MapLibre GL, deck.gl) draws the chosen layer, highlights each finding's counties, labels them, frames the camera on them, and builds the replay scenes.

**Other AI involved:** an optional, separate OpenAI model (`openai_client.py`) acts as a chat router. It answers quick conversational turns, such as definitions or "what does this index mean?", using a small context. It rewrites follow-ups into standalone questions for the queue. It never produces the analyses, which come only from SubQ Savant. With no OpenAI key, every question goes straight to the queue.

**Computed before Savant sees the data:** composite indexes, straight-line distances to emergency departments and the correlation table are calculated by deterministic Python code when the snapshot is built. Savant receives them as data.

## Why long context matters

Most of what VeryBigGIS finds depends on comparisons that a retriever cannot set up in advance.

- **Outliers need the whole distribution.** Saying that a county with 43% poverty has unusually low economic distress means knowing how every other high-poverty county fares. In study #286, Savant found Sioux County, ND (43.3% poverty, distress index 65.9) and contrasted Woodruff County, AR with its neighbour Phillips County.
- **Hidden pockets need tracts and counties together.** Study #363 paired the 84,120-row tract table with the county table. It found tracts such as Santa Clara County tract 504418 (55% below 150% of poverty, 30% without a vehicle) inside counties whose averages look comfortable (11% and 5.8%). A query filtered on county averages would never retrieve those tracts.
- **Single points of failure need facilities joined to need.** Study #285 asked which counties would lose their only emergency department if small hospitals in shortage counties closed. Answering it means checking every hospital against every county's shortage designation, age profile, vehicle access and disaster risk at the same time.
- **Cross-topic patterns need every topic at once.** Study #361 asked which traits travel together across all eight topics, and which counties break the pattern.

We cannot prove that retrieval would miss each of these. What we can say is that every one of these findings depended on a comparison across the full table, and that the package gave Savant that table whole.

### Context sizes: measured and estimated

Two kinds of number appear in this project, and we keep them separate.

- **Measured** values are the `prompt_tokens` that SubQ reports in its usage data for a request. Every token figure in this README attributed to a specific analysis is measured.
- **Estimated** values are character counts divided by a chars-per-token ratio. The ratio is calibrated from SubQ's past measurements, starting at 1.75. Estimates are used before a request runs: in the live meter, and for budget trimming.

The table below is from the production database on 2026-12-13.

| Statistic (completed analyses with measured usage) | Value |
|---|---|
| Analyses | 55 |
| Total prompt tokens read by Savant | 181,639,003 |
| Largest single prompt | 3,820,852 tokens (study #285) |
| Median prompt | 3,820,817 tokens |
| Analyses above 3 million tokens | 42 |
| Smallest prompt (scoped to one state) | 54,058 tokens (study #359, West Virginia) |
| Median run time, request to validated answer | about 8.5 minutes |

The full national package and its sections. Token counts here are estimates:

| Section | Rows | Estimated tokens |
|---|---|---|
| Counties (all indicators) | 3,144 | 643,032 |
| Cross-topic relationships | 950 | 20,865 |
| Hospitals | 5,370 | 235,257 |
| Health-center sites | 17,813 | 508,769 |
| Nursing homes | 14,676 | 495,645 |
| Power plants | 15,249 | 542,970 |
| Superfund sites | 1,870 | 76,643 |
| Census tracts | 84,120 | 1,288,952 |
| **Total** | **143,192** | **about 3.82 million** (6,800,308 characters) |

Studies can also run on a **scoped package**: selected states and/or selected tables. These are the measured sizes of the scoped studies run so far:

| Study | Package | Measured prompt tokens |
|---|---|---|
| #359 West Virginia's stacked burdens | West Virginia, all tables | 54,058 |
| #360 Deep South sole-ER hospitals | MS, AL, LA, AR, all tables | 255,458 |
| #361 What travels together | National, county tables only | 886,541 |
| #362 Health centers vs. closing hospitals | National, counties + hospitals + health centers | 1,422,094 |
| #363 Hidden tract pockets | National, counties + every census tract | 2,402,856 |

## Geographic data architecture

All data lives in PostgreSQL with PostGIS (`models.py`):

- `context_snapshots`: one row per complete national build from GeoAmCan, with dataset releases, formulas and counts. A snapshot is used only once it is complete.
- `county_health`: one row per county per snapshot. A JSON `data` column holds every indicator across the eight topics, plus yearly population series.
- `health_facilities`: hospitals, health-center sites and nursing homes, with coordinates and county FIPS.
- `tract_vulnerability`: CDC/ATSDR SVI for every census tract.
- `research_requests`: the public analysis queue and history. It holds the question, job, status, heartbeat, live progress, the validated result, and measured token usage.
- `context_exports`: GeoAmCan bulk context-export jobs (job ID, idempotency key, manifest and verified local files).

Power-plant and Superfund/brownfield point layers are built into JSON files under `data/`. County boundaries come from the us-atlas TopoJSON shipped in `static/data/`.

## How GeoAmCan supplies the evidence

GeoAmCan is a geographic data API that serves federal and public datasets at consistent geographies, each with release and vintage metadata. VeryBigGIS uses it in two ways:

- **REST reads** (`geoamcan_client.py`): paged, rate-limit-aware calls for each dataset, such as `/v1/health/social-vulnerability`, `/v1/health/ahrf`, `/v1/health/care-facilities`, `/v1/health/centers`, `/v1/employment`, `/v1/demographics`, `/v1/energy/infrastructure`, `/v1/environment/superfund` and `/v1/funding/usaspending/search`.
- **Context exports** (`geoamcan_export.py`): the bulk export workflow. It creates a job with an idempotency key, polls it, reads every manifest page, downloads the files and verifies SHA-256 checksums, and extracts the archives safely. Used for state-by-state topic data such as ACS, NCES schools, BEA income, building permits, the FHFA house-price index and the FEMA National Risk Index.

The snapshot builders call these clients, compute derived indicators and composite indexes, and store one complete national snapshot:
- `health_context.py`: healthcare
- `health_series.py`: population series
- `topics_data.py`: the other seven topics
- `relationships.py`: the correlation table

The GeoAmCan API key is used only on the server. It never reaches the browser, logs or prompts. This repository contains only the client side of GeoAmCan; its backend is not part of VeryBigGIS.

## How geographic context is assembled

`research_context.get_package(snapshot, scope=None)` turns a snapshot into one deterministic text document. The identical prefix is reused across questions. In order, it contains:

1. **Heading and methodology:** the snapshot ID and build date, the formula for every derived indicator, and the release of every dataset.
2. **Column legend:** what each CSV column means and its units.
3. **CSV sections:** counties, relationships, hospitals, health-center sites, nursing homes, power plants, Superfund sites and census tracts. Tracts are grouped under `@<county FIPS>` lines to save tokens. Numbers are rounded to meaningful precision, for example coordinates to about 1 km and tract percentages to whole numbers.

**Optional scope.** A scope such as `{"label": "West Virginia, all tables", "states": ["WV"]}` filters every table to those states and/or keeps only the named tables. The relationships section is then recomputed for the filtered counties.

**Budget.** If a package would exceed `CONTEXT_TOKEN_BUDGET`, whole sections are dropped from the end, tracts first, and the omission is written into the package and the result.

See [docs/package-excerpt.txt](docs/package-excerpt.txt) for the exact format: our methodology and legend text, plus the first three rows of each table.

## How a question becomes an interactive map

```mermaid
sequenceDiagram
    participant U as Visitor
    participant W as Browser (Preact + MapLibre + deck.gl)
    participant F as Flask API
    participant R as Chat router (optional OpenAI)
    participant Q as Postgres queue
    participant S as SubQ Savant
    U->>W: Ask a question in the private chat
    W->>F: POST /api/research (Server-Sent Events)
    F->>R: Small context: legend, selected county, conversation
    R-->>F: route = chat (answer now) or analyze (standalone question)
    F->>Q: Enqueue analysis (deduplicated by question, snapshot and scope)
    Note over Q: One analysis at a time, 120 s cooldown, heartbeat recovery
    Q->>F: Dispatcher claims the next job
    F->>S: System prompt + full context package + question (streaming, strict JSON schema)
    S-->>F: Reasoning and answer stream, then usage (measured prompt tokens)
    F->>F: Validate FIPS, layers, stand-outs; attach context record
    F-->>W: Live progress, then the validated result
    W->>U: Map layer, highlighted counties, findings, stand-out facts, replay
```

While a job runs, every visitor sees its progress:
- elapsed time
- the reasoning steps streamed so far
- the answer's title and regions as they arrive
- real lines from the package Savant is reading
- the questions waiting in line

When it finishes, the result loads onto every visitor's map and joins the library.

## Example research questions

The curated studies are in `studies/*.json` and can be queued with `flask queue-studies <file>`. Examples:

- If every hospital with fewer than 25 beds in a county that already has a primary-care shortage closed, which counties would lose their only emergency department? How many residents over 65, without a vehicle, or in high disaster-risk areas would be stranded?
- Find positive-deviant counties: places whose poverty, education and rurality predict economic distress, but that are doing far better than their look-alikes. What do they share in healthcare, internet access, energy and federal investment?
- Where are the hidden pockets: census tracts with severe poverty, no vehicle and high vulnerability inside counties whose averages look fine on housing and health?
- Inside West Virginia, tract by tract: where do health-care gaps, coal-era job loss and flood or disaster risk stack up in the same places?
- Rank the 20 counties where an extra federal dollar would do the most good, weighing healthcare access gaps, economic distress, education gaps, disaster risk and current federal funding per resident.

A reproducible walkthrough is in [examples/example-question.md](examples/example-question.md). A complete real result, with all findings, stand-out facts and its context record, is in [examples/sample-result.json](examples/sample-result.json).

## Best discoveries (checked against the source records)

Live page: https://verybiggis.com/#discoveries

SubQ Savant's raw output is checked automatically before it is shown: unknown places are removed and every cited value is matched against the package. For the eight findings below we went further and checked **every number by hand** against the exact package text SubQ read and, where the package draws on one, the raw GeoAmCan record. Each claim names its dataset, record, field and release on the page, and the evidence file is in this repository at [`static/data/discoveries.json`](static/data/discoveries.json). A script re-reads every value from the records; all 23 checks pass.

1. **A county with no primary-care physicians still has a working clinic** (Florida, healthcare, documented). Liberty County, Florida (7,704 residents) has 0 primary-care physicians and no general hospital, yet HRSA lists PanCare-Liberty in Bristol as an active, permanent FQHC site. Calhoun-Liberty Hospital, which carries its name, is in neighbouring Blountstown, Calhoun County. [Replay](https://verybiggis.com/#explore-state-fl-healthcare)
2. **Maryland's second-largest county has a seventh of Baltimore's hospital beds** (Maryland, healthcare, documented). Prince George's County (957,189 residents, SVI 0.82) has 5 hospitals and 693 beds, about 0.7 beds per 1,000 residents. Baltimore city (584,548 residents) has 14 hospitals and 5,160 beds, about 8.8 per 1,000. Primary care follows the same pattern: 4.8 versus 12.7 physicians per 10,000. [Replay](https://verybiggis.com/#explore-state-md-healthcare)
3. **Louisiana's highest disaster loss per resident is in a parish rated low on vulnerability** (Louisiana, resilience, documented). FEMA models $10,565,200 in expected annual natural-hazard losses for Cameron Parish, Louisiana: about $1,940 for each of its 5,447 residents, the highest per resident of any parish. Yet the parish's social vulnerability score is only 0.30, and its population fell 16.1% from 2020 to 2025. [Replay](https://verybiggis.com/#explore-state-la-resilience)
4. **Fourteen village clinics and no doctor or hospital bed** (Alaska, healthcare, documented). Kusilvak Census Area, Alaska, records 0 primary-care physicians and 0 hospital beds, but HRSA lists 14 active health-center sites across 11 villages, from Hooper Bay to Russian Mission. Its 2024 unemployment rate was 16.2%. The regional hospital in CMS's list is in Bethel, outside the census area. [Replay](https://verybiggis.com/#explore-state-ak-healthcare)
5. **Colorado's fastest growth is where primary care is thinnest** (Colorado, healthcare, correlation). Weld County grew 14.2% from 2020 to 2025 and has 200 primary-care physicians for 369,745 residents, 5.4 per 10,000 against Colorado's 8.2. Two other fast-growing counties are thinner still: Elbert (16.5% growth, 4 physicians for 29,382 residents) and Custer (18.3% growth, 1 physician for 5,553). [Replay](https://verybiggis.com/#explore-state-co-healthcare)
6. **High vulnerability, extreme wildfire risk and a federal cleanup site in one county** (Idaho, resilience, documented). SubQ named Elmore County the clearest compound case in Idaho. It has a social vulnerability score of 0.82, wildfire risk to homes at the 99.2nd national percentile, and Mountain Home Air Force Base, which is on EPA's Final National Priorities List. [Replay](https://verybiggis.com/#explore-state-id-resilience)
7. **A five-star nursing home where 98% of homes face wildfire** (Kentucky, resilience, documented). 98.01% of homes in Leslie County, Kentucky, are directly exposed to wildfire. The county is also home to Hyden Health and Rehabilitation Center, a 94-bed nursing home with CMS's top 5-star rating. [Replay](https://verybiggis.com/#explore-state-ky-resilience)
8. **Kansas's most vulnerable county has built a real safety net** (Kansas, healthcare, documented). Wyandotte County has the highest social vulnerability score in Kansas (0.94) and 17.5% uninsured, but also 14 active health-center sites run by 3 organisations and 21.2 nurse practitioners per 10,000 residents, against 14.3 statewide. [Replay](https://verybiggis.com/#explore-state-ks-healthcare)

**What we rejected.** Checking also caught claims in SubQ's raw output that did not match the records, so we did not publish them:

- Camas County, ID: a tract reports 32.2% food insecurity: The CDC PLACES record for tract 16025970100 gives 11.2% food insecurity; 32.1 is that tract's arthritis rate.
- Owsley County, KY: 175 workplace jobs against 1,696 resident jobs: The LODES 2024 tract rows in the package give 668 workplace jobs and 970 resident jobs across its two tracts. The 39.8% child-poverty figure was correct.
- La Paz County, AZ: only 7 permitted homes alongside a 10.49% price rise: The 10.49% FHFA rise is right, but the 7 units are one preliminary month of permits (2026-08), not a year.
- Lowndes, Perry, Wilcox and Macon counties, AL have no hospital: AHRF records no general hospital, but the package places an emergency department 0.6 miles from Wilcox County's centre, so 'no hospital' overstates it.
- National study #363: Santa Clara tract 504418 has 55% below 150% of poverty, 30% without a vehicle, SVI 0.94: CDC SVI 2022 and the national package both give 14.2%, 5.7% and 0.73 for that tract.

Kinds: *documented* means each fact is in a cited record; *correlation* means the facts are documented but the link between them is an association across places, not shown to be causal.

## Real findings and case studies

All excerpts below are from SubQ Savant's validated output. Token counts are measured. Each study can be replayed at https://verybiggis.com/#studies.

**#285 If small hospitals closed in shortage counties: who loses their only ED?** National package, 3,820,852 tokens.
- North Slope Borough, AK has 36.5% of households without a vehicle and a 10-bed hospital that is its only emergency facility.
- Randolph County, AL is a whole-county primary-care shortage area whose only emergency department is a 15-bed critical access hospital; 20.9% of its 22,179 residents are 65 or older.

**#286 Positive-deviant counties: low distress despite high poverty.** National package, 3,820,846 tokens.
- Sioux County, ND has 43.3% of residents below the poverty line but an economic distress index of 65.9, with 2.9% unemployment.
- Woodruff County, AR has 24.1% poverty, 3.6% unemployment and a distress index of 57.5, while neighbouring Phillips County, AR has 29.4% poverty and a distress index of 93.9.

**#363 Hidden tract pockets inside well-averaged counties.** Counties plus every census tract, 2,402,856 tokens.
- Santa Clara County tract 504418 has 55% of residents below 150% of poverty, 30% without a vehicle and an SVI of 0.94, against county averages of 11%, 5.8% and 0.36.
- Fairfax County tract 431100 has 50% below 150% of poverty, 44% without a vehicle and an SVI of 0.88, against county averages of 9.9%, 4.6% and 0.24.

**#359 West Virginia's stacked burdens and hidden tract pockets.** West Virginia only, 54,058 tokens.
- McDowell County combines an access-gap index of 63.8, an economic-distress index of 98.4 and a disaster-risk index of 86.4.
- Kanawha County tract 000900 has an SVI of 0.98, with 71% below 150% of poverty and 64% of households without a vehicle, while the county as a whole is at 0.53.

These are associations in public data, not causal claims. They come with the limitations Savant stated in each result.

![County labels on a highlighted finding](docs/images/finding-labels.webp)

## Data sources and provenance

All indicators come from public U.S. sources, delivered through the GeoAmCan API. The package's methodology section names the release of every dataset, and each result lists the datasets Savant cited.

The package's citation catalogue (`DATASETS` in `research_context.py`) lists 22 datasets:

| Source | Datasets |
|---|---|
| CDC / ATSDR | Social Vulnerability Index 2022 (county and tract) |
| HRSA | Area Health Resources Files; HPSA codes; health-center service delivery sites |
| CMS | Hospital General Information and Provider of Services; nursing-home provider information |
| U.S. Census Bureau | County internal points (Gazetteer); ACS 5-year; Building Permits Survey; Population Estimates |
| BLS | Local Area Unemployment Statistics; Quarterly Census of Employment and Wages |
| BEA | Personal income by county |
| FHFA | House Price Index (county) |
| U.S. EIA | EIA-860M generator inventory |
| LBNL | Interconnection queue requests |
| USGS | U.S. Wind Turbine Database; large-scale solar footprints |
| U.S. EPA | AirData and Toxics Release Inventory; Superfund NPL and SAA sites; Brownfields (ACRES) |
| VeryBigGIS | Derived indicators (per-10,000 rates, emergency-department distance, composite indexes) |

The education, resilience and investment indicators use further public sources through GeoAmCan:
- education: ACS educational attainment and child poverty, and NCES schools
- resilience: the FEMA National Risk Index and NOAA Storm Events
- investment: USAspending federal awards, CDFI Fund New Markets Tax Credit investments, and Opportunity Zones

**Derived indicators** are documented with their formulas in the package itself. For example, the healthcare access-gap index is made of national percentile ranks: 30% primary-care physician supply, 25% distance to an emergency hospital, 15% uninsured share, 15% SVI and 15% HRSA shortage designation.

Distances are straight-line miles from the county's Census internal point to the nearest hospital reporting emergency services. They are not drive times.

This repository does not redistribute these datasets. You build your own snapshot with your own GeoAmCan key. `docs/package-excerpt.txt` shows only a few rows to illustrate the format.

## Architecture

```mermaid
flowchart LR
    subgraph Sources["Public sources"]
        FED["CDC, HRSA, CMS, Census, BLS, BEA, FHFA,<br/>EIA, USGS, LBNL, EPA, FEMA, NOAA, NCES,<br/>USAspending, CDFI Fund"]
    end
    subgraph GAC["GeoAmCan API"]
        REST["REST datasets"]
        EXP["Context exports<br/>(manifest + SHA-256)"]
    end
    subgraph Build["Snapshot build (Flask CLI)"]
        HC["health_context.py<br/>health_series.py"]
        TD["topics_data.py"]
        REL["relationships.py<br/>(Spearman, by region)"]
    end
    DB[("PostgreSQL + PostGIS<br/>snapshots, counties,<br/>facilities, tracts, queue")]
    PKG["research_context.py<br/>context package<br/>(up to ~3.82M tokens)"]
    Q["research.py<br/>public FIFO queue,<br/>dispatcher, validation"]
    SAV["SubQ Savant<br/>subq-savant-1.4"]
    OAI["OpenAI chat router<br/>(optional)"]
    UI["Browser<br/>Preact + MapLibre GL + deck.gl"]

    FED --> GAC
    REST --> HC & TD
    EXP --> TD & HC
    HC & TD --> DB
    DB --> REL --> DB
    DB --> PKG --> Q
    Q <--> SAV
    UI <-->|"/api (SSE + JSON)"| Q
    Q <--> OAI
    DB -->|"/api/geo layers"| UI
```

**Repository layout**

| Path | Purpose |
|---|---|
| `app.py` | Flask app, homepage, health check, CLI commands (snapshot builds, `queue-studies`, `package-size`, `geoamcan-export-check`) |
| `research.py` | Research API, Server-Sent Events, public queue and dispatcher, SubQ prompt and schema, validation, public history endpoints, map layer API |
| `research_context.py` | Context package construction, scoping, budget trimming, token estimation |
| `subq_client.py` | SubQ Savant client: streaming chat completions, strict JSON schema, 429/503 retry, progress callbacks |
| `openai_client.py` | Optional chat-router client |
| `geoamcan_client.py`, `geoamcan_export.py` | GeoAmCan REST client and context-export lifecycle |
| `health_context.py`, `health_series.py`, `topics_data.py`, `relationships.py` | Snapshot builders and derived indicators |
| `models.py`, `migrations/` | Database schema |
| `templates/`, `static/` | Server templates and the no-build frontend (vendored libraries, fonts, county boundaries) |
| `studies/` | Curated study questions, including scoped ones |
| `tests/` | Automated tests |
| `scripts/shots.py` | Optional headless-Chrome tool that captures study thumbnails |
| `docs/` | Architecture notes, package excerpt, screenshots |

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Installation

**Requirements:**
- Python 3.12
- PostgreSQL 14 or newer with the PostGIS extension
- About 500 MB of free disk space for a full snapshot and its downloads

No Node.js or build step is needed: the frontend is served as plain ES modules with vendored libraries.

```bash
git clone https://github.com/3andB/verybiggis.git
cd verybiggis
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements-dev.txt
```

Create a database and enable PostGIS. The extension needs a superuser:

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE verybiggis LOGIN PASSWORD 'change-me';
CREATE DATABASE verybiggis OWNER verybiggis;
\c verybiggis
CREATE EXTENSION postgis;
SQL
```

Configure and migrate:

```bash
cp .env.example .env          # set SECRET_KEY and DATABASE_URL
export FLASK_APP=app
flask db upgrade
flask run                     # http://127.0.0.1:5000
```

With no API keys, the application runs in **demo mode**:
- the frontend uses the illustrative data bundled with it
- `/api/public/*` returns an empty library
- no external requests are made

### Building real data (requires a GeoAmCan key)

```bash
# in .env: GEOAMCAN_API_KEY=...
flask build-health-context            # national healthcare snapshot (thousands of API calls)
flask build-health-context --states 54 # or a quick partial build (state FIPS), e.g. West Virginia
flask build-health-series             # yearly population series
for t in economy housing energy environment education resilience investment; do flask build-topic $t; done  # national, per-state exports
```

Then set `FRONTEND_MODE=live` to use the real layers.

### Running analyses (requires a SubQ key)

```bash
# in .env: SUBQ_API_KEY=...  and  RESEARCH_DISPATCHER=1
flask package-size studies/library-4-sizes.json   # dry run: estimated size of each study's package
flask queue-studies studies/library-4-sizes.json  # queue curated studies
gunicorn -w 2 -k gthread --threads 8 --timeout 1500 app:app
```

A full national analysis sends about 3.8 million tokens to SubQ and typically takes 5–15 minutes. Each run is billed by SubQ.

## Configuration

Every setting is documented in [.env.example](.env.example).

| Feature | Needs |
|---|---|
| Homepage, map, demo data, replay UI | Nothing external |
| Real map layers and the context package | `GEOAMCAN_API_KEY` (to build a snapshot) |
| Long-context analyses | `SUBQ_API_KEY` and `RESEARCH_DISPATCHER=1` |
| Instant conversational replies and follow-up rewriting | `OPENAI_API_KEY` (optional; disable with `CHAT_ROUTER=0`) |
| Elevation shading on the map | Internet access to AWS Terrain Tiles (public, no key) |

Important settings:
- `CONTEXT_TOKEN_BUDGET`: the package budget, in estimated tokens
- `SUBQ_RPM`, `SUBQ_ITPM`, `SUBQ_OTPM`, `SUBQ_TPM`, `SUBQ_MAX_CONCURRENT`, `SUBQ_MAX_CONCURRENT_INPUT`, `SUBQ_CONTEXT_WINDOW`: the SubQ limits the scheduler respects (defaults: 250 RPM, 5M ITPM, 500k OTPM, 5.5M TPM, 10 concurrent, 5M concurrent input, 4M window)
- `SUBQ_STATE_BUDGET`, `SUBQ_STATE_BUDGET_MAX`, `SUBQ_STATE_BUDGET_NOTE`: optional narrowing target for state packages under a smaller allocation, and the disclosure attached to narrowed studies
- `SUBQ_STUDY_SILENT_S`, `SUBQ_STUDY_HARD_MIN`: the state-study watchdog
- `ELEVENLABS_KEY`: optional, for the recorded study narration
- `SUBQ_REASONING_EFFORT`: Savant's reasoning effort
- `SUBQ_COOLDOWN_S`: the pause between analyses
- `SUBQ_QUEUE_EXPIRE_H`: how long visitor questions wait before expiring (curated studies never expire)

## Testing

```bash
export FLASK_APP=app
flask db upgrade                       # against a separate test database
RESEARCH_DISPATCHER=0 pytest -q
```

The tests need a migrated PostgreSQL/PostGIS database. Use a dedicated test database, never production. They make no network calls: SubQ, OpenAI and GeoAmCan are stubbed.

They cover:
- response validation (unknown FIPS, unknown layers, stand-out handling)
- package budget trimming and scoping
- the public queue (FIFO order, one at a time, cooldown, refining a question in line, shared identical questions, recovery after a crash, curated studies exempt from expiry)
- public endpoints exposing no private fields
- the GeoAmCan export lifecycle (manifest paging, checksum verification, idempotent resume, zip-slip rejection, error sanitising)
- correlation statistics

For this release, **all 53 tests passed** against a migrated database, with SubQ, OpenAI, ElevenLabs and GeoAmCan stubbed.

## Limitations

- **Associations, not causes.** Savant is instructed to describe how indicators move together, never to claim causation. Composite indexes reflect our weighting choices, documented in the package.
- **Data vintages differ.** Sources range from 2022 (SVI) to late 2026 (CMS, EIA, EPA), and AHRF counts can lag.
- **Straight-line distances.** Emergency-department distance is not drive time.
- **Model output is checked, not proven.** Validation guarantees that every highlighted county exists and every layer is valid. It cannot verify every sentence. Numbers in findings should be checked against the package, which is why each result records exactly what was sent.
- **Storm and grant data quirks.** Some NOAA storm losses are filed under forecast zones rather than counties, so they are undercounted in some coastal counties. Statewide federal grants are often recorded at the state capital.
- **Cost and latency.** Each national analysis is a multi-million-token request that takes minutes. Visitor questions run one at a time; state studies run side by side within the scheduler's limits.
- **Narrowed state studies.** Some state packages were too large for one request, or for the allocation available on deadline day, and were narrowed. Each narrowed study lists what was narrowed; a few of the largest (for example New York food security) are marked as needing a regional split and were not run.
- **Not every state finished.** State studies that had not completed by the deadline are shown as pending or processing on the site, never as complete.
- **Estimates vs measurements.** Live context sizes are estimated until SubQ reports usage. Measured counts can differ noticeably from estimates. For example, study #361 measured 886,541 tokens against an estimate of about 671,000.

## Privacy and security

- **No accounts.** The public application has no user accounts. Chat turns are logged on the server with a hashed IP address for rate limiting and operations, and are never shown publicly.
- **What is public.** Questions sent for analysis, and their answers, are public by design, and the interface says so.
- **IP addresses.** These are stored only as a salted hash, used for rate limits and to let a visitor refine their own waiting question. Public endpoints never expose these hashes (covered by tests).
- **Credentials.** API keys are read from the server environment only. They are never sent to the browser, written to logs, or included in prompts. Error messages from GeoAmCan are sanitised before they are stored.
- **GeoAmCan exports.** Downloads are checksum-verified and extracted with path-traversal protection.
- **Personal data in source datasets.** Fields that identify individuals (borrower names and addresses, staff contacts, private owners' phone numbers) are removed during ingestion and never reach a package, a prompt or the site.
- **This repository** contains no credentials, database contents, logs, uploaded files or server configuration. It was checked with automated secret scanners and manually before publication. Use `.env.example` as the template for your own configuration.

## Third-party acknowledgments

- **SubQ Savant** by Subquadratic: long-context reasoning model.
- **GeoAmCan** (api.geoamcan.com): geographic data API supplying all indicators and facility data.
- **Public data producers:** CDC/ATSDR, HRSA, CMS, U.S. Census Bureau, BLS, BEA, FHFA, U.S. EIA, USGS, Lawrence Berkeley National Laboratory, U.S. EPA, FEMA, NOAA, NCES, USAspending.gov, CDFI Fund.
- **Libraries:** MapLibre GL JS (BSD-3-Clause), deck.gl (MIT), Preact (MIT), htm (Apache-2.0), d3-array and d3-geo (ISC), topojson-client (ISC), us-atlas county boundaries (ISC; Census data in the public domain).
- **Fonts:** Fraunces and Public Sans (SIL Open Font License 1.1).
- **Elevation:** AWS Terrain Tiles (USGS 3DEP, SRTM and other sources).
- **Python:** Flask, Flask-SQLAlchemy, Flask-Migrate, Alembic, SQLAlchemy, GeoAlchemy2, psycopg2, Requests, python-dotenv, gunicorn and their dependencies. See `requirements.txt`.

Full notices and license texts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [licenses/](licenses/).

## License

Copyright (c) 2026 3andB, Inc. Created by Lee Eyerman. All rights reserved.

This is not open-source software. You may inspect the code and run it locally to evaluate the competition entry; all other rights are reserved. See [LICENSE](LICENSE). Third-party components remain under their own licenses.
