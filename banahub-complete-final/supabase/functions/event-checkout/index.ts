// BANAHUB event tickets → Stripe Checkout (card, plus PayNow for SGD). Guests can buy; a signed-in member is linked.
// POST { event_id, ticket_id?, quantity, email?, name?, details?: { company, job_title, phone, attendees }, method?: 'card' | 'bank_transfer' }  →  { url } | { reserved, reference, bank }
// The price ALWAYS comes from public.event_tickets (or events.price_amount for events without ticket types).
// Payment is confirmed only by stripe-webhook (checkout.session.completed flips the pending transaction to completed).
import { db, json, paymentsReady, SITE_URL, STRIPE_KEY, stripe } from "../_shared/stripe.ts";

const ORIGINS = [SITE_URL, "https://banahub.com", "https://www.banahub.com"];
const cors = (req: Request) => {
  const o = req.headers.get("Origin") || "";
  const allow = ORIGINS.includes(o) || /^https:\/\/banahub-[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : SITE_URL;
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", Vary: "Origin" };
};
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const UUID = /^[0-9a-f-]{36}$/i;

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  // GET → is online payment ready? (no secrets: only true/false and a short reason code)
  if (req.method === "GET") {
    const r = await paymentsReady();
    const reason = r.ok ? null : String(r.reason || "").startsWith("key_error") ? "invalid_key" : r.reason;
    if (!r.ok) console.error("payments status", r.reason, "key shape:", ((STRIPE_KEY.match(/^(sk|rk|pk|mk|whsec)_(live_|test_)?/) || ["unrecognised"])[0]) + "… len " + STRIPE_KEY.length + (/\s|["']/.test(STRIPE_KEY) ? " (contains spaces or quotes)" : ""));
    return json({ ready: r.ok && r.card, card: r.card, paynow: r.paynow, reason }, 200, { ...headers, "Cache-Control": "no-store" });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
  try {
    const body = await req.json().catch(() => ({}));
    const eventId = String(body.event_id || ""), ticketId = body.ticket_id ? String(body.ticket_id) : null;
    if (!UUID.test(eventId) || (ticketId && !UUID.test(ticketId))) throw new HttpError(400, "Invalid event or ticket");
    let email = String(body.email || "").trim().toLowerCase().slice(0, 200);
    const name = String(body.name || "").trim().slice(0, 120);
    // sign-up details from the registration step (stored with the order; never used for pricing)
    const d0 = (body.details && typeof body.details === "object") ? body.details : {};
    const clip = (v: unknown, n: number) => { const t = String(v ?? "").trim(); return t ? t.slice(0, n) : null; };
    const phone = clip(d0.phone, 40);
    if (phone && !/^\+?[0-9 ()-]{6,40}$/.test(phone)) throw new HttpError(400, "Please enter a valid mobile number");
    const registration = { company: clip(d0.company, 160), job_title: clip(d0.job_title, 120), phone, attendees: clip(d0.attendees, 3000) };
    const hasReg = Object.values(registration).some(Boolean);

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

    const { data: ps } = await db.from("payment_settings").select("*").eq("id", 1).maybeSingle();
    const bankOn = !!(ps?.bank_transfer_enabled && (ps.account_number || ps.paynow_uen));

    // Bank transfer / PayNow to BANAHUB's own account: reserve the tickets, show the payment details and a reference
    if (body.method === "bank_transfer") {
      if (!bankOn) throw new HttpError(400, "Bank transfer is not available for this event. Please email hello@banahub.com.");
      if (!name || name.length < 2) throw new HttpError(400, "Please enter your full name");
      if (!email) throw new HttpError(400, "Please enter your email so we can send your ticket");
      const amount = Math.round(unit * qty * 100) / 100;
      const since = new Date(Date.now() - 10 * 60_000).toISOString();
      const { data: dup } = await db.from("transactions").select("reference, amount, currency, hold_until").eq("email", email).eq("item_id", eventId).eq("status", "reserved")
        .eq("payment_method", "bank_transfer").gte("created_at", since).limit(1);
      let ref = dup?.[0]?.reference as string | undefined, hold = dup?.[0]?.hold_until as string | undefined;
      if (!ref) {
        hold = new Date(Date.now() + (ps!.hold_days || 3) * 864e5).toISOString();
        for (let i = 0; i < 5 && !ref; i++) {
          const r = "BH-" + crypto.getRandomValues(new Uint32Array(1))[0].toString(36).toUpperCase().padStart(6, "0").slice(-6);
          const { error } = await db.from("transactions").insert({
            user_id: userId, email, buyer_name: name, type: "event_registration", item_type: "event", item_id: eventId, ticket_id: ticketId,
            quantity: qty, amount, currency, status: "reserved", payment_method: "bank_transfer", reference: r, hold_until: hold,
            registration: hasReg ? registration : null,
            revenue_source: "event", description: `${label}${qty > 1 ? ` × ${qty}` : ""} (${name})`,
          });
          if (!error) ref = r; else if (!/duplicate|unique/i.test(error.message)) throw error;
        }
        if (!ref) throw new Error("could not create reference");
        await db.from("admin_notifications").insert({ title: "Ticket reserved — bank transfer", body: `${name} <${email}>${registration.company ? ` (${registration.company})` : ""} reserved ${qty} × ${label} — ${currency} ${amount}. Reference ${ref}. Confirm in Admin OS → Payments when the money arrives.` });
      }
      return json({ reserved: true, reference: ref, amount, currency, quantity: qty, label, hold_until: hold,
        bank: { account_name: ps!.account_name, bank_name: ps!.bank_name, account_number: ps!.account_number, swift_code: ps!.swift_code, paynow_uen: ps!.paynow_uen, paynow_qr_url: ps!.paynow_qr_url, instructions: ps!.instructions } }, 200, headers);
    }

    const ready = await paymentsReady();
    if (!ready.ok || !ready.card) {
      console.error("event checkout unavailable", ready.reason);
      if (bankOn) return json({ error: "Card payment is not available right now. You can pay by bank transfer or PayNow instead.", code: "use_bank_transfer", bank_transfer: true }, 409, headers);
      return json({ error: "Online payment is not available yet. Reserve your place by email and we will send payment details.", code: "reserve_by_email", label, quantity: qty, amount: Math.round(unit * qty * 100) / 100, currency }, 503, headers);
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
    const { error: txErr } = await db.from("transactions").insert({
      user_id: userId, email: email || null, type: "event_registration", item_type: "event", item_id: eventId, ticket_id: ticketId,
      quantity: qty, amount: Math.round(unit * qty * 100) / 100, currency, stripe_session_id: session.id, status: "pending",
      buyer_name: name || null, registration: hasReg ? registration : null,
      revenue_source: "event", description: `${label}${qty > 1 ? ` × ${qty}` : ""}${name ? ` (${name})` : ""}`,
    });
    if (txErr) { await stripe.checkout.sessions.expire(session.id).catch(() => null); throw txErr; } // never send a buyer to a checkout we cannot record
    return json({ url: session.url }, 200, headers);
  } catch (e) {
    const err = e as HttpError & { raw?: { message?: string } };
    console.error("event-checkout", err?.message, err?.raw?.message);
    const status = err instanceof HttpError ? err.status : 500;
    return json({ error: status === 500 ? "Checkout could not start. Please try again or email hello@banahub.com." : err.message }, status, headers);
  }
});
