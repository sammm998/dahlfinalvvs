/* lib/ifc_worker.js - kör IFC-parsningen utanför huvudtråden. Stora filer (>400 MB) parsas strömmande så
   minnet inte slår i strängtaket; mindre filer läses som en sträng. */
importScripts('ifc_parse.js');
self.onmessage = async (e) => {
  const d = e.data || {};
  try {
    const file = d.file, name = d.name;
    const big = file && typeof file.size === 'number' && file.size > 400 * 1024 * 1024 && typeof file.stream === 'function';
    let model;
    if (big) {
      self.postMessage({ stage: 'stream' });
      model = await self.IFCP.parseIfcStream(file.stream(), name, b => self.postMessage({ stage: 'bytes', bytes: b }));
    } else {
      let text = d.text;
      if (text == null && file) { self.postMessage({ stage: 'read' }); text = await file.text(); }
      self.postMessage({ stage: 'parse' });
      model = self.IFCP.parseIfc(text, name);
    }
    self.postMessage({ ok: true, model });
  } catch (err) {
    self.postMessage({ ok: false, error: String((err && err.message) || err) });
  }
};
