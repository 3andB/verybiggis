"""SubQ Savant (OpenAI-compatible Chat Completions) client with streaming progress."""
import json
import logging
import os
import time

import requests

log = logging.getLogger(__name__)

BASE_URL = os.environ.get("SUBQ_BASE_URL", "https://api.subq.ai/v1")


EVENTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "subq-events.ndjson")


def _event(status, r=None, **extra):
    """Append one SubQ response event (status, Retry-After, x-ratelimit-* headers) for the throughput report."""
    try:
        h = {k.lower(): v for k, v in (r.headers.items() if r is not None else [])
             if k.lower().startswith(("x-ratelimit", "retry-after", "ratelimit"))}
        line = json.dumps({"t": time.time(), "status": status, "headers": h, **extra})
        with open(EVENTS, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


class SubQError(RuntimeError):
    pass


class EmptyAnswer(SubQError):
    """The stream ended with no answer text (dropped stream, or output budget spent on reasoning)."""


def chat_json(messages, schema, *, on_progress=None, max_tokens=None, timeout=1500):
    """Run one structured-output completion.

    on_progress(kind, value) is called with ("waiting", seconds) while SubQ is at capacity,
    ("connected", None) once the stream opens, ("reasoning", chunks), ("first_token", None),
    ("tokens", approx_answer_tokens) and ("content", answer_so_far) while streaming. Savant streams one
    {"reasoning": null} chunk per reasoning step; the reasoning text itself arrives
    encrypted at the end, so chunk counts are the only live progress signal.
    Returns (parsed_json, usage_dict, model_id).
    """
    key = os.environ.get("SUBQ_API_KEY")
    if not key:
        raise SubQError("SUBQ_API_KEY is not set")
    body = {
        "model": os.environ.get("SUBQ_MODEL", "subq-savant-1.4"),
        "messages": messages,
        # Reasoning shares this cap with the answer: at ~2.8M input tokens Savant used
        # all of a 24k cap reasoning. Leave generous room (the window is 4M in + out).
        "max_tokens": max_tokens or int(os.environ.get("SUBQ_MAX_TOKENS", "100000")),
        "reasoning_effort": os.environ.get("SUBQ_REASONING_EFFORT", "high"),
        "response_format": {"type": "json_schema",
                            "json_schema": {"name": "verybiggis_research", "strict": True, "schema": schema}},
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    # SubQ limits concurrent *input tokens* per account: a ~2.8M-token request gets 429 while another
    # is in flight. Our queue normally prevents that; back off and retry for capacity used elsewhere.
    deadline, delay = time.monotonic() + float(os.environ.get("SUBQ_RETRY_MAX", "600")), 15
    while True:
        try:
            r = requests.post(f"{BASE_URL}/chat/completions", json=body, headers=headers,
                              stream=True, timeout=(30, timeout))
        except requests.RequestException as exc:
            raise SubQError(f"Could not reach SubQ: {exc}") from exc
        _event(r.status_code, r, model=body["model"])
        if r.status_code not in (429, 503) or time.monotonic() + delay > deadline:
            break
        if r.status_code == 429 and "cannot succeed" in r.text[:1000]:
            break                # SubQ says this request alone exceeds the limit: retrying would only repeat it
        try:
            wait = float(r.headers.get("Retry-After") or delay)
        except ValueError:
            wait = delay
        if r.status_code == 429:
            try:
                import subq_limits
                subq_limits.learn(r.text[:1000])
            except Exception:
                log.exception("could not read SubQ's 429 limit")
        r.close()
        log.warning("SubQ HTTP %s (capacity); retrying in %ss", r.status_code, wait)
        on_progress and on_progress("waiting", round(wait))
        time.sleep(wait)
        delay = min(delay * 2, 120)
    on_progress and on_progress("waiting", 0)

    if r.status_code != 200:
        detail = r.text[:500]
        r.close()
        if r.status_code == 400 and "stream" in detail.lower():
            log.warning("SubQ refused streaming structured output, retrying without stream")
            body.pop("stream"), body.pop("stream_options")
            return _non_stream(body, headers, timeout)
        raise SubQError(f"SubQ HTTP {r.status_code}: {detail}")

    on_progress and on_progress("connected", None)
    content, usage, model, seen, streamed, reasoning_chunks = [], {}, body["model"], False, 0, 0
    finish, done = None, False
    with r:
        for raw in r.iter_lines(decode_unicode=True):
            if not raw or not raw.startswith("data:"):
                continue
            data = raw[5:].strip()
            if data == "[DONE]":
                done = True
                break
            try:
                chunk = json.loads(data)
            except ValueError:
                continue
            if chunk.get("error"):
                raise SubQError(f"SubQ stream error: {chunk['error']}")
            model = chunk.get("model") or model
            if chunk.get("usage"):
                usage = chunk["usage"]
            piece = ""
            for choice in chunk.get("choices") or []:
                delta = choice.get("delta") or {}
                finish = choice.get("finish_reason") or finish
                piece = delta.get("content") or ""
                if "reasoning" in delta or "reasoning_content" in delta:
                    reasoning_chunks += 1
                    if on_progress and reasoning_chunks % 25 == 0:
                        on_progress("reasoning", reasoning_chunks)
                if piece and not seen:
                    seen = True
                    on_progress and on_progress("first_token", None)
                if piece:
                    content.append(piece)
                    streamed += len(piece)
            if on_progress and piece:
                on_progress("tokens", streamed // 4)
                if len(content) % 15 == 0:
                    on_progress("content", "".join(content))
    text = "".join(content).strip()
    if not text:
        raise EmptyAnswer(
            "SubQ returned an empty answer "
            f"(finish_reason={finish}, stream_completed={done}, reasoning_steps={reasoning_chunks}, "
            f"completion_tokens={usage.get('completion_tokens')}).")
    return _parse(text), usage, model


def _non_stream(body, headers, timeout):
    r = requests.post(f"{BASE_URL}/chat/completions", json=body, headers=headers, timeout=(30, timeout))
    if r.status_code != 200:
        raise SubQError(f"SubQ HTTP {r.status_code}: {r.text[:500]}")
    j = r.json()
    return _parse(j["choices"][0]["message"]["content"]), j.get("usage") or {}, j.get("model")


def _parse(text):
    try:
        return json.loads(text)
    except ValueError:
        start, end = text.find("{"), text.rfind("}")
        if start >= 0 and end > start:
            return json.loads(text[start:end + 1])
        raise SubQError("SubQ answer was not valid JSON")
