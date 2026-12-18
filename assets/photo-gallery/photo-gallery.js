/*
 * photo-gallery.js - one-photo-at-a-time carousel with dots, captions and an expanded view with zoom.
 *
 *   <div class="photo-gallery" data-src="/projects/tscu/photos/photos.json"></div>
 *   <script src="/assets/photo-gallery/photo-gallery.js" defer></script>
 *
 * photos.json: [{ "src": "assembled-top.jpg", "caption": "...", "tag": "assembly", "date": "2026-04", "alt": "..." }]
 * Paths are relative to photos.json.
 *
 * Or with the list in the page (as the project pages do), paths relative to data-base:
 *   <div class="photo-gallery" data-base="/images/tscu/"><script type="application/json">[ ... ]</script></div>
 *
 * Optional per photo: "src_dark" (a separate picture for dark mode, e.g. a schematic) and "fill": true
 * (a real photo fills the frame, edges cropped).
 */
(function () {
  'use strict';
  var ICON = {
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M11 8v6M8 11h6M16.5 16.5L21 21"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M8 11h6M16.5 16.5L21 21"/></svg>'
  };
  function h(tag, cls, parent, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function iconBtn(parent, cls, icon, label) {
    var b = h('button', 'pg-btn ' + cls, parent); b.type = 'button'; b.innerHTML = ICON[icon]; b.setAttribute('aria-label', label);
    return b;
  }
  function pad(x) { return (x < 10 ? '0' : '') + x; }

  function isDark() {
    if (window.siteIsDark) return window.siteIsDark();
    var s = document.documentElement.getAttribute('data-scheme');
    return s ? s === 'dark' : !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function Gallery(root) {
    var self = this, src = root.getAttribute('data-src'), inline = root.querySelector('script[type="application/json"]');
    this.root = root; this.i = 0;
    root.photoGallery = this; root.classList.add('pg');
    var ready = function (list) {
      self.photos = list || [];
      if (self.photos.length) self.build();
      document.addEventListener('themechange', function () { self.repaint(); });
    };
    if (inline) {
      this.base = root.getAttribute('data-base') || '';
      try { ready(JSON.parse(inline.textContent)); } catch (e) { h('p', 'pg-status', root, 'Could not read the photo list.'); }
      inline.remove();
      return;
    }
    this.base = src.replace(/[^/]*$/, '');
    fetch(src).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(ready)
      .catch(function () { h('p', 'pg-status', root, 'Could not load the photos.'); });
  }
  // the picture to show for a photo now: its dark version in dark mode, if it has one
  Gallery.prototype.pick = function (p, thumb) { return this.url((isDark() && p.src_dark) || (thumb && p.thumb) || p.src); };
  Gallery.prototype.repaint = function () {
    var self = this;
    (this.slideImgs || []).forEach(function (img, i) { img.src = self.pick(self.photos[i], true); });
    if (this.box && this.box.classList.contains('is-open')) this.img.src = this.pick(this.photos[this.i]);
  };
  Gallery.prototype.url = function (p) { return /^(https?:|\/)/.test(p) ? p : this.base + p; };

  // ---------------------------------------------------------------- inline carousel
  Gallery.prototype.build = function () {
    var self = this, n = this.photos.length, root = this.root;
    root.setAttribute('role', 'region'); root.setAttribute('aria-roledescription', 'carousel'); root.setAttribute('aria-label', 'Photos');
    var frame = h('div', 'pg-frame', root);
    var track = this.track = h('div', 'pg-track', frame);
    track.tabIndex = 0; track.setAttribute('aria-label', 'Photos, use the arrow keys to move between them');
    this.slides = this.photos.map(function (p, i) {
      var s = h('figure', 'pg-slide', track);
      s.setAttribute('role', 'group'); s.setAttribute('aria-roledescription', 'slide'); s.setAttribute('aria-label', (i + 1) + ' of ' + n);
      if (p.fill) s.classList.add('pg-fill');
      var img = h('img', null, s);
      img.src = self.pick(p, true); img.alt = p.alt || p.caption || ''; img.loading = i ? 'lazy' : 'eager'; img.decoding = 'async';
      img.addEventListener('click', function () { self.open(i); });
      return s;
    });
    this.slideImgs = this.slides.map(function (s) { return s.querySelector('img'); });
    if (n > 1) {
      iconBtn(frame, 'pg-prev', 'prev', 'Previous photo').addEventListener('click', function () { self.go(self.i - 1); });
      iconBtn(frame, 'pg-next', 'next', 'Next photo').addEventListener('click', function () { self.go(self.i + 1); });
    }
    iconBtn(frame, 'pg-expand', 'expand', 'Open full size').addEventListener('click', function () { self.open(self.i); });
    var below = h('div', 'pg-below', root);
    if (n > 1) {
      var dots = this.dots = h('div', 'pg-dots', below);
      this.dotBtns = this.photos.map(function (p, i) {
        var d = h('button', 'pg-dot', dots); d.type = 'button'; d.setAttribute('aria-label', 'Photo ' + (i + 1) + ' of ' + n);
        d.addEventListener('click', function () { self.go(i); });
        return d;
      });
    }
    var cap = h('div', 'pg-caption', below); cap.setAttribute('aria-live', 'polite');
    this.capText = h('p', 'pg-cap', cap);
    this.capMeta = h('p', 'pg-meta', cap);
    track.addEventListener('scroll', function () {
      clearTimeout(self._t);
      self._t = setTimeout(function () { self.setIndex(Math.round(track.scrollLeft / track.clientWidth)); }, 60);
    }, { passive: true });
    track.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { self.go(self.i + 1); e.preventDefault(); }
      else if (e.key === 'ArrowLeft') { self.go(self.i - 1); e.preventDefault(); }
      else if (e.key === 'Enter') self.open(self.i);
    });
    this.setIndex(0);
  };
  Gallery.prototype.go = function (i) {
    var n = this.photos.length; i = (i + n) % n;
    this.track.scrollTo({ left: i * this.track.clientWidth, behavior: 'smooth' });
    this.setIndex(i);
  };
  Gallery.prototype.setIndex = function (i) {
    var n = this.photos.length;
    this.i = Math.max(0, Math.min(n - 1, i));
    var p = this.photos[this.i];
    this.capText.textContent = p.caption || '';
    this.capMeta.innerHTML = '';
    if (p.tag) h('span', 'pg-tag', this.capMeta, p.tag);
    if (p.date) h('span', 'pg-date', this.capMeta, p.date);
    if (n > 1) h('span', 'pg-count', this.capMeta, pad(this.i + 1) + ' / ' + pad(n));
    var cur = this.i;
    if (this.dotBtns) this.dotBtns.forEach(function (d, k) { d.setAttribute('aria-current', k === cur ? 'true' : 'false'); });
  };

  // ---------------------------------------------------------------- expanded view with zoom
  Gallery.prototype.buildBox = function () {
    var self = this, box = this.box = h('div', 'pg-box');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Photo viewer');
    var top = h('div', 'pg-top', box);
    this.bCount = h('span', 'pg-count', top);
    var tools = h('div', 'pg-tools', top);
    iconBtn(tools, '', 'minus', 'Zoom out').addEventListener('click', function () { self.zoomBy(1 / 1.5); });
    iconBtn(tools, '', 'plus', 'Zoom in').addEventListener('click', function () { self.zoomBy(1.5); });
    this.closeBtn = iconBtn(tools, '', 'close', 'Close');
    this.closeBtn.addEventListener('click', function () { self.close(); });
    var stage = this.stage = h('div', 'pg-stage', box);
    this.img = h('img', 'pg-img', stage); this.img.draggable = false;
    this.bPrev = iconBtn(stage, 'pg-prev', 'prev', 'Previous photo');
    this.bNext = iconBtn(stage, 'pg-next', 'next', 'Next photo');
    this.bPrev.addEventListener('click', function () { self.show(self.i - 1); });
    this.bNext.addEventListener('click', function () { self.show(self.i + 1); });
    var foot = h('div', 'pg-foot', box);
    this.bCap = h('p', 'pg-cap', foot);
    this.bMeta = h('p', 'pg-meta', foot);
    this.img.addEventListener('load', function () { self.resetZoom(); });
    this.bindZoom();
    this.onKey = function (e) {
      if (e.key === 'Escape') self.close();
      else if (e.key === 'ArrowRight') self.show(self.i + 1);
      else if (e.key === 'ArrowLeft') self.show(self.i - 1);
      else if (e.key === '+' || e.key === '=') self.zoomBy(1.5);
      else if (e.key === '-') self.zoomBy(1 / 1.5);
      else if (e.key === 'Tab') {
        var f = box.querySelectorAll('button:not([hidden])'), first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.body.appendChild(box);
  };
  Gallery.prototype.open = function (i) {
    if (!this.box) this.buildBox();
    this.from = document.activeElement;
    this.box.classList.add('is-open');
    document.documentElement.classList.add('pg-lock');
    document.addEventListener('keydown', this.onKey);
    this.show(i);
    this.closeBtn.focus();
  };
  Gallery.prototype.close = function () {
    this.box.classList.remove('is-open');
    document.documentElement.classList.remove('pg-lock');
    document.removeEventListener('keydown', this.onKey);
    if (this.track) this.go(this.i);
    if (this.from && this.from.focus) this.from.focus();
  };
  Gallery.prototype.show = function (i) {
    var n = this.photos.length; this.i = (i + n) % n;
    var p = this.photos[this.i];
    this.img.src = this.pick(p); this.img.alt = p.alt || p.caption || '';
    this.bCount.textContent = pad(this.i + 1) + ' / ' + pad(n);
    this.bCap.textContent = p.caption || '';
    this.bMeta.textContent = [p.tag, p.date].filter(Boolean).join(' · ');
    this.bPrev.hidden = this.bNext.hidden = n < 2;
    this.resetZoom();
    var self = this;
    [this.i + 1, this.i - 1].forEach(function (k) { (new Image()).src = self.pick(self.photos[(k + n) % n]); });
  };

  Gallery.prototype.resetZoom = function () { this.z = { s: 1, x: 0, y: 0 }; this.applyZoom(); };
  Gallery.prototype.applyZoom = function () {
    var z = this.z, img = this.img, st = this.stage;
    var w = img.offsetWidth * z.s, hh = img.offsetHeight * z.s;
    var mx = Math.max(0, (w - st.clientWidth) / 2), my = Math.max(0, (hh - st.clientHeight) / 2);
    z.x = Math.max(-mx, Math.min(mx, z.x)); z.y = Math.max(-my, Math.min(my, z.y));
    img.style.transform = 'translate(' + z.x + 'px,' + z.y + 'px) scale(' + z.s + ')';
    this.stage.classList.toggle('is-zoomed', z.s > 1.01);
  };
  // zoom keeping the point (px, py) - measured from the stage centre - still
  Gallery.prototype.zoomAt = function (s2, px, py) {
    var z = this.z; s2 = Math.max(1, Math.min(6, s2));
    z.x = px - (px - z.x) * (s2 / z.s); z.y = py - (py - z.y) * (s2 / z.s); z.s = s2;
    this.applyZoom();
  };
  Gallery.prototype.zoomBy = function (k) { this.zoomAt(this.z.s * k, 0, 0); };
  Gallery.prototype.bindZoom = function () {
    var self = this, st = this.stage, P = new Map(), start = null, pinch = null, lastTap = 0;
    var rel = function (x, y) { var r = st.getBoundingClientRect(); return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 }; };
    st.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      st.setPointerCapture(e.pointerId);
      P.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (P.size === 1) start = { x: e.clientX, y: e.clientY, zx: self.z.x, zy: self.z.y, moved: 0 };
      if (P.size === 2) {
        var q = Array.from(P.values());
        pinch = { d: Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y), s: self.z.s, x: self.z.x, y: self.z.y,
          m: rel((q[0].x + q[1].x) / 2, (q[0].y + q[1].y) / 2) };
        start = null;
      }
    });
    st.addEventListener('pointermove', function (e) {
      if (!P.has(e.pointerId)) return;
      P.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (P.size === 2 && pinch) {
        var q = Array.from(P.values()), d = Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y);
        self.z.x = pinch.x; self.z.y = pinch.y; self.z.s = pinch.s;
        self.zoomAt(pinch.s * d / pinch.d, pinch.m.x, pinch.m.y);
      } else if (start) {
        var dx = e.clientX - start.x, dy = e.clientY - start.y;
        start.moved = Math.max(start.moved, Math.hypot(dx, dy));
        if (self.z.s > 1.01) { self.z.x = start.zx + dx; self.z.y = start.zy + dy; self.applyZoom(); }
      }
    });
    var end = function (e) {
      if (!P.has(e.pointerId)) return;
      P.delete(e.pointerId);
      if (P.size < 2) pinch = null;
      if (start && !P.size && e.type === 'pointerup') {
        var dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (self.z.s <= 1.01 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) self.show(self.i + (dx < 0 ? 1 : -1));
        else if (start.moved < 8) {
          var now = Date.now();
          if (now - lastTap < 350) { var p = rel(e.clientX, e.clientY); if (self.z.s > 1.01) self.resetZoom(); else self.zoomAt(2.5, p.x, p.y); lastTap = 0; }
          else lastTap = now;
        }
      }
      if (!P.size) start = null;
    };
    st.addEventListener('pointerup', end);
    st.addEventListener('pointercancel', end);
    st.addEventListener('wheel', function (e) {
      e.preventDefault();
      var p = rel(e.clientX, e.clientY);
      self.zoomAt(self.z.s * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.006), p.x, p.y);
    }, { passive: false });
    window.addEventListener('resize', function () { if (self.box && self.box.classList.contains('is-open')) self.applyZoom(); });
  };

  function init() { document.querySelectorAll('.photo-gallery').forEach(function (n) { if (!n.photoGallery) new Gallery(n); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.PhotoGallery = Gallery;
})();
