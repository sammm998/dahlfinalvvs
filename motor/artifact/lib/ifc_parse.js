/* lib/ifc_parse.js - delad IFC-parser (samma extraheringslogik som mod_hangers.js parseIfc), koers i huvudtraaden
   OCH i web workern via importScripts. Ren funktion utan app-beroenden. Exponeras som self.IFCP.
   parseIfc(text,name): hela filen som straeng (sma/medelstora filer, fallback).
   streamBuildE(readable,onProgress) + extractModel(E,name,hdr,schema): straemmande vaeg foer stora filer -
   bygger entitetskartan statement-foer-statement utan att haalla hela raatexten (slipper straengtaket ~512 MB). */
(function(G){
'use strict';
function kindOf(n, np, ns) {
  if (/(^|[-_ ])A\d?-\d{2}/i.test(n)) return 'A'; if (/(^|[-_ ])KP-\d{2}/i.test(n)) return 'KP'; if (/(^|[-_ ])K-\d{2}/i.test(n)) return 'K';
  if (/(^|[-_ ])(V-?57|VENT|LUFT)/i.test(n)) return 'VENT'; if (/(^|[-_ ])(E-?6\d|EL)([-_ .]|$)/i.test(n)) return 'EL'; if (/sprink|(^|[-_ ])SPR/i.test(n)) return 'SPR';
  if (/(^|[-_ ])(V|VS|W)-\d{2}/i.test(n) || np > 50) return 'VS'; return np ? 'VS' : ns ? 'K' : 'A';
}
// ytterdiameter per rörserie och DN (stålrör EN 10255/10216, rostfritt); koppar, pressrör och plast anges redan i ytterdiameter
const OD_STAL = { 10: 17.2, 15: 21.3, 20: 26.9, 25: 33.7, 32: 42.4, 40: 48.3, 50: 60.3, 65: 76.1, 80: 88.9, 100: 114.3, 125: 139.7, 150: 168.3, 200: 219.1, 250: 273, 300: 323.9 };
const odFromDn = (dn, series) => { if (!dn) return null; if (/stål|steel|rostfri|EN\s?10255|EN\s?10216|EN\s?1\.4|svets|gänga/i.test(series || '') && OD_STAL[dn]) return OD_STAL[dn]; return dn; };
const PRE = s => (/^[A-ZÅÄÖ]+/.exec(s || '') || [''])[0];
const matOf = (name, tn) => {
  const t = (name + ' ' + tn).toUpperCase(); const code = (/^[A-ZÅÄÖ]{1,4}\d{0,3}-([A-Z])\d{1,3}-/.exec(t) || [])[1];
  if (code) return code === 'K' ? 'Koppar' : code === 'S' || code === 'R' ? 'Stål' : /[PXE]/.test(code) ? 'Plast' : 'Okänt';
  // standarder och serier före bokstavskoder: "SS EN 1057-R290" är kopparrör (SS = Svensk Standard, inte stål)
  if (/EN\s?1057|\bR2[25]0\b|R290|CU\b|KOPPAR|COPPER/.test(t)) return 'Koppar';
  if (/ROSTFRI|STAINLESS|INOX|\b1\.4[34]\d{2}|GJUTJÄRN|GJUTJARN|\bSML\b|STÅL|STEEL|MAPRESS|C-STÅL|GALV|EN\s?10(?:255|296|217|305)/.test(t)) return 'Stål';
  if (/\bPAL\b|ALUPEX|KOMPOSIT|\bPP\b|PLAST|PE-|PEH|PEX|PVC|PE\b/.test(t)) return 'Plast';
  // MagiCAD: serie"kod" – K koppar, S/R stål/rostfritt, X/P/J plast
  const mc = (/"([A-Z])\d{1,3}"/.exec(t) || [])[1];
  return mc === 'K' ? 'Koppar' : mc === 'S' || mc === 'R' ? 'Stål' : mc && /[XPJE]/.test(mc) ? 'Plast' : 'Okänt';
};

// --- Bygg entitetskarta ur hela texten (liten/medelstor fil) ---
function buildE(text) {
  const E = new Map(); const re = /#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*?)\)\s*;\s*(?=#\d+\s*=|ENDSEC)/g; let m;
  const di = text.indexOf('DATA;'); const data = text.slice(di < 0 ? 0 : di + 5);
  while ((m = re.exec(data))) E.set(+m[1], { t: m[2], a: m[3] });
  const hdr = (/FILE_NAME\s*\(([\s\S]*?)\);/.exec(text) || [])[1] || ''; const schema = (/FILE_SCHEMA\s*\(\(\s*'([^']+)'/.exec(text) || [])[1] || '';
  return { E, hdr, schema };
}

// --- Bygg entitetskarta strömmande (stor fil): läs bit för bit, dela i statements, håll aldrig hela råtexten ---
async function streamBuildE(readable, onProgress) {
  const E = new Map(); let hdr = '', schema = '', inData = false, bytes = 0, lastP = 0;
  const reader = readable.getReader(); const dec = new TextDecoder('utf-8');
  let buf = '';
  const reEnt = /^#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*)\)\s*;?\s*$/;
  const handle = s => {
    s = s.trim(); if (!s) return;
    if (!inData) {
      const fn = /FILE_NAME\s*\(([\s\S]*?)\)\s*;/i.exec(s); if (fn) hdr = fn[1];
      const fs = /FILE_SCHEMA\s*\(\(\s*'([^']+)'/i.exec(s); if (fs) schema = fs[1];
      if (/(^|\b)DATA;?\s*$/i.test(s)) inData = true;
      return;
    }
    const m = reEnt.exec(s); if (m) E.set(+m[1], { t: m[2], a: m[3] });
  };
  const flush = () => {
    let i = 0; const n = buf.length;
    while (i < n) {
      let d = 0, q = false, j = i, found = -1;
      for (; j < n; j++) { const c = buf[j]; if (c === "'") q = !q; else if (!q) { if (c === '(') d++; else if (c === ')') d--; else if (c === ';' && d === 0) { found = j; break; } } }
      if (found < 0) break;
      handle(buf.slice(i, found + 1)); i = found + 1;
    }
    buf = buf.slice(i);
  };
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    bytes += value.length; buf += dec.decode(value, { stream: true });
    if (buf.length > (1 << 20)) flush();
    if (onProgress && bytes - lastP > 25 * 1024 * 1024) { lastP = bytes; onProgress(bytes); }
  }
  buf += dec.decode(); flush();
  return { E, hdr, schema };
}

// --- Extrahera modellen ur entitetskartan (identisk logik för båda vägarna) ---
function extractModel(E, name, hdr, schema) {
  const args = s => { const out = []; let d = 0, cur = '', q = false; for (const ch of s) { if (ch === "'") q = !q; if (!q && ch === '(') d++; if (!q && ch === ')') d--; if (!q && d === 0 && ch === ',') { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };
  const A = id => { const e = E.get(id); return e ? (e._a || (e._a = args(e.a))) : []; };
  const ref = s => s && s[0] === '#' ? +s.slice(1) : null;
  const list = s => s && s[0] === '(' ? args(s.slice(1, -1)) : [];
  const str = s => s && s[0] === "'" ? s.slice(1, -1).replace(/\\X2\\([0-9A-F]+)\\X0\\/g, (_, h) => String.fromCharCode(...h.match(/.{4}/g).map(x => parseInt(x, 16)))).replace(/\\X\\([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : '';
  const num = s => parseFloat(s);
  let unit = 1; for (const [id, e] of E) if (e.t === 'IFCSIUNIT' && /LENGTHUNIT/.test(e.a)) { unit = /MILLI/.test(e.a) ? 1 : 1000; break; }
  const pt = id => list(A(id)[0]).map(num);
  const dir = id => id ? list(A(id)[0]).map(num) : null;
  const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  function ax3(id) { const a = A(id); const o = pt(ref(a[0])).concat([0, 0, 0]).slice(0, 3); const z = norm(dir(ref(a[1])) || [0, 0, 1]); let x = norm(dir(ref(a[2])) || [1, 0, 0]); const y = norm(cross(z, x)); x = cross(y, z); return { o, x, y, z }; }
  const apply = (T, p) => [T.o[0] + T.x[0] * p[0] + T.y[0] * p[1] + T.z[0] * p[2], T.o[1] + T.x[1] * p[0] + T.y[1] * p[1] + T.z[1] * p[2], T.o[2] + T.x[2] * p[0] + T.y[2] * p[1] + T.z[2] * p[2]];
  const comp = (P, C) => ({ o: apply(P, C.o), x: rot(P, C.x), y: rot(P, C.y), z: rot(P, C.z) }); const rot = (T, v) => [T.x[0] * v[0] + T.y[0] * v[1] + T.z[0] * v[2], T.x[1] * v[0] + T.y[1] * v[1] + T.z[1] * v[2], T.x[2] * v[0] + T.y[2] * v[1] + T.z[2] * v[2]];
  const ID = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const plc = new Map(); function placement(id) { if (!id) return ID; if (plc.has(id)) return plc.get(id); const a = A(id); const rel = ref(a[0]) ? placement(ref(a[0])) : ID; const loc = ref(a[1]) && E.get(ref(a[1])).t === 'IFCAXIS2PLACEMENT3D' ? ax3(ref(a[1])) : ID; const T = comp(rel, loc); plc.set(id, T); return T; }
  const contain = new Map(); for (const [id, e] of E) if (e.t === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') { const a = A(id); const st = ref(a[5]); list(a[4]).forEach(r => contain.set(ref(r), st)); }
  const psetOf = new Map();
  const PIPE_T = /^IFC(PIPESEGMENT|FLOWSEGMENT)$/; const STRUCT_T = /^IFC(SLAB|BEAM|MEMBER|BUILDINGELEMENTPROXY|PLATE|ROOF|DUCTSEGMENT|CABLECARRIERSEGMENT)$/; const ARCH_T = /^IFC(WALL|WALLSTANDARDCASE|WALLELEMENTEDCASE|COLUMN|COLUMNSTANDARDCASE|CURTAINWALL)$/;
  for (const [id, e] of E) if (e.t === 'IFCRELDEFINESBYPROPERTIES') { const a = A(id); const ps = E.get(ref(a[5])); if (!ps || ps.t !== 'IFCPROPERTYSET') continue;
    const objs = list(a[4]).map(ref).filter(o => { const t = E.get(o); return t && PIPE_T.test(t.t); }); if (!objs.length) continue;
    const props = {}; for (const pr of list(A(ref(a[5]))[4])) { const pe = E.get(ref(pr)); if (!pe || pe.t !== 'IFCPROPERTYSINGLEVALUE') continue; const pa = A(ref(pr)); const v = /\(\s*'?(.*?)'?\s*\)$/.exec(pa[2] || ''); const k = str(pa[0]).toLowerCase().replace(/[\s_]/g, ''); (props[k] = props[k] || []).push(v ? v[1].replace(/\\X\\([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : ''); }
    objs.forEach(o => { const P0 = psetOf.get(o) || {}; for (const [k, vs] of Object.entries(props)) P0[k] = (P0[k] || []).concat(vs); psetOf.set(o, P0); }); }
  const pall = (P, ...keys) => { if (!P) return []; const out = []; for (const k of keys) for (const v of P[k] || []) if (v !== '' && !out.includes(v)) out.push(v); return out; };
  const pget = (P, ...keys) => pall(P, ...keys)[0] || '';
  function geom(repId, T, wantPts) {
    const out = []; const rep = A(repId); for (const r of list(rep[2])) { const sr = A(ref(r)); const kind = str(sr[1]); for (const it of list(sr[3])) item(ref(it), T, kind, out, wantPts); }
    return out;
  }
  function profPts(pid) { const pe = E.get(pid); if (!pe) return null; const pa = A(pid); let pts = null;
    if (/RECTANGLE/.test(pe.t)) { const x = num(pa[3]) / 2, y = num(pa[4]) / 2; pts = [[-x, -y], [x, -y], [x, y], [-x, y]]; }
    else if (/CIRCLE/.test(pe.t)) { const rr = num(pa[3]); pts = [[-rr, -rr], [rr, -rr], [rr, rr], [-rr, rr]]; }
    else if (/ARBITRARY/.test(pe.t)) { const c = E.get(ref(pa[2])); if (c && c.t === 'IFCPOLYLINE') pts = list(A(ref(pa[2]))[0]).map(p => pt(ref(p))); else if (c && c.t === 'IFCINDEXEDPOLYCURVE') { const pl = E.get(ref(A(ref(pa[2]))[0])); if (pl) pts = list(A(ref(A(ref(pa[2]))[0]))[0]).map(p => list(p).map(num)); } }
    else if (/^IFC(I|L|U|T|C|Z)SHAPEPROFILEDEF$/.test(pe.t)) { const x = num(pa[3]) / 2, y = num(pa[4]) / 2; pts = [[-x, -y], [x, -y], [x, y], [-x, y]]; }
    if (pts && ref(pa[2]) && /RECTANGLE|CIRCLE|SHAPE/.test(pe.t)) { const p2 = A(ref(pa[2])); const o = pt(ref(p2[0])); const d = ref(p2[1]) ? dir(ref(p2[1])) : [1, 0]; const c = d[0] / Math.hypot(d[0], d[1]), s = d[1] / Math.hypot(d[0], d[1]); pts = pts.map(([x, y]) => [o[0] + c * x - s * y, o[1] + s * x + c * y]); }
    return pts; }
  // punkter i en ytmodell (öppna/slutna skal → ytor → polyloopar), i källans egna koordinater
  const shellCache = new Map();
  function shellPts(iid) { if (shellCache.has(iid)) return shellCache.get(iid); const P = []; const ie = E.get(iid);
    const shells = ie && ie.t === 'IFCSHELLBASEDSURFACEMODEL' ? list(A(iid)[0]).map(ref) : ie && ie.t === 'IFCFACETEDBREP' ? [ref(A(iid)[0])] : [];
    for (const sh of shells) { const se = E.get(sh); if (!se) continue; for (const f of list(A(sh)[0]).slice(0, 2000)) for (const b of list(A(ref(f))[0])) { const lp = E.get(ref(A(ref(b))[0])); if (!lp || lp.t !== 'IFCPOLYLOOP') continue; for (const q of list(A(ref(A(ref(b))[0]))[0])) P.push(pt(ref(q)).concat([0, 0, 0]).slice(0, 3)); } }
    shellCache.set(iid, P); return P; }
  const mapCache = new Map();
  function mapBox(mapId, mr) { if (mapCache.has(mapId)) return mapCache.get(mapId); let res = null;
    if (str(mr[1]) === 'Body') { const P = []; for (const it of list(mr[3])) { const e = E.get(ref(it)); if (e && /^IFC(SHELLBASEDSURFACEMODEL|FACETEDBREP)$/.test(e.t)) P.push(...shellPts(ref(it))); }
      if (P.length >= 6) { const lo = [1e18, 1e18, 1e18], hi = [-1e18, -1e18, -1e18]; for (const q of P) for (let d = 0; d < 3; d++) { if (q[d] < lo[d]) lo[d] = q[d]; if (q[d] > hi[d]) hi[d] = q[d]; } res = [lo, hi]; } }
    mapCache.set(mapId, res); return res; }
  // axel ur en skalad ytmodell: den lokala riktning vars skalade utsträckning bäst motsvarar rörlängden (annars den längsta)
  function axisFromMap(m, L) { const { lo, hi, M } = m; const V = [M.x, M.y, M.z]; const ext = V.map((v, d) => (hi[d] - lo[d]) * Math.hypot(v[0], v[1], v[2]));
    if (!(Math.max(...ext) > 0)) return null; let i = ext.indexOf(Math.max(...ext));
    if (L > 0) i = ext.reduce((b, e, d) => Math.abs(e - L) < Math.abs(ext[b] - L) ? d : b, 0);
    const c = [0, 1, 2].map(d => (lo[d] + hi[d]) / 2); const a = c.slice(), b = c.slice(); a[i] = lo[i]; b[i] = hi[i];
    const o = [0, 1, 2].filter(d => d !== i); return { axis: [apply(M, a), apply(M, b)], r: (ext[o[0]] + ext[o[1]]) / 4 }; }
  function item(iid, T, kind, out, wantPts) {
    const ie = E.get(iid); if (!ie) return; const ia = A(iid);
    if (ie.t === 'IFCPOLYLINE' && kind === 'Axis') { out.push({ axis: list(ia[0]).map(p => apply(T, pt(ref(p)).concat([0, 0, 0]).slice(0, 3))) }); return; }
    if (ie.t === 'IFCEXTRUDEDAREASOLID') { const prof = E.get(ref(ia[0])); const pa = A(ref(ia[0])); const P = ref(ia[1]) ? comp(T, ax3(ref(ia[1]))) : T; const d = rot(P, dir(ref(ia[2])) || [0, 0, 1]); const dep = num(ia[3]);
      if (prof && /CIRCLE/.test(prof.t)) { const a0 = P.o; out.push({ axis: [a0, [a0[0] + d[0] * dep, a0[1] + d[1] * dep, a0[2] + d[2] * dep]], r: num(pa[3]) }); return; }
      if (wantPts) { const pp = profPts(ref(ia[0])); if (pp) { const ld = dir(ref(ia[2])) || [0, 0, 1]; const bot = pp.map(([x, y]) => apply(P, [x, y, 0])), top = pp.map(([x, y]) => apply(P, [x + ld[0] * dep, y + ld[1] * dep, ld[2] * dep])); out.push({ solid: bot.concat(top), vert: Math.abs(d[2]) > 0.95, foot: Math.abs(d[2]) > 0.95 ? bot.map(p => [p[0], p[1]]) : null }); } else out.push({ axis: [P.o, [P.o[0] + d[0] * dep, P.o[1] + d[1] * dep, P.o[2] + d[2] * dep]] }); }
      else out.push({ axis: [P.o, [P.o[0] + d[0] * dep, P.o[1] + d[1] * dep, P.o[2] + d[2] * dep]] }); return; }
    if (ie.t === 'IFCMAPPEDITEM') { const map = A(ref(ia[0])); const tgt = E.get(ref(ia[1])); let TT = T;
      if (tgt) { const ta = A(ref(ia[1])); const o = ref(ta[2]) ? pt(ref(ta[2])) : [0, 0, 0]; const v3 = (k, d) => ref(ta[k]) && dir(ref(ta[k])) ? norm(dir(ref(ta[k])).concat([0, 0, 0]).slice(0, 3)) : d;
        // skala: Scale (alla axlar) och för NONUNIFORM Scale2/Scale3 – MagiCAD skalar en enhetscylinder per rör (längd i x, diameter i y/z)
        const s1 = ta[3] && ta[3] !== '$' ? num(ta[3]) || 1 : 1, s2 = /NONUNIFORM/.test(tgt.t) && ta[5] && ta[5] !== '$' ? num(ta[5]) || s1 : s1, s3 = /NONUNIFORM/.test(tgt.t) && ta[6] && ta[6] !== '$' ? num(ta[6]) || s1 : s1;
        const x = v3(0, [1, 0, 0]), y = v3(1, [0, 1, 0]), z = v3(4, [0, 0, 1]);
        TT = comp(T, { o: o.concat([0, 0, 0]).slice(0, 3), x: x.map(v => v * s1), y: y.map(v => v * s2), z: z.map(v => v * s3) }); }
      const M = ref(map[0]) ? comp(TT, ax3(ref(map[0]))) : TT; const mr = A(ref(map[1]));
      // ytmodell utan axel: källans lokala omslutning sparas, så att rörets axel och diameter kan räknas fram
      const bb = mapBox(ref(ia[0]), mr); if (bb) out.push({ mapped: { lo: bb[0], hi: bb[1], M } });
      for (const it of list(mr[3])) item(ref(it), M, str(mr[1]), out, wantPts); return; }
    if (wantPts && ie.t === 'IFCSHELLBASEDSURFACEMODEL') { const P = shellPts(iid).map(q => apply(T, q)); if (P.length) out.push({ solid: P }); return; }
    if (wantPts && /^IFC(TRIANGULATEDFACESET|POLYGONALFACESET)$/.test(ie.t)) { const pl = A(ref(ia[0])); const P = list(pl[0]).map(p => apply(T, list(p).map(num))); out.push({ solid: P }); return; }
    if (wantPts && /^IFC(FACETEDBREP)$/.test(ie.t)) { const P = []; const sh = A(ref(ia[0])); for (const f of list(sh[0]).slice(0, 400)) for (const b of list(A(ref(f))[0])) { const lp = A(ref(A(ref(b))[0])); for (const q of list(lp[0])) P.push(apply(T, pt(ref(q)))); } if (P.length) out.push({ solid: P }); return; }
    if (ie.t === 'IFCBOOLEANCLIPPINGRESULT' || ie.t === 'IFCBOOLEANRESULT') item(ref(ia[1]), T, kind, out, wantPts);
  }
  const pipes = []; let pipeCount = 0, noGeom = 0;
  for (const [id, e] of E) {
    if (!PIPE_T.test(e.t)) continue; pipeCount++;
    const a = A(id); const nm = str(a[2]); const tn = str(a[4]); const T = placement(ref(a[5])); const P = psetOf.get(id);
    let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T); } catch (er) { g = []; }
    let ax = g.find(x => x.axis && x.axis.length >= 2); let r = (g.find(x => x.r) || {}).r;
    if (!ax) { const mp = g.find(x => x.mapped); if (mp) { const d = axisFromMap(mp.mapped, parseFloat(pget(P, 'length', 'length_mm', 'längd')) / unit); if (d) { ax = { axis: d.axis }; r = d.r; } } }
    if (!ax) { noGeom++; continue; } const p0 = ax.axis[0].map(v => v * unit), p1 = ax.axis[ax.axis.length - 1].map(v => v * unit);
    const series = pget(P, 'pipeseries', 'typename', 'serie', 'rörserie'); const dnTxt = pget(P, 'connectionsize', 'nominaldiameter', 'diameter', 'dn');
    const dnN = parseFloat(String(dnTxt).replace(/^DN/i, '').replace(',', '.')) || null;
    const odP = parseFloat(pget(P, 'outerdiameter', 'outsidediameter', 'ytterdiameter')) || 0;
    const od = r ? Math.round(r * 2 * unit) : odP ? Math.round(odP * (odP < 1 ? 1000 : 1)) : odFromDn(dnN, series + ' ' + tn) || +((/(?:DN|Ø|-)\s?(\d{2,3})\b/.exec(nm + ' ' + tn) || [])[1] || 0) || null;
    const sysId = pget(P, 'systemid', 'systemusercode'); const codes = pall(P, 'systemcode'); const sysName = pget(P, 'systemname', 'systemabbreviation', 'systemnamn');
    const prod = pget(P, 'producttype') || str(a[3]); const sysType = pget(P, 'systemtype');
    const code0 = codes.find(c => /\d/.test(c)) || ''; const prefix = codes.find(c => /^[A-ZÅÄÖ]+$/i.test(c)) || '';
    const pick = s => (/^[A-ZÅÄÖ]{1,4}\d{0,3}/i.exec(s || '') || [''])[0].toUpperCase();
    const sys = pick(sysId) || pick(code0) || pick(sysName) || pick(nm);
    const conflict = [code0, sysName].map(pick).filter(Boolean).some(x => PRE(x) !== PRE(sys)) ? [sysId, code0, sysName, prod].filter(Boolean).join(' / ') : null;
    const insT = parseFloat(pget(P, 'insulationthickness', 'isolertjocklek')) || 0; const ce = parseFloat(pget(P, 'centerelevation'));
    pipes.push({ id, guid: pget(P, 'ifcguid', 'globalid') || str(a[0]), name: nm, p0, p1, od, dn: dnN || od, mat: matOf(series + ' ' + nm, tn), series, storey: contain.get(id) || null, sys, prefix, sysType, prod, conflict,
      bsab: pget(P, 'bsabe', 'bsab', 'bsab96'), isol: [pget(P, 'insulationtype', 'insulation', 'isolering', 'isolertyp'), pget(P, 'insulationmaterial')].filter(Boolean).join(' '), ins: insT > 0 && insT < 1 ? insT * 1000 : insT, ce: isFinite(ce) ? (Math.abs(ce) < 20 ? ce * 1000 : ce) : null });
  }
  const elems = [];
  for (const [id, e] of E) { if (!STRUCT_T.test(e.t)) continue; const a = A(id); const T = placement(ref(a[5])); let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T, true); } catch (er) { continue; }
    const pts = g.flatMap(x => x.solid || x.axis || []); if (!pts.length) continue;
    let x0 = 1e18, y0 = 1e18, z0 = 1e18, x1 = -1e18, y1 = -1e18, z1 = -1e18; for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
    const foot = g.length === 1 && g[0].foot ? g[0].foot.map(p => [p[0] * unit, p[1] * unit]) : null;
    elems.push({ id, t: e.t.replace(/^IFC/, '').replace('STANDARDCASE', ''), name: str(a[2]), bb: [x0 * unit, y0 * unit, z0 * unit, x1 * unit, y1 * unit, z1 * unit], foot, storey: contain.get(id) || null }); }
  // Väggar och pelare ur A- och K-modellen: planunderlag i montageläget när inget planblad är inläst.
  const arch = [];
  for (const [id, e] of E) { if (!ARCH_T.test(e.t) || arch.length >= 20000) continue; const a = A(id); const T = placement(ref(a[5])); let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T, true); } catch (er) { continue; }
    const pts = g.flatMap(x => x.solid || x.axis || []); if (!pts.length) continue;
    let x0 = 1e18, y0 = 1e18, z0 = 1e18, x1 = -1e18, y1 = -1e18, z1 = -1e18; for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
    const foot = g.length === 1 && g[0].foot ? g[0].foot.map(p => [p[0] * unit, p[1] * unit]) : null;
    arch.push({ t: e.t.replace(/^IFC/, '').replace('STANDARDCASE', ''), bb: [x0 * unit, y0 * unit, z0 * unit, x1 * unit, y1 * unit, z1 * unit], foot }); }
  const grid = []; for (const [id, e] of E) if (e.t === 'IFCGRID') { const a = A(id); const T = placement(ref(a[5])); for (const k of [7, 8, 9]) for (const ga of list(a[k])) { const gaa = A(ref(ga)); const c = E.get(ref(gaa[1])); if (!c || c.t !== 'IFCPOLYLINE') continue; const P = list(A(ref(gaa[1]))[0]).map(p => apply(T, pt(ref(p)).concat([0, 0, 0]).slice(0, 3)).map(v => v * unit)); grid.push({ tag: str(gaa[0]), a: P[0], b: P[P.length - 1] }); } }
  let supports = 0, ducts = 0, proxies = 0; for (const [id, e] of E) { if (/^IFC(DISCRETEACCESSORY|MECHANICALFASTENER)$/.test(e.t) || (e.t === 'IFCBUILDINGELEMENTPROXY' && /support|hanger|upphäng|pendel|takjärn/i.test(str(A(id)[2]) + str(A(id)[4])))) supports++; if (e.t === 'IFCDUCTSEGMENT') ducts++; if (e.t === 'IFCBUILDINGELEMENTPROXY') proxies++; }
  const dupGuid = (() => { const seen = new Map(), d = []; for (const p of pipes) { if (seen.has(p.guid)) d.push(p.guid); else seen.set(p.guid, 1); } return [...new Set(d)]; })();
  const storeys = []; for (const [id, e] of E) if (e.t === 'IFCBUILDINGSTOREY') { const a = A(id); storeys.push({ id, name: str(a[2]) || str(a[7]), elev: num(a[9]) * unit, z: placement(ref(a[5])).o[2] * unit }); }
  storeys.sort((a, b) => a.elev - b.elev);
  return { name, schema, hdr: (hdr || '').split(',').slice(0, 6).map(s => s.replace(/'/g, '').trim()), unit, storeys, pipes, pipeCount, noGeom, elems, grid, arch, slabs: elems.filter(x => x.t === 'SLAB'), supports, ducts, proxies, dupGuid, kind: ducts > 20 && pipes.length < ducts ? 'VENT' : kindOf(name, pipes.length, elems.length) };
}

function parseIfc(text, name) { const { E, hdr, schema } = buildE(text); return extractModel(E, name, hdr, schema); }
async function parseIfcStream(readable, name, onProgress) { const { E, hdr, schema } = await streamBuildE(readable, onProgress); return extractModel(E, name, hdr, schema); }

G.IFCP = { parseIfc: parseIfc, parseIfcStream: parseIfcStream, streamBuildE: streamBuildE, extractModel: extractModel, kindOf: kindOf, odFromDn: odFromDn, matOf: matOf, PRE: PRE };
})(typeof self !== 'undefined' ? self : this);
