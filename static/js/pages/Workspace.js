// Intelligence workspace: sidebar · interactive map · Ask verybiggis panel.
import { html, useEffect, useMemo, useRef, useState } from '../lib/preact.js';
import { useApp, app, toast, openModal } from '../state/store.js';
import { useServices } from '../state/services.js';
import { mapApi, selectCommunity, clearHighlights, fitFips, pauseStory, pauseFactTour, animateReveal } from '../state/actions.js';
import { Icon, Logo, PoweredBy } from '../components/ui/Icon.js';
import { IconButton } from '../components/ui/controls.js';
import { initials } from '../components/ui/chrome.js';
import { MapView, VIEWS } from '../components/map/MapView.js';
import { countyLayer, outlineLayer, terrainLayer, heatLayer, facilityLayer, drivetimeLayer, neighborhoodLayer, labelLayer } from '../components/map/layers.js';
import { NavControls, LayerPanel, TimeSlider, Legend, GeoSearch, tooltipHTML } from '../components/map/controls.js';
import { BivarLegend } from '../components/map/bivariate.js';
import { AskPanel } from '../components/research/AskPanel.js';
import { PublicStage, TitleBar, SubQMini } from '../components/research/PublicStage.js';
import { SubQWindow, QueuePanel, PackageNumbers } from '../components/research/SubQWindow.js';
import { CountyCard } from '../components/map/CountyCard.js';
import { RAMPS } from '../data/topics.js';
import { ramp } from '../lib/util.js';
import { CONFIG } from '../services/config.js';
import { TOPICS, METRICS, topicById } from '../data/topics.js';
import { FACILITY_TYPES, value, population } from '../data/model.js';
import { formatMetric } from '../data/research.js';
import { fmt } from '../lib/util.js';

const NAV = [...TOPICS.map(t => ({ id: t.id, label: t.name, icon: t.icon, href: t.id === 'explore' ? '#explore' : `#explore-${t.id}` })),
  { id: 'saved', label: 'Saved Research', icon: 'bookmark', href: '#saved', sep: true }, { id: 'settings', label: 'Settings', icon: 'settings', href: '#account' }];

export function Workspace() {
  const { geo } = useServices();
  const model = geo.model;
  const s = useApp();
  const [api, setApi] = useState(null);
  const [cam, setCam] = useState({ bearing: VIEWS.national.bearing, pitch: VIEWS.national.pitch, zoom: 3.5 });
  const [layerOpen, setLayerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [panelW, setPanelW] = useState(() => Math.round(Math.min(560, Math.max(380, window.innerWidth * 0.3))));
  const phone = useMedia('(max-width: 900px)');
  const mobileSheet = s.mobileSheet;
  const setSheet = v => app.set({ mobileSheet: v });
  const topic = topicById(s.topic);
  mapApi.model = model; mapApi.geo = geo.geo;

  // Topic → default metric
  useEffect(() => {
    // A replay or fact tour switched topic to match its layer: keep that layer.
    const a = app.get();
    if (a.topicByStory) { app.set({ topicByStory: false }); return; }
    // The visitor picked a topic: show that topic's own layers.
    pauseStory();
    if (!topic.metrics.includes(a.metric) || a.bivar) { app.set({ metric: topic.metrics[0], bivar: null }); animateReveal(); }
  }, [s.topic]);

  const selectedC = s.selected ? model.byFips.get(s.selected) : null;
  const layers = useMemo(() => {
    const out = [];
    if (s.layers.terrain) out.push(terrainLayer({ geo: geo.geo, model }));
    if (s.layers.heatmap) out.push(heatLayer({ model, year: s.year, metric: s.metric }));
    if (s.layers.choropleth && !s.layers.terrain) out.push(countyLayer({ geo: geo.geo, model, metric: s.metric, year: s.year, extrude: s.layers.extrude && s.level !== 'neighborhood', highlights: s.highlights, selected: s.selected, compare: s.compareWith, dimOthers: s.level === 'neighborhood', bivar: s.bivar, reveal: s.reveal, elevationScale: (s.layers.heatmap ? 0.5 : 1) * Math.min(1, Math.max(0.05, 2 ** (3.8 - cam.zoom))) }));
    if (s.level === 'neighborhood' && selectedC) out.push(neighborhoodLayer({ county: selectedC, metric: s.metric, year: s.year }));
    if (s.layers.drivetime && selectedC && s.topic === 'healthcare') out.push(drivetimeLayer({ county: selectedC }));
    if (s.layers.facilities && s.topic === 'healthcare') out.push(facilityLayer({ model, types: Object.keys(FACILITY_TYPES), radius: s.level === 'national' ? 0.8 : 1.4 }));
    if (s.highlights.length) out.push(outlineLayer({ geo: geo.geo, fips: s.highlights, color: [242, 176, 69], width: 1, id: 'hl-outline' }));
    out.push(outlineLayer({ geo: geo.geo, fips: [s.selected], color: [252, 236, 200], width: 2.6, id: 'sel-outline' }));
    out.push(outlineLayer({ geo: geo.geo, fips: [s.compareWith], color: [95, 220, 211], width: 2.6, id: 'cmp-outline' }));
    const labels = [];
    if (selectedC) labels.push({ position: [selectedC.lon, selectedC.lat, 4000], text: `${selectedC.name}, ${selectedC.st}`, offset: [0, -26] });
    const cc = s.compareWith && model.byFips.get(s.compareWith);
    if (cc) labels.push({ position: [cc.lon, cc.lat, 4000], text: `${cc.name}, ${cc.st}`, offset: [0, -26] });
    if (labels.length) out.push(labelLayer({ items: labels, size: 14 }));
    return out;
  }, [s.layers, s.metric, s.year, s.highlights, s.selected, s.compareWith, s.level, s.bivar, s.reveal, s.topic, cam.zoom]);

  const onClick = info => {
    if (info?.layer?.id === 'counties' && info.object) selectCommunity(info.object.id, { fly: false });
  };
  const getTooltip = ({ object, layer }) => {
    if (!object || !layer) return null;
    if (layer.id === 'counties') {
      const c = model.byFips.get(object.id); if (!c) return null;
      return tooltipHTML(`${c.name}, ${c.st}`, [[METRICS[s.metric].short, formatMetric(s.metric, value(c, s.metric, s.year))], ['Residents', fmt.compact(population(c, s.year))]], `${c.region.name} · ${METRICS[s.metric].real ? 'GeoAmCan data' : 'illustrative'}`);
    }
    if (layer.id === 'facilities') return object.real
      ? tooltipHTML(object.name, [['Type', FACILITY_TYPES[object.type].label], ['County', model.byFips.get(object.fips)?.name || '—']], object.type === 'clinic' ? 'HRSA health center site' : 'CMS-listed location')
      : tooltipHTML(FACILITY_TYPES[object.type].label, [['County', model.byFips.get(object.fips)?.name || '']], 'Illustrative location');
    if (layer.id === 'drivetime') return tooltipHTML(`${object.minutes}-minute drive`, [], 'Illustrative drive-time area');
    return null;
  };

  const setLevel = lv => {
    app.set({ level: lv, layers: lv === 'neighborhood' ? { ...s.layers, choropleth: true } : s.layers });
    if (!api) return;
    if (lv === 'national') { api.home(); return; }
    if (!selectedC) return;
    if (lv === 'state') { const b = geo.stateBounds(selectedC.fips.slice(0, 2)); api.fitBounds(b, { maxZoom: 7, pitch: 40 }); }
    if (lv === 'county') fitFips([selectedC.fips], { maxZoom: 8, pitch: 45 });
    if (lv === 'neighborhood') fitFips([selectedC.fips], { maxZoom: 10, pitch: 58, padding: 30 });
  };

  const onPick = r => {
    if (r.kind === 'state') { api?.fitBounds(geo.stateBounds(r.fips), { maxZoom: 7 }); app.set({ level: 'state' }); }
    else selectCommunity(r.fips);
  };

  const toggleFull = async () => {
    const next = !s.mapFull;
    app.set({ mapFull: next });
    try { if (next) await document.documentElement.requestFullscreen?.(); else if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* fullscreen not allowed in this frame — CSS mode still applies */ }
  };
  useEffect(() => {
    const onFs = () => { if (!document.fullscreenElement && app.get().mapFull) app.set({ mapFull: false }); };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Panel resizing
  const drag = useRef(null);
  const startResize = e => {
    e.preventDefault();
    drag.current = { x: e.clientX, w: panelW };
    const move = ev => setPanelW(Math.round(Math.min(Math.max(340, drag.current.w - (ev.clientX - drag.current.x)), window.innerWidth * 0.55)));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); api?.resize(); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const keyResize = e => { if (e.key === 'ArrowLeft') setPanelW(w => Math.min(w + 24, window.innerWidth * 0.55)); if (e.key === 'ArrowRight') setPanelW(w => Math.max(340, w - 24)); };

  const panelOpen = s.panelOpen && !s.mapFull;

  return html`<div class=${`ws ${s.sidebarCollapsed ? 'side-collapsed' : ''} ${s.mapFull ? 'is-full' : ''} ${panelOpen ? 'panel-open' : ''} ${mobileSheet ? 'sheet-open' : ''}`} style=${`--panel-w:${panelW}px`}>
    <aside class="ws-side" aria-label="Workspace navigation">
      <a class="ws-brand" href="#home" aria-label="verybiggis home"><${Logo} size=${30} withName=${!s.sidebarCollapsed} /></a>
      <nav class="ws-nav">
        ${NAV.map(n => html`${n.sep && html`<hr />`}<a href=${n.href} class=${s.topic === n.id ? 'is-on' : s.storyTopics.includes(n.id) ? 'is-also' : ''} aria-current=${s.topic === n.id ? 'page' : undefined} title=${s.storyTopics.includes(n.id) && s.topic !== n.id ? `${n.label} · also part of the analysis on the map` : n.label}>
          <${Icon} name=${n.icon} size=${21} /><span>${n.label}</span></a>`)}
      </nav>
      <div class="ws-side-foot">
        ${!s.sidebarCollapsed && html`<${PoweredBy} variant="stack" />`}
        <a class="ws-user" href=${s.user.guest ? '#signin' : '#account'} title=${s.user.guest ? 'Sign in' : s.user.name}>
          <span class="avatar">${s.user.guest ? html`<${Icon} name="user" size=${18} />` : initials(s.user.name)}</span><span>${s.user.guest ? 'Guest · Sign in' : s.user.name}</span>
        </a>
        <button class="ws-collapse" onClick=${() => { app.set({ sidebarCollapsed: !s.sidebarCollapsed }); setTimeout(() => api?.resize(), 320); }} aria-label=${s.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
          <${Icon} name=${s.sidebarCollapsed ? 'chevR' : 'chevL'} size=${18} /><span>Collapse</span>
        </button>
      </div>
    </aside>

    <main class="ws-map" id="main" tabindex="-1" onPointerDown=${e => { if (e.target.tagName === 'CANVAS') { pauseStory(); pauseFactTour(); } }} onWheel=${e => { if (e.target.tagName === 'CANVAS') { pauseStory(); pauseFactTour(); } }}>
      <${MapView} geo=${geo.geo} fitUS layers=${layers} boundaries=${s.layers.boundaries} onClick=${onClick} getTooltip=${getTooltip}
        onReady=${a => { setApi(a); mapApi.current = a; if (app.get().highlights.length) fitFips(app.get().highlights, { maxZoom: 5.2 }); }}
        onViewChange=${m => { const z = Math.round(m.getZoom() * 4) / 4; setCam(c => (c.bearing === m.getBearing() && c.pitch === m.getPitch() && c.zoom === z ? c : { bearing: m.getBearing(), pitch: m.getPitch(), zoom: z })); }} />

      ${CONFIG.research === 'live' && html`<${TitleBar} topicName=${topic.name} />`}
      <div class=${`ws-topbar ${CONFIG.research === 'live' ? 'is-row2' : ''}`}>
        <a class="ws-mobile-home" href="#home" aria-label="verybiggis home"><${Logo} size=${28} withName=${false} /></a>
        <${LayerChips} topic=${topic} metric=${s.metric} bivar=${s.bivar} />
        <div class="tb-tools">
          <button class=${`icon-btn tool-btn ${searchOpen ? 'is-active' : ''}`} aria-label="Find a county or state" aria-expanded=${String(searchOpen)} onClick=${() => setSearchOpen(!searchOpen)}><${Icon} name="search" size=${18} /></button>
          ${searchOpen && html`<div class="search-pop float-panel"><${GeoSearch} service=${geo} onPick=${r => { setSearchOpen(false); onPick(r); }} /></div>`}
          <button class=${`btn btn-ghost btn-sm layers-btn ${layerOpen ? 'is-active' : ''}`} onClick=${() => setLayerOpen(!layerOpen)} aria-expanded=${String(layerOpen)} title="Map overlays"><${Icon} name="layers" size=${17} /><span>Overlays</span></button>
        </div>
      </div>

      <nav class="topic-pills" aria-label="Topics">${NAV.filter(n => TOPICS.some(t => t.id === n.id)).map(n => html`<a href=${n.href}
        class=${s.topic === n.id ? 'is-on' : s.storyTopics.includes(n.id) ? 'is-also' : ''} aria-current=${s.topic === n.id ? 'page' : undefined}><${Icon} name=${n.icon} size=${15} />${n.label}</a>`)}</nav>

      ${CONFIG.research === 'live' && !phone && html`<div class="ws-right-stack">
        <${PackageNumbers} />
        <${QueuePanel} />
        <div class="rs-spacer"></div>
        <${SubQWindow} />
      </div>`}

      <div class="ws-left-stack">
      ${s.selected && html`<${CountyCard} fips=${s.selected} key=${s.selected} />`}
      ${CONFIG.research === 'live' && html`<${PublicStage} />`}
      ${s.highlightLabel && html`<div class=${`hl-banner float-panel ${s.highlightQuestion ? 'has-q' : ''}`}><span class="dot-warm"></span>
        <span class="hl-text">${s.highlightQuestion && html`<q class="hl-q" title=${s.highlightQuestion}>${s.highlightQuestion}</q>`}
          <span class="hl-what">Showing <strong>${s.highlightLabel}</strong>${s.highlights.length ? ` · ${s.highlights.length} ${s.highlights.length === 1 ? 'county' : 'counties'}` : ''}</span>
          ${s.highlightNote && html`<span class="hl-note"><span class="hl-fact">${s.highlightNote.fact}</span>
            <${SubQMini} a=${s.mapAnalysis} why=${s.highlightNote.why} compact /></span>`}</span>
        <button class="text-link small" onClick=${clearHighlights}>Clear</button></div>`}
      </div>
      ${s.comparePick && html`<div class="hl-banner float-panel is-pick"><${Icon} name="columns" size=${16} /><span>Click a second community to compare</span><button class="text-link small" onClick=${() => app.set({ comparePick: false })}>Cancel</button></div>`}

      ${layerOpen && html`<${LayerPanel} topic=${s.topic} layers=${s.layers} metric=${s.metric} metrics=${[]}
        onMetric=${m => { app.set({ metric: m, bivar: null }); animateReveal(); }} onClose=${() => setLayerOpen(false)}
        onToggle=${(id, v) => { app.set({ layers: { ...s.layers, [id]: v } }); if (id === 'drivetime' && v && !s.selected) toast('Select a community to see its drive-time areas'); if (id === 'terrain' && v) api?.setPitch(60); }} />`}

      ${!phone && html`<div class="ws-right-tools">
        <${NavControls} api=${api} bearing=${cam.bearing} pitch=${cam.pitch} full=${s.mapFull} onFull=${toggleFull} />
      </div>`}
      <div class=${phone ? 'ws-dock' : 'ws-bottom'}>
        ${phone && CONFIG.research === 'live' && html`<${PackageNumbers} />`}
        ${s.bivar ? html`<${BivarLegend} x=${s.bivar.x} y=${s.bivar.y} onClear=${() => app.set({ bivar: null })} />`
          : html`<${Legend} metric=${s.metric} model=${model} year=${s.year} note=${s.layers.terrain ? 'Terrain relief shown · illustrative' : undefined} />`}
        <${TimeSlider} year=${s.year} metric=${s.metric} onChange=${y => app.set({ year: y })} />
        ${phone && CONFIG.research === 'live' && html`<${SubQWindow} />`}
      </div>
      ${!panelOpen && !s.mapFull && html`<button class="panel-reopen btn btn-primary" onClick=${() => { app.set({ panelOpen: true }); setTimeout(() => api?.resize(), 50); }}><${Icon} name="spark" size=${18} /><span>Ask verybiggis</span></button>`}
      <button class="sheet-toggle btn btn-primary" onClick=${() => setSheet(!mobileSheet)} aria-expanded=${String(mobileSheet)}><${Icon} name=${mobileSheet ? 'chevD' : 'spark'} size=${18} /><span>${mobileSheet ? 'Show map' : 'Ask verybiggis'}</span></button>
    </main>

    <aside class="ws-panel" aria-label="Ask verybiggis research panel">
      <div class="panel-resize" role="separator" aria-orientation="vertical" aria-label="Resize research panel" tabindex="0" onPointerDown=${startResize} onKeyDown=${keyResize}></div>
      <header class="panel-head">
        <h2 class="panel-title"><${Icon} name="spark" size=${17} />Ask verybiggis <small>your chat is private</small></h2>
        <${IconButton} icon="chevR" label="Collapse research panel" class="panel-collapse" onClick=${() => { app.set({ panelOpen: false }); setTimeout(() => api?.resize(), 50); }} />
      </header>
      <div class="panel-body">
        <${AskPanel} />
      </div>
    </aside>
  </div>`;
}

// True while a CSS media query matches (phones and small tablets get a docked layout).
function useMedia(q) {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const mq = window.matchMedia(q); const on = () => setM(mq.matches); mq.addEventListener('change', on); return () => mq.removeEventListener('change', on); }, [q]);
  return m;
}

// Layer chips: the topic's indicators as buttons; switching animates the map in. "Compare two" opens an X × Y picker.
function LayerChips({ topic, metric, bivar }) {
  const [pick, setPick] = useState(false);
  const all = Object.keys(METRICS).filter(m => METRICS[m].real);
  const [x, setX] = useState(bivar?.x || metric);
  const [y, setY] = useState(bivar?.y || all.find(m => m !== metric) || metric);
  const list = [...new Set([...topic.metrics, metric])].filter(m => METRICS[m]);
  const choose = m => { pauseStory(); app.set({ metric: m, bivar: null }); animateReveal(); };
  const swatch = m => { const r = RAMPS[METRICS[m].ramp]; return r ? `background:linear-gradient(90deg, rgb(${ramp(r, 0.05).join(',')}), rgb(${ramp(r, 0.5).join(',')}), rgb(${ramp(r, 0.95).join(',')}))` : ''; };
  return html`<div class="layer-chips" role="group" aria-label=${`${topic.name} map layers`}>
    <span class="lc-topic">${topic.name}</span>
    ${list.map(m => html`<button class=${`lc ${m === metric && !bivar ? 'is-on' : ''}`} aria-pressed=${String(m === metric && !bivar)}
      title=${METRICS[m].about || METRICS[m].label} onClick=${() => choose(m)}><i style=${swatch(m)}></i>${METRICS[m].short || METRICS[m].label}</button>`)}
    ${all.length > 1 && html`<button class=${`lc lc-compare ${bivar ? 'is-on' : ''}`} aria-expanded=${String(pick)} onClick=${() => setPick(!pick)}>
      <i class="lc-bivar"></i>${bivar ? `${METRICS[bivar.x]?.short} × ${METRICS[bivar.y]?.short}` : 'Compare two'}</button>`}
    ${pick && html`<div class="lc-pop float-panel">
      <p>Colour every county by two indicators at once.</p>
      <label>Across <select value=${x} onChange=${e => setX(e.currentTarget.value)}>${all.map(m => html`<option value=${m} selected=${m === x}>${METRICS[m].label}</option>`)}</select></label>
      <label>Up <select value=${y} onChange=${e => setY(e.currentTarget.value)}>${all.map(m => html`<option value=${m} selected=${m === y}>${METRICS[m].label}</option>`)}</select></label>
      <button class="btn btn-primary btn-sm" disabled=${x === y} onClick=${() => { pauseStory(); app.set({ metric: x, bivar: { x, y } }); animateReveal(); setPick(false); }}>Show both</button>
    </div>`}
  </div>`;
}

