// Site chrome: top navigation, footer, toasts.
import { html, useState, useEffect } from '../../lib/preact.js';
import { Icon, Logo, PoweredBy } from './Icon.js';
import { useApp, app } from '../../state/store.js';

const LINKS = [
  { href: '#explore', label: 'Explore' },
  { href: '#care', label: 'Where America Needs Care' },
  { href: '#how', label: 'How it works' },
  { href: '#saved', label: 'Saved research' },
];

export function TopNav({ overlay }) {
  const user = useApp(s => s.user);
  const route = useApp(s => s.route);
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll(); window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => setOpen(false), [route]);
  return html`<header class=${`topnav ${overlay ? 'is-overlay' : ''} ${scrolled ? 'is-scrolled' : ''} ${open ? 'is-open' : ''}`}>
    <div class="topnav-inner">
      <a class="topnav-brand" href="#home" aria-label="verybiggis home"><${Logo} /></a>
      <nav class="topnav-links" aria-label="Primary">
        ${LINKS.map(l => html`<a href=${l.href} aria-current=${'#' + route === l.href ? 'page' : undefined}>${l.label}</a>`)}
      </nav>
      <div class="topnav-actions">
        ${user.guest
          ? html`<a class="btn btn-quiet btn-sm" href="#signin">Sign in</a><a class="btn btn-primary btn-sm hide-sm" href="#explore">Explore America</a>`
          : html`<a class="avatar" href="#account" aria-label="Account settings">${initials(user.name)}</a>`}
        <button class="icon-btn topnav-menu" aria-label="Menu" aria-expanded=${String(open)} onClick=${() => setOpen(!open)}><${Icon} name=${open ? 'x' : 'menu'} /></button>
      </div>
    </div>
    ${open && html`<nav class="topnav-drawer" aria-label="Mobile">${LINKS.map(l => html`<a href=${l.href}>${l.label}</a>`)}<a href="#account">Account settings</a></nav>`}
  </header>`;
}

export function Footer() {
  return html`<footer class="site-footer">
    <div class="wrap footer-grid">
      <div>
        <${Logo} size=${32} />
        <p class="footer-tag">Very big GIS for everyone.<br />See what’s missing. Imagine what’s possible.</p>
      </div>
      <nav class="footer-links" aria-label="Footer">
        <a href="#explore">Explore America</a><a href="#care">Where America Needs Care</a><a href="#how">How it works</a>
        <a href="#saved">Saved research</a><a href="#signin">Sign in</a><a href="#account">Settings</a>
      </nav>
      <p class="footer-note">Healthcare, economy, housing, energy and environment use public data from GeoAmCan (CDC, HRSA, CMS, BLS, BEA, Census, FHFA, EIA, LBNL, USGS, EPA), analysed by SubQ Savant. Education, community resilience and public investment are still illustrative and labelled as such.</p>
    </div>
    <div class="wrap footer-base">
      <${PoweredBy} variant="footer" />
      <p>© 2026 verybiggis.com</p>
    </div>
  </footer>`;
}

export function Toasts() {
  const t = useApp(s => s.toast);
  if (!t) return null;
  return html`<div class=${`toast is-${t.tone}`} role="status" key=${t.id}>
    <${Icon} name=${t.tone === 'success' ? 'check' : 'info'} size=${18} /><span>${t.message}</span>
    <button class="icon-btn" aria-label="Dismiss" onClick=${() => app.set({ toast: null })}><${Icon} name="x" size=${16} /></button>
  </div>`;
}

export const initials = n => (n || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
