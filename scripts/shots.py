"""Capture real screenshots of the live map with headless Chromium (Playwright), for the homepage.

Optional tool, kept out of the app's requirements. In its own virtualenv:
    pip install playwright Pillow && python -m playwright install chromium
    VBG_SITE=http://127.0.0.1:5000 python scripts/shots.py [--all] [--id N] [--page URL OUT]
  * one thumbnail per public analysis -> static/shots/<id>.webp (640x400), only the missing ones unless --all
  * the hero -> static/shots/hero.webp (2400x1350) and hero-sm.webp (1200x675), from the newest strong analysis
  * --page URL OUT: screenshot any page (used to review the site itself)
"""
import argparse, fcntl, json, os, sys, time, urllib.request
from io import BytesIO
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

SITE = os.environ.get("VBG_SITE", "https://verybiggis.com")
OUT = Path(__file__).resolve().parent.parent / "static" / "shots"
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"]


def results():
    out, before = [], None
    for _ in range(40):
        url = f"{SITE}/api/public/results?limit=50" + (f"&before={before}" if before else "")
        d = json.load(urllib.request.urlopen(url, timeout=30))
        out += d.get("items") or []
        before = d.get("next_before")
        if not before:
            return out
    return out


def capture(browser, url, size, wait_ready=True, timeout=120, scale=1):
    page = browser.new_page(viewport={"width": size[0], "height": size[1]}, device_scale_factor=scale)
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        if wait_ready:
            page.wait_for_function("window.__vbgShotReady === true", timeout=timeout * 1000, polling=500)
        else:
            page.wait_for_load_state("networkidle", timeout=60000)
            page.wait_for_timeout(4000)
        return Image.open(BytesIO(page.screenshot(type="png")))
    finally:
        page.close()


def save(img, path, size, quality=82):
    img = img.convert("RGB")
    img.thumbnail(size, Image.LANCZOS)
    tmp = path.with_suffix(".tmp")
    img.save(tmp, "WEBP", quality=quality, method=5)
    os.replace(tmp, path)        # atomic: the site never serves a half-written file
    os.chmod(path, 0o644)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--id", type=int, action="append")
    ap.add_argument("--hero", action="store_true", help="refresh the hero even if it exists")
    ap.add_argument("--page", nargs=2, metavar=("URL", "OUT"))
    ap.add_argument("--size", default="1600x1000")
    ap.add_argument("--scale", type=float, default=1)
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    lock = open(OUT / ".lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("another capture is running"); return
    with sync_playwright() as p:
        browser = p.chromium.launch(args=ARGS)
        if a.page:
            w, h = map(int, a.size.split("x"))
            capture(browser, a.page[0], (w, h), wait_ready="shot=" in a.page[0], scale=a.scale).save(a.page[1])
            print("saved", a.page[1]); return
        items = results()
        strong = [x for x in items if (x.get("standouts") or 0) >= 3]
        todo = [x for x in items if (a.id and x["id"] in a.id) or (not a.id and (a.all or not (OUT / f"{x['id']}.webp").exists()))]
        for x in todo:
            t0 = time.time()
            try:
                img = capture(browser, f"{SITE}/?shot=map&scene=0#play-{x['id']}", (1600, 1000))
                save(img, OUT / f"{x['id']}.webp", (640, 400))
                print(f"#{x['id']} {time.time() - t0:.0f}s {x.get('title')}")
            except Exception as e:
                print(f"#{x['id']} failed: {str(e).splitlines()[0][:120]}", file=sys.stderr)
        # Hero: the newest strong analysis, its first finding, map + title bar.
        if strong:
            top = strong[0]["id"]
            mark = OUT / ".hero-id"
            if a.hero or a.all or not (OUT / "hero.webp").exists() or mark.read_text().strip() != str(top) if mark.exists() else True:
                try:
                    img = capture(browser, f"{SITE}/?shot=ui&scene=1#play-{top}", (1600, 900), scale=1.5)
                    save(img, OUT / "hero.webp", (2400, 1350), 80)
                    save(img, OUT / "hero-sm.webp", (1200, 675), 80)
                    og = img.convert("RGB"); og.thumbnail((1200, 675), Image.LANCZOS)   # link previews: JPEG is safest
                    og.save(OUT / "hero-og.jpg", "JPEG", quality=84); os.chmod(OUT / "hero-og.jpg", 0o644)
                    mark.write_text(str(top))
                    print("hero from", top)
                except Exception as e:
                    print(f"hero failed: {str(e).splitlines()[0][:120]}", file=sys.stderr)
        browser.close()


if __name__ == "__main__":
    main()
