// In-browser picture check with NSFW.js. Nothing leaves the device until it passes.
// It's a filter, not a guarantee, so the thresholds lean on the cautious side.
let modelPromise = null;

function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
}

export function warmUp() {
  if (!modelPromise) {
    modelPromise = (async () => {
      await loadScript('/vendor/nsfwjs.min.js');
      await loadScript('/vendor/nsfw-model/model.min.js');
      await loadScript('/vendor/nsfw-model/group1-shard1of1.min.js');
      try { window.tf && window.tf.enableProdMode(); } catch {}
      return window.nsfwjs.load('MobileNetV2');
    })();
    modelPromise.catch(() => { modelPromise = null; });
  }
  return modelPromise;
}

export function verdict(predictions) {
  const p = Object.fromEntries(predictions.map(x => [x.className, x.probability]));
  const porn = p.Porn || 0, hentai = p.Hentai || 0, sexy = p.Sexy || 0;
  const blocked = porn > 0.45 || hentai > 0.45 || sexy > 0.7 || (porn + hentai + sexy) > 0.8;
  return { passed: !blocked, scores: { porn: +porn.toFixed(3), hentai: +hentai.toFixed(3), sexy: +sexy.toFixed(3) } };
}

export async function checkImage(canvas) {
  const model = await warmUp();
  const predictions = await model.classify(canvas, 5);
  return verdict(predictions);
}
