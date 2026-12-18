// How it works: the pipeline from GeoAmCan's public records to a validated SubQ Savant finding, with real
// screenshots and the run's measured figures (context window and rate limits), then the original explainers.
import { html, useEffect, useMemo, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon, PoweredBy } from '../components/ui/Icon.js';
import { ResearchProgress } from '../components/research/ResearchProgress.js';
import { ContextComparison } from '../components/research/Transparency.js';
import { RESEARCH_STAGES, buildResponse } from '../data/research.js';
import { api } from '../services/http.js';
import { loadAllResults, tok } from '../services/results.js';
import { STATES } from '../data/geography.js';
import { STATE_STUDIES } from '../data/stateStudies.js';
import { fmt } from '../lib/util.js';
import { AskField } from './Home.js';

const GB = n => `${(n / 1e9).toFixed(1)} GB`;

function Lightbox({ shots, at, onClose }) {
  const [i, setI] = useState(at);
  useEffect(() => {
    const k = e => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') setI(x => (x + 1) % shots.length);
      if (e.key === 'ArrowLeft') setI(x => (x - 1 + shots.length) % shots.length);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const s = shots[i];
  return html`<div class="hw-lb" role="dialog" aria-modal="true" aria-label=${s.caption} onClick=${e => e.target === e.currentTarget && onClose()}>
    <figure><img src=${s.full} alt=${s.caption} /><figcaption>${s.caption}
      <a href=${s.full} target="_blank" rel="noopener">Open original ↗</a></figcaption></figure>
    <button class="hw-lb-nav is-prev" aria-label="Previous" onClick=${() => setI(x => (x - 1 + shots.length) % shots.length)}>‹</button>
    <button class="hw-lb-nav is-next" aria-label="Next" onClick=${() => setI(x => (x + 1) % shots.length)}>›</button>
    <button class="hw-lb-x" aria-label="Close" onClick=${onClose}>×</button>
  </div>`;
}

function Shot({ src, alt, caption, onOpen }) {
  return html`<figure class="hw-shot">
    <button type="button" onClick=${onOpen} aria-label=${`Enlarge: ${caption}`}><img src=${src} alt=${alt} loading="lazy" decoding="async" /></button>
    <figcaption>${caption}</figcaption>
  </figure>`;
}

export function HowItWorks() {
  const { geo } = useServices();
  const [stage, setStage] = useState(0);
  const [flagged] = useState(() => buildResponse(geo.model, 'Where does America need more healthcare?').flagged);
  const [lib, setLib] = useState(null);
  const [nat, setNat] = useState(null);
  const [run, setRun] = useState(null);
  const [lb, setLb] = useState(null);
  useEffect(() => {
    const t = setInterval(() => setStage(s => (s >= RESEARCH_STAGES.length + 1 ? 0 : s + 1)), 1500);
    api('/states/studies').then(setLib, () => setLib({ studies: [], states: 0, tokens: 0 }));
    loadAllResults().then(setNat, () => setNat([]));
    api('/states/throughput?minutes=2880').then(setRun, () => {});
    return () => clearInterval(t);
  }, []);
  const st = lib?.studies || [];
  const natTok = (nat || []).reduce((a, x) => a + (x.prompt_tokens || 0), 0);
  const allTok = natTok + (lib?.tokens || 0);
  const biggest = Math.max(0, ...st.map(x => x.prompt_tokens || 0), ...(nat || []).map(x => x.prompt_tokens || 0));
  const big = n => st.filter(x => (x.prompt_tokens || 0) >= n).length;
  const complete = st.filter(x => x.complete_package).length;
  const data = run?.data || {};
  const peak = run?.peak || {};

  // Steps: real numbers, real screenshots of the live app.
  const steps = [
    { n: 1, icon: 'database', title: 'GeoAmCan exports the public record', img: '/static/shots/how-stateview.webp',
      cap: 'State View for Idaho: the GeoAmCan evidence card (top right) counts what was pulled for this state.',
      text: html`For every state, DC and the territories we pull <b>${data.datasets || 39} GeoAmCan datasets</b> through bulk NDJSON exports, context exports and native endpoints: health workforce and shortage areas, facilities, housing costs, permits, jobs, wages, migration, storms, wildfire, Superfund sites, schools, EV chargers, traffic counts, food access and funding programs. So far <b>${data.evidence_records ? fmt.int(data.evidence_records) : '…'} records</b> (${data.evidence_bytes ? GB(data.evidence_bytes) : '…'}) across ${data.areas || '…'} areas, each with its release, units, geographic vintage and missing-value markers kept. Exports resume from checkpoints, and personal details (borrower names, staff contacts) are dropped on arrival.` },
    { n: 2, icon: 'layers', title: 'One complete package per study', img: '/static/shots/how-subq-popup.webp',
      cap: 'The SubQ pop-up for one Idaho study: the evidence, how it was packaged, and what SubQ read.',
      text: html`Each of the 8 state studies (healthcare, housing, economy, resilience, workforce, transport, food, investment) combines its datasets into one text package: <b>every row at its native resolution</b> (county, tract, facility, ZIP code), with a provenance header naming each source and release. Blank means the source published nothing, never zero. If a package would not fit one request, scope is narrowed in documented steps and the study says so. <b>${complete} of ${st.length || '…'}</b> published state studies sent their complete package.` },
    { n: 3, icon: 'pulse', title: 'SubQ Savant reads it in a single request', img: '/static/shots/how-titlebar.webp',
      cap: 'The live strip: a state study being read by SubQ right now, with elapsed time, tokens and phase.',
      text: html`The whole package goes to <code>subq-savant-1.4</code> in <b>one request</b>: no retrieval, no sampling, no intermediate summaries. The largest so far was <b>${biggest ? tok(biggest) : '…'} tokens</b>; ${big(2e6)} state studies were over 2M tokens and ${big(3e6)} over 3M. Savant reasons across the datasets together and returns structured results: discoveries labelled documented, correlation or hypothesis, the counties and tracts involved, and the evidence behind each.` },
    { n: 4, icon: 'shield', title: 'Every claim is checked before it is published', img: '/static/shots/how-fullstudy.webp',
      cap: 'Full study: discoveries with their evidence, checked values and the study’s coverage and limits.',
      text: html`Before anything reaches the map, geographic identifiers are checked against the state’s real counties and tracts, cited values are matched against the stored records, and sources against the package. Places that are not in the state, unverifiable discoveries and chart rows that fail are removed, and the counts are shown with the study. Token counts, durations and record counts all come from SubQ’s usage records and our clock, never estimates.` },
    { n: 5, icon: 'target', title: 'Published to the map, with a narrator', img: '/static/shots/hero.webp',
      cap: 'The live map replays each study: the camera flies to each finding while the narrator introduces it.',
      text: html`Completed studies load instantly from saved results; nothing is re-run when you pick a state. The map replays each study finding by finding, stand-out facts link to their counties, the chat knows the chosen state’s evidence, and a narrator introduces each study with one discovery SubQ made.` },
  ];

  const gallery = useMemo(() => st.filter(x => x.thumb && x.thumb.endsWith('.webp')).slice(0, 9).map(x => ({
    thumb: x.thumb, full: x.thumb.replace('/thumb/', '/').replace('.webp', '.png'),
    caption: `${STATES[x.state]?.[0]} · ${STATE_STUDIES.find(m => m.id === x.category)?.name}: ${tok(x.prompt_tokens)} tokens in one request`,
    href: `#explore-state-${x.usps.toLowerCase()}-${x.category}` })), [lib]);
  const stepShots = steps.map(s => ({ full: s.img, caption: s.cap }));

  return html`<div class="page how-page">
    <${TopNav} />
    <main id="main" tabindex="-1">
      <section class="page-hero wrap">
        <${PoweredBy} variant="glass" />
        <h1>Every study is one SubQ Savant request holding the complete evidence.</h1>
        <p class="lead">verybiggis pairs GeoAmCan’s public geographic data with SubQ Savant’s 4-million-token context window. Nationally, one request holds every county in America. State by state, one request holds a state’s complete evidence for one topic, down to tracts, clinics and ZIP codes. Then we ran the states side by side to test SubQ’s rate limits as well as its context.</p>
        <dl class="hw-stats">
          <div><dt>tokens read by SubQ</dt><dd>${allTok ? tok(allTok) : '…'}</dd></div>
          <div><dt>studies</dt><dd>${nat && lib ? fmt.int(nat.length + st.length) : '…'}<small>${nat ? `${nat.length} national · ${st.length} state` : ''}</small></dd></div>
          <div><dt>states covered</dt><dd>${lib ? lib.states : '…'}</dd></div>
          <div><dt>largest single request</dt><dd>${biggest ? tok(biggest) : '…'}</dd></div>
          <div><dt>records pulled from GeoAmCan</dt><dd>${data.evidence_records ? tok(data.evidence_records) : '…'}</dd></div>
        </dl>
      </section>

      <section class="how-section">
        <div class="wrap">
          <h2>From public records to a finding, in five steps</h2>
          <p class="lead">Every screenshot below is the live app. Click any image to enlarge it.</p>
          <ol class="hw-steps">${steps.map((s, i) => html`<li class=${i % 2 ? 'is-flip' : ''}>
            <div class="hw-step-text"><span class="hw-step-n"><${Icon} name=${s.icon} size=${20} /> Step ${s.n}</span><h3>${s.title}</h3><p>${s.text}</p></div>
            <${Shot} src=${s.img} alt=${s.title} caption=${s.cap} onOpen=${() => setLb({ shots: stepShots, at: i })} />
          </li>`)}</ol>
        </div>
      </section>

      <section class="how-section hw-subq">
        <div class="wrap">
          <h2>SubQ, pushed on two axes at once</h2>
          <div class="hw-axes">
            <div><h3><${Icon} name="layers" size=${18} /> Context</h3>
              <p>A typical retrieval system sends a model a few thousand tokens of excerpts. Our state packages averaged <b>${st.length ? tok((lib.tokens || 0) / st.length) : '…'}</b> tokens and reached <b>${biggest ? tok(biggest) : '…'}</b>. SubQ accepted each in one request and read it end to end; ${big(1e6)} studies were over a million tokens.</p></div>
            <div><h3><${Icon} name="pulse" size=${18} /> Rate limits</h3>
              <p>A token-aware scheduler admits a study only if it fits every published limit at once: requests per minute, input and output tokens per minute, concurrent requests and concurrent input tokens. At peak <b>${peak.inflight || '…'} studies</b> were scheduled side by side. Every 429 was honoured with SubQ’s Retry-After; none was worked around. The limits live in configuration, and the runner also adopts the exact limit SubQ states in a 429.</p></div>
            <div><h3><${Icon} name="info" size=${18} /> What we found</h3>
              <p>SubQ counted each request’s output allowance toward concurrent input on the Start tier, so we capped reservations at 100k. On deadline day our Build tier began enforcing a 1M concurrent-input limit (documented: 10M), so the last studies were narrowed to fit, and each one says so.</p></div>
          </div>
          <a class="text-link" href="/subq-runner">The full story of the state run, with every screenshot and timing <${Icon} name="arrowR" size=${16} /></a>
        </div>
      </section>

      ${gallery.length > 0 && html`<section class="how-section">
        <div class="wrap">
          <h2>State studies, as they ran</h2>
          <p class="lead">Screenshots taken by the app as each state finished. Click to enlarge, or open the study on the live map.</p>
          <div class="hw-gallery">${gallery.map((g, i) => html`<figure class="hw-shot">
            <button type="button" onClick=${() => setLb({ shots: gallery, at: i })} aria-label=${`Enlarge: ${g.caption}`}><img src=${g.thumb} alt=${g.caption} loading="lazy" decoding="async" /></button>
            <figcaption>${g.caption} · <a href=${g.href}>Play on the map</a></figcaption></figure>`)}</div>
        </div>
      </section>`}

      <section class="how-section">
        <div class="wrap stage-demo">
          <div>
            <h2>What happens when you ask</h2>
            <p class="lead">Questions in the chat move through six visible stages. In the workspace this sequence is linked to the map, and the transparency panel lists the datasets, coverage, records and limitations behind the answer.</p>
            <p class="demo-note"><${Icon} name="info" size=${15} /><span>Live: a public question runs this sequence on SubQ Savant with the full national package, or the chosen state’s package in State View. Watch one from the Explore map.</span></p>
          </div>
          <${ResearchProgress} stage=${Math.min(stage, RESEARCH_STAGES.length - 1)} done=${stage >= RESEARCH_STAGES.length} flagged=${flagged} model=${geo.model} geo=${geo.geo} />
        </div>
      </section>
      <section class="how-section">
        <div class="wrap">
          <h2>Limited retrieval versus comprehensive context</h2>
          <p class="lead">Most AI tools answer from a small set of retrieved passages. For geographic questions, that quietly narrows the answer to the places most often written about. Holding the whole country, or a whole state, in context changes what can be found.</p>
          <${ContextComparison} geo=${geo.geo} model=${geo.model} intent="care" />
        </div>
      </section>
      <section class="how-section">
        <div class="wrap">
          <h2>Principles we hold to</h2>
          <ul class="principles">
            <li><strong>Show the evidence</strong><span>Every finding names its datasets, releases and coverage.</span></li>
            <li><strong>State the limits</strong><span>Narrowed scope, missing data and uncertainty are part of the answer, not footnotes.</span></li>
            <li><strong>Correlation is not cause</strong><span>Each discovery is labelled documented, correlation or hypothesis.</span></li>
            <li><strong>Respect communities</strong><span>Needs describe conditions and access, never the worth of a place. Strengths are reported alongside.</span></li>
          </ul>
        </div>
      </section>
      <section class="how-section">
        <div class="wrap">
          <h2>Try a question</h2>
          <p class="lead">Ask anything about American communities, or pick a state in State View, and see the answer on the map.</p>
          <${AskField} size="md" />
        </div>
      </section>
    </main>
    ${lb && html`<${Lightbox} shots=${lb.shots} at=${lb.at} onClose=${() => setLb(null)} />`}
    <${Footer} />
  </div>`;
}
