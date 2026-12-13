# Reproducible example

This walkthrough reproduces a scoped study end to end on your own installation. It needs a
GeoAmCan key (to build data) and a SubQ key (to run the analysis). Without keys you can still run
the app in demo mode and read `examples/sample-result.json`, a real result from the live site.

## 1. Build a small snapshot (West Virginia)

```bash
export FLASK_APP=app
flask build-health-context --states 54   # partial snapshot: West Virginia counties, tracts, facilities
```

A partial build covers only the states you ask for and becomes the live snapshot. It carries the
healthcare tables (counties, hospitals, health centers, nursing homes, tracts). The other topics
(`flask build-topic economy`, `resilience`, ...) are optional here. Note that those builders always
request per-state GeoAmCan exports for every state, so they take much longer than a partial build.

## 2. Define the study

`studies/wv-example.json`:

```json
[{"topic": "healthcare",
  "scope": {"label": "West Virginia, all tables", "states": ["WV"]},
  "question": "Inside West Virginia, tract by tract: where do health-care gaps, coal-era job loss and flood or disaster risk stack up in the same places, and which counties hide the worst pockets behind average-looking county numbers?"}]
```

## 3. Check the package size (no API call)

```bash
flask package-size studies/wv-example.json
```

This prints the estimated tokens of the package the study will send, section by section.

## 4. Queue and run it

```bash
# .env: SUBQ_API_KEY=...  RESEARCH_DISPATCHER=1
flask queue-studies studies/wv-example.json
gunicorn -w 1 -k gthread --threads 8 --timeout 1500 app:app
```

Open http://127.0.0.1:8000/#explore. The SubQ panel shows the live run: elapsed time, reasoning
progress, and the answer's title and regions as they stream. When it finishes, the result is validated
and replayed on the map. `GET /api/public/results/<id>` returns the same JSON as
`examples/sample-result.json`, including `context.prompt_tokens`, the count SubQ measured.

On the live site this study (#359) read 54,058 measured tokens and returned five stand-out facts,
including Kanawha County tract 000900 (SVI 0.98) inside a county whose overall SVI is 0.53.
