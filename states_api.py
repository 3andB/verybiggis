"""/api/states: State View data. Completed studies are served from saved rows; nothing is rerun on view.

The payload for one state mirrors the national /api/public/status shape (package, now, line, latest, facts),
so the same map windows (context numbers, next questions, stand-out facts, SubQ analysis) show the state.
"""
import os
import time

from flask import Blueprint, abort, jsonify

from extensions import db
try:   # the full server adds CSRF protection for its admin pages; the public release has none
    from extensions import csrf
except ImportError:
    csrf = None
from health_context import STATES, USPS_TO_FIPS, latest_snapshot
from models import CountyHealth, HealthFacility, ResearchRequest, StateEvidence, StateStudy, TractVulnerability

bp = Blueprint("states_api", __name__, url_prefix="/api/states")
if csrf:
    csrf.exempt(bp)

CATEGORIES = ["healthcare", "housing", "economy", "resilience", "workforce", "transport", "food", "investment"]

# Display names + owners for evidence datasets (catalog ids). Kept short: the UI lists them as sources.
SOURCES = {
    "cdc-places": ("CDC PLACES local health estimates", "CDC"),
    "acs-insurance": ("ACS health insurance coverage", "Census"),
    "acs-detailed": ("ACS 5-year detailed tables", "Census"),
    "permits": ("Building Permits Survey", "Census"),
    "bea": ("Regional GDP and personal income", "BEA"),
    "laus": ("Local Area Unemployment Statistics", "BLS"),
    "cbp": ("County Business Patterns", "Census"),
    "fema": ("National Risk Index", "FEMA"),
    "lodes": ("LEHD Origin-Destination Employment", "Census"),
    "usda-sram": ("Food access (SRAM)", "USDA"),
    "hrsa-ahrf": ("Area Health Resources File", "HRSA"),
    "hrsa-hpsa": ("Health Professional Shortage Areas", "HRSA"),
    "hrsa-muap": ("Medically Underserved Areas/Populations", "HRSA"),
    "cms-care-facilities": ("Hospitals, nursing homes, hospice, home health", "CMS"),
    "samhsa-treatment-facilities": ("Mental health and substance use treatment", "SAMHSA"),
    "hrsa-health-centers": ("Health center sites", "HRSA"),
    "hud-safmr": ("Small Area Fair Market Rents", "HUD"),
    "hud-lihtc": ("Low-Income Housing Tax Credit properties", "HUD"),
    "fhfa-hpi": ("House Price Index (county, tract, ZIP)", "FHFA"),
    "sba-foia": ("SBA 7(a) and 504 loans", "SBA"),
    "irs-migration": ("County-to-county migration", "IRS"),
    "census-bfs": ("Business Formation Statistics", "Census"),
    "usfs-wildfire": ("Wildfire Risk to Communities", "USFS"),
    "noaa-storm-events": ("Storm Events", "NOAA"),
    "epa-superfund": ("Superfund sites", "EPA"),
    "epa-brownfields": ("Brownfields properties and grants", "EPA"),
    "nces-schools": ("Public, private and postsecondary schools", "NCES"),
    "census-saipe": ("School district poverty (SAIPE)", "Census"),
    "bls-oews": ("Occupational employment and wages", "BLS"),
    "afdc-ev": ("EV charging stations", "DOE AFDC"),
    "bts-ntad": ("National Transportation Atlas (bridges, rail, airports)", "BTS"),
    "eia-utilities": ("Electric utilities and service territories", "EIA"),
    "fhwa-aadt": ("Traffic volumes (AADT)", "FHWA"),
    "usda-ag-census": ("Census of Agriculture", "USDA"),
    "cdc-svi": ("Social Vulnerability Index", "CDC/ATSDR"),
    "treasury-cdfi": ("Certified CDFIs", "Treasury"),
    "nmtc-eligibility": ("New Markets Tax Credit eligibility", "CDFI Fund"),
    "opportunity-zones": ("Opportunity Zones", "Treasury"),
    "grants-gov-opportunities": ("Federal grant opportunities", "Grants.gov"),
}


def _fips(ab):
    fips = USPS_TO_FIPS.get(ab.upper()) if not ab.isdigit() else ab
    if fips not in STATES:
        abort(404)
    return fips


def _evidence(fips):
    rows = StateEvidence.query.filter_by(state=fips).order_by(StateEvidence.dataset).all()
    out = []
    for r in rows:
        base = r.dataset.split(":")[0]
        name, owner = SOURCES.get(base, (base, ""))
        if ":" in r.dataset:
            name = f"{name} · {r.dataset.split(':')[1]}"
        rel = [v.get("release") for v in ((r.meta or {}).get("snapshot") or {}).values() if isinstance(v, dict)]
        out.append({"key": r.dataset, "name": name, "owner": owner, "status": r.status, "records": r.records,
                    "release": ", ".join(x for x in dict.fromkeys(rel) if x) or None,
                    "limitations": (r.meta or {}).get("coverage_limitations"), "error": (r.error or "")[:200] or None})
    return out


def _geo_counts(fips):
    snap = latest_snapshot()
    if not snap:
        return {}
    st = STATES[fips]
    counties = CountyHealth.query.filter_by(snapshot_id=snap.id, st=st).count()
    tracts = TractVulnerability.query.filter(TractVulnerability.snapshot_id == snap.id,
                                            TractVulnerability.geoid.like(f"{fips}%")).count()
    fac = dict(db.session.query(HealthFacility.kind, db.func.count()).filter(
        HealthFacility.snapshot_id == snap.id, HealthFacility.county_fips.like(f"{fips}%")).group_by(HealthFacility.kind).all())
    return {"counties": counties, "tracts": tracts, "hospitals": fac.get("hospital", 0),
            "health_centers": fac.get("fqhc", 0), "nursing_homes": fac.get("nursing_home", 0)}


def _study(s, req):
    d = {"id": s.id, "category": s.category, "part": s.part, "status": s.status, "run": s.run,
         "package": s.package and {k: s.package.get(k) for k in ("est_tokens", "records", "datasets", "sections", "narrowed", "chars", "counties")},
         "finished_at": s.finished_at and s.finished_at.isoformat(), "job_id": s.research_request_id}
    if s.result:
        d["title"] = s.result.get("title")
        d["summary"] = s.result.get("summary")
    if req and req.status in ("queued", "running"):
        d["status"] = "processing" if req.status == "running" else "pending"
        d["progress"] = {k: (req.progress or {}).get(k) for k in ("phase", "reasoning_chunks", "tokens", "est_tokens", "waiting_for", "partial", "waiting")}
    return d


@bp.get("")
def states_index():
    """Every state's study availability (for the state dropdown)."""
    rows = db.session.query(StateStudy.state, StateStudy.status, db.func.count()).group_by(StateStudy.state, StateStudy.status).all()
    ev = dict(db.session.query(StateEvidence.state, db.func.count()).filter(StateEvidence.status == "complete")
              .group_by(StateEvidence.state).all())
    out = {f: {"usps": st, "completed": 0, "processing": 0, "pending": 0, "unavailable": 0, "total": len(CATEGORIES),
               "datasets": ev.get(f, 0)} for f, st in STATES.items()}
    for st, status, n in rows:
        if st in out:
            key = status if status in ("completed", "processing", "pending", "unavailable") else "pending"
            out[st][key] += n
    return jsonify({"states": out})


_lib_cache = {"t": 0.0, "v": None}


@bp.get("/studies")
def state_library():
    """Every completed state study, for the homepage library (measured run figures, thumbnail)."""
    if time.time() - _lib_cache["t"] < 60 and _lib_cache["v"] is not None:
        return jsonify(_lib_cache["v"])
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "img", "runs")
    out = []
    for s in StateStudy.query.filter(StateStudy.status == "completed", StateStudy.result.isnot(None)) \
            .order_by(StateStudy.finished_at.desc()).all():
        usps = STATES.get(s.state, s.state)
        res, run, pkg = s.result or {}, s.run or {}, s.package or {}
        n = CATEGORIES.index(s.category) + 1 if s.category in CATEGORIES else 0
        name = f"{n:02d}-{s.category}"
        thumb = f"/static/img/runs/{usps}/thumb/{name}.webp"
        full = f"/static/img/runs/{usps}/{name}.png"
        out.append({"state": s.state, "usps": usps, "category": s.category, "title": res.get("title"),
                    "question": res.get("question"), "summary": (res.get("summary") or "")[:280],
                    "prompt_tokens": run.get("prompt_tokens") or run.get("input_tokens"),
                    "duration_s": run.get("duration_s"), "records": pkg.get("records") or run.get("records"),
                    "datasets": len(pkg.get("datasets") or []) or run.get("datasets"),
                    "standouts": len(res.get("standouts") or []), "complete_package": run.get("complete_package", not pkg.get("narrowed")),
                    "thumb": thumb if os.path.exists(os.path.join(root, usps, "thumb", name + ".webp")) else
                             (full if os.path.exists(os.path.join(root, usps, name + ".png")) else None),
                    "finished": s.finished_at and s.finished_at.isoformat()})
    v = {"studies": out, "states": len({x["state"] for x in out}),
         "tokens": sum(x["prompt_tokens"] or 0 for x in out)}
    _lib_cache.update(t=time.time(), v=v)
    return jsonify(v)


@bp.get("/<ab>")
def state_detail(ab):
    fips = _fips(ab)
    studies = StateStudy.query.filter_by(state=fips).order_by(StateStudy.id).all()
    reqs = {r.id: r for r in ResearchRequest.query.filter(
        ResearchRequest.id.in_([s.research_request_id for s in studies if s.research_request_id]))}
    items = [_study(s, reqs.get(s.research_request_id)) for s in studies]
    evidence = _evidence(fips)
    geo = _geo_counts(fips)
    done = [s for s in studies if s.status == "completed" and s.result]
    # Mirror the national status shape for the shared map windows.
    pkg_src = max((s.package for s in studies if s.package), key=lambda p: p.get("est_tokens") or 0, default=None)
    package = {
        "est_tokens": (pkg_src or {}).get("est_tokens"),
        "sections": (pkg_src or {}).get("sections") or [{"key": k, "label": k, "rows": v, "est_tokens": 0} for k, v in geo.items()],
        "rows": sum(e["records"] or 0 for e in evidence if e["status"] == "complete"),
        "datasets": [{"name": e["name"], "owner": e["owner"]} for e in evidence if e["status"] == "complete"],
        "geo": geo,
    }
    now = []
    line = []
    for s in items:
        pg = s.get("progress") or {}
        if s["status"] == "processing" and pg.get("phase"):   # without progress it is still being packaged, not on SubQ yet
            r = reqs.get(s["job_id"])
            now.append({"id": s["job_id"], "question": r.question if r else s["category"], "phase": pg["phase"],
                        "reasoning_chunks": pg.get("reasoning_chunks") or 0, "tokens": pg.get("tokens") or 0,
                        "est_tokens": pg.get("est_tokens"), "elapsed": time.time() - (r.started_at.timestamp() if r and r.started_at else time.time()),
                        "sections": package["sections"], "scope": STATES[fips], "category": s["category"],
                        "partial": pg.get("partial") or {}, "waiting": pg.get("waiting") or 0})
        elif s["status"] == "pending" and s["job_id"]:
            r = reqs.get(s["job_id"])
            line.append({"position": len(line) + 1, "question": r.question if r else s["category"],
                         "waiting": time.time() - r.created_at.timestamp() if r else 0})
    facts = [dict(f, study=s.category) for s in done for f in (s.result.get("standouts") or [])]
    latest = [{"id": s.research_request_id, "title": s.result.get("title"), "question": s.result.get("question"),
               "category": s.category} for s in sorted(done, key=lambda x: x.finished_at, reverse=True)]
    return jsonify({"fips": fips, "usps": STATES[fips], "studies": items, "evidence": evidence, "package": package,
                    "now": now, "line": line, "latest": latest, "facts": facts})


@bp.get("/<ab>/studies/<int:sid>")
def state_study(ab, sid):
    fips = _fips(ab)
    s = db.session.get(StateStudy, sid)
    if not s or s.state != fips or s.status != "completed":
        abort(404)
    rr = db.session.get(ResearchRequest, s.research_request_id) if s.research_request_id else None
    return jsonify({"id": s.id, "job_id": s.research_request_id, "category": s.category, "part": s.part, "run": s.run,
                    "package": s.package, "question": ((rr.job or {}).get("question") if rr else None) or (rr.question if rr else None),
                    "result": s.result, "finished_at": s.finished_at.isoformat()})


@bp.get("/throughput")
def throughput():
    """Measured SubQ throughput per minute (requests, input/output tokens, in flight, 429s) vs configured limits."""
    import json
    import os
    from datetime import timedelta
    import subq_limits
    from models import utcnow
    from flask import request
    minutes = max(10, min(request.args.get("minutes", 240, type=int), 24 * 60))
    now = utcnow()
    since = now - timedelta(minutes=minutes)
    rows = (ResearchRequest.query.filter(ResearchRequest.started_at.isnot(None), ResearchRequest.started_at >= since - timedelta(hours=1))
            .with_entities(ResearchRequest.id, ResearchRequest.started_at, ResearchRequest.finished_at, ResearchRequest.status,
                           ResearchRequest.prompt_tokens, ResearchRequest.completion_tokens, ResearchRequest.job,
                           ResearchRequest.progress).all())
    t0 = int(since.timestamp() // 60)
    t1 = int(now.timestamp() // 60)
    b = {m: {"t": m * 60, "requests": 0, "input": 0, "output": 0, "inflight": 0, "inflight_input": 0, "r429": 0, "r503": 0}
         for m in range(t0, t1 + 1)}
    runs = []
    study_pkgs = {sid: pkg for sid, pkg in db.session.query(StateStudy.research_request_id, StateStudy.package)
                  .filter(StateStudy.research_request_id.in_([r[0] for r in rows]))}
    ev = db.session.query(db.func.count(), db.func.sum(StateEvidence.records), db.func.sum(StateEvidence.bytes),
                          db.func.count(db.distinct(StateEvidence.state)), db.func.count(db.distinct(StateEvidence.dataset))) \
        .filter(StateEvidence.status == "complete").one()
    data = {"evidence_files": ev[0], "evidence_records": int(ev[1] or 0), "evidence_bytes": int(ev[2] or 0),
            "areas": ev[3], "datasets": ev[4]}
    sweep = []   # exact concurrency: +/- at each request's start and finish (minute buckets overstate overlap)
    for rid, st, fin, status, pin, pout, job, prog in rows:
        est = (job or {}).get("est_tokens") or (prog or {}).get("est_tokens") or 0
        inp = pin or est
        sm = int(st.timestamp() // 60)
        fm = int((fin or now).timestamp() // 60)
        if sm in b:
            b[sm]["requests"] += 1
            b[sm]["input"] += inp
        if fin and fm in b and pout:
            b[fm]["output"] += pout
        sweep += [(st.timestamp(), 1, inp), ((fin or now).timestamp(), -1, -inp)]
        for m in range(max(sm, t0), min(fm, t1) + 1):
            b[m]["inflight"] += 1
            b[m]["inflight_input"] += inp
        if (job or {}).get("kind") == "state_study" and st >= since:
            pk = (study_pkgs.get(rid) or {})
            runs.append({"id": rid, "state": STATES.get((job or {}).get("state"), ""), "category": (job or {}).get("category"),
                         "chars": pk.get("chars"), "records": pk.get("records"), "datasets": len(pk.get("datasets") or []),
                         "started": st.timestamp(), "finished": fin.timestamp() if fin else None, "status": status,
                         "prompt_tokens": pin, "est_tokens": est, "completion_tokens": pout})
    events = []
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "subq-events.ndjson")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                m = int(e["t"] // 60)
                if m in b:
                    if e["status"] == 429:
                        b[m]["r429"] += 1
                    elif e["status"] == 503:
                        b[m]["r503"] += 1
                    if e["status"] in (429, 503):
                        events.append({"t": e["t"], "status": e["status"], "retry_after": e["headers"].get("retry-after"),
                                       "headers": {k: v for k, v in e["headers"].items() if k.startswith(("x-ratelimit", "ratelimit"))}})
    series = list(b.values())
    peak = {k: max((x[k] for x in series), default=0) for k in ("requests", "input", "output")}
    n = tok = pn = ptok = 0
    for _, dn, dt in sorted(sweep, key=lambda e: (e[0], e[1])):   # finishes before starts at the same instant
        n += dn; tok += dt; pn = max(pn, n); ptok = max(ptok, tok)
    peak.update(inflight=pn, inflight_input=ptok)
    lim = subq_limits.limits()
    shots = {}
    shot_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "img", "runs")
    if os.path.isdir(shot_dir):
        for st in sorted(os.listdir(shot_dir)):
            cap_file = os.path.join(shot_dir, st, "captions.json")
            caps = json.load(open(cap_file)) if os.path.exists(cap_file) else {}
            shots[st] = [{"src": f"/static/img/runs/{st}/{f}", "caption": caps.get(f, "")}
                         for f in sorted(os.listdir(os.path.join(shot_dir, st))) if f.endswith(".png")]
    return jsonify({"minutes": minutes, "series": series, "peak": peak, "limits": lim, "runs": runs, "shots": shots,
                    "data": data,
                    "throttled": events[-50:], "totals": {"requests": sum(x["requests"] for x in series),
                                                          "input": sum(x["input"] for x in series),
                                                          "output": sum(x["output"] for x in series),
                                                          "r429": sum(x["r429"] for x in series)}})
