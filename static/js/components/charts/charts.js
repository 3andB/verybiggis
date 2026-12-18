// Lightweight chart components (SVG/HTML), sized to their container.
/* global d3 */
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { albersFor } from '../../lib/geo.js';
import { ramp, rgb } from '../../lib/util.js';
import { RAMPS } from '../../data/topics.js';

function useWidth(ref, fallback = 320) {
  const [w, setW] = useState(fallback);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return w;
}

// Line chart with projected segment (dashed) — series: [{name, color, points:[{year,value,projected}]}]
export function LineChart({ series, height = 168, format = v => v, label }) {
  const ref = useRef();
  const w = useWidth(ref);
  const [hover, setHover] = useState(null);
  const pad = { l: 8, r: 8, t: 14, b: 24 };
  const all = series.flatMap(s => s.points);
  if (!all.length) return null;
  const x0 = Math.min(...all.map(p => p.year)), x1 = Math.max(...all.map(p => p.year));
  let y0 = Math.min(...all.map(p => p.value)), y1 = Math.max(...all.map(p => p.value));
  const span = (y1 - y0) || Math.abs(y1) * 0.1 || 1; y0 -= span * 0.15; y1 += span * 0.15;
  const X = v => pad.l + ((v - x0) / (x1 - x0)) * (w - pad.l - pad.r);
  const Y = v => pad.t + (1 - (v - y0) / (y1 - y0)) * (height - pad.t - pad.b);
  const projStart = all.find(p => p.projected)?.year;
  const path = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.year).toFixed(1)},${Y(p.value).toFixed(1)}`).join('');
  const onMove = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const yr = Math.round(x0 + ((e.clientX - r.left - pad.l) / (w - pad.l - pad.r)) * (x1 - x0));
    setHover(Math.max(x0, Math.min(x1, yr)));
  };
  const ticks = [x0, Math.round((x0 + x1) / 2), x1];
  return html`<figure class="chart line-chart" ref=${ref}>
    ${label && html`<figcaption>${label}</figcaption>`}
    <svg width=${w} height=${height} onPointerMove=${onMove} onPointerLeave=${() => setHover(null)} role="img" aria-label=${label || 'Trend chart'}>
      ${projStart && html`<rect x=${X(projStart - 0.5)} y=${pad.t - 6} width=${X(x1) - X(projStart - 0.5) + 4} height=${height - pad.t - pad.b + 6} class="proj-band" />
        <text x=${X(x1)} y=${pad.t - 2} text-anchor="end" class="axis-label">Projected</text>`}
      ${series.map(s => {
        const hist = s.points.filter(p => !p.projected);
        const proj = s.points.filter((p, i) => p.projected || (s.points[i + 1]?.projected && !p.projected));
        return html`<g>
          <path d=${path(hist)} fill="none" style=${`stroke:${s.color}`} stroke-width="2.25" stroke-linejoin="round" />
          <path d=${path(proj)} fill="none" style=${`stroke:${s.color}`} stroke-width="2.25" stroke-dasharray="4 4" />
          <circle cx=${X(s.points.at(-1).year)} cy=${Y(s.points.at(-1).value)} r="3.5" style=${`fill:${s.color}`} />
        </g>`;
      })}
      ${ticks.map(t => html`<text x=${X(t)} y=${height - 6} text-anchor=${t === x0 ? 'start' : t === x1 ? 'end' : 'middle'} class="axis-label">${t}</text>`)}
      ${hover != null && html`<g>
        <line x1=${X(hover)} x2=${X(hover)} y1=${pad.t} y2=${height - pad.b} class="hover-line" />
        ${series.map(s => { const p = s.points.find(q => q.year === hover); return p && html`<circle cx=${X(p.year)} cy=${Y(p.value)} r="4.5" style=${`fill:${s.color};stroke:#08111f`} stroke-width="2" />`; })}
      </g>`}
    </svg>
    ${hover != null && html`<div class="chart-readout" style=${`left:${Math.min(Math.max(X(hover), 60), w - 60)}px`}>
      <strong>${hover}${all.find(p => p.year === hover)?.projected ? ' (proj.)' : ''}</strong>
      ${series.map(s => html`<span><i style=${`background:${s.color}`}></i>${s.name ? s.name + ': ' : ''}${format(s.points.find(p => p.year === hover)?.value ?? 0)}</span>`)}
    </div>`}
  </figure>`;
}

// Horizontal bars as HTML rows — rows: [{label, value, display, tone}]
export function BarRows({ rows, max, label }) {
  const m = max ?? Math.max(...rows.map(r => Math.abs(r.value))) * 1.05;
  return html`<figure class="chart bar-rows">
    ${label && html`<figcaption>${label}</figcaption>`}
    ${rows.map(r => html`<div class=${`bar-row tone-${r.tone || 'accent'}`}>
      <span class="bar-label">${r.label}</span>
      <span class="bar-track"><span class="bar-fill" style=${`width:${Math.max(2, (Math.abs(r.value) / m) * 100)}%`}></span></span>
      <span class="bar-value">${r.display ?? r.value}</span>
    </div>`)}
  </figure>`;
}

// Two-community paired bars — items: [{label, a, b, display:[da,db]}]
export function PairedBars({ items, names }) {
  return html`<div class="paired">
    <div class="paired-legend"><span><i class="dot-a"></i>${names[0]}</span><span><i class="dot-b"></i>${names[1]}</span></div>
    ${items.map(it => {
      const m = Math.max(Math.abs(it.a), Math.abs(it.b), 1e-6) * 1.08;
      return html`<div class="paired-row">
        <span class="paired-label">${it.label}</span>
        <span class="paired-bars">
          <span class="pb pb-a"><span><span style=${`width:${(Math.abs(it.a) / m) * 100}%`}></span></span><em>${it.display[0]}</em></span>
          <span class="pb pb-b"><span><span style=${`width:${(Math.abs(it.b) / m) * 100}%`}></span></span><em>${it.display[1]}</em></span>
        </span>
      </div>`;
    })}
  </div>`;
}

// Value vs national middle marker
export function Gauge({ value, national, min, max, display, nationalDisplay, sense }) {
  const p = v => Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
  return html`<div class=${`gauge sense-${sense}`}>
    <div class="gauge-track"><span class="gauge-fill" style=${`width:${p(value)}%`}></span><span class="gauge-nat" style=${`left:${p(national)}%`} title=${`National middle: ${nationalDisplay}`}></span></div>
    <div class="gauge-legend"><strong>${display}</strong><span>National middle ${nationalDisplay}</span></div>
  </div>`;
}

// Canvas choropleth of US counties in Albers USA — values: Map(fips → 0..1) or function
export function MiniMap({ geo, colorFor, highlight, height = 360, paper, label, outline = true, states }) {   // states: only draw (and fit) these state FIPS
  const ref = useRef();
  const wrap = useRef();
  const w = useWidth(wrap, 600);
  useEffect(() => {
    const cv = ref.current; if (!cv || !geo) return;
    const h = Math.round(Math.min(height, w * 0.62));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px';
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const feats = states ? geo.countiesFC.features.filter(f => states.includes(String(f.id).slice(0, 2))) : geo.countiesFC.features;
    const proj = albersFor(w, h, states ? { type: 'FeatureCollection', features: feats } : geo.nation);
    const path = d3.geoPath(proj, ctx);
    const hl = highlight ? new Set(highlight) : null;
    for (const f of feats) {
      ctx.beginPath(); path(f);
      ctx.fillStyle = colorFor(f.id, hl ? hl.has(f.id) : false);
      ctx.fill();
    }
    if (states) {
      ctx.beginPath(); for (const f of feats) path(f);
      ctx.strokeStyle = 'rgba(245,240,230,.14)'; ctx.lineWidth = 0.5; ctx.stroke();
    } else if (outline) {
      ctx.beginPath(); path(geo.stateMesh);
      ctx.strokeStyle = paper ? 'rgba(13,26,44,.28)' : 'rgba(245,240,230,.22)'; ctx.lineWidth = 0.7; ctx.stroke();
      ctx.beginPath(); path(geo.nation);
      ctx.strokeStyle = paper ? 'rgba(13,26,44,.4)' : 'rgba(245,240,230,.3)'; ctx.lineWidth = 0.9; ctx.stroke();
    }
  }, [geo, w, colorFor, highlight, states && states.join()]);
  return html`<div class="minimap" ref=${wrap}><canvas ref=${ref} role="img" aria-label=${label || 'Map of the United States'}></canvas></div>`;
}

export function rampColor(name, t, alpha = 1) {
  const c = ramp(RAMPS[name], t);
  return alpha === 1 ? rgb(c) : `rgba(${c.map(Math.round).join(',')},${alpha})`;
}
