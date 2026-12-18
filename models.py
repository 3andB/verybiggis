from datetime import datetime, timezone

from flask_login import UserMixin
from werkzeug.security import check_password_hash, generate_password_hash

from extensions import db


def utcnow():
    return datetime.now(timezone.utc)


class User(UserMixin, db.Model):
    __tablename__ = "users"

    id = db.Column(db.Integer, primary_key=True)
    email = db.Column(db.String(255), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(255), nullable=False)
    must_change_password = db.Column(db.Boolean, nullable=False, default=True)
    is_admin = db.Column(db.Boolean, nullable=False, default=True)
    failed_logins = db.Column(db.Integer, nullable=False, default=0)
    locked_until = db.Column(db.DateTime(timezone=True))
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)
    last_login_at = db.Column(db.DateTime(timezone=True))

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)


class Upload(db.Model):
    __tablename__ = "uploads"

    id = db.Column(db.Integer, primary_key=True)
    original_name = db.Column(db.String(512), nullable=False)
    # Path relative to UPLOAD_DIR (a file, or a folder for extracted zips)
    stored_path = db.Column(db.String(1024), nullable=False, unique=True)
    size = db.Column(db.BigInteger, nullable=False, default=0)
    content_type = db.Column(db.String(255))
    sha256 = db.Column(db.String(64))
    note = db.Column(db.Text)
    is_extracted_zip = db.Column(db.Boolean, nullable=False, default=False)
    file_count = db.Column(db.Integer, nullable=False, default=1)
    uploaded_by = db.Column(db.Integer, db.ForeignKey("users.id"))
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)

    uploader = db.relationship("User")


# ---------------------------------------------------------------- research data

class ContextSnapshot(db.Model):
    """One complete national pull from GeoAmCan, used for research + map layers."""
    __tablename__ = "context_snapshots"

    id = db.Column(db.Integer, primary_key=True)
    status = db.Column(db.String(20), nullable=False, default="building")  # building|ready|failed
    started_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)
    built_at = db.Column(db.DateTime(timezone=True))
    sources = db.Column(db.JSON, nullable=False, default=dict)   # dataset releases, formulas
    counts = db.Column(db.JSON, nullable=False, default=dict)    # rows per section, api calls
    error = db.Column(db.Text)


class CountyHealth(db.Model):
    __tablename__ = "county_health"

    snapshot_id = db.Column(db.Integer, db.ForeignKey("context_snapshots.id", ondelete="CASCADE"), primary_key=True)
    fips = db.Column(db.String(5), primary_key=True)
    name = db.Column(db.String(120), nullable=False)
    st = db.Column(db.String(2), nullable=False)
    lon = db.Column(db.Float)
    lat = db.Column(db.Float)
    data = db.Column(db.JSON, nullable=False, default=dict)


class HealthFacility(db.Model):
    __tablename__ = "health_facilities"

    id = db.Column(db.BigInteger, primary_key=True)
    snapshot_id = db.Column(db.Integer, db.ForeignKey("context_snapshots.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = db.Column(db.String(20), nullable=False)  # hospital|fqhc|nursing_home
    source_id = db.Column(db.String(40), nullable=False)
    name = db.Column(db.String(255), nullable=False)
    city = db.Column(db.String(120))
    st = db.Column(db.String(2))
    county_fips = db.Column(db.String(5), index=True)
    lon = db.Column(db.Float)
    lat = db.Column(db.Float)
    data = db.Column(db.JSON, nullable=False, default=dict)


class TractVulnerability(db.Model):
    __tablename__ = "tract_vulnerability"

    snapshot_id = db.Column(db.Integer, db.ForeignKey("context_snapshots.id", ondelete="CASCADE"), primary_key=True)
    geoid = db.Column(db.String(11), primary_key=True)
    data = db.Column(db.JSON, nullable=False, default=dict)


class ResearchRequest(db.Model):
    __tablename__ = "research_requests"

    id = db.Column(db.Integer, primary_key=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    finished_at = db.Column(db.DateTime(timezone=True))
    # Queued: refreshed every few seconds by the waiting stream. Running: when SubQ work started.
    heartbeat_at = db.Column(db.DateTime(timezone=True))
    progress = db.Column(db.JSON)   # live phase / reasoning / partial answer of a running job (public)
    job = db.Column(db.JSON)        # what to run: public question + map context
    attempts = db.Column(db.Integer, default=0)
    priority = db.Column(db.Integer, nullable=False, default=0)   # higher runs first (visitors 10, state studies 0)
    started_at = db.Column(db.DateTime(timezone=True))             # when the SubQ request was admitted (rate ledger)
    ip_hash = db.Column(db.String(64), nullable=False, index=True)
    question = db.Column(db.Text, nullable=False)
    cache_key = db.Column(db.String(64), nullable=False, index=True)
    snapshot_id = db.Column(db.Integer, db.ForeignKey("context_snapshots.id", ondelete="SET NULL"))
    status = db.Column(db.String(20), nullable=False, default="running")  # running|done|error|cached
    cached_from = db.Column(db.Integer)
    context_chars = db.Column(db.BigInteger)
    prompt_tokens = db.Column(db.BigInteger)
    completion_tokens = db.Column(db.BigInteger)
    reasoning_tokens = db.Column(db.BigInteger)
    latency_ms = db.Column(db.Integer)
    result = db.Column(db.JSON)
    error = db.Column(db.Text)


class ContextExport(db.Model):
    """A GeoAmCan /v1/export/context job owned by this server (never exposed to browsers)."""
    __tablename__ = "context_exports"

    id = db.Column(db.Integer, primary_key=True)
    job_id = db.Column(db.String(64), unique=True)
    idempotency_key = db.Column(db.String(80), nullable=False, unique=True)
    request_key = db.Column(db.String(64), nullable=False, index=True)
    area_key = db.Column(db.String(80), index=True)
    request = db.Column(db.JSON, nullable=False)
    state = db.Column(db.String(20), nullable=False, default="new")
    manifest = db.Column(db.JSON)
    records = db.Column(db.Integer)
    context_tokens = db.Column(db.Integer)
    local_dir = db.Column(db.String(512))
    error = db.Column(db.Text)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)
    finished_at = db.Column(db.DateTime(timezone=True))
    expires_at = db.Column(db.DateTime(timezone=True), nullable=False)


# ---------------------------------------------------------------- state intelligence

class StateEvidence(db.Model):
    """One dataset's complete records for one state, streamed from GeoAmCan POST /v1/export (NDJSON).
    `cursor` is the last checkpoint whose preceding records are fsynced to `path`; `complete` only after
    a `complete` event whose records_committed matches the records written."""
    __tablename__ = "state_evidence"

    id = db.Column(db.Integer, primary_key=True)
    state = db.Column(db.String(2), nullable=False, index=True)        # FIPS, e.g. "16"
    dataset = db.Column(db.String(80), nullable=False)
    request = db.Column(db.JSON, nullable=False)                       # the ExportInput sent
    status = db.Column(db.String(20), nullable=False, default="new")  # new|streaming|complete|failed|unavailable
    cursor = db.Column(db.Text)
    records = db.Column(db.Integer, nullable=False, default=0)
    bytes = db.Column(db.BigInteger, nullable=False, default=0)
    path = db.Column(db.String(512))
    sha256 = db.Column(db.String(64))
    meta = db.Column(db.JSON)          # snapshot (release, fingerprint), metric_definitions, limitations, attribution
    error = db.Column(db.Text)
    started_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)
    finished_at = db.Column(db.DateTime(timezone=True))

    __table_args__ = (db.UniqueConstraint("state", "dataset", name="uq_state_evidence"),)


class StateStudy(db.Model):
    """One State Intelligence Study (state × category). Results are saved and served; never rerun on view."""
    __tablename__ = "state_studies"

    id = db.Column(db.Integer, primary_key=True)
    state = db.Column(db.String(2), nullable=False, index=True)
    category = db.Column(db.String(30), nullable=False)
    part = db.Column(db.String(40), nullable=False, default="")       # "" = whole state; else a disclosed narrower scope
    status = db.Column(db.String(20), nullable=False, default="pending")  # pending|processing|completed|unavailable|error
    research_request_id = db.Column(db.Integer, db.ForeignKey("research_requests.id", ondelete="SET NULL"))
    package = db.Column(db.JSON)       # sections, datasets, records, est tokens, narrowed[] (what was left out and why)
    run = db.Column(db.JSON)           # measured: prompt/completion/reasoning tokens, utilization, duration, model, single_request
    result = db.Column(db.JSON)        # validated findings for the UI
    error = db.Column(db.Text)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)
    finished_at = db.Column(db.DateTime(timezone=True))

    __table_args__ = (db.UniqueConstraint("state", "category", "part", name="uq_state_study"),)
