// Thin fetch wrapper for the future Flask API (same-origin, cookie session).
import { CONFIG } from './config.js';

export async function api(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(CONFIG.apiBase + path, {
    method, signal, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json', 'X-Requested-With': 'verybiggis' } : { 'X-Requested-With': 'verybiggis' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error || ''; } catch { /* non-JSON error */ }
    throw new Error(detail || `Request failed (${res.status})`);
  }
  return res.status === 204 ? null : res.json();
}

// Server-sent events for streamed research progress (POST via fetch stream)
export async function streamEvents(path, body, onEvent, signal) {
  // body null = GET (re-attach to an existing job)
  const res = await fetch(CONFIG.apiBase + path, body == null
    ? { method: 'GET', credentials: 'same-origin', signal, headers: { Accept: 'text/event-stream' } }
    : { method: 'POST', credentials: 'same-origin', signal,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body) });
  if (!res.ok || !res.body) {
    let detail = '';
    try { detail = (await res.json()).error || ''; } catch { /* non-JSON error */ }
    throw new Error(detail || (res.status === 504 ? 'The research request timed out. Please try again.' : `Research request failed (${res.status})`));
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(chunk)?.[1] || 'message';
      const data = /^data: (.*)$/m.exec(chunk)?.[1];
      if (data) onEvent(ev, JSON.parse(data));
    }
  }
}
