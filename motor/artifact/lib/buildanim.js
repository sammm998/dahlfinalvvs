/* buildanim.js – byggnationsanimering för Projektering (IFC).
   När en IFC laddas upp visas först en ritningsvy med inläsningsloggen, och när geometrin är läst byggs den riktiga
   byggnaden upp våning för våning: bjälklag, stomme, väggar, fönster och dörrar, tak – sist installationerna.
   Kameran går långsamt runt huset. Three.js (r128) laddas från jsDelivr första gången. */
(function () {
  const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js';
  let three = null;
  // three.js r128 följer med portalen (lib/three.min.js); jsDelivr är reserv
  const tag = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = () => window.THREE ? res(window.THREE) : rej(); s.onerror = rej; document.head.appendChild(s); });
  const loadThree = () => window.THREE ? Promise.resolve(window.THREE) : (three = three || tag('lib/three.min.js').catch(() => tag(THREE_URL)).catch(() => { three = null; throw new Error('three.js kunde inte laddas'); }));
  const reduce = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const RANK = c => { c = String(c || '').toLowerCase(); if (c.startsWith('i:')) return 6;
    if (/slab|floor|footing|plate|ground/.test(c)) return 0; if (/column|beam|member|struct/.test(c)) return 1; if (/wall|curtain/.test(c)) return 2;
    if (/window|door|glass|opening/.test(c)) return 3; if (/stair|railing|ramp|ceiling|covering/.test(c)) return 4; if (/roof/.test(c)) return 5;
    if (/space|furniture|terminal/.test(c)) return -1; return 4; };
  const STEP = ['bjälklag', 'stomme', 'väggar', 'fönster och dörrar', 'trappor och undertak', 'tak', 'installationer'];
  const ease = t => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
  let ov = null, raf = 0, logIv = 0, renderer = null;

  function overlay(host) {
    if (ov) return ov;
    ov = document.createElement('div'); ov.className = 'bA';
    ov.innerHTML = `<style>
      .bA{position:absolute;inset:0;z-index:20;background:#00182a;color:#e7f0f6;display:flex;flex-direction:column;overflow:hidden;font-family:var(--text,system-ui)}
      .bA canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
      .bA .bp{position:absolute;inset:0;background-image:linear-gradient(rgba(0,174,239,.13) 1px,transparent 1px),linear-gradient(90deg,rgba(0,174,239,.13) 1px,transparent 1px),linear-gradient(rgba(0,174,239,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(0,174,239,.06) 1px,transparent 1px);background-size:120px 120px,120px 120px,24px 24px,24px 24px;transition:opacity .8s}
      .bA .scan{position:absolute;left:0;right:0;height:120px;background:linear-gradient(transparent,rgba(0,174,239,.18),transparent);animation:bAs 2.6s linear infinite}
      @keyframes bAs{from{top:-120px}to{top:100%}}
      .bA .cap{position:relative;z-index:2;margin-top:auto;padding:clamp(16px,3vw,32px);background:linear-gradient(transparent,rgba(0,24,42,.92) 40%)}
      .bA h2{font:800 clamp(26px,3.6vw,44px)/1.05 var(--display,system-ui);color:#fff;margin:0}
      .bA .st{color:#00AEEF;font:600 16px var(--display,system-ui);margin-top:8px;min-height:22px}
      .bA .bar{height:4px;background:rgba(255,255,255,.14);border-radius:2px;margin-top:14px;max-width:640px}.bA .bar i{display:block;height:100%;width:0;background:#00AEEF;border-radius:2px;transition:width .2s}
      .bA .log{font:12.5px/1.45 ui-monospace,Menlo,monospace;color:#8fb3c9;margin-top:10px;max-height:5.8em;overflow:hidden;white-space:pre-wrap;max-width:760px}
      .bA .btns{position:absolute;top:14px;right:14px;z-index:3;display:flex;gap:8px}
      .bA .btns button{background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.22);border-radius:8px;min-height:40px;padding:0 14px;font:600 14px var(--text,system-ui);cursor:pointer}
      .bA .btns button.go{background:#00AEEF;color:#00182a;border-color:#00AEEF}
      .bA .bfig{display:flex;gap:28px;flex-wrap:wrap;margin-top:12px}.bA .bfig div{font:700 24px var(--display,system-ui);color:#fff}.bA .bfig small{display:block;font:500 12.5px var(--text,system-ui);color:#8fb3c9}
      @media(prefers-reduced-motion:reduce){.bA .scan{animation:none;display:none}}
    </style><div class="bp"><div class="scan"></div></div><div class="btns"><button class="skip">Hoppa över</button></div>
    <div class="cap"><h2 class="tt">Läser in modellen</h2><div class="st">IFC-filen tolkas …</div><div class="bar"><i></i></div><div class="log"></div><div class="bfig"></div></div>`;
    host.style.position = host.style.position || 'relative'; host.appendChild(ov);
    ov.querySelector('.skip').onclick = () => close();
    return ov;
  }
  function close() { cancelAnimationFrame(raf); clearInterval(logIv); if (renderer) { renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss(); renderer = null; } if (ov) { ov.remove(); ov = null; } }
  const set = (sel, v, html) => { const e = ov && ov.querySelector(sel); if (e) e[html ? 'innerHTML' : 'textContent'] = v; };

  // fas 1: medan filen läses – ritningsrutnät och verktygets logg
  function waiting(host, title, readLog) {
    close(); overlay(host); set('.tt', title || 'Läser in modellen');
    let n = 0; clearInterval(logIv);
    logIv = setInterval(() => { const t = (readLog && readLog()) || ''; const lines = t.trim().split('\n').filter(Boolean); set('.log', lines.slice(-4).join('\n'));
      const last = lines[lines.length - 1] || ''; if (last) set('.st', last.replace(/^\s+/, '').slice(0, 110));
      n = Math.min(0.92, n + 0.012); const b = ov && ov.querySelector('.bar i'); if (b) b.style.width = (n * 100) + '%'; }, 300);
  }

  // fas 2: den riktiga byggnaden byggs upp
  async function play(host, src, opt = {}) {
    let THREE; try { THREE = await loadThree(); } catch (e) { close(); return; }
    close(); overlay(host); clearInterval(logIv); set('.log', ''); set('.tt', opt.title || 'Byggnaden byggs upp');
    const toThree = opt.toThree || (p => { const e = new Float32Array(p.length); for (let i = 0; i < p.length; i += 3) { e[i] = p[i]; e[i + 1] = p[i + 2]; e[i + 2] = -p[i + 1]; } return e; });
    // varje element byggs från sin egen underkant: höjdband (≈ våningar) × kategori, så att huset alltid växer nerifrån och upp
    const items = []; let y0 = 1e18, y1 = -1e18; const stoNames = new Set();
    for (const f of src) for (const m of f.meshes || []) { const r = RANK(m.cat); if (r < 0 || !m.pos || !m.idx) continue;
      const P = toThree(m.pos); let mn = 1e18; for (let i = 1; i < P.length; i += 3) if (P[i] < mn) mn = P[i]; items.push({ P, I: m.idx, c: m.col || [0.7, 0.7, 0.7, 1], r, mn }); if (r !== 6) { y0 = Math.min(y0, mn); y1 = Math.max(y1, mn); } if (m.sto) stoNames.add((f.house || '') + m.sto); }
    if (!items.length) { close(); return; }
    const nb = Math.max(3, Math.min(14, stoNames.size || 6)); const bh = Math.max(1e-6, (y1 - y0) / nb + 1e-6);
    const G = new Map(); for (const it of items) { const band = it.r === 6 ? nb : Math.min(nb - 1, Math.floor((it.mn - y0) / bh)); const k = band + '|' + it.r; let g = G.get(k); if (!g) G.set(k, g = { band, r: it.r, parts: [], minY: 1e18, sto: '+' + (Math.max(0, it.mn - y0)).toFixed(1).replace('.', ',') + ' m' }); g.parts.push(it); if (it.mn < g.minY) { g.minY = it.mn; g.sto = '+' + (Math.max(0, it.mn - y0)).toFixed(1).replace('.', ',') + ' m'; } }
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x00182a); scene.fog = new THREE.Fog(0x00182a, 1, 10);
    scene.add(new THREE.HemisphereLight(0xdff3ff, 0x0b2233, 0.9)); const sun = new THREE.DirectionalLight(0xffffff, 0.8); sun.position.set(1, 2, 1.3); scene.add(sun);
    const box = new THREE.Box3(); const groups = [];
    for (const g of G.values()) {
      let nv = 0, ni = 0; for (const p of g.parts) { nv += p.P.length; ni += p.I.length; }
      const pos = new Float32Array(nv), col = new Float32Array(nv), idx = new Uint32Array(ni); let ov_ = 0, oi = 0;
      for (const p of g.parts) { pos.set(p.P, ov_); for (let i = 0; i < p.P.length; i += 3) { pos[ov_ + i + 1] -= g.minY; col[ov_ + i] = p.c[0]; col[ov_ + i + 1] = p.c[1]; col[ov_ + i + 2] = p.c[2]; }
        const base = ov_ / 3; for (let i = 0; i < p.I.length; i++) idx[oi + i] = p.I[i] + base; ov_ += p.P.length; oi += p.I.length; }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(new THREE.BufferAttribute(idx, 1)); geo.computeVertexNormals(); geo.computeBoundingBox();
      const glass = g.r === 3; const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: g.r === 6 ? 0.4 : 0.05, transparent: true, opacity: 0, side: THREE.DoubleSide, emissive: new THREE.Color(0x00aeef), emissiveIntensity: 0.9 });
      const mesh = new THREE.Mesh(geo, mat); mesh.position.y = g.minY; mesh.scale.y = 0.001; mesh.userData = { g, glass }; scene.add(mesh);
      const b = geo.boundingBox.clone(); b.min.y += g.minY; b.max.y += g.minY; box.union(b); groups.push(mesh); g.parts = null;
    }
    // ordning: våningar nerifrån och upp, inom våningen bjälklag → stomme → väggar → fönster → tak; installationer sist
    const stos = [...new Set(groups.filter(m => m.userData.g.r !== 6).map(m => m.userData.g.band))].sort((a, b) => a - b);
    const T = reduce() ? 0.01 : Math.min(16, Math.max(8, 5 + stos.length * 1.2)); const inst = groups.some(m => m.userData.g.r === 6);
    const slot = (inst ? T * 0.78 : T * 0.95) / Math.max(1, stos.length);
    groups.forEach(m => { const g = m.userData.g; if (g.r === 6) { m.userData.t0 = T * 0.8; m.userData.d = T * 0.18; return; }
      const si = stos.indexOf(g.band); m.userData.t0 = si * slot + slot * [0, 0.12, 0.25, 0.55, 0.65, 0.7][g.r] ; m.userData.d = Math.max(0.35, slot * (g.r === 2 ? 0.55 : 0.45)); m.userData.si = si; });
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()); const diag = size.length() || 10;
    scene.fog.near = diag * 0.8; scene.fog.far = diag * 3.2;
    const grid = new THREE.GridHelper(diag * 1.6, 32, 0x00aeef, 0x0e3550); grid.position.set(c.x, box.min.y - 0.02, c.z); grid.material.transparent = true; grid.material.opacity = 0.5; scene.add(grid);
    const cam = new THREE.PerspectiveCamera(38, 1, diag / 200, diag * 10);
    renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    ov.insertBefore(renderer.domElement, ov.querySelector('.btns'));
    const bp = ov.querySelector('.bp'); if (bp) bp.style.opacity = 0.25;
    const resize = () => { if (!ov || !renderer) return; const w = ov.clientWidth, h = ov.clientHeight; renderer.setSize(w, h, false); cam.aspect = w / Math.max(1, h); cam.updateProjectionMatrix(); };
    resize(); const ro = new ResizeObserver(resize); ro.observe(ov);
    let t = 0, last = 0, lastSt = '';   // tiden stegas per bildruta (max 1/20 s) så att hela bygget syns även på en långsam dator
    const frame = now => {
      if (!ov) { ro.disconnect(); return; }
      t += last ? Math.min(0.05, (now - last) / 1000) : 0; last = now; const p = Math.min(1, t / T);
      let topY = box.min.y;
      for (const m of groups) { const u = m.userData; const k = ease((t - u.t0) / u.d); m.scale.y = Math.max(0.001, k); m.material.opacity = u.glass ? 0.55 * k : Math.min(1, k * 1.4);
        m.material.emissiveIntensity = 0.9 * (1 - ease((t - u.t0 - u.d * 0.6) / 0.9)); if (k > 0.02 && u.g.r !== 6) topY = Math.max(topY, u.g.minY + (m.geometry.boundingBox.max.y) * k); }
      const cur = groups.filter(m => t >= m.userData.t0 && t < m.userData.t0 + m.userData.d).sort((a, b) => b.userData.t0 - a.userData.t0)[0];
      if (cur) { const g = cur.userData.g; const s = g.r === 6 ? 'Installationer' : `Nivå ${stos.indexOf(g.band) + 1} av ${stos.length} · ${g.sto} · ${STEP[g.r]}`; if (s !== lastSt) { set('.st', s); lastSt = s; } }
      const b = ov.querySelector('.bar i'); if (b) b.style.width = (p * 100) + '%';
      const ang = -0.75 + p * 1.1 + (p >= 1 ? (t - T) * 0.08 : 0); const R = diag * 1.05; const ty = (box.min.y + Math.max(topY, box.min.y + size.y * 0.25)) / 2;
      cam.position.set(c.x + Math.cos(ang) * R, ty + diag * (0.32 + 0.12 * p), c.z + Math.sin(ang) * R); cam.lookAt(c.x, ty, c.z);
      renderer.render(scene, cam);
      if (p >= 1 && !frame.done) { frame.done = true; set('.tt', opt.doneTitle || 'Byggnaden är inläst'); set('.st', opt.doneText || ''); if (opt.figures) set('.bfig', opt.figures.map(([v, l]) => `<div>${v}<small>${l}</small></div>`).join(''), true);
        const bs = ov.querySelector('.btns'); bs.innerHTML = '<button class="again">Spela igen</button><button class="go">Visa projektet</button>'; bs.querySelector('.go').onclick = () => close(); bs.querySelector('.again').onclick = () => play(host, src, opt);
        if (opt.autoClose) setTimeout(() => { if (ov && frame.done && !ov.matches(':hover')) close(); }, opt.autoClose); }
      raf = requestAnimationFrame(frame);
    };
    cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  }
  window.BUILDANIM = { waiting, play, close, rank: RANK };
})();
