/* mod_mangd.js – Mängdning (TB + ritning tillsammans) → matchning → materialoffert/kalkyloffert */
{
const { esc, kr, pct, nf0, nf1, $ } = APP;
const M = APP.mods.mangd = {};
const S = M.st = APP.load('mangd', null) || { proj: null, tab: 'lista', cust: '261120', offer: 'material', showInt: true, ovr: {} };
const persist = () => APP.save('mangd', { proj: S.proj && S.proj.custom ? S.proj : null, tab: S.tab, cust: S.cust, offer: S.offer, showInt: S.showInt, ovr: S.ovr });

// ---------- Korsreferens rör (simulerad tills Dahls lista finns) ----------
APP.korsref = APP.load('korsref', [
  { kod: 'K1', mat: 'Koppar, hårda', sok: 'CU-RÖR {d}X', dims: { 12: '12X1', 15: '15X1', 18: '18X1', 22: '22X1', 28: '28X1,2', 35: '35X1,5', 42: '42X1,5', 54: '54X2' } },
  { kod: 'K5', mat: 'Koppar, förkromade', sok: 'CU-RÖR FKR {d}', dims: {} },
  { kod: 'K6', mat: 'Koppar, PR-sol', sok: 'CU-RÖR {d}X', dims: {} },
  { kod: 'S13', mat: 'Mapress eller likvärdigt (C-stål)', sok: 'MAPRESS RÖR {d}MM', dims: {} },
  { kod: 'S1', mat: 'Stålrör, blå', sok: 'STÅLRÖR {d}', dims: {} },
  { kod: 'P2', mat: 'PP-rör markavlopp', sok: 'PP-RÖR {d}', dims: {} },
  { kod: 'P3', mat: 'PP-rör inomhus', sok: 'PP {d}', dims: {} },
  { kod: 'X3', mat: 'PEX-rör', sok: 'PEX {d}X', dims: {} }
]);
const BSAB = [[/^V-52B/, 'Tappvatten (KV/VV/VVC)', /^(KV|VV|VVC)/], [/^V-52F/, 'Tryckluft (L)', /^L/], [/^V-53/, 'Spillvatten (S)', /^S/], [/^V-56/, 'Värme (VS/VP)', /^(VS|VP|VÅ)/]];

// ---------- Analys ----------
function tokenIndex(sheets) {
  const idx = new Map();
  sheets.forEach((sh, si) => sh.texts.forEach(t => {
    for (const tok of new Set(t.s.split(/[\s,;()]+/))) { if (!tok) continue; const a = idx.get(tok) || []; a.push({ sheet: si, x: t.x, y: t.y, full: t.s, ocr: !!t.ocr }); idx.set(tok, a); }
  }));
  return idx;
}
// samma etikett på samma plats i flera blad (t.ex. vatten- och avloppsplan på samma underlag) räknas en gång
function dedupe(occ) { const out = []; for (const o of occ) if (!out.some(p => Math.hypot(p.x - o.x, p.y - o.y) < 400)) out.push(o); return out; }
// Ritningar för samma plan (t.ex. vatten- resp. avloppsplan) visar samma objekt: max per plan, summa över plan
function floorKeys(sheets) { // blad med samma arkitektunderlag (rumsnamn) = samma plan
  const sig = sheets.map(sh => new Set(sh.texts.filter(t => !t.ocr && /^[A-ZÅÄÖ\/\- ]{5,}$/.test(t.s)).map(t => t.s)));
  const key = []; sheets.forEach((sh, i) => { const pl = sh.texts.find(t => /^PLAN\s*\d{1,2}$/i.test(t.s)); let k = null;
    for (let j = 0; j < i; j++) { const a = sig[i], b = sig[j]; const inter = [...a].filter(x => b.has(x)).length; if (a.size && inter / Math.max(a.size, b.size) > 0.6) { k = key[j]; break; } }
    key.push(k || (pl ? pl.s.toUpperCase() : sh.name)); });
  return key;
}
function countOnDrawings(occ, sheets) {
  const per = {}; for (const o of occ) { const sh = sheets[o.sheet]; const k = o.sheet; const a = per[k] || (per[k] = []); if (!a.some(p => Math.hypot(p.x - o.x, p.y - o.y) < 400)) a.push(o); }
  const FK = floorKeys(sheets); const byFloor = {}; for (const [k, a] of Object.entries(per)) { const f = FK[k]; if (!byFloor[f] || a.length > byFloor[f].length) byFloor[f] = a; }
  const res = [].concat(...Object.values(byFloor)); res.multi = Object.keys(per).length > Object.keys(byFloor).length; res.ocr = res.some(o => o.ocr); return res;
}
function legend(sheets) { // materialkoder ur ritningens förklaring
  const L = {};
  sheets.forEach(sh => { const T = sh.texts; for (const t of T) { if (!/^[A-Z]{1,2}\d{1,2}$/.test(t.s)) continue; const row = T.filter(u => !(u.ocr && T.some(v => !v.ocr && Math.abs(v.y - u.y) < 80 && Math.abs(v.x - u.x) < 400)) && Math.abs(u.y - t.y) < 80 && u.x > t.x && u.x - t.x < 3500 && /[A-ZÅÄÖ]{3}/.test(u.s) && u.s !== '='); row.sort((a, b) => a.x - b.x); if (row.length && !L[t.s]) L[t.s] = row.map(r => r.s).join(' ').slice(0, 60); } });
  return L;
}
function entreprenad(tb) {
  const all = (tb.sections || []).map(s => s.title).join(' ') + ' ' + (tb.prereq || []).map(p => p.text).join(' ') + ' ' + (tb.positions || []).map(p => p.text).join(' ');
  if (/ABT\s?0?6|totalentreprenad/i.test(all)) return { form: 'ABT 06', how: 'nämns i handlingen' };
  if (/AB\s?0?4|utförandeentreprenad/i.test(all)) return { form: 'AB 04', how: 'nämns i handlingen' };
  return { form: 'AB 04 (antagen)', how: 'Entreprenadform anges inte i TB – mängder finns i TB och ritning, vilket tyder på utförandeentreprenad. Kontrollera AF.' };
}
function matchProduct(p) {
  const r = { art: null, status: '', conf: 0, why: '', alts: [], sugg: [] };
  if (p.rsk && p.rsk.length) {
    const a = APP.art(p.rsk[0].rsk);
    if (a) return Object.assign(r, { art: a, status: 'Förskrivet RSK', conf: 100, why: 'RSK ' + p.rsk[0].rsk + ' ur positionstexten (normaliserat från "' + p.rsk[0].raw.trim() + '")' });
    r.status = 'Leverantörsförfrågan'; r.why = 'Förskrivet RSK ' + p.rsk[0].rsk + ' finns inte i Dahls katalog'; r.conf = 0; return r;
  }
  if (p.artnr || p.typ) {
    const typTok = String(p.typ || p.artnr || '').replace(/typ/ig, '').replace(/[()]/g, ' ').trim();
    const words = [p.fabrikat, ...typTok.split(/\s+/)].filter(Boolean).map(w => w.replace(/[^\wÅÄÖåäö\-]/g, '')).filter(w => w.length > 1).slice(0, 3);
    const tries = [words, words.slice(1), words.length > 2 ? [words[0], words[1]] : null].filter(w => w && w.length);
    for (const w of tries) { const hits = APP.search(w.join(' '), 8); if (hits.length) { r.alts = hits; r.art = hits[0]; r.status = 'Fabrikat/typ-träff'; r.conf = hits.length === 1 ? 90 : 70; r.why = 'Sökt på "' + w.join(' ') + '" – ' + hits.length + ' träff' + (hits.length > 1 ? 'ar, välj rätt' : ''); return r; } }
  }
  r.status = p.fabrikat ? 'Leverantörsförfrågan' : 'Manuell hantering';
  r.why = p.fabrikat ? 'Förskrivet fabrikat ' + p.fabrikat + ' saknas i katalogen' : 'Ingen förskrivning (RSK/fabrikat) – kräver teknisk granskning';
  const kw = (p.title || '').toUpperCase().split(/[\s,.]+/).filter(w => w.length > 4 && !/MED|SAMT|ENLIGT|SKALL|SKA/.test(w)).slice(0, 2);
  if (kw.length) r.sugg = APP.search(kw.join(' '), 4);
  return r;
}
function analyze(proj) {
  const tb = proj.tb, sheets = proj.sheets || [];
  const idx = tokenIndex(sheets); const leg = legend(sheets);
  const rows = []; const flags = []; const ef = entreprenad(tb);
  for (const p of tb.positions.filter(p => p.kind === 'produkt')) {
    const occ = countOnDrawings(idx.get(p.id) || [], sheets);
    const r = { key: p.code + '|' + p.id, p, kind: 'produkt', id: p.id, code: p.code, text: p.title, full: p.text, unit: p.unit || 'st', option: p.option, reglerbar: p.reglerbar };
    r.qtyTB = p.qty; r.qtyRit = occ.length; r.ritSheets = [...new Set(occ.map(o => sheets[o.sheet].name))];
    if (p.qty != null) {
      r.qty = p.qty; r.src = 'TB ' + p.code + ' s.' + p.page + (p.reglerbar ? ' (reglerbar R' + p.qty + ')' : '');
      if (occ.length && occ.length !== p.qty) { r.conflict = 'TB anger ' + p.qty + ' ' + r.unit + ', ritning' + (occ.ocr ? ' (OCR-läst)' : '') + ' visar ' + occ.length + ' (' + r.ritSheets.join(', ') + ')'; flags.push({ typ: 'Motstridig mängd', key: r.key, text: p.id + ': ' + r.conflict + '. Avgörs av handlingarnas prioriteringsordning – systemet väljer inte.' }); }
      else if (occ.length) r.src += ' · bekräftad på ritning (' + occ.length + (occ.multi ? ', finns på flera blad för samma plan – räknad en gång' : '') + ')';
    } else if (occ.length) { r.qty = occ.length; r.src = 'Ritning ' + r.ritSheets.join(', ') + ' – ' + occ.length + ' st räknade (TB: "enligt ritning")'; }
    else { r.qty = null; r.src = 'Mängd saknas i TB och på ritning'; flags.push({ typ: 'Mängd saknas', key: r.key, text: p.id + ' (' + p.code + ') har ingen mängd i TB och hittas inte på ritningarna.' }); }
    Object.assign(r, matchProduct(p));
    if (p.reglerbar) flags.push({ typ: 'Reglerbar mängd', key: r.key, text: p.id + ': R' + p.qty + ' – kalkylen använder ' + p.qty + ', slutlig mängd regleras ekonomiskt.' });
    rows.push(r);
    for (const s of p.sub) {
      const sp = { rsk: s.rsk ? [{ rsk: s.rsk, raw: 'RSK ' + s.rsk }] : [], fabrikat: (/(IFÖ|FMM|Broen|Gustavsberg|Oras|Mora|TA|Danfoss)s?\b/i.exec(s.text) || [])[1] || null, typ: (/typ\s+([^,.]+)/i.exec(s.text) || [])[1] || null, title: s.text };
      const sr = Object.assign({ key: r.key + '|' + s.text.slice(0, 30), sub: true, kind: 'tillbehör', id: '↳', code: p.code, text: s.text, full: s.text, unit: 'st', qty: r.qty != null ? s.qty * r.qty : null, src: 'Härtill under ' + p.id + ' (' + s.qty + ' st × ' + (r.qty ?? '?') + ')' }, matchProduct(sp));
      rows.push(sr);
    }
  }
  // ---- Rör: system ur TB + etiketter på ritning + längd per CAD-lager ----
  const pipeSys = tb.positions.filter(p => p.kind === 'rör');
  const labels = [];
  sheets.forEach((sh, si) => sh.texts.forEach(t => { const m = /^([A-ZÅÄÖ]{1,3}\d{0,3})-([A-Z]{1,2}\d{1,2})(?:-(\d{2,3}))?(?:-(W\d+|F|E))?$/.exec(t.s); if (m) labels.push({ sys: m[1], mat: m[2], dim: m[3] ? +m[3] : null, iso: m[4] || null, sheet: si }); }));
  // komplettera dimension från etikett på raden under (t.ex. "VV01-K5" + "15")
  const fam = (sys) => BSAB.find(b => b[2].test(sys));
  const groups = {};
  for (const l of labels) { if (!l.dim) continue; const k = l.sys + '|' + l.mat + '|' + l.dim; (groups[k] = groups[k] || Object.assign({ n: 0 }, l)).n++; }
  // 03.03: ett blad utan verifierad skala ger inga meter – längderna vore gissade
  const utanSkala = sheets.filter(sh => sh.skalaSaknas);
  utanSkala.forEach(sh => flags.push({ typ: 'Skala saknas', key: 'skala|' + sh.sheet, text: sh.name + ': ingen skala hittades på bladet. Rörlängder från bladet mängdas inte förrän skalan är angiven och verifierad under Handlingar i projektet.' }));
  const medSkala = sheets.filter(sh => !sh.skalaSaknas);
  const layerLen = {}; medSkala.forEach(sh => sh.layers.forEach(L => { if (!/-FE-|RÖR|PIPE/i.test(L.layer)) return; const f = BSAB.find(b => b[0].test(L.layer.replace(/^.*\$0\$/, ''))); if (!f) return; layerLen[f[1]] = (layerLen[f[1]] || 0) + L.bridged_m; }));
  // uppmätt längs röret (pipe_marker): beteckningar med dimensionen på raden under kommer med här
  const measured = {};
  medSkala.forEach(sh => (sh.pipes || []).forEach(r => { if (r.state !== 'ok' || r.dn == null) return; const mat = (r.base || '').split('-')[1]; if (!mat) return;
    const k = r.sys + '|' + mat + '|' + r.dn; const mm = measured[k] || (measured[k] = { m: 0, sheets: new Set(), labels: 0 }); mm.m += r.m; mm.sheets.add(sh.name); mm.labels += r.labels || 0;
    if (!groups[k]) groups[k] = { n: r.labels || 1, sys: r.sys, mat, dim: r.dn, iso: (/\/(\w+)$/.exec(r.display) || [])[1] || null }; }));
  const famCount = {}; Object.values(groups).forEach(g => { const f = fam(g.sys); if (f) famCount[f[1]] = (famCount[f[1]] || 0) + g.n; });
  for (const g of Object.values(groups)) {
    const f = fam(g.sys); const tbSys = pipeSys.find(p => p.id === g.sys || g.sys.startsWith(p.id));
    const matDesc = leg[g.mat] || (APP.korsref.find(k => k.kod === g.mat) || {}).mat || 'okänt material';
    const meas = measured[g.sys + '|' + g.mat + '|' + g.dim];
    const len = meas ? meas.m : (f && layerLen[f[1]] && famCount[f[1]] ? layerLen[f[1]] * g.n / famCount[f[1]] : null);
    const r = { key: 'rör|' + g.sys + '|' + g.mat + '|' + g.dim, kind: 'rör', id: g.sys, code: tbSys ? tbSys.code : 'PN', text: g.sys + ' ' + matDesc + ' Ø' + g.dim + (g.iso ? ' · isolering ' + g.iso : ''), full: (tbSys ? tbSys.text : '') , unit: 'm', qty: len != null ? Math.round(len * 10) / 10 : null };
    r.src = meas ? 'Uppmätt längs röret: ' + nf1.format(meas.m) + ' m på ' + [...meas.sheets].join(', ') + ' (' + meas.labels + ' etiketter, markerat på lager MÄNGD_ i PDF→DWG)'
      : len != null ? 'Härledd: ' + nf1.format(layerLen[f[1]]) + ' m rör på CAD-lager för ' + f[1] + ' fördelat på ' + g.n + '/' + famCount[f[1]] + ' etiketter – verifiera' : 'Längd kunde inte mätas – ange';
    r.category = meas ? PIPEMARK.category(g.sys) : (f ? f[1] : null);
    // valregel a) exakt fabrikat+dim, b) korsreferens material+dim, c) flagga
    const fab = tbSys && tbSys.fabrikat ? tbSys.fabrikat : (/mapress/i.test(matDesc) ? 'Mapress' : null);
    let hit = null;
    if (fab) { const h = APP.search(fab + ' RÖR ' + g.dim + 'MM', 3); if (h.length) { hit = h[0]; Object.assign(r, { art: hit, status: 'Fabrikat + dimension', conf: 90, why: 'a) Exakt fabrikat ' + fab + ' och dimension ' + g.dim + ' finns i katalogen' }); } }
    if (!hit) { const kref = APP.korsref.find(k => k.kod === g.mat); if (kref) { const q = kref.sok.replace('{d}', kref.dims[g.dim] || g.dim); const h = APP.search(q, 3); if (h.length) { hit = h[0]; Object.assign(r, { art: hit, status: 'Korsreferens', conf: 80, why: 'b) ' + (fab ? fab + ' saknas – ' : '') + 'likvärdig via korsreferens ' + g.mat + ' → "' + q + '"' }); } } }
    if (!hit) { Object.assign(r, { art: null, status: 'Manuell hantering', conf: 0, why: 'c) Varken fabrikat+dimension eller korsreferens hittades (' + g.mat + ' Ø' + g.dim + ') – gissas inte' }); flags.push({ typ: 'Rör utan pris', key: r.key, text: r.text + ': ' + r.why }); }
    if (len != null) r.conf = Math.min(r.conf, meas ? 75 : 50);
    rows.push(r);
  }
  // fördelare, anslutningar och rummens apparater ur ritningens textrutor (pipe_marker.components)
  const csum = {}; sheets.forEach(sh => (sh.comps || []).forEach(c => { if (c.typ !== 'rum') { const k = 'Fördelare ' + c.head + (c.size ? ' ' + c.size : ''); csum[k] = csum[k] || { n: 0, sheets: new Set() }; csum[k].n++; csum[k].sheets.add(sh.name); }
    c.items.forEach(i => { const k = (c.typ === 'rum' ? 'Anslutning ' : i.kind === 'anslutning' ? 'Fördelaranslutning ' : 'Ventil/komponent ') + (i.display || i.code); csum[k] = csum[k] || { n: 0, sheets: new Set() }; csum[k].n += i.n || 1; csum[k].sheets.add(sh.name); }); }));
  for (const [k, v] of Object.entries(csum)) rows.push({ key: 'komp|' + k, kind: 'tillbehör', id: k.split(' ')[0], code: 'PN', text: k, full: '', unit: 'st', qty: v.n, src: 'Räknat ur ritningens textrutor (fördelare/rum) på ' + [...v.sheets].join(', '), category: 'Fördelare och anslutningar', art: null, status: 'Manuell hantering', conf: 60, why: 'Antal läst ur ritningen – artikel väljs vid granskning' });
  // rör som ingen etikett når: mätta, men inte namngivna – granskas, gissas inte
  const unnamed = {}; medSkala.forEach(sh => (sh.pipes || []).forEach(r => { if (r.state === 'granska') unnamed[r.category] = (unnamed[r.category] || 0) + r.m; }));
  for (const [cat, m] of Object.entries(unnamed)) if (m > 0.5) flags.push({ typ: 'Rör utan beteckning', key: 'rör|ej|' + cat, text: cat + ': ' + nf1.format(m) + ' m ritat rör når ingen beteckning. Visas svart streckat i PDF→DWG – ange system och dimension eller lägg till i kalkylen manuellt.' });
  // optioner
  tb.positions.filter(p => p.option).forEach(p => flags.push({ typ: 'Option', key: p.code + '|' + p.id, text: p.id + ' är en option – särredovisas i offerten.' }));
  // funktion utan artikel (t.ex. automatisk toppavluftare)
  for (const s of (tb.sections || [])) if (/toppavluft|avluftare|minikulventil/i.test(s.title || '')) flags.push({ typ: 'Funktion utan artikel', key: s.code, text: s.code + ' ' + s.title + ': handlingen beskriver en funktion – artikelval kräver verifiering.' });
  // 02.22 / 02.25: ritningar utan teknisk beskrivning ger bara det som går att räkna på bladen. Det sägs högt,
  // och när mängderna saknas helt föreslås projektering ur IFC i stället för att något gissas fram.
  if (!tb.positions.length && sheets.length) flags.unshift({ typ: 'Beskrivning saknas', key: 'tb|saknas',
    text: 'Ritningarna mängdas utan teknisk beskrivning: artiklar, material och krav som bara står i beskrivningen kommer inte med. Lägg till beskrivningen innan offerten lämnas.' });
  if (!rows.some(r => r.qty) && (sheets.length || tb.positions.length)) flags.unshift({ typ: 'Mängder saknas', key: 'mangd|saknas',
    text: 'Inga mängder kunde läsas ur underlaget. Finns en IFC-modell: projektera ur den först (Projektering från IFC) och för över rören till mängdningen.' });
  return { rows, flags, ef, legend: leg, labels: labels.length };
}
M.analyze = analyze;
// Projektering (IFC): rören per system/material/dimension blir ett projekt med ett "blad" ur modellen
M.importProjektering = ({ name, pipes, info }) => {
  const cat = s => /^(KV|VV|VVC)/.test(s) ? 'Tappvatten' : /^S/.test(s) ? 'Spillvatten' : 'Värme';
  const sheet = { sheet: 'IFC', name: 'Projektering (IFC)', scale: null, scaleSource: 'IFC-modell (mått i meter)', layers: [], texts: [],
    pipes: pipes.map(p => ({ key: p.sys + '-' + p.mat + '-' + p.dn, display: p.sys + '-' + p.mat + '-' + p.dn, sys: p.sys, base: p.sys + '-' + p.mat, dn: p.dn, category: cat(p.sys), m: p.m, labels: 1, state: 'ok' })) };
  S.proj = { name, custom: true, tb: { positions: [], prereq: [], boundaries: [], options: [], sections: [] }, sheets: [sheet],
    docs: [{ typ: 'IFC-projektering', namn: name, info: info || '' }] };
  S.ovr = {}; S.tab = 'lista'; persist(); };
// Motorns API: samma prissättning som offertfliken och samma Dahl-offert (Försättsblad, Offert, Analys)
M.offerLines = (A, cust, kalk) => { const rows = A.rows.filter(r => r.art && r.qty != null && !r.review);
  const ntid = r => (S.ovr[r.key] && S.ovr[r.key].h != null) ? S.ovr[r.key].h : (r.kind === 'rör' ? 0.3 : r.sub ? 0.2 : 1.0);
  const line = r => ({ r, p: APP.price(r.art, cust, r.qty), h: ntid(r) * r.qty });
  return { L: rows.filter(r => !r.option).map(line), O: rows.filter(r => r.option).map(line), un: A.rows.filter(r => !r.art || r.qty == null || r.review) }; };
M.dahlOffer = async (proj, L, O, cust, kalk) => { const prev = S.proj; S.proj = proj; try { return await dahlOffer(L, O, cust, kalk); } finally { S.proj = prev; } };

function demoProject() {
  const d = APP.data.demo.arjang; return { name: d.project, demo: true, tb: d.tb, sheets: d.sheets, docs: [{ typ: 'Teknisk beskrivning', namn: '11.5 Teknisk Beskrivning VS.pdf', info: d.tb.positions.length + ' positioner' }, { typ: 'Ritningar', namn: '12.4 Ritningar VS.pdf', info: d.sheets.length + ' blad, skala 1:50' }] };
}

// ---------- vy ----------
M.render = (el) => {
  if (!APP.waitData(el)) return;
  if (!S.proj) S.proj = { name: 'Nytt projekt', custom: true, tb: { positions: [], prereq: [], boundaries: [], options: [], sections: [] }, sheets: [], docs: [] };
  const A = S.an = analyze(S.proj);
  const cust = APP.customers.find(c => c.nr === S.cust) || APP.customers[0];
  const thr = APP.settings.reviewThreshold;
  A.rows.forEach(r => { const o = S.ovr[r.key] || {}; if (o.qty != null) { r.qty = o.qty; r.src = 'Manuellt ändrad · ' + r.src; } if (o.rsk) { const a = APP.art(o.rsk); if (a) { r.art = a; r.status = 'Vald manuellt'; r.conf = 100; } } if (!o.rsk && o.levInk > 0 && o.levPris > 0 && (r.status === 'Leverantörsförfrågan' || r.status === 'Manuell hantering')) { r.art = [o.levArt || r.code || r.id, (o.levNamn || r.text || '').slice(0, 120), '', r.unit, o.levPris, o.levInk]; r.status = 'Pris från leverantör'; r.conf = 100; r.src = 'Leverantörens pris · ' + r.src; } r.approved = !!o.ok; r.review = r.art && r.conf < thr && !r.approved; });
  const priced = A.rows.filter(r => r.art && r.qty != null && !r.review);
  const nRev = A.rows.filter(r => r.review).length, nLev = A.rows.filter(r => r.status === 'Leverantörsförfrågan').length, nMan = A.rows.filter(r => r.status === 'Manuell hantering').length;
  const tot = priced.reduce((s, r) => s + (APP.price(r.art, cust, r.qty) || {}).summa, 0);
  el.innerHTML = `
  <div class="head"><div><h1>Mängdning &amp; materialoffert</h1>
  <p>${esc(S.proj.name)} · ${esc(A.ef.form)} – teknisk beskrivning och ritningar läses tillsammans och korsrefereras. Varje mängd visar sin källa.</p></div>
  <div class="row"><button id="bjP" title="Dahls exempel på dagens flöde förfrågan → offert: en riktig teknisk beskrivning ur datapaketet">Exempel (TB)</button><button id="newP">Nytt projekt</button>${S.proj.demo ? '' : '<button id="demoP">Visa demoprojektet</button>'}</div></div>
  <div class="grid g4">
   <div class="card kpi"><div class="v">${A.rows.length}</div><div class="l">rader (${A.rows.filter(r => r.kind === 'produkt').length} positioner, ${A.rows.filter(r => r.sub).length} tillbehör, ${A.rows.filter(r => r.kind === 'rör').length} rör)</div></div>
   <div class="card kpi"><div class="v">${A.rows.filter(r => r.status === 'Förskrivet RSK').length}</div><div class="l">förskrivna RSK matchade exakt</div></div>
   <div class="card kpi"><div class="v" style="color:${nRev + A.flags.length ? 'var(--red)' : 'inherit'}">${nRev} / ${A.flags.length}</div><div class="l">att granska (under ${thr} %) / flaggor</div></div>
   <div class="card kpi"><div class="v">${kr(tot)}</div><div class="l">nettosumma prissatta rader · ${esc(cust.namn.split(' (')[0])}</div></div>
  </div>
  ${APP.token ? `<div class="card" style="margin-top:14px;border-left:4px solid var(--blue, #004976)"><b>Snabbmängdning i webbläsaren.</b> Projektflödet läser handlingarna med plattformens motor (skala ur stämpeln, rörmeter per plan, AMA-kod och sida) och för raderna vidare till Offertverktyget. <a href="/offert" target="_top">Öppna Offertverktyget</a> · <a href="/projekt" target="_top">Projekten</a></div>` : ''}
  <div id="docs" class="card" style="margin-top:14px"></div>
  <div class="tabs" id="tabs"></div><div id="tab"></div>`;
  renderDocs($('#docs', el));
  // Nytt projekt är ett projekt i plattformen: samma ID, samma motor och samma offert hela vägen. Bara utan
  // inloggning (fristående motor) blir det ett tomt projekt här i webbläsaren som förut.
  $('#newP', el).onclick = async () => {
    if (APP.token) {
      const name = prompt('Projektets namn', '');
      if (name === null) return;
      try {
        const res = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + APP.token },
          body: JSON.stringify({ name: name.trim() || 'Nytt projekt', description: '', contract_form: 'AB04', discipline: 'vvs', tech_spec: false, abt_variant: 'ritningar' }) });
        if (!res.ok) throw new Error(String(res.status));
        const p = await res.json();
        APP.toast('Projektet är skapat – ladda upp beskrivning och ritningar där.');
        (window.top || window).location.href = '/projects/' + p.id;
        return;
      } catch (e) { APP.toast('Projektet kunde inte skapas i plattformen (' + e.message + '). Ett tomt projekt öppnas här i stället.'); }
    }
    S.proj = { name: 'Nytt projekt', custom: true, tb: { positions: [], prereq: [], boundaries: [], options: [], sections: [] }, sheets: [], docs: [] }; S.ovr = {}; persist(); M.render(el);
  };
  $('#bjP', el).onclick = async () => { const st = document.createElement('span'); APP.toast('Läser exemplets tekniska beskrivning …'); const b = await (await fetch('data/bjorka_tb.pdf')).blob();
    S.proj = { name: 'Exempel – teknisk beskrivning', nr: '', custom: true, tb: { positions: [], prereq: [], boundaries: [], options: [], sections: [] }, sheets: [], docs: [] }; S.ovr = {};
    await ingest([new File([b], '11.2.1 W-Teknisk Beskrivning.pdf', { type: 'application/pdf' })], 'Teknisk beskrivning', st); persist(); M.render(el); };
  const dp = $('#demoP', el); if (dp) dp.onclick = () => { S.proj = demoProject(); persist(); M.render(el); };
  APP.tabs($('#tabs', el), [['lista', 'Mängdlista (' + A.rows.length + ')'], ['flaggor', 'Flaggor (' + A.flags.length + ')'], ['forut', 'Projektförutsättningar (' + S.proj.tb.prereq.length + ')'], ['grans', 'Gränsdragning (' + S.proj.tb.boundaries.length + ')'], ['lev', 'Leverantörsförfrågan (' + nLev + ')'], ['offert', 'Offert']], S.tab, k => { S.tab = k; persist(); M.render(el); });
  const T = $('#tab', el);
  ({ lista: tabLista, flaggor: tabFlaggor, forut: tabForut, grans: tabGrans, lev: tabLev, offert: tabOffert })[S.tab](T, A, cust, el);
};

function renderDocs(el) {
  const P = S.proj;
  el.innerHTML = `<div class="row" style="justify-content:space-between"><h3>Handlingar i projektet</h3><span class="small mute">Dokumenttyper hålls isär men analyseras tillsammans</span></div>
  <div class="grid g2" style="margin-top:10px"><div><table><tr><th>Typ</th><th>Fil</th><th>Innehåll</th></tr>${P.docs.map(d => `<tr><td>${esc(d.typ)}</td><td>${esc(d.namn)}</td><td class="small">${esc(d.info || '')}${M.marked.has(d.namn) ? ` <button class="small pri" data-mpdf="${esc(d.namn)}" title="Originalritningen med varje rör färgmarkerat per kategori, beteckning och meter vid röret, plus mängdförteckning efter varje blad">Markerad PDF</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="3" class="mute">Inga handlingar ännu</td></tr>'}</table></div>
  ${P.sheets.filter(sh => sh.skalaSaknas).length ? `<div class="note" style="margin-top:10px"><b>Skala saknas – mängdas inte</b>
    <p class="small">Bladen nedan har ingen skala i ritningen. Rörlängder räknas inte förrän du angett skalan och bekräftat att den stämmer mot ett känt mått på ritningen.</p>
    ${P.sheets.map((sh, i) => sh.skalaSaknas ? `<div class="row small" style="gap:6px;margin-top:4px"><span style="min-width:14em">${esc(sh.name)}</span>
      1:<input type="number" min="1" step="1" data-skala="${i}" style="width:6em" placeholder="t.ex. 50">
      <label><input type="checkbox" data-skalaok="${i}"> kontrollerad mot känt mått</label>
      <button class="small" data-skalasatt="${i}">Använd skalan</button></div>` : '').join('')}</div>` : ''}
  <div class="drop" id="dz"><b>Lägg till handlingar</b><br><span class="small">Välj typ och släpp PDF/DXF/CSV/IFC här</span><div class="row" style="justify-content:center;margin-top:8px"><select id="dtyp"><option>Teknisk beskrivning</option><option>Ritningar</option><option>Materiallista/BOM</option><option>IFC</option><option>Övriga handlingar</option></select></div><div id="dzs" class="small" style="margin-top:6px"></div></div></div>`;
  APP.dropzone($('#dz', el), '.pdf,.dxf,.dwg,.csv,.txt,.ifc', files => ingest(files, $('#dtyp', el).value, $('#dzs', el)));
  el.querySelectorAll('[data-mpdf]').forEach(b => b.onclick = () => M.saveMarked(b.dataset.mpdf));
  el.querySelectorAll('[data-skalasatt]').forEach(b => b.onclick = () => {
    const i = +b.dataset.skalasatt, sh = P.sheets[i];
    const ny = parseFloat(el.querySelector('[data-skala="' + i + '"]').value);
    if (!(ny > 0)) return APP.toast('Ange skalan, till exempel 50 för 1:50');
    if (!el.querySelector('[data-skalaok="' + i + '"]').checked) return APP.toast('Bekräfta att skalan är kontrollerad mot ett känt mått');
    M.sattSkala(sh, ny); persist(); M.render($('#main'));
  });
}
// Längder är linjära i skalan: bladet lästes med en provisorisk skala och räknas om till den verifierade.
M.sattSkala = (sh, ny) => {
  const f = ny / (sh.scale || 100);
  (sh.pipes || []).forEach(r => { r.m = Math.round(r.m * f * 100) / 100; });
  (sh.layers || []).forEach(L => { L.raw_m *= f; L.bridged_m *= f; });
  sh.scale = ny; sh.skalaSaknas = false; sh.scaleSource = '1:' + ny + ' angiven och verifierad manuellt';
  for (const d of M.marked.values()) for (const ms of d.sheets) if (ms.name === sh.name) { ms.scale = ny; ms.scaleSource = sh.scaleSource; }
};
// uppladdade ritningar hålls i minnet (sparas inte) så att markerad PDF kan byggas på originalfilen
M.marked = new Map();
M.saveMarked = async name => {
  const d = M.marked.get(name); if (!d) return null;
  try { const { data, summary } = await PDFMARK.build(new Uint8Array(await d.src.arrayBuffer()), d.sheets, { title: 'Markerad – ' + name, project: S.proj && S.proj.name });
    await APP.download(name.replace(/\.pdf$/i, '') + '_markerad.pdf', new Blob([data], { type: 'application/pdf' })); return summary;
  } catch (e) { console.error(e); APP.toast('Kunde inte skapa markerad PDF: ' + e.message); return null; }
};
async function ingest(files, typ, status) {
  const P = S.proj.demo ? (S.proj = Object.assign({}, S.proj, { demo: false, custom: true, docs: S.proj.docs.slice(), sheets: S.proj.sheets.slice() })) : S.proj;
  const pdfjs = APP.pdfjs();
  for (const f of files) {
    try {
      status.textContent = 'Läser ' + f.name + ' …';
      if (typ === 'Teknisk beskrivning') {
        const doc = await APP.openPdf(f); const r = await TBPARSER.parse(pdfjs, doc);
        if (P.name === 'Nytt projekt') P.name = f.name.replace(/\.pdf$/i, '');
        P.tb = { positions: P.tb.positions.concat(r.positions), prereq: P.tb.prereq.concat(r.prereq), boundaries: P.tb.boundaries.concat(r.boundaries), options: P.tb.options.concat(r.options), sections: P.tb.sections.concat(r.sections) };
        P.docs.push({ typ, namn: f.name, info: r.positions.length + ' positioner, ' + r.prereq.length + ' förutsättningar' + (r.positions.length ? '' : ' – inga positioner hittades (inskannad?)') });
      } else if (typ === 'Ritningar' && /\.dxf$/i.test(f.name)) {
        // konsultens egen CAD (DXF): lager, block och verklig storlek direkt – ingen OCR eller skalgissning
        const pg = DXFREAD.parse(await f.text()); const sc = pg.scaleInfo.scale; const q = PDF2DXF.quantify(pg, sc);
        const mk = PIPEMARK.mark(pg, sc, {}, null);
        const pipes = mk.rows.map(r => ({ key: r.key, display: r.display, sys: r.sys, base: r.base || '', dn: r.dn, category: r.category, m: Math.round(r.m * 100) / 100, labels: r.labels, state: r.state }));
        const nm = f.name.replace(/\.dxf$/i, '');
        P.sheets.push({ comps: mk.components || [], sheet: f.name, name: nm, scale: sc, skalaSaknas: false, scaleSource: 'DXF-modell i verklig storlek (' + (pg.units.mm === 1 ? 'mm' : pg.units.mm + ' mm/enhet') + ')', layers: q.layers.filter(l => l.raw_m > 0.05 || l.texts).slice(0, 120), texts: q.texts, pipes });
        P.docs.push({ typ, namn: f.name, info: 'DXF: ' + pg.layerTable.length + ' lager, ' + pg.ents.length + ' entiteter, ' + pg.texts.length + ' texter' + (pg.stats.inserts ? ', ' + pg.stats.inserts + ' block' : '') });
      } else if (typ === 'Ritningar' && /\.dwg$/i.test(f.name)) {
        P.docs.push({ typ, namn: f.name, info: 'DWG är AutoCADs slutna format och kan inte läsas i webbläsaren – spara som DXF (AutoCAD: Spara som → DXF, eller gratis ODA File Converter) och ladda upp DXF-filen' });
      } else if (typ === 'Ritningar') {
        const doc = await APP.openPdf(f); let n = 0; const msheets = [];
        for (let i = 1; i <= doc.numPages; i++) {
          status.textContent = f.name + ': blad ' + i + '/' + doc.numPages;
          const pg = await PDF2DXF.extractPage(pdfjs, doc, i); if (pg.kind === 'raster') continue;
          const pdfSida = await doc.getPage(i);
          if (APP.autoOcr) await APP.autoOcr(pg, pdfSida, m => status.textContent = f.name + ': blad ' + i + '/' + doc.numPages + ' – ' + m);
          // Skrafferade ytor mäts på den renderade sidan; rör som ritats i konstruktionen ska inte mängdas.
          let raster = null;
          if (window.HATCH) {
            status.textContent = f.name + ': blad ' + i + '/' + doc.numPages + ' – läser skrafferade ytor';
            try { raster = await HATCH.fromPage(pdfSida); }
            catch (e) { console.warn('Skrafferingen kunde inte läsas ur bilden, faller tillbaka på vektorerna:', e); }
          }
          const cal = PDF2DXF.calibrateFromLabels(pg); const rs = PDF2DXF.resolveScale(pg, cal); const sc = rs.scale || 100;
          const q = PDF2DXF.quantify(pg, sc);
          // först CAD (extractPage), sedan varje rör följt, namngivet och kategoriserat (lib/pipe_marker.js)
          const mk = PIPEMARK.mark(pg, sc, {}, raster);
          const pipes = mk.rows.map(r => ({ key: r.key, display: r.display, sys: r.sys, base: r.base || '', dn: r.dn, category: r.category, m: Math.round(r.m * 100) / 100, labels: r.labels, state: r.state }));
          const comps = (mk.components || []);
          P.sheets.push({ comps, sheet: f.name + ' s' + i, name: f.name.replace(/\.pdf$/i, '') + (doc.numPages > 1 ? ' s' + i : ''), scale: sc, skalaSaknas: !rs.scale, scaleSource: rs.scale ? rs.source : 'Ingen skala hittades – ange och verifiera skalan innan bladet mängdas', layers: q.layers.filter(l => l.raw_m > 0.05 || l.texts).slice(0, 120), texts: q.texts, pipes }); n++;
          msheets.push({ page: i, name: f.name.replace(/\.pdf$/i, '') + (doc.numPages > 1 ? ' s' + i : ''), scale: sc, scaleSource: rs.scale ? rs.source : '1:100 antagen', mk });
        }
        if (msheets.length) M.marked.set(f.name, { src: f, sheets: msheets });
        P.docs.push({ typ, namn: f.name, info: n + ' vektorblad' + (n < doc.numPages ? ', ' + (doc.numPages - n) + ' inskannade (ingen vektor)' : '') });
      } else if (typ === 'Materiallista/BOM') {
        const txt = await f.text(); const lines = txt.split(/\r?\n/).filter(Boolean); let n = 0;
        for (const l of lines.slice(1)) { const c = l.split(/[;\t,]/); const rsk = TBPARSER.normRsk(c.find(x => TBPARSER.normRsk(x)) || ''); const q = parseFloat((c.find(x => /^\s*\d+([.,]\d+)?\s*$/.test(x) && !TBPARSER.normRsk(x)) || '1').replace(',', '.')); if (!rsk) continue; n++; P.tb.positions.push({ id: 'BOM' + n, code: 'BOM', codeTitle: 'Materiallista', page: 1, qty: q, unit: 'st', reglerbar: false, enligtRitning: false, option: false, rsk: [{ rsk, raw: rsk }], accRsk: [], sub: [], fabrikat: null, typ: null, artnr: null, text: l, title: c.filter(x => x && !/^\d/.test(x)).join(' ').slice(0, 80) || ('RSK ' + rsk), kind: 'produkt' }); }
        P.docs.push({ typ, namn: f.name, info: n + ' rader med RSK' });
      } else { P.docs.push({ typ, namn: f.name, info: typ === 'IFC' ? 'Registrerad – rörgeometri används i Prefab-hängare' : 'Registrerad' }); }
    } catch (e) { console.error(e); P.docs.push({ typ, namn: f.name, info: 'Fel vid läsning: ' + e.message }); }
  }
  status.textContent = ''; persist(); M.render($('#main'));
}

const stTag = r => { const s = r.status; const c = s === 'Förskrivet RSK' || s === 'Vald manuellt' ? 't-ok' : s === 'Leverantörsförfrågan' || s === 'Manuell hantering' ? 't-bad' : 't-warn'; return `<span class="tag ${c}">${esc(s)}</span>`; };
function tabLista(T, A, cust, root) {
  const thr = APP.settings.reviewThreshold;
  T.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:8px"><div class="row"><label class="small">Granskningsgräns <input id="thr" type="number" min="50" max="100" value="${thr}"> %</label><span class="small mute">Rader under gränsen måste godkännas innan de går till offert.</span></div><button id="csv">Exportera mängdlista (CSV)</button></div>
  <div class="scroll card" style="padding:0"><table class="stack"><thead><tr><th>Pos</th><th>Kod</th><th>Beskrivning</th><th class="n">Mängd</th><th>Källa</th><th>Status</th><th>Dahl-artikel</th><th>Förslag (teknisk granskning)</th><th class="n">Säkerhet</th><th></th></tr></thead><tbody>
  ${A.rows.map(r => `<tr class="${r.sub ? 'sub' : ''}" data-k="${esc(r.key)}"><td><b>${esc(r.id)}</b>${r.option ? ' <span class="tag t-info">Option</span>' : ''}${r.reglerbar ? ' <span class="tag t-info">R</span>' : ''}</td><td class="mono">${esc(r.code)}</td>
  <td><details><summary>${esc(r.text)}</summary><div class="small mute" style="white-space:pre-wrap;max-width:60ch">${esc(r.full || '')}</div></details>${r.conflict ? `<div class="tag t-bad" style="margin-top:4px">${esc(r.conflict)}</div>` : ''}</td>
  <td class="n"><input type="number" step="any" value="${r.qty ?? ''}" data-q style="width:78px"> ${esc(r.unit)}</td><td class="small">${esc(r.src)}</td>
  <td>${stTag(r)}<div class="small mute">${esc(r.why || '')}</div></td>
  <td class="small">${r.art ? `<span class="mono">${esc(r.art[0])}</span> ${esc(r.art[1])}<br><span class="mute">${esc(r.art[2])} · ${kr(r.art[4])}</span>${r.alts && r.alts.length > 1 ? `<br><select data-alt>${r.alts.map(a => `<option value="${esc(a[0])}" ${a === r.art ? 'selected' : ''}>${esc(a[0] + ' ' + a[1])}</option>`).join('')}</select>` : ''}` : '<span class="mute">–</span>'}</td>
  <td class="small">${(r.sugg || []).map(a => `<div><span class="mono">${esc(a[0])}</span> ${esc(a[1])}</div>`).join('') || (r.status === 'Manuell hantering' || r.status === 'Leverantörsförfrågan' ? '<button data-ai class="small">AI-förslag</button>' : '')}<div data-aiout></div></td>
  <td class="n">${r.art ? r.conf + ' %' : '–'}</td>
  <td>${r.review ? '<button data-ok>Godkänn</button>' : (r.approved ? '<span class="tag t-ok">Godkänd</span>' : '')}</td></tr>`).join('')}
  </tbody></table></div>`;
  $('#thr', T).onchange = e => { APP.settings.reviewThreshold = Math.max(50, Math.min(100, +e.target.value || 100)); APP.save('settings', APP.settings); M.render(root); };
  T.querySelectorAll('tr[data-k]').forEach(tr => {
    const k = tr.dataset.k; const o = () => (S.ovr[k] = S.ovr[k] || {});
    tr.querySelector('[data-q]').onchange = e => { o().qty = e.target.value === '' ? null : +e.target.value; persist(); M.render(root); };
    const al = tr.querySelector('[data-alt]'); if (al) al.onchange = e => { o().rsk = e.target.value; persist(); M.render(root); };
    const ok = tr.querySelector('[data-ok]'); if (ok) ok.onclick = () => { o().ok = true; persist(); M.render(root); };
    const ai = tr.querySelector('[data-ai]'); if (ai) ai.onclick = () => aiSuggest(A.rows.find(r => r.key === k), tr.querySelector('[data-aiout]'), ai);
  });
  $('#csv', T).onclick = () => APP.download('mangdlista.csv', APP.csv([['Pos', 'Kod', 'Beskrivning', 'Mängd', 'Enhet', 'Källa', 'Status', 'RSK', 'Benämning', 'Säkerhet %', 'Konflikt'], ...A.rows.map(r => [r.id, r.code, r.text, r.qty, r.unit, r.src, r.status, r.art && r.art[0], r.art && r.art[1], r.art ? r.conf : '', r.conflict || ''])]), 'text/csv');
}
async function aiSuggest(r, out, btn) {
  const ai = await APP.ai;
  if (!ai) {
    // ingen AI-modell i den här vyn: plattformens regelmatchning ger förslaget, med skälen
    btn.disabled = true; out.textContent = 'Söker förslag …';
    try {
      const res = await fetch('/api/offert/forslag', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, APP.token ? { Authorization: 'Bearer ' + APP.token } : {}),
        body: JSON.stringify({ text: r.full || r.text || '', name: r.text || '', code: r.code || '' }) });
      if (!res.ok) throw new Error(String(res.status));
      const j = await res.json();
      out.innerHTML = (j.forslag || []).map(x => `<div><span class="mono">${esc(x.rsk)}</span> ${esc(x.namn)}<br><span class="mute">${esc((x.skal || []).join(', '))}</span></div>`).join('')
        + `<div class="mute">${esc(j.kommentar || '')}</div><div class="tag t-warn">Förslag ur regelmatchningen – inte förskrivet</div>`;
    } catch (e) { out.textContent = 'Kunde inte hämta förslag. Logga in i plattformen och försök igen.'; btn.disabled = false; }
    return;
  }
  btn.disabled = true; out.textContent = 'Söker kandidater …';
  const words = (r.full || r.text).toUpperCase().match(/[A-ZÅÄÖ]{5,}/g) || []; const cand = []; const seen = new Set();
  for (const w of [...new Set(words)].slice(0, 8)) for (const a of APP.search(w, 6)) if (!seen.has(a[0])) { seen.add(a[0]); cand.push(a); }
  try {
    const res = await ai.json(`Du hjälper en VVS-grossist (Dahl) att föreslå artiklar för en position i en teknisk beskrivning. Svara med JSON {"forslag":[{"rsk":"...","motivering":"..."}],"kommentar":"..."}. Välj högst 3 RSK ENDAST ur kandidatlistan. Om inget passar: tom lista och förklara i kommentar. Positionstext:\n${r.full || r.text}\n\nKandidater (RSK;benämning):\n${cand.slice(0, 40).map(a => a[0] + ';' + a[1]).join('\n')}`, { modelTier: 'quick' });
    const f = (res && res.forslag || []).filter(x => APP.art(x.rsk));
    out.innerHTML = f.map(x => `<div><span class="mono">${esc(x.rsk)}</span> ${esc(APP.art(x.rsk)[1])}<br><span class="mute">${esc(x.motivering || '')}</span></div>`).join('') + `<div class="mute">${esc(res && res.kommentar || '')}</div><div class="tag t-warn">Förslag – inte förskrivet</div>`;
  } catch (e) { out.textContent = e.code === 'not_granted' ? 'AI-förslag nekades.' : 'Kunde inte hämta förslag.'; btn.disabled = false; }
}
function tabFlaggor(T, A) {
  const by = {}; A.flags.forEach(f => (by[f.typ] = by[f.typ] || []).push(f));
  T.innerHTML = `<div class="note"><b>Entreprenadform:</b> ${esc(A.ef.form)} – ${esc(A.ef.how)}</div>` + (Object.entries(by).map(([t, fs]) => `<div class="card" style="margin-bottom:10px"><h3>${esc(t)} (${fs.length})</h3>${fs.map(f => `<div class="${t === 'Motstridig mängd' || t === 'Mängd saknas' || t === 'Rör utan pris' ? 'flag' : 'note'}">${esc(f.text)}</div>`).join('')}</div>`).join('') || '<div class="ok">Inga flaggor.</div>');
}
function tabForut(T) {
  const P = S.proj.tb.prereq;
  T.innerHTML = `<p class="mute">Information som inte är mängd men styr produktval (tryck, temperatur, korrosivitet, ljud, krav som min +21 °C). Hålls utanför mängdlistan.</p><div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Kod</th><th>Förutsättning</th><th>Sida</th></tr></thead><tbody>${P.map(p => `<tr><td class="mono">${esc(p.code)}</td><td>${esc(p.text)}</td><td class="n">${p.page}</td></tr>`).join('') || '<tr><td colspan="3" class="mute">Inga förutsättningar lästa</td></tr>'}</tbody></table></div>`;
}
function tabGrans(T) {
  const B = S.proj.tb.boundaries;
  T.innerHTML = `<p class="mute">Objekt/aktivitet → levereras av → monteras/ansluts av → källa. Genererad ur meningar som anger ansvar i handlingen – granska mot AF.</p><div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Objekt / aktivitet (ur handlingen)</th><th>Levereras av</th><th>Ansluts / monteras av</th><th>Utförs av</th><th>Källa</th></tr></thead><tbody>${B.map(b => `<tr><td>${esc(b.text)}</td><td>${esc(b.levererar || '–')}</td><td>${esc(b.ansluter || '–')}</td><td>${esc(b.utfor || '–')}</td><td class="mono">${esc(b.code)} s.${b.page}</td></tr>`).join('') || '<tr><td colspan="5" class="mute">Inga ansvarsangivelser hittades</td></tr>'}</tbody></table></div>`;
}
function tabLev(T, A) {
  const L = A.rows.filter(r => r.status === 'Leverantörsförfrågan' || r.status === 'Pris från leverantör' || (r.status === 'Manuell hantering' && r.kind !== 'rör'));
  const by = {}; L.forEach(r => { const f = (r.p && r.p.fabrikat) || 'Okänd leverantör'; (by[f] = by[f] || []).push(r); });
  const pre = S.proj.tb.prereq.slice(0, 8).map(p => '- ' + p.text).join('\n');
  T.innerHTML = Object.entries(by).map(([f, rs]) => {
    const txt = `Hej,\n\nVi önskar pris och leveranstid på nedanstående enligt förfrågningsunderlaget "${S.proj.name}".\n\n` + rs.map(r => `${r.id} (${r.code}) – ${r.qty ?? '?'} ${r.unit}\n${(r.full || r.text).trim()}\n`).join('\n') + `\nTekniska förutsättningar i projektet:\n${pre}\n\nMed vänlig hälsning\nDahl Sverige AB`;
    // Steg 7: förfrågan ut, och leverantörens pris in. Med inköp och pris till kund blir positionen prissatt i offerten.
    const svar = rs.map(r => { const o = S.ovr[r.key] || {}; return `<tr><td class="mono">${esc(r.id)}</td><td>${esc((r.text || '').slice(0, 70))}</td><td class="n">${r.qty ?? '?'} ${esc(r.unit || '')}</td>
      <td><input data-lev="${esc(r.key)}" data-f="levArt" value="${esc(o.levArt || '')}" placeholder="Art.nr"></td>
      <td><input data-lev="${esc(r.key)}" data-f="levInk" type="number" min="0" step="0.01" value="${o.levInk || ''}" placeholder="kr/enh"></td>
      <td><input data-lev="${esc(r.key)}" data-f="levPris" type="number" min="0" step="0.01" value="${o.levPris || ''}" placeholder="kr/enh"></td>
      <td>${r.status === 'Pris från leverantör' ? '<span class="tag t-ok">i offerten</span>' : '<span class="tag t-warn">väntar på svar</span>'}</td></tr>`; }).join('');
    return `<div class="card" style="margin-bottom:12px"><div class="row" style="justify-content:space-between"><h3>${esc(f)} – ${rs.length} position${rs.length > 1 ? 'er' : ''}</h3><button data-copy>Kopiera förfrågan</button></div><textarea readonly style="margin-top:8px;min-height:180px">${esc(txt)}</textarea>
      <h4 style="margin-top:12px">Leverantörens svar</h4><p class="small mute">Skriv in inköpspriset leverantören lämnade och priset till kund. Positionen prissätts då i offerten, med leverantörens pris som inköp.</p>
      <div class="scroll"><table class="stack"><thead><tr><th>Pos</th><th>Benämning</th><th class="n">Mängd</th><th>Art.nr</th><th>Inköp/enh</th><th>Pris till kund/enh</th><th></th></tr></thead><tbody>${svar}</tbody></table></div></div>`;
  }).join('') || '<div class="ok">Allt matchat mot Dahls sortiment – inga leverantörsförfrågningar.</div>';
  T.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(b.closest('.card').querySelector('textarea').value); APP.toast('Förfrågan kopierad'); } catch (e) { APP.toast('Markera texten och kopiera manuellt'); } });
  T.querySelectorAll('[data-lev]').forEach(i => i.onchange = () => {
    const o = (S.ovr[i.dataset.lev] = S.ovr[i.dataset.lev] || {});
    o[i.dataset.f] = i.dataset.f === 'levArt' ? i.value.trim() : (+i.value > 0 ? +i.value : null);
    persist();
    if (o.levInk > 0 && o.levPris > 0) { APP.toast('Leverantörens pris är inlagt i offerten'); M.render($('#main')); }
  });
}
function tabOffert(T, A, cust, root) {
  const rows = A.rows.filter(r => r.art && r.qty != null && !r.review);
  const base = rows.filter(r => !r.option), opt = rows.filter(r => r.option), un = A.rows.filter(r => !r.art || r.qty == null || r.review);
  const kalk = S.offer === 'kalkyl';
  const ntid = r => (S.ovr[r.key] && S.ovr[r.key].h != null) ? S.ovr[r.key].h : (r.kind === 'rör' ? 0.3 : r.sub ? 0.2 : 1.0);
  const line = r => { const p = APP.price(r.art, cust, r.qty); const h = ntid(r) * r.qty; return { r, p, h }; };
  const L = base.map(line), O = opt.map(line);
  const sum = a => a.reduce((s, x) => ({ net: s.net + x.p.summa, ink: s.ink + x.p.inkSumma, br: s.br + x.p.brutto * x.r.qty, h: s.h + x.h }), { net: 0, ink: 0, br: 0, h: 0 });
  const t = sum(L), to = sum(O); const bonusPct = S.bonusShown ? APP.bonusFor(cust, t.net) : null;
  const arb = kalk ? t.h * APP.settings.timpris : 0;
  T.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:10px">
   <div class="row"><label>Kund <select id="cust">${APP.customers.map(c => `<option value="${c.nr}" ${c.nr === cust.nr ? 'selected' : ''}>${esc(c.nr + ' – ' + c.namn)}</option>`).join('')}</select></label>
   <label>Offerttyp <select id="otyp"><option value="material" ${!kalk ? 'selected' : ''}>Materialoffert</option><option value="kalkyl" ${kalk ? 'selected' : ''}>Kalkyloffert (entreprenad)</option></select></label>
   <button id="bonus">Hämta bonusstruktur</button><label class="small"><input type="checkbox" id="int" ${S.showInt ? 'checked' : ''}> Visa interna kolumner</label></div>
   <div class="row"><button class="pri" id="dahlx" title="Försättsblad, Offert (Artnr, Ant, Benämning, Brutto, R1, R2, Netto, Enh, Total, Kalk.gr, Cp, HBRV%, LK, Not, Alternativ) och Analys per produktområde – som Dahls offertbok">Dahl-offert (Excel)</button><button id="kund">Kundoffert (CSV)</button><button id="intern">Intern kalkyl (CSV)</button>
   <button id="crmSave" title="Låser raderna som en offertversion på en affär i CRM, redo att skickas till kundens kontakter">Spara som offertversion</button></div></div>
  <div id="crmBox"></div>
  <div class="small mute">Rabattmatris: ${esc(cust.src)}. ${S.showInt ? 'Inköpspris (Cp) = prisgrund ur Dahls prisgrundsfil där den finns' + (APP.data.pg ? '' : ' (läses in …)') + ', annars bruttopris × ' + APP.settings.inkopsfaktor + ' (antagande).' : ''}</div>
  ${S.bonusShown ? `<div class="note">Bonusstruktur ${esc(cust.namn)}: ${cust.bonus.map(b => 'från ' + kr(b[0]) + ' → ' + b[1] + ' %').join(' · ')}. Offertens volym ${kr(t.net)} ger <b>${bonusPct} %</b> bonus (${kr(t.net * bonusPct / 100)}).</div>` : ''}
  <div class="card scroll" style="padding:0;margin-top:10px"><table class="stack"><thead><tr><th>Pos</th><th>RSK</th><th>Benämning</th><th class="n">Antal</th><th class="n">Bruttopris</th><th class="n">Rabatt</th><th class="n">Nettopris</th><th class="n">Summa</th>${kalk ? '<th class="n">Normtid h/enh</th><th class="n">Timmar</th>' : ''}${S.showInt ? '<th class="n">Inköp (intern)</th><th class="n">Marginal (intern)</th>' : ''}</tr></thead><tbody>
  ${L.map(x => rowHtml(x, kalk)).join('')}
  ${O.length ? `<tr><td colspan="12"><b>Optioner – särredovisas, ingår ej i summan</b></td></tr>` + O.map(x => rowHtml(x, kalk)).join('') : ''}
  </tbody></table></div>
  <div class="grid g4" style="margin-top:12px">
   <div class="card kpi"><div class="v">${kr(t.net + arb)}</div><div class="l">${kalk ? 'Entreprenadsumma (material + arbete)' : 'Materialoffert netto'}${O.length ? ' · optioner ' + kr(to.net) : ''}</div></div>
   ${kalk ? `<div class="card kpi"><div class="v">${nf1.format(t.h)} h</div><div class="l">montörstimmar × ${kr(APP.settings.timpris)}/h = ${kr(arb)}</div></div>` : `<div class="card kpi"><div class="v">${kr(t.br)}</div><div class="l">bruttovärde</div></div>`}
   ${S.showInt ? `<div class="card kpi"><div class="v">${kr(t.net - t.ink)}</div><div class="l">täckningsbidrag (intern)</div></div><div class="card kpi"><div class="v">${pct(t.net ? (t.net - t.ink) / t.net * 100 : null)}</div><div class="l">marginal totalt (intern)</div></div>` : ''}
  </div>
  ${(() => {
    if (!un.length) return '';
    // Dela upp efter vad raden faktiskt saknar. "78 rader ingår inte" utan att säga varför,
    // och utan väg vidare, ser ut som om portalen vore trasig – när den i själva verket
    // vägrar gissa mängder och artiklar den inte har underlag för.
    const utanMangd = un.filter(r => r.qty == null);
    const utanArt = un.filter(r => r.qty != null && !r.art);
    const vantar = un.filter(r => r.qty != null && r.art && r.review);
    const grupp = (rader, rubrik, forklaring, knapp) => rader.length ? '<div style="margin-top:9px">'
      + '<b>' + rader.length + (rader.length === 1 ? ' rad – ' : ' rader – ') + esc(rubrik) + '</b>'
      + '<div class="small mute">' + esc(forklaring) + '</div>'
      + '<div class="small" style="margin-top:3px">'
      + rader.slice(0, 8).map(r => esc(r.id + ' ' + (r.text || '').slice(0, 34))).join(' · ')
      + (rader.length > 8 ? ' … och ' + (rader.length - 8) + ' till' : '') + '</div>'
      + (knapp || '') + '</div>' : '';
    return '<div class="flag" style="margin-top:12px">'
      + '<b>' + un.length + ' av ' + A.rows.length + ' rader ingår inte i offerten.</b>'
      + '<div class="small mute">Portalen prissätter inget den saknar underlag för. Grupperna nedan säger vad som fattas.</div>'
      + grupp(utanMangd, 'saknar mängd', 'Beskrivningen anger ingen mängd – t.ex. antal avstick eller en dimension som ska väljas. Fyll i mängden i Mängdlistan.',
          '<button data-gatill="1" style="margin-top:5px">Visa i Mängdlistan</button>')
      + grupp(utanArt, 'saknar Dahl-artikel', 'Ingen artikel matchade texten. Välj artikel i Mängdlistan, eller lägg raden i en leverantörsförfrågan.',
          '<button data-gatill="1" style="margin-top:5px">Visa i Mängdlistan</button>')
      + grupp(vantar, 'väntar på granskning', 'Artikel och mängd finns, men träffsäkerheten ligger under granskningsgränsen. Granska dem en och en, eller godkänn allihop om förslagen ser rätt ut.',
          '<button class="pri" id="okAlla" style="margin-top:5px">Godkänn alla ' + vantar.length + '</button>')
      + '</div>';
  })()}`;
  T.querySelectorAll('[data-gatill]').forEach(b => b.onclick = () => { S.tab = 'lista'; persist(); M.render(root); });
  const okA = $('#okAlla', T);
  if (okA) okA.onclick = () => {
    const v = A.rows.filter(r => r.qty != null && r.art && r.review);
    v.forEach(r => { (S.ovr[r.key] = S.ovr[r.key] || {}).ok = true; });
    persist(); APP.toast(v.length + ' rader godkända och med i offerten.'); M.render(root);
  };
  $('#cust', T).onchange = e => { S.cust = e.target.value; persist(); M.render(root); };
  $('#otyp', T).onchange = e => { S.offer = e.target.value; persist(); M.render(root); };
  $('#int', T).onchange = e => { S.showInt = e.target.checked; persist(); M.render(root); };
  $('#bonus', T).onclick = () => { S.bonusShown = true; M.render(root); };
  T.querySelectorAll('[data-h]').forEach(i => i.onchange = e => { const k = e.target.dataset.h; (S.ovr[k] = S.ovr[k] || {}).h = +e.target.value; persist(); M.render(root); });
  const hdr = ['Pos', 'RSK', 'Benämning', 'Antal', 'Enhet', 'Bruttopris', 'Rabatt %', 'Nettopris', 'Summa'];
  $('#kund', T).onclick = () => APP.download('offert_' + cust.nr + '.csv', APP.csv([[S.offer === 'kalkyl' ? 'Kalkyloffert' : 'Materialoffert', S.proj.name, cust.namn], hdr, ...L.map(x => [x.r.id, x.r.art[0], x.r.art[1], x.r.qty, x.r.unit, x.p.brutto, x.p.rabatt, x.p.netto.toFixed(2), x.p.summa.toFixed(2)]), [], ['Optioner'], ...O.map(x => [x.r.id, x.r.art[0], x.r.art[1], x.r.qty, x.r.unit, x.p.brutto, x.p.rabatt, x.p.netto.toFixed(2), x.p.summa.toFixed(2)])]), 'text/csv');
  $('#dahlx', T).onclick = () => dahlOffer(L, O, cust, kalk);
  $('#crmSave', T).onclick = () => offertversion(T, L, O, cust, kalk);
  $('#intern', T).onclick = () => APP.download('intern_kalkyl_' + cust.nr + '.csv', APP.csv([[...hdr, 'Inköp', 'Marginal %', 'Normtid h', 'Källa', 'Status'], ...L.concat(O).map(x => [x.r.id, x.r.art[0], x.r.art[1], x.r.qty, x.r.unit, x.p.brutto, x.p.rabatt, x.p.netto.toFixed(2), x.p.summa.toFixed(2), x.p.inkSumma.toFixed(2), x.p.marginal && x.p.marginal.toFixed(1), x.h.toFixed(2), x.r.src, x.r.status])]), 'text/csv');
}
// Dahls offertbok: Försättsblad, Offert i Prixel-layout, Analys per produktområde lager/direkt
async function dahlOffer(L, O, cust, kalk) {
  const d = new Date(), iso = x => x.toISOString().slice(0, 10), giltig = new Date(d.getTime() + 10 * 864e5);
  const r2 = v => Math.round(v * 100) / 100, r1 = v => Math.round(v * 10) / 10;
  const fors = [[ 'OFFERT' ], ['Nr: ' + (S.proj.nr || '—'), '', iso(d)], [cust.namn, '', 'Kundnr: ' + cust.nr], [], ['Betr:  ' + S.proj.name], [], ['Tack för Er förfrågan.'], ['Vi offererar material enligt bifogad specifikation.'], ['Offerten är baserad på Dahls gällande prislista med avräknad kundrabatt.'],
    ['Offerten gäller till:', iso(giltig)], ['Priser:', 'Leveransdagens pris gäller. Mervärdesskatt tillkommer. För specificering se Dahls allmänna försäljning och leveransvillkor'], ['Leveransbest.:', 'AA VVS 09 om inget annat angivits.'],
    ['Leveransvillkor:', 'Utifrån Dahls allmänna försäljning och leveransvillkor'], ['Leveranstid:', 'Enligt senare överenskommelse om ej annat har angivits.'], ['Betaln. villkor:', 'Enligt avtal'],
    ['Reservationer:', 'Valuta-/råvaruförändringar: om valutaförändringar och/eller råvarupriset påverkar produktkostnaden med 3 % eller mer förbehåller vi oss rätten att påföra motsvarande justeringar av priset. Offerten gäller endast vid odelad beställning i sin helhet.'],
    ['Vi reserverar oss för ev avvikelser från materialbeskrivningen och ber Er noggrant kontrollera offerten.'], [], ['Dahl Sverige AB']];
  const hdr = ['Artnr', 'Ant', 'Benämning           Dahl  , BP', 'Brutto', 'R1', 'R2', 'Netto', 'Enh', 'Total', 'Kalk.gr', 'Cp', 'HBRV%', 'LK', 'Not', 'Artnr', 'Artikelförslag Alternativ'];
  const off = [hdr, ['', '', 'Vi är glada att offerera enligt förfrågningsunderlag:'], ['', '', 'Projekt: ' + S.proj.name], ['', '', 'Dahl Sverige AB reserverar att underlagets angivna mängder, tekniska specifikationer etc. ej överensstämmer med det offererade.'], ['', '', 'För viss föreskrivet material har Dahl valt att offerera en alternativ produkt. Detta är ett förslag och är ej projekterat eller upprättat av konsult.']];
  const ana = {}; let lastHead = null;
  const put = (x, opt) => {
    const { r, p } = x; const head = String(r.id).split('.')[0];
    if (!r.sub && !/^[↳-]/.test(head) && head !== lastHead) { off.push(['', '', (opt ? 'OPTION ' : '') + 'Pos ' + head + (r.posName ? ' ' + r.posName : '')]); lastHead = head; }
    const cp = p.inkop, hb = p.netto ? (p.netto - cp) / p.netto * 100 : null, lk = p.lager === 1 ? 'L' : p.lager === 0 ? 'T' : '';
    const alt = r.sugg && r.sugg[0] && r.sugg[0][0] !== r.art[0] ? r.sugg[0] : null;
    off.push([String(r.art[0]), opt ? 0 : r.qty, r.art[1], r2(p.brutto), p.rabatt ? r1(p.rabatt) : 'Nto', '', r2(p.netto), (r.unit || 'STK').toUpperCase(), r2(opt ? 0 : p.summa), r.art[2], r2(cp), hb == null ? '' : r1(hb), lk, p.inkopKalla === 'antagande' ? 'Cp antagen' : '', alt ? String(alt[0]) : '', alt ? alt[1] : '']);
    if (opt) return; const a = String(r.art[2] || '').slice(0, 2) || '??'; const b = ana[a] || (ana[a] = { L: [0, 0], T: [0, 0] }); const k = lk === 'L' ? 'L' : 'T'; b[k][0] += p.summa; b[k][1] += p.summa - x.p.inkSumma;
  };
  L.forEach(x => put(x, false)); if (O.length) { off.push([], ['', '', 'Förslag/tillbehör – optioner, ingår ej i summan']); lastHead = null; O.forEach(x => put(x, true)); }
  const AN = { AA: 'Värmepumpar', AB: 'Värmepannor', AC: 'Varmvattenberedare', BA: 'Radiatorer och luftvärmare', BC: 'Golvvärme', BD: 'Expansionssystem', BE: 'Reglersystem', BF: 'Mätutrustning', CA: 'Badrum', CB: 'Badrumsporslin', CC: 'Blandare', CD: 'Reservdelar och tillbehör', CE: 'Rostfri sanitet', CX: 'Sanitet special', DA: 'Pressrörsystem', DB: 'Kopparrör', DC: 'Slangar och tillbehör', DD: 'Ventiler VVS', DE: 'Ventiler och tillbehör Värme', DF: 'Inomhusavlopp', DH: 'Pexrörsystem', DX: 'Vatten special', GA: 'Smide och upphängning', HA: 'Rör och rördelar' };
  const hbrv = (f, b) => f ? r1(b / f * 100) : 0, tk = v => Math.round(v / 10) / 100;
  const an = [['', 'OFFERT ANALYS', '', 'Lager', '', '', 'Dir & Transit', '', '', 'Totalt'], ['', '', '', 'Förs tkr', 'Bidrag tkr', 'HBRV%', 'Förs tkr', 'Bidrag tkr', 'HBRV%', 'Förs tkr', 'Bidrag tkr', 'HBRV%']];
  const tot = { L: [0, 0], T: [0, 0] };
  for (const a of Object.keys(ana).sort()) { const b = ana[a]; const f = b.L[0] + b.T[0], bi = b.L[1] + b.T[1]; tot.L[0] += b.L[0]; tot.L[1] += b.L[1]; tot.T[0] += b.T[0]; tot.T[1] += b.T[1];
    an.push(['', a, AN[a] || '', tk(b.L[0]), tk(b.L[1]), hbrv(b.L[0], b.L[1]), tk(b.T[0]), tk(b.T[1]), hbrv(b.T[0], b.T[1]), tk(f), tk(bi), hbrv(f, bi)]); }
  an.push(['', '', 'Total', tk(tot.L[0]), tk(tot.L[1]), hbrv(tot.L[0], tot.L[1]), tk(tot.T[0]), tk(tot.T[1]), hbrv(tot.T[0], tot.T[1]), tk(tot.L[0] + tot.T[0]), tk(tot.L[1] + tot.T[1]), hbrv(tot.L[0] + tot.T[0], tot.L[1] + tot.T[1])]);
  an.push([], ['', 'Cp = prisgrund ur Dahls prisgrundsfil; rader märkta "Cp antagen" saknar prisgrund och räknas med bruttopris × ' + APP.settings.inkopsfaktor + '. LK: L = lagerförd, T = direkt/transit (Dahlpris).']);
  await APP.writeBook(`Offert_${String(S.proj.name).replace(/[^\wåäöÅÄÖ-]+/g, '_')}_${cust.nr}_${iso(d)}.xlsx`, { 'Försättsblad': fors, 'Offert': off, 'Analys': an }, { 'Offert': [10, 6, 40, 10, 6, 6, 10, 6, 11, 9, 10, 7, 4, 10, 10, 40] });
}
function rowHtml(x, kalk) {
  const { r, p } = x;
  return `<tr class="${r.sub ? 'sub' : ''}"><td>${esc(r.id)}${r.reglerbar ? ' <span class="tag t-info">R</span>' : ''}</td><td class="mono">${esc(r.art[0])}</td><td>${esc(r.art[1])}${p.rabattFinns ? '' : ' <span class="tag t-warn">rabattgrupp saknas</span>'}</td><td class="n">${nf1.format(r.qty)} ${esc(r.unit)}</td><td class="n">${kr(p.brutto)}</td><td class="n">${pct(p.rabatt)}</td><td class="n">${kr(p.netto)}</td><td class="n"><b>${kr(p.summa)}</b></td>${kalk ? `<td class="n"><input type="number" step="0.1" data-h="${esc(r.key)}" value="${(S.ovr[r.key] && S.ovr[r.key].h != null) ? S.ovr[r.key].h : (r.kind === 'rör' ? 0.3 : r.sub ? 0.2 : 1)}" style="width:70px"></td><td class="n">${nf1.format(x.h)}</td>` : ''}${S.showInt ? `<td class="n">${kr(p.inkSumma)}</td><td class="n">${pct(p.marginal)}</td>` : ''}</tr>`;
}
/* ---------- Spara som offertversion (CRM) ----------
   Raderna låses som en version på en affär. Kundens pris räknas på servern ur inköp och marginal, så vi skickar
   inköp per enhet och den marginal som ger exakt det nettopris kunden ser här. Interna fält lämnar aldrig snapshot. */
async function offertversion(T, L, O, cust, kalk) {
  const box = $('#crmBox', T); if (!box) return;
  if (!L.length) {
    // Utan prissatta rader blir versionen tom. Vanligaste orsaken: raderna väntar på teknisk granskning
    // och har ingen artikel ännu. Säg det i stället för att spara en tom offert.
    box.innerHTML = `<div class="card" style="margin-top:10px"><h3>Inga rader att låsa</h3>
      <p class="mute">Offerten skulle bli tom. Raderna behöver en artikel och en mängd innan de kan prissättas –
      de som väntar på granskning finns under <b>Mängdlista</b> och <b>Flaggor</b>. Lös dem först, så blir de valbara här.</p>
      <div class="btns"><button id="cvStang">Stäng</button></div></div>`;
    $('#cvStang', box).onclick = () => { box.innerHTML = ''; };
    return;
  }
  box.innerHTML = '<div class="card" style="margin-top:10px"><p class="mute">Hämtar affärer …</p></div>';
  let deals;
  try { deals = await APP.crm('GET', '/deals'); }
  catch (e) { box.innerHTML = '<div class="card" style="margin-top:10px"><h3>Kunde inte nå CRM</h3><p class="mute">' + esc(e.message) + '</p></div>'; return; }
  const giltig = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  box.innerHTML = `<div class="card" style="margin-top:10px"><h3>Spara som offertversion</h3>
    <div class="row" style="gap:10px;flex-wrap:wrap">
      <label>Affär <select id="cvDeal"><option value="">— ny affär —</option>${deals.map(d => `<option value="${esc(d.id)}">${esc(d.title + ' · ' + (d.customer || '') + ' · ' + d.stage)}</option>`).join('')}</select></label>
      <label>Namn på ny affär <input id="cvTitle" value="${esc((S.proj && S.proj.name) || 'Nytt projekt')}"></label>
      <label>Giltig till <input type="date" id="cvValid" value="${giltig}"></label>
    </div>
    <p class="small mute" style="margin-top:8px">Kund: ${esc(cust.namn)}. ${L.length} rader${O.length ? ' och ' + O.length + ' optioner' : ''} låses i versionen. Inköp, marginal och timmar följer aldrig med till kunden.</p>
    <div class="row" style="margin-top:8px"><button class="pri" id="cvGo">Spara versionen</button><button id="cvCancel">Avbryt</button></div>
    <div id="cvMsg" class="small" style="margin-top:8px"></div></div>`;
  $('#cvCancel', box).onclick = () => { box.innerHTML = ''; };
  $('#cvGo', box).onclick = async () => {
    const msg = $('#cvMsg', box), btn = $('#cvGo', box);
    btn.disabled = true; msg.textContent = 'Sparar …';
    try {
      let dealId = $('#cvDeal', box).value;
      const titel = $('#cvTitle', box).value.trim() || 'Nytt projekt';
      if (!dealId) {
        const varde = Math.round(L.reduce((s, x) => s + x.p.summa, 0));
        const nd = await APP.crm('POST', '/deals', { title: titel, customer: cust.namn, value_sek: varde, heat: 'kall' });
        dealId = nd.id;
      }
      const rad = x => {
        const q = x.r.qty || 0;
        const ink = q ? x.p.inkSumma / q : 0;            // inköp per enhet
        const net = q ? x.p.summa / q : 0;               // kundens pris per enhet
        return { beskrivning: x.r.text || x.r.id || '', antal: q, enhet: x.r.unit || 'st',
                 inkop_sek: Math.round(ink * 100) / 100,
                 marginal_procent: ink > 0 ? Math.round((net / ink - 1) * 10000) / 100 : 0,
                 key: x.r.key || '', timmar: kalk ? (x.h || 0) : 0 };
      };
      const body = {
        titel: 'Offert ' + titel, kund: cust.namn, projekt: titel,
        giltig_till: $('#cvValid', box).value,
        rader: L.map(rad),
        optioner: O.map((x, i) => ({ id: 'opt' + (i + 1), namn: x.r.text || x.r.id || ('Option ' + (i + 1)),
                                     pris_sek: Math.round(x.p.summa) })),
        villkor: ((S.proj && S.proj.tb && S.proj.tb.boundaries) || []).map(b => b.text || b).join('\n').slice(0, 4000)
      };
      const v = await APP.crm('POST', '/deals/' + dealId + '/offers', body);
      msg.innerHTML = 'Version ' + (v.number || '') + ' sparad. <a href="#crm-affar">Öppna affären i CRM</a> för att skicka den.';
      APP.toast('Offertversionen är sparad i CRM');
    } catch (e) { msg.textContent = e.message; btn.disabled = false; }
  };
}

M.onData = () => M.render($('#main'));
}
