// Community profile (panel) and side-by-side comparison (modal).
import { html, useMemo } from '../../lib/preact.js';
import { useServices } from '../../state/services.js';
import { app, toast } from '../../state/store.js';
import { Icon } from '../ui/Icon.js';
import { LineChart, Gauge, PairedBars } from '../charts/charts.js';
import { formatMetric } from '../../data/research.js';
import { fmt } from '../../lib/util.js';
import { fitFips } from '../../state/actions.js';

const RANGES = { drive: [0, 90], providers: [0, 16], shortage: [0, 100], income: [30, 140], poverty: [0, 40], jobGrowth: [-10, 15], housingBurden: [20, 66], homeValue: [50, 1000], childOpp: [0, 100], earlyEd: [0, 80], broadband: [50, 100], hazard: [0, 100], resilience: [0, 100] };

function Measures({ items }) {
  return html`<div class="measures">${items.map(m => html`<div class="measure">
    <p class="measure-label">${m.label}</p>
    <${Gauge} value=${m.value} national=${m.national} min=${RANGES[m.id][0]} max=${RANGES[m.id][1]} sense=${m.sense}
      display=${formatMetric(m.id, m.value)} nationalDisplay=${formatMetric(m.id, m.national)} />
  </div>`)}</div>`;
}

export function CommunityProfile({ fips }) {
  const { geo } = useServices();
  const p = useMemo(() => geo.profile(fips), [fips]);
  if (!p) return null;
  const startCompare = () => { app.set({ comparePick: true }); toast('Choose a second community on the map to compare'); };
  return html`<article class="profile rise" key=${fips}>
    <header class="profile-head">
      <p class="profile-region"><${Icon} name="pin" size=${15} /> ${p.region}</p>
      <h3>${p.name}, ${p.st}</h3>
      <p class="profile-overview">${p.overview}</p>
      <div class="profile-actions">
        <button class="btn btn-ghost btn-sm" onClick=${startCompare}><${Icon} name="columns" size=${16} /><span>Compare</span></button>
        <button class="btn btn-ghost btn-sm" onClick=${() => { app.set({ layers: { ...app.get().layers, drivetime: true } }); fitFips([fips], { maxZoom: 8, pitch: 40 }); }}><${Icon} name="route" size=${16} /><span>Drive times</span></button>
        <button class="btn btn-ghost btn-sm" onClick=${() => app.set({ selected: null, panelTab: 'ask' })}><${Icon} name="x" size=${16} /><span>Close</span></button>
      </div>
    </header>

    <div class="profile-figures">
      <div><strong>${fmt.compact(p.population)}</strong><span>residents</span></div>
      <div><strong>${fmt.int(p.density)}</strong><span>per sq mi</span></div>
      <div><strong>${fmt.compact(p.population2030)}</strong><span>projected 2030</span></div>
    </div>

    <section class="profile-sec">
      <h4>Population and demographic trends</h4>
      <${LineChart} series=${[{ name: 'Residents', color: 'var(--teal-400)', points: p.series.population }]} format=${fmt.compact} label="Residents, 2010–2030" />
      <${LineChart} series=${[{ name: '65 and older', color: 'var(--amber-400)', points: p.series.share65 }]} format=${fmt.pct} label="Share of residents 65 and older" height=${140} />
    </section>

    <section class="profile-sec"><h4>Healthcare accessibility</h4>
      <${Measures} items=${p.health} />
      <p class="profile-facilities">${p.facilities.hospital} hospitals · ${p.facilities.clinic} primary care clinics · ${p.facilities.nursing} skilled nursing · ${p.facilities.behavioral} behavioral health</p>
    </section>
    <section class="profile-sec"><h4>Economic conditions</h4><${Measures} items=${p.economy} /></section>
    <section class="profile-sec"><h4>Housing conditions</h4><${Measures} items=${p.housing} /></section>
    <section class="profile-sec"><h4>Learning and connectivity</h4><${Measures} items=${p.education} /></section>

    <section class="profile-sec">
      <h4>Community strengths</h4>
      <ul class="strengths">${p.strengths.map(s => html`<li><${Icon} name="check" size=${16} /><span>${s}</span></li>`)}</ul>
    </section>
    <section class="profile-sec">
      <h4>Potential unmet needs</h4>
      <ul class="unmet">${p.needs.map(n => html`<li><strong>${n.title}</strong><span>${n.text}</span></li>`)}</ul>
    </section>
    <section class="profile-sec">
      <h4>Historical trends</h4>
      <${LineChart} series=${[{ name: 'Rent burden', color: 'var(--amber-400)', points: p.series.housingBurden }, { name: 'Broadband', color: 'var(--teal-400)', points: p.series.broadband }]} format=${fmt.pct} label="Rent-burdened renters and broadband households (%)" height=${150} />
    </section>
    <section class="profile-sec">
      <h4>Supporting evidence</h4>
      <ul class="evidence">${p.evidence.map(e => html`<li><span>${e}</span></li>`)}</ul>
      <p class="tp-small">Values in this profile are illustrative and modeled; the listed sources are what the production profile will cite.</p>
    </section>
  </article>`;
}

export function CompareView({ a, b }) {
  const { geo } = useServices();
  const A = useMemo(() => geo.profile(a), [a]);
  const B = useMemo(() => geo.profile(b), [b]);
  if (!A || !B) return null;
  const ids = [...A.health, ...A.economy, ...A.housing, ...A.education, ...A.resilience].map(m => m.id);
  const find = (P, id) => [...P.health, ...P.economy, ...P.housing, ...P.education, ...P.resilience].find(m => m.id === id);
  const items = ids.map(id => { const x = find(A, id), y = find(B, id); return { label: x.short, a: x.value, b: y.value, display: [formatMetric(id, x.value), formatMetric(id, y.value)] }; });
  const names = [`${A.name}, ${A.st}`, `${B.name}, ${B.st}`];
  return html`<div class="compare">
    <div class="compare-heads">
      ${[A, B].map((P, i) => html`<div class=${`compare-head is-${i ? 'b' : 'a'}`}>
        <p class="profile-region">${P.region}</p>
        <h3>${P.name}, ${P.st}</h3>
        <p>${P.overview}</p>
        <div class="profile-figures"><div><strong>${fmt.compact(P.population)}</strong><span>residents</span></div><div><strong>${fmt.int(P.density)}</strong><span>per sq mi</span></div><div><strong>${fmt.pct(P.series.share65.find(s => s.year === 2030).value)}</strong><span>65+ by 2030</span></div></div>
      </div>`)}
    </div>
    <div class="compare-body">
      <section><h4>Side by side</h4><${PairedBars} items=${items} names=${names} /></section>
      <section>
        <h4>Residents 65 and older, 2010–2030</h4>
        <${LineChart} series=${[{ name: names[0], color: 'var(--amber-400)', points: A.series.share65 }, { name: names[1], color: 'var(--teal-400)', points: B.series.share65 }]} format=${fmt.pct} />
        <h4 class="mt">Strengths</h4>
        <div class="compare-two">${[A, B].map(P => html`<ul class="strengths">${P.strengths.slice(0, 2).map(s => html`<li><${Icon} name="check" size=${15} /><span>${s}</span></li>`)}</ul>`)}</div>
        <h4 class="mt">Potential unmet needs</h4>
        <div class="compare-two">${[A, B].map(P => html`<ul class="unmet">${P.needs.slice(0, 2).map(n => html`<li><strong>${n.title}</strong></li>`)}</ul>`)}</div>
      </section>
    </div>
    <p class="tp-small">Illustrative data. Differences describe conditions and access, not the worth of either community.</p>
  </div>`;
}
