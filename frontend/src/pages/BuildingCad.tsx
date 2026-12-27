import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t as tr, trf, num, locale } from "../i18n";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import {
  type CadDocument, type Entity, type Level, type Pt, type View, type Discipline, type Wall, type TagField, DISCIPLINES, migrate, newDocument, uid, validate, levelOf, visibleIn, connections,
} from "../cad/building";
import { Tx, commit, emptyHistory, undo as undoTx, redo as redoTx, type History } from "../cad/commands";
import { type Cam, type Snap, type SnapSettings, defaultSnaps, drawPlan, drawOverlay, entitiesNear, hits, gripsOf, gripped, moved, snapPoint, constrain, toWorld, toScreen, bboxOf, colourOf, wallAt } from "../cad/plan";
import { TOOLS, toolsFor, build, ghostOf, needed, DEFAULTS, type ToolId, type ToolDefaults } from "../cad/tools";
import { quantities, materialQuantities, label as qLabel } from "../cad/quantities";
import { findClashes, proposeOpenings, type Clash } from "../cad/clash";
import { sectionOfDocument, elevationPlane, elevationOfDocument, type SectionShape } from "../cad/solids";
import BuildingView3D, { type ViewName } from "../components/BuildingView3D";
import { type Map2, type ModCmd, COMMANDS, commandOf, translation, rotation, mirroring, scaling, transformed, copies, arrayed, offsetEntity, trim, extend, measure } from "../cad/modify";
import { stretched, fillet, chamfer, broken, joined, exploded, lengthened, alignMap, matched, polarArrayed, divisionPoints, intervalPoints, pathOf, pointEntity, listLine, areaOf, makeBlock, insertBlock, isTwoPoint } from "../cad/modify2";
import { segmentsOf } from "../cad/plan";
import { FileMenu, SheetsPanel, AgentPanel, ghostsOf, txOf, type Proposal } from "./BuildingCadPanels";
import { CadIcon } from "./BuildingCadIcons";

import { DRAW_ALIASES, DRAW_GROUP, NOTE_GROUP, parsePoint, segInRect, cadAngle, shownXY } from "../cad/input";

/* Bygg-CAD: ett rum där en hel byggnad ritas - från ett tomt blad till en modell med nivåer, väggar, dörrar,
 * bjälklag, tak, stomme och installationer - i 2D och 3D på en gång.
 *
 * Sidan äger ingen geometri. Den håller ett dokument (cad/building.ts), skickar varje ändring genom en
 * transaktion (cad/commands.ts) så att den går att ångra, ritar planen ur dokumentet (cad/plan.ts) och
 * modellen ur samma dokument (BuildingView3D), och sparar det med sin revision. Verktygen (cad/tools.ts) vet
 * vad ett klick blir. Egenskapspanelen byter efter vad som är valt, och en siffra som skrivs där är en
 * transaktion som alla andra. */

type Mode = "2d" | "3d" | "split";
const DISC_LABEL = Object.fromEntries(DISCIPLINES.map((d) => [d.id, d.label])) as Record<Discipline, string>;
const fmtMm = (v: number) => `${Math.round(v).toLocaleString(locale())} mm`;

/* Verktyg som ritar en sluten yta. Dubbelklick och högerklick sluter dem; en linje bara avslutas. */
const AREA_TOOLS = new Set(["bjalklag", "platta", "tak", "undertak", "rum", "skraffering", "tomtgrans"]);

/* Verktyg där nästa objekt börjar där det förra slutade. En vägg ritas nästan aldrig ensam. */

/** Kommandona som hör till verktygslådan snarare än till ändra: de ligger i en egen grupp i bandet. */
/** Verktygsnamnet på gränssnittets språk. Tak, Grund och Mått betyder något annat i resten av appen
 * (undertakshöjd, underlag, mätning), så de står kvar på svenska hellre än att översättas fel. */
const AMBIGUOUS = new Set(["Tak", "Grund", "Mått"]);
const toolName = (label: string) => (AMBIGUOUS.has(label) ? label : tr(label));

const TOOL_CMDS: ModCmd[] = ["matcha", "polar", "dela", "intervall", "lista", "punktid", "area", "block", "infoga", "mat"];

export default function BuildingCadPage() {
  const { id } = useParams();
  const sheetId = id!;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const [meta, setMeta] = useState<any>(null);
  const [doc, setDoc] = useState<CadDocument>(() => newDocument());
  const [hist, setHist] = useState<History>(() => emptyHistory());
  const [mode, setMode] = useState<Mode>("split");
  const [discipline, setDiscipline] = useState<Discipline>("ARK");
  // Panelerna går att fälla undan. En ritning som ska granskas vill ha hela rutan, och verktygslådan står i
  // vägen så snart man slutat rita. Läget ligger kvar mellan besök: den som ritar i fullskärm gör det ofta.
  const [bare, setBare] = useState(() => {
    try { return localStorage.getItem("bcad_bare") === "1"; } catch { return false; }
  });
  useEffect(() => { try { localStorage.setItem("bcad_bare", bare ? "1" : "0"); } catch { /* privat läge */ } }, [bare]);
  const [tool, setTool] = useState<ToolId>("valj");
  const [draft, setDraft] = useState<Pt[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [hover, setHover] = useState<Snap | null>(null);
  const [cam, setCam] = useState<Cam>({ s: 0.05, ox: 60, oy: 60 });
  const [snaps, setSnaps] = useState<SnapSettings>(defaultSnaps);
  const [ortho, setOrtho] = useState(0);
  const [typed, setTyped] = useState("");
  const [typedAngle, setTypedAngle] = useState<string | null>(null);
  const [defaults, setDefaults] = useState<ToolDefaults>(DEFAULTS);
  const [panel, setPanel] = useState<"egenskaper" | "mangder" | "kollisioner" | "revisioner" | "snitt" | "agent" | "blad">("egenskaper");
  const [saving, setSaving] = useState<"" | "sparar" | "sparat" | "krock">("");
  const [err, setErr] = useState("");
  const [clashes, setClashes] = useState<Clash[] | null>(null);
  const [revisions, setRevisions] = useState<any[]>([]);
  const [view3d, setView3d] = useState<ViewName | null>("iso");
  const [fit3d, setFit3d] = useState(0);
  const [ortho3d, setOrtho3d] = useState(false);
  const [wire, setWire] = useState(false);
  const [sectionBoxOn, setSectionBoxOn] = useState(false);
  const [transp, setTransp] = useState<Partial<Record<Discipline, number>>>({});
  const [sectionLine, setSectionLine] = useState<[Pt, Pt] | null>(null);
  const [elevDir, setElevDir] = useState<"N" | "S" | "E" | "W">("S");
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [calib, setCalib] = useState<{ id: string; pts: Pt[] } | null>(null);
  const images = useRef(new Map<string, HTMLImageElement | null>());
  const [imgTick, setImgTick] = useState(0);
  const drag = useRef<{ kind: "pan" | "move" | "grip" | "box"; from: Pt; screen: [number, number]; ids?: string[]; grip?: { id: string; i: number }; box?: [Pt, Pt]; before?: Entity[] } | null>(null);
  const dirty = useRef(false);
  const inFlight = useRef(false);
  const [saveTick, setSaveTick] = useState(0);
  const savedRevision = useRef(0);

  const level = doc.settings.active_level;
  const view: View = useMemo(() => doc.views.find((v) => v.id === doc.settings.active_view && v.kind === "plan") ?? { id: "v_tmp", kind: "plan", name: "Plan", level }, [doc, level]);
  const tools = useMemo(() => toolsFor(discipline), [discipline]);
  // Det aktuella lagret: det man valt i lagerhanteraren, annars disciplinens eget
  const [curLayer, setCurLayer] = useState<string | null>(null);
  const layerFor = useMemo(() => (curLayer && doc.layers.some((l) => l.id === curLayer) ? curLayer : doc.layers.find((l) => l.discipline === discipline)?.id ?? doc.layers[0]?.id ?? "l_ark"), [doc.layers, discipline, curLayer]);
  // Ändringskommandot som pågår: vilket, på vilka objekt, och punkterna det fått hittills
  const [mod, setMod] = useState<{ cmd: ModCmd; ids: string[]; pts: Pt[]; target?: string; picking?: boolean } | null>(null);
  const [cmdline, setCmdline] = useState("");
  // Mörk rityta som i AutoCAD. Ritningen inverteras med bibehållna kulörer, så att ett rött rör förblir rött.
  const [dark, setDark] = useState(() => { try { return localStorage.getItem("bcad_dark") === "1"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("bcad_dark", dark ? "1" : "0"); } catch { /* privat läge */ } }, [dark]);
  // Kommandohistoriken: vad som hänt, senaste sist, som raderna ovanför kommandoraden i ett CAD-program
  const [log, setLog] = useState<string[]>([]);
  const say = useCallback((m: string) => setLog((l) => (l[l.length - 1] === m ? l : [...l.slice(-59), m])), []);
  const lastCmd = useRef<{ kind: "tool"; id: ToolId } | { kind: "mod"; id: ModCmd } | null>(null);
  const gridSize = useRef(100);
  const cursorPx = useRef<[number, number] | null>(null);
  const cmdInput = useRef<HTMLInputElement>(null);
  const planCache = useRef<{ canvas: HTMLCanvasElement; key: unknown[]; cam: Cam } | null>(null);
  const wheelAt = useRef(0);
  const midAt = useRef(0);
  const settle = useRef(0);
  const offsetDist = useRef(500);
  // avrundningens radie, fasens avstånd och ändra längds tillägg: det senast skrivna gäller, som i AutoCAD
  const filletR = useRef(0);
  const chamferD = useRef(100);
  const lenDelta = useRef(500);
  const clip = useRef<Entity[]>([]);
  const ctx = useMemo(() => ({ doc, view, discipline, layer: layerFor, level, defaults }), [doc, view, discipline, layerFor, level, defaults]);
  const selected = useMemo(() => new Set(mod?.picking ? mod.ids : sel), [sel, mod]);
  const usedLayers = useMemo(() => new Set(doc.entities.map((e) => e.layer)), [doc.entities]);
  const tol = 10 / cam.s;

  // ---------------------------------------------------------------- hämta och spara

  useEffect(() => {
    api.cadSheet(sheetId).then((s: any) => {
      const d = migrate(s.content, { name: s.name, scale_ratio: s.scale_ratio });
      setMeta(s); setDoc(d); savedRevision.current = d.revision || 0;
      setHist(emptyHistory());
    }).catch((e) => setErr(e.message));
  }, [sheetId]);

  const apply = useCallback((tx: Tx) => {
    if (tx.empty) return;
    // associativa mått: ett mått som hänger på ett objekt följer med när objektet rör sig, i samma transaktion
    const preview = commit(doc, emptyHistory(), tx.build()).doc;
    for (const d of preview.entities) {
      if (d.type !== "dim" || !d.refs?.length) continue;
      const pts = d.p.map((q, i) => { const r = d.refs![i]; if (!r) return q; const t = preview.entities.find((e) => e.id === r.id); const gp = t ? gripsOf(t)[r.grip ?? 0] : undefined; return gp ?? q; });
      if (pts.some((q, i) => q[0] !== d.p[i][0] || q[1] !== d.p[i][1])) { const cur = doc.entities.find((e) => e.id === d.id); if (cur) tx.update("entities", cur, { ...d, p: pts }); }
    }
    const r = commit(doc, hist, tx.build());
    setDoc(r.doc); setHist(r.hist); dirty.current = true;
  }, [doc, hist]);

  // underlagens bilder: hämtas en gång per fil, med inloggningen gjord
  useEffect(() => {
    for (const e of doc.entities) {
      if (e.type !== "underlay" || images.current.has(e.asset)) continue;
      images.current.set(e.asset, null);
      api.cadAssetUrl(e.asset).then((u) => { const im = new Image(); im.onload = () => { images.current.set(e.asset, im); setImgTick((n) => n + 1); }; im.src = u; }).catch(() => undefined);
    }
  }, [doc.entities]);

  /* Att välja verktyg är att bestämma vad man ritar, och det som avgör vad det blir - rörets DN och system,
     väggens tjocklek - står i verktygets inställningar. De ska fram innan första punkten sätts, inte efteråt
     i egenskaperna på något som redan är ritat. Därför följer panelen med dit när ett ritverktyg armeras. */
  const pickTool = useCallback((id: ToolId) => {
    setTool(id); setDraft([]); setMod(null);
    if (id !== "valj") { setSel([]); setPanel("egenskaper"); lastCmd.current = { kind: "tool", id }; const t = TOOLS.find((x) => x.id === id); if (t) say(`${t.label.toUpperCase()}: ${t.hint}`); }
  }, [say]);

  const pastN = useRef(0);
  useEffect(() => {
    const n = hist.past.length;
    if (n > pastN.current) { const t = hist.past[n - 1] as any; if (t?.label) say(t.label); }
    pastN.current = n;
  }, [hist, say]);
  useEffect(() => { if (err) say(err); }, [err, say]);

  const undo = useCallback(() => { const r = undoTx(doc, hist); if (r.tx) { setDoc(r.doc); setHist(r.hist); dirty.current = true; setDraft([]); } }, [doc, hist]);
  const redo = useCallback(() => { const r = redoTx(doc, hist); if (r.tx) { setDoc(r.doc); setHist(r.hist); dirty.current = true; setDraft([]); } }, [doc, hist]);

  useEffect(() => {
    if (!meta || !dirty.current) return;
    const t = setTimeout(async () => {
      // En sparning i taget. Två som går samtidigt bygger på samma revision, och den andra blev en falsk
      // krock ("sparat av någon annan") - på en stor ritning, där sparningen tar en stund, varje gång.
      if (inFlight.current) return;            // ändringen ligger kvar som osparad; körs när den förra är klar
      dirty.current = false;
      const problems = validate(doc);
      if (problems.length) { setErr(`Sparas inte: ${problems[0].message}${problems.length > 1 ? ` (+${problems.length - 1})` : ""}`); return; }
      setSaving("sparar"); setErr("");
      inFlight.current = true;
      try {
        const label = hist.past.length ? hist.past[hist.past.length - 1].label : undefined;
        const s = await api.cadSave(sheetId, { content: { ...doc, revision: savedRevision.current }, label, base_revision: savedRevision.current });
        savedRevision.current = s.content?.revision ?? savedRevision.current;
        setDoc((d) => ({ ...d, revision: savedRevision.current }));
        setMeta(s); setSaving("sparat"); setTimeout(() => setSaving(""), 1400);
      } catch (e: any) {
        if (/409/.test(e.message)) { setSaving("krock"); setErr("Bladet har sparats av någon annan. Ladda om för att fortsätta på den senaste versionen."); }
        else { setErr(e.message); setSaving(""); }
      } finally {
        inFlight.current = false;
        if (dirty.current) setSaveTick((n) => n + 1);
      }
    }, 900);
    return () => clearTimeout(t);
  }, [doc, meta, sheetId, hist, saveTick]);

  const loadRevisions = useCallback(() => { api.cadRevisions(sheetId).then((r: any) => setRevisions(r.rows)).catch(() => { /* valfritt */ }); }, [sheetId]);
  useEffect(() => { if (panel === "revisioner") loadRevisions(); }, [panel, loadRevisions]);

  // ---------------------------------------------------------------- vy

  const fit = useCallback(() => {
    const el = wrap.current; if (!el) return;
    const r = el.getBoundingClientRect();
    // konstruktionslinjer går en kilometer åt båda håll och räknas inte, som i AutoCAD
    const ents = doc.entities.filter((e) => !(e as any).props?.xline);
    let x0 = 0, y0 = 0, x1 = 12000, y1 = 8000;
    if (ents.length) { x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity; for (const e of ents) { const b = bboxOf(doc, e); x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); } }
    if (!isFinite(x0)) { x0 = 0; y0 = 0; x1 = 12000; y1 = 8000; }
    const w = Math.max(1000, x1 - x0), h = Math.max(1000, y1 - y0);
    const s = Math.min((r.width - 80) / w, (r.height - 80) / h);
    setCam({ s, ox: (r.width - w * s) / 2 - x0 * s, oy: (r.height - h * s) / 2 - y0 * s });
  }, [doc]);
  useLayoutEffect(() => { if (meta) fit(); }, [meta?.id, mode]);

  const paint = useCallback(() => {
    const c = canvas.current, el = wrap.current; if (!c || !el) return;
    const r = el.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); c.style.width = `${r.width}px`; c.style.height = `${r.height}px`; }
    const g = c.getContext("2d"); if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pts = hover && draft.length ? [...draft, hover.p] : draft;
    const ghost = draft.length ? ghostOf(tool, pts, ctx) : null;
    // Den stillastående ritningen ritas en gång till en egen bild och återanvänds medan pekaren rör sig; en
    // importerad konsultritning har 50 000 objekt, och att rita om dem vid varje musrörelse gör ritbordet segt.
    // Under panorering och zoom flyttas och skalas den gamla bilden tills man släpper, sedan ritas den skarpt.
    const style = { colour: (e: Entity) => colourOf(doc, e), selected, hover, ghost, cam, scale_ratio: view.scale_ratio ?? 100, showGrid: snaps.grid, ghosts: ghostsOf(proposals), images: images.current, bg: dark ? "#d3d8de" : undefined, gridColour: dark ? "#c3c9d0" : undefined, staticOnly: true };
    const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
    const key = [doc, view, selected, snaps.grid, proposals, imgTick, dark, W, H];
    const c0 = planCache.current;
    const same = !!c0 && c0.key.length === key.length && c0.key.every((v, i) => v === key[i]);
    const camSame = !!c0 && c0.cam.s === cam.s && c0.cam.ox === cam.ox && c0.cam.oy === cam.oy;
    const moving = !!drag.current && drag.current.kind === "pan" || Date.now() - wheelAt.current < 160;
    if (c0 && same && !camSame && moving) {
      const k = cam.s / c0.cam.s;
      g.fillStyle = dark ? "#d3d8de" : "#fbfbfa"; g.fillRect(0, 0, r.width, r.height);
      g.drawImage(c0.canvas, cam.ox - c0.cam.ox * k, cam.oy - c0.cam.oy * k, r.width * k, r.height * k);
      clearTimeout(settle.current); settle.current = window.setTimeout(() => setCam((v) => ({ ...v })), 180);
    } else {
      if (!c0 || !same || !camSame) {
        const off = c0?.canvas ?? document.createElement("canvas");
        if (off.width !== W || off.height !== H) { off.width = W; off.height = H; }
        const og = off.getContext("2d")!; og.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawPlan(og, doc, view, style, [r.width, r.height]);
        planCache.current = { canvas: off, key, cam: { ...cam } };
      }
      g.drawImage(planCache.current!.canvas, 0, 0, r.width, r.height);
    }
    drawOverlay(g, doc, style);
    void imgTick;
    // kalibreringens punkter
    if (calib) { g.fillStyle = "#e8590c"; for (const q of calib.pts) { const P = toScreen(cam, q); g.beginPath(); g.arc(P[0], P[1], 5, 0, Math.PI * 2); g.fill(); } g.font = "12px system-ui, sans-serif"; g.fillText(calib.pts.length ? "klicka den andra punkten" : "kalibrera: klicka en punkt med känt avstånd till en annan", 12, 20); }
    // snittlinjen
    if (sectionLine) { const A = toScreen(cam, sectionLine[0]), B = toScreen(cam, sectionLine[1]); g.strokeStyle = "#e8590c"; g.setLineDash([10, 5]); g.lineWidth = 2; g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); g.stroke(); g.setLineDash([]); g.font = "12px ui-monospace"; g.fillStyle = "#e8590c"; g.fillText("A", A[0] - 14, A[1] - 6); g.fillText("A", B[0] + 6, B[1] - 6); }
    // ändringskommandot: det valda där det skulle hamna, streckat, och mätkedjan
    if (mod) {
      const m = modMap(mod, hover?.p ?? null);
      g.save(); g.setLineDash([6, 4]); g.strokeStyle = "#e8590c"; g.lineWidth = 1.5;
      if (m) for (const e of doc.entities) if (mod.ids.includes(e.id)) for (const [a, b] of segmentsOf(doc, transformed(e, m))) { const A = toScreen(cam, a), B = toScreen(cam, b); g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); g.stroke(); }
      if (mod.cmd === "strack" && mod.pts.length === 1 && hover) { const A = toScreen(cam, mod.pts[0]), B = toScreen(cam, hover.p); g.strokeStyle = "#2f9e44"; g.strokeRect(Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.abs(B[0] - A[0]), Math.abs(B[1] - A[1])); g.strokeStyle = "#e8590c"; }
      const last = mod.pts[mod.pts.length - 1];
      const chain = mod.cmd === "mat" || mod.cmd === "area" ? [...mod.pts, ...(hover ? [hover.p] : [])] : mod.cmd === "spegla" && mod.pts[0] && hover ? [mod.pts[0], hover.p]
        : (mod.cmd === "strack" || mod.cmd === "rikta") && last && hover && mod.pts.length !== 1 ? [last, hover.p]
        : mod.pts[0] && hover && !["forskjut", "strack", "avrunda", "fasa", "matcha", "dela", "intervall", "infoga"].includes(mod.cmd) ? [mod.pts[0], hover.p] : [];
      if (chain.length >= 2) { g.beginPath(); chain.forEach((q, i) => { const Q = toScreen(cam, q); if (i) g.lineTo(Q[0], Q[1]); else g.moveTo(Q[0], Q[1]); }); g.stroke(); }
      g.setLineDash([]); g.fillStyle = "#e8590c"; for (const q of mod.pts) { const Q = toScreen(cam, q); g.beginPath(); g.arc(Q[0], Q[1], 4, 0, Math.PI * 2); g.fill(); }
      g.restore();
    }
    // markeringsrutan och måttet som ritas
    const d = drag.current;
    // Fönster (dra åt höger, heldragen blå) tar det som ligger helt inuti; kryss (dra åt vänster, streckad grön)
    // tar allt som rutan nuddar. Samma konvention som i AutoCAD och Revit.
    if (d?.kind === "box" && d.box) {
      const A = toScreen(cam, d.box[0]), B = toScreen(cam, d.box[1]); const cross = B[0] < A[0];
      g.strokeStyle = cross ? "#2f9e44" : "#1f6feb"; g.setLineDash(cross ? [6, 4] : []); g.lineWidth = 1;
      g.strokeRect(Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.abs(B[0] - A[0]), Math.abs(B[1] - A[1]));
      g.fillStyle = cross ? "rgba(47,158,68,0.10)" : "rgba(31,111,235,0.08)"; g.fillRect(Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.abs(B[0] - A[0]), Math.abs(B[1] - A[1])); g.setLineDash([]);
    }
    if (pts.length >= 2) { const a = pts[pts.length - 2], b = pts[pts.length - 1]; const B = toScreen(cam, b); const L = Math.hypot(b[0] - a[0], b[1] - a[1]); const ang = cadAngle(a, b); g.fillStyle = "#0b7285"; g.font = "12px ui-monospace, monospace"; g.fillText(`${typed ? typed + " mm" : fmtMm(L)}  ${typedAngle !== null ? typedAngle + "°" : ang.toFixed(1) + "°"}`, B[0] + 12, B[1] - 10); }
    // XY-ikonen i nedre vänstra hörnet, som AutoCADs UCS-ikon: åt vilket håll x och y växer
    { const ox = 22, oy = r.height - 160; g.save(); g.strokeStyle = "#e03131"; g.fillStyle = "#e03131"; g.lineWidth = 1.5; g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox + 34, oy); g.stroke(); g.beginPath(); g.moveTo(ox + 38, oy); g.lineTo(ox + 31, oy - 3.5); g.lineTo(ox + 31, oy + 3.5); g.fill();
      g.strokeStyle = "#2f9e44"; g.fillStyle = "#2f9e44"; g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox, oy - 34); g.stroke(); g.beginPath(); g.moveTo(ox, oy - 38); g.lineTo(ox - 3.5, oy - 31); g.lineTo(ox + 3.5, oy - 31); g.fill();
      g.font = "600 10px ui-monospace, monospace"; g.fillStyle = "#e03131"; g.fillText("X", ox + 40, oy + 4); g.fillStyle = "#2f9e44"; g.fillText("Y", ox - 3, oy - 42); g.restore(); }
    // hårkorset över hela ritytan, med plockrutan när man väljer, som i ett riktigt CAD-program
    const cp = cursorPx.current;
    if (cp && !drag.current) {
      const W = r.width, H = r.height; const picking = (tool === "valj" && !mod) || !!mod?.picking;
      g.save(); g.strokeStyle = "rgba(33,37,41,0.55)"; g.lineWidth = 1; g.beginPath();
      const x = Math.round(cp[0]) + 0.5, y = Math.round(cp[1]) + 0.5;
      g.moveTo(0, y); g.lineTo(picking ? x - 6 : x - 2, y); g.moveTo(picking ? x + 6 : x + 2, y); g.lineTo(W, y);
      g.moveTo(x, 0); g.lineTo(x, picking ? y - 6 : y - 2); g.moveTo(x, picking ? y + 6 : y + 2); g.lineTo(x, H); g.stroke();
      if (picking) { g.strokeStyle = "rgba(33,37,41,0.9)"; g.strokeRect(x - 5, y - 5, 10, 10); }
      g.restore();
    }
  }, [doc, view, selected, hover, draft, tool, ctx, cam, snaps.grid, sectionLine, typed, typedAngle, proposals, calib, imgTick, mod, dark]);
  useEffect(() => { paint(); }, [paint]);
  useEffect(() => { const on = () => paint(); window.addEventListener("resize", on); return () => window.removeEventListener("resize", on); }, [paint]);

  // ---------------------------------------------------------------- pekaren

  const snapAt = useCallback((x: number, y: number): Snap => {
    const raw = toWorld(cam, x, y);
    const ref = draft.length ? draft[draft.length - 1] : mod?.pts.length ? mod.pts[mod.pts.length - 1] : null;
    const s = snapPoint(doc, view, raw, snaps, tol, ref);
    if (s.kind === "fri" && ref && ortho) return { p: constrain(ref, raw, ortho), kind: "fri" };
    return s;
  }, [cam, draft, doc, view, snaps, tol, ortho, mod]);

  const finish = useCallback((pts: Pt[], closed = false) => {
    const wallHit = needed(tool) === "wall" && pts[0] ? wallAt(doc, view, pts[0], Math.max(tol, 300)) : null;
    const e = build(tool, pts, ctx, closed, wallHit);
    if (!e) { if (needed(tool) === "wall") setErr("Klicka på en vägg."); setDraft([]); return; }
    if (tool === "natlinje") {
      apply(new Tx("Nätlinje").add("grids", { id: uid(), label: defaults.grid.label, p: [pts[0], pts[1]] }));
      setDefaults((d) => ({ ...d, grid: { label: nextLabel(d.grid.label) } }));
    } else {
      apply(new Tx(`${TOOLS.find((t) => t.id === tool)?.label ?? "Objekt"}`).add("entities", e));
      setSel([e.id]);
    }
    // Ett objekt i taget. Väggen fortsatte förut där den slutade, så att nästa vägg började av sig själv - men
    // då tog ritandet aldrig slut, och den som satt en vägg fick en till på köpet som måste avbrytas. Satt start
    // och slut är väggen färdig, och nästa klick börjar en ny. Fångsten sätter ändå nästa vägg på den förras
    // ände, så kedjan går att rita lika fort - skillnaden är att den slutar när man slutar.
    setDraft([]);
    setTyped(""); setTypedAngle(null); setErr("");
  }, [tool, doc, view, tol, ctx, apply, defaults.grid.label]);

  /** Avsluta det som ritas: sluter ytan om verktyget ritar en yta, annars bara avslutar linjen. */
  const closeDraft = useCallback(() => {
    if (draft.length >= 2) finish(draft, AREA_TOOLS.has(tool) && draft.length >= 3);
    else setDraft([]);
  }, [draft, finish, tool]);

  const cancelDraft = useCallback(() => { setDraft([]); setTyped(""); setTypedAngle(null); setErr(""); }, []);

  const onDown = (ev: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    (ev.target as Element).setPointerCapture?.(ev.pointerId);
    if (ev.button === 1) {
      // dubbelklick med mittenknappen: zooma allt, som i AutoCAD
      if (Date.now() - midAt.current < 350) { midAt.current = 0; fit(); return; }
      midAt.current = Date.now();
    }
    if (ev.button === 1 || ev.altKey) { drag.current = { kind: "pan", from: toWorld(cam, x, y), screen: [x, y] }; return; }
    if (ev.button !== 0) return;          // högerklick tas av onContextMenu, som avslutar eller avbryter
    if (mod?.picking) {
      // kommandot väntar på objekt: klick väljer och väljer bort, en ruta lägger till, Enter bekräftar
      const q = toWorld(cam, x, y);
      const hit = [...doc.entities].reverse().find((e) => doc.layers.find((l) => l.id === e.layer)?.locked !== true && visibleFor(doc, view, e) && hits(doc, e, q, tol));
      if (hit) setMod((m) => (m ? { ...m, ids: m.ids.includes(hit.id) ? m.ids.filter((i) => i !== hit.id) : [...m.ids, hit.id] } : m));
      else drag.current = { kind: "box", from: q, screen: [x, y], box: [q, q] };
      return;
    }
    if (mod) { modClick(snapAt(x, y).p); return; }
    if (calib) {
      // två punkter i underlaget och ett känt avstånd: skalan följer, och underlaget är uppmätt
      const q = toWorld(cam, x, y);
      const pts = [...calib.pts, q];
      if (pts.length < 2) { setCalib({ ...calib, pts }); return; }
      const u = doc.entities.find((e) => e.id === calib.id);
      const raw = window.prompt("Avståndet mellan punkterna i millimeter", "");
      setCalib(null);
      const known = Number((raw ?? "").replace(",", "."));
      if (!u || u.type !== "underlay" || !isFinite(known) || known <= 0) return;
      const measured = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
      if (measured <= 0) return;
      const k = (u.mm_per_px ?? 1) * (known / measured);
      apply(new Tx("Kalibrera underlag").update("entities", u, { ...u, mm_per_px: k, scale_state: "CALIBRATED", version: u.version + 1 }));
      return;
    }
    const s = snapAt(x, y);
    if (tool === "valj") {
      const grip = sel.flatMap((eid) => { const e = doc.entities.find((q) => q.id === eid); return e ? gripsOf(e).map((gp, i) => ({ id: eid, i, d: Math.hypot(gp[0] - s.p[0], gp[1] - s.p[1]) })) : []; }).sort((a, b) => a.d - b.d)[0];
      if (grip && grip.d <= tol) { drag.current = { kind: "grip", from: s.p, screen: [x, y], grip: { id: grip.id, i: grip.i }, before: doc.entities.filter((e) => e.id === grip.id) }; return; }
      const near = entitiesNear(doc, s.p, tol); const order = new Map(doc.entities.map((e, i) => [e.id, i]));
      const hit = near.filter((e) => { const l = doc.layers.find((k) => k.id === e.layer); return l?.locked !== true && hits(doc, e, s.p, tol) && visibleFor(doc, view, e); }).sort((a, b) => (order.get(b.id) ?? 0) - (order.get(a.id) ?? 0))[0];
      if (hit) {
        const next = ev.shiftKey ? (sel.includes(hit.id) ? sel.filter((i) => i !== hit.id) : [...sel, hit.id]) : (sel.includes(hit.id) ? sel : [hit.id]);
        setSel(next);
        drag.current = { kind: "move", from: s.p, screen: [x, y], ids: next, before: doc.entities.filter((e) => next.includes(e.id)) };
      } else { if (!ev.shiftKey) setSel([]); drag.current = { kind: "box", from: s.p, screen: [x, y], box: [s.p, s.p] }; }
      return;
    }
    addPoint(s.p);
  };

  /** En punkt till det som ritas, från ett klick eller från kommandoraden. */
  const addPoint = (p: Pt) => {
    if (mod) { if (!mod.picking) modClick(p); return; }
    if (tool === "valj") return;
    const n = needed(tool);
    const pts = [...draft, p];
    if (n === "one" || n === "wall") return finish(pts);
    if (typeof n === "number" && pts.length >= n) return finish(pts);
    setDraft(pts);
  };

  const onMove = (ev: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    cursorPx.current = [x, y];
    const d = drag.current;
    if (d) {
      const w = toWorld(cam, x, y);
      if (d.kind === "pan") { setCam((v) => ({ ...v, ox: v.ox + (x - d.screen[0]), oy: v.oy + (y - d.screen[1]) })); d.screen = [x, y]; }
      else if (d.kind === "box") { d.box = [d.from, w]; paint(); }
      else if (d.kind === "move" && d.ids) { const dx = w[0] - d.from[0], dy = w[1] - d.from[1]; d.from = w; setDoc((cur) => ({ ...cur, entities: cur.entities.map((e) => (d.ids!.includes(e.id) ? moved(e, dx, dy) : e)) })); }
      else if (d.kind === "grip" && d.grip) { const s = snapAt(x, y); setDoc((cur) => ({ ...cur, entities: cur.entities.map((e) => (e.id === d.grip!.id ? gripped(e, d.grip!.i, s.p) : e)) })); }
      return;
    }
    setHover(snapAt(x, y));
  };

  const onUp = () => {
    const d = drag.current; drag.current = null;
    if (!d) return;
    if (d.kind === "box" && d.box) {
      const [a, b] = d.box; const box: [number, number, number, number] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      const cross = toScreen(cam, b)[0] < toScreen(cam, a)[0];
      const inside = doc.entities.filter((e) => {
        if (!visibleFor(doc, view, e) || doc.layers.find((l) => l.id === e.layer)?.locked === true) return false;
        const bb = bboxOf(doc, e);
        if (bb[0] >= box[0] && bb[1] >= box[1] && bb[2] <= box[2] && bb[3] <= box[3]) return true;
        if (!cross || bb[2] < box[0] || bb[0] > box[2] || bb[3] < box[1] || bb[1] > box[3]) return false;
        const segs = segmentsOf(doc, e);
        return !segs.length || segs.some(([p, q]) => segInRect(p, q, box));
      }).map((e) => e.id);
      if (inside.length) {
        if (mod?.picking) setMod((m) => (m ? { ...m, ids: Array.from(new Set([...m.ids, ...inside])) } : m));
        else setSel((s) => Array.from(new Set([...s, ...inside])));
      }
      paint();
    }
    if ((d.kind === "move" || d.kind === "grip") && d.before) {
      // den direkta flytten skrev i dokumentet medan man drog; nu blir den en transaktion som går att ångra
      const tx = new Tx(d.kind === "move" ? "Flytta" : "Ändra form");
      for (const b of d.before) { const after = doc.entities.find((e) => e.id === b.id); if (after && JSON.stringify(after) !== JSON.stringify(b)) tx.update("entities", b, after); }
      if (!tx.empty) { const r = commit({ ...doc, entities: doc.entities.map((e) => d.before!.find((b) => b.id === e.id) ?? e) }, hist, tx.build()); setDoc(r.doc); setHist(r.hist); dirty.current = true; }
    }
  };

  const onWheel = (ev: React.WheelEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    wheelAt.current = Date.now();
    const k = Math.exp(-(ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY) * 0.0016);
    setCam((v) => { const s = Math.min(4, Math.max(0.0005, v.s * k)); return { s, ox: x - (x - v.ox) * (s / v.s), oy: y - (y - v.oy) * (s / v.s) }; });
  };

  /** Exakt inmatning: ett tal är en längd i millimeter från förra punkten, Tab lägger till en vinkel. */
  const applyTyped = useCallback(() => {
    const from = draft[draft.length - 1]; if (!from) return;
    const len = parseFloat(typed); if (!isFinite(len) || len <= 0) return;
    const base = hover?.p ?? from;
    let ang = typedAngle !== null && typedAngle !== "" ? -(parseFloat(typedAngle) * Math.PI) / 180 : Math.atan2(base[1] - from[1], base[0] - from[0]);
    if (!isFinite(ang)) ang = 0;
    const p: Pt = [from[0] + len * Math.cos(ang), from[1] + len * Math.sin(ang)];
    const pts = [...draft, p];
    const n = needed(tool);
    setTyped(""); setTypedAngle(null);
    if (typeof n === "number" && pts.length >= n) finish(pts); else setDraft(pts);
  }, [draft, typed, typedAngle, hover, tool, finish]);

  // ---------------------------------------------------------------- ändringskommandon

  /** Avbildningen kommandot gör med pekaren vid `at`: det som förhandsvisas och det som sker vid klick. */
  function modMap(m: { cmd: ModCmd; pts: Pt[] }, at: Pt | null): Map2 | null {
    const b = m.pts[0];
    if (!b || !at) return null;
    if (m.cmd === "flytta" || m.cmd === "kopiera") return translation(at[0] - b[0], at[1] - b[1]);
    if (m.cmd === "rotera") return rotation(b, Math.atan2(at[1] - b[1], at[0] - b[0]));
    if (m.cmd === "spegla") return Math.hypot(at[0] - b[0], at[1] - b[1]) > 1e-6 ? mirroring(b, at) : null;
    if (m.cmd === "rikta") {
      if (m.pts.length === 1) return translation(at[0] - b[0], at[1] - b[1]);
      if (m.pts.length === 2) return translation(m.pts[1][0] - b[0], m.pts[1][1] - b[1]);
      return alignMap(b, m.pts[1], m.pts[2], at);
    }
    return null;
  }

  const endMod = useCallback(() => { setMod(null); setTyped(""); setErr(""); }, []);

  const startCmd = useCallback((cmd: ModCmd) => {
    const spec = COMMANDS.find((c) => c.id === cmd)!;
    setDraft([]); setTool("valj"); setTyped(""); setErr("");
    lastCmd.current = { kind: "mod", id: cmd };
    say(`${spec.label.toUpperCase()}: ${spec.hint}`);
    // Inget valt: kommandot frågar efter objekten, som i AutoCAD ("Välj objekt:"), i stället för att vägra.
    if (cmd === "area" && sel.length) {
      const got = doc.entities.filter((e) => sel.includes(e.id)).map(areaOf).filter((a): a is NonNullable<typeof a> => !!a);
      if (got.length) { const A = got.reduce((s, a) => s + a.area, 0), P = got.reduce((s, a) => s + a.perimeter, 0); say(trf("AREA: {0} m² · omkrets {1} m ({2} objekt)", (A / 1e6).toLocaleString(locale(), { maximumFractionDigits: 3 }), (P / 1000).toLocaleString(locale(), { maximumFractionDigits: 3 }), got.length)); return; }
    }
    if (spec.needsSelection && !sel.length) { setMod({ cmd, ids: [], pts: [], picking: true }); return; }
    if (cmd === "foga") {
      const { made, used } = joined(doc.entities.filter((e) => sel.includes(e.id)));
      if (!made.length) { setErr(tr("Inget att foga: ändarna måste mötas, och rör måste ha samma dimension och system.")); return; }
      const tx = new Tx(`Foga ${used.length} objekt`); for (const e of doc.entities) if (used.includes(e.id)) tx.remove("entities", e); for (const e of made) tx.add("entities", e);
      apply(tx); setSel(made.map((e) => e.id)); say(trf("{0} objekt fogade till {1}.", used.length, made.length)); return;
    }
    if (cmd === "explodera") {
      const tx = new Tx("Explodera"); const made: Entity[] = []; let n = 0;
      for (const e of doc.entities) if (sel.includes(e.id)) { const out = exploded(doc, e); if (out) { n++; tx.remove("entities", e); for (const o of out) { tx.add("entities", o); made.push(o); } } }
      if (!n) { setErr(tr("De valda objekten går inte att explodera (polylinjer, rektanglar, block och skrafferingar går).")); return; }
      apply(tx); setSel(made.map((e) => e.id)); say(trf("{0} objekt exploderade till {1}.", n, made.length)); return;
    }
    if (cmd === "lista") {
      for (const e of doc.entities.filter((q) => sel.includes(q.id)).slice(0, 30)) say(trf("LISTA: {0}", listLine(doc, e, num)));
      if (sel.length > 30) say(trf("… och {0} till.", sel.length - 30));
      return;
    }
    if (cmd === "block") {
      const name = window.prompt(tr("Blockets namn"), `Block ${doc.blocks.length + 1}`);
      if (name === null) return;
      setMod({ cmd, ids: sel.slice(), pts: [], target: name }); return;
    }
    if (cmd === "infoga") {
      if (!doc.blocks.length) { setErr(tr("Det finns inga block i ritningen. Skapa ett med BLOCK först.")); return; }
      const names = doc.blocks.map((b, i) => `${i + 1}. ${b.name}`).join("\n");
      const raw = window.prompt(`${tr("Vilket block? Skriv numret eller namnet.")}\n${names}`, "1");
      if (!raw) return;
      const k = Number(raw), def = isFinite(k) && doc.blocks[k - 1] ? doc.blocks[k - 1] : doc.blocks.find((b) => b.name.toLowerCase() === raw.trim().toLowerCase());
      if (!def) { setErr(trf("Inget block heter {0}.", raw)); return; }
      setMod({ cmd, ids: [], pts: [], target: def.id }); return;
    }
    if (cmd === "monster") {
      const raw = window.prompt("Mönster: kolumner, rader, avstånd i x och avstånd i y (mm), t.ex. 4, 1, 1200, 0", "3, 1, 1000, 0");
      const [c, r, dx, dy] = (raw ?? "").split(/[;, ]+/).map((v) => Number(v.replace(",", ".")));
      if (!raw || ![c, r, dx, dy].every((v) => isFinite(v)) || c < 1 || r < 1 || c * r > 2000) return;
      const made = arrayed(doc, sel, Math.round(c), Math.round(r), dx, dy);
      const tx = new Tx(`Mönster ${Math.round(c)}×${Math.round(r)}`); for (const e of made) tx.add("entities", e); apply(tx);
      return;
    }
    setMod({ cmd, ids: spec.needsSelection ? sel.slice() : [], pts: [] });
  }, [sel, doc, apply, say, setErr]);

  /** Objekten är valda: kommandot går vidare till sina punkter. */
  const confirmPick = useCallback(() => {
    if (!mod?.picking) return;
    if (!mod.ids.length) { setMod(null); say("Inga objekt valda, kommandot avbröts."); return; }
    if (["monster", "foga", "explodera", "lista", "block", "area"].includes(mod.cmd)) { const c = mod.cmd; setSel(mod.ids); setMod(null); setTimeout(() => startCmdRef.current?.(c), 0); return; }
    setSel(mod.ids); setMod({ ...mod, picking: false }); say(`${mod.ids.length} objekt valda.`);
  }, [mod, say]);
  const startCmdRef = useRef<((c: ModCmd) => void) | null>(null);
  useEffect(() => { startCmdRef.current = startCmd; }, [startCmd]);

  /** Ett tal skrivet under ett kommando: avstånd, vinkel, skalfaktor eller förskjutning. */
  const modNumber = useCallback((n: number) => {
    if (!mod || !isFinite(n)) return;
    const b = mod.pts[0];
    const run = (m: Map2, label: string, copy: boolean) => {
      const tx = new Tx(label);
      if (copy) { const made = copies(doc, mod.ids, m); for (const e of made) tx.add("entities", e); apply(tx); setSel(made.map((e) => e.id)); }
      else { for (const e of doc.entities) if (mod.ids.includes(e.id)) tx.update("entities", e, transformed(e, m)); apply(tx); }
    };
    if (mod.cmd === "forskjut") { if (n > 0) { offsetDist.current = n; setErr(`Förskjut ${n} mm: klicka objektet.`); } return; }
    if (mod.cmd === "avrunda") { if (n >= 0) { filletR.current = n; setErr(trf("Radie {0} mm: klicka den första linjen.", n)); } return; }
    if (mod.cmd === "fasa") { if (n >= 0) { chamferD.current = n; setErr(trf("Fasavstånd {0} mm: klicka den första linjen.", n)); } return; }
    if (mod.cmd === "langd") { if (n !== 0) { lenDelta.current = n; setErr(trf("Ändra längd {0} mm: klicka nära änden.", n)); } return; }
    if (mod.cmd === "dela" || mod.cmd === "intervall") {
      const e = doc.entities.find((q) => q.id === mod.target);
      const path = e ? pathOf(e) : null;
      if (!e || !path) { setErr(tr("Klicka objektet först.")); return; }
      const pts = mod.cmd === "dela" ? divisionPoints(path.p, path.closed, Math.round(n)) : intervalPoints(path.p, path.closed, n);
      if (!pts.length) { setErr(mod.cmd === "dela" ? tr("Minst 2 delar.") : tr("Avståndet är längre än objektet.")); return; }
      const tx = new Tx(mod.cmd === "dela" ? `Dela i ${Math.round(n)}` : `Mät upp ${n} mm`);
      for (const q of pts) tx.add("entities", pointEntity({ layer: e.layer, discipline: "ALLMAN", level: e.level, phase: "NEW", provenance: "USER_MODELLED", version: 1 } as any, q));
      apply(tx); say(trf("{0} punkter utsatta.", pts.length)); endMod(); return;
    }
    if (!b) { setErr("Klicka baspunkten först."); return; }
    if (mod.cmd === "polar") {
      const k = Math.round(n); if (k < 2 || k > 2000) { setErr(tr("Antalet ska vara mellan 2 och 2000.")); return; }
      const made = polarArrayed(doc, mod.ids, b, k);
      const tx = new Tx(`Polärt mönster ${k}`); for (const e of made) tx.add("entities", e); apply(tx); endMod(); return;
    }
    if (mod.cmd === "strack" && mod.pts.length >= 3) {
      const at = hover?.p ?? [mod.pts[2][0] + 1, mod.pts[2][1]]; const a = Math.atan2(at[1] - mod.pts[2][1], at[0] - mod.pts[2][0]);
      runStretch(n * Math.cos(a), n * Math.sin(a)); return;
    }
    if (mod.cmd === "rotera") { run(rotation(b, (n * Math.PI) / 180), `Rotera ${n}°`, false); endMod(); return; }
    if (mod.cmd === "skala") { if (n > 0) run(scaling(b, n), `Skala ${n}`, false); endMod(); return; }
    if (mod.cmd === "flytta" || mod.cmd === "kopiera") {
      // ett avstånd längs pekarens riktning från baspunkten, som när en vägg ritas med ett skrivet mått
      const at = hover?.p ?? [b[0] + 1, b[1]];
      const a = Math.atan2(at[1] - b[1], at[0] - b[0]);
      run(translation(n * Math.cos(a), n * Math.sin(a)), mod.cmd === "flytta" ? "Flytta" : "Kopiera", mod.cmd === "kopiera");
      if (mod.cmd === "flytta") endMod();
    }
  }, [mod, doc, apply, hover, endMod, say]);

  /** SträCK: det som ligger i rutan (de två första punkterna) flyttas dx, dy. */
  const runStretch = useCallback((dx: number, dy: number) => {
    if (!mod || mod.pts.length < 2) return;
    const [a, b] = mod.pts; const r: [number, number, number, number] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    const tx = new Tx("Sträck"); let n = 0;
    for (const e of doc.entities) {
      if (!visibleFor(doc, view, e) || doc.layers.find((l) => l.id === e.layer)?.locked) continue;
      const out = stretched(e, r, dx, dy); if (out) { tx.update("entities", e, out); n++; }
    }
    if (!n) { setErr(tr("Ingenting låg i rutan.")); endMod(); return; }
    apply(tx); say(trf("{0} objekt sträckta.", n)); endMod();
  }, [mod, doc, view, apply, endMod, say]);

  /** Ett klick under ett kommando. */
  const modClick = useCallback((p: Pt) => {
    if (!mod) return;
    const pickAt = (q: Pt) => [...doc.entities].reverse().find((e) => doc.layers.find((l) => l.id === e.layer)?.locked !== true && visibleFor(doc, view, e) && hits(doc, e, q, tol));
    const vis = (e: Entity) => visibleFor(doc, view, e);
    switch (mod.cmd) {
      case "mat": case "area": setMod({ ...mod, pts: [...mod.pts, p] }); return;
      case "punktid": say(trf("ID: X {0}  Y {1}", Math.round(p[0]), Math.round(-p[1]))); endMod(); return;
      case "strack": {
        if (mod.pts.length < 3) { setMod({ ...mod, pts: [...mod.pts, p] }); if (mod.pts.length === 1) setErr(tr("Klicka baspunkten.")); return; }
        runStretch(p[0] - mod.pts[2][0], p[1] - mod.pts[2][1]); return;
      }
      case "avrunda": case "fasa": {
        const e = pickAt(p); if (!e) return;
        if (!isTwoPoint(e)) { setErr(tr("Avrunda och fasa fungerar på raka objekt: linjer, väggar och balkar.")); return; }
        if (!mod.target) { setMod({ ...mod, target: e.id, pts: [p] }); setErr(tr("Klicka den andra linjen.")); return; }
        const first = doc.entities.find((q) => q.id === mod.target);
        if (!first || first.id === e.id) return;
        const out = mod.cmd === "avrunda" ? fillet(first, e, mod.pts[0], p, filletR.current) : chamfer(first, e, mod.pts[0], p, chamferD.current);
        if (!out) { setErr(mod.cmd === "avrunda" ? tr("Linjerna är parallella, eller radien får inte plats.") : tr("Linjerna är parallella, eller avståndet får inte plats.")); setMod({ ...mod, target: undefined, pts: [] }); return; }
        const tx = new Tx(mod.cmd === "avrunda" ? `Avrunda r ${filletR.current}` : `Fasa ${chamferD.current}`).update("entities", first, out.a).update("entities", e, out.b);
        if (out.extra) tx.add("entities", out.extra);
        apply(tx); setErr(""); setMod({ ...mod, target: undefined, pts: [] }); return;
      }
      case "bryt": {
        if (!mod.target) { const e = pickAt(p); if (!e) return; setMod({ ...mod, target: e.id, pts: [p] }); setErr(tr("Klicka där brytningen slutar (samma punkt delar objektet).")); return; }
        const e = doc.entities.find((q) => q.id === mod.target); if (!e) { endMod(); return; }
        const out = broken(e, mod.pts[0], p);
        if (!out) { setErr(tr("Det objektet går inte att bryta.")); endMod(); return; }
        const tx = new Tx("Bryt").remove("entities", e); for (const o of out) tx.add("entities", o); apply(tx); endMod(); return;
      }
      case "langd": {
        const e = pickAt(p); if (!e) return;
        const out = lengthened(e, p, lenDelta.current);
        if (!out) { setErr(tr("Det objektet går inte att ändra längd på, eller det skulle bli för kort.")); return; }
        apply(new Tx(`Ändra längd ${lenDelta.current} mm`).update("entities", e, out)); setErr(""); return;
      }
      case "rikta": {
        const pts = [...mod.pts, p];
        if (pts.length < 4) { setMod({ ...mod, pts }); return; }
        const m = alignMap(pts[0], pts[1], pts[2], pts[3]);
        const tx = new Tx("Rikta in"); for (const e of doc.entities) if (mod.ids.includes(e.id)) tx.update("entities", e, transformed(e, m)); apply(tx); endMod(); return;
      }
      case "matcha": {
        const e = pickAt(p); if (!e) return;
        if (!mod.target) { setMod({ ...mod, target: e.id }); setErr(tr("Klicka objekten som ska få egenskaperna. Enter slutar.")); return; }
        const src = doc.entities.find((q) => q.id === mod.target); if (!src || src.id === e.id) return;
        apply(new Tx("Matcha egenskaper").update("entities", e, matched(src, e))); return;
      }
      case "polar": if (!mod.pts.length) { setMod({ ...mod, pts: [p] }); setErr(tr("Skriv antalet exemplar och Enter.")); } return;
      case "dela": case "intervall": {
        const e = pickAt(p); if (!e) return;
        if (!pathOf(e)) { setErr(tr("Det objektet har ingen bana att dela.")); return; }
        setMod({ ...mod, target: e.id }); setErr(mod.cmd === "dela" ? tr("Skriv antalet delar och Enter.") : tr("Skriv avståndet i mm och Enter.")); return;
      }
      case "block": {
        const made = makeBlock(doc, mod.ids, mod.target ?? "", p);
        if (!made) { setErr(tr("Inga objekt att göra block av.")); endMod(); return; }
        const tx = new Tx(`Skapa block ${made.def.name}`).add("blocks", made.def); for (const e of made.removed) tx.remove("entities", e); tx.add("entities", made.ref);
        apply(tx); setSel([made.ref.id]); say(trf("Blocket {0} skapat av {1} objekt.", made.def.name, made.removed.length)); endMod(); return;
      }
      case "infoga": {
        const def = doc.blocks.find((b) => b.id === mod.target); if (!def) { endMod(); return; }
        const e = insertBlock(def, p, { layer: layerFor, discipline, level } as any);
        apply(new Tx(`Infoga ${def.name}`).add("entities", e)); return;
      }
      case "trimma": {
        const e = pickAt(p); if (!e) return;
        const out = trim(doc, e, p, vis);
        if (!out) { setErr("Inget korsar objektet där: det finns inget att kapa mot."); return; }
        const tx = new Tx("Trimma").remove("entities", e);
        for (const o of out) tx.add("entities", o);
        apply(tx); setErr(""); return;
      }
      case "forlang": {
        const e = pickAt(p); if (!e) return;
        const out = extend(doc, e, p, vis);
        if (!out) { setErr("Ingen linje i änden riktning att förlänga till."); return; }
        apply(new Tx("Förläng").update("entities", e, out)); setErr(""); return;
      }
      case "forskjut": {
        if (!mod.target) { const e = pickAt(p); if (e) { setMod({ ...mod, target: e.id }); setErr("Klicka på den sida förskjutningen ska hamna."); } return; }
        const e = doc.entities.find((q) => q.id === mod.target);
        const o = e ? offsetEntity(e, offsetDist.current, p) : null;
        if (!o) { setErr("Det objektet går inte att förskjuta."); setMod({ ...mod, target: undefined }); return; }
        apply(new Tx(`Förskjut ${offsetDist.current} mm`).add("entities", o));
        setMod({ ...mod, target: undefined }); setErr(""); return;
      }
      default: {
        if (!mod.pts.length) { setMod({ ...mod, pts: [p] }); return; }
        const m = modMap(mod, p); if (!m) return;
        const tx = new Tx(COMMANDS.find((c) => c.id === mod.cmd)!.label);
        if (mod.cmd === "kopiera" || mod.cmd === "spegla") {
          const made = copies(doc, mod.ids, m); for (const e of made) tx.add("entities", e); apply(tx);
          if (mod.cmd === "spegla") { setSel(made.map((e) => e.id)); endMod(); }
          return;                         // kopiera: samma baspunkt, nästa kopia
        }
        if (mod.cmd === "skala") { setErr("Skriv skalfaktorn och Enter."); return; }
        for (const e of doc.entities) if (mod.ids.includes(e.id)) tx.update("entities", e, transformed(e, m));
        apply(tx); endMod();
      }
    }
  }, [mod, doc, view, tol, apply, endMod, say, runStretch, layerFor, discipline, level]);

  /** Klistra in det kopierade där pekaren står: urklippets nedre vänstra hörn hamnar vid pekaren. */
  const paste = useCallback(() => {
    if (!clip.current.length) return;
    const bbs = clip.current.map((e) => bboxOf(doc, e));
    const x0 = Math.min(...bbs.map((b) => b[0])), y0 = Math.min(...bbs.map((b) => b[1]));
    const at = hover?.p ?? [x0 + (snaps.grid || 100), y0 + (snaps.grid || 100)];
    const tmp = { ...doc, entities: [...doc.entities.filter((e) => !clip.current.some((c) => c.id === e.id)), ...clip.current] };
    const made = copies(tmp, clip.current.map((e) => e.id), translation(at[0] - x0, at[1] - y0)).map((e) => ({ ...e, level } as Entity));
    const tx = new Tx(`Klistra in ${made.length} objekt`); for (const e of made) tx.add("entities", e); apply(tx); setSel(made.map((e) => e.id));
  }, [doc, hover, snaps.grid, apply, level]);

  const repeatLast = () => {
    const l = lastCmd.current; if (!l) return false;
    if (l.kind === "tool") pickTool(l.id); else startCmd(l.id);
    return true;
  };
  /** Enter utan tal under ett kommando: AREA visar ytan, de upprepande kommandona slutar. Sant när Enter togs om hand. */
  const enterEndsMod = () => {
    if (!mod || mod.picking) return false;
    if (mod.cmd === "area" && mod.pts.length >= 3) {
      const r = measure([...mod.pts, mod.pts[0]]);
      say(trf("AREA: {0} m² · omkrets {1} m ({2} objekt)", ((r.area ?? 0) / 1e6).toLocaleString(locale(), { maximumFractionDigits: 3 }), (r.length / 1000).toLocaleString(locale(), { maximumFractionDigits: 3 }), 1));
      endMod(); return true;
    }
    if (["kopiera", "mat", "area", "matcha", "infoga", "avrunda", "fasa", "langd", "trimma", "forlang", "forskjut"].includes(mod.cmd)) { endMod(); return true; }
    return false;
  };

  const runCmdline = () => {
    const raw = cmdline.trim(); const low = raw.toLowerCase();
    setCmdline("");
    if (!raw) { if (mod?.picking) confirmPick(); else if (enterEndsMod()) { /* kommandot avslutat */ } else if (draft.length >= 2) closeDraft(); else repeatLast(); return; }
    say(`Kommando: ${raw}`);
    // en punkt: x,y  @dx,dy  @längd<vinkel
    const ref = draft.length ? draft[draft.length - 1] : mod?.pts.length ? mod.pts[mod.pts.length - 1] : null;
    const pt = parsePoint(raw, ref);
    if (pt && (tool !== "valj" || (mod && !mod.picking))) { addPoint(pt); return; }
    const c = commandOf(raw);
    if (c) { startCmd(c); return; }
    // POL 8: polygon med åtta sidor; AV 50 / F 50: avrunda med radien 50; FA 20: fasa 20 mm; LEN -200
    const withNum = low.match(/^([a-zåäö]+)\s+(-?[\d.,]+)$/);
    if (withNum) {
      const n2 = Number(withNum[2].replace(",", "."));
      if (DRAW_ALIASES[withNum[1]] === "polygon" && n2 >= 3) { setDefaults((d) => ({ ...d, polygon: { sides: Math.round(n2) } })); pickTool("polygon"); say(trf("Polygon med {0} sidor.", Math.round(n2))); return; }
      const c2 = commandOf(withNum[1]);
      if (c2 === "avrunda" && n2 >= 0) { filletR.current = n2; startCmd(c2); return; }
      if (c2 === "fasa" && n2 >= 0) { chamferD.current = n2; startCmd(c2); return; }
      if (c2 === "langd" && n2) { lenDelta.current = n2; startCmd(c2); return; }
      if (c2 === "forskjut" && n2 > 0) { offsetDist.current = n2; startCmd(c2); return; }
    }
    const n = parseFloat(raw.replace(",", "."));
    if (mod && isFinite(n) && /^-?[\d.,]+$/.test(raw)) { modNumber(n); return; }
    if (draft.length && isFinite(n) && /^[\d.,]+$/.test(raw) && n > 0) {
      const from = draft[draft.length - 1]; const at = hover?.p ?? [from[0] + 1, from[1]];
      const a = Math.atan2(at[1] - from[1], at[0] - from[0]) || 0; addPoint([from[0] + n * Math.cos(a), from[1] + n * Math.sin(a)]); return;
    }
    if (["z", "ze", "zoom", "za", "zooma", "z e", "zoom e"].includes(low)) { fit(); setFit3d((n) => n + 1); return; }
    if (["u", "undo", "ångra"].includes(low)) { undo(); return; }
    if (["redo", "gör om", "om"].includes(low)) { redo(); return; }
    if (["e", "erase", "radera", "del", "ta bort"].includes(low)) {
      if (!sel.length) { setErr("Välj objekt först, sedan RADERA."); return; }
      const tx = new Tx(`Ta bort ${sel.length} objekt`); for (const e of doc.entities) if (sel.includes(e.id) || ("host" in e && sel.includes((e as any).host))) tx.remove("entities", e); apply(tx); setSel([]); return;
    }
    if (["esc", "avbryt"].includes(low)) { endMod(); cancelDraft(); return; }
    if (["layiso", "isolera"].includes(low)) {
      // bara de valda objektens lager syns; LAYON tar tillbaka resten
      const keep = new Set(doc.entities.filter((e) => sel.includes(e.id)).map((e) => e.layer));
      if (!keep.size) { setErr("Välj objekt på de lager som ska synas, sedan LAYISO."); return; }
      const tx = new Tx(`Isolera ${keep.size} lager`); for (const l of doc.layers) if (!keep.has(l.id) && l.visible) tx.update("layers", l, { ...l, visible: false }); apply(tx); return;
    }
    if (["layon", "alla lager"].includes(low)) { const tx = new Tx("Visa alla lager"); for (const l of doc.layers) if (!l.visible) tx.update("layers", l, { ...l, visible: true }); apply(tx); return; }
    if (["grid", "rutnät", "f7"].includes(low)) { toggleGrid(); return; }
    if (["ortho", "f8"].includes(low)) { setOrtho((o) => (o === 90 ? 0 : 90)); return; }
    const tid = DRAW_ALIASES[low];
    if (tid) {
      if (!tools.some((t) => t.id === tid)) { const t = TOOLS.find((x) => x.id === tid)!; const dsc = t.disciplines === "all" ? null : t.disciplines[0]; if (dsc) setDiscipline(dsc); }
      pickTool(tid); return;
    }
    setErr(`Okänt kommando: ${raw}. Prova L, PL, REC, C, A, EL, POL, SPL, PO, XL, T, DIM, H, FL, KO, RO, SP, SK, FÖ, TR, S, F, CHA, BR, J, X, LEN, AL, MA, DIV, ME, LI, ID, AA, B, I, ZE eller U.`);
  };
  const toggleGrid = () => setSnaps((s) => { if (s.grid) gridSize.current = s.grid; return { ...s, grid: s.grid ? 0 : gridSize.current || 100 }; });
  const measured = (mod?.cmd === "mat" || mod?.cmd === "area") && mod.pts.length >= 2 ? measure([...mod.pts]) : null;
  const modPrompt = (() => {
    if (!mod) return "";
    const n = mod.pts.length;
    if (mod.picking) return `Välj objekt (${mod.ids.length} valda). Enter eller högerklick bekräftar`;
    switch (mod.cmd) {
      case "flytta": case "kopiera": if (mod.picking) return `Välj objekt (${mod.ids.length} valda). Enter eller högerklick bekräftar`; return n ? tr("Klicka den nya platsen, eller skriv ett avstånd och Enter") : "Klicka baspunkten";
      case "rotera": return n ? "Skriv vinkeln i grader och Enter, eller klicka riktningen" : "Klicka vridpunkten";
      case "spegla": return n ? "Klicka den andra punkten på speglingslinjen" : "Klicka den första punkten på speglingslinjen";
      case "skala": return n ? "Skriv skalfaktorn och Enter (t.ex. 2 eller 0.5)" : "Klicka baspunkten";
      case "forskjut": return mod.target ? "Klicka på den sida förskjutningen ska hamna" : `Avstånd ${offsetDist.current} mm (skriv ett annat och Enter) – klicka objektet`;
      case "trimma": return "Klicka den bit som ska bort";
      case "forlang": return "Klicka nära änden som ska förlängas";
      case "strack": return n === 0 ? tr("Klicka första hörnet på rutan runt ändarna som ska flyttas") : n === 1 ? tr("Klicka andra hörnet på rutan") : n === 2 ? "Klicka baspunkten" : tr("Klicka den nya platsen, eller skriv ett avstånd och Enter");
      case "avrunda": return mod.target ? tr("Klicka den andra linjen") : trf("Radie {0} mm (skriv en annan och Enter) – klicka den första linjen", filletR.current);
      case "fasa": return mod.target ? tr("Klicka den andra linjen") : trf("Avstånd {0} mm (skriv ett annat och Enter) – klicka den första linjen", chamferD.current);
      case "bryt": return mod.target ? tr("Klicka där brytningen slutar") : tr("Klicka objektet där brytningen börjar");
      case "langd": return trf("Ändra {0} mm (skriv ett annat, minus kortar) – klicka nära änden", lenDelta.current);
      case "rikta": return [tr("Klicka första från-punkten"), tr("Klicka första till-punkten"), tr("Klicka andra från-punkten"), tr("Klicka andra till-punkten")][Math.min(3, n)];
      case "matcha": return mod.target ? tr("Klicka objekten som ska få egenskaperna, Enter slutar") : tr("Klicka objektet att ta egenskaperna från");
      case "polar": return n ? tr("Skriv antalet exemplar och Enter") : tr("Klicka centrum");
      case "dela": return mod.target ? tr("Skriv antalet delar och Enter") : tr("Klicka objektet som ska delas");
      case "intervall": return mod.target ? tr("Skriv avståndet i mm och Enter") : tr("Klicka objektet");
      case "punktid": return tr("Klicka en punkt");
      case "area": return measured?.area ? trf("Yta {0} m² – klicka fler hörn, Enter visar ytan", (measured.area / 1e6).toLocaleString(locale(), { maximumFractionDigits: 2 })) : tr("Klicka hörnen på ytan, Enter visar den");
      case "block": return tr("Klicka blockets baspunkt");
      case "infoga": return tr("Klicka där blocket ska sitta, Enter slutar");
      case "mat": return measured ? `Längd ${fmtMm(measured.length)}${measured.area ? ` · yta ${(measured.area / 1e6).toLocaleString(locale(), { maximumFractionDigits: 2 })} m² (om den sluts)` : ""}` : "Klicka punkterna som ska mätas";
      default: return "";
    }
  })();

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const k = ev.key;
      if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === "z") { ev.preventDefault(); if (ev.shiftKey) redo(); else undo(); return; }
      if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === "y") { ev.preventDefault(); redo(); return; }
      if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === "c") { if (sel.length) { ev.preventDefault(); clip.current = doc.entities.filter((e) => sel.includes(e.id)); } return; }
      if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === "v") { ev.preventDefault(); paste(); return; }
      if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === "a") { ev.preventDefault(); setSel(doc.entities.filter((e) => visibleFor(doc, view, e) && doc.layers.find((l) => l.id === e.layer)?.locked !== true).map((e) => e.id)); return; }
      if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === "d") { ev.preventDefault(); if (sel.length) { const made = copies(doc, sel, translation(snaps.grid || 100, -(snaps.grid || 100))); const tx = new Tx(`Duplicera ${sel.length} objekt`); for (const e of made) tx.add("entities", e); apply(tx); setSel(made.map((e) => e.id)); } return; }
      if (k === "F7") { ev.preventDefault(); toggleGrid(); return; }
      if (k === "F10") { ev.preventDefault(); setOrtho((o) => (o === 45 ? 0 : 45)); return; }
      if (k === "F2") { ev.preventDefault(); cmdInput.current?.focus(); return; }
      if (mod?.picking) {
        if (k === "Enter" || k === " ") { ev.preventDefault(); confirmPick(); return; }
        if (k === "Escape") { ev.preventDefault(); endMod(); return; }
        return;
      }
      if (mod) {
        if (k === "Enter" && !typed && enterEndsMod()) { ev.preventDefault(); return; }
        if (k === "Escape") { ev.preventDefault(); endMod(); return; }
        if (k === "Enter" && typed) { ev.preventDefault(); modNumber(parseFloat(typed)); setTyped(""); return; }
        if (/^[0-9.,-]$/.test(k)) { setTyped((v) => v + k.replace(",", ".")); return; }
        if (k === "Backspace") { setTyped((v) => v.slice(0, -1)); return; }
        return;
      }
      if (k === "Escape") { if (!draft.length && !sel.length && tool !== "valj") setTool("valj"); setDraft([]); setTyped(""); setTypedAngle(null); setSel([]); setSectionLine(null); return; }
      if (k === "Delete") { if (sel.length) { ev.preventDefault(); const tx = new Tx(`Ta bort ${sel.length} objekt`); for (const e of doc.entities) if (sel.includes(e.id) || ("host" in e && sel.includes((e as any).host))) tx.remove("entities", e); apply(tx); setSel([]); } return; }
      if ((k === "Enter" || k === " ") && !draft.length && !typed && tool === "valj") { ev.preventDefault(); repeatLast(); return; }
      if (k === "Enter") { if (typed && draft.length) { ev.preventDefault(); applyTyped(); return; } if (draft.length >= 2) { ev.preventDefault(); finish(draft, ["bjalklag", "platta", "tak", "undertak", "rum", "skraffering", "tomtgrans", "moln"].includes(tool)); } return; }
      if (k === "Tab" && draft.length) { ev.preventDefault(); setTypedAngle((a) => (a === null ? "" : a)); return; }
      if (/^[0-9.,]$/.test(k) && draft.length) { if (typedAngle !== null) setTypedAngle((a) => (a ?? "") + k.replace(",", ".")); else setTyped((v) => v + k.replace(",", ".")); return; }
      if (k === "Backspace") { if (typedAngle !== null && typedAngle) setTypedAngle((a) => (a ?? "").slice(0, -1)); else setTyped((v) => v.slice(0, -1)); return; }
      if (k === "F8") { ev.preventDefault(); setOrtho((o) => (o === 90 ? 0 : 90)); return; }
      if (k === "F3") { ev.preventDefault(); setSnaps((s) => ({ ...s, on: !s.on })); return; }
      if (k.toLowerCase() === "c" && draft.length >= 3) { ev.preventDefault(); finish(draft, true); return; }
      const hit = tools.find((x) => x.key.toLowerCase() === k.toLowerCase());
      if (hit && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { pickTool(hit.id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---------------------------------------------------------------- ändringar från panelerna

  const updateEntity = useCallback((e: Entity, patch: Partial<Entity>, label = "Egenskap") => {
    apply(new Tx(label).update("entities", e, { ...e, ...patch } as Entity));
  }, [apply]);
  const on3dSelect = useCallback((ids: string[], additive: boolean) => setSel((s) => (additive ? Array.from(new Set([...s, ...ids])) : ids)), []);
  const on3dMove = useCallback((eid: string, dx: number, dy: number, dz: number) => {
    const e = doc.entities.find((q) => q.id === eid); if (!e) return;
    let after: Entity = moved(e, dx, dy);
    if (dz && (after.type === "pipe" || after.type === "duct" || after.type === "cable_tray" || after.type === "conduit")) after = { ...after, elevation: (after.elevation ?? 0) + dz } as Entity;
    if (dz && (after.type === "wall" || after.type === "column")) after = { ...after, base_offset: (after.base_offset ?? 0) + dz, top_offset: (after.top_offset ?? 0) + dz } as Entity;
    if (dz && (after.type === "floor" || after.type === "roof")) after = { ...after, offset: (after.offset ?? 0) + dz } as Entity;
    if (dz && after.type === "mesh") after = { ...after, p: [[after.p[0][0], after.p[0][1], after.p[0][2] + dz]] } as Entity;
    apply(new Tx("Flytta i 3D").update("entities", e, after));
  }, [doc, apply]);

  const addLevel = () => {
    const top = Math.max(...doc.levels.map((l) => l.elevation_mm));
    const raw = window.prompt("Nivåns höjd i mm (över noll)", String(top + 3000));
    if (raw == null) return;
    const z = Number(raw.replace(",", "."));
    if (!isFinite(z)) { setErr("Höjden ska vara ett tal i millimeter."); return; }
    const name = window.prompt("Nivåns namn", `Plan ${doc.levels.length}`) || `Nivå ${z}`;
    const lv: Level = { id: uid(), name, elevation_mm: z };
    const pv: View = { id: uid(), kind: "plan", name, level: lv.id, scale_ratio: 100 };
    apply(new Tx(`Nivå ${name}`).add("levels", lv).add("views", pv));
  };
  const setLevelElevation = (lv: Level, z: number) => { if (!isFinite(z)) return; apply(new Tx(`Nivå ${lv.name} → ${z} mm`).update("levels", lv, { ...lv, elevation_mm: z })); };
  const setActiveLevel = (lv: Level) => {
    const pv = doc.views.find((v) => v.kind === "plan" && v.level === lv.id);
    const s = { ...doc.settings, active_level: lv.id, active_view: pv?.id ?? doc.settings.active_view };
    setDoc((d) => ({ ...d, settings: s })); setSel([]);
  };
  const copyLevel = (from: Level) => {
    const to = doc.levels.find((l) => l.id !== from.id && l.elevation_mm > from.elevation_mm) ?? null;
    if (!to) { setErr("Skapa nivån ovanför först."); return; }
    const tx = new Tx(`Kopiera ${from.name} till ${to.name}`);
    const map = new Map<string, string>();
    const toAbove = doc.levels.filter((l) => l.elevation_mm > to.elevation_mm).sort((a, b) => a.elevation_mm - b.elevation_mm)[0];
    for (const e of doc.entities) {
      const onLevel = ("base_level" in e && e.base_level === from.id) || (!("base_level" in e) && e.level === from.id && e.type !== "door" && e.type !== "window" && e.type !== "opening");
      if (!onLevel) continue;
      const nid = uid(); map.set(e.id, nid);
      const c: any = { ...e, id: nid, version: 1, provenance: "USER_MODELLED" };
      if ("base_level" in c) { c.base_level = to.id; c.top_level = c.top_level ? (toAbove?.id ?? null) : null; }
      if (c.level) c.level = to.id;
      tx.add("entities", c);
    }
    for (const e of doc.entities) if ((e.type === "door" || e.type === "window" || e.type === "opening") && map.has(e.host)) tx.add("entities", { ...e, id: uid(), host: map.get(e.host)!, level: to.id, version: 1 } as Entity);
    apply(tx);
  };

  const runClashes = () => { setClashes(findClashes(doc)); setPanel("kollisioner"); };
  const q = useMemo(() => (panel === "mangder" ? quantities(doc) : null), [doc, panel]);
  const mats = useMemo(() => (panel === "mangder" ? materialQuantities(doc) : null), [doc, panel]);
  const section = useMemo(() => (sectionLine ? sectionOfDocument(doc, { a: sectionLine[0], b: sectionLine[1], depth: 3000 }) : null), [doc, sectionLine]);
  const elevation = useMemo(() => (panel === "snitt" && !sectionLine ? elevationOfDocument(doc, elevationPlane(doc, elevDir)) : null), [doc, panel, sectionLine, elevDir]);

  const selEntities = selected.size ? doc.entities.filter((e) => selected.has(e.id)) : [];
  const one = selEntities.length === 1 ? selEntities[0] : null;
  const sectionBox = useMemo(() => {
    if (!sectionBoxOn) return null;
    const lv = levelOf(doc, level); const z0 = lv?.elevation_mm ?? 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const e of doc.entities) { const b = bboxOf(doc, e); x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
    if (!isFinite(x0)) return null;
    return { min: [x0 - 500, y0 - 500, z0 - 100] as [number, number, number], max: [x1 + 500, y1 + 500, z0 + 1500] as [number, number, number] };
  }, [sectionBoxOn, doc, level]);

  if (!meta) return <main>{err ? <p className="error">{err}</p> : "Laddar…"}</main>;
  const curTool = TOOLS.find((t) => t.id === tool)!;

  return (
    <div className={`bcad${bare ? " bare" : ""}`}>
      <header className="bcad-top">
        <div className="bcad-crumb"><Link to="/cad">CAD</Link> / <b>{meta.name}</b> <span className="muted small">· {doc.project.name} · {doc.building.name}</span></div>
        <div className="bcad-tools">
          {/* Vilken disciplin man ritar i bestämmer vilka verktyg som finns. Den låg bara i vänsterpanelen
              bland genomskinlighetsreglagen, så "rita ett rör" krävde att man först hittade VVS i en lista
              som ser ut att handla om vad som syns i 3D. Nu står den först i verktygsraden. */}
          <select className="bcad-disc" value={discipline} aria-label={tr("Disciplin att rita i")}
            onChange={(e) => { setDiscipline(e.target.value as Discipline); setTool("valj"); setDraft([]); }}>
            {DISCIPLINES.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
          {/* Bandet: verktygen i grupper med ikon, som i AutoCAD och Revit. Välj står först och störst. */}
          <div className="rb">
            <div className="rb-g"><div className="rb-b">
              <button className={`rb-big${tool === "valj" && !mod ? " on" : ""}`} title={tr("Välj (V). Dra åt höger: fönster. Dra åt vänster: kryss.")} onClick={() => { pickTool("valj"); endMod(); }}><CadIcon id="valj" size={20} /><span>{tr("Välj")}</span></button>
            </div><div className="rb-t">{tr("Markera")}</div></div>
            {([
              [tr("Rita"), tools.filter((t) => DRAW_GROUP.includes(t.id))],
              [DISC_LABEL[discipline], tools.filter((t) => t.id !== "valj" && !DRAW_GROUP.includes(t.id) && !NOTE_GROUP.includes(t.id))],
              [tr("Text och mått"), tools.filter((t) => NOTE_GROUP.includes(t.id))],
            ] as [string, typeof tools][]).filter(([, ts]) => ts.length).map(([name, ts]) => (
              <div className="rb-g" key={name}><div className="rb-b">
                {ts.map((t) => <button key={t.id} className={`rb-s${tool === t.id ? " on" : ""}`} title={`${toolName(t.label)}: ${tr(t.hint)} (${t.key})`} onClick={() => pickTool(t.id)}><CadIcon id={t.id} /><span>{toolName(t.label)}</span></button>)}
              </div><div className="rb-t">{name}</div></div>
            ))}
            {([[tr("Ändra"), COMMANDS.filter((c) => !TOOL_CMDS.includes(c.id))], [tr("Verktyg"), COMMANDS.filter((c) => TOOL_CMDS.includes(c.id))]] as [string, typeof COMMANDS][]).map(([gname, cs]) => <div className="rb-g" key={gname}><div className="rb-b">
              {cs.map((c) => <button key={c.id} className={`rb-s mod${mod?.cmd === c.id ? " on" : ""}`} title={`${tr(c.label)}: ${tr(c.hint)} (${c.alias})`} onClick={() => (mod?.cmd === c.id ? endMod() : startCmd(c.id))}><CadIcon id={c.id} /><span>{tr(c.label)}</span></button>)}
            </div><div className="rb-t">{gname}</div></div>)}
          </div>
        </div>
        <div className="bcad-right">
          <FileMenu sheetId={sheetId} name={meta.name} doc={doc} viewId={view.id} scaleRatio={view.scale_ratio ?? 100} level={level} centre={() => { const r = wrap.current?.getBoundingClientRect(); return r ? toWorld(cam, r.width / 2, r.height / 2) : [0, 0]; }} apply={apply} onError={setErr} onUnderlayAdded={(uid_, cal) => { setSel([uid_]); if (cal) setCalib({ id: uid_, pts: [] }); }} />
          <button className="ghost small" onClick={undo} disabled={!hist.past.length} title={tr("Ångra (Ctrl+Z)")}>↶</button>
          <button className="ghost small" onClick={redo} disabled={!hist.future.length} title={tr("Gör om (Ctrl+Y)")}>↷</button>
          <span className="bcad-modes">
            {(["2d", "split", "3d"] as Mode[]).map((m) => <button key={m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m === "2d" ? "2D" : m === "3d" ? "3D" : "Delad"}</button>)}
          </span>
          <button className={`ghost small${bare ? " on" : ""}`} onClick={() => setBare((b) => !b)}
            title={bare ? "Visa panelerna" : "Dölj panelerna och rita i hela rutan"}>
            {bare ? "Visa paneler" : "Fullskärm"}
          </button>
          <span className={`badge ${saving === "krock" ? "bad" : saving ? "ok" : ""}`}>{saving === "sparar" ? "sparar…" : saving === "sparat" ? "sparat" : saving === "krock" ? "krock" : `rev ${doc.revision}`}</span>
        </div>
      </header>

      <aside className="bcad-browser">
        <div className="bcad-sec">
          <div className="bcad-h">Disciplin</div>
          {DISCIPLINES.map((d) => (
            <div key={d.id} className={`bcad-row${discipline === d.id ? " on" : ""}`}>
              <button className="bcad-link" onClick={() => { setDiscipline(d.id); setTool("valj"); }}>{d.label}</button>
              <input type="range" min={0} max={100} value={Math.round((transp[d.id] ?? 1) * 100)} title={tr("Genomskinlighet i 3D")} onChange={(e) => setTransp((t) => ({ ...t, [d.id]: Number(e.target.value) / 100 }))} />
            </div>
          ))}
        </div>
        <div className="bcad-sec">
          <div className="bcad-h">{tr("Nivåer")} <button className="ghost small" onClick={addLevel}>+</button></div>
          {[...doc.levels].sort((a, b) => b.elevation_mm - a.elevation_mm).map((lv) => (
            <div key={lv.id} className={`bcad-row${level === lv.id ? " on" : ""}`}>
              <button className="bcad-link" onClick={() => setActiveLevel(lv)}>{lv.name}</button>
              <input className="bcad-num" type="number" step={100} value={lv.elevation_mm} onChange={(e) => setLevelElevation(lv, Number(e.target.value))} title={tr("höjd i mm")} />
              <button className="ghost small" title={tr("Kopiera nivåns objekt till nivån ovanför")} onClick={() => copyLevel(lv)}>⧉</button>
            </div>
          ))}
        </div>
        <div className="bcad-sec">
          <div className="bcad-h">Vyer</div>
          {doc.views.map((v) => <div key={v.id} className={`bcad-row${doc.settings.active_view === v.id ? " on" : ""}`}><button className="bcad-link" onClick={() => { if (v.kind === "plan" && v.level) { setDoc((d) => ({ ...d, settings: { ...d.settings, active_view: v.id, active_level: v.level! } })); setMode("2d"); } else if (v.kind === "3d") setMode("3d"); }}>{v.name} <span className="muted small">{v.kind}</span></button></div>)}
          <div className="bcad-row"><button className="bcad-link" onClick={() => { setPanel("snitt"); setSectionLine(null); }}>Fasad</button><button className="bcad-link" onClick={() => { setPanel("snitt"); setTool("valj"); setSectionLine(sectionLine ?? [[0, 7500], [12000, 7500]]); }}>{tr("Sektion A-A")}</button></div>
        </div>
        <div className="bcad-sec">
          <div className="bcad-h">Lager <button className="ghost small" title={tr("Nytt lager")} onClick={() => { const name = window.prompt("Det nya lagrets namn", "Nytt lager"); if (!name) return; const l = { id: `l_${uid()}`, name, color: "#495057", visible: true, locked: false, width: 0.25 }; apply(new Tx(`Nytt lager ${name}`).add("layers", l)); setCurLayer(l.id); }}>+</button></div>
          {doc.layers.map((l) => {
            const used = usedLayers.has(l.id);
            const set = (patch: Partial<typeof l>, label: string) => apply(new Tx(`${label} ${l.name}`).update("layers", l, { ...l, ...patch }));
            return (
              <div key={l.id} className={`bcad-row bcad-layer${layerFor === l.id ? " on" : ""}`}>
                <input type="radio" name="curlayer" checked={layerFor === l.id} title={tr("Rita på det här lagret")} onChange={() => setCurLayer(l.id)} />
                <input type="checkbox" checked={l.visible} title={tr("Synligt")} onChange={() => set({ visible: !l.visible }, "Visa/dölj")} />
                <input type="color" value={l.color} title={tr("Färg")} onChange={(e) => set({ color: e.target.value }, "Färg")} />
                <button className="bcad-link" title={tr("Byt namn")} onDoubleClick={() => { const n = window.prompt("Lagrets namn", l.name); if (n && n !== l.name) set({ name: n }, "Byt namn"); }}>{l.name}</button>
                <button className={`ghost small${l.locked ? " on" : ""}`} title={l.locked ? "Låst – klicka för att låsa upp" : "Lås lagret"} onClick={() => set({ locked: !l.locked }, l.locked ? "Lås upp" : "Lås")}>{l.locked ? "🔒" : "🔓"}</button>
                <button className="ghost small" disabled={used || doc.layers.length <= 1} title={used ? "Lagret har objekt" : tr("Ta bort lagret")} onClick={() => { apply(new Tx(`Ta bort lager ${l.name}`).remove("layers", l)); if (curLayer === l.id) setCurLayer(null); }}>×</button>
              </div>
            );
          })}
          {sel.length > 0 && <div className="bcad-row"><label className="muted small">{tr("Flytta valda till")} <select value="" onChange={(e) => { const to = e.target.value; if (!to) return; const tx = new Tx("Byt lager"); for (const en of doc.entities) if (sel.includes(en.id) && en.layer !== to) tx.update("entities", en, { ...en, layer: to } as Entity); apply(tx); }}><option value="">…</option>{doc.layers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label></div>}
        </div>
        <div className="bcad-sec">
          <div className="bcad-h">Verktyg</div>
          <p className="muted small">{curTool.label}: {curTool.hint}. Skriv ett tal för exakt längd, Tab för vinkel, Enter för att avsluta, Esc avbryter.</p>
          <p className="muted small">{hover && hover.kind !== "fri" ? `fångst: ${hover.kind}` : ortho ? "ortho" : ""}</p>
        </div>
      </aside>

      {/* Det som ritas just nu, och vägen ut ur det.
          Enter och Esc fanns, men bara i tangentbordet. Den som ritar med musen såg ingenting som sade hur
          man avslutar en yta, och klickade vidare tills figuren blev orimlig - det var det som kändes som att
          klicket inte tog. */}
      {!!draft.length && (
        <div className="bcad-doing" role="status">
          <span className="bcad-doing-t">
            {curTool.label} · {draft.length} {draft.length === 1 ? "punkt" : "punkter"}
            {typed && ` · ${typed} mm`}
          </span>
          {draft.length >= 2 && (
            <button className="bcad-doing-b on" onClick={closeDraft}>
              {AREA_TOOLS.has(tool) && draft.length >= 3 ? "Slut ytan" : "Klart"} <kbd>Enter</kbd>
            </button>
          )}
          <button className="bcad-doing-b" onClick={cancelDraft}>Avbryt <kbd>Esc</kbd></button>
        </div>
      )}

      <main className="bcad-stage">
        {mode !== "3d" && (
          <div ref={wrap} className={`bcad-plan${mode === "split" ? " half" : ""}`}>
            <canvas ref={canvas} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setHover(null)} onWheel={onWheel} onDoubleClick={closeDraft} onContextMenu={(e) => { e.preventDefault(); if (mod?.picking) confirmPick(); else if (mod) endMod(); else if (draft.length) closeDraft(); else { setTool("valj"); setSel([]); } }} onPointerOut={() => { cursorPx.current = null; paint(); }} style={{ display: "block", cursor: "none", touchAction: "none", filter: dark ? "invert(1) hue-rotate(180deg)" : undefined }} />
            <div className={`bcad-bottom${dark ? " dark" : ""}`}>
              <div className="bcad-hist" aria-live="polite">{log.slice(-3).map((l, i) => <div key={log.length - 3 + i}>{l}</div>)}</div>
              <form className="bcad-cmd" onSubmit={(e) => { e.preventDefault(); runCmdline(); }}>
                <span className="bcad-cmd-p">{mod ? `${tr(COMMANDS.find((c) => c.id === mod.cmd)!.label)}: ${modPrompt}${typed ? ` · ${typed}` : ""}` : draft.length ? `${curTool.label}: ${tr("nästa punkt eller [Enter]")}${typed ? ` · ${typed}` : ""}` : tool !== "valj" ? `${curTool.label}: ${tr("första punkten")}` : tr("Kommando:")}</span>
                <input ref={cmdInput} value={cmdline} onChange={(e) => setCmdline(e.target.value)} placeholder={mod || draft.length || tool !== "valj" ? tr("x,y · @dx,dy · @längd<vinkel · tal") : tr("L, PL, REC, C, DIM, FL, KO, RO, TR, ZE … (F2)")} aria-label={tr("Kommandorad")}
                  onKeyDown={(e) => { if (e.key === "Escape") { endMod(); cancelDraft(); setCmdline(""); (e.target as HTMLInputElement).blur(); } }} />
                {mod && <button type="button" className="ghost small" onClick={endMod}>{tr("Avsluta")}</button>}
              </form>
              <div className="bcad-status">
                <span className="bcad-xy">{hover ? shownXY(hover.p).map((v) => v.toLocaleString(locale())).join(", ") : "–"}<small> mm</small></span>
                {hover && hover.kind !== "fri" && <span className="bcad-snapk">{hover.kind}</span>}
                <span className="bcad-tg">
                  <button className={snaps.grid ? "on" : ""} onClick={toggleGrid} title={tr("Rutnät (F7)")}>{tr("RUTNÄT")}</button>
                  <button className={snaps.on ? "on" : ""} onClick={() => setSnaps((s) => ({ ...s, on: !s.on }))} title={tr("Objektfångst (F3)")}>{tr("FÅNGST")}</button>
                  <button className={ortho === 90 ? "on" : ""} onClick={() => setOrtho((o) => (o === 90 ? 0 : 90))} title={tr("Ortho, 90° (F8)")}>ORTHO</button>
                  <button className={ortho === 45 ? "on" : ""} onClick={() => setOrtho((o) => (o === 45 ? 0 : 45))} title={tr("Polär spårning, 45° (F10)")}>{tr("POLÄR")}</button>
                  <button className={dark ? "on" : ""} onClick={() => setDark((d) => !d)} title={tr("Mörk rityta")}>{tr("MÖRK")}</button>
                </span>
                <span className="bcad-st-r">
                  <span>{levelOf(doc, level)?.name}</span>
                  <span>1:{view.scale_ratio ?? 100}</span>
                  <button onClick={fit} title={tr("Zooma till allt (ZE)")}>{tr("Zooma allt")}</button>
                </span>
              </div>
            </div>
          </div>
        )}
        {mode !== "2d" && (
          <div className={`bcad-3d${mode === "split" ? " half" : ""}`}>
            <BuildingView3D doc={doc} view={view} selected={sel} onSelect={on3dSelect} onMove={on3dMove} transparency={transp} sectionBox={sectionBox} standardView={view3d} ortho={ortho3d} wire={wire} fitKey={fit3d} />
            <div className="bcad-3dbar">
              {(["iso", "top", "front", "back", "left", "right"] as ViewName[]).map((v) => <button key={v} className={view3d === v ? "on" : ""} onClick={() => { setView3d(null); setTimeout(() => setView3d(v), 0); }}>{{ iso: "Iso", top: "Ovan", front: "Fram", back: "Bak", left: "Vänster", right: "Höger", bottom: "Under" }[v]}</button>)}
              <button onClick={() => setFit3d((n) => n + 1)} title={tr("Zooma allt")}>{tr("Zooma allt")}</button>
              <button className={ortho3d ? "on" : ""} onClick={() => setOrtho3d((o) => !o)}>Orto</button>
              <button className={sectionBoxOn ? "on" : ""} onClick={() => setSectionBoxOn((o) => !o)}>Sektionsbox</button>
              <button className={wire ? "on" : ""} onClick={() => setWire((w) => !w)}>{tr("Tråd")}</button>
            </div>
          </div>
        )}
      </main>

      <aside className="bcad-props">
        <div className="bcad-tabs">
          {(["egenskaper", "mangder", "kollisioner", "revisioner", "snitt", "blad", "agent"] as const).map((p) => <button key={p} className={panel === p ? "on" : ""} onClick={() => { setPanel(p); if (p === "kollisioner" && !clashes) setClashes(findClashes(doc)); }}>{{ egenskaper: "Egenskaper", mangder: "Mängder", kollisioner: "Kollisioner", revisioner: "Revisioner", snitt: "Snitt", blad: "Blad", agent: "Agent" }[p]}</button>)}
        </div>
        {err && <p className="error small">{err}</p>}
        {panel === "egenskaper" && (one ? <Properties doc={doc} e={one} onChange={(patch, label) => updateEntity(one, patch, label)} onCalibrate={() => { setCalib({ id: one.id, pts: [] }); setTool("valj"); }} /> : selEntities.length > 1 ? <p className="muted">{selEntities.length} objekt valda. Delete tar bort dem.</p> : <ToolDefaultsPanel tool={tool} defaults={defaults} setDefaults={setDefaults} materials={doc.materials} />)}
        {panel === "blad" && <SheetsPanel sheetId={sheetId} doc={doc} apply={apply} onError={setErr} />}
        {panel === "agent" && <AgentPanel sheetId={sheetId} selection={sel} proposals={proposals} setProposals={setProposals} onDirtyWarning={dirty.current} onApprove={(ps) => { apply(txOf(doc, ps)); }} />}
        {panel === "mangder" && q && (
          <div className="bcad-list">
            <table className="qty"><thead><tr><th>Objekt</th><th>Antal</th><th>m</th><th>m²</th><th>m³</th><th>kg</th></tr></thead>
              <tbody>{q.groups.map((g) => <tr key={g.key}><td>{g.name}{g.material ? <span className="muted small"> · {g.material}</span> : null}{g.system ? <span className="muted small"> · {g.system}</span> : null}</td><td className="num">{g.count}</td><td className="num">{g.length_m ? g.length_m.toFixed(2) : ""}</td><td className="num">{g.area_m2 ? g.area_m2.toFixed(2) : ""}</td><td className="num">{g.volume_m3 ? g.volume_m3.toFixed(3) : ""}</td><td className="num">{g.mass_kg == null ? (g.volume_m3 ? "okänt" : "") : g.mass_kg.toFixed(0)}</td></tr>)}</tbody></table>
            <h4>Material</h4>
            <table className="qty"><thead><tr><th>Material</th><th>m²</th><th>m³</th><th>kg</th></tr></thead>
              <tbody>{mats!.map((m) => <tr key={m.material.id}><td>{m.material.name}</td><td className="num">{m.area_m2.toFixed(1)}</td><td className="num">{m.volume_m3.toFixed(2)}</td><td className="num">{m.mass_kg == null ? "ingen densitet" : m.mass_kg.toFixed(0)}</td></tr>)}</tbody></table>
            <p className="muted small">{tr("Ur modellens egna mått. Servern räknar samma tal för exporten och kalkylen.")}</p>
          </div>
        )}
        {panel === "kollisioner" && (
          <div className="bcad-list">
            <button className="secondary small" onClick={runClashes}>{tr("Sök igen")}</button>
            {clashes && clashes.length === 0 && <p className="muted">{tr("Inga kollisioner.")}</p>}
            {clashes?.map((c) => <div key={c.id} className={`bcad-clash ${c.severity}`} onClick={() => setSel([c.a, c.b])}><b>{c.severity}</b> {c.note}<div className="muted small">{DISC_LABEL[c.a_discipline]} × {DISC_LABEL[c.b_discipline]} · vid ({c.at[0]}, {c.at[1]}, {c.at[2]})</div></div>)}
            {clashes && proposeOpenings(doc, clashes).map((p, i) => (
              <div key={i} className="bcad-proposal">{p.note}
                <div><button className="secondary small" onClick={() => { const host = doc.entities.find((e) => e.id === p.host) as Wall | undefined; if (!host || host.type !== "wall") return; const L = Math.hypot(host.p[1][0] - host.p[0][0], host.p[1][1] - host.p[0][1]) || 1; const t = ((p.at[0] - host.p[0][0]) * (host.p[1][0] - host.p[0][0]) + (p.at[1] - host.p[0][1]) * (host.p[1][1] - host.p[0][1])) / (L * L); const z0 = levelOf(doc, host.base_level)?.elevation_mm ?? 0; apply(new Tx("Godkänt hål").add("entities", { id: uid(), type: "opening", layer: host.layer, discipline: "KONSTR", level: host.base_level, phase: "NEW", provenance: "AGENT_CREATED_APPROVED", version: 1, host: host.id, t: Math.max(0, Math.min(1, t)), width: p.size_mm, height: p.size_mm, sill: p.at[2] - z0 - p.size_mm / 2, host_kind: "wall" } as Entity)); setClashes(null); }}>{tr("Godkänn")}</button></div>
              </div>
            ))}
          </div>
        )}
        {panel === "revisioner" && (
          <div className="bcad-list">
            {revisions.map((r) => <div key={r.id} className="bcad-rev"><b>Revision {r.revision}</b> <span className="muted small">{new Date(r.created_at).toLocaleString(locale())}</span><div>{r.label}</div><div className="muted small">{(r.touched || []).slice(0, 6).join(", ")}{(r.touched || []).length > 6 ? "…" : ""}</div>{r.revision !== doc.revision && <button className="ghost small" onClick={async () => { const s = await api.cadRestore(sheetId, r.revision); const d = migrate(s.content); setDoc(d); savedRevision.current = d.revision; setHist(emptyHistory()); loadRevisions(); }}>{tr("Återställ")}</button>}</div>)}
            {!revisions.length && <p className="muted">{tr("Inga revisioner än.")}</p>}
          </div>
        )}
        {panel === "snitt" && (
          <div className="bcad-list">
            {sectionLine ? <p className="muted small">Sektion A-A genom ({Math.round(sectionLine[0][0])}, {Math.round(sectionLine[0][1])}) – ({Math.round(sectionLine[1][0])}, {Math.round(sectionLine[1][1])}). <button className="ghost small" onClick={() => setSectionLine(null)}>{tr("Fasad i stället")}</button></p>
              : <p className="muted small">Fasad {(["N", "S", "E", "W"] as const).map((d) => <button key={d} className={`ghost small${elevDir === d ? " on" : ""}`} onClick={() => setElevDir(d)}>{d}</button>)}</p>}
            <SectionSvg shapes={section ?? elevation ?? []} />
            {sectionLine && <div className="bcad-row"><label>{tr("Snittlinje y")} <input className="bcad-num" type="number" step={500} value={sectionLine[0][1]} onChange={(e) => setSectionLine([[sectionLine[0][0], Number(e.target.value)], [sectionLine[1][0], Number(e.target.value)]])} /></label></div>}
          </div>
        )}
      </aside>
    </div>
  );
}

function visibleFor(doc: CadDocument, view: View, e: Entity): boolean {
  // samma regel som ritningen: det som inte syns i planen kan inte väljas där
  const layer = doc.layers.find((l) => l.id === e.layer);
  if (layer && !layer.visible) return false;
  return visibleIn(doc, view, e);
}

function nextLabel(s: string): string {
  if (/^\d+$/.test(s)) return String(Number(s) + 1);
  if (/^[A-Z]$/.test(s)) return s === "Z" ? "AA" : String.fromCharCode(s.charCodeAt(0) + 1);
  return s + "'";
}

// ---------------------------------------------------------------- egenskaper

function Num({ v, onChange, step = 10, min }: { v: number | null | undefined; onChange: (n: number) => void; step?: number; min?: number }) {
  const [s, setS] = useState(v == null ? "" : String(v));
  useEffect(() => { setS(v == null ? "" : String(v)); }, [v]);
  return <input className="bcad-num" type="number" step={step} min={min} value={s} onChange={(e) => setS(e.target.value)} onBlur={() => { const n = Number(s.replace(",", ".")); if (isFinite(n) && n !== v) onChange(n); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />;
}

function Properties({ doc, e, onChange, onCalibrate }: { doc: CadDocument; e: Entity; onChange: (patch: any, label?: string) => void; onCalibrate?: () => void }) {
  const levels = doc.levels;
  const mats = doc.materials;
  const F = (label: string, node: any) => <div className="bcad-field"><label>{label}</label>{node}</div>;
  const LevelSel = (k: string, v: string | null | undefined, allowNone = false) => <select value={v ?? ""} onChange={(ev) => onChange({ [k]: ev.target.value || null }, `${qLabel(e.type)}: ${k}`)}>{allowNone && <option value="">(höjd)</option>}{levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>;
  const MatSel = <select value={e.material ?? ""} onChange={(ev) => onChange({ material: ev.target.value || undefined }, "Material")}><option value="">–</option>{mats.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>;
  const common = (
    <>
      {F("Namn", <input value={e.name ?? ""} onChange={(ev) => onChange({ name: ev.target.value }, "Namn")} />)}
      {F("Disciplin", <select value={e.discipline} onChange={(ev) => onChange({ discipline: ev.target.value }, "Disciplin")}>{DISCIPLINES.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select>)}
      {F("Lager", <select value={e.layer} onChange={(ev) => onChange({ layer: ev.target.value }, "Lager")}>{doc.layers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>)}
      {F("Skede", <select value={e.phase} onChange={(ev) => onChange({ phase: ev.target.value }, "Skede")}><option value="NEW">Nytt</option><option value="EXISTING">Befintligt</option><option value="DEMOLISH">Rivs</option></select>)}
      {"level" in e && !("base_level" in e) && e.type !== "door" && e.type !== "window" && e.type !== "opening" && F("Nivå", LevelSel("level", e.level))}
      {e.type !== "room" && e.type !== "text" && e.type !== "dim" && F("Material", MatSel)}
    </>
  );
  let specific: any = null;
  switch (e.type) {
    case "wall": case "curtain_wall":
      specific = <>{F("Tjocklek", <Num v={e.thickness} onChange={(n) => onChange({ thickness: n }, "Tjocklek")} />)}{F("Undre nivå", LevelSel("base_level", e.base_level))}{F("Övre nivå", LevelSel("top_level", e.top_level, true))}{!e.top_level && F("Höjd", <Num v={e.height ?? null} step={100} onChange={(n) => onChange({ height: n }, "Höjd")} />)}{F("Justering", <select value={e.alignment ?? "centre"} onChange={(ev) => onChange({ alignment: ev.target.value }, "Justering")}><option value="centre">Centrum</option><option value="left">{tr("Vänster")}</option><option value="right">{tr("Höger")}</option></select>)}{F("Brandklass", <input value={e.fire_rating ?? ""} onChange={(ev) => onChange({ fire_rating: ev.target.value }, "Brandklass")} placeholder={tr("EI 60")} />)}{F("Ljudklass", <input value={e.sound_rating ?? ""} onChange={(ev) => onChange({ sound_rating: ev.target.value }, "Ljudklass")} placeholder="R'w 52" />)}{F("Bärande", <input type="checkbox" checked={!!e.structural} onChange={(ev) => onChange({ structural: ev.target.checked }, "Bärande")} />)}{F("Längd", <span className="muted">{fmtMm(Math.hypot(e.p[1][0] - e.p[0][0], e.p[1][1] - e.p[0][1]))}</span>)}</>;
      break;
    case "door":
      specific = <>{F("Bredd", <Num v={e.width} onChange={(n) => onChange({ width: n }, "Dörrbredd")} />)}{F("Höjd", <Num v={e.height} onChange={(n) => onChange({ height: n }, "Dörrhöjd")} />)}{F("Slag", <select value={e.swing ?? "left"} onChange={(ev) => onChange({ swing: ev.target.value }, "Slag")}><option value="left">{tr("Vänster")}</option><option value="right">{tr("Höger")}</option><option value="double">Par</option><option value="sliding">Skjut</option></select>)}{F("Läge på väggen", <Num v={Math.round(e.t * 1000) / 1000} step={0.01} onChange={(n) => onChange({ t: Math.max(0, Math.min(1, n)) }, "Läge")} />)}{F("Brandklass", <input value={e.fire_rating ?? ""} onChange={(ev) => onChange({ fire_rating: ev.target.value }, "Brandklass")} />)}{F("Typ", <input value={e.door_type ?? ""} onChange={(ev) => onChange({ door_type: ev.target.value }, "Typ")} />)}</>;
      break;
    case "window": case "opening":
      specific = <>{F("Bredd", <Num v={e.width} onChange={(n) => onChange({ width: n }, "Bredd")} />)}{F("Höjd", <Num v={e.height} onChange={(n) => onChange({ height: n }, "Höjd")} />)}{F("Bröstning", <Num v={e.sill ?? 0} onChange={(n) => onChange({ sill: n }, "Bröstning")} />)}{F("Läge på väggen", <Num v={Math.round(e.t * 1000) / 1000} step={0.01} onChange={(n) => onChange({ t: Math.max(0, Math.min(1, n)) }, "Läge")} />)}</>;
      break;
    case "floor": case "ceiling":
      specific = <>{F("Tjocklek", <Num v={e.thickness} onChange={(n) => onChange({ thickness: n }, "Tjocklek")} />)}{e.type === "floor" ? F("Förskjutning", <Num v={e.offset ?? 0} onChange={(n) => onChange({ offset: n }, "Förskjutning")} />) : F("Höjd över nivå", <Num v={e.height_offset} onChange={(n) => onChange({ height_offset: n }, "Undertakshöjd")} />)}{e.type === "floor" && F("Bärande", <input type="checkbox" checked={!!e.structural} onChange={(ev) => onChange({ structural: ev.target.checked }, "Bärande")} />)}</>;
      break;
    case "roof":
      specific = <>{F("Typ", <select value={e.kind} onChange={(ev) => onChange({ kind: ev.target.value }, "Taktyp")}><option value="flat">Platt</option><option value="pitched">Sadel</option></select>)}{F("Lutning °", <Num v={e.slope_deg ?? 0} step={1} onChange={(n) => onChange({ slope_deg: n }, "Taklutning")} />)}{F("Tjocklek", <Num v={e.thickness} onChange={(n) => onChange({ thickness: n }, "Tjocklek")} />)}{F("Förskjutning", <Num v={e.offset ?? 0} onChange={(n) => onChange({ offset: n }, "Förskjutning")} />)}{e.ridge && F("Nock x", <Num v={e.ridge[0][0]} step={100} onChange={(n) => onChange({ ridge: [[n, e.ridge![0][1]], [n, e.ridge![1][1]]] }, "Nock")} />)}</>;
      break;
    case "room":
      specific = <>{F("Nummer", <input value={e.number ?? ""} onChange={(ev) => onChange({ number: ev.target.value }, "Rumsnummer")} />)}{F("Användning", <input value={e.use ?? ""} onChange={(ev) => onChange({ use: ev.target.value }, "Användning")} />)}{F("Rumshöjd", <Num v={e.height ?? null} step={100} onChange={(n) => onChange({ height: n }, "Rumshöjd")} />)}</>;
      break;
    case "stair":
      specific = <>{F("Typ", <select value={e.kind} onChange={(ev) => onChange({ kind: ev.target.value }, "Trapptyp")}><option value="straight">Rak</option><option value="L">L-trappa</option><option value="U">U-trappa</option></select>)}{F("Bredd", <Num v={e.width} onChange={(n) => onChange({ width: n }, "Trappbredd")} />)}{F("Antal steg", <Num v={e.risers} step={1} min={2} onChange={(n) => onChange({ risers: Math.max(2, Math.round(n)) }, "Steg")} />)}{F("Stegdjup", <Num v={e.tread_d} onChange={(n) => onChange({ tread_d: n }, "Stegdjup")} />)}{F("Från nivå", LevelSel("base_level", e.base_level))}{F("Till nivå", LevelSel("top_level", e.top_level))}{F("Steghöjd", <span className="muted">{fmtMm(((levelOf(doc, e.top_level)?.elevation_mm ?? 0) - (levelOf(doc, e.base_level)?.elevation_mm ?? 0)) / e.risers)}</span>)}</>;
      break;
    case "column":
      specific = <>{F("Profil", <select value={e.profile.kind} onChange={(ev) => onChange({ profile: ev.target.value === "circle" ? { kind: "circle", d: (e.profile as any).w ?? (e.profile as any).d ?? 300 } : { kind: ev.target.value, w: (e.profile as any).w ?? 300, d: (e.profile as any).d ?? 300, t: 10 } }, "Profil")}>{["rect", "circle", "I", "H", "U", "L", "RHS", "SHS"].map((k) => <option key={k} value={k}>{k}</option>)}</select>)}{e.profile.kind === "circle" ? F("Diameter", <Num v={e.profile.d} onChange={(n) => onChange({ profile: { kind: "circle", d: n } }, "Diameter")} />) : <>{F("Bredd", <Num v={(e.profile as any).w} onChange={(n) => onChange({ profile: { ...e.profile, w: n } }, "Profilbredd")} />)}{F("Djup", <Num v={(e.profile as any).d} onChange={(n) => onChange({ profile: { ...e.profile, d: n } }, "Profildjup")} />)}</>}{F("Undre nivå", LevelSel("base_level", e.base_level))}{F("Övre nivå", LevelSel("top_level", e.top_level, true))}{F("Vridning °", <Num v={e.rot ?? 0} step={15} onChange={(n) => onChange({ rot: n }, "Vridning")} />)}</>;
      break;
    case "beam": case "truss":
      specific = <>{e.profile.kind === "circle" ? F("Diameter", <Num v={e.profile.d} onChange={(n) => onChange({ profile: { kind: "circle", d: n } }, "Diameter")} />) : <>{F("Bredd", <Num v={(e.profile as any).w} onChange={(n) => onChange({ profile: { ...e.profile, w: n } }, "Profilbredd")} />)}{F("Höjd", <Num v={(e.profile as any).d} onChange={(n) => onChange({ profile: { ...e.profile, d: n } }, "Profilhöjd")} />)}</>}{e.type === "beam" && F("Höjdförskjutning", <Num v={e.elevation_offset ?? 0} onChange={(n) => onChange({ elevation_offset: n }, "Höjd")} />)}{F("Längd", <span className="muted">{fmtMm(Math.hypot(e.p[1][0] - e.p[0][0], e.p[1][1] - e.p[0][1]))}</span>)}</>;
      break;
    case "foundation":
      specific = <>{F("Typ", <select value={e.kind} onChange={(ev) => onChange({ kind: ev.target.value }, "Grundtyp")}><option value="isolated">Punktplint</option><option value="strip">Sula</option><option value="slab">Platta</option></select>)}{F("Bredd", <Num v={e.w ?? 600} onChange={(n) => onChange({ w: n }, "Bredd")} />)}{F("Djup/längd", <Num v={e.d ?? e.w ?? 600} onChange={(n) => onChange({ d: n }, "Djup")} />)}{F("Höjd", <Num v={e.h} onChange={(n) => onChange({ h: n }, "Höjd")} />)}</>;
      break;
    case "pipe":
      specific = <>{F("System", <input value={e.system} onChange={(ev) => onChange({ system: ev.target.value }, "System")} />)}{F("DN", <Num v={e.dn} step={1} onChange={(n) => onChange({ dn: n }, "DN")} />)}{F("Beteckning", <input value={e.designation ?? ""} onChange={(ev) => onChange({ designation: ev.target.value }, "Beteckning")} />)}{F("Höjd över nivå", <Num v={e.elevation ?? 0} step={100} onChange={(n) => onChange({ elevation: n }, "Rörhöjd")} />)}{F("Isolering", <Num v={e.insulation ?? 0} onChange={(n) => onChange({ insulation: n }, "Isolering")} />)}</>;
      break;
    case "duct":
      specific = <>{F("System", <input value={e.system} onChange={(ev) => onChange({ system: ev.target.value }, "System")} />)}{F("Form", <select value={e.shape} onChange={(ev) => onChange({ shape: ev.target.value }, "Kanalform")}><option value="rect">{tr("Rektangulär")}</option><option value="round">{tr("Cirkulär")}</option></select>)}{e.shape === "rect" ? <>{F("Bredd", <Num v={e.w ?? 400} onChange={(n) => onChange({ w: n }, "Kanalbredd")} />)}{F("Höjd", <Num v={e.h ?? 200} onChange={(n) => onChange({ h: n }, "Kanalhöjd")} />)}</> : F("Diameter", <Num v={e.d ?? 250} onChange={(n) => onChange({ d: n }, "Diameter")} />)}{F("Höjd över nivå", <Num v={e.elevation ?? 0} step={100} onChange={(n) => onChange({ elevation: n }, "Kanalhöjd")} />)}</>;
      break;
    case "cable_tray": case "conduit":
      specific = <>{F("System", <input value={e.system} onChange={(ev) => onChange({ system: ev.target.value }, "System")} />)}{e.type === "cable_tray" ? <>{F("Bredd", <Num v={e.w} onChange={(n) => onChange({ w: n }, "Bredd")} />)}{F("Höjd", <Num v={e.h} onChange={(n) => onChange({ h: n }, "Höjd")} />)}</> : F("Diameter", <Num v={e.d} onChange={(n) => onChange({ d: n }, "Diameter")} />)}{F("Höjd över nivå", <Num v={e.elevation ?? 0} step={100} onChange={(n) => onChange({ elevation: n }, "Höjd")} />)}</>;
      break;
    case "equipment":
      specific = <>{F("Slag", <input value={e.kind} onChange={(ev) => onChange({ kind: ev.target.value }, "Slag")} />)}{F("System", <input value={e.system ?? ""} onChange={(ev) => onChange({ system: ev.target.value }, "System")} />)}{F("B × D × H", <span className="muted">{e.size.map((v) => Math.round(v)).join(" × ")}</span>)}{F("Anslutningar", <span className="muted">{e.connectors.map((c) => c.name).join(", ") || "–"}</span>)}</>;
      break;
    case "device": case "fitting":
      specific = <>{F("Slag", <input value={e.kind} onChange={(ev) => onChange({ kind: ev.target.value }, "Slag")} />)}{F("System", <input value={e.system ?? ""} onChange={(ev) => onChange({ system: ev.target.value }, "System")} />)}{F("Höjd", <Num v={e.p[0][2]} step={100} onChange={(n) => onChange({ p: [[e.p[0][0], e.p[0][1], n]] }, "Höjd")} />)}</>;
      break;
    case "text": case "mtext":
      specific = <>{<>{F("Text", <input value={e.text} onChange={(ev) => onChange({ text: ev.target.value }, "Text")} />)}{F("Höjd (mm på papper)", <Num v={e.h} step={0.5} onChange={(n) => onChange({ h: n }, "Texthöjd")} />)}{F("Vridning °", <Num v={e.rot ?? 0} step={15} onChange={(n) => onChange({ rot: n }, "Vridning")} />)}</>}{e.type === "text" && <>
        {F("Hänger på", <select value={e.ref?.id ?? ""} onChange={(ev) => onChange({ ref: ev.target.value ? { id: ev.target.value, field: e.ref?.field ?? "name" } : null }, "Text hänger på")}><option value="">{tr("– fri text –")}</option>{doc.entities.filter((x) => x.id !== e.id && x.type !== "text" && x.type !== "underlay").map((x) => <option key={x.id} value={x.id}>{qLabel(x.type)} {x.name ?? x.id}</option>)}</select>)}
        {e.ref && F("Visar", <select value={e.ref.field} onChange={(ev) => onChange({ ref: { ...e.ref, field: ev.target.value as TagField } }, "Text visar")}>{(["name", "number", "area", "length", "system", "dn", "level", "id"] as TagField[]).map((f) => <option key={f} value={f}>{{ name: "namn", number: "nummer", area: "area", length: "längd", system: "system", dn: "DN", level: "nivå", id: "id" }[f]}</option>)}</select>)}
      </>}</>;
      break;
    case "dim":
      specific = <>{F("Avstånd", <Num v={e.off} onChange={(n) => onChange({ off: n }, "Måttavstånd")} />)}{F("Mått", <span className="muted">{e.p.length >= 2 ? fmtMm(Math.hypot(e.p[1][0] - e.p[0][0], e.p[1][1] - e.p[0][1])) : ""}</span>)}</>;
      break;
    case "leader":
      specific = F("Text", <input value={e.text} onChange={(ev) => onChange({ text: ev.target.value }, "Text")} />);
      break;
    case "site":
      specific = F("Slag", <select value={e.kind} onChange={(ev) => onChange({ kind: ev.target.value }, "Slag")}>{["site_boundary", "property_boundary", "road", "path", "footprint", "spot", "other"].map((k) => <option key={k} value={k}>{k}</option>)}</select>);
      break;
    case "underlay":
      specific = <>
        {F("Skala", <span className="muted">{e.scale_state === "VERIFIED" ? "verifierad (läst handling)" : e.scale_state === "CALIBRATED" ? "uppmätt" : "saknas"}</span>)}
        {F("mm per pixel", <Num v={e.mm_per_px ?? null} step={0.01} onChange={(n) => onChange({ mm_per_px: n, scale_state: "CALIBRATED" }, "Underlagets skala")} />)}
        {F("Genomskinlighet", <Num v={Math.round((e.opacity ?? 0.6) * 100)} step={5} min={0} onChange={(n) => onChange({ opacity: Math.max(0, Math.min(1, n / 100)) }, "Underlag")} />)}
        {F("Vridning", <Num v={e.rot ?? 0} step={1} onChange={(n) => onChange({ rot: n }, "Underlag")} />)}
        {F("Kalibrera", <button className="secondary small" onClick={onCalibrate}>{tr("Två punkter")}</button>)}
        {e.source?.filename && F("Källa", <span className="muted small">{e.source.filename}{e.source.page != null ? ` s. ${e.source.page + 1}` : ""}</span>)}
      </>;
      break;
    case "mesh":
      specific = <>
        {F("Fil", <span className="muted small">{e.filename ?? e.asset} ({e.format})</span>)}
        {F("mm per enhet", <Num v={e.scale} step={1} onChange={(n) => onChange({ scale: n }, "Referensens skala")} />)}
        {F("Höjd (z)", <Num v={e.p[0][2]} onChange={(n) => onChange({ p: [[e.p[0][0], e.p[0][1], n]] }, "Referensens höjd")} />)}
        {F("Vridning", <Num v={e.rot ?? 0} step={1} onChange={(n) => onChange({ rot: n }, "Referens")} />)}
        {e.bounds && F("Låda", <span className="muted small">{((e.bounds.max[0] - e.bounds.min[0]) * e.scale / 1000).toFixed(2)} × {((e.bounds.max[2] - e.bounds.min[2]) * e.scale / 1000).toFixed(2)} × {((e.bounds.max[1] - e.bounds.min[1]) * e.scale / 1000).toFixed(2)} m</span>)}
      </>;
      break;
    default: break;
  }
  const isMep = e.type === "pipe" || e.type === "duct" || e.type === "cable_tray" || e.type === "conduit" || e.type === "equipment";
  const conns = isMep ? connections(doc).filter((c) => c.from === e.id || c.to === e.id) : [];
  const other = (c: { from: string; to: string }) => { const id = c.from === e.id ? c.to : c.from; const t = doc.entities.find((x) => x.id === id); return t ? `${t.name || qLabel(t.type)} (${t.id})` : id; };
  return (
    <div className="bcad-list">
      <div className="bcad-kind">{qLabel(e.type)} <span className="muted small">{e.id}</span></div>
      {specific}
      {isMep && F("Ansluter till", <span className="muted small">{conns.length ? conns.map((c) => `${other(c)}${c.via === "tee" ? " (T)" : c.via === "connector" ? " (anslutning)" : ""}`).join(", ") : "inget - änden sitter inte i något"}</span>)}
      {common}
      <p className="muted small">Ursprung: {e.provenance} · version {e.version}{e.updated_at ? ` · ${new Date(e.updated_at).toLocaleString(locale())}` : ""}</p>
    </div>
  );
}

function ToolDefaultsPanel({ tool, defaults, setDefaults, materials }: { tool: ToolId; defaults: ToolDefaults; setDefaults: (f: (d: ToolDefaults) => ToolDefaults) => void; materials: CadDocument["materials"] }) {
  const F = (label: string, node: any) => <div className="bcad-field"><label>{label}</label>{node}</div>;
  const set = (k: keyof ToolDefaults, patch: any) => setDefaults((d) => ({ ...d, [k]: { ...(d[k] as any), ...patch } }));
  const MatSel = (k: keyof ToolDefaults, v: string) => <select value={v} onChange={(ev) => set(k, { material: ev.target.value })}>{materials.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>;
  const head = <p className="muted small">Inget valt. Det här är vad nästa {TOOLS.find((t) => t.id === tool)?.label.toLowerCase() ?? "objekt"} får.</p>;
  switch (tool) {
    case "vagg": case "glasfasad": return <div className="bcad-list">{head}{F("Tjocklek", <Num v={defaults.wall.thickness} onChange={(n) => set("wall", { thickness: n })} />)}{F("Höjd (tom = till nivån ovanför)", <Num v={defaults.wall.height} step={100} onChange={(n) => set("wall", { height: n || null })} />)}{F("Material", MatSel("wall", defaults.wall.material))}{F("Justering", <select value={defaults.wall.alignment} onChange={(ev) => set("wall", { alignment: ev.target.value })}><option value="centre">Centrum</option><option value="left">{tr("Vänster")}</option><option value="right">{tr("Höger")}</option></select>)}</div>;
    case "dorr": return <div className="bcad-list">{head}{F("Bredd", <Num v={defaults.door.width} onChange={(n) => set("door", { width: n })} />)}{F("Höjd", <Num v={defaults.door.height} onChange={(n) => set("door", { height: n })} />)}{F("Slag", <select value={defaults.door.swing} onChange={(ev) => set("door", { swing: ev.target.value })}><option value="left">{tr("Vänster")}</option><option value="right">{tr("Höger")}</option><option value="double">Par</option><option value="sliding">Skjut</option></select>)}</div>;
    case "fonster": return <div className="bcad-list">{head}{F("Bredd", <Num v={defaults.window.width} onChange={(n) => set("window", { width: n })} />)}{F("Höjd", <Num v={defaults.window.height} onChange={(n) => set("window", { height: n })} />)}{F("Bröstning", <Num v={defaults.window.sill} onChange={(n) => set("window", { sill: n })} />)}</div>;
    case "oppning": return <div className="bcad-list">{head}{F("Bredd", <Num v={defaults.opening.width} onChange={(n) => set("opening", { width: n })} />)}{F("Höjd", <Num v={defaults.opening.height} onChange={(n) => set("opening", { height: n })} />)}{F("Underkant", <Num v={defaults.opening.sill} onChange={(n) => set("opening", { sill: n })} />)}</div>;
    case "bjalklag": case "platta": return <div className="bcad-list">{head}{F("Tjocklek", <Num v={defaults.floor.thickness} onChange={(n) => set("floor", { thickness: n })} />)}{F("Material", MatSel("floor", defaults.floor.material))}</div>;
    case "tak": return <div className="bcad-list">{head}{F("Typ", <select value={defaults.roof.kind} onChange={(ev) => set("roof", { kind: ev.target.value })}><option value="flat">Platt</option><option value="pitched">Sadel</option></select>)}{F("Lutning °", <Num v={defaults.roof.slope_deg} step={1} onChange={(n) => set("roof", { slope_deg: n })} />)}{F("Tjocklek", <Num v={defaults.roof.thickness} onChange={(n) => set("roof", { thickness: n })} />)}{F("Material", MatSel("roof", defaults.roof.material))}</div>;
    case "undertak": return <div className="bcad-list">{head}{F("Höjd över nivå", <Num v={defaults.ceiling.height_offset} step={100} onChange={(n) => set("ceiling", { height_offset: n })} />)}{F("Tjocklek", <Num v={defaults.ceiling.thickness} onChange={(n) => set("ceiling", { thickness: n })} />)}</div>;
    case "rum": return <div className="bcad-list">{head}{F("Namn", <input value={defaults.room.name} onChange={(ev) => set("room", { name: ev.target.value })} />)}</div>;
    case "trappa": return <div className="bcad-list">{head}{F("Bredd", <Num v={defaults.stair.width} onChange={(n) => set("stair", { width: n })} />)}{F("Antal steg", <Num v={defaults.stair.risers} step={1} onChange={(n) => set("stair", { risers: Math.max(2, Math.round(n)) })} />)}{F("Stegdjup", <Num v={defaults.stair.tread_d} onChange={(n) => set("stair", { tread_d: n })} />)}</div>;
    case "pelare": return <div className="bcad-list">{head}{F("Bredd", <Num v={(defaults.column.profile as any).w ?? 300} onChange={(n) => set("column", { profile: { kind: "rect", w: n, d: (defaults.column.profile as any).d ?? 300 } })} />)}{F("Djup", <Num v={(defaults.column.profile as any).d ?? 300} onChange={(n) => set("column", { profile: { kind: "rect", w: (defaults.column.profile as any).w ?? 300, d: n } })} />)}{F("Material", MatSel("column", defaults.column.material))}</div>;
    case "balk": return <div className="bcad-list">{head}{F("Bredd", <Num v={(defaults.beam.profile as any).w ?? 300} onChange={(n) => set("beam", { profile: { kind: "rect", w: n, d: (defaults.beam.profile as any).d ?? 500 } })} />)}{F("Höjd", <Num v={(defaults.beam.profile as any).d ?? 500} onChange={(n) => set("beam", { profile: { kind: "rect", w: (defaults.beam.profile as any).w ?? 300, d: n } })} />)}{F("Material", MatSel("beam", defaults.beam.material))}</div>;
    case "grund": return <div className="bcad-list">{head}{F("Typ", <select value={defaults.foundation.kind} onChange={(ev) => set("foundation", { kind: ev.target.value })}><option value="strip">Sula</option><option value="isolated">Punktplint</option><option value="slab">Platta</option></select>)}{F("Bredd", <Num v={defaults.foundation.w} onChange={(n) => set("foundation", { w: n })} />)}{F("Höjd", <Num v={defaults.foundation.h} onChange={(n) => set("foundation", { h: n })} />)}</div>;
    case "ror": return <div className="bcad-list">{head}{F("System", <input value={defaults.pipe.system} onChange={(ev) => set("pipe", { system: ev.target.value })} />)}{F("DN", <Num v={defaults.pipe.dn} step={1} onChange={(n) => set("pipe", { dn: n })} />)}{F("Höjd över nivå", <Num v={defaults.pipe.elevation} step={100} onChange={(n) => set("pipe", { elevation: n })} />)}{F("Material", MatSel("pipe", defaults.pipe.material))}</div>;
    case "kanal": return <div className="bcad-list">{head}{F("System", <input value={defaults.duct.system} onChange={(ev) => set("duct", { system: ev.target.value })} />)}{F("Form", <select value={defaults.duct.shape} onChange={(ev) => set("duct", { shape: ev.target.value })}><option value="rect">{tr("Rektangulär")}</option><option value="round">{tr("Cirkulär")}</option></select>)}{defaults.duct.shape === "rect" ? <>{F("Bredd", <Num v={defaults.duct.w} onChange={(n) => set("duct", { w: n })} />)}{F("Höjd", <Num v={defaults.duct.h} onChange={(n) => set("duct", { h: n })} />)}</> : F("Diameter", <Num v={defaults.duct.d} onChange={(n) => set("duct", { d: n })} />)}{F("Höjd över nivå", <Num v={defaults.duct.elevation} step={100} onChange={(n) => set("duct", { elevation: n })} />)}</div>;
    case "kabelstege": return <div className="bcad-list">{head}{F("Bredd", <Num v={defaults.cable_tray.w} onChange={(n) => set("cable_tray", { w: n })} />)}{F("Höjd", <Num v={defaults.cable_tray.h} onChange={(n) => set("cable_tray", { h: n })} />)}{F("Höjd över nivå", <Num v={defaults.cable_tray.elevation} step={100} onChange={(n) => set("cable_tray", { elevation: n })} />)}</div>;
    case "elror": return <div className="bcad-list">{head}{F("Diameter", <Num v={defaults.conduit.d} onChange={(n) => set("conduit", { d: n })} />)}{F("Höjd över nivå", <Num v={defaults.conduit.elevation} step={100} onChange={(n) => set("conduit", { elevation: n })} />)}</div>;
    case "utrustning": return <div className="bcad-list">{head}{F("Slag", <input value={defaults.equipment.kind} onChange={(ev) => set("equipment", { kind: ev.target.value })} placeholder={tr("pump, LA, WC…")} />)}{F("System", <input value={defaults.equipment.system} onChange={(ev) => set("equipment", { system: ev.target.value })} />)}{F("Bredd", <Num v={defaults.equipment.size[0]} onChange={(n) => set("equipment", { size: [n, defaults.equipment.size[1], defaults.equipment.size[2]] })} />)}{F("Djup", <Num v={defaults.equipment.size[1]} onChange={(n) => set("equipment", { size: [defaults.equipment.size[0], n, defaults.equipment.size[2]] })} />)}{F("Höjd", <Num v={defaults.equipment.size[2]} onChange={(n) => set("equipment", { size: [defaults.equipment.size[0], defaults.equipment.size[1], n] })} />)}</div>;
    case "apparat": return <div className="bcad-list">{head}{F("Slag", <select value={defaults.device.kind} onChange={(ev) => set("device", { kind: ev.target.value })}>{["light", "outlet", "switch", "panel", "air_terminal", "sprinkler_head", "sensor", "other"].map((k) => <option key={k} value={k}>{k}</option>)}</select>)}{F("Höjd", <Num v={defaults.device.elevation} step={100} onChange={(n) => set("device", { elevation: n })} />)}</div>;
    case "text": return <div className="bcad-list">{head}{F("Text", <input value={defaults.text.text} onChange={(ev) => set("text", { text: ev.target.value })} />)}{F("Höjd (mm på papper)", <Num v={defaults.text.h} step={0.5} onChange={(n) => set("text", { h: n })} />)}</div>;
    case "hanvisning": return <div className="bcad-list">{head}{F("Text", <input value={defaults.leader.text} onChange={(ev) => set("leader", { text: ev.target.value })} />)}</div>;
    case "natlinje": return <div className="bcad-list">{head}{F("Beteckning", <input value={defaults.grid.label} onChange={(ev) => set("grid", { label: ev.target.value })} />)}</div>;
    case "terrang": return <div className="bcad-list">{head}{F("Höjd (mm)", <Num v={defaults.terrain.z} step={100} onChange={(n) => set("terrain", { z: n })} />)}</div>;
    default: return <div className="bcad-list">{head}</div>;
  }
}

function SectionSvg({ shapes }: { shapes: SectionShape[] }) {
  if (!shapes.length) return <p className="muted small">{tr("Ingenting i snittet.")}</p>;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of shapes) for (const [x, y] of s.poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const pad = 500; const w = x1 - x0 + 2 * pad, h = y1 - y0 + 2 * pad;
  const fill: Record<string, string> = { wall: "#3a3a3a", curtain_wall: "#9fd3e8", floor: "#8a8f98", roof: "#a5533a", column: "#7048e8", beam: "#7048e8", foundation: "#6b6f75", pipe: "#1f6feb", duct: "#0b7285", cable_tray: "#b58900", conduit: "#b58900", door: "#c8a165", window: "#9fd3e8", stair: "#cfc6b8", ceiling: "#e6dfc8", equipment: "#5c7080" };
  return (
    <svg viewBox={`${x0 - pad} ${-(y1 + pad)} ${w} ${h}`} style={{ width: "100%", background: "#fff", border: "1px solid var(--line)" }}>
      {shapes.map((s, i) => <polygon key={i} points={s.poly.map(([x, y]) => `${x},${-y}`).join(" ")} fill={fill[s.kind] || "#999"} stroke="#222" strokeWidth={w / 400} opacity={s.kind === "window" || s.kind === "curtain_wall" ? 0.6 : 0.95} />)}
      <line x1={x0 - pad} y1={0} x2={x1 + pad} y2={0} stroke="#e8590c" strokeWidth={w / 500} strokeDasharray={`${w / 60} ${w / 120}`} />
    </svg>
  );
}
