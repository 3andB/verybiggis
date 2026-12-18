"""/api: live research (SSE), real healthcare map layers, facility points."""
import hashlib
import json
import logging
import os
import random
import re
import threading
import time
import requests
from datetime import datetime, timedelta

from flask import Blueprint, Response, current_app, jsonify, request, stream_with_context
from sqlalchemy import text

from extensions import csrf, db
from health_context import FORMULAS as HEALTH_FORMULAS, latest_snapshot
from models import ContextSnapshot, CountyHealth, HealthFacility, ResearchRequest, utcnow
from research_context import COUNTY_COLS, DATASETS, get_package, normalize_scope
from openai_client import chat_json as openai_chat_json
from subq_client import EmptyAnswer, SubQError, chat_json
import subq_limits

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
SUBQ_COOLDOWN = timedelta(seconds=int(os.environ.get("SUBQ_COOLDOWN_S", "0")))  # token ledger paces SubQ now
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
    # Economy (topics_data.py)
    "econDistress": {"label": "Economic distress", "short": "Distress", "unit": "index, 0–100 (higher = more distress)",
                     "fmt": "int", "sense": "need", "ramp": "ember", "topic": "economy"},
    "unemployment": {"label": "Unemployment rate", "short": "Unemployment", "unit": "% of labor force",
                     "fmt": "pct", "sense": "need", "ramp": "ember", "topic": "economy"},
    "jobGrowth": {"label": "One-year job change", "short": "Job change", "unit": "% change in jobs",
                  "fmt": "signed", "sense": "good", "ramp": "tide", "topic": "economy"},
    "income": {"label": "Median household income", "short": "Income", "unit": "dollars",
               "fmt": "usd", "sense": "good", "ramp": "tide", "topic": "economy"},
    # Housing
    "housingPressure": {"label": "Housing pressure", "short": "Pressure", "unit": "index, 0–100 (higher = more pressure)",
                        "fmt": "int", "sense": "need", "ramp": "ember", "topic": "housing"},
    "housingBurden": {"label": "Renters paying 30%+ of income", "short": "Rent burden", "unit": "% of renter households",
                      "fmt": "pct", "sense": "need", "ramp": "ember", "topic": "housing"},
    "homeValue": {"label": "Median home value", "short": "Home value", "unit": "dollars",
                  "fmt": "usd", "sense": "neutral", "ramp": "tide", "log": True, "topic": "housing"},
    "hpiGrowth5": {"label": "Five-year home price growth", "short": "Price growth", "unit": "% change",
                   "fmt": "signed", "sense": "need", "ramp": "ember", "topic": "housing"},
    "permitsPer1k": {"label": "New homes permitted", "short": "Permits", "unit": "units per 1,000 residents",
                     "fmt": "one", "sense": "good", "ramp": "tide", "topic": "housing"},
    # Energy
    "energyTransition": {"label": "Energy transition", "short": "Transition", "unit": "index, 0–100 (higher = faster)",
                         "fmt": "int", "sense": "good", "ramp": "tide", "topic": "energy"},
    "cleanShare": {"label": "Clean share of power capacity", "short": "Clean share", "unit": "% of operating MW",
                   "fmt": "pct", "sense": "good", "ramp": "tide", "topic": "energy"},
    "energyPer1k": {"label": "Power capacity per resident", "short": "MW per 1k", "unit": "MW per 1,000 residents",
                    "fmt": "one", "sense": "neutral", "ramp": "ember", "log": True, "topic": "energy"},
    "queueMW": {"label": "Projects waiting to connect", "short": "Queue MW", "unit": "MW in active queue requests",
                "fmt": "int", "sense": "neutral", "ramp": "ember", "log": True, "topic": "energy"},
    "fossilMW": {"label": "Fossil power capacity", "short": "Fossil MW", "unit": "MW of coal, gas and oil",
                 "fmt": "int", "sense": "neutral", "ramp": "ember", "log": True, "topic": "energy"},
    # Education
    "eduGap": {"label": "Education opportunity gap", "short": "Edu gap", "unit": "index, 0–100 (higher = wider gap)",
               "fmt": "int", "sense": "need", "ramp": "ember", "topic": "education"},
    "bachelorsPlus": {"label": "Adults with a bachelor's degree", "short": "Bachelor's+", "unit": "% of adults 25+",
                      "fmt": "pct", "sense": "good", "ramp": "tide", "topic": "education"},
    "childPoverty": {"label": "Child poverty", "short": "Child poverty", "unit": "% of children under 18",
                     "fmt": "pct", "sense": "need", "ramp": "ember", "topic": "education"},
    "noHSDiploma": {"label": "Adults without a diploma", "short": "No diploma", "unit": "% of adults 25+",
                    "fmt": "pct", "sense": "need", "ramp": "ember", "topic": "education"},
    # Resilience
    "resilienceRisk": {"label": "Climate & disaster risk", "short": "Risk", "unit": "index, 0–100 (higher = more risk, less capacity)",
                       "fmt": "int", "sense": "need", "ramp": "ember", "topic": "resilience"},
    "nriRisk": {"label": "FEMA natural hazard risk", "short": "FEMA risk", "unit": "National Risk Index score, 0–100",
                "fmt": "int", "sense": "need", "ramp": "ember", "topic": "resilience"},
    "ealPerCap": {"label": "Expected disaster losses", "short": "Loss / resident", "unit": "$ expected annual loss per resident",
                  "fmt": "int", "sense": "need", "ramp": "ember", "log": True, "topic": "resilience"},
    "stormDamage5y": {"label": "Storm damage 2021–2025", "short": "Storm $", "unit": "$ property + crop damage",
                      "fmt": "int", "sense": "need", "ramp": "ember", "log": True, "topic": "resilience"},
    # Investment
    "investGap": {"label": "Public investment gap", "short": "Invest gap", "unit": "index, 0–100 (higher = high need, little investment)",
                  "fmt": "int", "sense": "need", "ramp": "ember", "topic": "investment"},
    "investPerCap": {"label": "Federal grants per resident", "short": "Grants / resident", "unit": "$ FY2025 (USAspending)",
                     "fmt": "int", "sense": "good", "ramp": "tide", "log": True, "topic": "investment"},
    # Environment
    "envBurden": {"label": "Environmental burden", "short": "Burden", "unit": "index, 0–100 (higher = heavier burden)",
                  "fmt": "int", "sense": "need", "ramp": "ember", "topic": "environment"},
    "toxicLbsPer1k": {"label": "Toxic releases per resident", "short": "Toxic releases", "unit": "pounds per 1,000 residents (TRI 2024)",
                      "fmt": "int", "sense": "need", "ramp": "ember", "log": True, "topic": "environment"},
    "unhealthyDays": {"label": "Unhealthy air days", "short": "Bad-air days", "unit": "days in 2025 (monitored counties)",
                      "fmt": "int", "sense": "need", "ramp": "ember", "topic": "environment"},
    "superfundNPL": {"label": "Superfund priority sites", "short": "Superfund", "unit": "NPL sites (final or proposed)",
                     "fmt": "int", "sense": "need", "ramp": "ember", "topic": "environment"},
    "brownfields": {"label": "Brownfield properties", "short": "Brownfields", "unit": "EPA ACRES properties",
                    "fmt": "int", "sense": "neutral", "ramp": "ember", "log": True, "topic": "environment"},
}

SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["answerable", "title", "summary", "metric", "findings", "flagged", "stats", "chart",
                 "needs", "further", "datasets_used", "limitations", "relationship", "standouts"],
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
        "standouts": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["title", "fact", "why", "fips", "metric"],
            "properties": {"title": {"type": "string"}, "fact": {"type": "string"}, "why": {"type": "string"},
                           "fips": {"type": "array", "items": {"type": "string"}},
                           "metric": {"type": "string", "enum": list(LAYER_METRICS)}}}},
        # Cross-topic questions ("how do X and Y relate"): applies=false otherwise.
        "relationship": {"type": "object", "additionalProperties": False,
                         "required": ["applies", "x_metric", "y_metric", "rho", "summary", "both_need", "x_only",
                                      "y_only", "peers"],
                         "properties": {
                             "applies": {"type": "boolean"},
                             "x_metric": {"type": "string", "enum": list(LAYER_METRICS)},
                             "y_metric": {"type": "string", "enum": list(LAYER_METRICS)},
                             "rho": {"type": "number"},
                             "summary": {"type": "string"},
                             "both_need": {"type": "array", "items": {"type": "string"}},
                             "x_only": {"type": "array", "items": {"type": "string"}},
                             "y_only": {"type": "array", "items": {"type": "string"}},
                             "peers": {"type": "array", "items": {"type": "string"}}}},
    },
}

SYSTEM_PROMPT = """You are verybiggis, a geographic intelligence analyst for U.S. communities: healthcare access,
economy, housing, energy and environment. You are given ONE complete context package (normally national: every U.S. county with
health-workforce, vulnerability, facility, economic, housing, energy and EPA environmental indicators, every CMS hospital, every HRSA
health-center site, every CMS nursing home, every EIA power plant of 1 MW or more, every EPA Superfund site and every census
tract's social-vulnerability profile; some packages are scoped to fewer places or tables and say so), all sourced through
GeoAmCan. Analyse across the whole package at once:
compare places nationally, find regional patterns, and use tracts or facility rows when they sharpen a finding.

Rules:
- Use only the package. Never invent numbers; quote figures as they appear or as simple arithmetic on them.
- County FIPS codes in findings/flagged must be exact 5-digit codes from the counties table.
- findings: 2-5 regional or thematic findings, each with the counties that support it (up to ~60 FIPS each).
  Write each text as 2-4 plain sentences with specific counties, figures and comparisons to national medians.
- flagged: every county your answer highlights (up to ~400).
- metric: the map layer that best shows your answer: distance / emergency care -> drive; doctors, clinicians or
  provider supply -> providers; overall access or need -> shortage; older adults -> share65; poverty -> poverty;
  insurance -> uninsured; jobs, unemployment or economic hardship -> econDistress, unemployment or jobGrowth;
  income -> income; housing costs or affordability -> housingPressure or housingBurden; home prices -> homeValue or
  hpiGrowth5; new construction -> permitsPer1k; energy transition, renewables or the grid -> energyTransition, cleanShare,
  queueMW, energyPer1k or fossilMW; pollution, toxic releases, Superfund, brownfields or air quality -> envBurden,
  toxicLbsPer1k, superfundNPL, brownfields or unhealthyDays; schools, education, degrees or child poverty -> eduGap,
  bachelorsPlus, noHSDiploma or childPoverty; disasters, climate risk, storms or hazards -> resilienceRisk, nriRisk,
  ealPerCap or stormDamage5y; federal funding, grants or public investment -> investGap or investPerCap. Use density ONLY when the question is about where people live.
- When a question connects topics (e.g. health and the economy), compare the indicators county by county and describe
  how they move together, using exact counts of counties in each combination. Describe associations, not causes:
  "counties with X also tend to have Y", never "X causes Y" or "improving X will raise Y".
- stats: 3-4 headline numbers (value as a short display string). chart: 3-8 comparable rows, include a national
  median or average row when meaningful; value is numeric, display is formatted.
- needs: concrete, practical needs the evidence points to. further: 3 good follow-up questions.
- If the data cannot answer the question, set answerable=false, explain why in summary, and suggest what could be
  asked instead. Out-of-scope requests (non-geographic, harmful, or unrelated to communities) get answerable=false.
- Plan briefly and keep reasoning focused on the evidence the question needs; then answer within the schema.
- relationship: for questions about how two topics or indicators relate (e.g. economy and health), set applies=true,
  pick x_metric and y_metric from the map layers, quote rho from the relationships section, explain the pattern in
  summary (2-4 sentences, association not causation), list counties high-need on both (both_need, up to ~150 FIPS),
  on x only and on y only (up to ~60 each), and peers: 2-4 sentences comparing similar counties that differ on x and
  how y differs ("counties like A but with higher income tend to ..."). Otherwise applies=false with empty lists,
  rho 0, any metrics, empty summary.
- standouts: exactly 5 stand-out facts a curious reader would want to click, each about specific places
  (1-12 county FIPS). title: 3-7 words. fact: one sentence with a concrete number from the package (e.g. "Humphreys
  County, MS has 0.9 primary-care doctors per 10,000 residents, a fifth of the national median"). why: 1-2 sentences
  on why it matters or is surprising (an outlier, a contradiction, an unexpected pair, a place beating its odds).
  metric: the layer that best shows it. Make the 5 varied: different regions and angles, at least one positive.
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
    if pkg.get("scope"):
        parts.append(f"## Package scope\nThis package covers only {pkg['scope']}. Compare against medians within it, "
                     "and do not claim national coverage.")
    parts.append(f"## Question\n{question}")
    return "\n\n".join(parts)


_METRIC_WORDS = [("drive", r"\b(distance|far|miles|drive|travel|emergency|\ber\b|hospital)"),
                 ("providers", r"\b(doctor|physician|clinician|provider|primary.care|pcp)"),
                 ("uninsured", r"\b(insur|uninsur|coverage)"), ("share65", r"\b(older|elder|senior|65|aging|ageing)"),
                 ("housingPressure", r"\b(housing|rent|afford|home price|homeless)"),
                 ("eduGap", r"\b(school|educat|college|degree|student|literacy|child poverty)"),
                 ("resilienceRisk", r"\b(disaster|hazard|storm|hurricane|flood|wildfire|climate|resilien|fema)"),
                 ("investGap", r"\b(invest|grant|federal fund|funding|cdbg|cdfi|opportunity zone)"),
                 ("envBurden", r"\b(pollut|epa|toxic|superfund|brownfield|contamina|air quality|smog|environment)"),
                 ("energyTransition", r"\b(energy|power|solar|wind|grid|renewable|electric|coal|clean)"),
                 ("econDistress", r"\b(job|unemploy|econom|wage|left behind)"),
                 ("poverty", r"\b(poverty|poor|income)")]


def _metric_for(question):
    for metric, pat in _METRIC_WORDS:
        if re.search(pat, question, re.I):
            return metric
    return "shortage"


def result_topics(metric, rel=None, standouts=()):
    """Topics an answer touches, primary first (drives the sidebar highlight)."""
    ids = [metric] + ([rel["x"], rel["y"]] if rel else []) + [st["metric"] for st in standouts or []]
    return list(dict.fromkeys(LAYER_METRICS.get(m, {}).get("topic", "healthcare") for m in ids))


STATE_FULL = dict(zip(
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(),
    ["Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware", "District of Columbia",
     "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky", "Louisiana", "Maine",
     "Maryland", "Massachusetts", "Michigan", "Minnesota", "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada",
     "New Hampshire", "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon",
     "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont", "Virginia",
     "Washington", "West Virginia", "Wisconsin", "Wyoming"]))


def _fips_from_text(text, known):
    """Counties named in a fact ("Harris County, TX", "Harris County (Texas)"), when SubQ's FIPS list was unusable."""
    low = text.lower()
    words = set(re.findall(r"[a-z]+", low))
    out = []
    for f, label in known.items():
        name, _, st = label.rpartition(", ")
        if name and name.lower() in low and (st.lower() in words or STATE_FULL.get(st, "~").lower() in low):
            out.append(f)
    return out[:12]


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
    standouts = []
    for st in raw.get("standouts") or []:
        fips = clean(st.get("fips"), 12) or _fips_from_text(f"{st.get('title', '')} {st.get('fact', '')}", known)
        if not fips:
            logging.getLogger(__name__).warning("standout dropped (no usable county): %r", {k: st.get(k) for k in ("title", "fips", "metric")})
        if fips and st.get("fact"):
            m = st.get("metric") if st.get("metric") in LAYER_METRICS else metric
            standouts.append({"title": st.get("title") or "Stand-out", "fact": st["fact"], "why": st.get("why") or "",
                              "fips": fips, "metric": m})
    standouts = standouts[:5]
    r = raw.get("relationship") or {}
    rel = None
    if r.get("applies") and r.get("x_metric") in LAYER_METRICS and r.get("y_metric") in LAYER_METRICS \
            and r["x_metric"] != r["y_metric"]:
        rel = {"x": r["x_metric"], "y": r["y_metric"], "rho": max(-1.0, min(1.0, float(r.get("rho") or 0))),
               "summary": r.get("summary") or "", "peers": r.get("peers") or [],
               "both": clean(r.get("both_need"), 300), "x_only": clean(r.get("x_only"), 120),
               "y_only": clean(r.get("y_only"), 120)}
        flagged = clean(flagged + rel["both"], 600)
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
        "scope": pkg.get("scope"),
    }
    tokens_txt = (f"{prompt_tokens:,} tokens sent to SubQ Savant (measured)" if prompt_tokens
                  else f"≈ {pkg['est_tokens']:,} tokens (estimated)")
    return {
        "id": f"r{int(time.time() * 1000):x}", "question": question, "intent": "live",
        "topic": LAYER_METRICS.get(metric, {}).get("topic", "healthcare"),
        "metric": metric, "year": 2024, "state": None,
        "title": raw.get("title") or "Research result", "summary": raw.get("summary") or "",
        "answerable": bool(raw.get("answerable", True)),
        "findings": findings, "stats": (raw.get("stats") or [])[:6],
        "chart": {"title": (raw.get("chart") or {}).get("title") or LAYER_METRICS[metric]["label"],
                  "unit": (raw.get("chart") or {}).get("unit") or "", "rows": rows},
        "needs": (raw.get("needs") or [])[:6], "further": (raw.get("further") or [])[:4],
        "scenario": False, "evidence": used or list(DATASETS.values())[:3], "flagged": flagged,
        "simulated": False, "context": context, "relationship": rel, "standouts": standouts,
        "topics": result_topics(metric, rel, standouts),
        "transparency": {
            "datasets": used or list(DATASETS.values()),
            "areas": (f"{sec.get('counties', {}).get('rows', 0):,} counties"
                      + (f", {sec['tracts']['rows']:,} census tracts" if "tracts" in sec else "")
                      + " — the whole United States in one context"),
            "records": f"{total_rows:,} rows across {len(pkg['sections'])} tables",
            "tokens": tokens_txt,
            "vintage": "SVI 2022 · AHRF 2024–25 · CMS Nov 2026 · HRSA Nov 2026",
            "limitations": (raw.get("limitations") or [])[:6] + pkg["notes"] + (
                ["Relationships describe how indicators move together across counties; they do not show cause and "
                 "effect, and improving one will not necessarily change the other."] if rel else []) + [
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
# State-study watchdog: cancel and re-queue a study that runs past STUDY_HARD_MIN minutes, or whose SubQ stream sends
# nothing for STUDY_SILENT_S seconds (a 3-4M-token study normally finishes in 4-9 minutes).
STUDY_HARD_MIN = int(os.environ.get("SUBQ_STUDY_HARD_MIN", "20"))
STUDY_SILENT_S = int(os.environ.get("SUBQ_STUDY_SILENT_S", "240"))


class StudyStalled(Exception):
    pass
BACKFILL_FOR = timedelta(minutes=int(os.environ.get("SUBQ_BACKFILL_MIN", "10")))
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
        pkg = get_package(db.session.get(ContextSnapshot, row.snapshot_id), job.get("scope"))
        db.session.execute(text("UPDATE research_requests SET context_chars=:c WHERE id=:i"), {"c": pkg["chars"], "i": row_id})
        state["est_tokens"] = pkg["est_tokens"]
        state["sections"] = [{k: s[k] for k in ("key", "label", "rows", "est_tokens")} for s in pkg["sections"]]
        _save_progress(row_id, state)
        messages = [{"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": pkg["text"] + "\n\n" + _user_tail(job.get("question") or row.question,
                                                                                   job.get("ctx") or {}, [], pkg)}]
        last = [time.monotonic()]
        is_state_study = job.get("kind") == "state_study"

        def on_progress(kind, value):
            # Watchdog for state studies: one that runs past STUDY_HARD_MIN is cancelled and goes back in line.
            # (A stream that goes silent is caught by the read timeout below.)
            if is_state_study and kind != "waiting" and time.monotonic() - t0 > STUDY_HARD_MIN * 60:
                raise StudyStalled(f"still running after {STUDY_HARD_MIN} minutes")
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
        # SubQ counts max_tokens toward "concurrent input tokens"; reserving the whole leftover window (~1M) blocked
        # a second study. The largest answer+reasoning so far is 84k, so reserve at most 100k.
        room = min(room, int(os.environ.get("SUBQ_STUDY_MAX_OUT") or 100_000))
        state["reserved_out"] = int(os.environ.get("SUBQ_MAX_TOKENS") or room)
        try:
            raw, usage, model = chat_json(messages, SCHEMA, max_tokens=int(os.environ.get("SUBQ_MAX_TOKENS") or room),
                                          on_progress=on_progress,
                                          **({"timeout": STUDY_SILENT_S} if is_state_study else {}))
        except EmptyAnswer as exc:
            # Two runs ended with an empty stream; one automatic retry before reporting an error.
            app.logger.warning("Research job %s: %s Retrying once.", row_id, exc)
            state.update(phase="sending", note="SubQ returned no answer; retrying once")
            _save_progress(row_id, state)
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
        stalled = isinstance(exc, (StudyStalled, requests.exceptions.RequestException)) or "Read timed out" in str(exc)
        if stalled and (row.job or {}).get("kind") == "state_study" and (row.attempts or 0) < 3:
            # Stalled or silent: cancel just this study and put it back in line (the others keep running).
            app.logger.warning("State study %s %s; re-queued (attempt %s)", row_id, exc, row.attempts)
            row.status, row.progress, row.started_at = "queued", {"note": f"restarted: {str(exc)[:120]}"}, None
            db.session.commit()
            return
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
    # Curated library studies (queued in batches of many hours' work) never expire; visitors' questions still do.
    ResearchRequest.query.filter(ResearchRequest.status == "queued", ResearchRequest.created_at < now - QUEUE_EXPIRE,
                                 ~ResearchRequest.ip_hash.startswith("curator-")) \
        .update({"status": "error", "error": "expired while waiting in line", "finished_at": now},
                synchronize_session=False)


def _claim(only="national"):
    """Under a transaction lock: claim the next queued job if the token ledger admits it. Returns its id.

    only="national": the web dispatchers take questions and library studies (never state studies).
    only="state_study": the state-study runner; it takes nothing while a higher-priority job waits."""
    db.session.execute(text("SELECT pg_advisory_xact_lock(724001)"))
    now = utcnow()
    _recover(now)
    nxt = None
    if _cooldown_left(now) == 0:
        # Highest priority first (visitors' questions before background state studies), then FIFO.
        q = ResearchRequest.query.filter_by(status="queued")
        if os.environ.get("RESEARCH_DISPATCHER", "1") != "0":
            q = q.filter(~ResearchRequest.ip_hash.startswith("test-"))   # the live dispatcher never takes test rows
        q = q.order_by(ResearchRequest.priority.desc(), ResearchRequest.id)
        is_state = lambda r: (r.job or {}).get("kind") == "state_study"
        if only == "state_study":
            nxt = q.first()
            if nxt and not is_state(nxt):
                nxt = None          # a visitor's question (or library study) goes first
        else:
            nxt = next((r for r in q.limit(200) if not is_state(r)), None)
        if nxt:
            est = _job_est_tokens(nxt)
            ok, why = subq_limits.admit(est, now, RUN_HEARTBEAT, solo=bool((nxt.job or {}).get("solo")))
            if not ok and only == "state_study" and nxt.created_at > now - BACKFILL_FOR:
                # Backfill: a smaller queued study that fits the remaining budget may go first, but only while
                # the head of the line has waited less than BACKFILL_FOR (big studies are never starved).
                nxt.progress = {**(nxt.progress or {}), "waiting_for": why}
                for cand in q.offset(1).limit(50):
                    if not is_state(cand):
                        break
                    c_est = _job_est_tokens(cand)
                    if c_est < est:
                        c_ok, _ = subq_limits.admit(c_est, now, RUN_HEARTBEAT)
                        if c_ok:
                            nxt, est, ok = cand, c_est, True
                            break
            if ok:
                nxt.status, nxt.heartbeat_at, nxt.started_at = "running", now, now
                nxt.attempts = (nxt.attempts or 0) + 1
                nxt.progress = {"phase": "sending", "started": now.isoformat(), "est_tokens": est}
            else:
                nxt.progress = {**(nxt.progress or {}), "waiting_for": why}
                nxt = None
    db.session.commit()
    return nxt.id if nxt else None


def _job_est_tokens(row):
    """Input-token estimate for admission: the job's own (state studies), else the last measured national run."""
    est = (row.job or {}).get("est_tokens")
    if est and (row.job or {}).get("solo"):
        return int(est)          # full-window package; already sized with a 5% safety margin
    if est and (row.job or {}).get("kind") == "state_study":
        return int(est * _state_calibration())
    if est:
        return int(est)
    last = (db.session.query(ResearchRequest.prompt_tokens)
            .filter(ResearchRequest.prompt_tokens.isnot(None), ResearchRequest.status == "done")
            .order_by(ResearchRequest.id.desc()).limit(1).scalar())
    return int(last or 3_900_000)


_calib = {"t": 0.0, "v": 1.0}


def _state_calibration():
    """measured prompt tokens / package estimate over recent state studies (largest, +3% margin, 0.8-1.3).

    Package estimates use a conservative characters-per-token ratio; calibrating against SubQ's own usage
    keeps the ledger accurate, so it neither over- nor under-reserves capacity."""
    if time.time() - _calib["t"] < 120:
        return _calib["v"]
    rows = (db.session.query(ResearchRequest.prompt_tokens, ResearchRequest.job)
            .filter(ResearchRequest.status == "done", ResearchRequest.prompt_tokens.isnot(None),
                    ResearchRequest.ip_hash.startswith("curator-state-"))
            .order_by(ResearchRequest.id.desc()).limit(12).all())
    ratios = sorted(p / j["est_tokens"] for p, j in rows if (j or {}).get("est_tokens"))
    # Upper bound, not the median: an under-estimate lets the ledger admit a study SubQ then refuses
    # (Start tier counts concurrent input exactly), so reserve for the largest recent ratio + 3%.
    v = ratios[-1] * 1.03 if len(ratios) >= 3 else 1.2
    _calib.update(t=time.time(), v=max(0.8, min(1.3, v)))
    return _calib["v"]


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


def _job_tokens(row):
    """Estimated input size of one running job's own package, recorded when it started (no package build here)."""
    return (row.progress or {}).get("est_tokens")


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


def _enqueue(ip, public_q, snap_id, selection, ctx, scope=None):
    """Returns (mode, row_id_or_cached_row): cached | shared | replaced | queued."""
    scope = normalize_scope(scope)
    key = _cache_key(public_q, snap_id, selection, [], scope)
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
    if scope:
        job["scope"] = scope
    mine = (ResearchRequest.query.filter_by(ip_hash=ip, status="queued").order_by(ResearchRequest.id).first())
    if mine:  # refine while waiting: keep the place in line, swap the question
        mine.question, mine.cache_key, mine.job, mine.heartbeat_at = public_q, key, job, now
        db.session.commit()
        return "replaced", mine.id
    row = ResearchRequest(ip_hash=ip, question=public_q, cache_key=key, snapshot_id=snap_id, status="queued",
                          heartbeat_at=now, job=job, attempts=0, priority=0 if ip.startswith("curator-") else 10)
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
communities: healthcare access, the economy, housing, energy, environment (EPA pollution, Superfund, brownfields), education
(attainment, child poverty, schools), community resilience (FEMA National Risk Index, NOAA storm losses) and public
investment (federal grants per resident, New Markets Tax Credits, Opportunity Zones). Heavy national analysis is done by SubQ Savant, which reads a ~3 million
token package with every county (health, economic, housing, energy, EPA environmental, education, disaster-risk and federal-investment indicators), hospital, health-center
site, nursing home, power plant, Superfund site and census tract (data from GeoAmCan). You decide each turn.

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

Out-of-scope or harmful requests: route "chat" and politely steer back to communities.
suggestions: up to 3 short follow-up questions the user might ask next (empty list is fine)."""


def _status_block(ip):
    """What the chat should know about the public analysis line right now."""
    now = utcnow()
    eta = _eta_s()
    lines = ["## System status (public analysis line)"]
    running = (ResearchRequest.query.filter(ResearchRequest.status == "running", NATIONAL,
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
    from topics_data import FORMULAS as TOPIC_FORMULAS
    lines.append("Economic distress index: " + TOPIC_FORMULAS["econDistress"])
    lines.append("Housing pressure index: " + TOPIC_FORMULAS["housingPressure"])
    lines.append("Each analysis sends SubQ Savant the WHOLE national package in one context (no retrieval): all 3,144 "
                 "counties with 37 indicators, every CMS hospital, HRSA health-center site, nursing home and 84,120 census "
                 "tracts — about 2.8 million tokens — so it can compare every place at once.")
    return "\n".join(lines)


def _state_block(state_ab):
    """State View context for the chat: which state, and what its completed studies found."""
    from models import StateStudy
    name = STATE_FULL[state_ab]
    fips = next((f for f, a in __import__("health_context").STATES.items() if a == state_ab), None)
    lines = [f"## State View: {name}",
             f"The visitor is looking at {name} ({state_ab}) in State View. Read 'here', 'this state', 'my state' and "
             f"unqualified places as {name}. When the request needs an analysis, rewrite it as a standalone question "
             f"about {name}; the analysis will read {name}'s full data package. Suggest follow-ups about {name}."]
    done = StateStudy.query.filter_by(state=fips, status="completed").all() if fips else []
    for st in done:
        r = st.result or {}
        lines.append(f"- {name} {st.category} study: {r.get('title') or ''}. {r.get('summary') or ''}"[:900])
    if not done:
        lines.append(f"No {name} State Intelligence Study has completed yet; say so if asked about their findings.")
    return "\n".join(lines)


def _router_messages(question, history, selection, pkg_fips, snap_id, ip=None, state_ab=None):
    from research_context import LEGEND, county_rows_csv
    fips = []
    if selection and selection in pkg_fips:
        fips.append(selection)
    if history:
        fips += [f for f in history[-1]["flagged"][:40] if f not in fips]
    parts = [LEGEND, _status_block(ip)] + ([_state_block(state_ab)] if state_ab else [])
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


def _cache_key(q, snap_id, selection, history, scope=None):
    if not scope:  # unchanged for national jobs, so existing cached answers still match
        return hashlib.sha256(json.dumps([q.lower(), snap_id, selection, history]).encode()).hexdigest()
    return hashlib.sha256(json.dumps([q.lower(), snap_id, selection, history, scope], sort_keys=True).encode()).hexdigest()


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
    # State View: the chosen state scopes the chat and any analysis it starts.
    state_ab = str(ctx.get("state") or "").upper()
    state_ab = state_ab if state_ab in STATE_FULL else None
    scope = {"label": f"{STATE_FULL[state_ab]}, all tables", "states": [state_ab]} if state_ab else None
    snap_id = snap.id
    key = _cache_key(question, snap_id, selection, history, normalize_scope(scope))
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
                out, usage, model = openai_chat_json(_router_messages(question, history, selection, pkg_fips, snap_id, ip,
                                                                      state_ab=state_ab),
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
        mode, ref = _enqueue(ip, subq_question, snap_id, selection, ctx, normalize_scope(scope))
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
    unemp = [x for x in d if x[2].get("unemployment") is not None and pop(x[2]) >= 10000]
    if unemp:
        u = max(unemp, key=lambda x: x[2]["unemployment"])
        facts.append(f"Among counties with 10,000+ residents, {u[0]}, {u[1]} has the highest unemployment rate: "
                     f"{u[2]['unemployment']:g}% ({u[2].get('unemployment_year') or 'latest year'}, BLS).")
    hp = [x for x in d if x[2].get("hpiGrowth5") is not None]
    if hp:
        doubled = [x for x in hp if x[2]["hpiGrowth5"] >= 60]
        facts.append(f"Home prices rose 60% or more in five years in {len(doubled):,} of {len(hp):,} counties "
                     f"FHFA tracks.")
    en = [x for x in d if x[2].get("energyCap")]
    if en:
        top = max(en, key=lambda x: x[2]["energyCap"])
        facts.append(f"{top[0]}, {top[1]} hosts the most operating power capacity of any county: "
                     f"{top[2]['energyCap']:,.0f} MW (EIA-860M).")
        q = max(d, key=lambda x: x[2].get("queueMW") or 0)
        if q[2].get("queueMW"):
            facts.append(f"{q[0]}, {q[1]} has the most power waiting to connect: {q[2]['queueMW']:,.0f} MW in "
                         f"{q[2].get('queueN', 0):,} active interconnection requests (LBNL).")
        clean = [x for x in en if (x[2].get("cleanShare") or 0) >= 99]
    tox = [x for x in d if x[2].get("toxicLbs")]
    if tox:
        t = max(tox, key=lambda x: x[2]["toxicLbs"])
        facts.append(f"{t[0]}, {t[1]} reported the most toxic releases of any county in 2024: {t[2]['toxicLbs']:,.0f} pounds (EPA TRI).")
        sf = max(d, key=lambda x: x[2].get("superfundNPL") or 0)
        if sf[2].get("superfundNPL"):
            facts.append(f"{sf[0]}, {sf[1]} has the most Superfund priority sites: {sf[2]['superfundNPL']} on or proposed for the NPL.")
        air = max(d, key=lambda x: x[2].get("unhealthyDays") or 0)
        if air[2].get("unhealthyDays"):
            facts.append(f"{air[0]}, {air[1]} logged {air[2]['unhealthyDays']} unhealthy air days in 2025, the most of any monitored county (EPA AirData).")
    if en:
        facts.append(f"{len(clean):,} counties already get 99%+ of their operating power capacity from clean sources.")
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
    waiting = ResearchRequest.query.filter(ResearchRequest.status == "queued", NATIONAL).order_by(ResearchRequest.id).all()
    latest = (ResearchRequest.query.filter(ResearchRequest.status == "done", ResearchRequest.result.isnot(None),
                                           ResearchRequest.context_chars.isnot(None), NATIONAL)
              .order_by(ResearchRequest.finished_at.desc()).limit(8).all())
    snap = latest_snapshot()
    pkg = None
    if snap:
        try:
            pkg = get_package(snap)
        except Exception:  # noqa: BLE001
            pkg = None
    out = {
        "now": [{"id": r.id, "question": r.question, "scope": _scope_label(r), "est_tokens": _job_tokens(r),
                 "sections": (r.progress or {}).get("sections"), **_live_fields(r, eta)} for r in running],
        "line": [{"id": r.id, "position": i + 1, "question": r.question, "waiting": _elapsed_since(r.created_at)}
                 for i, r in enumerate(waiting)],
        "cooldown": _cooldown_left(now),
        "eta": eta,
        "latest": [{"id": r.id, "question": r.question, "title": (r.result or {}).get("title"),
                    "finished": r.finished_at.isoformat(), "prompt_tokens": r.prompt_tokens,
                    "latency_s": round((r.latency_ms or 0) / 1000), "flagged": len((r.result or {}).get("flagged") or [])}
                   for r in latest],
        "package": ({**_ctx_info(pkg), "samples": [{"key": s["key"], "label": s["label"], "rows": s["rows"],
                                                     **s.get("sample", {})} for s in pkg["sections"]],
                     "datasets": [{"name": d["name"], "owner": d["owner"], "vintage": d["vintage"]} for d in DATASETS.values()],
                     "columns": len(COUNTY_COLS)} if pkg else None),
        "facts": _facts(snap.id) if snap else [],
        "server_time": now.isoformat(),
    }
    resp = jsonify(out)
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _scope_label(r):
    return ((r.job or {}).get("scope") or {}).get("label")


def _history_row(r):
    res = r.result or {}
    ctx = res.get("context") or {}
    return {"id": r.id, "question": r.question, "title": res.get("title"), "finished": r.finished_at.isoformat(),
            "prompt_tokens": r.prompt_tokens, "completion_tokens": ctx.get("completion_tokens"),
            "reasoning_tokens": ctx.get("reasoning_tokens"), "latency_s": round((r.latency_ms or 0) / 1000),
            "topics": res.get("topics") or result_topics(res.get("metric"), res.get("relationship"), res.get("standouts")),
            "flagged": len(res.get("flagged") or []), "standouts": len(res.get("standouts") or []),
            "relationship": bool(res.get("relationship")), "scope": _scope_label(r),
            "answerable": res.get("answerable", True) is not False}


NATIONAL = ~ResearchRequest.ip_hash.startswith("curator-state-")   # state studies have their own views


def _done_query():
    return ResearchRequest.query.filter(ResearchRequest.status == "done", ResearchRequest.result.isnot(None),
                                        ResearchRequest.context_chars.isnot(None), NATIONAL)


def _mini(r):
    """Public SubQ stats for one analysis (shown under each stand-out fact)."""
    res = r.result or {}
    ctx = res.get("context") or {}
    return {"id": r.id, "title": res.get("title"), "prompt_tokens": r.prompt_tokens, "scope": _scope_label(r),
            "reasoning_tokens": ctx.get("reasoning_tokens"), "latency_s": round((r.latency_ms or 0) / 1000),
            "topics": res.get("topics") or result_topics(res.get("metric"), res.get("relationship"), res.get("standouts"))}


@bp.get("/public/results")
def public_results():
    """Paginated history of public analyses, newest first. Public by design; no private fields."""
    limit = max(1, min(request.args.get("limit", 20, type=int), 50))
    q = _done_query()
    before = request.args.get("before", type=int)
    if before:
        q = q.filter(ResearchRequest.id < before)
    rows = q.order_by(ResearchRequest.id.desc()).limit(limit + 1).all()
    return jsonify(items=[_history_row(r) for r in rows[:limit]],
                   next_before=rows[limit - 1].id if len(rows) > limit else None)


@bp.get("/public/facts")
def public_facts():
    """Stand-out facts pooled from recent public analyses, plus data facts from the snapshot."""
    out, seen = [], set()
    for r in _done_query().order_by(ResearchRequest.id.desc()).limit(30):
        for st in (r.result or {}).get("standouts") or []:
            key = (st.get("title") or "").strip().lower()
            if key and key not in seen:
                seen.add(key)
                out.append({**{k: st.get(k) for k in ("title", "fact", "why", "fips", "metric")},
                            "topic": LAYER_METRICS.get(st.get("metric"), {}).get("topic", "healthcare"),
                            "analysis": {**_mini(r), "question": r.question}})
    snap = latest_snapshot()
    resp = jsonify(standouts=out[:60], data=_facts(snap.id) if snap else [])
    resp.headers["Cache-Control"] = "public, max-age=30"
    return resp


@bp.get("/public/results/<int:rid>")
def public_result(rid):
    row = db.session.get(ResearchRequest, rid)
    if not row or row.status != "done" or not row.result:
        return jsonify(error="Not found"), 404
    res = dict(row.result)
    if res.get("kind") == "state_study" and isinstance(res.get("context"), dict):
        res["context"].setdefault("latency_s", res["context"].get("duration_s"))
    if res.get("kind") != "state_study":   # state studies have no national map layer
        res.setdefault("topics", result_topics(res.get("metric"), res.get("relationship"), res.get("standouts")))
    res["job_id"] = row.id
    return jsonify(res)


@bp.get("/research/job/<int:rid>")
def research_job(rid):
    """Re-attach to a job after a refresh (jobs are public, so no ownership check is needed)."""
    row = db.session.get(ResearchRequest, rid)
    if not row or row.context_chars is None and row.status not in ("queued", "running"):
        return jsonify(error="Not found"), 404
    try:
        ctx_info = _ctx_info(get_package(db.session.get(ContextSnapshot, row.snapshot_id), (row.job or {}).get("scope")))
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
    # Topics are rebuilt onto the same snapshot, so the version includes their build times.
    ver = f"{snap.id}-" + "-".join(sorted(str(t.get("built_at", "")) for t in ((snap.sources or {}).get("topics") or {}).values()))
    etag = f'"layers-{hashlib.sha1(ver.encode()).hexdigest()[:12]}"'
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers={"ETag": etag})
    if ver not in _layers_cache:
        counties = CountyHealth.query.filter_by(snapshot_id=snap.id).order_by(CountyHealth.fips).all()
        # Only layers with real values; the rest stay illustrative in the frontend until their topic is built.
        ids = [m for m in LAYER_METRICS if any(c.data.get(m) is not None for c in counties)]
        rows = [[c.fips] + [c.data.get(m) for m in ids] for c in counties]
        # Observed yearly population points for the timeline: {fips: [{year: pop}, {year: pop65}]}
        series = {c.fips: [c.data["series"]["pop"], c.data["series"]["pop65"],
                           c.data["series"].get("unemployment") or {}, c.data["series"].get("hpi") or {}]
                  for c in counties if c.data.get("series")}
        _layers_cache.clear()
        _layers_cache[ver] = json.dumps({
            "snapshot": snap.id, "built_at": snap.built_at.strftime("%Y-%m-%d"),
            "metrics": {k: dict(LAYER_METRICS[k], source=(snap.sources.get("formulas") or {}).get(k, "")) for k in ids},
            "columns": ids, "rows": rows,
            "series": series, "series_sources": (snap.sources or {}).get("series"),
            "pcp_col": "pcp_physicians_2023",
            "pcp": {c.fips: c.data.get("pcp_physicians_2023") for c in counties},
        }, separators=(",", ":"))
    return Response(_layers_cache[ver], mimetype="application/json",
                    headers={"ETag": etag, "Cache-Control": "public, max-age=300"})


@bp.get("/geo/env-sites")
def env_sites():
    """Superfund, brownfield and top TRI sites for the Environment overlay (public EPA data)."""
    from topics_data import ENV_SITES_FILE
    try:
        st = ENV_SITES_FILE.stat()
    except OSError:
        return jsonify(error="Environment data not built yet"), 503
    etag = f'"env-{int(st.st_mtime)}-{st.st_size}"'
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers={"ETag": etag})
    return Response(ENV_SITES_FILE.read_bytes(), mimetype="application/json",
                    headers={"ETag": etag, "Cache-Control": "public, max-age=600"})


@bp.get("/geo/energy-plants")
def energy_plants():
    """Power plants >= 1 MW for the Energy map overlay (public EIA data, built by topics_data.build_energy)."""
    from topics_data import ENERGY_PLANTS_FILE
    try:
        st = ENERGY_PLANTS_FILE.stat()
    except OSError:
        return jsonify(error="Energy data not built yet"), 503
    etag = f'"plants-{int(st.st_mtime)}-{st.st_size}"'
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers={"ETag": etag})
    return Response(ENERGY_PLANTS_FILE.read_bytes(), mimetype="application/json",
                    headers={"ETag": etag, "Cache-Control": "public, max-age=600"})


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


def queue_studies(studies, echo=print):
    """Queue curated library studies straight into the public line (no router; one line slot each)."""
    snap = latest_snapshot()
    if not snap:
        raise RuntimeError("No context snapshot yet")
    out = []
    for st in studies:
        q = re.sub(r"\s+", " ", str(st.get("question") or "")).strip()
        if not q:
            continue
        ip = "curator-" + hashlib.sha256(q.lower().encode()).hexdigest()[:40]
        scope = normalize_scope(st.get("scope"))
        if scope:
            ip = "curator-" + hashlib.sha256((q.lower() + json.dumps(scope, sort_keys=True)).encode()).hexdigest()[:40]
        mode, ref = _enqueue(ip, q, snap.id, None, {"topic": st.get("topic")}, scope)
        rid = ref if isinstance(ref, int) else ref.id
        echo(f"{mode:8} #{rid}  [{st.get('topic')}] {('{' + scope['label'] + '} ') if scope else ''}{q}")
        out.append((mode, rid))
    return out
