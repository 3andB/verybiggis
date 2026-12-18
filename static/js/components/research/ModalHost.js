// Renders the active global modal (evidence, export, share, compare).
import { html, useState } from '../../lib/preact.js';
import { useApp, closeModal, toast } from '../../state/store.js';
import { useServices } from '../../state/services.js';
import { Modal, Button } from '../ui/controls.js';
import { TransparencyPanel, ContextComparison } from './Transparency.js';
import { CompareView } from '../profile/Compare.js';
import { SubQShowcase, FactsView } from './SubQShowcase.js';
import { StateSubQ } from '../state/StateSubQ.js';
import { STATES } from '../../data/geography.js';
import { reportMarkdown } from '../../state/actions.js';
import { copyText } from '../../lib/util.js';

function CopyBlock({ text, label }) {
  const [done, setDone] = useState(false);
  const copy = async () => { const ok = await copyText(text); setDone(ok); toast(ok ? `${label} copied` : 'Copy was blocked — select the text and copy it manually', ok ? 'success' : 'info'); };
  return html`<div class="copy-block">
    <div class="copy-bar"><span>${label}</span><${Button} kind="ghost" size="sm" icon=${done ? 'check' : 'copy'} onClick=${copy}>${done ? 'Copied' : 'Copy'}</${Button}></div>
    <pre class="thin-scroll" tabindex="0">${text}</pre>
  </div>`;
}

export function ModalHost() {
  const modal = useApp(s => s.modal);
  const { geo } = useServices();
  if (!modal) return null;
  const { kind, data } = modal;
  if (kind === 'evidence') return html`<${Modal} title="Evidence and research transparency" onClose=${closeModal} wide>
    <${TransparencyPanel} r=${data} />
    <h3 class="tp-h">Why comprehensive context matters</h3>
    <${ContextComparison} geo=${geo.geo} model=${geo.model} intent=${data.intent} />
  </${Modal}>`;
  if (kind === 'export') return html`<${Modal} title="Export report" onClose=${closeModal} wide>
    <p class="modal-lead">A formatted report in Markdown, ready to paste into a document, email or newsroom CMS.</p>
    <${CopyBlock} text=${reportMarkdown(data)} label="Report (Markdown)" />
  </${Modal}>`;
  if (kind === 'share') {
    const link = location.href.split('#')[0] + '#explore';
    const text = `${data.title}\n\n${data.summary}\n\nExplore it in verybiggis: ${link}\n(Demonstration with illustrative data.)`;
    return html`<${Modal} title="Share findings" onClose=${closeModal}>
      <p class="modal-lead">Copy a short summary with a link back to the map.</p>
      <${CopyBlock} text=${text} label="Summary and link" />
    </${Modal}>`;
  }
  if (kind === 'subq') return html`<${Modal} title="SubQ Savant · public analyses" onClose=${closeModal} xl>
    <${SubQShowcase} tab=${data?.tab} id=${data?.id} />
  </${Modal}>`;
  if (kind === 'stateSubq') return html`<${Modal} title=${`SubQ Savant · ${STATES[data.fips][0]} State Intelligence Studies`} onClose=${closeModal} xl>
    <${StateSubQ} fips=${data.fips} sid=${data.sid} />
  </${Modal}>`;
  if (kind === 'facts') return html`<${Modal} title="Stand-out facts" onClose=${closeModal} xl>
    <${FactsView} />
  </${Modal}>`;
  if (kind === 'compare') return html`<${Modal} title="Compare communities" onClose=${closeModal} wide>
    <${CompareView} a=${data.a} b=${data.b} />
  </${Modal}>`;
  return null;
}
