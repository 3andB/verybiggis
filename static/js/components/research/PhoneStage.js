// Phones: a focused study player. Title on top, what the map shows, the map, then ◀ Layers ▶.
// Portrait stacks them; landscape puts the words on the left and the map on the right (CSS grid areas).
import { html, useState } from '../../lib/preact.js';
import { useApp } from '../../state/store.js';
import { stepStoryKeep, olderAnalysis, newerAnalysis, playShow, stateStudyList } from '../../state/actions.js';
import { usePublicStatus, sceneFrac, SmoothBar, useTick } from './PublicStage.js';
import { STATES } from '../../data/geography.js';
import { Icon } from '../ui/Icon.js';

// Progress: one segment per scene; the current one fills with the scene clock.
function Segments({ story }) {
  const n = story.scenes.length;
  return html`<div class="ph-seg" aria-hidden="true" style=${`--n:${n}`}>
    ${story.scenes.map((_, i) => html`<i class=${i < story.i ? 'is-done' : i === story.i ? 'is-on' : ''}>
      ${i === story.i && (story.playing ? html`<${SmoothBar} frac=${sceneFrac} />` : html`<i class="cd-bar" style="transform:scaleX(1)"></i>`)}</i>`)}
  </div>`;
}

export function PhoneTop() {
  usePublicStatus();
  useTick(1000);
  const story = useApp(s => s.story);
  const view = useApp(s => s.view);
  const fips = useApp(s => s.stateFips);
  const st = useApp(s => s.publicStatus);
  const at = useApp(s => s.analysisTour);
  useApp(s => s.stateDetail);
  const [open, setOpen] = useState(false);
  const sc = story?.scenes?.[story.i];
  const c = sc?.caption;
  const r = story?.resp;
  const stateName = view === 'state' && fips ? STATES[fips][0] : null;
  let where = 'National';
  if (r?.state) {
    const list = stateStudyList(r.state);
    const k = list.findIndex(x => x.id === r.studyId);
    where = `${STATES[r.state][0]} · ${r.studyName || 'Study'}${k >= 0 ? ` · ${k + 1} of ${list.length}` : ''}`;
  } else if (r) {
    const list = at?.list || st?.latest || [];
    const k = list.findIndex(x => x.id === (r.job_id ?? r.id));
    where = `National analysis${k >= 0 ? ` · ${k + 1} of ${list.length}` : ''}`;
  } else if (stateName) where = stateName;
  const live = st?.now?.[0];
  return html`<header class="ph-top" aria-live="polite">
    ${story && html`<${Segments} story=${story} />`}
    <p class="ph-kicker"><span>${where}</span>${live && !r?.state && html`<em class="ph-live"><i></i>SubQ reading now</em>`}</p>
    <h1 class="ph-title" key=${r?.studyId || r?.job_id || 'none'}>${r ? r.title : stateName ? `${stateName}: loading its studies…` : 'Loading what SubQ found…'}</h1>
    ${c && html`<div class=${`ph-desc ${open ? 'is-open' : ''}`} key=${`${r?.studyId || r?.job_id}-${story.i}`} onClick=${() => setOpen(!open)}>
      <p class="ph-scene">${story.i === 0 ? 'The question' : c.kicker}</p>
      ${c.title && c.title !== r.title && html`<h2 class="ph-scene-title">${story.i === 0 ? c.title.replace(/^[^:]*:\s*/, '') : c.title}</h2>`}
      ${c.text && html`<p class="ph-text">${c.text}</p>`}
      ${open && c.why && html`<p class="ph-text ph-why"><b>Why it stands out:</b> ${c.why}</p>`}
    </div>`}
    ${!c && html`<div class="ph-desc is-wait" aria-hidden="true"><p class="ph-scene">Getting the study ready</p><p class="ph-text">SubQ's findings appear here, one at a time, with the map moving to each place.</p></div>`}
  </header>`;
}

export function PhoneBottom({ legend, onLayers }) {
  const story = useApp(s => s.story);
  const prev = () => (!story ? playShow() : story.i > 0 ? stepStoryKeep(-1) : newerAnalysis());
  const next = () => (!story ? playShow() : story.i < story.scenes.length - 1 ? stepStoryKeep(1) : olderAnalysis());
  const go = fn => () => fn();
  return html`<footer class="ph-bottom">
    <div class="ph-legend">${legend}</div>
    <nav class="ph-bar" aria-label="Move through the study">
      <button class="ph-arrow" aria-label="Back" onClick=${go(prev)}><${Icon} name="chevL" size=${26} /></button>
      <button class="ph-layers" onClick=${onLayers}><${Icon} name="layers" size=${18} /><span>Layers</span></button>
      <button class="ph-arrow" aria-label="Next" onClick=${go(next)}><${Icon} name="chevR" size=${26} /></button>
    </nav>
  </footer>`;
}
