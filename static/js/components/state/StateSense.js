// State View: the "locating you" pop-up. A radar sweep while the browser finds the visitor's state,
// then the state's name lands in gold as the camera flies in. Location never leaves the browser.
import { html, useEffect, useState } from '../../lib/preact.js';
import { useApp, app } from '../../state/store.js';
import { STATES } from '../../data/geography.js';

export function StateSense() {
  const sensing = useApp(s => s.stateSensing);
  const found = useApp(s => s.stateSensed);   // {fips, how: 'location'|'timezone'} | {fips: null}
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (sensing) { setGone(false); return; }
    if (!found) return;
    const t1 = setTimeout(() => setGone(true), found.fips ? 2600 : 2200);
    const t2 = setTimeout(() => app.set({ stateSensed: null }), found.fips ? 3200 : 2800);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [sensing, found]);
  if (!sensing && !found) return null;
  const name = found?.fips ? STATES[found.fips][0] : null;
  return html`<div class=${`state-sense ${gone ? 'is-gone' : ''} ${name ? 'is-found' : sensing ? 'is-scanning' : 'is-miss'}`} role="status" aria-live="polite">
    <div class="ss-radar" aria-hidden="true">
      <i class="ss-ring r1"></i><i class="ss-ring r2"></i><i class="ss-ring r3"></i>
      <i class="ss-sweep"></i><i class="ss-dot"></i>
    </div>
    <div class="ss-text">
      ${sensing ? html`<p class="ss-kicker">State View</p><p class="ss-title">Locating your state<span class="ss-dots"><i>.</i><i>.</i><i>.</i></span></p>
          <p class="ss-sub">Your location stays in this browser.</p>`
        : name ? html`<p class="ss-kicker">${found.how === 'timezone' ? 'Your time zone says' : 'Found you'}</p><p class="ss-title ss-name">${name}</p>
          <p class="ss-sub">Flying in · pick any state from the list</p>`
        : html`<p class="ss-kicker">State View</p><p class="ss-title">Pick a state</p><p class="ss-sub">Choose one from the list, or click it on the map.</p>`}
    </div>
  </div>`;
}
