/* Prov för GLB-skrivaren som kundportalens 3D-modell bygger på: filen ska vara giltig glTF 2.0, dolda
   trianglar och oanvända hörn ska inte följa med, och nät med samma material ska bli en primitiv. */
const G = require('../artifact/lib/glb_export.js');

let fel = 0, ok = 0;
const pa = (vad, villkor) => { if (villkor) { ok++; console.log('ok   ' + vad); } else { fel++; console.log('FEL  ' + vad); } };

// en kub på 1 m (8 hörn, 12 trianglar) och en dold triangel som pekar på samma hörn tre gånger
const kub = () => {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, 5, 5, 5]);
  const nor = new Float32Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0));
  const idx = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0, 8, 8, 8]);
  return { pos, nor, idx };
};
const betong = { name: 'betong', color: [0.6, 0.6, 0.58], opacity: 1, roughness: 0.9, metalness: 0 };
const glas = { name: 'glas', color: [0.7, 0.8, 0.85], opacity: 0.3, roughness: 0.1, metalness: 0 };

const k = G.kompakt(kub());
pa('dolda trianglar tas bort', k.idx.length === 36);
pa('oanvända hörn följer inte med', k.pos.length === 24);

const r = G.write([{ ...kub(), mat: betong }, { ...kub(), mat: betong }, { ...kub(), mat: glas }], { name: 'Exempelhuset' });
const { json, bin, length } = G.read(r.bytes);
pa('längden i headern stämmer', length === r.bytes.length);
pa('filen är jämnt delbar med 4', r.bytes.length % 4 === 0);
pa('två material ger två primitiver', json.meshes[0].primitives.length === 2 && json.materials.length === 2);
pa('trianglar räknas', r.trianglar === 36 && json.extras.trianglar === 36);
pa('glaset är genomskinligt', json.materials[1].alphaMode === 'BLEND' && json.materials[1].pbrMetallicRoughness.baseColorFactor[3] === 0.3);
pa('betongen är ogenomskinlig', !json.materials[0].alphaMode);
const p0 = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
pa('ihopslagna nät: 16 hörn i första primitiven', p0.count === 16);
pa('gränser för positionerna', JSON.stringify(p0.min) === '[0,0,0]' && JSON.stringify(p0.max) === '[1,1,1]');
const i0 = json.accessors[json.meshes[0].primitives[0].indices];
const bv = json.bufferViews[i0.bufferView];
const I = new Uint32Array(bin.buffer.slice(bin.byteOffset + bv.byteOffset, bin.byteOffset + bv.byteOffset + bv.byteLength));
pa('andra kubens index flyttas förbi den första', Math.max(...I) === 15 && Math.min(...I) === 0 && I.length === 72);
pa('binära delen täcker alla bufferViews', json.bufferViews.every(v => v.byteOffset + v.byteLength <= bin.length && v.byteOffset % 4 === 0));
const tom = G.write([]);
pa('inget att skriva ger ändå en giltig fil', G.read(tom.bytes).json.asset.version === '2.0' && tom.trianglar === 0);

console.log(`\n${ok} ok, ${fel} fel`);
if (fel) process.exit(1);
