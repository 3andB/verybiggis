// Narrator: plays the recorded voice-over for whichever study the replay is showing.
// Follows the store: a new study starts its narration, pausing the replay pauses it, switching off stops it.
// On by default; browsers hold sound until the visitor's first click or tap, which then starts it.
import { app } from '../state/store.js';

const audio = typeof Audio !== 'undefined' ? new Audio() : null;
const meta = new Map();   // key -> {url, script, seconds} | null (no narration recorded)
let current = null, finished = false, srcKey = null;   // srcKey: the study whose audio is loaded
// Each study is narrated once per visit: when the replay loops back to it, it plays silently.
const played = new Set((() => { try { return JSON.parse(sessionStorage.getItem('vbg.narrated') || '[]'); } catch { return []; } })());
function markPlayed(key) {
  if (!key || played.has(key)) return;
  played.add(key);
  try { sessionStorage.setItem('vbg.narrated', JSON.stringify([...played])); } catch { /* private mode */ }
}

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

async function start(key) {
  current = key; finished = false;
  audio.pause();
  if (played.has(key)) { finished = true; audio.removeAttribute('src'); setSpeaking(false); return; }
  const m = key && await lookup(key);
  if (current !== key) return;               // the study changed while we were looking it up
  if (!m) { audio.removeAttribute('src'); srcKey = null; setSpeaking(false); return; }
  audio.src = m.url; srcKey = key;
  try { await audio.play(); } catch { setSpeaking(false); armUnlock(); }
}

// On by default, but browsers hold sound until the visitor first touches the page: start on that first touch.
let armed = false;
function armUnlock() {
  if (armed) return;
  armed = true;
  const go = () => {
    ['pointerdown', 'keydown', 'touchstart'].forEach(t => window.removeEventListener(t, go, true));
    armed = false;
    const s = app.get();
    if (s.narrator && audio.src && audio.paused && !finished && s.story?.playing) audio.play().catch(() => {});
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach(t => window.addEventListener(t, go, true));
}

function sync(s) {
  if (!audio) return;
  const key = s.narrator ? narrationKey(s.story?.resp) : null;
  if (!s.narrator || !key) { if (!audio.paused) audio.pause(); if (!s.narrator) current = null; setSpeaking(false); return; }
  if (key !== current) { start(key); return; }
  const playing = !!s.story?.playing;
  if (!playing && !audio.paused) audio.pause();
  else if (playing && audio.paused && !finished && audio.src) audio.play().catch(armUnlock);
}

if (audio) {
  audio.preload = 'auto';
  audio.addEventListener('playing', () => { setSpeaking(true); markPlayed(srcKey); });
  audio.addEventListener('pause', () => setSpeaking(false));
  audio.addEventListener('ended', () => { finished = true; setSpeaking(false); });
  app.subscribe(sync);
}

export function setNarrator(on) {
  try { localStorage.setItem('vbg.narrator', on ? '1' : '0'); } catch { /* private mode */ }
  if (!on && audio) { audio.pause(); current = null; }
  app.set({ narrator: on });
  if (on && audio) { current = null; sync(app.get()); }   // the click itself unlocks audio
}

// For the switch's caption: the script of what is (or would be) narrated.
export function currentScript() { return current && meta.get(current)?.script; }
