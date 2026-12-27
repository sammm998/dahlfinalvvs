/* Ritbordets inmatning som inte hör till någon vy: kommandoradens förkortningar, punkter skrivna som text
 * och kryssmarkeringens geometri. Egen modul så att den går att pröva utan webbläsare (modify.test.ts). */
import type { Pt } from "./building";
import type { ToolId } from "./tools";

/* Kommandoradens ritkommandon, med de förkortningar som CAD-folk redan har i fingrarna (AutoCAD först,
 * svenska efter). Ändringskommandona har sina i cad/modify.ts. */
export const DRAW_ALIASES: Record<string, ToolId> = {
  l: "linje", line: "linje", linje: "linje", pl: "polylinje", pline: "polylinje", polylinje: "polylinje",
  rec: "rektangel", rek: "rektangel", rectang: "rektangel", rektangel: "rektangel", c: "cirkel", ci: "cirkel", circle: "cirkel", cirkel: "cirkel",
  a: "bage", arc: "bage", "båge": "bage", bage: "bage", t: "text", dt: "text", mt: "text", text: "text", mtext: "text",
  dim: "matt", dli: "matt", "mått": "matt", matt: "matt", le: "hanvisning", leader: "hanvisning", "hänvisning": "hanvisning",
  h: "skraffering", bh: "skraffering", hatch: "skraffering", skraffering: "skraffering", grid: "natlinje", "nätlinje": "natlinje",
  wall: "vagg", "vägg": "vagg", door: "dorr", "dörr": "dorr", window: "fonster", "fönster": "fonster", slab: "bjalklag", "bjälklag": "bjalklag",
  roof: "tak", tak: "tak", room: "rum", rum: "rum", stair: "trappa", trappa: "trappa", column: "pelare", pelare: "pelare", beam: "balk", balk: "balk",
  pipe: "ror", "rör": "ror", ror: "ror", duct: "kanal", kanal: "kanal", tray: "kabelstege", kabelstege: "kabelstege",
  el: "ellips", ellipse: "ellips", ellips: "ellips", pol: "polygon", polygon: "polygon", spl: "spline", spline: "spline",
  po: "punkt", point: "punkt", punkt: "punkt", xl: "xlinje", xline: "xlinje", konstruktionslinje: "xlinje",
  revcloud: "moln", revc: "moln", moln: "moln", revisionsmoln: "moln",
};
/* Ritverktyg i bandet: allmän ritning och text/mått i egna grupper, disciplinens verktyg i en grupp med dess namn. */
export const DRAW_GROUP: ToolId[] = ["linje", "polylinje", "rektangel", "cirkel", "bage", "ellips", "polygon", "spline", "punkt", "xlinje", "skraffering"];
export const NOTE_GROUP: ToolId[] = ["text", "matt", "hanvisning", "natlinje", "moln"];

/** En punkt skriven på kommandoraden: x,y absolut, @dx,dy relativt förra punkten, @längd<vinkel polärt.
 * Skrivs som i AutoCAD: y uppåt och vinklar moturs från x-axeln. Planen lagrar y nedåt (som skärmen och
 * PDF:en), så y vänds här och i koordinatvisningen, inte i modellen. */
export function parsePoint(raw: string, ref: Pt | null): Pt | null {
  const t = raw.trim().replace(/\s+/g, "");
  let m = /^(@?)(-?\d+(?:\.\d+)?)<(-?\d+(?:\.\d+)?)$/.exec(t);
  if (m) { const b = m[1] ? ref ?? [0, 0] : [0, 0]; const L = +m[2], a = (+m[3] * Math.PI) / 180; return [b[0] + L * Math.cos(a), b[1] - L * Math.sin(a)]; }
  m = /^(@?)(-?\d+(?:\.\d+)?)[,;](-?\d+(?:\.\d+)?)$/.exec(t);
  if (m) { const b = m[1] ? ref ?? [0, 0] : [0, 0]; return m[1] ? [b[0] + +m[2], b[1] - +m[3]] : [+m[2], -+m[3]]; }
  return null;
}
/** Vinkeln från a till b som CAD-folk läser den: moturs från x-axeln, 0–360°. */
export const cadAngle = (a: Pt, b: Pt): number => ((Math.atan2(-(b[1] - a[1]), b[0] - a[0]) * 180) / Math.PI + 360) % 360;
/** Koordinaten som den visas: y uppåt. */
export const shownXY = (p: Pt): [number, number] => [Math.round(p[0]) || 0, Math.round(-p[1]) || 0];

/** Ligger sträckan helt eller delvis i rektangeln? För kryssmarkering. */
export function segInRect(a: Pt, b: Pt, r: [number, number, number, number]): boolean {
  const inside = (p: Pt) => p[0] >= r[0] && p[0] <= r[2] && p[1] >= r[1] && p[1] <= r[3];
  if (inside(a) || inside(b)) return true;
  let t0 = 0, t1 = 1; const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [pp, q] of [[-dx, a[0] - r[0]], [dx, r[2] - a[0]], [-dy, a[1] - r[1]], [dy, r[3] - a[1]]] as [number, number][]) {
    if (pp === 0) { if (q < 0) return false; continue; }
    const t = q / pp; if (pp < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t0 <= t1;
}
