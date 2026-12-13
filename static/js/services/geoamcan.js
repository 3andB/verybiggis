// GeoAmCan service interface.
// DemoGeoAmCan: local geography + illustrative model (used now).
// LiveGeoAmCan: the same interface backed by Flask endpoints (next phase).
//
// Suggested Flask routes for the live adapter:
//   GET  /api/geo/boundaries?level=county          → TopoJSON (cached)
//   GET  /api/geo/indicators?metric=&year=         → [{fips, value}]
//   GET  /api/geo/community/<fips>                 → profile payload (see buildProfile)
//   GET  /api/geo/search?q=                        → [{fips, name, st, lon, lat}]
//   GET  /api/geo/facilities?bbox=&types=          → [{id, type, lon, lat}]

import { CONFIG } from './config.js';
import { api } from './http.js';
import { fetchWithProgress, buildGeography } from '../lib/geo.js';
import { buildModel, value, population, YEARS, applyRealData } from '../data/model.js';
import { METRICS } from '../data/topics.js';
import { STATES } from '../data/geography.js';

class DemoGeoAmCan {
  constructor() { this.geo = null; this.model = null; }
  async init(onProgress) {
    // Start the live-data requests now so they download alongside the county shapes, not after them.
    const live = CONFIG.realData ? Promise.all([api('/geo/health-layers'), api('/geo/facilities').catch(() => null)]) : null;
    live?.catch(() => {});
    const topo = await fetchWithProgress(CONFIG.dataUrl, onProgress);
    this.geo = buildGeography(topo);
    this.model = buildModel(this.geo.counties);
    if (live) {
      try {
        const [layers, facilities] = await live;
        applyRealData(this.model, layers, facilities);
      } catch (err) {
        console.warn('Real healthcare layers unavailable; showing illustrative data.', err); // eslint-disable-line no-console
      }
    }
    return this;
  }
  search(q) {
    q = q.trim().toLowerCase();
    if (q.length < 2) return [];
    const out = [];
    for (const [fips, [name, ab]] of Object.entries(STATES)) {
      if (name.toLowerCase().startsWith(q) || ab.toLowerCase() === q) out.push({ kind: 'state', fips, name, sub: 'State' });
    }
    for (const c of this.model.counties) {
      const n = c.name.toLowerCase();
      if (n.startsWith(q) || `${n}, ${c.st.toLowerCase()}`.startsWith(q)) out.push({ kind: 'county', fips: c.fips, name: `${c.name}, ${c.st}`, sub: c.region.name });
      if (out.length > 9) break;
    }
    return out.slice(0, 8);
  }
  stateBounds(stFips) {
    const f = this.geo.statesFC.features.find(x => x.id === stFips);
    if (!f) return null;
    const b = d3.geoBounds(f); // eslint-disable-line no-undef
    return stFips === '02' ? [[-170, 52], [-140, 71]] : [b[0], b[1]];
  }
  profile(fips) { return buildProfile(this.model, fips); }
}

class LiveGeoAmCan extends DemoGeoAmCan {
  // Boundaries still load locally for speed; indicators and profiles come from Flask.
  async profile(fips) { return api(`/geo/community/${encodeURIComponent(fips)}`); }
  async searchRemote(q) { return api(`/geo/search?q=${encodeURIComponent(q)}`); }
}

export const geoamcan = CONFIG.mode === 'live' ? new LiveGeoAmCan() : new DemoGeoAmCan();

// Community profile payload — the shape the Flask endpoint should return.
export function buildProfile(model, fips) {
  const c = model.byFips.get(fips);
  if (!c) return null;
  const years = []; for (let y = YEARS.start; y <= YEARS.end; y++) years.push(y);
  const series = id => years.map(y => ({ year: y, value: value(c, id, y), projected: y > YEARS.now }));
  const nat = id => median(model.counties.map(x => value(x, id)));
  const cmp = id => ({ id, label: METRICS[id].label, short: METRICS[id].short, value: value(c, id), national: nat(id), sense: METRICS[id].sense });
  const strengths = [];
  if (c.m.broadband > 86) strengths.push('Most households are connected to high-speed internet, which supports telehealth, remote work and learning.');
  if (c.m.jobGrowth > 3) strengths.push('Employment has been growing, bringing new opportunities for residents and young families.');
  if (c.m.childOpp > 62) strengths.push('Children here benefit from comparatively strong neighborhood conditions for learning and health.');
  if (c.m.housingBurden < 38) strengths.push('Housing remains more attainable than in much of the country.');
  if (c.m.hazard < 30) strengths.push('Exposure to major climate hazards is relatively low.');
  if (c.m.providers > 9) strengths.push('Clinician supply is above the national middle, a foundation for local care.');
  if (c.rural > 0.6) strengths.push('Open land, agricultural heritage and close-knit civic institutions are durable community assets.');
  if (strengths.length < 2) strengths.push('Local institutions — schools, congregations, volunteer services — anchor community life.');
  const needs = [];
  if (c.m.drive > 35) needs.push({ title: 'Distance to emergency care', text: `A typical drive to emergency care is about ${Math.round(c.m.drive)} minutes in this model, well beyond the national middle.` });
  if (c.m.providers < 5) needs.push({ title: 'Primary care capacity', text: 'Clinician supply per resident is low, which can mean long waits and travel for routine care.' });
  if (value(c, 'share65', 2030) > 26) needs.push({ title: 'Support for older residents', text: 'More than a quarter of residents are projected to be 65+ by 2030, raising demand for home care, nursing and transportation.' });
  if (c.m.housingBurden > 46) needs.push({ title: 'Housing affordability', text: 'Close to half of renter households spend 30% or more of income on housing.' });
  if (c.m.earlyEd < 25) needs.push({ title: 'Child care availability', text: 'There are few licensed child-care seats for young children, which can keep parents from working.' });
  if (c.m.broadband < 78) needs.push({ title: 'Home connectivity', text: 'A notable share of households lack high-speed internet at home.' });
  if (c.m.hazard > 60 && c.m.resilience < 50) needs.push({ title: 'Disaster preparedness', text: 'High hazard exposure meets limited recovery capacity, making preparation especially valuable.' });
  if (!needs.length) needs.push({ title: 'Keeping pace with growth', text: 'Conditions are near or better than the national middle; the main need is sustaining services as the community changes.' });
  const facilities = model.facilities.filter(f => f.fips === fips);
  const count = t => facilities.filter(f => f.type === t).length;
  return {
    fips, name: c.name, state: c.state, st: c.st, region: c.region.name, rural: c.rural,
    lon: c.lon, lat: c.lat, bbox: c.bbox,
    population: population(c), population2030: population(c, 2030), areaSqMi: c.area / 2.59, density: c.m.density,
    overview: overview(c),
    series: { population: years.map(y => ({ year: y, value: population(c, y), projected: y > YEARS.now })), share65: series('share65'), housingBurden: series('housingBurden'), broadband: series('broadband'), poverty: series('poverty') },
    health: [cmp('drive'), cmp('providers'), cmp('shortage')],
    economy: [cmp('income'), cmp('poverty'), cmp('jobGrowth')],
    housing: [cmp('housingBurden'), cmp('homeValue')],
    education: [cmp('childOpp'), cmp('earlyEd'), cmp('broadband')],
    resilience: [cmp('hazard'), cmp('resilience')],
    facilities: { hospital: count('hospital'), clinic: count('clinic'), nursing: count('nursing'), behavioral: count('behavioral') },
    strengths: strengths.slice(0, 3), needs: needs.slice(0, 4),
    evidence: [
      'American Community Survey, 5-year (U.S. Census Bureau) — population, income, housing',
      'Provider of Services files (CMS) and HRSA workforce data — facilities and clinicians',
      'GeoAmCan road-network routing — drive times',
      'FCC National Broadband Map; FEMA National Risk Index',
    ],
  };
}

function overview(c) {
  const kind = c.rural > 0.7 ? 'a rural county' : c.rural > 0.4 ? 'a small-town county' : c.rural > 0.15 ? 'a suburban county' : 'an urban county';
  const growth = c.s.pop > 0.006 ? 'growing steadily' : c.s.pop > 0 ? 'holding roughly steady' : 'gradually losing population';
  const where = c.region.id.startsWith('st-') ? `in ${c.rural > 0.55 ? 'rural ' : ''}${c.state}` : `in ${c.state}, part of the ${c.region.name} region`;
  return `${c.name} is ${kind} ${where}. In this illustrative model it is ${growth}, with about ${Math.round(c.m.share65)}% of residents aged 65 or older.`;
}
function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
