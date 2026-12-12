// Authentication screens (demonstration only — production auth arrives in the next phase).
import { html, useCallback, useMemo, useState } from '../lib/preact.js';
import { useServices } from '../state/services.js';
import { app, toast } from '../state/store.js';
import { go } from '../state/router.js';
import { auth } from '../services/auth.js';
import { Icon, Logo, PoweredBy } from '../components/ui/Icon.js';
import { Button, Field, Spinner, DemoNote } from '../components/ui/controls.js';
import { MiniMap, rampColor } from '../components/charts/charts.js';
import { normalized } from '../data/model.js';
import { store as persist } from '../lib/util.js';

const COPY = {
  signin: { title: 'Welcome back', lead: 'Sign in to pick up your research where you left off.' },
  signup: { title: 'Create your account', lead: 'Save research, compare communities and share findings.' },
  forgot: { title: 'Reset your password', lead: 'Enter your email and we’ll send a link to choose a new password.' },
  reset: { title: 'Choose a new password', lead: 'Use at least 10 characters. A short phrase works well.' },
};
const emailOk = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export function AuthPage({ mode }) {
  const { geo } = useServices();
  const [f, setF] = useState({ name: '', email: '', password: '', confirm: '', role: 'Researcher' });
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const set = k => v => { setF({ ...f, [k]: v }); setErr({ ...err, [k]: null }); };
  const c = COPY[mode];

  const submit = async e => {
    e.preventDefault();
    const er = {};
    if (mode !== 'reset' && !emailOk(f.email)) er.email = 'Enter a valid email address.';
    if (mode === 'signup' && !f.name.trim()) er.name = 'Tell us what to call you.';
    if ((mode === 'signin' || mode === 'signup' || mode === 'reset') && f.password.length < (mode === 'signin' ? 1 : 10)) er.password = mode === 'signin' ? 'Enter your password.' : 'Use at least 10 characters.';
    if (mode === 'reset' && f.confirm !== f.password) er.confirm = 'Passwords don’t match.';
    setErr(er); if (Object.keys(er).length) return;
    setBusy(true);
    try {
      if (mode === 'signin' || mode === 'signup') {
        const user = await (mode === 'signin' ? auth.signIn(f) : auth.signUp(f));
        app.set({ user }); persist.set('user', user);
        toast(mode === 'signin' ? `Signed in as ${user.name} (demo)` : 'Account created (demo)', 'success');
        go('explore');
      } else {
        await (mode === 'forgot' ? auth.forgot(f) : auth.reset(f));
        setDone(true);
      }
    } catch (ex) { setErr({ form: ex.message }); } finally { setBusy(false); }
  };

  const strength = Math.min(4, [/.{10,}/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(r => r.test(f.password)).length);
  const colorFor = useCallback(fips => { const x = geo.model.byFips.get(fips); return x ? rampColor('tide', normalized(geo.model, x, 'density', 2024) * 0.9, 0.95) : '#0c1829'; }, []);

  return html`<div class="auth">
    <div class="auth-form-side">
      <a href="#home" aria-label="verybiggis home"><${Logo} /></a>
      <main class="auth-card" id="main" tabindex="-1">
        <h1>${c.title}</h1>
        <p class="lead">${c.lead}</p>
        ${done ? html`<div class="auth-done" role="status"><${Icon} name="check" size=${20} /><div>
            <strong>${mode === 'forgot' ? 'Check your email' : 'Password updated'}</strong>
            <p>${mode === 'forgot' ? `If an account exists for ${f.email}, a reset link is on its way.` : 'You can now sign in with your new password.'}</p>
            <p class="tp-small">Demonstration — no email is sent.</p>
          </div></div>
          <a class="btn btn-primary" href=${mode === 'forgot' ? '#reset' : '#signin'}>${mode === 'forgot' ? 'Continue to reset (demo)' : 'Back to sign in'}</a>`
        : html`<form onSubmit=${submit} novalidate>
          ${mode === 'signup' && html`<${Field} id="name" label="Name" value=${f.name} onInput=${set('name')} autocomplete="name" error=${err.name} />`}
          ${mode !== 'reset' && html`<${Field} id="email" label="Email" type="email" value=${f.email} onInput=${set('email')} autocomplete="email" error=${err.email} />`}
          ${mode === 'signup' && html`<div class="field"><label for="role">I’m exploring as a</label>
            <select id="role" value=${f.role} onChange=${e => set('role')(e.currentTarget.value)}>
              ${['Journalist', 'Teacher', 'Nonprofit leader', 'Healthcare researcher', 'Public official', 'Researcher', 'Curious citizen'].map(r => html`<option selected=${r === f.role}>${r}</option>`)}
            </select></div>`}
          ${mode !== 'forgot' && html`<${Field} id="password" label=${mode === 'reset' ? 'New password' : 'Password'} type="password" value=${f.password} onInput=${set('password')}
            autocomplete=${mode === 'signin' ? 'current-password' : 'new-password'} error=${err.password} hint=${mode !== 'signin' ? 'At least 10 characters' : undefined} />`}
          ${(mode === 'signup' || mode === 'reset') && f.password && html`<div class="pw-meter" aria-label=${`Password strength ${strength} of 4`}><span style=${`width:${(strength / 4) * 100}%;background:${['#e9867a', '#e9867a', '#f2b045', '#5fdcd3', '#5fdcd3'][strength]}`}></span></div>`}
          ${mode === 'reset' && html`<${Field} id="confirm" label="Confirm new password" type="password" value=${f.confirm} onInput=${set('confirm')} autocomplete="new-password" error=${err.confirm} />`}
          ${mode === 'signin' && html`<a class="auth-alt" href="#forgot">Forgot your password?</a>`}
          ${err.form && html`<p class="field-msg" style="color:var(--rose-400)">${err.form}</p>`}
          <${Button} type="submit" kind="primary" size="lg" class="btn-block" disabled=${busy}>${busy ? html`<${Spinner} />` : { signin: 'Sign in', signup: 'Create account', forgot: 'Send reset link', reset: 'Update password' }[mode]}</${Button}>
        </form>`}
        ${(mode === 'signin' || mode === 'signup') && html`
          <p class="auth-alt">${mode === 'signin' ? html`New to verybiggis? <a href="#signup">Create an account</a>` : html`Already have an account? <a href="#signin">Sign in</a>`}</p>
          <div class="auth-divider">or</div>
          <a class="auth-guest" href="#explore"><${Icon} name="compass" size=${22} /><span><strong>Explore as a guest</strong><small>No account needed for demonstrations</small></span><${Icon} name="arrowR" size=${18} /></a>`}
        <${DemoNote}>Demonstration screens. Production sign-in is connected in the next phase; nothing you enter leaves this browser.</${DemoNote}>
      </main>
    </div>
    <aside class="auth-art" aria-hidden="true">
      <${MiniMap} geo=${geo.geo} colorFor=${colorFor} height=${560} outline=${false} />
      <p class="auth-quote">Very big GIS.<br /><em>Small, human questions.</em></p>
      <p class="small">Population density, illustrative data</p>
      <div class="auth-pb"><${PoweredBy} variant="glass" /></div>
    </aside>
  </div>`;
}
