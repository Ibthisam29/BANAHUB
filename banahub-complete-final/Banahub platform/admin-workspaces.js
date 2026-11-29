/* BANAHUB Admin OS — Client Workspaces (/admin/workspaces) and Managed Campaigns (/admin/campaigns).
 * Workspaces: create, status, advisor, manual paid access / trial / revoke, custom engagement price, agent cap, minimum fit,
 * engagement terms (success fee stays off until legal review is recorded — enforced by the database).
 * Campaigns: every campaign across workspaces, advisor assignment, approval state, funnel. Plans: Paid Workspace pricing (editable).
 * All rules are enforced by RLS + triggers (migration 36); this screen only calls them.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const notify = (m, t) => (window.toast ? window.toast(m, t || 'success') : alert(m));
  const OS = () => window.__OS || {};
  const sb = () => OS().sb;
  async function q(p) { const r = await p; if (r.error) throw new Error(r.error.message); return r.data; }
  const fmtD = (d) => d ? new Date(d).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const money = (n, c) => n == null ? '—' : `${c || ''} ${Number(n).toLocaleString('en-SG')}`.trim();
  const staffOk = () => ['ceo_admin', 'advisor'].includes(OS().role);
  const ceo = () => OS().role === 'ceo_admin';
  const SUBC = { free: 'badge', trialing: 'badge badge-blue', active: 'badge badge-green', past_due: 'badge badge-red', cancelled: 'badge badge-red' };
  const W = { list: [], subs: {}, advisors: [], f: { q: '', sub: '', status: '' } };
  const SCREENS = [['os-workspaces', 'workspaces', 'Client Workspaces', 'Per-mandate workspaces, paid access, advisors and engagement terms'],
    ['os-ws-campaigns', 'campaign', 'Managed Campaigns', 'All campaigns, advisor assignment and approval gates'],
    ['os-ws-plans', 'sell', 'Plans & Access', 'Paid Workspace pricing, free trial and complimentary access (membership pricing is separate)']];

  async function advisors() {
    const o = OS(); let people = [];
    if (Array.isArray(o.people) && o.people.length && Array.isArray(o.staff)) {
      const ids = new Set(o.staff.filter((x) => x.active !== false && ['advisor', 'ceo_admin'].includes(x.role)).map((x) => x.user_id));
      people = o.people.filter((p) => ids.has(p.id) || p.role === 'admin');
    }
    if (!people.length) {
      const staff = await q(sb().from('os_staff').select('user_id, role, active').eq('active', true).in('role', ['advisor', 'ceo_admin'])).catch(() => []);
      const admins = await q(sb().from('users').select('id, full_name, email').eq('role', 'admin')).catch(() => []);
      const ids = [...new Set([...staff.map((x) => x.user_id), ...admins.map((a) => a.id)])];
      people = ids.length ? await q(sb().from('users').select('id, full_name, email').in('id', ids)).catch(() => admins) : admins;
    }
    W.advisors = people.sort((a, b) => String(a.full_name || a.email).localeCompare(String(b.full_name || b.email)));
  }
  const advName = (id) => { const p = W.advisors.find((x) => x.id === id); return p ? (p.full_name || p.email) : id ? 'Staff member' : '—'; };
  const advSelect = (id, val, attrs) => `<select class="f-input f-select" id="${id}" ${attrs || ''}><option value="">— Unassigned —</option>${W.advisors.map((p) => `<option value="${p.id}"${p.id === val ? ' selected' : ''}>${esc(p.full_name || p.email)}</option>`).join('')}</select>`;

  // ───────── workspaces ─────────
  async function loadWorkspaces() {
    const P = $('panel-os-workspaces'); if (!P) return;
    P.innerHTML = '<div style="padding:40px;color:var(--white-muted)">Loading workspaces…</div>';
    try {
      await advisors();
      W.list = await q(sb().from('workspaces').select('*, owner:users!workspaces_owner_id_fkey(full_name, email)').order('created_at', { ascending: false }));
      const subs = await q(sb().from('workspace_subscriptions').select('*'));
      W.subs = Object.fromEntries(subs.map((s) => [s.workspace_id, s]));
    } catch (e) { P.innerHTML = `<div class="card" style="padding:24px">Could not load workspaces: ${esc(e.message)}. Apply migration 36 first.</div>`; return; }
    renderWorkspaces();
  }
  function renderWorkspaces() {
    const P = $('panel-os-workspaces'); const f = W.f;
    const rows = W.list.filter((w) => (!f.q || (w.name + ' ' + ((w.owner && (w.owner.email + ' ' + w.owner.full_name)) || '')).toLowerCase().includes(f.q.toLowerCase()))
      && (!f.sub || w.subscription_status === f.sub) && (!f.status || w.status === f.status));
    const n = (s) => W.list.filter((w) => w.subscription_status === s).length;
    P.innerHTML = `<div class="page-header"><div><div class="page-title">Client Workspaces</div><div class="page-sub">One isolated workspace per mandate. Paid access is set by Stripe or a manual grant here — every change is audited.</div></div>
      <div style="display:flex;gap:8px">${ceo() ? '<button class="btn btn-primary" onclick="WSA.create()"><span class="material-symbols-outlined" style="font-size:15px">add</span>New workspace</button>' : ''}</div></div>
      <div class="stat-grid" style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:14px">${[['Workspaces', W.list.length], ['Paid (active / trial)', n('active') + n('trialing')], ['Payment due', n('past_due')], ['Free', n('free')]].map(([k, v]) => `<div class="stat-card"><div class="stat-label">${k}</div><div class="stat-num">${v}</div></div>`).join('')}</div>
      <div class="filter-bar" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px"><input class="f-input" placeholder="Search workspace or founder…" value="${esc(f.q)}" oninput="WSA.filter('q',this.value)" style="max-width:280px"/>
        <select class="f-input f-select" onchange="WSA.filter('sub',this.value)" style="max-width:200px"><option value="">All plans</option>${['free', 'trialing', 'active', 'past_due', 'cancelled'].map((s) => `<option${s === f.sub ? ' selected' : ''}>${s}</option>`).join('')}</select>
        <select class="f-input f-select" onchange="WSA.filter('status',this.value)" style="max-width:180px"><option value="">All statuses</option>${['draft', 'active', 'paused', 'closed'].map((s) => `<option${s === f.status ? ' selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="card" style="overflow-x:auto"><table class="data-table" style="width:100%"><thead><tr><th>Workspace</th><th>Founder</th><th>Status</th><th>Plan</th><th>Advisor</th><th>Mandate</th><th>Created</th><th></th></tr></thead><tbody>
      ${rows.map((w) => { const s = W.subs[w.id] || {}; return `<tr><td><b>${esc(w.name)}</b>${w.is_demo ? ' <span class="badge">demo</span>' : ''}</td><td>${esc((w.owner && (w.owner.full_name || w.owner.email)) || '—')}<div style="font-size:11.5px;color:var(--white-muted)">${esc((w.owner && w.owner.email) || '')}</div></td>
        <td>${esc(w.status)}</td><td><span class="${SUBC[w.subscription_status] || 'badge'}">${esc(w.subscription_status)}</span>${s.source === 'manual' && w.subscription_status !== 'free' ? '<div style="font-size:11px;color:var(--white-muted)">manual</div>' : ''}${w.custom_price_monthly || w.custom_price_annual ? '<div style="font-size:11px;color:var(--white-muted)">custom price</div>' : ''}</td>
        <td>${esc(advName(w.advisor_id))}</td><td style="font-size:12px">${esc(w.stage || '')} · ${money(w.raise_amount, w.currency)}<div style="color:var(--white-muted)">${esc((w.sectors || []).join(', '))}</div></td><td style="font-size:12px">${fmtD(w.created_at)}</td>
        <td style="white-space:nowrap"><button class="btn btn-ghost btn-sm" onclick="WSA.edit('${w.id}')">Manage</button> <a class="btn btn-ghost btn-sm" href="/workspace/${w.id}" target="_blank" rel="noopener">Open ↗</a></td></tr>`; }).join('') || '<tr><td colspan="8" style="padding:24px;color:var(--white-muted)">No workspaces yet. They are created automatically when a capital raise is accepted, or with “New workspace”.</td></tr>'}
      </tbody></table></div>`;
  }
  function modal(title, body, onSave, saveLabel) {
    let m = $('wsa-modal');
    if (!m) { document.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay" id="wsa-modal" style="display:none"><div class="modal" style="max-width:760px;width:100%"><div class="modal-header"><div class="modal-title" id="wsa-t"></div><button class="btn btn-ghost btn-sm" onclick="document.getElementById(\'wsa-modal\').style.display=\'none\'">✕</button></div><div class="modal-body" id="wsa-b" style="max-height:72vh;overflow:auto"></div><div class="modal-footer" id="wsa-f" style="display:flex;gap:8px;justify-content:flex-end;padding:14px 20px"></div></div></div>'); m = $('wsa-modal'); }
    $('wsa-t').textContent = title; $('wsa-b').innerHTML = body;
    $('wsa-f').innerHTML = `<button class="btn btn-ghost" onclick="document.getElementById('wsa-modal').style.display='none'">Close</button>${onSave ? `<button class="btn btn-primary" id="wsa-save">${saveLabel || 'Save'}</button>` : ''}`;
    if (onSave) $('wsa-save').onclick = async () => { $('wsa-save').disabled = true; try { await onSave(); m.style.display = 'none'; } catch (e) { notify(e.message, 'error'); } finally { const b = $('wsa-save'); if (b) b.disabled = false; } };
    m.style.display = 'flex';
  }
  const fld = (label, html) => `<label style="display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:700;color:var(--white-muted)">${label}${html}</label>`;
  const num = (id) => { const v = $(id).value; return v === '' ? null : Number(v); };

  function edit(id) {
    const w = W.list.find((x) => x.id === id), s = W.subs[id] || {}, e = w.engagement || {};
    const stripeLive = s.source === 'stripe' && s.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(s.status);
    modal(`Manage — ${w.name}`, `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        ${fld('Status', `<select class="f-input f-select" id="we-status">${['draft', 'active', 'paused', 'closed'].map((x) => `<option${x === w.status ? ' selected' : ''}>${x}</option>`).join('')}</select>`)}
        ${fld('Advisor', advSelect('we-adv', w.advisor_id))}
        ${fld('Custom monthly price (engagement)', `<input class="f-input" id="we-pm" type="number" min="0" value="${esc(w.custom_price_monthly ?? '')}" placeholder="plan price"/>`)}
        ${fld('Custom annual price', `<input class="f-input" id="we-pa" type="number" min="0" value="${esc(w.custom_price_annual ?? '')}" placeholder="plan price"/>`)}
        ${fld('Custom price currency', `<input class="f-input" id="we-pc" value="${esc(w.custom_currency || '')}" placeholder="SGD"/>`)}
        ${fld('Trial days (overrides plan)', `<input class="f-input" id="we-td" type="number" min="0" value="${esc(w.trial_days ?? '')}"/>`)}
        ${fld('Agent messages / month (override)', `<input class="f-input" id="we-cap" type="number" min="0" value="${esc(w.agent_msg_cap ?? '')}" placeholder="plan default"/>`)}
        ${fld('Minimum mandate fit (override)', `<input class="f-input" id="we-fit" type="number" min="0" max="100" value="${esc(w.min_fit ?? '')}" placeholder="settings default"/>`)}
      </div>
      <h4 style="margin:18px 0 6px">Engagement terms (manual, agreed in advance)</h4>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        ${fld('Retainer / scope fee', `<input class="f-input" id="we-ret" value="${esc(e.retainer ?? '')}" placeholder="e.g. SGD 6,000 one-off"/>`)}
        ${fld('Success fee % (manual field only)', `<input class="f-input" id="we-sf" type="number" min="0" max="20" step="0.1" value="${esc(e.success_fee_pct ?? '')}"/>`)}
        <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" id="we-legal"${e.legal_reviewed ? ' checked' : ''}/> Legal review of success-fee terms completed</label>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" id="we-sfon"${e.success_fee_enabled ? ' checked' : ''}/> Success fee applies to this engagement</label>
      </div>
      <div style="font-size:12px;color:var(--white-muted);margin-top:6px">BANAHUB is not licensed by MAS. A fee tied to a completed raise can only be switched on after legal review — the database refuses otherwise. Nothing is calculated or charged automatically.</div>
      ${fld('Notes', `<textarea class="f-input" id="we-notes" rows="2">${esc(e.notes || '')}</textarea>`)}
      <h4 style="margin:18px 0 6px">Paid access</h4>
      <div style="font-size:13px">Current: <span class="${SUBC[w.subscription_status]}">${esc(w.subscription_status)}</span> · ${esc(s.source || '')}${s.access_until ? ' · until ' + fmtD(s.access_until) : ''}${s.trial_ends_at ? ' · trial ends ' + fmtD(s.trial_ends_at) : ''}${s.notes ? ' · ' + esc(s.notes) : ''}</div>
      ${stripeLive ? '<div style="font-size:12px;color:var(--white-muted);margin-top:6px">This workspace pays through Stripe. Change or cancel the subscription in Stripe (or the founder’s billing portal); the webhook updates access.</div>' : ceo() ? `
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-top:8px">
        ${fld('Grant paid access until (blank = open-ended)', '<input class="f-input" id="we-until" type="date"/>')}
        <button class="btn btn-approve btn-sm" onclick="WSA.grant('${id}','active')">Grant paid access</button>
        ${fld('Trial days', '<input class="f-input" id="we-trial" type="number" min="1" value="14" style="width:90px"/>')}
        <button class="btn btn-ghost btn-sm" onclick="WSA.grant('${id}','trialing')">Start trial</button>
        <button class="btn btn-danger btn-sm" onclick="WSA.grant('${id}','cancelled')">Revoke</button>
        <button class="btn btn-ghost btn-sm" onclick="WSA.grant('${id}','free')">Set to free</button>
      </div>${fld('Reason (audited)', '<input class="f-input" id="we-why" placeholder="e.g. Pilot client — engagement letter 2026-12"/>')}` : ''}
      <h4 style="margin:18px 0 6px">Audit (billing)</h4><div id="we-audit" style="font-size:12px;color:var(--white-muted)">Loading…</div>`,
    async () => {
      const patch = { status: $('we-status').value, advisor_id: $('we-adv').value || null, custom_price_monthly: num('we-pm'), custom_price_annual: num('we-pa'),
        custom_currency: $('we-pc').value.trim().toUpperCase() || null, trial_days: num('we-td'), agent_msg_cap: num('we-cap'), min_fit: num('we-fit'),
        engagement: { retainer: $('we-ret').value.trim() || null, success_fee_pct: num('we-sf'), legal_reviewed: $('we-legal').checked, success_fee_enabled: $('we-sfon').checked, notes: $('we-notes').value.trim() } };
      await q(sb().from('workspaces').update(patch).eq('id', id));
      notify('Workspace saved'); loadWorkspaces();
    });
    q(sb().from('workspace_activity').select('action, detail, created_at, users:actor_id(full_name, email)').eq('workspace_id', id).like('action', 'billing.%').order('created_at', { ascending: false }).limit(20))
      .then((a) => { const el = $('we-audit'); if (el) el.innerHTML = a.length ? a.map((x) => `${fmtD(x.created_at)} · ${esc(x.action)} · ${esc((x.detail && x.detail.source) || '')} · ${esc((x.users && (x.users.full_name || x.users.email)) || 'Stripe')}${x.detail && x.detail.notes ? ' · ' + esc(x.detail.notes) : ''}`).join('<br>') : 'No billing changes yet.'; }).catch(() => { });
  }
  async function grant(id, status) {
    const why = ($('we-why') && $('we-why').value.trim()) || '';
    if (!why) return notify('Record the reason first (it is audited)', 'error');
    if (status === 'cancelled' && !confirm('Revoke paid access now? Campaigns and the agent lock immediately; data is kept.')) return;
    const patch = { status, source: 'manual', notes: why, granted_by: OS().uid, updated_at: new Date().toISOString(),
      access_until: status === 'active' && $('we-until').value ? new Date($('we-until').value + 'T23:59:59+08:00').toISOString() : null,
      trial_ends_at: status === 'trialing' ? new Date(Date.now() + (Number($('we-trial').value) || 14) * 864e5).toISOString() : null };
    try { await q(sb().from('workspace_subscriptions').update(patch).eq('workspace_id', id)); notify('Access updated'); $('wsa-modal').style.display = 'none'; loadWorkspaces(); }
    catch (e) { notify(e.message, 'error'); }
  }
  function create() {
    modal('New workspace', `<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      ${fld('Founder email (existing member)', '<input class="f-input" id="wn-email" type="email"/>')}
      ${fld('Company / workspace name', '<input class="f-input" id="wn-name"/>')}
      ${fld('Sectors (comma-separated)', '<input class="f-input" id="wn-sec"/>')}
      ${fld('Stage', '<input class="f-input" id="wn-stage" placeholder="Seed, Series A…"/>')}
      ${fld('Geography', '<input class="f-input" id="wn-geo" placeholder="Singapore, Indonesia"/>')}
      ${fld('Raise amount', '<input class="f-input" id="wn-raise" type="number" min="0"/>')}
      ${fld('Currency', '<input class="f-input" id="wn-cur" value="SGD"/>')}
      ${fld('Advisor', advSelect('wn-adv', OS().role === 'advisor' ? OS().uid : ''))}</div>
      <div style="font-size:12px;color:var(--white-muted);margin-top:8px">A linked deal room (mandate) is created automatically and appears in the Deal Pipeline. The founder becomes Founder-Admin. The workspace starts on the free tier.</div>`,
    async () => {
      const email = $('wn-email').value.trim().toLowerCase();
      const u = (await q(sb().from('users').select('id').ilike('email', email).limit(1)))[0];
      if (!u) throw new Error('No member with that email — ask them to register first');
      const L = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
      const name = $('wn-name').value.trim(); if (!name) throw new Error('Enter a name');
      await q(sb().from('workspaces').insert({ name, owner_id: u.id, status: 'active', sectors: L($('wn-sec').value), stage: $('wn-stage').value.trim() || null, geography: L($('wn-geo').value),
        raise_amount: num('wn-raise'), currency: $('wn-cur').value.trim().toUpperCase() || 'SGD', advisor_id: $('wn-adv').value || null, created_by: OS().uid }));
      notify('Workspace created'); loadWorkspaces();
    }, 'Create');
  }

  // ───────── campaigns ─────────
  async function loadCampaigns() {
    const P = $('panel-os-ws-campaigns'); if (!P) return;
    P.innerHTML = '<div style="padding:40px;color:var(--white-muted)">Loading campaigns…</div>';
    let camps, cis, appr, msgs;
    try {
      await advisors();
      [camps, cis, msgs] = await Promise.all([q(sb().from('campaigns').select('*, workspaces(name, advisor_id)').order('updated_at', { ascending: false })),
        q(sb().from('campaign_investors').select('campaign_id, stage, contacted_at, replied_at, meeting_at, reply_pending_confirm')),
        q(sb().from('outreach_messages').select('campaign_id, status'))]);
      appr = camps.length ? await q(sb().from('approvals').select('target_id, target_version, side, decision').eq('target_type', 'investor_list').in('target_id', camps.map((c) => c.id))) : [];
    } catch (e) { P.innerHTML = `<div class="card" style="padding:24px">Could not load campaigns: ${esc(e.message)}</div>`; return; }
    const by = (id) => cis.filter((x) => x.campaign_id === id && x.stage !== 'Removed');
    const listState = (c) => { const a = appr.filter((x) => x.target_id === c.id && x.target_version === c.list_version && x.decision === 'approved'); return a.length === 2 ? '<span class="badge badge-green">approved</span>' : `<span class="badge">${a.map((x) => x.side).join(' + ') || 'awaiting'}</span>`; };
    P.innerHTML = `<div class="page-header"><div><div class="page-title">Managed Campaigns</div><div class="page-sub">Nothing is sent without company + advisor approval of the list and each message version. Outreach is logged after an advisor sends it personally.</div></div></div>
      <div class="card" style="overflow-x:auto"><table class="data-table" style="width:100%"><thead><tr><th>Campaign</th><th>Workspace</th><th>Status</th><th>Advisor</th><th>List</th><th>Drafts pending</th><th>Funnel</th><th>Company confirmed</th><th></th></tr></thead><tbody>
      ${camps.map((c) => { const xs = by(c.id), pend = msgs.filter((m) => m.campaign_id === c.id && ['draft', 'pending_approval'].includes(m.status)).length, rc = xs.filter((x) => x.reply_pending_confirm).length;
        return `<tr><td><b>${esc(c.name)}</b>${c.archived ? ' <span class="badge">archived</span>' : ''}<div style="font-size:11.5px;color:var(--white-muted)">${money(c.raise_amount, c.currency)} · ${esc(c.stage || '')}</div></td><td>${esc(c.workspaces ? c.workspaces.name : '')}</td><td>${esc(c.status)}</td>
          <td>${ceo() ? advSelect('ca-' + c.id, c.advisor_id, `onchange="WSA.assign('${c.id}',this.value)" style="min-width:160px"`) : esc(advName(c.advisor_id))}</td>
          <td>v${c.list_version} ${listState(c)}<div style="font-size:11.5px;color:var(--white-muted)">${xs.length} investors</div></td><td>${pend}</td>
          <td style="font-size:12px">${xs.filter((x) => x.contacted_at).length} contacted · ${xs.filter((x) => x.replied_at).length} replied · ${xs.filter((x) => x.meeting_at).length} meetings${rc ? `<div style="color:var(--gold)">${rc} reply to confirm</div>` : ''}</td>
          <td>${c.company_confirmed_at ? fmtD(c.company_confirmed_at) : '<span class="badge badge-red">no</span>'}</td>
          <td><a class="btn btn-ghost btn-sm" href="/workspace/${c.workspace_id}/campaign/${c.id}" target="_blank" rel="noopener">Open ↗</a></td></tr>`; }).join('') || '<tr><td colspan="9" style="padding:24px;color:var(--white-muted)">No campaigns yet. Advisors create them inside a Paid Workspace.</td></tr>'}
      </tbody></table></div>`;
  }
  async function assign(cid, uid) { try { await q(sb().from('campaigns').update({ advisor_id: uid || null }).eq('id', cid)); notify('Advisor assigned'); } catch (e) { notify(e.message, 'error'); loadCampaigns(); } }

  // ───────── plans & settings ─────────
  async function loadPlans() {
    const P = $('panel-os-ws-plans'); if (!P) return;
    let plans, set, grants = [];
    try { plans = await q(sb().from('workspace_plans').select('*').order('code')); set = ((await q(sb().from('site_settings').select('value').eq('key', 'workspaces').maybeSingle())) || {}).value || {};
      grants = await q(sb().from('workspace_user_grants').select('user_id, access_until, note, created_at, users:user_id(full_name, email)').order('created_at', { ascending: false })).catch(() => []); }
    catch (e) { P.innerHTML = `<div class="card" style="padding:24px">${esc(e.message)}</div>`; return; }
    P.innerHTML = `<div class="page-header"><div><div class="page-title">Workspace Plans</div><div class="page-sub">Paid Workspace pricing and limits. Stripe prices are created on the next checkout at the new amount. The $8 / $88 membership is managed in Pricing and is not affected.</div></div></div>
      ${plans.map((p) => `<div class="card" style="padding:18px;margin-bottom:14px"><div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px">
        ${fld('Name', `<input class="f-input" data-p="${p.id}" data-k="name" value="${esc(p.name)}"/>`)}${fld('Monthly price', `<input class="f-input" data-p="${p.id}" data-k="monthly_price" type="number" min="0" value="${esc(p.monthly_price ?? '')}"/>`)}
        ${fld('Annual price', `<input class="f-input" data-p="${p.id}" data-k="annual_price" type="number" min="0" value="${esc(p.annual_price ?? '')}"/>`)}${fld('Currency', `<input class="f-input" data-p="${p.id}" data-k="currency" value="${esc(p.currency)}"/>`)}
        ${fld('Seat limit', `<input class="f-input" data-p="${p.id}" data-k="seat_limit" type="number" min="1" value="${p.seat_limit}"/>`)}${fld('Storage (MB)', `<input class="f-input" data-p="${p.id}" data-k="storage_mb" type="number" min="0" value="${p.storage_mb}"/>`)}
        ${fld('Agent messages / month', `<input class="f-input" data-p="${p.id}" data-k="agent_msg_cap" type="number" min="0" value="${p.agent_msg_cap}"/>`)}${fld('Trial days', `<input class="f-input" data-p="${p.id}" data-k="trial_days" type="number" min="0" value="${p.trial_days}"/>`)}</div>
        ${fld('Description', `<textarea class="f-input" data-p="${p.id}" data-k="description" rows="2">${esc(p.description || '')}</textarea>`)}
        <label style="display:flex;gap:8px;align-items:center;margin-top:8px;font-size:13px"><input type="checkbox" data-p="${p.id}" data-k="active"${p.active ? ' checked' : ''}/> Available for checkout</label>
        ${ceo() ? `<button class="btn btn-primary btn-sm" style="margin-top:10px" onclick="WSA.savePlan('${p.id}')">Save plan</button>` : ''}</div>`).join('')}
      <div class="card" style="padding:18px"><div class="card-title" style="margin-bottom:10px">Workspace defaults</div><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px">
        ${fld('Minimum mandate fit (0–100)', `<input class="f-input" id="wd-fit" type="number" min="0" max="100" value="${esc(set.min_fit ?? 60)}"/>`)}
        ${fld('Default agent messages / month', `<input class="f-input" id="wd-cap" type="number" min="0" value="${esc(set.agent_msg_cap ?? 100)}"/>`)}
        ${fld('Free workspace seat limit', `<input class="f-input" id="wd-seat" type="number" min="1" value="${esc(set.free_seat_limit ?? 1)}"/>`)}
        ${fld('Free trial for new users (days, 0 = off)', `<input class="f-input" id="wd-trial" type="number" min="0" max="60" value="${esc(set.new_user_trial_days ?? 7)}"/>`)}</div>
        <div style="font-size:12px;color:var(--white-muted);margin-top:6px">New users get one automatic trial on their first workspace (no card needed). After it ends the workspace locks until they upgrade.</div>
        <div style="font-size:12px;color:var(--white-muted);margin-top:6px">Only investors at or above the minimum fit, with a sector match and no exclusion, can be added to a campaign (enforced by the database). The Readiness Agent switch is in Agent Control.</div>
        ${ceo() ? '<button class="btn btn-primary btn-sm" style="margin-top:10px" onclick="WSA.saveDefaults()">Save defaults</button>' : ''}</div>
      <div class="card" style="padding:18px;margin-top:14px"><div class="card-title" style="margin-bottom:6px">Complimentary access</div>
        <div style="font-size:12.5px;color:var(--white-muted);margin-bottom:10px">Give a person (for example your own personal account) full Paid Workspace access on every workspace where they are founder-admin — no Stripe, no trial limit. Audited in each workspace’s log. To see the free and paid versions yourself, open any workspace as admin and use “View as”.</div>
        ${ceo() ? `<div style="display:grid;grid-template-columns:2fr 1fr 2fr auto;gap:10px;align-items:end">
          ${fld('User email or user ID', '<input class="f-input" id="cg-who" placeholder="name@example.com or uuid"/>')}
          ${fld('Until (blank = no end)', '<input class="f-input" id="cg-until" type="date"/>')}
          ${fld('Reason (audited)', '<input class="f-input" id="cg-note" placeholder="Founder personal account / partner pilot"/>')}
          <button class="btn btn-primary btn-sm" onclick="WSA.grantUser()">Grant access</button></div>` : ''}
        <table class="data-table" style="width:100%;margin-top:12px"><thead><tr><th>User</th><th>Until</th><th>Reason</th><th>Granted</th><th></th></tr></thead><tbody>
        ${grants.map((g) => `<tr><td>${esc((g.users && (g.users.full_name || g.users.email)) || g.user_id)}<div style="font-size:11.5px;color:var(--white-muted)">${esc((g.users && g.users.email) || '')} · ${esc(g.user_id)}</div></td>
          <td>${g.access_until ? fmtD(g.access_until) + (new Date(g.access_until) < new Date() ? ' <span class="badge badge-red">expired</span>' : '') : 'No end date'}</td><td style="font-size:12px">${esc(g.note || '')}</td><td style="font-size:12px">${fmtD(g.created_at)}</td>
          <td>${ceo() ? `<button class="btn btn-danger btn-sm" onclick="WSA.revokeUser('${g.user_id}')">Revoke</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" style="color:var(--white-muted)">No complimentary access yet.</td></tr>'}</tbody></table></div>`;
  }
  async function savePlan(id) {
    const patch = { updated_at: new Date().toISOString() };
    document.querySelectorAll(`[data-p="${id}"]`).forEach((el) => { const k = el.dataset.k; patch[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value.trim(); });
    if (patch.currency) patch.currency = patch.currency.toUpperCase();
    try { await q(sb().from('workspace_plans').update(patch).eq('id', id)); notify('Plan saved'); } catch (e) { notify(e.message, 'error'); }
  }
  async function saveDefaults() {
    const tv = Number($('wd-trial').value);
    const value = { min_fit: Number($('wd-fit').value) || 60, agent_msg_cap: Number($('wd-cap').value) || 100, free_seat_limit: Number($('wd-seat').value) || 1, new_user_trial_days: Number.isFinite(tv) && tv >= 0 ? Math.min(60, Math.round(tv)) : 7 };
    try { await q(sb().from('site_settings').upsert({ key: 'workspaces', value, updated_at: new Date().toISOString(), updated_by: OS().uid })); notify('Defaults saved'); } catch (e) { notify(e.message, 'error'); }
  }

  async function grantUser() {
    const who = $('cg-who').value.trim(), note = $('cg-note').value.trim();
    if (!who) return notify('Enter an email or user ID', 'error'); if (!note) return notify('Record the reason (audited)', 'error');
    try {
      let uid = /^[0-9a-f-]{36}$/i.test(who) ? who : null;
      if (!uid) { const u = (await q(sb().from('users').select('id').ilike('email', who).limit(1)))[0]; if (!u) throw new Error('No user with that email — they need to register first'); uid = u.id; }
      const until = $('cg-until').value ? new Date($('cg-until').value + 'T23:59:59+08:00').toISOString() : null;
      await q(sb().from('workspace_user_grants').upsert({ user_id: uid, access_until: until, note, granted_by: OS().uid, created_at: new Date().toISOString() }));
      notify('Complimentary access granted'); loadPlans();
    } catch (e) { notify(e.message, 'error'); }
  }
  async function revokeUser(uid) {
    if (!confirm('Revoke complimentary access for this user? Their workspaces return to their own plan or free.')) return;
    try { await q(sb().from('workspace_user_grants').delete().eq('user_id', uid)); notify('Access revoked'); loadPlans(); } catch (e) { notify(e.message, 'error'); }
  }

  // ───────── wiring ─────────
  function inject() {
    if ($('os-ws-nav-group')) return true;
    const after = $('os-cap-nav-group') || $('os-nav-group'); if (!after) return false;
    const g = document.createElement('div'); g.className = 'nav-group'; g.id = 'os-ws-nav-group';
    g.innerHTML = '<div class="nav-label">Client Workspaces</div>' + SCREENS.map(([id, ic, label]) => `<button class="nav-item" onclick="nav('${id}')" data-os-nav="${id}"><span class="nav-icon material-symbols-outlined">${ic}</span>${label}</button>`).join('');
    after.parentNode.insertBefore(g, after.nextSibling);
    g.style.display = staffOk() ? '' : 'none';
    $('panel-dashboard').parentNode.insertAdjacentHTML('beforeend', SCREENS.map(([id]) => `<div id="panel-${id}" class="panel"></div>`).join(''));
    if (typeof panelMeta !== 'undefined') SCREENS.forEach(([id, , t, s]) => { panelMeta[id] = [t, s]; });
    const prev = window.loadPanel;
    window.loadPanel = function (p) { if (p === 'os-workspaces') return loadWorkspaces(); if (p === 'os-ws-campaigns') return loadCampaigns(); if (p === 'os-ws-plans') return loadPlans(); return prev && prev(p); };
    // deep links: /admin/workspaces and /admin/campaigns redirect to /admin?panel=…
    const want = new URLSearchParams(location.search).get('panel');
    const deep = ['os-workspaces', 'os-ws-campaigns', 'os-ws-plans'].includes(want) ? want : null;
    if (deep) { const t = setInterval(() => { if (getComputedStyle($('os-shell') || document.body).display !== 'none' && window.nav) { clearInterval(t); window.nav(deep); } }, 300); setTimeout(() => clearInterval(t), 20000); }
    return true;
  }
  window.WSA = { grantUser, revokeUser, filter: (k, v) => { W.f[k] = v; renderWorkspaces(); }, edit, grant, create, assign, savePlan, saveDefaults, load: loadWorkspaces };
  const tryInject = () => { if (($('os-cap-nav-group') || $('os-nav-group')) && window.__OS && window.__OS.sb && window.__OS.role !== undefined) return inject(); return false; };
  if (!tryInject()) { const t = setInterval(() => { if (tryInject()) clearInterval(t); }, 300); setTimeout(() => clearInterval(t), 30000); }
})();
