/* pdf_mark.js – markerad PDF: originalritningen med varje följt rör ritat i kategorifärg,
   beteckning + meter vid röret, och en mängdförteckning (legend + tabell) som extra sida efter bladet.
   Koordinaterna i PIPEMARK.runs är PDF-användarkoordinater, så de ritas direkt på originalsidan. */
(function (g) {
  const WIN = new Set('–—‘’“”•…€×±°²³µ·ÅÄÖåäöÉéÈèÜüØøÆæßÀàÁáÂâÊêËëÍíÎîÏïÓóÔôÕõÚúÛûÇçÑñ§©®«»¼½¾');
  const safe = s => String(s == null ? '' : s).split('').map(c => (c >= ' ' && c <= '~') || WIN.has(c) ? c : c === '→' ? '->' : c === 'Ø' ? 'Ø' : '?').join('');
  const fmt = (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toFixed(d).replace('.', ',');

  async function build(bytes, sheets, meta = {}) {
    const L = g.PDFLib; if (!L) throw new Error('pdf-lib saknas');
    const { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle } = L;
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const out = await PDFDocument.create();
    const font = await out.embedFont(StandardFonts.Helvetica), bold = await out.embedFont(StandardFonts.HelveticaBold);
    const col = c => rgb(c[0] / 255, c[1] / 255, c[2] / 255);
    const wanted = new Map(sheets.map(s => [s.page, s]));
    const pages = meta.onlyMarked ? sheets.map(s => s.page - 1) : src.getPageIndices();
    const copied = await out.copyPages(src, pages);
    const summary = [];
    for (let i = 0; i < copied.length; i++) {
      const page = out.addPage(copied[i]); const no = pages[i] + 1; const sh = wanted.get(no);
      if (!sh || !sh.mk) continue;
      const mk = sh.mk; const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const { width, height } = page.getSize(); const big = Math.max(width, height);
      const th = Math.max(1.4, big / 700), fs = Math.max(4.5, big / 260);
      // 1) rören – namngivna heldragna i kategorifärg, ej namngivna svart streckade
      for (const r of mk.rows) {
        const segs = mk.runs.get(r.key) || []; const un = r.key.startsWith('EJ_');
        if (!segs.length) continue;
        // en sökväg per beteckning (liten fil): y vänds eftersom drawSvgPath ritar i SVG-riktning
        let d = '', last = null; const f = v => v.toFixed(2);
        for (const [a, b] of segs) { if (!last || Math.abs(last[0] - a[0]) > 0.01 || Math.abs(last[1] - a[1]) > 0.01) d += 'M' + f(a[0]) + ' ' + f(-a[1]); d += 'L' + f(b[0]) + ' ' + f(-b[1]); last = b; }
        page.drawSvgPath(d, { x: 0, y: 0, borderWidth: un ? th * 0.7 : th, borderColor: un ? rgb(0, 0, 0) : col(r.color), borderOpacity: un ? 0.8 : 0.72, borderDashArray: un ? [th * 3, th * 2.4] : undefined, borderLineCap: LineCapStyle ? LineCapStyle.Round : undefined });
      }
      // 2) etikett vid längsta sträckan: beteckning + meter
      for (const r of mk.rows) {
        if (r.key.startsWith('EJ_')) continue; const segs = mk.runs.get(r.key) || [];
        let best = null, bl = -1; for (const [a, b] of segs) { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > bl) { bl = l; best = [a, b]; } }
        if (!best) continue; const t = safe(`${r.display}  ${fmt(r.m)} m`); const w = font.widthOfTextAtSize(t, fs);
        const x = (best[0][0] + best[1][0]) / 2, y = (best[0][1] + best[1][1]) / 2;
        const ang = degrees(rot); const pad = fs * 0.25;
        // bakgrundsruta roteras med texten så att den läses upprätt i visaren
        const rad = rot * Math.PI / 180, ca = Math.cos(rad), sa = Math.sin(rad);
        const ox = x + th * ca - th * 1.5 * sa, oy = y + th * sa + th * 1.5 * ca;
        page.drawRectangle({ x: ox - pad * ca + pad * sa, y: oy - pad * sa - pad * ca, width: w + 2 * pad, height: fs * 1.2 + pad, rotate: ang, color: rgb(1, 1, 1), opacity: 0.85, borderColor: col(r.color), borderWidth: th * 0.4 });
        page.drawText(t, { x: ox, y: oy, size: fs, font: bold, color: col(r.color), rotate: ang });
      }
      // 3) stämpel i hörnet på bladet
      const stamp = safe(`Rör markerade av Dahl mängdning · skala 1:${fmt(sh.scale, 0)} · ${mk.rows.filter(r => r.state === 'ok').length} beteckningar · se mängdförteckning nästa sida`);
      const sx = rot === 90 ? width - fs * 2 : rot === 180 ? width - fs * 2 : rot === 270 ? fs * 2 : fs * 2;
      const sy = rot === 90 ? fs * 2 : rot === 180 ? height - fs * 2 : rot === 270 ? height - fs * 2 : fs * 2;
      page.drawText(stamp, { x: sx, y: sy, size: fs * 1.1, font: bold, color: rgb(0.1, 0.1, 0.1), rotate: degrees(rot) });
      // 4) mängdförteckning som egen A4-liggande sida direkt efter bladet
      const n = legendPages(out, font, bold, rgb, col, sh, meta, out.getPageCount());
      summary.push({ sheet: sh.name, rows: mk.rows.length, tablePages: n });
    }
    out.setTitle(safe(meta.title || 'Markerad ritning – rörmängd')); out.setProducer('Dahl mängdning'); out.setCreator('Dahl mängdning');
    const data = await out.save();
    return { data, summary };
  }

  function legendPages(out, font, bold, rgb, col, sh, meta, insertAt) {
    const W = 842, H = 595, M = 36; const mk = sh.mk; let page, y, count = 0;
    const cols = [['Kategori', 0], ['Beteckning', 110], ['System', 260], ['DN', 330], ['Meter', 380], ['Etiketter', 440], ['Status', 500], ['CAD-lager', 570]];
    const head = () => {
      page = out.insertPage(insertAt + count, [W, H]); count++; y = H - M;
      page.drawText(safe(`Mängdförteckning – ${sh.name}`), { x: M, y, size: 15, font: bold }); y -= 18;
      page.drawText(safe(`${meta.project ? meta.project + ' · ' : ''}Skala 1:${fmt(sh.scale, 0)}${sh.scaleSource ? ' (' + sh.scaleSource + ')' : ''} · ${new Date().toISOString().slice(0, 10)}`).slice(0, 150), { x: M, y, size: 8.5, font, color: rgb(0.35, 0.35, 0.35) }); y -= 20;
      if (count === 1) {
        // legend per kategori med meter
        let x = M; for (const c of mk.categories) { const t = safe(`${c.category} ${fmt(c.m)} m${c.granska_m > 0.05 ? ' (+' + fmt(c.granska_m) + ' granska)' : ''}`); const w = font.widthOfTextAtSize(t, 9) + 26;
          if (x + w > W - M) { x = M; y -= 15; }
          page.drawRectangle({ x, y: y - 2, width: 16, height: 8, color: col((mk.rows.find(r => r.category === c.category) || {}).color || [100, 116, 139]) }); page.drawText(t, { x: x + 20, y: y - 1, size: 9, font }); x += w; }
        y -= 13; page.drawLine({ start: { x: M, y: y + 2 }, end: { x: M + 16, y: y + 2 }, thickness: 1.4, color: rgb(0, 0, 0), dashArray: [3, 2] }); page.drawText('Ej namngiven sträcka – når ingen beteckning, granskas manuellt', { x: M + 20, y: y - 1, size: 9, font }); y -= 20;
      }
      cols.forEach(([t, dx]) => page.drawText(t, { x: M + dx, y, size: 8.5, font: bold })); y -= 4;
      page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: rgb(0.6, 0.6, 0.6) }); y -= 11;
    };
    head();
    for (const r of mk.rows) {
      if (y < M + 20) head();
      const v = [r.category, r.display, r.sys || '', r.dn ?? '', fmt(r.m), r.labels, r.state === 'ok' ? 'Uppmätt' : 'Granska', r.layer];
      page.drawRectangle({ x: M - 10, y: y - 1, width: 6, height: 7, color: col(r.color) });
      v.forEach((t, k) => { let s = safe(t); const maxW = (k + 1 < cols.length ? cols[k + 1][1] - cols[k][1] : W - M - (M + cols[k][1])) - 6; const f = k === 1 ? bold : font;
        while (s.length > 2 && f.widthOfTextAtSize(s, 8) > maxW) s = s.slice(0, -2) + '…';
        page.drawText(s, { x: M + cols[k][1], y, size: 8, font: f, color: r.state === 'ok' ? rgb(0, 0, 0) : rgb(0.6, 0.3, 0) }); });
      y -= 11;
    }
    const tot = mk.rows.filter(r => r.state === 'ok').reduce((s, r) => s + r.m, 0), gr = mk.rows.filter(r => r.state !== 'ok').reduce((s, r) => s + r.m, 0);
    if (y < M + 30) head(); y -= 6;
    page.drawText(safe(`Summa uppmätt ${fmt(tot)} m · att granska ${fmt(gr)} m · ${mk.labels} beteckningar lästa, ${mk.placed} placerade${mk.unplaced && mk.unplaced.length ? ' · ej placerade: ' + mk.unplaced.slice(0, 8).join(', ') : ''}`).slice(0, 170), { x: M, y, size: 9, font: bold });
    return count;
  }

  g.PDFMARK = { build, safe };
})(typeof window !== 'undefined' ? window : globalThis);
