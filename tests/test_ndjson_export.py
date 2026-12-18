"""POST /v1/export NDJSON client: durable checkpoints, resume, completion required."""
import json

import pytest

from geoamcan_export import StreamInterrupted, stream_export


class FakeResp:
    def __init__(self, lines, status=200):
        self.lines, self.status_code, self.headers, self.encoding = lines, status, {}, None

    def iter_lines(self, decode_unicode=True):
        for ln in self.lines:
            if isinstance(ln, Exception):
                raise ln
            yield ln

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeApi:
    def __init__(self, responses):
        self.responses, self.bodies = list(responses), []
        api = self

        class S:
            def post(self, url, json=None, **kw):
                api.bodies.append(json)
                return api.responses.pop(0)
        self.session = S()

    def _throttle(self):
        pass


def rec(i):
    return json.dumps({"type": "record", "key": [i], "record": {"geoid": f"16{i:03d}", "metrics": {"x": None}}})


def cp(n, c):
    return json.dumps({"type": "checkpoint", "cursor": c, "records_committed": n, "complete": False})


META = json.dumps({"type": "metadata", "snapshot": {"d": {"release": "2025"}}})


def test_complete_stream_writes_every_record_and_keeps_nulls(tmp_path):
    out = tmp_path / "d.ndjson"
    api = FakeApi([FakeResp([META, rec(1), rec(2), cp(2, "c2"), rec(3),
                             json.dumps({"type": "complete", "complete": True, "records_committed": 3})])])
    seen = []
    n, meta, done = stream_export({"datasets": ["d"]}, out, api=api, on_checkpoint=lambda c, k: seen.append((c, k)))
    lines = out.read_text().splitlines()
    assert n == 3 and len(lines) == 3 and seen == [("c2", 2)]
    assert json.loads(lines[0])["metrics"]["x"] is None           # missing stays missing, never 0
    assert meta["snapshot"]["d"]["release"] == "2025"


def test_stream_without_complete_event_must_resume(tmp_path):
    api = FakeApi([FakeResp([META, rec(1), cp(1, "c1"), rec(2)])])  # 200 but no complete event
    with pytest.raises(StreamInterrupted):
        stream_export({"datasets": ["d"]}, tmp_path / "d.ndjson", api=api)


def test_resume_drops_uncommitted_records_and_sends_cursor(tmp_path):
    out = tmp_path / "d.ndjson"
    api = FakeApi([FakeResp([META, rec(1), rec(2), cp(2, "c2"), rec(3), json.dumps({"type": "error", "detail": "x"})]),
                   FakeResp([META, rec(3), rec(4), json.dumps({"type": "complete", "complete": True, "records_committed": 4})])])
    state = {}
    with pytest.raises(StreamInterrupted):
        stream_export({"datasets": ["d"]}, out, api=api, on_checkpoint=lambda c, k: state.update(c=c, k=k))
    assert len(out.read_text().splitlines()) == 3                # record 3 written but not committed
    n, _, _ = stream_export({"datasets": ["d"]}, out, api=api, cursor=state["c"], committed=state["k"])
    lines = [json.loads(x)["geoid"] for x in out.read_text().splitlines()]
    assert n == 4 and lines == ["16001", "16002", "16003", "16004"]   # no duplicate, no gap
    assert api.bodies[1]["cursor"] == "c2"


def test_capacity_response_carries_retry_after(tmp_path):
    r = FakeResp([], status=429)
    r.headers = {"Retry-After": "7"}
    r.json = lambda: {}
    with pytest.raises(StreamInterrupted) as e:
        stream_export({"datasets": ["d"]}, tmp_path / "d.ndjson", api=FakeApi([r]))
    assert e.value.retry_after == 7.0
