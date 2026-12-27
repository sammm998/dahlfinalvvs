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
    const moved = ctl.update();
    if (V.onFrame) V.onFrame();
    if (dirty || moved || kvar > 0) {
      dirty = false; still = performance.now(); kvar = Math.max(0, kvar - 1);
      R.render(scene, cam); L2.render(scene, cam); fin = false; return;
    }
    if (!fin && comp && foto && performance.now() - still > 180) { comp.render(); fin = true; }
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
  function fit(dir, obj, instant) {
    root.updateMatrixWorld(true); const b = bounds(obj); if (b.isEmpty()) return; ljus(obj ? bounds() : b);
    const c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3()); const r = Math.max(s.length() / 2, .3);
    const d = (dir && dir.clone ? dir : new THREE.Vector3(...(VY[dir] || VY.iso))).normalize();
    const dist = r / Math.sin(cam.fov * Math.PI / 360) * (opt.tight || .82);
    const nyPos = c.clone().addScaledVector(d, dist);
    if (dir === 'top' || (d.y < -.99)) cam.up.set(0, 0, -1); else cam.up.set(0, 1, 0);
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

  // val med musen
  const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
  function pick(ev) {
    const r = R.domElement.getBoundingClientRect(); const v = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(v, cam); root.updateMatrixWorld(true); const hits = ray.intersectObjects(root.children, true).filter(x => x.object.visible && !x.object.userData.noPick && R.clippingPlanes.every(p => p.distanceToPoint(x.point) >= -1e-4) && visibleChain(x.object));
    return hits[0] || null;
  }
  const visibleChain = o => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
  let downAt = null;
  R.domElement.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
  R.domElement.addEventListener('pointerup', e => { if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return; downAt = null; if (V.onPick) V.onPick(pick(e), e); });
  R.domElement.addEventListener('dblclick', e => { const hit = pick(e); if (hit) { const d = cam.position.clone().sub(ctl.target); flyTo(hit.point.clone().add(d.multiplyScalar(.45)), hit.point.clone(), 800); } });
  R.domElement.addEventListener('pointerdown', () => { if (ctl.autoRotate) { ctl.autoRotate = false; if (V.onSpin) V.onSpin(false); } });

  function label(text, pos, cls) { const d = document.createElement('div'); d.className = 'v3d-lbl ' + (cls || ''); d.textContent = text; const o = new T.CSS2DObject(d); o.position.copy(pos); o.userData.noFit = true; return o; }
  function highlight(geom, matrix) { clearHl(); if (!geom) return; const m = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: 0x3aa0ff, transparent: true, opacity: .16, depthWrite: false, depthTest: true, polygonOffset: true, polygonOffsetFactor: -2 })); if (matrix) m.applyMatrix4(matrix); m.userData.noPick = true; m.renderOrder = 5; hl.add(m); const e = new THREE.LineSegments(new THREE.EdgesGeometry(geom, 30), new THREE.LineBasicMaterial({ color: 0x1f8fff, transparent: true, opacity: .95, depthTest: false })); if (matrix) e.applyMatrix4(matrix); hl.add(e); dirty = true; }
  function clearHl() { hl.children.slice().forEach(c => { hl.remove(c); c.geometry && c.geometry !== undefined && c.geometry.dispose && c.geometry.dispose(); }); dirty = true; }
  function shot(name) { comp && foto ? comp.render() : R.render(scene, cam); const a = document.createElement('a'); a.href = R.domElement.toDataURL('image/png'); a.download = (name || 'modell') + '.png'; a.click(); dirty = true; }
  function dispose() { alive = false; ro.disconnect(); ctl.dispose(); root.traverse(o => { o.geometry && o.geometry.dispose(); }); mats.all().forEach(m => m.dispose()); env.dispose(); pmrem.dispose(); R.dispose(); R.forceContextLoss && R.forceContextLoss(); host.remove(); }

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

  const V = { T, THREE, scene, root, cam, ctl, R, mats, fit, setClip, bounds, label, highlight, clearHl, shot, dispose, cylinder, tube, block, V3, pipeMat,
    render: () => { dirty = true; }, still: () => { kvar = 2; dirty = true; }, tween, flyTo, buildUp, explode,
    spin: (on) => { ctl.autoRotate = !!on; ctl.autoRotateSpeed = .7; dirty = true; }, onSpin: null,
    setFoto: (on) => { foto = !!on; dirty = true; }, setGround: (on) => { golv.visible = mark.visible = !!on; dirty = true; },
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

/* Läser en IFC-fil till grupper i scenen. Geometrin slås ihop per våning, kategori och material så att även
   stora modeller ritas snabbt; varje element behåller sina triangelintervall för val och markering. */
async function loadIfc(V, bytes, name, onProgress) {
  const api = await ifcInit(); const { THREE } = V;
  // alla filer i projektet delar samma origo, annars hamnar VS bredvid arkitekten; första filen bestämmer det
  const id = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false, CIRCLE_SEGMENTS: 24 });
  const W = G.WebIFC;
  const typOf = new Map(); const namn = new Map(); const vaning = new Map(); const vaningar = [];
  const lineName = (eid) => { try { const l = api.GetLine(id, eid); return { n: (l.Name && l.Name.value) || '', o: (l.ObjectType && l.ObjectType.value) || '', g: (l.GlobalId && l.GlobalId.value) || '', d: (l.Description && l.Description.value) || '', tag: (l.Tag && l.Tag.value) || '' }; } catch (e) { return { n: '', o: '', g: '', d: '', tag: '' }; } };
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
    if (mat === 'pipe' || kat === 'Övrigt' || kat === 'Väggar' || kat === 'Bjälklag' || kat === 'Ytskikt' || kat === 'Stomme') info = lineName(eid);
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
    if (!el.has(eid)) { el.set(eid, { t, kat, st }); nEl++; if (onProgress && nEl % 400 === 0) onProgress(nEl); }
  });
  const grp = new THREE.Group(); grp.name = name; grp.userData = { ifc: true, name, disciplin, model: id, vaningar, el, api };
  for (const hk of hinkar.values()) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(hk.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(hk.nor, 3));
    g.setIndex(hk.nv > 65535 ? new THREE.Uint32BufferAttribute(hk.idx, 1) : new THREE.Uint16BufferAttribute(hk.idx, 1)); g.computeBoundingSphere();
    const mat = hk.mat.startsWith('c') ? V.mats.color(+hk.mat.slice(1)) : V.mats(hk.mat);
    const m = new THREE.Mesh(g, mat); m.castShadow = hk.mat !== 'glas'; m.receiveShadow = true; m.userData = { kat: hk.kat, st: hk.st, el: hk.el, grp };
    if (hk.mat === 'glas') m.renderOrder = 2;
    grp.add(m);
  }
  grp.userData.stats = { element: nEl, trianglar: Math.round(nTri), vaningar: vaningar.length };
  grp.userData.info = (eid) => { const l = lineName(eid); const s = vaningar.find(x => x.id === (vaning.get(eid) || 0)); const i = el.get(eid) || {}; return { id: eid, typ: i.t ? 'Ifc' + i.t.charAt(3) + i.t.slice(4).toLowerCase() : '', kat: i.kat, namn: l.n, objekttyp: l.o, beskrivning: l.d, guid: l.g, tag: l.tag, vaning: s ? s.namn : '' }; };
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

G.V3D = { load, create, loadIfc, unzipIfc, ifcInit, pipeMat, katOf, disc, MAT_DEF };
})(typeof window !== 'undefined' ? window : self);
