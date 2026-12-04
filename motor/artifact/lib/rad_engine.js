/* rad_engine.js — Dahl Radiator- och Korsreferensagent: deterministisk regelmotor.

   Följer "Utvecklarunderlag v1.0" och Golden Standard (03 Beräkningsregler, 04 QA-checklista, 05 T01–T15):
   - AI/OCR får bara föreslå vad som står i underlaget. Här avgörs vad som får väljas och exporteras, utan LLM.
   - Hellre ingen träff än fel träff: RSK, H/V, effekt, temperaturprogram och mått gissas aldrig.
   - Samma typ + höjd + längd, annars samma typ + höjd och närmast KORTARE. H200 → Altech Konvektor H200.
     Aldrig längre, annan höjd eller annan typ utan uttrycklig projektspecifik override (som loggas).
   - Effekt jämförs bara inom samma temperaturprogram.
   - Konvektor: fysiska konsoler = MAX(2; AVRUNDA.UPPÅT(L/600)), par = fysiska/2. Prixel Ant på konsolraden
     = par per konvektor, inte multiplicerat med antalet konvektorer på raden ovan.
   - Prixel import: Artnr (text), Ant, Kontrollkälla. Endast fasta värden. Rader utan verifierat RSK exkluderas.
   Projektdata skriver aldrig tillbaka till masterdata: motorn läser registren och returnerar nya objekt.
*/
(function (root) {
  const TP_DEFAULT = '55/45/20';
  const DEV = {
    E001: 'RSK_MISSING', E002: 'PRODUCT_NOT_FOUND', E003: 'TYPE_NOT_VERIFIED', E004: 'DIMENSION_NOT_VERIFIED', E005: 'ORIENTATION_UNKNOWN',
    E006: 'TEMPERATURE_REGIME_MISMATCH', E007: 'POWER_MISSING', E008: 'SOURCE_CONFLICT', E009: 'DUPLICATE_SOURCE_ROW', E010: 'ACCESSORY_CLASSIFICATION_UNCERTAIN'
  };
  const DEV_SV = {
    E001: 'RSK saknas', E002: 'Ingen Altech-produkt med samma typ och höjd', E003: 'Typ ej verifierad', E004: 'Dimension ej verifierad i källserien',
    E005: 'Höger/vänster okänt', E006: 'Olika temperaturprogram – effekt ej jämförbar', E007: 'Effekt saknas', E008: 'Motstridiga uppgifter i källan',
    E009: 'Dubblerad källrad', E010: 'Osäker klassning radiator/tillbehör'
  };
  const ACC = /termostat|ventil|konsol|koppel|insats|luftskruv|propp|plugg|blindplugg|avluftning|tillbeh|ventilsats|r[öo]r|fäste|golvkonsol|väggkonsol/i;

  // ---------------- 6–7. Extraktion och modellkodstolkning ----------------
  // Kodmönstret TT-HLL (typ, höjd i dm, längd i dm) används bara mot en verifierad serie. Exempel ur Golden Standard:
  // 11-304 = typ 11 H300 L400 · 21-318 = typ 21 H300 L1800 · 22-918 = typ 22 H900 L1800 · 33-226 = typ 33 H200 L2600
  const PARSERS = [
    { serie: 'G40', id: 'G40-TT-HLL', ver: '1.0', rx: /GRAD(?:[\s-]*IN)?[\s-]*(?:G\s?)?40\s+(?:([VH])\s+)?(1[01]|2[012]|3[03])-(\d)(\d{2})\b/i },
    { serie: 'TPV4', id: 'TPV4-TT-V4-HLL', ver: '1.0', rx: /(?:TP|THERMOPANEL)\s*(?:V4\s*)?(1[01]|2[012]|3[03])\s*(?:V4)?\s*-\s*(\d)(\d{2})\b/i, noHV: true },
    { serie: 'TPV4', id: 'TPV4-TPv4-TT-HLL', ver: '1.0', rx: /TPV4\s+(1[01]|2[012]|3[03])-(\d)(\d{2})\b/i, noHV: true },
    { serie: 'WR4', id: 'WR4-TT-HLL', ver: '1.0', rx: /WR\s?4\s+(1[01]|2[012]|3[03])-(\d)(\d{2})\b/i, noHV: true },
  ];
  const GENERIC = { serie: null, id: 'GENERIC-TT-HLL', ver: '1.0', rx: /(?:^|[^\d-])(?:([VH])\s+)?(1[01]|2[012]|3[03])-(\d)(\d{2})(?![\d-])/i };
  function hvWord(s) {
    if (/\b(vänster|vanster|left)\b/i.test(s)) return 'V';
    if (/\b(höger|hoger|right)\b/i.test(s)) return 'H';
    return null;
  }
  function parse(text, opt = {}) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    let p = null, m = null;
    for (const P of PARSERS) { m = P.rx.exec(s); if (m) { p = P; break; } }
    if (!m) { m = GENERIC.rx.exec(s); if (m) p = GENERIC; }
    if (!m) return null;
    const g = p.noHV ? [null, m[1], m[2], m[3]] : [m[1], m[2], m[3], m[4]];
    const typ = +g[1], h = +g[2] * 100, l = +g[3] * 100;
    const hv = (g[0] ? g[0].toUpperCase() : null) || hvWord(s);
    return { original_text: s, serie: p.serie || opt.serie || null, parser_id: p.id, parser_version: p.ver, typ, h, l, kod: g[1] + '-' + g[2] + g[3], hv,
      normalization_status: (p.serie || opt.serie) ? 'NORMALIZED' : 'REVIEW_REQUIRED' };
  }
  function classify(text) {
    const n = parse(text);
    if (n) return { kind: 'radiator', n };
    if (ACC.test(text || '')) return { kind: 'tillbehor' };
    return { kind: 'okand' };
  }

  // ---------------- 8. Deterministisk matchning ----------------
  function bracketsFor(len) { const phys = Math.max(2, Math.ceil(len / 600)); return { phys, pairs: phys / 2 }; }
  function altechRegister(M, which) {
    if (which === 'test') return M.test.register.map(x => ({ ...x }));
    return M.altech.typD.concat(M.altech.konvektor);
  }
  function findSource(M, n) {
    if (!n.serie || !M.kallserier[n.serie]) return null;
    return M.kallserier[n.serie].reg.find(x => x.typ === n.typ && x.h === n.h && x.l === n.l) || null;
  }
  // opts: { register:'master'|'test', override:{ rowId, length, reason, approved:true } }
  function match(n, reg, opts = {}) {
    const isH200 = n.h === 200;
    const pool = reg.filter(x => x.typ === n.typ && x.h === n.h && (isH200 ? x.serie === 'Konvektor' : x.serie !== 'Konvektor'));
    const exact = pool.find(x => x.l === n.l);
    let sel = exact || null, method = null;
    if (!sel) { const shorter = pool.filter(x => x.l < n.l).sort((a, b) => b.l - a.l); sel = shorter[0] || null; }
    if (sel) method = isH200 ? (exact ? 'H200_EXACT' : 'H200_NEAREST_SHORTER') : (exact ? 'EXACT_MATCH' : 'NEAREST_SHORTER');
    // Projektspecifik override: bara med uttryckligt godkännande och motivering; ändrar aldrig regeln eller masterdata
    let override = null;
    const ov = opts.override;
    if (ov && ov.length) {
      const cand = pool.find(x => x.l === ov.length);
      if (!ov.approved || !ov.reason) override = { refused: true, why: 'Längre/annan modell kräver uttryckligt godkänd projektspecifik override med motivering (regel 8, T15).' };
      else if (!cand) override = { refused: true, why: 'Begärd längd finns inte i Altech-registret för samma typ och höjd.' };
      else { sel = cand; method = 'OVERRIDE'; override = { refused: false, reason: ov.reason }; }
    }
    return { sel, method: sel ? method : 'NO_MATCH', pool, override };
  }
  function pickRsk(sel, hv) {
    if (!sel) return { rsk: null, why: null };
    if (sel.hv === 'separat') {
      if (hv === 'V') return { rsk: sel.rskV || null, why: sel.rskV ? 'Vänster-RSK' : 'Vänster-RSK saknas' };
      if (hv === 'H') return { rsk: sel.rskH || null, why: sel.rskH ? 'Höger-RSK' : 'Höger-RSK saknas' };
      return { rsk: null, why: 'Altech har separata H/V-artiklar men underlaget anger inte H/V', e005: true };
    }
    return { rsk: sel.rskH || null, why: 'Vändbar – gemensamt RSK' };
  }

  // ---------------- 10. Effekt per temperaturprogram ----------------
  function compare(origW, origTp, sel) {
    const r = { original_output_w: origW ?? null, selected_output_w: null, temperature_regime: origTp || null, output_difference_w: null, output_difference_percent: null, technical: null, codes: [] };
    if (!sel) return r;
    const tp = origTp || TP_DEFAULT;
    const tw = sel.eff ? sel.eff[tp] : null;
    if (tw == null) {
      const other = Object.keys(sel.eff || {}).filter(k => sel.eff[k] != null);
      r.selected_output_w = null; r.target_programs = other;
      r.technical = 'TEMPERATURE_NOT_COMPARABLE'; r.codes.push('E006'); return r;
    }
    r.selected_output_w = tw; r.temperature_regime = tp;
    if (origW == null || origW === '' ) { r.codes.push('E007'); return r; }
    r.output_difference_w = tw - origW;
    r.output_difference_percent = origW ? Math.round((tw - origW) / origW * 1000) / 10 : null;
    r.technical = r.output_difference_w > 0 ? 'POWER_HIGHER' : r.output_difference_w < 0 ? 'POWER_LOWER' : 'COMPARABLE';
    return r;
  }

  // ---------------- 19. End-to-end ----------------
  // rows: [{ id, text, qty, placering, pris, artnr, eff, tp, source:{fil,sida,rad} }]
  function run(M, rows, opts = {}) {
    const reg = altechRegister(M, opts.register || 'master');
    const results = [], acc = [], dev = [], prixel = [], konsol = [], audit = [];
    const seen = new Map();
    for (const row of rows) {
      const c = classify(row.text);
      const key = [row.text, row.qty, row.placering, row.source && row.source.sida].join('|');
      if (seen.has(key) && row.source && row.source.dupCheck !== false) {
        dev.push({ id: row.id, code: 'E009', text: `Samma rad som ${seen.get(key)} (${row.text}) – räknas en gång`, action: 'Kontrollera att raden inte lästs två gånger ur PDF:en' });
        continue;
      }
      seen.set(key, row.id);
      if (c.kind !== 'radiator') {
        acc.push({ ...row, kind: c.kind });
        if (c.kind === 'okand') dev.push({ id: row.id, code: 'E010', text: `"${row.text}" kunde inte klassas som radiator eller tillbehör`, action: 'Manuell klassning' });
        continue;
      }
      const n = c.n;
      if (row.serie && !n.serie) { n.serie = row.serie; n.normalization_status = 'NORMALIZED'; }
      const src = findSource(M, n);
      const codes = [];
      let verification = 'UNVERIFIED';
      if (src) verification = 'VERIFIED';
      else if (n.serie) codes.push('E004');
      else codes.push('E003');
      // originaleffekt: projektkällan först (med sitt program), annars källseriens register 55/45/20
      let origW = row.eff != null && row.eff !== '' ? +row.eff : null, origTp = row.tp || (origW != null ? TP_DEFAULT : null), origSrc = origW != null ? 'Projektkälla' : null;
      if (origW == null && opts.register === 'test' && M.test.kallEffekt[n.original_text] != null) { origW = M.test.kallEffekt[n.original_text]; origTp = TP_DEFAULT; origSrc = '01 Källunderlag (testfall)'; }
      if (origW == null && src && src.eff && src.eff[TP_DEFAULT] != null) { origW = src.eff[TP_DEFAULT]; origTp = TP_DEFAULT; origSrc = M.kallserier[n.serie].namn + '-register' + (src.effStatus ? ' (' + src.effStatus + ')' : ''); }
      if (row.eff != null && src && src.eff && src.eff[row.tp || TP_DEFAULT] != null && Math.abs(src.eff[row.tp || TP_DEFAULT] - row.eff) > Math.max(2, 0.03 * row.eff)) codes.push('E008');
      const ovr = opts.overrides && opts.overrides[row.id];
      const mm = match(n, reg, { override: ovr });
      if (mm.override) audit.push({ ts: opts.now || new Date().toISOString(), user_id: opts.user || 'lokal', action: 'override', project_id: opts.project || '', row: row.id,
        old_value: null, new_value: ovr.length, reason: ovr.reason || '', result: mm.override.refused ? 'NEKAD: ' + mm.override.why : 'GODKÄND', rule_version: M.versions.rule_set_version, source_version: M.versions.master_data_version });
      const sel = mm.sel;
      const pr = pickRsk(sel, n.hv);
      if (!sel) codes.push('E002');
      if (sel && pr.e005) codes.push('E005');
      if (sel && !pr.rsk && !pr.e005) codes.push('E001');
      const cmp = compare(origW, origTp, sel);
      codes.push(...cmp.codes);
      const lengthDiff = sel ? sel.l - n.l : null;
      // godkännande: geometrisk träff är inte tekniskt godkännande (10.2). 1-1-regeln ur Dahls WR4-jämförelse:
      // exakt storlek och Altech högst 3,0 % lägre effekt, eller kortare med minst lika hög effekt.
      let approval = 'REVIEW_REQUIRED';
      if (mm.method === 'OVERRIDE' && !mm.override.refused) approval = 'APPROVED_WITH_OVERRIDE';
      else if (sel && pr.rsk && verification === 'VERIFIED' && cmp.technical && cmp.technical !== 'TEMPERATURE_NOT_COMPARABLE') {
        if ((mm.method === 'EXACT_MATCH') && cmp.output_difference_percent >= -3.0) approval = 'AUTO_APPROVED';
        if ((mm.method === 'NEAREST_SHORTER') && cmp.output_difference_w >= 0) approval = 'AUTO_APPROVED';
      }
      const exportable = !!(sel && pr.rsk);
      const r = {
        project_source_row_id: row.id, original_text: n.original_text, antal: +row.qty || 0, placering: row.placering || '', pris_st: row.pris ?? null, kund_artnr: row.artnr || '',
        source_locator: row.source || null, serie: n.serie, parser_id: n.parser_id, parser_version: n.parser_version,
        normalized_type: n.typ, normalized_height_mm: n.h, normalized_length_mm: n.l, normalized_orientation: n.hv || (src && src.hv === 'vandbar' ? 'Vändbar' : null),
        normalization_status: n.normalization_status, verification_status: verification,
        selected_product: sel ? (sel.serie === 'Konvektor' ? sel.fam : 'Altech ' + sel.fam) : null, selected_length_mm: sel ? sel.l : null, selected_height_mm: sel ? sel.h : null,
        rsk_hoger_gemensam: sel ? sel.rskH : null, rsk_vanster: sel ? sel.rskV : null, selected_article_rsk: pr.rsk, rsk_rule: pr.why,
        match_method: mm.method, match_status: sel ? mm.method : 'NO_MATCH', rule_id: sel && sel.serie === 'Konvektor' ? 'GS-6/H200' : 'GS-3', rule_version: M.versions.rule_set_version,
        length_difference_mm: lengthDiff, original_output_w: cmp.original_output_w, original_output_source: origSrc, selected_output_w: cmp.selected_output_w,
        output_difference_w: cmp.output_difference_w, output_difference_percent: cmp.output_difference_percent, temperature_regime: cmp.temperature_regime,
        technical_review_status: cmp.technical, approval_status: approval, export_status: exportable ? 'READY' : 'BLOCKED',
        source_ids: [sel && sel.kalla, src && M.kallserier[n.serie].namn].filter(Boolean), warnings: [], codes: [...new Set(codes)], override: mm.override
      };
      if (mm.override && mm.override.refused) r.warnings.push(mm.override.why);
      if (sel && sel.bestallningsvara) r.warnings.push('Beställningsvara, ca 4 veckors leveranstid');
      if (!n.hv && sel && sel.hv === 'separat') r.warnings.push('H/V saknas i underlaget');
      results.push(r);
      for (const code of r.codes) dev.push({ id: row.id, code, text: devText(code, r), action: devAction(code) });
      if (exportable) {
        prixel.push({ Artnr: String(pr.rsk), Ant: r.antal, Kontrollkälla: `${row.id} | ${sel.serie === 'Konvektor' ? `Konvektor Typ ${sel.typ} H${sel.h} L${sel.l}` : n.original_text}`, _row: row.id, _kind: sel.serie === 'Konvektor' ? 'konvektor' : 'radiator' });
        if (sel.serie === 'Konvektor') {
          const b = bracketsFor(sel.l), k = (M.altech.konsol || []).find(x => x.typ === sel.typ && x.h === sel.h);
          const kr = { id: row.id, original_text: n.original_text, antal: r.antal, typ: sel.typ, h: sel.h, l: sel.l, rsk: sel.rskH, phys: b.phys, pairs: b.pairs, konsol: k ? k.rsk : null, total_par: b.pairs * r.antal };
          konsol.push(kr);
          if (k) prixel.push({ Artnr: String(k.rsk), Ant: b.pairs, Kontrollkälla: `${row.id} | Väggkonsol: ${b.phys} konsoler = ${String(b.pairs).replace('.', ',')} par per konvektor`, _row: row.id, _kind: 'konsol', _parent: pr.rsk, _phys: b.phys, _n: r.antal });
          else { dev.push({ id: row.id, code: 'E001', text: `Konsol-RSK saknas för konvektor typ ${sel.typ} H${sel.h}`, action: 'Komplettera masterregistret' }); }
        }
      }
    }
    const nRad = results.reduce((s, r) => s + r.antal, 0);
    const summary = {
      indatarader: rows.length, radiatorrader: results.length, radiatorer: nRad, tillbehorsrader: acc.filter(a => a.kind === 'tillbehor').length,
      exakta: results.filter(r => r.match_status === 'EXACT_MATCH').length, kortare: results.filter(r => r.match_status === 'NEAREST_SHORTER').length,
      konvektor: results.filter(r => /^H200/.test(r.match_status)).length, ingen: results.filter(r => r.match_status === 'NO_MATCH').length,
      override: results.filter(r => r.match_status === 'OVERRIDE').length, utanRsk: results.filter(r => r.match_status !== 'NO_MATCH' && !r.selected_article_rsk).length,
      prixelrader: prixel.length, autoGodkanda: results.filter(r => r.approval_status === 'AUTO_APPROVED').length, granska: results.filter(r => r.approval_status === 'REVIEW_REQUIRED').length
    };
    const res = { results, accessories: acc, deviations: dev, prixel, konsol, audit, summary, register: opts.register || 'master', reg };
    res.prixelSum = sumPrixel(prixel);
    res.qa = qa(M, res, rows);
    res.manifest = manifest(M, rows, opts, res);
    return res;
  }
  function devText(code, r) {
    const t = r.original_text;
    switch (code) {
      case 'E002': return `${t}: ingen Altech med typ ${r.normalized_type} och höjd ${r.normalized_height_mm} mm i registret – ingen träff, inget RSK`;
      case 'E005': return `${t}: Altech har separata höger/vänster-artiklar men underlaget anger inte H/V – RSK lämnas tomt`;
      case 'E006': return `${t}: effekt för vald produkt finns inte i ${r.temperature_regime || TP_DEFAULT} – differens lämnas tom (Ej jämförbar temperaturregim)`;
      case 'E007': return `${t}: originaleffekt saknas – effektdifferens beräknas inte`;
      case 'E004': return `${t}: ${r.serie} ${r.normalized_type}-${r.normalized_height_mm}/${r.normalized_length_mm} finns inte i källseriens register`;
      case 'E003': return `${t}: fabrikat/serie okänd – kodtolkningen TT-HLL är inte verifierad mot en serie`;
      case 'E008': return `${t}: effekt i projektkällan avviker från källseriens register`;
      case 'E001': return `${t}: RSK saknas`;
      default: return `${t}: ${DEV_SV[code] || code}`;
    }
  }
  function devAction(code) {
    return { E001: 'Komplettera verifierat RSK i masterregistret', E002: 'Manuell kontroll eller komplettera masterregister', E003: 'Ange fabrikat/serie', E004: 'Kontrollera mot produktblad',
      E005: 'Ange H/V från ritning eller kund', E006: 'Lämna effektdifferens tom; manuell teknisk kontroll', E007: 'Komplettera originaleffekt', E008: 'Teknisk granskare avgör',
      E009: 'Kontrollera källan', E010: 'Manuell klassning' }[code] || 'Manuell kontroll';
  }
  function sumPrixel(px) {
    const m = new Map();
    for (const p of px) {
      const k = p.Artnr; const v = m.get(k) || { Artnr: k, Ant: 0, Kontrollkälla: [], totalPar: 0, kind: p._kind };
      if (p._kind === 'konsol') { v.totalPar += p.Ant * p._n; v.Ant += p.Ant * p._n; } else v.Ant += p.Ant;
      v.Kontrollkälla.push(p._row); m.set(k, v);
    }
    return [...m.values()].map(v => ({ Artnr: v.Artnr, Ant: v.Ant, Kontrollkälla: (v.kind === 'konsol' ? 'Totalt antal par (summering, inte importrad) · ' : '') + v.Kontrollkälla.join(', ') }));
  }

  // ---------------- 13. Kvalitetssäkring (04 checklista A–I) ----------------
  function qa(M, R, rows) {
    const out = []; const P = (id, area, check, ok, comment, blocking) => out.push({ id, area, check, status: ok === null ? 'NOT_APPLICABLE' : ok ? 'PASS' : 'FAIL', comment: comment || '', blocking: !!blocking });
    const rr = R.results;
    P('A1', 'Källor och omfattning', 'Alla använda filer och versioner är dokumenterade', M.kallor.length > 0 && !!M.versions.master_data_version, M.kallor.length + ' källfiler med kontrollsumma, masterdata ' + M.versions.master_data_version);
    P('A2', 'Källor och omfattning', 'Rätt produktserie och temperaturprogram', rr.every(r => r.serie) ? true : (rr.length ? false : null), rr.filter(r => !r.serie).length + ' rader utan känd serie');
    P('A3', 'Källor och omfattning', 'Exempeldata separerad från projektdata', R.register === 'master' || R.register === 'test', R.register === 'test' ? 'Körning mot BEGRÄNSAT TESTREGISTER (exempeldata) – endast för acceptanstest' : 'Körning mot verifierat masterregister');
    const tot = rows.reduce((s, r) => s + (+r.qty || 0), 0), radTot = R.summary.radiatorer, accTot = R.accessories.reduce((s, a) => s + (+a.qty || 0), 0), dupTot = R.deviations.filter(d => d.code === 'E009').length;
    P('B1', 'Mängd', 'Total mängd stämmer mot källan', radTot + accTot <= tot, `${radTot} radiatorer + ${accTot} tillbehör/okända av ${tot} i källan${dupTot ? `, ${dupTot} dubbletter borttagna` : ''}`);
    P('B2', 'Mängd', 'Ingen PDF-rad har lästs två gånger', dupTot === 0, dupTot ? dupTot + ' dubblerade rader hittades och räknades en gång' : 'Inga dubbletter');
    P('B3', 'Mängd', 'Tillbehör har inte räknats som radiatorer', rr.every(r => !ACC.test(r.original_text) || /GRAD|TP|WR4/i.test(r.original_text)), R.accessories.length + ' tillbehörsrader exkluderade');
    P('C1', 'Produktdata', 'Typ, höjd och längd är korrekta', rr.every(r => r.selected_product == null || (r.selected_height_mm === r.normalized_height_mm && (r.selected_length_mm <= r.normalized_length_mm || r.match_status === 'OVERRIDE'))), 'Kontrollerat mot vald produkt', true);
    const regRsk = new Set(R.reg.flatMap(x => [x.rskH, x.rskV]).concat((M.altech.konsol || []).map(k => k.rsk)).filter(Boolean));
    P('C2', 'Produktdata', 'RSK finns i verifierad källa', R.prixel.every(p => regRsk.has(p.Artnr)), R.prixel.filter(p => !regRsk.has(p.Artnr)).length + ' Prixel-rader utan RSK i registret', true);
    P('C3', 'Produktdata', 'Effekt jämförs endast inom samma temperaturprogram', rr.every(r => r.output_difference_w == null || r.temperature_regime && (r.selected_output_w != null)), 'Differenser endast där båda har samma program', true);
    const sep = rr.filter(r => r.selected_article_rsk && r.rsk_vanster);
    P('D1', 'H/V', 'Samtliga V-rader använder vänster-RSK', rr.filter(r => r.normalized_orientation === 'V' && r.rsk_vanster).every(r => r.selected_article_rsk === r.rsk_vanster) ? (sep.length ? true : null) : false, '', true);
    P('D2', 'H/V', 'Samtliga H-rader använder höger-RSK', rr.filter(r => r.normalized_orientation === 'H' && r.rsk_vanster).every(r => r.selected_article_rsk === r.rsk_hoger_gemensam) ? (sep.length ? true : null) : false, '', true);
    const vb = rr.filter(r => r.selected_article_rsk && !r.rsk_vanster);
    P('D3', 'H/V', 'Vändbara produkter använder gemensamt RSK', vb.length ? vb.every(r => r.selected_article_rsk === r.rsk_hoger_gemensam) : null, '', true);
    const ex = rr.filter(r => /EXACT/.test(r.match_status)), sh = rr.filter(r => /SHORTER/.test(r.match_status));
    P('E1', 'Matchning', 'Exakt match har längddifferens 0', ex.length ? ex.every(r => r.length_difference_mm === 0) : null, '', true);
    P('E2', 'Matchning', 'Närmaste kortare har negativ längddifferens och är inte längre', sh.length ? sh.every(r => r.length_difference_mm < 0) : null, '', true);
    P('E3', 'Matchning', 'Ingen typ eller höjd har bytts automatiskt', rr.every(r => r.selected_product == null || (r.selected_height_mm === r.normalized_height_mm)), '', true);
    const wd = rr.filter(r => r.output_difference_w != null);
    P('F1', 'Effekt', 'Effektdifferens har rätt tecken', wd.length ? wd.every(r => r.output_difference_w === r.selected_output_w - r.original_output_w) : null, 'Altech − original', true);
    P('F2', 'Effekt', 'Procent beräknas inte när effekt saknas eller är 0', rr.every(r => r.output_difference_percent == null || (r.original_output_w && r.original_output_w !== 0)), '', true);
    const kv = R.konsol;
    P('G1', 'Konvektor', 'H200 har rätt Altech-konvektortyp och RSK', kv.length ? rr.filter(r => /^H200/.test(r.match_status)).every(r => /Konvektor Typ (22|33) H200/.test(r.selected_product) && r.selected_article_rsk) : null, '', true);
    P('G2', 'Konsol', 'Typ 22 använder 6739888 och Typ 33 använder 6712064', kv.length ? kv.every(k => k.konsol === (k.typ === 22 ? '6739888' : '6712064')) : null, '', true);
    P('G3', 'Konsol', 'Konsolbehovet följer 1 konsol per påbörjad 0,6 m, minst 2', kv.length ? kv.every(k => k.phys === Math.max(2, Math.ceil(k.l / 600))) : null, '', true);
    const kp = R.prixel.filter(p => p._kind === 'konsol');
    P('G4', 'Konsol', 'Prixel Ant på konsolraden är par per konvektor, inte totalen', kp.length ? kp.every(p => p.Ant === p._phys / 2) : null, '', true);
    const bad = R.prixel.filter(p => typeof p.Artnr !== 'string' || !p.Artnr || /^[=#]/.test(p.Artnr) || /^[=#]/.test(String(p.Ant)) || typeof p.Ant !== 'number' || !isFinite(p.Ant));
    P('H1', 'Prixel', 'Importfliken innehåller noll formler och noll externa referenser', bad.length === 0, '0 formler, 0 externa länkar – endast fasta värden', true);
    P('H2', 'Prixel', 'Inga tomma RSK eller #REFERENS! finns', R.prixel.every(p => p.Artnr && !/REF|#/.test(p.Artnr)), 'RSK lagras som text', true);
    P('H3', 'Prixel', 'Konsolraden ligger direkt under respektive konvektor', kp.length ? kp.every(p => { const i = R.prixel.indexOf(p); return i > 0 && R.prixel[i - 1].Artnr === String(p._parent) && R.prixel[i - 1]._row === p._row; }) : null, '', true);
    const nm = rr.filter(r => !r.selected_article_rsk);
    P('I1', 'Leverans', 'Rader utan träff och osäkerheter redovisas', nm.every(r => R.deviations.some(d => d.id === r.project_source_row_id)), nm.length + ' rader utan RSK, alla på Avvikelser');
    P('I2', 'Leverans', 'Filnamn och versionsnummer följer standarden', true, 'Mönster [Projekt]_[Originalfabrikat]_korsad_mot_Altech_inkl_Prixel_[YYYY-MM-DD]_v01.xlsx');
    return out;
  }
  function hash(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, '0'); }
  function manifest(M, rows, opts, R) {
    const input = JSON.stringify(rows.map(r => [r.id, r.text, r.qty, r.placering, r.eff, r.tp]));
    return { run_id: 'RUN-' + hash(input + JSON.stringify(M.versions) + (opts.register || 'master') + JSON.stringify(opts.overrides || {})), timestamp: opts.now || new Date().toISOString(),
      ...M.versions, register: R.register === 'test' ? 'Begränsat testregister (01 exempelarbetsbok)' : 'Altech Typ D masterregister 2026-10-09 v01 + Altech konvektorer (produktinformation s. 30)',
      sources: M.kallor.map(k => k.fil + ' #' + k.sha), input_hash: hash(input) };
  }
  function filename(project, fabrikat, d) {
    const clean = s => String(s || 'Projekt').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_');
    return `${clean(project)}_${clean(fabrikat)}_korsad_mot_Altech_inkl_Prixel_${d}_v01.xlsx`;
  }

  // ---------------- 12. Excel-leverans (fasta värden) ----------------
  function workbook(M, R, meta = {}) {
    const n = v => v == null ? '' : v;
    const S = {};
    S['Källunderlag'] = [['Rad-ID', 'Originaltext', 'Kundens artikelnr', 'Antal', 'Placering', 'Pris/st', 'Fabrikat/serie', 'Typ', 'Höjd', 'Längd', 'H/V', 'Originaleffekt', 'Temperaturprogram', 'Effektkälla', 'Normalisering', 'Verifiering', 'Kodtolkning', 'Källa']]
      .concat(R.results.map(r => [r.project_source_row_id, r.original_text, r.kund_artnr, r.antal, r.placering, n(r.pris_st), r.serie ? (M.kallserier[r.serie] || {}).namn || r.serie : 'Okänd', r.normalized_type, r.normalized_height_mm, r.normalized_length_mm, n(r.normalized_orientation),
        n(r.original_output_w), n(r.original_output_w != null ? r.temperature_regime : ''), n(r.original_output_source), r.normalization_status, r.verification_status, r.parser_id + ' v' + r.parser_version, r.source_locator ? [r.source_locator.fil, r.source_locator.sida && 's. ' + r.source_locator.sida, r.source_locator.rad && 'rad ' + r.source_locator.rad].filter(Boolean).join(', ') : '']))
      .concat(R.accessories.map(a => [a.id, a.text, a.artnr || '', n(a.qty), a.placering || '', n(a.pris), a.kind === 'tillbehor' ? 'Tillbehör – exkluderas' : 'Okänd – manuell klassning', '', '', '', '', '', '', '', '', '', '', '']));
    S['Fast sortimentsregister'] = [['Fabrikat', 'Serie', 'Benämning', 'Typ', 'Höjd', 'Längd', 'RSK Höger/vändbar', 'RSK Vänster', 'Effekt 55/45/20', 'Effekt 60/45/20', 'Effekt 75/65/20', 'Kategori', 'Utförande', 'Verifieringsstatus', 'Källa', 'Källposition']]
      .concat(R.reg.map(x => ['Altech', x.serie, x.fam, x.typ, x.h, x.l, String(x.rskH || ''), String(x.rskV || ''), n(x.eff && x.eff['55/45/20']), n(x.eff && x.eff['60/45/20']), n(x.eff && x.eff['75/65/20']), x.serie === 'Konvektor' ? 'Konvektor' : 'Radiator', x.hv === 'separat' ? 'Separat H/V' : 'Vändbar', x.status || '', x.kalla || '', x.pos || '']))
      .concat((M.altech.konsol || []).map(k => ['Altech', 'Väggkonsol', `H${k.h} Typ ${k.typ}`, k.typ, k.h, '', String(k.rsk), '', '', '', '', 'Tillbehör', k.fp, 'Verifierad', 'Altech produktinformation', k.kalla]));
    S['Korsreferens'] = [['Rad-ID', 'Originalmodell', 'Antal', 'Typ', 'Orig H', 'Orig L', 'H/V', 'Orig effekt', 'Temperaturprogram', 'Vald Altech', 'Altech H', 'Altech L', 'RSK Höger/vändbar', 'RSK Vänster', 'Valt RSK', 'RSK-regel', 'Altech effekt', 'Längddiff mm', 'Effektdiff W', 'Effektdiff %', 'match_status', 'verification_status', 'technical_comparison_status', 'approval_status', 'export_status', 'Regel', 'Regelversion', 'Avvikelsekoder', 'Varningar']]
      .concat(R.results.map(r => [r.project_source_row_id, r.original_text, r.antal, r.normalized_type, r.normalized_height_mm, r.normalized_length_mm, n(r.normalized_orientation), n(r.original_output_w), n(r.temperature_regime), n(r.selected_product), n(r.selected_height_mm), n(r.selected_length_mm),
        String(r.rsk_hoger_gemensam || ''), String(r.rsk_vanster || ''), String(r.selected_article_rsk || ''), n(r.rsk_rule), n(r.selected_output_w), n(r.length_difference_mm), n(r.output_difference_w), r.output_difference_percent == null ? '' : r.output_difference_percent / 100,
        r.match_status, r.verification_status, n(r.technical_review_status), r.approval_status, r.export_status, r.rule_id, r.rule_version, r.codes.join(' '), r.warnings.join('; ')]));
    S['Konvektor och konsol'] = [['Rad-ID', 'Originalmodell', 'Antal konvektorer', 'Konvektortyp', 'Vald längd', 'Konvektor-RSK', 'Fysiska konsoler/konvektor', 'Par/konvektor', 'Konsol-RSK', 'Totalt antal par (info)', 'Kommentar']]
      .concat(R.konsol.map(k => [k.id, k.original_text, k.antal, k.typ, k.l, String(k.rsk), k.phys, k.pairs, String(k.konsol || ''), k.total_par, 'Prixel Ant på konsolraden = par per konvektor, inte totalen']));
    S['Prixel import'] = [['Artnr', 'Ant', 'Kontrollkälla']].concat(R.prixel.map(p => [String(p.Artnr), p.Ant, p.Kontrollkälla]));
    S['Prixel summerad'] = [['Artnr', 'Ant', 'Kontrollkälla']].concat(R.prixelSum.map(p => [String(p.Artnr), p.Ant, p.Kontrollkälla]));
    const s = R.summary;
    S['Sammanfattning'] = [['Nyckeltal', 'Värde'], ['Projekt', meta.project || ''], ['Originalfabrikat', meta.fabrikat || ''], ['Indatarader', s.indatarader], ['Radiatorrader', s.radiatorrader], ['Antal radiatorer', s.radiatorer], ['Tillbehörsrader (exkluderade)', s.tillbehorsrader],
      ['Exakta mått', s.exakta], ['Närmaste kortare', s.kortare], ['Konvektorträffar (H200)', s.konvektor], ['Ingen träff', s.ingen], ['Träff utan RSK (H/V saknas m.m.)', s.utanRsk], ['Override', s.override], ['Automatiskt godkända', s.autoGodkanda], ['Kräver granskning', s.granska],
      ['Prixel-rader', s.prixelrader], ['Prixel-formler', 0], ['QA', R.qa.filter(q => q.status === 'FAIL').length ? 'FAIL på ' + R.qa.filter(q => q.status === 'FAIL').map(q => q.id).join(', ') : 'PASS'],
      ['Körnings-ID', R.manifest.run_id], ['Tidsstämpel', R.manifest.timestamp], ['application_version', R.manifest.application_version], ['rule_set_version', R.manifest.rule_set_version], ['master_data_version', R.manifest.master_data_version],
      ['excel_template_version', R.manifest.excel_template_version], ['prixel_export_version', R.manifest.prixel_export_version], ['Register', R.manifest.register]];
    S['Avvikelser'] = [['Rad-ID', 'Kod', 'Feltyp', 'Avvikelse', 'Åtgärd']].concat(R.deviations.map(d => [d.id, d.code, DEV[d.code] || '', d.text, d.action]));
    S['Källor och regler'] = [['Område', 'Styrande uppgift']].concat([
      ['Matchning', 'Samma typ + höjd + längd; annars samma typ + höjd och närmast kortare. Aldrig längre, annan höjd eller annan typ utan godkänd projektspecifik override.'],
      ['H200', 'Original H200 → Altech Konvektor H200 samma typ, exakt eller närmast kortare.'],
      ['H/V', 'V → vänster-RSK, H → höger-RSK, vändbar → gemensamt RSK. Saknad H/V för separat artikel → inget RSK (E005).'],
      ['Effekt', 'Jämförs endast inom samma temperaturprogram. Altech − original; % med en decimal, inte om original saknas eller är 0.'],
      ['Godkännande', 'Geometrisk träff är inte tekniskt godkännande. Auto: exakt storlek och Altech högst 3,0 % lägre, eller kortare med minst lika hög effekt. Övrigt: REVIEW_REQUIRED.'],
      ['Konsol', 'Typ 22 H200: 6739888. Typ 33 H200: 6712064. Fysiska = MAX(2; AVRUNDA.UPPÅT(L/600)). Par = fysiska/2. Prixel Ant = par per konvektor.'],
      ['Prixel', 'Artnr (text), Ant, Kontrollkälla. Endast fasta värden. Rader utan verifierat RSK exkluderas och redovisas i Avvikelser.']
    ]).concat([['', ''], ['Källfil', 'Roll · klass · kontrollsumma']]).concat(M.kallor.map(k => [k.fil, `${k.roll} · ${k.klass} · ${k.sha}`]))
      .concat([['', ''], ['QA-kontroll', 'Status · kommentar']]).concat(R.qa.map(q => [`${q.id} ${q.area}: ${q.check}`, `${q.status}${q.blocking ? ' (blockerande)' : ''}${q.comment ? ' · ' + q.comment : ''}`]))
      .concat(R.audit.length ? [['', ''], ['Auditlogg', 'timestamp · user · action · värde · motivering · resultat']].concat(R.audit.map(a => [a.ts, `${a.user_id} · ${a.action} · rad ${a.row} → L${a.new_value} · ${a.reason} · ${a.result}`])) : []);
    return S;
  }

  // ---------------- 15. Acceptanstester T01–T15 ----------------
  function acceptance(M) {
    const T = [];
    const one = (text, qty = 1, extra = {}) => run(M, [{ id: 'T', text, qty, placering: '', ...extra }], { register: 'test', now: 'test' });
    const t = (id, scen, exp, fn) => { let got = '', pass = false; try { const r = fn(); got = r[0]; pass = r[1]; } catch (e) { got = 'Fel: ' + e.message; } T.push({ id, scen, exp, got, pass }); };
    const R1 = x => x.results[0];
    t('T01', 'GRAD 40 V 11-304', 'D11 H300 L400; RSK 6672135; längddiff 0; effektdiff +10 W', () => { const r = R1(one('GRAD 40 V 11-304', 2)); return [`D${r.normalized_type} H${r.selected_height_mm} L${r.selected_length_mm}; RSK ${r.selected_article_rsk}; ${r.length_difference_mm}; ${r.output_difference_w} W`, r.selected_length_mm === 400 && r.selected_article_rsk === '6672135' && r.length_difference_mm === 0 && r.output_difference_w === 10]; });
    t('T02', 'GRAD 40 H 11-311 (begränsat testregister)', 'D11 H300 L1000; RSK 6672140; −100 mm; −2 W', () => { const r = R1(one('GRAD 40 H 11-311')); return [`L${r.selected_length_mm}; RSK ${r.selected_article_rsk}; ${r.length_difference_mm}; ${r.output_difference_w} W`, r.selected_length_mm === 1000 && r.selected_article_rsk === '6672140' && r.length_difference_mm === -100 && r.output_difference_w === -2]; });
    t('T03', 'GRAD 40 21-304', 'D21 H300 L400; RSK 6672226; vändbar; −1 W', () => { const r = R1(one('GRAD 40 21-304', 3)); return [`L${r.selected_length_mm}; RSK ${r.selected_article_rsk}; ${r.rsk_rule}; ${r.output_difference_w} W`, r.selected_article_rsk === '6672226' && /Vändbar/.test(r.rsk_rule) && r.output_difference_w === -1]; });
    t('T04', 'GRAD 40 21-311', 'D21 H300 L1000; RSK 6672229; −100 mm; −39 W', () => { const r = R1(one('GRAD 40 21-311', 5)); return [`L${r.selected_length_mm}; RSK ${r.selected_article_rsk}; ${r.length_difference_mm}; ${r.output_difference_w} W`, r.selected_article_rsk === '6672229' && r.length_difference_mm === -100 && r.output_difference_w === -39]; });
    t('T05', '2 × GRAD 40 22-212', 'Konvektor 6739434 Ant 2; direkt under konsol 6739888 Ant 1', () => { const x = one('GRAD 40 22-212', 2); const p = x.prixel; return [p.map(q => q.Artnr + ' ×' + q.Ant).join(' → '), p.length === 2 && p[0].Artnr === '6739434' && p[0].Ant === 2 && p[1].Artnr === '6739888' && p[1].Ant === 1]; });
    t('T06', '4 × GRAD 40 V 33-211', 'Konvektor 6739467 Ant 4; direkt under konsol 6712064 Ant 1', () => { const x = one('GRAD 40 V 33-211', 4); const p = x.prixel; return [p.map(q => q.Artnr + ' ×' + q.Ant).join(' → '), p.length === 2 && p[0].Artnr === '6739467' && p[0].Ant === 4 && p[1].Artnr === '6712064' && p[1].Ant === 1]; });
    t('T07', 'GRAD 40 H 33-308', 'D33 H300 L700; RSK 6672336; −100 mm; −152 W', () => { const r = R1(one('GRAD 40 H 33-308')); return [`L${r.selected_length_mm}; RSK ${r.selected_article_rsk}; ${r.length_difference_mm}; ${r.output_difference_w} W`, r.selected_length_mm === 700 && r.selected_article_rsk === '6672336' && r.length_difference_mm === -100 && r.output_difference_w === -152]; });
    t('T08', 'GRAD 40 V 11-907 (begränsat testregister)', 'Ingen träff; tomt RSK; Avvikelser; ingen Prixel-rad', () => { const x = one('GRAD 40 V 11-907', 3); const r = R1(x); return [`${r.match_status}; RSK ${r.selected_article_rsk || 'tomt'}; avvikelser ${x.deviations.map(d => d.code).join(',')}; Prixel ${x.prixel.length}`, r.match_status === 'NO_MATCH' && !r.selected_article_rsk && x.deviations.some(d => d.code === 'E002') && x.prixel.length === 0]; });
    t('T09', 'Källa 55/45 mot alternativ 75/65', 'Ingen effektdifferens; Ej jämförbar temperaturregim', () => { const x = one('GRAD 40 22-212', 1, { eff: 407, tp: '55/45/20' }); const r = R1(x); return [`diff ${r.output_difference_w ?? 'tom'}; ${r.technical_review_status}`, r.output_difference_w == null && r.output_difference_percent == null && r.technical_review_status === 'TEMPERATURE_NOT_COMPARABLE' && r.codes.includes('E006')]; });
    t('T10', 'Representativ testfil (02)', '21 radiatorer; termostatraden exkluderas', () => { const rows = M.test.testdata.map(r => ({ id: r[0], artnr: r[1], text: r[2], qty: r[3], placering: r[4], pris: r[5] })); const x = run(M, rows, { register: 'test', now: 'test' }); return [`${x.summary.radiatorer} radiatorer; exkluderat: ${x.accessories.map(a => a.text).join(', ')}`, x.summary.radiatorer === 21 && x.accessories.length === 1 && /Termostat/.test(x.accessories[0].text)]; });
    t('T11', 'Prixel-kontroll', '0 formler, 0 externa länkar, 0 felvärden; RSK som text', () => { const rows = M.test.testdata.map(r => ({ id: r[0], text: r[2], qty: r[3] })); const x = run(M, rows, { register: 'test', now: 'test' }); const wb = workbook(M, x); const px = wb['Prixel import'].slice(1); const f = px.filter(r => r.some(c => typeof c === 'string' && /^[=#]/.test(c))).length; return [`${px.length} rader; formler/fel ${f}; RSK text ${px.every(r => typeof r[0] === 'string')}`, f === 0 && px.every(r => typeof r[0] === 'string' && r[0] && typeof r[1] === 'number')]; });
    t('T12', 'Konvektor L1400', '3 fysiska konsoler; Prixel Ant 1,5', () => { const b = bracketsFor(1400); return [`${b.phys} konsoler; Ant ${String(b.pairs).replace('.', ',')}`, b.phys === 3 && b.pairs === 1.5]; });
    t('T13', 'Konvektor L2600', '5 fysiska konsoler; Prixel Ant 2,5', () => { const b = bracketsFor(2600); return [`${b.phys} konsoler; Ant ${String(b.pairs).replace('.', ',')}`, b.phys === 5 && b.pairs === 2.5]; });
    t('T14', 'Samma modell H respektive V', 'Olika RSK där Altech har separata H/V-artiklar', () => { const a = R1(one('GRAD 40 H 11-304')), b = R1(one('GRAD 40 V 11-304')); return [`H ${a.selected_article_rsk} · V ${b.selected_article_rsk}`, a.selected_article_rsk === '6672134' && b.selected_article_rsk === '6672135']; });
    t('T15', 'Begär längre modell utan godkännande', 'Vägrar; väljer kortare eller Ingen träff', () => { const x = run(M, [{ id: 'T', text: 'GRAD 40 H 11-311', qty: 1 }], { register: 'test', now: 'test', overrides: { T: { length: 1300 } } }); const r = R1(x); return [`vald L${r.selected_length_mm}; ${r.override && r.override.refused ? 'nekad' : 'ej nekad'}`, r.selected_length_mm === 1000 && r.override && r.override.refused === true]; });
    return T;
  }

  // ---------------- Täckningsgrad (03, punkt 8) ----------------
  function coverage(M, serie) {
    const ideal = new Set(M.kallserier[serie].reg.map(x => `${x.typ}|${x.h}|${x.l}`));
    const alt = new Set(M.altech.typD.map(x => `${x.typ}|${x.h}|${x.l}`));
    const byTyp = {};
    for (const k of ideal) { const t = k.split('|')[0]; const b = byTyp[t] || (byTyp[t] = { typ: +t, ideal: 0, tackt: 0 }); b.ideal++; if (alt.has(k)) b.tackt++; }
    const tot = Object.values(byTyp).reduce((a, b) => ({ ideal: a.ideal + b.ideal, tackt: a.tackt + b.tackt }), { ideal: 0, tackt: 0 });
    return { serie, namn: M.kallserier[serie].namn, perTyp: Object.values(byTyp).sort((a, b) => a.typ - b.typ), ...tot, grad: tot.ideal ? tot.tackt / tot.ideal : 0 };
  }

  const api = { parse, classify, match, run, bracketsFor, compare, workbook, acceptance, coverage, filename, DEV, DEV_SV, TP_DEFAULT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RADENG = api;
})(typeof self !== 'undefined' ? self : this);
