"""Screenshots of the live UI windows for the How it works page (static/shots/how-*.webp).

Usage: /opt/vbg-shots/venv/bin/python -I scripts/how_shots.py [usps]   (default: id)
"""
import io
import os
import sys

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "shots")
BASE = "https://verybiggis.com"
STORE = """async (code) => { const u = performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('/state/store.js'));
  const m = await import(u); return (new Function('app', code))(m.app); }"""


def save(png, name, width=1100):
    im = Image.open(io.BytesIO(png)).convert("RGB")
    if im.width > width:
        im = im.resize((width, round(im.height * width / im.width)))
    tmp = os.path.join(ROOT, name + ".tmp")
    im.save(tmp, "WEBP", quality=80, method=5)
    os.replace(tmp, os.path.join(ROOT, name))
    print("saved", name, im.size)


def main(st="id"):
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--autoplay-policy=user-gesture-required"])
        pg = b.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=1)
        pg.set_default_timeout(120000)
        pg.goto(f"{BASE}/#explore-state-{st}", wait_until="commit", timeout=120000)
        pg.wait_for_selector(".titlebar.is-state", timeout=120000)
        pg.wait_for_timeout(20000)
        save(pg.screenshot(animations="disabled", timeout=120000), "how-stateview.webp", 1400)
        try:
            save(pg.locator(".titlebar").first.screenshot(animations="disabled"), "how-titlebar.webp", 1000)
        except Exception as exc:  # noqa: BLE001
            print("titlebar:", exc)
        # The state's SubQ pop-up on its first completed study: package bar, five steps, validation.
        pg.evaluate(STORE, f"const f = app.get().stateFips; const d = app.get().stateDetail; const s = (d.studies||[]).find(x => x.status === 'completed'); app.set({{ modal: {{ kind: 'stateSubq', data: {{ fips: f, sid: s && s.id }} }} }});")
        pg.wait_for_selector(".modal .sq-detail", timeout=60000)
        pg.wait_for_timeout(5000)
        save(pg.locator(".modal").screenshot(animations="disabled"), "how-subq-popup.webp", 1200)
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(1500)
        # Full study: discoveries, evidence, validation, coverage.
        pg.evaluate(STORE, "const d = app.get().stateDetail; const s = (d.studies||[]).find(x => x.status === 'completed'); app.set({ stateStudyOpen: s.category });")
        pg.wait_for_selector(".study-view", timeout=60000)
        pg.wait_for_timeout(5000)
        save(pg.locator(".study-view").screenshot(animations="disabled"), "how-fullstudy.webp", 900)
        b.close()


if __name__ == "__main__":
    main(*(sys.argv[1:2] or ["id"]))
