import hashlib
import os
import shutil
import zipfile
from datetime import timedelta
from pathlib import Path

from flask import (
    Blueprint, abort, current_app, flash, redirect, render_template, request,
    send_file, url_for,
)
from flask_login import current_user, login_required, login_user, logout_user
from werkzeug.utils import secure_filename

from extensions import db
from models import ContextSnapshot, ResearchRequest, Upload, User, utcnow

bp = Blueprint("admin", __name__, url_prefix="/admin")

MAX_FAILED_LOGINS = 5
LOCKOUT = timedelta(minutes=15)
MIN_PASSWORD_LEN = 10
ZIP_MAX_TOTAL_BYTES = 500 * 1024 * 1024
ZIP_MAX_FILES = 5000

# Endpoints reachable while a password change is pending
PASSWORD_CHANGE_EXEMPT = {"admin.login", "admin.logout", "admin.change_password"}


def upload_dir() -> Path:
    return Path(current_app.config["UPLOAD_DIR"])


@bp.before_request
def enforce_password_change():
    if (
        current_user.is_authenticated
        and current_user.must_change_password
        and request.endpoint not in PASSWORD_CHANGE_EXEMPT
    ):
        return redirect(url_for("admin.change_password"))


# ---------------------------------------------------------------- auth

@bp.route("/login", methods=["GET", "POST"])
def login():
    if current_user.is_authenticated:
        return redirect(url_for("admin.dashboard"))

    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        user = User.query.filter(db.func.lower(User.email) == email).first()
        now = utcnow()

        if user and user.locked_until and user.locked_until > now:
            flash("Too many failed attempts. Try again in a few minutes.", "error")
            return render_template("admin/login.html", email=email), 429

        if user and user.check_password(password):
            user.failed_logins = 0
            user.locked_until = None
            user.last_login_at = now
            db.session.commit()
            login_user(user)
            current_app.logger.info("Admin login: user id %s", user.id)
            if user.must_change_password:
                return redirect(url_for("admin.change_password"))
            return redirect(url_for("admin.dashboard"))

        if user:
            user.failed_logins = (user.failed_logins or 0) + 1
            if user.failed_logins >= MAX_FAILED_LOGINS:
                user.locked_until = now + LOCKOUT
                user.failed_logins = 0
            db.session.commit()
        current_app.logger.warning("Failed admin login from %s", request.remote_addr)
        flash("Invalid email or password.", "error")
        return render_template("admin/login.html", email=email), 401

    return render_template("admin/login.html")


@bp.route("/logout", methods=["POST"])
def logout():
    logout_user()
    return redirect(url_for("admin.login"))


@bp.route("/change-password", methods=["GET", "POST"])
@login_required
def change_password():
    if request.method == "POST":
        current_pw = request.form.get("current_password", "")
        new_pw = request.form.get("new_password", "")
        confirm = request.form.get("confirm_password", "")

        error = None
        if not current_user.check_password(current_pw):
            error = "Current password is incorrect."
        elif len(new_pw) < MIN_PASSWORD_LEN:
            error = f"New password must be at least {MIN_PASSWORD_LEN} characters."
        elif new_pw != confirm:
            error = "New passwords do not match."
        elif new_pw == current_pw:
            error = "New password must be different from the current one."

        if error:
            flash(error, "error")
        else:
            current_user.set_password(new_pw)
            current_user.must_change_password = False
            db.session.commit()
            flash("Password updated.", "success")
            return redirect(url_for("admin.dashboard"))

    return render_template("admin/change_password.html")


# ---------------------------------------------------------------- dashboard

@bp.route("/")
@login_required
def dashboard():
    count = db.session.query(db.func.count(Upload.id)).scalar()
    total = db.session.query(db.func.coalesce(db.func.sum(Upload.size), 0)).scalar()
    recent = Upload.query.order_by(Upload.created_at.desc()).limit(5).all()
    snapshot = (ContextSnapshot.query.filter_by(status="ready")
                .order_by(ContextSnapshot.built_at.desc()).first())
    building = ContextSnapshot.query.filter_by(status="building").order_by(ContextSnapshot.id.desc()).first()
    since = utcnow() - timedelta(hours=24)
    asked = ResearchRequest.query.filter(ResearchRequest.created_at >= since).count()
    return render_template(
        "admin/dashboard.html", count=count, total=total, recent=recent,
        upload_dir=str(upload_dir()), snapshot=snapshot, building=building, asked=asked,
    )


@bp.route("/research")
@login_required
def research_log():
    rows = ResearchRequest.query.order_by(ResearchRequest.created_at.desc()).limit(200).all()
    return render_template("admin/research.html", rows=rows)


# ---------------------------------------------------------------- uploads

def _timestamp():
    return utcnow().strftime("%Y%m%d-%H%M%S")


def _unique_path(base: Path) -> Path:
    path, n = base, 1
    while path.exists():
        path = base.with_name(f"{base.stem}-{n}{base.suffix}")
        n += 1
    return path


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _safe_extract(zip_path: Path, dest: Path) -> tuple[int, int]:
    """Extract zip into dest, rejecting traversal, links and zip bombs."""
    with zipfile.ZipFile(zip_path) as zf:
        members = [m for m in zf.infolist() if not m.is_dir()]
        if len(members) > ZIP_MAX_FILES:
            raise ValueError(f"Zip has more than {ZIP_MAX_FILES} files.")
        if sum(m.file_size for m in members) > ZIP_MAX_TOTAL_BYTES:
            raise ValueError("Zip expands beyond the 500 MB limit.")

        dest_resolved = dest.resolve()
        for m in members:
            name = m.filename.replace("\\", "/")
            # symlinks inside zips (unix mode bits) are refused
            if (m.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError(f"Zip contains a symlink: {name}")
            target = (dest / name).resolve()
            if name.startswith("/") or not target.is_relative_to(dest_resolved):
                raise ValueError(f"Unsafe path in zip: {name}")

        dest.mkdir(parents=True)
        total = 0
        for m in members:
            name = m.filename.replace("\\", "/")
            if name.startswith("__MACOSX/") or Path(name).name == ".DS_Store":
                continue
            target = dest / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(m) as src, open(target, "wb") as out:
                for chunk in iter(lambda: src.read(1024 * 1024), b""):
                    total += len(chunk)
                    if total > ZIP_MAX_TOTAL_BYTES:
                        raise ValueError("Zip expands beyond the 500 MB limit.")
                    out.write(chunk)
        count = sum(1 for p in dest.rglob("*") if p.is_file())
        return count, total


def _resolve_stored(upload: Upload) -> Path:
    root = upload_dir().resolve()
    path = (root / upload.stored_path).resolve()
    if not path.is_relative_to(root):
        abort(404)
    return path


@bp.route("/uploads", methods=["GET", "POST"])
@login_required
def uploads():
    if request.method == "POST":
        files = [f for f in request.files.getlist("files") if f and f.filename]
        note = request.form.get("note", "").strip() or None
        extract = request.form.get("extract_zip") == "on"
        if not files:
            flash("Choose at least one file.", "error")
            return redirect(url_for("admin.uploads"))

        root = upload_dir()
        saved = 0
        for f in files:
            safe = secure_filename(f.filename) or "upload.bin"
            dest = _unique_path(root / f"{_timestamp()}_{safe}")
            f.save(dest)

            record = Upload(
                original_name=f.filename[:512],
                content_type=f.mimetype,
                note=note,
                uploaded_by=current_user.id,
            )

            if extract and safe.lower().endswith(".zip"):
                folder = _unique_path(root / f"{Path(safe).stem}_{_timestamp()}")
                try:
                    count, total = _safe_extract(dest, folder)
                except (ValueError, zipfile.BadZipFile) as exc:
                    shutil.rmtree(folder, ignore_errors=True)
                    dest.unlink(missing_ok=True)
                    flash(f"{f.filename}: {exc}", "error")
                    continue
                record.sha256 = _sha256(dest)
                dest.unlink()
                record.stored_path = folder.name
                record.is_extracted_zip = True
                record.file_count = count
                record.size = total
            else:
                record.stored_path = dest.name
                record.size = dest.stat().st_size
                record.sha256 = _sha256(dest)

            db.session.add(record)
            saved += 1

        db.session.commit()
        if saved:
            flash(f"Uploaded {saved} item(s).", "success")
        return redirect(url_for("admin.uploads"))

    items = Upload.query.order_by(Upload.created_at.desc()).all()
    return render_template(
        "admin/uploads.html", items=items, upload_dir=str(upload_dir())
    )


@bp.route("/uploads/<int:upload_id>")
@login_required
def upload_detail(upload_id):
    item = db.get_or_404(Upload, upload_id)
    path = _resolve_stored(item)
    files = []
    if item.is_extracted_zip and path.is_dir():
        files = sorted(
            (str(p.relative_to(path)), p.stat().st_size)
            for p in path.rglob("*") if p.is_file()
        )
    return render_template(
        "admin/upload_detail.html", item=item, files=files,
        full_path=str(path), exists=path.exists(),
    )


@bp.route("/uploads/<int:upload_id>/download")
@bp.route("/uploads/<int:upload_id>/download/<path:subpath>")
@login_required
def upload_download(upload_id, subpath=None):
    item = db.get_or_404(Upload, upload_id)
    path = _resolve_stored(item)
    if subpath:
        target = (path / subpath).resolve()
        if not target.is_relative_to(path):
            abort(404)
        path = target
    if not path.is_file():
        abort(404)
    name = Path(subpath).name if subpath else item.original_name
    return send_file(path, as_attachment=True, download_name=name)


@bp.route("/uploads/<int:upload_id>/delete", methods=["POST"])
@login_required
def upload_delete(upload_id):
    item = db.get_or_404(Upload, upload_id)
    path = _resolve_stored(item)
    if path.is_dir():
        shutil.rmtree(path)
    elif path.exists():
        path.unlink()
    db.session.delete(item)
    db.session.commit()
    flash(f"Deleted {item.original_name}.", "success")
    return redirect(url_for("admin.uploads"))


@bp.app_template_filter("filesize")
def filesize(n):
    n = float(n or 0)
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
