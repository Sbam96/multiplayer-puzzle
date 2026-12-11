import { makeShapes, renderPieces, renderPiece, pieceKind, MARGIN as M } from './jigsaw.js';
import { esc, toast, avatar, store, icons } from './ui.js';

const SP = 1.75;   // loose-pile spacing between pieces, in cell units
const SPR = 1.62;  // tidy-rows spacing
const LIFT = 30;     // touch: the piece floats this far above your finger so you can see it
const MIN_TOUCH_CELL = 46; // touch: a dragged piece never shrinks below this many pixels per cell
const HOLD_MS = 170; // touch: hold this long to pick a piece up (a quick swipe scrolls instead)
const ZOOM = { board: [12, 160], tray: [20, 220] };

const COLOUR_GROUPS = [
  ['Reds', 352, 15], ['Oranges', 15, 45], ['Yellows', 45, 70], ['Greens', 70, 160], ['Teals', 160, 200],
  ['Blues', 200, 255], ['Purples', 255, 290], ['Pinks', 290, 352]
];

export class PlayView {
  constructor(root, state, ctx) {
    this.root = root; this.ctx = ctx; this.state = state;
    this.me = state.you ? state.you.id : null;
    this.placed = new Set();
    this.lastSeq = null; this.lastTurn = null;
    this.countdownActive = false;
    this.maxZ = 1;
    this.drag = null;
    this.awaiting = null; // piece waiting for the server's verdict
    this.finalShown = false;
    this.layout = { mode: 'free', key: null };
    this.labels = [];
    this.lastTap = null;
    this.trayKey = `pz:tray:${state.id}:${this.me || 'viewer'}`;
    document.body.classList.add('playing');
    root.innerHTML = `
      <div class="play">
        <header class="topbar">
          <a href="/" class="iconbtn" data-nav title="Home" aria-label="Home">${icons.home}</a>
          <div class="titlebox"><div class="title"></div><div class="savestate" data-save>✓ Saved</div></div>
          <div class="turnpill" data-turnpill></div>
          <button class="iconbtn" data-menu aria-label="Game menu">${icons.menu}<span class="dot hidden"></span></button>
        </header>
        <div class="scores" data-scores></div>
        <div data-banner></div>
        <div class="table">
          <section class="zone board-zone">
            <div class="zone-head"><span>Board</span><span class="spacer"></span>
              <button class="btn small" data-ghost aria-pressed="true" title="Show the picture faintly on the board">Faint</button>
              <button class="btn small" data-ref>Picture</button>
              <div class="zoom" aria-label="Board zoom"><button data-zoom="board:-1" aria-label="Zoom board out">−</button><button data-zoom="board:1" aria-label="Zoom board in">+</button></div>
            </div>
            <div class="scroller" data-board-scroll><div class="board-wrap"><div class="board" data-board><div class="ghost" data-ghostimg></div><div class="snapcell hidden" data-snap></div></div></div></div>
            <img class="refpic hidden" data-refpic alt="The finished picture">
          </section>
          <section class="zone tray-zone" data-tray-zone>
            <div class="zone-head"><span>Your pieces</span><span class="hint" data-left-count></span><span class="spacer"></span>
              <div class="sortwrap">
                <button class="btn small ghost" data-sort aria-haspopup="menu" aria-expanded="false">Sort ▾</button>
                <div class="menu hidden" data-sortmenu role="menu">
                  <button role="menuitem" data-arrange="edges"><b>Rows: corners & edges first</b><span>Corners, then edges, then the middle</span></button>
                  <button role="menuitem" data-arrange="colour"><b>Rows: by colour</b><span>One group per colour family</span></button>
                  <button role="menuitem" data-arrange="shuffle"><b>Shuffle</b><span>Back to a loose pile</span></button>
                  <div class="menu-tip">Tip: double-tap a piece to see it up close.</div>
                </div>
              </div>
              <div class="zoom" aria-label="Tray zoom"><button data-zoom="tray:-1" aria-label="Zoom pieces out">−</button><button data-zoom="tray:1" aria-label="Zoom pieces in">+</button></div>
            </div>
            <div class="scroller" data-tray-scroll><div class="tray" data-tray><div data-labels></div></div></div>
          </section>
        </div>
      </div>`;
    this.$ = sel => root.querySelector(sel);
    this.boardEl = this.$('[data-board]'); this.trayEl = this.$('[data-tray]');
    this.boardScroll = this.$('[data-board-scroll]'); this.trayScroll = this.$('[data-tray-scroll]');
    this.labelsEl = this.$('[data-labels]');
    this.$('[data-menu]').onclick = () => ctx.openMenu();
    root.querySelectorAll('[data-zoom]').forEach(b => b.onclick = () => {
      const [which, dir] = b.dataset.zoom.split(':');
      const sc = this.scrollerFor(which), r = sc.getBoundingClientRect();
      this.zoomTo(which, this.scale(which) * (dir === '1' ? 1.25 : 0.8), r.left + r.width / 2, r.top + r.height / 2);
    });
    const menu = this.$('[data-sortmenu]'), sortBtn = this.$('[data-sort]');
    sortBtn.onclick = e => { e.stopPropagation(); const open = menu.classList.toggle('hidden') === false; sortBtn.setAttribute('aria-expanded', open); };
    this.onDocClick = e => { if (!e.target.closest('.sortwrap')) { menu.classList.add('hidden'); sortBtn.setAttribute('aria-expanded', 'false'); } };
    document.addEventListener('click', this.onDocClick);
    root.querySelectorAll('[data-arrange]').forEach(b => b.onclick = () => { menu.classList.add('hidden'); this.arrange(b.dataset.arrange); });
    // faint picture on the board, on by default, remembered per device
    this.ghostOn = store.get('pz:ghost') !== false;
    const gb = this.$('[data-ghost]');
    const applyGhost = () => { this.boardEl.classList.toggle('ghost-on', this.ghostOn); gb.setAttribute('aria-pressed', this.ghostOn); };
    gb.onclick = () => { this.ghostOn = !this.ghostOn; store.set('pz:ghost', this.ghostOn); applyGhost(); };
    this.$('[data-ghostimg]').style.backgroundImage = `url("${ctx.imageUrl}")`;
    applyGhost();
    const ref = this.$('[data-refpic]');
    ref.src = ctx.imageUrl;
    this.$('[data-ref]').onclick = () => ref.classList.toggle('hidden');
    ref.onclick = () => ref.classList.add('hidden');
    this.bindZoomGestures(this.boardScroll, 'board');
    this.bindZoomGestures(this.trayScroll, 'tray');
    this.onTouchMove = e => { if ((this.drag && this.drag.active) || this.pinch) e.preventDefault(); };
    document.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.onResize = () => { if (this.layout.mode === 'rows') this.applyRows(); else this.layoutSizes(); };
    window.addEventListener('resize', this.onResize);
    this.onKey = e => { if (e.key === 'Escape') document.querySelector('.overlay[data-inspect]')?.remove(); };
    document.addEventListener('keydown', this.onKey);
    this.boardEl.insertAdjacentHTML('beforeend', '<div data-cutting style="position:relative;color:#fff;padding:24px;opacity:.8">Cutting the pieces…</div>');
    this.ready = this.loadPieces().then(() => this.update(this.state));
    this.clock = setInterval(() => this.renderClock(), 20000);
    this.lastEventT = (state.events || []).reduce((m, e) => Math.max(m, e.t), 0);
    this.renderChrome(state);
  }

  destroy() {
    clearInterval(this.clock);
    document.removeEventListener('touchmove', this.onTouchMove);
    document.removeEventListener('click', this.onDocClick);
    document.removeEventListener('keydown', this.onKey);
    window.removeEventListener('resize', this.onResize);
    document.body.classList.remove('playing');
    if (this.drag && this.drag.el) this.drag.el.remove();
    document.querySelector('.overlay[data-inspect]')?.remove();
  }

  scale(which) { return which === 'tray' ? this.T : this.S; }
  scrollerFor(which) { return which === 'tray' ? this.trayScroll : this.boardScroll; }

  async loadPieces() {
    const img = new Image();
    img.src = this.ctx.imageUrl;
    await img.decode();
    this.img = img;
    const { cols, rows, seed } = this.state;
    this.shapes = makeShapes(cols, rows, seed);
    this.pieces = renderPieces(img, this.shapes);
    this.boardEl.querySelector('[data-cutting]')?.remove();
    const total = cols * rows;
    // board starts fitted to view; the tray starts at a comfortable handling size
    const bw = this.boardScroll.clientWidth - 48, bh = this.boardScroll.clientHeight - 48;
    const fit = Math.floor(Math.min(bw / cols, bh / rows));
    const coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;
    this.S = Math.max(coarse ? 28 : 16, Math.min(90, fit)); // on phones keep squares big enough to hit; the board scrolls
    const saved = store.get(this.trayKey);
    const ok = saved && (saved.v === 1 || saved.v === 2) && saved.cols === cols;
    this.T = ok && saved.T ? saved.T : Math.max(total >= 300 ? 36 : 44, Math.min(80, this.S));
    this.pos = ok ? saved.pos : null;
    if (ok && saved.layout) this.layout = saved.layout;
    if (ok && saved.labels) this.labels = saved.labels;
    if (!this.pos) { this.pos = {}; this.scatter(Array.from({ length: total }, (_, i) => i)); }
    this.maxZ = Math.max(1, ...Object.values(this.pos).map(p => p[2] || 1));
    for (const el of this.pieces) this.bindPiece(el);
    if (!store.get('pz:tip:inspect')) { store.set('pz:tip:inspect', 1); setTimeout(() => toast('Tip: double-tap a piece to see it up close. Use Sort to tidy your pieces into rows.'), 1500); }
  }

  trayIds() { return Object.keys(this.pos).map(Number).filter(id => !this.placed.has(id)); }
  perRow(spacing) { return Math.max(2, Math.floor(((this.trayScroll.clientWidth || 320) / this.T - 0.3) / spacing)); }

  // Loose pile: a shuffled, slightly jittered grid sized to the tray's width.
  scatter(ids) {
    const perRow = this.perRow(SP);
    const order = ids.slice();
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    order.forEach((id, i) => {
      const jx = (Math.random() - 0.5) * 0.25, jy = (Math.random() - 0.5) * 0.25;
      this.pos[id] = [0.45 + (i % perRow) * SP + jx, 0.45 + Math.floor(i / perRow) * SP + jy, 1];
    });
    this.layout = { mode: 'free', key: null };
    this.labels = [];
  }

  colourGroup(id) {
    const { h, s, l } = this.pieces[id].colour;
    if (s < 0.18 || l < 0.12 || l > 0.9) return l < 0.45 ? 'Darks & greys' : 'Lights & greys';
    const g = COLOUR_GROUPS.find(([, a, b]) => a > b ? (h >= a || h < b) : (h >= a && h < b));
    return g ? g[0] : 'Reds';
  }

  groups(key) {
    const ids = this.trayIds();
    const byHue = (a, b) => { const A = this.pieces[a].colour, B = this.pieces[b].colour; return (A.h - B.h) || (A.l - B.l); };
    if (key === 'edges') {
      return [['Corners', 'corner'], ['Edges', 'edge'], ['Middle', 'middle']]
        .map(([label, kind]) => ({ label, ids: ids.filter(id => pieceKind(this.shapes, id) === kind).sort(byHue) }))
        .filter(g => g.ids.length);
    }
    const names = [...COLOUR_GROUPS.map(g => g[0]), 'Lights & greys', 'Darks & greys'];
    const map = new Map(names.map(n => [n, []]));
    for (const id of ids) map.get(this.colourGroup(id)).push(id);
    return names.map(label => {
      const g = map.get(label).sort((a, b) => this.pieces[a].colour.l - this.pieces[b].colour.l);
      const avg = g.length ? g.reduce((acc, id) => acc.map((v, i) => v + this.pieces[id].colour.rgb[i]), [0, 0, 0]).map(v => Math.round(v / g.length)) : null;
      return { label, ids: g, swatch: avg && `rgb(${avg.join(',')})` };
    }).filter(g => g.ids.length);
  }

  // Tidy rows with a label per group. Reflows to the tray's width, so it re-runs on zoom and resize.
  applyRows() {
    const perRow = this.perRow(SPR);
    const labelH = Math.max(0.5, 26 / this.T);
    let y = 0.15;
    this.labels = [];
    for (const g of this.groups(this.layout.key)) {
      this.labels.push({ text: g.label, n: g.ids.length, y, swatch: g.swatch || null });
      y += labelH;
      g.ids.forEach((id, i) => { this.pos[id] = [0.4 + (i % perRow) * SPR, y + 0.35 + Math.floor(i / perRow) * SPR, 1]; });
      y += Math.ceil(g.ids.length / perRow) * SPR + 0.25;
    }
    this.maxZ = 1;
    this.layoutSizes();
    this.saveTray();
  }

  arrange(how) {
    if (how === 'shuffle') { this.scatter(this.trayIds()); this.layoutSizes(); this.saveTray(); toast('Pieces shuffled'); }
    else {
      this.layout = { mode: 'rows', key: how };
      this.applyRows();
      toast(how === 'edges' ? 'Sorted: corners, edges, then the middle' : 'Sorted into rows by colour');
    }
    this.trayScroll.scrollTo({ top: 0, left: 0 });
  }

  saveTray() {
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => store.set(this.trayKey, { v: 2, cols: this.state.cols, pos: this.pos, T: this.T, layout: this.layout, labels: this.labels }), 250);
  }

  // Zooms the board or the tray, keeping the point under the finger/cursor/centre still.
  zoomTo(which, target, cx, cy, reflow = true) {
    const [lo, hi] = ZOOM[which];
    const old = this.scale(which);
    const next = Math.max(lo, Math.min(hi, Math.round(target)));
    if (next === old || !this.pieces) return;
    const sc = this.scrollerFor(which), r = sc.getBoundingClientRect();
    const fx = sc.scrollTop / Math.max(1, sc.scrollHeight);
    const px = cx - r.left + sc.scrollLeft, py = cy - r.top + sc.scrollTop;
    if (which === 'tray') this.T = next; else this.S = next;
    const k = next / old;
    if (which === 'tray' && this.layout.mode === 'rows' && reflow) {
      this.applyRows();
      sc.scrollTop = fx * sc.scrollHeight; // rows reflow, so keep the same share of the way down
    } else {
      this.layoutSizes();
      sc.scrollLeft = px * k - (cx - r.left); sc.scrollTop = py * k - (cy - r.top);
    }
    if (which === 'tray') this.saveTray();
  }

  bindZoomGestures(sc, which) {
    sc.addEventListener('wheel', e => {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); this.zoomTo(which, this.scale(which) * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX, e.clientY); }
    }, { passive: false });
    const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = t => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
    sc.addEventListener('touchstart', e => {
      if (e.touches.length === 2 && !(this.drag && this.drag.active)) {
        this.cancelHold();
        this.pinch = { which, d0: dist(e.touches), s0: this.scale(which) };
      }
    }, { passive: true });
    sc.addEventListener('touchmove', e => {
      const p = this.pinch;
      if (!p || p.which !== which || e.touches.length !== 2) return;
      e.preventDefault();
      const [cx, cy] = mid(e.touches), target = p.s0 * dist(e.touches) / p.d0;
      if (p.raf) cancelAnimationFrame(p.raf);
      p.raf = requestAnimationFrame(() => this.zoomTo(which, target, cx, cy, false));
    }, { passive: false });
    const end = e => {
      if (!this.pinch || this.pinch.which !== which || e.touches.length >= 2) return;
      this.pinch = null;
      if (which === 'tray' && this.layout.mode === 'rows') this.applyRows();
    };
    sc.addEventListener('touchend', end); sc.addEventListener('touchcancel', end);
  }

  setPos(el, x, y, s) {
    const size = (1 + 2 * M) * s;
    el.style.width = size + 'px'; el.style.height = size + 'px';
    el.style.left = (x - M) * s + 'px'; el.style.top = (y - M) * s + 'px';
  }

  layoutSizes() {
    if (!this.pieces) return;
    const { cols, rows } = this.state, S = this.S, T = this.T;
    this.boardEl.style.width = cols * S + 'px'; this.boardEl.style.height = rows * S + 'px';
    let maxX = 0, maxY = 0;
    for (const el of this.pieces) {
      const id = +el.dataset.id;
      if (this.placed.has(id)) { this.setPos(el, id % cols, Math.floor(id / cols), S); continue; }
      const p = this.pos[id]; if (!p) continue;
      if (!el.classList.contains('dragging')) { this.setPos(el, p[0], p[1], T); el.style.zIndex = p[2] || 1; }
      maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]);
    }
    for (const l of this.labels) maxY = Math.max(maxY, l.y);
    this.labelsEl.innerHTML = this.labels.map(l => `<div class="traylabel" style="top:${l.y * T}px">${l.swatch ? `<i class="swatch" style="background:${l.swatch}"></i>` : ''}${esc(l.text)} <span>${l.n}</span></div>`).join('');
    this.trayEl.style.width = Math.max(this.trayScroll.clientWidth, (maxX + 1 + M + 0.3) * T) + 'px';
    this.trayEl.style.height = Math.max(this.trayScroll.clientHeight, (maxY + 2.6) * T) + 'px';
    const left = this.pieces.length - this.placed.size;
    this.$('[data-left-count]').textContent = `· ${left} left`;
  }

  isMyTurn() { return this.state.status === 'playing' && this.state.turn === this.me && this.state.you && this.state.you.status === 'active'; }

  // ---------- inspecting ----------
  onTap(id) {
    const now = Date.now();
    if (this.lastTap && this.lastTap.id === id && now - this.lastTap.t < 380) { this.lastTap = null; this.inspect(id); }
    else this.lastTap = { id, t: now };
  }

  inspect(id) {
    document.querySelector('.overlay[data-inspect]')?.remove();
    const kind = pieceKind(this.shapes, id);
    const px = Math.min(300, Math.floor(Math.min(window.innerWidth * 0.75, window.innerHeight * 0.5) / (1 + 2 * M)));
    const cv = renderPiece(this.img, this.shapes, id, Math.max(px * (window.devicePixelRatio || 1), 120));
    cv.className = 'inspect-piece';
    cv.style.width = cv.style.height = (px * (1 + 2 * M)) + 'px';
    const ov = document.createElement('div');
    ov.className = 'overlay'; ov.dataset.inspect = '';
    ov.innerHTML = `<div class="inspect" role="dialog" aria-label="Piece up close">
      <div class="inspect-stage"></div>
      <p><b>${kind === 'corner' ? 'Corner piece' : kind === 'edge' ? 'Edge piece' : 'Middle piece'}</b><br><span class="hint">Tap anywhere to close</span></p></div>`;
    ov.querySelector('.inspect-stage').appendChild(cv);
    // phones send a click right after the second tap; ignore it so the inspector doesn't close at once
    const opened = Date.now();
    ov.onclick = () => { if (Date.now() - opened > 450) ov.remove(); };
    document.body.appendChild(ov);
  }

  // ---------- dragging ----------
  bindPiece(el) {
    el.addEventListener('pointerdown', e => {
      if (e.button > 0 || this.drag || this.pinch || !el.parentElement || el.parentElement !== this.trayEl) return;
      if (!this.state.you || this.state.you.status !== 'active' || this.state.status === 'finished') return;
      const id = +el.dataset.id;
      if (this.awaiting === id) return;
      const d = { el, id, pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, t0: Date.now(), active: false, moved: 0, touch: e.pointerType !== 'mouse' };
      this.drag = d;
      // listen on the window so the drag survives the piece moving between containers
      const move = ev => {
        if (ev.pointerId !== d.pointerId || this.drag !== d) return;
        d.lastEvent = ev;
        d.moved = Math.max(d.moved, Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy));
        if (!d.active) {
          if (d.moved > 8) this.cancelHold(); // it's a scroll, let it be
          return;
        }
        ev.preventDefault();
        this.moveDrag(ev);
      };
      const up = ev => {
        if (ev.pointerId !== d.pointerId) return;
        cleanup();
        if (this.drag !== d) return;
        const tap = d.moved < 6 && Date.now() - d.t0 < 320;
        if (d.active) this.endDrag(ev); else this.cancelHold();
        if (tap) this.onTap(id);
      };
      const cancel = ev => {
        if (ev.pointerId !== d.pointerId) return;
        cleanup();
        if (this.drag !== d) return;
        if (d.active) { this.drag = null; this.showSnap(null); this.returnToTray(d.el, d.id); }
        else this.cancelHold();
      };
      const cleanup = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); };
      d.cleanup = cleanup;
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      if (e.pointerType === 'mouse') { e.preventDefault(); this.beginDrag(e); }
      else {
        el.classList.add('hold');
        d.timer = setTimeout(() => { if (this.drag === d && !d.active && !this.pinch) { navigator.vibrate && navigator.vibrate(8); this.beginDrag(d.lastEvent || e); } }, HOLD_MS);
      }
    });
    el.addEventListener('contextmenu', e => e.preventDefault());
  }

  cancelHold() {
    const d = this.drag; if (!d) return;
    clearTimeout(d.timer); d.el.classList.remove('hold');
    if (!d.active) { d.cleanup && d.cleanup(); this.drag = null; }
  }

  beginDrag(e) {
    const d = this.drag; if (!d) return;
    d.el.classList.remove('hold');
    const r = d.el.getBoundingClientRect();
    d.ox = d.sx - r.left; d.oy = d.sy - r.top;
    d.scale = this.T;
    if (d.touch) this.liftOffsets(d);
    d.active = true;
    d.el.classList.add('dragging');
    document.body.appendChild(d.el);
    d.el.style.left = r.left + 'px'; d.el.style.top = r.top + 'px';
    this.moveDrag(e);
  }

  // On touch the piece sits centred just above the finger, so the finger never hides it.
  liftOffsets(d) {
    const size = (1 + 2 * M) * d.scale;
    d.ox = size / 2; d.oy = size / 2 + LIFT + size * 0.25;
  }

  moveDrag(e) {
    const d = this.drag;
    const sr = this.boardScroll.getBoundingClientRect();
    // the piece grows or shrinks to match whichever area it's over (board and tray zoom separately)
    const overBoard = this.inRect([e.clientX, e.clientY - (d.touch ? LIFT : 0)], sr);
    const want = overBoard ? (d.touch ? Math.max(this.S, MIN_TOUCH_CELL) : this.S) : this.T;
    if (want !== d.scale) {
      const k = want / d.scale;
      d.scale = want;
      if (d.touch) this.liftOffsets(d); else { d.ox *= k; d.oy *= k; }
      const size = (1 + 2 * M) * want;
      d.el.style.width = size + 'px'; d.el.style.height = size + 'px';
    }
    d.el.style.left = (e.clientX - d.ox) + 'px'; d.el.style.top = (e.clientY - d.oy) + 'px';
    // nudge the board along when dragging near its edge (after a moment, so entering from the tray doesn't scroll it)
    if (overBoard) {
      d.boardSince = d.boardSince || Date.now();
      if (Date.now() - d.boardSince > 350) {
        const edge = 40, step = 12;
        const dx = e.clientX < sr.left + edge ? -step : e.clientX > sr.right - edge ? step : 0;
        const dy = e.clientY < sr.top + edge ? -step : e.clientY > sr.bottom - edge ? step : 0;
        if (dx || dy) this.boardScroll.scrollBy(dx, dy);
      }
    } else d.boardSince = 0;
    this.showSnap(d.el);
  }

  // The board cell a dragged piece would drop into (its centre's nearest cell), or null.
  snapTarget(el) {
    if (!this.pieceOverBoard(el)) return null;
    const [cx, cy] = this.pieceCenter(el), br = this.boardEl.getBoundingClientRect();
    const { cols, rows } = this.state;
    const col = Math.max(0, Math.min(cols - 1, Math.round((cx - br.left) / this.S - 0.5)));
    const row = Math.max(0, Math.min(rows - 1, Math.round((cy - br.top) / this.S - 0.5)));
    return { col, row };
  }

  showSnap(el) {
    const snap = this.$('[data-snap]');
    const t = el && this.isMyTurn() && !this.countdownActive ? this.snapTarget(el) : null;
    this.boardEl.classList.toggle('droptarget', !!t);
    if (!t) { snap.classList.add('hidden'); return; }
    const S = this.S;
    Object.assign(snap.style, { left: t.col * S + 'px', top: t.row * S + 'px', width: S + 'px', height: S + 'px' });
    snap.classList.remove('hidden');
  }

  pieceCenter(el) { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }
  inRect([x, y], r) { return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; }
  pieceOverBoard(el) {
    const c = this.pieceCenter(el);
    return this.inRect(c, this.boardEl.getBoundingClientRect()) && this.inRect(c, this.boardScroll.getBoundingClientRect());
  }

  endDrag(e) {
    const d = this.drag; this.drag = null;
    this.showSnap(null);
    const el = d.el, id = d.id;
    const [cx, cy] = this.pieceCenter(el);
    if (this.pieceOverBoard(el)) {
      if (this.state.status !== 'playing') { toast('The game has not started yet.'); return this.returnToTray(el, id); }
      if (!this.isMyTurn()) { toast("It's not your turn yet. Your pieces are safe."); return this.returnToTray(el, id); }
      if (this.countdownActive) { toast('Get ready… your turn starts in a moment.'); return this.returnToTray(el, id); }
      // drop into the highlighted cell
      const t = this.snapTarget(el);
      const x = t.col, y = t.row;
      const br = this.boardEl.getBoundingClientRect();
      Object.assign(el.style, { width: (1 + 2 * M) * this.S + 'px', height: (1 + 2 * M) * this.S + 'px', left: br.left + (x - M) * this.S + 'px', top: br.top + (y - M) * this.S + 'px' });
      this.awaiting = id;
      el.classList.add('pending');
      this.ctx.socket.emit('place', { pieceId: id, x, y }, res => {
        el.classList.remove('pending');
        this.awaiting = null;
        if (!res || !res.ok) { toast(res && res.error || 'That did not go through.', 'bad'); if (!this.placed.has(id)) this.returnToTray(el, id); return; }
        const solo = this.state.players.filter(p => p.status === 'active').length <= 1;
        if (res.correct) {
          if (res.finished) toast('Last piece! The puzzle is complete.', 'good');
          else if (!solo) toast('Nice one! Go again.', 'good', 1600); // on your own the piece clicking in says it all
        } else {
          this.returnToTray(el, id);
          const next = this.state.players.find(p => p.id === this.state.turn);
          if (!solo && next && next.id !== this.me) toast(`Not quite. ${next.name}'s turn now.`, 'bad', 2200);
          else toast('Not quite', 'bad', 1200);
        }
      });
      return;
    }
    if (this.inRect([e.clientX, e.clientY], this.trayScroll.getBoundingClientRect())) {
      // free move inside your own sorting area, never counts as a turn
      const tr = this.trayEl.getBoundingClientRect();
      const x = Math.max(M, (cx - tr.left) / this.T - 0.5), y = Math.max(M, (cy - tr.top) / this.T - 0.5);
      const p = this.pos[id];
      if (d.moved >= 6) { this.pos[id] = [x, y, ++this.maxZ]; this.layout.mode = 'free'; }
      else if (p) p[2] = ++this.maxZ;
      this.attachToTray(el, id);
      this.saveTray();
      return;
    }
    this.returnToTray(el, id);
  }

  attachToTray(el, id) {
    el.classList.remove('dragging', 'returning', 'pending', 'hold');
    this.trayEl.appendChild(el);
    const p = this.pos[id];
    this.setPos(el, p[0], p[1], this.T); el.style.zIndex = p[2] || 1;
    this.layoutSizes();
  }

  // Animates a piece back to where it was picked up from.
  returnToTray(el, id) {
    const p = this.pos[id];
    if (!el.classList.contains('dragging')) { this.attachToTray(el, id); return; }
    const tr = this.trayEl.getBoundingClientRect(), T = this.T;
    el.classList.add('returning');
    requestAnimationFrame(() => {
      el.style.width = el.style.height = (1 + 2 * M) * T + 'px';
      el.style.left = tr.left + (p[0] - M) * T + 'px'; el.style.top = tr.top + (p[1] - M) * T + 'px';
    });
    setTimeout(() => { if (!this.placed.has(id)) this.attachToTray(el, id); }, 270);
  }

  // ---------- state ----------
  update(state) {
    this.state = state;
    this.stateAt = Date.now();
    this.renderChrome(state);
    if (!this.pieces) return;
    const fresh = [];
    for (const id of state.placed) if (!this.placed.has(id)) { this.placed.add(id); fresh.push(id); }
    for (const id of fresh) {
      const el = this.pieces[id];
      el.classList.remove('dragging', 'returning', 'pending', 'hold');
      el.style.zIndex = 1;
      this.boardEl.appendChild(el);
      delete this.pos[id];
      if (this.lastSeq !== null) { el.classList.add('just'); setTimeout(() => el.classList.remove('just'), 600); }
    }
    for (const el of this.pieces) {
      const id = +el.dataset.id;
      if (!this.placed.has(id) && !el.parentElement) this.trayEl.appendChild(el);
    }
    if (fresh.length) {
      // keep group counts honest; the gap a piece leaves closes next time the rows reflow
      if (this.layout.mode === 'rows') for (const l of this.labels) l.n = (this.groups(this.layout.key).find(g => g.label === l.text) || { ids: [] }).ids.length;
      this.saveTray();
    }
    this.layoutSizes();
    const hideTray = !state.you || state.you.status !== 'active' || state.status === 'finished';
    this.$('[data-tray-zone]').classList.toggle('hidden', hideTray);
    this.root.querySelector('.table').classList.toggle('solo', hideTray);

    // turn hand-over: on-screen countdown if the turn has just come to me while I'm here
    const mine = this.isMyTurn();
    if (this.lastSeq !== null && state.turnSeq !== this.lastSeq && mine && this.lastTurn !== this.me) this.countdown();
    else if (this.lastSeq === null && mine) toast("It's your turn. Place a piece.");
    this.lastSeq = state.turnSeq; this.lastTurn = state.turn;

    // tell everyone when a turn was skipped for running out of time
    for (const e of state.events || []) if (e.t > this.lastEventT) { this.lastEventT = e.t; if (e.type === 'skip') toast(e.text, 'bad'); }

    if (state.status === 'finished' && !this.finalShown) { this.finalShown = true; setTimeout(() => this.ctx.showFinal(), fresh.length ? 900 : 0); }
  }

  setConnected(ok) {
    const el = this.$('[data-save]');
    el.textContent = ok ? '✓ Saved' : 'Reconnecting…';
    el.classList.toggle('offline', !ok);
  }

  fmtLeft(ms) {
    if (ms <= 0) return 'time up';
    if (this.state.hourMs !== 3600000) return Math.ceil(ms / 1000) + 's'; // test clock
    const mins = Math.ceil(ms / 60000), h = Math.floor(mins / 60), m = mins % 60;
    return h ? `${h}h ${m}m` : `${m}m`;
  }

  // Shows how long the current player has left, and warns me when my own time is running low.
  renderClock() {
    const s = this.state, pill = this.$('[data-turnpill]');
    const warnEl = this.$('[data-timewarn]');
    if (s.status !== 'playing' || !s.turnDeadline) { warnEl && warnEl.remove(); return; }
    const skew = s.serverNow - (this.stateAt || Date.now());
    const left = s.turnDeadline - (Date.now() + skew);
    const turnP = s.players.find(p => p.id === s.turn);
    const base = this.isMyTurn() ? 'Your turn' : turnP ? `${turnP.name}'s turn` : 'Waiting';
    pill.textContent = `${base} · ${this.fmtLeft(left)} left`;
    const warnMs = Math.min(s.warnBeforeHours * s.hourMs, s.turnHours * s.hourMs / 2);
    const low = this.isMyTurn() && left <= warnMs;
    pill.classList.toggle('low', low);
    if (low && !warnEl) {
      const b = document.createElement('div');
      b.className = 'banner warn'; b.dataset.timewarn = '';
      this.$('[data-scores]').after(b);
    }
    const w = this.$('[data-timewarn]');
    if (low) w.textContent = `You have ${this.fmtLeft(left)} left to make a move, or your turn will be skipped.`;
    else if (w) w.remove();
  }

  countdown() {
    this.countdownActive = true;
    const ov = document.createElement('div');
    ov.className = 'countdown';
    document.body.appendChild(ov);
    let n = 5;
    const tick = () => {
      if (n > 0) { ov.innerHTML = `<div class="n">${n}</div>`; n--; setTimeout(tick, 1000); }
      else {
        ov.innerHTML = `<div class="msg">It's your turn!<br>Place a piece.</div>`;
        this.countdownActive = false;
        setTimeout(() => ov.remove(), 1400);
      }
    };
    tick();
  }

  renderChrome(state) {
    this.$('.title').textContent = state.name;
    const pill = this.$('[data-turnpill]');
    const turnP = state.players.find(p => p.id === state.turn);
    pill.classList.toggle('mine', this.isMyTurn());
    pill.textContent = state.status === 'finished' ? 'Finished' : this.isMyTurn() ? 'Your turn' : turnP ? `${turnP.name}'s turn` : 'Waiting';
    const order = [...state.order, ...state.players.map(p => p.id).filter(id => !state.order.includes(id))];
    const shown = order.map(id => state.players.find(p => p.id === id)).filter(p => p && p.status !== 'pending' && p.status !== 'declined');
    this.$('[data-scores]').innerHTML = shown.map(p => `
      <div class="score ${p.id === state.turn ? 'turn' : ''} ${p.status === 'left' ? 'left' : ''}" data-player="${p.id}">
        ${avatar(p)}<span>${esc(p.name)}${p.id === this.me ? ' (you)' : ''}</span><b>${p.score}</b>${p.status === 'left' ? '<span class="tag">left game</span>' : ''}
      </div>`).join('');
    const pending = state.you && state.you.isHost && state.players.some(p => p.status === 'pending');
    this.$('[data-menu] .dot').classList.toggle('hidden', !pending);
    this.ctx.renderBanner && this.ctx.renderBanner(this.$('[data-banner]'), state);
    this.renderClock();
  }
}
