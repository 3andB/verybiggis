// MapLibre GL base map + deck.gl overlay.
// The base style is built from local GeoJSON so the demo needs no tile credentials.
// To use a hosted basemap later, pass `styleUrl` (e.g. from Flask config) instead.
/* global maplibregl, deck */
import { html, useEffect, useRef } from '../../lib/preact.js';

export const MAX_BEARING = 30;

export const US_BOUNDS = [[-124.8, 24.4], [-66.9, 49.4]];

export const VIEWS = {
  national: { center: [-97.5, 38.6], zoom: 3.55, pitch: 40, bearing: -14 },
  hero: { center: [-96.5, 37.4], zoom: 3.6, pitch: 52, bearing: -12 },
  flat: { center: [-97.5, 38.6], zoom: 3.5, pitch: 0, bearing: 0 },
};

export function baseStyle(geo) {
  return {
    version: 8,
    sources: {
      nation: { type: 'geojson', data: geo.nation },
      states: { type: 'geojson', data: geo.stateMesh },
      counties: { type: 'geojson', data: geo.countiesFC },
      graticule: { type: 'geojson', data: graticule() },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#050c19' } },
      { id: 'grat-minor', type: 'line', source: 'graticule', filter: ['==', ['get', 'major'], false], paint: { 'line-color': 'rgba(142,234,227,0.072)', 'line-width': 0.6 } },
      { id: 'grat-major', type: 'line', source: 'graticule', filter: ['==', ['get', 'major'], true], paint: { 'line-color': 'rgba(142,234,227,0.156)', 'line-width': 0.8, 'line-dasharray': [3, 3] } },
      // Coast glow: two soft stacked lines with round joins (wide miter-joined lines spike at every coastline vertex).
      { id: 'land-haze', type: 'line', source: 'nation', layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#33c2b9', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 14, 6, 22], 'line-blur': ['interpolate', ['linear'], ['zoom'], 3, 12, 6, 18], 'line-opacity': 0.10 } },
      { id: 'land-glow', type: 'line', source: 'nation', layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#4fd6cc', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 6, 6, 9.5], 'line-blur': ['interpolate', ['linear'], ['zoom'], 3, 5, 6, 8], 'line-opacity': 0.18 } },
      { id: 'land', type: 'fill', source: 'nation', paint: { 'fill-color': '#152a45' } },
      { id: 'county-lines', type: 'line', source: 'counties', minzoom: 4.6, paint: { 'line-color': 'rgba(245,240,230,0.10)', 'line-width': 0.5 } },
      { id: 'state-lines', type: 'line', source: 'states', paint: { 'line-color': 'rgba(245,240,230,0.28)', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.6, 7, 1.6] } },
      { id: 'coast', type: 'line', source: 'nation', layout: { 'line-join': 'round' }, paint: { 'line-color': 'rgba(142,234,227,0.6)', 'line-width': 1 } },
    ],
  };
}

export function MapView({ geo, view = VIEWS.national, layers = [], onReady, onClick, getTooltip, boundaries = true, terrain = false, interactive = true, class: cls = '', label = 'Interactive map of the United States', onViewChange, fitUS, padFn }) {
  const el = useRef();
  const st = useRef({});
  // keep latest callbacks without re-creating the map
  st.current.onClick = onClick; st.current.padFn = padFn; st.current.getTooltip = getTooltip; st.current.onViewChange = onViewChange;

  useEffect(() => {
    if (!geo || !el.current) return;
    let map;
    try {
      map = new maplibregl.Map({
        container: el.current, style: baseStyle(geo), center: view.center, zoom: view.zoom, pitch: view.pitch, bearing: view.bearing,
        attributionControl: false, maxPitch: 72, minZoom: 1.8, maxZoom: 12, renderWorldCopies: false, interactive,
        dragRotate: interactive, pitchWithRotate: interactive, cooperativeGestures: false, fadeDuration: 0,
      });
    } catch (err) {
      el.current.innerHTML = '<p class="map-error">This browser could not start WebGL, which the map needs. Try a recent version of Chrome, Edge, Firefox or Safari.</p>';
      return;
    }
    const overlay = new deck.MapboxOverlay({
      interleaved: false, layers, effects: lighting(), pickingRadius: 4, useDevicePixels: Math.min(window.devicePixelRatio || 1, window.matchMedia('(max-width: 900px)').matches ? 1.5 : 2),
      onClick: info => st.current.onClick?.(info),
      getTooltip: info => st.current.getTooltip?.(info) || null,
    });
    map.addControl(overlay);
    st.current.map = map; st.current.overlay = overlay; st.current.base = layers;
    const draw = (now = performance.now()) => {
      const pulse = st.current.pulse;
      overlay.setProps({ layers: pulse ? [...(st.current.base || []), ...pulse(now)] : (st.current.base || []) });
    };
    st.current.draw = draw;
    // Keep America right side up: limit rotation to ±MAX_BEARING degrees.
    map.on('rotate', () => { const b = map.getBearing(); if (Math.abs(b) > MAX_BEARING) map.setBearing(Math.sign(b) * MAX_BEARING); });
    map.on('move', () => st.current.onViewChange?.(map));
    const api = {
      map, overlay,
      setLayers: l => { st.current.base = l; draw(); },
      // A pulse is a function of time returning extra layers; animated here (~30 fps) without re-rendering the page.
      setPulse: fn => {
        st.current.pulse = fn || null;
        cancelAnimationFrame(st.current.raf);
        if (!fn) { draw(); return; }
        let last = 0;
        const loop = now => {
          if (!st.current.pulse) return;
          if (now - last > 33 && !document.hidden) { last = now; draw(now); }
          st.current.raf = requestAnimationFrame(loop);
        };
        st.current.raf = requestAnimationFrame(loop);
      },
      flyTo: (opts) => map.flyTo({ essential: true, duration: 1800, curve: 1.5, ...opts }),
      fitBounds: (b, opts = {}) => { if (!b) return; st.current.lastFit = { b, opts }; map.fitBounds(b, { padding: overlayPadding(map), maxZoom: 9, duration: 1700, pitch: 38, essential: true, ...opts }); },
      zoomIn: () => map.zoomIn({ duration: 400 }), zoomOut: () => map.zoomOut({ duration: 400 }),
      resetNorth: () => map.easeTo({ bearing: 0, pitch: 0, duration: 700 }),
      setPitch: p => map.easeTo({ pitch: p, duration: 800 }),
      home: (duration = 1600, extra = {}) => (st.current.lastFit = null, map.fitBounds(US_BOUNDS, { padding: st.current.padFn ? st.current.padFn(map) : homePadding(map), pitch: VIEWS.national.pitch, bearing: VIEWS.national.bearing, duration, essential: true, ...extra })),
      resize: () => map.resize(),
    };
    // Smoother mouse: gentler wheel steps and a soft glide after a drag.
    if (interactive) {
      map.scrollZoom.setWheelZoomRate(1 / 520);
      map.scrollZoom.setZoomRate(1 / 140);
      map.dragPan.enable({ linearity: 0.22, easing: t => 1 - (1 - t) ** 3, deceleration: 2600, maxSpeed: 1600 });
    }
    map.on('load', () => { st.current.loaded = true; if (fitUS) api.home(0); applyBoundaries(map, st.current.boundaries ?? true); applyTerrain(map, st.current.terrain); onReady?.(api); });
    map.on('zoomend', () => { if (st.current.terrain) applyTerrain(map, true); });
    let roRaf = 0;
    // Phones: the words above the map change height scene to scene; re-frame what was framed so it stays whole.
    let lastH = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(roRaf); roRaf = requestAnimationFrame(() => {
      map.resize();
      const h = el.current?.clientHeight || 0, f = st.current.lastFit;
      if (lastH && Math.abs(h - lastH) > 24 && f && el.current.closest('.ws.is-phone')) {
        map.fitBounds(f.b, { padding: overlayPadding(map), maxZoom: 9, pitch: 38, essential: true, ...f.opts, duration: 600 });
        window.dispatchEvent(new Event('vbg:refit'));
      }
      lastH = h;
    }); });
    ro.observe(el.current);
    return () => { cancelAnimationFrame(st.current.raf); cancelAnimationFrame(roRaf); ro.disconnect(); map.remove(); st.current = {}; };
  }, [geo]);

  useEffect(() => { st.current.base = layers; st.current.draw?.(); }, [layers]);
  useEffect(() => { st.current.boundaries = boundaries; if (st.current.loaded) applyBoundaries(st.current.map, boundaries); }, [boundaries]);
  useEffect(() => { st.current.terrain = terrain; if (st.current.loaded) applyTerrain(st.current.map, terrain); }, [terrain]);

  return html`<div class=${`mapview ${cls}`} ref=${el} role="application" aria-label=${label}></div>`;
}

// Gentle latitude/longitude lines every 5° (major every 10°), clipped to a box around North America.
function graticule() {
  const f = [];
  for (let lon = -170; lon <= -50; lon += 5) f.push({ type: 'Feature', properties: { major: lon % 10 === 0 }, geometry: { type: 'LineString', coordinates: Array.from({ length: 13 }, (_, i) => [lon, 15 + i * 5]) } });
  for (let lat = 15; lat <= 75; lat += 5) f.push({ type: 'Feature', properties: { major: lat % 10 === 0 }, geometry: { type: 'LineString', coordinates: Array.from({ length: 25 }, (_, i) => [-170 + i * 5, lat]) } });
  return { type: 'FeatureCollection', features: f };
}

// Warm key light from the south-west plus a cool fill, so extruded counties read as 3D.
function lighting() {
  try {
    return [new deck.LightingEffect({
      ambient: new deck.AmbientLight({ color: [255, 255, 255], intensity: 1.15 }),
      key: new deck.DirectionalLight({ color: [255, 232, 200], intensity: 1.5, direction: [3, 6, -4] }),
      fill: new deck.DirectionalLight({ color: [140, 220, 235], intensity: 0.55, direction: [-4, -3, -2] }),
    })];
  } catch { return []; }
}

// Real shaded relief from the open AWS Terrain Tiles (Terrarium PNG, USGS 3DEP / SRTM), loaded only when turned on.
const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
function applyTerrain(map, on) {
  if (on) {
    if (!map.getSource('dem')) {
      map.addSource('dem', { type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 12,
        attribution: 'Elevation: AWS Terrain Tiles (USGS 3DEP, SRTM)' });
      map.addSource('dem-shade', { type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 12 });
      map.addLayer({ id: 'hillshade', type: 'hillshade', source: 'dem-shade', paint: {
        'hillshade-exaggeration': 0.85, 'hillshade-shadow-color': '#02060d', 'hillshade-highlight-color': '#d9e7ef',
        'hillshade-accent-color': '#1c3550', 'hillshade-illumination-direction': 315 } }, 'county-lines');
    }
    // Full 3D only when nothing is drawn on top (deck layers can't drape onto MapLibre terrain).
    const z = map.getZoom();
    map.setTerrain(on === '3d' ? { source: 'dem', exaggeration: Math.max(3, Math.min(18, 18 - (z - 3.5) * 4)) } : null);
  } else if (map.getSource('dem')) {
    map.setTerrain(null);
    if (map.getLayer('hillshade')) map.removeLayer('hillshade');
    map.removeSource('dem-shade');
    map.removeSource('dem');
  }
}

// Room taken by the floating panels over the map (title rows, caption strip, right column, bottom controls),
// so a fitted place lands in the open part of the map, not underneath a panel.
function overlayPadding(map) {
  const box = map.getContainer().getBoundingClientRect();
  const base = { top: 60, bottom: 60, left: 40, right: 40 };
  const ws = map.getContainer().closest('.ws-map');
  if (ws?.closest('.ws.is-phone')) return { top: 20, bottom: Math.round(box.height * 0.16), left: 14, right: 14 };   // tilt magnifies the near edge   // phones: the map box is already the open area
  if (!ws || box.width < 700) return box.width < 700 ? { top: 120, bottom: 140, left: 16, right: 16 } : { top: 90, bottom: 110, left: 60, right: 60 };
  const r = sel => { const el = ws.querySelector(sel); if (!el || !el.offsetParent) return null; const b = el.getBoundingClientRect(); return b.width && b.height ? b : null; };
  const top = r('.ws-topbar'), left = r('.ws-left-stack'), right = r('.ws-right-stack'), bottom = r('.ws-bottom');
  const p = { ...base };
  if (top) p.top = Math.max(p.top, top.bottom - box.top + 24);
  if (left && left.height > 80) p.left = Math.max(p.left, Math.min(left.right - box.left + 24, box.width * 0.3));
  if (right && right.height > 80) p.right = Math.max(p.right, box.right - right.left + 24);
  // The bottom-left key can be tall; it only covers a corner, so it may not push the whole fit upward.
  // A tall bottom-left key is a column on the left, not a strip along the bottom.
  if (bottom && bottom.height > box.height * 0.3) p.left = Math.max(p.left, bottom.right - box.left + 24);
  else if (bottom) p.bottom = Math.max(p.bottom, Math.min(box.bottom - bottom.top + 20, box.height * 0.18));
  p.left = Math.min(p.left, box.width * 0.34);
  // Never squeeze the open area below a third of the map.
  if (p.left + p.right > box.width * 0.66) { const k = (box.width * 0.66) / (p.left + p.right); p.left *= k; p.right *= k; }
  if (p.top + p.bottom > box.height * 0.6) { const k = (box.height * 0.6) / (p.top + p.bottom); p.top *= k; p.bottom *= k; }
  return p;
}

function homePadding(map) {
  const w = map.getContainer().clientWidth, h = map.getContainer().clientHeight;
  if (map.getContainer().closest('.ws.is-phone')) return { top: 16, bottom: 16, left: 10, right: 10 };
  return w < 700 ? { top: 200, bottom: 150, left: 16, right: 16 } : { top: Math.min(140, h * 0.16), bottom: Math.min(150, h * 0.18), left: 40, right: 70 };
}

function applyBoundaries(map, on) {
  for (const id of ['state-lines', 'county-lines']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}
