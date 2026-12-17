/* theme-toggle.js - light/dark switch. Follows the system setting until the visitor picks one.
 * Sets data-scheme="light"|"dark" on <html>; site.css reads it.
 * Markup: <button class="theme-toggle" type="button" data-theme-toggle></button> */
(function () {
  var KEY = 'site-scheme', root = document.documentElement, ATTR = 'data-scheme';
  function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function current() {
    return root.getAttribute(ATTR) ||
      (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
  var s = stored();
  if (s === 'light' || s === 'dark') root.setAttribute(ATTR, s);

  var SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';

  function paint(btn) {
    var dark = current() === 'dark';
    btn.innerHTML = (dark ? SUN : MOON) + '<span>' + (dark ? 'Light' : 'Dark') + '</span>';
    btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  }
  window.siteIsDark = function () { return current() === 'dark'; };
  function init() {
    document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
      paint(btn);
      btn.addEventListener('click', function () {
        var next = current() === 'dark' ? 'light' : 'dark';
        root.setAttribute(ATTR, next);
        try { localStorage.setItem(KEY, next); } catch (e) {}
        document.querySelectorAll('[data-theme-toggle]').forEach(paint);
        document.dispatchEvent(new CustomEvent('themechange', { detail: next }));
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
