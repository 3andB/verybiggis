// The caption strip on the map, the analysis headline, and the shared public-status poller.
// Strip modes:
//  replay — narrates the analysis being played (scene caption, dots, controls)
//  live   — one-line ticker while SubQ analyses a public question (opens the SubQ pop-up)
//  idle   — the latest public analysis with a Replay button
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { app, useApp, toast, openModal } from '../../state/store.js';
import { api } from '../../services/http.js';
import { showFindings, playStory, pauseStory, resumeStory, stepStory, gotoScene, stopStory } from '../../state/actions.js';
import { Icon } from '../ui/Icon.js';

export const TOK_PER_CHUNK = 4.8; // measured: reasoning tokens per streamed reasoning step
export const dur = s => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s` : `${Math.max(0, Math.floor(s))}s`);
export const tok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${Math.round(n)}`);
export const OWN_JOB_KEY = 'vbg.job';
const SEEN_STORY = 'vbg.seenStory';

const resultCache = new Map();
export async function fetchPublicResult(id) {
  if (!resultCache.has(id)) resultCache.set(id, api(`/public/results/${id}`).catch(e => { resultCache.delete(id); throw e; }));
  return resultCache.get(id);
}

export async function loadPublicResult(id, { quiet, play } = {}) {
  try {
    const r = await fetchPublicResult(id);
    if (play) playStory(r); else showFindings(r);
    if (!quiet) toast(play ? 'Replaying this analysis on the map' : 'Showing this public analysis on the map');
    return r;
  } catch { toast('That analysis is no longer available', 'warn'); return null; }
}

// Shared poller: one per page, started by the strip.
function usePublicStatus() {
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
            // First visit to the map: play the latest analysis as a guided replay.
            if (top && a.route === 'explore' && !localStorage.getItem(SEEN_STORY) && !a.highlights.length && !a.selected) {
              localStorage.setItem(SEEN_STORY, '1');
              fetchPublicResult(top).then(r => playStory(r, { auto: true })).catch(() => {});
            }
          } else if (top && top !== seen.current) {
            const own = JSON.parse(localStorage.getItem(OWN_JOB_KEY) || 'null');
            if (own?.id !== top) {
              if (!a.selected && !a.story?.playing) loadPublicResult(top, { quiet: true, play: true }).then(r => r && toast(`New public analysis: ${r.title}`));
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

// The headline across the top of the map: what is live, and what is on the map.
export function AnalysisHeadline() {
  useTick();
  const st = useApp(s => s.publicStatus);
  const story = useApp(s => s.story);
  const label = useApp(s => s.highlightLabel);
  const question = useApp(s => s.highlightQuestion);
  const now = st?.now?.[0];
  const drift = st ? (Date.now() - st.receivedAt) / 1000 : 0;
  const reading = now ? (now.reasoning_chunks > 0 ? now.reasoning_chunks * TOK_PER_CHUNK : 0) : 0;
  const tokens = useCountUp(now ? (st.package?.est_tokens || 0) + reading : null);
  const current = story ? story.resp.title : (question ? label : null);
  if (!now && !current) return null;
  return html`<div class="headline" role="status">
    ${now && html`<button class="hl-live" onClick=${() => openModal('subq', { tab: 'now' })} title="Open the live analysis">
      <span class="hl-badge"><span class="ps-dot is-live"></span>Live analysis</span>
      <span class="hl-name">${now.question}</span>
      <span class="hl-stats"><b>${dur(now.elapsed + drift)}</b><b>${tok(tokens)} tokens</b><em>${phaseName(now.phase)}</em></span>
    </button>`}
    ${current && html`<div class="hl-current">
      <span class="hl-badge is-current">${story ? (story.playing ? '▶ Replaying' : 'Current analysis') : 'Current analysis'}</span>
      <span class="hl-name">${current}</span>
      ${story && html`<span class="hl-step">Scene ${story.i + 1} / ${story.scenes.length}</span>`}
    </div>`}
  </div>`;
}

const PHASE_NAMES = { queue: 'Waiting for its slot', sending: 'Sending the package', reading: 'Reading every county', reasoning: 'Reasoning',
  writing: 'Writing the answer', validating: 'Checking findings', waiting: 'Waiting for capacity' };
export const phaseName = p => PHASE_NAMES[p] || 'Working';

export function PublicStage() {
  usePublicStatus();
  useTick();
  const st = useApp(s => s.publicStatus);
  const story = useApp(s => s.story);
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
      <h3 class="strip-title">${c.title}</h3>
      ${c.text && html`<p class="strip-text">${c.text}</p>`}
      ${c.why && html`<p class="strip-why"><strong>Why it stands out:</strong> ${c.why}</p>`}
      ${c.note && html`<p class="strip-note">${c.note}</p>`}
      ${story.auto && story.i === 0 && html`<p class="strip-note strip-hello">New here? This is a replay of a real SubQ Savant analysis of the whole country.
        Touch the map to explore on your own, open <strong>Analyses</strong> for more, or ask your own question in the chat.</p>`}
      <footer class="strip-foot">
        <button class="icon-btn" aria-label="Previous scene" onClick=${() => stepStory(-1)} disabled=${story.i === 0}><${Icon} name="chevL" size=${16} /></button>
        <button class="icon-btn" aria-label=${story.playing ? 'Pause replay' : 'Play replay'} onClick=${story.playing ? pauseStory : resumeStory}><${Icon} name=${story.playing ? 'pause' : 'play'} size=${16} /></button>
        <button class="icon-btn" aria-label="Next scene" onClick=${() => stepStory(1)} disabled=${story.i >= story.scenes.length - 1}><${Icon} name="chevR" size=${16} /></button>
        <ol class="strip-dots" aria-label="Scenes">${story.scenes.map((s, i) => html`<li><button class=${`${i === story.i ? 'is-on' : ''} k-${s.kind}`}
          aria-label=${`Scene ${i + 1}: ${s.label}`} aria-current=${i === story.i ? 'step' : undefined} onClick=${() => gotoScene(i)}></button></li>`)}</ol>
        <button class="text-link small" onClick=${() => openModal('subq', { tab: 'past', id: story.resp.job_id })}>Full report</button>
      </footer>
      ${story.playing && html`<i class="strip-progress" key=${`${story.i}`} style=${`animation-duration:${sc.duration}ms`}></i>`}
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
