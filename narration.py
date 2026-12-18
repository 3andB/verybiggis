"""Narrated voice-overs: a 20-25 second spoken introduction to each completed study.

SubQ Savant writes the script from the study's own result and its measured run (so every number spoken is a
number SubQ actually produced or we actually measured); ElevenLabs reads it in one voice; the mp3 is stored
under data/narration and served straight from disk. Script requests are tiny and go one at a time, each
admitted through the same token ledger as the studies, so they never push SubQ past its limits.
"""
import json
import os
import re
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

import subq_limits
from subq_client import SubQError, chat_json

ROOT = Path(__file__).resolve().parent / "data" / "narration"
TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=mp3_44100_128"
DEFAULT_VOICE = ("21m00Tcm4TlvDq8ikWAM", "Rachel")   # ElevenLabs stock voice: calm, professional American female
MIN_WORDS, MAX_WORDS = 40, 52   # 20-25 seconds: this voice reads ~2.1 words a second

SCHEMA = {"type": "object", "additionalProperties": False, "required": ["script"],
          "properties": {"script": {"type": "string"}}}

SYSTEM = (
    "You write the voice-over that plays when a viewer opens a study on VeryBigGIS. Write ONE spoken paragraph of "
    f"{MIN_WORDS}-{MAX_WORDS} words, about 20-25 seconds read calmly, in two movements. First, one or two sentences "
    "that set up the study: what the viewer is looking at on the map and why it matters to people who live there. "
    "Then the turn to SubQ: say how much SubQ Savant read in one request (measured_input_tokens, e.g. 3.8 million "
    "tokens) and land on the single discovery in FEATURED_DISCOVERY, told concretely, with its place and figure. "
    "End on that discovery. Vary the wording of the SubQ sentence; avoid stock phrases such as 'not a sample or "
    "summary', 'whole collection at once', 'remarkably'. Rules: use only numbers and places given in FACTS, written "
    "as digits (3.8 million tokens for 3,820,844; 32 percent); never spell numbers out as words; never invent "
    "figures or causes; a correlation is a correlation, not a cause; no greetings, lists, stage directions, emojis "
    "or quotation marks; plain American English suitable for text-to-speech. Always write full state names "
    "(Kings County, New York), never postal codes such as NY or TX. Prefer rounded figures a listener can take in "
    "(3.4 million, about 6,100, 116 percent) over long exact numbers."
)


def _key():
    return os.environ.get("ELEVENLABS_KEY") or os.environ.get("ELEVENLANS_KEY")


def voice():
    v = (os.environ.get("NARRATOR_VOICE") or "").strip()
    if v:
        vid, _, name = v.partition(":")
        return vid, name or "Narrator"
    return DEFAULT_VOICE


def path_for(kind, ident):
    return ROOT / f"{kind}-{ident}.mp3"


def meta(kind, ident):
    p = path_for(kind, ident).with_suffix(".json")
    return json.loads(p.read_text()) if p.exists() else None


# ---------- facts ----------

def _fmt(n):
    return f"{n:,}" if isinstance(n, int) else str(n)


def featured(standouts, findings):
    """The one discovery the voice-over lands on: SubQ's first stand-out fact, else its first finding."""
    for st in standouts or []:
        if st.get("fact") or st.get("title"):
            return {"title": st.get("title"), "fact": (st.get("fact") or "")[:500], "why": (st.get("why") or "")[:240]}
    for f in findings or []:
        if f.get("text") or f.get("title"):
            return {"title": f.get("title"), "fact": (f.get("text") or "")[:500], "kind": f.get("kind") or f.get("label")}
    return None


def national_facts(r):
    res = r.result or {}
    ctx = res.get("context") or {}
    secs = ctx.get("sections") or []
    records = sum(int(s.get("rows") or 0) for s in secs)
    return {
        "scope": "the whole United States",
        "title": res.get("title"), "question": r.question,
        "summary": (res.get("summary") or "")[:1400],
        "FEATURED_DISCOVERY": featured(res.get("standouts"), res.get("findings")),
        "measured_input_tokens": r.prompt_tokens or ctx.get("prompt_tokens"),
        "records_in_package": records or None,
        "tables_in_package": len(secs) or None,
        "context_window_tokens": ctx.get("window") or 4_000_000,
        "single_request": True,
        "seconds_to_answer": round((r.latency_ms or 0) / 1000) or None,
        "model": ctx.get("model") or "subq-savant-1.4",
    }


def state_facts(s, state_name):
    res = s.result or {}
    run = s.run or {}
    pkg = s.package or {}
    return {
        "scope": f"the state of {state_name}",
        "title": res.get("title"), "question": (res.get("question") or ""),
        "summary": (res.get("summary") or "")[:1400],
        "FEATURED_DISCOVERY": featured(res.get("standouts"), res.get("discoveries")),
        "measured_input_tokens": run.get("prompt_tokens") or run.get("input_tokens"),
        "records_in_package": pkg.get("records") or run.get("records"),
        "datasets_in_package": len(pkg.get("datasets") or []) or run.get("datasets"),
        "context_window_tokens": 4_000_000,
        "single_request": True,
        "seconds_to_answer": run.get("duration_s"),
        "model": run.get("model") or "subq-savant-1.4",
    }


# ---------- speech ----------

_AMBIG = {"IN", "OR", "ME", "OK", "HI", "ID", "AL", "MA", "PA", "CO", "DE", "LA", "MO", "MD", "VA", "WA", "GA", "SC", "NE", "MT", "UT"}
_NUM = re.compile(r"(?<![\w.])(\$)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*(million|billion|thousand)\b)?(\s*%)?")
_HEDGE = re.compile(r"(about|around|nearly|roughly|almost|over|more than|less than|under|some|approximately)\s*$", re.I)


def _state_names():
    from research import STATE_FULL
    return STATE_FULL


def _say(v, money):
    """A rounded, speakable form of v and whether rounding changed it."""
    cur = "$" if money else ""
    if v >= 1e9:
        r = round(v / 1e9, 1); t = f"{cur}{r:g} billion"; return t, abs(r * 1e9 - v) > 1e-6 * v
    if v >= 1e6:
        r = round(v / 1e6, 1); t = f"{cur}{r:g} million"; return t, abs(r * 1e6 - v) > 1e-6 * v
    if v >= 1000:
        mag = 10 ** (len(str(int(v))) - 2)
        r = int(round(v / mag) * mag)
        return f"{cur}{r:,}", r != v
    if v >= 10 and v != int(v):
        return f"{cur}{round(v):g}", True
    return f"{cur}{v:g}" if v != int(v) else f"{cur}{int(v)}", False


def speakable(text):
    """What the voice reads: large numbers rounded ('3,413,405' -> '3.4 million', '6,096' -> 'about 6,100'),
    decimals above 10 to whole numbers, years untouched, and state postal codes as full names."""
    names = _state_names()
    out, pos = [], 0
    for m in _NUM.finditer(text):
        money, whole, dec, unit, pct = m.group(1), m.group(2), m.group(3) or "", m.group(4), m.group(5)
        raw = whole.replace(",", "")
        if not unit and not dec and not money and "," not in whole and len(raw) == 4 and 1900 <= int(raw) <= 2099:
            continue   # a year
        v = float(raw + dec) * {"million": 1e6, "billion": 1e9, "thousand": 1e3}.get((unit or "").lower(), 1)
        said, changed = _say(v, bool(money))
        if not unit and v < 1000 and not changed and not pct:
            continue
        before = text[pos:m.start()]
        if changed and v >= 1000 and not _HEDGE.search(before) and not unit:
            said = "about " + said
        out.append(before + said + (" percent" if pct else ""))
        pos = m.end()
    text = "".join(out) + text[pos:]

    def state(m):
        code = m.group(2)
        if code not in names or (not m.group(1) and code in _AMBIG):
            return m.group(0)
        return (m.group(1) or "") + names[code]
    text = re.sub(r"(,\s*)?\b([A-Z]{2})\b(?![\w-])", state, text)
    return re.sub(r"\babout about\b", "about", re.sub(r"\s+", " ", text)).strip()


def template_script(facts):
    """Deterministic fallback when SubQ's script fails the checks: built only from the facts."""
    scope = facts.get("scope") or "this map"
    place = scope.replace("the state of ", "").replace("the whole United States", "the United States")
    title = (facts.get("title") or facts.get("question") or "this study").rstrip(".")
    tok = facts.get("measured_input_tokens")
    f = facts.get("FEATURED_DISCOVERY") or {}
    fact = (f.get("fact") or f.get("title") or "").strip()
    first = re.split(r"(?<=[.!?])\s+", fact)[0] if fact else ""
    words = first.split()
    if len(words) > 26:
        first = " ".join(words[:26]).rstrip(",;:") + "."
    tok_s = f"{tok / 1e6:.1f} million tokens" if tok and tok >= 1e6 else f"{tok:,} tokens" if tok else "the complete evidence"
    s1 = f"On this map: {title}." if place.lower() in title.lower() else f"On this map of {place}: {title}."
    s2 = f" SubQ Savant read {tok_s} of {place} evidence in one request" + (f", and found this: {first}" if first else ".")
    return (s1 + s2).replace("..", ".")


# ---------- checks ----------

_WORDNUM = re.compile(r"\d[\d,]*(?:\.\d+)?")


def _numbers_ok(script, facts):
    """Every figure in the script must come from the facts (allowing rounding, e.g. 3.8 million for 3,820,844)."""
    blob = json.dumps(facts)
    known = [float(x.replace(",", "")) for x in _WORDNUM.findall(blob)]
    for m in re.finditer(r"(\d[\d,]*(?:\.\d+)?)\s*(million|thousand|percent|%)?", script):
        v = float(m.group(1).replace(",", ""))
        unit = (m.group(2) or "").lower()
        v *= {"million": 1e6, "thousand": 1e3}.get(unit, 1)
        if v < 11 and unit not in ("million", "thousand"):   # small counts ("one pass", "three findings")
            continue
        if not any(abs(v - k) <= max(0.06 * k, 0.6) for k in known):
            return False, m.group(0)
    return True, None


_SPELLED = re.compile(r"\b(eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|"
                      r"sixty|seventy|eighty|ninety|hundred)\b|(?<![\d.] )\b(thousand|million|billion)\b", re.I)


def _words(s):
    return len(re.findall(r"[A-Za-z0-9'’-]+", s))


# ---------- SubQ (script) ----------

def _wait_for_room(est_in, reserved_out, log):
    from research import RUN_HEARTBEAT, utcnow
    from extensions import db
    while True:
        ok, why = subq_limits.admit(est_in, utcnow(), RUN_HEARTBEAT, reserved_out)
        db.session.rollback()
        if ok:
            return
        log(f"  waiting: {why}")
        time.sleep(15)


def write_script(facts, log=print, note=None, words=(MIN_WORDS, MAX_WORDS)):
    lo, hi = words
    msgs = [{"role": "system", "content": SYSTEM},
            {"role": "user", "content": "FACTS:\n" + json.dumps(facts, indent=1, default=str) + (f"\n\n{note}" if note else "")}]
    est = len(json.dumps(msgs)) // 3 + 200
    last = None
    for attempt in range(2):
        _wait_for_room(est, 8000, log)
        prev = os.environ.get("SUBQ_REASONING_EFFORT")
        os.environ["SUBQ_REASONING_EFFORT"] = "low"
        try:
            out, usage, model = chat_json(msgs, SCHEMA, max_tokens=8000, timeout=300)
        finally:
            if prev is None:
                os.environ.pop("SUBQ_REASONING_EFFORT", None)
            else:
                os.environ["SUBQ_REASONING_EFFORT"] = prev
        script = re.sub(r"\s+", " ", (out or {}).get("script") or "").strip().strip('"')
        n = _words(script)
        ok, bad = _numbers_ok(script, facts)
        if ok and _SPELLED.search(script):
            ok, bad = False, _SPELLED.search(script).group(0) + " (write numbers as digits)"
        if lo - 6 <= n <= hi + 6 and ok:   # loose: the recorded length is checked after speaking
            return script, usage, model
        last = f"{n} words" + (f", unsupported number {bad!r}" if not ok else "")
        msgs.append({"role": "assistant", "content": json.dumps(out)})
        msgs.append({"role": "user", "content": f"Rewrite: {last}. Keep {lo}-{hi} words and use only numbers from FACTS."})
    log(f"  script rejected after retry ({last}); using the facts-only template")
    return template_script(facts), None, "template"



# ---------- ElevenLabs (voice) ----------

def speak(script, dest):
    key = _key()
    if not key:
        raise RuntimeError("ELEVENLABS_KEY is not set")
    vid, _ = voice()
    body = {"text": script, "model_id": "eleven_multilingual_v2",
            "voice_settings": {"stability": 0.5, "similarity_boost": 0.8, "style": 0.3, "use_speaker_boost": True,
                               "speed": 1.0}}
    for attempt in range(4):
        r = requests.post(TTS_URL.format(voice=vid), json=body, timeout=120,
                          headers={"xi-api-key": key, "Content-Type": "application/json", "Accept": "audio/mpeg"})
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(float(r.headers.get("Retry-After") or 5 * (attempt + 1)))
            continue
        if r.status_code != 200 or not r.content.startswith((b"ID3", b"\xff")):
            raise RuntimeError(f"ElevenLabs {r.status_code}: {r.text[:200]}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False, suffix=".tmp") as f:
            f.write(r.content)
        os.chmod(f.name, 0o644)
        os.replace(f.name, dest)
        return len(r.content)
    raise RuntimeError("ElevenLabs kept refusing (rate limited)")


def mp3_seconds(n_bytes):
    return round(n_bytes * 8 / 128_000, 1)   # constant 128 kbps


def narrate(kind, ident, facts, *, force=False, log=print):
    mp3 = path_for(kind, ident)
    if mp3.exists() and not force:
        return "exists"
    # The recording itself must run 20-25 s; figures read slowly, so measure and rewrite if it misses.
    note, bounds = None, (MIN_WORDS, MAX_WORDS)
    best = None   # (distance from 22.5 s, script, usage, model, n): if no take lands in 20-25 s, keep the closest
    for attempt in range(3):
        try:
            script, usage, model = write_script(facts, log, note, bounds)
        except SubQError:
            if best:
                break
            raise
        n = speak(speakable(script), mp3.with_suffix(f".take{attempt}.mp3"))
        secs = mp3_seconds(n)
        if not best or abs(secs - 22.5) < best[0]:
            best = (abs(secs - 22.5), script, usage, model, n, attempt)
        if 19.5 <= secs <= 25.5:
            break
        words = _words(script)
        target = max(30, round(words * 22.5 / secs))
        note = (f"A previous version of {words} words ran {secs:.1f} seconds aloud. Aim for about {target} words so it "
                f"lands between 20 and 25 seconds.")
        bounds = (target - 3, target + 3)
        log(f"  {kind} {ident}: {secs:.1f}s, rewriting toward {target} words")
    _, script, usage, model, n, take = best
    os.replace(mp3.with_suffix(f".take{take}.mp3"), mp3)
    for t in range(3):
        mp3.with_suffix(f".take{t}.mp3").unlink(missing_ok=True)
    vid, vname = voice()
    info = {"kind": kind, "id": str(ident), "script": script, "spoken": speakable(script), "words": _words(script), "seconds": mp3_seconds(n),
            "voice": vname, "voice_id": vid, "script_model": model,
            "script_usage": {k: usage.get(k) for k in ("prompt_tokens", "completion_tokens")} if usage else None,
            "title": facts.get("title"), "created": datetime.now(timezone.utc).isoformat()}
    tmp = mp3.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(info, indent=1))
    os.replace(tmp, mp3.with_suffix(".json"))
    return info


def revoice(kind, ident, log=print):
    """Re-record an existing voice-over from its stored script, read in speakable form (no new SubQ call)."""
    m = meta(kind, ident)
    if not m:
        return None
    spoken = speakable(m["script"])
    if m.get("spoken") == spoken:
        return "same"
    mp3 = path_for(kind, ident)
    n = speak(spoken, mp3.with_suffix(".revoice.mp3"))
    os.replace(mp3.with_suffix(".revoice.mp3"), mp3)
    m.update(spoken=spoken, seconds=mp3_seconds(n), revoiced=datetime.now(timezone.utc).isoformat())
    tmp = mp3.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(m, indent=1))
    os.replace(tmp, mp3.with_suffix(".json"))
    return m
