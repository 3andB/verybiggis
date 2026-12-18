"""GeoAmCan geographic context exports (/v1/export/context): create, poll, manifest,
download (sha256-verified), cancel. Server-side only: credentials, job URLs and
download headers never reach the browser, logs or model prompts.
"""
import hashlib
import json
import logging
import os
import shutil
import time
import zipfile

import requests
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import text

from extensions import db
from geoamcan_client import BASE_URL, GeoAmCan
from models import ContextExport, utcnow

log = logging.getLogger(__name__)

EXPORT_DIR = Path(os.environ.get("EXPORT_DIR", Path(__file__).resolve().parent / "data" / "exports"))
TERMINAL = {"complete", "partial", "failed", "cancelled", "expired"}
USABLE = {"complete", "partial"}
LOCK_ID = 724002  # one active export per tenant (GeoAmCan queue rule)


class ExportError(RuntimeError):
    def __init__(self, operation, status, detail):
        self.operation, self.status, self.detail = operation, status, detail
        super().__init__(f"{operation} -> HTTP {status}: {detail}")


def _sanitize(body):
    """Keep only non-secret, human-meaningful parts of an error body."""
    if not isinstance(body, dict):
        return str(body)[:300]
    err = body.get("error") or {}
    return {k: v for k, v in {
        "code": err.get("code"), "message": err.get("message") or body.get("detail"),
        "fields": [(f.get("field"), f.get("message")) for f in (err.get("details") or {}).get("fields", [])] or None,
        "request_id": body.get("request_id"), "retryable": err.get("retryable"),
    }.items() if v}


class ExportClient:
    def __init__(self, api=None):
        self.api = api or GeoAmCan()

    def _request(self, method, path, operation, *, attempts=6, **kw):
        url = path if path.startswith("http") else BASE_URL + path
        for attempt in range(1, attempts + 1):
            self.api._throttle()
            r = self.api.session.request(method, url, timeout=kw.pop("timeout", 60), **kw)
            if r.status_code in (429, 503) and attempt < attempts:
                try:
                    delay = (r.json().get("error") or {}).get("retry_after_seconds")
                except ValueError:
                    delay = None
                time.sleep(float(delay or min(30, 2 ** attempt)))
                continue
            if r.status_code >= 400:
                try:
                    body = r.json()
                except ValueError:
                    body = r.text
                raise ExportError(operation, r.status_code, _sanitize(body))
            return r
        raise ExportError(operation, 429, "retries exhausted")

    def create(self, selection, idempotency_key):
        return self._request("POST", "/v1/export/context", "create export", json=selection,
                             headers={"Idempotency-Key": idempotency_key}).json()

    def get(self, job_id):
        return self._request("GET", f"/v1/export/context/{job_id}", "get export").json()

    def cancel(self, job_id):
        return self._request("DELETE", f"/v1/export/context/{job_id}", "cancel export").json()

    def wait(self, job, timeout=600, on_poll=None):
        t0 = time.monotonic()
        while job["state"] not in TERMINAL:
            if time.monotonic() - t0 > timeout:
                raise ExportError("poll export", 504, f"still {job['state']} after {timeout}s")
            time.sleep(max(1, job.get("poll_after_seconds") or 2))
            job = self.get(job["job_id"])
            on_poll and on_poll(job)
        return job

    def manifest(self, job_id):
        """Read every manifest page; datasets are concatenated, files come with the pages."""
        offset, datasets, page = 0, [], {}
        while offset is not None:
            page = self._request("GET", f"/v1/export/context/{job_id}/manifest", "read manifest",
                                 params={"offset": offset, "limit": 100}).json()
            datasets += page.get("datasets") or []
            offset = page.get("next_offset")
        page["datasets"] = datasets
        return page

    def download(self, job_id, file, dest: Path):
        dest.mkdir(parents=True, exist_ok=True)
        path = dest / Path(file["file_id"]).name
        digest = hashlib.sha256()
        r = self._request("GET", f"/v1/export/context/{job_id}/files/{file['file_id']}", "download file",
                          stream=True, timeout=300)
        with r, open(path, "wb") as out:
            for chunk in r.iter_content(65536):
                out.write(chunk)
                digest.update(chunk)
        if digest.hexdigest() != file["sha256"]:
            path.unlink(missing_ok=True)
            raise ExportError("download file", 200, f"sha256 mismatch for {file['file_id']}")
        return path


def _safe_unzip(zpath: Path, dest: Path):
    root = dest.resolve()
    with zipfile.ZipFile(zpath) as zf:
        for m in zf.infolist():
            target = (dest / m.filename).resolve()
            if not target.is_relative_to(root):
                raise ExportError("extract file", 200, f"unsafe path {m.filename}")
        zf.extractall(dest)


def request_key(selection):
    return hashlib.sha256(json.dumps(selection, sort_keys=True).encode()).hexdigest()


def run_export(selection, *, area_key=None, reuse=True, on_progress=None, client=None, wait_s=600):
    """Create (or resume / reuse) an export, wait, read the manifest, download and verify
    every file. Returns the ContextExport row. Safe to call again after a crash or refresh:
    the stored job_id and Idempotency-Key resume the same job."""
    client = client or ExportClient()
    rkey = request_key(selection)
    now = utcnow()
    row = (ContextExport.query.filter(ContextExport.request_key == rkey, ContextExport.expires_at > now,
                                      ContextExport.state.notin_(["failed", "cancelled", "expired"]))
           .order_by(ContextExport.id.desc()).first())
    if row and reuse and row.state in USABLE and row.local_dir and Path(row.local_dir).exists():
        return row
    if row is None:
        row = ContextExport(request_key=rkey, area_key=area_key, request=selection,
                            idempotency_key=f"vbg-{rkey[:32]}-{now:%Y%m%d%H}", state="new",
                            expires_at=now + timedelta(hours=24))
        db.session.add(row)
        db.session.commit()

    # One active GeoAmCan job per tenant: serialise across workers and CLI.
    db.session.execute(text("SELECT pg_advisory_lock(:k)"), {"k": LOCK_ID})
    try:
        job = client.get(row.job_id) if row.job_id else client.create(selection, row.idempotency_key)
        row.job_id, row.state = job["job_id"], job["state"]
        if job.get("expires_at"):
            row.expires_at = datetime.fromisoformat(job["expires_at"].replace("Z", "+00:00"))
        db.session.commit()
        on_progress and on_progress("job", job)
        job = client.wait(job, timeout=wait_s, on_poll=lambda j: on_progress and on_progress("job", j))
    finally:
        db.session.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": LOCK_ID})
        db.session.commit()

    row.state = job["state"]
    if job["state"] not in USABLE:
        row.error = (job.get("detail") or job["state"])[:2000]
        db.session.commit()
        raise ExportError("export job", 200, f"{job['state']}: {job.get('detail')}")
    manifest = client.manifest(job["job_id"])
    dest = EXPORT_DIR / job["job_id"]
    if dest.exists():
        shutil.rmtree(dest)
    for f in manifest.get("files") or []:
        path = client.download(job["job_id"], f, dest)
        if path.suffix == ".zip":
            _safe_unzip(path, dest / path.stem)
    row.manifest = manifest
    row.records = manifest.get("records")
    row.context_tokens = manifest.get("context_tokens")
    row.local_dir = str(dest)
    row.finished_at = utcnow()
    db.session.commit()
    on_progress and on_progress("done", row)
    return row


def purge_expired():
    """Delete local files of expired exports (GeoAmCan expires jobs after 24h)."""
    n = 0
    for row in ContextExport.query.filter(ContextExport.expires_at <= utcnow(), ContextExport.local_dir.isnot(None)):
        shutil.rmtree(row.local_dir, ignore_errors=True)
        row.local_dir, row.state = None, "expired"
        n += 1
    db.session.commit()
    return n


def iso(dt):
    return dt.astimezone(timezone.utc).isoformat() if dt else None


# ---------------------------------------------------------------------------------------------
# POST /v1/export: complete, resumable NDJSON exports (Organization agreement).
# Events: metadata, record, checkpoint, heartbeat, complete, error. Records are appended to a local
# NDJSON file; a checkpoint's cursor is saved only after every preceding record is flushed and fsynced,
# so a resume never skips or repeats a committed record. HTTP 200 alone is not completion: only a
# `complete` event whose records_committed matches what we wrote is.

class StreamInterrupted(RuntimeError):
    """The stream ended without a `complete` event (or sent an `error` event): resume from the cursor."""
    retry_after = None


def stream_export(body, out_path: Path, *, cursor=None, committed=0, on_checkpoint=None, on_meta=None,
                  api=None, timeout=300):
    """Stream one POST /v1/export into out_path (appending from `committed` records when resuming).

    on_checkpoint(cursor, records_committed) is called after the file is durable up to that point.
    Returns (records_committed, metadata_event, complete_event). Raises StreamInterrupted to resume,
    ExportError for a refused request."""
    api = api or GeoAmCan()
    payload = dict(body, cursor=cursor) if cursor else dict(body)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if cursor is None:
        committed = 0
        out_path.write_text("")
    else:
        _truncate_to_records(out_path, committed)   # drop records written after the last committed checkpoint
    api._throttle()
    try:
        r = api.session.post(BASE_URL + "/v1/export", json=payload, stream=True, timeout=(30, timeout),
                             headers={"Accept": "application/x-ndjson"})
    except requests.RequestException as exc:
        raise StreamInterrupted(f"connect: {exc}") from exc
    if r.status_code in (429, 500, 502, 503, 504):
        try:
            wait = float(r.headers.get("Retry-After") or (r.json().get("error") or {}).get("retry_after_seconds") or 30)
        except ValueError:
            wait = 30
        r.close()
        exc = StreamInterrupted(f"HTTP {r.status_code} (capacity)")
        exc.retry_after = wait
        raise exc
    if r.status_code != 200:
        try:
            detail = _sanitize(r.json())
        except ValueError:
            detail = r.text[:300]
        r.close()
        raise ExportError("stream export", r.status_code, detail)
    r.encoding = "utf-8"
    meta, complete, pending = None, None, 0
    with r, open(out_path, "a", encoding="utf-8") as out:
        try:
            for line in r.iter_lines(decode_unicode=True):
                if not line:
                    continue
                ev = json.loads(line)
                kind = ev.get("type")
                if kind == "record":
                    out.write(json.dumps(ev["record"], separators=(",", ":"), ensure_ascii=False) + "\n")
                    pending += 1
                elif kind == "checkpoint":
                    if committed + pending != ev["records_committed"]:
                        raise StreamInterrupted(f"checkpoint mismatch: wrote {committed + pending}, server {ev['records_committed']}")
                    out.flush()
                    os.fsync(out.fileno())
                    committed, pending = ev["records_committed"], 0
                    on_checkpoint and on_checkpoint(ev["cursor"], committed)
                elif kind == "metadata":
                    meta = ev
                    on_meta and on_meta(ev)
                elif kind == "complete":
                    out.flush()
                    os.fsync(out.fileno())
                    if committed + pending != ev["records_committed"]:
                        raise StreamInterrupted(f"complete mismatch: wrote {committed + pending}, server {ev['records_committed']}")
                    committed, complete = ev["records_committed"], ev
                    break
                elif kind == "error":
                    raise StreamInterrupted(f"stream error event: {_sanitize(ev)}")
        except (requests.RequestException, ValueError) as exc:
            raise StreamInterrupted(f"stream dropped: {exc}") from exc
    if complete is None:
        raise StreamInterrupted("stream ended without a complete event")
    return committed, meta, complete


def _truncate_to_records(path: Path, n):
    """Keep the first n lines (records) of an NDJSON file."""
    if not path.exists():
        path.write_text("")
        return
    keep = 0
    with open(path, "rb+") as f:
        for i, line in enumerate(iter(f.readline, b"")):
            if i == n:
                break
            keep += len(line)
        f.truncate(keep)
