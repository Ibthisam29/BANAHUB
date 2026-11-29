// BANAHUB Capital Readiness Agent — a diagnostic chat inside a Paid Workspace. POST JSON, signed-in workspace members.
//   { action: "status",    workspace_id }          → switch state, cap, used, memory summary, latest report id
//   { action: "history",   workspace_id }          → chat messages (this workspace only)
//   { action: "read_deck", workspace_id }          → reads the current pitch deck PDF into workspace memory (counts as 1 message)
//   { action: "chat",      workspace_id, text }    → { reply }
//   { action: "draft_outreach", workspace_id, campaign_investor_id, channel } → { subject, body } (draft text only; saved by the user)
//   { action: "report",    workspace_id }          → generates a Readiness Report draft (status draft_ai) (counts as 1 message)
// Diagnostic only — not investment advice, not a guarantee. Advisor review is required before the founder sees "Reviewed".
// Switch: Admin OS → Agent Control → "readiness_agent" (off unless set to live). Cap: workspace → plan → site_settings.workspaces.
// Memory is stored per workspace (readiness_memory, readiness_chats) and never read across workspaces.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SITE_URL = (Deno.env.get("SITE_URL") || "https://banahub.com").replace(/\/$/, "");
const KEY = (Deno.env.get("ANTHROPIC_API_KEY") ?? "").trim();
const MODEL = Deno.env.get("READINESS_MODEL") || "claude-sonnet-5-5";
const ORIGINS = [SITE_URL, "https://banahub.com", "https://www.banahub.com"];
const cors = (req: Request) => {
  const o = req.headers.get("Origin") || "";
  const allow = ORIGINS.includes(o) || /^https:\/\/banahub-[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : SITE_URL;
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" };
};
const encodeBase64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const clip = (v: unknown, n: number) => String(v ?? "").slice(0, n);
const UUID = /^[0-9a-f-]{36}$/i;

export const DIMENSIONS: Record<string, string> = {
  traction: "Traction", unit_economics: "Unit economics", team: "Team", governance: "Governance",
  data_room: "Data room", valuation: "Valuation expectations", use_of_funds: "Use of funds", runway: "Runway",
};

type Msg = { role: "user" | "assistant"; content: unknown };
async function claude(system: string, messages: Msg[], max = 900) {
  if (!KEY) throw new HttpError(503, "The Readiness Agent is not configured yet — BANAHUB has been notified");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: max, system, messages }),
  });
  const j = await r.json();
  if (!r.ok) { console.error("anthropic", r.status, JSON.stringify(j).slice(0, 400)); throw new HttpError(503, "The Readiness Agent is busy — please try again in a minute"); }
  return { text: (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim(), usage: j.usage || {} };
}

const RULES = `Rules you always follow:
- You are a diagnostic tool, not an adviser. BANAHUB is not licensed by the Monetary Authority of Singapore. Never give investment, legal, tax or financial advice, never recommend a security or a valuation, never promise funding, investor meetings, replies or introductions.
- Use only facts the founder gave you, the workspace mandate and the deck notes. Never invent numbers, investors or market data. If something is missing, say it is missing.
- Plain, concise English. No markdown headings. Short paragraphs or short lists.`;

function contextBlock(ws: any, mem: any) {
  return `Workspace mandate: ${JSON.stringify({ company: ws.name, sectors: ws.sectors, stage: ws.stage, geography: ws.geography, raise_amount: ws.raise_amount, currency: ws.currency,
    ticket_min: ws.ticket_min, ticket_max: ws.ticket_max, target_close_date: ws.target_close_date, instrument: ws.instrument })}
Company summary: ${clip(ws.company_summary, 2000) || "(none)"}
Deck notes: ${clip(mem?.deck_notes, 9000) || "(no deck read yet — ask the founder to upload the deck in Documents, then use “Read my deck”)"}
Facts confirmed in earlier sessions: ${clip(mem?.facts, 5000) || "(none yet)"}`;
}

Deno.serve(async (req) => {
  const h = { ...cors(req), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  const out = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: h });
  try {
    const auth = req.headers.get("Authorization") || "";
    const { data: a } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    const user = a?.user; if (!user) throw new HttpError(401, "Please sign in");
    const b = await req.json().catch(() => ({}));
    const wsId = String(b.workspace_id || ""); if (!UUID.test(wsId)) throw new HttpError(400, "Invalid workspace");
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const [{ data: role }, { data: status }] = await Promise.all([asUser.rpc("ws_role", { p_ws: wsId }), asUser.rpc("ws_status", { p_ws: wsId })]);
    if (!role) throw new HttpError(404, "Workspace not found");
    const staff = role === "admin" || role === "advisor";
    const paid = ["trialing", "active"].includes(status) ;
    const readable = staff || paid || status === "past_due";
    const { data: ws } = await db.from("workspaces").select("*").eq("id", wsId).single();
    if (!ws) throw new HttpError(404, "Workspace not found");
    const [{ data: plan }, { data: setW }, { data: setA }, { data: mem }] = await Promise.all([
      db.from("workspace_plans").select("agent_msg_cap").eq(ws.plan_id ? "id" : "code", ws.plan_id || "paid_workspace").maybeSingle(),
      db.from("site_settings").select("value").eq("key", "workspaces").maybeSingle(),
      db.from("site_settings").select("value").eq("key", "agents").maybeSingle(),
      db.from("readiness_memory").select("*").eq("workspace_id", wsId).maybeSingle(),
    ]);
    const cap = Number(ws.agent_msg_cap ?? plan?.agent_msg_cap ?? setW?.value?.agent_msg_cap ?? 100);
    const sw = (setA?.value || {}).readiness_agent || {};
    const agentStatus = String(sw.status || "off"), agentMsg = String(sw.message || "");
    const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
    const used = async () => (await db.from("readiness_chats").select("id", { count: "exact", head: true }).eq("workspace_id", wsId).in("role", ["user", "system"]).gte("created_at", monthStart.toISOString())).count || 0;
    const action = String(b.action || "");

    if (action === "status" || action === "history") {
      if (!readable) throw new HttpError(402, "The Readiness Agent is part of the Paid Workspace");
      if (action === "history") {
        const { data } = await db.from("readiness_chats").select("id, role, content, created_at").eq("workspace_id", wsId).in("role", ["user", "assistant"]).order("created_at").limit(400);
        return out({ messages: data || [] });
      }
      const { data: rep } = await db.from("readiness_reports").select("id, status, score, label, created_at").eq("workspace_id", wsId).order("created_at", { ascending: false }).limit(1);
      return out({ agent: { status: agentStatus, message: agentMsg }, ai: !!KEY, paid, status, role, cap, used: await used(),
        deck_read: !!mem?.deck_notes, deck_document_id: mem?.deck_document_id || null, latest_report: rep?.[0] || null, dimensions: DIMENSIONS });
    }

    // everything below costs an AI call: paid + live + editor-level + under the cap
    if (!paid) throw new HttpError(402, status === "past_due" ? "This workspace is read-only until the invoice is paid" : "The Readiness Agent is part of the Paid Workspace");
    if (!["admin", "advisor", "founder_admin", "editor"].includes(role)) throw new HttpError(403, "Viewers can read the agent's history but not chat");
    if (agentStatus !== "live" && !(role === "admin" && agentStatus === "maintenance")) throw new HttpError(503, agentMsg || "The Readiness Agent is switched off at the moment");
    const n = await used();
    if (n >= cap) throw new HttpError(429, `This workspace has used all ${cap} agent messages this month`);

    if (action === "read_deck") {
      const { data: doc } = await db.from("workspace_documents").select("id, name, path, mime, size").eq("workspace_id", wsId).eq("kind", "deck").eq("is_current", true).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!doc?.path) throw new HttpError(400, "Upload your pitch deck (PDF) in Documents first");
      if (!/pdf/i.test(doc.mime || doc.name)) throw new HttpError(400, "The Readiness Agent reads PDF decks — upload a PDF version");
      if ((doc.size || 0) > 30 * 1024 * 1024) throw new HttpError(400, "Deck is too large (max 30 MB) — export a lighter PDF");
      const { data: file, error } = await db.storage.from("workspace-docs").download(doc.path);
      if (error || !file) throw new HttpError(404, "Could not open the deck file");
      const pdf = encodeBase64(new Uint8Array(await file.arrayBuffer()));
      const sys = `You read a company's investor pitch deck for BANAHUB's Capital Readiness Agent and write factual notes for later diagnostic questions.\n${RULES}`;
      const r = await claude(sys, [{ role: "user", content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf } },
        { type: "text", text: `Write deck notes under these labels, quoting numbers exactly as shown (with period and currency) and writing "not in deck" when absent:
Company & one-liner / Problem / Solution / Market / Traction (revenue, growth, users, retention, pipeline) / Business model & unit economics (pricing, margins, CAC, LTV, payback) / Team / Governance (board, cap table, entity, advisers) / Raise (amount, instrument, valuation expectations, use of funds) / Runway & burn / Data room items mentioned / Notable gaps or inconsistencies.` },
      ] }], 1800);
      await db.from("readiness_memory").upsert({ workspace_id: wsId, deck_notes: r.text, deck_document_id: doc.id, facts: mem?.facts ?? null, updated_at: new Date().toISOString() });
      await db.from("readiness_chats").insert({ workspace_id: wsId, user_id: user.id, role: "system", content: `Read deck: ${doc.name}`, tokens_in: r.usage.input_tokens, tokens_out: r.usage.output_tokens });
      await db.from("workspace_activity").insert({ workspace_id: wsId, actor_id: user.id, action: "agent.read_deck", entity_type: "workspace_documents", entity_id: doc.id });
      return out({ ok: true, notes_preview: clip(r.text, 600), used: n + 1, cap });
    }

    if (action === "chat") {
      const text = clip(b.text, 4000).trim(); if (!text) throw new HttpError(400, "Type a message first");
      const { data: hist } = await db.from("readiness_chats").select("role, content").eq("workspace_id", wsId).in("role", ["user", "assistant"]).order("created_at", { ascending: false }).limit(30);
      const msgs: Msg[] = (hist || []).reverse().map((m: any) => ({ role: m.role, content: clip(m.content, 4000) }));
      msgs.push({ role: "user", content: text });
      while (msgs.length && msgs[0].role !== "user") msgs.shift();
      const sys = `You are BANAHUB's Capital Readiness Agent for one company. You diagnose how ready the company is to start investor conversations across: ${Object.values(DIMENSIONS).join(", ")}.
Work through the dimensions that are not yet covered: ask at most two focused follow-up questions per turn, acknowledge what the founder said, point out missing evidence (documents, metrics) and suggest a concrete next step. When every dimension is covered, tell the founder they can generate the Readiness Report.
${RULES}
${contextBlock(ws, mem)}
After your reply, on a new line, write <memory> … </memory> containing the COMPLETE updated list of facts the founder has confirmed (short bullets with numbers and dates). This block is stored privately for this workspace and is not shown to the founder.`;
      const r = await claude(sys, msgs, 1100);
      const m = r.text.match(/<memory>([\s\S]*?)<\/memory>/i);
      const reply = r.text.replace(/<memory>[\s\S]*?(<\/memory>|$)/i, "").trim() || "Could you tell me a bit more?";
      await db.from("readiness_chats").insert([
        { workspace_id: wsId, user_id: user.id, role: "user", content: text },
        { workspace_id: wsId, user_id: null, role: "assistant", content: reply, tokens_in: r.usage.input_tokens, tokens_out: r.usage.output_tokens },
      ]);
      if (m) await db.from("readiness_memory").upsert({ workspace_id: wsId, facts: clip(m[1].trim(), 6000), deck_notes: mem?.deck_notes ?? null, deck_document_id: mem?.deck_document_id ?? null, updated_at: new Date().toISOString() });
      return out({ reply, used: n + 1, cap });
    }

    if (action === "draft_outreach") {
      const ciId = String(b.campaign_investor_id || ""); if (!UUID.test(ciId)) throw new HttpError(400, "Choose an investor");
      const { data: ci } = await db.from("campaign_investors").select("id, workspace_id, person_name, person_role, why_fit, investor_id").eq("id", ciId).eq("workspace_id", wsId).maybeSingle();
      if (!ci) throw new HttpError(404, "Investor not on this workspace's campaign");
      const { data: inv } = await db.from("investors").select("organization, category, focus_sectors, preferred_stages, current_mandate, portfolio").eq("id", ci.investor_id).maybeSingle();
      const { data: rep } = await db.from("readiness_reports").select("narrative").eq("workspace_id", wsId).order("created_at", { ascending: false }).limit(1);
      const channel = b.channel === "linkedin" ? "linkedin" : "email";
      const sys = `You draft a short, personal first-touch ${channel === "linkedin" ? "LinkedIn message (max 600 characters, no subject)" : "email (subject + max 140 words)"} from a BANAHUB advisor introducing a company to an investor.
${RULES}
- Do not claim the investor will be interested, do not mention fundraising guarantees, returns or valuations, and do not make an offer of securities. Ask whether a short introduction would be welcome.
- Reference why this investor's stated focus fits, using only the facts below.
Return ONLY JSON: {"subject":"…","body":"…"}`;
      const facts = { company: ws.name, mandate: { sectors: ws.sectors, stage: ws.stage, geography: ws.geography, raise_amount: ws.raise_amount, currency: ws.currency },
        narrative: rep?.[0]?.narrative || null, investor: { firm: inv?.organization, person: ci.person_name, role: ci.person_role, category: inv?.category, focus_sectors: inv?.focus_sectors,
        stages: inv?.preferred_stages, current_mandate: inv?.current_mandate, portfolio: (inv?.portfolio || []).slice(0, 6), why_fit: ci.why_fit } };
      const r = await claude(sys, [{ role: "user", content: JSON.stringify(facts) }], 700);
      let j: any; try { j = JSON.parse(r.text.slice(r.text.indexOf("{"), r.text.lastIndexOf("}") + 1)); } catch { j = { subject: "", body: r.text }; }
      await db.from("readiness_chats").insert({ workspace_id: wsId, user_id: user.id, role: "system", content: `Drafted ${channel} opener for ${inv?.organization || "investor"}`, tokens_in: r.usage.input_tokens, tokens_out: r.usage.output_tokens });
      return out({ subject: channel === "email" ? clip(j.subject, 200) : "", body: clip(j.body, channel === "linkedin" ? 700 : 2500), used: n + 1, cap });
    }

    if (action === "report") {
      const { data: hist } = await db.from("readiness_chats").select("role, content").eq("workspace_id", wsId).in("role", ["user", "assistant"]).order("created_at", { ascending: false }).limit(80);
      const transcript = (hist || []).reverse().map((x: any) => `${x.role === "user" ? "FOUNDER" : "AGENT"}: ${clip(x.content, 2000)}`).join("\n").slice(-40000);
      if (!mem?.deck_notes && (hist || []).length < 4) throw new HttpError(400, "Read your deck or answer a few of the agent's questions first");
      const keys = Object.keys(DIMENSIONS);
      const sys = `You write a Capital Readiness Report for BANAHUB. Diagnostic only — not investment advice or a guarantee.
${RULES}
${contextBlock(ws, mem)}
Score each dimension 0-100 strictly on the evidence available (missing evidence scores low). Return ONLY JSON:
{"dimensions":{${keys.map((k) => `"${k}":{"score":0-100,"summary":"one or two sentences citing the evidence"}`).join(",")}},
 "gaps":[{"priority":"P0|P1|P2","dimension":"${keys.join("|")}","title":"…","owner":"Founder|CFO|Advisor|Legal|…","evidence_missing":"…","next_action":"…"}],
 "narrative":{"problem":"…","solution":"…","market":"…","traction":"…","business_model":"…","team":"…","ask":"…"},
 "targeting":{"sectors":[],"stages":[],"geographies":[],"ticket_min":null,"ticket_max":null,"currency":"${ws.currency || "SGD"}","investor_types":[]}}
Gaps: at least one per dimension that has any weakness, at least 6 in total, ordered P0 (must fix before investor conversations), P1 (should fix), P2 (nice to have).
Narrative: draft only from the facts provided; write "[to confirm]" where a fact is missing. Targeting: filters for mandate matching, not a list of investors.`;
      const r = await claude(sys, [{ role: "user", content: `Conversation so far:\n${transcript || "(no conversation yet)"}` }], 3500);
      let j: any;
      try { j = JSON.parse(r.text.slice(r.text.indexOf("{"), r.text.lastIndexOf("}") + 1)); } catch { throw new HttpError(502, "The agent returned an unreadable report — please try again"); }
      const dims: Record<string, { score: number; summary: string }> = {};
      for (const k of keys) { const d = j?.dimensions?.[k] || {}; dims[k] = { score: Math.max(0, Math.min(100, Math.round(Number(d.score) || 0))), summary: clip(d.summary, 600) }; }
      const score = Math.round(keys.reduce((s, k) => s + dims[k].score, 0) / keys.length);
      const pr = { P0: 0, P1: 1, P2: 2 } as Record<string, number>;
      const gaps = (Array.isArray(j.gaps) ? j.gaps : []).slice(0, 40).map((g: any) => ({
        priority: ["P0", "P1", "P2"].includes(g.priority) ? g.priority : "P1", dimension: keys.includes(g.dimension) ? g.dimension : "traction",
        title: clip(g.title, 200), owner: clip(g.owner, 80) || "Founder", evidence_missing: clip(g.evidence_missing, 400), next_action: clip(g.next_action, 400),
      })).sort((x: any, y: any) => pr[x.priority] - pr[y.priority]);
      const nk = ["problem", "solution", "market", "traction", "business_model", "team", "ask"];
      const narrative = Object.fromEntries(nk.map((k) => [k, clip(j?.narrative?.[k], 1500)]));
      const t = j?.targeting || {};
      const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => clip(x, 60)).filter(Boolean).slice(0, 12) : []);
      const targeting = { sectors: arr(t.sectors), stages: arr(t.stages), geographies: arr(t.geographies), investor_types: arr(t.investor_types),
        ticket_min: Number(t.ticket_min) || null, ticket_max: Number(t.ticket_max) || null, currency: clip(t.currency || ws.currency || "SGD", 3) };
      const { data: last } = await db.from("readiness_reports").select("version").eq("workspace_id", wsId).order("version", { ascending: false }).limit(1);
      const { data: rep, error } = await db.from("readiness_reports").insert({
        workspace_id: wsId, version: (last?.[0]?.version || 0) + 1, status: "draft_ai", score, dimensions: dims, gaps, narrative, targeting,
        deck_document_id: mem?.deck_document_id ?? null, generated_by: "agent", model: MODEL,
      }).select("id, score, label").single();
      if (error) throw error;
      await db.from("readiness_chats").insert({ workspace_id: wsId, user_id: user.id, role: "system", content: `Generated readiness report v${(last?.[0]?.version || 0) + 1}`, tokens_in: r.usage.input_tokens, tokens_out: r.usage.output_tokens });
      return out({ report: rep, gaps: gaps.length, used: n + 1, cap });
    }
    throw new HttpError(400, "Unknown action");
  } catch (e: any) {
    if (!(e instanceof HttpError)) console.error(e);
    return out({ error: e instanceof HttpError ? e.message : "Readiness Agent error — please try again" }, e instanceof HttpError ? e.status : 500);
  }
});
