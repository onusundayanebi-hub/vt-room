// Live class service for Netlify: issues LiveKit access tokens and runs host-only server actions
// (admit, remove, mute, lock, end), and applies each host's plan (free classes are time-limited).
import { randomInt } from 'node:crypto';
import {
  Fail, KEY, SECRET, WS, json, sign, twirp, roomOf, hostKeyOf, hashOf, rid, str, parseMeta, roomMeta, setRoomMeta, findPart,
  seal, unseal, roleOf, normEmail, makeTicket, readTicket,
} from '../lib/lk.mjs';
import { authConfigured, authUser, getProfile, isEnding, isPro, deleteNotes, getNotes, listClasses, listNotes, markClassEnded, saveNotes, saveClass, saveProfileFields } from '../lib/supa.mjs';

const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const FREE_MIN = Number(process.env.FREE_MINUTES || 40);
const EARLY_OPEN_MS = 15 * 60000; // a host may open a scheduled class this long before its start time

const EMAIL = /^\S+@\S+\.\S+$/;
const KEEP_OPEN_SECONDS = 2 * 3600; // an empty class stays open this long, so a host who left can come back

// Anyone holding the current host key can run the class (admit, mute, lock...).
async function requireHost(b) {
  const room = roomOf(b.code);
  const m = await roomMeta(room);
  if (!m) throw new Fail('This class is not open.', 404);
  if (!b.hostKey || b.hostKey !== hostKeyOf(room, m.lim, m.ke)) throw new Fail('Only a host can do this.', 403);
  return { room, m };
}
// Only the owner (the signed-in email the class belongs to) can end it, add co-hosts or pass control.
async function requireOwner(b, req) {
  const { room, m } = await requireHost(b);
  const u = await authUser(req);
  if (!u || normEmail(u.email) !== unseal(m.ow)) throw new Fail('Only the host who owns this class can do this.', 403);
  return { room, m, u };
}
// How long a class runs, in minutes (0 = no fixed end). Free accounts are held to FREE_MIN.
function classLength(raw, pro) {
  const given = raw !== undefined && raw !== null && raw !== '';
  const n = given ? Math.round(Number(raw)) : (pro ? 0 : FREE_MIN);
  if (!Number.isFinite(n) || n < 0 || n > 600 || (n > 0 && n < 5)) throw new Fail('Choose a class length between 5 minutes and 10 hours.');
  if (!pro && (n === 0 || n > FREE_MIN)) throw upgradeFail();
  return n;
}
const upgradeFail = () => new Fail(`Classes longer than ${FREE_MIN} minutes need Pro. Upgrade to Pro to run longer classes, or choose ${FREE_MIN} minutes or less.`, 402, { code: 'UPGRADE', limitMin: FREE_MIN });
// Creates the live room for a class (now, or when the host opens a scheduled one).
async function openRoom({ room, title, mode, dur, ownerEmail, pro }) {
  const m = { started: false, title, mode, locked: false, blocked: [], endsAt: 0, plan: pro ? 'pro' : 'free', lim: dur, ow: seal(ownerEmail), co: [], ke: 0 };
  await twirp('CreateRoom', { name: room, emptyTimeout: KEEP_OPEN_SECONDS, departureTimeout: KEEP_OPEN_SECONDS, metadata: JSON.stringify(m) });
  return m;
}
function hostCreds(room, m, user, role, name) {
  const identity = 'h' + rid(5);
  const ttl = m.endsAt ? Math.max(60, Math.floor((m.endsAt - Date.now()) / 1000) + 300) : 6 * 3600;
  const token = sign({
    sub: identity, name,
    metadata: JSON.stringify({ role: 'host', state: 'admitted', co: role === 'cohost', eh: hashOf(room, user.email) }),
    video: { room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true },
  }, ttl);
  return {
    token, url: WS, identity, role: 'host', owner: role === 'owner', co: role === 'cohost', state: 'admitted',
    hostKey: hostKeyOf(room, m.lim, m.ke), ke: m.ke || 0, lim: m.lim || 0, plan: m.plan, title: m.title, mode: m.mode,
    locked: !!m.locked, endsAt: m.endsAt || 0, now: Date.now(),
  };
}
// Keeps the live participant records in step when someone's host standing changes.
async function updateHostParticipants(room, email, change) {
  try {
    const eh = hashOf(room, email);
    const { participants } = await twirp('ListParticipants', { room });
    for (const p of participants || []) {
      const md = parseMeta(p.metadata);
      if (md.role !== 'host' || md.eh !== eh) continue;
      await twirp('UpdateParticipant', { room, identity: p.identity, metadata: JSON.stringify(change(md)) });
    }
  } catch (e) { console.error('participant update failed', e); }
}
const listEmails = (m) => ({ owner: unseal(m.ow), cohosts: (m.co || []).map(unseal).filter(Boolean) });

const UUID = /^[0-9a-f-]{36}$/i;
async function noteUser(req) {
  const user = await authUser(req);
  if (!user) throw new Fail('Accounts are not set up on this site yet.', 503);
  if (!isPro(await getProfile(user.id))) throw new Fail('The note taker is a Pro feature.', 403);
  return user;
}
const noteSetup = (r) => { if (r.missing) throw new Fail('Saved notes need the latest database update (run supabase.sql once).', 503); if (!r.ok) throw new Fail('Could not reach the accounts service.', 502); return r.data; };

const ACTIONS = {
  // Class notes (note taker transcripts) kept on the host's account. Pro hosts only.
  async notesave(b, req) {
    const user = await noteUser(req);
    const body = String(b.text || '').slice(0, 300000).trim();
    if (!body) throw new Fail('There are no notes to save.');
    const row = { user_id: user.id, code: String(b.code || '').slice(0, 20) || null, title: String(b.title || 'Class').replace(/[\r\n]+/g, ' ').slice(0, 120), body, lines: Math.max(0, Math.min(100000, Number(b.lines) || 0)) };
    const d = noteSetup(await saveNotes(row));
    return { ok: true, id: d && d[0] && d[0].id };
  },
  async noteslist(b, req) {
    const user = await noteUser(req);
    return { notes: noteSetup(await listNotes(user.id)) || [] };
  },
  async notesget(b, req) {
    const user = await noteUser(req);
    if (!UUID.test(String(b.id || ''))) throw new Fail('That note was not found.', 404);
    const d = noteSetup(await getNotes(user.id, b.id));
    if (!d || !d[0]) throw new Fail('That note was not found.', 404);
    return d[0];
  },
  async notesdel(b, req) {
    const user = await noteUser(req);
    if (!UUID.test(String(b.id || ''))) throw new Fail('That note was not found.', 404);
    noteSetup(await deleteNotes(user.id, b.id));
    return { ok: true };
  },
  // Who am I, and what does my plan allow?
  async me(b, req) {
    const user = await authUser(req);
    if (!user) return { plan: 'pro', limitMin: 0, accounts: false };
    const p = await getProfile(user.id);
    const pro = isPro(p);
    return { ...user, plan: pro ? 'pro' : 'free', limitMin: pro ? 0 : FREE_MIN, periodEnd: p && p.current_period_end, ending: pro && isEnding(p), accounts: true, avatar: (p && p.avatar) || '', prefs: (p && p.prefs) || null };
  },
  // A signed-in host opens a new class now, or schedules one for later. The class belongs to the verified email of
  // that account. Free accounts can run classes of up to FREE_MIN minutes; Pro accounts choose any length.
  async create(b, req) {
    const user = await authUser(req);
    if (!user) throw new Fail('Hosting a class needs a signed-in host account. Set up sign-in on this site (see the README), then sign in with your email.', 403);
    if (!user.email) throw new Fail('Your account has no email address. Sign in with an account that has one.', 403);
    const pro = isPro(await getProfile(user.id));
    const dur = classLength(b.durationMin, pro);
    const name = str(b.name || user.name, 2, 100, 'Your name');
    const title = str(b.title, 3, 120, 'The class title');
    const mode = b.mode === 'open' ? 'open' : 'approval';
    const startsAt = Math.round(Number(b.startsAt)) || 0;
    let code = '';
    for (let i = 0; i < 8; i++) code += ALPHA[randomInt(ALPHA.length)];
    const room = roomOf(code), email = normEmail(user.email);
    if (startsAt > Date.now() + 2 * 60000) {
      if (startsAt > Date.now() + 366 * 86400000) throw new Fail('Pick a start date within the next year.');
      // Scheduled: no room exists until the host opens the class, so nothing is kept open in the meantime.
      const ticket = makeTicket({ v: 1, c: code, t: title, m: mode, s: startsAt, d: dur, o: seal(email), n: name });
      await saveClass({ code, user_id: user.id, owner_email: email, title, mode, starts_at: new Date(startsAt).toISOString(), duration_min: dur, ticket });
      return { scheduled: true, code, ticket, startsAt, durationMin: dur, title, mode, plan: pro ? 'pro' : 'free', email };
    }
    const m = await openRoom({ room, title, mode, dur, ownerEmail: email, pro });
    await saveClass({ code, user_id: user.id, owner_email: email, title, mode, duration_min: dur });
    return { ...hostCreds(room, m, user, 'owner', name), code, title, mode, plan: m.plan, limitMin: dur, email };
  },
  // The dashboard: every class this person hosts or co-hosts, with where each one stands right now.
  async dash(b, req) {
    const user = await authUser(req);
    if (!user) throw new Fail('The dashboard needs a signed-in account.', 403);
    const email = normEmail(user.email), now = Date.now();
    const byCode = new Map();
    const saved = await listClasses(user.id);
    for (const r of saved.ok && Array.isArray(saved.data) ? saved.data : []) {
      byCode.set(r.code, {
        code: r.code, title: r.title, mode: r.mode, role: 'owner', durationMin: r.duration_min || 0,
        startsAt: r.starts_at ? Date.parse(r.starts_at) : 0, ticket: r.ticket || '', createdAt: Date.parse(r.created_at) || 0,
        ended: !!r.ended_at, live: '', endsAt: 0,
      });
    }
    let rooms = [];
    try { rooms = (await twirp('ListRooms', {})).rooms || []; } catch (e) { console.error('dash: rooms', e.message); }
    for (const rm of rooms) {
      const meta = parseMeta(rm.metadata), role = roleOf(meta, email);
      if (!role) continue;
      const code = String(rm.name).replace(/^c-/, '');
      const c = byCode.get(code) || { code, title: meta.title || 'Class', mode: meta.mode, durationMin: meta.lim || 0, startsAt: 0, ticket: '', createdAt: 0, ended: false };
      byCode.set(code, { ...c, role, title: c.title || meta.title, ended: false, live: meta.started ? 'live' : 'open', endsAt: meta.endsAt || 0 });
    }
    const out = [];
    for (const c of byCode.values()) {
      let status = c.live;
      if (!status) {
        const len = c.durationMin ? c.durationMin * 60000 : 6 * 3600000;
        status = !c.ended && c.startsAt && c.startsAt + len + 30 * 60000 > now ? 'scheduled' : 'ended';
      }
      out.push({ code: c.code, title: c.title, mode: c.mode, role: c.role, status, startsAt: c.startsAt, durationMin: c.durationMin, endsAt: c.endsAt, ticket: status === 'scheduled' ? c.ticket : '', createdAt: c.createdAt });
    }
    const rank = { live: 0, open: 0, scheduled: 1, ended: 2 };
    out.sort((a, z) => rank[a.status] - rank[z.status] || (a.status === 'scheduled' ? a.startsAt - z.startsAt : (z.startsAt || z.createdAt) - (a.startsAt || a.createdAt)));
    return { classes: out.slice(0, 40), now, setup: { classes: saved.ok } };
  },
  // Profile photo (a small square JPEG, sent as a data URL) and the defaults used when creating a class.
  async profileset(b, req) {
    const user = await authUser(req);
    if (!user) throw new Fail('Please sign in to continue.', 401);
    const fields = {};
    if ('avatar' in b) {
      const a = String(b.avatar || '');
      if (a && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(a)) throw new Fail('That image is not valid. Choose a JPG or PNG photo.');
      if (a.length > 90000) throw new Fail('That photo is too large. Choose a smaller one.');
      fields.avatar = a || null;
    }
    if (b.prefs) {
      const d = Math.round(Number(b.prefs.durationMin));
      fields.prefs = { mode: b.prefs.mode === 'open' ? 'open' : 'approval', durationMin: Number.isFinite(d) && d >= 0 && d <= 600 ? d : null };
    }
    if (!Object.keys(fields).length) throw new Fail('Nothing to save.');
    const r = await saveProfileFields(user.id, user.email, fields);
    if (!r.ok) {
      if (r.missing) throw new Fail('Saving to your account needs a one-time database update (run the latest supabase.sql). It is kept on this device for now.', 409, { code: 'SETUP' });
      throw new Fail('Could not save right now. Try again in a moment.', 502);
    }
    return { ok: true };
  },
  // The owner publishes the class settings once connected. This starts the clock for time-limited classes, and only works once.
  async meta(b) {
    const { room, m } = await requireHost(b);
    const title = str(b.meta && b.meta.title, 3, 120, 'The class title');
    if (m.started) throw new Fail('This class is already open.', 409);
    const lim = Number(m.lim) || 0;
    const endsAt = lim ? Date.now() + lim * 60000 : 0;
    await setRoomMeta(room, { ...m, started: true, title, mode: b.meta.mode === 'open' ? 'open' : 'approval', endsAt });
    return { ok: true, endsAt, now: Date.now() };
  },
  // Someone asks to join. A signed-in owner or co-host who opens the class link gets host access back.
  // Learners join in approval mode with no ability to see, hear or send anything until admitted.
  async join(b, req) {
    const room = roomOf(b.code);
    const name = str(b.name, 2, 100, 'Your name');
    const email = str(b.email, 5, 254, 'Your email');
    const device = str(b.deviceId, 8, 100, 'Device ID');
    if (!EMAIL.test(email)) throw new Fail('Enter a valid email address.');
    const tk = b.ticket ? readTicket(b.ticket) : null;
    if (b.ticket && (!tk || roomOf(tk.c) !== room)) throw new Fail('This class link is not valid. Ask the host for a new link.', 400);
    const user = await authUser(req, false);
    let meta = await roomMeta(room);
    if (!meta && tk) {
      // A scheduled class whose room has not been opened yet.
      if (Date.now() > tk.s + (tk.d ? tk.d * 60000 : 6 * 3600000) + 30 * 60000) throw new Fail('This scheduled class has ended.', 410);
      if (user && normEmail(user.email) === unseal(tk.o)) {
        if (Date.now() < tk.s - EARLY_OPEN_MS) throw new Fail('This class is scheduled for later. You can open it up to 15 minutes before it starts.', 425, { code: 'EARLY', startsAt: tk.s, durationMin: tk.d, title: tk.t });
        const pro = isPro(await getProfile(user.id));
        if (!pro && (!tk.d || tk.d > FREE_MIN)) throw upgradeFail();
        const m = await openRoom({ room, title: tk.t, mode: tk.m, dur: tk.d, ownerEmail: normEmail(user.email), pro });
        return { ...hostCreds(room, m, user, 'owner', name), fresh: true, code: tk.c };
      }
      throw new Fail('The host has not opened this class yet.', 409, { code: 'NOTYET', startsAt: tk.s, durationMin: tk.d, title: tk.t });
    }
    if (!meta) throw new Fail("We could not find an open class with this code. Check the code, or open the class link the host shared (a class scheduled for later can only be opened from its link). A class closes when the host ends it, or after it has been empty for 2 hours.", 404);
    if (meta.endsAt && Date.now() >= meta.endsAt) throw new Fail('This class has reached its time limit and has ended.', 410);
    const role = user ? roleOf(meta, user.email) : '';
    if (role) {
      // A host arriving before the class clock was started (for example after a dropped connection during set-up) starts it now.
      if (!meta.started) {
        const lim = Number(meta.lim) || 0;
        meta = { ...meta, started: true, endsAt: lim ? Date.now() + lim * 60000 : 0 };
        await setRoomMeta(room, meta);
      }
      return hostCreds(room, meta, user, role, name);
    }
    if (roleOf(meta, email)) throw new Fail('That email belongs to a host of this class. Sign in with that email to join as a host.', 401);
    if (meta.locked) throw new Fail('The host has locked this class. Ask them to unlock it.', 423);
    const eh = hashOf(room, email), dh = hashOf(room, device);
    if ((meta.blocked || []).includes(eh) || (meta.blocked || []).includes(dh)) throw new Fail('You are not able to join this class.', 403);
    // Before the host has started the class everyone waits in the lobby, even in open classes. The host lets them in on arrival.
    const admitted = meta.mode === 'open' && !!meta.started;
    const identity = 'p' + rid(5);
    const ttl = meta.endsAt ? Math.max(60, Math.floor((meta.endsAt - Date.now()) / 1000) + 300) : 6 * 3600;
    const token = sign({
      sub: identity, name, metadata: JSON.stringify({ role: 'participant', state: admitted ? 'admitted' : 'waiting', eh, dh }),
      video: { room, roomJoin: true, canSubscribe: admitted, canPublish: admitted, canPublishData: admitted },
    }, ttl);
    return { token, url: WS, identity, state: admitted ? 'admitted' : 'waiting', title: meta.title, role: 'participant', endsAt: meta.endsAt || 0, now: Date.now() };
  },
  // A host whose key was replaced (someone was removed or control moved) asks for a fresh one.
  async refresh(b, req) {
    const room = roomOf(b.code);
    const m = await roomMeta(room);
    if (!m) throw new Fail('This class is not open.', 404);
    const u = await authUser(req);
    const role = roleOf(m, u && u.email);
    if (!role) throw new Fail('You are no longer a host of this class.', 403);
    return { hostKey: hostKeyOf(room, m.lim, m.ke), ke: m.ke || 0, owner: role === 'owner', co: role === 'cohost' };
  },
  // Owner only: see, add and remove co-hosts.
  async coget(b, req) {
    const { m } = await requireOwner(b, req);
    return listEmails(m);
  },
  async coadd(b, req) {
    const { room, m } = await requireOwner(b, req);
    const raw = Array.isArray(b.emails) ? b.emails.join(',') : String(b.emails || '');
    const wanted = [...new Set(raw.split(/[\s,;]+/).map(normEmail).filter(Boolean))];
    if (!wanted.length) throw new Fail('Enter at least one email address.');
    const bad = wanted.find((e) => !EMAIL.test(e) || e.length > 254);
    if (bad) throw new Fail(`“${bad.slice(0, 60)}” is not a valid email address.`);
    const have = new Set([unseal(m.ow), ...(m.co || []).map(unseal)]);
    const fresh = wanted.filter((e) => !have.has(e));
    if ((m.co || []).length + fresh.length > 20) throw new Fail('A class can have up to 20 co-hosts.');
    const next = { ...m, co: [...(m.co || []), ...fresh.map(seal)] };
    await setRoomMeta(room, next);
    return { ...listEmails(next), added: fresh.length };
  },
  async coremove(b, req) {
    const { room, m } = await requireOwner(b, req);
    const e = normEmail(b.email);
    const co = (m.co || []).filter((t) => unseal(t) !== e);
    if (co.length === (m.co || []).length) throw new Fail('That person is not a co-host.', 404);
    const next = { ...m, co, ke: (m.ke || 0) + 1 };
    await setRoomMeta(room, next);
    await updateHostParticipants(room, e, (md) => ({ role: 'participant', state: 'admitted', eh: md.eh }));
    return { ...listEmails(next), hostKey: hostKeyOf(room, next.lim, next.ke), ke: next.ke };
  },
  // Owner only: hand the class to someone else. They sign in with that email and open the class link (or are
  // already in the class as a co-host). The previous owner stays on as a co-host.
  async transfer(b, req) {
    const { room, m, u } = await requireOwner(b, req);
    const e = normEmail(b.email);
    if (!EMAIL.test(e) || e.length > 254) throw new Fail('Enter a valid email address.');
    const old = unseal(m.ow);
    if (e === old) throw new Fail('That is already your class.');
    const co = [...(m.co || []).filter((t) => unseal(t) !== e), seal(old)];
    if (co.length > 20) throw new Fail('A class can have up to 20 co-hosts. Remove one first.');
    const next = { ...m, ow: seal(e), co, ke: (m.ke || 0) + 1 };
    await setRoomMeta(room, next);
    await updateHostParticipants(room, e, (md) => ({ ...md, co: false }));
    await updateHostParticipants(room, old, (md) => ({ ...md, co: true }));
    return { ...listEmails(next), owner: false, co: true, to: e, hostKey: hostKeyOf(room, next.lim, next.ke), ke: next.ke };
  },
  // Anyone in the class can report the time limit has passed; the server checks the clock itself before closing the room.
  async expire(b) {
    const room = roomOf(b.code);
    const meta = await roomMeta(room);
    if (!meta || !meta.endsAt || Date.now() < meta.endsAt) throw new Fail('This class has not reached its time limit.', 409);
    await twirp('DeleteRoom', { room });
    await markClassEnded(room.slice(2));
    return { ok: true };
  },
  async admit(b) {
    const { room } = await requireHost(b);
    const p = await findPart(room, str(b.identity, 1, 40, 'Participant'));
    const md = parseMeta(p.metadata);
    await twirp('UpdateParticipant', {
      room, identity: p.identity, metadata: JSON.stringify({ ...md, state: 'admitted' }),
      permission: { canSubscribe: true, canPublish: true, canPublishData: true },
    });
    return { ok: true };
  },
  async remove(b) {
    const { room } = await requireHost(b);
    const p = await findPart(room, str(b.identity, 1, 40, 'Participant'));
    if (b.block !== false) {
      const md = parseMeta(p.metadata), meta = (await roomMeta(room)) || {};
      const list = new Set(meta.blocked || []);
      if (md.eh) list.add(md.eh);
      if (md.dh) list.add(md.dh);
      await setRoomMeta(room, { ...meta, blocked: [...list].slice(-500) });
    }
    await twirp('RemoveParticipant', { room, identity: p.identity });
    return { ok: true };
  },
  async clearblocks(b) {
    const { room } = await requireHost(b);
    await setRoomMeta(room, { ...((await roomMeta(room)) || {}), blocked: [] });
    return { ok: true };
  },
  async lock(b) {
    const { room } = await requireHost(b);
    await setRoomMeta(room, { ...((await roomMeta(room)) || {}), locked: !!b.locked });
    return { ok: true };
  },
  // Server-enforced mute of another person's microphone.
  async mute(b) {
    const { room } = await requireHost(b);
    await twirp('MutePublishedTrack', { room, identity: str(b.identity, 1, 40, 'Participant'), trackSid: str(b.trackSid, 1, 60, 'Track'), muted: true });
    return { ok: true };
  },
  async end(b, req) {
    const { room } = await requireOwner(b, req);
    await twirp('DeleteRoom', { room });
    await markClassEnded(room.slice(2));
    return { ok: true };
  },
};

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  if (!KEY || !SECRET || !WS) return json({ error: 'The live service is not configured. Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET in your hosting settings.', code: 'NOCONF' }, 500);
  try {
    const b = await req.json();
    const fn = ACTIONS[b && b.action];
    if (!fn) throw new Fail('Unknown action.');
    return json(await fn(b, req));
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message, ...(e.extra || {}) }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
};
