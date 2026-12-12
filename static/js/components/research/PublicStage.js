// The public analysis stage: what SubQ is analysing right now, who is next, and the latest results.
// Everyone sees the same stage; each visitor's chat stays private.
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { app, toast } from '../../state/store.js';
import { api } from '../../services/http.js';
import { showFindings } from '../../state/actions.js';
import { fmt } from '../../lib/util.js';

const PHASES = [
  ['sending', 'Sending the package'],
  ['reading', 'Reading every county'],
  ['reasoning', 'Reasoning'],
  ['writing', 'Writing the answer'],
  ['validating', 'Checking findings'],
];
const TOK_PER_CHUNK = 4.8; // measured: reasoning tokens per streamed reasoning step
const dur = s => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s` : `${Math.max(0, Math.floor(s))}s`);
const tok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${Math.round(n)}`);
export const OWN_JOB_KEY = 'vbg.job';

export async function loadPublicResult(id, { quiet } = {}) {
  try {
    const r = await api(`/public/results/${id}`);
    showFindings(r);
    if (!quiet) toast('Showing this public analysis on the map');
    return r;
  } catch { toast('That analysis is no longer available', 'warn'); return null; }
}

export function PublicStage() {
  const [st, setSt] = useState(null);
  const [at, setAt] = useState(Date.now());
  const [, tick] = useState(0);
  const [open, setOpen] = useState(() => localStorage.getItem('vbg.stage') !== 'closed');
  const [slide, setSlide] = useState(0);
  const seen = useRef(null);

  useEffect(() => {
    let alive = true, timer;
    const poll = async () => {
      if (!document.hidden) {
        try {
          const s = await api('/public/status');
          if (!alive) return;
          setSt(s); setAt(Date.now());
          const top = s.latest?.[0]?.id;
          if (seen.current != null && top && top !== seen.current) {
            const own = JSON.parse(localStorage.getItem(OWN_JOB_KEY) || 'null');
            if (own?.id !== top) {
              if (!app.get().selected) loadPublicResult(top, { quiet: true }).then(r => r && toast(`New public analysis: ${r.title}`));
              else toast(`New public analysis finished: ${s.latest[0].title || s.latest[0].question}`);
            }
          }
          if (top) seen.current = top;
          else if (seen.current == null) seen.current = 0;
        } catch { /* keep the last status */ }
      }
      timer = setTimeout(poll, 2500);
    };
    poll();
    const t1 = setInterval(() => tick(x => x + 1), 1000);
    const t2 = setInterval(() => setSlide(x => x + 1), 5000);
    return () => { alive = false; clearTimeout(timer); clearInterval(t1); clearInterval(t2); };
  }, []);

  const toggle = () => { localStorage.setItem('vbg.stage', open ? 'closed' : 'open'); setOpen(!open); };
  if (!st) return null;
  const drift = (Date.now() - at) / 1000;
  const now = st.now?.[0];
  const pkg = st.package;

  if (!open) {
    return html`<button class="pstage-pill float-panel" onClick=${toggle} aria-expanded="false">
      <span class=${`ps-dot ${now ? 'is-live' : ''}`}></span>${now ? `SubQ analysing · ${dur(now.elapsed + drift)}` : 'Public analysis'}
      ${st.line.length > 0 && html`<em>${st.line.length} waiting</em>`}</button>`;
  }

  let body;
  if (now) {
    const elapsed = now.elapsed + drift;
    const pi = Math.max(0, PHASES.findIndex(p => p[0] === now.phase));
    const pct = Math.min(96, (elapsed / Math.max(60, now.eta)) * 100);
    const left = now.eta - elapsed;
    const sample = pkg?.samples?.length ? pkg.samples[slide % pkg.samples.length] : null;
    const off = sample ? (Math.floor(slide / pkg.samples.length) * 3) % Math.max(1, sample.lines.length) : 0;
    body = html`
      <p class="ps-label">Now analysing</p>
      <p class="ps-q">“${now.question}”</p>
      <ol class="ps-phases">${PHASES.map(([id, label], i) => html`<li class=${i < pi ? 'done' : i === pi ? 'on' : ''}>${label}</li>`)}</ol>
      <div class="ps-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(pct)}><i style=${`width:${pct}%`}></i></div>
      <p class="ps-meta"><strong>${dur(elapsed)}</strong>
        <span>${left > 20 ? `≈ ${dur(left)} left` : 'finishing up…'} <small>(estimate from recent runs)</small></span>
        ${pkg && html`<span>${tok(pkg.est_tokens)} tokens in context</span>`}
        ${now.reasoning_chunks > 0 && html`<span>≈ ${tok(now.reasoning_chunks * TOK_PER_CHUNK)} reasoning tokens</span>`}
        ${now.tokens > 0 && html`<span>${tok(now.tokens)} answer tokens</span>`}</p>
      ${now.waiting > 0 && html`<p class="ps-warn">SubQ is at capacity · retrying in ${now.waiting}s</p>`}
      ${(now.partial?.title || now.partial?.regions?.length > 0) && html`<div class="ps-partial"><p class="ps-label">Taking shape</p>
        ${now.partial.title && html`<strong>${now.partial.title}</strong>`}
        <div class="ps-chips">${(now.partial.regions || []).map(r => html`<span class="chip chip-static">${r}</span>`)}</div></div>`}
      ${!now.partial?.title && sample && html`<div class="ps-reading">
        <p class="ps-label">What SubQ is reading <small>· literal lines from the package</small></p>
        <p class="ps-sec"><strong>${sample.label}</strong> · ${fmt.int(sample.rows)} rows in the package</p>
        <pre class="ps-lines">${[sample.header, ...[0, 1, 2].map(k => sample.lines[(off + k) % sample.lines.length])].join('\n')}</pre></div>`}`;
  } else {
    body = html`<p class="ps-label">SubQ is ${st.cooldown > 0 ? 'cooling down' : 'ready'}</p>
      <p class="ps-idle">${st.cooldown > 0
        ? `The next analysis starts in ${dur(Math.max(0, st.cooldown - drift))}.`
        : 'Ask a question in the chat to start the next public analysis. It reads the whole national package — about ' + (pkg ? tok(pkg.est_tokens) : '2.8M') + ' tokens — in one pass.'}</p>`;
  }
  const fact = st.facts?.length ? st.facts[Math.floor(slide / 2) % st.facts.length] : null;

  return html`<section class="pstage float-panel" aria-label="Public analysis">
    <header><span class=${`ps-dot ${now ? 'is-live' : ''}`}></span><h3>Public analysis</h3>
      <small>Everyone sees this · your chat is private</small>
      <button class="text-link small" onClick=${toggle} aria-label="Minimise public analysis">Hide</button></header>
    ${body}
    ${fact && html`<p class="ps-fact"><span>Did you know?</span> ${fact}</p>`}
    ${st.line.length > 0 && html`<div class="ps-line"><p class="ps-label">Up next</p>
      <ol>${st.line.slice(0, 3).map(l => html`<li><span>#${l.position}</span> “${l.question}” <small>waiting ${dur(l.waiting + drift)}</small></li>`)}</ol>
      ${st.line.length > 3 && html`<p class="small muted">+ ${st.line.length - 3} more</p>`}</div>`}
    ${st.latest.length > 0 && html`<div class="ps-latest"><p class="ps-label">Current results</p>
      <div class="ps-chips">${st.latest.slice(0, 5).map(r => html`<button class="chip" title=${r.question} onClick=${() => loadPublicResult(r.id)}>${r.title || r.question}</button>`)}</div></div>`}
  </section>`;
}
