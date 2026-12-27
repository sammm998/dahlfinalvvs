/* server.js – Dahl Kalkylportalens motor som HTTP-API (för Lovable-frontenden och plattformen).
   Allt räknas av artefaktens egna filer (motor/artifact) via runtime.js – samma regler, samma siffror.
   Körs internt på MOTOR_PORT (8790); FastAPI-backenden exponerar den under /api/motor/*. */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const Busboy = require('busboy');
const RT = require('./runtime');

const PORT = +process.env.MOTOR_PORT || 8790;
const KEY = process.env.MOTOR_API_KEY || '';
const MAX = (+process.env.MOTOR_MAX_MB || 150) * 1024 * 1024;
const PY = process.env.MOTOR_PYTHON || 'python3';
const DXF2DWG = process.env.VVS_DXF2DWG || 'dxf2dwg';

// ---------- http-hjälp ----------
const send = (res, code, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': b.length }); res.end(b); };
const sendFile = (res, f) => { res.writeHead(200, { 'content-type': f.mime, 'content-length': f.buffer.length, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`, 'x-filename': encodeURIComponent(f.filename) }); res.end(f.buffer); };
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

function readBody(req) {
  return new Promise((resolve, reject) => {
    const ct = req.headers['content-type'] || '';
    if (/multipart\/form-data/i.test(ct)) {
      const files = [], fields = {}; let size = 0;
      const bb = Busboy({ headers: req.headers, limits: { fileSize: MAX } });
      bb.on('file', (name, stream, info) => { const parts = []; stream.on('data', d => { size += d.length; if (size > MAX) { reject(new HttpError(413, 'för stor fil')); stream.resume(); } else parts.push(d); });
        stream.on('end', () => files.push({ field: name, filename: info.filename, mime: info.mimeType, buffer: Buffer.concat(parts) })); });
      bb.on('field', (k, v) => { fields[k] = v; });
      bb.on('close', () => resolve({ files, fields, json: fields.json ? JSON.parse(fields.json) : null }));
      bb.on('error', reject); req.pipe(bb); return;
    }
    const parts = []; let size = 0;
    req.on('data', d => { size += d.length; if (size > MAX) reject(new HttpError(413, 'för stor')); else parts.push(d); });
    req.on('end', () => { const b = Buffer.concat(parts); if (!b.length) return resolve({ files: [], fields: {}, json: null });
      try { resolve({ files: [], fields: {}, json: JSON.parse(b.toString('utf8')) }); } catch (e) { reject(new HttpError(400, 'ogiltig JSON')); } });
    req.on('error', reject);
  });
}
const toPlain = v => JSON.parse(JSON.stringify(v, (k, x) => x instanceof Map ? Object.fromEntries(x) : x instanceof Set ? [...x] : x));

// ---------- OCR (systemets tesseract, samma regler som portalens OCR) ----------
function ocrPage(buf, pageNo) {
  return new Promise((resolve) => {
    const tmp = path.join(os.tmpdir(), 'motor-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.pdf');
    fs.writeFileSync(tmp, buf);
    execFile(PY, [path.join(__dirname, 'tools', 'ocr_page.py'), tmp, String(pageNo)], { maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 }, (err, out) => {
      fs.rmSync(tmp, { force: true });
      if (err) return resolve(null);
      try { resolve(JSON.parse(out)); } catch (e) { resolve(null); }
    });
  });
}

// ---------- ritningar: PDF → CAD → rör följda, mängdade, markerade ----------
async function readSheets(files, opt = {}) {
  const w = await RT.boot(); const { PDF2DXF, PIPEMARK, APP } = w; const sheets = [];
  for (const f of files) {
    const doc = await RT.openPdf(f.buffer);
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await PDF2DXF.extractPage(RT.pdfjs, doc, i);
      const base = f.filename.replace(/\.pdf$/i, '') + (doc.numPages > 1 ? '_s' + String(i).padStart(2, '0') : '');
      if (pg.kind === 'raster') { sheets.push({ namn: base, fil: f.filename, sida: i, typ: 'inskannad', pg, mk: null }); continue; }
      let ocr = false;
      if (opt.ocr !== false && PIPEMARK.labels(pg).length < 3 && pg.ents.filter(e => e.t === 'line' || e.t === 'pline').length >= 300) {
        const words = await ocrPage(f.buffer, i);
        if (words) { for (const wd of words) { const str = APP.normOcr(wd.str); if (!pg.texts.some(t => t.str === str && Math.abs(t.x - wd.x) < 4 && Math.abs(t.y - wd.y) < 4)) pg.texts.push({ str, x: wd.x, y: wd.y, size: wd.size, w: wd.w, rot: 0, layer: 'PDF_OCR_TEXT', ocr: wd.ocr }); } ocr = true; }
      }
      const cal = PDF2DXF.calibrateFromLabels(pg); const rs = PDF2DXF.resolveScale(pg, cal);
      const scale = opt.skala ? +opt.skala : rs.scale;
      const mk = scale ? PIPEMARK.mark(pg, scale) : null;
      sheets.push({ namn: base, fil: f.filename, sida: i, typ: pg.kind, pg, rs, scale, mk, ocr, buffer: f.buffer });
    }
  }
  return sheets;
}
const sheetJson = s => ({
  namn: s.namn, fil: s.fil, sida: s.sida, typ: s.typ, ocr: !!s.ocr,
  skala: s.scale || null, skalkalla: s.rs ? s.rs.source : null, varning: s.rs ? s.rs.warn || null : 'Inskannat blad – ingen vektorgeometri',
  papper_mm: s.pg && s.pg.paperMm, cad_lager: s.pg ? s.pg.ocgCount || 0 : 0, entiteter: s.pg ? s.pg.ents.length : 0,
  beteckningar_lasta: s.mk ? s.mk.labels : 0, beteckningar_kopplade: s.mk ? s.mk.placed : 0, ej_placerade: s.mk ? s.mk.unplaced : [],
  skrafferat_undantaget_m: s.mk ? +(s.mk.hatch_m || 0).toFixed(2) : 0,
  kategorier: s.mk ? s.mk.categories.map(c => ({ kategori: c.category, meter: +c.m.toFixed(2), granska_meter: +c.granska_m.toFixed(2), farg: (s.mk.rows.find(r => r.category === c.category) || {}).color })) : [],
  rader: s.mk ? s.mk.rows.map(r => ({ kategori: r.category, beteckning: r.display, system: r.sys || null, dn: r.dn ?? null, meter: +r.m.toFixed(2), etiketter: r.labels, status: r.state === 'ok' ? 'Uppmätt' : 'Granska', cad_lager: r.layer, farg: r.color })) : []
});

async function ritning(body, q) {
  const files = body.files.filter(f => /\.pdf$/i.test(f.filename) || /pdf/.test(f.mime));
  if (!files.length) throw new HttpError(400, 'skicka minst en PDF i fältet "fil"');
  const sheets = await readSheets(files, { skala: q.get('skala'), ocr: q.get('ocr') !== '0' });
  const fmt = (q.get('format') || 'json').toLowerCase(); const w = RT.W;
  if (fmt === 'json') return { json: { blad: sheets.map(sheetJson) } };
  if (fmt === 'markerad-pdf' || fmt === 'pdf') {
    const out = [];
    for (const f of files) { const sh = sheets.filter(s => s.fil === f.filename && s.mk).map(s => ({ page: s.sida, name: s.namn, scale: s.scale, scaleSource: s.rs.source, mk: s.mk }));
      if (!sh.length) continue; const r = await w.PDFMARK.build(new w.Uint8Array(f.buffer), sh, { title: 'Markerad – ' + f.filename });
      out.push({ filename: f.filename.replace(/\.pdf$/i, '') + '_markerad.pdf', buffer: Buffer.from(r.data) }); }
    if (!out.length) throw new HttpError(422, 'inga blad med skala och rör');
    return { file: out.length === 1 ? { ...out[0], mime: 'application/pdf' } : zipOf(out, 'markerade_ritningar.zip') };
  }
  if (fmt === 'csv') {
    const L = [['Blad', 'Kategori', 'Beteckning', 'System', 'DN', 'Meter', 'Etiketter', 'Status', 'CAD-lager'].join(';')];
    for (const s of sheets) if (s.mk) for (const r of s.mk.rows) L.push([s.namn, r.category, r.display, r.sys || '', r.dn ?? '', r.m.toFixed(2).replace('.', ','), r.labels, r.state === 'ok' ? 'Uppmätt' : 'Granska', r.layer].join(';'));
    return { file: { filename: 'rormangd.csv', mime: 'text/csv; charset=utf-8', buffer: Buffer.from('﻿' + L.join('\r\n'), 'utf8') } };
  }
  if (fmt === 'dxf' || fmt === 'dwg') {
    const out = [];
    for (const s of sheets) { if (!s.scale || s.typ === 'inskannad') continue; const plain = q.get('mangd') === '0';
      const { dxf } = w.PDF2DXF.toDxf([plain || !s.mk ? s.pg : w.PIPEMARK.dxfOverlay(s.pg, s.mk)], { scale: s.scale });
      const dx = { filename: s.namn + '.dxf', buffer: Buffer.from(dxf, 'utf8') };
      if (fmt === 'dwg') { const dwg = await toDwg(dx.buffer); out.push(dwg ? { filename: s.namn + '.dwg', buffer: dwg } : dx); } else out.push(dx); }
    if (!out.length) throw new HttpError(422, 'inga blad med skala');
    return { file: out.length === 1 ? { ...out[0], mime: RT.mimeByName(out[0].filename) } : zipOf(out, 'ritningar_' + fmt + '.zip') };
  }
  throw new HttpError(400, 'okänt format: ' + fmt);
}
function toDwg(dxfBuf) {
  return new Promise(resolve => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dwg-')); const a = path.join(d, 'a.dxf'), b = path.join(d, 'a.dwg'); fs.writeFileSync(a, dxfBuf);
    execFile(DXF2DWG, ['-y', '-o', b, a], { timeout: 10 * 60 * 1000 }, () => { let out = null; try { out = fs.readFileSync(b); } catch (e) {} fs.rmSync(d, { recursive: true, force: true }); resolve(out && out.length ? out : null); });
  });
}
function zipOf(files, name) { const w = RT.W; const z = w.APP.zip(files.map(f => ({ name: f.filename, data: new w.Uint8Array(f.buffer) })));
  return { filename: name, mime: 'application/zip', zipBlob: z }; }

// ---------- teknisk beskrivning + ritningar → mängdlista → offert ----------
async function mangdProject(body) {
  const w = await RT.boot(); const { TBPARSER, APP } = w; const M = APP.mods.mangd;
  const fields = { ...(body.fields || {}), ...(body.json || {}) };
  const P = { name: fields.projekt || 'Projekt', nr: fields.nr || '', custom: true, docs: [], tb: { positions: [], prereq: [], boundaries: [], sections: [] }, sheets: [] };
  const tbFiles = body.files.filter(f => /^(tb|beskrivning)/i.test(f.field));
  const drawFiles = body.files.filter(f => /^(ritning|ritningar)/i.test(f.field));
  const bomFiles = body.files.filter(f => /^(bom|materiallista)/i.test(f.field));
  for (const f of tbFiles) { const doc = await RT.openPdf(f.buffer); const r = await TBPARSER.parse(RT.pdfjs, doc);
    for (const k of ['positions', 'prereq', 'boundaries', 'sections']) P.tb[k] = (P.tb[k] || []).concat(r[k] || []); Object.keys(r).forEach(k => { if (!(k in P.tb)) P.tb[k] = r[k]; });
    P.docs.push({ typ: 'Teknisk beskrivning', namn: f.filename, info: r.positions.length + ' positioner' }); }
  if (drawFiles.length) { const sheets = await readSheets(drawFiles, {});
    for (const s of sheets) { if (!s.mk) continue; const q = w.PDF2DXF.quantify(s.pg, s.scale);
      P.sheets.push({ sheet: s.fil + ' s' + s.sida, name: s.namn, scale: s.scale, scaleSource: s.rs.source, layers: q.layers.filter(l => l.raw_m > 0.05 || l.texts).slice(0, 120), texts: q.texts,
        pipes: s.mk.rows.map(r => ({ key: r.key, display: r.display, sys: r.sys, base: r.base || '', dn: r.dn, category: r.category, m: Math.round(r.m * 100) / 100, labels: r.labels, state: r.state })) }); }
    P.docs.push(...drawFiles.map(f => ({ typ: 'Ritningar', namn: f.filename }))); }
  for (const f of bomFiles) { const lines = f.buffer.toString('utf8').split(/\r?\n/).filter(Boolean); let n = 0;
    for (const l of lines.slice(1)) { const c = l.split(/[;\t,]/); const rsk = TBPARSER.normRsk(c.find(x => TBPARSER.normRsk(x)) || ''); if (!rsk) continue; const qv = parseFloat((c.find(x => /^\s*\d+([.,]\d+)?\s*$/.test(x) && !TBPARSER.normRsk(x)) || '1').replace(',', '.')); n++;
      P.tb.positions.push({ id: 'BOM' + n, code: 'BOM', codeTitle: 'Materiallista', page: 1, qty: qv, unit: 'st', reglerbar: false, enligtRitning: false, option: false, rsk: [{ rsk, raw: rsk }], accRsk: [], sub: [], fabrikat: null, typ: null, artnr: null, text: l, title: c.filter(x => x && !/^\d/.test(x)).join(' ').slice(0, 80) || ('RSK ' + rsk), kind: 'produkt' }); }
    P.docs.push({ typ: 'Materiallista/BOM', namn: f.filename, info: n + ' rader' }); }
  if (fields.demo === 'arjang' || (!tbFiles.length && !drawFiles.length && !bomFiles.length)) { const d = APP.data.demo.arjang; Object.assign(P, { name: d.project, tb: d.tb, sheets: d.sheets, demo: true }); }
  const A = M.analyze(P);
  const cust = APP.customers.find(c => c.nr === String(fields.kund || '261120')) || APP.customers[0]; const kalk = fields.offerttyp === 'kalkyl';
  return { w, P, A, cust, kalk, M, APP };
}
async function mangd(body, q) {
  const { P, A, cust, kalk, M, APP } = await mangdProject(body);
  const { L, O, un } = M.offerLines(A, cust, kalk);
  const fmt = (q.get('format') || 'json').toLowerCase();
  if (fmt === 'offert-xlsx' || fmt === 'xlsx') return { file: await RT.capture(() => M.dahlOffer(P, L, O, cust, kalk)) };
  const sum = a => a.reduce((s, x) => ({ netto: s.netto + x.p.summa, inkop: s.inkop + x.p.inkSumma, timmar: s.timmar + x.h }), { netto: 0, inkop: 0, timmar: 0 });
  const t = sum(L), to = sum(O); const arb = kalk ? t.timmar * APP.settings.timpris : 0;
  const intern = q.get('intern') !== '0';
  const row = x => ({ pos: x.r.id, rsk: x.r.art[0], benamning: x.r.art[1], kalkylgrupp: x.r.art[2], antal: x.r.qty, enhet: x.r.unit, brutto: x.p.brutto, rabatt: x.p.rabatt, netto: x.p.netto, summa: x.p.summa,
    ...(intern ? { inkop: x.p.inkop, inkop_kalla: x.p.inkopKalla, marginal_pct: x.p.marginal, lager: x.p.lager } : {}), timmar: kalk ? x.h : undefined, option: !!x.r.option });
  return { json: {
    projekt: P.name, entreprenadform: A.ef, kund: { nr: cust.nr, namn: cust.namn }, offerttyp: kalk ? 'kalkyl' : 'material',
    mangdlista: toPlain(A.rows.map(r => ({ pos: r.id, kod: r.code, text: r.title || r.text, antal: r.qty, enhet: r.unit, kalla: r.src, status: r.status, sakerhet: r.conf, artikel: r.art ? { rsk: r.art[0], benamning: r.art[1], kalkylgrupp: r.art[2] } : null,
      forslag: (r.sugg || []).map(a => ({ rsk: a[0], benamning: a[1] })), kategori: r.category || null, option: !!r.option, reglerbar: !!r.reglerbar, granska: !!r.review, motivering: r.why || null }))),
    flaggor: toPlain(A.flags), forutsattningar: P.tb.prereq || [], gransdragning: P.tb.boundaries || [],
    offert: { rader: L.map(row), optioner: O.map(row), ej_med: un.map(r => ({ pos: r.id, text: r.title || r.text, status: r.status })),
      summa_netto: t.netto, optioner_netto: to.netto, arbete: arb, totalt: t.netto + arb, ...(intern ? { inkop: t.inkop, tackningsbidrag: t.netto - t.inkop, marginal_pct: t.netto ? (t.netto - t.inkop) / t.netto * 100 : null } : {}),
      bonus_pct: APP.bonusFor(cust, t.netto) } } };
}

// ---------- radiatorer ----------
async function radiator(body, q) {
  const w = await RT.boot(); const RD = w.APP.mods.radiator.api; await RD.load();
  let rows = []; const names = [];
  for (const f of body.files) { names.push(f.filename);
    if (/\.(xlsx|xlsm|xls|csv)$/i.test(f.filename)) { const X = w.XLSX; const wb = X.read(new w.Uint8Array(f.buffer), { type: 'array', cellFormula: false });
      for (const sn of wb.SheetNames) rows = rows.concat(RD.rowsFromTable(X.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: null }), f.filename, sn)); }
    else if (/\.txt$/i.test(f.filename)) f.buffer.toString('utf8').split(/\r?\n/).forEach((l, i) => { const r = RD.lineRow(l, i, f.filename, null, i + 1); if (r) rows.push(r); }); }
  const j = body.json || {};
  // en lista som text ("12 st … \n 4 st …") är lika mycket en lista som en array: ta den som rader
  if (typeof j.rader === 'string') j.rader = j.rader.split(/\r?\n|;/).map(l => l.trim()).filter(Boolean);
  if (Array.isArray(j.rader)) j.rader.forEach((l, i) => { const r = typeof l === 'string' ? RD.lineRow(l, i, 'API', null, i + 1) : l; if (r) rows.push(r); });
  if (!rows.length && j.exempel === 'explora') rows = (await w.APP.getJSON('data/rad_explora.json')).rows;
  if (!rows.length) throw new HttpError(400, 'inga radiatorrader: skicka Excel/CSV i "fil" eller {"rader": ["12 st GRAD 40 V 11-304 Plan 3", …]}');
  rows = rows.map((r, i) => ({ ...r, id: r.id && !/^R\d+$/.test(r.id) ? r.id : 'R' + (i + 1) }));
  const R = RD.run(rows, { project: j.projekt || names[0] || '', register: j.register, overrides: j.overrides });
  if ((q.get('format') || '').toLowerCase() === 'xlsx') {
    // som knappen i portalen: blockerande QA-fel → inga Prixel-blad
    const wb = RD.workbook(R, { project: j.projekt || '' }); if (R.qa.some(x => x.status === 'FAIL' && x.blocking)) { delete wb['Prixel import']; delete wb['Prixel summerad']; }
    const fn = w.RADENG.filename(j.projekt || names[0] || 'Projekt', j.fabrikat || 'Altech', new Date().toISOString().slice(0, 10));
    return { file: await RT.capture(() => w.APP.writeBook(fn, wb)) }; }
  return { json: toPlain(R) };
}

// ---------- badrum, hängare, KAM, krav ----------
async function badrum(body) {
  const w = await RT.boot(); const B = w.APP.mods.badrum; let rows = (body.json && body.json.rader) || [];
  if (typeof rows === 'string') rows = rows.split(/\r?\n|;/).map(l => l.trim()).filter(Boolean);
  if (!rows.length) throw new HttpError(400, '{"rader": [{"krav": "WC-stol vägghängd …", "antal": 1}]}');
  // varje rad: förslag, kandidater och (om "facit" skickas med) jämförelsen mot det manuella facit
  return { json: rows.map(r => toPlain(B.row(typeof r === 'string' ? { krav: r, antal: 1 } : r))) };
}
async function hangers(body) {
  const w = await RT.boot(); const H = w.APP.mods.hangers; const models = [];
  for (const f of body.files) models.push(H.parseIfc(f.buffer.toString('utf8'), f.filename));
  let uk = body.json && body.json.uk || (body.fields && body.fields.uk) || null;
  if (!models.length && ((body.json && body.json.demo) || (body.fields && body.fields.demo))) { const d = H.demoModels(); models.push(...d.models); uk = uk || d.uk; }
  if (!models.length) throw new HttpError(400, 'skicka IFC-modeller (VS + konstruktion) i "fil", eller {"demo": true}');
  if (typeof uk === 'string') { try { uk = JSON.parse(uk); } catch (e) { const v = +uk; uk = isFinite(v) ? v : null; } }
  const res = H.compute(models, uk || {}); const n = res.hangers.filter(h => !h.bort).length;
  return { json: toPlain({ modeller: models.map(m => ({ namn: m.name, typ: m.kind })), ...res, besparing: H.besparing(n || 40) }) };
}
async function besparing(body, q) {
  const w = await RT.boot(); const o = Object.assign({}, body && body.json || {}); if (q) for (const [k, v] of q) o[k] = v === 'true' ? true : v === 'false' ? false : +v;
  return { json: toPlain(w.APP.mods.hangers.besparing(o.n, o)) };
}
async function kam(sub, body, q) {
  const w = await RT.boot(); const K = w.APP.mods.kam; await K.api.load();
  const j = body.json || {};
  const R = K.api.recalc(j.rabattNy || j.rabNy || {}); // tillståndslöst: varje anrop räknar med de rabatter det skickar
  const tot = toPlain(R.tot);
  if (sub === '' || sub === 'berakna') return { json: { kund: K.api.D.kund, kalla: K.api.D.kalla, totalt: tot, andrade_grupper: Object.keys(K.api.state.rabNy).length } };
  if (sub === 'grupper') { const qq = (q.get('q') || '').toUpperCase(); const lim = +q.get('limit') || 200;
    const G = K.api.groups().filter(g => !qq || g.kg.startsWith(qq) || (g.namn || '').toUpperCase().includes(qq)).sort((a, b) => b.kund.nnNu - a.kund.nnNu).slice(0, lim);
    return { json: G.map(g => toPlain({ kalkylgrupp: g.kg, namn: g.namn, rabatt_nu: g.rabNu, rabatt_ny: g.rabNy, manadspris: g.mk, flyttad: g.flytt, nyskapad: g.nyskapad, kund: g.kund, riks: g.riks })) }; }
  if (sub === 'kundpresentation') { const P = K.presData();
    return { json: toPlain({ omraden: P.A.map(a => ({ omrade: a.a, namn: a.namn, idag: a.nu, nytt: a.ny, forandring_kr: a.d, forandring_andel: a.p })),
      rabattgrupper: P.G.map(g => ({ kalkylgrupp: g.kg, namn: g.namn, rabatt_idag: g.rabNu, rabatt_ny: g.rabNy, idag: g.nu, nytt: g.ny, effekt_kr: g.d, forandring_andel: g.p })),
      artiklar: P.T.map(t => ({ artikel: t.A, benamning: t.ben, antal_ar: t.q, nettopris_idag: t.nu, nettopris_nytt: t.ny, forandring_andel: t.p, effekt_kr: t.d })),
      idag: P.nu, nytt: P.ny, forandring_kr: P.d, forandring_andel: P.p }) }; }
  if (sub === 'omraden') { const by = {};
    for (const g of K.api.groups()) { const a = g.kg.slice(0, 2); const b = by[a] || (by[a] = { omrade: a, namn: K.api.AREA[a] || '', pgNu: 0, pgNy: 0, nnNu: 0, nnNy: 0 }); b.pgNu += g.kund.pgNu; b.pgNy += g.kund.pgNy; b.nnNu += g.kund.nnNu; b.nnNy += g.kund.nnNy; }
    return { json: Object.values(by).filter(b => b.nnNu > 0).map(b => ({ ...b, brvNu: (b.nnNu - b.pgNu) / b.nnNu, brvNy: b.nnNy ? (b.nnNy - b.pgNy) / b.nnNy : 0, prisDiff: b.nnNy / b.nnNu - 1, inprisDiff: b.pgNu ? b.pgNy / b.pgNu - 1 : 0 })).sort((x, y) => y.nnNu - x.nnNu) }; }
  if (sub === 'losa') { const g = R.grp.get(j.kalkylgrupp); if (!g) throw new HttpError(404, 'okänd kalkylgrupp'); return { json: toPlain(w.KAMENG.solve(g, j.nyckel || 'kund', j.mal || 'brv')) }; }
  const ex = { justeringsvy: K.exportJusteringsvy, rabattbrev: K.exportRabattbrev, varukorg: K.exportVarukorg, 'kundpresentation-xlsx': K.exportPresentation }[sub];
  if (ex) return { file: await RT.capture(() => ex()) };
  throw new HttpError(404, 'okänd KAM-resurs');
}

// ---------- router ----------
const ROUTES = [
  ['GET', /^\/health$/, async () => ({ json: { ok: true, motor: 'dahl-kalkylportal', artefakt: artifactVersion(), data: RT.hasData() } })],
  // Dahls datafiler laddas upp som zip av en admin (backend släpper bara igenom admin hit) och läses in på nytt
  ['POST', /^\/admin\/data$/, async (b) => { const f = b.files[0]; if (!f || !/\.zip$/i.test(f.filename)) throw new HttpError(400, 'skicka motor-data.zip i "fil"');
    const tmp = path.join(os.tmpdir(), 'motor-data-' + Date.now() + '.zip'); fs.writeFileSync(tmp, f.buffer); fs.mkdirSync(RT.DATA_DIR, { recursive: true });
    // datafiler (.json/.pdf) läggs platt i datakatalogen; projektering/ och prefab/ (portalens privata delar) behåller sin struktur under app/
    const code = "import zipfile,sys,os\nz=zipfile.ZipFile(sys.argv[1]);d=sys.argv[2];n=0\nfor i in z.infolist():\n  f=i.filename.replace('\\\\','/')\n  b=os.path.basename(f)\n  if not b or i.is_dir() or '..' in f.split('/'): continue\n  p=f.split('/')\n  k=[j for j,x in enumerate(p) if x in ('projektering','prefab')]\n  if k:\n    t=os.path.join(d,'app',*p[k[0]:]);os.makedirs(os.path.dirname(t),exist_ok=True);open(t,'wb').write(z.read(i));n+=1;continue\n  if not b.endswith(('.json','.pdf')): continue\n  open(os.path.join(d,b),'wb').write(z.read(i));n+=1\nprint(n)";
    const n = await new Promise((res, rej) => execFile(PY, ['-c', code, tmp, RT.DATA_DIR], (e, out) => { fs.rmSync(tmp, { force: true }); e ? rej(new HttpError(400, 'kunde inte packa upp: ' + e.message)) : res(+out); }));
    RT.reset(); await RT.boot(); return { json: { ok: true, filer: n, data: RT.hasData() } }; }],
  ['GET', /^\/meta$/, async () => { const w = await RT.boot(); return { json: { artefakt: artifactVersion(), moduler: Object.keys(w.APP.mods), artiklar: w.APP.data.arts.length, kunder: toPlain(w.APP.customers), installningar: toPlain(w.APP.settings) } }; }],
  ['GET', /^\/kunder$/, async () => { const w = await RT.boot(); return { json: toPlain(w.APP.customers) }; }],
  ['GET', /^\/artiklar$/, async (b, q) => { const w = await RT.boot(); const r = w.APP.search(q.get('q') || '', Math.min(200, +q.get('limit') || 30));
    const cust = q.get('kund') ? w.APP.customers.find(c => c.nr === q.get('kund')) : null;
    return { json: r.map(a => ({ rsk: a[0], benamning: a[1], kalkylgrupp: a[2], enhet: a[3] ?? null, ...(cust ? { pris: toPlain(w.APP.price(a, cust, 1)) } : {}) })) }; }],
  ['GET', /^\/artiklar\/(\w+)$/, async (b, q, m) => { const w = await RT.boot(); const a = w.APP.art(m[1]); if (!a) throw new HttpError(404, 'okänt RSK'); return { json: { rsk: a[0], benamning: a[1], kalkylgrupp: a[2], rad: toPlain(a) } }; }],
  ['POST', /^\/ritning$/, ritning],
  ['POST', /^\/tb$/, async (b) => { const w = await RT.boot(); const f = b.files[0]; if (!f) throw new HttpError(400, 'skicka TB-PDF i "fil"'); return { json: toPlain(await w.TBPARSER.parse(RT.pdfjs, await RT.openPdf(f.buffer))) }; }],
  ['POST', /^\/mangd$/, mangd],
  ['GET', /^\/mangd\/demo$/, (b, q) => mangd({ files: [], fields: { demo: 'arjang' }, json: null }, q)],
  ['POST', /^\/radiator$/, radiator],
  ['POST', /^\/badrum$/, badrum],
  ['GET', /^\/badrum\/demo$/, async () => { const w = await RT.boot(); return { json: toPlain(w.APP.mods.badrum.demo()) }; }],
  ['GET', /^\/besparing$/, (b, q) => besparing(null, q)],
  ['POST', /^\/besparing$/, (b) => besparing(b, null)],
  ['POST', /^\/hangare$/, hangers],
  ['GET', /^\/kam(?:\/([\w-]+))?$/, (b, q, m) => kam(m[1] || '', b, q)],
  ['POST', /^\/kam(?:\/([\w-]+))?$/, (b, q, m) => kam(m[1] || 'berakna', b, q)],
  // ?status=Delvis (eller ej-klar: allt som inte är Klart) och ?q=ord, så att en fråga om det som återstår får just det
  ['GET', /^\/krav$/, async (b, q) => { const w = await RT.boot(); const st = (q.get('status') || '').toLowerCase(); const ord = (q.get('q') || '').toLowerCase();
    return { json: w.APP.mods.krav.rows.map(r => ({ datum: r[0], kalla: r[1], krav: r[2], modul: r[3], status: r[4], kommentar: r[5] || '' }))
      .filter(r => !st || (st === 'ej-klar' || st === 'ej klar' ? !/^klar/i.test(r.status) : r.status.toLowerCase().startsWith(st)))
      .filter(r => !ord || (r.krav + ' ' + r.kommentar + ' ' + r.modul).toLowerCase().includes(ord)) }; }]
];
let VER = null;
function artifactVersion() { if (VER) return VER; const h = require('crypto').createHash('sha256'); for (const f of fs.readdirSync(RT.ART).filter(f => /\.(js|html)$/.test(f)).sort()) h.update(fs.readFileSync(path.join(RT.ART, f))); return (VER = h.digest('hex').slice(0, 12)); }

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname.replace(/^\/api\/motor/, '').replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (KEY && p !== '/health' && req.headers['x-motor-key'] !== KEY) return send(res, 401, { fel: 'saknar eller fel x-motor-key' });
  const r = ROUTES.find(([m, re]) => m === req.method && re.test(p)); if (!r) return send(res, 404, { fel: 'okänd resurs ' + req.method + ' ' + p });
  try {
    const body = req.method === 'GET' ? { files: [], fields: {}, json: null } : await readBody(req);
    const out = await RT.serial(() => r[2](body, u.searchParams, p.match(r[1])));
    if (out.file) { const f = out.file; if (f.zipBlob) f.buffer = Buffer.from(await f.zipBlob.arrayBuffer()); return sendFile(res, { filename: f.filename, mime: f.mime || RT.mimeByName(f.filename), buffer: f.buffer }); }
    return send(res, 200, out.json);
  } catch (e) { if (e.code !== 503) console.error(e); return send(res, e.code >= 400 && e.code < 600 ? e.code : 500, { fel: e.message }); }
});
if (require.main === module) { RT.boot().then(() => console.log('motor: artefakten inläst')).catch(e => console.error('motor boot:', e.message)); server.listen(PORT, '0.0.0.0', () => console.log('motor lyssnar på', PORT)); }
module.exports = { server, ROUTES };
