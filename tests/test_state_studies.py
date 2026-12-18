"""State studies: PII never stored, missing stays missing, packages disclose narrowing, validator checks evidence."""
import json

import state_context as sc
import state_dedicated as sd
import state_runner as sr


def test_pii_keys_removed_anywhere():
    rec = {"program": "7A", "borrower_zip": "83854",
           "source_record": {"BorrName": "Jane Doe", "BorrStreet": "1 Main St", "NaicsCode": "722513"},
           "source_attributes": {"PHONE_NO": "555", "FAC_TYPE": "AIRPORT"},
           "nested": [{"SITE_CONTACT_EMAIL": "x@epa.gov", "keep": 1}]}
    out = json.dumps(sd._strip(rec))
    for k in ("BorrName", "BorrStreet", "PHONE_NO", "SITE_CONTACT_EMAIL", "Jane Doe"):
        assert k not in out
    assert "NaicsCode" in out and "FAC_TYPE" in out and '"keep": 1' in out


def test_missing_values_are_blank_not_zero():
    txt, n = sc.table([{"geoid": "16001", "rate": None, "x": 0}, {"geoid": "16003", "rate": 4.5, "x": 1}], "t")
    lines = txt.splitlines()
    assert "16001,,0" in lines and "16003,4.5,1" in lines


def test_constant_and_empty_columns_lifted_to_header():
    txt, _ = sc.table([{"geoid": "1", "release": "2025", "e": None}, {"geoid": "2", "release": "2025", "e": None}], "t")
    assert "Same for every row: release=2025" in txt and "no published values here: e" in txt


def test_flat_keeps_metrics_and_drops_source_blobs():
    r = sc.flat({"geoid": "16001", "metrics": {"CHD": 7.3}, "source_record": {"big": 1}, "flags": {"suppressed": True}})
    assert r == {"geoid": "16001", "CHD": 7.3, "flag.suppressed": True}


def test_recent_only_keeps_latest_five_periods():
    rows = [{"period": str(y), "v": y} for y in range(2010, 2021)]
    assert [r["period"] for r in sc._recent(rows)] == ["2016", "2017", "2018", "2019", "2020"]


def test_validator_checks_geoids_and_values(monkeypatch):
    monkeypatch.setattr(sd, "counties", lambda f: ["16001", "16003"])
    index = {"cdc-places": {"16001000101": ["12.1", "35.2"]}, "hrsa-hpsa": {"16003": ["18"]}}
    raw = {"discoveries": [
        {"kind": "correlation", "title": "a", "text": "t", "geoids": ["16001", "99999"], "datasets": ["cdc-places"],
         "evidence": [{"dataset": "cdc-places", "geoid": "16001000101", "field": "ACCESS2", "value": "12.1", "period": ""},
                      {"dataset": "cdc-places", "geoid": "16001000101", "field": "X", "value": "99.9", "period": ""},
                      {"dataset": "made-up", "geoid": "16001", "field": "y", "value": "1", "period": ""}]},
        {"kind": "documented", "title": "b", "text": "t", "geoids": ["16003"], "datasets": ["hrsa-hpsa"],
         "evidence": [{"dataset": "hrsa-hpsa", "geoid": "16003", "field": "score", "value": "7", "period": ""}]}],
        "flagged": ["16001", "48001"], "cross_dataset_links": [], "standouts": [], "datasets_used": ["cdc-places", "fake"]}
    out = sr.validate(raw, "16", "healthcare", index, ["cdc-places", "hrsa-hpsa"])
    assert len(out["discoveries"]) == 1                      # b had no verifiable evidence
    d = out["discoveries"][0]
    assert d["geoids"] == ["16001"]
    assert [e["verified"] for e in d["evidence"]] == [True, False]   # wrong value kept as unverified; fake dataset dropped
    assert out["flagged"] == ["16001"] and out["datasets_used"] == ["cdc-places"]
    v = out["validation"]
    assert v["geoids_dropped"] == 1 and v["evidence_dropped"] == 1 and v["discoveries_dropped"] == 1
