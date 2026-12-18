// Public homepage: a real screenshot of the live map, the study library, a worked SubQ Savant analysis,
// and what a 4-million-token context window makes possible.
import { html, useState, useMemo, useEffect, useRef } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { app, openModal } from '../state/store.js';
import { go } from '../state/router.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon, PoweredBy } from '../components/ui/Icon.js';
import { MiniMap, rampColor } from '../components/charts/charts.js';
import { SECTION_COLORS } from '../components/research/SubQShowcase.js';
import { classify } from '../data/research.js';
import { topicById } from '../data/topics.js';
import { api } from '../services/http.js';
import { loadAllResults, tok, mins, shotUrl, playLink } from '../services/results.js';
import { fmt } from '../lib/util.js';
import { STATES } from '../data/geography.js';
import { STATE_STUDIES } from '../data/stateStudies.js';
import { DiscoveryCard, useDiscoveries } from './Discoveries.js';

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

// The worked example and the three "needs the whole picture" studies (job ids).
const FEATURED = 286;
const DEEP = [
  { id: 284, kicker: 'Inside the averages', text: 'Finds census tracts that are highly vulnerable and far from care inside counties that look fine on paper: 84,120 tracts checked against 23,000 facilities.' },
  { id: 285, kicker: 'What if', text: 'Removes every small hospital in a shortage county, then counts who loses their only emergency department: a counterfactual over every hospital in America.' },
  { id: 286, kicker: 'Positive deviants', text: 'Compares all 3,144 counties with their look-alikes to find the places beating the odds, then asks what they share across four topics.' },
];
// The 39 GeoAmCan datasets behind the state studies (catalog ids).
const STATE_DATASETS = ['HRSA AHRF', 'HRSA HPSA', 'HRSA MUA/P', 'CMS care facilities', 'SAMHSA treatment facilities', 'HRSA health centers',
  'CDC PLACES', 'ACS insurance', 'HUD Small Area FMR', 'HUD LIHTC', 'FHFA house prices', 'Building permits', 'ACS detailed tables',
  'BEA regional accounts', 'BLS LAUS', 'SBA loans (FOIA)', 'IRS migration', 'Census business formation', 'County Business Patterns',
  'USFS wildfire risk', 'FEMA disasters', 'NOAA storm events', 'EPA Superfund', 'EPA brownfields', 'NCES schools', 'Census SAIPE',
  'BLS OEWS wages', 'LEHD LODES jobs', 'AFDC EV stations', 'BTS NTAD', 'EIA utilities', 'FHWA traffic counts', 'USDA SRAM',
  'USDA Census of Agriculture', 'CDC SVI', 'NMTC eligibility', 'Opportunity Zones', 'Treasury CDFIs', 'Grants.gov opportunities'];
const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const play = id => { app.set({ pendingPlay: id, story: null }); go('explore'); };

function useInView(ref, margin = '0px') {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: margin });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [ref.current]);
  return seen;
}

function CountUp({ to, ms = 1600, format = v => v.toLocaleString('en-US') }) {
  const ref = useRef();
  const seen = useInView(ref);
  const [v, setV] = useState(reducedMotion() ? to : 0);
  useEffect(() => {
    if (!seen || reducedMotion()) { if (reducedMotion()) setV(to); return; }
    let raf; const t0 = performance.now();
    const tick = now => { const p = Math.min(1, (now - t0) / ms); setV(to * (1 - (1 - p) ** 3)); if (p < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, seen]);
  return html`<span ref=${ref}>${format(v)}</span>`;
}

export function AskField({ size = 'lg', placeholder }) {
  const [q, setQ] = useState('');
  return html`<form class=${`ask-field is-${size}`} role="search" onSubmit=${e => { e.preventDefault(); askFromAnywhere(q || SUGGESTIONS[0]); }}>
    <${Icon} name="search" size=${20} />
    <label class="sr-only" for="hero-ask">Ask verybiggis a question about America</label>
    <input id="hero-ask" type="text" value=${q} placeholder=${placeholder || 'Or ask your own question about America…'} autocomplete="off" onInput=${e => setQ(e.currentTarget.value)} />
    <button type="submit" class="ask-go" aria-label="Ask verybiggis"><${Icon} name="send" size=${18} /></button>
  </form>`;
}

// ---------------------------------------------------------------- live SubQ pill
function LivePill({ status }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(t); }, []);
  if (!status) return html`<span class="h-live is-idle"><i></i>Connecting to SubQ Savant…</span>`;
  const now = status.now?.[0];
  if (now) {
    const el = Math.round((now.elapsed || 0) + (Date.now() - (status.receivedAt || Date.now())) / 1000);
    return html`<a class="h-live is-on" href="#explore" title="Watch it live"><i></i><b>SubQ Savant is reading ${tok(now.est_tokens || status.package?.est_tokens)} tokens right now${now.scope ? ` · ${now.scope}` : ''}</b>
      <span>${now.question}</span><em>${Math.floor(el / 60)}:${String(el % 60).padStart(2, '0')}</em></a>`;
  }
  const last = status.latest?.[0];
  const ago = last?.finished ? Math.max(1, Math.round((Date.now() - new Date(last.finished)) / 60000)) : null;
  return html`<a class="h-live is-idle" href=${last ? playLink(last.id) : '#explore'}><i></i><b>SubQ Savant is ready</b>
    ${last && html`<span>Latest: ${last.title || last.question}${ago ? ` · ${ago < 60 ? `${ago} min` : ago < 1440 ? `${Math.round(ago / 60)} h` : `${Math.round(ago / 1440)} d`} ago` : ''}</span>`}</a>`;
}

// ---------------------------------------------------------------- study card
function StudyCard({ item, geo, size }) {
  const [broken, setBroken] = useState(false);
  const [flagged, setFlagged] = useState(null);
  useEffect(() => { if (broken && !flagged) api(`/public/results/${item.id}`).then(r => setFlagged(r.flagged || []), () => setFlagged([])); }, [broken]);
  const set = useMemo(() => new Set(flagged || []), [flagged]);
  const colorFor = f => (set.has(f) ? '#f2b045' : rampColor('tide', 0.12, 0.9));
  return html`<a class=${`h-study ${size === 'lg' ? 'is-lg' : ''}`} href=${playLink(item.id)} onClick=${e => { e.preventDefault(); play(item.id); }}
      aria-label=${`Play “${item.title || item.question}” on the live map`}>
    <div class="h-study-img">
      ${!broken ? html`<img src=${shotUrl(item.id)} alt="" loading="lazy" decoding="async" onError=${() => setBroken(true)} />`
        : flagged ? html`<${MiniMap} geo=${geo} colorFor=${colorFor} height=${200} label=${`Map of ${item.title}`} />` : html`<div class="h-study-wait"></div>`}
      <span class="h-study-play"><${Icon} name="play" size=${18} /> Play on the map</span>
    </div>
    <div class="h-study-body">
      <div class="h-tags">${(item.topics || []).slice(0, 4).map(t => html`<span class=${`h-tag t-${t}`}>${topicById(t)?.name || t}</span>`)}</div>
      <h3>${item.title || item.question}</h3>
      <p class="h-study-q">${item.question}</p>
      ${item.prompt_tokens > 0 && html`<div class="h-study-size" title=${`${fmt.int(item.prompt_tokens)} tokens of SubQ Savant's 4M window`}>
        <i style=${`width:${Math.max(1.5, Math.min(100, item.prompt_tokens / 4e4))}%`}></i></div>`}
      <p class="h-study-meta">${item.scope && html`<span class="h-study-scope">${item.scope}</span>`}<span class="h-study-tok">${tok(item.prompt_tokens)} tokens read</span><span>${mins(item.latency_s)}</span><span>${item.standouts} stand-out facts</span></p>
    </div>
  </a>`;
}

// State studies: one card per completed state study, with its real run screenshot. Opens State View on it.
export function StateCard({ x }) {
  const name = STATES[x.state]?.[0] || x.usps;
  const cat = STATE_STUDIES.find(m => m.id === x.category);
  const href = `#explore-state-${x.usps.toLowerCase()}-${x.category}`;
  return html`<a class="h-study is-state" href=${href} aria-label=${`Play ${name} · ${cat?.name || x.category} on the live map`}>
    <div class="h-study-img">
      ${x.thumb ? html`<img src=${x.thumb} alt="" loading="lazy" decoding="async" />` : html`<div class="h-study-wait"><span>${x.usps}</span></div>`}
      <span class="h-study-play"><${Icon} name="play" size=${18} /> Play on the map</span>
    </div>
    <div class="h-study-body">
      <div class="h-tags"><span class="h-tag is-state">${name}</span><span class=${`h-tag t-${cat?.topic || 'explore'}`}>${cat?.short || x.category}</span>
        <span class=${`h-tag ${x.complete_package ? 'is-ok' : 'is-warn'}`}>${x.complete_package ? 'Complete package' : 'Narrowed (disclosed)'}</span></div>
      <h3>${x.title || `${name}: ${cat?.name}`}</h3>
      ${x.summary && html`<p class="h-study-q">${x.summary}</p>`}
      ${x.prompt_tokens > 0 && html`<div class="h-study-size" title=${`${fmt.int(x.prompt_tokens)} tokens of SubQ Savant's 4M window`}>
        <i style=${`width:${Math.max(1.5, Math.min(100, x.prompt_tokens / 4e4))}%`}></i></div>`}
      <p class="h-study-meta"><span class="h-study-tok">${tok(x.prompt_tokens)} tokens read</span>${x.duration_s ? html`<span>${mins(x.duration_s)}</span>` : ''}<span>${fmt.int(x.records || 0)} records · ${x.datasets || 0} datasets</span><span>${x.standouts} stand-out facts</span></p>
    </div>
  </a>`;
}

function StateStudies({ lib }) {
  const [cat, setCat] = useState('all');
  const [st, setSt] = useState('all');
  const [more, setMore] = useState(false);
  const order = Object.fromEntries(STATE_STUDIES.map((m, i) => [m.id, i]));
  const all = useMemo(() => (lib?.studies || []).slice().sort((a, b) =>
    (STATES[a.state]?.[0] || '').localeCompare(STATES[b.state]?.[0] || '') || (order[a.category] ?? 9) - (order[b.category] ?? 9)), [lib]);   // A–Z by state, then topic
  const states = useMemo(() => [...new Set(all.map(x => x.state))].sort((a, b) => (STATES[a]?.[0] || '').localeCompare(STATES[b]?.[0] || '')), [lib]);
  const shown = all.filter(x => (cat === 'all' || x.category === cat) && (st === 'all' || x.state === st));
  const limit = more ? shown.length : 12;
  return html`<div>
    <div class="h-filter" role="group" aria-label="Filter state studies by topic">
      ${['all', ...STATE_STUDIES.map(m => m.id)].map(c => html`<button class=${`h-chip ${cat === c ? 'is-on' : ''}`} aria-pressed=${cat === c} onClick=${() => { setCat(c); setMore(false); }}>${c === 'all' ? 'All topics' : STATE_STUDIES.find(m => m.id === c).short}</button>`)}
    </div>
    <div class="h-filter h-filter-states" role="group" aria-label="Filter state studies by state">
      <button class=${`h-chip is-sm ${st === 'all' ? 'is-on' : ''}`} aria-pressed=${st === 'all'} onClick=${() => { setSt('all'); setMore(false); }}>All ${states.length} states</button>
      ${states.map(f => html`<button class=${`h-chip is-sm ${st === f ? 'is-on' : ''}`} aria-pressed=${st === f} title=${STATES[f]?.[0]} onClick=${() => { setSt(f); setMore(false); }}>${STATES[f]?.[1]}</button>`)}
    </div>
    ${!lib ? html`<div class="h-grid">${[0, 1, 2].map(() => html`<div class="h-study is-skel"><div class="h-study-img"></div><div class="h-study-body"><h3> </h3></div></div>`)}</div>`
      : html`<div class="h-grid">${shown.slice(0, limit).map(x => html`<${StateCard} key=${x.state + x.category} x=${x} />`)}</div>`}
    <div class="h-row-actions">
      ${shown.length > limit && html`<button class="btn btn-ghost" onClick=${() => setMore(true)}>Show all ${shown.length} state studies</button>`}
      <a class="text-link" href="/subq-runner">How the state run tested SubQ’s context window and rate limits <${Icon} name="arrowR" size=${16} /></a>
    </div>
  </div>`;
}

function Studies({ items, geo, lib }) {
  const [scope, setScope] = useState('national');
  const [topic, setTopic] = useState('all');
  const [more, setMore] = useState(false);
  const strong = (items || []).filter(x => (x.standouts || 0) >= 3);
  const topics = useMemo(() => ['all', ...['healthcare', 'economy', 'housing', 'energy', 'environment', 'education', 'resilience', 'investment'].filter(t => strong.some(x => (x.topics || []).includes(t)))], [items]);
  const shown = strong.filter(x => topic === 'all' || (x.topics || []).includes(topic));
  const limit = more ? shown.length : 12;
  return html`<section class="h-section h-studies" id="studies" aria-labelledby="studies-title">
    <div class="wrap">
      <header class="h-head">
        <p class="h-eyebrow">The study library</p>
        <h2 id="studies-title">${strong.length || '…'} national studies and ${lib ? lib.studies.length : '…'} state studies. Each one read its whole evidence at once.</h2>
        <p class="h-lead">National studies hold every county in America in one request. State studies hold one state’s complete GeoAmCan evidence for one topic, down to tracts, facilities and ZIP codes. Pick one and the live map opens on it: SubQ’s findings play one by one and the map flies to each place.</p>
        <div class="view-switch h-lib-switch" role="group" aria-label="Study library">
          <button type="button" class=${scope === 'national' ? 'is-on' : ''} aria-pressed=${String(scope === 'national')} onClick=${() => setScope('national')}>National <small>${strong.length || ''}</small></button>
          <button type="button" class=${scope === 'state' ? 'is-on' : ''} aria-pressed=${String(scope === 'state')} onClick=${() => setScope('state')}>State <small>${lib ? lib.studies.length : ''}</small></button>
        </div>
      </header>
      ${scope === 'state' ? html`<${StateStudies} lib=${lib} />` : html`<div>
      <div class="h-filter" role="group" aria-label="Filter studies by topic">
        ${topics.map(t => html`<button class=${`h-chip ${topic === t ? 'is-on' : ''}`} aria-pressed=${topic === t} onClick=${() => { setTopic(t); setMore(false); }}>${t === 'all' ? 'All topics' : topicById(t)?.name || t}</button>`)}
      </div>
      ${!items ? html`<div class="h-grid">${[0, 1, 2, 3, 4, 5].map(() => html`<div class="h-study is-skel"><div class="h-study-img"></div><div class="h-study-body"><h3> </h3></div></div>`)}</div>`
        : html`<div class="h-grid">${shown.slice(0, limit).map((x, i) => html`<${StudyCard} key=${x.id} item=${x} geo=${geo} size=${i === 0 && topic === 'all' ? 'lg' : ''} />`)}</div>`}
      <div class="h-row-actions">
        ${shown.length > limit && html`<button class="btn btn-ghost" onClick=${() => setMore(true)}>Show all ${shown.length} studies</button>`}
        <a class="text-link" href="#library">Every analysis, including visitors’ questions <${Icon} name="arrowR" size=${16} /></a>
      </div></div>`}
    </div>
  </section>`;
}

// ---------------------------------------------------------------- worked example
function Example({ id }) {
  const [r, setR] = useState(null);
  const ref = useRef();
  const seen = useInView(ref, '300px');
  useEffect(() => { if (seen && !r) api(`/public/results/${id}`).then(setR, () => {}); }, [seen]);
  const c = r?.context || {};
  const sections = (c.sections || []).filter(s => s.est_tokens);
  const sum = sections.reduce((a, s) => a + s.est_tokens, 0) || 1;
  return html`<section class="h-section h-example" ref=${ref} aria-labelledby="ex-title">
    <div class="wrap">
      <header class="h-head">
        <p class="h-eyebrow">Inside one SubQ Savant analysis</p>
        <h2 id="ex-title">One question. ${c.prompt_tokens ? tok(c.prompt_tokens) : '…'} tokens. One pass.</h2>
        <p class="h-lead">This is a real run, unedited. The question went to SubQ Savant with the entire national package: no search step, no chunks picked in advance.</p>
      </header>
      ${!r ? html`<div class="h-ex-card is-skel"></div>` : html`<div class="h-ex-card">
        <div class="h-ex-q"><span class="h-ex-label">The question</span><p>“${r.question}”</p></div>
        <div class="h-ex-pkg">
          <span class="h-ex-label">What SubQ read <em>${fmt.int(c.rows)} rows · ${(c.chars / 1e6).toFixed(1)}M characters</em></span>
          <div class="h-pkg-bar" role="img" aria-label=${`Context package: ${tok(sum)} tokens across ${sections.length} tables`}>
            ${sections.map(s => html`<i style=${`flex:${s.est_tokens};background:${SECTION_COLORS[s.key] || '#888'}`} title=${`${s.label}: ${fmt.int(s.rows)} rows, ${tok(s.est_tokens)} tokens`}></i>`)}
          </div>
          <ul class="h-pkg-legend">${sections.map(s => html`<li><span style=${`background:${SECTION_COLORS[s.key] || '#888'}`}></span>${s.label} <b>${fmt.int(s.rows)}</b></li>`)}</ul>
        </div>
        <dl class="h-ex-stats">
          <div><dt>Tokens read</dt><dd><${CountUp} to=${c.prompt_tokens || 0} format=${v => tok(v)} /></dd></div>
          <div><dt>Reasoning tokens</dt><dd><${CountUp} to=${c.reasoning_tokens || 0} format=${v => tok(v)} /></dd></div>
          <div><dt>Answer tokens</dt><dd><${CountUp} to=${c.completion_tokens || 0} format=${v => tok(v)} /></dd></div>
          <div><dt>Start to finish</dt><dd>${mins(Math.round(c.latency_s || 0))}</dd></div>
        </dl>
        <div class="h-ex-answer">
          <span class="h-ex-label">SubQ’s answer · ${c.model || 'subq-savant'}</span>
          <h3>${r.title}</h3>
          <p>${r.summary}</p>
        </div>
        <ol class="h-ex-facts">${(r.standouts || []).slice(0, 5).map((s, i) => html`<li><span>${i + 1}</span><div><b>${s.title}</b><p>${s.fact}</p></div></li>`)}</ol>
        <div class="h-ex-actions">
          <button class="btn btn-primary btn-lg" onClick=${() => play(id)}><${Icon} name="play" size=${18} /><span>Replay it on the map</span></button>
          <button class="btn btn-ghost btn-lg" onClick=${() => { go('explore'); setTimeout(() => openModal('subq', { tab: 'past', id }), 400); }}><span>Full SubQ report</span></button>
        </div>
      </div>`}
    </div>
  </section>`;
}

// ---------------------------------------------------------------- the context window
function sizeSamples(items) {
  // One study per distinct package size, smallest to largest, at most 7 rows.
  const done = (items || []).filter(x => x.prompt_tokens > 0).sort((a, b) => a.prompt_tokens - b.prompt_tokens);
  const seen = new Map();
  for (const x of done) { const k = Math.round(x.prompt_tokens / 25000); if (!seen.has(k)) seen.set(k, x); }
  const uniq = [...seen.values()];
  if (uniq.length <= 7) return uniq;
  return Array.from({ length: 7 }, (_, i) => uniq[Math.round(i * (uniq.length - 1) / 6)]);
}

function Window({ pkg, items }) {
  const ref = useRef();
  const seen = useInView(ref, '-80px');
  const win = pkg?.window || 4e6;
  const total = pkg?.est_tokens || 0;
  const samples = useMemo(() => sizeSamples(items), [items]);
  const sections = (pkg?.sections || []).filter(s => s.est_tokens);
  const small = 128000;
  const counties = sections.find(s => s.key === 'counties')?.est_tokens || 0;
  return html`<section class=${`h-section h-window ${seen ? 'is-in' : ''}`} ref=${ref} aria-labelledby="win-title">
    <div class="wrap">
      <header class="h-head">
        <p class="h-eyebrow">The 4-million-token window</p>
        <h2 id="win-title">The whole country fits in one prompt.</h2>
        <p class="h-lead">The full national package holds every county, every census tract, every hospital, health center, nursing home, power plant and Superfund site: about ${pkg?.chars ? (pkg.chars / 1e6).toFixed(1) : '…'} million characters. A state study goes deeper instead of wider: one state’s complete evidence for one topic, from up to a dozen GeoAmCan datasets, as large as 4.06M tokens in a single request. Either way, SubQ Savant reads all of it in one pass.</p>
      </header>
      <div class="h-win">
        <div class="h-win-row">
          <span class="h-win-name">SubQ Savant · ${tok(win)} tokens</span>
          <div class="h-win-track">
            ${sections.map((s, i) => html`<i style=${`width:${(s.est_tokens / win) * 100}%;background:${SECTION_COLORS[s.key] || '#888'};transition-delay:${i * 0.12}s`} title=${`${s.label}: ${tok(s.est_tokens)}`}></i>`)}
          </div>
          <span class="h-win-val">${total ? `${Math.round((total / win) * 100)}% full · ${tok(total)}` : '…'}</span>
        </div>
        <div class="h-win-row is-small">
          <span class="h-win-name">A typical 128K window</span>
          <div class="h-win-track"><i style=${`width:${(small / win) * 100}%;background:#6b7a90`}></i></div>
          <span class="h-win-val">${total ? `${((small / total) * 100).toFixed(1)}% of the package` : '…'}</span>
        </div>
        <ul class="h-pkg-legend is-wide">${sections.map(s => html`<li><span style=${`background:${SECTION_COLORS[s.key] || '#888'}`}></span>${s.label} <b>${tok(s.est_tokens)}</b></li>`)}</ul>
      </div>
      ${samples.length > 1 && html`<div class="h-sizes">
        <h3>Packages SubQ Savant has read <span>measured input tokens, out of the 4M window</span></h3>
        ${samples.map((x, i) => html`<a class="h-size-row" href=${playLink(x.id)} onClick=${e => { e.preventDefault(); play(x.id); }}>
          <span class="h-size-name"><b>${x.title || x.question}</b>${x.scope && html`<em>${x.scope}</em>`}</span>
          <span class="h-size-track"><i style=${`width:${Math.max(0.6, (x.prompt_tokens / win) * 100)}%;transition-delay:${i * 0.1}s`}></i></span>
          <span class="h-size-val">${tok(x.prompt_tokens)}</span>
        </a>`)}
      </div>`}
      <div class="h-facts3">
        <p><strong><${CountUp} to=${pkg?.rows || 0} /></strong><span>rows of real public data in the full national package</span></p>
        <p><strong>${total ? Math.round(total / small) : '…'}×</strong><span>more than a 128K window holds. The county table alone (${counties ? tok(counties) : '…'} tokens) would not fit.</span></p>
        <p><strong>~${pkg?.chars ? fmt.int(Math.round(pkg.chars / 3000 / 100) * 100) : '…'}</strong><span>printed pages of tables in the full package, read in one pass</span></p>
      </div>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- whole picture vs snippets
function WholePicture({ byId }) {
  const blocks = Array.from({ length: 48 });
  const picked = new Set([5, 17, 30, 41]);
  return html`<section class="h-section h-whole" aria-labelledby="whole-title">
    <div class="wrap">
      <header class="h-head">
        <p class="h-eyebrow">Whole picture, not snippets</p>
        <h2 id="whole-title">Retrieval guesses what matters first. SubQ doesn’t have to.</h2>
        <p class="h-lead">A retrieval system fetches a handful of chunks it thinks are relevant, so it can only find the patterns it already knew to look for. SubQ holds everything at once, which is what these studies need: a county’s clinic count, its broadband gap and its storm history sit in the same context, so the connections between them can be found rather than guessed.</p>
      </header>
      <div class="h-whole-grid">
        <figure class="h-blocks">
          <figcaption>Retrieval: ${picked.size} chunks</figcaption>
          <div class="h-blk-grid">${blocks.map((_, i) => html`<i class=${picked.has(i) ? 'is-pick' : ''}></i>`)}</div>
        </figure>
        <figure class="h-blocks is-all">
          <figcaption>SubQ Savant: all of it</figcaption>
          <div class="h-blk-grid">${blocks.map((_, i) => html`<i style=${`animation-delay:${(i % 12) * 0.05 + Math.floor(i / 12) * 0.1}s`}></i>`)}</div>
        </figure>
      </div>
      <div class="h-deep">
        ${DEEP.map(d => { const it = byId.get(d.id); return html`<a class="h-deep-card" href=${playLink(d.id)} onClick=${e => { e.preventDefault(); play(d.id); }}>
          <span class="h-eyebrow">${d.kicker}</span>
          <h3>${it?.title || 'Loading…'}</h3>
          <p>${d.text}</p>
          <span class="text-link">Play this study <${Icon} name="arrowR" size=${15} /></span>
        </a>`; })}
      </div>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- stand-out facts ribbon
function FactsRibbon() {
  const [facts, setFacts] = useState([]);
  useEffect(() => { api('/public/facts').then(d => setFacts((d.standouts || []).filter(f => f.analysis?.id).slice(0, 24)), () => {}); }, []);
  if (!facts.length) return null;
  const row = [...facts, ...facts];
  return html`<section class="h-ribbon" aria-label="Stand-out facts found by SubQ">
    <p class="h-ribbon-label"><${Icon} name="star" size=${14} /> Stand-out facts SubQ found</p>
    <div class="h-ribbon-track" style=${`animation-duration:${facts.length * 6}s`}>
      ${row.map((f, i) => html`<a class="h-fact" href=${playLink(f.analysis.id)} tabindex=${i >= facts.length ? -1 : 0} aria-hidden=${i >= facts.length ? 'true' : undefined}
          onClick=${e => { e.preventDefault(); play(f.analysis.id); }}><b>${f.title}</b><span>${f.fact}</span></a>`)}
    </div>
  </section>`;
}

// ---------------------------------------------------------------- page
export function Home() {
  const { geo } = useServices();
  const [status, setStatus] = useState(null);
  const [items, setItems] = useState(null);
  const [lib, setLib] = useState(null);   // completed state studies
  useEffect(() => {
    let alive = true;
    const poll = () => api('/public/status').then(d => { if (alive) setStatus({ ...d, receivedAt: Date.now() }); }, () => {});
    poll(); const t = setInterval(poll, 10000);
    loadAllResults({ fresh: true }).then(x => alive && setItems(x), () => alive && setItems([]));
    api('/states/studies').then(x => alive && setLib(x), () => alive && setLib({ studies: [], states: 0, tokens: 0 }));
    return () => { alive = false; clearInterval(t); };
  }, []);
  const pkg = status?.package;
  const byId = useMemo(() => new Map((items || []).map(x => [x.id, x])), [items]);
  const totalTokens = (items || []).reduce((a, x) => a + (x.prompt_tokens || 0), 0);
  const sizes = (items || []).map(x => x.prompt_tokens).filter(v => v > 0);
  const minTok = sizes.length ? Math.min(...sizes) : 0;
  const stateMax = Math.max(0, ...(lib?.studies || []).map(x => x.prompt_tokens || 0));
  const maxTok = Math.max(sizes.length ? Math.max(...sizes) : (pkg?.est_tokens || 0), stateMax);
  const nNational = items ? items.filter(x => (x.standouts || 0) >= 3).length : 0;
  const nState = lib ? lib.studies.length : 0;
  const counties = pkg?.sections?.find(x => x.key === 'counties')?.rows || 3144;
  const [heroOk, setHeroOk] = useState(true);
  return html`<div class="home h-home">
    <${TopNav} overlay />
    <main id="main" tabindex="-1">
      <section class="h-hero" aria-labelledby="hero-title">
        <div class="h-hero-img" aria-hidden="true">
          ${heroOk && html`<img src="/static/shots/hero.webp" alt="" fetchpriority="high" onError=${() => setHeroOk(false)} />`}
        </div>
        <div class="h-hero-shade" aria-hidden="true"></div>
        <div class="h-hero-content wrap">
          <div class="rise"><${PoweredBy} variant="glass" /></div>
          <h1 id="hero-title" class="rise">See America <em>Differently.</em></h1>
          <p class="h-hero-sub rise" style="animation-delay:.1s">A live map where SubQ Savant reads the public record of American communities, nationally and state by state, up to ${maxTok ? tok(maxTok) : '…'} tokens of GeoAmCan data in a single pass, and shows you what it finds.</p>
          <div class="h-hero-cta rise" style="animation-delay:.2s">
            <a class="h-go" href="#explore"><span class="h-go-dot" aria-hidden="true"></span><span>Go to the live map</span><${Icon} name="arrowR" size=${22} /></a>
            <a class="btn btn-ghost btn-lg" href="#studies" onClick=${e => { e.preventDefault(); document.getElementById('studies')?.scrollIntoView({ behavior: 'smooth' }); }}><span>Browse ${items && lib ? nNational + nState : ''} studies</span></a>
          </div>
          <div class="rise" style="animation-delay:.3s"><${LivePill} status=${status} /></div>
          <div class="rise" style="animation-delay:.38s"><a class="h-story-link" href="/subq-runner">
            <span class="h-story-new">New</span><b>States, all at once:</b> how we pushed SubQ Savant's context window and rate limits together
            <${Icon} name="arrowR" size=${16} /></a></div>
          <div class="h-hero-ask rise" style="animation-delay:.38s"><${AskField} size="md" /></div>
        </div>
        <dl class="h-hero-stats rise" style="animation-delay:.45s" aria-label="What every question carries">
          <div><dt>counties</dt><dd><${CountUp} to=${counties} /></dd></div>
          <div><dt>census tracts</dt><dd><${CountUp} to=${pkg?.sections?.find(x => x.key === 'tracts')?.rows || 0} /></dd></div>
          <div><dt>rows in the full package</dt><dd><${CountUp} to=${pkg?.rows || 0} /></dd></div>
          <div><dt>public datasets</dt><dd><${CountUp} to=${pkg?.datasets?.length || 22} ms=${900} /></dd></div>
          <div><dt>state studies</dt><dd><${CountUp} to=${nState} ms=${900} /><small> in ${lib?.states || 0} states</small></dd></div>
          <div><dt>largest single request</dt><dd>${maxTok ? tok(maxTok) : '…'}</dd></div>
        </dl>
      </section>

      <${FactsRibbon} />
      <${BestDiscoveries} geo=${geo.geo} />
      <${Studies} items=${items} geo=${geo.geo} lib=${lib} />
      <${Example} id=${FEATURED} />
      <${Window} pkg=${pkg} items=${items} />
      <${WholePicture} byId=${byId} />

      <section class="h-section h-sources" aria-labelledby="src-title">
        <div class="wrap">
          <header class="h-head">
            <p class="h-eyebrow">The data</p>
            <h2 id="src-title">${pkg?.datasets?.length || 22} national datasets, plus ${STATE_DATASETS.length} state-level GeoAmCan datasets.</h2>
            <p class="h-lead">National studies join every county in America. State studies add GeoAmCan’s bulk exports for one state at native resolution: tracts, facilities, schools, ZIP codes, storm events and funding programs, each with its release, units and missing-value markers kept.</p>
          </header>
          <ul class="h-src">${(pkg?.datasets || []).map(d => html`<li>${typeof d === 'string' ? d : d.name}</li>`)}</ul>
          <p class="h-eyebrow h-src-sub">State evidence</p>
          <ul class="h-src">${STATE_DATASETS.map(d => html`<li>${d}</li>`)}</ul>
          <div class="h-src-foot"><${PoweredBy} variant="glass" /><span>Every number in a SubQ answer traces back to one of these sources, with its vintage shown in the report.</span></div>
        </div>
      </section>

      <section class="h-final">
        <div class="wrap">
          <p class="h-eyebrow">So far</p>
          <p class="h-final-num"><strong>${items && lib ? items.length + nState : '…'}</strong> analyses, national and state · <strong>${tok(totalTokens + (lib?.tokens || 0))}</strong> tokens read by SubQ Savant</p>
          <a class="h-go" href="#explore"><span class="h-go-dot" aria-hidden="true"></span><span>Go to the live map</span><${Icon} name="arrowR" size=${22} /></a>
        </div>
      </section>
    </main>
    <${Footer} />
  </div>`;
}

// Best discoveries: the first three hand-checked findings, linking to the full page.
function BestDiscoveries({ geo }) {
  const [d, runs] = useDiscoveries();
  const list = d?.discoveries || [];
  if (!list.length) return null;
  return html`<section class="h-section h-disc" aria-labelledby="disc-title">
    <div class="h-head">
      <p class="h-eyebrow">Best discoveries · checked by hand</p>
      <h2 id="disc-title">What SubQ found, and the records that prove it.</h2>
      <p class="lead">Each one came from a single request holding a state's complete evidence for one topic. We checked every number against the original GeoAmCan record before publishing.</p>
    </div>
    <div class="disc-band">${list.slice(0, 3).map(x => html`<${DiscoveryCard} key=${x.id} x=${x} run=${runs[`${x.scope}-${x.study}`]} geo=${geo} compact />`)}</div>
    <div class="h-row-actions"><a class="text-link" href="#discoveries">See all ${list.length} checked discoveries, and the claims we rejected <${Icon} name="arrowR" size=${16} /></a></div>
  </section>`;
}
