"""WebP thumbnails of the state run screenshots for the homepage library and How it works.

static/img/runs/<ST>/NN-category.png -> static/img/runs/<ST>/thumb/NN-category.webp (640 px wide).
Only missing or out-of-date thumbnails are made. Usage: python scripts/make_thumbs.py [ST ...]
"""
import os
import sys

from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "img", "runs")


def make(states=None):
    n = 0
    for st in sorted(states or os.listdir(ROOT)):
        d = os.path.join(ROOT, st)
        if not os.path.isdir(d):
            continue
        out = os.path.join(d, "thumb")
        os.makedirs(out, exist_ok=True)
        for f in sorted(os.listdir(d)):
            if not f.endswith(".png"):
                continue
            src, dst = os.path.join(d, f), os.path.join(out, f[:-4] + ".webp")
            if os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(src):
                continue
            with Image.open(src) as im:
                im = im.convert("RGB")
                im.thumbnail((640, 640))
                tmp = dst + ".tmp"
                im.save(tmp, "WEBP", quality=72, method=5)
                os.replace(tmp, dst)
            n += 1
    return n


if __name__ == "__main__":
    print(make(sys.argv[1:] or None), "thumbnails made")
