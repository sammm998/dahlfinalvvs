/* pipe_marker.js — efter konverteringen: hitta, mängda, markera och kategorisera varje rör på bladet.

   Ordningen är den Dahl bad om: PDF:en är redan CAD (pdf2dxf_core.extractPage), och här läses den som en
   mängdare läser den:
   1. Rörlager: VVS-lagren med presentationskod F (V-56B--FE--VS1 = värme, system VS1). Grå kopior av samma lager
      (befintligt / annan våning) visas men räknas inte. Saknar bladet BSAB-lager används de lager där
      beteckningarnas hänvisningslinjer slutar.
   2. Beteckningar: "VS1-X73" med dimensionen på raden under ("32"), eller allt på en rad ("VS1-X7-25/M40").
   3. Hänvisningslinjen följs från etiketten till röret; finns ingen tas närmaste rör i samma system.
   4. Rören byggs ihop: ändpunkter som möts, T-avgreningar, och streckade linjers glapp (≤ 3 pt) som fogas.
   5. Varje sträcka får namnet från den etikett den ligger närmast längs röret (inte fågelvägen), så en ledning
      som byter dimension vid en avgrening delas där etiketterna säger det.
   6. Kategori ur systemet (VS → Värme, VV/VVC/KV → Tappvatten, S → Spillvatten …) eller lagrets BSAB-kod.
   Det som inte når någon etikett blir "Ej namngiven" och räknas för sig: det ska granskas, inte gissas.
*/
(function (root) {
  const PT2MM = 25.4 / 72;
  const CATS = [
    [/^(VVC|VV|KV|TV|TVV)/, 'Tappvatten'], [/^(SPR|SP)/, 'Sprinkler'], [/^(S|SL)\d/, 'Spillvatten'],
    [/^(D|DV)\d/, 'Dagvatten'], [/^DR/, 'Dränvatten'], [/^(VS|VP|VÅ|VMV|VÄ|FJV|V)\d/, 'Värme'],
    [/^(KB|KS|KP|KM|KÖ)/, 'Kyla'], [/^FK/, 'Frikyla'], [/^(L|TL)\d/, 'Tryckluft'], [/^(G|NG|GAS)/, 'Gas']];
  const BSAB = [[/^52F/, 'Tryckluft'], [/^52/, 'Tappvatten'], [/^53B/, 'Spillvatten'], [/^53C/, 'Dagvatten'], [/^53D/, 'Dränvatten'], [/^55/, 'Sprinkler'], [/^56/, 'Värme']];
  const category = sys => { const s = (sys || '').toUpperCase(); for (const [r, n] of CATS) if (r.test(s)) return n; return null; };
  const COLORS = { 'Värme': [220, 38, 38], 'Tappvatten': [37, 99, 235], 'Spillvatten': [120, 72, 24], 'Dagvatten': [13, 148, 136],
    'Dränvatten': [101, 163, 13], 'Sprinkler': [219, 39, 119], 'Kyla': [6, 182, 212], 'Frikyla': [14, 116, 144], 'Tryckluft': [124, 58, 237], 'Gas': [234, 179, 8], 'Övrigt': [100, 116, 139] };

  function layerInfo(raw) {
    const n = String(raw || '').split('|').pop();
    // BSAB i fast bredd kan skriva ihop kod och presentation: V-52BBFE-_1- = V / 52BB / FE / system 1
    const m = /^([A-Z0-9])-+(\d{2}[A-Z0-9]{0,4}?)-*([FT][A-Z]?)(?:-+_?([A-ZÅÄÖ]{0,4}\d{0,3}))?/.exec(n);
    if (m) return { name: raw || '', disc: m[1], bsab: m[2], pres: m[3], sys: (m[4] || '').replace(/^_+|_+$/g, '') };
    const p = n.split(/-+/);
    return { name: raw || '', disc: p[0] || '', bsab: p[1] || '', pres: p[2] || '', sys: (p[3] || '').replace(/^_+|_+$/g, '') };
  }
  // VS1-X73 · VS1-X7-25/M40 · KV01-K1-15-W40 · VV01-K1-15-F · S02-P2-110
  const DES = /^((?:VVC|VV|KV|TVV|TV|VS|VP|VÅ|SPR|SP|SL|S|DR|DV|D|KB|KS|KP|KM|FK|TL|L|G)\d{0,2}[A-Z]?)-([A-Z]{1,3}\d{1,3}[A-Z]?)(?:-(\d{2,3})[A-Z]?)?((?:-(?:W\d{2,3}|F|E))?(?:\/[A-Z0-9]+)?)$/;
  const DNLINE = /^(\d{2,3})(\/[A-Z0-9]+)?$/;
  // system-material-dimension[-isolering], med materialkoden som siffra + bokstav enligt ritningens förklaring
  // (systemnummer, rörmaterial ur materiallistan, dimension, isoleringsklass)
  const DES3 = /^((?:VVC|VV|KV|TVV|TV|VS|VP|SPR|SP|SL|S|DR|DV|D|KB|KS|KP|KM|FK|TL|L|G)\d{1,2})-(\d{1,2}[A-Z])-(\d{2,3})((?:-[A-Z]{1,2}\d{0,3})?)$/;
  // Intek/MKB-notation: system + materialsiffra + isoleringssiffra – dimension, t.ex. VS112-35, S131-110, KV112-25/16, VV/VVC112-25/16
  const DES2 = /^((?:VV\/VVC|VVC|VV|KV|TVV|TV|VS|VP|SPR|SP|SL|S|DR|DV|D|KB|KS|KP|KM|FK|TL|FJV)\d)(\d)(\d)-(\d{2,3})((?:\/\d{2,3})?)L?$/;

  // Fördelare (t.ex. "VS-FRD 550x550mm / 10xVS01-X33-16 / 1xAV61 / 1xRV61"): rutans rader är inte rörbeteckningar
  // utan fördelarskåpet, dess anslutningar (antal × system–material–dimension) och ventiler.
  const FRD = /(^|[\s-])(FRD|FÖRDELARE?|FÖRDELNINGSSKÅP|SHUNTGRUPP|SHUNT)\b/i;
  function components(pg) {
    const out = []; const used = new Set();
    // rubriker: fördelare, och rummens apparatlistor ("BADRUM / BL101 / B101 / VK101", "KÖK / 2xBL201 / ANSL. DM")
    const ROOM = /^(BADRUM|BAD\/TVÄTT|BAD|KÖK|KOK|PENTRY|WC|RWC|HWC|DUSCH|TVÄTT|TVÄTTSTUGA|STÄD|GROVKÖK|DISKRUM|DUSCH\/WC)\b/i;
    const heads = pg.texts.filter(t => (FRD.test(t.str.trim()) || ROOM.test(t.str.trim())) && t.str.trim().length < 40);
    for (const h of heads) { if (used.has(h)) continue; const size = h.size || 3; const hc = h.x + (h.w || size * h.str.length * 0.6) / 2;
      const cand = pg.texts.filter(u => u !== h && !used.has(u) && u.y < h.y + 0.3 * size && u.y > h.y - 9 * size && Math.abs((u.x + (u.w || size * u.str.length * 0.6) / 2) - hc) < Math.max(h.w || 0, u.w || 0) / 2 + 2.5 * size).sort((a, b) => b.y - a.y);
      // bara rader som följer fördelarens grammatik (antal × artikel, mått i mm) och som hänger ihop under rubriken –
      // andra texter i närheten (rumsnamn, rörbeteckningar) lämnas orörda
      const room = !FRD.test(h.str.trim());
      const GR = room ? /^((\d{1,2}\s*[X×]\s*)?[A-ZÅÄÖ]{1,4}\d{2,3}[A-Z]?|ANSL\.?\s+[A-ZÅÄÖ0-9 .-]{1,20})$/i : /^(\d{1,3}\s*[X×]\s*\S+|\d{2,4}\s*[X×]\s*\d{2,4}\s*MM)$/i;
      const lines = []; let lastY = h.y; for (const u of cand) { const st = u.str.trim(); if (!GR.test(st)) continue; if (lastY - u.y > 1.9 * size) break; lines.push(u); lastY = u.y; }
      if (!lines.length) continue;
      if (room && lines.length < 1) continue;
      const c = { head: h.str.trim(), typ: room ? 'rum' : 'fördelare', size: null, items: [], c: [hc, h.y], texts: [h, ...lines] };
      for (const u of lines) { const st = u.str.trim().toUpperCase(); let m;
        if (room) { if ((m = /^ANSL\.?\s+(.+)$/.exec(st))) c.items.push({ kind: 'anslutning', n: 1, code: 'ANSL ' + m[1].trim() });
          else { m = /^(?:(\d{1,2})\s*[X×]\s*)?(.+)$/.exec(st); c.items.push({ kind: 'apparat', n: m[1] ? +m[1] : 1, code: m[2].trim() }); } continue; }
        if ((m = /^(\d{2,4})\s*[X×]\s*(\d{2,4})\s*MM$/.exec(st))) { c.size = m[1] + '×' + m[2] + ' mm'; continue; }
        if ((m = /^(\d{1,3})\s*[X×]\s*(.+)$/.exec(st))) { const n = +m[1], it = m[2].trim(); const p = DES.exec(it) || null, p2 = DES2.exec(it) || null;
          if (p2) c.items.push({ kind: 'anslutning', n, sys: p2[1], base: p2[1] + '-' + p2[2] + p2[3], dn: +p2[4], display: it });
          else if (p) c.items.push({ kind: 'anslutning', n, sys: p[1], base: p[1] + '-' + p[2], dn: p[3] ? +p[3] : null, display: it });
          else c.items.push({ kind: 'komponent', n, code: it });
          continue; }
      }
      c.texts.forEach(t => used.add(t)); out.push(c); }
    return out;
  }

  function labels(pg, skip) {
    const out = [];
    for (const t of pg.texts) { if (skip && skip.has(t)) continue;
      const s = t.str.trim().toUpperCase().replace(/^[\dIL]{1,2}X(?=[A-Z])/, '').replace(/^INK\.?/, ''); const m2 = DES2.exec(s);
      if (m2) { const w = t.w || s.length * t.size * 0.7, h = t.size; const box = [t.x, t.y - 0.3 * h, t.x + w, t.y + 1.2 * h];
        const base = m2[1] + '-' + m2[2] + m2[3]; const dn = +m2[4]; const display = m2[1] + m2[2] + m2[3] + '-' + m2[4] + m2[5];
        out.push({ sys: m2[1], base, dn, qual: m2[5], display, key: display, box, c: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], t, mat: m2[2], iso: m2[3] }); continue; }
      const m3 = DES3.exec(s);
      if (m3) { const w = t.w || s.length * t.size * 0.7, h = t.size; const box = [t.x, t.y - 0.3 * h, t.x + w, t.y + 1.2 * h];
        const display = m3[1] + '-' + m3[2] + '-' + m3[3] + m3[4];
        out.push({ sys: m3[1], base: m3[1] + '-' + m3[2], dn: +m3[3], qual: m3[4], display, key: display, box, c: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], t, mat: m3[2], iso: m3[4].replace(/^-/, '') }); continue; }
      const m = DES.exec(s); if (!m) continue;
      let dn = m[3] ? +m[3] : null, qual = m[4] || '';
      const w = t.w || s.length * t.size * 0.7, h = t.size;
      let box = [t.x, t.y - 0.3 * h, t.x + w, t.y + 1.2 * h];
      if (dn == null) { // dimensionen på raden under
        const below = pg.texts.find(u => u !== t && DNLINE.test(u.str.trim()) && u.y < t.y - 0.4 * h && u.y > t.y - 1.9 * h && u.x > t.x - h && u.x < t.x + w + h);
        if (below) { const mm = DNLINE.exec(below.str.trim()); dn = +mm[1]; qual = mm[2] || qual; box = [Math.min(box[0], below.x), below.y - 0.3 * h, Math.max(box[2], below.x + (below.w || 2 * h)), box[3]]; }
      }
      const base = m[1] + '-' + m[2]; const display = base + (dn != null ? '-' + dn : '') + qual;
      out.push({ sys: m[1], base, dn, qual, display, key: display, box, c: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], t });
    }
    return out;
  }

  // ---- geometri ----
  const segsOf = e => { const P = e.t === 'line' ? [e.a, e.b] : e.pts; const o = []; for (let i = 1; i < P.length; i++) o.push([P[i - 1], P[i]]); if (e.t === 'pline' && e.closed && P.length > 2) o.push([P[P.length - 1], P[0]]); return o; };
  function distPtSeg(p, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1]; const L = dx * dx + dy * dy; let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0; t = Math.max(0, Math.min(1, t)); const x = a[0] + t * dx, y = a[1] + t * dy; return [Math.hypot(p[0] - x, p[1] - y), t]; }
  class Grid { constructor(c) { this.c = c; this.m = new Map(); }
    k(x, y) { return Math.floor(x / this.c) + ',' + Math.floor(y / this.c); }
    addSeg(id, a, b) { const x0 = Math.floor(Math.min(a[0], b[0]) / this.c), x1 = Math.floor(Math.max(a[0], b[0]) / this.c), y0 = Math.floor(Math.min(a[1], b[1]) / this.c), y1 = Math.floor(Math.max(a[1], b[1]) / this.c);
      const put = (x, y) => { const k = x + ',' + y; let l = this.m.get(k); if (!l) this.m.set(k, l = []); if (l[l.length - 1] !== id) l.push(id); };
      if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 64) { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) put(x, y); return; }
      // långa sneda streck (hänvisningslinjer): bara cellerna längs strecket
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]); const n = Math.ceil(L / (this.c / 3)); const seen = new Set();
      for (let i = 0; i <= n; i++) { const x = a[0] + (b[0] - a[0]) * i / n, y = a[1] + (b[1] - a[1]) * i / n; const cx = Math.floor(x / this.c), cy = Math.floor(y / this.c);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const k = (cx + dx) + ',' + (cy + dy); if (!seen.has(k)) { seen.add(k); put(cx + dx, cy + dy); } } } }
    near(p, r) { const out = new Set(); const x0 = Math.floor((p[0] - r) / this.c), x1 = Math.floor((p[0] + r) / this.c), y0 = Math.floor((p[1] - r) / this.c), y1 = Math.floor((p[1] + r) / this.c);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const l = this.m.get(x + ',' + y); if (l) for (const i of l) out.add(i); } return out; } }
  const isGrey = c => c && Math.abs(c[0] - c[1]) < 8 && Math.abs(c[1] - c[2]) < 8 && c[0] > 110 && c[0] < 235;
  const isWhite = c => c && c[0] > 235 && c[1] > 235 && c[2] > 235;

  function mark(pg, scale, opts = {}, raster) {
    const k = PT2MM * (scale || 1) / 1000; // m per pt
    const comps = components(pg); const compTexts = new Set(comps.flatMap(c => c.texts));
    const labs = labels(pg, compTexts);
    // 1. rörlager
    const info = new Map(); const li = n => { let v = info.get(n); if (!v) info.set(n, v = layerInfo(n)); return v; };
    const byBsab = pg.ents.some(e => { const L = li(e.layer); return L.disc === 'V' && /^F/.test(L.pres); });
    const pipeLayer = n => { const L = li(n); return byBsab ? (L.disc === 'V' && /^F/.test(L.pres)) : !/^(A|K|E|P|R)-|\|A-|^PDF_|^0$|MASK|T-*\w*$/i.test(n || ''); };
    const textLayer = n => { const L = li(n); return /^T/.test(L.pres) || /TEXT|ANNO/i.test(n || ''); };
    let S = []; const greyS = []; // {a,b,len,layer,sys,bsab}
    const leaderS = [];
    // rörets egen penna: den bredd som ritar mest längd på lagret. Tunnare streck på samma lager är symboler
    // (ventiler, upphängningar, markeringar) och mäts inte som rör.
    const wByLayer = {};
    for (const e of pg.ents) { if ((e.t !== 'line' && e.t !== 'pline') || isWhite(e.c) || isGrey(e.c) || !pipeLayer(e.layer)) continue;
      const w = Math.round((e.lw || 0) * 100) / 100; const d = wByLayer[e.layer] || (wByLayer[e.layer] = {}); let L = 0; for (const [a, b] of segsOf(e)) L += Math.hypot(b[0] - a[0], b[1] - a[1]); d[w] = (d[w] || 0) + L; }
    const penOf = {}; for (const [l, d] of Object.entries(wByLayer)) penOf[l] = +Object.entries(d).sort((a, b) => b[1] - a[1])[0][0];
    const symbols = []; 
    for (const e of pg.ents) {
      if (e.t !== 'line' && e.t !== 'pline') continue;
      if (isWhite(e.c)) continue;
      if (textLayer(e.layer)) { for (const [a, b] of segsOf(e)) leaderS.push([a, b]); continue; }
      // utan rörlager: tunna streck är hänvisningslinjer, måttlinjer och text - rör ritas med grövre penna
      if (!byBsab && (e.lw || 0) < 0.45) { for (const [a, b] of segsOf(e)) leaderS.push([a, b]); continue; }
      if (!pipeLayer(e.layer)) continue;
      const L = li(e.layer);
      if (e.layer && !isGrey(e.c) && penOf[e.layer] && (e.lw || 0) < 0.6 * penOf[e.layer]) { for (const [a, b] of segsOf(e)) symbols.push({ a, b, layer: e.layer }); continue; }
      // utan CAD-lager är pennan (färg och bredd) det enda som skiljer rör från byggnad
      const key = e.layer || ('PENNA_' + (e.c || [0, 0, 0]).map(v => Math.round(v)).join('-') + '_' + (Math.round((e.lw || 0) * 100) / 100));
      for (const [a, b] of segsOf(e)) { const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 0.05) continue;
        (isGrey(e.c) ? greyS : S).push({ a, b, len, layer: key, sys: L.sys, bsab: L.bsab, c: e.c }); }
    }
    // Skrafferade ytor (väggar, bjälklag, schakt i genomskärning) mängdas och markeras inte: rör som ritas där
    // ligger i konstruktionen.
    //
    // Ytan tas i första hand ur den renderade sidan (lib/hatch_raster.js, skickas in som `raster`).
    // Vektorerna duger inte ensamma: skrafferingen ritas med klippmask, så linjerna sträcker sig
    // långt utanför det som syns, och en ren vektorgissning tar antingen med öppen rumsyta eller
    // missar hela band. Utan raster används de fyllda ytorna, som fortfarande är tillförlitliga.
    const hatch = hatchMask(pg, raster); let hatchM = 0;
    if (hatch.n) { const keep = []; for (const x of S) {
        // Nio punkter längs röret; sex av dem i skraffering räcker för att sträckan ska tillhöra
        // konstruktionen. Då tas rör som bara korsar en vägg inte bort i onödan.
        let inH = 0, n = 0;
        for (let t = 0.05; t < 1; t += 0.1111) { n++;
          if (hatch.has([x.a[0] + (x.b[0] - x.a[0]) * t, x.a[1] + (x.b[1] - x.a[1]) * t])) inH++; }
        if (inH >= Math.ceil(n * 0.6) || (x.hatchLine = hatch.lines.has(x))) hatchM += x.len * k; else keep.push(x); }
      S = keep; }
    let G = new Grid(6); S.forEach((s, i) => G.addSeg(i, s.a, s.b));
    // Etikettens system mot lagrets: VS1 hör till ...--VS1, och VV1/VVC1/KV1 till tappvattenlagret ...--V1 (BSAB 52).
    const num = x => { const m = /\d+$/.exec(x || ''); return m ? +m[0] : null; };
    const compat = (lab, s) => { if (!s.sys || lab.sys === s.sys) return true;
      const bc = bsabCat(s.bsab), lc = category(lab.sys);
      if (bc && lc) return bc === lc && num(lab.sys) === num(s.sys);
      return lab.sys.endsWith(s.sys) || s.sys.endsWith(lab.sys); };
    const nearestPipe = (p, r, lab) => { let best = null, bd = r; for (const i of G.near(p, r)) { const s = S[i]; if (lab && !compat(lab, s)) continue; const [d] = distPtSeg(p, s.a, s.b); if (d < bd) { bd = d; best = i; } } return best; };
    // 3. hänvisningslinjer
    const LG = new Grid(6); leaderS.forEach((s, i) => LG.addSeg(i, s[0], s[1]));
    const inBox = (p, b, pad) => p[0] >= b[0] - pad && p[0] <= b[2] + pad && p[1] >= b[1] - pad && p[1] <= b[3] + pad;
    // Hänvisningslinjen följs från etiketten: streck som börjar i etikettens ruta, och vidare via ändpunkter som möts
    // eller slutar mitt på ett annat streck (T – t.ex. linjen som utgår från etikettrutans underkant).
    // Slutpunkten väljs bland de fria ändarna: den som ligger på ett rör och längst från etiketten.
    const touch = (p, i) => { const [c, d] = leaderS[i]; return Math.hypot(c[0] - p[0], c[1] - p[1]) < 0.6 || Math.hypot(d[0] - p[0], d[1] - p[1]) < 0.6 || distPtSeg(p, c, d)[0] < 0.45; };
    function followLeader(lab) {
      const size = lab.t.size || 3; const pad = Math.max(2.5, 0.6 * size); const start = [];
      const box = [lab.box[0], lab.box[1] - 1.9 * size, lab.box[2], lab.box[3]]; // underkant/rad under (t.ex. "CL 2900 ÖFG") hör till rutan
      for (const i of LG.near(lab.c, Math.max(box[2] - box[0], box[3] - box[1]) + pad)) { const [a, b] = leaderS[i];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1.3 * size) continue;
        if (inBox(a, box, pad) || inBox(b, box, pad)) start.push(i); }
      if (!start.length) return null;
      const seen = new Set(start); const q = [...start];
      while (q.length && seen.size < 400) { const i = q.shift(); const [a0, b0] = leaderS[i];
        for (const p of [a0, b0]) for (const j of LG.near(p, 0.8)) if (!seen.has(j)) { const [c, d] = leaderS[j];
          if (Math.hypot(d[0] - c[0], d[1] - c[1]) < 1.3 * size && !touch(p, j)) continue;
          if (touch(p, j) || distPtSeg(c, a0, b0)[0] < 0.45 || distPtSeg(d, a0, b0)[0] < 0.45) { seen.add(j); q.push(j); } } }
      let best = null, bs = -Infinity;
      for (const i of seen) for (const p of leaderS[i]) { if (inBox(p, box, pad)) continue;
        let free = true; for (const j of LG.near(p, 0.8)) if (j !== i && seen.has(j) && touch(p, j)) { free = false; break; }
        const d = Math.hypot(p[0] - lab.c[0], p[1] - lab.c[1]); let onPipe = false; for (const j of G.near(p, 4)) if (distPtSeg(p, S[j].a, S[j].b)[0] < 4) { onPipe = true; break; }
        // hänvisningslinjer ritas snett; rutor, understrykningar och rör är vågräta/lodräta
        const [a1, b1] = leaderS[i]; const ang = Math.abs(Math.atan2(b1[1] - a1[1], b1[0] - a1[0])) % (Math.PI / 2); const oblique = ang > 0.09 && ang < Math.PI / 2 - 0.09;
        const sc = (onPipe ? 1e6 : 0) + (oblique ? 2e5 : 0) + (free ? 1e5 : 0) + d; if (sc > bs) { bs = sc; best = p; } }
      return best;
    }
    const seeds = []; const unplaced = []; const trace = []; const usedAt = new Map();
    for (const lab of labs) {
      const end = followLeader(lab); let i = null, how = null;
      if (opts.trace) { let bd = 1e9; for (const j of G.near(end || lab.c, 60)) { const [d0] = distPtSeg(end || lab.c, S[j].a, S[j].b); bd = Math.min(bd, d0); } trace.push({ label: lab.display, c: lab.c, box: lab.box, end, nearest: bd }); }
      if (end) { const ek = Math.round(end[0]) + ',' + Math.round(end[1]); const used = usedAt.get(ek) || usedAt.set(ek, new Set()).get(ek);
        // flera etiketter på samma hänvisningslinje pekar på parallella rör: ta närmaste rör som ingen av dem redan har
        for (const r of [4, 8, 14]) { let bd = r; for (const j of G.near(end, r)) { if (used.has(j) || !compat(lab, S[j])) continue; const [d] = distPtSeg(end, S[j].a, S[j].b); if (d < bd) { bd = d; i = j; } } if (i != null) break; }
        // hänvisningslinjen slutar ofta i en stamsymbol (liten cirkel): ta röret som går ut från symbolen
        if (i != null && S[i].len < 2.5) { let bd = 9, alt = null; for (const j of G.near(end, 9)) { if (used.has(j) || S[j].len < 4 || !compat(lab, S[j])) continue; const [d] = distPtSeg(end, S[j].a, S[j].b); if (d < bd) { bd = d; alt = j; } } if (alt != null) i = alt; }
        if (i != null) { used.add(i); how = 'hänvisningslinje'; } }
      if (i == null) { i = nearestPipe(lab.c, 14, lab); how = 'närmast'; }
      if (i == null) { unplaced.push(lab); continue; }
      seeds.push({ i, lab, how });
    }
    // Utan BSAB-lager vet bladet inte självt vilka lager som är rör. Då räknas bara de namngivna lager där minst
    // två beteckningar landar - resten är byggnad, möbler och text, och mäts inte.
    let pipeLayers = null; let noLabels = false;
    if (!byBsab) {
      const hits = {}; for (const sd of seeds) { const L = S[sd.i].layer; if (L) hits[L] = (hits[L] || 0) + 1; }
      pipeLayers = Object.keys(hits).filter(L => hits[L] >= 2 && hits[L] >= 0.2 * seeds.length);
      // Inga läsbara beteckningar (översiktsplan, eller SHX-text som är ritade streck): rören syns ändå –
      // den penna som ritar mest (byggnaden är grå i VS-ritningar) visas som "Ej namngiven" att granska/OCR:a.
      if (!pipeLayers.length && seeds.length < 2) { const tot = {}; for (const x of S) tot[x.layer] = (tot[x.layer] || 0) + x.len;
        const top = Object.entries(tot).sort((a, b) => b[1] - a[1])[0]; if (top && top[1] > 400) { pipeLayers = [top[0]]; noLabels = true; } }
      const keep = new Set(pipeLayers); const map = new Map(); const S2 = [];
      S.forEach((x, i) => { if (keep.has(x.layer)) { map.set(i, S2.length); S2.push(x); } });
      for (let k = seeds.length - 1; k >= 0; k--) { const j = map.get(seeds[k].i); if (j == null) { unplaced.push(seeds[k].lab); seeds.splice(k, 1); } else seeds[k].i = j; }
      S = S2; G = new Grid(6); S.forEach((x, i) => G.addSeg(i, x.a, x.b));
    }
    // 4. graf över rörsträckorna
    // Streckade rör (t.ex. i platta/mark): glappet mellan strecken skattas per lager ur raka glapp i linje,
    // så att en streckad ledning i 1:25 (glapp ~10 pt) hänger ihop lika väl som en i 1:100 (~2 pt).
    const dashGap = {}; { const per = {}; const G2 = new Grid(8); S.forEach((x, i) => G2.addSeg(i, x.a, x.b));
      S.forEach((s, i) => { const u = [s.b[0] - s.a[0], s.b[1] - s.a[1]]; const lu = Math.hypot(...u) || 1; if (lu < 3) return;
        for (const p of [s.a, s.b]) { let bd = Infinity; for (const j of G2.near(p, 15)) { if (j === i) continue; const t = S[j]; if (t.layer !== s.layer || t.len < 3) continue;
            const v = [t.b[0] - t.a[0], t.b[1] - t.a[1]]; const cos = Math.abs(u[0] * v[0] + u[1] * v[1]) / (lu * (Math.hypot(...v) || 1)); if (cos < 0.995) continue;
            const d = Math.min(Math.hypot(t.a[0] - p[0], t.a[1] - p[1]), Math.hypot(t.b[0] - p[0], t.b[1] - p[1])); const [off] = distPtSeg(p, [t.a[0] - v[0] * 10, t.a[1] - v[1] * 10], [t.b[0] + v[0] * 10, t.b[1] + v[1] * 10]);
            if (off < 0.4 && d > 0.6 && d < bd) bd = d; }
          if (bd < 15) (per[s.layer] = per[s.layer] || []).push(bd); } });
      for (const [L, a] of Object.entries(per)) if (a.length >= 6) { a.sort((x, y) => x - y); dashGap[L] = Math.min(14, a[Math.floor(a.length * 0.75)] * 1.25); } }
    const gapOf = L => Math.max(3.2, dashGap[L] || 0);
    const adj = S.map(() => []);
    const link = (i, j, w) => { if (i === j) return; adj[i].push([j, w]); adj[j].push([i, w]); };
    S.forEach((s, i) => {
      const gp = gapOf(s.layer);
      for (const p of [s.a, s.b]) for (const j of G.near(p, gp)) { if (j <= i && j !== i) { /* kontrolleras från båda håll */ }
        if (j === i) continue; const t = S[j]; if (t.layer !== s.layer) continue;
        const dEnd = Math.min(Math.hypot(t.a[0] - p[0], t.a[1] - p[1]), Math.hypot(t.b[0] - p[0], t.b[1] - p[1]));
        if (dEnd < 0.6) { if (j > i) link(i, j, 0); continue; }
        const [dIn] = distPtSeg(p, t.a, t.b); if (dIn < 0.6) { link(i, j, 0); continue; }     // T-avgrening
        if (dEnd <= gp && j > i) { // streckad linje: glappet fogas om strecken ligger i linje
          const u = [s.b[0] - s.a[0], s.b[1] - s.a[1]], v = [t.b[0] - t.a[0], t.b[1] - t.a[1]];
          const cos = Math.abs(u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
          const [off] = distPtSeg(p, [t.a[0] - v[0] * 10, t.a[1] - v[1] * 10], [t.b[0] + v[0] * 10, t.b[1] + v[1] * 10]);
          if (cos > 0.995 && off < 0.4) link(i, j, dEnd);
        } }
    });
    // 4b. anslutningar: rör som möts i en böj, ett T eller en symbol (ventil, stamsymbol) ritas ofta med ett litet glapp
    //     eller slutar mitt i symbolen. Ändar som ligger nära ett annat rör i samma lager kopplas ihop, med straff,
    //     så att hela nätet bakom en beteckning följs – men en ren dragning går alltid före en koppling över glapp.
    S.forEach((s, i) => { if (s.len < 2) return; const R = Math.max(5, 1.2 * gapOf(s.layer));
      for (const p of [s.a, s.b]) { if (adj[i].some(([j, w]) => w === 0 && (Math.hypot(S[j].a[0] - p[0], S[j].a[1] - p[1]) < 0.6 || Math.hypot(S[j].b[0] - p[0], S[j].b[1] - p[1]) < 0.6))) continue; // änden sitter redan ihop
        let bj = -1, bd = R; for (const j of G.near(p, R)) { if (j === i || S[j].layer !== s.layer || S[j].len < 2) continue; const [d] = distPtSeg(p, S[j].a, S[j].b); if (d < bd) { bd = d; bj = j; } }
        if (bj >= 0 && !adj[i].some(([j]) => j === bj)) link(i, bj, 8 + 2 * bd); } });
    // 5. närmast etikett längs röret (Dijkstra från alla etiketter samtidigt)
    const dist = new Float64Array(S.length).fill(Infinity); const owner = new Int32Array(S.length).fill(-1);
    const heap = []; const push = (d, i, o) => { heap.push([d, i, o]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
    seeds.forEach((sd, o) => push(0, sd.i, o));
    while (heap.length) { const [d, i, o] = pop(); if (d >= dist[i]) continue; dist[i] = d; owner[i] = o;
      for (const [j, w] of adj[i]) { const nd = d + S[i].len / 2 + S[j].len / 2 + w; if (nd < dist[j]) push(nd, j, o); } }
    // 5b. det som ingen beteckning når: bara rörlika delar visas som "Ej namngiven". Små komponenter (text som ritats
    //     som streck, symboler) och rutor/tabeller/ramar (slutna, raka kanter) är inte rör och visas inte.
    const notPipe = new Uint8Array(S.length);
    { const seen = new Uint8Array(S.length); const key = p => Math.round(p[0] * 2) + ',' + Math.round(p[1] * 2);
      for (let i0 = 0; i0 < S.length; i0++) { if (owner[i0] >= 0 || seen[i0]) continue; const comp = []; const q = [i0]; seen[i0] = 1;
        while (q.length) { const i = q.pop(); comp.push(i); for (const [j, w] of adj[i]) if (!seen[j] && owner[j] < 0 && w === 0) { seen[j] = 1; q.push(j); } }
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, L = 0, ax = 0; const V = new Set();
        for (const i of comp) { const t = S[i]; for (const p of [t.a, t.b]) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); V.add(key(p)); }
          L += t.len; const dx = Math.abs(t.b[0] - t.a[0]), dy = Math.abs(t.b[1] - t.a[1]); if (dx < 0.02 * t.len || dy < 0.02 * t.len) ax += t.len; }
        const diagM = Math.hypot(x1 - x0, y1 - y0) * k, cycles = comp.length - V.size + 1, axFrac = L ? ax / L : 0;
        const small = diagM < 0.6 || L * k < 0.8;
        const boxy = !byBsab && cycles >= 1 && axFrac > 0.9;          // ruta, tabell, ram, titelblock
        if (small || boxy) for (const i of comp) notPipe[i] = 1; } }
    // 6. resultat
    const rows = new Map(); const runs = new Map(); let unnamedHidden = 0;
    const row = (key, init) => { let r = rows.get(key); if (!r) rows.set(key, r = { ...init, pt: 0, segs: 0, labels: 0, leaders: 0 }); return r; };
    seeds.forEach(sd => { const L = sd.lab; const r = row(L.key, rowInit(L)); r.labels++; if (sd.how === 'hänvisningslinje') r.leaders++; });
    S.forEach((s, i) => {
      let r;
      if (owner[i] >= 0) r = row(seeds[owner[i]].lab.key, rowInit(seeds[owner[i]].lab));
      else if (notPipe[i] || (!byBsab && s.len < 4 && adj[i].length < 2)) { unnamedHidden += s.len * k; return; }   // symboler, text, rutor – inte rör
      else if (!byBsab) { r = row('EJ_NAMNGIVEN|' + s.layer, { key: 'EJ_NAMNGIVEN|' + s.layer, display: noLabels ? 'Ej namngiven – inga beteckningar lästa på bladet' : 'Ej namngiven (ritat i rörens penna)', sys: null, dn: null, category: 'Övrigt', state: 'granska' }); }
      else { const cat = bsabCat(s.bsab) || category(s.sys) || 'Övrigt'; r = row('EJ_NAMNGIVEN|' + s.layer, { key: 'EJ_NAMNGIVEN|' + s.layer, display: 'Ej namngiven (' + (s.sys || s.layer) + ')', sys: s.sys, dn: null, category: cat, state: 'granska' }); }
      r.segs++; (r.layers || (r.layers = [])).length < 8 && !r.layers.includes(s.layer) && r.layers.push(s.layer);
      let run = runs.get(r.key); if (!run) runs.set(r.key, run = []); run.push([s.a, s.b]);
    });
    // Längden mäts som en mängdare mäter: sträckor som ligger på varandra räknas en gång, och streckade linjers
    // glapp (≤ 3 pt på papperet) fogas - per beteckning, så två rör bredvid varandra inte fogas ihop.
    for (const r of rows.values()) { const rs = runs.get(r.key) || []; const gp = Math.max(3.0, ...[...new Set(r.layers || [])].map(gapOf)); r.pt = measure(rs, gp); r.fit = fittings(rs, gp); }
    const out = [...rows.values()].map(r => ({ ...r, m: r.pt * k, color: COLORS[r.category] || COLORS['Övrigt'], layer: dxfLayer(r) }))
      .sort((a, b) => (a.state === 'granska') - (b.state === 'granska') || a.category.localeCompare(b.category, 'sv') || a.display.localeCompare(b.display, 'sv'));
    const cats = {}; for (const r of out) { const c = cats[r.category] || (cats[r.category] = { category: r.category, m: 0, granska_m: 0, rows: 0 }); if (r.state === 'granska') c.granska_m += r.m; else c.m += r.m; c.rows++; }
    const greyM = greyS.reduce((t, s) => t + s.len, 0) * k;
    const comp = comps.map(c => ({ head: c.head, typ: c.typ, size: c.size, items: c.items, c: c.c }));
    // Underlag för live-vyn: var beteckningarna står, vilket rör var och en pekar på, och hur
    // kopplingen gjordes. Samma data som mätningen vilar på, så det som visas är det som räknats.
    const mitt = j => [(S[j].a[0] + S[j].b[0]) / 2, (S[j].a[1] + S[j].b[1]) / 2];
    const live = {
      labels: labs.map(l => ({ text: l.display, c: l.c, box: l.box })),
      kopplingar: seeds.map(sd => ({ text: sd.lab.display, fran: sd.lab.c, till: mitt(sd.i), hur: sd.how })),
      utan: unplaced.map(l => ({ text: l.display, c: l.c })),
      sida: pg.paperMm ? { bredd: pg.paperMm[0] / PT2MM, hojd: pg.paperMm[1] / PT2MM } : null,
    };
    return { rows: out, runs, live, components: comp, categories: Object.values(cats).sort((a, b) => b.m - a.m), labels: labs.length, placed: seeds.length, unplaced: unplaced.map(l => l.display),
      grey_m: greyM, unnamed_hidden_m: unnamedHidden, noLabels, hatch_m: hatchM, hatch_areas: hatch.n, hatchPolys: hatch.polys, byBsab, pipeLayers, scale, segments: S.length, symbols: symbols.length, trace };
    function rowInit(L) { const cat = category(L.sys) || 'Övrigt'; return { key: L.key, display: L.display, base: L.base, sys: L.sys, dn: L.dn, category: cat, state: L.dn == null ? 'granska' : 'ok' }; }
  }
  function bsabCat(b) { for (const [r, n] of BSAB) if (r.test(b || '')) return n; return null; }
  function hatchMask(pg, raster) {
    const C = 2.5; const cells = new Set(); const polys = []; const lines = new Set();
    const key = (x, y) => Math.floor(x / C) + ',' + Math.floor(y / C);
    // 1) fyllda ytor av väggstorlek (symboler och pilar är små och räknas inte)
    for (const e of pg.ents) { if (e.t !== 'fill' || !e.pts || e.pts.length < 3 || isWhite(e.c)) continue;
      let A = 0, x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; const P = e.pts;
      for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; A += p[0] * q[1] - q[0] * p[1]; x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
      A = Math.abs(A) / 2; const w = x1 - x0, h = y1 - y0;
      if (A < 120 || Math.min(w, h) < 3 || A > 0.25 * (pg.paperMm ? (pg.paperMm[0] * pg.paperMm[1]) / (PT2MM * PT2MM) : 1e9)) continue;
      polys.push({ P, bb: [x0, y0, x1, y1] }); }
    const inPoly = (p, P) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
    const iPoly = p => polys.some(q => p[0] >= q.bb[0] && p[0] <= q.bb[2] && p[1] >= q.bb[1] && p[1] <= q.bb[3] && inPoly(p, q.P));
    if (raster && typeof raster.has === 'function') {
      // Rastret är mätt på det som faktiskt syns, så vektorgissningen nedan behövs inte alls.
      // De fyllda ytorna behålls som komplement: massiv väggfyllning saknar skrafferingsstreck.
      return { n: 1, polys: polys.length, hatchLines: 0, raster: true, andel: raster.andel,
        lines: { has: () => false }, has: p => raster.has(p[0], p[1]) || iPoly(p) };
    }
    // 2) skraffering: sneda streck som har minst tre parallella grannar på jämnt avstånd (≤ 10 pt)
    const obl = []; for (const e of pg.ents) { if (e.t !== 'line' && e.t !== 'pline') continue; const P = e.t === 'line' ? [e.a, e.b] : e.pts;
      for (let i = 1; i < P.length; i++) { const a = P[i - 1], b = P[i]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 2 || L > 120) continue;
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]); const m = ((ang % Math.PI) + Math.PI) % Math.PI; if (Math.abs(m - Math.PI / 2) < 0.12 || m < 0.12 || m > Math.PI - 0.12) continue;
        obl.push({ a, b, m, L, c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }); } }
    const OG = new Grid(12); obl.forEach((o, i) => OG.addSeg(i, o.a, o.b));
    const hat = [];
    obl.forEach((o, i) => { const nx = -Math.sin(o.m), ny = Math.cos(o.m); const offs = [];
      for (const j of OG.near(o.c, 12)) { if (j === i) continue; const q = obl[j]; if (Math.abs(q.m - o.m) > 0.03 && Math.abs(Math.abs(q.m - o.m) - Math.PI) > 0.03) continue;
        const d = (q.c[0] - o.c[0]) * nx + (q.c[1] - o.c[1]) * ny; const along = Math.abs((q.c[0] - o.c[0]) * -ny + (q.c[1] - o.c[1]) * nx);
        if (Math.abs(d) > 0.6 && Math.abs(d) < 10 && along < Math.max(o.L, q.L)) offs.push(Math.abs(d)); }
      if (offs.length >= 3) { offs.sort((x, y) => x - y); const sp = offs[0]; if (offs.filter(d => Math.abs(d / sp - Math.round(d / sp)) < 0.15).length >= 3) hat.push({ o, sp }); } });
    for (const { o, sp } of hat) { const r = Math.max(C, sp * 0.75); const n = Math.ceil(o.L / C);
      for (let t = 0; t <= n; t++) { const x = o.a[0] + (o.b[0] - o.a[0]) * t / n, y = o.a[1] + (o.b[1] - o.a[1]) * t / n;
        for (let dx = -r; dx <= r; dx += C) for (let dy = -r; dy <= r; dy += C) cells.add(key(x + dx, y + dy)); } }
    const lineKey = new Set(hat.map(h => h.o.a[0].toFixed(2) + ',' + h.o.a[1].toFixed(2) + ',' + h.o.b[0].toFixed(2) + ',' + h.o.b[1].toFixed(2)));
    return { n: polys.length + hat.length, polys: polys.length, hatchLines: hat.length,
      lines: { has: x => lineKey.has(x.a[0].toFixed(2) + ',' + x.a[1].toFixed(2) + ',' + x.b[0].toFixed(2) + ',' + x.b[1].toFixed(2)) },
      has: p => cells.has(key(p[0], p[1])) || polys.some(q => p[0] >= q.bb[0] && p[0] <= q.bb[2] && p[1] >= q.bb[1] && p[1] <= q.bb[3] && inPoly(p, q.P)) };
  }
  // Rördelar ur rörets egen geometri: streckade linjer fogas först (som i mätningen), sedan räknas varje ände
  // som böj (möter en annan ände i vinkel), T-rör (möter mitten av ett annat rör) eller fri ände (anslutning).
  function fittings(segs, gapPt) {
    const groups = new Map();
    for (const [a, b] of segs) { let ang = Math.atan2(b[1] - a[1], b[0] - a[0]); if (ang < 0) ang += Math.PI; if (ang >= Math.PI - 1e-9) ang -= Math.PI;
      const ux = Math.cos(ang), uy = Math.sin(ang); const off = -uy * a[0] + ux * a[1]; const key = Math.round(ang * 360 / Math.PI) + ':' + Math.round(off / 0.3);
      const t0 = ux * a[0] + uy * a[1], t1 = ux * b[0] + uy * b[1]; let g = groups.get(key); if (!g) groups.set(key, g = { ux, uy, off, iv: [] }); g.iv.push([Math.min(t0, t1), Math.max(t0, t1)]); }
    const P = []; // sammanhängande raka bitar
    for (const g of groups.values()) { g.iv.sort((x, y) => x[0] - y[0]); let [s0, e0] = g.iv[0]; const push = () => { if (e0 - s0 >= 1.5) { const pt = t => [g.ux * t - g.uy * g.off, g.uy * t + g.ux * g.off]; P.push({ a: pt(s0), b: pt(e0), u: [g.ux, g.uy] }); } };
      for (let i = 1; i < g.iv.length; i++) { const [s1, e1] = g.iv[i]; if (s1 - e0 <= gapPt) e0 = Math.max(e0, e1); else { push(); s0 = s1; e0 = e1; } } push(); }
    const tol = Math.max(1.5, Math.min(6, gapPt * 1.1)); const Gd = new Grid(8); P.forEach((p, i) => Gd.addSeg(i, p.a, p.b));
    const bends = new Set(), tees = new Set(); let end = 0; const pts = []; const kk = e => Math.round(e[0] / 3) + ',' + Math.round(e[1] / 3);
    P.forEach((p, i) => { for (const e of [p.a, p.b]) { let touchEnd = null, touchMid = null;
      for (const j of Gd.near(e, tol)) { if (j === i) continue; const q = P[j]; const cos = Math.abs(p.u[0] * q.u[0] + p.u[1] * q.u[1]); const de = Math.min(Math.hypot(q.a[0] - e[0], q.a[1] - e[1]), Math.hypot(q.b[0] - e[0], q.b[1] - e[1]));
        if (de <= tol) { if (cos < 0.94) touchEnd = q; else touchEnd = touchEnd || 'rak'; continue; }
        const [d] = distPtSeg(e, q.a, q.b); if (d <= tol && cos < 0.7) touchMid = q; }   // avgrening: vinkelrätt mot huvudröret
      if (touchMid) { if (!tees.has(kk(e))) pts.push(['t', e]); tees.add(kk(e)); } else if (touchEnd && touchEnd !== 'rak') { if (!bends.has(kk(e))) pts.push(['b', e]); bends.add(kk(e)); } else if (!touchEnd) { end++; pts.push(['e', e]); } } });
    return { bojar: bends.size, t: tees.size, andar: end, pts };
  }
  function measure(segs, gapPt) {
    const groups = new Map();
    for (const [a, b] of segs) {
      let ang = Math.atan2(b[1] - a[1], b[0] - a[0]); if (ang < 0) ang += Math.PI; if (ang >= Math.PI - 1e-9) ang -= Math.PI;
      const ux = Math.cos(ang), uy = Math.sin(ang); const off = -uy * a[0] + ux * a[1];
      const key = Math.round(ang * 360 / Math.PI) + ':' + Math.round(off / 0.3);
      const t0 = ux * a[0] + uy * a[1], t1 = ux * b[0] + uy * b[1];
      let g = groups.get(key); if (!g) groups.set(key, g = []); g.push([Math.min(t0, t1), Math.max(t0, t1)]);
    }
    let tot = 0;
    for (const g of groups.values()) { g.sort((x, y) => x[0] - y[0]); let [s0, e0] = g[0];
      for (let i = 1; i < g.length; i++) { const [s1, e1] = g[i]; if (s1 - e0 <= gapPt) e0 = Math.max(e0, e1); else { tot += e0 - s0; s0 = s1; e0 = e1; } }
      tot += e0 - s0; }
    return tot;
  }
  const dxfLayer = r => ('MÄNGD_' + r.category + '_' + (r.state === 'granska' && r.key.startsWith('EJ_NAMNGIVEN') ? 'EJ_NAMNGIVEN_' + (r.sys || '') : r.display)).replace(/[<>\/\\":;?*=`,|]/g, '_');

  /* Mängdningen som DXF-entiteter på egna lager, och mängdtabellen till höger om bladet. Läggs till bladets
     egna entiteter, så toDxf skriver allt i samma skala och samma fil. */
  function dxfOverlay(pg, res) {
    const ents = [], texts = [];
    const lw = 1.42; // 0,5 mm
    for (const r of res.rows) {
      const segs = res.runs.get(r.key) || [];
      for (const [a, b] of segs) ents.push({ t: 'line', a, b, layer: r.layer, c: r.color, lw });
      if (r.state !== 'granska' || r.key.startsWith('EJ_')) {
        // längden utskriven vid rörets längsta sträcka
        let best = null, bl = -1; for (const [a, b] of segs) { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > bl) { bl = l; best = [a, b]; } }
        if (best && !r.key.startsWith('EJ_')) texts.push({ str: `${r.display}  ${r.m.toFixed(1)} m`, x: (best[0][0] + best[1][0]) / 2 + 1.5, y: (best[0][1] + best[1][1]) / 2 + 1.5, size: 3, rot: 0, layer: r.layer });
      }
    }
    const [vx0, vy0, vx1, vy1] = pg.view; let y = vy1 - 20; const x = vx1 + 20; const h = 5;
    texts.push({ str: 'MÄNGDNING (ur ritningen) – skala 1:' + (Math.round(res.scale * 10) / 10), x, y, size: h * 1.3, rot: 0, layer: 'MÄNGD_TABELL' }); y -= h * 2.4;
    for (const c of res.categories) { texts.push({ str: `${c.category}: ${c.m.toFixed(1)} m${c.granska_m ? `  (+ ${c.granska_m.toFixed(1)} m att granska)` : ''}`, x, y, size: h, rot: 0, layer: 'MÄNGD_TABELL' }); y -= h * 1.6; }
    y -= h; for (const r of res.rows) { texts.push({ str: `${r.category.padEnd(12)} ${r.display}   ${r.m.toFixed(1)} m${r.state === 'granska' ? '  GRANSKA' : ''}`, x, y, size: h * 0.85, rot: 0, layer: 'MÄNGD_TABELL' }); y -= h * 1.4; }
    return { ...pg, ents: pg.ents.concat(ents), texts: pg.texts.concat(texts) };
  }

  const api = { mark, dxfOverlay, labels, layerInfo, category, COLORS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PIPEMARK = api;
})(typeof self !== 'undefined' ? self : this);
