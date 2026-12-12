// ILLUSTRATIVE DEMONSTRATION MODEL
// ------------------------------------------------------------------
// Generates plausible, deterministic county-level indicators from geography
// (real county shapes + approximate metro locations) so the interface can be
// explored before GeoAmCan endpoints are connected. These values are NOT
// verified public statistics and are labeled as illustrative everywhere they appear.

import { METROS, REGIONS, STATES } from './geography.js';
import { METRICS, TOPICS } from './topics.js';
import { clamp, norm, km, hash01, rng } from '../lib/util.js';

const bump = (c, lon, lat, sigma) => { const d = km(c.lon, c.lat, lon, lat); return Math.exp(-((d / sigma) ** 2)); };
const gauss = r => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

const HIGH_COST = ['San Francisco', 'Los Angeles', 'San Diego', 'New York', 'Boston', 'Seattle', 'Miami', 'Washington', 'Denver', 'Austin', 'Boise', 'Portland', 'Honolulu', 'San Jose', 'Salt Lake City', 'Phoenix', 'Nashville'];
const SUNBELT = ['Dallas–Fort Worth', 'Houston', 'Austin', 'San Antonio', 'Phoenix', 'Atlanta', 'Charlotte', 'Raleigh', 'Nashville', 'Orlando', 'Tampa', 'Jacksonville', 'Salt Lake City', 'Boise', 'Denver', 'Las Vegas', 'Greenville', 'Charleston'];

export const YEARS = { start: 2010, now: 2024, end: 2030 };

export function buildModel(counties) {
  const metros = METROS.map(([name, lon, lat, pop]) => ({ name, lon, lat, pop, s1: 16 + 9 * Math.sqrt(pop), s2: 40 + 24 * Math.sqrt(pop) }));
  // pass 1: raw density surface (people / km², arbitrary scale)
  const raw = counties.map(c => {
    const r = rng('d' + c.fips);
    const st = c.fips.slice(0, 2);
    const ak = st === '02', hi = st === '15';
    let core = 0, sub = 0, hc = 0, sb = 0, heart = 0;
    for (const m of metros) {
      const d = km(c.lon, c.lat, m.lon, m.lat);
      if (d > 700) continue;
      heart += m.pop * Math.exp(-((d / 7) ** 2));
      core += m.pop * Math.exp(-((d / m.s1) ** 2));
      sub += m.pop * Math.exp(-((d / m.s2) ** 2));
      if (HIGH_COST.includes(m.name)) hc = Math.max(hc, Math.exp(-((d / (70 + 30 * Math.sqrt(m.pop))) ** 2)));
      if (SUNBELT.includes(m.name)) sb = Math.max(sb, Math.exp(-((d / 160) ** 2)));
    }
    const base = ak ? 0.25 : hi ? 30 : c.lon < -104 ? 1.1 : c.lon > -95 ? 16 : 1.1 + (c.lon + 104) / 9 * 14.9;
    let density = base * Math.exp(gauss(r) * 0.55) + 1100 * heart + 140 * core + 22 * sub;
    if (c.area < 900 && c.lon > -100) density *= 1.5;
    return { density, core, sub, hc, sb };
  });
  let tot = 0; counties.forEach((c, i) => { tot += raw[i].density * c.area; });
  const scale = 335e6 / tot;
  const list = [];
  counties.forEach((c, i) => {
    const r = rng(c.fips);
    const st = c.fips.slice(0, 2);
    const ak = st === '02', hi = st === '15';
    const { core, sub, hc, sb } = raw[i];
    const density = raw[i].density * scale * 2.59; // people per sq mi
    const rural = clamp(1 - (Math.log10(Math.max(density, 0.5)) - 0.75) / 2.25, 0, 1);
    const suburb = clamp(sub / 2, 0, 1);

    // ---- people
    const share65 = clamp(16.2 + 7.5 * rural + 9 * bump(c, -82.2, 27.6, 330) + 4 * bump(c, -112, 33.6, 160) + 5 * bump(c, -69, 45.2, 260)
      + 3 * bump(c, -84.5, 45, 200) + 3 * bump(c, -92.5, 36.5, 220) - 6.5 * bump(c, -111.8, 40.6, 260) - 4.5 * bump(c, -98.5, 27, 300)
      - 2.2 * suburb + gauss(r) * 1.8, 8, 39);
    const poverty = clamp(10.8 + 13 * bump(c, -90.7, 33.3, 230) + 9.5 * bump(c, -82.3, 37.4, 200) + 8 * bump(c, -87.2, 32.3, 160)
      + 10 * bump(c, -98.2, 26.4, 170) + 6 * bump(c, -106.3, 32.4, 240) + 14 * bump(c, -102.3, 43.3, 120) + 12 * bump(c, -109.6, 36.1, 180)
      + 5 * bump(c, -120, 36.5, 170) + 4 * bump(c, -82.5, 31.5, 180) + 4 * bump(c, -77.6, 35.4, 140) + 4 * bump(c, -92.6, 36.2, 200)
      - 3.8 * bump(c, -94, 45.5, 450) - 3 * bump(c, -111.8, 40.6, 260) - 3 * suburb + 2.5 * clamp(core, 0, 1) + gauss(r) * 2.2, 3.5, 42);

    // ---- health
    const providers = clamp(2.6 + 8.5 * (1 - rural) ** 0.8 + 2 * clamp(core, 0, 1) - 0.07 * poverty + gauss(r) * 1.1, 1.2, 17);
    const drive = clamp(8 + 40 * rural ** 1.6 + (c.lon < -103 ? 6 * rural ** 1.3 : 0) + (ak ? 14 : 0) + gauss(r) * 4, 5, 115);
    const shortage = clamp(100 * (0.28 * norm(16 - providers, 0, 14) + 0.2 * norm(drive, 6, 75) + 0.17 * norm(share65, 12, 32) + 0.35 * norm(poverty, 5, 30)), 0, 100);

    // ---- education
    const childOpp = clamp(64 - 1.15 * poverty + 9 * (1 - rural) + 5 * bump(c, -93, 45, 450) + 4 * suburb + gauss(r) * 5, 6, 96);
    const earlyEd = clamp(50 - 26 * rural - 0.25 * poverty + 6 * suburb + gauss(r) * 6, 6, 82);
    const broadband = clamp(93.5 - 19 * rural - 0.32 * poverty + (ak ? -8 : 0) + gauss(r) * 2.6, 50, 99);

    // ---- housing + economy
    const housingBurden = clamp(35 + 18 * hc + 5 * (1 - rural) + 0.3 * poverty + gauss(r) * 3, 18, 66);
    const homeValue = clamp(115 + 720 * hc ** 1.2 + 140 * (1 - rural) - 2.2 * poverty + (hi ? 380 : 0) + gauss(r) * 22, 55, 1500);
    const jobGrowth = clamp(1.8 + 9 * sb - 3.2 * rural - 3 * bump(c, -82, 41.3, 420) + 2.5 * bump(c, -103, 47.5, 150) + gauss(r) * 2.1, -9, 17);
    const income = clamp(80 - 1.25 * poverty + 38 * hc + 6 * suburb - 6 * rural + gauss(r) * 4, 28, 170);

    // ---- resilience
    const hazard = clamp(12 + 46 * Math.max(bump(c, -90, 29.6, 330), bump(c, -81.5, 27.5, 300), bump(c, -78, 34, 190), bump(c, -95.3, 29.2, 220))
      + 40 * Math.max(bump(c, -121, 38.8, 420), bump(c, -121.5, 44, 260), bump(c, -105.5, 39.3, 240), bump(c, -110.8, 34.3, 300), bump(c, -116, 45.5, 220))
      + 26 * bump(c, -97.2, 36, 420) + 20 * Math.max(bump(c, -91, 35, 300), bump(c, -95, 39.5, 240)) + gauss(r) * 6, 3, 100);
    const resilience = clamp(18 + 0.42 * broadband - 0.85 * poverty + 1.4 * providers + 8 * (1 - rural) + gauss(r) * 4, 5, 98);

    // ---- investment
    const need = (shortage + poverty * 2.4 + (100 - childOpp) + housingBurden + hazard * 0.6 + (100 - broadband) * 1.5) / 6.2;
    const investPerCap = clamp(520 + 900 * (1 - rural) + 450 * suburb + 700 * clamp(core, 0, 1) + (ak ? 900 : 0) + gauss(r) * 160, 220, 3600);
    const investGap = clamp(100 * (0.75 * norm(need, 18, 52) - 0.45 * norm(investPerCap, 300, 2600) + 0.38) + gauss(r) * 4, 0, 100);

    // ---- relief (illustrative elevation, meters)
    const elev = clamp(120 + 2300 * bump(c, -106, 39.3, 430) + 1900 * bump(c, -110.5, 44, 330) + 1500 * bump(c, -113, 37.8, 330)
      + 1600 * bump(c, -118.9, 37.4, 170) + 1000 * bump(c, -121.6, 46, 170) + 1400 * bump(c, -116.5, 40.2, 380) + 750 * bump(c, -81, 37.6, 280)
      + 650 * bump(c, -83.4, 35.6, 140) + 320 * bump(c, -92.5, 36, 170) + (c.lon < -97 && c.lon > -105 && c.lat < 49 ? 1500 * norm(-c.lon, 97, 105) : 0)
      + (ak ? 700 : 0) + gauss(r) * 60, 0, 3400);

    // ---- per-year slopes
    const s = {
      share65: 0.26 + 0.2 * rural, poverty: -0.1 + (jobGrowth < 0 ? 0.2 : 0) + gauss(r) * 0.04,
      providers: 0.04 * (1 - rural) - 0.06 * rural, drive: 0.22 * rural ** 2 - 0.02, housingBurden: 0.1 + 0.42 * hc + 0.18 * sb,
      homeValue: 0.035 + 0.03 * hc + 0.02 * sb, childOpp: 0.15 * (1 - rural) - 0.05, earlyEd: 0.12, broadband: 0.35 + 1.25 * rural,
      jobGrowth: 0, income: 0.025, hazard: 0.28, resilience: 0.12, investGap: 0, investPerCap: 0.02,
      pop: (jobGrowth * 0.18 - 0.3 * rural + (share65 > 26 ? -0.2 : 0)) / 100,
    };

    const regionInfo = nearestRegion({ ...c, rural });
    list.push({
      fips: c.fips, name: c.name, state: STATES[st]?.[0] || '', st: STATES[st]?.[1] || '', lon: c.lon, lat: c.lat, area: c.area, bbox: c.bbox,
      region: regionInfo, rural,
      m: { density, share65, poverty, providers, drive, shortage, childOpp, earlyEd, broadband, housingBurden, homeValue, jobGrowth, income, hazard, resilience, investGap, investPerCap },
      s, elev, pop: density * c.area / 2.59,
    });
  });
  const byFips = new Map(list.map(c => [c.fips, c]));
  const domains = {};
  for (const id of Object.keys(METRICS)) domains[id] = quantiles(list.map(c => value(c, id, YEARS.now)), METRICS[id].log);
  return { counties: list, byFips, domains, facilities: buildFacilities(list) };
}

function nearestRegion(c) {
  let best = null, bd = Infinity;
  for (const r of REGIONS) { const d = km(c.lon, c.lat, r.lon, r.lat); if (d < bd) { bd = d; best = r; } }
  if (bd < 330) return { id: best.id, name: best.name };
  const st = STATES[c.fips.slice(0, 2)]?.[0] || 'America';
  const rural = c.rural > 0.55;
  return { id: `st-${c.fips.slice(0, 2)}-${rural ? 'r' : 'u'}`, name: rural ? `Rural ${st}` : `${st} towns and cities` };
}

function quantiles(vals, log) {
  vals = vals.filter(x => x != null && Number.isFinite(x));
  if (!vals.length) return { lo: 0, hi: 1, log: !!log };
  const v = vals.map(x => (log ? Math.log10(Math.max(x, 0.1)) : x)).sort((a, b) => a - b);
  const q = p => v[Math.floor(p * (v.length - 1))];
  return { lo: q(0.04), hi: q(0.96), log: !!log };
}

// Value of a metric for a county in a given year (2010–2030; >2024 is projection)
export function value(c, id, year = YEARS.now) {
  const base = c.m[id];
  if (base == null) return null; // real data can be missing for a county
  const dy = year - YEARS.now;
  if (!dy) return base;
  if (id === 'density') return base * (1 + c.s.pop) ** dy;
  if (id === 'homeValue' || id === 'income' || id === 'investPerCap') return base * (1 + c.s[id]) ** dy;
  const v = base + (c.s[id] || 0) * dy;
  if (id === 'broadband') return clamp(v, 30, 99.5);
  if (id === 'share65' || id === 'poverty' || id === 'housingBurden') return clamp(v, 2, 60);
  return Math.max(0, v);
}

export function population(c, year = YEARS.now) { return c.pop * (1 + c.s.pop) ** (year - YEARS.now); }

export function normalized(model, c, id, year) {
  const d = model.domains[id];
  const v = value(c, id, year);
  if (v == null) return 0;
  return clamp(((d.log ? Math.log10(Math.max(v, 0.1)) : v) - d.lo) / (d.hi - d.lo || 1), 0, 1);
}

// Synthetic facility points (hospitals, clinics, nursing, behavioral health)
export const FACILITY_TYPES = {
  hospital: { label: 'Hospital', color: [245, 240, 230] },
  clinic: { label: 'Primary care clinic', color: [95, 220, 211] },
  nursing: { label: 'Skilled nursing facility', color: [242, 176, 69] },
  behavioral: { label: 'Behavioral health center', color: [190, 160, 240] },
};
function buildFacilities(list) {
  const out = [];
  for (const c of list) {
    const r = rng('fac' + c.fips);
    const scale = Math.sqrt(c.area) / 111 * 0.35;
    const add = (type, n) => { for (let i = 0; i < n; i++) out.push({ type, fips: c.fips, lon: c.lon + (r() - 0.5) * scale * 2, lat: c.lat + (r() - 0.5) * scale * 1.4, id: `${c.fips}-${type}-${i}` }); };
    const p = c.pop, care = c.m.providers / 8;
    add('hospital', Math.min(22, Math.round(p / 160000 * care + (r() < 0.6 - c.rural * 0.35 ? 1 : 0))));
    add('clinic', Math.min(40, Math.round(p / 45000 * care + (r() < 0.7 ? 1 : 0))));
    add('nursing', Math.min(30, Math.round(p / 60000 + (r() < 0.5 ? 1 : 0))));
    add('behavioral', Math.min(18, Math.round(p / 120000 * care + (r() < 0.25 - c.rural * 0.15 ? 1 : 0))));
  }
  return out;
}

// Drive-time rings (15 / 30 / 60 minutes) — illustrative isochrones
export function driveTimeRings(c) {
  const speed = 0.55 + 0.6 * c.rural; // km per minute on typical roads
  const r = rng('iso' + c.fips);
  const phases = [r() * 6, r() * 6, r() * 6];
  return [60, 30, 15].map(minutes => {
    const ring = [];
    for (let i = 0; i <= 72; i++) {
      const a = (i % 72) / 72 * Math.PI * 2;
      const wobble = 1 + 0.18 * Math.sin(a * 3 + phases[0]) + 0.1 * Math.sin(a * 5 + phases[1]) + 0.07 * Math.sin(a * 9 + phases[2]);
      const rad = minutes * speed * wobble * (minutes === 60 ? 0.92 : 1);
      ring.push([c.lon + (rad / (111 * Math.cos(c.lat * Math.PI / 180))) * Math.cos(a), c.lat + (rad / 111) * Math.sin(a)]);
    }
    return { minutes, polygon: ring };
  });
}

// Neighborhood-scale points inside a county for the hexagon view (illustrative)
export function neighborhoodPoints(c, metric, year) {
  const r = rng('nb' + c.fips + metric);
  const n = 1400;
  const pts = [];
  const span = Math.sqrt(c.area) / 111 * 0.42;
  const hubs = Array.from({ length: 3 + Math.floor(r() * 3) }, () => [c.lon + (r() - 0.5) * span * 1.4, c.lat + (r() - 0.5) * span]);
  const v = value(c, metric, year);
  for (let i = 0; i < n; i++) {
    const h = hubs[Math.floor(r() * hubs.length)];
    const rad = Math.abs(gauss(r)) * span * 0.32;
    const a = r() * Math.PI * 2;
    pts.push({ position: [h[0] + Math.cos(a) * rad * 1.2, h[1] + Math.sin(a) * rad], weight: v * (0.6 + r() * 0.8) });
  }
  return pts;
}

export const DEMO_NOTICE = 'Illustrative demonstration data — modeled for interface design, not verified public statistics.';
export const seedRandom = hash01;

// Overlay real GeoAmCan healthcare layers (from /api/geo/health-layers) onto the model.
// Real metrics have no modeled trend, so the time slider holds them flat.
export function applyRealData(model, layers, facilities) {
  const rows = new Map(layers.rows.map(r => [r[0], r]));
  const col = Object.fromEntries(layers.columns.map((c, i) => [c, i + 1]));
  for (const c of model.counties) {
    const r = rows.get(c.fips);
    for (const id of layers.columns) { c.m[id] = r && r[col[id]] != null ? r[col[id]] : null; c.s[id] = 0; }
  }
  for (const [id, def] of Object.entries(layers.metrics)) {
    METRICS[id] = { ...(METRICS[id] || {}), ...def, real: true, vintage: layers.built_at };
    model.domains[id] = quantiles(model.counties.map(c => c.m[id]), METRICS[id].log);
  }
  const hc = TOPICS.find(t => t.id === 'healthcare');
  if (hc && !hc.metrics.includes('uninsured')) hc.metrics.push('uninsured');
  if (facilities?.rows?.length) {
    FACILITY_TYPES.clinic.label = 'Community health center (HRSA)';
    FACILITY_TYPES.nursing.label = 'Nursing home (CMS)';
    FACILITY_TYPES.hospital.label = 'Hospital (CMS)';
    model.facilities = facilities.rows.map(([type, lon, lat, fips, name], i) => ({ type, lon, lat, fips, name, id: `g${i}`, real: true }));
  }
  model.real = { snapshot: layers.snapshot, builtAt: layers.built_at, matched: model.counties.filter(c => rows.has(c.fips)).length };
}
