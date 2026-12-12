// Map UI: navigation controls, level switcher, layer panel, time slider, legend, geographic search.
import { html, useState, useEffect, useRef } from '../../lib/preact.js';
import { Icon } from '../ui/Icon.js';
import { IconButton, Toggle } from '../ui/controls.js';
import { METRICS, RAMPS } from '../../data/topics.js';
import { YEARS } from '../../data/model.js';
import { formatMetric } from '../../data/research.js';
import { ramp, rgb } from '../../lib/util.js';

export function NavControls({ api, bearing = 0, pitch = 0, full, onFull }) {
  return html`<div class="map-nav" role="group" aria-label="Map navigation">
    <${IconButton} icon="plus" label="Zoom in" onClick=${() => api?.zoomIn()} />
    <${IconButton} icon="minus" label="Zoom out" onClick=${() => api?.zoomOut()} />
    <button class="icon-btn compass" aria-label="Reset orientation" title="Reset orientation" onClick=${() => api?.resetNorth()}>
      <svg width="22" height="22" viewBox="0 0 24 24" style=${`transform:rotate(${-bearing}deg)`} aria-hidden="true"><path d="M12 3l3 9h-6z" fill="var(--amber-400)"/><path d="M12 21l-3-9h6z" fill="currentColor" opacity=".55"/></svg>
    </button>
    <button class="icon-btn pitch-btn" aria-label=${pitch > 10 ? 'Switch to 2D view' : 'Switch to 3D view'} title="Toggle 3D" onClick=${() => api?.setPitch(pitch > 10 ? 0 : 50)}>${pitch > 10 ? '2D' : '3D'}</button>
    ${onFull && html`<${IconButton} icon=${full ? 'shrink' : 'expand'} label=${full ? 'Exit full-screen map' : 'Full-screen map'} onClick=${onFull} />`}
  </div>`;
}

export function LevelSwitch({ level, onChange, canDrill }) {
  const opts = [['national', 'National'], ['state', 'State'], ['county', 'County'], ['neighborhood', 'Neighborhood']];
  return html`<div class="level-switch" role="radiogroup" aria-label="Geographic level">
    ${opts.map(([v, l]) => html`<button role="radio" aria-checked=${String(level === v)} class=${level === v ? 'is-on' : ''}
      disabled=${v !== 'national' && !canDrill} title=${v !== 'national' && !canDrill ? 'Select a community on the map first' : l} onClick=${() => onChange(v)}>${l}</button>`)}
  </div>`;
}

export const LAYER_DEFS = [
  { id: 'choropleth', label: 'Data shading', icon: 'hex' },
  { id: 'extrude', label: 'Extruded 3D data', icon: 'cube' },
  { id: 'heatmap', label: 'Population heatmap', icon: 'heat' },
  { id: 'facilities', label: 'Healthcare facilities', icon: 'pin' },
  { id: 'drivetime', label: 'Drive-time areas', icon: 'route' },
  { id: 'boundaries', label: 'Boundaries', icon: 'border' },
  { id: 'terrain', label: '3D terrain relief', icon: 'mountain' },
];

export function LayerPanel({ layers, onToggle, metric, metrics, onMetric, onClose }) {
  return html`<div class="layer-panel float-panel" role="dialog" aria-label="Map layers">
    <header><h3>Map overlays</h3><${IconButton} icon="x" label="Close overlays" onClick=${onClose} /></header>
    ${metrics.length > 0 && html`<p class="panel-sub">Indicator</p>`}
    <div class="metric-list">
      ${metrics.map(m => html`<button class=${`metric-opt ${m === metric ? 'is-on' : ''}`} aria-pressed=${String(m === metric)} onClick=${() => onMetric(m)}>
        <i style=${`background:linear-gradient(90deg,${RAMPS[METRICS[m].ramp].map(rgb).join(',')})`}></i>${METRICS[m].label}
        ${METRICS[m].about && html`<small class="metric-about">${METRICS[m].about}</small>`}</button>`)}
    </div>
    <p class="panel-sub">Overlays</p>
    ${LAYER_DEFS.map(l => html`<${Toggle} id=${'layer-' + l.id} label=${l.label} icon=${l.icon} checked=${!!layers[l.id]} onChange=${v => onToggle(l.id, v)} />`)}
    <p class="panel-foot">Drive-time areas appear around a selected community. Terrain relief is an illustrative elevation model.</p>
  </div>`;
}

export function TimeSlider({ year, onChange, metric }) {
  const [playing, setPlaying] = useState(false);
  const yr = useRef(year); yr.current = year;
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const next = yr.current >= YEARS.end ? YEARS.start : yr.current + 1;
      onChange(next);
      if (next === YEARS.end) setPlaying(false);
    }, 650);
    return () => clearInterval(t);
  }, [playing]);
  const pct = ((year - YEARS.start) / (YEARS.end - YEARS.start)) * 100;
  const nowPct = ((YEARS.now - YEARS.start) / (YEARS.end - YEARS.start)) * 100;
  return html`<div class="time-slider float-panel">
    <button class="icon-btn" aria-label=${playing ? 'Pause timeline' : 'Play timeline'} onClick=${() => setPlaying(!playing)}><${Icon} name=${playing ? 'pause' : 'play'} size=${18} /></button>
    <div class="ts-body">
      <div class="ts-head"><label for="ts-year">Year</label><strong>${year}</strong>${year > YEARS.now && html`<em>Projection</em>`}
        ${METRICS[metric]?.timeline?.kind === 'single' && html`<span class="ts-flat" title="This layer comes from one data year, so it does not change on the timeline. Try 65+ share or population density.">single-year layer</span>`}</div>
      <div class="ts-track">
        <span class="ts-proj" style=${`left:${nowPct}%`}></span>
        <input id="ts-year" type="range" min=${YEARS.start} max=${YEARS.end} step="1" value=${year} style=${`--pct:${pct}%`} onInput=${e => onChange(+e.currentTarget.value)} />
      </div>
      <div class="ts-ticks"><span>${YEARS.start}</span><span>${YEARS.now}</span><span>${YEARS.end}</span></div>
    </div>
  </div>`;
}

export function Legend({ metric, model, year, note }) {
  const d = METRICS[metric];
  const [info, setInfo] = useState(false);
  const tl = d.timeline;
  const dom = model.domains[metric];
  const v = t => { const raw = dom.lo + (dom.hi - dom.lo) * t; return dom.log ? 10 ** raw : raw; };
  const stops = RAMPS[d.ramp];
  return html`<div class="legend float-panel" aria-label=${`Legend: ${d.label}`}>
    <p class="legend-title">${d.label} <span>${tl?.kind === 'single' ? 'one data year' : `${year}${year > YEARS.now ? ' · projected' : ''}`}</span>
      <button class="legend-info" aria-expanded=${String(info)} aria-label=${`What is ${d.label}?`} onClick=${() => setInfo(!info)}>i</button></p>
    ${info && html`<div class="legend-explain" role="note">
      <p>${d.about}</p>
      ${d.sense && html`<p class="small"><strong>Reading the colours:</strong> ${d.sense === 'need' ? 'brighter / warmer = more need (worse access).' : 'brighter = higher value.'}</p>`}
      ${tl && tl.kind !== 'single' && html`<p class="small"><strong>Timeline:</strong> ${tl.note}. Years after ${YEARS.now} are a trend projection, not a forecast.</p>`}
      ${tl?.kind === 'single' && html`<p class="small"><strong>Timeline:</strong> one data year, so it stays the same as you move the slider.</p>`}
      ${d.source && html`<p class="small muted">Method: ${d.source}</p>`}
    </div>`}
    <div class="legend-bar" style=${`background:linear-gradient(90deg,${stops.map(rgb).join(',')})`}></div>
    <div class="legend-scale"><span>${formatMetric(metric, v(0))}</span><span>${formatMetric(metric, v(0.5))}</span><span>${formatMetric(metric, v(1))}</span></div>
    <p class="legend-note">${note || (d.real ? `GeoAmCan data · snapshot ${d.vintage} · grey = no data` : 'Illustrative data')}</p>
  </div>`;
}

export function GeoSearch({ service, onPick, placeholder = 'Search a county or state' }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(0);
  const results = q.length > 1 ? service.search(q) : [];
  const pick = r => { onPick(r); setQ(''); setOpen(false); };
  return html`<div class="geo-search" role="combobox" aria-expanded=${String(open && results.length > 0)} aria-haspopup="listbox">
    <${Icon} name="search" size=${18} />
    <input type="search" aria-label="Search places" placeholder=${placeholder} value=${q} aria-autocomplete="list" aria-controls="geo-results"
      onInput=${e => { setQ(e.currentTarget.value); setOpen(true); setIdx(0); }}
      onFocus=${() => setOpen(true)} onBlur=${() => setTimeout(() => setOpen(false), 150)}
      onKeyDown=${e => {
        if (e.key === 'ArrowDown') { setIdx(i => Math.min(i + 1, results.length - 1)); e.preventDefault(); }
        if (e.key === 'ArrowUp') { setIdx(i => Math.max(i - 1, 0)); e.preventDefault(); }
        if (e.key === 'Enter' && results[idx]) pick(results[idx]);
        if (e.key === 'Escape') setOpen(false);
      }} />
    ${open && results.length > 0 && html`<ul id="geo-results" role="listbox" class="geo-results">
      ${results.map((r, i) => html`<li role="option" aria-selected=${String(i === idx)} class=${i === idx ? 'is-active' : ''} onMouseDown=${() => pick(r)}>
        <${Icon} name=${r.kind === 'state' ? 'border' : 'pin'} size=${16} /><span>${r.name}</span><small>${r.sub}</small></li>`)}
    </ul>`}
  </div>`;
}

export function tooltipHTML(title, rows, sub) {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return {
    html: `<div class="tt"><strong>${esc(title)}</strong>${sub ? `<span class="tt-sub">${esc(sub)}</span>` : ''}${rows.map(([k, v]) => `<span class="tt-row"><em>${esc(k)}</em><b>${esc(v)}</b></span>`).join('')}</div>`,
    className: 'cl-tooltip',
    style: { background: 'transparent', padding: '0', boxShadow: 'none' },
  };
}

export function metricSwatch(metric, t) { return rgb(ramp(RAMPS[METRICS[metric].ramp], t)); }
