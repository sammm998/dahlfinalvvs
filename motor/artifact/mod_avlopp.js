/* mod_avlopp.js – Prefab Avlopp (avloppsgrodor). Ny produkttyp i Smart Hangers-ramen.
   Referensfall typ 1 och typ 3 med stycklistor ur Knappens produktionsritningar (Dahls datakatalog, inte koden).
   Kalkyl: material netto → + materialpåslag → + svets × svetspris → tillverkningskostnad → ÷(1−TG), avrundat uppåt.
   Med Knappens stycklistor inlästa reproduceras deras facit per typ; det visas i typvyn.
   Rad-för-rad-priser, anslutningsval och positioner är redigerbara (Knappens kan korrigera).
   Arbetsmaterial och teknisk hypotes – inte produktionsklar geometri. Underlag tillhör Knappens Prefab AB.
   Påslag, svetspris, timkostnad och TG är tillverkarens och syns bara för tillverkaren (krav 11.19). De ligger på
   servern (/api/avlopp), inte här eller i datapaketet; övriga får priset per groda räknat av servern. */
{
const { esc, kr, nf0, nf1, $ } = APP;
const AV = APP.mods.avlopp = {};

const S = AV.st = Object.assign(
  { prissrc: 'facit', view: 'typ1', cust: 'Exempelkund', ovr: {}, val: {} },
  APP.load('avlopp', {}));
S.ovr = S.ovr || {}; S.val = S.val || {};
S.forfragan = S.forfragan || { projekt: '', kund: '' };
S.underlag = S.underlag || [];   // inlästa blad: namn, skala, spillvattenstråk
// Tillverkarens parametrar sparas aldrig i webbläsaren; äldre sparade värden tas bort här.
['paslag', 'svetspris', 'timkostnad', 'tg'].forEach(k => { delete S[k]; });
const persist = () => APP.save('avlopp', { prissrc: S.prissrc, view: S.view, ovr: S.ovr, val: S.val,
  forfragan: S.forfragan, underlag: S.underlag });

const GRODTYP = [
  { namn: 'Filigrangroda', andel: '50–60 %', metod: 'Gjuts in på filigranbjälklag', prio: 1, txt: 'Standardfallet: läge, fall och avsättningar mot bjälklaget.' },
  { namn: 'Fotgroda', andel: 'ca 20 %', metod: 'Gjuts in i plattan på betongfabrik', prio: 2, txt: 'Påsvetsade distanser ger fallet; IFC till betongfabrik och plattkonstruktör.' },
  { namn: 'Undertaksgroda', andel: '20–25 %', metod: 'Ljuddämpad plast (Silent) under bjälklaget', prio: 3, txt: 'Fäst- och gjutplatta skjuts fast i taket.' },
  { namn: 'ROT-start', andel: '–', metod: 'Del-prefab: muff, platta och böj', prio: '–', txt: 'Ingen full geometri; tillval brandstrypare.' }
];

// Anslutningsval per groda (tekniska val modulen måste kunna registrera).
const VAL = {
  wc: { namn: 'WC-anslutning', opt: ['Slätände 110 mm', '125 mm WC-stos'] },
  sju: { namn: '75 mm-anslutning', opt: ['TM', 'TS', 'DM'] },
  form: { namn: 'Förminskning 50 mm', opt: ['Liggande', 'Stående'] }
};

// Stycklistorna för referensfallen (typ 1 och typ 3) är Knappens underlag och hör inte hemma i koden: de ligger i
// Dahls datakatalog som data/avlopp_typer.json och läses in när modulen öppnas. Utan filen visas typerna tomma,
// med en rad som säger varför, i stället för påhittade stycklistor.
const TYPER = {
  typ1: { key: 'typ1', namn: 'Typ 1', grod: 'Filigrangroda', svets: 0, facitMat: 0, facitPris: null, antal: 0, pos: [] },
  typ3: { key: 'typ3', namn: 'Typ 3', grod: 'Filigrangroda', svets: 0, facitMat: 0, facitPris: null, antal: 0, pos: [] }
};
AV.typerLaddade = false;
AV.laddaTyper = () => AV._typer || (AV._typer = APP.getJSON('data/avlopp_typer.json').then(d => {
  for (const k of Object.keys((d && d.typer) || {})) TYPER[k] = Object.assign(TYPER[k] || {}, d.typer[k]);
  AV.facitOrder = d.order || null;
  AV.typerLaddade = true;
}).catch(() => { AV.typerLaddade = false; }));

// Behörighet och tillverkarens parametrar (11.19). AV.P är parametrarna för tillverkaren, annars null.
AV.beh = null; AV.P = null; AV.serverPris = {};
const API = (m, path, body) => APP.crm(m, path, body, '/api/avlopp');
AV.laddaBeh = () => AV._beh || (AV._beh = API('GET', '/behorighet').then(async b => {
  AV.beh = b;
  if (b.tillverkare) { const r = await API('GET', '/parametrar'); AV.P = r.parametrar; }
}).catch(() => { AV.beh = { tillverkare: false, parametrar_satta: false, fel: true }; }));
const ar = () => !!(AV.beh && AV.beh.tillverkare);
const prisNyckel = (mat, svets) => (Math.round(mat * 100) / 100) + '|' + svets;
// Priser som servern ska räkna för den som inte är tillverkare; hämtas efter ritningen och ritar om.
function hamtaPriser(el, typer) {
  if (ar() || !AV.beh || !AV.beh.parametrar_satta) return;
  const saknas = [];
  typer.forEach(t => { const k = kalk(t); const n = prisNyckel(k.mat, k.svets); if (!(n in AV.serverPris) && k.mat > 0) saknas.push({ nyckel: n, material: k.mat, svetsar: k.svets }); });
  if (!saknas.length) return;
  saknas.forEach(x => { AV.serverPris[x.nyckel] = null; });
  API('POST', '/pris', { rader: saknas }).then(r => { Object.assign(AV.serverPris, r.priser || {}); AV.render(el); }).catch(() => {});
}

// Prislista (art.nr → netto). Redigerbar i stycklistan; persisteras.
const PRIS = AV.pris = APP.load('avlopp.pris', {});
const savePris = () => APP.save('avlopp.pris', PRIS);

// korrigeringar (Knappens kan ändra antal/kapmått/svets)
const ovrOf = t => (S.ovr[t.key] = S.ovr[t.key] || { pos: {}, svets: null });
const getAnt = (t, r) => { const o = ovrOf(t).pos[r.p]; return o && o.ant != null ? o.ant : r.ant; };
const getMm = (t, r) => { const o = ovrOf(t).pos[r.p]; return o && o.mm != null ? o.mm : r.mm; };
const getSvets = t => { const s = ovrOf(t).svets; return s != null ? s : t.svets; };

function rorMeter(t) {
  const g = {};
  t.pos.forEach(r => { if (r.dim) g[r.dim] = (g[r.dim] || 0) + getMm(t, r) * getAnt(t, r); });
  const out = {}; for (const d in g) out[d] = Math.ceil(g[d] / 100) / 10;
  return out;
}
function sumRader(t) {
  let s = 0; const rm = rorMeter(t);
  t.pos.forEach(r => { if (!r.dim) s += (PRIS[r.art] || 0) * getAnt(t, r); });
  for (const d in rm) { const art = t.pos.find(r => r.dim == d); if (art) s += (PRIS[art.art] || 0) * rm[d]; }
  return s;
}
function kalk(t) {
  const matBer = sumRader(t);
  const mat = S.prissrc === 'ber' && matBer > 0 ? matBer : t.facitMat;
  const svets = getSvets(t);
  const P = AV.P;
  if (!P) {   // inte tillverkare, eller parametrarna inte inlagda: bara priset, räknat av servern
    const pris = AV.serverPris[prisNyckel(mat, svets)];
    return { matBer, matFacit: t.facitMat, mat, svets, pls: null, sv: null, tillv: null, tg: null, pris: pris == null ? null : pris, tgKr: null, timmar: null };
  }
  const pls = mat * P.paslag / 100;
  const sv = svets * P.svetspris;
  const tillv = mat + pls + sv;
  const tg = P.tg / 100;
  const pris = Math.ceil(tillv / (1 - tg));
  return { matBer, matFacit: t.facitMat, mat, svets, pls, sv, tillv, tg, pris, tgKr: pris - tillv, timmar: sv / P.timkostnad };
}
AV.kalk = kalk; AV.rorMeter = rorMeter;

const kr2 = v => v == null || isNaN(v) ? '–' : v.toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr';
function dl(name, rows) {
  const csv = rows.map(r => r.map(c => { const s = String(c ?? ''); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(';')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })); a.download = name; a.click();
}

AV.render = (el) => {
  // Knappens stycklistor läses in första gången; sedan ritas vyn om med dem.
  if (!AV._typer) { AV.laddaTyper().then(() => { if (el.isConnected !== false) AV.render(el); }); }
  if (!AV._beh) { AV.laddaBeh().then(() => { if (el.isConnected !== false) AV.render(el); }); }
  if (!ar() && S.view === 'param' && !(AV.beh && AV.beh.admin)) S.view = 'typ1';
  // Antal som satts från förslaget ligger i sparat läge; TYPER byggs om vid varje sidladdning.
  if (S.val.antal) { TYPER.typ1.antal = S.val.antal.typ1; TYPER.typ3.antal = S.val.antal.typ3; }
  const types = Object.values(TYPER);
  const proj = types.map(t => ({ t, k: kalk(t) }));
  const orderv = proj.every(x => x.k.pris != null) ? proj.reduce((s, x) => s + x.k.pris * x.t.antal, 0) : null;
  const tgTot = ar() && AV.P ? proj.reduce((s, x) => s + x.k.tgKr * x.t.antal, 0) : null;
  hamtaPriser(el, types);
  const tgTxt = AV.P ? ' vid TG ' + nf0.format(AV.P.tg) + ' %' : '';
  const utanParam = AV.beh && !AV.beh.parametrar_satta
    ? `<div class="note" style="margin-top:10px"><div>${ar() ? 'Lägg in dina kalkylparametrar under <b>Parametrar</b> så räknas priserna.' : 'Tillverkaren har inte lagt in sina kalkylparametrar än; priset per groda visas när de finns.'}</div></div>` : '';
  const svTot = proj.reduce((s, x) => s + x.k.svets * x.t.antal, 0);
  const grodor = proj.reduce((s, x) => s + x.t.antal, 0);

  el.innerHTML = `
  <div class="head"><div><h1>Prefab Avlopp</h1>
    <p>Kundens ritning → prefabricerad avloppsgroda: mängdning, stycklista, svetsar och kalkyl i samma flöde som Smart Hangers. Referensfall <b>typ 1 och typ 3</b> mot Knappens facit.${AV.typerLaddade ? '' : ' <span class="mute">Knappens stycklistor (data/avlopp_typer.json) är inte inlästa – ladda upp Dahls datapaket under Data &amp; antaganden.</span>'} Tillverkas och godkänns av Knappens Prefab AB.</p></div>
</div>

  <div class="grid g4" style="margin:14px 0">
    <div class="card kpi"><div class="v">${nf0.format(grodor)}</div><div class="l">grodor i projektet (${types.map(t => t.antal + '× ' + t.namn.replace(/^\S+ (?=Typ)/, '')).join(', ')})</div></div>
    <div class="card kpi"><div class="v">${orderv == null ? '–' : kr(orderv)}</div><div class="l">ordervärde${tgTxt}</div></div>
    ${tgTot != null ? `<div class="card kpi"><div class="v">${kr(tgTot)}</div><div class="l">täckningsbidrag totalt (syns bara för tillverkaren)</div></div>` : ''}
    <div class="card kpi"><div class="v">${nf0.format(svTot)} st</div><div class="l">spegelsvetsar (en per skarv)</div></div>
  </div>

  ${utanParam}
  <div class="tabs" id="tabs"></div><div id="tab"></div>`;

  const flikar = [['underlag', 'Underlag'], ['typ1', 'Typ1'], ['typ3', 'Typ3'], ['projekt', 'Projekt & order'], ['grodtyper', 'Grodtyper']];
  if (ar() || (AV.beh && AV.beh.admin)) flikar.push(['param', 'Parametrar']);
  APP.tabs($('#tabs', el), flikar, S.view, k => { S.view = k; persist(); AV.render(el); });
  const T = $('#tab', el);
  if (S.view === 'underlag') underlagView(T, el);
  else if (S.view === 'typ1') typView(T, TYPER.typ1, el);
  else if (S.view === 'typ3') typView(T, TYPER.typ3, el);
  else if (S.view === 'projekt') projView(T, proj, orderv, tgTot);
  else if (S.view === 'grodtyper') grodView(T);
  else paramView(T, el);
};


// ---------------- Underlag: förfrågan och import (steg 1 och 2 i flödet) ----------------
// Ritningen läses med samma kedja som mängdningsmodulen - extractPage, kalibrering, OCR av SHX-text,
// skrafferingen ur den renderade sidan och till sist pipe_marker. Skillnaden är vad som behålls:
// bara spillvattenstråken, för det är de som blir grodor. Inget mängdas som ligger i en skrafferad yta.
function spillUr(mk) {
  return (mk.rows || []).filter(r => r.category === 'Spillvatten').map(r => ({
    display: r.display, sys: r.sys, dn: r.dn, m: Math.round((r.m || 0) * 100) / 100,
  })).filter(r => r.m > 0);
}

// Segmenten bakom raderna, i meter, så att stråken kan grupperas. En punkt i PDF:en är en typografisk
// punkt; skalan 1:50 betyder att en sådan punkt är 50 punkter i verkligheten, och 1 punkt är 25,4/72 mm.
const PT2M = 0.0254 / 72;
function segmentUr(mk, skala) {
  const ut = [];
  if (!mk.runs || typeof mk.runs.forEach !== 'function') return ut;
  const rad = new Map((mk.rows || []).map(r => [r.key, r]));
  mk.runs.forEach((segs, key) => {
    const r = rad.get(key);
    if (!r || r.category !== 'Spillvatten') return;
    for (const [a, b] of segs) ut.push({
      a: [a[0] * PT2M * skala, a[1] * PT2M * skala],
      b: [b[0] * PT2M * skala, b[1] * PT2M * skala],
      dn: r.dn, display: r.display,
    });
  });
  return ut;
}

async function lasUnderlag(files, st, el) {
  if (!window.PDF2DXF || !window.PIPEMARK) {
    APP.toast('Ritningsläsningen är inte laddad i den här vyn'); return;
  }
  for (const f of files) {
    try {
      if (/\.dxf$/i.test(f.name) && window.DXFREAD) {
        st.textContent = f.name + ' – läser DXF och följer rören';
        const pg = DXFREAD.parse(await f.text()); const sc = pg.scaleInfo.scale; const mk = PIPEMARK.mark(pg, sc, {}, null);
        S.underlag.push({ namn: f.name.replace(/\.dxf$/i, ''), skala: sc, skalaKalla: 'DXF-modell i verklig storlek', skrafferat: null, spill: spillUr(mk), ror: (mk.rows || []).length, segment: segmentUr(mk, sc) });
        continue;
      }
      const doc = await APP.openPdf(f);
      for (let i = 1; i <= doc.numPages; i++) {
        const vart = f.name + ': blad ' + i + '/' + doc.numPages;
        st.textContent = vart + ' …';
        const pdfSida = await doc.getPage(i);
        const pg = await PDF2DXF.extractPage(APP.pdfjs(), doc, i);

        // Beteckningar som bara är ritade streck måste läsas som text, annars kan inget rör namnges
        if (APP.autoOcr) await APP.autoOcr(pg, pdfSida, m => st.textContent = vart + ' – ' + m);

        // Rör inne i skrafferade ytor är konstruktion, inte installation, och ska inte mängdas
        let raster = null;
        if (window.HATCH) {
          st.textContent = vart + ' – läser skrafferade ytor';
          try { raster = await HATCH.fromPage(pdfSida); }
          catch (e) { console.warn('Skrafferingen kunde inte läsas ur bilden:', e); }
        }

        const cal = PDF2DXF.calibrateFromLabels(pg);
        const rs = PDF2DXF.resolveScale(pg, cal);
        const sc = rs.scale || 100;
        st.textContent = vart + ' – följer rören';
        const mk = PIPEMARK.mark(pg, sc, {}, raster);
        const spill = spillUr(mk);

        S.underlag.push({
          namn: f.name.replace(/\.pdf$/i, '') + (doc.numPages > 1 ? ' s' + i : ''),
          skala: sc, skalaKalla: rs.source || 'okänd',
          skrafferat: raster ? Math.round((raster.andel || 0) * 1000) / 10 : null,
          spill, ror: (mk.rows || []).length,
          segment: segmentUr(mk, sc),
        });
      }
    } catch (e) {
      console.error(e);
      APP.toast('Kunde inte läsa ' + f.name + ': ' + e.message);
    }
  }
  st.textContent = '';
  persist();
  AV.render(el);
}

function underlagView(T, el) {
  const u = S.underlag;
  const stracken = u.flatMap(b => b.spill);
  const meter = stracken.reduce((a, r) => a + r.m, 0);
  const dims = [...new Set(stracken.map(r => r.dn).filter(Boolean))].sort((a, b) => a - b);

  T.innerHTML = `
  <div class="card"><h3>Förfrågan</h3>
    <p class="small mute">Projektet och kunden följer med vidare till order och montörslänk, samma fält som i Smart Hangers.</p>
    <div class="row" style="gap:10px;flex-wrap:wrap">
      <label class="small">Projekt<br><input id="fProj" value="${esc(S.forfragan.projekt)}" placeholder="Projekt, etapp 1" style="width:16em"></label>
      <label class="small">Kund<br><input id="fKund" value="${esc(S.forfragan.kund)}" placeholder="Knappens Prefab AB" style="width:16em"></label>
    </div>
  </div>

  <div class="card" style="margin-top:14px"><h3>Import av underlag</h3>
    <p class="small mute">Ritningen läses med samma kedja som mängdningen: skalan kalibreras ur ritningens egna mått,
    beteckningar som är ritade streck läses som text, och rör inne i skrafferade ytor räknas inte - de är konstruktion.
    Av allt som hittas behålls spillvattenstråken, för det är de som blir grodor.</p>
    <div id="dzA" class="drop"><b>Släpp ritningen här</b><div class="small mute">PDF med vektorinnehåll eller konsultens DXF</div></div>
    <div id="dzAs" class="small mute" style="margin-top:8px"></div>
  </div>

  ${u.length ? `<div class="card" style="margin-top:14px"><h3>Inläst</h3>
    <div class="grid g4" style="margin-bottom:12px">
      <div class="card kpi"><div class="v">${nf0.format(u.length)}</div><div class="l">blad</div></div>
      <div class="card kpi"><div class="v">${nf1.format(meter)} m</div><div class="l">spillvatten</div></div>
      <div class="card kpi"><div class="v">${nf0.format(stracken.length)}</div><div class="l">stråk</div></div>
      <div class="card kpi"><div class="v">${dims.length ? dims.join(', ') : '–'}</div><div class="l">dimensioner</div></div>
    </div>
    <div class="tblwrap"><table><thead><tr><th>Blad</th><th class="n">Skala</th><th>Skalan ur</th>
      <th class="n">Rör</th><th class="n">Spillvatten</th><th class="n">Skrafferat</th><th></th></tr></thead><tbody>
      ${u.map((b, i) => `<tr><td>${esc(b.namn)}</td><td class="n">1:${nf0.format(b.skala)}</td>
        <td class="small mute">${esc(b.skalaKalla)}</td><td class="n">${nf0.format(b.ror)}</td>
        <td class="n">${nf1.format(b.spill.reduce((a, r) => a + r.m, 0))} m i ${b.spill.length} st</td>
        <td class="n">${b.skrafferat == null ? '–' : nf1.format(b.skrafferat) + ' %'}</td>
        <td><button data-bort="${i}">Ta bort</button></td></tr>`).join('')}
    </tbody></table></div>
    ${stracken.length ? `<h4 style="margin-top:14px">Spillvattenstråk</h4>
      <div class="tblwrap"><table><thead><tr><th>Beteckning</th><th>System</th><th class="n">Dim</th><th class="n">Längd</th></tr></thead><tbody>
        ${stracken.map(r => `<tr><td>${esc(r.display || '')}</td><td>${esc(r.sys || '')}</td>
          <td class="n">${r.dn || '–'}</td><td class="n">${nf1.format(r.m)} m</td></tr>`).join('')}
      </tbody></table></div>` : ''}
  </div>` : ''}

  ${u.length ? forslagKort() : ''}`;

  $('#fProj', T).onchange = e => { S.forfragan.projekt = e.target.value.trim(); persist(); };
  $('#fKund', T).onchange = e => { S.forfragan.kund = e.target.value.trim(); persist(); };
  APP.dropzone($('#dzA', T), '.pdf,.dxf', files => lasUnderlag(files, $('#dzAs', T), el));
  T.querySelectorAll('[data-bort]').forEach(b => b.onclick = () => {
    S.underlag.splice(+b.dataset.bort, 1); persist(); AV.render(el);
  });
  const anv = $('#anvForslag', T);
  if (anv) anv.onclick = () => {
    const a = analys().antal;
    TYPER.typ1.antal = a.typ1; TYPER.typ3.antal = a.typ3;
    S.val.antal = { typ1: a.typ1, typ3: a.typ3 };
    persist(); APP.toast('Antalen satta: ' + a.typ1 + '× Typ1, ' + a.typ3 + '× Typ3');
    AV.render(el);
  };
}

// ---------------- Förslag: stråk som hör ihop, och vilken typ de liknar (steg 3) ----------------
function analys() {
  const seg = S.underlag.flatMap(b => b.segment || []);
  if (!window.GRODGRUPP || !seg.length) return { grupper: [], rumstyper: [], antal: { typ1: 0, typ3: 0, utan: 0 } };
  return GRODGRUPP.analysera(seg);
}

function forslagKort() {
  const r = analys();
  if (!r.grupper.length) {
    return `<div class="card" style="margin-top:14px"><h3>Förslag</h3>
      <p class="small mute">Inga sammanhängande spillvattenstråk kunde läsas ur bladen. Grupperingen
      bygger på att segmenten delar ändpunkt i ritningen.</p></div>`;
  }
  const grupp = (g, i) => `<tr><td class="mono">${i + 1}</td>
    <td>${g.beteckningar.length ? esc(g.beteckningar.join(', ')) : '<span class="mute">ingen beteckning läst</span>'}</td>
    <td class="n">${nf1.format(g.m)} m</td><td class="n">${g.dims.join('/') || '–'}</td>
    <td class="n">${g.grenar}</td><td class="n">${g.andar}</td>
    <td>${g.forslag.typ ? '<b>' + esc(g.forslag.namn) + '</b>' : '<span class="mute">ingen typ</span>'}
      <span class="small mute"> – ${esc(g.forslag.skal)}</span></td></tr>`;

  return `<div class="card" style="margin-top:14px"><h3>Förslag</h3>
    <p class="small mute">Stråk som delar ändpunkt hör till samma system. Ritningen säger inte var rummen går,
    så en grupp är ett sammanhängande stråk och inte ett bevisat rum — Knappens avgör indelningen i steg 4.
    Typen skiljs på antalet grenar, för det är så stycklistorna skiljer sig åt: Typ1 har två, Typ3 har tre,
    båda i ø110 och ø75.</p>

    <div class="grid g4" style="margin:12px 0">
      <div class="card kpi"><div class="v">${nf0.format(r.grupper.length)}</div><div class="l">stråkgrupper</div></div>
      <div class="card kpi"><div class="v">${nf0.format(r.antal.typ1)}</div><div class="l">liknar Typ1</div></div>
      <div class="card kpi"><div class="v">${nf0.format(r.antal.typ3)}</div><div class="l">liknar Typ3</div></div>
      <div class="card kpi"><div class="v">${nf0.format(r.antal.utan)}</div><div class="l">utan typ</div></div>
    </div>

    <div class="tblwrap"><table><thead><tr><th>#</th><th>Beteckningar</th><th class="n">Längd</th>
      <th class="n">Dim</th><th class="n">Grenar</th><th class="n">Ändar</th><th>Förslag</th></tr></thead>
      <tbody>${r.grupper.map(grupp).join('')}</tbody></table></div>

    <h4 style="margin-top:14px">Identiska rum</h4>
    <p class="small mute">Grupper med samma form — samma dimensioner, grenar, ändar och längd — typas ihop.
    Det är de som kan tillverkas som samma groda.</p>
    <div class="tblwrap"><table><thead><tr><th>Rumstyp</th><th class="n">Antal</th><th>Form</th><th>Förslag</th></tr></thead>
      <tbody>${r.rumstyper.map(t => `<tr><td><b>${esc(t.namn)}</b></td><td class="n">${t.antal}</td>
        <td class="mono small">${esc(t.signatur)}</td>
        <td>${t.forslag.typ ? esc(t.forslag.namn) : '<span class="mute">ingen typ</span>'}</td></tr>`).join('')}
      </tbody></table></div>

    ${(r.antal.typ1 || r.antal.typ3) ? `<div class="btns" style="margin-top:12px">
      <button class="pri" id="anvForslag">Använd antalen (${r.antal.typ1}× Typ1, ${r.antal.typ3}× Typ3)</button></div>
      <p class="small mute" style="margin-top:6px">Sätter antalen på Typ1 och Typ3. De går att ändra för hand efteråt.</p>`
      : '<div class="note prosa" style="margin-top:12px">Ingen grupp liknar Typ1 eller Typ3, så antalen lämnas orörda.</div>'}
  </div>`;
}

const kalkrad = (label, val, strong) => `<tr${strong ? ' style="font-weight:700"' : ''}><td>${label}</td><td class="n">${val}</td></tr>`;

function typView(T, t, el) {
  const k = kalk(t); const rm = rorMeter(t);
  const matchar = k.pris === t.facitPris && k.svets === t.svets && S.prissrc === 'facit';
  const val = S.val[t.key] || {};
  const rows = t.pos.map(r => {
    const isR = !!r.dim; const ant = getAnt(t, r); const mm = getMm(t, r);
    const netto = PRIS[r.art];
    const summa = isR ? '<span class="small mute">per m</span>' : (netto != null ? kr2(netto * ant) : '–');
    return `<tr>
      <td class="n">${r.p}</td>
      <td class="n"><input type="number" min="0" step="1" data-ant="${r.p}" value="${ant}" style="width:56px"></td>
      <td class="mono">${esc(r.art)}</td>
      <td>${esc(r.besk)}${r.flag ? ' <span class="tag t-warn">kontroll</span>' : ''}</td>
      <td>${isR ? 'ø' + r.dim : '–'}</td>
      <td class="n">${isR ? `<input type="number" min="0" step="1" data-mm="${r.p}" value="${mm}" style="width:72px"> mm` : esc(r.kap || '–')}</td>
      <td class="n"><input type="number" min="0" step="any" data-pr="${esc(r.art)}" value="${netto != null ? netto : ''}" placeholder="—" style="width:84px">${isR ? '<span class="small mute">/m</span>' : ''}</td>
      <td class="n">${summa}</td></tr>`;
  }).join('');
  const rmRows = Object.keys(rm).sort((a, b) => b - a).map(d => { const art = t.pos.find(r => r.dim == d); const pm = PRIS[art.art]; return `<tr><td>Rör ø${d}</td><td class="n">${nf1.format(rm[d])} m</td><td class="n">${pm != null ? kr2(pm * rm[d]) : '–'}</td><td class="small mute">Σ kap ${nf0.format(t.pos.filter(r => r.dim == d).reduce((s, r) => s + getMm(t, r) * getAnt(t, r), 0))} mm → 0,1 m</td></tr>`; }).join('');
  const flags = t.pos.filter(r => r.flag);
  const diff = k.matBer > 0 ? k.matBer - k.matFacit : null;

  T.innerHTML = `
  <div class="grid g4" style="margin-bottom:14px">
    <div class="card kpi"><div class="v">${kr2(k.mat)}</div><div class="l">material netto (${S.prissrc === 'ber' && k.matBer > 0 ? 'ur prislista' : 'Knappens facit'})</div></div>
    <div class="card kpi"><div class="v">${nf0.format(k.svets)} st</div><div class="l">spegelsvetsar${k.timmar != null ? ' · ' + nf1.format(k.timmar) + ' h' : ''}</div></div>
    <div class="card kpi"><div class="v">${k.pris == null ? '–' : kr(k.pris)}</div><div class="l">pris per groda${AV.P ? ' vid TG ' + nf0.format(AV.P.tg) + ' %' : ''}</div></div>
    <div class="card kpi"><div class="v">${k.pris == null ? '–' : kr(k.pris * t.antal)}</div><div class="l">${t.antal} grodor i projektet</div></div>
  </div>
  ${k.pris != null ? '<div class="btns" style="margin:-4px 0 14px"><button class="pri" id="avOffert" title="Knappens pris läggs in som alternativ under en föreskriven position i en CRM-offert (flödesbildens G2). Kunden väljer det som övriga positioner.">Lägg in i offert som alternativ</button></div>' : ''}

  <div class="card" style="padding:10px 10px 12px;margin-bottom:14px"><div class="row" style="justify-content:space-between;margin:2px 4px 8px"><h3 style="margin:0">${esc(t.namn)} i 3D</h3><span class="small mute">Klicka på en del för positionen i stycklistan</span></div><div id="g3host"></div></div>
  <div class="grid g2">
    <div class="card">
      <h3>Kalkyl – granskningsbar</h3>
      <table><tbody>
        ${kalkrad('Material netto', kr2(k.mat))}
        ${AV.P ? kalkrad('Materialpåslag ' + nf0.format(AV.P.paslag) + ' %', kr2(k.pls))
          + kalkrad('<span class="row" style="gap:6px">Spegelsvetsar à ' + nf0.format(AV.P.svetspris) + ' kr <input type="number" min="0" step="1" id="svIn" value="' + k.svets + '" style="width:60px"> st</span>', kr2(k.sv))
          + kalkrad('Tillverkningskostnad', kr2(k.tillv), true)
          + kalkrad('Täckningsbidrag ' + nf0.format(AV.P.tg) + ' % (på försäljningspris)', kr2(k.tgKr))
          : kalkrad('Spegelsvetsar', nf0.format(k.svets) + ' st')}
        ${kalkrad('Pris per groda (avrundat uppåt)', k.pris == null ? '–' : kr(k.pris), true)}
      </tbody></table>
      ${AV.P ? '' : '<p class="small mute" style="margin-top:8px">Påslag, svetspris och TG är tillverkarens och visas bara för tillverkaren. Priset räknas av servern.</p>'}
      <div class="${matchar ? 'ok' : 'note'}" style="margin-top:12px"><div>${matchar
        ? 'Stämmer mot Knappens facit: ' + kr(t.facitPris) + ' per groda, ' + t.svets + ' svetsar.'
        : t.facitPris == null ? 'Knappens facit för typen är inte inläst.' : 'Jämför mot Knappens facit: ' + kr(t.facitPris) + ' per groda, ' + t.svets + ' svetsar.'}</div></div>
      ${diff != null ? `<div class="${Math.abs(diff) < 0.5 ? 'ok' : 'note'}" style="margin-top:10px"><div>Σ radpriser ${kr2(k.matBer)} ${Math.abs(diff) < 0.5 ? '— stämmer med facit.' : '(facit ' + kr2(k.matFacit) + ', diff ' + kr2(diff) + '). Stäm av – facit kan innehålla Excelns kända radfel.'} ${S.prissrc !== 'ber' ? '<button id="useBer" style="margin-left:8px">Använd radpriser</button>' : ''}</div></div>` : ''}
    </div>

    <div class="card">
      <h3>Anslutningsval</h3>
      <p class="small mute">Tekniska val som registreras per groda.</p>
      <table><tbody>${Object.entries(VAL).map(([vk, v]) => `<tr><td>${v.namn}</td><td class="n"><select data-val="${vk}"><option value="">– välj –</option>${v.opt.map(o => `<option ${val[vk] === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>
      <h4>Rörsammanställning</h4>
      <table><tbody>${rmRows}</tbody></table>
      <p class="small mute" style="margin-top:6px">Anslutningar: ${t === TYPER.typ1 ? 'WC, ST (tvättställ), TS, GB (golvbrunn).' : 'WC, ST, TS, TM, GB.'}</p>
      ${flags.length ? '<div class="flag" style="margin-top:10px"><div><b>Granskning:</b> ' + esc(flags[0].flag) + '</div></div>' : ''}
    </div>
  </div>

  <div class="card scroll" style="margin-top:16px">
    <h3>Stycklista (${t.pos.length} positioner) – ${esc(t.namn)} · redigerbar</h3>
    <table><thead><tr><th class="n">Pos</th><th class="n">Ant</th><th>Art.nr</th><th>Beskrivning</th><th>Dim</th><th class="n">Kapmått</th><th class="n">Netto</th><th class="n">Summa</th></tr></thead>
    <tbody>${rows}</tbody></table>
  </div>

  <div class="row" style="margin-top:14px">
    <button class="pri" id="csvStyck">Exportera stycklista (CSV)</button>
    <button id="csvKap">Exportera kaplista (CSV)</button>
    <button id="reset">Återställ korrigeringar</button>
  </div>`;

  // redigering
  T.querySelectorAll('[data-pr]').forEach(i => i.onchange = e => { const v = e.target.value; const art = e.target.dataset.pr; if (v === '') delete PRIS[art]; else PRIS[art] = +v; savePris(); typView(T, t, el); });
  T.querySelectorAll('[data-ant]').forEach(i => i.onchange = e => { ovrOf(t).pos[e.target.dataset.ant] = Object.assign(ovrOf(t).pos[e.target.dataset.ant] || {}, { ant: +e.target.value || 0 }); persist(); AV.render(el); });
  T.querySelectorAll('[data-mm]').forEach(i => i.onchange = e => { ovrOf(t).pos[e.target.dataset.mm] = Object.assign(ovrOf(t).pos[e.target.dataset.mm] || {}, { mm: +e.target.value || 0 }); persist(); AV.render(el); });
  // 11.14: antal, kapmått och svetsar justeras av tillverkaren; övriga ser dem låsta
  if (!ar()) T.querySelectorAll('[data-ant],[data-mm]').forEach(i => { i.disabled = true; i.title = 'Justeras av tillverkaren'; });
  const sv = $('#svIn', T); if (sv) sv.onchange = e => { ovrOf(t).svets = +e.target.value || 0; persist(); AV.render(el); };
  T.querySelectorAll('[data-val]').forEach(s => s.onchange = e => { (S.val[t.key] = S.val[t.key] || {})[e.target.dataset.val] = e.target.value; persist(); });
  const ub = $('#useBer', T); if (ub) ub.onclick = () => { S.prissrc = 'ber'; persist(); AV.render(el); };
  $('#reset', T).onclick = () => { S.ovr[t.key] = { pos: {}, svets: null }; persist(); AV.render(el); };
  if (APP.groda3d && $('#g3host', T)) APP.groda3d($('#g3host', T), t);
  const ao = $('#avOffert', T); if (ao) ao.onclick = () => APP.tillOffert({
    beskrivning: 'Prefab avloppsgroda ' + t.namn + (t.grod ? ' (' + t.grod + ')' : '') + ', färdigsvetsad från Knappens',
    antal: t.antal, enhet: 'st', pris_sek: k.pris * t.antal, fabrikat: 'Knappens Prefab' });
  $('#csvStyck', T).onclick = () => dl(t.namn.replace(/\s+/g, '_') + '_stycklista.csv',
    [['Pos', 'Antal', 'Art.nr', 'Beskrivning', 'Dim', 'Kapmått (mm)', 'Netto', 'Summa']].concat(
      t.pos.map(r => [r.p, getAnt(t, r), r.art, r.besk, r.dim ? 'ø' + r.dim : '', r.dim ? getMm(t, r) : r.kap, PRIS[r.art] ?? '', r.dim ? '' : (PRIS[r.art] != null ? (PRIS[r.art] * getAnt(t, r)).toFixed(2) : '')])));
  $('#csvKap', T).onclick = () => dl(t.namn.replace(/\s+/g, '_') + '_kaplista.csv',
    [['Pos', 'Art.nr', 'Dim', 'Kapmått (mm)']].concat(t.pos.filter(r => r.dim).map(r => [r.p, r.art, 'ø' + r.dim, getMm(t, r)])));
}

function projView(T, proj, orderv, tgTot) {
  const visTg = tgTot != null;   // täckningsbidraget syns bara för tillverkaren (11.19)
  const k0 = v => v == null || isNaN(v) ? '–' : kr(v);
  const rows = proj.map(x => `<tr><td><b>${esc(x.t.namn)}</b></td><td>${esc(x.t.grod)}</td><td class="n">${x.k.svets}</td><td class="n">${k0(x.k.pris)}</td><td class="n">${x.t.antal}</td><td class="n">${k0(x.k.pris == null ? null : x.k.pris * x.t.antal)}</td>${visTg ? `<td class="n">${kr(x.k.tgKr * x.t.antal)}</td>` : ''}</tr>`).join('');
  // Knappens kalkyl för referensordern står i datafilen (order: ordervärde och TG), inte i koden.
  const fo = AV.facitOrder || {};
  const facitOk = fo.ordervarde != null && orderv != null && Math.round(orderv) === fo.ordervarde;
  T.innerHTML = `
  <div class="card scroll">
    <h3>Order ${esc(fo.namn || 'referensprojekt')} (exempel${AV.P ? ', TG ' + nf0.format(AV.P.tg) + ' %' : ''})</h3>
    <table><thead><tr><th>Grodtyp</th><th>Byggmetod</th><th class="n">Svetsar</th><th class="n">Pris/groda</th><th class="n">Antal</th><th class="n">Summa</th>${visTg ? '<th class="n">TG</th>' : ''}</tr></thead>
    <tbody>${rows}<tr style="font-weight:700;border-top:2px solid var(--line)"><td colspan="5">Ordervärde</td><td class="n">${k0(orderv)}</td>${visTg ? `<td class="n">${kr(tgTot)}</td>` : ''}</tr></tbody></table>
  </div>
  <div class="${facitOk ? 'ok' : 'note'}" style="margin-top:12px"><div>${facitOk
    ? 'Stämmer mot Knappens kalkyl: ordervärde ' + kr(fo.ordervarde) + (visTg ? ', täckningsbidrag ' + kr(fo.tg) : '') + '.'
    : 'Ordervärde ' + k0(orderv) + (fo.ordervarde != null ? ' (Knappens facit: ' + kr(fo.ordervarde) + (visTg ? ' / TG ' + kr(fo.tg) : '') + ').' : '.')}</div></div>
  <div class="card" style="margin-top:14px"><h3>Flöde (samma som Smart Hangers)</h3>
    <p class="small mute">Återanvänder projekt, ID-hantering, pris, kundgodkännande, M3-order och montörslänk. Nytt är geometrin – ett sammanhängande rörsystem med fall 1:100 och formdelar.</p>
    <ol class="small" style="margin:0;padding-left:20px;line-height:1.8">
      <li>Förfrågan (säljare): projekt, kund, ladda upp PDF/DWG/IFC</li>
      <li>Import: läs ritningen som mängdningsmodulen</li>
      <li>Förslag: hitta spillvattenstråk per våtrum, föreslå grodor, typa identiska rum</li>
      <li>Verifiering (Knappens): justera enhetsgränser, anslutningsval och geometri</li>
      <li>Pris: material, påslag, svetsar och TG per grodtyp</li>
      <li>Order: lås revision, skapa order i M3</li>
      <li>Produktion: stycklista, kaplista, positionsnummer, etikett per groda</li>
      <li>Leverans: märkkarta, packa per plan, montörslänk med grodans läge</li>
    </ol>
  </div>`;
}

function grodView(T) {
  const rows = GRODTYP.map(g => `<tr><td><b>${esc(g.namn)}</b></td><td class="n">${esc(g.andel)}</td><td>${esc(g.metod)}</td><td class="n">${g.prio}</td><td class="small">${esc(g.txt)}</td></tr>`).join('');
  T.innerHTML = `
  <div class="card scroll"><h3>Grodtyper (knappens.com/avloppsgrodor)</h3>
    <table><thead><tr><th>Typ</th><th class="n">Andel</th><th>Byggmetod</th><th class="n">Prio</th><th>Konsekvens för modulen</th></tr></thead><tbody>${rows}</tbody></table>
  </div>
  <div class="card" style="margin-top:14px"><h3>Konstruktionsregler (bekräftade av Knappens)</h3>
    <ul class="small" style="margin:0;padding-left:20px;line-height:1.9">
      <li>Grodan dras fram till centrum stam</li>
      <li>Fall 1:100 från avsättningarna till stammen</li>
      <li>Avsättningarna hålls på rätt mått från vägg enligt Säker Vatten</li>
      <li>En svets per skarv; antalet står på produktionsritningen</li>
    </ul>
  </div>`;
}

function paramView(T, el) {
  const num = [
    ['paslag', 'Materialpåslag (%)'], ['svetspris', 'Pris per spegelsvets (kr)'],
    ['timkostnad', 'Timkostnad svets (kr/h)'], ['tg', 'Täckningsbidrag TG (%)']
  ];
  const P = AV.P || {};
  const admin = AV.beh && AV.beh.admin;
  T.innerHTML = `
  ${ar() ? `<div class="card"><h3>Kalkylparametrar (bara tillverkaren)</h3>
    <p class="small mute">Påslag, svetspris, timkostnad och TG. De sparas på servern och visas bara för tillverkaren och administratören (krav 11.19). Övriga ser bara priset per groda.</p>
    <table><tbody>${num.map(([k, l]) => `<tr><td>${l}</td><td class="n"><input type="number" step="any" data-k="${k}" value="${P[k] != null ? P[k] : ''}" style="width:120px"></td></tr>`).join('')}</tbody></table>
    <div class="btns" style="margin-top:8px"><button class="pri" id="sparaP">Spara parametrar</button></div>
    <h4>Priskälla</h4>
    <div class="row">
      <label class="small"><input type="radio" name="psrc" value="facit" ${S.prissrc === 'facit' ? 'checked' : ''}> Knappens verifierade materialtotal</label>
      <label class="small"><input type="radio" name="psrc" value="ber" ${S.prissrc === 'ber' ? 'checked' : ''}> Beräknat rad-för-rad ur prislistan</label>
    </div>
  </div>` : ''}
  ${admin ? `<div class="card" style="margin-top:14px"><h3>Vilka konton är tillverkare</h3>
    <p class="small mute">En e-postadress per rad. En rad som börjar med @ gäller en hel e-postdomän. Administratörer räknas alltid som tillverkare.</p>
    <textarea id="tillv" rows="4" style="width:100%" placeholder="namn@tillverkaren.se&#10;@tillverkaren.se"></textarea>
    <div class="btns" style="margin-top:8px"><button id="sparaT">Spara</button></div></div>` : ''}`;
  if (ar()) {
    $('#sparaP', T).onclick = async () => {
      const body = {}; num.forEach(([k]) => { body[k] = +$('[data-k="' + k + '"]', T).value; });
      try { const r = await API('PUT', '/parametrar', body); AV.P = r.parametrar; AV.beh.parametrar_satta = true; AV.serverPris = {}; APP.toast('Parametrarna är sparade'); AV.render(el); }
      catch (e) { APP.toast(e.message); }
    };
    T.querySelectorAll('[name="psrc"]').forEach(r => r.onchange = e => { S.prissrc = e.target.value; persist(); AV.render(el); });
  }
  if (admin) {
    API('GET', '/tillverkare').then(r => { $('#tillv', T).value = (r.konton || []).join('\n'); }).catch(() => {});
    $('#sparaT', T).onclick = async () => {
      try { await API('PUT', '/tillverkare', { konton: $('#tillv', T).value.split(/\s+/).filter(Boolean) }); APP.toast('Sparat'); }
      catch (e) { APP.toast(e.message); }
    };
  }
}
}
