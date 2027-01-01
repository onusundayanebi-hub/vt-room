// Paystack over plain HTTPS (no SDK needed): transactions, subscription management links and webhook signatures.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Fail } from './lk.mjs';

const BASE = process.env.PAYSTACK_API_BASE || 'https://api.paystack.co';
const clean = (s) => String(s || '').trim().replace(/^["']+|["']+$/g, '').trim();
const planSetting = (kind = 'monthly') => clean(process.env[kind === 'annual' ? 'PAYSTACK_PLAN_CODE_ANNUAL' : 'PAYSTACK_PLAN_CODE']);
const priceNgn = (kind = 'monthly') => Number(clean(process.env[kind === 'annual' ? 'PAYSTACK_PRICE_NGN_ANNUAL' : 'PAYSTACK_PRICE_NGN'])) || 0;
/** Is a yearly plan set up (a plan code or a yearly price)? */
export const annualOn = () => !!(planSetting('annual') || priceNgn('annual') > 0);
export const paystackOn = () => !!(process.env.PAYSTACK_SECRET_KEY && (planSetting() || priceNgn() > 0));

export async function paystack(method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { authorization: 'Bearer ' + process.env.PAYSTACK_SECRET_KEY, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status === false) throw new Fail(j.message || 'The payment service rejected the request.', 502);
  return j.data;
}

/** Paystack signs every webhook with an HMAC-SHA512 of the raw body, keyed with your secret key. */
export function verifySig(raw, header, secret) {
  if (!header || !secret) return false;
  const want = Buffer.from(createHmac('sha512', secret).update(raw).digest('hex'));
  const got = Buffer.from(String(header));
  return got.length === want.length && timingSafeEqual(got, want);
}

const cache = {};
/**
 * The Pro plan as Paystack knows it (price, currency, interval and its real plan_code).
 * Paystack's checkout only accepts the plan_code (PLN_...), so that is always taken from Paystack's own answer,
 * even when the setting holds the numeric plan ID. If the setting is wrong, for example a plan from test mode
 * used with a live key, it falls back to the one active monthly plan on the account, and finally creates a
 * monthly plan from PAYSTACK_PRICE_NGN.
 */
export const resetPlan = () => { for (const k of Object.keys(cache)) delete cache[k]; };
// Paystack reports the plan of a payment in different shapes depending on the call: a plan object, just the plan code,
// or a separate plan_object. Metadata can arrive as an object or as a JSON string. Both are read here, in one place.
export const planCodeOf = (x) => {
  if (!x) return '';
  if (typeof x.plan === 'string') return x.plan;
  if (x.plan && x.plan.plan_code) return x.plan.plan_code;
  return (x.plan_object && x.plan_object.plan_code) || '';
};
export const metaOf = (x) => {
  let m = x && x.metadata;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch { m = null; } }
  return m && typeof m === 'object' ? m : {};
};
/** Which Pro plan (monthly or yearly) did this Paystack payment buy? Matches on the plan code when Paystack sends one, otherwise on the amount paid. Returns null when it is neither. */
export const matchPlan = (x, plans) => {
  const list = (Array.isArray(plans) ? plans : [plans]).filter(Boolean);
  const code = planCodeOf(x);
  if (code) return list.find((p) => p.plan_code === code) || null;
  const paid = Number(x.amount);
  return list.filter((p) => paid >= Number(p.amount) && (!x.currency || x.currency === p.currency)).sort((a, b) => Number(b.amount) - Number(a.amount))[0] || null;
};
export const isProPayment = (x, plans) => !!matchPlan(x, plans);
/** Every Pro plan that is set up: the monthly one, plus the yearly one when configured. */
export async function allPlans() {
  const out = [await planInfo('monthly')];
  if (annualOn()) { try { out.push(await planInfo('annual')); } catch (e) { console.error('annual plan lookup failed', e.message); } }
  return out;
}
export async function planInfo(kind = 'monthly') {
  const annual = kind === 'annual', IV = annual ? 'annually' : 'monthly', WORD = annual ? 'yearly' : 'monthly';
  const hit = cache[kind];
  if (hit && Date.now() - hit.at < 600000) return hit.v;
  let v = null, why = '';
  const PLAN_SETTING = planSetting(kind), PRICE_NGN = priceNgn(kind);
  if (annual && !PLAN_SETTING && !(PRICE_NGN > 0)) throw new Fail('The yearly plan is not set up on this site.', 503);
  if (PLAN_SETTING) {
    try { v = await paystack('GET', `/plan/${encodeURIComponent(PLAN_SETTING)}`); } catch (e) { why = e.message; }
  }
  if (v && (v.is_archived || v.is_deleted)) { why = 'that plan is archived'; v = null; }
  if (!v) {
    try {
      const list = (await paystack('GET', `/plan?perPage=100&interval=${IV}`)) || [];
      const live = list.filter((p) => !p.is_archived && !p.is_deleted && p.interval === IV);
      const pro = live.filter((p) => /pro/i.test(p.name || ''));
      v = pro.length === 1 ? pro[0] : live.length === 1 ? live[0] : null;
      if (v) console.warn(`The ${WORD} plan setting did not work (${why || 'not set'}). Using the ${WORD} plan ${v.plan_code} found on the account.`);
    } catch { /* fall through */ }
  }
  if (!v && PRICE_NGN > 0) {
    v = await paystack('POST', '/plan', { name: `Class Pro (${WORD})`, interval: IV, amount: Math.round(PRICE_NGN * 100), currency: 'NGN', description: 'Unlimited class time' });
    console.warn(`Created the ${WORD} Paystack plan ${v.plan_code} from the price setting.`);
  }
  if (!v || !v.plan_code) {
    throw new Fail(`The ${WORD} Pro plan could not be found on Paystack${PLAN_SETTING ? ` (${PLAN_SETTING})` : ''}. In your hosting settings, set ${annual ? 'PAYSTACK_PLAN_CODE_ANNUAL' : 'PAYSTACK_PLAN_CODE'} to the plan code that starts with PLN_ from the same Paystack mode (test or live) as your secret key. Or set ${annual ? 'PAYSTACK_PRICE_NGN_ANNUAL' : 'PAYSTACK_PRICE_NGN'} and the plan will be created for you.`, 503);
  }
  cache[kind] = { at: Date.now(), v };
  return v;
}
export function priceLabel(p) {
  const money = new Intl.NumberFormat('en-NG', { style: 'currency', currency: p.currency, maximumFractionDigits: 0 }).format(p.amount / 100);
  const per = { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month', quarterly: '3 months', biannually: '6 months', annually: 'year' }[p.interval] || p.interval;
  return `${money} / ${per}`;
}
/** Days of access one payment buys (a little extra so a renewal made on the due date never lapses). */
export const periodDays = (interval) => ({ hourly: 1, daily: 2, weekly: 8, monthly: 31, quarterly: 93, biannually: 186, annually: 367 }[interval] || 31);
