/* Byggordningen för startsidans byggplats, som rena tal. 3D-scenen ritar bara det de här funktionerna ger för ett
 * skrollförlopp 0..1. */

export const HOUSE_W = 12;
export const HOUSE_D = 8;
export const WALL_T = 0.3;
export const BASE_TOP = 0.4;
export const STOREY = 2.8;
export const EAVE = STOREY * 2;
export const RISE = 2.4;
export const SLOPE = RISE / (HOUSE_D / 2);
export const TRUSS_COUNT = 8;
export const PLANK_COUNT = 10;
export const SCAFFOLD_TOP = 5.7;

export const MAST = { x: -10.5, z: -8.5 };
export const STOCK = { x: -10, z: 5 };
const HOOK_ABOVE_TRUSS = RISE + 0.5;
const HOOK_STOCK_Y = 0.3 + HOOK_ABOVE_TRUSS;
const HOOK_SEAT_Y = BASE_TOP + EAVE + HOOK_ABOVE_TRUSS;
const HOOK_TRAVEL_Y = 14.5;

export interface Stage { nr: string; name: string; text: string; start: number; end: number }

export const STAGES: Stage[] = [
  { nr: "01", name: "Markarbete", text: "Bädden läggs ut, formen reses och armeringen binds.", start: 0, end: 0.1 },
  { nr: "02", name: "Grund", text: "Plattan gjuts och formen rivs.", start: 0.1, end: 0.22 },
  { nr: "03", name: "Väggar", text: "Murverket reser sig skift för skift, med bjälklaget mellan planen.", start: 0.22, end: 0.62 },
  { nr: "04", name: "Takstolar", text: "Kranen lyfter takstolarna på plats, en i taget.", start: 0.62, end: 0.76 },
  { nr: "05", name: "Tak", text: "Underlagstak först, sedan takpannorna.", start: 0.76, end: 0.9 },
  { nr: "06", name: "Färdigt hus", text: "Fönster och dörr sätts in och ställningen tas ner.", start: 0.9, end: 1 },
];

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const span = (p: number, a: number, b: number) => clamp01((p - a) / (b - a));
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function stageIndex(p: number): number {
  const i = STAGES.findIndex((s) => p < s.end);
  return i === -1 ? STAGES.length - 1 : i;
}

export interface SiteFrame {
  bed: number; formwork: number; formworkOut: number; rebar: number; slab: number;
  wallHeight: number; floor: number; truss: number; sheathing: number; tiles: number; windows: number; scaffold: number;
}

export function computeFrame(p: number): SiteFrame {
  const wallHeight = span(p, 0.22, 0.4) * STOREY + span(p, 0.46, 0.62) * (EAVE + RISE - STOREY);
  const scaffoldUp = Math.min(SCAFFOLD_TOP + 1.2, span(p, 0.2, 0.23) * 1.6 + wallHeight);
  return {
    bed: span(p, 0, 0.04), formwork: span(p, 0.03, 0.07), formworkOut: span(p, 0.2, 0.23), rebar: span(p, 0.06, 0.1),
    slab: span(p, 0.1, 0.2), wallHeight, floor: span(p, 0.4, 0.46), truss: span(p, 0.62, 0.76),
    sheathing: span(p, 0.76, 0.83), tiles: span(p, 0.83, 0.9), windows: span(p, 0.9, 0.96),
    scaffold: scaffoldUp * (1 - smooth(span(p, 0.94, 1))),
  };
}

export interface Opening { x: number; y: number; w: number; h: number; door: boolean }
export interface Wall { id: string; width: number; gable: boolean; x: number; z: number; rotY: number; openings: Opening[] }

const windowAt = (c: number, storey: number, w: number): Opening => ({ x: c - w / 2, y: storey * STOREY + 0.9, w, h: 1.4, door: false });
const LONG = HOUSE_W - WALL_T * 2;
const EDGE_Z = HOUSE_D / 2 - WALL_T / 2;
const EDGE_X = HOUSE_W / 2 - WALL_T / 2;

export const WALLS: Wall[] = [
  { id: "front", width: LONG, gable: false, x: 0, z: EDGE_Z, rotY: 0, openings: [
    { x: -4.5, y: 0.04, w: 1.1, h: 2.2, door: true }, windowAt(-1.2, 0, 1.6), windowAt(2.8, 0, 2.6),
    windowAt(-3.9, 1, 1.6), windowAt(-0.6, 1, 1.6), windowAt(3, 1, 1.6)] },
  { id: "back", width: LONG, gable: false, x: 0, z: -EDGE_Z, rotY: Math.PI, openings: [
    windowAt(-3.4, 0, 1.6), windowAt(0, 0, 1.6), windowAt(3.4, 0, 1.6), windowAt(-3.4, 1, 1.6), windowAt(3.4, 1, 1.6)] },
  { id: "east", width: HOUSE_D, gable: true, x: EDGE_X, z: 0, rotY: Math.PI / 2, openings: [
    windowAt(-1.4, 0, 1.6), windowAt(1.6, 0, 1.2), windowAt(0, 1, 1.8)] },
  { id: "west", width: HOUSE_D, gable: true, x: -EDGE_X, z: 0, rotY: -Math.PI / 2, openings: [windowAt(0, 0, 1.6), windowAt(0, 1, 1.6)] },
];

function cut(a: number, b: number, from: number, to: number): Array<[number, number]> {
  if (to <= a || from >= b) return [[a, b]];
  const parts: Array<[number, number]> = [];
  if (from > a) parts.push([a, from]);
  if (to < b) parts.push([to, b]);
  return parts;
}

// De sträckor av en vägg som är murade på höjden h över plattan.
export function solidSpans(wall: Wall, h: number): Array<[number, number]> {
  const top = wall.gable ? EAVE + RISE : EAVE;
  if (h <= 0 || h >= top) return [];
  const half = (wall.width / 2) * (wall.gable && h > EAVE ? 1 - (h - EAVE) / RISE : 1);
  let spans: Array<[number, number]> = [[-half, half]];
  for (const o of wall.openings) if (h > o.y && h <= o.y + o.h) spans = spans.flatMap(([a, b]) => cut(a, b, o.x, o.x + o.w));
  return spans.filter(([a, b]) => b - a > 0.02);
}

export const trussX = (i: number) => -4.9 + i * (9.8 / (TRUSS_COUNT - 1));

export interface HookTarget { x: number; y: number; z: number; carrying: number; placed: number }

function aroundMast(x: number, z: number, angle: number) {
  const dx = x - MAST.x, dz = z - MAST.z, c = Math.cos(angle), s = Math.sin(angle);
  return { x: MAST.x + dx * c - dz * s, z: MAST.z + dx * s + dz * c };
}

const TRUSS_START = 0.62;
const TRUSS_END = 0.76;

function liftCycle(index: number, f: number): HookTarget {
  const seatX = trussX(index);
  if (f < 0.12) return { x: STOCK.x, y: lerp(HOOK_STOCK_Y, HOOK_TRAVEL_Y, smooth(f / 0.12)), z: STOCK.z, carrying: index, placed: index };
  if (f < 0.45) {
    const u = smooth((f - 0.12) / 0.33);
    return { x: lerp(STOCK.x, seatX, u), y: HOOK_TRAVEL_Y, z: lerp(STOCK.z, 0, u), carrying: index, placed: index };
  }
  if (f < 0.86) return { x: seatX, y: lerp(HOOK_TRAVEL_Y, HOOK_SEAT_Y, smooth((f - 0.45) / 0.41)), z: 0, carrying: index, placed: index };
  const u = smooth((f - 0.86) / 0.14);
  return { x: lerp(seatX, STOCK.x, u), y: lerp(HOOK_SEAT_Y, HOOK_STOCK_Y, u) + Math.sin(u * Math.PI) * 7, z: lerp(0, STOCK.z, u), carrying: -1, placed: index + 1 };
}

// Var kranens krok ska vara och vilken takstol den bär.
export function hookTarget(p: number): HookTarget {
  if (p < TRUSS_START) {
    const spot = aroundMast(STOCK.x, STOCK.z, (1 - smooth(span(p, 0, TRUSS_START))) * 1.5);
    return { x: spot.x, y: lerp(HOOK_TRAVEL_Y, HOOK_STOCK_Y, smooth(span(p, TRUSS_START - 0.04, TRUSS_START))), z: spot.z, carrying: -1, placed: 0 };
  }
  if (p >= TRUSS_END) {
    const spot = aroundMast(STOCK.x, STOCK.z, -smooth(span(p, TRUSS_END, 1)) * 1.3);
    return { x: spot.x, y: lerp(HOOK_STOCK_Y, HOOK_TRAVEL_Y + 3, smooth(span(p, TRUSS_END, TRUSS_END + 0.05))), z: spot.z, carrying: -1, placed: TRUSS_COUNT };
  }
  const cycle = span(p, TRUSS_START, TRUSS_END) * TRUSS_COUNT;
  const index = Math.min(TRUSS_COUNT - 1, Math.floor(cycle));
  return liftCycle(index, cycle - index);
}
