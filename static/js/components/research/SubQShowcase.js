// The SubQ pop-up: what SubQ Savant is reading right now, and a full report on every past public analysis.
import { html, useEffect, useState } from '../../lib/preact.js';
import { useApp, closeModal, openModal } from '../../state/store.js';
import { api } from '../../services/http.js';
import { playStory, showStandout, showFindings, mapApi, miniOf } from '../../state/actions.js';
import { fetchPublicResult, useTick, useCountUp, dur, tok, phaseName, TOK_PER_CHUNK, SubQMini } from './PublicStage.js';
import { MiniMap } from './MiniMap.js';
import { ScatterChart } from './ScatterChart.js';
import { METRICS } from '../../data/topics.js';
import { Icon } from '../ui/Icon.js';
import { fmt } from '../../lib/util.js';

const PHASES = ['sending', 'reading', 'reasoning', 'writing', 'validating'];
export const SECTION_COLORS = { counties: '#f2b045', relationships: '#e07a3a', hospitals: '#5fdcd3', health_centers: '#3aa6a0', nursing_homes: '#8fb7e8', power_plants: '#7fd36b', contaminated_sites: '#e8607a', tracts: '#9b7bd6' };
const NOVEL_TOKENS = 120000; // a ~90,000-word novel
const PAGE_TOKENS = 600;
const when = iso => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function SubQShowcase({ tab = 'now', id = null }) {
  const [sel, setSel] = useState(tab === 'past' && id ? id : 'now');
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const st = useApp(s => s.publicStatus);
  const load = async before => {
    try {
      const d = await api(`/public/results?limit=20${before ? `&before=${before}` : ''}`);
      setItems(x => (before ? [...x, ...d.items] : d.items)); setNext(d.next_before);
      if (tab === 'past' && !id && !before && d.items[0]) setSel(d.items[0].id);
    } catch { /* offline: keep what we have */ }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (st?.latest?.[0] && items.length && st.latest[0].id > items[0].id) load(); }, [st?.latest?.[0]?.id]);
  const now = st?.now?.[0];

  return html`<div class="sq">
    <nav class="sq-list thin-scroll" aria-label="Analyses, newest first">
      <button class=${`sq-item is-now ${sel === 'now' ? 'is-on' : ''}`} onClick=${() => setSel('now')}>
        <span class=${`ps-dot ${now ? 'is-live' : ''}`}></span>
        <span><small>${now ? 'Live now' : st?.cooldown > 0 ? 'Next slot soon' : 'Ready'}</small>
          <strong>${now ? now.question : 'What SubQ reads for every question'}</strong></span>
      </button>
      ${st?.line?.length > 0 && html`<p class="sq-sub">Up next</p>${st.line.slice(0, 4).map(l => html`<div class="sq-item is-wait"><span class="sq-pos">#${l.position}</span><span><strong>${l.question}</strong></span></div>`)}`}
      <p class="sq-sub">Past analyses</p>
      ${items.map(it => html`<button class=${`sq-item ${sel === it.id ? 'is-on' : ''}`} onClick=${() => setSel(it.id)}>
        <span class="sq-when">${when(it.finished)}</span>
        <span><strong>${it.title || it.question}</strong>
          <small>${it.prompt_tokens ? `${tok(it.prompt_tokens)} tokens · ` : ''}${it.scope ? `${it.scope} · ` : ''}${dur(it.latency_s)}${it.relationship ? ' · cross-topic' : ''}${it.standouts ? ` · ${it.standouts} facts` : ''}</small></span>
      </button>`)}
      ${next && html`<button class="btn btn-ghost btn-sm sq-more" onClick=${() => load(next)}>Load older</button>`}
    </nav>
    <div class="sq-detail thin-scroll">
      ${sel === 'now' ? html`<${NowView} st=${st} />` : html`<${Report} id=${sel} key=${sel} />`}
    </div>
  </div>`;
}

function Counter({ value, label, big }) {
  const v = useCountUp(value);
  return html`<div class=${`sq-counter ${big ? 'is-big' : ''}`}><b>${big ? tok(v) : fmt.int(v)}</b><span>${label}</span></div>`;
}

export function PackageBar({ sections, total, window: win }) {
  const sum = sections.reduce((a, s) => a + (s.est_tokens || 0), 0) || 1;
  const scale = (total || sum) / (win || 4e6);
  return html`<div class="sq-pkg">
    <div class="sq-bar" role="img" aria-label=${`Context window use: ${Math.round(scale * 100)}% of ${tok(win || 4e6)} tokens`}>
      ${sections.map(s => html`<i style=${`width:${(s.est_tokens / sum) * scale * 100}%;background:${SECTION_COLORS[s.key] || '#888'}`} title=${`${s.label}: ${tok(s.est_tokens)} tokens`}></i>`)}
      <em style=${`left:${scale * 100}%`}>${Math.round(scale * 100)}% of the ${tok(win || 4e6)} window</em>
    </div>
    <ul class="sq-legend">${sections.map(s => html`<li><span style=${`background:${SECTION_COLORS[s.key] || '#888'}`}></span>
      <strong>${s.label}</strong> ${fmt.int(s.rows)} rows · ${tok(s.est_tokens)} tokens</li>`)}</ul>
  </div>`;
}

function NowView({ st }) {
  useTick();
  const [slide, setSlide] = useState(0);
  useEffect(() => { const i = setInterval(() => setSlide(x => x + 1), 2200); return () => clearInterval(i); }, []);
  if (!st) return html`<p class="muted">Connecting…</p>`;
  const now = st.now?.[0];
  // A running scoped study reads its own (smaller) package, not the full national one.
  const pkg = now?.sections ? { ...st.package, est_tokens: now.est_tokens, sections: now.sections,
    samples: (st.package?.samples || []).filter(x => now.sections.some(s => s.label === x.label)) } : st.package;
  const drift = (Date.now() - st.receivedAt) / 1000;
  const rows = k => pkg?.sections?.find(s => s.key === k)?.rows || 0;
  const tape = (pkg?.samples || []).flatMap(s => [`── ${s.label} · ${fmt.int(s.rows)} rows ──`, s.header, ...s.lines.slice(0, 5)]);
  const off = tape.length ? (slide * 3) % tape.length : 0;
  const pi = now ? PHASES.indexOf(now.phase) : -1;
  const elapsed = now ? now.elapsed + drift : 0;
  return html`<section class="sq-now">
    <p class="sq-kicker">${now ? html`<span class="ps-dot is-live"></span> Live analysis` : 'Every question reads all of this'}</p>
    <h2 class="sq-q">${now ? `“${now.question}”` : 'One question. The whole country. One pass.'}</h2>
    ${now?.scope && html`<p class="sq-scale">Package for this study: <strong>${now.scope}</strong></p>`}
    ${pkg && html`<div class="sq-counters">
      <${Counter} big value=${pkg.est_tokens} label="tokens in one context" />
      <${Counter} value=${rows('counties')} label="counties" />
      <${Counter} value=${rows('tracts')} label="census tracts" />
      <${Counter} value=${rows('hospitals') + rows('health_centers') + rows('nursing_homes')} label="hospitals, clinics & nursing homes" />
    </div>
    <p class="sq-scale">That is about <strong>${fmt.int(pkg.est_tokens / NOVEL_TOKENS)} novels</strong> or <strong>${fmt.int(pkg.est_tokens / PAGE_TOKENS)} pages</strong>${' '}
      of data, read at once — no search, no retrieval, no sampling. SubQ Savant’s 4-million-token window holds it all.</p>`}

    ${now ? html`<div class="sq-run">
      <ol class="sq-phases">${PHASES.map((p, i) => html`<li class=${i < pi ? 'done' : i === pi ? 'on' : ''}><span></span>${phaseName(p)}</li>`)}</ol>
      <div class="sq-run-stats">
        <div><b>${dur(elapsed)}</b><span>elapsed</span></div>
        <div><b>${now.eta - elapsed > 20 ? `≈ ${dur(now.eta - elapsed)}` : 'any moment'}</b><span>left (from recent runs)</span></div>
        <div><b>${tok(now.reasoning_chunks * TOK_PER_CHUNK)}</b><span>reasoning tokens</span></div>
        <div><b>${tok(now.tokens || 0)}</b><span>answer tokens</span></div>
      </div>
      ${now.waiting > 0 && html`<p class="ps-warn">SubQ is at capacity · retrying in ${now.waiting}s</p>`}
      ${(now.partial?.title || now.partial?.regions?.length > 0) && html`<div class="sq-partial"><p class="sq-sub">Taking shape</p>
        ${now.partial.title && html`<strong>${now.partial.title}</strong>`}
        <div class="ps-chips">${(now.partial.regions || []).map(r => html`<span class="chip chip-static">${r}</span>`)}</div></div>`}
    </div>` : html`<p class="sq-idle">${st.cooldown > 0 ? `SubQ is cooling down — the next analysis starts in ${dur(Math.max(0, st.cooldown - drift))}.`
      : 'SubQ is ready. Ask a question in the chat and it becomes the next public analysis — everyone can watch it here.'}</p>`}

    ${tape.length > 0 && html`<div class="sq-tape" aria-label="Literal lines from the package SubQ reads">
      <p class="sq-sub">${now ? 'What SubQ is reading' : 'A peek inside the package'} <small>· real lines, sampled</small></p>
      <pre>${[0, 1, 2, 3, 4, 5, 6, 7].map(k => tape[(off + k) % tape.length]).join('\n')}</pre></div>`}

    ${pkg && html`<div class="sq-now-grid"><div><p class="sq-sub">Inside the package</p><${PackageBar} sections=${pkg.sections} total=${pkg.est_tokens} window=${pkg.window} /></div>
      <div class="sq-map"><${MiniMap} metric="shortage" label="Every county in the package" /><p class="sq-map-cap">All ${fmt.int(rows('counties'))} counties are in SubQ’s context at once</p></div></div>`}
    ${st.facts?.length > 0 && html`<button class="sq-fact" onClick=${() => openModal('facts')}><span>Did you know?</span> ${st.facts[Math.floor(slide / 3) % st.facts.length]} <em>More facts →</em></button>`}
  </section>`;
}

function Report({ id }) {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(false);
  const [focus, setFocus] = useState(null);
  useEffect(() => { fetchPublicResult(id).then(setR, () => setErr(true)); }, [id]);
  if (err) return html`<p class="muted">This analysis is no longer available.</p>`;
  if (!r) return html`<p class="muted">Loading the report…</p>`;
  const c = r.context || {};
  const go = fn => { closeModal(); fn(); };
  const rel = r.relationship;
  const view = focus || { metric: rel ? rel.x : r.metric, bivar: rel ? { x: rel.x, y: rel.y } : null, fips: r.flagged || [], zoom: false,
    label: `${METRICS[rel ? rel.x : r.metric]?.label || 'Result'}${rel ? ` × ${METRICS[rel.y]?.label}` : ''} · ${(r.flagged || []).length} counties flagged`,
    open: () => showFindings(r) };
  return html`<div class="sq-two">
  <article class="sq-report">
    <p class="sq-kicker">Analysis report</p>
    <h2 class="sq-q">“${r.question || r.title}”</h2>
    <h3 class="sq-title">${r.title}</h3>
    <div class="sq-actions">
      <button class="btn btn-primary" onClick=${() => go(() => playStory(r))}><${Icon} name="play" size=${16} /> Replay on the map</button>
      <button class="btn btn-ghost" onClick=${() => go(() => showFindings(r))}>Show results</button>
    </div>
    <div class="sq-counters">
      <${Counter} big value=${c.prompt_tokens || c.est_tokens} label=${(c.measured ? 'tokens SubQ read (measured)' : 'tokens (estimated)') + (c.scope ? ` · ${c.scope}` : '')} />
      <${Counter} value=${c.reasoning_tokens || 0} label="reasoning tokens" />
      <${Counter} value=${c.completion_tokens || 0} label="answer tokens" />
      <div class="sq-counter"><b>${dur(c.latency_s || 0)}</b><span>start to finish</span></div>
    </div>

    <h4 class="sq-h">What was sent to SubQ</h4>
    ${c.sections && html`<${PackageBar} sections=${c.sections} total=${c.prompt_tokens || c.est_tokens} window=${c.window} />`}
    <p class="sq-note">${fmt.int(c.rows || 0)} rows across ${c.sections?.length || 0} tables, data snapshot ${c.built_at || ''} — the whole United States in one context, not a handful of retrieved snippets.</p>
    ${r.evidence?.length > 0 && html`<ul class="sq-datasets">${r.evidence.map(d => html`<li><strong>${d.name}</strong> <span>${d.owner || ''}${d.vintage ? ` · ${d.vintage}` : ''}</span></li>`)}</ul>`}

    <h4 class="sq-h">What came back</h4>
    <p class="resp-summary">${r.summary}</p>
    ${r.standouts?.length > 0 && html`<p class="sq-sub">Stand-out facts</p>
      <ol class="standouts">${r.standouts.map((s, i) => html`<li><button class=${`standout ${focus?.key === `s${i}` ? 'is-on' : ''}`}
        onClick=${() => setFocus({ key: `s${i}`, metric: s.metric, fips: s.fips, zoom: true, label: s.title, open: () => showStandout(r, s) })}>
        <span class="st-num">${i + 1}</span><span class="st-body"><strong>${s.title}</strong><span>${s.fact}</span>
          <${SubQMini} a=${miniOf(r)} why=${s.why} compact link=${false} /></span>
        <${Icon} name="arrowR" size=${14} /></button></li>`)}</ol>`}
    ${r.relationship && mapApi.model && html`<p class="sq-sub">How ${METRICS[r.relationship.x]?.label} and ${METRICS[r.relationship.y]?.label} relate</p>
      <p>${r.relationship.summary}</p><${ScatterChart} model=${mapApi.model} rel=${r.relationship} year=${r.year} />`}
    <p class="sq-sub">Findings</p>
    <ul class="sq-findings">${(r.findings || []).map((f, i) => html`<li class=${focus?.key === `f${i}` ? 'is-on' : ''}><button class="text-link"
      onClick=${() => setFocus({ key: `f${i}`, metric: r.metric, fips: f.fips, zoom: true, label: `${f.region} · ${f.title}`, open: () => showFindings(r, f) })}><strong>${f.region}</strong> · ${f.title}</button><p>${f.text}</p></li>`)}</ul>
    ${r.transparency?.limitations?.length > 0 && html`<details class="sq-limits"><summary>Limitations</summary><ul>${r.transparency.limitations.map(l => html`<li>${l}</li>`)}</ul></details>`}
  </article>
  <aside class="sq-map">
    <${MiniMap} metric=${view.metric} bivar=${view.bivar} highlights=${view.fips} focus=${view.zoom ? view.fips : []} year=${r.year || 2024} label=${view.label} />
    <p class="sq-map-cap">${view.label}</p>
    <p class="sq-map-hint">${focus ? 'Click another fact or finding to move this map.' : 'Click a stand-out fact or finding to zoom this map.'}</p>
    <div class="sq-map-actions">
      <button class="btn btn-primary btn-sm" onClick=${() => go(view.open)}>Open on the big map</button>
      ${focus && html`<button class="btn btn-ghost btn-sm" onClick=${() => setFocus(null)}>Whole result</button>`}
    </div>
  </aside>
  </div>`;
}

// Stand-out facts from every public analysis, plus facts from the data itself.
export function FactsView() {
  const [d, setD] = useState(null);
  useEffect(() => { api('/public/facts').then(setD, () => setD({ standouts: [], data: [] })); }, []);
  if (!d) return html`<p class="muted">Loading facts…</p>`;
  const open = f => { closeModal(); showStandout({ question: f.analysis.question, title: f.analysis.title, metric: f.metric, topics: [f.topic] }, f); };
  return html`<div class="facts">
    ${d.data.length > 0 && html`<div class="facts-data">${d.data.map(t => html`<p class="fact-data"><span>From the data</span>${t}</p>`)}</div>`}
    ${d.standouts.length === 0 ? html`<p class="muted">Stand-out facts appear here as public analyses finish.</p>`
      : html`<div class="facts-grid">${d.standouts.map(f => html`<button class="fact-card" onClick=${() => open(f)}>
          <span class="fact-topic">${f.topic}</span>
          <strong>${f.title}</strong>
          <span class="fact-text">${f.fact}</span>
          <${SubQMini} a=${f.analysis} why=${f.why} compact link=${false} />
          <span class="fact-go">Show on map <${Icon} name="arrowR" size=${13} /></span>
        </button>`)}</div>`}
  </div>`;
}
