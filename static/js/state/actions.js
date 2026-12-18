// Cross-component actions that connect research results, the map and saved work.
import { app, toast, openModal } from './store.js';
import { boundsOf } from '../lib/geo.js';
import { buildStory, resultTopics, topicOfMetric, stateStoryResp, studyLayer } from './story.js';
import { api } from '../services/http.js';
import { SHOT, markShotReady } from './shot.js';
import { STATES } from '../data/geography.js';
import { METRICS } from '../data/topics.js';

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
  if (s.view === 'state' && s.stateFips && !s.selected) fitState(s.stateFips);
  else if (s.selected) fitFips([s.selected], { maxZoom: 7.4, pitch: 38 });
  else if (s.highlights.length) fitFips(s.highlights, s.highlights.length === 1 ? { maxZoom: 7.5, pitch: 38 } : { maxZoom: 6.8, pitch: 38 });
  else mapApi.current?.home(900);
}

// ---- Topic sync: the sidebar follows what is on the map (without a route change that would reset it).
export function setTopicQuiet(topic) {
  if (app.get().route !== 'explore' || app.get().topic === topic) return;
  app.set({ topic, topicByStory: true }); // the Workspace topic effect keeps the layer this time
  if (app.get().view !== 'state') history.replaceState(null, '', topic === 'explore' ? '#explore' : `#explore-${topic}`);   // State View keeps #explore-state-xx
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
  setTopicQuiet(resp.state && resp.topics?.[0] ? resp.topics[0] : topicOfMetric(sc.bivar ? sc.bivar.x : sc.metric));
  if (sc.reveal) animateReveal();
  const [bearing, pitch] = ANGLES[i % ANGLES.length];
  // Whole-country scenes still frame Alaska/Hawaii when that is all the analysis or scene is about.
  const away = offshoreFocus(sc.fips?.length ? sc.fips : resp.flagged, `${sc.label || ''} ${sc.caption?.kicker || ''} ${sc.caption?.title || ''}`);
  if (resp.state) {   // State View replays stay framed on the state
    if (sc.camera === 'us' || !sc.fips?.length) fitState(resp.state, { pitch: Math.min(pitch, 35), bearing, duration: MOVE_MS });
    else fitFips(sc.fips, { maxZoom: sc.maxZoom || 8, pitch, bearing, duration: MOVE_MS });
  } else if (away) fitFips(away, { maxZoom: away.length === 1 ? 7.2 : 5.6, pitch, bearing, duration: MOVE_MS });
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
  if (resp?.state) {
    const list = stateStudyList(resp.state);
    if (!list.length) return null;
    const k = (list.findIndex(x => x.id === resp.studyId) + 1) % list.length;
    return { id: list[k].id, title: list[k].title };
  }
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
  if (st.resp?.state) { stepStateStudy(st.resp.state, 1, { auto: true }); return; }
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
// Phones: ◀ ▶ move a scene but the replay keeps playing from there.
export function stepStoryKeep(d) {
  const st = app.get().story;
  if (!st) return;
  const i = Math.max(0, Math.min(st.scenes.length - 1, st.i + d));
  app.set({ story: { ...st, playing: true, show: true } });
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
  setTopicQuiet(resp.state && resp.topics?.[0] ? resp.topics[0] : topicOfMetric(st.metric));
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
export const olderAnalysis = () => (app.get().view === 'state' && app.get().stateFips ? stepStateStudy(app.get().stateFips, 1) : gotoAnalysis(1));

// ▶ on the title bar: play the analysis on the map (or the newest) with all its findings, then keep the show going.
export async function playShow() {
  pauseFactTour();
  const s = app.get();
  if (s.story) { resumeStory(); return; }
  if (s.view === 'state' && s.stateFips) { stepStateStudy(s.stateFips, 0); return; }
  let id = s.mapAnalysis?.id;
  if (!id) {
    try { id = (await api('/public/results?limit=1')).items?.[0]?.id; } catch { /* below */ }
    if (!id) { toast('Past analyses appear here once SubQ finishes one'); return; }
  }
  try { playStory(await fetchPublicResult(id), { show: true }); } catch { toast('Could not load that analysis', 'warn'); }
}
export const newerAnalysis = () => (app.get().view === 'state' && app.get().stateFips ? stepStateStudy(app.get().stateFips, -1) : gotoAnalysis(-1));

// ---- State View replays: a state's completed studies play like national analyses, one after another.
const stateStudyCache = new Map();
export function stateStudyList(fips) {
  const d = app.get().stateDetail;
  if (!d || d.fips !== fips) return [];
  const order = (d.latest || []).map(x => x.category);   // newest first
  return (d.studies || []).filter(x => x.status === 'completed')
    .map(x => ({ id: x.id, category: x.category, title: (d.latest || []).find(l => l.category === x.category)?.title || x.category }))
    .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
}
export function fetchStateStudy(fips, sid) {
  const key = `${fips}:${sid}`;
  if (!stateStudyCache.has(key)) {
    stateStudyCache.set(key, api(`/states/${STATES[fips][1].toLowerCase()}/studies/${sid}`).then(d => stateStoryResp({
      ...d.result, kind: 'state_study', category: d.category, studyId: d.id, job_id: d.job_id, id: d.job_id,
      question: d.result.question || d.question, title: d.result.title,
      context: { ...(d.run || {}), latency_s: d.run?.duration_s }, package: d.package, finishedAt: d.finished_at,
    }, fips)).catch(e => { stateStudyCache.delete(key); throw e; }));
  }
  return stateStudyCache.get(key);
}
export async function playStateStudy(fips, sid, { show = true } = {}) {
  stopStateShow(); pauseFactTour(); pauseLayers();
  try {
    const r = await fetchStateStudy(fips, sid);
    if (app.get().stateFips !== fips || app.get().view !== 'state') return;
    app.set({ stateResp: r });
    playStory(r, { show });
    startFloatSoft();
  } catch { toast('Could not load that study', 'warn'); }
}
export function stepStateStudy(fips, dir, { auto = false } = {}) {
  const list = stateStudyList(fips);
  if (!list.length) { if (!auto) toast('Studies appear here as SubQ completes them'); return; }
  const cur = app.get().story?.resp?.studyId;
  const i = list.findIndex(x => x.id === cur);
  const k = i < 0 ? (dir < 0 ? list.length - 1 : 0) : ((i + dir) % list.length + list.length) % list.length;
  playStateStudy(fips, list[k].id);
}
// Wait (briefly) for the state's study list, then play its newest completed study; else the layer tour.
export function startStateStudies(fips, delay = 0) {
  const t0 = Date.now();
  const go = () => {
    if (app.get().stateFips !== fips || app.get().view !== 'state' || app.get().story) return;
    const d = app.get().stateDetail;
    if (!d || d.fips !== fips) { if (Date.now() - t0 < 6000) setTimeout(go, 300); else startStateShow(fips); return; }
    const list = stateStudyList(fips);
    const want = app.get().pendingStateStudy;   // a deep link to one study (#explore-state-fl-healthcare)
    const pick = (want && list.find(x => x.category === want)) || list[0];
    if (want) app.set({ pendingStateStudy: null });
    if (pick) playStateStudy(fips, pick.id); else startStateShow(fips);
  };
  setTimeout(go, delay);
}
function startFloatSoft() { /* story scenes drift the camera themselves */ }
// A state stand-out fact: its counties on the map under its study's layer, with the study in the SubQ window.
export async function gotoStateFact(f) {
  const fips = app.get().stateFips;
  if (!fips || !f) return;
  stopStateShow(); pauseLayers();
  const study = stateStudyList(fips).find(x => x.category === f.study);
  let r = { kind: 'state_study', state: fips, title: f.title };
  try { if (study) r = await fetchStateStudy(fips, study.id); } catch { /* fact still shows */ }
  stopStory();
  if (r.studyId) app.set({ stateResp: r });
  showStandout(r, { ...f, fips: [...new Set((f.fips || []).map(g => String(g).slice(0, 5)))], metric: studyLayer(f.study) });
}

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

// ---- National | State view (left column). The hash keeps a deep link: #explore-state-ID.
const ABBR = Object.fromEntries(Object.entries(STATES).map(([f, [, ab]]) => [f, ab]));

function stateHash(fips) {
  if (app.get().route !== 'explore') return;
  const h = fips ? `#explore-state-${ABBR[fips].toLowerCase()}` : app.get().view === 'state' ? '#explore-state' : '#explore';
  if (location.hash !== h) history.replaceState(null, '', location.search + h);
}

// Centre a state in the open part of the map, flat and north-up. Runs a frame later, so panels that
// State View adds or removes are laid out before the free area is measured. Small states (DC, RI) cap the zoom.
export function fitState(fips, opts = {}) {
  const list = (mapApi.model?.counties || []).filter(c => c.fips.startsWith(fips)).map(c => c.fips);
  const b = boundsOf(mapApi.model, list);
  if (!b) return;
  b[0][0] = Math.max(b[0][0], -179.5);   // Alaska: the western Aleutians cross 180°; the map has no world copies
  setTimeout(() => {
    if (app.get().stateFips !== fips) return;
    mapApi.current?.fitBounds(b, { maxZoom: 9, pitch: 0, bearing: 0, duration: 1500, ...opts });
  }, 60);
}

export function selectState(fips, { fly = true, show = true } = {}) {
  if (!STATES[fips]) return;
  stopStory(); pauseFactTour(); pauseLayers(); stopStateShow();
  const s = app.get();
  app.set({ view: 'state', stateFips: fips, highlights: [], highlightLabel: null, highlightNote: null, bivar: null, storyTopics: [], mapAnalysis: null, stateStudyOpen: null, stateResp: null,
    selected: s.selected?.startsWith(fips) ? s.selected : null, compareWith: null });
  stateHash(fips);
  if (fly) fitState(fips);
  if (show) startStateStudies(fips, fly ? 1700 : 0);
}

export function setView(view) {
  const s = app.get();
  if (view === s.view) { if (view === 'state' && s.stateFips) selectState(s.stateFips); return; }
  if (view === 'national') {
    stopStateShow(); stopStory();
    app.set({ view: 'national', stateFips: null, selected: null, highlights: [], highlightLabel: null, highlightNote: null, mapAnalysis: null, storyTopics: [], stateStudyOpen: null });
    stateHash(null);
    mapApi.current?.home(1400);
    setTimeout(() => { if (app.get().view === 'national' && !app.get().story) playShow(); }, 1600);   // the national show resumes
    return;
  }
  app.set({ view: 'state' });
  stateHash(s.stateFips);
  if (s.stateFips) { selectState(s.stateFips); return; }
  // No state chosen yet: sense where the visitor is (browser location, asked once; stays in the browser).
  app.set({ stateSensing: true, stateSensed: null });
  const t0 = Date.now();
  senseState().then(({ fips: f, how }) => {
    // Let the radar sweep at least once, so the pop-up reads as a moment rather than a flicker.
    setTimeout(() => {
      app.set({ stateSensing: false, stateSensed: { fips: f, how } });
      if (app.get().view !== 'state' || app.get().stateFips) return;
      if (f) selectState(f);
    }, Math.max(0, 1600 - (Date.now() - t0)));
  });
}

// ---- Sensing the visitor's state: geolocation → point-in-polygon on the state shapes. Nothing is sent anywhere.
// If location is unavailable or declined, time zones that belong to one state are a fallback.
const TZ_STATE = { 'Pacific/Honolulu': '15', 'America/Anchorage': '02', 'America/Juneau': '02', 'America/Sitka': '02',
  'America/Nome': '02', 'America/Phoenix': '04', 'America/Detroit': '26', 'America/Boise': '16',
  'America/Indiana/Indianapolis': '18', 'America/Kentucky/Louisville': '21', 'America/Puerto_Rico': null };
export function senseState() {
  const fromPoint = (lon, lat) => {
    const f = (mapApi.geo?.statesFC?.features || []).find(ft => d3.geoContains(ft, [lon, lat]));   // eslint-disable-line no-undef
    return f ? f.id : null;
  };
  const fromZone = () => {
    try {
      const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const f = TZ_STATE[z] || (z.startsWith('America/Indiana/') ? '18' : null);
      return { fips: f, how: f ? 'timezone' : null };
    } catch { return { fips: null, how: null }; }
  };
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(fromZone());
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    setTimeout(() => finish(fromZone()), 9000);
    navigator.geolocation.getCurrentPosition(p => {
      const f = fromPoint(p.coords.longitude, p.coords.latitude);
      finish(f ? { fips: f, how: 'location' } : fromZone());
    }, () => finish(fromZone()), { enableHighAccuracy: false, timeout: 8000, maximumAge: 3600000 });
  });
}

// ---- State show: the camera floats over the chosen state while its layers play one after another
// (and, once its studies are complete, their findings). Any touch on the map, or a layer choice, stops it.
const STATE_TOUR = ['density', 'share65', 'poverty', 'income', 'shortage', 'providers', 'drive', 'uninsured', 'unemployment',
  'econDistress', 'housingBurden', 'homeValue', 'eduGap', 'resilienceRisk', 'envBurden', 'investGap'];
const STATE_LAYER_MS = 9000;
let stateTimer = 0, floatTimer = 0, floatOn = false, floatBase = null, floatStep = 0;

export function startStateShow(fips, delay = 0) {
  stopStateShow();
  const list = STATE_TOUR.filter(m => METRICS[m]?.real);
  app.set({ stateShow: { fips, playing: true } });
  const step = k => {
    const st = app.get().stateShow;
    if (!st?.playing || st.fips !== fips || !list.length) return;
    const m = list[k % list.length];
    app.set({ metric: m, bivar: null });
    setTopicQuiet(topicOfMetric(m));
    animateReveal(1300);
    stateTimer = setTimeout(() => step(k + 1), STATE_LAYER_MS);
  };
  stateTimer = setTimeout(() => { step(Math.max(0, list.indexOf(app.get().metric))); startFloat(fips); }, delay + 400);
}

// A layer the visitor picks ends the layer cycle; the camera keeps floating over the state.
export function stopStateLayers() {
  clearTimeout(stateTimer);
  if (app.get().stateShow?.playing) app.set({ stateShow: { ...app.get().stateShow, playing: false } });
}

export function stopStateShow() {
  clearTimeout(stateTimer);
  stopFloat();
  if (app.get().stateShow?.playing) app.set({ stateShow: { ...app.get().stateShow, playing: false } });
}

// Floating camera: slow eases around the framed state (bearing sway, gentle pitch and zoom breathing).
const FLOAT = [[-12, 34, 0.06], [6, 42, 0.16], [12, 30, 0.02], [-4, 40, 0.12]];
function startFloat(fips) {
  const map = mapApi.current?.map;
  if (SHOT || !map || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  floatOn = true; floatStep = 0;
  const next = () => {
    if (!floatOn || app.get().stateFips !== fips) return;
    const [bearing, pitch, dz] = FLOAT[floatStep++ % FLOAT.length];
    // Phones have a short map: tilting brings the near edge closer, so pull back a little to keep the state whole.
    const back = document.querySelector('.ws.is-phone') ? 0.4 : 0;
    map.easeTo({ center: floatBase.center, bearing, pitch, zoom: floatBase.zoom + dz - back, duration: 8000,
      easing: t => 0.5 - Math.cos(Math.PI * t) / 2, essential: true });
    floatTimer = setTimeout(next, 8000);
  };
  // Float around where the fly-in lands: wait for the framing move to finish before taking the base view.
  const begin = () => {
    if (!floatOn || app.get().stateFips !== fips) return;
    if (map.isMoving()) { floatTimer = setTimeout(begin, 250); return; }
    floatBase = { center: map.getCenter(), zoom: map.getZoom() };
    next();
  };
  begin();
}
// The map re-framed itself (phone layout changed size): float around the new view.
window.addEventListener('vbg:refit', () => {
  const map = mapApi.current?.map;
  if (!floatOn || !map) return;
  map.once('moveend', () => { if (floatOn) floatBase = { center: map.getCenter(), zoom: map.getZoom() }; });
});
function stopFloat() {
  if (!floatOn) return;
  floatOn = false; clearTimeout(floatTimer);
  mapApi.current?.map?.stop();
}
