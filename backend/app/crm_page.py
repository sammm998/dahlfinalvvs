"""CRM Fas 1: kundsidan `/o/{token}` (HTML med interaktiv 3D), offert-PDF ur kundsnapshot och publik kommentar.

PDF:en och sidan byggs enbart från `snapshot_json`. Interna fält når aldrig dem, och testerna kontrollerar det.
"""
from __future__ import annotations

import html
import json

import fitz  # PyMuPDF
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_models import CrmDeal, CrmOfferVersion
from .db import User, _now, get_db

page = APIRouter()


def _sek(n) -> str:
    return f"{int(n):,}".replace(",", " ") + " kr"


def offer_pdf_bytes(snapshot: dict) -> bytes:
    """A4-offert ur snapshot. Bara kundsäkra fält; inköp och marginal finns inte i indata."""
    doc = fitz.open()
    page_ = doc.new_page(width=595, height=842)
    y = 60
    page_.insert_text((50, y), "Offert", fontsize=22, fontname="helv")
    y += 34
    for label, key in (("Titel", "titel"), ("Kund", "kund"), ("Projekt", "projekt"), ("Giltig till", "giltig_till")):
        page_.insert_text((50, y), f"{label}: {snapshot.get(key, '')}", fontsize=11, fontname="helv")
        y += 16
    y += 16
    page_.insert_text((50, y), "Nr  Beskrivning                          Antal  Enhet        Pris", fontsize=10, fontname="helv")
    y += 6
    page_.draw_line((50, y), (545, y))
    y += 14
    for r in snapshot.get("rader", []):
        desc = str(r.get("beskrivning", ""))[:38]
        line = f"{r.get('post', ''):<4}{desc:<38}{r.get('antal', ''):<7}{r.get('enhet', ''):<13}{_sek(r.get('pris_sek', 0))}"
        page_.insert_text((50, y), line, fontsize=9.5, fontname="helv")
        y += 15
    y += 10
    page_.draw_line((50, y), (545, y))
    y += 18
    for label, key in (("Summa exkl. moms", "total_sek"), ("Moms 25 %", "moms_sek"), ("Totalt inkl. moms", "totalt_inkl_moms_sek")):
        page_.insert_text((330, y), f"{label}: {_sek(snapshot.get(key, 0))}", fontsize=11, fontname="helv")
        y += 16
    if snapshot.get("villkor"):
        y += 14
        page_.insert_text((50, y), "Villkor", fontsize=11, fontname="helv")
        y += 14
        for chunk in _wrap(snapshot["villkor"], 95):
            page_.insert_text((50, y), chunk, fontsize=9.5, fontname="helv")
            y += 13
    out = doc.tobytes()
    doc.close()
    return out


def _wrap(text: str, width: int) -> list[str]:
    words, lines, cur = text.split(), [], ""
    for w in words:
        if len(cur) + len(w) + 1 > width:
            lines.append(cur)
            cur = w
        else:
            cur = (cur + " " + w).strip()
    if cur:
        lines.append(cur)
    return lines


PAGE = """<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offert __TITEL__</title>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"}}</script>
<style>
 :root{color-scheme:dark}
 *{box-sizing:border-box}
 body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#000;color:#f2f4f6;line-height:1.5;-webkit-font-smoothing:antialiased}
 header{padding:22px 24px;background:#000;border-bottom:1px solid #161616;display:flex;flex-wrap:wrap;gap:6px 18px;align-items:baseline}
 header h1{margin:0;font-size:clamp(24px,3.4vw,38px);letter-spacing:-.035em;line-height:1;font-weight:800;flex:1 1 auto} header .meta{color:#8b9298;font-size:11px;text-transform:uppercase;letter-spacing:.16em;font-weight:700}
 .banner{display:none;margin:12px auto 0;max-width:960px;padding:11px 16px;border-radius:999px;background:#17130a;border:1px solid #3a2f0b;color:#ffd400;font-size:13.5px}
 #scene{width:100%;height:60vh;min-height:300px;position:relative;background:#000}
 #scene::before{content:"";position:absolute;inset:0;pointer-events:none;z-index:1;background-image:linear-gradient(rgba(90,140,200,.10) 1px,transparent 1px),linear-gradient(90deg,rgba(90,140,200,.10) 1px,transparent 1px);background-size:56px 56px;mask-image:radial-gradient(ellipse at 50% 50%,#000 25%,transparent 80%)}
 #scene canvas{display:block;width:100%;height:100%}
 #sceneMsg{position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;color:#8b9298;font-size:11px;text-transform:uppercase;letter-spacing:.16em;pointer-events:none;text-align:center;padding:12px}
 .tools{position:absolute;right:10px;top:10px;display:flex;gap:6px;flex-wrap:wrap}
 .tools button{background:rgba(0,0,0,.6);border:1px solid #2a2a2a;color:#f2f4f6;border-radius:999px;padding:7px 14px;font-size:11px;text-transform:uppercase;letter-spacing:.1em;backdrop-filter:blur(6px)}
 main{max-width:960px;margin:0 auto;padding:16px}
 .card{background:#0a0a0a;border:1px solid #1c1c1c;border-radius:14px;padding:20px;margin-top:18px}
 .card h2{margin:0 0 12px;font-size:11px;color:#8b9298;font-weight:700;letter-spacing:.16em;text-transform:uppercase}
 table{width:100%;border-collapse:collapse}
 th,td{padding:10px 12px;text-align:left;border-bottom:1px solid #161616;font-size:13.5px}
 th{color:#8b9298;font-weight:700;font-size:10.5px;text-transform:uppercase;letter-spacing:.12em} td.r,th.r{text-align:right;white-space:nowrap}
 tr.grp td{background:#0c0c0c;color:#ffd400;font-weight:700;font-size:10.5px;text-transform:uppercase;letter-spacing:.14em}
 tr.line{cursor:pointer} tr.line:hover td{background:#0f0f0f} tr.line.sel td{background:rgba(0,174,239,.12);box-shadow:inset 2px 0 0 #00AEEF}
 .sum{display:flex;flex-wrap:wrap;gap:8px 22px;align-items:baseline;margin-top:10px}
 .sum .big{font-size:22px;font-weight:700}
 label.posRad{display:flex;gap:10px;align-items:flex-start;padding:9px 0;border-bottom:1px solid #1e3a52}
.posRad.alt{padding-left:26px;border-bottom-style:dotted}
.posRad input{width:18px;height:18px;margin-top:2px;accent-color:#5bb8ff;cursor:pointer}
.posRad .pt{flex:1}
.posRad .pp{white-space:nowrap;font-variant-numeric:tabular-nums}
.posRad .pm{display:block;font-size:.8rem;opacity:.7}
.posSum{display:flex;justify-content:space-between;padding-top:12px;font-size:1.05rem}
.posSum b{font-variant-numeric:tabular-nums}
.opt{display:flex;gap:10px;align-items:center;padding:6px 0;font-size:14px;cursor:pointer}
 .btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
 button.p{background:#fff;color:#000;border:0;border-radius:999px;padding:13px 26px;font-size:15px;font-weight:600;cursor:pointer}
 button.s{background:transparent;color:#f2f4f6;border:1px solid #2a2a2a;border-radius:999px;padding:13px 26px;font-size:15px;font-weight:600;cursor:pointer}
 button:disabled{opacity:.5;cursor:default}
 input[type=text],input[type=email],textarea{width:100%;background:#070707;color:#f2f4f6;border:1px solid #1f1f1f;border-radius:999px;padding:11px 16px;font:inherit} textarea{border-radius:14px}
 textarea{min-height:70px}
 .field{margin-top:10px}
 .field label{display:block;font-size:12px;color:#8ea8c2;margin-bottom:4px}
 .thread{margin-top:8px} .msgc{border-left:3px solid #1d3550;padding:6px 10px;margin:8px 0} .msgc.u{border-color:#1f6feb}
 .msgc .who{font-size:12px;color:#8ea8c2} .msgc .body{font-size:14px;white-space:pre-wrap}
 .msgc .reply{margin-left:14px}
 .msg{margin-top:10px;font-size:14px;color:#8fd3a6} .err{color:#ff8a8a}
 .pdf a{color:#8ea8c2}
 footer{max-width:960px;margin:0 auto;padding:12px 16px 28px;color:#6f8aa6;font-size:12px}
 .gone{padding:24px;text-align:center;color:#ffd98a}
 @media print{ #scene,.tools,.btns,.card.act,footer.no-print{display:none!important} body{background:#fff;color:#000} .card{background:#fff;border:1px solid #ccc} th{color:#000} }
</style></head>
<body>
<header><h1 id="titel">Offert __TITEL__</h1><div class="meta" id="meta"></div></header>
<div class="banner" id="banner"></div>
<div id="scene"><div id="sceneMsg">Laddar 3D-modellen…</div><div class="tools">
 <button id="tRot" type="button">Pausa rotation</button><button id="tReset" type="button">Återställ vy</button><button id="tFull" type="button">Helskärm</button></div></div>
<main>
 <div class="card"><h2>Sammanfattning</h2>
  <div class="sum"><div><div class="meta">Totalt exkl. moms</div><div class="big" id="tot0"></div></div>
   <div><div class="meta">Moms 25 %</div><div id="moms"></div></div>
   <div><div class="meta">Totalt inkl. moms</div><div id="tot1"></div></div></div>
  <div class="meta" id="giltig" style="margin-top:8px"></div>
  <div class="btns no-print"><a class="s" href="#" id="pdf" style="text-decoration:none;display:inline-block">Ladda ner PDF</a><a class="s" href="#" id="xlsx" style="text-decoration:none;display:inline-block">Ladda ner Excel</a><button class="s" type="button" onclick="window.print()">Skriv ut</button></div>
 </div>
 <div class="card"><h2>Offertrader</h2>
  <table><thead><tr><th>Nr</th><th>Beskrivning</th><th class="r">Antal</th><th>Enhet</th><th class="r">Pris</th></tr></thead><tbody id="rows"></tbody></table>
  <p class="meta" style="margin:8px 0 0">Klicka på en rad för att markera den i 3D-modellen.</p></div>
 <div class="card" id="posCard" style="display:none"><h2>Välj vad du vill ha</h2>
  <p class="sub">Kryssa i de positioner som ska ingå. Finns det alternativ till en position väljer du
  antingen det föreskrivna eller ett av alternativen.</p>
  <div id="posLista"></div>
  <div class="posSum"><span>Valt</span><b id="posSum">0 kr</b></div></div>
 <div class="card" id="optCard"><h2>Optioner</h2><div id="opts"></div></div>
 <div class="card"><h2>Villkor och gränsdragning</h2><div id="villkor" style="white-space:pre-wrap;font-size:14px"></div></div>
 <div class="card act" id="act"><h2>Ditt beslut</h2>
  <div id="decide">
   <div class="field"><label>Namn</label><input type="text" id="fNamn" autocomplete="name"></div>
   <div class="field"><label>Titel</label><input type="text" id="fTitel" autocomplete="organization-title"></div>
   <div class="field"><label>E-post</label><input type="email" id="fEmail" autocomplete="email"></div>
   <label class="opt" style="margin-top:10px"><input type="checkbox" id="fVillkor"> Jag godkänner villkoren i offerten</label>
   <div class="btns"><button class="p" type="button" id="ok">Godkänn offerten</button><button class="s" type="button" id="no">Tacka nej</button></div>
  <div id="declForm" hidden style="margin-top:12px;border-top:1px solid #1e3a52;padding-top:12px">
    <label style="display:block;font-size:14px">Vad beror beslutet på?<br>
      <select id="declReason" style="margin-top:4px;padding:8px;border-radius:8px;width:100%">
        <option value="pris">Pris</option><option value="tidplan">Tidplan</option><option value="annan leverantör">Annan leverantör</option><option value="projektet stoppat">Projektet stoppat</option><option value="annat" selected>Annat</option>
      </select></label>
    <label style="display:block;font-size:14px;margin-top:8px">Kommentar (valfritt)<br><textarea id="declNote" rows="2" maxlength="500" style="margin-top:4px;padding:8px;border-radius:8px;width:100%"></textarea></label>
    <div class="btns" style="margin-top:8px"><button class="s" type="button" id="sendNo">Skicka beslutet</button></div>
  </div>
  </div>
  <div class="msg" id="msgDecide"></div>
 </div>
 <div class="card"><h2>Kommentera</h2>
  <div class="thread" id="thread"></div>
  <div class="field"><label>Din fråga eller kommentar (valfritt: markera en rad ovan först)</label><textarea id="kom"></textarea></div>
  <div class="field"><label>Ditt namn</label><input type="text" id="kNamn"></div>
  <div class="btns"><button class="s" type="button" id="send">Skicka kommentar</button></div>
  <div class="msg" id="msgKom"></div>
 </div>
</main>
<footer class="no-print">Dahl ser när offerten öppnas och vilka delar som läses, för att kunna följa upp.</footer>
<script>
const TOKEN = "__TOKEN__";
const API = "/api/public/o/" + TOKEN;
const fmt = n => Math.round(n).toLocaleString("sv-SE") + " kr";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let data = null, sessionId = null, visible = 0, lastTick = Date.now(), selected = new Set(), lineIdOpen = "";
const optsChosen = new Set();
async function laddaPositioner(){
  try{
    const r = await fetch(API + "/positioner");
    if(!r.ok) return;                       // äldre offert utan speglade rader
    const j = await r.json();
    if(!j.poster || !j.poster.length) return;
    document.getElementById("posCard").style.display = "";
    const rad = (p, alt) => `<label class="posRad${alt ? " alt" : ""}">
      <input type="checkbox" data-pos="${p.id}"${p.vald ? " checked" : ""}${j.last ? " disabled" : ""}>
      <span class="pt">${esc(p.beskrivning)}
        <span class="pm">${p.antal} ${esc(p.enhet || "")}${p.rsk ? " · RSK " + esc(p.rsk) : ""}${p.fabrikat ? " · " + esc(p.fabrikat) : ""}${alt ? " · alternativ" : ""}</span></span>
      <span class="pp">${fmt(p.pris_sek)}</span></label>`;
    document.getElementById("posLista").innerHTML =
      j.poster.map(p => rad(p, false) + (p.alternativ || []).map(a => rad(a, true)).join("")).join("");
    document.getElementById("posSum").textContent = fmt(j.valt_belopp_sek);
    document.querySelectorAll("[data-pos]").forEach(i => i.onchange = async () => {
      i.disabled = true;
      try{
        const sv = await fetch(API + "/positioner/" + i.dataset.pos, {method:"POST",
          headers:{"Content-Type":"application/json"}, body: JSON.stringify({vald: i.checked})});
        if(!sv.ok) throw new Error("kunde inte spara");
        await laddaPositioner();            // alternativen utesluter varandra, så rita om allt
      }catch(e){ i.checked = !i.checked; }
      i.disabled = false;
    });
  }catch(e){ /* kundsidan fungerar även utan positionsval */ }
}
let pending = [];

function track(type, payload){ pending.push({type, payload: payload || {}}); }
function flush(){
  if(!pending.length && visible === 0) return;
  const body = JSON.stringify({session_id: sessionId, visible_ms: visible, events: pending.splice(0)});
  const blob = new Blob([body], {type: "application/json"});
  if(navigator.sendBeacon && navigator.sendBeacon(API + "/events", blob)) return;
  fetch(API + "/events", {method:"POST", headers:{"content-type":"application/json"}, body}).then(r => r.json()).then(j => { sessionId = j.session_id || sessionId; }).catch(()=>{});
}
setInterval(() => { if(!document.hidden){ visible += Date.now() - lastTick; } lastTick = Date.now(); }, 500);
setInterval(flush, 15000);
addEventListener("pagehide", flush);
let activeTick = 0;
["scroll","mousemove","touchstart","keydown"].forEach(ev => addEventListener(ev, () => { activeTick = Date.now(); if(ev === "scroll") track("section_viewed", {del: "sammanfattning"}); }, {passive:true}));

async function load(){
  const r = await fetch(API);
  if(r.status === 410){ showGone(); return; }
  if(!r.ok){ showMsg("msgDecide", "Länken gäller inte längre.", true); document.getElementById("decide").style.display="none"; return; }
  data = await r.json(); const s = data.snapshot;
  document.title = "Offert " + s.titel;
  document.getElementById("titel").textContent = s.titel;
  document.getElementById("meta").textContent = [s.kund, s.projekt, "v" + data.number, data.mottagare ? "till " + data.mottagare : ""].filter(Boolean).join(" · ");
  document.getElementById("giltig").textContent = "Giltig till " + (s.giltig_till || "–");
  document.getElementById("villkor").textContent = s.villkor || "Inga särskilda villkor.";
  if(data.ny_version_nummer){ const b = document.getElementById("banner"); b.style.display = "block"; b.textContent = "En nyare version (v" + data.ny_version_nummer + ") finns. Be säljaren om den nya länken."; }
  renderLines(s); renderOptions(s); totals(s);
  document.getElementById("pdf").href = "/o/" + TOKEN + "/pdf";
  document.getElementById("xlsx").href = "/o/" + TOKEN + "/excel";
  if(data.status !== "skickad"){ document.getElementById("decide").innerHTML = "<p>Offerten är " + esc(data.status) + ".</p>"; }
  loadThread(); drawScene(); laddaPositioner();
}
function showGone(){
  document.getElementById("main") ; document.querySelector("main").innerHTML = '<div class="card gone"><h2>Offerten har gått ut</h2><p>Be säljaren om en förnyad offert.</p><div class="btns"><button class="p" type="button" id="reqNew">Be om förnyad offert</button></div><div class="msg" id="msgGone"></div></div>';
  document.getElementById("scene").style.display = "none";
  document.getElementById("reqNew").onclick = async () => { const r = await fetch(API + "/request-new", {method:"POST"}); showMsg("msgGone", r.ok ? "Tack, säljaren har fått din förfrågan." : "Kunde inte skicka förfrågan.", !r.ok); };
}
function showMsg(id, text, err){ const m = document.getElementById(id); m.className = "msg" + (err ? " err" : ""); m.textContent = text; }

function renderLines(s){
  const rows = document.getElementById("rows"); rows.innerHTML = "";
  const groups = {};
  s.rader.forEach(r => { const g = r.system || "Övrigt"; (groups[g] = groups[g] || []).push(r); });
  Object.keys(groups).forEach(g => {
    const h = document.createElement("tr"); h.className = "grp"; h.innerHTML = `<td colspan="5">${esc(g)}</td>`; rows.appendChild(h);
    groups[g].forEach(r => {
      const tr = document.createElement("tr"); tr.className = "line"; tr.dataset.id = r.nyckel || String(r.post);
      tr.innerHTML = `<td>${esc(r.post)}</td><td>${esc(r.beskrivning)}</td><td class="r">${esc(r.antal)}</td><td>${esc(r.enhet)}</td><td class="r">${fmt(r.pris_sek)}</td>`;
      tr.onclick = () => { const k = r.nyckel || String(r.post); selectLine(k); track("line_focused", {rad: k}); };
      rows.appendChild(tr);
    });
  });
}
function selectLine(id){
  lineIdOpen = id;
  document.querySelectorAll("tr.line").forEach(t => t.classList.toggle("sel", t.dataset.id === id));
  const k = document.getElementById("kom"); if(k) k.placeholder = "Kommentar om rad " + id;
}
function renderOptions(s){
  const box = document.getElementById("opts");
  if(!s.optioner || !s.optioner.length){ document.getElementById("optCard").style.display = "none"; return; }
  box.innerHTML = s.optioner.map(o => `<label class="opt"><input type="checkbox" data-id="${esc(o.id)}"> <span style="flex:1">${esc(o.namn)}</span><span>${fmt(o.pris_sek)}</span></label>`).join("");
  box.querySelectorAll("input").forEach(i => i.onchange = () => {
    i.checked ? optsChosen.add(i.dataset.id) : optsChosen.delete(i.dataset.id);
    track("option_toggled", {option: i.dataset.id, vald: i.checked});
    totals(s);
  });
}
function totals(s){
  let extra = 0; (s.optioner || []).forEach(o => { if(optsChosen.has(String(o.id))) extra += o.pris_sek; });
  const exkl = s.total_sek + extra, moms = Math.round(exkl * 0.25);
  document.getElementById("tot0").textContent = fmt(exkl);
  document.getElementById("moms").textContent = fmt(moms);
  document.getElementById("tot1").textContent = fmt(exkl + moms);
}

// Godkänn: namn, titel, e-post, valda optioner och villkor. Hashen binder godkännandet till exakt det kunden såg.
document.getElementById("ok").onclick = async () => {
  const body = {snapshot_sha256: data.snapshot_sha256, namn: document.getElementById("fNamn").value.trim(),
    titel: document.getElementById("fTitel").value.trim(), email: document.getElementById("fEmail").value.trim(),
    options: [...optsChosen], terms: document.getElementById("fVillkor").checked};
  if(!body.terms){ showMsg("msgDecide", "Du måste godkänna villkoren först.", true); return; }
  const r = await fetch(API + "/accept", {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if(r.ok){ showMsg("msgDecide", "Tack! Offerten är godkänd. Vi skickar en orderbekräftelse till din e-post."); document.getElementById("decide").style.display = "none"; }
  else { showMsg("msgDecide", (typeof j.detail === "string" ? j.detail : "Kunde inte godkänna offerten."), true); }
};
document.getElementById("no").onclick = () => { document.getElementById("declForm").hidden = false; };
document.getElementById("sendNo").onclick = async () => {
  const reason = document.getElementById("declReason").value;
  const note = document.getElementById("declNote").value.trim();
  const r = await fetch(API + "/decline", {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({reason, note})});
  const j = await r.json().catch(() => ({}));
  if(r.ok){ showMsg("msgDecide", "Tack för svaret."); document.getElementById("decide").style.display = "none"; }
  else { showMsg("msgDecide", (typeof j.detail === "string" ? j.detail : "Kunde inte skicka beslutet."), true); }
};

async function loadThread(){
  const r = await fetch(API + "/comments"); if(!r.ok) return;
  const items = await r.json();
  const byParent = {}; items.forEach(c => { (byParent[c.parent_id || ""] = byParent[c.parent_id || ""] || []).push(c); });
  const render = (list, depth) => list.map(c => `<div class="msgc ${c.author_type === "user" ? "u" : ""}" style="margin-left:${depth*14}px"><div class="who">${esc(c.author_name)}${c.line_id ? " · rad " + esc(c.line_id) : ""} · ${esc(new Date(c.at).toLocaleString("sv-SE"))}</div><div class="body">${esc(c.body)}</div></div>` + render(byParent[c.id] || [], depth + 1)).join("");
  document.getElementById("thread").innerHTML = render(byParent[""] || [], 0) || '<p class="meta">Inga kommentarer ännu.</p>';
}
document.getElementById("send").onclick = async () => {
  const text = document.getElementById("kom").value.trim(); if(!text){ return; }
  const r = await fetch(API + "/comments", {method:"POST", headers:{"content-type":"application/json"},
    body: JSON.stringify({body: text, line_id: lineIdOpen, author_name: document.getElementById("kNamn").value.trim()})});
  if(r.ok){ showMsg("msgKom", "Kommentaren är skickad till säljaren."); document.getElementById("kom").value = ""; loadThread(); }
  else { showMsg("msgKom", "Kunde inte skicka kommentaren.", true); }
};

// 3D: rörmodellen (GLB) i three.js. Halvgenomskinlig, långsam rotation tills kunden rör modellen.
async function drawScene(){
  const host = document.getElementById("scene"), msg = document.getElementById("sceneMsg");
  try {
    const THREE = await import("three");
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
    const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    host.insertBefore(renderer.domElement, host.firstChild);
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x0b1622);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 0.8); sun.position.set(5, 10, 7); scene.add(sun);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.autoRotate = true; controls.autoRotateSpeed = 0.6;
    const resize = () => { const w = host.clientWidth, h = host.clientHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    addEventListener("resize", resize); resize();
    let homeCam = null, homeTarget = null;
    const pickables = [];
    controls.addEventListener("start", () => { controls.autoRotate = false; document.getElementById("tRot").textContent = "Starta rotation"; track("model_interacted", {}); });
    renderer.domElement.addEventListener("pointerdown", () => { track("model_interacted", {}); });
    document.getElementById("tRot").onclick = e => { controls.autoRotate = !controls.autoRotate; e.target.textContent = controls.autoRotate ? "Pausa rotation" : "Starta rotation"; };
    document.getElementById("tReset").onclick = () => { if(homeCam){ camera.position.copy(homeCam); controls.target.copy(homeTarget); controls.update(); } };
    document.getElementById("tFull").onclick = () => { (host.requestFullscreen || (()=>{}))(); };
    const gltf = await new GLTFLoader().loadAsync("/api/public/o/" + TOKEN + "/model.glb");
    scene.add(gltf.scene);
    // Wireframe-känsla: halvgenomskinliga ytor med tunna kantlinjer ovanpå, som på en ritning.
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x5a8cc8, transparent: true, opacity: 0.55 });
    gltf.scene.traverse(o => { if(o.isMesh){
      o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.34;
      pickables.push(o);
      try { o.add(new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 25), edgeMat)); } catch(e) {}
    } });
    const box = new THREE.Box3().setFromObject(gltf.scene);
    const size = box.getSize(new THREE.Vector3()).length() || 1, center = box.getCenter(new THREE.Vector3());
    homeCam = center.clone().add(new THREE.Vector3(size * 0.6, size * 0.5, size * 0.8)); homeTarget = center;
    camera.position.copy(homeCam); controls.target.copy(homeTarget); controls.update();
    // Klick i 3D markerar offertraden som hör till delen (samma nyckel: system|material|dn).
    const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
    renderer.domElement.addEventListener("click", ev => {
      const rect = renderer.domElement.getBoundingClientRect();
      ptr.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1; ptr.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      ray.setFromCamera(ptr, camera);
      const hit = ray.intersectObjects(pickables, false)[0];
      const key = hit && hit.object.userData && hit.object.userData.key; if(key){ const row = Array.from(document.querySelectorAll("tr.line")).find(t => t.dataset.id === key); selectLine(key); if(row) row.scrollIntoView({behavior:"smooth", block:"center"}); track("line_focused", {rad: key}); }
    });
    msg.remove();
    (function loop(){ controls.update(); renderer.render(scene, camera); requestAnimationFrame(loop); })();
  } catch (e) {
    msg.textContent = "3D-modellen kan inte visas i den här webbläsaren. Offerten och PDF:en gäller ändå.";
  }
}
load();
</script>
</body></html>
"""


@page.get("/o/{token}", response_class=HTMLResponse)
def customer_page(token: str, db: Session = Depends(get_db)):
    link = svc.resolve_link(db, token)
    v = db.get(CrmOfferVersion, link.offer_version_id)
    title = html.escape(str(v.snapshot_json.get("titel", "")) or "Offert")
    return HTMLResponse(PAGE.replace("__TITEL__", title).replace("__TOKEN__", html.escape(token)))


@page.get("/o/{token}/pdf")
def customer_pdf(token: str, db: Session = Depends(get_db)):
    link = svc.resolve_link(db, token)
    v = db.get(CrmOfferVersion, link.offer_version_id)
    return Response(offer_pdf_bytes(v.snapshot_json), media_type="application/pdf",
                    headers={"content-disposition": f'attachment; filename="offert-v{v.number}.pdf"'})


def offer_xlsx_bytes(snapshot: dict) -> bytes:
    """Steg 15: offerten som Excel. Samma kundsäkra fält som PDF:en - inköp och marginal finns inte i snapshoten."""
    import io
    from openpyxl import Workbook
    from openpyxl.styles import Font
    wb = Workbook()
    ws = wb.active
    ws.title = "Offert"
    for label, key in (("Offert", "titel"), ("Kund", "kund"), ("Projekt", "projekt"), ("Giltig till", "giltig_till")):
        ws.append([label, snapshot.get(key, "")])
    ws["A1"].font = Font(bold=True)
    ws.append([])
    ws.append(["Pos", "RSK", "Beskrivning", "Antal", "Enhet", "Pris (kr)"])
    for c in ws[ws.max_row]:
        c.font = Font(bold=True)
    for r in snapshot.get("rader", []):
        ws.append([r.get("post", ""), r.get("rsk", ""), r.get("beskrivning", ""), r.get("antal", ""), r.get("enhet", ""),
                   r.get("pris_sek", 0)])
    ws.append([])
    for label, key in (("Summa exkl. moms", "total_sek"), ("Moms 25 %", "moms_sek"), ("Totalt inkl. moms", "totalt_inkl_moms_sek")):
        ws.append(["", "", "", "", label, snapshot.get(key, 0)])
    if snapshot.get("villkor"):
        ws.append([]); ws.append(["Villkor", snapshot["villkor"]])
    for col, w in zip("ABCDEF", (8, 11, 48, 9, 18, 14)):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@page.get("/o/{token}/excel")
def customer_xlsx(token: str, db: Session = Depends(get_db)):
    link = svc.resolve_link(db, token)
    v = db.get(CrmOfferVersion, link.offer_version_id)
    return Response(offer_xlsx_bytes(v.snapshot_json), media_type=_XLSX,
                    headers={"content-disposition": f'attachment; filename="offert-v{v.number}.xlsx"'})


class CommentIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


@page.get("/api/crm/offers/{version_id}/pdf")
def internal_pdf(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    deal = db.get(CrmDeal, v.deal_id)
    if (user.role or "member") != "admin" and deal.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    return Response(offer_pdf_bytes(v.snapshot_json), media_type="application/pdf")


@page.get("/api/crm/offers/{version_id}/excel")
def internal_xlsx(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    deal = db.get(CrmDeal, v.deal_id)
    if (user.role or "member") != "admin" and deal.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    return Response(offer_xlsx_bytes(v.snapshot_json), media_type=_XLSX,
                    headers={"content-disposition": f'attachment; filename="offert-v{v.number}.xlsx"'})


class MotorPdfIn(BaseModel):
    snapshot: dict


@page.post("/api/motor/offert/pdf")
def motor_offer_pdf(body: MotorPdfIn, user: User = Depends(current_user)):
    """Motorns offert-PDF. Bara kundsäkra fält; interna fält (inköp, marginal) avvisas av vitlistekontrollen."""
    try:
        svc.assert_snapshot_clean(body.snapshot)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return Response(offer_pdf_bytes(body.snapshot), media_type="application/pdf",
                    headers={"content-disposition": 'attachment; filename="offert.pdf"'})

