// Analysis library: every public SubQ analysis, newest first. "Play on the map" replays it in show mode.
import { html, useEffect, useMemo, useRef, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { app } from '../state/store.js';
import { go } from '../state/router.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon } from '../components/ui/Icon.js';
import { Segmented } from '../components/ui/controls.js';
import { MiniMap, rampColor } from '../components/charts/charts.js';
import { fetchPublicResult } from '../state/actions.js';
import { topicById } from '../data/topics.js';
import { api } from '../services/http.js';
import { fmt } from '../lib/util.js';

const tok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n || 0));
const mins = s => (s >= 60 ? `${Math.round(s / 60)} min` : `${s}s`);

// All pages of /public/results (newest first).
async function loadAll() {
  const out = [];
  let before = null;
  for (let guard = 0; guard < 40; guard++) {
    const d = await api(`/public/results?limit=50${before ? `&before=${before}` : ''}`);
    out.push(...(d.items || []));
    if (!d.next_before) break;
    before = d.next_before;
  }
  return out;
}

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
        <span title="Tokens SubQ Savant read">${tok(item.prompt_tokens)} tokens read</span>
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

export function Library() {
  const { geo } = useServices();
  const [items, setItems] = useState(null);
  const [err, setErr] = useState(false);
  const [topic, setTopic] = useState('all');
  const [q, setQ] = useState('');
  useEffect(() => { loadAll().then(setItems).catch(() => setErr(true)); }, []);
  const topics = useMemo(() => ['all', ...new Set((items || []).flatMap(x => x.topics || []))], [items]);
  const needle = q.trim().toLowerCase();
  const shown = (items || []).filter(x => (topic === 'all' || (x.topics || []).includes(topic))
    && (!needle || `${x.title} ${x.question}`.toLowerCase().includes(needle)));
  const total = (items || []).reduce((a, x) => a + (x.prompt_tokens || 0), 0);
  return html`<div class="page">
    <${TopNav} />
    <main id="main" tabindex="-1" class="wrap">
      <section class="page-hero">
        <h1>Analysis library</h1>
        <p class="lead">Every analysis SubQ Savant has run on the whole country${items ? html` — <b>${items.length}</b> so far, <b>${tok(total)}</b> tokens read in total` : ''}. Choose one to replay it on the map with all its findings.</p>
      </section>
      <div class="saved-filter">
        <${Segmented} label="Filter by topic" value=${topic} onChange=${setTopic} size="sm" options=${topics.map(t => ({ value: t, label: t === 'all' ? 'All topics' : topicById(t)?.name || t }))} />
        <input class="input lib-search" type="search" placeholder="Search questions" aria-label="Search analyses" value=${q} onInput=${e => setQ(e.currentTarget.value)} />
      </div>
      ${err ? html`<div class="saved-empty"><p>Could not load the library. Try again in a moment.</p></div>`
        : !items ? html`<div class="saved-empty"><p>Loading analyses…</p></div>`
        : shown.length ? html`<div class="saved-grid">${shown.map(item => html`<${LibraryItem} key=${item.id} item=${item} geo=${geo.geo} />`)}</div>`
        : html`<div class="saved-empty"><p>No analyses match.</p></div>`}
    </main>
    <${Footer} />
  </div>`;
}
