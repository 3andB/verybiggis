// Authentication interface. Production auth (Flask sessions / Supabase) is implemented
// in the next phase; in demo mode these resolve locally so screens can be exercised.
// Suggested Flask routes: POST /api/auth/signin, /signup, /forgot, /reset; GET/PATCH /api/account
import { CONFIG } from './config.js';
import { api } from './http.js';
import { sleep } from '../lib/util.js';

const demo = {
  async signIn({ email }) { await sleep(700); return { name: email.split('@')[0].replace(/\W+/g, ' ').trim() || 'Explorer', email, role: 'Researcher', guest: false }; },
  async signUp({ name, email, role }) { await sleep(800); return { name, email, role, guest: false }; },
  async forgot() { await sleep(700); return { ok: true }; },
  async reset() { await sleep(700); return { ok: true }; },
  async updateAccount(patch) { await sleep(400); return patch; },
};
const live = {
  signIn: body => api('/auth/signin', { method: 'POST', body }),
  signUp: body => api('/auth/signup', { method: 'POST', body }),
  forgot: body => api('/auth/forgot', { method: 'POST', body }),
  reset: body => api('/auth/reset', { method: 'POST', body }),
  updateAccount: body => api('/account', { method: 'PATCH', body }),
};
export const auth = CONFIG.mode === 'live' ? live : demo;
