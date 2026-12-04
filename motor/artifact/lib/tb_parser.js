/* tb_parser.js — läser teknisk beskrivning (AMA-struktur) ur PDF med pdf.js.
   Ger: positioner (kod, beteckning, mängd, enhet, hel positionstext, RSK, fabrikat, typ,
   reglerbar, option, "enligt ritning", tillbehör), projektförutsättningar, gränsdragning. */
(function (root) {
  const normRsk = s => { const d = String(s).replace(/[\s.\-–]/g, ''); return /^\d{7}$/.test(d) ? d : null; };
  // RSK i alla varianter: "573 24 87", "573 2487", "5732487", "573-24-87", "573.24.87"
  const RSK_RE = /RSK[\s.:-]*(?:nr|nummer)?[\s.:-]*((?:\d[\s.\-–]?){6}\d)(?!\d)/gi;
  const BARE_RSK_RE = /(?<![\d])(\d{3}[\s.\-]\d{2}[\s.\-]?\d{2}|\d{3}[\s.\-]\d{4})(?![\d])/g;
  const BRANDS = ['Grundfos','Thermia','Furhoffs','Furo','Purus','IFÖ','Ifö','FMM','Mora','Oras','Gustavsberg','Danfoss','TA','IMI','Wilo','Uponor','Geberit','Broen','Purmo','Altech','Alterna','Nibe','CTC','Hafa','INR','Vaillant','Uponor','Pipelife','Wavin','Mapress','Geberit','Kemper','Bevego','Novipro','Armatec','Tour','Hydrocontrol','Esbe','Belimo','Siemens','Honeywell','Gestra','Flamco','Reflex','Viessmann','Bosch','Svenska Fönster','Blücher','ACO','Jafo','Mora Armatur','Damixa','Tapwell','Duravit','Villeroy','Pressalit','Kungsörs'];
  const POS_RE = /^([A-ZÅÄÖ]{1,5}\d{1,4}[A-ZÅÄÖ]{0,3}(?:[-.]\d{1,3})?)\b/;
  const CODE_RE = /^(\d{1,3}(?:\.[A-Z0-9]{1,4})*|[A-ZÅÄÖ]{1,4}(?:\.\d{1,4})*(?:\/\d+)?)$/;
  const QTY_RE = /^(R?\s?\d+(?:[.,]\d+)?|enl\.?\s*ritn\.?|enligt\s+ritning)\s*(st|m|m2|m²|l|kg|tim|lpm|set|par|sats|kpl|pkt|ls)?\.?$/i;

  async function readLines(pdfjs, doc) {
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p); const tc = await page.getTextContent();
      const items = tc.items.filter(i => i.str && i.str.trim()).map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.hypot(i.transform[2], i.transform[3]), bold: /bold|black|heavy/i.test(i.fontName || '') }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        const L = lines.find(l => Math.abs(l.y - it.y) < Math.max(1.6, it.h * 0.35));
        if (L) L.items.push(it); else lines.push({ y: it.y, items: [it] });
      }
      for (const l of lines) { l.items.sort((a, b) => a.x - b.x); }
      lines.sort((a, b) => b.y - a.y);
      pages.push({ p, w: page.view[2], h: page.view[3], lines });
    }
    return pages;
  }

  function joinItems(items) {
    let o = '', prev = null;
    for (const i of items) {
      if (prev) { const gap = i.x - (prev.x + prev.w); o += gap > Math.max(0.9, prev.h * 0.18) ? ' ' : ''; }
      o += i.s; prev = i;
    }
    return o.replace(/\s+/g, ' ').trim();
  }
  function cols(pages) {
    for (const pg of pages) for (const l of pg.lines) {
      const k = l.items.find(i => /^KOD$/i.test(i.s.trim())), t = l.items.find(i => /^TEXT$/i.test(i.s.trim())), m = l.items.find(i => /^MÄNGD/i.test(i.s.trim()));
      if (k && t && m) return { code: k.x, text: t.x, qty: m.x - 8, headerText: true };
    }
    const xs = {}; pages.forEach(pg => pg.lines.forEach(l => { const x = Math.round(l.items[0].x / 4) * 4; xs[x] = (xs[x] || 0) + 1; }));
    const sorted = Object.entries(xs).sort((a, b) => b[1] - a[1]).map(e => +e[0]);
    const text = sorted[0], code = Math.min(...sorted.slice(0, 5));
    return { code, text, qty: pages[0].w * 0.72, headerText: false };
  }

  function isHeaderFooter(l, pg, hdrBottomY) {
    if (hdrBottomY != null && l.y >= hdrBottomY - 1) return true;
    const s = l.items.map(i => i.s).join(' ');
    if (l.y < 40) return true;
    return /^(DOKUMENT|STATUS|HANDLÄGGARE|PROJEKT|KOD\s+TEXT)/.test(s.trim());
  }

  async function parse(pdfjs, doc, opts = {}) {
    const pages = await readLines(pdfjs, doc);
    const C = cols(pages);
    const out = { meta: {}, positions: [], prereq: [], boundaries: [], options: [], sections: [], cols: C };
    let code = '', codeTitle = '', heading = '', pos = null;
    const pushPos = () => { if (pos) { finish(pos); out.positions.push(pos); pos = null; } };
    for (const pg of pages) {
      // rubrikens nedre kant: raden med KOD/TEXT/MÄNGD
      let hdr = null; for (const l of pg.lines) if (l.items.some(i => /^KOD$/i.test(i.s.trim())) && l.items.some(i => /^MÄNGD/i.test(i.s.trim()))) { hdr = l.y; break; }
      for (const l of pg.lines) {
        if (isHeaderFooter(l, pg, hdr)) continue;
        const first = l.items[0];
        const textItems = l.items.filter(i => i.x >= C.text - 6 && i.x < C.qty);
        const qtyItems = l.items.filter(i => i.x >= C.qty);
        const codeItems = l.items.filter(i => i.x < C.text - 6);
        const text = joinItems(textItems);
        const qtyStr = joinItems(qtyItems);
        const codeStr = joinItems(codeItems);
        if (codeStr && CODE_RE.test(codeStr.split(' ')[0])) {
          pushPos(); code = codeStr.split(' ')[0]; codeTitle = (codeStr.split(' ').slice(1).join(' ') + ' ' + text).trim(); heading = '';
          out.sections.push({ code, title: codeTitle, page: pg.p });
          continue;
        }
        const pm = POS_RE.exec(text);
        const qm = QTY_RE.exec(qtyStr);
        if (pm && (qm || /enligt ritning/i.test(qtyStr + ' ' + text)) && text.length < 40) {
          pushPos();
          const raw = qtyStr || (text.match(/enligt ritning/i) ? 'enligt ritning' : '');
          pos = { id: pm[1], code, codeTitle, heading, page: pg.p, qtyRaw: raw, lines: [], sub: [] };
          const rest = text.slice(pm[1].length).trim(); if (rest) pos.lines.push(rest);
          continue;
        }
        // rubrik (versaler) inom koden
        if (!pos && text && text === text.toUpperCase() && /[A-ZÅÄÖ]{4}/.test(text) && text.length < 70) { heading = text; out.sections.push({ code, title: heading, page: pg.p, sub: true }); }
        const target = pos ? pos : null;
        if (target) { target.lines.push(text + (qtyStr ? '  [' + qtyStr + ']' : '')); }
        else if (text) {
          // icke-positionstext: förutsättningar & gränsdragning
          out.sections[out.sections.length - 1] && (out.sections[out.sections.length - 1].text = ((out.sections[out.sections.length - 1].text || '') + ' ' + text).trim());
        }
      }
    }
    pushPos();
    extractPrereqAndBoundaries(out);
    return out;
  }

  function finish(p) {
    const body = p.lines.join('\n');
    p.text = body;
    const q = (p.qtyRaw || '').replace(/\s+/g, ' ');
    const m = /^(R)?\s?(\d+(?:[.,]\d+)?)\s*([a-zA-Zåäö²]*)/.exec(q);
    p.reglerbar = !!(m && m[1]); p.qty = m ? parseFloat(m[2].replace(',', '.')) : null; p.unit = m && m[3] ? m[3].toLowerCase() : (m ? 'st' : '');
    p.enligtRitning = /enl(\.|igt)\s*ritn/i.test(q + ' ' + body);
    p.option = /\boption\b/i.test(body + ' ' + p.heading + ' ' + p.codeTitle);
    // RSK (alla varianter) – huvudrad vs tillbehör (Härtill)
    const hart = body.search(/H[äa]rtill|Tillbehör|Inklusive/i);
    const main = hart >= 0 ? body.slice(0, hart) : body, acc = hart >= 0 ? body.slice(hart) : '';
    const grab = s => { const r = []; let mm; RSK_RE.lastIndex = 0; while ((mm = RSK_RE.exec(s))) { const n = normRsk(mm[1]); if (n) r.push({ rsk: n, raw: mm[0] }); } return r; };
    p.rsk = grab(main); p.accRsk = grab(acc);
    // fabrikat/typ
    const fm = /(?:fabrikat|fabr\.?)\s+([A-ZÅÄÖ][\wÅÄÖåäö&\-]+)(?:s)?(?:\s+typ\s+([^\.,\n]+))?/i.exec(body) || /\b([A-ZÅÄÖ][A-Za-zÅÄÖåäö]+)s?\s+typ\s+([^\.,\n]+)/.exec(body);
    p.fabrikat = fm ? ((b => BRANDS.find(x => x.toLowerCase() === b.toLowerCase().replace(/s$/, '')) || b.replace(/^([A-ZÅÄÖ]{2,})s$/, '$1'))(fm[1])) : (BRANDS.find(b => new RegExp('\\b' + b + '\\b', 'i').test(body)) || null);
    p.typ = fm && fm[2] ? fm[2].trim().slice(0, 60) : null;
    const art = /Art(?:ikel)?\.?\s?nr[:.\s]*([\w\-]+)/i.exec(body); p.artnr = art ? art[1] : null;
    // tillbehör (bullets i Härtill)
    if (acc) for (const ln of acc.split('\n')) {
      const t = ln.replace(/^[•\-•]\s*/, '').trim(); if (!t || /^H[äa]rtill/i.test(t)) continue;
      const qm = /^(\d+)\s*st\.?\s*(.*)$/i.exec(t);
      if (/^[•\-•]/.test(ln.trim()) || qm) p.sub.push({ text: t, qty: qm ? +qm[1] : 1, rsk: (grab(t)[0] || {}).rsk || null });
      else if (p.sub.length) p.sub[p.sub.length - 1].text += ' ' + t;
    }
    p.sub.forEach(s => { if (!s.rsk) { const g = grab(s.text); if (g[0]) s.rsk = g[0].rsk; } });
    // dimensioner
    const dm = body.match(/(\d{2,4})\s?[x×]\s?(\d{2,4})(?:\s?[x×]\s?(\d{2,4}))?\s?mm/i); p.dim = dm ? dm[0] : null;
    p.kind = /^PN/.test(p.code) ? 'rör' : (/^(R|RB|RC)/.test(p.code) ? 'isolering' : 'produkt');
    if (p.kind !== 'produkt' && p.qty == null) { p.enligtRitning = true; p.unit = p.unit || 'm'; }
    p.title = (p.lines[0] || '').replace(/\s+\[.*\]$/, '').slice(0, 120);
  }

  function extractPrereqAndBoundaries(out) {
    const sentences = [];
    out.sections.forEach(s => (s.text || '').split(/(?<=[.:])\s+(?=[A-ZÅÄÖ])/).forEach(t => sentences.push({ t: t.trim(), code: s.code, page: s.page, sec: s.title })));
    for (const s of sentences) {
      if (!s.t) continue;
      if (/(levereras|tillhandahåll|utföres|utförs|ansluter|anslutes|monteras|dras)\b.*\b(av|till)\b|\b(VSE|VS-entreprenör|byggentreprenör|BE|EE|elentreprenör|markentreprenör|beställare|ventilationsentreprenör|styrentreprenör|SÖE|LE)\b.*\b(levererar|ansluter|utför|monterar|dras)/i.test(s.t)) {
        const who = (re) => { const m = re.exec(s.t); return m ? m[1] : ''; };
        out.boundaries.push({
          text: s.t, code: s.code, page: s.page,
          levererar: who(/(?:levereras|tillhandahålls|tillhandahålles)\s+(?:utav|av)\s+([\wÅÄÖåäö\-]+(?:\s[\wåäö]+)?)/i) || who(/^([\wÅÄÖåäö\-]+)\s+levererar/i),
          ansluter: who(/([\wÅÄÖåäö\-]+)\s+ansluter/i) || who(/anslut(?:es|s)\s+(?:av|utav)\s+([\wÅÄÖåäö\-]+)/i),
          utfor: who(/utför(?:es|s)\s+(?:utav|av)\s+([\wÅÄÖåäö\-]+)/i) || who(/^([\wÅÄÖåäö\-]+)\s+utför/i)
        });
      }
      if (/(tryck|temperatur|°C|\bbar\b|kPa|dB\(A\)|korrosivitetsklass|\bPN\d|AMA\s|ansluter till AMA|Spänningssystem|min\s*\+?\d+\s*°)/i.test(s.t) && s.t.length < 260) out.prereq.push({ text: s.t, code: s.code, page: s.page, sec: s.sec });
      if (/\boption\b/i.test(s.t)) out.options.push({ text: s.t, code: s.code, page: s.page });
    }
  }

  const api = { parse, normRsk, readLines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TBPARSER = api;
})(typeof window !== 'undefined' ? window : globalThis);
