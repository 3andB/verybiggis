// How it works: data + long-context reasoning, research sequence, conventional vs long context.
import { html, useEffect, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Icon, PoweredBy } from '../components/ui/Icon.js';
import { ResearchProgress } from '../components/research/ResearchProgress.js';
import { ContextComparison } from '../components/research/Transparency.js';
import { RESEARCH_STAGES, buildResponse } from '../data/research.js';
import { AskField } from './Home.js';

export function HowItWorks() {
  const { geo } = useServices();
  const [stage, setStage] = useState(0);
  const [flagged] = useState(() => buildResponse(geo.model, 'Where does America need more healthcare?').flagged);
  useEffect(() => {
    const t = setInterval(() => setStage(s => (s >= RESEARCH_STAGES.length + 1 ? 0 : s + 1)), 1500);
    return () => clearInterval(t);
  }, []);
  const steps = [
    { icon: 'database', title: 'GeoAmCan assembles the evidence', text: 'Billions of public geographic records — census, health workforce, facilities, roads, broadband, risk, investment — aligned to the same counties and neighborhoods, with each dataset’s vintage kept.' },
    { icon: 'layers', title: 'SubQ Savant reads it whole', text: 'Long-context reasoning places every relevant county and dataset in a single context, so relationships across places and measures can be compared directly instead of guessed from excerpts.' },
    { icon: 'target', title: 'verybiggis shows the answer', text: 'Findings return as structured results: summaries, map layers, comparisons, evidence and stated limitations, each connected to locations you can open and check.' },
  ];
  return html`<div class="page how-page">
    <${TopNav} />
    <main id="main" tabindex="-1">
      <section class="page-hero wrap">
        <${PoweredBy} variant="glass" />
        <h1>A question about America deserves the whole map, not a few snippets.</h1>
        <p class="lead">verybiggis pairs GeoAmCan’s comprehensive geographic data with SubQ Savant’s long-context reasoning. The result is analysis that considers every community at once, and shows its work.</p>
      </section>
      <section class="paper-band">
        <div class="wrap">
          <ol class="pipeline">${steps.map(s => html`<li><span class="step-icon"><${Icon} name=${s.icon} size=${22} /></span><h3>${s.title}</h3><p>${s.text}</p></li>`)}</ol>
        </div>
      </section>
      <section class="how-section">
        <div class="wrap stage-demo">
          <div>
            <h2>What happens when you ask</h2>
            <p class="lead">Each question moves through six visible stages. In the workspace this sequence is linked to the map, and the transparency panel lists the datasets, coverage, records and limitations behind the answer.</p>
            <p class="demo-note"><${Icon} name="info" size=${15} /><span>Live: every public question runs this sequence on SubQ Savant with the full ~3M-token GeoAmCan package. Watch one from the Explore map.</span></p>
          </div>
          <${ResearchProgress} stage=${Math.min(stage, RESEARCH_STAGES.length - 1)} done=${stage >= RESEARCH_STAGES.length} flagged=${flagged} model=${geo.model} geo=${geo.geo} />
        </div>
      </section>
      <section class="how-section">
        <div class="wrap">
          <h2>Limited retrieval versus comprehensive context</h2>
          <p class="lead">Most AI tools answer from a small set of retrieved passages. For geographic questions, that quietly narrows the answer to the places most often written about. Holding the whole country in context changes what can be found.</p>
          <${ContextComparison} geo=${geo.geo} model=${geo.model} intent="care" />
        </div>
      </section>
      <section class="how-section">
        <div class="wrap">
          <h2>Principles we hold to</h2>
          <ul class="principles">
            <li><strong>Show the evidence</strong><span>Every finding names its datasets, vintages and coverage.</span></li>
            <li><strong>State the limits</strong><span>Uncertainty and gaps are part of the answer, not footnotes.</span></li>
            <li><strong>Respect communities</strong><span>Needs describe conditions and access, never the worth of a place. Strengths are reported alongside.</span></li>
            <li><strong>Label what is modeled</strong><span>Projections, scenarios and demonstration data are always marked as such.</span></li>
          </ul>
        </div>
      </section>
      <section class="how-section">
        <div class="wrap">
          <h2>Try a question</h2>
          <p class="lead">Ask anything about American communities and see the answer on the map.</p>
          <${AskField} size="md" />
        </div>
      </section>
    </main>
    <${Footer} />
  </div>`;
}
