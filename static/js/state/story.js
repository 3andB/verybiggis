// Analysis replays: a SubQ result becomes a sequence of map scenes with captions.
// Each scene sets the layer (with an animated reveal), moves the camera and explains what is shown.
import { METRICS, TOPICS } from '../data/topics.js';
import { STATE_STUDIES, STUDY_LAYERS } from '../data/stateStudies.js';
import { STATES } from '../data/geography.js';

// Topic a map layer belongs to (layers without one are healthcare/vulnerability layers).
export function topicOfMetric(id) {
  return METRICS[id]?.topic || TOPICS.find(t => t.id !== 'explore' && t.id !== 'healthcare' && t.real && t.metrics.includes(id))?.id || 'healthcare';
}

// Topics a result touches, primary first. Server sends `topics`; older results derive it here.
export function resultTopics(r) {
  if (r.topics?.length) return r.topics;
  const ids = [r.metric, ...(r.relationship ? [r.relationship.x, r.relationship.y] : []), ...(r.standouts || []).map(s => s.metric)];
  return [...new Set(ids.filter(Boolean).map(topicOfMetric))];
}

// A saved State Intelligence Study, reshaped into the national replay shape so the same windows play it.
const KIND_LABEL = { documented: 'Documented', correlation: 'Correlation', hypothesis: 'Hypothesis' };
const counties = ids => [...new Set((ids || []).map(g => String(g).slice(0, 5)).filter(g => /^\d{5}$/.test(g)))];
export function studyLayer(cat) { return (STUDY_LAYERS[cat] || []).find(m => METRICS[m]?.real) || 'density'; }
export function stateStoryResp(r, fips) {
  if (!r || r.kind !== 'state_study') return r;
  const cat = r.category || r.job?.category;
  const meta = STATE_STUDIES.find(x => x.id === cat);
  const metric = studyLayer(cat);
  const st = fips || r.state;
  const findings = [
    ...(r.discoveries || []).map(d => ({ region: KIND_LABEL[d.kind] || 'Finding', title: d.title, text: d.text, fips: counties(d.geoids), kind: d.kind })),
    ...(r.cross_dataset_links || []).map(l => ({ region: 'Cross-dataset link', title: (l.datasets || []).join(' × '),
      text: `${l.relationship}${l.strength ? ` (${l.strength})` : ''}`, fips: counties(l.geoids) })),
  ];
  return { ...r, kind: 'state_study', state: st, category: cat, studyName: meta?.name || cat, metric, relationship: null,
    flagged: counties(r.flagged), findings,
    standouts: (r.standouts || []).map(x => ({ ...x, fips: counties(x.fips), metric })),
    topics: meta ? [meta.topic] : [] };
}

// Long captions stay on screen longer.
const hold = (...texts) => Math.min(15000, 5500 + texts.join(' ').length * 32);
const label = id => METRICS[id]?.label || id;

// show: part of the continuous show (shorter ending). brief: a later loop of the show (skips the timeline).
export function buildStory(r, { show = false, brief = false } = {}) {
  const scenes = [];
  const findings = r.findings || [];
  const standouts = r.standouts || [];
  scenes.push({
    kind: 'intro', label: r.state ? r.studyName : r.title, metric: r.metric, fips: r.flagged || [], camera: 'us', reveal: true,
    caption: { kicker: r.state ? `${STATES[r.state]?.[0]} · ${r.studyName}` : 'The question', title: r.question || r.title, text: r.summary,
      note: `Map: ${label(r.metric)}. Counties fill in from lowest to highest; outlined counties are the ones SubQ flagged.` },
    duration: hold(r.question || '', r.summary || ''),
  });
  const rel = r.relationship;
  if (rel) {
    const rho = Number(rel.rho || 0);
    const strength = Math.abs(rho) < 0.1 ? 'barely related' : Math.abs(rho) < 0.3 ? 'weakly related' : Math.abs(rho) < 0.5 ? 'moderately related' : 'strongly related';
    scenes.push({
      kind: 'relationship', label: `${label(rel.x)} × ${label(rel.y)}`, metric: rel.x, bivar: { x: rel.x, y: rel.y },
      fips: rel.both || [], camera: 'us', reveal: true,
      caption: { kicker: `Two indicators together · ρ ${rho.toFixed(2)} (${strength})`, title: `${label(rel.x)} and ${label(rel.y)}`,
        text: rel.summary, note: 'Dark purple = high need on both. Orange or teal = high on only one. This shows association, not cause.' },
      duration: hold(rel.summary || '') + 2000,
    });
  }
  findings.forEach((f, i) => scenes.push({
    kind: 'finding', label: r.state ? f.title : f.region, metric: r.metric, fips: f.fips, maxZoom: r.state ? 8 : 6.4,
    caption: { kicker: `Finding ${i + 1} of ${findings.length} · ${f.region}`, title: f.title, text: f.text },
    duration: hold(f.text || ''),
  }));
  standouts.forEach((s, i) => scenes.push({
    kind: 'standout', label: s.title, metric: s.metric, fips: s.fips, maxZoom: s.fips.length === 1 ? 7.2 : 6.6, reveal: s.metric !== r.metric,
    caption: { kicker: `Stand-out fact ${i + 1} of ${standouts.length}`, title: s.title, text: s.fact, why: s.why },
    duration: hold(s.fact || '', s.why || ''),
  }));
  const tl = METRICS[r.metric]?.timeline;
  if (tl?.range && tl.kind !== 'single' && !brief && !r.state) {
    const [a, , b] = tl.range;
    scenes.push({
      kind: 'timeline', label: tl.title, metric: r.metric, fips: r.flagged || [], camera: 'us', timeline: [a, b],
      caption: { kicker: `Over time · ${a}–${b}`, title: tl.title, text: tl.change, note: tl.note },
      duration: (b - a + 1) * 520 + 2500,
    });
  }
  scenes.push({
    kind: 'end', label: r.title, metric: r.metric, fips: r.flagged || [], camera: 'us',
    caption: r.state ? { kicker: 'One request, the whole state', title: `Ask about ${STATES[r.state]?.[0] || 'this state'}`,
      text: `Everything you just saw came from one SubQ Savant pass over ${STATES[r.state]?.[0]}'s complete ${r.studyName} package${r.context?.prompt_tokens ? `: ${(r.context.prompt_tokens / 1e6).toFixed(2)} million tokens` : ''}${r.context?.records ? `, ${r.context.records.toLocaleString()} records from ${r.context.datasets} datasets` : ''}. Ask in the chat to dig deeper.` }
      : { kicker: 'Your turn', title: 'Ask your own question',
      text: `Everything you just saw came from one SubQ Savant pass over the whole national package${r.context?.prompt_tokens ? ` — ${(r.context.prompt_tokens / 1e6).toFixed(2)} million tokens` : ''}. Ask in the chat to queue the next analysis.` },
    duration: show ? 5000 : 9000,
  });
  return scenes;
}
