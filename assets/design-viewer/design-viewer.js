/*
 * design-viewer.js - board, copper layers and KiCad schematic viewer, with annotated blocks and parts.
 *
 *   <div class="design-viewer" data-src="/projects/tscu/design/"></div>
 *   <script src="/assets/design-viewer/design-viewer.js" defer></script>
 *
 * Optional: data-views="schematic" (or "board,layers") limits which tabs are shown.
 *
 * The design folder is made by tools/build_project.py and may hold any of:
 *   board/layers.json + layer SVGs     Gerber layers
 *   board/parts.json                   where each part sits on the board
 *   schematic/sheets.json + sheet SVGs KiCad sheet hierarchy, groups and parts
 *   blocks.json                        your annotations
 *   part-areas.json                    hover areas you drew for parts whose estimated area is wrong
 *
 * Parts show as dots. Each has a hidden area around it that picks it up on hover; click or tap keeps a card
 * next to it. On the board only parts react to the pointer; blocks are picked from the list under the viewer
 * or in the schematic, and then light up their parts on the board.
 * Schematic: double-click a sheet to open it, anywhere else (or Backspace) to go back up. Fit is as far out as it
 * zooms; a sheet opens fitted, and its parent comes back as you left it. Left, right or middle drag moves the view.
 * Add ?edit to the page address for the helper: it shows the hidden areas, lets you draw a part's area by hand,
 * and draws block shapes for blocks.json.
 */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var LAYER_COLORS = ['#e5534b', '#e3b341', '#3fb68b', '#4f8ff7', '#b07be0', '#5cc8d6', '#9aa0a6'];
  var FINISH = { gold: ['#d6b154', 'ENIG'], silver: ['#c9ccd1', 'HASL'] };
  var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  var ZOOM_KEY = IS_MAC ? '⌘ or Ctrl' : 'Ctrl';
  var count = 0;

  // ---------------------------------------------------------------- helpers
  function el(name, attrs, parent) {
    var e = document.createElementNS(NS, name);
    for (var k in attrs || {}) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, cls, parent, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function btn(parent, cls, text, label) {
    var b = h('button', cls, parent, text); b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    return b;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function physUm(attr) {
    var m = /^([\d.]+)\s*(mm|in|cm|pt)?$/.exec(attr || '');
    return m ? parseFloat(m[1]) * ({ mm: 1000, cm: 10000, in: 25400, pt: 352.778 }[m[2] || 'mm']) : null;
  }
  function r1(v) { return Math.round(v * 10) / 10; }
  function getJSON(url) { return fetch(url).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }); }
  function getText(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error(url.split('/').pop() + ' (' + r.status + ')'); return r.text(); });
  }
  function rectPts(r) { return [[r[0], r[1]], [r[0] + r[2], r[1]], [r[0] + r[2], r[1] + r[3]], [r[0], r[1] + r[3]]]; }
  function inPoly(p, pts) {
    var c = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var a = pts[i], b = pts[j];
      if ((a[1] > p.y) !== (b[1] > p.y) && p.x < (b[0] - a[0]) * (p.y - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  function area(pts) {
    var s = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
    return Math.abs(s / 2);
  }
  function bbox(list) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    list.forEach(function (pts) { pts.forEach(function (p) {
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }); });
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  function centroid(pts) {
    var a = 0, cx = 0, cy = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var f = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
      a += f; cx += (pts[j][0] + pts[i][0]) * f; cy += (pts[j][1] + pts[i][1]) * f;
    }
    if (Math.abs(a) < 1e-9) { var b = bbox([pts]); return [b.x + b.w / 2, b.y + b.h / 2]; }
    return [cx / (3 * a), cy / (3 * a)];
  }
  // hand-drawn part areas: shapes in mm on the board as seen from the top (y down; rot in degrees, clockwise)
  function rot2(p, deg) { var a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [p[0] * c - p[1] * s, p[0] * s + p[1] * c]; }
  function q2(v) { return Math.round(v * 20) / 20; } // 0.05 mm
  function shapeOf(o) { // part-areas.json entry -> editable shape
    if (!o) return null;
    if (o.poly && o.poly.length > 2) return { kind: 'poly', pts: o.poly.map(function (p) { return [p[0], p[1]]; }) };
    if (o.rect) return { kind: 'rect', cx: o.rect[0] + o.rect[2] / 2, cy: o.rect[1] + o.rect[3] / 2, w: o.rect[2], h: o.rect[3], rot: o.rot || 0 };
    return null;
  }
  function storeOf(s) { // editable shape -> part-areas.json entry
    if (s.kind === 'poly') return { poly: s.pts.map(function (p) { return [q2(p[0]), q2(p[1])]; }) };
    var o = { rect: [q2(s.cx - s.w / 2), q2(s.cy - s.h / 2), q2(s.w), q2(s.h)] }, r = ((Math.round(s.rot) % 180) + 180) % 180;
    if (r) o.rot = r;
    return o;
  }
  function shapePts(s) {
    if (s.kind === 'poly') return s.pts;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (k) { var p = rot2([k[0] * s.w / 2, k[1] * s.h / 2], s.rot); return [s.cx + p[0], s.cy + p[1]]; });
  }
  function rectFrom(a, b, rot) { // the rectangle with corners a and b, its sides turned by rot
    var u = rot2([b[0] - a[0], b[1] - a[1]], -rot), c = rot2([u[0] / 2, u[1] / 2], rot);
    return { kind: 'rect', cx: a[0] + c[0], cy: a[1] + c[1], w: Math.abs(u[0]), h: Math.abs(u[1]), rot: rot };
  }
  function segDist(p, a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / L)) : 0;
    return Math.hypot(a[0] + t * dx - p.x, a[1] + t * dy - p.y);
  }
  // component values as numbers, so a search for 100n also finds 0.1u, 100nF and 0.1µF, and 4k7 finds 4.7k.
  // Understands SI prefixes (p n u µ m k M G, and R for ohms), the 4k7 / 2R2 / 1n5 style, and an optional unit.
  var PREFIX = { p: 1e-12, n: 1e-9, u: 1e-6, '\u00b5': 1e-6, '\u03bc': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, meg: 1e6, MEG: 1e6, G: 1e9, R: 1, r: 1, '\u03a9': 1 };
  var VALUE = /^(\d+)(?:[.,](\d+))?\s*(meg|MEG|[pnu\u00b5\u03bcmkKMGRr\u03a9])?(\d*)\s*(F|H|V|A|Hz|\u03a9|[Oo]hms?|[Rr])?$/; // a trailing R is ohms, as Altium writes them (10 kR)
  function parseValue(text) {
    var s = String(text || '').trim(), m = VALUE.exec(s) || VALUE.exec(s.split(/[\s\/]+/)[0]);
    if (!m || (m[2] && m[4])) return null;
    var num = parseFloat(m[1] + '.' + (m[2] || m[4] || '0')), pre = m[3] ? PREFIX[m[3]] : 1;
    var unit = m[5] ? m[5].replace(/^([Oo]hms?|[Rr])$/, '\u03a9') : (m[3] === 'R' || m[3] === 'r' || m[3] === '\u03a9' ? '\u03a9' : '');
    return { v: num * pre, unit: unit };
  }
  // Values of resistors, capacitors and inductors are all written one way: number, space, prefix, unit.
  // "270 R", "10k", "47" on a resistor -> "270 Ω", "10 kΩ", "47 Ω"; "100n", "2.2u", "1µF" on a capacitor -> "100 nF",
  // "2.2 µF", "1 µF"; "6.8u" on an inductor -> "6.8 µH". The number and prefix stay as written (0.1 µF isn't made 100 nF).
  // A value that already has its unit (or ends in R for ohms) is tidied on any part; a bare one only on R, C or L
  // parts, and on a capacitor or inductor only with a prefix, since a bare "47" there could mean pF.
  var NICE = /^(\d+(?:[.,]\d+)?)\s*(meg|MEG|[pnu\u00b5\u03bcmkKMG])?\s*(R|\u03a9|[Oo]hms?|F|H)?$/;
  // A prefix standing in for the decimal point is written out on R, C and L: "1k3" -> "1.3 kΩ", "4R7" -> "4.7 Ω".
  var UNIT_OF = { R: '\u03a9', C: 'F', L: 'H' };
  function niceValue(v, ref) {
    var s = String(v || '').trim(), mid = /^[RCL]\d/.test(ref || '') && /^(\d+)([pnu\u00b5\u03bcmkKMRr])(\d+)$/.exec(s);
    if (mid) s = mid[1] + '.' + mid[3] + mid[2].replace('r', 'R');
    var m = NICE.exec(s);
    if (!m) return v || '';
    var kind = (/^([RCL])\d/.exec(ref || '') || [])[1], pre = m[2] || '', unit;
    if (m[3]) unit = /^[FH]$/.test(m[3]) ? m[3] : '\u03a9';
    else if (kind === 'R' || (kind && pre && /^[pnu\u00b5\u03bcm]$/.test(pre))) unit = UNIT_OF[kind];
    else return v || '';
    pre = pre === 'K' ? 'k' : /^meg$/i.test(pre) ? 'M' : (pre === 'u' || pre === '\u03bc') ? '\u00b5' : pre;
    return m[1] + ' ' + pre + unit;
  }
  function sameValue(a, b) { return Math.abs(a.v - b.v) <= 1e-6 * Math.max(Math.abs(a.v), Math.abs(b.v)) && (!a.unit || !b.unit || a.unit === b.unit); }
  function pathD(pts) { return 'M' + pts.map(function (p) { return p[0] + ' ' + p[1]; }).join('L') + 'Z'; }
  function natural(a, b) { return a.localeCompare(b, undefined, { numeric: true }); }
  function isDark() {
    if (window.siteIsDark) return window.siteIsDark();
    var s = document.documentElement.getAttribute('data-scheme');
    return s ? s === 'dark' : !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  }

  // ---------------------------------------------------------------- Pane: one zoomable SVG
  function Pane(viewer, kind) {
    this.v = viewer; this.kind = kind;
    this.svg = el('svg', { 'class': 'dv-svg dv-' + kind, role: 'img' });
    this.defs = el('defs', null, this.svg);
    this.content = el('g', null, this.svg);
    this.overlay = el('g', { 'class': 'dv-overlay' }, this.svg);
    this.dimMask = el('mask', { id: viewer.uid + '-' + kind + '-dim', maskUnits: 'userSpaceOnUse' }, this.defs);
  }
  Pane.prototype.setSize = function (W, H, view, home) {
    this.W = W; this.H = H;
    this.home = home ? this.clamp(Object.assign({}, home), { x: 0, y: 0, w: W, h: H }) : { x: 0, y: 0, w: W, h: H };
    this.view = this.clamp(Object.assign({}, view || this.home));
    this.target = Object.assign({}, this.view);
    this.apply();
  };
  // keep a view inside a box: by default the fitted view, so Fit is as far out as it goes and you can't drag off it
  Pane.prototype.clamp = function (v, box) {
    var W = this.W, H = this.H, B = box || this.home || { x: 0, y: 0, w: W, h: H };
    v.w = Math.min(B.w, Math.max(W / 30, v.w)); v.h = v.w * H / W;
    v.x = Math.min(Math.max(v.x, B.x), B.x + B.w - v.w); v.y = Math.min(Math.max(v.y, B.y), B.y + B.h - v.h);
    return v;
  };
  Pane.prototype.zoomed = function () { return this.view.w < this.home.w * 0.995; };
  Pane.prototype.zoomFactor = function () { return this.home.w / this.view.w; };
  Pane.prototype.apply = function () {
    var v = this.view;
    this.svg.setAttribute('viewBox', v.x + ' ' + v.y + ' ' + v.w + ' ' + v.h);
    this.svg.style.touchAction = this.zoomed() ? 'none' : 'pan-y'; // one finger scrolls the page until zoomed in
    this.v.viewChanged(this);
  };
  Pane.prototype.jump = function (v) { this.clamp(v); this.view = Object.assign({}, v); this.target = Object.assign({}, v); this.apply(); };
  Pane.prototype.animateTo = function (v) {
    var self = this;
    this.target = this.clamp(v);
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) { this.view = Object.assign({}, this.target); this.apply(); return; }
    if (this.anim) return;
    var step = function () {
      var a = self.view, b = self.target, done = true;
      ['x', 'y', 'w', 'h'].forEach(function (k) {
        var d = b[k] - a[k];
        if (Math.abs(d) > self.W * 0.0005) { a[k] += d * 0.3; done = false; } else a[k] = b[k];
      });
      self.apply();
      self.anim = done ? null : requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  };
  Pane.prototype.zoomAt = function (factor, cx, cy) {
    var t = this.target, nw = Math.min(this.home.w, Math.max(this.W / 30, t.w * factor)), k = nw / t.w;
    this.animateTo({ x: cx - (cx - t.x) * k, y: cy - (cy - t.y) * k, w: nw, h: nw * this.H / this.W });
  };
  Pane.prototype.reset = function () { this.animateTo(Object.assign({}, this.home)); };
  Pane.prototype.panTo = function (bb) { // bring a box into view without changing the zoom
    var t = this.target, m = t.w * 0.08;
    if (bb.x >= t.x + m && bb.x + bb.w <= t.x + t.w - m && bb.y >= t.y + m && bb.y + bb.h <= t.y + t.h - m) return;
    this.animateTo({ x: bb.x + bb.w / 2 - t.w / 2, y: bb.y + bb.h / 2 - t.h / 2, w: t.w, h: t.h });
  };
  // where the view is drawn inside the svg element: it keeps its proportions and is centred (preserveAspectRatio meet)
  Pane.prototype.fitBox = function () {
    var b = this.svg.getBoundingClientRect(), v = this.view, k = Math.min(b.width / v.w, b.height / v.h) || 1;
    return { left: b.left + (b.width - v.w * k) / 2, top: b.top + (b.height - v.h * k) / 2, k: k };
  };
  Pane.prototype.toLocal = function (cx, cy) {
    var f = this.fitBox(), v = this.view;
    return { x: v.x + (cx - f.left) / f.k, y: v.y + (cy - f.top) / f.k };
  };
  Pane.prototype.toClient = function (q) { var f = this.fitBox(), v = this.view; return [f.left + (q[0] - v.x) * f.k, f.top + (q[1] - v.y) * f.k]; };
  Pane.prototype.pxPerUnit = function () { return this.fitBox().k; };

  // ---------------------------------------------------------------- Viewer
  function Viewer(root) {
    this.root = root;
    this.base = (root.getAttribute('data-src') || '').replace(/\/?$/, '/');
    var views = root.getAttribute('data-views');
    this.views = views ? views.split(/[\s,]+/) : null;
    try { this.extraFacts = JSON.parse(root.getAttribute('data-facts') || '[]'); } catch (e) { this.extraFacts = []; }
    this.uid = 'dv' + (++count);
    this.tab = 'board'; this.side = 'top'; this.sheet = null;
    this.selected = null; this.hover = null;
    this.edit = /[?&]edit\b/.test(location.search) || root.hasAttribute('data-edit');
    root.designViewer = this;
    root.classList.add('dv');
    this.status = h('p', 'dv-status', root, 'Loading design…');
    this.load();
  }
  // badges and labels keep the same size on screen, so redraw the overlay (once per frame) when the view moves
  Viewer.prototype.viewChanged = function (pane) {
    var self = this;
    if (this._ovr || pane !== this.pane() || !this.items) return;
    this._ovr = requestAnimationFrame(function () { self._ovr = null; self.renderOverlay(); });
  };
  Viewer.prototype.allows = function (tab) { return !this.views || this.views.indexOf(tab) >= 0; };

  Viewer.prototype.load = function () {
    var self = this, b = this.base;
    var wantBoard = this.allows('board') || this.allows('layers'), wantSch = this.allows('schematic');
    Promise.all([wantBoard ? getJSON(b + 'board/layers.json') : null, wantBoard ? getJSON(b + 'board/parts.json') : null,
      wantSch ? getJSON(b + 'schematic/sheets.json') : null, getJSON(b + 'blocks.json'),
      wantBoard ? getJSON(b + 'part-areas.json') : null])
      .then(function (r) {
        self.cfg = r[0]; self.boardParts = Array.isArray(r[1]) ? r[1] : [];
        var sh = r[2];
        self.sheets = Array.isArray(sh) ? sh : (sh && sh.sheets) || [];
        self.rootSheet = (sh && sh.root) || (self.sheets[0] && self.sheets[0].id);
        self.blocks = Array.isArray(r[3]) ? r[3] : [];
        self.areas = r[4] && typeof r[4] === 'object' && !Array.isArray(r[4]) ? r[4] : {};
        if (!self.cfg && !self.sheets.length) throw new Error('no board/layers.json or schematic/sheets.json found');
        return self.cfg ? Promise.all(self.cfg.layers.map(function (L) { return getText(b + 'board/' + L.file); })) : [];
      })
      .then(function (texts) { self.build(texts); })
      .catch(function (err) {
        self.status.textContent = 'Could not load the design: ' + err.message + '. ' +
          (location.protocol === 'file:' ? 'Open the page through a web server, e.g. "python3 -m http.server".' : '');
      });
  };
  Viewer.prototype.sheetById = function (id) { return this.sheets.filter(function (s) { return s.id === id; })[0]; };

  Viewer.prototype.build = function (boardTexts) {
    var self = this;
    this.status.remove();
    if (this.cfg) this.buildBoard(boardTexts);
    if (this.sheets.length) { this.sch = new Pane(this, 'sch'); this.sheet = this.sheetById(this.rootSheet) || this.sheets[0]; }
    this.tab = this.cfg && this.allows('board') ? 'board' : this.cfg && this.allows('layers') ? 'layers' : 'schematic';
    this.buildParts();
    this.buildItems();
    this.buildUI();
    var redraw = function () { if (self.tab === 'schematic') self.showSheet(self.sheet, true); };
    document.addEventListener('themechange', redraw);
    if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw);
    this.render();
    var go = function () {
      var id = decodeURIComponent(location.hash.slice(1));
      var it = self.items.filter(function (x) { return x.id === id && x.block; })[0];
      if (it) { self.select(it, true); self.root.scrollIntoView({ block: 'start' }); }
    };
    go();
    window.addEventListener('hashchange', go);
  };

  // ---- parts: one record per reference, joining the board and the schematic ----
  Viewer.prototype.buildParts = function () {
    var self = this, refs = this.refs = {};
    var get = function (ref) { return refs[ref] || (refs[ref] = { ref: ref, value: '', pkg: '', mfr: '', board: null, sch: [] }); };
    this.boardParts.forEach(function (p) {
      var r = get(p.ref); r.board = p; r.value = niceValue(p.value, p.ref); r.pkg = p.package || ''; r.mfr = p.mfr || '';
    });
    this.sheets.forEach(function (s) {
      (s.parts || []).forEach(function (p) {
        var r = get(p.ref);
        p._dot = p.dot || [p.rect[0] + p.rect[2] / 2, p.rect[1] + p.rect[3] / 2];
        r.sch.push({ sheet: s.id, rect: p.rect, dot: p._dot });
        if (p.value) r.value = niceValue(p.value, p.ref); // the schematic's Value field wins: position files often hold the footprint there
        r.pkg = r.pkg || p.footprint || '';
        if (p.mfr) r.mfr = p.mfr;
        if (p.dnp) r.dnp = true;
      });
    });
    this.refList = Object.keys(refs).sort(natural).map(function (k) { return refs[k]; });
    this.partItems = {};
  };
  // A part on the board, in board coordinates (micrometres) as seen from the current side: its dot, and the hidden
  // area that picks it up on hover. The area is estimated from the position file unless one is drawn in part-areas.json.
  Viewer.prototype.partGeom = function (q) {
    if (!q._g) {
      var X = function (x) { return x * 1000 - this.bx0; }.bind(this), Y = function (y) { return this.by1 - y * 1000; }.bind(this);
      var sh = shapeOf(this.areas[q.ref]), mpts = sh && shapePts(sh);
      if (mpts && mpts.length > 2) {
        var a = mpts.map(function (p) { return [p[0] * 1000, p[1] * 1000]; });
        q._g = { area: a, dot: centroid(a), manual: true };
      } else {
        var b = q.box || [q.x - 1.25, q.y - 1.25, q.x + 1.25, q.y + 1.25];
        q._g = { area: q.poly ? q.poly.map(function (p) { return [X(p[0]), Y(p[1])]; }) // a part placed at an angle
          : [[X(b[0]), Y(b[3])], [X(b[2]), Y(b[3])], [X(b[2]), Y(b[1])], [X(b[0]), Y(b[1])]],
          dot: q.dot ? [X(q.dot[0]), Y(q.dot[1])] : [X(q.x), Y(q.y)], manual: false };
      }
    }
    var g = q._g, W = this.board.W, mir = this.side === 'bottom';
    var f = function (p) { return mir ? [W - p[0], p[1]] : p; };
    return { ref: q.ref, side: q.side, dot: f(g.dot), area: g.area.map(f), manual: g.manual };
  };
  // dots in the current view: parts on this board side, or on this schematic sheet. other: the other board side.
  Viewer.prototype.dotsHere = function (other) {
    var self = this;
    if (this.tab === 'schematic') {
      return ((this.sheet && this.sheet.parts) || []).map(function (p) { return { ref: p.ref, dot: p._dot, area: rectPts(p.rect) }; });
    }
    if (!this.board) return [];
    return this.boardParts.filter(function (q) { return (q.side === self.side) !== !!other; })
      .map(function (q) { return self.partGeom(q); });
  };
  Viewer.prototype.dotOf = function (ref) {
    var r = this.refs[ref]; if (!r) return null;
    if (this.tab === 'schematic') {
      var sid = (this.sheet || {}).id, s = r.sch.filter(function (x) { return x.sheet === sid; })[0];
      return s ? s.dot : null;
    }
    return r.board && this.board && r.board.side === this.side ? this.partGeom(r.board).dot : null;
  };
  Viewer.prototype.partItem = function (ref) {
    var r = this.refs[ref]; if (!r) return null;
    return this.partItems[ref] || (this.partItems[ref] = { id: 'part-' + ref, kind: 'part', ref: ref, title: ref, part: r,
      parts: [ref], board: [], sch: r.sch.map(function (s) { return { sheet: s.sheet, pts: rectPts(s.rect), kind: 'part' }; }) });
  };
  // references on a sheet and every sheet below it
  Viewer.prototype.refsUnder = function (sheetId) {
    var self = this, out = [], seen = {};
    var walk = function (id) {
      if (seen[id]) return; seen[id] = 1;
      var s = self.sheetById(id); if (!s) return;
      (s.parts || []).forEach(function (p) { if (out.indexOf(p.ref) < 0) out.push(p.ref); });
      (s.children || []).forEach(function (c) { walk(c.id); });
    };
    walk(sheetId);
    return out;
  };

  // ---- items: blocks from blocks.json, plus sheet symbols and groups that have no block ----
  Viewer.prototype.buildItems = function () {
    var self = this, used = {};
    var findChild = function (id) {
      for (var i = 0; i < self.sheets.length; i++) {
        var c = (self.sheets[i].children || []).filter(function (x) { return x.id === id; })[0];
        if (c) return { parent: self.sheets[i], child: c };
      }
      return null;
    };
    var findGroup = function (sheetId, title) {
      var s = self.sheetById(sheetId); if (!s) return null;
      var t = String(title).toLowerCase();
      var g = (s.groups || []).filter(function (x) { return x.title.toLowerCase().indexOf(t) === 0; })[0];
      return g ? { sheet: s, group: g } : null;
    };
    var partsIn = function (sheetId, rect) {
      var s = self.sheetById(sheetId); if (!s) return [];
      return (s.parts || []).filter(function (p) {
        var cx = p._dot[0], cy = p._dot[1];
        return cx >= rect[0] && cx <= rect[0] + rect[2] && cy >= rect[1] && cy <= rect[1] + rect[3];
      }).map(function (p) { return p.ref; });
    };
    var addParts = function (it, refs) { refs.forEach(function (r) { if (it.parts.indexOf(r) < 0) it.parts.push(r); }); };
    var count = 0;
    this.items = this.blocks.map(function (b) {
      var listed = b.list !== false; // "list": false: no chip or number, e.g. a write-up for one dashed area
      var it = { id: b.id, title: b.title || b.id, text: b.text, link: b.link, block: true, numbered: listed, n: listed ? ++count : 0, board: [], sch: [], parts: [] };
      var list = b.board || (b.rect || b.poly ? [{ side: b.side, rect: b.rect, poly: b.poly }] : []);
      list.forEach(function (s) { var pts = s.poly || (s.rect && rectPts(s.rect)); if (pts) it.board.push({ side: s.side || 'top', pts: pts }); });
      (b.schematic || []).forEach(function (s) {
        if (s.group) {
          var g = findGroup(s.sheet, s.group);
          if (g) { it.sch.push({ sheet: g.sheet.id, pts: rectPts(g.group.rect), kind: 'group' }); used['g:' + g.sheet.id + ':' + g.group.title] = 1; addParts(it, partsIn(g.sheet.id, g.group.rect)); }
        } else if (s.rect || s.poly) {
          it.sch.push({ sheet: s.sheet || self.rootSheet, pts: s.poly || rectPts(s.rect), kind: 'shape' });
        } else if (s.sheet) {
          var c = findChild(s.sheet);
          if (c) { it.sch.push({ sheet: c.parent.id, pts: rectPts(c.child.rect), kind: 'sheet', name: c.child.name }); used['c:' + s.sheet] = 1; }
          if (self.sheetById(s.sheet)) { it.opens = s.sheet; addParts(it, self.refsUnder(s.sheet)); }
        }
      });
      if (b.parts) addParts(it, b.parts);
      return it;
    });
    this.sheets.forEach(function (s) {
      (s.children || []).forEach(function (c) {
        if (used['c:' + c.id]) return;
        self.items.push({ id: 'sheet-' + c.id, title: c.name || c.id, auto: true, board: [], opens: c.id,
          sch: [{ sheet: s.id, pts: rectPts(c.rect), kind: 'sheet' }], parts: self.refsUnder(c.id) });
      });
      (s.groups || []).forEach(function (g) {
        if (used['g:' + s.id + ':' + g.title]) return;
        self.items.push({ id: 'group-' + s.id + '-' + g.title, title: g.title, text: g.text, auto: true, board: [],
          sch: [{ sheet: s.id, pts: rectPts(g.rect), kind: 'group' }], parts: partsIn(s.id, g.rect) });
      });
    });
    this.numbered = this.items.filter(function (x) { return x.numbered; });
  };

  // shapes of an item in the current view, in pane coordinates. opts.ghost: the other board side instead.
  // opts.manualOnly: on the board, only hand-drawn block areas (not the areas of the block's parts).
  Viewer.prototype.shapesFor = function (it, opts) {
    opts = opts || {};
    var self = this, tab = opts.tab || this.tab, out = [];
    if (tab === 'schematic') {
      var sid = (opts.sheet || this.sheet || {}).id;
      it.sch.forEach(function (s) { if (s.sheet === sid) out.push({ pts: s.pts, kind: s.kind, name: s.name }); });
      return out;
    }
    if (!this.board) return out;
    var side = this.side, W = this.board.W, ghost = opts.ghost, want = function (sd) { var m = sd === 'both' || sd === side; return ghost ? !m : m; };
    it.board.forEach(function (s) {
      if (!want(s.side)) return;
      out.push({ kind: 'board', side: s.side, pts: s.pts.map(function (p) { var x = p[0] * 1000; return [side === 'bottom' ? W - x : x, p[1] * 1000]; }) });
    });
    if (!opts.manualOnly) (it.parts || []).forEach(function (ref) {
      var p = self.refs[ref] && self.refs[ref].board;
      if (p && want(p.side)) out.push({ kind: 'part', side: p.side, ref: ref, pts: self.partGeom(p).area });
    });
    return out;
  };
  // For a sheet that's in the data but has no drawing on this page (a top-level schematic with only its blocks shown):
  // the drawn sheet above it, and the block or sheet symbol there that stands for it. null when the sheet has its own drawing.
  Viewer.prototype.symbolOf = function (id) {
    var s = this.sheetById(id), last = null;
    if (!s || s.file) return null;
    for (var guard = 0; s && !s.file && guard < 20; guard++) { last = s.id; s = this.parentOf(s.id); }
    var item = s && this.items.filter(function (x) { return x.opens === last; })[0];
    return item ? { sheet: s, item: item } : null;
  };
  Viewer.prototype.sheetName = function (id) { // what to call a sheet: its block's title when only the block is shown
    var up = this.symbolOf(id), s = this.sheetById(id);
    return up ? up.item.title : (s && s.title) || id;
  };
  Viewer.prototype.where = function (it) {
    var w = [], self = this, onSide = { top: 0, bottom: 0 };
    it.board.forEach(function (b) { if (b.side === 'both') { onSide.top++; onSide.bottom++; } else onSide[b.side]++; });
    (it.parts || []).forEach(function (r) { var b = self.refs[r] && self.refs[r].board; if (b) onSide[b.side]++; });
    if (this.board && (this.allows('board') || this.allows('layers'))) ['top', 'bottom'].forEach(function (s) {
      if (onSide[s]) w.push({ tab: 'board', side: s, label: 'Board, ' + s });
    });
    var seen = {};
    if (it.kind === 'part') { // a part: its sheet, and the dashed area it sits in, which the link zooms to (no area: the whole sheet)
      it.part.sch.forEach(function (s) {
        if (seen[s.sheet] || !self.sch) return; seen[s.sheet] = 1;
        var up = self.symbolOf(s.sheet);
        if (up) { w.push({ tab: 'schematic', sheet: up.sheet, block: up.item, label: 'Schematic, ' + self.sheetName(s.sheet) }); return; }
        var sh = self.sheetById(s.sheet), g = ((sh && sh.groups) || []).filter(function (g) {
          var R = g.rect; return s.dot[0] >= R[0] && s.dot[0] <= R[0] + R[2] && s.dot[1] >= R[1] && s.dot[1] <= R[1] + R[3];
        })[0];
        w.push({ tab: 'schematic', sheet: sh, frame: g ? g.rect : null, label: 'Schematic, ' + ((sh && sh.title) || s.sheet) + (g ? ' · ' + g.title : '') });
      });
    } else it.sch.forEach(function (s) {
      if (seen[s.sheet] || !self.sch) return; seen[s.sheet] = 1;
      var sh = self.sheetById(s.sheet);
      w.push({ tab: 'schematic', sheet: sh, label: 'Schematic, ' + ((sh && sh.title) || s.sheet) });
    });
    var o = it.opens && this.sheetById(it.opens);
    if (o && o.file && this.sch) w.push({ tab: 'schematic', sheet: o, label: 'Open sheet ↘', open: true });
    return w;
  };
  Viewer.prototype.isHere = function (w) {
    return w.tab === 'board' ? (this.tab !== 'schematic' && this.side === w.side) : !w.block && (this.tab === 'schematic' && this.sheet === w.sheet);
  };
  // ---------------------------------------------------------------- board
  Viewer.prototype.buildBoard = function (texts) {
    var self = this, cfg = this.cfg, parser = new DOMParser();
    var pane = this.board = new Pane(this, 'board');
    this.layers = cfg.layers.map(function (L, i) {
      var doc = parser.parseFromString(texts[i], 'image/svg+xml').documentElement;
      var vb = (doc.getAttribute('viewBox') || '0 0 0 0').split(/[\s,]+/).map(Number);
      var um = physUm(doc.getAttribute('width')), f = um && vb[2] ? um / vb[2] : 1;
      return { cfg: L, doc: doc, vb: vb, f: f, id: self.uid + '-L' + i,
        x0: vb[0] * f, x1: (vb[0] + vb[2]) * f, y0: vb[1] * f, y1: (vb[1] + vb[3]) * f };
    });
    var outline = this.layers.filter(function (l) { return l.cfg.type === 'outline'; })[0];
    var src = outline ? [outline] : this.layers;
    var mm = function (fn, key) { return fn.apply(null, src.map(function (l) { return l[key]; })); };
    var bx0 = this.bx0 = mm(Math.min, 'x0'), bx1 = mm(Math.max, 'x1'), by1 = this.by1 = mm(Math.max, 'y1'), by0 = mm(Math.min, 'y0');
    var W = bx1 - bx0, H = by1 - by0, defs = pane.defs;
    this.layers.forEach(function (l) {
      var n = document.importNode(l.doc, true);
      n.removeAttribute('width'); n.removeAttribute('height');
      n.setAttribute('x', l.x0 - bx0); n.setAttribute('y', by1 - l.y1);
      n.setAttribute('width', l.x1 - l.x0); n.setAttribute('height', l.y1 - l.y0);
      n.setAttribute('preserveAspectRatio', 'none'); n.setAttribute('overflow', 'visible');
      el('g', { id: l.id }, defs).appendChild(n);
    });
    var full = { x: 0, y: 0, width: W, height: H }, r = (cfg.corner_radius_mm || 0) * 1000, u = this.uid;
    el('rect', Object.assign({ rx: r, ry: r }, full), el('clipPath', { id: u + '-clip' }, defs));
    var mask = function (id) { return el('mask', Object.assign({ id: id, maskUnits: 'userSpaceOnUse' }, full), defs); };
    var holes = mask(u + '-holes');
    el('rect', Object.assign({ fill: '#fff' }, full), holes);
    this.byType('drill').forEach(function (l) { self.use(l, '#000', holes); });
    ['top', 'bottom'].forEach(function (s) {
      var sm = self.find('soldermask', s), open = mask(u + '-open-' + s), cover = mask(u + '-cover-' + s);
      el('rect', Object.assign({ fill: '#fff' }, full), cover);
      if (sm) { self.use(sm, '#fff', open); self.use(sm, '#000', cover); }
    });
    this.coppers().forEach(function (l, i) {
      l.color = LAYER_COLORS[i % LAYER_COLORS.length]; l.on = l.cfg.side === 'top';
      if (l.cfg.negative) { var m = mask(l.id + '-neg'); el('rect', Object.assign({ fill: '#fff' }, full), m); self.use(l, '#000', m); }
    });
    this.silkOn = true;
    pane.setSize(W, H);
  };
  Viewer.prototype.byType = function (t) { return this.layers.filter(function (l) { return l.cfg.type === t; }); };
  Viewer.prototype.find = function (t, s) { return this.layers.filter(function (l) { return l.cfg.type === t && l.cfg.side === s; })[0]; };
  Viewer.prototype.coppers = function () { return this.byType('copper'); };
  Viewer.prototype.use = function (l, color, parent, extra) {
    var u = el('use', Object.assign({ href: '#' + l.id, color: color }, extra || {}), parent);
    u.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#' + l.id);
    return u;
  };

  Viewer.prototype.drawBoard = function () {
    var self = this, pane = this.board, g = pane.content, cfg = this.cfg, s = this.side, W = pane.W, H = pane.H, u = this.uid;
    clear(g);
    var flip = el('g', { transform: s === 'bottom' ? 'translate(' + W + ',0) scale(-1,1)' : null }, g);
    var body = el('g', { 'clip-path': 'url(#' + u + '-clip)', mask: 'url(#' + u + '-holes)' }, flip);
    var full = { x: 0, y: 0, width: W, height: H };
    var cu = this.find('copper', s), silk = this.find('silkscreen', s);
    if (this.tab === 'board') {
      el('rect', Object.assign({ fill: '#4a4632' }, full), body);
      if (cu) this.use(cu, '#d9b56a', body);
      el('rect', Object.assign({ fill: cfg.mask_color || '#1d5a2c', 'fill-opacity': 0.8, mask: 'url(#' + u + '-cover-' + s + ')' }, full), body);
      if (cu) this.use(cu, (FINISH[cfg.finish] || FINISH.gold)[0], body, { mask: 'url(#' + u + '-open-' + s + ')' });
      if (silk) this.use(silk, '#f4f4f0', body, { mask: 'url(#' + u + '-cover-' + s + ')' });
    } else {
      el('rect', Object.assign({ fill: '#17181a' }, full), body);
      var list = this.coppers().slice();
      if (s === 'top') list.reverse();
      list.forEach(function (l) {
        if (!l.on) return;
        if (l.cfg.negative) el('rect', Object.assign({ fill: l.color, opacity: 0.85, mask: 'url(#' + l.id + '-neg)' }, full), body);
        else self.use(l, l.color, body, { opacity: 0.85 });
      });
      if (silk && this.silkOn) this.use(silk, '#f4f4f0', body);
    }
    var r = (cfg.corner_radius_mm || 0) * 1000;
    el('rect', Object.assign({ rx: r, ry: r, fill: 'none', 'class': 'dv-edge', 'vector-effect': 'non-scaling-stroke' }, full), flip);
    pane.svg.setAttribute('aria-label', (cfg.name || 'Board') + ', ' + s + ' side, ' + (this.tab === 'board' ? 'board render' : 'copper layers'));
  };

  // ---------------------------------------------------------------- schematic
  Viewer.prototype.showSheet = function (sheet, keepView) {
    var self = this, pane = this.sch, up = this.sheet && this.isAbove(sheet, this.sheet);
    if (this.sheet && this.sheet !== sheet && pane.W) this.sheet._view = Object.assign({}, pane.view);
    this.sheet = sheet;
    var dark = isDark(), file = (dark && sheet.file_dark) || sheet.file, key = sheet.id + (dark ? ':d' : ':l');
    var page = sheet.page_mm || [297, 210], home = null;
    if (sheet.fit) { // the drawn area (plus room above sheet symbols for their number badges), widened to the page's proportions
      var f = sheet.fit.slice(), aspect = page[0] / page[1];
      if ((sheet.children || []).length) {
        // a badge reaches about 28 screen px above its sheet symbol and the fit has 6 mm of margin, so the room
        // it needs in mm depends on the viewer's width; it goes above and below, so the drawing stays centred
        var px = (this.stage || pane.svg).getBoundingClientRect().width || 600;
        var room = Math.max(0, 40 * Math.max(f[2], f[3] * aspect) / px - 6);
        f[1] -= room; f[3] += 2 * room;
      }
      var w = Math.max(f[2], f[3] * aspect);
      home = { x: f[0] + f[2] / 2 - w / 2, y: f[1] + f[3] / 2 - w * page[1] / page[0] / 2, w: w, h: w * page[1] / page[0] };
    }
    var gen = pane._gen = (pane._gen || 0) + 1;
    pane.setSize(page[0], page[1], keepView && pane._sheet === sheet ? pane.view : up ? sheet._view : null, home);
    pane._sheet = sheet;
    if (this.stage && this.tab === 'schematic') this.stage.style.aspectRatio = page[0] + ' / ' + page[1];
    clear(pane.content);
    el('rect', { x: 0, y: 0, width: page[0], height: page[1], 'class': 'dv-paper' }, pane.content);
    pane.svg.setAttribute('aria-label', 'Schematic sheet: ' + (sheet.title || sheet.id));
    this.renderCrumbs();
    this.renderOverlay();
    if (!file) return;
    this.sheetCache = this.sheetCache || {};
    var p = this.sheetCache[key] || (this.sheetCache[key] = getText(this.base + 'schematic/' + file));
    p.then(function (text) {
      if (gen !== pane._gen || self.tab !== 'schematic') return;
      var doc = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
      var n = document.importNode(doc, true);
      var vb = (doc.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
      if (vb.length !== 4) vb = [0, 0, parseFloat(doc.getAttribute('width')), parseFloat(doc.getAttribute('height'))];
      n.removeAttribute('width'); n.removeAttribute('height');
      n.setAttribute('x', 0); n.setAttribute('y', 0); n.setAttribute('width', page[0]); n.setAttribute('height', page[1]);
      n.setAttribute('viewBox', vb.join(' ')); n.setAttribute('preserveAspectRatio', 'none');
      pane.content.appendChild(n);
    }).catch(function () {});
  };
  Viewer.prototype.parentOf = function (id) {
    return this.sheets.filter(function (p) { return (p.children || []).some(function (x) { return x.id === id; }); })[0];
  };
  Viewer.prototype.isAbove = function (a, b) { // is sheet a somewhere above sheet b?
    for (var s = b && this.parentOf(b.id), guard = 0; s && guard < 20; s = this.parentOf(s.id), guard++) if (s === a) return true;
    return false;
  };
  Viewer.prototype.renderCrumbs = function () {
    var self = this, c = this.crumbs; if (!c) return;
    clear(c);
    var chain = [], s = this.sheet;
    while (s && chain.length < 12) { chain.unshift(s); s = this.parentOf(s.id); }
    chain.forEach(function (sh, i) {
      if (i) h('span', 'dv-crumb-sep', c, '/');
      if (i === chain.length - 1) h('span', 'dv-crumb is-current', c, sh.title || sh.id);
      else btn(c, 'dv-crumb', sh.title || sh.id).addEventListener('click', function () { self.moveTo(sh); });
    });
  };
  Viewer.prototype.openSheet = function (id) {
    var s = this.sheetById(id);
    if (!s || !s.file) { this.flash('That sheet isn\'t included on this page.'); return; }
    this.moveTo(s);
  };
  // Moving between sheets (double-click, Backspace, the breadcrumb, "Open sheet") drops what was selected, since it's
  // usually not on the new sheet; a block picked from the chips stays, with its text under the viewer.
  Viewer.prototype.moveTo = function (s) {
    if (this.selected && !this.pinned) this.select(null);
    this.tab = 'schematic'; this.syncUI(); this.showSheet(s); this.renderBlocks();
  };
  Viewer.prototype.goUp = function () {
    var p = this.tab === 'schematic' && this.sheet && this.parentOf(this.sheet.id);
    if (p) this.moveTo(p);
    return !!p;
  };

  // ---------------------------------------------------------------- UI
  Viewer.prototype.buildUI = function () {
    var self = this, root = this.root;
    this._syncs = [];
    if (this.cfg) this.buildFacts(); else this.buildSchFacts();
    var bar = h('div', 'dv-bar', root);
    var seg = function (label, opts, get, set, cls) {
      var g = h('div', 'dv-seg' + (cls ? ' ' + cls : ''), bar); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
      var bs = opts.map(function (o) { var b = btn(g, null, o[1]); b.addEventListener('click', function () { set(o[0]); }); return [o[0], b]; });
      self._syncs.push(function () { bs.forEach(function (x) { x[1].setAttribute('aria-pressed', String(get() === x[0])); }); });
      return g;
    };
    var tabs = [];
    if (this.cfg && this.allows('board')) tabs.push(['board', 'Board']);
    if (this.cfg && this.allows('layers')) tabs.push(['layers', 'Layers']);
    if (this.sheets.length && this.allows('schematic')) tabs.push(['schematic', 'Schematic']);
    if (tabs.length) seg('View', tabs, function () { return self.tab; }, function (v) { self.setTab(v); }, 'dv-tabs');
    if (this.cfg) this.sideSeg = seg('Board side', [['top', 'Top'], ['bottom', 'Bottom']], function () { return self.side; },
      function (v) { self.side = v; self.render(); });
    var z = h('div', 'dv-seg dv-zoom', bar);
    [['−', 'Zoom out', 1.25], ['+', 'Zoom in', 0.8], ['Fit', 'Fit to view', 0]].forEach(function (o) {
      btn(z, null, o[0], o[1]).addEventListener('click', function () {
        var p = self.pane(), t = p.target;
        if (!o[2]) p.reset(); else p.zoomAt(o[2], t.x + t.w / 2, t.y + t.h / 2);
      });
    });
    if (this.cfg) {
      this.layerBox = h('div', 'dv-layers', root);
      this.coppers().forEach(function (l) { self.toggle(l.cfg.label, l.color, l.on, function (v) { l.on = v; self.render(); }); });
      this.toggle('Silkscreen', '#f4f4f0', true, function (v) { self.silkOn = v; self.render(); });
    }
    if (this.refList.length) this.buildSearch();
    if (this.sheets.length) { this.crumbs = h('nav', 'dv-crumbs', root); this.crumbs.setAttribute('aria-label', 'Schematic sheets'); }
    this.stage = h('div', 'dv-stage', root);
    if (this.board) { this.stage.appendChild(this.board.svg); this.bindPointer(this.board); }
    if (this.sch) { this.stage.appendChild(this.sch.svg); this.bindPointer(this.sch); }
    this.tip = h('div', 'dv-tip', this.stage); this.tip.hidden = true;
    this.card = h('div', 'dv-card', this.stage); this.card.hidden = true;
    this.card.setAttribute('role', 'dialog'); this.card.setAttribute('aria-live', 'polite');
    this.toast = h('div', 'dv-toast', this.stage); this.toast.hidden = true;
    this.hint = h('p', 'dv-hint', root);
    this.blockBox = h('div', 'dv-blocks', root);
    this.info = h('div', 'dv-info', root); this.info.setAttribute('aria-live', 'polite');
    this.buildEdit();
    root.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !e.target.closest('.dv-search')) { if (self.draft) self.cancelDraft(); else self.select(null); }
    });
    this.stage.addEventListener('pointerenter', function () { self.pointerIn = true; });
    this.stage.addEventListener('pointerleave', function () { self.pointerIn = false; });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Backspace' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      var t = e.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (typing || !(self.pointerIn || root.contains(document.activeElement))) return;
      if (self.goUp()) e.preventDefault();
    });
    if (window.ResizeObserver) new ResizeObserver(function () { self.renderOverlay(); }).observe(this.stage);
  };
  // facts written in the project's front matter (design_facts), after the measured ones; **…** is shown bold
  Viewer.prototype.addExtraFacts = function (facts) {
    (this.extraFacts || []).forEach(function (text) {
      var li = h('li', null, facts);
      String(text).split('**').forEach(function (bit, i) {
        if (!bit) return;
        if (i % 2) h('b', null, li, bit); else li.appendChild(document.createTextNode(bit));
      });
    });
  };
  // facts for a project with only a schematic so far
  Viewer.prototype.buildSchFacts = function () {
    var facts = h('ul', 'dv-facts', this.root);
    var n = this.sheets.filter(function (s) { return s.file; }).length || this.sheets.length;
    var parts = this.refList.filter(function (r) { return r.sch.length && !r.dnp; }).length;
    [[n + '', n === 1 ? ' sheet' : ' sheets'], parts ? [parts + '', ' parts'] : null].forEach(function (f) {
      if (!f) return;
      var li = h('li', null, facts); h('b', null, li, f[0]); li.appendChild(document.createTextNode(f[1]));
    });
    this.addExtraFacts(facts);
  };
  Viewer.prototype.buildFacts = function () {
    var c = this.cfg, W = this.board.W / 1000, H = this.board.H / 1000, facts = h('ul', 'dv-facts', this.root);
    [[r1(W) + ' × ' + r1(H), ' mm'], [this.coppers().length + '', ' layers'],
      this.boardParts.length ? [this.boardParts.length + '', ' parts'] : null,
      c.finish_stated ? [(FINISH[c.finish] || FINISH.gold)[1], ' finish'] : null].forEach(function (f) { // only when the build was told it
      if (!f) return;
      var li = h('li', null, facts); h('b', null, li, f[0]); li.appendChild(document.createTextNode(f[1]));
    });
    this.addExtraFacts(facts);
  };

  Viewer.prototype.whereLabel = function (r) {
    var self = this, bits = [];
    if (r.board && this.board) bits.push(r.board.side);
    r.sch.forEach(function (s) { var t = self.sheetName(s.sheet); if (bits.indexOf(t) < 0) bits.push(t); });
    return bits.join(' · ');
  };
  Viewer.prototype.buildSearch = function () {
    var self = this, wrap = this.searchBox = h('div', 'dv-search', this.root), id = this.uid + '-q';
    var lab = h('label', 'dv-sr', wrap, 'Find a part'); lab.htmlFor = id;
    var q = h('input', null, wrap); q.id = id; q.type = 'search'; q.autocomplete = 'off'; q.spellcheck = false;
    q.placeholder = 'Search parts: U15, 100n, part number';
    q.setAttribute('role', 'combobox'); q.setAttribute('aria-expanded', 'false'); q.setAttribute('aria-controls', id + '-list');
    var list = h('ul', 'dv-results', wrap); list.id = id + '-list'; list.setAttribute('role', 'listbox'); list.hidden = true;
    var matches = [], active = -1;
    var close = function () { list.hidden = true; q.setAttribute('aria-expanded', 'false'); };
    var show = function () {
      var t = q.value.trim().toLowerCase();
      clear(list); active = -1;
      if (!t) { close(); return; }
      var refs = self.refList, qv = parseValue(q.value), byRef = function (r) { return r.ref.toLowerCase().indexOf(t) === 0; };
      var byValue = function (r) { var v = qv && parseValue(r.value); return !!v && sameValue(qv, v); };
      matches = refs.filter(byRef)
        .concat(refs.filter(function (r) { return !byRef(r) && byValue(r); }))  // 100n also finds 0.1u, 100nF, 0.1µF
        .concat(refs.filter(function (r) { return !byRef(r) && !byValue(r) && (r.value + ' ' + r.pkg + ' ' + r.mfr).toLowerCase().indexOf(t) >= 0; }))
        .slice(0, 8);
      if (!matches.length) h('li', 'dv-noresult', list, 'No matching part');
      matches.forEach(function (r, i) {
        var li = h('li', null, list); li.setAttribute('role', 'option'); li.id = id + '-o' + i;
        h('b', null, li, r.ref); h('span', null, li, r.value); h('em', null, li, self.whereLabel(r));
        li.addEventListener('mousedown', function (e) { e.preventDefault(); pick(r); });
      });
      list.hidden = false; q.setAttribute('aria-expanded', 'true');
    };
    var pick = function (r) { q.value = r.ref; close(); self.selectPart(r.ref, true); };
    var mark = function () {
      Array.prototype.forEach.call(list.children, function (li, i) { li.classList.toggle('is-active', i === active); });
      if (active >= 0) q.setAttribute('aria-activedescendant', id + '-o' + active); else q.removeAttribute('aria-activedescendant');
    };
    q.addEventListener('input', show);
    q.addEventListener('focus', show);
    q.addEventListener('blur', function () { setTimeout(close, 120); });
    q.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { active = Math.min(matches.length - 1, active + 1); mark(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); mark(); e.preventDefault(); }
      else if (e.key === 'Enter') { var r = matches[active >= 0 ? active : 0]; if (r) pick(r); e.preventDefault(); }
      else if (e.key === 'Escape') { q.value = ''; close(); if (self.selected && self.selected.kind === 'part') self.select(null); }
    });
    this.searchInput = q;
  };

  // select a part and, when asked to, go where it can be seen (board side or schematic sheet), without zooming
  Viewer.prototype.selectPart = function (ref, navigate) {
    var it = this.partItem(ref), r = this.refs[ref]; if (!it) return;
    if (navigate) {
      var onBoard = r.board && this.board && (this.allows('board') || this.allows('layers'));
      var drawn = r.sch.filter(function (s) { return (this.sheetById(s.sheet) || {}).file; }, this), inSch = drawn.length && this.sch;
      if (this.tab === 'schematic' ? (!inSch && onBoard) : (!onBoard && inSch)) this.tab = this.tab === 'schematic' ? (this.allows('board') ? 'board' : 'layers') : 'schematic';
      if (this.tab !== 'schematic' && onBoard) { this.side = r.board.side; this.render(); }
      else if (inSch) {
        var here = r.sch.filter(function (s) { return s.sheet === (this.sheet || {}).id; }, this)[0];
        this.syncUI();
        if (!here) this.showSheet(this.sheetById(drawn[0].sheet)); else this.showSheet(this.sheet, true);
      }
    }
    if (this.searchInput) this.searchInput.value = ref;
    this.select(it, false);
    var sh = this.shapesFor(it);
    if (navigate && sh.length) this.pane().panTo(bbox(sh.map(function (s) { return s.pts; })));
  };

  Viewer.prototype.toggle = function (label, color, on, cb) {
    var lab = h('label', 'dv-toggle', this.layerBox);
    var input = h('input', null, lab); input.type = 'checkbox'; input.checked = on;
    var sw = h('span', 'dv-swatch', lab); sw.style.background = color;
    h('span', null, lab, label);
    input.addEventListener('change', function () { cb(input.checked); });
  };

  Viewer.prototype.pane = function () { return this.tab === 'schematic' ? this.sch : this.board; };
  Viewer.prototype.setTab = function (t) { if (t === this.tab) return; this.tab = t; this.cancelDraft(); this.hover = null; this.render(); };
  Viewer.prototype.syncUI = function () {
    this._syncs.forEach(function (f) { f(); });
    var sch = this.tab === 'schematic';
    if (this.sideSeg) this.sideSeg.hidden = sch;
    if (this.layerBox) this.layerBox.hidden = this.tab !== 'layers';
    if (this.crumbs) this.crumbs.hidden = !sch;
    if (this.board) this.board.svg.style.display = sch ? 'none' : '';
    if (this.sch) this.sch.svg.style.display = sch ? '' : 'none';
    var p = this.pane();
    this.stage.style.aspectRatio = p.W + ' / ' + p.H;
    this.stage.classList.toggle('is-sch', sch);
    this.hint.textContent = (sch ? 'Hover or tap a part, a sheet or an area. Double-click a sheet to open it, anywhere else to go back up. '
      : 'Hover or tap a part to see what it is. ') + 'Hold ' + ZOOM_KEY + ' and scroll, or pinch, to zoom; drag to move around.';
    this.updateEditHint();
  };
  Viewer.prototype.render = function () {
    if (this.tab === 'schematic') { this.syncUI(); this.showSheet(this.sheet, true); }
    else { this.drawBoard(); this.syncUI(); }
    this.renderBlocks();
  };

  // ---------------------------------------------------------------- blocks list, info card, overlay
  Viewer.prototype.renderBlocks = function () {
    var self = this, box = this.blockBox;
    clear(box);
    box.hidden = !this.numbered.length;
    // teal: the chip of the sheet you're in, or of whatever is selected inside it (a dashed area, a nested sheet, a part)
    var ctx = this.chipFor(this.selected) || (this.tab === 'schematic' && this.sheet ? this.chipForSheet(this.sheet.id) : null);
    this.numbered.forEach(function (it) {
      if (!self.where(it).length) return; // e.g. a board-only block on a schematic-only page
      var here = self.shapesFor(it).length > 0;
      var b = btn(box, 'dv-chip' + (here ? '' : ' is-elsewhere'));
      h('span', 'dv-num', b, String(it.n));
      h('span', null, b, it.title);
      b.setAttribute('aria-pressed', String(self.selected === it));
      if (ctx === it && self.selected !== it) b.classList.add('is-context');
      b.addEventListener('click', function () { self.select(self.selected === it ? null : it, true); });
      // mouse only: a tap also counts as "entering" the chip, but never as leaving it, so its parts would stay marked
      b.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') self.setHover(it); });
      b.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') self.setHover(null); });
    });
    this.renderInfo();
    this.renderCard();
    this.renderOverlay();
  };
  // the listed block a selected dashed area, nested sheet or part belongs to: the block that opens its sheet, or the
  // nearest sheet above it that has one
  Viewer.prototype.chipFor = function (it) {
    if (!it || it.numbered) return null;
    var s = null, self = this;
    if (it.kind === 'part') {
      var here = it.part.sch.filter(function (x) { return self.tab === 'schematic' && x.sheet === (self.sheet || {}).id; })[0] || it.part.sch[0];
      s = here && here.sheet;
    } else s = (it.sch[0] || {}).sheet;
    return this.chipForSheet(s);
  };
  Viewer.prototype.chipForSheet = function (s) { // the listed block that opens this sheet, or the nearest sheet above it
    for (var guard = 0; s && guard < 20; guard++) {
      var hit = this.numbered.filter(function (b) { return b.opens === s; })[0];
      if (hit) return hit;
      var up = this.parentOf(s); s = up && up.id;
    }
    return null;
  };
  Viewer.prototype.select = function (it, fromList) {
    this.selected = it;
    this.pinned = !!(it && fromList && it.kind !== 'part');
    if (it && fromList && !this.shapesFor(it).length) { // show it where it lives, without zooming
      var w = this.where(it).filter(function (x) { return !x.open; });
      var same = w.filter(function (x) { return (x.tab === 'schematic') === (this.tab === 'schematic'); }, this)[0];
      if (same && same.tab === 'board') { this.side = same.side; this.drawBoard(); this.syncUI(); }
      else if (same) this.showSheet(same.sheet);
    }
    if (!it || it.kind !== 'part') { if (this.searchInput && document.activeElement !== this.searchInput) this.searchInput.value = ''; }
    try {
      if (it && it.block) history.replaceState(null, '', '#' + encodeURIComponent(it.id));
      else if (location.hash && (!it || it.kind !== 'part')) history.replaceState(null, '', location.pathname + location.search);
    } catch (e) {}
    if (this.tip) this.tip.hidden = true;
    this.updateEditHint();
    this.renderBlocks();
  };
  Viewer.prototype.setHover = function (it) { if (this.hover !== it) { this.hover = it; this.renderOverlay(); } };

  // Follow a link from the card or the block panel. To a schematic sheet from a part: open the sheet and zoom to the
  // dashed area the part sits in (or the part and its surroundings), since a whole sheet is too small to read.
  // To the board: flip to the side and bring the part or block into view, without zooming.
  Viewer.prototype.goTo = function (w, it) {
    if (w.open) return this.openSheet(it.opens);
    if (w.block) { this.tab = 'schematic'; this.syncUI(); this.showSheet(w.sheet); this.select(w.block, true); return; }
    if (w.tab === 'board') { if (this.tab === 'schematic') this.tab = this.allows('board') ? 'board' : 'layers'; this.side = w.side; this.render(); }
    else { this.tab = 'schematic'; this.syncUI(); this.showSheet(w.sheet); this.renderBlocks(); }
    var p = this.pane();
    if (w.frame) {
      var f = w.frame, m = Math.max(f[2], f[3]) * 0.08, bw = f[2] + 2 * m, bh = f[3] + 2 * m, vw = Math.max(bw, bh * p.W / p.H);
      p.animateTo({ x: f[0] + f[2] / 2 - vw / 2, y: f[1] + f[3] / 2 - vw * p.H / p.W / 2, w: vw, h: vw * p.H / p.W });
      return;
    }
    var sh = this.shapesFor(it);
    if (sh.length) p.panTo(bbox(sh.map(function (s) { return s.pts; })));
  };
  Viewer.prototype.renderInfo = function () {
    var self = this, i = this.info, it = this.selected;
    clear(i);
    if (!it || it.kind === 'part') {
      i.hidden = !this.numbered.length && !this.refList.length;
      h('p', 'dv-muted', i, this.numbered.length ? 'Pick a block above to read about it and see where it is, or search for a part.'
        : 'Hover or tap a part to see what it is, or search for one.');
      return;
    }
    i.hidden = false;
    var head = h('p', 'dv-info-title', i);
    if (it.numbered) h('span', 'dv-num is-on', head, String(it.n));
    head.appendChild(document.createTextNode(it.title));
    if (it.text) h('p', null, i, it.text);
    var onBoard = (it.parts || []).filter(function (r) { return self.refs[r] && self.refs[r].board; }).length;
    if (onBoard && this.board) h('p', 'dv-muted dv-small', i, onBoard + ' part' + (onBoard > 1 ? 's' : '') + ' on the board');
    var row = h('div', 'dv-info-links', i);
    this.where(it).forEach(function (w) {
      if (w.open && self.isHere(w)) return;
      btn(row, 'dv-link' + (self.isHere(w) ? ' is-current' : '') + (w.open ? ' is-open' : ''), w.label).addEventListener('click', function () { self.goTo(w, it); });
    });
    if (it.link) { var a = h('a', 'dv-more', i, 'Read more'); a.href = it.link; }
  };
  // the card that stays next to a selected part, or (on the schematic) next to a selected block
  Viewer.prototype.renderCard = function () {
    var self = this, c = this.card, it = this.selected;
    if (!c) return;
    clear(c);
    var isPart = it && it.kind === 'part';
    if (!it || (!isPart && (this.tab !== 'schematic' || !this.shapesFor(it).length)) || (isPart && this.edit)) { c.hidden = true; return; }
    var head = h('div', 'dv-card-head', c);
    if (isPart) {
      var r = it.part;
      h('span', 'dv-ref', head, r.ref);
      if (r.value) h('span', 'dv-card-value', head, r.value);
    } else {
      if (it.numbered) h('span', 'dv-num is-on', head, String(it.n));
      h('span', 'dv-card-title', head, it.title);
    }
    btn(head, 'dv-card-close', '×', 'Close').addEventListener('click', function () { self.select(null); });
    if (isPart) {
      var dl = h('dl', 'dv-card-rows', c);
      var row = function (k, v) { h('dt', null, dl, k); h('dd', null, dl, v); };
      if (r.mfr) row('Mfr. No.', r.mfr);
      if (r.dnp) row('Fitted', 'no (DNP)');
      if (!dl.firstChild) dl.remove();
    }
    var links = this.where(it).filter(function (w) { return !self.isHere(w); });
    if (links.length) {
      var lr = h('div', 'dv-card-links', c);
      links.forEach(function (w) {
        btn(lr, 'dv-link' + (w.open ? ' is-open' : ''), w.label + (w.open ? '' : ' →')).addEventListener('click', function () { self.goTo(w, it); });
      });
    }
    c.setAttribute('aria-label', isPart ? 'Part ' + it.ref : it.title);
    c.hidden = false;
  };
  // Put the card beside what's selected without covering it: right of it, else left, below or above, kept inside the
  // viewer. A part counts as its hover area, capped at 90 px from its dot (and at least 16 px), so the card sits a
  // little away from small parts and doesn't drift far from big ones when zoomed in. With no room, or when the selection
  // isn't in this view, the card waits in the top corner.
  Viewer.prototype.placeCard = function (p) {
    var c = this.card, sel = this.selected;
    if (!c || c.hidden || !sel) return;
    var st = this.stage.getBoundingClientRect(), sv = p.svg.getBoundingClientRect();
    var S = function (q) { var a = p.toClient(q); return [a[0] - st.left, a[1] - st.top]; };
    c.style.left = '0px'; c.style.top = '0px'; c.style.right = 'auto'; // measure at full width
    var box = null, W = st.width, H = st.height, cw = c.offsetWidth, ch = c.offsetHeight, gap = 12, pad = 8;
    if (sv.width && sel.kind === 'part') {
      var d = this.dotOf(sel.ref), ar = this.areaOf(sel.ref);
      if (d) {
        var ds = S(d), bb = bbox([(ar || [d]).map(S)]), cap = 90, min = 16;
        box = { l: Math.min(ds[0] - min, Math.max(bb.x, ds[0] - cap)), r: Math.max(ds[0] + min, Math.min(bb.x + bb.w, ds[0] + cap)),
          t: Math.min(ds[1] - min, Math.max(bb.y, ds[1] - cap)), b: Math.max(ds[1] + min, Math.min(bb.y + bb.h, ds[1] + cap)), dot: ds };
      }
    } else if (sv.width) {
      var sh = this.shapesFor(sel);
      if (sh.length) { var b2 = bbox(sh.map(function (s) { return s.pts.map(S); })); box = { l: b2.x, r: b2.x + b2.w, t: b2.y, b: b2.y + b2.h }; }
    }
    var spot = null;
    var inView = box && (box.dot ? box.dot[0] >= sv.left - st.left && box.dot[0] <= sv.right - st.left && box.dot[1] >= sv.top - st.top && box.dot[1] <= sv.bottom - st.top
      : box.r > 0 && box.l < W && box.b > 0 && box.t < H);
    if (inView) {
      var cx = (box.l + box.r) / 2, yAlign = Math.min(Math.max(box.t, pad), H - ch - pad), xMid = Math.min(Math.max(cx - cw / 2, pad), W - cw - pad);
      [[box.r + gap, yAlign], [box.l - gap - cw, yAlign], [xMid, box.b + gap], [xMid, box.t - gap - ch]].some(function (q) {
        if (q[0] >= pad && q[0] + cw <= W - pad && q[1] >= pad && q[1] + ch <= H - pad) { spot = q; return true; }
        return false;
      });
    }
    c.classList.toggle('is-docked', !spot);
    if (spot) { c.style.left = Math.round(spot[0]) + 'px'; c.style.top = Math.round(spot[1]) + 'px'; c.style.right = 'auto'; }
    else { c.style.left = 'auto'; c.style.top = '8px'; c.style.right = '8px'; }
  };
  // a part's hidden hover area in the current view (pane coordinates)
  Viewer.prototype.areaOf = function (ref) {
    var r = this.refs[ref]; if (!r) return null;
    if (this.tab === 'schematic') {
      var sid = (this.sheet || {}).id, s = r.sch.filter(function (x) { return x.sheet === sid; })[0];
      return s ? rectPts(s.rect) : null;
    }
    return r.board && this.board && r.board.side === this.side ? this.partGeom(r.board).area : null;
  };
  // Parts have no visible mark until hovered (a ringed dot) or selected (orange). A selected block shows on the board
  // as orange outlines of its parts' areas and any hand-drawn areas, clear inside, with the rest of the board dimmed;
  // on the schematic as an orange outline around its sheet symbol or dashed area, clear inside, with the rest of the
  // sheet dimmed. A single selected part dims nothing.
  Viewer.prototype.renderOverlay = function () {
    var self = this, p = this.pane(); if (!p || !p.W) return;
    var o = p.overlay, m = p.dimMask, W = p.W, H = p.H, sel = this.selected, hov = this.hover, sch = this.tab === 'schematic';
    clear(o); clear(m);
    m.setAttribute('x', 0); m.setAttribute('y', 0); m.setAttribute('width', W); m.setAttribute('height', H);
    var px = this.pxUnits(p); // pane units per screen pixel
    var circle = function (c, r, cls) { return el('circle', { cx: c[0], cy: c[1], r: r * px, 'class': cls }, o); };
    var shapeEl = function (s, cls) { return el('path', { d: pathD(s.pts), 'class': cls, 'vector-effect': 'non-scaling-stroke' }, o); };
    var dot = function (c, r, cls) { if (!sch) circle(c, r, 'dv-dot-halo'); circle(c, r, 'dv-dot' + cls); };
    var selPart = sel && sel.kind === 'part' ? sel : null, block = sel && sel.kind !== 'part' ? sel : null;
    var hovPart = hov && hov.kind === 'part' ? hov : null, hovBlock = hov && hov.kind !== 'part' && hov !== block ? hov : null;
    var inBlock = {}, lit = {};
    if (block && !sch) (block.parts || []).forEach(function (r) { inBlock[r] = 1; });
    if (hovBlock && !sch) (hovBlock.parts || []).forEach(function (r) { lit[r] = 1; });
    var dots = this.dotsHere();

    if (block) {
      var ss = sch ? this.shapesFor(block) : this.shapesFor(block, { manualOnly: true });
      if (sch && ss.length) { // dim the sheet outside the block
        el('rect', { x: 0, y: 0, width: W, height: H, fill: '#fff' }, m);
        ss.forEach(function (s) { el('path', { d: pathD(s.pts), fill: '#000' }, m); });
        el('rect', { x: 0, y: 0, width: W, height: H, 'class': 'dv-dim is-sch', mask: 'url(#' + m.id + ')' }, o);
      }
      var litAreas = sch ? [] : dots.filter(function (d) { return inBlock[d.ref]; }).map(function (d) { return d.area; });
      if (!sch && (ss.length || litAreas.length)) { // dim the board outside the block's parts and drawn areas
        el('rect', { x: 0, y: 0, width: W, height: H, fill: '#fff' }, m);
        ss.map(function (s) { return s.pts; }).concat(litAreas).forEach(function (pts) { el('path', { d: pathD(pts), fill: '#000' }, m); });
        el('rect', { x: 0, y: 0, width: W, height: H, 'class': 'dv-dim', mask: 'url(#' + m.id + ')' }, o);
        litAreas.forEach(function (pts) { shapeEl({ pts: pts }, 'dv-part-lit'); });
      }
      ss.forEach(function (s) { shapeEl(s, 'dv-shape is-on k-' + s.kind); });
      if (!sch) { // the block's parts and areas on the other side
        var gs = this.shapesFor(block, { ghost: true, manualOnly: true }), gd = this.dotsHere(true).filter(function (d) { return inBlock[d.ref]; });
        gs.forEach(function (s) { shapeEl(s, 'dv-ghost'); });
        gd.forEach(function (d) { circle(d.dot, 4, 'dv-ghost-dot'); });
        if (gs.length || gd.length) {
          var gb = bbox(gs.map(function (s) { return s.pts; }).concat(gd.map(function (d) { return [d.dot]; })));
          var fs = 12 * px, ly = gb.y > fs * 2.5 ? gb.y - fs : gb.y + gb.h + fs * 1.6;
          el('text', { x: gb.x + gb.w / 2, y: ly, 'font-size': fs, 'text-anchor': 'middle', 'class': 'dv-ghost-label' }, o)
            .textContent = 'also on the ' + (this.side === 'top' ? 'bottom' : 'top') + ' side';
        }
      }
    }
    if (hovBlock) (sch ? this.shapesFor(hovBlock) : this.shapesFor(hovBlock, { manualOnly: true }))
      .forEach(function (s) { shapeEl(s, 'dv-shape is-hover k-' + s.kind); });

    // ?edit: every hidden area and dot, and handles on the selected part's area
    var target = this.editTarget();
    if (this.edit) dots.forEach(function (d) {
      if (target && d.ref === target.ref) return;
      shapeEl({ pts: d.area }, 'dv-area' + (d.manual ? ' is-manual' : '') + (selPart && selPart.ref === d.ref ? ' is-on' : ''));
      if (!inBlock[d.ref] && !lit[d.ref]) dot(d.dot, 2.4, ' is-edit');
    });

    // dots: a hovered block's parts (board), the hovered part, the selected part (a selected block's parts are outlined above)
    dots.forEach(function (d) {
      if (inBlock[d.ref]) return;
      if (lit[d.ref]) { circle(d.dot, 7, 'dv-ring-halo'); circle(d.dot, 7, 'dv-ring is-hover'); dot(d.dot, 3, ' is-hover'); }
    });
    if (hovPart && hovPart !== selPart) dots.forEach(function (d) {
      if (d.ref !== hovPart.ref) return;
      circle(d.dot, 7.5, 'dv-ring-halo'); circle(d.dot, 7.5, 'dv-ring is-hover'); dot(d.dot, 3, ' is-hover');
    });
    if (selPart) dots.forEach(function (d) {
      if (d.ref !== selPart.ref) return;
      circle(d.dot, 8, 'dv-ring-halo'); circle(d.dot, 8, 'dv-ring is-on'); dot(d.dot, 3.4, ' is-on');
    });
    if (target) this.drawHandles(target, p, o, px);

    // number badges: on sheet symbols and dashed areas in the schematic; on the board only for a selected block's drawn area
    var badge = 11 * px;
    this.items.forEach(function (it) {
      if (!it.numbered || (!sch && it !== block)) return;
      var on = it === block, hv = it === hovBlock;
      (sch ? self.shapesFor(it) : self.shapesFor(it, { manualOnly: true })).forEach(function (s) {
        var bb = bbox([s.pts]), cx = bb.x + badge * 1.3, cy = bb.y + badge * 1.3;
        if (sch && s.kind === 'sheet') { // above the symbol, clear of its pins and of its name (about 1.02 mm a letter in KiCad's text)
          cx = Math.max(bb.x + bb.w - badge, bb.x + 1.02 * (s.name || '').length + badge * 1.25); cy = bb.y - badge * 1.5;
        }
        el('circle', { cx: cx, cy: cy, r: badge, 'class': 'dv-badge' + (on ? ' is-on' : hv ? ' is-hover' : '') }, o);
        el('text', { x: cx, y: cy, 'font-size': badge * 1.15, 'text-anchor': 'middle', 'dominant-baseline': 'central',
          'class': 'dv-badge-text' + (on ? ' is-on' : hv ? ' is-hover' : '') }, o).textContent = String(it.n);
      });
    });

    if (this.draft && this.draft.pane === p) {
      var d = this.draft, pts;
      if (d.mode === 'rect') pts = shapePts(rectFrom(d.a, d.b, d.rot)).map(function (q) { return self.toPane(p, q); });
      else { pts = d.pts.slice(); if (d.hover && !d.done) pts.push(d.hover); }
      if (pts.length > 1) el('path', { d: 'M' + pts.map(function (q) { return q[0] + ' ' + q[1]; }).join('L') + (d.mode === 'rect' || d.done ? 'Z' : ''),
        'class': 'dv-draft', 'vector-effect': 'non-scaling-stroke' }, o);
      if (d.mode === 'poly') d.pts.forEach(function (q) { el('circle', { cx: q[0], cy: q[1], r: 3 * px, 'class': 'dv-draft-pt' }, o); });
      if (d.mode === 'rect' && d.rot) {
        var c0 = this.toPane(p, d.a);
        el('text', { x: c0[0] + 8 * px, y: c0[1] - 8 * px, 'font-size': 12 * px, 'class': 'dv-ghost-label' }, o).textContent = d.rot + '°';
      }
    }
    this.placeCard(p);
  };
  Viewer.prototype.pxUnits = function (p) { return p.svg.getBoundingClientRect().width ? 1 / p.pxPerUnit() : p.view.w / 800; };
  // top-view coordinates (mm, as part-areas.json and blocks.json store them; sheet mm on the schematic) <-> pane units
  Viewer.prototype.toPane = function (pane, q) {
    if (pane.kind === 'sch') return [q[0], q[1]];
    var x = q[0] * 1000; return [this.side === 'bottom' ? pane.W - x : x, q[1] * 1000];
  };
  Viewer.prototype.fromPane = function (pane, q) {
    if (pane.kind === 'sch') return [q[0], q[1]];
    return [(this.side === 'bottom' ? pane.W - q[0] : q[0]) / 1000, q[1] / 1000];
  };
  // ---------------------------------------------------------------- hit testing
  // Parts first, anywhere: the pointer is inside a part's hidden area (the nearest dot wins where areas overlap),
  // or close to a dot. On the board that's all; blocks are picked from the list or the schematic.
  // On the schematic, sheet symbols and dashed areas come next, the smallest first.
  Viewer.prototype.hit = function (p, pane, touch) {
    var self = this, k = pane.pxPerUnit(), reach = touch ? 22 : 12, best = null, score = Infinity;
    this.dotsHere().forEach(function (d) {
      var dist = Math.hypot(d.dot[0] - p.x, d.dot[1] - p.y) * k;
      var s = inPoly(p, d.area) ? dist : dist <= reach ? 1e6 + dist : Infinity;
      if (s < score) { score = s; best = d; }
    });
    if (best) return this.partItem(best.ref);
    if (pane.kind !== 'sch') return null;
    var it0 = null, bestA = Infinity;
    this.items.forEach(function (it) {
      self.shapesFor(it).forEach(function (s) { if (inPoly(p, s.pts)) { var a = area(s.pts); if (a < bestA) { bestA = a; it0 = it; } } });
    });
    return it0;
  };
  Viewer.prototype.tipFor = function (it) {
    if (!it || it === this.selected) return '';
    if (it.kind === 'part') {
      var r = it.part;
      return r.ref + (r.value ? ' · ' + r.value : '') + (r.mfr ? '\n' + r.mfr : '') + (r.dnp ? '\nnot fitted' : '');
    }
    var o = it.opens && this.sheetById(it.opens);
    return it.title + (o && o.file && this.tab === 'schematic' ? ' · double-click to open' : '');
  };
  Viewer.prototype.showTip = function (text, cx, cy) {
    var t = this.tip, b = this.stage.getBoundingClientRect();
    if (!text) { t.hidden = true; return; }
    t.textContent = text; t.hidden = false;
    var x = cx - b.left + 14, y = cy - b.top + 16;
    if (x + t.offsetWidth > b.width - 6) x = cx - b.left - t.offsetWidth - 10;
    if (y + t.offsetHeight > b.height - 6) y = cy - b.top - t.offsetHeight - 12;
    t.style.left = x + 'px'; t.style.top = y + 'px';
  };
  Viewer.prototype.flash = function (text) {
    var t = this.toast;
    t.textContent = text; t.hidden = false; t.classList.add('is-on');
    clearTimeout(this._toast);
    this._toast = setTimeout(function () { t.classList.remove('is-on'); setTimeout(function () { t.hidden = true; }, 250); }, 1600);
  };

  // ---------------------------------------------------------------- pointer, zoom, tap
  Viewer.prototype.bindPointer = function (pane) {
    var self = this, svg = pane.svg, P = new Map(), start = null, pinch = null;
    svg.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2)) { // right or middle drag: move the view, nothing else
        if (P.size) return;
        e.preventDefault();
        P.set(e.pointerId, { x: e.clientX, y: e.clientY });
        start = { cx: e.clientX, cy: e.clientY, v: Object.assign({}, pane.view), moved: 0, type: 'mouse', pan: true };
        try { svg.setPointerCapture(e.pointerId); } catch (x) {}
        return;
      }
      if (e.button > 0) return;
      P.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (P.size === 1) {
        var b = pane.toLocal(e.clientX, e.clientY);
        // ?edit: a handle or the inside of the selected part's area
        var hd = self.edit && !e.shiftKey && !(self.draft && self.draft.mode === 'poly') ? self.handleAt(pane, b) : null;
        start = { cx: e.clientX, cy: e.clientY, v: Object.assign({}, pane.view), moved: 0, b: b, type: e.pointerType, rect: self.edit && e.shiftKey, hd: hd };
        if (pane.zoomed() || start.rect || hd || e.pointerType === 'mouse') { try { svg.setPointerCapture(e.pointerId); } catch (x) {} }
        if (start.rect) { var a = self.fromPane(pane, [b.x, b.y]); self.draft = { pane: pane, mode: 'rect', a: a, b: a, rot: 0 }; self.updateEditHint(); }
        if (hd && hd.kind !== 'move') self.beginShapeDrag(hd, pane, b);
      } else if (P.size === 2) {
        var q = Array.from(P.values());
        pinch = { d: Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y), w: pane.view.w, mid: pane.toLocal((q[0].x + q[1].x) / 2, (q[0].y + q[1].y) / 2) };
        if (self.shapeDrag) self.endShapeDrag();
        start = null;
      }
    });
    svg.addEventListener('pointermove', function (e) {
      var loc = pane.toLocal(e.clientX, e.clientY);
      if (self.edit) self.showCoords(pane, loc);
      if (self.draft && self.draft.mode === 'poly' && !self.draft.done && self.draft.pane === pane && !P.size) { self.draft.hover = [loc.x, loc.y]; self.renderOverlay(); }
      if (e.pointerType === 'mouse' && !P.size) {
        var it = self.hit(loc, pane, false);
        self.setHover(it);
        svg.classList.toggle('is-pointing', !!it);
        self.showTip(self.tipFor(it), e.clientX, e.clientY);
        if (self.edit) { var hh = self.handleAt(pane, loc); svg.style.cursor = !hh ? '' : hh.kind === 'move' ? 'move' : hh.kind === 'rot' ? 'grab' : 'crosshair'; }
      }
      if (!P.has(e.pointerId)) return;
      P.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (P.size === 2 && pinch) {
        var q = Array.from(P.values()), d = Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y);
        var mx = (q[0].x + q[1].x) / 2, my = (q[0].y + q[1].y) / 2;
        var nw = Math.min(pane.home.w, Math.max(pane.W / 30, pinch.w * pinch.d / Math.max(d, 1))), nh = nw * pane.H / pane.W;
        pane.jump({ x: pinch.mid.x - nw / 2, y: pinch.mid.y - nh / 2, w: nw, h: nh });
        var at = pane.toLocal(mx, my); pane.jump({ x: pane.view.x + pinch.mid.x - at.x, y: pane.view.y + pinch.mid.y - at.y, w: nw, h: nh });
      } else if (P.size === 1 && start) {
        var dx = e.clientX - start.cx, dy = e.clientY - start.cy;
        start.moved = Math.max(start.moved, Math.hypot(dx, dy));
        if (start.hd) {
          if (!self.shapeDrag && start.moved > 3) self.beginShapeDrag(start.hd, pane, start.b);
          if (self.shapeDrag) { self.showTip(''); self.moveShapeDrag(loc); }
        } else if (start.rect) { self.draft.b = self.fromPane(pane, [loc.x, loc.y]); self.renderOverlay(); }
        else if (start.moved > 4 && pane.zoomed()) {
          var k0 = start.k || (start.k = pane.pxPerUnit());
          pane.jump({ x: start.v.x - dx / k0, y: start.v.y - dy / k0, w: start.v.w, h: start.v.h });
        }
      }
    });
    svg.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') { self.setHover(null); self.showTip(''); } });
    var end = function (e) {
      if (!P.has(e.pointerId)) return;
      P.delete(e.pointerId);
      if (P.size < 2) pinch = null;
      if (start && P.size === 0) {
        if (start.pan) { start = null; return; }
        if (start.hd && start.hd.kind === 'vertex' && start.moved < 4) { // ?edit: double-click a polygon point to remove it
          var tnow = Date.now(), lv = self.lastVertex;
          self.lastVertex = { t: tnow, id: start.hd.id };
          if (lv && lv.id === start.hd.id && tnow - lv.t < 450) { self.shapeDrag = null; self.lastVertex = null; self.removePoint(+start.hd.id.slice(1)); start = null; return; }
        }
        if (self.shapeDrag) self.endShapeDrag();
        else if (start.rect) { if (self.draft) { self.draft.done = true; self.finishDraft(); } }
        else if (start.moved < 8 && e.type === 'pointerup') {
          var now = Date.now(), lt = self.lastTap, dbl = lt && now - lt.t < 400 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 14;
          self.lastTap = dbl ? null : { t: now, x: e.clientX, y: e.clientY };
          if (self.draft && self.draft.mode === 'poly' && !self.draft.done && self.draft.pane === pane) {
            if (dbl) self.closePoly(); else { self.draft.pts.push([start.b.x, start.b.y]); self.renderOverlay(); self.updateDraftHint(); }
          } else if (!(start.hd && start.hd.kind !== 'move')) {
            self._tapped = start.type === 'touch';
            self.tap(start.b, pane, start.type !== 'mouse', dbl);
          }
        }
        start = null;
      }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    // After a tap the browser sends a click to whatever is under the finger by then, which can be a link on the card the
    // tap has just opened. The tap is already dealt with on pointerup, so that click is called off.
    svg.addEventListener('touchend', function (e) {
      if (!self._tapped) return;
      self._tapped = false;
      if (e.cancelable) e.preventDefault();
      var f = document.activeElement; // calling off the click also keeps the focus where it was: close the search's keyboard here
      if (f && f !== document.body && self.root.contains(f)) f.blur();
    }, { passive: false });
    // On Linux the browser's menu opens as soon as the right button goes down, before a drag can be told from a click,
    // so it's switched off over the drawing. Middle-drag shouldn't start the browser's autoscroll either.
    svg.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    svg.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); });
    svg.addEventListener('wheel', function (e) {
      if (!e.ctrlKey && !e.metaKey) {
        clearTimeout(self._wheelHint);
        self._wheelHint = setTimeout(function () { self.flash('Hold ' + ZOOM_KEY + ' and scroll to zoom'); }, 60);
        return;
      }
      e.preventDefault();
      var dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1), b = pane.toLocal(e.clientX, e.clientY);
      pane.zoomAt(Math.exp(Math.max(-60, Math.min(60, dy)) * 0.006), b.x, b.y);
    }, { passive: false });
  };
  Viewer.prototype.tap = function (p, pane, touch, dbl) {
    if (touch) this.hover = null; // a finger doesn't hover
    var it = this.hit(p, pane, touch);
    if (it && dbl && it.opens && this.tab === 'schematic') { this.openSheet(it.opens); return; }
    if (dbl && !(it && it.kind === 'part') && this.goUp()) return;
    if (it && it.kind === 'part') { this.selectPart(it.ref, false); return; }
    if (it) this.select(it === this.selected && !dbl ? null : it, false);
    else this.select(null);
  };
  // ---------------------------------------------------------------- block helper (?edit)
  // ---- the helper (?edit): coordinates, hover areas for part-areas.json, block shapes for blocks.json ----
  Viewer.prototype.buildEdit = function () {
    var self = this, box = this.editBox = h('div', 'dv-edit', this.root);
    this.undoStack = [];
    h('p', 'dv-edit-title', box, 'Helper');
    this.readout = h('p', 'dv-readout', box, 'Move over the view to see coordinates.');
    var row = h('div', 'dv-edit-row', box);
    btn(row, null, 'Rotate 45° (R)').addEventListener('click', function () { self.rotate45(); });
    btn(row, null, 'Undo (Ctrl+Z)').addEventListener('click', function () { self.undo(); });
    this.removeBtn = btn(row, null, 'Back to the estimate');
    this.removeBtn.addEventListener('click', function () {
      var t = self.editTarget(); if (!t || !self.areas[t.ref]) return;
      self.pushUndo(); delete self.areas[t.ref]; t.q._g = null;
      self.areasChanged('The area of ' + t.ref + ' is the estimate again.');
    });
    var row3 = h('div', 'dv-edit-row', box);
    btn(row3, null, 'Copy area (C)').addEventListener('click', function () { self.copyArea(); });
    btn(row3, null, 'Paste to this part (V)').addEventListener('click', function () { self.pasteArea(); });
    this.sameBtn = btn(row3, null, 'Same footprint');
    this.sameBtn.addEventListener('click', function () { self.applyToSame(); });
    var row2 = h('div', 'dv-edit-row', box);
    btn(row2, null, 'Draw polygon').addEventListener('click', function () { self.startPoly(); });
    btn(row2, null, 'Finish polygon').addEventListener('click', function () { self.closePoly(); });
    btn(row2, null, 'Remove last point').addEventListener('click', function () {
      if (self.draft && self.draft.mode === 'poly') { self.draft.pts.pop(); self.renderOverlay(); self.updateDraftHint(); }
    });
    this.drawHint = h('p', 'dv-edit-hint', box);
    var copyBox = function (label, rows, aria) {
      h('p', 'dv-edit-label', box, label);
      var t = h('textarea', 'dv-snippet', box); t.rows = rows; t.readOnly = true; t.setAttribute('aria-label', aria);
      var c = btn(box, null, 'Copy');
      c.addEventListener('click', function () {
        t.select();
        var done = function () { c.textContent = 'Copied'; setTimeout(function () { c.textContent = 'Copy'; }, 1200); };
        if (navigator.clipboard) navigator.clipboard.writeText(t.value).then(done, function () { document.execCommand('copy'); done(); });
        else { document.execCommand('copy'); done(); }
      });
      return t;
    };
    if (this.cfg) {
      this.areaText = copyBox('part-areas.json: the whole file. Replace the old file with this when you\'re done.', 6, 'Contents of part-areas.json');
      this.areaText.value = this.areasJSON();
    }
    this.snippet = copyBox('Block shape: paste into a block\'s "board" or "schematic" list in blocks.json', 2, 'Shape to paste into blocks.json');
    document.addEventListener('keydown', function (e) {
      if (!self.edit || e.target.closest('input, textarea, select')) return;
      var plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      if ((e.key === 'r' || e.key === 'R') && plain) { self.rotate45(); e.preventDefault(); }
      else if ((e.key === 'c' || e.key === 'C') && plain) { self.copyArea(); e.preventDefault(); }
      else if ((e.key === 'v' || e.key === 'V') && plain) { self.pasteArea(); e.preventDefault(); }
      else if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !e.shiftKey) { self.undo(); e.preventDefault(); }
    });
    box.hidden = !this.edit;
    this.updateEditHint();
  };
  Viewer.prototype.areasJSON = function () {
    var a = this.areas, keys = Object.keys(a).sort(natural);
    if (!keys.length) return '{}\n';
    return '{\n' + keys.map(function (k) {
      return '  ' + JSON.stringify(k) + ': ' + JSON.stringify(a[k]).replace(/":/g, '": ').replace(/,/g, ', ');
    }).join(',\n') + '\n}\n';
  };
  Viewer.prototype.areasChanged = function (msg) {
    if (this.areaText) this.areaText.value = this.areasJSON();
    this.updateEditHint();
    if (msg) this.drawHint.textContent = msg + ' ' + this.drawHint.textContent;
    this.renderOverlay();
  };
  Viewer.prototype.pushUndo = function () { this.undoStack.push(JSON.stringify(this.areas)); if (this.undoStack.length > 200) this.undoStack.shift(); };
  Viewer.prototype.undo = function () {
    if (!this.undoStack.length) { this.flash('Nothing to undo'); return; }
    this.areas = JSON.parse(this.undoStack.pop());
    this.boardParts.forEach(function (q) { q._g = null; });
    this.areasChanged('Undone.');
  };
  // the part whose hover area can be edited: the selected part, on the board side in view, while ?edit is on
  Viewer.prototype.editTarget = function () {
    var it = this.selected;
    if (!this.edit || !this.board || this.tab === 'schematic' || !it || it.kind !== 'part') return null;
    var q = it.part.board; if (!q || q.side !== this.side) return null;
    var sh = shapeOf(this.areas[q.ref]);
    if (!sh) { // the estimate, as a rectangle to start from
      this.partGeom(q); var b = bbox([q._g.area]), g = q._g.area;
      if (q.poly) { // at an angle: the same rectangle, turned
        var a = Math.atan2(g[1][1] - g[0][1], g[1][0] - g[0][0]) * 180 / Math.PI;
        sh = { kind: 'rect', cx: (b.x + b.w / 2) / 1000, cy: (b.y + b.h / 2) / 1000, w: Math.hypot(g[1][0] - g[0][0], g[1][1] - g[0][1]) / 1000,
          h: Math.hypot(g[2][0] - g[1][0], g[2][1] - g[1][1]) / 1000, rot: Math.round(a) };
      } else sh = { kind: 'rect', cx: (b.x + b.w / 2) / 1000, cy: (b.y + b.h / 2) / 1000, w: b.w / 1000, h: b.h / 1000, rot: 0 };
    }
    return { ref: q.ref, q: q, shape: sh, manual: !!this.areas[q.ref] };
  };
  Viewer.prototype.handles = function (t, pane) {
    var s = t.shape, out = [];
    if (s.kind === 'rect') {
      var pts = shapePts(s), off = 24 * this.pxUnits(pane) / (pane.kind === 'sch' ? 1 : 1000);
      pts.forEach(function (q, i) { out.push({ id: 'c' + i, kind: 'corner', at: q }); });
      pts.forEach(function (q, i) { var n = pts[(i + 1) % 4]; out.push({ id: 'e' + i, kind: 'edge', at: [(q[0] + n[0]) / 2, (q[1] + n[1]) / 2] }); });
      var up = rot2([0, -s.h / 2 - off], s.rot);
      out.push({ id: 'rot', kind: 'rot', at: [s.cx + up[0], s.cy + up[1]], from: [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2] });
    } else s.pts.forEach(function (q, i) {
      var n = s.pts[(i + 1) % s.pts.length];
      out.push({ id: 'v' + i, kind: 'vertex', at: q });
      out.push({ id: 'm' + i, kind: 'mid', at: [(q[0] + n[0]) / 2, (q[1] + n[1]) / 2] });
    });
    return out;
  };
  Viewer.prototype.handleAt = function (pane, loc) {
    var t = this.editTarget(); if (!t || pane !== this.board) return null;
    var self = this, k = pane.pxPerUnit(), best = null, bd = 9;
    this.handles(t, pane).forEach(function (hd) {
      var a = self.toPane(pane, hd.at), d = Math.hypot(a[0] - loc.x, a[1] - loc.y) * k;
      if (d < bd || (d === bd && hd.kind === 'vertex')) { bd = d; best = hd; }
    });
    if (best) return best;
    var poly = shapePts(t.shape).map(function (q) { return self.toPane(pane, q); });
    if (t.shape.kind === 'poly') for (var i = 0; i < poly.length; i++) {
      if (segDist(loc, poly[i], poly[(i + 1) % poly.length]) * k < 5) return { id: 'l' + i, kind: 'line' };
    }
    return inPoly(loc, poly) ? { id: 'move', kind: 'move' } : null;
  };
  Viewer.prototype.drawHandles = function (t, pane, o, px) {
    var self = this, P = function (q) { return self.toPane(pane, q); };
    el('path', { d: pathD(shapePts(t.shape).map(P)), 'class': 'dv-area is-on' + (t.manual ? ' is-manual' : ''), 'vector-effect': 'non-scaling-stroke' }, o);
    this.handles(t, pane).forEach(function (hd) {
      var a = P(hd.at);
      if (hd.kind === 'rot') {
        var f = P(hd.from);
        el('line', { x1: f[0], y1: f[1], x2: a[0], y2: a[1], 'class': 'dv-handle-line', 'vector-effect': 'non-scaling-stroke' }, o);
        el('circle', { cx: a[0], cy: a[1], r: 5 * px, 'class': 'dv-handle is-rot', 'vector-effect': 'non-scaling-stroke' }, o);
      } else if (hd.kind === 'corner' || hd.kind === 'vertex') {
        el('rect', { x: a[0] - 4 * px, y: a[1] - 4 * px, width: 8 * px, height: 8 * px, 'class': 'dv-handle', 'vector-effect': 'non-scaling-stroke' }, o);
      } else el('circle', { cx: a[0], cy: a[1], r: (hd.kind === 'mid' ? 3.5 : 4) * px, 'class': 'dv-handle' + (hd.kind === 'mid' ? ' is-add' : ''), 'vector-effect': 'non-scaling-stroke' }, o);
    });
  };
  Viewer.prototype.applyShape = function (q, s) { this.areas[q.ref] = storeOf(s); q._g = null; };
  Viewer.prototype.beginShapeDrag = function (hd, pane, loc) {
    var t = this.editTarget(); if (!t) return;
    var s0 = JSON.parse(JSON.stringify(t.shape));
    if (hd.kind === 'mid') { // a new point between two others, then drag it
      var i = +hd.id.slice(1); s0.pts.splice(i + 1, 0, hd.at.slice()); hd = { id: 'v' + (i + 1), kind: 'vertex' };
    }
    this.shapeDrag = { q: t.q, hd: hd, s0: s0, p0: this.fromPane(pane, [loc.x, loc.y]), pane: pane, before: JSON.stringify(this.areas) };
  };
  Viewer.prototype.moveShapeDrag = function (loc) {
    var d = this.shapeDrag, hd = d.hd, s = JSON.parse(JSON.stringify(d.s0)), p = this.fromPane(d.pane, [loc.x, loc.y]);
    var dx = p[0] - d.p0[0], dy = p[1] - d.p0[1], i = +String(hd.id).slice(1);
    if (hd.kind === 'move') {
      if (s.kind === 'rect') { s.cx += dx; s.cy += dy; } else s.pts = s.pts.map(function (q) { return [q[0] + dx, q[1] + dy]; });
    } else if (hd.kind === 'vertex') s.pts[i] = [p[0], p[1]];
    else if (hd.kind === 'line') [i, (i + 1) % s.pts.length].forEach(function (k) { s.pts[k] = [s.pts[k][0] + dx, s.pts[k][1] + dy]; });
    else if (hd.kind === 'rot') s.rot = Math.round((Math.atan2(p[1] - s.cy, p[0] - s.cx) * 180 / Math.PI + 90) / 45) * 45;
    else { // a corner or an edge of a rectangle: move those sides, in the rectangle's own frame
      var u = rot2([p[0] - s.cx, p[1] - s.cy], -s.rot), l = -s.w / 2, r = s.w / 2, tp = -s.h / 2, b = s.h / 2, min = 0.2;
      var sides = hd.kind === 'edge' ? [['t', 'r', 'b', 'l'][i]] : [['t', 'l'], ['t', 'r'], ['b', 'r'], ['b', 'l']][i];
      sides.forEach(function (sd) {
        if (sd === 'l') l = Math.min(u[0], r - min); if (sd === 'r') r = Math.max(u[0], l + min);
        if (sd === 't') tp = Math.min(u[1], b - min); if (sd === 'b') b = Math.max(u[1], tp + min);
      });
      var c = rot2([(l + r) / 2, (tp + b) / 2], s.rot); s.cx += c[0]; s.cy += c[1]; s.w = r - l; s.h = b - tp;
    }
    this.applyShape(d.q, s);
    this.renderOverlay();
  };
  Viewer.prototype.endShapeDrag = function () {
    var d = this.shapeDrag; this.shapeDrag = null;
    if (JSON.stringify(this.areas) !== d.before) { this.undoStack.push(d.before); this.areasChanged('Area of ' + d.q.ref + ' changed.'); }
    else this.renderOverlay();
  };
  Viewer.prototype.removePoint = function (i) {
    var t = this.editTarget(); if (!t || t.shape.kind !== 'poly') return;
    if (t.shape.pts.length <= 3) { this.flash('A polygon needs at least 3 points'); return; }
    this.pushUndo(); t.shape.pts.splice(i, 1); this.applyShape(t.q, t.shape); this.areasChanged('Point removed.');
  };
  // ---- copying an area between parts: it keeps its size and its offset from the part's position, and turns with the part ----
  Viewer.prototype.transferShape = function (src, shape, dst) {
    var bx0 = this.bx0 / 1000, by1 = this.by1 / 1000;
    var a = [src.x - bx0, by1 - src.y], b = [dst.x - bx0, by1 - dst.y];
    var d = -((dst.rot || 0) - (src.rot || 0)); // position files turn anticlockwise; areas here turn clockwise
    var f = function (q) { var r = rot2([q[0] - a[0], q[1] - a[1]], d); return [b[0] + r[0], b[1] + r[1]]; };
    if (shape.kind === 'rect') { var c = f([shape.cx, shape.cy]); return { kind: 'rect', cx: c[0], cy: c[1], w: shape.w, h: shape.h, rot: shape.rot + d }; }
    return { kind: 'poly', pts: shape.pts.map(f) };
  };
  Viewer.prototype.copyArea = function () {
    var t = this.editTarget(); if (!t) { this.flash('Pick a part first'); return; }
    this.clip = { q: t.q, shape: JSON.parse(JSON.stringify(t.shape)) };
    this.updateEditHint();
    this.drawHint.textContent = 'Copied the area of ' + t.ref + '. Pick another part and press V. ' + this.drawHint.textContent;
  };
  Viewer.prototype.pasteArea = function () {
    var t = this.editTarget();
    if (!this.clip) { this.flash('Copy an area first (C)'); return; }
    if (!t) { this.flash('Pick a part to paste to'); return; }
    if (t.q === this.clip.q) return;
    this.pushUndo(); this.applyShape(t.q, this.transferShape(this.clip.q, this.clip.shape, t.q));
    this.areasChanged('Pasted the area of ' + this.clip.q.ref + ' to ' + t.ref + '.');
  };
  // parts with the same footprint as the selected one, on the same side
  Viewer.prototype.sameFootprint = function (q) {
    var key = (q.package || '').toLowerCase();
    if (!key) return [];
    return this.boardParts.filter(function (o) { return o !== q && o.side === q.side && (o.package || '').toLowerCase() === key; });
  };
  Viewer.prototype.applyToSame = function () {
    var t = this.editTarget(); if (!t) return;
    var self = this, list = this.sameFootprint(t.q), done = 0, kept = 0;
    if (!list.length) return;
    this.pushUndo();
    if (!this.areas[t.ref]) this.applyShape(t.q, t.shape); // the source keeps what it shows now
    list.forEach(function (o) {
      if (self.areas[o.ref]) { kept++; return; }
      self.applyShape(o, self.transferShape(t.q, t.shape, o)); done++;
    });
    this.areasChanged('Applied the area of ' + t.ref + ' to ' + done + ' part' + (done === 1 ? '' : 's') + ' with footprint ' + t.q.package +
      (kept ? ' (' + kept + ' already had their own area and were left as they are)' : '') + '.');
  };
  // R or the button: turn the rectangle being drawn, or the selected part's area, by 45°
  Viewer.prototype.rotate45 = function () {
    var d = this.draft;
    if (d && d.mode === 'rect') { d.rot = (d.rot + 45) % 90; this.renderOverlay(); return; }
    var t = this.editTarget(); if (!t) { this.flash('Pick a part first'); return; }
    var s = t.shape;
    this.pushUndo();
    if (s.kind === 'rect') s.rot = (s.rot + 45) % 180;
    else { var c = centroid(s.pts); s.pts = s.pts.map(function (q) { var r = rot2([q[0] - c[0], q[1] - c[1]], 45); return [c[0] + r[0], c[1] + r[1]]; }); }
    this.applyShape(t.q, s); this.areasChanged('Rotated ' + t.ref + ' by 45°.');
  };
  Viewer.prototype.updateEditHint = function () {
    if (!this.drawHint || (this.draft && this.draft.mode === 'poly')) return;
    var t = this.editTarget(), d = this.draft;
    if (this.removeBtn) this.removeBtn.hidden = !(t && t.manual);
    if (this.sameBtn) {
      var same = t ? this.sameFootprint(t.q) : [];
      this.sameBtn.hidden = !same.length;
      if (same.length) this.sameBtn.textContent = 'Apply to ' + same.length + ' more with footprint ' + t.q.package;
    }
    this.drawHint.textContent = d && d.mode === 'rect'
      ? 'Drawing: press R to switch between straight and 45°.'
      : this.tab === 'schematic'
        ? 'Block shape: hold Shift and drag for a rectangle (R while dragging turns it 45°), or press "Draw polygon", click each corner, then double-click or press "Finish polygon". Part areas on the schematic come from the symbols. Esc cancels.'
        : t
          ? 'Hover area of ' + t.ref + (t.manual ? ' (yours)' : ' (estimated)') + ': drag a corner or edge to resize, the round handle to rotate in 45° steps (or press R), the inside to move it. ' +
            (t.shape.kind === 'poly' ? 'Drag a point to move it, a small circle between points to add one, an edge to move it; double-click a point to remove it. ' : '') +
            'Or hold Shift and drag to draw a new one. C copies the area, V pastes it to another selected part. Ctrl+Z undoes.'
          : 'Click a part to edit its hover area (dashed: estimated, solid: yours). With no part picked, Shift + drag or "Draw polygon" makes a block shape for blocks.json.';
  };
  Viewer.prototype.setEdit = function (on) { this.edit = !!on; this.editBox.hidden = !on; if (!on) this.cancelDraft(); this.updateEditHint(); this.renderCard(); this.renderOverlay(); };
  Viewer.prototype.toUser = function (pane, p) { var q = this.fromPane(pane, p); return [r1(q[0]), r1(q[1])]; };
  Viewer.prototype.showCoords = function (pane, p) {
    var u = this.toUser(pane, [p.x, p.y]);
    this.readout.textContent = pane.kind === 'sch'
      ? 'x: ' + u[0] + ' mm, y: ' + u[1] + ' mm on sheet "' + this.sheet.id + '"'
      : 'x: ' + u[0] + ' mm, y: ' + u[1] + ' mm (from the top-left corner, seen from the top)';
  };
  Viewer.prototype.startPoly = function () { this.draft = { pane: this.pane(), mode: 'poly', pts: [] }; this.updateDraftHint(); this.renderOverlay(); };
  Viewer.prototype.updateDraftHint = function () {
    if (this.draft && this.draft.mode === 'poly') this.drawHint.textContent = 'Drawing polygon: ' + this.draft.pts.length +
      ' point(s). Click to add corners; double-click or press "Finish shape" when done. Esc cancels.';
  };
  Viewer.prototype.closePoly = function () {
    var d = this.draft;
    if (!d || d.mode !== 'poly') return;
    while (d.pts.length > 1) {
      var a = d.pts[d.pts.length - 1], b = d.pts[d.pts.length - 2];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < d.pane.view.w * 0.01) d.pts.pop(); else break;
    }
    if (d.pts.length < 3) return;
    d.done = true; d.hover = null; this.finishDraft();
  };
  Viewer.prototype.cancelDraft = function () {
    if (!this.draft) return;
    this.draft = null;
    this.updateEditHint();
    this.renderOverlay();
  };
  Viewer.prototype.finishDraft = function () {
    var self = this, d = this.draft, pane = d.pane, shape;
    if (d.mode === 'rect') {
      shape = rectFrom(d.a, d.b, d.rot);
      if (shape.w < 0.1 || shape.h < 0.1) { this.cancelDraft(); return; }
    } else shape = { kind: 'poly', pts: d.pts.map(function (p) { return self.fromPane(pane, p); }) };
    this.draft = null;
    var it = this.selected, q = it && it.kind === 'part' && it.part.board;
    if (pane.kind !== 'sch' && q && q.side === this.side) { // a hover area for the selected part
      this.pushUndo(); this.applyShape(q, shape);
      var n = Object.keys(this.areas).length;
      this.areasChanged('Area drawn for ' + q.ref + ' (' + n + ' part' + (n > 1 ? 's' : '') + ' drawn by hand).');
      return;
    }
    var pts = shapePts(shape).map(function (p) { return [r1(p[0]), r1(p[1])]; }), body;
    if (shape.kind === 'rect' && !shape.rot) {
      var x = r1(shape.cx - shape.w / 2), y = r1(shape.cy - shape.h / 2);
      body = '"rect": [' + [x, y, r1(shape.w), r1(shape.h)].join(', ') + ']';
    } else body = '"poly": [' + pts.map(function (p) { return '[' + p.join(', ') + ']'; }).join(', ') + ']';
    var head = pane.kind === 'sch' ? '"sheet": "' + this.sheet.id + '"' : '"side": "' + this.side + '"';
    this.snippet.value = '{ ' + head + ', ' + body + ' }';
    this.updateEditHint();
    this.drawHint.textContent = 'Block shape ready below. ' + this.drawHint.textContent;
    this.renderOverlay();
  };
  function init() { document.querySelectorAll('.design-viewer').forEach(function (n) { if (!n.designViewer) new Viewer(n); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.DesignViewer = Viewer;
})();
