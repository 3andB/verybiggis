// Screenshot mode for the headless capture tool (scripts/shots.py): ?shot=map (map only) or ?shot=ui (map + title bar).
// Plays one scene of the requested analysis, holds still, and sets window.__vbgShotReady once the map has settled.
const q = new URLSearchParams(location.search);
export const SHOT = q.get('shot') || null;
export const SHOT_SCENE = Math.max(0, parseInt(q.get('scene') || '0', 10) || 0);
if (SHOT) document.documentElement.classList.add('is-shot', `shot-${SHOT}`);

export function markShotReady(map) {
  if (!SHOT) return;
  const done = () => setTimeout(() => { window.__vbgShotReady = true; }, 900);
  if (!map) return done();
  map.once('idle', done);
  map.triggerRepaint();
}
