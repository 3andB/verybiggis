// Minimal global application state with subscription + Preact hook.
import { useEffect, useState } from '../lib/preact.js';
import { store as persist } from '../lib/util.js';

function createStore(initial) {
  let state = initial;
  const subs = new Set();
  return {
    get: () => state,
    set(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...next };
      subs.forEach(fn => fn(state));
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

export const app = createStore({
  ready: false,
  route: 'home',
  routeArg: null,
  // workspace
  topic: 'explore',
  metric: 'density',
  year: 2024,
  layers: { choropleth: true, extrude: false, heatmap: false, facilities: false, boundaries: true, terrain: false, plants: true, envsites: true, labels: true, pulse: false },
  level: 'national',
  view: 'national',        // 'national' | 'state' (left-column switch)
  libraryScope: 'national', libraryState: null,   // Study library tab and chosen state
  stateFips: null,         // selected state in State View ('16' = Idaho)
  stateStatus: null,       // {fips: {completed, total}} from /api/states
  stateDetail: null,       // /api/states/<st> for the chosen state (same shape as publicStatus + studies/evidence)
  stateShow: null,         // {fips, playing}: floating camera + layer tour over the chosen state
  stateSensing: false,     // the 'locating your state' pop-up is scanning
  stateSensed: null, stateStudyOpen: null,
  narrator: (() => { try { return localStorage.getItem('vbg.narrator') !== '0'; } catch { return true; } })(),   // voice-overs on unless the visitor turned them off
  narrating: false,   // a voice-over is playing right now
  narratorBlocked: false,   // the browser is holding sound until the visitor's first touch
  stateResp: null,   // the State View study last shown on the map (replay, fact or study row)       // {fips, how}: what it found (shown briefly)
  selected: null,          // fips of selected community
  compareWith: null,       // fips of comparison community
  comparePick: false,      // waiting for user to pick a 2nd community
  highlights: [],          // fips highlighted by research findings
  highlightLabel: null,
  highlightQuestion: null, // the question whose answer is on the map
  bivar: null, // {x, y}: two indicators on one map
  highlightNote: null, // {fact, why} for a clicked stand-out fact
  pendingPlay: null, // Library → map: the analysis to play on arrival
  story: null, // analysis replay {resp, scenes, i, playing, auto}
  storyTopics: [], // topics the result on the map touches (sidebar highlight)
  reveal: 1, // 0..1 animated fill-in of the county layer
  topicByStory: false, // one-shot: a replay changed topic, keep its layer
  factTour: null, // {facts, i, playing}: stand-out facts across all analyses
  analysisTour: null, // {list, i}: public analyses stepped with the title-bar arrows
  layerTour: false, layerList: null, // layer-row auto cycle
  sheetTab: 'map', // phones: bottom sheet tab (map | analysis | ask)
  mapAnalysis: null, // SubQ stats of the analysis whose result is on the map
  publicStatus: null, // last /api/public/status (shared by the strip, top bar and pop-up)
  panelOpen: true,
  panelTab: 'ask',         // 'ask' | 'profile'
  sidebarCollapsed: false,
  mapFull: false,
  conversation: [],        // [{id, question, status, stage, response}]
  pendingQuestion: null,   // question queued from homepage
  draftQuestion: null,     // text to put in the chat box (not sent)
  mobileSheet: false,      // phones: chat sheet open
  // saved research + user
  saved: persist.get('saved', null),
  shadeOpacity: persist.get('shadeOpacity', 0.65), // Overlays → Data shading opacity (0.15-1), default 65%
  user: persist.get('user', { name: 'Guest explorer', email: '', role: 'Curious citizen', guest: true }),
  prefs: persist.get('prefs', { reducedMotion: false, defaultTopic: 'explore', units: 'imperial' }),
  toast: null,
  modal: null,             // {kind, data}
});

export function useApp(selector = s => s) {
  const [val, setVal] = useState(() => selector(app.get()));
  useEffect(() => app.subscribe(s => { const next = selector(s); setVal(prev => (Object.is(prev, next) ? prev : next)); }), []);
  return val;
}

let toastTimer;
export function toast(message, tone = 'info') {
  clearTimeout(toastTimer);
  app.set({ toast: { message, tone, id: Date.now() } });
  toastTimer = setTimeout(() => app.set({ toast: null }), 3600);
}

export function openModal(kind, data) { app.set({ modal: { kind, data } }); }
export function closeModal() { app.set({ modal: null }); }

// The status the map windows show: the chosen state's in State View, else the national public status.
export const statusOf = s => (s.view === 'state' && s.stateFips ? (s.stateDetail?.fips === s.stateFips ? s.stateDetail : null) : s.publicStatus);
