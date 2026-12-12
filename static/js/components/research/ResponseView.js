// Structured research response: summary, findings, stats, chart, needs, evidence, actions.
import { html, useState } from '../../lib/preact.js';
import { Icon } from '../ui/Icon.js';
import { ContextMeter } from './ContextMeter.js';
import { BarRows } from '../charts/charts.js';
import { ScatterChart } from './ScatterChart.js';
import { SubQMini } from './PublicStage.js';
import { METRICS } from '../../data/topics.js';
import { openModal } from '../../state/store.js';
import { miniOf, playStory, showStandout, showFindings, saveResearch, compareCommunities, selectCommunity, mapApi } from '../../state/actions.js';

export function ResponseView({ r, onAsk }) {
  const [activeFinding, setActive] = useState(null);
  const [activeSt, setActiveSt] = useState(null);
  const compare = () => {
    const a = r.findings[0]?.fips[0], b = r.findings[1]?.fips[0] || r.findings[0]?.fips[1];
    if (a && b) compareCommunities(a, b);
  };
  const model = mapApi.model;
  return html`<article class="response rise">
    <header class="resp-head">
      <h3>${r.title}</h3>
      <p class="resp-meta">${r.simulated ? `Simulated analysis · illustrative data · ${r.year > 2024 ? `${r.year} projection` : 'current conditions'}`
        : `SubQ Savant analysis · GeoAmCan data, snapshot ${r.context?.built_at || ''}`}</p>
    </header>
    ${r.context && html`<${ContextMeter} ctx=${r.context} cached=${r.cached} />`}

    <section class="resp-block">
      <h4>Executive summary</h4>
      <p class="resp-summary">${r.summary}</p>
    </section>

    ${r.standouts?.length > 0 && html`<section class="resp-block">
      <h4>Stand-out facts</h4>
      <ol class="standouts">${r.standouts.map((st, i) => html`<li>
        <button class=${`standout ${activeSt === i ? 'is-on' : ''}`} aria-pressed=${String(activeSt === i)}
          onClick=${() => { setActiveSt(i); showStandout(r, st); }} aria-label=${`Show on the map: ${st.title}`}>
          <span class="st-num">${i + 1}</span>
          <span class="st-body"><strong>${st.title}</strong><span>${st.fact}</span>
            ${!r.simulated && html`<${SubQMini} a=${miniOf(r)} why=${st.why} compact link=${false} />`}</span>
          <${Icon} name="arrowR" size=${14} />
        </button></li>`)}</ol>
    </section>`}

    <div class="resp-stats">
      ${r.stats.map(s => html`<div class="stat"><strong>${s.value}</strong><span>${s.label}</span><small>${s.note}</small></div>`)}
    </div>

    <section class="resp-block">
      <h4>Geographic findings</h4>
      <ul class="findings">
        ${r.findings.map(f => html`<li class=${activeFinding === f.id ? 'is-active' : ''}>
          <button class="finding-head" onClick=${() => { setActive(f.id); showFindings(r, f); }} aria-label=${`Show ${f.region} on the map`}>
            <span class="finding-pin"><${Icon} name="pin" size=${16} /></span>
            <span class="finding-title">${f.region}</span>
            <span class="finding-go">Show on map <${Icon} name="arrowR" size=${14} /></span>
          </button>
          <p>${f.text}</p>
          <div class="finding-links">
            ${f.fips.slice(0, 3).map(fp => { const c = model.byFips.get(fp); return c && html`<button class="mini-link" onClick=${() => selectCommunity(fp)}>${c.name}, ${c.st}</button>`; })}
          </div>
        </li>`)}
      </ul>
    </section>

    ${r.relationship && html`<section class="resp-block resp-rel">
      <h4>How ${METRICS[r.relationship.x]?.label} and ${METRICS[r.relationship.y]?.label} relate</h4>
      <p>${r.relationship.summary}</p>
      <${ScatterChart} model=${model} rel=${r.relationship} year=${r.year} />
      ${r.relationship.peers?.length > 0 && html`<h5>Similar places, different outcomes</h5>
        <ul class="needs">${r.relationship.peers.map(p => html`<li>${p}</li>`)}</ul>`}
      <p class="small muted">Association across counties, not cause and effect: improving one indicator will not necessarily move the other.</p>
      <button class="btn btn-ghost btn-sm" onClick=${() => showFindings(r)}>Show both on the map</button>
    </section>`}

    <section class="resp-block">
      <h4>Key comparison</h4>
      <${BarRows} rows=${r.chart.rows} label=${`${r.chart.title} · ${r.chart.unit}`} />
    </section>

    <section class="resp-block">
      <h4>Identified unmet needs</h4>
      <ul class="needs">${r.needs.map(n => html`<li>${n}</li>`)}</ul>
    </section>

    ${r.scenario && html`<section class="resp-scenario">
      <div><h4>Explore an interactive scenario</h4><p>Model a hypothetical $1 billion healthcare investment and see how changing priorities moves the map.</p></div>
      <a class="btn btn-warm btn-sm" href="#care"><span>Open scenario</span><${Icon} name="arrowR" size=${16} /></a>
    </section>`}

    <section class="resp-block">
      <h4>Evidence and sources</h4>
      <ul class="evidence">${r.evidence.slice(0, 4).map(e => html`<li><span>${e.name}</span><small>${e.owner} · ${e.vintage}</small></li>`)}</ul>
      <button class="text-link small" onClick=${() => openModal('evidence', r)}>All evidence, coverage and limitations <${Icon} name="arrowR" size=${14} /></button>
    </section>

    <section class="resp-block">
      <h4>Worth investigating next</h4>
      <div class="further">${r.further.map(q => html`<button class="chip" onClick=${() => onAsk(q)}>${q}</button>`)}</div>
    </section>

    <div class="resp-actions" role="group" aria-label="Research actions">
      ${!r.simulated && html`<button class="act act-primary" onClick=${() => playStory(r)}><${Icon} name="play" size=${17} />Replay on map</button>`}
      <button class="act" onClick=${() => showFindings(r)}><${Icon} name="pin" size=${17} />Show findings on map</button>
      <button class="act" onClick=${compare}><${Icon} name="columns" size=${17} />Compare communities</button>
      <button class="act" onClick=${() => openModal('evidence', r)}><${Icon} name="database" size=${17} />Explore evidence</button>
      <button class="act" onClick=${() => saveResearch(r)}><${Icon} name="bookmark" size=${17} />Save research</button>
      <button class="act" onClick=${() => openModal('export', r)}><${Icon} name="file" size=${17} />Export report</button>
      <button class="act" onClick=${() => openModal('share', r)}><${Icon} name="share" size=${17} />Share findings</button>
    </div>
  </article>`;
}
