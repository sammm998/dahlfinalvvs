"""Ritningen som CAD: PDF → DXF/DWG i verklig skala, med mängdningen inritad på egna lager.

Ordningen är den Dahl bad om: varje blad konverteras först till CAD (geometri, originalets lager, text), och när
bladet är läst ritas varje mätt rör in på ett lager per kategori och beteckning - MÄNGD_<kategori>_<beteckning>_DN<dn>
- med längden utskriven, tvetydiga och onämnda rör på egna lager, komponenter inringade och en mängdtabell bredvid
bladet. Inget av det ändrar mängden: CAD-filen är ett sätt att visa och mäta vidare på samma läsning.

Konverteringen läser PDF:ens egna vektorer (PyMuPDF), inte en bild:
- lager: AutoCAD-plottens lager (OCG) behålls; xref-lager "A-40|LAGER" blir "A-40$0$LAGER" som när AutoCAD binder
- klipp: rektangulära klipp (viewports) respekteras, så det som var bortklippt i PDF:en kommer inte tillbaka
- text: sökbar text blir TEXT; AutoCAD SHX-text (geometri) får sin text ur de dolda "AutoCAD SHX Text"-kommentarerna
- skala: läsningens verifierade skala (measure/scale.py). Saknas den används bladets egen skaltext, och står inte
  heller den någonstans skrivs filen i pappersskala och säger det i lagret PDF_SKALA_KONTROLL
DWG skrivs med LibreDWG (dxf2dwg) där verktyget finns; annars levereras DXF, som AutoCAD öppnar direkt."""
from __future__ import annotations

import io
import math
import os
import re
import shutil
import subprocess
import zipfile

import pymupdf

PT2MM = 25.4 / 72.0
BAD = re.compile(r'[<>/\\":;?*=`,]')

# Kategori ur systembeteckningens början (AMA/BSAB-praxis i svenska VS-handlingar)
CATEGORIES = [
    (re.compile(r"^(VVC|VV|KV|TV|TVV)"), "Tappvatten"),
    (re.compile(r"^(SPR|SP)"), "Sprinkler"),
    (re.compile(r"^(S|SL)\d"), "Spillvatten"),
    (re.compile(r"^(D|DV)\d"), "Dagvatten"),
    (re.compile(r"^DR"), "Dränvatten"),
    (re.compile(r"^(VS|VP|VÅ|VMV|VÄ|V)\d"), "Värme"),
    (re.compile(r"^(KB|KS|KP|KM|KÖ)"), "Kyla"),
    (re.compile(r"^FK"), "Frikyla"),
    (re.compile(r"^(L|TL)\d"), "Tryckluft"),
    (re.compile(r"^(G|NG|GAS)"), "Gas"),
]


def category(system: str | None) -> str:
    s = (system or "").upper().replace(" ", "")
    for rx, name in CATEGORIES:
        if rx.match(s):
            return name
    return "Övrigt"


def layer_name(raw: str | None, fallback: str = "0") -> str:
    if not raw:
        return fallback
    s = BAD.sub("_", raw.replace("|", "$0$")).strip()
    return (s or fallback)[:240]


def _aci(rgb) -> int:
    if rgb is None:
        return 7
    r, g, b = (int(c * 255) for c in rgb[:3])
    table = [(0, 0, 0, 7), (255, 0, 0, 1), (255, 255, 0, 2), (0, 255, 0, 3), (0, 255, 255, 4), (0, 0, 255, 5), (255, 0, 255, 6), (128, 128, 128, 8), (192, 192, 192, 9)]
    return min(table, key=lambda t: (t[0] - r) ** 2 + (t[1] - g) ** 2 + (t[2] - b) ** 2)[3]


def _tc(rgb) -> int:
    if rgb is None:
        return 0
    r, g, b = (max(0, min(255, int(round(c * 255)))) for c in rgb[:3])
    return (r << 16) + (g << 8) + b


def _lw(width_pt: float | None) -> int:
    mm = (width_pt or 0) * PT2MM * 100
    return min([0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211], key=lambda v: abs(v - mm))


def _clip_seg(a, b, c):
    """Liang-Barsky mot rektangeln c = (x0, y0, x1, y1); None om segmentet ligger helt utanför."""
    t0, t1 = 0.0, 1.0
    dx, dy = b[0] - a[0], b[1] - a[1]
    for p, q in ((-dx, a[0] - c[0]), (dx, c[2] - a[0]), (-dy, a[1] - c[1]), (dy, c[3] - a[1])):
        if p == 0:
            if q < 0:
                return None
            continue
        r = q / p
        if p < 0:
            if r > t1:
                return None
            t0 = max(t0, r)
        else:
            if r < t0:
                return None
            t1 = min(t1, r)
    return (a[0] + t0 * dx, a[1] + t0 * dy), (a[0] + t1 * dx, a[1] + t1 * dy)


def _bezier(p0, p1, p2, p3, n=12):
    return [((1 - t) ** 3 * p0[0] + 3 * (1 - t) ** 2 * t * p1[0] + 3 * (1 - t) * t * t * p2[0] + t ** 3 * p3[0],
             (1 - t) ** 3 * p0[1] + 3 * (1 - t) ** 2 * t * p1[1] + 3 * (1 - t) * t * t * p2[1] + t ** 3 * p3[1])
            for t in (i / n for i in range(1, n + 1))]


def _scale_from_text(page) -> float | None:
    """Bladets egen skaltext ("SKALA 1:50", "1:100 (A1)") som pappersskala, i sökbar text eller SHX-kommentar."""
    texts = [page.get_text()]
    for a in page.annots() or []:
        texts.append((a.info or {}).get("content") or "")
    cand = {}
    for t in texts:
        # SHX-text delar ibland talet: "SKALA 1:50 0" är 1:500. Den som står efter ordet SKALA väger tyngst.
        for m in re.finditer(r"(SKALA\s*)?(?<![\d.,])1\s*:\s*(\d{1,4}(?: 0(?![\d]))?)(?!\d)", t, re.I):
            n = int(m.group(2).replace(" ", ""))
            if n in (1, 2, 5, 10, 20, 25, 40, 50, 100, 200, 250, 400, 500, 1000):
                cand[n] = cand.get(n, 0) + (2 if m.group(1) else 1)
    return max(cand, key=cand.get) if cand else None


class SheetCad:
    """Ett blad som DXF i pappersenheter (pt, y uppåt); skalas till verkliga mm när det sparas."""

    def __init__(self, page):
        import ezdxf
        self.page = page
        self.H = page.rect.height          # läsningens koordinater är det visade (vridna) bladets
        self.M = page.rotation_matrix if page.rotation else None
        self.doc = ezdxf.new("R2010", setup=True)
        self.doc.header["$INSUNITS"] = 4
        self.doc.header["$MEASUREMENT"] = 1
        if "PDFTXT" not in self.doc.styles:
            self.doc.styles.new("PDFTXT", dxfattribs={"font": "arial.ttf"})
        self.msp = self.doc.modelspace()
        self.stats = {"linjer": 0, "polylinjer": 0, "fyllningar": 0, "texter": 0, "shx_texter": 0, "lager": 0}

    def _layer(self, name, rgb=None):
        if name not in self.doc.layers:
            self.doc.layers.add(name, color=_aci(rgb))
        return name

    def P(self, x, y):
        """Läsningens (det visade bladets) koordinater till DXF, y uppåt."""
        return (x, self.H - y)

    def B(self, x, y):
        """PDF:ens egna (ovridna) koordinater - vektorer, text, kommentarer - till samma DXF-rum som läsningen."""
        if self.M is not None:
            q = pymupdf.Point(x, y) * self.M
            x, y = q.x, q.y
        return (x, self.H - y)

    def _angle(self, ox, oy, dx, dy):
        a, b = self.B(ox, oy), self.B(ox + dx * 10, oy + dy * 10)
        return math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))

    def convert(self) -> None:
        """Bladets vektorer, text och SHX-text till DXF. Klipp (viewports) respekteras."""
        page = self.page
        clips: list[tuple[int, tuple]] = []
        for d in page.get_drawings(extended=True):
            lvl = d.get("level", 0)
            while clips and clips[-1][0] >= lvl:
                clips.pop()
            if d.get("type") == "clip":
                r = d.get("scissor")
                if r is not None:
                    clips.append((lvl, (r.x0, r.y0, r.x1, r.y1)))
                continue
            if d.get("type") == "group":
                continue
            clip = None
            for _, c in clips:
                clip = c if clip is None else (max(clip[0], c[0]), max(clip[1], c[1]), min(clip[2], c[2]), min(clip[3], c[3]))
            lay = self._layer(layer_name(d.get("layer"), "PDF_" + "-".join(str(int((c or 0) * 255)) for c in (d.get("color") or d.get("fill") or (0, 0, 0)))), d.get("color") or d.get("fill"))
            col = d.get("color") or d.get("fill")
            attrs = {"layer": lay, "color": _aci(col), "true_color": _tc(col), "lineweight": _lw(d.get("width"))}
            # en sträng av punkter per delväg
            paths, cur = [], []
            for it in d.get("items", []):
                k = it[0]
                if k == "l":
                    a, b = (it[1].x, it[1].y), (it[2].x, it[2].y)
                    if cur and abs(cur[-1][0] - a[0]) < 1e-6 and abs(cur[-1][1] - a[1]) < 1e-6:
                        cur.append(b)
                    else:
                        if len(cur) > 1:
                            paths.append(cur)
                        cur = [a, b]
                elif k == "c":
                    a = (it[1].x, it[1].y)
                    pts = _bezier(a, (it[2].x, it[2].y), (it[3].x, it[3].y), (it[4].x, it[4].y))
                    if cur and abs(cur[-1][0] - a[0]) < 1e-6 and abs(cur[-1][1] - a[1]) < 1e-6:
                        cur.extend(pts)
                    else:
                        if len(cur) > 1:
                            paths.append(cur)
                        cur = [a] + pts
                elif k == "re":
                    r = it[1]
                    if len(cur) > 1:
                        paths.append(cur)
                    cur = []
                    paths.append([(r.x0, r.y0), (r.x1, r.y0), (r.x1, r.y1), (r.x0, r.y1), (r.x0, r.y0)])
                elif k == "qu":
                    q = it[1]
                    if len(cur) > 1:
                        paths.append(cur)
                    cur = []
                    paths.append([(q.ul.x, q.ul.y), (q.ur.x, q.ur.y), (q.lr.x, q.lr.y), (q.ll.x, q.ll.y), (q.ul.x, q.ul.y)])
            if len(cur) > 1:
                paths.append(cur)
            if d.get("closePath") and paths and paths[-1][0] != paths[-1][-1]:
                paths[-1].append(paths[-1][0])
            filled = d.get("fill") is not None and d.get("type") in ("f", "fs")
            for pts in paths:
                if filled and not all(c > 0.96 for c in d["fill"][:3]) and len(pts) >= 3 and clip is None:
                    try:
                        h = self.msp.add_hatch(dxfattribs={**attrs, "true_color": _tc(d["fill"]), "color": _aci(d["fill"])})
                        h.paths.add_polyline_path([self.B(x, y) for x, y in pts], is_closed=True)
                        self.stats["fyllningar"] += 1
                    except Exception:
                        pass
                if d.get("type") in ("s", "fs") or d.get("type") is None:
                    parts = [pts] if clip is None else self._clip(pts, clip)
                    for part in parts:
                        if len(part) == 2:
                            self.msp.add_line(self.B(*part[0]), self.B(*part[1]), dxfattribs=attrs)
                            self.stats["linjer"] += 1
                        elif len(part) > 2:
                            self.msp.add_lwpolyline([self.B(x, y) for x, y in part], dxfattribs=attrs)
                            self.stats["polylinjer"] += 1
        # sökbar text
        for b in page.get_text("dict").get("blocks", []):
            for ln in b.get("lines", []):
                dx, dy = ln.get("dir", (1, 0))
                for sp in ln.get("spans", []):
                    t = (sp.get("text") or "").strip()
                    if not t:
                        continue
                    ox, oy = sp.get("origin", (sp["bbox"][0], sp["bbox"][3]))
                    self.msp.add_text(t, height=max(0.3, sp.get("size", 5) * 0.7), rotation=self._angle(ox, oy, dx, dy),
                                      dxfattribs={"layer": self._layer("PDF_TEXT"), "style": "PDFTXT", "insert": self.B(ox, oy)})
                    self.stats["texter"] += 1
        # AutoCAD SHX-text: glyferna är linjer, texten ligger som dold kommentar
        for a in page.annots() or []:
            info = a.info or {}
            c = (info.get("content") or "").strip()
            if not c or (info.get("title") != "AutoCAD SHX Text" and a.type[1] != "FreeText"):
                continue
            r = a.rect
            vert = r.height > r.width * 1.4 and len(c) > 1
            lines = max(1, c.count("\n") + 1)
            size = (r.width if vert else r.height) / lines
            ins = (r.x1 - size * 0.15, r.y1) if vert else (r.x0, r.y1 - (r.height / lines) * 0.15)
            self.msp.add_text(re.sub(r"\s*[\r\n]+\s*", " ", c), height=max(0.3, size * 0.7), rotation=self._angle(*ins, 0, -1) if vert else self._angle(*ins, 1, 0),
                              dxfattribs={"layer": self._layer("PDF_SHX_TEXT", (0.5, 0.5, 0.5)), "style": "PDFTXT", "insert": self.B(*ins)})
            self.stats["shx_texter"] += 1

    @staticmethod
    def _clip(pts, c):
        out, cur = [], None
        for a, b in zip(pts, pts[1:]):
            s = _clip_seg(a, b, c)
            if s is None:
                if cur:
                    out.append(cur); cur = None
                continue
            if cur is None:
                cur = [s[0], s[1]]
            elif abs(cur[-1][0] - s[0][0]) < 1e-6 and abs(cur[-1][1] - s[0][1]) < 1e-6:
                cur.append(s[1])
            else:
                out.append(cur); cur = [s[0], s[1]]
            if s[1] != b:
                out.append(cur); cur = None
        if cur:
            out.append(cur)
        return out

    # ---------------------------------------------------------------- mängdningen på egna lager
    def mark(self, pa) -> list[dict]:
        """Varje mätt rör på lagret MÄNGD_<kategori>_<beteckning>_DN<dn>, längden utskriven vid röret."""
        from .overlays import identity_color, sheet_colors
        colors = sheet_colors(m.pipe.identity.key for m in pa.measures)

        def lay_of(cat, display, dn):
            return layer_name(f"MÄNGD_{cat}_{display}" + (f"_DN{dn}" if dn is not None and f"{dn}" not in (display or "") else ""))

        for m in pa.measures:
            idn = m.pipe.identity
            lay = lay_of(category(idn.system), idn.display, idn.dn)
            col = identity_color(idn.key, colors)
            self._layer(lay, col)
            for pl in m.pipe.points:
                if len(pl) >= 2:
                    self.msp.add_lwpolyline([self.P(x, y) for x, y in pl], dxfattribs={"layer": lay, "true_color": _tc(col), "lineweight": 50})
            longest = max(m.pipe.points, key=lambda pl: sum(math.dist(a, b) for a, b in zip(pl, pl[1:])) if len(pl) > 1 else 0, default=None)
            if longest and len(longest) >= 2 and m.twin_of is None:
                mid = longest[len(longest) // 2 - (1 if len(longest) % 2 == 0 else 0)]
                lbl = idn.display + (f" DN{idn.dn}" if idn.dn is not None and f"{idn.dn}" not in idn.display else "") + (f"  {m.total_m:.1f} m" if m.total_m else "")
                self.msp.add_text(lbl, height=2.2, dxfattribs={"layer": lay, "true_color": _tc(col), "style": "PDFTXT", "insert": self.P(mid[0] + 1.5, mid[1] - 1.5)})
        # Tabellen är läsningens egen mängd (pa.quantities, samma rader som Excel), inte en ny summering: bekräftat
        # för sig, det som ska granskas för sig.
        rows: dict[str, dict] = {}
        for q in getattr(pa, "quantities", None) or []:
            cat = category(q.get("system") or q.get("designation"))
            lay = lay_of(cat, q.get("designation"), q.get("dn"))
            r = rows.setdefault(lay, {"lager": lay, "kategori": cat, "system": q.get("system"), "beteckning": q.get("designation"), "dn": q.get("dn"),
                                      "meter": 0.0, "granska_m": 0.0, "ror": 0, "tillstand": q.get("state")})
            r["meter"] += float(q.get("confirmed_total_m") or 0.0)
            r["granska_m"] += float(q.get("proposed_review_m") or 0.0) + float(q.get("unnamed_review_m") or 0.0) + float(q.get("ambiguous_m") or 0.0)
            r["ror"] += int(q.get("physical_pipe_count") or 0)
            if r["tillstand"] == "CONFIRMED" and q.get("state") != "CONFIRMED":
                r["tillstand"] = q.get("state")
        # tvetydigt och onämnt: syns, men räknas inte
        for state, lay, rgb in (("AMBIGUOUS", "MÄNGD_TVETYDIG_granska", (1.0, 0.55, 0.0)), ("UNOWNED", "MÄNGD_ONÄMND", (0.6, 0.6, 0.6))):
            first = True
            for fk, g in pa.graphs.items():
                for pid, st in ((pa.ownership.prim_states.get(fk) or {}) if getattr(pa, "ownership", None) else {}).items():
                    if st.state != state:
                        continue
                    if first:
                        self._layer(lay, rgb); first = False
                    s = g.prims[pid].seg
                    self.msp.add_line(self.P(s.x0, s.y0), self.P(s.x1, s.y1), dxfattribs={"layer": lay, "true_color": _tc(rgb), "lineweight": 35})
        # komponenter och andra beteckningar ("Alla"): inringade per slag
        comp = {}
        for e in ((getattr(pa, "register", None) or {}).get("entries") or []):
            if e.get("kind") == "ledning":
                continue
            lay = layer_name(f"MÄNGD_{(e.get('kind') or 'okänd').upper()}_{e.get('name') or ''}")
            self._layer(lay, (0.0, 0.5, 0.25))
            for p in e.get("places") or []:
                b = p.get("bbox")
                if b:
                    cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
                    self.msp.add_circle(self.P(cx, cy), radius=max(b[2] - b[0], b[3] - b[1]) * 0.75, dxfattribs={"layer": lay, "true_color": _tc((0.0, 0.5, 0.25))})
            comp[lay] = {"lager": lay, "kategori": "Komponent" if e.get("kind") == "komponent" else (e.get("kind") or "").capitalize(), "beteckning": e.get("name"), "antal": e.get("quantity"), "enhet": e.get("unit")}
        out = sorted(rows.values(), key=lambda r: (r["kategori"], r["beteckning"] or "", r["dn"] or 0)) + sorted(comp.values(), key=lambda r: r["beteckning"] or "")
        self._table(out)
        return out

    def _table(self, rows: list[dict]) -> None:
        """Mängdtabellen till höger om bladet, i bladets egna enheter (skalas med resten)."""
        lay = self._layer("MÄNGD_TABELL", (0, 0, 0))
        x = self.page.rect.width + 20
        y = self.H - 20
        h = 4.0
        self.msp.add_text("MÄNGDNING (ur ritningen, VVS Mängdning)", height=h * 1.3, dxfattribs={"layer": lay, "style": "PDFTXT", "insert": (x, y)})
        y -= h * 2.6
        for r in rows:
            q = f"{r['meter']:.1f} m" if "meter" in r else f"{r.get('antal') or ''} {r.get('enhet') or ''}"
            extra = ""
            if "ror" in r:
                bits = [f"{r['ror']} rör"]
                if r.get("granska_m"):
                    bits.append(f"{r['granska_m']:.1f} m att granska")
                if r.get("tillstand") not in (None, "CONFIRMED"):
                    bits.append(str(r["tillstand"]))
                extra = "  (" + ", ".join(bits) + ")"
            self.msp.add_text(f"{r['kategori']:<12} {r['beteckning'] or ''}{' DN' + str(r['dn']) if r.get('dn') is not None and str(r['dn']) not in (r['beteckning'] or '') else ''}   {q}{extra}",
                              height=h, dxfattribs={"layer": lay, "style": "PDFTXT", "insert": (x, y)})
            y -= h * 1.6

    def save(self, path: str, mm_per_pt: float, note: str | None = None) -> None:
        from ezdxf.math import Matrix44
        m = Matrix44.scale(mm_per_pt, mm_per_pt, 1)
        for e in self.msp:
            try:
                e.transform(m)
            except Exception:
                pass
        if note:
            lay = self._layer("PDF_SKALA_KONTROLL", (1, 0, 0))
            self.msp.add_text(note, height=12 * mm_per_pt, dxfattribs={"layer": lay, "style": "PDFTXT", "true_color": _tc((1, 0, 0)), "insert": (0, -20 * mm_per_pt)})
        self.stats["lager"] = len(self.doc.layers)
        self.doc.saveas(path)


def dxf2dwg_tool() -> str | None:
    return os.environ.get("VVS_DXF2DWG") or shutil.which("dxf2dwg")


def to_dwg(dxf_path: str) -> str | None:
    tool = dxf2dwg_tool()
    if not tool:
        return None
    out = dxf_path[:-4] + ".dwg"
    try:
        subprocess.run([tool, "-y", "-o", out, dxf_path], capture_output=True, timeout=600, check=False)
    except Exception:
        return None
    return out if os.path.exists(out) and os.path.getsize(out) > 1000 else None


class CadWriter:
    """Blad för blad: först konverteras bladet (convert_first), sedan ritas läsningen in (add) och filen sparas.

    Liksom de markerade PDF:erna hålls bara det blad som skrivs i minnet."""

    def __init__(self, pdf_path: str, out_dir: str):
        self.pdf = pymupdf.open(pdf_path)
        self.dir = os.path.join(out_dir, "cad")
        os.makedirs(self.dir, exist_ok=True)
        self.report: dict[int, dict] = {}

    def _name(self, idx: int) -> str:
        return f"blad-{idx + 1:02d}"

    def convert_first(self, progress=None) -> None:
        """Steg 1: varje blad som CAD innan något läses - i bladets skaltext, eller pappersskala om den saknas.
        Filen finns kvar även om läsningen sedan inte blir klar."""
        for i, page in enumerate(self.pdf):
            if progress:
                progress("CONVERTING_DWG")
            sc = SheetCad(page)
            sc.convert()
            n = _scale_from_text(page)
            path = os.path.join(self.dir, self._name(i) + "-konverterad.dxf")
            sc.save(path, PT2MM * (n or 1), None if n else "Skala ej känd: filen är i pappersskala (mm på papperet)")
            self.report[i] = {"blad": i + 1, "konverterad": os.path.basename(path), "skala_text": n, **sc.stats}

    def add(self, pa) -> None:
        """Steg 3: bladet med mängdningen inritad, i läsningens verifierade skala."""
        i = pa.page.info.index
        page = self.pdf[i]
        sc = SheetCad(page)
        sc.convert()
        rows = sc.mark(pa)
        mpp = pa.scale.meters_per_pt if pa.scale and pa.scale.meters_per_pt else None
        if mpp:
            k, note, src = mpp * 1000.0, None, f"läsningens skala ({pa.scale.state})"
        else:
            n = _scale_from_text(page)
            k = PT2MM * (n or 1)
            note = None if n else "Skala ej känd: filen är i pappersskala (mm på papperet)"
            src = f"bladets skaltext 1:{n}" if n else "pappersskala"
        # Läsningens skala mot bladets egen skaltext: skiljer de sig syns det i filen, inte bara i rapporten. Ett
        # blad utskrivet i annan storlek än det ritades i, eller en skalstock som hör till en nyckelplan, ger
        # annars en CAD-fil som ser rätt ut och mäter fel.
        n_text = _scale_from_text(page)
        warn = None
        if mpp and n_text and pa.scale.state != "VERIFIED" and abs(k / PT2MM / n_text - 1) > 0.15:
            warn = (f"KONTROLLERA SKALAN: läsningen mätte i 1:{k / PT2MM:.0f} ({pa.scale.reason}), "
                    f"bladet anger 1:{n_text}. Mät ett känt mått innan filen används.")
            note = (note + " | " if note else "") + warn
        path = os.path.join(self.dir, self._name(i) + "-mangd.dxf")
        sc.save(path, k, note)
        # den rena konverteringen skrivs om i samma skala, så båda filerna mäter lika
        base = SheetCad(page)
        base.convert()
        base.save(os.path.join(self.dir, self._name(i) + "-konverterad.dxf"), k, note)
        rep = self.report.setdefault(i, {"blad": i + 1})
        rep.update({"mangd": os.path.basename(path), "skala": round(k / PT2MM, 1), "skalkalla": src, "skalvarning": warn, "kategorier": rows, **{f"mangd_{a}": b for a, b in sc.stats.items()}})

    replace = add

    def close(self) -> dict[str, str]:
        import json
        files = sorted(f for f in os.listdir(self.dir) if f.endswith(".dxf"))
        dwg = []
        for f in files:
            p = to_dwg(os.path.join(self.dir, f))
            if p:
                dwg.append(os.path.basename(p))
        out: dict[str, str] = {}
        for kind, names in (("dxf", files), ("dwg", dwg)):
            if not names:
                continue
            zp = os.path.join(self.dir, f"ritningar-{kind}.zip")
            with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED) as z:
                for n in names:
                    z.write(os.path.join(self.dir, n), n)
            out[kind] = zp
        rp = os.path.join(self.dir, "cad-rapport.json")
        with open(rp, "w", encoding="utf-8") as fh:
            json.dump({"dwg_verktyg": bool(dxf2dwg_tool()), "blad": [self.report[k] for k in sorted(self.report)]}, fh, ensure_ascii=False, indent=1, default=str)
        out["rapport"] = rp
        self.pdf.close()
        return out
