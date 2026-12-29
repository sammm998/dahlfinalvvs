/* mod_m3order.js – M3-flödet och orderläggningen.
   M3-flödet: fältkatalogen ur mappningsboken, nattens fil (för hand eller från integrationen med nyckel), körningarna
   och vad M3 vet om varje kund. Orderläggningen: kund, artiklar med kundens pris, smarta förslag med skäl, kreditkoll
   mot M3 och orderfilen. Allt läses och skrivs mot servern; inga påhittade siffror. */
{
const { esc, $ } = APP;
const kr = n => n == null ? '–' : (Math.round(Number(n) * 100) / 100).toLocaleString('sv-SE', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' kr';
const krh = n => n == null ? '–' : Math.round(Number(n)).toLocaleString('sv-SE') + ' kr';
const m3 = (m, p, b) => APP.crm(m, p, b, '/api/crm/m3');
const ord = (m, p, b) => APP.crm(m, p, b, '/api/order');
const fail = (el, e) => { el.innerHTML = '<div class="card"><h3>Kunde inte läsa</h3><p class="mute">' + esc(e.message) + '</p></div>'; };
const toastErr = e => APP.toast(e.message || 'Något gick fel');
const datum = iso => iso ? new Date(iso).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' }) : '–';
// ett datum eller en text räknas inte upp (fx.js räknar .kpi .v): den står i .vt
const kpi = (v, l, ikon, ton) => `<div class="card kpi ck ${ton || ''}"><span class="ck-i">${ikon}</span><span class="kvv"><span class="${/^[\d\s\u00a0]+$/.test(String(v)) ? 'v' : 'vt'}">${esc(String(v))}</span></span><span class="l">${esc(l)}</span></div>`;
const nar = iso => { if (!iso) return 'aldrig'; const d = new Date(iso), i = new Date(); const t = d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === i.toDateString() ? 'i dag ' + t : d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' }) + ' ' + t; };
const sparrTag = (s, t) => s >= 2 ? `<span class="tag t-bad">${esc(t || 'Helt spärrad')}</span>` : s === 1 ? `<span class="tag t-warn">${esc(t || 'Delvis spärrad')}</span>` : `<span class="tag t-ok">${esc(t || 'Ej spärrad')}</span>`;
let ROLL = null;
async function roll() {
  if (ROLL !== null) return ROLL;
  try { ROLL = (await APP.crm('GET', '/prisanpassning/granser')).din.roll || ''; } catch (e) { ROLL = ''; }
  return ROLL;
}
async function ladda(url, fil, falt = 'fil') {
  const fd = new FormData(); fd.append(falt, fil);
  const r = await fetch(url, { method: 'POST', headers: APP.token ? { Authorization: 'Bearer ' + APP.token } : {}, body: fd });
  const j = await r.json().catch(() => ({}));
  if (r.status === 403) throw new Error('Din roll får inte göra det här.');
  if (!r.ok) throw new Error(typeof j.detail === 'string' ? j.detail : 'Det gick inte (' + r.status + ').');
  return j;
}
async function hamtaFil(url, namn) {
  const r = await fetch(url, { headers: APP.token ? { Authorization: 'Bearer ' + APP.token } : {} });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.detail || 'Det gick inte (' + r.status + ').'); }
  const b = await r.blob(), a = document.createElement('a');
  a.href = URL.createObjectURL(b); a.download = namn; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function dialog(titel, html) {
  const d = document.createElement('dialog'); d.className = 'm3dlg';
  d.innerHTML = `<div class="m3dlg-h"><h3>${esc(titel)}</h3><button class="ghost" data-stang>✕</button></div><div class="m3dlg-b">${html}</div>`;
  document.body.appendChild(d); d.showModal();
  d.querySelector('[data-stang]').onclick = () => d.close();
  d.addEventListener('close', () => d.remove());
  return d;
}

// =========================================================================================== M3-flödet
const M = { q: '', sparr: false, faltQ: '' };

function resultat(r) {
  const fl = (r.for_langa || []).slice(0, 8);
  return `<div class="m3res ${r.prov ? 'prov' : ''}">
    <h4>${r.prov ? 'Provläsning – inget sparat' : 'Inläst'} · ${r.rader} rader ${r.rubrik ? '(rubrikrad)' : '(utan rubrik, efter löpnummer)'}</h4>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <span class="tag t-ok">${r.nya} nya</span><span class="tag t-info">${r.andrade} ändrade</span><span class="tag">${r.oforandrade} oförändrade</span>
      <span class="tag">${r.falt_andringar} fältändringar</span><span class="tag">${r.kolumner} kolumner kända</span>
      ${r.n_fel ? `<span class="tag t-bad">${r.n_fel} fel</span>` : ''}${(r.okanda || []).length ? `<span class="tag t-warn">${r.okanda.length} okända kolumner</span>` : ''}</div>
    ${(r.okanda || []).length ? `<p class="small"><b>Okända kolumner</b> (sparas inte): ${r.okanda.map(esc).join(', ')}</p>` : ''}
    ${(r.saknas || []).length ? `<p class="small"><b>Nattliga fält som inte fanns i filen:</b> ${r.saknas.slice(0, 30).map(esc).join(', ')}${r.saknas.length > 30 ? ' …' : ''}</p>` : ''}
    ${fl.length ? `<p class="small"><b>Längre än fältlängden</b> (sparas ändå): ${fl.map(x => esc(x.etikett) + ' ' + x.rader + ' st').join(', ')}</p>` : ''}
    ${(r.fel || []).length ? `<details><summary>Fel (${r.n_fel})</summary><ul class="small">${r.fel.slice(0, 40).map(f => `<li>Rad ${f.rad}${f.kund ? ' · kund ' + esc(f.kund) : ''}: ${esc(f.fel)}</li>`).join('')}</ul></details>` : ''}
    ${(r.exempel || []).length ? `<details ${r.prov ? 'open' : ''}><summary>Exempel på ändringar</summary>${r.exempel.slice(0, 10).map(x => `<div class="small" style="padding:4px 0;border-bottom:1px solid var(--hair)"><b>${esc(x.kund)}</b> ${esc(x.namn || '')}: ${x.andringar.map(a => `${esc(a.etikett)} <s>${esc(a.fore || '–')}</s> → <b>${esc(a.efter || '–')}</b>`).join(' · ')}</div>`).join('')}</details>` : ''}
  </div>`;
}

async function m3vy(el) {
  let kat, kor, kon, ny = null;
  const admin = (await roll()) === 'admin';
  try { [kat, kor, kon] = await Promise.all([m3('GET', '/katalog'), m3('GET', '/korningar'), m3('GET', '/konton?limit=60&q=' + encodeURIComponent(M.q) + (M.sparr ? '&sparr=true' : ''))]); }
  catch (e) { return fail(el, e); }
  if (admin) { try { ny = await m3('GET', '/nyckel'); } catch (e) { ny = null; } }
  const senast = kor.korningar[0];
  const fq = M.faltQ.toLowerCase();
  const falt = kat.falt.filter(f => !fq || [f.m3, f.zc, f.etikett, ...(f.sf || []).map(s => s.api)].join(' ').toLowerCase().includes(fq));
  const regelTxt = r => !r ? '' : r.typ === 'sammanslagning' ? `${r.a} + "${r.sep}" + ${r.b}` : r.typ === 'oversattning' ? Object.entries(r.par || {}).map(([a, b]) => a + '→' + b).join(', ')
    : r.typ === 'datum' ? 'YYYYMMDD → YYYY-MM-DD' : r.typ === 'overordnat' ? 'betalare, annars koncern' : r.typ === 'har_varde' ? 'värde → 1, tomt → 0' : r.text || '';
  el.innerHTML = `
    <div class="head"><div><h2>M3-flödet</h2><p class="lead">Kunddatat M3 skickar varje natt, med samma fält och regler som i Salesforce. Kundkortet i CRM hålls i takt.</p></div>
      <div class="btns"><button id="mMall" class="ghost">Mall (CSV)</button></div></div>
    <div class="grid ckgrid">
      ${kpi(kor.konton.toLocaleString('sv-SE'), 'kunder från M3', '◆', 'navy')}
      ${kpi(kat.n_natt, 'nattliga fält', '☾', 'sky')}
      ${kpi(kat.n_sf, 'Salesforce-fält', '⇄', 'green')}
      ${kpi(nar(senast && senast.at), 'senaste fil', '⏱', senast ? '' : 'orange')}
    </div>
    <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start">
      <div class="card"><h3>Fältkatalogen</h3>
        <p><b>${esc(kat.version)}</b> <span class="tag ${kat.kalla === 'inbyggd' ? 't-warn' : 't-ok'}">${kat.kalla === 'inbyggd' ? 'inbyggd grundkatalog' : 'mappningsbok'}</span></p>
        <p class="small mute">${kat.n} fält: ${kat.n_natt} nattliga, ${kat.n_migrering} bara vid migreringen · ${kat.n_regler} regler mot Salesforce${kat.laddad ? ' · laddad ' + datum(kat.laddad) + (kat.av ? ' av ' + esc(kat.av) : '') : ''}${(kat.otolkade || []).length ? ' · <b>' + kat.otolkade.length + ' regler kunde inte tolkas</b>' : ''}</p>
        ${kat.kalla === 'inbyggd' ? '<p class="small">Ladda upp integrationens mappningsbok (Excel, "Interface Fields and Mapping") så tas alla fält emot, med löpnummer, ZCUCRM-namn och Salesforce-reglerna.</p>' : ''}
        ${admin ? `<div class="btns"><label class="btn">Ladda upp mappningsbok<input type="file" id="mBok" accept=".xlsx" hidden></label>${kat.kalla !== 'inbyggd' ? '<button id="mBokNoll" class="ghost">Tillbaka till grundkatalogen</button>' : ''}</div>` : '<p class="small mute">Administratören laddar upp mappningsboken.</p>'}
        <details ${M.faltQ ? 'open' : ''}><summary>Visa fälten (${kat.n})</summary>
          <input id="mFq" placeholder="Sök fält, M3-namn eller Salesforce-namn" value="${esc(M.faltQ)}" style="width:100%;margin:8px 0">
          <div class="m3tab"><table class="stack small"><thead><tr><th>#</th><th>M3</th><th>I filen</th><th>Betyder</th><th>Typ</th><th>Salesforce</th></tr></thead><tbody>
          ${falt.map(f => `<tr><td>${f.seq ?? ''}</td><td><code>${esc(f.m3 || '')}</code><div class="mute">${esc(f.tabell || '')}</div></td><td><code>${esc(f.zc)}</code></td><td>${esc(f.etikett)}${f.natt ? '' : ' <span class="tag">migrering</span>'}${f.kommentar ? '<div class="mute">' + esc(f.kommentar) + '</div>' : ''}</td><td>${esc(f.typ || '')}${f.langd ? ' ' + f.langd : ''}</td>
            <td>${(f.sf || []).map(s => `<code>${esc(s.api)}</code>${s.regel ? '<div class="mute">' + esc(regelTxt(s.regel)) + '</div>' : ''}`).join('<br>') || '<span class="mute">–</span>'}</td></tr>`).join('')}
          </tbody></table></div></details>
      </div>
      <div class="card"><h3>Läs in en fil</h3>
        <p class="small mute">Semikolonseparerad som M3 skickar den. Med rubrikrad läses kolumnerna efter namn (ZCUCRM-, M3- eller Salesforce-namnet), utan rubrik efter löpnumret.</p>
        ${admin ? `<div class="row" style="gap:10px;flex-wrap:wrap;align-items:end">
          <label>Fil <input type="file" id="mFil" accept=".csv,.txt"></label>
          <label>Läge <select id="mLage"><option value="natt">Nattlig integration</option><option value="migrering">Engångsmigrering (skapar kontaktpersoner)</option></select></label>
          <button id="mProv" class="ghost">Provläs</button><button id="mLas" class="pri">Läs in</button></div>
        <div id="mRes"></div>` : '<p class="small mute">Administratören läser in filer.</p>'}
        ${admin ? `<h4 style="margin-top:18px">Automatiskt varje natt</h4>
          <p class="small">Integrationen skickar filen till <code>POST ${esc(location.origin)}/api/crm/m3/flode/maskin</code> med nyckeln i huvudet <code>X-M3-Nyckel</code>.</p>
          ${ny && ny.finns ? `<p class="small">Nyckel <code>${esc(ny.borjar)}…</code> skapad ${datum(ny.skapad)}${ny.av ? ' av ' + esc(ny.av) : ''}.</p>` : '<p class="small mute">Ingen nyckel skapad.</p>'}
          <div class="btns"><button id="mNyckel">${ny && ny.finns ? 'Byt nyckel' : 'Skapa nyckel'}</button>${ny && ny.finns ? '<button id="mNyckelDel" class="ghost">Ta bort nyckeln</button>' : ''}</div><div id="mNy"></div>` : ''}
      </div>
    </div>
    <div class="card"><h3>Körningar <span class="badge">${kor.korningar.length}</span></h3>
      ${kor.korningar.length ? `<table class="stack"><thead><tr><th>När</th><th>Källa</th><th>Fil</th><th class="r">Rader</th><th class="r">Nya</th><th class="r">Ändrade</th><th class="r">Fel</th></tr></thead><tbody>
        ${kor.korningar.map(k => `<tr data-kor="${esc(k.id)}" style="cursor:pointer"><td>${datum(k.at)}</td><td>${k.kalla === 'maskin' ? '<span class="tag t-info">integrationen</span>' : esc(k.av || 'för hand')}${k.lage === 'migrering' ? ' <span class="tag">migrering</span>' : ''}</td><td>${esc(k.filnamn)}</td><td class="r">${k.rader}</td><td class="r">${k.nya}</td><td class="r">${k.andrade}</td><td class="r">${k.n_fel || ''}</td></tr>`).join('')}
      </tbody></table>` : '<p class="mute">Ingen fil inläst än.</p>'}</div>
    <div class="card"><h3>Kunder från M3</h3>
      <div class="row" style="gap:10px;flex-wrap:wrap"><input id="mQ" placeholder="Kundnummer eller namn" value="${esc(M.q)}"><label><input type="checkbox" id="mSp" ${M.sparr ? 'checked' : ''}> Bara spärrade</label></div>
      ${kon.konton.length ? `<table class="stack"><thead><tr><th>Kund</th><th>Ort</th><th>Spärr</th><th class="r">Limit</th><th class="r">Tillgängligt</th><th class="r">Förfallet</th><th>Uppdaterad</th></tr></thead><tbody>
        ${kon.konton.map(k => `<tr data-konto="${esc(k.kundnr)}" style="cursor:pointer"><td><b>${esc(k.kundnr)}</b> ${esc(k.namn)}</td><td>${esc(k.ort)}</td><td>${sparrTag(k.sparr, k.sparr_text)}</td><td class="r">${krh(k.limit)}</td><td class="r">${k.tillganglig == null ? '–' : `<span class="${k.tillganglig < 0 ? 'neg' : ''}">${krh(k.tillganglig)}</span>`}</td><td class="r">${k.forfallet ? krh(k.forfallet) : ''}</td><td class="mute">${datum(k.uppdaterad)}</td></tr>`).join('')}
      </tbody></table>` : '<p class="mute">Inga kunder' + (M.q || M.sparr ? ' som matchar.' : ' från M3 än.') + '</p>'}</div>`;
  const rita = () => m3vy(el);
  $('#mMall', el).onclick = () => hamtaFil('/api/crm/m3/mall.csv', 'm3-kundflode-mall.csv').catch(toastErr);
  const fq_ = $('#mFq', el); if (fq_) fq_.onchange = () => { M.faltQ = fq_.value.trim(); rita(); };
  const q = $('#mQ', el); q.onchange = () => { M.q = q.value.trim(); rita(); };
  $('#mSp', el).onchange = e => { M.sparr = e.target.checked; rita(); };
  el.querySelectorAll('[data-konto]').forEach(r => r.onclick = () => kontoKort(r.dataset.konto));
  el.querySelectorAll('[data-kor]').forEach(r => r.onclick = () => korning(r.dataset.kor));
  if (!admin) return;
  $('#mBok', el).onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const k = await ladda('/api/crm/m3/katalog', f); APP.toast(`Mappningsboken inläst: ${k.n} fält, ${k.n_sf} Salesforce-fält.`); rita(); } catch (er) { toastErr(er); }
  };
  const noll = $('#mBokNoll', el); if (noll) noll.onclick = async () => { if (!confirm('Gå tillbaka till den inbyggda grundkatalogen?')) return; try { await m3('DELETE', '/katalog'); rita(); } catch (e) { toastErr(e); } };
  const kor_ = async prov => {
    const f = $('#mFil', el).files[0]; if (!f) return APP.toast('Välj en fil först');
    $('#mRes', el).innerHTML = '<p class="mute">Läser …</p>';
    try { const r = await ladda(`/api/crm/m3/flode?lage=${$('#mLage', el).value}&prov=${prov}`, f); if (prov) $('#mRes', el).innerHTML = resultat(r); else { APP.toast(`${r.rader} rader inlästa`); await rita(); $('#mRes', el) && ($('#mRes', el).innerHTML = resultat(r)); } }
    catch (e) { $('#mRes', el).innerHTML = '<p class="neg">' + esc(e.message) + '</p>'; }
  };
  $('#mProv', el).onclick = () => kor_(true);
  $('#mLas', el).onclick = () => kor_(false);
  $('#mNyckel', el).onclick = async () => {
    if (ny && ny.finns && !confirm('Den gamla nyckeln slutar gälla direkt. Byta?')) return;
    try { const n = await m3('POST', '/nyckel'); $('#mNy', el).innerHTML = `<div class="m3nyckel"><b>Ny nyckel – visas bara nu.</b> Ge den till den som sätter upp integrationen.<code>${esc(n.nyckel)}</code><button class="small" id="mKop">Kopiera</button></div>`;
      $('#mKop', el).onclick = () => navigator.clipboard.writeText(n.nyckel).then(() => APP.toast('Kopierad'), () => APP.toast('Markera och kopiera för hand')); }
    catch (e) { toastErr(e); }
  };
  const del = $('#mNyckelDel', el); if (del) del.onclick = async () => { if (!confirm('Ta bort nyckeln? Integrationen kan inte skicka förrän en ny skapas.')) return; try { await m3('DELETE', '/nyckel'); rita(); } catch (e) { toastErr(e); } };
}

async function korning(id) {
  let k; try { k = await m3('GET', '/korningar/' + id); } catch (e) { return toastErr(e); }
  dialog('Körning ' + datum(k.at), `${resultat({ ...k, kolumner: k.kolumner, n_fel: (k.fel || []).length, exempel: [], saknas: [] })}
    <h4>Ändrade fält</h4>${k.andringar.length ? `<table class="stack small"><thead><tr><th>Kund</th><th>Fält</th><th>Före</th><th>Efter</th></tr></thead><tbody>${k.andringar.map(a => `<tr><td>${esc(a.kund)}</td><td>${esc(a.etikett)}</td><td><s>${esc(a.fore || '–')}</s></td><td><b>${esc(a.efter || '–')}</b></td></tr>`).join('')}</tbody></table>` : '<p class="mute">Inga ändrade fält (första inläsningen eller samma värden).</p>'}`);
}

function kreditRuta(k, kompakt) {
  const v = k.villkor || {};
  const tg = k.tillganglig;
  const pct = k.limit ? Math.max(0, Math.min(100, Math.round(k.utnyttjat / k.limit * 100))) : 0;
  return `<div class="m3kredit">
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">${sparrTag(k.sparr, k.sparr_text)}${k.temporar ? `<span class="tag t-info">Temporär limit ${krh(k.temporar)} t.o.m. ${esc(k.temporar_tom)}</span>` : ''}${v.ej_restorder ? '<span class="tag">Ej restorder</span>' : ''}${v.kompletta_order ? '<span class="tag">Kompletta order</span>' : ''}</div>
    <div class="m3bar" title="${pct} % av limiten utnyttjad"><i style="width:${pct}%" class="${pct > 90 ? 'hog' : ''}"></i></div>
    <div class="m3kv"><span>Kreditlimit</span><b>${k.limit ? krh(k.limit) : 'ingen angiven'}</b><span>Utnyttjat</span><b>${krh(k.utnyttjat)}</b>
      <span>Tillgängligt</span><b class="${tg != null && tg < 0 ? 'neg' : ''}">${tg == null ? '–' : krh(tg)}</b><span>Förfallet</span><b class="${k.forfallet > 0 ? 'neg' : ''}">${krh(k.forfallet)}</b>
      ${kompakt ? '' : `<span>Ej fakturerat</span><b>${krh(k.ej_fakturerat)}</b><span>Fakturerat ej betalt</span><b>${krh(k.ej_betalt)}</b>`}</div>
    ${kompakt ? '' : `<div class="m3kv small">${[['Betalning', v.betalning], ['Leverans', v.leverans], ['Valuta', v.valuta], ['Prislista', v.prislista], ['Rabattmodell', v.rabattmodell], ['Rabattgrupp', v.rabattgrupp], ['Säljare', v.saljare]].filter(x => x[1]).map(x => `<span>${x[0]}</span><b>${esc(x[1])}</b>`).join('')}</div>
      ${(k.adress || []).length ? `<p class="small mute">${k.adress.map(esc).join(', ')}</p>` : ''}`}
  </div>`;
}

async function kontoKort(kundnr) {
  let a; try { a = await m3('GET', '/konton/' + encodeURIComponent(kundnr)); } catch (e) { return toastErr(e); }
  const namn = (a.falt.find(f => f.m3 === 'OKCUNM') || {}).varde || '';
  const d = dialog(`${kundnr} ${namn}`, `${kreditRuta(a.kredit)}
    <p class="small mute">Uppdaterad ${datum(a.uppdaterad)}${a.overordnat ? ' · överordnat konto ' + esc(a.overordnat) : ''}</p>
    <div class="btns">${a.customer_id ? `<button data-kk="${esc(a.customer_id)}">Öppna kundkortet</button><button class="pri" data-ny="${esc(a.kundnr)}">Ny order</button>` : ''}</div>
    <input id="kkQ" placeholder="Filtrera fälten" style="width:100%;margin:10px 0">
    <div class="m3tab"><table class="stack small"><thead><tr><th>#</th><th>Fält</th><th>Värde</th><th>I Salesforce</th></tr></thead><tbody>
    ${a.falt.map(f => `<tr data-f="${esc((f.etikett + ' ' + f.m3 + ' ' + f.zc + ' ' + f.varde).toLowerCase())}"><td>${f.seq ?? ''}</td><td>${esc(f.etikett)}<div class="mute"><code>${esc(f.m3 || f.zc)}</code></div></td><td>${f.varde === '' || f.varde == null ? '<span class="mute">–</span>' : esc(String(f.varde))}${f.tolkat != null && String(f.tolkat) !== String(f.varde) ? '<div class="mute">' + esc(String(f.tolkat)) + '</div>' : ''}</td>
      <td>${(f.sf || []).map(s => `<code>${esc(s.api)}</code> ${s.varde == null || s.varde === '' ? '<span class="mute">–</span>' : esc(String(s.varde))}`).join('<br>')}</td></tr>`).join('')}
    </tbody></table></div>
    <h4>Ändringar</h4>${a.historik.length ? a.historik.map(h => `<div class="small" style="padding:3px 0;border-bottom:1px solid var(--hair)">${datum(h.at)} · <b>${esc(h.falt)}</b> <s>${esc(h.fore || '–')}</s> → ${esc(h.efter || '–')}</div>`).join('') : '<p class="mute small">Inga ändringar sedan första filen.</p>'}`);
  const q = d.querySelector('#kkQ'); q.oninput = () => d.querySelectorAll('tr[data-f]').forEach(r => { r.hidden = q.value && !r.dataset.f.includes(q.value.toLowerCase()); });
  const kk = d.querySelector('[data-kk]'); if (kk) kk.onclick = () => { d.close(); location.hash = 'crm-kund?id=' + encodeURIComponent(kk.dataset.kk); };
  const nyo = d.querySelector('[data-ny]'); if (nyo) nyo.onclick = () => { d.close(); location.hash = 'order?kund=' + encodeURIComponent(nyo.dataset.ny); };
}

// Kundkortets ruta: det M3 vet om kunden, och en genväg till en ny order.
APP.m3Ruta = async (box, customerId) => {
  if (!box) return;
  let r; try { r = await m3('GET', '/kund/' + encodeURIComponent(customerId)); } catch (e) { box.innerHTML = ''; return; }
  if (!r.finns) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="card m3ruta"><h3>M3 <span class="badge">${esc(r.kundnr)}</span> <span class="small mute">uppdaterad ${datum(r.uppdaterad)}</span></h3>
    ${kreditRuta(r.kredit, true)}<div class="btns"><button class="pri" data-ny>Ny order</button><button class="ghost" data-alla>Alla M3-fält</button></div></div>`;
  box.querySelector('[data-ny]').onclick = () => { location.hash = 'order?kund=' + encodeURIComponent(r.kundnr); };
  box.querySelector('[data-alla]').onclick = () => kontoKort(r.kundnr);
};

// =========================================================================================== Orderläggningen
const O = { kund: null, info: null, rader: [], forslag: [], lev: {}, meddelande: '', id: null, status: 'utkast', nummer: '', sokQ: '', traffar: [], flik: 'ny', lista: null, kredit: null };
const TYPNAMN = { tillbehor: ['Tillbehör', 'Det artikeln behöver'], alternativ: ['Alternativ', 'Samma sak, annat val'], tillsammans: ['Köps ofta tillsammans', 'Ur tidigare order'], brukar: ['Kunden brukar köpa', 'Ur kundens historik'] };
const STATUSNAMN = { utkast: ['Utkast', ''], kreditprovning: ['Kreditprövning', 't-warn'], lagd: ['Lagd', 't-ok'], skickad: ['Skickad till M3', 't-info'], makulerad: ['Makulerad', 't-bad'] };
const statusTag = s => `<span class="tag ${STATUSNAMN[s] ? STATUSNAMN[s][1] : ''}">${esc(STATUSNAMN[s] ? STATUSNAMN[s][0] : s)}</span>`;
const summa = () => O.rader.reduce((s, r) => s + (r.netto == null ? 0 : r.netto * r.antal), 0);
let forslagTimer = null;

function nollstall() { Object.assign(O, { kund: null, info: null, rader: [], forslag: [], lev: {}, meddelande: '', id: null, status: 'utkast', nummer: '', sokQ: '', traffar: [], kredit: null }); }

async function valjKund(k) {
  O.kund = k; O.info = null;
  try { O.info = await ord('GET', '/kund?kundnr=' + encodeURIComponent(k.kundnr || '') + (k.customer_id ? '&customer_id=' + encodeURIComponent(k.customer_id) : '')); } catch (e) { toastErr(e); }
  if (O.info && O.info.kredit && O.info.kredit.adress && !O.lev.adress) O.lev.adress = O.info.kredit.adress.join(', ');
  if (O.info) O.kund = { ...k, kundnr: O.info.kundnr || k.kundnr, namn: O.info.namn || k.namn, customer_id: O.info.customer_id || k.customer_id };
}

function laggTill(a, antal = 1) {
  const fanns = O.rader.find(r => r.artikel === a.artikel);
  if (fanns) fanns.antal += antal; else O.rader.push({ ...a, antal });
  APP.toast(`${a.namn.slice(0, 40)} på ordern`, 1500);
}

function hamtaForslag(el) {
  clearTimeout(forslagTimer);
  forslagTimer = setTimeout(async () => {
    if (!O.rader.length && !(O.kund && O.kund.kundnr)) { O.forslag = []; ritaForslag(el); return; }
    try { O.forslag = (await ord('POST', '/forslag', { kundnr: (O.kund || {}).kundnr || '', customer_id: (O.kund || {}).customer_id || null, rader: O.rader.map(r => ({ artikel: r.artikel, antal: r.antal })) })).forslag; }
    catch (e) { O.forslag = []; }
    ritaForslag(el);
  }, 250);
}

function ritaForslag(el) {
  const box = $('#oForslag', el); if (!box) return;
  if (!O.forslag.length) { box.innerHTML = `<p class="mute small">${O.rader.length ? 'Inga förslag till det som står på ordern.' : 'Lägg en artikel på ordern så föreslås tillbehör, alternativ och det som brukar köpas med.'}</p>`; return; }
  const grupper = {};
  O.forslag.forEach(f => (grupper[f.typ] = grupper[f.typ] || []).push(f));
  const forNamn = nr => { const r = O.rader.find(x => x.artikel === nr); return r ? r.namn.slice(0, 32) : nr; };
  box.innerHTML = Object.keys(TYPNAMN).filter(t => grupper[t]).map(t => `<div class="of-grp of-${t}"><h4>${TYPNAMN[t][0]} <span class="badge">${grupper[t].length}</span> <span class="small mute">${TYPNAMN[t][1]}</span></h4>
    ${grupper[t].map((f, i) => `<div class="of-rad" style="--i:${i}"><div class="of-txt"><b>${esc(f.artikel.namn.slice(0, 70))}</b>${f.artikel.eget_marke ? ' <span class="tag t-ok">eget märke</span>' : ''}
      <div class="small mute">${esc(f.artikel.artikel)} · ${esc(f.rubrik)}${f.for ? ' till ' + esc(forNamn(f.for)) : ''}</div><div class="small">${esc(f.varfor)}</div></div>
      <div class="of-p">${f.artikel.netto == null ? '<span class="mute small">pris saknas</span>' : kr(f.artikel.netto)}<button class="small ${t === 'alternativ' ? 'ghost' : 'pri'}" data-fl="${esc(f.artikel.artikel)}" data-alt="${t === 'alternativ' ? esc(f.for) : ''}">${t === 'alternativ' ? 'Byt' : '+ Lägg till'}</button></div></div>`).join('')}</div>`).join('');
  box.querySelectorAll('[data-fl]').forEach(b => b.onclick = () => {
    const f = O.forslag.find(x => x.artikel.artikel === b.dataset.fl);
    if (b.dataset.alt) { const i = O.rader.findIndex(r => r.artikel === b.dataset.alt); if (i >= 0) { const antal = O.rader[i].antal; O.rader.splice(i, 1, { ...f.artikel, antal }); APP.toast('Bytt till ' + f.artikel.namn.slice(0, 40), 1500); } }
    else laggTill(f.artikel, 1);
    ritaKorg(el); hamtaForslag(el);
  });
}

function ritaKorg(el) {
  const box = $('#oKorg', el); if (!box) return;
  const last = O.status !== 'utkast' && O.status !== 'kreditprovning';
  box.innerHTML = O.rader.length ? `<table class="stack okorg"><thead><tr><th>Artikel</th><th class="r">Antal</th><th class="r">Brutto</th><th class="r">Rabatt</th><th class="r">Ditt pris</th><th class="r">Summa</th><th></th></tr></thead><tbody>
    ${O.rader.map((r, i) => `<tr><td><b>${esc(r.namn.slice(0, 80))}</b>${r.eget_marke ? ' <span class="tag t-ok">eget märke</span>' : ''}<div class="small mute">${esc(r.artikel)}${r.pris_enligt ? ' · ' + esc(r.pris_enligt) : ''}</div></td>
      <td class="r"><input type="number" min="0" step="any" value="${r.antal}" data-antal="${i}" style="width:80px" ${last ? 'disabled' : ''}> <span class="small">${esc(r.enhet || 'st')}</span></td>
      <td class="r">${kr(r.brutto)}</td><td class="r">${r.rabatt_pct ? String(r.rabatt_pct).replace('.', ',') + ' %' : ''}</td><td class="r">${r.netto == null ? '<span class="tag t-warn">pris saknas</span>' : kr(r.netto)}</td>
      <td class="r"><b>${r.netto == null ? '–' : kr(r.netto * r.antal)}</b></td><td>${last ? '' : `<button class="ghost small" data-bort="${i}" title="Ta bort">✕</button>`}</td></tr>`).join('')}
    </tbody><tfoot><tr><td colspan="5" class="r"><b>Summa exkl. moms</b></td><td class="r"><b>${kr(summa())}</b></td><td></td></tr></tfoot></table>` : '<p class="mute">Ordern är tom. Sök fram artiklar ovan, eller ta något kunden brukar köpa.</p>';
  box.querySelectorAll('[data-antal]').forEach(inp => inp.onchange = () => { const v = Number(inp.value); if (v <= 0) O.rader.splice(+inp.dataset.antal, 1); else O.rader[+inp.dataset.antal].antal = v; ritaKorg(el); hamtaForslag(el); });
  box.querySelectorAll('[data-bort]').forEach(b => b.onclick = () => { O.rader.splice(+b.dataset.bort, 1); ritaKorg(el); hamtaForslag(el); });
  const s = $('#oSumma', el); if (s) s.textContent = kr(summa());
  const k = $('#oKreditLive', el);
  if (k && O.info && O.info.kredit && O.info.kredit.limit) {
    const efter = O.info.kredit.utnyttjat + summa(), over = efter > O.info.kredit.limit;
    k.innerHTML = `<span class="tag ${over ? 't-warn' : 't-ok'}">${over ? 'Över kreditlimiten – kreditprövning' : 'Ryms i kreditlimiten'}: ${krh(efter)} av ${krh(O.info.kredit.limit)}</span>`;
  } else if (k) k.innerHTML = '';
}

function kroppen() {
  return { kundnr: (O.kund || {}).kundnr || '', kundnamn: (O.kund || {}).namn || '', customer_id: (O.kund || {}).customer_id || null,
           rader: O.rader.map(r => ({ artikel: r.artikel, antal: r.antal })), leverans: { ...O.lev, datum: O.lev.datum || null }, meddelande: O.meddelande };
}

async function spara() {
  const o = O.id ? await ord('PUT', '/ordrar/' + O.id, kroppen()) : await ord('POST', '/ordrar', kroppen());
  O.id = o.id; O.nummer = o.nummer; O.status = o.status;
  return o;
}

function oppnaOrder(o) {
  nollstall();
  Object.assign(O, { id: o.id, nummer: o.nummer, status: o.status, lev: o.leverans || {}, meddelande: o.meddelande || '', kredit: o.kredit || null,
    kund: { kundnr: o.kundnr, namn: o.kundnamn, customer_id: o.customer_id },
    rader: (o.rader || []).map(r => ({ artikel: r.artikel, namn: r.namn, antal: r.antal, enhet: r.enhet, brutto: r.brutto, netto: r.netto, rabatt_pct: r.rabatt_pct, pris_enligt: r.pris_enligt, eget_marke: r.eget_marke })), flik: 'ny' });
}

async function ordervy(el) {
  const p = APP.hashParams();
  if (p.get('kund') && (!O.kund || O.kund.kundnr !== p.get('kund'))) {
    nollstall(); O.flik = 'ny';
    try { const k = (await ord('GET', '/kunder?q=' + encodeURIComponent(p.get('kund')))).kunder.find(x => x.kundnr === p.get('kund')); if (k) await valjKund(k); } catch (e) { toastErr(e); }
  }
  if (p.get('id') && O.id !== p.get('id')) { try { oppnaOrder(await ord('GET', '/ordrar/' + encodeURIComponent(p.get('id')))); if (O.kund) await valjKund(O.kund); } catch (e) { toastErr(e); } }
  if (O.flik === 'lista') return ordrar(el);
  const last = O.status !== 'utkast' && O.status !== 'kreditprovning';
  const i = O.info, k = i && i.kredit;
  el.innerHTML = `
    <div class="head"><div><h2>Orderläggning</h2><p class="lead">Vanliga order: kunden, artiklarna med kundens pris och det som brukar höra till. Kreditkollen mot M3 görs när ordern läggs.</p></div>
      <div class="btns"><button id="oNy" class="ghost">Ny order</button><button id="oLista">Ordrar</button></div></div>
    <div class="otool">
      <div class="ot-vanster">
        <div class="card"><h3>${O.nummer ? esc(O.nummer) + ' ' + statusTag(O.status) : 'Kund'}</h3>
          ${O.kund ? `<div class="ot-kund"><div><b>${esc(O.kund.namn || 'Kund')}</b> <span class="mute">${esc(O.kund.kundnr || '')}</span>
              ${i ? `<div class="small mute">${i.rabattgrupper ? i.rabattgrupper + ' rabattgrupper' : 'ingen egen rabattmatris'}${i.nettopriser ? ' · ' + i.nettopriser + ' nettopriser' : ''}${i.bonus ? ' · bonus ' + i.bonus + ' %' : ''}</div>` : ''}</div>
              ${last ? '' : '<button class="ghost small" id="oByt">Byt kund</button>'}</div>
            ${k ? kreditRuta(k, true) : `<p class="small mute">${i && !i.m3 ? 'M3 har inte skickat kunden: ingen kreditkoll.' : ''}</p>`}
            <div id="oKreditLive"></div>`
          : `<input id="oKq" placeholder="Sök kund: namn, kundnummer eller org.nr" style="width:100%"><div id="oKlista" class="ot-klista"></div>`}
        </div>
        ${O.kund && !last ? `<div class="card"><h3>Artiklar</h3>
          <div class="row" style="gap:8px"><input id="oAq" placeholder="Sök i katalogen: t.ex. kopparrör 22, wc-stol, golvbrunn" value="${esc(O.sokQ)}" style="flex:1"><button id="oAs" class="pri">Sök</button></div>
          <div id="oTraffar" class="ot-traffar"></div>
          ${i && i.brukar && i.brukar.length ? `<h4>Kunden brukar köpa</h4><div class="ot-chips">${i.brukar.map(b => `<button class="chip" data-br="${esc(b.artikel)}" title="${esc(b.namn)}">${esc(b.namn.slice(0, 34))} <span class="mute">${b.ganger}×</span></button>`).join('')}</div>` : ''}
        </div>` : ''}
        ${O.kund ? `<div class="card"><h3>Ordern <span class="badge" id="oSumma">${kr(summa())}</span></h3><div id="oKorg"></div></div>
        <div class="card"><h3>Leverans</h3>
          <div class="ot-lev">
            <label>Sätt <select data-lev="satt" ${last ? 'disabled' : ''}><option value="leverans" ${O.lev.satt !== 'hamtas' ? 'selected' : ''}>Leverans</option><option value="hamtas" ${O.lev.satt === 'hamtas' ? 'selected' : ''}>Hämtas</option></select></label>
            <label>Leveransdatum <input type="date" data-lev="datum" value="${esc(O.lev.datum || '')}" ${last ? 'disabled' : ''}></label>
            <label class="hel">Adress <input data-lev="adress" value="${esc(O.lev.adress || '')}" ${last ? 'disabled' : ''}></label>
            <label>Mottagare <input data-lev="mottagare" value="${esc(O.lev.mottagare || '')}" ${last ? 'disabled' : ''}></label>
            <label>Kontakt och telefon <input data-lev="kontakt" value="${esc(O.lev.kontakt || '')}" ${last ? 'disabled' : ''}></label>
            <label>Projektmärkning <input data-lev="projektmarkning" value="${esc(O.lev.projektmarkning || '')}" ${last ? 'disabled' : ''}></label>
            <label>Godsmärkning <input data-lev="godsmarkning" value="${esc(O.lev.godsmarkning || '')}" ${last ? 'disabled' : ''}></label>
            <label class="hel">Meddelande <textarea id="oMedd" rows="2" ${last ? 'disabled' : ''}>${esc(O.meddelande)}</textarea></label>
          </div>
          ${O.kredit && O.kredit.skal && O.kredit.skal.length ? `<div class="ot-skal ${O.kredit.niva}"><b>Kreditkollen:</b><ul>${O.kredit.skal.map(s => '<li>' + esc(s) + '</li>').join('')}</ul></div>` : ''}
          <div class="btns">${last ? (O.status === 'lagd' || O.status === 'skickad' ? `<button id="oFil" class="pri">Orderfil till M3</button>${O.status === 'lagd' ? '<button id="oSkickad">Markera skickad</button>' : ''}` : '')
            : `<button id="oSpara">Spara utkast</button><button id="oLagg" class="pri">Lägg order</button>`}</div>
        </div>` : ''}
      </div>
      <div class="ot-hoger">${O.kund && last ? `<div class="card"><h3>${esc(O.nummer)} ${statusTag(O.status)}</h3>
        <p class="small">${O.status === 'lagd' ? 'Ordern är lagd. Hämta orderfilen och läs in den i M3, och markera den skickad.' : O.status === 'skickad' ? 'Ordern är skickad till M3.' : 'Ordern är makulerad.'}</p>
        ${O.kredit && O.kredit.skal && O.kredit.skal.length ? `<div class="ot-skal ${O.kredit.niva}"><b>Kreditkollen:</b><ul>${O.kredit.skal.map(x => '<li>' + esc(x) + '</li>').join('')}</ul></div>` : ''}
        <p class="small mute">${O.rader.length} rader · ${kr(summa())} exkl. moms · loggad i kundens historik i CRM</p></div>`
        : O.kund ? `<div class="card ot-forslag"><h3>Smarta förslag</h3><div id="oForslag"><p class="mute small">Läser …</p></div></div>` : `<div class="card"><h3>Så fungerar det</h3><ol class="small">
        <li>Välj kunden. Kundens rabatter och nettopriser gäller direkt, och M3:s kreditlimit, spärr och förfallet syns.</li>
        <li>Sök artiklar i Dahls katalog. Priset är kundens.</li>
        <li>Förslagen visar tillbehör (rätt dimension), alternativ (Dahls motsvarighet, eget märke, billigare), det som köps tillsammans och det kunden brukar köpa – med skälet.</li>
        <li>Lägg ordern. Spärr och limit prövas mot nattens M3-fil; över limiten går den till kreditprövning hos säljchefen.</li>
        <li>Orderfilen har samma form som CRM:ets och läses in i M3.</li></ol></div>`}</div>
    </div>`;
  const rita = () => ordervy(el);
  $('#oNy', el).onclick = () => { nollstall(); history.replaceState(null, '', location.pathname + location.search + '#order'); rita(); };
  $('#oLista', el).onclick = () => { O.flik = 'lista'; rita(); };
  if (!O.kund) {
    const q = $('#oKq', el), lista = $('#oKlista', el);
    let t = null;
    const sok = async () => {
      try { const r = (await ord('GET', '/kunder?q=' + encodeURIComponent(q.value.trim()))).kunder;
        lista.innerHTML = r.length ? r.map((k, j) => `<button class="ot-krad" data-k="${j}"><b>${esc(k.namn)}</b> <span class="mute">${esc(k.kundnr || 'utan kundnummer')}${k.ort ? ' · ' + esc(k.ort) : ''}</span>${k.m3 ? ' ' + sparrTag(k.sparr, k.sparr_text) : ''}</button>`).join('') : '<p class="mute small">Ingen kund hittades.</p>';
        lista.querySelectorAll('[data-k]').forEach(b => b.onclick = async () => { await valjKund(r[+b.dataset.k]); rita(); });
      } catch (e) { lista.innerHTML = '<p class="neg small">' + esc(e.message) + '</p>'; }
    };
    q.oninput = () => { clearTimeout(t); t = setTimeout(sok, 200); };
    q.focus(); sok();
    return;
  }
  const byt = $('#oByt', el); if (byt) byt.onclick = () => { O.kund = null; O.info = null; rita(); };
  ritaKorg(el); if (!last) hamtaForslag(el);
  const aq = $('#oAq', el);
  if (aq) {
    const sok = async () => {
      O.sokQ = aq.value.trim(); const box = $('#oTraffar', el);
      if (!O.sokQ) { box.innerHTML = ''; return; }
      box.innerHTML = '<p class="mute small">Söker …</p>';
      try { O.traffar = (await ord('GET', `/artiklar?q=${encodeURIComponent(O.sokQ)}&kundnr=${encodeURIComponent(O.kund.kundnr || '')}&limit=15`)).artiklar;
        box.innerHTML = O.traffar.length ? O.traffar.map((a, j) => `<div class="ot-traff"><div><b>${esc(a.namn.slice(0, 80))}</b>${a.eget_marke ? ' <span class="tag t-ok">eget märke</span>' : ''}<div class="small mute">${esc(a.artikel)} · ${esc((a.grupp || '').split(' – ').pop())}</div></div>
          <div class="of-p">${a.netto == null ? '<span class="mute small">pris saknas</span>' : kr(a.netto)}<button class="small pri" data-t="${j}">+ Lägg till</button></div></div>`).join('') : '<p class="mute small">Inget i katalogen matchar.</p>';
        box.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { laggTill(O.traffar[+b.dataset.t]); ritaKorg(el); hamtaForslag(el); });
      } catch (e) { box.innerHTML = '<p class="neg small">' + esc(e.message) + '</p>'; }
    };
    $('#oAs', el).onclick = sok; aq.onkeydown = e => { if (e.key === 'Enter') sok(); };
    if (O.sokQ) sok();
  }
  el.querySelectorAll('[data-br]').forEach(b => b.onclick = () => { const a = i.brukar.find(x => x.artikel === b.dataset.br); if (a) { laggTill(a); ritaKorg(el); hamtaForslag(el); } });
  el.querySelectorAll('[data-lev]').forEach(inp => inp.onchange = () => { O.lev[inp.dataset.lev] = inp.value; });
  const md = $('#oMedd', el); if (md) md.onchange = () => { O.meddelande = md.value; };
  const sp = $('#oSpara', el); if (sp) sp.onclick = async () => { try { const o = await spara(); APP.toast('Utkast ' + o.nummer + ' sparat'); rita(); } catch (e) { toastErr(e); } };
  const lg = $('#oLagg', el); if (lg) lg.onclick = async () => {
    if (!O.rader.length) return APP.toast('Ordern är tom');
    lg.disabled = true;
    try { await spara(); const o = await ord('POST', '/ordrar/' + O.id + '/lagg'); oppnaOrder(o); await valjKund(O.kund);
      APP.toast(o.status === 'lagd' ? `Order ${o.nummer} lagd` : `Order ${o.nummer} väntar på kreditprövning`, 4000); rita(); }
    catch (e) { lg.disabled = false; toastErr(e); if (O.id) { try { const o = await ord('GET', '/ordrar/' + O.id); O.kredit = o.kredit; rita(); } catch (er) { /* visas redan */ } } }
  };
  const fil = $('#oFil', el); if (fil) fil.onclick = () => hamtaFil('/api/order/ordrar/' + O.id + '/orderfil', 'order_' + O.nummer + '.csv').catch(toastErr);
  const sk = $('#oSkickad', el); if (sk) sk.onclick = async () => { try { const o = await ord('POST', '/ordrar/' + O.id + '/skickad'); O.status = o.status; rita(); } catch (e) { toastErr(e); } };
}

async function ordrar(el) {
  let d; try { d = await ord('GET', '/ordrar'); } catch (e) { return fail(el, e); }
  const ps = d.per_status || {};
  el.innerHTML = `
    <div class="head"><div><h2>Ordrar</h2><p class="lead">${d.kan_godkanna ? 'Alla vanliga order. Du godkänner kreditprövningen.' : 'Dina vanliga order.'}</p></div>
      <div class="btns"><button id="oNy" class="pri">Ny order</button></div></div>
    <div class="grid ckgrid">${kpi(ps.utkast || 0, 'utkast', '✎', '')}${kpi(ps.kreditprovning || 0, 'kreditprövning', '!', 'orange')}${kpi(ps.lagd || 0, 'lagda', '✓', 'green')}${kpi(ps.skickad || 0, 'skickade till M3', '⇄', 'sky')}</div>
    <div class="card">${d.ordrar.length ? `<table class="stack"><thead><tr><th>Order</th><th>Kund</th><th>Status</th><th class="r">Rader</th><th class="r">Summa</th><th>Skapad</th><th></th></tr></thead><tbody>
      ${d.ordrar.map(o => `<tr><td><a data-o="${esc(o.id)}"><b>${esc(o.nummer)}</b></a></td><td>${esc(o.kundnamn)} <span class="mute">${esc(o.kundnr)}</span></td><td>${statusTag(o.status)}${o.godkand_av ? '<div class="small mute">godkänd av ' + esc(o.godkand_av) + '</div>' : ''}</td>
        <td class="r">${o.antal_rader}</td><td class="r">${kr(o.summa)}</td><td class="mute">${datum(o.created_at)} · ${esc(o.skapad_av)}</td>
        <td>${o.status === 'kreditprovning' && d.kan_godkanna ? `<button class="small pri" data-g="${esc(o.id)}">Godkänn</button>` : ''}${o.status === 'lagd' || o.status === 'skickad' ? `<button class="small ghost" data-f="${esc(o.id)}" data-n="${esc(o.nummer)}">Orderfil</button>` : ''}</td></tr>`).join('')}
    </tbody></table>` : '<p class="mute">Inga order än.</p>'}</div>`;
  $('#oNy', el).onclick = () => { nollstall(); O.flik = 'ny'; ordervy(el); };
  el.querySelectorAll('[data-o]').forEach(a => a.onclick = async () => { try { oppnaOrder(await ord('GET', '/ordrar/' + a.dataset.o)); if (O.kund) await valjKund(O.kund); ordervy(el); } catch (e) { toastErr(e); } });
  el.querySelectorAll('[data-g]').forEach(b => b.onclick = async () => { try { await ord('POST', '/ordrar/' + b.dataset.g + '/godkann'); APP.toast('Godkänd och lagd'); ordrar(el); } catch (e) { toastErr(e); } });
  el.querySelectorAll('[data-f]').forEach(b => b.onclick = () => hamtaFil('/api/order/ordrar/' + b.dataset.f + '/orderfil', 'order_' + b.dataset.n + '.csv').catch(toastErr));
}

APP.mods['crm-m3'] = { render(el) { el.innerHTML = '<div class="card"><p class="mute">Läser M3-flödet …</p></div>'; m3vy(el); } };
APP.mods['order'] = { render(el) { el.innerHTML = '<div class="card"><p class="mute">Läser orderläggningen …</p></div>'; if (APP.hashParams().get('vy') === 'lista') O.flik = 'lista'; ordervy(el); } };
}
