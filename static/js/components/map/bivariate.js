// Two indicators on one map: each county is placed in a 3×3 grid by terciles of X and Y,
// both oriented so that "higher" means more need. Darkest corner = high need on both.
import { html } from '../../lib/preact.js';
import { value } from '../../data/model.js';
import { METRICS } from '../../data/topics.js';

// rows: y tercile 0..2 (low→high need), cols: x tercile 0..2
export const BIVAR = [
  [[226, 222, 210], [138, 196, 190], [52, 160, 160]],
  [[214, 172, 112], [150, 140, 130], [60, 110, 128]],
  [[220, 120, 40], [170, 80, 60], [110, 40, 80]],
];

const need = (id, v) => (METRICS[id]?.sense === 'good' ? -v : v); // flip "good" measures so up = more need

function terciles(model, id, year) {
  const vals = model.counties.map(c => value(c, id, year)).filter(v => v != null).map(v => need(id, v)).sort((a, b) => a - b);
  return [vals[Math.floor(vals.length / 3)], vals[Math.floor((2 * vals.length) / 3)]];
}
const bin = (v, [a, b]) => (v <= a ? 0 : v <= b ? 1 : 2);

export function bivarColor(model, x, y, year) {
  const tx = terciles(model, x, year), ty = terciles(model, y, year);
  return c => {
    const vx = value(c, x, year), vy = value(c, y, year);
    if (vx == null || vy == null) return [58, 70, 88, 150];
    return [...BIVAR[bin(need(y, vy), ty)][bin(need(x, vx), tx)], 215];
  };
}

export function BivarLegend({ x, y, onClear }) {
  const X = METRICS[x], Y = METRICS[y];
  return html`<div class="legend bivar-legend float-panel" aria-label=${`Two-indicator map: ${X.label} and ${Y.label}`}>
    <p class="legend-title">${X.short || X.label} × ${Y.short || Y.label}
      ${onClear && html`<button class="text-link small" onClick=${onClear}>Single indicator</button>`}</p>
    <div class="bivar-wrap">
      <span class="bivar-y">more ${Y.short || Y.label} need →</span>
      <div class="bivar-grid">${[2, 1, 0].map(r => [0, 1, 2].map(cIdx => html`<i style=${`background:rgb(${BIVAR[r][cIdx].join(',')})`}></i>`))}</div>
    </div>
    <p class="bivar-x">more ${X.short || X.label} need →</p>
    <p class="legend-note">Counties are split into thirds on each indicator. Darkest purple = high need on both; orange = ${Y.short} only; teal = ${X.short} only.</p>
  </div>`;
}
