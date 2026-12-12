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
                geo = r.get("geographic_resolution") or r.get("geo_type")
                if geo != "county":
                    continue
                if "metrics" in r:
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
