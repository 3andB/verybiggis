// Saved research: revisit completed geographic research.
import { html, useCallback, useMemo, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { useApp, app } from '../state/store.js';
import { go } from '../state/router.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon } from '../components/ui/Icon.js';
import { IconButton, Segmented, DemoNote } from '../components/ui/controls.js';
import { MiniMap, rampColor } from '../components/charts/charts.js';
import { savedList, removeSaved, showFindings, mapApi } from '../state/actions.js';
import { buildResponse } from '../data/research.js';
import { fmt } from '../lib/util.js';

function SavedItem({ item, geo, model }) {
  const flagged = useMemo(() => item.flagged || buildResponse(model, item.question, { intentId: item.intent }).flagged, [item.id]);
  const set = useMemo(() => new Set(flagged), [flagged]);
  const colorFor = useCallback((fips) => (set.has(fips) ? '#f2b045' : rampColor('tide', 0.12, 0.9)), [set]);
  const open = () => {
    const r = { ...buildResponse(model, item.question, { intentId: item.intent }), simulated: true };
    app.set(s => ({ conversation: [...s.conversation, { id: 'saved-' + item.id + Date.now(), question: item.question, status: 'done', response: r }], panelOpen: true, panelTab: 'ask', highlights: r.flagged, highlightLabel: r.title, highlightQuestion: item.question, metric: r.metric, year: r.year }));
    go(r.topic ? `explore-${r.topic}` : 'explore');
    setTimeout(() => mapApi.current && showFindings(r), 900);
  };
  return html`<article class="saved-item">
    <button class="saved-map" onClick=${open} aria-label=${`Open ${item.title}`}><${MiniMap} geo=${geo} colorFor=${colorFor} height=${200} label=${`Map preview: ${item.title}`} /></button>
    <div class="saved-body">
      <h2>${item.title}</h2>
      <div class="saved-meta"><span><${Icon} name="pin" size=${14} />${item.area}</span><span>${item.topic}</span><span><${Icon} name="clock" size=${14} />${fmt.date(item.date)}</span></div>
      <p class="saved-q">“${item.question}”</p>
      <div class="saved-actions">
        <button class="btn btn-primary btn-sm" onClick=${open}><span>Open research</span><${Icon} name="arrowR" size=${16} /></button>
        <${IconButton} icon="x" label=${`Remove ${item.title}`} onClick=${() => removeSaved(item.id)} />
      </div>
    </div>
  </article>`;
}

export function Saved() {
  const { geo } = useServices();
  useApp(s => s.saved);
  const [topic, setTopic] = useState('all');
  const list = savedList();
  const topics = ['all', ...new Set(list.map(x => x.topic))];
  const shown = topic === 'all' ? list : list.filter(x => x.topic === topic);
  return html`<div class="page">
    <${TopNav} />
    <main id="main" tabindex="-1" class="wrap">
      <section class="page-hero">
        <h1>Saved research</h1>
        <p class="lead">Return to questions you have explored. Each opens in the workspace with its findings on the map.</p>
      </section>
      <div class="saved-filter">
        <${Segmented} label="Filter by topic" value=${topic} onChange=${setTopic} size="sm" options=${topics.map(t => ({ value: t, label: t === 'all' ? 'All topics' : t }))} />
        <${DemoNote}>Saved items live in this browser during the demonstration.</${DemoNote}>
      </div>
      ${shown.length ? html`<div class="saved-grid">${shown.map(item => html`<${SavedItem} key=${item.id} item=${item} geo=${geo.geo} model=${geo.model} />`)}</div>`
        : html`<div class="saved-empty"><p>No saved research yet. Ask a question in the workspace and choose Save research.</p><a class="btn btn-primary" href="#explore">Explore America</a></div>`}
    </main>
    <${Footer} />
  </div>`;
}
