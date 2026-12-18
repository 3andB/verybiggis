// Hash router. Views are plain #names (e.g. #explore, #explore-housing, #care, #library).
import { app } from './store.js';
import { STATES } from '../data/geography.js';
import { fitState, mapApi, stopStory, startStateStudies } from './actions.js';

const BY_ABBR = Object.fromEntries(Object.entries(STATES).map(([f, [, ab]]) => [ab.toLowerCase(), f]));

export const ROUTES = ['home', 'how', 'explore', 'care', 'library', 'discoveries'];
// Old links: no accounts in this standalone demo; Saved research became the Library.
const REDIRECTS = { saved: 'library', signin: 'explore', signup: 'explore', forgot: 'explore', reset: 'explore', account: 'explore' };
const TOPICS = ['healthcare', 'education', 'housing', 'economy', 'resilience', 'investment', 'energy', 'environment'];

export function parseHash(hash = location.hash) {
  const raw = hash.replace(/^#/, '');
  if (!raw) return { route: 'home', arg: null };
  const play = raw.match(/^play-(\d+)$/);   // shareable link to one analysis: #play-286 → the map, playing it
  if (play) { app.set({ pendingPlay: +play[1], story: null }); history.replaceState(null, '', location.search + '#explore'); return { route: 'explore', arg: null }; }
  if (REDIRECTS[raw]) { history.replaceState(null, '', '#' + REDIRECTS[raw]); return { route: REDIRECTS[raw], arg: null }; }
  const [head, ...rest] = raw.split('-');
  if (head === 'explore') {
    // State View deep link: #explore-state or #explore-state-id
    // ...or one of its studies: #explore-state-id-healthcare
    if (rest[0] === 'state') return { route: 'explore', arg: null, state: BY_ABBR[rest[1]] || null, study: rest[2] || null };
    const t = rest.join('-');
    return { route: 'explore', arg: TOPICS.includes(t) ? t : null };
  }
  // Library tabs: #library (national), #library-state, #library-state-id
  if (head === 'library' && rest[0] === 'state') return { route: 'library', arg: null, library: 'state', libState: BY_ABBR[rest[1]] || null };
  if (raw === 'library') return { route: 'library', arg: null, library: 'national' };
  if (ROUTES.includes(raw)) return { route: raw, arg: null };
  // Homepage anchors like #stories land on home
  return { route: 'home', arg: raw };
}

export function go(name) {
  if (location.hash === '#' + name) { syncRoute(); return; }
  location.hash = name;
}

let first = true;
export function syncRoute() {
  const { route, arg, state, study, library, libState } = parseHash();
  const patch = { route, routeArg: arg };
  if (library) Object.assign(patch, { libraryScope: library, libraryState: libState || null });
  const moved = state && state !== app.get().stateFips;
  if (state !== undefined) Object.assign(patch, { view: 'state', stateFips: state, pendingStateStudy: study || null });
  if (route === 'explore') patch.topic = arg || (first ? app.get().prefs.defaultTopic : null) || 'explore';
  first = false;
  app.set(patch);
  if (moved && mapApi.current) { stopStory(); fitState(state); startStateStudies(state, 1600); }   // back/forward between states
  else if (study && state && mapApi.current) { stopStory(); startStateStudies(state, 300); }   // another study of the same state
  if (route !== 'home' || !arg) window.scrollTo({ top: 0, behavior: 'instant' });
}

export function startRouter() {
  window.addEventListener('hashchange', syncRoute);
  syncRoute();
}
