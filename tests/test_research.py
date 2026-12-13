"""Pure-function tests for the research pipeline (no network, no DB writes)."""
import research_context as rc
from research import SCHEMA, LAYER_METRICS, _clean_history, _validate


def pkg(**kw):
    base = {"snapshot_id": 9, "est_tokens": 1000, "chars": 2700, "notes": [], "built_at": "2026-12-12",
            "fips": {"28053": "Humphreys County, MS", "28001": "Adams County, MS"},
            "sections": [{"key": "counties", "label": "Counties", "rows": 2, "est_tokens": 600},
                         {"key": "tracts", "label": "Census tracts", "rows": 10, "est_tokens": 400}]}
    base.update(kw)
    return base


def raw(**kw):
    r = {"answerable": True, "title": "T", "summary": "S", "metric": "providers",
         "findings": [{"region": "Delta", "title": "Delta", "text": "x", "fips": ["28053", "99999", "28053", 28001]}],
         "flagged": ["28001", "bogus"], "stats": [{"label": "a", "value": "1", "note": ""}],
         "chart": {"title": "c", "unit": "u", "rows": [{"label": "Delta", "value": 3, "display": "3"},
                                                       {"label": "National median", "value": 5, "display": "5"}]},
         "needs": ["n"], "further": ["f"], "datasets_used": ["hrsa-ahrf", "nope"], "limitations": ["l"]}
    r.update(kw)
    return r


def test_validate_drops_unknown_fips_and_dedupes():
    out = _validate(raw(), pkg(), "q", {"prompt_tokens": 2_100_000, "completion_tokens": 900}, "subq-savant-1.4", 61.2)
    assert out["findings"][0]["fips"] == ["28053", "28001"]
    assert set(out["flagged"]) == {"28001", "28053"}
    assert out["context"]["prompt_tokens"] == 2_100_000 and out["context"]["measured"]
    assert "2,100,000 tokens" in out["transparency"]["tokens"]
    assert [r["tone"] for r in out["chart"]["rows"]] == ["warm", "base"]
    assert out["evidence"][0]["owner"] == "HRSA"
    assert out["simulated"] is False


def test_validate_unknown_metric_and_missing_usage():
    out = _validate(raw(metric="made-up"), pkg(), "q", {}, "m", 1)
    assert out["metric"] == "shortage"
    assert out["context"]["measured"] is False
    assert "estimated" in out["transparency"]["tokens"]


def test_schema_is_strict_compatible():
    def walk(s):
        if s.get("type") == "object":
            assert s["additionalProperties"] is False
            assert set(s["required"]) == set(s["properties"])
            for v in s["properties"].values():
                walk(v)
        if s.get("type") == "array":
            walk(s["items"])
    walk(SCHEMA)
    assert set(SCHEMA["properties"]["metric"]["enum"]) == set(LAYER_METRICS)


def test_history_is_trimmed():
    h = _clean_history([{"question": "q" * 900, "summary": "s", "flagged": ["1"] * 100}] * 6 + ["junk"])
    assert len(h) == 3  # last 4 entries, minus the non-dict one
    assert all(len(x["question"]) <= 500 and len(x["flagged"]) <= 60 for x in h)


def test_number_formatting():
    assert rc._fmt(None) == "" and rc._fmt(4.0) == "4" and rc._fmt(0.97871) == "0.98"
    assert rc._fmt(56.53) == "56.5" and rc._fmt("A, B") == "A  B"


def test_budget_trims_tracts_first(monkeypatch):
    class Snap:
        id, sources = 1, {"formulas": {}, "datasets": {}}
        import datetime
        built_at = datetime.datetime(2026, 12, 12)
    secs = [{"key": k, "label": k, "rows": 1, "text": "x" * n} for k, n in
            [("counties", 100), ("hospitals", 100), ("health_centers", 100), ("nursing_homes", 100), ("tracts", 5000)]]
    monkeypatch.setattr(rc, "build_sections", lambda sid, states=None: [dict(s) for s in secs])
    monkeypatch.setattr(rc, "TOKEN_BUDGET", 3000 + len(rc.LEGEND) // 2)  # legend is part of the header
    monkeypatch.setattr(rc, "chars_per_token", lambda: 2.0)

    class Q:
        def with_entities(self, *a):
            return self

        def filter_by(self, **kw):
            return []
    from app import app
    with app.app_context():
        monkeypatch.setattr(rc.CountyHealth, "query", Q())
        rc._cache.clear()
        p = rc.get_package(Snap())
        rc._cache.clear()
    keys = [s["key"] for s in p["sections"]]
    assert "tracts" not in keys and "counties" in keys
    assert len(p["notes"]) == 1 and p["notes"][0].startswith("tracts section omitted")
