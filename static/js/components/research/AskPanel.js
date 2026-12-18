// "Ask verybiggis" conversational research panel.
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { useApp, app } from '../../state/store.js';
import { useServices } from '../../state/services.js';
import { Icon, PoweredBy } from '../ui/Icon.js';
import { ResearchProgress } from './ResearchProgress.js';
import { ResponseView } from './ResponseView.js';
import { showFindings, pauseStory } from '../../state/actions.js';
import { topicById } from '../../data/topics.js';
import { SUGGESTIONS } from '../../pages/Home.js';
import { STATES } from '../../data/geography.js';
import { stateStarters } from '../../data/stateStudies.js';
import { CONFIG } from '../../services/config.js';
import { OWN_JOB_KEY } from './PublicStage.js';

const streams = new Map(); // turn id -> AbortController

function finishJob(id) {
  const own = JSON.parse(localStorage.getItem(OWN_JOB_KEY) || 'null');
  if (own && own.turn === id) localStorage.removeItem(OWN_JOB_KEY);
}

async function runTurn(id, start) {
  const push = patch => app.set(s => ({ conversation: s.conversation.map(m => (m.id === id ? { ...m, ...patch } : m)) }));
  const ctl = new AbortController();
  streams.set(id, ctl);
  const onStage = (i, _s, flagged, live) => push({ stage: i, flagged: flagged || [], ...(live ? { live } : {}),
    ...(live?.note ? { note: live.note } : {}), ...(live?.question && live.routed ? { publicQ: live.question } : {}) });
  const onJob = data => {
    // Refining while waiting swaps the question of our existing job: retire the older turn.
    for (const m of app.get().conversation) {
      if (m.id !== id && m.job === data.job_id && m.status === 'running') {
        streams.get(m.id)?.abort();
        app.set(s => ({ conversation: s.conversation.map(x => (x.id === m.id ? { ...x, status: 'done', response: { kind: 'chat', text: 'Updated: your refined question replaced this one and kept its place in line.', suggestions: [] } } : x)) }));
      }
    }
    push({ job: data.job_id, publicQ: data.question });
    if (data.mode !== 'shared') localStorage.setItem(OWN_JOB_KEY, JSON.stringify({ id: data.job_id, turn: id, question: data.question }));
  };
  try {
    const r = await start({ onStage, onJob, signal: ctl.signal });
    push({ status: 'done', response: r });
    if (r.kind !== 'chat') showFindings(r);
  } catch (err) {
    if (err.name === 'AbortError') return;
    push({ status: 'error', error: err.message || 'Research could not be completed.' });
  } finally {
    streams.delete(id);
    finishJob(id);
  }
}

export function useAsk() {
  const { subq } = useServices();
  return async (question, opts = {}) => {
    const id = 'q' + Date.now().toString(36);
    // Live mode starts with stage null: a quick "thinking" state while the chat router decides.
    app.set(s => ({ conversation: [...s.conversation, { id, question, status: 'running', stage: CONFIG.research === 'live' ? null : 0, flagged: [] }], panelOpen: true, panelTab: 'ask' }));
    pauseStory();
    await runTurn(id, cb => subq.ask(question, { ...opts, ...cb }));
  };
}

// After a refresh: re-attach to this visitor's analysis if it is still waiting or running.
function useResumeJob() {
  const { subq } = useServices();
  useEffect(() => {
    const own = JSON.parse(localStorage.getItem(OWN_JOB_KEY) || 'null');
    if (!own || !subq.follow || app.get().conversation.some(m => m.job === own.id)) return;
    const id = 'r' + Date.now().toString(36);
    app.set(s => ({ conversation: [...s.conversation, { id, question: own.question, status: 'running', stage: 0, flagged: [], job: own.id, publicQ: own.question, note: 'Picking up your analysis where it left off.' }] }));
    localStorage.setItem(OWN_JOB_KEY, JSON.stringify({ ...own, turn: id }));
    runTurn(id, cb => subq.follow(own.id, cb));
  }, []);
}

export function AskPanel() {
  const { geo } = useServices();
  const convo = useApp(s => s.conversation);
  const topic = useApp(s => s.topic);
  const pending = useApp(s => s.pendingQuestion);
  const ask = useAsk();
  const [q, setQ] = useState('');
  const scroller = useRef();
  useResumeJob();
  // A question waiting in the public line doesn't block the chat: keep talking while SubQ works.
  const running = convo.some(m => m.status === 'running' && !m.job);

  useEffect(() => { if (pending) { app.set({ pendingQuestion: null }); ask(pending); } }, [pending]);
  const draft = useApp(s => s.draftQuestion);
  useEffect(() => { if (draft) { app.set({ draftQuestion: null }); setQ(draft); setTimeout(() => document.getElementById('ask-q')?.focus(), 50); } }, [draft]);
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const last = el.querySelector('.turn:last-child');
    if (last) el.scrollTo({ top: last.offsetTop - 12, behavior: 'smooth' });
  }, [convo.length, convo.at(-1)?.status]);

  const submit = e => { e.preventDefault(); const v = q.trim(); if (!v || running) return; setQ(''); ask(v); };
  const t = topicById(topic);
  const stateName = useApp(st => (st.view === 'state' && st.stateFips ? STATES[st.stateFips][0] : null));
  const stateDetail = useApp(st => (st.view === 'state' ? st.stateDetail : null));
  const stateFurther = (stateDetail?.studies || []).flatMap(x => x.further || []);
  const starters = stateName ? [...stateFurther.slice(0, 1), ...stateStarters(stateName, topic)].slice(0, 3)
    : t.questions ? [...t.questions, SUGGESTIONS[2]] : SUGGESTIONS;

  return html`<div class="ask-panel">
    <div class="ask-scroll thin-scroll" ref=${scroller}>
      ${convo.length === 0 && html`<div class="ask-empty">
        <${PoweredBy} variant="glass" />
        <h3>${stateName ? `What would you like to understand about ${stateName}?` : 'What would you like to understand?'}</h3>
        <p>${stateName ? `Questions here are about ${stateName}; analyses read ${stateName}'s full data package.` : ''} Ask about any community or pattern in plain language. Findings appear here and on the map, with the evidence behind them.</p>
        <div class="ask-starters">
          ${starters.map(s => html`<button class="starter" onClick=${() => ask(s)}><span>${s}</span><${Icon} name="arrowR" size=${16} /></button>`)}
        </div>
      </div>`}
      ${convo.map(m => html`<div class="turn" key=${m.id}>
        <p class="turn-q"><span>${m.question}</span></p>
        ${m.status === 'running' && m.stage == null && html`<div class="turn-typing" aria-live="polite"><span></span><span></span><span></span><em>Thinking…</em></div>`}
        ${m.note && m.status === 'running' && html`<div class="chat-reply rise"><p>${m.note}</p></div>`}
        ${m.publicQ && m.publicQ !== m.question && m.status === 'running' && html`<p class="turn-public small muted">Public question: “${m.publicQ}”</p>`}
        ${m.status === 'running' && m.stage != null && html`<${ResearchProgress} stage=${m.stage} flagged=${m.flagged} model=${geo.model} geo=${geo.geo} live=${m.live} />`}
        ${m.status === 'error' && html`<p class="turn-error">${m.error}</p>`}
        ${m.status === 'done' && m.response.kind === 'chat' && html`<div class="chat-reply rise">
          ${m.response.text.split(/\n{2,}/).map(p => html`<p>${p}</p>`)}
          ${m.response.suggestions?.length > 0 && html`<div class="further">${m.response.suggestions.map(q => html`<button class="chip" onClick=${() => ask(q)}>${q}</button>`)}</div>`}
        </div>`}
        ${m.status === 'done' && m.response.kind !== 'chat' && html`<${ResponseView} r=${m.response} onAsk=${ask} />`}
      </div>`)}
    </div>
    ${CONFIG.research === 'live' && html`<p class="ask-public-note">Your chat is private. Questions that need a full SubQ analysis join the public line, and their question and answer are shown to everyone.</p>`}
    <form class="ask-input" onSubmit=${submit}>
      <label class="sr-only" for="ask-q">Ask verybiggis a question</label>
      <textarea id="ask-q" rows="1" onFocus=${pauseStory} placeholder="Ask about communities, needs or places…" value=${q}
        onInput=${e => { setQ(e.currentTarget.value); e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = Math.min(140, e.currentTarget.scrollHeight) + 'px'; }}
        onKeyDown=${e => { if (e.key === 'Enter' && !e.shiftKey) submit(e); }}></textarea>
      <button type="submit" class="ask-send" aria-label="Send question" disabled=${running || !q.trim()}><${Icon} name="send" size=${19} /></button>
    </form>
  </div>`;
}
