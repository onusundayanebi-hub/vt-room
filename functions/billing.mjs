// Starts a Paystack subscription checkout, confirms a payment, or opens the subscription management page.
import { Fail, json } from '../lib/lk.mjs';
import { allPlans, annualOn, matchPlan, metaOf, paystack, paystackOn, periodDays, planInfo, resetPlan } from '../lib/paystack.mjs';
import { authUser, getProfile, isPro, upsertProfile } from '../lib/supa.mjs';

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  try {
    if (!paystackOn()) throw new Fail('Billing is not set up on this site yet.', 503);
    const user = await authUser(req);
    if (!user) throw new Fail('Accounts are not set up on this site yet.', 503);
    const b = await req.json();
    const site = (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || process.env.URL || req.headers.get('origin') || '').replace(/\/$/, '');
    const profile = await getProfile(user.id);

    if (b.action === 'checkout') {
      if (isPro(profile) && profile.status !== 'cancelled' && profile.status !== 'non-renewing') throw new Fail('You are already on the Pro plan.', 409);
      // Remember who is paying, so the payment can be matched to this account even if Paystack's messages arrive in any order.
      await upsertProfile({ user_id: user.id, email: user.email.toLowerCase(), updated_at: new Date().toISOString() });
      const kind = b.plan === 'annual' ? 'annual' : 'monthly';
      if (kind === 'annual' && !annualOn()) throw new Fail('The yearly plan is not available yet.', 400);
      const start = (plan) => paystack('POST', '/transaction/initialize', {
        email: user.email, amount: plan.amount, currency: plan.currency, plan: plan.plan_code,
        callback_url: `${site}/?upgraded=1`,
        metadata: { user_id: user.id, plan_kind: kind, cancel_action: `${site}/` },
      });
      let t;
      try { t = await start(await planInfo(kind)); }
      catch (e) {
        // The remembered plan may have been archived or replaced: look it up again once before giving up.
        if (!(e instanceof Fail) || !/plan/i.test(e.message)) throw e;
        resetPlan();
        t = await start(await planInfo(kind));
      }
      return json({ url: t.authorization_url, reference: t.reference });
    }

    // Called when the person returns from Paystack: confirm with Paystack directly rather than waiting for the webhook.
    if (b.action === 'verify') {
      const ref = String(b.reference || '');
      if (!/^[\w.\-]{4,100}$/.test(ref)) throw new Fail('That payment reference is not valid.');
      const t = await paystack('GET', `/transaction/verify/${encodeURIComponent(ref)}`);
      if (t.status !== 'success') return json({ status: t.status });
      if (metaOf(t).user_id !== user.id) throw new Fail('That payment belongs to a different account.', 403);
      const plan = matchPlan(t, await allPlans());
      if (!plan) throw new Fail('That payment was not for the Pro plan.', 400);
      const end = new Date(new Date(t.paid_at || Date.now()).getTime() + periodDays(plan.interval) * 86400000);
      const keep = profile && profile.current_period_end && new Date(profile.current_period_end) > end ? profile.current_period_end : end.toISOString();
      await upsertProfile({
        user_id: user.id, email: user.email.toLowerCase(), plan: 'pro', status: 'active',
        billing_customer_id: t.customer && t.customer.customer_code, current_period_end: keep, updated_at: new Date().toISOString(),
      });
      return json({ status: 'success', periodEnd: keep });
    }

    if (b.action === 'portal') {
      if (!profile || !profile.billing_subscription_id) throw new Fail('Your subscription is still being set up. Try again in a minute.', 404);
      const m = await paystack('GET', `/subscription/${encodeURIComponent(profile.billing_subscription_id)}/manage/link`);
      return json({ url: m.link });
    }
    throw new Fail('Unknown action.');
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
};
