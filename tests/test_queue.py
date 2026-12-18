"""Public analysis jobs: FIFO claim with cooldown, refine-in-line, recovery, public status privacy."""
from datetime import timedelta

import pytest

import research
from extensions import db
from models import ResearchRequest, utcnow

TAG = "test-queue"


def _test_snapshot():
    """A snapshot row for queue tests (status 'failed', so the app never serves it as the latest data)."""
    from models import ContextSnapshot
    snap = ContextSnapshot.query.filter_by(status="failed", error=TAG).first()
    if snap is None:
        snap = ContextSnapshot(status="failed", error=TAG)
        db.session.add(snap)
        db.session.commit()
    return snap.id


@pytest.fixture
def jobs(monkeypatch):
    from app import app
    monkeypatch.setenv("RESEARCH_DISPATCHER", "0")
    # The tests are written for SubQ's published Start-tier limits: pin them, so the live .env and any limit
    # learned from SubQ's 429s (data/subq-learned.json) don't change what the tests expect.
    import subq_limits
    for k, v in {"SUBQ_RPM": "250", "SUBQ_ITPM": "5000000", "SUBQ_OTPM": "500000", "SUBQ_TPM": "5500000",
                 "SUBQ_MAX_CONCURRENT": "10", "SUBQ_MAX_CONCURRENT_INPUT": "5000000", "SUBQ_CONTEXT_WINDOW": "4000000",
                 "SUBQ_OUTPUT_COUNTS_CONCURRENT": "1"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(subq_limits, "LEARNED", "/nonexistent/subq-learned.json")
    with app.app_context():
        busy = ResearchRequest.query.filter(ResearchRequest.status.in_(["running", "queued"]),
                                            ResearchRequest.ip_hash != TAG).count()
        if busy:
            pytest.skip("live analyses in flight on this server")
        made = []

        def add(status, ip=TAG, **kw):
            r = ResearchRequest(ip_hash=ip, question=kw.pop("question", "q"), cache_key=kw.pop("cache_key", "k"),
                                status=status, heartbeat_at=kw.pop("heartbeat_at", utcnow()), **kw)
            db.session.add(r)
            db.session.commit()
            made.append(r.id)
            return r.id
        add.made = made
        yield add
        ResearchRequest.query.filter((ResearchRequest.id.in_(made)) | (ResearchRequest.ip_hash == TAG)) \
            .delete(synchronize_session=False)
        db.session.commit()


def test_big_requests_wait_for_token_capacity(jobs, monkeypatch):
    """Two ~3.9M-token national analyses cannot share SubQ's 5M concurrent / per-minute input budget."""
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(0))
    a, b = jobs("queued", job={"est_tokens": 3_900_000}), jobs("queued", job={"est_tokens": 3_900_000})
    assert research._claim() == a
    assert research._claim() is None                      # concurrent input tokens: 3.9M + 3.9M > 5M
    db.session.execute(db.text("UPDATE research_requests SET status='done', finished_at=now(), prompt_tokens=3900000 "
                               "WHERE id=:i"), {"i": a})
    db.session.commit()
    assert research._claim() is None                      # input tokens per minute: a started < 60 s ago
    db.session.execute(db.text("UPDATE research_requests SET started_at=now() - interval '61 seconds' WHERE id=:i"),
                       {"i": a})
    db.session.commit()
    assert research._claim() == b


def test_small_requests_run_concurrently_up_to_limits(jobs, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(0))
    monkeypatch.setenv("SUBQ_MAX_CONCURRENT", "3")
    ids = [jobs("queued", job={"est_tokens": 400_000}) for _ in range(4)]
    assert [research._claim() for _ in range(4)] == ids[:3] + [None]   # 3 concurrent requests max


def test_visitor_questions_before_state_studies(jobs, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(0))
    study = jobs("queued", job={"est_tokens": 1_000_000, "kind": "state_study"}, priority=0)
    visitor = jobs("queued", job={"est_tokens": 1_000_000}, priority=10)
    assert research._claim(only="state_study") is None     # the state runner waits while a visitor is in line
    assert research._claim() == visitor                    # web dispatchers take the visitor's question
    assert research._claim() is None                       # ...and never a state study
    assert research._claim(only="state_study") == study


def test_request_larger_than_window_is_never_admitted():
    import subq_limits
    ok, why = subq_limits.admit(3_950_000, utcnow(), timedelta(seconds=90), reserved_out=100_000)
    assert not ok and "context window" in why


def test_cooldown_after_previous_analysis(jobs, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(seconds=120))
    jobs("done", context_chars=1, finished_at=utcnow() - timedelta(seconds=30))
    jobs("queued")
    assert research._claim() is None
    assert research._cooldown_left(utcnow()) >= 80  # a real analysis that finished later only lengthens it


def test_dead_worker_job_is_requeued_once(jobs, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(0))
    j = jobs("running", attempts=1, heartbeat_at=utcnow() - timedelta(minutes=5))
    assert research._claim() == j                         # recovered, then claimed again
    db.session.execute(db.text("UPDATE research_requests SET heartbeat_at=now() - interval '5 minutes' WHERE id=:i"),
                       {"i": j})
    db.session.commit()
    research._claim()
    assert db.session.get(ResearchRequest, j).status == "error"


def test_refining_replaces_waiting_question_and_keeps_place(jobs, monkeypatch):
    monkeypatch.setattr(research, "_cached", lambda key: None)
    mode, first = research._enqueue(TAG, "Where are ERs far away?", _test_snapshot(), None, {})
    mode2, second = research._enqueue(TAG, "Where are ERs over 40 miles away in the West?", _test_snapshot(), None, {})
    jobs.made += [first]
    assert (mode, mode2) == ("queued", "replaced") and first == second
    assert db.session.get(ResearchRequest, first).question.endswith("in the West?")


def test_identical_question_shares_job(jobs, monkeypatch):
    monkeypatch.setattr(research, "_cached", lambda key: None)
    _, a = research._enqueue(TAG, "Same question", _test_snapshot(), None, {})
    mode, b = research._enqueue("someone-else", "Same question", _test_snapshot(), None, {})
    jobs.made += [a]
    assert mode == "shared" and a == b


def test_public_status_has_no_private_fields(jobs):
    from app import app
    jobs("queued", question="Public question")
    with app.test_client() as c:
        body = c.get("/api/public/status").get_data(as_text=True)
    assert "Public question" in body and TAG not in body and "ip_hash" not in body and "history" not in body


def test_partial_answer_parsing():
    p = research._partial('{"answerable":true,"title":"Far from care","summary":"…","findings":[{"region":"Alaska",'
                          '"title":"x"},{"region":"Great Basin"')
    assert p == {"title": "Far from care", "regions": ["Alaska", "Great Basin"]}


def test_metric_fallback():
    assert research._metric_for("Which counties are farthest from an ER?") == "drive"
    assert research._metric_for("Where does America need more healthcare?") == "shortage"


def test_subq_retries_429(monkeypatch):
    import subq_client

    class Resp:
        def __init__(self, code): self.status_code, self.headers, self.text = code, {"Retry-After": "0"}, "busy"
        def close(self): pass

    calls, events = [], []

    def post(*a, **kw):
        calls.append(1)
        if len(calls) < 3:
            return Resp(429)
        raise subq_client.requests.RequestException("stop here")
    monkeypatch.setenv("SUBQ_API_KEY", "x")
    monkeypatch.setattr(subq_client.requests, "post", post)
    monkeypatch.setattr(subq_client.time, "sleep", lambda s: None)
    with pytest.raises(subq_client.SubQError, match="Could not reach"):
        subq_client.chat_json([], {}, on_progress=lambda k, v: events.append((k, v)))
    assert len(calls) == 3 and ("waiting", 0) in events


def test_queue_studies_gives_each_study_its_own_slot(jobs, monkeypatch):
    monkeypatch.setattr(research, "_cached", lambda key: None)

    class Snap:
        id = _test_snapshot()
    monkeypatch.setattr(research, "latest_snapshot", lambda: Snap)
    out = research.queue_studies([{"topic": "housing", "question": "Study one?"},
                                  {"topic": "energy", "question": "Study two?"}], echo=lambda *_: None)
    jobs.made += [rid for _, rid in out]
    assert [m for m, _ in out] == ["queued", "queued"] and out[0][1] != out[1][1]
    assert db.session.get(ResearchRequest, out[0][1]).question == "Study one?"


def test_curated_studies_never_expire_but_visitor_questions_do(jobs):
    old = utcnow() - research.QUEUE_EXPIRE - timedelta(minutes=5)
    visitor = jobs("queued", created_at=old)
    curated = jobs("queued", ip="curator-test-" + TAG[:20], created_at=old)
    research._recover(utcnow())
    db.session.commit()
    assert db.session.get(ResearchRequest, visitor).status == "error"
    assert db.session.get(ResearchRequest, curated).status == "queued"


def test_scoped_study_stores_scope_and_gets_its_own_cache_key(jobs, monkeypatch):
    monkeypatch.setattr(research, "_cached", lambda key: None)

    class Snap:
        id = _test_snapshot()
    monkeypatch.setattr(research, "latest_snapshot", lambda: Snap)
    scope = {"label": "West Virginia", "states": ["wv"], "junk": 1}
    out = research.queue_studies([{"topic": "health", "question": "Same study?"},
                                  {"topic": "health", "question": "Same study?", "scope": scope}], echo=lambda *_: None)
    jobs.made += [rid for _, rid in out]
    plain, scoped = (db.session.get(ResearchRequest, rid) for _, rid in out)
    assert out[0][1] != out[1][1] and plain.cache_key != scoped.cache_key
    assert "scope" not in plain.job
    assert scoped.job["scope"] == {"label": "West Virginia", "sections": None, "states": ["WV"]}


def test_scoped_package_keeps_only_its_states_and_tables():
    from app import app
    from health_context import latest_snapshot
    from research_context import get_package, normalize_scope
    assert normalize_scope(None) is None and normalize_scope({"label": "x"}) is None
    with app.app_context():
        _check_scoped_packages(latest_snapshot(), get_package)


def _check_scoped_packages(snap, get_package):
    if not snap:
        return
    wv = get_package(snap, {"label": "West Virginia", "states": ["WV"]})
    assert wv["fips"] and all(f.startswith("54") for f in wv["fips"])
    assert wv["scope"] == "West Virginia" and "covers only" in wv["text"][:400]
    lean = get_package(snap, {"label": "Counties only", "sections": ["counties", "relationships"]})
    assert [s["key"] for s in lean["sections"]] == ["counties", "relationships"]
    assert wv["est_tokens"] < lean["est_tokens"] < get_package(snap)["est_tokens"]


def test_state_runner_backfills_smaller_study_that_fits(jobs, monkeypatch):
    monkeypatch.setattr(research, "SUBQ_COOLDOWN", timedelta(0))
    monkeypatch.setattr(research, "_state_calibration", lambda: 1.0)
    a = jobs("queued", job={"est_tokens": 3_000_000, "kind": "state_study"})
    assert research._claim(only="state_study") == a
    big = jobs("queued", job={"est_tokens": 3_000_000, "kind": "state_study"})     # 3M + 3M > 5M in flight
    small = jobs("queued", job={"est_tokens": 1_500_000, "kind": "state_study"})   # 3M + 1.5M fits
    assert research._claim(only="state_study") == small
    assert research._claim(only="state_study") is None                            # big still waits for room


def test_state_estimates_are_calibrated_to_measured_tokens(jobs, monkeypatch):
    monkeypatch.setattr(research, "_state_calibration", lambda: 0.8)
    r = ResearchRequest(job={"est_tokens": 1_000_000, "kind": "state_study"})
    assert research._job_est_tokens(r) == 800_000
    assert research._job_est_tokens(ResearchRequest(job={"est_tokens": 1_000_000})) == 1_000_000   # national unchanged
