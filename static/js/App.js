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
import { Saved } from './pages/Saved.js';
import { AuthPage } from './pages/Auth.js';
import { Account } from './pages/Account.js';

const TITLES = { home: 'verybiggis — See America Differently', how: 'How verybiggis works', explore: 'Explore America · verybiggis', care: 'Where America Needs Care · verybiggis', saved: 'Saved research · verybiggis', signin: 'Sign in · verybiggis', signup: 'Create account · verybiggis', forgot: 'Reset your password · verybiggis', reset: 'Choose a new password · verybiggis', account: 'Account settings · verybiggis' };

export function App({ services }) {
  const route = useApp(s => s.route);
  useEffect(() => { document.title = TITLES[route] || 'verybiggis'; document.body.dataset.route = route; }, [route]);
  let view;
  switch (route) {
    case 'explore': view = html`<${Workspace} />`; break;
    case 'care': view = html`<${CareDemo} />`; break;
    case 'how': view = html`<${HowItWorks} />`; break;
    case 'saved': view = html`<${Saved} />`; break;
    case 'signin': case 'signup': case 'forgot': case 'reset': view = html`<${AuthPage} mode=${route} />`; break;
    case 'account': view = html`<${Account} />`; break;
    default: view = html`<${Home} />`;
  }
  return html`<${Services.Provider} value=${services}>
    <a class="skip" href="#main" onClick=${e => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
    ${view}
    <${ModalHost} />
    <${Toasts} />
  </${Services.Provider}>`;
}
