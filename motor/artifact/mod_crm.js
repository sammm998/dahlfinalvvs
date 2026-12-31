/* mod_crm.js – CRM efter offerten. Alla vyer läser och skriver mot serverns CRM-API (/api/crm/*) med samma
   inloggning som resten av portalen. Inga påhittade siffror: tomma vyer visar det, och fel visas som fel.
   Interna fält (inköp, marginal, TB) visas bara för inloggad personal och lämnar aldrig kundens snapshot. */
{
const { esc, $ } = APP;
const fmt = n => Math.round(Number(n) || 0).toLocaleString('sv-SE') + ' kr';
const S = { open: null, tab: 'tidslinje', links: {}, replyTo: null, pipeVy: 'kanban', filter: {}, cmp: null };
const api = (m, p, b) => APP.crm(m, p, b);
const fail = (el, e) => { el.innerHTML = '<div class="card"><h3>Kunde inte läsa CRM</h3><p class="mute">' + esc(e.message) + '</p></div>'; };
const toastErr = e => APP.toast(e.message || 'Något gick fel');
const ago = iso => { if (!iso) return '–'; const m = Math.round((Date.now() - new Date(iso)) / 6e4); return m < 60 ? m + ' min sedan' : m < 1440 ? Math.round(m / 60) + ' h sedan' : Math.round(m / 1440) + ' d sedan'; };
const heatChip = h => ({ het: '<span class="tag t-warn">Het</span>', ljummen: '<span class="tag t-info">Ljummen</span>', kall: '<span class="tag">Kall</span>' })[h] || '';
let MIN_ROLL = null;   // läses från servern; servern avgör ändå varje anrop
async function minRoll() {
  if (MIN_ROLL) return MIN_ROLL;
  try { MIN_ROLL = (await api('GET', '/prisanpassning/granser')).din.roll; } catch (e) { MIN_ROLL = ''; }
  return MIN_ROLL;
}
// Ett nyckeltal med enheten på samma rad: talet räknas upp (fx.js), enheten står mindre bredvid.
const kv = x => { const t = String(x); const m = t.match(/^(.*?\d)[\s\u00a0]*(kr|%|d)$/); return `<span class="kvv"><span class="v">${esc(m ? m[1] : t)}</span>${m ? `<span class="ku">${m[2]}</span>` : ''}</span>`; };
const tid = s => s >= 60 ? Math.floor(s / 60) + ' min ' + (s % 60) + ' s' : (s || 0) + ' s';

// ---------- realtidsnotiser (SSE) ----------
let es = null;
function notiser() {
  if (es || !APP.token) return;
  try {
    es = new EventSource('/api/crm/stream?token=' + encodeURIComponent(APP.token));
    es.onmessage = ev => { try { const d = JSON.parse(ev.data); if (d && d.text) APP.toast(d.text, 6000); } catch (e) {} };
    es.onerror = () => { es.close(); es = null; };           // tyst: strömmen återupptas nästa gång en vy öppnas
  } catch (e) { es = null; }
}

// ---------- Min dag ----------
async function dag(el) {
  let d, kv_ = null; try { d = await api('GET', '/my-day'); } catch (e) { return fail(el, e); }
  try { kv_ = await api('GET', '/kundvard?dagar=30'); } catch (e) { kv_ = null; }
  const kort = (titel, arr, row, tom) => `<div class="card"><h3>${titel} <span class="badge">${arr.length}</span></h3>${arr.length ? arr.map(row).join('') : '<p class="mute">' + tom + '</p>'}</div>`;
  const tim = new Date().getHours(), hej = tim < 10 ? 'God morgon' : tim < 18 ? 'Hej' : 'God kväll';
  const att = [d.heta.length && `${d.heta.length} heta offerter`, (d.svar_inom_7_dagar || []).length && `${d.svar_inom_7_dagar.length} kunder som väntar på svar`,
    d.uppgifter.length && `${d.uppgifter.length} uppgifter`, kv_ && kv_.utan_kontakt.length && `${kv_.utan_kontakt.length} kunder att höra av dig till`].filter(Boolean);
  el.innerHTML = `
    <section class="storyband dag"><div class="sb-ikon">${tim < 18 ? '☀' : '☾'}</div><div><b>${hej}! ${att.length ? 'I dag har du ' + att.join(', ').replace(/, ([^,]*)$/, ' och $1') + '.' : 'Inget brådskande i dag.'}</b>
      <p>${new Date().toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' })} · ${d.oppna_affarer} öppna affärer, viktat ${fmt(d.viktad_pipeline_sek)}.</p></div></section>
    <div class="grid ckgrid">
      ${ckpi(d.oppna_affarer, 'öppna affärer', '◆', 'navy')}
      ${ckpi(fmt(d.viktad_pipeline_sek), 'viktad pipeline', '◇', 'sky')}
      ${ckpi(d.heta.length, 'heta offerter', '🔥', 'orange')}
      ${ckpi(d.uppgifter.length, 'öppna uppgifter', '✓', 'green')}
    </div>
    ${kort('Heta offerter', d.heta, a => `<div class="row" data-open="${esc(a.id)}" style="cursor:pointer;padding:8px 0;border-bottom:1px solid var(--hair)"><b>${esc(a.title)}</b> ${heatChip(a.heat)} <span class="mute">${esc(a.customer)} · ${fmt(a.value_sek)}</span></div>`, 'Ingen offert är het just nu.')}
    ${kort('Olästa kommentarer', d.olasta_kommentarer || [], c => `<div data-open="${esc(c.deal_id)}" style="cursor:pointer;padding:8px 0;border-bottom:1px solid var(--hair)"><b>${esc(c.av || 'Kunden')}</b> om ${esc(c.affar)} <span class="mute">${ago(c.nar)}</span><div>${esc(c.text)}</div></div>`, 'Inga obesvarade kommentarer.')}
    ${kort('Kunden väntar på svar', d.svar_inom_7_dagar || [], g => `<div data-open="${esc(g.deal_id)}" style="cursor:pointer;padding:8px 0;border-bottom:1px solid var(--hair)"><b>${esc(g.affar)}</b> <span class="mute">${esc(g.kund)} · svar senast ${esc(g.svarsdatum)} (${g.dagar_kvar < 0 ? -g.dagar_kvar + ' dagar sent' : g.dagar_kvar + ' dagar kvar'})</span></div>`, 'Inget svarsdatum den närmaste veckan.')}
    ${kort('Går ut inom 7 dagar', d.gar_ut_inom_7_dagar || [], g => `<div data-open="${esc(g.deal_id)}" style="cursor:pointer;padding:8px 0;border-bottom:1px solid var(--hair)"><b>${esc(g.affar)}</b> <span class="mute">${esc(g.kund)} · v${g.version} · ${g.dagar_kvar} dagar kvar (${esc(g.giltig_till)})</span></div>`, 'Ingen offert går ut den närmaste veckan.')}
    ${kort('Inte öppnade efter 3 arbetsdagar', d.ej_oppnade_efter_3_arbetsdagar || [], x => `<div data-open="${esc(x.deal_id)}" style="cursor:pointer;padding:8px 0;border-bottom:1px solid var(--hair)"><b>${esc(x.affar)}</b> <span class="mute">${esc(x.kund)} · v${x.version} · skickad ${esc(x.skickad)}</span></div>`, 'Alla skickade offerter är öppnade.')}
    ${kv_ && kv_.utan_kontakt.length ? kort('Hör av dig till', kv_.utan_kontakt.slice(0, 5), k => `<div data-kund="${esc(k.id)}" class="kcell" style="cursor:pointer;padding:8px 0;border-bottom:1px solid var(--hair)">${avatar(k.name, 'sm')}<b>${esc(k.name)}</b> <span class="mute">${k.dagar_sedan_kontakt == null ? 'aldrig kontaktad' : k.dagar_sedan_kontakt + ' dagar sedan senaste kontakt'} · öppet ${fmt(k.oppen_pipeline_sek)}</span></div>`, '') : ''}
    ${kort('Uppgifter', d.uppgifter, t => `<div style="padding:6px 0"><label><input type="checkbox" data-task="${esc(t.id)}"> ${esc(t.title)}</label></div>`, 'Inga öppna uppgifter.')}`;
  el.querySelectorAll('[data-open]').forEach(x => x.onclick = () => openAffar(x.dataset.open));
  el.querySelectorAll('[data-kund]').forEach(x => x.onclick = () => openKund(x.dataset.kund));
  el.querySelectorAll('[data-task]').forEach(x => x.onchange = async () => { try { await api('PATCH', '/tasks/' + x.dataset.task, { done: true }); dag(el); } catch (e) { toastErr(e); } });
}

// ---------- Pipeline: kanban och listvy med filter ----------
async function pipeline(el) {
  let p, insp = null;
  try { p = await api('GET', '/pipeline'); } catch (e) { return fail(el, e); }
  try { insp = await api('GET', '/pipeline-inspection'); } catch (e) { insp = null; }
  const alla = p.columns.flatMap(c => c.deals.map(d => ({ ...d, stage: c.stage })));
  const f = S.filter;
  const nyligen = d => (Date.now() - new Date(d.stage_changed_at || d.updated_at)) < 7 * 864e5;
  const trad = alla.filter(d => (!f.q || (d.title + ' ' + (d.customer || '')).toLowerCase().includes(f.q.toLowerCase()))
    && (!f.stage || d.stage === f.stage) && (!f.min || d.value_sek >= +f.min) && (!f.ny || nyligen(d)));
  el.innerHTML = `
    <div class="head"><h2>Pipeline</h2><div class="btns"><button id="vKan" class="${S.pipeVy === 'kanban' ? 'pri' : ''}">Kanban</button><button id="vLst" class="${S.pipeVy === 'lista' ? 'pri' : ''}">Lista</button><button id="nyAffar">Ny affär</button></div></div>
    ${insp && insp.length ? `<div class="card"><h3>Behöver uppmärksamhet <span class="badge">${insp.length}</span></h3>${insp.map(i => `<div data-open="${esc(i.id || i.deal_id || '')}" style="cursor:pointer;padding:6px 0;border-bottom:1px solid var(--hair)"><b>${esc(i.title || i.affar || '')}</b> <span class="mute">${esc(i.skal || i.anledning || '')}</span></div>`).join('')}</div>` : ''}
    <div class="card"><div class="row" style="gap:10px;flex-wrap:wrap">
      <label>Sök <input id="fq" value="${esc(f.q || '')}" placeholder="affär eller kund"></label>
      <label>Steg <select id="fs"><option value="">alla</option>${p.columns.map(c => `<option ${f.stage === c.stage ? 'selected' : ''}>${esc(c.stage)}</option>`).join('')}</select></label>
      <label>Minst värde <input id="fm" type="number" value="${esc(f.min || '')}" style="width:120px"></label>
      <label><input type="checkbox" id="fn" ${f.ny ? 'checked' : ''}> Ändrat senaste 7 dagarna</label>
      <span class="mute">${trad.length} av ${alla.length}</span></div></div>
    ${S.pipeVy === 'kanban' ? `<div style="display:grid;grid-template-columns:repeat(7,minmax(160px,1fr));gap:10px;overflow-x:auto">
      ${p.columns.map(c => { const items = c.deals.filter(d => trad.some(t => t.id === d.id)); return `<div class="kol" data-stage="${esc(c.stage)}" style="background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px;min-height:120px">
        <div style="font-weight:700">${esc(c.stage)} <span class="mute">${c.probability} %</span></div>
        <div class="mute" style="margin-bottom:8px">${items.length} st · ${fmt(items.reduce((s, d) => s + d.value_sek, 0))}</div>
        ${items.map(d => `<div class="kcard" draggable="true" data-id="${esc(d.id)}" style="background:var(--bg,#fff);border:1px solid var(--line);border-radius:10px;padding:8px;margin-bottom:6px;cursor:grab">
          <div style="font-weight:600">${esc(d.title)}</div><div class="mute">${esc(d.customer)}</div>
          <div>${fmt(d.value_sek)} ${heatChip(d.heat)}${nyligen(d) ? ' <span class="tag t-info">ny ändring</span>' : ''}</div></div>`).join('')}
      </div>`; }).join('')}
    </div>` : `<div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Affär</th><th>Kund</th><th>Steg</th><th class="r">Värde</th><th class="r">Viktat</th><th>Värme</th><th>Ändrad</th></tr></thead><tbody>
      ${trad.map(d => `<tr data-open="${esc(d.id)}" style="cursor:pointer"><td><b>${esc(d.title)}</b></td><td>${esc(d.customer)}</td><td>${esc(d.stage)}</td><td class="r">${fmt(d.value_sek)}</td><td class="r">${fmt(d.weighted_sek)}</td><td>${heatChip(d.heat)}</td><td class="mute">${ago(d.stage_changed_at || d.updated_at)}</td></tr>`).join('')}
    </tbody></table></div>`}`;
  $('#vKan', el).onclick = () => { S.pipeVy = 'kanban'; pipeline(el); };
  $('#vLst', el).onclick = () => { S.pipeVy = 'lista'; pipeline(el); };
  $('#fq', el).oninput = e => { f.q = e.target.value; pipeline(el); };
  $('#fs', el).onchange = e => { f.stage = e.target.value; pipeline(el); };
  $('#fm', el).onchange = e => { f.min = e.target.value; pipeline(el); };
  $('#fn', el).onchange = e => { f.ny = e.target.checked; pipeline(el); };
  el.querySelectorAll('[data-open]').forEach(x => x.onclick = () => openAffar(x.dataset.open));
  el.querySelectorAll('.kcard').forEach(card => {
    card.onclick = () => openAffar(card.dataset.id);
    card.ondragstart = e => e.dataTransfer.setData('text/plain', card.dataset.id);
  });
  el.querySelectorAll('.kol').forEach(col => {
    col.ondragover = e => e.preventDefault();
    col.ondrop = async e => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain'), stage = col.dataset.stage;
      let reason = '';
      if (stage === 'Förlorad') { reason = prompt('Förlustorsak (krävs):', 'Pris') || ''; if (!reason) return; }
      try { await api('PATCH', '/deals/' + id, { stage, lost_reason: reason }); pipeline(el); } catch (err) { toastErr(err); }
    };
  });
  $('#nyAffar', el).onclick = async () => {
    // Kundlistan hämtas så att affären kan knytas till en kund som redan finns, i stället
    // för att ett nytt kundkort uppstår varje gång namnet stavas en aning annorlunda.
    let kunder = [];
    try { kunder = await api('GET', '/customers'); } catch (e) { /* går att skriva namnet för hand */ }
    const v = await APP.form('Ny affär', [
      { k: 'title', l: 'Affärens namn', req: true, ph: 't.ex. Kv. Linden etapp 2' },
      { k: 'customer', l: 'Kund', t: 'select', opt: [['', '– ny eller okänd kund –']].concat(kunder.map(c => [c.name, c.name])) },
      { k: 'nykund', l: 'Ny kund (om den inte står i listan)', ph: 'Företagsnamn' },
      { k: 'scope', l: 'Omfattning', t: 'select', opt: [['', '–'], ['VVS', 'VVS'], ['Badrum', 'Badrum'], ['Prefab avlopp', 'Prefab avlopp'], ['Smart Hangers', 'Smart Hangers']] },
      { k: 'value_sek', l: 'Värde (kr)', t: 'number', v: 0 },
      { k: 'heat', l: 'Värme', t: 'select', v: 'kall', opt: [['kall', 'Kall'], ['ljummen', 'Ljummen'], ['het', 'Het']] },
    ], { spara: 'Skapa affär' });
    if (!v) return;
    try {
      await api('POST', '/deals', { title: v.title, customer: v.nykund || v.customer || '',
        scope: v.scope || '', value_sek: v.value_sek || 0, heat: v.heat });
      APP.toast('Affären ' + v.title + ' är skapad.');
      pipeline(el);
    } catch (e) { toastErr(e); }
  };
}

// ---------- Affär ----------
async function affarView(el) {
  const hp = APP.hashParams ? APP.hashParams() : new URLSearchParams();
  const fraAdress = hp.get('id');   // länk direkt till en affär
  if (fraAdress && fraAdress !== S.open) { S.open = fraAdress; S.tab = 'tidslinje'; }
  // Guiden länkar till en exempelaffär med namn och flik: #crm-affar?affar=Kv. Linden&flik=positioner.
  // Finns exemplet inte läggs det in först, så att länken alltid öppnar något.
  if (hp.get('affar')) {
    const namn = hp.get('affar').toLowerCase();
    try {
      let deals = await api('GET', '/deals');
      let d = deals.find(x => x.title.toLowerCase().startsWith(namn));
      if (!d) { await api('POST', '/exempel'); deals = await api('GET', '/deals'); d = deals.find(x => x.title.toLowerCase().startsWith(namn)); }
      if (d) { S.open = d.id; S.tab = hp.get('flik') || 'tidslinje'; }
      try { history.replaceState(null, '', location.pathname + location.search + '#crm-affar?id=' + (d ? d.id : '')); } catch (e) { /* fil-url */ }
    } catch (e) { return fail(el, e); }
  }
  if (!S.open) { el.innerHTML = '<div class="card"><p class="mute">Välj en affär i Pipeline eller Min dag.</p></div>'; return; }
  let d, poang = null;
  try { d = await api('GET', '/deals/' + S.open); } catch (e) { return fail(el, e); }
  try { poang = (await api('GET', '/deals/' + d.id + '/score')).poang; } catch (e) { poang = null; }
  const latest = d.offers[d.offers.length - 1];
  const roll = await minRoll();
  const projektkontor = ['kalkylator', 'säljchef', 'admin'].includes(roll), chef = ['säljchef', 'admin'].includes(roll);
  el.innerHTML = `
    <div class="head"><div><h2>${esc(d.title)}</h2><div class="mute">${esc(d.customer)} · ${esc(d.stage)} · ${d.probability} % · ${fmt(d.value_sek)} ${heatChip(d.heat)}${poang != null ? ' · poäng ' + poang : ''}</div>
      <div class="small mute">Ägare ${esc(d.agare || '–')} · svar till kund senast ${esc(d.svarsdatum || 'inte satt')}
        ${d.last_mangd ? ' · <span class="tag t-warn" title="Tilldelad av ' + esc(d.tilldelad_av) + '">Låst för mängd och artikel</span>' : ''}
        · kundanpassad logistik: ${d.kundanpassad_logistik ? esc(d.kundanpassad_logistik) : 'obesvarad'}</div></div>
      <div class="btns">
        <button id="bSvar">Svarsdatum</button>
        ${projektkontor ? '<button id="bTilldela">Tilldela säljare</button>' : ''}
        ${d.last_mangd ? '<button id="bTillbaka">Lämna tillbaka</button>' : ''}
        ${chef ? '<button id="bAgare">Byt ägare</button>' : ''}
        <button id="bLogistik">Kundanpassad logistik?</button>
        <button id="bAkt" class="pri">Logga aktivitet</button>
        ${d.customer_id ? '<button id="bKund">Kundkortet</button>' : ''}
        <button id="bNy">Ny version</button>
        <button id="bSkicka" ${latest && latest.status === 'utkast' ? '' : 'disabled'}>Skicka …</button>
        <button id="bProj">Koppla projektering</button>
        <button id="bForlorad">Markera förlorad</button>
        <button id="bRadera" title="Säljaren tar bort sin egen affär så länge den inte gått till kunden; säljchefen vilken som helst">Ta bort affären</button>
      </div></div>
    <div id="tabs" class="tabs"></div><div id="tabBody"></div><div id="dlg"></div>`;
  const folk = async () => { try { return await APP.crm('GET', '/people', null, '/api/chat') || []; } catch (e) { return []; } };
  $('#bAkt', el).onclick = () => d.customer_id ? loggaAktivitet(d.customer_id, d.id, () => affarView(el)) : APP.toast('Affären saknar kund. Ge den en kund först.');
  if ($('#bKund', el)) $('#bKund', el).onclick = () => openKund(d.customer_id);
  $('#bSvar', el).onclick = async () => {
    const v = await APP.form('Svarsdatum till kunden', [{ k: 'svarsdatum', l: 'Senast', t: 'date', v: d.svarsdatum || '' }], { spara: 'Spara' });
    if (!v || !v.svarsdatum) return;
    try { await api('PATCH', '/deals/' + d.id, v); affarView(el); } catch (e) { toastErr(e); }
  };
  $('#bLogistik', el).onclick = async () => {
    const v = await APP.form('Kundanpassad logistik', [{ k: 'kundanpassad_logistik', l: 'Vill kunden ha det?', t: 'select', v: d.kundanpassad_logistik || 'nej', opt: [['ja', 'Ja'], ['nej', 'Nej']] }], { spara: 'Spara' });
    if (!v) return;
    try { await api('PATCH', '/deals/' + d.id, v); affarView(el); } catch (e) { toastErr(e); }
  };
  if ($('#bTilldela', el)) $('#bTilldela', el).onclick = async () => {
    const p = await folk();
    const v = await APP.form('Tilldela offerten en säljare', [
      { k: 'saljare_id', l: 'Säljare', t: 'select', opt: p.map(x => [x.id, x.namn || x.epost]) },
      { k: 'svarsdatum', l: 'Svar till kund senast', t: 'date', v: d.svarsdatum || '' },
      { k: 'fragor', l: 'Öppna frågor till säljaren', t: 'textarea' },
    ], { spara: 'Tilldela', text: 'Alla positioner måste ha pris eller vara märkta som ej offererade. Offerten låses för mängd och artikel tills säljaren lämnar tillbaka den.' });
    if (!v) return;
    if (!v.svarsdatum) delete v.svarsdatum;
    try { await api('POST', '/deals/' + d.id + '/tilldela', v); APP.toast('Tilldelad – säljaren har fått en uppgift'); affarView(el); } catch (e) { toastErr(e); }
  };
  if ($('#bTillbaka', el)) $('#bTillbaka', el).onclick = async () => {
    const v = await APP.form('Lämna tillbaka till projektkontoret', [{ k: 'kommentar', l: 'Vad behöver ändras?', t: 'textarea' }], { spara: 'Lämna tillbaka' });
    if (!v || !v.kommentar) return;
    try { await api('POST', '/deals/' + d.id + '/lamna-tillbaka', v); affarView(el); } catch (e) { toastErr(e); }
  };
  if ($('#bAgare', el)) $('#bAgare', el).onclick = async () => {
    const p = await folk();
    const v = await APP.form('Flytta affären', [{ k: 'owner_id', l: 'Ny ägare', t: 'select', opt: p.map(x => [x.id, x.namn || x.epost]) }], { spara: 'Flytta', text: 'Historik och öppna uppgifter följer med.' });
    if (!v) return;
    try { await api('PATCH', '/deals/' + d.id, v); APP.toast('Affären flyttad'); S.open = null; location.hash = 'crm-pipeline'; } catch (e) { toastErr(e); }
  };
  $('#bNy', el).onclick = () => { location.hash = 'mangd'; APP.toast('Spara en ny offertversion från fliken Offert i Mängdning'); };
  $('#bSkicka', el).onclick = () => skickaDialog($('#dlg', el), d, latest, el);
  $('#bProj', el).onclick = async () => {
    const namn = prompt('Namn på projekteringen som ska kopplas:', d.title); if (!namn) return;
    try { await api('POST', '/deals/' + d.id + '/projekt', { model_name: namn, pipes: [] }); APP.toast('Projekteringen kopplad'); affarView(el); }
    catch (e) { toastErr(e); }
  };
  $('#bForlorad', el).onclick = async () => {
    const r = prompt('Förlustorsak (krävs):', 'Pris'); if (!r) return;
    try { await api('PATCH', '/deals/' + d.id, { stage: 'Förlorad', lost_reason: r }); affarView(el); } catch (e) { toastErr(e); }
  };
  $('#bRadera', el).onclick = async () => {
    if (!confirm('Ta bort affären "' + d.title + '" med tidslinje, uppgifter och offertversioner? Det går inte att ångra.')) return;
    try { await api('DELETE', '/deals/' + d.id); APP.toast('Affären är borttagen'); S.open = null; location.hash = 'crm-pipeline'; } catch (e) { toastErr(e); }
  };
  APP.tabs($('#tabs', el), [['tidslinje', 'Tidslinje'], ['offerter', 'Offerter'], ['positioner', 'Positioner'], ['pris', 'Pris & simulering'], ['leverans', 'Leverans'], ['engagemang', 'Engagemang'], ['kommentarer', 'Kommentarer'], ['uppgifter', 'Uppgifter'], ['filer', 'Filer'], ['uppfoljning', 'Uppföljning']], S.tab, k => { S.tab = k; affarView(el); });
  const body = $('#tabBody', el);
  if (S.tab === 'tidslinje') tabTidslinje(body, d);
  else if (S.tab === 'offerter') await tabOfferter(body, d, el);
  else if (S.tab === 'positioner') await tabPositioner(body, d, el);
  else if (S.tab === 'pris') await tabPris(body, d, el);
  else if (S.tab === 'leverans') await tabLeverans(body, d, el);
  else if (S.tab === 'engagemang') await tabEngagemang(body, latest);
  else if (S.tab === 'kommentarer') await tabKommentarer(body, latest, el);
  else if (S.tab === 'uppgifter') tabUppgifter(body, d, el);
  else if (S.tab === 'filer') await tabFiler(body, d, el);
  else await tabKadens(body, d, el);
}
function tabTidslinje(body, d) {
  body.innerHTML = d.timeline.length ? d.timeline.slice().reverse().map(e => `<div style="padding:8px 0;border-bottom:1px solid var(--hair)"><div>${esc(e.text)}</div><div class="mute">${esc(e.actor || '')} · ${ago(e.at)}</div></div>`).join('') : '<p class="mute">Inga händelser ännu.</p>';
}
async function tabOfferter(body, d, el) {
  if (!d.offers.length) { body.innerHTML = '<p class="mute">Inga offertversioner ännu. Spara en från Mängdning &amp; offert.</p>'; return; }
  const vs = d.offers.slice().reverse();
  body.innerHTML = vs.map(o => `<div class="card" style="margin:8px 0"><b>Version ${o.number}</b> · ${esc(o.status)} · ${fmt(o.snapshot.total_sek)} exkl. moms
      ${o.snapshot.optioner && o.snapshot.optioner.length ? '<div class="mute">Optioner: ' + o.snapshot.optioner.map(x => esc(x.namn) + ' ' + fmt(x.pris_sek)).join(', ') + '</div>' : ''}
      ${o.internal ? '<div class="mute">Internt: TB ' + fmt(o.internal.tb_sek) + ' (visas bara här)</div>' : ''}
      <div class="btns" style="margin-top:6px"><button data-pdf="${esc(o.id)}">PDF</button><button data-xlsx="${esc(o.id)}">Excel</button><button data-links="${esc(o.id)}">Länkar</button></div>
      <div data-linkbox="${esc(o.id)}"></div></div>`).join('')
    + (vs.length > 1 ? `<div class="card"><h3>Jämför två versioner</h3><div class="row" style="gap:8px">
        <select id="cmpA">${vs.map(o => `<option value="${esc(o.id)}">v${o.number}</option>`).join('')}</select>
        <select id="cmpB">${vs.map((o, i) => `<option value="${esc(o.id)}" ${i === 0 ? 'selected' : ''}>v${o.number}</option>`).join('')}</select>
        <button id="cmpGo">Jämför</button></div><div id="cmpOut"></div></div>` : '');
  body.querySelectorAll('[data-pdf]').forEach(b => b.onclick = async () => {
    try { const r = await fetch('/api/crm/offers/' + b.dataset.pdf + '/pdf', { headers: { Authorization: 'Bearer ' + APP.token } });
      if (!r.ok) throw new Error('Kunde inte hämta PDF:en');
      const u = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = u; a.download = 'offert.pdf'; a.click(); URL.revokeObjectURL(u);
    } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-xlsx]').forEach(b => b.onclick = async () => {
    try { const r = await fetch('/api/crm/offers/' + b.dataset.xlsx + '/excel', { headers: { Authorization: 'Bearer ' + APP.token } });
      if (!r.ok) throw new Error('Kunde inte hämta Excel-filen');
      const u = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = u; a.download = 'offert.xlsx'; a.click(); URL.revokeObjectURL(u);
    } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-links]').forEach(b => b.onclick = async () => {
    const box = body.querySelector('[data-linkbox="' + b.dataset.links + '"]');
    try {
      const rows = await api('GET', '/offers/' + b.dataset.links + '/links');
      box.innerHTML = rows.length ? '<table><tbody>' + rows.map(l => `<tr><td>${esc(l.mottagare || '')}<div class="mute">${esc(l.email || '')}</div></td><td class="mute">${l.aterkallad ? 'återkallad' : 'gäller till ' + String(l.gar_ut || '').slice(0, 10)}</td><td>${l.aterkallad ? '' : '<button data-rev="' + esc(l.id) + '">Återkalla</button>'}</td></tr>`).join('') + '</tbody></table>'
        : '<p class="mute">Inga länkar – offerten är inte skickad ännu.</p>';
      box.querySelectorAll('[data-rev]').forEach(x => x.onclick = async () => {
        if (!confirm('Återkalla länken? Kunden kommer inte in efteråt, och det går inte att ångra.')) return;
        try { await api('POST', '/links/' + x.dataset.rev + '/revoke'); APP.toast('Länken är återkallad'); affarView(el); } catch (e) { toastErr(e); }
      });
    } catch (e) { box.innerHTML = '<p class="mute">' + esc(e.message) + '</p>'; }
  });
  const go = $('#cmpGo', body);
  if (go) go.onclick = async () => {
    const out = $('#cmpOut', body);
    try {
      const j = await api('GET', '/offers/' + $('#cmpA', body).value + '/compare/' + $('#cmpB', body).value);
      const F = { tillagd: 't-ok', borttagen: 't-bad', 'ändrad': 't-warn', 'oförändrad': '' };
      out.innerHTML = `<p>v${j.fran.nummer} → v${j.till.nummer}: <b>${j.skillnad_sek >= 0 ? '+' : ''}${fmt(j.skillnad_sek)}</b></p>
        <div class="card scroll" style="padding:0"><table><thead><tr><th>Post</th><th>Status</th><th>Före</th><th>Efter</th></tr></thead><tbody>
        ${j.rader.map(r => `<tr><td>${esc(r.post)}</td><td><span class="tag ${F[r.status] || ''}">${esc(r.status)}</span></td>
          <td>${r.fran ? esc(r.fran.beskrivning) + ' · ' + r.fran.antal + ' ' + esc(r.fran.enhet) + ' · ' + fmt(r.fran.pris_sek) : '–'}</td>
          <td>${r.till ? esc(r.till.beskrivning) + ' · ' + r.till.antal + ' ' + esc(r.till.enhet) + ' · ' + fmt(r.till.pris_sek) : '–'}</td></tr>`).join('')}
        </tbody></table></div>`;
    } catch (e) { out.innerHTML = '<p class="mute">' + esc(e.message) + '</p>'; }
  };
}
async function tabEngagemang(body, latest) {
  if (!latest) { body.innerHTML = '<p class="mute">Ingen offert skickad ännu.</p>'; return; }
  let j; try { j = await api('GET', '/offers/' + latest.id + '/engagement'); } catch (e) { return fail(body, e); }
  const karta = (titel, rows) => rows.length ? `<div class="card"><h3>${titel}</h3>${rows.map(r => { const max = rows[0].traffar || 1;
      return `<div style="display:flex;align-items:center;gap:8px;padding:3px 0"><span style="width:90px">${esc(r.nyckel)}</span>
        <span style="flex:1;height:10px;border-radius:5px;background:var(--hair)"><i style="display:block;height:10px;border-radius:5px;width:${Math.round(r.traffar / max * 100)}%;background:linear-gradient(90deg,var(--dahl2),var(--dahl))"></i></span>
        <span class="mute">${r.traffar}</span></div>`; }).join('')}</div>` : '';
  body.innerHTML = (j.mottagare.length ? j.mottagare.map(m => `<div class="card" style="margin:8px 0">
      <h3>${esc(m.namn)} ${m.flera_enheter ? '<span class="tag t-info">öppnad på ny enhet, kanske vidarebefordrad</span>' : ''}${m.aterkallad ? '<span class="tag t-bad">återkallad</span>' : ''}</h3>
      <div class="mute">${esc(m.email || '')}</div>
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr));margin-top:8px">
        <div class="card kpi">${kv(m.oppningar)}<span class="l">öppningar</span></div>
        <div class="card kpi">${kv(tid(m.aktiv_tid_s))}<span class="l">aktiv lästid</span></div>
        <div class="card kpi">${kv(m.enheter.length)}<span class="l">enheter</span></div>
      </div>
      <p class="small mute">${m.sett_3d ? 'Har tittat i 3D-modellen. ' : ''}${m.laddat_ner_pdf ? 'Har laddat ner PDF:en. ' : ''}${m.troligen_oppnat_mejlet ? 'Har troligen öppnat mejlet (osäkert – mejlklienter hämtar bilder i förväg). ' : ''}${m.robotbesok ? m.robotbesok + ' robotbesök räknas inte som öppning. ' : ''}${m.lasta_delar.length ? 'Lästa delar: ' + m.lasta_delar.map(esc).join(', ') + '.' : ''}</p>
      <p class="small mute">Senast sedd: ${m.senast ? ago(m.senast) : 'aldrig'}</p></div>`).join('') : '<div class="card"><p class="mute">Ingen har öppnat länken ännu.</p></div>')
    + karta('Värmekarta – offertrader', j.varmekarta_rader) + karta('Värmekarta – optioner', j.varmekarta_optioner);
}
async function tabKommentarer(body, latest, el) {
  if (!latest) { body.innerHTML = '<p class="mute">Ingen offert att kommentera ännu.</p>'; return; }
  let thread; try { thread = await api('GET', '/offers/' + latest.id + '/comments'); } catch (e) { return fail(body, e); }
  const render = (list, depth) => list.map(c => `<div style="margin-left:${depth * 14}px;padding:8px 0;border-bottom:1px solid var(--hair)"><div class="mute">${esc(c.author_name)} · ${ago(c.at)}${c.line_id ? ' · rad ' + esc(c.line_id) : ''}${c.resolved ? ' · besvarad' : ''}</div><div>${esc(c.body)}</div>
      ${c.author_type === 'customer' ? '<button data-reply="' + esc(c.id) + '">Svara</button>' : ''}</div>` + render(thread.filter(x => x.parent_id === c.id), depth + 1)).join('');
  body.innerHTML = (thread.length ? render(thread.filter(x => !x.parent_id), 0) : '<p class="mute">Inga kommentarer ännu.</p>')
    + `<div style="margin-top:12px"><textarea id="svar" rows="3" style="width:100%" placeholder="Skriv svar"></textarea><div><button class="pri" id="bSvar">Skicka svar</button></div></div>`;
  body.querySelectorAll('[data-reply]').forEach(b => b.onclick = () => { S.replyTo = b.dataset.reply; APP.toast('Svaret kopplas till den kommentaren'); });
  $('#bSvar', body).onclick = async () => {
    const text = $('#svar', body).value.trim(); if (!text) return;
    try { await api('POST', '/offers/' + latest.id + '/comments', { body: text, parent_id: S.replyTo || null }); S.replyTo = null; affarView(el); } catch (e) { toastErr(e); }
  };
}
function tabUppgifter(body, d, el) {
  body.innerHTML = d.tasks.length ? d.tasks.map(t => `<div style="padding:6px 0"><label><input type="checkbox" data-task="${esc(t.id)}" ${t.done ? 'checked' : ''}> ${esc(t.title)}</label></div>`).join('') : '<p class="mute">Inga uppgifter.</p>';
  body.querySelectorAll('[data-task]').forEach(x => x.onchange = async () => { try { await api('PATCH', '/tasks/' + x.dataset.task, { done: x.checked }); affarView(el); } catch (e) { toastErr(e); } });
}
async function tabFiler(body, d, el) {
  let rows; try { rows = await api('GET', '/deals/' + d.id + '/files'); } catch (e) { return fail(body, e); }
  const disk = await api('GET', '/storage').catch(() => null);
  const gb = b => (b / 1024 ** 3).toFixed(1).replace('.', ',') + ' GB';
  const diskrad = disk && disk.lagring === 'supabase'
    ? `<div class="card" style="margin-bottom:10px"><div class="row" style="justify-content:space-between">
         <span>Lagring</span><span class="tag t-ok">Supabase</span></div>
       <p class="small mute" style="margin-top:6px">Filerna går direkt från din webbläsare till lagringen och tar ingen plats på serverns disk. Storleken begränsas av hinkens inställning i Supabase.</p></div>`
    : disk && disk.kan_lasas
    ? `<div class="card" style="margin-bottom:10px"><div class="row" style="justify-content:space-between">
         <span>Utrymme för underlag</span><span class="mute">${gb(disk.ledigt_for_filer_bytes)} ledigt av ${gb(disk.totalt_bytes)}</span></div>
       <div style="height:8px;border-radius:5px;background:var(--hair);margin-top:8px;overflow:hidden">
         <i style="display:block;height:8px;width:${Math.min(100, disk.anvant_procent)}%;background:${disk.anvant_procent > 85 ? 'var(--red)' : 'linear-gradient(90deg,var(--dahl2),var(--dahl))'}"></i></div>
       <p class="small mute" style="margin-top:6px">${gb(disk.reserverat_bytes)} hålls undan åt databasen och räknas inte som ledigt.${disk.anvant_procent > 85 ? ' <b>Disken börjar bli full – utöka den i Render.</b>' : ''}</p></div>`
    : '';
  body.innerHTML = diskrad + (rows.length ? `<div class="card scroll" style="padding:0"><table><thead><tr><th>Fil</th><th class="r">Storlek</th><th>Status</th><th>Delar</th><th>Uppladdad</th></tr></thead><tbody>
    ${rows.map(f => `<tr><td>${esc(f.filnamn)}</td><td class="r">${(f.storlek_bytes / 1048576).toFixed(1).replace('.', ',')} MB</td><td>${esc(f.status)}</td><td class="mute">${esc(f.delar)}</td><td class="mute">${ago(f.skapad)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="mute">Inga filer på affären ännu.</p>')
    + `<div class="card drop" id="updrop" style="margin-top:10px;text-align:center;cursor:pointer">
        <b>Ladda upp underlag</b><div class="mute">Stora filer skickas i delar och tål avbrott. Klicka eller släpp filen här.</div>
        <input type="file" id="upfile" style="display:none"></div><div id="upmsg" class="small" style="margin-top:6px"></div>`;
  const drop = $('#updrop', body), inp = $('#upfile', body), msg = $('#upmsg', body);
  drop.onclick = () => inp.click();
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) laddaUpp(e.dataTransfer.files[0]); };
  inp.onchange = () => { if (inp.files[0]) laddaUpp(inp.files[0]); };
  async function laddaUpp(file) {
    const PART = 8 * 1024 * 1024;                      // 8 MB per del
    msg.textContent = 'Förbereder …';
    // Är Supabase påslaget går filen direkt från webbläsaren till lagringen och rör aldrig serverns
    // disk. Annars används den gamla vägen: delar genom servern till dess egen disk.
    if (disk && disk.lagring === 'supabase') {
      try {
        const init = await api('POST', '/uploads/direct', { filename: file.name, size_bytes: file.size, deal_id: d.id });
        await new Promise((ok, no) => {
          const xhr = new XMLHttpRequest();
          xhr.open('PUT', init.upload_url, true);
          xhr.upload.onprogress = e => { if (e.lengthComputable) msg.textContent = 'Laddar upp … ' + Math.round(e.loaded / e.total * 100) + ' %'; };
          xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? ok() : no(new Error('Lagringen avvisade filen (' + xhr.status + ').'));
          xhr.onerror = () => no(new Error('Uppkopplingen bröts under uppladdningen.'));
          xhr.send(file);
        });
        msg.textContent = 'Kontrollerar att filen kom fram …';
        await api('POST', '/uploads/' + init.id + '/direct-complete');
        APP.toast(file.name + ' är uppladdad');
        affarView(el);
      } catch (e) { msg.textContent = e.message; }
      return;
    }
    try {
      const init = await api('POST', '/uploads', { filename: file.name, size_bytes: file.size, part_size: PART, deal_id: d.id });
      for (let n = 0; n < init.total_parts; n++) {
        const bit = file.slice(n * init.part_size, (n + 1) * init.part_size);
        const r = await fetch('/api/crm/uploads/' + init.id + '/parts/' + n, {
          method: 'PUT', headers: { Authorization: 'Bearer ' + APP.token, 'Content-Type': 'application/octet-stream' }, body: bit });
        if (!r.ok) throw new Error('Del ' + (n + 1) + ' av ' + init.total_parts + ' gick inte fram. Ladda upp igen – delarna som kommit fram är kvar.');
        msg.textContent = 'Laddar upp … ' + Math.round((n + 1) / init.total_parts * 100) + ' %';
      }
      await api('POST', '/uploads/' + init.id + '/complete');
      APP.toast(file.name + ' är uppladdad');
      affarView(el);
    } catch (e) { msg.textContent = e.message; }
  }
}

// ---------- Uppföljning (kadens) ----------
async function tabKadens(body, d, el) {
  let c = null;
  try { c = await api('GET', '/deals/' + d.id + '/cadence'); } catch (e) { c = null; }
  if (!c || !c.steps || !c.steps.length) {
    body.innerHTML = `<div class="card"><h3>Ingen uppföljning igång</h3>
      <p class="mute">En kadens lägger fyra steg på affären: ring samma dag, mejla efter två dagar, fråga om beslutsprocessen efter fem och följ upp en sista gång efter tio.</p>
      <div class="btns"><button class="pri" id="kStart">Starta uppföljning</button></div></div>`;
    $('#kStart', body).onclick = async () => {
      try { await api('POST', '/deals/' + d.id + '/cadence', {}); APP.toast('Uppföljningen är igång'); affarView(el); } catch (e) { toastErr(e); }
    };
    return;
  }
  const due = new Set((c.forfaller_nu || []).map(x => x.id || x.steg_id || ''));
  body.innerHTML = `<div class="card"><h3>Uppföljning</h3>
    ${c.steps.map((st, i) => `<div class="row" style="gap:10px;padding:8px 0;border-bottom:1px solid var(--hair)">
      <label style="flex:1"><input type="checkbox" data-step="${esc(st.id || String(i))}" ${st.klar ? 'checked' : ''}>
        <b>Dag ${st.dag}</b> · ${esc(st.kanal)} – ${esc(st.text)}</label>
      ${st.klar ? '<span class="tag t-ok">klar</span>' : (due.has(st.id || String(i)) ? '<span class="tag t-warn">förfaller nu</span>' : '')}</div>`).join('')}
    </div>`;
  body.querySelectorAll('[data-step]').forEach(x => x.onchange = async () => {
    try { await api('PATCH', '/cadence/' + c.id + '/steps/' + encodeURIComponent(x.dataset.step), { klar: x.checked }); affarView(el); }
    catch (e) { toastErr(e); }
  });
}

// ---------- Skicka-dialog med förhandsgranskning ----------
async function skickaDialog(host, deal, version, el) {
  host.innerHTML = '<div class="card"><p class="mute">Hämtar mottagare …</p></div>';
  let pv;
  try { pv = await api('POST', '/offers/' + version.id + '/preview', { bifoga_pdf: true }); } catch (e) { return fail(host, e); }
  const giltig = (version.snapshot && version.snapshot.giltig_till) || '';
  host.innerHTML = `<div class="card"><h3>Skicka offerten</h3>
    <div class="row" style="gap:10px;flex-wrap:wrap">
      <label>Giltig till <input type="date" id="sGiltig" value="${esc(String(giltig).slice(0, 10))}"></label>
      <label><input type="checkbox" id="sPdf" checked> Bifoga PDF</label></div>
    <div style="margin-top:8px">${pv.mottagare.length ? pv.mottagare.map(m => `<label style="display:block"><input type="checkbox" class="sk" value="${esc(m.id)}" checked> ${esc(m.namn)} <span class="mute">${esc(m.email)}</span></label>`).join('') : '<p class="mute">Kunden har ingen kontakt med e-post. En generell länk skapas i stället.</p>'}</div>
    <label style="display:block;margin-top:8px">Ämne <input id="sAmne" value="${esc(pv.amne)}" style="width:100%"></label>
    <label style="display:block;margin-top:6px">Text <textarea id="sText" rows="7" style="width:100%">${esc(pv.text)}</textarea></label>
    <p class="small mute">Så här ser mejlet ut. Länken i texten byts mot varje mottagares egen länk.</p>
    <div class="btns"><button class="pri" id="sGo">Skicka</button><button id="sAvbryt">Avbryt</button></div>
    <div id="sMsg" class="small" style="margin-top:6px"></div></div>`;
  $('#sAvbryt', host).onclick = () => { host.innerHTML = ''; };
  $('#sGo', host).onclick = async () => {
    const btn = $('#sGo', host), msg = $('#sMsg', host);
    btn.disabled = true; msg.textContent = 'Skickar …';
    try {
      const ids = [...host.querySelectorAll('.sk:checked')].map(x => x.value);
      const r = await api('POST', '/offers/' + version.id + '/send', {
        kontakt_ids: ids.length ? ids : null, amne: $('#sAmne', host).value, text: $('#sText', host).value,
        giltig_till: $('#sGiltig', host).value, bifoga_pdf: $('#sPdf', host).checked });
      if (r.url_path) S.links[version.id] = r.url_path;
      APP.toast('Skickad till ' + r.mottagare.length + ' mottagare');
      host.innerHTML = ''; affarView(el);
    } catch (e) { msg.textContent = e.message; btn.disabled = false; }
  };
}
function openAffar(id) { S.open = id; S.tab = 'tidslinje'; location.hash = 'crm-affar'; }

// ---------- Kunder ----------
// ---------- Uppgifter: mina och teamets ----------
async function uppgifter(el) {
  let mina, team = null;
  try { mina = await api('GET', '/tasks?scope=mine'); } catch (e) { return fail(el, e); }
  try { team = await api('GET', '/tasks?scope=team'); } catch (e) { team = null; }   // 403 för säljare är väntat
  const lista = rows => rows.length ? rows.map(t => `<div style="padding:6px 0;border-bottom:1px solid var(--hair)"><label><input type="checkbox" data-task="${esc(t.id)}"> ${esc(t.title)}</label>
      <div class="mute" style="margin-left:22px">${esc(t.affar || '')}${t.agare ? ' · ' + esc(t.agare) : ''}${t.forfaller ? ' · förfaller ' + String(t.forfaller).slice(0, 10) : ''}</div></div>`).join('') : '<p class="mute">Inga öppna uppgifter.</p>';
  el.innerHTML = `<div class="head"><h2>Uppgifter</h2><div class="btns"><button class="pri" id="nyUppg">Ny uppgift</button></div></div>
    <div class="card"><h3>Mina <span class="badge">${mina.length}</span></h3>${lista(mina)}</div>
    ${team ? `<div class="card"><h3>Teamets <span class="badge">${team.length}</span></h3>${lista(team)}</div>` : '<p class="small mute">Teamets uppgifter visas för säljchef och admin.</p>'}`;
  $('#nyUppg', el).onclick = async () => {
    let affarer = [];
    try { affarer = (await api('GET', '/deals')).filter(d => !['Vunnen', 'Delvis vunnen', 'Förlorad'].includes(d.stage)); } catch (e) { /* uppgiften får stå för sig själv */ }
    const v = await APP.form('Ny uppgift', [
      { k: 'title', l: 'Vad ska göras', req: true, ph: 't.ex. Ring kunden om måtten' },
      { k: 'due_at', l: 'Förfaller', t: 'date' },
      { k: 'deal_id', l: 'Hör till affär', t: 'select', opt: [['', '– ingen affär –']].concat(affarer.map(d => [d.id, d.title + (d.kund ? ' · ' + d.kund : '')])) },
    ], { spara: 'Skapa uppgift', text: 'En uppgift utan affär är din egen och syns bara för dig.' });
    if (!v) return;
    try {
      await api('POST', '/tasks', { title: v.title, deal_id: v.deal_id || null,
        due_at: v.due_at ? new Date(v.due_at + 'T09:00:00').toISOString() : null });
      APP.toast('Uppgiften är skapad.'); uppgifter(el);
    } catch (e) { toastErr(e); }
  };
  el.querySelectorAll('[data-task]').forEach(x => x.onchange = async () => { try { await api('PATCH', '/tasks/' + x.dataset.task, { done: true }); uppgifter(el); } catch (e) { toastErr(e); } });
}

// ---------- Rapporter ----------
async function rapporter(el) {
  let r; try { r = await api('GET', '/reports'); } catch (e) { return fail(el, e); }
  const [saljare, forluster, prognos, kvoter] = await Promise.all([
    api('GET', '/reports/per-saljare').catch(() => null),
    api('GET', '/reports/losses').catch(() => null),
    api('GET', '/forecast/monthly').catch(() => null),
    api('GET', '/quotas').catch(() => null)]);
  const forl = Object.entries(r.forlustorsaker).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${v}</td></tr>`).join('') || '<tr><td colspan="2" class="mute">Inga förluster ännu</td></tr>';
  el.innerHTML = `<div class="head"><h2>Rapporter</h2><div class="btns"><button id="bXlsx">Ladda ner Excel</button></div></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
      <div class="card kpi">${kv(r.vinstandel_antal_pct == null ? '–' : String(r.vinstandel_antal_pct).replace('.', ',') + ' %')}<span class="l">vinstandel (antal)</span></div>
      <div class="card kpi">${kv(r.vinstandel_varde_pct == null ? '–' : String(r.vinstandel_varde_pct).replace('.', ',') + ' %')}<span class="l">vinstandel (värde)</span></div>
      <div class="card kpi">${kv(r.dagar_till_beslut_snitt == null ? '–' : String(r.dagar_till_beslut_snitt).replace('.', ',') + ' d')}<span class="l">snitt till beslut</span></div>
      ${kvoter && kvoter.kvot_sek != null ? `<div class="card kpi">${kv(fmt(kvoter.vunnet_sek || 0))}<span class="l">av kvot ${fmt(kvoter.kvot_sek)}</span></div>` : ''}
    </div>
    <div class="card"><h3>Pipelinevärde per steg</h3><table>${r.pipeline_per_steg.map(p => `<tr><td>${esc(p.stage)}</td><td class="r">${fmt(p.value_sek)}</td></tr>`).join('')}</table></div>
    ${prognos && prognos['månader'] ? `<div class="card"><h3>Prognos per månad</h3><table><thead><tr><th>Månad</th><th class="r">Viktat</th></tr></thead><tbody>${prognos['månader'].map(m => `<tr><td>${esc(m['månad'] || m.manad || '')}</td><td class="r">${fmt(m.viktat_sek || m['viktat_sek'] || 0)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${saljare && saljare.length ? `<div class="card scroll" style="padding:0"><table><thead><tr><th>Säljare</th><th>Månad</th><th class="r">Vunnet</th><th class="r">Förlorat</th><th class="r">Viktad pipeline</th></tr></thead><tbody>
      ${saljare.map(s => `<tr><td>${esc(s.saljare)}</td><td>${esc(s.manad)}</td><td class="r">${fmt(s.vunnet_sek)}</td><td class="r">${fmt(s.forlorat_sek)}</td><td class="r">${fmt(s.viktad_pipeline_sek)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="card" id="hitKort"><div class="row" style="justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px"><h3>Hitrate per position</h3>
      <div class="row small" style="gap:6px"><label>Per <select id="hitPer">${[['saljare', 'säljare'], ['kund', 'kund'], ['handlaggare', 'offerthandläggare'], ['varugrupp', 'varugrupp'], ['varumarke', 'varumärke'], ['distrikt', 'distrikt'], ['period', 'månad']].map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label>Från <input type="date" id="hitFran"></label><label>Till <input type="date" id="hitTill"></label></div></div>
      <div id="hitUt" class="small mute">Läser …</div></div>
    <div class="card"><h3>Förlustorsaker</h3><table>${forl}</table>
      ${forluster && forluster.per_omrade && Object.keys(forluster.per_omrade).length ? '<h4>Per område</h4><table>' + Object.entries(forluster.per_omrade).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${v.antal} st · ${fmt(v['värde_sek'] || 0)}</td></tr>`).join('') + '</table>' : ''}</div>`;
  const pct = x => x == null ? '–' : String(x).replace('.', ',') + ' %';
  const visaHit = async () => {
    const q = new URLSearchParams({ per: $('#hitPer', el).value }); const f = $('#hitFran', el).value, t = $('#hitTill', el).value;
    if (f) q.set('fran', f); if (t) q.set('till', t);
    try {
      const h = await api('GET', '/hitrate?' + q.toString()); const T = h.totalt;
      $('#hitUt', el).classList.remove('mute');
      $('#hitUt', el).innerHTML = `<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin:8px 0">
          <div class="kpi"><span class="v">${pct(T.hitrate_varde_procent)}</span><span class="l">i värde</span></div>
          <div class="kpi"><span class="v">${pct(T.hitrate_antal_procent)}</span><span class="l">i antal positioner</span></div>
          <div class="kpi"><span class="v">${pct(T.hitrate_varde_exkl_kunden_procent)}</span><span class="l">utan "kunden fick inte projektet"</span></div>
          <div class="kpi"><span class="v">${fmt(T.belopp_sek.oppen)}</span><span class="l">öppet (${T.antal.oppen} pos)</span></div></div>
        <div class="scroll"><table><thead><tr><th></th><th class="r">Sålt</th><th class="r">Förlorat</th><th class="r">Öppet</th><th class="r">Hitrate värde</th><th class="r">Hitrate antal</th><th>Främsta orsak</th></tr></thead><tbody>
        ${h.grupper.map(g => { const o = Object.entries(g.orsaker).sort((a, b) => b[1].belopp_sek - a[1].belopp_sek)[0];
          return `<tr><td>${esc(g.grupp)}</td><td class="r">${fmt(g.belopp_sek.sald)}</td><td class="r">${fmt(g.belopp_sek.forlorad)}</td><td class="r">${fmt(g.belopp_sek.oppen)}</td><td class="r">${pct(g.hitrate_varde_procent)}</td><td class="r">${pct(g.hitrate_antal_procent)}</td><td>${o ? esc(orsakNamn(o[0])) + ' · ' + fmt(o[1].belopp_sek) : '–'}</td></tr>`; }).join('') || '<tr><td colspan="7" class="mute">Inga positioner med utfall ännu</td></tr>'}
        </tbody></table></div>
        <p class="small mute">${esc(h.berakning)}</p>
        <div class="row small" style="gap:6px;margin-top:6px">Orsaker: ${h.orsaker.map(o => `<span class="tag">${esc(orsakNamn(o))}</span>`).join(' ')}
          <input id="nyOrsak" placeholder="Ny orsak" style="width:10em"><button id="laggOrsak" class="small">Lägg till</button></div>`;
      $('#laggOrsak', el).onclick = async () => { const o = $('#nyOrsak', el).value.trim(); if (!o) return;
        try { await api('POST', '/hitrate/orsaker', { orsak: o }); visaHit(); } catch (e) { toastErr(e); } };
    } catch (e) { $('#hitUt', el).textContent = e.message; }
  };
  ['#hitPer', '#hitFran', '#hitTill'].forEach(k => { $(k, el).onchange = visaHit; });
  visaHit();
  $('#bXlsx', el).onclick = async () => {
    try {
      const res = await fetch('/api/crm/reports/custom?format=xlsx', { headers: { Authorization: 'Bearer ' + APP.token } });
      if (!res.ok) throw new Error('Kunde inte skapa rapporten');
      const u = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = u; a.download = 'crm-rapport.xlsx'; a.click(); URL.revokeObjectURL(u);
    } catch (e) { toastErr(e); }
  };
}

// ---------- Inställningar: regler och sannolikhet per steg ----------
async function admin(el) {
  const [raa, steg] = await Promise.all([api('GET', '/rules').catch(e => ({ fel: e.message })), api('GET', '/stages').catch(e => ({ fel: e.message }))]);
  // Tjänsten ger reglerna som ett objekt per nyckel; vyn listar dem i en ordning.
  const regler = Array.isArray(raa) ? raa : raa && !raa.fel ? Object.entries(raa).map(([key, r]) => ({ key, ...r })) : raa;
  el.innerHTML = `<div class="head"><h2>CRM-inställningar</h2></div>
    <div class="card"><h3>Sannolikhet per steg</h3>${Array.isArray(steg) ? `<table><thead><tr><th>Steg</th><th class="r">Sannolikhet</th><th class="r">Standard</th></tr></thead><tbody>
      ${steg.map(s => `<tr><td>${esc(s.stage)}</td><td class="r"><input type="number" min="0" max="100" value="${s.probability}" data-stage="${esc(s.stage)}" style="width:80px"> %</td><td class="r mute">${s.standard} %</td></tr>`).join('')}
      </tbody></table><p class="small mute">Bara säljchef och admin kan ändra. Affärer får det nya värdet vid nästa stegbyte.</p>` : '<p class="mute">' + esc(steg.fel || '') + '</p>'}</div>
    <div class="card"><h3>Regler för uppföljning</h3>${Array.isArray(regler) ? regler.map(r => `<div class="row" style="gap:10px;padding:6px 0;border-bottom:1px solid var(--hair)">
      <label><input type="checkbox" data-rule="${esc(r.key)}" ${r.aktiv ? 'checked' : ''}> ${esc(r.titel || r.key)}</label>
      <label class="mute">dagar <input type="number" value="${r.dagar}" data-rdagar="${esc(r.key)}" style="width:70px"></label></div>`).join('')
      + '<div class="btns" style="margin-top:8px"><button id="kor">Kör reglerna nu</button></div>' : '<p class="mute">' + esc(regler.fel || '') + '</p>'}</div>`;
  el.querySelectorAll('[data-stage]').forEach(i => i.onchange = async () => {
    try { await api('PUT', '/stages/' + encodeURIComponent(i.dataset.stage), { probability: +i.value }); APP.toast('Sparat'); } catch (e) { toastErr(e); }
  });
  const spara = async key => {
    const on = el.querySelector('[data-rule="' + key + '"]'), d = el.querySelector('[data-rdagar="' + key + '"]');
    try { await api('PUT', '/rules/' + encodeURIComponent(key), { aktiv: on.checked, dagar: +d.value }); APP.toast('Sparat'); } catch (e) { toastErr(e); }
  };
  el.querySelectorAll('[data-rule]').forEach(x => x.onchange = () => spara(x.dataset.rule));
  el.querySelectorAll('[data-rdagar]').forEach(x => x.onchange = () => spara(x.dataset.rdagar));
  const kor = $('#kor', el);
  if (kor) kor.onclick = async () => { try { const j = await api('POST', '/rules/run'); APP.toast('Reglerna kördes: ' + JSON.stringify(j)); } catch (e) { toastErr(e); } };
}

// ---------- vyer ----------

// ---------- Förfrågningar: in, tilldela, ta emot (steg 1, 12 och 13) ----------
// Kvittensen är poängen. Utan den ligger en förfrågan hos någon som inte sett den, och det
// syns inte förrän kunden ringer och undrar. Därför räknas timmarna och de okvitterade först.
const FSTATUS = { ny: ['badge warn', 'otilldelad'], tilldelad: ['badge', 'väntar kvittens'],
                  mottagen: ['badge ok', 'mottagen'], omvandlad: ['badge ok', 'omvandlad'],
                  avfard: ['badge neg', 'avfärdad'] };
const FKALLOR = ['webb', 'telefon', 'mejl', 'mässa', 'rekommendation'];

async function forfragningar(el) {
  let j, folk = [];
  try { j = await api('GET', '/forfragningar'); } catch (e) { return fail(el, e); }
  // Personlistan ligger i chattens API och är en ren lista; utan den går det ändå att ta själv.
  try { folk = await APP.crm('GET', '/people', null, '/api/chat') || []; } catch (e) { folk = []; }

  const kort = f => {
    const [kl, txt] = FSTATUS[f.status] || ['badge', f.status];
    return `<div class="card" style="margin-top:10px${f.ej_kvitterad ? ';border-color:var(--warn)' : ''}">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <div><b>${esc(f.namn)}</b>${f.foretag ? ' · ' + esc(f.foretag) : ''}
          <span class="${kl}">${txt}</span>
          <div class="small mute">${esc(f.kalla)}${f.ort ? ' · ' + esc(f.ort) : ''}
            ${f.epost ? ' · ' + esc(f.epost) : ''}${f.telefon ? ' · ' + esc(f.telefon) : ''}
            ${f.varde_hint_sek ? ' · ca ' + fmt(f.varde_hint_sek) : ''}</div>
          ${f.projekt || f.svarsdatum ? `<div class="small">${f.projekt ? 'Projekt ' + esc(f.projekt) : ''}${f.svarsdatum ? ' · svar senast <b>' + esc(f.svarsdatum) + '</b>' : ''}</div>` : ''}
          ${f.omfattning ? `<p class="small" style="margin:6px 0 0">${esc(f.omfattning)}</p>` : ''}
          ${f.tilldelad_namn ? `<div class="small mute">Ligger hos ${esc(f.tilldelad_namn)}${
            f.mottagen_at ? ', kvitterad' : f.vantat_timmar != null
              ? `, okvitterad sedan ${APP.nf1.format(f.vantat_timmar)} h` : ''}</div>` : ''}
          ${f.avfard_skal ? `<div class="small mute">Avfärdad: ${esc(f.avfard_skal)}</div>` : ''}
        </div>
        <div class="row" style="gap:6px;flex-wrap:wrap">
          ${f.status === 'ny' ? `<button data-fta="${f.id}">Ta den</button>` : ''}
          ${f.status !== 'omvandlad' && f.status !== 'avfard' && folk.length
            ? `<button data-ffordela="${f.id}">Fördela</button>` : ''}
          ${f.status === 'tilldelad' ? `<button class="pri" data-fkvitt="${f.id}">Ta emot</button>` : ''}
          ${f.status === 'mottagen' ? `<button class="pri" data-fomv="${f.id}">Omvandla</button>` : ''}
          ${['ny', 'tilldelad', 'mottagen'].includes(f.status)
            ? `<button data-favf="${f.id}">Avfärda</button>` : ''}
        </div></div></div>`;
  };

  const oppna = j.poster.filter(f => !['omvandlad', 'avfard'].includes(f.status));
  const klara = j.poster.filter(f => ['omvandlad', 'avfard'].includes(f.status));
  // Okvitterade först: det är de som läcker.
  oppna.sort((a, b) => (b.ej_kvitterad - a.ej_kvitterad) || (a.status === 'ny' ? -1 : 1));

  el.innerHTML = `<div class="head"><div><h2>Förfrågningar</h2>
    <p>Obehandlad post. En förfrågan räknas inte som affär förrän någon tagit emot den och
    omvandlat den — annars blir pipelinen ingen prognos.</p></div>
    <button class="pri" id="fNy">Lägg in förfrågan</button></div>

    <div class="grid g4" style="margin:14px 0">
      <div class="card kpi"><div class="v">${j.otilldelade}</div><div class="l">otilldelade</div></div>
      <div class="card kpi"><div class="v">${j.okvitterade}</div>
        <div class="l">okvitterade över ${j.kvittensgrans_timmar} h</div></div>
      <div class="card kpi"><div class="v">${j.mina}</div><div class="l">hos mig</div></div>
      <div class="card kpi"><div class="v">${oppna.length}</div><div class="l">öppna</div></div>
    </div>

    ${j.okvitterade ? `<div class="note prosa"><b>${j.okvitterade} förfrågningar är tilldelade men
      inte kvitterade.</b> Ingen har bekräftat att de sett dem.</div>` : ''}

    ${oppna.length ? oppna.map(kort).join('')
      : '<div class="card"><p class="mute">Inga öppna förfrågningar.</p></div>'}

    ${klara.length ? `<h3 style="margin-top:20px">Avslutade</h3>${klara.map(kort).join('')}` : ''}`;

  const om = () => forfragningar(el);

  $('#fNy', el).onclick = async () => {
    const v = await APP.form('Ny förfrågan', [
      { k: 'namn', l: 'Kontaktperson', req: true },
      { k: 'foretag', l: 'Företag' },
      { k: 'epost', l: 'E-post' },
      { k: 'telefon', l: 'Telefon' },
      { k: 'ort', l: 'Ort' },
      { k: 'projekt', l: 'Projekt' },
      { k: 'svarsdatum', l: 'Svar till kund senast', t: 'date' },
      { k: 'omfattning', l: 'Vad gäller det', t: 'textarea' },
      { k: 'varde_hint_sek', l: 'Ungefärligt värde (kr)', t: 'number' },
      { k: 'kalla', l: 'Hur kom den in', t: 'select', v: 'telefon',
        opt: FKALLOR.map(x => [x, x]) },
    ], { spara: 'Lägg in', text: 'Ange e-post eller telefon — annars går personen inte att nå.' });
    if (!v) return;
    try { await api('POST', '/forfragningar', { ...v, varde_hint_sek: +v.varde_hint_sek || 0, svarsdatum: v.svarsdatum || null }); om(); }
    catch (e) { toastErr(e); }
  };

  el.querySelectorAll('[data-fta]').forEach(b => b.onclick = async () => {
    try { await api('POST', '/forfragningar/' + b.dataset.fta + '/tilldela', {}); om(); }
    catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-ffordela]').forEach(b => b.onclick = async () => {
    const v = await APP.form('Fördela förfrågan', [
      { k: 'user_id', l: 'Till', t: 'select', opt: folk.map(p => [p.id, p.namn || p.epost]) },
    ], { spara: 'Fördela', text: 'Den som får den måste kvittera själv — en omfördelning nollställer kvittensen.' });
    if (!v) return;
    try { await api('POST', '/forfragningar/' + b.dataset.ffordela + '/tilldela', v); om(); }
    catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-fkvitt]').forEach(b => b.onclick = async () => {
    try { await api('POST', '/forfragningar/' + b.dataset.fkvitt + '/ta-emot', {});
      APP.toast('Mottagen — den är din nu'); om(); } catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-fomv]').forEach(b => b.onclick = async () => {
    const v = await APP.form('Omvandla förfrågan', [
      { k: 'till', l: 'Till', t: 'select', v: 'affar',
        opt: [['affar', 'Affär i pipelinen'], ['lead', 'Lead att kvalificera']] },
      { k: 'titel', l: 'Rubrik (för affär)' },
      { k: 'varde_sek', l: 'Värde (kr)', t: 'number' },
    ], { spara: 'Omvandla' });
    if (!v) return;
    try {
      const r = await api('POST', '/forfragningar/' + b.dataset.fomv + '/omvandla',
        { ...v, varde_sek: +v.varde_sek || 0 });
      APP.toast(r.typ === 'affar' ? 'Affären är skapad' : 'Leadet är skapat');
      if (r.typ === 'affar') location.hash = '#crm-affar?id=' + r.skapad_id; else om();
    } catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-favf]').forEach(b => b.onclick = async () => {
    const v = await APP.form('Avfärda förfrågan', [
      { k: 'skal', l: 'Skäl', req: true, ph: 'Dubblett, fel bransch, utanför området …' },
    ], { spara: 'Avfärda' });
    if (!v) return;
    try { await api('POST', '/forfragningar/' + b.dataset.favf + '/avfard', v); om(); }
    catch (e) { toastErr(e); }
  });
}

// ---------- Leads ----------
// Ett lead är ärendet innan det är en affär. Hålls isär från pipelinen med flit: räknas
// allt som hört av sig med i prognosen blir prognosen värdelös.
const KALLOR = [['rekommendation', 'Rekommendation'], ['webb', 'Webb'], ['mässa', 'Mässa'], ['kall', 'Kall kontakt']];
const LSTATUS = [['ny', 'Ny'], ['kontaktad', 'Kontaktad'], ['kvalificerad', 'Kvalificerad'], ['avfärd', 'Avfärdad']];

async function leads(el) {
  let list; try { list = await api('GET', '/leads'); } catch (e) { return fail(el, e); }
  const oppna = list.filter(l => l.status !== 'omvandlad');
  const klara = list.filter(l => l.status === 'omvandlad');
  const hetta = p => p >= 70 ? 't-ok' : p >= 40 ? 't-warn' : '';
  const kort = l => `<div class="card" style="margin:8px 0"><div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px">
    <div><h3 style="margin:0">${esc(l.foretag || l.namn)}</h3>
      <div class="mute small">${esc(l.namn)}${l.epost ? ' · ' + esc(l.epost) : ''}${l.telefon ? ' · ' + esc(l.telefon) : ''}</div>
      <div class="mute small" style="margin-top:3px">${esc(KALLOR.find(k => k[0] === l.kalla) ? KALLOR.find(k => k[0] === l.kalla)[1] : l.kalla)}${l.omfattning ? ' · ' + esc(l.omfattning) : ''}${l.varde_sek ? ' · ' + fmt(l.varde_sek) : ''}</div>
      ${l.anteckning ? `<p class="small" style="margin:6px 0 0;max-width:62ch">${esc(l.anteckning)}</p>` : ''}</div>
    <div style="text-align:right"><span class="tag ${hetta(l.poang)}">${l.poang} poäng</span>
      <div class="mute small" style="margin-top:4px">${esc(l.status)}</div></div></div>
    ${l.status === 'omvandlad' ? '<p class="small mute" style="margin:8px 0 0">Omvandlad till affär.</p>'
      : `<div class="btns" style="margin-top:8px"><button class="pri" data-om="${esc(l.id)}">Omvandla till affär</button>
         <button data-red="${esc(l.id)}">Ändra</button><button data-bort="${esc(l.id)}">Ta bort</button></div>`}</div>`;

  el.innerHTML = `<div class="head"><div><h2>Leads</h2>
      <p class="small mute">Ärenden som inte är affärer än. Poängen räknas ur hur komplett och hur stort ärendet är – e-post, telefon, känd omfattning, värde och varifrån det kom.</p></div>
    <div class="btns"><button class="pri" id="nyLead">Nytt lead</button></div></div>
    ${oppna.length ? oppna.map(kort).join('') : '<div class="card"><p class="mute">Inga öppna leads. Allt som hör av sig läggs här först och omvandlas när det bär.</p></div>'}
    ${klara.length ? `<h3 style="margin-top:18px">Omvandlade (${klara.length})</h3>` + klara.map(kort).join('') : ''}`;

  const falt = (l = {}) => [
    { k: 'name', l: 'Kontaktperson', req: true, v: l.namn, ph: 'Erik Ek' },
    { k: 'company', l: 'Företag', v: l.foretag },
    { k: 'email', l: 'E-post', v: l.epost },
    { k: 'phone', l: 'Telefon', v: l.telefon },
    { k: 'source', l: 'Varifrån kom det', t: 'select', v: l.kalla || 'kall', opt: KALLOR },
    { k: 'scope', l: 'Omfattning', t: 'select', v: l.omfattning || '', opt: [['', '– vet inte än –'], ['VVS', 'VVS'], ['Badrum', 'Badrum'], ['Prefab avlopp', 'Prefab avlopp'], ['Smart Hangers', 'Smart Hangers']] },
    { k: 'value_hint_sek', l: 'Ungefärligt värde (kr)', t: 'number', v: l.varde_sek || 0 },
    { k: 'note', l: 'Anteckning', t: 'textarea', v: l.anteckning },
  ];

  $('#nyLead', el).onclick = async () => {
    const v = await APP.form('Nytt lead', falt(), { spara: 'Spara lead',
      text: 'Fyll i det du vet. Poängen räknas om varje gång du fyller på.' });
    if (!v) return;
    try { await api('POST', '/leads', v); APP.toast('Leadet är sparat.'); leads(el); } catch (e) { toastErr(e); }
  };
  el.querySelectorAll('[data-red]').forEach(b => b.onclick = async () => {
    const l = list.find(x => x.id === b.dataset.red);
    const v = await APP.form('Ändra lead', falt(l).concat([
      { k: 'status', l: 'Status', t: 'select', v: l.status, opt: LSTATUS }]));
    if (!v) return;
    try { await api('PATCH', '/leads/' + l.id, v); leads(el); } catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-om]').forEach(b => b.onclick = async () => {
    const l = list.find(x => x.id === b.dataset.om);
    const v = await APP.form('Omvandla till affär', [
      { k: 'titel', l: 'Affärens namn', v: (l.foretag || l.namn) + (l.omfattning ? ' – ' + l.omfattning : ' – förfrågan') },
      { k: 'varde_sek', l: 'Värde (kr)', t: 'number', v: l.varde_sek || 0 },
    ], { spara: 'Omvandla', text: 'Kunden och kontaktpersonen skapas samtidigt, och affären hamnar på steget Förfrågan.' });
    if (!v) return;
    try { const j = await api('POST', '/leads/' + l.id + '/omvandla', { titel: v.titel, varde_sek: v.varde_sek });
      APP.toast('Affären ' + j.affar.title + ' är skapad.'); location.hash = 'crm-pipeline';
    } catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-bort]').forEach(b => b.onclick = async () => {
    const l = list.find(x => x.id === b.dataset.bort);
    const v = await APP.form('Ta bort leadet?', [], { spara: 'Ta bort',
      text: (l.foretag || l.namn) + ' tas bort och går inte att få tillbaka.' });
    if (!v) return;
    try { await api('DELETE', '/leads/' + l.id); leads(el); } catch (e) { toastErr(e); }
  });
}

// ---------- Positioner: alternativ, kryss och hitrate (Dahls steg 9, 10, 16B, 17, 22, 23) ----------
// Grundorsakerna (09.08). Listan är utökbar (09.09): säljchef och admin lägger till fler under Rapporter,
// och positionsvyn hämtar den aktuella listan från servern.
const ORSAKER = [['pris', 'Pris'], ['konkurrent', 'Konkurrent'], ['leveranstid', 'Leveranstid'],
                 ['kunden fick inte projektet', 'Kunden fick inte projektet']];
const orsakNamn = k => (ORSAKER.find(x => x[0] === k) || [k, k.charAt(0).toUpperCase() + k.slice(1)])[1];
async function laddaOrsaker() {
  try { const r = await api('GET', '/hitrate/orsaker');
    (r.orsaker || []).forEach(o => { if (!ORSAKER.find(x => x[0] === o)) ORSAKER.push([o, orsakNamn(o)]); }); } catch (e) { /* grundlistan räcker */ }
}
const GRUPPNAMN = { global: 'Global brand', prioriterad: 'Prioriterat varumärke', ovrig: 'Övrigt', prefab: 'Prefab (Knappens)' };

async function tabPositioner(body, d, el) {
  if (!d.offers.length) { body.innerHTML = '<p class="mute">Ingen offertversion ännu. Spara en från Mängdning &amp; offert.</p>'; return; }
  const v = d.offers[d.offers.length - 1];
  let j, jf;
  try {
    await laddaOrsaker();
    j = await api('GET', '/offers/' + v.id + '/lines');
    jf = await api('GET', '/offers/' + v.id + '/jamfor');
  } catch (e) { body.innerHTML = `<p class="mute">${esc(e.message)}</p>`; return; }

  const rad = (p, aa) => `<tr class="${aa ? 'altrad' : ''}${p.vald ? ' vald' : ''}">
    <td><input type="checkbox" data-mark="${esc(p.id)}" title="Markera för utfall på flera positioner"></td>
    <td><input type="checkbox" data-val="${esc(p.id)}"${p.vald ? ' checked' : ''} title="Vald i beställningsunderlaget"></td>
    <td class="mono">${esc(p.pos)}</td>
    <td>${aa ? '<span class="altpil">↳</span> ' : ''}${esc(p.beskrivning)}
      ${p.fabrikat ? `<span class="tag">${esc(p.fabrikat)}</span>` : ''}
      ${aa ? `<span class="tag small">${esc(GRUPPNAMN[p.grupp] || p.grupp)}</span>` : ''}
      ${p.vald && p.vald_av ? `<span class="small mute">vald av ${esc(p.vald_av === 'kund' ? 'kunden' : 'säljaren')}</span>` : ''}</td>
    <td class="num">${esc(p.rsk || '')}</td>
    <td class="num">${APP.nf1.format(p.antal)} ${esc(p.enhet)}${p.antal_bestalld != null && p.antal_bestalld !== p.antal ? `<div class="small" title="Ändrat av säljaren i beställningen">beställt ${APP.nf1.format(p.antal_bestalld)}</div>` : ''}
      ${p.vald ? `<button data-antal-best="${esc(p.id)}" data-a="${p.antal_bestalld != null ? p.antal_bestalld : p.antal}" class="small">Ändra antal</button>` : ''}</td>
    <td class="num">${p.pris_sek ? fmt(p.pris_sek) : (p.ej_offererad ? '<span class="tag">ej offererad</span>' : '<span class="tag t-warn">saknar pris</span>')}
      ${!p.pris_sek && !aa ? `<label class="small"><input type="checkbox" data-ejoff="${esc(p.id)}"${p.ej_offererad ? ' checked' : ''}> ej offererad</label>` : ''}</td>
    <td><select data-status="${esc(p.id)}">
        <option value="oppen"${p.status === 'oppen' ? ' selected' : ''}>Öppet</option>
        <option value="sald"${p.status === 'sald' ? ' selected' : ''}>Sålt</option>
        <option value="forlorad"${p.status === 'forlorad' ? ' selected' : ''}>Förlorat</option></select>
      ${p.status === 'forlorad' ? `<select data-orsak="${esc(p.id)}" style="margin-top:4px">
        ${ORSAKER.map(([k, l]) => `<option value="${esc(k)}"${p.forlust_orsak === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        ${p.konkurrent ? `<div class="small mute">${esc(p.konkurrent)}${p.prisskillnad_sek != null ? ' · ' + fmt(p.prisskillnad_sek) : ''}</div>` : ''}` : ''}
      ${p.antal > 1 && p.status !== 'sald' ? `<button data-dela="${esc(p.id)}" data-antal="${p.antal}" class="small" style="margin-top:4px" title="En del av antalet såldes (09.03)">Delvis såld</button>` : ''}</td>
    <td>${aa ? `<button data-bortalt="${esc(p.id)}" class="small">Ta bort</button>`
             : `<button data-nyalt="${esc(p.pos)}" class="small">+ Alternativ</button>`}</td></tr>`;

  body.innerHTML = `<div class="row" style="justify-content:space-between;align-items:baseline">
      <div><b>Version ${v.number}</b> · ${esc(v.status)}</div>
      <div class="small mute">${j.antal_valda} av ${j.poster.length} valda · ${fmt(j.valt_belopp_sek)}</div></div>
    ${jf.poster_med_alternativ ? `<div class="note prosa small" style="margin:10px 0">
      <b>Jämför:</b> det föreskrivna kostar ${fmt(jf.foreskrivet_sek)}. Billigaste vägen med alternativen
      ${fmt(jf.billigaste_vagen_sek)} — ${jf.skillnad_sek < 0 ? 'en besparing på ' + fmt(-jf.skillnad_sek)
        : jf.skillnad_sek > 0 ? 'dyrare med ' + fmt(jf.skillnad_sek) : 'ingen skillnad'}.
      Alternativ finns på ${jf.poster_med_alternativ} av ${jf.poster_totalt} poster.</div>` : ''}
    <div class="tblwrap"><table class="postbl"><thead><tr>
      <th title="Markera">◻</th><th title="Vald">✓</th><th>Pos</th><th>Beskrivning</th><th class="num">RSK</th><th class="num">Mängd</th>
      <th class="num">Pris</th><th>Hitrate</th><th></th></tr></thead><tbody>
      ${j.poster.map(p => rad(p, false) + (p.alternativ || []).map(a => rad(a, true)).join('')).join('')}
    </tbody></table></div>
    <div class="row small" id="massa" style="gap:8px;flex-wrap:wrap;margin-top:10px;align-items:center">
      <b>Markerade:</b>
      <select id="mStatus"><option value="sald">Sålt</option><option value="forlorad">Förlorat</option><option value="oppen">Öppet</option></select>
      <select id="mOrsak">${ORSAKER.map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join('')}</select>
      <input id="mKonk" placeholder="Konkurrent" style="width:10em"><input id="mDiff" type="number" placeholder="Prisskillnad kr" style="width:9em">
      <button id="mSatt">Sätt utfall</button><button id="mAlla" class="small">Markera alla</button></div>
    <div class="btns" style="margin-top:10px">
      <button class="pri" id="bestall">Beställningsunderlag</button>
      <button id="hitrate">Visa hitrate</button>
      <button id="normtid">Räkna tid</button></div>
    <div id="posUt"></div>`;

  const om = () => tabPositioner(body, d, el);

  body.querySelectorAll('[data-val]').forEach(c => c.onchange = async () => {
    try { await api('PATCH', '/offers/' + v.id + '/lines/' + c.dataset.val + '/val', { vald: c.checked }); om(); }
    catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-status]').forEach(sel => sel.onchange = async () => {
    const orsak = sel.value === 'forlorad' ? ORSAKER[0][0] : '';
    try { await api('PATCH', '/offers/' + v.id + '/lines/' + sel.dataset.status + '/status',
      { status: sel.value, forlust_orsak: orsak }); om(); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-orsak]').forEach(sel => sel.onchange = async () => {
    try { await api('PATCH', '/offers/' + v.id + '/lines/' + sel.dataset.orsak + '/status',
      { status: 'forlorad', forlust_orsak: sel.value }); om(); } catch (e) { toastErr(e); }
  });
  $('#mAlla', body).onclick = () => body.querySelectorAll('[data-mark]').forEach(c => { c.checked = true; });
  $('#mSatt', body).onclick = async () => {
    const ids = [...body.querySelectorAll('[data-mark]:checked')].map(c => c.dataset.mark);
    if (!ids.length) { APP.toast('Markera positionerna först'); return; }
    const st = $('#mStatus', body).value, diff = $('#mDiff', body).value;
    try { await api('PATCH', '/offers/' + v.id + '/lines/status', { line_ids: ids, status: st,
      forlust_orsak: st === 'forlorad' ? $('#mOrsak', body).value : '', konkurrent: $('#mKonk', body).value.trim(),
      prisskillnad_sek: diff === '' ? null : Math.round(+diff) }); APP.toast(ids.length + ' positioner uppdaterade'); om(); }
    catch (e) { toastErr(e); }
  };
  body.querySelectorAll('[data-dela]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Delvis såld position', [
      { k: 'sald_antal', l: 'Sålt antal (av ' + b.dataset.antal + ')', t: 'number', req: true },
      { k: 'rest_status', l: 'Resten', t: 'select', v: 'forlorad', opt: [['forlorad', 'Förlorad'], ['oppen', 'Fortfarande öppen']] },
      { k: 'forlust_orsak', l: 'Orsak för resten', t: 'select', v: 'pris', opt: ORSAKER },
      { k: 'konkurrent', l: 'Konkurrent' },
    ], { spara: 'Dela', text: 'Positionen delas i en såld del och en rest med samma positionsnummer. Summan ändras inte.' });
    if (!f) return;
    try { await api('POST', '/offers/' + v.id + '/lines/' + b.dataset.dela + '/dela', { ...f, sald_antal: +f.sald_antal }); om(); }
    catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-nyalt]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Alternativ till position ' + b.dataset.nyalt, [
      { k: 'beskrivning', l: 'Vad erbjuds i stället', req: true },
      { k: 'fabrikat', l: 'Fabrikat', ph: 'Purmo, LK, Geberit …' },
      { k: 'grupp', l: 'Varumärkesgrupp', t: 'select', v: 'ovrig',
        opt: [['global', 'Global brand'], ['prioriterad', 'Prioriterat varumärke'], ['ovrig', 'Övrigt'], ['prefab', 'Prefab (Knappens)']] },
      { k: 'rsk', l: 'RSK-nummer' },
      { k: 'pris_sek', l: 'Pris (kr)', t: 'number', req: true },
    ], { spara: 'Lägg till', text: 'Alternativet ärver mängden från den föreskrivna positionen — samma behov, annan vara.' });
    if (!f) return;
    try { await api('POST', '/offers/' + v.id + '/alternativ', { alternativ_till: b.dataset.nyalt, ...f }); om(); }
    catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-ejoff]').forEach(c => c.onchange = async () => {
    try { await api('PATCH', '/offers/' + v.id + '/lines/' + c.dataset.ejoff + '/ej-offererad', { ej_offererad: c.checked }); om(); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-antal-best]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Antal i beställningen', [{ k: 'antal', l: 'Antal', t: 'number', v: b.dataset.a }], { spara: 'Spara', text: 'Avvikelsen mot det kunden valde märks i beställningsunderlaget.' });
    if (!f || f.antal === '' || f.antal == null) return;
    try { await api('PATCH', '/offers/' + v.id + '/lines/' + b.dataset.antalBest + '/antal', { antal: Number(f.antal) }); om(); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-bortalt]').forEach(b => b.onclick = async () => {
    try { await api('DELETE', '/offers/' + v.id + '/alternativ/' + b.dataset.bortalt); om(); } catch (e) { toastErr(e); }
  });

  $('#bestall', body).onclick = async () => {
    try {
      const u = await api('GET', '/offers/' + v.id + '/bestallningsunderlag');
      $('#posUt', body).innerHTML = `<div class="card" style="margin-top:10px"><h3>Beställningsunderlag</h3>
        <p class="small mute">${u.antal_poster} poster · ${fmt(u.summa_sek)}${u.valt_av_kunden ? ' · ' + u.valt_av_kunden + ' valda av kunden' : ''}${u.avvikelser ? ' · <b>' + u.avvikelser + ' avvikelser mot kundens val</b>' : ''}. Går alltid tillbaka till säljaren för granskning.</p>
        <button id="regBest" class="pri" data-kanal="m3" title="Steg 21: ordern går digitalt till M3, säljaren knackar inte in den">Order direkt till M3</button> <button id="regBestWs" data-kanal="webbshop" title="Steg 21: ordern läggs via webbshoppen">Order via webbshoppen</button> <span id="regUt" class="small mute"></span>
        <div class="tblwrap"><table><thead><tr><th>Pos</th><th>RSK</th><th>Beskrivning</th><th class="num">Mängd</th><th class="num">Pris</th></tr></thead><tbody>
        ${u.poster.map(p => `<tr><td class="mono">${esc(p.pos)}</td><td class="mono">${esc(p.rsk || '')}</td>
          <td>${esc(p.beskrivning)}${p.ersatter_foreskrivet ? `<span class="small mute"> ersätter pos ${esc(p.ersatter_foreskrivet)}</span>` : ''}${(p.avvikelse || []).map(a => `<div class="small" style="color:var(--warn)">${esc(a)}</div>`).join('')}</td>
          <td class="num">${APP.nf1.format(p.antal)} ${esc(p.enhet)}</td><td class="num">${fmt(p.pris_sek)}</td></tr>`).join('')}
        </tbody></table></div></div>`;
      const regBest = async (btn) => {
        try {
          const o = await api('POST', '/offers/' + v.id + '/bestallning', { kanal: btn.dataset.kanal });
          const vag = o.kanal === 'webbshop' ? 'via webbshoppen' : 'direkt till M3';
          $('#regUt', body).textContent = o.redan_registrerad ? 'Redan registrerad ' + (o.created_at || '').slice(0, 10) + ' (' + vag + ') – ingen ny beställning skapades.' : 'Registrerad, order ' + vag + '. Kunden har fått orderbekräftelsen.' + (o.prefab && o.prefab.length ? ' Order till Knappens: ' + o.prefab.length + ' prefab-positioner.' : '');
          const ut = $('#regUt', body), a = document.createElement('a');
          a.href = '#'; a.textContent = ' Hämta orderfilen'; a.onclick = async ev => {
            ev.preventDefault();
            const r = await fetch(APP.crmBas() + '/orders/' + o.id + '/orderfil', { headers: APP.token ? { Authorization: 'Bearer ' + APP.token } : {} });
            if (!r.ok) return toastErr(new Error('Orderfilen kunde inte hämtas (' + r.status + ').'));
            APP.download('order_' + (o.kanal || 'm3') + '.csv', await r.text(), 'text/csv');
          };
          ut.appendChild(a);
        } catch (e) { toastErr(e); }
      };
      $('#regBest', body).onclick = () => regBest($('#regBest', body));
      $('#regBestWs', body).onclick = () => regBest($('#regBestWs', body));
    } catch (e) { toastErr(e); }
  };
  $('#normtid', body).onclick = () => visaNormtid(body, v, d);
  $('#hitrate', body).onclick = async () => {
    try {
      const hr = await api('GET', '/deals/' + d.id + '/hitrate');
      const orsaker = Object.entries(hr.orsaker || {});
      $('#posUt', body).innerHTML = `<div class="card" style="margin-top:10px"><h3>Hitrate</h3>
        <div class="grid"><div class="kpi"><div class="v">${hr.hitrate_procent == null ? '–' : String(hr.hitrate_procent).replace('.', ',') + ' %'}</div><div class="l">i värde, av det avgjorda</div></div>
        <div class="kpi"><div class="v">${hr.hitrate_antal_procent == null ? '–' : String(hr.hitrate_antal_procent).replace('.', ',') + ' %'}</div><div class="l">i antal (${hr.antal ? hr.antal.sald + ' sålda, ' + hr.antal.forlorad + ' förlorade, ' + hr.antal.oppen + ' öppna' : ''})</div></div>
        <div class="kpi"><div class="v">${fmt(hr.sald_sek)}</div><div class="l">sålt</div></div>
        <div class="kpi"><div class="v">${fmt(hr.oppen_sek)}</div><div class="l">öppet</div></div>
        <div class="kpi"><div class="v">${fmt(hr.forlorad_sek)}</div><div class="l">förlorat</div></div></div>
        ${orsaker.length ? '<h4 style="margin-top:12px">Varför inte resten</h4><ul class="small">'
          + orsaker.map(([k, o]) => `<li>${esc(orsakNamn(k))}: ${o.antal} st · ${fmt(o.belopp_sek)}</li>`).join('')
          + '</ul>' : '<p class="small mute" style="margin-top:10px">Inget är förlorat än.</p>'}
        ${hr.kunden_fick_inte && hr.kunden_fick_inte.antal ? `<p class="small">Utan "kunden fick inte projektet" (räknas separat): ${hr.hitrate_exkl_kunden_procent == null ? '–' : String(hr.hitrate_exkl_kunden_procent).replace('.', ',') + ' %'}</p>` : ''}
        ${hr.sald_sek ? `<p class="small mute">Sålt föreskrivet ${fmt(hr.sald_foreskrivet_sek || 0)} · sålt alternativ ${fmt(hr.sald_alternativ_sek || 0)}</p>` : ''}</div>`;
    } catch (e) { toastErr(e); }
  };
}

// ---------------------------------------------------------------- Pris och simulering
// Att räkna på en rabatt och att ge den är två skilda saker. Alla får räkna; vad som händer när
// man trycker beror på rollens gräns, och det står utskrivet innan man trycker.
async function tabPris(body, d, el) {
  if (!d.offers.length) {
    body.innerHTML = '<p class="mute">Ingen offertversion ännu. Spara en från Mängdning &amp; offert.</p>';
    return;
  }
  const v = d.offers[d.offers.length - 1];
  let g, hist, bas;
  try {
    g = await api('GET', '/prisanpassning/granser');
    hist = await api('GET', '/offers/' + v.id + '/prisanpassningar');
    bas = await api('POST', '/offers/' + v.id + '/simulera', { procent: 0 });   // kalkylgrupper och krigskassan
  } catch (e) { return toastErr(e); }
  const grupper = bas.kalkylgrupper || [], kassa = bas.krigskassa || {};

  const gr = g.din;
  const gransText = gr.procent == null && gr.belopp_sek == null
    ? 'Du har ingen gräns.'
    : `Din gräns som ${esc(gr.roll)}: ${APP.pct(gr.procent)} och ${fmt(gr.belopp_sek)}. `
      + 'Båda måste rymmas — en procent på en stor offert är mycket pengar.';

  const beslutande = (g.beslutande || []).includes(gr.roll);

  body.innerHTML = `
    <div class="card"><h3>Simulera</h3>
      <p class="small mute">Räkningen sparar ingenting. Rabatten äter marginal, aldrig inköpspriset —
      inköpet är vad varan kostar Dahl och ändras inte av att någon vill sälja billigare.</p>
      <div class="row" style="gap:12px;flex-wrap:wrap;align-items:flex-end">
        <label class="small">Rabatt i procent<br><input id="pProc" type="number" step="0.1" min="0" max="100" style="width:7em"></label>
        <span class="small mute">eller</span>
        <label class="small">Rabatt i kronor<br><input id="pBel" type="number" step="100" min="0" style="width:9em"></label>
        <label class="small">Gäller<br><select id="pGrp"><option value="">hela offerten</option>${grupper.map(x => `<option value="${esc(x.kalkylgrupp)}">${esc(x.kalkylgrupp)} (${fmt(x.pris_sek)})</option>`).join('')}</select></label>
        <button class="pri" id="pSim">Räkna</button>
      </div>
      <p class="small mute" style="margin-top:8px">${gransText}</p>
      <div id="pUt"></div>
    </div>

    <div class="card" style="margin-top:14px"><h3>Krigskassan</h3>
      ${kassa.tilldelat_sek == null ? '<p class="small mute">Ingen krigskassa är tilldelad.</p>'
        : `<div class="grid g4"><div class="kpi"><div class="v">${fmt(kassa.tilldelat_sek)}</div><div class="l">tilldelat ${esc(kassa.period || '')}</div></div>
          <div class="kpi"><div class="v">${fmt(kassa.reserverat_sek)}</div><div class="l">äskat, väntar beslut</div></div>
          <div class="kpi"><div class="v">${fmt(kassa.anvant_sek)}</div><div class="l">använt</div></div>
          <div class="kpi"><div class="v">${fmt(kassa.tillgangligt_sek)}</div><div class="l">kvar</div></div></div>`}
      ${beslutande ? '<button id="pKassa" style="margin-top:8px">Tilldela krigskassa</button>' : ''}
      ${gr.roll === 'admin' ? '<button id="pGranser" style="margin-top:8px">Ändra beloppsgränser</button>' : ''}
    </div>

    <div class="card" style="margin-top:14px"><h3>Historik</h3>
      ${hist.poster.length ? `<div class="tblwrap"><table><thead><tr><th>Begärd av</th><th class="n">Rabatt</th>
        <th class="n">TB före</th><th class="n">TB efter</th><th>Motiv</th><th>Läge</th><th></th></tr></thead><tbody>
        ${hist.poster.map(p => `<tr><td>${esc(p.begard_av)} <span class="small mute">${esc(p.begard_roll)}</span></td>
          <td class="n">${fmt(p.rabatt_sek)}<span class="small mute"> ${APP.pct(p.rabatt_procent)}</span></td>
          <td class="n">${fmt(p.tb_fore_sek)}</td><td class="n">${fmt(p.tb_efter_sek)}</td>
          <td class="small">${esc(p.motiv || '')}${p.kalkylgrupp ? `<div class="mute">gäller ${esc(p.kalkylgrupp)}</div>` : ''}${p.ur_krigskassa ? '<div><span class="tag">ur krigskassan</span></div>' : ''}
            ${p.fraga ? `<div><b>Fråga:</b> ${esc(p.fraga)}</div>` : ''}${p.svar ? `<div><b>Svar:</b> ${esc(p.svar)}</div>` : ''}</td>
          <td>${LAGE(p.status)}<span class="small mute"> ${esc(p.skal || '')}</span></td>
          <td>${p.status === 'vantar' && beslutande
            ? `<button data-godkann="${p.id}">Godkänn</button> <button data-avsla="${p.id}">Avslå</button> <button data-fraga="${p.id}">Fråga</button>` : ''}
            ${p.status === 'vantar' && p.fraga && !p.svar ? `<button data-svara="${p.id}">Svara</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="small mute">Ingen prisanpassning på den här versionen.</p>'}
    </div>`;

  const om = () => tabPris(body, d, el);
  let senaste = null;

  $('#pSim', body).onclick = async () => {
    const procent = parseFloat($('#pProc', body).value) || 0;
    const belopp = parseFloat($('#pBel', body).value) || 0;
    if (procent && belopp) return APP.toast('Ange antingen procent eller kronor, inte båda');
    if (!procent && !belopp) return APP.toast('Ange en rabatt att räkna på');
    const kalkylgrupp = $('#pGrp', body).value;
    let r;
    try { r = await api('POST', '/offers/' + v.id + '/simulera', { procent, belopp_sek: belopp, kalkylgrupp }); }
    catch (e) { return toastErr(e); }
    senaste = { procent, belopp, kalkylgrupp, r };

    $('#pUt', body).innerHTML = `<div style="margin-top:12px">
      <div class="grid g4">
        <div class="kpi"><div class="v">${fmt(r.efter.total_sek)}</div>
          <div class="l">pris efter <span class="mute">(${fmt(r.fore.total_sek)})</span></div></div>
        <div class="kpi"><div class="v">−${fmt(r.rabatt_sek)}</div><div class="l">rabatt ${APP.pct(r.rabatt_procent)}</div></div>
        <div class="kpi"><div class="v">${fmt(r.efter.tb_sek)}</div>
          <div class="l">täckningsbidrag <span class="mute">(${fmt(r.fore.tb_sek)})</span></div></div>
        <div class="kpi"><div class="v">${APP.pct(r.efter.tg_procent)}</div>
          <div class="l">täckningsgrad <span class="mute">(${APP.pct(r.fore.tg_procent)})</span></div></div>
      </div>
      ${r.under_inkop.length ? `<div class="note prosa" style="margin-top:10px"><b>Under inköp:</b>
        ${esc(r.under_inkop.join(', '))}. Det är en förlustaffär och avgörs av administratör.</div>` : ''}
      <div class="note prosa" style="margin-top:10px">${r.far_verkstalla
        ? 'Det här får du ge själv — ' + esc(r.skal) + '.'
        : 'Det här får du inte ge själv: ' + esc(r.skal) + '. Begäran blir liggande för beslut.'}</div>
      <div class="row" style="gap:10px;margin-top:10px;align-items:flex-end">
        <label class="small" style="flex:1">Motiv<br><input id="pMotiv" style="width:100%" placeholder="Möter konkurrent, stor volym …"></label>
        ${kassa.tilldelat_sek != null ? '<label class="small"><input type="checkbox" id="pKrig"> äska ur krigskassan</label>' : ''}
        <button class="pri" id="pSkicka">${r.far_verkstalla ? 'Verkställ' : 'Begär beslut'}</button>
      </div>
      <div class="tblwrap" style="margin-top:12px"><table><thead><tr><th>Post</th>
        <th class="n">Pris före</th><th class="n">Pris efter</th>
        <th class="n">Marginal före</th><th class="n">Marginal efter</th></tr></thead><tbody>
        ${r.rader.map(x => `<tr><td>${esc(x.beskrivning)}</td><td class="n">${fmt(x.pris_fore_sek)}</td>
          <td class="n">${fmt(x.pris_efter_sek)}</td><td class="n">${APP.pct(x.marginal_fore)}</td>
          <td class="n">${APP.pct(x.marginal_efter)}</td></tr>`).join('')}
      </tbody></table></div></div>`;

    $('#pSkicka', body).onclick = async () => {
      const motiv = ($('#pMotiv', body).value || '').trim();
      if (!motiv) return APP.toast('Skriv ett motiv — det är det beslutet vilar på');
      try {
        const p = await api('POST', '/offers/' + v.id + '/prisanpassning',
          { procent: senaste.procent, belopp_sek: senaste.belopp, kalkylgrupp: senaste.kalkylgrupp, motiv,
            ur_krigskassa: !!($('#pKrig', body) && $('#pKrig', body).checked) });
        APP.toast(p.status === 'verkstalld'
          ? 'Verkställd som ny offertversion'
          : 'Begäran ligger för beslut');
        om();
      } catch (e) { toastErr(e); }
    };
  };

  body.querySelectorAll('[data-godkann]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Godkänn prisanpassningen', [
      { k: 'kommentar', l: 'Kommentar', t: 'textarea' },
    ], { spara: 'Godkänn', text: 'Godkännandet skapar en ny offertversion med det nya priset. Den gamla versionen står kvar.' });
    if (!f) return;
    try { await api('POST', '/prisanpassningar/' + b.dataset.godkann + '/godkann', f); om(); }
    catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-fraga]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Fråga den som bad', [{ k: 'text', l: 'Fråga', t: 'textarea', req: true }],
      { spara: 'Skicka frågan', text: 'Begäran väntar kvar. Den som bad får en uppgift att svara.' });
    if (!f) return;
    try { await api('POST', '/prisanpassningar/' + b.dataset.fraga + '/fraga', f); om(); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-svara]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Svara på frågan', [{ k: 'text', l: 'Svar', t: 'textarea', req: true }], { spara: 'Svara' });
    if (!f) return;
    try { await api('POST', '/prisanpassningar/' + b.dataset.svara + '/svar', f); om(); } catch (e) { toastErr(e); }
  });
  if ($('#pKassa', body)) $('#pKassa', body).onclick = async () => {
    const f = await APP.form('Tilldela krigskassa', [
      { k: 'tilldelat_sek', l: 'Belopp (kr)', t: 'number', req: true, v: kassa.tilldelat_sek ?? '' },
      { k: 'period', l: 'Period', v: kassa.period || '' }], { spara: 'Spara' });
    if (!f) return;
    try { await api('PUT', '/krigskassa', f); om(); } catch (e) { toastErr(e); }
  };
  if ($('#pGranser', body)) $('#pGranser', body).onclick = async () => {
    const roller = Object.keys(g.alla || {}).filter(r => r !== 'admin');
    const f = await APP.form('Beloppsgränser per roll', roller.flatMap(r => [
      { k: r + '_p', l: r + ': procent', t: 'number', v: g.alla[r].procent ?? '' },
      { k: r + '_b', l: r + ': kronor', t: 'number', v: g.alla[r].belopp_sek ?? '' }]),
      { spara: 'Spara', text: 'Båda gränserna måste rymmas. Ändringen loggas med vem och när.' });
    if (!f) return;
    const granser = {};
    roller.forEach(r => { granser[r] = { procent: f[r + '_p'] === '' ? null : Number(f[r + '_p']), belopp_sek: f[r + '_b'] === '' ? null : Number(f[r + '_b']) }; });
    try { await api('PUT', '/prisanpassning/granser', { granser }); om(); } catch (e) { toastErr(e); }
  };
  body.querySelectorAll('[data-avsla]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Avslå prisanpassningen', [
      { k: 'kommentar', l: 'Skäl', t: 'textarea', req: true },
    ], { spara: 'Avslå' });
    if (!f) return;
    try { await api('POST', '/prisanpassningar/' + b.dataset.avsla + '/avsla', f); om(); }
    catch (e) { toastErr(e); }
  });
}

const LAGE = s => ({
  verkstalld: '<span class="badge ok">verkställd</span>',
  vantar: '<span class="badge warn">väntar beslut</span>',
  godkand: '<span class="badge ok">godkänd</span>',
  avslagen: '<span class="badge neg">avslagen</span>',
}[s] || esc(s));

// ---------------------------------------------------------------- Leverans
// Kundens stående önskemål gäller om etappen inte säger annat, och det som inte är planerat
// räknas ut och visas. En plan som ser komplett ut men saknar material är värre än ingen plan.
const LSTATUSAR = [['planerad', 'planerad'], ['bekraftad', 'bekräftad'],
                   ['levererad', 'levererad'], ['installd', 'inställd']];
const LOSSNINGAR = ['bakgavellyft', 'truck', 'kran', 'lossas av mottagaren'];
const MARKNINGAR = ['ingen', 'per våning', 'per zon', 'per lägenhet', 'per position'];
const KOSTNAD = { lossning: 'Lossning', inbarning: 'Inbärning', sarskild_tid: 'Särskild leveranstid', ovrigt: 'Övrigt' };
const DAGAR = ['måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'];

async function tabLeverans(body, d, el) {
  if (!d.offers.length) {
    body.innerHTML = '<p class="mute">Ingen offertversion ännu. Spara en från Mängdning &amp; offert.</p>';
    return;
  }
  const v = d.offers[d.offers.length - 1];
  let j;
  try { j = await api('GET', '/offers/' + v.id + '/leveranser'); }
  catch (e) { return toastErr(e); }
  const lg = j.logistik || {};
  const harLog = Object.keys(lg).length > 0;

  const etapp = e => `<div class="card" style="margin-top:10px">
    <div class="row" style="justify-content:space-between;align-items:flex-start">
      <div><b>${e.nummer}. ${esc(e.namn)}</b>
        <div class="small mute">${e.datum ? esc(e.datum) : 'inget datum'} ·
          ${esc(e.adress || 'ingen adress')}${e.fran_kund.adress && e.adress ? ' <i>(kundens vanliga)</i>' : ''}
          ${e.mottagare ? ' · ' + esc(e.mottagare) : ''}
          ${e.markning ? ' · märks ' + esc(e.markning) : ''}</div></div>
      <div class="row" style="gap:6px">
        <select data-lstatus="${e.id}">${LSTATUSAR.map(([k, l]) =>
          `<option value="${k}"${e.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <button data-fsedel="${e.id}">Följesedel</button>
        ${e.status === 'levererad' || e.status === 'installd' ? '' : `<button data-lflytta="${e.id}" data-datum="${esc(e.datum || '')}">Flytta datum</button>`}
        <button data-lkost="${e.id}">+ Kostnad</button>
        ${e.status === 'levererad' ? '' : `<button data-lbort="${e.id}">Ta bort</button>`}
      </div></div>
    ${e.avvikelser.length ? `<div class="note prosa" style="margin-top:8px"><b>Avviker från kundens önskemål:</b>
      ${esc(e.avvikelser.join('. '))}.</div>` : ''}
    <div class="tblwrap" style="margin-top:8px"><table><thead><tr><th>Pos</th><th>Beskrivning</th>
      <th class="n">Antal</th></tr></thead><tbody>
      ${e.poster.map(p => `<tr><td class="mono">${esc(p.pos)}</td>
        <td>${esc(p.beskrivning)}${p.delleverans ? `<span class="small mute"> delleverans av ${APP.nf1.format(p.av_antal)}</span>` : ''}</td>
        <td class="n">${APP.nf1.format(p.antal)} ${esc(p.enhet)}</td></tr>`).join('')}
      ${(e.kostnader || []).map(k => `<tr><td></td><td>${esc(KOSTNAD[k.typ] || k.typ)}${k.beskrivning ? ' – ' + esc(k.beskrivning) : ''}
        <button data-kbort="${k.id}" data-lev="${e.id}" class="small">Ta bort</button></td><td class="n">${fmt(k.belopp_sek)}</td></tr>`).join('')}
    </tbody></table></div></div>`;

  body.innerHTML = `
    <div class="card"><h3>Kundens logistik</h3>
      ${harLog ? `<p class="small">${esc(lg.adress || 'ingen adress')}${lg.mottagare ? ' · ' + esc(lg.mottagare) : ''}${lg.telefon ? ' · ' + esc(lg.telefon) : ''}</p>
        <p class="small mute">
          ${lg.veckodagar && lg.veckodagar.length ? 'Tar emot ' + lg.veckodagar.map(i => DAGAR[i]).join(', ') : 'Tar emot alla dagar'}
          ${lg.tid_fran && lg.tid_till ? ' ' + esc(lg.tid_fran) + '–' + esc(lg.tid_till) : ''}
          ${lg.varseltid_dagar ? ' · ' + lg.varseltid_dagar + ' dagars varsel' : ''}
          ${lg.lossning && lg.lossning.length ? ' · ' + esc(lg.lossning.join(', ')) : ''}
          ${lg.markning ? ' · märks ' + esc(lg.markning) : ''}</p>
        ${lg.anvisning ? `<p class="small">${esc(lg.anvisning)}</p>` : ''}`
        : '<p class="small mute">Inga stående önskemål sparade. Varje etapp börjar då från ingenting.</p>'}
      <div class="btns" style="margin-top:8px">
        <button id="lRedLog"${d.customer_id ? '' : ' disabled title="Affären saknar kund"'}>
          ${harLog ? 'Ändra' : 'Ange logistik'}</button></div>
    </div>

    <div class="card" style="margin-top:14px">
      <div class="row" style="justify-content:space-between;align-items:center">
        <h3 style="margin:0">Etapper</h3>
        <button class="pri" id="lNy"${j.orestat.length ? '' : ' disabled title="Allt är planerat"'}>Ny etapp</button>
      </div>
      ${j.leveranser.length ? j.leveranser.map(etapp).join('')
        : '<p class="small mute" style="margin-top:8px">Ingen etapp planerad än.</p>'}
    </div>

    <div class="card" style="margin-top:14px"><h3>Inte planerat</h3>
      ${j.orestat.length ? `<p class="small mute">Det här är sålt men ligger inte i någon etapp.</p>
        <div class="tblwrap"><table><thead><tr><th>Pos</th><th>Beskrivning</th><th class="n">Kvar</th>
          <th class="n">Av</th></tr></thead><tbody>
          ${j.orestat.map(o => `<tr><td class="mono">${esc(o.pos)}</td><td>${esc(o.beskrivning)}</td>
            <td class="n">${APP.nf1.format(o.kvar)} ${esc(o.enhet)}</td>
            <td class="n">${APP.nf1.format(o.av)} ${esc(o.enhet)}</td></tr>`).join('')}
        </tbody></table></div>`
        : (j.sålda_poster ? '<p class="small">Allt sålt material ligger i en etapp.</p>'
          : '<p class="small mute">Inga positioner är valda ännu — kryssa i dem under Positioner.</p>')}
    </div>
    <div id="lUt"></div>`;

  const om = () => tabLeverans(body, d, el);

  $('#lRedLog', body).onclick = async () => {
    const f = await APP.form('Kundens logistik', [
      { k: 'adress', l: 'Leveransadress', v: lg.adress || '' },
      { k: 'mottagare', l: 'Mottagare på plats', v: lg.mottagare || '' },
      { k: 'telefon', l: 'Telefon', v: lg.telefon || '' },
      { k: 'veckodagar', l: 'Mottagningsdagar', ph: 't.ex. 1,3 för tisdag och torsdag',
        v: (lg.veckodagar || []).join(',') },
      { k: 'tid_fran', l: 'Tidigast', ph: '07:00', v: lg.tid_fran || '' },
      { k: 'tid_till', l: 'Senast', ph: '11:00', v: lg.tid_till || '' },
      { k: 'varseltid_dagar', l: 'Varseltid i dagar', t: 'number', v: lg.varseltid_dagar || 0 },
      { k: 'lossning', l: 'Lossning', ph: LOSSNINGAR.join(', '), v: (lg.lossning || []).join(', ') },
      { k: 'markning', l: 'Märkning', t: 'select', v: lg.markning || '',
        opt: [['', '—']].concat(MARKNINGAR.map(m => [m, m])) },
      { k: 'anvisning', l: 'Anvisning', t: 'textarea', v: lg.anvisning || '' },
    ], { spara: 'Spara', text: 'Det här gäller varje leverans till kunden om etappen inte säger annat. Dagarna skrivs 0 för måndag till 6 för söndag.' });
    if (!f) return;
    const tal = s => String(s || '').split(/[,;\s]+/).filter(Boolean);
    try {
      await api('PUT', '/customers/' + d.customer_id + '/logistik', {
        ...f,
        veckodagar: tal(f.veckodagar).map(Number).filter(n => n >= 0 && n <= 6),
        lossning: String(f.lossning || '').split(',').map(x => x.trim()).filter(Boolean),
        varseltid_dagar: +f.varseltid_dagar || 0,
      });
      om();
    } catch (e) { toastErr(e); }
  };

  $('#lNy', body).onclick = async () => {
    const f = await APP.form('Ny leveransetapp', [
      { k: 'namn', l: 'Vad etappen heter', ph: 'Schakt, stomme, inredning …', req: true },
      { k: 'datum', l: 'Leveransdag', t: 'date' },
      { k: 'adress', l: 'Adress', ph: harLog ? 'tomt = ' + (lg.adress || 'kundens vanliga') : '' },
      { k: 'mottagare', l: 'Mottagare', ph: harLog ? 'tomt = ' + (lg.mottagare || 'kundens vanliga') : '' },
      { k: 'markning', l: 'Märkning', t: 'select', v: '',
        opt: [['', 'som kundens']].concat(MARKNINGAR.map(m => [m, m])) },
      { k: 'anvisning', l: 'Anvisning för just den här', t: 'textarea' },
    ], { spara: 'Välj innehåll', text: 'Tomma fält betyder kundens stående önskemål. Nästa steg är vad som ska med.' });
    if (!f) return;

    // Innehållet: hur mycket av varje orestad position som ska med i etappen.
    const falt = j.orestat.map(o => ({
      k: 'r_' + o.line_id, t: 'number',
      l: `${o.pos} ${o.beskrivning} (max ${APP.nf1.format(o.kvar)} ${o.enhet})`, v: 0,
    }));
    const g2 = await APP.form('Innehåll i ' + f.namn, falt,
      { spara: 'Skapa etapp', text: 'Ange hur mycket av varje position som ska med. Noll hoppas över.' });
    if (!g2) return;
    const rader = j.orestat.map(o => ({ line_id: o.line_id, antal: +g2['r_' + o.line_id] || 0 }))
      .filter(r => r.antal > 0);
    if (!rader.length) return APP.toast('Ingen position vald till etappen');
    try { await api('POST', '/offers/' + v.id + '/leveranser', { ...f, rader }); om(); }
    catch (e) { toastErr(e); }
  };

  body.querySelectorAll('[data-lstatus]').forEach(sel => sel.onchange = async () => {
    try { await api('PATCH', '/leveranser/' + sel.dataset.lstatus + '/status', { status: sel.value }); om(); }
    catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-lflytta]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Flytta leveransen', [{ k: 'datum', l: 'Nytt datum', t: 'date', req: true, v: b.dataset.datum },
      { k: 'orsak', l: 'Orsak', ph: 'Ändrad byggtid …' }], { spara: 'Flytta', text: 'Beställningen och de andra leveranserna påverkas inte.' });
    if (!f) return;
    try { await api('PATCH', '/leveranser/' + b.dataset.lflytta + '/datum', f); tabLeverans(body, d, el); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-lkost]').forEach(b => b.onclick = async () => {
    const f = await APP.form('Kostnad på leveransen', [
      { k: 'typ', l: 'Typ', t: 'select', v: 'lossning', opt: Object.entries(KOSTNAD) },
      { k: 'beskrivning', l: 'Beskrivning' }, { k: 'belopp_sek', l: 'Belopp (kr)', t: 'number', req: true }], { spara: 'Lägg till' });
    if (!f) return;
    try { await api('POST', '/leveranser/' + b.dataset.lkost + '/kostnader', f); tabLeverans(body, d, el); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-kbort]').forEach(b => b.onclick = async () => {
    try { await api('DELETE', '/leveranser/' + b.dataset.lev + '/kostnader/' + b.dataset.kbort); tabLeverans(body, d, el); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-lbort]').forEach(b => b.onclick = async () => {
    try { await api('DELETE', '/leveranser/' + b.dataset.lbort); om(); } catch (e) { toastErr(e); }
  });
  body.querySelectorAll('[data-fsedel]').forEach(b => b.onclick = async () => {
    let f;
    try { f = await api('GET', '/leveranser/' + b.dataset.fsedel + '/foljesedel'); }
    catch (e) { return toastErr(e); }
    $('#lUt', body).innerHTML = `<div class="card" style="margin-top:14px"><h3>Följesedel ${f.nummer}. ${esc(f.namn)}</h3>
      <p class="small">${esc(f.kund)} · ${esc(f.projekt)}${f.datum ? ' · ' + esc(f.datum) : ''}</p>
      <p class="small mute">${esc(f.adress || 'ingen adress')}${f.mottagare ? ' · ' + esc(f.mottagare) : ''}${f.telefon ? ' · ' + esc(f.telefon) : ''}
        ${f.tid ? ' · ' + esc(f.tid) : ''}${f.lossning.length ? ' · ' + esc(f.lossning.join(', ')) : ''}
        ${f.markning ? ' · märks ' + esc(f.markning) : ''}</p>
      ${f.kundanvisning ? `<p class="small">${esc(f.kundanvisning)}</p>` : ''}
      ${f.anvisning ? `<p class="small"><b>För den här etappen:</b> ${esc(f.anvisning)}</p>` : ''}
      <div class="tblwrap"><table><thead><tr><th>Pos</th><th>RSK</th><th>Beskrivning</th>
        <th class="n">Antal</th></tr></thead><tbody>
        ${f.poster.map(p => `<tr><td class="mono">${esc(p.pos)}</td><td class="mono">${esc(p.rsk || '')}</td>
          <td>${esc(p.beskrivning)}</td><td class="n">${APP.nf1.format(p.antal)} ${esc(p.enhet)}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  });
}

// ---------------------------------------------------------------- Normtid VVS
// Mängden är meter och antal, anbudet är tid och pengar. Här väljs tabell per rad, tillägg och
// avvikelse, och varje timme kan härledas till sin tabell. Rader som listan inte säger något om
// står kvar som oavgjorda i stället för att få en påhittad tid.
let NTKAT = null;

async function visaNormtid(body, v, d) {
  const ut = $('#posUt', body);
  ut.innerHTML = '<p class="mute">Hämtar normtidslistan …</p>';
  let rader;
  try {
    NTKAT = NTKAT || await APP.crm('GET', '/katalog', null, '/api/normtid');
    rader = (await APP.crm('GET', '/offers/' + v.id + '/forslag', null, '/api/normtid')).poster;
  } catch (e) { ut.innerHTML = ''; return toastErr(e); }

  const tabOpt = vald => NTKAT.tables.map(t =>
    `<option value="${t.id}"${t.id === vald ? ' selected' : ''}>${esc(t.title)} (${esc(t.unit)})</option>`).join('');
  const grupper = [...new Set(NTKAT.supplements.map(x => x.group))];

  ut.innerHTML = `<div class="card" style="margin-top:10px"><h3>Räkna tid — Normtid VVS</h3>
    <div class="note prosa">${esc(NTKAT.warning)}</div>
    <p class="small mute">Tabellen är ett förslag ur radens text och enhet, inte ett val motorn gjort åt dig.
    Nyckeln är radens dimension, vikt eller kvadratmeter beroende på tabell.</p>
    <div class="tblwrap"><table class="postbl"><thead><tr>
      <th>Pos</th><th>Beskrivning</th><th>Tabell</th><th class="num">Nyckel</th>
      <th class="num">Mängd</th><th>Skäl</th></tr></thead><tbody>
      ${rader.map(r => `<tr data-ref="${r.ref}">
        <td class="mono">${esc(r.pos)}</td><td>${esc(r.beskrivning)}</td>
        <td><select data-nttab><option value="">— välj —</option>${tabOpt(r.tabell)}</select></td>
        <td class="num"><input data-ntnyckel type="number" step="any" style="width:5.5em"></td>
        <td class="num">${APP.nf1.format(r.antal)} ${esc(r.enhet || '')}</td>
        <td class="small mute">${esc(r.skal)}</td></tr>`).join('')}
    </tbody></table></div>
    <h4 style="margin-top:14px">Tillägg</h4>
    <p class="small mute">Gäller alla rader i beräkningen. Tilläggen adderas, de multipliceras inte.</p>
    ${grupper.map(g => `<div class="ntgrp"><b class="small">${esc(g)}</b><div class="btns">
      ${NTKAT.supplements.filter(x => x.group === g).map(x =>
        `<label class="chip"><input type="checkbox" data-nttillagg="${x.id}">
          ${esc(x.label)} +${APP.pct(x.pct * 100)}</label>`).join('')}
    </div></div>`).join('')}
    <h4 style="margin-top:14px">Avvikelse</h4>
    <p class="small mute">En bedömning av objektet som en människa gör, och som därför alltid står
    utskriven bredvid summan.</p>
    <label class="small">Avvikelse i procent
      <input id="ntavv" type="number" step="any" value="0" style="width:5.5em"></label>
    <div class="btns" style="margin-top:12px">
      <button class="pri" id="ntrakna">Räkna</button>
      <button id="ntspara" disabled>Spara tiden på positionerna</button></div>
    <div id="ntut"></div></div>`;

  const poster = () => [...body.querySelectorAll('[data-ref]')].map(tr => ({
    ref: tr.dataset.ref,
    beskrivning: tr.children[1].textContent,
    tabell: $('[data-nttab]', tr).value,
    nyckel: parseFloat($('[data-ntnyckel]', tr).value) || 0,
    antal: parseFloat(String(tr.children[4].textContent).replace(/\s/g, '').replace(',', '.')) || 0,
    enhet: String(tr.children[4].textContent).replace(/[\d\s,.]/g, ''),
    tillagg: [...body.querySelectorAll('[data-nttillagg]:checked')].map(c => c.dataset.nttillagg),
  }));

  let senaste = null;
  const rakna = async (spara) => {
    const kropp = { poster: poster(), avvikelse_pct: parseFloat($('#ntavv', body).value) || 0, spara };
    try { return await APP.crm('POST', '/offers/' + v.id + '/tid', kropp, '/api/normtid'); }
    catch (e) { toastErr(e); return null; }
  };

  $('#ntrakna', body).onclick = async () => {
    const r = await rakna(false);
    if (!r) return;
    senaste = r;
    $('#ntspara', body).disabled = !r.poster.length;
    $('#ntut', body).innerHTML = `<div class="card" style="margin-top:12px">
      <div class="grid"><div class="kpi"><div class="v">${APP.nf1.format(r.timmar)} h</div>
        <div class="l">summa tid</div></div>
      <div class="kpi"><div class="v">${r.poster.length}</div><div class="l">räknade rader</div></div>
      <div class="kpi"><div class="v">${r.oavgjorda.length}</div><div class="l">oavgjorda</div></div></div>
      ${r.poster.length ? `<div class="tblwrap" style="margin-top:10px"><table><thead><tr>
        <th>Beskrivning</th><th>Tabell</th><th class="num">Grundtid</th><th class="num">Tillägg</th>
        <th class="num">Avvikelse</th><th class="num">Timmar</th><th>Källa</th></tr></thead><tbody>
        ${r.poster.map(p => `<tr><td>${esc(p.beskrivning)}</td><td>${esc(p.tabell_titel)}</td>
          <td class="num">${APP.nf1.format(p.grundtid)} h</td><td class="num">${p.tillagg_pct} %</td>
          <td class="num">${p.avvikelse_pct} %</td><td class="num"><b>${APP.nf1.format(p.timmar)} h</b></td>
          <td class="small mute">${esc(p.kalla)}</td></tr>`).join('')}
      </tbody></table></div>` : ''}
      ${r.oavgjorda.length ? `<h4 style="margin-top:12px">Oavgjorda rader</h4>
        <p class="small mute">Listan säger inget om de här, och då lämnas de utan tid.</p>
        <ul class="small">${r.oavgjorda.map(o =>
          `<li>${esc(o.beskrivning || o.ref)} — ${esc(o.varfor)}</li>`).join('')}</ul>` : ''}</div>`;
  };

  $('#ntspara', body).onclick = async () => {
    if (!senaste) return;
    const r = await rakna(true);
    if (r) APP.toast(r.sparade_rader + ' rader fick sin tid ur normtidslistan');
  };
}


// ---------- Exempelprojektet, sökning och kundvård ----------
// Exempelprojektet är påhittade kunder och affärer i alla steg. Guiden länkar hit med ?exempel=crmExempel,
// och då trycks knappen nedan; den läggs in med ett klick och tas bort med ett klick.
const EX = { finns: null };
async function exStatus() { try { EX.finns = (await api('GET', '/exempel')).finns; } catch (e) { EX.finns = null; } return EX.finns; }
async function crmTopp(host, rita) {
  await exStatus();
  host.innerHTML = `<div class="crmtopp">
    <div class="crmsok"><input id="crmQ" type="search" placeholder="Sök kund, kontakt, affär eller förfrågan …" autocomplete="off"><div id="crmTr" class="crmtr" hidden></div></div>
    ${EX.finns === false ? '<button id="crmExempel" title="Lägger in påhittade kunder och affärer i alla steg">Visa exempelprojektet</button>' : ''}
    ${EX.finns ? '<span class="tag t-info">Exempelprojektet visas</span><button id="crmExBort" class="ghost">Ta bort exemplet</button>' : ''}
  </div>`;
  const q = $('#crmQ', host), tr = $('#crmTr', host);
  let t = null;
  q.oninput = () => { clearTimeout(t); t = setTimeout(async () => {
    const v = q.value.trim(); if (v.length < 2) { tr.hidden = true; return; }
    let r; try { r = await api('GET', '/sok?q=' + encodeURIComponent(v)); } catch (e) { return; }
    const grp = (rubrik, arr, rad) => arr.length ? `<div class="crmtr-g">${rubrik}</div>` + arr.map(rad).join('') : '';
    const html = grp('Kunder', r.kunder, k => `<a data-k="${esc(k.id)}"><b>${esc(k.name)}</b> <span class="mute">${esc([k.ort, k.org_no].filter(Boolean).join(' · '))}</span></a>`)
      + grp('Kontakter', r.kontakter, k => `<a data-k="${esc(k.customer_id)}"><b>${esc(k.name)}</b> <span class="mute">${esc(k.kund)}${k.role ? ' · ' + esc(k.role) : ''}${k.phone ? ' · ' + esc(k.phone) : ''}</span></a>`)
      + grp('Affärer', r.affarer, d => `<a data-d="${esc(d.id)}"><b>${esc(d.title)}</b> <span class="mute">${esc(d.kund)} · ${esc(d.stage)} · ${fmt(d.value_sek)}</span></a>`)
      + grp('Förfrågningar', r.forfragningar, f => `<a data-f="1"><b>${esc(f.projekt || f.namn)}</b> <span class="mute">${esc(f.foretag)} · ${esc(f.status)}</span></a>`);
    tr.innerHTML = html || '<p class="mute" style="padding:8px 12px;margin:0">Inget hittades.</p>'; tr.hidden = false;
    tr.querySelectorAll('[data-k]').forEach(a => a.onclick = () => { tr.hidden = true; openKund(a.dataset.k); });
    tr.querySelectorAll('[data-d]').forEach(a => a.onclick = () => { tr.hidden = true; openAffar(a.dataset.d); });
    tr.querySelectorAll('[data-f]').forEach(a => a.onclick = () => { tr.hidden = true; location.hash = 'crm-forfragningar'; });
  }, 180); };
  q.onkeydown = e => { if (e.key === 'Escape') { tr.hidden = true; q.blur(); } };
  document.addEventListener('click', e => { if (!host.contains(e.target)) tr.hidden = true; });
  if ($('#crmExempel', host)) $('#crmExempel', host).onclick = async () => {
    const b = $('#crmExempel', host); b.disabled = true; b.textContent = 'Lägger in exemplet …';
    try { const r = await api('POST', '/exempel'); APP.toast(`Exempelprojektet: ${r.kunder.length} kunder och ${r.affarer} affärer i alla steg.`); rita(); }
    catch (e) { toastErr(e); b.disabled = false; b.textContent = 'Visa exempelprojektet'; }
  };
  if ($('#crmExBort', host)) $('#crmExBort', host).onclick = async () => {
    if (!confirm('Ta bort exempelprojektet? Bara exemplets kunder, affärer och aktiviteter tas bort.')) return;
    try { await api('DELETE', '/exempel'); APP.toast('Exemplet är borttaget.'); rita(); } catch (e) { toastErr(e); }
  };
}

const TYPER = [['samtal', 'Samtal'], ['mote', 'Möte'], ['mejl', 'Mejl'], ['besok', 'Besök'], ['anteckning', 'Anteckning']];
const TYPIKON = { samtal: '☎', mote: '👥', mejl: '✉', besok: '📍', anteckning: '✎' };
async function loggaAktivitet(customerId, dealId, klar) {
  let ov = null; try { ov = await api('GET', '/customers/' + customerId + '/oversikt'); } catch (e) { return toastErr(e); }
  const v = await APP.form('Logga aktivitet · ' + ov.kund.name, [
    { k: 'typ', l: 'Vad', t: 'select', v: 'samtal', opt: TYPER },
    { k: 'contact_id', l: 'Med', t: 'select', opt: [['', '– ingen särskild –']].concat(ov.kontakter.map(k => [k.id, k.name + (k.role ? ' (' + k.role + ')' : '')])) },
    { k: 'deal_id', l: 'Gäller affär', t: 'select', v: dealId || '', opt: [['', '– kunden i stort –']].concat(ov.affarer.map(d => [d.id, d.title + ' · ' + d.stage])) },
    { k: 'text', l: 'Vad sades eller hände', t: 'textarea', req: true },
    { k: 'utfall', l: 'Utfall', ph: 't.ex. vill ha alternativ, ringer tillbaka fredag' },
    { k: 'uppfoljning_dagar', l: 'Följ upp om', t: 'select', v: '', opt: [['', 'ingen uppföljning'], ['1', 'i morgon'], ['3', '3 dagar'], ['7', 'en vecka'], ['14', 'två veckor'], ['30', 'en månad']] },
  ], { spara: 'Logga' });
  if (!v) return;
  const body = { customer_id: customerId, typ: v.typ, text: v.text, utfall: v.utfall || '' };
  if (v.contact_id) body.contact_id = v.contact_id;
  if (v.deal_id) body.deal_id = v.deal_id;
  if (v.uppfoljning_dagar) body.uppfoljning_dagar = +v.uppfoljning_dagar;
  try { const r = await api('POST', '/activities', body); APP.toast(r.uppfoljning ? 'Loggat. Uppföljningen ligger i Att göra.' : 'Loggat.'); if (klar) klar(); }
  catch (e) { toastErr(e); }
}

function openKund(id) { location.hash = 'crm-kund?id=' + encodeURIComponent(id); }
const dagarTxt = n => n == null ? 'aldrig' : n === 0 ? 'i dag' : n === 1 ? 'i går' : n + ' d sedan';
const kontaktTag = n => n == null || n >= 60 ? 'kdag k-sen' : n >= 30 ? 'kdag k-mitt' : 'kdag k-ok';


// ---------- kundkortets berättelse ----------
const initialer = n => String(n || '?').replace(/\b(AB|Aktiebolag|HB|KB)\b/gi, '').trim().split(/\s+/).filter(w => /^[\wÅÄÖåäö]/.test(w)).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
const hue = n => { let h = 0; for (const c of String(n || '')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const avatar = (n, cls = '') => `<span class="av ${cls}" style="--h:${hue(n)}">${esc(initialer(n))}</span>`;
const datum = iso => iso ? new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const ckpi = (v, l, ikon, ton) => `<div class="card kpi ck ${ton}"><span class="ck-i">${ikon}</span>${kv(v)}<span class="l">${l}</span></div>`;
function kundHero(k, n, o) {
  const oppna = o.affarer.filter(d => !['Vunnen', 'Delvis vunnen', 'Förlorad'].includes(d.stage));
  const senast = o.aktiviteter[0], nasta = o.uppgifter[0];
  const story = [
    k.created_at ? `Kund sedan ${new Date(k.created_at).toLocaleDateString('sv-SE', { month: 'long', year: 'numeric' })}.` : '',
    oppna.length ? `<b>${oppna.length} ${oppna.length === 1 ? 'affär' : 'affärer'} på gång</b> värda ${fmt(n.oppen_pipeline_sek)}.` : 'Ingen affär på gång just nu.',
    n.vunna ? `Vunnit ${n.vunna} för ${fmt(n.vunnet_sek)}.` : '',
    senast ? `Senast hörda av ${dagarTxt(n.dagar_sedan_kontakt)}: ${esc(senast.typ_namn.toLowerCase())}${senast.kontakt ? ' med ' + esc(senast.kontakt) : ''}.` : 'Ingen kontakt loggad ännu.',
  ].filter(Boolean).join(' ');
  return `<section class="ckhero">
    <div class="ckhero-bg"></div>
    <div class="ckcube" aria-hidden="true"><div class="cb">${['f', 'b', 'l', 'r', 't', 'u'].map(f => `<i class="${f}" style="--h:${hue(k.name)}">${esc(initialer(k.name))}</i>`).join('')}</div></div>
    <div class="ckhero-t">
      <a class="ckback" href="#crm-kunder">← Kunder</a>
      <h2>${esc(k.name)}</h2>
      <div class="ckchips">${[k.segment, k.ort, k.org_no && 'org.nr ' + k.org_no, k.motor_customer_id && 'kundnr ' + k.motor_customer_id, k.ansvarig && 'ansvarig ' + k.ansvarig].filter(Boolean).map(x => `<span>${esc(x)}</span>`).join('')}${k.exempel ? '<span class="ex">exempel</span>' : ''}</div>
      <p class="ckstory">${story}</p>
      ${nasta ? `<p class="cknext"><span>Nästa steg</span> ${esc(nasta.title)}${nasta.due_at ? ' · ' + datum(nasta.due_at) : ''}</p>` : ''}
      <div class="btns ckbtns"><button class="pri" id="kAkt">Logga aktivitet</button><button id="kAffar">Ny affär</button><button id="kKontakt">Ny kontakt</button><button id="kKort">Ändra kundkort</button><button id="kKam">Öppna i KAM</button><button id="kPlan">Kundplan</button></div>
    </div></section>`;
}
// Kundresan: allt som hänt med kunden på en tidslinje, från första kontakt till senaste affär.
function kundresa(k, o) {
  const h = [];
  if (k.created_at) h.push({ at: k.created_at, ikon: '✦', ton: 'navy', t: 'Ny kund', s: k.segment || '' });
  for (const d of o.affarer) {
    if (d.created_at) h.push({ at: d.created_at, ikon: '◆', ton: 'sky', t: d.title, s: 'Förfrågan · ' + fmt(d.value_sek), deal: d.id });
    if (d.decided_at && (d.stage === 'Vunnen' || d.stage === 'Delvis vunnen')) h.push({ at: d.decided_at, ikon: '★', ton: 'green', t: d.stage + ': ' + d.title, s: fmt(d.value_sek), deal: d.id });
    if (d.decided_at && d.stage === 'Förlorad') h.push({ at: d.decided_at, ikon: '✕', ton: 'red', t: 'Förlorad: ' + d.title, s: d.lost_reason || '', deal: d.id });
  }
  for (const a of o.aktiviteter) h.push({ at: a.at, ikon: TYPIKON[a.typ] || '•', ton: 'akt', t: a.typ_namn + (a.kontakt ? ' med ' + a.kontakt : ''), s: a.utfall || a.text, deal: a.deal_id });
  h.sort((x, y) => new Date(x.at) - new Date(y.at));
  const vis = h.slice(-14);
  if (vis.length < 2) return '';
  return `<div class="card resa"><h3>Kundresan <span class="mute small">${vis.length < h.length ? 'de senaste ' + vis.length + ' av ' + h.length : h.length + ' händelser'}</span></h3>
    <div class="resa-scroll"><ol class="resa-track" style="--n:${vis.length}">${vis.map((x, i) => `<li class="${x.ton}" style="--i:${i}"${x.deal ? ` data-open="${esc(x.deal)}"` : ''}>
      <span class="rd">${datum(x.at)}</span><span class="rn">${x.ikon}</span><b>${esc(x.t)}</b><span class="rs">${esc(String(x.s || '').slice(0, 90))}</span></li>`).join('')}</ol></div></div>`;
}

// ---------- Kunder: listan ----------
async function kunder(el) {
  const top = document.createElement('div'); const body = document.createElement('div');
  el.innerHTML = ''; el.append(top, body);
  const rita = () => kunder(el);
  crmTopp(top, rita);
  let j, roll = await minRoll(); try { j = await api('GET', '/kundlista'); } catch (e) { return fail(body, e); }
  const chef = ['säljchef', 'admin'].includes(roll);
  const f = S.kf || (S.kf = { q: '', seg: '', tyst: false, sort: 'pipeline' });
  const lista = () => {
    let a = j.kunder.filter(k => (!f.q || (k.name + ' ' + (k.ort || '') + ' ' + (k.org_no || '')).toLowerCase().includes(f.q.toLowerCase()))
      && (!f.seg || k.segment === f.seg) && (!f.tyst || k.dagar_sedan_kontakt == null || k.dagar_sedan_kontakt >= 60));
    const s = { pipeline: (x, y) => y.oppen_pipeline_sek - x.oppen_pipeline_sek, vunnet: (x, y) => y.vunnet_sek - x.vunnet_sek,
      kontakt: (x, y) => (y.dagar_sedan_kontakt ?? 1e9) - (x.dagar_sedan_kontakt ?? 1e9), namn: (x, y) => x.name.localeCompare(y.name, 'sv') }[f.sort];
    return a.sort(s);
  };
  const a = lista();
  const maxP = Math.max(0, ...j.kunder.map(k => k.oppen_pipeline_sek || 0));
  const sum = (k) => j.kunder.reduce((s, x) => s + (x[k] || 0), 0);
  const tysta = j.kunder.filter(k => k.affarer && (k.dagar_sedan_kontakt == null || k.dagar_sedan_kontakt >= 60)).length;
  body.innerHTML = `<div class="head"><h2>Kunder</h2><div class="btns">
      <button class="pri" id="nyKund">Ny kund</button>
      ${chef ? '<button id="bDubb">Dubbletter</button><button id="bImp">Importera från Salesforce</button>' : ''}</div></div>
    <div class="grid ckgrid">
      ${ckpi(j.kunder.length, 'kunder', '◎', 'navy')}
      ${ckpi(fmt(sum('oppen_pipeline_sek')), 'öppen pipeline', '◆', 'sky')}
      ${ckpi(fmt(sum('vunnet_sek')), 'vunnet', '★', 'green')}
      <div class="card kpi ck orange" style="cursor:pointer" id="kTyst" title="Visa dem"><span class="ck-i">☎</span>${kv(tysta)}<span class="l">ej kontaktade på 60 dagar →</span></div>
    </div>
    <div class="card"><div class="row" style="gap:10px;flex-wrap:wrap">
      <label>Filtrera <input id="kq" value="${esc(f.q)}" placeholder="namn, ort, org.nr"></label>
      <label>Segment <select id="ks"><option value="">alla</option>${j.segment.map(x => `<option ${f.seg === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <label>Sortera <select id="ko">${[['pipeline', 'öppen pipeline'], ['vunnet', 'vunnet'], ['kontakt', 'längst sedan kontakt'], ['namn', 'namn']].map(([v, l]) => `<option value="${v}" ${f.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label><input type="checkbox" id="kt" ${f.tyst ? 'checked' : ''}> Bara ej kontaktade på 60 dagar</label>
      <span class="mute">${a.length} av ${j.kunder.length}</span></div></div>
    <div id="dubbBox"></div>
    ${a.length ? `<div class="card scroll" style="padding:0"><table class="stack"><thead><tr><th>Kund</th><th>Segment</th><th>Ort</th><th>Ansvarig</th><th class="r">Affärer</th><th class="r">Öppen pipeline</th><th class="r">Vunnet</th><th class="r">Hitrate</th><th>Senast kontakt</th><th></th></tr></thead><tbody>
      ${a.map((k, i) => `<tr data-k="${esc(k.id)}" class="krad" style="cursor:pointer;--i:${Math.min(i, 20)}"><td><div class="kcell">${avatar(k.name)}<div><b>${esc(k.name)}</b>${k.exempel ? ' <span class="tag">exempel</span>' : ''}<div class="small mute">${k.kontakter} kontakter${k.org_no ? ' · ' + esc(k.org_no) : ''}</div></div></div></td>
        <td>${esc(k.segment || '–')}</td><td>${esc(k.ort || '–')}</td><td>${esc(k.ansvarig || '–')}</td><td class="r">${k.affarer}</td>
        <td class="r">${fmt(k.oppen_pipeline_sek)}<div class="pbar"><i style="width:${maxP ? Math.round(100 * k.oppen_pipeline_sek / maxP) : 0}%"></i></div></td><td class="r">${fmt(k.vunnet_sek)}</td><td class="r">${k.hitrate_procent == null ? '–' : String(k.hitrate_procent).replace('.', ',') + ' %'}</td>
        <td><span class="${kontaktTag(k.dagar_sedan_kontakt)}">${dagarTxt(k.dagar_sedan_kontakt)}</span></td>
        <td><button data-akt="${esc(k.id)}" title="Logga samtal, möte, mejl eller besök">Logga</button></td></tr>`).join('')}
    </tbody></table></div>` : `<div class="card"><p class="mute">${j.kunder.length ? 'Inga kunder matchar filtret.' : 'Inga kunder ännu. Lägg upp en med <b>Ny kund</b>, importera från Salesforce, eller tryck <b>Visa exempelprojektet</b> ovanför för att se hur det ser ut.'}</p></div>`}`;
  $('#kq', body).oninput = e => { f.q = e.target.value; kunder(el).then(() => { const i = $('#kq', el); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); };
  $('#ks', body).onchange = e => { f.seg = e.target.value; rita(); };
  $('#ko', body).onchange = e => { f.sort = e.target.value; rita(); };
  $('#kt', body).onchange = e => { f.tyst = e.target.checked; rita(); };
  $('#kTyst', body).onclick = () => { f.tyst = true; f.sort = 'pipeline'; rita(); };
  body.querySelectorAll('tr[data-k]').forEach(r => r.onclick = e => { if (!e.target.closest('button')) openKund(r.dataset.k); });
  body.querySelectorAll('[data-akt]').forEach(b => b.onclick = () => loggaAktivitet(b.dataset.akt, null, rita));
  $('#nyKund', body).onclick = async () => {
    const v = await APP.form('Ny kund', [
      { k: 'name', l: 'Företagsnamn', req: true },
      { k: 'org_no', l: 'Organisationsnummer', ph: '556677-8899' },
      { k: 'motor_customer_id', l: 'Kundnummer hos Dahl', hint: 'Knyter kunden till rabattmatrisen i KAM.' },
      { k: 'segment', l: 'Segment', t: 'select', opt: [['', '–']].concat(j.segment.map(x => [x, x])) },
      { k: 'ort', l: 'Ort' },
    ], { spara: 'Skapa kund' });
    if (!v) return;
    // dubblettkoll innan kunden läggs upp
    const lik = j.kunder.filter(k => normNamn(k.name) === normNamn(v.name) || (v.org_no && k.org_no && k.org_no.replace(/\D/g, '') === v.org_no.replace(/\D/g, '')));
    if (lik.length && !confirm(`${lik.map(k => k.name).join(', ')} finns redan. Lägga upp ${v.name} ändå?`)) return;
    try { const c = await api('POST', '/customers', { name: v.name, org_no: v.org_no, motor_customer_id: v.motor_customer_id });
      if ((v.segment || v.ort) && c && c.id) await api('PUT', '/customers/' + c.id + '/kort', { segment: v.segment, ort: v.ort });
      APP.toast('Kunden ' + v.name + ' är upplagd.'); rita(); }
    catch (e) { toastErr(e); }
  };
  if ($('#bDubb', body)) $('#bDubb', body).onclick = () => visaDubbletter($('#dubbBox', body), rita);
  if ($('#bImp', body)) $('#bImp', body).onclick = () => importDialog(rita);
}
const normNamn = n => String(n || '').toLowerCase().replace(/\b(ab|aktiebolag|hb|kb|handelsbolag|publ)\b/g, ' ').replace(/[^0-9a-zåäöéü]/g, '');

async function visaDubbletter(box, rita) {
  let g; try { g = await api('GET', '/dubbletter'); } catch (e) { return toastErr(e); }
  if (!g.length) { box.innerHTML = '<div class="card"><p class="mute" style="margin:0">Inga dubbletter: inga kunder delar organisationsnummer eller namn.</p></div>'; return; }
  box.innerHTML = `<div class="card"><h3>Möjliga dubbletter <span class="badge">${g.length}</span></h3><p class="small mute">Välj vilken kund som ska behållas. Kontakter, affärer, offerter och aktiviteter flyttas dit, och dubbletten tas bort.</p>
    ${g.map((x, i) => `<div style="padding:10px 0;border-top:1px solid var(--hair)"><div class="small mute">${esc(x.grund)}</div>
      ${x.kunder.map(k => `<div class="row" style="gap:8px;align-items:center;padding:3px 0"><b>${esc(k.name)}</b><span class="mute">${esc(k.org_no || '')} ${esc(k.ort || '')} · ${k.affarer} affärer · ${k.kontakter} kontakter</span>
        <button data-behall="${i}" data-id="${esc(k.id)}">Behåll denna</button></div>`).join('')}</div>`).join('')}</div>`;
  box.querySelectorAll('[data-behall]').forEach(b => b.onclick = async () => {
    const grp = g[+b.dataset.behall]; const andra = grp.kunder.filter(k => k.id !== b.dataset.id);
    if (!confirm(`Slå ihop ${andra.map(k => k.name).join(', ')} med ${grp.kunder.find(k => k.id === b.dataset.id).name}?`)) return;
    try { for (const k of andra) await api('POST', '/customers/' + b.dataset.id + '/sla-ihop', { fran_id: k.id }); APP.toast('Ihopslaget.'); rita(); }
    catch (e) { toastErr(e); }
  });
}

function importDialog(rita) {
  const d = document.createElement('dialog'); d.className = 'dlg';
  d.innerHTML = `<form method="dialog"><h3>Importera från Salesforce</h3>
    <p class="small mute">Exportera en rapport i Salesforce som CSV (Rapporter → Exportera → Detaljer, CSV). Importera i ordningen konton, kontakter, affärsmöjligheter. Kunder som redan finns (samma org.nr eller namn) används i stället för att läggas upp igen. Först en provkörning, sedan sparar du.</p>
    <div class="dlgf"><label class="dlgr"><span>Vad filen innehåller</span><select id="impTyp"><option value="konto">Konton (kunder)</option><option value="kontakt">Kontakter</option><option value="affar">Affärsmöjligheter</option></select></label>
    <label class="dlgr"><span>CSV-fil</span><input type="file" id="impFil" accept=".csv,text/csv"></label></div>
    <div id="impRes" class="small"></div>
    <div class="dlgk"><button type="button" class="ghost" id="impAv">Stäng</button><button type="button" id="impProv">Provkör</button><button type="button" class="pri" id="impSpara" disabled>Importera</button></div></form>`;
  document.body.appendChild(d); d.showModal();
  const kor = async (dry) => {
    const fil = d.querySelector('#impFil').files[0]; if (!fil) { APP.toast('Välj en CSV-fil'); return; }
    const fd = new FormData(); fd.append('typ', d.querySelector('#impTyp').value); fd.append('dry_run', dry ? 'true' : 'false'); fd.append('fil', fil);
    const res = d.querySelector('#impRes'); res.textContent = dry ? 'Provkör …' : 'Importerar …';
    try {
      const r = await fetch(APP.crmBas() + '/import/salesforce', { method: 'POST', headers: APP.token ? { Authorization: 'Bearer ' + APP.token } : {}, body: fd });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(typeof j.detail === 'string' ? j.detail : 'Det gick inte (' + r.status + ').');
      res.innerHTML = `<div class="card" style="margin:8px 0"><b>${dry ? 'Provkörning' : 'Importerat'}:</b> ${j.rader} rader · ${j.skapade} ${dry ? 'skulle läggas upp' : 'upplagda'} · ${j.fanns_redan} fanns redan · ${j.antal_hoppade} hoppades över
        ${j.exempel.length ? '<div class="mute">T.ex. ' + j.exempel.map(esc).join(', ') + '</div>' : ''}
        ${j.hoppade.length ? '<div class="mute">' + j.hoppade.slice(0, 6).map(h => 'rad ' + h.rad + ': ' + esc(h.orsak)).join('<br>') + '</div>' : ''}</div>`;
      d.querySelector('#impSpara').disabled = !dry || !j.skapade && !j.fanns_redan;
      if (!dry) rita();
    } catch (e) { res.innerHTML = '<p class="mute">' + esc(e.message) + '</p>'; }
  };
  d.querySelector('#impProv').onclick = () => kor(true);
  d.querySelector('#impSpara').onclick = () => kor(false);
  d.querySelector('#impFil').onchange = d.querySelector('#impTyp').onchange = () => { d.querySelector('#impSpara').disabled = true; d.querySelector('#impRes').textContent = ''; };
  d.querySelector('#impAv').onclick = () => { d.close(); d.remove(); };
  d.addEventListener('cancel', () => d.remove());
}

// ---------- Kundkortet ----------
async function kundkort(el) {
  let id = APP.hashParams().get('id');
  const kundNamn = APP.hashParams().get('kund');      // guiden: #crm-kund?kund=Exempel Rör
  if (!id && kundNamn) {
    const hitta = async () => (await api('GET', '/kundlista')).kunder.find(x => x.name.toLowerCase().startsWith(kundNamn.toLowerCase()));
    try { let k = await hitta(); if (!k) { await api('POST', '/exempel'); k = await hitta(); } if (k) { id = k.id; history.replaceState(null, '', location.pathname + location.search + '#crm-kund?id=' + k.id); } }
    catch (e) { return fail(el, e); }
  }
  if (!id) { location.hash = 'crm-kunder'; return; }
  let o, roll = await minRoll(); try { o = await api('GET', '/customers/' + id + '/oversikt'); } catch (e) { return fail(el, e); }
  const k = o.kund, n = o.nyckeltal, rita = () => kundkort(el);
  let folk = []; try { folk = await api('GET', '/saljare'); } catch (e) { folk = []; }
  el.innerHTML = `${kundHero(k, n, o)}
    <div class="grid ckgrid">
      ${ckpi(fmt(n.oppen_pipeline_sek), 'öppen pipeline', '◆', 'navy')}
      ${ckpi(fmt(n.viktad_pipeline_sek), 'viktad pipeline', '◇', 'sky')}
      ${ckpi(fmt(n.vunnet_sek), `vunnet · ${n.vunna} affärer`, '★', 'green')}
      <div class="card kpi ck ring" style="--p:${n.hitrate_procent || 0}"><svg viewBox="0 0 44 44" class="ck-ring"><circle cx="22" cy="22" r="18"/><circle cx="22" cy="22" r="18" class="fg"/></svg>
        ${kv(n.hitrate_procent == null ? '–' : String(n.hitrate_procent).replace('.', ',') + ' %')}<span class="l">hitrate · ${n.vunna} av ${n.vunna + n.forlorade}</span></div>
      ${ckpi(dagarTxt(n.dagar_sedan_kontakt), 'senaste kontakt', '☎', n.dagar_sedan_kontakt == null || n.dagar_sedan_kontakt >= 60 ? 'orange' : 'green')}
    </div>
    ${kundresa(k, o)}
    <div id="planBox"></div>
    <div id="m3Box"></div>
    <div class="grid" style="grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:14px;align-items:start">
      <div>
        <div class="card"><h3>Aktiviteter <span class="badge">${o.aktiviteter.length}</span></h3>
          ${o.aktiviteter.length ? '<div class="aktlist">' + o.aktiviteter.map((a, i) => `<div class="akt t-${esc(a.typ)}" style="--i:${i}"><span class="akt-i" title="${esc(a.typ_namn)}">${TYPIKON[a.typ] || '•'}</span><div style="flex:1;min-width:0">
            <div><b>${esc(a.typ_namn)}</b>${a.kontakt ? ' med ' + esc(a.kontakt) : ''}${a.deal_id ? ' · <a data-open="' + esc(a.deal_id) + '">' + esc((o.affarer.find(d => d.id === a.deal_id) || {}).title || 'affären') + '</a>' : ''} <span class="mute small">${ago(a.at)}${a.av ? ' · ' + esc(a.av) : ''}</span></div>
            <div>${esc(a.text)}</div>${a.utfall ? '<div class="small"><b>Utfall:</b> ' + esc(a.utfall) + '</div>' : ''}</div>
            <button class="ghost small" data-delakt="${esc(a.id)}" title="Ta bort">✕</button></div>`).join('') + '</div>' : '<p class="mute">Inga aktiviteter ännu. Logga samtal, möten, mejl och besök så syns senaste kontakt och historiken här.</p>'}</div>
        <div class="card"><h3>Affärer <span class="badge">${o.affarer.length}</span></h3>
          ${o.affarer.length ? `<table class="stack"><thead><tr><th>Affär</th><th>Steg</th><th class="r">Värde</th><th>Ändrad</th></tr></thead><tbody>${o.affarer.map(d => `<tr data-open="${esc(d.id)}" style="cursor:pointer"><td><b>${esc(d.title)}</b> ${heatChip(d.heat)}${d.lost_reason ? '<div class="small mute">Förlorad: ' + esc(d.lost_reason) + '</div>' : ''}</td><td>${esc(d.stage)}</td><td class="r">${fmt(d.value_sek)}</td><td class="mute">${ago(d.updated_at)}</td></tr>`).join('')}</tbody></table>` : '<p class="mute">Inga affärer.</p>'}</div>
      </div>
      <div>
        <div class="card"><h3>Kontakter <span class="badge">${o.kontakter.length}</span></h3>
          ${o.kontakter.length ? o.kontakter.map(c => `<div style="padding:8px 0;border-bottom:1px solid var(--hair)"><b>${esc(c.name)}</b>${c.role ? ' <span class="mute">' + esc(c.role) + '</span>' : ''}
            <div class="small">${c.phone ? '<a href="tel:' + esc(c.phone.replace(/\s/g, '')) + '">' + esc(c.phone) + '</a>' : ''}${c.phone && c.email ? ' · ' : ''}${c.email ? '<a href="mailto:' + esc(c.email) + '">' + esc(c.email) + '</a>' : ''}</div>
            <div class="btns" style="margin-top:4px"><button class="small" data-ring="${esc(c.id)}">Logga samtal</button><button class="small ghost" data-exp="${esc(c.id)}">Exportera</button><button class="small ghost" data-del="${esc(c.id)}">Radera</button></div></div>`).join('') : '<p class="mute">Inga kontakter.</p>'}</div>
        <div class="card"><h3>Öppna uppgifter <span class="badge">${o.uppgifter.length}</span></h3>
          ${o.uppgifter.length ? o.uppgifter.map(t => `<div style="padding:6px 0"><label><input type="checkbox" data-task="${esc(t.id)}"> ${esc(t.title)}</label> <span class="small mute">${t.due_at ? new Date(t.due_at).toLocaleDateString('sv-SE') : ''}${t.affar ? ' · ' + esc(t.affar) : ''}</span></div>`).join('') : '<p class="mute">Inga öppna uppgifter.</p>'}</div>
        <div class="card"><h3>Varför vi förlorar</h3>
          ${o.forlustorsaker.length ? o.forlustorsaker.map(x => `<div class="row" style="justify-content:space-between;padding:4px 0"><span>${esc(orsakNamn(x.orsak))}</span><b>${x.antal}</b></div>`).join('') + '<p class="small mute">Förlorade affärer och förlorade positioner.</p>' : '<p class="mute">Inget förlorat hos kunden.</p>'}</div>
        <div class="card"><h3>Anteckning</h3><p style="white-space:pre-wrap;margin:0">${k.anteckning ? esc(k.anteckning) : '<span class="mute">Ingen anteckning.</span>'}</p></div>
      </div>
    </div>`;
  el.querySelectorAll('[data-open]').forEach(x => x.onclick = () => openAffar(x.dataset.open));
  if (APP.m3Ruta) APP.m3Ruta($('#m3Box', el), k.id);           // mod_m3order.js: kredit och villkor ur M3, ny order
  $('#kAkt', el).onclick = () => loggaAktivitet(k.id, null, rita);
  el.querySelectorAll('[data-ring]').forEach(b => b.onclick = async () => {
    const v = await APP.form('Samtal med ' + o.kontakter.find(c => c.id === b.dataset.ring).name, [
      { k: 'text', l: 'Vad sades', t: 'textarea', req: true }, { k: 'utfall', l: 'Utfall' },
      { k: 'uppfoljning_dagar', l: 'Följ upp om', t: 'select', opt: [['', 'ingen uppföljning'], ['1', 'i morgon'], ['3', '3 dagar'], ['7', 'en vecka'], ['14', 'två veckor']] }], { spara: 'Logga' });
    if (!v) return;
    try { await api('POST', '/activities', { customer_id: k.id, contact_id: b.dataset.ring, typ: 'samtal', text: v.text, utfall: v.utfall || '', ...(v.uppfoljning_dagar ? { uppfoljning_dagar: +v.uppfoljning_dagar } : {}) }); rita(); } catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-delakt]').forEach(b => b.onclick = async () => { if (!confirm('Ta bort aktiviteten?')) return; try { await api('DELETE', '/activities/' + b.dataset.delakt); rita(); } catch (e) { toastErr(e); } });
  el.querySelectorAll('[data-task]').forEach(x => x.onchange = async () => { try { await api('PATCH', '/tasks/' + x.dataset.task, { done: true }); rita(); } catch (e) { toastErr(e); } });
  $('#kAffar', el).onclick = async () => {
    const v = await APP.form('Ny affär hos ' + k.name, [
      { k: 'title', l: 'Affärens namn', req: true, ph: 't.ex. Kv. Linden etapp 2' },
      { k: 'scope', l: 'Omfattning', t: 'select', opt: [['', '–'], ['VVS', 'VVS'], ['Badrum', 'Badrum'], ['Prefab avlopp', 'Prefab avlopp'], ['Smart Hangers', 'Smart Hangers']] },
      { k: 'value_sek', l: 'Värde (kr)', t: 'number', v: 0 },
      { k: 'heat', l: 'Värme', t: 'select', v: 'kall', opt: [['kall', 'Kall'], ['ljummen', 'Ljummen'], ['het', 'Het']] }], { spara: 'Skapa affär' });
    if (!v) return;
    try { const d = await api('POST', '/deals', { title: v.title, customer: k.name, scope: v.scope || '', value_sek: v.value_sek || 0, heat: v.heat }); openAffar(d.id); } catch (e) { toastErr(e); }
  };
  $('#kKontakt', el).onclick = async () => {
    const v = await APP.form('Ny kontaktperson', [{ k: 'name', l: 'Namn', req: true }, { k: 'role', l: 'Roll', ph: 'Inköp, projektledare …' }, { k: 'email', l: 'E-post' }, { k: 'phone', l: 'Telefon' }], { spara: 'Lägg till' });
    if (!v) return;
    if (v.email && o.kontakter.some(c => c.email && c.email.toLowerCase() === v.email.toLowerCase())) { APP.toast(v.email + ' finns redan som kontakt hos kunden.'); return; }
    try { await api('POST', '/customers/' + k.id + '/contacts', v); rita(); } catch (e) { toastErr(e); }
  };
  $('#kKort', el).onclick = async () => {
    const v = await APP.form('Ändra kundkort', [
      { k: 'name', l: 'Företagsnamn', req: true, v: k.name }, { k: 'org_no', l: 'Organisationsnummer', v: k.org_no },
      { k: 'motor_customer_id', l: 'Kundnummer hos Dahl', v: k.motor_customer_id },
      { k: 'segment', l: 'Segment', t: 'select', v: k.segment, opt: [['', '–']].concat(o.segment.map(x => [x, x])) },
      { k: 'ort', l: 'Ort', v: k.ort },
      { k: 'ansvarig_id', l: 'Kundansvarig', t: 'select', v: k.ansvarig_id, opt: [['', '–']].concat(folk.map(p => [p.id, p.name])) },
      { k: 'anteckning', l: 'Anteckning', t: 'textarea', v: k.anteckning }]);
    if (!v) return;
    try { await api('PATCH', '/customers/' + k.id, { name: v.name, org_no: v.org_no, motor_customer_id: v.motor_customer_id });
      await api('PUT', '/customers/' + k.id + '/kort', { segment: v.segment, ort: v.ort, ansvarig_id: v.ansvarig_id, anteckning: v.anteckning }); rita(); }
    catch (e) { toastErr(e); }
  };
  $('#kKam', el).onclick = async () => {
    try { const j = await api('GET', '/customers/' + k.id + '/kam'); if (j.kam_lank) location.hash = String(j.kam_lank).replace(/^#/, ''); else APP.toast('Kunden saknar kundnummer hos Dahl. Lägg in det med Ändra kundkort.'); }
    catch (e) { toastErr(e); }
  };
  $('#kPlan', el).onclick = async () => {
    const box = $('#planBox', el);
    try { const j = await api('GET', '/customers/' + k.id + '/plan'); const d = j.data || j;
      box.innerHTML = '<div class="card"><h3>Kundplan</h3>' + Object.entries(d).map(([a, b]) => `<div><b>${esc(a)}:</b> ${esc(String(b || '–'))}</div>`).join('')
        + (j.saknas && j.saknas.length ? '<p class="small mute">Saknas: ' + j.saknas.map(esc).join(', ') + '</p>' : '') + '</div>';
    } catch (e) { box.innerHTML = '<p class="mute">' + esc(e.message) + '</p>'; }
  };
  el.querySelectorAll('[data-exp]').forEach(b => b.onclick = async () => {
    try { const j = await api('GET', '/contacts/' + b.dataset.exp + '/export');
      const u = URL.createObjectURL(new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = u; a.download = 'kontakt.json'; a.click(); URL.revokeObjectURL(u);
    } catch (e) { toastErr(e); }
  });
  el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('Radera kontaktens personuppgifter? Godkännanden anonymiseras men beloppen är kvar. Det går inte att ångra.')) return;
    try { await api('DELETE', '/contacts/' + b.dataset.del); APP.toast('Kontakten är raderad'); rita(); } catch (e) { toastErr(e); }
  });
}

// ---------- Kundvård ----------
async function kundvard(el) {
  const f = S.kvd || (S.kvd = 60);
  let j; try { j = await api('GET', '/kundvard?dagar=' + f); } catch (e) { return fail(el, e); }
  const rad = (k, extra) => `<tr data-k="${esc(k.id)}" class="krad" style="cursor:pointer"><td><div class="kcell">${avatar(k.name)}<div><b>${esc(k.name)}</b>${k.exempel ? ' <span class="tag">exempel</span>' : ''}<div class="small mute">${esc([k.segment, k.ort, k.ansvarig].filter(Boolean).join(' · '))}</div></div></div></td>
    <td><span class="${kontaktTag(k.dagar_sedan_kontakt)}">${dagarTxt(k.dagar_sedan_kontakt)}</span></td><td class="r">${fmt(k.oppen_pipeline_sek)}</td><td class="r">${fmt(k.vunnet_sek)}</td><td>${extra}</td>
    <td><button data-akt="${esc(k.id)}">Logga kontakt</button></td></tr>`;
  const tab = (arr, extra, tom) => arr.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Kund</th><th>Senast kontakt</th><th class="r">Öppen pipeline</th><th class="r">Vunnet</th><th></th><th></th></tr></thead><tbody>${arr.map(k => rad(k, extra(k))).join('')}</tbody></table></div>` : '<p class="mute">' + tom + '</p>';
  el.innerHTML = `<div class="head"><h2>Kundvård</h2><div class="btns"><label class="row" style="gap:6px">Ingen kontakt på <select id="kvd">${[14, 30, 60, 90, 180].map(d => `<option value="${d}" ${d === f ? 'selected' : ''}>${d} dagar</option>`).join('')}</select></label></div></div>
    <section class="storyband"><div class="sb-ikon">☎</div><div><b>${j.utan_kontakt.length ? j.utan_kontakt.length + ' kunder väntar på att höra av dig' : 'Alla kunder är kontaktade på sistone'}</b>
      <p>${j.utan_kontakt.length ? 'Störst först: ' + j.utan_kontakt.slice(0, 3).map(k => esc(k.name)).join(', ') + '. ' : ''}${j.vilande.length ? j.vilande.length + ' har köpt förut men har inget på gång – fråga om nästa projekt.' : ''} Logga kontakten här, så försvinner kunden från listan.</p></div></section>
    <div class="card"><h3>Inte hörda av på ${f} dagar <span class="badge">${j.utan_kontakt.length}</span></h3>${tab(j.utan_kontakt, k => k.oppen_pipeline_sek ? '<span class="tag t-warn">öppen affär</span>' : '', 'Alla kunder med affärer är kontaktade på sistone.')}</div>
    <div class="card"><h3>Har köpt, men ingen öppen affär <span class="badge">${j.vilande.length}</span></h3><p class="small mute">Kunder som har vunna affärer men inget på gång nu: ett bra tillfälle att fråga om nästa projekt.</p>${tab(j.vilande, () => '<span class="tag t-info">nästa projekt?</span>', 'Alla kunder som köpt har något på gång.')}</div>`;
  $('#kvd', el).onchange = e => { S.kvd = +e.target.value; kundvard(el); };
  el.querySelectorAll('tr[data-k]').forEach(r => r.onclick = e => { if (!e.target.closest('button')) openKund(r.dataset.k); });
  el.querySelectorAll('[data-akt]').forEach(b => b.onclick = () => loggaAktivitet(b.dataset.akt, null, () => kundvard(el)));
}

const VIEWS = { 'crm-dag': dag, 'crm-forfragningar': forfragningar, 'crm-leads': leads, 'crm-pipeline': pipeline, 'crm-affar': affarView, 'crm-kunder': kunder,
                'crm-kund': kundkort, 'crm-kundvard': kundvard, 'crm-uppgifter': uppgifter, 'crm-rapporter': rapporter, 'crm-admin': admin };
// Vyerna med översikt får sökrutan och exempelprojektet överst (kunder ritar dem själv).
const MED_TOPP = new Set(['crm-dag', 'crm-pipeline', 'crm-kundvard', 'crm-rapporter', 'crm-uppgifter', 'crm-kund', 'crm-forfragningar', 'crm-leads']);
for (const [route, fn] of Object.entries(VIEWS)) {
  APP.mods[route] = { render(el) {
    notiser();
    if (!MED_TOPP.has(route)) { el.innerHTML = '<div class="card"><p class="mute">Läser CRM …</p></div>'; fn(el); return; }
    el.innerHTML = '<div class="crm-topp"></div><div class="crm-vy"><div class="card"><p class="mute">Läser CRM …</p></div></div>';
    const top = el.querySelector('.crm-topp'), vy = el.querySelector('.crm-vy');
    const forst = APP.hashParams().get('exempel') === 'crmExempel' ? exStatus().then(f => f === false ? api('POST', '/exempel').catch(() => null) : null) : Promise.resolve();
    forst.then(() => { if (APP.hashParams().get('exempel')) try { history.replaceState(null, '', location.pathname + location.search + '#' + route); } catch (e) { /* fil-url */ }
      crmTopp(top, () => APP.mods[route].render(el)); fn(vy); });
  } };
}
}
