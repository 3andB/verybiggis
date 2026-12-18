// Best discoveries: findings SubQ Savant made in single long-context requests, each claim checked by hand
// against the package SubQ read and the raw GeoAmCan record (static/data/discoveries.json). Also the claims
// we checked and rejected, because the checking is the point.
import { html, useEffect, useMemo, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon } from '../components/ui/Icon.js';
import { MiniMap } from '../components/charts/charts.js';
import { STATES } from '../data/geography.js';
import { STATE_STUDIES } from '../data/stateStudies.js';
import { api } from '../services/http.js';
import { tok } from '../services/results.js';

const KIND = { documented: 'Documented', correlation: 'Correlation', hypothesis: 'Hypothesis' };
let cache = null;
export function loadDiscoveries() {
  return cache || (cache = fetch('/static/data/discoveries.json', { cache: 'no-cache' }).then(r => r.json()));
}

export function useDiscoveries() {
  const [d, setD] = useState(null);
  const [runs, setRuns] = useState({});
  useEffect(() => {
    loadDiscoveries().then(setD, () => setD({ discoveries: [], rejected: [] }));
    api('/states/studies').then(lib => setRuns(Object.fromEntries((lib.studies || []).map(x => [`${x.state}-${x.category}`, x]))), () => {});
  }, []);
  return [d, runs];
}

const playHref = x => (x.scope === 'national' ? `#play-${x.study}` : `#explore-state-${STATES[x.scope][1].toLowerCase()}-${x.study}`);
const where = x => (x.scope === 'national' ? 'National' : STATES[x.scope]?.[0]);

function Map({ geo, x }) {
  const set = useMemo(() => new Set(x.fips), [x.id]);
  const colorFor = useMemo(() => f => (set.has(f) ? '#f2b045' : 'rgba(95,220,211,.10)'), [x.id]);
  const states = useMemo(() => [...new Set(x.fips.map(f => f.slice(0, 2)))], [x.id]);
  return html`<${MiniMap} geo=${geo} colorFor=${colorFor} states=${states} height=${260} label=${`Map: ${x.fips.length} highlighted ${x.fips.length > 1 ? 'counties' : 'county'} in ${where(x)}`} />`;
}

export function DiscoveryCard({ x, run, geo, compact }) {
  const [open, setOpen] = useState(false);
  const cat = STATE_STUDIES.find(m => m.id === x.study);
  return html`<article class=${`disc-card ${compact ? 'is-compact' : ''}`} id=${`d-${x.id}`}>
    ${geo && html`<a class="disc-map" href=${playHref(x)} aria-label=${`Play the ${where(x)} study on the map`}><${Map} geo=${geo} x=${x} /></a>`}
    <div class="disc-body">
      <div class="h-tags"><span class="h-tag is-state">${where(x)}</span>${cat && html`<span class=${`h-tag t-${cat.topic}`}>${cat.short}</span>`}
        <span class=${`h-tag disc-kind is-${x.kind}`}>${KIND[x.kind] || x.kind}</span><span class="h-tag is-ok"><${Icon} name="check" size=${12} /> Checked</span></div>
      <h3>${x.title}</h3>
      <p class="disc-finding">${x.finding}</p>
      ${!compact && html`<p class="disc-why"><b>Why it matters.</b> ${x.why}</p>`}
      <p class="disc-meta">${run?.prompt_tokens ? html`Found by SubQ Savant in a single <b>${tok(run.prompt_tokens)}</b>-token request reading ${run.datasets} datasets · ` : ''}${x.checks.length} claims checked against the records</p>
      <div class="disc-actions">
        <a class="btn btn-primary btn-sm" href=${playHref(x)}><${Icon} name="play" size=${15} /><span>Play the study on the map</span></a>
        ${compact ? html`<a class="btn btn-ghost btn-sm" href=${`#discoveries`}>How we checked it</a>`
          : html`<button class="btn btn-ghost btn-sm" aria-expanded=${open} onClick=${() => setOpen(!open)}><span>${open ? 'Hide' : 'How we checked it'}</span><${Icon} name=${open ? 'chevU' : 'chevD'} size=${14} /></button>`}
      </div>
      ${open && html`<div class="disc-checks thin-scroll"><table>
        <thead><tr><th>Claim</th><th>Dataset</th><th>Record</th><th>Field</th><th>Value</th><th>Release</th></tr></thead>
        <tbody>${x.checks.map(c => html`<tr><td>${c.claim}</td><td>${c.dataset}</td><td><code>${c.record}</code></td><td><code>${c.field}</code></td><td><b>${c.value}</b></td><td>${c.release}</td></tr>`)}</tbody>
      </table></div>`}
    </div>
  </article>`;
}

export function Discoveries() {
  const { geo } = useServices();
  const [d, runs] = useDiscoveries();
  const list = d?.discoveries || [];
  return html`<div class="page disc-page">
    <${TopNav} />
    <main id="main" tabindex="-1" class="wrap">
      <section class="page-hero">
        <p class="h-eyebrow">Best discoveries</p>
        <h1>What SubQ Savant found by reading everything at once, checked by hand.</h1>
        <p class="lead">Each finding below came from one SubQ Savant request holding a state's complete GeoAmCan evidence for one topic. We then checked every number against the package SubQ read and the original GeoAmCan record before publishing. Open “How we checked it” on any card to see the dataset, record, field and release behind each claim.</p>
        ${d && html`<p class="disc-sum"><b>${list.length}</b> discoveries published · <b>${list.reduce((a, x) => a + x.checks.length, 0)}</b> claims checked · <b>${(d.rejected || []).length}</b> claims rejected · checked ${d.checked}</p>`}
      </section>
      ${!d ? html`<div class="saved-empty"><p>Loading discoveries…</p></div>`
        : html`<div class="disc-list">${list.map(x => html`<${DiscoveryCard} key=${x.id} x=${x} run=${runs[`${x.scope}-${x.study}`]} geo=${geo.geo} />`)}</div>`}
      ${d?.rejected?.length > 0 && html`<section class="disc-rejected" aria-labelledby="rej-title">
        <h2 id="rej-title">What we checked and rejected</h2>
        <p class="lead">Long context finds things, but it also gets things wrong. These claims from SubQ's raw output did not match the records, so we didn't publish them. Every published study also passes the app's automatic checks, which remove unknown places and unmatched values before anything is shown.</p>
        <ul>${d.rejected.map(r => html`<li><span class="disc-x" aria-hidden="true">×</span><div><b>${r.claim}</b><p>${r.reason}</p></div></li>`)}</ul>
      </section>`}
      <div class="h-row-actions disc-foot">
        <a class="text-link" href="#library-state">Every state study in the Library <${Icon} name="arrowR" size=${16} /></a>
        <a class="text-link" href="/subq-runner">How the state run tested SubQ’s limits <${Icon} name="arrowR" size=${16} /></a>
      </div>
    </main>
    <${Footer} />
  </div>`;
}
