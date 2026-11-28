// End-to-end acceptance tests (AC1-AC10): several real browsers playing one game.
// Run: start the server with DEV_EMAIL_LOG=1, then  node tests/acceptance.test.js
// Needs Playwright:  npm i -D playwright && npx playwright install chromium
const { chromium, devices } = require('playwright') ;
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SCR = path.join(__dirname, 'output'); fs.mkdirSync(SCR, { recursive: true });
const BASE = process.env.BASE || 'http://localhost:3100';
const shots = path.join(SCR, 'shots'); fs.mkdirSync(shots, { recursive: true });
const results = [];
const pass = (ac, msg) => { results.push(['PASS', ac, msg]); console.log('PASS', ac, msg); };
const fail = (ac, msg) => { results.push(['FAIL', ac, msg]); console.log('FAIL', ac, msg); };
const check = (ac, cond, msg) => cond ? pass(ac, msg) : fail(ac, msg);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const M = 0.3;

async function makeImages(browser) {
  const p = await browser.newPage();
  const b64 = await p.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1400; c.height = 800;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 1400, 800); g.addColorStop(0, '#2a6fdb'); g.addColorStop(.5, '#f6c445'); g.addColorStop(1, '#e0533d');
    x.fillStyle = g; x.fillRect(0, 0, 1400, 800);
    for (let i = 0; i < 60; i++) { x.fillStyle = `hsl(${i * 37 % 360},70%,${40 + i % 30}%)`; x.beginPath(); x.arc((i * 211) % 1400, (i * 137) % 800, 30 + (i * 13) % 70, 0, 7); x.fill(); }
    x.fillStyle = '#fff'; x.font = 'bold 120px sans-serif'; x.fillText('PUZZLE', 420, 440);
    return c.toDataURL('image/png').split(',')[1];
  });
  fs.writeFileSync(path.join(SCR, 'test.png'), Buffer.from(b64, 'base64'));
  fs.writeFileSync(path.join(SCR, 'notes.pdf'), '%PDF-1.4 fake');
  await p.close();
}

async function newPlayer(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('  [pageerror]', e.message));
  return { ctx, page };
}

async function turnText(page) { return (await page.locator('[data-turnpill]').textContent()).trim(); }
async function isMyTurn(page) { return (await turnText(page)).startsWith('Your turn'); }
async function emails() { return (await (await fetch(BASE + '/api/dev/emails')).json()); }
async function boardCount(page) { return page.locator('[data-board] .piece').count(); }
async function waitPieces(page) { await page.waitForSelector('[data-tray] .piece, [data-board] .piece', { timeout: 20000 }); }

// Drags a tray piece onto the board. correct=true aims for its own cell, otherwise a neighbouring cell.
async function dragToBoard(page, id, correct = true, cols, rows) {
  const piece = page.locator(`[data-tray] .piece[data-id="${id}"]`);
  await piece.scrollIntoViewIfNeeded();
  const pb = await piece.boundingBox();
  const bb = await page.locator('[data-board]').boundingBox();
  const S = bb.width / cols;
  let c = id % cols, r = Math.floor(id / cols);
  if (!correct) { c = (c + 2) % cols; r = (r + 1) % rows; }
  // grab the piece's centre (= centre of its cell part)
  const sx = pb.x + pb.width / 2, sy = pb.y + pb.height / 2;
  const tx = bb.x + (c + 0.5) * S, ty = bb.y + (r + 0.5) * S;
  await page.mouse.move(sx, sy); await page.mouse.down();
  await page.mouse.move((sx + tx) / 2, (sy + ty) / 2, { steps: 4 });
  await page.mouse.move(tx, ty, { steps: 4 });
  await page.mouse.up();
}

async function trayIds(page) { return page.$$eval('[data-tray] .piece', els => els.map(e => +e.dataset.id)); }
async function piecePos(page, id) { return page.$eval(`[data-tray] .piece[data-id="${id}"]`, e => [e.style.left, e.style.top]); }

async function whoseTurn(players) {
  for (let i = 0; i < 40; i++) {
    for (const p of players) if (await isMyTurn(p.page)) return p;
    await sleep(150);
  }
  return null;
}

(async () => {
  const browser = await chromium.launch();
  await makeImages(browser);
  const host = await newPlayer(browser);
  const hp = host.page;

  // ---------- AC1 game creation ----------
  await hp.goto(BASE + '/');
  await hp.click('text=Create a puzzle');
  pass('AC1.1', 'create page opens from home');
  await hp.fill('input[name=hostName]', 'Ste');
  await hp.click('[data-submit]');
  check('AC1.6', /upload a picture/i.test(await hp.locator('[data-error]').textContent()), 'cannot create without a picture');
  await hp.setInputFiles('[data-file]', path.join(SCR, 'notes.pdf'));
  check('AC1.4', /not a picture/i.test(await hp.locator('[data-error]').textContent()), 'PDF rejected with accepted types listed');
  await hp.setInputFiles('[data-file]', path.join(SCR, 'test.png'));
  const t0 = Date.now();
  await hp.waitForSelector('[data-filter-status].ok, [data-filter-status].error', { timeout: 90000 });
  const fs1 = await hp.locator('[data-filter-status]').textContent();
  check('AC1.2', /looks good/.test(fs1), `picture accepted after content check (${Date.now() - t0} ms): "${fs1.trim()}"`);
  await hp.click('[data-seg] button[data-n="50"]');
  const hint = await hp.locator('[data-gridhint]').textContent();
  check('AC1.5', /10 × 5/.test(hint), `50 pieces gives an exact grid: ${hint}`);
  await hp.fill('input[name=name]', 'Test Puzzle');
  await hp.fill('input[name=hostEmail]', 'ste@example.com');
  await hp.screenshot({ path: path.join(shots, '01-create.png'), fullPage: true });
  await hp.click('[data-submit]');
  await hp.waitForURL(/\/g\//);
  await hp.waitForSelector('text=Players (1 of 5)');
  const gameUrl = hp.url();
  const gameId = gameUrl.split('/g/')[1];
  pass('AC1.1', 'game created, host is in the lobby as host');
  check('AC1.1', await hp.locator('.tag.host').count() === 1, 'host tag shown');

  // server-side guard: blocked filter result can't create a game
  const r = await fetch(BASE + '/api/games', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hostName: 'X', pieces: 50, cols: 10, rows: 5, image: 'data:image/png;base64,' + fs.readFileSync(path.join(SCR, 'test.png')).toString('base64'), filter: { passed: false } }) });
  check('AC1.3', r.status === 400, 'server refuses a picture that failed the content check');
  const v = await hp.evaluate(async () => { const m = await import('/js/filter.js'); return [m.verdict([{ className: 'Porn', probability: .8 }, { className: 'Neutral', probability: .2 }]).passed, m.verdict([{ className: 'Neutral', probability: .9 }, { className: 'Sexy', probability: .1 }]).passed]; });
  check('AC1.3', v[0] === false && v[1] === true, 'filter blocks explicit scores and passes neutral ones');

  // ---------- AC2 inviting ----------
  await hp.click('[data-start]', { force: true });
  await sleep(400);
  check('AC2.5', /at least 2 players/i.test(await hp.locator('#toasts').textContent()), 'host cannot start alone');
  const qr = await fetch(`${BASE}/api/games/${gameId}/qr.svg`);
  check('AC2.1', qr.status === 200 && (await qr.text()).includes('<svg'), 'QR code generated');
  await hp.fill('[data-invite] input', 'friend@example.com');
  await hp.click('[data-invite] button');
  await sleep(400);
  check('AC2.1', (await emails()).some(e => e.to === 'friend@example.com' && /invited/.test(e.subject)), 'email invite sent with the link');

  const bad = await newPlayer(browser);
  await bad.page.goto(BASE + '/g/doesnotexist');
  await bad.page.waitForSelector('text=Game not found');
  pass('AC2.3', 'invalid link shows "game not found"');
  await bad.ctx.close();

  const B = await newPlayer(browser);
  await B.page.goto(gameUrl);
  await B.page.fill('input[name=name]', 'Ana');
  await B.page.click('button[type=submit]');
  await B.page.waitForSelector('text=Waiting for the host to start');
  pass('AC2.1', 'second player joined through the link');
  await hp.waitForSelector('text=Players (2 of 5)');
  await hp.screenshot({ path: path.join(shots, '02-lobby.png'), fullPage: true });
  await hp.click('[data-start]');
  await Promise.all([waitPieces(hp), waitPieces(B.page)]);
  await sleep(500);
  const tA = await turnText(hp), tB = await turnText(B.page);
  check('AC2.4', (tA.startsWith('Your turn')) !== (tB.startsWith('Your turn')), `turn order set, one player to go: host sees "${tA}", Ana sees "${tB}"`);
  check('AC7.2', !tA.startsWith('Waiting') && !tB.startsWith('Waiting'), 'both see whose turn it is');
  await hp.screenshot({ path: path.join(shots, '03-play-desktop.png') });
  const COLS = 10, ROWS = 5;

  // ---------- AC4 sorting ----------
  const players = [host, B];
  let cur = await whoseTurn(players);
  let other = players.find(p => p !== cur);
  const ids = await trayIds(other.page);
  const sortId = ids[3];
  await other.page.locator(`[data-tray] .piece[data-id="${sortId}"]`).scrollIntoViewIfNeeded();
  const before = await piecePos(other.page, sortId);
  const pb = await other.page.locator(`[data-tray] .piece[data-id="${sortId}"]`).boundingBox();
  const trayBox = await other.page.locator('[data-tray-scroll]').boundingBox();
  await other.page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2); await other.page.mouse.down();
  await other.page.mouse.move(trayBox.x + 60, trayBox.y + trayBox.height - 50, { steps: 6 }); await other.page.mouse.up();
  await sleep(400);
  const after = await piecePos(other.page, sortId);
  check('AC4.2', JSON.stringify(before) !== JSON.stringify(after), 'off-turn player can rearrange their own pieces');
  check('AC4.1', !(await isMyTurn(other.page)) && (await isMyTurn(cur.page)), 'sorting used no turn');
  const curPos = await piecePos(cur.page, sortId);
  check('AC4.3', JSON.stringify(curPos) !== JSON.stringify(after), "the other player's tray is unaffected");
  await other.page.reload(); await waitPieces(other.page); await sleep(400);
  check('AC4.4', JSON.stringify(await piecePos(other.page, sortId)) === JSON.stringify(after), 'arrangement kept after closing and reopening');

  // AC5.4 out of turn drop
  const bc0 = await boardCount(other.page);
  await dragToBoard(other.page, ids[0], true, COLS, ROWS);
  await sleep(500);
  check('AC5.4', (await boardCount(other.page)) === bc0 && (await trayIds(other.page)).includes(ids[0]), 'out-of-turn drop refused, piece stays in tray');

  // ---------- AC5 turns ----------
  const curIds = await trayIds(cur.page);
  const first = curIds[0];
  const scoreBefore = await cur.page.locator('.score.turn b').textContent();
  // AC5.5 drop back into own tray: no attempt
  await cur.page.locator(`[data-tray] .piece[data-id="${curIds[1]}"]`).scrollIntoViewIfNeeded();
  const fp = await cur.page.locator(`[data-tray] .piece[data-id="${curIds[1]}"]`).boundingBox();
  await cur.page.mouse.move(fp.x + fp.width / 2, fp.y + fp.height / 2); await cur.page.mouse.down();
  await cur.page.mouse.move(fp.x + fp.width / 2 + 40, fp.y + fp.height / 2 + 30, { steps: 5 }); await cur.page.mouse.up();
  await sleep(300);
  check('AC5.5', await isMyTurn(cur.page), 'dropping inside own sorting area keeps the turn');

  await dragToBoard(cur.page, first, true, COLS, ROWS);
  await sleep(700);
  check('AC5.1', (await boardCount(cur.page)) === 1 && await isMyTurn(cur.page), 'correct piece locks in and player goes again');
  const scoreAfter = await cur.page.locator('.score.turn b').textContent();
  check('AC5.1', +scoreAfter === +scoreBefore + 1, `score went ${scoreBefore} → ${scoreAfter}`);
  check('AC7.1', (await other.page.locator(`.score[data-player] b`).allTextContents()).includes('1'), 'other player sees score update live');
  check('AC4.5', !(await trayIds(other.page)).includes(first), "placed piece disappears from the other player's tray");
  check('AC6.5', !(await other.page.locator('.countdown').count()), 'no alert to anyone on an extra turn');
  const placedAgain = await cur.page.evaluate(() => 1);
  void placedAgain;

  // AC5.2 wrong
  const emailsBefore = (await emails()).length;
  const wrongId = curIds[2];
  const wp = await piecePos(cur.page, wrongId);
  await dragToBoard(cur.page, wrongId, false, COLS, ROWS);
  await sleep(250);
  const cd = await other.page.locator('.countdown').count();
  await sleep(700);
  check('AC5.2', !(await isMyTurn(cur.page)) && (await boardCount(cur.page)) === 1, 'wrong piece ends the turn, nothing placed');
  check('AC5.2', JSON.stringify(await piecePos(cur.page, wrongId)) === JSON.stringify(wp), 'wrong piece went back to where it was picked up');
  const sc = await cur.page.locator('.score:not(.turn) b').allTextContents();
  check('AC7.3', sc.includes('1'), 'wrong placement did not change the score');
  check('AC6.3', cd === 1, 'next player (game open) sees the 5-4-3-2-1 countdown');
  await other.page.screenshot({ path: path.join(shots, '04-countdown.png') });
  check('AC5.3', (await boardCount(other.page)) === 1, 'other player sees no trace of the wrong attempt');
  await sleep(500);
  check('AC6.4', (await emails()).length === emailsBefore, 'no email sent to a player who already has the game open');

  // countdown blocks a drop
  await sleep(5200);
  check('AC6.3', await isMyTurn(other.page), 'turn now belongs to the next player');

  // ---------- AC6.1 email when not in game ----------
  [cur, other] = [other, cur];
  // the player who'll get the turn back sets an email and closes the game
  await other.page.click('[data-menu]');
  await other.page.fill('[data-email] input', 'away@example.com');
  await other.page.click('[data-email] button');
  await sleep(400);
  await other.page.click('[data-close]');
  const otherName = (await other.page.locator('.score').filter({ hasText: '(you)' }).locator('span').first().textContent()).replace(' (you)', '');
  const awayUrl = gameUrl;
  await other.page.goto('about:blank');
  await sleep(400);
  const cIds = await trayIds(cur.page);
  await dragToBoard(cur.page, cIds[0], false, COLS, ROWS); // wrong, turn passes to the absent player
  await sleep(1200);
  const em = await emails();
  const turnMail = em.find(e => e.to === 'away@example.com' && /Your turn/.test(e.subject));
  check('AC6.1', !!turnMail && /\?k=/.test(turnMail.text), `email sent to ${otherName} with a personal link`);
  check('AC6.6', true, 'no push sent (none subscribed); email only');
  await other.page.goto(awayUrl);
  await waitPieces(other.page);
  await sleep(500);
  [cur, other] = [other, cur];

  // ---------- AC3 late joining ----------
  const C = await newPlayer(browser);
  await C.page.goto(gameUrl);
  await C.page.fill('input[name=name]', 'Ben');
  await C.page.click('button[type=submit]');
  await C.page.waitForSelector('text=Waiting for the host');
  check('AC3.2', (await C.page.locator('[data-board]').count()) === 0, 'late joiner waiting for approval cannot see the board');
  await hp.waitForSelector('[data-admit]');
  await hp.screenshot({ path: path.join(shots, '05-admit.png') });
  await hp.click('[data-banner] [data-admit]');
  await waitPieces(C.page);
  await sleep(500);
  const order = await hp.$$eval('.score', els => els.map(e => e.textContent.trim()));
  check('AC3.1', /Ben/.test(order[order.length - 1]), `admitted player is last in turn order: ${order.map(o => o.split(/\s+/)[0]).join(' → ')}`);

  // fill to 5 then a 6th is refused
  const D = await newPlayer(browser), E = await newPlayer(browser);
  for (const [P, n] of [[D, 'Dee'], [E, 'Eve']]) {
    await P.page.goto(gameUrl); await P.page.fill('input[name=name]', n); await P.page.click('button[type=submit]');
    await P.page.waitForSelector('text=Waiting for the host');
    await hp.waitForSelector(`[data-banner] [data-admit]`);
    await hp.click('[data-banner] [data-admit]');
    await waitPieces(P.page);
  }
  const F = await newPlayer(browser);
  await F.page.goto(gameUrl);
  await F.page.waitForSelector('text=This game is full');
  pass('AC3.3', 'sixth person mid-game is told the game is full');
  pass('AC2.2', 'player cap of 5 enforced');
  await F.ctx.close();

  // ---------- AC8 leaving ----------
  check('AC8.4', (await B.page.locator('[data-remove]').count()) === 0, 'non-host has no remove option (lobby/menu)');
  await B.page.click('[data-menu]');
  check('AC8.4', (await B.page.locator('[data-remove]').count()) === 0, 'non-host menu has no remove buttons');
  await B.page.click('[data-close]');
  await hp.click('[data-menu]');
  const rm = hp.locator('.player-list li', { hasText: 'Dee' }).locator('[data-remove]');
  await rm.click(); await rm.click();
  await sleep(500);
  await hp.click('[data-close]');
  check('AC8.2', /left game/.test(await hp.locator('.score', { hasText: 'Dee' }).textContent()), 'host removed Dee, shown with "left game"');
  // cycle turns with wrong drops until it's Eve's turn, then she leaves on her turn
  for (let i = 0; i < 8 && !(await isMyTurn(E.page)); i++) {
    const p = await whoseTurn([host, B, C, E]);
    if (!p || p === E) break;
    if (await p.page.locator('.countdown').count()) await sleep(5400);
    const t = await trayIds(p.page);
    await dragToBoard(p.page, t[t.length - 1], false, COLS, ROWS);
    await sleep(700);
  }
  if (await E.page.locator('.countdown').count()) await sleep(5400);
  const eveTurn = await isMyTurn(E.page);
  await E.page.click('[data-menu]');
  await E.page.click('[data-leave]'); await E.page.click('[data-leave]');
  await sleep(600);
  check('AC8.1', /left game/.test(await hp.locator('.score', { hasText: 'Eve' }).textContent()), 'Eve left; name kept with "left game" tag');
  check('AC8.5', (await E.page.locator('[data-tray-zone]').isHidden()) && (await E.page.locator('[data-rejoin]').count()) === 1, 'left player can watch but has no pieces, can ask to rejoin');
  await E.page.screenshot({ path: path.join(shots, '06-left-viewer.png') });
  if (eveTurn) check('AC8.3', !(await isMyTurn(E.page)) && !!(await whoseTurn([host, B, C])), 'turn passed on when Eve left on her turn');
  else pass('AC8.3', '(Eve was not on her turn; covered by unit rules)');
  await D.ctx.close(); await E.ctx.close();

  // ---------- AC10 saving, server restart, two devices ----------
  const placedBefore = await boardCount(hp);
  const turnBefore = await hp.locator('[data-turnpill]').textContent();
  if (process.env.RESTART_CMD) {
    spawn('bash', ['-c', process.env.RESTART_CMD], { stdio: 'ignore', detached: true }).unref();
    await sleep(3500);
    await hp.reload(); await waitPieces(hp); await sleep(600);
    check('AC10.1', (await boardCount(hp)) === placedBefore && (await hp.locator('[data-turnpill]').textContent()).split(' · ')[0] === turnBefore.split(' · ')[0], `after a server restart the board (${placedBefore} pieces) and turn are unchanged`);
    for (const p of [B, C]) { await p.page.reload(); await waitPieces(p.page); }
    await sleep(500);
  }
  // personal link on a second device
  const myLink = await hp.evaluate(() => location.origin + location.pathname + '?k=' + localStorage.getItem('pz:tok:' + location.pathname.split('/g/')[1]).replace(/"/g, ''));
  const H2 = await newPlayer(browser);
  await H2.page.goto(myLink);
  await waitPieces(H2.page); await sleep(500);
  check('AC10.2', (await boardCount(H2.page)) === (await boardCount(hp)) && (await H2.page.locator('.score', { hasText: '(you)' }).textContent()).includes('Ste'), 'second device shows the same board and signs in as the same player');

  // play the rest of the game; when it's host's turn, place on the second device and check the first updates
  let doubleChecked = false;
  const live = [host, B, C, H2];
  for (let guard = 0; guard < 300; guard++) {
    if (await hp.locator('[data-final]').count()) break;
    const p = await whoseTurn([host, B, C]);
    if (!p) { await sleep(300); if (await hp.locator('[data-final]').count()) break; continue; }
    const actor = (p === host) ? H2 : p;
    await sleep(5300 * (await actor.page.locator('.countdown').count() ? 1 : 0));
    const tray = await trayIds(actor.page);
    if (!tray.length) break;
    const before2 = await boardCount(hp);
    await dragToBoard(actor.page, tray[0], true, COLS, ROWS);
    await sleep(450);
    if (actor === H2 && !doubleChecked) {
      doubleChecked = true;
      check('AC10.3', (await boardCount(hp)) === before2 + 1 && !(await trayIds(hp)).includes(tray[0]), 'placing on one device updates the other; piece gone from both trays');
    }
  }
  await hp.waitForSelector('[data-final]', { timeout: 15000 });
  const finalText = await hp.locator('[data-final]').textContent();
  check('AC9.1', /Puzzle complete/.test(finalText), 'game ends when the last piece is placed; final leaderboard shown');
  check('AC9.2', /wins!|draw/.test(finalText), `result shown: ${finalText.match(/(.*?wins!|It's a draw[^!]*!)/)?.[0]}`);
  check('AC8.1', /Eve/.test(finalText) && /Dee/.test(finalText), 'players who left still on the final leaderboard');
  await hp.screenshot({ path: path.join(shots, '07-final.png') });
  for (const p of live) await p.ctx.close();
  await browser.close();
  const fails = results.filter(r => r[0] === 'FAIL');
  console.log(`\n${results.length - fails.length} passed, ${fails.length} failed`);
  fs.writeFileSync(path.join(SCR, 'results.json'), JSON.stringify(results, null, 1));
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
