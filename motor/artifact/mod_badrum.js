/* mod_badrum.js – kravtext (mått, material, funktion, miljö) → Alterna utan artikelnummer i handlingen */
{
const { esc, kr, nf0, $ } = APP;
const B = APP.mods.badrum = {};
const S = B.st = { serie: APP.load('alternaSerie', ['ISE', 'ARI', 'RAY', 'LUSSO', 'PICTO', 'BASIC']), reqs: null, src: 'Ryttargården Kv. 2A – våtrumsuppställning A-46-4-101 (UTRUSTNING)', ai: {} };
// Ur våtrumsuppställningen (förteckning UTRUSTNING), antal ur Dahls manuella facit (ritningen redovisar typrum, inte antal)
const DEMO = [
  { nr: '11', krav: 'Spegel RWC, infälld, mått enligt ritning I 01', antal: 31, facit: '8948526' },
  { nr: '12', krav: 'Spegel WC, infälld, mått enligt ritning K 03', antal: 30, facit: '8948526' },
  { nr: '15', krav: 'Toalettrulleshållare, typ Beslagdesign Base 200, el. likv.', antal: 61, facit: '8920499' },
  { nr: '16', krav: 'Handdukskrok, typ Beslagdesign Base 200 4-krok, el. likv.', antal: 61, facit: '8920498' },
  { nr: '17', krav: 'Handukstork, typ Hafa Go 1509635, el. likv.', antal: 61, facit: '8753247' },
  { nr: '19', krav: 'Kommod INR, typ Core Solid XS, b=60 cm, slät lucka, kulör "Warm Clay", vitt porslin. Eller likv.', antal: 30, facit: '8912079' },
  { nr: '20', krav: 'Spegelskåp INR, typ Stage, b=60 cm, integrerad belysning och eluttag, kulör "Warm Clay". Eller likv.', antal: 30, facit: '8912081' },
  { nr: '21', krav: 'Kommod INR, typ Core Solid XS, b=50 cm, slät lucka, kulör "Warm Clay", vitt porslin. Eller likv.', antal: 31, facit: '8912079' },
  { nr: '22', krav: 'Spegelskåp INR, typ Stage, b=50 cm, integrerad belysning och eluttag, kulör "Warm Clay". Eller likv.', antal: 31, facit: '8946360' },
  { nr: 'DV', krav: 'Duschvägg, typ INR Linc Angle, el. likv. (typrumsbeskrivning)', antal: 31, facit: '7333529' }
];
const CATS = [
  { k: 'Spegelskåp', re: /spegelsk[åa]p/i, need: ['SPSK'], pref: ['AQ'] },
  { k: 'Spegel', re: /\bspegel\b/i, need: ['SPEGEL'], not: ['SPEGELD', 'SPEGELSK', 'SPEGELH', 'SPSK'], pref: ['BASIC'] },
  { k: 'Kommod', re: /kommod/i, need: ['KMD'], pref: ['AQU', 'TS1'] },
  { k: 'Handdukstork', re: /handd?u?k?s?tork|handukstork/i, need: ['TORK'], pref: ['ELTORK', '4K'] },
  { k: 'Krok', re: /krok/i, need: ['KROK'], pref: [] },
  // reservhållaren är en egen artikel och ska inte bli en vanlig rullhållare (Alterna skriver RESERVPAPPH., RESV.PAPPHÅLL, RESERVHÅLL)
  { k: 'Reservpappershållare', re: /reserv\w*(papp|rull|håll)/i, needRe: /RES(ERV|V\.)\S*(PAPP|HÅLL)/, not: ['DEL', 'KBN'], pref: [] },
  { k: 'Toalettrullehållare', re: /toalettrull|wc-?papp|pappershåll/i, need: ['PAPPHÅL'], not: ['RESERV', ' ML '], pref: [] },
  { k: 'Duschvägg', re: /dusch(vägg|hörna)/i, need: ['DHÖRN'], pref: ['KLAR', 'RAK'] },
  // fler delar av en våtrumsuppställning som Alternas register har (WC-stolar och blandare har det inte: manuell hantering)
  { k: 'Duschset', num: true, re: /duschset|duschsystem|duschpaket/i, need: ['DUSCHSET'], not: ['FÄSTE', 'VASKA'], pref: [] },
  { k: 'Takdusch', num: true, re: /takdusch|huvuddusch|regndusch/i, need: ['TAKDUSCH'], not: ['SLANG', 'FÄSTE', 'ANSL'], pref: [] },
  { k: 'Handdusch', num: true, re: /handdusch|duschhandtag/i, need: ['HANDDUSCH'], not: ['FÄSTE', 'HÅLLARE', 'SLANG'], pref: [] },
  { k: 'Duschslang', num: true, re: /duschslang/i, need: ['DUSCHSLANG'], pref: [] },
  { k: 'Duschstång', num: true, re: /duschstång|glidstång/i, need: ['DUSCHSTÅNG'], pref: ['BASIC'] },
  { k: 'Handduksstång', num: true, re: /handduks?stång|hd-stång/i, need: ['STÅNG'], not: ['DUSCH'], pref: [] },
  { k: 'WC-borste', num: true, re: /wc-?borst|toalettborst/i, need: ['BORSTE'], not: ['UTBYTES'], pref: [] },
  { k: 'Tvålkopp', num: true, re: /tvål(kopp|korg|hållare|fat)/i, need: ['TVÅL'], pref: [] },
  { k: 'Hylla', num: true, re: /\bhylla\b|glashylla|duschhylla/i, need: ['HYLL'], not: ['FÄSTE', 'BESLAG', 'SPSK', 'KMD', 'BYGEL'], pref: [] }
];
// Utrustningsförteckningen på en ritning: "nr  benämning, typ …" med fortsättningsrader under. Raderna läses som
// textsegment (en rad i PDF:en delas där det är långt mellanrum), så att måttsiffror och rumsbeteckningar som råkar stå
// på samma höjd i ritningen inte blandas in i texten.
function utrustning(items) {
  const seg = []; const rader = {};
  // rader: poster med (nästan) samma baslinje, oberoende av teckenhöjd
  const alla = items.filter(it => it.str && it.str.trim()).map(it => { const h = Math.abs(it.transform[3]) || 8; return { x: it.transform[4], y: it.transform[5], w: it.width || it.str.length * h * .5, h, s: it.str }; }).sort((a, b) => b.y - a.y);
  let rad = null; alla.forEach(it => { if (rad && rad.y - it.y < Math.min(rad.h, it.h) * .3) rad.r.push(it); else { rad = { y: it.y, h: it.h, r: [it] }; rader[Object.keys(rader).length] = rad.r; } });
  Object.values(rader).forEach(r => { r.sort((a, b) => a.x - b.x); let c = null;
    r.forEach(it => { if (c && it.x - c.x1 < c.h * 3.2 && !(/^\d{1,2}$/.test(it.s.trim()) && it.x - c.x1 > c.h * .8)) { c.t += (it.x - c.x1 > c.h * .15 ? ' ' : '') + it.s; c.x1 = it.x + it.w; } else { c = { x: it.x, x1: it.x + it.w, y: it.y, h: it.h, t: it.s }; seg.push(c); } }); });
  seg.forEach(g => g.t = g.t.replace(/\s+/g, ' ').trim());
  const START = /^(\d{1,2})\s+([A-ZÅÄÖ][a-zåäö]{3,}.*)$/;
  const ut = [];
  seg.forEach(g => { const m = START.exec(g.t); if (!m) return;
    const tx = g.x + (g.t.indexOf(m[2]) / Math.max(1, g.t.length)) * (g.x1 - g.x);
    const fort = seg.filter(o => o !== g && o.y < g.y && g.y - o.y < g.h * 3.4 && o.x > tx - g.h && o.x < tx + g.h * 4 && !START.test(o.t) && !/^\d/.test(o.t)).sort((a, b) => b.y - a.y);
    // fortsättningen tar slut vid nästa nummer i samma spalt
    const nasta = seg.filter(o => o !== g && START.test(o.t) && o.y < g.y && Math.abs(o.x - g.x) < g.h * 3).reduce((m2, o) => Math.max(m2, o.y), -Infinity);
    const krav = [m[2], ...fort.filter(o => o.y > nasta).map(o => o.t)].join(' ').replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
    ut.push({ nr: +m[1], krav, antal: null, x: g.x, h: g.h, ok: CATS.some(c => c.re.test(krav)) || /\btyp\b|likv|fabrikat/i.test(krav) });
  });
  // en rad utan fabrikat ("Duschdraperistång") hör till förteckningen om den står i samma nummerspalt som de andra
  const spalt = ut.filter(r => r.ok);
  return ut.filter(r => r.ok || spalt.some(o => Math.abs(o.x - r.x) < r.h * .5 && Math.abs(o.h - r.h) < .5)).map(({ nr, krav, antal }) => ({ nr, krav, antal }));
}
B.utrustning = utrustning;
function attrs(t) {
  const a = { b: null, el: /eluttag|el-uttag/i.test(t), bel: /belysning/i.test(t), krok: (/(\d)-krok/i.exec(t) || [])[1], borst: /base 200|borstad|rostfri/i.test(t), mm: (/(\d{2,3})\s?[x×]\s?(\d{2,3})/.exec(t) || null) };
  const b = /b\s?=\s?(\d{2,3})\s?cm/i.exec(t); if (b) a.b = +b[1];
  return a;
}
function match(req) {
  const cat = CATS.find(c => c.re.test(req.krav)); if (!cat) return { cat: null, cands: [], why: 'Okänd produktkategori – manuell hantering' };
  const A = attrs(req.krav);
  const pool = APP.data.alterna.filter(a => (cat.need || []).every(n => a[1].includes(n)) && (!cat.needRe || cat.needRe.test(a[1])) && !(cat.not || []).some(n => a[1].includes(n)));
  const scored = pool.map(a => {
    const n = a[1]; let s = 0; const why = [];
    for (const p of cat.pref) if (n.includes(p)) { s += 2; why.push(p); }
    if (A.b) { if (new RegExp('\\b' + A.b + '(?!\\d)').test(n)) { s += 6; why.push('bredd ' + A.b + ' cm'); } else s -= 6; }
    // spegelskåp: "+EL" = eluttag, "BEL"/"BELRAMP"/"LED" = belysning; "+BEL+EL" har båda
    if (cat.k === 'Spegelskåp') { const hasEl = /\+EL\b/.test(n), hasBel = /BEL|LED/.test(n);
      if (A.bel) { if (hasBel) { s += 5; why.push('integrerad belysning'); } else why.push('belysning saknas i benämningen'); }
      if (A.el) { if (hasEl) { s += 4; why.push('eluttag'); } else why.push('eluttag ej i benämningen – kontrollera'); } }
    if (A.krok && new RegExp('\\b' + A.krok + ' ?KROK').test(n)) { s += 4; why.push(A.krok + '-krok'); }
    if (A.borst && /BORST/.test(n)) { s += 2; why.push('borstat'); }
    if (cat.k === 'Spegel' && /900\s?X\s?450/.test(n)) { s += 1; why.push('standardmått 900×450'); }
    if (cat.k === 'Duschvägg' && /80X80/.test(n)) { s += 1; why.push('80×80'); }
    if (/MVIT|VIT/.test(n) && /vit/i.test(req.krav)) { s += 1; why.push('vit'); }
    if (cat.num) for (const t of new Set((req.krav.match(/\b\d{2,4}\b/g) || []))) if (new RegExp('(^|\\D)' + t + '(?!\\d)').test(n)) { s += 3; why.push('mått ' + t); }
    if (cat.num) { if (/krom/i.test(req.krav) && /KROM|KRO\b/.test(n)) { s += 1; why.push('krom'); } if (/borstad|rostfri/i.test(req.krav) && /BRF|BORST|RFR/.test(n)) { s += 2; why.push('borstat'); } }
    const ser = S.serie.find(t => new RegExp('(^|\\s)(AL |ALTERNA |A )?' + t + '\\d?(\\s|$)').test(n)); if (ser) { s += 1.5 - S.serie.indexOf(ser) * 0.1; why.push('föredragen serie ' + ser); }
    return { a, s, why };
  }).sort((x, y) => y.s - x.s || x.a[4] - y.a[4]);
  return { cat: cat.k, attrs: A, cands: scored.slice(0, 4), pool: pool.length };
}
B.match = match;
// stämmer facit-artikeln själv med kravet? (kategori och bredd) – annars är det troligen fel RSK i facit
B.facitCheck = (r, m) => { const f = APP.art(r.facit); if (!f) return 'RSK finns inte i Alterna-registret'; const cat = CATS.find(c => c.k === m.cat);
  if (cat && (!(cat.need || []).every(n => f[1].includes(n)) || (cat.needRe && !cat.needRe.test(f[1])))) return 'artikeln är inte en ' + m.cat.toLowerCase() + ' (' + f[1] + ')';
  if (m.attrs && m.attrs.b && !new RegExp('\\b' + m.attrs.b + '(?!\\d)').test(f[1])) return 'fel bredd – artikeln är ' + ((/\b(\d{2})(?!\d)/.exec(f[1]) || [])[1] || '?') + ' cm, kravet ' + m.attrs.b + ' cm';
  return null; };
// en rad som motorn (API) svarar med: förslag, kandidater och jämförelse mot facit
B.row = r => { const m = match(r); const pick = m.cands[0] && m.cands[0].a; const out = { nr: r.nr || null, krav: r.krav, antal: r.antal || 1, kategori: m.cat, tolkat: m.attrs || {}, forslag: pick ? { rsk: pick[0], benamning: pick[1], varfor: m.cands[0].why } : null,
    kandidater: m.cands.slice(1).map(c => ({ rsk: c.a[0], benamning: c.a[1], varfor: c.why })) };
  if (r.facit) { const f = APP.art(r.facit); const fel = B.facitCheck(r, m); out.facit = { rsk: r.facit, benamning: f ? f[1] : null, stammer: !!pick && pick[0] === r.facit, fel: !!fel, orsak: fel || (pick && pick[0] !== r.facit ? 'annat val – facit uppfyller också kravet' : null) }; }
  return out; };
B.demo = () => DEMO.map(B.row);

B.render = (el) => {
  if (!APP.waitData(el)) return;
  const reqs = S.reqs || (S.showEx ? DEMO : []); const cust = APP.customers[0];
  const res = reqs.map(r => { const m = match(r); const pick = S.ai[r.nr] ? APP.art(S.ai[r.nr]) : (m.cands[0] && m.cands[0].a); const p = pick ? APP.price(pick, cust, r.antal || 0) : null; return { r, m, pick, p }; });
  const tot = res.reduce((s, x) => s + (x.p ? x.p.summa : 0), 0);
  const diff = res.filter(x => x.r.facit && x.pick && x.pick[0] !== x.r.facit && !(S.facitOk || {})[x.r.nr]);
  const facitCheck = x => B.facitCheck(x.r, x.m);
  el.innerHTML = `<div class="head"><div><h1>Badrum → Alterna</h1><p>Byggbeskrivningen anger andra fabrikat och inga Dahl-artikelnummer. Kraven (bredd, funktion, belysning/eluttag, finish) tolkas och matchas mot Alternas sortiment. Likvärdighet fastställs aldrig automatiskt – varje rad granskas.</p></div>
   <span class="drop" id="dz" style="padding:8px 12px">Egen beskrivning (PDF)</span><button id="bex">Visa exempel (Ryttargården)</button></div>
  <div class="grid g3"><div class="card kpi"><div class="v">${res.length}</div><div class="l">kravrader · ${esc(S.src)}</div></div><div class="card kpi"><div class="v">${res.filter(x => x.pick).length}</div><div class="l">med Alterna-förslag (${APP.data.alterna.length} Alterna-artiklar i registret)</div></div><div class="card kpi"><div class="v">${kr(tot)}</div><div class="l">netto, ${esc(cust.namn.split(' (')[0])}</div></div></div>
  ${diff.length && !S.reqs ? `<div class="note"><b>Jämfört med ert manuella facit skiljer ${diff.length} rad${diff.length > 1 ? 'er' : ''}:</b><table style="margin-top:6px"><tbody>${diff.map(x => { const f = APP.art(x.r.facit); const fel = facitCheck(x); return `<tr><td><b>Rad ${esc(x.r.nr)}</b></td><td class="small">Facit ${esc(x.r.facit)} "${esc(f ? f[1] : 'okänt')}"<br>${fel ? '<span class="tag t-bad">Troligen fel RSK i facit</span> ' + esc(fel) : '<span class="tag t-warn">Annat val</span> facit uppfyller också kravet'}</td><td class="small">Förslag ${esc(x.pick[0])} "${esc(x.pick[1])}"</td><td style="white-space:nowrap"><button data-fac="${esc(x.r.nr)}" data-rsk="${esc(x.r.facit)}">Använd facit</button> <button data-keep="${esc(x.r.nr)}">Behåll förslag</button></td></tr>`; }).join('')}</tbody></table></div>` : ''}
  <div class="card scroll" style="padding:0;margin-top:12px"><table class="stack"><thead><tr><th>Nr</th><th>Krav ur handlingen</th><th>Tolkat</th><th>Alterna-förslag</th><th>Andra kandidater</th><th class="n">Antal</th><th class="n">Netto</th><th></th></tr></thead><tbody>
  ${res.map(x => `<tr data-nr="${esc(x.r.nr)}"><td><b>${esc(x.r.nr)}</b></td><td class="small">${esc(x.r.krav)}</td><td class="small">${esc(x.m.cat || '–')}${x.m.attrs && x.m.attrs.b ? '<br>b = ' + x.m.attrs.b + ' cm' : ''}${x.m.attrs && x.m.attrs.el ? '<br>eluttag' : ''}${x.m.attrs && x.m.attrs.bel ? '<br>belysning' : ''}</td>
   <td>${x.pick ? `<span class="mono">${esc(x.pick[0])}</span> ${esc(x.pick[1])}<div class="small mute">${esc((x.m.cands[0] && x.m.cands[0].a === x.pick ? x.m.cands[0].why : ['AI-val']).join(', '))}</div>${x.r.facit ? (x.r.facit === x.pick[0] ? '<span class="tag t-ok">= facit</span>' : '<span class="tag t-warn">≠ facit ' + esc(x.r.facit) + '</span>') : ''}` : '<span class="tag t-bad">Ingen kandidat</span>'}<div data-aio class="small"></div></td>
   <td class="small">${x.m.cands.slice(1, 4).map(c => `<div><span class="mono">${esc(c.a[0])}</span> ${esc(c.a[1])}</div>`).join('')}</td>
   <td class="n"><input type="number" value="${x.r.antal ?? ''}" data-n style="width:70px"></td><td class="n">${x.p ? kr(x.p.summa) : '–'}</td><td><button data-ai>AI-granska</button></td></tr>`).join('')}
  </tbody></table></div>
  <div class="row small" style="margin-top:8px"><label>Föredragna Alterna-serier vid lika poäng <input id="serie" value="${esc(S.serie.join(', '))}" style="min-width:320px"></label></div>
  <p class="small mute">Antal i demot kommer från er manuella sammanställning (Ryttargården 2A) – planritningarna redovisar våtrumstyper, inte utrustningsnummer per rum. Viktigt: föreslagna alternativ måste kontrolleras mot samtliga tekniska, estetiska och miljömässiga krav.</p>
  <div class="row"><button id="csv">Exportera (CSV)</button></div>`;
  el.querySelectorAll('tr[data-nr]').forEach(tr => {
    const nr = tr.dataset.nr; const x = res.find(z => z.r.nr === nr);
    tr.querySelector('[data-n]').onchange = e => { const list = S.reqs || (S.reqs = DEMO.map(r => ({ ...r }))); list.find(r => r.nr === nr).antal = +e.target.value; B.render(el); };
    tr.querySelector('[data-ai]').onclick = () => aiReview(x, tr.querySelector('[data-aio]'), el);
  });
  $('#serie', el).onchange = e => { S.serie = e.target.value.toUpperCase().split(/[\s,]+/).filter(Boolean); APP.save('alternaSerie', S.serie); B.render(el); };
  { const bx = $('#bex', el); if (bx) bx.onclick = () => { S.showEx = true; S.reqs = null; B.render(el); }; }
  el.querySelectorAll('[data-fac]').forEach(b => b.onclick = () => { S.ai[b.dataset.fac] = b.dataset.rsk; (S.facitOk = S.facitOk || {})[b.dataset.fac] = 1; B.render(el); });
  el.querySelectorAll('[data-keep]').forEach(b => b.onclick = () => { (S.facitOk = S.facitOk || {})[b.dataset.keep] = 1; B.render(el); });
  $('#csv', el).onclick = () => APP.download('alterna_matchning.csv', APP.csv([['Nr', 'Krav', 'Kategori', 'RSK', 'Alterna', 'Antal', 'Netto', 'Facit RSK'], ...res.map(x => [x.r.nr, x.r.krav, x.m.cat, x.pick && x.pick[0], x.pick && x.pick[1], x.r.antal, x.p && Math.round(x.p.summa), x.r.facit || ''])]), 'text/csv');
  APP.dropzone($('#dz', el), '.pdf', async files => {
    const doc = await APP.openPdf(files[0]); const reqs = [];
    for (let i = 1; i <= doc.numPages; i++) reqs.push(...utrustning((await (await doc.getPage(i)).getTextContent()).items));
    // samma förteckning kan stå på flera blad
    const sett = new Set(); for (let k = reqs.length - 1; k >= 0; k--) { const n = reqs[k].nr + '|' + reqs[k].krav; if (sett.has(n)) reqs.splice(k, 1); else sett.add(n); }
    reqs.sort((x, y) => x.nr - y.nr);
    if (!reqs.length) { APP.toast('Hittade ingen utrustningsförteckning i PDF:en'); return; }
    S.reqs = reqs; S.src = files[0].name; S.ai = {}; B.render(el);
  });
};
async function aiReview(x, out, root) {
  const ai = await APP.ai; if (!ai) { out.textContent = 'AI-granskning är inte tillgänglig i den här vyn.'; return; }
  out.textContent = 'Granskar …';
  const pool = APP.data.alterna.filter(a => (x.m.cands || []).some(c => c.a[0] === a[0])).concat(x.m.cands.length ? [] : APP.data.alterna.slice(0, 0));
  const cands = (x.m.cands || []).map(c => c.a);
  try {
    const r = await ai.json(`Du är teknisk säljare på Dahl. Kravtext ur en byggbeskrivning:\n"${x.r.krav}"\nVälj den Alterna-artikel ur listan som bäst uppfyller kraven (mått, funktion, belysning/eluttag, finish, våtrum). Svara JSON {"rsk":"...","uppfyller":["..."],"avviker":["..."],"granska":"..."}.\nKandidater (RSK;benämning):\n${cands.map(a => a[0] + ';' + a[1]).join('\n')}`, { modelTier: 'quick' });
    if (r && APP.art(r.rsk) && cands.some(a => a[0] === r.rsk)) { S.ai[x.r.nr] = r.rsk; }
    out.innerHTML = `<div class="note" style="margin:4px 0">${r && r.uppfyller ? '<b>Uppfyller:</b> ' + esc(r.uppfyller.join(', ')) + '<br>' : ''}${r && r.avviker && r.avviker.length ? '<b>Avviker:</b> ' + esc(r.avviker.join(', ')) + '<br>' : ''}${esc(r && r.granska || '')}</div>`;
    setTimeout(() => B.render(root), 1600);
  } catch (e) { out.textContent = e.code === 'not_granted' ? 'AI-granskning nekades.' : 'Kunde inte granska just nu.'; }
}
B.onData = () => B.render($('#main'));
}
