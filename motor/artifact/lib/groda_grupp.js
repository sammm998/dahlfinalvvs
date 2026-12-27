/* groda_grupp.js – steg 3 i avloppsflödet: hitta spillvattenstråken som hör ihop, och typa dem.

   Ett våtrum har sitt eget spillvattensystem som löper ihop mot en stam. Ritningen säger inte var
   rummen går, och portalen läser inga rumsgränser ur en PDF, så grupperingen görs på geometrin:
   segment som delar ändpunkt hör till samma system. En grupp är därför ett sammanhängande stråk,
   inte ett bevisat rum. Det är avsiktligt - Knappens verifierar indelningen i steg 4, och då ska
   det synas vad maskinen faktiskt grundade sig på, inte en gissning klädd som ett rumsnummer.

   Typningen skiljer Typ1 från Typ3 på antalet grenar, för det är så stycklistorna skiljer sig åt:
   Typ1 har två, Typ3 har tre, båda i ø110 och ø75. En grupp som har något annat antal får ingen
   typ alls utan ett skäl, eftersom en påhittad typ ser ut som ett besked.  */
(function (glob) {
  'use strict';

  // Två ändpunkter räknas som samma punkt om de ligger närmare varandra än så här (meter).
  // Ritningar har små glapp i knutpunkterna; större än en decimeter är däremot ett eget stråk.
  const KNUT = 0.10;

  const nyckel = (p, tol) => Math.round(p[0] / tol) + ':' + Math.round(p[1] / tol);
  const langd = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

  /** Slår ihop segment som delar ändpunkt till sammanhängande grupper (union-find). */
  function grupper(segment, tol) {
    tol = tol || KNUT;
    const far = [];
    const hitta = i => { while (far[i] !== i) { far[i] = far[far[i]]; i = far[i]; } return i; };
    const slaIhop = (i, j) => { const a = hitta(i), b = hitta(j); if (a !== b) far[a] = b; };

    const vidPunkt = new Map();
    segment.forEach((s, i) => {
      far[i] = i;
      for (const p of [s.a, s.b]) {
        const k = nyckel(p, tol);
        if (vidPunkt.has(k)) slaIhop(i, vidPunkt.get(k));
        else vidPunkt.set(k, i);
      }
    });

    const av = new Map();
    segment.forEach((s, i) => {
      const r = hitta(i);
      if (!av.has(r)) av.set(r, []);
      av.get(r).push(s);
    });
    return [...av.values()];
  }

  /** Grad per knutpunkt: hur många segment som möts där. */
  function noder(seg, tol) {
    const g = new Map();
    for (const s of seg) for (const p of [s.a, s.b]) {
      const k = nyckel(p, tol);
      g.set(k, (g.get(k) || 0) + 1);
    }
    return g;
  }

  /** Beskriver en grupp: längd, dimensioner, grenar och ändar. */
  function matt(seg, tol) {
    tol = tol || KNUT;
    const g = noder(seg, tol);
    let grenar = 0, andar = 0;
    for (const d of g.values()) { if (d >= 3) grenar++; else if (d === 1) andar++; }
    const dims = [...new Set(seg.map(s => s.dn).filter(Boolean))].sort((a, b) => b - a);
    const m = seg.reduce((a, s) => a + langd(s.a, s.b), 0);
    return {
      m: Math.round(m * 100) / 100,
      dims, grenar, andar,
      segment: seg.length,
      beteckningar: [...new Set(seg.map(s => s.display).filter(Boolean))],
    };
  }

  // Så skiljer stycklistorna sig åt. Står ingenting här som stämmer får gruppen ingen typ.
  const TYPREGLER = [
    { typ: 'typ1', namn: 'Typ 1', grenar: 2 },
    { typ: 'typ3', namn: 'Typ 3', grenar: 3 },
  ];

  function forslag(m) {
    const har110 = m.dims.includes(110), har75 = m.dims.includes(75);
    const regel = TYPREGLER.find(r => r.grenar === m.grenar);
    if (!regel) {
      return { typ: null, namn: null, skal: m.grenar
        ? `${m.grenar} grenar matchar varken Typ1 (2) eller Typ3 (3)`
        : 'stråket har ingen gren; en groda samlar minst två anslutningar' };
    }
    if (!har110 || !har75) {
      return { typ: null, namn: null,
        skal: `${m.grenar} grenar pekar mot ${regel.namn}, men dimensionerna är `
          + `${m.dims.length ? m.dims.join('/') : 'olästa'} och båda typerna bygger på ø110 och ø75` };
    }
    return { typ: regel.typ, namn: regel.namn, skal: `${m.grenar} grenar i ø110 och ø75` };
  }

  /** Signatur för att hitta identiska rum: samma form ska ge samma sträng. */
  function signatur(m) {
    return [m.dims.join('/'), m.grenar + 'g', m.andar + 'a', (Math.round(m.m * 2) / 2).toFixed(1) + 'm'].join(' · ');
  }

  /**
   * segment: [{ a:[x,y], b:[x,y], dn, display }] i meter.
   * Returnerar grupperna, deras förslag, och rumstyperna där flera grupper är lika.
   */
  function analysera(segment, tol) {
    const gr = grupper(segment, tol).map(seg => {
      const m = matt(seg, tol);
      return { ...m, forslag: forslag(m), signatur: signatur(m) };
    }).sort((a, b) => b.m - a.m);

    const typer = new Map();
    gr.forEach((g, i) => {
      if (!typer.has(g.signatur)) typer.set(g.signatur, { signatur: g.signatur, grupper: [], forslag: g.forslag });
      typer.get(g.signatur).grupper.push(i);
    });

    const rumstyper = [...typer.values()]
      .sort((a, b) => b.grupper.length - a.grupper.length)
      .map((t, i) => ({ ...t, namn: 'Rumstyp ' + String.fromCharCode(65 + i), antal: t.grupper.length }));

    const antal = { typ1: 0, typ3: 0, utan: 0 };
    for (const g of gr) {
      if (g.forslag.typ === 'typ1') antal.typ1++;
      else if (g.forslag.typ === 'typ3') antal.typ3++;
      else antal.utan++;
    }
    return { grupper: gr, rumstyper, antal };
  }

  glob.GRODGRUPP = { analysera, grupper, matt, forslag, signatur, KNUT };
})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.GRODGRUPP;
