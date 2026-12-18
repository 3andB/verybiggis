"""Screenshots of each completed State Intelligence Study for the /subq-runner story page.

Usage (from the screenshot venv):  python -I scripts/story_shots.py ID [TX FL ...]
Writes static/img/runs/<ST>/NN-<category>.png plus captions.json with the measured run figures.
"""
import json
import os
import sys
import urllib.request

from playwright.sync_api import sync_playwright

SITE = os.environ.get("SITE", "https://verybiggis.com")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"]
ORDER = ["healthcare", "housing", "economy", "resilience", "workforce", "transport", "food", "investment"]


def tok(n):
    return "—" if n is None else f"{n / 1e6:.2f}M" if n >= 1e6 else f"{round(n / 1e3)}k"


def dur(s):
    return "—" if s is None else f"{int(s // 60)}m {int(s % 60):02d}s"


def main(states):
    failed = False
    with sync_playwright() as p:
        b = p.chromium.launch(args=ARGS)
        for st in states:
            st = st.upper()
            d = json.load(urllib.request.urlopen(f"{SITE}/api/states/{st.lower()}"))
            done = [s for s in d["studies"] if s["status"] == "completed"]
            if not done:
                print(st, "no completed studies")
                continue
            out = os.path.join(ROOT, "static", "img", "runs", st)
            os.makedirs(out, exist_ok=True)
            caps_path = os.path.join(out, "captions.json")
            caps = json.load(open(caps_path)) if os.path.exists(caps_path) else {}
            pg = b.new_context(viewport={"width": 1600, "height": 1000}).new_page()
            pg.goto(f"{SITE}/#explore-state-{st.lower()}", wait_until="networkidle", timeout=90000)
            pg.wait_for_timeout(4500)
            for s in sorted(done, key=lambda x: ORDER.index(x["category"])):
                try:   # one slow render must not cost the state's other shots; the watcher retries later
                    i = ORDER.index(s["category"])
                    pg.evaluate("""cat => import('/static/js/state/store.js').then(m => m.app.set({ stateStudyOpen: cat }))""",
                                s["category"])
                    pg.wait_for_selector(".study-view .run-card", timeout=60000)
                    pg.wait_for_timeout(1200)
                    # light up the first discovery on the map
                    first = pg.query_selector(".sv-d")
                    if first:
                        first.click()
                        pg.wait_for_timeout(1500)
                    pg.evaluate("document.querySelector('.study-view').scrollTop = 0")
                    pg.wait_for_timeout(400)
                    name = f"{i + 1:02d}-{s['category']}.png"
                    pg.screenshot(path=os.path.join(out, name), timeout=120000, animations="disabled")
                    r = s.get("run") or {}
                    caps[name] = (f"{s.get('title') or s['category']} · {tok(r.get('prompt_tokens'))} input tokens in one "
                                  f"request ({(r.get('utilization') or 0) * 100:.0f}% of the 4M window), "
                                  f"{(r.get('records') or 0):,} records from {r.get('datasets')} datasets, "
                                  f"{dur(r.get('duration_s'))} on {r.get('model')}.")
                    print(st, name)
                except Exception as exc:  # noqa: BLE001
                    print(st, s["category"], "skipped:", str(exc).splitlines()[0][:120])
                    failed = True
            pg.close()
            json.dump(caps, open(caps_path, "w"), indent=1)
        b.close()
    return 1 if failed else 0   # non-zero: the watcher tries this state again next round


if __name__ == "__main__":
    rc = main(sys.argv[1:] or ["ID"])
    try:   # homepage / How it works thumbnails
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import make_thumbs
        make_thumbs.make(sys.argv[1:] or ["ID"])
    except Exception as exc:  # noqa: BLE001
        print("thumbnails:", exc)
    sys.exit(rc)
