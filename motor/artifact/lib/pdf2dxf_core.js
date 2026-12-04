/* pdf2dxf_core.js — vektor-PDF -> DXF (R2010) i verklig skala.
   Delas av webbläsaren (Dahl-portalen) och Node (batch). Kräver pdf.js 3.11.x.
   - Geometri: linjer, polylinjer, bezier (plattas) och cirklar, fyllnader som SOLID-hatch
   - Lager: originalets CAD-lager från PDF:ens OCG (AutoCAD-plott), annars färg-lager
   - Text: TEXT-entiteter med position, höjd och rotation
   - Skala: läses ur titelblocket (1:50, 1:100 ...) eller anges manuellt
   - Klipp: rektangulära klipp (viewports) respekteras
*/
(function (root) {
  const PT2MM = 25.4 / 72;

  function mul(m, n) { // pdf.js-ordning: Util.transform(m,n)
    return [m[0]*n[0]+m[2]*n[1], m[1]*n[0]+m[3]*n[1], m[0]*n[2]+m[2]*n[3], m[1]*n[2]+m[3]*n[3],
            m[0]*n[4]+m[2]*n[5]+m[4], m[1]*n[4]+m[3]*n[5]+m[5]];
  }
  const ap = (m, x, y) => [m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]];
  const mscale = m => Math.sqrt(Math.abs(m[0]*m[3] - m[1]*m[2]));
  const rgbOf = a => a == null ? [0,0,0] : (typeof a === 'string'
      ? [parseInt(a.slice(1,3),16), parseInt(a.slice(3,5),16), parseInt(a.slice(5,7),16)]
      : [a[0]|0, a[1]|0, a[2]|0]);

  // --- Skala ur text -------------------------------------------------------
  function detectScale(textItems, pageW, pageH) {
    // Föredra "1:N" i nedre högra kvadranten (titelblock), annars vanligaste.
    const cand = [];
    for (const t of textItems) {
      const m = /(?:^|[^\d.,])1\s*:\s*(\d{1,4})(?![\d])/.exec(' ' + t.str);
      if (!m) continue;
      const n = +m[1];
      if (![1,2,5,10,20,25,40,50,100,200,250,400,500,1000,2000].includes(n)) continue;
      const inTB = t.x > pageW * 0.6 && t.y < pageH * 0.4; // pdf-y uppåt
      const skala = /skala|scale/i.test(t.str);
      cand.push({ n, w: (inTB ? 3 : 1) + (skala ? 2 : 0), str: t.str });
    }
    if (!cand.length) return { scale: null, source: 'hittades ej', all: [] };
    const score = {};
    for (const c of cand) score[c.n] = (score[c.n] || 0) + c.w;
    const best = +Object.entries(score).sort((a, b) => b[1] - a[1])[0][0];
    return { scale: best, source: 'titelblock/text', all: [...new Set(cand.map(c => c.n))] };
  }

  // --- Bezier & klipp --------------------------------------------------------
  function flatBez(p0, p1, p2, p3, out, tolPt) {
    const d = Math.hypot(p1[0]-p0[0], p1[1]-p0[1]) + Math.hypot(p2[0]-p1[0], p2[1]-p1[1]) + Math.hypot(p3[0]-p2[0], p3[1]-p2[1]);
    const n = Math.max(2, Math.min(64, Math.ceil(Math.sqrt(d / tolPt))));
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      out.push([u*u*u*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t*t*t*p3[0],
                u*u*u*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t*t*t*p3[1]]);
    }
  }
  function clipSeg(a, b, c) { // Liang–Barsky mot rektangel c=[x0,y0,x1,y1]
    let t0 = 0, t1 = 1; const dx = b[0]-a[0], dy = b[1]-a[1];
    const P = [-dx, dx, -dy, dy], Q = [a[0]-c[0], c[2]-a[0], a[1]-c[1], c[3]-a[1]];
    for (let i = 0; i < 4; i++) {
      if (P[i] === 0) { if (Q[i] < 0) return null; continue; }
      const r = Q[i] / P[i];
      if (P[i] < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
    return [[a[0]+t0*dx, a[1]+t0*dy], [a[0]+t1*dx, a[1]+t1*dy]];
  }
  function clipPoly(pts, c) { // returnerar lista av delpolylinjer
    if (!c) return [pts];
    const res = []; let cur = null;
    for (let i = 1; i < pts.length; i++) {
      const s = clipSeg(pts[i-1], pts[i], c);
      if (!s) { if (cur) { res.push(cur); cur = null; } continue; }
      if (!cur) cur = [s[0], s[1]];
      else {
        const last = cur[cur.length-1];
        if (Math.abs(last[0]-s[0][0]) < 1e-6 && Math.abs(last[1]-s[0][1]) < 1e-6) cur.push(s[1]);
        else { res.push(cur); cur = [s[0], s[1]]; }
      }
      if (s[1][0] !== pts[i][0] || s[1][1] !== pts[i][1]) { res.push(cur); cur = null; }
    }
    if (cur) res.push(cur);
    return res;
  }
  function bboxOf(pts) {
    let a = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of pts) { if (p[0] < a[0]) a[0] = p[0]; if (p[1] < a[1]) a[1] = p[1]; if (p[0] > a[2]) a[2] = p[0]; if (p[1] > a[3]) a[3] = p[1]; }
    return a;
  }
  const isectBox = (a, b) => !b ? a : [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

  // Känn igen cirkel byggd av 4 beziers
  function asCircle(sub) {
    if (sub.segs.length !== 4 || !sub.segs.every(s => s.t === 'c') || !sub.closed) return null;
    const pts = sub.segs.map(s => s.p[2]);
    const cx = pts.reduce((s, p) => s + p[0], 0) / 4, cy = pts.reduce((s, p) => s + p[1], 0) / 4;
    const r = pts.map(p => Math.hypot(p[0]-cx, p[1]-cy));
    const rm = (r[0]+r[1]+r[2]+r[3]) / 4;
    if (rm <= 0 || r.some(x => Math.abs(x - rm) / rm > 0.02)) return null;
    // kontrollpunkt mitt på bågen
    const s = sub.segs[0], p0 = sub.start, p1 = s.p[0], p2 = s.p[1], p3 = s.p[2];
    const mx = 0.125*p0[0] + 0.375*p1[0] + 0.375*p2[0] + 0.125*p3[0], my = 0.125*p0[1] + 0.375*p1[1] + 0.375*p2[1] + 0.125*p3[1];
    if (Math.abs(Math.hypot(mx-cx, my-cy) - rm) / rm > 0.02) return null;
    return { cx, cy, r: rm };
  }

  // --- Huvud: läs en PDF-sida till neutral entitetslista ----------------------
  async function extractPage(pdfjs, doc, pageNo, opts = {}) {
    const page = await doc.getPage(pageNo);
    const OPS = pdfjs.OPS;
    const [vx0, vy0, vx1, vy1] = page.view;
    const ocNames = {};
    try {
      const occ = await doc.getOptionalContentConfig();
      const gs = occ.getGroups ? occ.getGroups() : null;
      if (gs) for (const id of Object.keys(gs)) ocNames[id] = gs[id].name;
      else for (const [id, g] of occ) ocNames[id] = g.name;
    } catch (e) { /* ingen OCG */ }

    const ol = await page.getOperatorList();
    const ents = []; const images = []; const tol = opts.flatTolPt || 0.15;
    let st = { m: [1,0,0,1,0,0], lw: 1, sc: [0,0,0], fc: [0,0,0], dash: null, clip: null };
    const stack = []; const ocStack = [];
    const txtLay = []; let path = null, pendingClip = false; const PS = { cur: null, pt: [0, 0] };
    const layerNow = () => { for (let i = ocStack.length - 1; i >= 0; i--) if (ocStack[i]) return ocStack[i]; return null; };

    function buildSubs(ops, coords) {
      const subs = []; let cur = PS.cur, j = 0, pt = PS.pt, start = pt;
      const ens = () => { if (!cur) { cur = { start: pt, segs: [], closed: false }; subs.push(cur); } };
      for (const op of ops) {
        if (op === OPS.moveTo) { pt = ap(st.m, coords[j], coords[j+1]); j += 2; start = pt; cur = { start: pt, segs: [], closed: false }; subs.push(cur); }
        else if (op === OPS.lineTo) { const p = ap(st.m, coords[j], coords[j+1]); j += 2; if (!cur) { cur = { start: pt, segs: [], closed: false }; subs.push(cur); } cur.segs.push({ t: 'l', p: [p] }); pt = p; }
        else if (op === OPS.curveTo) { const a = ap(st.m, coords[j], coords[j+1]), b = ap(st.m, coords[j+2], coords[j+3]), c = ap(st.m, coords[j+4], coords[j+5]); j += 6; ens(); cur.segs.push({ t: 'c', p: [a, b, c] }); pt = c; }
        else if (op === OPS.curveTo2) { const b = ap(st.m, coords[j], coords[j+1]), c = ap(st.m, coords[j+2], coords[j+3]); j += 4; ens(); cur.segs.push({ t: 'c', p: [pt, b, c] }); pt = c; }
        else if (op === OPS.curveTo3) { const a = ap(st.m, coords[j], coords[j+1]), c = ap(st.m, coords[j+2], coords[j+3]); j += 4; ens(); cur.segs.push({ t: 'c', p: [a, c, c] }); pt = c; }
        else if (op === OPS.closePath) { if (cur) { cur.closed = true; pt = cur.start; } }
        else if (op === OPS.rectangle) {
          const x = coords[j], y = coords[j+1], w = coords[j+2], h = coords[j+3]; j += 4;
          const p0 = ap(st.m, x, y), p1 = ap(st.m, x+w, y), p2 = ap(st.m, x+w, y+h), p3 = ap(st.m, x, y+h);
          cur = { start: p0, segs: [{ t: 'l', p: [p1] }, { t: 'l', p: [p2] }, { t: 'l', p: [p3] }], closed: true, rect: true }; subs.push(cur); pt = p0;
        }
      }
      PS.cur = cur; PS.pt = pt;
      return subs;
    }
    function flatten(sub) {
      const pts = [sub.start]; let pt = sub.start;
      for (const s of sub.segs) { if (s.t === 'l') { pts.push(s.p[0]); pt = s.p[0]; } else { flatBez(pt, s.p[0], s.p[1], s.p[2], pts, tol); pt = s.p[2]; } }
      if (sub.closed && (pts.length < 2 || pts[0][0] !== pt[0] || pts[0][1] !== pt[1])) pts.push(sub.start);
      return pts;
    }
    function emit(kind) {
      if (!path) return;
      const subs = path; path = null; PS.cur = null;
      const layer = layerNow();
      const lw = st.lw * mscale(st.m); // i pt på papperet
      const stroke = kind.includes('S'), fill = kind.includes('F');
      for (const sub of subs) {
        if (!sub.segs.length) continue;
        const pts = flatten(sub);
        const bb = bboxOf(pts);
        if (st.clip && (bb[2] < st.clip[0] || bb[0] > st.clip[2] || bb[3] < st.clip[1] || bb[1] > st.clip[3])) continue;
        if (fill) {
          const white = st.fc[0] > 245 && st.fc[1] > 245 && st.fc[2] > 245;
          const tiny = (bb[2]-bb[0]) < 0.01 && (bb[3]-bb[1]) < 0.01;
          if (!white && !tiny && pts.length >= 3) ents.push({ t: 'fill', pts, c: st.fc, layer });
        }
        if (stroke) {
          const circ = asCircle(sub);
          const inside = !st.clip || (bb[0] >= st.clip[0] && bb[1] >= st.clip[1] && bb[2] <= st.clip[2] && bb[3] <= st.clip[3]);
          if (circ && inside) { ents.push({ t: 'circle', c0: [circ.cx, circ.cy], r: circ.r, c: st.sc, lw, layer, dash: st.dash }); continue; }
          for (const part of clipPoly(pts, st.clip)) {
            if (part.length < 2) continue;
            if (part.length === 2) ents.push({ t: 'line', a: part[0], b: part[1], c: st.sc, lw, layer, dash: st.dash });
            else ents.push({ t: 'pline', pts: part, closed: sub.closed && part === pts, c: st.sc, lw, layer, dash: st.dash });
          }
        }
      }
    }

    const F = ol.fnArray, A = ol.argsArray;
    for (let i = 0; i < F.length; i++) {
      const f = F[i], a = A[i];
      switch (f) {
        case OPS.save: stack.push({ ...st }); break;
        case OPS.restore: if (stack.length) st = stack.pop(); break;
        case OPS.transform: st.m = mul(st.m, a); break;
        case OPS.setLineWidth: st.lw = a[0]; break;
        case OPS.setDash: st.dash = (a[0] && a[0].length) ? a[0] : null; break;
        case OPS.setStrokeRGBColor: st.sc = rgbOf(a); break;
        case OPS.setFillRGBColor: st.fc = rgbOf(a); break;
        case OPS.setStrokeGray: st.sc = [a[0]*255, a[0]*255, a[0]*255]; break;
        case OPS.setFillGray: st.fc = [a[0]*255, a[0]*255, a[0]*255]; break;
        case OPS.beginMarkedContentProps:
          ocStack.push(a && a[0] === 'OC' && a[1] && a[1].id ? (ocNames[a[1].id] || null) : null); break;
        case OPS.beginMarkedContent: ocStack.push(null); break;
        case OPS.endMarkedContent: ocStack.pop(); break;
        case OPS.constructPath: { const subs = buildSubs(a[0], a[1]); path = path ? path.concat(subs) : subs; break; }
        case OPS.clip: case OPS.eoClip: pendingClip = true; break;
        case OPS.stroke: emit('S'); break;
        case OPS.closeStroke: if (path) path.forEach(s => s.closed = true); emit('S'); break;
        case OPS.fill: case OPS.eoFill: emit('F'); break;
        case OPS.fillStroke: case OPS.eoFillStroke: emit('FS'); break;
        case OPS.closeFillStroke: case OPS.closeEOFillStroke: if (path) path.forEach(s => s.closed = true); emit('FS'); break;
        case OPS.endPath:
          if (pendingClip && path) {
            const allPts = []; path.forEach(s => flatten(s).forEach(p => allPts.push(p)));
            st.clip = isectBox(bboxOf(allPts), st.clip);
          }
          pendingClip = false; path = null; PS.cur = null; break;
        case OPS.beginText: st.tm = [1,0,0,1,0,0]; st.tl = [1,0,0,1,0,0]; break;
        case OPS.setTextMatrix: st.tm = a.slice(0, 6); st.tl = st.tm; break;
        case OPS.moveText: case OPS.setLeadingMoveText: st.tl = mul(st.tl || [1,0,0,1,0,0], [1,0,0,1,a[0],a[1]]); st.tm = st.tl; break;
        case OPS.showText: case OPS.showSpacedText: { const tm = st.tm || [1,0,0,1,0,0]; const o = ap(st.m, tm[4], tm[5]);
          const L = layerNow(); if (L) txtLay.push([o[0], o[1], L]); break; }
        case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: {
          const c = [ap(st.m, 0, 0), ap(st.m, 1, 0), ap(st.m, 1, 1), ap(st.m, 0, 1)];
          const bb = bboxOf(c);
          const area = (bb[2]-bb[0]) * (bb[3]-bb[1]);
          images.push({ bb, frac: area / ((vx1-vx0) * (vy1-vy0)) });
          break;
        }
      }
    }

    // Text (med lager via marked content)
    const tc = await page.getTextContent({ includeMarkedContent: true });
    const texts = []; const tOc = [];
    for (const it of tc.items) {
      if (it.type === 'beginMarkedContentProps' || it.type === 'beginMarkedContent') { tOc.push(it.tag === 'OC' && it.id ? (ocNames[it.id] || null) : null); continue; }
      if (it.type === 'endMarkedContent') { tOc.pop(); continue; }
      if (!it.str || !it.str.trim()) continue;
      const m = it.transform; const size = Math.hypot(m[2], m[3]);
      let lay = null, bd = 4; for (const q of txtLay) { const d = Math.abs(q[0] - m[4]) + Math.abs(q[1] - m[5]); if (d < bd) { bd = d; lay = q[2]; if (d < 0.01) break; } }
      texts.push({ str: it.str, x: m[4], y: m[5], size, rot: Math.atan2(m[1], m[0]) * 180 / Math.PI, w: it.width, layer: lay });
    }

    // AutoCAD SHX-text: glyferna är geometri, texten ligger som dold kommentar (AutoCAD SHX Text)
    try {
      const anns = await page.getAnnotations();
      for (const a of anns) {
        const c = a.contentsObj && a.contentsObj.str; const ttl = a.titleObj && a.titleObj.str;
        if (!c || !c.trim() || !(ttl === 'AutoCAD SHX Text' || a.subtype === 'FreeText')) continue;
        const [x0, y0, x1, y1] = a.rect; const w = x1 - x0, h = y1 - y0; const str = c.replace(/\s*[\r\n]+\s*/g, ' ').trim();
        const vert = h > w * 1.4 && str.length > 1;
        const lines = Math.max(1, (c.match(/[\r\n]+/g) || []).length + 1);
        const size = (vert ? w : h) / lines / 1.0;
        texts.push({ str, x: vert ? x1 - size * 0.15 : x0, y: vert ? y0 : y0 + (h / lines) * 0.15 + (lines - 1) * (h / lines), size, rot: vert ? 90 : 0, w: vert ? h : w, layer: 'PDF_SHX_TEXT', shx: true });
      }
    } catch (e) { /* inga kommentarer */ }

    const scaleInfo = detectScale(texts.map(t => ({ str: t.str, x: t.x - vx0, y: t.y - vy0 })), vx1 - vx0, vy1 - vy0);
    const bars = detectScaleBar(texts);
    const rasterFrac = images.reduce((s, im) => s + Math.min(1, im.frac), 0);
    return {
      pageNo, view: page.view, rotate: page.rotate || 0, ents, texts, images,
      ocgCount: Object.keys(ocNames).length, scaleInfo, bars,
      kind: ents.length < 50 && texts.length < 5 && rasterFrac > 0.5 ? 'raster' : (rasterFrac > 0.5 ? 'blandad' : 'vektor'),
      paperMm: [(vx1 - vx0) * PT2MM, (vy1 - vy0) * PT2MM]
    };
  }

  // --- DXF-skrivare ---------------------------------------------------------
  const LWS = [0,5,9,13,15,18,20,25,30,35,40,50,53,60,70,80,90,100,106,120,140,158,200,211];
  const ACI = [[0,0,0,7],[255,0,0,1],[255,255,0,2],[0,255,0,3],[0,255,255,4],[0,0,255,5],[255,0,255,6],[128,128,128,8],[192,192,192,9]];
  function nearestAci(c) { let b = 7, bd = 1e9; for (const a of ACI) { const d = (a[0]-c[0])**2 + (a[1]-c[1])**2 + (a[2]-c[2])**2; if (d < bd) { bd = d; b = a[3]; } } return b; }
  function esc(s) { // DXF-säker text: icke-ASCII som \U+XXXX
    let o = ''; for (const ch of String(s)) { const cp = ch.codePointAt(0); o += cp < 32 ? ' ' : ch; } return o;
  }
  function layerName(raw, c) {
    if (raw) { const s = raw.replace(/\|/g, '$0$').replace(/[<>\/\\":;?*=`,]/g, '_').trim().slice(0, 240); return s || '0'; }
    return 'PDF_' + c.map(v => Math.round(v)).join('-');
  }
  const f = v => (Math.round(v * 1000) / 1000).toString();

  function toDxf(pages, opts = {}) {
    // pages: resultat från extractPage. Flera sidor läggs bredvid varandra i x.
    let handle = 0x200; const H = () => (handle++).toString(16).toUpperCase();
    const layers = new Map(); const out = [];
    const MS = '17';
    let xOff = 0; const stats = { lines: 0, plines: 0, circles: 0, fills: 0, texts: 0, layers: 0, perLayer: {} };
    for (const pg of pages) {
      const scale = (opts.scale || pg.scaleInfo.scale || 1);
      const k = PT2MM * scale; const [vx0, vy0, vx1, vy1] = pg.view;
      const rot = ((pg.rotate % 360) + 360) % 360;
      const W = vx1 - vx0, Hh = vy1 - vy0;
      const T = p => { let x = p[0] - vx0, y = p[1] - vy0;
        if (rot === 90) [x, y] = [y, W - x]; else if (rot === 180) [x, y] = [W - x, Hh - y]; else if (rot === 270) [x, y] = [Hh - y, x];
        return [xOff + x * k, y * k]; };
      const lay = (raw, c) => { const n = layerName(raw, c); if (!layers.has(n)) layers.set(n, { color: c, h: H() }); return n; };
      const common = (n, e) => { const L = lay(e.layer, e.c || [0,0,0]); const c = e.c || [0,0,0];
        const tc = (Math.round(c[0]) << 16) + (Math.round(c[1]) << 8) + Math.round(c[2]);
        const lwMm = (e.lw || 0) * 25.4 / 72 * 100; let lw = LWS[0]; for (const v of LWS) if (Math.abs(v - lwMm) < Math.abs(lw - lwMm)) lw = v;
        const pl = stats.perLayer[L] || (stats.perLayer[L] = { len_m: 0, n: 0, texts: 0 }); pl.n++;
        return ['0', n, '5', H(), '330', MS, '100', 'AcDbEntity', '8', esc(L), '62', String(nearestAci(c)), '420', String(tc), '370', String(e.t === 'text' ? -1 : lw)];
      };
      for (const e of pg.ents) {
        if (e.t === 'line') { const a = T(e.a), b = T(e.b);
          out.push(...common('LINE', e), '100', 'AcDbLine', '10', f(a[0]), '20', f(a[1]), '30', '0', '11', f(b[0]), '21', f(b[1]), '31', '0');
          stats.lines++; stats.perLayer[layerName(e.layer, e.c)].len_m += Math.hypot(b[0]-a[0], b[1]-a[1]) / 1000; }
        else if (e.t === 'pline') { const P = e.pts.map(T);
          let closed = e.closed; if (closed && P.length > 2) P.pop();
          out.push(...common('LWPOLYLINE', e), '100', 'AcDbPolyline', '90', String(P.length), '70', closed ? '1' : '0', '43', '0');
          let L = 0; P.forEach((p, i) => { out.push('10', f(p[0]), '20', f(p[1])); if (i) L += Math.hypot(p[0]-P[i-1][0], p[1]-P[i-1][1]); });
          if (closed) L += Math.hypot(P[0][0]-P[P.length-1][0], P[0][1]-P[P.length-1][1]);
          stats.plines++; stats.perLayer[layerName(e.layer, e.c)].len_m += L / 1000; }
        else if (e.t === 'circle') { const c = T(e.c0);
          out.push(...common('CIRCLE', e), '100', 'AcDbCircle', '10', f(c[0]), '20', f(c[1]), '30', '0', '40', f(e.r * k)); stats.circles++; }
        else if (e.t === 'fill' && opts.fills !== false) { const P = e.pts.map(T); if (P.length > 2 && P[0][0] === P[P.length-1][0] && P[0][1] === P[P.length-1][1]) P.pop(); if (P.length < 3) continue;
          out.push(...common('HATCH', e), '100', 'AcDbHatch', '10', '0', '20', '0', '30', '0', '210', '0', '220', '0', '230', '1', '2', 'SOLID', '70', '1', '71', '0', '91', '1',
            '92', '2', '72', '0', '73', '1', '93', String(P.length));
          P.forEach(p => out.push('10', f(p[0]), '20', f(p[1])));
          out.push('97', '0', '75', '0', '76', '1', '98', '0'); stats.fills++; }
      }
      for (const t of pg.texts) {
        const p = T([t.x, t.y]); const hgt = t.size * k * 0.7; if (hgt <= 0) continue;
        const e = { t: 'text', layer: t.layer, c: [0,0,0] };
        out.push(...common('TEXT', e), '100', 'AcDbText', '10', f(p[0]), '20', f(p[1]), '30', '0', '40', f(hgt), '1', esc(t.str), '50', f(t.rot + (rot ? -rot : 0)), '7', 'PDFTXT', '100', 'AcDbText');
        stats.texts++; stats.perLayer[layerName(t.layer, [0,0,0])].texts++;
      }
      xOff += (rot % 180 ? Hh : W) * k + 20000 * (scale / 100);
    }
    // lagertabell
    const L = [];
    for (const [n, v] of layers) L.push('0', 'LAYER', '5', v.h, '330', '1', '100', 'AcDbSymbolTableRecord', '100', 'AcDbLayerTableRecord', '2', esc(n), '70', '0', '62', String(nearestAci(v.color)), '6', 'Continuous', '370', '-3', '390', '13', '347', '21');
    stats.layers = layers.size;
    const body = out.join('\n') + (out.length ? '\n' : '');
    const lbody = L.join('\n') + (L.length ? '\n' : '');
    const dxf = DXF_TEMPLATE.replace('@@LAYERCOUNT@@', String(2 + layers.size)).replace('@@LAYERS@@\n', lbody)
      .replace('@@ENTITIES@@', body).replace('@@HANDSEED@@', handle.toString(16).toUpperCase());
    return { dxf: dxf.replace(/\n/g, '\r\n'), stats };
  }

  // --- Skalstock: siffror 0,1,2..5 (m) på samma baslinje, jämnt fördelade -------
  function detectScaleBar(texts) {
    const nums = texts.filter(t => /^\s*\d{1,3}\s*(m|meter)?\s*$/i.test(t.str) && Math.abs(t.rot) < 1).map(t => { const str = t.str.trim(), dg = (str.match(/^\d+/) || [''])[0]; const cw = (t.w || 0) / Math.max(1, str.length); return { v: parseInt(str), x: t.x + cw * dg.length / 2, y: t.y, s: t.size }; });
    const res = [];
    const used = new Set();
    for (const a of nums) {
      if (a.v !== 0 || used.has(a)) continue;
      const row = nums.filter(b => Math.abs(b.y - a.y) < a.s * 0.4 && Math.abs(b.s - a.s) < a.s * 0.4 && b.x >= a.x - 0.1 && b.x - a.x < a.s * 80).sort((p, q) => p.x - q.x);
      // ta en strikt växande följd
      const seq = []; for (const b of row) if (!seq.length || (b.v > seq[seq.length-1].v && b.x > seq[seq.length-1].x)) seq.push(b);
      if (seq.length < 3) continue;
      const n = seq.length, mx = seq.reduce((s, b) => s + b.v, 0) / n, my = seq.reduce((s, b) => s + b.x, 0) / n;
      let sxy = 0, sxx = 0; for (const b of seq) { sxy += (b.v - mx) * (b.x - my); sxx += (b.v - mx) ** 2; }
      const k = sxy / sxx; if (k <= 0) continue;
      const maxRes = Math.max(...seq.map(b => Math.abs(my + k * (b.v - mx) - b.x)));
      const span = k * (seq[n-1].v - seq[0].v);
      if (maxRes > span * 0.03) continue;
      // k = pt per enhet (meter): skala = 1000 mm / (k * PT2MM)
      res.push({ scale: 1000 / (k * PT2MM), n, span: seq[n-1].v, at: [a.x, a.y] });
      seq.forEach(b => used.add(b));
    }
    return res;
  }

  // --- Kalibrering mot objekt med känd längd (t.ex. radiator "22-212" = 1200 mm) ----
  function calibrateFromLabels(pg, re) {
    re = re || /\b(?:TPv4|C|K|V|P|PK|KV)?\s?(1[01]|2[012]|3[03])-(\d)(\d{2})\b/i;
    const labels = pg.texts.map(t => { const m = re.exec(t.str); return m ? { t, L: +m[3] * 100 } : null; }).filter(Boolean);
    if (labels.length < 3) return null;
    const segs = pg.ents.filter(e => e.t === 'line' || e.t === 'pline').map(e => { const pts = e.t === 'line' ? [e.a, e.b] : e.pts; const b = bboxOf(pts); return { b, len: Math.max(b[2]-b[0], b[3]-b[1]), cx: (b[0]+b[2])/2, cy: (b[1]+b[3])/2, layer: e.layer }; }).filter(s => s.len > 2);
    const per = [];
    for (const l of labels) {
      const R = l.t.size * 14, c = [];
      for (const s of segs) { if (Math.abs(s.cx - l.t.x) > R || Math.abs(s.cy - l.t.y) > R || s.len < l.t.size * 2) continue; c.push(l.L / (s.len * PT2MM)); }
      per.push(c);
    }
    const hist = {}; per.flat().forEach(r => { const k = Math.round(Math.log(r) * 40); hist[k] = (hist[k] || 0) + 1; });
    const ks = Object.entries(hist).sort((a, b) => b[1] - a[1]); if (!ks.length) return null;
    const mode = Math.exp(+ks[0][0] / 40);
    const picks = per.map(c => c.reduce((best, r) => Math.abs(Math.log(r / mode)) < Math.abs(Math.log(best / mode)) ? r : best, Infinity)).filter(r => isFinite(r) && Math.abs(Math.log(r / mode)) < 0.06).sort((a, b) => a - b);
    if (picks.length < 3 || picks.length < labels.length * 0.6) return null;
    const med = picks[picks.length >> 1];
    const q1 = picks[Math.floor(picks.length * 0.25)], q3 = picks[Math.floor(picks.length * 0.75)];
    return { scale: med, n: picks.length, of: labels.length, spread: (q3 - q1) / med };
  }

  // --- Välj skala: titelblock, skalstock, objektkalibrering ------------------
  function resolveScale(pg, cal) {
    const nom = pg.scaleInfo.scale, bar = pg.bars && pg.bars.length ? pg.bars[0].scale : null;
    const near = (a, b) => a && b && Math.abs(a / b - 1) < 0.04;
    const multi = pg.scaleInfo.all && pg.scaleInfo.all.length > 1;
    if (bar) {
      if (near(bar, nom)) return { scale: nom, source: 'Titelblock 1:' + nom + ', bekräftad av skalstock', ok: true, multi };
      if (cal && cal.spread < 0.02 && near(cal.scale, bar)) return { scale: Math.round(cal.scale * 10) / 10, source: 'Skalstock + ' + cal.n + ' radiatorlängder (titelblock säger ' + (nom ? '1:' + nom : '–') + ')', ok: true, warn: 'PDF:en är inte utskriven i titelblockets skala', multi };
      if (!nom) return { scale: Math.round(bar * 10) / 10, source: 'Skalstock (inget titelblock lästes)', ok: true, multi };
      return { scale: nom, source: 'Titelblock 1:' + nom + ' – skalstocken visar ca 1:' + Math.round(bar), ok: false, warn: 'Titelblock och skalstock motsäger varandra (t.ex. sektion/detalj i annan skala) – kontrollmät innan mängdning', multi };
    }
    if (cal && cal.spread < 0.02) {
      if (near(cal.scale, nom)) return { scale: nom, source: 'Titelblock 1:' + nom + ', bekräftad mot ' + cal.n + ' radiatorlängder', ok: true, multi };
      return { scale: Math.round(cal.scale * 10) / 10, source: 'Kalibrerad mot ' + cal.n + ' radiatorlängder (titelblock säger ' + (nom ? '1:' + nom : '–') + ')', ok: true, warn: 'PDF:en är förminskad/förstorad jämfört med titelblocket', multi };
    }
    if (nom) return { scale: nom, source: 'Titelblock 1:' + nom + ' (ej verifierad – kontrollmät)', ok: false, multi };
    return { scale: null, source: 'Skala saknas – kalibrera manuellt', ok: false, multi };
  }

  // --- Mängder ur vektorgeometri: längd per lager, streckade linjer sammanfogade ----
  function quantify(pg, scale, opts = {}) {
    const k = PT2MM * scale; const gapMm = (opts.gapPaperMm || 4) ; // max glapp på papperet (mm) för streckad linje
    const byLayer = {};
    const L = n => byLayer[n] || (byLayer[n] = { layer: n, raw: 0, segs: [], texts: 0, n: 0 });
    for (const e of pg.ents) {
      if (e.t !== 'line' && e.t !== 'pline') continue;
      const pts = e.t === 'line' ? [e.a, e.b] : e.pts; const o = L(layerName(e.layer, e.c)); o.n++;
      for (let i = 1; i < pts.length; i++) { const a = pts[i-1], b = pts[i]; const d = Math.hypot(b[0]-a[0], b[1]-a[1]); if (d < 1e-6) continue; o.raw += d; o.segs.push([a, b, d]); }
    }
    for (const t of pg.texts) L(layerName(t.layer, [0,0,0])).texts++;
    const out = [];
    for (const o of Object.values(byLayer)) {
      // gruppera kolinjära segment: riktning (0–180°, 0,5°) + vinkelrätt avstånd (0,3 pt)
      const groups = {};
      for (const [a, b, d] of o.segs) {
        let ang = Math.atan2(b[1]-a[1], b[0]-a[0]); if (ang < 0) ang += Math.PI; if (ang >= Math.PI - 1e-9) ang -= Math.PI;
        const ux = Math.cos(ang), uy = Math.sin(ang);
        const off = -uy * a[0] + ux * a[1];
        const key = Math.round(ang * 360 / Math.PI) + ':' + Math.round(off / 0.3);
        const t0 = ux * a[0] + uy * a[1], t1 = ux * b[0] + uy * b[1];
        (groups[key] || (groups[key] = [])).push([Math.min(t0, t1), Math.max(t0, t1)]);
      }
      let bridged = 0; const gapPt = gapMm / PT2MM;
      for (const g of Object.values(groups)) {
        g.sort((x, y) => x[0] - y[0]); let [s0, e0] = g[0];
        for (let i = 1; i < g.length; i++) { const [s1, e1] = g[i]; if (s1 - e0 <= gapPt) e0 = Math.max(e0, e1); else { bridged += e0 - s0; s0 = s1; e0 = e1; } }
        bridged += e0 - s0;
      }
      out.push({ layer: o.layer, n: o.n, texts: o.texts, raw_m: o.raw * k / 1000, bridged_m: bridged * k / 1000, dashed: o.raw > 0 && bridged / o.raw > 1.15 });
    }
    out.sort((a, b) => b.bridged_m - a.bridged_m);
    const texts = pg.texts.map(t => ({ s: t.str.trim(), x: (t.x - pg.view[0]) * k, y: (t.y - pg.view[1]) * k, layer: t.layer ? layerName(t.layer, [0,0,0]) : null }));
    return { layers: out, texts };
  }

  const api = { quantify, resolveScale, extractPage, toDxf, detectScale, detectScaleBar, calibrateFromLabels, PT2MM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PDF2DXF = api;
})(typeof window !== 'undefined' ? window : globalThis);
