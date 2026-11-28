const { chromium, devices } = require('playwright'); const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3100'; const sleep = ms => new Promise(r => setTimeout(r, ms));
// Checks the sorting tray: separate tray zoom, pinch, sort into rows (edges / colour), inspect a piece.
// Run with the server on :3100:  node tests/sorting.test.js
const OUT = __dirname + '/output/'; fs.mkdirSync(OUT + 'shots', { recursive: true });
const SH = OUT + 'shots/';
let fails = 0; const check = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
(async () => {
  const imgB = await chromium.launch(); const ip = await imgB.newPage();
  const img = await ip.evaluate(() => { const c = document.createElement('canvas'); c.width = 1400; c.height = 800; const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 1400, 800); g.addColorStop(0, '#2a6fdb'); g.addColorStop(.5, '#f6c445'); g.addColorStop(1, '#e0533d'); x.fillStyle = g; x.fillRect(0, 0, 1400, 800);
    for (let i = 0; i < 60; i++) { x.fillStyle = `hsl(${i * 37 % 360},70%,${40 + i % 30}%)`; x.beginPath(); x.arc((i * 211) % 1400, (i * 137) % 800, 30 + (i * 13) % 70, 0, 7); x.fill(); }
    return c.toDataURL('image/png'); });
  await imgB.close();
  const j = await (await fetch(BASE + '/api/games', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hostName: 'Ste', pieces: 300, cols: 20, rows: 15, image: img, filter: { passed: true } }) })).json();
  const b = await chromium.launch();
  const gctx = await b.newContext({ viewport: { width: 1280, height: 800 } }); const g = await gctx.newPage();
  await g.goto(BASE + '/g/' + j.id); await g.fill('input[name=name]', 'Ana'); await g.click('button[type=submit]');
  const dctx = await b.newContext({ viewport: { width: 1280, height: 820 } }); const d = await dctx.newPage();
  d.on('pageerror', e => console.log('pageerror', e.message));
  await d.goto(BASE + '/g/' + j.id + '?k=' + j.token);
  await d.waitForSelector('text=Players (2 of 5)'); await d.click('[data-start]');
  await d.waitForSelector('[data-tray] .piece'); await sleep(800);
  const size = sel => d.$eval(sel, e => parseFloat(e.style.width));
  const boardW = async () => d.$eval('[data-board]', e => parseFloat(e.style.width));
  // ---- tray zoom is separate from board zoom
  const t0 = await size('[data-tray] .piece'), b0 = await boardW();
  await d.click('[data-zoom="tray:1"]'); await d.click('[data-zoom="tray:1"]'); await sleep(200);
  const t1 = await size('[data-tray] .piece'), b1 = await boardW();
  check(t1 > t0 * 1.4 && b1 === b0, `tray zoom in grows pieces ${t0.toFixed(0)}→${t1.toFixed(0)}px, board unchanged (${b0}px)`);
  await d.click('[data-zoom="board:1"]'); await sleep(200);
  check((await boardW()) > b0 && (await size('[data-tray] .piece')) === t1, 'board zoom is independent of the tray');
  // ctrl + wheel on the tray
  const tb = await d.locator('[data-tray-scroll]').boundingBox();
  await d.mouse.move(tb.x + 100, tb.y + 100); await d.keyboard.down('Control'); await d.mouse.wheel(0, 200); await d.keyboard.up('Control'); await sleep(200);
  check((await size('[data-tray] .piece')) < t1, 'ctrl + scroll zooms the tray out');
  // ---- sort: corners & edges
  await d.click('[data-sort]'); await d.screenshot({ path: SH + 's1-menu.png' });
  await d.click('[data-arrange="edges"]'); await sleep(400);
  const labels = await d.$$eval('.traylabel', ls => ls.map(l => l.textContent.trim().replace(/\s+/g, ' ')));
  check(labels.join('|') === 'Corners 4|Edges 62|Middle 234', 'edge sort labels: ' + labels.join(' | '));
  const kinds = await d.evaluate(() => {
    const ps = [...document.querySelectorAll('[data-tray] .piece')].map(e => ({ id: +e.dataset.id, x: parseFloat(e.style.left), y: parseFloat(e.style.top) }));
    ps.sort((a, b) => a.y - b.y || a.x - b.x);
    const kind = id => { const c = id % 20, r = Math.floor(id / 20); const n = (r === 0) + (c === 0) + (r === 14) + (c === 19); return n >= 2 ? 'C' : n ? 'E' : 'M'; };
    return ps.map(p => kind(p.id)).join('');
  });
  check(/^C{4}E{62}M{234}$/.test(kinds), 'pieces laid out in order: corners, then edges, then middle');
  const rowsY = async () => d.$$eval('[data-tray] .piece', es => new Set(es.map(e => e.style.top)).size);
  const r1 = await rowsY();
  await d.click('[data-zoom="tray:1"]'); await sleep(300);
  const r2 = await rowsY();
  check(r2 > r1, `rows reflow when zooming in (${r1} → ${r2} rows)`);
  await d.screenshot({ path: SH + 's2-edges.png' });
  // ---- colour sort
  await d.click('[data-sort]'); await d.click('[data-arrange="colour"]'); await sleep(400);
  const cl = await d.$$eval('.traylabel', ls => ls.map(l => l.textContent.trim().replace(/\s+/g, ' ')));
  const total = cl.reduce((a, l) => a + +l.split(' ').pop(), 0);
  check(cl.length >= 3 && total === 300, `colour sort groups (${cl.length}): ${cl.join(' | ')}`);
  await d.screenshot({ path: SH + 's3-colour.png' });
  // ---- moving a piece by hand keeps it put, and sorting survives a reload
  const first = d.locator('[data-tray] .piece').nth(5); await first.scrollIntoViewIfNeeded();
  const fb = await first.boundingBox(); const fid = await first.getAttribute('data-id');
  await d.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2); await d.mouse.down(); await d.mouse.move(fb.x + 90, fb.y + 50, { steps: 5 }); await d.mouse.up(); await sleep(300);
  const moved = await d.$eval(`[data-tray] .piece[data-id="${fid}"]`, e => e.style.left + e.style.top);
  const T = await size('[data-tray] .piece');
  await d.reload(); await d.waitForSelector('[data-tray] .piece'); await sleep(700);
  check((await d.$eval(`[data-tray] .piece[data-id="${fid}"]`, e => e.style.left + e.style.top)) === moved && (await size('[data-tray] .piece')) === T && (await d.locator('.traylabel').count()) === cl.length,
    'after reload: hand-moved piece, tray zoom and row labels all kept');
  // ---- inspect with a double-click
  const p = d.locator('[data-tray] .piece').nth(10); await p.scrollIntoViewIfNeeded(); await p.dblclick(); await sleep(300);
  check(await d.locator('[data-inspect] canvas').count() === 1, 'double-click opens the piece up close');
  const ib = await d.locator('[data-inspect] canvas').boundingBox();
  check(ib.width > 250, `inspector shows the piece large (${Math.round(ib.width)}px)`);
  await d.screenshot({ path: SH + 's4-inspect.png' });
  await d.keyboard.press('Escape'); await sleep(200);
  check(await d.locator('[data-inspect]').count() === 0, 'Escape closes the inspector');
  // ---- drag from big tray zoom onto the board places correctly (piece rescales to board)
  if (!(await d.locator('[data-turnpill]').textContent()).startsWith('Your turn')) {
    await g.waitForSelector('[data-tray] .piece');
    const gid = +(await g.locator('[data-tray] .piece').nth(0).getAttribute('data-id'));
    const gp = g.locator(`[data-tray] .piece[data-id="${gid}"]`); await gp.scrollIntoViewIfNeeded();
    const gb = await gp.boundingBox(), gbb = await g.locator('[data-board]').boundingBox(); const gS = gbb.width / 20;
    const wc = (gid % 20 + 5) % 20, wr = Math.floor(gid / 20);
    await g.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2); await g.mouse.down(); await g.mouse.move(gbb.x + (wc + .5) * gS, gbb.y + (wr + .5) * gS, { steps: 6 }); await g.mouse.up();
    await sleep(6800);
  }
  await d.locator('[data-tray-scroll]').evaluate(e => e.scrollTop = 0);
  await d.locator('[data-board-scroll]').evaluate(e => { e.scrollTop = 0; e.scrollLeft = 0; });
  if ((await d.locator('[data-turnpill]').textContent()).startsWith('Your turn')) {
    const id = await d.evaluate(() => { const sc = document.querySelector('[data-tray-scroll]').getBoundingClientRect(); const e = document.elementFromPoint(sc.left + 80, sc.top + 100); return +e.closest('.piece').dataset.id; });
    const pc = d.locator(`[data-tray] .piece[data-id="${id}"]`); await pc.scrollIntoViewIfNeeded();
    const pb = await pc.boundingBox(); const bb = await d.locator('[data-board]').boundingBox(); const S = bb.width / 20;
    const tx = bb.x + (id % 20 + 0.5) * S, ty = bb.y + (Math.floor(id / 20) + 0.5) * S;
    if (tx < 740 && ty < 800 && ty > 130) {
      await d.mouse.move(pb.x + pb.width / 2 + 7, pb.y + pb.height / 2 - 5); await d.mouse.down();
      await d.mouse.move(tx + 7, ty - 5, { steps: 8 }); await d.mouse.up(); await sleep(600);
      check(await d.locator('[data-board] .piece').count() === 1, 'piece dragged from a zoomed-in tray lands correctly on the board');
    } else console.log('skip board drop (target off-screen)', tx, ty);
  } else console.log('skip board drop (not my turn)');
  // ---- phone: pinch zoom on the tray, double-tap to inspect
  const pctx = await b.newContext({ ...devices['iPhone 13'] }); const ph = await pctx.newPage();
  await ph.goto(BASE + '/g/' + j.id + '?k=' + j.token); await ph.waitForSelector('[data-tray] .piece'); await sleep(700);
  const cdp = await pctx.newCDPSession(ph);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
  const ps0 = await ph.$eval('[data-tray] .piece', e => parseFloat(e.style.width));
  const tr = await ph.locator('[data-tray-scroll]').boundingBox(); const cx = tr.x + tr.width / 2, cy = tr.y + tr.height / 2;
  await touch('touchStart', [[cx - 40, cy], [cx + 40, cy]]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [[cx - 40 - i * 8, cy], [cx + 40 + i * 8, cy]]); await sleep(20); }
  await touch('touchEnd', []); await sleep(400);
  const ps1 = await ph.$eval('[data-tray] .piece', e => parseFloat(e.style.width));
  check(ps1 > ps0 * 1.5, `pinch on the tray zooms pieces ${ps0.toFixed(0)}→${ps1.toFixed(0)}px`);
  await ph.screenshot({ path: SH + 's5-phone-pinched.png' });
  const vis = await ph.evaluate(() => { const sc = document.querySelector('[data-tray-scroll]').getBoundingClientRect(); const e = document.elementFromPoint(sc.left + sc.width * 0.35, sc.top + sc.height * 0.35); return e && e.closest('.piece') && e.closest('.piece').dataset.id; });
  const vb = await ph.locator(`[data-tray] .piece[data-id="${vis}"]`).boundingBox();
  for (let k = 0; k < 2; k++) { await touch('touchStart', [[vb.x + vb.width / 2, vb.y + vb.height / 2]]); await sleep(60); await touch('touchEnd', []); await sleep(120); }
  await sleep(300);
  check(await ph.locator('[data-inspect] canvas').count() === 1, 'double-tap on a phone opens the piece up close');
  await ph.screenshot({ path: SH + 's6-phone-inspect.png' });
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'all passed');
})().catch(e => { console.error(e); process.exit(2); });
