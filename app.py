import os
from pathlib import Path

import click
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, url_for
from flask_wtf.csrf import CSRFError
from sqlalchemy import text
from werkzeug.middleware.proxy_fix import ProxyFix

from extensions import csrf, db, login_manager, migrate

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent

app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

app.config["SECRET_KEY"] = os.environ["SECRET_KEY"]
app.config["SQLALCHEMY_DATABASE_URI"] = os.environ["DATABASE_URL"]
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
app.config["SQLALCHEMY_ENGINE_OPTIONS"] = {"pool_pre_ping": True}
app.config["UPLOAD_DIR"] = os.environ.get("UPLOAD_DIR", str(BASE_DIR / "uploads"))
app.config["MAX_CONTENT_LENGTH"] = 50 * 1024 * 1024  # matches nginx client_max_body_size
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = os.environ.get("FLASK_DEBUG", "0") not in ("1", "true", "True")
app.config["REMEMBER_COOKIE_SECURE"] = app.config["SESSION_COOKIE_SECURE"]
app.config["WTF_CSRF_TIME_LIMIT"] = None  # token lives as long as the session

db.init_app(app)
migrate.init_app(app, db)
csrf.init_app(app)
login_manager.init_app(app)
login_manager.login_view = "admin.login"
login_manager.login_message = None

Path(app.config["UPLOAD_DIR"]).mkdir(parents=True, exist_ok=True)

import models  # noqa: E402  (register models for migrations)
from admin import bp as admin_bp  # noqa: E402
from research import bp as api_bp  # noqa: E402

app.register_blueprint(admin_bp)
app.register_blueprint(api_bp)
from states_api import bp as states_bp  # noqa: E402
app.register_blueprint(states_bp)


@login_manager.user_loader
def load_user(user_id):
    return db.session.get(models.User, int(user_id))


@app.errorhandler(CSRFError)
def csrf_error(e):
    return "Your session expired. Go back, refresh the page and try again.", 400


@app.errorhandler(413)
def too_large(e):
    return "File too large (limit 50 MB per request). Zip it or split it up.", 413


@app.cli.command("create-admin")
@click.argument("email")
@click.password_option()
def create_admin(email, password):
    """Create (or reset) an admin user who must change password on first login."""
    email = email.strip().lower()
    user = models.User.query.filter_by(email=email).first()
    if user is None:
        user = models.User(email=email)
        db.session.add(user)
    user.set_password(password)
    user.must_change_password = True
    user.is_admin = True
    user.failed_logins = 0
    user.locked_until = None
    db.session.commit()
    click.echo(f"Admin {email} ready (password change required on first login).")


@app.cli.command("build-health-context")
@click.option("--states", default="", help="Comma-separated state FIPS for a partial test build")
def build_health_context(states):
    """Pull a national healthcare-access snapshot from GeoAmCan."""
    from health_context import Builder
    Builder(states=[s.strip() for s in states.split(",") if s.strip()] or None, echo=click.echo).build()


@app.cli.command("build-health-series")
def build_health_series():
    """Attach yearly county population series (2010-2025) to the latest snapshot."""
    from health_series import build_series
    build_series(echo=click.echo)


@app.cli.command("build-topic")
@click.argument("name", type=click.Choice(["economy", "housing", "energy", "environment", "education", "resilience", "investment"]))
def build_topic_cmd(name):
    """Attach a topic's real county indicators and composite to the latest snapshot."""
    from topics_data import build_topic
    build_topic(name, echo=click.echo)


@app.cli.command("queue-studies")
@click.argument("path", type=click.Path(exists=True, dir_okay=False))
def queue_studies_cmd(path):
    """Queue a JSON list of {question, topic} library studies for SubQ, in order."""
    import json
    from research import queue_studies
    queue_studies(json.load(open(path)), echo=click.echo)


@app.cli.command("package-size")
@click.argument("path", type=click.Path(exists=True, dir_okay=False))
def package_size_cmd(path):
    """Dry run: print the estimated SubQ input size of each study's package scope."""
    import json
    from health_context import latest_snapshot
    from research_context import get_package, normalize_scope
    snap = latest_snapshot()
    for st in json.load(open(path)):
        scope = normalize_scope(st.get("scope"))
        pkg = get_package(snap, scope)
        secs = ", ".join(f"{s['key']} {s['est_tokens'] // 1000}K" for s in pkg["sections"])
        click.echo(f"{pkg['est_tokens']:>10,}  {scope['label'] if scope else 'National, all tables'}  [{secs}]")


@app.cli.command("queue-state-studies")
@click.argument("states", nargs=-1, required=True)
@click.option("--categories", default="", help="Comma-separated study ids (default: all 8)")
@click.option("--refresh", is_flag=True, help="Re-run studies that already completed")
@click.option("--ready", is_flag=True, help="Only studies whose datasets are all complete")
def queue_state_studies_cmd(states, categories, refresh, ready):
    """Build packages and queue State Intelligence Studies (one Savant request each). STATES may be ALL."""
    import state_runner
    from health_context import STATES as ALL
    if list(states) == ["ALL"]:
        first = ["16", "48", "12"]
        states = first + [f for f in ALL if f not in first]
    state_runner.queue(list(states), [c for c in categories.split(",") if c] or None, echo=click.echo, refresh=refresh, ready=ready)


@app.cli.command("run-state-studies")
@click.option("--max-concurrent", default=0, help="Default: SUBQ_MAX_CONCURRENT")
@click.option("--idle-exit", is_flag=True)
def run_state_studies_cmd(max_concurrent, idle_exit):
    """Concurrent SubQ runner for state studies, admitted through the token ledger."""
    import state_runner
    state_runner.run_forever(app, max_concurrent or None, echo=click.echo, idle_exit=idle_exit)


@app.cli.command("build-state")
@click.argument("state")
@click.option("--only", default="", help="Comma-separated dataset keys")
@click.option("--refresh", is_flag=True, help="Fetch complete datasets again")
def build_state_cmd(state, only, refresh):
    """Pull a state's evidence datasets from GeoAmCan (resumable)."""
    from state_evidence import build_state
    rows = build_state(state, only=[x for x in only.split(",") if x] or None, refresh=refresh, echo=click.echo)
    for r in rows:
        click.echo(f"{r['dataset']:34} {r['status']:12} {r['records']:>9,} {r['release'] or ''} {(r['error'] or '')[:120]}")


@app.cli.command("ingest")
@click.option("--areas", default="", help="Comma-separated USPS or FIPS (default: all states, DC, territories)")
@click.option("--queues", default="export,context,dedicated")
@click.option("--export-workers", default=12)
@click.option("--dedicated-workers", default=8)
def ingest_cmd(areas, queues, export_workers, dedicated_workers):
    """Full GeoAmCan ingestion: export + context + dedicated queues, resumable."""
    import ingest
    from health_context import USPS_TO_FIPS
    sel = [a if a.isdigit() else {**USPS_TO_FIPS, **{v: k for k, v in ingest.TERRITORIES.items()}}[a.upper()]
           for a in areas.split(",") if a]
    ingest.run(areas=sel or None, queues=tuple(queues.split(",")), export_workers=export_workers,
               dedicated_workers=dedicated_workers, echo=click.echo)


@app.cli.command("ingest-status")
def ingest_status_cmd():
    """Progress by state and dataset."""
    import ingest
    rows, ctx = ingest.status_rows()
    by = {}
    for st, ds, status, n, err in rows:
        by.setdefault(st, []).append((ds, status, n))
    for st in sorted(by):
        done = sum(1 for _, s, _ in by[st] if s == "complete")
        recs = sum(n or 0 for _, _, n in by[st])
        bad = [f"{d}:{s}" for d, s, _ in by[st] if s not in ("complete", "streaming")]
        c = ctx.get(st)
        click.echo(f"{ingest.ALL_AREAS.get(st, st):3} {done:>3}/{len(by[st]):<3} complete  {recs:>11,} records"
                   f"  context={(c.state + ' ' + format(c.context_tokens or 0, ',') + ' tok') if c else '-'}"
                   f"  {' '.join(bad)[:160]}")


@app.cli.command("geoamcan-export-check")
@click.option("--geoid", default="16005", help="County FIPS (default Bannock County, ID)")
@click.option("--datasets", default="acs")
@click.option("--budget", default=10000, type=int)
def geoamcan_export_check(geoid, datasets, budget):
    """Prove our credential can run a GeoAmCan context export end to end."""
    from geoamcan_export import ExportError, run_export
    selection = {"country": "US", "area": {"type": "county", "geoid": geoid},
                 "topic": f"County {geoid} context check", "datasets": datasets.split(","),
                 "max_tokens": budget, "format": "compact", "compression": "zip"}
    try:
        row = run_export(selection, area_key=f"county:{geoid}", reuse=False,
                         on_progress=lambda k, v: click.echo(f"  {k}: {v['state'] if isinstance(v, dict) else 'files verified'}"))
    except ExportError as exc:
        click.echo(f"FAILED during '{exc.operation}' (HTTP {exc.status}): {exc.detail}")
        raise SystemExit(1)
    m = row.manifest
    click.echo(f"job {row.job_id}: {row.state}, {m.get('records')} records, {m.get('context_tokens')} "
               f"tokens ({m.get('token_method')}), {m.get('processing_seconds')}s")
    for d in m["datasets"]:
        if d["status"] != "unsupported" or d["identifier"] in datasets.split(","):
            click.echo(f"  {d['identifier']:<22} {d['status']:<16} records={d['records']:<6} release={d.get('release_id')} {d.get('release') or ''}")
    for f in m.get("files") or []:
        click.echo(f"  file {f['file_id']}: {f['bytes']:,} bytes sha256 ok")
    click.echo(f"local copy: {row.local_dir}")


@app.route("/")
def home():
    frontend_config = {
        "mode": os.environ.get("FRONTEND_MODE", "demo"),  # "demo" | "live"
        "apiBase": "/api",
        "assetBase": "/static",
        "dataUrl": url_for("static", filename="data/us-counties-10m.json"),
        "research": os.environ.get("RESEARCH_MODE", "live"),  # live SubQ research in the Ask panel
        "realData": os.environ.get("REAL_HEALTH_LAYERS", "1") == "1",  # real GeoAmCan healthcare layers
    }
    return render_template("index.html", frontend_config=frontend_config)


@app.errorhandler(404)
def not_found(e):
    return render_template("errors/404.html"), 404


@app.errorhandler(500)
def server_error(e):
    return render_template("errors/500.html"), 500


@app.route("/subq-runner")
def subq_runner_story():
    """The story of the State Intelligence run on SubQ Savant: context and rate limits, measured."""
    from research import STATE_FULL
    from state_context import STUDIES
    return render_template("subq_runner.html", state_names=STATE_FULL,
                           categories={k: v[0] for k, v in STUDIES.items()})


@app.route("/health")
def health():
    try:
        db.session.execute(text("SELECT PostGIS_Version()"))
        return jsonify(
            status="ok",
            database="connected",
            postgis="enabled"
        )
    except Exception:
        app.logger.exception("Database health check failed")
        return jsonify(status="error"), 503
