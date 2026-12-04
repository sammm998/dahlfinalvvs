/* mod_hangers.js – Prefab-hängare (SmartHangers): IFC → rörstråk → upphängningar, BOM, kontrollrapport.
   Ändrat beteende enligt Sebastians test 26/11: V2 (våningshöjd) blockerar inte längre, felaktig modell
   exkluderas och flaggas, K/KP är primär stödgeometri, manuellt UK används när stödgeometri saknas,
   overifierade regler tillåter testberäkning men spärrar produktionsfrisläppning. */
{
const { esc, nf0, nf1, kr, $ } = APP;
const H = APP.mods.hangers = {};
const S = H.st = { models: [], uk: APP.load('hangUK', {}), rules: APP.load('hangRules', null), view: 'res', demo: true };
const RULES0 = { verifierad: null, version: 'V1-utkast', endDist: 300, maxGrp: 600, tj: 100, rows: [
  { mat: 'Koppar', dmin: 0, dmax: 15, h: 1.2 }, { mat: 'Koppar', dmin: 16, dmax: 22, h: 1.8 }, { mat: 'Koppar', dmin: 23, dmax: 35, h: 2.4 }, { mat: 'Koppar', dmin: 36, dmax: 54, h: 2.7 },
  { mat: 'Stål', dmin: 0, dmax: 22, h: 2.0 }, { mat: 'Stål', dmin: 23, dmax: 42, h: 2.5 }, { mat: 'Stål', dmin: 43, dmax: 76, h: 3.0 }, { mat: 'Stål', dmin: 77, dmax: 200, h: 3.5 },
  { mat: 'Plast', dmin: 0, dmax: 50, h: 0.8 }, { mat: 'Plast', dmin: 51, dmax: 160, h: 1.1 }, { mat: 'Okänt', dmin: 0, dmax: 999, h: 1.5 }] };
if (!S.rules) S.rules = JSON.parse(JSON.stringify(RULES0));

// ---------------- IFC (STEP) ----------------
function kindOf(n, np, ns) {
  if (/(^|[-_ ])A\d?-\d{2}/i.test(n)) return 'A'; if (/(^|[-_ ])KP-\d{2}/i.test(n)) return 'KP'; if (/(^|[-_ ])K-\d{2}/i.test(n)) return 'K';
  if (/(^|[-_ ])(V|VS|W)-\d{2}/i.test(n) || np > 50) return 'VS'; return np ? 'VS' : ns ? 'K' : 'A';
}
function parseIfc(text, name) {
  const E = new Map(); const re = /#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*?)\)\s*;\s*(?=#\d+\s*=|ENDSEC)/g; let m;
  const data = text.slice(text.indexOf('DATA;') + 5);
  while ((m = re.exec(data))) E.set(+m[1], { t: m[2], a: m[3] });
  const hdr = (/FILE_NAME\s*\(([\s\S]*?)\);/.exec(text) || [])[1] || ''; const schema = (/FILE_SCHEMA\s*\(\(\s*'([^']+)'/.exec(text) || [])[1] || '';
  const args = s => { const out = []; let d = 0, cur = '', q = false; for (const ch of s) { if (ch === "'" ) q = !q; if (!q && ch === '(') d++; if (!q && ch === ')') d--; if (!q && d === 0 && ch === ',') { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };
  const A = id => { const e = E.get(id); return e ? (e._a || (e._a = args(e.a))) : []; };
  const ref = s => s && s[0] === '#' ? +s.slice(1) : null;
  const list = s => s && s[0] === '(' ? args(s.slice(1, -1)) : [];
  const str = s => s && s[0] === "'" ? s.slice(1, -1).replace(/\\X2\\([0-9A-F]+)\\X0\\/g, (_, h) => String.fromCharCode(...h.match(/.{4}/g).map(x => parseInt(x, 16)))) : '';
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
  const storeys = []; for (const [id, e] of E) if (e.t === 'IFCBUILDINGSTOREY') { const a = A(id); storeys.push({ id, name: str(a[2]) || str(a[7]), elev: num(a[9]) * unit, z: placement(ref(a[5])).o[2] * unit }); }
  storeys.sort((a, b) => a.elev - b.elev);
  const contain = new Map(); for (const [id, e] of E) if (e.t === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') { const a = A(id); const st = ref(a[5]); list(a[4]).forEach(r => contain.set(ref(r), st)); }
  // geometri: Axis-kurva om den finns, annars extrudering (cirkulär profil)
  function geom(repId, T) {
    const out = []; const rep = A(repId); for (const r of list(rep[2])) { const sr = A(ref(r)); const kind = str(sr[1]); for (const it of list(sr[3])) { const ie = E.get(ref(it)); if (!ie) continue; const ia = A(ref(it));
      if (ie.t === 'IFCPOLYLINE' && kind === 'Axis') { const P = list(ia[0]).map(p => apply(T, pt(ref(p)).concat([0, 0, 0]).slice(0, 3))); out.push({ axis: P }); }
      else if (ie.t === 'IFCEXTRUDEDAREASOLID') { const prof = E.get(ref(ia[0])); const pa = A(ref(ia[0])); let rad = null; if (prof && /CIRCLE/.test(prof.t)) rad = num(pa[3]);
        const P = ref(ia[1]) ? comp(T, ax3(ref(ia[1]))) : T; const d = rot(P, dir(ref(ia[2])) || [0, 0, 1]); const dep = num(ia[3]); const a0 = P.o; out.push({ axis: [a0, [a0[0] + d[0] * dep, a0[1] + d[1] * dep, a0[2] + d[2] * dep]], r: rad }); }
      else if (ie.t === 'IFCMAPPEDITEM') { const map = A(ref(ia[0])); const tgt = E.get(ref(ia[1])); let TT = T; if (tgt) { const ta = A(ref(ia[1])); const o = ref(ta[2]) ? pt(ref(ta[2])) : [0, 0, 0]; TT = comp(T, { o: o.concat([0, 0, 0]).slice(0, 3), x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }); } const sub = A(ref(map[1])); for (const it2 of list(sub[3])) { const e2 = E.get(ref(it2)); if (e2 && e2.t === 'IFCEXTRUDEDAREASOLID') { const a2 = A(ref(it2)); const pa = A(ref(a2[0])); const prof = E.get(ref(a2[0])); const P = ref(a2[1]) ? comp(TT, ax3(ref(a2[1]))) : TT; const d = rot(P, dir(ref(a2[2])) || [0, 0, 1]); const dep = num(a2[3]); out.push({ axis: [P.o, [P.o[0] + d[0] * dep, P.o[1] + d[1] * dep, P.o[2] + d[2] * dep]], r: prof && /CIRCLE/.test(prof.t) ? num(pa[3]) : null }); } } }
    } }
    return out;
  }
  const pipes = []; let pipeCount = 0, noGeom = 0;
  for (const [id, e] of E) {
    if (!/^IFC(PIPESEGMENT|FLOWSEGMENT)$/.test(e.t)) continue; pipeCount++;
    const a = A(id); const nm = str(a[2]); const tn = str(a[4]); const T = placement(ref(a[5]));
    let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T); } catch (er) { g = []; }
    const ax = g.find(x => x.axis && x.axis.length >= 2); if (!ax) { noGeom++; continue; }
    const r = (g.find(x => x.r) || {}).r; const p0 = ax.axis[0].map(v => v * unit), p1 = ax.axis[ax.axis.length - 1].map(v => v * unit);
    const dn = r ? Math.round(r * 2 * unit) : +((/(?:DN|Ø|-)\s?(\d{2,3})\b/.exec(nm + ' ' + tn) || [])[1] || 0) || null;
    const txt = (nm + ' ' + tn).toUpperCase(); const mat = /CU|KOPPAR|COPPER/.test(txt) ? 'Koppar' : /PP|PLAST|PE-|PEX|PVC/.test(txt) ? 'Plast' : /STÅL|STEEL|MAPRESS|MA-?PRESS|C-STÅL|SS/.test(txt) ? 'Stål' : 'Okänt';
    pipes.push({ id, name: nm, p0, p1, dn, mat, storey: contain.get(id) || null, sys: (/^([A-ZÅÄÖ]{1,3}\d{0,3})/.exec(nm) || [])[1] || '' });
  }
  const slabs = []; for (const [id, e] of E) if (e.t === 'IFCSLAB') { const a = A(id); const T = placement(ref(a[5])); let g = []; try { if (ref(a[6])) g = geom(ref(a[6]), T); } catch (er) {} const ex = g.find(x => x.axis); const zs = ex ? [ex.axis[0][2], ex.axis[1][2]] : [T.o[2]]; slabs.push({ bottom: Math.min(...zs) * unit, storey: contain.get(id), typed: !!str(a[8]) }); }
  return { name, schema, hdr: hdr.split(',').slice(0, 6).map(s => s.replace(/'/g, '').trim()), unit, storeys, pipes, pipeCount, noGeom, slabs, kind: kindOf(name, pipes.length, slabs.length) };
}
H.parseIfc = parseIfc;

// ---------------- simulerad testmodell (bygger på värdena i Sebastians test 26/11) ----------------
function demoModels() {
  const ukS = { '09': 3857, '11': 8530, '12': 13204, '13': 17877, '14': 22550 };
  const lv = [['PLAN 09', 0], ['PLAN 11', 4673], ['PLAN 12', 9346], ['PLAN 13', 14019], ['PLAN 14', 18692]];
  const pipes = []; let id = 1;
  lv.forEach(([n, z], i) => {
    const zc = z + 3200; const runs = [{ sys: 'VS1', mat: 'Koppar', dn: 28, y: 0 }, { sys: 'VS1', mat: 'Koppar', dn: 28, y: 90 }, { sys: 'KV1', mat: 'Koppar', dn: 22, y: 200 }, { sys: 'VV1', mat: 'Koppar', dn: 18, y: 290 }, { sys: 'VVC1', mat: 'Koppar', dn: 15, y: 370 }];
    runs.forEach(r => pipes.push({ id: id++, name: r.sys + '-K1-' + r.dn, sys: r.sys, mat: r.mat, dn: r.dn, p0: [0, r.y, zc], p1: [32000, r.y, zc], storey: i + 1 }));
    pipes.push({ id: id++, name: 'S1-P20-110', sys: 'S1', mat: 'Plast', dn: 110, p0: [4000, 1500, zc - 150], p1: [4000, 9000, zc - 150 - 75], storey: i + 1 });
    [6000, 14000, 22000].forEach(x => pipes.push({ id: id++, name: 'VS1-K1-22', sys: 'VS1', mat: 'Koppar', dn: 22, p0: [x, 0, zc], p1: [x, -6500, zc], storey: i + 1 }));
  });
  const vs = { name: '4075-V-50-V-30001.ifc (simulerad testmodell)', schema: 'IFC2X3', hdr: ['BSProLib', 'SITOWISE'], unit: 1, storeys: lv.map(([n, z], i) => ({ id: i + 1, name: n, elev: z })), pipes, pipeCount: pipes.length, noGeom: 0, slabs: [], kind: 'VS', sim: true };
  const A = { name: '4075-A3-40-V-30001.ifc (nivåer ur Sebastians test)', schema: 'IFC2X3', hdr: ['ODA SDAI 24.6'], unit: 1, storeys: lv.map(([n, z], i) => ({ id: i + 1, name: n.replace(' 09', ' 09 M30'), elev: i === 0 ? 1670 : z })), pipes: [], pipeCount: 0, noGeom: 0, slabs: [], kind: 'A', sim: true };
  const K = { name: '4075-K-20-V-300000.ifc (simulerad)', schema: 'IFC2X3', hdr: ['–'], unit: 1, storeys: [], pipes: [], pipeCount: 0, noGeom: 0, slabs: [], kind: 'K', sim: true };
  return { models: [vs, A, K], uk: ukS };
}

// ---------------- validering & beräkning ----------------
const lvlKey = n => (/(\d{1,2})/.exec(n || '') || [])[1] ? String(+(/(\d{1,2})/.exec(n)[1])).padStart(2, '0') : n;
function validate(models) {
  const rep = []; const vs = models.find(m => m.kind === 'VS');
  models.forEach(m => rep.push({ k: 'V10', lvl: 'INFO', t: m.name, d: m.schema + ' · ' + m.hdr.filter(Boolean).slice(0, 3).join(', ') }));
  if (!vs) rep.push({ k: 'V1', lvl: 'STOPP', t: 'VS-modell saknas', d: 'Ingen modell med rör hittades – ladda upp VS-modellen.' });
  if (vs) for (const m of models) { if (m === vs || !m.storeys.length) continue; for (const s of vs.storeys) { const o = m.storeys.find(x => lvlKey(x.name) === lvlKey(s.name)); if (o && Math.abs(o.elev - s.elev) > 5) rep.push({ k: 'V2', lvl: 'VARNING', model: m.name, t: 'Olika våningshöjd ' + s.name, d: 'VS ' + nf0.format(s.elev) + ' mm, ' + m.name.split(' ')[0] + ' ' + nf0.format(o.elev) + ' mm. ' + m.kind + '-modellen exkluderas från funktioner som kräver den – hängarberäkningen fortsätter med VS + K/KP.' }); } }
  if (vs) { const zc = {}; vs.pipes.forEach(p => { if (Math.abs(p.p0[2] - p.p1[2]) < 1) { const k = vs.storeys.find(s => s.id === p.storey); const key = (k ? k.name : '?') + '|' + Math.round(p.p0[2]); zc[key] = (zc[key] || 0) + 1; } }); Object.entries(zc).filter(([, n]) => n > 25).forEach(([k, n]) => rep.push({ k: 'V11', lvl: 'VARNING', t: 'Möjlig zonmodell ' + k.split('|')[0], d: n + ' horisontella rör på exakt z = ' + k.split('|')[1] + ' mm – kontrollera att det är en produktionsmodell.' })); }
  if (!S.rules.verifierad) rep.push({ k: 'V9', lvl: 'VARNING', t: 'Regler ej verifierade', d: 'Testberäkning tillåten. Produktionsfrisläppning spärrad tills tekniskt ansvarig verifierat regelversion ' + S.rules.version + '.' });
  return rep;
}
function ruleFor(mat, dn) { const r = S.rules.rows.find(r => r.mat === mat && dn >= r.dmin && dn <= r.dmax) || S.rules.rows.find(r => r.mat === 'Okänt'); return r.h * 1000; }
function compute(models, uk) {
  const vs = models.find(m => m.kind === 'VS'); const res = { hangers: [], runs: 0, skipped: [], reasons: [] };
  if (!vs) { res.reasons.push('Ingen VS-modell – inga rör att hänga upp.'); return res; }
  const K = models.filter(m => m.kind === 'K' || m.kind === 'KP');
  const horiz = vs.pipes.filter(p => { const L = Math.hypot(p.p1[0] - p.p0[0], p.p1[1] - p.p0[1]); return L > 500 && Math.abs(p.p1[2] - p.p0[2]) / L < 0.05; });
  const vert = vs.pipes.length - horiz.length; if (vert) res.skipped.push(vert + ' rör är stående eller korta (< 0,5 m) – hängs inte i MVP, flaggas för manuell hantering');
  const byStorey = {}; horiz.forEach(p => { (byStorey[p.storey] = byStorey[p.storey] || []).push(p); });
  for (const [sid, ps] of Object.entries(byStorey)) {
    const st = vs.storeys.find(s => String(s.id) === sid) || { name: 'Okänd nivå', elev: 0 }; const key = lvlKey(st.name);
    let UK = null, ukSrc = '';
    const kb = K.flatMap(m => m.slabs).map(s => s.bottom).filter(z => z > st.elev + 1800 && z < st.elev + 6000).sort((a, b) => a - b);
    if (kb.length) { UK = kb[0]; ukSrc = 'K/KP-modell'; } else if (uk[key]) { UK = uk[key] - (uk.__abs ? 0 : 0); ukSrc = 'manuell'; }
    if (UK == null) { res.reasons.push(st.name + ': ' + ps.length + ' rör identifierade – stödgeometri saknas och inget manuellt UK-värde angivet.'); continue; }
    // stråk: parallella rör inom maxGrp mm
    const runs = []; for (const p of ps) { const d = [p.p1[0] - p.p0[0], p.p1[1] - p.p0[1]]; const L = Math.hypot(...d); const u = [d[0] / L, d[1] / L]; const ang = ((Math.atan2(u[1], u[0]) + Math.PI) % Math.PI); const off = -u[1] * p.p0[0] + u[0] * p.p0[1];
      let run = runs.find(r => Math.abs(r.ang - ang) < 0.02 && Math.abs(r.off - off) < S.rules.maxGrp + (r.span || 0)); if (!run) { run = { ang, u: [Math.cos(ang), Math.sin(ang)], off, span: 0, pipes: [] }; runs.push(run); } run.pipes.push(p); }
    res.runs += runs.length; let n = 0;
    for (const run of runs) {
      const u = run.u, nrm = [-u[1], u[0]];
      const segs = run.pipes.map(p => { const t0 = u[0] * p.p0[0] + u[1] * p.p0[1], t1 = u[0] * p.p1[0] + u[1] * p.p1[1]; return { p, a: Math.min(t0, t1), b: Math.max(t0, t1), o: nrm[0] * p.p0[0] + nrm[1] * p.p0[1], z: (p.p0[2] + p.p1[2]) / 2 }; });
      const a = Math.min(...segs.map(s => s.a)), b = Math.max(...segs.map(s => s.b));
      const sp = Math.min(...run.pipes.map(p => ruleFor(p.mat, p.dn || 22)));
      const cnt = Math.max(1, Math.ceil((b - a - 2 * S.rules.endDist) / sp) + 1); const step = cnt > 1 ? (b - a - 2 * S.rules.endDist) / (cnt - 1) : 0;
      for (let i = 0; i < cnt; i++) {
        const t = cnt > 1 ? a + S.rules.endDist + i * step : (a + b) / 2;
        const on = segs.filter(s => t >= s.a - 1 && t <= s.b + 1); if (!on.length) continue;
        const os = on.map(s => s.o); const span = Math.max(...os) - Math.min(...os);
        const rmax = Math.max(...on.map(s => (s.p.dn || 22) / 2)); const zBot = Math.min(...on.map(s => s.z - (s.p.dn || 22) / 2));
        const tj = Math.round(span + 2 * rmax + 2 * S.rules.tj); const zTj = zBot - 20; const pend = Math.round(UK - zTj);
        const oc = (Math.max(...os) + Math.min(...os)) / 2; const x = u[0] * t + nrm[0] * oc, y = u[1] * t + nrm[1] * oc;
        n++; res.hangers.push({ id: 'P' + key + '-' + String(n).padStart(3, '0'), plan: st.name, x, y, z: zTj, uk: UK, ukSrc, pipes: on.map(s => s.p.sys + ' ' + s.p.mat + ' Ø' + (s.p.dn || '?')), dims: on.map(s => s.p.dn || 22), tj: on.length > 1 ? tj : 0, pend: on.length > 1 ? 2 : 1, pendL: pend, sp });
      }
    }
  }
  if (!res.hangers.length && !res.reasons.length) res.reasons.push(horiz.length + ' horisontella rör hittades men inga upphängningspunkter kunde skapas.');
  return res;
}
H.compute = compute;
H.demoModels = () => demoModels();

// ---------------- vy ----------------
H.render = (el) => {
  if (S.demo && !S.models.length) { const d = demoModels(); S.models = d.models; if (!Object.keys(S.uk).length) S.uk = d.uk; }
  const rep = validate(S.models); const res = compute(S.models, S.uk);
  const vs = S.models.find(m => m.kind === 'VS');
  const tjm = res.hangers.reduce((s, h) => s + h.tj, 0) / 1000, gm = res.hangers.reduce((s, h) => s + h.pend * h.pendL, 0) / 1000;
  const svep = {}; res.hangers.forEach(h => h.dims.forEach(d => svep[d] = (svep[d] || 0) + 1));
  const levels = vs ? vs.storeys : [];
  const prodOk = !!S.rules.verifierad;
  el.innerHTML = `<div class="head"><div><h1>Prefab-hängare</h1><p>IFC-modellerna läses, rörstråk identifieras och upphängningar beräknas enligt regelbiblioteket. Modellfel stoppar inte längre en testberäkning – de flaggas och den felaktiga modellen exkluderas där den behövs.</p></div>
   <div class="row"><span class="drop" id="dz" style="padding:8px 12px">Ladda upp IFC (A, K, KP, VS)</span>${S.demo ? '' : '<button id="demo">Visa testmodellen</button>'}</div></div>
  ${S.models.some(m => m.sim) ? '<div class="note small">Demo: VS-modellen här är en <b>simulerad testmodell</b> med nivåerna och de manuella UK-värdena från Sebastians test 26/11 (riktiga 4075-filer finns på SharePoint och kunde inte hämtas). Ladda upp de riktiga IFC-filerna för skarp körning – allt beräknas i webbläsaren.</div>' : ''}
  <div class="row" style="justify-content:space-between;margin:10px 0"><div class="row"><span class="stamp">EJ PRODUKTIONSGODKÄND</span><span class="small mute">Alla resultat märks tills regelversion ${esc(S.rules.version)} verifierats.</span></div>
   <div class="row"><button id="csv" ${res.hangers.length ? '' : 'disabled'}>Material, kapplan, packlista (CSV)</button><button disabled title="Spärrad tills reglerna är verifierade" ${prodOk ? '' : 'disabled'}>Godkänn produktion</button></div></div>
  <div class="grid g4"><div class="card kpi"><div class="v">${vs ? nf0.format(vs.pipeCount) : 0}</div><div class="l">rör i VS-modellen${vs && vs.noGeom ? ' (' + vs.noGeom + ' utan läsbar geometri)' : ''}</div></div>
   <div class="card kpi"><div class="v">${nf0.format(res.hangers.length)}</div><div class="l">hängare i ${res.runs} stråk</div></div>
   <div class="card kpi"><div class="v">${nf1.format(tjm)} m</div><div class="l">takjärn</div></div><div class="card kpi"><div class="v">${nf1.format(gm)} m</div><div class="l">gängstång/pendlar</div></div></div>
  ${res.reasons.map(r => `<div class="flag">${esc(r)}</div>`).join('')}${res.skipped.map(r => `<div class="note small">${esc(r)}</div>`).join('')}
  <div class="tabs" id="tabs"></div><div id="tab"></div>`;
  APP.tabs($('#tabs', el), [['res', 'Hängare (' + res.hangers.length + ')'], ['plan', 'Planvy'], ['kontroll', 'Kontrollrapport (' + rep.filter(r => r.lvl !== 'INFO').length + ')'], ['uk', 'UK bjälklag'], ['regler', 'Regelbibliotek'], ['kalkyl', 'Kalkyl']], S.view, k => { S.view = k; H.render(el); });
  const T = $('#tab', el);
  if (S.view === 'res') T.innerHTML = `<div class="grid g2"><div class="card"><h3>BOM projekt</h3><table><tbody><tr><td>Takjärn</td><td class="n">${nf1.format(tjm)} m</td></tr><tr><td>Gängstång (pendlar)</td><td class="n">${nf1.format(gm)} m · ${nf0.format(res.hangers.reduce((s, h) => s + h.pend, 0))} st</td></tr>${Object.entries(svep).sort((a, b) => a[0] - b[0]).map(([d, n]) => `<tr><td>Svep Ø${d}</td><td class="n">${n} st</td></tr>`).join('')}<tr><td>Muttrar</td><td class="n">${nf0.format(res.hangers.reduce((s, h) => s + h.pend * 4, 0))} st</td></tr></tbody></table></div>
    <div class="card"><h3>Per plan</h3><table><tbody>${levels.map(l => { const hs = res.hangers.filter(h => h.plan === l.name); return `<tr><td>${esc(l.name)}</td><td class="n">${hs.length} st</td><td class="small mute">${hs[0] ? 'UK ' + nf0.format(hs[0].uk) + ' mm (' + hs[0].ukSrc + ')' : ''}</td></tr>`; }).join('')}</tbody></table></div></div>
    <div class="card scroll" style="padding:0;margin-top:12px;max-height:520px"><table class="stack"><thead><tr><th>ID</th><th>Plan</th><th class="n">X</th><th class="n">Y</th><th>Rör</th><th class="n">Takjärn</th><th class="n">Pendlar</th><th class="n">Pendellängd</th><th>UK-källa</th></tr></thead><tbody>
    ${res.hangers.slice(0, 600).map(h => `<tr><td class="mono"><b>${h.id}</b></td><td>${esc(h.plan)}</td><td class="n">${nf0.format(h.x)}</td><td class="n">${nf0.format(h.y)}</td><td class="small">${esc(h.pipes.join(' · '))}</td><td class="n">${h.tj ? h.tj + ' mm' : 'enkel'}</td><td class="n">${h.pend}</td><td class="n">${nf0.format(h.pendL)} mm</td><td>${h.ukSrc === 'manuell' ? '<span class="tag t-warn">manuell</span>' : '<span class="tag t-ok">modell</span>'}</td></tr>`).join('')}</tbody></table></div>`;
  if (S.view === 'plan') { T.innerHTML = `<div class="row"><label>Plan <select id="pl">${levels.map(l => `<option>${esc(l.name)}</option>`).join('')}</select></label></div><div class="card fig" style="margin-top:8px;min-height:420px"><svg id="sv"></svg></div>`; const draw = () => { const pl = $('#pl', T).value; const sid = (levels.find(l => l.name === pl) || {}).id; const ps = vs.pipes.filter(p => p.storey === sid); const hs = res.hangers.filter(h => h.plan === pl); const sv = $('#sv', T); const W = sv.clientWidth, Hh = sv.clientHeight; const xs = ps.flatMap(p => [p.p0[0], p.p1[0]]), ys = ps.flatMap(p => [p.p0[1], p.p1[1]]); if (!xs.length) { sv.innerHTML = ''; return; } const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys); const k = Math.min((W - 40) / (x1 - x0 || 1), (Hh - 40) / (y1 - y0 || 1)); const X = x => 20 + (x - x0) * k, Y = y => Hh - 20 - (y - y0) * k; sv.innerHTML = ps.map(p => `<line x1="${X(p.p0[0])}" y1="${Y(p.p0[1])}" x2="${X(p.p1[0])}" y2="${Y(p.p1[1])}" stroke="currentColor" stroke-opacity=".55" stroke-width="${Math.max(1, (p.dn || 20) * k)}"/>`).join('') + hs.map(h => `<circle cx="${X(h.x)}" cy="${Y(h.y)}" r="4" fill="#e8251a"><title>${h.id}</title></circle>`).join(''); }; $('#pl', T).onchange = draw; const ro = new ResizeObserver(draw); ro.observe($('#sv', T)); }
  if (S.view === 'kontroll') T.innerHTML = `<div class="card"><h3>Kontrollrapport V1–V11</h3>${rep.map(r => `<div class="${r.lvl === 'STOPP' ? 'flag' : r.lvl === 'VARNING' ? 'note' : 'ok'}"><span class="tag ${r.lvl === 'STOPP' ? 't-bad' : r.lvl === 'VARNING' ? 't-warn' : 't-info'}">${r.k} ${r.lvl}</span> <b>${esc(r.t)}</b><div class="small">${esc(r.d)}</div></div>`).join('')}<p class="small mute">V2 är sänkt från STOPP till VARNING. Endast saknad VS-modell (V1) stoppar beräkningen.</p></div>`;
  if (S.view === 'uk') { T.innerHTML = `<div class="card"><h3>Underkant bjälklag (mm, modellens höjder) per våning</h3><p class="small mute">Används där K/KP-modellen saknar bjälklag ovanför röret och märks "manuell" på varje hängare. Gäller oavsett om modellvalideringen har passerat.</p><div class="row">${levels.map(l => { const k = lvlKey(l.name); return `<label class="small">${esc(l.name)}<br><input type="number" data-uk="${esc(k)}" value="${S.uk[k] ?? ''}"></label>`; }).join('')}</div><div class="row" style="margin-top:10px"><button class="pri" id="ukSave">Spara och räkna om</button></div></div>`; $('#ukSave', T).onclick = () => { T.querySelectorAll('[data-uk]').forEach(i => { if (i.value !== '') S.uk[i.dataset.uk] = +i.value; else delete S.uk[i.dataset.uk]; }); APP.save('hangUK', S.uk); H.render(el); }; }
  if (S.view === 'regler') { T.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h3>Regelbibliotek ${esc(S.rules.version)}</h3>${S.rules.verifierad ? `<span class="tag t-ok">Verifierad av ${esc(S.rules.verifierad)}</span>` : '<span class="tag t-bad">Ej verifierad – exempelvärden</span>'}</div><p class="small mute">Klamringsavstånd horisontellt rör. Värdena är platshållare tills tekniskt ansvarig (AMA VVS &amp; Kyla, Bevego/Novipro) fastställt dem. Regler är redigerbara och versionshanterade – ändring ger ny version.</p><table><thead><tr><th>Material</th><th class="n">Ø från</th><th class="n">Ø till</th><th class="n">Max avstånd (m)</th></tr></thead><tbody>${S.rules.rows.map((r, i) => `<tr><td>${esc(r.mat)}</td><td class="n">${r.dmin}</td><td class="n">${r.dmax}</td><td class="n"><input type="number" step="0.1" data-r="${i}" value="${r.h}"></td></tr>`).join('')}</tbody></table><div class="row" style="margin-top:8px"><label class="small">Avstånd till stråkände <input type="number" id="ed" value="${S.rules.endDist}"> mm</label><label class="small">Max avstånd för gemensam pendel <input type="number" id="mg" value="${S.rules.maxGrp}"> mm</label></div><div class="row" style="margin-top:10px"><button id="rsave">Spara som ny version</button><input id="ver" placeholder="Verifierad av (namn)"><button id="rver">Markera verifierad</button></div></div>`;
    $('#rsave', T).onclick = () => { T.querySelectorAll('[data-r]').forEach(i => S.rules.rows[+i.dataset.r].h = +i.value); S.rules.endDist = +$('#ed', T).value; S.rules.maxGrp = +$('#mg', T).value; S.rules.version = 'V' + ((+(/V(\d+)/.exec(S.rules.version) || [0, 1])[1]) + 1) + '-utkast'; S.rules.verifierad = null; APP.save('hangRules', S.rules); H.render(el); };
    $('#rver', T).onclick = () => { const n = $('#ver', T).value.trim(); if (!n) { APP.toast('Ange namn på tekniskt ansvarig'); return; } S.rules.verifierad = n + ' ' + new Date().toISOString().slice(0, 10); APP.save('hangRules', S.rules); H.render(el); }; }
  if (S.view === 'kalkyl') { const n = res.hangers.length; const K = APP.load('hangKalk', { trad: 0.75, pre: 0.2, tim: 650, lar: 380, mat: 520, start: 25000, styck: 690 }); const trad = n * (K.trad * K.tim + K.mat), pre = n * (K.pre * K.lar + K.styck) + K.start;
    T.innerHTML = `<div class="grid g2"><div class="card"><h3>Antaganden (redigerbara)</h3>${[['trad', 'Montörstid traditionellt (h/hängare)'], ['pre', 'Montagetid prefab (h/hängare)'], ['tim', 'Timkostnad montör (kr)'], ['lar', 'Timkostnad lärling (kr)'], ['mat', 'Material traditionellt (kr/hängare)'], ['styck', 'Styckpris SmartHanger (kr)'], ['start', 'Uppstart/konstruktion (kr)']].map(([k, l]) => `<div class="row" style="justify-content:space-between"><span class="small">${l}</span><input type="number" step="any" data-k="${k}" value="${K[k]}"></div>`).join('')}</div>
     <div class="card"><h3>Räkneexempel – ${n} hängare</h3><table><tbody><tr><td>Traditionellt (montör + material)</td><td class="n">${kr(trad)}</td></tr><tr><td>Med SmartHangers</td><td class="n">${kr(pre)}</td></tr><tr><td><b>Besparing</b></td><td class="n"><b>${kr(trad - pre)}</b></td></tr><tr><td>Frigjorda montörstimmar</td><td class="n">${nf0.format(n * K.trad)} h</td></tr><tr><td>Kvarvarande lärlingstid</td><td class="n">${nf0.format(n * K.pre)} h</td></tr><tr><td>Lönsamhetsgräns</td><td class="n">${K.trad * K.tim + K.mat - K.pre * K.lar - K.styck > 0 ? nf0.format(Math.ceil(K.start / (K.trad * K.tim + K.mat - K.pre * K.lar - K.styck))) + ' hängare' : 'nås inte'}</td></tr></tbody></table><p class="small mute">Räkneexempel – inte offert.</p></div></div>`;
    T.querySelectorAll('[data-k]').forEach(i => i.onchange = () => { K[i.dataset.k] = +i.value; APP.save('hangKalk', K); H.render(el); }); }
  APP.dropzone($('#dz', el), '.ifc', async files => {
    if (S.demo) { S.demo = false; S.models = []; }
    for (const f of files) { try { APP.toast('Läser ' + f.name + ' …'); const m = parseIfc(await f.text(), f.name); S.models = S.models.filter(x => x.name !== m.name).concat([m]); } catch (e) { console.error(e); APP.toast('Kunde inte läsa ' + f.name); } }
    H.render(el);
  });
  const dm = $('#demo', el); if (dm) dm.onclick = () => { S.demo = true; S.models = []; H.render(el); };
  $('#csv', el).onclick = () => APP.download('smarthangers_test_EJ_PRODUKTIONSGODKAND.csv', APP.csv([['EJ PRODUKTIONSGODKÄND – regelversion ' + S.rules.version], ['ID', 'Plan', 'X', 'Y', 'Z takjärn', 'Rör', 'Takjärn mm', 'Pendlar', 'Pendellängd mm', 'UK mm', 'UK-källa'], ...res.hangers.map(h => [h.id, h.plan, Math.round(h.x), Math.round(h.y), Math.round(h.z), h.pipes.join(' | '), h.tj, h.pend, h.pendL, Math.round(h.uk), h.ukSrc])]), 'text/csv');
};
}
