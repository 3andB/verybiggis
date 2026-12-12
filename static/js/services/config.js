// Runtime configuration. The Flask template can inject window.VERYBIGGIS_CONFIG
// before main.js loads, e.g. {"mode":"live","apiBase":"/api"}.
// Never place API keys here: GeoAmCan and SubQ credentials stay on the server.
const injected = (typeof window !== 'undefined' && window.VERYBIGGIS_CONFIG) || {};

export const CONFIG = {
  mode: injected.mode || 'demo',          // 'demo' | 'live'
  apiBase: injected.apiBase || '/api',
  assetBase: injected.assetBase || 'static',
  dataUrl: injected.dataUrl || 'static/data/us-counties-10m.json',
  research: injected.research || injected.mode || 'demo', // 'live' = real SubQ research in the Ask panel
  realData: !!injected.realData,                          // real GeoAmCan healthcare map layers
};
