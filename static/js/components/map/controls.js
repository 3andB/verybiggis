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

// Decorative compass rose that turns with the map and tilts with the pitch; click to face north.
export function CompassRose({ bearing = 0, pitch = 0, onClick }) {
  const ticks = Array.from({ length: 24 }, (_, i) => i * 15);
  return html`<button class="compass-rose" onClick=${onClick} aria-label="Compass: click to face north" title="Face north">
    <svg viewBox="-50 -50 100 100" style=${`transform:perspective(220px) rotateX(${Math.min(55, pitch * 0.8)}deg) rotate(${-bearing}deg)`} aria-hidden="true">
      <circle r="44" class="cr-ring" /><circle r="35" class="cr-ring2" />
      ${ticks.map(a => html`<line x1="0" y1=${a % 90 ? -40 : -44} x2="0" y2="-35" transform=${`rotate(${a})`} class=${a % 90 ? 'cr-tick' : 'cr-tick is-major'} />`)}
      <path d="M0 -33 L7 0 L0 6 L-7 0 Z" class="cr-n" /><path d="M0 33 L7 0 L0 -6 L-7 0 Z" class="cr-s" />
      <path d="M-33 0 L0 5 L4 0 L0 -5 Z" class="cr-ew" /><path d="M33 0 L0 5 L-4 0 L0 -5 Z" class="cr-ew" />
      <circle r="3" class="cr-hub" />
      <text y="-21" class="cr-l is-n">N</text><text y="27" class="cr-l">S</text><text x="24" y="3.5" class="cr-l">E</text><text x="-24" y="3.5" class="cr-l">W</text>
    </svg>
  </button>`;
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
  { id: 'facilities', label: 'Healthcare facilities', icon: 'pin', topics: ['healthcare'] },
  { id: 'drivetime', label: 'Drive-time areas', icon: 'route', topics: ['healthcare'] },
  { id: 'plants', label: 'Power plants (EIA)', icon: 'bolt', topics: ['energy'] },
  { id: 'envsites', label: 'Superfund, brownfield & toxic-release sites', icon: 'leaf', topics: ['environment'] },
  { id: 'boundaries', label: 'Boundaries', icon: 'border' },
  { id: 'labels', label: 'Place labels (states, cities)', icon: 'pin' },
  { id: 'terrain', label: 'Terrain relief (real elevation)', icon: 'mountain' },
];

export function LayerPanel({ topic, layers, onToggle, metric, metrics, onMetric, onClose, inline }) {
  return html`<div class=${inline ? 'layer-panel is-inline' : 'layer-panel float-panel'} role=${inline ? 'group' : 'dialog'} aria-label="Map overlays">
    <header><h3>Map overlays</h3>${!inline && html`<${IconButton} icon="x" label="Close overlays" onClick=${onClose} />`}</header>
    ${metrics.length > 0 && html`<p class="panel-sub">Indicator</p>`}
    <div class="metric-list">
      ${metrics.map(m => html`<button class=${`metric-opt ${m === metric ? 'is-on' : ''}`} aria-pressed=${String(m === metric)} onClick=${() => onMetric(m)}>
        <i style=${`background:linear-gradient(90deg,${RAMPS[METRICS[m].ramp].map(rgb).join(',')})`}></i>${METRICS[m].label}
        ${METRICS[m].about && html`<small class="metric-about">${METRICS[m].about}</small>`}</button>`)}
    </div>
    <p class="panel-sub">Overlays</p>
    ${LAYER_DEFS.filter(l => !l.topics || l.topics.includes(topic)).map(l => html`<${Toggle} id=${'layer-' + l.id} label=${l.label} icon=${l.icon} checked=${!!layers[l.id]} onChange=${v => onToggle(l.id, v)} />`)}
    <p class="panel-foot">${topic === 'healthcare' ? 'Drive-time areas appear around a selected community. ' : ''}Terrain relief uses real elevation from the open AWS Terrain Tiles (USGS / SRTM). Turn off Data shading to see it in full 3D.</p>
  </div>`;
}

// Only for layers with yearly data; each layer has its own range (single-year layers show no slider).
export function TimeSlider({ year, onChange, metric }) {
  const [playing, setPlaying] = useState(false);
  const tl = METRICS[metric]?.timeline;
  const [start, now, end] = tl?.range || [YEARS.start, YEARS.now, YEARS.end];
  const yr = useRef(year); yr.current = year;
  useEffect(() => { if (tl?.range && (year < start || year > end)) onChange(Math.min(end, Math.max(start, now))); }, [metric]);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const next = yr.current >= end ? start : yr.current + 1;
      onChange(next);
      if (next === end) setPlaying(false);
    }, 650);
    return () => clearInterval(t);
  }, [playing, metric]);
  if (!tl || tl.kind === 'single' || !tl.range) return null;
  const pct = ((year - start) / (end - start)) * 100;
  const nowPct = ((now - start) / (end - start)) * 100;
  return html`<div class="time-slider float-panel">
    <button class="icon-btn" aria-label=${playing ? 'Pause timeline' : 'Play timeline'} onClick=${() => setPlaying(!playing)}><${Icon} name=${playing ? 'pause' : 'play'} size=${18} /></button>
    <div class="ts-body">
      <div class="ts-head"><label for="ts-year">${tl.title}</label><strong>${year}</strong>${year > now && html`<em>Projection</em>`}</div>
      <div class="ts-track">
        ${now < end && html`<span class="ts-proj" style=${`left:${nowPct}%`}></span>`}
        <input id="ts-year" type="range" min=${start} max=${end} step="1" value=${year} style=${`--pct:${pct}%`} onInput=${e => onChange(+e.currentTarget.value)} />
      </div>
      <div class="ts-ticks"><span>${start}</span>${now < end && html`<span>${now}</span>`}<span>${end}</span></div>
      <p class="ts-change">${tl.change}</p>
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
    <p class="legend-title">${d.label} <span>${tl?.kind === 'single' || !tl?.range ? 'one data year' : `${year}${year > tl.range[1] ? ' · projected' : ''}`}</span>
      <button class="legend-info" aria-expanded=${String(info)} aria-label=${`What is ${d.label}?`} onClick=${() => setInfo(!info)}>i</button></p>
    ${info && html`<div class="legend-explain" role="note">
      <p>${d.about}</p>
      ${d.sense && html`<p class="small"><strong>Reading the colours:</strong> ${d.sense === 'need' ? 'brighter / warmer = more need (worse access).' : 'brighter = higher value.'}</p>`}
      ${tl?.range && html`<p class="small"><strong>Timeline:</strong> ${tl.note}.${tl.range[2] > tl.range[1] ? ` Years after ${tl.range[1]} are a trend projection, not a forecast.` : ''}</p>`}
      ${(!tl || tl.kind === 'single') && html`<p class="small"><strong>Data year:</strong> this layer comes from a single data release, so there is no timeline for it.</p>`}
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
