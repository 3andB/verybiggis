// Map UI: navigation controls, level switcher, layer panel, time slider, legend, geographic search.
import { html, useState, useEffect, useRef } from '../../lib/preact.js';
import { Icon } from '../ui/Icon.js';
import { IconButton, Toggle, Slider } from '../ui/controls.js';
import { METRICS, RAMPS } from '../../data/topics.js';
import { formatMetric } from '../../data/research.js';
import { sortedValues } from './layers.js';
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

export const LAYER_DEFS = [
  { id: 'choropleth', label: 'Data shading', icon: 'hex' },
  { id: 'heatmap', label: 'Population heatmap', icon: 'heat' },
  { id: 'facilities', label: 'Healthcare facilities', icon: 'pin', topics: ['healthcare'] },
  { id: 'plants', label: 'Power plants (EIA)', icon: 'bolt', topics: ['energy'] },
  { id: 'envsites', label: 'Superfund, brownfield & toxic-release sites', icon: 'leaf', topics: ['environment'] },
  { id: 'boundaries', label: 'Boundaries', icon: 'border' },
  { id: 'labels', label: 'Place labels (states, cities)', icon: 'pin' },
  { id: 'pulse', label: 'Pulse & radar rings on findings', icon: 'spark' },
  { id: 'terrain', label: 'Terrain relief (real elevation)', icon: 'mountain' },
];

export function LayerPanel({ topic, layers, onToggle, metric, metrics, onMetric, onClose, inline, shadeOpacity = 1, onShadeOpacity }) {
  return html`<div class=${inline ? 'layer-panel is-inline' : 'layer-panel float-panel'} role=${inline ? 'group' : 'dialog'} aria-label="Map overlays">
    <header><h3>Map overlays</h3>${!inline && html`<${IconButton} icon="x" label="Close overlays" onClick=${onClose} />`}</header>
    ${metrics.length > 0 && html`<p class="panel-sub">Indicator</p>`}
    <div class="metric-list">
      ${metrics.map(m => html`<button class=${`metric-opt ${m === metric ? 'is-on' : ''}`} aria-pressed=${String(m === metric)} onClick=${() => onMetric(m)}>
        <i style=${`background:linear-gradient(90deg,${RAMPS[METRICS[m].ramp].map(rgb).join(',')})`}></i>${METRICS[m].label}
        ${METRICS[m].about && html`<small class="metric-about">${METRICS[m].about}</small>`}</button>`)}
    </div>
    <p class="panel-sub">Overlays</p>
    ${LAYER_DEFS.filter(l => !l.topics || l.topics.includes(topic)).map(l => html`<${Toggle} id=${'layer-' + l.id} label=${l.label} icon=${l.icon} checked=${!!layers[l.id]} onChange=${v => onToggle(l.id, v)} />
      ${l.id === 'choropleth' && layers.choropleth && onShadeOpacity && html`<div class="shade-opacity"><${Slider} id=${inline ? 'shade-op-sheet' : 'shade-op'} label="Data shading opacity" compact
        value=${Math.round(shadeOpacity * 100)} min=${15} max=${100} step=${5} format=${v => `${v}%`} onInput=${v => onShadeOpacity(v / 100)}
        hint="Lower it to see the base map, borders and points through the county colours." /></div>`}`)}
    <p class="panel-foot">Terrain relief uses real elevation from the open AWS Terrain Tiles (USGS / SRTM). Turn off Data shading to see it in full 3D.</p>
  </div>`;
}

// Only for layers with yearly data; each layer has its own range (single-year layers show no slider).

// The map key: one line (current layer's colour ramp) that expands into a full key of everything on the map now.
const FUEL_KEY = [['solar', 'Solar'], ['wind', 'Wind'], ['battery', 'Battery'], ['hydro', 'Hydro'], ['nuclear', 'Nuclear'],
  ['natural_gas', 'Gas'], ['coal', 'Coal'], ['petroleum', 'Oil'], ['geothermal', 'Geothermal'], ['biomass', 'Biomass']];
const swatch = (c, shape = 'dot', extra = '') => html`<i class=${`mk-sw is-${shape}`} style=${`--c:rgb(${c.slice(0, 3).join(',')});${extra}`}></i>`;
function KeyRow({ icon, children }) { return html`<li class="mk-row">${icon}<span>${children}</span></li>`; }

export function MapKey({ metric, model, year, layers, topic, bivar, BivarView, highlights, selected, compare, facilityTypes, techColors, radar, story, highlightLabel, fold }) {
  const [collapsed, setCollapsed] = useState(() => fold || localStorage.getItem('vbg.keyCollapsed') === '1');
  const [method, setMethod] = useState(false);
  // State View folds the key so the state has the map to itself (not saved; the visitor can open it again).
  useEffect(() => { if (fold) setCollapsed(true); }, [fold]);
  const d = METRICS[metric];
  if (!d) return null;
  const toggle = () => { localStorage.setItem('vbg.keyCollapsed', collapsed ? '0' : '1'); setCollapsed(!collapsed); };
  const tl = d.timeline;
  const sv = sortedValues(model, metric, year);   // colours are by rank: label the ends and the middle county
  const v = t => sv.length ? sv[Math.round(t * (sv.length - 1))] : 0;
  const stops = RAMPS[d.ramp];
  const yearTxt = tl?.range && tl.kind !== 'single' ? String(year) : (d.vintage ? `data ${d.vintage}` : '');
  const sense = d.sense === 'good' ? 'Brighter = higher (better).' : d.sense === 'need' ? 'Brighter / warmer = more need.' : 'Brighter = higher.';
  const sc = story?.scenes?.[story.i];
  const why = sc ? html`This scene of <i>${story.resp.title}</i> maps it — ${sc.caption?.kicker || sc.label}.`
    : highlightLabel ? html`Chosen for <i>${highlightLabel}</i>.` : 'Chosen in the layer bar above the map.';
  const rampEl = html`<div class="legend-bar" style=${`background:linear-gradient(90deg,${stops.map(rgb).join(',')})`}></div>
    <div class="legend-scale"><span>${formatMetric(metric, v(0))}</span><span>median ${formatMetric(metric, v(0.5))}</span><span>${formatMetric(metric, v(1))}</span></div>`;
  const plants = layers.plants && topic === 'energy';
  const env = layers.envsites && topic === 'environment';
  const fac = layers.facilities && topic === 'healthcare';
  return html`<section class=${`map-key float-panel ${collapsed ? 'is-collapsed' : ''}`} aria-label="Map key">
    <header class="mk-head">
      <div class="mk-title"><span class="mk-kicker">Map key${yearTxt && !bivar ? ` · ${yearTxt}` : ''}</span>
        <b>${bivar ? `${METRICS[bivar.x]?.short || bivar.x} × ${METRICS[bivar.y]?.short || bivar.y}` : d.label}</b></div>
      <button class="icon-btn mk-toggle" aria-expanded=${String(!collapsed)} aria-label=${collapsed ? 'Show the full map key' : 'Shrink the map key'} title=${collapsed ? 'Show the full key' : 'Shrink the key'} onClick=${toggle}>
        <${Icon} name=${collapsed ? 'chevU' : 'chevD'} size=${16} /></button>
    </header>
    ${collapsed ? (!bivar && layers.choropleth && rampEl) : html`<div class="mk-body thin-scroll">
      <div class="mk-sec">
        <p class="mk-sub">Why the counties are coloured</p>
        ${bivar ? html`<${BivarView} />` : layers.choropleth ? html`
          <p class="mk-note">${why}</p>
          <p class="mk-note"><b>${d.label}:</b> ${d.about || ''} ${sense}</p>
          ${rampEl}
          <p class="mk-note muted">Each shade covers about the same number of counties. Grey = no data.</p>
`
          : html`<p class="mk-note">County colouring is off (Overlays → Data shading).</p>`}
      </div>
      <div class="mk-sec">
        <p class="mk-sub">Also on the map</p>
        <ul class="mk-list">
          ${highlights > 0 && html`<${KeyRow} icon=${swatch([255, 190, 80], layers.pulse ? 'area' : 'line')}><b>${layers.pulse ? 'Pulsing amber glow' : 'Amber outline'}</b> — the ${highlights === 1 ? 'county' : `${highlights.toLocaleString()} counties`} this finding is about; other counties are dimmed</${KeyRow}>`}
          ${highlights > 0 && layers.pulse && html`<${KeyRow} icon=${swatch(radar, 'ring')}><b>Cyan radar rings</b> — pinpoint the place${highlights > 12 ? 's (largest by population)' : ''} the finding names</${KeyRow}>`}
          ${plants && html`<li class="mk-fuels"><span class="mk-row">${swatch(techColors.wind, 'col')}<span><b>Tall thin spikes = power plants</b> (EIA). Height = capacity in MW; colour = fuel; faint = planned, not yet built.</span></span>
            <span class="mk-chips">${FUEL_KEY.map(([k, l]) => html`<span>${swatch(techColors[k], 'col')}${l}</span>`)}</span></li>`}
          ${env && html`
            <${KeyRow} icon=${swatch([235, 70, 70], 'ring')}><b>Red ring</b> — Superfund priority site (NPL)</${KeyRow}>
            <${KeyRow} icon=${swatch([240, 140, 150])}>Other Superfund site</${KeyRow}>
            <${KeyRow} icon=${swatch([242, 176, 69])}>Brownfield (green = ready for reuse)</${KeyRow}>
            <${KeyRow} icon=${swatch([170, 120, 235])}>Toxic release facility · bigger = more pounds released</${KeyRow}>`}
          ${fac && Object.values(facilityTypes).map(f => html`<${KeyRow} icon=${swatch(f.color)}>${f.label}</${KeyRow}>`)}
          ${selected && html`<${KeyRow} icon=${swatch([252, 236, 200], 'line')}>Cream outline — the county you selected</${KeyRow}>`}
          ${compare && html`<${KeyRow} icon=${swatch([95, 220, 211], 'line')}>Teal outline — the county you are comparing</${KeyRow}>`}
          ${layers.heatmap && html`<${KeyRow} icon=${swatch([255, 190, 90], 'area', 'filter:blur(2px)')}><b>Heat glow</b> — where people live</${KeyRow}>`}
          ${layers.boundaries && html`<${KeyRow} icon=${swatch([200, 210, 225], 'line')}>State and county borders</${KeyRow}>`}
          ${layers.labels && html`<${KeyRow} icon=${html`<i class="mk-sw is-text">Aa</i>`}>State and city names</${KeyRow}>`}
          ${layers.terrain && html`<${KeyRow} icon=${swatch([150, 140, 120], 'area')}>Relief from real elevation (USGS / SRTM)</${KeyRow}>`}
        </ul>
      </div>
      <div class="mk-sec">
        <button class="text-link small mk-method" aria-expanded=${String(method)} onClick=${() => setMethod(!method)}>${method ? 'Hide method & source' : 'Method & source'}</button>
        ${method && html`${d.source && html`<p class="mk-note muted">${d.source}</p>`}
          <p class="mk-note muted">${d.real ? `GeoAmCan public data · snapshot ${d.vintage || ''}` : 'Illustrative layer'}</p>`}
        <p class="mk-note muted mk-tip">Hover a county for its numbers; click it for a full card.</p>
      </div>
    </div>`}
  </section>`;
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
