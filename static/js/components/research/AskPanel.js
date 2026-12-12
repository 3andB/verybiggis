// "Ask verybiggis" conversational research panel.
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { useApp, app } from '../../state/store.js';
import { useServices } from '../../state/services.js';
import { Icon, PoweredBy } from '../ui/Icon.js';
import { ResearchProgress } from './ResearchProgress.js';
import { ResponseView } from './ResponseView.js';
import { showFindings } from '../../state/actions.js';
import { topicById } from '../../data/topics.js';
import { SUGGESTIONS } from '../../pages/Home.js';
import { CONFIG } from '../../services/config.js';

export function useAsk() {
  const { subq } = useServices();
  return async (question, opts = {}) => {
    const id = 'q' + Date.now().toString(36);
    const push = patch => app.set(s => ({ conversation: s.conversation.map(m => (m.id === id ? { ...m, ...patch } : m)) }));
    // Live mode starts with stage null: a quick "thinking" state while the chat router decides.
    app.set(s => ({ conversation: [...s.conversation, { id, question, status: 'running', stage: CONFIG.research === 'live' ? null : 0, flagged: [] }], panelOpen: true, panelTab: 'ask' }));
    try {
      const r = await subq.ask(question, { ...opts, onStage: (i, _s, flagged, live) => push({ stage: i, flagged: flagged || [], ...(live ? { live } : {}) }) });
      push({ status: 'done', response: r });
      if (r.kind !== 'chat') showFindings(r);
    } catch (err) {
      push({ status: 'error', error: err.message || 'Research could not be completed.' });
    }
  };
}

export function AskPanel() {
  const { geo } = useServices();
  const convo = useApp(s => s.conversation);
  const topic = useApp(s => s.topic);
  const pending = useApp(s => s.pendingQuestion);
  const ask = useAsk();
  const [q, setQ] = useState('');
  const scroller = useRef();
  const running = convo.some(m => m.status === 'running');

  useEffect(() => { if (pending) { app.set({ pendingQuestion: null }); ask(pending); } }, [pending]);
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const last = el.querySelector('.turn:last-child');
    if (last) el.scrollTo({ top: last.offsetTop - 12, behavior: 'smooth' });
  }, [convo.length, convo.at(-1)?.status]);

  const submit = e => { e.preventDefault(); const v = q.trim(); if (!v || running) return; setQ(''); ask(v); };
  const t = topicById(topic);
  const starters = t.questions ? [...t.questions, SUGGESTIONS[2]] : SUGGESTIONS;

  return html`<div class="ask-panel">
    <div class="ask-scroll thin-scroll" ref=${scroller}>
      ${convo.length === 0 && html`<div class="ask-empty">
        <${PoweredBy} variant="glass" />
        <h3>What would you like to understand?</h3>
        <p>Ask about any community or pattern in plain language. Findings appear here and on the map, with the evidence behind them.</p>
        <div class="ask-starters">
          ${starters.map(s => html`<button class="starter" onClick=${() => ask(s)}><span>${s}</span><${Icon} name="arrowR" size=${16} /></button>`)}
        </div>
      </div>`}
      ${convo.map(m => html`<div class="turn" key=${m.id}>
        <p class="turn-q"><span>${m.question}</span></p>
        ${m.status === 'running' && m.stage == null && html`<div class="turn-typing" aria-live="polite"><span></span><span></span><span></span><em>Thinking…</em></div>`}
        ${m.status === 'running' && m.stage != null && html`<${ResearchProgress} stage=${m.stage} flagged=${m.flagged} model=${geo.model} geo=${geo.geo} live=${m.live} />`}
        ${m.status === 'error' && html`<p class="turn-error">${m.error}</p>`}
        ${m.status === 'done' && m.response.kind === 'chat' && html`<div class="chat-reply rise">
          ${m.response.text.split(/\n{2,}/).map(p => html`<p>${p}</p>`)}
          ${m.response.suggestions?.length > 0 && html`<div class="further">${m.response.suggestions.map(q => html`<button class="chip" onClick=${() => ask(q)}>${q}</button>`)}</div>`}
        </div>`}
        ${m.status === 'done' && m.response.kind !== 'chat' && html`<${ResponseView} r=${m.response} onAsk=${ask} />`}
      </div>`)}
    </div>
    <form class="ask-input" onSubmit=${submit}>
      <label class="sr-only" for="ask-q">Ask verybiggis a question</label>
      <textarea id="ask-q" rows="1" placeholder="Ask about communities, needs or places…" value=${q}
        onInput=${e => { setQ(e.currentTarget.value); e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = Math.min(140, e.currentTarget.scrollHeight) + 'px'; }}
        onKeyDown=${e => { if (e.key === 'Enter' && !e.shiftKey) submit(e); }}></textarea>
      <button type="submit" class="ask-send" aria-label="Send question" disabled=${running || !q.trim()}><${Icon} name="send" size=${19} /></button>
    </form>
  </div>`;
}
