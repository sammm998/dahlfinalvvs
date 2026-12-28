/* mod_projektering.js – Projektering från IFC (Kalkyo VVS) inne i Dahl Kalkylportalen.
   Verktyget körs oförändrat i projektering/vvs/ och hålls vid liv mellan vyerna, så att en inläst IFC inte läses om.
   Portalen väljer vy (Ritning 2D/3D, rum, effekt, radiatorer, rör …) och för över resultaten till Dahls moduler:
   radiatorerna till Radiatorkors → Altech, rören (värme, tappvatten, spillvatten) till Mängdning & offert. */
(function () {
  const { esc, $ } = APP;
  const VIEWS = [
    ['ritning', 'Ritning & beräkning', '2D · 3D'], ['rum', 'Rumsförteckning'], ['effekt', 'Effektbehov'], ['rad', 'Radiatorer'],
    ['ror', 'Värmerör'], ['pen', 'Genomföringar'], ['vent', 'Ventilation & don'], ['kyla', 'Kylberäkning'],
    ['tapp', 'Tappvatten'], ['san', 'Sanitet & spillvatten'], ['export', 'Export'], ['inst', 'Inställningar']];
  let host = null, frame = null, cur = 'ritning', projName = '', pending = false, lastId = null;

  const win = () => { try { return frame && frame.contentWindow; } catch (e) { return null; } };
  const doc = () => { try { return frame && frame.contentDocument; } catch (e) { return null; } };
  const D = () => { const w = win(); return w && w.VVSAPP && w.VVSAPP.P && w.VVSAPP.P.D; };

  function ensure() {
    if (host) return;
    host = document.createElement('section'); host.id = 'projHost'; host.hidden = true;
    host.innerHTML = `<div class="pj-bar"><div><b id="pjT">Projektering från IFC</b> <span class="mute small" id="pjP"></span>
        <span class="small mute" title="Resultatet är ett underlag för mängd och offert. Det ersätter inte projektörens handlingar.">· Kalkylstöd, inte projektering eller bygghandling</span></div>
      <div class="row"><button id="pjAnim" hidden title="Spela upp hur byggnaden byggs upp ur IFC-modellen">▶ Byggnationen</button><span class="small mute">Till Dahl:</span>
      <button id="pjRad" title="Radiatorerna från projekteringen korsas mot Altech med Dahls regler (Golden Standard)">Radiatorer → Altech</button>
      <button id="pjMangd" class="pri" title="Rör per system, material och dimension blir mängdlista och offert med kundens priser">Rör → Mängdning &amp; offert</button></div></div>
      <iframe id="pjF" title="Projektering (IFC)" src="projektering/vvs/index.html" allow="clipboard-write; fullscreen"></iframe>`;
    const main = $('#main'); main.parentNode.insertBefore(host, main.nextSibling);
    frame = host.querySelector('#pjF');
    frame.addEventListener('load', () => hook());
    $('#pjRad', host).onclick = toRadiator; $('#pjMangd', host).onclick = toMangd; $('#pjAnim', host).onclick = () => animate(true);
    window.addEventListener('message', e => {
      const d = e.data || {}; if (!frame || e.source !== frame.contentWindow) return;
      if (d.type === 'kalkyo-project') { projName = d.name || ''; $('#pjP', host).textContent = projName ? '· ' + projName : '';
        const w = win(); $('#pjAnim', host).hidden = !(w && w.APP && w.APP.ifcMeshes);
        if (pending && d.id && d.id !== lastId) { pending = false; animate(false); } lastId = d.id; }
      if (d.type === 'kalkyo-nav' && typeof d.id === 'string' && d.id.startsWith('vvs-')) location.hash = '#proj-' + d.id.slice(4).replace(/^3d-.*/, 'ritning');
    });
  }
  // Verktygets egna flikar döljs: portalens meny väljer vy
  function hook() {
    const d = doc(); if (!d || d.documentElement.dataset.dahl) return; d.documentElement.dataset.dahl = '1';
    const st = d.createElement('style'); st.textContent = '#tabs{display:none!important}' +
      // Dahls färger och typsnitt i verktyget
      ':root{--bg:light-dark(#ffffff,#08131c);--ink:light-dark(#0b1b28,#e7f0f6);--mute:light-dark(#53636f,#93a9b8);--panel:light-dark(#eef3f7,#0d1e2b);--line:light-dark(#0b1b28,#2a4558);--edge:light-dark(#d3dee6,#1f3647);--none:light-dark(#f4f7fa,#0b1924)}' +
      'body{font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
      'button:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid #00AEEF!important;outline-offset:2px}' +
      '.pri,button.pri{background:linear-gradient(180deg,#2ec8ff,#00AEEF)!important;color:#042636!important;border-color:transparent!important;font-weight:600}' +
      '.seg button[aria-pressed=true]{background:#00182a!important;color:#fff!important}' +
      // Dahl-identitet (inte Kalkyo): blå markering i stället för gul, lugnare 3D
      ':root{--sel:#00AEEF}' +
      '.v3help{display:none!important}' +
      '.v3bar{border-color:rgba(0,174,239,.3)!important}' +
      '.v3bar .seg button[aria-pressed=true]{background:#00AEEF!important;color:#00182a!important;box-shadow:0 0 12px -2px rgba(0,174,239,.7)!important}' +
      '.v3find button{background:#00AEEF!important;color:#00182a!important}' +
      '#v3tour[aria-pressed=true]{background:#00AEEF!important;color:#00182a!important}' +
      // trimma 3D till det relevanta: dölj minikarta, navigeringsknappar, förklaring och Sektion
      '.v3map,.v3pad,.legend,#bsec{display:none!important}' +
      // inbäddad i plattformen: plattformens marinblå i stället för portalens ljusblå
      (document.documentElement.classList.contains('embed') ?
        ':root{--sel:#004976}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Helvetica,Arial,sans-serif}' +
        '.pri,button.pri,#empty .emptybox button,.v3find button{background:linear-gradient(180deg,#0a5a8f,#004976)!important;color:#fff!important;border-color:#004976!important}' +
        '.seg button[aria-pressed=true],.v3bar .seg button[aria-pressed=true],#v3tour[aria-pressed=true]{background:#0d0d0d!important;color:#fff!important;box-shadow:none!important}' +
        'button:focus-visible,select:focus-visible,input:focus-visible{outline-color:#0d0d0d!important}' +
        '#empty .emptybox{background:#fff;border-color:#ececec}' +
        'button,.btn{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;letter-spacing:.14em;text-transform:uppercase;font-weight:500}' +
        'h1,h2,h3{font-weight:500}' : '');
    d.head.appendChild(st);
    // Vision-läget saknar stabil selektor – dölj via text medan 3D-baren byggs
    const hideVision = () => { try { d.querySelectorAll('.v3bar button,.seg button').forEach(b => { if ((b.textContent || '').trim() === 'Vision') b.style.display = 'none'; }); } catch (e) {} };
    [150, 600, 1500, 3000, 6000].forEach(ms => setTimeout(hideVision, ms));
    // uppladdning av IFC: byggnationsanimeringen startar när användaren kör "Räkna fram allt"
    d.addEventListener('click', e => { if (!e.target.closest || !e.target.closest('#nrun') || !window.BUILDANIM) return;
      const nm = (d.querySelector('#nname') || {}).value || 'modellen'; pending = true; lastId = (win().VVSAPP && win().VVSAPP.P && win().VVSAPP.P.id) || lastId;
      BUILDANIM.waiting(host, 'Läser in ' + nm, () => { const t = (d.querySelector('#nlog') || {}).textContent || ''; if (/\nFel:|^Fel:/.test(t)) { pending = false; setTimeout(() => BUILDANIM.close(), 2500); } return t; }); }, true);
    select(cur);
  }
  function select(t) {
    cur = t; let n = 0; clearInterval(select.iv);
    const go = () => { const d = doc(); const b = d && d.getElementById('tab-' + t); if (!b) return ++n > 200 ? clearInterval(select.iv) : null;
      clearInterval(select.iv); hook(); if (b.getAttribute('aria-selected') !== 'true') b.click(); };
    go(); select.iv = setInterval(go, 150);
  }
  function show(on) { ensure(); host.hidden = !on; $('#main').hidden = on; document.body.classList.toggle('pj', on); }

  // ---------- radiatorer → Radiatorkors → Altech ----------
  // Purmo Compact typ/höjd/längd skrivs i TT-HLL (t.ex. 22-612 = typ 22, H600, L1200) som Dahls radiatormotor läser.
  function radLines() {
    const d = D(); if (!d || !d.rad) return null; const dd = doc();
    const alt = ((dd && dd.querySelector('[data-alt="rad"]')) || {}).value || 'A';
    const rad = d.rad[alt] || d.rad.A || {}; const rooms = new Map((d.rooms || []).map(r => [r.n, r])); const out = [];
    const cnt = {};
    for (const [rn, list] of Object.entries(rad)) for (const x of list || []) {
      const r = rooms.get(rn) || {}; const plats = [rn, r.nm].filter(Boolean).join(' ');
      let code = '';
      if ((x.fam === 'C' || x.fam === 'CV') && x.typ && x.h && x.L) { const h = Math.round(x.h / 100), l = Math.floor(x.L / 100); code = ` ${x.typ}-${h}${String(l).padStart(2, '0')}`; }
      const text = `${x.name}${code}${x.L && x.L % 100 ? ' (L' + x.L + ')' : ''}`;
      const k = text + '|' + plats; cnt[k] = cnt[k] || { text, plats, n: 0, P: 0 }; cnt[k].n++; cnt[k].P += x.P || 0;
    }
    for (const c of Object.values(cnt)) out.push(`${c.n} st ${c.text} ${c.plats}`.trim());
    return { alt, lines: out };
  }
  function toRadiator() {
    const r = radLines(); if (!r || !r.lines.length) return APP.toast('Inga radiatorer ännu – läs in en IFC och räkna projektet först.');
    APP.mods.radiator.importLines(r.lines, `Projektering (IFC)${projName ? ' – ' + projName : ''}, alternativ ${r.alt}`, projName || 'Projektering');
    location.hash = '#radiator';
  }

  // ---------- rör → Mängdning & offert ----------
  const L3 = pts => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1], p[2] - pts[i][2]), 0);
  function pipes() {
    const d = D(); if (!d) return null; const dd = doc(); const out = {};
    const add = (sys, mat, dn, m, src) => { if (!(m > 0) || !dn) return; const k = sys + '|' + mat + '|' + dn; const o = out[k] || (out[k] = { sys, mat, dn: +dn, m: 0, src }); o.m += m; };
    // värme (samma summering som verktygets flik Värmerör: fram + retur)
    const alt = ((dd && dd.querySelector('[data-alt="ror"]')) || {}).value || 'A'; const p = (d.pipe || {})[alt] || (d.pipe || {}).A;
    if (p) { for (const s of p.segs || []) add('VS1', 'S13', s[6], 2 * Math.hypot(s[3] - s[0], s[4] - s[1], s[5] - s[2]), 'Värmerör');
      for (const t of p.drops || []) add('VS1', 'S13', t.D, 2 * L3(t.pts), 'Värmerör');
      for (const m of d.manPipes || []) if (m.sys === 'F' || m.sys === 'R') add('VS1', 'S13', m.d, m.len || 0, 'Värmerör'); }
    // tappvatten: PEX till tappställen, stammar
    for (const l of (d.tapp && d.tapp.lines) || []) if (l.pts && l.pts.length > 1) add((l.t || 'KV') + '1', l.pex ? 'X3' : 'P5', l.D, L3(l.pts), 'Tappvatten');
    // spillvatten
    for (const l of (d.san && d.san.lines) || []) if (l.t === 'S' && l.pts && l.pts.length > 1) add('S1', 'P3', l.D, L3(l.pts), 'Spillvatten');
    return Object.values(out).map(o => ({ ...o, m: Math.round(o.m * 10) / 10 }));
  }
  function toMangd() {
    const list = pipes(); if (!list || !list.length) return APP.toast('Inga rör beräknade ännu – läs in en IFC och räkna projektet först.');
    const name = projName || 'Projektering från IFC';
    APP.mods.mangd.importProjektering({ name, pipes: list, info: list.length + ' rör per system/material/dimension ur projekteringen' });
    location.hash = '#mangd';
  }


  // ---------- byggnationsanimering ur den inlästa IFC-modellen ----------
  function animate(manual) {
    const w = win(); const meshes = w && w.APP && w.APP.ifcMeshes ? w.APP.ifcMeshes() : null;
    if (!window.BUILDANIM) return; if (!meshes || !meshes.length) { BUILDANIM.close(); if (manual) APP.toast('Ingen 3D-geometri i projektet – läs in IFC-filen igen.'); return; }
    const d = D() || {}; const rooms = (d.rooms || []).length, kw = (d.rooms || []).reduce((s, r) => s + (r.ef || 0), 0) / 1000;
    const rad = Object.values((d.rad || {}).A || {}).reduce((s, l) => s + (l || []).length, 0); const pp = pipes() || []; const m = pp.reduce((s, p) => s + p.m, 0);
    const nf = APP.nf0 || new Intl.NumberFormat('sv-SE');
    BUILDANIM.play(host, meshes, { title: 'Bygger ' + (projName || 'byggnaden'), toThree: w.VVS && w.VVS.toThree, doneTitle: projName || 'Byggnaden är inläst',
      doneText: 'Rum, effektbehov, radiatorer och rör är framräknade ur modellen.', autoClose: manual ? 0 : 6000,
      figures: [[nf.format(rooms), 'rum'], [(APP.nf1 || nf).format(kw) + ' kW', 'effektbehov'], [nf.format(rad), 'radiatorer'], [nf.format(m) + ' m', 'rör till Dahl']].filter(f => !/^0( |$)/.test(f[0])) });
  }
  for (const [id, label] of VIEWS) APP.mods['proj-' + id] = { title: label, render(el) { el.innerHTML = ''; show(true); select(id); } };
  APP.mods.projektering = APP.mods['proj-ritning'];
  APP.projektering = { views: VIEWS, radLines, pipes, animate, get frame() { return frame; } };

  // andra moduler: verktyget göms men lever kvar
  const route = APP.route;
  APP.route = () => { const r = (location.hash || '').slice(1); if (!/^proj/.test(r) && host) show(false); route(); };
})();
