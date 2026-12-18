"""Small client for api.geoamcan.com: auth, throttling, retries, pagination."""
import logging
import os
import threading
import random
import time

import requests

log = logging.getLogger(__name__)

BASE_URL = "https://api.geoamcan.com"


class GeoAmCanError(RuntimeError):
    pass


class GeoAmCan:
    def __init__(self, api_key=None, per_minute=None, timeout=90):
        per_minute = per_minute or int(os.environ.get("GEOAMCAN_RPM", "360"))
        key = api_key or os.environ.get("GEOAMCAN_API_KEY")
        if not key:
            raise GeoAmCanError("GEOAMCAN_API_KEY is not set")
        self.session = requests.Session()
        self.session.headers.update({
            "Authorization": f"Bearer {key}",
            "Accept": "application/json",
            "User-Agent": "verybiggis/1.0",
        })
        self.timeout = timeout
        self.interval = 60.0 / per_minute
        self._lock = threading.Lock()
        self._next = 0.0
        self.calls = 0

    def _throttle(self):
        with self._lock:
            now = time.monotonic()
            wait = self._next - now
            self._next = max(now, self._next) + self.interval
            self.calls += 1
        if wait > 0:
            time.sleep(wait)

    def get(self, path, params=None, attempts=12):
        url = path if path.startswith("http") else BASE_URL + path
        for attempt in range(1, attempts + 1):
            self._throttle()
            try:
                r = self.session.get(url, params=params, timeout=self.timeout)
            except requests.RequestException as exc:
                if attempt == attempts:
                    raise GeoAmCanError(f"{path}: {exc}") from exc
                time.sleep(min(30, 2 ** attempt))
                continue
            if r.status_code == 200:
                return r.json()
            body = {}
            try:
                body = r.json()
            except ValueError:
                pass
            err = body.get("error") or {}
            retryable = r.status_code in (429, 500, 502, 503, 504) or err.get("retryable")
            if retryable and attempt < attempts:
                # GeoAmCan asks for jitter when its database slots are full: never shorter than our backoff.
                delay = max(float(err.get("retry_after_seconds") or 0), min(60, 2 ** attempt)) * random.uniform(1, 1.5)
                log.warning("GeoAmCan %s %s (req %s), retrying in %ss", r.status_code, path,
                            body.get("request_id"), delay)
                time.sleep(float(delay))
                continue
            raise GeoAmCanError(
                f"{path} -> HTTP {r.status_code}: {err.get('message') or body.get('detail') or r.text[:200]}"
                f" {[(f.get('field'), f.get('message')) for f in (err.get('details') or {}).get('fields', [])]}"
                f" (request_id {body.get('request_id')})"
            )
        raise GeoAmCanError(f"{path}: retries exhausted")

    def post(self, path, body, attempts=6):
        url = path if path.startswith("http") else BASE_URL + path
        for attempt in range(1, attempts + 1):
            self._throttle()
            try:
                r = self.session.post(url, json=body, timeout=self.timeout)
            except requests.RequestException as exc:
                if attempt == attempts:
                    raise GeoAmCanError(f"{path}: {exc}") from exc
                time.sleep(min(30, 2 ** attempt))
                continue
            if r.status_code == 200:
                return r.json()
            try:
                b = r.json()
            except ValueError:
                b = {}
            err = b.get("error") or {}
            if (r.status_code in (429, 500, 502, 503, 504) or err.get("retryable")) and attempt < attempts:
                time.sleep(max(float(err.get("retry_after_seconds") or 0), min(60, 2 ** attempt)) * random.uniform(1, 1.5))
                continue
            raise GeoAmCanError(f"{path} -> HTTP {r.status_code}: {err.get('message') or r.text[:200]} "
                                f"(request_id {b.get('request_id')})")

    def paginate(self, path, params=None, limit=100):
        """Yield (row, page) for every row, following signed cursors until complete."""
        params = dict(params or {}, limit=limit)
        page = self.get(path, params)
        while True:
            for row in page.get("data") or []:
                yield row, page
            cursor = page.get("next_cursor")
            if page.get("complete") or not cursor or not page.get("data"):
                return
            page = self.get(path, dict(params, cursor=cursor))
