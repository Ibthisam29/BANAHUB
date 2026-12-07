/* BANAHUB Insights & Events feed (site v4) — reads published articles and events
 * from Admin OS. Home: #home-feed / #home-feed-list. Insights: #feed-list, #article-view. */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fmt = function (d, o) { try { return new Date(d).toLocaleDateString('en-SG', o); } catch (e) { return ''; } };
  function eventHref(e) { return (e.page_url && /^\/[a-z0-9\-\/]*$/i.test(e.page_url)) ? e.page_url : '/events/' + encodeURIComponent(e.slug || e.id); }
  function artKey(a) { return a.slug || a.id; }
  function plain(html) { var d = document.createElement('div'); d.innerHTML = String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ''); return (d.textContent || '').replace(/\s+/g, ' ').trim(); }
  function dateBlock(d) { return '<div class="bh-date" aria-hidden="true"><div class="m">' + esc(fmt(d, { month: 'short' }).toUpperCase()) + '</div><div class="d">' + esc(new Date(d).getDate()) + '</div></div>'; }

  function firstImg(html) { var m = String(html || '').match(/<img[^>]+src=["'](https:[^"']+)["']/i); return m ? m[1] : null; }
  function okImg(u) { return u && /^https:\/\//i.test(u) ? u : null; }
  function media(img, icon, alt) {
    return '<div class="bh-fm' + (img ? '' : ' ph') + '">' + (img ? '<img src="' + esc(img) + '" alt="' + esc(alt || '') + '" loading="lazy" decoding="async" onerror="this.parentNode.classList.add(\'ph\');this.remove()"/>' : '') +
      '<span class="material-symbols-outlined" aria-hidden="true">' + icon + '</span></div>';
  }
  function eventItem(e, past) {
    var meta = [fmt(e.event_date, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }), e.format, e.location].filter(Boolean).map(esc).join(' · ');
    var x = plain(e.description).slice(0, 170);
    return '<a class="bh-item bh-fi" href="' + esc(eventHref(e)) + '">' + dateBlock(e.event_date) + media(okImg(e.cover_image), 'event', e.title) +
      '<div class="bh-fb"><div class="bh-ft"><span class="k ' + (past ? 'past' : 'ev') + '">' + (past ? 'Past event' : 'Event') + '</span>' + (e.type ? '<span>' + esc(e.type) + '</span>' : '') + (e.invite_only ? '<span class="inv">Invite only</span>' : '') + '</div>' +
      '<h3 class="bh-h3">' + esc(e.title) + '</h3><div class="meta">' + meta + '</div>' + (x ? '<p class="x">' + esc(x) + (x.length >= 170 ? '…' : '') + '</p>' : '') + '</div>' +
      '<span class="bh-link">' + (past ? 'View' : 'Details') + ' <span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span></span></a>';
  }
  function articleItem(a) {
    var d = a.publish_date || a.created_at;
    var x = (a.meta_description || plain(a.body)).slice(0, 190);
    return '<a class="bh-item bh-fi" href="/insights/' + encodeURIComponent(artKey(a)) + '">' + dateBlock(d) + media(okImg(a.cover_image) || firstImg(a.body), 'article', a.title) +
      '<div class="bh-fb"><div class="bh-ft"><span class="k in">' + esc(a.category || 'Insight') + '</span>' + (a.author_name ? '<span>' + esc(a.author_name) + '</span>' : '') + '</div><h3 class="bh-h3">' + esc(a.title) + '</h3>' +
      '<div class="meta">' + esc(fmt(d, { day: 'numeric', month: 'long', year: 'numeric' })) + '</div>' + (x ? '<p class="x">' + esc(x) + (x.length >= 190 ? '…' : '') + '</p>' : '') + '</div>' +
      '<span class="bh-link">Read <span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span></span></a>';
  }
  function cta(e) {
    if (e.invite_only) return '<a class="bh-btn bh-btn-primary" href="mailto:hello@banahub.com?subject=' + encodeURIComponent('Invite request: ' + e.title) + '">Request an invitation</a>';
    if (e.luma_url && /^https:/.test(e.luma_url)) return '<a class="bh-btn bh-btn-primary" href="' + esc(e.luma_url) + '" target="_blank" rel="noopener">RSVP on Luma</a>';
    if (e.registration_url && /^https:/.test(e.registration_url)) return '<a class="bh-btn bh-btn-primary" href="' + esc(e.registration_url) + '" target="_blank" rel="noopener">Register</a>';
    return '';
  }
  // Large "next event" card: image beside the date and details
  function spotlight(e) {
    var d = new Date(e.event_date), img = okImg(e.cover_image), x = plain(e.description).slice(0, 260);
    var time = ''; try { time = d.toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Singapore' }) + ' SGT'; } catch (er) {}
    return '<article class="bh-spot-ev">' +
      '<a class="bh-spot-img' + (img ? '' : ' ph') + '" href="' + esc(eventHref(e)) + '" aria-label="' + esc(e.title) + '">' + (img ? '<img src="' + esc(img) + '" alt="' + esc(e.title) + '" loading="lazy" onerror="this.parentNode.classList.add(\'ph\');this.remove()"/>' : '') + '<span class="material-symbols-outlined" aria-hidden="true">event</span></a>' +
      '<div class="bh-spot-body"><div class="bh-spot-top"><div class="bh-date big" aria-hidden="true"><div class="m">' + esc(fmt(d, { month: 'short' }).toUpperCase()) + '</div><div class="d">' + d.getDate() + '</div><div class="y">' + d.getFullYear() + '</div></div>' +
      '<div><span class="bh-eyebrow">' + esc(e.featured ? 'Featured event' : 'Next event') + (e.type ? ' · ' + esc(e.type) : '') + '</span><h2 class="bh-h2"><a href="' + esc(eventHref(e)) + '">' + esc(e.title) + '</a></h2></div></div>' +
      '<ul class="bh-spot-meta"><li><span class="material-symbols-outlined" aria-hidden="true">calendar_month</span>' + esc(fmt(e.event_date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) + (time ? ' · ' + esc(time) : '') + '</li>' +
      (e.location ? '<li><span class="material-symbols-outlined" aria-hidden="true">location_on</span>' + esc(e.location) + '</li>' : '') +
      (e.format ? '<li><span class="material-symbols-outlined" aria-hidden="true">groups</span>' + esc(e.format) + '</li>' : '') + '</ul>' +
      (x ? '<p class="bh-spot-x">' + esc(x) + (x.length >= 260 ? '…' : '') + '</p>' : '') +
      '<div class="bh-actions">' + cta(e) + '<a class="bh-btn bh-btn-secondary" href="' + esc(eventHref(e)) + '">Event details</a></div></div></article>';
  }
  window.BHFeed = { load: function () { return load(); }, eventItem: eventItem, articleItem: articleItem, spotlight: spotlight, cta: cta, eventHref: eventHref, media: media, esc: esc, fmt: fmt, plain: plain };

  // Safe article body: whitelist tags + attributes
  var OK = /^(P|BR|STRONG|EM|B|I|U|UL|OL|LI|H2|H3|H4|BLOCKQUOTE|A|IMG|FIGURE|FIGCAPTION|HR|SPAN|TABLE|THEAD|TBODY|TR|TH|TD|CODE|PRE|SUB|SUP)$/;
  function safeBody(html) {
    html = String(html || '');
    if (!/<[a-z][\s\S]*>/i.test(html)) return html.split(/\n{2,}/).map(function (p) { return '<p>' + esc(p).replace(/\n/g, '<br/>') + '</p>'; }).join('');
    var doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html'), root = doc.body.firstChild;
    (function walk(n) {
      [].slice.call(n.childNodes).forEach(function (c) {
        if (c.nodeType === 3) return;
        if (c.nodeType !== 1) { c.remove(); return; }
        if (/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|FORM|INPUT|BUTTON|LINK|META)$/.test(c.tagName)) { c.remove(); return; }
        walk(c);
        if (!OK.test(c.tagName)) { while (c.firstChild) c.parentNode.insertBefore(c.firstChild, c); c.remove(); return; }
        [].slice.call(c.attributes).forEach(function (a) {
          var k = a.name.toLowerCase(), v = a.value.trim();
          var keep = (k === 'href' && c.tagName === 'A' && /^(https?:|mailto:|\/|#|[a-z0-9-]+\.html)/i.test(v)) || (k === 'src' && c.tagName === 'IMG' && /^https:/i.test(v)) || (k === 'alt' && c.tagName === 'IMG');
          if (!keep) c.removeAttribute(a.name);
        });
        if (c.tagName === 'A' && /^https?:/i.test(c.getAttribute('href') || '')) { c.setAttribute('target', '_blank'); c.setAttribute('rel', 'noopener noreferrer'); }
      });
    })(root);
    return root.innerHTML;
  }

  async function load() {
    var out = { events: [], articles: [] };
    try {
      var r = await Promise.all([window.apiFetch('/api/events').then(function (x) { return x.json(); }).catch(function () { return {}; }),
                                 window.apiFetch('/api/articles').then(function (x) { return x.json(); }).catch(function () { return {}; })]);
      out.events = (r[0].events || []).filter(function (e) { return e.published && e.event_date; });
      out.articles = (r[1].articles || []).filter(function (a) { return a.published !== false && (a.status || 'published') === 'published'; });
    } catch (e) {}
    var now = Date.now();
    out.upcoming = out.events.filter(function (e) { return new Date(e.end_date || e.event_date).getTime() >= now; }).sort(function (a, b) { return new Date(a.event_date) - new Date(b.event_date); });
    out.past = out.events.filter(function (e) { return new Date(e.end_date || e.event_date).getTime() < now; }).sort(function (a, b) { return new Date(b.event_date) - new Date(a.event_date); });
    out.articles.sort(function (a, b) { return new Date(b.publish_date || b.created_at) - new Date(a.publish_date || a.created_at); });
    return out;
  }

  async function home() {
    var sec = document.getElementById('home-feed'), list = document.getElementById('home-feed-list'); if (!sec || !list) return;
    var d = await load();
    var items = d.upcoming.slice(0, 3).map(function (e) { return eventItem(e); }).concat(d.articles.slice(0, 3).map(articleItem));
    if (!items.length) return; // section stays hidden — nothing invented
    list.innerHTML = items.slice(0, 5).join(''); sec.hidden = false;
  }

  async function insights() {
    var list = document.getElementById('feed-list'); if (!list) return;
    var d = await load(), q = new URLSearchParams(location.search), key = q.get('article') || (location.pathname.match(/^\/insights\/([^\/?#]+)/) || [])[1];
    if (key) key = decodeURIComponent(key);
    var ssr = document.querySelector('#article-view[data-ssr]'); if (ssr && key) return;
    if (key) {
      var a = d.articles.find(function (x) { return String(artKey(x)) === key || String(x.id) === key; });
      var view = document.getElementById('article-view');
      document.getElementById('feed-view').hidden = true; view.hidden = false;
      if (!a) { view.innerHTML = '<div class="bh-empty">This article is not available. <a class="bh-link" href="insights.html">All insights</a></div>'; return; }
      document.title = a.title + ' — BANAHUB';
      var md = document.querySelector('meta[name=description]'); if (md && a.meta_description) md.setAttribute('content', a.meta_description);
      view.innerHTML = '<article class="bh-article"><a class="bh-link" href="insights.html" style="margin-bottom:22px"><span class="material-symbols-outlined" aria-hidden="true" style="transform:rotate(180deg)">arrow_forward</span> All insights</a>' +
        '<span class="bh-eyebrow" style="display:flex">' + esc(a.category || 'Insight') + '</span><h1 class="bh-h1">' + esc(a.title) + '</h1>' +
        '<p class="bh-small">' + [fmt(a.publish_date || a.created_at, { day: 'numeric', month: 'long', year: 'numeric' }), a.author_name].filter(Boolean).map(esc).join(' · ') + '</p>' +
        '<div class="body">' + safeBody(a.body) + '</div></article>';
      return;
    }
    var tabs = document.querySelectorAll('[data-tab]'), spot = document.getElementById('feed-spot'), qIn = document.getElementById('feed-q'), cur = 'all';
    var lead = d.upcoming.find(function (e) { return e.featured; }) || d.upcoming[0];
    function match(o) { var v = (qIn && qIn.value || '').trim().toLowerCase(); return !v || [o.title, o.location, o.type, o.category, plain(o.description || o.meta_description || '')].join(' ').toLowerCase().indexOf(v) >= 0; }
    function render(t) {
      cur = t;
      var filtering = !!(qIn && qIn.value.trim());
      if (spot) { spot.hidden = !(lead && (t === 'all' || t === 'events') && !filtering); spot.innerHTML = spot.hidden ? '' : spotlight(lead); }
      tabs.forEach(function (b) { var on = b.getAttribute('data-tab') === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
      var up = d.upcoming.filter(match).filter(function (e) { return filtering || !(spot && lead && e === lead); });
      var items = t === 'events' ? up.map(function (e) { return eventItem(e); })
        : t === 'insights' ? d.articles.filter(match).map(articleItem)
        : t === 'past' ? d.past.filter(match).map(function (e) { return eventItem(e, true); })
        : up.map(function (e) { return eventItem(e); }).concat(d.articles.filter(match).map(articleItem), d.past.filter(match).slice(0, 3).map(function (e) { return eventItem(e, true); }));
      if (!items.length && filtering) { list.innerHTML = '<div class="bh-empty">Nothing matches “' + esc(qIn.value.trim()) + '”.</div>'; return; }
      if (!items.length && t !== 'past' && spot && !spot.hidden) { list.innerHTML = ''; return; }
      var empty = { events: 'No upcoming events are scheduled. Join the investor network or propose a collaboration to hear about future sessions.', insights: 'No insights published yet.', past: 'No past events to show.', all: 'Nothing published yet. Check back soon.' }[t];
      list.innerHTML = items.length ? items.join('') : '<div class="bh-empty">' + esc(empty) + '</div>';
    }
    tabs.forEach(function (b) { b.addEventListener('click', function () { render(b.getAttribute('data-tab')); history.replaceState(null, '', b.getAttribute('data-tab') === 'all' ? location.pathname : '#' + b.getAttribute('data-tab')); }); });
    if (qIn) { var tm; qIn.addEventListener('input', function () { clearTimeout(tm); tm = setTimeout(function () { render(cur); }, 150); }); }
    var h = location.hash.replace('#', '');
    render(['events', 'insights', 'past'].indexOf(h) >= 0 ? h : 'all');
  }

  function boot() { home(); insights(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
