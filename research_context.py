"""Serialise a snapshot into one long-context package for SubQ Savant.

The package is deterministic per snapshot, so the large static prefix is identical
across questions; only the short conversation tail changes.
"""
import json
import os
import random

import relationships
import threading

from sqlalchemy import func

from models import ContextSnapshot, CountyHealth, HealthFacility, ResearchRequest, TractVulnerability

# Numeric CSV is token-dense: SubQ measured ~1.77 chars/token on our first live run.
CHARS_PER_TOKEN = float(os.environ.get("CONTEXT_CHARS_PER_TOKEN", "1.75"))
# Leave ~10% of the 4M window for the question and Savant's reasoning + answer.
TOKEN_BUDGET = int(os.environ.get("CONTEXT_TOKEN_BUDGET", "3750000"))


def chars_per_token():
    """Calibrate from SubQ's own measured prompt_tokens on recent requests."""
    try:
        chars, toks = (ResearchRequest.query.with_entities(func.sum(ResearchRequest.context_chars),
                                                           func.sum(ResearchRequest.prompt_tokens))
                       .filter(ResearchRequest.status == "done", ResearchRequest.prompt_tokens > 0,
                               ResearchRequest.context_chars > 0).one())
        if chars and toks:
            return max(1.2, min(4.0, chars / toks))
    except Exception:  # noqa: BLE001 — calibration is best-effort
        pass
    return CHARS_PER_TOKEN

# Dataset keys the model may cite -> display rows for the evidence table
DATASETS = {
    "cdc-svi": {"name": "Social Vulnerability Index (county + tract)", "owner": "CDC / ATSDR", "vintage": "2022 (ACS 2018–2022)"},
    "hrsa-ahrf": {"name": "Area Health Resources Files", "owner": "HRSA", "vintage": "2024–2025 release (2022–2025 measures)"},
    "hrsa-hpsa": {"name": "Health Professional Shortage Area codes (via AHRF)", "owner": "HRSA", "vintage": "2025"},
    "cms-hospitals": {"name": "Hospital General Information + Provider of Services", "owner": "CMS", "vintage": "Nov 2026"},
    "cms-nursing-homes": {"name": "Nursing Home Provider Information", "owner": "CMS", "vintage": "Oct 2026"},
    "hrsa-health-centers": {"name": "Health Center Service Delivery Sites (FQHC + look-alike)", "owner": "HRSA", "vintage": "Nov 2026"},
    "census-gazetteer": {"name": "County internal points", "owner": "U.S. Census Bureau", "vintage": "2024 Gazetteer"},
    "bls-laus": {"name": "Local Area Unemployment Statistics", "owner": "BLS", "vintage": "annual 2020–2024"},
    "bls-qcew": {"name": "Quarterly Census of Employment and Wages", "owner": "BLS", "vintage": "2025 annual"},
    "bea-income": {"name": "Personal income by county (CAINC1)", "owner": "BEA", "vintage": "latest published year"},
    "acs": {"name": "American Community Survey 5-year (income, poverty, housing)", "owner": "U.S. Census Bureau", "vintage": "2020–2024"},
    "fhfa-hpi": {"name": "House Price Index, annual county", "owner": "FHFA", "vintage": "through 2025"},
    "census-permits": {"name": "Building Permits Survey", "owner": "U.S. Census Bureau", "vintage": "2025"},
    "census-pep": {"name": "Population Estimates", "owner": "U.S. Census Bureau", "vintage": "Vintage 2025"},
    "verybiggis-derived": {"name": "Derived indicators (per-10k rates, ER distance, access-gap index)", "owner": "verybiggis from the above", "vintage": "computed at snapshot build"},
    "eia-860m": {"name": "EIA-860M monthly generator inventory", "owner": "U.S. EIA", "vintage": "October 2026 (preliminary)"},
    "lbnl-interconnection-queues": {"name": "Interconnection queue requests", "owner": "Lawrence Berkeley National Laboratory", "vintage": "through 2025-12-31"},
    "usgs-wind-turbines": {"name": "U.S. Wind Turbine Database", "owner": "USGS", "vintage": "2026-09-28"},
    "usgs-solar-arrays": {"name": "Large-scale solar array footprints", "owner": "USGS", "vintage": "2026-04-14"},
    "epa": {"name": "EPA AirData county AQI and Toxics Release Inventory", "owner": "U.S. EPA", "vintage": "AirData 2025 / TRI 2024"},
    "epa-superfund": {"name": "Superfund NPL and SAA sites", "owner": "U.S. EPA", "vintage": "2026-11-21"},
    "epa-brownfields": {"name": "Brownfields properties (ACRES)", "owner": "U.S. EPA", "vintage": "2026-11-19"},
}

COUNTY_COLS = [  # (header, data key)
    ("fips", None), ("county", None), ("st", None),
    ("pop", "population"), ("density", "density"), ("pct65", "share65"), ("pov150", "poverty"),
    ("unins", "uninsured"), ("noveh", "no_vehicle"), ("disab", "disability"), ("noint", "no_internet"),
    ("limeng", "limited_english"), ("minority", "minority"),
    ("svi", "svi"), ("svi_se", "svi_socioeconomic"), ("svi_hh", "svi_household"),
    ("svi_ml", "svi_minority_language"), ("svi_ht", "svi_housing_transport"),
    ("pcp", "pcp_physicians_2023"), ("pcp10k", "providers"), ("np", "nurse_practitioners_2024"),
    ("np10k", "np_per10k"), ("pa", "physician_assistants_2024"), ("dent", "dentists_2024"),
    ("psych", "psychiatrists_2023"), ("hosp", "hospitals_2023"), ("hospbeds", "hospital_beds_2023"),
    ("stgh", "short_term_general_hospitals_2023"), ("rhc", "rural_health_clinics_2024"),
    ("nf", "nursing_facilities_2024"), ("fqhc", "fqhc_sites"),
    ("hpsa_pc", "hpsa_primary_care_2025"), ("hpsa_dent", "hpsa_dental_2025"),
    ("hpsa_mh", "hpsa_mental_health_2025"), ("rucc", "rucc_2023"), ("er_mi", "drive"), ("gap", "shortage"),
    # economy (topics_data.py)
    ("unemp", "unemployment"), ("jobchg", "jobGrowth"), ("medinc", "income"), ("pcinc", "pc_income"),
    ("pov100", "poverty_acs"), ("popchg", "pop_change"), ("distress", "econDistress"),
    # housing
    ("rentburden", "housingBurden"), ("rent2inc", "rentToIncome"), ("homeval", "homeValue"), ("rent", "medianRent"),
    ("hpi5", "hpiGrowth5"), ("permits1k", "permitsPer1k"), ("vacant", "vacancy"), ("renters", "renterShare"),
    ("pressure", "housingPressure"),
    # energy
    ("en_mw", "energyCap"), ("en_mw1k", "energyPer1k"), ("clean", "cleanShare"), ("fossil_mw", "fossilMW"),
    ("plan_mw", "plannedMW"), ("ret_mw", "retiredMW"), ("q_n", "queueN"), ("q_mw", "queueMW"),
    ("turbines", "windTurbines"), ("solar_mw", "solarMW"), ("transition", "energyTransition"),
    # environment
    ("aqi", "medianAQI"), ("bad_air", "unhealthyDays"), ("pm25d", "pm25Days"), ("o3d", "ozoneDays"),
    ("tri_lbs", "toxicLbs"), ("tri_lbs1k", "toxicLbsPer1k"), ("tri_fac", "triFacilities"), ("pfas_fac", "pfasFacilities"),
    ("npl", "superfundNPL"), ("sf_all", "superfundAll"), ("bf", "brownfields"), ("bf_ready", "brownfieldsReady"),
    ("env", "envBurden"),
    # education
    ("ba", "bachelorsPlus"), ("nohs", "noHSDiploma"), ("kidpov", "childPoverty"), ("k12", "publicSchools"),
    ("colleges", "colleges"), ("edugap", "eduGap"),
    # resilience
    ("nri", "nriRisk"), ("eal_pc", "ealPerCap"), ("resl", "nriResilience"),
    ("storm_n", "stormEvents5y"), ("storm_usd", "stormDamage5y"), ("storm_dead", "stormDeaths5y"), ("risk", "resilienceRisk"),
    # investment
    ("grants_pc", "investPerCap"), ("loans_pc", "fedLoansPerCap"), ("nmtc", "nmtcInvest"),
    ("oz27", "ozTracts2027"), ("invgap", "investGap"),
]

HOSPITAL_TYPES = {
    "Acute Care Hospitals": "ACUTE", "Critical Access Hospitals": "CAH", "Psychiatric": "PSYCH",
    "Childrens": "CHILD", "Acute Care - Veterans Administration": "VA", "Acute Care - Department of Defense": "DOD",
    "Rural Emergency Hospital": "REH",
}

LEGEND = """## Column legend
counties: fips=5-digit county FIPS (use these exact codes in answers); pop=residents (ACS 2018-22); density=people/sq mi;
pct65=% aged 65+; pov150=% below 150% of poverty; unins=% uninsured; noveh=% households without a vehicle; disab=% with a disability;
noint=% households without internet; limeng=% limited English; minority=% racial/ethnic minority;
svi*=CDC SVI percentile ranks 0-1 (overall, socioeconomic, household, minority/language, housing/transportation), higher = more vulnerable;
pcp=primary-care physicians (AHRF 2023); pcp10k=per 10,000 residents; np/np10k=nurse practitioners (2024) and per 10k; pa=physician assistants;
dent=dentists; psych=psychiatrists; hosp=hospitals (AHRF 2023); hospbeds=hospital beds; stgh=short-term general hospitals; rhc=rural health clinics;
nf=nursing facilities; fqhc=HRSA health-center service sites in county; hpsa_pc/hpsa_dent/hpsa_mh=HRSA shortage designation 0 none, 1 whole county, 2 part;
rucc=USDA rural-urban continuum code 1 (large metro) .. 9 (most rural); er_mi=straight-line miles from county internal point to nearest hospital with an emergency department;
gap=verybiggis healthcare access-gap index 0-100 (higher = larger gap; see methodology).
Economy: unemp=unemployment rate % (BLS LAUS, latest annual); jobchg=% change in jobs vs prior year (BLS QCEW);
medinc=median household income $ (ACS 2020-24); pcinc=per-capita personal income $ (BEA); pov100=% below the poverty line (ACS);
popchg=% population change 2020-2025 (Census estimates); distress=verybiggis economic distress index 0-100 (higher = more distress).
Housing: rentburden=% of renter households paying 30%+ of income on rent; rent2inc=12 x median rent / median household income %;
homeval=median home value $; rent=median gross rent $/month; hpi5=% home price change over 5 years (FHFA);
permits1k=new housing units permitted per 1,000 residents (latest year); vacant=% of homes vacant; renters=% of households renting;
pressure=verybiggis housing pressure index 0-100 (higher = more pressure).
Energy (EIA-860M Oct 2026, LBNL queues 2025, USGS wind/solar): en_mw=operating generating capacity MW; en_mw1k=operating MW per 1,000
residents; clean=% of operating MW from solar/wind/hydro/geothermal/nuclear/storage; fossil_mw=operating coal/gas/oil MW;
plan_mw=planned new MW; ret_mw=retired fossil MW; q_n/q_mw=active interconnection-queue requests and requested MW;
turbines=wind turbines; solar_mw=large solar array MW; transition=verybiggis energy transition index 0-100 (higher = faster).
Environment (EPA): aqi=median AQI 2025; bad_air=days unhealthy for sensitive groups or worse 2025; pm25d/o3d=days PM2.5/ozone was the
main pollutant (AirData covers monitored counties only; blank = no monitor); tri_lbs=pounds of toxic releases reported to TRI 2024;
tri_lbs1k=per 1,000 residents; tri_fac=TRI facilities; pfas_fac=TRI facilities reporting a PFAS chemical; npl=Superfund sites final or
proposed on the National Priorities List; sf_all=all listed Superfund sites; bf=EPA ACRES brownfield properties; bf_ready=ready for reuse;
env=verybiggis environmental burden index 0-100 (higher = heavier burden).
Education: ba=% adults 25+ with a bachelor's or higher; nohs=% adults 25+ without a high-school diploma (ACS 2020-2024 B15003);
kidpov=% children under 18 in poverty (ACS B17001); k12=NCES public K-12 schools 2024-25; colleges=NCES postsecondary campuses 2025-26;
edugap=verybiggis education opportunity gap index 0-100 (higher = wider gap).
Resilience: nri=FEMA National Risk Index score 0-100 (Dec 2025); eal_pc=NRI expected annual natural-hazard loss per resident $;
resl=NRI community resilience score 0-100 (higher = more resilient); storm_n/storm_usd/storm_dead=
NOAA storm events, property+crop damage $ and deaths 2021-2025; risk=verybiggis climate & disaster risk index 0-100 (higher = more risk, less capacity).
Investment: grants_pc=federal grant obligations FY2025 per resident by place of performance (USAspending; state agencies often report at the
capital, inflating capital counties); loans_pc=federal loan face value FY2025 per resident; nmtc=New Markets Tax Credit
investment $ 2003-2023; oz27=Opportunity Zone 2.0 tracts 2027-2036; invgap=verybiggis public investment gap index 0-100 (higher = high need, little investment).
Blank = not reported or not yet built.
hospitals: type ACUTE/CAH(critical access)/PSYCH/CHILD/VA/DOD/REH(rural emergency hospital); er=Y if emergency services; beds=certified beds; rating=CMS overall stars 1-5.
nursing_homes: beds=certified beds; rating=CMS overall stars 1-5. health_centers: HRSA FQHC / look-alike service delivery sites.
contaminated_sites: every EPA Superfund site with a published location; kind npl=on or proposed for the NPL, sf=other listed site.
power_plants: EIA plants >=1 MW; tech=main technology by MW; mw=nameplate MW; status=operating or planned.
tracts: grouped under lines '@<5-digit county fips>'; each row's 'tract' is the 6-digit tract code (full geoid = county fips + tract);
pct65/pov150/unins/noveh are whole-number percentages; svi = overall SVI percentile 0-1 (2 decimals).
""" + relationships.LEGEND


def _fmt(v):
    if v is None:
        return ""
    if isinstance(v, float):
        if v.is_integer():
            return str(int(v))
        return f"{v:.2f}".rstrip("0").rstrip(".") if abs(v) < 1 else f"{v:.1f}".rstrip("0").rstrip(".")
    return str(v).replace(",", " ").replace("\n", " ")


def _csv(header, rows):
    return ",".join(header) + "\n" + "\n".join(",".join(_fmt(v) for v in r) for r in rows)


def build_sections(snapshot_id, states=None):
    """All package sections; with `states` (2-letter codes) only rows inside those states."""
    # Column queries (not ORM objects) keep memory modest for ~120k rows.
    F = HealthFacility
    counties = (CountyHealth.query.with_entities(CountyHealth.fips, CountyHealth.name, CountyHealth.st, CountyHealth.data)
                .filter_by(snapshot_id=snapshot_id).order_by(CountyHealth.fips).all())
    facilities = (F.query.with_entities(F.kind, F.source_id, F.name, F.city, F.st, F.county_fips, F.lon, F.lat, F.data)
                  .filter_by(snapshot_id=snapshot_id).order_by(F.kind, F.st, F.name).all())
    tracts = (TractVulnerability.query.with_entities(TractVulnerability.geoid, TractVulnerability.data)
              .filter_by(snapshot_id=snapshot_id).order_by(TractVulnerability.geoid).all())
    in_scope = lambda fips: True  # noqa: E731
    if states:
        states = {x.upper() for x in states}
        counties = [c for c in counties if c.st in states]
        prefixes = {c.fips[:2] for c in counties}
        in_scope = lambda fips: bool(fips) and str(fips)[:2] in prefixes  # noqa: E731
        facilities = [f for f in facilities if f.st in states or in_scope(f.county_fips)]
        tracts = [t for t in tracts if in_scope(t.geoid)]

    county_rows = [[c.fips, c.name, c.st] + [c.data.get(k) for _, k in COUNTY_COLS[3:]] for c in counties]
    r3 = lambda v: round(v, 2) if v is not None else None  # noqa: E731  (~1 km)
    hosp = [f for f in facilities if f.kind == "hospital"]
    nh = [f for f in facilities if f.kind == "nursing_home"]
    fq = [f for f in facilities if f.kind == "fqhc"]

    rel_text, rel_rows = relationships.build_section([(c.fips, c.data) for c in counties],
                                                     overall="package" if states else "national")
    sections = [
        {"key": "counties", "label": "Counties", "rows": len(county_rows),
         "text": _csv([h for h, _ in COUNTY_COLS], county_rows)},
        {"key": "relationships", "label": "Cross-topic relationships", "rows": rel_rows, "text": rel_text},
        {"key": "hospitals", "label": "Hospitals", "rows": len(hosp),
         "text": _csv(["ccn", "name", "city", "st", "county_fips", "type", "er", "beds", "rating", "lon", "lat"],
                      [[f.source_id, f.name, f.city, f.st, f.county_fips,
                        HOSPITAL_TYPES.get(f.data.get("type"), f.data.get("type")), "Y" if f.data.get("er") else "N",
                        f.data.get("beds"), f.data.get("rating"), r3(f.lon), r3(f.lat)] for f in hosp])},
        {"key": "health_centers", "label": "Health center sites", "rows": len(fq),
         "text": _csv(["name", "county_fips", "lon", "lat"],
                      [[f.name, f.county_fips, r3(f.lon), r3(f.lat)] for f in fq])},
        {"key": "nursing_homes", "label": "Nursing homes", "rows": len(nh),
         "text": _csv(["name", "city", "st", "beds", "rating", "lon", "lat"],
                      [[f.name, f.city, f.st, f.data.get("beds"), f.data.get("rating"),
                        r3(f.lon), r3(f.lat)] for f in nh])},
        {"key": "tracts", "label": "Census tracts", "rows": len(tracts), "text": _tract_text(tracts)},
    ]
    sites = [x for x in _env_sites() if x["k"] in ("npl", "sf") and in_scope(x.get("f"))]
    if sites:
        sections.insert(5, {"key": "contaminated_sites", "label": "Superfund sites", "rows": len(sites),
                            "text": _csv(["kind", "name", "county_fips", "status", "lon", "lat"],
                                         [[x["k"], x["n"], x["f"], x["v"], round(x["p"][0], 2), round(x["p"][1], 2)] for x in sites])})
    plants = [p for p in _plants() if in_scope(p.get("f"))]
    if plants:
        sections.insert(5, {"key": "power_plants", "label": "Power plants", "rows": len(plants),
                            "text": _csv(["plant", "name", "county_fips", "tech", "mw", "status", "lon", "lat"],
                                         [[p["id"], p["n"], p["f"], p["t"], p["mw"], p["s"], round(p["p"][0], 2), round(p["p"][1], 2)]
                                          for p in plants])})
    return sections


def _env_sites():
    from topics_data import ENV_SITES_FILE
    try:
        return json.loads(ENV_SITES_FILE.read_text())["sites"]
    except (OSError, ValueError, KeyError):
        return []


def _plants():
    from topics_data import ENERGY_PLANTS_FILE
    try:
        return json.loads(ENERGY_PLANTS_FILE.read_text())["plants"]
    except (OSError, ValueError, KeyError):
        return []


def _tract_text(tracts):
    """Tracts grouped under '@<county fips>' lines; each row starts with the 6-digit tract code.
    Percentages are rounded to whole numbers (tract margins of error are several points)."""
    rnd = lambda v: None if v is None else round(v)  # noqa: E731
    out, current = ["tract,pop,pct65,pov150,unins,noveh,svi"], None
    for geoid, d in tracts:
        county, tract = geoid[:5], geoid[5:]
        if county != current:
            out.append("@" + county)
            current = county
        out.append(",".join(_fmt(v) for v in (tract, d.get("E_TOTPOP"), rnd(d.get("EP_AGE65")), rnd(d.get("EP_POV150")),
                                               rnd(d.get("EP_UNINSUR")), rnd(d.get("EP_NOVEH")),
                                               None if d.get("RPL_THEMES") is None else round(d["RPL_THEMES"], 2))))
    return "\n".join(out)


def _methodology(snap):
    lines = ["## Methodology and provenance",
             f"Snapshot {snap.id}, built {snap.built_at:%Y-%m-%d} from GeoAmCan (api.geoamcan.com).",
             "Derived indicator formulas:"]
    lines += [f"- {k}: {v}" for k, v in (snap.sources.get("formulas") or {}).items()]
    lines.append("Dataset releases:")
    for k, v in (snap.sources.get("datasets") or {}).items():
        lines.append(f"- {k}: {v.get('release') or ''}")
    lines.append("Dataset keys you may cite in datasets_used: " + ", ".join(DATASETS))
    return "\n".join(lines)


_cache = {}          # LRU: (snap id, budget, scope json) -> package
_CACHE_MAX = 4
_lock = threading.Lock()


def normalize_scope(scope):
    """None = the full national package. Otherwise {label, sections?, states?}, with unknown keys dropped."""
    if not isinstance(scope, dict):
        return None
    sections = [str(x) for x in scope.get("sections") or []] or None
    states = sorted({str(x).upper() for x in scope.get("states") or []}) or None
    if not sections and not states:
        return None
    return {"label": str(scope.get("label") or "Custom package")[:80], "sections": sections, "states": states}


def get_package(snap: ContextSnapshot, scope=None):
    """Return the cached package for a snapshot (optionally scoped): text, sections, sizes, trim notes."""
    scope = normalize_scope(scope)
    key = (snap.id, TOKEN_BUDGET, json.dumps(scope, sort_keys=True))
    with _lock:
        if key in _cache:
            _cache[key] = _cache.pop(key)   # mark as most recently used
            return _cache[key]
    sections = build_sections(snap.id, states=scope and scope["states"])
    if scope and scope["sections"]:
        keep = set(scope["sections"])
        sections = [s for s in sections if s["key"] in keep]
    if scope:
        title = (f"# verybiggis context package: {scope['label']} "
                 f"({'tables: ' + ', '.join(s['key'] for s in sections)})\n"
                 "This package is deliberately scoped: it covers only the places and tables listed here.")
    else:
        title = "# verybiggis national community context package (healthcare, economy, housing, energy, environment, education, resilience, public investment)"
    head = title + "\n\n" + _methodology(snap) + "\n\n" + LEGEND
    cpt = chars_per_token()
    budget_chars = int(TOKEN_BUDGET * cpt)
    notes = []
    # Trim from the least essential end if over budget (tracts first, then nursing homes).
    def total():
        return len(head) + sum(len(s["text"]) + 40 for s in sections)
    for drop in ("tracts", "contaminated_sites", "power_plants", "nursing_homes", "health_centers"):
        if total() <= budget_chars:
            break
        sec = next((s for s in sections if s["key"] == drop), None)
        if sec is None:
            continue
        notes.append(f"{sec['label']} section omitted to stay within the {TOKEN_BUDGET:,}-token context budget.")
        sections.remove(sec)
    body = "\n\n".join(f"## {s['key']} ({s['rows']:,} rows)\n{s['text']}" for s in sections)
    text = head + "\n\n" + body
    rnd = random.Random(snap.id)
    for s in sections:
        s["chars"] = len(s["text"])
        s["est_tokens"] = int(s["chars"] / cpt)
        lines = s["text"].split("\n")
        body_lines = [ln for ln in lines[1:] if ln and not ln.startswith("@")]
        # Literal lines of the package, shown publicly as "what SubQ is reading".
        s["sample"] = {"header": lines[0], "lines": rnd.sample(body_lines, min(12, len(body_lines)))}
        del s["text"]
    pkg = {
        "snapshot_id": snap.id, "text": text, "chars": len(text),
        "est_tokens": int(len(text) / cpt), "chars_per_token": round(cpt, 3),
        "sections": sections, "notes": notes,
        "fips": {fips: f"{name}, {st}" for fips, name, st in CountyHealth.query.with_entities(
            CountyHealth.fips, CountyHealth.name, CountyHealth.st).filter_by(snapshot_id=snap.id)},
        "built_at": snap.built_at.strftime("%Y-%m-%d"),
        "scope": scope["label"] if scope else None,
    }
    if scope and scope["states"]:
        pkg["fips"] = {k: v for k, v in pkg["fips"].items() if v.rsplit(", ", 1)[-1] in scope["states"]}
    with _lock:
        _cache[key] = pkg
        while len(_cache) > _CACHE_MAX:
            _cache.pop(next(iter(_cache)))
    return pkg


def county_rows_csv(snapshot_id, fips_list):
    """Full indicator rows for a handful of counties (used by the fast chat turn)."""
    rows = (CountyHealth.query.with_entities(CountyHealth.fips, CountyHealth.name, CountyHealth.st, CountyHealth.data)
            .filter(CountyHealth.snapshot_id == snapshot_id, CountyHealth.fips.in_(list(fips_list))).all())
    order = {f: i for i, f in enumerate(fips_list)}
    rows.sort(key=lambda r: order.get(r[0], 0))
    return _csv([h for h, _ in COUNTY_COLS], [[f, n, st] + [d.get(k) for _, k in COUNTY_COLS[3:]] for f, n, st, d in rows])
