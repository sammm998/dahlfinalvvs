/* live_mark.js – visar mängdningen av en ritning medan den sker.

   Det som spelas upp är resultatet av den riktiga mätningen, inte en attrapp: samma
   beteckningar, samma hänvisningslinjer, samma rörsträckor och samma skrafferade ytor som
   mängden räknas ur. Stegen följer den ordning mängdaren faktiskt arbetar i:

     1. Bladet läses och skalan fastställs
     2. Skrafferade ytor pekas ut – rör som ritats i konstruktionen ska inte räknas
     3. Beteckningarna hittas, en i taget
     4. Varje beteckning följs längs sin hänvisningslinje fram till sitt rör
     5. Rören ritas upp i kategorifärg medan metrarna räknas

   Ritas på två lager ovanpå sidans egen canvas, så inget av det här rör mätningen. */
(function (root) {
  'use strict';

  const FARG = {
    'Värme': '#dc2626', 'Tappvatten': '#2563eb', 'Spillvatten': '#784818', 'Dagvatten': '#0d9488',
    'Dränvatten': '#65a30d', 'Sprinkler': '#db2777', 'Kyla': '#06b6d4', 'Frikyla': '#0e7490',
    'Tryckluft': '#7c3aed', 'Gas': '#eab308', 'Övrigt': '#64748b',
  };
  const vila = ms => new Promise(r => setTimeout(r, ms));
  const nu = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function ramverk(host) {
    host.innerHTML = '';
    host.classList.add('lm');
    const scen = document.createElement('div');
    scen.className = 'lm-scen';
    const bas = document.createElement('canvas');     // sidan
    const lager = document.createElement('canvas');   // markeringarna
    scen.append(bas, lager);
    const panel = document.createElement('div');
    panel.className = 'lm-panel';
    panel.innerHTML = `<div class="lm-steg" id="lmSteg"></div>
      <div class="lm-tal">
        <div><b id="lmBet">0</b><span>beteckningar</span></div>
        <div><b id="lmKopp">0</b><span>kopplade rör</span></div>
        <div><b id="lmM">0</b><span>meter</span></div>
      </div>
      <div class="lm-kat" id="lmKat"></div>`;
    host.append(scen, panel);
    return { scen, bas, lager, panel };
  }

  /* pdfPage: pdf.js-sida. mk: resultatet från PIPEMARK.mark. raster: skrafferingsmasken (valfri). */
  async function spela(host, pdfPage, mk, opt = {}) {
    const d = ramverk(host);
    const bredd = Math.max(360, Math.min(opt.bredd || host.clientWidth || 900, 1400));
    const vp0 = pdfPage.getViewport({ scale: 1 });
    const skala = bredd / vp0.width;
    const vp = pdfPage.getViewport({ scale: skala });
    const W = Math.round(vp.width), H = Math.round(vp.height);
    for (const c of [d.bas, d.lager]) {
      c.width = W; c.height = H;
      c.style.width = W + 'px'; c.style.height = H + 'px';
    }
    d.scen.style.width = W + 'px';

    const steg = t => { d.panel.querySelector('#lmSteg').textContent = t; };
    const satt = (id, v) => { d.panel.querySelector(id).textContent = v; };
    const px = p => { const v = vp.convertToViewportPoint(p[0], p[1]); return [v[0], v[1]]; };

    // ---- 1. bladet
    steg('Läser bladet …');
    const bc = d.bas.getContext('2d');
    bc.fillStyle = '#fff'; bc.fillRect(0, 0, W, H);
    await pdfPage.render({ canvasContext: bc, viewport: vp }).promise;
    d.bas.classList.add('lm-in');
    await vila(260);

    const g = d.lager.getContext('2d');
    g.clearRect(0, 0, W, H);
    const liv = (mk && mk.live) || { labels: [], kopplingar: [], utan: [] };

    if (opt.skala) steg('Skala ' + opt.skala + ' · ' + (mk.rows || []).length + ' ledningar att följa');
    await vila(240);

    // ---- 2. skrafferade ytor
    if (raster_finns(opt.raster)) {
      steg('Pekar ut skrafferade ytor – rör i konstruktionen räknas inte');
      await mala_raster(g, opt.raster, W, H);
      await vila(420);
    }

    // ---- 3. beteckningarna
    steg('Hittar beteckningar …');
    const etiketter = liv.labels.slice(0, 400);
    const perSteg = Math.max(1, Math.round(etiketter.length / 42));
    for (let i = 0; i < etiketter.length; i += perSteg) {
      for (let j = i; j < Math.min(i + perSteg, etiketter.length); j++) rita_etikett(g, etiketter[j], px);
      satt('#lmBet', Math.min(i + perSteg, etiketter.length));
      await vila(18);
    }
    satt('#lmBet', etiketter.length);
    await vila(260);

    // ---- 4. hänvisningslinjerna
    steg('Följer varje beteckning till sitt rör');
    const kopp = liv.kopplingar.slice(0, 400);
    for (let i = 0; i < kopp.length; i++) {
      rita_koppling(g, kopp[i], px);
      if (i % Math.max(1, Math.round(kopp.length / 36)) === 0) { satt('#lmKopp', i + 1); await vila(16); }
    }
    satt('#lmKopp', kopp.length);
    if (liv.utan.length) {
      for (const u of liv.utan.slice(0, 200)) rita_utan(g, u, px);
    }
    await vila(300);

    // ---- 5. rören
    steg('Mäter rören');
    const rader = (mk.rows || []).filter(r => r.m > 0);
    const runs = mk.runs instanceof Map ? mk.runs : new Map(Object.entries(mk.runs || {}));
    let meter = 0;
    const kat = new Map();
    const takt = Math.max(1, Math.round(rader.length / 60));
    for (let i = 0; i < rader.length; i++) {
      const r = rader[i];
      const segs = runs.get(r.key) || [];
      const f = r.color ? 'rgb(' + r.color.join(',') + ')' : (FARG[r.category] || FARG['Övrigt']);
      for (const [a, b] of segs) rita_ror(g, px(a), px(b), f, r.state === 'granska');
      meter += r.m;
      kat.set(r.category, (kat.get(r.category) || 0) + r.m);
      if (i % takt === 0 || i === rader.length - 1) {
        satt('#lmM', Math.round(meter).toLocaleString('sv-SE'));
        rita_kategorier(d.panel.querySelector('#lmKat'), kat);
        await vila(14);
      }
    }
    satt('#lmM', Math.round(meter).toLocaleString('sv-SE'));
    rita_kategorier(d.panel.querySelector('#lmKat'), kat);

    const gr = rader.filter(r => r.state === 'granska').length;
    steg(etiketter.length + ' beteckningar · ' + kopp.length + ' kopplade rör · '
         + Math.round(meter).toLocaleString('sv-SE') + ' m'
         + (gr ? ' · ' + gr + ' ledningar att granska' : '')
         + (liv.utan.length ? ' · ' + liv.utan.length + ' beteckningar utan rör' : ''));
    host.classList.add('lm-klar');
    return { meter, beteckningar: etiketter.length, kopplade: kopp.length, granska: gr };
  }

  // ---------- ritfunktioner ----------
  function raster_finns(r) { return r && r.mask && r.w && r.h; }

  async function mala_raster(g, raster, W, H) {
    // masken ligger i sin egen upplösning; skala upp den med en hjälpcanvas
    const h = document.createElement('canvas');
    h.width = raster.w; h.height = raster.h;
    const hc = h.getContext('2d');
    const bild = hc.createImageData(raster.w, raster.h);
    for (let i = 0, p = 0; i < raster.mask.length; i++, p += 4) {
      if (raster.mask[i]) { bild.data[p] = 120; bild.data[p + 1] = 130; bild.data[p + 2] = 150; bild.data[p + 3] = 72; }
    }
    hc.putImageData(bild, 0, 0);
    const start = nu();
    return new Promise(klar => {
      const steg = () => {
        const t = Math.min(1, (nu() - start) / 420);
        g.save();
        g.globalAlpha = t;
        g.drawImage(h, 0, 0, W, H);
        g.restore();
        if (t < 1) requestAnimationFrame(steg); else klar();
      };
      requestAnimationFrame(steg);
    });
  }

  function rita_etikett(g, l, px) {
    const [x, y] = px(l.c);
    g.save();
    g.fillStyle = 'rgba(0,119,200,.14)';
    g.strokeStyle = '#0077c8';
    g.lineWidth = 1;
    const w = Math.max(16, (l.text || '').length * 4.6), h = 9;
    g.beginPath();
    if (g.roundRect) g.roundRect(x - w / 2, y - h / 2, w, h, 3);
    else g.rect(x - w / 2, y - h / 2, w, h);
    g.fill(); g.stroke();
    g.restore();
  }

  function rita_koppling(g, k, px) {
    const a = px(k.fran), b = px(k.till);
    g.save();
    g.strokeStyle = k.hur === 'hänvisningslinje' ? 'rgba(14,116,144,.75)' : 'rgba(234,88,12,.7)';
    g.lineWidth = 0.9;
    if (k.hur !== 'hänvisningslinje') g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
    g.fillStyle = g.strokeStyle;
    g.beginPath(); g.arc(b[0], b[1], 1.9, 0, 6.2832); g.fill();
    g.restore();
  }

  function rita_utan(g, u, px) {
    const [x, y] = px(u.c);
    g.save();
    g.strokeStyle = '#c8102e'; g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(x - 3.5, y - 3.5); g.lineTo(x + 3.5, y + 3.5);
    g.moveTo(x + 3.5, y - 3.5); g.lineTo(x - 3.5, y + 3.5); g.stroke();
    g.restore();
  }

  function rita_ror(g, a, b, farg, granska) {
    g.save();
    g.strokeStyle = farg;
    g.lineWidth = 2.6;
    g.lineCap = 'round';
    g.globalAlpha = granska ? 0.55 : 0.92;
    if (granska) g.setLineDash([5, 3]);
    g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
    g.restore();
  }

  function rita_kategorier(box, kat) {
    const rader = [...kat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    box.innerHTML = rader.map(([k, m]) =>
      `<span class="lm-chip"><i style="background:${FARG[k] || FARG['Övrigt']}"></i>${k} ${Math.round(m).toLocaleString('sv-SE')} m</span>`).join('');
  }

  root.LIVEMARK = { spela, FARG };
})(typeof window !== 'undefined' ? window : globalThis);
