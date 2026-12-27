/* mod_ifc3d.js - 3D-modell ur IFC. Ladda upp arkitektens och installatörernas IFC-filer (eller en zip) och se
   byggnaden som en verklig modell: betong, puts, glas, koppar, galvat stål och PP med miljöljus, skuggor och AO.
   Som i en BIM-granskare: navigeringskub, mätning med fångst, färg per system med legend, röntgen, kantlinjer,
   egenskaper per element och isolera/dölj. Allt räknas i webbläsaren; filerna lämnar inte datorn. */
(function () {
'use strict';
const esc = APP.esc || (s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
const S = { wrap: null, V: null, modeller: [], kat: {}, vaning: null, snitt: null, foto: true, val: null, laddar: false,
  farg: 'material', xray: false, kanter: false, mat: false, dolda: new Set(), iso: null, isoNamn: '', isoKey: null, legend: new Map(), lm: null };
const KATORD = ['Väggar', 'Bjälklag', 'Stomme', 'Fönster & dörrar', 'Ytskikt', 'Inredning', 'Rör', 'Ventilation', 'Värme & kyla', 'Sanitet & don', 'El', 'Upphängning', 'Övrigt'];
const DISC_FARG = { A: '#c9b79c', K: '#9aa3ad', KP: '#7f8b97', VS: '#c47e52', V: '#8fb3c9', E: '#c9b45e', SPR: '#b7352b', Modell: '#a0a0a0' };
const nf = n => Number(n).toLocaleString('sv-SE');

// ---------------------------------------------------------------- ikoner (16 px, ritade som streck)
const IK = {
  mat: '<path d="M2 11.5 11.5 2l2.5 2.5L4.5 14z"/><path d="M5 9l1.2 1.2M7 7l1.6 1.6M9 5l1.2 1.2"/>',
  rensa: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>',
  rontgen: '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5" stroke-dasharray="2 1.6"/><path d="M5.5 10.5 10.5 5.5"/>',
  kanter: '<path d="M8 1.8 13.6 5v6L8 14.2 2.4 11V5z"/><path d="M2.4 5 8 8.2 13.6 5M8 8.2v6"/>',
  farg: '<circle cx="5.5" cy="6" r="3"/><circle cx="10.5" cy="6" r="3"/><circle cx="8" cy="10.5" r="3"/>',
  lagg: '<path d="M8 3v10M3 8h10"/>',
  ga: '<circle cx="8.5" cy="2.8" r="1.4"/><path d="M8.2 5.2 6.4 9l2.4 1.6-.8 3.6M7.6 6.5 5 8.2M8.6 6.6l2.4 1.8M6.4 9 4.6 13.6"/>',
  bild: '<rect x="2" y="3.5" width="12" height="9" rx="1.5"/><circle cx="8" cy="8" r="2.3"/>',
  full: '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>',
  iso: '<circle cx="8" cy="8" r="5.5"/><path d="M5.2 5.2l5.6 5.6"/>',
  dolj: '<path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><path d="M3 13 13 3"/>',
  visa: '<path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><circle cx="8" cy="8" r="1.8"/>',
  zoom: '<circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.3 3.3"/>',
  dela: '<circle cx="4" cy="8" r="1.8"/><circle cx="12" cy="3.8" r="1.8"/><circle cx="12" cy="12.2" r="1.8"/><path d="m5.6 7.1 4.8-2.4M5.6 8.9l4.8 2.4"/>',
};
const ik = k => `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IK[k]}</svg>`;

function css() {
  if (document.getElementById('ifc3d-css')) return;
  const s = document.createElement('style'); s.id = 'ifc3d-css'; s.textContent = `
  .i3 { position: relative; height: calc(100vh - 150px); min-height: 560px; border-radius: 14px; overflow: hidden; background: #eef1f4; box-shadow: 0 1px 2px rgba(11,27,40,.06), 0 8px 30px rgba(11,27,40,.08); --i3b: #0b3a5c; }
  html.embed .i3 { height: calc(100vh - 110px); }
  .i3 .vp { position: absolute; inset: 0; }
  .i3 .pan { position: absolute; top: 14px; left: 14px; width: 272px; max-height: calc(100% - 28px); overflow: auto; background: rgba(255,255,255,.88); backdrop-filter: blur(14px) saturate(1.4); -webkit-backdrop-filter: blur(14px) saturate(1.4); border: 1px solid rgba(255,255,255,.7); border-radius: 12px; padding: 12px 14px; box-shadow: 0 6px 24px rgba(11,27,40,.12); font-size: 13px; color: #0b1b28; z-index: 3; scrollbar-width: thin; }
  .i3 .pan h5 { margin: 14px 0 6px; font-size: 10.5px; letter-spacing: .09em; text-transform: uppercase; color: #5b6b78; font-weight: 700; display: flex; align-items: center; gap: 6px; }
  .i3 .pan h5 .a { margin-left: auto; font-size: 10px !important; letter-spacing: .06em !important; color: var(--i3b) !important; cursor: pointer; background: none !important; border: 0 !important; padding: 2px 0 !important; box-shadow: none !important; text-decoration: underline; }
  .i3 .pan h5:first-child { margin-top: 0; }
  .i3 .pan { transition: transform .35s cubic-bezier(.2,.8,.2,1), opacity .25s; }
  .i3.panstangd .pan { transform: translateX(calc(-100% - 24px)); opacity: 0; pointer-events: none; }
  .i3 .panhuvud { display: flex; align-items: center; justify-content: space-between; margin: -2px 0 2px; }
  .i3 .panhuvud b { font-size: 11px; letter-spacing: .12em; text-transform: uppercase; color: #0b1b28; }
  .i3 .pantog { font-size: 10.5px !important; padding: 4px 10px !important; border-radius: 99px !important; background: rgba(11,27,40,.06) !important; border: 0 !important; color: #0b1b28 !important; cursor: pointer; letter-spacing: .04em !important; box-shadow: none !important; }
  .i3 .pantog:hover { background: rgba(11,27,40,.12) !important; }
  .i3 .panopen { position: absolute; top: 14px; left: 14px; z-index: 4; display: none; font-size: 12px !important; padding: 9px 14px !important; border-radius: 12px !important; background: rgba(255,255,255,.92) !important; color: #0b1b28 !important; border: 1px solid rgba(255,255,255,.7) !important; box-shadow: 0 6px 24px rgba(11,27,40,.14) !important; backdrop-filter: blur(14px); cursor: pointer; letter-spacing: .06em !important; animation: i3in .3s ease both; }
  .i3.panstangd .panopen { display: block; }
  @keyframes i3in { from { opacity: 0; transform: translateX(-8px); } }
  .i3 .pan .sek h5 { cursor: pointer; user-select: none; border-radius: 6px; margin-top: 12px !important; padding-top: 10px; border-top: 1px solid rgba(11,27,40,.06); }
  .i3 .pan .panhuvud + .sek h5 { border-top: 0; padding-top: 0; margin-top: 6px !important; }
  .i3 .pan .sek h5:hover { color: #0b1b28; }
  .i3 .pan .sek h5 .pil { margin-left: auto; transition: transform .25s; font-size: 11px; color: #8a96a0; }
  .i3 .pan .sek h5 .a + .pil { margin-left: 8px; }
  .i3 .pan .sek.shut h5 .pil { transform: rotate(-90deg); }
  .i3 .pan .sek .sekin { animation: i3in .25s ease both; }
  .i3 .pan .sek.shut .sekin { display: none; }
  .i3 .pan .fam { margin: 7px 6px 2px; font-size: 11px; font-weight: 700; color: #3d4c58; }
  .i3 .chip { display: flex; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 8px; cursor: pointer; user-select: none; line-height: 1.25; }
  .i3 .chip:hover { background: rgba(11,27,40,.05); }
  .i3 .chip.av { opacity: .42; }
  .i3 .chip .dot { width: 10px; height: 10px; border-radius: 3px; flex: none; box-shadow: inset 0 0 0 1px rgba(0,0,0,.12); }
  .i3 .chip .n { margin-left: auto; color: #7a8894; font-variant-numeric: tabular-nums; font-size: 12px; flex: none; }
  .i3 .chip .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .i3 .chip.on { background: var(--i3b); color: #fff; } .i3 .chip.on .n { color: #cfe0ee; }
  .i3 .chip.iso { box-shadow: inset 0 0 0 1.5px var(--i3b); background: rgba(11,58,92,.07); font-weight: 600; }
  .i3 .delar { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 4px 24px; }
  .i3 .del { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; padding: 3px 7px; border-radius: 6px; background: rgba(11,27,40,.04); cursor: pointer; user-select: none; }
  .i3 .del:hover { background: rgba(11,27,40,.09); } .i3 .del.iso { box-shadow: inset 0 0 0 1.5px var(--i3b); font-weight: 600; }
  .i3 .del .dot { width: 8px; height: 8px; border-radius: 2px; } .i3 .del .n { color: #7a8894; font-variant-numeric: tabular-nums; }
  .i3 .seg { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
  .i3 .seg button { font: 600 11px/1 system-ui, sans-serif; padding: 8px 4px; border-radius: 8px; border: 1px solid #d8dee4; background: #fff; color: #0b1b28; cursor: pointer; text-transform: none; letter-spacing: 0; }
  .i3 .seg button:hover { border-color: var(--i3b); }
  .i3 .seg button.on { background: var(--i3b); color: #fff; border-color: var(--i3b); }
  .i3 input[type=range] { width: 100%; accent-color: var(--i3b); }
  .i3 .tb { position: absolute; top: 14px; right: 14px; display: flex; gap: 8px; z-index: 3; flex-wrap: wrap; justify-content: flex-end; max-width: calc(100% - 320px); }
  .i3 .grp { display: flex; background: rgba(255,255,255,.92); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); border: 1px solid rgba(11,27,40,.08); border-radius: 10px; box-shadow: 0 2px 10px rgba(11,27,40,.1); padding: 3px; gap: 2px; }
  .i3 .grp button { display: inline-flex; align-items: center; gap: 6px; font-size: 11px !important; letter-spacing: .06em !important; padding: 7px 10px !important; border-radius: 7px !important; border: 0 !important; background: transparent !important; color: #1d2b36 !important; cursor: pointer; white-space: nowrap; box-shadow: none !important; transform: none !important; }
  .i3 .grp button:hover { background: rgba(11,58,92,.08) !important; }
  .i3 .grp button.on { background: var(--i3b) !important; color: #fff !important; }
  .i3 .grp button kbd { font: 600 9.5px/1 ui-monospace, monospace; padding: 2px 4px; border-radius: 4px; background: rgba(11,27,40,.08); color: inherit; opacity: .75; border: 0; }
  .i3 .grp button.on kbd { background: rgba(255,255,255,.2); }
  .i3 .info { position: absolute; right: 14px; bottom: 14px; width: 330px; max-height: calc(100% - 230px); display: flex; flex-direction: column; background: rgba(255,255,255,.95); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); border: 1px solid rgba(11,27,40,.07); border-radius: 12px; box-shadow: 0 6px 24px rgba(11,27,40,.16); font-size: 12.5px; z-index: 3; }
  .i3 .info .hd { padding: 12px 36px 9px 14px; border-bottom: 1px solid #e6ebef; }
  .i3 .info .hd h4 { margin: 0; font-size: 14px; line-height: 1.3; } .i3 .info .hd .sub { color: #5b6b78; font-size: 11.5px; margin-top: 2px; }
  .i3 .info .bd { overflow: auto; padding: 8px 14px 10px; scrollbar-width: thin; }
  .i3 .info table { width: 100%; border-collapse: collapse; } .i3 .info td { padding: 3px 0; vertical-align: top; word-break: break-word; } .i3 .info td:first-child { color: #6a7a86; width: 106px; padding-right: 8px; }
  .i3 .info details { margin-top: 6px; border-top: 1px solid #eef1f4; padding-top: 6px; } .i3 .info summary { cursor: pointer; font-weight: 600; color: #24323d; font-size: 12px; }
  .i3 .info .ft { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid #e6ebef; }
  .i3 .info .ft button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 8px 4px !important; letter-spacing: .05em !important; font-size: 10.5px !important; cursor: pointer; white-space: nowrap; min-width: 0; }
  .i3 .info .ft button:hover { border-color: var(--i3b); color: var(--i3b); }
  .i3 .info .ft button.pri { background: var(--i3b); color: #fff; border-color: var(--i3b); }
  .i3 .info .x { position: absolute; top: 8px; right: 8px; border: 0 !important; background: none !important; font-size: 18px !important; letter-spacing: 0 !important; cursor: pointer; color: #6a7a86 !important; box-shadow: none !important; padding: 2px 6px !important; line-height: 1; }
  .i3 .info .mute { color: #7a8894; }
  .i3 .ovl { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(238,241,244,.7); backdrop-filter: blur(4px); z-index: 5; font-size: 15px; color: #0b1b28; flex-direction: column; gap: 14px; }
  .i3 .spin { width: 38px; height: 38px; border-radius: 50%; border: 3px solid #cdd8e1; border-top-color: var(--i3b); animation: i3s 1s linear infinite; } @keyframes i3s { to { transform: rotate(360deg); } }
  .i3 .hint { position: absolute; left: calc(50% + 143px); bottom: 14px; transform: translateX(-50%); max-width: calc(100% - 330px); overflow: hidden; font-size: 12px; color: #4a5a66; background: rgba(255,255,255,.82); padding: 7px 14px; border-radius: 20px; z-index: 2; white-space: nowrap; display: flex; gap: 10px; align-items: center; box-shadow: 0 1px 6px rgba(11,27,40,.08); }
  .i3 .bygg { position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 4; width: min(640px, calc(100% - 40px)); background: rgba(12,26,42,.86); color: #eef4fa; border-radius: 16px; padding: 12px 16px 12px; box-shadow: 0 14px 40px rgba(8,20,40,.35); backdrop-filter: blur(8px); animation: i3byggin .5s cubic-bezier(.2,.9,.3,1) both; }
  .i3 .bygg.ut { animation: i3byggut .5s ease both; }
  .i3 .bygg .rad { display: flex; align-items: baseline; gap: 10px; }
  .i3 .bygg .rad b { font-size: 16px; font-weight: 600; letter-spacing: -.01em; }
  .i3 .bygg .rad i { font-style: normal; font-size: 12px; color: #9fb4c8; }
  .i3 .bygg .rad button.hopp { margin-left: auto; background: transparent !important; border: 1px solid rgba(255,255,255,.3) !important; color: #dbe7f3 !important; border-radius: 99px; font-size: 11px; padding: 4px 12px; cursor: pointer; box-shadow: none !important; letter-spacing: .04em; }
  .i3 .bygg .rad button.hopp:hover { background: rgba(255,255,255,.12) !important; }
  .i3 .bygg ol { display: flex; gap: 4px; list-style: none; margin: 10px 0 8px; padding: 0; }
  .i3 .bygg li { flex: 1; font-size: 10px; text-align: center; color: #93a8bc; letter-spacing: .02em; padding-top: 6px; border-top: 3px solid rgba(255,255,255,.12); transition: color .3s, border-color .3s; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .i3 .bygg li.gjord { color: #b9cadb; border-top-color: #5fb3a1; }
  .i3 .bygg li.nu { color: #fff; border-top-color: #f3a64a; }
  .i3 .bygg .bar { height: 3px; background: rgba(255,255,255,.12); border-radius: 3px; overflow: hidden; }
  .i3 .bygg .bar span { display: block; height: 100%; width: 0; background: linear-gradient(90deg, #5fb3a1, #f3a64a); }
  @keyframes i3byggin { from { opacity: 0; transform: translate(-50%, 12px); } }
  @keyframes i3byggut { to { opacity: 0; transform: translate(-50%, 12px); } }
  .i3.bygger .hint { opacity: 0; pointer-events: none; }
  .i3:not(.panstangd) .bygg { left: calc(50% + 143px); width: min(600px, calc(100% - 330px)); }
  .i3.bygger .vp::before { content: ""; position: absolute; inset: 0; pointer-events: none; z-index: 1; background: radial-gradient(ellipse at 50% 120%, rgba(243,166,74,.10), transparent 60%); }
  .i3 .hint > span { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .i3.medinfo .hint { left: calc(50% - 29px); max-width: calc(100% - 680px); }
  .i3 .hint.ga { background: #0f2238; color: #e8f0fa; box-shadow: 0 6px 22px rgba(8,20,40,.35); padding: 5px 6px 5px 14px; }
  .i3 .hint.ga b { color: #7cc4ff; flex: none; } .i3 .hint.ga button { margin-left: 4px; background: #ffffff1a !important; color: #fff !important; border: 1px solid #ffffff40 !important; }
  .i3.ga .vp::after { content: ''; position: absolute; left: 50%; top: 50%; width: 6px; height: 6px; margin: -3px; border-radius: 50%; background: #fff; box-shadow: 0 0 0 1.5px rgba(0,0,0,.45); pointer-events: none; }
  .i3 .hint.mat { background: #fff4ea; color: #7a3a00; box-shadow: inset 0 0 0 1px #ffc999, 0 2px 10px rgba(211,95,0,.15); padding: 5px 6px 5px 14px; }
  .i3 .hint button { border: 1px solid #f0b37e !important; background: #fff !important; color: #7a3a00 !important; padding: 6px 11px !important; letter-spacing: .06em !important; cursor: pointer; flex: none; box-shadow: none !important; }
  .i3 .isobar { position: absolute; left: calc(50% + 63px); top: 66px; transform: translateX(-50%); z-index: 3; display: none; align-items: center; gap: 10px; background: var(--i3b); color: #fff; padding: 6px 6px 6px 14px; border-radius: 20px; font-size: 12.5px; box-shadow: 0 4px 16px rgba(11,58,92,.3); max-width: 46%; }
  .i3 .isobar span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .i3 .isobar button { border: 0 !important; background: rgba(255,255,255,.18) !important; color: #fff !important; padding: 6px 11px !important; letter-spacing: .06em !important; cursor: pointer; flex: none; box-shadow: none !important; }
  .i3 .isobar button:hover { background: rgba(255,255,255,.32) !important; }
  .i3tom { display: grid; place-items: center; min-height: 520px; border-radius: 14px; background: radial-gradient(1200px 500px at 50% 0%, #ffffff, #eef1f4); }
  .i3tom .kort { text-align: center; max-width: 560px; padding: 34px; }
  .i3tom .kort h2 { margin: 6px 0 10px; } .i3tom .dz { margin: 20px 0 12px; }
  .v3d-lbl { font: 600 11px/1.2 system-ui, sans-serif; color: #0b1b28; background: rgba(255,255,255,.92); padding: 3px 7px; border-radius: 6px; box-shadow: 0 1px 6px rgba(0,0,0,.12); white-space: nowrap; transform: translateY(-14px); }
  .v3d-lbl.mork { background: #0b3a5c; color: #fff; }
  `; document.head.appendChild(s);
}

// ---------------------------------------------------------------- system och färger
// Svensk praxis för VVS-färger: värme röd, kyla blå, kallvatten grön, varmvatten röd, VVC rosa,
// spillvatten brun, dagvatten grå, sprinkler röd, ventilation ljusblå.
const FAMNAMN = { varme: 'Värme', kyla: 'Kyla', tapp: 'Tappvatten', spill: 'Spillvatten', dag: 'Dagvatten', sprinkler: 'Sprinkler', gas: 'Gas', vent: 'Ventilation', el: 'El', upph: 'Upphängning', sanitet: 'Sanitet & don', ovr: 'Övriga installationer' };
const FAMORD = ['varme', 'kyla', 'tapp', 'spill', 'dag', 'sprinkler', 'gas', 'vent', 'el', 'sanitet', 'upph', 'ovr'];
const PAL = { varme: ['#c62828', '#d84315', '#ad1457', '#8e1b1b'], kyla: ['#1565c0', '#00838f', '#283593', '#0277bd'], spill: ['#8a5a2b', '#6d4c41', '#a1785a', '#5d4037'], dag: ['#607d8b', '#78909c', '#546e7a'],
  tapp: ['#2e9e4f'], sprinkler: ['#d32f2f'], gas: ['#e0a800'], vent: ['#6fb5e0', '#4aa3c9', '#8ccbe8'], el: ['#c9a227'], sanitet: ['#e9ecef'], upph: ['#b8bec4'], ovr: ['#9aa3ab', '#8a939b'] };
const TAPP = { KV: '#2e9e4f', VV: '#e53935', VVC: '#f06292' };
function famAv(text, kod, kat) {
  const t = String(text || '').toLowerCase(), k = String(kod || '').toUpperCase().trim();
  if (/dagvatten/.test(t)) return 'dag';
  if (/spill|avlopp|kondens|dränering|fettavsk|tömning/.test(t)) return 'spill';
  if (/sprink/.test(t)) return 'sprinkler';
  if (/\bgas\b|gasol/.test(t)) return 'gas';
  if (/tappvatten|kallvatten|varmvatten|cirkulation/.test(t)) return 'tapp';
  if (/kyl|köldbär/.test(t)) return 'kyla';
  if (/värme|radiator|golvvärme/.test(t)) return 'varme';
  if (/ventil|luft|tilluft|frånluft|avluft/.test(t)) return 'vent';
  if (/^(KV|VVC|VV|TV)\d*$/.test(k)) return 'tapp';
  if (/^(KB|KP|KM|FJK)\d*$/.test(k)) return 'kyla';
  if (/^(VS|VP|VÅ|VG|FJV)\d*$/.test(k)) return 'varme';
  if (/^SPR/.test(k)) return 'sprinkler';
  if (/^(S|SD|SP|ST|SR|SF|K)\d/.test(k)) return 'spill';
  if (/^D\d/.test(k)) return 'dag';
  if (/^(LB|TF|FF|TA|FA|UL|AV)\d/.test(k)) return 'vent';
  return { 'Ventilation': 'vent', 'El': 'el', 'Upphängning': 'upph', 'Sanitet & don': 'sanitet', 'Värme & kyla': 'varme' }[kat] || 'ovr';
}
function delAv(fam, t) {
  t = String(t || '').toLowerCase();
  if (fam === 'tapp') return /circ|cirk|\bvvc\b/.test(t) ? 'VVC' : /hot|varm|\bvv\b/.test(t) ? 'VV' : /cold|kall|\bkv\b/.test(t) ? 'KV' : '';
  if (fam === 'varme' || fam === 'kyla') return /return|retur/.test(t) ? 'Retur' : /supply|fram|tillopp/.test(t) ? 'Fram' : '';
  return '';
}
const ljusare = (hex, k) => { const n = parseInt(hex.slice(1), 16); const f = c => Math.round(c + (255 - c) * k); return '#' + [n >> 16, (n >> 8) & 255, n & 255].map(f).map(x => x.toString(16).padStart(2, '0')).join(''); };

/* Varje installationselement får en legendnyckel (familj | system | del, t.ex. "tapp|10 Tappvatten KV VV VVC|VV").
   Samma system i flera filer slås ihop på kod och namn. Färgen bestäms av familjen; flera system i samma familj
   får olika nyanser och returledningar en ljusare ton. */
function systemNycklar(md) {
  const g = md.grp.userData; const keyOf = new Map();
  g.el.forEach((i, eid) => {
    if (!V3D.INSTKAT.has(i.kat)) return;
    const sy = g.system[g.sysOf.get(eid)];
    const sysTxt = sy ? [sy.kod, sy.namn].filter(Boolean).join(' ') : '';
    const kod = sy ? sy.kod : (/^[A-ZÅÄÖ]{1,4}\d{1,3}/i.exec(i.n || '') || [''])[0];
    const fam = famAv(sy ? sy.namn + ' ' + sy.kod : (i.n || '') + ' ' + (i.o || ''), kod, i.kat);
    const del = delAv(fam, (i.o || '') + ' ' + (i.n || ''));
    keyOf.set(eid, fam + '|' + (sysTxt || FAMNAMN[fam] + ' (utan system)') + '|' + del);
  });
  // isoleringen på ett rör följer rörets system: samma färg fast ljusare, och den isoleras och döljs tillsammans med röret
  const ytOf = new Map(); (g.vardOf || new Map()).forEach((h, c) => { const k = keyOf.get(h); if (k) ytOf.set(c, k); });
  md.keyOf = keyOf; md.ytOf = ytOf;
}
function byggLegend() {
  const L = new Map();
  S.modeller.forEach(md => { if (!md.keyOf) systemNycklar(md); md.keyOf.forEach(k => { const e = L.get(k); if (e) e.n++; else { const [fam, sys, del] = k.split('|'); L.set(k, { k, fam, sys, del, n: 1 }); } }); });
  const lista = [...L.values()].sort((a, b) => FAMORD.indexOf(a.fam) - FAMORD.indexOf(b.fam) || a.sys.localeCompare(b.sys, 'sv', { numeric: true }) || a.del.localeCompare(b.del));
  const nyans = {}; const sysIx = {};
  lista.forEach(e => {
    const id = e.fam + '|' + e.sys; if (sysIx[id] == null) { nyans[e.fam] = (nyans[e.fam] ?? -1) + 1; sysIx[id] = nyans[e.fam]; }
    const p = PAL[e.fam] || PAL.ovr; let c = p[sysIx[id] % p.length];
    if (e.fam === 'tapp' && e.del) c = TAPP[e.del]; else if (e.del === 'Retur') c = ljusare(c, .42);
    e.farg = c; e.namn = e.sys + (e.del ? ' · ' + e.del : '');
  });
  S.legend = new Map(lista.map(e => [e.k, e]));
}
const fargAv = (md, eid) => { const k = md.keyOf && md.keyOf.get(eid); const e = k && S.legend.get(k); if (e) return e.farg; const y = md.ytOf && md.ytOf.get(eid); const ey = y && S.legend.get(y); return ey ? ljusare(ey.farg, .16) : '#e6e4df'; };

// ---------------------------------------------------------------- utseende: material, system, röntgen, kanter
function material() {
  if (S.lm) return S.lm; const { THREE } = S.V;
  S.lm = {
    vc: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .42, metalness: .12, side: THREE.DoubleSide }),
    neutral: new THREE.MeshStandardMaterial({ color: 0xe6e4df, roughness: .86, metalness: 0, side: THREE.DoubleSide }),
    neutralGlas: new THREE.MeshStandardMaterial({ color: 0xcfdde6, roughness: .1, metalness: 0, transparent: true, opacity: .35, depthWrite: false, side: THREE.DoubleSide }),
    ghost: new THREE.MeshStandardMaterial({ color: 0x9fb4c6, roughness: .6, metalness: 0, transparent: true, opacity: .075, depthWrite: false, side: THREE.DoubleSide }),
  };
  return S.lm;
}
function utseende() {
  if (!S.V) return; const M = material(); const sys = S.farg === 'system';
  if (sys && !S.legend.size) byggLegend();
  S.modeller.forEach(md => md.grp.children.forEach(m => {
    const u = m.userData; if (!u.el) return;
    if (!u.mat0) { u.mat0 = m.material; u.cs0 = m.castShadow; u.ro0 = m.renderOrder; }
    if (u.harSys == null) u.harSys = V3D.INSTKAT.has(u.kat) || (!!md.ytOf && md.ytOf.size > 0 && u.el.some(r => md.ytOf.has(r[0])));
    const inst = V3D.INSTKAT.has(u.kat); let mat = u.mat0;
    if (sys) { if (u.harSys) { if (!u.vc) { S.V.vertexColors(m, eid => fargAv(md, eid)); u.vc = true; } mat = M.vc; } else mat = u.mat0.transparent ? M.neutralGlas : M.neutral; }
    if (S.xray && !inst) mat = M.ghost;
    m.material = mat; m.castShadow = S.xray && !inst ? false : u.cs0; m.renderOrder = S.xray && !inst ? 3 : u.ro0;
  }));
  // kantlinjerna behöver att ytorna skjuts en aning bakåt, annars flimrar de mot varandra
  const alla = new Set([M.vc, M.neutral]); S.modeller.forEach(md => md.grp.children.forEach(m => m.userData.mat0 && alla.add(m.userData.mat0)));
  alla.forEach(m => { if (m.transparent) return; if (!!m.polygonOffset !== S.kanter) { m.polygonOffset = S.kanter; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1; m.needsUpdate = true; } });
  S.V.render();
}
function fargLaddadeOm() { S.modeller.forEach(md => md.grp.children.forEach(m => { m.userData.vc = false; })); if (S.farg === 'system') utseende(); }

async function kanter(on) {
  S.kanter = on; utseende(); verktyg();
  // i tunga modeller (miljontals trianglar, mest rörens mantelytor) ritas kanter bara på byggdelar och utrustning
  let meshes = S.modeller.flatMap(md => md.grp.children);
  const tri = meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count / 3 : 0), 0);
  if (tri > 1.5e6) meshes = meshes.filter(m => m.userData.kat !== 'Rör' && m.userData.kat !== 'Upphängning');
  const hint = S.wrap.querySelector('.hint'); const t0 = performance.now();
  await S.V.edges(on, meshes, k => { if (k < 1 && performance.now() - t0 > 300) { hint.className = 'hint'; hint.textContent = 'Kantlinjer ' + Math.round(k * 100) + ' %'; } });
  tipsrad();
}

// ---------------------------------------------------------------- isolera och dölj
const nyck = (md, eid) => md.name + '#' + eid;
// en beklädnad (isolering) syns när röret den sitter på syns
function synligEl(md, eid) {
  const k = nyck(md, eid); const h = md.grp.userData.vardOf && md.grp.userData.vardOf.get(eid); const kh = h ? nyck(md, h) : k;
  return (!S.iso || S.iso.has(k) || S.iso.has(kh)) && !S.dolda.has(k) && !S.dolda.has(kh);
}
function doljning() {
  if (!S.V) return; const nagot = S.iso || S.dolda.size;
  S.modeller.forEach(md => md.grp.children.forEach(m => { if (m.userData.el) S.V.setElementVis(m, nagot ? eid => synligEl(md, eid) : null); }));
  synlighet(); isobar();
}
function isolera(nycklar, namn, flyg) {
  S.iso = new Set(nycklar); S.isoNamn = namn || ''; S.isoKey = null; S.dolda.clear(); if (S.val && !S.iso.has(nyck(S.val.md, S.val.eid))) valj(null); doljning(); panel();
  if (flyg) { const b = rutaAv(S.iso); if (b) S.V.fit(S.V.cam.position.clone().sub(S.V.ctl.target), null, false, b); }
}
function visaAlla() { S.iso = null; S.isoNamn = ''; S.isoKey = null; S.dolda.clear(); doljning(); panel(); }
function rutaAv(nycklar) {
  const { THREE } = S.V; const b = new THREE.Box3(); const v = new THREE.Vector3();
  S.modeller.forEach(md => md.grp.children.forEach(m => { const el = m.userData.el; if (!el || !m.visible) return; const bx = S.V.elBoxes(m); m.updateMatrixWorld(true);
    for (let i = 0; i < el.length; i++) if (nycklar.has(nyck(md, el[i][0]))) { b.expandByPoint(v.set(bx[i * 6], bx[i * 6 + 1], bx[i * 6 + 2]).applyMatrix4(m.matrixWorld)); b.expandByPoint(v.set(bx[i * 6 + 3], bx[i * 6 + 4], bx[i * 6 + 5]).applyMatrix4(m.matrixWorld)); } }));
  if (b.isEmpty()) return null; const s = b.getSize(new THREE.Vector3()); if (s.length() < .4) b.expandByScalar(.4); return b;
}
function isobar() {
  const bar = S.wrap && S.wrap.querySelector('.isobar'); if (!bar) return;
  const n = S.iso ? S.iso.size : 0; const d = S.dolda.size;
  if (!n && !d) { bar.style.display = 'none'; return; }
  bar.innerHTML = `<span>${n ? 'Isolerat: ' + esc(S.isoNamn || nf(n) + ' element') + (n > 1 ? ' (' + nf(n) + ' element)' : '') : nf(d) + (d === 1 ? ' element dolt' : ' element dolda')}</span><button data-alla>Visa alla</button>`;
  bar.style.display = 'flex'; bar.querySelector('[data-alla]').onclick = visaAlla;
}

// ---------------------------------------------------------------- inläsning
async function laddaFiler(files, el) {
  const lista = [];
  for (const f of files) {
    const buf = await f.arrayBuffer();
    if (/\.zip$/i.test(f.name)) { await APP.xlsxLib(); V3D.unzipIfc(buf).forEach(x => lista.push(x)); }
    else if (/\.ifc$/i.test(f.name)) lista.push({ name: f.name, bytes: new Uint8Array(buf) });
  }
  if (!lista.length) { APP.toast('Inga IFC-filer hittades. Välj .ifc-filer eller en zip med IFC.'); return; }
  // Egna filer ersätter exempelhuset. Annars står två byggnader i scenen, och den egna hamnar i exemplets
  // koordinater: exemplets origo och mark gäller, så att den egna svävar eller står vid sidan av.
  const ex = S.modeller.filter(m => m.exempel).map(m => m.name);
  if (ex.length) { ex.forEach(n => taBort(n, true)); if (S.V) { S.V.clearHl(); valj(null); } S.dolda.clear(); if (S.iso) S.iso = null; }
  await laddaBytes(lista, el);
}

async function laddaBytes(lista, el, opt) {
  opt = opt || {};
  if (!S.wrap) bygg(el);
  const ovl = S.wrap.querySelector('.ovl'); const txt = ovl.querySelector('.t'); ovl.style.display = 'flex';
  S.laddar = true;
  try {
    if (!S.V) {
      txt.textContent = 'Startar 3D …'; S.V = await V3D.create(S.wrap.querySelector('.vp')); S.V.onPick = valj;
      S.V.addViewCube({ right: '14px', top: '64px' }); S.V.meas.onChange = () => { verktyg(); tipsrad(); };
    }
    for (const f of lista) {
      if (S.modeller.some(m => m.name === f.name)) taBort(f.name, true);
      txt.textContent = 'Läser ' + f.name + ' …'; await new Promise(r => setTimeout(r, 40));
      const grp = await V3D.loadIfc(S.V, f.bytes, f.name, n => { txt.textContent = 'Läser ' + f.name + ' … ' + nf(n) + ' element'; });
      const md = { name: f.name, grp, on: true, exempel: !!opt.exempel }; systemNycklar(md); S.modeller.push(md);
    }
    byggLegend(); fargLaddadeOm(); utseende();
    ovl.style.display = 'none'; panel(); synlighet(); verktyg(); tipsrad();
    if (S.kanter) kanter(true);
    const nya = S.modeller.filter(m => lista.some(f => f.name === m.name)).flatMap(m => m.grp.children.filter(x => x.visible));
    // kameran börjar längre bort och åker in medan byggnaden växer fram
    S.V.fit('iso', null, true); await byggUpp(nya);
    APP.toast(lista.length === 1 ? lista[0].name + ' inläst.' : lista.length + ' IFC-filer inlästa.');
  } catch (e) { console.error(e); APP.toast('Kunde inte läsa IFC: ' + (e.message || e)); }
  finally { S.laddar = false; ovl.style.display = 'none'; panel(); }
}

function stIndex(m) { const md = S.modeller.find(x => x.grp === m.userData.grp); const vs = vaningar(); const i = vs.findIndex(v => v.ids.has((md && md.name) + '#' + m.userData.st)); return i < 0 ? 0 : i; }
// byggprocessen med en ruta som berättar vad som byggs: grund, stomme och väggar per våning, tak, fönster, ytskikt,
// installationer och inredning. Klick eller Esc hoppar till färdigt hus.
const BFASER = [['grund', 'Grund'], ['stomme', 'Stomme & väggar'], ['tak', 'Tak'], ['oppn', 'Fönster & dörrar'], ['yta', 'Ytskikt'], ['inst', 'Installationer'], ['inred', 'Inredning']];
function byggUpp(meshes) {
  const box = S.wrap.querySelector('.bygg'); if (S.bygget) S.bygget.skip();
  const har = new Set(meshes.map(m => S.V.fasAv(m)));
  const faser = BFASER.filter(([k]) => har.has(k));
  box.className = 'bygg'; box.style.display = '';
  box.innerHTML = `<div class="rad"><b>Bygget startar</b><i></i><button type="button" class="hopp">Hoppa över</button></div><ol>${faser.map(([k, t]) => `<li data-f="${k}">${t}</li>`).join('')}</ol><div class="bar"><span></span></div>`;
  const rub = box.querySelector('b'), und = box.querySelector('i'), bar = box.querySelector('.bar span');
  S.wrap.classList.add('bygger'); const vs = vaningar();
  const p = S.V.construct(meshes, stIndex, 0, e => {
    bar.style.width = Math.round((e.andel || 0) * 100) + '%';
    if (e.fas) {
      rub.textContent = e.text; und.textContent = (e.fas === 'grund' || e.fas === 'stomme') && e.av > 1 ? (vs[e.vaning] ? vs[e.vaning].namn : 'Våning ' + (e.vaning + 1)) + ' · ' + (e.vaning + 1) + ' av ' + e.av : '';
      const i = faser.findIndex(([k]) => k === e.fas);
      box.querySelectorAll('li').forEach((li, j) => { li.className = j < i ? 'gjord' : j === i ? 'nu' : ''; });
    }
    if (e.klar) { rub.textContent = 'Huset är klart'; und.textContent = ''; box.querySelectorAll('li').forEach(li => { li.className = 'gjord'; }); }
  });
  S.bygget = p; box.querySelector('button').onclick = () => p.skip();
  return p.then(() => { if (S.bygget !== p) return; S.bygget = null; S.wrap.classList.remove('bygger'); setTimeout(() => { if (S.bygget) return; box.classList.add('ut'); setTimeout(() => { if (!S.bygget) box.style.display = 'none'; }, 480); }, 1400); });
}

function taBort(name, tyst) {
  const i = S.modeller.findIndex(m => m.name === name); if (i < 0) return; const m = S.modeller[i];
  S.V.root.remove(m.grp); m.grp.traverse(o => o.geometry && o.geometry.dispose()); try { m.grp.userData.api.CloseModel(m.grp.userData.model); } catch (e) { /* redan stängd */ }
  S.modeller.splice(i, 1); if (!S.modeller.length) S.V.origo = null;
  [...S.dolda].forEach(k => { if (k.startsWith(name + '#')) S.dolda.delete(k); }); if (S.iso) [...S.iso].forEach(k => { if (k.startsWith(name + '#')) S.iso.delete(k); });
  byggLegend(); fargLaddadeOm();
  if (!tyst) { S.V.clearHl(); valj(null); panel(); synlighet(); isobar(); S.V.render(); }
}

function vaningar() {
  // samma våning i flera filer slås ihop på namn (eller höjd när namnet saknas)
  const m = new Map();
  S.modeller.forEach(md => md.grp.userData.vaningar.forEach(v => { const k = String(v.namn).trim().toLowerCase(); if (!m.has(k)) m.set(k, { k, namn: v.namn, elev: v.elev, ids: new Set() }); m.get(k).ids.add(md.name + '#' + v.id); }));
  return [...m.values()].sort((a, b) => a.elev - b.elev);
}
function synlighet() {
  if (!S.V) return; const vs = S.vaning ? vaningar().find(v => v.k === S.vaning) : null;
  S.modeller.forEach(md => { md.grp.visible = md.on; md.grp.children.forEach(mesh => { const k = mesh.userData.kat; const st = mesh.userData.st; mesh.visible = S.kat[k] !== false && (!vs || !st || vs.ids.has(md.name + '#' + st)) && !mesh.userData.allHid; }); });
  S.V.render();
}

// ---------------------------------------------------------------- egenskaper för valt element
const DIMRE = /^(size|dimension|nominal ?diameter|nominaldiameter|nominal ?size|dn|diameter|outside ?diameter|outer ?diameter|storlek|connection ?size|ytterdiameter)$/i;
const LANGRE = /^(length|längd|length[_ ]?mm|total ?length|rörlängd)$/i;
const MATRE = /^(material|materialname|pipe ?material|rörmaterial|pipe ?series|pipeseries|rörserie)$/i;
const fmtV = v => typeof v === 'number' ? String(Math.round(v * 1000) / 1000).replace('.', ',') : String(v);
function valj(hit) {
  if (!S.V) return; S.V.clearHl(); const box = S.wrap.querySelector('.info');
  if (!hit || !hit.object.userData.grp) { S.val = null; box.style.display = 'none'; S.wrap.classList.remove('medinfo'); return; }
  const grp = hit.object.userData.grp; const eid = grp.userData.eidAt(hit); if (eid == null) return;
  const md = S.modeller.find(x => x.grp === grp);
  const g = grp.userData.geomOf(hit.object, eid); S.V.highlight(g, hit.object.matrixWorld);
  const i = grp.userData.info(eid); S.val = { md, eid, i };
  // utbredning ur elementets lådor (IFC x, y, z)
  const { THREE } = S.V; const b = new THREE.Box3(); grp.children.forEach(m => { const el = m.userData.el; if (!el) return; const bx = S.V.elBoxes(m); for (let k = 0; k < el.length; k++) if (el[k][0] === eid) { b.expandByPoint(new THREE.Vector3(bx[k * 6], bx[k * 6 + 1], bx[k * 6 + 2])); b.expandByPoint(new THREE.Vector3(bx[k * 6 + 3], bx[k * 6 + 4], bx[k * 6 + 5])); } });
  const ut = b.isEmpty() ? '' : (() => { const s = b.getSize(new THREE.Vector3()); return [s.x, s.z, s.y].map(v => nf(Math.round(v * 1000))).join(' × ') + ' mm'; })();
  const lk = md && md.keyOf && md.keyOf.get(eid); const le = lk && S.legend.get(lk);
  const rad = (k, v, html) => v ? `<tr><td>${k}</td><td>${html ? v : esc(v)}</td></tr>` : '';
  const rita = (p) => {
    const alla = p ? p.psets.flatMap(x => x.rows) : []; const hitta = re => { const r = alla.find(([k, v]) => re.test(String(k).trim()) && v !== '' && v != null); return r ? fmtV(r[1]) : ''; };
    const dim = hitta(DIMRE), lang = hitta(LANGRE), matr = (p && p.material) || hitta(MATRE);
    const langTxt = lang && !isNaN(parseFloat(lang.replace(',', '.'))) && parseFloat(lang.replace(',', '.')) > 20 ? nf(Math.round(parseFloat(lang.replace(',', '.')))) + ' mm' : lang;
    const sysRad = le ? `<span style="display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:6px;vertical-align:-1px;background:${le.farg}"></span>${esc(i.system || le.namn)}` : esc(i.system);
    box.innerHTML = `<button class="x" title="Stäng (Esc)">×</button>
      <div class="hd"><h4>${esc(i.namn || i.objekttyp || i.beskrivning || i.typ || 'Element')}</h4><div class="sub">${esc([i.typ, i.kat].filter(Boolean).join(' · '))}</div></div>
      <div class="bd"><table>${rad('System', sysRad, true)}${rad('Objekttyp', i.namn ? i.objekttyp : '')}${rad('Dimension', dim)}${rad('Material', matr)}${rad('Längd', langTxt)}${rad('Utbredning', ut)}${rad('Våning', i.vaning)}${rad('Beskrivning', i.beskrivning)}${rad('Märkning', i.tag)}${rad('Fil', grp.userData.name)}${rad('GUID', i.guid)}</table>
      ${p == null ? '<p class="mute" style="margin:8px 0 0">Läser egenskaper …</p>' : p.psets.length ? p.psets.map(x => `<details><summary>${esc(x.namn)} <span class="mute">(${x.rows.length})</span></summary><table>${x.rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(fmtV(v))}</td></tr>`).join('')}</table></details>`).join('') : '<p class="mute" style="margin:8px 0 0">Inga egenskapsuppsättningar i modellen.</p>'}</div>
      <div class="ft"><button class="pri" data-a="iso" title="Visa bara det här elementet (I)">${ik('zoom')} Isolera</button><button data-a="dolj" title="Dölj elementet (H)">${ik('dolj')} Dölj</button>${le ? `<button data-a="sys" title="Visa bara systemet ${esc(le.sys)}">${ik('iso')} System</button>` : ''}<button data-a="alla" title="Visa alla element igen">${ik('visa')} Visa alla</button>${S.ga ? '' : `<button data-a="ga" title="Gå in i modellen här, i ögonhöjd (G)">${ik('ga')} Gå hit</button>`}</div>`;
    box.style.display = 'flex'; S.wrap.classList.add('medinfo');
    box.querySelector('.x').onclick = () => valj(null);
    box.querySelector('.ft').onclick = e => { const a = e.target.closest('[data-a]'); if (!a) return; const k = nyck(md, eid);
      if (a.dataset.a === 'iso') isolera([k], i.namn || i.objekttyp || i.typ, true);
      if (a.dataset.a === 'dolj') { S.dolda.add(k); valj(null); doljning(); }
      if (a.dataset.a === 'sys') legendIsolera(lk.split('|').slice(0, 2).join('|') + '|*');
      if (a.dataset.a === 'alla') visaAlla();
      if (a.dataset.a === 'ga') { const p = hit.point.clone(); const d = S.V.cam.position.clone().sub(p).setY(0).normalize().multiplyScalar(.8); valj(null); galage(true, p.add(d)); } };
  };
  rita(null);
  setTimeout(() => { if (!S.val || S.val.eid !== eid) return; let p = null; try { p = grp.userData.props(eid); } catch (e) { p = { psets: [], material: '' }; } if (S.val && S.val.eid === eid) rita(p); }, 30);
}
// k är en legendnyckel (fam|system|del) eller ett helt system (fam|system|*)
function legendIsolera(k) {
  if (!k) return; if (S.iso && S.isoKey === k) { visaAlla(); return; }
  const hel = k.endsWith('|*'); const pre = hel ? k.slice(0, -1) : null;
  const keys = []; S.modeller.forEach(md => md.keyOf && md.keyOf.forEach((kk, eid) => { if (hel ? kk.startsWith(pre) : kk === k) keys.push(nyck(md, eid)); }));
  const e = S.legend.get(k); isolera(keys, hel ? k.split('|')[1] : e ? e.namn : '', true); S.isoKey = k; panel();
}

// ett system per rad (alla delar), och dess delar (fram/retur, KV/VV/VVC) som små val under
function legSystem(rader) {
  const sys = new Map(); rader.forEach(e => { const k = e.fam + '|' + e.sys; if (!sys.has(k)) sys.set(k, []); sys.get(k).push(e); });
  return [...sys.entries()].map(([k, es]) => {
    const n = es.reduce((a, e) => a + e.n, 0); const bas = es.find(e => !e.del) || es[0]; const delar = es.filter(e => e.del); const hk = k + '|*'; const on = S.iso && S.isoKey;
    return `<div class="chip ${on === hk ? 'iso' : ''}" data-lk="${esc(hk)}" title="Visa bara ${esc(bas.sys)}"><span class="dot" style="background:${bas.farg}"></span><span class="lbl">${esc(bas.sys)}</span><span class="n">${nf(n)}</span></div>`
      + (delar.length ? `<div class="delar">${delar.map(e => `<span class="del ${on === e.k ? 'iso' : ''}" data-lk="${esc(e.k)}" title="Visa bara ${esc(e.namn)}"><span class="dot" style="background:${e.farg}"></span>${esc(e.del)} <span class="n">${nf(e.n)}</span></span>`).join('')}</div>` : '');
  }).join('');
}
// ---------------------------------------------------------------- panelen till vänster
const STANGDA = (() => { try { return new Set(JSON.parse(localStorage.getItem('i3-stangda') || '[]')); } catch (_) { return new Set(); } })();
let PANEL_OPPEN = (() => { try { return localStorage.getItem('i3-panel') !== 'stangd'; } catch (_) { return true; } })();
/** Öppna eller stäng hela filterpanelen. Stängd ger modellen hela ytan; knappen "Filter" öppnar den igen. */
function panelOppen(on) {
  PANEL_OPPEN = on;
  try { localStorage.setItem('i3-panel', on ? 'oppen' : 'stangd'); } catch (_) {}
  if (S.wrap) S.wrap.classList.toggle('panstangd', !on);
}
function panel() {
  const P = S.wrap && S.wrap.querySelector('.pan'); if (!P) return;
  const kat = {}; S.modeller.forEach(md => md.grp.children.forEach(m => { kat[m.userData.kat] = (kat[m.userData.kat] || 0) + m.userData.el.length; }));
  const vs = vaningar(); const st = S.modeller.reduce((a, m) => { a.e += m.grp.userData.stats.element; a.t += m.grp.userData.stats.trianglar; return a; }, { e: 0, t: 0 });
  const leg = [...S.legend.values()];
  const fams = FAMORD.filter(f => leg.some(e => e.fam === f));
  P.innerHTML = `<h5>Modeller</h5>${S.modeller.map(m => `<div class="chip ${m.on ? '' : 'av'}" data-m="${esc(m.name)}"><span class="dot" style="background:${DISC_FARG[m.grp.userData.disciplin] || '#999'}"></span><span class="lbl">${esc(m.name)}</span><span class="n" data-rm="${esc(m.name)}" title="Ta bort">×</span></div>`).join('')}
    <div class="small mute" style="margin:4px 6px 0">${nf(st.e)} element · ${nf(Math.round(st.t / 1000))} tusen trianglar</div>
    ${vs.length ? `<h5>Våningar</h5><div class="chip ${S.vaning ? '' : 'on'}" data-v="">Alla våningar</div>${vs.map(v => `<div class="chip ${S.vaning === v.k ? 'on' : ''}" data-v="${esc(v.k)}">${esc(v.namn)}</div>`).join('')}` : ''}
    <h5>Visa</h5>${KATORD.filter(k => kat[k]).map(k => `<div class="chip ${S.kat[k] === false ? 'av' : ''}" data-k="${esc(k)}"><span class="dot" style="background:${KFARG[k]}"></span><span class="lbl">${esc(k)}</span><span class="n">${nf(kat[k])}</span></div>`).join('')}
    ${leg.length ? `<h5>System${S.iso ? '<button class="a" data-alla>Visa alla</button>' : ''}</h5>
      <div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:4px"><button data-farg="material" class="${S.farg === 'material' ? 'on' : ''}" title="Verkliga material: koppar, stål, PP, betong">Material</button><button data-farg="system" class="${S.farg === 'system' ? 'on' : ''}" title="Färg per system enligt VVS-praxis">Systemfärg</button></div>
      ${fams.map(f => `<div class="fam">${esc(FAMNAMN[f])}</div>${legSystem(leg.filter(e => e.fam === f))}`).join('')}` : ''}
    <h5>Snitt i höjdled</h5><input type="range" id="i3snitt" min="0" max="1000" value="${S.snitt == null ? 1000 : S.snitt}"><div class="small mute" id="i3snittv" style="margin-top:2px">${S.snitt == null ? 'Hela modellen' : ''}</div>
    <h5>Vy</h5><div class="seg"><button data-vy="iso">3D</button><button data-vy="top">Plan</button><button data-vy="front">Fasad</button><button data-vy="side">Gavel</button></div>
    <h5>Animera</h5><div class="seg" style="grid-template-columns:repeat(3,1fr)"><button data-an="bygg" title="Se byggnaden växa fram">Bygg upp</button><button data-an="spräng" class="${S.sprang ? 'on' : ''}" title="Dra isär våningarna">Spräng</button><button data-an="snurra" class="${S.snurra ? 'on' : ''}" title="Låt modellen rotera långsamt">Snurra</button></div>
    <h5>Bild</h5><label class="chip" style="cursor:pointer"><input type="checkbox" id="i3foto" ${S.foto ? 'checked' : ''}> Fotoläge (skuggning i hörn)</label>`;
  // varje rubrik blir en sektion som går att fälla ihop; vilka som är ihopfällda minns webbläsaren
  P.innerHTML = '<div class="panhuvud"><b>Filter</b><button class="pantog" data-pantog title="Stäng filtret (P)">‹ Stäng</button></div>' +
    P.innerHTML.split('<h5>').map((del, i) => {
      if (!i) return del;
      const namn = del.slice(0, del.indexOf('<')).trim();
      return `<section class="sek ${STANGDA.has(namn) ? 'shut' : ''}" data-sek="${esc(namn)}"><h5 data-sekh>` + del.replace('</h5>', '<span class="pil">▾</span></h5><div class="sekin">') + '</div></section>';
    }).join('');
  P.onclick = e => {
    if (e.target.closest('[data-pantog]')) { panelOppen(false); return; }
    const sh = e.target.closest('[data-sekh]');
    if (sh && !e.target.closest('[data-alla]')) {
      const sek = sh.parentElement, namn = sek.dataset.sek;
      sek.classList.toggle('shut'); if (sek.classList.contains('shut')) STANGDA.add(namn); else STANGDA.delete(namn);
      try { localStorage.setItem('i3-stangda', JSON.stringify([...STANGDA])); } catch (_) {}
      return;
    }
    const rm = e.target.closest('[data-rm]'); if (rm) { e.stopPropagation(); taBort(rm.dataset.rm); if (!S.modeller.length) APP.route(); return; }
    const c = e.target.closest('[data-m]'); if (c) { const m = S.modeller.find(x => x.name === c.dataset.m); m.on = !m.on; panel(); synlighet(); return; }
    const v = e.target.closest('[data-v]'); if (v) { S.vaning = v.dataset.v || null; valj(null); panel(); synlighet(); S.V.fit('iso'); return; }
    const k = e.target.closest('[data-k]'); if (k) { S.kat[k.dataset.k] = S.kat[k.dataset.k] === false; panel(); synlighet(); return; }
    const lk = e.target.closest('[data-lk]'); if (lk) { legendIsolera(lk.dataset.lk); return; }
    if (e.target.closest('[data-alla]')) { visaAlla(); return; }
    const fb = e.target.closest('[data-farg]'); if (fb) { S.farg = fb.dataset.farg; utseende(); panel(); verktyg(); return; }
    const b = e.target.closest('[data-vy]'); if (b) S.V.fit(b.dataset.vy);
    const an = e.target.closest('[data-an]'); if (an) animera(an.dataset.an);
  };
  const r = P.querySelector('#i3snitt'); r.oninput = () => { const b = S.V.bounds(); const v = +r.value; if (v >= 1000) { S.snitt = null; S.V.setClip('y', null); P.querySelector('#i3snittv').textContent = 'Hela modellen'; return; } S.snitt = v; const y = b.min.y + (b.max.y - b.min.y) * v / 1000; S.V.setClip('y', y); P.querySelector('#i3snittv').textContent = 'Snitt på ' + (y - b.min.y).toFixed(2).replace('.', ',') + ' m över lägsta punkt'; };
  P.querySelector('#i3foto').onchange = e => { S.foto = e.target.checked; S.V.setFoto(S.foto); };
}
function animera(vad) {
  const alla = S.modeller.filter(m => m.on).flatMap(m => m.grp.children);
  if (vad === 'bygg') { if (S.sprang) { S.sprang = false; panel(); S.V.explode(alla, stIndex, vaningar().map((v, i) => i), false); } byggUpp(alla.filter(m => m.visible)); }
  if (vad === 'spräng') { S.sprang = !S.sprang; panel(); S.V.explode(alla, stIndex, vaningar().map((v, i) => i), S.sprang); }
  if (vad === 'snurra') { S.snurra = !S.snurra; S.V.spin(S.snurra); S.V.onSpin = on => { S.snurra = on; panel(); }; panel(); }
}
const KFARG = { 'Väggar': '#ebe7e0', 'Bjälklag': '#b4b1ab', 'Stomme': '#9aa0a6', 'Fönster & dörrar': '#a9c7d6', 'Ytskikt': '#f2f2ee', 'Inredning': '#a47a52', 'Rör': '#c47e52', 'Ventilation': '#c8ccd0', 'Värme & kyla': '#f4f4f2', 'Sanitet & don': '#ffffff', 'El': '#c9b45e', 'Upphängning': '#c3c7cb', 'Övrigt': '#cfcac2' };

// ---------------------------------------------------------------- verktygsraden och tipsraden
function verktyg() {
  const tb = S.wrap && S.wrap.querySelector('.tb'); if (!tb) return; const M = S.V && S.V.meas;
  const b = (id, ikon, txt, tips, on, kbd) => `<button id="${id}" class="${on ? 'on' : ''}" title="${esc(tips)}">${ik(ikon)}${txt}${kbd ? `<kbd>${kbd}</kbd>` : ''}</button>`;
  tb.innerHTML = `<div class="grp">${b('i3ga', 'ga', S.ga ? 'Lämna' : 'Gå in', 'Gå in i byggnaden: titta med musen, gå med W/A/S/D, byt våning med Q/E (G)', S.ga, 'G')}</div><div class="grp">${b('i3mat', 'mat', 'Mät', 'Mät avstånd mellan två punkter. Fångar hörn och mittpunkter (M)', S.mat, 'M')}${M && M.list.length ? b('i3rensa', 'rensa', 'Rensa mått', 'Ta bort alla mått', false) : ''}</div>
    <div class="grp">${b('i3x', 'rontgen', 'Röntgen', 'Byggdelar genomskinliga, installationer hela (X)', S.xray, 'X')}${b('i3k', 'kanter', 'Kanter', 'Visa kantlinjer (K)', S.kanter, 'K')}${b('i3sys', 'farg', 'Systemfärg', 'Färg per system i stället för material (S)', S.farg === 'system', 'S')}</div>
    <div class="grp">${b('i3add', 'lagg', 'IFC', 'Lägg till fler IFC-filer, t.ex. VS, V och K', false)}${b('i3shot', 'bild', 'Bild', 'Spara bilden som PNG', false)}${b('i3dela', 'dela', 'Till kunden', 'Visa byggnaden i kundportalen: kunden ser den i 3D i projektet och när offerten öppnas. Det som är dolt nu följer inte med.', false)}${b('i3full', 'full', '', 'Helskärm', false)}</div>`;
  const inp = S.wrap.querySelector('#i3fil');
  tb.querySelector('#i3ga').onclick = () => galage(!S.ga);
  tb.querySelector('#i3mat').onclick = () => matlage(!S.mat);
  const r = tb.querySelector('#i3rensa'); if (r) r.onclick = () => S.V.measClear(true);
  tb.querySelector('#i3x').onclick = () => { S.xray = !S.xray; utseende(); verktyg(); };
  tb.querySelector('#i3k').onclick = () => kanter(!S.kanter);
  tb.querySelector('#i3sys').onclick = () => { S.farg = S.farg === 'system' ? 'material' : 'system'; utseende(); panel(); verktyg(); };
  tb.querySelector('#i3add').onclick = () => inp.click();
  tb.querySelector('#i3shot').onclick = () => S.V && S.V.shot((S.modeller[0] && S.modeller[0].name.replace(/\.ifc$/i, '')) || 'modell');
  tb.querySelector('#i3dela').onclick = () => tillKunden();
  tb.querySelector('#i3full').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else S.wrap.requestFullscreen && S.wrap.requestFullscreen(); };
}
// ---------------------------------------------------------------- till kundportalen
// Det som syns i vyn just nu skrivs som en GLB och läggs upp på ett projekt i kundportalen. Dolda kategorier,
// dolda element och isolering följer, så säljaren bestämmer vad kunden ser. Materialet är modellens eget,
// inte röntgen eller systemfärg.
function natForKunden() {
  const ut = []; const THREE = S.V.THREE; const nm = new THREE.Matrix3(); const v = new THREE.Vector3();
  S.modeller.forEach(md => {
    if (!md.on || !md.grp.visible) return;
    md.grp.updateMatrixWorld(true);
    md.grp.children.forEach(m => {
      if (!m.isMesh || !m.visible || m.userData.allHid || !m.geometry || !m.geometry.index) return;
      const g = m.geometry, P = g.attributes.position, N = g.attributes.normal;
      const pos = new Float32Array(P.count * 3), nor = N ? new Float32Array(P.count * 3) : null;
      nm.getNormalMatrix(m.matrixWorld);
      for (let i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld); pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
        if (nor) { v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor[i * 3] = v.x; nor[i * 3 + 1] = v.y; nor[i * 3 + 2] = v.z; }
      }
      const k = m.userData.mat || ''; const mat = k.startsWith('c') ? S.V.mats.color(+k.slice(1)) : S.V.mats(k);
      const c = mat.color || new THREE.Color(0xcccccc);
      ut.push({ pos, nor, idx: g.index.array, mat: { name: k || 'material', color: [c.r, c.g, c.b], opacity: mat.transparent ? (mat.opacity ?? 1) : 1, roughness: mat.roughness ?? .8, metalness: mat.metalness ?? 0 } });
    });
  });
  return ut;
}
async function tillKunden() {
  if (!S.V || !S.modeller.length) { APP.toast('Ladda en IFC-modell först.'); return; }
  if (!window.GLBEXPORT) { APP.toast('Exporten kunde inte läsas in. Ladda om sidan.'); return; }
  let lista;
  try { lista = (await APP.crm('GET', '/projects', null, '/api/kundportal')).projekt || []; }
  catch (e) { APP.toast(e.message); return; }
  if (!lista.length) { APP.toast('Dela först ett projekt med kunden under Kundportal, så kan modellen läggas där.'); return; }
  const svar = await APP.form('Visa byggnaden för kunden', [
    { k: 'kp', l: 'Projekt i kundportalen', t: 'select', req: true, opt: lista.map(p => [p.id, p.kund + ' · ' + p.title + (p.modell ? ' (har redan en modell)' : '')]) },
  ], { spara: 'Lägg upp', text: 'Det som syns i vyn nu blir kundens 3D-modell, i verkliga material. Dölj eller isolera först det som inte ska med. En tidigare modell på projektet ersätts.' });
  if (!svar) return;
  const ovl = S.wrap.querySelector('.ovl'); ovl.style.display = 'flex'; ovl.querySelector('.t').textContent = 'Skriver modellen …';
  try {
    await new Promise(r => setTimeout(r, 30));
    const namn = (S.modeller.filter(m => m.on).map(m => m.name.replace(/\.ifc$/i, '')).join(' + ') || 'modell').slice(0, 120);
    const r = GLBEXPORT.write(natForKunden(), { name: namn, extras: { kalla: S.modeller.filter(m => m.on).map(m => m.name) } });
    if (!r.trianglar) throw new Error('Inget syns i vyn – visa något först.');
    if (r.bytes.length > 150 * 1024 * 1024) throw new Error('Modellen blir ' + Math.round(r.bytes.length / 1048576) + ' MB. Dölj delar som kunden inte behöver, t.ex. installationer eller inredning, och försök igen.');
    ovl.querySelector('.t').textContent = 'Laddar upp ' + Math.max(1, Math.round(r.bytes.length / 1048576)) + ' MB …';
    const fd = new FormData(); fd.append('file', new Blob([r.bytes], { type: 'model/gltf-binary' }), namn + '.glb');
    const res = await fetch('/api/kundportal/projects/' + encodeURIComponent(svar.kp) + '/modell', { method: 'POST', headers: APP.token ? { Authorization: 'Bearer ' + APP.token } : {}, body: fd });
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(typeof j.detail === 'string' ? j.detail : 'Uppladdningen gick inte (' + res.status + ').'); }
    const p = lista.find(x => x.id === svar.kp);
    APP.toast('Klart: ' + p.kund + ' ser nu byggnaden i 3D (' + nf(r.trianglar) + ' trianglar).', 5200);
  } catch (e) { APP.toast(e.message, 6000); }
  finally { ovl.style.display = 'none'; }
}
function matlage(on) { if (on && S.ga) galage(false); S.mat = on; if (S.V) S.V.measure(on); if (on) valj(null); verktyg(); tipsrad(); }
// Gå in i modellen: förstapersonsvy i ögonhöjd. Dubbelklick på golvet går dit, Q/E byter våning, Esc lämnar.
function galage(on, at) {
  if (!S.V || !S.V.walk) return;
  if (on && S.mat) matlage(false);
  S.ga = S.V.walk(!!on, at); S.wrap.classList.toggle('ga', S.ga);
  if (S.ga && PANEL_OPPEN && S.wrap.clientWidth < 1100) panelOppen(false);
  verktyg(); tipsrad();
}
function tipsrad() {
  const h = S.wrap && S.wrap.querySelector('.hint'); if (!h) return; const M = S.V && S.V.meas;
  if (S.ga) {
    h.className = 'hint ga';
    h.innerHTML = '<b>Inne i modellen</b><span>Dra för att titta · W/A/S/D eller pilarna går · Shift springer · Q/E byter våning · dubbelklick går dit · Esc lämnar</span><button data-gx>Lämna</button>';
    h.querySelector('[data-gx]').onclick = () => galage(false);
    return;
  }
  if (S.mat && M) {
    const sista = M.list[M.list.length - 1];
    h.className = 'hint mat';
    h.innerHTML = `<b>Mät</b><span>${M.a ? 'Klicka den andra punkten' : 'Klicka den första punkten'} · fångar hörn och mittpunkter · Esc avbryter</span>${sista ? `<span>Senaste: <b>${nf(Math.round(sista.userData.len * 1000))} mm</b></span>` : ''}${M.list.length ? '<button data-r>Rensa mått</button>' : ''}<button data-s>Klar</button>`;
    const r = h.querySelector('[data-r]'); if (r) r.onclick = () => S.V.measClear(true); h.querySelector('[data-s]').onclick = () => matlage(false);
    return;
  }
  h.className = 'hint';
  h.innerHTML = '<span>Dra för att rotera · höger knapp för att panorera · scrolla för att zooma · klicka på ett element · kuben byter vy</span>';
}
function tangent(e) {
  if (!S.wrap || !S.wrap.isConnected || !S.V) return; const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return; const k = e.key;
  if (k === 'Escape') {
    if (S.bygget) { S.bygget.skip(); return; }
    if (S.ga) galage(false);
    else if (S.mat) { if (S.V.meas.a) S.V.measClear(false); else if (S.V.meas.list.length) S.V.measClear(true); else matlage(false); }
    else if (S.val) valj(null); else if (S.iso || S.dolda.size) visaAlla(); else return;
    e.preventDefault(); return;
  }
  const l = k.toLowerCase();
  if (l === 'g') galage(!S.ga);
  else if (S.ga && 'wasdqe'.includes(l)) return;
  else if (l === 'm') matlage(!S.mat);
  else if (l === 'x') { S.xray = !S.xray; utseende(); verktyg(); }
  else if (l === 'k') kanter(!S.kanter);
  else if (l === 's') { S.farg = S.farg === 'system' ? 'material' : 'system'; utseende(); panel(); verktyg(); }
  else if (l === 'f') { if (S.ga) galage(false); S.V.fit('iso'); }
  else if (l === 'p') panelOppen(!PANEL_OPPEN);
  else if (l === 'h' && S.val) { S.dolda.add(nyck(S.val.md, S.val.eid)); valj(null); doljning(); }
  else if (l === 'i' && S.val) isolera([nyck(S.val.md, S.val.eid)], S.val.i.namn || S.val.i.objekttyp, true);
  else return;
  e.preventDefault();
}

function bygg(el) {
  css();
  const w = document.createElement('div'); w.className = 'i3';
  w.innerHTML = `<div class="vp"></div><div class="pan"></div><button class="panopen" data-panopen title="Öppna filtret (P)">☰ Filter</button>
    <div class="tb"></div><div class="isobar"></div>
    <div class="info" style="display:none"></div>
    <div class="hint"></div>
    <div class="bygg" style="display:none"></div>
    <div class="ovl" style="display:none"><div class="spin"></div><div class="t">Läser …</div></div>
    <input type="file" id="i3fil" accept=".ifc,.zip" multiple hidden>`;
  S.wrap = w;
  w.classList.toggle('panstangd', !PANEL_OPPEN);
  w.querySelector('[data-panopen]').onclick = () => panelOppen(true);
  const inp = w.querySelector('#i3fil'); inp.onchange = () => { if (inp.files.length) laddaFiler([...inp.files], el); inp.value = ''; };
  w.addEventListener('dragover', e => { e.preventDefault(); }); w.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) laddaFiler([...e.dataTransfer.files], el); });
  if (!S.tangent) { S.tangent = true; document.addEventListener('keydown', tangent); }
  verktyg(); tipsrad();
}

async function exempel(el) {
  const namn = ['Exempelhus-A.ifc', 'Exempelhus-VS.ifc']; const lista = [];
  for (const n of namn) { const r = await fetch('exempel/' + n); if (!r.ok) { APP.toast('Exemplet kunde inte hämtas.'); return; } lista.push({ name: n, bytes: new Uint8Array(await r.arrayBuffer()) }); }
  bygg(el); el.appendChild(S.wrap); await laddaBytes(lista, el, { exempel: true });
  // guidens demo öppnar exemplet direkt i gångläget: #ifc3d?exempel=i3ex&ga=1
  const hp = APP.hashParams ? APP.hashParams() : new URLSearchParams();
  if (hp.get('ga') === '1') setTimeout(() => galage(true), 1400);
}

APP.mods.ifc3d = {
  title: '3D-modell',
  render(el) {
    css();
    if (S.wrap && S.modeller.length) { el.innerHTML = `<h1 style="margin-bottom:12px">3D-modell</h1>`; el.appendChild(S.wrap); S.V && S.V.render(); return; }
    el.innerHTML = `<h1>3D-modell</h1>
    <div class="i3tom"><div class="kort">
      <div class="small mute" style="letter-spacing:.12em;text-transform:uppercase">IFC till 3D</div>
      <h2>Ladda upp IFC-ritningen och se byggnaden som den blir</h2>
      <p class="mute">Arkitekt, konstruktion, VS och ventilation läses ihop till en modell med verkliga material: betong, puts, glas, koppar, galvat stål och PP. Navigera med kuben, mät mellan hörn, färga per system, se igenom byggdelarna med röntgen och klicka på ett element för dess egenskaper.</p>
      <div class="dz" id="i3dz"></div>
      <button id="i3ex">Visa exempelhuset</button>
      <p class="small mute" style="margin-top:14px">Filerna läses i webbläsaren och skickas inte till någon server. En zip med flera IFC-filer går också bra.</p>
    </div></div>`;
    APP.dropzone(el.querySelector('#i3dz'), '.ifc,.zip', async files => { el.innerHTML = '<h1 style="margin-bottom:12px">3D-modell</h1>'; bygg(el); el.appendChild(S.wrap); await laddaFiler(files, el); });
    el.querySelector('#i3ex').onclick = () => { el.innerHTML = '<h1 style="margin-bottom:12px">3D-modell</h1>'; exempel(el); };
  },
};
APP.ifc3d = S;
})();
