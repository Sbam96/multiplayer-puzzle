// In-browser picture check with NSFW.js. Nothing leaves the device until it passes.
// It runs in a background worker, so the page stays responsive while it loads and checks.
// It's a filter, not a guarantee, so the thresholds lean on the cautious side.
let worker = null, seq = 0;
const waiting = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker('/js/filter-worker.js');
    worker.onmessage = e => { const w = waiting.get(e.data.id); if (w) { waiting.delete(e.data.id); w(e.data); } };
    worker.onerror = e => { for (const w of waiting.values()) w({ ok: false, error: e.message || 'worker failed' }); waiting.clear(); worker = null; };
  }
  return worker;
}

function ask(msg, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const t = setTimeout(() => { waiting.delete(id); reject(new Error('The picture check took too long.')); }, timeoutMs);
    waiting.set(id, r => { clearTimeout(t); r.ok ? resolve(r) : reject(new Error(r.error)); });
    try { getWorker().postMessage({ id, ...msg }); } catch (e) { clearTimeout(t); waiting.delete(id); reject(e); }
  });
}

// Starts loading the model in the background (no effect on the page).
export function warmUp() { return ask({ type: 'warm' }, 60000).catch(() => {}); }

export function verdict(predictions) {
  const p = Object.fromEntries(predictions.map(x => [x.className, x.probability]));
  const porn = p.Porn || 0, hentai = p.Hentai || 0, sexy = p.Sexy || 0;
  const blocked = porn > 0.45 || hentai > 0.45 || sexy > 0.7 || (porn + hentai + sexy) > 0.8;
  return { passed: !blocked, scores: { porn: +porn.toFixed(3), hentai: +hentai.toFixed(3), sexy: +sexy.toFixed(3) } };
}

// source: anything drawable (ImageBitmap, image, canvas). It's shrunk to 224px before checking.
export async function checkImage(source) {
  const w = source.width || source.naturalWidth, h = source.height || source.naturalHeight;
  const k = 224 / Math.max(w, h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  const image = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const r = await ask({ type: 'check', image }, 60000);
  return verdict(r.predictions);
}
