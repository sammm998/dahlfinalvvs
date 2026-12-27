/* dxf_read.js – läser en DXF-ritning (ASCII) till samma sidmodell som PDF2DXF.extractPage ger,
   så att rörföljning, namngivning och mängd (PIPEMARK) går på konsultens egna CAD-filer.
   Modellrummet läses i verklig storlek: $INSUNITS ger enheten, block (INSERT) packas upp med
   flytt, skala och vridning, och lager/färg/linjetjocklek följer med. Sidmodellens koordinater
   är "papperspunkter" vid en nominell skala, så att mätningen ger exakt modellängd:
   mm = pt * PT2MM * skala. */
(function (root) {
  'use strict';
  const PT2MM = 25.4 / 72;
  const UNIT_MM = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 14: 100, 15: 10000 };
  const STD = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 400, 500, 1000, 2000];
  const ACI = { 1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255], 5: [0, 0, 255], 6: [255, 0, 255], 7: [0, 0, 0], 8: [128, 128, 128], 9: [192, 192, 192] };
  const aci = n => ACI[n] || (n >= 250 ? [Math.round((n - 250) * 51), Math.round((n - 250) * 51), Math.round((n - 250) * 51)] : [96, 96, 96]);

  function pairs(text) {
    const L = text.split(/\r?\n/); const out = [];
    for (let i = 0; i + 1 < L.length; i += 2) out.push([parseInt(L[i], 10), L[i + 1]]);
    return out;
  }
  // delar en sektion i entiteter: [{type, g:[[kod, värde], ...]}]
  function entities(P, i0, stop) {
    const ents = []; let cur = null;
    for (let i = i0; i < P.length; i++) {
      const [c, v] = P[i];
      if (c === 0) { if (stop.includes(v.trim())) return { ents: cur ? ents.concat(cur) : ents, next: i }; if (cur) ents.push(cur); cur = { type: v.trim(), g: [] }; }
      else if (cur) cur.g.push([c, v]);
    }
    if (cur) ents.push(cur); return { ents, next: P.length };
  }
  const num = (g, c, d = 0) => { for (const [k, v] of g) if (k === c) return parseFloat(v); return d; };
  const str = (g, c, d = '') => { for (const [k, v] of g) if (k === c) return v; return d; };
  function mtextPlain(s) {
    return s.replace(/\\[Pp]/g, '\n').replace(/\\[ACcFfHhQqTtWw][^;]*;/g, '').replace(/\\[LlOoKk]/g, '').replace(/\\S([^;]*);/g, (m, a) => a.replace(/[\^#\/]/g, '/'))
      .replace(/\\U\+([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/[{}]/g, '').replace(/\\\\/g, '\\');
  }
  const dxfText = s => s.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoO]/g, '')
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));

  function parse(text, opts = {}) {
    const P = pairs(text);
    let units = 4; const layers = {}; const blocks = {};
    let i = 0;
    while (i < P.length) {
      if (P[i][0] === 0 && P[i][1].trim() === 'SECTION' && P[i + 1] && P[i + 1][0] === 2) {
        const name = P[i + 1][1].trim(); i += 2;
        if (name === 'HEADER') {
          for (; i < P.length && !(P[i][0] === 0 && P[i][1].trim() === 'ENDSEC'); i++)
            if (P[i][0] === 9 && P[i][1].trim() === '$INSUNITS' && P[i + 1]) units = parseInt(P[i + 1][1], 10) || 0;
        } else if (name === 'TABLES') {
          const r = entities(P, i, ['ENDSEC']); i = r.next;
          for (const e of r.ents) if (e.type === 'LAYER') {
            const n = str(e.g, 2).trim(); const tc = num(e.g, 420, NaN); const ci = Math.abs(num(e.g, 62, 7));
            layers[n] = { c: isNaN(tc) ? aci(ci) : [(tc >> 16) & 255, (tc >> 8) & 255, tc & 255], lw: num(e.g, 370, -3), off: num(e.g, 62, 7) < 0 || (num(e.g, 70, 0) & 1) };
          }
        } else if (name === 'BLOCKS') {
          const r = entities(P, i, ['ENDSEC']); i = r.next; let cur = null;
          for (const e of r.ents) {
            if (e.type === 'BLOCK') cur = blocks[str(e.g, 2).trim()] = { base: [num(e.g, 10), num(e.g, 20)], ents: [] };
            else if (e.type === 'ENDBLK') cur = null;
            else if (cur) cur.ents.push(e);
          }
        } else if (name === 'ENTITIES') {
          const r = entities(P, i, ['ENDSEC']); i = r.next;
          var modelEnts = r.ents;
        } else { for (; i < P.length && !(P[i][0] === 0 && P[i][1].trim() === 'ENDSEC'); i++); }
      }
      i++;
    }
    const U = UNIT_MM[units] || 1;
    const outE = [], outT = []; const stats = { lines: 0, plines: 0, arcs: 0, circles: 0, texts: 0, inserts: 0, fills: 0, skipped: {} };
    // transform: [a,b,c,d,e,f] så att x' = a x + c y + e, y' = b x + d y + f (i mm)
    const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const scl = m => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const visEnts = (ents, M, inhLayer, depth) => {
      for (let k = 0; k < ents.length; k++) {
        const e = ents[k]; const g = e.g;
        let lay = str(g, 8, '0').trim(); if (lay === '0' && inhLayer) lay = inhLayer;
        const L = layers[lay] || { c: [0, 0, 0], lw: -3 };
        // PDF_r-g-b är vår egen PDF-export av streck utan CAD-lager: läs tillbaka som "inget lager" (pennan avgör)
        const layOut = /^PDF_\d+-\d+-\d+$/.test(lay) ? null : lay.replace(/\$0\$/g, '|'); // $0$ = bundet xref-lager (A-400|A-…)
        if (L.off && !opts.allLayers) continue;
        const ci = num(g, 62, 256), tc = num(g, 420, NaN);
        const c = !isNaN(tc) ? [(tc >> 16) & 255, (tc >> 8) & 255, tc & 255] : (ci === 256 || ci === 0 ? L.c : aci(ci));
        const lwv = num(g, 370, -1); const lwMm = lwv >= 0 ? lwv / 100 : (L.lw >= 0 ? L.lw / 100 : 0.25);
        const ocsFlip = num(g, 230, 1) < 0;
        const O = ocsFlip ? mul(M, [-1, 0, 0, 1, 0, 0]) : M;
        const base = { c, lw: lwMm, layer: layOut, dash: null };
        if (e.type === 'LINE') { outE.push({ t: 'line', a: ap(M, num(g, 10), num(g, 20)), b: ap(M, num(g, 11), num(g, 21)), ...base }); stats.lines++; }
        else if (e.type === 'LWPOLYLINE') {
          const pts = []; let last = null;
          for (const [kk, v] of g) { if (kk === 10) { last = [parseFloat(v), 0, 0]; pts.push(last); } else if (kk === 20 && last) last[1] = parseFloat(v); else if (kk === 42 && last) last[2] = parseFloat(v); }
          const closed = (num(g, 70, 0) & 1) === 1; const P2 = bulged(pts, closed).map(p => ap(O, p[0], p[1]));
          if (P2.length >= 2) { outE.push({ t: 'pline', pts: closed ? P2.concat([P2[0]]) : P2, closed, ...base }); stats.plines++; }
        } else if (e.type === 'POLYLINE') {
          const pts = []; let j = k + 1;
          for (; j < ents.length && ents[j].type === 'VERTEX'; j++) pts.push([num(ents[j].g, 10), num(ents[j].g, 20), num(ents[j].g, 42)]);
          if (j < ents.length && ents[j].type === 'SEQEND') j++;
          k = j - 1; const fl = num(g, 70, 0); if (fl & 16 || fl & 64) { stats.skipped.mesh = (stats.skipped.mesh || 0) + 1; continue; }
          const closed = (fl & 1) === 1; const P2 = bulged(pts, closed).map(p => ap(O, p[0], p[1]));
          if (P2.length >= 2) { outE.push({ t: 'pline', pts: closed ? P2.concat([P2[0]]) : P2, closed, ...base }); stats.plines++; }
        } else if (e.type === 'ARC') {
          const cx = num(g, 10), cy = num(g, 20), r = num(g, 40); let a0 = num(g, 50) * Math.PI / 180, a1 = num(g, 51) * Math.PI / 180; if (a1 <= a0) a1 += 2 * Math.PI;
          const n = Math.max(4, Math.ceil((a1 - a0) / (Math.PI / 18))); const pts = [];
          for (let s = 0; s <= n; s++) { const a = a0 + (a1 - a0) * s / n; pts.push(ap(O, cx + r * Math.cos(a), cy + r * Math.sin(a))); }
          outE.push({ t: 'pline', pts, closed: false, ...base }); stats.arcs++;
        } else if (e.type === 'CIRCLE') { outE.push({ t: 'circle', c0: ap(O, num(g, 10), num(g, 20)), r: num(g, 40) * scl(M), ...base }); stats.circles++; }
        else if (e.type === 'SPLINE') {
          const fit = [], ctl = []; let lf = null, lc = null;
          for (const [kk, v] of g) { if (kk === 11) { lf = [parseFloat(v), 0]; fit.push(lf); } else if (kk === 21 && lf) lf[1] = parseFloat(v); else if (kk === 10) { lc = [parseFloat(v), 0]; ctl.push(lc); } else if (kk === 20 && lc) lc[1] = parseFloat(v); }
          const pts = (fit.length >= 2 ? fit : ctl).map(p => ap(M, p[0], p[1])); if (pts.length >= 2) { outE.push({ t: 'pline', pts, closed: false, ...base }); stats.plines++; }
        } else if (e.type === 'TEXT' || e.type === 'ATTRIB' || e.type === 'MTEXT') {
          if (e.type === 'ATTRIB' && (num(g, 70, 0) & 1)) continue;
          const h = num(g, 40, 2.5) * scl(M); if (!(h > 0)) continue;
          let rot = num(g, 50, 0); if (e.type === 'MTEXT' && !g.some(x => x[0] === 50) && g.some(x => x[0] === 11)) rot = Math.atan2(num(g, 21), num(g, 11)) * 180 / Math.PI;
          const al = (num(g, 72, 0) || num(g, 73, 0)) && g.some(x => x[0] === 11) && e.type !== 'MTEXT';
          const p = al ? ap(O, num(g, 11), num(g, 21)) : ap(O, num(g, 10), num(g, 20));
          const rr = rot + Math.atan2(M[1], M[0]) * 180 / Math.PI;
          let s = e.type === 'MTEXT' ? mtextPlain(g.filter(x => x[0] === 3).map(x => x[1]).join('') + str(g, 1)) : dxfText(str(g, 1));
          const lines = s.split('\n').map(x => x.trim()); const ra = rr * Math.PI / 180;
          lines.forEach((ln, li) => { if (!ln) return; const dy = e.type === 'MTEXT' ? -(li + 1) * h * 1.67 + h * 0.67 : 0;
            const q = [p[0] - Math.sin(ra) * dy, p[1] + Math.cos(ra) * dy];
            let x = q[0]; const w = ln.length * h * 0.75;
            if (al) { const hj = num(g, 72, 0); if (hj === 1 || hj === 4) x -= w / 2 * Math.cos(ra); else if (hj === 2) x -= w * Math.cos(ra); }
            outT.push({ str: ln, x, y: q[1], hmm: h, rot: rr, wmm: w, layer: layOut }); stats.texts++; });
        } else if (e.type === 'INSERT') {
          const B = blocks[str(g, 2).trim()]; if (!B || depth > 8) continue;
          const sx = num(g, 41, 1), sy = num(g, 42, 1), a = num(g, 50, 0) * Math.PI / 180;
          const cols = Math.max(1, num(g, 70, 1)), rows = Math.max(1, num(g, 71, 1)), dc = num(g, 44, 0), dr = num(g, 45, 0);
          for (let ri = 0; ri < rows; ri++) for (let cj = 0; cj < cols; cj++) {
            const ox = cj * dc, oy = ri * dr;
            const T = [Math.cos(a) * sx, Math.sin(a) * sx, -Math.sin(a) * sy, Math.cos(a) * sy,
              num(g, 10) + Math.cos(a) * ox - Math.sin(a) * oy, num(g, 20) + Math.sin(a) * ox + Math.cos(a) * oy];
            const Mb = mul(O, mul(T, [1, 0, 0, 1, -B.base[0], -B.base[1]]));
            visEnts(B.ents, Mb, lay, depth + 1);
          }
          stats.inserts++;
        } else if (e.type === 'HATCH') {
          if (str(g, 2).trim() !== 'SOLID' && num(g, 70, 0) !== 1) { stats.skipped.HATCH = (stats.skipped.HATCH || 0) + 1; continue; }
          const pts = []; for (let q = 0; q < g.length; q++) if (g[q][0] === 10 && g[q + 1] && g[q + 1][0] === 20) pts.push(ap(O, parseFloat(g[q][1]), parseFloat(g[q + 1][1])));
          const P2 = pts.slice(1); if (P2.length >= 3) { outE.push({ t: 'fill', pts: P2.concat([P2[0]]), c, layer: layOut }); stats.fills++; }
        } else if (e.type !== 'VERTEX' && e.type !== 'SEQEND' && e.type !== 'ATTDEF') stats.skipped[e.type] = (stats.skipped[e.type] || 0) + 1;
      }
    };
    const I = [U, 0, 0, U, 0, 0];
    visEnts(modelEnts || [], I, null, 0);
    // nominell skala ur texthöjden: beteckningar är 2–3,5 mm på papper
    const hs = outT.map(t => t.hmm).sort((a, b) => a - b); const med = hs.length ? hs[hs.length >> 1] : 250;
    let S = opts.scale || STD.reduce((b, s) => Math.abs(Math.log(med / 2.5 / s)) < Math.abs(Math.log(med / 2.5 / b)) ? s : b, 100);
    const k = 1 / (PT2MM * S);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const T = p => { const q = [p[0] * k, p[1] * k]; if (q[0] < x0) x0 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[0] > x1) x1 = q[0]; if (q[1] > y1) y1 = q[1]; return q; };
    const ents = outE.map(e => {
      const lw = e.lw != null ? e.lw / PT2MM : 0.7; // 370 är papperstjocklek i 1/100 mm
      if (e.t === 'line') return { t: 'line', a: T(e.a), b: T(e.b), c: e.c, lw, layer: e.layer, dash: null };
      if (e.t === 'pline') return { t: 'pline', pts: e.pts.map(T), closed: e.closed, c: e.c, lw, layer: e.layer, dash: null };
      if (e.t === 'circle') return { t: 'circle', c0: T(e.c0), r: e.r * k, c: e.c, lw, layer: e.layer, dash: null };
      return { t: 'fill', pts: e.pts.map(T), c: e.c, layer: e.layer };
    });
    const texts = outT.map(t => { const q = T([t.x, t.y]); return { str: t.str, x: q[0], y: q[1], size: t.hmm * k / 0.7, rot: t.rot, w: t.wmm * k, layer: t.layer }; });
    if (!isFinite(x0)) { x0 = y0 = 0; x1 = y1 = 1; }
    const pad = 10; const view = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
    return {
      pageNo: 1, view, rotate: 0, ents, texts, images: [], ocgCount: Object.keys(layers).length,
      scaleInfo: { scale: S, source: 'DXF-modell' }, bars: [], kind: 'vektor', dxf: true,
      paperMm: [(view[2] - view[0]) * PT2MM, (view[3] - view[1]) * PT2MM],
      units: { insunits: units, mm: U }, layerTable: Object.keys(layers), stats
    };
  }
  // bågar i polylinjer (bulge = tan(θ/4))
  function bulged(pts, closed) {
    const out = []; const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i]; out.push([a[0], a[1]]);
      const b = pts[(i + 1) % n]; if (i === n - 1 && !closed) break;
      const bu = a[2] || 0; if (!bu) continue;
      const th = 4 * Math.atan(bu), d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!d) continue;
      const nx = -(b[1] - a[1]) / d, ny = (b[0] - a[0]) / d, off = d * (1 - bu * bu) / (4 * bu);
      const cx = (a[0] + b[0]) / 2 + nx * off, cy = (a[1] + b[1]) / 2 + ny * off;
      const R = Math.hypot(a[0] - cx, a[1] - cy), a0 = Math.atan2(a[1] - cy, a[0] - cx);
      const steps = Math.max(2, Math.ceil(Math.abs(th) / (Math.PI / 18)));
      for (let s = 1; s < steps; s++) { const t = a0 + th * s / steps; out.push([cx + R * Math.cos(t), cy + R * Math.sin(t)]); }
    }
    return out;
  }
  const api = { parse, PT2MM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DXFREAD = api;
})(typeof window !== 'undefined' ? window : globalThis);
