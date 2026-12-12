// SubQ Savant research service interface.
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
  async ask(question, { onStage, signal } = {}) {
    const s = app.get();
    // Earlier live answers in this conversation give Savant follow-up context.
    const history = s.conversation
      .filter(m => m.status === 'done' && m.response && !m.response.simulated)
      .slice(-4)
      .map(m => ({ question: m.question, summary: m.response.kind === 'chat' ? m.response.text : m.response.summary,
        flagged: (m.response.flagged || []).slice(0, 60) }));
    const context = { topic: s.topic, selection: s.selected || null, year: s.year, history };
    let result = null, lastCtx = null;
    await streamEvents('/research', { question, context }, (ev, data) => {
      if (ev === 'stage') {
        const i = RESEARCH_STAGES.findIndex(x => x.id === data.id);
        lastCtx = data.context || lastCtx; // keep the context meter visible through later stages
        onStage?.(i < 0 ? 0 : i, RESEARCH_STAGES[i], result?.flagged || [], { ...data, context: lastCtx });
      }
      if (ev === 'route' && data.route === 'analyze') onStage?.(0, RESEARCH_STAGES[0], [], { routed: true, question: data.question });
      if (ev === 'reply') result = { kind: 'chat', text: data.text, suggestions: data.suggestions || [], route: data.route, model: data.model, flagged: [] };
      if (ev === 'result') result = data;
      if (ev === 'error') throw new Error(data.error);
    }, signal);
    if (!result) throw new Error('The research stream ended before an answer arrived. Please try again.');
    return { ...result, simulated: false };
  }
}

export function createSubQ(geo) { return CONFIG.research === 'live' ? new LiveSubQ() : new DemoSubQ(geo); }
