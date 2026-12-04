/* kam_engine.js — årlig prisförhandling, samma räkneregler som Dahls arbetsbok
   ("Exempel på fil för att arbeta med en årlig prisförhandling", flikarna Varukorgsanalys och Justeringsvy).

   Per artikel:
   Kalkgr NY      = Nya priser, annars nuvarande kalkylgrupp
   Prisgrund NY   = Nya priser – men nuvarande om ≤ 0,01, om gruppen har månadspris eller om nytt pris saknas
   Stöttning      = Stöttningar: artikelnr, annars kalkylgrupp (nu: nuvarande, NY: nya), annars leverantörsnr
   Prisgrund inkl stöttning = prisgrund × (1 − stöttning) om stöttning < 1, annars prisgrund − stöttning (kr)
   Brutto NY      = kundunikt BP NY, annars Nya priser (samma undantag som prisgrunden)
   Rabatt nu      = rabattbrevet på 6, 4 eller 2 tecken av kalkylgruppen;  Rabatt NY = Justeringsvyn för Kalkgr NY
   Bonus          = scenario för anskaffning+område, anskaffning, artikel, 6/4/2 tecken av gruppen, annars Scenario 1
   F-netto        = kundunikt nettopris, annars (kundunikt BP eller brutto) × (1 − rabatt/100)
   Netnet         = F-netto × (1 − bonus);   BRV = (netnet − prisgrund inkl stöttning) / netnet
   Allt × antal sålda R12, för kundens varukorg och för riksare.
   VLOOKUP tar första träffen – det gör uppslagen här också. */
(function (root) {
  const num = x => { const v = +x; return isFinite(v) ? v : 0; };
  function prepare(D) {
    const st = new Map(); for (const s of D.st) { const k = String(s[0]).trim(); if (!st.has(k)) st.set(k, s); }
    const c = D.cols.reduce((o, k, i) => (o[k] = i, o), {});
    return { D, c, st, rab: D.rab, fv: D.fv, bon: D.bon, kbp: D.kbp, knet: D.knet, kgn: D.kgn, jv: D.jv };
  }
  const lk = (tab, code) => { code = code || ''; for (const n of [6, 4, 2]) { const k = code.slice(0, n); if (k in tab) return tab[k]; } return null; };
  function stott(M, keys, idx) { for (const k of keys) { if (k == null || k === '') continue; const s = M.st.get(String(k).trim()); if (s) return num(s[idx]); } return 0; }
  function bonus(M, t, K, A, code) {
    const g = M.bon[t].grp; let sc = null;
    for (const k of [String(K || '') + code.slice(0, 2), String(K || ''), A, code.slice(0, 6), code.slice(0, 4), code.slice(0, 2)]) if (k in g) { sc = g[k]; break; }
    return num((M.bon[t].scen[sc || 'Scenario 1'] || [0])[0]);
  }
  // rabNy: { kalkgr: procent } – ändrade värden; övrigt tas ur Justeringsvyn
  function calc(M, rabNy = {}, opt = {}) {
    const { D, c } = M; const n = D.arts.length;
    const out = { art: new Array(n), grp: new Map(), tot: { kund: z(), riks: z() } };
    for (let i = 0; i < n; i++) {
      const a = D.arts[i]; const A = a[c.artnr], C = a[c.kgNu] || '', K = a[c.anskaffn], I = a[c.levnr];
      const E = C ? (a[c.kgNy] || C) : '---';
      const mk = lk(M.fv, E) || '---'; const mp = mk === 'Månadspris';
      const Mn = num(a[c.pgNu]); const hasNp = a[c.kgNy] != null || a[c.pgNu] !== 0 || a[c.pgNy] != null;
      const N = (Mn <= 0.01 || mp || a[c.pgNy] == null || a[c.pgNy] <= 0.01) ? Mn : a[c.pgNy];
      const O = stott(M, [A, C, I], 4), P = stott(M, [A, E, I], 5);
      const Q = O < 1 ? Mn * (1 - O) : Mn - O, R = P < 1 ? N * (1 - P) : N - P;
      const S = num(a[c.bruttoNu]); const kb = M.kbp[A] || [0, 0]; const U = num(kb[0]), V = num(kb[1]);
      const T = V > 0 ? V : ((S <= 0.01 || mp || a[c.bruttoNy] == null || a[c.bruttoNy] <= 0.01) ? S : a[c.bruttoNy]);
      const W = num(lk(M.rab, C) || 0);
      const X = E in rabNy ? num(rabNy[E]) : num(M.jv[E] ? M.jv[E][0] : 0);
      const Z = bonus(M, 'nu', K, A, C), AA = bonus(M, 'ny', K, A, E);
      const kn = M.knet[A] || [0, 0];
      const AB = num(kn[0]) > 0 ? num(kn[0]) : (U > 0 ? U * (1 - W / 100) : S * (1 - W / 100));
      // F-netto NY = fast del (kundunikt netto) eller bas × (1 − X/100); basen behövs för målsökning av rabatt
      const fixNy = num(kn[1]) > 0 ? num(kn[1]) : null; const baseNy = fixNy == null ? (V > 0 ? V : T) : 0;
      const AC = fixNy != null ? fixNy : baseNy * (1 - X / 100);
      const AF = AB * (1 - Z), AG = AC * (1 - AA);
      const qk = Math.max(0, num(a[c.antalKund])), qr = Math.max(0, num(a[c.antalRiks]));
      out.art[i] = { A, ben: a[c.ben], C, E, flytt: E !== C, mk, M: Mn, N, O, P, Q, R, S, T, U, V, W, X, Z, AA, AB, AC, AF, AG, qk, qr, lev: a[c.levnamn], K };
      let g = out.grp.get(E); if (!g) out.grp.set(E, g = { kg: E, namn: (M.kgn[E] || '').trim(), mk, rabNu: num(lk(M.rab, E) || 0), rabNy: X, kund: z(), riks: z(), flytt: false, n: 0, solve: { kund: s0(), riks: s0() } });
      g.n++; if (E !== C) g.flytt = true;
      add(g.kund, Q, R, AF, AG, qk); add(g.riks, Q, R, AF, AG, qr); add(out.tot.kund, Q, R, AF, AG, qk); add(out.tot.riks, Q, R, AF, AG, qr);
      // för målsökning: AG = fast + bas·(1 − X/100)·(1 − AA)
      for (const [key, q] of [['kund', qk], ['riks', qr]]) { const s = g.solve[key]; if (fixNy != null) s.fixed += fixNy * (1 - AA) * q; else s.var += baseNy * (1 - AA) * q; s.R += R * q; s.Q += Q * q; s.AF += AF * q; }
    }
    for (const g of out.grp.values()) { fin(g.kund); fin(g.riks); g.nyskapad = !(g.kg in M.rab) && !lk(M.rab, g.kg); }
    fin(out.tot.kund); fin(out.tot.riks);
    return out;
  }
  const z = () => ({ pgNu: 0, pgNy: 0, nnNu: 0, nnNy: 0, antal: 0 });
  const s0 = () => ({ fixed: 0, var: 0, R: 0, Q: 0, AF: 0 });
  function add(t, Q, R, AF, AG, q) { if (!q) return; t.pgNu += Q * q; t.pgNy += R * q; t.nnNu += AF * q; t.nnNy += AG * q; t.antal += q; }
  function fin(t) { t.brvNu = t.nnNu ? (t.nnNu - t.pgNu) / t.nnNu : 0; t.brvNy = t.nnNy ? (t.nnNy - t.pgNy) / t.nnNy : 0; t.brvDiff = t.brvNy - t.brvNu; t.prisDiff = t.nnNu ? t.nnNy / t.nnNu - 1 : 0; t.inprisDiff = t.pgNu ? t.pgNy / t.pgNu - 1 : 0; }
  // Rabatt NY som håller kvar BRV nu (mål 'brv') eller ger samma prisförändring som inpriset (mål 'inpris')
  function solve(g, key = 'kund', goal = 'brv') {
    const s = g.solve[key]; if (!s.var) return null;
    let target;
    if (goal === 'brv') { const brv = g[key].brvNu; if (brv >= 1) return null; target = s.R / (1 - brv); }
    else target = s.AF * (1 + g[key].inprisDiff);
    const x = 100 * (1 - (target - s.fixed) / s.var);
    return Math.round(Math.max(0, Math.min(95, x)) * 10) / 10;
  }
  // Rabattbrev som fast bredd, samma layout som Dahlmenyns avtalsfil: grupp (6) + 3 blanksteg + benämning (30) + rabatt
  function rabattbrev(M, R) {
    const rows = [...R.grp.values()].filter(g => g.kg && g.kg !== '---').sort((a, b) => a.kg.localeCompare(b.kg));
    return rows.map(g => (g.kg.padEnd(6).slice(0, 6) + '   ' + (g.namn || '').padEnd(30).slice(0, 30) + (Math.round(g.rabNy * 10) / 10).toFixed(1))).join('\r\n');
  }
  // Inläsning av egen data: rabattbrevets textfil (cp1252, fast bredd)
  function parseRabattbrev(text) { const o = {}; for (const l of text.split(/\r?\n/)) { const m = /^([A-Z]{2}\d{0,4})\s+(.{0,30}?)\s*(-?\d+(?:[.,]\d+)?)\s*$/.exec(l); if (m) o[m[1]] = [m[2].trim(), +m[3].replace(',', '.')]; } return o; }
  const api = { prepare, calc, solve, rabattbrev, parseRabattbrev, lk };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KAMENG = api;
})(typeof self !== 'undefined' ? self : this);
