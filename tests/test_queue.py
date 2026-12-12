"""Public SubQ line: FIFO, one at a time, cooldown after the previous analysis; SubQ 429 retry."""
from datetime import timedelta

import pytest

import research
from extensions import db
from models import ResearchRequest, utcnow


@pytest.fixture
def rows():
    from app import app
    with app.app_context():
        made = []

        def add(status, **kw):
            r = ResearchRequest(ip_hash="test-queue", question="q", cache_key="k", status=status,
                                heartbeat_at=kw.pop("heartbeat_at", utcnow()), **kw)
            db.session.add(r)
            db.session.commit()
            made.append(r.id)
            return r.id
        # isolate from real traffic: pretend nothing else exists by filtering on our ids via monkeypatched cooldown
        yield add
        ResearchRequest.query.filter(ResearchRequest.id.in_(made)).delete(synchronize_session=False)
        db.session.commit()


def _free_line():
    """Skip if real analyses are in flight on this server (the queue is global)."""
    busy = ResearchRequest.query.filter(ResearchRequest.status.in_(["running", "queued"]),
                                        ResearchRequest.ip_hash != "test-queue",
                                        ResearchRequest.heartbeat_at >= utcnow() - research.STALE_AFTER).count()
    if busy:
        pytest.skip("live analyses in flight")


def test_fifo_one_at_a_time(rows, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(0))
    _free_line()
    a, b = rows("queued"), rows("queued")
    assert research._queue_state(b)[0] is False          # b waits behind a
    assert research._queue_state(a)[0] is True            # a starts
    started, position, _, _ = research._queue_state(b)
    assert not started and position == 1                  # a is running
    db.session.execute(db.text("UPDATE research_requests SET status='done', finished_at=now() WHERE id=:i"), {"i": a})
    db.session.commit()
    assert research._queue_state(b)[0] is True


def test_cooldown_after_previous_analysis(rows, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(seconds=120))
    _free_line()
    rows("done", context_chars=1, finished_at=utcnow() - timedelta(seconds=30))
    me = rows("queued")
    started, _, _, cooldown = research._queue_state(me)
    assert not started and 80 <= cooldown <= 90


def test_abandoned_queue_rows_do_not_block(rows, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(0))
    _free_line()
    rows("queued", heartbeat_at=utcnow() - timedelta(minutes=5))   # closed tab
    assert research._queue_state(rows("queued"))[0] is True


def test_subq_retries_429(monkeypatch):
    import subq_client

    class Resp:
        def __init__(self, code): self.status_code, self.headers, self.text = code, {"Retry-After": "0"}, "busy"
        def close(self): pass

    calls, waits = [], []

    def post(*a, **kw):
        calls.append(1)
        if len(calls) < 3:
            return Resp(429)
        raise subq_client.requests.RequestException("stop here")
    monkeypatch.setenv("SUBQ_API_KEY", "x")
    monkeypatch.setattr(subq_client.requests, "post", post)
    monkeypatch.setattr(subq_client.time, "sleep", lambda s: None)
    with pytest.raises(subq_client.SubQError, match="Could not reach"):
        subq_client.chat_json([], {}, on_progress=lambda k, v: waits.append((k, v)))
    assert len(calls) == 3 and ("waiting", 0) in waits
