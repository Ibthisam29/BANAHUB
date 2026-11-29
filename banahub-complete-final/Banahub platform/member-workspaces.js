/* Member portal: "My Workspaces" — workspace switcher card on the dashboard + sidebar link. Accepts pending invitations on load.
 * Shows nothing when the member has no workspace (workspaces are created by BANAHUB on approval). */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SUB = { free: ['Free', '#5c635f', '#eef0ee'], trialing: ['Paid · trial', '#1d4e89', '#e8f0fb'], active: ['Paid Workspace', '#003527', 'rgba(0,53,39,.08)'], past_due: ['Payment due', '#9a6700', '#fff4d6'], cancelled: ['Cancelled', '#b42318', '#fdecea'] };
  async function init() {
    const sb = window.getBanaSupabaseClient && await window.getBanaSupabaseClient(); if (!sb) return;
    const { data: { user } } = await sb.auth.getUser(); if (!user) return;
    try { await sb.rpc('ws_accept_invites'); } catch (e) { }
    const { data: list, error } = await sb.from('workspaces').select('id, name, status, subscription_status, stage, raise_amount, currency').order('created_at', { ascending: false });
    if (error || !list || !list.length) return;
    const nav = document.querySelector('#sidebar nav');
    if (nav && !document.getElementById('nav-workspaces')) {
      const a = document.createElement('a'); a.id = 'nav-workspaces'; a.className = 'nav-item'; a.style.textDecoration = 'none';
      a.href = list.length === 1 ? '/workspace/' + list[0].id : '#my-workspaces';
      a.innerHTML = '<span class="mat-ic material-symbols-outlined">rocket_launch</span>My Workspace' + (list.length > 1 ? 's' : '');
      const first = nav.querySelector('.nav-item'); if (first) first.after(a); else nav.prepend(a);
    }
    const pane = document.getElementById('panel-overview');
    if (pane && !document.getElementById('my-workspaces')) {
      const box = document.createElement('section'); box.id = 'my-workspaces'; box.className = 'glass-card'; box.style.cssText = 'padding:20px;margin-bottom:22px';
      box.innerHTML = `<div style="display:flex;align-items:center;gap:10px;margin-bottom:12px"><span class="material-symbols-outlined" style="color:#003527">rocket_launch</span><h2 style="font-family:Newsreader,Georgia,serif;font-size:21px;font-weight:600;margin:0">Your capital workspace${list.length > 1 ? 's' : ''}</h2></div>
        <div style="display:grid;gap:10px;grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">${list.map((w) => { const s = SUB[w.subscription_status] || SUB.free;
          return `<a href="/workspace/${w.id}" style="display:block;text-decoration:none;color:#1b1c1a;border:1px solid rgba(0,53,39,.12);border-radius:12px;padding:14px;background:#fff">
            <div style="font-weight:800">${esc(w.name)}</div><div style="font-size:12.5px;color:#5c635f;margin:2px 0 8px">${esc(w.stage || '')}${w.raise_amount ? ' · ' + esc(w.currency) + ' ' + Number(w.raise_amount).toLocaleString('en-SG') : ''}</div>
            <span style="font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px;color:${s[1]};background:${s[2]}">${s[0]}</span> <span style="font-size:12px;color:#5c635f;text-transform:capitalize">${esc(w.status)}</span></a>`; }).join('')}</div>
        <p style="font-size:11.5px;color:#5c635f;margin-top:10px">Advisory only — BANAHUB is not licensed by MAS and does not guarantee investor meetings or funding.</p>`;
      const intro = pane.firstElementChild; if (intro) intro.after(box); else pane.prepend(box);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 300)); else setTimeout(init, 300);
})();
