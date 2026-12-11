import { esc, toast, avatar, store, logo, copy } from './ui.js';
import { PlayView } from './play.js';
import { checkImage, warmUp } from './filter.js';

const app = document.getElementById('app');
const PIECE_OPTIONS = { 50: [[10, 5], [5, 10]], 100: [[10, 10], [20, 5], [5, 20], [25, 4], [4, 25]], 300: [[20, 15], [15, 20], [25, 12], [12, 25], [30, 10], [10, 30]], 500: [[25, 20], [20, 25], [50, 10], [10, 50]] };
const ACCEPT = ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'];
let current = null; // active game controller

function gridFor(pieces, aspect) {
  let best = PIECE_OPTIONS[pieces][0], bd = Infinity;
  for (const [c, r] of PIECE_OPTIONS[pieces]) { const d = Math.abs(Math.log((c / r) / aspect)); if (d < bd) { bd = d; best = [c, r]; } }
  return { cols: best[0], rows: best[1] };
}

function go(path) { history.pushState({}, '', path); route(); }
window.addEventListener('popstate', route);
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-nav]');
  if (a && a.origin === location.origin) { e.preventDefault(); go(a.pathname); }
});

function route() {
  if (current) { current.destroy(); current = null; }
  document.body.classList.remove('playing');
  const m = location.pathname.match(/^\/g\/([A-Za-z0-9_-]+)/);
  if (m) { current = new GameController(m[1]); return; }
  if (location.pathname === '/new') return createView();
  homeView();
}

const brand = `<a href="/" data-nav class="brand">${logo}<span>Multiplayer Puzzle</span></a>`;

function homeView() {
  app.innerHTML = `<div class="page">${brand}
    <div class="hero"><h1>A jigsaw you build together, one piece at a time.</h1>
    <p>Upload a photo and play on your own, or invite up to four friends and take turns over days. Get a piece right and you go again. Miss, and it's the next person's turn.</p></div>
    <div class="row" style="margin-top:24px"><a href="/new" data-nav class="btn primary">Create a puzzle</a></div>
    <ul class="rules">
      <li><b>1</b><span>Pick a picture and how many pieces: 50, 100, 300 or 500.</span></li>
      <li><b>2</b><span>Play solo, or share the link, a QR code or an email invite. Ideal for two, up to five can play.</span></li>
      <li><b>3</b><span>Sort your own pieces any time. On your turn, drop one on the board.</span></li>
      <li><b>4</b><span>Most correct pieces when the puzzle is finished wins.</span></li>
    </ul></div>`;
}

function createView() {
  const saved = store.get('pz:me') || {};
  app.innerHTML = `<div class="page">${brand}
    <h1>Create a puzzle</h1>
    <form class="card stack" data-form novalidate>
      <label class="field"><span>Your name</span><input type="text" name="hostName" maxlength="24" autocomplete="nickname" value="${esc(saved.name || '')}" required></label>
      <label class="field"><span>Your email <small>(optional, for "your turn" alerts)</small></span><input type="email" name="hostEmail" maxlength="120" autocomplete="email" value="${esc(saved.email || '')}"></label>
      <label class="field"><span>Puzzle name <small>(optional)</small></span><input type="text" name="name" maxlength="40" placeholder="e.g. Summer in Lisbon"></label>
      <div class="field"><span style="display:block;font-weight:600;font-size:14px;margin-bottom:6px">Picture</span>
        <input type="file" accept="image/*" data-file class="hidden">
        <div class="drop" data-drop role="button" tabindex="0"><div><strong>Choose a picture</strong><div class="hint">JPEG, PNG or a photo from your phone</div></div></div>
        <div class="preview hidden" data-preview><canvas data-canvas></canvas><svg class="grid" data-grid preserveAspectRatio="none"></svg></div>
        <div class="status-line hidden" data-filter-status></div>
        <button type="button" class="btn small ghost hidden" data-change style="margin-top:8px">Choose a different picture</button>
      </div>
      <div class="field"><span style="display:block;font-weight:600;font-size:14px;margin-bottom:6px">Number of pieces</span>
        <div class="seg" data-seg>${[50, 100, 300, 500].map(n => `<button type="button" data-n="${n}" aria-pressed="${n === 100}">${n}</button>`).join('')}</div>
        <div class="hint" data-gridhint style="margin-top:6px"></div>
      </div>
      <div class="field"><span style="display:block;font-weight:600;font-size:14px;margin-bottom:6px">Time per turn</span>
        <div class="seg" data-turnseg>${[6, 12, 24, 48].map(n => `<button type="button" data-h="${n}" aria-pressed="${n === 12}">${n} hrs</button>`).join('')}</div>
        <div class="hint" style="margin-top:6px">Each player has this long to make a move, with a reminder 2 hours before. If time runs out, their turn is skipped. If everyone is skipped in a row, the game closes and everyone gets the results.</div>
      </div>
      <div class="error" data-error></div>
      <button class="btn primary block" data-submit type="submit">Create puzzle</button>
    </form></div>`;
  const $ = s => app.querySelector(s);
  const file = $('[data-file]');
  let pieces = 100, turnHours = 12, img = null, filter = null, grid = null, checking = false;
  // start loading the picture check in the background; it runs in a worker so the page never freezes
  setTimeout(() => warmUp(), 800);
  const W = im => im.naturalWidth || im.width, H = im => im.naturalHeight || im.height;
  const openPicker = () => file.click();
  $('[data-drop]').onclick = openPicker;
  $('[data-drop]').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); } };
  $('[data-change]').onclick = openPicker;
  const err = m => { $('[data-error]').textContent = m || ''; };
  const status = (html, cls = '') => { const s = $('[data-filter-status]'); s.className = 'status-line ' + cls; s.innerHTML = html; };

  app.querySelectorAll('[data-turnseg] button').forEach(b => b.onclick = () => {
    turnHours = +b.dataset.h;
    app.querySelectorAll('[data-turnseg] button').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
  app.querySelectorAll('[data-seg] button').forEach(b => b.onclick = () => {
    pieces = +b.dataset.n;
    app.querySelectorAll('[data-seg] button').forEach(x => x.setAttribute('aria-pressed', x === b));
    if (img) drawCrop();
  });

  // Crops the picture to the exact shape of the chosen grid, so every piece is square.
  function drawCrop() {
    const aspect = W(img) / H(img);
    grid = gridFor(pieces, aspect);
    const target = grid.cols / grid.rows;
    let sw = W(img), sh = H(img);
    if (aspect > target) sw = sh * target; else sh = sw / target;
    const sx = (W(img) - sw) / 2, sy = (H(img) - sh) / 2;
    const scale = Math.min(1, 1600 / Math.max(sw, sh));
    const cv = $('[data-canvas]');
    cv.width = Math.round(sw * scale); cv.height = Math.round(sh * scale);
    cv.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
    const g = $('[data-grid]');
    g.setAttribute('viewBox', `0 0 ${grid.cols} ${grid.rows}`);
    let lines = '';
    for (let c = 1; c < grid.cols; c++) lines += `<line x1="${c}" y1="0" x2="${c}" y2="${grid.rows}"/>`;
    for (let r = 1; r < grid.rows; r++) lines += `<line x1="0" y1="${r}" x2="${grid.cols}" y2="${r}"/>`;
    g.innerHTML = `<g stroke="rgba(255,255,255,.45)" stroke-width="0.03" vector-effect="non-scaling-stroke">${lines}</g>`;
    $('[data-gridhint]').textContent = `${grid.cols} × ${grid.rows} grid. The picture is cropped to fit.`;
  }

  file.onchange = async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    err('');
    const typeOk = ACCEPT.includes(f.type) || (!f.type && /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name));
    if (!typeOk) { err('That file is not a picture. Please choose a JPEG, PNG or a photo from your phone.'); return; }
    if (f.size > 30 * 1024 * 1024) { err('That picture is too large (30 MB max).'); return; }
    status('<span class="spinner"></span> Opening the picture…');
    $('[data-filter-status]').classList.remove('hidden');
    let im = null;
    // decode big phone photos in the background where the browser supports it (also respects rotation)
    try { if (window.createImageBitmap) im = await createImageBitmap(f); } catch { im = null; }
    if (!im) {
      const url = URL.createObjectURL(f);
      try { const el = new Image(); el.src = url; await el.decode(); im = el; }
      catch { status('', 'hidden'); err("We couldn't open that picture on this device. Try saving it as a JPEG or PNG first."); return; }
    }
    if (W(im) < 200 || H(im) < 200) { status('', 'hidden'); err('That picture is too small. Please use one at least 200 pixels across.'); return; }
    img = im; filter = null;
    $('[data-drop]').classList.add('hidden'); $('[data-preview]').classList.remove('hidden'); $('[data-change]').classList.remove('hidden');
    drawCrop();
    runCheck(im);
  };

  async function runCheck(im) {
    checking = true;
    status('<span class="spinner"></span> Checking the picture… <span class="hint">(a few seconds)</span>');
    try {
      const v = await checkImage(im);
      if (img !== im) return;
      filter = v;
      if (v.passed) status('✓ Picture looks good', 'ok');
      else status("✕ This picture can't be used. Please choose another one.", 'error');
    } catch (e) {
      console.error(e);
      if (img !== im) return;
      filter = null;
      status(`Couldn't finish the picture check. <button type="button" class="btn small" data-retry>Try again</button>`, 'error');
      $('[data-retry]').onclick = () => runCheck(im);
    } finally { if (img === im) checking = false; }
  }

  // makes the upload only when needed, without blocking the page
  function pictureData() {
    const cv = $('[data-canvas]');
    return new Promise((resolve, reject) => {
      if (!cv.toBlob) return resolve(cv.toDataURL('image/jpeg', 0.85));
      cv.toBlob(b => {
        if (!b) return reject(new Error('Could not prepare the picture.'));
        const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(b);
      }, 'image/jpeg', 0.85);
    });
  }

  $('[data-form]').onsubmit = async e => {
    e.preventDefault();
    err('');
    const fd = new FormData(e.target);
    const hostName = String(fd.get('hostName') || '').trim();
    const hostEmail = String(fd.get('hostEmail') || '').trim();
    if (!hostName) return err('Please enter your name.');
    if (!img) return err('Please upload a picture to make the puzzle from.');
    if (checking) return err('Hang on, the picture is still being checked.');
    if (!filter) return err('The picture has not been checked yet. Please choose it again.');
    if (!filter.passed) return err("This picture can't be used. Please choose another one.");
    const btn = $('[data-submit]'); btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const dataUrl = await pictureData();
      const r = await fetch('/api/games', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hostName, hostEmail, name: fd.get('name'), pieces, turnHours, cols: grid.cols, rows: grid.rows, image: dataUrl, filter }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Could not create the game.');
      store.set('pz:tok:' + j.id, j.token);
      store.set('pz:me', { name: hostName, email: hostEmail });
      go('/g/' + j.id);
    } catch (ex) { err(ex.message); btn.disabled = false; btn.textContent = 'Create puzzle'; }
  };
}

// ---------------------------------------------------------------------------
class GameController {
  constructor(id) {
    this.id = id;
    const params = new URLSearchParams(location.search);
    const k = params.get('k');
    if (k) { store.set('pz:tok:' + id, k); history.replaceState({}, '', '/g/' + id); } // personal link from an email or another device
    this.token = store.get('pz:tok:' + id);
    this.state = null; this.view = null; this.mode = null;
    app.innerHTML = `<div class="page">${brand}<div class="status-line"><span class="spinner"></span> Loading the puzzle…</div></div>`;
    this.connect();
    this.onVis = () => this.socket && this.socket.emit('visibility', { visible: !document.hidden });
    document.addEventListener('visibilitychange', this.onVis);
  }

  connect() {
    this.socket = io({ auth: { gameId: this.id, token: this.token } });
    this.socket.on('connect', () => { this.onVis(); this.view && this.view.setConnected(true); });
    this.socket.on('disconnect', () => this.view && this.view.setConnected(false));
    this.socket.on('not_found', () => {
      app.innerHTML = `<div class="page">${brand}<div class="card stack"><h2>Game not found</h2><p>This link doesn't match a puzzle. It may be mistyped, or the game may no longer exist.</p><a href="/new" data-nav class="btn primary">Create a new puzzle</a></div></div>`;
      this.mode = 'notfound';
    });
    this.socket.on('state', s => this.onState(s));
    this.socket.on('connect_error', () => toast('Connection lost. Reconnecting…', 'bad'));
  }

  destroy() {
    document.removeEventListener('visibilitychange', this.onVis);
    if (this.socket) this.socket.disconnect();
    if (this.view) this.view.destroy();
    document.querySelectorAll('.overlay, .countdown').forEach(o => o.remove());
  }

  emit(ev, data) { return new Promise(res => this.socket.emit(ev, data || {}, r => res(r || { ok: false, error: 'No response' }))); }
  get imageUrl() { return `/api/games/${this.id}/image`; }
  get link() { return `${location.origin}/g/${this.id}`; }

  onState(s) {
    this.state = s;
    const you = s.you;
    let mode;
    if (s.status === 'closed') mode = 'closed';
    else if (!you) mode = s.status === 'finished' ? 'play' : (s.players.filter(p => p.status === 'active').length >= s.maxPlayers ? 'full' : 'join');
    else if (you.status === 'pending') mode = 'pending';
    else if (you.status === 'declined') mode = 'declined';
    else if (s.status === 'lobby') mode = 'lobby';
    else mode = 'play';
    if (mode !== 'play' && this.view) { this.view.destroy(); this.view = null; }
    this.mode = mode;
    if (mode === 'play') {
      if (!this.view) this.view = new PlayView(app, s, this.playCtx());
      else this.view.update(s);
      if (this.menuOpen) this.renderMenu();
      return;
    }
    ({ join: () => this.joinView(), full: () => this.simple('This game is full', 'This puzzle already has 5 players, which is the maximum.'),
      pending: () => this.simple('Waiting for the host', `You've asked to join "${esc(s.name)}". You'll be able to play as soon as the host lets you in.`, true),
      declined: () => this.declinedView(), lobby: () => this.lobbyView(), closed: () => this.closedView() })[mode]();
  }

  simple(title, body, spinner = false) {
    app.innerHTML = `<div class="page">${brand}<div class="card stack"><h2>${title}</h2><p>${body}</p>${spinner ? '<div class="status-line"><span class="spinner"></span> Waiting…</div>' : ''}
      <a href="/" data-nav class="btn ghost">Back to home</a></div></div>`;
  }

  closedView() {
    const s = this.state;
    const rows = s.players.slice().sort((a, b) => b.score - a.score);
    const winners = new Set(s.winners);
    const names = s.winners.map(w => (s.players.find(p => p.id === w) || {}).name).filter(Boolean);
    const headline = s.result === 'none' ? 'Nobody placed a piece.' : s.result === 'draw' ? `It's a draw between ${names.join(' and ')}.` : `${names[0]} wins!`;
    app.innerHTML = `<div class="page">${brand}<div class="card stack"><h2>This puzzle has closed</h2>
      <p>"${esc(s.name)}" closed because every player's turn was skipped in a row. ${s.placedCount} of ${s.pieceCount} pieces were placed.</p>
      <p style="font-size:18px;margin:0"><b>${esc(headline)}</b></p>
      <ol class="final-list">${rows.map(p => `<li class="${winners.has(p.id) ? 'win' : ''}">${avatar(p)}<span>${esc(p.name)}${s.you && p.id === s.you.id ? ' (you)' : ''}</span>${winners.has(p.id) ? '<span class="tag host">' + (s.result === 'draw' ? 'draw' : 'winner') + '</span>' : ''}<span class="pts">${p.score}</span></li>`).join('')}</ol>
      <p class="hint">The game and its picture have been deleted.</p>
      <a href="/new" data-nav class="btn primary">Start a new puzzle</a></div></div>`;
  }

  declinedView() {
    app.innerHTML = `<div class="page">${brand}<div class="card stack"><h2>Not this time</h2><p>The host didn't let you into "${esc(this.state.name)}".</p>
      <div class="row"><button class="btn primary" data-again>Ask again</button><a href="/" data-nav class="btn ghost">Back to home</a></div></div></div>`;
    app.querySelector('[data-again]').onclick = async () => { const r = await this.emit('rejoin'); if (!r.ok) toast(r.error, 'bad'); };
  }

  joinView() {
    const s = this.state, saved = store.get('pz:me') || {};
    const host = s.players.find(p => p.isHost);
    const late = s.status === 'playing';
    const nobodyIn = late && s.players.every(p => p.status !== 'active');
    app.innerHTML = `<div class="page">${brand}
      <h1>Join ${esc(host ? host.name + "'s" : 'the')} puzzle</h1>
      <p class="hint" style="font-size:16px">"${esc(s.name)}" · ${s.pieceCount} pieces · ${s.players.filter(p => p.status === 'active').length} of ${s.maxPlayers} players${nobodyIn ? '' : late ? ' · already in progress, so the host will need to let you in' : ''}</p>
      ${nobodyIn ? `<p class="card" style="margin:0 0 16px">Coming back to your own game? Enter the same name you played with and you'll go straight back in.</p>` : ''}
      <form class="card stack" data-form>
        <label class="field"><span>Your name</span><input type="text" name="name" maxlength="24" autocomplete="nickname" value="${esc(saved.name || '')}" required></label>
        <label class="field"><span>Your email <small>(optional, so we can tell you when it's your turn)</small></span><input type="email" name="email" maxlength="120" autocomplete="email" value="${esc(saved.email || '')}"></label>
        <div class="error" data-error></div>
        <button class="btn primary block" type="submit">${nobodyIn ? 'Continue' : late ? 'Ask to join' : 'Join game'}</button>
      </form></div>`;
    app.querySelector('[data-form]').onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const name = String(fd.get('name') || '').trim(), email = String(fd.get('email') || '').trim();
      if (!name) { app.querySelector('[data-error]').textContent = 'Please enter your name.'; return; }
      const r = await this.emit('join', { name, email });
      if (!r.ok) { app.querySelector('[data-error]').textContent = r.error; return; }
      this.token = r.token;
      store.set('pz:tok:' + this.id, r.token);
      store.set('pz:me', { name, email });
      this.socket.auth.token = r.token;
    };
  }

  inviteHtml(isHost) {
    return `<div class="stack">
      <div class="copybox"><input type="text" readonly value="${esc(this.link)}" data-link><button type="button" class="btn small" data-copy>Copy</button>${navigator.share ? '<button type="button" class="btn small" data-share>Share</button>' : ''}</div>
      <img class="qr" src="/api/games/${this.id}/qr.svg" alt="QR code to join this puzzle">
      ${isHost ? `<form class="copybox" data-invite><input type="email" placeholder="friend@example.com" required aria-label="Friend's email"><button class="btn small" type="submit">Email invite</button></form>` : ''}
    </div>`;
  }

  bindInvite(root) {
    const c = root.querySelector('[data-copy]'); if (c) c.onclick = () => copy(this.link);
    const sh = root.querySelector('[data-share]'); if (sh) sh.onclick = () => navigator.share({ title: 'Join my puzzle', text: `Join "${this.state.name}"`, url: this.link }).catch(() => {});
    const f = root.querySelector('[data-invite]');
    if (f) f.onsubmit = async e => {
      e.preventDefault();
      const input = f.querySelector('input');
      const r = await this.emit('invite', { email: input.value.trim() });
      if (r.ok) { toast('Invite sent to ' + input.value.trim(), 'good'); input.value = ''; } else toast(r.error, 'bad');
    };
  }

  lobbyView() {
    const s = this.state, you = s.you;
    const active = s.players.filter(p => p.status === 'active');
    app.innerHTML = `<div class="page">${brand}
      <h1>${esc(s.name)}</h1>
      <p class="hint" style="font-size:16px">${s.pieceCount} pieces · ${s.turnHours} hours per turn · waiting for players</p>
      <div class="stack">
        <div class="card stack"><img src="${this.imageUrl}" alt="The puzzle picture" style="width:100%;border-radius:10px;display:block"></div>
        <div class="card stack"><h3 style="margin:0">Players (${active.length} of ${s.maxPlayers})</h3>
          <ul class="player-list">${active.map(p => `<li>${avatar(p)}<span>${esc(p.name)}${p.id === you.id ? ' (you)' : ''}</span>${p.isHost ? '<span class="tag host">host</span>' : ''}
            ${you.isHost && p.id !== you.id ? `<button class="btn small ghost danger" style="margin-left:auto" data-remove="${p.id}">Remove</button>` : ''}</li>`).join('')}</ul>
          ${you.isHost
            ? `<button class="btn primary block" data-start>${active.length === 1 ? 'Play on my own' : 'Start the game'}</button><div class="hint">${active.length === 1 ? 'Or invite friends below first. Friends can also join later, if you let them in.' : 'Turn order is picked at random when you start.'}</div>`
            : `<div class="status-line"><span class="spinner"></span> Waiting for the host to start</div>`}
        </div>
        <div class="card"><h3>Invite friends</h3>${this.inviteHtml(you.isHost)}</div>
        ${this.alertsHtml()}
        <button class="btn ghost danger" data-leave>Leave game</button>
      </div></div>`;
    this.bindInvite(app);
    this.bindAlerts(app);
    const st = app.querySelector('[data-start]');
    if (st) st.onclick = async () => { const r = await this.emit('start'); if (!r.ok) toast(r.error, 'bad'); };
    app.querySelectorAll('[data-remove]').forEach(b => b.onclick = async () => { const r = await this.emit('remove', { playerId: b.dataset.remove }); if (!r.ok) toast(r.error, 'bad'); });
    this.bindLeave(app.querySelector('[data-leave]'), true);
  }

  bindLeave(btn, lobby) {
    if (!btn) return;
    let armed = false;
    btn.onclick = async () => {
      if (!armed) { armed = true; btn.textContent = 'Tap again to leave'; setTimeout(() => { armed = false; btn.textContent = 'Leave game'; }, 3000); return; }
      const r = await this.emit('leave');
      if (!r.ok) return toast(r.error, 'bad');
      if (lobby) { store.del('pz:tok:' + this.id); go('/'); }
      else { this.closeMenu(); toast('You left the game. Your pieces and score stay on the board.'); }
    };
  }

  alertsHtml() {
    const you = this.state.you;
    const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window;
    return `<div class="card stack" data-alerts><h3 style="margin:0">Turn alerts</h3>
      <p class="hint" style="margin:0">If you don't have the game open when it's your turn, we'll let you know.</p>
      <form class="copybox" data-email><input type="email" placeholder="you@example.com" value="${esc(you.email || '')}" aria-label="Your email"><button class="btn small" type="submit">${you.email ? 'Update' : 'Save'}</button></form>
      ${pushSupported ? `<button class="btn small ghost" type="button" data-push>${you.push ? '✓ Push alerts on (this device)' : 'Turn on push alerts'}</button>`
        : `<div class="hint">Push alerts aren't available in this browser. On iPhone, add this page to your Home Screen first.</div>`}
    </div>`;
  }

  bindAlerts(root) {
    const f = root.querySelector('[data-email]');
    if (f) f.onsubmit = async e => {
      e.preventDefault();
      const email = f.querySelector('input').value.trim();
      const r = await this.emit('set_email', { email });
      if (r.ok) { toast(email ? 'Email saved' : 'Email removed', 'good'); const me = store.get('pz:me') || {}; store.set('pz:me', { ...me, email }); } else toast(r.error, 'bad');
    };
    const p = root.querySelector('[data-push]');
    if (p) p.onclick = () => this.enablePush();
  }

  async enablePush() {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return toast('Notifications are blocked for this site.', 'bad');
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const { vapidPublicKey } = await (await fetch('/api/config')).json();
      const key = Uint8Array.from(atob(vapidPublicKey.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - vapidPublicKey.length % 4) % 4)), c => c.charCodeAt(0));
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const r = await this.emit('push', { subscription: sub.toJSON() });
      if (r.ok) toast('Push alerts are on for this device', 'good'); else toast(r.error, 'bad');
    } catch (e) { console.error(e); toast("Couldn't turn on push alerts here.", 'bad'); }
  }

  playCtx() {
    return { socket: this.socket, imageUrl: this.imageUrl, openMenu: () => this.openMenu(), showFinal: () => this.showFinal(), renderBanner: (el, s) => this.renderBanner(el, s) };
  }

  renderBanner(el, s) {
    if (!el) return;
    const you = s.you;
    const pending = you && you.isHost && s.status === 'playing' ? s.players.filter(p => p.status === 'pending') : [];
    let html = '';
    if (pending.length) html += pending.map(p => `<div class="banner"><span><b>${esc(p.name)}</b> wants to join.</span><button class="btn small primary" data-admit="${p.id}">Let them in</button><button class="btn small ghost" data-decline="${p.id}">Decline</button></div>`).join('');
    const nobodyLeft = s.players.every(p => p.status !== 'active');
    if (you && you.status === 'left' && s.status === 'playing') html += `<div class="banner"><span>${nobodyLeft ? 'You left this game.' : 'You left this game. You can watch, but not place pieces.'}</span><button class="btn small" data-rejoin>${nobodyLeft ? 'Rejoin game' : 'Ask to rejoin'}</button></div>`;
    if (!you && s.status === 'finished') html += `<div class="banner"><span>This puzzle has finished.</span></div>`;
    if (el.innerHTML === html) return;
    el.innerHTML = html;
    el.querySelectorAll('[data-admit]').forEach(b => b.onclick = async () => { const r = await this.emit('admit', { playerId: b.dataset.admit }); if (!r.ok) toast(r.error, 'bad'); });
    el.querySelectorAll('[data-decline]').forEach(b => b.onclick = async () => { const r = await this.emit('decline', { playerId: b.dataset.decline }); if (!r.ok) toast(r.error, 'bad'); });
    const rj = el.querySelector('[data-rejoin]');
    if (rj) rj.onclick = async () => { const r = await this.emit('rejoin'); if (r.ok) toast(r.auto ? 'Welcome back!' : 'Request sent to the host', 'good'); else toast(r.error, 'bad'); };
  }

  openMenu() { this.menuOpen = true; this.renderMenu(); }
  closeMenu() { this.menuOpen = false; document.querySelector('.overlay[data-menu-sheet]')?.remove(); }

  renderMenu() {
    const s = this.state, you = s.you;
    let ov = document.querySelector('.overlay[data-menu-sheet]');
    const scrollTop = ov ? ov.querySelector('.sheet').scrollTop : 0;
    if (!ov) { ov = document.createElement('div'); ov.className = 'overlay'; ov.dataset.menuSheet = ''; document.body.appendChild(ov); ov.onclick = e => { if (e.target === ov) this.closeMenu(); }; }
    const active = you && you.status === 'active';
    const players = s.players.filter(p => p.status === 'active' || p.status === 'left');
    const pending = s.players.filter(p => p.status === 'pending');
    ov.innerHTML = `<div class="sheet" role="dialog" aria-label="Game menu">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(s.name)}</h2><button class="btn small ghost" data-close>Close</button></div>
      <section><h3>Players</h3><ul class="player-list">${players.map(p => `<li>${avatar(p)}<span>${esc(p.name)}${you && p.id === you.id ? ' (you)' : ''}</span>
        ${p.isHost ? '<span class="tag host">host</span>' : ''}${p.status === 'left' ? '<span class="tag">left game</span>' : ''}<b style="margin-left:auto">${p.score}</b>
        ${you && you.isHost && active && p.id !== you.id && p.status === 'active' && s.status === 'playing' ? `<button class="btn small ghost danger" data-remove="${p.id}">Remove</button>` : ''}</li>`).join('')}</ul></section>
      ${you && you.isHost && pending.length ? `<section><h3>Asking to join</h3><ul class="player-list">${pending.map(p => `<li>${avatar(p)}<span>${esc(p.name)}</span>
        <button class="btn small primary" style="margin-left:auto" data-admit="${p.id}">Let in</button><button class="btn small ghost" data-decline="${p.id}">Decline</button></li>`).join('')}</ul></section>` : ''}
      ${s.status === 'playing' ? `<section><h3>Invite friends</h3>${this.inviteHtml(you && you.isHost)}</section>` : ''}
      ${active && s.status === 'playing' ? `<section>${this.alertsHtml().replace('class="card stack"', 'class="stack"')}</section>` : ''}
      ${you ? `<section><h3>Play on another device</h3><p class="hint">Open this personal link on your other phone or computer. Keep it to yourself, as it signs in as you.</p>
        <div class="copybox"><input type="text" readonly value="${esc(location.origin + '/g/' + s.id + '?k=' + (this.token || ''))}"><button class="btn small" data-copy-me>Copy</button></div></section>` : ''}
      ${active && s.status === 'playing' ? `<section><button class="btn ghost danger block" data-leave>Leave game</button><p class="hint">Your placed pieces and score stay on the board.</p></section>` : ''}
    </div>`;
    ov.querySelector('.sheet').scrollTop = scrollTop;
    ov.querySelector('[data-close]').onclick = () => this.closeMenu();
    this.bindInvite(ov); this.bindAlerts(ov);
    const cm = ov.querySelector('[data-copy-me]'); if (cm) cm.onclick = () => copy(location.origin + '/g/' + s.id + '?k=' + this.token);
    ov.querySelectorAll('[data-remove]').forEach(b => {
      let armed = false;
      b.onclick = async () => {
        if (!armed) { armed = true; b.textContent = 'Confirm'; return; }
        const r = await this.emit('remove', { playerId: b.dataset.remove }); if (!r.ok) toast(r.error, 'bad');
      };
    });
    ov.querySelectorAll('[data-admit]').forEach(b => b.onclick = async () => { const r = await this.emit('admit', { playerId: b.dataset.admit }); if (!r.ok) toast(r.error, 'bad'); });
    ov.querySelectorAll('[data-decline]').forEach(b => b.onclick = async () => { const r = await this.emit('decline', { playerId: b.dataset.decline }); if (!r.ok) toast(r.error, 'bad'); });
    this.bindLeave(ov.querySelector('[data-leave]'), false);
  }

  showFinal() {
    const s = this.state;
    const everyone = s.players.filter(p => p.status === 'active' || p.status === 'left').sort((a, b) => b.score - a.score);
    const winners = new Set(s.winners);
    const names = s.winners.map(w => (s.players.find(p => p.id === w) || {}).name).filter(Boolean);
    const me = s.players.find(p => s.you && p.id === s.you.id);
    const headline = s.result === 'solo' ? `You finished all ${s.pieceCount} pieces with ${me ? me.misses : 0} wrong ${me && me.misses === 1 ? 'try' : 'tries'}.`
      : s.result === 'draw' ? `It's a draw between ${names.join(' and ')}!` : `${names[0]} wins!`;
    const ov = document.createElement('div');
    ov.className = 'overlay'; ov.dataset.final = '';
    ov.innerHTML = `<div class="sheet" role="dialog" aria-label="Final results"><h2>Puzzle complete</h2><p style="font-size:18px;margin:0">${esc(headline)}</p>
      <ol class="final-list">${everyone.map(p => `<li class="${winners.has(p.id) ? 'win' : ''}">${avatar(p)}<span>${esc(p.name)}</span>${p.status === 'left' ? '<span class="tag">left game</span>' : ''}${winners.has(p.id) && s.result !== 'solo' ? '<span class="tag host">' + (s.result === 'draw' ? 'draw' : 'winner') + '</span>' : ''}<span class="pts">${p.score}</span></li>`).join('')}</ol>
      <div class="row"><button class="btn ghost" data-close>View the board</button><a href="/new" data-nav class="btn primary">New puzzle</a></div></div>`;
    document.body.appendChild(ov);
    ov.querySelector('[data-close]').onclick = () => ov.remove();
    ov.querySelector('a').addEventListener('click', () => ov.remove());
  }
}

route();
