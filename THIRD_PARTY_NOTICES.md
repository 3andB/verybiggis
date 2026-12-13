# Third-party notices

VeryBigGIS's own code is proprietary (see `LICENSE`). The components below are
included in or used by this repository under their own licenses. Full texts are
in `licenses/`.

## Bundled in this repository

| Component | Version | Location | License | Copyright |
|---|---|---|---|---|
| MapLibre GL JS | 4.7.1 | `static/vendor/maplibre-gl-4.7.1.*` | BSD-3-Clause (`licenses/BSD-3-MapLibre.txt`) | MapLibre contributors; Mapbox |
| deck.gl | 9.0.38 | `static/vendor/deck.gl-9.0.38.min.js` | MIT (`licenses/MIT-deck.gl.txt`) | Uber Technologies, Inc.; vis.gl contributors |
| Preact | bundled | `static/vendor/htm-preact-standalone.mjs` | MIT (`licenses/MIT-Preact.txt`) | Jason Miller |
| htm | bundled | `static/vendor/htm-preact-standalone.mjs` | Apache-2.0 (`licenses/Apache-2.0.txt`) | Jason Miller and htm contributors |
| d3-array | 3.2.4 | `static/vendor/d3-array.min.js` | ISC (`licenses/ISC-d3-topojson-us-atlas.txt`) | Mike Bostock |
| d3-geo | 3.1.1 | `static/vendor/d3-geo.min.js` | ISC | Mike Bostock; Charles Karney |
| topojson-client | 3.1.0 | `static/vendor/topojson-client.min.js` | ISC | Michael Bostock |
| us-atlas counties-10m | - | `static/data/us-counties-10m.json` | ISC; underlying U.S. Census Bureau boundaries are public domain | Michael Bostock |
| Fraunces | variable | `static/fonts/fraunces-*.woff2` | SIL OFL 1.1 (`licenses/OFL-1.1-Fraunces.txt`) | The Fraunces Project Authors |
| Public Sans | variable | `static/fonts/public-sans-*.woff2` | SIL OFL 1.1, USWDS modified version (`licenses/OFL-1.1-PublicSans.txt`) | The Public Sans Project Authors |

## Python dependencies (installed from PyPI, not bundled)

Listed with pinned versions in `requirements.txt` and `requirements-dev.txt`:
Flask, Werkzeug, Jinja2, MarkupSafe, itsdangerous, click, blinker (BSD-3-Clause);
Flask-SQLAlchemy, Flask-Migrate (MIT/BSD); SQLAlchemy, Alembic, Mako (MIT);
GeoAlchemy2 (MIT); psycopg2-binary (LGPL-3.0 with exceptions); requests (Apache-2.0);
urllib3, idna, charset-normalizer, certifi (MIT, BSD, MIT, MPL-2.0); python-dotenv (BSD-3-Clause);
gunicorn (MIT); packaging (Apache-2.0/BSD); typing_extensions (PSF); pytest (MIT).
Each package carries its own license file in its distribution.

## Services used at runtime

- **SubQ Savant** (Subquadratic, api.subq.ai): long-context analysis. Requires your own API key; subject to SubQ's terms.
- **GeoAmCan** (api.geoamcan.com): geographic data API. Requires your own API key; subject to GeoAmCan's terms. This repository contains only VeryBigGIS's client code.
- **OpenAI** (optional): chat router. Requires your own API key; subject to OpenAI's terms.
- **AWS Terrain Tiles** (s3.amazonaws.com/elevation-tiles-prod): elevation for terrain shading. Attribution: Mapzen terrain tiles, built from USGS 3DEP (NED), SRTM, ETOPO1, GMTED and other public sources.

## Data sources

All indicators are obtained through GeoAmCan from public U.S. sources: CDC/ATSDR (Social Vulnerability
Index), HRSA (Area Health Resources Files, HPSA, health-center sites), CMS (hospitals, nursing homes),
U.S. Census Bureau (ACS, Population Estimates, Building Permits, Gazetteer, TIGER-derived boundaries),
BLS (LAUS, QCEW), BEA (personal income), FHFA (House Price Index), U.S. EIA (EIA-860M),
Lawrence Berkeley National Laboratory (interconnection queues), USGS (wind turbines, solar
footprints), U.S. EPA (AirData, TRI, Superfund, Brownfields), FEMA (National Risk Index), NOAA (Storm
Events), NCES (schools), USAspending.gov (federal awards), CDFI Fund (New Markets Tax Credits) and
Opportunity Zone designations.

This repository does not redistribute these datasets. `docs/package-excerpt.txt` reproduces a few
rows only, to document the package format. Product names are trademarks of their owners.
