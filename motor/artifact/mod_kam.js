/* mod_kam.js – KAM: årlig prisförhandling
   Samma räkneregler som Dahls arbetsbok för årlig prisförhandling (lib/kam_engine.js, verifierad mot arbetsbokens
   summor på öret): Justeringsvy per kalkylgrupp, kundens varukorg mot riksare, BRV nu/NY, prisdiff mot inprisdiff,
   stöttningar, bonusscenarier, kundunika priser, månadspris. Egen data läses in (korg, rabattbrev, Dahlpris,
   prisgrund) och rabattbrevet skrivs ut i Dahlmenyns format. */
{
const { esc, kr, nf0, nf1, $ } = APP;
const KM = APP.mods.kam = {};
const S = KM.st = { tab: 'over', q: '', only: 'alla', sort: 'nnNu', limit: 120, rabNy: APP.load('kam.rabNy', {}), kg: null, area: '', src: 'demo', ai: '' };
let D = null, M = null, R = null, LOAD = null;
const p1 = v => v == null || !isFinite(v) ? '–' : (v * 100 >= 0 ? '' : '−') + nf1.format(Math.abs(v * 100)) + ' %';
const pp = v => v == null || !isFinite(v) ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + nf1.format(Math.abs(v * 100)) + ' %-enh';
const mkr = v => nf1.format(v / 1e6) + ' Mkr';
const AREA = { AA: 'Värmepumpar', AB: 'Värmepannor', AC: 'Varmvattenberedare', BA: 'Radiatorer', BB: 'Golvvärme/konvektorer', BC: 'Golvvärme', BD: 'Expansion', BE: 'Reglersystem', BF: 'Mätutrustning', CA: 'Badrum', CB: 'Porslin', CC: 'Blandare', CD: 'Reservdelar', CE: 'Rostfri sanitet', CX: 'Sanitet special', DA: 'Pressrör', DB: 'Kopparrör', DC: 'Slangar', DD: 'Ventiler VVS', DE: 'Ventiler värme', DF: 'Inomhusavlopp', DH: 'Pex', DX: 'Vatten special', EA: 'Mark/VA', EB: 'VA', FA: 'Industri', GA: 'Upphängning', HA: 'Rör & delar', KA: 'Kyla', MA: 'Butik' };
const save = () => APP.save('kam.rabNy', S.rabNy);
async function load() {
  if (D) return;
  LOAD = LOAD || APP.getJSON('data/kam_demo.json').then(d => { D = d; M = KAMENG.prepare(D); });
  await LOAD;
}
const recalc = () => { R = KAMENG.calc(M, S.rabNy); };

KM.render = async (el) => {
  if (!D) { el.innerHTML = '<div class="card"><h3>Läser in förhandlingsunderlaget …</h3><p class="mute small">30 528 artiklar, kundens varukorg och riksare.</p></div>'; try { await load(); } catch (e) { el.innerHTML = `<div class="card"><h3>Kunde inte läsa underlaget</h3><p>${esc(e.message)}</p></div>`; return; } }
  if (!R) recalc();
  const k = R.tot.kund, r = R.tot.riks, nCh = Object.keys(S.rabNy).length;
  el.innerHTML = `<div class="head"><div><h1>KAM – årlig prisförhandling</h1>
   <p>${esc(D.kund)} · ${esc(D.kalla)}. Räknas som Dahls arbetsbok: prisgrund inkl stöttning, kundunika priser, rabattbrev, bonusscenarier och månadspris – på kundens varukorg och på riksare. Ändra Rabatt NY i justeringsvyn och se BRV och prisförändring direkt.</p></div>
   <div class="row" style="gap:8px">${nCh ? `<span class="tag t-warn">${nCh} ändrade grupper</span><button id="reset">Återställ till arbetsboken</button>` : ''}</div></div>
  <div class="grid g4">
   ${kpi('Netnet kund', mkr(k.nnNu) + ' → ' + mkr(k.nnNy), 'Prisförändring ' + p1(k.prisDiff) + ' · inpris ' + p1(k.inprisDiff))}
   ${kpi('BRV kund', p1(k.brvNu) + ' → ' + p1(k.brvNy), pp(k.brvDiff), k.brvDiff < 0)}
   ${kpi('Netnet riksare', mkr(r.nnNu) + ' → ' + mkr(r.nnNy), 'Prisförändring ' + p1(r.prisDiff))}
   ${kpi('BRV riksare', p1(r.brvNu) + ' → ' + p1(r.brvNy), pp(r.brvDiff), r.brvDiff < 0)}</div>
  <div class="tabs" id="tabs" style="margin-top:12px"></div><div id="tb"></div>`;
  APP.tabs($('#tabs', el), [['over', 'Översikt'], ['just', 'Justeringsvy (' + R.grp.size + ')'], ['art', 'Artiklar'], ['sig', 'Signaler'], ['pres', 'Kundpresentation'], ['und', 'Underlag'], ['io', 'Inläsning & export']], S.tab, t => { S.tab = t; KM.render(el); });
  const T = $('#tb', el);
  ({ over: tabOver, just: tabJust, art: tabArt, sig: tabSig, pres: tabPres, und: tabUnd, io: tabIo }[S.tab])(T, el);
  const rs = $('#reset', el); if (rs) rs.onclick = () => { if (!confirm('Ta bort alla ändrade rabatter?')) return; S.rabNy = {}; save(); recalc(); KM.render(el); };
};
const kpi = (l, v, s, bad) => `<div class="card kpi"><div class="v" style="font-size:20px">${v}</div><div class="l">${l}<br><span style="color:${bad ? 'var(--neg)' : 'inherit'}">${s}</span></div></div>`;
const groups = () => [...R.grp.values()].filter(g => g.kg !== '---');

function tabOver(T, el) {
  const by = {}; for (const g of groups()) { const a = g.kg.slice(0, 2); const b = by[a] || (by[a] = { a, pgNu: 0, pgNy: 0, nnNu: 0, nnNy: 0 }); b.pgNu += g.kund.pgNu; b.pgNy += g.kund.pgNy; b.nnNu += g.kund.nnNu; b.nnNy += g.kund.nnNy; }
  const B = Object.values(by).filter(b => b.nnNu > 0).map(b => ({ ...b, brvNu: (b.nnNu - b.pgNu) / b.nnNu, brvNy: (b.nnNy - b.pgNy) / b.nnNy, pd: b.nnNy / b.nnNu - 1, ip: b.pgNu ? b.pgNy / b.pgNu - 1 : 0 })).sort((a, b) => b.nnNu - a.nnNu).slice(0, 22);
  const mx = Math.max(...B.map(b => b.nnNu));
  T.innerHTML = `<div class="card" style="margin-top:8px"><h3>Kundens varukorg per produktområde</h3><p class="small mute">Stapel = netnet nu. Prisdiff mot inprisdiff: lägre prisförändring än inpriset betyder att marginalen krymper. Klicka för justeringsvyn.</p>
  <table><thead><tr><th>Område</th><th style="width:30%">Netnet nu</th><th class="n">BRV nu</th><th class="n">BRV NY</th><th class="n">Δ BRV</th><th class="n">Prisdiff</th><th class="n">Inprisdiff</th></tr></thead><tbody>
  ${B.map(b => `<tr data-a="${b.a}" style="cursor:pointer"><td><span class="mono">${b.a}</span> ${esc(AREA[b.a] || '')}</td><td><div style="display:flex;align-items:center;gap:6px"><i style="display:block;height:10px;width:${b.nnNu / mx * 100}%;background:var(--ink,var(--ink-strong))"></i><span class="small">${mkr(b.nnNu)}</span></div></td><td class="n">${p1(b.brvNu)}</td><td class="n">${p1(b.brvNy)}</td><td class="n" style="color:${b.brvNy < b.brvNu ? 'var(--neg)' : 'var(--pos)'}">${pp(b.brvNy - b.brvNu)}</td><td class="n">${p1(b.pd)}</td><td class="n" style="color:${b.ip > b.pd ? 'var(--neg)' : 'inherit'}">${p1(b.ip)}</td></tr>`).join('')}</tbody></table></div>`;
  T.querySelectorAll('[data-a]').forEach(tr => tr.onclick = () => { S.tab = 'just'; S.q = tr.dataset.a; KM.render(el); });
}
function filtered() {
  const q = S.q.trim().toUpperCase();
  let G = groups().filter(g => !q || g.kg.startsWith(q) || g.namn.toUpperCase().includes(q));
  if (S.only === 'andrad') G = G.filter(g => g.kg in S.rabNy);
  if (S.only === 'tapp') G = G.filter(g => g.kund.brvDiff < -0.0005 && g.kund.nnNu > 0);
  if (S.only === 'inpris') G = G.filter(g => g.kund.inprisDiff > g.kund.prisDiff + 0.0005 && g.kund.nnNu > 0);
  if (S.only === 'flytt') G = G.filter(g => g.flytt || g.nyskapad);
  if (S.only === 'kund') G = G.filter(g => g.kund.nnNu > 0);
  const key = { nnNu: g => -g.kund.nnNu, brv: g => g.kund.brvDiff, kg: g => g.kg }[S.sort];
  return G.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
}
function tabJust(T, el) {
  const G = filtered(); const show = G.slice(0, S.limit);
  T.innerHTML = `<div class="row small" style="margin:8px 0;gap:8px;flex-wrap:wrap"><input id="q" placeholder="Sök kalkylgrupp eller benämning (t.ex. BA12)" value="${esc(S.q)}" style="width:260px">
   <select id="only"><option value="alla">Alla grupper</option><option value="kund" ${S.only === 'kund' ? 'selected' : ''}>Kunden köper</option><option value="tapp" ${S.only === 'tapp' ? 'selected' : ''}>BRV sjunker</option><option value="inpris" ${S.only === 'inpris' ? 'selected' : ''}>Inpriset stiger mer än priset</option><option value="flytt" ${S.only === 'flytt' ? 'selected' : ''}>Nyskapade / kalkylgruppsflyttar</option><option value="andrad" ${S.only === 'andrad' ? 'selected' : ''}>Ändrade av mig</option></select>
   <select id="sort"><option value="nnNu">Störst volym först</option><option value="brv" ${S.sort === 'brv' ? 'selected' : ''}>Störst BRV-tapp först</option><option value="kg" ${S.sort === 'kg' ? 'selected' : ''}>Kalkylgrupp</option></select>
   <span class="mute">${G.length} grupper. "Håll BRV" sätter den rabatt som behåller kundens BRV; "Följ inpris" ger samma prisförändring som inpriset.</span></div>
  <div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Kalkylgrupp NY</th><th></th><th class="n">Rabatt nu</th><th class="n">Rabatt NY</th><th></th><th class="n">Netnet nu (kund)</th><th class="n">BRV nu → NY</th><th class="n">Δ BRV</th><th class="n">Prisdiff</th><th class="n">Inpris</th><th class="n">BRV riksare nu → NY</th><th>Info</th></tr></thead><tbody>
  ${show.map(g => { const ch = g.kg in S.rabNy, j = M.jv[g.kg] || []; return `<tr${ch ? ' style="background:var(--tint-amb)"' : ''}><td><span class="mono"><b>${esc(g.kg)}</b></span><div class="small mute">${esc(g.namn)}</div></td><td>${g.mk === 'Månadspris' ? '<span class="tag">Månadspris</span>' : g.mk !== '---' ? `<span class="tag">${esc(g.mk)}</span>` : ''}</td>
   <td class="n">${nf1.format(g.rabNu)}</td><td class="n"><input data-kg="${esc(g.kg)}" type="number" step="0.1" value="${+g.rabNy.toFixed(2)}" style="width:70px;text-align:right"></td>
   <td style="white-space:nowrap"><button class="small" data-hold="${esc(g.kg)}" title="Rabatt som behåller kundens BRV nu">Håll BRV</button> <button class="small" data-inp="${esc(g.kg)}" title="Rabatt som ger samma prisförändring som inpriset">Följ inpris</button></td>
   <td class="n">${g.kund.nnNu ? nf0.format(g.kund.nnNu) : '–'}</td><td class="n">${g.kund.nnNu ? p1(g.kund.brvNu) + ' → ' + p1(g.kund.brvNy) : '–'}</td>
   <td class="n" style="color:${g.kund.brvDiff < -0.0005 ? 'var(--neg)' : g.kund.brvDiff > 0.0005 ? 'var(--pos)' : 'inherit'}">${g.kund.nnNu ? pp(g.kund.brvDiff) : '–'}</td>
   <td class="n">${g.kund.nnNu ? p1(g.kund.prisDiff) : '–'}</td><td class="n" style="color:${g.kund.inprisDiff > g.kund.prisDiff + 0.0005 ? 'var(--neg)' : 'inherit'}">${g.kund.pgNu ? p1(g.kund.inprisDiff) : '–'}</td>
   <td class="n small">${g.riks.nnNu ? p1(g.riks.brvNu) + ' → ' + p1(g.riks.brvNy) : '–'}</td>
   <td class="small">${g.nyskapad ? '<span class="tag t-warn">Nyskapad grupp</span> ' : ''}${g.flytt ? '<span class="tag t-warn">Innehåller kalkylgruppsflyttar</span> ' : ''}${j[2] ? esc(j[2]) : ''}${j[3] ? `<div class="mute">${esc(j[3])}</div>` : ''}</td></tr>`; }).join('')}</tbody></table></div>
  ${G.length > S.limit ? `<div class="row" style="margin-top:8px"><button id="more">Visa ${Math.min(200, G.length - S.limit)} till</button></div>` : ''}`;
  $('#q', T).onchange = e => { S.q = e.target.value; S.limit = 120; KM.render(el); };
  $('#only', T).onchange = e => { S.only = e.target.value; S.limit = 120; KM.render(el); };
  $('#sort', T).onchange = e => { S.sort = e.target.value; KM.render(el); };
  const mo = $('#more', T); if (mo) mo.onclick = () => { S.limit += 200; KM.render(el); };
  const setR = (kg, v) => { const jv = M.jv[kg] ? +M.jv[kg][0] : 0; if (v == null || isNaN(v) || Math.abs(v - jv) < 1e-9) delete S.rabNy[kg]; else S.rabNy[kg] = Math.round(v * 100) / 100; save(); recalc(); KM.render(el); };
  T.querySelectorAll('input[data-kg]').forEach(i => i.onchange = () => setR(i.dataset.kg, parseFloat(i.value.replace(',', '.'))));
  // Knapparna säger alltid vad de gjorde. Ligger rabatten redan rätt ändras ingenting, och
  // utan besked såg det ut som att knappen var trasig.
  const mal = (kg, goal) => {
    const g = R.grp.get(kg);
    if (!g) { APP.toast('Gruppen finns inte i underlaget.'); return; }
    const x = KAMENG.solve(g, 'kund', goal);
    if (x == null) { APP.toast(g.kg + ': bara kundunika nettopriser eller ingen försäljning – rabatten påverkar inte priset.'); return; }
    const nu = S.rabNy[g.kg] != null ? S.rabNy[g.kg] : (M.jv[g.kg] ? +M.jv[g.kg][0] : 0);
    const vad = goal === 'brv' ? 'håller BRV' : 'följer inpriset';
    if (Math.abs(x - nu) < 0.05) { APP.toast(g.kg + ': rabatten ligger redan rätt på ' + nf1.format(x) + ' % – ' + vad + ' utan ändring.'); return; }
    APP.toast(g.kg + ': rabatt ' + nf1.format(nu) + ' % → ' + nf1.format(x) + ' %, ' + vad + '.');
    setR(g.kg, x);
  };
  T.querySelectorAll('[data-hold]').forEach(b => b.onclick = () => mal(b.dataset.hold, 'brv'));
  T.querySelectorAll('[data-inp]').forEach(b => b.onclick = () => mal(b.dataset.inp, 'inpris'));
}
function tabArt(T, el) {
  const kgs = groups().filter(g => g.kund.nnNu > 0).sort((a, b) => b.kund.nnNu - a.kund.nnNu);
  if (!S.kg) S.kg = kgs[0] && kgs[0].kg;
  const A = R.art.filter(a => a.E === S.kg).sort((a, b) => b.AF * b.qk - a.AF * a.qk);
  T.innerHTML = `<div class="row small" style="margin:8px 0;gap:8px"><label>Kalkylgrupp <select id="kg">${kgs.slice(0, 400).map(g => `<option value="${esc(g.kg)}" ${g.kg === S.kg ? 'selected' : ''}>${esc(g.kg)} ${esc(g.namn)} – ${nf0.format(g.kund.nnNu)} kr</option>`).join('')}</select></label><span class="mute">${A.length} artiklar (Varukorgsanalys)</span></div>
  <div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Artikel</th><th>Leverantör</th><th class="n">Antal R12</th><th class="n">Prisgrund nu → NY</th><th class="n">Stöttning</th><th class="n">Brutto nu → NY</th><th class="n">Rabatt nu → NY</th><th class="n">Bonus</th><th class="n">Netnet nu → NY</th><th class="n">BRV nu → NY</th><th>Not</th></tr></thead><tbody>
  ${A.slice(0, 300).map(a => `<tr><td><span class="mono">${esc(a.A)}</span> ${esc(a.ben)}</td><td class="small">${esc(a.lev)}</td><td class="n">${nf0.format(a.qk)}</td><td class="n">${nf1.format(a.M)} → ${nf1.format(a.N)}</td><td class="n">${a.O ? (a.O < 1 ? nf1.format(a.O * 100) + ' %' : nf1.format(a.O) + ' kr') : ''}</td><td class="n">${nf1.format(a.S)} → ${nf1.format(a.T)}</td><td class="n">${nf1.format(a.W)} → ${nf1.format(a.X)}</td><td class="n">${nf1.format(a.Z * 100)} %</td><td class="n">${nf1.format(a.AF)} → ${nf1.format(a.AG)}</td><td class="n">${a.AF ? p1((a.AF - a.Q) / a.AF) : '–'} → ${a.AG ? p1((a.AG - a.R) / a.AG) : '–'}</td>
   <td class="small">${M.knet[a.A] ? '<span class="tag">Kundunikt netto</span>' : M.kbp[a.A] ? '<span class="tag">Kundunikt BP</span>' : ''}${a.flytt ? `<span class="tag t-warn">Flyttad från ${esc(a.C)}</span>` : ''}${a.mk === 'Månadspris' ? '<span class="tag">Månadspris</span>' : ''}</td></tr>`).join('')}</tbody></table></div>`;
  $('#kg', T).onchange = e => { S.kg = e.target.value; KM.render(el); };
}
function signals() {
  const G = groups().filter(g => g.kund.nnNu > 20000);
  const marg = G.filter(g => g.kund.inprisDiff > g.kund.prisDiff + 0.002).map(g => ({ g, kr: g.kund.nnNu * (g.kund.inprisDiff - g.kund.prisDiff) })).sort((a, b) => b.kr - a.kr);
  const gen = G.filter(g => g.riks.nnNu > 0 && g.kund.brvNy < g.riks.brvNy - 0.03).map(g => ({ g, gap: g.riks.brvNy - g.kund.brvNy })).sort((a, b) => b.g.kund.nnNu * b.gap - a.g.kund.nnNu * a.gap);
  const neg = G.filter(g => g.kund.brvNy < 0).sort((a, b) => a.kund.brvNy * a.kund.nnNu - b.kund.brvNy * b.kund.nnNu);
  const flytt = groups().filter(g => (g.flytt || g.nyskapad) && g.kund.nnNu > 0).sort((a, b) => b.kund.nnNu - a.kund.nnNu);
  return { marg, gen, neg, flytt };
}
function tabSig(T, el) {
  const s = signals();
  const L = (arr, f) => arr.slice(0, 15).map(f).join('') || '<p class="mute small">Inga.</p>';
  T.innerHTML = `<div class="grid g2" style="margin-top:8px">
   <div class="card"><h3>Marginalen krymper (${s.marg.length})</h3><p class="small mute">Inpriset stiger mer än kundens pris. Kronor = netnet × (inprisdiff − prisdiff).</p>${L(s.marg, x => `<div class="row" style="justify-content:space-between;border-bottom:1px solid var(--line);padding:5px 0"><span><span class="mono">${esc(x.g.kg)}</span> ${esc(x.g.namn)}</span><span class="small">pris ${p1(x.g.kund.prisDiff)} · inpris ${p1(x.g.kund.inprisDiff)} · <b>${kr(x.kr)}</b></span></div>`)}</div>
   <div class="card"><h3>Kunden ligger under riksare (${s.gen.length})</h3><p class="small mute">BRV NY minst 3 %-enheter under riksare – rabatten är generösare än snittet.</p>${L(s.gen, x => `<div class="row" style="justify-content:space-between;border-bottom:1px solid var(--line);padding:5px 0"><span><span class="mono">${esc(x.g.kg)}</span> ${esc(x.g.namn)}</span><span class="small">kund ${p1(x.g.kund.brvNy)} · riks ${p1(x.g.riks.brvNy)} · ${mkr(x.g.kund.nnNu)}</span></div>`)}</div>
   <div class="card"><h3>Negativ BRV (${s.neg.length})</h3><p class="small mute">Säljs under prisgrund inkl stöttning efter justering.</p>${L(s.neg, g => `<div class="row" style="justify-content:space-between;border-bottom:1px solid var(--line);padding:5px 0"><span><span class="mono">${esc(g.kg)}</span> ${esc(g.namn)}</span><span class="small">BRV ${p1(g.kund.brvNy)} · ${mkr(g.kund.nnNu)}</span></div>`)}</div>
   <div class="card"><h3>Nyskapade grupper och flyttar (${s.flytt.length})</h3><p class="small mute">Artiklar som byter kalkylgrupp får den nya gruppens rabatt – kontrollera effekten.</p>${L(s.flytt, g => `<div class="row" style="justify-content:space-between;border-bottom:1px solid var(--line);padding:5px 0"><span><span class="mono">${esc(g.kg)}</span> ${esc(g.namn)}</span><span class="small">${g.nyskapad ? 'nyskapad · ' : ''}${g.flytt ? 'flyttar · ' : ''}${mkr(g.kund.nnNu)}</span></div>`)}</div></div>
  <div class="card" style="margin-top:10px"><h3>Leverantörernas prisförändringar</h3><table><thead><tr><th>Leverantör</th><th class="n">Prisförändring</th><th class="n">Volym Dahl R12</th><th>Kommentar</th></tr></thead><tbody>${D.lev.map(l => `<tr><td>${esc(l[0])}</td><td class="n">${typeof l[1] === 'number' ? p1(l[1]) : esc(l[1] || '')}</td><td class="n">${esc(l[2] || '')}</td><td class="small">${esc(l[3] || '')}</td></tr>`).join('')}</tbody></table></div>
  <div class="card" style="margin-top:10px"><div class="row" style="justify-content:space-between"><h3>AI-sammanfattning inför förhandlingen</h3><button id="ai">Skapa</button></div><div id="aio" class="small" style="white-space:pre-wrap;margin-top:8px">${esc(S.ai)}</div><p class="small mute">AI sammanfattar signalerna ovan. Alla siffror kommer från räknemotorn, inte från AI.</p></div>`;
  $('#ai', T).onclick = async () => { const ai = await APP.ai; const o = $('#aio', T); if (!ai) { o.textContent = 'AI är inte tillgängligt i den här vyn.'; return; } o.textContent = 'Skriver …';
    const k = R.tot.kund;
    try { const r = await ai(`Du förbereder en KAM-ansvarig på VVS-grossisten Dahl inför årlig prisförhandling med ${D.kund}. Skriv på svenska, max 200 ord, 4–6 punkter: helheten, var marginalen krymper, var kunden ligger under riksare, risker och taktik. Använd bara siffrorna nedan.\nTOTALT: netnet ${Math.round(k.nnNu)} → ${Math.round(k.nnNy)} kr, BRV ${(k.brvNu * 100).toFixed(1)} → ${(k.brvNy * 100).toFixed(1)} %, prisdiff ${(k.prisDiff * 100).toFixed(1)} %, inprisdiff ${(k.inprisDiff * 100).toFixed(1)} %.\nMARGINAL KRYMPER (grupp;namn;prisdiff%;inprisdiff%;kr):\n${s.marg.slice(0, 12).map(x => [x.g.kg, x.g.namn, (x.g.kund.prisDiff * 100).toFixed(1), (x.g.kund.inprisDiff * 100).toFixed(1), Math.round(x.kr)].join(';')).join('\n')}\nUNDER RIKSARE (grupp;namn;BRV kund;BRV riks;netnet):\n${s.gen.slice(0, 12).map(x => [x.g.kg, x.g.namn, (x.g.kund.brvNy * 100).toFixed(1), (x.g.riks.brvNy * 100).toFixed(1), Math.round(x.g.kund.nnNu)].join(';')).join('\n')}\nLEVERANTÖRSHÖJNINGAR:\n${D.lev.map(l => l.slice(0, 3).join(';')).join('\n')}`, { modelTier: 'quick', onText: ({ text }) => o.textContent = text }); S.ai = r.text; o.textContent = r.text; } catch (e) { o.textContent = 'Kunde inte skapa sammanfattning.'; } };
}
function tabUnd(T) {
  const B = D.bon.nu.scen, BN = D.bon.ny.scen;
  T.innerHTML = `<div class="grid g2" style="margin-top:8px"><div class="card"><h3>Bonusscenarier</h3><table><thead><tr><th>Scenario</th><th class="n">Bonus nu</th><th class="n">Bonus NY</th><th>Förutsättning</th></tr></thead><tbody>${Object.keys(B).map(k => `<tr><td>${esc(k)}</td><td class="n">${nf1.format(B[k][0] * 100)} %</td><td class="n">${nf1.format((BN[k] || B[k])[0] * 100)} %</td><td class="small">${esc(B[k][1] || '')}</td></tr>`).join('')}</tbody></table>
   <p class="small mute">Grupper med eget scenario: ${Object.entries(D.bon.nu.grp).map(([g, s]) => `${esc(g)} (${esc(s.replace('Scenario ', 'S'))})`).join(', ')}. Övriga: Scenario 1.</p></div>
   <div class="card"><h3>Försäljningsvillkor</h3><p class="small mute">Grupper med månads- eller kvartalspris behåller nuvarande prisgrund och brutto i förhandlingen.</p><div class="small">${Object.entries(D.fv).map(([g, v]) => `<span class="tag">${esc(g)} ${esc(v)}</span>`).join(' ')}</div></div></div>
  <div class="card" style="margin-top:10px"><h3>Stöttningar (${D.st.length})</h3><div class="scroll" style="max-height:380px"><table><thead><tr><th>Styrande nivå</th><th>Leverantör</th><th>Sortiment</th><th>Kund</th><th class="n">Nu</th><th class="n">NY</th><th>Kommentar</th></tr></thead><tbody>${D.st.map(s => `<tr><td class="mono">${esc(s[0])}</td><td>${esc(s[1] || '')}</td><td class="small">${esc(s[2] || '')}</td><td class="small">${esc(s[3] || '')}</td><td class="n">${+s[4] < 1 ? nf1.format(s[4] * 100) + ' %' : nf1.format(s[4]) + ' kr'}</td><td class="n">${+s[5] < 1 ? nf1.format(s[5] * 100) + ' %' : nf1.format(s[5]) + ' kr'}</td><td class="small">${esc(s[6] || '')}</td></tr>`).join('')}</tbody></table></div><p class="small mute">Stöttning slås upp på artikelnr, sedan kalkylgrupp, sedan leverantörsnr – under 1 är procent av prisgrunden, annars kronor.</p></div>`;
}
// ---------- Kundpresentation: effekten av prisjusteringen så som kunden ser den ----------
// Visar bara kundens egna priser och belopp (netto, bonus, förändring) – aldrig prisgrund, inpris, BRV eller marginal.
function presData() {
  const pd = (a, b) => a ? b / a - 1 : 0;
  const areas = {}; for (const g of groups()) { if (!(g.kund.nnNu > 0)) continue; const a = g.kg.slice(0, 2); const b = areas[a] || (areas[a] = { a, namn: AREA[a] || '', nu: 0, ny: 0 }); b.nu += g.kund.nnNu; b.ny += g.kund.nnNy; }
  const A = Object.values(areas).map(b => ({ ...b, d: b.ny - b.nu, p: pd(b.nu, b.ny) })).sort((x, y) => y.nu - x.nu);
  const G = groups().filter(g => g.kund.nnNu > 0 && (Math.abs(g.rabNy - g.rabNu) > 0.05 || Math.abs(g.kund.prisDiff) > 0.0005)).map(g => ({ kg: g.kg, namn: g.namn, rabNu: g.rabNu, rabNy: g.rabNy, nu: g.kund.nnNu, ny: g.kund.nnNy, d: g.kund.nnNy - g.kund.nnNu, p: g.kund.prisDiff })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
  const T = R.art.filter(a => a && a.qk > 0).map(a => ({ A: a.A, ben: a.ben, q: a.qk, nu: a.AB, ny: a.AC, d: (a.AG - a.AF) * a.qk, p: pd(a.AB, a.AC) })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 25);
  const k = R.tot.kund; return { A, G, T, nu: k.nnNu, ny: k.nnNy, d: k.nnNy - k.nnNu, p: k.prisDiff };
}
function tabPres(T) {
  const P = presData(); const sg = v => (v > 0 ? '+' : v < 0 ? '−' : '') + kr(Math.abs(v));
  T.innerHTML = `<div class="card" style="margin-top:8px"><div class="row" style="justify-content:space-between"><div><h3>Kundpresentation – ${esc(D.kund)}</h3>
   <p class="small mute">Effekten av de nya villkoren på kundens egen varukorg (senaste 12 månaderna), räknat med samma regler som justeringsvyn. Bara kundens priser visas – prisgrund, inpris, BRV och marginal finns inte med här eller i exporten.</p></div>
   <button class="pri" id="px">Exportera presentation (Excel)</button></div>
  <div class="grid g3" style="margin-top:8px">
   <div class="card kpi"><div class="v">${kr(P.nu)}</div><div class="l">Er varukorg med dagens villkor (netto efter bonus)</div></div>
   <div class="card kpi"><div class="v">${kr(P.ny)}</div><div class="l">Samma varukorg med nya villkor</div></div>
   <div class="card kpi"><div class="v">${p1(P.p)}</div><div class="l">Förändring ${sg(P.d)} per år</div></div></div></div>
  <div class="grid g2" style="margin-top:10px"><div class="card"><h3>Per produktområde</h3><div class="scroll" style="max-height:460px"><table><thead><tr><th>Område</th><th class="n">Idag</th><th class="n">Nytt</th><th class="n">Förändring</th><th class="n">%</th></tr></thead><tbody>
   ${P.A.map(b => `<tr><td><span class="mono">${b.a}</span> ${esc(b.namn)}</td><td class="n">${kr(b.nu)}</td><td class="n">${kr(b.ny)}</td><td class="n">${sg(b.d)}</td><td class="n">${p1(b.p)}</td></tr>`).join('')}</tbody></table></div></div>
   <div class="card"><h3>Rabattgrupper med prisförändring</h3><div class="scroll" style="max-height:460px"><table><thead><tr><th>Grupp</th><th class="n">Rabatt idag</th><th class="n">Rabatt ny</th><th class="n">Effekt/år</th><th class="n">%</th></tr></thead><tbody>
   ${P.G.slice(0, 80).map(g => `<tr><td><span class="mono">${esc(g.kg)}</span> ${esc(g.namn)}</td><td class="n">${nf1.format(g.rabNu)} %</td><td class="n">${nf1.format(g.rabNy)} %</td><td class="n">${sg(g.d)}</td><td class="n">${p1(g.p)}</td></tr>`).join('') || '<tr><td colspan="5" class="mute">Inga grupper i kundens varukorg ändras.</td></tr>'}</tbody></table></div></div></div>
  <div class="card" style="margin-top:10px"><h3>Artiklar med störst påverkan</h3><div class="scroll"><table><thead><tr><th>Artikel</th><th>Benämning</th><th class="n">Antal/år</th><th class="n">Nettopris idag</th><th class="n">Nettopris nytt</th><th class="n">%</th><th class="n">Effekt/år</th></tr></thead><tbody>
   ${P.T.map(a => `<tr><td class="mono">${esc(a.A)}</td><td>${esc(a.ben || '')}</td><td class="n">${nf0.format(a.q)}</td><td class="n">${kr(a.nu)}</td><td class="n">${kr(a.ny)}</td><td class="n">${p1(a.p)}</td><td class="n">${sg(a.d)}</td></tr>`).join('')}</tbody></table></div></div>`;
  $('#px', T).onclick = () => KM.exportPresentation();
}
// exporterna som egna funktioner (knapparna i Inläsning & export och motorns API anropar samma kod)
KM.exportJusteringsvy = async () => { if (!R) recalc();
    const hdr = ['Kommentar', 'Nyskapad grupp (x)', 'Innehåller kalkgrflyttar (x)', 'Rabatt NY', 'Rabatt diff', 'Kalkgr NY', 'Kalkgr benämn NY', 'Månadspris/kvartalspris', 'Rabatt nu', 'Prisgrund nu TOTAL', 'Prisgrund NY TOTAL', 'Netnet nu TOTAL', 'Netnet NY TOTAL', 'BRV nu%', 'BRV NY%', 'BRV diff%', 'Prisdiff%', 'Inpris diff%', 'Prisgrund nu TOTAL (2)', 'Prisgrund NY TOTAL (2)', 'Netnet nu TOTAL (2)', 'Netnet NY TOTAL (2)', 'BRV nu% (2)', 'BRV NY% (2)', 'BRV diff% (2)', 'Prisdiff% (2)', 'Inpris diff% (2)'];
    const G = groups().sort((a, b) => a.kg.localeCompare(b.kg)); const r4 = v => Math.round(v * 1e4) / 1e4, r2 = v => Math.round(v * 100) / 100;
    const rows = G.map(g => [(M.jv[g.kg] || [])[2] || '', g.nyskapad ? 'x' : '', g.flytt ? 'x' : '', g.rabNy, r2(g.rabNy - g.rabNu), g.kg, g.namn, g.mk, g.rabNu, r2(g.kund.pgNu), r2(g.kund.pgNy), r2(g.kund.nnNu), r2(g.kund.nnNy), r4(g.kund.brvNu), r4(g.kund.brvNy), r4(g.kund.brvDiff), r4(g.kund.prisDiff), r4(g.kund.inprisDiff), r2(g.riks.pgNu), r2(g.riks.pgNy), r2(g.riks.nnNu), r2(g.riks.nnNy), r4(g.riks.brvNu), r4(g.riks.brvNy), r4(g.riks.brvDiff), r4(g.riks.prisDiff), r4(g.riks.inprisDiff)]);
    const k = R.tot.kund, r = R.tot.riks;
    await APP.writeBook(`${D.kund.replace(/\s+/g, '_')}_Justeringsvy_${new Date().toISOString().slice(0, 10)}.xlsx`, { Sammanfattning: [[D.kund], ['', 'VARUKORG (KUND)', 'VARUKORG RIKSARE'], ['Netnet nu', r2(k.nnNu), r2(r.nnNu)], ['Netnet NY', r2(k.nnNy), r2(r.nnNy)], ['BRV nu', r4(k.brvNu), r4(r.brvNu)], ['BRV NY', r4(k.brvNy), r4(r.brvNy)], ['Prisdiff% (Netnet)', r4(k.prisDiff), r4(r.prisDiff)], ['Inpris diff%', r4(k.inprisDiff), r4(r.inprisDiff)], ['Ändrade grupper', Object.keys(S.rabNy).length]], Justeringsvy: [hdr, ...rows] });
  };
KM.exportRabattbrev = () => { if (!R) recalc(); const t = KAMENG.rabattbrev(M, R); const b = new Uint8Array(t.length); const map = { 'å': 0xE5, 'ä': 0xE4, 'ö': 0xF6, 'Å': 0xC5, 'Ä': 0xC4, 'Ö': 0xD6, 'é': 0xE9, 'É': 0xC9, 'ü': 0xFC, 'Ü': 0xDC }; for (let i = 0; i < t.length; i++) { const c = t[i]; b[i] = map[c] || (t.charCodeAt(i) < 256 ? t.charCodeAt(i) : 63); } APP.download(`Rabattbrev_${D.kund.replace(/\s+/g, '_')}_NY.txt`, new Blob([b], { type: 'text/plain' })); };
KM.exportVarukorg = async () => { if (!R) recalc(); const A = R.art.filter(a => a.qk > 0); await APP.writeBook(`${D.kund.replace(/\s+/g, '_')}_Varukorgsanalys.xlsx`, { Varukorgsanalys: [['Artikelnr', 'Benämn', 'Kalkgr nu', 'Kalkgr NY', 'Levnamn', 'Prisgrund nu', 'Prisgrund NY', 'Stöttning nu', 'Stöttning NY', 'Brutto nu', 'Brutto NY', 'Rabatt nu', 'Rabatt NY', 'Bonus nu', 'Bonus NY', 'F-netto nu', 'F-netto NY', 'Netnet nu', 'Netnet NY', 'Antal sålda R12']].concat(A.map(a => [String(a.A), a.ben, a.C, a.E, a.lev, a.M, a.N, a.O, a.P, a.S, a.T, a.W, a.X, a.Z, a.AA, a.AB, a.AC, a.AF, a.AG, a.qk])) }); };
KM.exportPresentation = async () => { if (!R) recalc(); const P = presData(); const r2 = v => Math.round(v * 100) / 100, r4 = v => Math.round(v * 1e4) / 1e4;
    await APP.writeBook(`${D.kund.replace(/\s+/g, '_')}_Prisjustering_kund_${new Date().toISOString().slice(0, 10)}.xlsx`, {
      Sammanfattning: [[D.kund + ' – effekt av nya villkor'], ['Underlag', 'Er varukorg senaste 12 månaderna, netto efter bonus'], [], ['', 'Belopp (kr)'], ['Med dagens villkor', r2(P.nu)], ['Med nya villkor', r2(P.ny)], ['Förändring', r2(P.d)], ['Förändring %', r4(P.p)]],
      Produktomraden: [['Område', 'Benämning', 'Idag (kr)', 'Nytt (kr)', 'Förändring (kr)', 'Förändring %'], ...P.A.map(b => [b.a, b.namn, r2(b.nu), r2(b.ny), r2(b.d), r4(b.p)])],
      Rabattgrupper: [['Grupp', 'Benämning', 'Rabatt idag %', 'Rabatt ny %', 'Idag (kr)', 'Nytt (kr)', 'Effekt (kr/år)', 'Förändring %'], ...P.G.map(g => [g.kg, g.namn, g.rabNu, g.rabNy, r2(g.nu), r2(g.ny), r2(g.d), r4(g.p)])],
      Artiklar: [['Artikel', 'Benämning', 'Antal/år', 'Nettopris idag', 'Nettopris nytt', 'Förändring %', 'Effekt (kr/år)'], ...P.T.map(a => [String(a.A), a.ben || '', a.q, r2(a.nu), r2(a.ny), r4(a.p), r2(a.d)])] }); };
KM.presData = () => { if (!R) recalc(); return presData(); };
KM.api = { load, recalc: (rabNy) => { if (rabNy) { S.rabNy = rabNy; } recalc(); return R; }, get R() { return R; }, get D() { return D; }, get M() { return M; }, groups: () => groups(), state: S, AREA };

function tabIo(T, el) {
  T.innerHTML = `<div class="grid g2" style="margin-top:8px"><div class="card"><h3>Exportera</h3>
   <div class="row" style="gap:8px;flex-wrap:wrap"><button class="pri" id="xj">Justeringsvy (Excel)</button><button id="xr">Rabattbrev NY (txt, Dahlmenyn)</button><button id="xa">Varukorgsanalys kund (Excel)</button></div>
   <p class="small mute">Rabattbrevet skrivs i samma fasta bredd som avtalsfilen från Dahlmenyn: grupp (6) + 3 blanksteg + benämning (30) + rabatt, teckenkodning Windows-1252.</p></div>
   <div class="card"><h3>Läs in egen data</h3><div class="drop" id="dz" style="padding:14px">Släpp korg (xlsx), rabattbrev (txt), Dahlpris (xlsm), prisgrund (xlsb) eller artikeldata</div>
   <p class="small mute">Korg: Artikelnr + Antal total R12 ersätter kundens antal. Rabattbrev: ersätter rabatt nu per kalkylgrupp. Dahlpris: brutto och rabattgrupp. Prisgrund: inpris per artikel. Artiklar som inte finns i underlaget läggs till med Dahlpris + prisgrund.</p><div id="iolog" class="small"></div></div></div>`;
  $('#xj', T).onclick = () => KM.exportJusteringsvy(); $('#xr', T).onclick = () => KM.exportRabattbrev(); $('#xa', T).onclick = () => KM.exportVarukorg();
  APP.dropzone($('#dz', T), '.xlsx,.xlsm,.xlsb,.txt,.csv', async files => {
    const log = []; const c = Array.isArray(D.cols) ? D.cols.reduce((o, k, i) => (o[k] = i, o), {}) : D.cols;
    for (const f of files) {
      try {
        if (/\.txt$/i.test(f.name)) { const txt = new TextDecoder('windows-1252').decode(await f.arrayBuffer()); const rb = KAMENG.parseRabattbrev(txt); const n = Object.keys(rb).length; if (!n) throw new Error('inga rader i rabattbrevsformat'); D.rab = Object.fromEntries(Object.entries(rb).map(([k, v]) => [k, v[1]])); for (const [k, v] of Object.entries(rb)) if (!D.kgn[k]) D.kgn[k] = v[0]; log.push(`${f.name}: rabattbrev med ${n} grupper ersätter rabatt nu`); continue; }
        const book = await APP.readBook(f);
        for (const [sn, aoa] of Object.entries(book)) {
          const hi = aoa.findIndex(r => r && r.some(v => /^(artikelnr|artnr|rsknr)$/i.test(String(v || '').trim()))); if (hi < 0) continue;
          const h = aoa[hi].map(v => String(v || '').trim().toLowerCase()); const ci = rx => h.findIndex(x => rx.test(x));
          const iA = ci(/^(artikelnr|artnr|rsknr)$/), iQ = ci(/antal.*r12|antal sålda|^antal/), iBen = ci(/^(artikel|benämn|benämning)$/), iPg = ci(/^prisgrund/), iKg = ci(/^(kalkylgrp|kalkylgrupp nr|kalkylgr|rabgr|kalkgr)/), iBr = ci(/^(gnp|brutto)/);
          const idx = new Map(D.arts.map((a, i) => [a[c.artnr], i])); let upd = 0, added = 0;
          if (iQ >= 0) for (const a of D.arts) a[c.antalKund] = 0;
          for (let i = hi + 1; i < aoa.length; i++) { const r = aoa[i]; if (!r || r[iA] == null) continue; const A = String(r[iA]).trim(); let j = idx.get(A);
            if (j == null) { if (iQ < 0 || !(+r[iQ] > 0)) continue; D.arts.push(j = [A, iBen >= 0 ? r[iBen] : '', '', '', '', 'LAG', 0, null, 0, null, null, 0, 0]); j = D.arts.length - 1; idx.set(A, j); added++; }
            const a = D.arts[j];
            if (iQ >= 0) a[c.antalKund] = +r[iQ] || 0; if (iPg >= 0 && r[iPg] != null) a[c.pgNu] = +r[iPg] || 0; if (iKg >= 0 && r[iKg]) a[c.kgNu] = String(r[iKg]).trim(); if (iBr >= 0 && r[iBr] != null) a[c.bruttoNu] = +r[iBr] || 0; if (iBen >= 0 && !a[c.ben]) a[c.ben] = r[iBen]; upd++; }
          log.push(`${f.name} / ${sn}: ${upd} artiklar uppdaterade${added ? `, ${added} nya` : ''}${iQ >= 0 ? ' (kundens antal R12 ersatt)' : ''}${iPg >= 0 ? ' (prisgrund)' : ''}${iBr >= 0 ? ' (brutto)' : ''}${iKg >= 0 ? ' (kalkylgrupp)' : ''}`);
        }
      } catch (e) { log.push(`${f.name}: ${e.message}`); }
    }
    M = KAMENG.prepare(D); recalc(); S.src = 'egen'; $('#iolog', T).innerHTML = log.map(l => `<div>${esc(l)}</div>`).join(''); APP.toast('Underlaget uppdaterat – siffrorna är omräknade');
  });
}
KM.onData = () => {};
}
