/* mod_hangers.js – Smart Hangers (Dahl Prefab) enligt kravspecifikation v0.2 (2026-12) och fynden från testkörningen 2026-12-07.
   Grundprincip: Novipro-takjärn (U 30×30×3) i taket med färdiga hål och fasta kapmått, nitmutter M8 och EN gängstång (pendel) per rör
   kapad i unik längd, med klammer eller svep nertill. Inte trapets. Varje systemfamilj har egna hangers; samordning mellan familjer
   föreslås bara där beräkningen visar besparing, och beslutas av användaren. Alla gränsvärden ligger i tabeller Dahl förvaltar. */
{
const { esc, nf0, nf1, kr, $ } = APP;
const H = APP.mods.hangers = {};

// ---------------- parametrar (Dahl förvaltar – startvärden enligt kravspec v0.2, kalibreras i piloten) ----------------
const PARAM0 = {
  version: 'P1-start', verifierad: null,
  maxLucka: 300,            // mm fri lucka kant–kant inom en gata
  maxTakjarn: 1500,         // mm längsta fasta kapmått för takjärn (gator bredare delas vid största inre luckan)
  vinkel: 2,                // grader, max vinkelskillnad för parallella rör
  minGem: 2,                // minsta gemensamma sträcka, antal hangeravstånd
  maxKvot: 2,               // max kvot mellan stödavstånd för delad hanger
  modul: 50, hal0: 12.5, delning: 25, kantMarg: 40,   // kapmodul, första hålets centrum från kanten, hålpitch, marginal utanför yttersta klammern
  takjarnH: 30,             // bygghöjd takjärn (mm)
  pendMin: 80, pendMax: 1500,           // att fastställa – utanför ger "annan lösning"
  endDist: 300,             // max avstånd från rörände/böj till första hanger
  infMaxAvst: 1000,         // max avstånd mellan takinfästningar längs takjärnet
  nitKap: 60, takjarnKap: 90,           // kg: nitmutterns utdrag (att fastställa) och takjärnets lastfall (Novipro 90 kg, bekräftas)
  ukTol: 20,                // mm avvikelse modell–installatör innan flagga
  schablonInf: 4,           // min per takinfästning (att fastställa)
  timkostnad: 650,          // kr/h montör
  pris: { takjarn: 120, inf: 18, nit: 3, pendel: 25, trad: 22, kyl: 68, isol: 54 },   // kr (fiktiva startvärden)
  perPall: 60,
  isoMarg: 20,             // marginal utöver radier inklusive isolering (plats för isolering)
  stod: [
    { mat: 'Koppar', dmin: 0, dmax: 15, h: 1.2 }, { mat: 'Koppar', dmin: 16, dmax: 22, h: 1.8 }, { mat: 'Koppar', dmin: 23, dmax: 35, h: 2.4 }, { mat: 'Koppar', dmin: 36, dmax: 54, h: 2.7 },
    { mat: 'Stål', dmin: 0, dmax: 22, h: 2.0 }, { mat: 'Stål', dmin: 23, dmax: 42, h: 2.5 }, { mat: 'Stål', dmin: 43, dmax: 76, h: 3.0 }, { mat: 'Stål', dmin: 77, dmax: 200, h: 3.5 },
    { mat: 'Plast', dmin: 0, dmax: 50, h: 0.8 }, { mat: 'Plast', dmin: 51, dmax: 160, h: 1.1 }, { mat: 'Okänt', dmin: 0, dmax: 999, h: 1.5 }],
  svep: [
    { svep: 'trad', odMin: 0, odMax: 35, art: 'Gummiklammer 12–35 (Novipro, att fastställa)', inlagg: 0, bygg: 40 },
    { svep: 'trad', odMin: 36, odMax: 64, art: 'Gummiklammer 36–64', inlagg: 0, bygg: 48 },
    { svep: 'trad', odMin: 65, odMax: 170, art: 'Gummiklammer 65–170', inlagg: 0, bygg: 62 },
    { svep: 'kyl', odMin: 0, odMax: 35, art: 'Kylsvep 12–35', inlagg: 19, bygg: 62 },
    { svep: 'kyl', odMin: 36, odMax: 64, art: 'Kylsvep 36–64', inlagg: 19, bygg: 72 },
    { svep: 'kyl', odMin: 65, odMax: 170, art: 'Kylsvep 65–170', inlagg: 25, bygg: 88 },
    { svep: 'isol', odMin: 0, odMax: 35, art: 'Isolersvep 12–35', inlagg: 13, bygg: 55 },
    { svep: 'isol', odMin: 36, odMax: 170, art: 'Isolersvep 36–170', inlagg: 13, bygg: 66 }],
  familjer: [
    { fam: 'Värme', bsab: '56', prefix: 'VS VP VÅ', samordnas: true },
    { fam: 'Kyla', bsab: '55', prefix: 'KB KP KM', samordnas: true },
    { fam: 'Tappvatten', bsab: '53', prefix: 'KV VV VVC TV', samordnas: true },
    { fam: 'Spillvatten', bsab: '52', prefix: 'S SP DS D', samordnas: true },
    { fam: 'Spärrat', bsab: '', prefix: 'SPR SPRINKLER G GAS', samordnas: false }]
};
const SVEPNAMN = { trad: 'Traditionellt svep (gummiklammer)', kyl: 'Kylsvep', isol: 'Isolersvep' };
const clone = o => JSON.parse(JSON.stringify(o));
const S = H.st = {
  models: [], demo: false, view: 'over', sel: null,
  par: Object.assign(clone(PARAM0), APP.load('shPar', {})),
  sys: APP.load('shSys', {}),            // per system: { fam, ent, etapp, vis, scope, svep, undantag }
  ukMan: APP.load('shUK', {}),           // per plan (nyckel '17') eller per stråk ('17-S03'): { uk, hang, av, godkand }
  dec: APP.load('shDec', {}), lage: APP.load('shLage', 'kalkyl'),            // beslut om förslag mellan familjer: key → { s: 'godkänd'|'avvisad', who, at }
  log: APP.load('shLog', []),
  appr: APP.load('shAppr', {}),          // checklista: konstruktion, revisionskontroll, produktion
  versions: APP.load('shVer', []),       // sparade versioner (för revisionsklassning)
  mont: APP.load('shMont', {}),          // montagestatus per hanger-ID: { klar, vem, at, avv:[{typ, txt, foto, at}] }
  ex: APP.load('shEx', {}), filt: { sys: '', plan: '', strak: '', q: '' }, montor: APP.load('shMontor', ''), pdfBg: null
};
// äldre sparade regelrader (V1) tas över
{ const old = APP.load('hangRules', null); if (old && old.rows && !APP.load('shPar', null)) { S.par.stod = old.rows; S.par.verifierad = old.verifierad; } }
const saveAll = () => { APP.save('shPar', S.par); APP.save('shSys', S.sys); APP.save('shUK', S.ukMan); APP.save('shDec', S.dec); APP.save('shLog', S.log.slice(-500)); APP.save('shAppr', S.appr); APP.save('shVer', S.versions.slice(-10)); APP.save('shMont', S.mont); };
const logg = (vad) => { S.log.push({ at: new Date().toISOString().slice(0, 16).replace('T', ' '), vem: S.montor || APP.load('shUser', '') || 'användare', vad }); };
H.PARAM0 = PARAM0;

// ---------------- IFC (STEP) ----------------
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
  return /CU\b|KOPPAR|COPPER/.test(t) ? 'Koppar' : /\bPP\b|PLAST|PE-|PEX|PVC|PE\b/.test(t) ? 'Plast' : /STÅL|STEEL|MAPRESS|C-STÅL|\bSS\b|GALV/.test(t) ? 'Stål' : 'Okänt';
};
function parseIfc(text, name) {
  const E = new Map(); const re = /#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*?)\)\s*;\s*(?=#\d+\s*=|ENDSEC)/g; let m;
  const data = text.slice(text.indexOf('DATA;') + 5);
  while ((m = re.exec(data))) E.set(+m[1], { t: m[2], a: m[3] });
  const hdr = (/FILE_NAME\s*\(([\s\S]*?)\);/.exec(text) || [])[1] || ''; const schema = (/FILE_SCHEMA\s*\(\(\s*'([^']+)'/.exec(text) || [])[1] || '';
  const args = s => { const out = []; let d = 0, cur = '', q = false; for (const ch of s) { if (ch === "'" ) q = !q; if (!q && ch === '(') d++; if (!q && ch === ')') d--; if (!q && d === 0 && ch === ',') { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };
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
  // property sets (bara för rör): systemnamn, BSABe, ytterdiameter, isolering
  const psetOf = new Map();
  const PIPE_T = /^IFC(PIPESEGMENT|FLOWSEGMENT)$/; const STRUCT_T = /^IFC(SLAB|BEAM|MEMBER|BUILDINGELEMENTPROXY|PLATE|ROOF|DUCTSEGMENT|CABLECARRIERSEGMENT)$/; const ARCH_T = /^IFC(WALL|WALLSTANDARDCASE|WALLELEMENTEDCASE|COLUMN|COLUMNSTANDARDCASE|CURTAINWALL)$/;
  for (const [id, e] of E) if (e.t === 'IFCRELDEFINESBYPROPERTIES') { const a = A(id); const ps = E.get(ref(a[5])); if (!ps || ps.t !== 'IFCPROPERTYSET') continue;
    const objs = list(a[4]).map(ref).filter(o => { const t = E.get(o); return t && PIPE_T.test(t.t); }); if (!objs.length) continue;
    const props = {}; for (const pr of list(A(ref(a[5]))[4])) { const pe = E.get(ref(pr)); if (!pe || pe.t !== 'IFCPROPERTYSINGLEVALUE') continue; const pa = A(ref(pr)); const v = /\(\s*'?(.*?)'?\s*\)$/.exec(pa[2] || ''); const k = str(pa[0]).toLowerCase().replace(/[\s_]/g, ''); (props[k] = props[k] || []).push(v ? v[1].replace(/\\X\\([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : ''); }
    objs.forEach(o => { const P0 = psetOf.get(o) || {}; for (const [k, vs] of Object.entries(props)) P0[k] = (P0[k] || []).concat(vs); psetOf.set(o, P0); }); }
  // samma fältnamn kan förekomma två gånger med olika värden (SystemCode = KP10 och KP) – båda läses
  const pall = (P, ...keys) => { if (!P) return []; const out = []; for (const k of keys) for (const v of P[k] || []) if (v !== '' && !out.includes(v)) out.push(v); return out; };
  const pget = (P, ...keys) => pall(P, ...keys)[0] || '';
  // geometri: rörens axel (polyline eller extrudering) och bärande elements utbredning (fotavtryck + z-intervall)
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
  function item(iid, T, kind, out, wantPts) {
    const ie = E.get(iid); if (!ie) return; const ia = A(iid);
    if (ie.t === 'IFCPOLYLINE' && kind === 'Axis') { out.push({ axis: list(ia[0]).map(p => apply(T, pt(ref(p)).concat([0, 0, 0]).slice(0, 3))) }); return; }
    if (ie.t === 'IFCEXTRUDEDAREASOLID') { const prof = E.get(ref(ia[0])); const pa = A(ref(ia[0])); const P = ref(ia[1]) ? comp(T, ax3(ref(ia[1]))) : T; const d = rot(P, dir(ref(ia[2])) || [0, 0, 1]); const dep = num(ia[3]);
      if (prof && /CIRCLE/.test(prof.t)) { const a0 = P.o; out.push({ axis: [a0, [a0[0] + d[0] * dep, a0[1] + d[1] * dep, a0[2] + d[2] * dep]], r: num(pa[3]) }); return; }
      if (wantPts) { const pp = profPts(ref(ia[0])); if (pp) { const ld = dir(ref(ia[2])) || [0, 0, 1]; const bot = pp.map(([x, y]) => apply(P, [x, y, 0])), top = pp.map(([x, y]) => apply(P, [x + ld[0] * dep, y + ld[1] * dep, ld[2] * dep])); out.push({ solid: bot.concat(top), vert: Math.abs(d[2]) > 0.95, foot: Math.abs(d[2]) > 0.95 ? bot.map(p => [p[0], p[1]]) : null }); } else out.push({ axis: [P.o, [P.o[0] + d[0] * dep, P.o[1] + d[1] * dep, P.o[2] + d[2] * dep]] }); }
      else out.push({ axis: [P.o, [P.o[0] + d[0] * dep, P.o[1] + d[1] * dep, P.o[2] + d[2] * dep]] }); return; }
    if (ie.t === 'IFCMAPPEDITEM') { const map = A(ref(ia[0])); const tgt = E.get(ref(ia[1])); let TT = T; if (tgt) { const ta = A(ref(ia[1])); const o = ref(ta[2]) ? pt(ref(ta[2])) : [0, 0, 0]; TT = comp(T, { o: o.concat([0, 0, 0]).slice(0, 3), x: dir(ref(ta[0])) ? norm(dir(ref(ta[0])).concat([0, 0, 0]).slice(0, 3)) : [1, 0, 0], y: dir(ref(ta[1])) ? norm(dir(ref(ta[1])).concat([0, 0, 0]).slice(0, 3)) : [0, 1, 0], z: [0, 0, 1] }); }
      const M = ref(map[0]) ? comp(TT, ax3(ref(map[0]))) : TT; const mr = A(ref(map[1])); for (const it of list(mr[3])) item(ref(it), M, str(mr[1]), out, wantPts); return; }
    if (wantPts && /^IFC(TRIANGULATEDFACESET|POLYGONALFACESET)$/.test(ie.t)) { const pl = A(ref(ia[0])); const P = list(pl[0]).map(p => apply(T, list(p).map(num))); out.push({ solid: P }); return; }
    if (wantPts && /^IFC(FACETEDBREP)$/.test(ie.t)) { const P = []; const sh = A(ref(ia[0])); for (const f of list(sh[0]).slice(0, 400)) for (const b of list(A(ref(f))[0])) { const lp = A(ref(A(ref(b))[0])); for (const q of list(lp[0])) P.push(apply(T, pt(ref(q)))); } if (P.length) out.push({ solid: P }); return; }
    if (ie.t === 'IFCBOOLEANCLIPPINGRESULT' || ie.t === 'IFCBOOLEANRESULT') item(ref(ia[1]), T, kind, out, wantPts);
  }
  const pipes = []; let pipeCount = 0, noGeom = 0;
  for (const [id, e] of E) {
    if (!PIPE_T.test(e.t)) continue; pipeCount++;
    const a = A(id); const nm = str(a[2]); const tn = str(a[4]); const T = placement(ref(a[5])); const P = psetOf.get(id);
    let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T); } catch (er) { g = []; }
    const ax = g.find(x => x.axis && x.axis.length >= 2); if (!ax) { noGeom++; continue; }
    const r = (g.find(x => x.r) || {}).r; const p0 = ax.axis[0].map(v => v * unit), p1 = ax.axis[ax.axis.length - 1].map(v => v * unit);
    // fältkarta enligt kravspec v0.2 (MagiCAD_Pset_* och BIP); Name och typkoppling används inte
    const series = pget(P, 'pipeseries', 'typename', 'serie', 'rörserie'); const dnTxt = pget(P, 'connectionsize', 'nominaldiameter', 'diameter', 'dn');
    const dnN = parseFloat(String(dnTxt).replace(/^DN/i, '').replace(',', '.')) || null;
    const odP = parseFloat(pget(P, 'outerdiameter', 'outsidediameter', 'ytterdiameter')) || 0;
    const od = r ? Math.round(r * 2 * unit) : odP ? Math.round(odP * (odP < 1 ? 1000 : 1)) : odFromDn(dnN, series + ' ' + tn) || +((/(?:DN|Ø|-)\s?(\d{2,3})\b/.exec(nm + ' ' + tn) || [])[1] || 0) || null;
    const sysId = pget(P, 'systemid', 'systemusercode'); const codes = pall(P, 'systemcode'); const sysName = pget(P, 'systemname', 'systemabbreviation', 'systemnamn');
    const prod = pget(P, 'producttype') || str(a[3]); const sysType = pget(P, 'systemtype');
    const code0 = codes.find(c => /\d/.test(c)) || ''; const prefix = codes.find(c => /^[A-ZÅÄÖ]+$/i.test(c)) || '';
    const pick = s => (/^[A-ZÅÄÖ]{1,4}\d{0,3}/i.exec(s || '') || [''])[0].toUpperCase();
    // motstridiga systemdata avgörs i ordningen SystemID, SystemCode, ProductType; avvikelser flaggas
    const sys = pick(sysId) || pick(code0) || pick(sysName) || pick(nm);
    const conflict = [code0, sysName].map(pick).filter(Boolean).some(x => PRE(x) !== PRE(sys)) ? [sysId, code0, sysName, prod].filter(Boolean).join(' / ') : null;
    const insT = parseFloat(pget(P, 'insulationthickness', 'isolertjocklek')) || 0; const ce = parseFloat(pget(P, 'centerelevation')); 
    pipes.push({ id, guid: pget(P, 'ifcguid', 'globalid') || str(a[0]), name: nm, p0, p1, od, dn: dnN || od, mat: matOf(series + ' ' + nm, tn), series, storey: contain.get(id) || null, sys, prefix, sysType, prod, conflict,
      bsab: pget(P, 'bsabe', 'bsab', 'bsab96'), isol: [pget(P, 'insulationtype', 'insulation', 'isolering', 'isolertyp'), pget(P, 'insulationmaterial')].filter(Boolean).join(' '), ins: insT > 0 && insT < 1 ? insT * 1000 : insT, ce: isFinite(ce) ? (Math.abs(ce) < 20 ? ce * 1000 : ce) : null });
  }
  // bärande element ovanför rören (alla filer): bjälklag, balkar, pelare, proxies – för UK-sökning rakt uppåt
  const elems = [];
  for (const [id, e] of E) { if (!STRUCT_T.test(e.t)) continue; const a = A(id); const T = placement(ref(a[5])); let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T, true); } catch (er) { continue; }
    const pts = g.flatMap(x => x.solid || x.axis || []); if (!pts.length) continue;
    let x0 = 1e18, y0 = 1e18, z0 = 1e18, x1 = -1e18, y1 = -1e18, z1 = -1e18; for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
    const foot = g.length === 1 && g[0].foot ? g[0].foot.map(p => [p[0] * unit, p[1] * unit]) : null;
    elems.push({ id, t: e.t.replace(/^IFC/, '').replace('STANDARDCASE', ''), name: str(a[2]), bb: [x0 * unit, y0 * unit, z0 * unit, x1 * unit, y1 * unit, z1 * unit], foot, storey: contain.get(id) || null }); }
  // axelnät (IfcGrid) för måttkedjor
  // Väggar och pelare ur A- och K-modellen: planunderlag i montageläget när inget planblad är inläst.
  const arch = [];
  for (const [id, e] of E) { if (!ARCH_T.test(e.t) || arch.length >= 20000) continue; const a = A(id); const T = placement(ref(a[5])); let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T, true); } catch (er) { continue; }
    const pts = g.flatMap(x => x.solid || x.axis || []); if (!pts.length) continue;
    let x0 = 1e18, y0 = 1e18, z0 = 1e18, x1 = -1e18, y1 = -1e18, z1 = -1e18; for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
    const foot = g.length === 1 && g[0].foot ? g[0].foot.map(p => [p[0] * unit, p[1] * unit]) : null;
    arch.push({ t: e.t.replace(/^IFC/, '').replace('STANDARDCASE', ''), bb: [x0 * unit, y0 * unit, z0 * unit, x1 * unit, y1 * unit, z1 * unit], foot }); }
  const grid = []; for (const [id, e] of E) if (e.t === 'IFCGRID') { const a = A(id); const T = placement(ref(a[5])); for (const k of [7, 8, 9]) for (const ga of list(a[k])) { const gaa = A(ref(ga)); const c = E.get(ref(gaa[1])); if (!c || c.t !== 'IFCPOLYLINE') continue; const P = list(A(ref(gaa[1]))[0]).map(p => apply(T, pt(ref(p)).concat([0, 0, 0]).slice(0, 3)).map(v => v * unit)); grid.push({ tag: str(gaa[0]), a: P[0], b: P[P.length - 1] }); } }
  // redan modellerade stöd (t.ex. MagiCAD Supports) ska läsas eller ersättas, aldrig dubbleras; ventilationskanaler för fri väg
  let supports = 0, ducts = 0, proxies = 0; for (const [id, e] of E) { if (/^IFC(DISCRETEACCESSORY|MECHANICALFASTENER)$/.test(e.t) || (e.t === 'IFCBUILDINGELEMENTPROXY' && /support|hanger|upphäng|pendel|takjärn/i.test(str(A(id)[2]) + str(A(id)[4])))) supports++; if (e.t === 'IFCDUCTSEGMENT') ducts++; if (e.t === 'IFCBUILDINGELEMENTPROXY') proxies++; }
  const dupGuid = (() => { const seen = new Map(), d = []; for (const p of pipes) { if (seen.has(p.guid)) d.push(p.guid); else seen.set(p.guid, 1); } return [...new Set(d)]; })();
  const storeys = []; for (const [id, e] of E) if (e.t === 'IFCBUILDINGSTOREY') { const a = A(id); storeys.push({ id, name: str(a[2]) || str(a[7]), elev: num(a[9]) * unit, z: placement(ref(a[5])).o[2] * unit }); }
  storeys.sort((a, b) => a.elev - b.elev);
  return { name, schema, hdr: hdr.split(',').slice(0, 6).map(s => s.replace(/'/g, '').trim()), unit, storeys, pipes, pipeCount, noGeom, elems, grid, arch, slabs: elems.filter(x => x.t === 'SLAB'), supports, ducts, proxies, dupGuid, kind: ducts > 20 && pipes.length < ducts ? 'VENT' : kindOf(name, pipes.length, elems.length) };
}
H.parseIfc = parseIfc;

// Parsar i en web worker så stora filer inte fryser gränssnittet. Säker fallback till huvudtråden
// om workern saknas eller fallerar; riktigt stora filer som kraschar workern rapporteras tydligt.
function parseIfcWorker(file, onStage) {
  return new Promise((resolve) => {
    const big = file.size > 120 * 1024 * 1024;
    const fallback = async () => { try { resolve(parseIfc(await file.text(), file.name)); } catch (e) { resolve({ __err: String((e && e.message) || e), name: file.name }); } };
    const tooBig = () => resolve({ __err: 'för stor för webbläsaren', tooBig: true, name: file.name });
    let w;
    try { w = new Worker(new URL('lib/ifc_worker.js', location.href)); }
    catch (e) { return big ? tooBig() : fallback(); }
    let done = false;
    const fin = (fn) => { if (done) return; done = true; try { w.terminate(); } catch (_) {} fn(); };
    w.onmessage = (ev) => {
      const d = ev.data || {};
      if (d.stage) { if (onStage) onStage(d.stage); return; }
      if (d.ok) fin(() => resolve(d.model));
      else fin(() => resolve({ __err: d.error || 'okänt fel', name: file.name }));
    };
    w.onerror = () => fin(() => big ? tooBig() : fallback());   // t.ex. slut på minne
    try { w.postMessage({ file, name: file.name }); } catch (e) { fin(() => big ? tooBig() : fallback()); }
  });
}
H.parseIfcWorker = parseIfcWorker;
async function ingestIfc(files, after) {
  for (const f of files) {
    const mb = Math.round(f.size / 1048576);
    APP.toast('Läser ' + f.name + (mb ? ' (' + mb + ' MB)' : '') + ' …');
    const m = await parseIfcWorker(f, stage => APP.toast(f.name + (stage === 'parse' ? ': tolkar modellen …' : ': läser filen …')));
    if (m && m.__err) { APP.toast(f.name + ': ' + (m.tooBig ? 'för stor för webbläsaren – exportera en lättare IFC (t.ex. per våning eller coordination view).' : 'kunde inte läsas (' + m.__err + ')')); continue; }
    S.models = S.models.filter(x => x.name !== m.name).concat([m]);
    APP.toast(f.name + ': ' + m.kind + ', ' + m.pipes.length + ' rör, ' + m.elems.length + ' bärande element');
  }
  dirty(); if (after) after();
}
H.ingestIfc = ingestIfc;

// ---------------- testmodell: Marievik plan 16–17 (pilotens korridorstråk, simulerad) ----------------
function demoModels() {
  const lv = [['PLAN 16', 48600], ['PLAN 17', 51800]]; const pipes = []; let id = 1; const g = () => 'SIM' + String(id).padStart(6, '0');
  const P = (sys, mat, od, x0, y0, z0, x1, y1, z1, st, isol) => pipes.push({ id, guid: g(), name: sys + '-' + (mat === 'Koppar' ? 'K1' : mat === 'Stål' ? 'S13' : 'P5') + '-' + od, sys, mat, od, dn: od, p0: [x0, y0, z0], p1: [x1, y1, z1], storey: st, bsab: '', isol: isol || '', ins: isol ? 19 : 0, ce: (z0 + z1) / 2 - lv[st - 1][1], id: id++ });
  lv.forEach(([n, z], i) => {
    const ce = z + 2655, st = i + 1;
    // korridorstråk längs x 0–24 m, yttervägg y = 0 (exemplet i kravspecen: VS-par 300/500, tappvatten från 1 800)
    P('VS20', 'Stål', 28, 0, 300, ce, 24000, 300, ce, st); P('VS20', 'Stål', 28, 0, 500, ce, 24000, 500, ce, st);
    P('KB20', 'Stål', 35, 0, 700, ce, 21000, 700, ce, st, 'Kondensisolering Nivå A 10 gr'); P('KB20', 'Stål', 35, 0, 880, ce, 21000, 880, ce, st, 'Kondensisolering Nivå A 10 gr');
    P('KV10', 'Koppar', 22, 0, 1800, ce, 24000, 1800, ce, st); P('VV10', 'Koppar', 22, 0, 1880, ce, 24000, 1880, ce, st); P('VVC10', 'Koppar', 15, 0, 1950, ce, 24000, 1950, ce, st);
    P('SPR1', 'Stål', 42, 0, 1300, ce + 150, 24000, 1300, ce + 150, st);
    P('S10', 'Plast', 110, 2000, 2550, ce - 120, 22000, 2550, ce - 320, st);      // fall 1:100
    [6000, 14000].forEach(x => { P('VS20', 'Stål', 22, x, 300, ce, x, -4200, ce, st); P('VS20', 'Stål', 22, x + 150, 500, ce, x + 150, -4200, ce, st); });
    P('VS20', 'Stål', 22, 18000, 300, ce, 18000, 300, ce - 2400, st);              // stående – hängs inte
  });
  const stor = lv.map(([n, z], i) => ({ id: i + 1, name: n, elev: z }));
  const vs = { name: 'Marievik-V-50-plan16-17.ifc (simulerad testmodell)', schema: 'IFC2X3', hdr: ['MagiCAD (sim)'], unit: 1, storeys: stor, pipes, pipeCount: pipes.length, noGeom: 0, elems: [], grid: [], slabs: [], kind: 'VS', sim: true };
  const elems = []; let eid = 9000;
  lv.forEach(([n, z], i) => { const top = lv[i + 1] ? lv[i + 1][1] : z + 3200;
    elems.push({ id: eid++, t: 'SLAB', name: 'HD/F 265 bjälklag', bb: [-2000, -6000, top - 265, 20000, 4000, top], foot: null, storey: i + 1 });
    elems.push({ id: eid++, t: 'BEAM', name: 'HSQ-balk 300', bb: [11850, -6000, top - 265 - 200, 12150, 4000, top - 265], foot: null, storey: i + 1 }); });
  // x > 20 m saknar bjälklag i K → manuellt UK (stråk) eller flagga
  const K = { name: 'Marievik-K-20.ifc (simulerad)', schema: 'IFC2X3', hdr: ['Tekla (sim)'], unit: 1, storeys: stor, pipes: [], pipeCount: 0, noGeom: 0, elems, slabs: elems.filter(e => e.t === 'SLAB'), grid: [], kind: 'K', sim: true };
  const grid = []; for (let k = 0; k <= 4; k++) grid.push({ tag: String(k + 1), a: [k * 6000, -6000, 0], b: [k * 6000, 4000, 0] }); grid.push({ tag: 'A', a: [-2000, 0, 0], b: [26000, 0, 0] }); grid.push({ tag: 'B', a: [-2000, 3200, 0], b: [26000, 3200, 0] });
  // väggar per våning: korridorväggar längs stråket och rumsväggar var 6:e meter (planunderlag i montageläget)
  const arch = []; lv.forEach(([n, z], i) => { const top = lv[i + 1] ? lv[i + 1][1] - 265 : z + 2900; const W = (x0, y0, x1, y1) => arch.push({ t: 'WALL', bb: [x0, y0, z, x1, y1, top], foot: null });
    W(-2000, -200, 26000, 0); W(-2000, 3200, 26000, 3400); for (let x = 0; x <= 24000; x += 6000) { W(x - 50, -6000, x + 50, -200); W(x - 50, 3400, x + 50, 7000); } arch.push({ t: 'COLUMN', bb: [11850, -150, z, 12150, 150, top], foot: null }); });
  const A = { name: 'Marievik-A3-40.ifc (nivåer, axlar – simulerad)', schema: 'IFC2X3', hdr: ['ArchiCAD (sim)'], unit: 1, storeys: stor, pipes: [], pipeCount: 0, noGeom: 0, elems: [], slabs: [], grid, arch, kind: 'A', sim: true };
  return { models: [vs, K, A], uk: { '17-S01': { uk: null, hang: null, av: null } } };
}

// ---------------- motor ----------------
const lvlKey = n => (/(\d{1,2})(?!.*\d)/.exec(n || '') || [])[1] ? String(+(/(\d{1,2})(?!.*\d)/.exec(n)[1])).padStart(2, '0') : (n || '?');
// systemets namn i modellen avgör först (t.ex. "Tappvatten KV VV VVC", "Kondensat, från kylanl.") – BSAB-numret
// används olika av olika konsulter (52/53 för tappvatten/spillvatten förekommer åt båda hållen)
function famByName(t) { t = String(t || '').toLowerCase(); if (!t) return null;
  if (/spill|dagvatten|kondens|avlopp|dränering|fettavsk|tömning/.test(t)) return 'Spillvatten';
  if (/sprinkler|\bgas\b/.test(t)) return 'Spärrat';
  if (/tappvatten|kallvatten|varmvatten|cirkulation|\bkv\b|\bvvc?\b/.test(t)) return 'Tappvatten';
  if (/kyl|köldbär|fjärrkyla/.test(t)) return 'Kyla';
  if (/värme|radiator|fjärrvärme/.test(t)) return 'Värme';
  return null; }
function famOf(sys, bsab, sysName) {
  const sp = S.sys[sys]; if (sp && sp.fam) return sp.fam; const F = S.par.familjer;
  const byName = famByName(String(sysName || '').replace(/^[^"]*"/, '')); if (byName && F.some(f => f.fam === byName)) return byName;
  const p0 = PRE(sys); for (const f of F) for (const x of String(f.prefix).toUpperCase().split(/[\s,;]+/).filter(Boolean)) if (x === p0) return f.fam;
  if (bsab) { const b = String(bsab).replace(/\D/g, '').slice(0, 2); const f = F.find(f => f.bsab && f.bsab === b); if (f) return f.fam; }
  const p = PRE(sys); let best = null; for (const f of F) for (const x of String(f.prefix).toUpperCase().split(/[\s,;]+/).filter(Boolean)) if (x === p) best = f.fam;
  return best;
}
const famRow = f => S.par.familjer.find(x => x.fam === f);
const sysInfo = sys => Object.assign({ ent: '', etapp: '', vis: true, scope: true, svep: 'trad' }, S.sys[sys] || {});
const svepRow = (svep, od) => S.par.svep.find(r => r.svep === svep && od >= r.odMin && od <= r.odMax) || S.par.svep.filter(r => r.svep === svep).slice(-1)[0] || S.par.svep[0];
const stodOf = (mat, od) => { const r = S.par.stod.find(r => r.mat === mat && od >= r.dmin && od <= r.dmax) || S.par.stod.find(r => r.mat === 'Okänt') || { h: 1.5 }; return r.h * 1000; };
const kgPerM = (od, mat) => { const w = mat === 'Koppar' ? 1.0 : mat === 'Stål' ? 1.5 : mat === 'Plast' ? Math.max(2, od / 17) : 1.5; const rho = mat === 'Koppar' ? 8.9 : mat === 'Plast' ? 0.95 : 7.85; const ri = Math.max(1, od / 2 - w); return Math.PI * ri * ri * 1e-3 + Math.PI * (od - w) * w * rho * 1e-3; };
const infCount = L => L <= 300 ? 1 : Math.ceil(L / S.par.infMaxAvst) + 1;
const suggestSvep = (fam, isol) => (fam === 'Kyla' || /kond|kyl/i.test(isol || '')) ? 'kyl' : null;
const CODES = {
  V1: ['STOPP', 'VS-modell saknas', 'Ingen modell med rör lästes in, så det finns inget att hänga upp.', 'Ladda upp VS-modellen (IFC från MagiCAD/Revit).'],
  V2: ['VARNING', 'Våningsnivån skiljer mellan modellerna', 'Modellerna kopplas via gemensam nollpunkt och geometri, så testberäkningen påverkas inte. Produktionsläget stoppas tills nivåerna i A, V och K stämmer.', 'Be projektörerna rätta IfcBuildingStorey.Elevation, eller bekräfta avvikelsen.'],
  V3: ['STOPP', 'Underkant bjälklag saknas', 'Inget bärande element (bjälklag, balk, proxy, member) hittades rakt ovanför röret i K/KP, och inget manuellt UK finns för stråket.', 'Ladda upp K-modellen eller ange UK för stråket under fliken UK.'],
  V4: ['VARNING', 'Pendel utanför min/max – annan lösning', 'Pendellängden blir kortare än minsta eller längre än största tillåtna längd.', 'Välj annan lösning (t.ex. golvstativ eller konsol) eller justera gränsvärdet under Parametrar.'],
  V5: ['INFO', 'Stående eller korta rör hängs inte', 'Stående rör och rör kortare än 0,5 m ingår inte i beräkningen.', 'Hanteras manuellt av montör.'],
  V6: ['VARNING', 'UK avviker mellan modell och installatör', 'Installatörens mått skiljer mer än toleransen från K-modellen. Installatörens godkända mått gäller och blir ansvarsgränsen.', 'Kontrollmät och godkänn måttet under UK.'],
  V7: ['VARNING', 'Lastkontroll', 'Beräknad last per pendel överstiger nitmutterns utdragskraft, eller takjärnets last överstiger Novipros lastfall.', 'Dela gatan eller korta hangeravståndet. Bekräfta kapaciteterna med Novipro.'],
  V8: ['VARNING', 'Onödigt långt takjärn', 'Ett bortvalt system lämnar takjärnet längre än det behöver vara.', 'Kapa om hangern utan det bortvalda systemet eller behåll längden för senare montage.'],
  V9: ['VARNING', 'Regler ej verifierade', 'Parametrar och regeltabeller är inte verifierade av tekniskt ansvarig på Dahl. Testberäkning är tillåten, produktionsfrisläppning är spärrad.', 'Tekniskt ansvarig verifierar under Parametrar.'],
  V10: ['INFO', 'Modell inläst', '', ''],
  V11: ['VARNING', 'System utan familj', 'Systemprefix eller BSABe finns inte i familjetabellen. Rören får egna hangers och samordnas inte.', 'Mappa systemet till en familj under System – mappningen sparas.'],
  V12: ['INFO', 'c/c avviker från hålbilden', 'Rörets läge hamnar mer än 6 mm från närmaste runda hål (25 mm delning).', 'Slitshål eller justerat klammerläge – öppen fråga till Novipro.'],
  V13: ['INFO', 'Kylsvep föreslås', 'Systemet är kyla eller har kondensisolering. Förslaget ändrar aldrig något automatiskt.', 'Byt svep under System om förslaget stämmer.'],
  V14: ['INFO', 'Element i A-modellen används inte', 'Ett bjälklag ovanför röret finns bara i A-modellen. Enligt grundprinciperna används aldrig bjälklag i A.', 'Ladda upp K-modellen eller bekräfta måttet som manuellt UK.'],
  V15: ['VARNING', 'Motstridiga systemdata', 'SystemID, SystemCode, SystemName och ProductType pekar på olika system (t.ex. KV10 / VVC10 / Pipe/cold). Systemet avgjordes i ordningen SystemID, SystemCode, ProductType.', 'Granska röret och rätta modellen, eller mappa systemet manuellt under System.'],
  V16: ['STOPP', 'Dubblerade GUID', 'Samma GlobalId förekommer på flera rör. GUID används för revisioner och spårbarhet och gissas aldrig.', 'Be projektören exportera om modellen med unika GUID.'],
  V17: ['VARNING', 'Plats för isolering', 'c/c mellan grannrör på takjärnet är mindre än summan av radierna med isolering plus marginal.', 'Dela gatan, flytta röret eller kontrollera isoleringstjockleken.'],
  V18: ['STOPP', 'Stöd redan modellerade', 'Modellen innehåller redan stöd (t.ex. MagiCAD Supports). Smart Hangers lägger aldrig egna stöd ovanpå befintliga.', 'Välj om de modellerade stöden ska läsas in eller ersättas, eller exportera modellen utan stöd.'],
  V19: ['INFO', 'HD/F-bjälklag', 'Bjälklaget är håldäck (HD/F). Infästningens läge flyttas så att spännlinorna undviks.', 'Kontrollera spännlinornas läge mot elementritningen innan borrning.'],
  V20: ['VARNING', 'Fri väg – takjärnet skär ett hinder', 'Takjärnet skär en balk, kanal eller kabelstege som går lägre än underkant bjälklag. Proxies räknas som hinder.', 'Flytta hangern längs stråket, dela gatan eller välj annan infästning.'],
  V21: ['INFO', 'Höjd i BIP avviker från geometrin', 'CenterElevation + våningsnivå stämmer inte med rörets geometri i modellen.', 'Kontrollera våningsnivån i V-modellen (nollan är A-modellens).'],
  V22: ['INFO', 'Våningsnivåer härledda', 'V-modellens våningar skiljer inte rörens höjder åt (en våning för hela huset, eller alla våningar på samma nivå). Nivåerna har härletts ur K-modellens bjälklag, eller ur rörens höjder när K saknas.', 'Kontrollera nivåindelningen under UK bjälklag; be gärna konsulten exportera V-modellen med riktiga våningar.']
};
H.CODES = CODES;

function buildIndex(models) {
  const els = []; models.forEach(m => (m.elems || []).forEach(e => els.push(Object.assign({ src: m.kind, file: m.name }, e))));
  const C = 2000, idx = new Map(); els.forEach((e, i) => { for (let gx = Math.floor(e.bb[0] / C); gx <= Math.floor(e.bb[3] / C); gx++) for (let gy = Math.floor(e.bb[1] / C); gy <= Math.floor(e.bb[4] / C); gy++) { const k = gx + ',' + gy; (idx.get(k) || idx.set(k, []).get(k)).push(i); } });
  const inPoly = (p, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
  const hits = (a, b, zlo, zhi, skip) => { const out = new Set(); const L = Math.hypot(b[0] - a[0], b[1] - a[1]); const n = Math.max(2, Math.ceil(L / 25));
    for (let k = 0; k <= n; k++) { const x = a[0] + (b[0] - a[0]) * k / n, y = a[1] + (b[1] - a[1]) * k / n; for (const i of idx.get(Math.floor(x / C) + ',' + Math.floor(y / C)) || []) { const e = els[i]; if (e.id === skip || e.src === 'A' || e.t === 'SLAB' || e.t === 'ROOF') continue;
      if (x < e.bb[0] || x > e.bb[3] || y < e.bb[1] || y > e.bb[4]) continue; if (e.bb[2] < zhi - 2 && e.bb[5] > zlo) out.add(e); } }
    return [...out]; };
  const find = (x, y, z) => { const cand = idx.get(Math.floor(x / C) + ',' + Math.floor(y / C)) || []; let best = null, bestA = null;
    for (const i of cand) { const e = els[i]; if (x < e.bb[0] || x > e.bb[3] || y < e.bb[1] || y > e.bb[4] || e.bb[2] < z - 2) continue; if (e.foot && !inPoly([x, y], e.foot)) continue; if (e.t === 'COLUMN' || e.t === 'WALL') continue;
      if (e.src === 'A') { if (!bestA || e.bb[2] < bestA.bb[2]) bestA = e; continue; } if (!best || e.bb[2] < best.bb[2]) best = e; }
    return { e: best, a: bestA }; };
  find.hits = hits; return find;
}

// Våningsnivåer ur geometrin när V-modellens våningar inte skiljer rörens höjder åt (t.ex. en enda våning
// för hela huset, eller alla våningar på nivå 0). Rören knyts till bjälklaget närmast ovanför i K/KP;
// utan K grupperas liggande rör efter höjd. Hangerns plan blir då "Nivå NN" räknat nerifrån.
function virtLevels(models, vsM) {
  const pipes = vsM.flatMap(m => m.pipes); if (!pipes.length) return null;
  const hor = pipes.filter(p => Math.abs(p.p1[2] - p.p0[2]) < 200).map(p => (p.p0[2] + p.p1[2]) / 2).sort((a, b) => a - b);
  if (!hor.length || hor[hor.length - 1] - hor[0] < 4000) return null;
  const elevs = new Set(vsM.flatMap(m => (m.storeys || []).map(s => Math.round(s.elev / 100))));
  if (elevs.size >= 2) { // riktiga våningar finns: använd dem om de faktiskt delar rören i flera nivåer
    const used = new Set(pipes.map(p => p.storey)); if (used.size >= 2) return null; }
  const cluster = (vals, gap, minN) => { const g = []; let cur = null; for (const v of vals) { if (cur && v - cur[cur.length - 1] <= gap) cur.push(v); else { cur = [v]; g.push(cur); } } return g.filter(c => c.length >= minN).map(c => c[c.length >> 1]); };
  const uks = models.filter(m => m.kind === 'K').flatMap(m => (m.slabs || []).filter(s => (s.bb[3] - s.bb[0]) * (s.bb[4] - s.bb[1]) > 2e6).map(s => s.bb[2])).sort((a, b) => a - b);
  let lv = uks.length ? cluster(uks, 400, 3) : []; let src;
  if (lv.length >= 2) {
    src = 'Våningarna i V-modellen skiljer inte rörens höjder åt – ' + lv.length + ' nivåer härledda ur K-modellens bjälklag (UK)';
    const named = lv.map((z, i) => ({ id: 'VL' + (i + 1), key: String(i + 1).padStart(2, '0'), name: 'Nivå ' + String(i + 1).padStart(2, '0') + ' (UK bjälklag +' + (z / 1000).toFixed(1).replace('.', ',') + ' m)', elev: i ? lv[i - 1] : 0, uk: z }));
    return { src, levels: named, of: p => { const top = Math.max(p.p0[2], p.p1[2]) + (p.od || 0) / 2; return named.find(l => l.uk >= top - 50) || named[named.length - 1]; } };
  }
  lv = cluster(hor, 1200, 5); if (lv.length < 2) return null;
  src = 'Våningarna i V-modellen skiljer inte rörens höjder åt och K saknas – ' + lv.length + ' rörnivåer grupperade efter höjd';
  const named = lv.map((z, i) => ({ id: 'VL' + (i + 1), key: String(i + 1).padStart(2, '0'), name: 'Rörnivå ' + String(i + 1).padStart(2, '0') + ' (+' + (z / 1000).toFixed(1).replace('.', ',') + ' m)', elev: z, z }));
  return { src, levels: named, of: p => { const zc = (p.p0[2] + p.p1[2]) / 2; return named.reduce((b, l) => Math.abs(l.z - zc) < Math.abs(b.z - zc) ? l : b, named[0]); } };
}
H.virtLevels = virtLevels;
function compute(models, ukLegacy) {
  const P = S.par; const res = { hangers: [], strak: [], runs: 0, skipped: [], reasons: [], flags: {}, forslag: [], perSys: {}, systems: {}, plans: [], lev: [] };
  const flag = (k, id, extra) => { const f = res.flags[k] || (res.flags[k] = { k, lvl: CODES[k][0], title: CODES[k][1], text: CODES[k][2], action: CODES[k][3], ids: [], extra: [] }); if (id) f.ids.push(id); if (extra) f.extra.push(extra); };
  const vsM = models.filter(m => m.pipes && m.pipes.length && !/^(VENT|EL|SPR)$/.test(m.kind)); if (!vsM.length) { flag('V1'); res.reasons.push(CODES.V1[2]); return res; }
  if (ukLegacy) for (const [k, v] of Object.entries(ukLegacy)) if (!(k in S.ukMan) && typeof v === 'number') S.ukMan[k] = { uk: v };
  // nivåkontroll mellan modeller (stoppar bara produktionsläget)
  const ref0 = vsM[0]; for (const m of models) { if (m === ref0 || !m.storeys) continue; for (const s of ref0.storeys) { const o = m.storeys.find(x => lvlKey(x.name) === lvlKey(s.name)); if (o && Math.abs(o.elev - s.elev) > 5) flag('V2', null, m.name + ': ' + s.name + ' ' + nf0.format(s.elev) + ' ≠ ' + nf0.format(o.elev) + ' mm'); } }
  if (!P.verifierad) flag('V9', null, 'Version ' + P.version);
  models.forEach(m => { (m.dupGuid || []).forEach(g => flag('V16', null, m.name + ': ' + g)); if (m.supports) flag('V18', null, m.name + ': ' + m.supports + ' stöd'); });
  const findUK = buildIndex(models);
  // rör: familj, system, omfattning
  const VL = virtLevels(models, vsM); if (VL) flag('V22', null, VL.src);
  const all = []; vsM.forEach(m => m.pipes.forEach(p => { const st = VL ? VL.of(p) : (m.storeys || []).find(s => s.id === p.storey) || (m.storeys || []).filter(s => s.elev <= Math.min(p.p0[2], p.p1[2]) + 50).slice(-1)[0];
    const fam = famOf(p.sys, p.bsab, p.sysType); const si = sysInfo(p.sys); all.push(Object.assign({}, p, { od: p.od || p.dn || 22, plan: st && st.key ? st.key : lvlKey(st ? st.name : '?'), planNamn: st ? st.name : 'Okänd nivå', elev: st ? st.elev : 0, fam, si, bort: !si.scope }));
    if (p.conflict) flag('V15', null, p.conflict);
    if (p.ce != null && st && !VL) { const zg = (p.p0[2] + p.p1[2]) / 2; if (Math.abs(st.elev + p.ce - zg) > 30) flag('V21', null, (p.guid || p.id) + ': ' + Math.round(st.elev + p.ce) + ' ≠ ' + Math.round(zg) + ' mm'); }
    const sy = res.systems[p.sys] || (res.systems[p.sys] = { sys: p.sys, fam, n: 0, m: 0, mat: new Set(), isol: p.isol, sugg: suggestSvep(fam, p.isol) }); sy.n++; sy.m += Math.hypot(p.p1[0] - p.p0[0], p.p1[1] - p.p0[1], p.p1[2] - p.p0[2]) / 1000; sy.mat.add(p.mat); }));
  Object.values(res.systems).forEach(s => { if (!s.fam) flag('V11', null, s.sys); if (s.sugg && sysInfo(s.sys).svep !== s.sugg) flag('V13', null, s.sys + ' → ' + SVEPNAMN[s.sugg]); });
  const horiz = all.filter(p => { const L = Math.hypot(p.p1[0] - p.p0[0], p.p1[1] - p.p0[1]); return L > 500 && Math.abs(p.p1[2] - p.p0[2]) / L < 0.05; });
  const nV = all.length - horiz.length; if (nV) { res.skipped.push(nV + ' rör är stående eller kortare än 0,5 m – hängs inte, hanteras manuellt'); flag('V5', null, nV + ' rör'); }
  // stråk: parallella rör (vinkel < P.vinkel°) som löper tillsammans
  const tol = P.vinkel * Math.PI / 180; const plans = {}; horiz.forEach(p => { const d = [p.p1[0] - p.p0[0], p.p1[1] - p.p0[1]]; p.ang = (Math.atan2(d[1], d[0]) + 2 * Math.PI) % Math.PI; (plans[p.plan] = plans[p.plan] || []).push(p); });
  for (const [plan, ps] of Object.entries(plans).sort()) {
    const par = ps.map((_, i) => i); const fnd = i => par[i] === i ? i : (par[i] = fnd(par[i]));
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) { const a = ps[i], b = ps[j]; let da = Math.abs(a.ang - b.ang); da = Math.min(da, Math.PI - da); if (da > tol) continue;
      const u = [Math.cos(a.ang), Math.sin(a.ang)]; const lat = Math.abs(-u[1] * ((b.p0[0] + b.p1[0]) / 2 - a.p0[0]) + u[0] * ((b.p0[1] + b.p1[1]) / 2 - a.p0[1])); if (lat > 2500) continue;
      const ta = [u[0] * a.p0[0] + u[1] * a.p0[1], u[0] * a.p1[0] + u[1] * a.p1[1]].sort((x, y) => x - y), tb = [u[0] * b.p0[0] + u[1] * b.p0[1], u[0] * b.p1[0] + u[1] * b.p1[1]].sort((x, y) => x - y);
      if (Math.min(ta[1], tb[1]) - Math.max(ta[0], tb[0]) < -P.endDist) continue; par[fnd(i)] = fnd(j); }
    const grp = {}; ps.forEach((p, i) => (grp[fnd(i)] = grp[fnd(i)] || []).push(p));
    const strak = Object.values(grp).map(g => { let sx = 0, sy = 0; g.forEach(p => { const L = Math.hypot(p.p1[0] - p.p0[0], p.p1[1] - p.p0[1]); sx += Math.cos(2 * p.ang) * L; sy += Math.sin(2 * p.ang) * L; }); const ang = ((Math.atan2(sy, sx) / 2) + Math.PI) % Math.PI; const u = [Math.cos(ang), Math.sin(ang)], n = [-u[1], u[0]];
      g.forEach(p => { const t0 = u[0] * p.p0[0] + u[1] * p.p0[1], t1 = u[0] * p.p1[0] + u[1] * p.p1[1]; const sw = t0 > t1; p.ta = Math.min(t0, t1); p.tb = Math.max(t0, t1); p.za = sw ? p.p1[2] : p.p0[2]; p.zb = sw ? p.p0[2] : p.p1[2]; p.o = n[0] * (p.p0[0] + p.p1[0]) / 2 + n[1] * (p.p0[1] + p.p1[1]) / 2; });
      const cx = g.reduce((s, p) => s + p.p0[0] + p.p1[0], 0) / g.length / 2, cy = g.reduce((s, p) => s + p.p0[1] + p.p1[1], 0) / g.length / 2; return { plan, u, n, pipes: g, cx, cy }; });
    strak.sort((a, b) => Math.round(a.cx / 1000) - Math.round(b.cx / 1000) || a.cy - b.cy).forEach((s, i) => { s.id = 'S' + String(i + 1).padStart(2, '0'); s.key = plan + '-' + s.id; });
    res.plans.push({ plan, namn: ps[0].planNamn, elev: ps[0].elev, strak: strak.length }); res.strak.push(...strak);
  }
  res.runs = res.strak.length;
  // UK per stråk och punkt
  const ukAt = (st, x, y, zTop) => { const man = (S.ukMan[st.key] && S.ukMan[st.key].uk != null ? S.ukMan[st.key] : null) || (S.ukMan[st.plan] && S.ukMan[st.plan].uk != null ? S.ukMan[st.plan] : null);
    const f = findUK(x, y, zTop); const e = f.e; if (e) { const v = e.bb[2]; const src = (e.src === 'VS' ? 'VS' : e.src) + '-modell: Ifc' + e.t.charAt(0) + e.t.slice(1).toLowerCase() + (e.name ? ' "' + e.name + '"' : '') + ' #' + e.id;
      if (man && Math.abs(man.uk - v) > P.ukTol) return { uk: man.godkand ? man.uk : v, src: man.godkand ? 'installatör (godkänt, avviker från ' + src + ')' : src, dev: man.uk - v, e };
      return { uk: v, src, e }; }
    if (man) return { uk: man.uk, src: S.ukMan[st.key] && S.ukMan[st.key].uk != null ? 'manuellt per stråk' : 'manuellt per plan', aOnly: f.a };
    return { uk: null, aOnly: f.a }; };
  // förslag mellan familjer (beräknas alltid ur familjegrupperingen)
  const gkey = p => { const fr = famRow(p.fam); return (p.fam && fr && fr.samordnas ? p.fam : 'EGEN:' + p.sys) + '|' + p.si.ent + '|' + p.si.etapp; };
  for (const st of res.strak) {
    const fams = {}; st.pipes.forEach(p => { const k = gkey(p); const f = fams[k] || (fams[k] = { k, fam: p.fam, pipes: [], a: 1e18, b: -1e18, lo: 1e18, hi: -1e18, s: 0 }); f.pipes.push(p); f.a = Math.min(f.a, p.ta); f.b = Math.max(f.b, p.tb); f.lo = Math.min(f.lo, p.o - p.od / 2); f.hi = Math.max(f.hi, p.o + p.od / 2); f.s = Math.max(f.s, stodOf(p.mat, p.od)); });
    st.fams = fams; const L = Object.values(fams).filter(f => !f.k.startsWith('EGEN:'));
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) { const A = L[i], B = L[j]; if (A.k.split('|').slice(1).join('|') !== B.k.split('|').slice(1).join('|')) continue;
      const gap = Math.max(A.lo, B.lo) - Math.min(A.hi, B.hi); if (gap > P.maxLucka) continue; const width = Math.max(A.hi, B.hi) - Math.min(A.lo, B.lo) + 2 * P.kantMarg; if (width > P.maxTakjarn) continue;
      const sc = Math.max(A.s, B.s), sf = Math.min(A.s, B.s), kv = sc / sf; if (kv > P.maxKvot) continue; const Lc = Math.min(A.b, B.b) - Math.max(A.a, B.a); if (Lc < P.minGem * sc) continue;
      const [C, F] = A.s >= B.s ? [A, B] : [B, A]; const Lmod = w => Math.ceil(w / P.modul) * P.modul; const LC = Lmod(C.hi - C.lo + 2 * P.kantMarg), LF = Lmod(F.hi - F.lo + 2 * P.kantMarg), LM = Lmod(width);
      const Nc = Math.max(1, Math.ceil((Lc - 2 * P.endDist) / sc) + 1);
      const infRem = Nc * infCount(LF) - Nc * (infCount(LM) - infCount(LC)); const mat = Nc * LF / 1000 * P.pris.takjarn + Nc * infCount(LF) * P.pris.inf - Nc * (LM - LC) / 1000 * P.pris.takjarn - Nc * (infCount(LM) - infCount(LC)) * P.pris.inf;
      const min = infRem * P.schablonInf, krs = mat + min / 60 * P.timkostnad; if (krs <= 0) continue;
      const near = kv > 0.85 * P.maxKvot || gap > 0.8 * P.maxLucka || Lc < 1.5 * P.minGem * sc || width > 0.85 * P.maxTakjarn;
      const key = st.key + '|' + [A.fam, B.fam].sort().join('+'); const d = S.dec[key];
      res.forslag.push({ key, plan: st.plan, strak: st.id, strakKey: st.key, a: A.fam, b: B.fam, ka: A.k, kb: B.k, gap: Math.round(gap), width: Math.round(width), kvot: kv, Lc, Nc, mat, min, kr: krs, farg: near ? 'gul' : 'grön', beslut: d ? d.s : null, d }); }
  }
  // hangers per stråk
  const holeOf = (o, start) => { const n = Math.round((o - start - P.hal0) / P.delning) + 1; return { n: Math.max(1, n), dev: o - (start + P.hal0 + (Math.max(1, n) - 1) * P.delning) }; };
  for (const st of res.strak) {
    // sammanslagning enligt godkända förslag
    const alias = {}; const A = k => alias[k] ? A(alias[k]) : k;
    res.forslag.filter(f => f.strakKey === st.key && f.beslut === 'godkänd').forEach(f => { const x = A(f.ka), y = A(f.kb); if (x !== y) alias[y] = x; });
    const groups = {}; st.pipes.forEach(p => (groups[A(gkey(p))] = groups[A(gkey(p))] || []).push(p));
    const hs = [];
    for (const [gk, gp] of Object.entries(groups)) {
      const a = Math.min(...gp.map(p => p.ta)), b = Math.max(...gp.map(p => p.tb)); const sM = Math.max(...gp.map(p => stodOf(p.mat, p.od)));
      const cnt = Math.max(1, Math.ceil((b - a - 2 * P.endDist) / sM) + 1); const step = cnt > 1 ? (b - a - 2 * P.endDist) / (cnt - 1) : 0;
      const stations = []; for (let i = 0; i < cnt; i++) stations.push({ t: cnt > 1 ? a + P.endDist + i * step : (a + b) / 2, extra: false });
      // extra enkla hangers på klenare rör (kortare stödavstånd) och vid rörändar
      const sup = new Map(gp.map(p => [p, []])); stations.forEach(s => gp.forEach(p => { if (s.t >= p.ta - 1 && s.t <= p.tb + 1) sup.get(p).push(s.t); }));
      const ext = [];
      gp.forEach(p => { const sp = stodOf(p.mat, p.od); const q = sup.get(p).sort((x, y) => x - y); const lo = p.ta + Math.min(P.endDist, (p.tb - p.ta) / 2), hi = p.tb - Math.min(P.endDist, (p.tb - p.ta) / 2);
        if (!q.length) { const c = Math.max(1, Math.ceil((hi - lo) / sp) + 1); for (let i = 0; i < c; i++) ext.push({ p, t: c > 1 ? lo + i * (hi - lo) / (c - 1) : (lo + hi) / 2 }); return; }
        if (q[0] - p.ta > P.endDist + 50) ext.push({ p, t: lo }); if (p.tb - q[q.length - 1] > P.endDist + 50) ext.push({ p, t: hi });
        for (let i = 1; i < q.length; i++) { const gap = q[i] - q[i - 1]; if (gap > sp * 1.001) { const k = Math.ceil(gap / sp) - 1; for (let j = 1; j <= k; j++) ext.push({ p, t: q[i - 1] + gap * j / (k + 1) }); } } });
      ext.sort((x, y) => x.t - y.t); const ec = []; ext.forEach(e => { const c = ec[ec.length - 1]; if (c && e.t - c.t0 < 150) c.items.push(e); else ec.push({ t0: e.t, items: [e] }); });
      const sections = stations.map(s => ({ t: s.t, extra: false, pipes: gp.filter(p => s.t >= p.ta - 1 && s.t <= p.tb + 1) }))
        .concat(ec.map(c => ({ t: c.items.reduce((s, e) => s + e.t, 0) / c.items.length, extra: true, pipes: [...new Set(c.items.map(e => e.p))] })));
      for (const sec of sections) {
        if (!sec.pipes.length) continue; const ps = sec.pipes.slice().sort((x, y) => x.o - y.o);
        // gator: fri lucka kant–kant > maxLucka ger ny gata; gata bredare än längsta kapmått delas vid största inre luckan
        let gator = [[ps[0]]]; for (let i = 1; i < ps.length; i++) { const gap = (ps[i].o - ps[i].od / 2) - (ps[i - 1].o + ps[i - 1].od / 2); if (gap > P.maxLucka) gator.push([ps[i]]); else gator[gator.length - 1].push(ps[i]); }
        const split = g => { const w = g[g.length - 1].o + g[g.length - 1].od / 2 - (g[0].o - g[0].od / 2) + 2 * P.kantMarg; if (w <= P.maxTakjarn || g.length < 2) return [g]; let bi = 1, bg = -1e9; for (let i = 1; i < g.length; i++) { const gp2 = (g[i].o - g[i].od / 2) - (g[i - 1].o + g[i - 1].od / 2); if (gp2 > bg) { bg = gp2; bi = i; } } return split(g.slice(0, bi)).concat(split(g.slice(bi))); };
        gator = gator.flatMap(split);
        gator.forEach((g, gi) => hs.push({ gk, t: sec.t, extra: sec.extra, gata: gi + 1, pipes: g }));
      }
    }
    hs.sort((x, y) => x.t - y.t || x.pipes[0].o - y.pipes[0].o);
    hs.forEach((h, i) => {
      const id = st.plan + '-' + st.id + '-' + String(i + 1).padStart(3, '0'); const u = st.u, n = st.n;
      const zAt = p => p.za + (p.zb - p.za) * Math.min(1, Math.max(0, (h.t - p.ta) / ((p.tb - p.ta) || 1)));
      const EX = S.ex || {}; const rr = h.pipes.map(p => { const svep = EX[id + '|' + p.sys] || EX[st.key + '|' + p.sys] || p.si.svep; const sr = svepRow(svep, p.od); return { pid: p.id, guid: p.guid, name: p.name, sys: p.sys, fam: p.fam || '–', od: p.od, mat: p.mat, o: p.o, zc: zAt(p), svep, art: sr.art, bygg: sr.bygg, inlagg: sr.inlagg, ins: p.ins || 0, bort: p.bort, sp: stodOf(p.mat, p.od) }; });
      const edge = r => r.od / 2 + r.inlagg; const lo = Math.min(...rr.map(r => r.o - edge(r))), hi = Math.max(...rr.map(r => r.o + edge(r)));
      const raw = hi - lo + 2 * P.kantMarg; let L = Math.max(P.modul * 2, Math.ceil(raw / P.modul) * P.modul);
      // takjärnets läge inom kapmåttets slack väljs så att rören hamnar så nära runda hål som möjligt (hålbilden är fast);
      // räcker inte slacken tas en modul till om det ger rören hål inom 6 mm
      const place = L => { const s0 = lo - P.kantMarg - (L - raw), s1 = lo - P.kantMarg; let st0 = (s0 + s1) / 2, best = 1e9;
        const cands = [st0]; rr.forEach(r => { for (let k = 0; k < 400; k++) { const c = r.o - P.hal0 - k * P.delning; if (c < s0 - 0.01) break; if (c <= s1 + 0.01) cands.push(c); } });
        for (const c of cands) { const dv = Math.max(...rr.map(r => Math.abs(holeOf(r.o, c).dev))); const sc = dv + Math.abs(c - (s0 + s1) / 2) * 1e-3; if (sc < best) { best = sc; st0 = c; } } return { start: st0, dev: Math.floor(best) }; };
      let pl = place(L); if (pl.dev > 6) { const p2 = place(L + P.modul); if (p2.dev <= 6) { L += P.modul; pl = p2; } } const start = pl.start;
      const oc = (lo + hi) / 2; const x = u[0] * h.t + n[0] * oc, y = u[1] * h.t + n[1] * oc;
      const zTop = Math.max(...rr.map(r => r.zc + r.od / 2));
      const U = ukAt(st, x, y, zTop); const fl = [];
      if (U.uk == null) { fl.push('V3'); if (U.aOnly) fl.push('V14'); } if (U.dev != null) fl.push('V6');
      rr.forEach(r => { const hh = holeOf(r.o, start); r.hole = hh.n; r.holeDev = Math.round(hh.dev); if (Math.abs(hh.dev) > 6) fl.push('V12');
        r.pend = U.uk == null ? null : Math.round(U.uk - (r.zc + r.od / 2) - (r.bygg + P.takjarnH)); if (r.pend != null && (r.pend < P.pendMin || r.pend > P.pendMax)) { r.annan = true; fl.push('V4'); }
        r.kg = kgPerM(r.od, r.mat) * Math.min(r.sp, h.extra ? r.sp : stodOf(r.mat, r.od)) / 1000; if (r.kg > P.nitKap) fl.push('V7'); });
      const kgTot = rr.reduce((s, r) => s + r.kg, 0); if (kgTot > P.takjarnKap) fl.push('V7');
      let hinder = null;
      // plats för isolering mellan grannrör
      for (let k = 1; k < rr.length; k++) { const a1 = rr[k - 1], b1 = rr[k]; if (Math.abs(b1.o - a1.o) < a1.od / 2 + a1.ins + b1.od / 2 + b1.ins + P.isoMarg) fl.push('V17'); }
      // bjälklagstyp och fri väg för takjärnet
      if (U.e && /HD\s*\/?\s*F|håldäck|hdf/i.test(U.e.name || '')) fl.push('V19');
      if (U.uk != null) { const A1 = [u[0] * h.t + n[0] * start, u[1] * h.t + n[1] * start], B1 = [u[0] * h.t + n[0] * (start + L), u[1] * h.t + n[1] * (start + L)];
        const hit = findUK.hits(A1, B1, U.uk - P.takjarnH, U.uk, U.e && U.e.id); if (hit.length) { fl.push('V20'); hinder = hit.slice(0, 3).map(e => 'Ifc' + e.t.charAt(0) + e.t.slice(1).toLowerCase() + (e.name ? ' "' + e.name + '"' : '') + ' #' + e.id); } }
      const nInf = infCount(L); const used = new Set(rr.map(r => r.hole)); const last = Math.floor((L - 2 * P.hal0) / P.delning) + 1; const infHal = [];
      for (let k = 0; k < nInf; k++) { let c = nInf === 1 ? Math.round((last + 1) / 2) : Math.round(1 + k * (last - 1) / (nInf - 1)); for (let d = 0; d < last && (used.has(c) || infHal.includes(c)); d++) c = c + (d % 2 ? -d : d); infHal.push(Math.min(last, Math.max(1, c))); }
      // bortvalda system: takjärnet blir kvar, pendlar/klammer tas bort
      const kvar = rr.filter(r => !r.bort); let bort = !kvar.length;
      if (kvar.length && kvar.length < rr.length) { const lo2 = Math.min(...kvar.map(r => r.o - edge(r))), hi2 = Math.max(...kvar.map(r => r.o + edge(r))); const need = Math.ceil((hi2 - lo2 + 2 * P.kantMarg) / P.modul) * P.modul; if (L - need >= 2 * P.modul) fl.push('V8'); }
      const sysSet = [...new Set(kvar.map(r => r.sys))];
      const H1 = { id, plan: st.plan, planNamn: st.pipes[0].planNamn, strak: st.id, strakKey: st.key, lop: i + 1, gata: h.gata, extra: h.extra, t: h.t, x, y, z: Math.round(zTop + P.takjarnH), u, n, uk: U.uk == null ? null : Math.round(U.uk), ukSrc: U.uk == null ? 'saknas' : U.src, ukDev: U.dev, rr, L, start, nInf, infHal, kg: kgTot, flags: [...new Set(fl)], bort, sys: sysSet, fams: [...new Set(kvar.map(r => r.fam))], delad: sysSet.length > 1, lo, hi,
        // fält för äldre API (Lovable/motor)
        pipes: rr.map(r => r.sys + ' ' + r.mat + ' Ø' + r.od), dims: rr.map(r => r.od), tj: L, pend: rr.length, pendL: Math.round(rr.reduce((s, r) => s + (r.pend || 0), 0) / rr.length), sp: Math.round(Math.min(...rr.map(r => r.sp))) };
      H1.flags.forEach(k => flag(k, id)); res.hangers.push(H1);
    });
  }
  // pall och plockordning: per plan, stråk i ordning, hangers längs stråket
  let pall = 0, pos = 0, curPlan = null; res.hangers.filter(h => !h.bort).forEach(h => { if (h.plan !== curPlan || pos >= P.perPall) { pall++; pos = 0; curPlan = h.plan; } pos++; h.pall = 'P' + h.plan + '-' + String(pall).padStart(2, '0'); h.pallPos = pos; });
  // redovisning per system: egna delar fullt, delade (takjärn, infästning) efter antal rör per system
  for (const h of res.hangers) { if (h.bort) continue; const kvar = h.rr.filter(r => !r.bort); const shared = h.L / 1000 * P.pris.takjarn + h.nInf * P.pris.inf; const sharedMin = h.nInf * P.schablonInf;
    for (const r of kvar) { const ps = res.perSys[r.sys] || (res.perSys[r.sys] = { sys: r.sys, ids: new Set(), egna: new Set(), delade: new Set(), med: {}, kr: 0, min: 0, pendM: 0, klammer: {}, takjarnM: 0, inf: 0, nit: 0 });
      const own = (r.pend || 0) / 1000 * P.pris.pendel + P.pris.nit + (P.pris[r.svep] || 0); ps.kr += own + shared / kvar.length; ps.min += sharedMin / kvar.length; ps.pendM += (r.pend || 0) / 1000; ps.nit++; ps.klammer[r.art] = (ps.klammer[r.art] || 0) + 1; ps.takjarnM += h.L / 1000 / kvar.length; ps.inf += h.nInf / kvar.length;
      ps.ids.add(h.id); (h.sys.length > 1 ? ps.delade : ps.egna).add(h.id); h.sys.filter(s => s !== r.sys).forEach(s => (ps.med[s] = ps.med[s] || new Set()).add(h.id)); } }
  // leveranskontroll (krävs i produktionsläge före frisläppning till Knappens)
  const kinds = new Set(models.map(m => m.kind)); const kSlabs = models.filter(m => m.kind === 'K' || m.kind === 'KP').flatMap(m => (m.elems || []).filter(e => e.t === 'SLAB'));
  const typed = kSlabs.filter(e => /HD|håldäck|platsgjut|KL|massivträ|stål|plattbärlag|betong|concrete|hollow/i.test(e.name || '')).length;
  const proxyUK = res.hangers.filter(h => h.slab && h.slab.t === 'BUILDINGELEMENTPROXY').length; const noSys = all.filter(p => !p.sys).length;
  res.lev = [
    ['Systemkod på alla rör', !noSys, noSys ? noSys + ' rör saknar systemkod' : 'OK'],
    ['K-bjälklag med typ', kSlabs.length > 0 && typed >= kSlabs.length * 0.5, kSlabs.length ? typed + ' av ' + kSlabs.length + ' bjälklag har typ (HD/F, platsgjutet, KL-trä, stål)' : 'Ingen K-modell med bjälklag'],
    ['Samma våningsnivåer i A, V och K', kinds.has('A') && (kinds.has('K') || kinds.has('KP')) && !res.flags.V2, !kinds.has('A') ? 'A-modell saknas' : !(kinds.has('K') || kinds.has('KP')) ? 'K-modell saknas – nivåerna kan inte jämföras' : res.flags.V2 ? res.flags.V2.extra.length + ' avvikelser' : 'OK'],
    ['Inga proxies där referenser behövs', !proxyUK, proxyUK ? proxyUK + ' hangers har UK från en proxy' : 'OK'],
    ['Ventilation, El och Sprinkler för kollisionskontroll', kinds.has('VENT') && kinds.has('EL') && kinds.has('SPR'), ['VENT', 'EL', 'SPR'].filter(k => !kinds.has(k)).map(k => ({ VENT: 'ventilation', EL: 'el', SPR: 'sprinkler' })[k]).join(', ').replace(/^(.+)$/, 'Saknas: $1') || 'OK'],
    ['Unika GUID och inga modellerade stöd', !res.flags.V16 && !res.flags.V18, res.flags.V16 ? 'Dubblerade GUID' : res.flags.V18 ? 'Stöd redan modellerade' : 'OK']].map(([k, ok, txt]) => ({ k, ok, txt }));
  res.reasons = Object.values(res.flags).filter(f => f.lvl === 'STOPP').map(f => f.title + ': ' + f.ids.length + ' hangers. ' + f.action);
  return res;
}
H.compute = compute;
// ---------------- Dahl Prefab – besparing (samma formler som kalkylen i prefab/besparing.html) ----------------
// Rörstråk VS + KB, fyra rör dim 54, en upphängning per 2,5 m. Fiktiva startvärden – kalibreras senare.
const BES_P = { cc: 2.5, ror: 4 };
const BES_D = { mp: 112, hm: 451, hl: 375, nt: 0.35, an: 0.35, am: 0.35, tp: 0.25, rp: 89.58, df: 2, lr: false };
function besparing(n, opt = {}) {
  const s = Object.assign({}, BES_D, opt); n = Math.max(1, Math.round(+n || 40));
  const sv = k => 0.07 + 0.08 * Math.min(1, Math.max(0, (k - 30) / 220));
  const price = k => { const ph = BES_P.cc * BES_P.ror * BES_D.nt * BES_D.an; return (BES_D.mp + ph * BES_D.hm) * (1 - sv(k)) - BES_D.mp - BES_D.tp * BES_D.hm; };
  const calc = k => { const m = k * BES_P.cc, tH = m * BES_P.ror * s.nt * s.an, tArb = tH * s.hm; const dp = m * BES_P.ror * s.rp * (s.df - 1), matMk = k * s.mp, matDp = dp * s.am, trad = matMk + tArb;
    const levMat = k * s.mp, levF = k * price(k), pH = k * s.tp, pArb = pH * (s.lr ? s.hl : s.hm), pre = levMat + levF + pArb;
    return { n: k, meter: m, trad, pre, besparing: trad - pre, andel: trad ? (trad - pre) / trad : 0, timmarTrad: tH, timmarPrefab: pH, material: matMk, forädling: levF, arbeteTrad: tArb, arbetePrefab: pArb,
      erKalkylIdag: matDp + tArb, overskottIdag: matDp - matMk, besparingMotKalkyl: matDp + tArb - pre, forädlingPerSt: price(k) }; };
  let brytpunkt = null; for (let k = 1; k <= 2000; k++) if (calc(k).besparing >= 0) { brytpunkt = k; break; }
  const kurva = []; for (let k = 30; k <= 500; k += 10) kurva.push({ n: k, andel: calc(k).andel });
  return Object.assign(calc(n), { brytpunkt, kurva, antaganden: s, fiktiva: true });
}
H.besparing = besparing;

H.demoModels = () => demoModels();
H.famOf = famOf;

// ---------------- vy ----------------
const FAMC = { 'Värme': '#c8102e', 'Kyla': '#0077c8', 'Tappvatten': '#00a19a', 'Spillvatten': '#8a5a2b', 'Spärrat': '#8a8f94' };
const famC = f => FAMC[f] || '#5b6670';
const PART = { takjarn: '#e07b00', pendel: '#1f6fd1', nit: '#8e44ad', klammer: '#1e9e5a', inf: '#222' };
const tag = (cls, t) => `<span class="tag ${cls}">${esc(t)}</span>`;
const lvlTag = l => tag(l === 'STOPP' ? 't-bad' : l === 'VARNING' ? 't-warn' : 't-info', l);
let RES = null, RESKEY = '';
const dirty = () => { RES = null; };
function result() { const key = S.models.map(m => m.name).join('|') + JSON.stringify([S.par, S.sys, S.ukMan, S.dec, S.ex || {}]); if (!RES || key !== RESKEY) { RES = compute(S.models); RESKEY = key; } return RES; }
H.result = () => result();
const visSys = s => sysInfo(s).vis;
function filtered(res, opt = {}) { const f = S.filt; const q = (f.q || '').trim().toUpperCase();
  return res.hangers.filter(h => (opt.bort || !h.bort) && (!f.plan || h.plan === f.plan) && (!f.strak || h.strakKey === f.strak) && (!f.sys || h.rr.some(r => r.sys === f.sys)) && (!q || h.id.toUpperCase().includes(q.replace(/^P(?=\d)/, ''))) && (opt.allVis || h.rr.some(r => visSys(r.sys)))); }
function checklist(res) {
  const f = res.flags; const forslagOpen = res.forslag.filter(x => !x.beslut).length; const st = (ok, txt) => ({ ok, txt });
  return [
    ['Modeller inlästa', 'Projektör', st(S.models.some(m => m.pipes && m.pipes.length) && !S.models.some(m => m.sim), S.models.some(m => m.sim) ? 'Testmodell – ladda upp projektets A, K, KP och VS' : S.models.length + ' filer')],
    ['Våningsnivå lika i A, V och K', 'Projektör', st(!f.V2, f.V2 ? f.V2.extra.length + ' avvikelser' : 'OK')],
    ['Underkant bjälklag för alla hangers', 'Installatör / Dahl', st(!f.V3, f.V3 ? f.V3.ids.length + ' hangers saknar UK' : 'OK')],
    ['Regler och parametrar verifierade', 'Tekniskt ansvarig Dahl', st(!!S.par.verifierad, S.par.verifierad || 'Version ' + S.par.version + ' ej verifierad')],
    ['Förslag mellan familjer beslutade', 'Projektör / Dahl', st(!forslagOpen, forslagOpen ? forslagOpen + ' förslag väntar på beslut' : 'Alla beslutade')],
    ['Revisionskontroll ritning – modell', 'Knappens', st(!!(S.appr.rev && S.appr.rev.ok), S.appr.rev ? (S.appr.rev.ok ? 'OK ' + S.appr.rev.who + ' ' + S.appr.rev.at : 'AVVIKER – frisläppning stoppad') : 'Kalibrera planbladet i montageläget och kontrollera kontrollagret')],
    ['Godkänd leveranskontroll (produktionsläge)', 'Knappens', st(S.lage === 'produktion' && res.lev.every(x => x.ok), S.lage !== 'produktion' ? 'Kalkylläge – byt till produktionsläge under Översikt' : res.lev.filter(x => !x.ok).map(x => x.k).join(', ') || 'Alla kontroller OK')],
    ['Godkänn konstruktion', 'Projektör Dahl', st(!!S.appr.konstr, S.appr.konstr ? S.appr.konstr.who + ' ' + S.appr.konstr.at : 'Ej godkänd')],
    ['Godkänn produktion (frisläpp till Knappens)', 'Projektledare', st(!!S.appr.prod, S.appr.prod ? S.appr.prod.who + ' ' + S.appr.prod.at : 'Ej frisläppt')]];
}
const prodGodkand = () => !!(S.appr.prod && S.par.verifierad);

H.render = (el) => {
  if (S.demo && !S.models.length) { const d = demoModels(); S.models = d.models; }
  if (!S.models.length) {
    el.innerHTML = `<div class="head"><div><h1>Smart Hangers</h1><p>Novipro-takjärn i taket och en pendel per rör, kapad i unik längd. Rören delas i gator per systemfamilj; samordning mellan familjer föreslås bara där det sparar pengar och tid, och du beslutar. Underlag: kravspecifikation v0.2.</p></div></div>
    <div class="drop" id="dz"><b>Ladda upp IFC-modeller</b><div class="small mute" style="margin-top:6px">Släpp arkitekt- och installationsmodeller här (A, K, KP, VS). Rören läses ut automatiskt och delas i gator per systemfamilj.</div></div>
    <div class="row" style="margin-top:14px;gap:10px"><button class="pri" id="demo">Visa testmodellen</button><span class="small mute">Testmodell: Marievik plan 16–17, simulerad efter pilotens korridorstråk (KB20, VS20, KV10, sprinkler, spillvatten).</span></div>`;
    APP.dropzone($('#dz', el), '.ifc', async files => { await ingestIfc(files, () => H.render(el)); });
    const dm = $('#demo', el); if (dm) dm.onclick = () => { S.demo = true; S.models = []; dirty(); H.render(el); };
    return;
  }
  const res = result(); const P = S.par; H.last = res;
  const hsAll = res.hangers.filter(h => !h.bort); const hs = filtered(res);
  const tjm = hs.reduce((s, h) => s + h.L, 0) / 1000, pendN = hs.reduce((s, h) => s + h.rr.filter(r => !r.bort).length, 0), pendM = hs.reduce((s, h) => s + h.rr.filter(r => !r.bort).reduce((t, r) => t + (r.pend || 0), 0), 0) / 1000; const pendUtan = hs.reduce((s, h) => s + h.rr.filter(r => !r.bort && r.pend == null).length, 0);
  const fsum = res.forslag.filter(x => x.beslut !== 'avvisad').reduce((s, x) => s + x.kr, 0);
  const plans = res.plans; const straks = res.strak.filter(s => !S.filt.plan || s.plan === S.filt.plan);
  const ck = checklist(res); const ckOk = ck.filter(c => c[2].ok).length;
  const nFlag = Object.values(res.flags).filter(f => f.lvl !== 'INFO').reduce((s, f) => s + (f.ids.length || 1), 0);
  el.innerHTML = `<div class="head"><div><h1>Smart Hangers</h1><p>Novipro-takjärn i taket och en pendel per rör, kapad i unik längd. Rören delas i gator per systemfamilj; samordning mellan familjer föreslås bara där det sparar pengar och tid, och du beslutar. Underlag: kravspecifikation v0.2.</p></div>
   <div class="row"><span class="drop" id="dz" style="padding:8px 12px">Ladda upp IFC (A, K, KP, VS)</span>${S.demo ? '' : '<button id="demo">Visa testmodellen</button>'}</div></div>
  ${S.models.some(m => m.sim) ? '<div class="note small"><b>Testmodell:</b> Marievik plan 16–17 är simulerad efter pilotens korridorstråk (KB20, VS20, KV10, sprinkler, spillvatten med fall) med ett bjälklag och en balk i K. Ladda upp projektets IFC-filer för riktiga resultat.</div>' : ''}
  <div class="card" style="margin:10px 0;padding:10px 12px"><div class="row" style="gap:8px;flex-wrap:wrap">
   <label class="small">System <select id="fSys"><option value="">Alla</option>${Object.keys(res.systems).sort().map(s => `<option ${S.filt.sys === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
   <label class="small">Plan <select id="fPlan"><option value="">Alla</option>${plans.map(p => `<option value="${p.plan}" ${S.filt.plan === p.plan ? 'selected' : ''}>${esc(p.namn)}</option>`).join('')}</select></label>
   <label class="small">Stråk <select id="fStrak"><option value="">Alla</option>${straks.map(s => `<option value="${s.key}" ${S.filt.strak === s.key ? 'selected' : ''}>${s.key} (${s.pipes.length} rör)</option>`).join('')}</select></label>
   <label class="small" style="flex:1;min-width:180px">Sök hanger-ID <input id="fQ" placeholder="t.ex. 17-S02-014" value="${esc(S.filt.q)}" style="width:100%"></label>
   <span class="small mute" title="ID-format">ID = Plan-Stråk-Löpnummer, löpnummer i monteringsordning längs stråket</span></div></div>
  <div class="row" style="justify-content:space-between;margin:6px 0 10px">${prodGodkand() ? tag('t-ok', 'Frisläppt till produktion') : `<span class="small mute">${S.lage === 'produktion' ? 'Produktionsläge' : 'Kalkylläge'}</span>`}<span class="small mute">Checklista ${ckOk}/${ck.length} · regelversion ${esc(P.version)}${P.verifierad ? ' verifierad' : ' ej verifierad'}</span></div>
<div class="grid g4"><div class="card kpi"><div class="v">${nf0.format(hs.length)}</div><div class="l">hangers i urvalet (${nf0.format(hsAll.length)} totalt, ${hsAll.filter(h => h.delad).length} delade)</div></div>
   <div class="card kpi"><div class="v">${nf1.format(tjm)} m</div><div class="l">takjärn 30×30×3</div></div>
   <div class="card kpi"><div class="v">${nf0.format(pendN)} st</div><div class="l">pendlar M8 · ${pendUtan === pendN && pendN ? 'längd okänd (UK bjälklag saknas)' : nf1.format(pendM) + ' m' + (pendUtan ? ' + ' + pendUtan + ' utan UK' : '')}</div></div>
   <div class="card kpi"><div class="v">${kr(fsum)}</div><div class="l">möjlig besparing i ${res.forslag.length} förslag mellan familjer</div></div></div>
  <div class="tabs" id="tabs"></div><div id="tab"></div>`;
  APP.tabs($('#tabs', el), [['over', 'Översikt (' + nFlag + ' flaggor)'], ['list', 'Hangers'], ['hanger', 'Hanger' + (S.sel ? ' ' + S.sel : '')], ['plan', 'Planvy'], ['3d', '3D'], ['sys', 'System'], ['forslag', 'Förslag (' + res.forslag.filter(x => !x.beslut).length + ')'], ['prod', 'Produktion'], ['mont', 'Montageläge'], ['rev', 'Revisioner'], ['uk', 'UK bjälklag'], ['par', 'Parametrar'], ['kalk', 'Besparing']], S.view, k => { S.view = k; H.render(el); });
  const T = $('#tab', el); const rr = () => H.render(el); const go = id => { S.sel = id; S.view = 'hanger'; rr(); };
  const V = VIEWS[S.view] || VIEWS.over; V(T, res, { hs, rr, go, el });
  T.querySelectorAll('[data-go]').forEach(a => a.onclick = e => { e.preventDefault(); go(a.dataset.go); });
  const setF = (k, v) => { S.filt[k] = v; if (k === 'plan') S.filt.strak = ''; rr(); };
  $('#fSys', el).onchange = e => setF('sys', e.target.value); $('#fPlan', el).onchange = e => setF('plan', e.target.value); $('#fStrak', el).onchange = e => setF('strak', e.target.value);
  $('#fQ', el).onkeydown = e => { if (e.key === 'Enter') { const q = e.target.value.trim(); S.filt.q = q; const hit = res.hangers.find(h => h.id.toUpperCase() === q.toUpperCase().replace(/^P(?=\d)/, '')); if (hit) go(hit.id); else { if (S.view === 'hanger') S.view = 'list'; rr(); } } };
  APP.dropzone($('#dz', el), '.ifc', async files => { if (S.demo) { S.demo = false; S.models = []; } await ingestIfc(files, rr); });
  const dm = $('#demo', el); if (dm) dm.onclick = () => { S.demo = true; S.models = []; dirty(); rr(); };
};

const idLink = id => `<a href="#" data-go="${id}" class="mono"><b>${id}</b></a>`;
const VIEWS = {};
VIEWS.over = (T, res, { rr }) => {
  const ck = checklist(res); const fl = Object.values(res.flags).sort((a, b) => ['STOPP', 'VARNING', 'INFO'].indexOf(a.lvl) - ['STOPP', 'VARNING', 'INFO'].indexOf(b.lvl));
  const canKonstr = ck.slice(0, 7).every(c => c[2].ok), canProd = !!S.appr.konstr && ck.slice(0, 8).every(c => c[2].ok);
  T.innerHTML = `<div class="card" style="margin-bottom:14px"><div class="row" style="justify-content:space-between;gap:12px"><div><h3>${S.lage === 'produktion' ? 'Produktionsläge' : 'Kalkylläge'}</h3><div class="small mute">${S.lage === 'produktion' ? 'Kräver godkänd leveranskontroll före frisläppning till Knappens.' : 'Godtar modeller från designskedet. Antal, artiklar och kostnad visas med markerad osäkerhet.'}</div></div>
    <div class="row" role="group" aria-label="Läge"><button id="mKalk" class="${S.lage !== 'produktion' ? 'pri' : ''}">Kalkylläge</button><button id="mProd" class="${S.lage === 'produktion' ? 'pri' : ''}">Produktionsläge</button></div></div>
    <table style="margin-top:10px"><tbody>${res.lev.map(l => `<tr><td>${l.ok ? tag('t-ok', 'OK') : tag(S.lage === 'produktion' ? 't-bad' : 't-warn', S.lage === 'produktion' ? 'Stopp' : 'Osäkerhet')}</td><td><b>${esc(l.k)}</b></td><td class="small mute">${esc(l.txt)}</td></tr>`).join('')}</tbody></table></div>
  <div class="grid g2"><div class="card"><h3>Väg till produktion</h3><p class="small mute">Varje steg visar vad som saknas och vem som verifierar. Frisläppta hangers låses mot nya IFC-versioner.</p>
   <table><tbody>${ck.map((c, i) => `<tr><td>${c[2].ok ? tag('t-ok', 'Klar') : tag(i < 6 ? 't-warn' : 't-info', 'Saknas')}</td><td><b>${i + 1}. ${esc(c[0])}</b><div class="small mute">${esc(c[2].txt)}</div></td><td class="small">${esc(c[1])}</td></tr>`).join('')}</tbody></table>
   <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap"><input id="who" placeholder="Ditt namn" value="${esc(APP.load('shUser', ''))}" style="max-width:180px">
    <button id="bKonstr">${S.appr.konstr ? 'Återkalla konstruktionsgodkännande' : 'Godkänn konstruktion'}</button><button class="pri" id="bProd">${S.appr.prod ? 'Återkalla frisläppning' : 'Godkänn produktion'}</button></div><div id="ckMsg"></div></div>
   <div class="card"><h3>Flaggor grupperade efter orsak</h3>${fl.length ? fl.map(f => `<details class="${f.lvl === 'STOPP' ? 'flag' : f.lvl === 'VARNING' ? 'note' : 'ok'}" style="margin:8px 0"><summary>${lvlTag(f.lvl)} <b>${f.k} – ${esc(f.title)}</b> ${f.ids.length ? '· ' + f.ids.length + ' hangers' : ''}${f.extra.length ? ' · ' + esc(f.extra.slice(0, 3).join(', ')) + (f.extra.length > 3 ? ' …' : '') : ''}</summary>
     <div class="small" style="margin-top:6px">${esc(f.text)}</div><div class="small"><b>Åtgärd:</b> ${esc(f.action)}</div>${f.ids.length ? `<div class="small" style="margin-top:6px;line-height:1.9">${f.ids.slice(0, 60).map(idLink).join(' ')}${f.ids.length > 60 ? ' … +' + (f.ids.length - 60) : ''}</div>` : ''}</details>`).join('') : '<div class="ok">Inga flaggor.</div>'}
    ${res.skipped.map(s => `<div class="small mute">${esc(s)}</div>`).join('')}</div></div>`;
  $('#mKalk', T).onclick = () => { S.lage = 'kalkyl'; APP.save('shLage', S.lage); logg('Kalkylläge'); rr(); };
  $('#mProd', T).onclick = () => { S.lage = 'produktion'; APP.save('shLage', S.lage); logg('Produktionsläge'); rr(); };
  const who = () => { const n = $('#who', T).value.trim(); if (n) APP.save('shUser', n); return n; }; const now = () => new Date().toISOString().slice(0, 10);
  const miss = (n) => ck.slice(0, n).filter(c => !c[2].ok).map(c => `<li>${esc(c[0])} – ${esc(c[2].txt)} <span class="mute">(${esc(c[1])})</span></li>`).join('');
  $('#bKonstr', T).onclick = () => { if (S.appr.konstr) { delete S.appr.konstr; delete S.appr.prod; logg('Konstruktionsgodkännande återkallat'); saveAll(); rr(); return; } const n = who(); if (!n) { APP.toast('Ange ditt namn'); return; }
    if (!canKonstr) { $('#ckMsg', T).innerHTML = `<div class="flag small"><b>Kan inte godkännas än. Saknas:</b><ul>${miss(7)}</ul></div>`; return; }
    S.appr.konstr = { who: n, at: now() }; logg('Konstruktion godkänd av ' + n); saveAll(); rr(); };
  $('#bProd', T).onclick = () => { if (S.appr.prod) { delete S.appr.prod; logg('Frisläppning återkallad'); saveAll(); rr(); return; } const n = who(); if (!n) { APP.toast('Ange ditt namn'); return; }
    if (!canProd) { $('#ckMsg', T).innerHTML = `<div class="flag small"><b>Produktionen är spärrad. Saknas:</b><ul>${miss(8)}</ul></div>`; return; }
    S.appr.prod = { who: n, at: now() }; saveVersion(res, true, n); logg('Frisläppt till produktion av ' + n + ' (' + res.hangers.filter(h => !h.bort).length + ' hangers låsta)'); saveAll(); rr(); };
};

VIEWS.list = (T, res, { hs, rr }) => {
  const pg = S.pg || 0, N = 300; const rows = hs.slice(pg * N, pg * N + N);
  T.innerHTML = `<div class="row" style="justify-content:space-between"><span class="small mute">${hs.length} hangers i urvalet. Klicka på ett ID för att isolera hangern.</span><label class="small"><input type="checkbox" id="onlyShared" ${S.onlyShared ? 'checked' : ''}> Visa delade hangers</label></div>
  <div class="card scroll" style="padding:0;margin-top:8px;max-height:620px"><table class="stack"><thead><tr><th>ID</th><th>Gata</th><th>System</th><th class="n">Takjärn</th><th>Pendlar (mm) · hål</th><th>UK-källa</th><th>Pall</th><th>Flaggor</th></tr></thead><tbody>
  ${rows.filter(h => !S.onlyShared || h.delad).map(h => `<tr><td>${idLink(h.id)}${h.extra ? ' <span class="small mute">extra</span>' : ''}</td><td class="small">${h.gata}</td><td>${h.sys.map(s => `<span class="tag" style="background:${famC(famOf(s))}22;color:${famC(famOf(s))}">${esc(s)}</span>`).join(' ')}${h.delad ? ' ' + tag('t-info', 'delad') : ''}</td>
   <td class="n">${h.L} mm</td><td class="small mono">${h.rr.map(r => (r.bort ? '<s>' : '') + r.sys + ' Ø' + r.od + ': ' + (r.pend ?? '–') + ' · h' + r.hole + (r.bort ? '</s>' : '')).join('<br>')}</td><td class="small">${esc(h.ukSrc)}</td><td class="small">${h.pall || ''}${h.pallPos ? ':' + h.pallPos : ''}</td><td>${h.flags.map(k => `<span class="tag ${CODES[k][0] === 'STOPP' ? 't-bad' : CODES[k][0] === 'VARNING' ? 't-warn' : 't-info'}" title="${esc(CODES[k][1] + ' – ' + CODES[k][3])}">${k} ${esc(CODES[k][1])}</span>`).join(' ')}</td></tr>`).join('')}</tbody></table></div>
  ${hs.length > N ? `<div class="row" style="margin-top:8px"><button id="pPrev" ${pg ? '' : 'disabled'}>Föregående</button><span class="small">Sida ${pg + 1} av ${Math.ceil(hs.length / N)}</span><button id="pNext" ${(pg + 1) * N < hs.length ? '' : 'disabled'}>Nästa</button></div>` : ''}`;
  $('#onlyShared', T).onchange = e => { S.onlyShared = e.target.checked; rr(); };
  const pp = $('#pPrev', T), pn = $('#pNext', T); if (pp) pp.onclick = () => { S.pg = pg - 1; rr(); }; if (pn) pn.onclick = () => { S.pg = pg + 1; rr(); };
};

function hangerSvg(h) {
  const P = S.par; const rr = h.rr; const maxP = Math.max(100, ...rr.map(r => (r.pend || 150) + r.bygg + r.od)); const W = 640, Hh = 360;
  const sc = Math.min((W - 80) / h.L, (Hh - 90) / (maxP + P.takjarnH + 60)); const X = o => 40 + (o - h.start) * sc; const yUK = 40, yTj = yUK + P.takjarnH * sc;
  let s = `<svg viewBox="0 0 ${W} ${Hh}" style="width:100%;max-width:760px;background:var(--card)" font-family="Inter,system-ui" font-size="11">`;
  s += `<rect x="10" y="10" width="${W - 20}" height="${yUK - 10}" fill="#9aa3ab" opacity=".35"/><text x="14" y="24" fill="currentColor">UK ${h.uk != null ? nf0.format(h.uk) : 'saknas'} · ${esc(h.ukSrc)}</text>`;
  s += `<rect x="${X(h.start)}" y="${yUK}" width="${h.L * sc}" height="${P.takjarnH * sc}" fill="${PART.takjarn}"/><text x="${X(h.start)}" y="${yUK - 4}" fill="${PART.takjarn}" font-weight="600">Takjärn ${h.L} mm</text>`;
  const last = Math.floor((h.L - 2 * P.hal0) / P.delning) + 1; for (let n = 1; n <= last; n++) { const x = X(h.start + P.hal0 + (n - 1) * P.delning); s += `<circle cx="${x}" cy="${yUK + P.takjarnH * sc / 2}" r="${Math.max(1.2, 5.5 * sc)}" fill="var(--card)"/>`; if (n === 1 || n % 4 === 0 || rr.some(r => r.hole === n)) s += `<text x="${x}" y="${yTj + 13}" text-anchor="middle" fill="var(--mute)" font-size="9">${n}</text>`; }
  h.infHal.forEach(n => { const x = X(h.start + P.hal0 + (n - 1) * P.delning); s += `<rect x="${x - 3}" y="${yUK - 14}" width="6" height="${14 + P.takjarnH * sc}" fill="${PART.inf}"/>`; });
  rr.forEach((r, i) => { const x = X(r.o); const pl = (r.pend != null ? Math.max(20, r.pend) : 150) * sc; const yb = yTj + pl; const rad = Math.max(5, r.od / 2 * sc); const op = r.bort ? .25 : visSys(r.sys) ? 1 : .3;
    s += `<g opacity="${op}"><rect x="${x - 4}" y="${yTj}" width="8" height="5" fill="${PART.nit}"/><line x1="${x}" y1="${yTj + 5}" x2="${x}" y2="${yb}" stroke="${PART.pendel}" stroke-width="2.5"/>
     <circle cx="${x}" cy="${yb + rad + 3}" r="${rad + 3}" fill="none" stroke="${PART.klammer}" stroke-width="3"/><circle cx="${x}" cy="${yb + rad + 3}" r="${rad}" fill="${famC(r.fam)}"/>
     <text x="${x + 6}" y="${yTj + pl / 2}" fill="${PART.pendel}">${r.pend ?? '–'} mm</text><text x="${x}" y="${yb + 2 * rad + 20}" text-anchor="middle" fill="currentColor">${esc(r.sys)} Ø${r.od}</text><text x="${x}" y="${yb + 2 * rad + 32}" text-anchor="middle" fill="var(--mute)" font-size="10">hål ${r.hole}${r.holeDev ? ' (' + (r.holeDev > 0 ? '+' : '') + r.holeDev + ')' : ''}</text></g>`;
    if (i) { const x0 = X(rr[i - 1].o); s += `<line x1="${x0}" y1="${Hh - 14}" x2="${x}" y2="${Hh - 14}" stroke="var(--mute)"/><text x="${(x0 + x) / 2}" y="${Hh - 18}" text-anchor="middle" fill="var(--mute)" font-size="10">c/c ${Math.round(r.o - rr[i - 1].o)}</text>`; } });
  return s + '</svg>';
}
VIEWS.hanger = (T, res, { rr, go }) => {
  const h = res.hangers.find(x => x.id === S.sel); if (!h) { T.innerHTML = '<div class="note">Välj en hanger i listan, planvyn eller sök på ID (format Plan-Stråk-Löpnummer, t.ex. 17-S02-014).</div>'; return; }
  const same = res.hangers.filter(x => x.strakKey === h.strakKey); const i = same.indexOf(h);
  T.innerHTML = `<div class="row" style="justify-content:space-between"><h3 style="margin:0">Hanger ${h.id} ${h.delad ? tag('t-info', 'delad: ' + h.sys.join(' + ')) : ''} ${h.bort ? tag('t-bad', 'bortvald') : ''}</h3>
   <div class="row"><button id="prev" ${i > 0 ? '' : 'disabled'}>← ${i > 0 ? same[i - 1].id : ''}</button><button id="next" ${i < same.length - 1 ? '' : 'disabled'}>${i < same.length - 1 ? same[i + 1].id : ''} →</button><button id="toPlan">Visa i plan</button></div></div>
  <div class="grid g2" style="margin-top:10px"><div class="card fig">${hangerSvg(h)}
   <div class="row small" style="gap:14px;margin-top:6px">${Object.entries({ takjarn: 'Takjärn', inf: 'Takinfästning', nit: 'Nitmutter M8', pendel: 'Pendel M8', klammer: 'Klammer/svep' }).map(([k, l]) => `<span><i style="display:inline-block;width:12px;height:12px;background:${PART[k]};vertical-align:-2px"></i> ${l}</span>`).join('')}</div></div>
   <div class="card"><table><tbody><tr><td>Plan / stråk / gata</td><td>${esc(h.planNamn)} · ${h.strak} · gata ${h.gata}${h.extra ? ' (extra enkel hanger för klenare rör)' : ''}</td></tr>
    <tr><td>Takjärn</td><td>Novipro U 30×30×3, kaplängd <b>${h.L} mm</b> (${h.L / P_().modul} moduler), ${h.nInf} takinfästning${h.nInf > 1 ? 'ar' : ''} i hål ${h.infHal.join(', ')}</td></tr>
    <tr><td>Underkant bjälklag</td><td>${h.uk != null ? nf0.format(h.uk) + ' mm' : '<b>saknas</b>'} – ${esc(h.ukSrc)}${h.ukDev != null ? ' · avvikelse ' + h.ukDev + ' mm' : ''}</td></tr>
    <tr><td>Bjälklag</td><td>${h.slab ? esc(h.slab.name || h.slab.t) : '–'}${h.flags.includes('V19') ? ' · HD/F: undvik spännlinor' : ''}</td></tr>${h.hinder ? `<tr><td>Hinder (fri väg)</td><td>${h.hinder.map(esc).join(', ')}</td></tr>` : ''}
    <tr><td>Last</td><td>${nf1.format(h.kg)} kg på takjärnet</td></tr><tr><td>Pall</td><td>${h.pall || '–'} position ${h.pallPos || '–'}</td></tr>
    <tr><td>Koordinat</td><td class="mono">X ${nf0.format(h.x)} · Y ${nf0.format(h.y)}</td></tr></tbody></table>
    <h4>Pendlar och klammer</h4><table><thead><tr><th>Rör</th><th class="n">Pendel</th><th>Hål</th><th>Svep</th><th></th></tr></thead><tbody>${h.rr.map(r => `<tr${r.bort ? ' class="sub"' : ''}><td>${esc(r.sys)} ${esc(r.mat)} Ø${r.od}${r.ins ? ' · isolering ' + r.ins + ' mm' : ''}${visSys(r.sys) ? '' : ' <span class="tag t-info">släckt</span>'}<div class="small mute mono">${esc(r.guid || '')}</div></td><td class="n">${r.pend ?? '–'} mm${r.annan ? ' ' + tag('t-warn', 'annan lösning') : ''}</td><td>${r.hole}</td>
     <td><select data-sv="${esc(r.sys)}">${Object.entries(SVEPNAMN).map(([k, l]) => `<option value="${k}" ${r.svep === k ? 'selected' : ''}>${l}</option>`).join('')}</select><div class="small mute">${esc(r.art)} · bygghöjd ${r.bygg} mm</div></td><td class="small">${r.bort ? 'bortvald' : ''}</td></tr>`).join('')}</tbody></table>
    <div class="row small" style="margin-top:6px">Svepändring gäller <select id="svScope"><option value="h">bara denna hanger</option><option value="s">hela stråket ${h.strakKey}</option></select></div>
    ${h.flags.map(k => `<div class="${CODES[k][0] === 'STOPP' ? 'flag' : CODES[k][0] === 'VARNING' ? 'note' : 'ok'} small"><b>${k} ${esc(CODES[k][1])}</b> – ${esc(CODES[k][3])}</div>`).join('')}</div></div>`;
  $('#prev', T).onclick = () => go(same[i - 1].id); $('#next', T).onclick = () => go(same[i + 1].id); $('#toPlan', T).onclick = () => { S.filt.plan = h.plan; S.view = 'plan'; S.zoomTo = h.id; rr(); };
  T.querySelectorAll('[data-sv]').forEach(sel => sel.onchange = () => { S.ex = S.ex || {}; const k = ($('#svScope', T).value === 's' ? h.strakKey : h.id) + '|' + sel.dataset.sv; S.ex[k] = sel.value; APP.save('shEx', S.ex); logg('Svep ' + sel.dataset.sv + ' → ' + SVEPNAMN[sel.value] + ' (' + k.split('|')[0] + ')'); dirty(); rr(); });
};
const P_ = () => S.par;

// Väggar och pelare (A- och K-modellen) som skär våningen där rören hänger: från 4,5 m under det lägsta röret
// till strax över det högsta. Bara det som ligger inom rörens utbredning ritas.
function archUnder(pipes, box) {
  const arch = S.models.flatMap(m => m.arch || []); if (!arch.length || !pipes.length) return [];
  let zl = 1e18, zh = -1e18; pipes.forEach(p => { zl = Math.min(zl, p.p0[2], p.p1[2]); zh = Math.max(zh, p.p0[2], p.p1[2]); });
  return arch.filter(e => e.bb[5] > zl - 4500 && e.bb[2] < zh + 300 && e.bb[3] > box[0] && e.bb[0] < box[2] && e.bb[4] > box[1] && e.bb[1] < box[3]).slice(0, 6000);
}
function planSvg(res, plan, opt = {}) {
  const hs = res.hangers.filter(h => h.plan === plan && (opt.list ? opt.list.includes(h) : true)); const pipes = res.strak.filter(s => s.plan === plan).flatMap(s => s.pipes).filter(p => visSys(p.sys) && (!S.filt.sys || p.sys === S.filt.sys || opt.allSys));
  const grid = S.models.flatMap(m => m.grid || []); const bg = opt.bg;
  let x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18; pipes.forEach(p => [p.p0, p.p1].forEach(q => { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }));
  if (x0 > x1) return '<div class="note">Inga rör i urvalet på planen.</div>';
  const tf = bg ? (x, y) => bg.tf(x, y) : (x, y) => [x, -y]; const pad = 1500;
  let vb; if (bg) vb = [0, 0, bg.w, bg.h]; else vb = [x0 - pad, -y1 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad];
  if (opt.focus) { const [fx, fy] = tf(opt.focus.x, opt.focus.y); const span = bg ? bg.w / 5 : 9000; vb = [fx - span / 2, fy - span * 0.35, span, span * 0.7]; }
  const k = bg ? bg.scale : 1; const lw = Math.max(vb[2], vb[3]) / 700;
  let s = `<svg viewBox="${vb.join(' ')}" style="width:100%;height:${opt.h || 520}px;background:var(--card);touch-action:manipulation" font-family="Inter,system-ui">`;
  if (bg) s += `<image href="${bg.url}" x="0" y="0" width="${bg.w}" height="${bg.h}"/>`;
  // Utan planblad: väggar och pelare ur modellerna på samma våning som rören, så att montören ser rummen.
  if (!bg) archUnder(pipes, [x0 - pad, y0 - pad, x1 + pad, y1 + pad]).forEach(e => {
    if (e.foot && e.foot.length > 2) s += `<path d="M${e.foot.map(q => tf(q[0], q[1]).join(' ')).join('L')}Z" fill="#c4cad0" fill-opacity=".55" stroke="#8a939b" stroke-width="${lw * .5}"/>`;
    else { const a = tf(e.bb[0], e.bb[4]); s += `<rect x="${a[0]}" y="${a[1]}" width="${e.bb[3] - e.bb[0]}" height="${e.bb[4] - e.bb[1]}" fill="#c4cad0" fill-opacity=".55" stroke="#8a939b" stroke-width="${lw * .5}"/>`; } });
  if (!bg) grid.forEach(g => { const a = tf(g.a[0], g.a[1]), b = tf(g.b[0], g.b[1]); s += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#9aa3ab" stroke-dasharray="${lw * 6} ${lw * 3}" stroke-width="${lw * .7}"/><circle cx="${a[0]}" cy="${a[1]}" r="${lw * 9}" fill="var(--card)" stroke="#9aa3ab" stroke-width="${lw}"/><text x="${a[0]}" y="${a[1] + lw * 4}" font-size="${lw * 11}" text-anchor="middle" fill="var(--mute)">${esc(g.tag)}</text>`; });
  pipes.forEach(p => { const a = tf(p.p0[0], p.p0[1]), b = tf(p.p1[0], p.p1[1]); s += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${famC(p.fam)}" stroke-width="${bg ? lw * 1.2 : Math.max(lw * 1.5, p.od * k)}" opacity="${bg ? .9 : .55}"/>`; });
  hs.forEach(h => { if (!h.rr.some(r => visSys(r.sys))) return; const a = tf(h.u[0] * h.t + h.n[0] * h.start, h.u[1] * h.t + h.n[1] * h.start), b = tf(h.u[0] * h.t + h.n[0] * (h.start + h.L), h.u[1] * h.t + h.n[1] * (h.start + h.L));
    const m = S.mont[h.id]; const col = opt.mont ? (m && m.klar ? '#1e9e5a' : m && m.avv && m.avv.length ? '#e8251a' : '#1a1f24') : h.flags.some(f => CODES[f][0] !== 'INFO') ? '#e8251a' : h.delad ? '#7b3fb6' : PART.takjarn;
    const sel = h.id === (opt.cur || S.sel); s += `<line data-h="${h.id}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${sel ? '#ffd400' : col}" stroke-width="${lw * (sel ? 7 : 3.5)}" style="cursor:pointer"><title>${h.id}</title></line>`;
    if (sel || opt.labels) { const c = tf(h.x, h.y); s += `<text x="${c[0] + lw * 8}" y="${c[1] - lw * 8}" font-size="${lw * (sel ? 16 : 9)}" font-weight="700" fill="${sel ? '#b38f00' : 'currentColor'}" paint-order="stroke" stroke="var(--card)" stroke-width="${lw * 3}">${h.id}</text>`; } });
  return s + '</svg>';
}
VIEWS['3d'] = (T, res, ctx) => APP.hangers3d(T, res, Object.assign({ S, visSys, CODES }, ctx));
VIEWS.plan = (T, res, { rr, go }) => {
  const plan = S.filt.plan || (res.plans[0] || {}).plan; const list = filtered(res);
  const f = S.zoomTo ? res.hangers.find(h => h.id === S.zoomTo) : null; S.zoomTo = null;
  T.innerHTML = `<div class="row small" style="gap:14px;flex-wrap:wrap">${Object.entries(FAMC).map(([k, c]) => `<span><i style="display:inline-block;width:14px;height:4px;background:${c};vertical-align:3px"></i> ${k}</span>`).join('')}<span><i style="display:inline-block;width:14px;height:4px;background:${PART.takjarn};vertical-align:3px"></i> hanger</span><span><i style="display:inline-block;width:14px;height:4px;background:#7b3fb6;vertical-align:3px"></i> delad</span><span><i style="display:inline-block;width:14px;height:4px;background:#e8251a;vertical-align:3px"></i> flaggad</span><label><input type="checkbox" id="lbl" ${S.lbl ? 'checked' : ''}> visa ID</label></div>
  <div class="card fig" style="margin-top:8px;padding:6px">${planSvg(res, plan, { list, focus: f, labels: S.lbl })}</div><p class="small mute">Plan ${esc(plan)} · klicka på en hanger för att isolera den. Släckta system (System-fliken) visas inte; omfattningen styr export.</p>`;
  $('#lbl', T).onchange = e => { S.lbl = e.target.checked; rr(); };
  T.querySelectorAll('[data-h]').forEach(l => l.onclick = () => go(l.dataset.h));
};

VIEWS.sys = (T, res, { rr }) => {
  const sy = Object.values(res.systems).sort((a, b) => (a.fam || 'ö').localeCompare(b.fam || 'ö') || a.sys.localeCompare(b.sys));
  const urval = APP.load('shUrval', {}); const cur = S.sysSel;
  T.innerHTML = `<div class="row" style="gap:8px;flex-wrap:wrap"><button id="vAll">Visa alla</button><button id="vOnly" ${S.filt.sys ? '' : 'disabled'}>Visa bara ${esc(S.filt.sys || 'valt system')}</button><select id="urv"><option value="">Sparade urval…</option>${Object.keys(urval).map(n => `<option>${esc(n)}</option>`).join('')}</select><input id="urvName" placeholder="Namn på urval" style="max-width:140px"><button id="urvSave">Spara urval</button><span class="small mute">Öga = synlighet (räknas inte om). Omfattning = ingår i offert, kalkyl, order och montage.</span></div>
  <div class="card scroll" style="padding:0;margin-top:8px"><table><thead><tr><th>Syns</th><th>Omfattning</th><th>System</th><th>Familj</th><th class="n">Rör</th><th class="n">Rörmeter</th><th class="n">Hangers (egna/delade)</th><th>Entreprenad</th><th>Etapp</th><th>Svep</th><th class="n">Kostnad</th></tr></thead><tbody>
  ${sy.map(s => { const si = sysInfo(s.sys); const ps = res.perSys[s.sys]; return `<tr><td><input type="checkbox" data-vis="${esc(s.sys)}" ${si.vis ? 'checked' : ''}></td><td><input type="checkbox" data-scope="${esc(s.sys)}" ${si.scope ? 'checked' : ''}></td>
   <td><a href="#" data-sys="${esc(s.sys)}"><b>${esc(s.sys)}</b></a></td><td><select data-fam="${esc(s.sys)}"><option value="">${s.fam && !(S.sys[s.sys] || {}).fam ? 'auto: ' + esc(s.fam) : '(okänd – välj)'}</option>${S.par.familjer.map(f => `<option ${(S.sys[s.sys] || {}).fam === f.fam ? 'selected' : ''}>${esc(f.fam)}</option>`).join('')}</select></td>
   <td class="n">${s.n}</td><td class="n">${nf1.format(s.m)}</td><td class="n">${ps ? ps.ids.size + ' (' + ps.egna.size + '/' + ps.delade.size + ')' : '–'}</td>
   <td><input data-ent="${esc(s.sys)}" value="${esc(si.ent)}" style="width:90px"></td><td><input data-etapp="${esc(s.sys)}" value="${esc(si.etapp)}" style="width:70px"></td>
   <td><select data-svep="${esc(s.sys)}">${Object.entries(SVEPNAMN).map(([k, l]) => `<option value="${k}" ${si.svep === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${s.sugg && s.sugg !== si.svep ? '<div class="small">' + tag('t-info', 'Förslag: ' + SVEPNAMN[s.sugg]) + '</div>' : ''}</td><td class="n">${ps ? kr(ps.kr) : '–'}</td></tr>`; }).join('')}</tbody></table></div>
  <div id="sysCard"></div>`;
  const upd = (sys, k, v) => { S.sys[sys] = Object.assign(S.sys[sys] || {}, { [k]: v }); saveAll(); dirty(); };
  T.querySelectorAll('[data-vis]').forEach(c => c.onchange = () => { upd(c.dataset.vis, 'vis', c.checked); rr(); });
  T.querySelectorAll('[data-scope]').forEach(c => c.onchange = () => { const sys = c.dataset.scope; const before = res.perSys[sys]; upd(sys, 'scope', c.checked); logg((c.checked ? 'Valt in ' : 'Valt bort ') + sys);
    if (!c.checked && before) { const aff = Object.entries(before.med).map(([o, ids]) => o + ': ' + ids.size); APP.toast(aff.length ? 'Påverkar delade hangers – ' + aff.join(', ') : sys + ' bortvalt'); S.sysSel = sys; } rr(); });
  T.querySelectorAll('[data-fam]').forEach(c => c.onchange = () => { upd(c.dataset.fam, 'fam', c.value || undefined); logg('Familj ' + c.dataset.fam + ' → ' + (c.value || 'auto')); rr(); });
  T.querySelectorAll('[data-ent]').forEach(c => c.onchange = () => { upd(c.dataset.ent, 'ent', c.value.trim()); rr(); });
  T.querySelectorAll('[data-etapp]').forEach(c => c.onchange = () => { upd(c.dataset.etapp, 'etapp', c.value.trim()); rr(); });
  T.querySelectorAll('[data-svep]').forEach(c => c.onchange = () => { upd(c.dataset.svep, 'svep', c.value); logg('Svep ' + c.dataset.svep + ' → ' + SVEPNAMN[c.value]); rr(); });
  T.querySelectorAll('[data-sys]').forEach(a => a.onclick = e => { e.preventDefault(); S.sysSel = a.dataset.sys; rr(); });
  $('#vAll', T).onclick = () => { Object.keys(res.systems).forEach(s => upd(s, 'vis', true)); rr(); };
  $('#vOnly', T).onclick = () => { Object.keys(res.systems).forEach(s => upd(s, 'vis', s === S.filt.sys)); rr(); };
  $('#urvSave', T).onclick = () => { const n = $('#urvName', T).value.trim(); if (!n) { APP.toast('Ange ett namn på urvalet'); return; } urval[n] = Object.keys(res.systems).filter(visSys); APP.save('shUrval', urval); rr(); };
  $('#urv', T).onchange = e => { const u = urval[e.target.value]; if (u) { Object.keys(res.systems).forEach(s => upd(s, 'vis', u.includes(s))); rr(); } };
  const ps = cur && res.perSys[cur]; if (cur) { const c = $('#sysCard', T); if (!ps) { c.innerHTML = `<div class="note">${esc(cur)} har inga hangers i omfattningen.</div>`; return; }
    const rng = ids => { const a = [...ids].sort(); return a.length > 1 ? a[0] + ' … ' + a[a.length - 1] : a[0]; }; const where = ids => [...new Set([...ids].map(i => i.split('-').slice(0, 2).join('-')))].slice(0, 4).join(', ');
    c.innerHTML = `<div class="card" style="margin-top:12px"><h3>Sammanställning ${esc(cur)}</h3><div class="grid g2"><table><tbody><tr><td>Hangers totalt</td><td class="n">${ps.ids.size}</td></tr><tr><td>varav egna</td><td class="n">${ps.egna.size}</td></tr><tr><td>varav delade</td><td class="n">${ps.delade.size}</td></tr>
     <tr><td>Takjärn (andel)</td><td class="n">${nf1.format(ps.takjarnM)} m</td></tr><tr><td>Takinfästningar (andel)</td><td class="n">${nf1.format(ps.inf)}</td></tr><tr><td>Pendlar M8</td><td class="n">${ps.nit} st · ${nf1.format(ps.pendM)} m</td></tr><tr><td>Nitmuttrar</td><td class="n">${ps.nit}</td></tr>
     ${Object.entries(ps.klammer).map(([a, n]) => `<tr><td>${esc(a)}</td><td class="n">${n}</td></tr>`).join('')}<tr><td><b>Kostnad material + montage (fördelad)</b></td><td class="n"><b>${kr(ps.kr + ps.min / 60 * S.par.timkostnad)}</b></td></tr></tbody></table>
     <table><thead><tr><th>Delas med</th><th class="n">Antal</th><th>Hanger-ID</th><th>Plan/stråk</th></tr></thead><tbody>${Object.entries(ps.med).map(([o, ids]) => `<tr><td>${esc(o)}</td><td class="n">${ids.size}</td><td class="mono small">${rng(ids)}</td><td class="small">${where(ids)}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">Inga delade hangers</td></tr>'}</tbody></table></div>
     <p class="small mute">Egna delar (pendlar, klammer, svep, nitmutter) belastar systemet fullt ut. Takjärn och infästningar fördelas efter antal rör per system på takjärnet – varje krona hamnar på exakt ett system.</p></div>`; }
};

VIEWS.forslag = (T, res, { rr }) => {
  const F = res.forslag; const byStrak = {}; F.forEach(f => (byStrak[f.strakKey] = byStrak[f.strakKey] || []).push(f));
  const sum = a => a.filter(f => f.beslut !== 'avvisad').reduce((s, f) => s + f.kr, 0), sumM = a => a.filter(f => f.beslut !== 'avvisad').reduce((s, f) => s + f.min, 0);
  T.innerHTML = `<div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><span class="small mute">Rör från olika familjer i samma gata som klarar reglerna (parallella, gemensam sträcka, kvot ≤ ${S.par.maxKvot}:1, samma entreprenad och etapp). <b>Grönt</b> = klart rimligt, <b>gult</b> = nära ett gränsvärde.</span>
    <div class="row"><button id="okGreen">Godkänn alla gröna</button><button id="rejAll">Avvisa alla öppna</button></div></div>
  <div class="grid g4" style="margin:10px 0"><div class="card kpi"><div class="v">${F.length}</div><div class="l">förslag</div></div><div class="card kpi"><div class="v">${kr(sum(F))}</div><div class="l">besparing projekt</div></div><div class="card kpi"><div class="v">${nf0.format(sumM(F))} min</div><div class="l">montagetid</div></div><div class="card kpi"><div class="v">${F.filter(f => f.beslut === 'godkänd').length}</div><div class="l">godkända</div></div></div>
  ${Object.entries(byStrak).map(([sk, a]) => `<div class="card" style="margin-top:10px;padding:0"><div class="row" style="justify-content:space-between;padding:10px 12px"><b>Stråk ${sk}</b><span class="small">${kr(sum(a))} · ${nf0.format(sumM(a))} min <button data-strak="${sk}">Godkänn stråkets gröna</button></span></div>
   <table><thead><tr><th></th><th>Familjer</th><th class="n">Lucka</th><th class="n">Takjärn</th><th class="n">Kvot</th><th class="n">Gemensam</th><th class="n">Hangers</th><th class="n">Material</th><th class="n">Montage</th><th class="n">Besparing</th><th>Beslut</th></tr></thead><tbody>
   ${a.map(f => `<tr><td>${f.farg === 'grön' ? tag('t-ok', 'grön') : tag('t-warn', 'gul')}</td><td>${esc(f.a)} + ${esc(f.b)}</td><td class="n">${f.gap} mm</td><td class="n">${f.width} mm</td><td class="n">${nf1.format(f.kvot)}:1</td><td class="n">${nf1.format(f.Lc / 1000)} m</td><td class="n">${f.Nc}</td><td class="n">${kr(f.mat)}</td><td class="n">${nf0.format(f.min)} min</td><td class="n"><b>${kr(f.kr)}</b></td>
    <td>${f.beslut ? tag(f.beslut === 'godkänd' ? 't-ok' : 't-bad', f.beslut) + ` <span class="small mute">${esc((f.d && f.d.who) || '')}</span> <button data-undo="${esc(f.key)}">Ångra</button>` : `<button data-ok="${esc(f.key)}">Godkänn</button> <button data-rej="${esc(f.key)}">Avvisa</button>`}</td></tr>`).join('')}</tbody></table></div>`).join('') || '<div class="note">Inga förslag – inga familjer ligger i samma gata med kompatibla regler.</div>'}
  <details class="card" style="margin-top:12px"><summary><b>Beslutslogg</b> (${S.log.length})</summary><table><tbody>${S.log.slice().reverse().slice(0, 200).map(l => `<tr><td class="small mono">${esc(l.at)}</td><td class="small">${esc(l.vem)}</td><td class="small">${esc(l.vad)}</td></tr>`).join('')}</tbody></table></details>`;
  const who = APP.load('shUser', '') || 'användare'; const at = () => new Date().toISOString().slice(0, 16).replace('T', ' ');
  const dec = (key, s) => { if (s) { S.dec[key] = { s, who, at: at() }; logg('Förslag ' + key + ' ' + s); } else { delete S.dec[key]; logg('Förslag ' + key + ' ångrat'); } };
  T.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => { dec(b.dataset.ok, 'godkänd'); saveAll(); dirty(); rr(); });
  T.querySelectorAll('[data-rej]').forEach(b => b.onclick = () => { dec(b.dataset.rej, 'avvisad'); saveAll(); dirty(); rr(); });
  T.querySelectorAll('[data-undo]').forEach(b => b.onclick = () => { dec(b.dataset.undo, null); saveAll(); dirty(); rr(); });
  T.querySelectorAll('[data-strak]').forEach(b => b.onclick = () => { F.filter(f => f.strakKey === b.dataset.strak && f.farg === 'grön' && !f.beslut).forEach(f => dec(f.key, 'godkänd')); saveAll(); dirty(); rr(); });
  $('#okGreen', T).onclick = () => { F.filter(f => f.farg === 'grön' && !f.beslut).forEach(f => dec(f.key, 'godkänd')); saveAll(); dirty(); rr(); };
  $('#rejAll', T).onclick = () => { F.filter(f => !f.beslut).forEach(f => dec(f.key, 'avvisad')); saveAll(); dirty(); rr(); };
};

// ---------------- produktion (Knappens) ----------------
const stamp = () => [];
function exportRows(res) { return filtered(res, { allVis: true }).filter(h => !h.bort); }   // exporter följer omfattning + filter, inte synlighet
function kaplistaTakjarn(hs) { return stamp().concat([['ID', 'Pall', 'Position', 'Takjärn art', 'Kaplängd mm', 'Moduler', 'Nitmutter hål (från indexhål)', 'Takinfästning hål', 'Antal pendlar']], hs.map(h => [h.id, h.pall, h.pallPos, 'Novipro U 30x30x3 FFZV (3820185/9807976)', h.L, h.L / S.par.modul, h.rr.filter(r => !r.bort).map(r => r.hole).join(' '), h.infHal.join(' '), h.rr.filter(r => !r.bort).length])); }
function kaplistaPendel(hs) { const out = stamp().concat([['ID', 'Pall', 'Position', 'Hål', 'System', 'Rör GUID', 'Ytterdiameter', 'Pendellängd mm', 'Klammer/svep', 'Svep', 'Flagga']]); hs.forEach(h => h.rr.filter(r => !r.bort).forEach(r => out.push([h.id, h.pall, h.pallPos, r.hole, r.sys, r.guid, r.od, r.pend ?? '', r.art, SVEPNAMN[r.svep], r.annan ? 'ANNAN LÖSNING' : '']))); return out; }
async function labelsPdf(hs, res) {
  const PL = window.PDFLib; if (!PL) { APP.toast('pdf-lib saknas'); return; } const doc = await PL.PDFDocument.create(); const f = await doc.embedFont(PL.StandardFonts.Helvetica), fb = await doc.embedFont(PL.StandardFonts.HelveticaBold);
  const W = (s) => String(s).replace(/[–—]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '?'); const godk = prodGodkand();
  const per = 8; for (let i = 0; i < hs.length; i += per) { const pg = doc.addPage([595, 842]); hs.slice(i, i + per).forEach((h, j) => { const x = 30 + (j % 2) * 275, y = 842 - 40 - Math.floor(j / 2) * 200;
      pg.drawRectangle({ x, y: y - 180, width: 260, height: 180, borderColor: PL.rgb(0, 0, 0), borderWidth: 1 });
      pg.drawText(W(h.id), { x: x + 10, y: y - 34, size: 26, font: fb }); pg.drawText(W('Pall ' + (h.pall || '-') + '  pos ' + (h.pallPos || '-') + '   ' + h.planNamn), { x: x + 10, y: y - 52, size: 10, font: f });
      pg.drawText(W('Takjarn ' + h.L + ' mm  -  nitmutter hal ' + h.rr.filter(r => !r.bort).map(r => r.hole).join(', ')), { x: x + 10, y: y - 70, size: 10, font: fb });
      h.rr.filter(r => !r.bort).slice(0, 6).forEach((r, k) => pg.drawText(W('Hal ' + r.hole + ': ' + r.sys + ' D' + r.od + '  pendel ' + (r.pend ?? '-') + ' mm  ' + SVEPNAMN[r.svep]), { x: x + 10, y: y - 88 - k * 13, size: 9, font: f }));
      pg.drawText(W('Smart Hangers / Dahl Prefab'), { x: x + 10, y: y - 172, size: 7, font: f, color: PL.rgb(.4, .4, .4) });
      }); }
  return doc.save();
}
function daluxIfc(hs) {
  const L = []; let n = 100; const id = () => '#' + (n++); const g = () => { const c = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$'; let s = ''; for (let i = 0; i < 22; i++) s += c[Math.floor(Math.random() * 64)]; return s; };
  const t = s => "'" + String(s).replace(/'/g, "''").replace(/[^\x20-\x7e]/g, '?') + "'";
  L.push("ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');", `FILE_NAME('smarthangers.ifc','${new Date().toISOString().slice(0, 19)}',('Dahl'),('Dahl Prefab'),'Smart Hangers','Smart Hangers','');`, "FILE_SCHEMA(('IFC2X3'));", "ENDSEC;", "DATA;");
  const o = id(); L.push(`${o}=IFCCARTESIANPOINT((0.,0.,0.));`); const ax = id(); L.push(`${ax}=IFCAXIS2PLACEMENT3D(${o},$,$);`); const ctx = id(); L.push(`${ctx}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${ax},$);`);
  const u = id(); L.push(`${u}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`); const ua = id(); L.push(`${ua}=IFCUNITASSIGNMENT((${u}));`); const pr = id(); L.push(`${pr}=IFCPROJECT('${g()}',$,'Smart Hangers',$,$,$,$,(${ctx}),${ua});`);
  const pl0 = id(); L.push(`${pl0}=IFCLOCALPLACEMENT($,${ax});`); const site = id(); L.push(`${site}=IFCSITE('${g()}',$,'Site',$,$,${pl0},$,$,.ELEMENT.,$,$,$,$,$);`); const bld = id(); L.push(`${bld}=IFCBUILDING('${g()}',$,'Byggnad',$,$,${pl0},$,$,.ELEMENT.,$,$,$);`);
  L.push(`${id()}=IFCRELAGGREGATES('${g()}',$,$,$,${pr},(${site}));`, `${id()}=IFCRELAGGREGATES('${g()}',$,$,$,${site},(${bld}));`); const els = [];
  hs.forEach(h => { const p = id(); L.push(`${p}=IFCCARTESIANPOINT((${h.x.toFixed(1)},${h.y.toFixed(1)},${(h.uk ?? h.z).toFixed(1)}));`); const a = id(); L.push(`${a}=IFCAXIS2PLACEMENT3D(${p},$,$);`); const lp = id(); L.push(`${lp}=IFCLOCALPLACEMENT(${pl0},${a});`);
    const e = id(); L.push(`${e}=IFCBUILDINGELEMENTPROXY('${g()}',$,${t(h.id)},${t('Smart Hanger takjarn ' + h.L + ' mm, ' + h.rr.filter(r => !r.bort).map(r => r.sys + ' ' + r.pend).join(', '))},${t('SmartHanger')},${lp},$,${t(h.id)},$);`); els.push(e);
    const v1 = id(); L.push(`${v1}=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL(${t(S.mont[h.id] && S.mont[h.id].klar ? 'Monterad' : 'Ej monterad')}),$);`); const v2 = id(); L.push(`${v2}=IFCPROPERTYSINGLEVALUE('Pall',$,IFCLABEL(${t(h.pall || '')}),$);`); const v3 = id(); L.push(`${v3}=IFCPROPERTYSINGLEVALUE('System',$,IFCLABEL(${t(h.sys.join(' '))}),$);`);
    const ps = id(); L.push(`${ps}=IFCPROPERTYSET('${g()}',$,'SmartHangers',$,(${v1},${v2},${v3}));`); L.push(`${id()}=IFCRELDEFINESBYPROPERTIES('${g()}',$,$,$,(${e}),${ps});`); });
  if (els.length) L.push(`${id()}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${g()}',$,$,$,(${els.join(',')}),${bld});`);
  L.push('ENDSEC;', 'END-ISO-10303-21;'); return L.join('\n');
}
async function perSysPdf(res) {
  const PL = window.PDFLib; const doc = await PL.PDFDocument.create(); const f = await doc.embedFont(PL.StandardFonts.Helvetica), fb = await doc.embedFont(PL.StandardFonts.HelveticaBold); const W = s => String(s).replace(/[–—]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
  let pg = doc.addPage([595, 842]), y = 800; const line = (s, b, sz = 10) => { if (y < 50) { pg = doc.addPage([595, 842]); y = 800; } pg.drawText(W(s), { x: 40, y, size: sz, font: b ? fb : f }); y -= sz + 5; };
  line('Smart Hangers - redovisning per system', true, 15); line('Regelversion ' + S.par.version + (prodGodkand() ? ' - frisläppt till produktion' : '')); y -= 6;
  Object.values(res.perSys).forEach(p => { line(p.sys + '  (' + (((res.systems[p.sys] || {}).fam) || famOf(p.sys) || 'okänd familj') + ')', true, 12); line('Hangers totalt ' + p.ids.size + ', varav egna ' + p.egna.size + ', varav delade ' + p.delade.size);
    Object.entries(p.med).forEach(([o, ids]) => line('  Delas med ' + o + ': ' + ids.size + ' st  ' + [...ids].sort()[0] + ' ... ' + [...ids].sort().slice(-1)[0]));
    line('Takjärn ' + nf1.format(p.takjarnM) + ' m, infästningar ' + nf1.format(p.inf) + ', pendlar ' + p.nit + ' st / ' + nf1.format(p.pendM) + ' m, kostnad ' + kr(p.kr + p.min / 60 * S.par.timkostnad)); y -= 6; });
  return doc.save();
}
VIEWS.prod = (T, res) => {
  const hs = exportRows(res); const pall = {}; hs.forEach(h => (pall[h.pall] = pall[h.pall] || []).push(h));
  T.innerHTML = `}
  <div class="grid g2"><div class="card"><h3>Kaplistor (maskinläsbara, pallordning)</h3><p class="small mute">Per material: takjärn med nitmutterpositioner som hålnummer från indexhålet, och gängstång med pendellängder och klammer. Kaplängd = multipel av ${S.par.modul} mm, första kapet ${S.par.hal0} mm från första runda hålets centrum, kapning med sax.</p>
   <div class="row" style="gap:8px;flex-wrap:wrap"><button id="kT">Takjärn (CSV)</button><button id="kP">Gängstång/pendlar (CSV)</button><button id="lab">Etiketter (PDF)</button><button id="xl">Per system (Excel)</button><button id="sp">Per system (PDF)</button><button id="dx">Dalux / samordning (IFC)</button></div>
   <p class="small mute" style="margin-top:8px">${hs.length} hangers i urval och omfattning · ${Object.keys(pall).length} pallar à max ${S.par.perPall}</p></div>
   <div class="card"><h3>Arbetsordning per hanger</h3><ol class="small"><li>Kapa takjärn (sax) – etikett skrivs ut</li><li>Sätt nitmuttrar M8 i angivna hål (fixtur med indexpinne)</li><li>Kapa pendlar (gängstång M8) i unika längder</li><li>Montera pendlar och klammer – mutterdragare 2 Nm</li><li>Sätt etikett och lägg på pall i plockordning</li></ol><p class="small mute">Kap loggas mot målet med ±1 mm tolerans; utanför toleransen skrivs ingen etikett.</p></div></div>
  <div class="card scroll" style="padding:0;margin-top:12px;max-height:460px"><table><thead><tr><th>Pall</th><th class="n">Hangers</th><th>Första – sista</th><th class="n">Takjärn</th><th class="n">Pendlar</th></tr></thead><tbody>${Object.entries(pall).map(([p, a]) => `<tr><td class="mono">${p}</td><td class="n">${a.length}</td><td class="mono small">${a[0].id} – ${a[a.length - 1].id}</td><td class="n">${nf1.format(a.reduce((s, h) => s + h.L, 0) / 1000)} m</td><td class="n">${a.reduce((s, h) => s + h.rr.filter(r => !r.bort).length, 0)}</td></tr>`).join('')}</tbody></table></div>`;
  const sfx = '';
  $('#kT', T).onclick = () => APP.download('kaplista_takjarn' + sfx + '.csv', APP.csv(kaplistaTakjarn(hs)));
  $('#kP', T).onclick = () => APP.download('kaplista_gangstang' + sfx + '.csv', APP.csv(kaplistaPendel(hs)));
  $('#lab', T).onclick = async () => { const b = await labelsPdf(hs, res); if (b) APP.download('etiketter' + sfx + '.pdf', new Blob([b], { type: 'application/pdf' })); };
  $('#sp', T).onclick = async () => APP.download('smarthangers_per_system' + sfx + '.pdf', new Blob([await perSysPdf(res)], { type: 'application/pdf' }));
  $('#dx', T).onclick = () => APP.download('smarthangers_samordning.ifc', daluxIfc(hs));
  $('#xl', T).onclick = () => { const ps = Object.values(res.perSys); APP.writeBook('smarthangers_per_system' + sfx + '.xlsx', {
    'Per system': stamp().concat([['System', 'Familj', 'Hangers', 'Egna', 'Delade', 'Takjärn m (andel)', 'Infästningar (andel)', 'Pendlar st', 'Pendlar m', 'Kostnad kr']], ps.map(p => [p.sys, ((res.systems[p.sys] || {}).fam) || famOf(p.sys) || '', p.ids.size, p.egna.size, p.delade.size, +p.takjarnM.toFixed(2), +p.inf.toFixed(2), p.nit, +p.pendM.toFixed(2), Math.round(p.kr + p.min / 60 * S.par.timkostnad)])),
    'Delade hangers': [['System', 'Delas med', 'Antal', 'Hanger-ID']].concat(ps.flatMap(p => Object.entries(p.med).map(([o, ids]) => [p.sys, o, ids.size, [...ids].sort().join(' ')]))),
    'Takjärn': kaplistaTakjarn(hs), 'Pendlar': kaplistaPendel(hs) }); };
};

// ---------------- montageläge ----------------
function nearestAxes(x, y) { const g = S.models.flatMap(m => m.grid || []); const out = []; g.forEach(a => { const dx = a.b[0] - a.a[0], dy = a.b[1] - a.a[1], L = Math.hypot(dx, dy) || 1; const d = Math.abs(-dy / L * (x - a.a[0]) + dx / L * (y - a.a[1])); out.push({ tag: a.tag, d, vert: Math.abs(dx) < Math.abs(dy) }); });
  const v = out.filter(a => a.vert).sort((a, b) => a.d - b.d)[0], h = out.filter(a => !a.vert).sort((a, b) => a.d - b.d)[0]; return [v, h].filter(Boolean); }
VIEWS.mont = (T, res, { rr }) => {
  const sk = S.filt.strak || (res.strak[0] || {}).key; const st = res.strak.find(s => s.key === sk); if (!st) { T.innerHTML = '<div class="note">Inget stråk.</div>'; return; }
  const list = filtered(res).filter(h => h.strakKey === sk); const done = list.filter(h => S.mont[h.id] && S.mont[h.id].klar).length;
  const planAll = res.hangers.filter(h => h.plan === st.plan && !h.bort), planDone = planAll.filter(h => S.mont[h.id] && S.mont[h.id].klar).length;
  let cur = list.find(h => h.id === S.mcur) || list.find(h => !(S.mont[h.id] && S.mont[h.id].klar)) || list[0]; S.mcur = cur && cur.id; const i = list.indexOf(cur); const prev = list[i - 1];
  const ax = cur ? nearestAxes(cur.x, cur.y) : []; const m = cur ? S.mont[cur.id] || {} : {};
  T.innerHTML = `<div class="note small">Montageläget visar inga priser. Välj stråk i filtret ovan. Status sparas lokalt i enheten och följer med i export. <b>Montagefil</b> = ett fristående HTML-blad per stråk som öppnas i mobilen utan inloggning och fungerar offline.</div>
  <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><div><b style="font-size:20px">${sk}</b> <span class="small mute">${esc(st.pipes[0].planNamn)}</span></div><div class="row small" style="gap:10px"><span><b>${done} av ${list.length}</b> i stråket</span><span>${planDone} av ${planAll.length} på planet</span>
   <input id="mName" placeholder="Montör" value="${esc(S.montor)}" style="max-width:140px"><button id="mFile">Montagefil (HTML)</button><button id="mStat">Exportera status</button></div></div>
  <div class="grid g2" style="margin-top:8px;grid-template-columns:2fr 1fr"><div class="card fig" style="padding:4px"><div class="row small" style="gap:8px;padding:4px"><label><input type="checkbox" id="mWhole" ${S.mWhole ? 'checked' : ''}> Hela planen</label><button id="pdfBtn">${S.pdfBg ? 'Byt planblad' : 'Lägg till planblad (PDF)'}</button>${S.pdfBg && !S.pdfBg.tf ? '<span class="tag t-warn">Kalibrera: klicka två punkter</span>' : ''}${!S.pdfBg ? (S.models.some(m => (m.arch || []).length) ? '<span class="tag">Planunderlag: väggar och pelare ur modellen</span>' : '<span class="tag t-warn">Ingen A- eller K-modell med väggar – lägg till planblad (PDF) som underlag</span>') : ''}<input type="file" id="pdfIn" accept=".pdf" hidden></div>
    <div id="mPlan">${cur ? planSvg(res, st.plan, { list: res.hangers.filter(h => h.plan === st.plan), mont: true, cur: cur.id, focus: S.mWhole ? null : cur, bg: S.pdfBg && S.pdfBg.tf ? S.pdfBg : null, h: 460 }) : ''}</div>
    ${S.pdfBg && !S.pdfBg.tf ? `<div class="small" style="padding:6px">Klicka på en känd punkt på bladet (t.ex. ett axelkors) och ange dess modellkoordinat. Punkt ${S.pdfBg.pts.length + 1} av 2.${S.pdfBg.pend ? ` <span class="row" style="gap:6px;display:inline-flex">X <input id="calX" type="number" style="width:100px"> Y <input id="calY" type="number" style="width:100px"> <button id="calOk">Spara punkt</button></span>` : ''}${S.models.flatMap(m => m.grid || []).length ? '<div class="mute">Axlar i modellen: ' + S.models.flatMap(m => m.grid || []).slice(0, 12).map(a => esc(a.tag) + ' (' + (Math.abs(a.a[0] - a.b[0]) < 1 ? 'X ' + nf0.format(a.a[0]) : 'Y ' + nf0.format(a.a[1])) + ')').join(', ') + '</div>' : ''}</div><div id="calib" style="position:relative"><img src="${S.pdfBg.url}" id="calImg" style="width:100%;cursor:crosshair">${S.pdfBg.pts.concat(S.pdfBg.pend ? [S.pdfBg.pend] : []).map(p => `<i style="position:absolute;left:${p.px / S.pdfBg.w * 100}%;top:${p.py / S.pdfBg.h * 100}%;width:14px;height:14px;margin:-7px;border:3px solid #e8251a;border-radius:50%"></i>`).join('')}</div>` : ''}
    ${S.pdfBg && S.pdfBg.tf ? `<div class="row small" style="gap:8px;padding:6px">Kontrollager: rören ur IFC ligger tunt ovanpå bladet. <button id="revOk">Rören ligger på ritningens rör</button><button id="revBad">Avviker – stoppa frisläppning</button><button id="recal">Kalibrera om</button></div>` : ''}</div>
   <div class="card">${cur ? `<div style="font:800 34px 'Inter Tight'">${cur.id}</div><div class="small mute">Pall ${cur.pall} · position ${cur.pallPos}</div>
    <table style="margin-top:8px"><tbody>${ax.map(a => `<tr><td>Till axel ${esc(a.tag)}</td><td class="n"><b>${nf0.format(a.d)} mm</b></td></tr>`).join('')}<tr><td>c/c föregående hanger</td><td class="n"><b>${prev ? nf0.format(Math.hypot(cur.x - prev.x, cur.y - prev.y)) + ' mm' : '– (första)'}</b></td></tr>
     <tr><td>Takjärn</td><td class="n">${cur.L} mm</td></tr>${cur.rr.filter(r => !r.bort && visSys(r.sys)).map(r => `<tr><td>${esc(r.sys)} Ø${r.od} · hål ${r.hole}</td><td class="n">pendel ${r.pend ?? '–'} mm</td></tr>`).join('')}
     <tr><td>Laserkontroll</td><td class="small">UK ${cur.uk != null ? nf0.format(cur.uk) : '–'} (mot projektets nolla) – kontroll, ingen inställning</td></tr></tbody></table>
    ${m.klar ? `<div class="ok small">Klar ${esc(m.vem || '')} ${esc(m.at || '')}</div>` : ''}${(m.avv || []).map(a => `<div class="flag small"><b>${esc(a.typ)}</b> ${esc(a.txt)} <span class="mute">${esc(a.at)}</span>${a.foto ? `<br><img src="${a.foto}" style="max-width:160px;margin-top:4px">` : ''}</div>`).join('')}
    <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap"><button class="pri" id="mKlar" style="min-height:56px;flex:1">${m.klar ? 'Ångra klar' : 'Klar → nästa'}</button><button id="mPrev" ${prev ? '' : 'disabled'}>Föregående</button><button id="mNext" ${i < list.length - 1 ? '' : 'disabled'}>Nästa</button></div>
    <details style="margin-top:10px"><summary><b>Avvikelse</b></summary><select id="avTyp"><option>Går inte att montera</option><option>Krock</option><option>Fel mått</option><option>Annat</option></select><textarea id="avTxt" rows="2" style="width:100%;margin-top:6px" placeholder="Kommentar"></textarea><input type="file" id="avFoto" accept="image/*" capture="environment"><button id="avSend" style="margin-top:6px">Skicka till projektledare och Dahl</button></details>` : 'Inga hangers'}</div></div>`;
  const save = () => { APP.save('shMont', S.mont); }; $('#mName', T).onchange = e => { S.montor = e.target.value.trim(); APP.save('shMontor', S.montor); };
  $('#mWhole', T).onchange = e => { S.mWhole = e.target.checked; rr(); };
  T.querySelectorAll('#mPlan [data-h]').forEach(l => l.onclick = () => { S.mcur = l.dataset.h; rr(); });
  if (cur) { $('#mKlar', T).onclick = () => { if (m.klar) { delete S.mont[cur.id].klar; } else { S.mont[cur.id] = Object.assign(S.mont[cur.id] || {}, { klar: true, vem: S.montor || 'montör', at: new Date().toISOString().slice(0, 16).replace('T', ' ') }); const nx = list.slice(i + 1).find(h => !(S.mont[h.id] && S.mont[h.id].klar)); if (nx) S.mcur = nx.id; } save(); rr(); };
    $('#mPrev', T).onclick = () => { S.mcur = prev.id; rr(); }; $('#mNext', T).onclick = () => { S.mcur = list[i + 1].id; rr(); };
    $('#avSend', T).onclick = async () => { const fi = $('#avFoto', T).files[0]; let foto = null; if (fi) foto = await shrink(fi); const a = { typ: $('#avTyp', T).value, txt: $('#avTxt', T).value.trim(), foto, vem: S.montor, at: new Date().toISOString().slice(0, 16).replace('T', ' ') }; S.mont[cur.id] = Object.assign(S.mont[cur.id] || {}, { avv: ((S.mont[cur.id] || {}).avv || []).concat([a]) }); save(); logg('Avvikelse ' + cur.id + ': ' + a.typ + ' ' + a.txt); saveAll(); APP.toast('Avvikelsen sparad och syns för projektledaren'); rr(); }; }
  $('#mStat', T).onclick = () => APP.download('montagestatus_' + sk + '.json', JSON.stringify({ strak: sk, at: new Date().toISOString(), status: Object.fromEntries(list.map(h => [h.id, S.mont[h.id] || {}])) }, null, 1));
  $('#mFile', T).onclick = () => APP.download('montage_' + sk + '.html', montageHtml(res, st, list));
  $('#pdfBtn', T).onclick = () => $('#pdfIn', T).click();
  $('#pdfIn', T).onchange = async e => { const f = e.target.files[0]; if (!f) return; const doc = await APP.openPdf(f); const pg = await doc.getPage(1); const vp = pg.getViewport({ scale: 2 }); const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; S.pdfBg = { url: c.toDataURL('image/jpeg', .85), w: c.width, h: c.height, name: f.name, pts: [] }; rr(); };
  const ci = $('#calImg', T); if (ci) ci.onclick = e => { const r = ci.getBoundingClientRect(); const px = (e.clientX - r.left) / r.width * S.pdfBg.w, py = (e.clientY - r.top) / r.height * S.pdfBg.h; const g = S.models.flatMap(m => m.grid || []);
    S.pdfBg.pend = { px, py }; rr(); };
  const cOk = $('#calOk', T); if (cOk) cOk.onclick = () => { const mx = +$('#calX', T).value, my = +$('#calY', T).value; if (!isFinite(mx) || !isFinite(my) || $('#calX', T).value === '') { APP.toast('Ange X och Y i mm'); return; } const { px, py } = S.pdfBg.pend; S.pdfBg.pend = null;
    S.pdfBg.pts.push({ px, py, mx, my }); if (S.pdfBg.pts.length === 2) { const [a, b] = S.pdfBg.pts; const dm = [b.mx - a.mx, b.my - a.my], dp = [b.px - a.px, b.py - a.py]; const sc = Math.hypot(...dp) / Math.hypot(...dm); const ang = Math.atan2(dp[1], dp[0]) - Math.atan2(-dm[1], dm[0]); const c = Math.cos(ang), s = Math.sin(ang);
      S.pdfBg.scale = sc; S.pdfBg.tf = (x, y) => { const X = (x - a.mx) * sc, Y = -(y - a.my) * sc; return [a.px + c * X - s * Y, a.py + s * X + c * Y]; }; logg('Planblad ' + S.pdfBg.name + ' kalibrerat (2 punkter)'); } rr(); };
  const ro = $('#revOk', T), rb = $('#revBad', T), rc = $('#recal', T); const who = S.montor || APP.load('shUser', '') || 'Knappens';
  if (ro) ro.onclick = () => { S.appr.rev = { ok: true, who, at: new Date().toISOString().slice(0, 10), blad: S.pdfBg.name }; logg('Revisionskontroll OK mot ' + S.pdfBg.name); saveAll(); rr(); };
  if (rb) rb.onclick = () => { S.appr.rev = { ok: false, who, at: new Date().toISOString().slice(0, 10), blad: S.pdfBg.name }; delete S.appr.prod; logg('Revisionskontroll AVVIKER mot ' + S.pdfBg.name + ' – frisläppning stoppad'); saveAll(); rr(); };
  if (rc) rc.onclick = () => { S.pdfBg.tf = null; S.pdfBg.pts = []; rr(); };
};
function shrink(file) { return new Promise(res => { const img = new Image(); img.onload = () => { const k = Math.min(1, 480 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', .7)); }; img.onerror = () => res(null); img.src = URL.createObjectURL(file); }); }
function montageHtml(res, st, list) {
  const data = list.map(h => ({ id: h.id, x: Math.round(h.x), y: Math.round(h.y), a: [h.u[0] * h.t + h.n[0] * h.start, h.u[1] * h.t + h.n[1] * h.start].map(Math.round), b: [h.u[0] * h.t + h.n[0] * (h.start + h.L), h.u[1] * h.t + h.n[1] * (h.start + h.L)].map(Math.round), L: h.L, pall: h.pall, pos: h.pallPos, uk: h.uk, ax: nearestAxes(h.x, h.y).map(a => [a.tag, Math.round(a.d)]), r: h.rr.filter(r => !r.bort).map(r => [r.sys, r.od, r.hole, r.pend]) }));
  const pipes = st.pipes.filter(p => visSys(p.sys)).map(p => [Math.round(p.p0[0]), Math.round(p.p0[1]), Math.round(p.p1[0]), Math.round(p.p1[1]), famC(p.fam)]);
  // planunderlaget (väggar och pelare) följer med som polygoner, så att filen visar rummen även offline
  const planPipes = res.strak.filter(s => s.plan === st.plan).flatMap(s => s.pipes);
  let bx0 = 1e18, by0 = 1e18, bx1 = -1e18, by1 = -1e18; planPipes.forEach(p => [p.p0, p.p1].forEach(q => { bx0 = Math.min(bx0, q[0]); bx1 = Math.max(bx1, q[0]); by0 = Math.min(by0, q[1]); by1 = Math.max(by1, q[1]); }));
  const walls = archUnder(planPipes, [bx0 - 1500, by0 - 1500, bx1 + 1500, by1 + 1500]).map(e => (e.foot && e.foot.length > 2 ? e.foot : [[e.bb[0], e.bb[1]], [e.bb[3], e.bb[1]], [e.bb[3], e.bb[4]], [e.bb[0], e.bb[4]]]).map(q => [Math.round(q[0]), Math.round(q[1])]));
  return `<!DOCTYPE html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Montage ${st.key}</title><style>body{margin:0;font:16px system-ui;background:#f3f5f7;color:#0e1113}header{background:#00182a;color:#fff;padding:12px 16px}h1{margin:0;font-size:20px}svg{width:100%;height:46vh;background:#fff;display:block}.c{padding:12px 16px}.id{font:800 36px system-ui}table{width:100%;border-collapse:collapse}td{padding:6px 0;border-bottom:1px solid #d5dbe0}button{font:600 18px system-ui;min-height:56px;border-radius:10px;border:1px solid #c4ccd2;background:#fff;padding:0 16px}.pri{background:#1e9e5a;color:#fff;border-color:#1e9e5a;flex:1}.row{display:flex;gap:8px;margin-top:12px}.ok{color:#1d6b3a;font-weight:600}</style></head><body>
<header><h1>Smart Hangers · montage ${st.key}</h1><div id="pr"></div></header><svg id="sv"></svg><div class="c"><div class="id" id="id"></div><div id="inf"></div><div class="row"><button id="pv">◀</button><button class="pri" id="kl">Klar → nästa</button><button id="nx">▶</button></div><div class="row"><button id="av" style="flex:1">Avvikelse</button><button id="ex">Exportera status</button></div><p style="font-size:12px;color:#5a646c">Inga priser visas. Status sparas i telefonen och fungerar utan uppkoppling. Exportera status och skicka till projektledaren.</p></div>
<script>const H=${JSON.stringify(data)},P=${JSON.stringify(pipes)},W=${JSON.stringify(walls)},K='sh_${st.key}';let st={};try{st=JSON.parse(localStorage.getItem(K)||'{}')}catch(e){}let i=Math.max(0,H.findIndex(h=>!(st[h.id]&&st[h.id].klar)));
const sv=document.getElementById('sv');function draw(){const h=H[i];const s=9000;let o='<g>';W.forEach(w=>o+='<path d="M'+w.map(q=>q[0]+' '+(-q[1])).join('L')+'Z" fill="#c4cad0" fill-opacity=".55" stroke="#8a939b" stroke-width="12"/>');P.forEach(p=>o+='<line x1="'+p[0]+'" y1="'+(-p[1])+'" x2="'+p[2]+'" y2="'+(-p[3])+'" stroke="'+p[4]+'" stroke-width="40" opacity=".6"/>');H.forEach(g=>o+='<line x1="'+g.a[0]+'" y1="'+(-g.a[1])+'" x2="'+g.b[0]+'" y2="'+(-g.b[1])+'" stroke="'+(g===h?'#ffd400':st[g.id]&&st[g.id].klar?'#1e9e5a':'#1a1f24')+'" stroke-width="'+(g===h?120:60)+'"/>');
o+='<text x="'+(h.x+150)+'" y="'+(-h.y-150)+'" font-size="260" font-weight="800">'+h.id+'</text></g>';sv.setAttribute('viewBox',(h.x-s/2)+' '+(-h.y-s*.35)+' '+s+' '+(s*.7));sv.innerHTML=o;
document.getElementById('id').textContent=h.id;const d=st[h.id]||{};const pv=H[i-1];document.getElementById('inf').innerHTML='<div>Pall '+h.pall+' · pos '+h.pos+'</div><table>'+h.ax.map(a=>'<tr><td>Till axel '+a[0]+'</td><td><b>'+a[1]+' mm</b></td></tr>').join('')+'<tr><td>c/c föregående</td><td><b>'+(pv?Math.round(Math.hypot(h.x-pv.x,h.y-pv.y))+' mm':'–')+'</b></td></tr><tr><td>Takjärn</td><td>'+h.L+' mm</td></tr>'+h.r.map(r=>'<tr><td>'+r[0]+' Ø'+r[1]+' · hål '+r[2]+'</td><td>pendel '+r[3]+' mm</td></tr>').join('')+'</table>'+(d.klar?'<p class="ok">Klar '+(d.at||'')+'</p>':'');
const n=H.filter(g=>st[g.id]&&st[g.id].klar).length;document.getElementById('pr').textContent=n+' av '+H.length+' klara';document.getElementById('kl').textContent=d.klar?'Ångra klar':'Klar → nästa';}
const sav=()=>{try{localStorage.setItem(K,JSON.stringify(st))}catch(e){}};document.getElementById('kl').onclick=()=>{const h=H[i];st[h.id]=st[h.id]||{};if(st[h.id].klar){delete st[h.id].klar}else{st[h.id].klar=true;st[h.id].at=new Date().toISOString().slice(0,16).replace('T',' ');const j=H.findIndex((g,k)=>k>i&&!(st[g.id]&&st[g.id].klar));if(j>=0)i=j;}sav();draw();};
document.getElementById('pv').onclick=()=>{if(i>0)i--;draw()};document.getElementById('nx').onclick=()=>{if(i<H.length-1)i++;draw()};document.getElementById('av').onclick=()=>{const t=prompt('Avvikelse (går inte att montera / krock / fel mått) – kommentar');if(!t)return;const h=H[i];st[h.id]=st[h.id]||{};(st[h.id].avv=st[h.id].avv||[]).push({txt:t,at:new Date().toISOString().slice(0,16)});sav();draw();};
document.getElementById('ex').onclick=()=>{const b=new Blob([JSON.stringify({strak:'${st.key}',status:st})],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='montagestatus_${st.key}.json';a.click();};draw();<\/script></body></html>`;
}

// ---------------- revisioner ----------------
const sigOf = h => JSON.stringify([h.L, h.rr.map(r => [r.guid || r.pid, r.pend, r.hole, r.svep, !!r.bort])]);
const keyOf = h => h.rr.map(r => r.guid || r.pid).sort().join(',') + '@' + Math.round(h.t / 50);
function saveVersion(res, released, who) { const v = { nr: (S.versions.slice(-1)[0] || { nr: 0 }).nr + 1, at: new Date().toISOString().slice(0, 16).replace('T', ' '), who: who || APP.load('shUser', '') || 'användare', released: !!released, files: S.models.map(m => m.name), h: {} };
  res.hangers.filter(h => !h.bort).forEach(h => v.h[keyOf(h)] = { id: h.id, s: sigOf(h), plan: h.plan, strak: h.strakKey, delad: h.delad }); S.versions.push(v); saveAll(); return v; }
function classify(res, v) { const cur = {}; res.hangers.filter(h => !h.bort).forEach(h => cur[keyOf(h)] = h); const out = { oforandrad: [], andrad: [], ny: [], borttagen: [] };
  for (const [k, h] of Object.entries(cur)) { const o = v.h[k]; if (!o) out.ny.push(h.id); else if (o.s === sigOf(h)) out.oforandrad.push(h.id); else out.andrad.push(h.id); }
  for (const [k, o] of Object.entries(v.h)) if (!cur[k]) out.borttagen.push(o.id); return out; }
VIEWS.rev = (T, res, { rr }) => {
  const last = S.versions.slice(-1)[0]; const rel = S.versions.filter(v => v.released).slice(-1)[0]; const c = last ? classify(res, last) : null; const cr = rel ? classify(res, rel) : null;
  const lockHit = cr ? cr.andrad.length + cr.borttagen.length : 0;
  T.innerHTML = `<div class="row" style="gap:8px"><button id="vSave">Spara som ny version</button><span class="small mute">Nya IFC-versioner matchas mot rörens GUID. Frisläppta hangers låses; ändringar i dem kräver bekräftelse och loggas.</span></div>
  ${lockHit ? `<div class="flag"><b>${lockHit} frisläppta hangers påverkas</b> av ändringar sedan version ${rel.nr} (${esc(rel.at)}). Bekräfta för att skapa en ny version. <button id="vConf">Bekräfta ändringar</button></div>` : ''}
  ${c ? `<div class="grid g4" style="margin-top:10px">${[['oforandrad', 'oförändrade', 't-ok'], ['andrad', 'ändrade', 't-warn'], ['ny', 'nya', 't-info'], ['borttagen', 'borttagna', 't-bad']].map(([k, l, t]) => `<div class="card kpi"><div class="v">${c[k].length}</div><div class="l">${tag(t, l)} mot version ${last.nr}</div></div>`).join('')}</div>
   <div class="card" style="margin-top:10px"><h3>Ändringslista</h3>${['andrad', 'ny', 'borttagen'].map(k => c[k].length ? `<div class="small"><b>${k === 'andrad' ? 'Ändrade' : k === 'ny' ? 'Nya' : 'Borttagna'}:</b> ${c[k].slice(0, 80).map(id => res.hangers.find(h => h.id === id) ? idLink(id) : '<span class="mono">' + id + '</span>').join(' ')}${c[k].length > 80 ? ' …' : ''}</div>` : '').join('') || '<div class="ok small">Inga ändringar.</div>'}
   <h4>Påverkan per stråk</h4><table><tbody>${Object.entries([...c.andrad, ...c.ny].reduce((m, id) => { const k = id.split('-').slice(0, 2).join('-'); m[k] = (m[k] || 0) + 1; return m; }, {})).map(([k, n]) => `<tr><td>${k}</td><td class="n">${n}</td><td class="small">${res.hangers.filter(h => h.strakKey === k && h.delad).length} delade hangers i stråket</td></tr>`).join('') || '<tr><td class="mute">–</td></tr>'}</tbody></table></div>` : '<div class="note">Ingen sparad version än – spara en version för att kunna jämföra nästa IFC-leverans.</div>'}
  <div class="card" style="margin-top:10px"><h3>Versioner</h3><table><thead><tr><th>Nr</th><th>Datum</th><th>Av</th><th>Filer</th><th class="n">Hangers</th><th></th></tr></thead><tbody>${S.versions.slice().reverse().map(v => `<tr><td>${v.nr}</td><td class="small">${esc(v.at)}</td><td class="small">${esc(v.who)}</td><td class="small">${esc(v.files.join(', '))}</td><td class="n">${Object.keys(v.h).length}</td><td>${v.released ? tag('t-ok', 'frisläppt – låst') : ''}</td></tr>`).join('')}</tbody></table></div>`;
  $('#vSave', T).onclick = () => { const v = saveVersion(res, false); logg('Version ' + v.nr + ' sparad'); saveAll(); rr(); };
  const vc = $('#vConf', T); if (vc) vc.onclick = () => { const v = saveVersion(res, true); logg('Ändringar i frisläppta hangers bekräftade – version ' + v.nr + ' (' + lockHit + ' hangers)'); saveAll(); rr(); };
};

// ---------------- UK ----------------
VIEWS.uk = (T, res, { rr }) => {
  const rows = res.strak.filter(s => !S.filt.plan || s.plan === S.filt.plan).map(s => { const hs = res.hangers.filter(h => h.strakKey === s.key); const mod = hs.filter(h => h.uk != null && !/manuell|installatör/.test(h.ukSrc)).map(h => h.uk).sort((a, b) => a - b); const aOnly = hs.some(h => h.flags.includes('V14'));
    return { s, hs, model: mod.length ? mod[Math.floor(mod.length / 2)] : null, src: (hs.find(h => h.uk != null) || {}).ukSrc || '', miss: hs.filter(h => h.uk == null).length, aOnly }; });
  T.innerHTML = `<div class="card"><h3>Underkant bjälklag per stråk</h3><p class="small mute">UK hämtas från K/KP genom att söka rakt uppåt från varje rör efter närmaste bärande element (bjälklag, balk, member, proxy) – modellerna kopplas via gemensam nollpunkt, inte via våningsnivåer. Bjälklag i A används aldrig. Saknas K anger installatören betongens UK per stråk; installatörens godkända mått gäller och blir ansvarsgränsen. Alla mått i mm mot A-modellens nolla.</p>
  <div class="scroll"><table><thead><tr><th>Stråk</th><th class="n">Hangers</th><th>Modellens UK (median) · källa</th><th class="n">Saknar UK</th><th>Installatör: UK betong</th><th>Hänghöjd (kontroll)</th><th>Godkänt</th></tr></thead><tbody>
  ${rows.map(r => { const m = S.ukMan[r.s.key] || {}; const dev = m.uk != null && r.model != null ? m.uk - r.model : null; return `<tr><td><b>${r.s.key}</b></td><td class="n">${r.hs.length}</td><td class="small">${r.model != null ? nf0.format(r.model) + ' · ' + esc(r.src) : '<span class="tag t-bad">saknas i K</span>' + (r.aOnly ? ' <span class="small">finns bara i A</span>' : '')}</td><td class="n">${r.miss || ''}</td>
   <td><input type="number" data-uk="${r.s.key}" value="${m.uk ?? ''}" style="width:110px">${dev != null && Math.abs(dev) > S.par.ukTol ? ' ' + tag('t-warn', 'avviker ' + dev + ' mm') : ''}</td><td><input type="number" data-hang="${r.s.key}" value="${m.hang ?? ''}" style="width:100px"></td><td><input type="checkbox" data-ok="${r.s.key}" ${m.godkand ? 'checked' : ''}></td></tr>`; }).join('')}</tbody></table></div></div>
  <div class="card" style="margin-top:10px"><h3>Per plan (reserv om stråket saknar värde)</h3><table><tbody>${res.plans.map(p => `<tr><td>${esc(p.namn)}</td><td><input type="number" data-ukp="${p.plan}" value="${(S.ukMan[p.plan] || {}).uk ?? ''}" style="width:120px"></td><td class="small mute">nivå ${nf0.format(p.elev)}</td></tr>`).join('')}</tbody></table></div>`;
  const set = (k, f, v) => { S.ukMan[k] = Object.assign(S.ukMan[k] || {}, { [f]: v }); saveAll(); dirty(); };
  T.querySelectorAll('[data-uk]').forEach(i => i.onchange = () => { set(i.dataset.uk, 'uk', i.value === '' ? null : +i.value); logg('UK ' + i.dataset.uk + ' = ' + i.value); rr(); });
  T.querySelectorAll('[data-hang]').forEach(i => i.onchange = () => { set(i.dataset.hang, 'hang', i.value === '' ? null : +i.value); rr(); });
  T.querySelectorAll('[data-ok]').forEach(i => i.onchange = () => { set(i.dataset.ok, 'godkand', i.checked ? (APP.load('shUser', '') || 'installatör') + ' ' + new Date().toISOString().slice(0, 10) : null); logg('UK ' + i.dataset.ok + (i.checked ? ' godkänt' : ' ej godkänt')); rr(); });
  T.querySelectorAll('[data-ukp]').forEach(i => i.onchange = () => { set(i.dataset.ukp, 'uk', i.value === '' ? null : +i.value); rr(); });
};

// ---------------- parametrar (Dahl) ----------------
VIEWS.par = (T, res, { rr }) => {
  const P = S.par; const num = [['maxLucka', 'Max lucka inom gata (mm)'], ['maxTakjarn', 'Längsta fasta kapmått takjärn (mm)'], ['vinkel', 'Max vinkelskillnad parallella rör (°)'], ['minGem', 'Minsta gemensamma sträcka (hangeravstånd)'], ['maxKvot', 'Max kvot stödavstånd (x:1)'], ['modul', 'Kapmodul (mm)'], ['hal0', 'Första hålets centrum från kant (mm)'], ['delning', 'Hålpitch runda hål (mm)'], ['kantMarg', 'Marginal utanför yttersta klammer (mm)'], ['takjarnH', 'Bygghöjd takjärn (mm)'], ['pendMin', 'Min pendellängd (mm)'], ['pendMax', 'Max pendellängd (mm)'], ['endDist', 'Max avstånd rörände–hanger (mm)'], ['infMaxAvst', 'Max avstånd takinfästningar (mm)'], ['nitKap', 'Nitmutter utdrag (kg)'], ['takjarnKap', 'Takjärn lastfall (kg)'], ['ukTol', 'UK-tolerans modell–installatör (mm)'], ['schablonInf', 'Schablontid per infästning (min)'], ['timkostnad', 'Timkostnad montör (kr)'], ['perPall', 'Hangers per pall']];
  T.innerHTML = `<div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><div><b>Parameterversion ${esc(P.version)}</b> ${P.verifierad ? tag('t-ok', 'Verifierad ' + P.verifierad) : tag('t-warn', 'Ej verifierad')}</div><div class="row"><input id="ver" placeholder="Tekniskt ansvarig" style="max-width:200px"><button id="pVer">Verifiera version</button><button id="pReset">Återställ startvärden</button></div></div>
  <p class="small mute">Alla gränsvärden ligger här och ändras utan ny programversion. Ändring skapar en ny parameterversion som måste verifieras igen innan produktion. Startvärdena är fiktiva och kalibreras i piloten (Marievik plan 17).</p>
  <div class="grid g2"><div class="card"><h3>Gränsvärden</h3><table><tbody>${num.map(([k, l]) => `<tr><td>${l}</td><td><input type="number" step="any" data-p="${k}" value="${P[k]}" style="width:110px"></td></tr>`).join('')}</tbody></table>
    <h4>Priser (kr, fiktiva)</h4><table><tbody>${Object.entries({ takjarn: 'Takjärn per m', inf: 'Takinfästning st', nit: 'Nitmutter M8 st', pendel: 'Gängstång M8 per m', trad: 'Gummiklammer st', kyl: 'Kylsvep st', isol: 'Isolersvep st' }).map(([k, l]) => `<tr><td>${l}</td><td><input type="number" step="any" data-pr="${k}" value="${P.pris[k]}" style="width:110px"></td></tr>`).join('')}</tbody></table></div>
   <div class="card"><h3>Familjetabell</h3><table><thead><tr><th>Familj</th><th>BSABe</th><th>Prefix</th><th>Samordnas</th></tr></thead><tbody>${P.familjer.map((f, i) => `<tr><td><input data-f="${i}" data-k="fam" value="${esc(f.fam)}" style="width:110px"></td><td><input data-f="${i}" data-k="bsab" value="${esc(f.bsab)}" style="width:50px"></td><td><input data-f="${i}" data-k="prefix" value="${esc(f.prefix)}" style="width:150px"></td><td><input type="checkbox" data-f="${i}" data-k="samordnas" ${f.samordnas ? 'checked' : ''}></td></tr>`).join('')}</tbody></table><button id="fAdd" style="margin-top:6px">Lägg till familj</button>
    <h3 style="margin-top:14px">Stödavstånd (Novipro/tillverkare)</h3><table><thead><tr><th>Material</th><th>Ø från</th><th>Ø till</th><th>m</th></tr></thead><tbody>${P.stod.map((r, i) => `<tr><td>${esc(r.mat)}</td><td>${r.dmin}</td><td>${r.dmax}</td><td><input type="number" step="0.1" data-st="${i}" value="${r.h}" style="width:70px"></td></tr>`).join('')}</tbody></table>
    <h3 style="margin-top:14px">Svepval: ytterdiameter × svep</h3><table><thead><tr><th>Svep</th><th>Ø</th><th>Artikel</th><th>Inlägg</th><th>Bygghöjd</th></tr></thead><tbody>${P.svep.map((r, i) => `<tr><td>${SVEPNAMN[r.svep]}</td><td>${r.odMin}–${r.odMax}</td><td><input data-sv="${i}" data-k="art" value="${esc(r.art)}" style="width:160px"></td><td><input type="number" data-sv="${i}" data-k="inlagg" value="${r.inlagg}" style="width:60px"></td><td><input type="number" data-sv="${i}" data-k="bygg" value="${r.bygg}" style="width:60px"></td></tr>`).join('')}</tbody></table></div></div>`;
  const bump = what => { P.verifierad = null; P.version = 'P' + ((+(/P(\d+)/.exec(P.version) || [0, 1])[1]) + 1) + '-' + new Date().toISOString().slice(0, 10); logg('Parameter ändrad: ' + what + ' → ' + P.version); saveAll(); dirty(); rr(); };
  T.querySelectorAll('[data-p]').forEach(i => i.onchange = () => { P[i.dataset.p] = +i.value; bump(i.dataset.p + ' = ' + i.value); });
  T.querySelectorAll('[data-pr]').forEach(i => i.onchange = () => { P.pris[i.dataset.pr] = +i.value; bump('pris ' + i.dataset.pr); });
  T.querySelectorAll('[data-f]').forEach(i => i.onchange = () => { const f = P.familjer[+i.dataset.f]; f[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value.trim(); bump('familj ' + f.fam); });
  T.querySelectorAll('[data-st]').forEach(i => i.onchange = () => { P.stod[+i.dataset.st].h = +i.value; bump('stödavstånd'); });
  T.querySelectorAll('[data-sv]').forEach(i => i.onchange = () => { const r = P.svep[+i.dataset.sv]; r[i.dataset.k] = i.type === 'number' ? +i.value : i.value; bump('svep ' + r.svep); });
  $('#fAdd', T).onclick = () => { P.familjer.push({ fam: 'Ny familj', bsab: '', prefix: '', samordnas: true }); bump('ny familj'); };
  $('#pVer', T).onclick = () => { const n = $('#ver', T).value.trim(); if (!n) { APP.toast('Ange namn på tekniskt ansvarig'); return; } P.verifierad = n + ' ' + new Date().toISOString().slice(0, 10); logg('Parameterversion ' + P.version + ' verifierad av ' + n); saveAll(); rr(); };
  $('#pReset', T).onclick = e => { if (!e.target.dataset.arm) { e.target.dataset.arm = 1; e.target.textContent = 'Bekräfta återställning'; return; } S.par = clone(PARAM0); logg('Parametrar återställda'); saveAll(); dirty(); rr(); };
};

// ---------------- Dahl Prefab – besparingskalkyl (kalkylen i prefab/besparing.html) ----------------
APP.mods.besparing = { title: 'Besparingskalkyl', render(el) {
  // Antalet upphängningar plockas från senaste körningen i Smart Hangers när det finns. H.last kan vara
  // en körning utan hangers-lista, och då ska kalkylen öppna på sitt eget utgångsvärde i stället för att
  // modulen faller på en filter() mot undefined.
  const hl = H.last && Array.isArray(H.last.hangers) ? H.last.hangers : null;
  const n = hl ? hl.filter(h => !h.bort).length : 0;

  // Sidan ligger i samma mapp som portalen (prefab/besparing.html) och adresseras absolut utifrån var
  // portalen själv ligger. En relativ adress blir fel så snart portalen öppnas utan index.html i vägen:
  // basen blir då /api/motor/ i stället för /api/motor/app/, och ramen hämtar en sida som inte finns.
  const bas = location.pathname.replace(/[^/]*$/, '');
  const url = bas + 'prefab/besparing.html' + (n ? '#n=' + n : '');

  el.innerHTML = `<div id="bkWrap" style="position:relative">
    <iframe id="bkF" title="Dahl Prefab – besparingskalkyl" src="${url}"
      style="width:100%;height:calc(100vh - 80px);min-height:620px;border:0;border-radius:12px;background:var(--bg2)"></iframe>
    <div id="bkFel" class="note" hidden style="margin-top:12px"></div></div>`;

  // Går ramen inte att visa ska det synas i portalen, inte bara som en tom yta.
  const f = APP.$('#bkF', el), fel = APP.$('#bkFel', el);
  let laddad = false;
  f.addEventListener('load', () => { laddad = true; });
  setTimeout(() => {
    if (laddad) return;
    fel.hidden = false;
    fel.innerHTML = '<div>Besparingskalkylen kunde inte laddas från <code>' + APP.esc(url) + '</code>. '
      + 'Ladda om sidan, och hör av dig om det står kvar – adressen eller inloggningen till ramen är då fel.</div>';
  }, 6000);
} };
VIEWS.kalk = (T, res, { rr }) => {
  const nH = res.hangers.filter(h => !h.bort).length;
    const top = `<div class="card" style="padding:0;overflow:hidden;margin-bottom:14px"><div class="row" style="justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--line)"><div><b>Dahl Prefab – besparing för kunden</b> <span class="small mute">Dahls kalkyl, förifylld med projektets ${nH} upphängningar</span></div><div class="row" style="gap:8px"><button class="pri" id="hgOffert" title="Smart Hangers-priset läggs in som alternativ under en föreskriven position i en CRM-offert (flödesbildens U2). Kunden väljer det som övriga positioner.">Lägg in i offert som alternativ</button><a class="btn" href="#besparing">Öppna i helsida</a></div></div>
    <iframe title="Dahl Prefab – besparingskalkyl" src="${location.pathname.replace(/[^/]*$/, '')}prefab/besparing.html#n=${nH}" style="width:100%;height:1500px;border:0;display:block;background:var(--bg2)"></iframe></div>
    <h3 style="margin:18px 0 8px">Produktionstid hos Knappens</h3>`;
  const n0 = res.hangers.filter(h => !h.bort).length; const K = Object.assign({ n: n0 || 142, t30: 20, t250: 7.5, mal: 3.5, perPall: 60, pallbyte: 17, order: 15, nOrder: 1, timProd: 520, tradMin: 45, montMin: 12, timMont: S.par.timkostnad, matTrad: 160 }, APP.load('shKalk', {}));
  const b = Math.log(K.t250 / K.t30) / Math.log(250 / 30); const tAt = n => Math.max(K.mal, K.t30 * Math.pow(Math.max(1, n) / 30, b));
  const n = K.n; const tp = tAt(n); const prodMin = n * tp + Math.ceil(n / K.perPall) * K.pallbyte + K.nOrder * K.order;
  const matPre = res.hangers.filter(h => !h.bort).reduce((s, h) => s + h.L / 1000 * S.par.pris.takjarn + h.nInf * S.par.pris.inf + h.rr.filter(r => !r.bort).reduce((t, r) => t + (r.pend || 0) / 1000 * S.par.pris.pendel + S.par.pris.nit + (S.par.pris[r.svep] || 0), 0), 0) * (n0 ? n / n0 : 1) || n * 140;
  const pre = prodMin / 60 * K.timProd + n * K.montMin / 60 * K.timMont + matPre; const trad = n * K.tradMin / 60 * K.timMont + n * K.matTrad; const sav = trad - pre;
  const fs = res.forslag.filter(f => f.beslut === 'godkänd');
  const W = 560, Hh = 220, xs = v => 40 + (v - 30) / (500 - 30) * (W - 60), ys = v => Hh - 30 - v / 22 * (Hh - 50); let path = ''; for (let v = 30; v <= 500; v += 10) path += (v === 30 ? 'M' : 'L') + xs(v).toFixed(1) + ' ' + ys(tAt(v)).toFixed(1);
  const inp = (k, l, st = 'any') => `<tr><td>${l}</td><td><input type="number" step="${st}" data-k="${k}" value="${K[k]}" style="width:100px"></td></tr>`;
  T.innerHTML = top + `<div class="grid g2"><div class="card"><h3>Antaganden</h3><p class="small mute">Startvärden enligt kravspecen (fiktiva, kalibreras med tidsstudie hos Knappens).</p><table><tbody>
   ${inp('n', 'Antal hangers i ordern', 1)}${inp('t30', 'Produktionstid vid 30 st (min/hanger)')}${inp('t250', 'Produktionstid vid 250 st (min/hanger)')}${inp('mal', 'Mål (min/hanger)')}${inp('perPall', 'Hangers per pall', 1)}${inp('pallbyte', 'Pallbyte (min)')}${inp('order', 'Orderhantering (min/order)')}${inp('nOrder', 'Antal order', 1)}${inp('timProd', 'Timkostnad produktion (kr)')}
   ${inp('montMin', 'Montage prefab på bygget (min/hanger)')}${inp('tradMin', 'Traditionellt på bygget (min/hanger)')}${inp('timMont', 'Timkostnad montör (kr)')}${inp('matTrad', 'Material traditionellt (kr/hanger)')}</tbody></table></div>
   <div class="card"><h3>Resultat – ${nf0.format(n)} hangers</h3><table><tbody><tr><td>Produktionstid per hanger</td><td class="n"><b>${nf1.format(tp)} min</b></td></tr><tr><td>Produktion totalt (inkl. ${Math.ceil(n / K.perPall)} pallbyten, order)</td><td class="n">${nf1.format(prodMin / 60)} h</td></tr>
    <tr><td>Material Smart Hangers (ur beräkningen)</td><td class="n">${kr(matPre)}</td></tr><tr><td>Smart Hangers totalt</td><td class="n">${kr(pre)}</td></tr><tr><td>Traditionellt totalt</td><td class="n">${kr(trad)}</td></tr><tr><td><b>Besparing</b></td><td class="n"><b>${kr(sav)}</b> · ${nf0.format(n * (K.tradMin - K.montMin))} min på bygget</td></tr>
    <tr><td>+ godkända förslag mellan familjer</td><td class="n">${kr(fs.reduce((s, f) => s + f.kr, 0))} · ${nf0.format(fs.reduce((s, f) => s + f.min, 0))} min</td></tr></tbody></table>
    <svg viewBox="0 0 ${W} ${Hh}" style="width:100%;margin-top:10px" font-size="11" font-family="Inter"><path d="${path}" fill="none" stroke="#0077c8" stroke-width="2.5"/><line x1="40" x2="${W - 20}" y1="${ys(K.mal)}" y2="${ys(K.mal)}" stroke="#1e9e5a" stroke-dasharray="4 3"/><text x="${W - 22}" y="${ys(K.mal) - 4}" text-anchor="end" fill="#1e9e5a">mål ${K.mal} min</text>
     <circle cx="${xs(Math.min(500, n))}" cy="${ys(tp)}" r="5" fill="#c8102e"/><text x="${xs(Math.min(500, n)) + 8}" y="${ys(tp) - 6}" fill="#c8102e">${nf0.format(n)} st: ${nf1.format(tp)} min</text>
     ${[30, 100, 250, 500].map(v => `<text x="${xs(v)}" y="${Hh - 12}" text-anchor="middle" fill="var(--mute)">${v}</text>`).join('')}${[0, 10, 20].map(v => `<text x="34" y="${ys(v) + 4}" text-anchor="end" fill="var(--mute)">${v}</text>`).join('')}<text x="40" y="14" fill="var(--mute)">min per hanger mot ordervolym</text></svg></div></div>`;
  T.querySelectorAll('[data-k]').forEach(i => i.onchange = () => { K[i.dataset.k] = +i.value; APP.save('shKalk', K); rr(); });
  const ho = APP.$('#hgOffert', T); if (ho) ho.onclick = () => APP.tillOffert({
    beskrivning: 'Smart Hangers, ' + nf0.format(n) + ' prefabricerade upphängningar med ID, monteringsfärdiga från Knappens',
    antal: n, enhet: 'st', pris_sek: pre, fabrikat: 'Knappens Prefab' });
};
}
