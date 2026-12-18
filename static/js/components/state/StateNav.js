// Left column: National | State switch, and in State mode a dropdown of all 50 states + DC.
import { html, useEffect, useRef, useState } from '../../lib/preact.js';
import { useApp, toast } from '../../state/store.js';
import { setView, selectState, fetchPublicResult, playStory, stopStateShow } from '../../state/actions.js';
import { STATES } from '../../data/geography.js';
import { api } from '../../services/http.js';
import { topicById } from '../../data/topics.js';

// The page re-renders many times a second while the map moves; a controlled <select> would be reset on every
// render and jump under the pointer. So the value is set only when it really changes, and never while in use.
function useSelectValue(value) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && el.value !== String(value ?? '')) el.value = String(value ?? '');
  }, [value]);
  return ref;
}

// Alphabetical by name; DC sorts as "District of Columbia".
export const STATE_LIST = Object.entries(STATES).map(([fips, [name, ab]]) => ({ fips, name, ab }))
  .sort((a, b) => a.name.localeCompare(b.name));

export function StateNav({ collapsed }) {
  const view = useApp(s => s.view);
  const stateFips = useApp(s => s.stateFips);
  const status = useApp(s => s.stateStatus);   // {fips: {completed, total}} from /api/states, when available
  const selRef = useSelectValue(stateFips || '');
  const label = f => {
    const st = status?.[f.fips];
    return st?.completed ? `${f.name} · ${st.completed}/${st.total} studies` : f.name;
  };
  return html`<div class=${`state-nav ${collapsed ? 'is-collapsed' : ''}`}>
    <div class="view-switch" role="group" aria-label="Map view">
      <button type="button" class=${view === 'national' ? 'is-on' : ''} aria-pressed=${String(view === 'national')}
        title="National View" onClick=${() => setView('national')}>${collapsed ? 'US' : 'National'}</button>
      <button type="button" class=${view === 'state' ? 'is-on' : ''} aria-pressed=${String(view === 'state')}
        title="State View" onClick=${() => setView('state')}>${collapsed ? 'ST' : 'State'}</button>
    </div>
    ${view === 'national' && html`<${StudySelect} collapsed=${collapsed} />`}
    ${view === 'state' && html`<label class="state-select">
      <span class="sr-only">Select a state</span>
      <select ref=${selRef} onChange=${e => { const v = e.currentTarget.value; e.currentTarget.blur(); if (v && v !== stateFips) selectState(v); }}
        aria-label="Select a state" title="Select a state">
        <option value="" disabled>${collapsed ? '—' : 'Select a state…'}</option>
        ${STATE_LIST.map(f => html`<option value=${f.fips}>${collapsed ? f.ab : label(f)}</option>`)}
      </select>
    </label>`}
  </div>`;
}

// National View: every completed national study, grouped by topic. Choosing one presents it on the map.
let studiesCache = null;
async function loadStudies() {
  const out = [];
  let before = null;
  for (let page = 0; page < 10; page++) {
    const d = await api(`/public/results?limit=50${before ? `&before=${before}` : ''}`);
    out.push(...(d.items || []).filter(r => r.answerable !== false));   // only studies SubQ could answer
    before = d.next_before;
    if (!before) break;
  }
  return out;
}

function StudySelect({ collapsed }) {
  const [list, setList] = useState(studiesCache);
  const playingId = useApp(s => s.mapAnalysis?.id);
  const selRef = useSelectValue(list && playingId && list.some(r => r.id === playingId) ? playingId : '');
  useEffect(() => { if (!studiesCache) loadStudies().then(l => { studiesCache = l; setList(l); }).catch(() => setList([])); }, []);
  const groups = {};
  for (const r of list || []) {
    const t = topicById((r.topics || [])[0] || 'explore')?.name || 'More';
    (groups[t] = groups[t] || []).push(r);
  }
  const present = async id => {
    if (!id) return;
    try {
      stopStateShow();
      const r = await fetchPublicResult(+id);
      playStory(r, { start: 0 });   // presentation mode: every scene of this study, in order
    } catch { toast('That study could not be loaded', 'warn'); }
  };
  const label = r => { const t = r.title || r.question || `Study ${r.id}`; return t.length > 70 ? t.slice(0, 68) + '…' : t; };
  return html`<label class="state-select study-select">
    <span class="sr-only">Present a study</span>
    <select ref=${selRef} aria-label="Present a national study" title="Present a national study" onChange=${e => { const v = e.currentTarget.value; e.currentTarget.blur(); present(v); }}>
      <option value="">${collapsed ? '▶' : list ? `Present a study (${list.length})…` : 'Loading studies…'}</option>
      ${Object.entries(groups).map(([g, rows]) => html`<optgroup label=${g}>
        ${rows.map(r => html`<option value=${r.id}>${label(r)}</option>`)}
      </optgroup>`)}
    </select>
  </label>`;
}
