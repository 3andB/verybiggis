// A small, static copy of the map for the SubQ pop-up: every county coloured by the result's layer,
// highlighted counties outlined, and an inset zoom onto the counties of a selected fact or finding.
import { html, useEffect, useRef } from '../../lib/preact.js';
import { mapApi } from '../../state/actions.js';
import { metricColor } from '../map/layers.js';
import { bivarColor } from '../map/bivariate.js';

export function MiniMap({ metric, bivar, highlights = [], focus = [], year = 2024, label }) {
  const ref = useRef();
  const key = `${metric}|${bivar?.x}|${bivar?.y}|${year}|${highlights.length}:${highlights[0] || ''}|${focus.join(',')}`;
  useEffect(() => {
    const el = ref.current;
    const geo = mapApi.geo, model = mapApi.model;
    if (!el || !geo || !model || !window.d3) return;
    const w = el.clientWidth || 420, h = Math.round(w * 0.66), dpr = Math.min(devicePixelRatio || 1, 2);
    el.width = w * dpr; el.height = h * dpr; el.style.height = h + 'px';
    const ctx = el.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const feats = geo.countiesFC.features;
    const fset = new Set(focus);
    const proj = d3.geoAlbersUsa().fitExtent([[8, 8], [w - 8, h - 8]], geo.nation);
    if (fset.size) {
      // Zoom in on the focus counties, but keep enough surroundings to see where they are.
      const fc = { type: 'FeatureCollection', features: feats.filter(f => fset.has(f.id)) };
      const s0 = proj.scale();
      const tight = d3.geoAlbersUsa().fitExtent([[8, 8], [w - 8, h - 8]], fc).scale();
      proj.scale(Math.max(s0, Math.min(tight * 0.45, s0 * 14)));
      const p = proj(d3.geoCentroid(fc));
      if (p) { const t = proj.translate(); proj.translate([t[0] + w / 2 - p[0], t[1] + h / 2 - p[1]]); }
    }
    const path = d3.geoPath(proj, ctx);
    const color = bivar ? bivarColor(model, bivar.x, bivar.y, year) : metricColor(model, metric, year);
    const hl = new Set(highlights);
    for (const f of feats) {
      const c = model.byFips.get(f.id);
      if (!c) continue;
      const col = color(c);
      const dim = hl.size && !hl.has(f.id);
      ctx.fillStyle = `rgba(${dim ? col[0] * 0.4 : col[0]},${dim ? col[1] * 0.4 : col[1]},${dim ? col[2] * 0.45 : col[2]},${dim ? 0.55 : 0.95})`;
      ctx.beginPath(); path(f); ctx.fill();
    }
    if (hl.size) {
      ctx.strokeStyle = '#f2b045'; ctx.lineWidth = fset.size ? 1.6 : 0.8;
      for (const f of feats) if (hl.has(f.id)) { ctx.beginPath(); path(f); ctx.stroke(); }
    }
    ctx.strokeStyle = 'rgba(245,240,230,.25)'; ctx.lineWidth = 0.6;
    ctx.beginPath(); path(geo.nation); ctx.stroke();
  }, [key]);
  return html`<canvas ref=${ref} class="minimap" role="img" aria-label=${label || 'Map of the result'}></canvas>`;
}
