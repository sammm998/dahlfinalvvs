/* Flödesbildens steg 7: offertförfrågan ut, leverantörens pris in.

   En position utan artikel i Dahls katalog får en artikel ur leverantörens svar. Då ska priset
   till kund vara det som skrevs in, och inköpet leverantörens pris, inte prisgrund eller antagande. */
const RT = require('../runtime.js');

(async () => {
  let fel = 0;
  const pa = (vad, villkor) => { console.log((villkor ? 'ok   ' : 'FEL  ') + vad); if (!villkor) fel++; };
  const w = await RT.boot(); const APP = w.APP;
  const cust = APP.customers[0];
  const p = APP.price(['LEV-1', 'Rensrör', '', 'st', 1400, 1000], cust, 2);
  pa('pris till kund är leverantörssvarets', p.netto === 1400 && p.summa === 2800);
  pa('inköpet är leverantörens pris', p.inkop === 1000 && p.inkSumma === 2000 && p.inkopKalla === 'leverantör');
  pa('marginalen räknas på leverantörens pris', Math.abs(p.marginal - (400 / 1400 * 100)) < 1e-9);
  const q = APP.price(['LEV-2', 'Utan inköp', '', 'st', 500], cust, 1);
  pa('utan leverantörspris gäller antagandet som förut', q.inkopKalla !== 'leverantör' && q.inkop > 0);
  process.exit(fel ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
