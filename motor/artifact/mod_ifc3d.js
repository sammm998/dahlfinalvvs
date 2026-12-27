/* mod_ifc3d.js - 3D-modell ur IFC. Ladda upp arkitektens och installatörernas IFC-filer (eller en zip) och se
   byggnaden som en verklig modell: betong, puts, glas, koppar, galvat stål och PP med miljöljus, skuggor och AO.
   Våningar, kategorier, snitt och egenskaper per element. Allt räknas i webbläsaren; filerna lämnar inte datorn. */
(function () {
'use strict';
const esc = APP.esc || (s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
const S = { wrap: null, V: null, modeller: [], kat: {}, vaning: null, snitt: null, foto: true, val: null, laddar: false };
const KATORD = ['Väggar', 'Bjälklag', 'Stomme', 'Fönster & dörrar', 'Ytskikt', 'Inredning', 'Rör', 'Ventilation', 'Värme & kyla', 'Sanitet & don', 'El', 'Upphängning', 'Övrigt'];
const DISC_FARG = { A: '#c9b79c', K: '#9aa3ad', KP: '#7f8b97', VS: '#c47e52', V: '#8fb3c9', E: '#c9b45e', SPR: '#b7352b', Modell: '#a0a0a0' };

function css() {
  if (document.getElementById('ifc3d-css')) return;
  const s = document.createElement('style'); s.id = 'ifc3d-css'; s.textContent = `
  .i3 { position: relative; height: calc(100vh - 150px); min-height: 560px; border-radius: 14px; overflow: hidden; background: #eef1f4; box-shadow: 0 1px 2px rgba(11,27,40,.06), 0 8px 30px rgba(11,27,40,.08); }
  html.embed .i3 { height: calc(100vh - 110px); }
  .i3 .vp { position: absolute; inset: 0; }
  .i3 .pan { position: absolute; top: 14px; left: 14px; width: 270px; max-height: calc(100% - 28px); overflow: auto; background: rgba(255,255,255,.86); backdrop-filter: blur(14px) saturate(1.4); -webkit-backdrop-filter: blur(14px) saturate(1.4); border: 1px solid rgba(255,255,255,.7); border-radius: 12px; padding: 12px 14px; box-shadow: 0 6px 24px rgba(11,27,40,.12); font-size: 13px; color: #0b1b28; z-index: 3; }
  .i3 .pan h5 { margin: 12px 0 6px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #5b6b78; font-weight: 600; }
  .i3 .pan h5:first-child { margin-top: 0; }
  .i3 .chip { display: flex; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 8px; cursor: pointer; user-select: none; }
  .i3 .chip:hover { background: rgba(11,27,40,.05); }
  .i3 .chip.av { opacity: .42; }
  .i3 .chip .dot { width: 10px; height: 10px; border-radius: 3px; flex: none; box-shadow: inset 0 0 0 1px rgba(0,0,0,.12); }
  .i3 .chip .n { margin-left: auto; color: #7a8894; font-variant-numeric: tabular-nums; font-size: 12px; }
  .i3 .chip.on { background: #0b3a5c; color: #fff; } .i3 .chip.on .n { color: #cfe0ee; }
  .i3 .seg { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
  .i3 .seg button, .i3 .tb button { font: 600 11px/1 system-ui, sans-serif; letter-spacing: .02em; text-transform: none; padding: 8px 4px; border-radius: 8px; border: 1px solid #d8dee4; background: #fff; color: #0b1b28; cursor: pointer; }
  .i3 .seg button:hover, .i3 .tb button:hover { border-color: #0b3a5c; }
  .i3 .seg button.on { background: #0b3a5c; color: #fff; border-color: #0b3a5c; }
  .i3 input[type=range] { width: 100%; accent-color: #0b3a5c; }
  .i3 .tb { position: absolute; top: 14px; right: 14px; display: flex; gap: 6px; z-index: 3; }
  .i3 .tb button { padding: 9px 12px; background: rgba(255,255,255,.9); backdrop-filter: blur(10px); box-shadow: 0 2px 10px rgba(11,27,40,.1); }
  .i3 .info { position: absolute; right: 14px; bottom: 14px; width: 300px; background: rgba(255,255,255,.9); backdrop-filter: blur(14px); border-radius: 12px; padding: 12px 14px; box-shadow: 0 6px 24px rgba(11,27,40,.14); font-size: 12.5px; z-index: 3; }
  .i3 .info h4 { margin: 0 0 6px; font-size: 14px; } .i3 .info table { width: 100%; border-collapse: collapse; } .i3 .info td { padding: 3px 0; vertical-align: top; } .i3 .info td:first-child { color: #6a7a86; width: 92px; }
  .i3 .info .x { position: absolute; top: 8px; right: 10px; border: 0; background: none; font-size: 18px; cursor: pointer; color: #6a7a86; }
  .i3 .ovl { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(238,241,244,.7); backdrop-filter: blur(4px); z-index: 5; font-size: 15px; color: #0b1b28; flex-direction: column; gap: 14px; }
  .i3 .spin { width: 38px; height: 38px; border-radius: 50%; border: 3px solid #cdd8e1; border-top-color: #0b3a5c; animation: i3s 1s linear infinite; } @keyframes i3s { to { transform: rotate(360deg); } }
  .i3 .hint { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); font-size: 12px; color: #4a5a66; background: rgba(255,255,255,.75); padding: 6px 12px; border-radius: 20px; z-index: 2; white-space: nowrap; }
  .i3tom { display: grid; place-items: center; min-height: 520px; border-radius: 14px; background: radial-gradient(1200px 500px at 50% 0%, #ffffff, #eef1f4); }
  .i3tom .kort { text-align: center; max-width: 560px; padding: 34px; }
  .i3tom .kort h2 { margin: 6px 0 10px; } .i3tom .dz { margin: 20px 0 12px; }
  .v3d-lbl { font: 600 11px/1.2 system-ui, sans-serif; color: #0b1b28; background: rgba(255,255,255,.92); padding: 3px 7px; border-radius: 6px; box-shadow: 0 1px 6px rgba(0,0,0,.12); white-space: nowrap; transform: translateY(-14px); }
  .v3d-lbl.mork { background: #0b3a5c; color: #fff; }
  `; document.head.appendChild(s);
}

async function laddaFiler(files, el) {
  const lista = [];
  for (const f of files) {
    const buf = await f.arrayBuffer();
    if (/\.zip$/i.test(f.name)) { await APP.xlsxLib(); V3D.unzipIfc(buf).forEach(x => lista.push(x)); }
    else if (/\.ifc$/i.test(f.name)) lista.push({ name: f.name, bytes: new Uint8Array(buf) });
  }
  if (!lista.length) { APP.toast('Inga IFC-filer hittades. Välj .ifc-filer eller en zip med IFC.'); return; }
  await laddaBytes(lista, el);
}

async function laddaBytes(lista, el) {
  if (!S.wrap) bygg(el);
  const ovl = S.wrap.querySelector('.ovl'); const txt = ovl.querySelector('.t'); ovl.style.display = 'flex';
  S.laddar = true;
  try {
    if (!S.V) { txt.textContent = 'Startar 3D …'; S.V = await V3D.create(S.wrap.querySelector('.vp')); S.V.onPick = valj; }
    for (const f of lista) {
      if (S.modeller.some(m => m.name === f.name)) taBort(f.name, true);
      txt.textContent = 'Läser ' + f.name + ' …'; await new Promise(r => setTimeout(r, 40));
      const grp = await V3D.loadIfc(S.V, f.bytes, f.name, n => { txt.textContent = 'Läser ' + f.name + ' … ' + n.toLocaleString('sv-SE') + ' element'; });
      S.modeller.push({ name: f.name, grp, on: true });
    }
    ovl.style.display = 'none'; panel(); synlighet();
    const nya = S.modeller.filter(m => lista.some(f => f.name === m.name)).flatMap(m => m.grp.children.filter(x => x.visible));
    // kameran börjar längre bort och åker in medan byggnaden växer fram
    S.V.fit('iso', null, true); const c = S.V.ctl.target.clone(); S.V.cam.position.sub(c).multiplyScalar(1.45).add(c); S.V.ctl.update();
    S.V.fit('iso'); await S.V.buildUp(nya, ordning, 2800);
    APP.toast(lista.length === 1 ? lista[0].name + ' inläst.' : lista.length + ' IFC-filer inlästa.');
  } catch (e) { console.error(e); APP.toast('Kunde inte läsa IFC: ' + (e.message || e)); }
  finally { S.laddar = false; ovl.style.display = 'none'; panel(); }
}

// byggordning: nedifrån och upp, och på varje våning stomme före installationer
const RANG = { 'Bjälklag': 0, 'Stomme': 1, 'Väggar': 2, 'Fönster & dörrar': 3, 'Ytskikt': 4, 'Övrigt': 5, 'Inredning': 6, 'Rör': 7, 'Ventilation': 7, 'Upphängning': 7, 'Värme & kyla': 8, 'Sanitet & don': 8, 'El': 8 };
function stIndex(m) { const md = S.modeller.find(x => x.grp === m.userData.grp); const vs = vaningar(); const i = vs.findIndex(v => v.ids.has((md && md.name) + '#' + m.userData.st)); return i < 0 ? 0 : i; }
const ordning = m => stIndex(m) * 10 + (RANG[m.userData.kat] ?? 5);

function taBort(name, tyst) {
  const i = S.modeller.findIndex(m => m.name === name); if (i < 0) return; const m = S.modeller[i];
  S.V.root.remove(m.grp); m.grp.traverse(o => o.geometry && o.geometry.dispose()); try { m.grp.userData.api.CloseModel(m.grp.userData.model); } catch (e) { /* redan stängd */ }
  S.modeller.splice(i, 1); if (!S.modeller.length) S.V.origo = null; if (!tyst) { S.V.clearHl(); S.val = null; panel(); synlighet(); S.V.render(); }
}

function vaningar() {
  // samma våning i flera filer slås ihop på namn (eller höjd när namnet saknas)
  const m = new Map();
  S.modeller.forEach(md => md.grp.userData.vaningar.forEach(v => { const k = String(v.namn).trim().toLowerCase(); if (!m.has(k)) m.set(k, { k, namn: v.namn, elev: v.elev, ids: new Set() }); m.get(k).ids.add(md.name + '#' + v.id); }));
  return [...m.values()].sort((a, b) => a.elev - b.elev);
}
function synlighet() {
  if (!S.V) return; const vs = S.vaning ? vaningar().find(v => v.k === S.vaning) : null;
  S.modeller.forEach(md => { md.grp.visible = md.on; md.grp.children.forEach(mesh => { const k = mesh.userData.kat; const st = mesh.userData.st; mesh.visible = S.kat[k] !== false && (!vs || !st || vs.ids.has(md.name + '#' + st)); }); });
  S.V.render();
}

function valj(hit) {
  S.V.clearHl(); const box = S.wrap.querySelector('.info');
  if (!hit || !hit.object.userData.grp) { S.val = null; box.style.display = 'none'; return; }
  const grp = hit.object.userData.grp; const eid = grp.userData.eidAt(hit); if (eid == null) return;
  const g = grp.userData.geomOf(hit.object, eid); S.V.highlight(g);
  const i = grp.userData.info(eid); S.val = i;
  const rad = (k, v) => v ? `<tr><td>${k}</td><td>${esc(v)}</td></tr>` : '';
  box.innerHTML = `<button class="x" title="Stäng">×</button><h4>${esc(i.namn || i.typ || 'Element')}</h4><table>${rad('Typ', i.typ)}${rad('Kategori', i.kat)}${rad('Objekttyp', i.objekttyp)}${rad('Beskrivning', i.beskrivning)}${rad('Våning', i.vaning)}${rad('Märkning', i.tag)}${rad('Fil', grp.userData.name)}${rad('GUID', i.guid)}</table>`;
  box.style.display = 'block'; box.querySelector('.x').onclick = () => valj(null);
}

function panel() {
  const P = S.wrap && S.wrap.querySelector('.pan'); if (!P) return;
  const kat = {}; S.modeller.forEach(md => md.grp.children.forEach(m => { kat[m.userData.kat] = (kat[m.userData.kat] || 0) + m.userData.el.length; }));
  const vs = vaningar(); const st = S.modeller.reduce((a, m) => { a.e += m.grp.userData.stats.element; a.t += m.grp.userData.stats.trianglar; return a; }, { e: 0, t: 0 });
  P.innerHTML = `<h5>Modeller</h5>${S.modeller.map(m => `<div class="chip ${m.on ? '' : 'av'}" data-m="${esc(m.name)}"><span class="dot" style="background:${DISC_FARG[m.grp.userData.disciplin] || '#999'}"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.name)}</span><span class="n" data-rm="${esc(m.name)}" title="Ta bort">×</span></div>`).join('')}
    <div class="small mute" style="margin:4px 6px 0">${st.e.toLocaleString('sv-SE')} element · ${Math.round(st.t / 1000).toLocaleString('sv-SE')} tusen trianglar</div>
    ${vs.length ? `<h5>Våningar</h5><div class="chip ${S.vaning ? '' : 'on'}" data-v="">Alla våningar</div>${vs.map(v => `<div class="chip ${S.vaning === v.k ? 'on' : ''}" data-v="${esc(v.k)}">${esc(v.namn)}</div>`).join('')}` : ''}
    <h5>Visa</h5>${KATORD.filter(k => kat[k]).map(k => `<div class="chip ${S.kat[k] === false ? 'av' : ''}" data-k="${esc(k)}"><span class="dot" style="background:${KFARG[k]}"></span>${esc(k)}<span class="n">${kat[k].toLocaleString('sv-SE')}</span></div>`).join('')}
    <h5>Snitt i höjdled</h5><input type="range" id="i3snitt" min="0" max="1000" value="${S.snitt == null ? 1000 : S.snitt}"><div class="small mute" id="i3snittv" style="margin-top:2px">${S.snitt == null ? 'Hela modellen' : ''}</div>
    <h5>Vy</h5><div class="seg"><button data-vy="iso">3D</button><button data-vy="top">Plan</button><button data-vy="front">Fasad</button><button data-vy="side">Gavel</button></div>
    <h5>Animera</h5><div class="seg" style="grid-template-columns:repeat(3,1fr)"><button data-an="bygg" title="Se byggnaden växa fram">Bygg upp</button><button data-an="spräng" class="${S.sprang ? 'on' : ''}" title="Dra isär våningarna">Spräng</button><button data-an="snurra" class="${S.snurra ? 'on' : ''}" title="Låt modellen rotera långsamt">Snurra</button></div>
    <h5>Bild</h5><label class="chip" style="cursor:pointer"><input type="checkbox" id="i3foto" ${S.foto ? 'checked' : ''}> Fotoläge (skuggning i hörn)</label>`;
  P.onclick = e => {
    const rm = e.target.closest('[data-rm]'); if (rm) { e.stopPropagation(); taBort(rm.dataset.rm); if (!S.modeller.length) APP.route(); return; }
    const c = e.target.closest('[data-m]'); if (c) { const m = S.modeller.find(x => x.name === c.dataset.m); m.on = !m.on; panel(); synlighet(); return; }
    const v = e.target.closest('[data-v]'); if (v) { S.vaning = v.dataset.v || null; valj(null); panel(); synlighet(); const md = S.vaning && S.modeller.find(x => x.on); S.V.fit(S.vaning ? 'iso' : 'iso'); return; }
    const k = e.target.closest('[data-k]'); if (k) { S.kat[k.dataset.k] = S.kat[k.dataset.k] === false; panel(); synlighet(); return; }
    const b = e.target.closest('[data-vy]'); if (b) S.V.fit(b.dataset.vy);
    const an = e.target.closest('[data-an]'); if (an) animera(an.dataset.an);
  };
  const r = P.querySelector('#i3snitt'); r.oninput = () => { const b = S.V.bounds(); const v = +r.value; if (v >= 1000) { S.snitt = null; S.V.setClip('y', null); P.querySelector('#i3snittv').textContent = 'Hela modellen'; return; } S.snitt = v; const y = b.min.y + (b.max.y - b.min.y) * v / 1000; S.V.setClip('y', y); P.querySelector('#i3snittv').textContent = 'Snitt på ' + (y - b.min.y).toFixed(2).replace('.', ',') + ' m över lägsta punkt'; };
  P.querySelector('#i3foto').onchange = e => { S.foto = e.target.checked; S.V.setFoto(S.foto); };
}
function animera(vad) {
  const alla = S.modeller.filter(m => m.on).flatMap(m => m.grp.children);
  if (vad === 'bygg') { if (S.sprang) { S.sprang = false; panel(); S.V.explode(alla, stIndex, vaningar().map((v, i) => i), false); } S.V.buildUp(alla.filter(m => m.visible), ordning, 2800); }
  if (vad === 'spräng') { S.sprang = !S.sprang; panel(); S.V.explode(alla, stIndex, vaningar().map((v, i) => i), S.sprang); }
  if (vad === 'snurra') { S.snurra = !S.snurra; S.V.spin(S.snurra); S.V.onSpin = on => { S.snurra = on; panel(); }; panel(); }
}
const KFARG = { 'Väggar': '#ebe7e0', 'Bjälklag': '#b4b1ab', 'Stomme': '#9aa0a6', 'Fönster & dörrar': '#a9c7d6', 'Ytskikt': '#f2f2ee', 'Inredning': '#a47a52', 'Rör': '#c47e52', 'Ventilation': '#c8ccd0', 'Värme & kyla': '#f4f4f2', 'Sanitet & don': '#ffffff', 'El': '#c9b45e', 'Upphängning': '#c3c7cb', 'Övrigt': '#cfcac2' };

function bygg(el) {
  css();
  const w = document.createElement('div'); w.className = 'i3';
  w.innerHTML = `<div class="vp"></div><div class="pan"></div>
    <div class="tb"><button id="i3add" title="Lägg till fler IFC-filer, t.ex. VS, V och K">+ Lägg till IFC</button><button id="i3shot" title="Spara bilden som PNG">Spara bild</button><button id="i3full" title="Helskärm">Helskärm</button></div>
    <div class="info" style="display:none"></div>
    <div class="hint">Dra för att rotera · höger knapp eller två fingrar för att panorera · scrolla för att zooma · klicka på ett element · dubbelklicka för att gå närmare</div>
    <div class="ovl" style="display:none"><div class="spin"></div><div class="t">Läser …</div></div>
    <input type="file" id="i3fil" accept=".ifc,.zip" multiple hidden>`;
  S.wrap = w;
  const inp = w.querySelector('#i3fil'); w.querySelector('#i3add').onclick = () => inp.click(); inp.onchange = () => { if (inp.files.length) laddaFiler([...inp.files], el); inp.value = ''; };
  w.querySelector('#i3shot').onclick = () => S.V && S.V.shot((S.modeller[0] && S.modeller[0].name.replace(/\.ifc$/i, '')) || 'modell');
  w.querySelector('#i3full').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else w.requestFullscreen && w.requestFullscreen(); };
  w.addEventListener('dragover', e => { e.preventDefault(); }); w.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) laddaFiler([...e.dataTransfer.files], el); });
}

async function exempel(el) {
  const namn = ['Exempelhus-A.ifc', 'Exempelhus-VS.ifc']; const lista = [];
  for (const n of namn) { const r = await fetch('exempel/' + n); if (!r.ok) { APP.toast('Exemplet kunde inte hämtas.'); return; } lista.push({ name: n, bytes: new Uint8Array(await r.arrayBuffer()) }); }
  bygg(el); el.appendChild(S.wrap); await laddaBytes(lista, el);
}

APP.mods.ifc3d = {
  title: '3D-modell',
  render(el) {
    css();
    if (S.wrap && S.modeller.length) { el.innerHTML = `<h1 style="margin-bottom:12px">3D-modell</h1>`; el.appendChild(S.wrap); S.V && S.V.render(); return; }
    el.innerHTML = `<h1>3D-modell</h1>
    <div class="i3tom"><div class="kort">
      <div class="small mute" style="letter-spacing:.12em;text-transform:uppercase">IFC till 3D</div>
      <h2>Ladda upp IFC-ritningen och se byggnaden som den blir</h2>
      <p class="mute">Arkitekt, konstruktion, VS och ventilation läses ihop till en modell med verkliga material: betong, puts, glas, koppar, galvat stål och PP. Välj våning, släck kategorier, snitta i höjdled och klicka på ett element för dess egenskaper.</p>
      <div class="dz" id="i3dz"></div>
      <button id="i3ex">Visa exempelhuset</button>
      <p class="small mute" style="margin-top:14px">Filerna läses i webbläsaren och skickas inte till någon server. En zip med flera IFC-filer går också bra.</p>
    </div></div>`;
    APP.dropzone(el.querySelector('#i3dz'), '.ifc,.zip', async files => { el.innerHTML = '<h1 style="margin-bottom:12px">3D-modell</h1>'; bygg(el); el.appendChild(S.wrap); await laddaFiler(files, el); });
    el.querySelector('#i3ex').onclick = () => { el.innerHTML = '<h1 style="margin-bottom:12px">3D-modell</h1>'; exempel(el); };
  },
};
APP.ifc3d = S;
})();
