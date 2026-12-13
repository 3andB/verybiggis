// Clicking a county: a small card with its real GeoAmCan numbers across topics (replaces the Community tab).
import { html, useMemo } from '../../lib/preact.js';
import { app } from '../../state/store.js';
import { mapApi } from '../../state/actions.js';
import { METRICS } from '../../data/topics.js';
import { formatMetric } from '../../data/research.js';
import { fmt } from '../../lib/util.js';
import { Icon } from '../ui/Icon.js';

export const GROUPS = [
  ['Healthcare', ['shortage', 'providers', 'drive', 'uninsured']],
  ['Economy', ['econDistress', 'unemployment', 'income']],
  ['Housing', ['housingPressure', 'housingBurden', 'homeValue']],
  ['Energy', ['energyTransition', 'cleanShare', 'energyPer1k', 'queueMW']],
  ['Environment', ['envBurden', 'toxicLbsPer1k', 'unhealthyDays', 'superfundNPL']],
  ['Education', ['eduGap', 'bachelorsPlus', 'childPoverty', 'noHSDiploma']],
  ['Resilience', ['resilienceRisk', 'nriRisk', 'ealPerCap', 'stormDamage5y']],
  ['Investment', ['investGap', 'investPerCap']],
];

// Share of counties with a lower value (0-100).
export function pctRank(model, id, v) {
  const key = `_sorted_${id}`;
  if (!model[key]) model[key] = model.counties.map(c => c.m[id]).filter(x => x != null).sort((a, b) => a - b);
  const arr = model[key];
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
  return Math.round((lo / Math.max(1, arr.length - 1)) * 100);
}

export function CountyCard({ fips }) {
  const model = mapApi.model;
  const c = model?.byFips.get(fips);
  const rows = useMemo(() => (c ? GROUPS.map(([g, ids]) => [g, ids.filter(id => METRICS[id]?.real && c.m[id] != null)
    .map(id => ({ id, v: c.m[id], p: pctRank(model, id, c.m[id]) }))]).filter(([, r]) => r.length) : []), [fips]);
  if (!c) return null;
  const close = () => app.set({ selected: null });
  const ask = () => app.set({ draftQuestion: `What stands out about ${c.name}, ${c.st} across healthcare, the economy and housing?`, panelOpen: true, mobileSheet: true });
  return html`<section class="county-card float-panel" aria-label=${`${c.name}, ${c.st}`}>
    <header><div><h3>${c.name}, ${c.st}</h3><small>${c.pop ? `${fmt.int(c.pop)} residents · ` : ''}GeoAmCan data</small></div>
      <button class="icon-btn" aria-label="Close county card" onClick=${close}><${Icon} name="x" size=${16} /></button></header>
    ${rows.map(([g, list]) => html`<div class="cc-group"><p>${g}</p>
      <dl>${list.map(x => html`<div title=${METRICS[x.id].about || ''}><dt>${METRICS[x.id].short || METRICS[x.id].label}</dt>
        <dd>${formatMetric(x.id, x.v)}<small>higher than ${x.p}% of counties</small></dd></div>`)}</dl></div>`)}
    <footer>
      <button class="btn btn-ghost btn-sm" onClick=${() => app.set({ comparePick: true })}><${Icon} name="columns" size=${15} />Compare</button>
      <button class="btn btn-primary btn-sm" onClick=${ask}><${Icon} name="spark" size=${15} />Ask about it</button>
    </footer>
  </section>`;
}
