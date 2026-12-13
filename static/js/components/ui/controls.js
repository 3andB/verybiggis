// Reusable UI primitives.
import { html, useEffect, useRef } from '../../lib/preact.js';
import { Icon } from './Icon.js';
import { DEMO_NOTICE } from '../../data/model.js';

export function Button({ kind = 'primary', size = 'md', icon, iconRight, children, class: cls = '', ...rest }) {
  return html`<button class=${`btn btn-${kind} btn-${size} ${cls}`} type=${rest.type || 'button'} ...${rest}>
    ${icon && html`<${Icon} name=${icon} size=${size === 'sm' ? 16 : 18} />`}
    ${children && html`<span>${children}</span>`}
    ${iconRight && html`<${Icon} name=${iconRight} size=${size === 'sm' ? 16 : 18} />`}
  </button>`;
}

export function IconButton({ icon, label, active, class: cls = '', size = 20, ...rest }) {
  return html`<button type="button" class=${`icon-btn ${active ? 'is-active' : ''} ${cls}`} aria-label=${label} title=${label} aria-pressed=${active == null ? undefined : String(!!active)} ...${rest}>
    <${Icon} name=${icon} size=${size} />
  </button>`;
}

export function Slider({ id, label, value, min, max, step = 1, onInput, format = v => v, hint, compact }) {
  const pct = ((value - min) / (max - min)) * 100;
  return html`<div class=${`slider ${compact ? 'is-compact' : ''}`}>
    <div class="slider-head">
      <label for=${id}>${label}</label>
      <output for=${id}>${format(value)}</output>
    </div>
    <input id=${id} type="range" min=${min} max=${max} step=${step} value=${value}
      style=${`--pct:${pct}%`} onInput=${e => onInput(+e.currentTarget.value)} />
    ${hint && html`<p class="slider-hint">${hint}</p>`}
  </div>`;
}

export function Toggle({ id, label, checked, onChange, icon, swatch }) {
  return html`<label class="toggle" for=${id}>
    <span class="toggle-label">
      ${icon && html`<${Icon} name=${icon} size=${18} />`}
      ${swatch && html`<i class="swatch" style=${`background:${swatch}`}></i>`}
      ${label}
    </span>
    <input id=${id} type="checkbox" role="switch" checked=${checked} onChange=${e => onChange(e.currentTarget.checked)} />
    <span class="toggle-track" aria-hidden="true"><span></span></span>
  </label>`;
}

export function Segmented({ options, value, onChange, label, size }) {
  return html`<div class=${`segmented ${size === 'sm' ? 'is-sm' : ''}`} role="radiogroup" aria-label=${label}>
    ${options.map(o => html`<button type="button" role="radio" aria-checked=${String(o.value === value)}
      class=${o.value === value ? 'is-on' : ''} onClick=${() => onChange(o.value)}>${o.icon && html`<${Icon} name=${o.icon} size=${16} />`}${o.label}</button>`)}
  </div>`;
}

export function Field({ id, label, type = 'text', value, onInput, placeholder, autocomplete, error, hint, required }) {
  return html`<div class=${`field ${error ? 'has-error' : ''}`}>
    <label for=${id}>${label}</label>
    <input id=${id} type=${type} value=${value} placeholder=${placeholder} autocomplete=${autocomplete} required=${required}
      aria-invalid=${error ? 'true' : undefined} aria-describedby=${error || hint ? id + '-msg' : undefined}
      onInput=${e => onInput(e.currentTarget.value)} />
    ${(error || hint) && html`<p id=${id + '-msg'} class="field-msg">${error || hint}</p>`}
  </div>`;
}

export function DemoNote({ children, class: cls = '' }) {
  return html`<p class=${`demo-note ${cls}`}><${Icon} name="info" size=${15} /> <span>${children || DEMO_NOTICE}</span></p>`;
}

export function Modal({ title, onClose, children, wide, xl, footer }) {
  const ref = useRef();
  useEffect(() => {
    const prev = document.activeElement;
    ref.current?.querySelector('button, [href], input, select, textarea')?.focus();
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, []);
  return html`<div class="modal-scrim" onClick=${e => e.target === e.currentTarget && onClose()}>
    <div class=${`modal ${wide ? 'is-wide' : ''} ${xl ? 'is-xl' : ''}`} role="dialog" aria-modal="true" aria-label=${title} ref=${ref}>
      <header class="modal-head"><h2>${title}</h2><${IconButton} icon="x" label="Close" onClick=${onClose} /></header>
      <div class="modal-body thin-scroll">${children}</div>
      ${footer && html`<footer class="modal-foot">${footer}</footer>`}
    </div>
  </div>`;
}

export function Spinner({ size = 18 }) {
  return html`<span class="spinner" style=${`width:${size}px;height:${size}px`} aria-hidden="true"></span>`;
}
