/* glb_export.js — skriver en byggnad som binärt glTF 2.0 (.glb), så att kunden kan se den i kundportalen.

   Indata är nät som redan finns i 3D-vyn: hörn, normaler och index i världskoordinater, och ett material med
   färg (linjär RGB), opacitet, råhet och metallighet. Nät med samma material slås ihop till en primitiv.
   Dolda element ligger kvar i indexbufferten som trianglar med tre lika hörn; de tas bort här, och hörn som
   inga trianglar använder följer inte med. Utdata är en Uint8Array: header, JSON-del och binär del. */
(function (root) {
  'use strict';

  const ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963, FLOAT = 5126, UINT32 = 5125;

  // ett nät utan dolda trianglar och utan oanvända hörn
  function kompakt(n) {
    const idx = n.idx, pos = n.pos, nor = n.nor;
    const map = new Int32Array(pos.length / 3).fill(-1); const ni = []; let nv = 0;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      if (a === b || b === c || a === c) continue;
      for (const v of [a, b, c]) { if (map[v] < 0) map[v] = nv++; ni.push(map[v]); }
    }
    const p = new Float32Array(nv * 3), q = nor ? new Float32Array(nv * 3) : null;
    for (let v = 0; v < map.length; v++) {
      const m = map[v]; if (m < 0) continue;
      p[m * 3] = pos[v * 3]; p[m * 3 + 1] = pos[v * 3 + 1]; p[m * 3 + 2] = pos[v * 3 + 2];
      if (q) { q[m * 3] = nor[v * 3]; q[m * 3 + 1] = nor[v * 3 + 1]; q[m * 3 + 2] = nor[v * 3 + 2]; }
    }
    return { pos: p, nor: q, idx: Uint32Array.from(ni) };
  }

  const matNyckel = m => [m.color.map(x => x.toFixed(4)).join(','), (m.opacity ?? 1).toFixed(3), (m.roughness ?? 0.8).toFixed(2), (m.metalness ?? 0).toFixed(2)].join('|');

  function write(nat, opt = {}) {
    // samla per material
    const grupper = new Map();
    for (const n of nat) {
      const k = kompakt(n); if (!k.idx.length) continue;
      const nyck = matNyckel(n.mat);
      if (!grupper.has(nyck)) grupper.set(nyck, { mat: n.mat, delar: [] });
      grupper.get(nyck).delar.push(k);
    }
    const bin = []; let off = 0; const bufferViews = [], accessors = [], materials = [], primitives = [];
    const lagg = (arr, target) => {
      const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      bufferViews.push({ buffer: 0, byteOffset: off, byteLength: bytes.length, target });
      bin.push(bytes); off += bytes.length;
      const pad = (4 - (off % 4)) % 4; if (pad) { bin.push(new Uint8Array(pad)); off += pad; }
      return bufferViews.length - 1;
    };
    let tri = 0; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const { mat, delar } of grupper.values()) {
      const nv = delar.reduce((s, d) => s + d.pos.length / 3, 0), ni = delar.reduce((s, d) => s + d.idx.length, 0);
      const P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), I = new Uint32Array(ni);
      const harNor = delar.every(d => d.nor);
      let vo = 0, io = 0;
      for (const d of delar) {
        P.set(d.pos, vo * 3); if (harNor) N.set(d.nor, vo * 3);
        for (let i = 0; i < d.idx.length; i++) I[io + i] = d.idx[i] + vo;
        vo += d.pos.length / 3; io += d.idx.length;
      }
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < P.length; i += 3) for (let j = 0; j < 3; j++) { const v = P[i + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
      for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], mn[j]); hi[j] = Math.max(hi[j], mx[j]); }
      const attributes = {};
      accessors.push({ bufferView: lagg(P, ARRAY_BUFFER), componentType: FLOAT, count: nv, type: 'VEC3', min: mn, max: mx });
      attributes.POSITION = accessors.length - 1;
      if (harNor) { accessors.push({ bufferView: lagg(N, ARRAY_BUFFER), componentType: FLOAT, count: nv, type: 'VEC3' }); attributes.NORMAL = accessors.length - 1; }
      accessors.push({ bufferView: lagg(I, ELEMENT_ARRAY_BUFFER), componentType: UINT32, count: ni, type: 'SCALAR' });
      const a = mat.opacity ?? 1;
      const m = { name: mat.name || 'material', doubleSided: true,
        pbrMetallicRoughness: { baseColorFactor: [mat.color[0], mat.color[1], mat.color[2], a], metallicFactor: mat.metalness ?? 0, roughnessFactor: mat.roughness ?? 0.8 } };
      if (a < 0.999) m.alphaMode = 'BLEND';
      materials.push(m);
      primitives.push({ attributes, indices: accessors.length - 1, material: materials.length - 1, mode: 4 });
      tri += ni / 3;
    }
    const json = {
      asset: { version: '2.0', generator: 'Dahl kalkylportal' },
      scene: 0, scenes: [{ nodes: primitives.length ? [0] : [] }],
      nodes: primitives.length ? [{ mesh: 0, name: opt.name || 'Byggnad' }] : [],
      meshes: primitives.length ? [{ name: opt.name || 'Byggnad', primitives }] : [],
      materials, accessors, bufferViews,
      buffers: [{ byteLength: off }],
      extras: { trianglar: tri, ...(opt.extras || {}) },
    };
    if (!primitives.length) { delete json.buffers; delete json.accessors; delete json.bufferViews; delete json.materials; delete json.meshes; }
    let js = new TextEncoder().encode(JSON.stringify(json));
    const jpad = (4 - (js.length % 4)) % 4; if (jpad) { const t = new Uint8Array(js.length + jpad); t.set(js); t.fill(0x20, js.length); js = t; }
    const total = 12 + 8 + js.length + (off ? 8 + off : 0);
    const out = new Uint8Array(total); const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
    dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4E4F534A, true); out.set(js, 20);
    if (off) {
      let p = 20 + js.length; dv.setUint32(p, off, true); dv.setUint32(p + 4, 0x004E4942, true); p += 8;
      for (const b of bin) { out.set(b, p); p += b.length; }
    }
    return { bytes: out, trianglar: tri, material: materials.length, min: lo, max: hi };
  }

  // läser tillbaka header och JSON-del (för tester och för en snabb kontroll innan uppladdning)
  function read(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== 0x46546C67 || dv.getUint32(4, true) !== 2) throw new Error('inte glTF 2.0');
    const jl = dv.getUint32(12, true); if (dv.getUint32(16, true) !== 0x4E4F534A) throw new Error('JSON-delen saknas');
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jl)));
    const p = 20 + jl; const bin = p < bytes.length ? bytes.subarray(p + 8, p + 8 + dv.getUint32(p, true)) : null;
    return { json, bin, length: dv.getUint32(8, true) };
  }

  const api = { write, read, kompakt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GLBEXPORT = api;
})(typeof self !== 'undefined' ? self : this);
