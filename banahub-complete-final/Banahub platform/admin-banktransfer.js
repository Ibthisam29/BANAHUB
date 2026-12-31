/* BANAHUB Admin OS — Bank transfer & PayNow (v1.0.0). Lives on Payments & Invoices.
 * 1. Your bank / PayNow details (admin-only table payment_settings; shown to a buyer only after they reserve).
 * 2. Ticket reservations paid by bank transfer: match the reference, then Mark paid (counts as sold) or Release.
 */
(function () {
  'use strict';
  if (window.__bankT) return; window.__bankT = true;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const note = (m, t) => (window.toast ? window.toast(m, t || 'success') : alert(m));
  const sb = () => window.getBanaSupabaseClient();
  const money = (n, c) => (c || 'SGD') + ' ' + Number(n || 0).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt = (d) => d ? new Date(d).toLocaleString('en-SG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  const F = ['account_name', 'bank_name', 'account_number', 'swift_code', 'paynow_uen', 'paynow_qr_url', 'instructions', 'hold_days'];
  let S = null, R = [], filt = 'reserved';
  const COLS = 'id, reference, buyer_name, email, description, quantity, amount, currency, status, hold_until, created_at, paid_at, item_id, registration';

  async function load() {
    const c = await sb();
    const [{ data: s, error: e1 }, { data: r, error: e2 }] = await Promise.all([
      c.from('payment_settings').select('*').eq('id', 1).maybeSingle(),
      c.from('transactions').select(COLS + ', confirmation_sent_at, confirmation_error').eq('payment_method', 'bank_transfer').order('created_at', { ascending: false }).limit(300),
    ]);
    if (e1) throw e1;
    if (e2) { // email columns not migrated yet: still show reservations
      const { data: r2, error: e3 } = await c.from('transactions').select(COLS).eq('payment_method', 'bank_transfer').order('created_at', { ascending: false }).limit(300);
      if (e3) throw e3; S = s || { id: 1, bank_transfer_enabled: false, hold_days: 3 }; R = r2 || []; return;
    }
    S = s || { id: 1, bank_transfer_enabled: false, hold_days: 3 }; R = r || [];
  }
  const live = () => !!(S && S.bank_transfer_enabled && (S.account_number || S.paynow_uen));
  function stateOf(r) { return r.status === 'reserved' && r.hold_until && new Date(r.hold_until) < new Date() ? 'expired' : r.status; }
  function mailState(r) {
    if (r.confirmation_sent_at) return `<div style="color:var(--emerald)">✓ Confirmation emailed ${fmt(r.confirmation_sent_at)}</div>`;
    if (r.confirmation_error) return `<div style="color:#c0392b" title="${esc(r.confirmation_error)}">Email not sent: ${esc(r.confirmation_error.slice(0, 70))}</div>`;
    return '<div style="color:var(--white-muted)">Confirmation email sending…</div>';
  }
  async function sendMail(id) {
    const r = R.find((x) => x.id === id); if (!r) return;
    try {
      const c = await sb();
      const { data, error } = await c.functions.invoke('ticket-email', { body: { tx_id: id, resend: !!r.confirmation_sent_at } });
      let d = data; if (error) { try { d = await error.context.json(); } catch (x) { d = { reason: error.message }; } }
      if (d && d.sent) note(`Confirmation emailed to ${r.email}`); else note('Not sent: ' + ((d && (d.reason || d.error)) || 'unknown error'), 'warn');
      await load(); view();
    } catch (e) { note('Could not send: ' + (e.message || e), 'warn'); }
  }
  function view() {
    const box = $('bt-box'); if (!box) return;
    const counts = { reserved: 0, completed: 0, expired: 0, cancelled: 0 }; R.forEach((r) => { counts[stateOf(r)] = (counts[stateOf(r)] || 0) + 1; });
    const rows = R.filter((r) => filt === 'all' || stateOf(r) === filt);
    box.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
        <span class="material-symbols-outlined" style="color:var(--emerald)">account_balance</span><b style="font-size:15px">Bank transfer &amp; PayNow</b>
        <span class="pill" style="${live() ? 'background:rgba(10,92,64,.14);color:var(--emerald)' : 'background:rgba(197,160,40,.18);color:var(--gold)'}">${live() ? 'Live — offered when card payment is unavailable' : S.bank_transfer_enabled ? 'Add an account number or PayNow UEN' : 'Off'}</span>
        <span style="flex:1"></span><button class="btn btn-ghost btn-sm" id="bt-edit">${S.account_number || S.paynow_uen ? 'Edit details' : 'Add bank details'}</button></div>
      <div id="bt-form" style="display:none;border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:14px">
        <div class="f-grid">
          <div class="f-group"><label class="f-label">Account name</label><input class="f-input" id="bt-account_name" maxlength="120" placeholder="BANA PRIVATE LIMITED"/></div>
          <div class="f-group"><label class="f-label">Bank</label><input class="f-input" id="bt-bank_name" maxlength="80" placeholder="e.g. DBS Bank"/></div>
          <div class="f-group"><label class="f-label">Account number</label><input class="f-input" id="bt-account_number" maxlength="40"/></div>
          <div class="f-group"><label class="f-label">SWIFT / BIC (overseas payers)</label><input class="f-input" id="bt-swift_code" maxlength="20"/></div>
          <div class="f-group"><label class="f-label">PayNow UEN</label><input class="f-input" id="bt-paynow_uen" maxlength="20" placeholder="201933473Z"/></div>
          <div class="f-group"><label class="f-label">PayNow QR image URL (optional)</label><input class="f-input" id="bt-paynow_qr_url" type="url" placeholder="https://…"/></div>
          <div class="f-group"><label class="f-label">Hold reservation for (days)</label><input class="f-input" id="bt-hold_days" type="number" min="1" max="30"/></div>
        </div>
        <div class="f-group"><label class="f-label">Note shown to the payer (optional)</label><textarea class="f-input" id="bt-instructions" rows="2" maxlength="500" placeholder="e.g. Transfers usually clear within 1 business day."></textarea></div>
        <div style="display:flex;align-items:center;gap:10px;margin-top:8px">
          <label class="toggle"><input type="checkbox" id="bt-on"/><span class="toggle-slider"></span></label><span style="font-size:13px">Offer bank transfer / PayNow on event tickets</span>
          <span style="flex:1"></span><button class="btn btn-ghost btn-sm" id="bt-cancel">Cancel</button><button class="btn btn-primary btn-sm" id="bt-save">Save</button></div>
        <div style="font-size:11px;color:var(--white-muted);margin-top:8px">Stored privately (admins only). Buyers see these details only after they reserve, together with a unique reference.</div>
      </div>
      <div class="s-tabs" style="margin-bottom:8px">${[['reserved', 'Awaiting payment'], ['completed', 'Paid'], ['expired', 'Expired'], ['cancelled', 'Released'], ['all', 'All']].map(([k, l]) => `<button class="s-tab${filt === k ? ' active' : ''}" data-bf="${k}">${l}${k !== 'all' ? ` (${counts[k] || 0})` : ''}</button>`).join('')}</div>
      ${rows.length ? `<div style="overflow-x:auto"><table class="data-table"><thead><tr><th>Reference</th><th>Buyer</th><th>Tickets</th><th style="text-align:right">Amount</th><th>Status</th><th></th></tr></thead><tbody>${rows.map((r) => {
        const st = stateOf(r);
        return `<tr><td><code style="font-weight:700">${esc(r.reference)}</code><div style="font-size:11px;color:var(--white-muted)">${fmt(r.created_at)}</div></td>
          <td>${esc(r.buyer_name || '')}<div style="font-size:11px;color:var(--white-muted)">${esc(r.email || '')}${r.registration ? esc([r.registration.company, r.registration.job_title, r.registration.phone].filter(Boolean).map(x => ' · ' + x).join('')) : ''}</div>${r.registration && r.registration.attendees ? `<div style="font-size:11px;color:var(--white-muted);white-space:pre-line">+ ${esc(r.registration.attendees)}</div>` : ''}</td>
          <td style="font-size:12px;max-width:280px">${esc(r.description || '')}</td>
          <td style="text-align:right;white-space:nowrap">${money(r.amount, r.currency)}</td>
          <td style="font-size:12px">${st === 'reserved' ? `Held until ${fmt(r.hold_until)}` : st === 'completed' ? `<span style="color:var(--emerald);font-weight:700">Paid</span> ${fmt(r.paid_at)}${mailState(r)}` : st === 'expired' ? '<span style="color:var(--gold)">Hold expired</span>' : 'Released'}</td>
          <td style="white-space:nowrap">${st === 'reserved' || st === 'expired' ? `<button class="btn btn-primary btn-sm" data-bp="${r.id}">Mark paid</button> <button class="btn btn-ghost btn-sm" data-bx="${r.id}">Release</button>` : st === 'cancelled' ? `<button class="btn btn-ghost btn-sm" data-br="${r.id}">Re-hold</button>` : st === 'completed' ? `<button class="btn btn-ghost btn-sm" data-bm="${r.id}">${r.confirmation_sent_at ? 'Resend email' : 'Send confirmation'}</button>` : ''}</td></tr>`;
      }).join('')}</tbody></table></div>` : `<div style="font-size:13px;color:var(--white-muted);padding:10px 2px">${filt === 'reserved' ? 'No reservations waiting for payment.' : 'Nothing here.'}</div>`}`;
    $('bt-edit').onclick = () => { const f = $('bt-form'); f.style.display = f.style.display === 'none' ? '' : 'none'; F.forEach((k) => { $('bt-' + k).value = S[k] == null ? '' : S[k]; }); $('bt-on').checked = !!S.bank_transfer_enabled; };
    $('bt-cancel').onclick = () => { $('bt-form').style.display = 'none'; };
    $('bt-save').onclick = save;
    box.querySelectorAll('[data-bf]').forEach((b) => b.onclick = () => { filt = b.dataset.bf; view(); });
    box.querySelectorAll('[data-bp]').forEach((b) => b.onclick = () => setStatus(b.dataset.bp, 'completed'));
    box.querySelectorAll('[data-bx]').forEach((b) => b.onclick = () => setStatus(b.dataset.bx, 'cancelled'));
    box.querySelectorAll('[data-br]').forEach((b) => b.onclick = () => setStatus(b.dataset.br, 'reserved'));
    box.querySelectorAll('[data-bm]').forEach((b) => b.onclick = () => sendMail(b.dataset.bm));
  }
  async function save() {
    const v = {}; F.forEach((k) => { const x = $('bt-' + k).value.trim(); v[k] = x || null; });
    v.hold_days = Math.max(1, Math.min(30, parseInt(v.hold_days, 10) || 3));
    v.bank_transfer_enabled = $('bt-on').checked;
    if (v.paynow_qr_url && !/^https:\/\//.test(v.paynow_qr_url)) { note('PayNow QR URL must start with https://', 'warn'); return; }
    if (v.bank_transfer_enabled && !v.account_number && !v.paynow_uen) { note('Add an account number or a PayNow UEN before turning this on', 'warn'); return; }
    try {
      const c = await sb();
      const { data: u } = await c.auth.getUser();
      const { error } = await c.from('payment_settings').upsert(Object.assign({ id: 1, updated_at: new Date().toISOString(), updated_by: u && u.user ? u.user.id : null }, v));
      if (error) throw error;
      Object.assign(S, v); $('bt-form').style.display = 'none'; view();
      note(v.bank_transfer_enabled ? 'Saved — buyers can now pay by bank transfer / PayNow' : 'Saved (bank transfer is off)');
    } catch (e) { note('Could not save: ' + (e.message || e), 'warn'); }
  }
  async function setStatus(id, status) {
    const r = R.find((x) => x.id === id); if (!r) return;
    const msg = status === 'completed' ? `Confirm ${money(r.amount, r.currency)} received for ${r.reference}? The tickets will count as sold and ${r.email} gets a confirmation email.` : status === 'cancelled' ? `Release ${r.reference}? The tickets go back on sale.` : `Hold ${r.reference} again for 3 days?`;
    if (!confirm(msg)) return;
    const memo = status === 'completed' ? (prompt('Optional note (e.g. bank ref / date received):', '') || null) : null;
    try {
      const c = await sb();
      const { error } = await c.rpc('admin_set_reservation', { p_tx: id, p_status: status, p_note: memo });
      if (error) throw error;
      note(status === 'completed' ? `${r.reference} marked paid — confirmation email going to ${r.email}` : status === 'cancelled' ? `${r.reference} released` : `${r.reference} held again`);
      await load(); view();
      if (status === 'completed') setTimeout(async () => { await load(); view(); }, 4000); // show the email result
    } catch (e) { note('Could not update: ' + (e.message || e), 'warn'); }
  }
  async function mount() {
    const panel = $('panel-os-payments'); if (!panel) return;
    let box = $('bt-box');
    if (!box) {
      const conn = $('pi-conn');
      box = document.createElement('div'); box.id = 'bt-box'; box.className = 'card'; box.style.cssText = 'padding:16px;margin:14px 0';
      box.innerHTML = '<div style="font-size:13px;color:var(--white-muted)">Loading bank transfer…</div>';
      if (conn && conn.parentNode) conn.after(box); else panel.prepend(box);
    }
    try { await load(); view(); } catch (e) { box.innerHTML = `<div style="font-size:13px">Bank transfer: ${esc(e.message || e)}</div>`; }
  }
  // run after Payments & Invoices renders
  const prev = window.loadPanel;
  window.loadPanel = function (p) {
    const r = prev ? prev.apply(this, arguments) : null;
    if (p === 'os-payments') Promise.resolve(r).then(() => setTimeout(mount, 50));
    return r;
  };
  if (typeof currentPanel !== 'undefined' && currentPanel === 'os-payments') setTimeout(mount, 300);
  // Payments re-renders its whole panel after some actions: put the section back
  let busy = false;
  new MutationObserver(() => { const p = $('panel-os-payments'); if (busy || !p || $('bt-box') || !$('pi-conn')) return; busy = true; mount().finally(() => { busy = false; }); }).observe(document.body, { childList: true, subtree: true });
})();
