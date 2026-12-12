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
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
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

    def _granted(self, job_id, file_id):
        ref = self._request("POST", f"/v1/export/context/{job_id}/download-reference", "download reference",
                            json={"file_id": file_id}).json()
        return _granted_get(ref)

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
        try:
            r = self._request("GET", f"/v1/export/context/{job_id}/files/{file['file_id']}", "download file",
                              stream=True, timeout=300)
        except ExportError as exc:
            if exc.status != 403:
                raise
            r = self._granted(job_id, file["file_id"])
        with r, open(path, "wb") as out:
            for chunk in r.iter_content(65536):
                out.write(chunk)
                digest.update(chunk)
        if digest.hexdigest() != file["sha256"]:
            path.unlink(missing_ok=True)
            raise ExportError("download file", 200, f"sha256 mismatch for {file['file_id']}")
        return path


def _granted_get(ref):
    """Follow a one-use download reference: its private header goes only to the returned GeoAmCan URL."""
    if not ref.get("url", "").startswith(BASE_URL + "/"):
        raise ExportError("download file", 0, "download reference points outside GeoAmCan")
    r = requests.get(ref["url"], headers=ref.get("headers") or {}, stream=True, timeout=300)
    if r.status_code >= 400:
        try:
            body = r.json()
        except ValueError:
            body = r.text
        raise ExportError("download file (grant)", r.status_code, _sanitize(body))
    return r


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


def run_export(selection, *, area_key=None, reuse=True, on_progress=None, client=None):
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
        job = client.wait(job, on_poll=lambda j: on_progress and on_progress("job", j))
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
