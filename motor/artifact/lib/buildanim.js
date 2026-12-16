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

  // fas 2: den riktiga byggnaden byggs upp – element för element, nerifrån och upp
  async function play(host, src, opt = {}) {
    let THREE; try { THREE = await loadThree(); } catch (e) { close(); return; }
    close(); overlay(host); clearInterval(logIv); set('.log', ''); set('.tt', opt.title || 'Byggnaden byggs upp');
    const toThree = opt.toThree || (p => { const e = new Float32Array(p.length); for (let i = 0; i < p.length; i += 3) { e[i] = p[i]; e[i + 1] = p[i + 2]; e[i + 2] = -p[i + 1]; } return e; });
    // 1. elementen med egen underkant, mitt och utbredning
    const items = [];
    for (const f of src) for (const m of f.meshes || []) { const r = RANK(m.cat); if (r < 0 || !m.pos || !m.idx || !m.idx.length) continue;
      const P = toThree(m.pos); let x0 = 1e18, y0 = 1e18, z0 = 1e18, x1 = -1e18, y1 = -1e18, z1 = -1e18;
      for (let i = 0; i < P.length; i += 3) { const x = P[i], y = P[i + 1], z = P[i + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
      items.push({ P, I: m.idx, c: m.col || [0.7, 0.7, 0.7, 1], r, mn: y0, mx: y1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, ext: Math.max(x1 - x0, z1 - z0), bb: [x0, y0, z0, x1, y1, z1] }); }
    if (!items.length) { close(); return; }
    // 2. husets kropp: väggarnas utbredning (tomt, mark och terräng räknas inte), robust mot enstaka avvikare
    const q = (arr, p) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1))))]; };
    const core = items.filter(i => i.r === 2).length > 20 ? items.filter(i => i.r === 2) : items.filter(i => i.r !== 6);
    const bx0 = q(core.map(i => i.bb[0]), 0.01), bx1 = q(core.map(i => i.bb[3]), 0.99), bz0 = q(core.map(i => i.bb[2]), 0.01), bz1 = q(core.map(i => i.bb[5]), 0.99);
    const span = Math.max(bx1 - bx0, bz1 - bz0) || 10;
    const keep = items.filter(i => i.ext < span * 1.6 && i.cx > bx0 - span * 0.4 && i.cx < bx1 + span * 0.4 && i.cz > bz0 - span * 0.4 && i.cz < bz1 + span * 0.4);
    const ys = keep.filter(i => i.r !== 6).map(i => i.mn), tops = keep.map(i => i.mx);
    const Y0 = q(ys, 0.005), Y1 = q(tops, 0.995); const H = Math.max(1, Y1 - Y0);
    // 3. tidslinje: höjdband (≈ våningar) × ordning (bjälklag → stomme → väggar → fönster/dörrar → trappor → tak), inom
    //    varje steg svepande längs huset; installationer sist
    const nb = Math.max(3, Math.min(16, Math.round(H / 3.2) || 6)); const bh = H / nb + 1e-6;
    keep.forEach(i => { i.band = i.r === 6 ? nb : Math.min(nb - 1, Math.max(0, Math.floor((i.mn - Y0) / bh))); });
    const T = reduce() ? 0.01 : Math.min(60, Math.max(22, 10 + nb * 3.2)); const inst = keep.some(i => i.r === 6);
    const slot = (inst ? T * 0.84 : T * 0.97) / nb; const SH = [[0, 0.22], [0.12, 0.3], [0.25, 0.42], [0.58, 0.2], [0.68, 0.22], [0.78, 0.2]];
    const G = new Map(); for (const i of keep) { const k = i.band + '|' + i.r; (G.get(k) || G.set(k, []).get(k)).push(i); }
    for (const [k, arr] of G) { const [band, r] = k.split('|').map(Number); arr.sort((a, b) => (a.cx + a.cz) - (b.cx + b.cz));
      const start = r === 6 ? T * 0.85 : band * slot + slot * SH[r][0], win = r === 6 ? T * 0.13 : slot * SH[r][1];
      arr.forEach((i, n) => { i.t0 = start + win * (arr.length > 1 ? n / (arr.length - 1) : 0); i.d = Math.min(1.4, Math.max(0.45, win / Math.max(1, arr.length) * 10)); }); }
    // 4. geometri per grupp med starttid och underkant per hörn – shadern reser varje element från sin egen underkant
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x00182a);
    scene.add(new THREE.HemisphereLight(0xdff3ff, 0x0b2233, 0.95)); const sun = new THREE.DirectionalLight(0xffffff, 0.75); sun.position.set(1, 2, 1.3); scene.add(sun);
    const uTime = { value: 0 }; const meshes = [];
    for (const [k, arr] of G) { const r = +k.split('|')[1]; let nv = 0, ni = 0; for (const i of arr) { nv += i.P.length; ni += i.I.length; }
      const pos = new Float32Array(nv), col = new Float32Array(nv), aT = new Float32Array(nv / 3), aD = new Float32Array(nv / 3), aB = new Float32Array(nv / 3), idx = new Uint32Array(ni); let ov_ = 0, oi = 0;
      for (const i of arr) { pos.set(i.P, ov_); const base = ov_ / 3; for (let v = 0; v < i.P.length; v += 3) { col[ov_ + v] = i.c[0]; col[ov_ + v + 1] = i.c[1]; col[ov_ + v + 2] = i.c[2]; const w = (ov_ + v) / 3; aT[w] = i.t0; aD[w] = i.d; aB[w] = i.mn; }
        for (let j = 0; j < i.I.length; j++) idx[oi + j] = i.I[j] + base; ov_ += i.P.length; oi += i.I.length; i.P = null; }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setAttribute('aT', new THREE.BufferAttribute(aT, 1)); geo.setAttribute('aD', new THREE.BufferAttribute(aD, 1)); geo.setAttribute('aB', new THREE.BufferAttribute(aB, 1)); geo.setIndex(new THREE.BufferAttribute(idx, 1)); geo.computeVertexNormals();
      const glass = r === 3; const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: r === 6 ? 0.4 : 0.05, side: THREE.DoubleSide, transparent: glass, opacity: glass ? 0.6 : 1 });
      mat.onBeforeCompile = sh => { sh.uniforms.uTime = uTime;
        sh.vertexShader = 'uniform float uTime;\nattribute float aT;\nattribute float aD;\nattribute float aB;\nvarying float vK;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nfloat k0 = clamp((uTime - aT) / aD, 0.0, 1.0);\nvK = k0;\nfloat ke = 1.0 - pow(1.0 - k0, 3.0);\ntransformed.y = aB + (transformed.y - aB) * max(ke, 0.002);');
        sh.fragmentShader = 'varying float vK;\n' + sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\nif (vK < 0.005) discard;\ngl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.0, 0.68, 0.94), (1.0 - smoothstep(0.55, 1.0, vK)) * 0.75);'); };
      const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.userData = { band: +k.split('|')[0], r }; scene.add(mesh); meshes.push(mesh); }
    // 5. kamera inramad på huskroppen, bilden lyft över texten i nederkant
    const cx = (bx0 + bx1) / 2, cz = (bz0 + bz1) / 2; const rad = 0.5 * Math.hypot(bx1 - bx0, bz1 - bz0, H);
    const grid = new THREE.GridHelper(span * 2.2, 36, 0x00aeef, 0x0e3550); grid.position.set(cx, Y0 - 0.02, cz); grid.material.transparent = true; grid.material.opacity = 0.45; scene.add(grid);
    const cam = new THREE.PerspectiveCamera(36, 1, rad / 200, rad * 30); scene.fog = new THREE.Fog(0x00182a, rad * 2.5, rad * 7);
    renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    ov.insertBefore(renderer.domElement, ov.querySelector('.btns')); const bp = ov.querySelector('.bp'); if (bp) bp.style.opacity = 0.25;
    let W = 1, Hh = 1; const resize = () => { if (!ov || !renderer) return; W = ov.clientWidth; Hh = ov.clientHeight; renderer.setSize(W, Hh, false); cam.aspect = W / Math.max(1, Hh); cam.setViewOffset(W, Hh, 0, Hh * 0.14, W, Hh); cam.updateProjectionMatrix(); };
    resize(); const ro = new ResizeObserver(resize); ro.observe(ov);
    const fitDist = () => { const vf = cam.fov * Math.PI / 360, hf = Math.atan(Math.tan(vf) * cam.aspect); return rad / Math.sin(Math.min(vf, hf)) * 1.08; };
    let t = 0, last = 0, lastSt = '', done = false;   // tiden stegas per bildruta (max 1/20 s) så att hela bygget syns även på en långsam dator
    const frame = now => {
      if (!ov) { ro.disconnect(); return; }
      t += last ? Math.min(0.05, (now - last) / 1000) : 0; last = now; uTime.value = t; const p = Math.min(1, t / T);
      const bandNow = Math.min(nb - 1, Math.floor(t / slot)); const within = (t - bandNow * slot) / slot;
      const stepIdx = SH.findIndex((s, i) => within >= s[0] && (i === SH.length - 1 || within < SH[i + 1][0])); const r = t > T * 0.85 && inst ? 6 : Math.max(0, stepIdx);
      const s = r === 6 ? 'Installationer' : `Nivå ${bandNow + 1} av ${nb} · +${(bandNow * bh).toFixed(1).replace('.', ',')} m · ${STEP[r]}`; if (!done && s !== lastSt) { set('.st', s); lastSt = s; }
      const b = ov.querySelector('.bar i'); if (b) b.style.width = (p * 100) + '%';
      const ang = -0.9 + p * 1.15 + (done ? (t - T) * 0.06 : 0); const D = fitDist(); const topNow = Y0 + Math.min(H, (bandNow + within) * bh);
      const ty = Y0 + H * 0.45 + (topNow - (Y0 + H * 0.45)) * 0.25; const elev = 0.42 + 0.1 * p;
      cam.position.set(cx + Math.cos(ang) * D * Math.cos(elev), ty + D * Math.sin(elev), cz + Math.sin(ang) * D * Math.cos(elev)); cam.lookAt(cx, ty, cz);
      renderer.render(scene, cam);
      if (p >= 1 && !done) { done = true; set('.tt', opt.doneTitle || 'Byggnaden är inläst'); set('.st', opt.doneText || ''); if (opt.figures) set('.bfig', opt.figures.map(([v, l]) => `<div>${v}<small>${l}</small></div>`).join(''), true);
        const bs = ov.querySelector('.btns'); bs.innerHTML = '<button class="again">Spela igen</button><button class="go">Visa projektet</button>'; bs.querySelector('.go').onclick = () => close(); bs.querySelector('.again').onclick = () => play(host, src, opt);
        if (opt.autoClose) setTimeout(() => { if (ov && done && !ov.matches(':hover')) close(); }, opt.autoClose); }
      raf = requestAnimationFrame(frame);
    };
    cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  }
  window.BUILDANIM = { waiting, play, close, rank: RANK };
})();
