// Shared Stripe + Supabase helpers for BANAHUB billing Edge Functions.
// Secrets (Supabase → Edge Functions → Secrets): STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, SITE_URL
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
import Stripe from "npm:stripe@17.4.0";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

// Created on first use, so a missing key never crashes the function at start-up (which broke CORS and hid the reason).
export const STRIPE_KEY = (Deno.env.get("STRIPE_SECRET_KEY") ?? "").trim();
let _stripe: Stripe | null = null;
export class StripeNotConfigured extends Error { constructor() { super("Online payments are not connected yet (STRIPE_SECRET_KEY is missing)."); } }
function client(): Stripe {
  if (!STRIPE_KEY) throw new StripeNotConfigured();
  return _stripe ??= new Stripe(STRIPE_KEY, { apiVersion: "2024-11-20.acacia", httpClient: Stripe.createFetchHttpClient() });
}
export const stripe = new Proxy({} as Stripe, { get: (_t, k) => (client() as unknown as Record<string | symbol, unknown>)[k] });

// Can this account take payments right now? Cached for 5 minutes per function instance.
let _ready: { at: number; v: { ok: boolean; card: boolean; paynow: boolean; reason?: string } } | null = null;
export async function paymentsReady() {
  if (_ready && Date.now() - _ready.at < 300_000) return _ready.v;
  let v: { ok: boolean; card: boolean; paynow: boolean; reason?: string };
  if (!STRIPE_KEY) v = { ok: false, card: false, paynow: false, reason: "not_configured" };
  else {
    try {
      const a = await client().accounts.retrieve();
      const caps = (a.capabilities || {}) as Record<string, string>;
      v = { ok: !!a.charges_enabled, card: caps.card_payments === "active", paynow: caps.paynow_payments === "active", reason: a.charges_enabled ? undefined : "account_not_activated" };
    } catch (e) { v = { ok: false, card: false, paynow: false, reason: "key_error: " + (e as Error).message }; }
  }
  _ready = { at: Date.now(), v };
  return v;
}
export const cryptoProvider = Stripe.createSubtleCryptoProvider();
export const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
export const SITE_URL = (Deno.env.get("SITE_URL") || "https://banahub.com").replace(/\/$/, "");
export { Stripe };

export const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...extra } });

// monthly-equivalent value of a recurring price, in major units
export function mrrOf(price: Stripe.Price | null | undefined, qty = 1): number {
  if (!price || !price.unit_amount || !price.recurring) return 0;
  const amt = (price.unit_amount / 100) * qty;
  const n = price.recurring.interval_count || 1;
  switch (price.recurring.interval) {
    case "year": return round2(amt / (12 * n));
    case "month": return round2(amt / n);
    case "week": return round2((amt * 52) / (12 * n));
    default: return round2((amt * 365) / (12 * n));
  }
}
export const round2 = (n: number) => Math.round(n * 100) / 100;
export const ts = (s?: number | null) => (s ? new Date(s * 1000).toISOString() : null);
