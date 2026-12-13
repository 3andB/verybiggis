"""Real county data for the non-healthcare topics, built onto the latest snapshot.

  flask build-topic economy|housing        (adds columns + composite + series to CountyHealth.data)

Each topic spec lists its GeoAmCan sources, the county columns derived from them, a composite
index (national percentile ranks, weights published in FORMULAS) and optional yearly series.
Compact county tables come from per-state context exports (a national export is budget-limited);
high-volume monthly/industry sources come from one REST call per county.
"""
import csv
from datetime import datetime, timezone
import json
import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from extensions import db
from geoamcan_client import GeoAmCan, GeoAmCanError
from geoamcan_export import run_export
from health_context import STATES, _percentiles as _pct_rank, latest_snapshot
from models import CountyHealth

log = logging.getLogger(__name__)
csv.field_size_limit(10 ** 9)


# ----------------------------------------------------------------------------- readers
def read_state_exports(datasets, echo, topic):
    """{fips: {dataset: [(component, period, metrics, evidence_id)]}} from per-state exports."""
    out = {}
    for st in STATES:
        sel = {"country": "US", "area": {"type": "state", "geoid": st}, "resolution": "county",
               "datasets": datasets, "topic": f"{topic} county indicators", "max_tokens": 3500000,
               "format": "compact", "compression": "zip"}
        row = run_export(sel, area_key=f"state:{st}:{topic}")
        limited = [d["identifier"] for d in row.manifest["datasets"]
                   if d["identifier"] in datasets and d["status"] == "budget_limited"]
        n = 0
        for ds in datasets:
            tsv = Path(row.local_dir) / "context" / f"{ds}.tsv"
            if not tsv.exists():
                continue
            for r in csv.DictReader(tsv.open(), delimiter="\t"):
                geo = r.get("geographic_resolution") or r.get("geo_type") or ("county" if r.get("county_geoid") else None)
                if geo != "county":
                    continue
                if "sector" in r and "distinct_source_sites" in r:  # nces-schools county counts
                    metrics = {"sites": _num(r["distinct_source_sites"])}
                    comp, period = r["sector"], r.get("period") or ""
                    r["geoid"] = r.get("geoid") or r["county_geoid"]
                elif "metrics" in r:
                    metrics = json.loads(r["metrics"] or "{}")
                    comp, period = r.get("component") or "", r.get("period") or ""
                else:  # wide tables (e.g. fhfa-hpi): every non-key column is a metric
                    skip = {"evidence_id", "geo_type", "geoid", "year", "state_abbr", "name", "flags"}
                    metrics = {k: _num(v) for k, v in r.items() if k not in skip}
                    comp, period = "", r.get("year") or ""
                out.setdefault(r["geoid"], {}).setdefault(ds, []).append((comp, period, metrics, r["evidence_id"]))
                n += 1
        echo(f"  {topic} {STATES[st]}: {n} rows{' · budget-limited: ' + ', '.join(limited) if limited else ''}")
    return out


def read_county_rest(fips_list, path, params, echo, label):
    """One REST call per county (follows pages) -> {fips: [rows]}."""
    api = GeoAmCan()
    out = {}

    def one(fips):
        rows = [row for row, _page in api.paginate(path, {**params, "geo_type": "county", "geoid": fips})]
        return fips, rows

    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(one, f) for f in fips_list]
        for i, fut in enumerate(as_completed(futures), 1):
            try:
                fips, rows = fut.result()
                out[fips] = rows
            except GeoAmCanError as exc:
                log.warning("%s failure: %s", label, exc)
            if i % 500 == 0:
                echo(f"  {label} {i:,}/{len(fips_list):,}")
    return out


def as_tuples(rows):
    """REST rows -> the (component, period, metrics, evidence) tuples the specs read."""
    return [(r.get("component") or "", str(r.get("period") or ""), r.get("metrics") or {},
             json.dumps([r.get("dataset"), r.get("geoid"), r.get("period"), r.get("component")])) for r in rows or []]


def _num(v):
    try:
        return None if v in (None, "", "\\N") else float(v)
    except (TypeError, ValueError):
        return None


def _get(rows, comp, key, period=None):
    for c, p, m, _ in rows or []:
        if c == comp and (period is None or p == period) and m.get(key) is not None:
            return m[key]
    return None


def _ratio(a, b, scale=100.0):
    return round(scale * a / b, 2) if a is not None and b not in (None, 0) else None


# ----------------------------------------------------------------------------- composites
def composite(counties, parts):
    """Weighted national percentile composite 0-100. parts: [(column, weight, higher_is_worse)]."""
    ranks = {}
    for col, _w, worse_high in parts:
        vals = {c.fips: c.data.get(col) for c in counties if c.data.get(col) is not None}
        r = _pct_rank(vals)
        ranks[col] = {f: (v if worse_high else 1 - v) for f, v in r.items()}
    out = {}
    for c in counties:
        num = den = 0.0
        for col, w, _ in parts:
            v = ranks[col].get(c.fips)
            if v is not None:
                num += w * v
                den += w
        out[c.fips] = round(100 * num / den, 1) if den >= 0.6 else None  # need most of the weight present
    return out


# ----------------------------------------------------------------------------- topic: economy
def build_economy(counties, echo):
    fips_list = [c.fips for c in counties]
    exp = read_state_exports(["bea"], echo, "economy")
    acs_rows = read_county_rest(fips_list, "/v1/demographics", {"dataset": "acs", "metrics":
                                "B19013_001,B17001_001,B17001_002"}, echo, "ACS")
    laus = read_county_rest(fips_list, "/v1/employment", {"dataset": "laus", "metrics": "unemployment_rate"}, echo, "LAUS")
    qcew = read_county_rest(fips_list, "/v1/employment", {"dataset": "bls", "naics": "10", "metrics":
                            "annual_avg_emplvl,avg_annual_pay,oty_annual_avg_emplvl_pct_chg"}, echo, "QCEW")
    for c in counties:
        e = exp.get(c.fips, {})
        acs, bea = as_tuples(acs_rows.get(c.fips)), e.get("bea")
        d = {}
        d["income"] = _get(acs, "B19013", "B19013_001")                       # median household income $
        pov_total, pov_below = _get(acs, "B17001", "B17001_001"), _get(acs, "B17001", "B17001_002")
        d["poverty_acs"] = _ratio(pov_below, pov_total)
        latest = max((p for comp, p, _, _ in bea or [] if comp == "CAINC1_3"), default=None)
        d["pc_income"] = _get(bea, "CAINC1_3", "CAINC1_3", latest)            # BEA per-capita personal income $
        d["pc_income_year"] = latest
        # LAUS: annual averages (period "YYYY"), unemployment rate %
        years = {}
        for r in laus.get(c.fips) or []:
            p = str(r.get("period") or "")
            if len(p) == 4 and r.get("component", "").endswith(":03"):
                v = (r.get("metrics") or {}).get("unemployment_rate")
                if v is not None:
                    years[p] = v
        d["unemployment"] = years[max(years)] if years else None
        d["unemployment_year"] = max(years) if years else None
        # QCEW: all-ownership total (component ownership:0), latest annual period
        tot = [r for r in qcew.get(c.fips) or [] if r.get("component") == "ownership:0"
               and len(str(r.get("period") or "")) == 4]
        if tot:
            last = max(tot, key=lambda r: r["period"])["metrics"]
            d["jobGrowth"] = last.get("oty_annual_avg_emplvl_pct_chg")      # one-year change in jobs %
            d["jobs"] = last.get("annual_avg_emplvl")
            d["avg_pay"] = last.get("avg_annual_pay")
        s = c.data.get("series") or {}
        pop = s.get("pop") or {}
        d["pop_change"] = _ratio((pop.get("2025") or 0) - (pop.get("2020") or 0), pop.get("2020")) if pop.get("2020") else None
        c.data = {**c.data, **{k: v for k, v in d.items()}, "series": {**s, "unemployment": dict(sorted(years.items()))}}
    dist = composite(counties, [("unemployment", .25, True), ("pc_income", .25, False), ("poverty_acs", .20, True),
                                ("jobGrowth", .15, False), ("pop_change", .15, False)])
    for c in counties:
        c.data = {**c.data, "econDistress": dist.get(c.fips)}


# ----------------------------------------------------------------------------- topic: housing
def build_housing(counties, echo):
    exp = read_state_exports(["permits", "fhfa-hpi"], echo, "housing")
    acs_h = read_county_rest([c.fips for c in counties], "/v1/demographics", {"dataset": "housing", "metrics":
                             "B25070_001,B25070_007,B25070_008,B25070_009,B25070_010,B25070_011,B25077_001,"
                             "B25064_001,B25002_001,B25002_003,B25003_001,B25003_003"}, echo, "ACS housing")
    for c in counties:
        e = exp.get(c.fips, {})
        h, permits, hpi = as_tuples(acs_h.get(c.fips)), e.get("permits"), e.get("fhfa-hpi")
        d = {}
        rent_total, rent_na = _get(h, "B25070", "B25070_001"), _get(h, "B25070", "B25070_011")
        burden = [_get(h, "B25070", f"B25070_{i:03d}") for i in (7, 8, 9, 10)]
        if rent_total and None not in burden:
            d["housingBurden"] = _ratio(sum(burden), rent_total - (rent_na or 0))  # renters paying 30%+ of income
        d["homeValue"] = _get(h, "B25077", "B25077_001")                            # median value $
        d["medianRent"] = _get(h, "B25064", "B25064_001")                           # median gross rent $/month
        d["vacancy"] = _ratio(_get(h, "B25002", "B25002_003"), _get(h, "B25002", "B25002_001"))
        d["renterShare"] = _ratio(_get(h, "B25003", "B25003_003"), _get(h, "B25003", "B25003_001"))
        inc = c.data.get("income")
        d["rentToIncome"] = _ratio(12 * d["medianRent"], inc) if d.get("medianRent") and inc else None
        units = max(((p, m.get("housing_units_authorized")) for _c, p, m, _ in permits or []
                     if m.get("housing_units_authorized") is not None), default=(None, None))
        pop = ((c.data.get("series") or {}).get("pop") or {}).get("2025") or c.data.get("population")
        d["permitsPer1k"] = _ratio(units[1], pop, 1000) if units[1] is not None and pop else None
        d["permits_year"] = units[0]
        hp = {str(int(float(p))): m.get("hpi_2000") for _c, p, m, _ in hpi or [] if p and m.get("hpi_2000") is not None}
        hp = {y: v for y, v in hp.items() if int(y) >= 2000}
        if hp:
            last = max(hp)
            back = str(int(last) - 5)
            d["hpiGrowth5"] = _ratio(hp[last] - hp[back], hp[back]) if back in hp else None  # 5-yr price change %
            d["hpi_year"] = last
        s = c.data.get("series") or {}
        c.data = {**c.data, **d, "series": {**s, "hpi": dict(sorted(hp.items()))}}
    press = composite(counties, [("housingBurden", .35, True), ("rentToIncome", .25, True),
                                 ("hpiGrowth5", .20, True), ("permitsPer1k", .20, False)])
    for c in counties:
        c.data = {**c.data, "housingPressure": press.get(c.fips)}


# ----------------------------------------------------------------------------- topic: energy
ENERGY_PLANTS_FILE = Path(__file__).resolve().parent / "data" / "energy_plants.json"
ENERGY_PATH = "/v1/energy/infrastructure"
CLEAN = {"solar", "wind", "hydro", "geothermal", "nuclear", "battery", "storage", "pumped_storage", "hydrokinetic"}
FOSSIL = {"natural_gas", "coal", "petroleum", "oil", "other_gas", "petroleum_coke"}
OPERATING = {"operating", "standby"}
PLANNED = {"planned", "under_construction", "permitted", "construction"}


def _norm_county(name):
    import re
    n = (name or "").lower().replace("saint ", "st ").replace("st. ", "st ").replace("ste. ", "ste ")
    n = re.sub(r"\b(county|parish|borough|census area|city and borough|municipality|municipio)\b", "", n)
    return re.sub(r"[^a-z]", "", n)


def _energy_rows(dataset, layer, echo):
    """All U.S. rows of one dataset/layer, paged per state in parallel -> [row]."""
    api = GeoAmCan()

    def one(st):
        return [r for r, _ in api.paginate(ENERGY_PATH, {"layer": layer, "dataset": dataset, "country": "US", "region": st,
                                                          "include_geometry": "true"})]
    out = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pool.submit(one, st): st for st in STATES.values()}
        for fut in as_completed(futs):
            try:
                out.extend(fut.result())
            except GeoAmCanError as exc:
                log.warning("energy %s %s %s: %s", dataset, layer, futs[fut], exc)
    echo(f"  {dataset}/{layer}: {len(out):,} rows")
    return out


def _point(r):
    g = r.get("geometry") or {}
    if g.get("type") == "Point":
        return g["coordinates"]
    c = g.get("coordinates")
    try:  # polygon footprint -> first vertex is close enough for county assignment
        while isinstance(c[0][0], list):
            c = c[0]
        return c[0]
    except (TypeError, IndexError, KeyError):
        return None


def build_energy(counties, echo):
    import math
    by_name = {}
    for c in counties:
        by_name[(c.fips[:2], _norm_county(c.name))] = c.fips
    st_fips = {v: k for k, v in STATES.items()}
    cents = [(c.fips, c.lat, c.lon) for c in counties if c.lat is not None]

    def county_of(r):
        if r.get("county_geoid"):
            return str(r["county_geoid"]).zfill(5)
        sf = st_fips.get(r.get("region"))
        f = by_name.get((sf, _norm_county(r.get("county")))) if sf else None
        if f:
            return f
        p = _point(r)
        if not p:
            return None
        lon, lat = p[0], p[1]
        best = min(((lat - la) ** 2 + ((lon - lo) * math.cos(math.radians(lat))) ** 2, f) for f, la, lo in cents
                   if not sf or f.startswith(sf))
        return best[1]

    agg = {c.fips: {"op": 0.0, "clean": 0.0, "fossil": 0.0, "planned": 0.0, "retired": 0.0, "qn": 0, "qmw": 0.0,
                    "wind": 0, "solar": 0.0} for c in counties}
    plants, unmatched = {}, 0
    from collections import Counter
    techs = Counter()
    for r in _energy_rows("eia-860m", "generators", echo):
        f = county_of(r)
        if f not in agg:
            unmatched += 1
            continue
        mw = r.get("capacity_mw") or 0
        t = set(r.get("technologies") or [])
        techs.update(t)
        status = r.get("status")
        a = agg[f]
        if status in OPERATING:
            a["op"] += mw
            if t & CLEAN:
                a["clean"] += mw
            elif t & FOSSIL:
                a["fossil"] += mw
        elif status in PLANNED:
            a["planned"] += mw
        elif status == "retired" and t & FOSSIL:
            a["retired"] += mw
        if status in OPERATING or status in PLANNED:
            pid = r.get("plant_id") or r.get("native_id")
            p = plants.setdefault(pid, {"name": r.get("name"), "fips": f, "mw": 0.0, "by": Counter(), "status": "planned",
                                        "pt": _point(r), "ev": ["eia-860m", r.get("release_id"), "plants", pid]})
            p["mw"] += mw
            p["by"][sorted(t)[0] if t else "other"] += mw
            if status in OPERATING:
                p["status"] = "operating"
    echo(f"  generators unmatched to a county: {unmatched:,}; technologies: {dict(techs.most_common(14))}")
    for r in _energy_rows("lbnl-interconnection-queues", "proposed_projects", echo):
        f = county_of(r)
        if f in agg and r.get("status") == "active":
            agg[f]["qn"] += 1
            agg[f]["qmw"] += r.get("capacity_mw") or 0
    for r in _energy_rows("usgs-wind-turbines", "wind_turbines", echo):
        f = county_of(r)
        if f in agg:
            agg[f]["wind"] += 1
    for r in _energy_rows("usgs-solar-arrays", "solar_arrays", echo):
        f = county_of(r)
        if f in agg:
            agg[f]["solar"] += r.get("capacity_mw") or 0

    for c in counties:
        a, pop = agg[c.fips], c.data.get("population") or 0
        per = (lambda v: round(v / pop * 1000, 3) if pop else None)
        c.data = {**c.data,
                  "energyCap": round(a["op"], 1), "energyPer1k": per(a["op"]),
                  "cleanShare": round(100 * a["clean"] / a["op"], 1) if a["op"] >= 1 else None,
                  "fossilMW": round(a["fossil"], 1), "plannedMW": round(a["planned"], 1), "plannedPer1k": per(a["planned"]),
                  "retiredMW": round(a["retired"], 1), "queueN": a["qn"], "queueMW": round(a["qmw"], 1),
                  "queuePer1k": per(a["qmw"]), "windTurbines": a["wind"], "solarMW": round(a["solar"], 1)}
    comp = composite(counties, [("cleanShare", .35, True), ("queuePer1k", .25, True),
                                ("plannedPer1k", .20, True), ("retiredMW", .20, True)])
    for c in counties:  # nothing operating, planned or queued: no transition to score
        idle = not (c.data["energyCap"] or c.data["plannedMW"] or c.data["queueMW"])
        c.data = {**c.data, "energyTransition": None if idle else comp.get(c.fips)}

    out = []
    for pid, p in plants.items():
        if p["mw"] < 1 or not p["pt"]:
            continue
        out.append({"id": str(pid), "n": p["name"], "f": p["fips"], "t": p["by"].most_common(1)[0][0], "mw": round(p["mw"], 1),
                    "s": p["status"], "p": [round(p["pt"][0], 4), round(p["pt"][1], 4)], "ev": p["ev"]})
    out.sort(key=lambda x: -x["mw"])
    ENERGY_PLANTS_FILE.write_text(json.dumps({"built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                              "plants": out}, separators=(",", ":")))
    echo(f"  plants >=1 MW saved: {len(out):,}")


# ----------------------------------------------------------------------------- topic: environment
ENV_SITES_FILE = Path(__file__).resolve().parent / "data" / "env_sites.json"
UNHEALTHY = ("Unhealthy for Sensitive Groups Days", "Unhealthy Days", "Very Unhealthy Days", "Hazardous Days")


def _state_rows(path, params, echo, label):
    """All rows of a per-state REST route, states in parallel -> [row]."""
    api = GeoAmCan()

    def one(st):
        return [r for r, _ in api.paginate(path, {**params, "state": st})]
    out = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pool.submit(one, st): st for st in STATES.values()}
        for fut in as_completed(futs):
            try:
                out.extend(fut.result())
            except GeoAmCanError as exc:
                log.warning("%s %s: %s", label, futs[fut], exc)
    echo(f"  {label}: {len(out):,} rows")
    return out


def _county_locator(counties):
    import math
    by_name = {(c.fips[:2], _norm_county(c.name)): c.fips for c in counties}
    st_fips = {v: k for k, v in STATES.items()}
    cents = [(c.fips, c.lat, c.lon) for c in counties if c.lat is not None]

    def locate(st, county, lon=None, lat=None):
        sf = st_fips.get(st)
        f = by_name.get((sf, _norm_county(county))) if sf and county else None
        if f or lon is None or lat is None:
            return f
        cand = [x for x in cents if not sf or x[0].startswith(sf)] or cents
        return min(cand, key=lambda x: (lat - x[1]) ** 2 + ((lon - x[2]) * math.cos(math.radians(lat))) ** 2)[0]
    return locate


def build_environment(counties, echo):
    locate = _county_locator(counties)
    agg = {c.fips: {"aqi": None, "unh": None, "pm": None, "oz": None, "lbs": 0.0, "tri": set(), "pfas": set(),
                    "npl": 0, "sf": 0, "bf": 0, "bfr": 0} for c in counties}
    sites, tri = [], {}
    epa = read_county_rest([c.fips for c in counties], "/v1/environment", {"dataset": "epa"}, echo, "epa")
    for f, rows in epa.items():
        a = agg.get(f)
        if a is None:
            continue
        aqi_years = sorted((r for r in rows if r.get("component") == "aqi"), key=lambda r: str(r.get("period")))
        if aqi_years:
            m = aqi_years[-1]["metrics"]
            a["aqi"] = m.get("Median AQI")
            a["unh"] = sum(m.get(k) or 0 for k in UNHEALTHY)
            a["pm"], a["oz"] = m.get("Days PM2.5"), m.get("Days Ozone")
        for r in rows:
            if r.get("component") == "aqi":
                continue
            m, fl = r.get("metrics") or {}, r.get("flags") or {}
            fac = fl.get("facility")
            if not fac:
                continue
            lbs = m.get("TOTAL RELEASES") or 0
            a["lbs"] += lbs
            a["tri"].add(fac)
            if str(fl.get("PFAS", "")).upper() == "YES":
                a["pfas"].add(fac)
            t = tri.setdefault(fac, {"k": "tri", "n": fl.get("facility_name"), "f": f, "v": 0.0,
                                     "p": [m.get("LONGITUDE"), m.get("LATITUDE")], "ev": ["epa", r.get("period"), "tri", fac]})
            t["v"] += lbs
    for r in _state_rows("/v1/environment/superfund", {"include_geometry": "true"}, echo, "epa-superfund"):
        geo = (r.get("published_geometries") or [{}])[0].get("geometry")
        pt = _point({"geometry": geo}) if geo else None
        sr = r.get("source_record") or {}
        f = locate(r.get("state"), sr.get("county"), *(pt or (None, None)))
        if f not in agg:
            continue
        npl = r.get("npl_status") in ("F", "P")
        agg[f]["sf"] += 1
        agg[f]["npl"] += npl
        if pt:
            sites.append({"k": "npl" if npl else "sf", "n": r.get("name"), "f": f, "v": r.get("npl_status_label"),
                          "p": [round(pt[0], 4), round(pt[1], 4)], "ev": ["epa-superfund", r.get("source_file_id"), "site", r.get("epa_id")]})
    for r in _state_rows("/v1/environment/brownfields", {}, echo, "epa-brownfields"):
        if r.get("component") != "properties":
            continue
        sr = r.get("source_record") or {}
        lon, lat = sr.get("LONGITUDE"), sr.get("LATITUDE")
        f = locate(r.get("state"), sr.get("COUNTY_NAME"), lon, lat)
        if f not in agg:
            continue
        ready = r.get("ready_for_reuse") == "Y"
        agg[f]["bf"] += 1
        agg[f]["bfr"] += ready
        if lon is not None and lat is not None:
            sites.append({"k": "bf", "n": r.get("name"), "f": f, "v": "ready for reuse" if ready else "",
                          "p": [round(lon, 4), round(lat, 4)], "ev": ["epa-brownfields", r.get("source_file_id"), "property", r.get("property_id")]})

    for c in counties:
        a, pop = agg[c.fips], c.data.get("population") or 0
        c.data = {**c.data, "medianAQI": a["aqi"], "unhealthyDays": a["unh"], "pm25Days": a["pm"], "ozoneDays": a["oz"],
                  "toxicLbs": round(a["lbs"]), "toxicLbsPer1k": round(a["lbs"] / pop * 1000, 1) if pop else None,
                  "triFacilities": len(a["tri"]), "pfasFacilities": len(a["pfas"]),
                  "superfundNPL": a["npl"], "superfundAll": a["sf"], "brownfields": a["bf"], "brownfieldsReady": a["bfr"],
                  "brownfieldsPer10k": round(a["bf"] / pop * 10000, 2) if pop else None}
    comp = composite(counties, [("toxicLbsPer1k", .30, True), ("unhealthyDays", .25, True),
                                ("superfundNPL", .25, True), ("brownfieldsPer10k", .20, True)])
    for c in counties:
        c.data = {**c.data, "envBurden": comp.get(c.fips)}
    top_tri = sorted((t for t in tri.values() if t["p"][0] is not None and t["v"] > 0), key=lambda t: -t["v"])[:5000]
    for t in top_tri:
        t["p"] = [round(t["p"][0], 4), round(t["p"][1], 4)]
        t["v"] = round(t["v"])
    ENV_SITES_FILE.write_text(json.dumps({"built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                          "sites": sites + top_tri}, separators=(",", ":")))
    echo(f"  sites saved: {len(sites):,} superfund/brownfield + {len(top_tri):,} TRI facilities")


# ----------------------------------------------------------------------------- topic: education
KID_POOR = [f"B17001_{i:03d}" for i in (*range(4, 10), *range(18, 24))]
KID_OK = [f"B17001_{i:03d}" for i in (*range(33, 39), *range(47, 53))]


def build_education(counties, echo):
    exp = read_state_exports(["acs", "nces-schools"], echo, "education")
    for c in counties:
        e = exp.get(c.fips, {})
        acs, nces = e.get("acs"), e.get("nces-schools") or []
        d = {}
        adults = _get(acs, "B15003", "B15003_001")
        if adults:
            ba = [_get(acs, "B15003", f"B15003_{i:03d}") for i in (22, 23, 24, 25)]
            hs = [_get(acs, "B15003", f"B15003_{i:03d}") for i in range(2, 17)]
            d["bachelorsPlus"] = _ratio(sum(ba), adults) if None not in ba else None
            d["noHSDiploma"] = _ratio(sum(hs), adults) if None not in hs else None
        poor = [_get(acs, "B17001", k) for k in KID_POOR]
        ok = [_get(acs, "B17001", k) for k in KID_OK]
        if None not in poor and None not in ok and sum(poor) + sum(ok):
            d["childPoverty"] = _ratio(sum(poor), sum(poor) + sum(ok))
            d["children"] = sum(poor) + sum(ok)
        sites = {comp: m.get("sites") for comp, _p, m, _ in nces}
        d["publicSchools"] = sites.get("public_k12")
        d["privateSchools"] = sites.get("private_k12")
        d["colleges"] = sites.get("postsecondary") or 0 if nces else None
        d["noCollege"] = (1 if not d["colleges"] else 0) if d["colleges"] is not None else None
        kids = d.get("children")
        d["schoolsPer1kKids"] = _ratio(d["publicSchools"], kids, 1000) if d.get("publicSchools") is not None and kids else None
        c.data = {**c.data, **d}
    gap = composite(counties, [("bachelorsPlus", .30, False), ("noHSDiploma", .20, True), ("childPoverty", .25, True),
                               ("no_internet", .15, True), ("noCollege", .10, True)])
    for c in counties:
        c.data = {**c.data, "eduGap": gap.get(c.fips)}


# ----------------------------------------------------------------------------- topic: resilience
STORM_YEARS = (2021, 2025)


def build_resilience(counties, echo):
    exp = read_state_exports(["fema"], echo, "resilience")
    api = GeoAmCan()
    storms = {}

    def one(sf):
        out = {}
        for r, _ in api.paginate("/v1/environment/storm-events", {"state": sf, "year_start": STORM_YEARS[0],
                                 "year_end": STORM_YEARS[1], "include_geometry": "false"}):
            f = r.get("county_fips")
            if not f:
                continue
            a = out.setdefault(f, {"n": 0, "usd": 0.0, "dead": 0, "hurt": 0})
            a["n"] += 1
            a["usd"] += (r.get("property_damage_usd") or 0) + (r.get("crop_damage_usd") or 0)
            a["dead"] += (r.get("deaths_direct") or 0) + (r.get("deaths_indirect") or 0)
            a["hurt"] += (r.get("injuries_direct") or 0) + (r.get("injuries_indirect") or 0)
        return out
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pool.submit(one, sf): sf for sf in STATES}
        for fut in as_completed(futs):
            try:
                storms.update(fut.result())
            except GeoAmCanError as exc:
                log.warning("storm-events %s: %s", futs[fut], exc)
    echo(f"  storm events: {sum(a['n'] for a in storms.values()):,} county events {STORM_YEARS[0]}-{STORM_YEARS[1]}")
    for c in counties:
        nri = (exp.get(c.fips, {}).get("fema") or [(None, None, {}, None)])[0][2]
        pop = c.data.get("population") or 0
        st = storms.get(c.fips, {"n": 0, "usd": 0.0, "dead": 0, "hurt": 0})
        eal = nri.get("EAL_VALT")
        c.data = {**c.data, "nriRisk": _r(nri.get("RISK_SCORE")), "nriEAL": round(eal) if eal is not None else None,
                  "ealPerCap": round(eal / pop, 1) if eal is not None and pop else None,
                  "nriSoVI": _r(nri.get("SOVI_SCORE")), "nriResilience": _r(nri.get("RESL_SCORE")),
                  "stormEvents5y": st["n"], "stormDamage5y": round(st["usd"]), "stormDeaths5y": st["dead"],
                  "stormInjuries5y": st["hurt"],
                  "stormDamagePerCap": round(st["usd"] / pop, 1) if pop else None}
    risk = composite(counties, [("nriRisk", .30, True), ("ealPerCap", .20, True), ("nriResilience", .20, False),
                                ("stormDamagePerCap", .15, True), ("svi", .15, True)])
    for c in counties:
        c.data = {**c.data, "resilienceRisk": risk.get(c.fips)}


def _r(v, n=1):
    return round(v, n) if isinstance(v, (int, float)) else None


# ----------------------------------------------------------------------------- topic: investment
FED_FY = ("2024-10-01", "2025-09-30")  # federal fiscal year 2025


def build_investment(counties, echo):
    api = GeoAmCan()
    abbr_to_fips = {v: k for k, v in STATES.items()}
    grants, loans = {}, {}

    def fed(st, group):
        out, page = {}, 1
        while True:
            d = api.post("/v1/funding/usaspending/search", {"start_date": FED_FY[0], "end_date": FED_FY[1],
                         "award_group": group, "state": st, "view": "county", "limit": 50, "page": page})
            for r in d.get("data") or []:
                if r.get("code") and r.get("amount") is not None:
                    out[abbr_to_fips[st] + str(r["code"]).zfill(3)] = float(r["amount"])
            if not (d.get("pagination") or {}).get("hasNext") or page >= 100:
                return out
            page += 1
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pool.submit(fed, st, g): (st, g) for st in STATES.values() for g in ("grants", "loans")}
        for fut in as_completed(futs):
            st, g = futs[fut]
            try:
                (grants if g == "grants" else loans).update(fut.result())
            except GeoAmCanError as exc:
                log.warning("usaspending %s %s: %s", st, g, exc)
    echo(f"  USAspending FY2025: grants for {len(grants):,} counties, loans for {len(loans):,}")
    nmtc, oz = {}, {}
    for r in _state_rows("/v1/finance/nmtc-investments", {"level": "project"}, echo, "nmtc-investments"):
        g = str(r.get("geoid") or "")
        if len(g) >= 5 and r.get("qlici_amount_usd"):
            nmtc[g[:5]] = nmtc.get(g[:5], 0.0) + float(r["qlici_amount_usd"])

    def ozs(sf):
        return [r for r, _ in api.paginate("/v1/finance/opportunity-zones-2027", {"state_fips": sf, "include_geometry": "false"})]
    with ThreadPoolExecutor(max_workers=4) as pool:
        for rows in pool.map(ozs, STATES):
            for r in rows:
                f = r.get("county_fips")
                if f:
                    oz[f] = oz.get(f, 0) + 1
    echo(f"  NMTC: {len(nmtc):,} counties · Opportunity Zones 2027: {sum(oz.values()):,} tracts")
    for c in counties:
        pop = c.data.get("population") or 0
        g, l, n = grants.get(c.fips, 0.0), loans.get(c.fips, 0.0), nmtc.get(c.fips, 0.0)
        c.data = {**c.data, "fedGrants": round(g), "fedLoans": round(l), "nmtcInvest": round(n),
                  "investPerCap": round(g / pop) if pop else None, "fedLoansPerCap": round(l / pop) if pop else None,
                  "nmtcPerCap": round(n / pop, 1) if pop else None, "ozTracts2027": oz.get(c.fips, 0)}
    gap = composite(counties, [("econDistress", .25, True), ("svi", .15, True), ("shortage", .15, True),
                               ("investPerCap", .30, False), ("nmtcPerCap", .15, False)])
    for c in counties:
        c.data = {**c.data, "investGap": gap.get(c.fips)}


TOPICS = {
    "economy": {"build": build_economy, "requires": [],
                "columns": ["econDistress", "unemployment", "jobGrowth", "income", "pc_income", "poverty_acs",
                            "pop_change", "jobs", "avg_pay"],
                "sources": {"acs": "ACS 5-year 2020-2024 (B19013 median household income, B17001 poverty)",
                            "bea": "BEA CAINC1 per-capita personal income (latest year)",
                            "laus": "BLS Local Area Unemployment Statistics, annual averages 2020-2025",
                            "bls": "BLS QCEW, all ownerships, latest annual average employment and change"}},
    "housing": {"build": build_housing, "requires": ["economy"],
                "columns": ["housingPressure", "housingBurden", "rentToIncome", "homeValue", "medianRent",
                            "hpiGrowth5", "permitsPer1k", "vacancy", "renterShare"],
                "sources": {"housing": "ACS 5-year 2020-2024 housing tables (B25070, B25077, B25064, B25002, B25003)",
                            "fhfa-hpi": "FHFA annual county house price index (base 2000)",
                            "permits": "Census Building Permits Survey, units authorized (latest year)",
                            }},
    "energy": {"build": build_energy, "requires": [],
               "columns": ["energyTransition", "cleanShare", "energyCap", "energyPer1k", "fossilMW", "plannedMW",
                           "retiredMW", "queueN", "queueMW", "windTurbines", "solarMW"],
               "sources": {"eia-860m": "EIA-860M monthly generator inventory, October 2026 preliminary (release 450)",
                           "lbnl-interconnection-queues": "LBNL interconnection queue requests through 2025-12-31 (release 453)",
                           "usgs-wind-turbines": "USGS U.S. Wind Turbine Database, 2026-09-28 (release 452)",
                           "usgs-solar-arrays": "USGS large-scale solar array footprints, 2026-04-14 (release 456)"}},
    "environment": {"build": build_environment, "requires": [],
                    "columns": ["envBurden", "medianAQI", "unhealthyDays", "pm25Days", "ozoneDays", "toxicLbs",
                                "toxicLbsPer1k", "triFacilities", "pfasFacilities", "superfundNPL", "superfundAll",
                                "brownfields", "brownfieldsReady"],
                    "sources": {"epa": "EPA AirData 2025 county AQI and Toxics Release Inventory 2024",
                                "epa-superfund": "EPA Superfund NPL/SAA inventory, 2026-11-21",
                                "epa-brownfields": "EPA Brownfields ACRES properties, 2026-11-19"}},
    "education": {"build": build_education, "requires": [],
                  "columns": ["eduGap", "bachelorsPlus", "noHSDiploma", "childPoverty", "publicSchools",
                              "privateSchools", "colleges", "schoolsPer1kKids"],
                  "sources": {"acs": "ACS 5-year 2020-2024 (B15003 educational attainment, B17001 poverty by age)",
                              "nces-schools": "NCES public K-12 2024-25, private K-12 2023-24, postsecondary 2025-26 sites",
                              "svi": "CDC SVI 2022 share of households without internet"}},
    "resilience": {"build": build_resilience, "requires": [],
                   "columns": ["resilienceRisk", "nriRisk", "nriEAL", "ealPerCap", "nriSoVI", "nriResilience",
                               "stormEvents5y", "stormDamage5y", "stormDeaths5y", "stormDamagePerCap"],
                   "sources": {"fema": "FEMA National Risk Index, December 2025 v1.20.0 (county)",
                               "noaa-storm-events": "NOAA Storm Events 2021-2025 county reports (property + crop damage, deaths)"}},
    "investment": {"build": build_investment, "requires": ["economy"],
                   "columns": ["investGap", "investPerCap", "fedGrants", "fedLoans", "fedLoansPerCap", "nmtcInvest",
                               "nmtcPerCap", "ozTracts2027"],
                   "sources": {"usaspending": "USAspending federal grants and loans by place of performance, FY2025",
                               "nmtc-investments": "CDFI Fund New Markets Tax Credit project investments FY2003-2023",
                               "opportunity-zones-2027": "Opportunity Zones 2.0 designated tracts, 2027-2036"}},
}

FORMULAS = {
    "econDistress": "Economic distress index 0-100 (verybiggis composite): national percentile ranks, weighted 25% "
                    "unemployment rate (LAUS latest annual), 25% low per-capita personal income (BEA), 20% poverty "
                    "rate (ACS 2020-2024), 15% one-year job decline (QCEW), 15% population decline 2020-2025 "
                    "(Census estimates). Higher = more distress.",
    "housingPressure": "Housing pressure index 0-100 (verybiggis composite): national percentile ranks, weighted 35% "
                       "share of renters paying 30%+ of income, 25% rent-to-income (12 x median gross rent / median "
                       "household income), 20% five-year house price growth (FHFA), 20% few new homes permitted per "
                       "1,000 residents. Higher = more pressure.",
    "unemployment": "BLS LAUS annual average unemployment rate, latest year.",
    "jobGrowth": "BLS QCEW change in average annual employment vs the prior year, all ownerships (%).",
    "income": "ACS 2020-2024 median household income (B19013), dollars.",
    "housingBurden": "ACS 2020-2024 share of renter households paying 30% or more of income on gross rent (B25070).",
    "homeValue": "ACS 2020-2024 median value of owner-occupied homes (B25077), dollars.",
    "hpiGrowth5": "FHFA county house price index, change over the latest five years (%).",
    "permitsPer1k": "Census Building Permits Survey housing units authorized in the latest year per 1,000 residents.",
    "energyTransition": "Energy transition index 0-100 (verybiggis composite): national percentile ranks, weighted 35% "
                        "clean share of operating capacity (solar, wind, hydro, geothermal, nuclear, storage; EIA-860M), "
                        "25% active interconnection-queue MW per 1,000 residents (LBNL), 20% planned new capacity per "
                        "1,000 residents (EIA-860M planned units), 20% retired fossil capacity (EIA-860M). Higher = "
                        "faster transition.",
    "cleanShare": "Share of operating generating capacity (MW) from solar, wind, hydro, geothermal, nuclear and storage (EIA-860M).",
    "energyPer1k": "Operating generating capacity (MW) per 1,000 residents (EIA-860M, ACS population).",
    "queueMW": "MW requested by active interconnection-queue projects in the county (LBNL, through 2025).",
    "envBurden": "Environmental burden index 0-100 (verybiggis composite): national percentile ranks, weighted 30% "
                 "TRI 2024 toxic releases (pounds) per 1,000 residents, 25% unhealthy air-quality days (EPA AirData 2025, "
                 "monitored counties only), 25% Superfund NPL sites (final or proposed), 20% EPA brownfield properties per "
                 "10,000 residents. Higher = heavier burden.",
    "unhealthyDays": "Days in 2025 with AQI unhealthy for sensitive groups or worse (EPA AirData; monitored counties).",
    "toxicLbsPer1k": "Pounds of toxic chemicals released in 2024 by TRI-reporting facilities, per 1,000 residents.",
    "superfundNPL": "EPA Superfund sites on (or proposed for) the National Priorities List in the county.",
    "brownfields": "EPA ACRES brownfield properties in the county (assessed or cleaned up with EPA grants).",
    "eduGap": "Education opportunity gap index 0-100 (verybiggis composite): national percentile ranks, weighted 30% "
              "low share of adults 25+ with a bachelor's degree, 20% adults without a high-school diploma (ACS B15003), "
              "25% child poverty (ACS B17001, under 18), 15% households without internet (CDC SVI), 10% no college or "
              "postsecondary campus in the county (NCES). Higher = wider gap.",
    "bachelorsPlus": "Share of adults 25+ with a bachelor's degree or higher (ACS 2020-2024, B15003).",
    "noHSDiploma": "Share of adults 25+ without a high-school diploma or equivalent (ACS 2020-2024, B15003).",
    "childPoverty": "Share of children under 18 below the poverty line (ACS 2020-2024, B17001).",
    "colleges": "NCES postsecondary institutions located in the county (2025-26).",
    "resilienceRisk": "Climate & disaster risk index 0-100 (verybiggis composite): national percentile ranks, weighted "
                      "30% FEMA National Risk Index score, 20% expected annual loss per resident (NRI), 20% low FEMA "
                      "community resilience score, 15% NOAA storm property + crop damage 2021-2025 per resident, 15% "
                      "CDC social vulnerability. Higher = more risk with less capacity to recover.",
    "nriRisk": "FEMA National Risk Index composite risk score 0-100 (national percentile, December 2025).",
    "ealPerCap": "FEMA NRI expected annual loss from 18 natural hazards (buildings, agriculture, population equivalence) per resident, $.",
    "nriResilience": "FEMA NRI community resilience score 0-100 (HVRI BRIC; higher = more resilient).",
    "stormDamage5y": "NOAA Storm Events reported property + crop damage 2021-2025 (nominal $; county-coded events only).",
    "investGap": "Public investment gap index 0-100 (verybiggis composite): national percentile ranks, weighted 25% "
                 "economic distress, 15% CDC social vulnerability, 15% healthcare access gap (need) and 30% low federal "
                 "grant dollars per resident (USAspending FY2025, place of performance), 15% low New Markets Tax Credit "
                 "investment per resident (2003-2023). Higher = high need, little investment. Note: state agencies often "
                 "report grants at the capital, which inflates state-capital counties.",
    "investPerCap": "Federal grant obligations FY2025 per resident by place of performance (USAspending), $.",
    "nmtcPerCap": "New Markets Tax Credit qualified investment 2003-2023 per resident (CDFI Fund), $.",
    "ozTracts2027": "Census tracts designated Opportunity Zones for 2027-2036 (Opportunity Zones 2.0).",
}


def build_topic(name, echo=print):
    spec = TOPICS[name]
    snap = latest_snapshot()
    counties = CountyHealth.query.filter_by(snapshot_id=snap.id).all()
    for req in spec["requires"]:
        if not any(c.data.get(TOPICS[req]["columns"][0]) is not None for c in counties):
            raise RuntimeError(f"Build '{req}' first")
    echo(f"Snapshot {snap.id}: building {name} for {len(counties):,} counties")
    spec["build"](counties, echo)
    present = {col: sum(1 for c in counties if c.data.get(col) is not None) for col in spec["columns"]}
    echo("  non-null: " + ", ".join(f"{k} {v:,}" for k, v in present.items()))
    topics = dict((snap.sources or {}).get("topics") or {})
    topics[name] = {"built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "sources": spec["sources"], "formulas": {k: v for k, v in FORMULAS.items() if k in spec["columns"]},
                    "coverage": present}
    snap.sources = {**(snap.sources or {}), "topics": topics,
                    "formulas": {**((snap.sources or {}).get("formulas") or {}), **FORMULAS}}
    db.session.commit()
    echo(f"{name} saved.")
