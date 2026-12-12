"""/api: live research (SSE), real healthcare map layers, facility points."""
import hashlib
import json
import os
import queue
import re
import threading
import time
from datetime import timedelta

from flask import Blueprint, Response, current_app, jsonify, request, stream_with_context
from sqlalchemy import text

from extensions import csrf, db
from health_context import latest_snapshot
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
- metric: the map layer that best shows your answer.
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


def _run_research(app, row_id, messages, pkg, question, events: queue.Queue):
    """Runs in a background thread; persists its own result so a closed tab still fills the cache."""
    t0 = time.monotonic()
    with app.app_context():
        try:
            # No output cap beyond the model window: whatever the prompt leaves (minus a small margin).
            room = SUBQ_WINDOW - int(pkg["est_tokens"] * 1.02) - 20_000
            raw, usage, model = chat_json(messages, SCHEMA, max_tokens=int(os.environ.get("SUBQ_MAX_TOKENS") or room),
                                          on_progress=lambda k, v: events.put(("progress", k, v)))
            result = _validate(raw, pkg, question, usage, model, time.monotonic() - t0)
            row = db.session.get(ResearchRequest, row_id)
            row.status, row.result, row.finished_at = "done", result, utcnow()
            row.prompt_tokens = usage.get("prompt_tokens")
            row.completion_tokens = usage.get("completion_tokens")
            row.reasoning_tokens = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
            row.latency_ms = int((time.monotonic() - t0) * 1000)
            db.session.commit()
            events.put(("result", result, None))
        except Exception as exc:  # noqa: BLE001 — report every failure to the user and the log
            app.logger.exception("Research request %s failed", row_id)
            db.session.rollback()
            row = db.session.get(ResearchRequest, row_id)
            row.status, row.error, row.finished_at = "error", str(exc)[:4000], utcnow()
            row.latency_ms = int((time.monotonic() - t0) * 1000)
            db.session.commit()
            msg = str(exc) if isinstance(exc, SubQError) else "Research could not be completed."
            events.put(("error", msg, None))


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
state or regional), or data not shown below. Then leave reply empty and write question: a standalone, specific
version of the user's request (resolve "there", "those counties", "that" from the conversation) for SubQ.

Out-of-scope or harmful requests: route "chat" and politely steer back to communities and healthcare access.
suggestions: up to 3 short follow-up questions the user might ask next (empty list is fine)."""


def _router_messages(question, history, selection, pkg_fips, snap_id):
    from research_context import LEGEND, county_rows_csv
    fips = []
    if selection and selection in pkg_fips:
        fips.append(selection)
    if history:
        fips += [f for f in history[-1]["flagged"][:40] if f not in fips]
    parts = [LEGEND]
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


def _queue_state(row_id):
    """Under a transaction lock: may row_id start now? Returns (start, position, ahead_running_s, cooldown_s).
    FIFO: start only if a SubQ slot is free, no live queued row is older, and the previous analysis
    finished at least SUBQ_COOLDOWN ago."""
    db.session.execute(text("SELECT pg_advisory_xact_lock(724001)"))
    now = utcnow()
    running = ResearchRequest.query.filter(ResearchRequest.status == "running",
                                           ResearchRequest.heartbeat_at >= now - STALE_AFTER).all()
    ahead = ResearchRequest.query.filter(ResearchRequest.status == "queued", ResearchRequest.id < row_id,
                                         ResearchRequest.heartbeat_at >= now - QUEUE_HEARTBEAT).count()
    last_done = (db.session.query(db.func.max(ResearchRequest.finished_at))
                 .filter(ResearchRequest.context_chars.isnot(None), ResearchRequest.status.in_(["done", "error"]))
                 .scalar())
    cooldown = max(0, round(((last_done + SUBQ_COOLDOWN) - now).total_seconds())) if last_done else 0
    if len(running) < SUBQ_CONCURRENT and ahead == 0 and cooldown == 0:
        db.session.execute(text("UPDATE research_requests SET status='running', heartbeat_at=now() WHERE id=:i"),
                           {"i": row_id})
        db.session.commit()
        return True, 0, 0, 0
    db.session.execute(text("UPDATE research_requests SET heartbeat_at=now() WHERE id=:i"), {"i": row_id})
    db.session.commit()
    oldest = min((r.heartbeat_at for r in running), default=None)
    return False, ahead + len(running), round((now - oldest).total_seconds()) if oldest else 0, cooldown


def _follow(app, leader_id, ctx_info):
    """Another stream is already analysing this exact question: mirror it and replay its result."""
    t0 = time.monotonic()
    while True:
        db.session.expire_all()
        leader = db.session.get(ResearchRequest, leader_id)
        if leader.status == "done" and leader.result:
            yield from _replay(dict(leader.result, shared=True))
            return
        if leader.status not in ("queued", "running") or time.monotonic() - t0 > STALE_AFTER.total_seconds():
            yield _sse("error", {"error": "The shared analysis for this question did not finish. Please ask again."})
            return
        stage = "queue" if leader.status == "queued" else "analyze"
        yield _sse("stage", {"id": stage, "context": ctx_info, "elapsed": round(time.monotonic() - t0),
                             "following": True, "position": None})
        time.sleep(3)


def _analysis_stream(app, ip, question, subq_question, key, snap_id, ctx, history):
    """Queue (one SubQ analysis at a time), then run SubQ over the full package, yielding SSE."""
    since = utcnow() - timedelta(hours=1)
    used = ResearchRequest.query.filter(ResearchRequest.ip_hash == ip, ResearchRequest.created_at >= since,
                                        ResearchRequest.status.in_(["running", "done", "error"])).count()
    if PER_IP_HOUR and used >= PER_IP_HOUR:
        yield _sse("reply", {"text": f"That one needs a full national analysis by SubQ, and you’ve used your "
                                     f"{PER_IP_HOUR} analyses for this hour.", "route": "limited", "suggestions": []})
        return
    try:
        snap_live = db.session.get(ContextSnapshot, snap_id)
        pkg = get_package(snap_live)
    except Exception:  # noqa: BLE001
        app.logger.exception("Could not assemble the package for snapshot %s", snap_id)
        db.session.rollback()
        yield _sse("error", {"error": "Could not assemble the data package. Please try again."})
        return
    ctx_info = _ctx_info(pkg)

    now = utcnow()
    leader = (ResearchRequest.query.filter(
        ResearchRequest.cache_key == key,
        ((ResearchRequest.status == "running") & (ResearchRequest.heartbeat_at >= now - STALE_AFTER))
        | ((ResearchRequest.status == "queued") & (ResearchRequest.heartbeat_at >= now - QUEUE_HEARTBEAT)))
        .order_by(ResearchRequest.id).first())
    if leader:
        yield from _follow(app, leader.id, ctx_info)
        return

    row = ResearchRequest(ip_hash=ip, question=question, cache_key=key, snapshot_id=snap_id,
                          status="queued", heartbeat_at=now)
    db.session.add(row)
    db.session.commit()
    row_id = row.id
    t_queue = time.monotonic()
    started = False
    try:
        while True:
            started, position, ahead_s, cooldown = _queue_state(row_id)
            if started:
                break
            if time.monotonic() - t_queue > QUEUE_MAX_S:
                db.session.execute(text("UPDATE research_requests SET status='error', error='queue timeout', "
                                        "finished_at=now() WHERE id=:i"), {"i": row_id})
                db.session.commit()
                yield _sse("reply", {"text": "SubQ is still busy with other national analyses. Please ask again in "
                                             "a few minutes — or ask me about earlier results meanwhile.",
                                     "route": "limited", "suggestions": []})
                return
            yield _sse("stage", {"id": "queue", "context": ctx_info, "position": position, "cooldown": cooldown,
                                 "ahead_elapsed": ahead_s, "elapsed": round(time.monotonic() - t_queue)})
            time.sleep(3)
    finally:
        if not started:  # tab closed or timeout while waiting: free our place in line
            db.session.rollback()
            db.session.execute(text("UPDATE research_requests SET status='error', "
                                    "error=COALESCE(error, 'left the queue'), finished_at=now() "
                                    "WHERE id=:i AND status='queued'"), {"i": row_id})
            db.session.commit()

    yield _sse("stage", {"id": "gather", "detail": f"Snapshot {snap_id} · built {snap_live.built_at:%b %d, %Y}"})
    yield _sse("stage", {"id": "organize"})
    yield _sse("stage", {"id": "context", "context": ctx_info})
    db.session.execute(text("UPDATE research_requests SET context_chars=:c WHERE id=:i"),
                       {"c": pkg["chars"], "i": row_id})
    db.session.commit()
    messages = [{"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": pkg["text"] + "\n\n" + _user_tail(subq_question, ctx, history, pkg)}]
    events = queue.Queue()
    threading.Thread(target=_run_research, args=(app, row_id, messages, pkg, question, events),
                     daemon=True).start()
    t0 = time.monotonic()
    yield _sse("stage", {"id": "analyze", "context": ctx_info, "elapsed": 0})
    last = time.monotonic()
    state = {"first_token": False, "tokens": 0, "reasoning_chunks": 0, "waiting": 0}
    while True:
        try:
            kind, a, b = events.get(timeout=5)
        except queue.Empty:
            yield _sse("stage", {"id": "analyze", "context": ctx_info, "elapsed": round(time.monotonic() - t0), **state})
            continue
        if kind == "progress":
            if a == "first_token":
                state["first_token"] = True
            elif a == "tokens":
                state["tokens"] = b
            elif a == "reasoning":
                state["reasoning_chunks"] = b
            elif a == "waiting":
                state["waiting"] = b
            if time.monotonic() - last > 1.5:
                last = time.monotonic()
                yield _sse("stage", {"id": "analyze", "context": ctx_info,
                                     "elapsed": round(time.monotonic() - t0), **state})
        elif kind == "result":
            yield _sse("stage", {"id": "validate"})
            yield _sse("stage", {"id": "prepare", "context": a["context"]})
            yield _sse("result", a)
            return
        elif kind == "error":
            yield _sse("error", {"error": a})
            return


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
                out, usage, model = openai_chat_json(_router_messages(question, history, selection, pkg_fips, snap_id),
                                                     ROUTER_SCHEMA, name="verybiggis_router")
                ms = int((time.monotonic() - t0) * 1000)
                if out.get("route") == "chat" and out.get("reply", "").strip():
                    _log_chat(ip, question, key, snap_id, "chat", out["reply"], usage, model, ms)
                    yield _sse("reply", {"text": out["reply"].strip(), "route": "chat", "model": model,
                                         "suggestions": [x for x in out.get("suggestions") or []][:3]})
                    return
                subq_question = (out.get("question") or "").strip() or question
                yield _sse("route", {"route": "analyze", "question": subq_question, "model": model})
                # A rewritten question may already be cached
                key2 = _cache_key(subq_question, snap_id, selection, history)
                hit2 = _cached(key2) if key2 != key else None
                if hit2:
                    _log_cache_hit(ip, question, key2, snap_id, hit2)
                    yield from _replay(dict(hit2.result, cached=True, question=question))
                    return
            except Exception as exc:  # noqa: BLE001 — router is best-effort; fall through to SubQ
                app.logger.warning("Chat router failed, sending to SubQ: %s", exc)
                db.session.rollback()
        yield from _analysis_stream(app, ip, question, subq_question, key, snap_id, ctx, history)

    return Response(stream_with_context(generate()), mimetype="text/event-stream", headers=headers)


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
        rows = [[c.fips] + [c.data.get(m) for m in ids]
                for c in CountyHealth.query.filter_by(snapshot_id=snap.id).order_by(CountyHealth.fips)]
        _layers_cache.clear()
        _layers_cache[snap.id] = json.dumps({
            "snapshot": snap.id, "built_at": snap.built_at.strftime("%Y-%m-%d"),
            "metrics": {k: dict(v, source=(snap.sources.get("formulas") or {}).get(k, "")) for k, v in LAYER_METRICS.items()},
            "columns": ids, "rows": rows,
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
