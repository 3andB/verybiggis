// deck.gl layer factories. Each returns a configured layer from app data.
/* global deck, d3 */
import { value, normalized, population, FACILITY_TYPES } from '../../data/model.js';
import { METRICS, RAMPS } from '../../data/topics.js';
import { ramp, clamp } from '../../lib/util.js';
import { STATES, METROS, CAPITALS } from '../../data/geography.js';
import { bivarColor } from './bivariate.js';

// No attribute transitions on counties: deck.gl blends colours per vertex, and when the vertex layout changes
// mid-transition (3D on/off, new data) colours smear across neighbouring counties. animateReveal animates changes instead.

// Sorted county values of a layer for one year (cached on the model).
export function sortedValues(model, metric, year) {
  const key = `_q_${metric}_${year}`;
  if (!model[key]) model[key] = model.counties.map(c => value(c, metric, year)).filter(v => v != null).sort((a, b) => a - b);
  return model[key];
}
// Colour by rank (quantiles): every shade of the ramp covers the same number of counties, so the national map
// shows real contrast instead of one colour with a few bright outliers. Column heights stay proportional to the value.
// fips → rank (0-1) for a layer and year, built once: repaints become a Map lookup per county.
export function rankMap(model, metric, year) {
  const key = `_r_${metric}_${year}`;
  if (!model[key]) {
    const m = new Map();
    for (const c of model.counties) { const v = value(c, metric, year); if (v != null) m.set(c.fips, rankOf(model, metric, year, v)); }
    model[key] = m;
  }
  return model[key];
}
export function rankOf(model, metric, year, v) {
  const arr = sortedValues(model, metric, year);
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
  let top = lo; while (top < arr.length && arr[top] === v) top++;
  return arr.length > 1 ? ((lo + top - 1) / 2) / (arr.length - 1) : 0.5;
}
export function metricColor(model, metric, year) {
  const r = RAMPS[METRICS[metric].ramp];
  const ranks = rankMap(model, metric, year);
  return c => {
    const t = ranks.get(c.fips);
    if (t == null) return [44, 53, 68, 255]; // no data for this county (opaque: see-through 3D walls flicker)
    const col = ramp(r, t);
    const lift = t > 0.85 ? (t - 0.85) / 0.15 * 0.18 : 0;   // the top of every ramp a little brighter
    return [Math.min(255, col[0] * (1 + lift)), Math.min(255, col[1] * (1 + lift)), Math.min(255, col[2] * (1 + lift)), 255];
  };
}

export function countyLayer({ geo, model, metric, year, extrude, highlights, selected, compare, dimOthers, focusState, bivar, reveal = 1, id = 'counties', elevationScale = 1, fade = 1, shade = 1 }) {
  const base = bivar ? bivarColor(model, bivar.x, bivar.y, year) : metricColor(model, metric, year);
  // "Data shading opacity": flat shading really is see-through; 3D columns stay solid (translucent walls look broken)
  // and are instead blended toward the land colour, which reads as the same fade.
  const LAND = [19, 38, 63];
  const k = extrude ? shade : 1;
  const color = k >= 1 ? base : c => { const col = base(c); return [LAND[0] + (col[0] - LAND[0]) * k, LAND[1] + (col[1] - LAND[1]) * k, LAND[2] + (col[2] - LAND[2]) * k, col[3]]; };
  const hl = highlights?.length ? new Set(highlights) : null;
  return new deck.GeoJsonLayer({
    id: `${id}-${extrude ? '3d' : '2d'}`, data: geo.countiesFC, pickable: true, stroked: false, filled: true, extruded: !!extrude, wireframe: false,
    autoHighlight: true, highlightColor: extrude ? [255, 236, 205, 255] : [245, 240, 230, 90],
    opacity: extrude ? 1 : fade * shade,
    getFillColor: f => {
      const c = model.byFips.get(f.id); if (!c) return [0, 0, 0, 0];
      const col = color(c);
      // State View: counties outside the chosen state recede to a quiet backdrop.
      if (focusState && !f.id.startsWith(focusState)) return extrude ? [22, 32, 48, 255] : [col[0] * 0.3, col[1] * 0.3, col[2] * 0.36, 70];
      if (f.id === selected) return [242, 176, 69, 255];
      // In 3D every colour is opaque: translucent columns show each other's side walls and shimmer as the camera moves.
      if (reveal < 1 && normalized(model, c, bivar ? bivar.x : metric, year) > reveal) return extrude ? [20, 26, 37, 255] : [24, 30, 42, 110]; // not yet revealed
      if (f.id === compare) return [95, 220, 211, 255];
      if (hl && !hl.has(f.id)) return extrude ? [col[0] * 0.38, col[1] * 0.38, col[2] * 0.44, 255] : [col[0] * 0.45, col[1] * 0.45, col[2] * 0.5, dimOthers ? 120 : 170];
      return [col[0], col[1], col[2], extrude ? 255 : 215];
    },
    getElevation: f => {
      const c = model.byFips.get(f.id); if (!c) return 0;
      const t = normalized(model, c, metric, year);
      if (hl && !hl.has(f.id)) return 0;   // only the counties a finding is about rise; the rest lie flat
      return 800 + Math.min(t, 0.92) ** 1.1 * 65000;   // gentle relief, capped: outliers don't hide neighbours
    },
    elevationScale,
    material: { ambient: 0.5, diffuse: 0.7, shininess: 40, specularColor: [110, 140, 150] },
    updateTriggers: { getFillColor: [metric, year, highlights, selected, compare, dimOthers, focusState, bivar?.x, bivar?.y, reveal, !!extrude, k], getElevation: [metric, year, highlights] },
  });
}

// ---- Pulsing highlight: built once per set of counties, then animated by changing uniforms only (cheap per frame).
export const RADAR = [110, 225, 255, 255];
// Always drawn over the map (deck.gl 9 uses depthCompare; depthTest is the older WebGL name).
const ON_TOP = { depthTest: false, depthCompare: 'always', depthWriteEnabled: false };
export function makePulse({ geo, model, fips }) {
  const set = new Set(fips.filter(Boolean));
  const feats = geo.countiesFC.features.filter(f => set.has(f.id));
  if (!feats.length) return null;
  const few = feats.length <= 12;
  // Radar rings on every county of a small finding, or on the 8 most-populous counties of a large one.
  const all = feats.map(f => model.byFips.get(f.id)).filter(Boolean);
  const pts = few ? all : [...all].sort((a, b) => (b.pop || 0) - (a.pop || 0)).slice(0, 8);
  const names = [];   // county names are drawn by highlightLabels (whether or not the pulse is on)
  const fill = { data: feats, filled: true, stroked: false, getFillColor: [255, 190, 80, 255], parameters: ON_TOP };
  const line = { data: feats, filled: false, stroked: true, lineWidthUnits: 'pixels', getLineWidth: feats.length > 40 ? 1.2 : 2.4,
    getLineColor: [255, 214, 130, 255], parameters: ON_TOP };
  const label = names.length ? labelLayer({ items: names, id: 'pulse-labels', size: 15, color: [255, 236, 200, 255] }) : null;
  const PERIOD = 2400;
  return t => {
    const p = (Math.sin((t / PERIOD) * Math.PI * 2) + 1) / 2; // 0..1 breathing
    const out = [
      new deck.GeoJsonLayer({ id: 'pulse-glow', ...fill, opacity: (few ? 0.18 : 0.1) + p * (few ? 0.34 : 0.18) }),
      new deck.GeoJsonLayer({ id: 'pulse-line', ...line, lineWidthScale: 1 + p * 1.2, opacity: 0.65 + p * 0.35 }),
    ];
    if (pts.length) {
      for (let k = 0; k < 3; k++) {   // radar: three cyan rings, a third of a cycle apart, reaching ~140 px
        const r = ((t / (PERIOD * 1.4)) + k / 3) % 1;
        out.push(new deck.ScatterplotLayer({ id: `pulse-ring-${k}`, data: pts, getPosition: c => [c.lon, c.lat, 3000], radiusUnits: 'pixels', billboard: true,
          getRadius: 1, radiusScale: 10 + r * 130, filled: false, stroked: true, lineWidthUnits: 'pixels', getLineWidth: 2.6 - r * 1.2,
          getLineColor: RADAR, opacity: Math.pow(1 - r, 0.7) * 0.95, parameters: ON_TOP }));
      }
    }
    if (label) out.push(label);
    return out;
  };
}

const outlineCache = new Map();
// Names of the counties a finding is about: every county when there are up to 12, else the 8 most populous.
export function countyName(c) { return `${c.name}${/county|parish|borough|city|census area|municipio|municipality/i.test(c.name) ? '' : ' County'}, ${c.st}`; }
// Finding labels: cached per highlighted set, so camera moves never hand deck.gl "new" text (that made them flicker).
const findingLabelCache = { key: null, items: [], dots: [] };
export function highlightLabels({ model, fips }) {
  const key = fips.join(',');
  if (findingLabelCache.key !== key) {
    const cs = fips.map(f => model.byFips.get(f)).filter(Boolean);
    // Largest counties first; skip any whose centre is too close to a label already placed (clusters stay legible).
    const lons = cs.map(c => c.lon), lats = cs.map(c => c.lat);
    const span = cs.length ? Math.hypot(Math.max(...lons) - Math.min(...lons), Math.max(...lats) - Math.min(...lats)) : 0;
    const minGap = Math.max(0.45, span / 8);
    const pick = [];
    for (const c of [...cs].sort((a, b) => (b.pop || 0) - (a.pop || 0))) {
      if (pick.length >= (cs.length <= 12 ? 10 : 7)) break;
      if (pick.every(p => Math.hypot(p.lon - c.lon, (p.lat - c.lat) * 1.3) > minGap)) pick.push(c);
    }
    findingLabelCache.key = key;
    findingLabelCache.dots = pick.map(c => [c.lon, c.lat, 3000]);
    findingLabelCache.items = pick.map(c => ({ position: [c.lon, c.lat, 3000], text: countyName(c) }));
  }
  const { items, dots } = findingLabelCache;
  if (!items.length) return [];
  return [
    new deck.ScatterplotLayer({ id: 'finding-label-dots', data: dots, getPosition: d => d, radiusUnits: 'pixels', getRadius: 3.5,
      stroked: true, getFillColor: [255, 200, 100, 255], getLineColor: [6, 14, 28, 255], lineWidthUnits: 'pixels', getLineWidth: 1.5, parameters: ON_TOP }),
    new deck.TextLayer({
      id: 'finding-labels', data: items, getPosition: d => d.position, getText: d => d.text,
      getSize: items.length > 6 ? 13 : 14, sizeUnits: 'pixels', getColor: [255, 250, 240, 255],
      fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 600, fontSettings: LABEL_FONT, characterSet: LABEL_CHARS,
      background: true, getBackgroundColor: [6, 14, 28, 220], backgroundPadding: [7, 4, 7, 4],
      getBorderColor: [242, 176, 69, 200], getBorderWidth: 1,
      getTextAnchor: 'middle', getAlignmentBaseline: 'bottom', getPixelOffset: [0, -10], parameters: ON_TOP, billboard: true,
    }),
  ];
}

export function outlineLayer({ geo, fips, color = [242, 176, 69], width = 2.2, id = 'outline' }) {
  const key = fips.filter(Boolean).join(',');
  let data = outlineCache.get(id);
  if (!data || data.key !== key) {   // same array while the same counties are outlined
    const set = new Set(fips.filter(Boolean));
    data = Object.assign(set.size ? geo.countiesFC.features.filter(f => set.has(f.id)) : [], { key });
    outlineCache.set(id, data);
  }
  return new deck.GeoJsonLayer({
    id, data, stroked: true, filled: false, lineWidthUnits: 'pixels', getLineWidth: width, getLineColor: [...color, 255],
    parameters: ON_TOP, updateTriggers: { getLineColor: color },
  });
}


// State View: a golden highlight around the state being studied: a soft glow under a crisp gold line.
const stateCache = { fips: null, data: [] };
export function stateOutlineLayer({ geo, fips }) {
  if (stateCache.fips !== fips) Object.assign(stateCache, { fips, data: geo.statesFC.features.filter(f => f.id === fips) });
  const data = stateCache.data;
  const line = (id, width, color) => new deck.GeoJsonLayer({
    id, data, stroked: true, filled: false, lineWidthUnits: 'pixels', getLineWidth: width,
    getLineColor: color, lineJointRounded: true, lineCapRounded: true, parameters: ON_TOP,
  });
  return [line('state-glow', 12, [255, 196, 87, 60]), line('state-glow-2', 6, [255, 200, 96, 110]), line('state-outline', 2.4, [255, 210, 120, 255])];
}

export function heatLayer({ model, year, metric }) {
  const key = `_heat_${metric}_${year}`;   // same array while the layer and year are unchanged: no re-aggregation
  const data = model[key] || (model[key] = model.counties.map(c => ({ position: [c.lon, c.lat], weight: population(c, year) * (metric && metric !== 'density' ? 0.4 + normalized(model, c, metric, year) : 1) })));
  return new deck.HeatmapLayer({
    // Drawn last and never depth-tested, so it glows over the 3D columns instead of hiding beneath them; semi-transparent.
    id: 'heat', data, getPosition: d => d.position, getWeight: d => d.weight, radiusPixels: 60, intensity: 2.2, threshold: 0.025, opacity: 0.62,
    parameters: { depthTest: false, depthCompare: 'always', depthWriteEnabled: false, depthMask: false },
    colorRange: [[255, 90, 60, 0], [255, 100, 70, 110], [255, 140, 70, 170], [255, 185, 90, 215], [255, 225, 150, 240], [255, 252, 230, 255]],
    aggregation: 'SUM', updateTriggers: { getWeight: [year, metric] },
  });
}

export function facilityLayer({ model, types, bbox, radius = 1 }) {
  const fk = `_fac_${types.join(',')}`;
  let data = model[fk] && model[fk].src === model.facilities ? model[fk].rows : (model[fk] = { src: model.facilities, rows: model.facilities.filter(f => types.includes(f.type)) }).rows;
  if (bbox) data = data.filter(f => f.lon > bbox[0] && f.lon < bbox[2] && f.lat > bbox[1] && f.lat < bbox[3]);
  return new deck.ScatterplotLayer({
    id: 'facilities', data, pickable: true, radiusUnits: 'pixels', getRadius: d => (d.type === 'hospital' ? 3.6 : 2.4) * radius,
    getPosition: d => [d.lon, d.lat], getFillColor: d => [...FACILITY_TYPES[d.type].color, 235], stroked: true,
    getLineColor: [255, 255, 255, 170], lineWidthUnits: 'pixels', getLineWidth: 0.9, parameters: ON_TOP,
    updateTriggers: { getRadius: radius },
  });
}

// One fixed character set: the glyph atlas is built once and never rebuilt mid-animation ('auto' could rebuild it).
export const LABEL_CHARS = (() => { let c = ''; for (let i = 32; i < 127; i++) c += String.fromCharCode(i); return c + 'ÁÉÍÓÚÑÜáéíóúñüāēīōūʻ’–—·×'; })();
export const LABEL_FONT = { sdf: true, fontSize: 64, buffer: 8 };
export function labelLayer({ items, id = 'labels', size = 13, color = [245, 240, 230, 235] }) {
  return new deck.TextLayer({
    id, data: items, getPosition: d => d.position, getText: d => d.text, getSize: size, sizeUnits: 'pixels',
    getColor: color, fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 600, outlineWidth: 3, outlineColor: [5, 11, 22, 230],
    fontSettings: LABEL_FONT, characterSet: LABEL_CHARS, getTextAnchor: 'middle', getAlignmentBaseline: 'center',
    getPixelOffset: d => d.offset || [0, 0], parameters: ON_TOP, billboard: true,
  });
}

export function sitesLayer({ sites, categories, budgetKey, pulse = 0, fresh }) {
  const colors = Object.fromEntries(categories.map(c => [c.id, c.color]));
  return [
    new deck.ColumnLayer({
      id: 'sites', data: sites, diskResolution: 18, radius: 20000, extruded: true, pickable: true,
      getPosition: d => [d.lon, d.lat], getFillColor: d => [...colors[d.cat], 245], getElevation: d => 40000 + d.score * 260000,
      material: { ambient: 0.7, diffuse: 0.6, shininess: 40 }, transitions: { getElevation: { duration: 900, enter: () => [0] } },
      updateTriggers: { getElevation: budgetKey },
    }),
    new deck.ScatterplotLayer({
      id: 'site-rings', data: sites.filter(s => fresh?.has(s.key)), getPosition: d => [d.lon, d.lat], radiusUnits: 'pixels',
      getRadius: 6 + pulse * 22, filled: false, stroked: true, lineWidthUnits: 'pixels', getLineWidth: 2,
      getLineColor: d => [...colors[d.cat], Math.round(255 * (1 - pulse))], parameters: ON_TOP, updateTriggers: { getRadius: pulse, getLineColor: pulse },
    }),
  ];
}

export function valueOf(model, fips, metric, year) { const c = model.byFips.get(fips); return c ? value(c, metric, year) : null; }

// Map dressing: state names (and major cities when zoomed in), drawn above the columns.
let stateLabelCache = null;
const METROS_ALL = METROS.filter(m => m[3] >= 0.2), METROS_BIG = METROS.filter(m => m[3] >= 1);
// Cities inside one state (State View hides neighbours' cities, e.g. Salt Lake City over Idaho).
const inStateCache = new Map();
function citiesIn(geo, fips) {
  if (!inStateCache.has(fips)) {
    const f = geo.statesFC.features.find(x => x.id === fips);
    inStateCache.set(fips, f ? METROS.filter(m => d3.geoContains(f, [m[1], m[2]])) : []);
  }
  return inStateCache.get(fips);
}
// Capitals sit at ground level (z = 0) so a tilted camera never pulls the pin away from the city.
const CAPITAL_LIST = Object.entries(CAPITALS).map(([fips, c]) => ({ fips, name: c[0], p: [c[1], c[2], 0] }));
export function placeLabels({ geo, zoom, stateFips = null }) {
  if (!stateLabelCache) {
    stateLabelCache = geo.statesFC.features.filter(f => STATES[f.id]).map(f => {
      const c = d3.geoCentroid(f);
      const small = ['09', '10', '11', '24', '25', '33', '34', '44', '50'].includes(f.id);
      return { position: [c[0], c[1], 210000], text: small ? STATES[f.id][1] : STATES[f.id][0].toUpperCase(), small };
    }).filter(d => d.position[0] > -126 || zoom > 4);
  }
  const out = [new deck.TextLayer({
    id: 'state-labels', data: stateLabelCache, getPosition: d => d.position, getText: d => d.text,
    getSize: d => (d.small ? 9 : 10.5) * Math.min(1.8, Math.max(1, zoom / 3.6)), sizeUnits: 'pixels', characterSet: LABEL_CHARS,
    getColor: [245, 240, 230, zoom > 6.5 ? 0 : 150], fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 600,
    fontSettings: LABEL_FONT, outlineWidth: 4, outlineColor: [6, 14, 28, 220],
    getTextAnchor: 'middle', getAlignmentBaseline: 'center', parameters: ON_TOP, billboard: true,
    updateTriggers: { getSize: zoom, getColor: zoom },
  })];
  const cities = stateFips ? citiesIn(geo, stateFips).filter(m => zoom > 6 || m[3] >= 0.2)
    : (zoom > 6 ? METROS_ALL : METROS_BIG);
  const caps = stateFips ? CAPITAL_LIST.filter(c => c.fips === stateFips) : zoom >= 4.6 ? CAPITAL_LIST : [];
  const capCities = new Set(caps.map(c => c.name));
  if (caps.length) {
    out.push(new deck.TextLayer({
      id: 'capital-pins', data: caps, getPosition: c => c.p, getText: () => '★', getSize: 15, sizeUnits: 'pixels', characterSet: LABEL_CHARS + '★',
      getColor: [242, 176, 69, 255], fontFamily: 'system-ui, sans-serif', outlineWidth: 3, outlineColor: [6, 14, 28, 240],
      getTextAnchor: 'middle', getAlignmentBaseline: 'center', parameters: ON_TOP, billboard: true,
    }), new deck.TextLayer({
      id: 'capital-labels', data: caps, getPosition: c => c.p, getText: c => c.name, getSize: 12.5, sizeUnits: 'pixels', characterSet: LABEL_CHARS,
      getColor: [255, 226, 160, 240], fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 700, fontSettings: LABEL_FONT,
      outlineWidth: 4, outlineColor: [6, 14, 28, 235], getPixelOffset: [0, -15], parameters: ON_TOP, billboard: true,
    }));
  }
  const plain = cities.filter(m => !capCities.has(m[0]));   // a capital is drawn once, as the star
  if (zoom >= 4.6 && plain.length) {
    out.push(new deck.TextLayer({
      id: 'city-labels', data: plain, getPosition: m => [m[1], m[2], 0],
      getText: m => m[0].split(/[-–,]/)[0], getSize: 11, sizeUnits: 'pixels', characterSet: LABEL_CHARS, getColor: [252, 236, 200, 215],
      fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 500, fontSettings: LABEL_FONT,
      outlineWidth: 4, outlineColor: [6, 14, 28, 230], getPixelOffset: [0, -10], parameters: ON_TOP, billboard: true,
      updateTriggers: { getText: [zoom, stateFips] },
    }), new deck.ScatterplotLayer({
      id: 'city-dots', data: plain, getPosition: m => [m[1], m[2], 0], getRadius: 2.6,
      radiusUnits: 'pixels', getFillColor: [252, 236, 200, 230], parameters: ON_TOP,
    }));
  }
  return out;
}

// Energy overlay: one glowing column per power plant, height by MW, colour by technology.
export const TECH_COLORS = {
  solar: [242, 176, 69], wind: [95, 220, 211], hydro: [90, 150, 235], pumped_storage: [90, 150, 235], nuclear: [170, 130, 230],
  battery: [120, 220, 120], other_storage: [120, 220, 120], natural_gas: [170, 178, 190], petroleum: [200, 120, 90],
  coal: [140, 100, 80], biomass: [150, 190, 90], geothermal: [235, 110, 90], other: [200, 200, 200],
};
export function energyLayer({ plants, zoom }) {
  const r = Math.max(2100, 12500 / Math.max(1, zoom - 2.5));   // a little thicker so the spikes read as plants
  return new deck.ColumnLayer({
    id: 'energy-plants', data: plants, pickable: true, diskResolution: 10, radius: r, extruded: true,
    getPosition: d => d.p, getElevation: d => 4000 + Math.sqrt(Math.min(d.mw, 3000)) * 2800,   // capped: giants don't tower over everything
    getFillColor: d => [...(TECH_COLORS[d.t] || TECH_COLORS.other), d.s === 'planned' ? 70 : 240],
    material: { ambient: 0.7, diffuse: 0.6, shininess: 60 }, updateTriggers: { radius: zoom },
  });
}

// Environment overlay: Superfund priority sites (red rings), other Superfund (rose), brownfields (amber / green when
// ready for reuse) and the largest TRI toxic releasers (violet, sized by pounds).
export function envLayer({ sites, zoom }) {
  const z = Math.max(0.6, Math.min(2.2, (zoom - 2.5) / 2));
  const col = d => (d.k === 'npl' ? [235, 70, 70, 235] : d.k === 'sf' ? [240, 140, 150, 200] : d.k === 'tri' ? [170, 120, 235, 190]
    : d.v ? [110, 210, 120, 200] : [242, 176, 69, 200]);
  return new deck.ScatterplotLayer({
    id: 'env-sites', data: sites, pickable: true, radiusUnits: 'pixels', stroked: true, filled: true, lineWidthUnits: 'pixels',
    getPosition: d => d.p, getFillColor: d => (d.k === 'npl' ? [235, 70, 70, 60] : col(d)), getLineColor: d => (d.k === 'npl' ? col(d) : [255, 255, 255, 150]),
    getLineWidth: d => (d.k === 'npl' ? 2 : 0.9),
    getRadius: d => z * (d.k === 'npl' ? 6 : d.k === 'tri' ? 2 + Math.min(8, Math.log10(1 + d.v) - 2) : d.k === 'sf' ? 3.5 : 2.2),
    parameters: ON_TOP, updateTriggers: { getRadius: zoom },
  });
}
