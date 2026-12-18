// A searchable picker that stays put. The list is rendered into its own layer on <body>, positioned once when
// it opens and frozen while open, so re-renders of the sidebar (map frames, polls, live strips) can't move,
// relabel or rebuild it under the pointer. One click opens; one click picks. Keyboard: ↑ ↓ Enter Esc, type to filter.
import { html, render, useEffect, useRef, useState } from '../../lib/preact.js';

function Popover({ items, value, rect, searchLabel, onPick, onClose }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(-1);
  const input = useRef(), list = useRef();
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const shown = q ? items.filter(x => norm(`${x.label} ${x.hint || ''} ${x.group || ''}`).includes(norm(q))) : items;
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    const i = items.findIndex(x => String(x.value) === String(value));
    if (i >= 0) { setActive(i); list.current?.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: 'center' }); }
  }, []);
  useEffect(() => { list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const key = e => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(shown.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const x = shown[Math.max(0, active)]; if (x) onPick(x); }
  };
  // Below the button if it fits, else above; never off-screen.
  const vh = window.innerHeight, w = Math.max(rect.width, 280);
  const below = vh - rect.bottom - 12, above = rect.top - 12;
  const up = below < 260 && above > below;
  const maxH = Math.min(Math.round(vh * 0.6), up ? above : below);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8));
  const style = `left:${left}px;width:${w}px;max-height:${maxH}px;` + (up ? `bottom:${vh - rect.top + 6}px` : `top:${rect.bottom + 6}px`);
  let lastGroup = null;
  return html`<div class="picker-pop" style=${style} onKeyDown=${key}>
    <input ref=${input} class="picker-search" type="search" placeholder=${searchLabel} aria-label=${searchLabel}
      value=${q} onInput=${e => { setQ(e.currentTarget.value); setActive(0); }} />
    <ul ref=${list} class="picker-list thin-scroll" role="listbox">
      ${shown.length ? shown.map((x, i) => {
        const head = x.group && x.group !== lastGroup ? (lastGroup = x.group) : null;
        return html`${head && html`<li class="picker-group" role="presentation">${head}</li>`}
          <li data-i=${i} role="option" aria-selected=${String(String(x.value) === String(value))}
            class=${`picker-opt ${i === active ? 'is-active' : ''} ${String(x.value) === String(value) ? 'is-on' : ''}`}
            onMouseEnter=${() => setActive(i)} onClick=${() => onPick(x)}>
            <span class="picker-label">${x.label}</span>${x.badge && html`<span class="picker-badge">${x.badge}</span>`}
          </li>`;
      }) : html`<li class="picker-empty">No match</li>`}
    </ul>
  </div>`;
}

export function Picker({ items, value, buttonText, searchLabel = 'Search…', onPick, title, className = '' }) {
  const btn = useRef();
  const layer = useRef(null);
  const [open, setOpen] = useState(false);
  const close = (refocus) => {
    if (layer.current) { render(null, layer.current); layer.current.remove(); layer.current = null; }
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const show = () => {
    if (layer.current) return close(false);
    const el = document.createElement('div');
    el.className = 'picker-layer';
    document.body.appendChild(el);
    layer.current = el;
    const snapshot = items.slice();   // frozen while open
    render(html`<${Popover} items=${snapshot} value=${value} rect=${btn.current.getBoundingClientRect()} searchLabel=${searchLabel}
      onPick=${x => { close(true); onPick(x); }} onClose=${close} />`, el);
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const outside = e => { if (layer.current && !layer.current.contains(e.target) && !btn.current.contains(e.target)) close(false); };
    const away = () => close(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', away);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', away); };
  }, [open]);
  useEffect(() => () => close(false), []);
  return html`<button ref=${btn} type="button" class=${`picker-btn ${open ? 'is-open' : ''} ${className}`} title=${title}
    aria-haspopup="listbox" aria-expanded=${String(open)} onClick=${show}
    onKeyDown=${e => { if ((e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') && !open) { e.preventDefault(); show(); } }}>
    <span class="picker-text">${buttonText}</span>
  </button>`;
}
