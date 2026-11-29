// BANAHUB Paid Workspace billing (separate from the $8 / $88 membership). POST JSON, signed-in users only.
//   { action: "summary",  workspace_id }                                  → plan, status, next invoice, invoices
//   { action: "checkout", workspace_id, period: "monthly"|"annual", method: "card"|"paynow" } → { url }
//   { action: "portal",   workspace_id }                                  → Stripe Customer Portal { url }
// Only the company founder-admin (or BANAHUB staff) can buy or manage the plan. Prices come from public.workspace_plans
// or the workspace's custom engagement price (Admin) — never from the browser. Access is granted only by stripe-webhook.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { db, json, round2, SITE_URL, Stripe, stripe } from "../_shared/stripe.ts";

const ORIGINS = [SITE_URL, "https://banahub.com", "https://www.banahub.com"];
const cors = (req: Request) => {
  const o = req.headers.get("Origin") || "";
  const allow = ORIGINS.includes(o) || /^https:\/\/banahub-[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : SITE_URL;
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" };
};
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const UUID = /^[0-9a-f-]{36}$/i;

type Plan = { id: string; code: string; name: string; monthly_price: number | null; annual_price: number | null; currency: string; trial_days: number; active: boolean;
  stripe_product_id: string | null; stripe_price_monthly: string | null; stripe_price_annual: string | null; stripe_price_monthly_amount: number | null; stripe_price_annual_amount: number | null };

async function ensureProduct(plan: Plan) {
  if (plan.stripe_product_id) return plan.stripe_product_id;
  const found = await stripe.products.search({ query: `metadata['plan_code']:'${plan.code}' AND metadata['product_family']:'workspace'` }).catch(() => null);
  const id = found?.data?.[0]?.id ?? (await stripe.products.create({ name: `BANAHUB ${plan.name}`, metadata: { product_family: "workspace", plan_code: plan.code, plan_id: plan.id } })).id;
  await db.from("workspace_plans").update({ stripe_product_id: id }).eq("id", plan.id);
  return id;
}
async function ensurePrice(plan: Plan, period: "monthly" | "annual") {
  const amount = Number(period === "annual" ? plan.annual_price : plan.monthly_price);
  if (!(amount > 0)) throw new HttpError(400, "This plan is not available for that billing period yet — contact BANAHUB");
  const stored = period === "annual" ? plan.stripe_price_annual : plan.stripe_price_monthly;
  if (stored && Number(period === "annual" ? plan.stripe_price_annual_amount : plan.stripe_price_monthly_amount) === amount) return stored;
  const product = await ensureProduct(plan);
  const cents = Math.round(amount * 100);
  const lookup = `banahub_workspace_${plan.code}_${period}_${plan.currency.toLowerCase()}_${cents}`;
  const existing = await stripe.prices.list({ lookup_keys: [lookup], limit: 1 });
  const price = existing.data[0] ?? await stripe.prices.create({
    product, currency: plan.currency.toLowerCase(), unit_amount: cents, recurring: { interval: period === "annual" ? "year" : "month" },
    lookup_key: lookup, nickname: `${plan.name} — ${period}`, metadata: { product_family: "workspace", plan_code: plan.code, billing_period: period },
  });
  await db.from("workspace_plans").update(period === "annual" ? { stripe_price_annual: price.id, stripe_price_annual_amount: amount } : { stripe_price_monthly: price.id, stripe_price_monthly_amount: amount }).eq("id", plan.id);
  return price.id;
}
async function customerFor(user: { id: string; email?: string }, name: string | null, ws: { id: string; name: string }, existing: string | null) {
  if (existing) return existing;
  const { data: m } = await db.from("memberships").select("stripe_customer_id").eq("user_id", user.id).maybeSingle();
  if (m?.stripe_customer_id) return m.stripe_customer_id;
  const found = await stripe.customers.search({ query: `metadata['user_id']:'${user.id}'` }).catch(() => null);
  return found?.data?.[0]?.id ?? (await stripe.customers.create({ email: user.email, name: name || undefined, metadata: { user_id: user.id, organisation: ws.name }, preferred_locales: ["en"] })).id;
}

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
  try {
    const auth = req.headers.get("Authorization") || "";
    const { data: a } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    const user = a?.user; if (!user) throw new HttpError(401, "Please sign in first");
    const b = await req.json().catch(() => ({}));
    const wsId = String(b.workspace_id || ""); if (!UUID.test(wsId)) throw new HttpError(400, "Invalid workspace");
    // role is evaluated by the database as this user (same rules as RLS)
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: role } = await asUser.rpc("ws_role", { p_ws: wsId });
    if (!role) throw new HttpError(404, "Workspace not found");
    const manage = ["founder_admin", "advisor", "admin"].includes(role);
    const { data: ws } = await db.from("workspaces").select("id, name, plan_id, trial_days, custom_price_monthly, custom_price_annual, custom_currency, status").eq("id", wsId).single();
    if (!ws) throw new HttpError(404, "Workspace not found");
    const { data: sub } = await db.from("workspace_subscriptions").select("*").eq("workspace_id", wsId).maybeSingle();
    const { data: plan } = await db.from("workspace_plans").select("*").eq(ws.plan_id ? "id" : "code", ws.plan_id || "paid_workspace").maybeSingle();
    const { data: st } = await asUser.rpc("ws_status", { p_ws: wsId });

    if (b.action === "summary") {
      let invoices: unknown[] = []; let next: unknown = null;
      if (sub?.stripe_subscription_id) {
        const list = await stripe.invoices.list({ subscription: sub.stripe_subscription_id, limit: 24 });
        invoices = list.data.filter((i) => i.status !== "draft").map((i) => ({ id: i.id, number: i.number, status: i.status, total: round2((i.total || 0) / 100),
          amount_due: round2((i.amount_remaining || 0) / 100), currency: (i.currency || "sgd").toUpperCase(), created: i.created, due_date: i.due_date,
          hosted_invoice_url: i.hosted_invoice_url, invoice_pdf: i.invoice_pdf }));
        if (sub.status !== "cancelled") {
          const up = await stripe.invoices.retrieveUpcoming({ subscription: sub.stripe_subscription_id }).catch(() => null);
          if (up) next = { date: up.next_payment_attempt || up.period_end, amount: round2((up.amount_due || 0) / 100), currency: (up.currency || "sgd").toUpperCase() };
        }
      }
      const cur = ws.custom_currency || plan?.currency || "SGD";
      return json({
        role, can_manage: manage, status: st, subscription: sub ? { ...sub, stripe_customer_id: undefined } : null,
        plan: plan ? { name: plan.name, description: plan.description, currency: cur, seat_limit: plan.seat_limit, agent_msg_cap: plan.agent_msg_cap,
          monthly_price: ws.custom_price_monthly ?? plan.monthly_price, annual_price: ws.custom_price_annual ?? plan.annual_price,
          trial_days: ws.trial_days ?? plan.trial_days, custom: ws.custom_price_monthly != null || ws.custom_price_annual != null } : null,
        next_invoice: next, invoices,
      }, 200, headers);
    }

    if (!manage) throw new HttpError(403, "Only the company founder-admin can manage this plan");

    if (b.action === "checkout") {
      if (!plan || !plan.active) throw new HttpError(400, "The Paid Workspace plan is not available right now");
      if (ws.status === "closed") throw new HttpError(400, "This workspace is closed");
      if (sub?.stripe_subscription_id && ["active", "trialing", "past_due"].includes(sub.status)) throw new HttpError(409, "This workspace already has a paid plan — use Manage billing");
      if (sub?.source === "manual" && st === "active") throw new HttpError(409, "BANAHUB has already granted access to this workspace");
      const period = b.period === "annual" ? "annual" : "monthly";
      const method = b.method === "paynow" ? "paynow" : "card";
      const custom = period === "annual" ? ws.custom_price_annual : ws.custom_price_monthly;
      const currency = (ws.custom_currency || plan.currency || "SGD").toLowerCase();
      if (method === "paynow" && currency !== "sgd") throw new HttpError(400, "PayNow is available for SGD prices only");
      // no second trial: a workspace already on (or past) its free trial pays from day one
      const trial = sub?.trial_ends_at ? 0 : Number(ws.trial_days ?? plan.trial_days ?? 0);
      const product = await ensureProduct(plan as Plan);
      const item: Stripe.SubscriptionCreateParams.Item & Stripe.Checkout.SessionCreateParams.LineItem = custom != null && Number(custom) > 0
        ? { price_data: { currency, product, unit_amount: Math.round(Number(custom) * 100), recurring: { interval: period === "annual" ? "year" : "month" } }, quantity: 1 } as never
        : { price: await ensurePrice(plan as Plan, period), quantity: 1 };
      const { data: prof } = await db.from("users").select("full_name").eq("id", user.id).maybeSingle();
      const customer = await customerFor({ id: user.id, email: user.email }, prof?.full_name ?? null, ws, sub?.stripe_customer_id ?? null);
      const meta = { product_family: "workspace", workspace_id: ws.id, plan_code: plan.code, billing_period: period, user_id: user.id, payment_method: method };
      await db.from("workspace_subscriptions").update({ stripe_customer_id: customer }).eq("workspace_id", ws.id);
      const back = `${SITE_URL}/workspace/${ws.id}/billing`;
      if (method === "card") {
        const s = await stripe.checkout.sessions.create({
          mode: "subscription", customer, client_reference_id: user.id, payment_method_types: ["card"], line_items: [item],
          subscription_data: { metadata: meta, description: `${plan.name} — ${ws.name} (${period})`, ...(trial > 0 ? { trial_period_days: trial } : {}) },
          metadata: meta, allow_promotion_codes: false, billing_address_collection: "auto", customer_update: { address: "auto", name: "auto" },
          success_url: `${back}?status=success`, cancel_url: `${back}?status=cancelled`,
        });
        return json({ url: s.url }, 200, headers);
      }
      // PayNow: Stripe can't auto-charge PayNow, so each period is an invoice payable by PayNow QR (or card)
      const s = await stripe.subscriptions.create({
        customer, items: [item as Stripe.SubscriptionCreateParams.Item], collection_method: "send_invoice", days_until_due: 7,
        payment_settings: { payment_method_types: ["paynow", "card"] }, description: `${plan.name} — ${ws.name} (${period})`, metadata: meta, expand: ["latest_invoice"],
        ...(trial > 0 ? { trial_period_days: trial } : {}),
      }, { idempotencyKey: `ws-paynow-${ws.id}-${period}-${new Date().toISOString().slice(0, 13)}` });
      let inv = s.latest_invoice as Stripe.Invoice | null;
      if (inv && inv.status === "draft") inv = await stripe.invoices.finalizeInvoice(inv.id);
      if (trial > 0 && !inv?.hosted_invoice_url) return json({ url: `${back}?status=trial` }, 200, headers);
      if (!inv?.hosted_invoice_url) throw new HttpError(502, "Invoice could not be created. Please try again.");
      return json({ url: inv.hosted_invoice_url }, 200, headers);
    }

    if (b.action === "portal") {
      const customer = sub?.stripe_customer_id; if (!customer) throw new HttpError(400, "No billing account for this workspace yet");
      const s = await stripe.billingPortal.sessions.create({ customer, return_url: `${SITE_URL}/workspace/${ws.id}/billing` });
      return json({ url: s.url }, 200, headers);
    }
    throw new HttpError(400, "Unknown action");
  } catch (e) {
    const err = e as HttpError & { raw?: { message?: string } };
    console.error("workspace-billing", err?.message, err?.raw?.message);
    const status = err instanceof HttpError ? err.status : 500;
    return json({ error: status === 500 ? "Billing is temporarily unavailable. Please try again or contact BANAHUB." : err.message }, status, headers);
  }
});
