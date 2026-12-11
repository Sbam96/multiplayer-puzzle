const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { createStore } = require('./store');
const G = require('./game');
const notify = require('./notify');
const { isProfane } = require('./words');

const PORT = process.env.PORT || 3000;
let store;
try { store = createStore(); }
catch (err) { console.error('Failed to start: ' + err.message); process.exit(1); }
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

app.use(express.json({ limit: '8mb' }));
const pub = path.join(__dirname, '..', 'public');
app.use(express.static(pub, { extensions: ['html'] }));
const nm = path.join(__dirname, '..', 'node_modules');
// NSFW.js browser bundle (includes TensorFlow.js) and its small MobileNetV2 model, served locally so no outside CDN is needed
app.get('/vendor/nsfwjs.min.js', (req, res) => res.sendFile(path.join(nm, 'nsfwjs/dist/browser/nsfwjs.min.js'), { maxAge: '30d' }));
app.use('/vendor/nsfw-model', express.static(path.join(nm, 'nsfwjs/dist/models/mobilenet_v2'), { maxAge: '30d' }));

function baseUrl(req) {
  return process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || (req ? `${req.protocol}://${req.get('host')}` : `http://localhost:${PORT}`);
}
let lastBase = null;

// ---- game cache with a per-game queue so moves are applied one at a time ----
const cache = new Map();
const queues = new Map();
async function loadGame(id) {
  if (cache.has(id)) return cache.get(id);
  const g = await store.getGame(id);
  if (g) cache.set(id, g);
  return g;
}
function withGame(id, fn) {
  const prev = queues.get(id) || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const game = await loadGame(id);
    if (!game) throw new G.GameError('not_found', 'Game not found.');
    const result = await fn(game);
    await store.saveGame(game);
    return { game, result };
  });
  queues.set(id, run.catch(() => {}));
  return run;
}

function cleanName(s, max = 24) { return String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max); }
function validEmail(s) { return !s || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s); }
function checkName(name, label = 'Name') {
  if (!name) throw new G.GameError('bad_name', `${label} is required.`);
  if (isProfane(name)) throw new G.GameError('bad_name', `Please choose a different ${label.toLowerCase()}.`);
}

// ---- HTTP API ----
app.get('/api/config', (req, res) => { lastBase = baseUrl(req); res.json({ vapidPublicKey: notify.publicKey() }); });

app.post('/api/games', async (req, res) => {
  try {
    lastBase = baseUrl(req);
    const b = req.body || {};
    const hostName = cleanName(b.hostName);
    const name = cleanName(b.name, 40);
    checkName(hostName, 'Your name');
    if (name && isProfane(name)) throw new G.GameError('bad_name', 'Please choose a different game name.');
    const hostEmail = String(b.hostEmail || '').trim().slice(0, 120) || null;
    if (!validEmail(hostEmail)) throw new G.GameError('bad_email', 'That email address does not look right.');
    const pieces = Number(b.pieces), cols = Number(b.cols), rows = Number(b.rows);
    const m = /^data:image\/(jpeg|png);base64,(.+)$/.exec(String(b.image || ''));
    if (!m) throw new G.GameError('no_image', 'Please upload a picture (JPEG or PNG).');
    const buf = Buffer.from(m[2], 'base64');
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isJpeg && !isPng) throw new G.GameError('bad_image', 'That file is not a picture we can use.');
    if (buf.length > 5 * 1024 * 1024) throw new G.GameError('too_big', 'That picture is too large.');
    if (!b.filter || b.filter.passed !== true) throw new G.GameError('not_checked', 'The picture has not passed the content check.');
    const { game, player } = G.createGame({ name, hostName, hostEmail, pieces, cols, rows, turnHours: b.turnHours });
    game.imageType = isJpeg ? 'jpeg' : 'png';
    game.filter = b.filter;
    await store.saveImage(game.id, buf);
    await store.saveGame(game);
    cache.set(game.id, game);
    res.json({ id: game.id, token: player.token, playerId: player.id });
  } catch (err) {
    res.status(err instanceof G.GameError ? 400 : 500).json({ error: err instanceof G.GameError ? err.message : 'Something went wrong.', code: err.code });
    if (!(err instanceof G.GameError)) console.error(err);
  }
});

app.get('/api/games/:id/image', async (req, res) => {
  const game = await loadGame(req.params.id);
  const img = game && await store.getImage(game.id);
  if (!img) return res.status(404).end();
  res.type(game.imageType === 'png' ? 'png' : 'jpeg').set('Cache-Control', 'public, max-age=604800').send(img);
});

app.get('/api/games/:id/qr.svg', async (req, res) => {
  const game = await loadGame(req.params.id);
  if (!game) return res.status(404).end();
  const svg = await QRCode.toString(`${baseUrl(req)}/g/${game.id}`, { type: 'svg', margin: 1, color: { dark: '#2b2118', light: '#fffaf0' } });
  res.type('image/svg+xml').send(svg);
});

// Anything can call this (e.g. a free scheduler every 15-30 min) to wake the server and run the turn clock.
app.get('/api/tick', async (req, res) => { const n = await sweep(); res.json({ ok: true, checked: n }); });

app.get('/api/health', (req, res) => res.json({ ok: true, store: process.env.DATABASE_URL ? 'postgres' : 'file' }));

// Test-only: lets the automated tests see which emails were sent. Never switch this on in the live game.
if (process.env.DEV_EMAIL_LOG === '1') {
  app.get('/api/dev/emails', (req, res) => res.json(notify.sentLog));
}

app.get(['/g/:id', '/new'], (req, res) => res.sendFile(path.join(pub, 'index.html')));

// ---- presence: which players have the game open and visible right now ----
function socketsFor(gameId) { return [...(io.sockets.adapter.rooms.get(gameId) || [])].map(sid => io.sockets.sockets.get(sid)).filter(Boolean); }
function isWatching(gameId, playerId) { return socketsFor(gameId).some(s => s.data.playerId === playerId && s.data.visible !== false); }

function broadcast(game) {
  for (const s of socketsFor(game.id)) s.emit('state', G.publicState(game, s.data.playerId));
}

// Called whenever the turn passes to a new player (not on extra turns after a correct piece).
async function notifyTurn(game, playerId) {
  if (!playerId || game.status !== 'playing') return;
  const p = game.players[playerId];
  if (!p) return;
  if (isWatching(game.id, playerId)) return; // they'll see the on-screen countdown instead
  const link = `${lastBase || baseUrl()}/g/${game.id}?k=${p.token}`;
  if (p.email) {
    await notify.sendEmail(p.email, `Your turn in ${game.name}`,
      `Hi ${p.name}, it's your turn to place a piece in "${game.name}".\n\nOpen the puzzle: ${link}`,
      notify.emailHtml("It's your turn!", `Hi ${p.name}, it's your turn to place a piece in "${game.name}".`, 'Open the puzzle', link));
  }
  if (p.push) {
    const r = await notify.sendPush(p.push, { title: "It's your turn!", body: `Place a piece in "${game.name}"`, url: link });
    if (r.reason === 'expired') { await withGame(game.id, g => { if (g.players[playerId]) g.players[playerId].push = null; }); }
  }
}

function standings(game) {
  return Object.values(game.players).filter(p => p.everPlayed).sort((a, b) => b.score - a.score);
}

async function notifyWarning(game, playerId) {
  const p = game.players[playerId];
  if (!p || isWatching(game.id, playerId)) return; // the on-screen timer already shows it
  const link = `${lastBase || baseUrl()}/g/${game.id}?k=${p.token}`;
  const hrs = Math.min(G.HOUR * 2, game.turnHours * G.HOUR / 2) / G.HOUR;
  const msg = `Hi ${p.name}, you have about ${hrs} hours left to take your turn in "${game.name}". If you don't, your turn will be skipped.`;
  if (p.email) await notify.sendEmail(p.email, `Time is running out in ${game.name}`, `${msg}\n\nOpen the puzzle: ${link}`, notify.emailHtml('Your turn is running out', msg, 'Take my turn', link));
  if (p.push) await notify.sendPush(p.push, { title: 'Your turn is running out', body: `About ${hrs} hours left in "${game.name}"`, url: link });
}

// Sends everyone the final scores when a game closes, before it's deleted.
async function sendResults(game) {
  const rows = standings(game);
  const winners = new Set(game.winners);
  const lines = rows.map((p, i) => `${i + 1}. ${p.name}: ${p.score} piece${p.score === 1 ? '' : 's'}${winners.has(p.id) ? (game.result === 'draw' ? ' (draw)' : ' (winner)') : ''}`).join('\n');
  const headline = game.result === 'none' ? 'Nobody placed a piece.' : game.result === 'draw' ? `It's a draw between ${game.winners.map(w => game.players[w].name).join(' and ')}.` : `${game.players[game.winners[0]].name} wins!`;
  const text = `"${game.name}" has closed because every player's turn was skipped in a row. ${game.placed.length} of ${game.cols * game.rows} pieces were placed.\n\n${headline}\n\n${lines}`;
  const html = notify.emailHtml('Final results', `"${game.name}" has closed because every player's turn was skipped in a row. ${headline}`, 'Start a new puzzle', `${lastBase || baseUrl()}/new`)
    .replace('</div>', `<pre style="font-family:inherit;font-size:15px;line-height:1.6">${lines.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre></div>`);
  for (const p of Object.values(game.players)) {
    if (!p.everPlayed) continue;
    if (p.email) await notify.sendEmail(p.email, `Final results: ${game.name}`, text, html);
    if (p.push) await notify.sendPush(p.push, { title: `${game.name} has closed`, body: headline, url: `${lastBase || baseUrl()}/g/${game.id}` });
  }
}

// Runs the turn clock for one game, then sends warnings, turn alerts and results as needed.
async function tickGame(id) {
  let closedCopy = null;
  const { game, result } = await withGame(id, g => {
    const r = G.tick(g);
    if (r.closed) { closedCopy = JSON.parse(JSON.stringify(g)); Object.assign(g, G.tombstone(g)); for (const k of Object.keys(g)) if (!(k in G.tombstone(closedCopy))) delete g[k]; }
    return r;
  });
  if (!result.skipped.length && !result.warn && !result.closed) return;
  broadcast(game);
  if (result.closed) {
    await store.deleteImage(id).catch(e => console.error(e));
    await sendResults(closedCopy).catch(e => console.error(e));
    return;
  }
  if (result.turnPassedTo) await notifyTurn(game, result.turnPassedTo).catch(e => console.error(e));
  if (result.warn) await notifyWarning(game, result.warn).catch(e => console.error(e));
}

let sweeping = null;
function sweep() {
  if (sweeping) return sweeping;
  sweeping = (async () => {
    const ids = new Set(await store.listPlaying().catch(() => []));
    for (const [id, g] of cache) if (g.status === 'playing') ids.add(id);
    for (const id of ids) await tickGame(id).catch(e => console.error('tick', id, e.message));
    return ids.size;
  })().finally(() => { sweeping = null; });
  return sweeping;
}

function errOut(cb, err) {
  if (!(err instanceof G.GameError)) console.error(err);
  if (typeof cb === 'function') cb({ ok: false, error: err instanceof G.GameError ? err.message : 'Something went wrong.', code: err.code });
}

io.on('connection', async (socket) => {
  const { gameId, token } = socket.handshake.auth || {};
  const game = gameId && await loadGame(String(gameId));
  if (!game) { socket.emit('not_found'); return; }
  socket.data.gameId = game.id;
  socket.data.visible = true;
  if (game.status === 'playing') await tickGame(game.id).catch(() => {}); // catch up on time missed while asleep
  const me = token ? G.findByToken(game, String(token)) : null;
  socket.data.playerId = me ? me.id : null;
  socket.join(game.id);
  socket.emit('state', G.publicState(game, socket.data.playerId));

  // Runs an action against the game, saves, broadcasts and handles any turn hand-over.
  const act = (cb, fn) => withGame(game.id, g => fn(g)).then(async ({ game: g, result }) => {
    broadcast(g);
    if (typeof cb === 'function') cb({ ok: true, ...(result && result.reply) });
    if (result && result.turnPassedTo) notifyTurn(g, result.turnPassedTo).catch(e => console.error(e));
  }).catch(err => errOut(cb, err));

  const requirePlayer = (g) => {
    const p = socket.data.playerId && g.players[socket.data.playerId];
    if (!p) throw new G.GameError('not_player', 'Join the game first.');
    return p;
  };

  socket.on('join', ({ name, email } = {}, cb) => act(cb, g => {
    if (socket.data.playerId && g.players[socket.data.playerId]) throw new G.GameError('already', 'You are already in this game.');
    name = cleanName(name); checkName(name, 'Your name');
    email = String(email || '').trim().slice(0, 120) || null;
    if (!validEmail(email)) throw new G.GameError('bad_email', 'That email address does not look right.');
    const p = G.join(g, name, email);
    socket.data.playerId = p.id;
    return { reply: { token: p.token, playerId: p.id, status: p.status } };
  }));

  socket.on('rejoin', (_, cb) => act(cb, g => {
    const p = requirePlayer(g);
    const r = G.requestRejoin(g, p.id);
    return { reply: { auto: r.auto }, turnPassedTo: r.turnPassedTo };
  }));

  socket.on('start', (_, cb) => act(cb, g => {
    const { turn } = G.start(g, socket.data.playerId);
    return { turnPassedTo: turn };
  }));

  socket.on('place', ({ pieceId, x, y } = {}, cb) => act(cb, g => {
    const r = G.place(g, socket.data.playerId, pieceId, x, y);
    return { reply: { correct: r.correct, finished: !!r.finished }, turnPassedTo: r.correct ? null : r.next };
  }));

  socket.on('leave', (_, cb) => act(cb, g => G.leave(g, socket.data.playerId)));
  socket.on('remove', ({ playerId } = {}, cb) => act(cb, g => G.remove(g, socket.data.playerId, playerId)));
  socket.on('admit', ({ playerId } = {}, cb) => act(cb, g => G.admit(g, socket.data.playerId, playerId)));
  socket.on('decline', ({ playerId } = {}, cb) => act(cb, g => G.decline(g, socket.data.playerId, playerId)));

  socket.on('set_email', ({ email } = {}, cb) => act(cb, g => {
    const p = requirePlayer(g);
    email = String(email || '').trim().slice(0, 120) || null;
    if (!validEmail(email)) throw new G.GameError('bad_email', 'That email address does not look right.');
    p.email = email;
  }));

  socket.on('push', ({ subscription } = {}, cb) => act(cb, g => {
    const p = requirePlayer(g);
    p.push = subscription && subscription.endpoint ? subscription : null;
  }));

  socket.on('invite', ({ email } = {}, cb) => withGame(game.id, async g => {
    if (g.hostId !== socket.data.playerId) throw new G.GameError('not_host', 'Only the host can send invites.');
    email = String(email || '').trim();
    if (!email || !validEmail(email)) throw new G.GameError('bad_email', 'That email address does not look right.');
    if (g.status === 'finished' || g.status === 'closed') throw new G.GameError('finished', 'This game has ended.');
    const host = g.players[g.hostId];
    const link = `${lastBase || baseUrl()}/g/${g.id}`;
    const ok = await notify.sendEmail(email, `${host.name} invited you to a puzzle`,
      `${host.name} has invited you to play "${g.name}", a ${g.pieceCount}-piece multiplayer puzzle.\n\nJoin here: ${link}`,
      notify.emailHtml("You're invited to a puzzle", `${host.name} has invited you to play "${g.name}", a ${g.pieceCount}-piece multiplayer puzzle.`, 'Join the puzzle', link));
    if (!ok) throw new G.GameError('email_failed', 'The invite email could not be sent.');
  }).then(() => cb && cb({ ok: true })).catch(err => errOut(cb, err)));

  socket.on('visibility', ({ visible } = {}) => { socket.data.visible = !!visible; });
});

(async () => {
  await store.init();
  await notify.initPush(store);
  setInterval(() => sweep().catch(e => console.error(e)), Number(process.env.SWEEP_MS) || 60000).unref();
  server.listen(PORT, () => console.log(`Puzzle server on :${PORT} (store: ${process.env.DATABASE_URL ? 'postgres' : 'file'})`));
})().catch(err => { console.error('Failed to start', err); process.exit(1); });
