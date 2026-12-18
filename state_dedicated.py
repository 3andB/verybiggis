"""GeoAmCan datasets that /v1/export does not serve, pulled per state through their documented endpoints.

Each entry in DEDICATED is fn(fips, out_path) -> (records, meta). Contracts come from the endpoint survey
(catalog.json + openapi.json + live Idaho pulls):

* State codes differ by endpoint: USPS letters (CMS, SAMHSA, LIHTC, SBA, AFDC, EIA, CDFI, Superfund,
  brownfields, NTAD airports/rail) or 2-digit FIPS (health centers, NCES, SAIPE, wildfire, storms, AADT, ag
  census, SVI, NTAD bridges).
* Designation endpoints (HPSA, MUA/P, Opportunity Zones, NMTC) intersect the state's shape, so neighbouring
  states' designations come back too; they are filtered to the state.
* Features with no state value (tribal wildfire areas, NTAD rail yards/terminals/ports, EIA service
  territories) are fetched by the state's bounding box and clipped to the state boundary.
* Personal data is removed before anything is written (see PII_KEYS): SBA borrower name and street,
  EPA site-contact names/emails/phones, airport phone numbers (private strips list owners), and the names of
  elected officials attached to health-center records. Storm narratives are never requested.
* Missing values stay null; source flags, releases, attribution and limitations are kept per dataset.
* Grants.gov opportunities carry no geography: pulled once nationally (national=True) and shared.

Each pull writes to a temporary file and renames it on completion, so a re-run is idempotent and an
interrupted pull leaves no partial file behind.
"""
import json
import os
import threading
from pathlib import Path


PAGE = 100   # every surveyed endpoint caps limit at 100 (AHRF at 50)

PII_KEYS = {
    "BorrName", "BorrStreet",                                                  # SBA 7(a)/504 borrowers
    "SITE_CONTACT_NAME", "SITE_CONTACT_EMAIL", "PRIMARY_TELEPHONE_NUM",        # EPA Superfund staff contacts
    "PHONE_NO", "TOLL_FREE_NO", "ALT_TOLL_FREE_NO",                            # NTAD airports (private strips)
    "U.S. Congressional Representative Name", "Name of U.S. Senator Number One",
    "Name of U.S. Senator Number Two",                                         # health-center records
    "episode_narrative", "event_narrative",                                    # never requested; belt and braces
}
BFS_SERIES = ["BA_BA", "BA_CBA", "BA_HBA", "BA_WBA", "BF_BF4Q", "BF_BF8Q", "BF_PBF4Q", "BF_PBF8Q",
              "BF_SBF4Q", "BF_SBF8Q", "BF_DUR4Q", "BF_DUR8Q"]
MIGRATION_PERIODS = ["2018-2019", "2019-2020", "2020-2021", "2021-2022", "2022-2023", "2023-2024"]
ENVELOPE = ("snapshot", "source_attribution", "limitations", "availability", "requested_area")
NATIONAL_DIR = "US"


# ---------- shared helpers ----------

def _api():
    from state_evidence import shared_api
    return shared_api()


def _usps(fips):
    from health_context import STATES
    return STATES[fips]


def _strip(obj):
    """Remove personal-data keys anywhere in a record."""
    if isinstance(obj, dict):
        return {k: _strip(v) for k, v in obj.items() if k not in PII_KEYS}
    if isinstance(obj, list):
        return [_strip(v) for v in obj]
    return obj


class _Sink:
    """Writes records to <out>.tmp, collects the response envelopes, renames on close."""

    def __init__(self, out):
        self.out, self.tmp = Path(out), Path(str(out) + ".tmp")
        self.tmp.parent.mkdir(parents=True, exist_ok=True)
        self.f = open(self.tmp, "w", encoding="utf-8")
        self.n, self.meta, self.parts = 0, {}, {}

    def envelope(self, page, part):
        for k in ENVELOPE:
            v = page.get(k)
            if v in (None, {}, []):
                continue
            if k == "limitations":
                lim = self.meta.setdefault("limitations", [])
                lim += [x for x in (v if isinstance(v, list) else [v]) if x not in lim]
            elif isinstance(v, dict) and k != "requested_area":
                self.meta.setdefault(k, {}).update(v)
        md = page.get("metric_definitions")
        if md and "metric_definitions" not in self.meta:
            self.meta["metric_definitions"] = md   # identical on every page: keep one copy

    def write(self, rec, part=None):
        rec = _strip(rec)
        if part:
            rec["_part"] = part
        self.f.write(json.dumps(rec, separators=(",", ":"), default=str) + "\n")
        self.n += 1
        if part:
            self.parts[part] = self.parts.get(part, 0) + 1

    def close(self, **extra):
        self.f.flush()
        os.fsync(self.f.fileno())
        self.f.close()
        self.tmp.replace(self.out)
        self.meta.update(extra)
        if self.parts:
            self.meta["parts"] = self.parts
        return self.n, self.meta

    def abort(self):
        self.f.close()
        self.tmp.unlink(missing_ok=True)


def _pull(sink, path, params, *, part=None, keep=None, limit=PAGE):
    """Every page of one query into the sink; keep(rec) filters (e.g. neighbour-state rows)."""
    seen = kept = 0
    first = True
    for rec, page in _api().paginate(path, params, limit=limit):
        if first:
            sink.envelope(page, part)
            first = False
        seen += 1
        if keep is None or keep(rec):
            sink.write(rec, part)
            kept += 1
    return seen, kept


def _run(out, body, **extra):
    sink = _Sink(out)
    try:
        body(sink)
    except BaseException:
        sink.abort()
        raise
    return sink.close(**extra)


# ---------- geography helpers (counties, boundary, bbox, ZIP3) ----------

_geo_lock = threading.Lock()
_counties, _shapes = None, {}


def counties(fips):
    """County FIPS for a state, from the app's own county TopoJSON (the national map's geography)."""
    global _counties
    with _geo_lock:
        if _counties is None:
            topo = json.load(open(Path(__file__).resolve().parent / "static" / "data" / "us-counties-10m.json"))
            _counties = sorted(str(g["id"]).zfill(5) for g in topo["objects"]["counties"]["geometries"])
    return [c for c in _counties if c.startswith(fips)]


def boundary(fips):
    """State polygon rings and bbox from GeoAmCan TIGER boundaries (cached per process)."""
    with _geo_lock:
        if fips not in _shapes:
            g = _api().get(f"/v1/geo/boundaries/state/{fips}", {})["geometry"]
            polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
            rings = [p[0] for p in polys]
            xs = [x for r in rings for x, _ in r]
            ys = [y for r in rings for _, y in r]
            _shapes[fips] = (rings, (min(xs), min(ys), max(xs), max(ys)))
    return _shapes[fips]


def bbox_param(fips):
    w, s, e, n = boundary(fips)[1]
    return f"{w:.4f},{s:.4f},{e:.4f},{n:.4f}"


def _inside(x, y, ring):
    c = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-300) + xi:
            c = not c
        j = i
    return c


def _coords(geom):
    if not isinstance(geom, dict):
        return []
    t, c = geom.get("type"), geom.get("coordinates")
    if t == "Point":
        return [c]
    if t in ("MultiPoint", "LineString"):
        return c
    if t in ("MultiLineString", "Polygon"):
        return [p for r in c for p in r]
    if t == "MultiPolygon":
        return [p for poly in c for r in poly for p in r]
    if t == "GeometryCollection":
        return [p for g in geom.get("geometries") or [] for p in _coords(g)]
    return []


def clip_keep(fips):
    """keep(rec): the record's geometry touches the state (any of up to 400 sampled vertices inside)."""
    rings = boundary(fips)[0]

    def keep(rec):
        pts = _coords(rec.get("geometry"))
        if not pts:
            src = {**(rec.get("source_attributes") or {}), **rec}
            lon = next((src[k] for k in ("longitude", "lon", "LONGITUDE", "LON", "X") if src.get(k) not in (None, "")), None)
            lat = next((src[k] for k in ("latitude", "lat", "LATITUDE", "LAT", "Y") if src.get(k) not in (None, "")), None)
            try:
                pts = [(float(lon), float(lat))] if lon is not None and lat is not None else []
            except (TypeError, ValueError):
                pts = []
        if not pts:
            rec["_clip"] = "bbox"   # no location published: matched by bounding box only (may lie just outside)
            return True
        step = max(1, len(pts) // 400)
        return any(_inside(float(x), float(y), r) for x, y in pts[::step] for r in rings)
    return keep


def zip3s(fips):
    """ZIP3 prefixes of a state, from the state's own NCES school addresses (≥3 schools per prefix).

    Used only where a source keys rows by ZIP without a state (HUD SAFMR, FHFA ZIP HPI)."""
    import time
    from state_evidence import STATE_DIR
    p = STATE_DIR / fips / "nces-schools.ndjson"
    for _ in range(180):          # written atomically on completion; another worker may still be pulling it
        if p.exists():
            break
        time.sleep(10)
    else:
        raise RuntimeError("nces-schools has not completed (it supplies the state's ZIP prefixes)")
    counts = {}
    for line in open(p, encoding="utf-8"):
        r = json.loads(line)
        a = r.get("attributes") or r
        z = str(a.get("postal_code") or a.get("zip") or "")[:3]
        if len(z) == 3 and z.isdigit():
            counts[z] = counts.get(z, 0) + 1
    return sorted(z for z, n in counts.items() if n >= 3)


def _national_file(name):
    from state_evidence import STATE_DIR
    return STATE_DIR / NATIONAL_DIR / name


_national_lock = threading.Lock()


def _national_list(name, path, params, field="geoid"):
    """A national listing pulled once and cached (e.g. FHFA tract/ZIP ids, HUD SAFMR)."""
    out = _national_file(name)
    with _national_lock:
        if not out.exists():
            n, _ = _run(out, lambda s: _pull(s, path, params))
    return [json.loads(l) for l in open(out, encoding="utf-8")]


# ---------- dataset pullers ----------

def _designations(dataset, by_geoid):
    def fn(fips, out):
        def keep(rec):
            if by_geoid:
                return str(rec.get("geoid") or "").startswith(fips)
            j = ((rec.get("flags") or {}).get("jurisdiction") or {})
            src = j.get("source_state_fips")
            return src == fips if src else str(rec.get("geoid") or "").startswith(fips)
        return _run(out, lambda s: _pull(s, "/v1/designations",
                                         {"dataset": dataset, "geo_type": "state", "geoid": fips}, keep=keep),
                    method="state-shape intersect, filtered to designations of this state",
                    note="Designations without a published boundary cannot be reached by state query.")
    return fn


def _simple(path, params, **extra):
    def fn(fips, out):
        p = {k: (v.format(fips=fips, usps=_usps(fips)) if isinstance(v, str) else v) for k, v in params.items()}
        return _run(out, lambda s: _pull(s, path, p), **extra)
    return fn


def ahrf(fips, out):
    def body(s):
        _pull(s, "/v1/health/ahrf", {"geo_type": "state", "geoid": fips}, part="state", limit=50)
        for c in counties(fips):
            _pull(s, "/v1/health/ahrf", {"geo_type": "county", "geoid": c}, part="county", limit=50)
    return _run(out, body)


def fhfa(fips, out):
    usps = _usps(fips)
    tracts = sorted({r["geoid"] for r in _national_list("fhfa-hpi-tract-index.ndjson", "/v1/housing/house-prices",
                                                       {"geo_type": "tract", "year": 2025})
                     if r.get("state_abbr") == usps or str(r.get("geoid", "")).startswith(fips)})
    prefixes = tuple(zip3s(fips))
    zips = sorted({r["geoid"] for r in _national_list("fhfa-hpi-zip-index.ndjson", "/v1/housing/house-prices",
                                                     {"geo_type": "zip", "year": 2025})
                   if str(r.get("geoid", ""))[:3] in prefixes})

    def body(s):
        for c in counties(fips):
            _pull(s, "/v1/housing/house-prices", {"geo_type": "county", "geoid": c}, part="county")
        for t in tracts:
            _pull(s, "/v1/housing/house-prices", {"geo_type": "tract", "geoid": t}, part="tract")
        for z in zips:
            _pull(s, "/v1/housing/house-prices", {"geo_type": "zip", "geoid": z}, part="zip")
    return _run(out, body, zip_prefixes=list(prefixes),
                method="county series for every county; tract and ZIP series for every geography in FHFA's "
                       "2025 listing (tracts by state, ZIPs by the state's ZIP3 prefixes from its school addresses)")


def migration(fips, out):
    def body(s):
        for period in MIGRATION_PERIODS:
            for direction in ("inflow", "outflow"):
                base = {"direction": direction, "period": period, "include_aggregates": "true"}
                _pull(s, "/v1/migration/flows", {**base, "geo_type": "state", "geoid": fips}, part="state")
                for c in counties(fips):
                    _pull(s, "/v1/migration/flows", {**base, "geo_type": "county", "geoid": c}, part="county")
    return _run(out, body, periods=MIGRATION_PERIODS)


def bfs(fips, out):
    def body(s):
        for series in BFS_SERIES:
            for adj in ("U", "A"):
                if series.startswith("BF_DUR") and adj == "A":
                    continue   # no seasonally adjusted duration series
                _pull(s, "/v1/business/formations", {"geo_type": "state", "geoid": fips, "frequency": "monthly",
                                                     "series": series, "adjustment": adj}, part="state")
        for c in counties(fips):
            _pull(s, "/v1/business/formations", {"geo_type": "county", "geoid": c, "frequency": "annual"},
                  part="county")
    return _run(out, body, series=BFS_SERIES)


def wildfire(fips, out):
    def body(s):
        for gt in ("state", "county", "place"):
            _pull(s, "/v1/environment/wildfire", {"geo_type": gt, "state": fips, "include_excluded": "true"}, part=gt)
        _pull(s, "/v1/environment/wildfire", {"geo_type": "tribal_area", "bbox": bbox_param(fips),
                                              "include_excluded": "true"}, part="tribal_area", keep=clip_keep(fips))
    return _run(out, body, note="Tribal areas carry no state: fetched by the state's bounding box; rows marked "
                                "_clip=bbox have no published location and may lie in a neighbouring state.")


def superfund(fips, out):
    comps = ["inventory", "npl_details", "site_locations", "site_boundaries", "operable_units",
             "institutional_controls", "site_feature_polygons", "site_feature_lines", "site_feature_points"]

    def body(s):
        ids = []
        for rec, page in _api().paginate("/v1/environment/superfund", {"state": _usps(fips)}, limit=PAGE):
            if not ids:
                s.envelope(page, "sites")
            s.write(rec, "sites")
            eid = rec.get("epa_id") or (rec.get("attributes") or {}).get("epa_id")
            if eid and eid not in ids:
                ids.append(eid)
        for eid in ids:
            for comp in comps:
                _pull(s, "/v1/environment/superfund/records", {"component": comp, "epa_id": eid}, part=comp)
    return _run(out, body)


def brownfields(fips, out):
    def body(s):
        _pull(s, "/v1/environment/brownfields", {"state": _usps(fips)}, part="properties")
        _pull(s, "/v1/environment/brownfields/records", {"component": "grant_jurisdictions", "state": _usps(fips)},
              part="grant_jurisdictions")
    return _run(out, body)


def oews(fips, out):
    from research import STATE_FULL
    usps = _usps(fips)
    name = STATE_FULL.get(usps, usps)
    areas = {fips}
    for q in (f", {usps}", f"-{usps}", name):
        for rec, _ in _api().paginate("/v1/labor/occupational-wages", {"area_name": q, "occupation": "00-0000"},
                                      limit=PAGE):
            code = str(rec.get("area_code") or "")
            nm = str(rec.get("area_name") or "")
            if code and (usps in nm.replace(",", " ").replace("-", " ").split() or name in nm):
                areas.add(code)

    def body(s):
        for a in sorted(areas):
            _pull(s, "/v1/labor/occupational-wages", {"area_code": a}, part=a)
    return _run(out, body, areas=sorted(areas),
                note="State, metro (including cross-state metros) and nonmetro areas; industry detail is national only.")


def ntad(fips, out):
    usps = _usps(fips)

    def body(s):
        for layer in ("airports", "rail_lines", "rail_nodes"):
            _pull(s, "/v1/transportation/infrastructure", {"layer": layer, "state": usps, "include_details": "true"},
                  part=layer)
        _pull(s, "/v1/transportation/infrastructure", {"layer": "bridges", "state": fips, "include_details": "true"},
              part="bridges")
        for layer in ("rail_yards", "rail_terminals", "ports"):
            _pull(s, "/v1/transportation/infrastructure", {"layer": layer, "bbox": bbox_param(fips),
                                                           "include_details": "true"},
                  part=layer, keep=clip_keep(fips))
    return _run(out, body, note="Each layer uses its native state code; yards, terminals and ports have no state "
                                "value and are clipped to the state boundary.")


def eia(fips, out):
    usps = _usps(fips)

    def body(s):
        _pull(s, "/v1/energy/utilities", {"coverage": "counties", "state": usps}, part="counties")
        _pull(s, "/v1/energy/utilities", {"coverage": "respondents", "state": usps}, part="respondents")
        _pull(s, "/v1/energy/utilities", {"coverage": "territories", "bbox": bbox_param(fips)}, part="territories",
              keep=clip_keep(fips))
    return _run(out, body, note="Service territories fetched by the state's bounding box; rows marked _clip=bbox "
                                "may belong to neighbouring states (see office_state).")


def safmr(fips, out):
    prefixes = tuple(zip3s(fips))
    rows = _national_safmr()

    def body(s):
        for r in rows:
            if str(r.get("geoid", ""))[:3] in prefixes:
                s.write(r)
        s.meta.update(_safmr_meta)
    return _run(out, body, zip_prefixes=list(prefixes),
                method="national FY SAFMR file (POST /v1/export, postal_zip) split by the state's ZIP3 prefixes")


_safmr_rows, _safmr_meta = None, {}


def _national_safmr():
    """HUD SAFMR is ZIP geography: the national file comes once through /v1/export and is split by state."""
    global _safmr_rows
    from geoamcan_export import stream_export
    with _national_lock:
        if _safmr_rows is None:
            out = _national_file("hud-safmr.ndjson")
            if not out.exists():
                tmp = Path(str(out) + ".part")
                tmp.parent.mkdir(parents=True, exist_ok=True)
                tmp.unlink(missing_ok=True)
                stream_export({"datasets": ["hud-safmr"], "geo_type": "postal_zip"}, tmp, cursor=None, committed=0,
                              on_checkpoint=lambda c, n: None, on_meta=lambda ev: _safmr_meta.update(
                                  {k: ev[k] for k in ("snapshot", "source_attribution", "coverage_limitations")
                                   if ev.get(k)}), api=_api())
                tmp.replace(out)
            _safmr_rows = [json.loads(l) for l in open(out, encoding="utf-8")]
    return _safmr_rows


def grants(fips, out):
    def body(s):
        for status in ("potentially_open", "forecast"):
            _pull(s, "/v1/grants/opportunities", {"status": status}, part=status)
    return _run(out, body, note="Grants.gov opportunities carry no geography; one national pull serves every state. "
                                "Eligibility is described in each opportunity, not by place.")


grants.national = True


def acs(fips, out):
    """ACS 5-year detailed tables for every county (050) and tract (140), pulled nationally once per table
    through /v1/acs/observations (the export's native-ACS mode takes one exact geography per request).
    Each table x level is its own cursor chain, run 8 at a time; states read rows by native-id prefix
    (0500000US{fips}, 1400000US{fips})."""
    from concurrent.futures import ThreadPoolExecutor
    from state_evidence import ACS_TABLES
    jobs = [(t, lvl) for t in ACS_TABLES for lvl in ("050", "140")]
    parts_dir = Path(str(out) + ".parts")
    parts_dir.mkdir(parents=True, exist_ok=True)

    def chain(job):
        table, level = job
        done = parts_dir / f"{table}_{level}.ndjson"
        if done.exists():
            return done, None
        tmp = Path(str(done) + ".tmp")
        params = {"table": table, "summary_level": level, "component": "00", "limit": PAGE}
        page = _api().get("/v1/acs/observations", params)
        env = {k: page.get(k) for k in ENVELOPE if page.get(k)}
        with open(tmp, "w", encoding="utf-8") as f:
            while True:
                for rec in page.get("records") or page.get("data") or []:
                    rec["_part"] = f"{table}:{level}"
                    f.write(json.dumps(rec, separators=(",", ":"), default=str) + "\n")
                cur = page.get("next_cursor")
                if page.get("complete") or not cur or not (page.get("records") or page.get("data")):
                    break
                page = _api().get("/v1/acs/observations", dict(params, cursor=cur))
        tmp.replace(done)
        return done, env

    with ThreadPoolExecutor(8) as pool:
        results = list(pool.map(chain, jobs))

    def body(s):
        for path, env in results:
            if env:
                s.envelope(env, None)
            with open(path, encoding="utf-8") as f:
                for line in f:
                    s.f.write(line)
                    s.n += 1
    n, meta = _run(out, body, tables=ACS_TABLES, levels=["050 county", "140 tract"],
                   note="ACS estimates kept as published; margins of error kept where provided.")
    for path, _ in results:
        path.unlink(missing_ok=True)
    parts_dir.rmdir()
    return n, meta


acs.national = True


DEDICATED = {
    "hrsa-ahrf": ahrf,
    "hrsa-hpsa": _designations("hrsa-hpsa", by_geoid=False),
    "hrsa-muap": _designations("hrsa-muap", by_geoid=False),
    "opportunity-zones": _designations("opportunity-zones", by_geoid=True),
    "nmtc-eligibility": _designations("nmtc-eligibility", by_geoid=True),
    "cms-care-facilities": _simple("/v1/health/care-facilities", {"state": "{usps}"},
                                   note="No county FIPS in the source; facilities are placed by their coordinates."),
    "samhsa-treatment-facilities": _simple("/v1/health/behavioral-health", {"state": "{usps}"}),
    "hrsa-health-centers": _simple("/v1/health/centers", {"state": "{fips}", "site_role": "all",
                                                          "include_geometry": "false"}),
    "hud-lihtc": _simple("/v1/housing/lihtc", {"state": "{usps}"},
                         note="State filter includes properties without coordinates."),
    "fhfa-hpi": fhfa,
    "sba-foia": _simple("/v1/lending/sba/loans", {"borrower_state": "{usps}"},
                        note="Borrower names and street addresses removed (many borrowers are sole proprietors)."),
    "irs-migration": migration,
    "census-bfs": bfs,
    "usfs-wildfire": wildfire,
    "noaa-storm-events": _simple("/v1/environment/storm-events", {"state": "{fips}", "include_geometry": "false",
                                                                  "include_narratives": "false"},
                                 note="Forecast-zone events have no county FIPS; narratives are not requested."),
    "epa-superfund": superfund,
    "epa-brownfields": brownfields,
    "nces-schools": _simple("/v1/education/schools", {"state": "{fips}", "include_geometry": "false"}),
    "census-saipe": _simple("/v1/education/district-poverty", {"state": "{fips}", "include_details": "true"}),
    "bls-oews": oews,
    "afdc-ev": _simple("/v1/transportation/ev-stations", {"state": "{usps}", "status": "all", "access": "all",
                                                          "include_details": "true"}),
    "bts-ntad": ntad,
    "eia-utilities": eia,
    "fhwa-aadt": _simple("/v1/transportation/traffic", {"state": "{fips}", "include_geometry": "false"}),
    "usda-ag-census": _simple("/v1/agriculture/census", {"state": "{fips}"}),
    "cdc-svi": None,   # filled below (two geo types)
    "treasury-cdfi": _simple("/v1/institutions/cdfi", {"state": "{usps}"},
                             note="Headquarters state only; CDFIs serving the state from elsewhere are not listed."),
    "grants-gov-opportunities": grants,
    "acs-detailed": acs,
    "hud-safmr": safmr,
}


def svi(fips, out):
    def body(s):
        for gt in ("county", "tract"):
            _pull(s, "/v1/health/social-vulnerability", {"geo_type": gt, "state": fips}, part=gt)
    return _run(out, body, note="SVI percentiles are relative rankings: never averaged across areas.")


DEDICATED["cdc-svi"] = svi

# nces-schools first: its addresses supply ZIP prefixes for SAFMR and FHFA ZIP series.
ORDER = ["nces-schools"] + [k for k in DEDICATED if k not in ("nces-schools", "hud-safmr", "fhfa-hpi")] + \
        ["hud-safmr", "fhfa-hpi"]
DEDICATED = {k: DEDICATED[k] for k in ORDER}
