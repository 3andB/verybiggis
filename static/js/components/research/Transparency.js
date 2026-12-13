// Research transparency + conventional vs long-context comparison.
/* global d3 */
import { html, useEffect, useMemo, useRef } from '../../lib/preact.js';
import { contextComparison } from '../../data/research.js';
import { fmt } from '../../lib/util.js';
import { Icon } from '../ui/Icon.js';

export function TransparencyPanel({ r }) {
  const t = r.transparency;
  const rows = [
    ['Geographic areas covered', t.areas],
    ['Records analyzed', t.records],
    ['Context tokens processed', t.tokens],
    ['Data vintage', t.vintage],
  ];
  return html`<div class="transparency">
    <p class="tp-lead">What this answer looked at, how current it is, and where it could be wrong.</p>
    <dl class="tp-facts">${rows.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
    <h3>Datasets examined</h3>
    <div class="scroll"><table class="tp-table">
      <thead><tr><th>Dataset</th><th>Source</th><th>Vintage</th></tr></thead>
      <tbody>${t.datasets.map(d => html`<tr><td>${d.name}</td><td>${d.owner}</td><td>${d.vintage}</td></tr>`)}</tbody>
    </table></div>
    <p class="tp-small">${r.simulated === false
      ? `Values come from these sources through GeoAmCan (snapshot ${r.context?.built_at || ''}). The full package was sent to SubQ Savant in a single context.`
      : 'These are the dataset families the production system draws from through GeoAmCan. In this demonstration the values come from an illustrative model, not from these sources.'}</p>
    <h3>Limitations and uncertainties</h3>
    <ul class="tp-limits">${t.limitations.map(l => html`<li>${l}</li>`)}</ul>
  </div>`;
}

function DotMap({ geo, model, lit, warm, label }) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const w = el.clientWidth || 300, h = Math.round(w * 0.6), dpr = Math.min(devicePixelRatio || 1, 2);
    el.width = w * dpr; el.height = h * dpr; el.style.height = h + 'px';
    const ctx = el.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const proj = d3.geoAlbersUsa().fitExtent([[4, 4], [w - 4, h - 4]], geo.nation);
    const L = new Set(lit), W = new Set(warm || []);
    for (const c of model.counties) {
      const p = proj([c.lon, c.lat]); if (!p) continue;
      if (W.has(c.fips)) { ctx.fillStyle = '#f2b045'; ctx.beginPath(); ctx.arc(p[0], p[1], 2.2, 0, 7); ctx.fill(); }
      else if (L.has(c.fips)) { ctx.fillStyle = 'rgba(95,220,211,.85)'; ctx.beginPath(); ctx.arc(p[0], p[1], lit.length < 50 ? 3.4 : 1.2, 0, 7); ctx.fill(); }
      else { ctx.fillStyle = 'rgba(245,240,230,.1)'; ctx.fillRect(p[0], p[1], 1.2, 1.2); }
    }
  }, [lit, warm]);
  return html`<canvas ref=${ref} class="dotmap" role="img" aria-label=${label}></canvas>`;
}

export function ContextComparison({ geo, model, intent = 'care' }) {
  const cmp = useMemo(() => contextComparison(model, intent), [model, intent]);
  return html`<div class="ctx-compare">
    <div class="ctx-col">
      <p class="ctx-kicker">Conventional retrieval</p>
      <h3>Sees ${cmp.k} passages</h3>
      <${DotMap} geo=${geo} model=${model} lit=${cmp.limited.fips} label="Counties visible to limited-context retrieval" />
      <p>A typical retrieval step returns the handful of passages that best match the question’s words. Those tend to be about the largest, most-written-about places.</p>
      <p class="ctx-result"><span>Top places it would surface</span>${cmp.limited.top.join(' · ')}</p>
      <p class="ctx-result"><span>Overlap with the full-context top 40</span>${cmp.overlap} of 40</p>
    </div>
    <div class="ctx-col is-full">
      <p class="ctx-kicker">Comprehensive long-context analysis</p>
      <h3>Holds all ${fmt.int(cmp.total)} counties at once</h3>
      <${DotMap} geo=${geo} model=${model} lit=${model.counties.map(c => c.fips)} warm=${cmp.full.fips} label="Counties considered by long-context analysis, with flagged areas in amber" />
      <p>With every county and dataset in a single context, the analysis can compare places directly and find regional patterns that no single passage describes.</p>
      <p class="ctx-result"><span>Top places it surfaces</span>${cmp.full.top.join(' · ')}</p>
      <p class="ctx-result"><span>Regional patterns found</span>${cmp.full.regions.join(' · ')}</p>
    </div>
    <p class="ctx-note"><${Icon} name="info" size=${15} /> A conceptual illustration computed on the demonstration model to show the difference in coverage. It is not a performance benchmark and does not represent a measured AI run.</p>
  </div>`;
}
