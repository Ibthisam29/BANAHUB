// BANAHUB workspace notifications (Resend). POST JSON, signed-in workspace members. Each action checks the caller's role
// and builds the email on the server — the browser never chooses recipients or content. Nothing is ever sent to investors.
//   { action: "invite",           workspace_id, email }                 founder-admin / staff → the invited person
//   { action: "approval_request", workspace_id, campaign_id, what }     staff or founder-admin → the other side (founder-admins or advisor)
//   { action: "update_published", workspace_id, update_id }             staff → company team (weekly update)
//   { action: "meeting",          workspace_id, campaign_investor_id }  staff → company team, with a calendar invite (.ics)
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SITE_URL = (Deno.env.get("SITE_URL") || "https://banahub.com").replace(/\/$/, "");
const RESEND = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const ORIGINS = [SITE_URL, "https://banahub.com", "https://www.banahub.com"];
const cors = (req: Request) => {
  const o = req.headers.get("Origin") || "";
  const allow = ORIGINS.includes(o) || /^https:\/\/banahub-[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : SITE_URL;
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" };
};
const encodeBase64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const UUID = /^[0-9a-f-]{36}$/i;
const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[a-z]{2,}$/i;
const DISCLAIMER = "BANAHUB is an advisory firm and is not licensed by the Monetary Authority of Singapore. Nothing here is financial advice or an offer of securities; no investor meeting, reply or funding outcome is guaranteed.";

async function send(to: string[], subject: string, bodyHtml: string, attachments?: { filename: string; content: string }[]) {
  if (!RESEND) return { sent: false, reason: "Email is not connected (RESEND_API_KEY)" };
  const { data: s } = await db.from("site_settings").select("value").eq("key", "email").maybeSingle();
  const cfg = { from_email: "hello@banahub.com", from_name: "BANAHUB", reply_to: "", ...(s?.value || {}) };
  const html = `<!doctype html><html><body style="margin:0;background:#f3f5f2;font-family:Arial,sans-serif;color:#1b1c1a"><table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#003527;padding:16px 26px;color:#fff;font-weight:bold;letter-spacing:.06em">BANAHUB</td></tr>
<tr><td style="padding:26px;font-size:15px;line-height:1.6">${bodyHtml}</td></tr>
<tr><td style="padding:16px 26px;background:#f7f8f5;font-size:11.5px;color:#4a524d;line-height:1.5">${esc(DISCLAIMER)}</td></tr></table></td></tr></table></body></html>`;
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `${cfg.from_name} <${cfg.from_email}>`, to, subject, html, reply_to: cfg.reply_to || undefined, attachments }) });
  if (!r.ok) { console.error("resend", r.status, (await r.text()).slice(0, 300)); return { sent: false, reason: "Email provider error" }; }
  return { sent: true };
}
const btn = (href: string, label: string) => `<p style="margin:22px 0"><a href="${esc(href)}" style="background:#003527;color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-weight:bold">${esc(label)}</a></p>`;
async function emailsOf(ws: string, roles: string[]) {
  const { data } = await db.from("workspace_members").select("users(email)").eq("workspace_id", ws).eq("status", "active").in("role", roles);
  return (data || []).map((r: any) => r.users?.email).filter((e: string) => e && EMAIL.test(e));
}

Deno.serve(async (req) => {
  const h = { ...cors(req), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  const out = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: h });
  try {
    const auth = req.headers.get("Authorization") || "";
    const { data: a } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    if (!a?.user) throw new HttpError(401, "Please sign in");
    const b = await req.json().catch(() => ({}));
    const wsId = String(b.workspace_id || ""); if (!UUID.test(wsId)) throw new HttpError(400, "Invalid workspace");
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: role } = await asUser.rpc("ws_role", { p_ws: wsId });
    if (!role) throw new HttpError(404, "Workspace not found");
    const staff = role === "admin" || role === "advisor";
    const { data: ws } = await db.from("workspaces").select("id, name, advisor_id").eq("id", wsId).single();
    if (!ws) throw new HttpError(404, "Workspace not found");
    const link = `${SITE_URL}/workspace/${ws.id}`;

    if (b.action === "invite") {
      if (!staff && role !== "founder_admin") throw new HttpError(403, "Only the founder-admin can invite");
      const email = String(b.email || "").trim().toLowerCase(); if (!EMAIL.test(email)) throw new HttpError(400, "Invalid email");
      const { data: inv } = await db.from("workspace_members").select("id").eq("workspace_id", wsId).eq("invited_email", email).eq("status", "invited").maybeSingle();
      if (!inv) throw new HttpError(404, "Add the invitation in Team first");
      return out(await send([email], `You're invited to the ${ws.name} workspace on BANAHUB`,
        `<p>You have been invited to join the <b>${esc(ws.name)}</b> workspace on FundMatch by BANAHUB.</p><p>Sign in (or create your account) with <b>${esc(email)}</b> and the invitation is accepted automatically.</p>${btn(`${SITE_URL}/login?next=${encodeURIComponent("/workspace/" + ws.id)}`, "Open the workspace")}`));
    }

    if (b.action === "approval_request") {
      if (!staff && role !== "founder_admin") throw new HttpError(403, "Not permitted");
      const { data: c } = await db.from("campaigns").select("id, name, advisor_id").eq("id", String(b.campaign_id || "")).eq("workspace_id", wsId).maybeSingle();
      if (!c) throw new HttpError(404, "Campaign not found");
      const what = b.what === "list" ? "the investor list" : "outreach messages";
      let to: string[] = [];
      if (staff) to = await emailsOf(wsId, ["founder_admin"]);
      else { const ids = [c.advisor_id, ws.advisor_id].filter(Boolean); const { data } = ids.length ? await db.from("users").select("email").in("id", ids) : { data: [] }; to = (data || []).map((u: any) => u.email).filter(Boolean); }
      if (!to.length) throw new HttpError(400, "No approver to notify yet");
      return out(await send(to, `Approval needed: ${what} — ${c.name}`,
        `<p>Your approval is needed for <b>${esc(what)}</b> in the campaign <b>${esc(c.name)}</b> (${esc(ws.name)}).</p><p>Nothing is sent to any investor until both the company and the BANAHUB advisor approve.</p>${btn(`${link}/campaign/${c.id}`, "Review and approve")}`));
    }

    if (b.action === "update_published") {
      if (!staff) throw new HttpError(403, "Only the BANAHUB advisor publishes updates");
      const { data: u } = await db.from("campaign_updates").select("id, campaign_id, week_start, body, next_steps, blockers, status, campaigns(name)").eq("id", String(b.update_id || "")).eq("workspace_id", wsId).maybeSingle();
      if (!u || u.status !== "published") throw new HttpError(400, "Publish the update first");
      const to = await emailsOf(wsId, ["founder_admin", "editor", "viewer"]);
      if (!to.length) throw new HttpError(400, "No team members to notify");
      const block = (t: string, v: string) => v ? `<p style="margin:14px 0 4px;font-weight:bold">${t}</p><p style="white-space:pre-line;margin:0">${esc(v)}</p>` : "";
      return out(await send(to, `Weekly campaign update — ${(u as any).campaigns?.name || ws.name} (week of ${u.week_start})`,
        `<p style="white-space:pre-line">${esc(u.body)}</p>${block("Next steps", u.next_steps)}${block("Blockers", u.blockers)}${btn(`${link}/campaign/${u.campaign_id}`, "Open the campaign")}`));
    }

    if (b.action === "meeting") {
      if (!staff) throw new HttpError(403, "Only the BANAHUB advisor books meetings");
      const { data: ci } = await db.from("campaign_investors").select("id, campaign_id, meeting_at, person_name, investors(organization)").eq("id", String(b.campaign_investor_id || "")).eq("workspace_id", wsId).maybeSingle();
      if (!ci?.meeting_at) throw new HttpError(400, "Set the meeting date and time first");
      const to = await emailsOf(wsId, ["founder_admin", "editor"]);
      if (!to.length) throw new HttpError(400, "No team members to notify");
      const firm = (ci as any).investors?.organization || "Investor";
      const start = new Date(ci.meeting_at), end = new Date(start.getTime() + 45 * 60000);
      const f = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
      const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//BANAHUB//Workspace//EN", "METHOD:PUBLISH", "BEGIN:VEVENT", `UID:${ci.id}@banahub.com`, `DTSTAMP:${f(new Date())}`,
        `DTSTART:${f(start)}`, `DTEND:${f(end)}`, `SUMMARY:${ws.name} × ${firm}`, `DESCRIPTION:Investor meeting arranged in the ${ws.name} workspace. Details: ${link}/campaign/${ci.campaign_id}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
      const when = start.toLocaleString("en-SG", { timeZone: "Asia/Singapore", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
      return out(await send(to, `Meeting booked: ${firm} — ${when} SGT`,
        `<p>A meeting with <b>${esc(firm)}</b>${ci.person_name ? ` (${esc(ci.person_name)})` : ""} is booked for <b>${esc(when)} SGT</b>.</p><p>The calendar invitation is attached. Your advisor will share preparation notes in the workspace.</p>${btn(`${link}/campaign/${ci.campaign_id}`, "Open the campaign")}`,
        [{ filename: "meeting.ics", content: encodeBase64(new TextEncoder().encode(ics)) }]));
    }
    throw new HttpError(400, "Unknown action");
  } catch (e: any) {
    if (!(e instanceof HttpError)) console.error(e);
    return out({ error: e instanceof HttpError ? e.message : "Notification error" }, e instanceof HttpError ? e.status : 500);
  }
});
