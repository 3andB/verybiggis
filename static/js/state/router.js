// Hash router. Views are plain #names (e.g. #explore, #explore-housing, #care, #saved).
import { app } from './store.js';

export const ROUTES = ['home', 'how', 'explore', 'care', 'saved', 'signin', 'signup', 'forgot', 'reset', 'account'];
const TOPICS = ['healthcare', 'education', 'housing', 'economy', 'resilience', 'investment'];

export function parseHash(hash = location.hash) {
  const raw = hash.replace(/^#/, '');
  if (!raw) return { route: 'home', arg: null };
  const [head, ...rest] = raw.split('-');
  if (head === 'explore') {
    const t = rest.join('-');
    return { route: 'explore', arg: TOPICS.includes(t) ? t : null };
  }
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
  const { route, arg } = parseHash();
  const patch = { route, routeArg: arg };
  if (route === 'explore') patch.topic = arg || (first ? app.get().prefs.defaultTopic : null) || 'explore';
  first = false;
  app.set(patch);
  if (route !== 'home' || !arg) window.scrollTo({ top: 0, behavior: 'instant' });
}

export function startRouter() {
  window.addEventListener('hashchange', syncRoute);
  syncRoute();
}
