// Basic account settings + preferences.
import { html, useState } from '../lib/preact.js';
import { useApp, app, toast } from '../state/store.js';
import { go } from '../state/router.js';
import { auth } from '../services/auth.js';
import { TopNav, Footer } from '../components/ui/chrome.js';
import { Button, Field, Toggle, DemoNote } from '../components/ui/controls.js';
import { TOPICS } from '../data/topics.js';
import { store as persist } from '../lib/util.js';

export function Account() {
  const user = useApp(s => s.user);
  const prefs = useApp(s => s.prefs);
  const [f, setF] = useState({ name: user.guest ? '' : user.name, email: user.email || '', role: user.role || 'Curious citizen' });
  const [busy, setBusy] = useState(false);
  const saveProfile = async e => {
    e.preventDefault(); setBusy(true);
    const next = { ...user, ...(await auth.updateAccount(f)), guest: !f.email };
    app.set({ user: next }); persist.set('user', next); setBusy(false);
    toast('Profile saved (demo)', 'success');
  };
  const setPref = (k, v) => {
    const next = { ...prefs, [k]: v }; app.set({ prefs: next }); persist.set('prefs', next);
    if (k === 'reducedMotion') { if (v) document.documentElement.dataset.motion = 'reduced'; else delete document.documentElement.dataset.motion; }
  };
  const signOut = () => {
    const guest = { name: 'Guest explorer', email: '', role: 'Curious citizen', guest: true };
    app.set({ user: guest }); persist.set('user', guest); toast('Signed out'); go('home');
  };
  const clearData = () => { app.set({ saved: null, conversation: [] }); persist.set('saved', null); persist.set('care', null); toast('Local research data cleared'); };
  return html`<div class="page">
    <${TopNav} />
    <main id="main" tabindex="-1" class="wrap">
      <section class="page-hero"><h1>Account settings</h1><p class="lead">${user.guest ? 'You’re exploring as a guest. Add your details to personalize the demonstration.' : `Signed in as ${user.name}.`}</p></section>
      <div class="account-grid">
        <nav class="account-nav" aria-label="Settings sections"><a href="#account" onClick=${e => { e.preventDefault(); document.getElementById('sec-profile').scrollIntoView(); }}>Profile</a><a href="#account" onClick=${e => { e.preventDefault(); document.getElementById('sec-prefs').scrollIntoView(); }}>Preferences</a><a href="#account" onClick=${e => { e.preventDefault(); document.getElementById('sec-data').scrollIntoView(); }}>Data and privacy</a></nav>
        <div>
          <form class="account-sec" id="sec-profile" onSubmit=${saveProfile}>
            <h2>Profile</h2>
            <${Field} id="acc-name" label="Name" value=${f.name} onInput=${v => setF({ ...f, name: v })} autocomplete="name" />
            <${Field} id="acc-email" label="Email" type="email" value=${f.email} onInput=${v => setF({ ...f, email: v })} autocomplete="email" />
            <div class="field"><label for="acc-role">Role</label><select id="acc-role" onChange=${e => setF({ ...f, role: e.currentTarget.value })}>
              ${['Journalist', 'Teacher', 'Nonprofit leader', 'Healthcare researcher', 'Public official', 'Researcher', 'Curious citizen'].map(r => html`<option selected=${r === f.role}>${r}</option>`)}</select></div>
            <div><${Button} type="submit" disabled=${busy}>${busy ? 'Saving…' : 'Save profile'}</${Button}></div>
          </form>
          <section class="account-sec" id="sec-prefs">
            <h2>Preferences</h2>
            <${Toggle} id="pref-motion" label="Reduce motion and map animation" checked=${prefs.reducedMotion} onChange=${v => setPref('reducedMotion', v)} />
            <div class="field"><label for="pref-topic">Start the workspace on</label><select id="pref-topic" onChange=${e => setPref('defaultTopic', e.currentTarget.value)}>
              ${TOPICS.map(t => html`<option value=${t.id} selected=${t.id === prefs.defaultTopic}>${t.name}</option>`)}</select></div>
          </section>
          <section class="account-sec" id="sec-data">
            <h2>Data and privacy</h2>
            <p>During the demonstration, saved research and settings are stored only in this browser. Nothing is sent to a server.</p>
            <div style="display:flex;gap:10px;flex-wrap:wrap"><${Button} kind="ghost" onClick=${clearData}>Clear local research data</${Button}>${!user.guest && html`<${Button} kind="ghost" icon="logout" onClick=${signOut}>Sign out</${Button}>`}</div>
            <${DemoNote}>Production accounts, password changes and data export are implemented with the Flask backend.</${DemoNote}>
          </section>
        </div>
      </div>
    </main>
    <${Footer} />
  </div>`;
}
