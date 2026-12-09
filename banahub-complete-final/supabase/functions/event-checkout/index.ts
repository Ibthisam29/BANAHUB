// BANAHUB event tickets → Stripe Checkout (card, plus PayNow for SGD). Guests can buy; a signed-in member is linked.
// POST { event_id, ticket_id?, quantity, email?, name? }  →  { url }
// The price ALWAYS comes from public.event_tickets (or events.price_amount for events without ticket types).
// Payment is confirmed only by stripe-webhook (checkout.session.completed flips the pending transaction to completed).
import { db, json, paymentsReady, SITE_URL, stripe } from "../_shared/stripe.ts";

const ORIGINS = [SITE_URL, "https://banahub.com", "https://www.banahub.com"];
const cors = (req: Request) => {
  const o = req.headers.get("Origin") || "";
  const allow = ORIGINS.includes(o) || /^https:\/\/banahub-[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : SITE_URL;
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" };
};
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const UUID = /^[0-9a-f-]{36}$/i;

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
  try {
    const body = await req.json().catch(() => ({}));
    const eventId = String(body.event_id || ""), ticketId = body.ticket_id ? String(body.ticket_id) : null;
    if (!UUID.test(eventId) || (ticketId && !UUID.test(ticketId))) throw new HttpError(400, "Invalid event or ticket");
    let email = String(body.email || "").trim().toLowerCase().slice(0, 200);
    const name = String(body.name || "").trim().slice(0, 120);

    let userId: string | null = null;
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (token && token.split(".").length === 3) {
      const { data } = await db.auth.getUser(token).catch(() => ({ data: null }));
      if (data?.user) { userId = data.user.id; email = email || (data.user.email || ""); }
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Please enter a valid email");

    const { data: ev } = await db.from("events").select("id, title, event_date, end_date, published, invite_only, price_amount, currency, slug").eq("id", eventId).maybeSingle();
    if (!ev || !ev.published) throw new HttpError(404, "Event not found");
    if (ev.invite_only) throw new HttpError(400, "This event is by invitation only");
    if (new Date(ev.end_date || ev.event_date).getTime() < Date.now()) throw new HttpError(400, "This event has ended");

    let label = ev.title, unit = Number(ev.price_amount || 0), currency = String(ev.currency || "SGD").toUpperCase(), maxPer = 10, remaining: number | null = null;
    if (ticketId) {
      const { data: t } = await db.from("event_tickets").select("*").eq("id", ticketId).eq("event_id", eventId).maybeSingle();
      if (!t || !t.active) throw new HttpError(404, "This ticket is not available");
      const now = Date.now();
      if (t.sales_start && new Date(t.sales_start).getTime() > now) throw new HttpError(400, "Sales for this ticket have not started yet");
      if (t.sales_end && new Date(t.sales_end).getTime() < now) throw new HttpError(400, "Sales for this ticket have ended");
      label = `${ev.title} — ${t.name}`; unit = Number(t.price_amount); currency = t.currency; maxPer = t.max_per_order;
      if (t.quantity != null) {
        const { data: av } = await db.rpc("event_ticket_availability", { p_event: eventId });
        remaining = (av || []).find((a: { ticket_id: string }) => a.ticket_id === t.id)?.remaining ?? t.quantity;
      }
    }
    const qty = Math.max(1, Math.min(maxPer, Math.floor(Number(body.quantity) || 1)));
    if (remaining != null && qty > remaining) throw new HttpError(409, remaining > 0 ? `Only ${remaining} left for this ticket` : "This ticket is sold out");
    if (!(unit > 0)) throw new HttpError(400, "This ticket is free — use the registration link on the event page");

    const ready = await paymentsReady();
    if (!ready.ok || !ready.card) {
      console.error("event checkout unavailable", ready.reason);
      throw new HttpError(503, "Online ticket payment is not available just yet. Please email hello@banahub.com to reserve your place.");
    }
    const methods = currency === "SGD" && ready.paynow ? ["card", "paynow"] : ["card"];
    const back = `${SITE_URL}/events/${encodeURIComponent(ev.slug || ev.id)}`;
    const meta = { item_type: "event", item_id: eventId, event_id: eventId, ticket_id: ticketId || "", quantity: String(qty), user_id: userId || "", product_family: "event" };
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: methods as ("card" | "paynow")[],
      customer_email: email || undefined,
      line_items: [{ quantity: qty, price_data: { currency: currency.toLowerCase(), unit_amount: Math.round(unit * 100), product_data: { name: label.slice(0, 250) } } }],
      metadata: meta, payment_intent_data: { metadata: meta, description: label.slice(0, 250) },
      success_url: `${SITE_URL}/payment-success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${back}?checkout=cancelled`,
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60, // within the 35-minute hold in event_ticket_availability
    });
    await db.from("transactions").insert({
      user_id: userId, email: email || null, type: "event_registration", item_type: "event", item_id: eventId, ticket_id: ticketId,
      quantity: qty, amount: Math.round(unit * qty * 100) / 100, currency, stripe_session_id: session.id, status: "pending",
      revenue_source: "event", description: `${label}${qty > 1 ? ` × ${qty}` : ""}${name ? ` (${name})` : ""}`,
    });
    return json({ url: session.url }, 200, headers);
  } catch (e) {
    const err = e as HttpError & { raw?: { message?: string } };
    console.error("event-checkout", err?.message, err?.raw?.message);
    const status = err instanceof HttpError ? err.status : 500;
    return json({ error: status === 500 ? "Checkout could not start. Please try again or email hello@banahub.com." : err.message }, status, headers);
  }
});
