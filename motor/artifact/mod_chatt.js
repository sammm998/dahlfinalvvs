/* mod_chatt.js – intern chatt med teamet och agenterna i samma kanal.

   En kanal har två sorters medlemmar: människor och agenter. Agenterna har var sitt område
   och egna verktyg mot portalens data – de skapar kunden, lägger upp uppgiften, öppnar vyn.
   Taggar man @kund svarar Kundagenten; är agenten ensam med en person i kanalen svarar den
   utan att taggas.

   Mängdning och IFC-läsning körs i webbläsaren, så de agenterna svarar med en ui_action som
   den här modulen utför – öppnar rätt vy – i stället för att påstå att de läst filen. */
{
const { esc, $ } = APP;
const C = APP.mods.chatt = {};
const api = (m, p, b) => APP.crm(m, p, b, '/api/chat');

const S = C.st = {
  kanal: APP.load('chattKanal', null),
  agenter: [], ai: false, personer: [],
  data: null, laddar: false, utkast: '',
};
let strom = null;

const nar = s => {
  const d = new Date(s); const nu = new Date();
  const idag = d.toDateString() === nu.toDateString();
  return idag ? d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })
              : d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' }) + ' '
                + d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
};

const initial = n => (n || '?').trim().split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase();

// @-taggar markeras i texten
const medTaggar = (t, med) => {
  const namn = new Map();
  med.forEach(m => {
    namn.set(m.typ === 'agent' ? m.id : (m.namn || '').toLowerCase().replace(/\s+/g, ''), m);
    if (m.typ === 'agent') namn.set(m.namn.toLowerCase().replace(/\s+/g, ''), m);
    if (m.typ === 'user' && m.epost) namn.set(m.epost.split('@')[0].toLowerCase(), m);
  });
  return esc(t).replace(/@([A-Za-zÅÄÖåäö0-9_.-]+)/g, (hel, o) => {
    const m = namn.get(o.toLowerCase());
    return m ? `<span class="tagg${m.typ === 'agent' ? ' agent' : ''}">@${esc(o)}</span>` : hel;
  });
};

// ---------- ui_action: det agenten bad portalen göra ----------
function utfor(res) {
  const a = res && res.ui_action;
  if (!a) return null;
  if (a.typ === 'oppna' && a.vy) return { etikett: 'Öppna ' + a.vy, gor: () => { location.hash = a.vy; } };
  if (a.typ === 'oppna_affar' && a.id) return { etikett: 'Öppna affären', gor: () => { location.hash = 'crm-affar'; } };
  if (a.typ === 'sok_artikel') return { etikett: 'Sök artikeln', gor: () => { location.hash = 'data'; } };
  return null;
}

// ---------- vyn ----------
C.title = 'Chatt';
C.render = async (el) => {
  if (!S.agenter.length) {
    try { const j = await api('GET', '/agents'); S.agenter = j.agenter; S.ai = j.ai; }
    catch (e) { return fail(el, e); }
  }
  let kanaler;
  try { kanaler = await api('GET', '/channels'); } catch (e) { return fail(el, e); }
  if (S.kanal && !kanaler.some(k => k.id === S.kanal)) S.kanal = null;
  if (!S.kanal && kanaler.length) S.kanal = kanaler[0].id;

  el.innerHTML = `<div class="head"><div><h1>Chatt</h1>
    <p>Teamet och agenterna i samma kanal. Tagga med @ – <span class="mono">@kund</span>, <span class="mono">@ritning</span> – eller skriv till en kollega.</p></div>
    <div class="row"><button class="pri" id="nyKanal">Ny kanal</button></div></div>
    ${S.ai ? '' : '<div class="note prosa small"><b>Agenterna går i kommandoläge.</b> Utan språkmodell svarar de på kommandon i stället för vanlig svenska – skriv agentens verktygsnamn, så listar den vad den kan. Sätt <span class="mono">OPENAI_API_KEY</span> i Render för fritextsamtal; Lovables gateway fungerar med <span class="mono">OPENAI_BASE_URL=https://ai.gateway.lovable.dev/v1</span>.</div>'}
    <div class="chatt">
      <aside class="ch-lista">
        <div class="ch-rub">Kanaler</div>
        <div id="chKanaler"></div>
        <div class="ch-rub" style="margin-top:14px">Agenter</div>
        <div id="chAgenter"></div>
      </aside>
      <section class="ch-rum" id="chRum"></section>
    </div>`;

  $('#chKanaler', el).innerHTML = kanaler.length ? kanaler.map(k => `
    <button class="ch-k${k.id === S.kanal ? ' pa' : ''}" data-k="${esc(k.id)}">
      <b>${esc(k.namn)}</b>
      <span class="small mute">${k.medlemmar.filter(m => m.typ === 'agent').map(m => m.emoji).join('')} ${k.medlemmar.length} medlemmar</span>
      ${k.sist ? `<span class="small mute ch-sist">${esc((k.sist.namn ? k.sist.namn + ': ' : '') + k.sist.text).slice(0, 60)}</span>` : ''}
    </button>`).join('') : '<p class="small mute">Ingen kanal ännu.</p>';

  $('#chAgenter', el).innerHTML = S.agenter.map(a => `
    <div class="ch-a" title="${esc(a.kan)}"><span class="ch-em" style="background:${esc(a.farg)}22;color:${esc(a.farg)}">${a.emoji}</span>
      <span><b>${esc(a.namn)}</b><span class="small mute">${esc(a.omrade)}</span></span></div>`).join('');

  el.querySelectorAll('[data-k]').forEach(b => b.onclick = () => {
    S.kanal = b.dataset.k; APP.save('chattKanal', S.kanal); C.render(el);
  });
  $('#nyKanal', el).onclick = () => nyKanal(el);

  if (S.kanal) await rum(el);
  else $('#chRum', el).innerHTML = '<div class="ch-tom"><p class="mute">Skapa en kanal och bjud in de agenter du vill ha med.</p></div>';
};

function fail(el, e) {
  el.innerHTML = `<div class="head"><h1>Chatt</h1></div><div class="card"><p class="mute">${esc(e.message)}</p></div>`;
}

async function nyKanal(el) {
  let personer = [];
  try { personer = await api('GET', '/people'); } catch (e) { /* ensam användare är också en kanal */ }
  const v = await APP.form('Ny kanal', [
    { k: 'name', l: 'Namn', req: true, ph: 't.ex. Kv. Linden etapp 2' },
    { k: 'topic', l: 'Vad kanalen handlar om' },
    ...S.agenter.map(a => ({ k: 'a_' + a.id, l: a.emoji + ' ' + a.namn, t: 'checkbox', hint: a.omrade })),
    ...personer.map(p => ({ k: 'p_' + p.id, l: '👤 ' + p.namn, t: 'checkbox' })),
  ], { spara: 'Skapa kanal', text: 'Agenterna kan bjudas in senare också.' });
  if (!v) return;
  const agenter = S.agenter.filter(a => v['a_' + a.id]).map(a => a.id);
  const valda = personer.filter(p => v['p_' + p.id]).map(p => p.id);
  try {
    const k = await api('POST', '/channels', { name: v.name, topic: v.topic, agenter, personer: valda });
    S.kanal = k.id; APP.save('chattKanal', k.id);
    APP.toast('Kanalen ' + k.namn + ' är skapad.');
    C.render(el);
  } catch (e) { APP.toast(e.message); }
}

async function rum(el) {
  const box = $('#chRum', el);
  let d;
  try { d = await api('GET', '/channels/' + S.kanal); } catch (e) { box.innerHTML = `<p class="mute">${esc(e.message)}</p>`; return; }
  S.data = d;

  box.innerHTML = `<header class="ch-top">
      <div><b>${esc(d.namn)}</b>${d.amne ? `<span class="small mute"> · ${esc(d.amne)}</span>` : ''}
        <div class="ch-med">${d.medlemmar.map(m => m.typ === 'agent'
          ? `<span class="ch-chip agent" style="--f:${esc(m.farg)}" title="${esc(m.omrade)}">${m.emoji} ${esc(m.namn)}</span>`
          : `<span class="ch-chip" title="${esc(m.epost || '')}">${esc(initial(m.namn))} ${esc(m.namn)}</span>`).join('')}</div></div>
      <button id="chBjud">Bjud in</button></header>
    <div class="ch-flode" id="chFlode">${d.meddelanden.map(rad => bubbla(rad, d.medlemmar)).join('')}</div>
    <form class="ch-skriv" id="chForm">
      <textarea id="chText" rows="2" placeholder="Skriv – @ taggar en agent eller kollega. Enter skickar."></textarea>
      <button class="pri" type="submit">Skicka</button>
    </form>`;

  const flode = $('#chFlode', el);
  flode.scrollTop = flode.scrollHeight;
  knyt(el, d);
  lyssna(el);
}

function bubbla(m, med) {
  if (m.typ === 'system') return `<div class="ch-sys small mute">${esc(m.text)} · ${nar(m.nar)}</div>`;
  const agent = m.typ === 'agent';
  const a = agent ? (APP.mods.chatt.st.agenter.find(x => x.id === m.av) || {}) : {};
  const verktyg = (m.verktyg || []).map((v, i) => {
    const r = v.resultat || {};
    const fel = r.fel;
    return `<details class="ch-vt${fel ? ' fel' : ''}"><summary>${fel ? '⚠ ' : '✓ '}${esc(v.namn)}${fel ? ' – gick inte' : ''}</summary>
      <pre class="small">${esc(JSON.stringify(v.argument || {}, null, 1))}
${esc(JSON.stringify(r, null, 1)).slice(0, 1200)}</pre>
      ${utfor(r) ? `<button data-act="${esc(m.id)}:${i}" class="small">${esc(utfor(r).etikett)}</button>` : ''}</details>`;
  }).join('');
  return `<article class="ch-m${agent ? ' agent' : ''}">
    <span class="ch-av"${agent ? ` style="background:${esc(a.farg || '#555')}22;color:${esc(a.farg || '#555')}"` : ''}>${agent ? (a.emoji || '🤖') : esc(initial(m.namn))}</span>
    <div><div class="ch-h"><b>${esc(m.namn)}</b>${agent ? '<span class="ch-bot">agent</span>' : ''}<span class="small mute">${nar(m.nar)}</span></div>
    <div class="ch-t">${medTaggar(m.text, med)}</div>${verktyg}</div></article>`;
}

function knyt(el, d) {
  $('#chBjud', el).onclick = async () => {
    let personer = [];
    try { personer = await api('GET', '/people'); } catch (e) { /* tomt är ok */ }
    const inne = new Set(d.medlemmar.map(m => m.typ + ':' + m.id));
    const kandidater = [
      ...S.agenter.filter(a => !inne.has('agent:' + a.id)).map(a => ['agent:' + a.id, a.emoji + ' ' + a.namn]),
      ...personer.filter(p => !inne.has('user:' + p.id)).map(p => ['user:' + p.id, '👤 ' + p.namn]),
    ];
    if (!kandidater.length) { APP.toast('Alla är redan med i kanalen.'); return; }
    const v = await APP.form('Bjud in till ' + d.namn,
      [{ k: 'vem', l: 'Vem', t: 'select', req: true, opt: kandidater }], { spara: 'Bjud in' });
    if (!v) return;
    const [typ, id] = v.vem.split(':');
    try { await api('POST', '/channels/' + d.id + '/members', { typ, id }); C.render(el); }
    catch (e) { APP.toast(e.message); }
  };

  const form = $('#chForm', el), ta = $('#chText', el);
  if (S.utkast) ta.value = S.utkast;
  ta.oninput = () => { S.utkast = ta.value; };
  ta.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const text = ta.value.trim(); if (!text) return;
    ta.value = ''; S.utkast = '';
    const knapp = form.querySelector('button'); knapp.disabled = true;
    const vantar = $('#chFlode', el);
    vantar.insertAdjacentHTML('beforeend', '<div class="ch-sys small mute" id="chVantar">skickar …</div>');
    vantar.scrollTop = vantar.scrollHeight;
    try { await api('POST', '/channels/' + d.id + '/messages', { text }); }
    catch (err) { APP.toast(err.message); ta.value = text; S.utkast = text; }
    knapp.disabled = false;
    await rum(el);
  };

  el.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
    const [mid, i] = b.dataset.act.split(':');
    const m = d.meddelanden.find(x => x.id === mid);
    const h = m && utfor((m.verktyg[+i] || {}).resultat);
    if (h) h.gor();
  });
}

// ---------- live ----------
function lyssna(el) {
  if (strom) { strom.close(); strom = null; }
  const t = sessionStorage.getItem('dahl.token');
  if (!t || !S.kanal) return;
  try {
    strom = new EventSource(APP.crmBas() + '/channels/' + S.kanal + '/stream?t=' + encodeURIComponent(t));
    strom.onmessage = () => { if (location.hash.replace(/^#/, '') === 'chatt') rum(el); };
    strom.onerror = () => { if (strom) { strom.close(); strom = null; } };
  } catch (e) { /* utan ström får man uppdatera genom att skriva */ }
}

C.lamna = () => { if (strom) { strom.close(); strom = null; } };
}
