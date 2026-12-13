// Cross-component actions that connect research results, the map and saved work.
import { app, toast, openModal } from './store.js';
import { boundsOf } from '../lib/geo.js';
import { buildStory, resultTopics, topicOfMetric } from './story.js';
import { api } from '../services/http.js';
import { SHOT, markShotReady } from './shot.js';

export const mapApi = { current: null, model: null, geo: null };

// Alaska and Hawaii sit far from the lower 48: when most of the counties shown are in one of them,
// frame that state rather than a box spanning the whole Pacific.
function focusFips(fips) {
  const list = (fips || []).filter(Boolean);
  if (list.length < 2) return list;
  for (const st of ['02', '15']) {
    const inSt = list.filter(f => f.startsWith(st));
    if (inSt.length && inSt.length * 2 >= list.length) return inSt;
  }
  const rest = list.filter(f => !f.startsWith('02') && !f.startsWith('15'));
  return rest.length ? rest : list;
}

// When an analysis or scene is about Alaska (or Hawaii) only, return that state's counties to frame.
const AWAY = { '02': /\balaska(n)?\b/i, '15': /\bhawai.?i\b/i };
export function offshoreFocus(fips, text = '') {
  const list = (fips || []).filter(Boolean);
  for (const st of ['02', '15']) {
    const inSt = list.filter(f => f.startsWith(st));
    if (list.length && inSt.length * 2 >= list.length) return inSt;
    // No counties named, but the words are only about this state: frame the whole state.
    if (!list.length && AWAY[st].test(text) && mapApi.model) return mapApi.model.counties.filter(c => c.fips.startsWith(st)).map(c => c.fips);
  }
  return null;
}

export function fitFips(fips, opts) {
  const b = boundsOf(mapApi.model, focusFips(fips));
  if (b) mapApi.current?.fitBounds(b, opts);
}

// Centre on what is selected: a county, else the highlighted counties, else the whole country.
export function recenterOnSelection() {
  const s = app.get();
  if (s.selected) fitFips([s.selected], { maxZoom: 7.4, pitch: 38 });
  else if (s.highlights.length) fitFips(s.highlights, s.highlights.length === 1 ? { maxZoom: 7.5, pitch: 38 } : { maxZoom: 6.8, pitch: 38 });
  else mapApi.current?.home(900);
}

// ---- Topic sync: the sidebar follows what is on the map (without a route change that would reset it).
export function setTopicQuiet(topic) {
  if (app.get().route !== 'explore' || app.get().topic === topic) return;
  app.set({ topic, topicByStory: true }); // the Workspace topic effect keeps the layer this time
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

// ---- Public results (cached) and the SubQ stats shown under stand-out facts
const resultCache = new Map();
export function fetchPublicResult(id) {
  if (!resultCache.has(id)) resultCache.set(id, api(`/public/results/${id}`).catch(e => { resultCache.delete(id); throw e; }));
  return resultCache.get(id);
}
export function miniOf(r) {
  if (!r) return null;
  const c = r.context || {};
  return { id: r.job_id ?? r.id ?? null, title: r.title, question: r.question,
    prompt_tokens: c.prompt_tokens ?? r.prompt_tokens, reasoning_tokens: c.reasoning_tokens ?? r.reasoning_tokens,
    latency_s: c.latency_s ?? r.latency_s };
}

// ---- Stand-out fact tour: every fact from every public analysis, newest first (title bar ◀ ▶).
let factTimer = 0;
const FACT_MS = 9000;
export async function startFactTour({ play = false } = {}) {
  let ft = app.get().factTour;
  if (!ft) {
    try {
      const d = await api('/public/facts');
      if (!d.standouts?.length) { toast('Stand-out facts appear here as public analyses finish'); return; }
      ft = { facts: d.standouts, i: -1, playing: false };
    } catch { toast('Could not load stand-out facts', 'warn'); return; }
  }
  app.set({ factTour: { ...ft, playing: play } });
  return gotoFact(ft.i < 0 ? 0 : ft.i);
}
export async function gotoFact(i) {
  clearTimeout(factTimer);
  const ft = app.get().factTour;
  if (!ft) return startFactTour();
  const n = ft.facts.length;
  const k = ((i % n) + n) % n;
  const f = ft.facts[k];
  app.set({ factTour: { ...ft, i: k } });
  stopStory();
  let r;
  try { r = await fetchPublicResult(f.analysis.id); } catch { r = { ...f.analysis, metric: f.metric }; }
  if (app.get().factTour?.i !== k) return; // the visitor moved on while it loaded
  showStandout(r, f);
  if (app.get().factTour?.playing) factTimer = setTimeout(() => gotoFact(k + 1), FACT_MS);
}
export const nextFact = () => (app.get().factTour ? gotoFact(app.get().factTour.i + 1) : startFactTour());
export const prevFact = () => (app.get().factTour ? gotoFact(app.get().factTour.i - 1) : startFactTour());
export function pauseFactTour() {
  clearTimeout(factTimer);
  const ft = app.get().factTour;
  if (ft?.playing) app.set({ factTour: { ...ft, playing: false } });
}
export function playFactTour() {
  const ft = app.get().factTour;
  if (!ft) return startFactTour({ play: true });
  app.set({ factTour: { ...ft, playing: true } });
  return gotoFact(ft.i + 1);
}

// ---- Replays
let sceneTimer = 0, yearTimer = 0, driftTimer = 0;
function clearTimers() { clearTimeout(sceneTimer); clearInterval(yearTimer); clearTimeout(driftTimer); }

// Every scene gets its own camera angle, and the camera keeps drifting slowly while the scene is on screen,
// so the map always moves between findings, even when two findings cover the same counties.
const ANGLES = [[-14, 38], [8, 32], [-6, 42], [14, 35], [-10, 40], [4, 30]];
const MOVE_MS = 1800;
function drift(i, duration) {
  const map = mapApi.current?.map;
  if (SHOT || !map || duration < MOVE_MS + 1500) return;
  driftTimer = setTimeout(() => {
    if (!app.get().story?.playing) return;
    const dir = i % 2 ? -1 : 1;
    const b = Math.max(-28, Math.min(28, map.getBearing() + dir * 9));
    map.easeTo({ bearing: b, zoom: map.getZoom() + 0.22, pitch: Math.min(45, map.getPitch() + 2),
      duration: duration - MOVE_MS - 200, easing: t => t, essential: true });
  }, MOVE_MS + 100);
}

function applyScene(resp, sc, i = 0) {
  const cur = app.get();
  app.set({ highlights: sc.fips || [], highlightLabel: sc.label, highlightQuestion: resp.question || null, highlightNote: null,
    metric: sc.metric, bivar: sc.bivar || null, year: sc.timeline ? sc.timeline[0] : (resp.year || cur.year),
    storyTopics: resultTopics(resp), mapAnalysis: miniOf(resp), layers: { ...cur.layers, choropleth: true, terrain: false } });
  setTopicQuiet(topicOfMetric(sc.bivar ? sc.bivar.x : sc.metric));
  if (sc.reveal) animateReveal();
  const [bearing, pitch] = ANGLES[i % ANGLES.length];
  // Whole-country scenes still frame Alaska/Hawaii when that is all the analysis or scene is about.
  const away = offshoreFocus(sc.fips?.length ? sc.fips : resp.flagged, `${sc.label || ''} ${sc.caption?.kicker || ''} ${sc.caption?.title || ''}`);
  if (away) fitFips(away, { maxZoom: away.length === 1 ? 7.2 : 5.6, pitch, bearing, duration: MOVE_MS });
  else if (sc.camera === 'us' || !sc.fips?.length) mapApi.current?.home(MOVE_MS, { bearing, pitch });
  else fitFips(sc.fips, { maxZoom: sc.maxZoom || 6.8, pitch, bearing, duration: MOVE_MS });
  drift(i, sc.duration);
  if (sc.timeline) {
    yearTimer = setInterval(() => {
      const y = app.get().year;
      if (y >= sc.timeline[1]) clearInterval(yearTimer); else app.set({ year: y + 1 });
    }, 520);
  }
}

function runScene(i) {
  clearTimers();
  const st = app.get().story;
  if (!st) return;
  if (SHOT && !st.scenes[i]) i = st.scenes.length - 1;
  const sc = st.scenes[i];
  if (!sc) return;
  app.set({ story: { ...st, i, at: Date.now() } });
  applyScene(st.resp, sc, i);
  if (SHOT) {   // capture tool: hold this scene still, then signal once the camera and reveal have finished
    app.set({ story: { ...app.get().story, playing: false } });
    const settle = () => {   // the story can start before the map exists: re-frame once it does
      if (!mapApi.current?.map) return setTimeout(settle, 300);
      clearTimers(); applyScene(st.resp, sc, i);
      // Whole-country thumbnails: frame the lower 48 tightly (Alaska/Hawaii shrink them otherwise).
      if (SHOT === 'map' && (sc.camera === 'us' || !sc.fips?.length) && !offshoreFocus(sc.fips?.length ? sc.fips : st.resp.flagged, ''))
        mapApi.current.map.fitBounds([[-124.8, 24.4], [-66.9, 49.4]], { padding: { top: 20, bottom: 20, left: 20, right: 20 }, pitch: 18, bearing: 0, duration: 0 });
      setTimeout(() => markShotReady(mapApi.current?.map), MOVE_MS + (sc.reveal ? 4200 : 1800));
    };
    setTimeout(settle, 600);
    return;
  }
  if (st.playing && i < st.scenes.length - 1) sceneTimer = setTimeout(() => runScene(i + 1), sc.duration);
  else if (st.playing && st.show) sceneTimer = setTimeout(nextShowAnalysis, sc.duration);
  else if (i === st.scenes.length - 1) app.set({ story: { ...app.get().story, playing: false } });
}

// ---- Show mode: newest analysis first, every scene in turn, then the next older one; wraps to the newest and
// keeps going until the visitor takes over (touching the map, choosing a layer, a fact, the chat...).
let showLoop = 0;
// Lists (/public/results, status) carry job ids; a full result has its own key in `id` and the job in `job_id`.
export const jobOf = r => r?.job_id ?? r?.id;

// The analysis the show moves to next: the next older one, wrapping to the newest.
function peekNextAnalysis(resp) {
  const s = app.get();
  const list = s.analysisTour?.list?.length ? s.analysisTour.list : (s.publicStatus?.latest || []);
  if (!list.length) return null;
  const i = list.findIndex(x => x.id === jobOf(resp));
  let k = (i + 1) % list.length;
  if (list[k].id === jobOf(resp) && list.length > 1) k = (k + 1) % list.length;
  return { id: list[k].id, title: list[k].title || list[k].question };
}

async function nextShowAnalysis() {
  const st = app.get().story;
  if (!st?.show || !st.playing) return;
  let at = app.get().analysisTour;
  const curId = jobOf(st.resp);
  try {
    let i = at ? at.list.findIndex(r => r.id === curId) : -1;
    if (at && i >= 0 && i >= at.list.length - 1 && at.more) {  // end of the loaded page: load older ones
      const d = await api(`/public/results?limit=50&before=${at.list[at.list.length - 1].id}`);
      at = { list: [...at.list, ...(d.items || [])], i, more: !!d.next_before };
    } else if (!at || i < 0 || i >= at.list.length - 1) {     // first hand-off or end of the library: (re)load, newest first
      const d = await api('/public/results?limit=50');
      const list = d.items || [];
      if (!list.length) return;
      const pos = list.findIndex(r => r.id === curId);
      if (pos >= list.length - 1) { showLoop += 1; i = -1; }  // played the oldest: wrap to the newest
      else i = pos;                                            // -1 (not listed) also starts at the newest
      at = { list, i, more: !!d.next_before };
    } else at = { ...at, i };
  } catch { return; }
  const n = at.list.length;
  for (let tries = 0; tries < n; tries++) {
    const k = (at.i + 1 + tries) % n;
    if (at.list[k].id === curId && n > 1) continue;        // never replay the one that just finished
    if (!app.get().story?.show) return;                    // taken over while loading
    try {
      const r = await fetchPublicResult(at.list[k].id);
      if (!app.get().story?.show || !app.get().story?.playing) return;
      app.set({ analysisTour: { ...at, i: k } });
      playStory(r, { show: true });
      return;
    } catch { /* skip analyses that will not load */ }
  }
}

export function playStory(resp, { auto = false, start = 0, show = false } = {}) {
  if (!resp) return;
  pauseFactTour();
  pauseLayers();
  app.set({ story: { resp, scenes: buildStory(resp, { show, brief: show && showLoop > 0 }), i: start, playing: true, auto, show, next: show ? peekNextAnalysis(resp) : null } });
  runScene(start);
}
// Any pause is the visitor taking over: show mode ends until they press play again.
export function pauseStory() {
  const st = app.get().story;
  if (st?.playing || st?.show) { clearTimers(); mapApi.current?.map?.stop(); app.set({ story: { ...st, playing: false, show: false } }); }
}
// Play again = resume the show from here (the last scene moves on to the next analysis).
export function resumeStory() {
  const st = app.get().story;
  if (!st) return;
  app.set({ story: { ...st, playing: true, show: true, next: st.next || peekNextAnalysis(st.resp) } });
  if (st.i >= st.scenes.length - 1) nextShowAnalysis(); else runScene(st.i + 1);
}
export function stepStory(d) {
  const st = app.get().story;
  if (!st) return;
  const i = Math.max(0, Math.min(st.scenes.length - 1, st.i + d));
  app.set({ story: { ...st, playing: false, show: false } });
  runScene(i);
}
export function gotoScene(i) { const st = app.get().story; if (st) { app.set({ story: { ...st, playing: false, show: false } }); runScene(i); } }
export function stopStory() { clearTimers(); mapApi.current?.map?.stop(); app.set({ story: null }); }

export function showFindings(resp, finding) {
  pauseStory();
  const fips = finding ? finding.fips : resp.flagged;
  const rel = resp.relationship;
  app.set({ highlights: fips, highlightLabel: finding ? finding.region : resp.title, highlightQuestion: resp.question || null, highlightNote: null, metric: rel ? rel.x : resp.metric, bivar: rel && !finding ? { x: rel.x, y: rel.y } : null, year: resp.year, layers: { ...app.get().layers, choropleth: true, terrain: false } });
  fitFips(fips, finding ? { maxZoom: 7.2 } : { maxZoom: 5.2, pitch: 40 });
  app.set({ storyTopics: resultTopics(resp), mapAnalysis: miniOf(resp) });
  setTopicQuiet(topicOfMetric(rel && !finding ? rel.x : resp.metric));
  animateReveal();
}

// A stand-out fact: its counties on the map, centred, with the reason it is interesting in the banner.
export function showStandout(resp, st) {
  pauseStory();
  setTopicQuiet(topicOfMetric(st.metric));
  app.set({ mapAnalysis: miniOf(resp), storyTopics: resultTopics(resp), highlights: st.fips, highlightLabel: st.title, highlightQuestion: resp.question || null,
    highlightNote: { fact: st.fact, why: st.why }, metric: st.metric, bivar: null, year: resp.year,
    layers: { ...app.get().layers, choropleth: true, terrain: false } });
  const where = st.fips?.length ? st.fips : (offshoreFocus([], `${st.title} ${st.fact}`) || []);
  fitFips(where, { maxZoom: where.length === 1 ? 7.5 : 6.8, pitch: 38 });
}

export function clearHighlights() { stopStory(); pauseFactTour(); app.set({ highlights: [], highlightLabel: null, highlightQuestion: null, highlightNote: null, bivar: null, storyTopics: [], mapAnalysis: null }); }

export function selectCommunity(fips, { fly = true } = {}) {
  const s = app.get();
  if (s.comparePick && s.selected && fips !== s.selected) {
    app.set({ compareWith: fips, comparePick: false });
    openModal('compare', { a: s.selected, b: fips });
    return;
  }
  app.set({ selected: fips, level: s.level === 'national' ? 'county' : s.level });
  if (fly) fitFips([fips], { maxZoom: 7.4, pitch: 38 });
}

export function compareCommunities(a, b) {
  app.set({ selected: a, compareWith: b, comparePick: false });
  openModal('compare', { a, b });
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

// ---------- Analysis tour: ◀ ▶ on the title bar step through public analyses (newest first) and replay each.
export async function gotoAnalysis(dir) {
  let at = app.get().analysisTour;
  if (!at) {
    try { const d = await api('/public/results?limit=50'); at = { list: d.items || [], i: -1, more: !!d.next_before }; }
    catch { toast('Could not load past analyses', 'warn'); return; }
    if (!at.list.length) { toast('Past analyses appear here once SubQ finishes one'); return; }
    const cur = app.get().mapAnalysis?.id;
    at.i = at.list.findIndex(r => r.id === cur); // -1 when nothing on the map: ▶ older lands on the newest
  }
  // Older past the oldest (or newer past the newest) loops around: the library is a circle.
  const loadRest = async () => {
    while (at.more) {
      try {
        const d = await api(`/public/results?limit=50&before=${at.list[at.list.length - 1].id}`);
        at = { ...at, list: [...at.list, ...(d.items || [])], more: !!d.next_before };
      } catch { break; }
    }
  };
  let k = at.i + (dir > 0 ? 1 : dir < 0 ? -1 : 0);   // dir>0 = older (further down the list)
  if (k >= at.list.length || k < 0) await loadRest();  // need the whole list to know the end
  const n = at.list.length;
  if (!n) return;
  k = ((k % n) + n) % n;                                // past the last → #1; before #1 → the last
  app.set({ analysisTour: { ...at, i: k }, factTour: app.get().factTour && { ...app.get().factTour, playing: false } });
  clearTimeout(factTimer);
  try { playStory(await fetchPublicResult(at.list[k].id), { show: true }); } catch { toast('Could not load that analysis', 'warn'); }
}
export const olderAnalysis = () => gotoAnalysis(1);

// ▶ on the title bar: play the analysis on the map (or the newest) with all its findings, then keep the show going.
export async function playShow() {
  pauseFactTour();
  const s = app.get();
  if (s.story) { resumeStory(); return; }
  let id = s.mapAnalysis?.id;
  if (!id) {
    try { id = (await api('/public/results?limit=1')).items?.[0]?.id; } catch { /* below */ }
    if (!id) { toast('Past analyses appear here once SubQ finishes one'); return; }
  }
  try { playStory(await fetchPublicResult(id), { show: true }); } catch { toast('Could not load that analysis', 'warn'); }
}
export const newerAnalysis = () => gotoAnalysis(-1);

// ---------- Layer tour: ◀ ▶ on the layer row step through the topic's layers; ▶ cycles them.
let layerTimer = 0;
const LAYER_MS = 6000;
export function stepLayer(dir, list) {
  const s = app.get();
  const L = list || s.layerList || [];
  if (!L.length) return;
  const i = L.indexOf(s.metric);
  const k = ((i < 0 ? 0 : i + dir) % L.length + L.length) % L.length;
  app.set({ metric: L[k], bivar: null, layerList: L });
  animateReveal();
  if (s.layerTour) { clearTimeout(layerTimer); layerTimer = setTimeout(() => stepLayer(1), LAYER_MS); }
}
export function playLayers(list) {
  pauseStory();
  app.set({ layerTour: true, layerList: list });
  stepLayer(1, list);
}
export function pauseLayers() { clearTimeout(layerTimer); if (app.get().layerTour) app.set({ layerTour: false }); }
