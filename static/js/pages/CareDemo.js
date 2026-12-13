// Flagship demonstration: "Where America Needs Care" — hypothetical healthcare investment scenario.
/* global deck */
import { html, useEffect, useMemo, useRef, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { Icon, Logo, PoweredBy } from '../components/ui/Icon.js';
import { Slider, Modal, IconButton } from '../components/ui/controls.js';
import { MapView } from '../components/map/MapView.js';
import { sitesLayer, facilityLayer, outlineLayer, labelLayer } from '../components/map/layers.js';
import { NavControls, tooltipHTML } from '../components/map/controls.js';
import { BarRows, PairedBars } from '../components/charts/charts.js';
import { CATEGORIES, FACTORS, PRESETS, ASSUMPTIONS, runScenario, factorValues, needScore } from '../data/careScenario.js';
import { REGIONS } from '../data/geography.js';
import { FACILITY_TYPES, population } from '../data/model.js';
import { RAMPS } from '../data/topics.js';
import { fmt, ramp, rgb, store as persist } from '../lib/util.js';
import { boundsOf } from '../lib/geo.js';

const LENSES = [
  { id: 'need', label: 'Combined need' }, { id: 'density', label: 'Population density' }, { id: 'aging', label: 'Aging' },
  { id: 'facilities', label: 'Existing facilities' }, { id: 'rural', label: 'Rural' }, { id: 'poverty', label: 'Poverty' },
  { id: 'transport', label: 'Transportation' }, { id: 'shortage', label: 'Shortages' },
];
const LENS_RAMP = { density: 'tide', facilities: 'tide' };
const carePad = map => {
  const w = map.getContainer().clientWidth, h = map.getContainer().clientHeight;
  if (w < 1180) return { top: 70, bottom: 60, left: 10, right: 10 };
  return { top: 120, bottom: 70, left: Math.min(350, w * 0.27) + 24, right: Math.min(360, w * 0.27) + 70 };
};

export function CareDemo() {
  const { geo } = useServices();
  const model = geo.model;
  const saved = persist.get('care', null);
  const [budget, setBudget] = useState(saved?.budget ?? 1e9);
  const [cats, setCats] = useState(saved?.cats ?? CATEGORIES.map(c => c.id));
  const [shares, setShares] = useState(saved?.shares ?? { primary: 1, nursing: 1, behavioral: 1, rural: 1 });
  const [mult, setMult] = useState(saved?.mult ?? PRESETS[0].mult);
  const [preset, setPreset] = useState(saved?.preset ?? 'balanced');
  const [lens, setLens] = useState('need');
  const [api, setApi] = useState(null);
  const [cam, setCam] = useState({ bearing: -8, pitch: 45 });
  const [showAssume, setAssume] = useState(false);
  const [focus, setFocus] = useState(null);
  const [cmp, setCmp] = useState(['delta', 'plains']);
  const [pulse, setPulse] = useState(0);
  const [tab, setTab] = useState('results');
  const prev = useRef(null);
  const [delta, setDelta] = useState(null);

  useEffect(() => { persist.set('care', { budget, cats, shares, mult, preset }); }, [budget, cats, shares, mult, preset]);

  const result = useMemo(() => runScenario(model, { budget, categories: cats, mult, shares }), [budget, cats, mult, shares]);
  const [fresh, setFresh] = useState(() => new Set());
  useEffect(() => {
    if (prev.current) {
      const before = new Set(prev.current.sites.map(x => x.key));
      const now = new Set(result.sites.map(x => x.key));
      const added = [...now].filter(k => !before.has(k));
      setDelta({ added: added.length, removed: [...before].filter(k => !now.has(k)).length });
      setFresh(new Set(added));
    }
    prev.current = result;
  }, [result]);

  // pulse animation for newly selected sites
  useEffect(() => {
    if (!fresh.size) return;
    let raf, t0 = performance.now();
    const tick = now => { const t = (now - t0) / 1400; if (t > 2) { setPulse(0); return; } setPulse(t % 1); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fresh]);

  const lensValues = useMemo(() => {
    const m = new Map();
    for (const c of model.counties) m.set(c.fips, lens === 'need' ? needScore(model, c, mult) : factorValues(model, c)[lens]);
    if (lens === 'need') { const v = [...m.values()].sort((a, b) => a - b); const lo = v[Math.floor(v.length * 0.04)], hi = v[Math.floor(v.length * 0.97)]; for (const [k, x] of m) m.set(k, Math.max(0, Math.min(1, (x - lo) / (hi - lo)))); }
    return m;
  }, [lens, mult]);

  const baseLayer = useMemo(() => {
    const r = RAMPS[LENS_RAMP[lens] || 'ember'];
    const inv = lens === 'facilities';
    return new deck.GeoJsonLayer({
      id: 'care-lens', data: geo.geo.countiesFC, filled: true, stroked: false, extruded: false, pickable: true, autoHighlight: true, highlightColor: [245, 240, 230, 70],
      getFillColor: f => { const v = lensValues.get(f.id) ?? 0; return [...ramp(r, inv ? 1 - v : v), 200]; },
      transitions: { getFillColor: 600 }, updateTriggers: { getFillColor: [lens, lensValues] },
    });
  }, [lensValues, lens]);

  const layers = useMemo(() => {
    const out = [baseLayer];
    if (lens === 'facilities') out.push(facilityLayer({ model, types: Object.keys(FACILITY_TYPES), radius: 0.9 }));
    out.push(...sitesLayer({ sites: result.sites, categories: CATEGORIES, budgetKey: `${budget}-${cats.join()}-${JSON.stringify(mult)}`, pulse, fresh }));
    const fr = REGIONS.filter(r => cmp.includes(r.id));
    out.push(outlineLayer({ geo: geo.geo, fips: model.counties.filter(c => c.region.id === cmp[0]).map(c => c.fips), color: [242, 176, 69], width: 1.2, id: 'cmp-a' }));
    out.push(outlineLayer({ geo: geo.geo, fips: model.counties.filter(c => c.region.id === cmp[1]).map(c => c.fips), color: [95, 220, 211], width: 1.2, id: 'cmp-b' }));
    out.push(labelLayer({ items: fr.map(r => ({ position: [r.lon, r.lat, 60000], text: r.name })), size: 15, id: 'region-labels' }));
    if (focus) out.push(labelLayer({ items: [{ position: [focus.lon, focus.lat, 340000], text: `${focus.name}, ${focus.st}` }], size: 15, id: 'focus-label', color: [252, 236, 200, 255] }));
    return out;
  }, [baseLayer, result, pulse, fresh, cmp, focus]);

  const getTooltip = ({ object, layer }) => {
    if (!object || !layer) return null;
    if (layer.id === 'sites') {
      const cat = CATEGORIES.find(c => c.id === object.cat);
      return tooltipHTML(`${object.name}, ${object.st}`, [['Investment', cat.label], ['Hypothetical cost', fmt.money(object.cost)], ['Potential reach', `${fmt.int(object.reach)} people`], ['Priority score', fmt.int(object.score * 100)]], `${object.region} · hypothetical site`);
    }
    if (layer.id === 'care-lens') {
      const c = model.byFips.get(object.id); if (!c) return null;
      const f = factorValues(model, c);
      return tooltipHTML(`${c.name}, ${c.st}`, [['Combined need', fmt.int(needScore(model, c, mult) * 100)], ['Aging (2030)', fmt.int(f.aging * 100)], ['Poverty', fmt.int(f.poverty * 100)], ['Transportation', fmt.int(f.transport * 100)]], 'Index values 0–100 · illustrative');
    }
    return null;
  };

  const applyPreset = id => { setPreset(id); setMult(PRESETS.find(p => p.id === id).mult); };
  const setFactor = (k, v) => { setPreset('custom'); setMult({ ...mult, [k]: v }); };
  const toggleCat = id => setCats(cats.includes(id) ? cats.filter(c => c !== id) : [...cats, id]);
  const flyTo = site => { setFocus(site); api?.flyTo({ center: [site.lon, site.lat], zoom: 6.4, pitch: 55, bearing: -15 }); };
  const flyRegion = id => { const b = boundsOf(model, model.counties.filter(c => c.region.id === id).map(c => c.fips)); api?.fitBounds(b, { maxZoom: 6.5 }); };

  const byRegion = Object.entries(result.byRegion).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const catTotals = CATEGORIES.filter(c => cats.includes(c.id)).map(c => ({ c, n: result.sites.filter(s => s.cat === c.id).length }));
  const leftover = budget - result.spent;

  return html`<div class="care">
    <header class="care-bar">
      <a href="#home" class="care-brand" aria-label="verybiggis home"><${Logo} size=${28} /></a>
      <div class="care-bar-title"><h1>Where America Needs Care</h1><p>Hypothetical scenario · illustrative data</p></div>
      <${PoweredBy} variant="glass" class="hide-md" />
      <nav class="care-bar-links"><a class="btn btn-quiet btn-sm" href="#explore-healthcare"><${Icon} name="compass" size=${16} /><span>Open workspace</span></a>
        <button class="btn btn-ghost btn-sm" onClick=${() => setAssume(true)}><${Icon} name="info" size=${16} /><span>Assumptions</span></button></nav>
    </header>

    <main class="care-stage" id="main" tabindex="-1">
      <div class="care-map">
        <${MapView} geo=${geo.geo} fitUS padFn=${carePad} layers=${layers} getTooltip=${getTooltip} onReady=${setApi}
          onClick=${info => { if (info?.layer?.id === 'sites' && info.object) flyTo(info.object); }}
          onViewChange=${m => setCam({ bearing: m.getBearing(), pitch: m.getPitch() })} label="Map of hypothetical healthcare investment sites" />
        <div class="care-nav"><${NavControls} api=${api} bearing=${cam.bearing} pitch=${cam.pitch} /></div>
        <div class="lens-bar float-panel" role="radiogroup" aria-label="Map lens">
          <span class="lens-label">Map lens</span>
          ${LENSES.map(l => html`<button role="radio" aria-checked=${String(lens === l.id)} class=${lens === l.id ? 'is-on' : ''} onClick=${() => setLens(l.id)}>${l.label}</button>`)}
        </div>
        <div class="care-legend float-panel">
          ${catTotals.map(({ c, n }) => html`<span><i style=${`background:${rgb(c.color)}`}></i>${c.short} <b>${n}</b></span>`)}
          <span class="care-legend-ramp"><em style=${`background:linear-gradient(90deg,${RAMPS[LENS_RAMP[lens] || 'ember'].map(rgb).join(',')})`}></em>${LENSES.find(l => l.id === lens).label}${lens === 'facilities' ? ' (brighter = fewer)' : ''}</span>
        </div>
      </div>

      <section class="care-controls float-panel thin-scroll" aria-label="Scenario controls">
        <p class="care-q">If America had <strong>${fmt.money(budget)}</strong> to improve healthcare accessibility, where could that investment make the greatest difference?</p>
        <div class="budget">
          <${Slider} id="budget" label="Investment amount" value=${budget / 1e6} min=${100} max=${5000} step=${50} format=${v => fmt.money(v * 1e6)} onInput=${v => setBudget(v * 1e6)} />
          <div class="budget-ticks"><button onClick=${() => setBudget(5e8)}>$500M</button><button onClick=${() => setBudget(1e9)}>$1B</button><button onClick=${() => setBudget(2.5e9)}>$2.5B</button><button onClick=${() => setBudget(5e9)}>$5B</button></div>
        </div>

        <h2 class="cc-h">Healthcare categories</h2>
        <div class="cats">
          ${CATEGORIES.map(c => {
            const on = cats.includes(c.id);
            return html`<div class=${`cat ${on ? 'is-on' : ''}`}>
              <button class="cat-toggle" aria-pressed=${String(on)} onClick=${() => toggleCat(c.id)}>
                <i style=${`background:${rgb(c.color)}`}></i><span><strong>${c.label}</strong><small>${fmt.money(c.cost)} per ${c.unit}</small></span>
                <span class="cat-check">${on && html`<${Icon} name="check" size=${14} />`}</span>
              </button>
              ${on && cats.length > 1 && html`<${Slider} compact id=${'share-' + c.id} label="Share of budget" value=${shares[c.id]} min=${0.25} max=${3} step=${0.25}
                format=${v => `${Math.round(v / cats.reduce((s, k) => s + shares[k], 0) * 100)}%`} onInput=${v => setShares({ ...shares, [c.id]: v })} />`}
            </div>`;
          })}
        </div>

        <h2 class="cc-h">Priorities</h2>
        <div class="presets" role="radiogroup" aria-label="Priority presets">
          ${PRESETS.map(p => html`<button role="radio" aria-checked=${String(preset === p.id)} class=${preset === p.id ? 'is-on' : ''} onClick=${() => applyPreset(p.id)}>${p.label}</button>`)}
        </div>
        <div class="factors">
          ${FACTORS.map(f => html`<${Slider} compact id=${'f-' + f.id} label=${f.label} value=${mult[f.id]} min=${0} max=${2} step=${0.1}
            format=${v => (v === 0 ? 'Off' : `${v.toFixed(1)}×`)} onInput=${v => setFactor(f.id, v)} />`)}
        </div>
        <button class="text-link small" onClick=${() => setAssume(true)}><${Icon} name="info" size=${15} /> How this scenario is calculated</button>
      </section>

      <section class="care-results float-panel thin-scroll" aria-label="Scenario results" aria-live="polite">
        <div class="care-tabs" role="tablist">
          <button role="tab" aria-selected=${String(tab === 'results')} class=${tab === 'results' ? 'is-on' : ''} onClick=${() => setTab('results')}>Results</button>
          <button role="tab" aria-selected=${String(tab === 'compare')} class=${tab === 'compare' ? 'is-on' : ''} onClick=${() => setTab('compare')}>Compare regions</button>
        </div>
        ${tab === 'results' ? html`
          <div class="care-figs">
            <div><strong>${fmt.int(result.sites.length)}</strong><span>hypothetical sites</span></div>
            <div><strong>${fmt.compact(result.reach)}</strong><span>people potentially reached each year</span></div>
            <div><strong>${fmt.int(result.counties)}</strong><span>counties</span></div>
            <div><strong>${fmt.money(result.spent)}</strong><span>allocated${leftover >= 1e6 ? ` · ${fmt.money(leftover)} unassigned` : ''}</span></div>
          </div>
          ${delta && (delta.added || delta.removed) ? html`<p class="care-delta" key=${result.spent + '-' + delta.added}><${Icon} name="spark" size=${15} /><span>Your last change added <b>${delta.added}</b> location${delta.added === 1 ? '' : 's'} and removed <b>${delta.removed}</b>. New sites pulse on the map.</span></p>` : html`<p class="care-delta is-quiet">Adjust priorities or categories to see how the map changes.</p>`}
          <h3 class="cr-h">Where the investment goes</h3>
          <${BarRows} rows=${byRegion.map(([name, n]) => ({ label: name, value: n, display: `${n} sites`, tone: 'warm' }))} />
          <h3 class="cr-h">Highest-priority locations</h3>
          <ol class="site-list">
            ${result.sites.slice(0, 12).map(sx => { const c = CATEGORIES.find(k => k.id === sx.cat); return html`<li>
              <button onClick=${() => flyTo(sx)} class=${focus?.key === sx.key ? 'is-on' : ''}>
                <i style=${`background:${rgb(c.color)}`}></i>
                <span><strong>${sx.name}, ${sx.st}</strong><small>${c.label} · ${sx.region}</small></span>
                <em>${fmt.int(sx.score * 100)}</em>
              </button></li>`; })}
          </ol>
          <p class="tp-small">Priority score 0–100 blends the factors for each category. All figures are hypothetical.</p>
        ` : html`<${RegionCompare} model=${model} cmp=${cmp} setCmp=${setCmp} result=${result} onFly=${flyRegion} />`}
      </section>
    </main>

    ${showAssume && html`<${Modal} title="Scenario assumptions" onClose=${() => setAssume(false)} wide>
      <p class="modal-lead">This is a hypothetical planning exercise built on illustrative data. It shows how priorities shape outcomes; it does not recommend real investments.</p>
      <ul class="tp-limits">${ASSUMPTIONS.map(a => html`<li>${a}</li>`)}</ul>
      <h3 class="tp-h">Category assumptions</h3>
      <div class="scroll"><table class="tp-table">
        <thead><tr><th>Category</th><th>Unit</th><th>Hypothetical cost</th><th>Annual reach per site</th><th>Factor weights</th></tr></thead>
        <tbody>${CATEGORIES.map(c => html`<tr><td>${c.label}</td><td>${c.unit}</td><td>${fmt.money(c.cost)}</td><td>${fmt.int(c.reach)} ${c.reachLabel}</td>
          <td>${Object.entries(c.weights).map(([k, w]) => `${FACTORS.find(f => f.id === k).label} ${Math.round(w * 100)}%`).join(' · ')}</td></tr>`)}</tbody>
      </table></div>
      <h3 class="tp-h">Factors</h3>
      <ul class="tp-limits">${FACTORS.map(f => html`<li><strong>${f.label}:</strong> ${f.hint}. Normalized 0–1 across counties.</li>`)}</ul>
    </${Modal}>`}
  </div>`;
}

function RegionCompare({ model, cmp, setCmp, result, onFly }) {
  const regionOpts = REGIONS.filter(r => !['alaska', 'hawaii'].includes(r.id));
  const stats = id => {
    const list = model.counties.filter(c => c.region.id === id);
    const avg = k => list.reduce((s, c) => s + factorValues(model, c)[k], 0) / (list.length || 1);
    const name = REGIONS.find(r => r.id === id).name;
    return { name, n: list.length, pop: list.reduce((s, c) => s + population(c), 0), sites: result.byRegion[name] || 0, f: Object.fromEntries(FACTORS.map(f => [f.id, avg(f.id)])) };
  };
  const A = stats(cmp[0]), B = stats(cmp[1]);
  const items = FACTORS.map(f => ({ label: f.label, a: A.f[f.id], b: B.f[f.id], display: [fmt.int(A.f[f.id] * 100), fmt.int(B.f[f.id] * 100)] }));
  return html`<div class="region-compare">
    <div class="rc-pickers">
      ${[0, 1].map(i => html`<div class=${`rc-pick is-${i ? 'b' : 'a'}`}>
        <label for=${'rc-' + i}>${i ? 'Region B' : 'Region A'}</label>
        <select id=${'rc-' + i} class="input" value=${cmp[i]} onChange=${e => { const n = [...cmp]; n[i] = e.currentTarget.value; setCmp(n); }}>
          ${regionOpts.map(r => html`<option value=${r.id} selected=${r.id === cmp[i]}>${r.name}</option>`)}
        </select>
        <button class="text-link small" onClick=${() => onFly(cmp[i])}>Show on map</button>
      </div>`)}
    </div>
    <div class="rc-figs">
      ${[A, B].map((R, i) => html`<div class=${`is-${i ? 'b' : 'a'}`}><strong>${R.sites}</strong><span>sites in this scenario</span><small>${R.n} counties · ${fmt.compact(R.pop)} residents</small></div>`)}
    </div>
    <h3 class="cr-h">Factor profile (index 0–100)</h3>
    <${PairedBars} items=${items} names=${[A.name, B.name]} />
    <p class="tp-small">Region averages from illustrative county data.</p>
  </div>`;
}
