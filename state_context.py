"""State Intelligence Study packages: one state's complete evidence for one category, as compact tables.

A package is the text SubQ Savant reads in a single request. It holds, for one state and one category:
  * methodology and provenance (dataset releases, attribution, the source's own limitations),
  * the state's county baseline from the national snapshot (so state and national numbers agree),
  * every record of every dataset the category uses, at its native resolution (tract, county, ZIP, site),
    flattened to CSV with constant columns lifted into the table header,
  * a few documented reductions for very large raw sets (traffic sections, agriculture census domains,
    storm events, SBA loans, bridge inventory fields, AHRF fields): each is listed in coverage.reductions.

Budget: the 4M-token window minus the output reserve and instructions. When a package does not fit, the
category's complementary datasets are dropped first, then long time series keep their latest periods; every
step is recorded in coverage.narrowed and shown with the study. Rows are never silently truncated.

Missing values are written as empty cells (never 0); the legend says so.
"""
import csv
import io
import json
import os
import re
from collections import defaultdict
from pathlib import Path

from health_context import STATES as FIPS_USPS
from research_context import chars_per_token

WINDOW = int(os.environ.get("SUBQ_CONTEXT_WINDOW", "4000000"))
OUT_RESERVE = int(os.environ.get("SUBQ_STATE_MAX_TOKENS", "100000"))
INSTR_RESERVE = 12_000
BUDGET = int((WINDOW - OUT_RESERVE - INSTR_RESERVE) * 0.95)
# A provider allocation smaller than the window (SubQ Build tier currently enforces 1M concurrent input tokens
# for Savant, below its documented 10M) caps one request below the window. SUBQ_STATE_BUDGET sets that cap;
# the narrowing it forces is recorded in each package and shown with the study.
ALLOC_BUDGET = int(os.environ.get("SUBQ_STATE_BUDGET") or 0)
ALLOC_NOTE = os.environ.get("SUBQ_STATE_BUDGET_NOTE") or ""
ALLOC_MAX = int(os.environ.get("SUBQ_STATE_BUDGET_MAX") or 0)
if ALLOC_BUDGET:
    BUDGET = min(BUDGET, ALLOC_BUDGET)

# name, lead question, primary datasets, complementary datasets (dropped first when narrowing).
STUDIES = {
    "healthcare": ("Healthcare Access",
                   "Where is population growth or need outpacing healthcare infrastructure and workforce?",
                   ["hrsa-ahrf", "hrsa-hpsa", "hrsa-muap", "cms-care-facilities", "samhsa-treatment-facilities",
                    "hrsa-health-centers", "cdc-places", "acs-insurance"],
                   ["cdc-svi", "acs-detailed:B01001,B17001", "irs-migration", "laus"]),
    "housing": ("Housing and Affordability",
                "Which communities face overlapping affordability pressure, supply shortfalls and hazards?",
                ["hud-safmr", "hud-lihtc", "fhfa-hpi", "permits",
                 "acs-detailed:B25070,B25091,B25003,B25002,B25077,B25064,B19013"],
                ["irs-migration", "laus", "usfs-wildfire", "cdc-svi"]),
    "economy": ("Economic Opportunity",
                "Where is economic growth emerging, who is left out, and where is capital flowing?",
                ["bea", "laus", "sba-foia", "irs-migration", "census-bfs", "cbp"],
                ["acs-detailed:B19013,B17001,B23025", "bls-oews", "treasury-cdfi"]),
    "resilience": ("Environmental Resilience",
                   "Which communities face compounding hazards with the least capacity to recover?",
                   ["usfs-wildfire", "fema", "noaa-storm-events", "epa-superfund", "epa-brownfields"],
                   ["cdc-svi", "acs-detailed:B25003,B17001,B01001", "cms-care-facilities"]),
    "workforce": ("Education and Workforce",
                  "Where do workforce shortages coincide with emerging opportunity, and where are education gaps widest?",
                  ["nces-schools", "census-saipe", "bls-oews", "lodes"],
                  ["acs-detailed:B15003,B23025,B28002", "laus", "census-bfs"]),
    "transport": ("Transportation and Energy",
                  "Where is growth outpacing transportation and energy infrastructure?",
                  ["afdc-ev", "bts-ntad", "eia-utilities", "fhwa-aadt"],
                  ["acs-detailed:B08201,B08303", "lodes", "bea", "irs-migration"]),
    "food": ("Food Security",
             "Which rural communities face simultaneous food access, healthcare and employment challenges?",
             ["usda-sram", "usda-ag-census", "cdc-svi"],
             ["cdc-places", "hrsa-hpsa", "laus", "acs-detailed:B17001,B08201"]),
    "investment": ("Community Investment",
                   "Which underserved communities may benefit from relevant public funding programs?",
                   ["nmtc-eligibility", "opportunity-zones", "treasury-cdfi", "grants-gov-opportunities"],
                   ["cdc-svi", "acs-detailed:B17001,B19013", "sba-foia", "hud-lihtc", "epa-brownfields"]),
}

SKIP = {"source_record", "source_attributes", "geometry", "location", "enrichment", "dimensions", "lenders",
        "metric_definitions", "margins_of_error", "_clip_note"}
TEXT_MAX = 160
_NUMERIC = re.compile(r"-?\d+(\.\d+)?")
# Identifier columns a citation may use for a row: place codes and the sources' own facility/site ids.
ID_KEYS = ("geoid", "county_geoid", "county", "county_fips", "place", "zip", "borrower_zip", "native_id", "ccn",
           "epa_id", "site_id", "source_id", "feature_id", "ncessch", "station_id", "id", "name", "area_code",
           "postal_code", "postal", "provider_id", "event_id", "origin", "destination")


# ---------- reading ----------

def _path(fips, key):
    from state_evidence import STATE_DIR
    return STATE_DIR / fips / f"{key.replace(':', '__')}.ndjson"


def _complete(fips, key):
    from models import StateEvidence
    row = StateEvidence.query.filter_by(state=fips, dataset=key).first()
    return bool(row and row.status == "complete" and _path(fips, key).exists())


def _records(fips, key):
    """List of a dataset's stored records, or None unless its pull completed."""
    if not _complete(fips, key):
        return None
    with open(_path(fips, key), encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def evidence_status(fips):
    from models import StateEvidence
    rows = {r.dataset: r for r in StateEvidence.query.filter(StateEvidence.state.in_([fips, "00"]))}
    return rows


# ---------- flattening ----------

def _scalar(v):
    return v is None or isinstance(v, (str, int, float, bool))


def flat(r):
    out = {}
    for k, v in r.items():
        if k in SKIP:
            continue
        if _scalar(v):
            out[k] = v
        elif isinstance(v, dict) and k in ("attributes", "metrics", "location_summary"):
            for k2, v2 in v.items():
                if k2 not in SKIP and _scalar(v2):
                    out[k2 if k2 not in out else f"{k}.{k2}"] = v2
        elif isinstance(v, dict) and k == "flags":
            for k2, v2 in v.items():
                if _scalar(v2) and v2 not in (None, "", False):
                    out[f"flag.{k2}"] = v2
    return out


def _cell(v):
    if v is None or v == "":
        return ""
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, float):
        return f"{v:.6g}"
    s = str(v).replace("\n", " ").strip()
    return s if len(s) <= TEXT_MAX else s[:TEXT_MAX - 1] + "…"


def table(rows, title, note=""):
    """rows: list of flat dicts -> (text, n_rows). Constant columns go to the header; all-empty columns are listed."""
    if not rows:
        return f"### {title}\n(no records)\n", 0
    cols = []
    seen = set()
    for r in rows:
        for k in r:
            if k not in seen:
                seen.add(k)
                cols.append(k)
    const, empty, keep = {}, [], []
    for c in cols:
        vals = {_cell(r.get(c)) for r in rows}
        if vals == {""}:
            empty.append(c)
        elif len(vals) == 1 and len(rows) > 1 and "" not in vals:
            const[c] = next(iter(vals))
        else:
            keep.append(c)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(keep)
    for r in rows:
        w.writerow([_cell(r.get(c)) for c in keep])
    head = f"### {title} ({len(rows):,} rows)\n"
    if note:
        head += note.strip() + "\n"
    if const:
        head += "Same for every row: " + "; ".join(f"{k}={v}" for k, v in const.items()) + "\n"
    if empty:
        head += "Columns with no published values here: " + ", ".join(empty[:40]) + "\n"
    return head + buf.getvalue(), len(rows)


# ---------- dataset-specific shaping (documented reductions) ----------

AHRF_KEEP = re.compile(r"(?i)^(phys|md_|do_|nurs|np_|pa_|dent|psych|pharm|hosp|.*beds|snf|hha|hospc|fqhc|rhc|"
                       r"hpsa|medcr|medcd|.*unins|popn|pop_|.*pov|vet|death|birth|emerg|er_|amb|mntl|ment|rucc|"
                       r"urban|rural|lth|sth|stgh|cah|.*_pc_|.*prim|ob|ped|surg|gen_|fam|intern|.*cbsa|"
                       r".*inc|.*unemp|hhld|.*65)")


def _ahrf(recs):
    out, kept = [], set()
    for r in recs:
        src = r.get("source_record") or {}
        latest = {}
        for k, v in src.items():
            if not AHRF_KEEP.match(k):
                continue
            m = re.match(r"^(.*)_(\d{2})$", k)
            base, yr = (m.group(1), int(m.group(2))) if m else (k, -1)
            if base not in latest or yr > latest[base][0]:
                latest[base] = (yr, k, v)
        row = {"geo_type": r.get("geo_type"), "geoid": r.get("geoid"), "period": r.get("period")}
        for base, (yr, k, v) in sorted(latest.items()):
            row[k] = v
            kept.add(k)
        out.append(row)
    return [("AHRF county health resources (latest year of each health-workforce, facility, coverage and "
             "population field; field suffix = 2-digit year)", out)], \
        f"AHRF: {len(kept)} health-related fields kept (latest year of each) of ~4,300 source fields"


def _aadt(recs):
    by = defaultdict(lambda: {"sections": 0, "miles": 0.0, "vmt": 0.0, "max_aadt": 0, "blank": 0})
    top = []
    for r in recs:
        a = r.get("attributes") or {}
        key = (r.get("county_geoid"), a.get("f_system"), r.get("year"))
        g = by[key]
        g["sections"] += 1
        ln = a.get("section_length") or 0
        g["miles"] += ln
        if r.get("aadt") is None:
            g["blank"] += 1
        else:
            g["vmt"] += ln * r["aadt"]
            g["max_aadt"] = max(g["max_aadt"], r["aadt"])
            top.append((r["aadt"], r.get("county_geoid"), a.get("route_name"), a.get("f_system"), r.get("year")))
    rows = [{"county": k[0], "functional_system": k[1], "year": k[2], "sections": g["sections"],
             "miles": round(g["miles"], 1), "vehicle_miles_per_day": round(g["vmt"]),
             "length_weighted_mean_aadt": round(g["vmt"] / g["miles"]) if g["miles"] else None,
             "max_aadt": g["max_aadt"] or None, "sections_without_aadt": g["blank"]} for k, g in sorted(by.items(), key=lambda x: str(x[0]))]
    top.sort(key=lambda t: t[0], reverse=True)
    tops = [{"aadt": t[0], "county": t[1], "route": t[2], "functional_system": t[3], "year": t[4]} for t in top[:300]]
    return [("FHWA traffic by county x functional system (1=Interstate ... 7=local)", rows),
            ("FHWA busiest 300 road sections by AADT", tops)], \
        f"FHWA AADT: {len(recs):,} road sections summarised by county x functional system, plus the 300 busiest sections"


def _ag(recs):
    keep = [r for r in recs if (r.get("domain") or "").upper() == "TOTAL"]
    rows = [{"geo_level": r.get("geo_level"), "county_fips": r.get("county_fips"), "geography": r.get("geography_name"),
             "year": r.get("year"), "commodity": r.get("commodity"), "item": r.get("description"),
             "unit": r.get("unit"), "value": r.get("value"), "value_flag": r.get("value_flag"),
             "cv_percent": r.get("cv_percent")} for r in keep]
    return [("USDA Census of Agriculture (domain = TOTAL items)", rows)], \
        f"USDA ag census: {len(keep):,} TOTAL-domain items kept of {len(recs):,} rows (domain breakdowns by size, NAICS, operator omitted)"


def _storms(recs):
    by = defaultdict(lambda: [0, 0, 0, 0.0, 0.0])
    for r in recs:
        place = r.get("county_fips") or f"zone:{r.get('cz_code')}:{r.get('cz_name')}"
        g = by[(place, r.get("event_type"), r.get("year"))]
        g[0] += 1
        g[1] += (r.get("deaths_direct") or 0) + (r.get("deaths_indirect") or 0)
        g[2] += (r.get("injuries_direct") or 0) + (r.get("injuries_indirect") or 0)
        g[3] += r.get("property_damage_usd") or 0
        g[4] += r.get("crop_damage_usd") or 0
    rows = [{"place": k[0], "event_type": k[1], "year": k[2], "events": g[0], "deaths": g[1], "injuries": g[2],
             "property_damage_usd": round(g[3]), "crop_damage_usd": round(g[4])} for k, g in sorted(by.items(), key=lambda x: str(x[0]))]
    return [("NOAA storm events by county (or forecast zone) x type x year", rows)], \
        f"NOAA storms: {len(recs):,} events summed by place x event type x year (zone events are forecast zones, not counties)"


def _sba(recs):
    by = defaultdict(lambda: [0, 0.0, 0.0])
    for r in recs:
        g = by[(r.get("borrower_zip"), r.get("borrower_city"), r.get("program"), r.get("approval_fy"),
                str(r.get("naics") or "")[:2])]
        g[0] += 1
        g[1] += r.get("gross_approval_usd") or 0
        g[2] += r.get("guaranteed_approval_usd") or 0
    rows = [{"zip": k[0], "city": k[1], "program": k[2], "fiscal_year": k[3], "naics2": k[4], "loans": g[0],
             "gross_usd": round(g[1]), "guaranteed_usd": round(g[2])} for k, g in sorted(by.items(), key=lambda x: str(x[0]))]
    return [("SBA 7(a) and 504 loans by borrower ZIP x program x fiscal year x NAICS sector", rows)], \
        f"SBA: {len(recs):,} loans summed by ZIP x program x year x sector (no individual borrowers)"


BRIDGE = re.compile(r"(?i)(county|year_built|adt_029|deck_cond|superstructure|substructure|culvert|lowest_rating|"
                    r"bridge_condition|structural_eval|operating_rating|detour|lat_016|long_017|owner_022|"
                    r"functional_class|scour|percent_adt_truck)")


def _ntad(recs):
    parts = defaultdict(list)
    for r in recs:
        p = r.get("_part") or r.get("layer")
        row = flat(r)
        sa = r.get("source_attributes") or {}
        if p == "bridges":
            row.update({k: v for k, v in sa.items() if BRIDGE.search(k) and _scalar(v)})
        elif p in ("airports",):
            row.update({k: v for k, v in sa.items() if _scalar(v) and re.search(r"(?i)county|use|type|fac|enplan|based|ops|city", k)})
        parts[p].append(row)
    return [(f"BTS NTAD {p}", rows) for p, rows in parts.items()], \
        "NTAD: bridges keep condition, traffic, age and location fields of the National Bridge Inventory (of 128)"


_split_lock = __import__("threading").Lock()


def _acs_state_file(fips):
    """Per-state slice of the national ACS pull, written once in a single streaming pass over all states."""
    from state_evidence import STATE_DIR
    from models import StateEvidence
    nat = _path("00", "acs-detailed")
    row = StateEvidence.query.filter_by(state="00", dataset="acs-detailed").first()
    if not row or row.status != "complete" or not nat.exists():
        return None
    out = STATE_DIR / fips / f"acs-detailed.{row.sha256[:12]}.ndjson"
    with _split_lock:
        if not out.exists():
            files = {}
            with open(nat, encoding="utf-8") as f:
                for line in f:
                    i = line.find('"native_id":"')
                    if i < 0:
                        continue
                    nid = line[i + 13:i + 13 + 30]
                    st = nid.split("US", 1)[1][:2] if "US" in nid else None
                    if not st:
                        continue
                    if st not in files:
                        d = STATE_DIR / st
                        d.mkdir(parents=True, exist_ok=True)
                        files[st] = open(d / f"acs-detailed.{row.sha256[:12]}.ndjson.tmp", "w", encoding="utf-8")
                    files[st].write(line)
            for st, fh in files.items():
                fh.close()
                Path(fh.name).replace(Path(fh.name[:-4]))
            if not out.exists():
                out.write_text("", encoding="utf-8")
    return out


def _acs(fips, spec):
    """acs-detailed:B25070,B19013 -> this state's county and tract rows of those tables."""
    tables = set(spec.split(":", 1)[1].split(","))
    path = _acs_state_file(fips)
    if path is None:
        return None
    rows = defaultdict(list)
    with open(path, encoding="utf-8") as f:
        for line in f:
            r = json.loads(line)
            if r.get("table") not in tables:
                continue
            nid = r.get("native_id") or ""
            row = {"native_id": nid, "geoid": nid.split("US", 1)[1]}
            row.update(r.get("metrics") or {})
            for k, v in (r.get("margins_of_error") or {}).items():
                row[f"{k}_moe"] = v
            rows[(r["table"], "county" if nid.startswith("05") else "tract")].append(row)
    return [(f"ACS 5-year {t} ({lvl})", rs) for (t, lvl), rs in sorted(rows.items())]


SHAPERS = {"hrsa-ahrf": _ahrf, "fhwa-aadt": _aadt, "usda-ag-census": _ag, "noaa-storm-events": _storms,
           "sba-foia": _sba, "bts-ntad": _ntad}


def dataset_tables(fips, key):
    """-> (tables [(title, rows)], reduction note or None, source meta) or None if not pulled."""
    from models import StateEvidence
    if key.startswith("acs-detailed:"):
        t = _acs(fips, key)
        return (t, None, _meta("00", "acs-detailed")) if t is not None else None
    src_state = "00" if key == "grants-gov-opportunities" else fips
    recs = _records(src_state, key)
    if recs is None:
        return None
    recs = list(recs)
    if key in SHAPERS:
        tables, note = SHAPERS[key](recs)
        return tables, note, _meta(src_state, key)
    parts = defaultdict(list)
    for r in recs:
        parts[r.get("_part") or r.get("geographic_resolution") or r.get("geo_type") or ""].append(flat(r))
    return [(f"{key}{' ' + p if p else ''}", rows) for p, rows in parts.items()], None, _meta(src_state, key)


def _meta(state, key):
    from models import StateEvidence
    row = StateEvidence.query.filter_by(state=state, dataset=key).first()
    if not row:
        return {}
    m = row.meta or {}
    snap = m.get("snapshot") or {}
    rel = sorted({v.get("release") for v in snap.values() if isinstance(v, dict) and v.get("release")})
    attr = m.get("source_attribution") or {}
    lim = m.get("limitations") or m.get("coverage_limitations") or []
    return {"release": "; ".join(rel)[:300], "attribution": "; ".join(f"{v}" for v in attr.values())[:300]
            if isinstance(attr, dict) else str(attr)[:300],
            "limitations": [str(x)[:300] for x in (lim if isinstance(lim, list) else [lim])][:4],
            "note": m.get("note") or m.get("method") or "", "status": row.status, "records": row.records,
            "sha256": row.sha256}


# ---------- package ----------

def _tokens(text_):
    return int(len(text_) / chars_per_token())


def _baseline(fips):
    from research_context import county_rows_csv
    from health_context import latest_snapshot
    from state_dedicated import counties
    snap = latest_snapshot()
    county_fips = counties(fips)
    return county_rows_csv(snap.id, county_fips), len(county_fips), snap.id


FINE_LEVELS = ("block_group", "county_subdivision", "place", "zcta", "postal_zip")
# Last narrowing step for very large states: one overlapping ACS table per level, disclosed. Both tables stay at county level.
ONE_COMPONENT = {"acs-insurance tract": ("B27010", "acs-insurance tract level: kept B27010 (coverage type by age, incl. uninsured); B27001 kept at county level")}


def build_package(fips, category, *, drop=(), recent_only=False, coarse=False, latest_only=False, county_only=False):
    """Assemble one study package. Returns dict(text, est_tokens, records, datasets, coverage, index)."""
    name, question, primary, comp = STUDIES[category]
    state = FIPS_USPS[fips]
    keys = [k for k in primary + comp if k not in drop]
    sections, coverage, index = [], [], {}
    reductions, total_rows, narrowed_levels = [], 0, []
    for key in keys:
        got = dataset_tables(fips, key)
        base = key.split(":")[0]
        role = "primary" if key in primary else "complementary"
        if got is None:
            coverage.append({"dataset": key, "role": role, "status": "not pulled", "records": 0})
            continue
        tables, note, meta = got
        if note:
            reductions.append(note)
        if coarse and any(t.endswith((" tract", " county")) for t, _ in tables):
            fine = [t for t, _ in tables if t.endswith(tuple(" " + lv for lv in FINE_LEVELS))]
            if fine:
                narrowed_levels.append(f"{base}: kept tract and county levels, dropped {', '.join(t.split(' ', 1)[1] for t in fine)}")
                tables = [(t, r) for t, r in tables if t not in fine]
        if county_only:
            sub = [t for t, _ in tables if t.endswith((" tract",) + tuple(" " + lv for lv in FINE_LEVELS))]
            if sub and len(sub) < len(tables):
                narrowed_levels.append(f"{base}: county level only (dropped {', '.join(t.split(' ', 1)[1] for t in sub)})")
                tables = [(t, r) for t, r in tables if t not in sub]
        n_rows = 0
        for title, rows in tables:
            if latest_only and title in ONE_COMPONENT:
                comp_keep, why = ONE_COMPONENT[title]
                rows = [r for r in rows if r.get("component") == comp_keep]
                narrowed_levels.append(why)
            if recent_only or latest_only:
                rows = _recent(rows, 1 if latest_only else 5)
            txt, n = table(rows, title, note=(note or "") if n_rows == 0 else "")
            sections.append(txt)
            n_rows += n
            idx = index.setdefault(base, {})
            for r in rows:
                vals = {_cell(v) for v in r.values()
                        if (isinstance(v, (int, float)) and not isinstance(v, bool))
                        or (isinstance(v, str) and _NUMERIC.fullmatch(v.strip()))}
                for k in ID_KEYS:
                    g = r.get(k)
                    if g not in (None, ""):
                        idx.setdefault(str(g), set()).update(vals)
        total_rows += n_rows
        coverage.append({"dataset": key, "role": role, "status": meta.get("status", "complete"), "records": n_rows,
                         "release": meta.get("release"), "attribution": meta.get("attribution"),
                         "limitations": meta.get("limitations"), "note": meta.get("note"), "sha256": meta.get("sha256")})
    baseline, n_counties, snap_id = _baseline(fips)
    prov = "\n".join(f"- {c['dataset']} ({c['role']}): {c['records']:,} rows; release {c.get('release') or 'n/a'}; "
                     f"source {c.get('attribution') or 'n/a'}"
                     + (f"; limits: {' | '.join(c['limitations'])}" if c.get("limitations") else "")
                     + (f"; {c['note']}" if c.get("note") else "")
                     for c in coverage if c["status"] != "not pulled")
    missing = [c["dataset"] for c in coverage if c["status"] == "not pulled"]
    head = (f"# {name}: {state} State Intelligence Study package\n"
            f"Lead question: {question}\n"
            f"All data from GeoAmCan (api.geoamcan.com), pulled for {state} only. Every record of every dataset is "
            f"included at its native resolution unless a reduction is listed below.\n"
            f"Blank cells mean the source published no value (never zero). Codes: county = 5-digit FIPS, tract = "
            f"11-digit GEOID, ACS native ids 0500000US<county> / 1400000US<tract>.\n\n"
            f"## Datasets and provenance\n{prov}\n"
            + (f"\nNot available for this state at build time: {', '.join(missing)}\n" if missing else "")
            + ("\n## Documented reductions\n" + "\n".join(f"- {r}" for r in reductions) + "\n" if reductions else "")
            + (f"\n## Scope narrowed to fit the provider allocation\n{ALLOC_NOTE}\n" if ALLOC_BUDGET and (drop or narrowed_levels or recent_only or latest_only) else "")
            + (f"\n## Narrowed to fit one request\nDropped: {', '.join(drop)}\n" if drop else "")
            + "".join(f"Geography narrowed: {x}.\n" for x in narrowed_levels)
            + ("Time series keep only their latest period.\n" if latest_only else "Long time series keep their latest 5 periods.\n" if recent_only else "")
            + f"\n## County baseline (national snapshot {snap_id}, {n_counties} counties)\n{baseline}\n")
    text_ = head + "\n## Evidence tables\n" + "\n".join(sections)
    datasets = [c["dataset"] for c in coverage if c["status"] != "not pulled"]
    return {"text": text_, "est_tokens": _tokens(text_), "chars": len(text_), "records": total_rows,
            "datasets": datasets, "coverage": coverage, "reductions": reductions,
            "narrowed": ([f"dropped complementary dataset {d}" for d in drop] + narrowed_levels +
                         (["time series limited to the latest period"] if latest_only else
                          ["time series limited to the latest 5 periods"] if recent_only else [])),
            "index": {k: {g: sorted(v) for g, v in d.items()} for k, d in index.items()},
            "counties": n_counties, "category": category, "name": name, "question": question, "state": fips}


def _recent(rows, n=5):
    per = [r.get("period") or r.get("year") or r.get("fiscal_year") for r in rows]
    vals = sorted({str(p) for p in per if p not in (None, "")})
    if len(vals) <= n:
        return rows
    keep = set(vals[-n:])
    return [r for r, p in zip(rows, per) if p in (None, "") or str(p) in keep]


def fit_package(fips, category):
    """Build within BUDGET: drop complementary datasets (last first), then keep recent periods. Disclosed."""
    name, question, primary, comp = STUDIES[category]
    drop = []
    pkg = build_package(fips, category)
    if ALLOC_BUDGET and pkg["est_tokens"] > BUDGET:
        # Allocation mode (deadline): one build at the tightest geography/time scope, keeping every dataset;
        # then drop complementary datasets only if still needed. Far fewer rebuilds than the stepwise path.
        # Up to ALLOC_MAX (one request alone within SubQ's concurrent-input cap) keeps every dataset; only
        # packages over that drop complementary datasets.
        # Aim for BUDGET (small enough for several studies side by side under the allocation); if even
        # dropping every complementary dataset can't get there, keep the fullest version that fits ALLOC_MAX.
        cap = max(BUDGET, ALLOC_MAX)
        tight = {"coarse": True, "latest_only": True, "county_only": True}
        pkg = build_package(fips, category, **tight)
        fallback = pkg if pkg["est_tokens"] <= cap else None
        while pkg["est_tokens"] > BUDGET and len(drop) < len(comp):
            drop.append(comp[len(comp) - 1 - len(drop)])
            pkg = build_package(fips, category, drop=tuple(drop), **tight)
            if fallback is None and pkg["est_tokens"] <= cap:
                fallback = pkg
        if pkg["est_tokens"] > BUDGET and fallback is not None:
            pkg = fallback
        pkg["fits"] = pkg["est_tokens"] <= cap
        pkg["budget"] = cap
        if pkg["narrowed"] or drop:
            pkg["narrowed"] = [f"scope narrowed to {ALLOC_BUDGET:,} tokens: {ALLOC_NOTE}"] + pkg["narrowed"]
        return pkg
    while pkg["est_tokens"] > BUDGET and len(drop) < len(comp):
        drop.append(comp[len(comp) - 1 - len(drop)])
        pkg = build_package(fips, category, drop=tuple(drop))
    # Then narrow scope in documented steps: overlapping finer geographies, then shorter time series.
    for step in ({"recent_only": True}, {"recent_only": True, "coarse": True}, {"coarse": True, "latest_only": True},
                 {"coarse": True, "latest_only": True, "county_only": True}):
        if pkg["est_tokens"] <= BUDGET:
            break
        pkg = build_package(fips, category, drop=tuple(drop), **step)
    pkg["fits"] = pkg["est_tokens"] <= BUDGET
    pkg["budget"] = BUDGET
    if ALLOC_BUDGET and pkg["narrowed"]:
        pkg["narrowed"] = [f"scope narrowed to {ALLOC_BUDGET:,} tokens: {ALLOC_NOTE}"] + pkg["narrowed"]
    return pkg


def save_package(pkg):
    from state_evidence import STATE_DIR
    d = STATE_DIR / pkg["state"] / "packages"
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{pkg['category']}.txt").write_text(pkg["text"], encoding="utf-8")
    (d / f"{pkg['category']}.index.json").write_text(json.dumps(pkg["index"]), encoding="utf-8")
    return str(d / f"{pkg['category']}.txt")


def load_package(fips, category):
    from state_evidence import STATE_DIR
    d = STATE_DIR / fips / "packages"
    return (d / f"{category}.txt").read_text(encoding="utf-8"), json.loads((d / f"{category}.index.json").read_text())
