# verybiggis.com — frontend (phase 1)

**Very big GIS.** See what's missing. Imagine what's possible.

Powered by **GeoAmCan × SubQ**.

verybiggis is a static, component-based frontend. It needs no build step: Flask serves
`index.html` and the `static/` folder as they are. Every library is vendored, so the
app makes no third-party network requests.

## What's included

| Route (hash) | View |
|---|---|
| `#home` (default) | Cinematic 3D hero map, editorial geographic stories, How verybiggis thinks |
| `#explore`, `#explore-healthcare`, `-education`, `-housing`, `-economy`, `-resilience`, `-investment` | Intelligence workspace: sidebar, MapLibre + deck.gl map, Ask verybiggis panel, community profiles, comparisons |
| `#care` | Flagship demo: *Where America Needs Care* ($ slider, categories, priorities, lenses, region comparison, assumptions) |
| `#how` | Research sequence, conventional vs long-context comparison, principles |
| `#saved` | Saved research with map previews |
| `#signin` `#signup` `#forgot` `#reset` `#account` | Demo authentication and account settings |

Guest mode works everywhere. No sign-in is required.

## Demonstration data

All indicators come from `static/js/data/model.js`. It generates deterministic, **illustrative**
county values from real county shapes (us-atlas) and approximate metro locations. The UI
labels every one of these values as illustrative. The research sequence is **simulated**, and no
AI request is made. Context-token figures are labeled as estimates, not measurements.

## Project layout

```
index.html                     entry document (Flask can render it as a template)
static/
  css/tokens.css               design tokens: color, type, space, motion
  css/{base,components,home,workspace,pages}.css
  js/main.js                   boot: load geography → build services → mount App
  js/App.js                    view router + global overlays
  js/state/                    store (pub/sub + hook), router, actions, services context
  js/services/                 SERVICE ABSTRACTION ← swap demo → live here
    config.js                  reads window.VERYBIGGIS_CONFIG {mode, apiBase}
    geoamcan.js                DemoGeoAmCan / LiveGeoAmCan (+ profile payload shape)
    subq.js                    DemoSubQ / LiveSubQ (SSE stream of stages + result)
    auth.js                    demo / live auth calls
    http.js                    same-origin fetch + SSE helpers (no secrets client-side)
  js/data/                     demonstration data + scenario logic (illustrative)
  js/components/ui|charts|map|research|profile
  js/pages/                    Home, Workspace, CareDemo, HowItWorks, Saved, Auth, Account
  vendor/                      maplibre-gl 4.7.1, deck.gl 9.0.38, preact+htm, d3-geo, topojson
  data/us-counties-10m.json    county/state/nation TopoJSON
  fonts/                       Fraunces, Public Sans (woff2)
```

## Serving from Flask

```python
from flask import Flask, render_template
app = Flask(__name__, static_folder="static", template_folder=".")

@app.get("/")
def index():
    return render_template("index.html")
```

To switch to live services, add this to `index.html` before `main.js`:

```html
<script>window.VERYBIGGIS_CONFIG = {{ {"mode": "live", "apiBase": "/api"} | tojson }};</script>
```

## API contract the live adapters expect

| Method | Path | Returns |
|---|---|---|
| GET | `/api/geo/community/<fips>` | profile payload (see `buildProfile` in `services/geoamcan.js`) |
| GET | `/api/geo/search?q=` | `[{kind, fips, name, sub}]` |
| GET | `/api/geo/indicators?metric=&year=` | `[{fips, value}]` |
| GET | `/api/geo/facilities?bbox=&types=` | `[{id, type, lon, lat, fips}]` |
| POST | `/api/research` | `text/event-stream`: `event: stage {id}` · `event: result {…}` · `event: error {error}` |
| POST | `/api/auth/signin` `/signup` `/forgot` `/reset` | user / ok |
| PATCH | `/api/account` | user |

The `result` object returned by `/api/research` should follow the shape built in `data/research.js`
(`title, summary, findings[{region, text, fips[]}], stats[], chart{rows[]}, needs[], further[],
evidence[], flagged[], metric, year, transparency{datasets, areas, records, tokens, vintage, limitations}`).
With that shape, findings link to map locations and layers without any UI changes.

GeoAmCan and SubQ credentials stay on the server. The frontend never sees them.

---

## How it's wired into this Flask app

- Installed from admin upload #3 (`verybiggis-frontend.zip`) on 2026-12-12.
- `/` renders `templates/index.html` (the SPA shell). `app.py` injects `window.VERYBIGGIS_CONFIG`;
  set `FRONTEND_MODE=live` in `.env` to switch adapters once `/api/*` exists (default `demo`).
- nginx serves `/static/` straight from disk; it has a rule serving `.mjs` as `text/javascript`
  (required for ES modules).

### Design system for the rest of the site

- Tokens live **only** in `static/css/tokens.css`. `base.css` + `components.css` provide
  type, `.wrap`, `.btn*`, `.field`, `.topnav`, `.logo`, `.site-footer`, etc.
- `templates/_design_css.html` is the one include that loads tokens/base/components; every page uses it.
- `templates/_brand.html` has Jinja `logo()` and `powered_by()` macros (twins of `Logo`/`PoweredBy`
  in `static/js/components/ui/Icon.js` — keep them in sync).
- New server-rendered pages extend `templates/layout.html` (top nav + footer, page CSS in `site.css`).
  The 404/500 pages are examples.
- The admin area (`templates/admin/`) uses the same system plus `static/css/admin.css` for admin-only bits.
