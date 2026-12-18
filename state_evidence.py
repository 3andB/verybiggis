"""State evidence store: complete, state-scoped GeoAmCan records for the State Intelligence Studies.

Every dataset is pulled for one state into data/states/<fips>/<key>.ndjson (one source record per line,
native identifiers, release, geography vintage, period, units and missing-value markers preserved) and
tracked in `state_evidence`. Exportable datasets stream through POST /v1/export with checkpoint resume;
the others use their documented dedicated endpoints (DEDICATED). `flask build-state ID` is resumable and
reproducible: a complete dataset is not fetched again unless --refresh.
"""
import hashlib
import json
import logging
import os
import time
from datetime import timedelta
from pathlib import Path

from extensions import db
from geoamcan_client import GeoAmCan
from geoamcan_export import ExportError, StreamInterrupted, stream_export
from health_context import STATES, USPS_TO_FIPS
from models import StateEvidence, utcnow

log = logging.getLogger(__name__)

STATE_DIR = Path(os.environ.get("STATE_DATA_DIR", Path(__file__).resolve().parent / "data" / "states"))

_api = None


def shared_api():
    """One throttled client for every worker thread (GEOAMCAN_RPM shared across the process)."""
    global _api
    if _api is None:
        _api = GeoAmCan()
    return _api


# ACS detailed tables pulled with view=acs (native ACS geographies; estimates + margins of error).
ACS_TABLES = {
    "B25070": "Gross rent as a percentage of household income",
    "B25091": "Mortgage status by selected monthly owner costs as a percentage of household income",
    "B25003": "Tenure (owner / renter occupied)",
    "B25002": "Occupancy status (occupied / vacant)",
    "B25077": "Median value of owner-occupied housing units",
    "B25064": "Median gross rent",
    "B08201": "Household size by vehicles available",
    "B08303": "Travel time to work",
    "B15003": "Educational attainment, population 25+",
    "B23025": "Employment status, population 16+",
    "B19013": "Median household income",
    "B17001": "Poverty status in the past 12 months",
    "B28002": "Presence and types of internet subscriptions",
    "B01001": "Sex by age",
}

# Datasets that stream through POST /v1/export (verified 2026-12-18 against Idaho).
EXPORT = {
    "cdc-places": {"geo_type": "tract"},
    "acs-insurance": {},
    "permits": {},
    "bea": {},
    "laus": {},
    "cbp": {},
    "fema": {},
    "lodes": {},
    "usda-sram": {},
}

# Datasets that need their own documented endpoint (filled from the endpoint survey; see DEDICATED in
# state_dedicated.py). Key -> callable(state_fips, out_path) -> (records, meta).
DEDICATED = {}


def evidence_keys():
    keys = list(EXPORT)   # ACS detailed tables come nationally via /v1/acs/observations (state_dedicated.acs)
    try:
        from state_dedicated import DEDICATED as D
        DEDICATED.update(D)
    except ImportError:
        pass
    return keys + [k for k in DEDICATED if k not in keys]


def export_body(key, fips):
    if key.startswith("acs-detailed:"):
        return {"datasets": ["acs-detailed"], "view": "acs", "acs_table": key.split(":", 1)[1], "state": fips}
    return {"datasets": [key], "state": fips, **EXPORT[key]}


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _row(fips, key, body):
    row = StateEvidence.query.filter_by(state=fips, dataset=key).first()
    if row is None:
        row = StateEvidence(state=fips, dataset=key, request=body, status="new",
                            path=str(STATE_DIR / fips / f"{key.replace(':', '__')}.ndjson"))
        db.session.add(row)
        db.session.commit()
    return row


def fetch_export(fips, key, *, refresh=False, echo=print, attempts=40):
    body = export_body(key, fips)
    row = _row(fips, key, body)
    if row.status == "complete" and not refresh and Path(row.path).exists():
        return row
    if refresh or row.request != body:
        row.cursor, row.records, row.request = None, 0, body
    row.status, row.error, row.started_at = "streaming", None, utcnow()
    db.session.commit()
    t0 = time.monotonic()

    def checkpoint(cursor, n):
        row.cursor, row.records = cursor, n
        db.session.commit()
        if n % 5000 < 200:
            echo(f"  {key}: {n:,} records committed")

    def meta(ev):
        keep = {k: ev.get(k) for k in ("request_id", "snapshot", "metric_definitions", "coverage_limitations",
                                       "source_attribution", "availability")}
        row.meta = keep if not row.meta else {**row.meta, **{k: v for k, v in keep.items() if v}}
        db.session.commit()

    for attempt in range(1, attempts + 1):
        try:
            n, _, _ = stream_export(body, Path(row.path), cursor=row.cursor, committed=row.records,
                                    on_checkpoint=checkpoint, on_meta=meta, api=shared_api())
            row.records, row.status, row.cursor = n, "complete", None
            row.bytes = Path(row.path).stat().st_size
            row.sha256 = _sha256(row.path)
            row.finished_at = utcnow()
            db.session.commit()
            echo(f"  {key}: complete, {n:,} records in {time.monotonic() - t0:.0f}s")
            return row
        except StreamInterrupted as exc:
            # GeoAmCan answers 503 "capacity" with a 1 s hint while every export slot is busy: back off patiently.
            busy = "capacity" in str(exc) or "503" in str(exc)
            wait = max(exc.retry_after or 0, min(120, (15 if busy else 5) * attempt))
            echo(f"  {key}: interrupted at {row.records:,} ({exc}); resuming in {wait:.0f}s")
            time.sleep(wait)
        except ExportError as exc:
            row.status, row.error = "unavailable", str(exc)[:2000]
            db.session.commit()
            echo(f"  {key}: unavailable — {exc}")
            return row
    row.status, row.error = "failed", f"stream did not complete after {attempts} attempts"
    db.session.commit()
    return row


def fetch_dedicated(fips, key, *, refresh=False, echo=print):
    fn = DEDICATED[key]
    row = _row(fips, key, {"dedicated": key, "state": fips})
    if row.status == "complete" and not refresh and Path(row.path).exists():
        return row
    if row.status == "streaming" and row.started_at and row.started_at > utcnow() - timedelta(hours=3):
        echo(f"  {key}: another ingester is pulling it, skipped")
        return row
    row.status, row.error, row.started_at = "streaming", None, utcnow()
    db.session.commit()
    t0 = time.monotonic()
    try:
        Path(row.path).parent.mkdir(parents=True, exist_ok=True)
        n, meta = fn(fips, Path(row.path))
        row.records, row.meta, row.status = n, meta, "complete"
        row.bytes, row.sha256, row.finished_at = Path(row.path).stat().st_size, _sha256(row.path), utcnow()
        echo(f"  {key}: complete, {n:,} records in {time.monotonic() - t0:.0f}s")
    except Exception as exc:  # noqa: BLE001 — reported per dataset, never fatal for the state
        log.exception("dedicated pull %s %s", fips, key)
        row.status, row.error = "failed", str(exc)[:2000]
        echo(f"  {key}: failed — {str(exc)[:200]}")
    db.session.commit()
    return row


def build_state(state, *, only=None, refresh=False, echo=print):
    """Pull every evidence dataset for one state (USPS or FIPS). Resumable; returns the coverage rows."""
    fips = state if state.isdigit() else USPS_TO_FIPS[state.upper()]
    keys = evidence_keys()
    if only:
        keys = [k for k in keys if k in only or k.split(":")[0] in only]
    echo(f"{STATES[fips]} ({fips}): {len(keys)} evidence datasets")
    for key in keys:
        if key in DEDICATED:
            fetch_dedicated(fips, key, refresh=refresh, echo=echo)
        else:
            fetch_export(fips, key, refresh=refresh, echo=echo)
    return coverage(fips)


def coverage(fips):
    return [{"dataset": r.dataset, "status": r.status, "records": r.records, "bytes": r.bytes,
             "release": _release(r), "error": r.error, "sha256": r.sha256}
            for r in StateEvidence.query.filter_by(state=fips).order_by(StateEvidence.dataset)]


def _release(row):
    snap = (row.meta or {}).get("snapshot") or {}
    rel = [v.get("release") for v in snap.values() if isinstance(v, dict) and v.get("release")]
    return ", ".join(dict.fromkeys(rel)) or (row.meta or {}).get("release")


def read_records(row):
    """Iterate a dataset's stored records (dicts)."""
    with open(row.path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                yield json.loads(line)
