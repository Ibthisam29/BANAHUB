/* BANAHUB interactive layer v1.0.0 — scroll reveals, count-ups, card spotlight, tabbed showcase.
 * Progressive enhancement: pages read fine without it. Honours prefers-reduced-motion. */
(function () {
  'use strict';
  if (window.__bhMotion) return; window.__bhMotion = true;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasIO = 'IntersectionObserver' in window;
  function init() {
    var doc = document.documentElement;
    // 1. reveal on scroll: explicit .bh-rv plus common blocks, staggered within a grid
    if (hasIO && !reduce) {
      doc.classList.add('js-motion');
      var sel = '.bh-head, .bh-card, .bh-step, .bh-path, .bh-stat, .bh-faq details, .bh-cta, .bh-item';
      document.querySelectorAll(sel).forEach(function (el) {
        if (el.closest('.bh-hero') && !el.classList.contains('bh-path')) return;
        el.classList.add('bh-rv');
      });
      document.querySelectorAll('.bh-g2, .bh-g3, .bh-g4, .bh-steps, .bh-stats, .bh-paths, .bh-faq').forEach(function (g) {
        var i = 0; Array.prototype.forEach.call(g.children, function (c) { if (c.classList.contains('bh-rv')) c.style.setProperty('--d', Math.min(i++, 6) * 0.08 + 's'); });
      });
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
      document.querySelectorAll('.bh-rv, .bh-steps').forEach(function (el) {
        // anything already on screen shows immediately
        var r = el.getBoundingClientRect();
        if (r.top < innerHeight && r.bottom > 0) el.classList.add('in'); else io.observe(el);
      });
    }
    // 2. count-up numbers
    function count(el) {
      var to = parseFloat(el.getAttribute('data-count')); if (isNaN(to)) return;
      if (reduce || to === 0) { el.textContent = String(to); return; }
      var t0 = null, dur = 1100;
      function step(t) { if (!t0) t0 = t; var p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3); el.textContent = String(Math.round(to * e)); if (p < 1) requestAnimationFrame(step); }
      el.textContent = '0'; requestAnimationFrame(step);
    }
    var counters = document.querySelectorAll('[data-count]');
    if (hasIO) {
      var co = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { co.unobserve(e.target); if (!e.target.closest('.bh-os-panel')) count(e.target); } }); }, { threshold: 0.5 });
      counters.forEach(function (c) { co.observe(c); });
    }
    // 3. cursor spotlight on cards
    if (!reduce && matchMedia('(hover: hover)').matches) {
      document.querySelectorAll('.bh-pillar, .bh-aud, .bh-card').forEach(function (c) {
        if (c.closest('form')) return;
        c.classList.add('bh-spot');
        c.addEventListener('pointermove', function (e) { var r = c.getBoundingClientRect(); c.style.setProperty('--mx', (e.clientX - r.left) + 'px'); c.style.setProperty('--my', (e.clientY - r.top) + 'px'); });
      });
    }
    // 4. tabbed showcase (WAI-ARIA tabs + optional autoplay with progress bar)
    document.querySelectorAll('[data-bh-tabs]').forEach(function (box) {
      var tabs = Array.prototype.slice.call(box.querySelectorAll('[role="tab"]'));
      var ms = parseInt(box.getAttribute('data-autoplay'), 10) || 0, timer = null, cur = 0, user = false, visible = false;
      box.style.setProperty('--dur', ms / 1000 + 's');
      function show(i, focus) {
        cur = (i + tabs.length) % tabs.length;
        tabs.forEach(function (t, k) {
          var on = k === cur, p = document.getElementById(t.getAttribute('aria-controls'));
          t.setAttribute('aria-selected', on ? 'true' : 'false'); t.tabIndex = on ? 0 : -1;
          var bar = t.querySelector('.bh-os-bar'); if (bar) { bar.classList.remove('run'); void bar.offsetWidth; if (on && ms && !user && !reduce) bar.classList.add('run'); }
          if (p) { p.hidden = !on; p.classList.remove('on'); if (on) { void p.offsetWidth; requestAnimationFrame(function () { p.classList.add('on'); }); p.querySelectorAll('[data-count]').forEach(count); } }
        });
        if (focus) tabs[cur].focus();
        schedule();
      }
      function schedule() { clearTimeout(timer); if (ms && !user && !reduce && visible && !box.classList.contains('paused')) timer = setTimeout(function () { show(cur + 1); }, ms); }
      tabs.forEach(function (t, i) {
        t.addEventListener('click', function () { user = true; show(i); });
        t.addEventListener('keydown', function (e) {
          var k = e.key, n = null;
          if (k === 'ArrowDown' || k === 'ArrowRight') n = cur + 1; else if (k === 'ArrowUp' || k === 'ArrowLeft') n = cur - 1; else if (k === 'Home') n = 0; else if (k === 'End') n = tabs.length - 1;
          if (n !== null) { e.preventDefault(); user = true; show(n, true); }
        });
      });
      box.addEventListener('mouseenter', function () { box.classList.add('paused'); clearTimeout(timer); });
      box.addEventListener('mouseleave', function () { box.classList.remove('paused'); if (!user) show(cur); });
      box.addEventListener('focusin', function () { box.classList.add('paused'); clearTimeout(timer); });
      if (hasIO) new IntersectionObserver(function (es) { visible = es[0].isIntersecting; if (visible) show(cur); else clearTimeout(timer); }, { threshold: 0.35 }).observe(box);
      else { visible = true; show(0); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
