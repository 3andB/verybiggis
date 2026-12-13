// verybiggis entry point: load geography, build services, mount the app.
import { html, render } from './lib/preact.js';
import { geoamcan } from './services/geoamcan.js';
import { createSubQ } from './services/subq.js';
import { app } from './state/store.js';
import { startRouter } from './state/router.js';
import { App } from './App.js';
import './state/shot.js';

const status = document.getElementById('boot-status');
const setStatus = t => { if (status) status.textContent = t; };

async function boot() {
  if (!window.maplibregl || !window.deck || !window.d3?.geoAlbersUsa || !window.topojson) {
    setStatus('A mapping library did not load. Please refresh the page.');
    return;
  }
  const prefs = app.get().prefs;
  if (prefs.reducedMotion) document.documentElement.dataset.motion = 'reduced';
  try {
    await geoamcan.init(bytes => setStatus(`Loading the map of America… ${(bytes / 1024).toFixed(0)} KB`));
  } catch (err) {
    setStatus('The map data could not be loaded. Please refresh to try again.');
    console.error(err);
    return;
  }
  setStatus('Loading live GeoAmCan data…');
  const services = { geo: geoamcan, subq: createSubQ(geoamcan) };
  startRouter();
  app.set({ ready: true });
  render(html`<${App} services=${services} />`, document.getElementById('app'));
}

boot();
