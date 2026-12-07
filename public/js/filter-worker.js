// Runs the picture check off the main thread so the page never freezes while it works.
self.window = self; // the library bundle expects a window object
importScripts('/vendor/nsfwjs.min.js', '/vendor/nsfw-model/model.min.js', '/vendor/nsfw-model/group1-shard1of1.min.js');
let ready = null;
function load() {
  if (!ready) ready = (async () => {
    const tf = self.tf || (self.nsfwjs && self.nsfwjs.tf);
    let backend = 'unknown';
    if (tf) {
      // WebGL in a worker is fast where supported; otherwise the CPU is fine for one small image
      try { if (typeof OffscreenCanvas === 'undefined' || !(await tf.setBackend('webgl'))) throw 0; }
      catch { try { await tf.setBackend('cpu'); } catch {} }
      try { await tf.ready(); backend = tf.getBackend(); tf.enableProdMode(); } catch {}
    }
    const model = await self.nsfwjs.load('MobileNetV2');
    return { model, backend };
  })();
  return ready;
}
self.onmessage = async (e) => {
  const { id, type, image } = e.data || {};
  try {
    const { model, backend } = await load();
    if (type === 'warm') return self.postMessage({ id, ok: true, backend });
    const predictions = await model.classify(image, 5);
    self.postMessage({ id, ok: true, predictions, backend });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
