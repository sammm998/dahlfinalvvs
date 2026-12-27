/* lib/v3d.js - Dahls 3D-scen. En och samma visning för IFC-modellen, Smart Hangers och Prefab Avlopp.
   Fysikaliskt baserade material (koppar, galvat stål, PP, betong, puts, glas), miljöljus, mjuka skuggor och
   ambient ocklusion när kameran står still. three.js laddas först när en 3D-vy öppnas (lib/three3d.js).
   Enheter i scenen: meter, Y uppåt. Exponeras som window.V3D. */
(function (G) {
'use strict';
const BASE = ((document.currentScript && document.currentScript.src) || location.href).replace(/[^/]*(\?.*)?$/, '');
let laddar = null;
function load() {
  if (G.THREE3D) return Promise.resolve(G.THREE3D);
  return laddar || (laddar = new Promise((ok, fel) => {
    const s = document.createElement('script'); s.src = BASE + 'three3d.js';
    s.onload = () => ok(G.THREE3D); s.onerror = () => { laddar = null; fel(new Error('3D-biblioteket kunde inte laddas')); };
    document.head.appendChild(s);
  }));
}

// ---------------------------------------------------------------- procedurtexturer
function canvasTex(T, size, rita, rep) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'); rita(g, size);
  const t = new T.THREE.CanvasTexture(c); t.wrapS = t.wrapT = T.THREE.RepeatWrapping; if (rep) t.repeat.set(rep, rep); t.anisotropy = 8; return t;
}
function brus(g, n, bas, amp, korn) {
  const d = g.createImageData(n, n);
  for (let i = 0; i < n * n; i++) { const v = bas + (Math.random() - .5) * amp; d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v; d.data[i * 4 + 3] = 255; }
  g.putImageData(d, 0, 0);
  for (let k = 0; k < korn; k++) { const r = Math.random() * n * .04 + 1; g.fillStyle = `rgba(${Math.random() < .5 ? '0,0,0' : '255,255,255'},${Math.random() * .08})`; g.beginPath(); g.arc(Math.random() * n, Math.random() * n, r, 0, 7); g.fill(); }
}

// ---------------------------------------------------------------- materialbibliotek
const MAT_DEF = {
  betong:    { c: 0xb4b1ab, r: .93, m: 0, bump: 'betong', rep: 1.2 },
  puts:      { c: 0xeeebe5, r: .88, m: 0, bump: 'puts', rep: 2 },
  innervagg: { c: 0xf5f4f1, r: .9, m: 0, bump: 'puts', rep: 2 },
  tak:       { c: 0x4a4c50, r: .8, m: 0, bump: 'betong', rep: 3 },
  undertak:  { c: 0xf6f6f3, r: .95, m: 0 },
  golv:      { c: 0xd9d2c5, r: .6, m: 0, bump: 'puts', rep: 4 },
  glas:      { c: 0xbcd3df, r: .04, m: 0, glas: true },
  karm:      { c: 0x3a3c40, r: .45, m: .3 },
  tra:       { c: 0xa47a52, r: .55, m: 0, map: 'tra', rep: 1 },
  stalbalk:  { c: 0x6c7075, r: .5, m: .7 },
  koppar:    { c: 0xc47e52, r: .26, m: 1, bump: 'metall', rep: 6, cc: .2 },
  stal:      { c: 0x34373b, r: .42, m: .55, bump: 'metall', rep: 6 },
  rostfritt: { c: 0xd5d8db, r: .2, m: 1, bump: 'borstad', rep: 4 },
  galv:      { c: 0xc3c7cb, r: .34, m: 1, bump: 'galv', rep: 3 },
  pp:        { c: 0xebebe6, r: .38, m: 0, cc: .35 },
  ppgra:     { c: 0x8e949a, r: .42, m: 0, cc: .3 },
  plat:      { c: 0x6d7176, r: .42, m: .55, bump: 'metall', rep: 2 },
  pe:        { c: 0x1c1d20, r: .42, m: 0, cc: .25 },
  pex:       { c: 0xf0f0ec, r: .35, m: 0, cc: .3 },
  isolering: { c: 0x1e2023, r: .92, m: 0, bump: 'puts', rep: 8 },
  folie:     { c: 0xcdd0d3, r: .5, m: .65, bump: 'folie', rep: 3 },
  ventkanal: { c: 0xc8ccd0, r: .3, m: 1, bump: 'galv', rep: 2 },
  porslin:   { c: 0xf8f8f6, r: .08, m: 0, cc: 1 },
  radiator:  { c: 0xf4f4f2, r: .3, m: .1, cc: .6 },
  gummi:     { c: 0x18191b, r: .85, m: 0 },
  mussling:  { c: 0xb79b5e, r: .3, m: 1 },
  el:        { c: 0x9a8f6a, r: .5, m: .4 },
  sprinkler: { c: 0xb7352b, r: .4, m: .3, cc: .4 },
  ovrigt:    { c: 0xcfcac2, r: .7, m: 0 },
  markering: { c: 0x1f8fff, r: .4, m: 0, emi: 0x0a4ea8 },
};
const BUMP = {
  betong: (g, n) => brus(g, n, 128, 60, 900),
  puts: (g, n) => brus(g, n, 128, 26, 300),
  metall: (g, n) => { brus(g, n, 128, 10, 0); g.globalAlpha = .08; for (let y = 0; y < n; y += 2) { g.fillStyle = Math.random() < .5 ? '#000' : '#fff'; g.fillRect(0, y, n, 1); } g.globalAlpha = 1; },
  borstad: (g, n) => { g.fillStyle = '#808080'; g.fillRect(0, 0, n, n); g.globalAlpha = .12; for (let y = 0; y < n; y++) { g.fillStyle = Math.random() < .5 ? '#000' : '#fff'; g.fillRect(0, y, n, 1); } g.globalAlpha = 1; },
  galv: (g, n) => { g.fillStyle = '#808080'; g.fillRect(0, 0, n, n); for (let k = 0; k < 260; k++) { const v = 90 + Math.random() * 80 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); const x = Math.random() * n, y = Math.random() * n, r = 6 + Math.random() * 26; for (let a = 0; a < 7; a++) { const w = a / 7 * 6.283, rr = r * (.6 + Math.random() * .5); g.lineTo(x + Math.cos(w) * rr, y + Math.sin(w) * rr); } g.fill(); } },
  folie: (g, n) => { brus(g, n, 128, 18, 0); g.strokeStyle = 'rgba(0,0,0,.12)'; for (let k = 0; k < 60; k++) { g.beginPath(); g.moveTo(Math.random() * n, Math.random() * n); g.lineTo(Math.random() * n, Math.random() * n); g.stroke(); } },
};
const MAP = {
  tra: (g, n) => { g.fillStyle = '#a47a52'; g.fillRect(0, 0, n, n); for (let x = 0; x < n; x++) { const v = Math.sin(x * .09 + Math.sin(x * .013) * 4) * 18 + (Math.random() - .5) * 10; g.fillStyle = `rgba(${v > 0 ? '255,230,200' : '60,35,15'},${Math.abs(v) / 120})`; g.fillRect(x, 0, 1, n); } },
};

function makeMats(T) {
  const { THREE } = T; const cache = {};
  const tex = {};
  const get = (key) => {
    if (cache[key]) return cache[key];
    // 'puts#a03020': grundmaterialets yta med modellens egen färg (t.ex. rött plåttak, tegelfasad)
    if (key.includes('#')) { const [b, hex] = key.split('#'); const m = get(b).clone(); m.color = new THREE.Color('#' + hex); m.map = null; m.name = key; return (cache[key] = m); }
    const d = MAT_DEF[key] || MAT_DEF.ovrigt; const o = { color: d.c, roughness: d.r, metalness: d.m, envMapIntensity: d.m > .5 ? 1.15 : .9 };
    if (d.bump) { const t = tex[d.bump] || (tex[d.bump] = canvasTex(T, 256, BUMP[d.bump], 1)); const tt = t.clone(); tt.repeat.set(d.rep || 1, d.rep || 1); tt.needsUpdate = true; o.bumpMap = tt; o.bumpScale = d.m > .5 ? .04 : .12; o.roughnessMap = tt; }
    if (d.map) { const t = canvasTex(T, 256, MAP[d.map], d.rep || 1); t.colorSpace = THREE.SRGBColorSpace; o.map = t; o.color = 0xffffff; }
    if (d.emi) { o.emissive = d.emi; o.emissiveIntensity = .5; }
    let m;
    if (d.glas) m = new THREE.MeshPhysicalMaterial({ ...o, transparent: true, opacity: .28, ior: 1.5, specularIntensity: 1, envMapIntensity: 1.6, depthWrite: false, side: THREE.DoubleSide });
    else if (d.cc) m = new THREE.MeshPhysicalMaterial({ ...o, clearcoat: d.cc, clearcoatRoughness: .25 });
    else m = new THREE.MeshStandardMaterial(o);
    m.name = key; m.side = d.glas ? THREE.DoubleSide : THREE.FrontSide; if (!d.glas) m.side = THREE.DoubleSide;
    // ytskikt ligger an mot bjälklag och väggar: utan förskjutning slåss de om samma pixlar och flimrar nära kameran
    if (/^(undertak|golv|puts)$/.test(key.split('#')[0])) { m.polygonOffset = true; m.polygonOffsetFactor = key.startsWith('undertak') ? -2 : -1; m.polygonOffsetUnits = key.startsWith('undertak') ? -4 : -1; }
    return (cache[key] = m);
  };
  get.color = (hex) => { const k = 'c' + hex; if (cache[k]) return cache[k]; return (cache[k] = new THREE.MeshStandardMaterial({ color: hex, roughness: .65, metalness: 0, side: THREE.DoubleSide })); };
  get.all = () => Object.values(cache);
  return get;
}

// rörmaterial ur namn eller beskrivning
function pipeMat(t) {
  t = String(t || '').toUpperCase();
  const code = (/^[A-ZÅÄÖ]{1,4}\d{0,3}-([A-Z])\d{1,3}-/.exec(t) || [])[1];
  if (code === 'K' || /KOPPAR|COPPER|\bCU\b|EN\s?1057|R290/.test(t)) return 'koppar';
  if (/ROSTFRI|STAINLESS|INOX|\b1\.4\d{3}/.test(t)) return 'rostfritt';
  if (/SPRINK|\bSPR\b/.test(t)) return 'sprinkler';
  if (code === 'S' || code === 'R' || /STÅL|STEEL|MAPRESS|GALV|C-STÅL/.test(t)) return 'stal';
  if (/PEX|\bPE-X|ALUPEX|KOMPOSIT|\bPAL\b/.test(t)) return 'pex';
  if (code && /[PXE]/.test(code) || /\bPP\b|PLAST|PVC|\bPE\b|SPILL|AVLOPP|DAG/.test(t)) return 'pp';
  return 'stal';
}

// ---------------------------------------------------------------- scenen
async function create(el, opt = {}) {
  const T = await load(); const { THREE } = T;
  const mats = makeMats(T);
  const host = document.createElement('div'); host.className = 'v3d'; host.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;border-radius:inherit;touch-action:none';
  el.innerHTML = ''; el.appendChild(host);
  const R = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  R.setPixelRatio(Math.min(G.devicePixelRatio || 1, 2)); R.outputColorSpace = THREE.SRGBColorSpace;
  R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = opt.exposure || .92;
  R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap; R.localClippingEnabled = true;
  host.appendChild(R.domElement); R.domElement.style.cssText = 'display:block;width:100%;height:100%;outline:none';
  const L2 = new T.CSS2DRenderer(); L2.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none'; host.appendChild(L2.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(R); const env = pmrem.fromScene(new T.RoomEnvironment(), .04).texture; scene.environment = env; scene.environmentIntensity = opt.envIntensity || .7;
  scene.background = canvasTex(T, 512, (g, n) => { const gr = g.createLinearGradient(0, 0, 0, n); gr.addColorStop(0, opt.sky || '#cfd9e2'); gr.addColorStop(.55, '#eef1f4'); gr.addColorStop(1, '#f7f6f3'); g.fillStyle = gr; g.fillRect(0, 0, n, n); });
  scene.background.colorSpace = THREE.SRGBColorSpace; scene.background.wrapS = scene.background.wrapT = THREE.ClampToEdgeWrapping;

  const cam = new THREE.PerspectiveCamera(opt.fov || 40, 1, .05, 5000);
  const ctl = new T.OrbitControls(cam, R.domElement); ctl.enableDamping = true; ctl.dampingFactor = .09; ctl.screenSpacePanning = true; ctl.zoomToCursor = true; ctl.maxPolarAngle = Math.PI * .98;

  const hemi = new THREE.HemisphereLight(0xeef3fa, 0xc4baa9, .8); scene.add(hemi);
  const sol = new THREE.DirectionalLight(0xffeedd, 3.1); sol.castShadow = true; sol.shadow.mapSize.set(4096, 4096); sol.shadow.bias = -.0004; sol.shadow.normalBias = .03; sol.shadow.radius = 3; scene.add(sol, sol.target);
  const fyll = new THREE.DirectionalLight(0xdbe6ff, .45); scene.add(fyll);

  const golv = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: .22, transparent: true })); golv.rotation.x = -Math.PI / 2; golv.receiveShadow = true; scene.add(golv);
  const markTex = canvasTex(T, 512, (g, n) => { brus(g, n, 205, 22, 500); const gr = g.createRadialGradient(n / 2, n / 2, n * .18, n / 2, n / 2, n / 2); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,1)'); g.globalCompositeOperation = 'destination-out'; g.fillStyle = gr; g.fillRect(0, 0, n, n); });
  markTex.wrapS = markTex.wrapT = THREE.ClampToEdgeWrapping; markTex.colorSpace = THREE.SRGBColorSpace;
  const mark = new THREE.Mesh(new THREE.CircleGeometry(.5, 96), new THREE.MeshStandardMaterial({ color: 0xd8d4cc, map: markTex, transparent: true, roughness: .96, metalness: 0, depthWrite: false })); mark.rotation.x = -Math.PI / 2; mark.receiveShadow = true; scene.add(mark);
  mark.visible = opt.ground !== false; golv.visible = opt.ground !== false;

  const root = new THREE.Group(); scene.add(root);
  const hl = new THREE.Group(); scene.add(hl);

  // efterbehandling: AO och kantutjämning när bilden står still
  let comp = null, ao = null;
  try {
    comp = new T.EffectComposer(R); comp.addPass(new T.RenderPass(scene, cam));
    ao = new T.GTAOPass(scene, cam, 2, 2); ao.blendIntensity = opt.ao ?? .85; ao.updateGtaoMaterial({ radius: .5, distanceExponent: 1.4, thickness: 1.2, scale: 1, samples: 16 }); ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 }); comp.addPass(ao);
    comp.addPass(new T.OutputPass()); comp.addPass(new T.SMAAPass());
  } catch (e) { comp = null; }

  let w = 2, h = 2, kvar = 0, still = 0, dirty = true, alive = true, foto = opt.foto !== false;
  const size = () => { const r = host.getBoundingClientRect(); w = Math.max(2, r.width | 0); h = Math.max(2, r.height | 0); R.setSize(w, h, false); L2.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); if (comp) { comp.setSize(w, h); comp.setPixelRatio(Math.min(G.devicePixelRatio || 1, 2)); } dirty = true; };
  const ro = new ResizeObserver(size); ro.observe(host); size();
  ctl.addEventListener('change', () => { dirty = true; still = 0; });
  const tick = () => {
    if (!alive) return; requestAnimationFrame(tick);
    const nu = performance.now();
    if (tweens.length) { for (const t of tweens.slice()) { const k = Math.min(1, (nu - t.t0) / t.dur); t.fn(t.ease(k)); if (k >= 1) { tweens.splice(tweens.indexOf(t), 1); t.ok(); } } dirty = true; }
    if (hl.children.length) { const a = .3 + .22 * (1 + Math.sin(nu / 260)); hl.children.forEach(c => { if (c.material && c.material.transparent) c.material.opacity = a; }); dirty = true; }
    const dt = Math.min(.05, (nu - (W.last || nu)) / 1000); W.last = nu; if (W.on) walkStep(dt);
    const moved = W.on ? false : ctl.update();
    if (V.onFrame) V.onFrame();
    if (dirty || moved || kvar > 0) {
      dirty = false; still = performance.now(); kvar = Math.max(0, kvar - 1);
      R.render(scene, cam); L2.render(scene, cam); if (cube) cube.draw(); if (meas.on || meas.list.length) measUpd(); fin = false; return;
    }
    // i gångläget ritas alltid samma bild: annars växlar den mellan vanlig och fotobild varje gång man stannar, och flimrar
    if (!fin && comp && foto && !W.on && performance.now() - still > 180) { comp.render(); fin = true; }
  };
  let fin = false;
  const tweens = [];
  const EASE = { io: k => k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2, out: k => 1 - Math.pow(1 - k, 3), back: k => { const c = 1.4; return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2); }, lin: k => k };
  // en animering: fn(k) anropas varje bildruta med k 0..1; löftet löses när den är klar
  const tween = (dur, fn, ease, delay) => new Promise(ok => { const go = () => tweens.push({ t0: performance.now(), dur: Math.max(1, dur), fn, ease: EASE[ease || 'io'] || ease, ok }); delay ? setTimeout(go, delay) : go(); });
  requestAnimationFrame(tick);

  const box3 = new THREE.Box3();
  function bounds(obj) { box3.makeEmpty(); (obj || root).traverse(o => { if (o.isMesh && o.visible && o.geometry && !o.userData.noFit) { o.geometry.computeBoundingBox(); const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld); box3.union(b); } }); return box3.clone(); }
  function ljus(b) {
    const c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3()), r = Math.max(s.length() / 2, .5);
    sol.position.set(c.x - r * .8, c.y + r * 1.5, c.z + r * 1.0); sol.target.position.copy(c);
    const sc = sol.shadow.camera; sc.left = -r * 1.2; sc.right = r * 1.2; sc.top = r * 1.2; sc.bottom = -r * 1.2; sc.near = .1; sc.far = r * 5; sc.updateProjectionMatrix();
    fyll.position.set(c.x + r, c.y + r * .4, c.z - r * .6);
    golv.position.set(c.x, b.min.y - .002, c.z); golv.scale.setScalar(r * 8); mark.position.set(c.x, b.min.y - .004, c.z); mark.scale.setScalar(r * 2.6);
    cam.near = Math.max(.01, r / 400); cam.far = r * 40; cam.updateProjectionMatrix();
    if (ao) ao.updateGtaoMaterial({ radius: Math.min(2, Math.max(.08, r / 18)) });
  }
  function fit(dir, obj, instant, box) {
    root.updateMatrixWorld(true); const b = box || bounds(obj); if (b.isEmpty()) return; ljus(obj || box ? bounds() : b);
    const c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3()); const r = Math.max(s.length() / 2, .3);
    const d = (dir && dir.clone ? dir : new THREE.Vector3(...(VY[dir] || VY.iso))).normalize();
    const dist = r / Math.sin(cam.fov * Math.PI / 360) * (opt.tight || .82);
    const nyPos = c.clone().addScaledVector(d, dist);
    if (dir === 'top') cam.up.set(0, 0, -1); else cam.up.set(0, 1, 0);
    if (instant || !fitted) { cam.position.copy(nyPos); ctl.target.copy(c); cam.lookAt(c); ctl.update(); dirty = true; fitted = true; return Promise.resolve(); }
    return flyTo(nyPos, c, 1100);
  }
  let fitted = false;
  // kameraåkning: position och mål glider mjukt, med en liten båge uppåt på vägen
  function flyTo(pos, target, dur) {
    const p0 = cam.position.clone(), t0 = ctl.target.clone(); const lyft = p0.distanceTo(pos) * .12;
    return tween(dur || 1000, k => { cam.position.lerpVectors(p0, pos, k); cam.position.y += Math.sin(k * Math.PI) * lyft; ctl.target.lerpVectors(t0, target, k); cam.lookAt(ctl.target); });
  }
  /* Byggs upp: delarna faller på plats i turordning (stomme först, installationer sist) medan ett snitt stiger
     genom byggnaden. ordning(mesh) ger ett tal; lägre kommer först. */
  /* Byggprocessen: huset byggs som på en byggplats. Våning för våning nedifrån gjuts bjälklaget utifrån mitten,
     stommen och väggarna reser sig från golvet, och sist läggs taket. Sedan sätts fönster och dörrar in, ytskikten
     kommer på, installationerna dras och inredningen ställs på plats. fas(m) ger varje del dess fas och våning;
     onFas får veta vad som byggs just nu. Löftet har skip(), som gör klart allt på en gång. */
  const FASER = [
    { k: 'grund', t: 'Grund och bjälklag' }, { k: 'stomme', t: 'Stomme och väggar' }, { k: 'tak', t: 'Tak' },
    { k: 'oppn', t: 'Fönster och dörrar' }, { k: 'yta', t: 'Ytskikt' }, { k: 'inst', t: 'Installationer' }, { k: 'inred', t: 'Inredning' },
  ];
  function fasAv(m) {
    const k = m.userData.kat, mat = m.userData.mat;
    if (k === 'Bjälklag') return mat === 'tak' ? 'tak' : 'grund';
    if (k === 'Stomme' || k === 'Väggar' || k === 'Övrigt') return 'stomme';
    if (k === 'Fönster & dörrar') return 'oppn';
    if (k === 'Ytskikt') return 'yta';
    if (k === 'Inredning') return 'inred';
    return 'inst';
  }
  function construct(meshes, vaningAv, total, onFas) {
    meshes = meshes.filter(m => m.visible); // det som är dolt från början (t.ex. flödet) ska förbli dolt
    const b = bounds(); if (b.isEmpty() || !meshes.length) return Object.assign(Promise.resolve(), { skip() {} });
    vaningAv = vaningAv || (() => 0);
    const nSt = Math.max(1, ...meshes.map(m => vaningAv(m) + 1));
    // stommen byggs våning för våning; det som kommer efter taket går i ett svep nedifrån och upp
    const perSt = Math.min(1100, Math.max(420, 3600 / nSt));
    const plan = []; let t = 750;
    const add = (ms, fas, st, dur, ett) => { if (!ms.length) return; plan.push({ ms, fas, st, t0: t, dur }); t += ett; };
    const efter = f => meshes.filter(m => fasAv(m) === f);
    for (let st = 0; st < nSt; st++) {
      const hit = meshes.filter(m => vaningAv(m) === st);
      add(hit.filter(m => fasAv(m) === 'grund'), 'grund', st, perSt * .9, perSt * .45);
      add(hit.filter(m => fasAv(m) === 'stomme'), 'stomme', st, perSt * 1.1, perSt * .75);
    }
    t += 150; add(efter('tak'), 'tak', nSt - 1, 1000, 850);
    ['oppn', 'yta', 'inst', 'inred'].forEach(f => add(efter(f), f, -1, 1200, 900));
    const slut = (total ? Math.max(total, t + 300) : t + 300);
    // varje del: lådan i sina egna koordinater, och var den står från början
    const d = new Map(); const bx = new THREE.Box3(); const c = new THREE.Vector3();
    for (const p of plan) for (const m of p.ms) {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox(); bx.copy(m.geometry.boundingBox); bx.getCenter(c);
      const i = d.size; d.set(m, { p, c: c.clone(), y0: bx.min.y, y1: bx.max.y, pos: m.position.clone(), ofs: (i % 7) * 38 });
      m.userData.bygger = true; m.visible = false;
    }
    const h = Math.max(.5, b.max.y - b.min.y);
    const satt = (m, x, s0) => {
      const e = d.get(m), p0 = e.pos;
      if (x <= 0) { m.visible = false; return; }
      m.visible = m.userData.vis !== false;
      if (x >= 1) { m.position.copy(p0); m.scale.set(1, 1, 1); return; }
      const f = e.p.fas;
      if (f === 'grund') { // gjuts ut från mitten
        const s = .02 + .98 * EASE.out(x); m.scale.set(s, 1, s); m.position.set(p0.x + e.c.x * (1 - s), p0.y, p0.z + e.c.z * (1 - s));
      } else if (f === 'stomme' || f === 'yta') { // reser sig från golvet
        const s = .02 + .98 * EASE.out(x); m.scale.set(1, s, 1); m.position.set(p0.x, p0.y + e.y0 * (1 - s), p0.z);
      } else if (f === 'tak') { // sänks ner på plats
        m.scale.set(1, 1, 1); m.position.set(p0.x, p0.y + h * .45 * (1 - EASE.out(x)), p0.z);
      } else { // sätts in: växer ut lite förbi och sätter sig
        const s = Math.max(.01, EASE.back(x)); m.scale.set(s, s, s); m.position.set(p0.x + e.c.x * (1 - s), p0.y + e.c.y * (1 - s), p0.z + e.c.z * (1 - s));
      }
    };
    // byggplatsen: ett rutnät på marken och husets fotavtryck som ritas ut innan grunden gjuts
    const ctr = b.getCenter(new THREE.Vector3()), sx = b.max.x - b.min.x, sz = b.max.z - b.min.z, sida = Math.max(sx, sz) * 2.2, yG = b.min.y + .015;
    const rut = new THREE.GridHelper(sida, Math.max(10, Math.round(sida / 1.2)), 0x6f8aa3, 0xa9b7c4); rut.position.set(ctr.x, yG, ctr.z);
    [].concat(rut.material).forEach(mm => { mm.transparent = true; mm.opacity = 0; mm.depthWrite = false; }); scene.add(rut);
    const fp = []; const mg = .25, hx = sx / 2 + mg, hz = sz / 2 + mg, hor = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz], [-hx, -hz]];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 40; j++) { const u = j / 40; fp.push(ctr.x + hor[i][0] + (hor[i + 1][0] - hor[i][0]) * u, yG + .005, ctr.z + hor[i][1] + (hor[i + 1][1] - hor[i][1]) * u); }
    fp.push(ctr.x - hx, yG + .005, ctr.z - hz);
    const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3)); fg.setDrawRange(0, 0);
    const linje = new THREE.Line(fg, new THREE.LineBasicMaterial({ color: 0xf3a64a, transparent: true, opacity: 0, depthWrite: false })); scene.add(linje);
    const plats = tid => {
      const ut = 1 - Math.min(1, Math.max(0, (tid - (slut - 1000)) / 1000)), inn = Math.min(1, tid / 450);
      [].concat(rut.material).forEach(mm => { mm.opacity = .42 * inn * ut; }); linje.material.opacity = .95 * ut; fg.setDrawRange(0, Math.floor(161 * Math.min(1, tid / 800)));
    };
    let senast = '';
    // kameran glider runt huset och närmar sig medan det byggs
    const mal = ctl.target.clone(), v0 = cam.position.clone().sub(mal), vinkel = .55;
    let jobb = null, klar = false, fri = false; const grab = () => { fri = true; }; ctl.addEventListener('start', grab);
    const steg = k => {
      const tid = k * slut; plats(tid);
      for (const [m, e] of d) satt(m, (tid - e.p.t0 - (e.p.fas === 'stomme' || e.p.fas === 'grund' ? 0 : e.ofs)) / e.p.dur, 0);
      const nu = plan.filter(p => p.t0 <= tid).pop();
      if (nu && onFas) { const txt = FASER.find(f => f.k === nu.fas).t; const id = nu.fas + nu.st; if (id !== senast) { senast = id; onFas({ fas: nu.fas, text: txt, vaning: nu.st, av: nSt, andel: tid / slut }); } else onFas({ andel: tid / slut }); }
      if (!klar && !fri && !W.on) { const q = EASE.io(k), a = vinkel * (q - 1), r = 1.08 + .42 * (1 - q); const cs = Math.cos(a), sn = Math.sin(a); cam.position.set(mal.x + (v0.x * cs - v0.z * sn) * r, mal.y + v0.y * r, mal.z + (v0.x * sn + v0.z * cs) * r); cam.lookAt(mal); }
    };
    steg(0);
    const lofte = new Promise(ok => { jobb = { t0: performance.now(), dur: slut, fn: steg, ease: EASE.lin, ok }; tweens.push(jobb); }).then(() => {
      klar = true; ctl.removeEventListener('start', grab); scene.remove(rut, linje); rut.geometry.dispose(); [].concat(rut.material).forEach(mm => mm.dispose()); fg.dispose(); linje.material.dispose(); for (const m of d.keys()) { satt(m, 1); m.userData.bygger = false; } ctl.update(); if (onFas) onFas({ klar: true, andel: 1 }); dirty = true;
    });
    // hoppa över: nästa bildruta är sista
    lofte.skip = () => { if (jobb) jobb.t0 = -1e12; };
    return lofte;
  }
  // enkel uppbyggnad i grupper (prefab och upphängning)
  function buildUp(meshes, ordning, total) {
    meshes = meshes.filter(m => m.visible); // det som är dolt från början (t.ex. flödet) ska förbli dolt
    const b = bounds(); if (b.isEmpty()) return Promise.resolve(); const h = Math.max(.5, b.max.y - b.min.y); total = total || 2600;
    const grupper = [...new Set(meshes.map(ordning))].sort((a, c) => a - c); const steg = total * .7 / Math.max(1, grupper.length);
    meshes.forEach(m => { m.userData.y0 = m.position.y; m.position.y += h * .35; m.visible = false; m.userData.bygger = true; });
    const jobb = meshes.map(m => { const i = grupper.indexOf(ordning(m)); return tween(total * .45, k => { m.visible = m.userData.vis !== false; m.position.y = m.userData.y0 + h * .35 * (1 - k); }, 'out', i * steg).then(() => { m.userData.bygger = false; }); });
    const plan = snitt.y; setClip('y', b.min.y);
    const lyft = tween(total, k => { plan.constant = b.min.y + (h * 1.4) * k; }, 'io').then(() => setClip('y', null));
    return Promise.all(jobb.concat([lyft]));
  }
  // sprängskiss: våningarna glider isär i höjdled (nycklar i ordning nedifrån)
  function explode(meshes, nyckel, ordning, on) {
    const b = bounds(); const gap = on ? Math.max(1.5, (b.max.y - b.min.y) * .35 / Math.max(1, ordning.length - 1)) : 0;
    return Promise.all(meshes.map(m => { if (m.userData.y0 == null) m.userData.y0 = m.position.y; const from = m.position.y; const i = Math.max(0, ordning.indexOf(nyckel(m))); const to = m.userData.y0 + i * gap; return tween(900, k => { m.position.y = from + (to - from) * k; }, 'io'); }));
  }
  const VY = { iso: [1, .75, 1.15], top: [0, 1, .0001], front: [0, .12, 1], side: [1, .12, 0], back: [-1, .6, -1] };

  // snitt: horisontellt (höjd) och vertikalt (längs x)
  const snitt = { y: new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e9), x: new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e9) };
  R.clippingPlanes = [];
  function setClip(kind, v) { const p = snitt[kind]; if (v == null) { R.clippingPlanes = R.clippingPlanes.filter(q => q !== p); } else { p.constant = v; if (!R.clippingPlanes.includes(p)) R.clippingPlanes = R.clippingPlanes.concat([p]); } dirty = true; }

  // val med musen. IFC-hinkarna (userData.el) har lådor per element, så att strålen bara prövar trianglarna i de
  // element den faktiskt träffar; annars blir varje klick och varje mätrörelse en genomgång av miljontals trianglar.
  const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
  const visibleChain = o => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
  const clipOk = pt => R.clippingPlanes.every(p => p.distanceToPoint(pt) >= -1e-4);
  function elBoxes(mesh) {
    if (mesh.userData.bx) return mesh.userData.bx;
    const el = mesh.userData.el, pos = mesh.geometry.attributes.position.array, ix = mesh.userData.idx0 || mesh.geometry.index.array; const bx = new Float32Array(el.length * 6);
    for (let i = 0; i < el.length; i++) {
      const s0 = el[i][1], c = el[i][2]; let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let k = s0; k < s0 + c; k++) { const v = ix[k] * 3, x = pos[v], y = pos[v + 1], z = pos[v + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
      bx.set([x0, y0, z0, x1, y1, z1], i * 6);
    }
    return (mesh.userData.bx = bx);
  }
  const _inv = new THREE.Matrix4(), _lr = new THREE.Ray(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _pt = new THREE.Vector3(), _w = new THREE.Vector3();
  function pickEl(wr, meshes) {
    let best = null;
    for (const mesh of meshes) {
      const g = mesh.geometry; _inv.copy(mesh.matrixWorld).invert(); _lr.copy(wr).applyMatrix4(_inv);
      if (g.boundingSphere && !_lr.intersectsSphere(g.boundingSphere)) continue;
      const bx = elBoxes(mesh), el = mesh.userData.el, hid = mesh.userData.hid, ix = g.index.array, pos = g.attributes.position.array;
      const ox = _lr.origin.x, oy = _lr.origin.y, oz = _lr.origin.z, ix_ = 1 / _lr.direction.x, iy_ = 1 / _lr.direction.y, iz_ = 1 / _lr.direction.z;
      for (let i = 0; i < el.length; i++) {
        if (hid && hid[i]) continue; const o = i * 6;
        let t1 = (bx[o] - ox) * ix_, t2 = (bx[o + 3] - ox) * ix_; let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
        t1 = (bx[o + 1] - oy) * iy_; t2 = (bx[o + 4] - oy) * iy_; tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
        t1 = (bx[o + 2] - oz) * iz_; t2 = (bx[o + 5] - oz) * iz_; tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
        if (!(tmax >= Math.max(tmin, 0))) continue; if (best && tmin > best.ld) continue;
        const s0 = el[i][1], c = el[i][2];
        for (let k = s0; k < s0 + c; k += 3) {
          const A = ix[k], B = ix[k + 1], C = ix[k + 2]; if (A === B && B === C) continue;
          _a.fromArray(pos, A * 3); _b.fromArray(pos, B * 3); _c.fromArray(pos, C * 3);
          if (!_lr.intersectTriangle(_a, _b, _c, false, _pt)) continue; const ld = _pt.distanceTo(_lr.origin); if (best && ld >= best.ld) continue;
          _w.copy(_pt).applyMatrix4(mesh.matrixWorld); if (!clipOk(_w)) continue;
          best = { ld, distance: _w.distanceTo(wr.origin), point: _w.clone(), object: mesh, faceIndex: k / 3, face: { a: A, b: B, c: C } };
        }
      }
    }
    return best;
  }
  function rayAt(ev) { const r = R.domElement.getBoundingClientRect(); const v = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(v, cam); return ray; }
  function pick(ev) {
    rayAt(ev); root.updateMatrixWorld(true);
    const elM = [], vanl = []; root.traverse(o => { if (!o.visible || o.userData.noPick) return; if (o.isMesh && o.userData.el) { if (!o.userData.allHid && visibleChain(o)) elM.push(o); } else if ((o.isMesh || o.isLine || o.isPoints) && !(o.parent && o.parent.userData && o.parent.userData.el)) vanl.push(o); });
    const h1 = elM.length ? pickEl(ray.ray, elM) : null;
    const h2 = vanl.length ? (ray.intersectObjects(vanl, false).find(x => clipOk(x.point) && visibleChain(x.object)) || null) : null;
    return h1 && h2 ? (h1.distance <= h2.distance ? h1 : h2) : (h1 || h2);
  }
  let downAt = null;
  R.domElement.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
  R.domElement.addEventListener('pointerup', e => { if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return; downAt = null; if (e.button !== 0 && e.pointerType === 'mouse') return; if (meas.on) { measClick(e); return; } if (V.onPick) V.onPick(pick(e), e); });
  R.domElement.addEventListener('dblclick', e => { if (meas.on) return; const hit = pick(e); if (hit) { const d = cam.position.clone().sub(ctl.target); flyTo(hit.point.clone().add(d.multiplyScalar(.45)), hit.point.clone(), 800); } });
  R.domElement.addEventListener('pointermove', e => { if (!meas.on) return; meas.ev = e; if (!meas.raf) meas.raf = requestAnimationFrame(() => { meas.raf = 0; measHover(meas.ev); }); });
  R.domElement.addEventListener('pointerleave', () => { if (meas.on) { meas.mk.style.display = 'none'; meas.cur = null; meas.rub.visible = false; dirty = true; } });

  // ------------------------------------------------ stil för kub, fångstmarkör och mått (gemensam för alla vyer)
  if (!document.getElementById('v3d-css')) { const st = document.createElement('style'); st.id = 'v3d-css'; st.textContent = `
    .v3d-cube { position: absolute; width: 132px; height: 132px; z-index: 2; user-select: none; }
    .v3d-cube canvas { display: block; width: 132px; height: 132px; cursor: pointer; }
    .v3d-cube .hem { position: absolute; left: 0; top: 0; width: 28px; height: 28px; border-radius: 8px !important; border: 1px solid #d3dae0 !important; background: rgba(255,255,255,.94) !important; cursor: pointer; display: grid; place-items: center; padding: 0 !important; color: #24323d !important; box-shadow: 0 1px 4px rgba(11,27,40,.12) !important; transform: none !important; }
    .v3d-cube .hem:hover { border-color: #0b3a5c !important; color: #0b3a5c !important; }
    .v3d-snap { position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; pointer-events: none; z-index: 3; box-sizing: border-box; }
    .v3d-snap.horn { border: 2px solid #ff7a00; background: rgba(255,122,0,.18); }
    .v3d-snap.mitt { border: 0; width: 16px; height: 14px; margin: -9px 0 0 -8px; background: #ff7a00; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
    .v3d-snap.yta { border: 2px solid #ff7a00; border-radius: 50%; width: 10px; height: 10px; margin: -5px 0 0 -5px; }
    .v3d-snap .t { position: absolute; left: 14px; top: 12px; font: 600 10px/1 system-ui, sans-serif; color: #b45300; background: rgba(255,255,255,.9); padding: 2px 4px; border-radius: 4px; white-space: nowrap; }
    .v3d-dim { font: 700 12px/1.25 system-ui, sans-serif; color: #fff; background: #d35f00; padding: 4px 8px; border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,.25); white-space: nowrap; text-align: center; }
    .v3d-dim small { display: block; font-weight: 500; font-size: 10.5px; opacity: .92; font-variant-numeric: tabular-nums; }
  `; document.head.appendChild(st); }

  // ------------------------------------------------ navigeringskub och axelkors
  let cube = null;
  function addViewCube(pos) {
    if (cube) return cube;
    const N = 132, box = document.createElement('div'); box.className = 'v3d-cube'; Object.assign(box.style, pos || { right: '14px', top: '14px' }); host.appendChild(box);
    const CR = new THREE.WebGLRenderer({ antialias: true, alpha: true }); CR.setPixelRatio(Math.min(G.devicePixelRatio || 1, 2)); CR.setSize(N, N, false); CR.outputColorSpace = THREE.SRGBColorSpace; box.appendChild(CR.domElement);
    const hem = document.createElement('button'); hem.className = 'hem'; hem.title = 'Hemvy (visa hela modellen)'; hem.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M2 7.5 8 2.5l6 5M3.8 6.3V13.5h8.4V6.3"/></svg>'; box.appendChild(hem);
    const cs = new THREE.Scene(); const cc = new THREE.OrthographicCamera(-1.02, 1.02, 1.02, -1.02, .1, 10);
    const face = (txt, rot) => { const t = canvasTex(T, 256, (g, n) => { const gr = g.createLinearGradient(0, 0, 0, n); gr.addColorStop(0, '#fbfcfd'); gr.addColorStop(1, '#e4e9ee'); g.fillStyle = gr; g.fillRect(0, 0, n, n); g.strokeStyle = '#9aa8b4'; g.lineWidth = 10; g.strokeRect(5, 5, n - 10, n - 10); g.save(); g.translate(n / 2, n / 2); g.rotate(rot || 0); g.fillStyle = '#24323d'; g.font = '700 46px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, 0, 2); g.restore(); }); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return new THREE.MeshBasicMaterial({ map: t }); };
    // BoxGeometry: +x, -x, +y, -y, +z, -z. Three: y uppåt, +z mot betraktaren i fasadvyn (IFC x = x, IFC y = -z, IFC z = y)
    const kub = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [face('HÖGER'), face('VÄNSTER'), face('OVAN'), face('UNDER', Math.PI), face('FRAM'), face('BAK')]); cs.add(kub);
    kub.add(new THREE.LineSegments(new THREE.EdgesGeometry(kub.geometry), new THREE.LineBasicMaterial({ color: 0x6f7f8c })));
    // väderstreck som en ring under kuben
    const ring = new THREE.Mesh(new THREE.RingGeometry(.78, .86, 64), new THREE.MeshBasicMaterial({ color: 0xb8c3cc, side: THREE.DoubleSide, transparent: true, opacity: .8 })); ring.rotation.x = -Math.PI / 2; ring.position.y = -.5; cs.add(ring);
    const spr = (txt, col, p, sz) => { const t = canvasTex(T, 64, (g, n) => { g.clearRect(0, 0, n, n); g.fillStyle = col; g.font = '700 44px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, n / 2, n / 2 + 2); }); t.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true })); s.position.copy(p); s.scale.setScalar(sz || .26); s.renderOrder = 3; cs.add(s); return s; };
    spr('N', '#24323d', new THREE.Vector3(0, -.5, -.98), .24);
    // axelkors i kubens nedre vänstra främre hörn: IFC X röd, Y grön, Z blå
    const o0 = new THREE.Vector3(-.5, -.5, .5); const L = 1.18;
    [[new THREE.Vector3(1, 0, 0), 0xd62f2f, 'X'], [new THREE.Vector3(0, 0, -1), 0x2e9e4f, 'Y'], [new THREE.Vector3(0, 1, 0), 0x2266d6, 'Z']].forEach(([d, c, n]) => {
      const a = new THREE.ArrowHelper(d, o0, L, c, .16, .09); a.line.material.linewidth = 2; a.traverse(x => { if (x.material) { x.material.depthTest = false; x.material.transparent = true; } x.renderOrder = 2; }); cs.add(a);
      spr(n, '#' + c.toString(16).padStart(6, '0'), o0.clone().addScaledVector(d, L + .14), .22);
    });
    const hlM = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x1f8fff, transparent: true, opacity: .45, depthTest: false })); hlM.visible = false; hlM.renderOrder = 4; cs.add(hlM);
    const rc = new THREE.Raycaster(), v2 = new THREE.Vector2(); const tmpD = new THREE.Vector3();
    const region = ev => { const r = CR.domElement.getBoundingClientRect(); v2.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1); rc.setFromCamera(v2, cc); const h = rc.intersectObject(kub, false)[0]; if (!h) return null; const p = h.point; const q = [p.x, p.y, p.z].map(x => Math.abs(x) > .3 ? Math.sign(x) : 0); return q.some(Boolean) ? q : null; };
    const show = q => { if (!q) { hlM.visible = false; return; } const n = q.filter(Boolean).length; const sz = q.map(x => x ? (n === 1 ? .04 : .22) : .6); const ps = q.map(x => x ? x * (n === 1 ? .51 : .4) : 0); hlM.scale.set(...sz); hlM.position.set(...ps); hlM.visible = true; };
    let hov = null;
    CR.domElement.addEventListener('pointermove', e => { const q = region(e); if (String(q) !== String(hov)) { hov = q; show(q); cube.draw(); } });
    CR.domElement.addEventListener('pointerleave', () => { hov = null; show(null); cube.draw(); });
    CR.domElement.addEventListener('click', e => { const q = region(e); if (!q) return; viewDir(new THREE.Vector3(...q)); });
    hem.onclick = () => fit('iso');
    cube = { box, draw() { tmpD.copy(cam.position).sub(ctl.target).normalize(); cc.position.copy(tmpD).multiplyScalar(4); cc.up.copy(cam.up); cc.lookAt(0, 0, 0); CR.render(cs, cc); }, dispose() { CR.dispose(); box.remove(); } };
    cube.draw(); return cube;
  }
  // kameran mot modellen längs en riktning (kubens sida, kant eller hörn)
  function viewDir(d) { d = d.clone().normalize(); if (Math.abs(d.y) > .99) d.set(0, Math.sign(d.y), .015).normalize(); return fit(d); }

  // ------------------------------------------------ mätverktyget
  const meas = { on: false, a: null, cur: null, list: [], grp: new THREE.Group(), raf: 0, ev: null, mk: null, rub: null, onChange: null };
  meas.grp.userData.noFit = true; scene.add(meas.grp);
  meas.mk = document.createElement('div'); meas.mk.className = 'v3d-snap'; meas.mk.style.display = 'none'; host.appendChild(meas.mk);
  const dimMat = new THREE.LineBasicMaterial({ color: 0xff7a00, depthTest: false, transparent: true }); const dimMat2 = new THREE.LineDashedMaterial({ color: 0xff7a00, depthTest: false, transparent: true, opacity: .65, dashSize: .08, gapSize: .05 });
  const ptMat = new THREE.PointsMaterial({ color: 0xff7a00, size: 9, sizeAttenuation: false, depthTest: false, transparent: true });
  meas.rub = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), dimMat2); meas.rub.visible = false; meas.rub.renderOrder = 20; meas.rub.frustumCulled = false; meas.grp.add(meas.rub);
  const scr = p => { const v = p.clone().project(cam); return [(v.x + 1) / 2 * w, (1 - v.y) / 2 * h, v.z]; };
  function snapAt(ev) {
    const hit = pick(ev); if (!hit) return null;
    const r = R.domElement.getBoundingClientRect(); const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const cand = [];
    if (hit.face && hit.object.geometry && hit.object.geometry.attributes.position) {
      const pos = hit.object.geometry.attributes.position, M = hit.object.matrixWorld;
      const P = [hit.face.a, hit.face.b, hit.face.c].map(i => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(M));
      P.forEach(p => cand.push([p, 'horn'])); for (let i = 0; i < 3; i++) cand.push([P[i].clone().add(P[(i + 1) % 3]).multiplyScalar(.5), 'mitt']);
    }
    let best = null, bd = 14; for (const [p, k] of cand) { const s = scr(p); const d = Math.hypot(s[0] - mx, s[1] - my); if (d < bd - (k === 'horn' ? 3 : 0)) { bd = d; best = { p, kind: k }; } }
    return best || { p: hit.point.clone(), kind: 'yta' };
  }
  const KIND = { horn: 'Hörn', mitt: 'Mittpunkt', yta: 'Yta' };
  function measHover(ev) {
    const s = snapAt(ev); meas.cur = s;
    if (!s) { meas.mk.style.display = 'none'; meas.rub.visible = false; dirty = true; return; }
    const q = scr(s.p); meas.mk.className = 'v3d-snap ' + s.kind; meas.mk.style.left = q[0] + 'px'; meas.mk.style.top = q[1] + 'px'; meas.mk.style.display = 'block'; meas.mk.innerHTML = '<span class="t">' + KIND[s.kind] + '</span>';
    if (meas.a) { const g = meas.rub.geometry; g.setFromPoints([meas.a, s.p]); meas.rub.computeLineDistances(); meas.rub.visible = true; } dirty = true;
  }
  const mm = v => Math.round(v * 1000).toLocaleString('sv-SE');
  function measClick(ev) {
    const s = snapAt(ev) || meas.cur; if (!s) return;
    if (!meas.a) { meas.a = s.p.clone(); const pt = new THREE.Points(new THREE.BufferGeometry().setFromPoints([meas.a]), ptMat); pt.renderOrder = 21; pt.userData.tmp = true; meas.grp.add(pt); dirty = true; if (meas.onChange) meas.onChange(); return; }
    const A = meas.a, B = s.p.clone(); meas.a = null; meas.rub.visible = false; meas.grp.children.filter(c => c.userData.tmp).forEach(c => { meas.grp.remove(c); c.geometry.dispose(); });
    const g = new THREE.Group(); const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([A, B]), dimMat); ln.renderOrder = 20; g.add(ln);
    const pt = new THREE.Points(new THREE.BufferGeometry().setFromPoints([A, B]), ptMat); pt.renderOrder = 21; g.add(pt);
    // komponenterna som streckade hjälplinjer: först i plan (x, sedan y), sedan höjd
    const C1 = new THREE.Vector3(B.x, A.y, A.z), C2 = new THREE.Vector3(B.x, A.y, B.z); const hj = new THREE.Line(new THREE.BufferGeometry().setFromPoints([A, C1, C2, B]), dimMat2); hj.computeLineDistances(); hj.renderOrder = 19; g.add(hj);
    const d = B.clone().sub(A); const div = document.createElement('div'); div.className = 'v3d-dim';
    div.innerHTML = mm(d.length()) + ' mm<small>ΔX ' + mm(Math.abs(d.x)) + ' · ΔY ' + mm(Math.abs(d.z)) + ' · ΔZ ' + mm(Math.abs(d.y)) + '</small>';
    const lb = new T.CSS2DObject(div); lb.position.copy(A).add(B).multiplyScalar(.5); g.add(lb);
    g.userData = { a: A, b: B, len: d.length(), dx: Math.abs(d.x), dy: Math.abs(d.z), dz: Math.abs(d.y) };
    meas.grp.add(g); meas.list.push(g); dirty = true; if (meas.onChange) meas.onChange();
  }
  function measUpd() { /* etiketterna följer med CSS2D; markören flyttas vid nästa rörelse */ }
  function measClear(all) {
    meas.a = null; meas.rub.visible = false; meas.grp.children.filter(c => c.userData.tmp).forEach(c => { meas.grp.remove(c); c.geometry.dispose(); });
    if (all) { meas.list.forEach(g => { g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.element) o.element.remove(); }); meas.grp.remove(g); }); meas.list = []; }
    dirty = true; if (meas.onChange) meas.onChange();
  }
  function measure(on) { meas.on = !!on; R.domElement.style.cursor = meas.on ? 'crosshair' : ''; if (!meas.on) { meas.mk.style.display = 'none'; measClear(false); } dirty = true; if (meas.onChange) meas.onChange(); }

  // ------------------------------------------------ dölja enskilda element i hopslagna hinkar
  // Ett dolt element får sina trianglar hopfallna (alla hörn på samma punkt): intervallen ligger kvar, så att val,
  // markering och kantlinjer fortsätter att peka rätt, och ingen geometri behöver byggas om.
  function setElementVis(mesh, fn) {
    const el = mesh.userData.el; if (!el) return;
    const run = (geo, ranges, key) => { const ix = geo.index; if (!ix) return 0;
      if (!fn) { if (mesh.userData[key]) { ix.array.set(mesh.userData[key]); ix.needsUpdate = true; mesh.userData[key] = null; } return 0; }
      if (!mesh.userData[key]) mesh.userData[key] = ix.array.slice(); const o = mesh.userData[key], a = ix.array; let nh = 0; const hid = new Uint8Array(ranges.length);
      for (let i = 0; i < ranges.length; i++) { const s0 = ranges[i][1], c = ranges[i][2]; if (!c) continue; if (fn(ranges[i][0])) a.set(o.subarray(s0, s0 + c), s0); else { a.fill(o[s0], s0, s0 + c); hid[i] = 1; nh++; } }
      ix.needsUpdate = true; if (key === 'idx0') { mesh.userData.hid = nh ? hid : null; mesh.userData.allHid = nh === ranges.length; } return nh; };
    run(mesh.geometry, el, 'idx0'); if (!fn) { mesh.userData.hid = null; mesh.userData.allHid = false; }
    const ed = mesh.userData.edges; if (ed) run(ed.geometry, ed.userData.eel, 'eidx0');
    dirty = true;
  }

  // ------------------------------------------------ kantlinjer per element (egen kantsökning, delar hörnbufferten)
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x1b2229, transparent: true, opacity: .38, depthWrite: false });
  function edgesOf(mesh, thrDeg) {
    // Kanter ur elementets trianglar. Hörnen svetsas på läge (1 mm) så att diagonaler i plana ytor försvinner även när
    // IFC-läsaren har gett varje triangel egna hörn; kvar blir ytornas ränder och veck skarpare än tröskelvinkeln.
    const g = mesh.geometry, pos = g.attributes.position.array, ix = mesh.userData.idx0 || g.index.array, el = mesh.userData.el; const cosT = Math.cos((thrDeg || 35) * Math.PI / 180);
    const bx = elBoxes(mesh); const out = []; const eel = []; const map = new Map(), weld = new Map(); const nx = [], ny = [], nz = []; const Q = 1000, B = 131072;
    for (let i = 0; i < el.length; i++) {
      const [eid, s0, c] = el[i]; map.clear(); weld.clear(); nx.length = ny.length = nz.length = 0;
      const x0 = bx[i * 6], y0 = bx[i * 6 + 1], z0 = bx[i * 6 + 2]; const ok = (bx[i * 6 + 3] - x0) * Q < B && (bx[i * 6 + 4] - y0) * Q < B && (bx[i * 6 + 5] - z0) * Q < B;
      const w = v => { if (!ok) return v; const k = (Math.round((pos[v * 3] - x0) * Q) * B + Math.round((pos[v * 3 + 1] - y0) * Q)) * B + Math.round((pos[v * 3 + 2] - z0) * Q); const e = weld.get(k); if (e !== undefined) return e; weld.set(k, v); return v; };
      for (let k = s0; k < s0 + c; k += 3) {
        const A = w(ix[k]), Bv = w(ix[k + 1]), C = w(ix[k + 2]); if (A === Bv || Bv === C || A === C) continue;
        const ax = pos[A * 3], ay = pos[A * 3 + 1], az = pos[A * 3 + 2];
        const ux = pos[Bv * 3] - ax, uy = pos[Bv * 3 + 1] - ay, uz = pos[Bv * 3 + 2] - az, vx = pos[C * 3] - ax, vy = pos[C * 3 + 1] - ay, vz = pos[C * 3 + 2] - az;
        let qx = uy * vz - uz * vy, qy = uz * vx - ux * vz, qz = ux * vy - uy * vx; const l = Math.hypot(qx, qy, qz); if (l < 1e-12) continue; qx /= l; qy /= l; qz /= l; nx.push(qx); ny.push(qy); nz.push(qz); const fi = nx.length - 1;
        for (const [p, q] of [[A, Bv], [Bv, C], [C, A]]) { const a = Math.min(p, q), b = Math.max(p, q); const key = a * 67108864 + b; const e = map.get(key); if (e === undefined) map.set(key, fi); else if (e >= 0) { const d = Math.abs(nx[e] * qx + ny[e] * qy + nz[e] * qz); map.set(key, d < cosT ? -2 : -1); } }
      }
      const st = out.length; for (const [key, v] of map) if (v !== -1) { const a = Math.floor(key / 67108864); out.push(a, key - a * 67108864); }
      eel.push([eid, st, out.length - st]);
    }
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', g.getAttribute('position')); eg.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(out, 1) : new THREE.Uint16BufferAttribute(out, 1));
    const ls = new THREE.LineSegments(eg, edgeMat); ls.userData = { noPick: true, noFit: true, eel }; ls.renderOrder = 1; ls.frustumCulled = mesh.frustumCulled; eg.boundingSphere = g.boundingSphere;
    return ls;
  }
  let edgeJob = 0;
  async function edges(on, meshes, onProgress) {
    const job = ++edgeJob; edgeMat.visible = !!on;
    if (!on) { dirty = true; return; }
    const todo = meshes.filter(m => m.userData.el && !m.userData.edges); let done = 0; const tot = todo.reduce((s, m) => s + m.geometry.index.count, 0) || 1; let t0 = performance.now();
    for (const m of todo) {
      if (job !== edgeJob) return; const ls = edgesOf(m); m.add(ls); m.userData.edges = ls;
      if (m.userData.hid) { const hid = m.userData.hid; setElementVis(m, null); const hidIds = new Set(m.userData.el.filter((r, i) => hid[i]).map(r => r[0])); setElementVis(m, eid => !hidIds.has(eid)); }
      done += m.geometry.index.count; if (performance.now() - t0 > 40) { if (onProgress) onProgress(done / tot); dirty = true; await new Promise(r => setTimeout(r, 0)); t0 = performance.now(); }
    }
    if (onProgress) onProgress(1); dirty = true;
  }

  R.domElement.addEventListener('pointerdown', () => { if (ctl.autoRotate) { ctl.autoRotate = false; if (V.onSpin) V.onSpin(false); } });

  function label(text, pos, cls) { const d = document.createElement('div'); d.className = 'v3d-lbl ' + (cls || ''); d.textContent = text; const o = new T.CSS2DObject(d); o.position.copy(pos); o.userData.noFit = true; return o; }
  function highlight(geom, matrix) { clearHl(); if (!geom) return; const m = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: 0x3aa0ff, transparent: true, opacity: .16, depthWrite: false, depthTest: true, polygonOffset: true, polygonOffsetFactor: -2 })); if (matrix) m.applyMatrix4(matrix); m.userData.noPick = true; m.renderOrder = 5; hl.add(m); const e = new THREE.LineSegments(new THREE.EdgesGeometry(geom, 30), new THREE.LineBasicMaterial({ color: 0x1f8fff, transparent: true, opacity: .95, depthTest: false })); if (matrix) e.applyMatrix4(matrix); hl.add(e); dirty = true; }
  function clearHl() { hl.children.slice().forEach(c => { hl.remove(c); c.geometry && c.geometry !== undefined && c.geometry.dispose && c.geometry.dispose(); }); dirty = true; }
  function shot(name) { comp && foto ? comp.render() : R.render(scene, cam); const a = document.createElement('a'); a.href = R.domElement.toDataURL('image/png'); a.download = (name || 'modell') + '.png'; a.click(); dirty = true; }
  function dispose() { G.removeEventListener('keydown', keyOn, true); G.removeEventListener('keyup', keyOff, true); if (cube) cube.dispose(); alive = false; ro.disconnect(); ctl.dispose(); root.traverse(o => { o.geometry && o.geometry.dispose(); }); mats.all().forEach(m => m.dispose()); env.dispose(); pmrem.dispose(); R.dispose(); R.forceContextLoss && R.forceContextLoss(); host.remove(); }

  // ------------------------------------------------ byggklossar (mm in, meter ut; IFC-axlar x,y,z -> three x,z,-y)
  const V3 = (p) => new THREE.Vector3(p[0] / 1000, p[2] / 1000, -p[1] / 1000);
  const tmp = { up: new THREE.Vector3(0, 1, 0) };
  function cylinder(a, b, rad, mat, seg) {
    const A = a.isVector3 ? a : V3(a), B = b.isVector3 ? b : V3(b); const d = B.clone().sub(A); const L = d.length(); if (L < 1e-5) return null;
    const g = new THREE.CylinderGeometry(rad, rad, L, seg || Math.max(12, Math.min(40, Math.round(rad * 900))), 1, false);
    const m = new THREE.Mesh(g, typeof mat === 'string' ? mats(mat) : mat); m.position.copy(A).addScaledVector(d, .5); m.quaternion.setFromUnitVectors(tmp.up, d.normalize()); m.castShadow = m.receiveShadow = true; return m;
  }
  function tube(pts, rad, mat, bend) {
    // rörledning med böjar: raka bitar och torusböjar vid riktningsbyten
    const P = pts.map(p => p.isVector3 ? p : V3(p)); const grp = new THREE.Group(); const R0 = bend || rad * 3;
    const pp = [P[0]];
    for (let i = 1; i < P.length - 1; i++) {
      const a = P[i - 1], b = P[i], c = P[i + 1]; const d1 = b.clone().sub(a).normalize(), d2 = c.clone().sub(b).normalize(); const ang = d1.angleTo(d2);
      if (ang < .02) { continue; }
      const t = Math.min(R0 * Math.tan(ang / 2), b.distanceTo(a) * .45, c.distanceTo(b) * .45); const s = b.clone().addScaledVector(d1, -t), e = b.clone().addScaledVector(d2, t);
      pp.push(s); const curve = new THREE.QuadraticBezierCurve3(s, b, e); const g = new THREE.TubeGeometry(curve, 12, rad, 24, false); const m = new THREE.Mesh(g, typeof mat === 'string' ? mats(mat) : mat); m.castShadow = m.receiveShadow = true; grp.add(m); grp.add(cylinder(pp[pp.length - 2], s, rad, mat) || new THREE.Group()); pp.push(e);
    }
    pp.push(P[P.length - 1]); const c1 = cylinder(pp[pp.length - 2], pp[pp.length - 1], rad, mat); if (c1) grp.add(c1);
    return grp;
  }
  function block(sx, sy, sz, mat, rounded) {
    const g = rounded && T.RoundedBoxGeometry ? new T.RoundedBoxGeometry(sx, sy, sz, 2, Math.min(sx, sy, sz) * rounded) : new THREE.BoxGeometry(sx, sy, sz);
    const m = new THREE.Mesh(g, typeof mat === 'string' ? mats(mat) : mat); m.castShadow = m.receiveShadow = true; return m;
  }


  // ------------------------------------------------ gå in i modellen: förstapersonsläge
  // Dra med musen för att titta, W/A/S/D eller pilarna för att gå, Q/E eller PageUp/PageDown byter våning,
  // Shift springer, dubbelklick går dit man klickar. Ögonhöjden följer golvet under en; väggar stoppar en
  // (utom dörrar och öppningar) så att man går genom huset som i verkligheten.
  const W = { on: false, eye: 1.65, yaw: 0, pitch: 0, keys: new Set(), drag: null, last: 0, krock: true, fov0: 40, near0: .05, onChange: null };
  const _r = new THREE.Ray(), _dn = new THREE.Vector3(0, -1, 0), _fw = new THREE.Vector3(), _rt = new THREE.Vector3(), _mv = new THREE.Vector3();
  function hitAlong(origin, dir, max) {
    _r.origin.copy(origin); _r.direction.copy(dir).normalize(); root.updateMatrixWorld(false);
    const elM = []; root.traverse(o => { if (o.isMesh && o.userData.el && o.visible && !o.userData.allHid && !o.userData.noPick && visibleChain(o) && !/Fönster & dörrar|Rör|Värme|Sanitet|Ventilation|Inredning|^El$|Upphängning/.test(o.userData.kat || '')) elM.push(o); });
    const h = elM.length ? pickEl(_r, elM) : null;
    return h && h.distance <= max ? h : null;
  }
  function floorBelow(p) { const h = hitAlong(_a.copy(p).setY(p.y + .3), _dn, 6); return h ? h.point.y : null; }
  function walkLook() { cam.rotation.order = 'YXZ'; cam.rotation.set(W.pitch, W.yaw, 0); dirty = true; }
  function walkPlace(pt) {
    const f = floorBelow(_b.copy(pt).setY(pt.y + 1.2)); cam.position.set(pt.x, (f == null ? pt.y : f) + W.eye, pt.z); walkLook();
  }
  // en fri plats att börja på: mitt i ett rum på nedersta våningen, så långt från väggarna som möjligt,
  // vänd mot den längsta fria siktlinjen
  function freeSpot() {
    const b = bounds(); const c = b.getCenter(new THREE.Vector3()); const s = b.getSize(new THREE.Vector3());
    let best = { p: new THREE.Vector3(c.x, b.min.y, c.z), score: -1, yaw: null };
    const dirs = [...Array(8)].map((_, i) => { const a = i * Math.PI / 4; return [a, new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a))]; });
    for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) {
      const x = b.min.x + s.x * i / 6, z = b.min.z + s.z * j / 6;
      const fl = floorBelow(_b.set(x, b.min.y + Math.min(2.6, s.y * .8), z)); if (fl == null) continue;
      const eye = new THREE.Vector3(x, fl + W.eye * .6, z); let near = Infinity, far = 0, farA = null;
      for (const [a, d] of dirs) { const h = hitAlong(eye, d, 12); const dist = h ? h.distance : 12; if (dist < near) near = dist; if (dist > far) { far = dist; farA = a; } }
      const score = Math.min(near, 3) + (near < 12 ? .5 : 0);   // inne i huset (något tak eller vägg runt om) väger lite extra
      if (score > best.score) best = { p: new THREE.Vector3(x, fl, z), score, yaw: farA };
    }
    return best;
  }
  function walk(on, at) {
    if (on === W.on && !at) return W.on;
    if (on) {
      if (!W.on) { W.fov0 = cam.fov; W.near0 = cam.near; W.far0 = cam.far; } W.on = true; ctl.enabled = false; ctl.autoRotate = false; cam.fov = 70;
      // djupet räcker bara till om närplanet inte ligger alldeles intill ögat; annars flimrar ytor som ligger nära varandra
      cam.near = .12; cam.far = Math.min(W.far0, 600); cam.updateProjectionMatrix();
      R.shadowMap.autoUpdate = false; R.shadowMap.needsUpdate = true;
      const d = new THREE.Vector3(); cam.getWorldDirection(d); W.yaw = Math.atan2(-d.x, -d.z); W.pitch = 0;
      let start = at, look = null;
      if (!start) { const f = freeSpot(); start = f.p; look = f.yaw; }
      walkPlace(start); if (look != null) { W.yaw = look; walkLook(); } R.domElement.style.cursor = 'grab'; R.domElement.focus && R.domElement.focus();
    } else {
      W.on = false; W.keys.clear(); cam.fov = W.fov0; cam.near = W.near0; cam.far = W.far0 || cam.far; cam.updateProjectionMatrix(); R.shadowMap.autoUpdate = true;
      const d = new THREE.Vector3(); cam.getWorldDirection(d); ctl.target.copy(cam.position).addScaledVector(d, 6); ctl.enabled = true; ctl.update(); R.domElement.style.cursor = '';
    }
    dirty = true; if (W.onChange) W.onChange(W.on); return W.on;
  }
  function walkStep(dt) {
    if (!W.on) return;
    const k = W.keys; const fast = k.has('shift') ? 3.2 : 1.4; let f = 0, r = 0;
    if (k.has('w') || k.has('arrowup')) f += 1; if (k.has('s') || k.has('arrowdown')) f -= 1;
    if (k.has('d') || k.has('arrowright')) r += 1; if (k.has('a') || k.has('arrowleft')) r -= 1;
    if (!f && !r) return;
    _fw.set(-Math.sin(W.yaw), 0, -Math.cos(W.yaw)); _rt.set(Math.cos(W.yaw), 0, -Math.sin(W.yaw));
    _mv.set(0, 0, 0).addScaledVector(_fw, f).addScaledVector(_rt, r).normalize().multiplyScalar(fast * dt);
    if (W.krock) { const knee = _c.copy(cam.position); knee.y -= W.eye * .55; const h = hitAlong(knee, _mv, _mv.length() + .35); if (h && !(h.distance < .3 && stuck(knee))) return; }
    cam.position.add(_mv);
    const fl = floorBelow(cam.position); if (fl != null) cam.position.y += ((fl + W.eye) - cam.position.y) * Math.min(1, dt * 10);
    dirty = true;
  }
  // står man i en vägg (alla håll stängda alldeles intill) får man gå ut ur den
  const _d4 = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => new THREE.Vector3(x, 0, z));
  function stuck(p) { return _d4.every(d => { const h = hitAlong(p, d, .3); return !!h; }); }
  function clearance(p) { let n = Infinity; for (const d of _d4) { const h = hitAlong(p, d, 2); n = Math.min(n, h ? h.distance : 2); } return n; }
  function walkLevel(dir) {
    if (!W.on) return; const p = cam.position.clone(); p.y += dir * 3.1;
    const fl = floorBelow(p); const y = (fl == null ? p.y - W.eye : fl) + W.eye;
    // samma ställe på nästa våning, eller närmaste fria plats intill om där står en vägg
    let best = new THREE.Vector3(p.x, y, p.z), bc = clearance(_a.set(p.x, y - W.eye * .55, p.z));
    for (let r = .5; r <= 3 && bc < .4; r += .5) for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r; const f2 = floorBelow(_b.set(x, y + .2, z)); if (f2 == null) continue;
      const c = clearance(_a.set(x, f2 + W.eye * .45, z)); if (c > bc) { bc = c; best = new THREE.Vector3(x, f2 + W.eye, z); }
    }
    const from = cam.position.clone(); tween(450, k => cam.position.lerpVectors(from, best, k));
  }
  const el0 = R.domElement; el0.tabIndex = 0;
  el0.addEventListener('pointerdown', e => { if (!W.on) return; W.drag = [e.clientX, e.clientY, W.yaw, W.pitch]; el0.style.cursor = 'grabbing'; el0.setPointerCapture && el0.setPointerCapture(e.pointerId); });
  el0.addEventListener('pointermove', e => { if (!W.on || !W.drag) return; const [x, y, yw, pt] = W.drag; W.yaw = yw + (e.clientX - x) * .0045; W.pitch = Math.max(-1.45, Math.min(1.45, pt + (e.clientY - y) * .0045)); walkLook(); });
  el0.addEventListener('pointerup', () => { if (W.drag) { W.drag = null; el0.style.cursor = W.on ? 'grab' : ''; } });
  el0.addEventListener('wheel', e => { if (!W.on) return; e.preventDefault(); W.keys.add(e.deltaY < 0 ? 'w' : 's'); walkStep(.18); W.keys.delete('w'); W.keys.delete('s'); }, { passive: false });
  el0.addEventListener('dblclick', e => { if (!W.on) return; e.stopImmediatePropagation(); const h = pick(e); if (!h) return; const to = h.point.clone(); const back = cam.position.clone().sub(to).setY(0).normalize().multiplyScalar(.6); to.add(back); const from = cam.position.clone(); const fy = floorBelow(_b.copy(to).setY(to.y + 1)); const ty = (fy == null ? to.y : fy) + W.eye; tween(700, k => { cam.position.set(from.x + (to.x - from.x) * k, from.y + (ty - from.y) * k, from.z + (to.z - from.z) * k); }); }, true);
  const keyOn = e => { if (!W.on) return; const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return; const k = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) { W.keys.add(k); e.preventDefault(); e.stopPropagation(); }
    else if (k === 'q' || k === 'pageup') { walkLevel(1); e.preventDefault(); e.stopPropagation(); } else if (k === 'e' || k === 'pagedown') { walkLevel(-1); e.preventDefault(); e.stopPropagation(); } };
  const keyOff = e => { W.keys.delete(e.key.toLowerCase()); if (e.key === 'Shift') W.keys.delete('shift'); };
  G.addEventListener('keydown', keyOn, true); G.addEventListener('keyup', keyOff, true); G.addEventListener('blur', () => W.keys.clear());
  const V = { T, THREE, scene, root, cam, ctl, R, mats, fit, setClip, bounds, label, highlight, clearHl, shot, dispose, cylinder, tube, block, V3, pipeMat,
    render: () => { dirty = true; }, still: () => { kvar = 2; dirty = true; }, tween, flyTo, buildUp, construct, fasAv, explode,
    spin: (on) => { ctl.autoRotate = !!on; ctl.autoRotateSpeed = .7; dirty = true; }, onSpin: null,
    setFoto: (on) => { foto = !!on; dirty = true; }, setGround: (on) => { golv.visible = mark.visible = !!on; dirty = true; },
    addViewCube, viewDir, measure, measClear, meas, setElementVis, edges, elBoxes, pick,
    vertexColors(mesh, fn) { const g = mesh.geometry, n = g.attributes.position.count; let ca = g.getAttribute('color'); if (!ca) { ca = new THREE.BufferAttribute(new Float32Array(n * 3), 3); g.setAttribute('color', ca); } const ix = mesh.userData.idx0 || g.index.array, a = ca.array, c = new THREE.Color(); for (const [eid, s0, cnt] of mesh.userData.el) { c.set(fn(eid)); for (let k = s0; k < s0 + cnt; k++) { const v = ix[k] * 3; a[v] = c.r; a[v + 1] = c.g; a[v + 2] = c.b; } } ca.needsUpdate = true; dirty = true; },
    walk, walkState: W, walkLevel,
    onPick: null, onFrame: null };
  return V;
}

// ---------------------------------------------------------------- IFC via web-ifc
let ifcApi = null;
async function ifcInit() {
  if (ifcApi) return ifcApi;
  if (!G.WebIFC) await new Promise((ok, fel) => { const s = document.createElement('script'); s.src = BASE + 'webifc/web-ifc-api.js'; s.onload = ok; s.onerror = () => fel(new Error('IFC-läsaren kunde inte laddas')); document.head.appendChild(s); });
  const api = new G.WebIFC.IfcAPI(); api.SetWasmPath(BASE + 'webifc/', true); await api.Init(); ifcApi = api; return api;
}

// IFC-klass -> kategori och material
const KAT = [
  [/^IFC(WALL|WALLSTANDARDCASE|CURTAINWALL|PLATE|MEMBER)$/, 'Väggar', 'puts'],
  [/^IFC(SLAB|FOOTING|PILE)$/, 'Bjälklag', 'betong'],
  [/^IFCROOF$/, 'Bjälklag', 'tak'],
  [/^IFC(COLUMN|BEAM)$/, 'Stomme', 'betong'],
  [/^IFC(WINDOW)$/, 'Fönster & dörrar', 'karm'],
  [/^IFC(DOOR)$/, 'Fönster & dörrar', 'tra'],
  [/^IFC(STAIR|STAIRFLIGHT|RAMP|RAMPFLIGHT)$/, 'Stomme', 'betong'],
  [/^IFC(RAILING)$/, 'Stomme', 'rostfritt'],
  [/^IFC(COVERING)$/, 'Ytskikt', 'undertak'],
  [/^IFC(FURNISHINGELEMENT|FURNITURE|SYSTEMFURNITUREELEMENT)$/, 'Inredning', 'tra'],
  [/^IFC(PIPESEGMENT|PIPEFITTING|FLOWSEGMENT|FLOWFITTING|VALVE|FLOWCONTROLLER|PUMP|TANK|FLOWMETER|FLOWMOVINGDEVICE|FLOWSTORAGEDEVICE|FLOWTREATMENTDEVICE|DISTRIBUTIONFLOWELEMENT|PIPE)$/, 'Rör', 'pipe'],
  [/^IFC(DUCTSEGMENT|DUCTFITTING|DUCTSILENCER|DAMPER|AIRTERMINAL|AIRTERMINALBOX|FAN|AIRTOAIRHEATRECOVERY|UNITARYEQUIPMENT)$/, 'Ventilation', 'ventkanal'],
  [/^IFC(SANITARYTERMINAL|WASTETERMINAL|FIRESUPPRESSIONTERMINAL|STACKTERMINAL)$/, 'Sanitet & don', 'porslin'],
  [/^IFC(SPACEHEATER|FLOWTERMINAL|HEATEXCHANGER|BOILER|COIL|CHILLER|ENERGYCONVERSIONDEVICE)$/, 'Värme & kyla', 'radiator'],
  [/^IFC(CABLECARRIERSEGMENT|CABLECARRIERFITTING|CABLESEGMENT|LIGHTFIXTURE|OUTLET|ELECTRICAPPLIANCE|SWITCHINGDEVICE|JUNCTIONBOX|ELECTRICDISTRIBUTIONBOARD|LAMP)$/, 'El', 'el'],
  [/^IFC(DISCRETEACCESSORY|MECHANICALFASTENER|FASTENER|BUILDINGELEMENTPART|ELEMENTASSEMBLY)$/, 'Upphängning', 'galv'],
];
const FARGKAT = new Set(['Väggar', 'Bjälklag', 'Ytskikt', 'Inredning', 'Övrigt', 'Stomme', 'Fönster & dörrar']);
const DOLJ = /^IFC(SPACE|OPENINGELEMENT|OPENINGSTANDARDCASE|ANNOTATION|GRID|VIRTUALELEMENT|SITE|ZONE|SPATIALZONE|EXTERNALSPATIALELEMENT)$/;
function katOf(typ) { for (const [re, k, m] of KAT) if (re.test(typ)) return [k, m]; return ['Övrigt', null]; }
const disc = (name) => { const n = String(name || '').toUpperCase(); if (/(^|[-_ ])A\d?-\d{2}|ARK|(^|[-_ ])A([-_ .]|$)/.test(n)) return 'A'; if (/(^|[-_ ])KP-\d{2}/.test(n)) return 'KP'; if (/(^|[-_ ])K-\d{2}|KONSTR|(^|[-_ ])K([-_ .]|$)/.test(n)) return 'K'; if (/(^|[-_ ])(V-?57|VENT|LUFT)/.test(n)) return 'V'; if (/(^|[-_ ])(E-?6\d|EL)([-_ .]|$)/.test(n)) return 'E'; if (/SPRINK|(^|[-_ ])SPR/.test(n)) return 'SPR'; if (/(^|[-_ ])(V|VS|W)[-_ .]?\d{0,2}/.test(n)) return 'VS'; return 'Modell'; };

// installationskategorier: får namn och objekttyp sparade per element (för systemfärger och rörtyp)
const INSTKAT = new Set(['Rör', 'Ventilation', 'Värme & kyla', 'Sanitet & don', 'El', 'Upphängning']);
// IFC-strängar: \X\HH (latin-1), \X2\HHHH…\X0\ (UTF-16) och \S\c
function dec(s) {
  s = s == null ? '' : String(s); if (s.indexOf('\\') < 0) return s;
  return s.replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (m, h) => { let o = ''; for (let i = 0; i + 3 < h.length; i += 4) o += String.fromCharCode(parseInt(h.substr(i, 4), 16)); return o; })
    .replace(/\\X\\([0-9A-F]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\S\\(.)/g, (m, c) => String.fromCharCode(c.charCodeAt(0) + 128));
}
/* Läser en IFC-fil till grupper i scenen. Geometrin slås ihop per våning, kategori och material så att även
   stora modeller ritas snabbt; varje element behåller sina triangelintervall för val och markering. */
async function loadIfc(V, bytes, name, onProgress) {
  const api = await ifcInit(); const { THREE } = V;
  // alla filer i projektet delar samma origo, annars hamnar VS bredvid arkitekten; första filen bestämmer det
  const id = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false, CIRCLE_SEGMENTS: 24 });
  const W = G.WebIFC;
  const typOf = new Map(); const namn = new Map(); const vaning = new Map(); const vaningar = [];
  const lineName = (eid) => { try { const l = api.GetLine(id, eid); return { n: dec(l.Name && l.Name.value), o: dec(l.ObjectType && l.ObjectType.value), g: (l.GlobalId && l.GlobalId.value) || '', d: dec(l.Description && l.Description.value), tag: dec(l.Tag && l.Tag.value) }; } catch (e) { return { n: '', o: '', g: '', d: '', tag: '' }; } };
  // våningar
  try {
    const sids = api.GetLineIDsWithType(id, W.IFCBUILDINGSTOREY); for (let i = 0; i < sids.size(); i++) { const s = api.GetLine(id, sids.get(i)); vaningar.push({ id: sids.get(i), namn: (s.Name && s.Name.value) || ('Våning ' + (i + 1)), elev: s.Elevation ? +s.Elevation.value : i }); }
    const rel = api.GetLineIDsWithType(id, W.IFCRELCONTAINEDINSPATIALSTRUCTURE);
    for (let i = 0; i < rel.size(); i++) { const r = api.GetLine(id, rel.get(i)); const st = r.RelatingStructure && r.RelatingStructure.value; (r.RelatedElements || []).forEach(e => vaning.set(e.value, st)); }
    // element i aggregat (t.ex. trappor, tak) ärver förälderns våning
    const agg = api.GetLineIDsWithType(id, W.IFCRELAGGREGATES);
    for (let i = 0; i < agg.size(); i++) { const r = api.GetLine(id, agg.get(i)); const p = r.RelatingObject && r.RelatingObject.value; const st = vaning.get(p); if (st) (r.RelatedObjects || []).forEach(e => { if (!vaning.has(e.value)) vaning.set(e.value, st); }); }
  } catch (e) { /* modellen saknar rumslig struktur */ }
  vaningar.sort((a, b) => a.elev - b.elev);
  const typ = (eid) => { let t = typOf.get(eid); if (t == null) { try { t = api.GetNameFromTypeCode(api.GetLineType(id, eid)) || ''; } catch (e) { t = ''; } t = String(t).toUpperCase(); typOf.set(eid, t); } return t; };

  const hinkar = new Map(); // nyckel -> {pos:[], nor:[], idx:[], el:[[eid,start,count]], kat, mat, st}
  const el = new Map(); // eid -> info
  let nEl = 0, nTri = 0;
  const m4 = new THREE.Matrix4(), n3 = new THREE.Matrix3(), v = new THREE.Vector3();
  const disciplin = disc(name);
  api.StreamAllMeshes(id, (mesh) => {
    const eid = mesh.expressID; const t = typ(eid); if (DOLJ.test(t)) return;
    let [kat, mat] = katOf(t); let info = null;
    if (mat === 'pipe' || INSTKAT.has(kat) || kat === 'Övrigt' || kat === 'Väggar' || kat === 'Bjälklag' || kat === 'Ytskikt' || kat === 'Stomme') info = lineName(eid);
    // plåt med färgord i namnet ("Rött plåttak") ritas som lackerad plåt i den färgen, även om modellen ger underlagets stil
    let plat = null; if (info && /PLÅT|PLAT\b|FALS/i.test(info.n + ' ' + info.o)) { const t2 = (info.n + ' ' + info.o).toLowerCase(); plat = /röd|rött|röda/.test(t2) ? '8a2e24' : /svart/.test(t2) ? '25272a' : /grön/.test(t2) ? '3d5a46' : /blå/.test(t2) ? '2f4a66' : /vit/.test(t2) ? 'e9e9e6' : '6d7176'; }
    if (mat === 'pipe') mat = pipeMat(info.n + ' ' + info.o + ' ' + info.d);
    if (kat === 'Väggar' && info && /(^|\s)IV|INNER|INTERIOR|GIPS|LÄTT/i.test(info.n + ' ' + info.o)) mat = 'innervagg';
    if (kat === 'Bjälklag' && t === 'IFCSLAB' && info && /TAK|ROOF/i.test(info.n + ' ' + info.o)) mat = 'tak';
    if (kat === 'Stomme' && /STÅL|STEEL|HEA|HEB|IPE|VKR|KKR|UPE/i.test((info || lineName(eid)).n)) mat = 'stalbalk';
    const pgs = mesh.geometries; const st = vaning.get(eid) || 0;
    for (let i = 0; i < pgs.size(); i++) {
      const pg = pgs.get(i); const gm = api.GetGeometry(id, pg.geometryExpressID);
      const vd = api.GetVertexArray(gm.GetVertexData(), gm.GetVertexDataSize()); const id3 = api.GetIndexArray(gm.GetIndexData(), gm.GetIndexDataSize());
      const col = pg.color; let mk = mat;
      if (col && col.w < .95 && (kat === 'Fönster & dörrar' || kat === 'Väggar' || kat === 'Övrigt')) mk = 'glas';
      const hex = ((Math.round(col.x * 255) << 16) | (Math.round(col.y * 255) << 8) | Math.round(col.z * 255));
      if (!mk) mk = 'c' + hex;
      if (plat && mk !== 'glas') mk = 'plat#' + plat;
      else if (mk !== 'glas' && mk[0] !== 'c' && FARGKAT.has(kat) && Math.max(col.x, col.y, col.z) - Math.min(col.x, col.y, col.z) > .14) mk = mk + '#' + hex.toString(16).padStart(6, '0');
      const key = st + '|' + kat + '|' + mk;
      let hk = hinkar.get(key); if (!hk) { hk = { pos: [], nor: [], idx: [], el: [], kat, mat: mk, st, nv: 0 }; hinkar.set(key, hk); }
      m4.fromArray(pg.flatTransformation); n3.getNormalMatrix(m4);
      const bas = hk.nv; const start = hk.idx.length;
      for (let k = 0; k < vd.length; k += 6) {
        v.set(vd[k], vd[k + 1], vd[k + 2]).applyMatrix4(m4); if (!V.origo) V.origo = new THREE.Vector3(Math.round(v.x), Math.round(v.y), Math.round(v.z)); hk.pos.push(v.x - V.origo.x, v.y - V.origo.y, v.z - V.origo.z);
        v.set(vd[k + 3], vd[k + 4], vd[k + 5]).applyMatrix3(n3).normalize(); hk.nor.push(v.x, v.y, v.z);
      }
      hk.nv += vd.length / 6; for (let k = 0; k < id3.length; k++) hk.idx.push(bas + id3[k]);
      hk.el.push([eid, start, id3.length]); nTri += id3.length / 3;
      gm.delete();
    }
    if (!el.has(eid)) { el.set(eid, INSTKAT.has(kat) && info ? { t, kat, st, o: [info.o, info.d].filter(Boolean).join(' '), n: info.n } : { t, kat, st }); nEl++; if (onProgress && nEl % 400 === 0) onProgress(nEl); }
  });
  // system (IfcSystem/IfcDistributionSystem via IfcRelAssignsToGroup): namn och kod per element
  const sysOf = new Map(); const system = [];
  try {
    const rg = api.GetLineIDsWithType(id, W.IFCRELASSIGNSTOGROUP);
    for (let i = 0; i < rg.size(); i++) {
      const r = api.GetLine(id, rg.get(i)); const gid = r.RelatingGroup && r.RelatingGroup.value; if (!gid || !/SYSTEM/.test(typ(gid))) continue;
      const gl = api.GetLine(id, gid); const sx = system.length; let n = 0;
      (r.RelatedObjects || []).forEach(e => { if (!sysOf.has(e.value) && el.has(e.value)) { sysOf.set(e.value, sx); n++; } });
      system.push({ id: gid, namn: dec(gl.Name && gl.Name.value), kod: dec((gl.Description && gl.Description.value) || (gl.ObjectType && gl.ObjectType.value) || ''), n });
    }
  } catch (e) { /* modellen saknar system */ }
  // isolering och andra beklädnader hör till röret de sitter på (IfcRelCoversBldgElements) och ärver dess system
  const vardOf = new Map();
  try {
    const rc = api.GetLineIDsWithType(id, W.IFCRELCOVERSBLDGELEMENTS);
    for (let i = 0; i < rc.size(); i++) { const r = api.GetLine(id, rc.get(i)); const h = r.RelatingBuildingElement && r.RelatingBuildingElement.value; if (h) (r.RelatedCoverings || []).forEach(c => { if (el.has(c.value)) vardOf.set(c.value, h); }); }
  } catch (e) { /* inga beklädnader */ }
  const grp = new THREE.Group(); grp.name = name; grp.userData = { ifc: true, name, disciplin, model: id, vaningar, el, api, system, sysOf, vardOf };
  for (const hk of hinkar.values()) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(hk.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(hk.nor, 3));
    g.setIndex(hk.nv > 65535 ? new THREE.Uint32BufferAttribute(hk.idx, 1) : new THREE.Uint16BufferAttribute(hk.idx, 1)); g.computeBoundingSphere();
    const mat = hk.mat.startsWith('c') ? V.mats.color(+hk.mat.slice(1)) : V.mats(hk.mat);
    const m = new THREE.Mesh(g, mat); m.castShadow = hk.mat !== 'glas'; m.receiveShadow = true; m.userData = { kat: hk.kat, st: hk.st, el: hk.el, grp, mat: hk.mat };
    if (hk.mat === 'glas') m.renderOrder = 2;
    grp.add(m);
  }
  grp.userData.stats = { element: nEl, trianglar: Math.round(nTri), vaningar: vaningar.length };
  grp.userData.info = (eid) => { const l = lineName(eid); const s = vaningar.find(x => x.id === (vaning.get(eid) || 0)); const i = el.get(eid) || {}; const sy = system[sysOf.has(eid) ? sysOf.get(eid) : sysOf.get(vardOf.get(eid))]; return { id: eid, typ: i.t ? 'Ifc' + i.t.charAt(3) + i.t.slice(4).toLowerCase() : '', kat: i.kat, namn: l.n, objekttyp: l.o, beskrivning: l.d, guid: l.g, tag: l.tag, vaning: s ? s.namn : '', system: sy ? [sy.kod, sy.namn].filter(Boolean).join(' · ') : '' }; };
  // egenskapsuppsättningar och material läses först när någon frågar (relationerna kan vara hundratusentals)
  let relIx = null;
  const relBygg = () => {
    relIx = { p: new Map(), t: new Map(), m: new Map() }; const add = (M, k, v) => { const a = M.get(k); if (a) a.push(v); else M.set(k, [v]); };
    try { const r = api.GetLineIDsWithType(id, W.IFCRELDEFINESBYPROPERTIES); for (let i = 0; i < r.size(); i++) { const l = api.GetLine(id, r.get(i)); const pd = l.RelatingPropertyDefinition && l.RelatingPropertyDefinition.value; if (pd) (l.RelatedObjects || []).forEach(o => add(relIx.p, o.value, pd)); } } catch (e) { /* inga */ }
    try { const r = api.GetLineIDsWithType(id, W.IFCRELDEFINESBYTYPE); for (let i = 0; i < r.size(); i++) { const l = api.GetLine(id, r.get(i)); const tp = l.RelatingType && l.RelatingType.value; if (tp) (l.RelatedObjects || []).forEach(o => relIx.t.set(o.value, tp)); } } catch (e) { /* inga */ }
    try { const r = api.GetLineIDsWithType(id, W.IFCRELASSOCIATESMATERIAL); for (let i = 0; i < r.size(); i++) { const l = api.GetLine(id, r.get(i)); const m = l.RelatingMaterial && l.RelatingMaterial.value; if (m) (l.RelatedObjects || []).forEach(o => add(relIx.m, o.value, m)); } } catch (e) { /* inga */ }
  };
  const val = v => { if (v == null) return ''; if (typeof v === 'object') { if ('value' in v) return val(v.value); return ''; } return typeof v === 'string' ? dec(v) : v; };
  const psetOf = (pid) => { try { const l = api.GetLine(id, pid, true); const namn = dec(l.Name && l.Name.value) || 'Egenskaper'; const rows = [];
    (l.HasProperties || []).forEach(q => { if (!q || !q.Name) return; const v = q.NominalValue != null ? val(q.NominalValue) : q.EnumerationValues ? (q.EnumerationValues || []).map(val).join(', ') : ''; rows.push([dec(q.Name.value), v]); });
    (l.Quantities || []).forEach(q => { if (!q || !q.Name) return; const v = ['LengthValue', 'AreaValue', 'VolumeValue', 'CountValue', 'WeightValue', 'TimeValue'].map(k => q[k] && val(q[k])).find(x => x !== undefined && x !== ''); rows.push([dec(q.Name.value), v ?? '']); });
    return rows.length ? { namn, rows } : null; } catch (e) { return null; } };
  const namesIn = (o, d, out) => { if (!o || d > 5 || typeof o !== 'object') return out; if (Array.isArray(o)) { o.forEach(x => namesIn(x, d + 1, out)); return out; } if (o.Name && typeof o.Name.value === 'string' && /MATERIAL$/i.test(api.GetNameFromTypeCode ? (api.GetNameFromTypeCode(o.type) || '') : 'MATERIAL')) out.add(dec(o.Name.value)); for (const k of Object.keys(o)) if (k !== 'Name' && o[k] && typeof o[k] === 'object') namesIn(o[k], d + 1, out); return out; };
  grp.userData.props = (eid) => {
    if (!relIx) relBygg();
    const ps = (relIx.p.get(eid) || []).map(psetOf).filter(Boolean);
    const tp = relIx.t.get(eid); if (tp) { try { const t = api.GetLine(id, tp); (t.HasPropertySets || []).forEach(h => { const x = psetOf(h.value); if (x) { x.namn += ' (typ)'; ps.push(x); } }); } catch (e) { /* typen saknar egenskaper */ } }
    const mat = new Set(); (relIx.m.get(eid) || []).forEach(m => { try { namesIn(api.GetLine(id, m, true), 0, mat); } catch (e) { /* okänt material */ } });
    return { psets: ps, material: [...mat].filter(Boolean).join(', ') };
  };
  grp.userData.geomOf = (mesh, eid) => { const r = mesh.userData.el.filter(x => x[0] === eid); if (!r.length) return null; const src = mesh.geometry; const idx = []; r.forEach(([, s, c]) => { for (let k = 0; k < c; k++) idx.push(src.index.getX(s + k)); }); const g = new THREE.BufferGeometry(); g.setAttribute('position', src.getAttribute('position')); g.setAttribute('normal', src.getAttribute('normal')); g.setIndex(idx); return g; };
  grp.userData.eidAt = (hit) => { const fi = hit.faceIndex * 3; const r = hit.object.userData.el; let lo = 0, hi = r.length - 1; while (lo <= hi) { const mid = (lo + hi) >> 1; const [, s, c] = r[mid]; if (fi < s) hi = mid - 1; else if (fi >= s + c) lo = mid + 1; else return r[mid][0]; } return null; };
  V.root.add(grp);
  return grp;
}

// zip med IFC-filer (SheetJS CFB läser zip) -> [{name, bytes}]
function unzipIfc(buf) {
  const CFB = G.XLSX && G.XLSX.CFB; if (!CFB) throw new Error('zip-läsaren saknas');
  const z = CFB.read(new Uint8Array(buf), { type: 'array' }); const out = [];
  z.FileIndex.forEach((f, i) => { const p = z.FullPaths[i] || f.name; if (f.type === 2 && /\.ifc$/i.test(p) && f.content) out.push({ name: p.split('/').pop(), bytes: f.content instanceof Uint8Array ? f.content : new Uint8Array(f.content) }); });
  return out;
}

G.V3D = { load, create, loadIfc, unzipIfc, ifcInit, pipeMat, katOf, disc, MAT_DEF, INSTKAT, dec };
})(typeof window !== 'undefined' ? window : self);
