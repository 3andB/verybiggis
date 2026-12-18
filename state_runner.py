"""State Intelligence Studies on SubQ Savant: queueing, the concurrent runner, and evidence validation.

Each study (state × category) is ONE Savant request holding the category's complete package (state_context).
The runner keeps up to SUBQ_MAX_CONCURRENT requests in flight, admitting each through the shared token
ledger (subq_limits.admit via research._claim), so requests/min, input/output/combined tokens/min,
concurrency, concurrent input tokens and the 4M window are never exceeded. Visitors' questions keep priority:
when one is waiting, the runner admits nothing new. 429/503 answers are retried only after Retry-After.
"""
import hashlib
import json
import os
import re
import threading
import time
from datetime import timedelta

from models import db, ResearchRequest, StateStudy, utcnow
from health_context import STATES as FIPS_USPS, latest_snapshot
import state_context as sc

KIND = "state_study"

STATE_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["answerable", "title", "summary", "discoveries", "cross_dataset_links", "flagged", "stats", "chart",
                 "standouts", "further", "datasets_used", "limitations"],
    "properties": {
        "answerable": {"type": "boolean"},
        "title": {"type": "string"},
        "summary": {"type": "string"},
        "discoveries": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["kind", "title", "text", "geoids", "datasets", "evidence"],
            "properties": {
                "kind": {"type": "string", "enum": ["documented", "correlation", "hypothesis"]},
                "title": {"type": "string"}, "text": {"type": "string"},
                "geoids": {"type": "array", "items": {"type": "string"}},
                "datasets": {"type": "array", "items": {"type": "string"}},
                "evidence": {"type": "array", "items": {
                    "type": "object", "additionalProperties": False,
                    "required": ["dataset", "geoid", "field", "value", "period"],
                    "properties": {"dataset": {"type": "string"}, "geoid": {"type": "string"},
                                   "field": {"type": "string"}, "value": {"type": "string"},
                                   "period": {"type": "string"}}}}}}},
        "cross_dataset_links": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["datasets", "relationship", "strength", "geoids"],
            "properties": {"datasets": {"type": "array", "items": {"type": "string"}},
                           "relationship": {"type": "string"}, "strength": {"type": "string"},
                           "geoids": {"type": "array", "items": {"type": "string"}}}}},
        "flagged": {"type": "array", "items": {"type": "string"}},
        "stats": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["label", "value", "note"],
            "properties": {"label": {"type": "string"}, "value": {"type": "string"}, "note": {"type": "string"}}}},
        "chart": {"type": "object", "additionalProperties": False, "required": ["title", "unit", "rows"],
                  "properties": {"title": {"type": "string"}, "unit": {"type": "string"}, "rows": {"type": "array", "items": {
                      "type": "object", "additionalProperties": False, "required": ["label", "value", "display"],
                      "properties": {"label": {"type": "string"}, "value": {"type": "number"},
                                     "display": {"type": "string"}}}}}},
        "standouts": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["title", "fact", "why", "fips"],
            "properties": {"title": {"type": "string"}, "fact": {"type": "string"}, "why": {"type": "string"},
                           "fips": {"type": "array", "items": {"type": "string"}}}}},
        "further": {"type": "array", "items": {"type": "string"}},
        "datasets_used": {"type": "array", "items": {"type": "string"}},
        "limitations": {"type": "array", "items": {"type": "string"}},
    },
}

STATE_PROMPT = """You are verybiggis, a geographic intelligence analyst. You are given ONE complete State Intelligence
Study package: every record of a set of complementary public datasets for one U.S. state, sourced through GeoAmCan,
at native resolution (tracts, counties, ZIPs, facilities, sites), plus the state's county baseline. Read all of it.

Your job is discovery across datasets, not a statistics summary. Find relationships that only appear when the
datasets are read together: where growth outpaces infrastructure, where hazards, costs and shortages overlap,
where opportunity and need sit side by side, and anything unexpected the evidence supports.

Rules:
- Use only the package. Never invent numbers. Quote figures exactly as they appear, or simple arithmetic on them.
- discoveries: 5-9 items. kind is "documented" (directly stated by the records), "correlation" (a pattern across
  places, described as association) or "hypothesis" (a plausible explanation worth testing; say so). Never present
  a correlation or hypothesis as causation. Each discovery: 2-4 sentences naming places and figures, the geoids
  (5-digit county FIPS or 11-digit tract GEOIDs exactly as in the package) and 2-6 evidence items. evidence.dataset
  is the dataset id from the provenance list (e.g. cdc-places, hrsa-hpsa, acs-detailed); geoid is the row's
  identifier as written; field is the column name; value is the cell value exactly as written; period as written
  (empty string if none).
- Use at least two different datasets in most discoveries: the point is cross-dataset insight.
- cross_dataset_links: 3-6 relationships between datasets (e.g. "tracts with low PLACES checkup rates are
  concentrated in HPSA-designated counties"), with strength described in words and counts ("31 of 44 counties").
- flagged: every county FIPS your discoveries highlight.
- stats: 4 headline numbers. chart: 3-10 comparable rows (counties or groups) for one key comparison.
- standouts: 3-5 short, concrete facts a curious reader would click (1-8 county FIPS each), at least one positive.
- further: 3 follow-up questions about this state. limitations: what the package cannot show (coverage gaps,
  vintages, reductions, forecast zones vs counties, headquarters-only listings, percentiles that cannot be averaged).
- datasets_used: dataset ids you relied on.
- Describe communities respectfully: conditions and needs, not the worth of a place."""


# ---------- queueing ----------

def ready_categories(fips):
    """Studies whose every dataset (primary and complementary) is fully pulled for this state."""
    from models import StateEvidence
    done = {(r.state, r.dataset) for r in StateEvidence.query.filter(StateEvidence.state.in_([fips, "00"]),
                                                                       StateEvidence.status == "complete")}
    out = []
    for cat, (_, _, primary, comp) in sc.STUDIES.items():
        keys = {k.split(":", 1)[0] for k in primary + comp}
        if all((fips, k) in done or ("00", k) in done for k in keys):
            out.append(cat)
    return out


def queue(states, categories=None, echo=print, refresh=False, ready=False, solo=False):
    """solo: only studies too large for the allocation; queued last (priority -1) with their full-window
    package, sent one at a time when nothing else is in flight (research._claim)."""
    """Build and save packages, then queue one Savant request per study. Completed studies are skipped.
    ready=True: only studies whose datasets are all complete (rolling queue while ingestion continues)."""
    from research import STATE_FULL
    snap = latest_snapshot()
    out = []
    for st in states:
        fips = st if st.isdigit() else next(f for f, a in FIPS_USPS.items() if a == st.upper())
        usps = FIPS_USPS[fips]
        cats = categories or list(sc.STUDIES)
        if ready:
            ok = set(ready_categories(fips))
            cats = [c for c in cats if c in ok]
        for cat in cats:
            row = StateStudy.query.filter_by(state=fips, category=cat, part="").first()
            if solo and not (row and row.status == "unavailable" and "regional split" in (row.error or "")):
                continue
            if row and row.status in ("completed", "processing") and not refresh:
                echo(f"{usps} {cat:11s} {row.status}, skipped")
                continue
            if row and row.status == "pending" and row.research_request_id:
                rr = db.session.get(ResearchRequest, row.research_request_id)
                if rr and rr.status == "queued":
                    echo(f"{usps} {cat:11s} already queued (#{rr.id})")
                    continue
            pkg = sc.fit_package(fips, cat)
            path = sc.save_package(pkg)
            name, question = pkg["name"], pkg["question"]
            meta = {k: pkg[k] for k in ("est_tokens", "chars", "records", "datasets", "coverage", "reductions",
                                        "narrowed", "fits", "budget", "counties")}
            meta["path"] = path
            if pkg["datasets"] and not pkg["fits"]:   # never send (or silently cut) a package over the window
                row = row or StateStudy(state=fips, category=cat, part="")
                row.status, row.package = "unavailable", meta
                row.error = f"Package is {pkg['est_tokens']:,} tokens after every documented narrowing step; needs a regional split"
                db.session.add(row)
                db.session.commit()
                echo(f"{usps} {cat:11s} too large ({pkg['est_tokens']:,} tokens), not queued")
                continue
            if not pkg["datasets"]:
                row = row or StateStudy(state=fips, category=cat, part="")
                row.status, row.package, row.error = "unavailable", meta, "No evidence datasets pulled yet"
                db.session.add(row)
                db.session.commit()
                echo(f"{usps} {cat:11s} unavailable (no evidence yet)")
                continue
            q = f"{STATE_FULL.get(usps, usps)} · {name}: {question}"
            ip = "curator-state-" + hashlib.sha256(f"{fips}:{cat}".encode()).hexdigest()[:30]
            rr = ResearchRequest(ip_hash=ip, question=q, cache_key=hashlib.sha256(f"{fips}:{cat}:{time.time()}".encode()).hexdigest(),
                                 snapshot_id=snap.id if snap else None, status="queued", priority=-1 if solo else 0,
                                 heartbeat_at=utcnow(),
                                 job={"kind": KIND, "state": fips, "category": cat, "question": q,
                                      "est_tokens": pkg["est_tokens"], "scope": {"label": f"{usps} {name}"}, **({"solo": True} if solo else {})})
            db.session.add(rr)
            db.session.flush()
            row = row or StateStudy(state=fips, category=cat, part="")
            row.status, row.package, row.research_request_id, row.error, row.result, row.run = \
                "pending", meta, rr.id, None, None, None
            db.session.add(row)
            db.session.commit()
            echo(f"{usps} {cat:11s} queued #{rr.id}: {pkg['est_tokens']:,} tokens, {pkg['records']:,} rows, "
                 f"{len(pkg['datasets'])} datasets{' (narrowed)' if pkg['narrowed'] else ''}")
            out.append(rr.id)
    return out


# ---------- execution ----------

def messages_for(job):
    text_, _ = sc.load_package(job["state"], job["category"])
    return [{"role": "system", "content": STATE_PROMPT},
            {"role": "user", "content": text_ + "\n\nStudy this package now and answer in the schema."}], len(text_)


_num = re.compile(r"-?\d[\d,]*\.?\d*")


def _numbers(s):
    out = []
    for m in _num.findall(str(s)):
        try:
            out.append(float(m.replace(",", "")))
        except ValueError:
            pass
    return out


def _matches(value, known):
    if str(value).strip() in known:
        return True
    nums = _numbers(value)
    if not nums:
        return False
    kn = [float(k) for k in known if _num.fullmatch(k.replace(",", "") if isinstance(k, str) else str(k))]
    return any(abs(n - k) <= max(0.005 * abs(k), 0.051) for n in nums for k in kn)


def _in_text(v, text_):
    """Is this number written in the package (as integer, with separators, or to 1-2 decimals)?"""
    try:
        v = float(v)
    except (TypeError, ValueError):
        return False
    forms = {f"{v:g}", f"{v:.1f}", f"{v:.2f}", f"{v:,.0f}", f"{v:,.1f}", f"{v:,.2f}"}
    if v == int(v):
        forms |= {str(int(v)), f"{int(v):,}"}
    return any(re.search(rf"(?<![\d.]){re.escape(f)}(?![\d])", text_) for f in forms)


def chart_rows_checked(chart, text_, state_abbr):
    """Keep chart rows whose value is in the package and that do not name another state."""
    other = re.compile(r",\s*([A-Z]{2})\b")
    keep, dropped = [], 0
    for r in (chart or {}).get("rows") or []:
        names = other.findall(f"{r.get('label')} {r.get('display')}")
        if any(n != state_abbr for n in names) or not _in_text(r.get("value"), text_):
            dropped += 1
            continue
        keep.append(r)
    return {**(chart or {}), "rows": keep}, dropped


def validate(raw, fips, category, index, datasets, text_=None):
    """Check geoids, evidence values and dataset ids against the package. Unverifiable items are removed."""
    from state_dedicated import counties
    cset = set(counties(fips))
    base = {d.split(":")[0] for d in datasets}
    known_geo = set(cset)
    for d in index.values():
        known_geo.update(g for g in d if g.startswith(fips))
    checks = {"geoids": 0, "geoids_dropped": 0, "evidence": 0, "evidence_verified": 0, "evidence_dropped": 0,
              "discoveries_dropped": 0}

    def geo_ok(g):
        g = str(g).strip()
        if g.startswith("0500000US") or g.startswith("1400000US"):
            g = g.split("US", 1)[1]
        return g if g in known_geo else None

    discoveries, rejected = [], []
    for d in raw.get("discoveries") or []:
        gs = []
        for g in d.get("geoids") or []:
            checks["geoids"] += 1
            ok = geo_ok(g)
            if ok:
                gs.append(ok)
            else:
                checks["geoids_dropped"] += 1
        ev_ok = []
        for e in d.get("evidence") or []:
            checks["evidence"] += 1
            ds = str(e.get("dataset") or "").split(":")[0]
            g = str(e.get("geoid") or "")
            vals = (index.get(ds) or {}).get(g) or (index.get(ds) or {}).get(geo_ok(g) or "")
            if ds in base and vals is not None and (_matches(e.get("value"), set(vals)) or not _numbers(e.get("value"))):
                checks["evidence_verified"] += 1
                ev_ok.append({**e, "verified": True})
            elif ds in base and g and (geo_ok(g) or g in (index.get(ds) or {})):
                # place is real but the value could not be matched to a stored cell: kept, marked unverified
                ev_ok.append({**e, "verified": False})
            else:
                checks["evidence_dropped"] += 1
                rejected.append({**e, "reason": "dataset not in package" if ds not in base else "identifier not found"})
        if not any(e["verified"] for e in ev_ok):
            checks["discoveries_dropped"] += 1
            continue
        discoveries.append({**d, "geoids": gs, "evidence": ev_ok,
                            "datasets": [x for x in d.get("datasets") or [] if x.split(":")[0] in base]})
    flagged = [g for g in (raw.get("flagged") or []) if g in cset]
    readable = lambda v: bool(re.search(r"[0-9A-Za-z]", str(v or ""))) and not re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", str(v))
    bad_stats = [x for x in raw.get("stats") or [] if not (readable(x.get("value")) and readable(x.get("label")))]
    checks["stats_dropped"] = len(bad_stats)
    raw = {**raw, "stats": [x for x in raw.get("stats") or [] if x not in bad_stats],
           "chart": {**(raw.get("chart") or {}), "rows": [x for x in (raw.get("chart") or {}).get("rows") or []
                                                          if readable(x.get("label")) and readable(x.get("display"))]}}
    links = [{**l, "geoids": [geo_ok(g) for g in l.get("geoids") or [] if geo_ok(g)],
              "datasets": [x for x in l.get("datasets") or [] if x.split(":")[0] in base]}
             for l in raw.get("cross_dataset_links") or []]
    standouts = [{**s, "fips": [g for g in s.get("fips") or [] if g in cset]} for s in raw.get("standouts") or []]
    if text_ is not None:
        raw["chart"], checks["chart_rows_dropped"] = chart_rows_checked(raw.get("chart"), text_, FIPS_USPS[fips])
    return {**raw, "discoveries": discoveries, "flagged": flagged, "cross_dataset_links": links,
            "standouts": [s for s in standouts if s["fips"]],
            "datasets_used": [x for x in raw.get("datasets_used") or [] if x.split(":")[0] in base],
            "validation": checks, "rejected_evidence": rejected[:60]}


def execute(app, row_id):
    """Run one admitted state study (called by research._execute for job.kind == state_study)."""
    from research import _heartbeat, _save_progress
    from subq_client import chat_json, EmptyAnswer
    t0 = time.monotonic()
    row = db.session.get(ResearchRequest, row_id)
    job = row.job
    study = StateStudy.query.filter_by(research_request_id=row_id).first()
    if study:
        study.status = "processing"
        db.session.commit()
    state = {"phase": "sending", "started": utcnow().isoformat(), "reasoning_chunks": 0, "tokens": 0,
             "waiting": 0, "est_tokens": job.get("est_tokens"), "reserved_out": sc.OUT_RESERVE, "kind": KIND}
    stop = threading.Event()
    threading.Thread(target=_heartbeat, args=(app, row_id, stop), daemon=True).start()
    waited = [0]
    try:
        msgs, chars = messages_for(job)
        row.context_chars = chars
        db.session.commit()
        _save_progress(row_id, state)
        last = [time.monotonic()]

        def on_progress(kind, value):
            if kind == "connected":
                state["phase"] = "reading"
            elif kind == "reasoning":
                state["phase"], state["reasoning_chunks"] = "reasoning", value
            elif kind == "first_token":
                state["phase"] = "writing"
            elif kind == "tokens":
                state["tokens"] = value
            elif kind == "waiting":
                state["waiting"] = value
                waited[0] += value or 0
                state["phase"] = "waiting" if value else "sending"
            if kind in ("connected", "first_token", "waiting") or time.monotonic() - last[0] > 3:
                last[0] = time.monotonic()
                _save_progress(row_id, state)

        try:
            raw, usage, model = chat_json(msgs, STATE_SCHEMA, max_tokens=sc.OUT_RESERVE, on_progress=on_progress)
        except EmptyAnswer:
            state["note"] = "SubQ returned no answer; retrying once"
            raw, usage, model = chat_json(msgs, STATE_SCHEMA, max_tokens=sc.OUT_RESERVE, on_progress=on_progress)
        state["phase"] = "validating"
        _save_progress(row_id, state)
        pkg_text, index = sc.load_package(job["state"], job["category"])
        study = StateStudy.query.filter_by(research_request_id=row_id).first()
        pkg = (study.package if study else {}) or {}
        result = validate(raw, job["state"], job["category"], index, pkg.get("datasets") or [], pkg_text)
        dur = time.monotonic() - t0
        prompt = usage.get("prompt_tokens")
        run = {"prompt_tokens": prompt, "completion_tokens": usage.get("completion_tokens"),
               "reasoning_tokens": (usage.get("completion_tokens_details") or {}).get("reasoning_tokens"),
               "records": pkg.get("records"), "datasets": len(pkg.get("datasets") or []),
               "context_window": sc.WINDOW, "utilization": round(prompt / sc.WINDOW, 4) if prompt else None,
               "duration_s": round(dur, 1), "model": model, "single_request": True,
               "complete_package": not pkg.get("narrowed"), "narrowed": pkg.get("narrowed") or [],
               "est_tokens": job.get("est_tokens"), "waited_for_capacity_s": waited[0],
               "started_at": row.started_at.isoformat() if row.started_at else None, "finished_at": utcnow().isoformat()}
        row = db.session.get(ResearchRequest, row_id)
        row.status, row.finished_at = "done", utcnow()
        row.result = {"title": result.get("title"), "summary": result.get("summary"), "kind": KIND,
                      "answerable": result.get("answerable"), "question": job.get("question"),
                      "standouts": result.get("standouts"), "flagged": result.get("flagged"),
                      "discoveries": len(result.get("discoveries") or []),
                      "context": {**run, "latency_s": run["duration_s"]}}
        row.prompt_tokens, row.completion_tokens = prompt, usage.get("completion_tokens")
        row.reasoning_tokens = run["reasoning_tokens"]
        row.latency_ms = int(dur * 1000)
        row.progress = dict(state, phase="done")
        if study:
            study.status, study.result, study.run, study.finished_at, study.error = "completed", result, run, utcnow(), None
        db.session.commit()
    except Exception as exc:  # noqa: BLE001
        app.logger.exception("State study job %s failed", row_id)
        db.session.rollback()
        row = db.session.get(ResearchRequest, row_id)
        row.status, row.error, row.finished_at = "error", str(exc)[:4000], utcnow()
        row.latency_ms = int((time.monotonic() - t0) * 1000)
        study = StateStudy.query.filter_by(research_request_id=row_id).first()
        if study:
            study.status, study.error = "error", str(exc)[:2000]
        db.session.commit()
    finally:
        stop.set()


# ---------- the concurrent runner (its own process: `flask run-state-studies`) ----------

def run_forever(app, max_concurrent=None, echo=print, idle_exit=False):
    from research import _claim
    import subq_limits
    cap = max_concurrent or subq_limits.limits()["concurrent"]
    inflight = {}
    lock = threading.Lock()

    def work(rid):
        try:
            with app.app_context():
                execute(app, rid)
        finally:
            with lock:
                inflight.pop(rid, None)

    last_report = 0
    while True:
        admitted = 0
        with lock:
            n = len(inflight)
        while n < cap:
            with app.app_context():
                rid = _claim(only=KIND)
            if not rid:
                break
            with lock:
                inflight[rid] = time.monotonic()
                n = len(inflight)
            threading.Thread(target=work, args=(rid,), daemon=True, name=f"state-study-{rid}").start()
            admitted += 1
            echo(f"admitted #{rid} ({n} in flight)")
            time.sleep(0.5)
        if time.monotonic() - last_report > 30:
            last_report = time.monotonic()
            with app.app_context():
                q = ResearchRequest.query.filter(ResearchRequest.status == "queued",
                                                 ResearchRequest.job["kind"].as_string() == KIND).count()
                u = subq_limits.usage(utcnow(), timedelta(seconds=90))
            echo(f"in flight {n}, queued {q}, ledger {u}")
            if idle_exit and n == 0 and q == 0:
                return
        time.sleep(2)
