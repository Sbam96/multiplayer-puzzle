// Cuts a picture into real jigsaw shapes. Shapes come from the game's seed, so every player sees identical pieces.
export const MARGIN = 0.3; // room around each cell for the knobs, in cell units

function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// One knob, along an edge from u=0 to u=1, v = distance outward (in cell units)
const KNOB = [
  [[0.30, 0], [0.42, -0.03], [0.40, 0.06]],
  [[0.37, 0.14], [0.35, 0.25], [0.50, 0.25]],
  [[0.65, 0.25], [0.63, 0.14], [0.60, 0.06]],
  [[0.58, -0.03], [0.70, 0], [1, 0]]
];

export function makeShapes(cols, rows, seed) {
  const r = rng(seed);
  const edge = () => ({ s: r() < 0.5 ? 1 : -1, j: (r() - 0.5) * 0.08, k: 0.88 + r() * 0.16 });
  const h = [], v = [];
  for (let y = 0; y <= rows; y++) { h[y] = []; for (let x = 0; x < cols; x++) h[y][x] = (y === 0 || y === rows) ? null : edge(); }
  for (let y = 0; y < rows; y++) { v[y] = []; for (let x = 0; x <= cols; x++) v[y][x] = (x === 0 || x === cols) ? null : edge(); }
  return { cols, rows, h, v };
}

// Edge as cubic segments in absolute cell coordinates, in its canonical direction.
function knobSegs(e, map) {
  return KNOB.map((seg, i) => seg.map(([u, w], k) => {
    const last = i === 3 && k === 2;
    const uu = last ? u : u + e.j;
    return map(uu, w * e.s * e.k);
  }));
}
function hEdge(sh, y, x) { // y = row line, from (x,y) to (x+1,y); positive bump points down
  const e = sh.h[y][x];
  const start = [x, y];
  if (!e) return { start, segs: [[[x + 1 / 3, y], [x + 2 / 3, y], [x + 1, y]]] };
  return { start, segs: knobSegs(e, (u, w) => [x + u, y + w]) };
}
function vEdge(sh, y, x) { // x = column line, from (x,y) to (x,y+1); positive bump points right
  const e = sh.v[y][x];
  const start = [x, y];
  if (!e) return { start, segs: [[[x, y + 1 / 3], [x, y + 2 / 3], [x, y + 1]]] };
  return { start, segs: knobSegs(e, (u, w) => [x + w, y + u]) };
}
function reverse({ start, segs }) {
  const pts = [start, ...segs.map(s => s[2])];
  const out = [];
  for (let i = segs.length - 1; i >= 0; i--) out.push([segs[i][1], segs[i][0], pts[i]]);
  return { start: segs[segs.length - 1][2], segs: out };
}

export function piecePath(sh, row, col) {
  const p = new Path2D();
  const edges = [hEdge(sh, row, col), vEdge(sh, row, col + 1), reverse(hEdge(sh, row + 1, col)), reverse(vEdge(sh, row, col))];
  p.moveTo(...edges[0].start);
  for (const e of edges) for (const [a, b, c] of e.segs) p.bezierCurveTo(a[0], a[1], b[0], b[1], c[0], c[1]);
  p.closePath();
  return p;
}

export function isEdgePiece(sh, id) {
  const c = id % sh.cols, r = Math.floor(id / sh.cols);
  return r === 0 || c === 0 || r === sh.rows - 1 || c === sh.cols - 1;
}

export function pieceKind(sh, id) {
  const c = id % sh.cols, r = Math.floor(id / sh.cols);
  const edges = (r === 0) + (c === 0) + (r === sh.rows - 1) + (c === sh.cols - 1);
  return edges >= 2 ? 'corner' : edges === 1 ? 'edge' : 'middle';
}

// Draws one piece onto a canvas at `cell` pixels per cell (bigger = sharper, used by the inspector).
export function renderPiece(img, sh, id, cell, cv = document.createElement('canvas')) {
  const { cols } = sh;
  const c = id % cols, r = Math.floor(id / cols);
  const size = Math.ceil(cell * (1 + 2 * MARGIN));
  cv.width = size; cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.setTransform(cell, 0, 0, cell, (MARGIN - c) * cell, (MARGIN - r) * cell);
  const path = piecePath(sh, r, c);
  ctx.save();
  ctx.clip(path);
  ctx.drawImage(img, 0, 0, sh.cols, sh.rows);
  // soft inner bevel so pieces read as cardboard
  ctx.lineWidth = 0.07; ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.translate(0.012, 0.012); ctx.stroke(path); ctx.translate(-0.024, -0.024);
  ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.stroke(path);
  ctx.restore();
  ctx.lineWidth = 0.018; ctx.strokeStyle = 'rgba(30,20,10,0.55)'; ctx.stroke(path);
  return cv;
}

// Average colour of the middle of a piece, as hue (0-360), saturation and lightness (0-1).
function averageColour(cv) {
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const m = Math.round(cv.width * 0.3), s = Math.max(1, cv.width - 2 * m);
  const d = ctx.getImageData(m, m, s, s).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 16) { if (d[i + 3] < 200) continue; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  if (!n) return { h: 0, s: 0, l: 0.5, rgb: [128, 128, 128] };
  r /= n; g /= n; b /= n;
  const R = r / 255, G = g / 255, B = b / 255, max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2;
  let h = 0, sat = 0;
  if (max !== min) {
    const dd = max - min; sat = l > 0.5 ? dd / (2 - max - min) : dd / (max + min);
    h = max === R ? ((G - B) / dd + (G < B ? 6 : 0)) : max === G ? (B - R) / dd + 2 : (R - G) / dd + 4; h *= 60;
  }
  return { h, s: sat, l, rgb: [r, g, b].map(Math.round) };
}

// Draws every piece once onto its own canvas. CSS then scales them for zoom.
export function renderPieces(img, sh) {
  const total = sh.cols * sh.rows;
  const cap = total >= 300 ? 72 : 110;
  const cell = Math.max(32, Math.min(cap, Math.floor(img.naturalWidth / sh.cols)));
  const canvases = [];
  for (let id = 0; id < total; id++) {
    const cv = renderPiece(img, sh, id, cell);
    cv.className = 'piece';
    cv.dataset.id = id;
    cv.colour = averageColour(cv);
    canvases.push(cv);
  }
  return canvases;
}
