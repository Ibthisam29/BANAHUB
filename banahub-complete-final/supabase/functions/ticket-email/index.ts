// BANAHUB ticket confirmation email. Sent when a ticket payment is completed:
//  - automatically by the database trigger ticket_paid_email (header x-hook-secret), after Stripe confirms or an admin marks a transfer paid
//  - manually from Admin OS ("Send confirmation" / "Resend"), by an admin (JWT checked here)
// POST { tx_id }  →  { sent: true } | { sent: false, reason }
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SITE_URL = (Deno.env.get("SITE_URL") || "https://www.banahub.com").replace(/\/$/, "");
const RESEND = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const ORIGINS = [SITE_URL, "https://banahub.com", "https://www.banahub.com"];
const cors = (req: Request) => {
  const o = req.headers.get("Origin") || "";
  const allow = ORIGINS.includes(o) || /^https:\/\/banahub-[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : SITE_URL;
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hook-secret", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" };
};
const json = (b: unknown, s = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...h } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const UUID = /^[0-9a-f-]{36}$/i;
const sgt = (d: string | null, o: Intl.DateTimeFormatOptions) => d ? new Date(d).toLocaleString("en-SG", { ...o, timeZone: "Asia/Singapore" }) : "";
const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const b64 = (s: string) => { const u = new TextEncoder().encode(s); let r = ""; for (let i = 0; i < u.length; i += 0x8000) r += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(r); };

async function authorised(req: Request) {
  const hook = req.headers.get("x-hook-secret");
  if (hook) { const { data } = await db.from("hook_secrets").select("secret").eq("name", "ticket_email").maybeSingle(); return !!data?.secret && data.secret === hook; }
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const { data } = await db.auth.getUser(token); if (!data?.user) return false;
  const { data: u } = await db.from("users").select("role, blocked").eq("id", data.user.id).maybeSingle();
  return u?.role === "admin" && !u.blocked;
}

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
  let txId = "";
  try {
    if (!(await authorised(req))) return json({ error: "Not allowed" }, 403, headers);
    const body = await req.json().catch(() => ({}));
    txId = String(body.tx_id || "");
    if (!UUID.test(txId)) return json({ error: "Invalid transaction" }, 400, headers);
    const { data: tx } = await db.from("transactions").select("*").eq("id", txId).maybeSingle();
    if (!tx || tx.item_type !== "event") return json({ error: "Ticket order not found" }, 404, headers);
    if (tx.status !== "completed") return json({ sent: false, reason: "Payment is not confirmed yet" }, 409, headers);
    if (!tx.email) return json({ sent: false, reason: "No email on this order" }, 400, headers);
    const fail = async (reason: string) => { await db.from("transactions").update({ confirmation_error: reason.slice(0, 300) }).eq("id", txId); return json({ sent: false, reason }, 200, headers); };
    if (!RESEND) return await fail("Email is not connected (RESEND_API_KEY missing in Supabase secrets)");

    const [{ data: ev }, { data: tk }, { data: st }] = await Promise.all([
      db.from("events").select("id, title, event_date, end_date, location, format, slug, page_url").eq("id", tx.item_id).maybeSingle(),
      tx.ticket_id ? db.from("event_tickets").select("name, description").eq("id", tx.ticket_id).maybeSingle() : Promise.resolve({ data: null }),
      db.from("site_settings").select("value").eq("key", "email").maybeSingle(),
    ]);
    if (!ev) return await fail("Event not found");
    const cfg = { from_email: "hello@banahub.com", from_name: "BANAHUB", reply_to: "hello@banahub.com", ...(st?.value || {}) };
    const url = ev.page_url && /^\/[a-z0-9\-\/]*$/i.test(ev.page_url) ? SITE_URL + ev.page_url : `${SITE_URL}/events/${encodeURIComponent(ev.slug || ev.id)}`;
    const when = ev.event_date ? `${sgt(ev.event_date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ${sgt(ev.event_date, { hour: "numeric", minute: "2-digit" })} SGT` : "Date to be announced";
    const qty = tx.quantity || 1, ref = tx.reference || String(tx.id).slice(0, 8).toUpperCase();
    const paid = `${tx.currency || "SGD"} ${Number(tx.amount || 0).toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const method = tx.payment_method === "bank_transfer" ? "Bank transfer / PayNow" : tx.payment_method === "paynow" ? "PayNow" : tx.payment_method === "card" ? "Card" : "Online payment";
    const name = (tx.buyer_name || "").trim();
    const row = (l: string, v: string) => v ? `<tr><td style="padding:8px 0;color:#4a524d;width:38%;vertical-align:top">${esc(l)}</td><td style="padding:8px 0;font-weight:bold;color:#1b1c1a">${esc(v)}</td></tr>` : "";
    const html = `<!doctype html><html><body style="margin:0;background:#f3f5f2;font-family:Arial,Helvetica,sans-serif;color:#1b1c1a">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;overflow:hidden">
<tr><td style="background:#003527;padding:18px 26px;color:#fff;font-weight:bold;letter-spacing:.08em">BANAHUB</td></tr>
<tr><td style="padding:28px 26px 8px;font-size:15px;line-height:1.6">
<p style="margin:0 0 6px;color:#0a5c40;font-weight:bold;font-size:12px;letter-spacing:.12em;text-transform:uppercase">Payment received · You're registered</p>
<h1 style="margin:0 0 14px;font-family:Georgia,serif;font-weight:normal;font-size:26px;line-height:1.25;color:#003527">${esc(ev.title)}</h1>
<p style="margin:0 0 18px">${name ? `Hi ${esc(name.split(" ")[0])},` : "Hello,"}<br>Thank you — we've received your payment and your ${qty > 1 ? "tickets are" : "ticket is"} confirmed.</p>
<table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e3e7e2;border-bottom:1px solid #e3e7e2;font-size:14px;margin-bottom:18px">
${row("Ticket", `${tk?.name || "Admission"}${qty > 1 ? ` × ${qty}` : ""}`)}${row("Name", name)}${row("Date", when)}${row("Venue", ev.location || "")}${row("Format", ev.format || "")}
${row("Amount paid", paid)}${row("Payment method", method)}${row("Order reference", ref)}</table>
${tk?.description ? `<p style="margin:0 0 16px;color:#4a524d;font-size:14px">Includes: ${esc(tk.description)}</p>` : ""}
<p style="margin:0 0 18px;font-size:14px;color:#4a524d">Please keep this email — show it or quote your reference <b>${esc(ref)}</b> at registration. A calendar invite is attached.</p>
<p style="margin:22px 0"><a href="${esc(url)}" style="background:#003527;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">View event details</a></p>
<p style="margin:0 0 22px;font-size:14px">Questions? Reply to this email or write to <a href="mailto:hello@banahub.com" style="color:#0a5c40">hello@banahub.com</a>.</p>
</td></tr>
<tr><td style="padding:16px 26px;background:#f7f8f5;font-size:11.5px;color:#4a524d;line-height:1.5">Bana Private Limited (UEN 201933473Z), Singapore. This is a payment and registration confirmation for the event above.</td></tr>
</table></td></tr></table></body></html>`;
    const text = `Payment received — you're registered\n\n${ev.title}\nTicket: ${tk?.name || "Admission"}${qty > 1 ? ` x ${qty}` : ""}\nDate: ${when}\n${ev.location ? `Venue: ${ev.location}\n` : ""}Amount paid: ${paid} (${method})\nReference: ${ref}\n\nEvent details: ${url}\nQuestions: hello@banahub.com`;
    const attachments: { filename: string; content: string }[] = [];
    if (ev.event_date) {
      const start = new Date(ev.event_date), end = ev.end_date ? new Date(ev.end_date) : new Date(start.getTime() + 3 * 3600e3);
      const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//BANAHUB//Events//EN", "METHOD:PUBLISH", "BEGIN:VEVENT", `UID:${tx.id}@banahub.com`, `DTSTAMP:${icsDate(new Date())}`,
        `DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`, `SUMMARY:${icsText(ev.title)}`, `LOCATION:${icsText(ev.location || "")}`, `URL:${url}`,
        `DESCRIPTION:${icsText(`Ticket: ${tk?.name || "Admission"}${qty > 1 ? ` x ${qty}` : ""}. Reference ${ref}. ${url}`)}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
      attachments.push({ filename: "event.ics", content: b64(ics) });
    }
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json", "Idempotency-Key": `ticket-${tx.id}-${body.resend ? Date.now() : "first"}` },
      body: JSON.stringify({ from: `${cfg.from_name} <${cfg.from_email}>`, to: [tx.email], reply_to: cfg.reply_to || undefined, subject: `Confirmed: ${ev.title} — ${tk?.name || "ticket"}${qty > 1 ? ` × ${qty}` : ""}`, html, text, attachments, tags: [{ name: "type", value: "ticket_confirmation" }] }),
    });
    if (!r.ok) { const t = (await r.text()).slice(0, 300); console.error("resend", r.status, t); return await fail(`Email provider error (${r.status}): ${t}`); }
    await db.from("transactions").update({ confirmation_sent_at: new Date().toISOString(), confirmation_error: null }).eq("id", txId);
    return json({ sent: true }, 200, headers);
  } catch (e) {
    console.error("ticket-email", (e as Error).message);
    if (UUID.test(txId)) await db.from("transactions").update({ confirmation_error: String((e as Error).message).slice(0, 300) }).eq("id", txId);
    return json({ sent: false, reason: "Could not send the confirmation" }, 500, headers);
  }
});
