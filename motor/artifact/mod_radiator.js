/* mod_radiator.js – Dahl Radiator- och Korsreferensagent (Utvecklarunderlag v1.0, Golden Standard)
   Underlag in (Excel, PDF, inklistrad lista eller ritning) → normalisering → deterministisk korsning mot Altech
   (lib/rad_engine.js) → QA → Excel med 9 blad + Prixel-import. Regelmotorn avgör, inte AI. */
{
const { esc, nf0, nf1, $ } = APP;
const RD = APP.mods.radiator = {};
const S = RD.st = { tab: 'kors', register: 'master', project: '', fabrikat: '', rows: null, srcName: '', overrides: {}, filter: 'alla', cov: 'TPV4', tests: null };
let M = null, LOAD = null;
const loadMaster = () => LOAD || (LOAD = APP.getJSON('data/radmaster.json').then(d => (M = d)));
const RX_DRAW = /^(TPv4|TP|C|K|V|PK|KV|T6|PV|CV)\s?(1[01]|2[012]|3[03])-(\d)(\d{2})\b/i;
const FACIT = { 'Hus 1': 12, 'Hus 2': 13, 'Hus 3': 12, 'Hus 4': 13, 'Hus 5': 12 };
const ST = {
  EXACT_MATCH: ['Exakt mått', 't-ok'], NEAREST_SHORTER: ['Närmaste kortare', 't-warn'], H200_EXACT: ['Konvektor H200 – exakt', 't-ok'], H200_NEAREST_SHORTER: ['Konvektor H200 – kortare', 't-warn'],
  NO_MATCH: ['Ingen träff', 't-bad'], OVERRIDE: ['Override', 't-warn'],
  AUTO_APPROVED: ['Auto-godkänd', 't-ok'], REVIEW_REQUIRED: ['Granska', 't-warn'], APPROVED_WITH_OVERRIDE: ['Godkänd m. override', 't-warn'], REJECTED: ['Avvisad', 't-bad'],
  POWER_HIGHER: ['Högre effekt', 't-ok'], POWER_LOWER: ['Lägre effekt', 't-warn'], COMPARABLE: ['Lika effekt', 't-ok'], TEMPERATURE_NOT_COMPARABLE: ['Ej jämförbar temperaturregim', 't-warn']
};
const tag = k => k && ST[k] ? `<span class="tag ${ST[k][1]}">${ST[k][0]}</span>` : (k ? `<span class="tag">${esc(k)}</span>` : '–');
const sgn = v => v == null ? '–' : (v > 0 ? '+' : '') + nf0.format(v);

// ---------------- Underlag in ----------------
// Kolumner hittas på rubriken; finns ingen rubrik läses raden som text och antalet tas ur raden.
const HDR = { text: /benämn|modell|beskriv|artikel(?!\s*n)|produkt|text/i, qty: /^antal|^st$|kvant|qty|^ant$/i, plac: /placer|plan|rum|våning|hus/i, pris: /pris/i, artnr: /artikel\s*n(?:r|ummer)|art\.?nr|rsk|kundens artikel/i, eff: /effekt|^watt$|^w$/i, tp: /temp|program/i, id: /^id$|test-id|pos|rad/i };
function rowsFromTable(aoa, file, sheet) {
  const out = []; if (!aoa || !aoa.length) return out;
  let h = -1, col = {};
  for (let i = 0; i < Math.min(15, aoa.length); i++) {
    const r = aoa[i].map(c => String(c ?? '')); const c = {};
    r.forEach((v, j) => { for (const [k, rx] of Object.entries(HDR)) if (c[k] == null && rx.test(v.trim()) && !(k === 'artnr' && /altech/i.test(v))) c[k] = j; });
    const ben = r.findIndex(v => /benämn|beskriv/i.test(v)); if (ben >= 0) c.text = ben;
    if (c.text != null && (c.qty != null || c.plac != null)) { h = i; col = c; break; }
  }
  // en förteckning utan antalskolumn (sortimentslista, jämförelse): rubrikraden finns ändå, och varje rad är en radiator.
  // Utan detta läses hela raden som text och första talet (t.ex. typen "11") tas för antal.
  if (h < 0) for (let i = 0; i < Math.min(15, aoa.length); i++) {
    const r = aoa[i].map(c => String(c ?? '').trim()); const c = {};
    r.forEach((v, j) => { for (const [k, rx] of Object.entries(HDR)) if (c[k] == null && rx.test(v) && !(k === 'artnr' && /altech/i.test(v))) c[k] = j; });
    const ord = r.filter(v => v && isNaN(+v.replace(',', '.'))).length;
    if (c.text != null && ord >= 3 && ord === r.filter(Boolean).length) { h = i; col = c; break; }
  }
  for (let i = h + 1; i < aoa.length; i++) {
    const r = aoa[i]; if (!r || !r.some(v => v != null && v !== '')) continue;
    if (h >= 0) {
      const text = r[col.text]; if (text == null || text === '') continue;
      out.push({ id: col.id != null && r[col.id] ? String(r[col.id]) : 'R' + (out.length + 1), text: String(text), qty: col.qty != null ? +r[col.qty] || 0 : 1, placering: col.plac != null ? r[col.plac] || '' : '', pris: col.pris != null ? r[col.pris] : null, artnr: col.artnr != null && col.artnr !== col.text ? r[col.artnr] ?? '' : '', eff: col.eff != null ? r[col.eff] : null, tp: col.tp != null && r[col.tp] ? normTp(r[col.tp]) : null, source: { fil: file, sida: sheet, rad: i + 1 } });
    } else { const l = lineRow(r.filter(v => v != null).join(' '), out.length, file, sheet, i + 1); if (l) out.push(l); }
  }
  return out;
}
const normTp = v => { const m = /(\d{2})\s*\/\s*(\d{2})(?:\s*\/\s*(\d{2}))?/.exec(String(v)); return m ? `${m[1]}/${m[2]}/${m[3] || 20}` : null; };
function lineRow(line, n, file, sida, rad) {
  const s = String(line).replace(/\s+/g, ' ').trim(); if (!s) return null;
  const c = RADENG.classify(s); if (c.kind === 'okand' && !/\d/.test(s)) return null;
  if (c.kind === 'okand' && !RADENG.parse(s) && !/termostat|ventil|konsol/i.test(s)) return null;
  // antal: "12 st", "x 12", "12 ×" eller ett ensamt heltal som inte är del av modellkoden
  const code = c.n ? c.n.kod : '';
  const rest = code ? s.replace(new RegExp(code.replace('-', '\\-')), ' ') : s;
  let q = (/(\d{1,4})\s*(?:st\b|stk\b|x\b|×)/i.exec(rest) || /(?:antal|ant\.?)\s*:?\s*(\d{1,4})/i.exec(rest) || /^(\d{1,4})\s/.exec(rest) || /\s(\d{1,4})$/.exec(rest) || [])[1];
  const eff = (/(\d{2,4})\s*W\b/.exec(rest) || [])[1];
  return { id: 'R' + (n + 1), text: s, qty: q ? +q : 1, placering: '', eff: eff ? +eff : null, tp: normTp(s), source: { fil: file, sida, rad } };
}
async function rowsFromPdf(file) {
  const doc = await APP.openPdf(file); const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p); const tc = await page.getTextContent();
    const lines = new Map(); for (const it of tc.items) { if (!it.str.trim()) continue; const y = Math.round(it.transform[5] / 2.5); const l = lines.get(y) || []; l.push(it); lines.set(y, l); }
    [...lines.keys()].sort((a, b) => b - a).forEach((y, i) => { const txt = lines.get(y).sort((a, b) => a.transform[4] - b.transform[4]).map(t => t.str).join(' '); const r = lineRow(txt, out.length, file.name, p, i + 1); if (r) out.push(r); });
  }
  return out;
}
// Ritning: radiatorbeteckningar på planen, grupperade per hus (k-means kring HUS-texterna)
function groupHouses(rads, texts) {
  const hus = texts.filter(t => /^HUS\s?\d{1,2}$/i.test(t.s));
  if (!hus.length) { rads.forEach(r => r.hus = 'Ritning'); return; }
  let C = hus.map(h => ({ n: h.s.replace(/HUS\s?/i, 'Hus '), x: h.x, y: h.y })); let as = [];
  for (let it = 0; it < 40; it++) {
    as = rads.map(r => C.reduce((b, c, i) => Math.hypot(c.x - r.x, c.y - r.y) < Math.hypot(C[b].x - r.x, C[b].y - r.y) ? i : b, 0));
    C = C.map((c, i) => { const m = rads.filter((_, j) => as[j] === i); return m.length ? { n: c.n, x: m.reduce((s, r) => s + r.x, 0) / m.length, y: m.reduce((s, r) => s + r.y, 0) / m.length } : c; });
  }
  rads.forEach((r, i) => r.hus = C[as[i]].n);
}
function rowsFromDrawing(texts, name) {
  const effs = texts.filter(t => /^\d{2,4}\s?W\b/.test(t.s)); const rads = [];
  for (const t of texts) { const m = RX_DRAW.exec(t.s); if (!m) continue; const e = effs.filter(e => Math.abs(e.x - t.x) < 900 && e.y < t.y && t.y - e.y < 700).sort((a, b) => (t.y - a.y) - (t.y - b.y))[0];
    rads.push({ label: t.s.split(/\s+(?=Right|Left)/)[0].replace(/\s+/g, ' '), hv: /Right/i.test(t.s) ? ' höger' : /Left/i.test(t.s) ? ' vänster' : '', x: t.x, y: t.y, proj: e ? +/^(\d+)/.exec(e.s)[1] : null }); }
  groupHouses(rads, texts);
  const g = new Map(); for (const r of rads) { const k = r.hus + '|' + r.label + r.hv; const v = g.get(k) || { hus: r.hus, label: r.label + r.hv, n: 0, proj: 0 }; v.n++; v.proj += r.proj || 0; g.set(k, v); }
  return { rows: [...g.values()].sort((a, b) => a.hus.localeCompare(b.hus) || a.label.localeCompare(b.label)).map((v, i) => ({ id: 'R' + (i + 1), text: v.label, qty: v.n, placering: v.hus, proj: v.proj, source: { fil: name, sida: 1, rad: null, dupCheck: false } })), rads };
}

// ---------------- körning ----------------
function current() {
  if (!S.rows) return null;
  return RADENG.run(M, S.rows, { register: S.register, overrides: S.overrides, project: S.project, user: 'projektkontoret' });
}
// Projektering (IFC): radiatorerna förs över som rader och korsas med samma regler som en inläst lista
RD.importLines = (lines, src, project) => { S.rows = lines.map((l, i) => lineRow(l, i, src, null, i + 1)).filter(Boolean).map((r, i) => ({ ...r, id: 'R' + (i + 1) }));
  S.srcName = src; S.project = project || S.project; S.overrides = {}; S.tab = 'kors'; S.draw = null; };
// motorns API använder samma funktioner som vyn
RD.api = { load: loadMaster, get M() { return M; }, rowsFromTable, lineRow, rowsFromDrawing: (...a) => rowsFromDrawing(...a),
  run: (rows, o = {}) => RADENG.run(M, rows, { register: o.register || 'master', overrides: o.overrides || {}, project: o.project || '', user: o.user || 'api' }),
  workbook: (R, o = {}) => RADENG.workbook(M, R, { project: o.project || '', fabrikat: o.fabrikat || fabrikatOf(R) }), filename: (...a) => RADENG.filename ? RADENG.filename(...a) : null };
const fabrikatOf = R => { const s = [...new Set(R.results.map(r => r.serie).filter(Boolean))]; return S.fabrikat || (s.length === 1 ? M.kallserier[s[0]].namn.replace(/\s+/g, '-') : s.length ? 'Blandat' : 'Okant'); };

RD.render = async (el) => {
  if (!M) { el.innerHTML = '<div class="card"><h3>Läser in masterdata …</h3></div>'; try { await loadMaster(); } catch (e) { el.innerHTML = `<div class="card"><h3>Masterdata kunde inte läsas</h3><p>${esc(e.message)}</p></div>`; return; } }
  const R = current();
  const blockers = R ? R.qa.filter(q => q.status === 'FAIL' && q.blocking) : [];
  el.innerHTML = `<div class="head"><div><h1>Radiatorkors → Altech</h1>
   <p>Underlag (offert, Excel, PDF, lista eller ritning) läses, normaliseras och korsas deterministiskt mot Dahls verifierade Altech-register: samma typ + höjd + längd, annars närmast kortare; H200 blir Altech Konvektor H200 med konsoler. Ingenting gissas – det som saknas hamnar på Avvikelser.</p></div>
   <div class="small mute" style="text-align:right">Regelverk ${esc(M.versions.rule_set_version)} · masterdata ${esc(M.versions.master_data_version)}<br>app ${esc(M.versions.application_version)} · Prixel ${esc(M.versions.prixel_export_version)}</div></div>
  <div class="card"><div class="row" style="flex-wrap:wrap;gap:8px">
    <label>Projekt <input id="proj" value="${esc(S.project)}" placeholder="t.ex. Explora" style="width:160px"></label>
    <label>Register <select id="reg"><option value="master" ${S.register === 'master' ? 'selected' : ''}>Altech masterregister (verifierat)</option><option value="test" ${S.register === 'test' ? 'selected' : ''}>Begränsat testregister – exempeldata</option></select></label>
    <span class="drop" id="dz" style="padding:8px 12px">Underlag: Excel, CSV, PDF eller ritning</span>
    <button id="ex1">Exempel: Explora (G40, 46 rader)</button><button id="ex2">Testdata 02</button><button id="ex3">Ritning: Najaden 1 (TPv4)</button>
    <button id="paste">Klistra in lista</button></div>
    ${S.srcName ? `<div class="small mute" style="margin-top:6px">Underlag: <b>${esc(S.srcName)}</b> · ${S.rows.length} rader${S.register === 'test' ? ' · <span class="tag t-warn">TESTREGISTER – får inte användas i verkligt projekt</span>' : ''}</div>` : ''}</div>
  ${R ? kpis(R, blockers) : '<div class="card"><p>Välj ett underlag eller ett exempel ovan. Acceptanstesterna T01–T15 finns under egen flik.</p></div>'}
  <div class="tabs" id="tabs" style="margin-top:12px"></div><div id="tb"></div>`;
  APP.tabs($('#tabs', el), [['kors', 'Korsreferens' + (R ? ` (${R.results.length})` : '')], ['avv', 'Avvikelser' + (R ? ` (${R.deviations.length})` : '')], ['qa', 'Kvalitetssäkring'], ['prixel', 'Prixel'], ['konsol', 'Konvektor & konsol'], ['ritning', 'Ritning'], ['master', 'Masterdata'], ['tack', 'Täckningsgrad'], ['test', 'Acceptanstester T01–T15']], S.tab, k => { S.tab = k; RD.render(el); });
  const T = $('#tb', el);
  ({ kors: tabKors, avv: tabAvv, qa: tabQa, prixel: tabPrixel, konsol: tabKonsol, ritning: tabRitning, master: tabMaster, tack: tabTack, test: tabTest }[S.tab])(T, R, el);
  $('#proj', el).onchange = e => { S.project = e.target.value.trim(); RD.render(el); };
  $('#reg', el).onchange = e => { S.register = e.target.value; RD.render(el); };
  $('#ex1', el).onclick = async () => { const d = await APP.getJSON('data/rad_explora.json'); S.rows = d.rows; S.srcName = 'Explora_Grad_IN_G40 (projektets G40-lista, 46 rader)'; S.project = 'Explora'; S.register = 'master'; S.overrides = {}; S.tab = 'kors'; RD.render(el); };
  $('#ex2', el).onclick = () => { S.rows = M.test.testdata.map(r => ({ id: r[0], artnr: r[1], text: r[2], qty: r[3], placering: r[4], pris: r[5], source: { fil: '02_Testdata_Representativ_Indata.xlsx', sida: 'Indata' } })); S.srcName = '02_Testdata_Representativ_Indata.xlsx'; S.project = 'Testdata'; S.register = 'test'; S.overrides = {}; S.tab = 'kors'; RD.render(el); };
  $('#ex3', el).onclick = () => { if (!APP.waitData(el)) return; const d = rowsFromDrawing(APP.data.demo.najaden.texts, 'VS-500-1-014.pdf'); S.rows = d.rows; S.draw = d; S.srcName = 'VS-500-1-014.pdf – Najaden 1, plan 14 (radiatorer per hus)'; S.project = 'Najaden1'; S.register = 'master'; S.overrides = {}; S.tab = 'kors'; RD.render(el); };
  $('#paste', el).onclick = () => { const t = prompt('Klistra in materiallistan – en rad per produkt (t.ex. "12 st GRAD 40 V 11-304 Plan 3"):'); if (!t) return; S.rows = t.split(/\r?\n/).map((l, i) => lineRow(l, i, 'Inklistrad lista', null, i + 1)).filter(Boolean).map((r, i) => ({ ...r, id: 'R' + (i + 1) })); S.srcName = 'Inklistrad lista'; S.overrides = {}; RD.render(el); };
  APP.dropzone($('#dz', el), '.xlsx,.xls,.xlsm,.csv,.txt,.pdf', async files => {
    const rows = []; const names = [];
    for (const f of files) {
      names.push(f.name);
      try {
        if (/\.pdf$/i.test(f.name)) {
          const doc = await APP.openPdf(f); const pg = await PDF2DXF.extractPage(APP.pdfjs(), doc, 1);
          const isDrawing = pg.view[2] - pg.view[0] > 1500 && pg.ents.length > 3000;
          if (isDrawing) { const rs = PDF2DXF.resolveScale(pg, PDF2DXF.calibrateFromLabels(pg)); const q = PDF2DXF.quantify(pg, rs.scale || 100); let texts = q.texts;
            if (!texts.some(t => RX_DRAW.test(t.s))) { APP.toast('Inga radiatorbeteckningar i texten – kör OCR …'); const page = await doc.getPage(1); const w = await APP.ocrPage(page); const k = PDF2DXF.PT2MM * (rs.scale || 100); texts = texts.concat(w.map(t => ({ s: t.str, x: (t.x - pg.view[0]) * k, y: (t.y - pg.view[1]) * k }))); }
            const d = rowsFromDrawing(texts, f.name); S.draw = d; rows.push(...d.rows); }
          else rows.push(...await rowsFromPdf(f));
        } else if (/\.(csv|txt)$/i.test(f.name)) { const t = await f.text(); const aoa = t.split(/\r?\n/).map(l => l.split(/[;\t]/)); rows.push(...rowsFromTable(aoa, f.name, null)); }
        else { const b = await APP.readBook(f); for (const [n, aoa] of Object.entries(b)) rows.push(...rowsFromTable(aoa, f.name, n)); }
      } catch (e) { APP.toast(f.name + ': ' + e.message, 7000); }
    }
    if (!rows.length) { APP.toast('Inga radiator- eller tillbehörsrader hittades i underlaget.'); return; }
    S.rows = rows.map((r, i) => ({ ...r, id: r.id && !/^R\d+$/.test(r.id) ? r.id : 'R' + (i + 1) })); S.srcName = names.join(', '); S.project = S.project || names[0].replace(/\.[^.]+$/, ''); S.overrides = {}; S.tab = 'kors'; RD.render(el);
  });
  const ex = $('#xlsx', el); if (ex) ex.onclick = async () => {
    const d = new Date().toISOString().slice(0, 10); const fn = RADENG.filename(S.project || 'Projekt', fabrikatOf(R), d);
    const wb = RADENG.workbook(M, R, { project: S.project, fabrikat: fabrikatOf(R) });
    if (blockers.length) { delete wb['Prixel import']; delete wb['Prixel summerad']; }
    const chk = await APP.writeBook(fn, wb); if (chk.formulas) APP.toast('Varning: ' + chk.formulas + ' formler hittades i filen');
  };
};
function kpis(R, blockers) {
  const s = R.summary;
  return `<div class="grid g4" style="margin-top:12px"><div class="card kpi"><div class="v">${nf0.format(s.radiatorer)}</div><div class="l">radiatorer i ${s.radiatorrader} rader${s.tillbehorsrader ? ` · ${s.tillbehorsrader} tillbehör exkluderade` : ''}</div></div>
   <div class="card kpi"><div class="v">${s.exakta + s.kortare + s.konvektor}</div><div class="l">träffar: ${s.exakta} exakta · ${s.kortare} kortare · ${s.konvektor} konvektor</div></div>
   <div class="card kpi"><div class="v" style="color:${s.ingen + s.utanRsk ? 'var(--bad,#b42318)' : 'inherit'}">${s.ingen + s.utanRsk}</div><div class="l">utan RSK (${s.ingen} ingen träff${s.utanRsk ? `, ${s.utanRsk} H/V saknas` : ''}) → Avvikelser</div></div>
   <div class="card kpi"><div class="v">${s.prixelrader}</div><div class="l">Prixel-rader · ${blockers.length ? `<b style="color:var(--neg)">export spärrad: ${blockers.map(b => b.id).join(', ')}</b>` : 'QA godkänd'}</div></div></div>
   <div class="row" style="margin-top:10px;gap:8px"><button class="pri" id="xlsx">Excel + Prixel (${RADENG.filename(S.project || 'Projekt', fabrikatOf(R), new Date().toISOString().slice(0, 10))})</button><span class="small mute">Körnings-ID ${esc(R.manifest.run_id)} · ${R.register === 'test' ? 'begränsat testregister' : 'masterregister'}</span></div>`;
}
function tabKors(T, R, el) {
  if (!R) { T.innerHTML = ''; return; }
  const hasPl = R.results.some(r => r.placering);
  const f = S.filter; const rows = R.results.filter(r => f === 'alla' || (f === 'granska' && r.approval_status !== 'AUTO_APPROVED') || (f === 'ingen' && !r.selected_article_rsk));
  T.innerHTML = `<div class="row small" style="margin:8px 0;gap:6px">Visa <select id="flt"><option value="alla">Alla rader</option><option value="granska" ${f === 'granska' ? 'selected' : ''}>Kräver granskning</option><option value="ingen" ${f === 'ingen' ? 'selected' : ''}>Utan RSK</option></select>
   <span class="mute">Godkännande: exakt storlek och Altech högst 3,0 % lägre effekt, eller kortare med minst lika hög effekt – annars granskning. Geometrisk träff är inte tekniskt godkännande.</span></div>
  <div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Rad</th><th>Original</th><th class="n">Antal</th>${hasPl ? '<th>Placering</th>' : ''}<th>Normaliserat</th><th>Vald Altech</th><th>Valt RSK</th><th class="n">Δ längd</th><th class="n">Effekt orig → Altech</th><th class="n">Δ effekt</th><th>Matchning</th><th>Teknik</th><th>Status</th><th></th></tr></thead><tbody>
  ${rows.map(r => `<tr><td class="mono small">${esc(r.project_source_row_id)}</td><td style="white-space:nowrap"><b>${esc(r.original_text)}</b><div class="small mute">${esc(r.serie ? M.kallserier[r.serie].namn : 'serie okänd')} ${r.verification_status === 'VERIFIED' ? '✓' : '· ej verifierad'}</div></td><td class="n">${r.antal}</td>${hasPl ? `<td class="small">${esc(r.placering)}</td>` : ''}
   <td class="small" style="white-space:nowrap">${r.normalized_type} · H${r.normalized_height_mm} · L${r.normalized_length_mm}${r.normalized_orientation ? ' · ' + esc(r.normalized_orientation) : ''}</td>
   <td style="white-space:nowrap">${r.selected_product ? esc(r.selected_product.replace(/ H\d+$/, '')) + `<div class="small mute">H${r.selected_height_mm} L${r.selected_length_mm}</div>` : '–'}</td>
   <td style="white-space:nowrap">${r.selected_article_rsk ? `<span class="mono">${r.selected_article_rsk}</span><div class="small mute">${esc(r.rsk_rule.replace('Vändbar – gemensamt RSK', 'gemensamt'))}</div>` : `<span class="tag t-bad">tomt</span>${r.rsk_rule ? `<div class="small mute">${esc(r.rsk_rule)}</div>` : ''}`}</td>
   <td class="n">${sgn(r.length_difference_mm)}</td>
   <td class="n small">${r.original_output_w ?? '–'} → ${r.selected_output_w ?? '–'} W<div class="mute">${esc(r.temperature_regime || '')}</div></td>
   <td class="n">${r.output_difference_w == null ? '–' : sgn(r.output_difference_w) + ' W<div class="small mute">' + (r.output_difference_percent > 0 ? '+' : '') + nf1.format(r.output_difference_percent) + ' %</div>'}</td>
   <td>${tag(r.match_status)}</td><td>${tag(r.technical_review_status)}</td><td>${tag(r.approval_status)}${r.codes.length ? `<div class="small mono mute">${r.codes.join(' ')}</div>` : ''}${r.warnings.map(w => `<div class="small" style="color:var(--warn)">${esc(w)}</div>`).join('')}</td>
   <td>${r.selected_product || r.match_status === 'NO_MATCH' ? `<button class="small" data-ov="${esc(r.project_source_row_id)}" title="Projektspecifik override – kräver motivering, loggas och ändrar aldrig regel eller masterdata">Override</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
  ${R.accessories.length ? `<details class="card" style="margin-top:10px"><summary>Exkluderat som tillbehör eller oklart (${R.accessories.length})</summary><table><tbody>${R.accessories.map(a => `<tr><td class="mono small">${esc(a.id)}</td><td>${esc(a.text)}</td><td class="n">${a.qty ?? ''}</td><td>${a.kind === 'tillbehor' ? '<span class="tag">Tillbehör</span>' : '<span class="tag t-warn">Oklart – E010</span>'}</td></tr>`).join('')}</tbody></table></details>` : ''}
  ${R.audit.length ? `<details class="card" style="margin-top:10px" open><summary>Auditlogg (${R.audit.length})</summary><table><thead><tr><th>Tid</th><th>Användare</th><th>Rad</th><th>Begärd längd</th><th>Motivering</th><th>Resultat</th><th>Regel</th></tr></thead><tbody>${R.audit.map(a => `<tr><td class="small">${esc(a.ts)}</td><td>${esc(a.user_id)}</td><td>${esc(a.row)}</td><td>L${a.new_value}</td><td>${esc(a.reason)}</td><td>${esc(a.result)}</td><td class="small">${esc(a.rule_version)}</td></tr>`).join('')}</tbody></table></details>` : ''}`;
  $('#flt', T).onchange = e => { S.filter = e.target.value; RD.render(el); };
  T.querySelectorAll('[data-ov]').forEach(b => b.onclick = () => {
    const id = b.dataset.ov; const r = R.results.find(x => x.project_source_row_id === id);
    const lens = R.reg.filter(x => x.typ === r.normalized_type && x.h === r.normalized_height_mm && ((r.normalized_height_mm === 200) === (x.serie === 'Konvektor'))).map(x => x.l).sort((a, b) => a - b);
    const L = prompt(`Projektspecifik override för ${r.original_text}.\nTillgängliga längder hos Altech (typ ${r.normalized_type}, H${r.normalized_height_mm}): ${lens.join(', ') || 'inga'}\nAnge längd (tomt = ta bort override):`, ''); if (L === null) return;
    if (!L) { delete S.overrides[id]; RD.render(el); return; }
    const reason = prompt('Motivering (krävs – sparas i auditloggen):', ''); const ok = reason && confirm(`Godkänner du som teknisk granskare att ${r.original_text} korsas mot L${L}? Regeln och masterdata ändras inte.`);
    S.overrides[id] = { length: +L, reason: reason || '', approved: !!ok }; RD.render(el);
  });
}
function tabAvv(T, R) {
  if (!R) { T.innerHTML = ''; return; }
  const by = {}; R.deviations.forEach(d => by[d.code] = (by[d.code] || 0) + 1);
  T.innerHTML = `<div class="row small" style="margin:8px 0;flex-wrap:wrap;gap:6px">${Object.entries(by).map(([c, n]) => `<span class="tag t-warn">${c} ${RADENG.DEV[c]} · ${n}</span>`).join('') || '<span class="tag t-ok">Inga avvikelser</span>'}</div>
  <div class="card scroll" style="padding:0"><table><thead><tr><th>Rad</th><th>Kod</th><th>Avvikelse</th><th>Åtgärd</th></tr></thead><tbody>${R.deviations.map(d => `<tr><td class="mono small">${esc(d.id)}</td><td class="mono">${d.code}</td><td>${esc(d.text)}</td><td class="small">${esc(d.action)}</td></tr>`).join('')}</tbody></table></div>
  <p class="small mute">Rader utan verifierat RSK exporteras inte till Prixel. Saknat värde lämnas tomt och markeras – det gissas aldrig.</p>`;
}
function tabQa(T, R) {
  if (!R) { T.innerHTML = ''; return; }
  const c = s => s === 'PASS' ? 't-ok' : s === 'FAIL' ? 't-bad' : '';
  T.innerHTML = `<div class="card scroll" style="padding:0;margin-top:8px"><table><thead><tr><th>ID</th><th>Område</th><th>Kontroll (04 Kvalitetssäkringschecklista)</th><th>Status</th><th>Kommentar</th></tr></thead><tbody>${R.qa.map(q => `<tr><td class="mono">${q.id}</td><td>${esc(q.area)}</td><td>${esc(q.check)}${q.blocking ? ' <span class="small mute">(blockerande)</span>' : ''}</td><td><span class="tag ${c(q.status)}">${q.status}</span></td><td class="small">${esc(q.comment)}</td></tr>`).join('')}</tbody></table></div>
  <div class="card" style="margin-top:10px"><h3>Versionsmanifest</h3><table><tbody>${Object.entries(R.manifest).filter(([k]) => k !== 'sources').map(([k, v]) => `<tr><td class="mono small">${esc(k)}</td><td>${esc(String(v))}</td></tr>`).join('')}<tr><td class="mono small">sources</td><td class="small">${R.manifest.sources.map(esc).join('<br>')}</td></tr></tbody></table><p class="small mute">Samma indata och samma versioner ger samma körnings-ID och samma resultat. Blockerande FAIL spärrar Prixel-exporten.</p></div>`;
}
function tabPrixel(T, R) {
  if (!R) { T.innerHTML = ''; return; }
  T.innerHTML = `<div class="grid g2" style="margin-top:8px"><div class="card scroll" style="padding:0"><h3 style="padding:10px 12px 0">Prixel import (${R.prixel.length})</h3><table><thead><tr><th>Artnr</th><th class="n">Ant</th><th>Kontrollkälla</th></tr></thead><tbody>${R.prixel.map(p => `<tr${p._kind === 'konsol' ? ' style="background:var(--surf-soft)"' : ''}><td class="mono">${esc(p.Artnr)}</td><td class="n">${String(p.Ant).replace('.', ',')}</td><td class="small">${esc(p.Kontrollkälla)}</td></tr>`).join('')}</tbody></table></div>
  <div class="card scroll" style="padding:0"><h3 style="padding:10px 12px 0">Prixel summerad (${R.prixelSum.length})</h3><table><thead><tr><th>Artnr</th><th class="n">Ant</th><th>Kontrollkälla</th></tr></thead><tbody>${R.prixelSum.map(p => `<tr><td class="mono">${esc(p.Artnr)}</td><td class="n">${String(p.Ant).replace('.', ',')}</td><td class="small">${esc(p.Kontrollkälla)}</td></tr>`).join('')}</tbody></table></div></div>
  <p class="small mute">Artnr lagras som text, Ant som tal, inga formler. Konsolraden står direkt under sin konvektor och har Ant = par per konvektor (inte multiplicerat med antalet konvektorer). I den summerade listan är konsolerna totalt antal par.</p>`;
}
function tabKonsol(T, R) {
  if (!R) { T.innerHTML = ''; return; }
  T.innerHTML = `<div class="card scroll" style="padding:0;margin-top:8px"><table><thead><tr><th>Rad</th><th>Original</th><th class="n">Konvektorer</th><th>Konvektor</th><th class="n">Vald längd</th><th>Konvektor-RSK</th><th class="n">Fysiska konsoler/st</th><th class="n">Par/konvektor (Prixel Ant)</th><th>Konsol-RSK</th><th class="n">Totalt par</th></tr></thead><tbody>${R.konsol.map(k => `<tr><td class="mono small">${esc(k.id)}</td><td>${esc(k.original_text)}</td><td class="n">${k.antal}</td><td>Typ ${k.typ} H${k.h}</td><td class="n">${k.l}</td><td class="mono">${k.rsk}</td><td class="n">${k.phys}</td><td class="n"><b>${String(k.pairs).replace('.', ',')}</b></td><td class="mono">${k.konsol || '–'}</td><td class="n">${String(k.total_par).replace('.', ',')}</td></tr>`).join('') || '<tr><td colspan="10" class="mute">Inga H200-konvektorer i underlaget.</td></tr>'}</tbody></table></div>
  <p class="small mute">Fysiska konsoler = MAX(2; AVRUNDA.UPPÅT(L/600)). Typ 22 H200 → 6739888, Typ 33 H200 → 6712064, 1 artikel = 1 par. Konvektorernas effekt är normvärmeavgivning 75/65/20 och jämförs därför inte mot 55/45-källor.</p>`;
}
function tabRitning(T, R, el) {
  const d = S.draw;
  if (!d) { T.innerHTML = `<div class="card" style="margin-top:8px"><p>Ladda en ritning (PDF) i underlagsfältet eller välj <b>Ritning: Najaden 1</b>. Radiatorbeteckningarna mängdas per hus och korsas sedan med samma regler som en offertlista.</p></div>`; return; }
  const houses = [...new Set(d.rads.map(r => r.hus))].sort(); const per = {}; d.rads.forEach(r => per[r.hus] = (per[r.hus] || 0) + 1);
  const labels = [...new Set(d.rads.map(r => r.label + r.hv))].sort();
  T.innerHTML = `<div class="card" style="margin-top:8px"><div class="small">${S.srcName.startsWith('VS-500') ? `<b>Kontroll mot er Excel (Najaden1_radiatormangning.xlsx):</b> ${Object.entries(FACIT).map(([h, n]) => `${h}: ${per[h] || 0}/${n} ${per[h] === n ? '✓' : '✗'}`).join(' · ')}` : ''}</div></div>
  <div class="card scroll" style="padding:0;margin-top:8px"><table><thead><tr><th>Beteckning</th>${houses.map(h => `<th class="n">${esc(h)}</th>`).join('')}<th class="n">Totalt</th><th class="n">Projekterad effekt</th></tr></thead><tbody>${labels.map(l => { const rs = d.rads.filter(r => r.label + r.hv === l); return `<tr><td><b>${esc(l)}</b></td>${houses.map(h => `<td class="n">${rs.filter(r => r.hus === h).length || ''}</td>`).join('')}<td class="n"><b>${rs.length}</b></td><td class="n">${nf0.format(rs.reduce((s, r) => s + (r.proj || 0), 0))} W</td></tr>`; }).join('')}
  <tr><td><b>Summa</b></td>${houses.map(h => `<td class="n"><b>${per[h] || 0}</b></td>`).join('')}<td class="n"><b>${d.rads.length}</b></td><td class="n">${nf0.format(d.rads.reduce((s, r) => s + (r.proj || 0), 0))} W</td></tr></tbody></table></div>
  <p class="small mute">Projekterad effekt på ritningen är dimensionerande behov, inte katalogeffekt i ett angivet temperaturprogram – den jämförs inte mot Altechs 55/45-värden utan visas för teknisk granskning.</p>`;
}
function tabMaster(T) {
  const A = M.altech;
  T.innerHTML = `<div class="grid g3" style="margin-top:8px"><div class="card kpi"><div class="v">${A.typD.length}</div><div class="l">Altech Typ D storlekar · ${A.typD.reduce((s, x) => s + (x.rskV ? 2 : 1), 0)} RSK · 55/45 och 60/45</div></div>
   <div class="card kpi"><div class="v">${A.konvektor.length}</div><div class="l">Altech konvektorer (Typ 22/33, H150/H200) · 75/65/20</div></div>
   <div class="card kpi"><div class="v">${Object.values(M.kallserier).reduce((s, x) => s + x.reg.length, 0)}</div><div class="l">källmodeller: ${Object.values(M.kallserier).map(x => x.namn + ' ' + x.reg.length).join(' · ')}</div></div></div>
  <div class="card" style="margin-top:10px"><h3>Källhierarki och dataklasser</h3><table><thead><tr><th>Fil</th><th>Roll</th><th>Klass</th><th>Kontrollsumma</th></tr></thead><tbody>${M.kallor.map(k => `<tr><td>${esc(k.fil)}</td><td>${esc(k.roll)}</td><td><span class="tag ${/Exempel/.test(k.klass) ? 't-warn' : ''}">${esc(k.klass)}</span></td><td class="mono small">${k.sha}</td></tr>`).join('')}</tbody></table>
   <p class="small mute">Projektdata (antal, pris, placering, originalmodell) skriver aldrig tillbaka till masterdata. Exempelarbetsbok och testdata används bara i acceptanstesterna och märks tydligt när de väljs.</p></div>
  <details class="card"><summary>Altech Typ D – fast sortimentsregister (${A.typD.length})</summary><div class="scroll" style="max-height:420px"><table><thead><tr><th>Fam</th><th class="n">H</th><th class="n">L</th><th>RSK höger/gem.</th><th>RSK vänster</th><th class="n">55/45/20</th><th class="n">60/45/20</th><th>Källa</th></tr></thead><tbody>${A.typD.map(x => `<tr><td>${x.fam}</td><td class="n">${x.h}</td><td class="n">${x.l}</td><td class="mono">${x.rskH || ''}</td><td class="mono">${x.rskV || ''}</td><td class="n">${x.eff['55/45/20'] ?? ''}</td><td class="n">${x.eff['60/45/20'] ?? ''}</td><td class="small">${esc(x.pos || '')}</td></tr>`).join('')}</tbody></table></div></details>
  <details class="card"><summary>Altech konvektorer och väggkonsoler</summary><div class="scroll" style="max-height:420px"><table><thead><tr><th>Konvektor</th><th class="n">L</th><th>RSK</th><th class="n">75/65/20</th><th>Beställningsvara</th></tr></thead><tbody>${A.konvektor.map(x => `<tr><td>${x.fam}</td><td class="n">${x.l}</td><td class="mono">${x.rskH}</td><td class="n">${x.eff['75/65/20']}</td><td>${x.bestallningsvara ? 'B' : ''}</td></tr>`).join('')}</tbody></table>
   <table style="margin-top:8px"><thead><tr><th>Väggkonsol</th><th>RSK</th><th>Förpackning</th></tr></thead><tbody>${A.konsol.map(k => `<tr><td>Typ ${k.typ} H${k.h}</td><td class="mono">${k.rsk}</td><td>${k.fp}</td></tr>`).join('')}</tbody></table></div></details>`;
}
function tabTack(T, R, el) {
  const c = RADENG.coverage(M, S.cov);
  T.innerHTML = `<div class="row" style="margin:8px 0"><label>Idealsortiment <select id="cov">${Object.entries(M.kallserier).map(([k, v]) => `<option value="${k}" ${k === S.cov ? 'selected' : ''}>${esc(v.namn)}</option>`).join('')}</select></label><span class="small mute">Täckningsgrad = kombinationer i Altech Typ D som finns i idealsortimentet / kombinationer i idealsortimentet. En storleksmodell = Typ + Höjd + Längd; H/V räknas inte separat.</span></div>
  <div class="grid g4"><div class="card kpi"><div class="v">${nf1.format(c.grad * 100)} %</div><div class="l">${esc(c.namn)} täckt av Altech Typ D (${c.tackt} av ${c.ideal})</div></div></div>
  <div class="card" style="margin-top:10px;padding:0"><table><thead><tr><th>Typ</th><th class="n">Modeller i ${esc(c.namn)}</th><th class="n">Finns hos Altech Typ D</th><th class="n">Täckningsgrad</th></tr></thead><tbody>${c.perTyp.map(t => `<tr><td>${t.typ}</td><td class="n">${t.ideal}</td><td class="n">${t.tackt}</td><td class="n">${nf1.format(t.tackt / t.ideal * 100)} %</td></tr>`).join('')}</tbody></table></div>
  <p class="small mute">H200 saknas i Typ D och korsas i stället mot Altech Konvektor H200. Watt WR4: registret innehåller de ${M.kallserier.WR4.reg.length} storlekar som har effektvärden; Dahls sortimentstäckning räknar med hela WR4-matrisen (616) som antagande.</p>`;
  $('#cov', T).onchange = e => { S.cov = e.target.value; RD.render(el); };
}
function tabTest(T, R, el) {
  const res = S.tests;
  T.innerHTML = `<div class="row" style="margin:8px 0"><button class="pri" id="run">Kör T01–T15</button><span class="small mute">Körs mot det begränsade testregistret ur 01 Godkänd exempelarbetsbok, utan LLM och utan manuella korrigeringar. Godkänt först när alla 15 passerar.</span></div>
  ${res ? `<div class="card kpi" style="margin-bottom:10px"><div class="v" style="color:${res.every(t => t.pass) ? 'var(--pos)' : 'var(--neg)'}">${res.filter(t => t.pass).length} / ${res.length}</div><div class="l">${res.every(t => t.pass) ? 'Definition of Done uppfylld' : 'Inte godkänd'}</div></div>
  <div class="card scroll" style="padding:0"><table><thead><tr><th>ID</th><th>Scenario</th><th>Förväntat (05 Acceptanstester)</th><th>Resultat</th><th></th></tr></thead><tbody>${res.map(t => `<tr><td class="mono">${t.id}</td><td>${esc(t.scen)}</td><td class="small">${esc(t.exp)}</td><td class="small">${esc(t.got)}</td><td>${t.pass ? '<span class="tag t-ok">PASS</span>' : '<span class="tag t-bad">FAIL</span>'}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  $('#run', T).onclick = () => { S.tests = RADENG.acceptance(M); RD.render(el); };
}
RD.onData = () => { if (location.hash === '#radiator') RD.render($('#main')); };
}
