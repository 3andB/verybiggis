// Every public SubQ analysis (newest first), paging /public/results. Shared by the homepage and the Library.
import { api } from './http.js';

let cache = null;
export function loadAllResults({ fresh = false } = {}) {
  if (cache && !fresh) return cache;
  cache = (async () => {
    const out = [];
    let before = null;
    for (let guard = 0; guard < 40; guard++) {
      const d = await api(`/public/results?limit=50${before ? `&before=${before}` : ''}`);
      out.push(...(d.items || []));
      if (!d.next_before) break;
      before = d.next_before;
    }
    return out;
  })().catch(e => { cache = null; throw e; });
  return cache;
}

export const tok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n || 0));
export const mins = s => (s >= 60 ? `${Math.round(s / 60)} min` : `${s || 0}s`);
export const shotUrl = id => `/static/shots/${id}.webp`;
export const playLink = id => `#play-${id}`;
