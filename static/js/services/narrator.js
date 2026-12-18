// Narrator: plays the recorded voice-over for whichever study the replay is showing.
// Follows the store: a new study starts its narration, pausing the replay pauses it, switching off stops it.
// On by default; browsers hold sound until the visitor's first click or tap, which then starts it.
import { app } from '../state/store.js';

const audio = typeof Audio !== 'undefined' ? new Audio() : null;
const meta = new Map();   // key -> {url, script, seconds} | null (no narration recorded)
let current = null;       // the study the replay is showing
let srcKey = null;        // the study whose clip is loaded in the player
let finished = false;     // that clip has played to the end
let pending = null;       // a lookup in progress (key)
// Each recording plays once per page load (by its file, so one clip can never play under two keys).
// In memory only: a reload or a new visit narrates again from the start.
const played = new Set();
const fileOf = url => (url || '').split('?')[0];

export function narrationKey(resp) {
  if (!resp) return null;
  if (resp.state && resp.category) return `state/${resp.state}-${resp.category}`;
  const id = resp.job_id ?? resp.id;
  return id ? `national/${id}` : null;
}

async function lookup(key) {
  if (meta.has(key)) return meta.get(key);
  let m = null;
  try { const r = await fetch(`/api/narration/${key}`); if (r.ok) m = await r.json(); } catch { /* offline: stay silent */ }
  meta.set(key, m);
  return m;
}

function setSpeaking(v) { if (app.get().narrating !== v) app.set({ narrating: v }); }
function setBlocked(v) { if (!!app.get().narratorBlocked !== v) app.set({ narratorBlocked: v }); }

// Some browsers reject a blocked play(), others leave it pending: either way, if it hasn't started within
// 1.5 s, show "Tap to hear" and start on the first touch.
function tryPlay() {
  let started = false;
  audio.play().then(() => { started = true; setBlocked(false); }).catch(() => { setSpeaking(false); setBlocked(true); armUnlock(); });
  setTimeout(() => {
    if (started || app.get().narrating || audio.paused) return;
    if (navigator.userActivation?.hasBeenActive) { audio.pause(); audio.play().catch(() => {}); return; }   // already touched: just retry
    setBlocked(true); armUnlock();
  }, 1500);
}

async function start(key) {
  current = key;
  if (srcKey === key || pending === key) return;          // already loaded or loading: never restart a clip
  audio.pause();
  pending = key;
  const m = await lookup(key);
  if (pending === key) pending = null;
  if (current !== key) return;                            // the study changed while we were looking it up
  if (!m || played.has(fileOf(m.url))) {                  // nothing recorded, or already heard this visit
    srcKey = key; finished = true; audio.removeAttribute('src'); setSpeaking(false); return;
  }
  audio.src = m.url; srcKey = key; finished = false;
  if (app.get().story?.playing) tryPlay();
}

// Browsers hold sound until the visitor first touches the page: start on that first touch.
let armed = false;
function armUnlock() {
  if (armed) return;
  armed = true;
  const go = () => {
    ['pointerdown', 'keydown', 'touchstart'].forEach(t => window.removeEventListener(t, go, true));
    armed = false;
    setBlocked(false);
    const s = app.get();
    if (s.narrator && audio.getAttribute('src') && !finished && !atEnd()) { audio.pause(); audio.play().catch(() => {}); }
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach(t => window.addEventListener(t, go, true));
}

const atEnd = () => audio.ended || (audio.duration > 0 && audio.currentTime >= audio.duration - 0.4);

function sync(s) {
  if (!audio) return;
  if (!finished && audio.getAttribute('src') && atEnd()) finished = true;   // never replay a clip from its end
  const key = s.narrator ? narrationKey(s.story?.resp) : null;
  if (!s.narrator || !key) { if (!audio.paused) audio.pause(); setSpeaking(false); return; }
  if (key !== current) { start(key); return; }
  if (srcKey !== key) return;                              // still loading
  const playing = !!s.story?.playing;
  if (!playing && !audio.paused) audio.pause();
  else if (playing && audio.paused && !finished && audio.getAttribute('src') && !armed) tryPlay();
}

if (audio) {
  audio.preload = 'auto';
  audio.addEventListener('playing', () => { setSpeaking(true); setBlocked(false); played.add(fileOf(audio.src)); });
  audio.addEventListener('pause', () => setSpeaking(false));
  audio.addEventListener('ended', () => { finished = true; setSpeaking(false); });
  app.subscribe(sync);
  sync(app.get());
}

export function setNarrator(on) {
  try { localStorage.setItem('vbg.narrator', on ? '1' : '0'); } catch { /* private mode */ }
  if (!on && audio) audio.pause();
  app.set({ narrator: on });
  if (on && audio) setBlocked(false);                      // the click itself unlocks audio; sync() resumes
}

// For the switch's caption: the script of what is (or would be) narrated.
export function currentScript() { return current && meta.get(current)?.script; }
