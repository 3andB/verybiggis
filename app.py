import os
from pathlib import Path

import click
from dotenv import load_dotenv
from flask import Flask, jsonify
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

app.register_blueprint(admin_bp)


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


@app.route("/")
def home():
    return """
    <!DOCTYPE html>
    <html>
    <head>
        <title>VeryBigGIS</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
            body {
                background: #081526;
                color: white;
                font-family: Arial, sans-serif;
                display: grid;
                place-items: center;
                min-height: 100vh;
                margin: 0;
                text-align: center;
            }
            h1 {
                font-size: clamp(42px, 8vw, 90px);
                margin: 0;
                letter-spacing: -2px;
            }
            span {
                color: #39d6b4;
            }
            p {
                font-size: 24px;
                color: #abc0d5;
            }
        </style>
    </head>
    <body>
        <main>
            <h1>VeryBig<span>GIS</span></h1>
            <p>Hi World.</p>
        </main>
    </body>
    </html>
    """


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
