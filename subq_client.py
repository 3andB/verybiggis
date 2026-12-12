"""SubQ Savant (OpenAI-compatible Chat Completions) client with streaming progress."""
import json
import logging
import os

import requests

log = logging.getLogger(__name__)

BASE_URL = os.environ.get("SUBQ_BASE_URL", "https://api.subq.ai/v1")


class SubQError(RuntimeError):
    pass


def chat_json(messages, schema, *, on_progress=None, max_tokens=24000, timeout=900):
    """Run one structured-output completion.

    on_progress(kind, value) is called with ("first_token", None) and
    ("tokens", approx_streamed_tokens) while streaming.
    Returns (parsed_json, usage_dict, model_id).
    """
    key = os.environ.get("SUBQ_API_KEY")
    if not key:
        raise SubQError("SUBQ_API_KEY is not set")
    body = {
        "model": os.environ.get("SUBQ_MODEL", "subq-savant-1.4"),
        "messages": messages,
        "max_tokens": max_tokens,
        "reasoning_effort": os.environ.get("SUBQ_REASONING_EFFORT", "high"),
        "response_format": {"type": "json_schema",
                            "json_schema": {"name": "verybiggis_research", "strict": True, "schema": schema}},
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    try:
        r = requests.post(f"{BASE_URL}/chat/completions", json=body, headers=headers,
                          stream=True, timeout=(30, timeout))
    except requests.RequestException as exc:
        raise SubQError(f"Could not reach SubQ: {exc}") from exc

    if r.status_code != 200:
        detail = r.text[:500]
        r.close()
        if r.status_code == 400 and "stream" in detail.lower():
            log.warning("SubQ refused streaming structured output, retrying without stream")
            body.pop("stream"), body.pop("stream_options")
            return _non_stream(body, headers, timeout)
        raise SubQError(f"SubQ HTTP {r.status_code}: {detail}")

    content, usage, model, seen, streamed = [], {}, body["model"], False, 0
    with r:
        for raw in r.iter_lines(decode_unicode=True):
            if not raw or not raw.startswith("data:"):
                continue
            data = raw[5:].strip()
            if data == "[DONE]":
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
            for choice in chunk.get("choices") or []:
                delta = choice.get("delta") or {}
                piece = delta.get("content") or ""
                thinking = delta.get("reasoning_content") or delta.get("reasoning") or ""
                if (piece or thinking) and not seen:
                    seen = True
                    on_progress and on_progress("first_token", None)
                if piece:
                    content.append(piece)
                streamed += len(piece) + len(thinking)
            if on_progress and streamed:
                on_progress("tokens", streamed // 4)
    text = "".join(content).strip()
    if not text:
        raise SubQError("SubQ returned an empty answer (the output budget may have been used by reasoning).")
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
