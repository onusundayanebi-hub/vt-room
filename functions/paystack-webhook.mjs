// Paystack tells us when a subscription starts, renews, fails or is cancelled. This keeps each plan up to date.
import { allPlans, matchPlan, metaOf, periodDays, planCodeOf, verifySig } from '../lib/paystack.mjs';
import { getProfile, profileByCustomer, profileByEmail, upsertProfile } from '../lib/supa.mjs';

async function findProfile(d) {
  const uid = metaOf(d).user_id;
  const cust = d.customer && d.customer.customer_code;
  if (uid) return (await getProfile(uid)) || { user_id: uid };
  return (cust && (await profileByCustomer(cust))) || (d.customer && d.customer.email && (await profileByEmail(d.customer.email))) || null;
}
const later = (a, b) => (a && b ? (new Date(a) > new Date(b) ? a : b) : a || b);

export default async (req) => {
  if (req.method !== 'POST') return new Response('', { status: 405 });
  const raw = await req.text();
  if (!verifySig(raw, req.headers.get('x-paystack-signature'), process.env.PAYSTACK_SECRET_KEY)) return new Response('Bad signature', { status: 400 });
  let ev;
  try { ev = JSON.parse(raw); } catch { return new Response('Bad body', { status: 400 }); }
  const d = ev.data || {};
  const now = new Date().toISOString();
  try {
    // A payment for the Pro plan went through: first sign-up or a monthly renewal.
    let plans = [];
    try { plans = await allPlans(); } catch (e) { console.error('plan lookup failed', e.message); }
    const plan = ev.event === 'charge.success' ? matchPlan(d, plans) : null;
    if (plan && (metaOf(d).user_id || planCodeOf(d))) {
      const p = await findProfile(d);
      if (p) {
        const end = new Date(new Date(d.paid_at || Date.now()).getTime() + periodDays(plan.interval) * 86400000).toISOString();
        await upsertProfile({
          user_id: p.user_id, plan: 'pro', status: 'active', billing_customer_id: d.customer && d.customer.customer_code,
          current_period_end: later(p.current_period_end, end), updated_at: now,
        });
      }
    }
    // The subscription itself was created: remember its code so the person can manage it later.
    else if (ev.event === 'subscription.create' && plans.some((x) => x.plan_code === planCodeOf(d))) {
      const p = await findProfile(d);
      if (p) {
        await upsertProfile({
          user_id: p.user_id, plan: 'pro', status: 'active', billing_customer_id: d.customer && d.customer.customer_code,
          billing_subscription_id: d.subscription_code, billing_email_token: d.email_token,
          current_period_end: later(p.current_period_end, d.next_payment_date), updated_at: now,
        });
      }
    }
    // Cancelled: keep Pro until the end of the month already paid for.
    else if (ev.event === 'subscription.not_renew' || ev.event === 'subscription.disable') {
      const p = await findProfile(d);
      if (p) await upsertProfile({ user_id: p.user_id, status: ev.event === 'subscription.disable' ? 'cancelled' : 'non-renewing', updated_at: now });
    }
    // Renewal charge failed. Paystack does not retry, so give a short grace period to fix the card.
    else if (ev.event === 'invoice.payment_failed') {
      const p = await findProfile(d);
      if (p) await upsertProfile({ user_id: p.user_id, status: 'past_due', updated_at: now });
    }
  } catch (e) {
    console.error('webhook failed', e);
    return new Response('error', { status: 500 }); // Paystack will retry
  }
  return new Response('ok');
};
