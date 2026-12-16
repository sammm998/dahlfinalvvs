// Röktest: anropar motorns endpoints mot en körande motor (MOTOR=http://127.0.0.1:8790) och kontrollerar svaren.
const BASE = process.env.MOTOR || 'http://127.0.0.1:8790';
const fs = require('fs'), path = require('path');
const ok = (c, m) => { if (!c) { console.error('FEL:', m); process.exitCode = 1; } else console.log('ok  ', m); };
(async () => {
  const j = async (p, o) => { const r = await fetch(BASE + p, o); return [r.status, r.headers.get('content-type') || '', r]; };
  let [s, , r] = await j('/health'); ok(s === 200 && (await r.json()).ok, 'health');
  [s, , r] = await j('/kunder'); ok(s === 200 && (await r.json()).length >= 1, 'kunder');
  [s, , r] = await j('/artiklar?q=' + encodeURIComponent('KOPPARRÖR 15') + '&kund=261120&limit=2'); const a = await r.json(); ok(s === 200 && a.length && a[0].pris, 'artiklar med pris');
  [s, , r] = await j('/mangd/demo'); const m = await r.json(); ok(s === 200 && m.mangdlista.length > 10 && m.offert.summa_netto > 0, 'mängd demo → offert');
  [s, , r] = await j('/mangd/demo?format=offert-xlsx'); ok(s === 200 && /\.xlsx/.test(decodeURIComponent(r.headers.get('x-filename') || '')), 'Dahl-offert xlsx');
  [s, , r] = await j('/radiator', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ exempel: 'explora', projekt: 'Explora' }) }); const rd = await r.json(); ok(s === 200 && rd.results.length > 0, 'radiator Explora');
  [s, , r] = await j('/kam'); const k = await r.json(); ok(s === 200 && k.totalt.kund.nnNu > 0, 'KAM totaler');
  [s, , r] = await j('/kam/kundpresentation'); ok(s === 200 && (await r.json()).omraden.length > 0, 'KAM kundpresentation');
  [s, , r] = await j('/kam/rabattbrev'); ok(s === 200, 'KAM rabattbrev');
  [s, , r] = await j('/hangare', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ demo: true }) }); const hg = await r.json(); ok(s === 200 && hg.hangers.length > 50 && hg.forslag && hg.hangers[0].rr, 'Smart Hangers demo: ' + (hg.hangers || []).length + ' hangers, ' + (hg.forslag || []).length + ' förslag');
  [s, , r] = await j('/besparing?n=172'); const bs = await r.json(); ok(s === 200 && Math.round(bs.besparing) === 13902, 'besparing 172 st = ' + Math.round(bs.besparing) + ' kr');
  [s, , r] = await j('/badrum/demo'); const bd = await r.json(); ok(s === 200 && bd.filter(x => x.facit && x.facit.fel).length === 2, 'badrum facit: ' + bd.filter(x => x.facit && x.facit.fel).map(x => x.nr).join(','));
  [s, , r] = await j('/krav'); ok(s === 200 && (await r.json()).length > 20, 'krav');
  const pdf = process.env.RITNING; if (pdf && fs.existsSync(pdf)) {
    const fd = new FormData(); fd.append('fil', new Blob([fs.readFileSync(pdf)], { type: 'application/pdf' }), path.basename(pdf));
    [s, , r] = await j('/ritning', { method: 'POST', body: fd }); const b = await r.json(); ok(s === 200 && b.blad.length && b.blad[0].rader.length, 'ritning ' + path.basename(pdf) + ': ' + b.blad.map(x => x.rader.length + ' rader').join(', '));
  }
})();
