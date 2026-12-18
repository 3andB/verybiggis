// State View: the right-hand column. The chosen state, its eight studies and their status.
import { html, useEffect, useState } from '../../lib/preact.js';
import { useApp, app } from '../../state/store.js';
import { useServices } from '../../state/services.js';
import { api } from '../../services/http.js';
import { Icon } from '../ui/Icon.js';
import { STATES } from '../../data/geography.js';
import { STATE_STUDIES, STUDY_STATUS } from '../../data/stateStudies.js';
import { population } from '../../data/model.js';
import { fmt } from '../../lib/util.js';
import { METRICS } from '../../data/topics.js';
import { startStateShow, stopStateShow, playStateStudy, stateStudyList, olderAnalysis, newerAnalysis, pauseStory, playShow } from '../../state/actions.js';
import { AnalysisCountdown, showRemaining, dur, tok, phaseName, useTick, usePublicStatus, TOK_PER_CHUNK } from '../research/PublicStage.js';
import { openModal } from '../../state/store.js';
import { openStudy } from './StudyView.js';

// Keeps app.stateDetail current for the chosen state (every 10 s while studies are running, else every 60 s).
export function StateDetailPoller() {
  const fips = useApp(s => (s.view === 'state' ? s.stateFips : null));
  useEffect(() => {
    if (!fips) return;
    let alive = true, timer = 0;
    const load = () => api(`/states/${STATES[fips][1].toLowerCase()}`).then(x => {
      if (!alive) return;
      app.set({ stateDetail: { ...x, receivedAt: Date.now() } });
      timer = setTimeout(load, x.now?.length ? 5000 : x.line?.length ? 15000 : 60000);
    }).catch(() => { if (alive) timer = setTimeout(load, 30000); });
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [fips]);
  return null;
}

export function StatePanel({ compact = false }) {
  const fips = useApp(s => s.stateFips);
  const playingId = useApp(s => (s.story?.resp?.state ? s.story.resp.studyId : null));
  const year = useApp(s => s.year);
  const { geo } = useServices();
  const detail = useApp(st => (st.stateDetail?.fips === fips ? st.stateDetail : null));
  if (!fips) {
    return html`<section class="state-panel float-panel">
      <p class="sp-kicker">State View</p>
      <h2 class="sp-title">Choose a state</h2>
      <p class="sp-lede">Pick a state in the left column, or click it on the map, to open its intelligence studies.</p>
    </section>`;
  }
  const [name] = STATES[fips];
  const counties = geo.model.counties.filter(c => c.fips.startsWith(fips));
  const pop = counties.reduce((t, c) => t + (population(c, year) || 0), 0);
  const studies = Object.fromEntries((detail?.studies || []).map(x => [x.category, x]));
  const done = STATE_STUDIES.filter(x => studies[x.id]?.status === 'completed').length;
  const pick = x => (studies[x.id]?.status === 'completed' ? playStateStudy(fips, studies[x.id].id) : openStudy(x.id));
  if (compact) {   // while a study replays: one row of study chips above the caption
    return html`<section class="state-panel float-panel is-compact" aria-label=${`${name} studies`}>
      <p class="sp-kicker">${name} · ${done}/${STATE_STUDIES.length} studies</p>
      <ul class="sp-chips">${STATE_STUDIES.map(x => {
        const st = studies[x.id]?.status || 'pending';
        const meta = STUDY_STATUS[st] || STUDY_STATUS.pending;
        const on = studies[x.id] && studies[x.id].id === playingId;
        return html`<li><button type="button" class=${`sp-chip is-${meta.tone} ${on ? 'is-on' : ''}`} aria-current=${on ? 'true' : undefined}
          title=${`${x.name}: ${meta.label}`} onClick=${() => pick(x)}><${Icon} name=${x.icon} size=${14} /><span class="sr-only">${x.name}</span></button></li>`;
      })}</ul>
    </section>`;
  }
  return html`<section class="state-panel float-panel" aria-label=${`${name} studies`}>
    <p class="sp-kicker">State intelligence · ${done}/${STATE_STUDIES.length} studies</p>
    <h2 class="sp-title">${name}</h2>
    <p class="sp-meta">${counties.length} ${counties.length === 1 ? 'county' : 'counties'} · ${fmt.compact(pop)} residents</p>
    <ul class="sp-studies">
      ${STATE_STUDIES.map(x => {
        const st = studies[x.id]?.status || 'pending';
        const meta = STUDY_STATUS[st] || STUDY_STATUS.pending;
        return html`<li class=${`sp-study is-${meta.tone}`}>
          <button type="button" title=${`${x.name}: ${meta.label}`} onClick=${() => pick(x)}>
            <i class="sp-dot" aria-hidden="true"></i><${Icon} name=${x.icon} size=${14} />
            <span class="sp-name">${x.short}</span><span class="sr-only">${meta.label}</span>
          </button>
        </li>`;
      })}
    </ul>
    <p class="sp-legend"><span class="is-ok">Completed</span><span class="is-live">Processing</span><span class="is-wait">Pending</span><span class="is-off">Unavailable</span></p>
  </section>`;
}

// State View title bar (replaces the national one): the state, what is on the map, and play/pause for the state show.
// The live strip, as on the national title bar: this state's study SubQ is reading right now; when none
// is running here, whichever state study SubQ is reading at this moment (so the run is always visible).
function StateLive({ fips, name }) {
  useTick();
  usePublicStatus();
  const st = useApp(s => (s.stateDetail?.fips === fips ? s.stateDetail : null));
  const pub = useApp(s => s.publicStatus);
  const own = st?.now?.[0];
  const other = !own && (pub?.now || []).find(r => /·/.test(r.question || ''));
  const now = own || other;
  if (!now) {
    const q = st?.line?.length;
    return q ? html`<div class="tb-live hl-live is-idle"><span class="tl-row"><span class="hl-badge"><span class="ps-dot"></span>${q} ${name} ${q === 1 ? 'study' : 'studies'} in line</span></span>
      <span class="hl-name">SubQ will read ${q === 1 ? 'it' : 'them'} as soon as capacity frees up</span></div>` : null;
  }
  const drift = ((own ? st.receivedAt : pub.receivedAt) ? (Date.now() - (own ? st.receivedAt : pub.receivedAt)) / 1000 : 0);
  const tokens = (now.est_tokens || 0) + (now.reasoning_chunks || 0) * TOK_PER_CHUNK;
  return html`<button class="tb-live hl-live" onClick=${() => (own ? openModal('stateSubq', { fips, sid: 'now' }) : openModal('subq', { tab: 'now' }))}
      title="Watch the live analysis">
    <span class="tl-row"><span class="hl-badge"><span class="ps-dot is-live"></span>${own ? `Live ${name} study` : 'Live analysis'}</span>
      <span class="hl-stats"><b>${dur((now.elapsed || 0) + drift)}</b><b>${tok(tokens)} tokens</b><em>${now.waiting > 0 ? 'waiting for capacity' : phaseName(now.phase)}</em></span></span>
    <span class="hl-name">${now.question}</span>
  </button>`;
}

export function StateTitleBar() {
  const fips = useApp(s => s.stateFips);
  const show = useApp(s => s.stateShow);
  const metric = useApp(s => s.metric);
  const st = useApp(s => (s.stateDetail?.fips === s.stateFips ? s.stateDetail : null));
  const story = useApp(s => s.story);
  const hlLabel = useApp(s => s.highlightLabel);
  useApp(s => s.stateDetail);
  if (!fips) return null;
  const name = STATES[fips][0];
  if (story?.resp?.state === fips) {   // a study replay: the same title bar as a national analysis
    const list = stateStudyList(fips);
    const pos = list.findIndex(x => x.id === story.resp.studyId);
    const sc = story.scenes[story.i];
    return html`<div class="titlebar is-state">
      <div class="tb-current">
        <span class="hl-badge is-current">${story.playing ? '▶ Replaying' : `${name} study`}</span>
        <div class="tb-text">
          <span class="hl-name tb-fade" key=${story.resp.studyId}>${story.resp.title}</span>
          ${story.playing && story.show ? html`<span class="tb-sub tb-next">Next study in <b>${dur(showRemaining(story).left)}</b>${story.next ? html` · <span class="tb-next-title">${story.next.title}</span>` : ''}</span>`
            : html`<span class="tb-sub">Study ${pos + 1} of ${list.length} · Scene ${story.i + 1} of ${story.scenes.length} · ${sc.label}</span>`}
        </div>
        ${story.playing && story.show && html`<${AnalysisCountdown} />`}
        <div class="tb-nav" role="group" aria-label=${`Step through ${name} studies`}>
          <button class="icon-btn" aria-label="Previous study" title="Previous study" onClick=${newerAnalysis}><${Icon} name="chevL" size=${18} /></button>
          <button class="icon-btn" aria-label=${story.playing ? 'Pause the replay' : 'Play the replay'} onClick=${() => (story.playing ? pauseStory() : playShow())}><${Icon} name=${story.playing ? 'pause' : 'play'} size=${16} /></button>
          <button class="icon-btn" aria-label="Next study" title="Next study" onClick=${olderAnalysis}><${Icon} name="chevR" size=${18} /></button>
        </div>
      </div>
      <${StateLive} fips=${fips} name=${name} />
    </div>`;
  }
  const playing = show?.playing && show.fips === fips;
  const now = st?.now?.[0];
  const toggle = () => (playing ? stopStateShow() : startStateShow(fips));
  return html`<div class="titlebar is-state">
    <div class="tb-current">
      <span class="hl-badge is-current">${playing ? '▶ Touring' : 'State View'}</span>
      <div class="tb-text">
        <span class="hl-name tb-fade" key=${fips}>${name}: ${hlLabel || METRICS[metric]?.label || 'State intelligence'}</span>
        <span class="tb-sub">${playing ? 'The map tours this state layer by layer. Touch the map to explore it yourself.'
          : 'Press ▶ to tour this state, or ask a question about it in the chat.'}</span>
      </div>
      <div class="tb-nav" role="group" aria-label="State tour">
        <button class="icon-btn" aria-label=${playing ? 'Pause the state tour' : 'Play the state tour'} onClick=${toggle}><${Icon} name=${playing ? 'pause' : 'play'} size=${16} /></button>
      </div>
    </div>
    <${StateLive} fips=${fips} name=${name} />
  </div>`;
}
