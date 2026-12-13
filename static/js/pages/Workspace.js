// Intelligence workspace: sidebar · interactive map · Ask verybiggis panel.
import { html, useEffect, useMemo, useRef, useState } from '../lib/preact.js';
import { useApp, app, toast, openModal } from '../state/store.js';
import { useServices } from '../state/services.js';
import { stopStory, playShow, mapApi, selectCommunity, clearHighlights, fitFips, recenterOnSelection, pauseStory, pauseFactTour, animateReveal, stepLayer, playLayers, pauseLayers } from '../state/actions.js';
import { Icon, Logo, PoweredBy } from '../components/ui/Icon.js';
import { IconButton } from '../components/ui/controls.js';
import { MapView, VIEWS } from '../components/map/MapView.js';
import { countyLayer, outlineLayer, heatLayer, facilityLayer, labelLayer, placeLabels, highlightLabels, energyLayer, envLayer, makePulse, TECH_COLORS, RADAR } from '../components/map/layers.js';
import { NavControls, LayerPanel, MapKey, CompassRose, tooltipHTML } from '../components/map/controls.js';
import { BivarLegend } from '../components/map/bivariate.js';
import { AskPanel } from '../components/research/AskPanel.js';
import { PublicStage, TitleBar, SubQMini } from '../components/research/PublicStage.js';
import { SubQWindow, QueuePanel, PackageNumbers, FactsCard } from '../components/research/SubQWindow.js';
import { CountyCard } from '../components/map/CountyCard.js';
import { RAMPS } from '../data/topics.js';
import { ramp } from '../lib/util.js';
import { CONFIG } from '../services/config.js';
import { TOPICS, METRICS, topicById } from '../data/topics.js';
import { FACILITY_TYPES, value, population } from '../data/model.js';
import { formatMetric } from '../data/research.js';
import { fmt, store as persist } from '../lib/util.js';

const NAV = [...TOPICS.map(t => ({ id: t.id, label: t.name, icon: t.icon, href: t.id === 'explore' ? '#explore' : `#explore-${t.id}` })),
  { id: 'library', label: 'Library', icon: 'bookmark', href: '#library', sep: true }];

// The workspace shell ignores the live-status poll (every 2.5 s): the panels that show it subscribe to it themselves.
let shellLast = null;
function shellState(st) {
  if (shellLast) {
    let same = true;
    for (const k in st) if (k !== 'publicStatus' && st[k] !== shellLast[k]) { same = false; break; }
    if (same) return shellLast;
  }
  return (shellLast = st);
}

export function Workspace() {
  const { geo } = useServices();
  useEffect(() => () => stopStory(), []);   // leaving the map ends the replay; coming back starts the show again
  const model = geo.model;
  const s = useApp(shellState);
  // The Explore item in the sidebar also (re)starts the show; on first arrival the public-status poller starts it.
  const mounted = useRef(false);
  useEffect(() => { if (mounted.current && s.topic === 'explore' && !app.get().story?.playing) playShow(); mounted.current = true; }, [s.topic]);
  // No timeline control: each layer shows its latest data year (replays may still animate years).
  useEffect(() => { const r = METRICS[s.metric]?.timeline?.range; if (r && !app.get().story) app.set({ year: r[1] }); }, [s.metric]);
  const [api, setApi] = useState(null);
  const [cam, setCam] = useState({ bearing: VIEWS.national.bearing, pitch: VIEWS.national.pitch, zoom: 3.5 });
  const [layerOpen, setLayerOpen] = useState(false);
  const [panelW, setPanelW] = useState(() => Math.round(Math.min(560, Math.max(380, window.innerWidth * 0.3))));
  const phone = useMedia('(max-width: 900px)');
  const plants = useSites('/api/geo/energy-plants', 'plants', s.topic === 'energy' && s.layers.plants);
  const envSites = useSites('/api/geo/env-sites', 'sites', s.topic === 'environment' && s.layers.envsites);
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
    if (topic.metrics.length && (!topic.metrics.includes(a.metric) || a.bivar)) { app.set({ metric: topic.metrics[0], bivar: null }); animateReveal(); }
  }, [s.topic]);

  const selectedC = s.selected ? model.byFips.get(s.selected) : null;
  const layers = useMemo(() => {
    const out = [];
    const fade = s.layers.terrain ? 0.45 : s.layers.heatmap ? 0.45 : 1;
    if (s.layers.choropleth) out.push(countyLayer({ geo: geo.geo, model, metric: s.metric, year: s.year, extrude: false, highlights: s.highlights, selected: s.selected, compare: s.compareWith, bivar: s.bivar, reveal: s.reveal, fade, shade: s.shadeOpacity, elevationScale: (s.layers.heatmap ? 0.35 : 1) * Math.min(1, Math.max(0.25, 2 ** (3.8 - cam.zoom))) }));
    if (s.layers.facilities && s.topic === 'healthcare') out.push(facilityLayer({ model, types: Object.keys(FACILITY_TYPES), radius: cam.zoom < 5 ? 0.8 : 1.4 }));
    if (s.layers.plants && s.topic === 'energy' && plants) out.push(energyLayer({ plants, zoom: cam.zoom }));
    if (s.layers.envsites && s.topic === 'environment' && envSites) out.push(envLayer({ sites: envSites, zoom: cam.zoom }));
    if (s.layers.heatmap) out.push(heatLayer({ model, year: s.year, metric: s.metric }));   // on top of the data, under outlines and labels
    if (s.layers.pulse === false && s.highlights.length) out.push(outlineLayer({ geo: geo.geo, fips: s.highlights, color: [255, 200, 100], width: s.highlights.length > 40 ? 1.2 : 2.2, id: 'finding-outline' }));   // steady outline when the pulse is off
    out.push(outlineLayer({ geo: geo.geo, fips: [s.selected], color: [252, 236, 200], width: 2.6, id: 'sel-outline' }));
    out.push(outlineLayer({ geo: geo.geo, fips: [s.compareWith], color: [95, 220, 211], width: 2.6, id: 'cmp-outline' }));
    if (s.layers.labels) out.push(...placeLabels({ geo: geo.geo, zoom: cam.zoom }));
    if (s.highlights.length) { const hl = highlightLabels({ model, fips: s.highlights }); if (hl) out.push(hl); }
    const labels = [];
    if (selectedC) labels.push({ position: [selectedC.lon, selectedC.lat, 4000], text: `${selectedC.name}, ${selectedC.st}`, offset: [0, -26] });
    const cc = s.compareWith && model.byFips.get(s.compareWith);
    if (cc) labels.push({ position: [cc.lon, cc.lat, 4000], text: `${cc.name}, ${cc.st}`, offset: [0, -26] });
    if (labels.length) out.push(labelLayer({ items: labels, size: 14 }));
    return out;
  }, [s.shadeOpacity, s.layers, s.metric, s.year, s.highlights, s.selected, s.compareWith, s.bivar, s.reveal, s.topic, cam.zoom, plants, envSites]);

  const onClick = info => {
    if (info?.layer?.id?.startsWith('counties') && info.object) selectCommunity(info.object.id, { fly: false });
  };
  const getTooltip = ({ object, layer }) => {
    if (!object || !layer) return null;
    if (layer.id.startsWith('counties')) {
      const c = model.byFips.get(object.id); if (!c) return null;
      return tooltipHTML(`${c.name}, ${c.st}`, [[METRICS[s.metric].short, formatMetric(s.metric, value(c, s.metric, s.year))], ['Residents', fmt.compact(population(c, s.year))]], `${c.region.name} · ${METRICS[s.metric].real ? 'GeoAmCan data' : 'illustrative'}`);
    }
    if (layer.id === 'facilities') return object.real
      ? tooltipHTML(object.name, [['Type', FACILITY_TYPES[object.type].label], ['County', model.byFips.get(object.fips)?.name || '—']], object.type === 'clinic' ? 'HRSA health center site' : 'CMS-listed location')
      : tooltipHTML(FACILITY_TYPES[object.type].label, [['County', model.byFips.get(object.fips)?.name || '']], 'Illustrative location');
    if (layer.id === 'energy-plants') { const c = model.byFips.get(object.f); return tooltipHTML(object.n || 'Power plant', [['Technology', object.t.replace(/_/g, ' ')], ['Capacity', `${fmt.int(object.mw)} MW`], ['Status', object.s], ['County', c ? `${c.name}, ${c.st}` : '—']], 'EIA-860M, October 2026'); }
    if (layer.id === 'env-sites') { const c = model.byFips.get(object.f); const kind = { npl: 'Superfund priority site (NPL)', sf: 'Superfund site', bf: 'Brownfield property', tri: 'Toxic release facility (TRI 2024)' }[object.k]; return tooltipHTML(object.n || kind, [['Type', kind], [object.k === 'tri' ? 'Released' : 'Status', object.k === 'tri' ? `${fmt.int(object.v)} lb` : (object.v || '—')], ['County', c ? `${c.name}, ${c.st}` : '—']], 'U.S. EPA via GeoAmCan'); }
    return null;
  };

  // Highlighted places (facts, findings, replays) pulse and are named on the map.
  useEffect(() => {
    if (!api) return;
    api.setPulse(s.highlights.length && s.layers.pulse !== false ? makePulse({ geo: geo.geo, model, fips: s.highlights }) : null);
  }, [api, s.highlights, model, s.layers.pulse]);
  useEffect(() => () => mapApi.current?.setPulse?.(null), []);

  // Entering or leaving full screen re-centres on what is selected, once the map has its new size.
  const recenterSoon = () => setTimeout(() => { mapApi.current?.resize(); recenterOnSelection(); }, 350);
  const toggleFull = async () => {
    const next = !s.mapFull;
    app.set({ mapFull: next });
    try { if (next) await document.documentElement.requestFullscreen?.(); else if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* fullscreen not allowed in this frame — CSS mode still applies */ }
    recenterSoon();
  };
  useEffect(() => {
    const onFs = () => { if (!document.fullscreenElement && app.get().mapFull) { app.set({ mapFull: false }); recenterSoon(); } };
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
  const openSheet = tab => { if (!tab) return setSheet(false); app.set({ sheetTab: tab, mobileSheet: true }); };
  const setShade = v => { app.set({ shadeOpacity: v }); persist.set('shadeOpacity', v); };
  const onToggle = (id, v) => { app.set({ layers: { ...s.layers, [id]: v } }); if (id === 'terrain') api?.setPitch(v ? 60 : VIEWS.national.pitch); };
  const legend = html`<${MapKey} metric=${s.metric} model=${model} year=${s.year} layers=${s.layers} topic=${s.topic} highlights=${s.highlights.length}
    selected=${s.selected} compare=${s.compareWith} facilityTypes=${FACILITY_TYPES} techColors=${TECH_COLORS} radar=${RADAR} story=${s.story} highlightLabel=${s.highlightLabel}
    bivar=${s.bivar} BivarView=${() => s.bivar && html`<${BivarLegend} x=${s.bivar.x} y=${s.bivar.y} onClear=${() => app.set({ bivar: null })} />`} />`;

  return html`<div class=${`ws ${s.sidebarCollapsed ? 'side-collapsed' : ''} ${s.mapFull ? 'is-full' : ''} ${panelOpen ? 'panel-open' : ''} ${mobileSheet ? 'sheet-open' : ''}`} style=${`--panel-w:${panelW}px`}>
    <aside class="ws-side" aria-label="Workspace navigation">
      <a class="ws-brand" href="#home" aria-label="verybiggis home"><${Logo} size=${30} withName=${!s.sidebarCollapsed} /></a>
      <nav class="ws-nav">
        ${NAV.map(n => html`${n.sep && html`<hr />`}<a href=${n.href} class=${s.topic === n.id ? 'is-on' : s.storyTopics.includes(n.id) ? 'is-also' : ''} aria-current=${s.topic === n.id ? 'page' : undefined} title=${s.storyTopics.includes(n.id) && s.topic !== n.id ? `${n.label} · also part of the analysis on the map` : n.label}>
          <${Icon} name=${n.icon} size=${21} /><span>${n.label}</span></a>`)}
      </nav>
      <div class="ws-side-foot">
        ${!s.sidebarCollapsed && html`<${PoweredBy} variant="stack" />`}
        <button class="ws-collapse" onClick=${() => { app.set({ sidebarCollapsed: !s.sidebarCollapsed }); setTimeout(() => api?.resize(), 320); }} aria-label=${s.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
          <${Icon} name=${s.sidebarCollapsed ? 'chevR' : 'chevL'} size=${18} /><span>Collapse</span>
        </button>
      </div>
    </aside>

    <main class="ws-map" id="main" tabindex="-1" onPointerDown=${e => { if (e.target.tagName === 'CANVAS') { pauseStory(); pauseFactTour(); pauseLayers(); } }} onWheel=${e => { if (e.target.tagName === 'CANVAS') { pauseStory(); pauseFactTour(); pauseLayers(); } }}>
      <${MapView} geo=${geo.geo} fitUS layers=${layers} boundaries=${s.layers.boundaries} terrain=${s.layers.terrain ? (s.layers.choropleth ? 'shade' : '3d') : false} onClick=${onClick} getTooltip=${getTooltip}
        onReady=${a => { setApi(a); mapApi.current = a; if (app.get().highlights.length) fitFips(app.get().highlights, { maxZoom: 5.2 }); else if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) a.home(0); else { a.map.jumpTo({ zoom: a.map.getZoom() - 1.2, pitch: 0, bearing: 8 }); setTimeout(() => { if (!app.get().story) { a.home(3200); setTimeout(() => { if (!app.get().story) animateReveal(); }, 3300); } }, 350); } }}
        onViewChange=${m => { const z = Math.round(m.getZoom() * 4) / 4, b = Math.round(m.getBearing()), p = Math.round(m.getPitch()); setCam(c => (c.bearing === b && c.pitch === p && c.zoom === z ? c : { bearing: b, pitch: p, zoom: z })); }} />

      ${CONFIG.research === 'live' && html`<${TitleBar} topicName=${topic.name} />`}

      ${!phone && html`
      <div class=${`ws-topbar ${CONFIG.research === 'live' ? 'is-row2' : ''}`}>
        <${LayerChips} topic=${topic} metric=${s.metric} bivar=${s.bivar} />
      </div>

      ${CONFIG.research === 'live' && html`<div class="ws-right-stack">
        <${PackageNumbers} />
        <${QueuePanel} />
        <${FactsCard} />
        <div class="rs-spacer"></div>
        <${SubQWindow} />
      </div>`}

      <div class="ws-left-stack">
        ${s.comparePick && html`<div class="hl-banner float-panel is-pick"><${Icon} name="columns" size=${16} /><span>Click a second community to compare</span><button class="text-link small" onClick=${() => app.set({ comparePick: false })}>Cancel</button></div>`}
        ${s.selected && html`<${CountyCard} fips=${s.selected} key=${s.selected} />`}
        ${CONFIG.research === 'live' && html`<${PublicStage} />`}
        ${!s.story && html`<${MapNote} s=${s} />`}
      </div>

      ${layerOpen && html`<${LayerPanel} topic=${s.topic} layers=${s.layers} metric=${s.metric} metrics=${[]}
        onMetric=${m => { app.set({ metric: m, bivar: null }); animateReveal(); }} onClose=${() => setLayerOpen(false)}
        onToggle=${onToggle} shadeOpacity=${s.shadeOpacity} onShadeOpacity=${setShade} />`}

      <div class="ws-right-tools">
        <${CompassRose} bearing=${cam.bearing} pitch=${cam.pitch} onClick=${() => api?.map.easeTo({ bearing: 0, duration: 700 })} />
        <${NavControls} api=${api} bearing=${cam.bearing} pitch=${cam.pitch} full=${s.mapFull} onFull=${toggleFull} />
      </div>
      <div class="ws-bottom">
        <button class=${`btn btn-ghost btn-sm layers-btn ${layerOpen ? 'is-active' : ''}`} onClick=${() => setLayerOpen(!layerOpen)} aria-expanded=${String(layerOpen)} title="Map overlays"><${Icon} name="layers" size=${17} /><span>Overlays</span></button>
        ${legend}
      </div>
      ${!panelOpen && !s.mapFull && html`<button class="panel-reopen btn btn-primary" onClick=${() => { app.set({ panelOpen: true }); setTimeout(() => api?.resize(), 50); }}><${Icon} name="spark" size=${18} /><span>Ask verybiggis</span></button>`}
      `}

      ${phone && html`<div class="phone-bar">
        <button class="btn btn-primary phone-main" onClick=${() => openSheet(mobileSheet && s.sheetTab !== 'ask' ? null : (s.selected ? 'map' : 'analysis'))} aria-expanded=${String(mobileSheet)}>
          <${Icon} name=${mobileSheet ? 'chevD' : 'layers'} size=${18} /><span>${mobileSheet ? 'Show map' : 'Layers & analyses'}</span></button>
        ${!mobileSheet && html`<button class="btn btn-ghost phone-ask" onClick=${() => openSheet('ask')} aria-label="Ask verybiggis"><${Icon} name="spark" size=${18} /></button>`}
      </div>`}
    </main>

    <aside class="ws-panel" aria-label="Ask verybiggis research panel">
      <div class="panel-resize" role="separator" aria-orientation="vertical" aria-label="Resize research panel" tabindex="0" onPointerDown=${startResize} onKeyDown=${keyResize}></div>
      <header class="panel-head">
        <h2 class="panel-title"><${Icon} name="spark" size=${17} />Ask verybiggis <small>your chat is private</small></h2>
        <${IconButton} icon="chevR" label="Collapse research panel" class="panel-collapse" onClick=${() => { app.set({ panelOpen: false }); setTimeout(() => api?.resize(), 50); }} />
      </header>
      ${phone && html`<div class="sheet-tabs" role="tablist">
        ${[['map', 'layers', 'Map'], ['analysis', 'spark', 'Analysis'], ['ask', 'chat', 'Ask']].map(([id, ic, label]) => html`<button role="tab"
          aria-selected=${String(s.sheetTab === id)} class=${s.sheetTab === id ? 'is-on' : ''} onClick=${() => app.set({ sheetTab: id })}><${Icon} name=${ic} size=${16} />${label}</button>`)}
      </div>`}
      <div class="panel-body">
        ${!phone || s.sheetTab === 'ask' ? html`<${AskPanel} />` : s.sheetTab === 'map' ? html`<div class="sheet-scroll thin-scroll">
            ${s.selected && html`<${CountyCard} fips=${s.selected} key=${s.selected} />`}
            <nav class="sheet-topics" aria-label="Topics">${NAV.filter(n => TOPICS.some(t => t.id === n.id)).map(n => html`<a href=${n.href}
              class=${s.topic === n.id ? 'is-on' : s.storyTopics.includes(n.id) ? 'is-also' : ''}><${Icon} name=${n.icon} size=${15} />${n.label}</a>`)}</nav>
            <${LayerChips} topic=${topic} metric=${s.metric} bivar=${s.bivar} />
            ${legend}
            <${LayerPanel} topic=${s.topic} layers=${s.layers} metric=${s.metric} metrics=${[]} inline onMetric=${() => {}} onClose=${() => {}} onToggle=${onToggle} shadeOpacity=${s.shadeOpacity} onShadeOpacity=${setShade} />
          </div>` : html`<div class="sheet-scroll thin-scroll">
            ${CONFIG.research === 'live' && html`<${PublicStage} />`}
            ${!s.story && html`<${MapNote} s=${s} />`}
            <${FactsCard} />
            ${CONFIG.research === 'live' && html`<${SubQWindow} /><${QueuePanel} /><${PackageNumbers} />`}
          </div>`}
      </div>
    </aside>
  </div>`;
}

// What the map is showing (when no replay is running): the highlight, its stand-out fact note, Clear.
function MapNote({ s }) {
  if (!s.highlightLabel) return null;
  return html`<div class="hl-banner float-panel"><span class="dot-warm"></span>
    <span class="hl-text"><span class="hl-what">Showing <strong>${s.highlightLabel}</strong>${s.highlights.length ? ` · ${s.highlights.length} ${s.highlights.length === 1 ? 'county' : 'counties'}` : ''}</span>
      ${s.highlightNote && html`<span class="hl-note"><span class="hl-fact">${s.highlightNote.fact}</span>
        <${SubQMini} a=${s.mapAnalysis} why=${s.highlightNote.why} compact /></span>`}</span>
    <button class="text-link small" onClick=${clearHighlights}>Clear</button></div>`;
}

// Power-plant points for the Energy overlay, fetched once on first use.
const siteCache = {};
function useSites(url, key, on) {
  const [p, setP] = useState(siteCache[url] || null);
  useEffect(() => {
    if (!on || siteCache[url]) return;
    fetch(url).then(r => (r.ok ? r.json() : null)).then(d => { if (d?.[key]) { siteCache[url] = d[key]; setP(d[key]); } }).catch(() => {});
  }, [on]);
  return p;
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
  const choose = m => { pauseStory(); pauseLayers(); app.set({ metric: m, bivar: null }); animateReveal(); };
  const swatch = m => { const r = RAMPS[METRICS[m].ramp]; return r ? `background:linear-gradient(90deg, rgb(${ramp(r, 0.05).join(',')}), rgb(${ramp(r, 0.5).join(',')}), rgb(${ramp(r, 0.95).join(',')}))` : ''; };
  const tour = useApp(st => st.layerTour);
  const replaying = useApp(st => !!st.story?.playing);   // during a replay the findings choose the layer
  const box = useRef();
  useEffect(() => { box.current?.querySelector('.lc.is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }, [metric]);
  return html`<div class="layer-chips" ref=${box} role="group" aria-label=${`${topic.name} map layers`}>
    <span class="lc-topic">${topic.name}</span>
    ${replaying ? html`<span class="lc-set" title="Each finding picks the layer that shows it best. Click another layer to take over.">Layer set by this finding</span>`
      : html`<span class="lc-step" role="group" aria-label=${`Browse ${topic.name} layers`}>
      <span class="lc-step-label">Browse layers</span>
      <button class="icon-btn" aria-label="Previous layer" title="Previous layer" onClick=${() => { pauseStory(); stepLayer(-1, list); }}><${Icon} name="chevL" size=${16} /></button>
      <button class=${`icon-btn ${tour ? 'is-on' : ''}`} aria-label=${tour ? 'Stop playing through layers' : `Play through ${topic.name} layers`} title=${tour ? 'Stop' : `Play through ${topic.name} layers`} onClick=${() => (tour ? pauseLayers() : playLayers(list))}><${Icon} name=${tour ? 'pause' : 'play'} size=${14} /></button>
      <button class="icon-btn" aria-label="Next layer" title="Next layer" onClick=${() => { pauseStory(); stepLayer(1, list); }}><${Icon} name="chevR" size=${16} /></button>
    </span>`}
    ${list.map(m => html`<button class=${`lc ${m === metric && !bivar ? 'is-on' : ''}`} aria-pressed=${String(m === metric && !bivar)}
      title=${replaying && !(m === metric && !bivar) ? 'Show this layer instead (pauses the replay)' : METRICS[m].about || METRICS[m].label} onClick=${() => choose(m)}><i style=${swatch(m)}></i>${METRICS[m].short || METRICS[m].label}</button>`)}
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

