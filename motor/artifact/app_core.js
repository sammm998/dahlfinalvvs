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

// Platshållare tills Dahl lagt in sina egna värden. Så länge något av dem är kvar visas utvecklingsbanderollen,
// och den namnger exakt vad som saknas. Siffrorna gissas aldrig: de ska komma från Dahl.
APP.PLACEHOLDER = { inkopsfaktor: 0.62, timpris: 650 };
APP.saknarVerkligaVarden = () => {
  const s = APP.settings || {};
  if (s.verkligaVarden) return [];
  const kvar = [];
  if (+s.inkopsfaktor === APP.PLACEHOLDER.inkopsfaktor) kvar.push('inköpsfaktor (' + APP.PLACEHOLDER.inkopsfaktor + ')');
  if (+s.timpris === APP.PLACEHOLDER.timpris) kvar.push('timpris (' + APP.PLACEHOLDER.timpris + ' kr/h)');
  return kvar;
};
APP.devbar = () => {
  const bar = document.querySelector('.devbar'); if (!bar) return;
  const kvar = APP.saknarVerkligaVarden();
  if (!kvar.length) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.querySelector('span:last-child').innerHTML = '<b>Utvecklingsvärden</b> — ' + kvar.join(' och ') +
    ' är fortfarande portalens startvärden, inte Dahls. Artikelpriser och rabatter kommer ur Dahls egna filer. ' +
    'Ändra under <a href="#krav">Data &amp; antaganden</a> så försvinner den här raden.';
};

// ---------- CRM-API ----------
// Portalen och CRM ligger på samma server, så anropen går mot samma ursprung. Token kommer från Lovable-embedden
// (?t=) och sparas i sessionen så att den finns kvar när man byter vy.
(function () {
  const t = new URLSearchParams(location.search).get('t');
  try { if (t) sessionStorage.setItem('dahl.token', t); APP.token = t || sessionStorage.getItem('dahl.token') || ''; }
  catch (e) { APP.token = t || ''; }
})();
// bas: '/api/crm' som förval, '/api/chat' för chatten. Samma felhantering för båda.
APP.crmBas = (bas) => bas || '/api/crm';
APP.crm = async (method, path, body, bas) => {
  const headers = { Accept: 'application/json' };
  if (APP.token) headers.Authorization = 'Bearer ' + APP.token;
  const harKropp = body !== undefined && body !== null;   // null = ingen kropp; en GET får aldrig ha en
  if (harKropp) headers['Content-Type'] = 'application/json';
  const r = await fetch(APP.crmBas(bas) + path, { method, headers, body: harKropp ? JSON.stringify(body) : undefined });
  if (r.status === 404 && /claude\.ai|claude\.com/.test(location.hostname))
    throw new Error('Det här körs på servern och syns inte i den här förhandsvisningen. Öppna portalen via Lovable-länken.');
  if (r.status === 401) throw new Error('Din inloggning har gått ut. Logga in igen.');
  if (r.status === 403) throw new Error('Din roll får inte göra det här.');
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof j.detail === 'string' ? j.detail : 'Det gick inte (' + r.status + ').');
  return j;
};

// ---------- tema ----------
// Tre lägen: följ systemet, ljust och mörkt. Ljust är gjort för tabellarbete, mörkt för 3D och demo.
(function () {
  const LAGEN = [['auto', 'Följer systemet'], ['light', 'Ljust'], ['dark', 'Mörkt']];
  const las = () => { try { return localStorage.getItem('dahl.tema') || 'auto'; } catch (e) { return 'auto'; } };
  const satt = v => {
    const r = document.documentElement;
    if (v === 'auto') r.removeAttribute('data-theme'); else r.dataset.theme = v;
    try { localStorage.setItem('dahl.tema', v); } catch (e) {}
    const b = document.getElementById('temavxl');
    if (b) { const n = LAGEN.find(l => l[0] === v); b.querySelector('.tvt').textContent = n ? n[1] : 'Tema'; b.dataset.lage = v; }
    // Moduler som ligger i egen iframe (projekteringen, besparingskalkylen) följer med.
    document.querySelectorAll('iframe').forEach(f => {
      try { f.contentWindow.postMessage({ dahlTema: v }, '*'); } catch (e) { /* laddar ännu */ }
    });
  };
  APP.tema = satt;
  const start = () => {
    // Inbäddad i plattformen: plattformen är ljus, så portalen och dess verktyg är det också (sparas inte som val).
    if (document.documentElement.classList.contains('embed')) {
      document.documentElement.dataset.theme = 'light';
      document.querySelectorAll('iframe').forEach(f => { try { f.contentWindow.postMessage({ dahlTema: 'light' }, '*'); } catch (e) {} });
      return;
    }
    satt(las());
    const b = document.getElementById('temavxl');
    if (b) b.onclick = () => { const i = LAGEN.findIndex(l => l[0] === las()); satt(LAGEN[(i + 1) % LAGEN.length][0]); };
  };
  if (document.readyState !== 'loading') start(); else document.addEventListener('DOMContentLoaded', start);
})();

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
// Testkund = prisfil 261120 (riktig rabattmatris per kalkylgrupp). Övriga kunder simulerade som avvikelse.
APP.customers = [
  { nr: '261120', namn: 'Testkund – Prisfil 261120', adj: 0, bonus: [[0, 0], [2e6, 1], [5e6, 2], [10e6, 3]], src: 'Riktig rabattmatris ur prisfil' },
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
  // art[5]: leverantörens pris (flödesbildens steg 7, pris på skaffning in) går före prisgrund och antagande
  const lev = art[5] != null && +art[5] > 0 ? +art[5] : null;
  const pg = APP.data.pg && APP.data.pg.pg[art[0]]; const real = lev == null && pg && pg[0] > 0; const ink = lev != null ? lev : real ? pg[0] : br * APP.settings.inkopsfaktor;
  return { brutto: br, rabatt: d.pct, rabattFinns: d.found, netto: net, inkop: ink, inkopKalla: lev != null ? 'leverantör' : real ? 'prisgrund' : 'antagande', lager: pg ? pg[1] : null, marginal: net ? (net - ink) / net * 100 : null, summa: net * qty, inkSumma: ink * qty };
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
  // Medan en modul bearbetar filerna visas analysläget (skanningslinje + text); det släpps när löftet är klart.
  const run = files => {
    const done = window.FX ? (FX.analyze ? FX.analyze(el, files)
      : FX.busy(el, 'Läser ' + files.length + (files.length === 1 ? ' fil' : ' filer') + ' …')) : () => {};
    let r; try { r = onFiles(files); } catch (e) { done(); throw e; }
    if (r && typeof r.finally === 'function') return r.finally(done);
    done(); return r;
  };
  inp.addEventListener('change', () => { if (inp.files.length) run([...inp.files]); inp.value = ''; });
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', e => { e.preventDefault(); el.classList.remove('over'); if (e.dataTransfer.files.length) run([...e.dataTransfer.files]); });
};

// ---------- tabell-hjälp ----------
APP.tabs = (el, names, cur, on) => { el.innerHTML = names.map(([k, l]) => `<button data-k="${k}" class="${k === cur ? 'on' : ''}">${esc(l)}</button>`).join(''); el.onclick = e => { const b = e.target.closest('button'); if (b) on(b.dataset.k); }; };

// ---------- router ----------
APP.route = () => {
  const r = (location.hash || '#mangd').slice(1).split('?')[0]; const mod = APP.mods[r] || APP.mods.mangd;
  // Moduler som håller något öppet (en ström, en timer) får städa innan nästa ritas.
  if (APP._vy && APP._vy !== mod && typeof APP._vy.lamna === 'function') {
    try { APP._vy.lamna(); } catch (e) { console.warn('Modulen kunde inte städa:', e); }
  }
  APP._vy = mod;
  // Rörelsen när man kommer till en vy: klassen ligger kvar en kort stund, så att en omritning när
  // ett fält ändras inte spelar upp den igen (embed.css).
  { const h = document.documentElement; h.classList.remove('in'); void h.offsetWidth; h.classList.add('in');
    clearTimeout(APP._inT); APP._inT = setTimeout(() => h.classList.remove('in'), 1500); }
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.r === (APP.mods[r] ? r : 'mangd')));
  try { mod.render($('#main')); } catch (e) {
    console.error(e);
    // Felrutan ska säga var det small. Bara meddelandet gör felet omöjligt att hitta,
    // och "Cannot read properties of undefined" kan komma från vilken rad som helst.
    const spar = String(e.stack || '').split('\n').slice(1, 4)
      .map(r => r.trim().replace(/^at\s+/, '').replace(location.origin, ''))
      .filter(Boolean);
    $('#main').innerHTML = '<div class="flag"><b>Fel i modulen ' + esc(r) + ':</b> ' + esc(e.message) + '</div>'
      + (spar.length ? '<details class="card" style="margin-top:10px"><summary class="small">Var i koden</summary><pre class="small" style="white-space:pre-wrap">'
          + esc(spar.join('\n')) + '</pre><p class="small mute">Ladda om med tom cache (Cmd+Shift+R) om portalen nyss uppdaterades – en halvt cachad version ger ofta det här felet.</p></details>' : '');
  }
  window.scrollTo(0, 0);
  APP.openExample(r);
};
// Guiden länkar till ett exempel som #vy?exempel=Knappens text (eller knappens id): vyn ritas, och knappen
// trycks när den finns. Det gör att guidens "Visa exempel" öppnar exemplet direkt i stället för att be
// användaren leta upp knappen. Parametern tas bort efteråt så att en omladdning inte trycker igen.
APP.openExample = r => {
  const ex = APP.hashParams().get('exempel'); if (!ex) return;
  const want = ex.trim().toLowerCase(); let n = 0;
  const find = () => document.getElementById(ex)
    || [...document.querySelectorAll('#main button, #main a')].find(b => b.textContent.trim().toLowerCase() === want);
  const t = setInterval(() => {
    const b = find();
    if (b) { clearInterval(t); const rest = APP.hashParams(); rest.delete('exempel'); const q = rest.toString();
      try { history.replaceState(null, '', location.pathname + location.search + '#' + r + (q ? '?' + q : '')); } catch (e) { /* fil-url */ } b.click(); b.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    else if (++n > 60) clearInterval(t);
  }, 150);
};
// inbäddad i Dahls plattform (Lovable): ?embed=1 döljer portalens egen meny – plattformen har sin egen
APP.embed = /[?&]embed=1\b/.test(location.search); if (APP.embed) document.documentElement.classList.add('embed');
// Parametrar efter vyns namn i adressen, t.ex. #crm-affar?id=… (vyn själv är det som står före ?).
APP.hashParams = () => new URLSearchParams((location.hash.split('?')[1]) || '');
APP.start = () => { APP.devbar(); window.addEventListener('hashchange', APP.route); APP.route(); document.addEventListener('dahl-data', () => { const r = (location.hash || '#mangd').slice(1).split('?')[0]; const m = APP.mods[r] || APP.mods.mangd; if (m.onData) m.onData(); }); };
APP.waitData = (el) => { if (APP.data.arts) return true; el.innerHTML = '<div class="card"><h3>Läser in Dahls artikelregister …</h3><p class="mute">104 089 artiklar och 3 090 rabattgrupper ur prisfilen 261120.</p></div>'; return false; };
}

/* ---------- formulärdialog ----------
   Ersätter webbläsarens prompt(): den tar ett fält i taget, kan inte visa vad som är
   obligatoriskt, går inte att formge och blockerar hela fliken. Här är ett riktigt formulär.

   APP.form(titel, fält, val) → Promise<värden | null>   (null = avbrutet)
   fält: [{ k, l, t, v, opt, req, hint, ph }]
     t: text (förval) | number | date | datetime | select | textarea | checkbox
     opt: [[värde, etikett], …] för select
   val: { spara: 'Spara', avbryt: 'Avbryt', text: 'inledande rad' } */
APP.form = (titel, falt, val = {}) => new Promise(klar => {
  const d = document.createElement('dialog');
  d.className = 'dlg';
  const id = k => 'f_' + String(k).replace(/\W/g, '_');
  const falt2 = falt.filter(Boolean);
  const kontroll = f => {
    const a = `id="${id(f.k)}" name="${APP.esc(f.k)}"${f.req ? ' required' : ''}${f.ph ? ` placeholder="${APP.esc(f.ph)}"` : ''}`;
    if (f.t === 'select') return `<select ${a}>${(f.opt || []).map(([v, l]) =>
      `<option value="${APP.esc(v)}"${String(v) === String(f.v ?? '') ? ' selected' : ''}>${APP.esc(l)}</option>`).join('')}</select>`;
    if (f.t === 'textarea') return `<textarea ${a} rows="4">${APP.esc(f.v ?? '')}</textarea>`;
    if (f.t === 'checkbox') return `<input type="checkbox" ${a}${f.v ? ' checked' : ''}>`;
    const typ = f.t === 'number' ? 'number' : f.t === 'date' ? 'date' : f.t === 'datetime' ? 'datetime-local' : 'text';
    return `<input type="${typ}" ${a} value="${APP.esc(f.v ?? '')}">`;
  };
  d.innerHTML = `<form method="dialog">
    <h3>${APP.esc(titel)}</h3>
    ${val.text ? `<p class="small mute">${APP.esc(val.text)}</p>` : ''}
    <div class="dlgf">${falt2.map(f => `<label class="dlgr${f.t === 'checkbox' ? ' rad' : ''}">
      <span>${APP.esc(f.l)}${f.req ? ' <b class="req" title="Måste fyllas i">*</b>' : ''}</span>
      ${kontroll(f)}
      ${f.hint ? `<span class="small mute">${APP.esc(f.hint)}</span>` : ''}</label>`).join('')}</div>
    <p class="dlgfel small" hidden></p>
    <div class="dlgk">
      <button value="avbryt" class="ghost" type="button" id="dlgAv">${APP.esc(val.avbryt || 'Avbryt')}</button>
      <button value="spara" class="pri" id="dlgOk">${APP.esc(val.spara || 'Spara')}</button>
    </div></form>`;
  document.body.appendChild(d);

  let svarat = false;
  const stang = v => { if (svarat) return; svarat = true; d.close(); d.remove(); klar(v); };
  const fel = m => { const p = d.querySelector('.dlgfel'); p.textContent = m; p.hidden = false; };

  d.querySelector('#dlgAv').onclick = () => stang(null);
  d.addEventListener('cancel', e => { e.preventDefault(); stang(null); });   // Escape
  d.querySelector('form').addEventListener('submit', e => {
    e.preventDefault();
    const ut = {};
    for (const f of falt2) {
      const el = d.querySelector('#' + id(f.k));
      let v = f.t === 'checkbox' ? el.checked : el.value;
      if (typeof v === 'string') v = v.trim();
      if (f.req && (v === '' || v == null)) { fel(f.l + ' måste fyllas i.'); el.focus(); return; }
      if (f.t === 'number' && v !== '') {
        v = Number(String(v).replace(',', '.'));
        if (!isFinite(v)) { fel(f.l + ' måste vara ett tal.'); el.focus(); return; }
      }
      ut[f.k] = v;
    }
    stang(ut);
  });

  d.showModal();
  const forsta = d.querySelector('input,select,textarea');
  if (forsta) forsta.focus();
});

// ---------- prefab till offert (flödesbildens U2/G2) ----------
// Priset från Knappens läggs in som ett alternativ under en föreskriven position i en CRM-offert som ännu inte är
// skickad. Därefter är det en position som alla andra: kunden kryssar den i steg 16, och beställningen i steg 21
// blir en order till Knappens för de prefab-positioner som valts.
APP.tillOffert = async (vara) => {
  try {
    const affarer = (await APP.crm('GET', '/deals')).filter(d => !['Vunnen', 'Förlorad'].includes(d.stage));
    if (!affarer.length) { APP.toast('Det finns ingen öppen affär i CRM att lägga prefab-alternativet på.'); return null; }
    const a = await APP.form('Lägg in i offert som alternativ', [
      { k: 'deal', l: 'Affär', t: 'select', req: true, opt: affarer.map(d => [d.id, d.title + (d.customer ? ' – ' + d.customer : '')]) },
    ], { text: vara.beskrivning + ' · ' + APP.kr(vara.pris_sek), spara: 'Nästa' });
    if (!a) return null;
    const d = await APP.crm('GET', '/deals/' + a.deal);
    const vs = (d.versions || d.offers || []).filter(v => v.status === 'utkast');
    if (!vs.length) { APP.toast('Affären har ingen offertversion som går att ändra. Spara en ny offertversion först.'); return null; }
    const v = vs[vs.length - 1];
    const pos = ((await APP.crm('GET', '/offers/' + v.id + '/lines')).poster || []).filter(p => !p.alternativ_till);
    if (!pos.length) { APP.toast('Offertversionen har inga positioner att lägga alternativet under.'); return null; }
    const b = await APP.form('Vilken position ersätter prefab-alternativet?', [
      { k: 'pos', l: 'Föreskriven position', t: 'select', req: true, opt: pos.map(p => [p.pos, p.pos + ' · ' + p.beskrivning]) },
      { k: 'beskrivning', l: 'Text på offerten', v: vara.beskrivning, req: true },
      { k: 'antal', l: 'Antal', t: 'number', v: vara.antal ?? '' },
      { k: 'pris', l: 'Pris (kr)', t: 'number', v: Math.round(vara.pris_sek), req: true },
    ], { text: 'Offert v' + v.number + ' på ' + d.title, spara: 'Lägg in' });
    if (!b) return null;
    const r = await APP.crm('POST', '/offers/' + v.id + '/alternativ', {
      alternativ_till: b.pos, beskrivning: b.beskrivning, grupp: 'prefab', fabrikat: vara.fabrikat || 'Knappens Prefab',
      rsk: vara.rsk || '', enhet: vara.enhet || '', antal: b.antal === '' ? null : b.antal, pris_sek: Math.round(b.pris) });
    APP.toast('Inlagt som alternativ ' + r.pos + ' i offert v' + v.number + ' på ' + d.title + '.');
    return r;
  } catch (e) { APP.toast('Kunde inte lägga in alternativet: ' + (e.message || e)); return null; }
};
