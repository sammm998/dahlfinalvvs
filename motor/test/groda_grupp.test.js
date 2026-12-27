/* Prov för steg 3 i avloppsflödet: grupperingen och typningen.

   Det som provas hårdast är att en grupp som inte liknar någon av typerna blir utan typ, med ett
   skäl. En påhittad typ ser ut som ett besked, och det är värre än inget svar.  */
const G = require('../artifact/lib/groda_grupp.js');

let fel = 0, ok = 0;
const pa = (vad, villkor) => { if (villkor) { ok++; console.log('ok   ' + vad); } else { fel++; console.log('FEL  ' + vad); } };
const lika = (vad, a, b) => pa(vad + ' (' + JSON.stringify(a) + ')', JSON.stringify(a) === JSON.stringify(b));

// En groda med två grenar: stammen ø110 löper förbi båda anslutningarna, så knutpunkterna får
// grad 3. Sitter en anslutning i stammens ände är det en böj och inte en gren - därför fortsätter
// stammen till [6,0] här, och till [8,0] i Typ3.
const typ1 = [
  { a: [0, 0], b: [2, 0], dn: 110, display: 'S1 110' },
  { a: [2, 0], b: [4, 0], dn: 110, display: 'S1 110' },
  { a: [4, 0], b: [6, 0], dn: 110, display: 'S1 110' },
  { a: [2, 0], b: [2, 1.2], dn: 75, display: 'S2 75' },
  { a: [4, 0], b: [4, 1.0], dn: 75, display: 'S3 75' },
];
// Samma fast tre grenar.
const typ3 = typ1.concat([
  { a: [6, 0], b: [8, 0], dn: 110, display: 'S1 110' },
  { a: [6, 0], b: [6, 1.1], dn: 75, display: 'S4 75' },
]);
const flytta = (seg, dx, dy) => seg.map(s => ({ ...s, a: [s.a[0] + dx, s.a[1] + dy], b: [s.b[0] + dx, s.b[1] + dy] }));

// ---------------------------------------------------------------- gruppering
{
  const r = G.analysera(typ1.concat(flytta(typ1, 50, 0)));
  pa('två skilda stråk blir två grupper', r.grupper.length === 2);
  pa('ett glapp på 50 m slår inte ihop dem', r.grupper.every(g => g.segment === 5));
}
{
  const r = G.analysera(typ1);
  pa('ett sammanhängande stråk blir en grupp', r.grupper.length === 1);
  lika('grenar och ändar räknas', [r.grupper[0].grenar, r.grupper[0].andar], [2, 4]);
  pa('längden summeras', Math.abs(r.grupper[0].m - 8.2) < 0.01);
  lika('dimensionerna listas grövst först', r.grupper[0].dims, [110, 75]);
}
{
  // Ritningar har små glapp i knutpunkterna; en centimeter ska inte dela stråket.
  const glapp = typ1.map((s, i) => i === 2 ? { ...s, a: [2.01, 0.01] } : s);
  pa('en centimeters glapp håller ihop stråket', G.analysera(glapp).grupper.length === 1);
}

// ---------------------------------------------------------------- typning
{
  const r = G.analysera(typ1);
  lika('två grenar föreslår Typ1', r.grupper[0].forslag.typ, 'typ1');
  pa('förslaget säger sitt skäl', /2 grenar/.test(r.grupper[0].forslag.skal));
}
{
  const r = G.analysera(typ3);
  lika('tre grenar föreslår Typ3', r.grupper[0].forslag.typ, 'typ3');
}
{
  const rakt = [{ a: [0, 0], b: [3, 0], dn: 110, display: 'S1 110' }];
  const r = G.analysera(rakt);
  lika('ett rakt rör utan gren får ingen typ', r.grupper[0].forslag.typ, null);
  pa('och får veta varför', /ingen gren/.test(r.grupper[0].forslag.skal));
}
{
  const fyra = typ3.concat([
    { a: [8, 0], b: [10, 0], dn: 110, display: 'S1 110' },
    { a: [8, 0], b: [8, 1], dn: 75, display: 'S5 75' },
  ]);
  const r = G.analysera(fyra);
  lika('fyra grenar matchar ingen typ', r.grupper[0].forslag.typ, null);
  pa('och skälet nämner båda typerna', /Typ1.*Typ3/.test(r.grupper[0].forslag.skal));
}
{
  // Rätt antal grenar men fel dimensioner ska inte tvingas in i en typ.
  const klen = typ1.map(s => ({ ...s, dn: s.dn === 110 ? 50 : 40 }));
  const r = G.analysera(klen);
  lika('rätt grenar men fel dimensioner ger ingen typ', r.grupper[0].forslag.typ, null);
  pa('skälet nämner dimensionerna', /ø110 och ø75/.test(r.grupper[0].forslag.skal));
}

// ---------------------------------------------------------------- rumstyper
{
  const tre = typ1.concat(flytta(typ1, 50, 0)).concat(flytta(typ3, 100, 0));
  const r = G.analysera(tre);
  pa('tre stråk blir tre grupper', r.grupper.length === 3);
  pa('de två lika samlas i en rumstyp', r.rumstyper.some(t => t.antal === 2));
  pa('det avvikande stråket får en egen rumstyp', r.rumstyper.length === 2);
  lika('antalen per typ summeras', [r.antal.typ1, r.antal.typ3, r.antal.utan], [2, 1, 0]);
}
{
  // Samma form på olika plats ska ge samma signatur - annars typas inte identiska rum ihop.
  const a = G.analysera(typ1).grupper[0].signatur;
  const b = G.analysera(flytta(typ1, 37, -12)).grupper[0].signatur;
  lika('signaturen är oberoende av var stråket ligger', a, b);
}
{
  const r = G.analysera([]);
  lika('tom ritning ger inga grupper', [r.grupper.length, r.rumstyper.length], [0, 0]);
}

console.log('\n' + ok + ' ok, ' + fel + ' fel');
process.exit(fel ? 1 : 0);
