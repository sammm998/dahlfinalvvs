/* Ändringskommandona provade mot tal räknade för hand. Körs med node efter esbuild
 * (se engine/tests/test_the_cad_modify_commands_hold.py). */
import { type CadDocument, type Entity, newDocument } from "./building";
import { parsePoint, segInRect, cadAngle, shownXY } from "./input";
import { Tx as Tx2, commit as commit2, emptyHistory as eh, undo as undo2 } from "./commands";
import { apply, translation, rotation, mirroring, scaling, transformed, copies, arrayed, offsetPath, offsetEntity, trim, extend, measure, commandOf } from "./modify";
import { stretched, fillet, chamfer, broken, joined, exploded, lengthened, alignMap, matched, polarArrayed, divisionPoints, intervalPoints, pathOf, pathLength, polygonPts, ellipseFrom, xlinePts, revcloudPts, areaOf, makeBlock, listLine } from "./modify2";
import { catmullRom, ellipsePts } from "./curves";
import { segmentsOf } from "./plan";
import { DRAW_ALIASES } from "./input";

declare const process: any;
let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) console.log(`  ok  ${name}`); else { failures++; console.log(`  FEL ${name}${detail !== undefined ? ": " + JSON.stringify(detail) : ""}`); }
};
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const nearPt = (p: number[], q: number[], tol = 1e-6) => near(p[0], q[0], tol) && near(p[1], q[1], tol);
const base = { layer: "l", discipline: "ALLMAN", level: "lv_0", phase: "NEW", provenance: "USER", version: 1 } as any;
const line = (id: string, a: number[], b: number[]): Entity => ({ ...base, id, type: "line", p: [a, b] });

// avbildningarna
check("flytt", nearPt(apply(translation(10, -5), [1, 2]), [11, -3]));
check("vridning 90° kring origo", nearPt(apply(rotation([0, 0], Math.PI / 2), [1, 0]), [0, 1]));
check("vridning kring en punkt", nearPt(apply(rotation([1, 1], Math.PI), [2, 1]), [0, 1]));
check("spegling i y-axeln", nearPt(apply(mirroring([0, 0], [0, 1]), [3, 2]), [-3, 2]));
check("spegling i diagonalen", nearPt(apply(mirroring([0, 0], [1, 1]), [2, 0]), [0, 2]));
check("skalning kring en punkt", nearPt(apply(scaling([1, 1], 2), [2, 3]), [3, 5]));

// objekt genom avbildningar
const c = transformed({ ...base, id: "c", type: "circle", p: [[0, 0]], r: 10 } as Entity, scaling([0, 0], 3)) as any;
check("cirkelns radie skalas", near(c.r, 30));
const t = transformed({ ...base, id: "t", type: "text", p: [[0, 0]], text: "A", h: 100, rot: 10 } as Entity, rotation([0, 0], Math.PI / 2)) as any;
check("textens vinkel vrids med", near(t.rot, 100));
const r = transformed({ ...base, id: "r", type: "rect", p: [[0, 0], [2, 1]] } as Entity, rotation([0, 0], Math.PI / 4)) as any;
check("snett vriden rektangel blir en sluten polylinje", r.type === "polyline" && r.closed && r.p.length === 4);
const r90 = transformed({ ...base, id: "r", type: "rect", p: [[0, 0], [2, 1]] } as Entity, rotation([0, 0], Math.PI / 2)) as any;
check("rätvinkligt vriden rektangel förblir rektangel", r90.type === "rect" && nearPt(r90.p[0], [-1, 0]) && nearPt(r90.p[1], [0, 2]));
const pipe = transformed({ ...base, id: "p", type: "pipe", path: [[0, 0, 2500], [1000, 0, 2500]], dn: 15 } as any, translation(0, 500)) as any;
check("rörets höjd följer med när det flyttas", pipe.path[0][2] === 2500 && nearPt(pipe.path[1], [1000, 500]));

// kopior och mönster
let doc: CadDocument = newDocument("prov");
doc = { ...doc, entities: [line("a", [0, 0], [1000, 0])] };
const cp = copies(doc, ["a"], translation(0, 200));
check("kopian får nytt id och ny plats", cp.length === 1 && cp[0].id !== "a" && nearPt((cp[0] as any).p[0], [0, 200]));
const arr = arrayed(doc, ["a"], 3, 2, 1500, 400);
check("mönster 3×2 ger fem nya", arr.length === 5);

// förskjut
const op = offsetPath([[0, 0], [100, 0], [100, 100]], 10);
check("förskjuten polylinje möts i hörnet", nearPt(op[0], [0, 10]) && nearPt(op[1], [90, 10]) && nearPt(op[2], [90, 100]), op);
const ol = offsetEntity(line("a", [0, 0], [1000, 0]), 250, [500, -900]) as any;
check("förskjutning åt den klickade sidan", nearPt(ol.p[0], [0, -250]) && nearPt(ol.p[1], [1000, -250]), ol.p);
const oc = offsetEntity({ ...base, id: "c", type: "circle", p: [[0, 0]], r: 100 } as Entity, 20, [0, 500]) as any;
check("cirkel förskjuten utåt", near(oc.r, 120));

// trimma och förläng
const vis = () => true;
doc = { ...doc, entities: [line("h", [0, 0], [1000, 0]), line("v1", [300, -100], [300, 100]), line("v2", [700, -100], [700, 100])] };
const mid = trim(doc, doc.entities[0], [500, 0], vis)!;
check("trimma mitten delar linjen i två", mid.length === 2 && nearPt((mid[0] as any).p[1], [300, 0]) && nearPt((mid[1] as any).p[0], [700, 0]), mid);
const end = trim(doc, doc.entities[0], [100, 0], vis)!;
check("trimma änden kapar vid korsningen", end.length === 1 && nearPt((end[0] as any).p[0], [300, 0]) && nearPt((end[0] as any).p[1], [1000, 0]), end);
doc = { ...doc, entities: [line("h", [0, 0], [500, 0]), line("wall", [800, -100], [800, 100])] };
const ex = extend(doc, doc.entities[0], [450, 0], vis) as any;
check("förläng drar änden till nästa linje", ex && nearPt(ex.p[1], [800, 0]), ex?.p);
check("förläng utan något att nå", extend({ ...doc, entities: [doc.entities[0]] }, doc.entities[0], [450, 0], vis) === null);

// mät och kommandon
const m = measure([[0, 0], [3000, 0], [3000, 4000]]);
check("mätt längd", near(m.length, 7000) && near(m.area!, 6e6));
check("förkortningar", commandOf("CO") === "kopiera" && commandOf("mi") === "spegla" && commandOf("TR") === "trimma" && commandOf("Mät") === "mat" && commandOf("xyz") === null);


// ---------------------------------------------------------------- AutoCAD-kommandona i cad/modify2.ts
{
  const L = (a: number[], b: number[], id = "q" + Math.random()) => line(id, a, b) as any;
  // sträck: ändan i rutan flyttas, den andra står kvar; ett objekt utanför rörs inte
  const s1 = stretched(L([0, 0], [1000, 0]), [900, -50, 1100, 50], 200, 0) as any;
  check("sträck flyttar bara ändan i rutan", s1 && nearPt(s1.p[0], [0, 0]) && nearPt(s1.p[1], [1200, 0]), s1?.p);
  check("sträck rör inte det utanför", stretched(L([0, 0], [100, 0]), [900, -50, 1100, 50], 200, 0) === null);
  const sr = stretched({ ...base, id: "r", type: "rect", p: [[0, 0], [1000, 500]] } as Entity, [900, -10, 1100, 600], 100, 0) as any;
  check("sträck håller rektangeln rektangulär", sr && nearPt(sr.p[0], [0, 0]) && nearPt(sr.p[1], [1100, 500]), sr?.p);
  const sc = stretched({ ...base, id: "c", type: "circle", p: [[50, 50]], r: 10 } as Entity, [0, 0, 100, 100], 10, 20) as any;
  check("sträck flyttar en cirkel vars centrum ligger i rutan", sc && nearPt(sc.p[0], [60, 70]) && near(sc.r, 10));

  // avrunda: två linjer som korsar varandra i origo
  const A = L([-200, 0], [1000, 0], "A"), B = L([0, -200], [0, 1000], "B");
  const f = fillet(A, B, [500, 0], [0, 500], 100)!;
  const arc = f?.extra as any;
  check("avrunda kapar båda vid tangentpunkten", !!f && nearPt((f.a as any).p[1], [100, 0]) && nearPt((f.b as any).p[1], [0, 100]) && nearPt((f.a as any).p[0], [1000, 0]), f && [(f.a as any).p, (f.b as any).p]);
  check("avrundningens båge: rätt centrum och radie", arc?.type === "arc" && nearPt(arc.p[0], [100, 100]) && near(arc.r, 100));
  check("avrundningens båge går mellan tangentpunkterna", arc && near(arc.a1 - arc.a0, 90) && nearPt([100 + 100 * Math.cos(arc.a0 * Math.PI / 180), 100 + 100 * Math.sin(arc.a0 * Math.PI / 180)], [0, 100], 1e-6), arc && [arc.a0, arc.a1]);
  const f0 = fillet(L([100, 0], [1000, 0], "A"), L([0, 100], [0, 1000], "B"), [500, 0], [0, 500], 0)!;
  check("avrunda med radie 0 drar ut till skarpt hörn", !!f0 && f0.extra === null && nearPt((f0.a as any).p[1], [0, 0]) && nearPt((f0.b as any).p[1], [0, 0]));
  check("avrunda parallella linjer går inte", fillet(L([0, 0], [10, 0], "A"), L([0, 5], [10, 5], "B"), [5, 0], [5, 5], 1) === null);
  check("avrunda: radien får inte plats", fillet(L([-10, 0], [50, 0], "A"), L([0, -10], [0, 50], "B"), [40, 0], [0, 40], 500) === null);
  const ch = chamfer(A, B, [500, 0], [0, 500], 100)!;
  check("fasa: en linje mellan punkterna 100 mm från hörnet", !!ch && (ch.extra as any)?.type === "line" && nearPt((ch.extra as any).p[0], [100, 0]) && nearPt((ch.extra as any).p[1], [0, 100]));
  const ch2 = chamfer(A, B, [500, 0], [0, 500], 100, 300)!;
  check("fasa med två avstånd", !!ch2 && nearPt((ch2.b as any).p[1], [0, 300]));
  // en vägg avrundas också, och behåller sin tjocklek
  const w1 = { ...base, id: "w1", type: "wall", p: [[0, 0], [4000, 0]], thickness: 200, height: 2700 } as any;
  const w2 = { ...base, id: "w2", type: "wall", p: [[3800, -500], [3800, 3000]], thickness: 200, height: 2700 } as any;
  const fw = fillet(w1, w2, [1000, 0], [3800, 2000], 0)!;
  check("avrunda två väggar till ett hörn", !!fw && nearPt((fw.a as any).p[1], [3800, 0]) && nearPt((fw.b as any).p[1], [3800, 0]) && (fw.a as any).thickness === 200);

  // bryt
  const br = broken(L([0, 0], [1000, 0], "b"), [300, 0], [600, 0])!;
  check("bryt tar bort biten mellan punkterna", br?.length === 2 && nearPt((br[0] as any).p[1], [300, 0]) && nearPt((br[1] as any).p[0], [600, 0]) && nearPt((br[1] as any).p[1], [1000, 0]), br?.map((e: any) => e.p));
  check("bryt behåller id:t på första biten", br?.[0].id === "b" && br?.[1].id !== "b");
  const at = broken(L([0, 0], [1000, 0], "b"), [400, 0], [400, 0])!;
  check("bryt i en punkt delar i två", at?.length === 2 && nearPt((at[0] as any).p[1], [400, 0]) && nearPt((at[1] as any).p[0], [400, 0]));
  const bc = broken({ ...base, id: "c", type: "circle", p: [[0, 0]], r: 100 } as Entity, [100, 0], [0, 100])! as any[];
  check("bryt en cirkel ger en båge utan biten", bc?.length === 1 && bc[0].type === "arc" && near(bc[0].a0, 90) && near(bc[0].a1, 360), bc);
  const bp = broken({ ...base, id: "p", type: "pipe", dn: 32, system: "VS", path: [[0, 0, 2500], [2000, 0, 2500]] } as any, [500, 0], [700, 0])! as any[];
  check("bryt ett rör behåller dimension och höjd", bp?.length === 2 && bp[1].dn === 32 && near(bp[1].path[0][2], 2500) && nearPt(bp[1].path[0], [700, 0]));

  // foga
  const sq = [L([0, 0], [100, 0]), L([100, 0], [100, 100]), L([0, 100], [100, 100]), L([0, 100], [0, 0])];
  const jn = joined(sq);
  check("foga fyra linjer i ett varv till en sluten polylinje", jn.made.length === 1 && (jn.made[0] as any).closed === true && (jn.made[0] as any).p.length === 4 && jn.used.length === 4, jn.made);
  const jo = joined([L([0, 0], [100, 0]), L([100, 0], [200, 50]), L([500, 500], [600, 500])]);
  check("foga lämnar det som inte möts", jo.made.length === 1 && (jo.made[0] as any).p.length === 3 && !(jo.made[0] as any).closed && jo.used.length === 2);
  const pp = (id: string, a: number[], b: number[], dn = 32) => ({ ...base, id, type: "pipe", dn, system: "VS", path: [[...a, 2500], [...b, 2500]] } as any);
  const jp = joined([pp("p1", [0, 0], [100, 0]), pp("p2", [100, 0], [100, 300]), pp("p3", [100, 300], [200, 300], 50)]);
  check("foga rör bara med samma dimension", jp.made.length === 1 && (jp.made[0] as any).path.length === 3 && jp.used.length === 2);

  // explodera
  const er = exploded(newDocument(), { ...base, id: "r", type: "rect", p: [[0, 0], [100, 50]] } as Entity)!;
  check("explodera en rektangel ger fyra linjer", er?.length === 4 && er.every((e) => e.type === "line"));
  const bdoc = { ...newDocument(), blocks: [{ id: "bd", name: "Exempelblock", category: "Test", origin: [0, 0], entities: [L([0, 0], [10, 0], "in")] }] } as CadDocument;
  const eb = exploded(bdoc, { ...base, id: "ref", type: "block", def: "bd", p: [[100, 100]], rot: 90, scale: 2 } as Entity)! as any[];
  check("explodera ett block lägger objekten på plats, vridna och skalade", eb?.length === 1 && nearPt(eb[0].p[0], [100, 100]) && nearPt(eb[0].p[1], [100, 120]) && eb[0].id !== "in", eb?.map((e) => e.p));
  const segs = segmentsOf(bdoc, { ...base, id: "ref", type: "block", def: "bd", p: [[100, 100]], rot: 90, scale: 2 } as Entity);
  check("planen ritar blocket vridet och skalat som explodera", segs.length === 1 && nearPt(segs[0][0], [100, 100]) && nearPt(segs[0][1], [100, 120]), segs);

  // ändra längd
  const ln = lengthened(L([0, 0], [1000, 0]), [900, 0], 500) as any;
  check("ändra längd drar ut änden närmast klicket", ln && nearPt(ln.p[1], [1500, 0]) && nearPt(ln.p[0], [0, 0]));
  const ls = lengthened(L([0, 0], [1000, 0]), [50, 0], -200) as any;
  check("ändra längd med minus kortar från början", ls && nearPt(ls.p[0], [200, 0]));
  check("ändra längd får inte vända linjen", lengthened(L([0, 0], [100, 0]), [90, 0], -200) === null);
  const la = lengthened({ ...base, id: "a", type: "arc", p: [[0, 0]], r: 1000, a0: 0, a1: 90 } as Entity, [0, 1000], (Math.PI * 1000) / 2) as any;
  check("ändra längd på en båge räknar båglängd", la && near(la.a1, 180, 1e-6) && near(la.a0, 0));

  // rikta in
  const am = alignMap([0, 0], [1000, 1000], [100, 0], [1000, 1100]);
  check("rikta in lägger första punkten på målet", nearPt(apply(am, [0, 0]), [1000, 1000]));
  check("rikta in vrider så att riktningen stämmer", nearPt(apply(am, [100, 0]), [1000, 1100]));
  const ams = alignMap([0, 0], [0, 0], [100, 0], [0, 300], true);
  check("rikta in med skalning", nearPt(apply(ams, [100, 0]), [0, 300]));

  // matcha egenskaper
  const src = { ...base, id: "s", type: "pipe", layer: "VS", dn: 50, system: "VS", insulation: 30, material: "Koppar", path: [[0, 0, 0], [1, 0, 0]] } as any;
  const dst = { ...base, id: "d", type: "pipe", layer: "X", dn: 15, system: "KV", path: [[5, 5, 0], [9, 5, 0]] } as any;
  const mt = matched(src, dst) as any;
  check("matcha tar lager, dimension och system, inte läget", mt.layer === "VS" && mt.dn === 50 && mt.system === "VS" && mt.insulation === 30 && nearPt(mt.path[0], [5, 5]) && mt.id === "d");
  const mt2 = matched(src, L([0, 0], [1, 1], "l2")) as any;
  check("matcha mellan olika sorter tar bara lager och material", mt2.layer === "VS" && mt2.dn === undefined && mt2.material === "Koppar");

  // polärt mönster
  const pdoc = { ...newDocument(), entities: [L([100, 0], [200, 0], "pa")] } as CadDocument;
  const pa = polarArrayed(pdoc, ["pa"], [0, 0], 4) as any[];
  check("polärt mönster: 4 exemplar runt varvet ger 3 nya", pa.length === 3 && nearPt(pa[0].p[0], [0, 100]) && nearPt(pa[1].p[0], [-100, 0]) && nearPt(pa[2].p[0], [0, -100]), pa.map((e) => e.p[0]));
  const ph = polarArrayed(pdoc, ["pa"], [0, 0], 3, 180) as any[];
  check("polärt mönster över en halvcirkel når ändan", ph.length === 2 && nearPt(ph[1].p[0], [-100, 0]));

  // dela och mät upp
  const dv = divisionPoints([[0, 0], [1000, 0]], false, 4);
  check("dela i 4 ger 3 punkter", dv.length === 3 && nearPt(dv[0], [250, 0]) && nearPt(dv[2], [750, 0]));
  const dvc = divisionPoints(pathOf({ ...base, id: "r", type: "rect", p: [[0, 0], [100, 100]] } as Entity)!.p, true, 4);
  check("dela en sluten rektangel i 4 ger hörnen", dvc.length === 4 && nearPt(dvc[1], [100, 0]) && nearPt(dvc[2], [100, 100]), dvc);
  const iv = intervalPoints([[0, 0], [1000, 0], [1000, 500]], false, 400);
  check("mät upp var 400:e mm runt hörnet", iv.length === 3 && nearPt(iv[2], [1000, 200]), iv);
  check("banans längd", near(pathLength([[0, 0], [3, 4]]), 5) && near(pathLength([[0, 0], [1, 0], [1, 1]], true), 2 + Math.SQRT2));

  // ritkommandon
  const pg = polygonPts([0, 0], [100, 0], 6);
  check("polygon med 6 hörn, alla på radien", pg.length === 6 && pg.every((q) => near(Math.hypot(q[0], q[1]), 100)) && nearPt(pg[0], [100, 0]) && nearPt(pg[3], [-100, 0]));
  check("polygonens sida", near(Math.hypot(pg[1][0] - pg[0][0], pg[1][1] - pg[0][1]), 100));
  const el = ellipseFrom([0, 0], [0, 300], [100, 50])!;
  check("ellips: axlar och vridning ur tre punkter", near(el.rx, 300) && near(el.ry, 100) && near(el.rot, 90), el);
  const ep = ellipsePts([0, 0], 300, 100, 90, 4);
  check("ellipsens punkter följer vridningen", nearPt(ep[0], [0, 300]) && nearPt(ep[1], [-100, 0]), ep);
  check("ellipsens yta", near(areaOf({ ...base, id: "e", type: "ellipse", p: [[0, 0]], rx: 300, ry: 100 } as Entity)!.area, Math.PI * 30000));
  const cr = catmullRom([[0, 0], [100, 100], [200, 0]], false, 8);
  check("splinen går genom sina punkter", nearPt(cr[0], [0, 0]) && nearPt(cr[8], [100, 100]) && nearPt(cr[cr.length - 1], [200, 0]) && cr.length === 17);
  check("splinen är rund mellan punkterna", cr[4][1] > 50 && cr[4][1] < 100 && cr[4][0] > 0 && cr[4][0] < 100, cr[4]);
  const sp = segmentsOf(newDocument(), { ...base, id: "s", type: "spline", p: [[0, 0], [100, 100], [200, 0]] } as Entity);
  check("planen ritar splinen som en kurva, inte två raka", sp.length > 10);
  const xl = xlinePts([0, 0], [1, 1]);
  check("konstruktionslinjen går genom punkten långt åt båda håll", Math.hypot(xl[0][0], xl[0][1]) > 1e5 && near(xl[0][0], xl[0][1]) && xl[1][0] > 0 && xl[0][0] < 0);
  const rc = revcloudPts([[0, 0], [2000, 0], [2000, 1000], [0, 1000]], 500);
  check("revisionsmolnet följer polygonen med bågar", rc.length >= 6 * 12 && rc.every((q) => q[0] > -300 && q[0] < 2300 && q[1] > -300 && q[1] < 1300));
  check("revisionsmolnet buktar utåt", rc.some((q) => q[1] < -50) && rc.some((q) => q[0] > 2050));

  // lista och area
  const ar = areaOf({ ...base, id: "r", type: "rect", p: [[0, 0], [2000, 3000]] } as Entity)!;
  check("area och omkrets för en rektangel", near(ar.area, 6e6) && near(ar.perimeter, 10000));
  check("en öppen linje har ingen yta", areaOf(L([0, 0], [1, 0])) === null);
  const ld = newDocument();
  check("lista beskriver en linje", /Linje/.test(listLine(ld, L([0, 0], [3000, 4000]))) && /5\.000 m/.test(listLine(ld, L([0, 0], [3000, 4000]))), listLine(ld, L([0, 0], [3000, 4000])));

  // block
  const kdoc = { ...newDocument(), entities: [L([1000, 1000], [1100, 1000], "k1"), L([1000, 1000], [1000, 1100], "k2")] } as CadDocument;
  const mb = makeBlock(kdoc, ["k1", "k2"], "Exempelsymbol", [1000, 1000])!;
  check("block av två linjer: definition, insättning och borttagna", mb.def.entities.length === 2 && mb.removed.length === 2 && (mb.ref as any).def === mb.def.id && nearPt((mb.ref as any).p[0], [1000, 1000]));
  const kd2 = { ...kdoc, blocks: [mb.def], entities: [mb.ref] } as CadDocument;
  const ks = segmentsOf(kd2, mb.ref);
  check("blocket ritas där objekten låg", ks.length === 2 && nearPt(ks[0][0], [1000, 1000]) && nearPt(ks[0][1], [1100, 1000]), ks);

  // förkortningarna som i AutoCAD
  check("AutoCAD-förkortningar för ändra", commandOf("S") === "strack" && commandOf("F") === "avrunda" && commandOf("CHA") === "fasa" && commandOf("BR") === "bryt" && commandOf("J") === "foga" && commandOf("X") === "explodera" && commandOf("LEN") === "langd" && commandOf("AL") === "rikta" && commandOf("MA") === "matcha" && commandOf("DIV") === "dela" && commandOf("ME") === "intervall" && commandOf("LI") === "lista" && commandOf("ID") === "punktid" && commandOf("AA") === "area" && commandOf("B") === "block" && commandOf("I") === "infoga" && commandOf("AP") === "polar");
  check("de gamla förkortningarna står kvar", commandOf("measure") === "mat" && commandOf("ex") === "forlang" && commandOf("mi") === "spegla" && commandOf("di") === "mat");
  check("AutoCAD-förkortningar för rita", DRAW_ALIASES["el"] === "ellips" && DRAW_ALIASES["pol"] === "polygon" && DRAW_ALIASES["spl"] === "spline" && DRAW_ALIASES["po"] === "punkt" && DRAW_ALIASES["xl"] === "xlinje" && DRAW_ALIASES["revcloud"] === "moln");
}

console.log(failures ? `${failures} fel` : "alla ändringskommandon håller");

// ---------------------------------------------------------------- kommandoraden och stora transaktioner
{
  const nd = newDocument;
  const eq = (a: any, b: any) => !!a && !!b && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
  check("absolut punkt: y uppåt blir y nedåt i planen", eq(parsePoint("1200,300", null), [1200, -300]));
  check("relativ punkt utgår från förra", eq(parsePoint("@500,-200", [1000, 1000]), [1500, 1200]));
  check("polär 90° går uppåt på skärmen", eq(parsePoint("@6000<90", [0, 0]), [6000 * Math.cos(Math.PI / 2), -6000]));
  check("text som inte är en punkt", parsePoint("KO", null) === null && parsePoint("12", null) === null);
  check("vinkeln läses moturs", Math.abs(cadAngle([0, 0], [0, -10]) - 90) < 1e-9 && Math.abs(cadAngle([0, 0], [10, 0])) < 1e-9);
  check("koordinaten visas med y uppåt", shownXY([12.4, -300.2])[1] === 300);
  check("kryss: sträcka genom rutan utan ändar i den", segInRect([-10, 5], [20, 5], [0, 0, 10, 10]) && !segInRect([-10, 20], [20, 20], [0, 0, 10, 10]));
  // 3 000 objekt i en transaktion, ett borttaget och tillagt igen: samma resultat som en och en, och ångra går tillbaka
  const base = nd();
  const items = Array.from({ length: 3000 }, (_, i) => ({ id: "x" + i, type: "line", layer: base.layers[0].id, discipline: "ALLMAN", phase: "NEW", provenance: "USER_MODELLED", version: 1, level: base.levels[0].id, p: [[i, 0], [i, 10]] } as any));
  const tx = new Tx2("Import"); for (const it of items) tx.add("entities", it); tx.remove("entities", items[5]); tx.add("entities", items[5]);
  const big = commit2(base, eh(), tx.build());
  let seq = base; for (const it of items) seq = { ...seq, entities: [...seq.entities.filter((e) => e.id !== it.id), it] };
  seq = { ...seq, entities: [...seq.entities.filter((e) => e.id !== "x5"), items[5]] };
  check("stor transaktion: samma objekt i samma ordning", big.doc.entities.map((e) => e.id).join() === seq.entities.map((e) => e.id).join());
  check("stor transaktion: ångra tömmer", undo2(big.doc, big.hist).doc.entities.length === base.entities.length);
  const t0 = Date.now(); const huge = new Tx2("50k"); for (let i = 0; i < 50000; i++) huge.add("entities", { ...items[0], id: "h" + i }); commit2(base, eh(), huge.build());
  check("50 000 objekt i en transaktion på under en sekund", Date.now() - t0 < 1000, Date.now() - t0);
}

if (failures) process.exit(1);
