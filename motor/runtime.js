/* runtime.js – kör Dahl Kalkylportalen (artefakten) headless i en jsdom-värld.
   Samma filer som i webbläsaren läses in i samma ordning som index.html; bara rendering och nedladdning byts:
   APP.download fångar filen i stället för att spara den, och fetch läser artefaktens egna datafiler från disk.
   PDF läses med pdf.js för Node (samma version som portalen), OCR med systemets tesseract. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');
const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');

const ART = path.join(__dirname, 'artifact');
// Datafilerna (artikelregister, rabatter, prisgrund, KAM-underlag …) är Dahls och ligger aldrig i git:
// de läses från MOTOR_DATA_DIR (Railway-volymen, laddas upp av en admin) och annars från artifact/data lokalt.
// På Railway: den beständiga volymen, så att uppladdningen överlever en ny driftsättning.
const DATA_DIR = process.env.MOTOR_DATA_DIR
  || (process.env.RAILWAY_VOLUME_MOUNT_PATH ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'motor-data') : '/data/motor-data');
const dataPath = rel => { const a = path.join(DATA_DIR, rel); if (fs.existsSync(a)) return a; const b = path.join(ART, 'data', rel); return fs.existsSync(b) ? b : null; };
const hasData = () => ['artiklar.json', 'rabatter.json', 'demo.json', 'altech.json', 'alterna.json'].every(f => dataPath(f));
const SCRIPTS = ['lib/tpl.js', 'lib/pdf2dxf_core.js', 'lib/pipe_marker.js', 'lib/pdf-lib.min.js', 'lib/pdf_mark.js', 'lib/rad_engine.js',
  'lib/kam_engine.js', 'lib/tb_parser.js', 'lib/xlsx.full.min.js', 'app_core.js', 'mod_mangd.js', 'mod_ritning.js', 'mod_radiator.js',
  'mod_badrum.js', 'mod_hangers.js', 'mod_kam.js', 'mod_krav.js'];

let W = null, BOOT = null;

function mimeOf(p) { return /\.json$/.test(p) ? 'application/json' : /\.pdf$/.test(p) ? 'application/pdf' : 'application/octet-stream'; }

async function boot() {
  if (BOOT) return BOOT;
  if (!hasData()) throw Object.assign(new Error('Motorns data saknas – en admin laddar upp motor-data.zip (POST /api/motor/admin/data)'), { code: 503 });
  BOOT = (async () => {
    const html = fs.readFileSync(path.join(ART, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/gi, '');
    const dom = new JSDOM(html, { url: 'https://motor.dahl.local/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    // Node-implementationer där jsdom saknar eller har ofullständiga
    Object.assign(w, { Blob, TextEncoder, TextDecoder, structuredClone, performance });
    w.fetch = async (u) => {
      const rel = decodeURIComponent(new URL(u, w.location.href).pathname).replace(/^\/+/, '');
      const p = /^data\//.test(rel) ? dataPath(rel.slice(5)) : path.join(ART, rel);
      if (!p || (!p.startsWith(ART) && !p.startsWith(DATA_DIR)) || !fs.existsSync(p)) return { ok: false, status: 404, json: async () => { throw new Error('404 ' + u); } };
      const b = fs.readFileSync(p);
      return { ok: true, status: 200, body: null, headers: { get: () => mimeOf(p) }, json: async () => JSON.parse(b.toString('utf8')), text: async () => b.toString('utf8'),
        arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), blob: async () => new Blob([b], { type: mimeOf(p) }) };
    };
    w.pdfjsLib = pdfjs;
    w.claude = undefined;
    const ctx = dom.getInternalVMContext();
    for (const f of SCRIPTS) new vm.Script(fs.readFileSync(path.join(ART, f), 'utf8'), { filename: f }).runInContext(ctx);
    const APP = w.APP;
    APP.toast = () => {}; APP.progress = () => {};
    APP.pdfjs = () => pdfjs;
    await APP.ready;
    W = w;
    return w;
  })();
  return BOOT;
}

// Kör en exportfunktion ur artefakten och fånga filen den laddar ner
async function capture(fn) {
  const w = await boot(); const APP = w.APP; const prev = APP.download; let got = null;
  APP.download = async (filename, data, mime) => { got = { filename, data, mime }; };
  try { await fn(w); } finally { APP.download = prev; }
  if (!got) throw new Error('ingen fil skapades');
  return { filename: got.filename, buffer: await toBuffer(got.data), mime: got.mime || mimeByName(got.filename) };
}
async function toBuffer(d) {
  if (d == null) return Buffer.alloc(0);
  if (typeof d === 'string') return Buffer.from(d, 'utf8');
  if (Buffer.isBuffer(d)) return d;
  if (d.arrayBuffer) return Buffer.from(await d.arrayBuffer());
  if (d.buffer) return Buffer.from(d.buffer, d.byteOffset || 0, d.byteLength);
  return Buffer.from(String(d));
}
function mimeByName(n) {
  return /\.xlsx$/i.test(n) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : /\.pdf$/i.test(n) ? 'application/pdf' : /\.csv$/i.test(n) ? 'text/csv; charset=utf-8'
    : /\.zip$/i.test(n) ? 'application/zip' : /\.dxf$/i.test(n) ? 'application/dxf' : /\.dwg$/i.test(n) ? 'application/acad' : /\.txt$/i.test(n) ? 'text/plain; charset=windows-1252' : 'application/octet-stream';
}

// Enkel kö: modulerna har tillstånd (S) som en vy har, så anropen körs ett i taget
let chain = Promise.resolve();
function serial(fn) { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; }

async function openPdf(buf) { return pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: 0, isEvalSupported: false, disableFontFace: true }).promise; }

function reset() { BOOT = null; W = null; }
module.exports = { reset, hasData, DATA_DIR, boot, capture, serial, openPdf, pdfjs, toBuffer, mimeByName, get W() { return W; }, ART };
