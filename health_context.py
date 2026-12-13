"""Build a national healthcare-access snapshot from GeoAmCan.

Run:  flask build-health-context            (full national pull, ~15 minutes)
      flask build-health-context --states 28,01   (quick partial build for testing)

Everything the chatbot and the real map layers use comes from one snapshot, so
answers and map always agree. A new snapshot only becomes live when complete.
"""
import csv
import io
import logging
import math
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests

from extensions import db
from geoamcan_client import GeoAmCan, GeoAmCanError
from models import (ContextSnapshot, CountyHealth, HealthFacility,
                    TractVulnerability, utcnow)

log = logging.getLogger(__name__)

STATES = {  # FIPS -> USPS
    "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT",
    "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL",
    "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD",
    "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT", "31": "NE",
    "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND",
    "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD",
    "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV",
    "55": "WI", "56": "WY",
}
USPS_TO_FIPS = {v: k for k, v in STATES.items()}

GAZETTEER_URL = ("https://www2.census.gov/geo/docs/maps-data/data/gazetteer/"
                 "2024_Gazetteer/2024_Gaz_counties_national.zip")

SVI_COUNTY_METRICS = ["E_TOTPOP", "AREA_SQMI", "EP_AGE65", "EP_POV150", "EP_UNINSUR",
                      "EP_NOVEH", "EP_DISABL", "EP_NOINT", "EP_LIMENG", "EP_MINRTY",
                      "RPL_THEMES", "RPL_THEME1", "RPL_THEME2", "RPL_THEME3", "RPL_THEME4"]
SVI_TRACT_METRICS = ["E_TOTPOP", "EP_AGE65", "EP_POV150", "EP_UNINSUR", "EP_NOVEH", "RPL_THEMES"]

# AHRF field -> our column. Codes verified against the AHRF 2024-2025 county file.
AHRF_FIELDS = {
    "popn_est_24": "ahrf_pop_2024",
    "popn_est_ge65_23": "ahrf_pop65_2023",
    "phys_nf_prim_care_pc_exc_rsdt_23": "pcp_physicians_2023",
    "np_npi_24": "nurse_practitioners_2024",
    "pa_npi_24": "physician_assistants_2024",
    "dent_npi_24": "dentists_2024",
    "md_nf_psych_23": "psychiatrists_2023",
    "hosp_23": "hospitals_2023",
    "hosp_beds_23": "hospital_beds_2023",
    "stgh_23": "short_term_general_hospitals_2023",
    "rural_hlth_clincs_24": "rural_health_clinics_2024",
    "nurs_fac_24": "nursing_facilities_2024",
    "hpsa_prim_care_25": "hpsa_primary_care_2025",
    "hpsa_dent_25": "hpsa_dental_2025",
    "hpsa_mentl_hlth_25": "hpsa_mental_health_2025",
    "rural_urban_contnm_23": "rucc_2023",
}

FORMULAS = {
    "providers": "Primary-care physicians (AHRF phys_nf_prim_care_pc_exc_rsdt_23, MD+DO, non-federal, "
                 "patient care, excl. residents) per 10,000 residents (AHRF popn_est_24).",
    "drive": "Straight-line miles from the county's Census internal point (2024 Gazetteer) to the "
             "nearest CMS-listed hospital reporting Emergency Services = Yes. Not a road drive time.",
    "share65": "CDC/ATSDR SVI 2022 EP_AGE65 (% of residents aged 65+, ACS 2018-2022).",
    "poverty": "CDC/ATSDR SVI 2022 EP_POV150 (% of residents below 150% of the poverty line).",
    "uninsured": "CDC/ATSDR SVI 2022 EP_UNINSUR (% civilian non-institutionalized uninsured).",
    "density": "SVI E_TOTPOP / AREA_SQMI.",
    "shortage": "Healthcare access gap index 0-100 (verybiggis composite): national percentile ranks, "
                "weighted 30% low primary-care physician supply, 25% distance to an emergency "
                "hospital, 15% uninsured share, 15% SVI overall rank, 15% HRSA primary-care HPSA "
                "(whole county = 1, part = 0.5). Higher = larger gap.",
    "hpsa codes": "AHRF HPSA codes: 0 = not designated, 1 = whole county, 2 = part of county.",
}


def _num(v):
    if v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or f < -999 else f  # SVI uses -999 for missing


def _haversine_mi(lon1, lat1, lon2, lat2):
    r = 3958.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _percentiles(values):
    """Map {key: value} -> {key: percentile 0..1} ignoring None."""
    items = sorted((v, k) for k, v in values.items() if v is not None)
    n = len(items)
    out = {}
    for i, (_, k) in enumerate(items):
        out[k] = i / (n - 1) if n > 1 else 0.5
    return out


class Builder:
    def __init__(self, states=None, echo=print):
        self.api = GeoAmCan()
        self.states = {k: v for k, v in STATES.items() if not states or k in states}
        self.echo = echo
        self.sources = {}

    def _note_source(self, page, key):
        for ds, snap in (page.get("snapshot") or {}).items():
            self.sources.setdefault(ds, {"release": snap.get("release"), "release_id": snap.get("release_id")})
        for ds, attr in (page.get("source_attribution") or {}).items():
            self.sources.setdefault(ds, {})["attribution"] = attr

    # ------------------------------------------------------------ pulls
    def gazetteer(self):
        r = requests.get(GAZETTEER_URL, timeout=120)
        r.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
            name = next(n for n in zf.namelist() if n.endswith(".txt"))
            text = zf.read(name).decode("latin-1")
        out = {}
        for row in csv.DictReader(io.StringIO(text), delimiter="\t"):
            row = {k.strip(): (v or "").strip() for k, v in row.items()}
            out[row["GEOID"]] = (float(row["INTPTLONG"]), float(row["INTPTLAT"]), row["NAME"])
        self.sources["census-gazetteer"] = {"release": "2024 Gazetteer counties", "attribution": GAZETTEER_URL}
        return out

    def svi(self, geo_type, metrics):
        rows = {}
        for fips in self.states:
            for row, page in self.api.paginate("/v1/health/social-vulnerability", {
                "geo_type": geo_type, "state": fips, "metrics": ",".join(metrics)}):
                self._note_source(page, "cdc-svi")
                rows[row["geoid"]] = {"name": row.get("name"), "metrics": row.get("metrics") or {}}  # keep it slim
            self.echo(f"  SVI {geo_type} {STATES[fips]}: {len(rows):,} total")
        return rows

    def ahrf(self, fips_list):
        out, failures = {}, []

        def one(fips):
            # Extract the few fields we need here: a full AHRF record has ~4,350 fields,
            # and holding 3,000+ of them at once exhausts memory.
            page = self.api.get("/v1/health/ahrf", {"geo_type": "county", "geoid": fips, "limit": 1})
            data = page.get("data") or []
            rec = data[0]["source_record"] if data else None
            slim = {"snapshot": page.get("snapshot"), "source_attribution": page.get("source_attribution")}
            if rec is None:
                return fips, slim, None
            return fips, slim, {**{src: rec.get(src) for src in AHRF_FIELDS}, "cnty_name": rec.get("cnty_name")}

        with ThreadPoolExecutor(max_workers=6) as pool:
            futures = [pool.submit(one, f) for f in fips_list]
            for i, fut in enumerate(as_completed(futures), 1):
                try:
                    fips, page, rec = fut.result()
                except GeoAmCanError as exc:
                    failures.append(str(exc))
                    continue
                if i == 1:
                    self._note_source(page, "hrsa-ahrf")
                if rec:
                    out[fips] = {col: _num(rec.get(src)) for src, col in AHRF_FIELDS.items()}
                    out[fips]["_name"] = rec.get("cnty_name")
                if i % 250 == 0:
                    self.echo(f"  AHRF {i:,}/{len(fips_list):,}")
        if failures:
            self.echo(f"  AHRF failures: {len(failures)} (first: {failures[0]})")
        return out

    def care_facilities(self, provider_type):
        out = []
        for fips, usps in self.states.items():
            for row, page in self.api.paginate("/v1/health/care-facilities",
                                               {"provider_type": provider_type, "state": usps}):
                self._note_source(page, "cms-care-facilities")
                src = row.get("source_record") or {}
                attrs = ((row.get("enrichment") or {}).get("beds") or {}).get("attributes") or {}
                out.append({  # slim copy: full records carry large enrichment blobs
                    "ccn": row["ccn"], "name": row["name"], "city": row.get("city"), "state": row.get("state"),
                    "longitude": row.get("longitude"), "latitude": row.get("latitude"),
                    "certified_beds": row.get("certified_beds"), "rating": row.get("rating"),
                    "source_record": {k: src.get(k) for k in ("Emergency Services", "Hospital Type", "Hospital Ownership",
                                      "Meets criteria for birthing friendly designation", "County/Parish",
                                      "Ownership Type", "Urban")},
                    "enrichment": {"beds": {"attributes": {k: attrs.get(k) for k in ("FIPS_STATE_CD", "FIPS_CNTY_CD")}}},
                })
            self.echo(f"  CMS {provider_type} {usps}: {len(out):,} total")
        return out

    def health_centers(self):
        out = []
        for fips, usps in self.states.items():
            for row, page in self.api.paginate("/v1/health/centers",
                                               {"state": fips, "include_geometry": "true"}):
                self._note_source(page, "hrsa-health-centers")
                a = row.get("attributes") or {}
                out.append({"source_id": row["source_id"], "name": row["name"], "sector": row.get("sector"),
                            "county_geoid": row.get("county_geoid"), "geometry": row.get("geometry"),
                            "attributes": {k: a.get(k) for k in ("city", "state_abbr", "setting", "parent_health_center")}})
            self.echo(f"  HRSA health centers {usps}: {len(out):,} total")
        return out

    # ------------------------------------------------------------ assemble
    def build(self):
        snap = ContextSnapshot(status="building")
        db.session.add(snap)
        db.session.commit()
        self.echo(f"Snapshot {snap.id}: building for {len(self.states)} states")
        try:
            self._build(snap)
        except Exception as exc:
            db.session.rollback()
            snap = db.session.get(ContextSnapshot, snap.id)
            snap.status, snap.error = "failed", str(exc)[:4000]
            db.session.commit()
            raise
        return snap

    def _build(self, snap):
        self.echo("Census Gazetteer internal points…")
        gaz = self.gazetteer()
        self.echo("CDC SVI counties…")
        svi_c = self.svi("county", SVI_COUNTY_METRICS)
        self.echo("CDC SVI tracts…")
        svi_t = self.svi("tract", SVI_TRACT_METRICS)
        county_fips = sorted(svi_c)
        self.echo(f"HRSA AHRF for {len(county_fips):,} counties…")
        ahrf = self.ahrf(county_fips)
        self.echo("CMS hospitals…")
        hospitals = self.care_facilities("hospital")
        self.echo("CMS nursing homes…")
        nursing = self.care_facilities("nursing_home")
        self.echo("HRSA health centers…")
        centers = self.health_centers()

        # ---- facilities
        facilities = []
        er_points = []
        for h in hospitals:
            src = h.get("source_record") or {}
            attrs = ((h.get("enrichment") or {}).get("beds") or {}).get("attributes") or {}
            cf = (attrs.get("FIPS_STATE_CD") or "") + (attrs.get("FIPS_CNTY_CD") or "")
            er = (src.get("Emergency Services") or "").lower() == "yes"
            lon, lat = h.get("longitude"), h.get("latitude")
            if er and lon is not None and lat is not None:
                er_points.append((lon, lat))
            facilities.append(dict(kind="hospital", source_id=h["ccn"], name=h["name"], city=h.get("city"),
                                   st=h.get("state"), county_fips=cf if len(cf) == 5 else None, lon=lon, lat=lat,
                                   data={"type": src.get("Hospital Type"), "er": er, "beds": h.get("certified_beds"),
                                         "rating": h.get("rating"), "owner": src.get("Hospital Ownership"),
                                         "birthing": src.get("Meets criteria for birthing friendly designation")}))
        for n in nursing:
            src = n.get("source_record") or {}
            facilities.append(dict(kind="nursing_home", source_id=n["ccn"], name=n["name"], city=n.get("city"),
                                   st=n.get("state"), county_fips=None, lon=n.get("longitude"), lat=n.get("latitude"),
                                   data={"beds": n.get("certified_beds"), "rating": n.get("rating"),
                                         "county_name": src.get("County/Parish"), "owner": src.get("Ownership Type"),
                                         "urban": src.get("Urban")}))
        for c in centers:
            a = c.get("attributes") or {}
            coords = ((c.get("geometry") or {}).get("coordinates")) or [None, None]
            facilities.append(dict(kind="fqhc", source_id=c["source_id"], name=c["name"], city=a.get("city"),
                                   st=a.get("state_abbr"), county_fips=c.get("county_geoid"),
                                   lon=coords[0], lat=coords[1],
                                   data={"sector": c.get("sector"), "setting": a.get("setting"),
                                         "org": a.get("parent_health_center")}))

        # ---- counties
        counties = {}
        for fips, row in svi_c.items():
            m = row.get("metrics") or {}
            g = gaz.get(fips)
            a = ahrf.get(fips, {})
            pop = _num(m.get("E_TOTPOP"))
            area = _num(m.get("AREA_SQMI"))
            ahrf_pop = a.get("ahrf_pop_2024") or pop
            pcp = a.get("pcp_physicians_2023")
            d = {
                "population": pop, "area_sqmi": round(area, 1) if area else None,
                "density": round(pop / area, 1) if pop and area else None,
                "share65": _num(m.get("EP_AGE65")), "poverty": _num(m.get("EP_POV150")),
                "uninsured": _num(m.get("EP_UNINSUR")), "no_vehicle": _num(m.get("EP_NOVEH")),
                "disability": _num(m.get("EP_DISABL")), "no_internet": _num(m.get("EP_NOINT")),
                "limited_english": _num(m.get("EP_LIMENG")), "minority": _num(m.get("EP_MINRTY")),
                "svi": _num(m.get("RPL_THEMES")), "svi_socioeconomic": _num(m.get("RPL_THEME1")),
                "svi_household": _num(m.get("RPL_THEME2")), "svi_minority_language": _num(m.get("RPL_THEME3")),
                "svi_housing_transport": _num(m.get("RPL_THEME4")),
                **{k: v for k, v in a.items() if not k.startswith("_")},
                "providers": round(pcp / ahrf_pop * 10000, 2) if pcp is not None and ahrf_pop else None,
                "np_per10k": round(a["nurse_practitioners_2024"] / ahrf_pop * 10000, 2)
                if a.get("nurse_practitioners_2024") is not None and ahrf_pop else None,
                "fqhc_sites": 0,
            }
            if g and er_points:
                d["drive"] = round(min(_haversine_mi(g[0], g[1], lo, la) for lo, la in er_points), 1)
            name = (row.get("name") or (g[2] if g else fips)).split(",")[0]
            counties[fips] = dict(fips=fips, name=name, st=STATES.get(fips[:2], "??"),
                                  lon=g[0] if g else None, lat=g[1] if g else None, data=d)

        for f in facilities:
            if f["kind"] == "fqhc" and f["county_fips"] in counties:
                counties[f["county_fips"]]["data"]["fqhc_sites"] += 1

        # ---- access gap composite
        P = lambda key, invert=False: _percentiles({  # noqa: E731
            k: (-v if invert else v) for k, v in ((k, c["data"].get(key)) for k, c in counties.items()) if v is not None})
        p_pcp, p_er, p_un, p_svi = P("providers", invert=True), P("drive"), P("uninsured"), P("svi")
        for k, c in counties.items():
            code = c["data"].get("hpsa_primary_care_2025")
            hpsa = 1.0 if code == 1 else 0.5 if code == 2 else 0.0 if code is not None else None
            parts = [(0.30, p_pcp.get(k)), (0.25, p_er.get(k)), (0.15, p_un.get(k)),
                     (0.15, p_svi.get(k)), (0.15, hpsa)]
            parts = [(w, v) for w, v in parts if v is not None]
            if parts:
                c["data"]["shortage"] = round(100 * sum(w * v for w, v in parts) / sum(w for w, _ in parts), 1)

        # ---- write
        self.echo("Writing snapshot…")
        db.session.bulk_insert_mappings(CountyHealth, [dict(c, snapshot_id=snap.id) for c in counties.values()])
        db.session.bulk_insert_mappings(HealthFacility, [dict(f, snapshot_id=snap.id) for f in facilities])
        db.session.bulk_insert_mappings(TractVulnerability, [
            dict(snapshot_id=snap.id, geoid=g,
                 data={k: _num(v) for k, v in (row.get("metrics") or {}).items()})
            for g, row in svi_t.items()])
        snap.sources = {"datasets": self.sources, "formulas": FORMULAS, "states": list(self.states.values())}
        snap.counts = {
            "counties": len(counties), "tracts": len(svi_t),
            "hospitals": len(hospitals), "er_hospitals_located": len(er_points),
            "nursing_homes": len(nursing), "fqhc_sites": len(centers),
            "ahrf_matched": len(ahrf), "geoamcan_api_calls": self.api.calls,
        }
        snap.status, snap.built_at = "ready", utcnow()
        db.session.commit()
        self.echo(f"Snapshot {snap.id} ready: {snap.counts}")


def latest_snapshot():
    return (ContextSnapshot.query.filter_by(status="ready")
            .order_by(ContextSnapshot.built_at.desc()).first())
