// The caption strip on the map, the analysis headline, and the shared public-status poller.
// Strip modes:
//  replay — narrates the analysis being played (scene caption, dots, controls)
//  live   — one-line ticker while SubQ analyses a public question (opens the SubQ pop-up)
//  idle   — the latest public analysis with a Replay button
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { app, useApp, toast, openModal } from '../../state/store.js';
import { api } from '../../services/http.js';
import { showFindings, playStory, pauseStory, resumeStory, stepStory, gotoScene, stopStory, fetchPublicResult, miniOf,
  olderAnalysis, newerAnalysis, playShow } from '../../state/actions.js';
import { SHOT, SHOT_SCENE } from '../../state/shot.js';
export { fetchPublicResult };
import { Icon } from '../ui/Icon.js';

export const TOK_PER_CHUNK = 4.8; // measured: reasoning tokens per streamed reasoning step
export const dur = s => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s` : `${Math.max(0, Math.floor(s))}s`);
export const tok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${Math.round(n)}`);
export const OWN_JOB_KEY = 'vbg.job';
const SEEN_STORY = 'vbg.seenStory';

export async function loadPublicResult(id, { quiet, play } = {}) {
  try {
    const r = await fetchPublicResult(id);
    if (play) playStory(r, { show: true }); else showFindings(r);
    if (!quiet) toast(play ? 'Replaying this analysis on the map' : 'Showing this public analysis on the map');
    return r;
  } catch { toast('That analysis is no longer available', 'warn'); return null; }
}

// Shared poller: one per page, started by the strip.
export function usePublicStatus() {
  const seen = useRef(null);
  useEffect(() => {
    let alive = true, timer;
    const poll = async () => {
      if (!document.hidden) {
        try {
          const s = await api('/public/status');
          if (!alive) return;
          s.receivedAt = Date.now();
          app.set({ publicStatus: s });
          const top = s.latest?.[0]?.id;
          const a = app.get();
          if (seen.current == null) {
            // Every visit to the map: play the latest analysis right away (the welcome note only on the first visit).
            const pick = a.pendingPlay || top;   // the Library's "Play on the map" choice, else the newest
            if (pick && a.route === 'explore' && !a.story && a.view !== 'state') {
              app.set({ pendingPlay: null });
              const first = !localStorage.getItem(SEEN_STORY);
              localStorage.setItem(SEEN_STORY, '1');
              fetchPublicResult(pick).then(r => { if (!app.get().story) playStory(r, { auto: first && !SHOT, show: true, start: SHOT ? Math.min(SHOT_SCENE, 99) : 0 }); }).catch(() => {});
            }
          } else if (top && top !== seen.current) {
            const own = JSON.parse(localStorage.getItem(OWN_JOB_KEY) || 'null');
            if (own?.id !== top) {
              if (!a.selected && !a.story?.playing && a.view !== 'state') loadPublicResult(top, { quiet: true, play: true }).then(r => r && toast(`New public analysis: ${r.title}`));
              else toast(`New public analysis finished: ${s.latest[0].title || s.latest[0].question}`);
            }
          }
          seen.current = top || 0;
        } catch { /* keep the last status */ }
      }
      timer = setTimeout(poll, 2500);
    };
    poll();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
}

// Re-render every second for timers.
export function useTick(ms = 1000) {
  const [, t] = useState(0);
  useEffect(() => { const i = setInterval(() => t(x => x + 1), ms); return () => clearInterval(i); }, []);
}

// Count up smoothly to a target number (for headline token counters).
export function useCountUp(target, ms = 1400) {
  const [v, setV] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (target == null) return;
    const start = from.current, t0 = performance.now();
    let raf;
    const step = now => {
      const t = Math.min(1, (now - t0) / ms);
      const x = start + (target - start) * (1 - (1 - t) ** 3);
      setV(x); from.current = x;
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return v;
}

// The SubQ mini analysis shown under every stand-out fact: where it came from and what SubQ did.
export function SubQMini({ a, why, compact, link = true }) {
  if (!a && !why) return null;
  return html`<div class=${`sq-mini ${compact ? 'is-compact' : ''}`}>
    ${why && html`<p class="sq-mini-why"><strong>Why it stands out:</strong> ${why}</p>`}
    ${a && html`<p class="sq-mini-meta"><span class="sq-mini-badge">SubQ Savant</span>
      ${a.id && link ? html`<button class="text-link" onClick=${e => { e.stopPropagation(); openModal('subq', { tab: 'past', id: a.id }); }}>${a.title || 'analysis'}</button>` : html`<span>${a.title || ''}</span>`}
      ${a.prompt_tokens ? html`<span>read <b>${tok(a.prompt_tokens)}</b> tokens</span>` : ''}
      ${a.latency_s ? html`<span><b>${dur(a.latency_s)}</b></span>` : ''}
      ${a.reasoning_tokens ? html`<span><b>${tok(a.reasoning_tokens)}</b> reasoning</span>` : ''}</p>`}
  </div>`;
}

// Row 1, the very top of the map: Current analysis (with the stand-out fact tour) · Live analysis · SubQ · Facts.
export function TitleBar({ topicName }) {
  useTick();
  const st = useApp(s => s.publicStatus);
  const story = useApp(s => s.story);
  const at = useApp(s => s.analysisTour);
  const ma = useApp(s => s.mapAnalysis);
  const now = st?.now?.[0];
  const drift = st ? (Date.now() - st.receivedAt) / 1000 : 0;
  const reading = now ? now.reasoning_chunks * TOK_PER_CHUNK : 0;
  const tokens = useCountUp(now ? (now.est_tokens || st.package?.est_tokens || 0) + reading : null);
  const pos = at && at.i >= 0 ? at.i : (st?.latest || []).findIndex(r => r.id === ma?.id);
  const playPause = () => (story?.playing ? pauseStory() : playShow());
  return html`<div class="titlebar">
    <div class="tb-current">
      <span class="hl-badge is-current">${story?.playing ? '▶ Replaying' : ma ? (pos > 0 ? 'Past analysis' : 'Current analysis') : topicName}</span>
      <div class="tb-text">
        <span class="hl-name tb-fade" key=${ma?.id || 'none'}>${ma ? (ma.title || ma.question) : 'Press ▶ to replay what SubQ found, or ask your own question'}</span>
        ${story?.playing && story.show ? html`<span class="tb-sub tb-next">Next analysis in <b>${dur(showRemaining(story).left)}</b>${story.next ? html` · <span class="tb-next-title">${story.next.title}</span>` : ''}</span>`
          : story ? html`<span class="tb-sub">${pos >= 0 ? `Analysis ${pos + 1}${at ? ` of ${at.list.length}${at.list.length >= 30 ? '+' : ''}` : ''} · ` : ''}Scene ${story.i + 1} of ${story.scenes.length} · ${story.scenes[story.i].label}</span>` : ''}
      </div>
      ${story?.playing && story.show && html`<${AnalysisCountdown} />`}
      <div class="tb-nav" role="group" aria-label="Step through SubQ analyses">
        <button class="icon-btn" aria-label="Older analysis" title="Older analysis" onClick=${olderAnalysis}><${Icon} name="chevL" size=${18} /></button>
        <button class="icon-btn" aria-label=${story?.playing ? 'Pause the replay' : 'Play the replay'} onClick=${playPause}><${Icon} name=${story?.playing ? 'pause' : 'play'} size=${16} /></button>
        <button class="icon-btn" aria-label="Newer analysis" title="Newer analysis" onClick=${newerAnalysis}><${Icon} name="chevR" size=${18} /></button>
      </div>
    </div>
    ${now && html`<button class="tb-live hl-live" onClick=${() => openModal('subq', { tab: 'now' })} title="Watch the live analysis">
      <span class="tl-row"><span class="hl-badge"><span class="ps-dot is-live"></span>Live analysis</span>
        <span class="hl-stats"><b>${dur(now.elapsed + drift)}</b><b>${tok(tokens)} tokens</b><em>${phaseName(now.phase)}</em></span></span>
      <span class="hl-name">${now.question}</span>
    </button>`}
  </div>`;
}


// The bar and label counting down to the next scene (or, at the end of a show, the next analysis).
const KIND_NAMES = { intro: 'The question', relationship: 'Two indicators together', finding: 'Finding', standout: 'Stand-out fact', timeline: 'Over time', end: 'Your turn' };
export function nextLabel(story) {
  const nx = story.scenes[story.i + 1];
  if (!nx) return story.show ? 'Next analysis' : 'End of replay';
  const same = story.scenes.filter(x => x.kind === nx.kind);
  return `Next: ${KIND_NAMES[nx.kind] || nx.kind}${same.length > 1 ? ` ${same.indexOf(nx) + 1} of ${same.length}` : ''}`;
}
export function Countdown({ story, slim }) {
  const sc = story.scenes[story.i];
  const left = Math.max(0, Math.ceil(((story.at || Date.now()) + sc.duration - Date.now()) / 1000));
  return html`<div class=${`countdown ${slim ? 'is-slim' : ''}`} aria-hidden=${slim ? 'true' : undefined}>
    ${!slim && html`<span class="cd-label">${nextLabel(story)} · <b>${left}s</b></span>`}
    <i class="cd-track"><${SmoothBar} frac=${sceneFrac} /></i>
  </div>`;
}

// The title's clock: time until the show hands over to the next analysis (all remaining scenes).
export function showRemaining(story) {
  const total = story.scenes.reduce((t, x) => t + x.duration, 0);
  const before = story.scenes.slice(0, story.i).reduce((t, x) => t + x.duration, 0);
  const elapsed = Math.min(total, before + (story.at ? Date.now() - story.at : 0));
  return { total, elapsed, left: Math.max(0, (total - elapsed) / 1000) };
}
export function AnalysisCountdown() {
  return html`<div class="countdown is-slim is-analysis" aria-hidden="true">
    <i class="cd-track"><${SmoothBar} frac=${analysisFrac} /></i>
  </div>`;
}

// Both bars are drawn every animation frame straight from the show's clock (scene start + durations),
// so they move smoothly and can never drift from the real scene timers.
export const sceneFrac = () => {
  const st = app.get().story;
  if (!st?.at) return 0;
  return (Date.now() - st.at) / st.scenes[st.i].duration;
};
const analysisFrac = () => {
  const st = app.get().story;
  if (!st) return 0;
  const { total, elapsed } = showRemaining(st);
  return elapsed / total;
};
export function SmoothBar({ frac }) {
  const el = useRef();
  useEffect(() => {
    let raf;
    const frame = () => {
      if (el.current) el.current.style.transform = `scaleX(${Math.max(0, Math.min(1, frac()))})`;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [frac]);
  return html`<i class="cd-bar is-live" ref=${el}></i>`;
}

const PHASE_NAMES = { queue: 'Waiting for its slot', sending: 'Sending the package', reading: 'Reading every county', reasoning: 'Reasoning',
  writing: 'Writing the answer', validating: 'Checking findings', waiting: 'Waiting for capacity' };
export const phaseName = p => PHASE_NAMES[p] || 'Working';

export function PublicStage() {
  usePublicStatus();
  useTick();
  const st = useApp(s => s.publicStatus);
  const story = useApp(s => s.story);
  const view = useApp(s => s.view);
  if (view === 'state' && !story?.resp?.state) return null;   // State View: only a state study replay
  if (!st && !story) return null;
  const drift = st ? (Date.now() - st.receivedAt) / 1000 : 0;
  const now = st?.now?.[0];

  if (story) {
    const sc = story.scenes[story.i];
    const c = sc.caption;
    return html`<section class="strip float-panel is-story" aria-live="polite" aria-label="Analysis replay">
      <header class="strip-head">
        <span class="strip-kicker">${c.kicker}</span>
        <button class="icon-btn strip-x" aria-label="Close replay" onClick=${stopStory}><${Icon} name="x" size=${15} /></button>
      </header>
      <div class="strip-scene" key=${`${story.resp.job_id ?? story.resp.id}-${story.i}`}>
      <h3 class="strip-title">${c.title}</h3>
      ${c.text && html`<p class="strip-text">${c.text}</p>`}
      </div>
      ${sc.kind === 'standout' ? html`<${SubQMini} a=${miniOf(story.resp)} why=${c.why} />` : c.why && html`<p class="strip-why"><strong>Why it stands out:</strong> ${c.why}</p>`}
      ${c.note && html`<p class="strip-note">${c.note}</p>`}
      ${story.auto && story.i === 0 && !story.resp.state && html`<p class="strip-note strip-hello">New here? This is a replay of a real SubQ Savant analysis of the whole country.
        Touch the map to explore on your own, open <strong>Analyses</strong> for more, or ask your own question in the chat.</p>`}
      <footer class="strip-foot">
        <button class="icon-btn" aria-label="Previous scene" onClick=${() => stepStory(-1)} disabled=${story.i === 0}><${Icon} name="chevL" size=${16} /></button>
        <button class="icon-btn" aria-label=${story.playing ? 'Pause replay' : 'Play replay'} onClick=${story.playing ? pauseStory : resumeStory}><${Icon} name=${story.playing ? 'pause' : 'play'} size=${16} /></button>
        <button class="icon-btn" aria-label="Next scene" onClick=${() => stepStory(1)} disabled=${story.i >= story.scenes.length - 1}><${Icon} name="chevR" size=${16} /></button>
        <ol class="strip-dots" aria-label="Scenes">${story.scenes.map((s, i) => html`<li><button class=${`${i === story.i ? 'is-on' : ''} k-${s.kind}`}
          aria-label=${`Scene ${i + 1}: ${s.label}`} aria-current=${i === story.i ? 'step' : undefined} onClick=${() => gotoScene(i)}></button></li>`)}</ol>
        ${story.resp.state
          ? html`<button class="text-link small" onClick=${() => { pauseStory(); app.set({ stateStudyOpen: story.resp.category }); }}>Full study</button>`
          : html`<button class="text-link small" onClick=${() => openModal('subq', { tab: 'past', id: story.resp.job_id })}>Full report</button>`}
      </footer>
      ${story.playing && html`<${Countdown} story=${story} />`}
    </section>`;
  }

  if (now) {
    return html`<button class="strip float-panel is-live" onClick=${() => openModal('subq', { tab: 'now' })} aria-label="SubQ is analysing now: open details">
      <span class="ps-dot is-live"></span>
      <span class="strip-line"><strong>${phaseName(now.phase)}</strong> · ${dur(now.elapsed + drift)}
        ${now.reasoning_chunks > 0 ? ` · ≈ ${tok(now.reasoning_chunks * TOK_PER_CHUNK)} reasoning tokens` : ''}</span>
      <span class="strip-meta">Watch it live →</span>
    </button>`;
  }

  const last = st?.latest?.[0];
  if (!last) return null;
  return html`<div class="strip float-panel is-idle">
    <span class="ps-dot"></span>
    <span class="strip-line"><small>Latest analysis</small> ${last.title || last.question}</span>
    <button class="btn btn-ghost btn-sm" onClick=${() => loadPublicResult(last.id, { play: true, quiet: true })}><${Icon} name="play" size=${14} /> Replay</button>
  </div>`;
}
