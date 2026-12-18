/* BANAHUB Admin OS — Partners (fees). Companies group, after Fund Managers.
 * Per partner/deal: referral, retainer and success fee entered as % of the deal value; $ amounts calculated.
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const notify = (m, t) => (window.toast ? window.toast(m, t || 'success') : alert(m));
  const OS = () => window.__OS || { perms: new Set() };
  const can = p => OS().perms.has('*') || OS().perms.has(p) || OS().perms.has(p.split('.')[0] + '.*');
  const sb = () => OS().sb;
  const S = { rows: [], partners: [], q: '' };
  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  const calc = (base, pct) => Math.round(base * pct) / 100;
  const money = (n, c) => (c || 'USD') + ' ' + (n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function inject() {
    if ($('panel-os-partner-fees')) return true;
    const g = $('os-cap-nav-group') || document.querySelector('#sidebar .nav-group'); if (!g) return false;
    const after = g.querySelector('[data-os-nav="os-fund-managers"]'); if (!after) return false;
    after.insertAdjacentHTML('afterend', '<button class="nav-item" onclick="nav(\'os-partner-fees\')" data-os-nav="os-partner-fees"><span class="nav-icon material-symbols-outlined">payments</span>Partner Fees</button>');
    $('panel-dashboard').parentNode.insertAdjacentHTML('beforeend', '<div id="panel-os-partner-fees" class="panel"></div>');
    document.body.insertAdjacentHTML('beforeend', MODAL);
    if (typeof panelMeta !== 'undefined') panelMeta['os-partner-fees'] = ['Partners', 'Partners with referral, retainer and success fees (% → $)'];
    return true;
  }

  async function load() {
    const P = $('panel-os-partner-fees');
    P.innerHTML = '<div style="padding:40px;text-align:center;color:var(--white-muted)">Loading…</div>';
    const [a, b] = await Promise.all([
      sb().from('partner_fee_agreements').select('*').order('created_at', { ascending: false }),
      sb().from('partners').select('id,name').order('name')]);
    if (a.error) { P.innerHTML = '<div style="padding:40px;text-align:center;color:#b3261e">Could not load: ' + esc(a.error.message) + '</div>'; return; }
    S.rows = a.data || []; S.partners = b.data || []; draw();
  }

  function draw() {
    const P = $('panel-os-partner-fees'), q = S.q.trim().toLowerCase();
    const rows = S.rows.filter(r => !q || (r.partner_name + ' ' + (r.deal_name || '')).toLowerCase().includes(q));
    const tot = rows.reduce((t, r) => (t.ref += +r.referral_amt, t.ret += +r.retainer_amt, t.suc += +r.success_amt, t.val += +r.deal_value, t), { ref: 0, ret: 0, suc: 0, val: 0 });
    const cur = rows[0] ? rows[0].currency : 'USD', mixed = new Set(rows.map(r => r.currency)).size > 1;
    P.innerHTML = `<div class="page-header"><div><div class="page-title">Partners</div><div class="page-sub">${rows.length} agreements · fees entered as % of deal value, $ calculated</div></div>
      ${can('companies.write') ? '<button class="btn btn-primary" type="button" onclick="pfEdit()"><span class="material-symbols-outlined" style="font-size:15px">add</span>Add partner fee</button>' : ''}</div>
      <div class="filter-bar"><input class="f-input" placeholder="Search partner or deal…" style="max-width:300px" value="${esc(S.q)}" oninput="pfSearch(this.value)" id="pf-q"/></div>
      ${mixed ? '<div style="font-size:12px;color:var(--white-muted);margin-bottom:8px">Mixed currencies — totals not shown.</div>' : `<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px">${[['Deal value', tot.val], ['Referral fees', tot.ref], ['Retainer fees', tot.ret], ['Success fees', tot.suc], ['Total fees', tot.ref + tot.ret + tot.suc]].map(([l, v]) => `<div class="card" style="padding:12px 16px;min-width:150px"><div style="font-size:11px;color:var(--white-muted)">${l}</div><div style="font-weight:700;color:var(--ink)">${money(v, cur)}</div></div>`).join('')}</div>`}
      <div class="card" style="overflow:auto">${rows.length ? `<table class="data-table"><thead><tr><th>Partner / deal</th><th>Deal value</th><th>Referral</th><th>Retainer</th><th>Success</th><th>Total</th><th></th></tr></thead><tbody>${rows.map(r => `<tr>
        <td><div style="color:var(--ink);font-weight:600">${esc(r.partner_name)}</div><div style="font-size:11px;color:var(--white-muted)">${esc(r.deal_name || '')}</div></td>
        <td>${money(+r.deal_value, r.currency)}</td>
        ${[['referral_pct', 'referral_amt'], ['retainer_pct', 'retainer_amt'], ['success_pct', 'success_amt']].map(([p, m]) => `<td>${+r[p]}%<div style="font-size:11px;color:var(--white-muted)">${money(+r[m], r.currency)}</div></td>`).join('')}
        <td style="font-weight:600">${money(+r.referral_amt + +r.retainer_amt + +r.success_amt, r.currency)}</td>
        <td style="white-space:nowrap"><button class="btn btn-ghost btn-sm" type="button" onclick="pfEdit('${esc(r.id)}')">${can('companies.write') ? 'Edit' : 'View'}</button></td></tr>`).join('')}</tbody></table>` : '<div style="padding:40px;text-align:center;color:var(--white-muted)">No partner fees yet.</div>'}</div>`;
  }

  function live() {
    const base = num($('pf-val').value), c = $('pf-cur').value || 'USD';
    let t = 0;
    ['ref', 'ret', 'suc'].forEach(k => { const a = calc(base, num($('pf-' + k).value)); t += a; $('pf-' + k + '-amt').textContent = money(a, c); });
    $('pf-total').textContent = money(t, c);
  }

  function edit(id) {
    const r = id ? S.rows.find(x => x.id === id) : null;
    $('pf-h').textContent = r ? 'Edit partner fee' : 'Add partner fee';
    $('pf-id').value = r ? r.id : '';
    $('pf-pl').innerHTML = S.partners.map(p => `<option value="${esc(p.name)}"></option>`).join('');
    $('pf-name').value = r ? r.partner_name : ''; $('pf-deal').value = r ? (r.deal_name || '') : '';
    $('pf-cur').value = r ? r.currency : 'USD'; $('pf-val').value = r ? r.deal_value : '';
    $('pf-ref').value = r ? r.referral_pct : ''; $('pf-ret').value = r ? r.retainer_pct : ''; $('pf-suc').value = r ? r.success_pct : '';
    $('pf-status').value = r ? r.status : 'active'; $('pf-notes').value = r ? (r.notes || '') : '';
    live(); $('modal-pf').style.display = 'flex';
  }

  async function save() {
    const id = $('pf-id').value, name = $('pf-name').value.trim();
    if (!name) return notify('Enter the partner name', 'warn');
    const pcts = ['ref', 'ret', 'suc'].map(k => num($('pf-' + k).value));
    if (pcts.some(v => v < 0 || v > 100)) return notify('Percentages must be 0–100', 'warn');
    if (num($('pf-val').value) < 0) return notify('Deal value cannot be negative', 'warn');
    const match = S.partners.find(p => p.name.toLowerCase() === name.toLowerCase());
    const p = { partner_name: name, partner_id: match ? match.id : null, deal_name: $('pf-deal').value.trim() || null, currency: $('pf-cur').value || 'USD',
      deal_value: num($('pf-val').value), referral_pct: pcts[0], retainer_pct: pcts[1], success_pct: pcts[2], status: $('pf-status').value, notes: $('pf-notes').value.trim() || null, updated_at: new Date().toISOString() };
    const btn = $('pf-save'); btn.disabled = true;
    try {
      const r = id ? await sb().from('partner_fee_agreements').update(p).eq('id', id) : await sb().from('partner_fee_agreements').insert(p);
      if (r.error) throw new Error(r.error.message);
      notify('Saved'); window.closeModal('modal-pf'); load();
    } catch (e) { notify('Save failed: ' + e.message, 'warn'); } finally { btn.disabled = false; }
  }

  async function del() {
    const id = $('pf-id').value; if (!id || !confirm('Delete this partner fee?')) return;
    const r = await sb().from('partner_fee_agreements').delete().eq('id', id);
    if (r.error) return notify(r.error.message, 'warn');
    notify('Deleted', 'warn'); window.closeModal('modal-pf'); load();
  }

  let t = null;
  const prev = window.loadPanel;
  window.loadPanel = function (p) { if (p === 'os-partner-fees') { inject(); return load(); } return prev && prev(p); };
  Object.assign(window, { pfEdit: edit, pfSave: save, pfDel: del, pfLive: live,
    pfSearch: v => { S.q = v; clearTimeout(t); t = setTimeout(() => { draw(); const i = $('pf-q'); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }, 200); } });
  (function wait(n) { if (!inject() && n < 60) setTimeout(() => wait(n + 1), 300); })(0);

  const pctIn = (k, l) => `<div class="f-group"><label class="f-label" for="pf-${k}">${l} %</label><input id="pf-${k}" class="f-input" type="number" min="0" max="100" step="0.01" oninput="pfLive()"/><div id="pf-${k}-amt" style="font-size:12px;color:var(--white-muted);margin-top:4px">0.00</div></div>`;
  const MODAL = `<div id="modal-pf" class="modal-overlay" style="display:none;z-index:1050" onclick="if(event.target===this)closeModal('modal-pf')"><div class="modal modal-lg" style="max-width:680px">
    <div class="modal-header"><div><div class="modal-title" id="pf-h">Partner fee</div><div class="modal-sub">Enter % — dollar amounts are calculated from the deal value</div></div><button class="modal-close" onclick="closeModal('modal-pf')">✕</button></div>
    <div class="modal-body" style="display:flex;flex-direction:column;gap:14px"><input type="hidden" id="pf-id"/>
      <div class="f-grid"><div class="f-group"><label class="f-label" for="pf-name">Partner</label><input id="pf-name" class="f-input" list="pf-pl"/><datalist id="pf-pl"></datalist></div>
        <div class="f-group"><label class="f-label" for="pf-deal">Deal / project</label><input id="pf-deal" class="f-input"/></div>
        <div class="f-group"><label class="f-label" for="pf-val">Deal value (base)</label><input id="pf-val" class="f-input" type="number" min="0" step="0.01" oninput="pfLive()"/></div>
        <div class="f-group"><label class="f-label" for="pf-cur">Currency</label><select id="pf-cur" class="f-input f-select" onchange="pfLive()"><option>USD</option><option>SGD</option><option>AED</option><option>EUR</option><option>GBP</option><option>MYR</option><option>IDR</option></select></div></div>
      <div class="f-grid">${pctIn('ref', 'Referral fee')}${pctIn('ret', 'Retainer fee')}${pctIn('suc', 'Success fee')}</div>
      <div style="font-weight:700;color:var(--ink)">Total fees: <span id="pf-total">0.00</span></div>
      <div class="f-grid"><div class="f-group"><label class="f-label" for="pf-status">Status</label><select id="pf-status" class="f-input f-select"><option value="active">Active</option><option value="pending">Pending</option><option value="paid">Paid</option><option value="closed">Closed</option></select></div>
        <div class="f-group"><label class="f-label" for="pf-notes">Notes</label><input id="pf-notes" class="f-input"/></div></div>
    </div>
    <div class="modal-footer"><button class="btn btn-ghost" style="margin-right:auto;color:#b3261e" onclick="pfDel()">Delete</button><button class="btn btn-ghost" onclick="closeModal('modal-pf')">Cancel</button><button class="btn btn-primary" id="pf-save" onclick="pfSave()">Save</button></div>
  </div></div>`;
})();
