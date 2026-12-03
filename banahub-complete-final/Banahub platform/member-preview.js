/* Admin preview of the member portal (dashboard.html?preview=member|pending).
 * Only admins can use it: dashboard boot checks the role and drops the flag for anyone else.
 * Read-only: every write (Supabase insert/update/upsert/delete, non-read RPCs, edge functions, uploads, POST /api) is blocked
 * in the browser, so an admin can click around the portal without changing anything. Data shown is the admin's own account.
 */
(function () {
  'use strict';
  var KEY = 'bh_member_preview', MODES = { member: 'Approved member', pending: 'Pending applicant' };
  var q = new URLSearchParams(location.search), pv = q.get('preview');
  try { if (pv === 'off') { sessionStorage.removeItem(KEY); pv = null; } else if (MODES[pv]) sessionStorage.setItem(KEY, pv); else pv = sessionStorage.getItem(KEY); } catch (e) { }
  if (!MODES[pv]) return;
  window.__memberPreview = pv;
  var MSG = 'Admin preview is read-only — nothing was changed.';
  var READ_RPC = ['membership_effective_plan', 'my_membership', 'is_approved_member', 'ws_role', 'ws_status', 'ws_seat_limit', 'ws_min_fit', 'ws_campaign_stats', 'ws_investor_search'];
  function note() { try { var t = document.getElementById('bh-pv-toast'); if (!t) { t = document.createElement('div'); t.id = 'bh-pv-toast'; t.style.cssText = 'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:#1d4e89;color:#fff;padding:10px 16px;border-radius:10px;font:700 13px Manrope,sans-serif;z-index:100000'; document.body.appendChild(t); } t.textContent = MSG; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(function () { t.style.display = 'none'; }, 3000); } catch (e) { } }
  // a chainable stand-in for a blocked query: any method returns itself, awaiting it yields { error }
  function blocked() { note(); var res = { data: null, error: { message: MSG }, count: null }; var p = new Proxy(function () { }, { get: function (_, k) { if (k === 'then') return function (a, b) { return Promise.resolve(res).then(a, b); }; return function () { return p; }; }, apply: function () { return p; } }); return p; }
  function patch(c) {
    if (!c || c.__pv) return c; c.__pv = true;
    var from = c.from.bind(c);
    c.from = function (t) { var qb = from(t); ['insert', 'update', 'upsert', 'delete'].forEach(function (m) { qb[m] = function () { return blocked(); }; }); return qb; };
    var rpc = c.rpc.bind(c);
    c.rpc = function (n, a, o) { return READ_RPC.indexOf(n) >= 0 ? rpc(n, a, o) : blocked(); };
    if (c.functions) c.functions.invoke = function () { note(); return Promise.resolve({ data: null, error: { message: MSG, context: { json: function () { return Promise.resolve({ error: MSG }); } } } }); };
    if (c.storage) { var sf = c.storage.from.bind(c.storage); c.storage.from = function (b) { var s = sf(b); ['upload', 'update', 'remove', 'move', 'copy'].forEach(function (m) { s[m] = function () { note(); return Promise.resolve({ data: null, error: { message: MSG } }); }; }); return s; }; }
    return c;
  }
  var orig = window.getBanaSupabaseClient;
  if (orig) window.getBanaSupabaseClient = function () { return Promise.resolve(orig.apply(this, arguments)).then(patch); };
  var f = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '', method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var same = url.indexOf('/') === 0 || url.indexOf(location.origin) === 0;
    if (method !== 'GET' && method !== 'HEAD' && same && url.indexOf('/api/auth') < 0) { note(); return Promise.resolve(new Response(JSON.stringify({ error: MSG }), { status: 403, headers: { 'Content-Type': 'application/json' } })); }
    return f.apply(this, arguments);
  };
  function bar() {
    if (document.getElementById('bh-pv-bar')) return;
    var b = document.createElement('div'); b.id = 'bh-pv-bar'; b.setAttribute('role', 'region'); b.setAttribute('aria-label', 'Admin preview');
    b.style.cssText = 'position:sticky;top:0;z-index:99999;display:flex;flex-wrap:wrap;align-items:center;gap:10px;background:#1d4e89;color:#fff;padding:8px 14px;font:600 13px Manrope,system-ui,sans-serif';
    b.innerHTML = '<span style="font-weight:800">Admin preview</span><span style="opacity:.85">Member portal as</span>' +
      '<select id="bh-pv-sel" aria-label="Preview as" style="border-radius:6px;border:0;padding:4px 8px;font:700 13px Manrope,sans-serif;color:#1d4e89">' +
      Object.keys(MODES).map(function (k) { return '<option value="' + k + '"' + (k === pv ? ' selected' : '') + '>' + MODES[k] + '</option>'; }).join('') + '</select>' +
      '<span style="opacity:.85">· read-only · showing your own account data</span><span style="flex:1"></span>' +
      '<a href="admin.html" id="bh-pv-exit" style="color:#fff;background:rgba(255,255,255,.16);border-radius:6px;padding:5px 12px;text-decoration:none;font-weight:800">Back to Admin OS</a>';
    document.body.insertBefore(b, document.body.firstChild);
    document.getElementById('bh-pv-sel').onchange = function (e) { location.href = location.pathname + '?preview=' + e.target.value; };
    document.getElementById('bh-pv-exit').onclick = function () { try { sessionStorage.removeItem(KEY); } catch (er) { } };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bar); else bar();
})();
