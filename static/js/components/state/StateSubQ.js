// The SubQ pop-up for State View: how SubQ Savant analysed this state's evidence, study by study.
// Every figure comes from the saved run (SubQ's usage record, our clock) and the stored package.
import { html, useEffect, useState } from '../../lib/preact.js';
import { useApp, app, closeModal } from '../../state/store.js';
import { api } from '../../services/http.js';
import { fetchStateStudy, stateStudyList, playStateStudy, gotoStateFact, mapApi } from '../../state/actions.js';
import { useCountUp, dur, tok, phaseName, useTick, TOK_PER_CHUNK } from '../research/PublicStage.js';
import { MiniMap } from '../research/MiniMap.js';
import { STATES } from '../../data/geography.js';
import { STATE_STUDIES } from '../../data/stateStudies.js';
import { Icon } from '../ui/Icon.js';
import { fmt } from '../../lib/util.js';

const KIND = { documented: 'Documented', correlation: 'Correlation', hypothesis: 'Hypothesis' };
const PAGE_CHARS = 3000;   // ~ one printed page of table text
const COLORS = ['#f2b045', '#5fdcd3', '#9b7bd6', '#e07a3a', '#7fd36b', '#8fb7e8', '#e8607a', '#3aa6a0', '#d6c27b', '#b58ad6', '#6fa8a0', '#c97f5a'];

function Counter({ value, label, big }) {
  const v = useCountUp(value);
  return html`<div class=${`sq-counter ${big ? 'is-big' : ''}`}><b>${big ? tok(v) : fmt.int(v)}</b><span>${label}</span></div>`;
}

// Rows per dataset in the package (what SubQ read), and the share of the 4M window the request used.
function PackageRows({ coverage, used, window: win }) {
  const cov = (coverage || []).filter(c => c.status !== 'not pulled' && c.records);
  const sum = cov.reduce((t, c) => t + c.records, 0) || 1;
  const scale = Math.min(1, (used || 0) / (win || 4e6));
  return html`<div class="sq-pkg">
    <div class="sq-bar" role="img" aria-label=${`One request used ${Math.round(scale * 100)}% of the ${tok(win || 4e6)}-token window`}>
      ${cov.map((c, i) => html`<i style=${`width:${(c.records / sum) * scale * 100}%;background:${COLORS[i % COLORS.length]}`} title=${`${c.dataset}: ${fmt.int(c.records)} rows`}></i>`)}
      <em style=${`left:${scale * 100}%`}>${Math.round(scale * 100)}% of the ${tok(win || 4e6)} window</em>
    </div>
    <ul class="sq-legend">${cov.map((c, i) => html`<li><span style=${`background:${COLORS[i % COLORS.length]}`}></span>
      <strong>${c.dataset}</strong> ${fmt.int(c.records)} rows${c.role === 'complementary' ? ' · complementary' : ''}</li>`)}</ul>
  </div>`;
}

export function StateSubQ({ fips, sid }) {
  const detail = useApp(s => (s.stateDetail?.fips === fips ? s.stateDetail : null));
  const list = stateStudyList(fips);
  const [sel, setSel] = useState(sid === 'now' ? 'how' : sid || (detail?.now?.length ? 'how' : list[0]?.id) || 'how');
  const name = STATES[fips][0];
  const now = detail?.now?.[0];
  const rows = Object.fromEntries((detail?.studies || []).map(x => [x.category, x]));
  return html`<div class="sq">
    <nav class="sq-list thin-scroll" aria-label=${`${name} studies`}>
      <button class=${`sq-item is-now ${sel === 'how' ? 'is-on' : ''}`} onClick=${() => setSel('how')}>
        <span class=${`ps-dot ${now ? 'is-live' : ''}`}></span>
        <span><small>${now ? 'Running now' : 'How it works'}</small><strong>${now ? now.question : `How SubQ reads ${name}`}</strong></span>
      </button>
      <p class="sq-sub">${name} studies</p>
      ${STATE_STUDIES.map(m => {
        const r = rows[m.id];
        const done = r?.status === 'completed';
        return done ? html`<button class=${`sq-item ${sel === r.id ? 'is-on' : ''}`} onClick=${() => setSel(r.id)}>
            <span class="sq-when"><${Icon} name=${m.icon} size=${14} /></span>
            <span><strong>${m.name}</strong><small>${r.run?.prompt_tokens ? `${tok(r.run.prompt_tokens)} tokens · ` : ''}${r.run?.duration_s ? dur(r.run.duration_s) : ''}</small></span></button>`
          : html`<div class="sq-item is-wait"><span class="sq-when"><${Icon} name=${m.icon} size=${14} /></span>
            <span><strong>${m.name}</strong><small>${r?.status === 'processing' ? `Running · ${phaseName(r.progress?.phase)}` : r?.status === 'unavailable' ? 'Unavailable' : r ? 'Waiting in line' : 'Not started'}</small></span></div>`;
      })}
    </nav>
    <div class="sq-detail thin-scroll">
      ${sel === 'how' ? (now ? html`<${LiveView} fips=${fips} detail=${detail} now=${now} />` : html`<${HowView} fips=${fips} detail=${detail} />`) : html`<${StudyReport} fips=${fips} sid=${sel} key=${sel} />`}
    </div>
  </div>`;
}

const PHASES = ['sending', 'reading', 'reasoning', 'writing', 'validating'];

// Live: the study SubQ is reading for this state right now (same view as the national live analysis).
function LiveView({ fips, detail, now }) {
  useTick();
  const name = STATES[fips][0];
  const drift = detail?.receivedAt ? (Date.now() - detail.receivedAt) / 1000 : 0;
  const elapsed = (now.elapsed || 0) + drift;
  const pi = PHASES.indexOf(now.phase);
  const row = (detail?.studies || []).find(x => x.category === now.category);
  const pkg = row?.package || {};
  const est = now.est_tokens || pkg.est_tokens || 0;
  const ETA = 330;   // typical state-study duration (s), from completed runs
  return html`<section class="sq-now">
    <p class="sq-kicker"><span class="ps-dot is-live"></span> Live analysis · ${name}</p>
    <h2 class="sq-q">“${now.question}”</h2>
    <div class="sq-counters">
      <${Counter} big value=${est} label="tokens in one request" />
      <${Counter} value=${pkg.records || 0} label="evidence records" />
      <${Counter} value=${(pkg.datasets || []).length} label="datasets" />
      <${Counter} value=${pkg.counties || 0} label="counties" />
    </div>
    <p class="sq-scale">About <strong>${fmt.int((pkg.chars || est * 3.2) / PAGE_CHARS)} printed pages</strong> of ${name} evidence, sent to SubQ Savant in a single request — no search, no retrieval, no sampling.</p>
    ${pkg.narrowed?.length > 0 && html`<p class="sq-note is-warn"><b>Narrowed:</b> ${pkg.narrowed.join(' · ')}</p>`}
    <div class="sq-run">
      <ol class="sq-phases">${PHASES.map((p, i) => html`<li class=${i < pi ? 'done' : i === pi ? 'on' : ''}><span></span>${phaseName(p)}</li>`)}</ol>
      <div class="sq-run-stats">
        <div><b>${dur(elapsed)}</b><span>elapsed</span></div>
        <div><b>${ETA - elapsed > 20 ? `≈ ${dur(ETA - elapsed)}` : 'any moment'}</b><span>left (typical run)</span></div>
        <div><b>${tok((now.reasoning_chunks || 0) * TOK_PER_CHUNK)}</b><span>reasoning tokens</span></div>
        <div><b>${tok(now.tokens || 0)}</b><span>answer tokens</span></div>
      </div>
      ${now.waiting > 0 && html`<p class="ps-warn">SubQ is at capacity · retrying in ${now.waiting}s</p>`}
      ${(now.partial?.title || now.partial?.regions?.length > 0) && html`<div class="sq-partial"><p class="sq-sub">Taking shape</p>
        ${now.partial.title && html`<strong>${now.partial.title}</strong>`}
        <div class="ps-chips">${(now.partial.regions || []).map(r => html`<span class="chip chip-static">${r}</span>`)}</div></div>`}
    </div>
    ${detail?.line?.length > 0 && html`<p class="sq-sub">${detail.line.length} more ${name} ${detail.line.length === 1 ? 'study' : 'studies'} waiting in line</p>`}
  </section>`;
}

function HowView({ fips, detail }) {
  const name = STATES[fips][0];
  const pkg = detail?.package || {};
  const done = (detail?.studies || []).filter(x => x.status === 'completed');
  const tokens = done.reduce((t, x) => t + (x.run?.prompt_tokens || 0), 0);
  return html`<section class="sq-now">
    <p class="sq-kicker">State Intelligence Studies · ${name}</p>
    <h2 class="sq-q">One topic. The whole state. One request.</h2>
    <div class="sq-counters">
      <${Counter} big value=${tokens} label=${`input tokens SubQ read across ${done.length} ${name} studies (measured)`} />
      <${Counter} value=${pkg.geo?.counties || 0} label="counties" />
      <${Counter} value=${pkg.geo?.tracts || 0} label="census tracts" />
      <${Counter} value=${pkg.rows || 0} label="evidence records pulled" />
    </div>
    <ol class="ssq-steps">
      <li><b>Pull the evidence.</b> ${name}'s records from ${pkg.datasets?.length || 37} GeoAmCan datasets are exported in full and stored with their
        native IDs, release dates, units and missing-value markers. Personal details are removed.</li>
      <li><b>Build one package per topic.</b> Every row of that topic's datasets becomes a compact table at its own resolution:
        tract, county, ZIP code or facility. Nothing is sampled or retrieved. If a package would not fit, scope is narrowed in documented steps.</li>
      <li><b>Schedule within SubQ's limits.</b> A token-aware ledger admits a request only when it fits every limit at once:
        requests per minute, input and output tokens per minute, 10 requests in flight and 5M input tokens in flight. Several states and topics run side by side.</li>
      <li><b>One request to subq-savant-1.4.</b> The whole package goes in a single long-context request, up to the 4M-token window.
        Savant reasons across every dataset and returns discoveries labelled documented, correlation or hypothesis, each with cited evidence.</li>
      <li><b>Check before publishing.</b> Every place code must exist in ${name}. Every cited value is matched against the stored records,
        and discoveries with no verifiable evidence are dropped.</li>
    </ol>
    <p class="sq-note">Pick a study on the left for its measured run, package and checks.</p>
  </section>`;
}

function StudyReport({ fips, sid }) {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(false);
  const [focus, setFocus] = useState(null);
  const [overlap, setOverlap] = useState(null);
  useEffect(() => { fetchStateStudy(fips, sid).then(setR, () => setErr(true)); }, [fips, sid]);
  useEffect(() => {   // what else SubQ was running while this study ran (from the measured run log)
    if (!r?.context?.started_at) return;
    api('/states/throughput?minutes=1440').then(d => {
      const a = Date.parse(r.context.started_at) / 1000, b = Date.parse(r.context.finished_at) / 1000;
      const others = (d.runs || []).filter(x => x.id !== r.job_id && x.started < b && (x.finished || Date.now() / 1000) > a);
      setOverlap(others);
    }).catch(() => {});
  }, [r?.job_id]);
  if (err) return html`<p class="muted">This study could not be loaded.</p>`;
  if (!r) return html`<p class="muted">Loading the study…</p>`;
  const name = STATES[fips][0];
  const c = r.context || {};
  const pkg = r.package || {};
  const v = r.validation || {};
  const go = fn => { closeModal(); fn(); };
  const flagged = r.flagged?.length ? r.flagged : [...new Set((r.findings || []).flatMap(f => f.fips || []))];
  const whole = (mapApi.model?.counties || []).filter(x => x.fips.startsWith(fips)).map(x => x.fips);
  const view = focus || { fips: flagged, zoom: true, label: flagged.length ? `${flagged.length} ${name} counties in this study's discoveries` : `${name}: the whole state` };
  const focusOn = view.fips?.length ? view.fips : whole;
  return html`<div class="sq-two">
  <article class="sq-report">
    <p class="sq-kicker">${name} · ${r.studyName}</p>
    <h2 class="sq-q">“${r.question || r.title}”</h2>
    <h3 class="sq-title">${r.title}</h3>
    <div class="sq-actions">
      <button class="btn btn-primary" onClick=${() => go(() => playStateStudy(fips, sid))}><${Icon} name="play" size=${16} /> Replay on the map</button>
      <button class="btn btn-ghost" onClick=${() => go(() => app.set({ stateStudyOpen: r.category }))}>Full study</button>
    </div>
    <div class="sq-counters">
      <${Counter} big value=${c.prompt_tokens} label="input tokens SubQ read (measured)" />
      <${Counter} value=${c.records || 0} label="records analyzed" />
      <${Counter} value=${c.reasoning_tokens || 0} label="reasoning tokens" />
      <div class="sq-counter"><b>${dur(c.duration_s || 0)}</b><span>start to finish</span></div>
    </div>

    <h4 class="sq-h">How SubQ analysed it</h4>
    <ol class="ssq-steps is-run">
      <li><b>Evidence:</b> ${fmt.int(c.records || 0)} records from ${c.datasets} GeoAmCan datasets for ${name}${pkg.chars ? `, about ${fmt.int(pkg.chars / PAGE_CHARS)} printed pages of tables (${(pkg.chars / 1e6).toFixed(1)} MB)` : ''}.</li>
      <li><b>Package:</b> ${c.complete_package ? `complete: every row of every dataset in this study` : 'narrowed to fit one request (disclosed below)'}${pkg.reductions?.length ? `; documented reductions: ${pkg.reductions.join('; ')}` : ''}.</li>
      <li><b>Scheduling:</b> ${c.waited_for_capacity_s ? `waited ${dur(c.waited_for_capacity_s)} for room under SubQ's limits, then ` : 'admitted at once by the token ledger and '}ran${' '}
        ${overlap == null ? '' : overlap.length ? `alongside ${overlap.length} other SubQ request${overlap.length > 1 ? 's' : ''} (${[...new Set(overlap.map(o => o.state))].join(', ')})` : 'on its own'}.</li>
      <li><b>One request:</b> ${tok(c.prompt_tokens)} tokens to <code>${c.model || 'subq-savant-1.4'}</code>, ${Math.round((c.utilization || 0) * 100)}% of the ${tok(c.context_window || 4e6)} window,${' '}
        ${c.single_request ? 'in a single request' : 'across several requests'}. Savant reasoned for ${tok(c.reasoning_tokens || 0)} tokens and wrote ${tok(c.completion_tokens || 0)}.</li>
      <li><b>Checks:</b> ${v.evidence_verified ?? 0} of ${v.evidence ?? 0} cited values matched stored records; ${v.geoids_dropped || 0} unknown places and${' '}
        ${v.discoveries_dropped || 0} unverifiable discoveries removed${v.chart_rows_dropped ? `; ${v.chart_rows_dropped} chart rows removed` : ''}.</li>
    </ol>

    <h4 class="sq-h">What was sent to SubQ</h4>
    <${PackageRows} coverage=${pkg.coverage} used=${c.prompt_tokens} window=${c.context_window} />
    ${pkg.narrowed?.length > 0 && html`<p class="sq-note is-warn"><b>Narrowed:</b> ${pkg.narrowed.join(' · ')}</p>`}

    <h4 class="sq-h">What came back</h4>
    <p class="resp-summary">${r.summary}</p>
    ${r.standouts?.length > 0 && html`<p class="sq-sub">Stand-out facts</p>
      <ol class="standouts">${r.standouts.map((s, i) => html`<li><button class=${`standout ${focus?.key === `s${i}` ? 'is-on' : ''}`}
        onClick=${() => setFocus({ key: `s${i}`, fips: s.fips, zoom: true, label: s.title, open: () => gotoStateFact({ ...s, study: r.category }) })}>
        <span class="st-num">${i + 1}</span><span class="st-body"><strong>${s.title}</strong><span>${s.fact}</span></span>
        <${Icon} name="arrowR" size=${14} /></button></li>`)}</ol>`}
    <p class="sq-sub">Discoveries</p>
    <ul class="sq-findings">${(r.discoveries || []).map((d, i) => html`<li class=${focus?.key === `d${i}` ? 'is-on' : ''}>
      <button class="text-link" onClick=${() => setFocus({ key: `d${i}`, fips: r.findings[i]?.fips || [], zoom: true, label: d.title })}>
        <strong>${KIND[d.kind] || d.kind}</strong> · ${d.title}</button><p>${d.text}</p></li>`)}</ul>
    ${r.limitations?.length > 0 && html`<details class="sq-limits"><summary>Limitations</summary><ul>${r.limitations.map(l => html`<li>${l}</li>`)}</ul></details>`}
  </article>
  <aside class="sq-map">
    <${MiniMap} metric=${r.metric} highlights=${view.fips} focus=${focusOn} label=${view.label} />
    <p class="sq-map-cap">${view.label}</p>
    <p class="sq-map-hint">${focus ? 'Click another fact or discovery to move this map.' : 'Click a stand-out fact or discovery to zoom this map.'}</p>
    <div class="sq-map-actions">
      <button class="btn btn-primary btn-sm" onClick=${() => go(view.open || (() => playStateStudy(fips, sid)))}>Open on the big map</button>
      ${focus && html`<button class="btn btn-ghost btn-sm" onClick=${() => setFocus(null)}>Whole study</button>`}
    </div>
  </aside>
  </div>`;
}
