// Pure game rules. Every function takes a game object, mutates it, and returns a result or throws a GameError.
const crypto = require('crypto');

const MAX_PLAYERS = 5;
const MIN_PLAYERS = 1; // you can play on your own
const PIECE_OPTIONS = { 50: [[10, 5], [5, 10]], 100: [[10, 10], [20, 5], [5, 20], [25, 4], [4, 25]], 300: [[20, 15], [15, 20], [25, 12], [12, 25], [30, 10], [10, 30]], 500: [[25, 20], [20, 25], [50, 10], [10, 50]] };
const SNAP = 0.3; // a drop counts as correct within 30% of a piece width of its true spot
const TURN_OPTIONS = [6, 12, 24, 48]; // hours a player has to make a move; the host picks one
const DEFAULT_TURN_HOURS = 12;
const HOUR = Number(process.env.HOUR_MS) || 3600000; // tests shrink an hour to run the clock fast
const WARN_BEFORE_HOURS = 2;

class GameError extends Error { constructor(code, message) { super(message); this.code = code; } }

const id = (n = 8) => crypto.randomBytes(n).toString('base64url').slice(0, n);
const token = () => crypto.randomBytes(18).toString('base64url');

// Pick the exact grid for the chosen piece count whose shape is closest to the picture's shape.
function gridFor(pieces, aspect) {
  const opts = PIECE_OPTIONS[pieces];
  if (!opts) throw new GameError('bad_pieces', 'Choose 50, 100, 300 or 500 pieces.');
  let best = opts[0], bestDiff = Infinity;
  for (const [c, r] of opts) {
    const d = Math.abs(Math.log((c / r) / aspect));
    if (d < bestDiff) { bestDiff = d; best = [c, r]; }
  }
  return { cols: best[0], rows: best[1] };
}

function activePlayers(game) { return Object.values(game.players).filter(p => p.status === 'active'); }

function log(game, text, type = 'info') {
  game.events.push({ t: Date.now(), type, text });
  if (game.events.length > 40) game.events.splice(0, game.events.length - 40);
}

function newPlayer(name, email) {
  return { id: id(10), token: token(), name, email: email || null, score: 0, misses: 0, status: 'active', joinedAt: Date.now(), push: null, everPlayed: false };
}

function createGame({ name, hostName, hostEmail, pieces, cols, rows, turnHours }) {
  const valid = (PIECE_OPTIONS[pieces] || []).some(([c, r]) => c === cols && r === rows);
  if (!valid) throw new GameError('bad_grid', 'That piece layout is not allowed.');
  turnHours = turnHours === undefined || turnHours === null ? DEFAULT_TURN_HOURS : Number(turnHours);
  if (!TURN_OPTIONS.includes(turnHours)) throw new GameError('bad_turn_time', 'Choose 6, 12, 24 or 48 hours per turn.');
  const host = newPlayer(hostName, hostEmail);
  const game = {
    id: id(8), name: name || `${hostName}'s puzzle`, createdAt: Date.now(), status: 'lobby',
    pieceCount: pieces, cols, rows, seed: crypto.randomInt(1, 2 ** 31),
    hostId: host.id, players: { [host.id]: host }, order: [], turn: null, turnSeq: 0,
    placed: [], placedBy: {}, winners: [], result: null, events: [],
    turnHours, turnStartedAt: null, warned: false, skipStreak: 0
  };
  log(game, `${hostName} created the game`);
  return { game, player: host };
}

function findByToken(game, tok) { return Object.values(game.players).find(p => p.token === tok) || null; }

// Brings a player who left straight back in (used when nobody is left in the game to let them in).
function reactivate(game, p) {
  p.status = 'active';
  p.everPlayed = true;
  delete p.leftReason;
  game.order = game.order.filter(x => x !== p.id);
  game.order.push(p.id);
  const host = game.players[game.hostId];
  if (!host || host.status !== 'active') game.hostId = p.id;
  let turnPassedTo;
  if (game.status === 'playing' && !game.turn) { game.turn = p.id; game.turnSeq++; resetClock(game); turnPassedTo = p.id; }
  log(game, `${p.name} rejoined`);
  return { turnPassedTo };
}

const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function join(game, name, email) {
  if (game.status === 'finished' || game.status === 'closed') throw new GameError('finished', 'This game has already ended.');
  if (activePlayers(game).length >= MAX_PLAYERS) throw new GameError('full', 'Sorry, this game is full (5 players max).');
  // nobody is left to let anyone in (e.g. a solo game): coming back with your old name puts you straight back in
  if (game.status === 'playing' && activePlayers(game).length === 0) {
    const back = Object.values(game.players).find(x => x.status === 'left' && x.everPlayed && sameName(x.name, name));
    if (back) { if (email) back.email = email; reactivate(game, back); return back; }
  }
  const p = newPlayer(name, email);
  if (game.status === 'playing') {
    p.status = 'pending';
    log(game, `${name} asked to join`);
  } else {
    log(game, `${name} joined`);
  }
  game.players[p.id] = p;
  return p;
}

// A player who left (or was declined) can ask to come back; the host must admit them.
function requestRejoin(game, playerId) {
  const p = game.players[playerId];
  if (!p || !['left', 'declined'].includes(p.status)) throw new GameError('bad_state', 'You are not able to request to join.');
  if (game.status === 'finished' || game.status === 'closed') throw new GameError('finished', 'This game has already ended.');
  if (activePlayers(game).length >= MAX_PLAYERS) throw new GameError('full', 'Sorry, this game is full (5 players max).');
  // with nobody left in the game there's no host to ask, so you come straight back in
  if (game.status === 'playing' && p.everPlayed && activePlayers(game).length === 0) return { player: p, ...reactivate(game, p), auto: true };
  p.status = 'pending';
  log(game, `${p.name} asked to rejoin`);
  return { player: p, auto: false };
}

function requireHost(game, byId) {
  if (game.hostId !== byId) throw new GameError('not_host', 'Only the host can do that.');
}

// The turn clock restarts whenever a turn begins or the player makes a move.
function resetClock(game, at = Date.now()) { game.turnStartedAt = at; game.warned = false; }

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}

function start(game, byId) {
  requireHost(game, byId);
  if (game.status !== 'lobby') throw new GameError('bad_state', 'The game has already started.');
  const active = activePlayers(game);
  if (active.length < MIN_PLAYERS) throw new GameError('need_players', 'You need at least 1 player to start.');
  game.order = shuffle(active.map(p => p.id));
  active.forEach(p => { p.everPlayed = true; });
  game.status = 'playing';
  game.turn = game.order[0];
  game.turnSeq++;
  resetClock(game);
  log(game, `Game started. ${game.players[game.turn].name} goes first`);
  return { turn: game.turn };
}

function nextActiveAfter(game, currentId) {
  const n = game.order.length;
  if (!n) return null;
  const startIdx = Math.max(0, game.order.indexOf(currentId));
  for (let step = 1; step <= n; step++) {
    const pid = game.order[(startIdx + step) % n];
    if (game.players[pid] && game.players[pid].status === 'active') return pid;
  }
  return null;
}

// Moves the turn on. Returns the new player's id (or null if nobody is left).
function advanceTurn(game) {
  const next = nextActiveAfter(game, game.turn);
  game.turn = next;
  game.turnSeq++;
  resetClock(game);
  if (next) log(game, `${game.players[next].name}'s turn`, 'turn');
  return next;
}

function place(game, byId, pieceId, x, y) {
  if (game.status !== 'playing') throw new GameError('bad_state', 'The game is not in progress.');
  if (game.turn !== byId) throw new GameError('not_your_turn', "It's not your turn yet.");
  const total = game.cols * game.rows;
  if (!Number.isInteger(pieceId) || pieceId < 0 || pieceId >= total) throw new GameError('bad_piece', 'Unknown piece.');
  if (game.placedBy[pieceId] !== undefined) throw new GameError('already_placed', 'That piece is already on the board.');
  if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) throw new GameError('bad_drop', 'Bad drop position.');
  const col = pieceId % game.cols, row = Math.floor(pieceId / game.cols);
  const correct = Math.abs(x - col) <= SNAP && Math.abs(y - row) <= SNAP;
  const player = game.players[byId];
  game.skipStreak = 0; // somebody played, so the game is alive
  if (correct) {
    resetClock(game);
    game.placed.push(pieceId);
    game.placedBy[pieceId] = byId;
    player.score++;
    if (game.placed.length === total) { finish(game); return { correct: true, finished: true }; }
    return { correct: true, finished: false };
  }
  player.misses = (player.misses || 0) + 1;
  // on your own there's nobody to pass to, so you simply try again
  if (activePlayers(game).length <= 1) { resetClock(game); return { correct: false, next: null }; }
  const next = advanceTurn(game);
  return { correct: false, next };
}

function finish(game) {
  game.status = 'finished';
  game.turn = null;
  const everyone = Object.values(game.players).filter(p => p.everPlayed);
  const top = Math.max(...everyone.map(p => p.score));
  game.winners = everyone.filter(p => p.score === top).map(p => p.id);
  game.result = everyone.length === 1 ? 'solo' : game.winners.length > 1 ? 'draw' : 'win';
  game.finishedAt = Date.now();
  log(game, game.result === 'solo' ? 'Puzzle complete!' : game.result === 'draw'
    ? `Puzzle complete! It's a draw between ${game.winners.map(w => game.players[w].name).join(' and ')}`
    : `Puzzle complete! ${game.players[game.winners[0]].name} wins`, 'end');
}

// Shared by leaving and being removed. Pieces and score stay; the player is skipped from now on.
function dropPlayer(game, pid, reason) {
  const p = game.players[pid];
  let turnPassedTo = undefined;
  if (game.status === 'lobby') {
    delete game.players[pid];
    log(game, `${p.name} ${reason === 'removed' ? 'was removed' : 'left'}`);
  } else {
    p.status = 'left';
    p.leftReason = reason;
    log(game, `${p.name} ${reason === 'removed' ? 'was removed by the host' : 'left the game'}`);
    if (game.status === 'playing' && game.turn === pid) turnPassedTo = advanceTurn(game);
  }
  if (game.hostId === pid) {
    const heir = activePlayers(game)[0];
    if (heir) { game.hostId = heir.id; log(game, `${heir.name} is now the host`); }
  }
  return { turnPassedTo };
}

function leave(game, byId) {
  const p = game.players[byId];
  if (!p || p.status !== 'active') throw new GameError('bad_state', 'You are not in this game.');
  return dropPlayer(game, byId, 'left');
}

function remove(game, byId, targetId) {
  requireHost(game, byId);
  if (targetId === byId) throw new GameError('bad_target', 'Use Leave game to leave.');
  const p = game.players[targetId];
  if (!p || p.status !== 'active') throw new GameError('bad_target', 'That player is not in the game.');
  return dropPlayer(game, targetId, 'removed');
}

function admit(game, byId, targetId) {
  requireHost(game, byId);
  const p = game.players[targetId];
  if (!p || p.status !== 'pending') throw new GameError('bad_target', 'No request from that player.');
  if (activePlayers(game).length >= MAX_PLAYERS) throw new GameError('full', 'The game is full (5 players max).');
  p.status = 'active';
  p.everPlayed = true;
  game.order = game.order.filter(x => x !== targetId);
  game.order.push(targetId); // late joiners go to the end of the turn order
  log(game, `${p.name} joined the game`);
  let turnPassedTo;
  if (game.status === 'playing' && !game.turn) { game.turn = targetId; game.turnSeq++; resetClock(game); turnPassedTo = targetId; }
  return { turnPassedTo };
}

function decline(game, byId, targetId) {
  requireHost(game, byId);
  const p = game.players[targetId];
  if (!p || p.status !== 'pending') throw new GameError('bad_target', 'No request from that player.');
  p.status = 'declined';
  log(game, `${p.name}'s request was declined`);
}

// Runs the turn clock. Sends a warning near the limit; when time runs out the turn is skipped.
// If every player is skipped in a row (a full round with nobody moving), the game closes.
// It catches up on any time missed while the server was asleep.
function tick(game, now = Date.now()) {
  const out = { warn: null, skipped: [], closed: false, turnPassedTo: null };
  if (game.status !== 'playing' || !game.turn) return out;
  if (activePlayers(game).length <= 1) return out; // no time limit when you're playing on your own
  const limit = (game.turnHours || DEFAULT_TURN_HOURS) * HOUR;
  if (!game.turnStartedAt) resetClock(game, now);
  for (let guard = 0; guard < 50 && game.status === 'playing' && game.turn; guard++) {
    const deadline = game.turnStartedAt + limit;
    if (now < deadline) break;
    const p = game.players[game.turn];
    out.skipped.push(p.id);
    game.skipStreak = (game.skipStreak || 0) + 1;
    log(game, `${p.name} ran out of time, so their turn was skipped`, 'skip');
    if (game.skipStreak >= activePlayers(game).length) { close(game, now); out.closed = true; return out; }
    advanceTurn(game);
    resetClock(game, deadline); // the next player's clock starts when the last one ran out
  }
  if (out.skipped.length) out.turnPassedTo = game.turn;
  const warnAt = game.turnStartedAt + limit - Math.min(WARN_BEFORE_HOURS * HOUR, limit / 2);
  if (game.turn && !game.warned && now >= warnAt) { game.warned = true; out.warn = game.turn; }
  return out;
}

function close(game, now = Date.now()) {
  game.status = 'closed';
  game.turn = null;
  game.closedAt = now;
  game.reason = 'Every player was skipped in a row, so the game was closed.';
  const everyone = Object.values(game.players).filter(p => p.everPlayed);
  const top = Math.max(0, ...everyone.map(p => p.score));
  game.winners = top > 0 ? everyone.filter(p => p.score === top).map(p => p.id) : [];
  game.result = game.winners.length > 1 ? 'draw' : game.winners.length ? 'win' : 'none';
  log(game, 'Nobody made a move for a full round, so the game was closed', 'end');
}

// What's kept once a closed game is deleted: names and scores only, no picture, emails or alerts.
function tombstone(game) {
  const players = {};
  for (const p of Object.values(game.players)) if (p.everPlayed) players[p.id] = { id: p.id, token: p.token, name: p.name, score: p.score, status: p.status, everPlayed: true };
  return { id: game.id, name: game.name, status: 'closed', deleted: true, closedAt: game.closedAt, reason: game.reason, pieceCount: game.pieceCount, cols: game.cols, rows: game.rows,
    placedCount: game.placed.length, hostId: game.hostId, players, order: [], turn: null, turnSeq: game.turnSeq, placed: [], placedBy: {}, winners: game.winners, result: game.result, events: [], turnHours: game.turnHours };
}

// What one viewer is allowed to see. Wrong attempts are never stored, so they can't leak.
function publicState(game, viewerId) {
  const me = viewerId ? game.players[viewerId] : null;
  const players = Object.values(game.players)
    .filter(p => p.status !== 'declined' || p.id === viewerId)
    .map(p => ({ id: p.id, name: p.name, score: p.score, misses: p.misses || 0, status: p.status, isHost: p.id === game.hostId, leftReason: p.leftReason || null }));
  return {
    id: game.id, name: game.name, status: game.status, cols: game.cols, rows: game.rows, pieceCount: game.pieceCount, seed: game.seed,
    hostId: game.hostId, players, order: game.order, turn: game.turn, turnSeq: game.turnSeq,
    placed: game.placed, winners: game.winners, result: game.result, events: game.events.slice(-15),
    maxPlayers: MAX_PLAYERS, minPlayers: MIN_PLAYERS,
    turnHours: game.turnHours || DEFAULT_TURN_HOURS, hourMs: HOUR, warnBeforeHours: WARN_BEFORE_HOURS,
    turnDeadline: game.status === 'playing' && game.turnStartedAt && activePlayers(game).length > 1 ? game.turnStartedAt + (game.turnHours || DEFAULT_TURN_HOURS) * HOUR : null,
    serverNow: Date.now(), closedAt: game.closedAt || null, reason: game.reason || null, placedCount: game.placedCount ?? game.placed.length, deleted: !!game.deleted,
    you: me ? { id: me.id, name: me.name, status: me.status, isHost: me.id === game.hostId, email: me.email, push: !!me.push } : null
  };
}

module.exports = { GameError, gridFor, createGame, findByToken, join, requestRejoin, start, place, leave, remove, admit, decline, tick, tombstone, publicState, activePlayers, PIECE_OPTIONS, TURN_OPTIONS, MAX_PLAYERS, SNAP, HOUR };
