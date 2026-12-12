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
  async ask(question, { onStage, context, signal } = {}) {
    let result = null;
    await streamEvents('/research', { question, context }, (ev, data) => {
      if (ev === 'stage') onStage?.(RESEARCH_STAGES.findIndex(s => s.id === data.id), data);
      if (ev === 'result') result = data;
      if (ev === 'error') throw new Error(data.error);
    }, signal);
    return { ...result, simulated: false };
  }
}

export function createSubQ(geo) { return CONFIG.mode === 'live' ? new LiveSubQ() : new DemoSubQ(geo); }
