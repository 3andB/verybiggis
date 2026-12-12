// Geography loading + projection helpers (topojson → GeoJSON, centroids, bounds).
/* global d3, topojson */

export async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  if (!res.body || !res.body.getReader) return res.json();
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onProgress?.(got);
  }
  const buf = new Uint8Array(got); let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  return JSON.parse(new TextDecoder().decode(buf));
}

export function buildGeography(topo) {
  const countiesFC = topojson.feature(topo, topo.objects.counties);
  const statesFC = topojson.feature(topo, topo.objects.states);
  const nation = topojson.feature(topo, topo.objects.nation);
  const R2 = 6371 * 6371;
  countiesFC.features = countiesFC.features.filter(f => +f.id.slice(0, 2) <= 56);
  statesFC.features = statesFC.features.filter(f => +f.id <= 56);
  const counties = countiesFC.features.map(f => {
    const [lon, lat] = d3.geoCentroid(f);
    const b = d3.geoBounds(f);
    f.properties.fips = f.id;
    return { fips: f.id, name: f.properties.name, lon, lat, area: d3.geoArea(f) * R2, bbox: [b[0][0], b[0][1], b[1][0], b[1][1]] };
  });
  // State borders as line mesh (interior only) for crisp boundaries
  const stateMesh = topojson.mesh(topo, topo.objects.states, (a, b) => a !== b);
  return { countiesFC, statesFC, nation, stateMesh, counties };
}

export function boundsOf(model, fipsList) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const f of fipsList) {
    const c = model.byFips.get(f); if (!c) continue;
    w = Math.min(w, c.bbox[0]); s = Math.min(s, c.bbox[1]); e = Math.max(e, c.bbox[2]); n = Math.max(n, c.bbox[3]);
  }
  return w > e ? null : [[w, s], [e, n]];
}

// Albers USA projection fitted to a canvas, cached by size
export function albersFor(width, height, fc) {
  return d3.geoAlbersUsa().fitExtent([[6, 6], [width - 6, height - 6]], fc);
}
