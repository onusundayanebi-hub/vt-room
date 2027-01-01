// Public, non-secret settings the page needs to show sign-in options and plan details.
import { json } from '../lib/lk.mjs';
import { authConfigured, SUPA } from '../lib/supa.mjs';
import { annualOn, paystackOn, planInfo, priceLabel } from '../lib/paystack.mjs';

export default async () => {
  let label = process.env.PRO_PRICE_LABEL || '';
  if (!label && paystackOn()) { try { label = priceLabel(await planInfo()); } catch { /* shown without a price */ } }
  let annualLabel = process.env.PRO_PRICE_LABEL_ANNUAL || '', save = 0, annual = false;
  if (paystackOn() && annualOn()) {
    try {
      const [m, y] = await Promise.all([planInfo('monthly'), planInfo('annual')]);
      annual = true; if (!annualLabel) annualLabel = priceLabel(y);
      save = Math.max(0, Math.round((1 - y.amount / (m.amount * 12)) * 100));
    } catch { /* yearly plan not usable */ }
  }
  return json({
    annual, annualLabel: annualLabel || 'billed yearly', annualSave: save,
    auth: authConfigured(),
    supabaseUrl: authConfigured() ? SUPA : '',
    supabaseAnonKey: authConfigured() ? process.env.SUPABASE_ANON_KEY : '',
    providers: (process.env.AUTH_PROVIDERS || '').split(',').map((s) => s.trim()).filter(Boolean),
    billing: paystackOn(),
    proLabel: label || 'billed monthly',
    freeMinutes: Number(process.env.FREE_MINUTES || 40),
  });
};
