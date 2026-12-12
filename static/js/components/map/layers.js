// deck.gl layer factories. Each returns a configured layer from app data.
/* global deck, d3 */
import { value, normalized, population, FACILITY_TYPES, driveTimeRings, neighborhoodPoints } from '../../data/model.js';
import { METRICS, RAMPS } from '../../data/topics.js';
import { ramp, clamp } from '../../lib/util.js';
import { STATES, METROS } from '../../data/geography.js';
import { bivarColor } from './bivariate.js';

const T = { getFillColor: 650, getElevation: 900, getLineColor: 400 };

export function metricColor(model, metric, year) {
  const r = RAMPS[METRICS[metric].ramp];
  return c => {
    if (value(c, metric, year) == null) return [44, 53, 68, 255]; // no data for this county (opaque: see-through 3D walls flicker)
    const t = normalized(model, c, metric, year); return [...ramp(r, t), 255];
  };
}

export function countyLayer({ geo, model, metric, year, extrude, highlights, selected, compare, dimOthers, bivar, reveal = 1, id = 'counties', elevationScale = 1, fade = 1 }) {
  const color = bivar ? bivarColor(model, bivar.x, bivar.y, year) : metricColor(model, metric, year);
  const hl = highlights?.length ? new Set(highlights) : null;
  return new deck.GeoJsonLayer({
    id, data: geo.countiesFC, pickable: true, stroked: false, filled: true, extruded: !!extrude, wireframe: false,
    autoHighlight: true, highlightColor: extrude ? [255, 236, 205, 255] : [245, 240, 230, 90],
    opacity: fade,
    getFillColor: f => {
      const c = model.byFips.get(f.id); if (!c) return [0, 0, 0, 0];
      const col = color(c);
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
      return (1500 + t ** 1.25 * 170000) * (hl && !hl.has(f.id) ? 0.2 : 1);
    },
    elevationScale,
    material: { ambient: 0.5, diffuse: 0.7, shininess: 40, specularColor: [110, 140, 150] },
    transitions: T,
    updateTriggers: { getFillColor: [metric, year, highlights, selected, compare, dimOthers, bivar?.x, bivar?.y, reveal, !!extrude], getElevation: [metric, year, highlights] },
  });
}

// ---- Pulsing highlight: built once per set of counties, then animated by changing uniforms only (cheap per frame).
export function makePulse({ geo, model, fips }) {
  const set = new Set(fips.filter(Boolean));
  const feats = geo.countiesFC.features.filter(f => set.has(f.id));
  if (!feats.length) return null;
  const few = feats.length <= 12;
  const pts = few ? feats.map(f => model.byFips.get(f.id)).filter(Boolean) : [];
  const names = feats.length <= 6 ? pts.map(c => ({ position: [c.lon, c.lat], text: `${c.name}${/county|parish|borough|city|census area|municipio/i.test(c.name) ? '' : ' County'}, ${c.st}`, offset: [0, -30] })) : [];
  const fill = { data: feats, filled: true, stroked: false, getFillColor: [255, 190, 80, 255], parameters: { depthTest: false } };
  const line = { data: feats, filled: false, stroked: true, lineWidthUnits: 'pixels', getLineWidth: feats.length > 40 ? 1.2 : 2.4,
    getLineColor: [255, 214, 130, 255], parameters: { depthTest: false } };
  const label = names.length ? labelLayer({ items: names, id: 'pulse-labels', size: 15, color: [255, 236, 200, 255] }) : null;
  const PERIOD = 2400;
  return t => {
    const p = (Math.sin((t / PERIOD) * Math.PI * 2) + 1) / 2; // 0..1 breathing
    const out = [
      new deck.GeoJsonLayer({ id: 'pulse-glow', ...fill, opacity: (few ? 0.18 : 0.1) + p * (few ? 0.34 : 0.18) }),
      new deck.GeoJsonLayer({ id: 'pulse-line', ...line, lineWidthScale: 1 + p * 1.2, opacity: 0.65 + p * 0.35 }),
    ];
    if (few) {
      for (let k = 0; k < 2; k++) {   // two rings, half a cycle apart
        const r = ((t / PERIOD) + k / 2) % 1;
        out.push(new deck.ScatterplotLayer({ id: `pulse-ring-${k}`, data: pts, getPosition: c => [c.lon, c.lat], radiusUnits: 'pixels',
          getRadius: 1, radiusScale: 8 + r * 44, filled: false, stroked: true, lineWidthUnits: 'pixels', getLineWidth: 2.5,
          getLineColor: [255, 214, 130, 255], opacity: (1 - r) * 0.9, parameters: { depthTest: false } }));
      }
    }
    if (label) out.push(label);
    return out;
  };
}

export function outlineLayer({ geo, fips, color = [242, 176, 69], width = 2.2, id = 'outline' }) {
  const set = new Set(fips.filter(Boolean));
  const data = set.size ? geo.countiesFC.features.filter(f => set.has(f.id)) : [];
  return new deck.GeoJsonLayer({
    id, data, stroked: true, filled: false, lineWidthUnits: 'pixels', getLineWidth: width, getLineColor: [...color, 255],
    parameters: { depthTest: false }, updateTriggers: { getLineColor: color },
  });
}


export function heatLayer({ model, year, metric }) {
  const data = model.counties.map(c => ({ position: [c.lon, c.lat], weight: population(c, year) * (metric && metric !== 'density' ? 0.4 + normalized(model, c, metric, year) : 1) }));
  return new deck.HeatmapLayer({
    id: 'heat', data, getPosition: d => d.position, getWeight: d => d.weight, radiusPixels: 55, intensity: 1.8, threshold: 0.03, opacity: 0.85,
    parameters: { depthTest: false },
    colorRange: [[255, 120, 60, 0], [255, 120, 60, 90], [255, 150, 70, 150], [255, 190, 90, 200], [255, 225, 150, 235], [255, 250, 225, 255]],
    aggregation: 'SUM', updateTriggers: { getWeight: [year, metric] },
  });
}

export function facilityLayer({ model, types, bbox, radius = 1 }) {
  let data = model.facilities.filter(f => types.includes(f.type));
  if (bbox) data = data.filter(f => f.lon > bbox[0] && f.lon < bbox[2] && f.lat > bbox[1] && f.lat < bbox[3]);
  return new deck.ScatterplotLayer({
    id: 'facilities', data, pickable: true, radiusUnits: 'pixels', getRadius: d => (d.type === 'hospital' ? 3.6 : 2.4) * radius,
    getPosition: d => [d.lon, d.lat], getFillColor: d => [...FACILITY_TYPES[d.type].color, 230], stroked: true,
    getLineColor: [5, 11, 22, 200], lineWidthUnits: 'pixels', getLineWidth: 0.8, parameters: { depthTest: false },
    updateTriggers: { getRadius: radius },
  });
}

export function drivetimeLayer({ county }) {
  if (!county) return null;
  const rings = driveTimeRings(county);
  return new deck.PolygonLayer({
    id: 'drivetime', data: rings, getPolygon: d => d.polygon, stroked: true, filled: true, pickable: true,
    getFillColor: d => (d.minutes === 15 ? [95, 220, 211, 90] : d.minutes === 30 ? [95, 220, 211, 55] : [95, 220, 211, 28]),
    getLineColor: [142, 234, 227, 220], lineWidthUnits: 'pixels', getLineWidth: 1.4, parameters: { depthTest: false },
  });
}

export function neighborhoodLayer({ county, metric, year }) {
  if (!county) return null;
  return new deck.HexagonLayer({
    id: 'neighborhood', data: neighborhoodPoints(county, metric, year), getPosition: d => d.position, getElevationWeight: d => d.weight, getColorWeight: d => d.weight,
    elevationAggregation: 'SUM', colorAggregation: 'MEAN', radius: Math.max(600, Math.sqrt(county.area) * 28), extruded: true, elevationScale: 18, coverage: 0.86, upperPercentile: 98,
    colorRange: METRICS[metric].ramp === 'ember' ? [[70, 52, 70], [120, 76, 52], [170, 106, 48], [222, 150, 60], [242, 176, 69], [252, 236, 200]] : [[22, 74, 102], [24, 110, 120], [31, 156, 149], [62, 190, 180], [95, 220, 211], [210, 245, 238]],
    material: { ambient: 0.6, diffuse: 0.6 }, pickable: false, updateTriggers: { getElevationWeight: [metric, year] },
  });
}

export function labelLayer({ items, id = 'labels', size = 13, color = [245, 240, 230, 235] }) {
  return new deck.TextLayer({
    id, data: items, getPosition: d => d.position, getText: d => d.text, getSize: size, sizeUnits: 'pixels',
    getColor: color, fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 600, outlineWidth: 3, outlineColor: [5, 11, 22, 230],
    fontSettings: { sdf: true, fontSize: 64, buffer: 6 }, characterSet: 'auto', getTextAnchor: 'middle', getAlignmentBaseline: 'center',
    getPixelOffset: d => d.offset || [0, 0], parameters: { depthTest: false }, billboard: true,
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
      getLineColor: d => [...colors[d.cat], Math.round(255 * (1 - pulse))], parameters: { depthTest: false }, updateTriggers: { getRadius: pulse, getLineColor: pulse },
    }),
  ];
}

export function valueOf(model, fips, metric, year) { const c = model.byFips.get(fips); return c ? value(c, metric, year) : null; }

// Map dressing: state names (and major cities when zoomed in), drawn above the columns.
let stateLabelCache = null;
export function placeLabels({ geo, zoom }) {
  if (!stateLabelCache) {
    stateLabelCache = geo.statesFC.features.filter(f => STATES[f.id]).map(f => {
      const c = d3.geoCentroid(f);
      const small = ['09', '10', '11', '24', '25', '33', '34', '44', '50'].includes(f.id);
      return { position: [c[0], c[1], 210000], text: small ? STATES[f.id][1] : STATES[f.id][0].toUpperCase(), small };
    }).filter(d => d.position[0] > -126 || zoom > 4);
  }
  const out = [new deck.TextLayer({
    id: 'state-labels', data: stateLabelCache, getPosition: d => d.position, getText: d => d.text,
    getSize: d => (d.small ? 9 : 10.5) * Math.min(1.8, Math.max(1, zoom / 3.6)), sizeUnits: 'pixels', characterSet: 'auto',
    getColor: [245, 240, 230, zoom > 6.5 ? 0 : 150], fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 600,
    fontSettings: { sdf: true, fontSize: 64, buffer: 6 }, outlineWidth: 4, outlineColor: [6, 14, 28, 220],
    getTextAnchor: 'middle', getAlignmentBaseline: 'center', parameters: { depthTest: false }, billboard: true,
    updateTriggers: { getSize: zoom, getColor: zoom },
  })];
  if (zoom >= 4.6) {
    out.push(new deck.TextLayer({
      id: 'city-labels', data: METROS.filter(m => m[3] >= (zoom > 6 ? 0.2 : 1)), getPosition: m => [m[1], m[2], 230000],
      getText: m => m[0].split(/[-–,]/)[0], getSize: 11, sizeUnits: 'pixels', characterSet: 'auto', getColor: [252, 236, 200, 215],
      fontFamily: 'Public Sans, system-ui, sans-serif', fontWeight: 500, fontSettings: { sdf: true, fontSize: 64, buffer: 6 },
      outlineWidth: 4, outlineColor: [6, 14, 28, 230], getPixelOffset: [0, -10], parameters: { depthTest: false }, billboard: true,
      updateTriggers: { getText: zoom },
    }), new deck.ScatterplotLayer({
      id: 'city-dots', data: METROS.filter(m => m[3] >= (zoom > 6 ? 0.2 : 1)), getPosition: m => [m[1], m[2], 230000], getRadius: 2.6,
      radiusUnits: 'pixels', getFillColor: [252, 236, 200, 230], parameters: { depthTest: false },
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
  const r = Math.max(1500, 9000 / Math.max(1, zoom - 2.5));
  return new deck.ColumnLayer({
    id: 'energy-plants', data: plants, pickable: true, diskResolution: 10, radius: r, extruded: true,
    getPosition: d => d.p, getElevation: d => 6000 + Math.sqrt(d.mw) * 5200,
    getFillColor: d => [...(TECH_COLORS[d.t] || TECH_COLORS.other), d.s === 'planned' ? 120 : 235],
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
    getPosition: d => d.p, getFillColor: d => (d.k === 'npl' ? [235, 70, 70, 60] : col(d)), getLineColor: col,
    getLineWidth: d => (d.k === 'npl' ? 2 : 0.6),
    getRadius: d => z * (d.k === 'npl' ? 6 : d.k === 'tri' ? 2 + Math.min(8, Math.log10(1 + d.v) - 2) : d.k === 'sf' ? 3.5 : 2.2),
    parameters: { depthTest: false }, updateTriggers: { getRadius: zoom },
  });
}
