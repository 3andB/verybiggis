"""Yearly county population series for the map timeline.

  flask build-health-series            (attaches series to the latest ready snapshot)

Observed points only; the browser interpolates between them and labels 2026+ as a projection.
  pop:   Census 2010 and 2020 counts (HRSA AHRF cens_popn_10 / _20) and Census Population
         Estimates Vintage 2025, July 1 2020-2025 (GeoAmCan context export, dataset "population").
  pop65: Census 2010 and 2020 counts of residents 65+ (AHRF popn_ge65_10 / _20) and Census
         estimates of residents 65+ for 2022 and 2023 (AHRF popn_est_ge65_22 / _23).
"""
import csv
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from extensions import db
from geoamcan_client import GeoAmCan, GeoAmCanError
from geoamcan_export import run_export
from health_context import STATES, _num, latest_snapshot
from models import CountyHealth

AHRF_SERIES = {"pop": {"2010": "cens_popn_10", "2020": "cens_popn_20"},
               "pop65": {"2010": "popn_ge65_10", "2020": "popn_ge65_20",
                         "2022": "popn_est_ge65_22", "2023": "popn_est_ge65_23"}}

SOURCES = {
    "pop": "Census 2010 & 2020 counts (HRSA AHRF 2024-25); Census Population Estimates Vintage 2025, "
           "July 1 2020-2025 (via GeoAmCan context export)",
    "pop65": "Census 2010 & 2020 counts and Census 65+ estimates 2022-2023 (HRSA AHRF 2024-25)",
    "projection": "2026-2030: each county's 2020-2025 average annual population change and 2020-2023 trend in "
                  "the 65+ share, continued forward. A simple trend line, not an official projection.",
}


def _ahrf_series(fips_list, echo):
    api = GeoAmCan()
    out = {}

    def one(fips):
        page = api.get("/v1/health/ahrf", {"geo_type": "county", "geoid": fips, "limit": 1})
        data = page.get("data") or []
        rec = data[0]["source_record"] if data else {}
        return fips, {k: {y: _num(rec.get(f)) for y, f in m.items()} for k, m in AHRF_SERIES.items()}

    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(one, f) for f in fips_list]
        for i, fut in enumerate(as_completed(futures), 1):
            try:
                fips, rec = fut.result()
                out[fips] = rec
            except GeoAmCanError as exc:
                echo(f"  AHRF failure: {exc}")
            if i % 500 == 0:
                echo(f"  AHRF {i:,}/{len(fips_list):,}")
    return out


def _pep_series(echo):
    """Annual county population estimates, one export per state (a national export is budget-limited)."""
    csv.field_size_limit(10 ** 9)
    out, release = {}, None
    for st in STATES:
        sel = {"country": "US", "area": {"type": "state", "geoid": st}, "resolution": "county",
               "datasets": ["population"], "topic": "County population estimates by year",
               "max_tokens": 3500000, "format": "compact", "compression": "zip"}
        row = run_export(sel, area_key=f"state:{st}:population")
        outcome = next((d for d in row.manifest["datasets"] if d["identifier"] == "population"), {})
        release = release or outcome.get("release")
        if outcome.get("status") == "budget_limited":
            echo(f"  PEP {STATES[st]}: budget limited, partial")
        tsv = Path(row.local_dir) / "context" / "population.tsv"
        if not tsv.exists():
            echo(f"  PEP {STATES[st]}: no table ({outcome.get('status')})")
            continue
        n = 0
        for r in csv.DictReader(tsv.open(), delimiter="\t"):
            if r["geographic_resolution"] != "county":
                continue
            v = json.loads(r["metrics"] or "{}").get("popestimate")
            if v is not None:
                out.setdefault(r["geoid"], {})[r["period"][:4]] = v
                n += 1
        echo(f"  PEP {STATES[st]}: {n} county-years")
    return out, release


def build_series(echo=print):
    snap = latest_snapshot()
    if not snap:
        raise RuntimeError("No ready snapshot")
    counties = CountyHealth.query.filter_by(snapshot_id=snap.id).all()
    fips_list = [c.fips for c in counties]
    echo(f"Snapshot {snap.id}: series for {len(fips_list):,} counties")
    pep, release = _pep_series(echo)
    echo(f"  PEP counties: {len(pep):,} (release {release})")
    ahrf = _ahrf_series(fips_list, echo)
    echo(f"  AHRF counties: {len(ahrf):,}")
    for c in counties:
        a = ahrf.get(c.fips, {})
        pop = {y: v for y, v in (a.get("pop") or {}).items() if v}
        pop.update({y: v for y, v in (pep.get(c.fips) or {}).items() if v})
        pop65 = {y: v for y, v in (a.get("pop65") or {}).items() if v}
        c.data = {**c.data, "series": {"pop": dict(sorted(pop.items())), "pop65": dict(sorted(pop65.items()))}}
    snap.sources = {**(snap.sources or {}), "series": {**SOURCES, "pep_release": release}}
    db.session.commit()
    echo("Series saved.")
