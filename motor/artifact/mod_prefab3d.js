/* mod_prefab3d.js - Smart Hangers och Prefab Avlopp i 3D med samma scen som IFC-modellen (lib/v3d.js).
   Smart Hangers: takjärn (C-profil), takinfästningar, pendlar i unik längd, klammer med gummiinlägg och rören
   med isolering, under bjälklaget ur modellen. Animeringar: delarna monteras i ordning, montaget spelas upp
   hanger för hanger i plockordning, och flödet i rören visas som rörliga partiklar i systemfamiljens färg.
   Prefab Avlopp: grodan byggs ur stycklistan (rör, böjar, grenrör, förminskning, golvbrunn, WC-stos) i
   filigranplattan och kan visas isärdragen. Allt ritas i webbläsaren. */
(function () {
'use strict';
const esc = APP.esc || (s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
const FAMF = { 'Värme': 0xd0352f, 'Kyla': 0x1f86d6, 'Tappvatten': 0x10a8a0, 'Spillvatten': 0x9b6a3a, 'Spärrat': 0x8a8f94 };

function css() {
  if (document.getElementById('p3d-css')) return;
  const s = document.createElement('style'); s.id = 'p3d-css'; s.textContent = `
  .p3d { position: relative; height: calc(100vh - 300px); min-height: 540px; border-radius: 14px; overflow: hidden; background: #eef1f4; box-shadow: 0 1px 2px rgba(11,27,40,.06), 0 8px 30px rgba(11,27,40,.08); }
  .p3d.kort { height: 520px; min-height: 0; }
  .p3d .vp { position: absolute; inset: 0; }
  .p3d .tb { position: absolute; top: 12px; left: 12px; right: 12px; display: flex; gap: 6px; flex-wrap: wrap; z-index: 3; pointer-events: none; }
  .p3d .tb > * { pointer-events: auto; }
  .p3d .tb button, .p3d .tb select { background: rgba(255,255,255,.9); backdrop-filter: blur(10px); box-shadow: 0 2px 10px rgba(11,27,40,.1); }
  .p3d .tb button.on { background: #0b3a5c !important; color: #fff !important; }
  .p3d .tb .sp { flex: 1; }
  .p3d .info { position: absolute; right: 12px; bottom: 12px; width: 320px; background: rgba(255,255,255,.92); backdrop-filter: blur(14px); border-radius: 12px; padding: 12px 14px; box-shadow: 0 6px 24px rgba(11,27,40,.14); font-size: 12.5px; z-index: 3; display: none; }
  .p3d .info h4 { margin: 0 0 6px; font-size: 14px; } .p3d .info td { padding: 2px 6px 2px 0; }
  .p3d .leg { position: absolute; left: 12px; bottom: 12px; background: rgba(255,255,255,.85); backdrop-filter: blur(10px); border-radius: 10px; padding: 8px 12px; font-size: 12px; z-index: 3; display: flex; gap: 12px; flex-wrap: wrap; max-width: 60%; }
  .p3d .leg i { display: inline-block; width: 14px; height: 4px; border-radius: 2px; vertical-align: 3px; margin-right: 5px; }
  .p3d .not { display: none; position: absolute; left: 50%; top: 62px; transform: translateX(-50%); max-width: 560px; background: rgba(255,248,230,.96); border: 1px solid #f0d9a8; color: #6b4b10; padding: 8px 14px; border-radius: 10px; font-size: 12.5px; z-index: 3; text-align: center; }
  .p3d .prog { position: absolute; left: 50%; top: 60px; transform: translateX(-50%); background: rgba(11,58,92,.92); color: #fff; padding: 6px 14px; border-radius: 20px; font-size: 12px; z-index: 3; display: none; }
  .p3d .ovl { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 14px; color: #33424e; z-index: 4; background: rgba(238,241,244,.6); }
  `; document.head.appendChild(s);
}

// instansierade delar: en geometri, ett material och många placeringar (rad för rad, i monteringsordning)
function inst(V, geom, mat, mats, ids) {
  const { THREE } = V; const m = new THREE.InstancedMesh(geom, typeof mat === 'string' ? V.mats(mat) : mat, Math.max(1, mats.length));
  mats.forEach((x, i) => m.setMatrixAt(i, x)); m.count = mats.length; m.instanceMatrix.needsUpdate = true; m.castShadow = m.receiveShadow = true; m.userData.ids = ids || []; m.computeBoundingSphere(); m.computeBoundingBox && m.computeBoundingBox(); return m;
}

/* ============================================================ Smart Hangers */
let H3 = null; let S = null; let visSys = () => true;
function hangers3d(T, res, ctx) {
  S = ctx.S; visSys = ctx.visSys; css(); if (H3 && H3.V) { H3.V.dispose(); } H3 = { anim: {}, flow: false, codes: ctx.CODES || {} };
  const plans = res.plans || []; const plan = H3.plan || S.filt.plan || (plans[0] || {}).plan;
  T.innerHTML = `<div class="p3d"><div class="vp"></div>
    <div class="tb"><select id="h3plan" title="Plan">${plans.map(p => `<option value="${esc(p.plan)}" ${p.plan === plan ? 'selected' : ''}>${esc(p.namn || p.plan)}</option>`).join('')}</select>
      <button id="h3bygg" title="Se hangersen monteras i plockordning">Spela montaget</button><button id="h3flode" title="Visa flödet i rören">Flöde</button><button id="h3tak" class="on" title="Visa bjälklaget">Bjälklag</button><button id="h3snurra">Snurra</button>
      <span class="sp"></span><button id="h3top" title="Takplan sedd underifrån">Takplan</button><button id="h3iso">3D</button><button id="h3nara" title="Gå nära en hanger">Närbild</button><button id="h3bild">Spara bild</button></div>
    <div class="prog" id="h3prog"></div><div class="not" id="h3not"></div><div class="info" id="h3info"></div>
    <div class="leg" id="h3leg"></div>
    <div class="ovl">Bygger 3D …</div></div>`;
  const el = T.querySelector('.p3d');
  const sw = c => `<i style="background:#${c.toString(16).padStart(6, '0')}"></i>`;
  const legend = flode => { el.querySelector('#h3leg').innerHTML = (flode
    ? '<span class="mute">Flöde:</span>' + Object.entries(FAMF).filter(([k]) => k !== 'Spärrat').map(([k, c]) => `<span>${sw(c)}${k}</span>`).join('')
    : [['Koppar', 0xc47e52], ['Stål', 0x34373b], ['Plast (PP)', 0x8e949a], ['Kylisolering', 0x1e2023], ['Isolering, folie', 0xcdd0d3], ['Takjärn & pendel', 0xc3c7cb]].map(([k, c]) => `<span>${sw(c)}${k}</span>`).join(''))
    + '<span class="mute">Klicka på en hanger för detaljer</span>'; };
  legend(false); H3.legend = legend;
  V3D.create(el.querySelector('.vp'), { ao: .9, ground: false }).then(V => {
    H3.V = V; el.querySelector('.ovl').remove();
    bygg(V, res, plan, el);
  }).catch(e => { el.querySelector('.ovl').textContent = '3D kunde inte startas: ' + (e.message || e); });
  T.querySelector('#h3plan').onchange = e => { H3.plan = e.target.value; S.filt.plan = e.target.value; ctx.rr(); };
}

function bygg(V, res, plan, el) {
  const { THREE } = V; const P = S.par;
  const hs = res.hangers.filter(h => h.plan === plan && !h.bort).sort((a, b) => String(a.strak).localeCompare(String(b.strak), 'sv', { numeric: true }) || a.lop - b.lop);
  // hangers utan känd underkant bjälklag kan inte placeras i höjd; säg det i stället för att gissa en höjd
  const utanUK = hs.filter(h => h.uk == null).length; const not = el.querySelector('#h3not');
  if (not) { not.style.display = utanUK ? 'block' : 'none'; not.textContent = utanUK ? `${utanUK} av ${hs.length} hangers på planet saknar UK bjälklag och ritas inte. Ladda upp K-modellen (eller KP) så placeras de i rätt höjd.` : ''; }
  const pipes = res.strak.filter(s => s.plan === plan).flatMap(s => s.pipes).filter(p => visSys(p.sys));
  if (!hs.length && !pipes.length) { el.querySelector('.vp').innerHTML = '<div class="note" style="margin:80px auto;max-width:420px">Inga hangers eller rör på den här planen.</div>'; return; }
  // lokalt origo: SWEREF-koordinater är för stora för float32
  let ox = 0, oy = 0, oz = Infinity, n0 = 0; pipes.forEach(p => { ox += p.p0[0] + p.p1[0]; oy += p.p0[1] + p.p1[1]; n0 += 2; oz = Math.min(oz, p.p0[2], p.p1[2]); }); if (n0) { ox /= n0; oy /= n0; } else { ox = hs[0].x; oy = hs[0].y; oz = hs[0].z - 500; }
  const W = (x, y, z) => new THREE.Vector3((x - ox) / 1000, (z - oz) / 1000, -(y - oy) / 1000);
  const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), sc = new THREE.Vector3(), M = () => new THREE.Matrix4();
  const cylM = (a, b, r) => { const d = b.clone().sub(a); const L = d.length(); q.setFromUnitVectors(up, d.normalize()); return M().compose(a.clone().lerp(b, .5), q.clone(), sc.set(r, L, r).clone()); };
  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 28, 1, false);
  const grp = new THREE.Group(); V.root.add(grp); H3.grp = grp;

  // ---- rör (med isolering där modellen har det)
  const byMat = {};
  const matOf = p => { if (p.ins > 0) return /kond|kyl/i.test(p.isol || '') || p.fam === 'Kyla' ? 'isolering' : 'folie'; return p.mat === 'Koppar' ? 'koppar' : p.mat === 'Stål' ? 'stal' : p.fam === 'Spillvatten' ? 'ppgra' : p.mat === 'Plast' ? 'pex' : 'stal'; };
  pipes.forEach(p => { const k = matOf(p); (byMat[k] = byMat[k] || []).push(cylM(W(...p.p0), W(...p.p1), (p.od / 2 + (p.ins || 0)) / 1000)); });
  const rorMeshes = Object.entries(byMat).map(([k, ms]) => { const m = inst(V, unitCyl, k, ms); m.userData.del = 'rör'; grp.add(m); return m; });

  // ---- bjälklag och balkar ovanför (ur A/K/KP-modellen)
  const ukMax = Math.max(...hs.map(h => h.uk || -1e9)); const ukMin = Math.min(...hs.map(h => h.uk || 1e9));
  let bx0 = 1e18, by0 = 1e18, bx1 = -1e18, by1 = -1e18; pipes.forEach(p => [p.p0, p.p1].forEach(c => { bx0 = Math.min(bx0, c[0]); bx1 = Math.max(bx1, c[0]); by0 = Math.min(by0, c[1]); by1 = Math.max(by1, c[1]); }));
  const pad = 1500; const tak = new THREE.Group(); grp.add(tak); H3.tak = tak;
  const arch = S.models.flatMap(m => (m.arch || []).map(e => Object.assign({ src: m.kind }, e))).filter(e => e.bb && (e.t === 'SLAB' || e.t === 'BEAM' || e.t === 'ROOF') && e.bb[3] > bx0 - pad && e.bb[0] < bx1 + pad && e.bb[4] > by0 - pad && e.bb[1] < by1 + pad && isFinite(ukMin) && e.bb[2] > ukMin - 600 && e.bb[2] < ukMax + 600);
  const klipp = (e) => [Math.max(e.bb[0], bx0 - pad), Math.max(e.bb[1], by0 - pad), e.bb[2], Math.min(e.bb[3], bx1 + pad), Math.min(e.bb[4], by1 + pad), Math.min(e.bb[5], e.bb[2] + (e.t === 'BEAM' ? 900 : 300))];
  const takM = []; arch.slice(0, 400).forEach(e => { const b = klipp(e); const a = W(b[0], b[1], b[2]), c = W(b[3], b[4], b[5]); takM.push(M().compose(a.clone().lerp(c, .5), new THREE.Quaternion(), new THREE.Vector3(Math.abs(c.x - a.x), Math.abs(c.y - a.y), Math.abs(c.z - a.z)))); });
  if (!takM.length && isFinite(ukMax) && ukMax > -1e8) { const a = W(bx0 - pad, by0 - pad, ukMax), c = W(bx1 + pad, by1 + pad, ukMax + 250); takM.push(M().compose(a.clone().lerp(c, .5), new THREE.Quaternion(), new THREE.Vector3(Math.abs(c.x - a.x), Math.abs(c.y - a.y), Math.abs(c.z - a.z)))); }
  if (takM.length) { const tm = inst(V, new THREE.BoxGeometry(1, 1, 1), 'betong', takM); tm.castShadow = false; tm.userData.del = 'tak'; tm.userData.noPick = true; tm.userData.noFit = true; tak.add(tm); }

  // ---- hangers: takjärn (C-profil), infästning, pendel, klammer + gummi, öra
  // Novipro-takjärn: U 30×30×3 mot taket, öppningen nedåt (bygghöjd ur parametrarna)
  const prof = new THREE.Shape(); const bw = .03, bh = P.takjarnH / 1000, t = .003;
  prof.moveTo(-bw / 2, 0); prof.lineTo(bw / 2, 0); prof.lineTo(bw / 2, -bh); prof.lineTo(bw / 2 - t, -bh); prof.lineTo(bw / 2 - t, -t); prof.lineTo(-bw / 2 + t, -t); prof.lineTo(-bw / 2 + t, -bh); prof.lineTo(-bw / 2, -bh); prof.closePath();
  const cGeo = new THREE.ExtrudeGeometry(prof, { depth: 1, bevelEnabled: false, curveSegments: 2 }); // längd 1 m längs +z, skalas
  const ringGeo = new THREE.TorusGeometry(1, .11, 12, 40), gumGeo = new THREE.TorusGeometry(.93, .09, 10, 40);
  const plattGeo = new THREE.BoxGeometry(.07, .006, .07), oraGeo = new THREE.BoxGeometry(.03, 1, .012);
  const L = { tj: [], inf: [], bult: [], pend: [], mutter: [], ring: [], gum: [], ora: [] }; const id = { tj: [], pend: [], ring: [], gum: [], ora: [], inf: [], bult: [], mutter: [] };
  const zAx = new THREE.Vector3(0, 0, 1);
  hs.forEach((h, hi) => {
    if (h.uk == null) return;
    const u = h.u, n = h.n; const pt = (o, z) => W(u[0] * h.t + n[0] * o, u[1] * h.t + n[1] * o, z);
    const A = pt(h.start, h.uk), B = pt(h.start + h.L, h.uk); const dir = B.clone().sub(A).normalize();
    // C-profilen ligger mot taket med öppningen nedåt, längs n
    const qq = new THREE.Quaternion().setFromUnitVectors(zAx, dir);
    L.tj.push(M().compose(A, qq, new THREE.Vector3(1, 1, h.L / 1000))); id.tj.push(hi);
    const last = Math.floor((h.L - 2 * P.hal0) / P.delning) + 1;
    (h.infHal || []).forEach(k => { const o = h.start + P.hal0 + (Math.min(k, last) - 1) * P.delning; const p = pt(o, h.uk); L.inf.push(M().compose(p.clone().add(new THREE.Vector3(0, -.003, 0)), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1))); id.inf.push(hi); L.bult.push(cylM(p.clone().add(new THREE.Vector3(0, -bh - .004, 0)), p.clone().add(new THREE.Vector3(0, .002, 0)), .005)); id.bult.push(hi); });
    h.rr.filter(r => !r.bort && r.pend != null).forEach(r => {
      const R = (r.od / 2 + (r.svep === 'trad' ? 3 : r.ins || 0) + 4) / 1000;
      const c = pt(r.o, r.zc); const top = pt(r.o, h.uk - P.takjarnH); const bot = pt(r.o, r.zc + r.od / 2 + r.bygg);
      L.pend.push(cylM(bot, top, .004)); id.pend.push(hi);
      L.mutter.push(cylM(top.clone().add(new THREE.Vector3(0, -.012, 0)), top.clone(), .0075)); id.mutter.push(hi);
      L.mutter.push(cylM(bot, bot.clone().add(new THREE.Vector3(0, .012, 0)), .0075)); id.mutter.push(hi);
      const ud = new THREE.Vector3(u[0], 0, -u[1]).normalize(); const qr = new THREE.Quaternion().setFromUnitVectors(zAx, ud);
      L.ring.push(M().compose(c, qr, new THREE.Vector3(R, R, R * 1.4))); id.ring.push(hi);
      if (r.svep === 'trad') { L.gum.push(M().compose(c, qr, new THREE.Vector3(R, R, R * 1.6))); id.gum.push(hi); }
      const oraTop = bot, oraBot = c.clone().add(new THREE.Vector3(0, R, 0)); const hh = Math.max(.004, oraTop.y - oraBot.y);
      L.ora.push(M().compose(oraBot.clone().lerp(oraTop, .5), qr, new THREE.Vector3(1, hh, 1))); id.ora.push(hi);
    });
  });
  const delar = [
    ['tj', cGeo, 'galv', 1], ['inf', plattGeo, 'galv', 1], ['bult', unitCyl, 'rostfritt', 1], ['pend', unitCyl, 'galv', 2], ['mutter', new THREE.CylinderGeometry(1, 1, 1, 6), 'galv', 2], ['ora', oraGeo, 'galv', 3], ['ring', ringGeo, 'galv', 3], ['gum', gumGeo, 'gummi', 3],
  ];
  H3.hs = hs; H3.delar = [];
  delar.forEach(([k, g, mat, steg]) => { if (!L[k].length) return; const m = inst(V, g, mat, L[k], id[k]); m.userData.del = k; m.userData.steg = steg; m.userData.full = L[k].length; grp.add(m); H3.delar.push(m); });

  // ---- flöde: partiklar som rör sig längs rören i familjens färg
  const flodeGeo = new THREE.SphereGeometry(1, 10, 8); const fl = [];
  pipes.forEach(p => { const a = W(...p.p0), b = W(...p.p1); const len = a.distanceTo(b); const n = Math.max(1, Math.min(40, Math.round(len / .6))); const c = FAMF[p.fam] || 0x888888; const rad = Math.max(.006, Math.min(.03, p.od / 2000 * .55)); for (let i = 0; i < n; i++) fl.push({ a, b, f: i / n, c, rad, sp: .35 / Math.max(.3, len) }); });
  const flM = new THREE.InstancedMesh(flodeGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), Math.max(1, fl.length)); flM.count = fl.length; flM.visible = false; flM.userData.noPick = true; flM.userData.noFit = true;
  const col = new THREE.Color(); fl.forEach((x, i) => flM.setColorAt(i, col.setHex(x.c))); if (flM.instanceColor) flM.instanceColor.needsUpdate = true; grp.add(flM);
  const tmpM = new THREE.Matrix4(), tmpV = new THREE.Vector3(); let senast = performance.now();
  V.onFrame = () => { if (!flM.visible) return; const nu = performance.now(); const dt = Math.min(.1, (nu - senast) / 1000); senast = nu; fl.forEach((x, i) => { x.f = (x.f + dt * x.sp) % 1; tmpV.lerpVectors(x.a, x.b, x.f); tmpM.compose(tmpV, new THREE.Quaternion(), new THREE.Vector3(x.rad, x.rad, x.rad)); flM.setMatrixAt(i, tmpM); }); flM.instanceMatrix.needsUpdate = true; V.render(); };

  // montörens vy: snett underifrån, under bjälklaget
  const UNDER = new THREE.Vector3(1, -.42, 1.25); V.ctl.maxPolarAngle = Math.PI;
  V.fit(UNDER.clone(), null, true); const c0 = V.ctl.target.clone(); V.cam.position.sub(c0).multiplyScalar(1.3).add(c0); V.ctl.update(); V.fit(UNDER.clone());
  // uppbyggnad: rören först, sedan takjärn, pendlar och klammer
  V.buildUp(grp.children.filter(m => m.isMesh), m => ({ tak: -1, 'rör': 0 }[m.userData.del] ?? m.userData.steg ?? 1), 2400);

  // ---- knappar
  const $ = s => el.querySelector(s); const prog = $('#h3prog');
  $('#h3bild').onclick = () => V.shot('smart-hangers-' + plan);
  $('#h3top').onclick = () => V.fit(new THREE.Vector3(0, -1, .0001)); $('#h3iso').onclick = () => V.fit(UNDER.clone());
  $('#h3nara').onclick = () => { const h = hs.find(x => x.uk != null && x.rr.length > 2) || hs[0]; if (!h) return; const p = W(h.x, h.y, h.uk - 400); const d = new THREE.Vector3(1.1, -.35, 1.3).normalize(); V.flyTo(p.clone().addScaledVector(d, 1.9), p, 1200); };
  $('#h3tak').onclick = e => { tak.visible = !tak.visible; e.target.classList.toggle('on', tak.visible); V.render(); };
  $('#h3flode').onclick = e => { flM.visible = !flM.visible; e.target.classList.toggle('on', flM.visible); H3.legend && H3.legend(flM.visible); senast = performance.now(); V.render(); };
  $('#h3snurra').onclick = e => { const on = !e.target.classList.contains('on'); V.spin(on); e.target.classList.toggle('on', on); V.onSpin = o => e.target.classList.toggle('on', o); };
  $('#h3bygg').onclick = () => {
    // montaget i plockordning: varje hanger kommer upp i tur och ordning, takjärn före pendel och klammer
    const N = hs.length; if (!N) return; const dur = Math.min(14000, Math.max(3500, N * 60));
    H3.delar.forEach(m => { m.count = 0; }); prog.style.display = 'block';
    V.tween(dur, k => { const tt = k * N; H3.delar.forEach(m => { const lag = (m.userData.steg - 1) * .6; let c = 0; const ids = m.userData.ids; while (c < ids.length && ids[c] < tt - lag) c++; m.count = c; }); const i = Math.min(N - 1, Math.floor(tt)); prog.textContent = 'Monterar ' + hs[i].id + ' · ' + (i + 1) + ' av ' + N; }, 'lin').then(() => { H3.delar.forEach(m => { m.count = m.userData.full; }); prog.style.display = 'none'; V.render(); });
  };
  V.onPick = hit => {
    const box = $('#h3info'); V.clearHl();
    if (!hit || hit.instanceId == null || !hit.object.userData.ids || !hit.object.userData.ids.length) { box.style.display = 'none'; return; }
    const h = hs[hit.object.userData.ids[hit.instanceId]]; if (!h) return;
    // markeringen är hangerns egen volym: takjärnet i längd och bredd, från bjälklaget ner till rörens underkant
    const rr = h.rr.filter(r => !r.bort && r.zc != null); const zMin = rr.length ? Math.min(...rr.map(r => r.zc - r.od / 2)) : (h.uk || h.z) - 300; const zTop = h.uk || h.z;
    const p = W(h.u[0] * h.t + h.n[0] * (h.start + h.L / 2), h.u[1] * h.t + h.n[1] * (h.start + h.L / 2), (zTop + zMin) / 2);
    const g = new THREE.BoxGeometry(h.L / 1000 + .08, Math.max(.08, (zTop - zMin) / 1000 + .06), .16);
    V.highlight(g, new THREE.Matrix4().makeRotationY(Math.atan2(h.n[1], h.n[0])).setPosition(p));
    box.innerHTML = `<button class="x" style="position:absolute;top:6px;right:10px;border:0;background:none;font-size:18px;cursor:pointer">×</button><h4>${esc(h.id)}</h4><table>
      <tr><td class="mute">Stråk</td><td>${esc(h.strak)} · gata ${h.gata}${h.extra ? ' · extra' : ''}</td></tr>
      <tr><td class="mute">Takjärn</td><td>${h.L} mm · ${h.nInf} infästningar</td></tr>
      <tr><td class="mute">UK bjälklag</td><td>${h.uk != null ? h.uk + ' mm (' + esc(h.ukSrc) + ')' : 'saknas'}</td></tr>
      ${h.rr.filter(r => !r.bort).map(r => `<tr><td class="mute">${esc(r.sys)}</td><td>${esc(r.mat)} Ø${r.od} · pendel ${r.pend ?? '–'} mm · hål ${r.hole}</td></tr>`).join('')}
      ${h.flags.length ? `<tr><td class="mute">Flaggor</td><td>${h.flags.map(f => { const c = (H3.codes || {})[f]; return c ? `<b>${esc(f)}</b> ${esc(c[1])}` : esc(f); }).join('<br>')}</td></tr>` : ''}</table>
      <button id="h3open" style="margin-top:8px">Öppna hangern</button>`;
    box.style.display = 'block'; box.querySelector('.x').onclick = () => { box.style.display = 'none'; V.clearHl(); };
    box.querySelector('#h3open').onclick = () => { S.sel = h.id; S.view = 'hanger'; const host = document.getElementById('main') || el.closest('main') || document.body; APP.route(); };
    const d = V.cam.position.clone().sub(V.ctl.target).setLength(Math.max(1.6, h.L / 450)); V.flyTo(p.clone().add(d), p, 900);
  };
}

/* ============================================================ Prefab Avlopp: grodan */
/* Grodan ritas ur stycklistan: huvudledningen i ø110 med grenrör, WC-stosen, ø75-grenarna med förminskning och
   böj upp till golvbrunnen. Längderna är stycklistans kapmått; vinklarna är grenrörens och böjarnas. Formen är en
   principmodell av grodan i plattan, inte en ritning av den. */
function groda3d(host, t) {
  css();
  host.innerHTML = `<div class="p3d kort"><div class="vp"></div><div class="tb"><button id="g3isar" title="Dra isär delarna">Sprängskiss</button><button id="g3platta" class="on">Platta</button><button id="g3snurra">Snurra</button><button id="g3mont" title="Se grodan monteras del för del">Montera</button><span class="sp"></span><button id="g3bild">Spara bild</button></div><div class="info" id="g3info"></div><div class="ovl">Bygger 3D …</div></div>`;
  const el = host.querySelector('.p3d');
  if (host._V) { host._V.dispose(); host._V = null; }
  V3D.create(el.querySelector('.vp'), { ao: 1, tight: .7 }).then(V => { host._V = V; el.querySelector('.ovl').remove(); grodaBygg(V, t, el); }).catch(e => { el.querySelector('.ovl').textContent = '3D kunde inte startas: ' + (e.message || e); });
}

function grodaBygg(V, t, el) {
  const { THREE } = V; const root = new THREE.Group(); V.root.add(root);
  const pos = t.pos || []; const rorlist = (d) => pos.filter(r => r.dim == d).flatMap(r => Array(Math.max(1, +r.ant || 1)).fill(+r.mm || 200));
  const r110 = rorlist(110), r75 = rorlist(75); const gren = pos.filter(r => /grenrör/i.test(r.besk)); const harWC = pos.some(r => /wc/i.test(r.besk)); const harNjord = pos.some(r => /njord|golvbrunn/i.test(r.besk));
  const nGren = Math.max(1, gren.reduce((s, r) => s + (+r.ant || 1), 0));
  const delar = []; // {mesh, pos-nr, text}
  const add = (m, p, text, ut) => { m.userData.p = p; m.userData.text = text; m.userData.ut = ut || new THREE.Vector3(0, .25, 0); root.add(m); delar.push(m); return m; };
  const R110 = .055, R75 = .0375, fall = Math.tan(1 / 100 * 1.5); // svagt fall mot stammen
  // huvudledningen längs +x från stammen
  let x = 0; const y0 = -.16; const huvud = [];
  const pt = (xx, yy, zz) => new THREE.Vector3(xx, yy, zz);
  const segs = r110.length ? r110 : [400, 300];
  // stambböj ner mot stammen
  const bojS = V.tube([pt(-.12, y0 - .2, 0), pt(-.12, y0, 0), pt(0, y0, 0)], R110, 'pe', .09); add(bojS, (pos.find(r => /böj ø110/i.test(r.besk)) || {}).p, 'Böj ø110 mot stammen', pt(-.25, -.1, 0));
  const grenX = [];
  segs.forEach((mm, i) => {
    const L = mm / 1000; const a = pt(x, y0 + x * fall, 0), b = pt(x + L, y0 + (x + L) * fall, 0);
    add(V.cylinder(a, b, R110, 'pe'), (pos.filter(r => r.dim == 110)[i] || {}).p, 'Rör ø110, ' + mm + ' mm', pt(0, .18 + i * .04, 0));
    // muff i skarven
    add(V.cylinder(b.clone().add(pt(-.03, 0, 0)), b.clone().add(pt(.03, 0, 0)), R110 + .006, 'pe'), null, 'Muff ø110', pt(0, .2, 0));
    x += L + .06; if (i < nGren) grenX.push(x - .03);
  });
  // grenar: första till WC (ø110), övriga ø75 mot golvbrunn/tvättställ
  const y75 = r75.slice(); let gi = 0;
  grenX.forEach((gx, i) => {
    const bas = pt(gx, y0 + gx * fall, 0); const tillWC = harWC && i === 0; const R = tillWC ? R110 : R75; const sida = i % 2 ? -1 : 1;
    const len = tillWC ? .35 : (y75.shift() || 600) / 1000;
    const d = pt(Math.cos(Math.PI / 4) * .9, 0, sida * Math.sin(Math.PI / 4)).normalize();
    const e1 = bas.clone().addScaledVector(d, .16); const e2 = e1.clone().add(pt(0, 0, sida * len)); const topp = e2.clone().add(pt(0, Math.abs(y0) + .02, 0));
    const g = gren[Math.min(gi, gren.length - 1)] || {}; gi++;
    add(V.cylinder(bas, e1, R, 'pe'), g.p, g.besk || 'Grenrör 45°', pt(0, .22, sida * .2));
    if (!tillWC) add(V.cylinder(e1.clone().addScaledVector(d, -.02), e1.clone().addScaledVector(d, .05), R + .008, 'pe'), (pos.find(r => /förminskning/i.test(r.besk)) || {}).p, 'Förminskning 110/75', pt(0, .22, sida * .2));
    add(V.tube([e1, e2, topp], R, 'pe', .07), (pos.find(r => tillWC ? /böj ø110/i.test(r.besk) : /böj ø75/i.test(r.besk)) || {}).p, tillWC ? 'Böj ø110 till WC' : 'Rör och böj ø75 upp', pt(0, .3, sida * .3));
    if (tillWC) {
      // WC-stos: kort stos med gummimanschett i golvnivå
      add(V.cylinder(topp.clone().add(pt(0, -.04, 0)), topp.clone().add(pt(0, .05, 0)), R110 + .012, 'pp'), (pos.find(r => /wc/i.test(r.besk)) || {}).p, 'WC-stos', pt(0, .4, 0));
      add(V.cylinder(topp.clone().add(pt(0, .03, 0)), topp.clone().add(pt(0, .06, 0)), R110 - .006, 'gummi'), null, 'Manschett', pt(0, .45, 0));
    } else if (harNjord && i === grenX.length - 1) {
      // golvbrunn: brunnskropp, sats och rostfritt galler i golvnivå
      const g0 = topp.clone().add(pt(0, -.02, 0));
      add(V.cylinder(g0.clone().add(pt(0, -.09, 0)), g0, .1, 'pe'), (pos.find(r => /njord|golvbrunn/i.test(r.besk)) || {}).p, 'Golvbrunn', pt(0, .5, 0));
      const lock = V.block(.2, .008, .2, 'rostfritt'); lock.position.copy(g0.clone().add(pt(0, .006, 0))); add(lock, null, 'Galler', pt(0, .6, 0));
      add(V.cylinder(g0.clone().add(pt(0, -.12, 0)), g0.clone().add(pt(0, -.085, 0)), R75 + .01, 'pe'), (pos.find(r => /o-ring/i.test(r.besk)) || {}).p, 'O-ringsmuff ø75', pt(0, .45, 0));
    } else {
      add(V.cylinder(topp.clone().add(pt(0, -.03, 0)), topp.clone().add(pt(0, .03, 0)), R + .008, 'pe'), null, 'Muff med propp', pt(0, .4, 0));
    }
  });
  // filigranplattan med armering och ett galvat bärjärn under ledningen
  const bb = new THREE.Box3(); root.updateMatrixWorld(true); root.traverse(o => { if (o.isMesh) { o.geometry.computeBoundingBox(); bb.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)); } });
  const sz = bb.getSize(new THREE.Vector3()), cc = bb.getCenter(new THREE.Vector3());
  const platta = new THREE.Group(); root.add(platta);
  const pm = new THREE.MeshStandardMaterial({ color: 0xd8d3cb, roughness: 1, metalness: 0, envMapIntensity: 0, transparent: true, opacity: .045, depthWrite: false });
  const plW = sz.x + .5, plD = sz.z + .5;
  const skiva = new THREE.Mesh(new THREE.BoxGeometry(plW, .07, plD), V.mats('betong')); skiva.position.set(cc.x, y0 - .13, cc.z); skiva.receiveShadow = true; skiva.castShadow = true; skiva.userData.noPick = true; platta.add(skiva);
  const pagjut = new THREE.Mesh(new THREE.BoxGeometry(plW, .2, plD), pm); pagjut.position.set(cc.x, y0 + .005, cc.z); pagjut.userData.noPick = true; pagjut.renderOrder = 3; platta.add(pagjut);
  // pågjutningens konturer, så att plattans tjocklek syns utan att den skymmer rören
  const kant = new THREE.LineSegments(new THREE.EdgesGeometry(pagjut.geometry), new THREE.LineBasicMaterial({ color: 0x9a948a, transparent: true, opacity: .55 })); kant.position.copy(pagjut.position); kant.userData.noPick = true; platta.add(kant);
  const arm = []; for (let i = 0; i <= Math.floor(plW / .15); i++) arm.push([pt(cc.x - plW / 2 + i * .15, y0 - .085, cc.z - plD / 2 + .03), pt(cc.x - plW / 2 + i * .15, y0 - .085, cc.z + plD / 2 - .03)]);
  for (let j = 0; j <= Math.floor(plD / .15); j++) arm.push([pt(cc.x - plW / 2 + .03, y0 - .075, cc.z - plD / 2 + j * .15), pt(cc.x + plW / 2 - .03, y0 - .075, cc.z - plD / 2 + j * .15)]);
  arm.forEach(([a, b]) => { const c = V.cylinder(a, b, .005, 'stal', 8); c.userData.noPick = true; platta.add(c); });
  // färdigt golv (överkant) som tunn yta
  const golv = new THREE.Mesh(new THREE.BoxGeometry(plW, .004, plD), new THREE.MeshStandardMaterial({ color: 0xe8e4dc, roughness: .6, envMapIntensity: .3, transparent: true, opacity: .06, depthWrite: false })); golv.position.set(cc.x, y0 + .107, cc.z); golv.userData.noPick = true; platta.add(golv);

  V.fit('iso', null, true); const c0 = V.ctl.target.clone(); V.cam.position.sub(c0).multiplyScalar(1.4).add(c0); V.ctl.update(); V.fit('iso');
  // monteras: plattan först, sedan delarna i positionsordning
  V.buildUp([skiva].concat(delar), m => m === skiva ? -1 : delar.indexOf(m), 2400);

  const $ = s => el.querySelector(s); let isar = false;
  const lbls = [];
  $('#g3isar').onclick = e => { isar = !isar; e.target.classList.toggle('on', isar); lbls.forEach(l => l.parent && l.parent.remove(l)); lbls.length = 0;
    delar.forEach(m => { if (m.userData.bas == null) m.userData.bas = m.position.clone(); const fr = m.position.clone(); const to = isar ? m.userData.bas.clone().add(m.userData.ut) : m.userData.bas.clone(); V.tween(900, k => { m.position.lerpVectors(fr, to, k); }, 'io'); });
    if (isar) setTimeout(() => delar.filter(m => m.userData.p != null).forEach(m => { const b = new THREE.Box3().setFromObject(m); const l = V.label('Pos ' + m.userData.p, b.getCenter(new THREE.Vector3()).add(pt(0, .04, 0))); V.scene.add(l); lbls.push(l); V.render(); }), 950);
  };
  $('#g3platta').onclick = e => { platta.visible = !platta.visible; e.target.classList.toggle('on', platta.visible); V.render(); };
  $('#g3snurra').onclick = e => { const on = !e.target.classList.contains('on'); V.spin(on); e.target.classList.toggle('on', on); V.onSpin = o => e.target.classList.toggle('on', o); };
  $('#g3mont').onclick = () => V.buildUp(delar, m => delar.indexOf(m), 3200);
  $('#g3bild').onclick = () => V.shot('groda-' + (t.key || 'typ'));
  V.onPick = hit => {
    const box = $('#g3info'); V.clearHl(); let m = hit && hit.object; while (m && !delar.includes(m)) m = m.parent;
    if (!m) { box.style.display = 'none'; return; }
    const r = pos.find(x => x.p === m.userData.p);
    box.innerHTML = `<h4>${esc(m.userData.text)}</h4>${r ? `<table><tr><td class="mute">Pos</td><td>${r.p}</td></tr><tr><td class="mute">Artikel</td><td class="mono">${esc(r.art)}</td></tr><tr><td class="mute">Benämning</td><td>${esc(r.besk)}</td></tr>${r.kap ? `<tr><td class="mute">Kap</td><td>${esc(r.kap)}</td></tr>` : ''}${r.mm ? `<tr><td class="mute">Längd</td><td>${r.mm} mm</td></tr>` : ''}</table>` : '<div class="small mute">Del i grodan</div>'}`;
    box.style.display = 'block';
    m.traverse(o => { if (o.isMesh) V.highlight(o.geometry.clone(), o.matrixWorld.clone()); });
  };
}

APP.hangers3d = hangers3d; APP.groda3d = groda3d;
})();
