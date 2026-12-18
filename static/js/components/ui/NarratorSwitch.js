// Narrator ON/OFF: reads each study aloud as the replay shows it (recorded voice-overs, served locally).
import { html } from '../../lib/preact.js';
import { useApp } from '../../state/store.js';
import { setNarrator } from '../../services/narrator.js';

export function NarratorSwitch({ compact }) {
  const on = useApp(s => s.narrator);
  const speaking = useApp(s => s.narrating);
  const blocked = useApp(s => s.narrator && s.narratorBlocked);
  return html`<button type="button" class=${`narrator ${on ? 'is-on' : ''} ${speaking ? 'is-speaking' : ''} ${compact ? 'is-compact' : ''} ${blocked ? 'is-blocked' : ''}`}
    role="switch" aria-checked=${String(!!on)} onClick=${() => setNarrator(!on)}
    title=${on ? 'Narrator on: each study is introduced aloud. Click to turn off.' : 'Narrator off: click to hear each study introduced aloud.'}>
    <span class="nr-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M11 5 6 9H3v6h3l5 4V5z" />${on ? html`<path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 6a8.5 8.5 0 0 1 0 12" />` : html`<path d="m16 9 5 6M21 9l-5 6" />`}
      </svg></span>
    ${!compact && html`<span class="nr-label">Narrator</span>`}
    ${!compact && html`<span class="nr-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`}
    ${!compact && html`<span class="nr-state">${blocked ? 'Tap to hear' : on ? 'On' : 'Off'}</span>`}
    <span class="nr-track" aria-hidden="true"><i></i></span>
  </button>`;
}
