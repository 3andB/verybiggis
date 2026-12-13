"""Cross-topic statistics and the relationship block of answers."""
import random

import relationships as R
from research import _validate
from tests.test_research import pkg, raw


def test_spearman_matches_known_values():
    xs = list(range(100))
    assert R.spearman(xs, [2 * x + 1 for x in xs]) == (1.0, 100)
    assert R.spearman(xs, [-x for x in xs]) == (-1.0, 100)
    # ties get average ranks; Pearson on ranks of a tied/permuted case computed by hand
    rho, n = R.spearman([1, 2, 2, 3] * 5, [1, 3, 2, 4] * 5)
    assert n == 20 and 0.8 < rho < 0.95
    assert R.spearman([1, 2], [1, 2]) == (None, 2)  # too few counties


def test_section_has_regions_and_quadrants_that_add_up():
    random.seed(4)
    rows = []
    for i in range(400):
        st = random.choice(["28", "06", "36", "17"])  # South, West, Northeast, Midwest
        x = random.random()
        rows.append((f"{st}{i:03d}", {"shortage": x, "econDistress": x + random.random() * .2, "income": None}))
    text, n = R.build_section(rows)
    lines = text.splitlines()
    assert lines[0].startswith("pair,scope,spearman_rho")
    nat = next(l for l in lines if l.startswith("gap~distress,national"))
    cells = nat.split(",")
    assert float(cells[2]) > 0.9 and sum(map(int, cells[4:8])) == 400
    assert any(l.startswith("gap~distress,South") for l in lines)
    assert not any("medinc" in l for l in lines)  # an all-blank indicator is left out
    assert n == len(lines) - 1


def test_relationship_block_validated():
    rel = {"applies": True, "x_metric": "econDistress", "y_metric": "shortage", "rho": 1.7, "summary": "s",
           "both_need": ["28053", "nope"], "x_only": ["28001"], "y_only": [], "peers": ["p"]}
    out = _validate(raw(relationship=rel), pkg(), "how do jobs and health relate", {}, "m", 1)
    r = out["relationship"]
    assert r["x"] == "econDistress" and r["rho"] == 1.0 and r["both"] == ["28053"]
    assert "28053" in out["flagged"]
    assert any("not show cause" in l for l in out["transparency"]["limitations"])


def test_relationship_absent_when_not_applicable():
    for rel in (None, {"applies": False, "x_metric": "income", "y_metric": "shortage", "rho": 0, "summary": "",
                       "both_need": [], "x_only": [], "y_only": [], "peers": []},
                {"applies": True, "x_metric": "shortage", "y_metric": "shortage", "rho": .5, "summary": "",
                 "both_need": [], "x_only": [], "y_only": [], "peers": []}):
        out = _validate(raw(relationship=rel), pkg(), "q", {}, "m", 1)
        assert out["relationship"] is None


def test_standouts_cleaned_and_capped():
    st = lambda f, m="drive": {"title": "t", "fact": "f", "why": "w", "fips": f, "metric": m}  # noqa: E731
    out = _validate(raw(standouts=[st(["28053"]), st(["bogus"]), st(["28001"], "made-up")] + [st(["28053"])] * 5),
                    pkg(), "q", {}, "m", 1)
    s = out["standouts"]
    assert len(s) == 5 and all(x["fips"] for x in s)
    assert s[1]["fips"] == ["28001"] and s[1]["metric"] == out["metric"]  # unknown metric falls back


def test_result_topics_primary_first_and_deduped():
    from research import result_topics
    assert result_topics("shortage") == ["healthcare"]
    assert result_topics("econDistress", {"x": "econDistress", "y": "shortage"},
                         [{"metric": "housingBurden"}, {"metric": "drive"}]) == ["economy", "healthcare", "housing"]
    out = _validate(raw(metric="income"), pkg(), "q", {}, "m", 1)
    assert out["topics"] == ["economy"]


def test_history_and_facts_have_no_private_fields():
    from app import app
    with app.test_client() as c:
        h = c.get("/api/public/results?limit=2").get_json()
        assert "items" in h and len(h["items"]) <= 2
        for it in h["items"]:
            assert "ip_hash" not in it and "topics" in it
        if h["next_before"]:
            more = c.get(f"/api/public/results?limit=2&before={h['next_before']}").get_json()["items"]
            assert all(m["id"] < h["next_before"] for m in more)
        f = c.get("/api/public/facts").get_json()
        assert set(f) == {"standouts", "data"}
        for st in f["standouts"]:
            assert set(st) == {"title", "fact", "why", "fips", "metric", "topic", "analysis"}
            assert set(st["analysis"]) == {"id", "title", "question", "prompt_tokens", "reasoning_tokens", "latency_s", "topics", "scope"}


def test_status_package_lists_sources_without_private_fields():
    from app import app
    with app.test_client() as c:
        d = c.get("/api/public/status").get_json()
        pkg = d.get("package")
        if pkg:
            assert pkg["columns"] > 20 and len(pkg["datasets"]) >= 8
            assert all(set(x) == {"name", "owner", "vintage"} for x in pkg["datasets"])
        assert all("ip" not in k for row in d["line"] + d["now"] for k in row)


def test_energy_metrics_route_to_energy_topic():
    from research import result_topics, _metric_for
    assert result_topics("energyTransition", {"x": "energyTransition", "y": "econDistress"}) == ["energy", "economy"]
    assert _metric_for("Where is solar power growing fastest?") == "energyTransition"


def test_energy_plants_route_serves_public_points(client=None):
    from app import app
    from topics_data import ENERGY_PLANTS_FILE
    if not ENERGY_PLANTS_FILE.exists():
        return
    with app.test_client() as c:
        r = c.get("/api/geo/energy-plants")
        assert r.status_code == 200
        p = r.get_json()["plants"][0]
        assert set(p) == {"id", "n", "f", "t", "mw", "s", "p", "ev"}
        assert r.headers.get("ETag")
        assert c.get("/api/geo/energy-plants", headers={"If-None-Match": r.headers["ETag"]}).status_code == 304


def test_environment_metrics_route_to_environment_topic():
    from research import result_topics, _metric_for
    assert result_topics("envBurden", {"x": "envBurden", "y": "shortage"}) == ["environment", "healthcare"]
    assert _metric_for("Where is pollution worst near Superfund sites?") == "envBurden"


def test_env_sites_route_serves_public_points():
    from app import app
    from topics_data import ENV_SITES_FILE
    if not ENV_SITES_FILE.exists():
        return
    with app.test_client() as c:
        r = c.get("/api/geo/env-sites")
        assert r.status_code == 200
        assert set(r.get_json()["sites"][0]) == {"k", "n", "f", "v", "p", "ev"}
        assert c.get("/api/geo/env-sites", headers={"If-None-Match": r.headers["ETag"]}).status_code == 304
