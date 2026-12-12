// Cinematic homepage map: glowing communities, population columns and animated connections.
/* global deck */
import { html, useMemo, useRef, useEffect } from '../../lib/preact.js';
import { MapView, VIEWS } from './MapView.js';
import { METROS } from '../../data/geography.js';
import { normalized } from '../../data/model.js';
import { ramp, rng, km } from '../../lib/util.js';
import { RAMPS } from '../../data/topics.js';

function buildTrips() {
  const r = rng('hero-trips');
  const ms = METROS.filter(m => m[1] > -126 && m[2] < 50 && m[2] > 24);
  const trips = [];
  for (let i = 0; i < 150; i++) {
    const a = ms[Math.floor(r() * ms.length)];
    const near = ms.filter(b => b !== a && km(a[1], a[2], b[1], b[2]) < 1600 && km(a[1], a[2], b[1], b[2]) > 180);
    const b = near[Math.floor(r() * near.length)];
    if (!b) continue;
    const d = km(a[1], a[2], b[1], b[2]);
    const steps = 48, start = r() * 2600, dur = 700 + d * 0.8;
    const path = [], ts = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      path.push([a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, Math.sin(Math.PI * t) * d * 150]);
      ts.push(start + t * dur);
    }
    trips.push({ path, ts, warm: r() < 0.3 });
  }
  return trips;
}

export function HeroMap({ geo, model }) {
  const apiRef = useRef();
  const raf = useRef();
  const reduced = typeof matchMedia !== 'undefined' && (matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced');
  const statics = useMemo(() => {
    const tide = RAMPS.tide;
    const lights = model.counties.filter(c => !/^(02|15)/.test(c.fips)).map(c => ({ p: [c.lon, c.lat], t: normalized(model, c, 'density', 2024), pop: c.pop }));
    return [
      new deck.GeoJsonLayer({
        id: 'hero-density', data: geo.countiesFC, extruded: true, stroked: false, pickable: false,
        getFillColor: f => { const c = model.byFips.get(f.id); const t = c ? normalized(model, c, 'density', 2024) : 0; return [...ramp(tide, t * 0.85), 70 + t * 150]; },
        getElevation: f => { const c = model.byFips.get(f.id); const t = c ? normalized(model, c, 'density', 2024) : 0; return t ** 2.2 * 90000; },
        material: { ambient: 0.6, diffuse: 0.5, shininess: 30 },
      }),
      new deck.ScatterplotLayer({
        id: 'hero-lights', data: lights, getPosition: d => d.p, radiusUnits: 'pixels', getRadius: d => 0.8 + d.t * 2.6,
        getFillColor: d => (d.t > 0.82 ? [252, 236, 200, 230] : [142, 234, 227, 70 + d.t * 160]), parameters: { depthTest: false },
      }),
      new deck.ColumnLayer({
        id: 'hero-metros', data: METROS.filter(m => m[3] > 0.9 && m[1] > -126 && m[2] < 50), diskResolution: 12, radius: 14000,
        getPosition: m => [m[1], m[2]], getElevation: m => 30000 + Math.sqrt(m[3]) * 85000, getFillColor: m => (m[3] > 5 ? [252, 236, 200, 220] : [95, 220, 211, 190]),
        material: { ambient: 0.8, diffuse: 0.5, shininess: 60 },
      }),
    ];
  }, [geo, model]);
  const trips = useMemo(buildTrips, []);
  // "scanning" pulses at the counties with the largest healthcare access gaps (real GeoAmCan data)
  const hot = useMemo(() => model.counties.filter(c => !/^(02|15)/.test(c.fips)).sort((a, b) => b.m.shortage - a.m.shortage)
    .filter((c, i, arr) => arr.slice(0, i).every(o => km(o.lon, o.lat, c.lon, c.lat) > 160)).slice(0, 22)
    .map((c, i) => ({ p: [c.lon, c.lat], o: (i * 397) % 2400 })), [model]);
  const pulseLayers = t => [
    new deck.ScatterplotLayer({ id: 'hero-hot', data: hot, getPosition: d => d.p, radiusUnits: 'pixels', getRadius: 3.2, getFillColor: [242, 176, 69, 255], parameters: { depthTest: false } }),
    new deck.ScatterplotLayer({
      id: 'hero-pulse', data: hot, getPosition: d => d.p, radiusUnits: 'pixels', filled: false, stroked: true, lineWidthUnits: 'pixels', getLineWidth: 1.6,
      getRadius: d => 4 + (((t + d.o) % 2400) / 2400) * 34, getLineColor: d => [242, 176, 69, Math.round(230 * (1 - ((t + d.o) % 2400) / 2400))],
      parameters: { depthTest: false }, updateTriggers: { getRadius: t, getLineColor: t },
    }),
  ];

  const tripsLayer = t => new deck.TripsLayer({
    id: 'hero-trips', data: trips, getPath: d => d.path, getTimestamps: d => d.ts, getColor: d => (d.warm ? [248, 208, 138] : [170, 245, 238]),
    opacity: 1, widthMinPixels: 2.6, trailLength: 900, currentTime: t, capRounded: true, jointRounded: true, fadeTrail: true,
  });

  const onReady = api => {
    apiRef.current = api;
    const m = api.map;
    m.scrollZoom.disable();
    const pad = () => { const w = m.getContainer().clientWidth; m.setPadding(w > 900 ? { left: Math.min(w * 0.42, 620), top: 40, right: 0, bottom: 0 } : { top: 0, bottom: Math.min(420, m.getContainer().clientHeight * 0.45), left: 0, right: 0 }); };
    pad(); window.addEventListener('resize', pad);
    if (matchMedia('(pointer: coarse)').matches) { m.dragPan.disable(); m.touchZoomRotate.disable(); m.dragRotate.disable(); }
    api.setLayers([...statics, tripsLayer(reduced ? 1200 : 0), ...pulseLayers(600)]);
    if (reduced) return;
    let t = 0, pt = 0, sway = 0, last = performance.now(), userMoved = false;
    m.on('mousedown', () => { userMoved = true; }); m.on('touchstart', () => { userMoved = true; });
    const tick = now => {
      const dt = Math.min(64, now - last); last = now; t = (t + dt * 0.6) % 4200; pt += dt;
      api.setLayers([...statics, tripsLayer(t), ...pulseLayers(pt)]);
      if (!userMoved && !document.hidden) { sway += dt; m.setBearing(VIEWS.hero.bearing + Math.sin(sway / 9000) * 14); }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return html`<${MapView} geo=${geo} view=${VIEWS.hero} onReady=${onReady} class="hero-map" label="Animated 3D map of American communities from GeoAmCan county data" />`;
}
