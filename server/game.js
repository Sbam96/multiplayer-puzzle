// Pure game rules. Every function takes a game object, mutates it, and returns a result or throws a GameError.
const crypto = require('crypto');

const MAX_PLAYERS = 5;
const MIN_PLAYERS = 2;
const PIECE_OPTIONS = { 50: [[10, 5], [5, 10]], 100: [[10, 10], [20, 5], [5, 20], [25, 4], [4, 25]], 300: [[20, 15], [15, 20], [25, 12], [12, 25], [30, 10], [10, 30]], 500: [[25, 20], [20, 25], [50, 10], [10, 50]] };
const SNAP = 0.3; // a drop counts as correct within 30% of a piece width of its true spot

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
  return { id: id(10), token: token(), name, email: email || null, score: 0, status: 'active', joinedAt: Date.now(), push: null, everPlayed: false };
}

function createGame({ name, hostName, hostEmail, pieces, cols, rows }) {
  const valid = (PIECE_OPTIONS[pieces] || []).some(([c, r]) => c === cols && r === rows);
  if (!valid) throw new GameError('bad_grid', 'That piece layout is not allowed.');
  const host = newPlayer(hostName, hostEmail);
  const game = {
    id: id(8), name: name || `${hostName}'s puzzle`, createdAt: Date.now(), status: 'lobby',
    pieceCount: pieces, cols, rows, seed: crypto.randomInt(1, 2 ** 31),
    hostId: host.id, players: { [host.id]: host }, order: [], turn: null, turnSeq: 0,
    placed: [], placedBy: {}, winners: [], result: null, events: []
  };
  log(game, `${hostName} created the game`);
  return { game, player: host };
}

function findByToken(game, tok) { return Object.values(game.players).find(p => p.token === tok) || null; }

function join(game, name, email) {
  if (game.status === 'finished') throw new GameError('finished', 'This game has already finished.');
  if (activePlayers(game).length >= MAX_PLAYERS) throw new GameError('full', 'Sorry, this game is full (5 players max).');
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
  if (game.status === 'finished') throw new GameError('finished', 'This game has already finished.');
  if (activePlayers(game).length >= MAX_PLAYERS) throw new GameError('full', 'Sorry, this game is full (5 players max).');
  p.status = 'pending';
  log(game, `${p.name} asked to rejoin`);
  return p;
}

function requireHost(game, byId) {
  if (game.hostId !== byId) throw new GameError('not_host', 'Only the host can do that.');
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}

function start(game, byId) {
  requireHost(game, byId);
  if (game.status !== 'lobby') throw new GameError('bad_state', 'The game has already started.');
  const active = activePlayers(game);
  if (active.length < MIN_PLAYERS) throw new GameError('need_players', 'You need at least 2 players to start.');
  game.order = shuffle(active.map(p => p.id));
  active.forEach(p => { p.everPlayed = true; });
  game.status = 'playing';
  game.turn = game.order[0];
  game.turnSeq++;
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
  if (correct) {
    game.placed.push(pieceId);
    game.placedBy[pieceId] = byId;
    player.score++;
    if (game.placed.length === total) { finish(game); return { correct: true, finished: true }; }
    return { correct: true, finished: false };
  }
  const next = advanceTurn(game);
  return { correct: false, next };
}

function finish(game) {
  game.status = 'finished';
  game.turn = null;
  const everyone = Object.values(game.players).filter(p => p.everPlayed);
  const top = Math.max(...everyone.map(p => p.score));
  game.winners = everyone.filter(p => p.score === top).map(p => p.id);
  game.result = game.winners.length > 1 ? 'draw' : 'win';
  game.finishedAt = Date.now();
  log(game, game.result === 'draw'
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
  if (game.status === 'playing' && !game.turn) { game.turn = targetId; game.turnSeq++; turnPassedTo = targetId; }
  return { turnPassedTo };
}

function decline(game, byId, targetId) {
  requireHost(game, byId);
  const p = game.players[targetId];
  if (!p || p.status !== 'pending') throw new GameError('bad_target', 'No request from that player.');
  p.status = 'declined';
  log(game, `${p.name}'s request was declined`);
}

// What one viewer is allowed to see. Wrong attempts are never stored, so they can't leak.
function publicState(game, viewerId) {
  const me = viewerId ? game.players[viewerId] : null;
  const players = Object.values(game.players)
    .filter(p => p.status !== 'declined' || p.id === viewerId)
    .map(p => ({ id: p.id, name: p.name, score: p.score, status: p.status, isHost: p.id === game.hostId, leftReason: p.leftReason || null }));
  return {
    id: game.id, name: game.name, status: game.status, cols: game.cols, rows: game.rows, pieceCount: game.pieceCount, seed: game.seed,
    hostId: game.hostId, players, order: game.order, turn: game.turn, turnSeq: game.turnSeq,
    placed: game.placed, winners: game.winners, result: game.result, events: game.events.slice(-15),
    maxPlayers: MAX_PLAYERS, minPlayers: MIN_PLAYERS,
    you: me ? { id: me.id, name: me.name, status: me.status, isHost: me.id === game.hostId, email: me.email, push: !!me.push } : null
  };
}

module.exports = { GameError, gridFor, createGame, findByToken, join, requestRejoin, start, place, leave, remove, admit, decline, publicState, activePlayers, PIECE_OPTIONS, MAX_PLAYERS, SNAP };
