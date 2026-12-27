/* Startsidans byggplats i three.js: huset byggs från grund till tak medan besökaren skrollar.
 * Allt ritas ur timeline.ts för ett förlopp 0..1; scenen läser förloppet varje bildruta och följer det mjukt. */
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import {
  BASE_TOP, EAVE, HOUSE_D, HOUSE_W, MAST, PLANK_COUNT, RISE, SCAFFOLD_TOP, SLOPE, STOCK, STOREY, TRUSS_COUNT, WALL_T, WALLS,
  clamp01, computeFrame, hookTarget, lerp, smooth, solidSpans, trussX,
} from "./timeline";
import type { HookTarget, SiteFrame, Wall } from "./timeline";

type V3 = THREE.Vector3;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const HIDDEN = 0.0001;

/* ---------------------------------------------------------------- tillstånd som delas per bildruta */
const WALL_CLIP = new THREE.Plane(V(0, -1, 0), 0);
const SCAFFOLD_CLIP = new THREE.Plane(V(0, -1, 0), 0);
const SHEATHING_CLIP = new THREE.Plane(V(-1, 0, 0), -10);
const TILE_CLIP = new THREE.Plane(V(-1, 0, 0), -10);

interface Live { frame: SiteFrame; target: HookTarget; hook: V3; time: number; still: boolean }

function beam(a: V3, b: V3, t: number): THREE.Matrix4 {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(UP, d.normalize());
  return new THREE.Matrix4().compose(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), q, V(t, len, t));
}
const block = (x: number, y: number, z: number, s: V3) => new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion(), s);

const BOX = new THREE.BoxGeometry();
function beams(ms: THREE.Matrix4[], mat: THREE.Material, geo: THREE.BufferGeometry = BOX, cast = true): THREE.InstancedMesh {
  const im = new THREE.InstancedMesh(geo, mat, Math.max(1, ms.length));
  ms.forEach((m, i) => im.setMatrixAt(i, m));
  im.count = ms.length;
  im.instanceMatrix.needsUpdate = true;
  im.computeBoundingSphere();
  im.castShadow = cast; im.receiveShadow = true;
  return im;
}
function box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0, cast = true, recv = false): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = recv;
  return m;
}

/* ---------------------------------------------------------------- texturer, målade i kod */
function canvas(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const el = document.createElement("canvas");
  el.width = w; el.height = h;
  const c = el.getContext("2d");
  if (c) draw(c);
  return el;
}
function rnd(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// En normalkarta ur en höjdkarta (ljust = högt), så fogar och skarvar fångar ljuset.
function normalFrom(height: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const w = height.width, h = height.height;
  const src = height.getContext("2d")!.getImageData(0, 0, w, h).data;
  return canvas(w, h, (c) => {
    const out = c.createImageData(w, h);
    const at = (x: number, y: number) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const n = V(-dx, dy, 1).normalize();
      const i = (y * w + x) * 4;
      out.data[i] = (n.x * 0.5 + 0.5) * 255; out.data[i + 1] = (n.y * 0.5 + 0.5) * 255; out.data[i + 2] = (n.z * 0.5 + 0.5) * 255; out.data[i + 3] = 255;
    }
    c.putImageData(out, 0, 0);
  });
}
function tex(el: HTMLCanvasElement, rx: number, ry: number, color: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(el);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.anisotropy = 8;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Tegel i halvstensförband, en meter per bild: 250 × 65 mm sten och 10 mm fog.
function brickMaps() {
  const S = 512, course = S * 0.075, len = S * 0.26, r = rnd(7);
  const height = canvas(S, S, (c) => {
    c.fillStyle = "#3a3a3a"; c.fillRect(0, 0, S, S);
    for (let row = 0; row * course < S; row++) {
      const off = row % 2 ? len / 2 : 0;
      for (let x = -len; x < S + len; x += len) {
        const g = 200 + r() * 40;
        c.fillStyle = `rgb(${g},${g},${g})`;
        c.fillRect(x + off + 2.6, row * course + 2.6, len - 5.2, course - 5.2);
      }
    }
  });
  const color = canvas(S, S, (c) => {
    c.fillStyle = "#b8ae9f"; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 4000; i++) { c.fillStyle = r() > 0.5 ? "rgba(90,84,74,.18)" : "rgba(230,224,212,.18)"; c.fillRect(r() * S, r() * S, 1.5, 1.5); }
    for (let row = 0; row * course < S; row++) {
      const off = row % 2 ? len / 2 : 0;
      for (let x = -len; x < S + len; x += len) {
        const base = [[132, 52, 38], [118, 46, 34], [146, 62, 44], [104, 44, 36], [150, 74, 52]][Math.floor(r() * 5)];
        const k = 0.85 + r() * 0.25;
        const bx = x + off + 2.6, by = row * course + 2.6, bw = len - 5.2, bh = course - 5.2;
        const g = c.createLinearGradient(bx, by, bx + bw, by + bh);
        g.addColorStop(0, `rgb(${base[0] * k},${base[1] * k},${base[2] * k})`);
        g.addColorStop(1, `rgb(${base[0] * k * 0.86},${base[1] * k * 0.86},${base[2] * k * 0.86})`);
        c.fillStyle = g; c.fillRect(bx, by, bw, bh);
        for (let i = 0; i < 26; i++) { c.fillStyle = r() > 0.5 ? "rgba(40,16,10,.22)" : "rgba(210,140,110,.16)"; c.fillRect(bx + r() * bw, by + r() * bh, 1 + r() * 2.5, 1 + r() * 2); }
      }
    }
  });
  return { color, normal: normalFrom(height, 3.2) };
}

// Lertegelpannor: rader med rundade pannor, en bild ≈ 2,5 m.
function tileMaps() {
  const S = 512, cols = 8, rows = 7, tw = S / cols, th = S / rows, r = rnd(11);
  const height = canvas(S, S, (c) => {
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const x = col * tw, y = row * th;
      const g = c.createLinearGradient(x, 0, x + tw, 0);
      g.addColorStop(0, "#303030"); g.addColorStop(0.5, "#f0f0f0"); g.addColorStop(1, "#303030");
      c.fillStyle = g; c.fillRect(x, y, tw, th);
      const s = c.createLinearGradient(0, y, 0, y + th);
      s.addColorStop(0, "rgba(0,0,0,.7)"); s.addColorStop(0.15, "rgba(0,0,0,0)"); s.addColorStop(1, "rgba(0,0,0,0)");
      c.fillStyle = s; c.fillRect(x, y, tw, th);
    }
  });
  const color = canvas(S, S, (c) => {
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const x = col * tw, y = row * th, k = 0.82 + r() * 0.3;
      const g = c.createLinearGradient(x, 0, x + tw, 0);
      g.addColorStop(0, `rgb(${92 * k},${38 * k},${26 * k})`);
      g.addColorStop(0.5, `rgb(${168 * k},${78 * k},${50 * k})`);
      g.addColorStop(1, `rgb(${88 * k},${36 * k},${24 * k})`);
      c.fillStyle = g; c.fillRect(x, y, tw, th);
      c.fillStyle = "rgba(20,8,4,.45)"; c.fillRect(x, y, tw, th * 0.1);
      for (let i = 0; i < 30; i++) { c.fillStyle = r() > 0.6 ? "rgba(60,60,50,.18)" : "rgba(220,160,120,.12)"; c.fillRect(x + r() * tw, y + r() * th, 2, 2); }
    }
  });
  return { color, normal: normalFrom(height, 2.4) };
}

// Grusig sand för marken.
function groundMaps() {
  const S = 512, r = rnd(3);
  const height = canvas(S, S, (c) => {
    c.fillStyle = "#808080"; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 9000; i++) {
      const g = Math.floor(r() * 255); c.fillStyle = `rgba(${g},${g},${g},.5)`;
      const s = 1 + r() * 4; c.beginPath(); c.arc(r() * S, r() * S, s, 0, Math.PI * 2); c.fill();
    }
  });
  const color = canvas(S, S, (c) => {
    c.fillStyle = "#8d7558"; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 260; i++) {
      c.fillStyle = r() > 0.5 ? "rgba(120,96,70,.25)" : "rgba(80,64,46,.25)";
      c.beginPath(); c.arc(r() * S, r() * S, 10 + r() * 40, 0, Math.PI * 2); c.fill();
    }
    for (let i = 0; i < 14000; i++) {
      const pick = r();
      c.fillStyle = pick > 0.7 ? "rgba(190,170,140,.55)" : pick > 0.4 ? "rgba(70,56,42,.5)" : "rgba(140,120,100,.5)";
      const s = 0.6 + r() * 2.4; c.fillRect(r() * S, r() * S, s, s);
    }
  });
  return { color, normal: normalFrom(height, 1.6) };
}

function speckle(base: string, dark: string, light: string, seed: number) {
  const r = rnd(seed);
  return canvas(256, 256, (c) => {
    c.fillStyle = base; c.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 5000; i++) { c.fillStyle = i % 2 ? dark : light; c.globalAlpha = 0.05 + r() * 0.12; const s = 1 + r() * 3; c.fillRect(r() * 256, r() * 256, s, s); }
  });
}
function grain(base: string, line: string, seed: number) {
  const r = rnd(seed);
  return canvas(256, 256, (c) => {
    c.fillStyle = base; c.fillRect(0, 0, 256, 256); c.strokeStyle = line;
    for (let i = 0; i < 90; i++) {
      c.globalAlpha = 0.08 + r() * 0.2; c.lineWidth = 0.5 + r() * 1.5; const y = r() * 256;
      c.beginPath(); c.moveTo(0, y); c.bezierCurveTo(80, y + r() * 6 - 3, 170, y + r() * 6 - 3, 256, y); c.stroke();
    }
  });
}
function fenceMesh() {
  return canvas(256, 150, (c) => {
    c.clearRect(0, 0, 256, 150); c.strokeStyle = "#d5dade"; c.lineWidth = 1.6;
    for (let x = 6; x < 256; x += 9) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, 150); c.stroke(); }
    for (let y = 6; y < 150; y += 18) { c.beginPath(); c.moveTo(0, y); c.lineTo(256, y); c.stroke(); }
    c.lineWidth = 7; c.strokeRect(3, 3, 250, 144);
  });
}
function containerSide(bg: string, rib: string, label: string) {
  return canvas(1024, 420, (c) => {
    c.fillStyle = bg; c.fillRect(0, 0, 1024, 420); c.fillStyle = rib;
    for (let x = 0; x < 1024; x += 26) { c.globalAlpha = 0.35; c.fillRect(x, 0, 9, 420); }
    c.globalAlpha = 1; c.fillStyle = "#ffffff"; c.font = "800 170px Inter Tight, Inter, Arial, sans-serif"; c.textBaseline = "middle";
    c.fillText(label, 70, 215); c.fillStyle = "#00b5e2"; c.fillRect(70, 320, 330, 12);
  });
}
// Fasad för kvarteren runt tomten: fönsterrader på puts.
function facade(seed: number, tone: string) {
  const r = rnd(seed);
  return canvas(256, 512, (c) => {
    c.fillStyle = tone; c.fillRect(0, 0, 256, 512);
    for (let y = 14; y < 500; y += 34) for (let x = 12; x < 250; x += 30) {
      const lit = r();
      c.fillStyle = lit > 0.9 ? "#a89c80" : lit > 0.5 ? "#5d666c" : "#4b545a"; c.globalAlpha = 0.75; c.fillRect(x, y, 14, 18);
      c.globalAlpha = 0.25; c.fillStyle = "#ffffff"; c.fillRect(x - 1, y + 18, 16, 2); c.globalAlpha = 1;
    }
  });
}

function materials() {
  const ground = groundMaps(), brick = brickMaps(), tiles = tileMaps();
  const wood = tex(grain("#c9a46c", "#7a5a2e", 5), 1, 1, true);
  const board = tex(grain("#b98f58", "#6e4f27", 9), 1, 1, true);
  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);
  return {
    ground: std({ map: tex(ground.color, 130, 130, true), normalMap: tex(ground.normal, 130, 130, false), roughness: 1, color: "#e4dccd" }),
    soil: std({ map: tex(ground.color, 9, 6, true), normalMap: tex(ground.normal, 9, 6, false), color: "#9e8b72", roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    gravel: std({ map: tex(speckle("#a9a49b", "#5e5a53", "#d9d4ca", 21), 6, 4, true), color: "#c4bfb6", roughness: 1 }),
    brick: std({ map: tex(brick.color, 1, 1, true), normalMap: tex(brick.normal, 1, 1, false), roughness: 0.9, side: THREE.DoubleSide, clippingPlanes: [WALL_CLIP], clipShadows: true }),
    brickStack: std({ map: tex(brick.color, 1.2, 1, true), normalMap: tex(brick.normal, 1.2, 1, false), roughness: 0.9 }),
    mortar: std({ color: "#c2bbae", roughness: 0.95 }),
    concrete: std({ map: tex(speckle("#a8a8a2", "#6f6f6a", "#d2d2cc", 13), 1, 1, true), roughness: 0.92 }),
    wood: std({ map: wood, roughness: 0.8 }),
    sheathing: std({ map: board, roughness: 0.85, clippingPlanes: [SHEATHING_CLIP], clipShadows: true }),
    tiles: std({ map: tex(tiles.color, 5.2, 2.2, true), normalMap: tex(tiles.normal, 5.2, 2.2, false), roughness: 0.75, clippingPlanes: [TILE_CLIP], clipShadows: true }),
    steel: std({ color: "#a4adb3", metalness: 0.85, roughness: 0.38, clippingPlanes: [SCAFFOLD_CLIP], clipShadows: true }),
    deck: std({ map: board, roughness: 0.85, clippingPlanes: [SCAFFOLD_CLIP], clipShadows: true }),
    rebar: std({ color: "#7a4632", metalness: 0.6, roughness: 0.7 }),
    crane: std({ color: "#eab308", metalness: 0.35, roughness: 0.5 }),
    dark: std({ color: "#20262b", metalness: 0.6, roughness: 0.5 }),
    frame: std({ color: "#f1f1ec", roughness: 0.55 }),
    glass: std({ color: "#46627a", metalness: 0.35, roughness: 0.08, envMapIntensity: 1.6 }),
    door: std({ color: "#3d4a52", roughness: 0.5, metalness: 0.2 }),
    fence: std({ map: tex(fenceMesh(), 1, 1, true), alphaTest: 0.35, alphaToCoverage: true, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.5 }),
    navy: std({ map: tex(containerSide("#00182a", "#000d17", "Dahl"), 1, 1, true), metalness: 0.3, roughness: 0.55 }),
    office: std({ map: tex(containerSide("#e6e9ec", "#b9c0c6", ""), 1, 1, true), metalness: 0.2, roughness: 0.6 }),
    cabin: std({ color: "#00b5e2", roughness: 0.5 }),
    facadeA: std({ map: tex(facade(31, "#b9b2a6"), 1, 1, true), roughness: 0.95 }),
    facadeB: std({ map: tex(facade(37, "#8e5a48"), 1, 1, true), roughness: 0.95 }),
    facadeC: std({ map: tex(facade(41, "#c8c4bc"), 1, 1, true), roughness: 0.95 }),
  };
}
type M = ReturnType<typeof materials>;

/* ---------------------------------------------------------------- huset */
const SLAB_W = HOUSE_W + 0.4, SLAB_D = HOUSE_D + 0.4;
const ROOF_ANGLE = Math.atan(SLOPE), OVERHANG = 0.6, ROOF_RUN = HOUSE_D / 2 + OVERHANG;
const ROOF_LENGTH = ROOF_RUN * Math.hypot(1, SLOPE), ROOF_W = HOUSE_W + 1.2, RIDGE_Y = BASE_TOP + EAVE + RISE;
const ROOF_EDGE = HOUSE_W / 2 + 0.75;

type Part = { obj: THREE.Object3D; update?: (live: Live, dt: number) => void };

function foundation(m: M): Part {
  const g = new THREE.Group(); g.position.y = 0.008;
  const bed = box(SLAB_W + 1.2, 0.06, SLAB_D + 1.2, m.gravel, 0, 0.03, 0, false, true);
  const slab = box(SLAB_W, BASE_TOP, SLAB_D, m.concrete, 0, 0, 0, true, true);
  const form = new THREE.Group();
  for (const s of [1, -1]) {
    form.add(box(SLAB_W + 0.12, 0.48, 0.05, m.wood, 0, 0.24, s * (SLAB_D / 2 + 0.03)));
    form.add(box(0.05, 0.48, SLAB_D + 0.12, m.wood, s * (SLAB_W / 2 + 0.03), 0.24, 0));
  }
  const bars: THREE.Matrix4[] = [];
  for (let z = -HOUSE_D / 2 + 0.1; z <= HOUSE_D / 2; z += 0.6) bars.push(beam(V(-HOUSE_W / 2, 0.16, z), V(HOUSE_W / 2, 0.16, z), 0.025));
  for (let x = -HOUSE_W / 2 + 0.1; x <= HOUSE_W / 2; x += 0.6) bars.push(beam(V(x, 0.19, -HOUSE_D / 2), V(x, 0.19, HOUSE_D / 2), 0.025));
  const rebar = beams(bars, m.rebar, BOX, false);
  g.add(bed, slab, form, rebar);
  return { obj: g, update: ({ frame }) => {
    bed.scale.set(Math.max(HIDDEN, smooth(frame.bed)), 1, 1);
    const pour = Math.max(HIDDEN, frame.slab);
    slab.scale.set(1, pour, 1); slab.position.set(0, (BASE_TOP * pour) / 2, 0);
    const up = frame.formworkOut >= 1 ? HIDDEN : Math.max(HIDDEN, smooth(frame.formwork));
    form.scale.set(1, up, 1); form.position.y = -0.5 * smooth(frame.formworkOut);
    const laid = frame.slab > 0.6 ? 0 : Math.round(bars.length * frame.rebar);
    rebar.visible = laid > 0; rebar.count = Math.max(1, laid);
  } };
}

type Corner = [number, number, number];
class Faces {
  pos: number[] = []; nor: number[] = []; uv: number[] = [];
  tri(a: Corner, b: Corner, c: Corner, n: Corner) {
    const ab = V(b[0] - a[0], b[1] - a[1], b[2] - a[2]), ac = V(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    const facing = ab.cross(ac).dot(V(...n)) >= 0;
    for (const k of facing ? [a, b, c] : [a, c, b]) {
      this.pos.push(...k); this.nor.push(...n);
      const across = Math.abs(n[2]) > 0.5 ? k[0] : k[2];
      const along = Math.abs(n[1]) > 0.5 && Math.abs(n[2]) < 0.5 ? k[0] : k[1];
      this.uv.push(Math.abs(n[1]) > 0.5 ? along : across, Math.abs(n[1]) > 0.5 ? k[2] : along);
    }
  }
  quad(a: Corner, b: Corner, c: Corner, d: Corner, n: Corner) { this.tri(a, b, c, n); this.tri(a, c, d, n); }
  reveal(x0: number, y0: number, x1: number, y1: number, n: Corner) {
    const d = WALL_T / 2; this.quad([x0, y0, -d], [x1, y1, -d], [x1, y1, d], [x0, y0, d], n);
  }
}
const breaks = (vs: number[]) => [...new Set(vs)].sort((a, b) => a - b);

function wallGeometry(wall: Wall): THREE.BufferGeometry {
  const half = wall.width / 2, depth = WALL_T / 2, f = new Faces();
  const xs = breaks([-half, half, ...wall.openings.flatMap((o) => [o.x, o.x + o.w])]);
  const ys = breaks([0, EAVE, ...wall.openings.flatMap((o) => [o.y, o.y + o.h])]);
  for (const side of [1, -1]) {
    const z = side * depth;
    for (let ci = 0; ci < xs.length - 1; ci++) for (let ri = 0; ri < ys.length - 1; ri++) {
      const x0 = xs[ci], x1 = xs[ci + 1], y0 = ys[ri], y1 = ys[ri + 1], cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      if (!wall.openings.some((o) => cx > o.x && cx < o.x + o.w && cy > o.y && cy < o.y + o.h))
        f.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], [0, 0, side]);
    }
    if (wall.gable) f.tri([-half, EAVE, z], [half, EAVE, z], [0, EAVE + RISE, z], [0, 0, side]);
  }
  f.reveal(-half, 0, half, 0, [0, -1, 0]); f.reveal(-half, 0, -half, EAVE, [-1, 0, 0]); f.reveal(half, 0, half, EAVE, [1, 0, 0]);
  if (wall.gable) { f.reveal(-half, EAVE, 0, EAVE + RISE, [0, 1, 0]); f.reveal(half, EAVE, 0, EAVE + RISE, [0, 1, 0]); }
  else f.reveal(-half, EAVE, half, EAVE, [0, 1, 0]);
  for (const o of wall.openings) {
    f.reveal(o.x, o.y, o.x + o.w, o.y, [0, 1, 0]); f.reveal(o.x, o.y + o.h, o.x + o.w, o.y + o.h, [0, -1, 0]);
    f.reveal(o.x, o.y, o.x, o.y + o.h, [1, 0, 0]); f.reveal(o.x + o.w, o.y, o.x + o.w, o.y + o.h, [-1, 0, 0]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(f.pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(f.nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(f.uv, 2));
  return g;
}
const wallMatrix = (w: Wall) => new THREE.Matrix4().compose(V(w.x, BASE_TOP, w.z), new THREE.Quaternion().setFromAxisAngle(UP, w.rotY), V(1, 1, 1));

function walls(m: M): Part {
  const g = new THREE.Group();
  const built = WALLS.map((wall) => ({ wall, placement: wallMatrix(wall) }));
  for (const { wall } of built) {
    const mesh = new THREE.Mesh(wallGeometry(wall), m.brick);
    mesh.position.set(wall.x, BASE_TOP, wall.z); mesh.rotation.y = wall.rotY; mesh.castShadow = mesh.receiveShadow = true;
    g.add(mesh);
  }
  const capCount = WALLS.reduce((s, w) => s + w.openings.length + 1, 0);
  const caps = new THREE.InstancedMesh(BOX, m.mortar, capCount); caps.frustumCulled = false;
  g.add(caps);
  const local = new THREE.Matrix4(), at = new THREE.Vector3(), size = new THREE.Vector3(), q = new THREE.Quaternion();
  return { obj: g, update: ({ frame }) => {
    let used = 0;
    for (const { wall, placement } of built) for (const [a, b] of solidSpans(wall, frame.wallHeight)) {
      at.set((a + b) / 2, frame.wallHeight, 0); size.set(b - a, 0.05, WALL_T + 0.012);
      caps.setMatrixAt(used++, local.compose(at, q, size).premultiply(placement));
    }
    caps.count = used; caps.instanceMatrix.needsUpdate = true;
  } };
}

function floorPlanks(m: M): Part {
  const g = new THREE.Group(), spanW = HOUSE_W - WALL_T * 2, pw = spanW / PLANK_COUNT, py = BASE_TOP + STOREY - 0.14;
  const planks = Array.from({ length: PLANK_COUNT }, () => {
    const p = box(pw - 0.02, 0.24, HOUSE_D - WALL_T * 2 - 0.02, m.concrete, 0, 0, 0, true, true); p.visible = false; g.add(p); return p;
  });
  return { obj: g, update: ({ frame }) => planks.forEach((p, i) => {
    const laid = clamp01(frame.floor * PLANK_COUNT - i);
    p.visible = laid > 0; p.position.set(-spanW / 2 + pw * (i + 0.5), py + (1 - smooth(laid)) * 3, 0);
  }) };
}

function truss(m: M): THREE.Group {
  const g = new THREE.Group(), run = HOUSE_D / 2 + 0.35, len = run * Math.hypot(1, SLOPE);
  g.add(box(0.1, 0.14, HOUSE_D, m.wood, 0, 0.07, 0));
  for (const s of [1, -1]) {
    const r = box(0.1, 0.14, len, m.wood, 0, RISE - 0.07 - (SLOPE * run) / 2, (s * run) / 2); r.rotation.x = s * ROOF_ANGLE; g.add(r);
    const w = box(0.08, 0.1, 1.9, m.wood, 0, 0.62, s * 1.35, false); w.rotation.x = s * -0.72; g.add(w);
  }
  g.add(box(0.1, RISE - 0.1, 0.1, m.wood, 0, RISE / 2, 0, false));
  return g;
}
function trusses(m: M): Part {
  const g = new THREE.Group();
  const list = Array.from({ length: TRUSS_COUNT }, () => { const t = truss(m); t.visible = false; g.add(t); return t; });
  return { obj: g, update: ({ target, hook }) => list.forEach((t, i) => {
    const seated = i < target.placed;
    t.visible = seated || i === target.carrying;
    if (seated) t.position.set(trussX(i), BASE_TOP + EAVE, 0); else t.position.set(hook.x, hook.y - RISE - 0.5, hook.z);
  }) };
}

function roof(m: M): Part {
  const g = new THREE.Group(), mid = RIDGE_Y - (SLOPE * ROOF_RUN) / 2;
  for (const turn of [0, Math.PI]) {
    const side = new THREE.Group(); side.rotation.y = turn;
    const sh = box(ROOF_W, 0.04, ROOF_LENGTH, m.sheathing, 0, mid + 0.11, ROOF_RUN / 2, true, true); sh.rotation.x = ROOF_ANGLE;
    const ti = box(ROOF_W + 0.1, 0.07, ROOF_LENGTH + 0.1, m.tiles, 0, mid + 0.19, ROOF_RUN / 2, true, true); ti.rotation.x = ROOF_ANGLE;
    side.add(sh, ti); g.add(side);
  }
  const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, ROOF_W + 0.1, 14), m.tiles);
  ridge.rotation.z = Math.PI / 2; ridge.position.y = RIDGE_Y + 0.14; ridge.castShadow = true;
  g.add(ridge);
  return { obj: g };
}

function openings(m: M): Part {
  const g = new THREE.Group();
  const all = WALLS.flatMap((wall) => wall.openings.map((o) => ({ wall, o })));
  const units = all.map(({ wall, o }) => {
    const holder = new THREE.Group(); holder.position.set(wall.x, BASE_TOP, wall.z); holder.rotation.y = wall.rotY;
    const u = new THREE.Group(); u.position.set(o.x + o.w / 2, o.y + o.h / 2, 0); u.scale.setScalar(HIDDEN); u.visible = false;
    if (o.door) u.add(box(o.w, o.h, 0.09, m.door));
    else u.add(box(o.w, o.h, 0.1, m.frame, 0, 0, 0, false), box(o.w - 0.16, o.h - 0.16, 0.13, m.glass, 0, 0, 0, false), box(0.05, o.h - 0.1, 0.15, m.frame, 0, 0, 0, false));
    holder.add(u); g.add(holder); return u;
  });
  return { obj: g, update: ({ frame }) => units.forEach((u, i) => {
    const fit = smooth(clamp01(frame.windows * 2 - i / all.length));
    u.visible = fit > 0; u.scale.setScalar(Math.max(HIDDEN, fit));
  }) };
}

function scaffold(m: M): Part {
  const LEVELS = [1.9, 3.8, SCAFFOLD_TOP], ROWS = [0.75, 1.55];
  const ring = (off: number) => {
    const hx = HOUSE_W / 2 + off, hz = HOUSE_D / 2 + off;
    const cs: Array<[number, number]> = [[-hx, hz], [hx, hz], [hx, -hz], [-hx, -hz]];
    const pts: V3[] = [];
    cs.forEach(([x, z], i) => {
      const [nx, nz] = cs[(i + 1) % 4], bays = Math.round(Math.hypot(nx - x, nz - z) / 2.1);
      for (let b = 0; b < bays; b++) pts.push(V(lerp(x, nx, b / bays), 0, lerp(z, nz, b / bays)));
    });
    return pts;
  };
  const at = (p: V3, y: number) => V(p.x, y, p.z);
  const tubes: THREE.Matrix4[] = [];
  ROWS.forEach((off, row) => {
    const pts = ring(off), top = SCAFFOLD_TOP + (row === 1 ? 1.1 : 0.1);
    pts.forEach((p, i) => {
      const n = pts[(i + 1) % pts.length];
      tubes.push(beam(at(p, 0), at(p, top), 0.06));
      for (const l of LEVELS) { tubes.push(beam(at(p, l), at(n, l), 0.05)); if (row === 1) tubes.push(beam(at(p, l + 1), at(n, l + 1), 0.04)); }
      if (row === 1 && i % 3 === 0) tubes.push(beam(at(p, 0.1), at(n, LEVELS[0]), 0.04), beam(at(n, LEVELS[0]), at(p, LEVELS[1]), 0.04));
    });
  });
  const inner = ROWS[0], outer = ROWS[1], mid = (inner + outer) / 2, w = outer - inner, decks: THREE.Matrix4[] = [];
  for (const l of LEVELS) for (const s of [1, -1]) decks.push(
    block(0, l + 0.05, s * (HOUSE_D / 2 + mid), V(HOUSE_W + outer * 2, 0.05, w)),
    block(s * (HOUSE_W / 2 + mid), l + 0.05, 0, V(w, 0.05, HOUSE_D + inner * 2)));
  const g = new THREE.Group(); g.add(beams(tubes, m.steel), beams(decks, m.deck));
  return { obj: g };
}

/* ---------------------------------------------------------------- kranen */
const MAST_H = 24, HALF = 0.7, STEP = 1.5, JIB = 21, COUNTER = 6.5, CHORD_Z = 0.55, TOP_Y = 1.3, TROLLEY_Y = -0.25;
function crane(m: M, x: number, z: number, working: boolean, turn: number): Part {
  const mast: THREE.Matrix4[] = [];
  const cs: Array<[number, number]> = [[-HALF, -HALF], [HALF, -HALF], [HALF, HALF], [-HALF, HALF]];
  cs.forEach(([cx, cz], i) => {
    const [nx, nz] = cs[(i + 1) % 4];
    mast.push(beam(V(cx, 0, cz), V(cx, MAST_H, cz), 0.14));
    for (let l = 0; l < MAST_H / STEP; l++) {
      const lo = l * STEP, hi = lo + STEP;
      mast.push(beam(V(cx, hi, cz), V(nx, hi, nz), 0.07), l % 2 === 0 ? beam(V(cx, lo, cz), V(nx, hi, nz), 0.07) : beam(V(nx, lo, nz), V(cx, hi, cz), 0.07));
    }
  });
  const jib: THREE.Matrix4[] = [
    beam(V(HALF, 0, CHORD_Z), V(JIB, 0, CHORD_Z), 0.12), beam(V(HALF, 0, -CHORD_Z), V(JIB, 0, -CHORD_Z), 0.12),
    beam(V(HALF, TOP_Y, 0), V(JIB - 0.6, TOP_Y, 0), 0.12), beam(V(JIB - 0.6, TOP_Y, 0), V(JIB, 0, 0), 0.08),
    beam(V(-HALF, 0, CHORD_Z), V(-COUNTER, 0, CHORD_Z), 0.12), beam(V(-HALF, 0, -CHORD_Z), V(-COUNTER, 0, -CHORD_Z), 0.12),
    beam(V(0, 4.6, 0), V(13, TOP_Y, 0), 0.05), beam(V(0, 4.6, 0), V(-COUNTER + 0.4, 0.1, CHORD_Z), 0.05), beam(V(0, 4.6, 0), V(-COUNTER + 0.4, 0.1, -CHORD_Z), 0.05),
  ];
  for (const a of [HALF, -HALF]) for (const b of [HALF, -HALF]) jib.push(beam(V(a, 0, b), V(0, 4.6, 0), 0.1));
  for (let px = HALF; px < JIB - STEP; px += STEP) {
    const peak = px + STEP / 2;
    jib.push(beam(V(px, 0, -CHORD_Z), V(px, 0, CHORD_Z), 0.06), beam(V(px, 0, -CHORD_Z), V(px + STEP, 0, CHORD_Z), 0.05));
    for (const cz of [CHORD_Z, -CHORD_Z]) jib.push(beam(V(px, 0, cz), V(peak, TOP_Y, 0), 0.06), beam(V(peak, TOP_Y, 0), V(px + STEP, 0, cz), 0.06));
  }
  for (let px = -HALF; px > -COUNTER; px -= 1.2) jib.push(beam(V(px, 0, -CHORD_Z), V(px, 0, CHORD_Z), 0.06));

  const g = new THREE.Group(); g.position.set(x, 0, z);
  g.add(box(3.2, 0.6, 3.2, m.concrete, 0, 0.3, 0, true, true), beams(mast, m.crane));
  const slew = new THREE.Group(); slew.position.y = MAST_H; g.add(slew);
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 0.7, 20), m.dark); ring.position.y = -0.45; ring.castShadow = true;
  slew.add(beams(jib, m.crane), ring,
    box(COUNTER - 0.8, 0.08, CHORD_Z * 2 + 0.2, m.dark, -COUNTER / 2 - 0.2, 0.06, 0),
    box(2, 1.5, 1.3, m.concrete, -COUNTER + 1.2, -0.75, 0),
    box(1.5, 0.9, 1, m.dark, -COUNTER + 3.2, 0.55, 0),
    box(1.5, 1.8, 1.3, m.frame, 1.5, -1.35, 1.25),
    box(0.82, 1.1, 1.34, m.glass, 1.86, -1.2, 1.25, false));
  const trolley = box(1.1, 0.3, 1.3, m.dark); slew.add(trolley);
  const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1, 6), m.dark); slew.add(cable);
  const hook = new THREE.Group(); hook.add(box(0.45, 0.6, 0.3, m.crane, 0, 0.25, 0));
  const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.6, 6), m.dark); pin.position.y = -0.2; hook.add(pin);
  slew.add(hook);
  const pose = { angle: turn, reach: 12, height: 14 };
  const shortest = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  return { obj: g, update: (live, dt) => {
    if (working) {
      const dx = live.target.x - x, dz = live.target.z - z;
      const ease = live.still ? 1 : 1 - Math.exp(-4 * Math.min(dt, 0.05));
      pose.angle += shortest(Math.atan2(-dz, dx) - pose.angle) * ease;
      pose.reach += (Math.hypot(dx, dz) - pose.reach) * ease;
      pose.height += (live.target.y - pose.height) * ease;
      live.hook.set(x + Math.cos(pose.angle) * pose.reach, pose.height, z - Math.sin(pose.angle) * pose.reach);
    } else pose.angle = turn + Math.sin(live.time * 0.11) * 0.45;
    const drop = MAST_H + TROLLEY_Y - pose.height;
    slew.rotation.set(0, pose.angle, 0);
    trolley.position.set(pose.reach, TROLLEY_Y, 0);
    cable.position.set(pose.reach, TROLLEY_Y - drop / 2, 0); cable.scale.set(1, drop, 1);
    hook.position.set(pose.reach, pose.height - MAST_H, 0);
  } };
}

/* ---------------------------------------------------------------- tomten och kvarteren runt den */
function site(m: M): Part {
  const g = new THREE.Group();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(800, 800), m.ground); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
  const soil = new THREE.Mesh(new THREE.PlaneGeometry(24, 16), m.soil); soil.rotation.x = -Math.PI / 2; soil.position.x = -1; soil.receiveShadow = true;
  g.add(ground, soil);

  const F = { x: -1, z: -1, hx: 21, hz: 16 }, PANEL = 3.5;
  const cs: Array<[number, number]> = [[F.x - F.hx, F.z + F.hz], [F.x + F.hx, F.z + F.hz], [F.x + F.hx, F.z - F.hz], [F.x - F.hx, F.z - F.hz]];
  const panels: THREE.Matrix4[] = [], feet: THREE.Matrix4[] = [];
  cs.forEach(([x, z], side) => {
    const [nx, nz] = cs[(side + 1) % 4], count = Math.round(Math.hypot(nx - x, nz - z) / PANEL);
    const yaw = new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(-(nz - z), nx - x));
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count, px = x + (nx - x) * t, pz = z + (nz - z) * t;
      if (side === 0 && px > 5 && px < 12) continue;
      panels.push(new THREE.Matrix4().compose(V(px, 1.08, pz), yaw, V(1, 1, 1)));
      feet.push(new THREE.Matrix4().compose(V(x + (nx - x) * (i / count), 0.07, z + (nz - z) * (i / count)), yaw, V(0.24, 0.14, 0.7)));
    }
  });
  g.add(beams(panels, m.fence, new THREE.PlaneGeometry(PANEL - 0.1, 2), false), beams(feet, m.concrete));
  const timber: THREE.Matrix4[] = [];
  for (let l = 0; l < 4; l++) for (let i = 0; i < 7 - l; i++) timber.push(block(STOCK.x - 3.2 + i * 0.2 + l * 0.1, 0.18 + l * 0.15, STOCK.z + 2.2, V(0.16, 0.14, 6)));
  g.add(beams(timber, m.wood));

  const cont = (mat: THREE.Material, x: number, y: number, z: number, ry: number) => { const b = box(6.06, 2.6, 2.44, mat, x, y, z, true, true); b.rotation.y = ry; return b; };
  g.add(cont(m.navy, 9.5, 1.3, -12.5, 0.08), cont(m.office, 9.4, 3.9, -12.5, 0.08), cont(m.office, 14.5, 1.3, -4.5, Math.PI / 2 - 0.1), box(1.2, 2.3, 1.2, m.cabin, -17, 1.15, 9));
  for (const [px, pz, t] of [[9.2, 6.2, 0.1], [10.6, 6.4, -0.05], [9.4, 7.8, 0.2], [-8.6, -3.2, 0.4]]) {
    const p = new THREE.Group(); p.position.set(px, 0, pz); p.rotation.y = t;
    p.add(box(1.2, 0.14, 1, m.wood, 0, 0.07, 0), box(1.1, 0.9, 0.9, m.brickStack, 0, 0.59, 0, true, true)); g.add(p);
  }
  for (const [r, h, px, pz] of [[3, 1.5, -4, -13], [2.1, 1, -7.2, -13.6]]) {
    const c = new THREE.Mesh(new THREE.ConeGeometry(r, h, 28, 1), m.gravel); c.position.set(px, h / 2, pz); c.castShadow = c.receiveShadow = true; g.add(c);
  }
  g.add(box(2.4, 0.7, 1.2, m.concrete, MAST.x + 4.2, 0.35, MAST.z - 1.5));

  // Kvarteren runt omkring: höga lamellhus som dimman tar, som en verklig tomt mitt i stan.
  const city = new THREE.Group(); city.name = "kvarter"; g.add(city);
  const r = rnd(17), fac = [m.facadeA, m.facadeB, m.facadeC];
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + r() * 0.12, dist = 115 + r() * 70;
    const w = 22 + r() * 26, h = 14 + r() * 26, d = 12 + r() * 4;
    const mat = fac[i % 3].clone(); mat.map = (mat.map as THREE.Texture).clone(); mat.map.repeat.set(w / 9, h / 18);
    const b = box(w, h, d, mat, Math.cos(a) * dist, h / 2, Math.sin(a) * dist, false, false);
    b.rotation.y = -a + Math.PI / 2; city.add(b);
  }
  return { obj: g };
}

/* ---------------------------------------------------------------- scenen */
export interface BuildScene { setActive(on: boolean): void; setStill(on: boolean): void; dispose(): void }

export function createBuildScene(host: HTMLElement, opts: { progress: () => number; still: boolean; onReady: () => void }): BuildScene {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.localClippingEnabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.62;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);
  Object.assign(renderer.domElement.style, { width: "100%", height: "100%", display: "block" });

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 600);
  camera.position.set(30, 8, 22);

  // Himlen: fysisk himmel som också ger ljuset i reflektionerna.
  const SUN = V(40, 51, 27);
  const sky = new Sky(); sky.scale.setScalar(4000);
  const u = sky.material.uniforms;
  u.turbidity.value = 9; u.rayleigh.value = 2.2; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8;
  u.sunPosition.value.copy(SUN).normalize();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const skyScene = new THREE.Scene(); skyScene.add(sky);
  const env = pmrem.fromScene(skyScene, 0.02).texture;
  scene.environment = env; scene.environmentIntensity = 0.6;
  scene.add(sky);
  scene.fog = new THREE.Fog("#a9b6bf", 55, 300);

  const sun = new THREE.DirectionalLight("#fff1dc", 4.2);
  sun.position.copy(SUN); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048); sun.shadow.normalBias = 0.05;
  Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 1, far: 160 });
  scene.add(sun, new THREE.HemisphereLight("#cfe0ee", "#7a6a55", 0.35));

  const m = materials();
  const parts: Part[] = [site(m), foundation(m), walls(m), floorPlanks(m), trusses(m), roof(m), openings(m), scaffold(m),
    crane(m, MAST.x, MAST.z, true, 0), crane(m, 34, -46, false, 2.4)];
  for (const p of parts) scene.add(p.obj);

  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const light = window.matchMedia("(max-width: 760px)").matches;
  let ao: GTAOPass | null = null;
  if (!light) {
    ao = new GTAOPass(scene, camera, 1, 1);
    ao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1, thickness: 1, scale: 1.4, samples: 12 });
    ao.blendIntensity = 0.9;
    composer.addPass(ao);
  }
  composer.addPass(new OutputPass());

  const live: Live = { frame: computeFrame(0), target: hookTarget(0), hook: V(STOCK.x, 14, STOCK.z), time: 0, still: opts.still };
  const t0 = performance.now();
  let eased = opts.progress(), active = false, raf = 0, drawn = 0, last = t0, assets = false, gone = false;

  // Fotomaterialen (CC0 från Poly Haven) och himlen över byggplatsen. Tills de är laddade, eller om de inte går
  // att ladda, står de kodritade materialen och den fysiska himlen kvar.
  const B = "/bygg/", tl = new THREE.TextureLoader();
  const photo = (src: THREE.Texture, rx: number, ry: number, color: boolean) => {
    const t = src.clone(); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.anisotropy = 8;
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true; return t;
  };
  const swap = (mat: THREE.MeshStandardMaterial, maps: Partial<Record<"map" | "normalMap" | "roughnessMap", THREE.Texture>>, color?: string) => {
    for (const [k, t] of Object.entries(maps) as Array<["map" | "normalMap" | "roughnessMap", THREE.Texture]>) { mat[k]?.dispose(); mat[k] = t; }
    if (color) mat.color.set(color);
    mat.needsUpdate = true;
  };
  const sources: THREE.Texture[] = [];
  let hdrEnv: THREE.Texture | null = null, hdrBg: THREE.Texture | null = null;
  Promise.all([new HDRLoader().loadAsync(B + "construction_yard.hdr"),
    ...["gravelly_sand_diff", "gravelly_sand_nor_gl", "gravelly_sand_rough", "red_brick_diff", "red_brick_nor_gl", "clay_roof_tiles_diff", "clay_roof_tiles_nor_gl"]
      .map((n) => tl.loadAsync(`${B}${n}.jpg`))])
    .then(([hdr, gc, gn, gr, bc, bn, rc, rn]) => {
      sources.push(hdr, gc, gn, gr, bc, bn, rc, rn);
      if (gone) return;
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      hdrEnv = pmrem.fromEquirectangular(hdr).texture; hdrBg = hdr;
      scene.environment = hdrEnv; scene.background = hdr; sky.visible = false;
      renderer.toneMappingExposure = 1;
      scene.fog = new THREE.Fog("#c9cfd3", 70, 400);
      const city = scene.getObjectByName("kvarter"); if (city) city.visible = false;
      swap(m.ground, { map: photo(gc, 130, 130, true), normalMap: photo(gn, 130, 130, false), roughnessMap: photo(gr, 130, 130, false) }, "#d9d2c6");
      swap(m.soil, { map: photo(gc, 9, 6, true), normalMap: photo(gn, 9, 6, false) }, "#b3a48f");
      swap(m.gravel, { map: photo(gc, 5, 3.5, true), normalMap: photo(gn, 5, 3.5, false) }, "#b9b4ab");
      swap(m.brick, { map: photo(bc, 1, 1, true), normalMap: photo(bn, 1, 1, false) });
      swap(m.brickStack, { map: photo(bc, 1.2, 1, true), normalMap: photo(bn, 1.2, 1, false) });
      swap(m.tiles, { map: photo(rc, 5.2, 2.2, true), normalMap: photo(rn, 5.2, 2.2, false) });
      m.tiles.roughness = 0.8;
    })
    .catch(() => { /* kodritat står kvar */ })
    .finally(() => { assets = true; drawn = 0; });
  const size = () => {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    renderer.setSize(w, h, false); composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(size); ro.observe(host); size();

  const frame = () => {
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
    const ease = live.still ? 1 : 1 - Math.exp(-5 * Math.min(dt, 0.05));
    eased += (opts.progress() - eased) * ease;
    const p = eased, f = computeFrame(p);
    live.frame = f; live.target = hookTarget(p); live.time = live.still ? 0 : (now - t0) / 1000;
    WALL_CLIP.constant = BASE_TOP + f.wallHeight;
    SCAFFOLD_CLIP.constant = f.scaffold;
    SHEATHING_CLIP.constant = lerp(-ROOF_EDGE, ROOF_EDGE, smooth(f.sheathing));
    TILE_CLIP.constant = lerp(-ROOF_EDGE, ROOF_EDGE, smooth(f.tiles));
    for (const part of parts) part.update?.(live, dt);

    const aspect = camera.aspect, back = Math.min(1.9, Math.max(1, 1.25 / aspect));
    const turn = lerp(0.95, -0.35, smooth(p)), radius = lerp(40, 30, p) * back, shift = aspect > 1.2 ? 3.5 : 0;
    camera.position.set(Math.sin(turn) * radius, lerp(7, 11, Math.sin(p * Math.PI)), Math.cos(turn) * radius);
    camera.lookAt(-Math.cos(turn) * shift, lerp(7, 5.5, p), Math.sin(turn) * shift);

    composer.render(dt);
    if (assets && drawn < 3 && ++drawn === 3) opts.onReady();
    if (active) raf = requestAnimationFrame(frame);
  };

  return {
    setActive(on) {
      if (on === active) return;
      active = on;
      if (on) { last = performance.now(); raf = requestAnimationFrame(frame); } else cancelAnimationFrame(raf);
    },
    setStill(on) { live.still = on; },
    dispose() {
      active = false; gone = true; cancelAnimationFrame(raf); ro.disconnect();
      for (const t of sources) t.dispose();
      (hdrEnv as THREE.Texture | null)?.dispose(); (hdrBg as THREE.Texture | null)?.dispose();
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry && mesh.geometry !== BOX) mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const mt of mats) {
          for (const v of Object.values(mt)) if (v instanceof THREE.Texture) v.dispose();
          mt.dispose();
        }
      });
      env.dispose(); pmrem.dispose(); rt.dispose(); composer.dispose(); ao?.dispose();
      renderer.dispose(); renderer.domElement.remove();
    },
  };
}
