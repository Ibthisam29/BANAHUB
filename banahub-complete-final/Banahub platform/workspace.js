/* FundMatch by BANAHUB — Client Workspace (per mandate).
 * Routes: /workspace/:id[/overview|profile|readiness|investors|campaign|messages|documents|team|settings|billing][/campaign/:campaignId]
 * Every read and write goes through Supabase RLS + database triggers (migration 36): the UI never decides access on its own.
 * BANAHUB is advisory-only and not licensed by MAS. Nothing here sends anything to investors: outreach is logged after a person sends
 * an approved message, and every list and message needs company AND advisor approval.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const UUID = /^[0-9a-f-]{36}$/i;
  const DISCLAIMER = 'BANAHUB is an advisory firm. It is not a licensed financial adviser, broker, placement agent, dealer or fund manager and is not licensed by the Monetary Authority of Singapore (MAS). Nothing in this workspace is financial advice, an investment recommendation or an offer of securities. BANAHUB does not guarantee capital, investor meetings, replies or any commercial outcome. Investor introductions happen only with the approval of both the company and a BANAHUB advisor, and only where an investor’s stated mandate aligns.';
  const STAGES = ['Targeting', 'Outreach Draft', 'Approved', 'Contacted', 'Replied', 'Meeting Booked', 'Due Diligence', 'Closed', 'Paused'];
  const CAMP_STATUS = ['Readiness', 'Targeting', 'Outreach Draft', 'Approved', 'Contacted', 'Replied', 'Meeting Booked', 'Due Diligence', 'Closed', 'Paused'];
  const DIM = { traction: 'Traction', unit_economics: 'Unit economics', team: 'Team', governance: 'Governance', data_room: 'Data room', valuation: 'Valuation expectations', use_of_funds: 'Use of funds', runway: 'Runway' };
  const NARR = { problem: 'Problem', solution: 'Solution', market: 'Market', traction: 'Traction', business_model: 'Business model', team: 'Team', ask: 'The ask' };
  const ROLE_LABEL = { admin: 'BANAHUB Admin', advisor: 'BANAHUB Advisor', founder_admin: 'Founder-Admin', editor: 'Editor', viewer: 'Viewer' };
  const TABS = [
    ['overview', 'Overview', 'space_dashboard', false], ['profile', 'Profile & Deck', 'business_center', false], ['readiness', 'Readiness', 'speed', true],
    ['investors', 'Investors', 'account_balance', true], ['campaign', 'Campaign', 'campaign', true], ['messages', 'Messages', 'forum', true],
    ['documents', 'Documents', 'folder', true], ['team', 'Team', 'group', false], ['settings', 'Settings', 'settings', false], ['billing', 'Billing', 'credit_card', false],
  ];
  const S = { sb: null, user: null, ws: null, role: null, realRole: null, status: 'free', realStatus: 'free', preview: null, sub: null, list: [], tab: 'overview', campaignId: null, cache: {} };

  // ───────── utilities ─────────
  const fmtD = (v) => v ? new Date(v).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore' }) : '—';
  const fmtDT = (v) => v ? new Date(v).toLocaleString('en-SG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Singapore' }) + ' SGT' : '—';
  const money = (n, c) => n == null || n === '' ? '—' : `${c || ''} ${Number(n).toLocaleString('en-SG', { maximumFractionDigits: 0 })}`.trim();
  const isStaff = () => S.role === 'admin' || S.role === 'advisor';
  // admin preview: see the workspace exactly as a paid or free client would (read-only)
  function applyPreview() { S.role = S.preview ? 'founder_admin' : S.realRole; S.status = S.preview === 'free' ? 'free' : S.preview === 'paid' ? 'active' : S.realStatus; document.body.classList.toggle('preview', !!S.preview); }
  const canEdit = () => ['admin', 'advisor', 'founder_admin', 'editor'].includes(S.role);
  const isFounder = () => S.role === 'founder_admin';
  const paidRead = () => isStaff() || ['trialing', 'active', 'past_due'].includes(S.status);
  const paidWrite = () => ['trialing', 'active'].includes(S.status) && S.ws.status !== 'closed';
  function toast(m, bad) { const t = $('w-toast'); t.textContent = m; t.className = 'toast' + (bad ? ' bad' : ''); t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', bad ? 6000 : 3000); }
  const errMsg = (e) => (e && (e.message || e.error_description || e.error)) || String(e);
  async function q(p) { const r = await p; if (r.error) throw new Error(errMsg(r.error)); return r.data; }
  async function run(fn, okMsg) { try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(errMsg(e), true); throw e; } }
  async function fnCall(name, body) {
    const { data, error } = await S.sb.functions.invoke(name, { body });
    if (error) { let m = error.message; try { m = (await error.context.json()).error || m; } catch (e) { } throw new Error(m); }
    return data;
  }
  function modal(html, onMount) { $('w-modal-box').innerHTML = html; $('w-modal').classList.add('open'); const f = $('w-modal-box').querySelector('input,textarea,select,button'); if (f) f.focus(); if (onMount) onMount($('w-modal-box')); }
  function closeModal() { $('w-modal').classList.remove('open'); }
  $('w-modal').addEventListener('click', (e) => { if (e.target.id === 'w-modal' || e.target.closest('[data-close]')) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  const statusChip = (s) => ({ free: '<span class="chip grey">Free workspace</span>', trialing: '<span class="chip blue">Paid · trial</span>', active: '<span class="chip">Paid Workspace</span>', past_due: '<span class="chip amber">Payment due · read-only</span>', cancelled: '<span class="chip red">Cancelled · locked</span>' }[s] || '');
  const wsChip = (s) => ({ draft: '<span class="chip grey">Draft</span>', active: '<span class="chip">Active</span>', paused: '<span class="chip amber">Paused</span>', closed: '<span class="chip grey">Closed</span>' }[s] || '');
  const disc = () => `<div class="disc"><b>Important.</b> ${esc(DISCLAIMER)}</div>`;
  function upgrade(feature) {
    const cancelled = S.status === 'cancelled';
    return `<div class="card upg"><span class="ms" style="font-size:40px;color:var(--gold)">${cancelled ? 'lock' : 'workspace_premium'}</span>
      <h2 class="serif" style="justify-content:center;font-size:26px;margin:10px 0 6px">${cancelled ? 'This workspace is locked' : esc(feature) + ' is part of the Paid Workspace'}</h2>
      <p class="muted">${cancelled ? 'The Paid Workspace subscription was cancelled. Your data is kept — renew in Billing to unlock it.' : 'Upgrade this workspace to unlock:'}</p>
      ${cancelled ? '' : `<ul><li>Capital Readiness Agent and Readiness Report</li><li>Mandate-fit investor search and matched list</li><li>Managed Capital Campaign with company + advisor approval gates</li><li>Outreach drafts, pipeline tracking and weekly reports</li><li>Team seats and document storage</li></ul>`}
      <div><a class="btn" href="/workspace/${S.ws.id}/billing"><span class="ms">credit_card</span>${cancelled ? 'Go to Billing' : 'See plan & upgrade'}</a></div>
      <p class="small faint" style="margin-top:16px">The $8 / $88 membership is separate and does not include investor introductions or campaigns.</p></div>`;
  }

  // ───────── routing ─────────
  function parse() {
    const p = location.pathname.replace(/\/+$/, '').split('/').filter(Boolean); // workspace, id, tab, campaignId
    const qs = new URLSearchParams(location.search);
    const id = UUID.test(p[1] || '') ? p[1] : qs.get('id');
    let tab = p[2] || qs.get('tab') || 'overview', cid = null;
    if (tab === 'campaign' && UUID.test(p[3] || '')) cid = p[3];
    if (!TABS.some((t) => t[0] === tab)) tab = 'overview';
    return { id, tab, cid };
  }
  function go(tab, cid, replace) {
    const url = `/workspace/${S.ws.id}${tab === 'overview' ? '' : '/' + tab}${cid ? '/' + cid : ''}`;
    history[replace ? 'replaceState' : 'pushState']({}, '', url);
    S.tab = tab; S.campaignId = cid || null; renderSide(); render();
  }
  window.addEventListener('popstate', () => { const r = parse(); if (r.id && r.id !== (S.ws && S.ws.id)) return boot(); S.tab = r.tab; S.campaignId = r.cid; renderSide(); render(); });

  // ───────── boot ─────────
  async function boot() {
    S.sb = await window.getBanaSupabaseClient();
    if (!S.sb) { $('w-main').innerHTML = '<div class="empty">Could not connect. Please refresh.</div>'; return; }
    const { data: { user } } = await S.sb.auth.getUser();
    if (!user) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return; }
    S.user = user;
    try { await S.sb.rpc('ws_accept_invites'); } catch (e) { }
    S.list = await q(S.sb.from('workspaces').select('id, name, status, subscription_status').order('created_at', { ascending: false })) || [];
    const r = parse();
    const id = r.id || (S.list[0] && S.list[0].id);
    if (!id) { $('w-main').innerHTML = `<div class="card upg"><h2 class="serif" style="justify-content:center">No workspace yet</h2><p class="muted">A workspace is created when BANAHUB approves your company’s capital raise, or when your advisor sets one up for you. If you were invited, sign in with the invited email address.</p><a class="btn" href="/dashboard">Back to dashboard</a></div>${'<div style="max-width:760px;margin:auto">' + disc() + '</div>'}`; return; }
    const ws = await q(S.sb.from('workspaces').select('*').eq('id', id).maybeSingle());
    if (!ws) { $('w-main').innerHTML = '<div class="card upg"><h2 class="serif" style="justify-content:center">Workspace not available</h2><p class="muted">This workspace doesn’t exist or you don’t have access to it.</p><a class="btn" href="/dashboard">Back to dashboard</a></div>'; return; }
    S.ws = ws;
    const [role, st] = await Promise.all([S.sb.rpc('ws_role', { p_ws: id }), S.sb.rpc('ws_status', { p_ws: id })]);
    S.realRole = role.data; S.realStatus = st.data || 'free'; S.tab = r.tab; S.campaignId = r.cid;
    S.sub = await q(S.sb.from('workspace_subscriptions').select('status, source, trial_ends_at, notes').eq('workspace_id', id).maybeSingle()).catch(() => null);
    try { const pv = sessionStorage.getItem('ws_preview'); if (S.realRole === 'admin' && ['paid', 'free'].includes(pv)) S.preview = pv; } catch (e) { }
    applyPreview();
    if (!r.id || location.pathname.indexOf('/workspace/') !== 0) history.replaceState({}, '', `/workspace/${id}${S.tab === 'overview' ? '' : '/' + S.tab}`);
    document.title = `${ws.name} — Workspace · FundMatch by BANAHUB`;
    $('w-switch').innerHTML = S.list.map((w) => `<option value="${w.id}"${w.id === id ? ' selected' : ''}>${esc(w.name)}</option>`).join('');
    $('w-switch').onchange = (e) => { location.href = '/workspace/' + e.target.value; };
    chips();
    $('w-menu').onclick = () => $('w-side').classList.toggle('open');
    renderSide(); render();
  }
  function chips() {
    $('w-chips').innerHTML = statusChip(S.status) + `<span class="chip grey">${esc(ROLE_LABEL[S.role] || '')}</span>` +
      (S.realRole === 'admin' ? `<label class="sr" for="w-pv">View as</label><select id="w-pv" class="pvsel" title="Admin preview"><option value="">View as: Admin</option><option value="paid"${S.preview === 'paid' ? ' selected' : ''}>View as: Paid client</option><option value="free"${S.preview === 'free' ? ' selected' : ''}>View as: Free client</option></select>` : '');
    const pv = $('w-pv'); if (pv) pv.onchange = () => { S.preview = pv.value || null; try { S.preview ? sessionStorage.setItem('ws_preview', S.preview) : sessionStorage.removeItem('ws_preview'); } catch (e) { } applyPreview(); chips(); renderSide(); render(); };
  }
  function renderSide() {
    const lock = (paid) => paid && !paidRead() ? '<span class="ms lock" aria-label="Paid">lock</span>' : '';
    $('w-side').innerHTML = `<div class="lbl">${esc(S.ws.name)}</div>` + TABS.map(([k, l, ic, paid]) => `<button class="wnav${S.tab === k ? ' on' : ''}" data-t="${k}" ${S.tab === k ? 'aria-current="page"' : ''}><span class="ms">${ic}</span>${l}${lock(paid)}</button>`).join('') +
      `<div class="lbl" style="margin-top:14px">Your role</div><div class="small muted" style="padding:0 10px">${esc(ROLE_LABEL[S.role] || '—')}</div>`;
    $('w-side').querySelectorAll('.wnav').forEach((b) => b.onclick = () => { $('w-side').classList.remove('open'); go(b.dataset.t); });
  }
  async function render() {
    const m = $('w-main'); m.innerHTML = '<div class="loading">Loading…</div>';
    const tab = TABS.find((t) => t[0] === S.tab);
    try {
      const days = S.sub && S.sub.trial_ends_at ? Math.max(0, Math.ceil((new Date(S.sub.trial_ends_at) - Date.now()) / 864e5)) : null;
      const pre = (S.preview ? `<div class="note" style="margin-bottom:14px;background:var(--bluet);color:var(--blue)"><span class="ms">visibility</span><div><b>Admin preview — ${S.preview === 'free' ? 'free' : 'paid'} client view.</b> Read-only: buttons are disabled. Switch back with “View as: Admin”.</div></div>` : '')
        + (!S.preview && S.status === 'trialing' && days != null ? `<div class="note" style="margin-bottom:14px"><span class="ms">hourglass_top</span><div><b>Free trial — ${days} day${days === 1 ? '' : 's'} left.</b> Everything in the Paid Workspace is unlocked. <a href="/workspace/${S.ws.id}/billing">Upgrade in Billing</a> to keep access after ${fmtD(S.sub.trial_ends_at)}.</div></div>` : '');
      if (tab[3] && !paidRead()) { m.innerHTML = pre + head(tab[1]) + (S.tab === 'readiness' ? freeReadiness() : '') + upgrade(tab[1]) + disc(); return; }
      if (S.status === 'cancelled' && !isStaff() && !['billing', 'overview', 'team', 'settings', 'profile'].includes(S.tab)) { m.innerHTML = pre + head(tab[1]) + upgrade(tab[1]) + disc(); return; }
      const banner = pre + (S.status === 'past_due' ? '<div class="note warn" style="margin-bottom:14px"><span class="ms">warning</span><div><b>Payment due — this workspace is read-only.</b> Pay the open invoice in <a href="/workspace/' + S.ws.id + '/billing">Billing</a> to continue the campaign and the agent.</div></div>'
        : S.status === 'cancelled' ? '<div class="note bad" style="margin-bottom:14px"><span class="ms">lock</span><div><b>Cancelled — locked except billing.</b> Renew in <a href="/workspace/' + S.ws.id + '/billing">Billing</a>.</div></div>' : '');
      const html = await VIEWS[S.tab]();
      m.innerHTML = banner + html + disc();
      if (BIND[S.tab]) BIND[S.tab](m);
    } catch (e) { console.error(e); m.innerHTML = `<div class="note bad"><span class="ms">error</span><div>${esc(errMsg(e))}</div></div>` + disc(); }
  }
  const head = (title, sub, act) => `<div class="ph"><div><h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${act ? `<div class="act">${act}</div>` : ''}</div>`;
  function freeReadiness() {
    return `<div class="card" style="margin-bottom:14px"><h2><span class="ms">fact_check</span>Free readiness self-check</h2><p class="muted">Take BANAHUB’s free investor-readiness self-check for a quick, read-only summary. The full Capital Readiness Agent, which reads your deck and builds a prioritised gap list, is part of the Paid Workspace.</p><a class="btn sec" href="/readiness" target="_blank" rel="noopener">Open the self-check</a></div>`;
  }

  // ───────── data helpers ─────────
  async function latestReport() { const d = await q(S.sb.from('readiness_reports').select('*').eq('workspace_id', S.ws.id).order('created_at', { ascending: false }).limit(1)); return d && d[0]; }
  async function campaigns() { return await q(S.sb.from('campaigns').select('*').eq('workspace_id', S.ws.id).order('created_at', { ascending: false })) || []; }
  async function members() { return await q(S.sb.from('workspace_members').select('id, user_id, invited_email, role, status, created_at, users(full_name, email)').eq('workspace_id', S.ws.id).order('created_at')) || []; }
  async function approvalsFor(type, id) { return await q(S.sb.from('approvals').select('side, decision, target_version, approver_id, note, created_at, users:approver_id(full_name, email)').eq('target_type', type).eq('target_id', id).order('created_at')) || []; }
  function apprChips(list, version) {
    const at = (side) => list.find((a) => a.side === side && a.target_version === version);
    const one = (side, label) => { const a = at(side); return `<span class="side">${a ? (a.decision === 'approved' ? '<span class="ms ok">check_circle</span>' : '<span class="ms no">cancel</span>') : '<span class="ms wait">radio_button_unchecked</span>'}<b>${label}</b>${a ? ` · ${esc((a.users && (a.users.full_name || a.users.email)) || 'approver')} · ${fmtDT(a.created_at)}` : ' · waiting'}</span>`; };
    return `<div class="appr">${one('company', 'Company')}${one('advisor', 'BANAHUB advisor')}<span class="small faint">version ${version}</span></div>`;
  }
  const mySide = () => isStaff() ? 'advisor' : isFounder() ? 'company' : null;

  // ───────── views ─────────
  const VIEWS = {}, BIND = {};

  VIEWS.overview = async () => {
    const w = S.ws;
    const [rep, camps, acts, docs] = await Promise.all([
      paidRead() ? latestReport().catch(() => null) : null, paidRead() ? campaigns().catch(() => []) : [],
      q(S.sb.from('workspace_activity').select('action, entity_type, created_at, detail, users:actor_id(full_name, email)').eq('workspace_id', w.id).order('created_at', { ascending: false }).limit(15)).catch(() => []),
      paidRead() ? q(S.sb.from('workspace_documents').select('kind').eq('workspace_id', w.id).eq('is_current', true)).catch(() => []) : [],
    ]);
    const camp = camps.find((c) => !c.archived) || camps[0];
    const stats = camp ? (await S.sb.rpc('ws_campaign_stats', { p_campaign: camp.id })).data : null;
    const next = [];
    if (!paidRead()) next.push(['workspace_premium', 'Upgrade to the Paid Workspace to unlock the agent, investor list and campaign', `/workspace/${w.id}/billing`]);
    else {
      if (!docs.some((d) => d.kind === 'deck')) next.push(['upload_file', 'Upload your pitch deck (PDF)', `/workspace/${w.id}/documents`]);
      if (!rep) next.push(['speed', 'Run the Capital Readiness Agent and generate your report', `/workspace/${w.id}/readiness`]);
      else if (rep.status === 'draft_ai') next.push(['rate_review', isStaff() ? 'Review the AI readiness report' : 'Your readiness report is waiting for advisor review', `/workspace/${w.id}/readiness`]);
      if (camp && !camp.company_confirmed_at) next.push(['task_alt', isFounder() ? 'Confirm the campaign mandate, raise amount and timeline' : 'Company to confirm the campaign mandate', `/workspace/${w.id}/campaign/${camp.id}`]);
      if (camp && stats && stats.pending_reply_confirmations && isStaff()) next.push(['mark_email_read', `${stats.pending_reply_confirmations} reported repl(ies) to confirm`, `/workspace/${w.id}/campaign/${camp.id}`]);
      if (camp) next.push(['how_to_reg', 'Check approvals for the investor list and messages', `/workspace/${w.id}/messages`]);
      if (!camp && isStaff()) next.push(['add_circle', 'Create the managed campaign from this mandate', `/workspace/${w.id}/campaign`]);
    }
    const repCard = rep ? `<div class="score"><div class="ring" style="--p:${rep.score || 0}"><span>${rep.score ?? '–'}</span></div><div><div style="font-weight:800;font-size:16px">${esc(rep.label || '')}</div><div>${rep.status === 'reviewed' ? '<span class="chip">Reviewed by advisor</span>' : rep.status === 'rejected' ? '<span class="chip red">Rejected — regenerate</span>' : '<span class="chip gold">Draft (AI)</span>'}</div><div class="small faint" style="margin-top:4px">Diagnostic only — not investment advice or a guarantee.</div></div></div>`
      : `<p class="muted">${paidRead() ? 'No readiness report yet.' : 'Part of the Paid Workspace.'}</p>`;
    return head(w.name, `${wsChip(w.status)} ${statusChip(S.status)}`, canEdit() && isFounder() || isStaff() ? `<button class="btn sec" data-go="profile"><span class="ms">edit</span>Edit mandate</button>` : '') +
      `<div class="grid g4" style="margin-bottom:14px">
        <div class="card stat"><div class="k">Raise</div><div class="v">${money(w.raise_amount, w.currency)}</div><div class="s">${esc(w.stage || 'Stage not set')}</div></div>
        <div class="card stat"><div class="k">Ticket size</div><div class="v" style="font-size:20px">${w.ticket_min || w.ticket_max ? `${money(w.ticket_min, w.currency)} – ${money(w.ticket_max, '')}` : '—'}</div><div class="s">per investor</div></div>
        <div class="card stat"><div class="k">Target close</div><div class="v" style="font-size:20px">${fmtD(w.target_close_date)}</div><div class="s">${esc((w.geography || []).join(', ') || 'Geography not set')}</div></div>
        <div class="card stat"><div class="k">Campaign</div><div class="v" style="font-size:20px">${camp ? esc(camp.status) : '—'}</div><div class="s">${stats ? `${stats.contacted} contacted · ${stats.replied} replied · ${stats.meetings} meetings` : 'No campaign yet'}</div></div>
      </div>
      <div class="grid g2">
        <div class="card"><h2><span class="ms">flag</span>Mandate</h2>
          <table class="tbl"><tr><td class="muted">Sectors</td><td>${esc((w.sectors || []).join(', ') || '—')}</td></tr><tr><td class="muted">Stage</td><td>${esc(w.stage || '—')}</td></tr>
          <tr><td class="muted">Geography</td><td>${esc((w.geography || []).join(', ') || '—')}</td></tr><tr><td class="muted">Instrument</td><td>${esc(w.instrument || '—')}</td></tr>
          <tr><td class="muted">Advisor</td><td>${w.advisor_id ? 'Assigned' : '<span class="faint">Not yet assigned</span>'}</td></tr></table></div>
        <div class="card"><h2><span class="ms">speed</span>Readiness</h2>${repCard}</div>
        <div class="card"><h2><span class="ms">checklist</span>Next actions</h2>${next.length ? `<ul class="next" style="list-style:none;margin:0;padding:0">${next.map((n) => `<li><span class="ms" style="color:var(--em2)">${n[0]}</span><a href="${n[2]}" data-link>${esc(n[1])}</a></li>`).join('')}</ul>` : '<p class="muted">You’re all caught up.</p>'}</div>
        <div class="card"><h2><span class="ms">history</span>Recent activity</h2>${acts.length ? `<ul class="act-list">${acts.map((a) => `<li><span class="faint small" style="min-width:108px">${fmtDT(a.created_at)}</span><span>${esc(actLabel(a))}<span class="faint"> · ${esc((a.users && (a.users.full_name || a.users.email)) || 'BANAHUB system')}</span></span></li>`).join('')}</ul>` : '<p class="muted">No activity yet.</p>'}</div>
      </div>`;
  };
  function actLabel(a) {
    const map = { 'workspaces.insert': 'Workspace created', 'workspaces.update': 'Workspace updated', 'workspace_members.insert': 'Team member invited', 'workspace_members.update': 'Team member updated',
      'workspace_documents.insert': 'Document uploaded', 'workspace_documents.update': 'Document updated', 'exclusion_lists.insert': 'Exclusion added', 'exclusion_lists.delete': 'Exclusion removed',
      'campaigns.insert': 'Campaign created', 'campaigns.update': 'Campaign updated', 'campaign_investors.insert': 'Investor added to campaign list', 'campaign_investors.update': 'Investor pipeline updated',
      'outreach_messages.insert': 'Outreach draft created', 'outreach_messages.update': 'Outreach message updated', 'campaign_updates.insert': 'Weekly update drafted', 'campaign_updates.update': 'Weekly update edited/published',
      'readiness_reports.insert': 'Readiness report generated', 'readiness_reports.update': 'Readiness report updated', 'outreach.contacted': 'Investor contacted (approved message)', 'agent.read_deck': 'Agent read the pitch deck' };
    if (a.action.indexOf('approval.') === 0) return `${a.action === 'approval.approved' ? 'Approved' : 'Rejected'}: ${a.entity_type === 'investor_list' ? 'investor list' : 'message'} (${(a.detail && a.detail.side) || ''})`;
    if (a.action.indexOf('billing.') === 0) return `Billing: ${a.action.slice(8)}${a.detail && a.detail.source === 'manual' ? ' (manual)' : ''}`;
    return map[a.action] || a.action;
  }
  BIND.overview = (m) => { m.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => go(b.dataset.go)); linkify(m); };
  function linkify(m) { m.querySelectorAll('a[data-link]').forEach((a) => a.onclick = (e) => { e.preventDefault(); const p = a.getAttribute('href').split('/').filter(Boolean); go(p[2] || 'overview', p[3]); }); }

  // Profile & mandate
  VIEWS.profile = async () => {
    const w = S.ws, edit = isStaff() || isFounder();
    const deck = paidRead() ? (await q(S.sb.from('workspace_documents').select('id, name, version, created_at').eq('workspace_id', w.id).eq('kind', 'deck').eq('is_current', true).limit(1)).catch(() => []))[0] : null;
    const v = (x) => esc(x == null ? '' : x), dis = edit ? '' : ' disabled';
    return head('Profile & Deck', 'The mandate drives investor matching. Changing it resets campaign confirmation.') +
      `<form class="card" id="pf"><h2><span class="ms">flag</span>Company & mandate</h2>
        <div class="grid g2">
          <div class="f"><label for="pf-name">Company / workspace name</label><input class="in" id="pf-name" value="${v(w.name)}" required${dis}/></div>
          <div class="f"><label for="pf-stage">Stage</label><select class="in" id="pf-stage"${dis}>${['', 'Pre-seed', 'Seed', 'Series A', 'Series B', 'Series C+', 'Growth', 'Pre-IPO'].map((s) => `<option${s === (w.stage || '') ? ' selected' : ''}>${s}</option>`).join('')}</select></div>
          <div class="f"><label for="pf-sec">Sectors (comma-separated)</label><input class="in" id="pf-sec" value="${v((w.sectors || []).join(', '))}"${dis}/></div>
          <div class="f"><label for="pf-geo">Target geographies</label><input class="in" id="pf-geo" value="${v((w.geography || []).join(', '))}" placeholder="Singapore, Indonesia"${dis}/></div>
          <div class="f"><label for="pf-raise">Raise amount</label><input class="in" id="pf-raise" type="number" min="0" step="1000" value="${v(w.raise_amount)}"${dis}/></div>
          <div class="f"><label for="pf-cur">Currency</label><select class="in" id="pf-cur"${dis}>${['SGD', 'USD', 'MYR', 'IDR', 'VND', 'THB', 'PHP', 'AED', 'EUR'].map((c) => `<option${c === w.currency ? ' selected' : ''}>${c}</option>`).join('')}</select></div>
          <div class="f"><label for="pf-tmin">Ticket size from</label><input class="in" id="pf-tmin" type="number" min="0" value="${v(w.ticket_min)}"${dis}/></div>
          <div class="f"><label for="pf-tmax">Ticket size to</label><input class="in" id="pf-tmax" type="number" min="0" value="${v(w.ticket_max)}"${dis}/></div>
          <div class="f"><label for="pf-close">Target close date</label><input class="in" id="pf-close" type="date" value="${v(w.target_close_date)}"${dis}/></div>
          <div class="f"><label for="pf-ins">Instrument</label><input class="in" id="pf-ins" value="${v(w.instrument)}" placeholder="Equity, SAFE, convertible note"${dis}/></div>
        </div>
        <div class="f" style="margin-top:12px"><label for="pf-sum">Company summary</label><textarea class="in" id="pf-sum"${dis}>${v(w.company_summary)}</textarea></div>
        ${edit ? '<div style="margin-top:12px"><button class="btn" type="submit"><span class="ms">save</span>Save mandate</button></div>' : '<p class="small faint">Only the founder-admin or your BANAHUB advisor can edit the mandate.</p>'}
      </form>
      <div class="card" style="margin-top:14px"><h2><span class="ms">slideshow</span>Pitch deck</h2>
        ${!paidRead() ? '<p class="muted">Deck storage and the agent’s deck review are part of the Paid Workspace.</p>' : deck ? `<p>Current deck: <b>${esc(deck.name)}</b> · version ${deck.version} · ${fmtD(deck.created_at)}</p><button class="btn sec" data-go="documents">Manage documents</button> <button class="btn sec" data-go="readiness">Ask the agent to read it</button>` : `<p class="muted">No deck uploaded yet.</p><button class="btn" data-go="documents"><span class="ms">upload_file</span>Upload deck (PDF)</button>`}
      </div>`;
  };
  BIND.profile = (m) => {
    m.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => go(b.dataset.go));
    const f = $('pf'); if (!f) return;
    const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const num = (id) => $(id).value === '' ? null : Number($(id).value);
      const patch = { name: $('pf-name').value.trim(), stage: $('pf-stage').value || null, sectors: list($('pf-sec').value), geography: list($('pf-geo').value),
        raise_amount: num('pf-raise'), currency: $('pf-cur').value, ticket_min: num('pf-tmin'), ticket_max: num('pf-tmax'), target_close_date: $('pf-close').value || null,
        instrument: $('pf-ins').value.trim() || null, company_summary: $('pf-sum').value.trim() || null };
      if (patch.ticket_min != null && patch.ticket_max != null && patch.ticket_min > patch.ticket_max) return toast('Ticket “from” is larger than “to”', true);
      const d = await run(() => q(S.sb.from('workspaces').update(patch).eq('id', S.ws.id).select('*').single()), 'Mandate saved');
      S.ws = d; render();
    };
  };

  // Readiness agent + report
  VIEWS.readiness = async () => {
    const [st, hist, rep] = await Promise.all([fnCall('readiness-agent', { action: 'status', workspace_id: S.ws.id }).catch((e) => ({ error: errMsg(e) })),
      fnCall('readiness-agent', { action: 'history', workspace_id: S.ws.id }).catch(() => ({ messages: [] })), latestReport()]);
    S.cache.agent = st; S.cache.report = rep;
    const live = st && st.agent && st.agent.status === 'live';
    const canChat = paidWrite() && ['admin', 'advisor', 'founder_admin', 'editor'].includes(S.role) && (live || (S.role === 'admin' && st.agent && st.agent.status === 'maintenance'));
    const left = st && st.cap != null ? Math.max(0, st.cap - st.used) : null;
    const msgs = (hist.messages || []);
    return head('Capital Readiness', 'A diagnostic agent that reads your deck and asks follow-up questions. <b>Diagnostic only — not investment advice or a guarantee.</b>') +
      `<div class="grid g2">
        <div class="card"><h2><span class="ms">smart_toy</span>Readiness Agent ${left != null ? `<span class="chip grey" style="margin-left:auto">${left} of ${st.cap} messages left this month</span>` : ''}</h2>
          ${st.error ? `<div class="note bad">${esc(st.error)}</div>` : !live ? `<div class="note warn"><span class="ms">pause_circle</span><div>${esc((st.agent && st.agent.message) || 'The Readiness Agent is switched off at the moment. Your history and reports stay available.')}</div></div>` : ''}
          <div class="row" style="margin:10px 0">
            <button class="btn sec sm" id="ra-deck"${canChat ? '' : ' disabled'}><span class="ms">description</span>${st.deck_read ? 'Re-read my deck' : 'Read my deck'}</button>
            <button class="btn sm" id="ra-report"${canChat ? '' : ' disabled'}><span class="ms">summarize</span>Generate report</button>
          </div>
          <div class="chat" id="ra-chat" aria-live="polite">${msgs.length ? msgs.map((x) => `<div class="msg ${x.role === 'user' ? 'u' : 'a'}">${esc(x.content)}</div>`).join('') : `<div class="msg a">Hello — I’m the Capital Readiness Agent. Upload your deck in Documents and press “Read my deck”, or tell me about your traction, unit economics, team, governance, data room, valuation expectations, use of funds and runway.</div>`}</div>
          <form id="ra-form" class="row" style="margin-top:10px"><label for="ra-in" class="sr">Message</label><textarea class="in" id="ra-in" rows="2" style="min-height:52px;flex:1" placeholder="${canChat ? 'Type your answer…' : 'Chat is not available'}"${canChat ? '' : ' disabled'}></textarea><button class="btn" type="submit"${canChat ? '' : ' disabled'}><span class="ms">send</span>Send</button></form>
          <p class="small faint" style="margin-top:8px">Conversations and memory stay inside this workspace and are never used for any other company.</p>
        </div>
        <div class="card" id="ra-rep">${reportHtml(rep)}</div>
      </div>`;
  };
  function reportHtml(rep) {
    if (!rep) return `<h2><span class="ms">summarize</span>Readiness Report</h2><p class="muted">No report yet. Chat with the agent (or have it read your deck), then press “Generate report”.</p>`;
    const dims = rep.dimensions || {}, gaps = rep.gaps || [], nar = rep.narrative || {}, t = rep.targeting || {};
    const founderEdit = (isFounder() || S.role === 'editor' || isStaff()) && paidWrite();
    return `<h2><span class="ms">summarize</span>Readiness Report <span class="small faint">v${rep.version}</span>
        <span style="margin-left:auto">${rep.status === 'reviewed' ? '<span class="chip">Reviewed</span>' : rep.status === 'rejected' ? '<span class="chip red">Rejected</span>' : '<span class="chip gold">Draft (AI)</span>'}</span></h2>
      <div class="score"><div class="ring" style="--p:${rep.score || 0}"><span>${rep.score ?? '–'}</span></div><div><div style="font-weight:800;font-size:18px">${esc(rep.label || '')}</div>
        <div class="small faint">0–100 diagnostic score. Diagnostic only — not investment advice or a guarantee.</div>${rep.review_note ? `<div class="small" style="margin-top:4px"><b>Advisor note:</b> ${esc(rep.review_note)}</div>` : ''}</div></div>
      ${isStaff() && rep.status !== 'reviewed' ? `<div class="row" style="margin:12px 0"><button class="btn sm" id="rr-ok"><span class="ms">verified</span>Mark reviewed</button><button class="btn danger sm" id="rr-no">Reject</button></div>` : ''}
      <h3>Dimensions</h3>${Object.keys(DIM).map((k) => { const d = dims[k] || {}; return `<div style="margin:6px 0"><div class="row" style="justify-content:space-between;gap:6px"><b class="small">${DIM[k]}</b><span class="small faint">${d.score ?? '–'}</span></div><div class="bar"><i style="width:${d.score || 0}%"></i></div>${d.summary ? `<div class="small muted">${esc(d.summary)}</div>` : ''}</div>`; }).join('')}
      <h3>Gaps (${gaps.length})</h3>
      <div class="tw"><table class="tbl"><thead><tr><th>Priority</th><th>Gap</th><th>Owner</th><th>Evidence missing</th><th>Next action</th></tr></thead><tbody>
        ${gaps.map((g) => `<tr><td><span class="pill ${esc(g.priority)}">${esc(g.priority)}</span><div class="small faint">${esc(DIM[g.dimension] || g.dimension)}</div></td><td>${esc(g.title)}</td><td>${esc(g.owner)}</td><td class="small">${esc(g.evidence_missing)}</td><td class="small">${esc(g.next_action)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No gaps listed.</td></tr>'}</tbody></table></div>
      <h3>Investment narrative (draft — editable)</h3>
      <form id="rr-nar">${Object.keys(NARR).map((k) => `<div class="f" style="margin-bottom:8px"><label for="nar-${k}">${NARR[k]}</label><textarea class="in" id="nar-${k}" rows="3" style="min-height:70px"${founderEdit ? '' : ' disabled'}>${esc(nar[k] || '')}</textarea></div>`).join('')}
        ${founderEdit ? '<button class="btn sec sm" type="submit"><span class="ms">save</span>Save narrative</button>' : ''}</form>
      <h3>Investor targeting suggestion</h3>
      <p class="small">${[['Sectors', t.sectors], ['Stages', t.stages], ['Geographies', t.geographies], ['Investor types', t.investor_types]].map(([l, v]) => `<b>${l}:</b> ${esc((v || []).join(', ') || '—')}`).join(' · ')}${t.ticket_min || t.ticket_max ? ` · <b>Ticket:</b> ${money(t.ticket_min, t.currency)} – ${money(t.ticket_max, '')}` : ''}</p>
      <button class="btn sec sm" data-go="investors"><span class="ms">search</span>Use in investor search</button>`;
  }
  BIND.readiness = (m) => {
    const chat = $('ra-chat'); if (chat) chat.scrollTop = chat.scrollHeight;
    const add = (role, text) => { const d = document.createElement('div'); d.className = 'msg ' + role; d.textContent = text; chat.appendChild(d); chat.scrollTop = chat.scrollHeight; return d; };
    const f = $('ra-form');
    if (f) f.onsubmit = async (e) => {
      e.preventDefault(); const t = $('ra-in').value.trim(); if (!t) return;
      add('u', t); $('ra-in').value = ''; const w = add('a', '…'); f.querySelector('button').disabled = true;
      try { const r = await fnCall('readiness-agent', { action: 'chat', workspace_id: S.ws.id, text: t }); w.textContent = r.reply; }
      catch (er) { w.textContent = '⚠ ' + errMsg(er); } finally { f.querySelector('button').disabled = false; }
    };
    if ($('ra-in')) $('ra-in').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); f.requestSubmit(); } };
    if ($('ra-deck')) $('ra-deck').onclick = async (e) => { e.target.disabled = true; add('a', 'Reading your deck…'); try { const r = await fnCall('readiness-agent', { action: 'read_deck', workspace_id: S.ws.id }); add('a', 'I’ve read your deck. Ask me anything, or tell me when you’re ready for follow-up questions.\n\n' + (r.notes_preview || '')); } catch (er) { add('a', '⚠ ' + errMsg(er)); } e.target.disabled = false; };
    if ($('ra-report')) $('ra-report').onclick = async (e) => { e.target.disabled = true; e.target.textContent = 'Generating…'; try { await fnCall('readiness-agent', { action: 'report', workspace_id: S.ws.id }); toast('Report generated — waiting for advisor review'); render(); } catch (er) { toast(errMsg(er), true); e.target.disabled = false; e.target.textContent = 'Generate report'; } };
    const rep = S.cache.report;
    if ($('rr-nar') && rep) $('rr-nar').onsubmit = async (e) => { e.preventDefault(); const n = {}; Object.keys(NARR).forEach((k) => n[k] = $('nar-' + k).value); await run(() => q(S.sb.from('readiness_reports').update({ narrative: n }).eq('id', rep.id)), 'Narrative saved'); };
    if ($('rr-ok')) $('rr-ok').onclick = () => review('reviewed');
    if ($('rr-no')) $('rr-no').onclick = () => review('rejected');
    async function review(status) {
      modal(`<h2>${status === 'reviewed' ? 'Mark report as reviewed' : 'Reject report'}</h2><div class="f"><label for="rv-note">Note for the founder${status === 'rejected' ? ' (required)' : ''}</label><textarea class="in" id="rv-note"></textarea></div>
        <div class="row" style="margin-top:12px"><button class="btn" id="rv-go">${status === 'reviewed' ? 'Mark reviewed' : 'Reject'}</button><button class="btn sec" data-close>Cancel</button></div>`);
      $('rv-go').onclick = async () => { const note = $('rv-note').value.trim(); if (status === 'rejected' && !note) return toast('Add a note', true);
        await run(() => q(S.sb.from('readiness_reports').update({ status, review_note: note || null }).eq('id', rep.id)), 'Saved'); closeModal(); render(); };
    }
    m.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => go(b.dataset.go));
  };

  // Investors (mandate-fit search) + exclusions
  VIEWS.investors = async () => {
    const [camps, excl] = await Promise.all([campaigns(), q(S.sb.from('exclusion_lists').select('*, investors(organization)').eq('workspace_id', S.ws.id).order('created_at', { ascending: false }))]);
    S.cache.camps = camps.filter((c) => !c.archived && c.status !== 'Closed');
    return head('Investors', 'Mandate-fit search across FundMatch investor profiles. The fit score is <b>mandate fit, not an investment recommendation</b>. Contact details are never shown — BANAHUB makes approved introductions.') +
      `<div class="card"><form class="row" id="iv-f"><div class="f" style="flex:1 1 240px"><label for="iv-q">Search firm, person or sector</label><input class="in" id="iv-q" type="search" placeholder="e.g. fintech"/></div>
        <div class="f" style="flex:1 1 200px"><label for="iv-t">Investor type</label><select class="in" id="iv-t"><option value="">All types</option>${['Venture Capital', 'Corporate VC', 'Angels & Syndicates', 'Single-Family Office', 'Multi-Family Office', 'Private Equity & Growth', 'Fund of Funds', 'LP', 'Institutional', 'Asset & Wealth Manager'].map((t) => `<option>${t}</option>`).join('')}</select></div>
        <button class="btn" type="submit"><span class="ms">search</span>Search</button></form>
        <div id="iv-res" style="margin-top:14px"><div class="loading">Searching…</div></div></div>
      <div class="card" style="margin-top:14px"><h2><span class="ms">block</span>Exclusion list <span class="small faint" style="margin-left:6px">never contacted from this workspace</span></h2>
        ${canEdit() ? `<form class="row" id="ex-f"><div class="f" style="flex:1 1 180px"><label for="ex-firm">Firm</label><input class="in" id="ex-firm"/></div><div class="f" style="flex:1 1 160px"><label for="ex-person">Person</label><input class="in" id="ex-person"/></div><div class="f" style="flex:1 1 180px"><label for="ex-email">Email</label><input class="in" id="ex-email" type="email"/></div><div class="f" style="flex:1 1 180px"><label for="ex-why">Reason</label><input class="in" id="ex-why" placeholder="Existing investor, conflict…"/></div><button class="btn sec" type="submit">Add</button></form>` : ''}
        <div class="tw" style="margin-top:10px"><table class="tbl"><thead><tr><th>Firm / person</th><th>Reason</th><th>Added</th><th></th></tr></thead><tbody>
        ${excl.map((x) => `<tr><td>${esc((x.investors && x.investors.organization) || x.firm || '')}${x.person ? ' · ' + esc(x.person) : ''}${x.email ? ' · ' + esc(x.email) : ''}</td><td class="small">${esc(x.reason || '')}</td><td class="small faint">${fmtD(x.created_at)}</td><td>${isFounder() || isStaff() ? `<button class="btn ghost sm" data-unex="${x.id}">Remove</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No exclusions.</td></tr>'}
        </tbody></table></div></div>`;
  };
  BIND.investors = (m) => {
    const search = async () => {
      const box = $('iv-res'); box.innerHTML = '<div class="loading">Searching…</div>';
      try {
        const types = $('iv-t').value ? [$('iv-t').value] : [];
        const rows = await q(S.sb.rpc('ws_investor_search', { p_ws: S.ws.id, p_q: $('iv-q').value.trim() || null, p_types: types, p_limit: 100 }));
        S.cache.search = rows;
        const addable = canEdit() && paidWrite() && S.cache.camps.length;
        box.innerHTML = rows.length ? `<p class="small muted">${rows.length} mandate-fit investor${rows.length === 1 ? '' : 's'} (minimum fit applied)</p><div class="tw"><table class="tbl"><thead><tr><th>Firm</th><th>Person</th><th>Fit <span class="faint" title="Mandate fit, not an investment recommendation">ⓘ</span></th><th>Why they fit</th><th>Links</th><th></th></tr></thead><tbody>
          ${rows.map((r, i) => `<tr><td><b>${esc(r.firm)}</b><div class="small faint">${esc(r.category || '')}${r.hq_region ? ' · ' + esc(r.hq_region) : ''}</div>${(r.recent_portfolio || []).length ? `<div class="small muted">Portfolio: ${esc(r.recent_portfolio.join(', '))}</div>` : ''}</td>
            <td>${esc(r.person || '—')}<div class="small faint">${esc(r.person_role || '')}</div></td>
            <td><b>${r.score}</b><div class="small faint">${esc(r.band || '')}</div><div class="small faint">mandate fit, not an investment recommendation</div></td>
            <td class="small">${esc((r.reasons || []).join(' · '))}${(r.flags || []).length ? `<div class="small" style="color:var(--amber)">${esc(r.flags.join(' · '))}</div>` : ''}</td>
            <td class="small">${r.linkedin_url ? `<a href="${esc(r.linkedin_url)}" target="_blank" rel="noopener">LinkedIn</a><br>` : ''}${r.verified_contact ? '<span class="chip" title="BANAHUB holds a verified contact; introductions go through your advisor">✓ verified contact</span>' : '<span class="faint">contact unverified</span>'}</td>
            <td>${addable ? `<button class="btn sec sm" data-add="${i}">Add to campaign</button>` : ''}${canEdit() ? ` <button class="btn ghost sm" data-ex="${i}">Exclude</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
          : '<div class="empty">No investors currently match this mandate above the minimum fit. Your advisor can broaden the mandate or add verified profiles.</div>';
        box.querySelectorAll('[data-add]').forEach((b) => b.onclick = () => addToCampaign(rows[b.dataset.add]));
        box.querySelectorAll('[data-ex]').forEach((b) => b.onclick = async () => { const r = rows[b.dataset.ex]; await run(() => q(S.sb.from('exclusion_lists').insert({ workspace_id: S.ws.id, investor_id: r.investor_id, reason: 'Excluded from search' })), 'Excluded'); render(); });
      } catch (e) { box.innerHTML = `<div class="note bad">${esc(errMsg(e))}</div>`; }
    };
    $('iv-f').onsubmit = (e) => { e.preventDefault(); search(); };
    search();
    if ($('ex-f')) $('ex-f').onsubmit = async (e) => { e.preventDefault(); const r = { workspace_id: S.ws.id, firm: $('ex-firm').value.trim() || null, person: $('ex-person').value.trim() || null, email: $('ex-email').value.trim() || null, reason: $('ex-why').value.trim() || null };
      if (!r.firm && !r.person && !r.email) return toast('Enter a firm, person or email', true); await run(() => q(S.sb.from('exclusion_lists').insert(r)), 'Added to exclusion list'); render(); };
    m.querySelectorAll('[data-unex]').forEach((b) => b.onclick = async () => { await run(() => q(S.sb.from('exclusion_lists').delete().eq('id', b.dataset.unex)), 'Removed'); render(); });
  };
  function addToCampaign(r) {
    const camps = S.cache.camps;
    modal(`<h2>Add ${esc(r.firm)} to a campaign</h2><p class="small muted">Adding changes the investor list version; the company and the advisor approve the list again before any outreach.</p>
      <div class="f"><label for="ac-c">Campaign</label><select class="in" id="ac-c">${camps.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
      <div class="row" style="margin-top:12px"><button class="btn" id="ac-go">Add to list</button><button class="btn sec" data-close>Cancel</button></div>`);
    $('ac-go').onclick = async () => { await run(() => q(S.sb.from('campaign_investors').insert({ campaign_id: $('ac-c').value, workspace_id: S.ws.id, investor_id: r.investor_id, person_name: r.person, person_role: r.person_role })), 'Added — list needs re-approval'); closeModal(); };
  }

  // Campaigns
  VIEWS.campaign = async () => {
    if (S.campaignId) return campaignDetail();
    const camps = await campaigns();
    if (camps.length === 1 && !isStaff()) { S.campaignId = camps[0].id; history.replaceState({}, '', `/workspace/${S.ws.id}/campaign/${camps[0].id}`); return campaignDetail(); }
    return head('Managed Capital Campaign', 'Run by your BANAHUB advisor with approval gates. Nothing is sent to investors without both approvals.', isStaff() && paidWrite() ? '<button class="btn" id="cp-new"><span class="ms">add</span>New campaign from mandate</button>' : '') +
      (camps.length ? `<div class="grid g2">${camps.map((c) => `<a class="card" href="/workspace/${S.ws.id}/campaign/${c.id}" data-link style="text-decoration:none;color:inherit"><h2>${esc(c.name)}<span style="margin-left:auto" class="chip ${c.status === 'Closed' ? 'grey' : ''}">${esc(c.status)}</span></h2><div class="small muted">${money(c.raise_amount, c.currency)} · ${esc(c.stage || '')} · ${esc((c.sectors || []).join(', '))}</div><div class="small faint">Created ${fmtD(c.created_at)}${c.archived ? ' · archived' : ''}</div></a>`).join('')}</div>`
        : `<div class="card empty">No campaign yet.${isStaff() ? '' : ' Your BANAHUB advisor sets it up from your mandate.'}</div>`);
  };
  BIND.campaign = (m) => {
    linkify(m);
    if ($('cp-new')) $('cp-new').onclick = () => {
      const w = S.ws;
      modal(`<h2>New campaign from mandate</h2><div class="grid g2">
        <div class="f"><label for="nc-n">Name</label><input class="in" id="nc-n" value="${esc(w.name)} — ${esc(w.stage || 'raise')}"/></div>
        <div class="f"><label for="nc-r">Raise amount (${esc(w.currency)})</label><input class="in" id="nc-r" type="number" value="${esc(w.raise_amount || '')}"/></div>
        <div class="f"><label for="nc-s">Stage</label><input class="in" id="nc-s" value="${esc(w.stage || '')}"/></div>
        <div class="f"><label for="nc-sec">Sectors</label><input class="in" id="nc-sec" value="${esc((w.sectors || []).join(', '))}"/></div>
        <div class="f"><label for="nc-geo">Geography</label><input class="in" id="nc-geo" value="${esc((w.geography || []).join(', '))}"/></div>
        <div class="f"><label for="nc-t">Target investor types</label><input class="in" id="nc-t" placeholder="Venture Capital, Corporate VC"/></div></div>
        <p class="small muted">The company confirms the mandate, raise amount and timeline before targeting.</p>
        <div class="row" style="margin-top:12px"><button class="btn" id="nc-go">Create campaign</button><button class="btn sec" data-close>Cancel</button></div>`);
      const L = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
      $('nc-go').onclick = async () => {
        const c = await run(() => q(S.sb.from('campaigns').insert({ workspace_id: w.id, name: $('nc-n').value.trim() || w.name, raise_amount: Number($('nc-r').value) || null, currency: w.currency, stage: $('nc-s').value.trim() || null,
          sectors: L($('nc-sec').value), geography: L($('nc-geo').value), target_investor_types: L($('nc-t').value), advisor_id: S.role === 'advisor' ? S.user.id : (w.advisor_id || null) }).select('id').single()), 'Campaign created');
        closeModal(); go('campaign', c.id);
      };
    };
  };

  async function campaignDetail() {
    const c = await q(S.sb.from('campaigns').select('*').eq('id', S.campaignId).eq('workspace_id', S.ws.id).maybeSingle());
    if (!c) return head('Campaign not found') + '<div class="card empty">This campaign is not in this workspace.</div>';
    const [cis, msgs, listAppr, statsR, upds] = await Promise.all([
      q(S.sb.from('campaign_investors').select('*, investors(organization, category, hq_region, linkedin_url)').eq('campaign_id', c.id).order('fit_score', { ascending: false })),
      q(S.sb.from('outreach_messages').select('id, channel, status, version, campaign_investor_id').eq('campaign_id', c.id)),
      approvalsFor('investor_list', c.id), S.sb.rpc('ws_campaign_stats', { p_campaign: c.id }),
      q(S.sb.from('campaign_updates').select('*').eq('campaign_id', c.id).order('week_start', { ascending: false })),
    ]);
    const st = statsR.data || {};
    S.cache.c = c; S.cache.cis = cis; S.cache.msgs = msgs; S.cache.upds = upds;
    const live = cis.filter((x) => x.stage !== 'Removed');
    const listOk = listAppr.filter((a) => a.target_version === c.list_version && a.decision === 'approved').length === 2;
    const side = mySide(), mine = listAppr.find((a) => a.side === side && a.target_version === c.list_version);
    const funnel = ['Contacted', 'Replied', 'Meeting Booked', 'Due Diligence'].map((s) => [s, live.filter((x) => STAGES.indexOf(x.stage) >= STAGES.indexOf(s) && x.stage !== 'Paused').length]);
    const closed = c.status === 'Closed' || c.archived;
    return head(c.name, `<span class="chip">${esc(c.status)}</span> · ${money(c.raise_amount, c.currency)} · ${esc(c.stage || '')} · ${esc((c.sectors || []).join(', '))}${c.target_investor_types && c.target_investor_types.length ? ' · ' + esc(c.target_investor_types.join(', ')) : ''}`,
      `<button class="btn sec" id="cd-csv"><span class="ms">download</span>CSV</button><button class="btn sec" id="cd-xlsx"><span class="ms">table_view</span>XLSX</button>${isStaff() && !closed ? `<select class="in" id="cd-status" style="width:auto">${CAMP_STATUS.filter((s) => s !== 'Closed').map((s) => `<option${s === c.status ? ' selected' : ''}>${s}</option>`).join('')}</select><button class="btn danger" id="cd-close">Close</button>` : ''}`) +
      (!c.company_confirmed_at ? `<div class="note warn" style="margin-bottom:14px"><span class="ms">task_alt</span><div><b>Company confirmation needed.</b> The founder-admin confirms the mandate, raise amount (${money(c.raise_amount, c.currency)}) and timeline before outreach.${isFounder() && paidWrite() ? ' <button class="btn sm" id="cd-confirm" style="margin-left:8px">Confirm mandate</button>' : ''}</div></div>`
        : `<div class="note" style="margin-bottom:14px"><span class="ms">verified</span><div>Mandate confirmed by the company on ${fmtDT(c.company_confirmed_at)}.</div></div>`) +
      `<div class="grid gauto" style="margin-bottom:14px">${[['On list', live.length], ...funnel].map(([k, v]) => `<div class="card stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('')}</div>
      <div class="grid g3" style="margin-bottom:14px"><div class="card stat"><div class="k">Reply rate</div><div class="v">${st.reply_rate != null ? st.reply_rate + '%' : '—'}</div><div class="s">replied ÷ contacted</div></div>
        <div class="card stat"><div class="k">This week</div><div class="v" style="font-size:18px">${st.this_week ? `${st.this_week.contacted} contacted · ${st.this_week.replied} replied · ${st.this_week.meetings} meetings` : '—'}</div></div>
        <div class="card stat"><div class="k">Avg days in stage</div><div class="s" style="margin-top:6px">${st.avg_days_in_stage ? Object.entries(st.avg_days_in_stage).map(([k, v]) => `${esc(k)}: <b>${v}</b>`).join(' · ') : '—'}</div></div></div>
      <div class="card" style="margin-bottom:14px"><h2><span class="ms">how_to_reg</span>Investor list approval</h2>
        ${apprChips(listAppr, c.list_version)}
        <p class="small muted" style="margin:8px 0">${listOk ? 'Approved by both sides. Investors can be contacted with approved messages.' : `Both the company founder-admin and the BANAHUB advisor approve list version ${c.list_version} before any outreach. Adding or removing an investor creates a new version.`}</p>
        ${side && paidWrite() && !closed && live.length && (!mine || mine.decision !== 'approved') ? `<div class="row"><button class="btn sm" id="la-ok">Approve list v${c.list_version}</button><button class="btn danger sm" id="la-no">Reject</button><button class="btn ghost sm" id="la-ask">Ask the other side to review</button></div>` : ''}</div>
      <div class="card" style="margin-bottom:14px"><h2><span class="ms">view_kanban</span>Pipeline</h2>
        <div class="kanban">${STAGES.map((s) => { const xs = live.filter((x) => x.stage === s); return `<div class="col"><h4>${s}<span>${xs.length}</span></h4>${xs.map((x) => `<div class="kc" data-ci="${x.id}" tabindex="0" role="button"><b>${esc(x.investors ? x.investors.organization : '')}</b><div class="small faint">${esc(x.person_name || '')}${x.person_role ? ' · ' + esc(x.person_role) : ''}</div><div class="small">Fit ${x.fit_score}${x.reply_pending_confirm ? ' · <span style="color:var(--amber)">reply to confirm</span>' : ''}${x.meeting_at ? ' · 📅 ' + fmtDT(x.meeting_at) : ''}</div></div>`).join('')}</div>`; }).join('')}</div>
        <p class="small faint" style="margin-top:8px">Fit = mandate fit, not an investment recommendation. Add investors from the <a href="/workspace/${S.ws.id}/investors" data-link>Investors</a> tab.</p></div>
      <div class="card" style="margin-bottom:14px"><h2><span class="ms">event_note</span>Weekly updates</h2>
        ${isStaff() && !closed ? '<button class="btn sec sm" id="wu-gen"><span class="ms">auto_awesome</span>Prepare this week’s draft</button>' : ''}
        ${upds.length ? upds.map((u) => `<div style="border-top:1px solid var(--line);padding:10px 0;margin-top:8px"><div class="row" style="justify-content:space-between"><b>Week of ${fmtD(u.week_start)}</b>${u.status === 'published' ? `<span class="chip">Published ${fmtD(u.published_at)}</span>` : '<span class="chip gold">Draft — advisor review</span>'}</div>
          <p style="white-space:pre-line;margin:6px 0">${esc(u.body)}</p>${u.next_steps ? `<div class="small"><b>Next steps</b><div style="white-space:pre-line">${esc(u.next_steps)}</div></div>` : ''}${u.blockers ? `<div class="small" style="margin-top:6px"><b>Blockers</b><div style="white-space:pre-line">${esc(u.blockers)}</div></div>` : ''}
          ${isStaff() && u.status === 'draft' ? `<button class="btn sm" data-wu="${u.id}" style="margin-top:8px">Edit & publish</button>` : ''}</div>`).join('') : '<p class="muted">No weekly updates yet.</p>'}</div>
      ${closed ? `<div class="card"><h2><span class="ms">inventory_2</span>Closed</h2><p><b>Outcome:</b> ${esc(c.outcome || '—')}</p><p><b>Lessons:</b> ${esc(c.lessons || '—')}</p><p class="small faint">Closed ${fmtD(c.closed_at)}. History is kept.</p></div>` : ''}`;
  }
  BIND.campaign_detail = (m) => {
    const c = S.cache.c; if (!c) return; linkify(m);
    if ($('cd-confirm')) $('cd-confirm').onclick = async () => { await run(() => q(S.sb.rpc('ws_confirm_campaign', { p_campaign: c.id })), 'Mandate confirmed'); render(); };
    const appr = async (type, id, decision, note) => { await run(() => q(S.sb.rpc('ws_approve', { p_type: type, p_id: id, p_decision: decision, p_note: note || null })), decision === 'approved' ? 'Approved' : 'Rejected'); render(); };
    if ($('la-ok')) $('la-ok').onclick = () => appr('investor_list', c.id, 'approved');
    if ($('la-no')) $('la-no').onclick = () => { const n = prompt('Reason for rejecting the list?'); if (n) appr('investor_list', c.id, 'rejected', n); };
    if ($('la-ask')) $('la-ask').onclick = () => run(() => fnCall('workspace-notify', { action: 'approval_request', workspace_id: S.ws.id, campaign_id: c.id, what: 'list' }).then((r) => { if (r && r.sent === false) throw new Error(r.reason || 'Email not sent'); }), 'Approval request emailed');
    if ($('cd-status')) $('cd-status').onchange = async (e) => { await run(() => q(S.sb.from('campaigns').update({ status: e.target.value }).eq('id', c.id)), 'Campaign status updated').catch(() => { }); render(); };
    if ($('cd-close')) $('cd-close').onclick = () => {
      modal(`<h2>Close campaign</h2><div class="f"><label for="cl-o">Outcome</label><input class="in" id="cl-o" placeholder="e.g. Round closed with lead investor / Paused until Q3"/></div><div class="f" style="margin-top:8px"><label for="cl-l">Lessons</label><textarea class="in" id="cl-l"></textarea></div>
        <p class="small muted">The campaign is archived; nothing is deleted.</p><div class="row" style="margin-top:12px"><button class="btn" id="cl-go">Close & archive</button><button class="btn sec" data-close>Cancel</button></div>`);
      $('cl-go').onclick = async () => { if (!$('cl-o').value.trim()) return toast('Record the outcome', true); await run(() => q(S.sb.from('campaigns').update({ status: 'Closed', outcome: $('cl-o').value.trim(), lessons: $('cl-l').value.trim() || null, archived: true }).eq('id', c.id)), 'Campaign closed'); closeModal(); render(); };
    };
    m.querySelectorAll('[data-ci]').forEach((el) => { el.onclick = () => investorPanel(el.dataset.ci); el.onkeydown = (e) => { if (e.key === 'Enter') investorPanel(el.dataset.ci); }; });
    if ($('wu-gen')) $('wu-gen').onclick = async () => { await run(() => q(S.sb.rpc('ws_weekly_draft', { p_campaign: c.id })), 'Draft prepared'); render(); };
    m.querySelectorAll('[data-wu]').forEach((b) => b.onclick = () => {
      const u = S.cache.upds.find((x) => x.id === b.dataset.wu);
      modal(`<h2>Weekly update — week of ${fmtD(u.week_start)}</h2><div class="f"><label for="wu-b">Summary</label><textarea class="in" id="wu-b">${esc(u.body)}</textarea></div><div class="f" style="margin-top:8px"><label for="wu-n">Next steps</label><textarea class="in" id="wu-n">${esc(u.next_steps || '')}</textarea></div><div class="f" style="margin-top:8px"><label for="wu-x">Blockers</label><textarea class="in" id="wu-x">${esc(u.blockers || '')}</textarea></div>
        <div class="row" style="margin-top:12px"><button class="btn sec" id="wu-save">Save draft</button><button class="btn" id="wu-pub">Publish & email the company</button><button class="btn ghost" data-close>Cancel</button></div>`);
      const save = (pub) => q(S.sb.from('campaign_updates').update({ body: $('wu-b').value, next_steps: $('wu-n').value, blockers: $('wu-x').value, ...(pub ? { status: 'published', published_at: new Date().toISOString(), reviewed_by: S.user.id } : {}) }).eq('id', u.id));
      $('wu-save').onclick = async () => { await run(() => save(false), 'Saved'); closeModal(); render(); };
      $('wu-pub').onclick = async () => { await run(() => save(true), 'Published'); fnCall('workspace-notify', { action: 'update_published', workspace_id: S.ws.id, update_id: u.id }).then((r) => toast(r && r.sent ? 'Update emailed to the team' : 'Published (email not sent: ' + ((r && r.reason) || 'not configured') + ')')).catch((e) => toast(errMsg(e), true)); closeModal(); render(); };
    });
    $('cd-csv').onclick = () => exportRows('csv'); $('cd-xlsx').onclick = () => exportRows('xlsx');
  };
  function exportRows(kind) {
    const rows = [['Firm', 'Category', 'Region', 'Person', 'Role', 'Fit (mandate fit, not a recommendation)', 'Stage', 'Contacted', 'Channel', 'Message version', 'Replied', 'Meeting', 'Outcome']].concat(
      S.cache.cis.map((x) => [x.investors && x.investors.organization, x.investors && x.investors.category, x.investors && x.investors.hq_region, x.person_name, x.person_role, x.fit_score, x.stage, x.contacted_at, x.channel, x.message_version, x.replied_at, x.meeting_at, x.outcome].map((v) => v == null ? '' : v)));
    const name = `${S.cache.c.name.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}`;
    if (kind === 'csv') {
      const csv = rows.map((r) => r.map((v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\n');
      return dl(new Blob(['﻿' + csv], { type: 'text/csv' }), name + '.csv');
    }
    const build = () => { const wb = window.XLSX.utils.book_new(); window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(rows), 'Pipeline'); window.XLSX.writeFile(wb, name + '.xlsx'); };
    if (window.XLSX) return build();
    const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'; s.onload = build; s.onerror = () => toast('Could not load the XLSX exporter — use CSV', true); document.head.appendChild(s);
  }
  function dl(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
  async function investorPanel(id) {
    const x = S.cache.cis.find((r) => r.id === id); if (!x) return;
    const msgs = S.cache.msgs.filter((mm) => mm.status === 'approved' && (!mm.campaign_investor_id || mm.campaign_investor_id === x.id));
    const staff = isStaff() && paidWrite();
    const canRemove = canEdit() && ['Targeting', 'Outreach Draft'].includes(x.stage) && paidWrite();
    modal(`<h2>${esc(x.investors.organization)}</h2>
      <p class="small muted">${esc(x.person_name || '')}${x.person_role ? ' · ' + esc(x.person_role) : ''} · Fit ${x.fit_score} (mandate fit, not an investment recommendation)</p>
      <p class="small">${esc((x.why_fit || []).join(' · '))}</p>
      <table class="tbl small"><tr><td class="muted">Stage</td><td>${esc(x.stage)}</td></tr><tr><td class="muted">Contacted</td><td>${fmtDT(x.contacted_at)} ${x.channel ? '· ' + esc(x.channel) + ' · v' + x.message_version : ''}</td></tr><tr><td class="muted">Replied</td><td>${fmtDT(x.replied_at)}</td></tr><tr><td class="muted">Meeting</td><td>${fmtDT(x.meeting_at)}</td></tr><tr><td class="muted">Outcome</td><td>${esc(x.outcome || '—')}</td></tr></table>
      ${staff ? `<h3 style="font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)">Advisor actions</h3>
        ${['Approved', 'Targeting', 'Outreach Draft'].includes(x.stage) ? `<div class="row"><div class="f" style="flex:1"><label for="ip-m">Approved message sent (by you, outside the platform)</label><select class="in" id="ip-m">${msgs.map((mm) => `<option value="${mm.id}">${mm.campaign_investor_id ? 'Personal' : 'Template'} · ${esc(mm.channel)} · v${mm.version}</option>`).join('') || '<option value="">No approved message yet</option>'}</select></div><button class="btn" id="ip-log"${msgs.length ? '' : ' disabled'}>Log as contacted</button></div>
          <p class="small faint">Logging checks in the database that the list and this message version have both approvals.</p>` : ''}
        <div class="row" style="margin-top:10px">
          ${x.stage === 'Contacted' ? '<button class="btn sec sm" data-st="Replied">Confirm reply received</button>' : ''}
          ${['Contacted', 'Replied'].includes(x.stage) ? '<button class="btn sec sm" id="ip-meet">Book meeting</button>' : ''}
          ${['Replied', 'Meeting Booked'].includes(x.stage) ? '<button class="btn sec sm" data-st="Due Diligence">Move to due diligence</button>' : ''}
          ${!['Closed', 'Paused', 'Removed'].includes(x.stage) ? '<button class="btn sec sm" data-st="Paused">Pause</button>' : ''}
          ${!['Closed', 'Removed'].includes(x.stage) ? '<button class="btn sec sm" id="ip-close">Close with outcome</button>' : ''}
          <button class="btn sec sm" id="ip-draft">Draft personal message</button>
        </div>` : ''}
      ${!isStaff() && x.stage === 'Contacted' && !x.reply_pending_confirm && canEdit() ? '<button class="btn sec sm" id="ip-replied">They replied to us directly</button>' : ''}
      ${canRemove ? '<button class="btn danger sm" id="ip-rm" style="margin-top:10px">Remove from list</button>' : ''}
      <div class="row" style="margin-top:14px"><button class="btn ghost" data-close>Close</button></div>`);
    const upd = async (patch, msg) => { await run(() => q(S.sb.from('campaign_investors').update(patch).eq('id', x.id)), msg); closeModal(); render(); };
    $('w-modal-box').querySelectorAll('[data-st]').forEach((b) => b.onclick = () => upd({ stage: b.dataset.st }, 'Updated'));
    if ($('ip-log')) $('ip-log').onclick = async () => { await run(() => q(S.sb.rpc('ws_log_contacted', { p_ci: x.id, p_message: $('ip-m').value })), 'Logged as contacted'); closeModal(); render(); };
    if ($('ip-rm')) $('ip-rm').onclick = () => upd({ stage: 'Removed' }, 'Removed — list needs re-approval');
    if ($('ip-replied')) $('ip-replied').onclick = () => upd({ reply_pending_confirm: true }, 'Your advisor will confirm the reply');
    if ($('ip-close')) $('ip-close').onclick = () => { const o = prompt('Outcome (e.g. Passed — too early / Invested / No reply)'); if (o) upd({ stage: 'Closed', outcome: o }, 'Closed'); };
    if ($('ip-meet')) $('ip-meet').onclick = () => {
      modal(`<h2>Book meeting — ${esc(x.investors.organization)}</h2><div class="f"><label for="mt-d">Date & time (SGT)</label><input class="in" id="mt-d" type="datetime-local"/></div><label class="small" style="display:flex;gap:8px;margin-top:10px"><input type="checkbox" id="mt-mail" checked/> Email the company team a calendar invite</label>
        <div class="row" style="margin-top:12px"><button class="btn" id="mt-go">Save</button><button class="btn sec" data-close>Cancel</button></div>`);
      $('mt-go').onclick = async () => { const v = $('mt-d').value; if (!v) return toast('Pick a date and time', true);
        const iso = new Date(v + ':00+08:00').toISOString();
        await run(() => q(S.sb.from('campaign_investors').update({ stage: 'Meeting Booked', meeting_at: iso }).eq('id', x.id)), 'Meeting booked');
        if ($('mt-mail').checked) fnCall('workspace-notify', { action: 'meeting', workspace_id: S.ws.id, campaign_investor_id: x.id }).then((r) => toast(r && r.sent ? 'Invite emailed' : 'Saved (email not sent: ' + ((r && r.reason) || 'not configured') + ')')).catch((e) => toast(errMsg(e), true));
        closeModal(); render(); };
    };
    if ($('ip-draft')) $('ip-draft').onclick = () => draftMessage(S.cache.c, x);
  }
  function draftMessage(c, x) {
    modal(`<h2>${x ? 'Personal message — ' + esc(x.investors.organization) : 'Message template'}</h2>
      <div class="grid g2"><div class="f"><label for="dm-ch">Channel</label><select class="in" id="dm-ch"><option value="email">Email</option><option value="linkedin">LinkedIn</option></select></div><div class="f"><label for="dm-s">Subject (email)</label><input class="in" id="dm-s"/></div></div>
      <div class="f" style="margin-top:8px"><label for="dm-b">Message</label><textarea class="in" id="dm-b" rows="8" placeholder="Short, personal opener using the company narrative. No guarantees, no offer of securities."></textarea></div>
      ${x && S.cache.agent !== false ? '<button class="btn ghost sm" id="dm-ai" style="margin-top:6px"><span class="ms">auto_awesome</span>Draft with the Readiness Agent</button>' : ''}
      <p class="small faint">Saved as a draft. Nothing is sent: the company and the advisor approve it, then the advisor sends it personally and logs it.</p>
      <div class="row" style="margin-top:12px"><button class="btn" id="dm-go">Save draft</button><button class="btn sec" data-close>Cancel</button></div>`);
    if ($('dm-ai')) $('dm-ai').onclick = async (e) => { e.target.disabled = true; e.target.textContent = 'Drafting…';
      try { const r = await fnCall('readiness-agent', { action: 'draft_outreach', workspace_id: S.ws.id, campaign_investor_id: x.id, channel: $('dm-ch').value }); $('dm-s').value = r.subject || ''; $('dm-b').value = r.body || ''; }
      catch (er) { toast(errMsg(er), true); } e.target.disabled = false; e.target.textContent = 'Draft with the Readiness Agent'; $('dm-b').dataset.ai = '1'; };
    $('dm-go').onclick = async () => { const body = $('dm-b').value.trim(); if (!body) return toast('Write the message', true);
      await run(() => q(S.sb.from('outreach_messages').insert({ campaign_id: c.id, workspace_id: S.ws.id, campaign_investor_id: x ? x.id : null, channel: $('dm-ch').value, subject: $('dm-s').value.trim() || null, body, drafted_by_agent: $('dm-b').dataset.ai === '1' })), 'Draft saved — send for approval in Messages'); closeModal(); render(); };
  }

  // Messages (all campaigns)
  VIEWS.messages = async () => {
    const [msgs, camps] = await Promise.all([q(S.sb.from('outreach_messages').select('*, campaign_investors(person_name, investors(organization))').eq('workspace_id', S.ws.id).order('updated_at', { ascending: false })), campaigns()]);
    const ids = msgs.map((x) => x.id);
    const appr = ids.length ? await q(S.sb.from('approvals').select('target_id, side, decision, target_version, note, created_at, users:approver_id(full_name, email)').eq('target_type', 'message').in('target_id', ids)) : [];
    S.cache.msgs = msgs; S.cache.camps = camps; S.cache.appr = appr;
    const open = camps.filter((c) => !c.archived && c.status !== 'Closed');
    const label = { draft: '<span class="chip grey">Draft</span>', pending_approval: '<span class="chip amber">Awaiting approval</span>', approved: '<span class="chip">Approved</span>', sent: '<span class="chip blue">Sent</span>', rejected: '<span class="chip red">Rejected</span>' };
    return head('Messages', 'Outreach drafts and templates. Each version needs the company founder-admin <b>and</b> the BANAHUB advisor to approve. Editing creates a new version.',
      canEdit() && paidWrite() && open.length ? `<select class="in" id="mg-c" style="width:auto">${open.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select><button class="btn" id="mg-new"><span class="ms">add</span>New template</button>` : '') +
      (msgs.length ? msgs.map((x) => { const a = appr.filter((y) => y.target_id === x.id); const mine = a.find((y) => y.side === mySide() && y.target_version === x.version);
        return `<div class="card" style="margin-bottom:12px"><div class="row" style="justify-content:space-between"><div><b>${x.campaign_investor_id ? esc(x.campaign_investors && x.campaign_investors.investors ? x.campaign_investors.investors.organization : 'Investor') : 'Template — whole list'}</b> <span class="small faint">· ${esc(x.channel)} · v${x.version}${x.drafted_by_agent ? ' · drafted by agent' : ''}</span></div>${label[x.status] || ''}</div>
          ${x.subject ? `<div class="small" style="margin-top:6px"><b>Subject:</b> ${esc(x.subject)}</div>` : ''}<div style="white-space:pre-wrap;margin:8px 0;background:#f7f8f6;border-radius:8px;padding:10px">${esc(x.body)}</div>
          ${apprChips(a, x.version)}
          <div class="row" style="margin-top:10px">
            ${x.status !== 'sent' && mySide() && paidWrite() && (!mine || mine.decision !== 'approved') ? `<button class="btn sm" data-ap="${x.id}">Approve v${x.version}</button><button class="btn danger sm" data-rj="${x.id}">Reject</button>` : ''}
            ${x.status !== 'sent' && canEdit() && paidWrite() ? `<button class="btn sec sm" data-ed="${x.id}">Edit (new version)</button>` : ''}
            ${x.status === 'approved' && isStaff() ? `<button class="btn ghost sm" data-cp="${x.id}"><span class="ms">content_copy</span>Copy to send</button>` : ''}
            ${x.status === 'draft' && canEdit() && paidWrite() ? `<button class="btn ghost sm" data-ask="${x.campaign_id}">Request approval</button>` : ''}
          </div></div>`; }).join('') : '<div class="card empty">No outreach drafts yet.</div>');
  };
  BIND.messages = (m) => {
    const find = (id) => S.cache.msgs.find((x) => x.id === id);
    const appr = async (id, d, note) => { await run(() => q(S.sb.rpc('ws_approve', { p_type: 'message', p_id: id, p_decision: d, p_note: note || null })), d === 'approved' ? 'Approved' : 'Rejected'); render(); };
    m.querySelectorAll('[data-ap]').forEach((b) => b.onclick = () => appr(b.dataset.ap, 'approved'));
    m.querySelectorAll('[data-rj]').forEach((b) => b.onclick = () => { const n = prompt('What should change?'); if (n) appr(b.dataset.rj, 'rejected', n); });
    m.querySelectorAll('[data-cp]').forEach((b) => b.onclick = () => { const x = find(b.dataset.cp); navigator.clipboard.writeText((x.subject ? x.subject + '\n\n' : '') + x.body).then(() => toast('Copied — send it personally, then log it in the pipeline')); });
    m.querySelectorAll('[data-ask]').forEach((b) => b.onclick = () => run(() => fnCall('workspace-notify', { action: 'approval_request', workspace_id: S.ws.id, campaign_id: b.dataset.ask, what: 'messages' }).then((r) => { if (r && r.sent === false) throw new Error(r.reason || 'Email not sent'); }), 'Approval request emailed'));
    m.querySelectorAll('[data-ed]').forEach((b) => b.onclick = () => { const x = find(b.dataset.ed);
      modal(`<h2>Edit message (creates version ${x.version + 1})</h2>${x.channel === 'email' ? `<div class="f"><label for="em-s">Subject</label><input class="in" id="em-s" value="${esc(x.subject || '')}"/></div>` : ''}<div class="f" style="margin-top:8px"><label for="em-b">Message</label><textarea class="in" id="em-b" rows="9">${esc(x.body)}</textarea></div>
        <p class="small faint">Existing approvals apply to version ${x.version} only.</p><div class="row" style="margin-top:12px"><button class="btn" id="em-go">Save new version</button><button class="btn sec" data-close>Cancel</button></div>`);
      $('em-go').onclick = async () => { await run(() => q(S.sb.from('outreach_messages').update({ body: $('em-b').value, ...(x.channel === 'email' ? { subject: $('em-s').value } : {}) }).eq('id', x.id)), 'New version saved'); closeModal(); render(); }; });
    if ($('mg-new')) $('mg-new').onclick = () => draftMessage({ id: $('mg-c').value }, null);
  };

  // Documents
  VIEWS.documents = async () => {
    const docs = await q(S.sb.from('workspace_documents').select('*, users:uploaded_by(full_name, email)').eq('workspace_id', S.ws.id).order('created_at', { ascending: false }));
    let log = [];
    if (isFounder() || isStaff()) log = await q(S.sb.from('workspace_doc_access').select('action, at, document_id, user_id').eq('workspace_id', S.ws.id).order('at', { ascending: false }).limit(30)).catch(() => []);
    S.cache.docs = docs;
    const can = canEdit() && (isStaff() || paidWrite());
    return head('Documents', 'Pitch deck, financials and data-room links. Files are stored privately for this workspace; nothing is shared with investors without the founder’s consent.') +
      (can ? `<div class="card" style="margin-bottom:14px"><h2><span class="ms">upload</span>Add a document</h2><form class="row" id="dc-f"><div class="f" style="flex:0 1 180px"><label for="dc-k">Type</label><select class="in" id="dc-k"><option value="deck">Pitch deck (PDF)</option><option value="financials">Financials</option><option value="other">Other</option><option value="dataroom_link">Data-room link</option></select></div>
        <div class="f" style="flex:1 1 260px" id="dc-file-w"><label for="dc-file">File (max 50 MB)</label><input class="in" id="dc-file" type="file" accept=".pdf,.xlsx,.xls,.csv,.docx,.pptx"/></div>
        <div class="f" style="flex:1 1 260px" id="dc-url-w" hidden><label for="dc-url">Link</label><input class="in" id="dc-url" type="url" placeholder="https://"/><label for="dc-name" class="sr">Name</label><input class="in" id="dc-name" placeholder="Name" style="margin-top:6px"/></div>
        <button class="btn" type="submit">Upload</button></form></div>` : '') +
      `<div class="card"><div class="tw"><table class="tbl"><thead><tr><th>Document</th><th>Type</th><th>Version</th><th>Uploaded</th><th>Share with investors</th><th></th></tr></thead><tbody>
        ${docs.map((d) => `<tr><td><b>${esc(d.name)}</b>${d.is_current ? '' : ' <span class="chip grey">old version</span>'}</td><td>${esc({ deck: 'Pitch deck', financials: 'Financials', dataroom_link: 'Data-room link', other: 'Other' }[d.kind])}</td><td>v${d.version}</td><td class="small">${fmtD(d.created_at)}<div class="faint">${esc((d.users && (d.users.full_name || d.users.email)) || '')}</div></td>
          <td>${isFounder() ? `<label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-share="${d.id}"${d.share_with_investors ? ' checked' : ''}/> consent</label>` : d.share_with_investors ? '<span class="chip">Consent given</span>' : '<span class="faint small">Not shared</span>'}</td>
          <td><button class="btn sec sm" data-open="${d.id}">${d.url ? 'Open link' : 'View'}</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No documents yet.</td></tr>'}</tbody></table></div></div>
      ${log.length ? `<div class="card" style="margin-top:14px"><h2><span class="ms">visibility</span>Access log</h2><ul class="act-list">${log.map((l) => `<li><span class="faint small" style="min-width:120px">${fmtDT(l.at)}</span>${esc(l.action)} · ${esc((docs.find((d) => d.id === l.document_id) || {}).name || 'document')}</li>`).join('')}</ul></div>` : ''}`;
  };
  BIND.documents = (m) => {
    const k = $('dc-k');
    if (k) { k.onchange = () => { const link = k.value === 'dataroom_link'; $('dc-file-w').hidden = link; $('dc-url-w').hidden = !link; };
      $('dc-f').onsubmit = async (e) => {
        e.preventDefault(); const btn = e.target.querySelector('button'); btn.disabled = true;
        try {
          if (k.value === 'dataroom_link') {
            const url = $('dc-url').value.trim(); if (!/^https:\/\//.test(url)) throw new Error('Use an https:// link');
            await q(S.sb.from('workspace_documents').insert({ workspace_id: S.ws.id, kind: 'dataroom_link', name: $('dc-name').value.trim() || url, url }));
          } else {
            const f = $('dc-file').files[0]; if (!f) throw new Error('Choose a file'); if (f.size > 50 * 1024 * 1024) throw new Error('Max 50 MB');
            if (k.value === 'deck' && !/\.pdf$/i.test(f.name)) throw new Error('Upload the deck as a PDF');
            const path = `${S.ws.id}/${crypto.randomUUID()}-${f.name.replace(/[^\w.\-]+/g, '_').slice(-80)}`;
            const up = await S.sb.storage.from('workspace-docs').upload(path, f, { contentType: f.type || 'application/octet-stream', upsert: false });
            if (up.error) throw new Error(up.error.message);
            await q(S.sb.from('workspace_documents').insert({ workspace_id: S.ws.id, kind: k.value, name: f.name, path, mime: f.type, size: f.size }));
          }
          toast('Uploaded'); render();
        } catch (er) { toast(errMsg(er), true); btn.disabled = false; }
      };
    }
    m.querySelectorAll('[data-open]').forEach((b) => b.onclick = async () => {
      const d = S.cache.docs.find((x) => x.id === b.dataset.open);
      S.sb.from('workspace_doc_access').insert({ workspace_id: S.ws.id, document_id: d.id, user_id: S.user.id, action: d.url ? 'open_link' : 'view' }).then(() => { });
      if (d.url) return window.open(d.url, '_blank', 'noopener');
      const r = await S.sb.storage.from('workspace-docs').createSignedUrl(d.path, 300);
      if (r.error) return toast(r.error.message, true); window.open(r.data.signedUrl, '_blank', 'noopener');
    });
    m.querySelectorAll('[data-share]').forEach((c) => c.onchange = async () => { await run(() => q(S.sb.from('workspace_documents').update({ share_with_investors: c.checked }).eq('id', c.dataset.share)), c.checked ? 'Consent recorded' : 'Consent withdrawn').catch(() => { c.checked = !c.checked; }); });
  };

  // Team
  VIEWS.team = async () => {
    const [mem, lim] = await Promise.all([members(), S.sb.rpc('ws_seat_limit', { p_ws: S.ws.id })]);
    const used = mem.filter((x) => x.status !== 'revoked').length, manage = isFounder() || isStaff();
    return head('Team', `Seats used: <b>${used} of ${lim.data}</b>${S.status === 'free' ? ' · invite your team with the Paid Workspace' : ''}`) +
      (manage ? `<div class="card" style="margin-bottom:14px"><h2><span class="ms">person_add</span>Invite</h2><form class="row" id="tm-f"><div class="f" style="flex:1 1 260px"><label for="tm-e">Email</label><input class="in" id="tm-e" type="email" required/></div><div class="f" style="flex:0 1 170px"><label for="tm-r">Role</label><select class="in" id="tm-r"><option value="editor">Editor</option><option value="viewer">Viewer</option>${isStaff() ? '<option value="founder_admin">Founder-Admin</option>' : ''}</select></div><button class="btn" type="submit">Invite</button></form>
        <p class="small faint" style="margin-top:8px">Editors can edit drafts, documents and the narrative. Viewers can read. Only the founder-admin approves lists and messages for the company.</p></div>` : '') +
      `<div class="card"><div class="tw"><table class="tbl"><thead><tr><th>Member</th><th>Role</th><th>Status</th><th>Since</th><th></th></tr></thead><tbody>
      ${mem.map((x) => `<tr><td>${esc((x.users && (x.users.full_name || x.users.email)) || x.invited_email)}<div class="small faint">${esc((x.users && x.users.email) || x.invited_email || '')}</div></td>
        <td>${manage && x.user_id !== S.user.id && x.status !== 'revoked' && (isStaff() || x.role !== 'founder_admin') ? `<select class="in" data-role="${x.id}" style="width:auto">${['editor', 'viewer'].concat(isStaff() ? ['founder_admin'] : []).map((r) => `<option value="${r}"${r === x.role ? ' selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}${!isStaff() && x.role === 'founder_admin' ? '<option selected>Founder-Admin</option>' : ''}</select>` : esc(ROLE_LABEL[x.role])}</td>
        <td>${x.status === 'active' ? '<span class="chip">Active</span>' : x.status === 'invited' ? '<span class="chip amber">Invited</span>' : '<span class="chip grey">Revoked</span>'}</td><td class="small faint">${fmtD(x.created_at)}</td>
        <td>${manage && x.user_id !== S.user.id && x.status !== 'revoked' && (isStaff() || x.role !== 'founder_admin') ? `<button class="btn danger sm" data-rev="${x.id}">Remove access</button>` : ''}${manage && x.status === 'invited' ? ` <button class="btn ghost sm" data-resend="${esc(x.invited_email)}">Resend</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
  };
  BIND.team = (m) => {
    const notify = (email) => fnCall('workspace-notify', { action: 'invite', workspace_id: S.ws.id, email }).then((r) => toast(r && r.sent ? 'Invitation emailed' : 'Invitation saved (email not sent: ' + ((r && r.reason) || 'not configured') + ')')).catch((e) => toast(errMsg(e), true));
    if ($('tm-f')) $('tm-f').onsubmit = async (e) => { e.preventDefault(); const email = $('tm-e').value.trim().toLowerCase();
      await run(() => q(S.sb.from('workspace_members').insert({ workspace_id: S.ws.id, invited_email: email, role: $('tm-r').value, status: 'invited', invited_by: S.user.id })));
      notify(email); render(); };
    m.querySelectorAll('[data-rev]').forEach((b) => b.onclick = async () => { if (!confirm('Remove this person’s access now?')) return; await run(() => q(S.sb.from('workspace_members').update({ status: 'revoked' }).eq('id', b.dataset.rev)), 'Access removed'); render(); });
    m.querySelectorAll('[data-role]').forEach((s) => s.onchange = async () => { await run(() => q(S.sb.from('workspace_members').update({ role: s.value }).eq('id', s.dataset.role)), 'Role updated').catch(() => { }); render(); });
    m.querySelectorAll('[data-resend]').forEach((b) => b.onclick = () => notify(b.dataset.resend));
  };

  // Settings
  VIEWS.settings = async () => {
    const acts = await q(S.sb.from('workspace_activity').select('action, entity_type, created_at, detail, users:actor_id(full_name, email)').eq('workspace_id', S.ws.id).order('created_at', { ascending: false }).limit(100));
    return head('Settings') + `<div class="grid g2"><div class="card"><h2><span class="ms">info</span>Workspace</h2><table class="tbl"><tr><td class="muted">Status</td><td>${wsChip(S.ws.status)}</td></tr><tr><td class="muted">Plan</td><td>${statusChip(S.status)} <a href="/workspace/${S.ws.id}/billing" data-link>Billing</a></td></tr>
        <tr><td class="muted">Created</td><td>${fmtD(S.ws.created_at)}</td></tr><tr><td class="muted">Your role</td><td>${esc(ROLE_LABEL[S.role] || '')}</td></tr></table>
        <p class="small faint">Workspace status, advisor and engagement terms are managed by BANAHUB. Fees are agreed in advance in a scoped engagement.</p></div>
      <div class="card"><h2><span class="ms">block</span>Exclusion list</h2><p class="muted">Firms and people this workspace must never contact.</p><a class="btn sec" href="/workspace/${S.ws.id}/investors" data-link>Manage exclusions</a></div></div>
      <div class="card" style="margin-top:14px"><h2><span class="ms">history</span>Activity log</h2><ul class="act-list">${acts.map((a) => `<li><span class="faint small" style="min-width:120px">${fmtDT(a.created_at)}</span><span>${esc(actLabel(a))}<span class="faint"> · ${esc((a.users && (a.users.full_name || a.users.email)) || 'BANAHUB system')}</span></span></li>`).join('') || '<li class="muted">No activity yet.</li>'}</ul></div>`;
  };
  BIND.settings = (m) => linkify(m);

  // Billing
  VIEWS.billing = async () => {
    const qs = new URLSearchParams(location.search);
    const msg = qs.get('status') === 'success' ? '<div class="note" style="margin-bottom:14px"><span class="ms">check_circle</span><div>Payment received by Stripe. Access unlocks as soon as Stripe confirms it (usually within a minute) — refresh this page.</div></div>'
      : qs.get('status') === 'cancelled' ? '<div class="note warn" style="margin-bottom:14px"><span class="ms">info</span><div>Checkout was cancelled. Nothing was charged.</div></div>' : '';
    const b = await fnCall('workspace-billing', { action: 'summary', workspace_id: S.ws.id });
    S.cache.billing = b;
    const p = b.plan || {}, sub = b.subscription || {}, cur = p.currency || 'SGD';
    const manualTrial = b.status === 'trialing' && sub.source === 'manual';
    const paidish = ['active', 'trialing', 'past_due'].includes(b.status) && !manualTrial && !S.preview;
    return head('Billing', 'Paid Workspace for this mandate. Separate from the $8 / $88 FundMatch membership, which stays as it is.') + msg +
      `<div class="grid g2"><div class="card"><h2><span class="ms">workspace_premium</span>${esc(p.name || 'Paid Workspace')}${p.custom ? ' <span class="chip gold">Custom engagement price</span>' : ''}</h2>
        <p class="muted">${esc(p.description || '')}</p>
        <div class="row" style="gap:24px;margin:10px 0"><div><div class="price">${p.monthly_price ? money(p.monthly_price, cur) : '—'}</div><div class="small faint">per month</div></div><div><div class="price">${p.annual_price ? money(p.annual_price, cur) : '—'}</div><div class="small faint">per year</div></div></div>
        <p class="small muted">${p.seat_limit || 10} team seats · ${p.agent_msg_cap || 100} agent messages / month${p.trial_days ? ` · ${p.trial_days}-day trial` : ''}</p>
        ${b.can_manage && !paidish ? `<div class="row" style="margin-top:10px">${p.monthly_price ? '<button class="btn" data-buy="monthly" data-m="card">Pay monthly by card</button>' : ''}${p.annual_price ? '<button class="btn sec" data-buy="annual" data-m="card">Pay annually by card</button>' : ''}</div>
          ${cur === 'SGD' ? `<div class="note" style="margin-top:12px"><span class="ms">qr_code_2</span><div><b>Paying from Singapore?</b> Choose PayNow: Stripe sends an invoice each period that you pay by PayNow QR (or card). Access unlocks when the first invoice is paid.<div class="row" style="margin-top:8px">${p.monthly_price ? '<button class="btn sec sm" data-buy="monthly" data-m="paynow">PayNow — monthly invoice</button>' : ''}${p.annual_price ? '<button class="btn sec sm" data-buy="annual" data-m="paynow">PayNow — annual invoice</button>' : ''}</div></div></div>` : ''}` : ''}
        ${!b.can_manage ? '<p class="small faint">Only the company founder-admin can change the plan.</p>' : ''}
        <p class="small faint" style="margin-top:10px">Fees for advisory services beyond the workspace are agreed in advance in a scoped engagement. No fee is tied to investor commitments in this workspace.</p></div>
      <div class="card"><h2><span class="ms">receipt_long</span>Your plan</h2><table class="tbl"><tr><td class="muted">Status</td><td>${statusChip(b.status)}</td></tr>
        <tr><td class="muted">Billing</td><td>${esc(manualTrial ? 'Free trial' : sub.source === 'manual' && b.status === 'active' ? 'Granted by BANAHUB' : sub.source === 'manual' && b.status !== 'free' ? 'Granted by BANAHUB' : sub.billing_period ? `${sub.billing_period} · ${sub.payment_method === 'paynow' ? 'PayNow invoice' : 'card'}` : '—')}</td></tr>
        <tr><td class="muted">Next invoice</td><td>${b.next_invoice ? `${fmtD(b.next_invoice.date * 1000)} · ${money(b.next_invoice.amount, b.next_invoice.currency)}` : sub.trial_ends_at ? 'Trial ends ' + fmtD(sub.trial_ends_at) : sub.access_until && sub.source === 'manual' ? 'Access until ' + fmtD(sub.access_until) : '—'}</td></tr>
        ${sub.cancel_at_period_end ? `<tr><td class="muted">Cancels</td><td>${fmtD(sub.current_period_end)}</td></tr>` : ''}</table>
        ${b.can_manage && sub.stripe_subscription_id ? '<button class="btn sec" id="bl-portal" style="margin-top:12px"><span class="ms">open_in_new</span>Change, cancel or update payment</button>' : ''}</div></div>
      <div class="card" style="margin-top:14px"><h2><span class="ms">description</span>Invoices</h2><div class="tw"><table class="tbl"><thead><tr><th>Invoice</th><th>Date</th><th>Amount</th><th>Status</th><th></th></tr></thead><tbody>
        ${(b.invoices || []).map((i) => `<tr><td>${esc(i.number || i.id)}</td><td>${fmtD(i.created * 1000)}</td><td>${money(i.total, i.currency)}</td><td>${esc(i.status)}</td><td>${i.status === 'open' && i.hosted_invoice_url ? `<a class="btn sm" href="${esc(i.hosted_invoice_url)}" target="_blank" rel="noopener">Pay (PayNow / card)</a>` : ''}${i.invoice_pdf ? ` <a href="${esc(i.invoice_pdf)}" target="_blank" rel="noopener">PDF</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No invoices yet.</td></tr>'}</tbody></table></div></div>`;
  };
  BIND.billing = (m) => {
    m.querySelectorAll('[data-buy]').forEach((b) => b.onclick = async () => { b.disabled = true; try { const r = await fnCall('workspace-billing', { action: 'checkout', workspace_id: S.ws.id, period: b.dataset.buy, method: b.dataset.m }); location.href = r.url; } catch (e) { toast(errMsg(e), true); b.disabled = false; } });
    if ($('bl-portal')) $('bl-portal').onclick = async () => { try { const r = await fnCall('workspace-billing', { action: 'portal', workspace_id: S.ws.id }); location.href = r.url; } catch (e) { toast(errMsg(e), true); } };
  };

  // campaign detail shares the campaign tab
  const _bc = BIND.campaign; BIND.campaign = (m) => S.campaignId ? BIND.campaign_detail(m) : _bc(m);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
