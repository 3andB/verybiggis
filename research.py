"""/api: live research (SSE), real healthcare map layers, facility points."""
import hashlib
import json
import os
import random
import re
import threading
import time
from datetime import datetime, timedelta

from flask import Blueprint, Response, current_app, jsonify, request, stream_with_context
from sqlalchemy import text

from extensions import csrf, db
from health_context import FORMULAS as HEALTH_FORMULAS, latest_snapshot
from models import ContextSnapshot, CountyHealth, HealthFacility, ResearchRequest, utcnow
from research_context import DATASETS, get_package
from openai_client import chat_json as openai_chat_json
from subq_client import SubQError, chat_json

bp = Blueprint("api", __name__, url_prefix="/api")
csrf.exempt(bp)

# SubQ tokens are unlimited for the contest: no per-visitor SubQ quota (0 = off).
PER_IP_HOUR = int(os.environ.get("RESEARCH_PER_IP_HOUR", "0"))
# SubQ caps *concurrent input tokens* per account; one ~2.8M-token package fills it, so analyses run
# one at a time from a Postgres-backed FIFO queue. Raise if SubQ raises our concurrency limit.
SUBQ_CONCURRENT = int(os.environ.get("SUBQ_CONCURRENT", "1"))
QUEUE_MAX_S = int(os.environ.get("SUBQ_QUEUE_MAX", "1500"))
QUEUE_HEARTBEAT = timedelta(seconds=60)
# Public line: the next analysis starts this long after the previous SubQ analysis finished.
SUBQ_COOLDOWN = timedelta(seconds=int(os.environ.get("SUBQ_COOLDOWN_S", "120")))
SUBQ_WINDOW = 4_000_000
MAX_QUESTION = 500
STALE_AFTER = timedelta(minutes=30)

# Map metrics the answer can switch the map to (all backed by real snapshot values)
LAYER_METRICS = {
    "shortage": {"label": "Healthcare access gap", "short": "Access gap", "unit": "index, 0–100 (higher = larger gap)",
                 "fmt": "int", "sense": "need", "ramp": "ember"},
    "providers": {"label": "Primary care physicians", "short": "Primary care", "unit": "per 10,000 residents",
                  "fmt": "one", "sense": "good", "ramp": "tide"},
    "drive": {"label": "Distance to nearest emergency department", "short": "ER distance",
              "unit": "miles, straight-line", "fmt": "int", "sense": "need", "ramp": "ember"},
    "share65": {"label": "Residents 65 and older", "short": "Aging", "unit": "% of residents",
                "fmt": "pct", "sense": "neutral", "ramp": "ember"},
    "poverty": {"label": "Below 150% of poverty line", "short": "Low income", "unit": "% of residents",
                "fmt": "pct", "sense": "need", "ramp": "ember"},
    "uninsured": {"label": "Uninsured residents", "short": "Uninsured", "unit": "% of residents",
                  "fmt": "pct", "sense": "need", "ramp": "ember"},
    "density": {"label": "Population density", "short": "Density", "unit": "people per sq mi",
                "fmt": "int", "sense": "neutral", "ramp": "tide", "log": True},
}

SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["answerable", "title", "summary", "metric", "findings", "flagged", "stats", "chart",
                 "needs", "further", "datasets_used", "limitations"],
    "properties": {
        "answerable": {"type": "boolean"},
        "title": {"type": "string"},
        "summary": {"type": "string"},
        "metric": {"type": "string", "enum": list(LAYER_METRICS)},
        "findings": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["region", "title", "text", "fips"],
            "properties": {"region": {"type": "string"}, "title": {"type": "string"}, "text": {"type": "string"},
                           "fips": {"type": "array", "items": {"type": "string"}}}}},
        "flagged": {"type": "array", "items": {"type": "string"}},
        "stats": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["label", "value", "note"],
            "properties": {"label": {"type": "string"}, "value": {"type": "string"}, "note": {"type": "string"}}}},
        "chart": {"type": "object", "additionalProperties": False, "required": ["title", "unit", "rows"],
                  "properties": {"title": {"type": "string"}, "unit": {"type": "string"}, "rows": {"type": "array", "items": {
                      "type": "object", "additionalProperties": False, "required": ["label", "value", "display"],
                      "properties": {"label": {"type": "string"}, "value": {"type": "number"},
                                     "display": {"type": "string"}}}}}},
        "needs": {"type": "array", "items": {"type": "string"}},
        "further": {"type": "array", "items": {"type": "string"}},
        "datasets_used": {"type": "array", "items": {"type": "string", "enum": list(DATASETS)}},
        "limitations": {"type": "array", "items": {"type": "string"}},
    },
}

SYSTEM_PROMPT = """You are verybiggis, a geographic intelligence analyst for U.S. healthcare access.
You are given ONE complete national context package: every U.S. county with health-workforce, vulnerability and
facility indicators, every CMS hospital, every HRSA health-center site, every CMS nursing home and every census
tract's social-vulnerability profile, all sourced through GeoAmCan. Analyse across the whole package at once:
compare places nationally, find regional patterns, and use tracts or facility rows when they sharpen a finding.

Rules:
- Use only the package. Never invent numbers; quote figures as they appear or as simple arithmetic on them.
- County FIPS codes in findings/flagged must be exact 5-digit codes from the counties table.
- findings: 2-5 regional or thematic findings, each with the counties that support it (up to ~60 FIPS each).
  Write each text as 2-4 plain sentences with specific counties, figures and comparisons to national medians.
- flagged: every county your answer highlights (up to ~400).
- metric: the map layer that best shows your answer: distance / emergency care -> drive; doctors, clinicians or
  provider supply -> providers; overall access or need -> shortage; older adults -> share65; poverty -> poverty;
  insurance -> uninsured. Use density ONLY when the question is about where people live or population density.
- stats: 3-4 headline numbers (value as a short display string). chart: 3-8 comparable rows, include a national
  median or average row when meaningful; value is numeric, display is formatted.
- needs: concrete, practical needs the evidence points to. further: 3 good follow-up questions.
- If the data cannot answer the question, set answerable=false, explain why in summary, and suggest what could be
  asked instead. Out-of-scope requests (non-geographic, harmful, or unrelated to communities) get answerable=false.
- Plan briefly and keep reasoning focused on the evidence the question needs; then answer within the schema.
- Describe communities respectfully: conditions and needs, not the worth of a place. Note uncertainty honestly
  (e.g. straight-line distance is not drive time; AHRF counts can lag)."""


def _ip_hash():
    ip = request.remote_addr or "?"
    return hashlib.sha256((current_app.config["SECRET_KEY"] + ip).encode()).hexdigest()


def _sse(event, data):
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


def _clean_history(history):
    out = []
    for h in (history or [])[-4:]:
        if not isinstance(h, dict):
            continue
        out.append({"question": str(h.get("question", ""))[:MAX_QUESTION],
                    "summary": str(h.get("summary", ""))[:1200],
                    "flagged": [str(f)[:5] for f in (h.get("flagged") or [])[:60]]})
    return out


def _user_tail(question, ctx, history, pkg):
    parts = []
    if history:
        parts.append("## Conversation so far")
        for i, h in enumerate(history, 1):
            parts.append(f"Q{i}: {h['question']}\nA{i} summary: {h['summary']}\nA{i} flagged: {' '.join(h['flagged'])}")
    sel = ctx.get("selection")
    if isinstance(sel, str) and sel in pkg["fips"]:
        parts.append(f"## Map selection\nThe user currently has {pkg['fips'][sel]} (FIPS {sel}) selected.")
    parts.append(f"## Question\n{question}")
    return "\n\n".join(parts)


_METRIC_WORDS = [("drive", r"\b(distance|far|miles|drive|travel|emergency|\ber\b|hospital)"),
                 ("providers", r"\b(doctor|physician|clinician|provider|primary.care|pcp)"),
                 ("uninsured", r"\b(insur|uninsur|coverage)"), ("share65", r"\b(older|elder|senior|65|aging|ageing)"),
                 ("poverty", r"\b(poverty|poor|income)")]


def _metric_for(question):
    for metric, pat in _METRIC_WORDS:
        if re.search(pat, question, re.I):
            return metric
    return "shortage"


def _validate(raw, pkg, question, usage, model, latency_s):
    known = pkg["fips"]

    def clean(lst, cap):
        seen = []
        for f in lst or []:
            f = re.sub(r"\D", "", str(f)).zfill(5)
            if f in known and f not in seen:
                seen.append(f)
            if len(seen) >= cap:
                break
        return seen

    findings = []
    for i, f in enumerate((raw.get("findings") or [])[:6]):
        fips = clean(f.get("fips"), 300)
        findings.append({"id": f"f{i}", "region": f.get("region") or f.get("title") or "Finding",
                         "title": f.get("title") or f.get("region") or "", "text": f.get("text") or "",
                         "fips": fips, "count": len(fips)})
    flagged = clean((raw.get("flagged") or []) + [x for f in findings for x in f["fips"]], 600)
    metric = raw.get("metric") if raw.get("metric") in LAYER_METRICS else "shortage"
    if metric == "density" and not re.search(r"\b(density|dense|populat|where people live|crowd)", question, re.I):
        metric = _metric_for(question)
    rows = []
    for r in (raw.get("chart") or {}).get("rows", [])[:10]:
        label = str(r.get("label", ""))
        rows.append({"label": label, "value": float(r.get("value") or 0), "display": r.get("display") or "",
                     "tone": "base" if re.search(r"national|median|average|u\.s\.", label, re.I) else "warm"})
    used = [DATASETS[k] for k in dict.fromkeys(raw.get("datasets_used") or []) if k in DATASETS]
    prompt_tokens = usage.get("prompt_tokens")
    details = usage.get("completion_tokens_details") or {}
    sec = {s["key"]: s for s in pkg["sections"]}
    total_rows = sum(s["rows"] for s in pkg["sections"])
    context = {
        "model": model, "measured": prompt_tokens is not None,
        "prompt_tokens": prompt_tokens, "est_tokens": pkg["est_tokens"], "chars": pkg["chars"],
        "completion_tokens": usage.get("completion_tokens"), "reasoning_tokens": details.get("reasoning_tokens"),
        "latency_s": round(latency_s, 1), "window": SUBQ_WINDOW,
        "sections": [{k: s[k] for k in ("key", "label", "rows", "est_tokens")} for s in pkg["sections"]],
        "rows": total_rows, "snapshot": pkg["snapshot_id"], "built_at": pkg["built_at"],
    }
    tokens_txt = (f"{prompt_tokens:,} tokens sent to SubQ Savant (measured)" if prompt_tokens
                  else f"≈ {pkg['est_tokens']:,} tokens (estimated)")
    return {
        "id": f"r{int(time.time() * 1000):x}", "question": question, "intent": "live", "topic": "healthcare",
        "metric": metric, "year": 2024, "state": None,
        "title": raw.get("title") or "Research result", "summary": raw.get("summary") or "",
        "answerable": bool(raw.get("answerable", True)),
        "findings": findings, "stats": (raw.get("stats") or [])[:6],
        "chart": {"title": (raw.get("chart") or {}).get("title") or LAYER_METRICS[metric]["label"],
                  "unit": (raw.get("chart") or {}).get("unit") or "", "rows": rows},
        "needs": (raw.get("needs") or [])[:6], "further": (raw.get("further") or [])[:4],
        "scenario": False, "evidence": used or list(DATASETS.values())[:3], "flagged": flagged,
        "simulated": False, "context": context,
        "transparency": {
            "datasets": used or list(DATASETS.values()),
            "areas": (f"{sec.get('counties', {}).get('rows', 0):,} counties"
                      + (f", {sec['tracts']['rows']:,} census tracts" if "tracts" in sec else "")
                      + " — the whole United States in one context"),
            "records": f"{total_rows:,} rows across {len(pkg['sections'])} tables",
            "tokens": tokens_txt,
            "vintage": "SVI 2022 · AHRF 2024–25 · CMS Nov 2026 · HRSA Nov 2026",
            "limitations": (raw.get("limitations") or [])[:6] + pkg["notes"] + [
                "Distance to emergency care is straight-line from a county's internal point, not road drive time.",
                "AI-generated analysis: verify important figures against the cited sources before acting on them.",
            ],
        },
    }


# ---------------------------------------------------------------------------------------------
# Public analysis jobs. A question that needs SubQ becomes a row in research_requests:
# queued -> running -> done/error. A dispatcher thread in every web worker claims the next job
# (FIFO, SUBQ_CONCURRENT at a time, SUBQ_COOLDOWN after the previous one) and runs it to the
# end even if the asker leaves. Live progress is saved to the row, so the asker's stream, the
# public stage and other workers all read the same state.

RUN_HEARTBEAT = timedelta(seconds=90)
QUEUE_EXPIRE = timedelta(hours=int(os.environ.get("SUBQ_QUEUE_EXPIRE_H", "2")))
_PARTIAL_TITLE = re.compile(r'"title"\s*:\s*"((?:[^"\\]|\\.)*)"')
_PARTIAL_REGION = re.compile(r'"region"\s*:\s*"((?:[^"\\]|\\.)*)"')


def _partial(text_):
    """Title and finding regions from a JSON answer that is still being written."""
    t = _PARTIAL_TITLE.search(text_)
    return {"title": t.group(1)[:200] if t else None,
            "regions": [m.group(1)[:80] for m in _PARTIAL_REGION.finditer(text_)][:8]}


def _save_progress(row_id, progress):
    db.session.execute(text("UPDATE research_requests SET progress=CAST(:p AS json), heartbeat_at=now() WHERE id=:i"),
                       {"p": json.dumps(progress), "i": row_id})
    db.session.commit()


def _heartbeat(app, row_id, stop: threading.Event):
    """Keeps a running job alive while SubQ prefills (no stream events for minutes)."""
    with app.app_context():
        while not stop.wait(15):
            try:
                db.session.execute(text("UPDATE research_requests SET heartbeat_at=now() WHERE id=:i AND status='running'"),
                                   {"i": row_id})
                db.session.commit()
            except Exception:  # noqa: BLE001
                db.session.rollback()


def _execute(app, row_id):
    """Run one claimed job to completion; result or error is saved on the row."""
    t0 = time.monotonic()
    row = db.session.get(ResearchRequest, row_id)
    job = row.job or {}
    state = {"phase": "sending", "started": (row.heartbeat_at or utcnow()).isoformat(), "reasoning_chunks": 0,
             "tokens": 0, "waiting": 0, "partial": {}}
    stop = threading.Event()
    threading.Thread(target=_heartbeat, args=(app, row_id, stop), daemon=True).start()
    try:
        pkg = get_package(db.session.get(ContextSnapshot, row.snapshot_id))
        db.session.execute(text("UPDATE research_requests SET context_chars=:c WHERE id=:i"), {"c": pkg["chars"], "i": row_id})
        _save_progress(row_id, state)
        messages = [{"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": pkg["text"] + "\n\n" + _user_tail(job.get("question") or row.question,
                                                                                   job.get("ctx") or {}, [], pkg)}]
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
            elif kind == "content":
                state["partial"] = _partial(value)
            elif kind == "waiting":
                state["waiting"] = value
                state["phase"] = "waiting" if value else "sending"
            if kind in ("connected", "first_token", "waiting") or time.monotonic() - last[0] > 2:
                last[0] = time.monotonic()
                _save_progress(row_id, state)

        room = SUBQ_WINDOW - int(pkg["est_tokens"] * 1.02) - 20_000
        raw, usage, model = chat_json(messages, SCHEMA, max_tokens=int(os.environ.get("SUBQ_MAX_TOKENS") or room),
                                      on_progress=on_progress)
        state["phase"] = "validating"
        _save_progress(row_id, state)
        result = _validate(raw, pkg, row.question, usage, model, time.monotonic() - t0)
        row = db.session.get(ResearchRequest, row_id)
        row.status, row.result, row.finished_at = "done", result, utcnow()
        row.prompt_tokens = usage.get("prompt_tokens")
        row.completion_tokens = usage.get("completion_tokens")
        row.reasoning_tokens = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
        row.latency_ms = int((time.monotonic() - t0) * 1000)
        row.progress = dict(state, phase="done")
        db.session.commit()
    except Exception as exc:  # noqa: BLE001 — every failure is reported on the row
        app.logger.exception("Research job %s failed", row_id)
        db.session.rollback()
        row = db.session.get(ResearchRequest, row_id)
        row.status, row.error, row.finished_at = "error", str(exc)[:4000], utcnow()
        row.latency_ms = int((time.monotonic() - t0) * 1000)
        db.session.commit()
    finally:
        stop.set()


def _cooldown_left(now):
    last_done = (db.session.query(db.func.max(ResearchRequest.finished_at))
                 .filter(ResearchRequest.context_chars.isnot(None), ResearchRequest.status.in_(["done", "error"]))
                 .scalar())
    return max(0, round(((last_done + SUBQ_COOLDOWN) - now).total_seconds())) if last_done else 0


def _recover(now):
    """Jobs whose worker died go back in line once; very old queued jobs expire."""
    for r in ResearchRequest.query.filter(ResearchRequest.status == "running",
                                          ResearchRequest.heartbeat_at < now - RUN_HEARTBEAT):
        if (r.attempts or 0) < 2:
            r.status, r.progress = "queued", None
        else:
            r.status, r.error, r.finished_at = "error", "interrupted (server restarted)", now
    ResearchRequest.query.filter(ResearchRequest.status == "queued", ResearchRequest.created_at < now - QUEUE_EXPIRE) \
        .update({"status": "error", "error": "expired while waiting in line", "finished_at": now},
                synchronize_session=False)


def _claim():
    """Under a transaction lock: claim the next queued job if a SubQ slot is free. Returns its id."""
    db.session.execute(text("SELECT pg_advisory_xact_lock(724001)"))
    now = utcnow()
    _recover(now)
    running = ResearchRequest.query.filter(ResearchRequest.status == "running",
                                           ResearchRequest.heartbeat_at >= now - RUN_HEARTBEAT).count()
    nxt = None
    if running < SUBQ_CONCURRENT and _cooldown_left(now) == 0:
        nxt = ResearchRequest.query.filter_by(status="queued").order_by(ResearchRequest.id).first()
        if nxt:
            nxt.status, nxt.heartbeat_at, nxt.attempts = "running", now, (nxt.attempts or 0) + 1
            nxt.progress = {"phase": "sending", "started": now.isoformat()}
    db.session.commit()
    return nxt.id if nxt else None


_dispatcher = {"started": False}
_dispatcher_lock = threading.Lock()


def _dispatch_loop(app):
    time.sleep(random.uniform(0.5, 2.5))  # spread workers
    while True:
        rid = None
        try:
            with app.app_context():
                rid = _claim()
                if rid:
                    _execute(app, rid)
        except Exception:  # noqa: BLE001
            app.logger.exception("Research dispatcher error")
        finally:
            if not rid:
                time.sleep(2)


@bp.before_app_request
def _start_dispatcher():
    if _dispatcher["started"] or os.environ.get("RESEARCH_DISPATCHER", "1") != "1":
        return
    with _dispatcher_lock:
        if not _dispatcher["started"]:
            _dispatcher["started"] = True
            threading.Thread(target=_dispatch_loop, args=(current_app._get_current_object(),),
                             daemon=True, name="subq-dispatcher").start()


def _eta_s():
    rows = (ResearchRequest.query.filter(ResearchRequest.status == "done", ResearchRequest.latency_ms.isnot(None),
                                         ResearchRequest.context_chars.isnot(None))
            .order_by(ResearchRequest.id.desc()).limit(5).all())
    lat = sorted(r.latency_ms / 1000 for r in rows)
    return round(lat[len(lat) // 2]) if lat else 480


def _line_position(row):
    ahead = ResearchRequest.query.filter(ResearchRequest.status == "queued", ResearchRequest.id < row.id).count()
    running = ResearchRequest.query.filter(ResearchRequest.status == "running",
                                           ResearchRequest.heartbeat_at >= utcnow() - RUN_HEARTBEAT).count()
    return ahead + running


def _elapsed_since(iso_or_dt):
    if not iso_or_dt:
        return 0
    dt = datetime.fromisoformat(iso_or_dt) if isinstance(iso_or_dt, str) else iso_or_dt
    return max(0, round((utcnow() - dt).total_seconds()))


def _live_fields(row, eta):
    p = row.progress or {}
    return {"phase": p.get("phase") or "sending", "elapsed": _elapsed_since(p.get("started") or row.heartbeat_at),
            "reasoning_chunks": p.get("reasoning_chunks") or 0, "tokens": p.get("tokens") or 0,
            "first_token": p.get("phase") in ("writing", "validating"), "waiting": p.get("waiting") or 0,
            "partial": p.get("partial") or {}, "eta": eta}


def _follow_job(row_id, ctx_info):
    """SSE for one job until it finishes: place in line, then live progress, then the result."""
    t0 = time.monotonic()
    eta = _eta_s()
    while True:
        db.session.expire_all()
        row = db.session.get(ResearchRequest, row_id)
        if row is None:
            yield _sse("error", {"error": "This analysis is no longer available."})
            return
        if row.status == "queued":
            yield _sse("stage", {"id": "queue", "job_id": row_id, "context": ctx_info, "question": row.question,
                                 "position": _line_position(row), "cooldown": _cooldown_left(utcnow()),
                                 "elapsed": _elapsed_since(row.created_at), "eta": eta})
        elif row.status == "running":
            yield _sse("stage", {"id": "analyze", "job_id": row_id, "context": ctx_info, **_live_fields(row, eta)})
        elif row.status == "done" and row.result:
            yield _sse("stage", {"id": "validate", "job_id": row_id})
            yield _sse("stage", {"id": "prepare", "job_id": row_id, "context": row.result.get("context")})
            yield _sse("result", row.result)
            return
        else:
            err = row.error or "Research could not be completed."
            yield _sse("error", {"error": err if err.startswith(("SubQ", "expired", "interrupted")) else
                                 "Research could not be completed."})
            return
        if time.monotonic() - t0 > 3600:
            yield _sse("error", {"error": "Still waiting after an hour — please check the public analysis panel."})
            return
        time.sleep(2)


def _enqueue(ip, public_q, snap_id, selection, ctx):
    """Returns (mode, row_id_or_cached_row): cached | shared | replaced | queued."""
    key = _cache_key(public_q, snap_id, selection, [])
    hit = _cached(key)
    if hit:
        return "cached", hit
    db.session.execute(text("SELECT pg_advisory_xact_lock(724001)"))
    now = utcnow()
    leader = (ResearchRequest.query.filter(ResearchRequest.cache_key == key,
                                           ResearchRequest.status.in_(["queued", "running"]))
              .order_by(ResearchRequest.id).first())
    if leader:
        db.session.commit()
        return "shared", leader.id
    job = {"question": public_q, "ctx": {"selection": selection, "topic": ctx.get("topic"), "year": ctx.get("year")}}
    mine = (ResearchRequest.query.filter_by(ip_hash=ip, status="queued").order_by(ResearchRequest.id).first())
    if mine:  # refine while waiting: keep the place in line, swap the question
        mine.question, mine.cache_key, mine.job, mine.heartbeat_at = public_q, key, job, now
        db.session.commit()
        return "replaced", mine.id
    row = ResearchRequest(ip_hash=ip, question=public_q, cache_key=key, snapshot_id=snap_id, status="queued",
                          heartbeat_at=now, job=job, attempts=0)
    db.session.add(row)
    db.session.commit()
    return "queued", row.id


CHAT_PER_IP_HOUR = int(os.environ.get("CHAT_PER_IP_HOUR", "60"))

ROUTER_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["route", "reply", "question", "suggestions"],
    "properties": {
        "route": {"type": "string", "enum": ["chat", "analyze"]},
        "reply": {"type": "string"},
        "question": {"type": "string"},
        "suggestions": {"type": "array", "items": {"type": "string"}},
    },
}

ROUTER_PROMPT = """You are the conversational front desk of verybiggis, a geographic intelligence app about U.S.
healthcare access. Heavy national analysis is done by SubQ Savant, which reads a ~2-3 million token package with
every county, hospital, health-center site, nursing home and census tract (data from GeoAmCan). You decide each turn.

route = "chat" when you can answer well right now from what you are given: greetings, how the app works, what a
dataset/indicator/method means, clarifying or explaining the previous answer, or a fact about the selected county or
the counties listed from the previous answer (their full rows are below). Reply in 1-4 short, friendly paragraphs of
plain text (no markdown tables). Use only numbers present below; never invent figures.

route = "analyze" when answering needs comparing, ranking, finding or aggregating across many places (national,
state or regional), or data not shown below. Then write question: a standalone, specific version of the user's
request (resolve "there", "those counties", "that" from the conversation) for SubQ. That question is shown PUBLICLY
on the map for every visitor, so write it as one clear, natural question a person would ask (at most 30 words; no
method instructions, rankings recipes or column lists — SubQ already knows the data), and never include names, contact
details or anything personal about the user. For analyze,
reply is a short note (1-2 sentences) to the user about what happens next, using the system status below: e.g. that
SubQ is busy with another public analysis, roughly how long that has left and their place in line, and an invitation
to sharpen the question while they wait. If the user already has a question waiting in line (see status) and is now
refining it, route "analyze" with the improved full question: it replaces their waiting question and keeps their place.

While SubQ is busy, be a helpful companion: you can explain what the current public analysis is evaluating and why,
what the data package contains, how the Healthcare access gap index is built, and help the user build a better
question. Use only the facts given below.

Out-of-scope or harmful requests: route "chat" and politely steer back to communities and healthcare access.
suggestions: up to 3 short follow-up questions the user might ask next (empty list is fine)."""


def _status_block(ip):
    """What the chat should know about the public analysis line right now."""
    now = utcnow()
    eta = _eta_s()
    lines = ["## System status (public analysis line)"]
    running = (ResearchRequest.query.filter(ResearchRequest.status == "running",
                                            ResearchRequest.heartbeat_at >= now - RUN_HEARTBEAT).first())
    if running:
        lf = _live_fields(running, eta)
        lines.append(f"SubQ is BUSY analysing: \"{running.question}\" — phase {lf['phase']}, running "
                     f"{lf['elapsed'] // 60} min {lf['elapsed'] % 60} s; typical run about {eta // 60} min.")
    else:
        lines.append("SubQ is idle right now.")
    waiting = ResearchRequest.query.filter_by(status="queued").order_by(ResearchRequest.id).all()
    lines.append(f"Questions waiting in line: {len(waiting)}. Each new analysis starts "
                 f"{int(SUBQ_COOLDOWN.total_seconds())} s after the previous one finishes.")
    mine = next((w for w in waiting if w.ip_hash == ip), None)
    if mine:
        lines.append(f"THIS USER has a question waiting at position {_line_position(mine) + 1}: \"{mine.question}\".")
    lines.append("Healthcare access gap (shortage) index: " + HEALTH_FORMULAS["shortage"])
    lines.append("Each analysis sends SubQ Savant the WHOLE national package in one context (no retrieval): all 3,144 "
                 "counties with 37 indicators, every CMS hospital, HRSA health-center site, nursing home and 84,120 census "
                 "tracts — about 2.8 million tokens — so it can compare every place at once.")
    return "\n".join(lines)


def _router_messages(question, history, selection, pkg_fips, snap_id, ip=None):
    from research_context import LEGEND, county_rows_csv
    fips = []
    if selection and selection in pkg_fips:
        fips.append(selection)
    if history:
        fips += [f for f in history[-1]["flagged"][:40] if f not in fips]
    parts = [LEGEND, _status_block(ip)]
    if selection and selection in pkg_fips:
        parts.append(f"## Map selection\nThe user has {pkg_fips[selection]} (FIPS {selection}) selected.")
    if fips:
        parts.append("## County rows available to you (selected county and the previous answer's counties)\n"
                     + county_rows_csv(snap_id, fips))
    msgs = [{"role": "system", "content": ROUTER_PROMPT + "\n\n" + "\n\n".join(parts)}]
    for h in history:
        msgs.append({"role": "user", "content": h["question"]})
        msgs.append({"role": "assistant", "content": h["summary"] or "(answered)"})
    msgs.append({"role": "user", "content": question})
    return msgs


def _log_chat(ip, question, key, snap_id, status, text_=None, usage=None, model=None, latency_ms=None, error=None):
    db.session.add(ResearchRequest(
        ip_hash=ip, question=question, cache_key=key, snapshot_id=snap_id, status=status,
        finished_at=utcnow(), prompt_tokens=(usage or {}).get("prompt_tokens"),
        completion_tokens=(usage or {}).get("completion_tokens"),
        reasoning_tokens=((usage or {}).get("completion_tokens_details") or {}).get("reasoning_tokens"),
        latency_ms=latency_ms, error=error,
        result={"kind": "chat", "text": text_, "model": model} if text_ else None))
    db.session.commit()


def _ctx_info(pkg):
    return {"est_tokens": pkg["est_tokens"], "chars": pkg["chars"], "window": SUBQ_WINDOW,
            "sections": [{k: s[k] for k in ("key", "label", "rows", "est_tokens")} for s in pkg["sections"]],
            "rows": sum(s["rows"] for s in pkg["sections"])}


def _replay(result):
    for sid in ("gather", "organize", "context", "analyze", "validate", "prepare"):
        yield _sse("stage", {"id": sid, "context": result.get("context"), "cached": True})
        time.sleep(0.15)
    yield _sse("result", result)


def _cache_key(q, snap_id, selection, history):
    return hashlib.sha256(json.dumps([q.lower(), snap_id, selection, history]).encode()).hexdigest()


def _cached(key):
    return (ResearchRequest.query.filter_by(cache_key=key, status="done")
            .order_by(ResearchRequest.id.desc()).first())


def _log_cache_hit(ip, question, key, snap_id, hit):
    db.session.add(ResearchRequest(ip_hash=ip, question=question, cache_key=key, snapshot_id=snap_id,
                                   status="cached", cached_from=hit.id, finished_at=utcnow(),
                                   prompt_tokens=hit.prompt_tokens))
    db.session.commit()


@bp.post("/research")
def research():
    payload = request.get_json(silent=True) or {}
    question = re.sub(r"\s+", " ", str(payload.get("question") or "")).strip()
    if not question:
        return jsonify(error="Please ask a question."), 400
    if len(question) > MAX_QUESTION:
        return jsonify(error=f"Please keep questions under {MAX_QUESTION} characters."), 400
    snap = latest_snapshot()
    if not snap:
        return jsonify(error="The national health data package is still being built. Try again shortly."), 503

    ctx = payload.get("context") if isinstance(payload.get("context"), dict) else {}
    history = _clean_history(ctx.get("history"))
    selection = ctx.get("selection") if isinstance(ctx.get("selection"), str) else None
    snap_id = snap.id
    key = _cache_key(question, snap_id, selection, history)
    ip = _ip_hash()
    headers = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}

    hit = _cached(key)
    if hit:
        _log_cache_hit(ip, question, key, snap_id, hit)
        return Response(_replay(dict(hit.result, cached=True)), mimetype="text/event-stream", headers=headers)

    since = utcnow() - timedelta(hours=1)
    turns = ResearchRequest.query.filter(ResearchRequest.ip_hash == ip, ResearchRequest.created_at >= since).count()
    if turns >= CHAT_PER_IP_HOUR + (PER_IP_HOUR or CHAT_PER_IP_HOUR):
        return jsonify(error="You’re asking faster than we can keep up — please take a short break and try again."), 429
    app = current_app._get_current_object()

    def generate():
        yield _sse("route", {"route": "thinking"})
        subq_question = question
        if os.environ.get("OPENAI_API_KEY") and os.environ.get("CHAT_ROUTER", "1") == "1":
            t0 = time.monotonic()
            try:
                pkg_fips = get_package(db.session.get(ContextSnapshot, snap_id))["fips"]
                out, usage, model = openai_chat_json(_router_messages(question, history, selection, pkg_fips, snap_id, ip),
                                                     ROUTER_SCHEMA, name="verybiggis_router")
                ms = int((time.monotonic() - t0) * 1000)
                if out.get("route") == "chat" and out.get("reply", "").strip():
                    _log_chat(ip, question, key, snap_id, "chat", out["reply"], usage, model, ms)
                    yield _sse("reply", {"text": out["reply"].strip(), "route": "chat", "model": model,
                                         "suggestions": [x for x in out.get("suggestions") or []][:3]})
                    return
                subq_question = (out.get("question") or "").strip() or question
                note = (out.get("reply") or "").strip()
                yield _sse("route", {"route": "analyze", "question": subq_question, "model": model, "note": note})
            except Exception as exc:  # noqa: BLE001 — router is best-effort; fall through to SubQ
                app.logger.warning("Chat router failed, sending to SubQ: %s", exc)
                db.session.rollback()
        subq_question = subq_question[:MAX_QUESTION]
        mode, ref = _enqueue(ip, subq_question, snap_id, selection, ctx)
        if mode == "cached":
            _log_cache_hit(ip, question, ref.cache_key, snap_id, ref)
            yield from _replay(dict(ref.result, cached=True))
            return
        try:
            ctx_info = _ctx_info(get_package(db.session.get(ContextSnapshot, snap_id)))
        except Exception:  # noqa: BLE001
            ctx_info = None
        yield _sse("queued", {"job_id": ref, "mode": mode, "question": subq_question})
        yield from _follow_job(ref, ctx_info)

    return Response(stream_with_context(generate()), mimetype="text/event-stream", headers=headers)


_facts_cache = {}


def _facts(snap_id):
    """A few real, plain-language facts from the snapshot for the public waiting screen."""
    if snap_id in _facts_cache:
        return _facts_cache[snap_id]
    rows = CountyHealth.query.with_entities(CountyHealth.name, CountyHealth.st, CountyHealth.data) \
        .filter_by(snapshot_id=snap_id).all()
    d = [(n, st, r or {}) for n, st, r in rows]
    pop = lambda r: r.get("population") or 0  # noqa: E731
    far = [x for x in d if (x[2].get("drive") or 0) > 30]
    no_pcp = [x for x in d if x[2].get("pcp_physicians_2023") == 0]
    worst = max(d, key=lambda x: x[2].get("drive") or 0)
    hpsa = [x for x in d if x[2].get("hpsa_primary_care_2025") == 1]
    facts = [
        f"{len(far):,} of {len(d):,} counties are more than 30 straight-line miles from the nearest hospital emergency "
        f"department — home to {sum(pop(x[2]) for x in far):,.0f} people.",
        f"{len(no_pcp):,} counties have no primary-care physician at all (AHRF 2023).",
        f"The farthest county from an emergency department is {worst[0]}, {worst[1]}: about "
        f"{worst[2].get('drive', 0):.0f} miles in a straight line.",
        f"{len(hpsa):,} counties are designated whole-county primary-care shortage areas by HRSA.",
    ]
    _facts_cache.clear()
    _facts_cache[snap_id] = facts
    return facts


@bp.get("/public/status")
def public_status():
    """Everything a visitor may see about the public analysis line. No private fields."""
    now = utcnow()
    eta = _eta_s()
    running = (ResearchRequest.query.filter(ResearchRequest.status == "running",
                                            ResearchRequest.heartbeat_at >= now - RUN_HEARTBEAT)
               .order_by(ResearchRequest.id).all())
    waiting = ResearchRequest.query.filter_by(status="queued").order_by(ResearchRequest.id).all()
    latest = (ResearchRequest.query.filter(ResearchRequest.status == "done", ResearchRequest.result.isnot(None),
                                           ResearchRequest.context_chars.isnot(None))
              .order_by(ResearchRequest.finished_at.desc()).limit(8).all())
    snap = latest_snapshot()
    pkg = None
    if snap:
        try:
            pkg = get_package(snap)
        except Exception:  # noqa: BLE001
            pkg = None
    out = {
        "now": [{"id": r.id, "question": r.question, **_live_fields(r, eta)} for r in running],
        "line": [{"id": r.id, "position": i + 1, "question": r.question, "waiting": _elapsed_since(r.created_at)}
                 for i, r in enumerate(waiting)],
        "cooldown": _cooldown_left(now),
        "eta": eta,
        "latest": [{"id": r.id, "question": r.question, "title": (r.result or {}).get("title"),
                    "finished": r.finished_at.isoformat(), "prompt_tokens": r.prompt_tokens,
                    "latency_s": round((r.latency_ms or 0) / 1000), "flagged": len((r.result or {}).get("flagged") or [])}
                   for r in latest],
        "package": ({**_ctx_info(pkg), "samples": [{"key": s["key"], "label": s["label"], "rows": s["rows"],
                                                     **s.get("sample", {})} for s in pkg["sections"]]} if pkg else None),
        "facts": _facts(snap.id) if snap else [],
        "server_time": now.isoformat(),
    }
    resp = jsonify(out)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@bp.get("/public/results/<int:rid>")
def public_result(rid):
    row = db.session.get(ResearchRequest, rid)
    if not row or row.status != "done" or not row.result:
        return jsonify(error="Not found"), 404
    return jsonify(row.result)


@bp.get("/research/job/<int:rid>")
def research_job(rid):
    """Re-attach to a job after a refresh (jobs are public, so no ownership check is needed)."""
    row = db.session.get(ResearchRequest, rid)
    if not row or row.context_chars is None and row.status not in ("queued", "running"):
        return jsonify(error="Not found"), 404
    try:
        ctx_info = _ctx_info(get_package(db.session.get(ContextSnapshot, row.snapshot_id)))
    except Exception:  # noqa: BLE001
        ctx_info = None
    return Response(stream_with_context(_follow_job(rid, ctx_info)), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


_layers_cache = {}


@bp.get("/geo/health-layers")
def health_layers():
    snap = latest_snapshot()
    if not snap:
        return jsonify(error="No data snapshot yet"), 503
    etag = f'"layers-{snap.id}"'
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers={"ETag": etag})
    if snap.id not in _layers_cache:
        ids = list(LAYER_METRICS)
        counties = CountyHealth.query.filter_by(snapshot_id=snap.id).order_by(CountyHealth.fips).all()
        rows = [[c.fips] + [c.data.get(m) for m in ids] for c in counties]
        # Observed yearly population points for the timeline: {fips: [{year: pop}, {year: pop65}]}
        series = {c.fips: [c.data["series"]["pop"], c.data["series"]["pop65"]] for c in counties
                  if c.data.get("series")}
        _layers_cache.clear()
        _layers_cache[snap.id] = json.dumps({
            "snapshot": snap.id, "built_at": snap.built_at.strftime("%Y-%m-%d"),
            "metrics": {k: dict(v, source=(snap.sources.get("formulas") or {}).get(k, "")) for k, v in LAYER_METRICS.items()},
            "columns": ids, "rows": rows,
            "series": series, "series_sources": (snap.sources or {}).get("series"),
            "pcp_col": "pcp_physicians_2023",
            "pcp": {c.fips: c.data.get("pcp_physicians_2023") for c in counties},
        }, separators=(",", ":"))
    return Response(_layers_cache[snap.id], mimetype="application/json",
                    headers={"ETag": etag, "Cache-Control": "public, max-age=300"})


_fac_cache = {}
FAC_TYPE = {"hospital": "hospital", "fqhc": "clinic", "nursing_home": "nursing"}


@bp.get("/geo/facilities")
def facilities():
    snap = latest_snapshot()
    if not snap:
        return jsonify(error="No data snapshot yet"), 503
    etag = f'"fac-{snap.id}"'
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers={"ETag": etag})
    if snap.id not in _fac_cache:
        rows = [[FAC_TYPE[f.kind], round(f.lon, 4), round(f.lat, 4), f.county_fips, f.name]
                for f in HealthFacility.query.filter_by(snapshot_id=snap.id)
                if f.lon is not None and f.lat is not None]
        _fac_cache.clear()
        _fac_cache[snap.id] = json.dumps({"snapshot": snap.id, "columns": ["type", "lon", "lat", "fips", "name"],
                                          "rows": rows}, separators=(",", ":"))
    return Response(_fac_cache[snap.id], mimetype="application/json",
                    headers={"ETag": etag, "Cache-Control": "public, max-age=300"})
