// Accounts and plans, backed by Supabase (sign-in) and a small "profiles" table (plan state).
import { Fail } from './lk.mjs';

export const SUPA = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
export const authConfigured = () => !!(SUPA && ANON && SERVICE);
const GRACE_MS = 3 * 86400000; // keep Pro for 3 days after a failed renewal so the person can fix their card

const svc = { apikey: SERVICE, authorization: 'Bearer ' + SERVICE, 'content-type': 'application/json' };

/** Asks Supabase whether this sign-in token is valid, and who it belongs to. */
export async function userFromToken(token) {
  const r = await fetch(`${SUPA}/auth/v1/user`, { headers: { apikey: ANON, authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u || !u.id) return null;
  const md = u.user_metadata || {};
  return { id: u.id, email: u.email || '', name: md.full_name || md.name || (u.email || '').split('@')[0], provider: (u.app_metadata && u.app_metadata.provider) || 'email' };
}
export async function authUser(req, required = true) {
  if (!authConfigured()) return null;
  const h = req.headers.get('authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const u = t ? await userFromToken(t) : null;
  if (!u && required) throw new Fail('Please sign in to continue.', 401);
  return u;
}
async function rest(path, init = {}) {
  const r = await fetch(`${SUPA}/rest/v1/${path}`, { ...init, headers: { ...svc, ...(init.headers || {}) } });
  if (!r.ok) throw new Fail('The accounts service is not responding.', 502);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const one = async (col, val) => ((await rest(`profiles?${col}=eq.${encodeURIComponent(val)}&select=*`)) || [])[0] || null;
export const getProfile = (userId) => one('user_id', userId);
export const profileByCustomer = (code) => one('billing_customer_id', code);
export const profileByEmail = (email) => one('email', String(email).toLowerCase());
export const upsertProfile = (row) =>
  rest('profiles?on_conflict=user_id', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([row]) });

/** Pro while the paid period runs. A failed renewal gets a short grace period; a cancellation does not. */
export function isPro(p) {
  if (!p || p.plan !== 'pro' || !p.current_period_end) return false;
  const grace = ['cancelled', 'non-renewing'].includes(p.status) ? 0 : GRACE_MS;
  return new Date(p.current_period_end).getTime() + grace > Date.now();
}
export const isEnding = (p) => !!p && ['cancelled', 'non-renewing'].includes(p.status);
