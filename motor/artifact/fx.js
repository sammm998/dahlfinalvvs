/* FX: rörelse och djup i hela portalen. Laddas före app_core och kräver inget av modulerna –
   effekterna kopplas på automatiskt när innehåll ritas, så varje modul får dem utan egen kod.
   Allt stängs av för den som valt reducerad rörelse i sitt operativsystem. */
(function () {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 3D-lutning ----------
     Bara på nyckeltal och kort som uttryckligen märkts, inte på stora tabellkort: där ser lutningen
     fel ut och texten blir svår att läsa. */
  const TILT = '.kpi, .card.tilt, .card.lift';
  function tiltOn(card, e) {
    if (document.documentElement.classList.contains('embed')) return;   // inbäddad: plattformens kort ligger still
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5, py = (e.clientY - r.top) / r.height - 0.5;
    card.style.transform = `perspective(900px) rotateX(${(-py * 5).toFixed(2)}deg) rotateY(${(px * 6).toFixed(2)}deg) translateY(-3px)`;
  }
  if (!reduce) {
    document.addEventListener('pointermove', e => {
      const c = e.target.closest && e.target.closest(TILT); if (c) tiltOn(c, e);
    }, { passive: true });
    document.addEventListener('pointerout', e => {
      const c = e.target.closest && e.target.closest(TILT); if (c) c.style.transform = '';
    }, { passive: true });
  }

  /* ---------- siffror som räknas upp ----------
     Texten delas i tal och mellanliggande tecken, så "0 kr", "2 / 0" och "1 234 kr" räknas upp
     med formatet kvar. Varje element räknas bara en gång. */
  const NUM = /\d[\d\u00a0 ]*\d|\d/g;
  function animateNumbers(el) {
    if (reduce || el.dataset.fxn) return;
    const text = el.textContent;
    const parts = [], nums = [];
    let last = 0, m;
    NUM.lastIndex = 0;
    while ((m = NUM.exec(text))) {
      parts.push(text.slice(last, m.index));
      const raw = m[0], val = +raw.replace(/[\u00a0 ]/g, '');
      if (!isFinite(val)) return;
      nums.push({ val, raw });
      parts.push(null);
      last = m.index + raw.length;
    }
    if (!nums.length || nums.every(n => n.val === 0)) { el.dataset.fxn = '1'; return; }
    parts.push(text.slice(last));
    el.dataset.fxn = '1';
    const grouped = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
    const useGroup = nums.map(n => /[\u00a0 ]/.test(n.raw));
    const t0 = performance.now(), dur = 700;
    (function step(t) {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      let i = 0, out = '';
      for (const p of parts) {
        if (p === null) { const n = Math.round(nums[i].val * e); out += useGroup[i] ? grouped(n) : String(n); i++; }
        else out += p;
      }
      el.textContent = out;
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  }

  const seen = new WeakSet();
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => {
    for (const e of es) if (e.isIntersecting) { animateNumbers(e.target); io.unobserve(e.target); }
  }, { threshold: 0.4 }) : null;

  /* ---------- koppla på effekterna när en modul ritats ---------- */
  function enhance(root) {
    (root || document).querySelectorAll('.kpi .v').forEach(v => {
      if (seen.has(v)) return; seen.add(v);
      if (io) io.observe(v); else animateNumbers(v);
    });
  }
  // Stora tabeller ger många DOM-ändringar: samla ihop dem till ett svep per bildruta.
  let queued = false;
  const run = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; enhance(document); }); };
  if (document.readyState !== 'loading') run(); else document.addEventListener('DOMContentLoaded', run);
  new MutationObserver(run).observe(document.documentElement, { childList: true, subtree: true });

  /* ---------- analysvy vid uppladdning ----------
     Filerna visas som kort i 3D medan de läses, med en skanningsstråle över. Filnamn och storlek är
     verkliga. Stegtexten beskriver vad modulen gör för den filtypen – den rullar och påstår inte att
     ett steg är avklarat, eftersom modulerna inte rapporterar sina delsteg. */
  const STEG = {
    pdf: ['Läser sidorna', 'Tolkar vektorer och text', 'Följer beteckningar och hänvisningar', 'Mäter och mängdar rören'],
    ifc: ['Läser IFC-strukturen', 'Bygger geometrin', 'Delar upp per våning', 'Räknar rum, effekt och rör'],
    csv: ['Läser kolumnerna', 'Tolkar raderna', 'Matchar mot artikelregistret'],
    xlsx: ['Läser bladen', 'Tolkar raderna', 'Matchar mot artikelregistret'],
    dwg: ['Läser CAD-lagren', 'Tolkar geometrin', 'Mäter och mängdar rören'],
    _: ['Läser filen', 'Tolkar innehållet', 'Matchar mot artikelregistret']
  };
  const storlek = b => b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB'
    : b >= 1024 ? Math.round(b / 1024) + ' kB' : b + ' B';
  const ext = n => (String(n).split('.').pop() || '').toLowerCase();

  function analyze(el, files) {
    if (!el) return () => {};
    const list = [...(files || [])];
    const steg = STEG[ext(list[0] && list[0].name)] || STEG._;
    const ov = document.createElement('div');
    ov.className = 'fxan' + (reduce ? ' still' : '');
    ov.addEventListener('click', e => e.stopPropagation());
    ov.innerHTML =
      '<div class="fxan-stage">' +
        list.slice(0, 5).map((f, i) =>
          '<div class="fxan-sheet" style="--i:' + i + '"><b>.' + (ext(f.name) || 'fil') + '</b><span>' +
          String(f.name).replace(/[<>&]/g, '') + '</span><em>' + storlek(f.size || 0) + '</em></div>').join('') +
        (list.length > 5 ? '<div class="fxan-more">+' + (list.length - 5) + ' till</div>' : '') +
        '<div class="fxan-beam"></div>' +
      '</div>' +
      '<div class="fxan-cap"><strong>Analyserar ' + list.length + (list.length === 1 ? ' fil' : ' filer') +
      '</strong><span class="fxan-step">' + steg[0] + '</span></div>';
    el.appendChild(ov);
    el.classList.add('analyzing');
    let i = 0, iv = 0;
    if (!reduce) iv = setInterval(() => { i = (i + 1) % steg.length; const n = ov.querySelector('.fxan-step'); if (n) n.textContent = steg[i]; }, 1400);
    return () => { clearInterval(iv); ov.remove(); el.classList.remove('analyzing'); };
  }

  window.FX = {
    analyze,
    /* Analysläge på uppladdningsytan medan filerna läses. Anropas av APP.dropzone. */
    busy(el, msg) {
      el.classList.add('busy');
      let m = el.querySelector('.fxmsg');
      if (!m) { m = document.createElement('div'); m.className = 'fxmsg'; el.appendChild(m); }
      m.innerHTML = '<i></i>' + (msg || 'Analyserar filerna …');
      return () => { el.classList.remove('busy'); if (m) m.remove(); };
    },
    countUp(el, n, fmt) {
      if (reduce) { el.textContent = fmt(n); return; }
      const t0 = performance.now(), dur = 700;
      (function step(t) {
        const k = Math.min(1, (t - t0) / dur);
        el.textContent = fmt(Math.round(n * (1 - Math.pow(1 - k, 3))));
        if (k < 1) requestAnimationFrame(step);
      })(t0);
    },
    enhance
  };
})();
