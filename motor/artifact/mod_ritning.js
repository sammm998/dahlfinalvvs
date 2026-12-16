/* mod_ritning.js – PDF → DXF/DWG i verklig skala, CAD-lager, kalibrering, OCR och mängd per lager */
{
const { esc, nf0, nf1, $ } = APP;
const R = APP.mods.ritning = {};
const S = R.st = { files: [], sel: null };

R.render = (el) => {
  el.innerHTML = `
  <div class="head"><div><h1>PDF → DWG → mängd</h1>
  <p>Varje uppladdad ritning konverteras först till CAD med originalets lager, text och verklig skala (mm). Sedan följs varje rör från sin beteckning, mäts, markeras i färg per kategori och läggs på egna lager <span class="mono">MÄNGD_&lt;kategori&gt;_&lt;beteckning&gt;</span> i samma fil, med mängdtabell bredvid bladet.</p></div></div>
  <div class="grid g2">
   <div class="drop" id="dz"><b>Släpp ritningar (PDF) här</b><br><span class="small">Allt körs i webbläsaren – filerna lämnar inte datorn</span><div id="dzs" class="small" style="margin-top:6px"></div></div>
   <div class="card small"><h3>Så blir konverteringen korrekt</h3>
    <ol style="margin:8px 0 0 18px;padding:0">
     <li>Geometri, fyllningar och klipp (viewports) tas från PDF:ens vektorer – inga rasterbilder.</li>
     <li>Lagernamn återskapas ur AutoCAD-plottens lager (xref-lager blir <span class="mono">XREF$0$LAGER</span>).</li>
     <li>Text blir TEXT-entiteter; AutoCAD SHX-text läses ur dolda kommentarer och läggs på <span class="mono">PDF_SHX_TEXT</span>.</li>
     <li>Skala: titelblock ⇄ skalstock ⇄ radiatorlängder. Motsägelser flaggas, manuell kalibrering med två punkter.</li>
     <li>Streckade rör (plottade som korta streck) fogas ihop innan längden mäts.</li>
     <li>Rör: rörlagren (BSAB, t.ex. <span class="mono">V-56B--FE--VS1</span>) följs från varje beteckning via hänvisningslinjen; varje sträcka får namnet från etiketten den ligger närmast längs röret. Det ingen etikett når blir "Ej namngiven" och granskas.</li>
    </ol></div>
  </div>
  <div id="list" style="margin-top:14px"></div><div id="detail" style="margin-top:14px"></div>
  <details class="card" style="margin-top:14px"><summary>Levererade DWG-filer för era underlag (konverterade och verifierade)</summary><div id="lev" class="small"></div></details>`;
  APP.dropzone($('#dz', el), '.pdf', files => addFiles(files, $('#dzs', el)));
  renderList(); renderLev();
};

async function addFiles(files, st) {
  for (const f of files) {
    try {
      const doc = await APP.openPdf(f);
      for (let i = 1; i <= doc.numPages; i++) {
        st.textContent = f.name + ': blad ' + i + '/' + doc.numPages + ' …';
        const pg = await PDF2DXF.extractPage(APP.pdfjs(), doc, i);
        const cal = PDF2DXF.calibrateFromLabels(pg); const rs = PDF2DXF.resolveScale(pg, cal);
        const fe = { name: f.name.replace(/\.pdf$/i, '') + (doc.numPages > 1 ? '_s' + String(i).padStart(2, '0') : ''), src: f, srcName: f.name, doc, page: i, pg, cal, rs, scale: rs.scale, manual: false };
        // Beteckningar som bara är ritade streck (SHX utan text) läses med OCR direkt, annars kan inget rör namnges
        if (await APP.autoOcr(pg, await doc.getPage(i), m => st.textContent = f.name + ': blad ' + i + '/' + doc.numPages + ' – ' + m)) { fe.ocr = true; const cal2 = PDF2DXF.calibrateFromLabels(pg); fe.cal = cal2; fe.rs = PDF2DXF.resolveScale(pg, cal2); fe.scale = fe.rs.scale; }
        S.files.push(fe);
      }
    } catch (e) { console.error(e); APP.toast('Kunde inte läsa ' + f.name + ': ' + e.message); }
  }
  st.textContent = ''; if (S.sel == null && S.files.length) S.sel = 0; renderList(); renderDetail();
}

function renderList() {
  const el = $('#list'); if (!el) return;
  if (!S.files.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Blad</th><th>Typ</th><th>Skala</th><th>Skalkälla</th><th class="n">CAD-lager</th><th class="n">Entiteter</th><th>Rör (m)</th><th></th></tr></thead><tbody>
  ${S.files.map((f, i) => `<tr><td><b>${esc(f.name)}</b><div class="small mute">${nf0.format(f.pg.paperMm[0])}×${nf0.format(f.pg.paperMm[1])} mm papper</div></td>
  <td>${f.pg.kind === 'vektor' ? '<span class="tag t-ok">Vektor</span>' : f.pg.kind === 'raster' ? '<span class="tag t-bad">Inskannad</span>' : '<span class="tag t-warn">Blandad</span>'}</td>
  <td class="n">${f.scale ? '1:' + nf1.format(f.scale) : '–'}</td>
  <td class="small">${f.ocr ? '<span class="tag t-info">Beteckningar lästa med OCR</span> ' : ''}${esc(f.manual ? 'Manuellt satt/kalibrerad' : f.rs.source)}${f.rs.warn && !f.manual ? `<div class="tag t-warn" style="white-space:normal">${esc(f.rs.warn)}</div>` : ''}</td>
  <td class="n">${f.pg.ocgCount || '–'}</td><td class="n">${nf0.format(f.pg.ents.length)}</td>
  <td class="small">${(() => { const mk = marks(f); return mk ? mk.categories.map(c => `<span class="tag" style="background:${rgb(PIPEMARK.COLORS[c.category])}22;color:${rgb(PIPEMARK.COLORS[c.category])}">${esc(c.category)} ${nf1.format(c.m)}</span>`).join(' ') || '<span class="mute">inga rör</span>' : '–'; })()}</td>
  <td><div class="row"><button data-open="${i}">Öppna</button><button class="pri" data-dxf="${i}" ${f.pg.kind === 'raster' || !f.scale ? 'disabled' : ''} title="CAD-ritningen med rören markerade på egna MÄNGD_-lager">DXF med mängd</button><button data-mpdf="${i}" ${f.pg.kind === 'raster' || !f.scale ? 'disabled' : ''} title="Originalritningen med rören färgmarkerade, beteckning och meter vid röret, plus mängdförteckning">Markerad PDF</button></div></td></tr>`).join('')}
  </tbody></table></div>${S.files.some(f => f.pg.kind === 'raster') ? '<div class="flag">Inskannade blad saknar vektorgeometri och kan inte bli korrekt CAD – be konsulten om vektor-PDF eller DWG. Övriga blad konverteras exakt.</div>' : ''}
  ${S.files.length > 1 ? '<div class="row" style="margin-top:8px"><button id="allDxf">Ladda ner alla som DXF med mängd</button><button id="allCsv">Rörmängd alla blad (CSV)</button><button id="allPdf">Markerade PDF:er (alla)</button></div>' : ''}`;
  el.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { S.sel = +b.dataset.open; renderDetail(); });
  el.querySelectorAll('[data-dxf]').forEach(b => b.onclick = () => saveDxf(S.files[+b.dataset.dxf]));
  // flera filer = en zip och en enda bekräftelse
  const all = $('#allDxf'); if (all) all.onclick = async () => { const enc = new TextEncoder(); const files = [];
    for (const f of S.files) if (f.pg.kind !== 'raster' && f.scale) { const mk = marks(f); const { dxf } = PDF2DXF.toDxf([mk ? PIPEMARK.dxfOverlay(f.pg, mk) : f.pg], { scale: f.scale }); files.push({ name: f.name + '.dxf', data: enc.encode(dxf) }); }
    files.push({ name: 'rormangd-alla-blad.csv', data: enc.encode(csvText(S.files.filter(f => marks(f)))) });
    await APP.download('ritningar_dxf_med_mangd.zip', APP.zip(files)); };
  el.querySelectorAll('[data-mpdf]').forEach(b => b.onclick = () => saveMarkedPdf(S.files[+b.dataset.mpdf].src));
  const allp = $('#allPdf'); if (allp) allp.onclick = async () => { const files = [];
    for (const src of new Set(S.files.map(f => f.src))) { const r = await buildMarked(src); if (r) files.push({ name: src.name.replace(/\.pdf$/i, '') + '_markerad.pdf', data: r.data }); }
    if (files.length === 1) await APP.download(files[0].name, new Blob([files[0].data], { type: 'application/pdf' })); else if (files.length) await APP.download('markerade_ritningar.zip', APP.zip(files)); };
  const allc = $('#allCsv'); if (allc) allc.onclick = () => saveCsv(S.files.filter(f => marks(f)), 'rormangd-alla-blad.csv');
}

const rgb = c => `rgb(${(c || [100, 116, 139]).join(',')})`;
// rören följs om när skalan eller texten (OCR) ändras – annars används senaste läsningen
function marks(f) {
  if (f.pg.kind === 'raster' || !f.scale) return null;
  const sig = f.scale + '|' + f.pg.texts.length;
  if (!f.mk || f.mkSig !== sig) { try { f.mk = PIPEMARK.mark(f.pg, f.scale); f.mkSig = sig; } catch (e) { console.error(e); f.mk = null; } }
  return f.mk;
}
function csvText(files) {
  const L = [['Blad', 'Kategori', 'Beteckning', 'System', 'DN', 'Meter', 'Etiketter', 'Status', 'CAD-lager'].join(';')];
  for (const f of files) for (const r of marks(f).rows) L.push([f.name, r.category, r.display, r.sys || '', r.dn ?? '', r.m.toFixed(2).replace('.', ','), r.labels, r.state === 'ok' ? 'Uppmätt' : 'Granska', r.layer].join(';'));
  return '\ufeff' + L.join('\r\n');
}
function saveCsv(files, name) { return APP.download(name, new Blob([csvText(files)], { type: 'text/csv' })); }

// Markerad PDF: hela originalfilen, varje blad med följda rör i kategorifärg + mängdförteckning efter bladet
async function buildMarked(src) {
  const sheets = S.files.filter(f => f.src === src && f.pg.kind !== 'raster' && f.scale).map(f => ({ page: f.page, name: f.name, scale: f.scale, scaleSource: f.manual ? 'manuellt satt/kalibrerad' : f.rs.source, mk: marks(f) })).filter(s => s.mk);
  if (!sheets.length) { APP.toast('Inga blad med skala och rör att markera'); return null; }
  try {
    return await PDFMARK.build(new Uint8Array(await src.arrayBuffer()), sheets, { title: 'Markerad – ' + src.name });
  } catch (e) { console.error(e); APP.toast('Kunde inte skapa markerad PDF: ' + e.message); return null; }
}
async function saveMarkedPdf(src) {
  const r = await buildMarked(src); if (!r) return null;
  await APP.download(src.name.replace(/\.pdf$/i, '') + '_markerad.pdf', new Blob([r.data], { type: 'application/pdf' }));
  return r.summary;
}
R.saveMarkedPdf = saveMarkedPdf;

async function saveDxf(f, plain) {
  const mk = plain ? null : marks(f);
  const { dxf, stats } = PDF2DXF.toDxf([mk ? PIPEMARK.dxfOverlay(f.pg, mk) : f.pg], { scale: f.scale });
  await APP.download(f.name + '.dxf', new Blob([dxf], { type: 'application/dxf' }));
  return stats;
}

async function renderDetail() {
  const el = $('#detail'); if (!el) return; const f = S.files[S.sel]; if (!f) { el.innerHTML = ''; return; }
  const q = f.scale ? PDF2DXF.quantify(f.pg, f.scale) : null;
  const mk = marks(f);
  el.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2>${esc(f.name)}</h2>
   <div class="row"><label>Skala 1: <input id="sc" type="number" step="any" value="${f.scale || ''}"></label><button id="cal">Kalibrera med två punkter</button><button id="ocr">Läs SHX/etiketter med OCR</button></div></div>
   <p class="small mute" id="calHelp">Klicka två punkter på ritningen med känt avstånd (t.ex. skalstockens 0 och 5 m eller ett rutnätsavstånd).</p>
   <div class="row small" style="margin:6px 0"><label><input type="checkbox" id="showMk" ${S.hideMk ? '' : 'checked'}> Visa markerade rör</label>
     <span class="mute">Färg per kategori · svart streckat = ej namngivet (granska)</span>
     <button id="dxfPlain">DXF utan mängd</button><button id="dxfMk" class="pri">DXF med mängd</button><button id="csvMk">Rörmängd (CSV)</button><button id="pdfMk" class="pri">Markerad PDF</button></div>
   <div style="position:relative"><canvas class="pdf" id="cv"></canvas><canvas id="ov" style="position:absolute;left:0;top:0;pointer-events:none"></canvas></div><div id="ocrs" class="small"></div></div>
   ${mk ? pipeCard(mk) : ''}
   ${q ? `<div class="grid g2" style="margin-top:14px"><div class="card"><h3>Mängd per CAD-lager</h3><p class="small mute">Längd i verklig skala. "Sammanfogad" fyller glapp i streckade linjer (≤ 4 mm på papperet) – använd den för rör.</p>
   <div class="scroll" style="max-height:420px"><table><thead><tr><th>Lager</th><th class="n">Ritad (m)</th><th class="n">Sammanfogad (m)</th><th class="n">Texter</th></tr></thead><tbody>
   ${q.layers.filter(l => l.raw_m > 0.01 || l.texts).map(l => `<tr><td class="mono">${esc(l.layer)}${l.dashed ? ' <span class="tag t-info">streckad</span>' : ''}</td><td class="n">${nf1.format(l.raw_m)}</td><td class="n"><b>${nf1.format(l.bridged_m)}</b></td><td class="n">${l.texts || ''}</td></tr>`).join('')}</tbody></table></div></div>
   <div class="card"><h3>Räkna beteckningar</h3><p class="small mute">Söker i ritningens text (inkl. SHX och OCR). Exempel: TPv4, B201B, TS, KV01-K1.</p>
   <div class="row"><input id="q" placeholder="Beteckning eller del av text" value="${esc(S.q || '')}"><button id="qb">Räkna</button></div><div id="qr" style="margin-top:8px"></div></div></div>` : ''}`;
  $('#sc', el).onchange = e => { f.scale = +e.target.value || null; f.manual = true; renderList(); renderDetail(); };
  // rendera sidan
  const page = await f.doc.getPage(f.page); const cv = $('#cv', el);
  const vp0 = page.getViewport({ scale: 1 }); const w = Math.min(1400, el.clientWidth - 40); const vp = page.getViewport({ scale: w / vp0.width });
  cv.width = vp.width; cv.height = vp.height; await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
  const ov = $('#ov', el); ov.width = cv.width; ov.height = cv.height; ov.style.width = cv.clientWidth + 'px'; ov.style.height = cv.clientHeight + 'px';
  const drawMk = (only) => { const g = ov.getContext('2d'); g.clearRect(0, 0, ov.width, ov.height); if (!mk || S.hideMk) return;
    const sx = cv.clientWidth / cv.width || 1; g.lineCap = 'round';
    for (const r of mk.rows) { if (only && r.key !== only) continue; const segs = mk.runs.get(r.key) || []; const un = r.key.startsWith('EJ_');
      g.strokeStyle = un ? 'rgba(0,0,0,.85)' : rgb(r.color); g.lineWidth = (un ? 2 : 3.2) / sx; g.setLineDash(un ? [5 / sx, 4 / sx] : []); g.beginPath();
      for (const [a, b] of segs) { const p = vp.convertToViewportPoint(a[0], a[1]), q2 = vp.convertToViewportPoint(b[0], b[1]); g.moveTo(p[0], p[1]); g.lineTo(q2[0], q2[1]); } g.stroke(); } };
  drawMk();
  $('#showMk', el).onchange = e => { S.hideMk = !e.target.checked; drawMk(); };
  $('#dxfPlain', el).onclick = () => saveDxf(f, true); $('#dxfMk', el).onclick = () => saveDxf(f); $('#csvMk', el).onclick = () => mk && saveCsv([f], f.name + '-rormangd.csv'); $('#pdfMk', el).onclick = () => saveMarkedPdf(f.src);
  el.querySelectorAll('[data-hl]').forEach(tr => { tr.onmouseenter = () => drawMk(tr.dataset.hl); tr.onmouseleave = () => drawMk(); });
  let pts = [], calOn = false;
  $('#cal', el).onclick = () => { calOn = true; pts = []; $('#calHelp', el).innerHTML = '<b>Kalibrering:</b> klicka punkt 1.'; };
  cv.onclick = ev => {
    if (!calOn) return; const r = cv.getBoundingClientRect(); const x = (ev.clientX - r.left) * cv.width / r.width, y = (ev.clientY - r.top) * cv.height / r.height;
    const [px, py] = vp.convertToPdfPoint(x, y); pts.push([px, py]);
    const g = cv.getContext('2d'); g.fillStyle = '#e8251a'; g.beginPath(); g.arc(x, y, 5, 0, 7); g.fill();
    if (pts.length === 1) { $('#calHelp', el).innerHTML = '<b>Kalibrering:</b> klicka punkt 2.'; return; }
    const dPaper = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) * PDF2DXF.PT2MM;
    $('#calHelp', el).innerHTML = `Avstånd på papperet ${nf1.format(dPaper)} mm. Verkligt avstånd: <input id="real" type="number" step="any" placeholder="mm"> mm <button id="realOk" class="pri">Sätt skala</button>`;
    $('#realOk', el).onclick = () => { const real = +$('#real', el).value; if (real > 0) { f.scale = Math.round(real / dPaper * 100) / 100; f.manual = true; calOn = false; APP.toast('Skala satt till 1:' + nf1.format(f.scale)); renderList(); renderDetail(); } };
  };
  $('#ocr', el).onclick = () => runOcr(f, page, $('#ocrs', el));
  const qb = $('#qb', el); if (qb) { const run = () => { S.q = $('#q', el).value.trim(); const hits = f.pg.texts.filter(t => S.q && t.str.toUpperCase().includes(S.q.toUpperCase())); const by = {}; hits.forEach(h => by[h.str] = (by[h.str] || 0) + 1);
    $('#qr', el).innerHTML = `<div class="kpi"><div class="v">${hits.length}</div><div class="l">träffar</div></div><table><tbody>${Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${v}</td></tr>`).join('')}</tbody></table>`; }; qb.onclick = run; if (S.q) run(); }
}

function pipeCard(mk) {
  return `<div class="card" style="margin-top:14px"><h3>Rör – uppmätta, markerade och kategoriserade</h3>
   <p class="small mute">${mk.labels} beteckningar lästa, ${mk.placed} kopplade till ett rör${mk.unplaced.length ? ` (${mk.unplaced.length} hittade inget rör: ${esc([...new Set(mk.unplaced)].slice(0, 6).join(', '))})` : ''}. Skala 1:${nf1.format(mk.scale)}${mk.byBsab ? ' · rörlager ur BSAB-koder' : ` · bladet saknar BSAB-rörlager: rören hittas via pennan där beteckningarna landar (${esc((mk.pipeLayers || []).join(', ') || 'ingen')}), och bara sträckor som en beteckning når visas${mk.unnamed_hidden_m > 0.5 ? ` (${nf1.format(mk.unnamed_hidden_m)} m annat streck i samma penna räknas inte)` : ''}`}${mk.grey_m > 0.5 ? ` · ${nf1.format(mk.grey_m)} m grått rör (befintligt/annan våning) räknas inte` : ''}. Håll musen över en rad för att se röret.</p>
   <div class="row" style="flex-wrap:wrap;gap:8px;margin:6px 0">${mk.categories.map(c => `<div class="kpi" style="border-left:4px solid ${rgb(PIPEMARK.COLORS[c.category])}"><div class="v">${nf1.format(c.m)} m</div><div class="l">${esc(c.category)}${c.granska_m ? ` · + ${nf1.format(c.granska_m)} m granska` : ''}</div></div>`).join('')}</div>
   <div class="scroll" style="max-height:460px"><table><thead><tr><th>Kategori</th><th>Beteckning</th><th class="n">DN</th><th class="n">Meter</th><th class="n" title="riktningsändringar i röret">Böjar</th><th class="n" title="avgreningar">T-rör</th><th class="n" title="fria ändar: anslutning till apparat, stam eller ventil">Anslutn.</th><th class="n">Etiketter</th><th>Status</th><th>CAD-lager</th></tr></thead><tbody>
   ${mk.rows.map(r => `<tr data-hl="${esc(r.key)}"><td><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${r.key.startsWith('EJ_') ? '#000' : rgb(r.color)}"></span> ${esc(r.category)}</td><td><b>${esc(r.display)}</b></td><td class="n">${r.dn ?? '–'}</td><td class="n"><b>${nf1.format(r.m)}</b></td><td class="n">${r.fit ? r.fit.bojar : ''}</td><td class="n">${r.fit ? r.fit.t : ''}</td><td class="n">${r.fit ? r.fit.andar : ''}</td><td class="n">${r.labels || ''}</td>
   <td>${r.state === 'ok' ? '<span class="tag t-ok">Uppmätt</span>' : r.key.startsWith('EJ_') ? '<span class="tag t-warn">Ingen beteckning – granska</span>' : '<span class="tag t-warn">Dimension saknas</span>'}</td><td class="mono small">${esc(r.layer)}</td></tr>`).join('')}</tbody></table></div>
   <p class="small mute">Böjar, T-rör och anslutningar räknas ur rörets egen geometri (streckade linjer fogas först) – granska. Vertikala sträckor (stammar) syns inte i plan och ingår inte – lägg till våningshöjd × antal stammar i mängdningen.</p>
   ${compTable(mk)}</div>`;
}
// fördelare (antal anslutningar per system och dimension, ventiler) och rummens apparatlistor ur ritningens textrutor
function compTable(mk) {
  const C = mk.components || []; if (!C.length) return '';
  const sum = {}; C.forEach(c => c.items.forEach(i => { const k = (c.typ === 'rum' ? 'Apparat/anslutning' : i.kind === 'anslutning' ? 'Anslutning i fördelare' : 'Fördelarkomponent') + '|' + (i.display || i.code); sum[k] = (sum[k] || 0) + (i.n || 1); }));
  const frd = C.filter(c => c.typ !== 'rum'); const fsum = {}; frd.forEach(c => { const k = c.head + (c.size ? ' ' + c.size : ''); fsum[k] = (fsum[k] || 0) + 1; });
  return `<h3 style="margin-top:16px">Fördelare och anslutningar</h3><p class="small mute">${frd.length} fördelare och ${C.length - frd.length} rumsrutor lästa ur ritningens textrutor. Raderna i rutorna är inte rörbeteckningar och kopplas inte till rör.</p>
   <div class="scroll" style="max-height:340px"><table><thead><tr><th>Typ</th><th>Benämning</th><th class="n">Antal</th></tr></thead><tbody>
   ${Object.entries(fsum).map(([k, n]) => `<tr><td>Fördelare</td><td><b>${esc(k)}</b></td><td class="n">${n}</td></tr>`).join('')}
   ${Object.entries(sum).sort().map(([k, n]) => { const [t, b] = k.split('|'); return `<tr><td>${esc(t)}</td><td class="mono">${esc(b)}</td><td class="n">${n}</td></tr>`; }).join('')}</tbody></table></div>`;
}

// ---- OCR med Tesseract.js (körs lokalt, modellen ligger i portalen) ----
let tessP = null;
function loadTess() {
  if (tessP) return tessP;
  tessP = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'lib/tess/tesseract.min.js'; s.onload = res; s.onerror = () => rej(new Error('kunde inte ladda OCR')); document.head.appendChild(s); })
    .then(() => fetch('lib/tess/eng_traineddata.json')).then(r => r.json()).then(j => { const bin = atob(j.b64); const data = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
      return Tesseract.createWorker([{ code: 'eng', data }], 1, { workerPath: new URL('lib/tess/worker.min.js', location.href).href, corePath: new URL('lib/tess', location.href).href, cacheMethod: 'none', workerBlobURL: false }); })
    .then(async w => { await w.setParameters({ tessedit_pageseg_mode: '11' }); return w; });
  return tessP;
}
APP.ocrPage = async (page, onp) => {
  const w = await loadTess(); const vp0 = page.getViewport({ scale: 1 });
  const dpi = 250, sc = dpi / 72; const W = vp0.width * sc, H = vp0.height * sc; const T = 2400; const nx = Math.ceil(W / T), ny = Math.ceil(H / T); const out = [];
  for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
    onp && onp((ty * nx + tx) / (nx * ny));
    const cv = document.createElement('canvas'); const tw = Math.min(T + 200, W - tx * T), th = Math.min(T + 200, H - ty * T); cv.width = tw; cv.height = th;
    const vp = page.getViewport({ scale: sc, offsetX: -tx * T, offsetY: -ty * T });
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, tw, th);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    for (const pass of [0, 1]) {
    // andra varvet: SHX-text är tunna streck – svärta och förtjocka en pixel så att OCR ser hela tecken (unionen av båda varven används)
    if (pass === 1) { const im = g.getImageData(0, 0, tw, th), d = im.data, n = tw * th, on = new Uint8Array(n);
      for (let i = 0; i < n; i++) on[i] = (d[4 * i] + d[4 * i + 1] + d[4 * i + 2]) < 600 ? 1 : 0;
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const i = y * tw + x; const v = on[i] || (x > 0 && on[i - 1]) || (y > 0 && on[i - tw]) ? 0 : 255; d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = v; d[4 * i + 3] = 255; }
      g.putImageData(im, 0, 0); }
    const { data } = await w.recognize(cv);
    // rörbeteckningar (bokstäver+siffror-siffror) godtas med lägre säkerhet än vanlig text: de kontrolleras ändå mot rören
    // tesseract delar ofta "S161-75" i "S161-" + "75": ord på samma rad med litet mellanrum fogas också ihop
    const cand = [...(data.words || [])];
    for (const ln of data.lines || []) { const ws = [...(ln.words || [])].sort((a, b) => a.bbox.x0 - b.bbox.x0);
      for (let i = 0; i < ws.length - 1; i++) { const a = ws[i], b = ws[i + 1]; const h = Math.max(a.bbox.y1 - a.bbox.y0, b.bbox.y1 - b.bbox.y0);
        if (b.bbox.x0 - a.bbox.x1 < 0.7 * h && (/-$/.test(a.text) || /^-/.test(b.text) || (/[A-Za-z]$/.test(a.text) && /^\d/.test(b.text))))
          cand.push({ text: a.text + b.text, confidence: Math.min(a.confidence, b.confidence), bbox: { x0: Math.min(a.bbox.x0, b.bbox.x0), y0: Math.min(a.bbox.y0, b.bbox.y0), x1: Math.max(a.bbox.x1, b.bbox.x1), y1: Math.max(a.bbox.y1, b.bbox.y1) } }); } }
    for (const wd of cand) { const pipeLike = /[A-Z]{1,3}\d{1,4}-\d/.test(wd.text); if (wd.confidence < (pipeLike ? 20 : 40) || !/[A-Z]/.test(wd.text) || wd.text.length < 2) continue; const [x0, y1] = vp.convertToPdfPoint(wd.bbox.x0, wd.bbox.y1); const [x1, y0] = vp.convertToPdfPoint(wd.bbox.x1, wd.bbox.y0);
      if (out.some(o => o.str === normOcr(wd.text) && Math.abs(o.x - Math.min(x0, x1)) < 3 && Math.abs(o.y - Math.min(y0, y1)) < 3)) continue;
      out.push({ str: normOcr(wd.text), x: Math.min(x0, x1), y: Math.min(y0, y1), size: Math.abs(y0 - y1), rot: 0, w: Math.abs(x1 - x0), layer: 'PDF_OCR_TEXT', ocr: Math.round(wd.confidence) }); }
    }
  }
  onp && onp(1); return out;
};
// Körs automatiskt när ett vektorblad har rörgeometri men nästan inga läsbara beteckningar
APP.autoOcr = async (pg, page, onMsg) => {
  if (pg.kind === 'raster' || PIPEMARK.labels(pg).length >= 3) return false;
  const geo = pg.ents.filter(e => e.t === 'line' || e.t === 'pline').length; if (geo < 300) return false;
  try { onMsg && onMsg('läser ritade beteckningar med OCR …');
    const words = await APP.ocrPage(page, p => onMsg && onMsg('OCR ' + Math.round(p * 100) + ' %'));
    for (const w of words) if (!pg.texts.some(t => t.str === w.str && Math.abs(t.x - w.x) < 4 && Math.abs(t.y - w.y) < 4)) pg.texts.push(w);
    return true; } catch (e) { console.warn('OCR', e); return false; }
};
function normOcr(t) { return t.split('-').map(p => { const m = /^([A-ZÅÄÖ]{1,3})([0-9OSIl]+)([A-Z]?)$/.exec(p); if (m && /\d/.test(m[2])) return m[1] + m[2].replace(/O/g, '0').replace(/[Il]/g, '1').replace(/S/g, '5') + m[3]; if (/^[0-9OSIl]{2,3}$/.test(p)) return p.replace(/O/g, '0').replace(/S/g, '5').replace(/[Il]/g, '1'); return p; }).join('-').replace(/^[~_.,;:$|\[]+|[~_.,;:$|\]]+$/g, ''); }
APP.normOcr = normOcr;
async function runOcr(f, page, st) {
  st.textContent = 'Startar OCR (första gången laddas modellen, ca 8 MB) …';
  try { const words = await APP.ocrPage(page, p => st.textContent = 'OCR ' + Math.round(p * 100) + ' % …');
    const before = f.pg.texts.length; const have = new Set(f.pg.texts.map(t => t.str + '@' + Math.round(t.x / 5) + ',' + Math.round(t.y / 5)));
    for (const w of words) if (!f.pg.texts.some(t => t.str === w.str && Math.abs(t.x - w.x) < 4 && Math.abs(t.y - w.y) < 4)) f.pg.texts.push(w);
    st.innerHTML = `<div class="ok">OCR klar: ${f.pg.texts.length - before} nya beteckningar (lager PDF_OCR_TEXT, med säkerhet per ord). Kontrollera mot ritningen – OCR kan missa eller feltolka tecken.</div>`;
    renderList(); setTimeout(renderDetail, 50);
  } catch (e) { console.error(e); st.innerHTML = '<div class="flag">OCR kunde inte köras här: ' + esc(e.message) + '</div>'; }
}

async function renderLev() {
  const el = $('#lev'); if (!el) return;
  try { const r = await fetch('data/konvertering.json'); const d = await r.json();
    el.innerHTML = `<p>${esc(d.sammanfattning)}</p><div class="scroll"><table><thead><tr><th>Projekt</th><th>Fil</th><th class="n">Skala</th><th>Skalkälla</th><th class="n">Lager</th><th class="n">Linjer + polylinjer</th><th class="n">Texter</th><th>DWG verifierad</th></tr></thead><tbody>
    ${d.filer.map(f => `<tr><td>${esc(f.projekt)}</td><td class="mono">${esc(f.fil)}</td><td class="n">1:${esc(f.skala)}</td><td>${esc(f.skalkalla)}${f.varning ? ' <span class="tag t-warn">' + esc(f.varning) + '</span>' : ''}</td><td class="n">${f.lager}</td><td class="n">${nf0.format(f.geo)}</td><td class="n">${nf0.format(f.texter)}</td><td>${f.dwg ? '<span class="tag t-ok">Identisk</span>' : '<span class="tag t-bad">Nej</span>'}</td></tr>`).join('')}</tbody></table></div>
    ${d.ej.length ? `<div class="flag"><b>Ej konverterade (inskannade):</b> ${d.ej.map(esc).join(', ')}</div>` : ''}`;
  } catch (e) { el.textContent = 'Listan kunde inte läsas.'; }
}
}
