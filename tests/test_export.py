"""GeoAmCan context-export lifecycle against a fake API (no network)."""
import hashlib
import io
import zipfile

import pytest

import geoamcan_export as gx


def _zip_bytes():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("acs.tsv", "evidence_id\tgeoid\tvalue\nacs:2:16005\t16005\t1\n")
        zf.writestr("acs.meta.json", "{}")
    return buf.getvalue()


class FakeClient:
    def __init__(self, payload=None, bad_sha=False):
        self.payload = payload or _zip_bytes()
        self.bad_sha, self.creates, self.manifest_calls, self.polls = bad_sha, [], 0, 0

    def create(self, selection, key):
        self.creates.append(key)
        return {"job_id": "job-1", "state": "queued", "poll_after_seconds": 0,
                "expires_at": "2099-01-01T00:00:00Z"}

    def get(self, job_id):
        self.polls += 1
        return {"job_id": job_id, "state": "partial"}

    def wait(self, job, timeout=600, on_poll=None):
        return self.get(job["job_id"])

    def manifest(self, job_id):
        self.manifest_calls += 1
        sha = hashlib.sha256(b"x" if self.bad_sha else self.payload).hexdigest()
        return {"records": 1, "context_tokens": 42, "datasets": [{"identifier": "acs", "status": "included", "records": 1}],
                "files": [{"file_id": "context.zip", "bytes": len(self.payload), "sha256": sha}]}

    def download(self, job_id, file, dest):
        dest.mkdir(parents=True, exist_ok=True)
        path = dest / file["file_id"]
        path.write_bytes(self.payload)
        if hashlib.sha256(self.payload).hexdigest() != file["sha256"]:
            path.unlink()
            raise gx.ExportError("download file", 200, "sha256 mismatch")
        return path


SEL = {"country": "US", "area": {"type": "county", "geoid": "16005"}, "datasets": ["acs"], "max_tokens": 10000}


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    from app import app
    from extensions import db
    from models import ContextExport
    monkeypatch.setattr(gx, "EXPORT_DIR", tmp_path)
    with app.app_context():
        yield
        ContextExport.query.filter(ContextExport.job_id.in_(["job-1"]) | ContextExport.job_id.is_(None),
                                   ContextExport.area_key == "test").delete(synchronize_session=False)
        db.session.commit()


def test_run_export_downloads_verifies_and_extracts(ctx, tmp_path):
    fake = FakeClient()
    row = gx.run_export(SEL, area_key="test", client=fake)
    assert row.state == "partial" and row.records == 1 and row.context_tokens == 42
    assert (tmp_path / "job-1" / "context" / "acs.tsv").read_text().startswith("evidence_id")


def test_second_call_reuses_export_without_new_job(ctx):
    fake = FakeClient()
    first = gx.run_export(SEL, area_key="test", client=fake)
    again = gx.run_export(SEL, area_key="test", client=fake)
    assert again.id == first.id and len(fake.creates) == 1 and fake.manifest_calls == 1


def test_sha256_mismatch_is_rejected(ctx):
    with pytest.raises(gx.ExportError, match="sha256"):
        gx.run_export(SEL, area_key="test", client=FakeClient(bad_sha=True))


def test_resume_uses_stored_job_and_same_idempotency_key(ctx):
    from models import ContextExport
    fake = FakeClient(bad_sha=True)
    with pytest.raises(gx.ExportError):
        gx.run_export(SEL, area_key="test", client=fake)
    key = fake.creates[0]
    fake.bad_sha = False
    row = gx.run_export(SEL, area_key="test", client=fake)
    assert len(fake.creates) == 1, "resumed by job_id instead of creating again"
    assert ContextExport.query.get(row.id).idempotency_key == key


def test_unsafe_zip_rejected(tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../evil.txt", "x")
    p = tmp_path / "bad.zip"
    p.write_bytes(buf.getvalue())
    with pytest.raises(gx.ExportError, match="unsafe"):
        gx._safe_unzip(p, tmp_path / "out")


def test_manifest_follows_every_page():
    pages = {0: {"datasets": [1, 2], "next_offset": 2, "files": []},
             2: {"datasets": [3], "next_offset": None, "files": [{"file_id": "context.zip"}]}}

    class R:
        def __init__(self, d): self.d = d
        def json(self): return self.d

    c = gx.ExportClient.__new__(gx.ExportClient)
    c._request = lambda m, p, op, **kw: R(pages[kw["params"]["offset"]])
    m = c.manifest("j")
    assert m["datasets"] == [1, 2, 3] and m["files"] == [{"file_id": "context.zip"}]


def test_error_bodies_are_sanitized():
    out = gx._sanitize({"error": {"code": "forbidden", "message": "Bulk export requires an Organization agreement.",
                                  "authorization": "Bearer secret"}, "request_id": "r1"})
    assert "secret" not in str(out) and out["code"] == "forbidden"
