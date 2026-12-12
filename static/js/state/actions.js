// Cross-component actions that connect research results, the map and saved work.
import { app, toast, openModal } from './store.js';
import { boundsOf } from '../lib/geo.js';
import { store as persist, todayISO } from '../lib/util.js';
import { SEED_SAVED } from '../data/saved.js';
import { topicById } from '../data/topics.js';
import { YEARS } from '../data/model.js';
import { buildStory, resultTopics, topicOfMetric } from './story.js';

export const mapApi = { current: null, model: null, geo: null };

export function fitFips(fips, opts) {
  const b = boundsOf(mapApi.model, fips);
  if (b) mapApi.current?.fitBounds(b, opts);
}

// ---- Topic sync: the sidebar follows what is on the map (without a route change that would reset it).
export function setTopicQuiet(topic) {
  if (app.get().route !== 'explore' || app.get().topic === topic) return;
  app.set({ topic });
  history.replaceState(null, '', topic === 'explore' ? '#explore' : `#explore-${topic}`);
}

// ---- Animated reveal: counties fill in from lowest to highest value over ~1.6s.
let revealRaf = 0;
export function animateReveal(ms = 1600) {
  cancelAnimationFrame(revealRaf);
  const t0 = performance.now();
  let last = -1;
  const step = now => {
    const t = Math.min(1, (now - t0) / ms);
    const q = Math.round((1 - (1 - t) ** 2) * 20) / 20; // ease-out, 20 steps keeps re-renders cheap
    if (q !== last) { last = q; app.set({ reveal: q }); }
    if (t < 1) revealRaf = requestAnimationFrame(step);
  };
  app.set({ reveal: 0 });
  revealRaf = requestAnimationFrame(step);
}

// ---- Replays
let sceneTimer = 0, yearTimer = 0;
function clearTimers() { clearTimeout(sceneTimer); clearInterval(yearTimer); }

function applyScene(resp, sc) {
  const cur = app.get();
  app.set({ highlights: sc.fips || [], highlightLabel: sc.label, highlightQuestion: resp.question || null, highlightNote: null,
    metric: sc.metric, bivar: sc.bivar || null, year: sc.timeline ? YEARS.start : (resp.year || cur.year),
    storyTopics: resultTopics(resp), layers: { ...cur.layers, choropleth: true, terrain: false } });
  setTopicQuiet(topicOfMetric(sc.bivar ? sc.bivar.x : sc.metric));
  if (sc.reveal) animateReveal();
  if (sc.camera === 'us' || !sc.fips?.length) mapApi.current?.home(1800);
  else fitFips(sc.fips, { maxZoom: sc.maxZoom || 6.8, pitch: 45 });
  if (sc.timeline) {
    yearTimer = setInterval(() => {
      const y = app.get().year;
      if (y >= YEARS.end) clearInterval(yearTimer); else app.set({ year: y + 1 });
    }, 520);
  }
}

function runScene(i) {
  clearTimers();
  const st = app.get().story;
  if (!st) return;
  const sc = st.scenes[i];
  if (!sc) return;
  app.set({ story: { ...st, i } });
  applyScene(st.resp, sc);
  if (st.playing && i < st.scenes.length - 1) sceneTimer = setTimeout(() => runScene(i + 1), sc.duration);
  else if (i === st.scenes.length - 1) app.set({ story: { ...app.get().story, playing: false } });
}

export function playStory(resp, { auto = false, start = 0 } = {}) {
  if (!resp) return;
  app.set({ story: { resp, scenes: buildStory(resp), i: start, playing: true, auto } });
  runScene(start);
}
export function pauseStory() {
  const st = app.get().story;
  if (st?.playing) { clearTimers(); app.set({ story: { ...st, playing: false } }); }
}
export function resumeStory() {
  const st = app.get().story;
  if (!st) return;
  const restart = st.i >= st.scenes.length - 1;
  app.set({ story: { ...st, playing: true } });
  runScene(restart ? 0 : st.i + 1);
}
export function stepStory(d) {
  const st = app.get().story;
  if (!st) return;
  const i = Math.max(0, Math.min(st.scenes.length - 1, st.i + d));
  app.set({ story: { ...st, playing: false } });
  runScene(i);
}
export function gotoScene(i) { const st = app.get().story; if (st) { app.set({ story: { ...st, playing: false } }); runScene(i); } }
export function stopStory() { clearTimers(); app.set({ story: null }); }

export function showFindings(resp, finding) {
  pauseStory();
  const fips = finding ? finding.fips : resp.flagged;
  const rel = resp.relationship;
  app.set({ highlights: fips, highlightLabel: finding ? finding.region : resp.title, highlightQuestion: resp.question || null, highlightNote: null, metric: rel ? rel.x : resp.metric, bivar: rel && !finding ? { x: rel.x, y: rel.y } : null, year: resp.year, layers: { ...app.get().layers, choropleth: true, terrain: false } });
  fitFips(fips, finding ? { maxZoom: 7.2 } : { maxZoom: 5.2, pitch: 40 });
  app.set({ storyTopics: resultTopics(resp) });
  setTopicQuiet(topicOfMetric(rel && !finding ? rel.x : resp.metric));
  animateReveal();
}

// A stand-out fact: its counties on the map, centred, with the reason it is interesting in the banner.
export function showStandout(resp, st) {
  pauseStory();
  setTopicQuiet(topicOfMetric(st.metric));
  app.set({ storyTopics: resultTopics(resp), highlights: st.fips, highlightLabel: st.title, highlightQuestion: resp.question || null,
    highlightNote: { fact: st.fact, why: st.why }, metric: st.metric, bivar: null, year: resp.year,
    layers: { ...app.get().layers, choropleth: true, terrain: false } });
  fitFips(st.fips, { maxZoom: st.fips.length === 1 ? 7.5 : 6.8, pitch: 45 });
}

export function clearHighlights() { stopStory(); app.set({ highlights: [], highlightLabel: null, highlightQuestion: null, highlightNote: null, bivar: null, storyTopics: [] }); }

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
