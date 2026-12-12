// Public homepage: cinematic hero, editorial geographic stories, how it works.
import { html, useState, useMemo, useCallback, useEffect, useRef } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { app } from '../state/store.js';
import { go } from '../state/router.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon, PoweredBy } from '../components/ui/Icon.js';
import { HeroMap } from '../components/map/HeroMap.js';
import { MiniMap, rampColor } from '../components/charts/charts.js';
import { TOPICS, METRICS } from '../data/topics.js';
import { normalized } from '../data/model.js';
import { classify } from '../data/research.js';
import { runScenario, PRESETS } from '../data/careScenario.js';
import { api } from '../services/http.js';

export const SUGGESTIONS = [
  'Where does America need more healthcare?',
  'Which communities are being left behind?',
  'Where could public investment make the greatest difference?',
  'How will America’s aging population reshape our communities?',
];

export function askFromAnywhere(q) {
  q = q.trim(); if (!q) return;
  const topic = classify(q).topic;
  app.set({ pendingQuestion: q, panelOpen: true, panelTab: 'ask' });
  go(topic && topic !== 'explore' ? `explore-${topic}` : 'explore');
}

const ROTATING = [
  'Where does America need more healthcare?',
  'Which towns are aging fastest?',
  'Where is rent outrunning wages?',
  'Which counties are farthest from an ER?',
  'Where would $1 billion change the most lives?',
  'Where do kids have the fewest supports?',
];
const reducedMotion = () => typeof matchMedia !== 'undefined' && (matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced');

function useTypewriter(lines, active) {
  const [text, setText] = useState(lines[0]);
  useEffect(() => {
    if (!active || reducedMotion()) { setText(lines[0]); return; }
    let i = 0, j = 0, dir = 1, t;
    const step = () => {
      const line = lines[i];
      j += dir;
      setText(line.slice(0, Math.max(0, j)) || '\u200b');
      if (dir === 1 && j >= line.length) { dir = -1; t = setTimeout(step, 2200); return; }
      if (dir === -1 && j <= 0) { dir = 1; i = (i + 1) % lines.length; t = setTimeout(step, 300); return; }
      t = setTimeout(step, dir === 1 ? 42 : 18);
    };
    t = setTimeout(step, 1600);
    return () => clearTimeout(t);
  }, [active]);
  return text;
}

export function AskField({ size = 'lg', placeholder, animated }) {
  const [q, setQ] = useState('');
  const [focus, setFocus] = useState(false);
  const typed = useTypewriter(ROTATING, animated && !focus && !q);
  const ph = placeholder || (animated && !focus ? typed : 'What would you like to understand about America?');
  return html`<form class=${`ask-field is-${size}`} role="search" onSubmit=${e => { e.preventDefault(); askFromAnywhere(q || (animated ? typed.trim() : '') || SUGGESTIONS[0]); }}>
    <${Icon} name="search" size=${22} />
    <label class="sr-only" for="hero-ask">Ask verybiggis: what would you like to understand about America?</label>
    <input id="hero-ask" type="text" value=${q} placeholder=${ph} autocomplete="off" onFocus=${() => setFocus(true)} onBlur=${() => setFocus(false)} onInput=${e => setQ(e.currentTarget.value)} />
    <button type="submit" class="ask-go" aria-label="Ask verybiggis"><${Icon} name="send" size=${20} /></button>
  </form>`;
}

function CountUp({ to, ms = 1600 }) {
  const [v, setV] = useState(reducedMotion() ? to : 0);
  useEffect(() => {
    if (reducedMotion()) return;
    let raf; const t0 = performance.now();
    const tick = now => { const p = Math.min(1, (now - t0) / ms); setV(Math.round(to * (1 - (1 - p) ** 3))); if (p < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return html`<span>${v.toLocaleString('en-US')}</span>`;
}

const MARQUEE = [
  'Where does America need more healthcare?', 'Which communities are being left behind?', 'Where is child care hardest to find?',
  'Which coastal towns face storms with the least cushion?', 'Where is rent outrunning wages?', 'How will aging reshape rural America?',
  'Where could public investment make the greatest difference?', 'Which counties are farthest from emergency care?', 'Where is job growth reaching small towns?',
  'Which students lack broadband at home?',
];

function Marquee() {
  const row = [...MARQUEE, ...MARQUEE];
  return html`<section class="marquee" aria-label="Questions people explore">
    <div class="marquee-track">
      ${row.map((q, i) => html`<button class="mq-item" tabindex=${i >= MARQUEE.length ? -1 : 0} aria-hidden=${i >= MARQUEE.length ? 'true' : undefined} onClick=${() => askFromAnywhere(q)}><i aria-hidden="true"></i>${q}</button>`)}
    </div>
  </section>`;
}

export function Home() {
  const { geo } = useServices();
  const model = geo.model;
  const [pkg, setPkg] = useState(null);
  useEffect(() => { api('/public/status').then(d => setPkg(d.package), () => {}); }, []);
  const counties = pkg?.sections?.find(x => x.key === 'counties')?.rows || 3144;
  const nReal = Object.values(METRICS).filter(m => m.real).length;
  const nData = pkg?.datasets?.length || 14;
  const tokens = pkg?.est_tokens;
  return html`<div class="home">
    <${TopNav} overlay />
    <main id="main" tabindex="-1">
      <section class="hero" aria-labelledby="hero-title">
        <${HeroMap} geo=${geo.geo} model=${model} />
        <div class="hero-shade" aria-hidden="true"></div>
        <div class="hero-content wrap">
          <div class="rise"><${PoweredBy} variant="glass" /></div>
          <h1 id="hero-title" class="rise">See America <em>Differently.</em></h1>
          <p class="hero-sub rise" style="animation-delay:.12s">Discover the challenges facing our communities, understand the connections that shape our lives, and explore where meaningful change is possible.</p>
          <div class="rise" style="animation-delay:.24s"><${AskField} animated /></div>
          <div class="hero-suggest rise" style="animation-delay:.32s" aria-label="Suggested questions">
            ${SUGGESTIONS.map(s => html`<button type="button" class="chip" onClick=${() => askFromAnywhere(s)}>${s}</button>`)}
          </div>
          <div class="hero-actions rise" style="animation-delay:.4s">
            <a class="btn btn-primary btn-lg" href="#explore"><span>Explore America</span><${Icon} name="arrowR" size=${18} /></a>
            <a class="btn btn-ghost btn-lg" href="#how"><span>See How It Works</span></a>
          </div>
        </div>
        <div class="hero-stats rise" style="animation-delay:.5s" aria-label="What this demonstration holds in view">
          <p><strong><${CountUp} to=${counties} /></strong><span>counties, every one</span></p>
          <p><strong><${CountUp} to=${nReal} ms=${1200} /></strong><span>real indicators</span></p>
          <p><strong><${CountUp} to=${nData} ms=${1200} /></strong><span>public datasets</span></p>
          <p><strong>${tokens ? `${(tokens / 1e6).toFixed(2)}M` : '~3M'}</strong><span>tokens in one SubQ context</span></p>
        </div>
        <p class="hero-note"><span class="scan-dot"></span> Pulses mark the counties with the biggest healthcare access gaps · GeoAmCan data</p>
      </section>
      <${Marquee} />

      <section class="tagline-band" aria-label="About verybiggis">
        <div class="wrap">
          <p class="big-gis" aria-label="very big GIS"><span>very</span><span>big</span><span class="gis">GIS.</span></p>
          <div class="tagline-cols">
            <p class="tagline">See what’s missing. <em>Imagine what’s possible.</em></p>
            <div>
              <p class="tagline-sub">GIS means geographic information system. verybiggis makes it very big: the public record of American life — people, places, services, opportunity — read all at once, so anyone can ask a plain-English question and watch the answer land on the map.</p>
              <${PoweredBy} variant="paper" />
            </div>
          </div>
        </div>
      </section>

      <section class="stories" id="stories" aria-label="Geographic stories">
        ${TOPICS.filter(t => t.kicker).map((t, i) => html`<${Story} topic=${t} geo=${geo.geo} model=${model} flip=${i % 2 === 1} />`)}
      </section>

      <${CareFeature} geo=${geo.geo} model=${model} />
      <${HowTeaser} />
      <section class="audiences">
        <div class="wrap">
          <h2>Open it and start with a real question.</h2>
          <ul class="aud-list">
            ${[['A journalist', 'tracing why a rural hospital closed'], ['A teacher', 'showing students how opportunity varies by place'], ['A nonprofit director', 'deciding where a new program should open'], ['A healthcare researcher', 'mapping distance to care for older adults'], ['A mayor', 'making the case for public investment'], ['A curious citizen', 'understanding their own community']].map(([who, what]) => html`<li><strong>${who}</strong> ${what}</li>`)}
          </ul>
          <a class="btn btn-primary btn-lg" href="#explore"><span>Start exploring</span><${Icon} name="arrowR" size=${18} /></a>
        </div>
      </section>
    </main>
    <${Footer} />
  </div>`;
}

function Story({ topic, geo, model, flip }) {
  const metric = topic.storyMetric;
  const def = METRICS[metric];
  const src = def?.real ? 'GeoAmCan data' : 'illustrative · real data coming';
  const paperRamp = def?.ramp === 'ember' ? 'paperEmber' : 'paperTide';
  const colorFor = useCallback(fips => { const c = model.byFips.get(fips); return c ? rampColor(paperRamp, normalized(model, c, metric, 2024)) : '#e8e0cf'; }, [model, metric]);
  if (!def) return null;
  return html`<article class=${`story ${flip ? 'is-flip' : ''}`} aria-labelledby=${'story-' + topic.id}>
    <div class="wrap story-grid">
      <div class="story-text">
        <p class="story-kicker"><${Icon} name=${topic.icon} size=${18} /> ${topic.kicker}</p>
        <h2 id=${'story-' + topic.id}>${topic.headline}</h2>
        <p class="story-body">${topic.body}</p>
        <div class="story-asks">
          ${topic.questions.map(q => html`<button type="button" class="ask-link" onClick=${() => askFromAnywhere(q)}><span>${q}</span><${Icon} name="arrowR" size=${16} /></button>`)}
        </div>
        <a class="story-explore" href=${'#explore-' + topic.id}>Explore ${topic.name.toLowerCase()} on the map <${Icon} name="arrowUpR" size=${16} /></a>
      </div>
      <figure class="story-map">
        <${MiniMap} geo=${geo} colorFor=${colorFor} paper label=${`${def.label} by county, ${src}`} height=${420} />
        <figcaption>
          <span class="story-legend" style=${`background:linear-gradient(90deg,${[0, 0.25, 0.5, 0.75, 1].map(t => rampColor(paperRamp, t)).join(',')})`}></span>
          <span>${def.label} by county · lower to higher · ${src}</span>
        </figcaption>
      </figure>
    </div>
  </article>`;
}

function CareFeature({ geo, model }) {
  const scenario = useMemo(() => runScenario(model, { budget: 1e9, categories: ['primary', 'nursing', 'behavioral', 'rural'], mult: PRESETS[0].mult }), [model]);
  const set = useMemo(() => new Set(scenario.sites.map(s => s.fips)), [scenario]);
  const colorFor = useCallback(fips => {
    if (set.has(fips)) return '#f2b045';
    const c = model.byFips.get(fips); if (!c) return '#0c1829';
    return rampColor('tide', normalized(model, c, 'shortage', 2024) * 0.55, 0.9);
  }, [set]);
  return html`<section class="care-feature" aria-labelledby="care-title">
    <div class="wrap care-grid">
      <div>
        <p class="eyebrow-line">Flagship demonstration</p>
        <h2 id="care-title">If America had $1 billion to improve healthcare access, where could it make the greatest difference?</h2>
        <p class="lead">Weigh aging, poverty, distance, rural need and the facilities that already exist. Choose primary care, skilled nursing, behavioral health or rural hubs, and watch the map redraw where a hypothetical investment would go.</p>
        <a class="btn btn-warm btn-lg" href="#care"><span>Open Where America Needs Care</span><${Icon} name="arrowR" size=${18} /></a>
        <p class="care-note">A hypothetical scenario on GeoAmCan county data, with every assumption shown.</p>
      </div>
      <figure class="care-preview">
        <${MiniMap} geo=${geo} colorFor=${colorFor} label="Counties selected in a hypothetical $1 billion scenario" height=${380} />
        <figcaption><i class="dot-warm"></i> ${scenario.sites.length} hypothetical sites across ${scenario.counties} counties, balanced priorities</figcaption>
      </figure>
    </div>
  </section>`;
}

function HowTeaser() {
  const steps = [
    { icon: 'database', title: 'Comprehensive public data', text: 'GeoAmCan organizes billions of geographic records — people, places, facilities, roads, investment — onto one consistent map of America.' },
    { icon: 'layers', title: 'The whole picture, at once', text: 'Instead of retrieving a few snippets, SubQ Savant’s long-context reasoning holds every county and every relevant dataset in view together.' },
    { icon: 'target', title: 'Findings you can see and check', text: 'Answers arrive as map layers, comparisons and evidence, with the datasets, vintages and limitations shown alongside.' },
  ];
  return html`<section class="how-teaser" aria-labelledby="how-title">
    <div class="wrap">
      <h2 id="how-title">How verybiggis thinks about a question</h2>
      <ol class="how-steps">
        ${steps.map(s => html`<li><span class="how-icon"><${Icon} name=${s.icon} size=${24} /></span><h3>${s.title}</h3><p>${s.text}</p></li>`)}
      </ol>
      <a class="text-link" href="#how">See how long-context analysis changes the answer <${Icon} name="arrowR" size=${16} /></a>
    </div>
  </section>`;
}
