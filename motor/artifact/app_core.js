/* app_core.js – gemensam kärna: data, prissättning, kunder, router, nedladdning, AI */
{
const APP = window.APP = { mods: {}, data: {}, st: {} };
const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf0 = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 });
const kr = v => v == null || isNaN(v) ? '–' : nf0.format(Math.round(v)) + ' kr';
const pct = v => v == null || isNaN(v) ? '–' : nf1.format(v) + ' %';
Object.assign(APP, { $, esc, nf0, nf1, kr, pct });

// ---------- lagring (per webbläsare) ----------
APP.save = (k, v) => { try { localStorage.setItem('dahl.' + k, JSON.stringify(v)); } catch (e) {} };
APP.load = (k, d) => { try { const v = localStorage.getItem('dahl.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
APP.settings = APP.load('settings', { reviewThreshold: 100, inkopsfaktor: 0.62, timpris: 650 });

// ---------- toast & progress ----------
APP.toast = (msg, ms = 3800) => { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), ms); };
APP.progress = f => { $('#load').style.transform = 'scaleX(' + Math.max(0, Math.min(1, f)) + ')'; if (f >= 1) setTimeout(() => $('#load').style.transform = 'scaleX(0)', 400); };

// ---------- data ----------
async function getJSON(url, onp) {
  const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status);
  if (!r.body || !onp) return r.json();
  const rd = r.body.getReader(); const parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onp(n); }
  const b = new Uint8Array(n); let o = 0; for (const p of parts) { b.set(p, o); o += p.length; }
  return JSON.parse(new TextDecoder().decode(b));
}
APP.ready = (async () => {
  const [rab, alt, alr, demo] = await Promise.all([getJSON('data/rabatter.json'), getJSON('data/altech.json'), getJSON('data/alterna.json'), getJSON('data/demo.json')]);
  APP.data.rabatter = rab; APP.data.altech = alt; APP.data.alterna = alr; APP.data.demo = demo;
  APP.data.rabMap = new Map(rab.map(r => [r[0], r]));
  const arts = await getJSON('data/artiklar.json', n => APP.progress(n / 7.0e6));
  APP.progress(1);
  APP.data.arts = arts; APP.data.artMap = new Map(); for (const a of arts) if (!APP.data.artMap.has(a[0])) APP.data.artMap.set(a[0], a);
  APP.data.groups = new Map(); for (const a of arts) APP.data.groups.set(a[2], (APP.data.groups.get(a[2]) || 0) + 1);
  document.dispatchEvent(new Event('dahl-data'));
  getJSON('data/prisgrund.json').then(d => { APP.data.pg = { pg: d.pg, rabattbrevX: d.rabattbrevX, kalla: d.kalla }; document.dispatchEvent(new Event('dahl-data')); }).catch(() => {});
})().catch(e => { console.error(e); APP.toast('Kunde inte läsa data: ' + e.message, 9000); });

// Sök artiklar: alla ord måste finnas i benämningen
APP.search = (q, limit = 30, filter) => {
  if (!APP.data.arts) return [];
  const words = String(q).toUpperCase().split(/[\s,;/]+/).filter(w => w.length > 1);
  if (!words.length) return [];
  const out = [];
  for (const a of APP.data.arts) { if (filter && !filter(a)) continue; const n = a[1].toUpperCase(); if (words.every(w => n.includes(w))) { out.push(a); if (out.length >= limit) break; } }
  return out;
};
APP.art = rsk => APP.data.artMap ? APP.data.artMap.get(String(rsk)) : null;

// ---------- kunder & rabattmatris ----------
// Testkund = Sebastians prisfil 261120 (riktig rabattmatris per kalkylgrupp). Övriga kunder simulerade som avvikelse.
APP.customers = [
  { nr: '261120', namn: 'Testkund – Prisfil 261120 (Sebastian W)', adj: 0, bonus: [[0, 0], [2e6, 1], [5e6, 2], [10e6, 3]], src: 'Riktig rabattmatris ur prisfil' },
  { nr: '100245', namn: 'Rörfirma Syd AB (simulerad)', adj: -3, bonus: [[0, 0], [1e6, 0.5], [3e6, 1.5]], src: 'Simulerad: testkundens matris −3 %-enheter' },
  { nr: '100877', namn: 'VVS-Bolaget Mälardalen (simulerad)', adj: 2, bonus: [[0, 0], [4e6, 2], [8e6, 3.5]], src: 'Simulerad: testkundens matris +2 %-enheter' },
  { nr: 'X', namn: 'Kund X – Rabattbrev kund X', adj: 0, rb: 'rabattbrevX', bonus: [[0, 0]], src: 'Kundens rabattbrev (Rabattbrev kund X.txt), slås upp på 6, 4 och 2 tecken av kalkylgruppen' }
];
APP.discount = (cust, grp) => {
  if (cust && cust.rb) { const t = APP.data.pg && APP.data.pg[cust.rb]; if (!t) return { pct: 0, found: false }; for (const n of [6, 4, 2]) { const k = String(grp || '').slice(0, n); if (k in t) return { pct: t[k], found: true }; } return { pct: 0, found: false }; }
  const r = APP.data.rabMap && APP.data.rabMap.get(grp); if (!r) return { pct: 0, found: false }; return { pct: Math.max(0, Math.min(90, (+r[2] || 0) + (cust ? cust.adj : 0))), found: true, name: r[1] }; };
APP.bonusFor = (cust, volume) => { let b = 0; for (const [lim, p] of cust.bonus) if (volume >= lim) b = p; return b; };
// Inköpspris finns inte i underlaget – antagande per rad (redigerbart), ersätts av M3.
APP.price = (art, cust, qty = 1) => {
  if (!art) return null; const br = +art[4] || 0; const d = APP.discount(cust, art[2]);
  const net = br * (1 - d.pct / 100);
  // Cp = prisgrund (Prisgrund exempel) när den finns, annars antagande bruttopris × inköpsfaktor
  const pg = APP.data.pg && APP.data.pg.pg[art[0]]; const real = pg && pg[0] > 0; const ink = real ? pg[0] : br * APP.settings.inkopsfaktor;
  return { brutto: br, rabatt: d.pct, rabattFinns: d.found, netto: net, inkop: ink, inkopKalla: real ? 'prisgrund' : 'antagande', lager: pg ? pg[1] : null, marginal: net ? (net - ink) / net * 100 : null, summa: net * qty, inkSumma: ink * qty };
};

// ---------- nedladdning (capability) med kopiera-fallback ----------
// Plattformen sparar bara vissa filtyper (pdf, xlsx, csv, zip, txt, json …). CAD-filer (.dxf/.dwg) och andra
// läggs därför i en zip med samma namn – CAD-programmet öppnar filen direkt ur zip:en efter uppackning.
const DL_OK = /\.(gif|png|jpe?g|webp|mp4|webm|txt|json|md|docx|pptx|epub|csv|ttf|html|svg|pdf|xlsx|zip)$/i;
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = u => { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
// files: [{name, data: Uint8Array}] → zip (lagrad, utan komprimering) som Blob
APP.zip = files => {
  const enc = new TextEncoder(); const parts = []; const cen = []; let off = 0;
  const d = new Date(); const dt = ((d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate()) & 0xFFFF, tm = (d.getHours() << 11 | d.getMinutes() << 5 | (d.getSeconds() >> 1)) & 0xFFFF;
  for (const f of files) {
    const nm = enc.encode(f.name); const data = f.data; const c = crc32(data);
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, tm, true); h.setUint16(12, dt, true);
    h.setUint32(14, c, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    parts.push(h.buffer, nm, data);
    const z = new DataView(new ArrayBuffer(46)); z.setUint32(0, 0x02014b50, true); z.setUint16(4, 20, true); z.setUint16(6, 20, true); z.setUint16(8, 0x0800, true); z.setUint16(10, 0, true); z.setUint16(12, tm, true); z.setUint16(14, dt, true);
    z.setUint32(16, c, true); z.setUint32(20, data.length, true); z.setUint32(24, data.length, true); z.setUint16(28, nm.length, true); z.setUint32(42, off, true);
    cen.push(z.buffer, nm); off += 30 + nm.length + data.length;
  }
  const csz = cen.reduce((s, x) => s + (x.byteLength ?? x.length), 0);
  const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csz, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...cen, e.buffer], { type: 'application/zip' });
};
const toBytes = async (data, mime) => new Uint8Array(await (data instanceof Blob ? data : new Blob([data], { type: mime })).arrayBuffer());
const DL_MSG = { declined: 'Nedladdningen avbröts.', rate_limited: 'En nedladdning väntar redan på bekräftelse – försök igen strax.', too_large: 'Filen är för stor för den här vyn.', host_unavailable: 'Den här appen kan inte spara filer – öppna portalen i webbläsaren på en dator.' };
// utanför Claude (portalen inbäddad i Dahls plattform/Lovable): vanlig nedladdning, alla filtyper
const plainDownload = (name, blob) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); APP.toast('Sparad: ' + name); };
APP.download = async (filename, data, mime = 'text/plain') => {
  if (!(window.claude && claude.use)) { plainDownload(filename, data instanceof Blob ? data : new Blob([data], { type: mime })); return; }
  let name = filename, blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  if (!DL_OK.test(name)) { blob = APP.zip([{ name, data: await toBytes(blob) }]); name = name.replace(/\.[^.]+$/, '') + '.zip'; }
  try {
    const dl = await APP.dl; if (!dl) throw { code: 'unavailable' };
    await dl.save({ filename: name, data: blob });
    APP.toast('Sparad: ' + name);
  } catch (e) {
    console.warn('download', e && e.code, e && e.message);
    if (e && DL_MSG[e.code]) { APP.toast(DL_MSG[e.code]); return; }
    if (typeof data === 'string' && data.length < 2e6) { try { await navigator.clipboard.writeText(data); APP.toast('Nedladdning ej tillgänglig här – innehållet kopierades i stället.'); return; } catch (_) {} }
    APP.toast('Nedladdning är inte tillgänglig i den här vyn' + (e && e.code ? ' (' + e.code + ')' : '') + '.');
  }
};
APP.dl = (window.claude && claude.use) ? claude.use('downloads').catch(() => null) : Promise.resolve(null);
APP.ai = (window.claude && claude.use) ? claude.use('sample').catch(() => null) : Promise.resolve(null);
APP.csv = (rows) => '﻿' + rows.map(r => r.map(c => { const s = c == null ? '' : String(c); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(';')).join('\r\n');

// ---------- Excel (SheetJS, levereras med portalen) ----------
APP.xlsxLib = () => window.XLSX ? Promise.resolve(window.XLSX) : (APP._xl = APP._xl || new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'lib/xlsx.full.min.js'; s.onload = () => res(window.XLSX); s.onerror = () => rej(new Error('kunde inte läsa xlsx-biblioteket')); document.head.appendChild(s); }));
// alla blad som rader (array av arrayer), värden – inte formler
APP.readBook = async file => { const X = await APP.xlsxLib(); const wb = X.read(new Uint8Array(await file.arrayBuffer()), { type: 'array', cellFormula: false }); const out = {}; for (const n of wb.SheetNames) out[n] = X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }); return out; };
// sheets: { bladnamn: [[...], ...] } – bara fasta värden; strängar förblir text (RSK), tal förblir tal
APP.writeBook = async (filename, sheets, widths = {}) => {
  const X = await APP.xlsxLib(); const wb = X.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) {
    const ws = X.utils.aoa_to_sheet(aoa.map(r => r.map(c => c == null ? '' : c)));
    const n = Math.max(...aoa.map(r => r.length)); ws['!cols'] = Array.from({ length: n }, (_, i) => ({ wch: (widths[name] && widths[name][i]) || Math.min(60, Math.max(8, ...aoa.slice(0, 200).map(r => String(r[i] ?? '').length + 1))) }));
    X.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  }
  const buf = X.write(wb, { bookType: 'xlsx', type: 'array' });
  // exportintegritet: läs tillbaka filen och kontrollera att den öppnas och saknar formler
  const back = X.read(buf, { type: 'array', cellFormula: true }); let formulas = 0;
  for (const n of back.SheetNames) for (const k of Object.keys(back.Sheets[n])) if (k[0] !== '!' && back.Sheets[n][k].f) formulas++;
  await APP.download(filename, new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  return { sheets: back.SheetNames.length, formulas };
};
APP.getJSON = async url => { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); };

// ---------- pdf.js ----------
APP.pdfjs = () => { const p = window.pdfjsLib; if (p && !p.GlobalWorkerOptions.workerSrc) p.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js'; return p; };
APP.openPdf = async file => APP.pdfjs().getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;

// ---------- filzon ----------
APP.dropzone = (el, accept, onFiles) => {
  const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true; inp.accept = accept; inp.style.display = 'none'; el.appendChild(inp);
  el.addEventListener('click', e => { if (e.target.closest('button,a,select,input:not([type=file])')) return; inp.click(); });
  el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); } });
  el.tabIndex = 0;
  inp.addEventListener('change', () => { if (inp.files.length) onFiles([...inp.files]); inp.value = ''; });
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', e => { e.preventDefault(); el.classList.remove('over'); if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]); });
};

// ---------- tabell-hjälp ----------
APP.tabs = (el, names, cur, on) => { el.innerHTML = names.map(([k, l]) => `<button data-k="${k}" class="${k === cur ? 'on' : ''}">${esc(l)}</button>`).join(''); el.onclick = e => { const b = e.target.closest('button'); if (b) on(b.dataset.k); }; };

// ---------- router ----------
APP.route = () => {
  const r = (location.hash || '#mangd').slice(1); const mod = APP.mods[r] || APP.mods.mangd;
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.r === (APP.mods[r] ? r : 'mangd')));
  try { mod.render($('#main')); } catch (e) { console.error(e); $('#main').innerHTML = '<div class="flag">Fel i modulen: ' + esc(e.message) + '</div>'; }
  window.scrollTo(0, 0);
};
// inbäddad i Dahls plattform (Lovable): ?embed=1 döljer portalens egen meny – plattformen har sin egen
APP.embed = /[?&]embed=1\b/.test(location.search); if (APP.embed) document.documentElement.classList.add('embed');
APP.start = () => { window.addEventListener('hashchange', APP.route); APP.route(); document.addEventListener('dahl-data', () => { const r = (location.hash || '#mangd').slice(1); const m = APP.mods[r] || APP.mods.mangd; if (m.onData) m.onData(); }); };
APP.waitData = (el) => { if (APP.data.arts) return true; el.innerHTML = '<div class="card"><h3>Läser in Dahls artikelregister …</h3><p class="mute">104 089 artiklar och 3 090 rabattgrupper ur prisfilen 261120.</p></div>'; return false; };
}
