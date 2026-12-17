// Paystack over plain HTTPS (no SDK needed): transactions, subscription management links and webhook signatures.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Fail } from './lk.mjs';

const BASE = process.env.PAYSTACK_API_BASE || 'https://api.paystack.co';
const clean = (s) => String(s || '').trim().replace(/^["']+|["']+$/g, '').trim();
const planSetting = () => clean(process.env.PAYSTACK_PLAN_CODE);
const priceNgn = () => Number(clean(process.env.PAYSTACK_PRICE_NGN)) || 0;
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

let cache = null;
/**
 * The Pro plan as Paystack knows it (price, currency, interval and its real plan_code).
 * Paystack's checkout only accepts the plan_code (PLN_...), so that is always taken from Paystack's own answer,
 * even when the setting holds the numeric plan ID. If the setting is wrong, for example a plan from test mode
 * used with a live key, it falls back to the one active monthly plan on the account, and finally creates a
 * monthly plan from PAYSTACK_PRICE_NGN.
 */
export const resetPlan = () => { cache = null; };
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
/** Did this Paystack payment buy the Pro plan? Matches on the plan code when Paystack sends one, otherwise on the amount paid. */
export const isProPayment = (x, plan) => {
  const code = planCodeOf(x);
  if (code) return code === plan.plan_code;
  return Number(x.amount) >= Number(plan.amount) && (!x.currency || x.currency === plan.currency);
};
export async function planInfo() {
  if (cache && Date.now() - cache.at < 600000) return cache.v;
  let v = null, why = '';
  const PLAN_SETTING = planSetting(), PRICE_NGN = priceNgn();
  if (PLAN_SETTING) {
    try { v = await paystack('GET', `/plan/${encodeURIComponent(PLAN_SETTING)}`); } catch (e) { why = e.message; }
  }
  if (v && (v.is_archived || v.is_deleted)) { why = 'that plan is archived'; v = null; }
  if (!v) {
    try {
      const list = (await paystack('GET', '/plan?perPage=100&interval=monthly')) || [];
      const live = list.filter((p) => !p.is_archived && !p.is_deleted && p.interval === 'monthly');
      const pro = live.filter((p) => /pro/i.test(p.name || ''));
      v = pro.length === 1 ? pro[0] : live.length === 1 ? live[0] : null;
      if (v) console.warn(`PAYSTACK_PLAN_CODE did not work (${why || 'not set'}). Using the monthly plan ${v.plan_code} found on the account.`);
    } catch { /* fall through */ }
  }
  if (!v && PRICE_NGN > 0) {
    v = await paystack('POST', '/plan', { name: 'Class Pro (monthly)', interval: 'monthly', amount: Math.round(PRICE_NGN * 100), currency: 'NGN', description: 'Unlimited class time' });
    console.warn(`Created the monthly Paystack plan ${v.plan_code} from PAYSTACK_PRICE_NGN.`);
  }
  if (!v || !v.plan_code) {
    throw new Fail(`The Pro plan could not be found on Paystack${PLAN_SETTING ? ` (${PLAN_SETTING})` : ''}. In your hosting settings, set PAYSTACK_PLAN_CODE to the plan code that starts with PLN_ from the same Paystack mode (test or live) as your secret key. Or set PAYSTACK_PRICE_NGN, for example 5000, and the monthly plan will be created for you.`, 503);
  }
  cache = { at: Date.now(), v };
  return v;
}
export function priceLabel(p) {
  const money = new Intl.NumberFormat('en-NG', { style: 'currency', currency: p.currency, maximumFractionDigits: 0 }).format(p.amount / 100);
  const per = { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month', quarterly: '3 months', biannually: '6 months', annually: 'year' }[p.interval] || p.interval;
  return `${money} / ${per}`;
}
/** Days of access one payment buys (a little extra so a renewal made on the due date never lapses). */
export const periodDays = (interval) => ({ hourly: 1, daily: 2, weekly: 8, monthly: 31, quarterly: 93, biannually: 186, annually: 367 }[interval] || 31);
