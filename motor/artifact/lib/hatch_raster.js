/* hatch_raster.js – skrafferade ytor läses ur den renderade sidan, inte ur vektorerna.

   Varför inte vektorerna: skrafferingen ritas i de här ritningarna som långa parallella linjer
   med en klippmask. Geometrin sträcker sig alltså långt utanför det som syns, och den gamla
   vektorgissningen fick därför antingen med sig öppen rumsyta eller missade hela band. Den
   renderade bilden visar exakt det som är skrafferat.

   Metoden, samma som verifierats mot Allöskolan W-50-1-A-0131:
   1. Bläck = mörka pixlar.
   2. Öppna bläcket med ett avlångt element i skrafferingens vinkel (45° eller 135°). Kvar blir
      bara långa tunna snedstreck – skrafferingen. Rör, väggar och text försvinner.
   3. Skrafferad yta = där sådana streck ligger tätt. Täthet mäts i en ruta om ca 40 pt.
   4. Putsa: slut hålen mellan strecken, ta bort små öar.

   Allt körs på typade fält med löpande min/max och integralbild, så en A1-sida vid 75 dpi
   (ca 4,4 Mpx) tar bråkdelen av en sekund. */
(function (root) {
  'use strict';

  const DPI = 75;              // räcker: ytan blir densamma som vid 150 dpi, en fjärdedel så många pixlar
  const INK = 205;             // gråvärde under detta räknas som bläck
  const TATHET = 0.055;        // andel streckpixlar i rutan som gör ytan skrafferad

  // ---- 1-D löpande min/max över fönster w, med monoton kö. O(n).
  function rullande(src, dst, n, w, max) {
    const q = new Int32Array(n); let h = 0, t = 0;
    const r = w >> 1;
    for (let i = 0; i < n + r; i++) {
      if (i < n) {
        const v = src[i];
        while (t > h && (max ? src[q[t - 1]] <= v : src[q[t - 1]] >= v)) t--;
        q[t++] = i;
      }
      const o = i - r;
      if (o >= 0) {
        while (q[h] < o - r) h++;
        dst[o] = src[q[h]];
      }
    }
  }

  // ---- erodera/dilatera längs en diagonal riktning (dx,dy = ±1)
  function diagonal(buf, W, H, langd, dy, max) {
    const ut = new Uint8Array(buf.length);
    const linje = new Uint8Array(Math.max(W, H) + 2);
    const res = new Uint8Array(linje.length);
    // Varje diagonal gås igenom en gång. Riktningen är (+1, dy), så en ruta saknar
    // föregångare när x = 0, eller när den ligger på den rad diagonalen kommer in från:
    // y = 0 när dy > 0, annars y = H−1. Vänsterkanten är alltid start, oavsett riktning;
    // hörnet räknas bara en gång.
    const kantY = dy > 0 ? 0 : H - 1;
    const starter = [];
    for (let x = 0; x < W; x++) starter.push([x, kantY]);
    for (let y = 0; y < H; y++) if (y !== kantY) starter.push([0, y]);
    for (const [sx, sy] of starter) {
      let x = sx, y = sy, n = 0;
      while (x >= 0 && x < W && y >= 0 && y < H) { linje[n++] = buf[y * W + x]; x++; y += dy; }
      if (n < 2) { if (n === 1) ut[sy * W + sx] = linje[0]; continue; }
      rullande(linje, res, n, langd, max);
      x = sx; y = sy;
      for (let i = 0; i < n; i++) { ut[y * W + x] = res[i]; x++; y += dy; }
    }
    return ut;
  }

  // ---- fyrkantig min/max, separabel
  function fyrkant(buf, W, H, w, max) {
    const a = new Uint8Array(buf.length), b = new Uint8Array(buf.length);
    const rad = new Uint8Array(W), radUt = new Uint8Array(W);
    for (let y = 0; y < H; y++) {
      rad.set(buf.subarray(y * W, y * W + W));
      rullande(rad, radUt, W, w, max);
      a.set(radUt, y * W);
    }
    const kol = new Uint8Array(H), kolUt = new Uint8Array(H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) kol[y] = a[y * W + x];
      rullande(kol, kolUt, H, w, max);
      for (let y = 0; y < H; y++) b[y * W + x] = kolUt[y];
    }
    return b;
  }

  // ---- ta bort öar mindre än minPx
  function rensaSma(mask, W, H, minPx) {
    const sedd = new Uint8Array(mask.length);
    const stack = new Int32Array(mask.length);
    const yta = new Int32Array(1024);
    for (let s = 0; s < mask.length; s++) {
      if (!mask[s] || sedd[s]) continue;
      let sp = 0, n = 0;
      stack[sp++] = s; sedd[s] = 1;
      const celler = [];
      while (sp) {
        const p = stack[--sp]; celler.push(p); n++;
        const x = p % W, y = (p / W) | 0;
        if (x > 0 && mask[p - 1] && !sedd[p - 1]) { sedd[p - 1] = 1; stack[sp++] = p - 1; }
        if (x < W - 1 && mask[p + 1] && !sedd[p + 1]) { sedd[p + 1] = 1; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - W] && !sedd[p - W]) { sedd[p - W] = 1; stack[sp++] = p - W; }
        if (y < H - 1 && mask[p + W] && !sedd[p + W]) { sedd[p + W] = 1; stack[sp++] = p + W; }
      }
      if (n < minPx) for (const p of celler) mask[p] = 0;
    }
    return yta;
  }

  /* Kärnan: bläckbild in, skrafferingsmask ut. Bruten ur fromPage så den går att prova
     utan webbläsare mot samma sidor som metoden verifierats på. */
  function fromInk(ink, W, H, dpi) {
    // Öppning i båda snedriktningarna; den som lämnar mest är skrafferingens vinkel.
    // Fönstret räknas i diagonalsteg, och varje steg är √2 pixlar, så önskad längd
    // (ca 0,26 tum) delas med √2 för att elementet ska bli lika långt som i provet.
    const langd = Math.max(3, Math.round(0.26 * dpi / Math.SQRT2) | 1);
    let bast = null;
    for (const dy of [-1, 1]) {
      const er = diagonal(ink, W, H, langd, dy, false);
      const op = diagonal(er, W, H, langd, dy, true);
      let n = 0; for (let i = 0; i < op.length; i++) if (op[i]) n++;
      if (!bast || n > bast.n) bast = { n, op, vinkel: dy < 0 ? 45 : 135 };
    }

    // täthet i ruta om ca 40 pt, via integralbild
    const ruta = Math.max(8, Math.round(0.55 * dpi));
    const sat = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let rad = 0;
      for (let x = 0; x < W; x++) {
        rad += bast.op[y * W + x] ? 1 : 0;
        sat[(y + 1) * (W + 1) + x + 1] = sat[y * (W + 1) + x + 1] + rad;
      }
    }
    const mask = new Uint8Array(W * H);
    const r = ruta >> 1;
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
        const sum = sat[y1 * (W + 1) + x1] - sat[y0 * (W + 1) + x1] - sat[y1 * (W + 1) + x0] + sat[y0 * (W + 1) + x0];
        mask[y * W + x] = sum > TATHET * (x1 - x0) * (y1 - y0) ? 255 : 0;
      }
    }

    // slut hålen mellan strecken, ta sedan bort fransar och små öar
    let m = fyrkant(mask, W, H, Math.max(3, (ruta >> 1) | 1), true);
    m = fyrkant(m, W, H, Math.max(3, (ruta >> 1) | 1), false);
    m = fyrkant(m, W, H, Math.max(3, Math.round(ruta / 3) | 1), false);
    m = fyrkant(m, W, H, Math.max(3, Math.round(ruta / 3) | 1), true);
    rensaSma(m, W, H, Math.round(Math.pow(0.12 * dpi, 2) * 25));

    let p = 0; for (let i = 0; i < m.length; i++) if (m[i]) p++;
    return { mask: m, vinkel: bast.vinkel, andel: p / m.length };
  }

  /* Räkna fram skrafferade ytor för en pdf.js-sida.
     Returnerar { has(x,y), andel, vinkel, w, h } där x,y är PDF-punkter. */
  async function fromPage(page, opt) {
    const dpi = (opt && opt.dpi) || DPI;
    const vp = page.getViewport({ scale: dpi / 72 });
    const W = Math.max(1, Math.round(vp.width)), H = Math.max(1, Math.round(vp.height));
    const cv = (typeof OffscreenCanvas !== 'undefined')
      ? new OffscreenCanvas(W, H)
      : Object.assign(document.createElement('canvas'), { width: W, height: H });
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const d = ctx.getImageData(0, 0, W, H).data;

    // bläck
    const ink = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < ink.length; i++, p += 4) {
      // grått enligt ögats vikter; genomskinligt räknas som vitt
      const a = d[p + 3];
      const g = a ? (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000 : 255;
      ink[i] = g < INK ? 255 : 0;
    }

    const { mask: m, vinkel, andel } = fromInk(ink, W, H, dpi);

    const has = (x, y) => {
      const v = vp.convertToViewportPoint(x, y);
      const px = v[0] | 0, py = v[1] | 0;
      if (px < 0 || py < 0 || px >= W || py >= H) return false;
      return m[py * W + px] !== 0;
    };
    return { has, mask: m, w: W, h: H, dpi, vinkel, andel };
  }

  root.HATCH = { fromPage, fromInk, DPI };
})(typeof window !== 'undefined' ? window : globalThis);
