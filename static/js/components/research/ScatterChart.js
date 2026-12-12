// Every county on two indicators (X vs Y). Counties the answer flagged as high-need on both are amber.
import { html, useMemo } from '../../lib/preact.js';
import { value } from '../../data/model.js';
import { METRICS } from '../../data/topics.js';
import { formatMetric } from '../../data/research.js';
import { selectCommunity } from '../../state/actions.js';

const W = 340, H = 240, P = { l: 44, r: 10, t: 10, b: 34 };

export function ScatterChart({ model, rel, year = 2024 }) {
  const X = METRICS[rel.x], Y = METRICS[rel.y];
  const pts = useMemo(() => {
    const both = new Set(rel.both || []);
    return model.counties.map(c => ({ c, x: value(c, rel.x, year), y: value(c, rel.y, year), hot: both.has(c.fips) }))
      .filter(p => p.x != null && p.y != null);
  }, [model, rel, year]);
  if (pts.length < 20) return null;
  const q = (arr, f) => { const s = arr.map(f).sort((a, b) => a - b); return [s[Math.floor(s.length * 0.01)], s[Math.floor(s.length * 0.99)]]; };
  const [x0, x1] = q(pts, p => p.x), [y0, y1] = q(pts, p => p.y); // clip 1% tails so outliers don't flatten the cloud
  const sx = v => P.l + (Math.min(Math.max(v, x0), x1) - x0) / ((x1 - x0) || 1) * (W - P.l - P.r);
  const sy = v => H - P.b - (Math.min(Math.max(v, y0), y1) - y0) / ((y1 - y0) || 1) * (H - P.t - P.b);
  const strength = Math.abs(rel.rho) < 0.1 ? 'negligible' : Math.abs(rel.rho) < 0.3 ? 'weak' : Math.abs(rel.rho) < 0.5 ? 'moderate' : 'strong';
  return html`<figure class="chart scatter">
    <figcaption>${X.label} vs ${Y.label} · ${pts.length.toLocaleString()} counties · Spearman ρ ${rel.rho.toFixed(2)} (${strength})</figcaption>
    <svg viewBox=${`0 0 ${W} ${H}`} role="img" aria-label=${`Scatter plot of ${X.label} against ${Y.label} for every county`}>
      <line class="ax" x1=${P.l} y1=${H - P.b} x2=${W - P.r} y2=${H - P.b} />
      <line class="ax" x1=${P.l} y1=${P.t} x2=${P.l} y2=${H - P.b} />
      ${pts.filter(p => !p.hot).map(p => html`<circle class="pt" cx=${sx(p.x)} cy=${sy(p.y)} r="1.6" />`)}
      ${pts.filter(p => p.hot).map(p => html`<circle class="pt hot" cx=${sx(p.x)} cy=${sy(p.y)} r="2.6" onClick=${() => selectCommunity(p.c.fips)}><title>${p.c.name}, ${p.c.st}</title></circle>`)}
      <text class="tick" x=${P.l} y=${H - 18}>${formatMetric(rel.x, x0)}</text>
      <text class="tick" x=${W - P.r} y=${H - 18} text-anchor="end">${formatMetric(rel.x, x1)}</text>
      <text class="tick" x=${P.l - 4} y=${H - P.b} text-anchor="end">${formatMetric(rel.y, y0)}</text>
      <text class="tick" x=${P.l - 4} y=${P.t + 8} text-anchor="end">${formatMetric(rel.y, y1)}</text>
      <text class="lab" x=${(W + P.l) / 2} y=${H - 4} text-anchor="middle">${X.short || X.label} →</text>
    </svg>
    <p class="legend-note"><span class="dot hot"></span> high need on both (from the answer) · click one to open it. Each dot is a county; this shows association, not cause.</p>
  </figure>`;
}
