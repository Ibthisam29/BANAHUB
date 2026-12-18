/* BANAHUB Admin OS — Partners (Companies group, beside Fund Managers).
 * Partner fee agreements: referral, retainer and success fees entered as % of the deal value; the $ amounts are
 * calculated live here and stored by the database (generated columns in public.partner_fee_agreements, 43_partner_fees.sql).
 * Fees must be agreed in advance in a scoped engagement. Success fees tied to a completed raise need legal review before use.
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const notify = (m, t) => (window.toast ? window.toast(m, t || 'success') : alert(m));
  const OS = () => window.__OS || { perms: new Set() };
  const can = p => OS().perms.has('*') || OS().perms.has(p);
  const sb = () => OS().sb;
  const CUR = ['SGD', 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'QAR', 'HKD', 'JPY', 'KRW', 'CNY', 'AUD', 'MYR', 'IDR', 'THB', 'VND', 'PHP', 'INR'];
  const STATUS = [['draft', 'Draft'], ['active', 'Agreed'], ['invoiced', 'Invoiced'], ['paid', 'Paid'], ['closed', 'Closed']];
  const SL = Object.fromEntries(STATUS);
  const FEES = [['referral', 'Referral fee'], ['retainer', 'Retainer fee'], ['success', 'Success fee']];
  const S = { rows: [], partners: [], q: '', st: '' };
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
  const r2 = n => Math.round(n * 100) / 100;
  const money = (n, c) => { try { return new Intl.NumberFormat('en-SG', { style: 'currency', currency: c || 'SGD', currencyDisplay: 'code', maximumFractionDigits: 2 }).format(n || 0); } catch (e) { return (c || '') + ' ' + (n || 0).toFixed(2); } };
  const pct = n => (+n || 0).toLocaleString('en-SG', { maximumFractionDigits: 3 }) + '%';
  const amt = (r, k) => r[k + '_amt'] != null ? +r[k + '_amt'] : r2(num(r.deal_value) * num(r[k + '_pct']) / 100);
  const total = r => FEES.reduce((n, [k]) => n + amt(r, k), 0);

  function inject() {
    if ($('panel-os-partner-fees')) return true;
    const after = document.querySelector('[data-os-nav="os-fund-managers"]') || document.querySelector('[data-os-nav="os-fundraisers"]'); if (!after || !$('panel-dashboard')) return false;
    after.insertAdjacentHTML('afterend', '<button class="nav-item" onclick="nav(\'os-partner-fees\')" data-os-nav="os-partner-fees"><span class="nav-icon material-symbols-outlined">percent</span>Partners</button>');
    if (!can('companies.read') && !can('companies.write')) document.querySelector('[data-os-nav="os-partner-fees"]').style.display = 'none';
    $('panel-dashboard').parentNode.insertAdjacentHTML('beforeend', '<div id="panel-os-partner-fees" class="panel"></div>');
    document.body.insertAdjacentHTML('beforeend', MODAL);
    if (typeof panelMeta !== 'undefined') panelMeta['os-partner-fees'] = ['Partners', 'Partner referral, retainer and success fees'];
    return true;
  }

  async function load() {
    const P = $('panel-os-partner-fees');
    P.innerHTML = '<div style="padding:40px;text-align:center;color:var(--white-muted)">Loading…</div>';
    const [a, p] = await Promise.all([
      sb().from('partner_fee_agreements').select('*').order('created_at', { ascending: false }).limit(2000),
      sb().from('partners').select('id,name,type').order('name').limit(2000),
    ]);
    if (a.error) { P.innerHTML = '<div style="padding:40px;text-align:center;color:#b3261e">Could not load partners: ' + esc(a.error.message) + '</div>'; return; }
    S.rows = a.data || []; S.partners = p.data || [];
    draw();
  }

  function filtered() {
    const q = S.q.trim().toLowerCase();
    return S.rows.filter(r => (!S.st || r.status === S.st) && (!q || [r.partner_name, r.deal_name, r.notes, r.currency].join(' ').toLowerCase().includes(q)));
  }

  function draw() {
    const P = $('panel-os-partner-fees'), rows = filtered(), w = can('companies.write');
    // totals per currency (amounts are never summed across currencies)
    const byCur = {};
    rows.filter(r => r.status !== 'closed').forEach(r => { const t = byCur[r.currency] || (byCur[r.currency] = { referral: 0, retainer: 0, success: 0, deal: 0 }); FEES.forEach(([k]) => { t[k] += amt(r, k); }); t.deal += num(r.deal_value); });
    const curs = Object.keys(byCur).sort();
    const tiles = curs.length ? curs.map(c => { const t = byCur[c]; return `<div class="card" style="padding:14px 16px;min-width:220px;flex:1">
        <div style="font-size:11px;font-weight:700;letter-spacing:.06em;color:var(--white-muted)">${esc(c)} · DEAL VALUE ${esc(money(t.deal, c))}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:8px">${FEES.map(([k, l]) => `<div><div style="font-size:11px;color:var(--white-muted)">${l.replace(' fee', '')}</div><div style="font-weight:700;color:var(--ink)">${esc(money(t[k], c))}</div></div>`).join('')}</div>
        <div style="margin-top:8px;font-size:12px;color:var(--white-dim)">Total fees <b style="color:var(--ink)">${esc(money(t.referral + t.retainer + t.success, c))}</b></div></div>`; }).join('') : '';
    const chips = [['', 'All'], ...STATUS].map(([k, l]) => `<button class="s-tab${S.st === k ? ' active' : ''}" type="button" onclick="pfSt('${k}')">${l} (${k ? S.rows.filter(r => r.status === k).length : S.rows.length})</button>`).join('');
    P.innerHTML = `<div class="page-header"><div><div class="page-title">Partners</div><div class="page-sub">${S.rows.length} fee agreements · enter fees as % of the deal value, amounts are calculated</div></div>
      ${w ? '<button class="btn btn-primary" type="button" onclick="pfEdit()"><span class="material-symbols-outlined" style="font-size:15px">add</span>Add partner fee</button>' : ''}</div>
      ${tiles ? `<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px">${tiles}</div>` : ''}
      <div class="settings-tabs" style="margin-bottom:12px;flex-wrap:wrap">${chips}</div>
      <div class="filter-bar"><input class="f-input" id="pf-q" placeholder="Search partner, deal, notes…" style="max-width:320px" value="${esc(S.q)}" oninput="pfSearch(this.value)"/><span style="font-size:12px;color:var(--white-muted);margin-left:auto">${rows.length} shown</span></div>
      <div class="card" style="overflow:auto">${rows.length ? `<table class="data-table"><thead><tr><th>Partner</th><th>Deal</th><th style="text-align:right">Deal value</th>${FEES.map(([, l]) => `<th style="text-align:right">${l}</th>`).join('')}<th style="text-align:right">Total fees</th><th>Status</th><th></th></tr></thead>
        <tbody>${rows.map(row).join('')}</tbody></table>` : `<div style="padding:40px;text-align:center;color:var(--white-muted)">${S.rows.length ? 'No agreements match.' : 'No partner fees yet. Add a partner and enter the referral, retainer and success fee %.'}</div>`}</div>
      <p style="font-size:11.5px;color:var(--white-muted);margin-top:10px">Fees must be agreed in advance in a scoped engagement. Get legal review before using a success fee tied to a completed raise. BANAHUB is not licensed by MAS.</p>`;
  }

  function row(r) {
    const c = r.currency;
    const cell = k => `<td style="text-align:right;white-space:nowrap">${num(r[k + '_pct']) ? `<div style="font-weight:600;color:var(--ink)">${esc(money(amt(r, k), c))}</div><div style="font-size:11px;color:var(--white-muted)">${pct(r[k + '_pct'])}</div>` : '<span style="color:var(--white-muted)">—</span>'}</td>`;
    const pill = { draft: 'pill-draft', active: 'pill-live', invoiced: 'pill-warn', paid: 'pill-live', closed: 'pill-draft' }[r.status] || 'pill-draft';
    return `<tr><td><div style="color:var(--ink);font-weight:600">${esc(r.partner_name)}</div>${r.partner_id ? '<div style="font-size:11px;color:var(--white-muted)">Industry partner</div>' : ''}</td>
      <td style="font-size:12.5px">${esc(r.deal_name || '—')}</td>
      <td style="text-align:right;white-space:nowrap">${esc(money(num(r.deal_value), c))}</td>
      ${FEES.map(([k]) => cell(k)).join('')}
      <td style="text-align:right;white-space:nowrap;font-weight:700;color:var(--ink)">${esc(money(total(r), c))}</td>
      <td><span class="pill ${pill}">${esc(SL[r.status] || r.status)}</span></td>
      <td style="white-space:nowrap"><button class="btn btn-ghost btn-sm" type="button" onclick="pfEdit('${esc(r.id)}')">${can('companies.write') ? 'Edit' : 'View'}</button></td></tr>`;
  }

  function calc() {
    const v = num($('pf-val').value), c = $('pf-cur').value; let t = 0;
    FEES.forEach(([k]) => { const p = Math.min(100, Math.max(0, num($('pf-' + k).value))); const a = r2(v * p / 100); t += a; $('pf-' + k + '-amt').textContent = money(a, c); });
    $('pf-total').textContent = money(r2(t), c);
    $('pf-succ-note').style.display = num($('pf-success').value) > 0 ? '' : 'none';
  }

  function edit(id) {
    const r = id ? S.rows.find(x => x.id === id) : null, w = can('companies.write');
    $('pf-h').textContent = r ? (w ? 'Edit partner fee' : 'Partner fee') : 'Add partner fee';
    $('pf-id').value = r ? r.id : '';
    $('pf-partner').value = r ? r.partner_name : '';
    $('pf-plist').innerHTML = S.partners.map(p => `<option value="${esc(p.name)}">`).join('');
    $('pf-deal').value = r ? (r.deal_name || '') : '';
    $('pf-cur').innerHTML = CUR.map(c => `<option${(r ? r.currency : 'SGD') === c ? ' selected' : ''}>${c}</option>`).join('');
    $('pf-val').value = r ? num(r.deal_value) : '';
    FEES.forEach(([k]) => { $('pf-' + k).value = r && num(r[k + '_pct']) ? num(r[k + '_pct']) : ''; });
    $('pf-status').innerHTML = STATUS.map(([k, l]) => `<option value="${k}"${(r ? r.status : 'draft') === k ? ' selected' : ''}>${l}</option>`).join('');
    $('pf-notes').value = r ? (r.notes || '') : '';
    $('pf-del').style.display = r && OS().perms.has('*') ? '' : 'none';
    $('pf-save').style.display = w ? '' : 'none';
    $('modal-pf').querySelectorAll('input,select,textarea').forEach(el => { if (el.id !== 'pf-id') el.disabled = !w; });
    calc();
    $('modal-pf').style.display = 'flex';
    if (w) setTimeout(() => $('pf-partner').focus(), 50);
  }

  async function save() {
    const id = $('pf-id').value, btn = $('pf-save');
    const name = $('pf-partner').value.trim();
    if (!name) { notify('Enter the partner name', 'warn'); $('pf-partner').focus(); return; }
    const val = num($('pf-val').value);
    if (val < 0) { notify('Deal value cannot be negative', 'warn'); return; }
    const pcts = {}; for (const [k, l] of FEES) { const p = num($('pf-' + k).value); if (p < 0 || p > 100) { notify(l + ' must be between 0 and 100%', 'warn'); $('pf-' + k).focus(); return; } pcts[k + '_pct'] = p; }
    const match = S.partners.find(p => p.name.toLowerCase() === name.toLowerCase());
    const row = { partner_name: name.slice(0, 200), partner_id: match ? match.id : null, deal_name: $('pf-deal').value.trim().slice(0, 200) || null, currency: $('pf-cur').value,
      deal_value: val, ...pcts, status: $('pf-status').value, notes: $('pf-notes').value.trim().slice(0, 4000) || null };
    btn.disabled = true;
    try {
      const r = id ? await sb().from('partner_fee_agreements').update(row).eq('id', id) : await sb().from('partner_fee_agreements').insert(row);
      if (r.error) throw new Error(r.error.message);
      notify(id ? 'Partner fee saved' : 'Partner fee added'); window.closeModal('modal-pf'); load();
    } catch (e) { notify('Save failed: ' + e.message, 'warn'); } finally { btn.disabled = false; }
  }

  async function del() {
    const id = $('pf-id').value; if (!id || !confirm('Delete this partner fee agreement?')) return;
    const r = await sb().from('partner_fee_agreements').delete().eq('id', id);
    if (r.error) { notify('Delete failed: ' + r.error.message, 'warn'); return; }
    notify('Deleted', 'warn'); window.closeModal('modal-pf'); load();
  }

  let t = null;
  const prev = window.loadPanel;
  window.loadPanel = function (p) { if (p === 'os-partner-fees') { if (!inject()) return; return load(); } return prev && prev(p); };
  Object.assign(window, {
    pfSt: s => { S.st = s; draw(); },
    pfSearch: v => { S.q = v; clearTimeout(t); t = setTimeout(() => { draw(); const i = $('pf-q'); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }, 200); },
    pfEdit: edit, pfSave: save, pfDel: del, pfCalc: calc,
  });

  const feeRow = (k, l) => `<div class="f-group"><label class="f-label" for="pf-${k}">${l} (%)</label>
      <div style="display:flex;align-items:center;gap:10px"><input id="pf-${k}" class="f-input" type="number" inputmode="decimal" min="0" max="100" step="0.01" placeholder="0" oninput="pfCalc()" style="max-width:120px"/>
      <span style="font-size:12px;color:var(--white-muted)">=</span><b id="pf-${k}-amt" style="color:var(--ink);font-size:15px" aria-live="polite">—</b></div></div>`;
  const MODAL = `<div id="modal-pf" class="modal-overlay" style="display:none;z-index:1050" onclick="if(event.target===this)closeModal('modal-pf')"><div class="modal modal-lg" style="max-width:720px">
    <div class="modal-header"><div><div class="modal-title" id="pf-h">Partner fee</div><div class="modal-sub">Enter each fee as a % of the deal value — the amount is calculated</div></div><button class="modal-close" onclick="closeModal('modal-pf')">✕</button></div>
    <div class="modal-body" style="display:flex;flex-direction:column;gap:14px"><input type="hidden" id="pf-id"/>
      <div class="f-grid"><div class="f-group"><label class="f-label" for="pf-partner">Partner</label><input id="pf-partner" class="f-input" list="pf-plist" maxlength="200" placeholder="Partner name"/><datalist id="pf-plist"></datalist></div>
        <div class="f-group"><label class="f-label" for="pf-deal">Deal / engagement</label><input id="pf-deal" class="f-input" maxlength="200" placeholder="e.g. Series A — Company X"/></div>
        <div class="f-group"><label class="f-label" for="pf-cur">Currency</label><select id="pf-cur" class="f-input f-select" onchange="pfCalc()"></select></div>
        <div class="f-group"><label class="f-label" for="pf-val">Deal value</label><input id="pf-val" class="f-input" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0" oninput="pfCalc()"/></div></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;padding:14px;border:1px solid var(--border,#e4e7e4);border-radius:12px">
        ${FEES.map(([k, l]) => feeRow(k, l)).join('')}
        <div class="f-group"><label class="f-label">Total fees</label><b id="pf-total" style="font-size:18px;color:var(--ink)">—</b></div></div>
      <div id="pf-succ-note" style="display:none;font-size:12px;color:#8a5a00;background:#fff7e6;border:1px solid #f3dfb2;border-radius:10px;padding:8px 12px">Success fee: agree it in advance in a scoped engagement, and get legal review before using a fee tied to a completed raise.</div>
      <div class="f-grid"><div class="f-group"><label class="f-label" for="pf-status">Status</label><select id="pf-status" class="f-input f-select"></select></div></div>
      <div class="f-group"><label class="f-label" for="pf-notes">Notes</label><textarea id="pf-notes" class="f-input" rows="3" maxlength="4000" placeholder="Agreement reference, payment terms…"></textarea></div>
    </div>
    <div class="modal-footer"><button class="btn btn-danger" id="pf-del" onclick="pfDel()">Delete</button><span style="flex:1"></span><button class="btn btn-ghost" onclick="closeModal('modal-pf')">Cancel</button><button class="btn btn-primary" id="pf-save" onclick="pfSave()">Save</button></div>
  </div></div>`;
  (function wait(n) { if (!inject() && n < 60) setTimeout(() => wait(n + 1), 300); })(0);
})();
