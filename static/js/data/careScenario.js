// "Where America Needs Care" — HYPOTHETICAL investment scenario.
// Costs, reach and weights below are planning assumptions for demonstration,
// not estimates from any agency. They are shown to users in the Assumptions panel.

import { value, population } from './model.js';
import { norm, km } from '../lib/util.js';

export const FACTORS = [
  { id: 'density', label: 'Population density', hint: 'Reach more people per site' },
  { id: 'aging', label: 'Aging population', hint: 'Share of residents 65+' },
  { id: 'facilities', label: 'Existing facilities', hint: 'Fewer clinicians raises priority' },
  { id: 'rural', label: 'Rural communities', hint: 'Prioritize low-density counties' },
  { id: 'poverty', label: 'Poverty', hint: 'Residents below the poverty line' },
  { id: 'transport', label: 'Transportation access', hint: 'Long drives to care raise priority' },
  { id: 'shortage', label: 'Healthcare shortages', hint: 'Combined access-gap index' },
];

export const CATEGORIES = [
  { id: 'primary', label: 'Primary care', short: 'Primary', color: [95, 220, 211], cost: 6e6, reach: 9000, unit: 'community clinic',
    reachLabel: 'patients served each year', weights: { shortage: 0.25, poverty: 0.2, transport: 0.2, facilities: 0.2, density: 0.15 } },
  { id: 'nursing', label: 'Skilled nursing', short: 'Nursing', color: [242, 176, 69], cost: 30e6, reach: 420, unit: '120-bed facility',
    reachLabel: 'residents and rehab patients each year', weights: { aging: 0.4, facilities: 0.2, transport: 0.15, rural: 0.1, density: 0.15 } },
  { id: 'behavioral', label: 'Outpatient behavioral health', short: 'Behavioral', color: [196, 168, 245], cost: 4.5e6, reach: 2600, unit: 'outpatient center',
    reachLabel: 'people in care each year', weights: { poverty: 0.25, facilities: 0.25, density: 0.2, shortage: 0.2, rural: 0.1 } },
  { id: 'rural', label: 'Rural healthcare', short: 'Rural hub', color: [245, 240, 230], cost: 15e6, reach: 16000, unit: 'rural health hub with telehealth',
    reachLabel: 'residents within the hub’s service area', weights: { rural: 0.3, transport: 0.3, aging: 0.15, poverty: 0.15, shortage: 0.1 } },
];

export const PRESETS = [
  { id: 'balanced', label: 'Balanced', mult: { density: 1, aging: 1, facilities: 1, rural: 1, poverty: 1, transport: 1, shortage: 1 } },
  { id: 'reach', label: 'Reach the most people', mult: { density: 2, aging: 0.8, facilities: 1, rural: 0.2, poverty: 1, transport: 0.6, shortage: 1 } },
  { id: 'distance', label: 'Close distance gaps', mult: { density: 0.3, aging: 1, facilities: 1.2, rural: 1.8, poverty: 0.8, transport: 2, shortage: 1.2 } },
  { id: 'equity', label: 'Lead with equity', mult: { density: 0.8, aging: 0.8, facilities: 1.2, rural: 1, poverty: 2, transport: 1, shortage: 1.6 } },
];

export function factorValues(model, c) {
  return {
    density: norm(Math.log10(Math.max(c.m.density, 0.5)), 0.3, 3.2),
    aging: norm(value(c, 'share65', 2030), 14, 34),
    facilities: 1 - norm(c.m.providers, 2, 14),
    rural: c.rural,
    poverty: norm(c.m.poverty, 6, 32),
    transport: norm(c.m.drive, 8, 75),
    shortage: c.m.shortage / 100,
  };
}

export function needScore(model, c, mult) {
  const f = factorValues(model, c);
  let s = 0, w = 0;
  for (const k of Object.keys(f)) { s += f[k] * mult[k]; w += mult[k]; }
  return w ? s / w : 0;
}

// Allocate a budget across selected categories → list of hypothetical sites
export function runScenario(model, { budget, categories, mult, shares }) {
  const sel = CATEGORIES.filter(c => categories.includes(c.id));
  const sites = [];
  const totalShare = sel.reduce((s, c) => s + (shares?.[c.id] ?? 1), 0) || 1;
  const fv = new Map(model.counties.map(c => [c.fips, factorValues(model, c)]));
  for (const cat of sel) {
    const alloc = budget * (shares?.[cat.id] ?? 1) / totalShare;
    const n = Math.floor(alloc / cat.cost);
    if (!n) continue;
    const ranked = model.counties.filter(c => !/^(02|15)/.test(c.fips)).map(c => {
      const f = fv.get(c.fips);
      let s = 0, w = 0;
      for (const [k, wt] of Object.entries(cat.weights)) { s += f[k] * wt * mult[k]; w += wt * mult[k]; }
      // ensure each site serves a meaningful population
      const reachable = Math.min(1, population(c) / (cat.id === 'nursing' ? 15000 : 9000));
      return { c, s: (w ? s / w : 0) * (0.55 + 0.45 * reachable) };
    }).sort((a, b) => b.s - a.s);
    const chosen = [];
    const spacing = cat.id === 'primary' || cat.id === 'behavioral' ? 55 : 90;
    for (const r of ranked) {
      if (chosen.length >= n) break;
      if (chosen.some(x => km(x.c.lon, x.c.lat, r.c.lon, r.c.lat) < spacing)) continue;
      chosen.push(r);
    }
    for (const r of chosen) {
      sites.push({
        key: `${cat.id}:${r.c.fips}`, cat: cat.id, fips: r.c.fips, name: r.c.name, st: r.c.st, region: r.c.region.name,
        lon: r.c.lon, lat: r.c.lat, score: r.s, cost: cat.cost,
        reach: Math.round(Math.min(cat.reach, population(r.c) * (cat.id === 'nursing' ? 0.03 : 0.6))),
      });
    }
  }
  sites.sort((a, b) => b.score - a.score);
  const spent = sites.reduce((s, x) => s + x.cost, 0);
  const reach = sites.reduce((s, x) => s + x.reach, 0);
  const counties = new Set(sites.map(s => s.fips)).size;
  const byRegion = {};
  for (const s of sites) byRegion[s.region] = (byRegion[s.region] || 0) + 1;
  return { sites, spent, reach, counties, byRegion };
}

export const ASSUMPTIONS = [
  'This demonstration scenario covers the contiguous United States; Alaska and Hawaiʻi can be explored in the workspace.',
  'All costs, reach figures and scores are hypothetical planning assumptions for this demonstration.',
  'The budget is divided across the selected categories in proportion to the allocation shares.',
  'Each county can receive at most one site per category, and sites of the same type are kept apart (55–90 km) to avoid clustering.',
  'A county’s priority is a weighted blend of the seven factors; your priority sliders multiply the category weights.',
  'Reach is capped by the county’s modeled population, so small counties cannot be credited with more people than live there.',
  'Underlying county indicators are illustrative and modeled from geography, not verified statistics.',
];
