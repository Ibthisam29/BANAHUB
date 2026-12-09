/* BANAHUB Admin OS — event ticket types (v1.0.0).
 * Adds a "Tickets" section to the Create/Edit Event window: several ticket types per event, each with its own
 * price, currency, quantity, per-order limit, sales end date and description. Saved to public.event_tickets
 * (admins only, enforced by RLS). The event cards then show how many tickets are set up, from what price, and how many sold.
 * Prices are only ever read server-side at checkout (event-checkout function).
 */
(function () {
  'use strict';
  if (window.__evTickets) return; window.__evTickets = true;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sb = () => window.getBanaSupabaseClient();
  const note = (m, t) => (typeof window.toast === 'function' ? window.toast(m, t) : alert(m));
  const CUR = ['SGD', 'USD', 'AED', 'EUR', 'MYR', 'IDR', 'GBP', 'AUD'];
  let rows = [], removed = [], loadToken = 0, sold = {};

  // ---------- editor UI ----------
  function mount() {
    if ($('evt-wrap')) return true;
    const price = $('ev-price'); if (!price) return false;
    const grid = price.closest('.f-grid');
    const lab = price.closest('.f-group').querySelector('.f-label'); if (lab) lab.textContent = 'Single price (used only if no ticket types)';
    const box = document.createElement('div');
    box.id = 'evt-wrap';
    box.style.cssText = 'border:1px solid var(--border);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:10px';
    box.innerHTML = `<div style="display:flex;align-items:center;gap:8px"><span class="material-symbols-outlined" style="font-size:18px;color:var(--emerald)">confirmation_number</span>
        <b style="font-size:13px">Tickets</b><span id="evt-count" class="pill" style="margin-left:4px"></span><span style="flex:1"></span>
        <button type="button" class="btn btn-ghost btn-sm" id="evt-add"><span class="material-symbols-outlined" style="font-size:14px">add</span>Add ticket</button></div>
      <div id="evt-list" style="display:flex;flex-direction:column;gap:8px"></div>
      <div style="font-size:11px;color:var(--white-muted)">e.g. Early bird, General admission, VIP. Price 0 = free (uses the event link). Leave quantity empty for unlimited. Saved when you save the event.</div>`;
    grid.after(box);
    $('evt-add').onclick = () => { rows.push({ name: '', price_amount: '', currency: $('ev-currency').value || 'SGD', quantity: '', max_per_order: 10, sales_end: '', description: '', active: true }); render(); const l = $('evt-list').lastElementChild; l && l.querySelector('[data-f=name]').focus(); };
    $('evt-list').addEventListener('input', (e) => { const r = e.target.closest('[data-i]'), f = e.target.dataset.f; if (!r || !f) return; rows[+r.dataset.i][f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; if (f === 'active') render(); });
    $('evt-list').addEventListener('change', (e) => { const r = e.target.closest('[data-i]'), f = e.target.dataset.f; if (r && f) rows[+r.dataset.i][f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; });
    $('evt-list').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      const i = +b.closest('[data-i]').dataset.i, a = b.dataset.a;
      if (a === 'del') { const r = rows[i]; if (r.id && sold[r.id] && !confirm(`"${r.name}" has ${sold[r.id]} sold. Remove it from sale instead? (Cancel keeps it; untick "On sale" to hide it.)`)) return; if (r.id) removed.push(r.id); rows.splice(i, 1); }
      if (a === 'up' && i > 0) [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]];
      if (a === 'down' && i < rows.length - 1) [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]];
      render();
    });
    return true;
  }
  const dtLocal = (d) => d ? new Date(new Date(d).getTime() - new Date(d).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
  function render() {
    const l = $('evt-list'); if (!l) return;
    $('evt-count').textContent = rows.length ? `${rows.length} added` : 'none yet';
    $('evt-count').style.cssText = rows.length ? 'background:rgba(10,92,64,.12);color:var(--emerald);margin-left:4px' : 'margin-left:4px';
    l.innerHTML = rows.length ? rows.map((r, i) => `
      <div data-i="${i}" style="border:1px solid var(--border);border-radius:10px;padding:10px;display:grid;gap:8px;${r.active ? '' : 'opacity:.6'}">
        <div style="display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,.9fr) 84px;gap:8px">
          <input class="f-input" data-f="name" maxlength="80" placeholder="Ticket name, e.g. Early bird" value="${esc(r.name)}"/>
          <input class="f-input" data-f="price_amount" type="number" min="0" step="0.01" placeholder="Price" value="${esc(r.price_amount)}"/>
          <select class="f-input f-select" data-f="currency">${CUR.map((c) => `<option${c === r.currency ? ' selected' : ''}>${c}</option>`).join('')}</select>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">
          <label style="font-size:11px;color:var(--white-muted)">Quantity<input class="f-input" data-f="quantity" type="number" min="0" placeholder="Unlimited" value="${esc(r.quantity)}"/></label>
          <label style="font-size:11px;color:var(--white-muted)">Max per order<input class="f-input" data-f="max_per_order" type="number" min="1" max="50" value="${esc(r.max_per_order || 10)}"/></label>
          <label style="font-size:11px;color:var(--white-muted)">Sales end<input class="f-input" data-f="sales_end" type="datetime-local" value="${esc(r.sales_end)}"/></label>
        </div>
        <input class="f-input" data-f="description" maxlength="300" placeholder="What's included (optional)" value="${esc(r.description)}"/>
        <div style="display:flex;align-items:center;gap:8px;font-size:12px">
          <label class="toggle"><input type="checkbox" data-f="active"${r.active ? ' checked' : ''}/><span class="toggle-slider"></span></label><span>On sale</span>
          ${r.id ? `<span class="pill" style="margin-left:6px">${sold[r.id] || 0} sold${r.quantity !== '' && r.quantity != null ? ` / ${esc(r.quantity)}` : ''}</span>` : '<span class="pill" style="margin-left:6px;background:rgba(197,160,40,.18);color:var(--gold)">New — not saved yet</span>'}
          <span style="flex:1"></span>
          <button type="button" class="btn btn-ghost btn-sm" data-a="up" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn btn-ghost btn-sm" data-a="down" title="Move down" ${i === rows.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn btn-danger btn-sm" data-a="del">Remove</button>
        </div>
      </div>`).join('') : '<div style="font-size:12px;color:var(--white-muted);padding:6px 2px">No ticket types. The single price above is used (0 = free).</div>';
  }
  async function load(eventId) {
    const my = ++loadToken; rows = []; removed = []; sold = {}; render();
    if (!eventId) return;
    try {
      const c = await sb();
      const [{ data: t, error }, { data: av }] = await Promise.all([
        c.from('event_tickets').select('*').eq('event_id', eventId).order('sort').order('created_at'),
        c.rpc('event_ticket_availability', { p_event: eventId }),
      ]);
      if (my !== loadToken) return;
      if (error) throw error;
      (av || []).forEach((a) => { sold[a.ticket_id] = a.sold; });
      rows = (t || []).map((x) => ({ ...x, price_amount: x.price_amount, quantity: x.quantity == null ? '' : x.quantity, sales_end: dtLocal(x.sales_end), description: x.description || '' }));
      render();
    } catch (e) { if (my === loadToken) { $('evt-list').innerHTML = `<div style="font-size:12px;color:var(--danger,#c0392b)">Could not load tickets: ${esc(e.message || e)}</div>`; } }
  }
  function validate(list) {
    for (const [i, r] of list.entries()) {
      const n = `Ticket ${i + 1}`;
      if (!String(r.name || '').trim()) return `${n}: add a name`;
      const p = Number(r.price_amount); if (r.price_amount === '' || !(p >= 0) || p > 1000000) return `${n}: enter a price (0 for free)`;
      if (r.quantity !== '' && r.quantity != null && !(Number(r.quantity) >= 0)) return `${n}: quantity must be 0 or more`;
      const m = Number(r.max_per_order || 10); if (!(m >= 1 && m <= 50)) return `${n}: max per order must be 1–50`;
    }
    return null;
  }
  async function save(eventId, list, gone) {
    const c = await sb();
    if (gone.length) { const { error } = await c.from('event_tickets').delete().in('id', gone); if (error) throw error; }
    for (const [i, r] of list.entries()) {
      const row = { event_id: eventId, name: r.name.trim(), description: (r.description || '').trim() || null, price_amount: Math.round(Number(r.price_amount) * 100) / 100,
        currency: r.currency || 'SGD', quantity: r.quantity === '' || r.quantity == null ? null : Math.floor(Number(r.quantity)), max_per_order: Math.floor(Number(r.max_per_order || 10)),
        sales_end: r.sales_end ? new Date(r.sales_end).toISOString() : null, sort: i, active: !!r.active, updated_at: new Date().toISOString() };
      const q = r.id ? c.from('event_tickets').update(row).eq('id', r.id) : c.from('event_tickets').insert(row);
      const { error } = await q; if (error) throw error;
    }
  }

  // ---------- event cards: show what's been added ----------
  async function annotate() {
    const grid = $('events-grid'); if (!grid) return;
    try {
      const c = await sb();
      const { data } = await c.from('event_tickets').select('event_id, price_amount, currency, active, quantity');
      const by = {}; (data || []).forEach((t) => { (by[t.event_id] = by[t.event_id] || []).push(t); });
      grid.querySelectorAll('[onclick*="editEvent("]').forEach((btn) => {
        const id = (btn.getAttribute('onclick').match(/editEvent\('([^']+)'\)/) || [])[1]; if (!id) return;
        const card = btn.closest('div[style*="overflow:hidden"]') || btn.parentElement.parentElement; if (!card || card.querySelector('.evt-badge')) return;
        const list = (by[id] || []).filter((t) => t.active);
        const all = by[id] || [];
        const b = document.createElement('div'); b.className = 'evt-badge';
        b.style.cssText = 'font-size:11px;margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;align-items:center';
        if (!all.length) b.innerHTML = '<span class="pill" style="font-size:10px">No ticket types</span>';
        else {
          const paid = list.filter((t) => Number(t.price_amount) > 0), min = paid.length ? paid.reduce((a, t) => (Number(t.price_amount) < Number(a.price_amount) ? t : a)) : null;
          b.innerHTML = `<span class="pill" style="font-size:10px;background:rgba(10,92,64,.12);color:var(--emerald)"><span class="material-symbols-outlined" style="font-size:12px;vertical-align:-2px">confirmation_number</span> ${all.length} ticket type${all.length > 1 ? 's' : ''}${list.length < all.length ? ` · ${all.length - list.length} off sale` : ''}</span>` +
            `<span style="color:var(--white-muted)">${min ? `from ${esc(min.currency)} ${Number(min.price_amount).toLocaleString()}` : list.length ? 'Free' : ''}</span>`;
        }
        // the old single-price line ("· Free" / "· SGD 50") is misleading once ticket types exist
        if (all.length) { const pl = card.querySelector('div[style*="color:var(--emerald)"]'); if (pl) pl.textContent = pl.textContent.replace(/ · (Free|[A-Z]{3} [\d,.]+)$/, ''); }
        const anchor = card.querySelector('[style*="font-family:var(--font-mono)"]') || btn.parentElement;
        anchor.before(b);
      });
    } catch (e) { /* cards still work without the badge */ }
  }

  // ---------- hook into the existing event editor ----------
  function hook() {
    if (typeof window._evSet !== 'function' || typeof window.saveEvent !== 'function' || typeof window.loadEvents !== 'function') return false;
    if (!mount()) return false;
    const evSet = window._evSet;
    window._evSet = function (e) { const r = evSet.apply(this, arguments); load(e && e.id); return r; };
    const saveEv = window.saveEvent;
    window.saveEvent = async function () {
      const list = rows.slice(), gone = removed.slice();
      const err = validate(list); if (err) { note(err, 'warn'); return; }
      // watch the event save call itself, so tickets are only written when the event really saved
      let savedId = null; const realApi = window.api;
      if (typeof realApi === 'function') window.api = async function (path, method) { const r = await realApi.apply(this, arguments); if (/\/api\/admin\/content\/events/.test(String(path)) && (method === 'POST' || method === 'PATCH') && r && r.event && r.event.id) savedId = r.event.id; return r; };
      try { await saveEv.apply(this, arguments); } finally { if (typeof realApi === 'function') window.api = realApi; }
      const id = savedId;
      if (!id) return; // event not saved — keep ticket edits on screen
      if (!list.length && !gone.length) return;
      try { await save(id, list, gone); note(`Tickets saved — ${list.length} ticket type${list.length === 1 ? '' : 's'} on the event`, 'success'); }
      catch (e) { note('Event saved, but tickets could not be saved: ' + (e.message || e), 'warn'); rows = list; removed = gone; render(); return; }
      await load(id); annotate();
    };
    const loadEv = window.loadEvents;
    window.loadEvents = async function () { const r = await loadEv.apply(this, arguments); annotate(); return r; };
    annotate();
    return true;
  }
  let tries = 0; (function wait() { if (!hook() && ++tries < 60) setTimeout(wait, 250); })();
})();
