"""Full production ingestion: every approved dataset for every state, DC and territory.

Three queues run concurrently (`flask ingest`):
  1. export    POST /v1/export (resumable NDJSON), a pool of workers over (state, dataset) items
  2. context   POST /v1/export/context state packages (JSONL, max_tokens 3.5M), one active job at a time
  3. dedicated native REST endpoints (state_dedicated.DEDICATED), a pool of workers; national-once
               datasets (e.g. Grants.gov) are pulled a single time per release
Every item is idempotent and resumable (state_evidence / context_exports rows). One failure never stops
the other items: it is recorded on its row and the queue moves on. `flask ingest-status` reports progress.
"""
import json
import logging
import os
import queue
import threading
import time
from pathlib import Path

from flask import current_app

from extensions import db
from health_context import STATES as STATE_USPS
from models import ContextExport, StateEvidence

log = logging.getLogger(__name__)

TERRITORIES = {"60": "AS", "66": "GU", "69": "MP", "72": "PR", "78": "VI"}
ALL_AREAS = {**STATE_USPS, **TERRITORIES}
STATUS_FILE = Path(__file__).resolve().parent / "data" / "states" / "ingest-status.json"

# Our 39 approved datasets (catalog ids). Context packages carry the ones the catalog marks context-eligible.
APPROVED = """hrsa-ahrf hrsa-hpsa hrsa-muap cms-care-facilities samhsa-treatment-facilities hrsa-health-centers cdc-places
acs-insurance hud-safmr hud-lihtc fhfa-hpi permits acs-detailed bea laus sba-foia irs-migration census-bfs cbp
usfs-wildfire fema noaa-storm-events epa-superfund epa-brownfields nces-schools census-saipe bls-oews lodes afdc-ev
bts-ntad eia-utilities fhwa-aadt usda-sram usda-ag-census cdc-svi nmtc-eligibility opportunity-zones treasury-cdfi
grants-gov-opportunities""".split()


def context_datasets():
    """Approved datasets that the live catalog marks eligible for /v1/export/context."""
    from geoamcan_client import GeoAmCan
    cat = GeoAmCan().get("https://api.geoamcan.com/catalog.json")
    ok = {d["identifier"] for d in cat["datasets"] if (d.get("context_export") or {}).get("reader")
          and d.get("available")}
    return [d for d in APPROVED if d in ok]


def _worker(app, q, fn, name, stats):
    with app.app_context():
        while True:
            try:
                item = q.get_nowait()
            except queue.Empty:
                return
            try:
                fn(*item)
                stats[name]["done"] += 1
            except Exception as exc:  # noqa: BLE001 — record and continue with the next item
                stats[name]["errors"] += 1
                log.exception("%s item %s failed", name, item)
                current_app.logger.error("%s %s: %s", name, item, exc)
                db.session.rollback()
            finally:
                q.task_done()


def run(*, areas=None, queues=("export", "context", "dedicated"), export_workers=12, dedicated_workers=8, echo=print):
    from state_evidence import EXPORT, ACS_TABLES, DEDICATED, evidence_keys, fetch_export, fetch_dedicated
    app = current_app._get_current_object()
    evidence_keys()   # loads DEDICATED
    first = ["16", "48", "12"]              # Idaho, Texas, Florida lead (the first State Intelligence Studies)
    areas = areas or (first + [a for a in ALL_AREAS if a not in first])
    # Big states last so the many small ones complete early; each item resumes from its checkpoint.
    export_q, ded_q = queue.Queue(), queue.Queue()
    export_keys = list(EXPORT)   # ACS detailed tables: national dedicated pull (state_dedicated.acs)
    for fips in areas:            # state by state, so whole states complete progressively
        for key in export_keys:
            export_q.put((fips, key))
    national_done = set()
    if "export" not in queues:
        export_q = queue.Queue()
    for key, fn in (DEDICATED.items() if "dedicated" in queues else ()):
        if getattr(fn, "national", False):
            ded_q.put(("00", key))
            national_done.add(key)
    for fips in areas:            # state by state (Idaho, Texas, Florida first), datasets in dependency order
        for key, fn in (DEDICATED.items() if "dedicated" in queues else ()):
            if not getattr(fn, "national", False):
                ded_q.put((fips, key))
    stats = {"export": {"total": export_q.qsize(), "done": 0, "errors": 0},
             "dedicated": {"total": ded_q.qsize(), "done": 0, "errors": 0},
             "context": {"total": len(areas) if "context" in queues else 0, "done": 0, "errors": 0}}
    echo(f"export items {stats['export']['total']}, dedicated items {stats['dedicated']['total']}, "
         f"context packages {len(areas)}")
    quiet = lambda *_a, **_k: None  # noqa: E731
    threads = [threading.Thread(target=_worker, args=(app, export_q, lambda f, k: fetch_export(f, k, echo=quiet), "export", stats), daemon=True)
               for _ in range(export_workers)]
    threads += [threading.Thread(target=_worker, args=(app, ded_q, lambda f, k: fetch_dedicated(f, k, echo=quiet), "dedicated", stats), daemon=True)
                for _ in range(dedicated_workers)]
    if "context" in queues:
        threads.append(threading.Thread(target=_context_queue, args=(app, areas, stats), daemon=True))
    for t in threads:
        t.start()
    while any(t.is_alive() for t in threads):
        time.sleep(30)
        with app.app_context():
            write_status(stats)
        echo(" · ".join(f"{k} {v['done']}/{v['total']} ({v['errors']} err)" for k, v in stats.items()))
    with app.app_context():
        write_status(stats)
    return stats


def _context_queue(app, areas, stats):
    """One state context package at a time (GeoAmCan admits one active context job per tenant)."""
    from geoamcan_export import run_export
    with app.app_context():
        try:
            datasets = context_datasets()
        except Exception:  # noqa: BLE001
            log.exception("catalog read failed; context queue stopped")
            return
        for fips in areas:
            sel = {"country": "US", "area": {"type": "state", "geoid": fips}, "datasets": datasets,
                   "topic": "State intelligence: healthcare, housing, economy, resilience, workforce, transportation, food, investment",
                   "max_tokens": 3_500_000, "format": "jsonl", "compression": "zip"}
            for attempt in range(6):
                try:
                    run_export(sel, area_key=f"state:{fips}", wait_s=3600)
                    stats["context"]["done"] += 1
                    break
                except Exception as exc:  # noqa: BLE001 — record and continue
                    db.session.rollback()
                    busy = "capacity_busy" in str(exc) or "HTTP 503" in str(exc) or "HTTP 429" in str(exc)
                    if busy and attempt < 5:
                        log.warning("context package %s: GeoAmCan busy, retrying in %ss", fips, 60 * (attempt + 1))
                        time.sleep(60 * (attempt + 1))
                        continue
                    stats["context"]["errors"] += 1
                    log.exception("context package %s failed", fips)
                    break


def status_rows():
    rows = (StateEvidence.query.with_entities(StateEvidence.state, StateEvidence.dataset, StateEvidence.status,
                                              StateEvidence.records, StateEvidence.error).all())
    ctx = {r.area_key.split(":")[1]: r for r in ContextExport.query.filter(ContextExport.area_key.like("state:%"))}
    return rows, ctx


def write_status(stats=None):
    rows, ctx = status_rows()
    by_state = {}
    for st, ds, status, n, err in rows:
        s = by_state.setdefault(st, {"datasets": {}, "records": 0})
        s["datasets"][ds] = {"status": status, "records": n, "error": (err or "")[:200] or None}
        s["records"] += n or 0
    for st, r in ctx.items():
        by_state.setdefault(st, {"datasets": {}, "records": 0})["context"] = {
            "state": r.state, "records": r.records, "tokens": r.context_tokens}
    STATUS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATUS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps({"updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "queues": stats,
                               "states": by_state}, indent=1))
    os.replace(tmp, STATUS_FILE)
