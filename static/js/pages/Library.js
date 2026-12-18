// Study library: National | State. National lists every public SubQ analysis; State shows every state's
// progress on a tile map, the chosen state's eight study slots (completed, running, queued, unavailable)
// and an A–Z grid of every completed state study. All figures are measured (SubQ usage + our clock).
import { html, useEffect, useMemo, useRef, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { app, useApp } from '../state/store.js';
import { go } from '../state/router.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon } from '../components/ui/Icon.js';
import { Segmented } from '../components/ui/controls.js';
import { Picker } from '../components/ui/Picker.js';
import { MiniMap, rampColor } from '../components/charts/charts.js';
import { fetchPublicResult } from '../state/actions.js';
import { topicById } from '../data/topics.js';
import { STATES } from '../data/geography.js';
import { STATE_STUDIES } from '../data/stateStudies.js';
import { api } from '../services/http.js';
import { fmt } from '../lib/util.js';
import { loadAllResults, tok, mins } from '../services/results.js';
import { StateCard } from './Home.js';

const BY_ABBR = Object.fromEntries(Object.entries(STATES).map(([f, [, ab]]) => [ab, f]));
// Tile-grid cartogram: [usps, column, row] on an 11 × 8 grid.
const TILES = [
  ['AK', 0, 0], ['ME', 10, 0],
  ['WI', 5, 1], ['VT', 9, 1], ['NH', 10, 1],
  ['WA', 0, 2], ['ID', 1, 2], ['MT', 2, 2], ['ND', 3, 2], ['MN', 4, 2], ['IL', 5, 2], ['MI', 6, 2], ['NY', 8, 2], ['MA', 9, 2],
  ['OR', 0, 3], ['NV', 1, 3], ['WY', 2, 3], ['SD', 3, 3], ['IA', 4, 3], ['IN', 5, 3], ['OH', 6, 3], ['PA', 7, 3], ['NJ', 8, 3], ['CT', 9, 3], ['RI', 10, 3],
  ['CA', 0, 4], ['UT', 1, 4], ['CO', 2, 4], ['NE', 3, 4], ['MO', 4, 4], ['KY', 5, 4], ['WV', 6, 4], ['VA', 7, 4], ['MD', 8, 4], ['DE', 9, 4],
  ['AZ', 1, 5], ['NM', 2, 5], ['KS', 3, 5], ['AR', 4, 5], ['TN', 5, 5], ['NC', 6, 5], ['SC', 7, 5], ['DC', 8, 5],
  ['OK', 3, 6], ['LA', 4, 6], ['MS', 5, 6], ['AL', 6, 6], ['GA', 7, 6],
  ['HI', 0, 7], ['TX', 3, 7], ['FL', 8, 7],
];
const ORDER = Object.fromEntries(STATE_STUDIES.map((m, i) => [m.id, i]));
const nameOf = f => STATES[f]?.[0] || f;
const setHash = h => history.replaceState(null, '', location.search + '#' + h);

function LibraryItem({ item, geo }) {
  const ref = useRef();
  const [flagged, setFlagged] = useState(null);
  useEffect(() => {
    const io = new IntersectionObserver(es => {
      if (es.some(e => e.isIntersecting)) {
        io.disconnect();
        fetchPublicResult(item.id).then(r => setFlagged(r.flagged || [])).catch(() => setFlagged([]));
      }
    }, { rootMargin: '300px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [item.id]);
  const set = useMemo(() => new Set(flagged || []), [flagged]);
  const colorFor = fips => (set.has(fips) ? '#f2b045' : rampColor('tide', 0.12, 0.9));
  const play = () => { app.set({ pendingPlay: item.id, story: null }); go('explore'); };
  return html`<article class="saved-item" ref=${ref}>
    <button class="saved-map" onClick=${play} aria-label=${`Play ${item.title || item.question} on the map`}>
      ${flagged ? html`<${MiniMap} geo=${geo} colorFor=${colorFor} height=${190} label=${`Map preview: ${item.title}`} />` : html`<div class="lib-map-wait" style="height:190px"></div>`}
    </button>
    <div class="saved-body">
      <div class="lib-tags">${(item.topics || []).map(t => html`<span class="lib-tag">${topicById(t)?.name || t}</span>`)}</div>
      <h2>${item.title || item.question}</h2>
      <p class="saved-q">“${item.question}”</p>
      <div class="saved-meta">
        <span><${Icon} name="clock" size=${14} />${fmt.date(item.finished)}</span>
        <span title="Tokens SubQ Savant read">${tok(item.prompt_tokens)} tokens read</span>${item.scope && html`<span>${item.scope}</span>`}
        <span>${mins(item.latency_s)}</span>
        ${item.standouts ? html`<span>${item.standouts} stand-out facts</span>` : ''}
        ${item.flagged ? html`<span>${fmt.int(item.flagged)} counties</span>` : ''}
      </div>
      <div class="saved-actions">
        <button class="btn btn-primary btn-sm" onClick=${play}><${Icon} name="play" size=${15} /><span>Play on the map</span></button>
      </div>
    </div>
  </article>`;
}

function National({ items, err, geo }) {
  const [topic, setTopic] = useState('all');
  const [q, setQ] = useState('');
  const topics = useMemo(() => ['all', ...new Set((items || []).flatMap(x => x.topics || []))], [items]);
  const needle = q.trim().toLowerCase();
  const shown = (items || []).filter(x => (topic === 'all' || (x.topics || []).includes(topic))
    && (!needle || `${x.title} ${x.question}`.toLowerCase().includes(needle)));
  return html`<div>
    <div class="saved-filter">
      <${Segmented} label="Filter by topic" value=${topic} onChange=${setTopic} size="sm" options=${topics.map(t => ({ value: t, label: t === 'all' ? 'All topics' : topicById(t)?.name || t }))} />
      <input class="input lib-search" type="search" placeholder="Search questions" aria-label="Search analyses" value=${q} onInput=${e => setQ(e.currentTarget.value)} />
    </div>
    ${err ? html`<div class="saved-empty"><p>Could not load the library. Try again in a moment.</p></div>`
      : !items ? html`<div class="saved-empty"><p>Loading analyses…</p></div>`
      : shown.length ? html`<div class="saved-grid">${shown.map(item => html`<${LibraryItem} key=${item.id} item=${item} geo=${geo.geo} />`)}</div>`
      : html`<div class="saved-empty"><p>No analyses match.</p></div>`}
  </div>`;
}

// One tile per state: its abbreviation and eight segments, one per study.
function Tile({ ab, col, row, s, tokens, on, onPick }) {
  const f = BY_ABBR[ab];
  const done = s?.completed || 0, run = s?.processing || 0, none = s?.unavailable || 0, total = s?.total || 8;
  const cls = done >= total - none && done > 0 ? 'is-done' : run ? 'is-run' : done ? 'is-part' : 'is-none';
  const segs = Array.from({ length: 8 }, (_, i) => (i < done ? 'd' : i < done + run ? 'r' : i >= 8 - none ? 'x' : 'p'));
  return html`<button type="button" class=${`st-tile ${cls} ${on ? 'is-on' : ''}`} style=${`grid-column:${col + 1};grid-row:${row + 1}`}
    aria-pressed=${on} title=${`${nameOf(f)} · ${done} of ${total} studies complete${run ? ` · ${run} running` : ''}${tokens ? ` · ${tok(tokens)} tokens read` : ''}`}
    onClick=${() => onPick(f)}>
    <b>${ab}</b>
    <span class="st-segs" aria-hidden="true">${segs.map(x => html`<i class=${`s-${x}`}></i>`)}</span>
    <small>${done}/8</small>
  </button>`;
}

function Slot({ meta, st, card, now }) {
  if (card) return html`<${StateCard} x=${card} />`;
  const status = st?.status || 'pending';
  const live = now && now.category === meta.id;
  const text = live ? `SubQ is reading this study now${now.elapsed_s ? ` · ${mins(now.elapsed_s)} in` : ''}`
    : status === 'processing' ? 'Being prepared for SubQ'
    : status === 'unavailable' ? 'Too large for one request: needs a regional split'
    : 'In the queue';
  return html`<div class=${`st-slot is-${live ? 'live' : status}`}>
    <span class="st-slot-ic"><${Icon} name=${meta.icon || 'layers'} size=${20} /></span>
    <h3>${meta.name}</h3>
    <p>${live ? html`<span class="live-dot"></span>` : ''}${text}</p>
  </div>`;
}

function StateLib({ lib, status, sel, setSel }) {
  const [detail, setDetail] = useState(null);
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const [more, setMore] = useState(false);
  const all = useMemo(() => (lib?.studies || []).slice().sort((a, b) =>
    nameOf(a.state).localeCompare(nameOf(b.state)) || (ORDER[a.category] ?? 9) - (ORDER[b.category] ?? 9)), [lib]);
  const tokensBy = useMemo(() => all.reduce((m, x) => ((m[x.state] = (m[x.state] || 0) + (x.prompt_tokens || 0)), m), {}), [all]);
  const totals = Object.values(status || {}).reduce((a, s) => ({ done: a.done + (s.completed || 0), run: a.run + (s.processing || 0), total: a.total + (s.total || 8) }), { done: 0, run: 0, total: 0 });
  const records = all.reduce((a, x) => a + (x.records || 0), 0);
  const biggest = all.reduce((b, x) => ((x.prompt_tokens || 0) > (b?.prompt_tokens || 0) ? x : b), null);
  useEffect(() => {
    if (!sel) return;
    let live = true, t;
    const load = () => api(`/states/${STATES[sel][1].toLowerCase()}`).then(d => {
      if (!live) return;
      setDetail(d);
      t = setTimeout(load, (d.now || []).length ? 8000 : 45000);
    }, () => {});
    setDetail(null); load();
    return () => { live = false; clearTimeout(t); };
  }, [sel]);
  const mine = all.filter(x => x.state === sel);
  const byCat = Object.fromEntries(mine.map(x => [x.category, x]));
  const stBy = Object.fromEntries((detail?.fips === sel ? detail.studies : []).map(x => [x.category, x]));
  const now = (detail?.fips === sel ? detail.now || [] : [])[0];
  const selTok = mine.reduce((a, x) => a + (x.prompt_tokens || 0), 0);
  const selRec = mine.reduce((a, x) => a + (x.records || 0), 0);
  const needle = q.trim().toLowerCase();
  const shown = all.filter(x => (cat === 'all' || x.category === cat)
    && (!needle || `${nameOf(x.state)} ${x.usps} ${x.title} ${x.summary}`.toLowerCase().includes(needle)));
  const limit = more ? shown.length : 24;
  const pickItems = Object.keys(STATES).sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
    .map(f => ({ value: f, label: nameOf(f), badge: `${status?.[f]?.completed || 0}/8` }));
  const ab = sel && STATES[sel][1].toLowerCase();

  return html`<div class="st-lib">
    <dl class="lib-stats">
      <div><dt>state studies complete</dt><dd>${status ? fmt.int(totals.done) : '…'}<small>of ${totals.total || 408} planned</small></dd></div>
      <div><dt>states with studies</dt><dd>${lib ? lib.states : '…'}</dd></div>
      <div><dt>tokens read by SubQ</dt><dd>${lib ? tok(lib.tokens) : '…'}</dd></div>
      <div><dt>largest single request</dt><dd>${biggest ? tok(biggest.prompt_tokens) : '…'}<small>${biggest ? `${nameOf(biggest.state)} · ${STATE_STUDIES.find(m => m.id === biggest.category)?.short}` : ''}</small></dd></div>
      <div><dt>evidence records analysed</dt><dd>${lib ? tok(records) : '…'}</dd></div>
      <div class=${totals.run ? 'is-live' : ''}><dt>in progress now</dt><dd>${status ? totals.run : '…'}${totals.run ? html`<span class="live-dot"></span>` : ''}</dd></div>
    </dl>

    <section class="st-mapsec" aria-label="Study progress by state">
      <div class="st-tiles" role="group" aria-label="Choose a state">
        ${TILES.map(([t, c, r]) => html`<${Tile} key=${t} ab=${t} col=${c} row=${r} s=${status?.[BY_ABBR[t]]} tokens=${tokensBy[BY_ABBR[t]]} on=${sel === BY_ABBR[t]} onPick=${setSel} />`)}
      </div>
      <div class="st-legend" aria-hidden="true">
        <span><i class="s-d"></i>Complete</span><span><i class="s-r"></i>Running or being prepared</span><span><i class="s-p"></i>In the queue</span><span><i class="s-x"></i>Needs a regional split</span>
      </div>
    </section>

    ${sel && html`<section class="st-sel" aria-label=${`${nameOf(sel)} studies`}>
      <header class="st-sel-head">
        <div>
          <p class="h-eyebrow">State Intelligence Studies</p>
          <h2>${nameOf(sel)}</h2>
          <p class="st-sel-meta">${status?.[sel]?.completed || 0} of 8 studies complete${selTok ? ` · ${tok(selTok)} tokens read by SubQ` : ''}${selRec ? ` · ${fmt.int(selRec)} evidence records` : ''}</p>
        </div>
        <div class="st-sel-actions">
          <${Picker} items=${pickItems} value=${sel} buttonText=${nameOf(sel)} searchLabel="Search states" title="Choose a state" onPick=${x => setSel(x.value)} />
          <a class="btn btn-primary" href=${`#explore-state-${ab}`}><${Icon} name="play" size=${16} /><span>Play ${nameOf(sel)} on the map</span></a>
        </div>
      </header>
      <div class="h-grid st-slots">${STATE_STUDIES.map(m => html`<${Slot} key=${m.id} meta=${m} st=${stBy[m.id]} card=${byCat[m.id]} now=${now} />`)}</div>
    </section>`}

    <section class="st-all" aria-labelledby="st-all-title">
      <h2 id="st-all-title">Every completed state study, A–Z</h2>
      <div class="saved-filter">
        <div class="h-filter" role="group" aria-label="Filter by topic">
          ${['all', ...STATE_STUDIES.map(m => m.id)].map(c => html`<button class=${`h-chip ${cat === c ? 'is-on' : ''}`} aria-pressed=${cat === c} onClick=${() => { setCat(c); setMore(false); }}>${c === 'all' ? 'All topics' : STATE_STUDIES.find(m => m.id === c).short}</button>`)}
        </div>
        <input class="input lib-search" type="search" placeholder="Search states and findings" aria-label="Search state studies" value=${q} onInput=${e => { setQ(e.currentTarget.value); setMore(false); }} />
      </div>
      ${!lib ? html`<div class="saved-empty"><p>Loading state studies…</p></div>`
        : shown.length ? html`<div class="h-grid">${shown.slice(0, limit).map(x => html`<${StateCard} key=${x.state + x.category} x=${x} />`)}</div>`
        : html`<div class="saved-empty"><p>No state studies match.</p></div>`}
      <div class="h-row-actions">
        ${shown.length > limit && html`<button class="btn btn-ghost" onClick=${() => setMore(true)}>Show all ${shown.length} state studies</button>`}
        <a class="text-link" href="/subq-runner">How the state run tested SubQ’s context window and rate limits <${Icon} name="arrowR" size=${16} /></a>
      </div>
    </section>
  </div>`;
}

export function Library() {
  const { geo } = useServices();
  const scope = useApp(s => s.libraryScope) || 'national';
  const hashState = useApp(s => s.libraryState);
  const [items, setItems] = useState(null);
  const [err, setErr] = useState(false);
  const [lib, setLib] = useState(null);
  const [status, setStatus] = useState(null);
  const [sel, setSelRaw] = useState(hashState || null);
  useEffect(() => { loadAllResults().then(setItems).catch(() => setErr(true)); }, []);
  useEffect(() => {
    api('/states/studies').then(setLib, () => setLib({ studies: [], states: 0, tokens: 0 }));
    let t;
    const poll = () => api('/states').then(d => setStatus(d.states), () => {}).finally(() => { t = setTimeout(poll, 30000); });
    poll();
    return () => clearTimeout(t);
  }, []);
  useEffect(() => { if (hashState) setSelRaw(hashState); }, [hashState]);
  // Default selection: the state SubQ has read the most about.
  useEffect(() => {
    if (sel || !lib?.studies?.length) return;
    const by = lib.studies.reduce((m, x) => ((m[x.state] = (m[x.state] || 0) + (x.prompt_tokens || 0)), m), {});
    setSelRaw(Object.entries(by).sort((a, b) => b[1] - a[1])[0][0]);
  }, [lib]);
  const setSel = f => { setSelRaw(f); setHash(`library-state-${STATES[f][1].toLowerCase()}`); };
  const setScope = v => { app.set({ libraryScope: v }); setHash(v === 'state' ? (sel ? `library-state-${STATES[sel][1].toLowerCase()}` : 'library-state') : 'library'); };
  const natTok = (items || []).reduce((a, x) => a + (x.prompt_tokens || 0), 0);
  return html`<div class="page">
    <${TopNav} />
    <main id="main" tabindex="-1" class="wrap">
      <section class="page-hero lib-hero">
        <h1>Study library</h1>
        <p class="lead">${scope === 'state'
          ? html`Eight State Intelligence Studies for every state. Each one sent the state’s GeoAmCan evidence for one topic, down to tracts, clinics and ZIP codes, to SubQ Savant in a single request. Pick a state to see its studies, or play any study on the live map.`
          : html`Every national analysis SubQ Savant has run, each reading the whole country in one request${items ? html`: <b>${items.length}</b> so far, <b>${tok(natTok)}</b> tokens read in total` : ''}. Choose one to replay it on the map with all its findings.`}</p>
        <div class="view-switch lib-switch" role="group" aria-label="Study library">
          <button type="button" class=${scope === 'national' ? 'is-on' : ''} aria-pressed=${String(scope === 'national')} onClick=${() => setScope('national')}>National <small>${items ? items.length : ''}</small></button>
          <button type="button" class=${scope === 'state' ? 'is-on' : ''} aria-pressed=${String(scope === 'state')} onClick=${() => setScope('state')}>State <small>${lib ? lib.studies.length : ''}</small></button>
        </div>
      </section>
      ${scope === 'state' ? html`<${StateLib} lib=${lib} status=${status} sel=${sel} setSel=${setSel} />` : html`<${National} items=${items} err=${err} geo=${geo} />`}
    </main>
    <${Footer} />
  </div>`;
}
