// Shared LiveKit helpers (access tokens, server API calls, class metadata).
import { createHmac, createHash, randomBytes, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';

export const KEY = process.env.LIVEKIT_API_KEY;
export const SECRET = process.env.LIVEKIT_API_SECRET;
export const WS = process.env.LIVEKIT_URL || '';
const HTTP = WS.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');

export const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export class Fail extends Error { constructor(m, s = 400, extra = null) { super(m); this.status = s; this.extra = extra; } }

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
export function sign(claims, ttl = 6 * 3600) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ iss: KEY, nbf: now - 10, exp: now + ttl, ...claims });
  return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
}
export async function twirp(method, body) {
  const r = await fetch(`${HTTP}/twirp/livekit.RoomService/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + sign({ video: { roomList: true, roomAdmin: true, roomCreate: true, room: body.room || body.name } }, 300) },
    body: JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) throw new Fail(`The live service rejected the request (${method}, ${r.status}).`, 502);
  return t ? JSON.parse(t) : {};
}

export const roomOf = (code) => 'c-' + String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// The host key is bound to the class's time limit, so a host cannot change the limit after creating the class.
// The key also carries a counter (ke) that goes up whenever a co-host is removed or control is passed,
// so every earlier key stops working at once and the remaining hosts fetch a fresh one.
export const hostKeyOf = (room, lim, ke) => createHmac('sha256', SECRET).update(`host:${room}:${Number(lim) || 0}:${Number(ke) || 0}`).digest('hex').slice(0, 32);

// Host emails live in the class metadata, which every participant can read, so they are stored encrypted.
const ROLE_KEY = () => createHash('sha256').update('roles:' + SECRET).digest();
export const normEmail = (s) => String(s || '').trim().toLowerCase();
export function seal(text) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', ROLE_KEY(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64url');
}
export function unseal(token) {
  try {
    const b = Buffer.from(String(token || ''), 'base64url');
    const d = createDecipheriv('aes-256-gcm', ROLE_KEY(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}
// A scheduled class has no room yet, so everything about it travels inside the class link as a signed ticket.
// The owner's email is sealed inside it, and nobody can change the time, length or title without breaking the signature.
const tsig = (b) => createHmac('sha256', SECRET).update('ticket:' + b).digest('base64url').slice(0, 24);
export function makeTicket(payload) {
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${b}.${tsig(b)}`;
}
export function readTicket(t) {
  try {
    const [b, sig] = String(t || '').split('.');
    if (!b || !sig) return null;
    const want = Buffer.from(tsig(b)), got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    const p = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
    return p && p.v === 1 && p.c && p.s ? p : null;
  } catch { return null; }
}
/** 'owner', 'cohost' or '' for this email in this class. */
export function roleOf(meta, email) {
  const e = normEmail(email);
  if (!e || !meta) return '';
  if (unseal(meta.ow) === e) return 'owner';
  return (meta.co || []).some((t) => unseal(t) === e) ? 'cohost' : '';
}
export const hashOf = (room, s) => createHash('sha256').update(room + '|' + String(s).toLowerCase()).digest('hex').slice(0, 20);
export const rid = (n) => randomBytes(n).toString('hex');
export const str = (v, min, max, label) => {
  const s = String(v ?? '').trim();
  if (s.length < min || s.length > max) throw new Fail(`${label} must be ${min} to ${max} characters.`);
  return s;
};
export const parseMeta = (m) => { try { return JSON.parse(m || '{}'); } catch { return {}; } };

export async function roomMeta(room) {
  const { rooms } = await twirp('ListRooms', { names: [room] });
  const rm = rooms && rooms[0];
  return rm && rm.metadata ? parseMeta(rm.metadata) : null;
}
export const setRoomMeta = (room, meta) => twirp('UpdateRoomMetadata', { room, metadata: JSON.stringify(meta) });
export async function findPart(room, identity) {
  const { participants } = await twirp('ListParticipants', { room });
  const p = (participants || []).find((x) => x.identity === identity);
  if (!p) throw new Fail('That person is no longer in the class.', 404);
  return p;
}
