"""OpenAI Chat Completions client (structured output) for the fast chat/router turn."""
import json
import os

import requests

BASE_URL = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")


class OpenAIError(RuntimeError):
    pass


def chat_json(messages, schema, *, name="verybiggis_chat", max_tokens=6000, timeout=90):
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        raise OpenAIError("OPENAI_API_KEY is not set")
    body = {
        "model": os.environ.get("OPENAI_MODEL", "gpt-6.1-terra"),
        "reasoning_effort": os.environ.get("OPENAI_REASONING_EFFORT", "high"),
        "max_completion_tokens": max_tokens,
        "messages": messages,
        "response_format": {"type": "json_schema", "json_schema": {"name": name, "strict": True, "schema": schema}},
    }
    try:
        r = requests.post(f"{BASE_URL}/chat/completions", json=body, timeout=(15, timeout),
                          headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    except requests.RequestException as exc:
        raise OpenAIError(f"Could not reach OpenAI: {exc}") from exc
    if r.status_code != 200:
        raise OpenAIError(f"OpenAI HTTP {r.status_code}: {r.text[:300]}")
    j = r.json()
    content = (j["choices"][0]["message"].get("content") or "").strip()
    if not content:
        raise OpenAIError("OpenAI returned an empty reply")
    return json.loads(content), j.get("usage") or {}, j.get("model")
