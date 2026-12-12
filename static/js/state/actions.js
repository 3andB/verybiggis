// Cross-component actions that connect research results, the map and saved work.
import { app, toast, openModal } from './store.js';
import { boundsOf } from '../lib/geo.js';
import { store as persist, todayISO } from '../lib/util.js';
import { SEED_SAVED } from '../data/saved.js';
import { topicById } from '../data/topics.js';

export const mapApi = { current: null, model: null, geo: null };

export function fitFips(fips, opts) {
  const b = boundsOf(mapApi.model, fips);
  if (b) mapApi.current?.fitBounds(b, opts);
}

export function showFindings(resp, finding) {
  const fips = finding ? finding.fips : resp.flagged;
  const rel = resp.relationship;
  app.set({ highlights: fips, highlightLabel: finding ? finding.region : resp.title, highlightQuestion: resp.question || null, highlightNote: null, metric: rel ? rel.x : resp.metric, bivar: rel && !finding ? { x: rel.x, y: rel.y } : null, year: resp.year, layers: { ...app.get().layers, choropleth: true, terrain: false } });
  fitFips(fips, finding ? { maxZoom: 7.2 } : { maxZoom: 5.2, pitch: 40 });
}

// A stand-out fact: its counties on the map, centred, with the reason it is interesting in the banner.
export function showStandout(resp, st) {
  app.set({ highlights: st.fips, highlightLabel: st.title, highlightQuestion: resp.question || null,
    highlightNote: { fact: st.fact, why: st.why }, metric: st.metric, bivar: null, year: resp.year,
    layers: { ...app.get().layers, choropleth: true, terrain: false } });
  fitFips(st.fips, { maxZoom: st.fips.length === 1 ? 7.5 : 6.8, pitch: 45 });
}

export function clearHighlights() { app.set({ highlights: [], highlightLabel: null, highlightQuestion: null, highlightNote: null, bivar: null }); }

export function selectCommunity(fips, { fly = true } = {}) {
  const s = app.get();
  if (s.comparePick && s.selected && fips !== s.selected) {
    app.set({ compareWith: fips, comparePick: false });
    openModal('compare', { a: s.selected, b: fips });
    return;
  }
  app.set({ selected: fips, panelOpen: true, panelTab: 'profile', level: s.level === 'national' ? 'county' : s.level });
  if (fly) fitFips([fips], { maxZoom: 7.4, pitch: 48 });
}

export function compareCommunities(a, b) {
  app.set({ selected: a, compareWith: b, comparePick: false });
  openModal('compare', { a, b });
}

export function savedList() {
  const s = app.get().saved;
  return s || SEED_SAVED;
}

export function saveResearch(resp) {
  const list = savedList();
  if (list.some(x => x.id === resp.id)) { toast('Already in Saved research', 'info'); return; }
  const item = { id: resp.id, title: resp.title, question: resp.question, area: resp.state || 'United States', topic: topicById(resp.topic).name, date: todayISO(), intent: resp.intent, flagged: resp.flagged.slice(0, 400) };
  const next = [item, ...list];
  app.set({ saved: next }); persist.set('saved', next);
  toast('Saved to your research', 'success');
}

export function removeSaved(id) {
  const next = savedList().filter(x => x.id !== id);
  app.set({ saved: next }); persist.set('saved', next);
  toast('Removed from Saved research');
}

export function reportMarkdown(r) {
  const lines = [
    `# ${r.title}`, '', `> Question: ${r.question}`, '', '_Demonstration report — illustrative modeled data, not verified statistics. No AI request was made._', '',
    '## Executive summary', r.summary, '', '## Key figures', ...r.stats.map(s => `- **${s.label}:** ${s.value} (${s.note})`), '',
    '## Geographic findings', ...r.findings.flatMap(f => [`### ${f.region}`, f.text, '']),
    '## Identified unmet needs', ...r.needs.map(n => `- ${n}`), '',
    '## Suggested further investigation', ...r.further.map(n => `- ${n}`), '',
    '## Evidence and sources (dataset families)', ...r.evidence.map(e => `- ${e.name} — ${e.owner}, ${e.vintage}`), '',
    '## Limitations', ...r.transparency.limitations.map(l => `- ${l}`), '', '---', 'Generated with verybiggis · Powered by GeoAmCan and SubQ',
  ];
  return lines.join('\n');
}
