// The right-hand column of the map: what SubQ is reading (raw numbers), the queue, and the SubQ Analysis window.
import { html, useEffect, useState } from '../../lib/preact.js';
import { app, useApp, openModal, statusOf } from '../../state/store.js';
import { STATES } from '../../data/geography.js';
import { fetchPublicResult, gotoFact, gotoStateFact, playStateStudy, stateStudyList } from '../../state/actions.js';
import { api } from '../../services/http.js';
import { useTick, useCountUp, dur, tok, phaseName, TOK_PER_CHUNK } from './PublicStage.js';
import { SECTION_COLORS } from './SubQShowcase.js';
import { Icon } from '../ui/Icon.js';
import { fmt } from '../../lib/util.js';

const WINDOW = 4_000_000;
const PHASES = ['sending', 'reading', 'reasoning', 'writing', 'validating'];
const FEATURES = ['One pass · no retrieval', '4M-token window', 'Every county & tract in context', 'Streams its reasoning', 'Structured JSON answer'];
const rowsOf = (sections, key) => sections?.find(s => s.key === key)?.rows || 0;

function Num({ value, label, big }) {
  const v = useCountUp(value);
  return html`<div class=${`pn ${big ? 'is-big' : ''}`}><b>${big ? tok(v) : fmt.int(v)}</b><span>${label}</span></div>`;
}

// Raw numbers: what was pulled from GeoAmCan and sent to SubQ.
export function PackageNumbers() {
  const pkg = useApp(s => statusOf(s)?.package);
  const stateName = useApp(s => (s.view === 'state' && s.stateFips ? STATES[s.stateFips][0] : null));
  if (!pkg) return null;
  const s = pkg.sections;
  const geo = pkg.geo;
  const owners = [...new Set((pkg.datasets || []).map(d => d.owner.replace('U.S. Census Bureau', 'Census').split(' ')[0]).filter(o => o && !/verybiggis/i.test(o)))];
  return html`<section class="rs-panel pnums float-panel" aria-label="What SubQ reads for every question">
    <p class="rs-kicker">${stateName ? `GeoAmCan → ${stateName} evidence` : 'GeoAmCan → one SubQ context'}</p>
    <div class="pn-grid">
      ${stateName && !pkg.est_tokens ? html`<${Num} big value=${pkg.rows} label="records pulled for this state" />`
        : html`<${Num} big value=${pkg.est_tokens} label=${stateName ? 'tokens per state study' : 'tokens per question'} />`}
      <${Num} value=${geo?.counties ?? rowsOf(s, 'counties')} label="counties" />
      <${Num} value=${geo?.tracts ?? rowsOf(s, 'tracts')} label="census tracts" />
      <${Num} value=${geo?.hospitals ?? rowsOf(s, 'hospitals')} label="hospitals" />
      <${Num} value=${geo?.health_centers ?? rowsOf(s, 'health_centers')} label="health-center sites" />
      ${!stateName && html`<${Num} value=${rowsOf(s, 'nursing_homes')} label="nursing homes" />`}
      <${Num} value=${pkg.rows} label=${stateName ? 'evidence records' : 'rows of data'} />
      <${Num} value=${(pkg.datasets || []).length} label="source datasets" />
    </div>
    ${owners.length > 0 && html`<p class="pn-src">Sources: ${owners.join(' · ')}</p>`}
  </section>`;
}

// The public line: who is next.
export function QueuePanel() {
  useTick();
  const st = useApp(statusOf);
  const stateName = useApp(s => (s.view === 'state' && s.stateFips ? STATES[s.stateFips][0] : null));
  const fips = useApp(s => s.stateFips);
  const cur = useApp(s => s.story?.resp?.studyId);
  useApp(s => s.stateDetail);
  if (!st) return null;
  const all = stateName ? stateStudyList(fips) : [];
  const at = all.findIndex(x => x.id === cur);
  const nextUp = all.length > 1 ? [1, 2, 3].map(d => all[(at + d + all.length) % all.length]).filter((x, j, a) => x.id !== cur && a.indexOf(x) === j) : [];
  const drift = (Date.now() - st.receivedAt) / 1000;
  const line = st.line || [];
  const now = st.now?.[0];
  const cool = Math.max(0, (st.cooldown || 0) - drift);
  const ask = () => app.set({ panelOpen: true, mobileSheet: true });
  return html`<section class="rs-panel queue float-panel" aria-label="Next questions for SubQ">
    <p class="rs-kicker">${stateName ? (line.length ? `${stateName} studies in line` : `Next ${stateName} studies`) : 'Next questions'}${line.length ? html` <em>${line.length} waiting</em>` : ''}</p>
    ${line.length > 0 ? html`<ol class="q-list">${line.slice(0, 4).map(l => html`<li><span class="q-pos">#${l.position}</span>
        <span class="q-text">${l.question}</span><small>${dur(l.waiting + drift)}</small></li>`)}</ol>`
      : stateName && nextUp.length ? html`<ol class="q-list">${nextUp.map(x => html`<li><button class="q-play" onClick=${() => playStateStudy(fips, x.id)}>
          <${Icon} name="play" size=${12} /><span class="q-text">${x.title}</span></button></li>`)}</ol>`
      : stateName ? html`<p class="q-empty">${now ? `SubQ is running a ${stateName} study now.` : `No ${stateName} studies waiting. Ask about ${stateName} in the chat.`}</p>`
      : html`<p class="q-empty">${now ? 'Nobody waiting — ask now and yours runs next.' : cool > 0 ? `Next slot opens in ${dur(cool)}.` : 'SubQ is free — your question would run right away.'}</p>`}
    ${line.length > 0 && cool > 0 && !now && html`<p class="q-empty">Next one starts in ${dur(cool)}.</p>`}
    <button class="text-link small" onClick=${ask}>Ask in the chat →</button>
  </section>`;
}

function Gauge({ sections, used }) {
  const R = 42, C = 2 * Math.PI * R;
  const sum = sections.reduce((a, s) => a + (s.est_tokens || 0), 0) || 1;
  const frac = Math.min(1, (used || sum) / WINDOW);
  let off = 0;
  return html`<svg class="sw-gauge" viewBox="0 0 100 100" role="img" aria-label=${`${Math.round(frac * 100)}% of SubQ's 4M-token window`}>
    <circle cx="50" cy="50" r=${R} class="g-track" />
    ${sections.map(s => {
      const len = (s.est_tokens / sum) * frac * C;
      const el = html`<circle cx="50" cy="50" r=${R} class="g-seg" stroke=${SECTION_COLORS[s.key] || '#888'}
        stroke-dasharray=${`${len} ${C - len}`} stroke-dashoffset=${-off} />`;
      off += len; return el;
    })}
    <text x="50" y="47" class="g-pct">${Math.round(frac * 100)}%</text>
    <text x="50" y="60" class="g-sub">of 4M window</text>
  </svg>`;
}

// The SubQ Analysis window (bottom-right): how SubQ did the analysis on the map, or what it is doing live.
export function SubQWindow() {
  useTick();
  const st = useApp(statusOf);
  const stateName = useApp(s => (s.view === 'state' && s.stateFips ? STATES[s.stateFips][0] : null));
  const ma = useApp(s => s.mapAnalysis);
  const story = useApp(s => s.story);
  const [open, setOpen] = useState(() => localStorage.getItem('vbg.subqwin') !== 'closed');
  const [fetched, setR] = useState(null);
  const stateResp = useApp(s => (s.view === 'state' && s.stateResp?.state === s.stateFips ? s.stateResp : null));
  const playingState = stateName ? (story?.resp?.state ? story.resp : stateResp) : null;   // the full study on the map
  const id = playingState ? null : (stateName ? null : ma?.id) || st?.latest?.[0]?.id;
  useEffect(() => { if (id) fetchPublicResult(id).then(setR, () => setR(null)); else setR(null); }, [id]);
  const r = playingState || fetched;
  const now = st?.now?.[0];
  const ctx = r?.context;
  const tokens = useCountUp(now ? (now.est_tokens || st.package?.est_tokens || 0) : ctx?.prompt_tokens || null);
  const reasoning = useCountUp(now ? now.reasoning_chunks * TOK_PER_CHUNK : ctx?.reasoning_tokens || null);
  const answer = useCountUp(now ? now.tokens || 0 : ctx?.completion_tokens || null);
  if (!st && !r) return null;
  const toggle = () => { localStorage.setItem('vbg.subqwin', open ? 'closed' : 'open'); setOpen(!open); };
  const more = () => (stateName ? openModal('stateSubq', { fips: app.get().stateFips, sid: playingState?.studyId || null })
    : openModal('subq', now ? { tab: 'now' } : { tab: 'past', id }));
  const drift = st ? (Date.now() - st.receivedAt) / 1000 : 0;
  const sections = now ? now.sections || st.package?.sections || [] : ctx?.sections || [];
  const s = sections;

  if (!open) {
    return html`<button class=${`subq-win is-mini float-panel ${now ? 'is-live' : ''}`} onClick=${toggle} aria-expanded="false">
      <span class=${`ps-dot ${now ? 'is-live' : ''}`}></span><strong>SubQ</strong>
      <span>${now ? `${phaseName(now.phase)} · ${dur(now.elapsed + drift)}` : ctx ? `${tok(ctx.prompt_tokens || ctx.est_tokens)} tokens · ${dur(ctx.latency_s || 0)}` : 'Analysis'}</span>
      <em onClick=${e => { e.stopPropagation(); more(); }}>MORE</em></button>`;
  }

  const isState = r?.kind === 'state_study' || now?.scope && stateName;
  const brief = isState && !now && r && ctx
    ? html`SubQ Savant read ${fmt.int(ctx.records || 0)} records from ${ctx.datasets} GeoAmCan datasets for ${stateName}${' '}
      — <b>${tok(ctx.prompt_tokens)} tokens in a single request, ${Math.round((ctx.utilization || 0) * 100)}% of the 4M window</b>${' '}
      — reasoned for ${tok(ctx.reasoning_tokens || 0)} tokens over ${dur(ctx.latency_s || 0)} and returned ${Array.isArray(r.discoveries) ? r.discoveries.length : r.discoveries || 0} validated discoveries${Array.isArray(r.standouts) ? ` and ${r.standouts.length} stand-out facts` : ''}.`
    : isState && now
    ? html`SubQ Savant is reading ${stateName}'s complete evidence for${' '}<q>${now.question}</q>${' '}in a single request.`
    : now
    ? html`SubQ is reading ${fmt.int(rowsOf(s, 'counties'))} counties, ${fmt.int(rowsOf(s, 'tracts'))} census tracts and${' '}
      ${fmt.int(rowsOf(s, 'hospitals') + rowsOf(s, 'health_centers') + rowsOf(s, 'nursing_homes'))} facilities in one context to answer${' '}
      <q>${now.question}</q>.`
    : r && ctx ? html`SubQ read ${fmt.int(rowsOf(s, 'counties'))} counties, ${fmt.int(rowsOf(s, 'tracts'))} census tracts and${' '}
      ${fmt.int(rowsOf(s, 'hospitals') + rowsOf(s, 'health_centers') + rowsOf(s, 'nursing_homes'))} facilities —${' '}
      <b>${tok(ctx.prompt_tokens || ctx.est_tokens)} tokens across ${s.length} tables in a single pass</b> — reasoned for${' '}
      ${tok(ctx.reasoning_tokens || 0)} tokens over ${dur(ctx.latency_s || 0)}, and returned ${(r.findings || []).length} findings,${' '}
      ${(r.standouts || []).length} stand-out facts and ${(r.flagged || []).length} flagged counties.`
    : stateName ? html`No ${stateName} study has finished yet. Each study sends ${stateName}'s complete GeoAmCan evidence for one topic
      to SubQ Savant in a single request of up to 4M tokens. The tokens, reasoning and timing measured on that run appear here.` : null;

  return html`<section class=${`subq-win float-panel ${now ? 'is-live' : ''}`} aria-label="SubQ analysis">
    <header class="sw-head">
      <span class=${`ps-dot ${now ? 'is-live' : 'is-on'}`}></span>
      <div><strong>SubQ Savant analysis</strong><small>${now ? `Live now${now.scope ? ` · ${now.scope}` : ''}` : r ? r.title : stateName ? `${stateName} · subq-savant-1.4` : 'subq-savant-1.4'}</small></div>
      <button class="icon-btn" aria-label="Minimise SubQ analysis" onClick=${toggle}><${Icon} name="chevD" size=${16} /></button>
    </header>
    <div class="sw-body">
      ${s.length > 0 && !(stateName && !r && !now) && html`<${Gauge} sections=${s} used=${now ? now.est_tokens || st.package?.est_tokens : ctx?.prompt_tokens} />`}
      ${stateName && !r && !now ? html`<div class="sw-stats">
        <div><b>—</b><span>tokens read</span></div><div><b>—</b><span>reasoning tokens</span></div>
        <div><b>—</b><span>answer tokens</span></div><div><b>—</b><span>start to finish</span></div>
      </div>` : html`<div class="sw-stats">
        <div><b>${tok(tokens)}</b><span>${now ? 'tokens in context' : 'tokens read'}</span></div>
        <div><b>${tok(reasoning)}</b><span>reasoning tokens</span></div>
        <div><b>${tok(answer)}</b><span>answer tokens</span></div>
        <div><b>${now ? dur(now.elapsed + drift) : dur(ctx?.latency_s || 0)}</b><span>${now ? 'elapsed' : 'start to finish'}</span></div>
      </div>`}
    </div>
    ${now && html`<ol class="sw-phases">${PHASES.map((p, i) => { const pi = PHASES.indexOf(now.phase); return html`<li class=${i < pi ? 'done' : i === pi ? 'on' : ''} title=${phaseName(p)}><span></span></li>`; })}</ol>
      <p class="sw-phase">${phaseName(now.phase)}${now.partial?.title ? html` · <b>${now.partial.title}</b>` : ''}</p>`}
    ${brief && html`<p class="sw-brief">${brief}</p>`}
    ${story && !now && html`<p class="sw-scene"><span>Now showing</span> ${story.scenes[story.i].label}</p>`}
    ${st?.line?.length > 0 && html`<p class="sw-queue"><span>Next</span> “${st.line[0].question}”${st.line.length > 1 ? ` +${st.line.length - 1} more` : ''}</p>`}
    <div class="sw-feats">${FEATURES.map(f => html`<span>${f}</span>`)}</div>
    <button class="btn btn-primary btn-sm sw-more" onClick=${more}>MORE <${Icon} name="arrowR" size=${14} /></button>
  </section>`;
}

// Stand-out facts card (right column, under Next questions): browse every fact SubQ has found; click to fly there.
let factsCache = null;
export function FactsCard() {
  const latest = useApp(s => s.publicStatus?.latest?.[0]?.id);
  const tour = useApp(s => s.factTour);
  const stateName = useApp(s => (s.view === 'state' && s.stateFips ? STATES[s.stateFips][0] : null));
  const stateFacts = useApp(s => (s.view === 'state' ? statusOf(s)?.facts : null));
  const [national, setFacts] = useState(factsCache);
  const [i, setI] = useState(0);
  useEffect(() => { api('/public/facts').then(d => { factsCache = d.standouts || []; setFacts(factsCache); }, () => {}); }, [latest]);
  const facts = stateName ? stateFacts : national;
  if (stateName && !facts?.length) {
    return html`<section class="rs-panel facts-card float-panel" aria-label="Stand-out facts">
      <p class="rs-kicker"><span><${Icon} name="star" size=${12} /> Stand-out facts</span><em>${stateName}</em></p>
      <p class="q-empty">Stand-out facts SubQ finds in ${stateName}'s evidence appear here as its studies complete.</p>
    </section>`;
  }
  if (!facts?.length) return null;
  const k = !stateName && tour && tour.i >= 0 ? tour.i : i;
  const f = facts[((k % facts.length) + facts.length) % facts.length];
  const go = d => {
    const n = (k + d + facts.length) % facts.length;
    setI(n);
    if (stateName) { gotoStateFact(facts[n]); return; }   // State View: fly to the fact's counties in this state
    if (!app.get().factTour) app.set({ factTour: { facts, i: -1, playing: false } });
    gotoFact(n);
  };
  return html`<section class="rs-panel facts-card float-panel" aria-label="Stand-out facts">
    <p class="rs-kicker"><span><${Icon} name="star" size=${12} /> Stand-out facts</span><em>${facts.length} found by SubQ${stateName ? ` in ${stateName}` : ''}</em></p>
    <button class="fc-fact" onClick=${() => go(0)} title="Show this fact on the map">
      <b>${f.title}</b><span>${f.fact || f.text || ''}</span></button>
    <div class="fc-nav">
      <button class="icon-btn" aria-label="Previous fact" onClick=${() => go(-1)}><${Icon} name="chevL" size=${16} /></button>
      <small>${(k % facts.length) + 1} / ${facts.length}</small>
      <button class="icon-btn" aria-label="Next fact" onClick=${() => go(1)}><${Icon} name="chevR" size=${16} /></button>
      <button class="text-link small" onClick=${() => openModal('facts')}>All facts →</button>
    </div>
  </section>`;
}
