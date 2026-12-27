/* Fler ändrings- och ritkommandon, de som en ritare väntar sig av ett riktigt CAD-program: sträck, avrunda,
 * fasa, bryt, foga, explodera, ändra längd, rikta in, matcha egenskaper, polärt mönster, dela och mät upp,
 * polygon, ellips, spline, punkt, konstruktionslinje, revisionsmoln, lista, area och block.
 *
 * Samma regel som i cad/modify.ts: varje kommando är en ren funktion från objekt till objekt. Sidan gör en
 * transaktion av svaret, så allt går att ångra. Inget här vet om skärmen. */

import { type BlockDef, type CadDocument, type Entity, type Pt, uid } from "./building";
import { type Map2, copies, rotation, transformed, translation } from "./modify";
import { catmullRom, ellipsePts } from "./curves";

const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
const mul = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k];
const len = (v: Pt) => Math.hypot(v[0], v[1]);
const unit = (v: Pt): Pt => { const L = len(v) || 1; return [v[0] / L, v[1] / L]; };
const dot = (a: Pt, b: Pt) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Pt, b: Pt) => a[0] * b[1] - a[1] * b[0];
const deg = (r: number) => (r * 180) / Math.PI;
const norm360 = (a: number) => ((a % 360) + 360) % 360;

/** Objekt som är en rak sträcka mellan två punkter: det avrunda och fasa arbetar på. */
const TWO_POINT = new Set(["line", "wall", "beam", "curtain_wall"]);
export const isTwoPoint = (e: Entity) => TWO_POINT.has(e.type);
const PATHS = new Set(["pipe", "duct", "cable_tray", "conduit"]);

/** Objektets bana i planen som punkter, och om den är sluten - det dela, mät upp, bryt och ändra längd följer. */
export function pathOf(e: Entity): { p: Pt[]; closed: boolean } | null {
  const x = e as any;
  switch (e.type) {
    case "line": case "wall": case "beam": case "curtain_wall": return { p: [x.p[0], x.p[1]], closed: false };
    case "polyline": return { p: x.p, closed: !!x.closed };
    case "railing": return { p: x.p, closed: false };
    case "spline": return { p: catmullRom(x.p, !!x.closed), closed: false };
    case "rect": { const [[x0, y0], [x1, y1]] = x.p; return { p: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], closed: true }; }
    case "circle": return { p: ellipsePts(x.p[0], x.r, x.r, 0, 96).slice(0, -1), closed: true };
    case "ellipse": return { p: ellipsePts(x.p[0], x.rx, x.ry, x.rot ?? 0, 96).slice(0, -1), closed: true };
    case "arc": {
      const n = Math.max(12, Math.round(Math.abs(x.a1 - x.a0) / 3)), out: Pt[] = [];
      for (let i = 0; i <= n; i++) { const a = ((x.a0 + ((x.a1 - x.a0) * i) / n) * Math.PI) / 180; out.push([x.p[0][0] + x.r * Math.cos(a), x.p[0][1] + x.r * Math.sin(a)]); }
      return { p: out, closed: false };
    }
    case "floor": case "roof": case "ceiling": case "room": case "hatch": return { p: x.p, closed: true };
    default: return PATHS.has(e.type) ? { p: x.path.map((q: number[]) => [q[0], q[1]] as Pt), closed: false } : null;
  }
}

/** Banans längd (sluten: hela varvet). */
export function pathLength(p: Pt[], closed = false): number {
  let L = 0;
  for (let i = 1; i < p.length; i++) L += len(sub(p[i], p[i - 1]));
  if (closed && p.length > 2) L += len(sub(p[0], p[p.length - 1]));
  return L;
}

/** Punkten och riktningen på avståndet s längs banan. */
function pointAt(p: Pt[], closed: boolean, s: number): { q: Pt; dir: Pt } {
  const pts = closed ? [...p, p[0]] : p;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = len(sub(b, a));
    if (acc + L >= s - 1e-9 || i === pts.length - 1) {
      const t = L ? Math.max(0, Math.min(1, (s - acc) / L)) : 0;
      return { q: add(a, mul(sub(b, a), t)), dir: unit(sub(b, a)) };
    }
    acc += L;
  }
  return { q: pts[pts.length - 1], dir: [1, 0] };
}

/** Avståndet längs banan till den punkt på banan som ligger närmast `at`. */
export function stationOf(p: Pt[], at: Pt, closed = false): number {
  const pts = closed ? [...p, p[0]] : p;
  let best = Infinity, out = 0, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], v = sub(b, a), L = len(v);
    const t = L ? Math.max(0, Math.min(1, dot(sub(at, a), v) / (L * L))) : 0;
    const d = len(sub(at, add(a, mul(v, t))));
    if (d < best) { best = d; out = acc + t * L; }
    acc += L;
  }
  return out;
}

/** Biten av banan mellan avstånden s0 och s1 (s0 < s1). */
export function subPath(p: Pt[], s0: number, s1: number): Pt[] {
  const out: Pt[] = [pointAt(p, false, s0).q];
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    acc += len(sub(p[i], p[i - 1]));
    if (acc > s0 + 1e-9 && acc < s1 - 1e-9) out.push(p[i]);
  }
  out.push(pointAt(p, false, s1).q);
  return out;
}

// ---------------------------------------------------------------- dela och mät upp

/** DELA: n lika långa delar - punkterna mellan dem (n - 1 på en öppen bana, n på en sluten). */
export function divisionPoints(p: Pt[], closed: boolean, n: number): Pt[] {
  if (n < 2) return [];
  const L = pathLength(p, closed), out: Pt[] = [];
  for (let k = 1; k < n; k++) out.push(pointAt(p, closed, (L * k) / n).q);
  if (closed) out.unshift(p[0]);
  return out;
}

/** MÄT UPP: en punkt var d:e millimeter längs banan, från början. */
export function intervalPoints(p: Pt[], closed: boolean, d: number): Pt[] {
  if (!(d > 0)) return [];
  const L = pathLength(p, closed), out: Pt[] = [];
  for (let s = d; s < L - 1e-6 && out.length < 5000; s += d) out.push(pointAt(p, closed, s).q);
  return out;
}

/** En punkt som objekt: en liten markör (en cirkel som vet att den är en punkt). */
export function pointEntity(like: Partial<Entity>, at: Pt, size = 30): Entity {
  return { ...(like as any), id: uid(), type: "circle", p: [at], r: size, name: "Punkt", props: { ...((like as any).props ?? {}), punkt: true } } as Entity;
}

// ---------------------------------------------------------------- sträck

const inRect = (q: number[], r: [number, number, number, number]) => q[0] >= r[0] && q[0] <= r[2] && q[1] >= r[1] && q[1] <= r[3];

/** SträCK: punkterna innanför rutan flyttas dx, dy; resten står kvar. Ett objekt helt innanför flyttas helt.
 * Null när objektet inte berörs. Rutan är [x0, y0, x1, y1] med x0 < x1 och y0 < y1. */
export function stretched(e: Entity, r: [number, number, number, number], dx: number, dy: number): Entity | null {
  const x = e as any;
  const mv = (q: number[]): any => (inRect(q, r) ? (q.length > 2 ? [q[0] + dx, q[1] + dy, q[2]] : [q[0] + dx, q[1] + dy]) : q);
  if (e.type === "door" || e.type === "window" || e.type === "opening") return null;
  if (PATHS.has(e.type)) {
    const path = x.path.map(mv);
    return path.some((q: number[], i: number) => q !== x.path[i]) ? { ...x, path } : null;
  }
  if (e.type === "terrain") { const points = x.points.map(mv); return points.some((q: number[], i: number) => q !== x.points[i]) ? { ...x, points } : null; }
  if (e.type === "rect") {
    // en rektangel håller formen: varje hörn som ligger i rutan flyttar sin kant
    const [[x0, y0], [x1, y1]] = x.p; const c: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    if (!c.some((q) => inRect(q, r))) return null;
    const nx0 = inRect([x0, y0], r) || inRect([x0, y1], r) ? x0 + dx : x0, nx1 = inRect([x1, y0], r) || inRect([x1, y1], r) ? x1 + dx : x1;
    const ny0 = inRect([x0, y0], r) || inRect([x1, y0], r) ? y0 + dy : y0, ny1 = inRect([x0, y1], r) || inRect([x1, y1], r) ? y1 + dy : y1;
    return { ...x, p: [[Math.min(nx0, nx1), Math.min(ny0, ny1)], [Math.max(nx0, nx1), Math.max(ny0, ny1)]] };
  }
  if (Array.isArray(x.p) && x.p.length) {
    // ett objekt som bara har en punkt (cirkel, text, pelare, block): flyttas när punkten ligger i rutan
    if (x.p.length === 1) return inRect(x.p[0], r) ? transformed(e, translation(dx, dy)) : null;
    const p = x.p.map(mv);
    if (!p.some((q: number[], i: number) => q !== x.p[i])) return null;
    const out: any = { ...x, p };
    if (e.type === "roof" && x.ridge) out.ridge = x.ridge.map(mv);
    return out;
  }
  return null;
}

// ---------------------------------------------------------------- avrunda och fasa

/** Där linjerna genom a1-a2 och b1-b2 möts. Null när de är parallella. */
function meet(a1: Pt, a2: Pt, b1: Pt, b2: Pt): Pt | null {
  const r = sub(a2, a1), s = sub(b2, b1), den = cross(r, s);
  if (Math.abs(den) < 1e-9) return null;
  const t = cross(sub(b1, a1), s) / den;
  return add(a1, mul(r, t));
}

/** Den ände av sträckan som ligger på samma sida om hörnet X som klicket. */
function keptEnd(p: [Pt, Pt], X: Pt, pick: Pt): Pt {
  const dir = unit(sub(p[1], p[0]));
  const sPick = dot(sub(pick, X), dir), s0 = dot(sub(p[0], X), dir), s1 = dot(sub(p[1], X), dir);
  // ändan på klickets sida; ligger båda på samma sida väljs den längst bort
  if (Math.sign(s0) === Math.sign(sPick) && Math.sign(s1) === Math.sign(sPick)) return Math.abs(s0) > Math.abs(s1) ? p[0] : p[1];
  return Math.sign(s0) === Math.sign(sPick) ? p[0] : p[1];
}

/** Ett hörn mellan två raka objekt: AVRUNDA (radie r, 0 = skarpt hörn) eller FASA (avstånd d1, d2).
 * Objekten kapas eller förlängs till hörnet; svaret är de två objekten och bågen eller fasen som binder ihop dem. */
function corner(a: Entity, b: Entity, pickA: Pt, pickB: Pt, kind: "fillet" | "chamfer", r: number, d2 = r):
  { a: Entity; b: Entity; extra: Entity | null } | null {
  if (!isTwoPoint(a) || !isTwoPoint(b) || a.id === b.id) return null;
  const pa = (a as any).p as [Pt, Pt], pb = (b as any).p as [Pt, Pt];
  const X = meet(pa[0], pa[1], pb[0], pb[1]); if (!X) return null;
  const ea = keptEnd(pa, X, pickA), eb = keptEnd(pb, X, pickB);
  const ua = unit(sub(ea, X)), ub = unit(sub(eb, X));
  const theta = Math.acos(Math.max(-1, Math.min(1, dot(ua, ub))));
  if (theta < 1e-6 || Math.PI - theta < 1e-6) return null;
  let ta: Pt = X, tb: Pt = X, extra: Entity | null = null;
  const like = { ...(a as any), id: uid(), version: 1 } as any;
  delete like.p; delete like.thickness; delete like.profile; delete like.base_level; delete like.top_level; delete like.height;
  if (kind === "fillet" && r > 0) {
    const t = r / Math.tan(theta / 2);
    if (t > len(sub(ea, X)) + 1e-6 || t > len(sub(eb, X)) + 1e-6) return null;      // radien får inte plats
    ta = add(X, mul(ua, t)); tb = add(X, mul(ub, t));
    const c = add(X, mul(unit(add(ua, ub)), r / Math.sin(theta / 2)));
    const A = deg(Math.atan2(ta[1] - c[1], ta[0] - c[0])), B = deg(Math.atan2(tb[1] - c[1], tb[0] - c[0]));
    const sweep = norm360(B - A);
    const [a0, a1] = sweep <= 180 ? [A, A + sweep] : [B, B + norm360(A - B)];
    extra = { ...like, type: "arc", p: [c], r, a0, a1 } as Entity;
  } else if (kind === "chamfer" && (r > 0 || d2 > 0)) {
    if (r > len(sub(ea, X)) + 1e-6 || d2 > len(sub(eb, X)) + 1e-6) return null;
    ta = add(X, mul(ua, r)); tb = add(X, mul(ub, d2));
    extra = { ...like, type: "line", p: [ta, tb] } as Entity;
  }
  const na = { ...(a as any), p: [ea, ta] } as Entity, nb = { ...(b as any), p: [eb, tb] } as Entity;
  return { a: na, b: nb, extra };
}
export const fillet = (a: Entity, b: Entity, pickA: Pt, pickB: Pt, r: number) => corner(a, b, pickA, pickB, "fillet", r);
export const chamfer = (a: Entity, b: Entity, pickA: Pt, pickB: Pt, d1: number, d2 = d1) => corner(a, b, pickA, pickB, "chamfer", d1, d2);

// ---------------------------------------------------------------- bryt

const BREAKABLE = new Set(["line", "polyline", "wall", "beam", "curtain_wall", "railing", "pipe", "duct", "cable_tray", "conduit", "circle", "arc"]);
export const breakable = (e: Entity) => BREAKABLE.has(e.type) && !(e.type === "polyline" && (e as any).closed);

/** BRYT: biten mellan p1 och p2 tas bort (p1 = p2: objektet delas i punkten). Svaret är bitarna som blir kvar. */
export function broken(e: Entity, p1: Pt, p2: Pt): Entity[] | null {
  const x = e as any;
  if (!breakable(e)) return null;
  if (e.type === "circle" || e.type === "arc") {
    const c = x.p[0], ang = (q: Pt) => deg(Math.atan2(q[1] - c[1], q[0] - c[0]));
    let A = ang(p1), B = ang(p2);
    if (e.type === "circle") {
      if (Math.abs(A - B) < 1e-6) return null;
      // det som tas bort går från p1 till p2 med ökande vinkel; kvar blir bågen från p2 tillbaka till p1
      return [{ ...x, type: "arc", a0: B, a1: B + norm360(A - B) } as Entity];
    }
    const a0 = x.a0, a1 = x.a1, inside = (v: number) => a0 + norm360(v - a0);
    A = inside(A); B = inside(B); if (A > B) [A, B] = [B, A];
    const out: Entity[] = [];
    if (A - a0 > 1e-6) out.push({ ...x, a0, a1: A } as Entity);
    if (a1 - B > 1e-6) out.push({ ...x, id: out.length ? uid() : x.id, a0: B, a1 } as Entity);
    return out;
  }
  const path = pathOf(e)!.p, L = pathLength(path);
  let s0 = stationOf(path, p1), s1 = stationOf(path, p2); if (s0 > s1) [s0, s1] = [s1, s0];
  const pieces: Pt[][] = [];
  if (s0 > 1e-6) pieces.push(subPath(path, 0, s0));
  if (L - s1 > 1e-6) pieces.push(subPath(path, s1, L));
  if (s1 - s0 < 1e-6 && pieces.length < 2) return null;
  return pieces.map((pp, i) => withPts(e, pp, i === 0 ? e.id : uid()));
}

/** Objektet med nya punkter (och nytt id), med höjderna kvar på det som har en 3D-bana. */
function withPts(e: Entity, pp: Pt[], id: string): Entity {
  const x = e as any;
  if (x.path) return { ...x, id, path: pp.map((q, i) => [q[0], q[1], x.path[Math.min(i, x.path.length - 1)]?.[2] ?? 0]) } as Entity;
  if (TWO_POINT.has(e.type) && pp.length > 2) return { ...x, id, type: e.type === "line" ? "polyline" : e.type, p: e.type === "line" ? pp : [pp[0], pp[pp.length - 1]] } as Entity;
  return { ...x, id, p: pp } as Entity;
}

// ---------------------------------------------------------------- foga

/** FOGA: linjer och öppna polylinjer vars ändar möts (inom tol) blir polylinjer; ett varv blir en sluten.
 * Rör, kanaler och stegar fogas med sina egna sorter: samma typ, samma dimension och samma system. */
export function joined(ents: Entity[], tol = 1): { made: Entity[]; used: string[] } {
  const keyOf = (e: Entity) => {
    const x = e as any;
    if (e.type === "line" || (e.type === "polyline" && !x.closed)) return "poly";
    if (PATHS.has(e.type)) return `${e.type}|${x.dn ?? x.w ?? x.d ?? ""}|${x.h ?? ""}|${x.system ?? ""}`;
    return null;
  };
  const groups = new Map<string, Entity[]>();
  for (const e of ents) { const k = keyOf(e); if (k) groups.set(k, [...(groups.get(k) ?? []), e]); }
  const made: Entity[] = [], used: string[] = [];
  const close = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
  for (const [k, list] of groups) {
    if (list.length < 2) continue;
    const pts = (e: Entity): number[][] => ((e as any).path ?? (e as any).p).map((q: number[]) => q.slice());
    const left = list.map((e) => ({ e, p: pts(e) }));
    while (left.length) {
      const first = left.shift()!; let chain = first.p; const members = [first.e];
      let grew = true;
      while (grew) {
        grew = false;
        for (let i = 0; i < left.length; i++) {
          const q = left[i].p, a = chain[0], b = chain[chain.length - 1];
          let next: number[][] | null = null;
          if (close(b, q[0])) next = [...chain, ...q.slice(1)];
          else if (close(b, q[q.length - 1])) next = [...chain, ...q.slice(0, -1).reverse()];
          else if (close(a, q[q.length - 1])) next = [...q, ...chain.slice(1)];
          else if (close(a, q[0])) next = [...q.slice().reverse(), ...chain.slice(1)];
          if (next) { chain = next; members.push(left[i].e); left.splice(i, 1); grew = true; break; }
        }
      }
      if (members.length < 2) continue;
      const loop = chain.length > 3 && close(chain[0], chain[chain.length - 1]);
      const base = { ...(members[0] as any), id: uid(), version: 1 };
      if (k === "poly") made.push({ ...base, type: "polyline", p: (loop ? chain.slice(0, -1) : chain).map((q) => [q[0], q[1]]), closed: loop } as Entity);
      else made.push({ ...base, path: chain } as Entity);
      used.push(...members.map((m) => m.id));
    }
  }
  return { made, used };
}

// ---------------------------------------------------------------- explodera

/** EXPLODERA: en polylinje eller rektangel blir sina linjer, ett block sina objekt på plats, en skraffering sin kant.
 * Null när objektet inte går att dela upp. */
export function exploded(doc: CadDocument, e: Entity): Entity[] | null {
  const x = e as any;
  const lineOf = (a: Pt, b: Pt): Entity => ({ ...x, id: uid(), version: 1, type: "line", p: [a, b], closed: undefined } as Entity);
  if (e.type === "polyline" || e.type === "rect") {
    const p = pathOf(e)!; const pts = p.closed ? [...p.p, p.p[0]] : p.p;
    const out: Entity[] = [];
    for (let i = 1; i < pts.length; i++) out.push(lineOf(pts[i - 1], pts[i]));
    return out.length > 1 || e.type === "rect" ? out : null;
  }
  if (e.type === "hatch") return [{ ...x, id: uid(), version: 1, type: "polyline", p: x.p, closed: true, pattern: undefined } as Entity];
  if (e.type === "block") {
    const def = doc.blocks.find((b) => b.id === x.def); if (!def) return null;
    const m1 = translation(x.p[0][0] - def.origin[0], x.p[0][1] - def.origin[1]);
    const m2: Map2 = { ...rotation(x.p[0], ((x.rot ?? 0) * Math.PI) / 180), s: x.scale ?? 1 };
    return def.entities.map((d) => ({ ...transformed(transformed(d as Entity, m1), m2), id: uid(), level: x.level, version: 1 } as Entity));
  }
  return null;
}

// ---------------------------------------------------------------- ändra längd

/** ÄNDRA LÄNGD: änden närmast klicket flyttas delta mm längs sin riktning (negativt kortar). */
export function lengthened(e: Entity, at: Pt, delta: number): Entity | null {
  const x = e as any;
  if (e.type === "arc") {
    const da = deg(delta / x.r);
    const toA0 = len(sub(at, [x.p[0][0] + x.r * Math.cos((x.a0 * Math.PI) / 180), x.p[0][1] + x.r * Math.sin((x.a0 * Math.PI) / 180)]));
    const toA1 = len(sub(at, [x.p[0][0] + x.r * Math.cos((x.a1 * Math.PI) / 180), x.p[0][1] + x.r * Math.sin((x.a1 * Math.PI) / 180)]));
    const out = toA0 < toA1 ? { ...x, a0: x.a0 - da } : { ...x, a1: x.a1 + da };
    return out.a1 - out.a0 > 1e-6 && out.a1 - out.a0 < 360 ? (out as Entity) : null;
  }
  const raw: number[][] | undefined = x.path ?? (e.type === "line" || TWO_POINT.has(e.type) || (e.type === "polyline" && !x.closed) || e.type === "railing" ? x.p : undefined);
  if (!raw || raw.length < 2) return null;
  const p = raw.map((q) => [q[0], q[1]] as Pt);
  const first = len(sub(at, p[0])) < len(sub(at, p[p.length - 1]));
  const end = first ? 0 : p.length - 1, prev = first ? 1 : p.length - 2;
  const seg = len(sub(p[end], p[prev]));
  if (seg + delta <= 1e-6) return null;
  const q = add(p[prev], mul(unit(sub(p[end], p[prev])), seg + delta));
  const np = raw.map((v) => v.slice());
  np[end] = raw[end].length > 2 ? [q[0], q[1], raw[end][2]] : q;
  return (x.path ? { ...x, path: np } : { ...x, p: np }) as Entity;
}

// ---------------------------------------------------------------- rikta in

/** RIKTA IN: avbildningen som lägger s1 på d1 och vrider så att s1→s2 pekar som d1→d2 (valfritt skalad så att längderna stämmer). */
export function alignMap(s1: Pt, d1: Pt, s2: Pt, d2: Pt, scale = false): Map2 {
  const theta = Math.atan2(d2[1] - d1[1], d2[0] - d1[0]) - Math.atan2(s2[1] - s1[1], s2[0] - s1[0]);
  const k = scale ? len(sub(d2, d1)) / (len(sub(s2, s1)) || 1) : 1;
  return { o: s1, t: sub(d1, s1), theta, s: k, flip: false };
}

// ---------------------------------------------------------------- matcha egenskaper

/** Fälten MATCHA för över: lager och material alltid, och mått och system när objekten är av samma sort. */
const STYLE_FIELDS = ["thickness", "height", "dn", "system", "insulation", "designation", "profile", "h", "w", "d", "shape", "pattern", "spacing", "angle", "fire_rating", "sound_rating", "wall_type", "elevation"];
export function matched(src: Entity, dst: Entity): Entity {
  const s = src as any, out: any = { ...(dst as any), layer: s.layer };
  if (s.material !== undefined) out.material = s.material;
  if (s.phase) out.phase = s.phase;
  if (src.type === dst.type) for (const f of STYLE_FIELDS) if (s[f] !== undefined) out[f] = s[f];
  return out as Entity;
}

// ---------------------------------------------------------------- polärt mönster

/** POLÄRT MÖNSTER: n exemplar runt centrum över vinkeln total (grader); originalet är det första. */
export function polarArrayed(doc: CadDocument, ids: string[], centre: Pt, n: number, total = 360): Entity[] {
  const out: Entity[] = [];
  const full = Math.abs(Math.abs(total) - 360) < 1e-9;
  const step = full ? total / n : total / Math.max(1, n - 1);
  for (let k = 1; k < Math.max(1, n); k++) out.push(...copies(doc, ids, rotation(centre, (k * step * Math.PI) / 180)));
  return out;
}

// ---------------------------------------------------------------- ritkommandon

/** POLYGON: n hörn inskrivna i cirkeln genom centrum och ett hörn. */
export function polygonPts(centre: Pt, vertex: Pt, n: number): Pt[] {
  const r = len(sub(vertex, centre)), a0 = Math.atan2(vertex[1] - centre[1], vertex[0] - centre[0]), out: Pt[] = [];
  const k = Math.max(3, Math.min(1024, Math.round(n)));
  for (let i = 0; i < k; i++) { const a = a0 + (2 * Math.PI * i) / k; out.push([centre[0] + r * Math.cos(a), centre[1] + r * Math.sin(a)]); }
  return out;
}

/** ELLIPS: centrum, änden på första axeln och avståndet till den andra (tredje punkten). */
export function ellipseFrom(c: Pt, axisEnd: Pt, third: Pt): { p: [Pt]; rx: number; ry: number; rot: number } | null {
  const v = sub(axisEnd, c), rx = len(v); if (rx < 1e-6) return null;
  const ry = Math.abs(cross(unit(v), sub(third, c)));
  return { p: [c], rx, ry: ry > 1e-6 ? ry : rx / 2, rot: norm360(deg(Math.atan2(v[1], v[0]))) };
}

/** KONSTRUKTIONSLINJE: en linje genom a och b som går långt åt båda håll (±L mm). */
export function xlinePts(a: Pt, b: Pt, L = 1e6): [Pt, Pt] {
  const u = unit(sub(b, a));
  return [sub(a, mul(u, L)), add(a, mul(u, L))];
}

/** REVISIONSMOLN: en sluten kedja av utåtbuktande bågar längs polygonen, båglängd ungefär `arc` mm. */
export function revcloudPts(poly: Pt[], arc = 500): Pt[] {
  if (poly.length < 3) return poly.slice();
  let area = 0; for (let i = 0; i < poly.length; i++) area += cross(poly[i], poly[(i + 1) % poly.length]);
  const outward = area > 0 ? -1 : 1;                 // vänster normal pekar inåt för en moturs (i planens y) polygon
  const L = pathLength(poly, true), n = Math.max(3, Math.round(L / arc));
  const stations = Array.from({ length: n }, (_, k) => pointAt(poly, true, (L * k) / n).q);
  const out: Pt[] = [];
  for (let k = 0; k < n; k++) {
    const a = stations[k], b = stations[(k + 1) % n], m = mul(add(a, b), 0.5), half = len(sub(b, a)) / 2;
    const u = unit(sub(b, a)), nrm: Pt = [-u[1] * outward, u[0] * outward];
    for (let j = 0; j < 6; j++) {
      const t = Math.PI * (j / 6);
      out.push(add(m, add(mul(u, -half * Math.cos(t)), mul(nrm, half * Math.sin(t)))));
    }
  }
  return out;
}

// ---------------------------------------------------------------- lista och area

/** Ytan och omkretsen för ett slutet objekt (mm², mm). Null när det inte sluter någon yta. */
export function areaOf(e: Entity): { area: number; perimeter: number } | null {
  const x = e as any;
  if (e.type === "circle") return { area: Math.PI * x.r * x.r, perimeter: 2 * Math.PI * x.r };
  if (e.type === "ellipse") { const a = x.rx, b = x.ry; return { area: Math.PI * a * b, perimeter: Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))) }; }
  const p = pathOf(e);
  if (!p || !p.closed) return null;
  let A = 0; for (let i = 0; i < p.p.length; i++) A += cross(p.p[i], p.p[(i + 1) % p.p.length]);
  return { area: Math.abs(A) / 2, perimeter: pathLength(p.p, true) };
}

const TYPE_NAME: Record<string, string> = {
  line: "Linje", polyline: "Polylinje", rect: "Rektangel", circle: "Cirkel", arc: "Båge", ellipse: "Ellips", spline: "Spline", text: "Text", mtext: "Text",
  dim: "Mått", leader: "Hänvisning", hatch: "Skraffering", block: "Block", wall: "Vägg", curtain_wall: "Glasfasad", door: "Dörr", window: "Fönster",
  opening: "Öppning", floor: "Bjälklag", roof: "Tak", ceiling: "Undertak", room: "Rum", stair: "Trappa", railing: "Räcke", column: "Pelare", beam: "Balk",
  foundation: "Grund", pipe: "Rör", duct: "Kanal", cable_tray: "Kabelstege", conduit: "Elrör", fitting: "Koppling", equipment: "Utrustning", device: "Apparat",
};

/** LISTA: en rad om objektet - sort, lager, och längd, yta eller radie där det betyder något. */
export function listLine(doc: CadDocument, e: Entity, fmt: (v: number, decimals: number) => string = (v, d) => v.toFixed(d)): string {
  const x = e as any;
  const name = x.props?.punkt ? "Punkt" : TYPE_NAME[e.type] ?? e.type;
  const layer = doc.layers.find((l) => l.id === e.layer)?.name ?? e.layer;
  const parts = [name, `lager ${layer}`];
  const ar = x.props?.punkt ? null : areaOf(e);
  const p = pathOf(e);
  if (e.type === "circle" && !x.props?.punkt) parts.push(`r ${Math.round(x.r)} mm`);
  if (ar) parts.push(`yta ${fmt(ar.area / 1e6, 2)} m²`, `omkrets ${fmt(ar.perimeter / 1000, 2)} m`);
  else if (p && !x.props?.punkt) parts.push(`längd ${fmt(pathLength(p.p, p.closed) / 1000, 3)} m`);
  if (x.dn) parts.push(`DN ${x.dn}`);
  if (x.system) parts.push(`system ${x.system}`);
  if (x.p?.length === 1) parts.push(`vid ${Math.round(x.p[0][0])}, ${Math.round(-x.p[0][1])}`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------- block

/** BLOCK: de valda objekten blir en blockdefinition med baspunkten som ursprung, och ersätts av en insättning. */
export function makeBlock(doc: CadDocument, ids: string[], name: string, base: Pt): { def: BlockDef; ref: Entity; removed: Entity[] } | null {
  const picked = doc.entities.filter((e) => ids.includes(e.id) && e.type !== "door" && e.type !== "window" && e.type !== "opening");
  if (!picked.length) return null;
  const def: BlockDef = { id: uid(), name: name.trim() || `Block ${doc.blocks.length + 1}`, category: "Användare", entities: picked.map((e) => ({ ...e })), origin: base };
  const f = picked[0] as any;
  const ref = { id: uid(), layer: f.layer, discipline: f.discipline, level: f.level, phase: "NEW", provenance: "USER_MODELLED", version: 1, type: "block", def: def.id, p: [base], rot: 0, scale: 1 } as Entity;
  return { def, ref, removed: picked };
}

/** INFOGA: en insättning av blocket vid punkten. */
export function insertBlock(def: BlockDef, at: Pt, like: Partial<Entity>, rot = 0, scale = 1): Entity {
  return { ...(like as any), id: uid(), version: 1, phase: "NEW", provenance: "USER_MODELLED", type: "block", def: def.id, p: [at], rot, scale } as Entity;
}

