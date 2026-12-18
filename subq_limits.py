"""Token-aware admission for SubQ Savant requests.

SubQ publishes per-organization limits (defaults below; set the .env values to our actual allocation):
requests per minute, input / output / combined tokens per minute, concurrent requests, concurrent input
tokens, and the per-request context window. The ledger is the research_requests table itself: a job is
admitted (status running, started_at set) only when it fits every limit counted over the requests already
in flight and those started in the trailing 60 seconds. Unmeasured requests count at their estimate and
their full output reservation, so the ledger errs on the safe side. 429s still honour Retry-After in
subq_client; nothing here tries to exceed or work around a limit.
"""
import os
from datetime import timedelta

from sqlalchemy import text

from extensions import db


def _int(name, default):
    try:
        return int(os.environ.get(name) or default)
    except ValueError:
        return default


# SubQ's 429 bodies state the organization's real limit, e.g. "(Start tier) on concurrent input tokens:
# Limit 5,000,000". We adopt what the provider states (it overrides .env for that limit), so a tier change
# is followed exactly: never above what SubQ says, never left below it.
LEARNED = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "subq-learned.json")
_LEARN_KEYS = {"concurrent input tokens": "concurrent_input", "concurrent requests": "concurrent",
               "input tokens per minute": "itpm", "output tokens per minute": "otpm",
               "requests per minute": "rpm", "tokens per minute": "tpm"}
_learned = {"mtime": None, "v": {}}


def learn(body):
    import json, re, time as _t
    m = re.search(r"\(([^)]*tier)\) on ([a-z ]+): Limit ([0-9,]+)", body or "")
    if not m:
        return None
    key = _LEARN_KEYS.get(m.group(2).strip())
    if not key:
        return None
    cur = _read_learned()
    val = int(m.group(3).replace(",", ""))
    if cur.get(key) == val and cur.get("tier") == m.group(1) and cur.get("message"):
        return key
    cur.update({key: val, "tier": m.group(1), "updated": int(_t.time()), "message": re.sub(r"organization [0-9a-f-]+", "organization …", body)[:600]})
    tmp = LEARNED + ".tmp"
    with open(tmp, "w") as f:
        json.dump(cur, f)
    os.replace(tmp, LEARNED)
    return key


def _read_learned():
    import json
    try:
        mt = os.path.getmtime(LEARNED)
    except OSError:
        return {}
    if mt != _learned["mtime"]:
        try:
            _learned.update(mtime=mt, v=json.load(open(LEARNED)))
        except (OSError, ValueError):
            return {}
    return dict(_learned["v"])


def limits():
    lim = _configured()
    learned = _read_learned()
    import time as _t
    if _t.time() - (learned.get("updated") or 0) > int(os.environ.get("SUBQ_LEARNED_TTL_S") or 900):
        return lim   # stale: a tier change (or SubQ's own transition glitch) must not pin us forever
    for k in _LEARN_KEYS.values():
        if isinstance(learned.get(k), int):
            lim[k] = learned[k]
    return lim


def _configured():
    return {
        "rpm": _int("SUBQ_RPM", 250),
        "itpm": _int("SUBQ_ITPM", 5_000_000),
        "otpm": _int("SUBQ_OTPM", 500_000),
        "tpm": _int("SUBQ_TPM", 5_500_000),
        "concurrent": _int("SUBQ_MAX_CONCURRENT", 10),
        "concurrent_input": _int("SUBQ_MAX_CONCURRENT_INPUT", 5_000_000),
        "window": _int("SUBQ_CONTEXT_WINDOW", 4_000_000),
        "max_output": _int("SUBQ_MAX_TOKENS", 100_000),
    }


def usage(now, run_heartbeat):
    """In-flight and trailing-60s token use from the job table."""
    q = text("""
        SELECT
          count(*) FILTER (WHERE status='running' AND heartbeat_at >= :alive)                                   AS inflight_n,
          coalesce(sum(est_in + res_out * :out_in) FILTER (WHERE status='running' AND heartbeat_at >= :alive), 0) AS inflight_in,   -- Start tier counted max_tokens here; Build does not
          count(*) FILTER (WHERE started_at >= :minute)                                                        AS min_n,
          coalesce(sum(coalesce(prompt_tokens, est_in)) FILTER (WHERE started_at >= :minute), 0)               AS min_in,
          coalesce(sum(CASE WHEN status IN ('done','error') THEN coalesce(completion_tokens, 0) ELSE res_out END)
                   FILTER (WHERE started_at >= :minute), 0)                                                    AS min_out
        FROM (SELECT status, heartbeat_at, started_at, prompt_tokens, completion_tokens,
                     coalesce((progress->>'est_tokens')::bigint, (job->>'est_tokens')::bigint, 0) AS est_in,
                     coalesce((progress->>'reserved_out')::bigint, (job->>'reserved_out')::bigint, :res_out) AS res_out
              FROM research_requests
              WHERE started_at >= :minute OR status='running') r""")
    lim = limits()
    row = db.session.execute(q, {"alive": now - run_heartbeat, "minute": now - timedelta(seconds=60),
                                 "res_out": lim["max_output"], "out_in": _out_counts()}).mappings().one()
    return dict(row)


def _out_counts():
    """1 if SubQ counts a request's max_tokens toward concurrent input (Start tier did: 'Used' included it).
    On Build its 429 reports 'Requested' = input only, and a 4M max_tokens probe was accepted under a 1M limit."""
    return 1 if os.environ.get("SUBQ_OUTPUT_COUNTS_CONCURRENT", "0") == "1" else 0


def admit(est_in, now, run_heartbeat, reserved_out=None, solo=False):
    """(ok, reason). est_in: the request's input tokens (estimate); reserved_out: its output cap.
    solo: a request larger than our recorded concurrent-input allocation, sent only when nothing else is in
    flight; SubQ itself decides whether it fits (a refusal that says retrying cannot succeed is not retried)."""
    lim = limits()
    out = reserved_out or lim["max_output"]
    if est_in + out > lim["window"]:
        return False, f"request needs {est_in + out:,} tokens; context window is {lim['window']:,}"
    u = usage(now, run_heartbeat)
    if solo:
        if u["inflight_n"]:
            return False, "waiting for every other request to finish (runs alone)"
        lim = dict(lim, concurrent_input=max(lim["concurrent_input"], est_in + out * _out_counts()))
    checks = [
        (u["inflight_n"] + 1 <= lim["concurrent"], "concurrent requests"),
        (u["inflight_in"] + est_in + out * _out_counts() <= lim["concurrent_input"], "concurrent input tokens"),
        (u["min_n"] + 1 <= lim["rpm"], "requests per minute"),
        (u["min_in"] + est_in <= lim["itpm"], "input tokens per minute"),
        (u["min_out"] + out <= lim["otpm"], "output tokens per minute"),
        (u["min_in"] + u["min_out"] + est_in + out <= lim["tpm"], "combined tokens per minute"),
    ]
    for ok, name in checks:
        if not ok:
            return False, f"waiting for {name} capacity"
    return True, "ok"
