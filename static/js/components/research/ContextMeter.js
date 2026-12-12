// "How much is SubQ reading?" — context-size meter for live research.
// Shows the package size estimate while a request runs, then the token count
// SubQ itself reports (usage.prompt_tokens) once the answer returns.
import { html } from '../../lib/preact.js';
import { fmt } from '../../lib/util.js';

const COLORS = { counties: 'var(--teal-400)', hospitals: 'var(--ivory-100)', health_centers: 'var(--teal-600)',
  nursing_homes: 'var(--amber-400)', tracts: 'var(--night-300)' };

const tok = v => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : fmt.int(v));
const dur = s => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s` : `${Math.round(s)}s`);

// Savant streams one empty reasoning chunk per step; measured ≈4.8 reasoning tokens per chunk.
const TOKENS_PER_REASONING_CHUNK = 4.8;

function queueText(q) {
  if (q.following) return `Someone asked this same question moments ago · sharing their analysis · ${dur(q.elapsed || 0)}`;
  const ahead = q.position ? `${q.position} ${q.position === 1 ? 'analysis' : 'analyses'} ahead of you` : 'You’re next';
  const cool = q.cooldown ? ` · next start in ${dur(q.cooldown)}` : '';
  return `In the public line · ${ahead}${cool} · waiting ${dur(q.elapsed || 0)}`;
}

export function ContextMeter({ ctx, running, elapsed, firstToken, streamed, reasoningChunks, cached, queue, waiting }) {
  if (!ctx) return null;
  const measured = !!ctx.prompt_tokens;
  const total = measured ? ctx.prompt_tokens : ctx.est_tokens;
  const windowSize = ctx.window || 4_000_000;
  const pct = Math.min(100, (total / windowSize) * 100);
  const estSum = ctx.sections.reduce((s, x) => s + x.est_tokens, 0) || 1;
  return html`<section class=${`ctx-meter ${running ? 'is-running' : ''}`} aria-label="Context sent to SubQ">
    <div class="ctxm-head">
      <p class="ctxm-num"><strong>${measured ? fmt.int(total) : `≈ ${tok(total)}`}</strong>
        <span>${measured ? 'tokens SubQ Savant read for this answer' : 'tokens being sent to SubQ Savant'}</span></p>
      <p class="ctxm-badge">${measured ? (cached ? 'Measured · cached answer' : 'Measured by SubQ') : 'Estimate'}</p>
    </div>
    <div class="ctxm-window" role="img" aria-label=${`${pct.toFixed(0)}% of the 4 million token context window`}>
      <div class="ctxm-fill" style=${`width:${pct}%`}>
        ${ctx.sections.map(s => html`<span style=${`flex:${s.est_tokens / estSum};background:${COLORS[s.key] || 'var(--teal-300)'}`}></span>`)}
      </div>
    </div>
    <p class="ctxm-scale"><span>${pct.toFixed(0)}% of Savant’s ${tok(windowSize)}-token context window</span><span>${fmt.int(ctx.rows)} rows · ${(ctx.chars / 1e6).toFixed(1)} MB of data</span></p>
    <ul class="ctxm-sections">
      ${ctx.sections.map(s => html`<li><i style=${`background:${COLORS[s.key] || 'var(--teal-300)'}`}></i>
        <strong>${fmt.int(s.rows)}</strong> ${s.label.toLowerCase()}<small>≈ ${tok(s.est_tokens)} tokens</small></li>`)}
    </ul>
    <p class="ctxm-foot">${running
      ? (queue ? queueText(queue)
        : waiting ? `SubQ is at capacity · retrying in ${dur(waiting)}`
        : firstToken ? `Savant is writing its answer · ${dur(elapsed || 0)}${streamed ? ` · ~${fmt.int(streamed)} tokens so far` : ''}`
        : reasoningChunks
          ? `Savant is reasoning over ${tok(total)} tokens · ≈ ${tok(reasoningChunks * TOKENS_PER_REASONING_CHUNK)} reasoning tokens · ${dur(elapsed || 0)}`
          : `Savant is reading the full package · ${dur(elapsed || 0)} elapsed`)
      : [measured && ctx.latency_s != null && `Answered in ${dur(ctx.latency_s)}`,
         ctx.reasoning_tokens && `${fmt.int(ctx.reasoning_tokens)} reasoning tokens`,
         ctx.completion_tokens && `${fmt.int(ctx.completion_tokens)} output tokens`,
         ctx.model].filter(Boolean).join(' · ')}</p>
  </section>`;
}
