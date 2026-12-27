/* Kurvor som ritas som punkter: splinens Catmull-Rom genom sina punkter och den vridna ellipsen.
 *
 * Egen modul utan beroenden, så att både planen (cad/plan.ts) och ändringskommandona (cad/modify2.ts) kan
 * använda samma kurva - det man ser är det man fångar, delar och mäter. */
import type { Pt } from "./building";

/** En centripetal Catmull-Rom genom punkterna: kurvan går genom varje punkt, med `per` delpunkter per led. */
export function catmullRom(p: Pt[], closed = false, per = 10): Pt[] {
  const n = p.length;
  if (n < 3) return p.slice();
  const at = (i: number): Pt => (closed ? p[(i + n) % n] : p[Math.max(0, Math.min(n - 1, i))]);
  const out: Pt[] = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(closed ? p[0] : p[n - 1]);
  return out;
}

/** Ellipsens punkter: centrum, halvaxlar och vridning i grader (planens vinkel, som i transformed). */
export function ellipsePts(c: Pt, rx: number, ry: number, rotDeg = 0, n = 48): Pt[] {
  const r = (rotDeg * Math.PI) / 180, cr = Math.cos(r), sr = Math.sin(r);
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (2 * Math.PI * i) / n, x = rx * Math.cos(a), y = ry * Math.sin(a);
    out.push([c[0] + x * cr - y * sr, c[1] + x * sr + y * cr]);
  }
  return out;
}
