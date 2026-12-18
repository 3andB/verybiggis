// State View: one completed State Intelligence Study, loaded from its saved result (never rerun on view).
import { html, useEffect, useState } from '../../lib/preact.js';
import { useApp, app } from '../../state/store.js';
import { api } from '../../services/http.js';
import { Icon } from '../ui/Icon.js';
import { STATES } from '../../data/geography.js';
import { STATE_STUDIES } from '../../data/stateStudies.js';
import { fmt } from '../../lib/util.js';

const KIND = {
  documented: ['Documented', 'Stated directly by the records'],
  correlation: ['Correlation', 'A pattern across places: association, not cause'],
  hypothesis: ['Hypothesis', 'A plausible explanation worth testing'],
};
const tok = n => (n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const dur = s => (s == null ? '—' : s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s` : `${Math.round(s)}s`);

export function openStudy(category) { app.set({ stateStudyOpen: category }); }
export function closeStudy() { app.set({ stateStudyOpen: null, highlights: [], highlightLabel: null }); }

function highlight(geoids, label) {
  const fips = [...new Set((geoids || []).map(g => String(g).slice(0, 5)).filter(g => g.length === 5))];
  app.set({ highlights: fips, highlightLabel: label, highlightNote: null });
}

// The measured run: every figure comes from SubQ's usage record and our own timing.
export function SavantRunCard({ run, pkg }) {
  if (!run) return null;
  const util = run.utilization || 0;
  return html`<div class="run-card" aria-label="SubQ Savant run">
    <div class="rc-head"><span class="rc-model">${run.model || 'subq-savant-1.4'}</span>
      <span class=${`rc-pill ${run.single_request ? 'is-ok' : ''}`}>${run.single_request ? 'One request' : 'Multiple requests'}</span>
      <span class=${`rc-pill ${run.complete_package ? 'is-ok' : 'is-warn'}`}>${run.complete_package ? 'Complete package' : 'Narrowed (disclosed)'}</span></div>
    <div class="rc-grid">
      <div><b>${tok(run.prompt_tokens)}</b><span>input tokens processed</span></div>
      <div><b>${fmt.compact(run.records || 0)}</b><span>records analyzed</span></div>
      <div><b>${run.datasets ?? '—'}</b><span>datasets</span></div>
      <div><b>${dur(run.duration_s)}</b><span>processing</span></div>
      <div><b>${tok(run.reasoning_tokens)}</b><span>reasoning tokens</span></div>
      <div><b>${tok(run.completion_tokens)}</b><span>output tokens</span></div>
    </div>
    <div class="rc-meter" role="img" aria-label=${`${(util * 100).toFixed(1)}% of the 4M-token context window`}>
      <i style=${`width:${Math.min(100, util * 100).toFixed(2)}%`}></i></div>
    <p class="rc-note">${(util * 100).toFixed(1)}% of the ${tok(run.context_window)}-token window in a single request
      ${run.waited_for_capacity_s ? html` · waited ${dur(run.waited_for_capacity_s)} for SubQ capacity` : ''}</p>
  </div>`;
}

function Chart({ chart }) {
  const rows = chart?.rows || [];
  if (!rows.length) return null;
  const max = Math.max(...rows.map(r => Math.abs(r.value) || 0)) || 1;
  return html`<figure class="sv-chart"><figcaption>${chart.title}${chart.unit ? html` <em>(${chart.unit})</em>` : ''}</figcaption>
    ${rows.map(r => html`<div class="svc-row"><span class="svc-l">${r.label}</span>
      <span class="svc-bar"><i style=${`width:${(Math.abs(r.value) / max * 100).toFixed(1)}%`}></i></span>
      <span class="svc-v">${r.display}</span></div>`)}
  </figure>`;
}

export function StudyView() {
  const fips = useApp(s => s.stateFips);
  const cat = useApp(s => s.stateStudyOpen);
  const detail = useApp(s => (s.stateDetail?.fips === s.stateFips ? s.stateDetail : null));
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const meta = STATE_STUDIES.find(x => x.id === cat);
  const row = (detail?.studies || []).find(x => x.category === cat);
  useEffect(() => {
    setData(null); setErr(null);
    if (!fips || !row || row.status !== 'completed') return;
    api(`/states/${STATES[fips][1].toLowerCase()}/studies/${row.id}`).then(setData).catch(() => setErr('Could not load this study.'));
  }, [fips, row?.id, row?.status]);
  if (!fips || !cat || !meta) return null;
  const name = STATES[fips][0];
  const r = data?.result;
  const pkg = data?.package || row?.package;
  return html`<section class="study-view float-panel thin-scroll" aria-label=${`${name} ${meta.name}`}>
    <button class="sv-back" onClick=${closeStudy}><${Icon} name="chevL" size=${14} /> ${name} studies</button>
    <p class="sp-kicker"><${Icon} name=${meta.icon} size=${13} /> ${meta.name}</p>
    ${!row || row.status !== 'completed' ? html`<div class="sv-wait">
        <h2 class="sp-title">${row?.status === 'processing' ? 'SubQ Savant is reading this package' : row?.status === 'unavailable' ? 'Not available yet' : row ? 'Waiting in line' : 'Not started yet'}</h2>
        <p class="sp-lede">${row?.status === 'processing' ? `Phase: ${row.progress?.phase || 'sending'}${row.progress?.reasoning_chunks ? ` · ${row.progress.reasoning_chunks} reasoning steps` : ''}.`
          : row?.status === 'unavailable' ? 'The evidence for this study has not been pulled for this state yet.'
          : row ? 'This study is queued; it runs when the token budget admits it.'
          : `This study runs once ${name}'s evidence has been pulled from GeoAmCan.`}</p>
        ${pkg?.est_tokens ? html`<p class="sp-meta">Package: ~${tok(pkg.est_tokens)} tokens · ${fmt.compact(pkg.records || 0)} records · ${(pkg.datasets || []).length} datasets</p>` : ''}
      </div>`
    : !data ? html`<p class="sp-lede">${err || 'Loading the saved study…'}</p>`
    : html`
      <h2 class="sp-title sv-title">${r.title}</h2>
      <${SavantRunCard} run=${data.run} pkg=${pkg} />
      <p class="sv-summary">${r.summary}</p>
      ${(r.stats || []).length > 0 && html`<div class="sv-stats">${r.stats.map(s => html`<div title=${s.note}><b>${s.value}</b><span>${s.label}</span></div>`)}</div>`}
      <h3 class="sv-h">Key discoveries</h3>
      <ol class="sv-disc">
        ${(r.discoveries || []).map(d => html`<li>
          <button class="sv-d" onClick=${() => highlight(d.geoids, d.title)}>
            <span class=${`sv-kind is-${d.kind}`} title=${KIND[d.kind]?.[1]}>${KIND[d.kind]?.[0] || d.kind}</span>
            <strong>${d.title}</strong></button>
          <p>${d.text}</p>
          <ul class="sv-ev">${(d.evidence || []).map(e => html`<li class=${e.verified ? 'is-ok' : 'is-unv'}
              title=${e.verified ? 'Checked against the stored record' : 'Place checked; value not matched to a stored cell'}>
              <code>${e.dataset}</code> ${e.geoid} · ${e.field} = <b>${e.value}</b>${e.period ? ` (${e.period})` : ''} ${e.verified ? '✓' : '?'}</li>`)}</ul>
        </li>`)}
      </ol>
      ${(r.cross_dataset_links || []).length > 0 && html`<h3 class="sv-h">Cross-dataset relationships</h3>
        <ul class="sv-links">${r.cross_dataset_links.map(l => html`<li><button onClick=${() => highlight(l.geoids, l.relationship)}>
          <span class="sv-ds">${(l.datasets || []).join(' × ')}</span> ${l.relationship} <em>${l.strength}</em></button></li>`)}</ul>`}
      <${Chart} chart=${r.chart} />
      <h3 class="sv-h">Sources and coverage</h3>
      <ul class="sv-cov">${(pkg?.coverage || []).map(c => html`<li class=${c.status === 'not pulled' ? 'is-off' : ''}>
        <code>${c.dataset}</code> ${c.status === 'not pulled' ? 'not available' : `${fmt.compact(c.records || 0)} rows`}
        ${c.release ? html` · <span class="sv-rel">${c.release}</span>` : ''}${c.attribution ? html` · ${c.attribution}` : ''}</li>`)}</ul>
      ${(pkg?.reductions || []).length > 0 && html`<p class="sv-note"><b>Documented reductions:</b> ${pkg.reductions.join(' · ')}</p>`}
      ${(pkg?.narrowed || []).length > 0 && html`<p class="sv-note is-warn"><b>Narrowed to fit one request:</b> ${pkg.narrowed.join(' · ')}</p>`}
      ${(r.limitations || []).length > 0 && html`<h3 class="sv-h">Limitations</h3><ul class="sv-lim">${r.limitations.map(x => html`<li>${x}</li>`)}</ul>`}
      ${r.validation && html`<p class="sv-note">Validation: ${r.validation.evidence_verified}/${r.validation.evidence} evidence values matched stored records;${' '}
        ${r.validation.geoids_dropped} unknown places and ${r.validation.discoveries_dropped} unverifiable discoveries removed.</p>`}
      <p class="sv-note">Data: GeoAmCan (api.geoamcan.com), attribution as listed. Analysis: SubQ Savant.</p>`}
  </section>`;
}
