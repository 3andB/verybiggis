// Application shell: routes views and hosts global overlays.
import { html, useEffect } from './lib/preact.js';
import { Services } from './state/services.js';
import { useApp } from './state/store.js';
import { Toasts } from './components/ui/chrome.js';
import { ModalHost } from './components/research/ModalHost.js';
import { Home } from './pages/Home.js';
import { HowItWorks } from './pages/HowItWorks.js';
import { Workspace } from './pages/Workspace.js';
import { CareDemo } from './pages/CareDemo.js';
import { Library } from './pages/Library.js';
import { Discoveries } from './pages/Discoveries.js';

const TITLES = { home: 'verybiggis — See America Differently', how: 'How verybiggis works', explore: 'Explore America · verybiggis', care: 'Where America Needs Care · verybiggis', library: 'Analysis library · verybiggis', discoveries: 'Best discoveries · verybiggis' };

export function App({ services }) {
  const route = useApp(s => s.route);
  useEffect(() => { document.title = TITLES[route] || 'verybiggis'; document.body.dataset.route = route; }, [route]);
  let view;
  switch (route) {
    case 'explore': view = html`<${Workspace} />`; break;
    case 'care': view = html`<${CareDemo} />`; break;
    case 'how': view = html`<${HowItWorks} />`; break;
    case 'library': view = html`<${Library} />`; break;
    case 'discoveries': view = html`<${Discoveries} />`; break;
    default: view = html`<${Home} />`;
  }
  return html`<${Services.Provider} value=${services}>
    <a class="skip" href="#main" onClick=${e => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
    ${view}
    <${ModalHost} />
    <${Toasts} />
  </${Services.Provider}>`;
}
