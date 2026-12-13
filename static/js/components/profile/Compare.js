// Side-by-side comparison of two counties, using the same real GeoAmCan numbers as the county card.
import { html, useMemo } from '../../lib/preact.js';
import { mapApi } from '../../state/actions.js';
import { METRICS } from '../../data/topics.js';
import { formatMetric } from '../../data/research.js';
import { fmt } from '../../lib/util.js';
import { GROUPS, pctRank } from '../map/CountyCard.js';

// The headline index of each topic (0-100, higher = more need).
const INDEXES = [['shortage', 'Healthcare access gap'], ['econDistress', 'Economic distress'], ['housingPressure', 'Housing pressure'],
  ['eduGap', 'Education gap'], ['energyTransition', 'Energy transition exposure'], ['envBurden', 'Environmental burden'],
  ['resilienceRisk', 'Disaster risk'], ['investGap', 'Investment gap']];
const ord = n => `${n}${(n % 100 >= 11 && n % 100 <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
const name = m => METRICS[m]?.short || METRICS[m]?.label || m;

function Head({ c, side, model }) {
  return html`<div class=${`cmp-card is-${side}`}>
    <p class="cmp-kicker">${side === 'a' ? 'County A' : 'County B'}</p>
    <h3>${c.name}, ${c.st}</h3>
    <p class="cmp-pop">${c.pop ? `${fmt.int(c.pop)} residents` : ''}</p>
    <ul class="cmp-meters">${INDEXES.filter(([id]) => METRICS[id]?.real && c.m[id] != null).map(([id, label]) => {
      const p = pctRank(model, id, c.m[id]);
      return html`<li title=${METRICS[id].about || ''}><span class="cmp-ml">${label}</span>
        <span class="cmp-track"><i style=${`width:${p}%`}></i></span><b>${ord(p)}</b></li>`;
    })}</ul>
    <p class="cmp-foot">Percentile among U.S. counties · higher = more need</p>
  </div>`;
}

export function CompareView({ a, b }) {
  const model = mapApi.model;
  const A = model?.byFips.get(a), B = model?.byFips.get(b);
  const groups = useMemo(() => (A && B ? GROUPS.map(([g, ids]) => [g, ids.filter(id => METRICS[id]?.real && A.m[id] != null && B.m[id] != null)
    .map(id => ({ id, a: A.m[id], b: B.m[id], pa: pctRank(model, id, A.m[id]), pb: pctRank(model, id, B.m[id]) }))]).filter(([, r]) => r.length) : []), [a, b]);
  if (!A || !B) return html`<p>Those counties are not available.</p>`;
  const diffs = groups.flatMap(([, r]) => r).sort((x, y) => Math.abs(y.pa - y.pb) - Math.abs(x.pa - x.pb)).slice(0, 3);
  return html`<div class="cmp">
    <div class="cmp-heads"><${Head} c=${A} side="a" model=${model} /><${Head} c=${B} side="b" model=${model} /></div>
    ${diffs.length > 0 && html`<section class="cmp-diffs"><h4>Biggest differences</h4><ol>${diffs.map(d => {
      const hi = d.pa > d.pb ? A : B, lo = d.pa > d.pb ? B : A;
      return html`<li><b>${name(d.id)}</b>: ${hi.name} ranks ${ord(Math.max(d.pa, d.pb))} percentile (${formatMetric(d.id, d.pa > d.pb ? d.a : d.b)}),
        ${lo.name} ${ord(Math.min(d.pa, d.pb))} (${formatMetric(d.id, d.pa > d.pb ? d.b : d.a)}).</li>`;
    })}</ol></section>`}
    <div class="cmp-legend"><span><i class="dot-a"></i>${A.name}, ${A.st}</span><span><i class="dot-b"></i>${B.name}, ${B.st}</span><em>bar = percentile among counties</em></div>
    <div class="cmp-groups">${groups.map(([g, rows]) => html`<section class="cmp-group"><h4>${g}</h4>
      ${rows.map(r => html`<div class="cmp-row" title=${METRICS[r.id].about || ''}>
        <span class="cmp-label">${name(r.id)}</span>
        <span class="cmp-bars">
          <span class="cmp-bar is-a"><i style=${`width:${Math.max(2, r.pa)}%`}></i><em>${formatMetric(r.id, r.a)}</em></span>
          <span class="cmp-bar is-b"><i style=${`width:${Math.max(2, r.pb)}%`}></i><em>${formatMetric(r.id, r.b)}</em></span>
        </span></div>`)}
    </section>`)}</div>
    <p class="tp-small">GeoAmCan public data. Differences describe conditions and access, not the worth of either community.</p>
  </div>`;
}
