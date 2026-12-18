// SubQ Savant research service interface.
import { STATES } from '../data/geography.js';
// DemoSubQ simulates the staged research sequence locally and builds structured
// results from the illustrative model. It makes NO AI request.
// LiveSubQ streams real progress + structured results from Flask:
//   POST /api/research  {question, context:{topic, selection, year}}
//   → text/event-stream: event: stage {id, progress}  |  event: result {…response}  |  event: error {error}

import { CONFIG } from './config.js';
import { streamEvents } from './http.js';
import { buildResponse, RESEARCH_STAGES } from '../data/research.js';
import { sleep } from '../lib/util.js';
import { app } from '../state/store.js';

class DemoSubQ {
  constructor(geo) { this.geo = geo; }
  async ask(question, { onStage, instant, intentId } = {}) {
    const result = { ...buildResponse(this.geo.model, question, { intentId }), simulated: true };
    if (!instant) {
      for (let i = 0; i < RESEARCH_STAGES.length; i++) {
        onStage?.(i, RESEARCH_STAGES[i], result.flagged);
        await sleep(700 + Math.random() * 400);
      }
    }
    onStage?.(RESEARCH_STAGES.length, null, result.flagged);
    return result;
  }
}

class LiveSubQ {
  // Stream handler shared by a new question and a re-attached job.
  _handler(onStage, onJob, out) {
    let lastCtx = null;
    return (ev, data) => {
      if (ev === 'stage') {
        const i = RESEARCH_STAGES.findIndex(x => x.id === data.id);
        lastCtx = data.context || lastCtx; // keep the context meter visible through later stages
        onStage?.(i < 0 ? 0 : i, RESEARCH_STAGES[i], out.result?.flagged || [], { ...data, context: lastCtx });
      }
      if (ev === 'route' && data.route === 'analyze') onStage?.(0, RESEARCH_STAGES[0], [], { routed: true, question: data.question, note: data.note });
      if (ev === 'queued') { onJob?.(data); onStage?.(0, RESEARCH_STAGES[0], [], { id: 'queue', ...data, context: lastCtx }); }
      if (ev === 'reply') out.result = { kind: 'chat', text: data.text, suggestions: data.suggestions || [], route: data.route, model: data.model, flagged: [] };
      if (ev === 'result') out.result = data;
      if (ev === 'error') throw new Error(data.error);
    };
  }

  async ask(question, { onStage, onJob, signal } = {}) {
    const s = app.get();
    // Earlier live answers in this conversation give the chat follow-up context.
    const history = s.conversation
      .filter(m => m.status === 'done' && m.response && !m.response.simulated)
      .slice(-4)
      .map(m => ({ question: m.question, summary: m.response.kind === 'chat' ? m.response.text : m.response.summary,
        flagged: (m.response.flagged || []).slice(0, 60) }));
    // State View: the chosen state scopes the chat (and any analysis it starts) to that state.
    const state = s.view === 'state' && s.stateFips ? STATES[s.stateFips][1] : null;
    const context = { topic: s.topic, selection: s.selected || null, year: s.year, history, state };
    const out = { result: null };
    await streamEvents('/research', { question, context }, this._handler(onStage, onJob, out), signal);
    if (!out.result) throw new Error('The research stream ended before an answer arrived. Please try again.');
    return { ...out.result, simulated: false };
  }

  async follow(jobId, { onStage, signal } = {}) {
    const out = { result: null };
    await streamEvents(`/research/job/${jobId}`, null, this._handler(onStage, null, out), signal);
    if (!out.result) throw new Error('The analysis stream ended before an answer arrived.');
    return { ...out.result, simulated: false };
  }
}

export function createSubQ(geo) { return CONFIG.research === 'live' ? new LiveSubQ() : new DemoSubQ(geo); }
