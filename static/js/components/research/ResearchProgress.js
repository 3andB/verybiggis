// Restrained visualization of the (simulated) long-context research sequence.
/* global d3 */
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { RESEARCH_STAGES } from '../../data/research.js';
import { Icon } from '../ui/Icon.js';
import { fmt } from '../../lib/util.js';
import { ContextMeter } from './ContextMeter.js';

export function ResearchProgress({ stage, flagged, model, geo, done, live }) {
  const cv = useRef();
  const pts = useRef(null);
  const [tick, setTick] = useState(0);
  const total = model.counties.length;
  const progress = Math.min(1, (stage + (done ? 1 : 0.6)) / RESEARCH_STAGES.length);

  useEffect(() => {
    const w = 320, h = 186;
    const proj = d3.geoAlbersUsa().fitExtent([[6, 6], [w - 6, h - 6]], geo.nation);
    const fl = new Set(flagged || []);
    pts.current = model.counties.map((c, i) => { const p = proj([c.lon, c.lat]); return p && { x: p[0], y: p[1], f: fl.has(c.fips), o: (i * 7919) % model.counties.length }; }).filter(Boolean);
  }, [flagged]);

  useEffect(() => {
    let raf, t0 = performance.now();
    const draw = now => {
      const el = cv.current; if (!el || !pts.current) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2), w = 320, h = 186;
      if (el.width !== w * dpr) { el.width = w * dpr; el.height = h * dpr; }
      const ctx = el.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      const lit = Math.min(1, stage <= 0 ? ((now - t0) / 900) * 0.3 : stage === 1 ? 0.55 : 1);
      const N = pts.current.length;
      const pulse = (Math.sin(now / 260) + 1) / 2;
      for (const p of pts.current) {
        const on = p.o / N < lit;
        if (!on) { ctx.fillStyle = 'rgba(245,240,230,.08)'; ctx.fillRect(p.x, p.y, 1.3, 1.3); continue; }
        if (stage >= 4 && p.f) { ctx.fillStyle = `rgba(242,176,69,${0.7 + pulse * 0.3})`; ctx.beginPath(); ctx.arc(p.x, p.y, 1.9, 0, 7); ctx.fill(); continue; }
        ctx.fillStyle = stage >= 2 ? 'rgba(95,220,211,.75)' : 'rgba(142,234,227,.5)';
        ctx.fillRect(p.x - 0.6, p.y - 0.6, 1.6, 1.6);
      }
      if (stage === 3) { // relationships
        ctx.strokeStyle = 'rgba(245,240,230,.16)'; ctx.lineWidth = 0.6; ctx.beginPath();
        const f = pts.current.filter(p => p.f);
        for (let i = 0; i < f.length; i += 3) { const a = f[i], b = f[(i * 13 + 5) % f.length]; ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
        ctx.stroke();
      }
      if (!done) raf = requestAnimationFrame(draw); else setTick(t => t + 1);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [stage, done]);

  const inContext = Math.round(total * Math.min(1, stage <= 0 ? 0.3 : stage === 1 ? 0.55 : 1));
  return html`<div class=${`research-progress ${done ? 'is-done' : ''}`} aria-live="polite">
    <p class="rp-engine"><span class="rp-live"></span><span>SubQ Savant · long-context analysis over GeoAmCan data</span><em>${live ? 'live' : 'simulated'}</em></p>
    <div class="rp-top">
      <canvas ref=${cv} class="rp-canvas" style="width:320px;height:186px" aria-hidden="true"></canvas>
      <div class="rp-counters">
        <p><strong>${fmt.int(inContext)}</strong><span>of ${fmt.int(total)} counties in context</span></p>
        <p><strong>${live ? 37 : Math.min(17, Math.round(17 * progress))}</strong><span>${live ? 'county indicators' : 'indicators aligned'}</span></p>
        <p><strong>${stage >= 4 || done ? fmt.int((flagged || []).length) : '—'}</strong><span>areas flagged for review</span></p>
      </div>
    </div>
    ${!done && live?.id === 'queue' && html`<p class="rp-queue" role="status"><strong>${live.following ? 'Sharing an analysis already running' : live.position ? `#${live.position + 1} in the public line` : 'You’re next'}</strong>
      <span>SubQ runs one national analysis at a time${live.cooldown ? ` · next one starts in ${live.cooldown}s` : ''}. You can keep this tab open; your answer will appear here and on the map.</span></p>`}
    <ol class="rp-stages">
      ${RESEARCH_STAGES.map((s, i) => {
        const state = done || i < stage ? 'done' : i === stage ? 'active' : 'todo';
        return html`<li class=${'is-' + state}>
          <span class="rp-dot">${state === 'done' ? html`<${Icon} name="check" size=${13} />` : ''}</span>
          <span class="rp-label">${s.label}${state === 'active' && html`<small>${s.detail}</small>`}</span>
        </li>`;
      })}
    </ol>
    ${live?.context && html`<${ContextMeter} ctx=${live.context} running=${!done} elapsed=${live.elapsed} firstToken=${live.first_token} streamed=${live.tokens} reasoningChunks=${live.reasoning_chunks} waiting=${live.waiting} queue=${live.id === 'queue' || live.following ? live : null} />`}
    ${live ? html`<p class="rp-note">Live request: the whole national package goes to SubQ Savant in one context — no retrieval, no sampling. Large contexts take a minute or more.</p>`
      : html`<p class="rp-note">Simulated research sequence for demonstration. No AI request is made in this preview.</p>`}
  </div>`;
}
