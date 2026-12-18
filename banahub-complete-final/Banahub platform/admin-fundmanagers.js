/* BANAHUB Admin OS — Fund Managers (Companies group, after Fundraising).
 * Lists fund-manager profiles (investors.category = VC, PE & Growth, Hedge Fund, Fund of Funds, Asset & Wealth Manager)
 * and lets BD add a fund manager and the companies it is partnering with (stored in investors.portfolio_companies).
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const notify = (m, t) => (window.toast ? window.toast(m, t || 'success') : alert(m));
  const OS = () => window.__OS || { perms: new Set() };
  const can = p => OS().perms.has('*') || OS().perms.has(p);
  const sb = () => OS().sb;
  const CATS = { 'Venture Capital': 'VC', 'Private Equity & Growth': 'Private Equity', 'Hedge Fund': 'Hedge Fund', 'Fund of Funds': 'Fund of Funds', 'Asset & Wealth Manager': 'Other' };
  const S = { rows: [], q: '', cat: '' };

  function inject() {
    if ($('panel-os-fund-managers')) return true;
    const g = $('os-cap-nav-group') || document.querySelector('#sidebar .nav-group'); if (!g) return false;
    const after = g.querySelector('[data-os-nav="os-fundraisers"]') || g.querySelector('.nav-item');
    after.insertAdjacentHTML('afterend', '<button class="nav-item" onclick="nav(\'os-fund-managers\')" data-os-nav="os-fund-managers"><span class="nav-icon material-symbols-outlined">account_balance</span>Fund Managers</button>');
    $('panel-dashboard').parentNode.insertAdjacentHTML('beforeend', '<div id="panel-os-fund-managers" class="panel"></div>');
    document.body.insertAdjacentHTML('beforeend', MODAL);
    if (typeof panelMeta !== 'undefined') panelMeta['os-fund-managers'] = ['Fund Managers', 'Fund manager profiles and the companies they are partnering with'];
    return true;
  }

  async function load() {
    const P = $('panel-os-fund-managers');
    P.innerHTML = '<div style="padding:40px;text-align:center;color:var(--white-muted)">Loading…</div>';
    const r = await sb().from('investors').select('id,full_name,organization,email,website,linkedin_url,category,investor_type,geography,hq_country,portfolio_companies,notes')
      .in('category', Object.keys(CATS)).order('organization', { ascending: true, nullsFirst: false }).limit(2000);
    if (r.error) { P.innerHTML = '<div style="padding:40px;text-align:center;color:#b3261e">Could not load fund managers: ' + esc(r.error.message) + '</div>'; return; }
    S.rows = r.data || [];
    draw();
  }

  function filtered() {
    const q = S.q.trim().toLowerCase();
    return S.rows.filter(r => (!S.cat || r.category === S.cat) &&
      (!q || [r.organization, r.full_name, r.email, r.geography, r.hq_country, (r.portfolio_companies || []).map(c => c.name).join(' ')].join(' ').toLowerCase().includes(q)));
  }

  function draw() {
    const P = $('panel-os-fund-managers'), rows = filtered(), partners = S.rows.reduce((n, r) => n + (r.portfolio_companies || []).length, 0);
    const chips = ['', ...Object.keys(CATS)].map(c => `<button class="s-tab${S.cat === c ? ' active' : ''}" type="button" onclick="fmCat('${esc(c)}')">${c || 'All'} (${c ? S.rows.filter(r => r.category === c).length : S.rows.length})</button>`).join('');
    P.innerHTML = `<div class="page-header"><div><div class="page-title">Fund Managers</div><div class="page-sub">${S.rows.length} fund manager profiles · ${partners} partner companies</div></div>
      ${can('investors.write') ? '<button class="btn btn-primary" type="button" onclick="fmEdit()"><span class="material-symbols-outlined" style="font-size:15px">add</span>Add fund manager</button>' : ''}</div>
      <div class="settings-tabs" style="margin-bottom:12px;flex-wrap:wrap">${chips}</div>
      <div class="filter-bar"><input class="f-input" id="fm-q" placeholder="Search firm, contact, partner company…" style="max-width:320px" value="${esc(S.q)}" oninput="fmSearch(this.value)"/><span style="font-size:12px;color:var(--white-muted);margin-left:auto">${rows.length} shown</span></div>
      <div class="card" style="overflow:auto">${rows.length ? `<table class="data-table"><thead><tr><th>Fund manager</th><th>Category</th><th>Partner companies</th><th></th></tr></thead><tbody>${rows.slice(0, 300).map(row).join('')}</tbody></table>${rows.length > 300 ? '<div style="padding:12px;font-size:12px;color:var(--white-muted)">Showing first 300 — refine the search to see more.</div>' : ''}` : '<div style="padding:40px;text-align:center;color:var(--white-muted)">No fund managers match.</div>'}</div>`;
    const inp = $('fm-q'); if (inp && document.activeElement !== inp && S.q) { /* keep typing focus handled in fmSearch */ }
  }

  function row(r) {
    const pc = r.portfolio_companies || [];
    return `<tr>
      <td><div style="color:var(--ink);font-weight:600">${esc(r.organization || r.full_name || '—')}</div>${r.organization && r.full_name ? `<div style="font-size:11px;color:var(--white-dim)">${esc(r.full_name)}</div>` : ''}<div style="font-size:11px;font-family:var(--font-mono);color:var(--white-muted)">${esc(r.email || '')}</div></td>
      <td style="font-size:12px">${esc(r.category || '')}<div style="font-size:11px;color:var(--white-muted)">${esc(r.hq_country || r.geography || '')}</div></td>
      <td style="max-width:360px">${pc.length ? pc.slice(0, 6).map(c => `<span class="pill pill-live" style="margin:0 4px 4px 0">${esc(c.name)}</span>`).join('') + (pc.length > 6 ? `<span style="font-size:11px;color:var(--white-muted)">+${pc.length - 6} more</span>` : '') : '<span style="font-size:12px;color:var(--white-muted)">None yet</span>'}</td>
      <td style="white-space:nowrap"><button class="btn btn-ghost btn-sm" type="button" onclick="fmEdit('${esc(r.id)}')">${can('investors.write') ? 'Edit / add partners' : 'View'}</button></td></tr>`;
  }

  function partnerRow(c) {
    c = c || {};
    return `<div class="fm-partner" style="display:grid;grid-template-columns:2fr 2fr 1fr auto;gap:8px;align-items:center"><input class="f-input" data-k="name" placeholder="Company name" value="${esc(c.name || '')}"/><input class="f-input" data-k="website" placeholder="Website" value="${esc(c.website || '')}"/><input class="f-input" data-k="stage" placeholder="Stage" value="${esc(c.stage || '')}"/><button type="button" class="btn btn-ghost btn-sm" aria-label="Remove company" onclick="this.parentNode.remove()">✕</button></div>`;
  }

  function edit(id) {
    const r = id ? S.rows.find(x => x.id === id) : null;
    $('fm-h').textContent = r ? 'Edit fund manager' : 'Add fund manager';
    $('fm-id').value = r ? r.id : '';
    $('fm-org').value = r ? (r.organization || '') : ''; $('fm-name').value = r ? (r.full_name || '') : '';
    $('fm-email').value = r ? (r.email || '') : ''; $('fm-web').value = r ? (r.website || '') : '';
    $('fm-li').value = r ? (r.linkedin_url || '') : '';
    $('fm-cat').innerHTML = Object.keys(CATS).map(c => `<option${r && r.category === c ? ' selected' : ''}>${esc(c)}</option>`).join('');
    $('fm-partners').innerHTML = ((r && r.portfolio_companies) || []).map(partnerRow).join('') || partnerRow();
    $('modal-fm').style.display = 'flex';
  }

  async function save() {
    const id = $('fm-id').value, btn = $('fm-save');
    const partners = [...document.querySelectorAll('#fm-partners .fm-partner')].map(d => { const o = {}; d.querySelectorAll('input[data-k]').forEach(i => { const v = i.value.trim(); if (v) o[i.dataset.k] = v.slice(0, 200); }); return o; }).filter(o => o.name);
    const cat = $('fm-cat').value;
    const p = { organization: $('fm-org').value.trim() || null, full_name: $('fm-name').value.trim() || null, email: $('fm-email').value.trim() || null, website: $('fm-web').value.trim() || null,
      linkedin_url: $('fm-li').value.trim() || null, category: cat, category_locked: true, portfolio_companies: partners };
    if (!p.organization && !p.full_name) { notify('Enter the firm or contact name', 'warn'); return; }
    btn.disabled = true;
    try {
      let r;
      if (id) r = await sb().from('investors').update(p).eq('id', id);
      else r = await sb().from('investors').insert({ ...p, investor_type: CATS[cat], status: 'directory', source: 'admin', added_via: 'admin_fund_managers' });
      if (r.error) throw new Error(r.error.message);
      notify(id ? 'Fund manager saved' : 'Fund manager added'); window.closeModal('modal-fm'); load();
    } catch (e) { notify('Save failed: ' + e.message, 'warn'); } finally { btn.disabled = false; }
  }

  let t = null;
  const prev = window.loadPanel;
  window.loadPanel = function (p) { if (p === 'os-fund-managers') { inject(); return load(); } return prev && prev(p); };
  Object.assign(window, {
    fmCat: c => { S.cat = c; draw(); },
    fmSearch: v => { S.q = v; clearTimeout(t); t = setTimeout(() => { draw(); const i = $('fm-q'); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }, 200); },
    fmEdit: edit, fmSave: save, fmAddPartner: () => $('fm-partners').insertAdjacentHTML('beforeend', partnerRow()),
  });

  const MODAL = `<div id="modal-fm" class="modal-overlay" style="display:none;z-index:1050" onclick="if(event.target===this)closeModal('modal-fm')"><div class="modal modal-lg" style="max-width:760px">
    <div class="modal-header"><div><div class="modal-title" id="fm-h">Fund manager</div><div class="modal-sub">Profile and the companies this fund manager is partnering with</div></div><button class="modal-close" onclick="closeModal('modal-fm')">✕</button></div>
    <div class="modal-body" style="display:flex;flex-direction:column;gap:14px"><input type="hidden" id="fm-id"/>
      <div class="f-grid"><div class="f-group"><label class="f-label" for="fm-org">Firm</label><input id="fm-org" class="f-input"/></div>
        <div class="f-group"><label class="f-label" for="fm-name">Contact name</label><input id="fm-name" class="f-input"/></div>
        <div class="f-group"><label class="f-label" for="fm-email">Email</label><input id="fm-email" class="f-input" type="email"/></div>
        <div class="f-group"><label class="f-label" for="fm-cat">Category</label><select id="fm-cat" class="f-input f-select"></select></div>
        <div class="f-group"><label class="f-label" for="fm-web">Website</label><input id="fm-web" class="f-input"/></div>
        <div class="f-group"><label class="f-label" for="fm-li">LinkedIn</label><input id="fm-li" class="f-input"/></div></div>
      <div class="f-group"><label class="f-label">Partner companies</label><div id="fm-partners" style="display:flex;flex-direction:column;gap:8px"></div>
        <button type="button" class="btn btn-ghost btn-sm" style="margin-top:8px;align-self:flex-start" onclick="fmAddPartner()"><span class="material-symbols-outlined" style="font-size:14px">add</span>Add company</button></div>
    </div>
    <div class="modal-footer"><button class="btn btn-ghost" onclick="closeModal('modal-fm')">Cancel</button><button class="btn btn-primary" id="fm-save" onclick="fmSave()">Save</button></div>
  </div></div>`;
  (function wait(n) { if (!inject() && n < 60) setTimeout(() => wait(n + 1), 300); })(0);
})();
