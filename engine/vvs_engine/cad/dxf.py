"""En CAD-fil (DXF) som ritning att mängda.

Mängningen läser en ritnings linjer, text och lager. En PDF bär dem som de plottades: lagren bara om plottern
tog med dem, texten ibland som streck eller med en trasig teckentabell, och skalan bara som en stämpel att tyda.
En DXF bär dem som de ritades - och det är skälet att ta emot den:

* **Skalan är exakt.** Filen säger sin enhet ($INSUNITS) och geometrin läggs ut i en skala vi själva väljer.
  Hur många meter en punkt är står då inte på en stämpel att läsa, utan följer av hur sidan byggdes. Det skrivs
  i PDF:ens metadata och mängningen tar det därifrån (`cad_scale`).
* **Lagren är konsultens egna.** Varje CAD-lager blir ett lager i sidan med samma namn.
* **Texten är text.** TEXT, MTEXT, attribut och måttsättningens siffror skrivs som tecken, inte som streck, så
  "VS1 25" läses som det står.
* **Blocken räknas.** Varje blockreferens (en radiator, en ventil) räknas per blocknamn och med sina attribut,
  och linjelängden summeras per lager. Det står i en egen förteckning (`inventory`) bredvid mängden - det är
  vad filen säger, inte en tolkning.

Sidan som byggs är resten av mängningens vanliga underlag: samma läsning, samma granskning, samma markeringar.
Det finns alltså ingen andra mängning för CAD som kan glida isär från den första.

Det som inte följer med säger förteckningen själv: externa referenser (XREF) som inte är bundna, lager som är
avstängda eller frysta, och objekt långt utanför ritningens yta.
"""
from __future__ import annotations

import io
import math
import re
import statistics
from collections import Counter, defaultdict
from typing import Any, Iterable

MM_PER_PT = 25.4 / 72.0
# $INSUNITS → millimeter per ritningsenhet. 0 är "enhetslös" och avgörs av ritningens storlek.
INSUNITS_MM = {1: 25.4, 2: 304.8, 4: 1.0, 5: 10.0, 6: 1000.0, 14: 100.0}
INSUNITS_NAME = {1: "tum", 2: "fot", 4: "mm", 5: "cm", 6: "m", 14: "dm"}
# skalor en svensk installationsritning ritas i
STANDARD_RATIOS = (1, 2, 5, 10, 20, 25, 50, 75, 100, 200, 250, 400, 500, 1000, 2000)
# en text på en plottad installationsritning är 1,8-3,5 mm hög; 2,5 mm är det vanliga
PAPER_TEXT_MM = 2.5
# CAD:ens texthöjd är versalhöjden; en PDF:s teckenstorlek är hela kägeln. Sidans typsnitt (cad/font.py) har
# versaler på 0,718 kägel.
CAP_HEIGHT = 0.718
MARGIN_MM = 10.0
MAX_PAGE_MM = 5000.0           # PDF:ens egen gräns är 14 400 pt ≈ 5 080 mm
SCALE_TEXT = re.compile(r"(?<![\d:])1\s*:\s*(\d{1,4})(?![\d:])")
KEYWORD = "vvs-cad"


class CadReadError(ValueError):
    """Filen gick inte att läsa som DXF; meddelandet är skrivet för den som laddade upp den."""


def _ezdxf():
    try:
        import ezdxf  # noqa: F401
        from ezdxf import recover  # noqa: F401
    except ImportError as e:              # pragma: no cover - installeras med tjänsten
        raise CadReadError("Läsaren för DXF saknas på servern (ezdxf).") from e
    import ezdxf
    return ezdxf


def read_dxf(data: bytes):
    """Läser text- och binär-DXF. `recover` tål det CAD-program brukar slarva med (saknade tabeller, fel
    ordning) och rättar det det kan - det läses hellre än att avvisas för en formalitet."""
    ezdxf = _ezdxf()
    from ezdxf import recover
    if data[:6] == b"AC10" or data[:4] == b"AC10":
        raise CadReadError("Filen är en DWG, inte en DXF.")
    try:
        doc, auditor = recover.read(io.BytesIO(data))
    except ezdxf.DXFStructureError as e:
        raise CadReadError(f"Filen är ingen läsbar DXF ({e}).") from e
    except Exception as e:                                      # noqa: BLE001
        raise CadReadError(f"Filen gick inte att läsa som DXF ({type(e).__name__}).") from e
    return doc, auditor


# ---------------------------------------------------------------------------------------------------- vandring

def _layer_of(e, parent: str | None) -> str:
    lay = e.dxf.get("layer", "0") or "0"
    return parent if (lay == "0" and parent) else lay


def walk(entities: Iterable, parent_layer: str | None = None, depth: int = 0, top: bool = True):
    """Varje objekt i modellen med sitt verkliga lager, med blockens innehåll utlagt på plats.

    Ger (slag, objekt, lager, blocknamn-kedja). Ett objekt på lager 0 i ett block tar blockets lager - så ritar
    CAD-programmet det. Blockreferenser, måttsättningar och proxy-objekt (MagiCAD, AutoCAD MEP) läggs ut i sina
    delar; deras delar är redan förflyttade till var referensen står."""
    for e in entities:
        t = e.dxftype()
        lay = _layer_of(e, parent_layer)
        if t == "INSERT":
            yield ("insert", e, lay, top)
            for a in getattr(e, "attribs", []) or []:
                if not getattr(a, "is_invisible", False):
                    yield ("text", a, _layer_of(a, lay), False)
            if depth < 8:
                try:
                    inner = list(e.virtual_entities())
                except Exception:                                # noqa: BLE001 - ett trasigt block hoppas över
                    inner = []
                yield from walk(inner, lay, depth + 1, top=False)
        elif t in ("DIMENSION", "ARC_DIMENSION", "LARGE_RADIAL_DIMENSION", "ACAD_PROXY_ENTITY", "MULTILEADER",
                   "MLEADER", "ACAD_TABLE", "LEADER"):
            if t == "LEADER":
                yield ("geom", e, lay, top)
                continue
            try:
                inner = list(e.virtual_entities())
            except Exception:                                    # noqa: BLE001
                inner = []
            yield from walk(inner, lay, depth + 1, top=False)
        elif t in ("TEXT", "MTEXT", "ATTRIB"):
            yield ("text", e, lay, top)
        else:
            yield ("geom", e, lay, top)


# ---------------------------------------------------------------------------------------------------- text

def _wcs(e, p):
    try:
        return e.ocs().to_wcs(p)
    except Exception:                                            # noqa: BLE001
        return p


def text_items(e) -> list[dict]:
    """En text som tecken: rader med baslinjens startpunkt (WCS), höjd (ritningsenheter) och vinkel (grader,
    moturs). Justeringen räknas om till vänsterjusterad baslinje, så att sidan kan skriva den rakt av."""
    t = e.dxftype()
    out: list[dict] = []
    if t in ("TEXT", "ATTRIB", "ATTDEF"):
        s = e.plain_text().strip()
        h = float(e.dxf.get("height", 0) or 0)
        if not s or h <= 0:
            return out
        rot = float(e.dxf.get("rotation", 0) or 0)
        halign = int(e.dxf.get("halign", 0) or 0)
        valign = int(e.dxf.get("valign", 0) or 0)
        p = e.dxf.insert
        if (halign or valign) and halign not in (3, 5):          # 3 ALIGNED och 5 FIT använder insättningspunkten
            p = e.dxf.get("align_point", p) or p
        w = _text_width(s, h) * float(e.dxf.get("width", 1) or 1)
        dx = {0: 0.0, 1: -w / 2, 2: -w, 4: -w / 2}.get(halign, 0.0)
        dy = {0: 0.0, 1: 0.0, 2: -h / 2, 3: -h}.get(valign, 0.0)
        p = _wcs(e, p)
        c, si = math.cos(math.radians(rot)), math.sin(math.radians(rot))
        out.append({"text": s, "x": p.x + dx * c - dy * si, "y": p.y + dx * si + dy * c, "h": h, "rot": rot})
    elif t == "MTEXT":
        h = float(e.dxf.get("char_height", 0) or 0)
        if h <= 0:
            return out
        try:
            lines = [ln.strip() for ln in e.plain_text(split=True)]
        except Exception:                                        # noqa: BLE001
            return out
        lines = [ln for ln in lines if ln]
        if not lines:
            return out
        try:
            rot = float(e.get_rotation())
        except Exception:                                        # noqa: BLE001
            rot = float(e.dxf.get("rotation", 0) or 0)
        ap = int(e.dxf.get("attachment_point", 1) or 1)
        pitch = h * 5.0 / 3.0 * float(e.dxf.get("line_spacing_factor", 1) or 1)
        block_h = h + pitch * (len(lines) - 1)
        col, row = (ap - 1) % 3, (ap - 1) // 3                   # 0 vänster/1 mitten/2 höger; 0 topp/1 mitt/2 botten
        top = {0: 0.0, 1: block_h / 2, 2: block_h}[row]           # hur långt över punkten blockets överkant ligger
        p = e.dxf.insert
        c, si = math.cos(math.radians(rot)), math.sin(math.radians(rot))
        for i, ln in enumerate(lines):
            w = _text_width(ln, h)
            dx = {0: 0.0, 1: -w / 2, 2: -w}[col]
            dy = top - h - i * pitch                             # baslinjen för rad i
            out.append({"text": ln, "x": p.x + dx * c - dy * si, "y": p.y + dx * si + dy * c, "h": h, "rot": rot})
    return out


def _text_width(s: str, h: float) -> float:
    from .font import text_width
    return text_width(s, h / CAP_HEIGHT)


# ---------------------------------------------------------------------------------------------------- enhet och skala

def units(doc, extent: float) -> tuple[float, str, str | None]:
    """(mm per enhet, enhetens namn, antagande). Saknar filen enhet avgör storleken: en byggnad är tiotals
    meter, så en ritning under 3 000 enheter bred är ritad i meter och en större i millimeter."""
    code = int(doc.header.get("$INSUNITS", 0) or 0)
    if code in INSUNITS_MM:
        return INSUNITS_MM[code], INSUNITS_NAME[code], None
    if extent and extent < 3000:
        return 1000.0, "m", "Filen anger ingen enhet; ritningen är under 3 000 enheter stor och antas vara ritad i meter."
    return 1.0, "mm", "Filen anger ingen enhet; den antas vara ritad i millimeter."


def _snap(r: float) -> int:
    return min(STANDARD_RATIOS, key=lambda s: abs(math.log(s) - math.log(max(r, 1e-6))))


def layout_ratio(doc, mm_per_unit: float) -> tuple[int, str] | None:
    """Plotskalan konsulten själv satte: ritningsbladens (layoutens) visningsfönster säger hur stor en bit av
    modellen är på papperet. Den skalan har mängningens mått på text och linjer ritats för."""
    votes: Counter = Counter()
    names: dict[int, str] = {}
    for lay in doc.layouts:
        if lay.is_modelspace:
            continue
        try:
            inch = int(lay.dxf_layout.dxf.get("plot_paper_units", 1) or 0) == 0
        except Exception:                                        # noqa: BLE001
            inch = False
        paper_mm = 25.4 if inch else 1.0
        for vp in lay.viewports():
            if int(vp.dxf.get("id", 2) or 2) == 1:               # fönster 1 är bladet självt
                continue
            hp, wp = float(vp.dxf.get("height", 0) or 0), float(vp.dxf.get("width", 0) or 0)
            hm = float(vp.dxf.get("view_height", 0) or 0)
            if hp <= 1 or hm <= 0:
                continue
            raw = hm * mm_per_unit / (hp * paper_mm)
            if not (5 <= raw <= 5000):
                continue
            snap = _snap(raw)
            r = snap if abs(snap - raw) / raw < 0.03 else int(round(raw))
            votes[r] += wp * hp
            names.setdefault(r, lay.name)
    if not votes:
        return None
    r, _ = votes.most_common(1)[0]
    return r, f"ritningsbladets visningsfönster ({names[r]}: 1:{r})"


def header_ratio(doc, mm_per_unit: float) -> tuple[int, str] | None:
    """Skalan ritaren arbetade i, som filens inställningar säger den: annoteringsskalan ($CANNOSCALEVALUE, t.ex.
    0,02 för 1:50 i en ritning i mm), och annars måttsättnings- och linjetypsskalan ($DIMSCALE, $LTSCALE) när de
    är samma standardskala - så ställer man in en ritning som plottas i den skalan."""
    h = doc.header
    try:
        v = float(h.get("$CANNOSCALEVALUE", 0) or 0)
    except (TypeError, ValueError):
        v = 0.0
    if v > 0 and abs(v - 1) > 1e-9:                              # 1:1 är vad en ny ritning har: ingen har valt
        raw = mm_per_unit / v
        if 5 <= raw <= 5000:
            r = _snap(raw) if abs(_snap(raw) - raw) / raw < 0.03 else int(round(raw))
            return r, f"filens annoteringsskala ({h.get('$CANNOSCALE', '') or f'1:{r}'})"
    try:
        dim, lt = float(h.get("$DIMSCALE", 1) or 1), float(h.get("$LTSCALE", 1) or 1)
    except (TypeError, ValueError):
        return None
    for val in (dim,):
        if val > 1 and abs(val - lt) / val < 0.01 and int(round(val)) in STANDARD_RATIOS:
            return int(round(val)), f"filens mått- och linjetypsskala (1:{int(round(val))})"
    return None


def choose_ratio(texts: list[dict], mm_per_unit: float, span_mm: float, given: int | None = None,
                 plotted: tuple[int, str] | None = None) -> tuple[int, str]:
    """Vilken skala sidan läggs ut i. Skalan påverkar inte en enda meter - den är exakt hur den än väljs - men
    sidans storlek, och mängningen är inställd på hur en plottad ritning ser ut: texter på ett par millimeter,
    rör ett par millimeter breda.

    Den som laddade upp kan ange den. Annars plotskalan i ritningsbladet (`layout_ratio`). Annars är det
    texternas höjd som avgör: en plottad text är 2,5 mm, och
    modellens texter är ritade för den skala ritningen plottas i. En skaltext på ritningen ("1:50") används
    när den stämmer med texterna - den kan lika gärna sitta på en detalj som på planen. Utan text: så att
    ritningen ryms på en A0."""
    if given:
        return int(given), f"angiven vid uppladdningen (1:{int(given)})"
    if plotted:
        return plotted
    stamps = Counter()
    for t in texts:
        for m in SCALE_TEXT.finditer(t["text"]):
            r = int(m.group(1))
            if r in STANDARD_RATIOS and r >= 10:
                stamps[r] += 1
    hs = sorted(t["h"] * mm_per_unit for t in texts if t["h"] > 0)
    if len(hs) >= 5:
        med = statistics.median(hs)
        est = med / PAPER_TEXT_MM
        close = [r for r in stamps if 1 / 1.6 <= r / est <= 1.6]
        if close:
            r = max(close, key=lambda x: stamps[x])
            return r, f"ritningens skaltext (1:{r}), som stämmer med texternas höjd"
        r = _snap(est)
        if r >= 10:
            return r, f"texternas höjd ({med:.0f} mm i modellen ≈ {PAPER_TEXT_MM} mm på papper vid 1:{r})"
    if stamps:
        r, _ = stamps.most_common(1)[0]
        return r, f"ritningens skaltext (1:{r})"
    r = next((s for s in STANDARD_RATIOS if s >= 10 and span_mm / s <= 1189 - 2 * MARGIN_MM), STANDARD_RATIOS[-1])
    return r, f"så att ritningen ryms på en A0 (1:{r})"


def meters_per_pt(ratio: float) -> float:
    return ratio * MM_PER_PT / 1000.0


def cad_scale(metadata: dict | None) -> dict | None:
    """Skalan en sida byggd härifrån bär i sin metadata, eller None för en vanlig PDF."""
    kw = (metadata or {}).get("keywords") or ""
    if KEYWORD not in kw:
        return None
    vals = dict(re.findall(r"(\w+)=([^\s;]+)", kw))
    try:
        ratio = float(vals["ratio"])
    except (KeyError, ValueError):
        return None
    return {"ratio": ratio, "meters_per_pt": meters_per_pt(ratio), "units": vals.get("units", ""),
            "source": vals.get("source", "dxf")}


_PDF_SCALE_CACHE: dict[str, dict | None] = {}


def cad_scale_of_pdf(path: str | None) -> dict | None:
    """Samma sak läst ur filen; frågas en gång per fil och läsning."""
    if not path:
        return None
    if path in _PDF_SCALE_CACHE:
        return _PDF_SCALE_CACHE[path]
    found = None
    try:
        import pymupdf
        with pymupdf.open(path) as d:
            found = cad_scale(d.metadata)
    except Exception:                                            # noqa: BLE001
        found = None
    if len(_PDF_SCALE_CACHE) > 256:
        _PDF_SCALE_CACHE.clear()
    _PDF_SCALE_CACHE[path] = found
    return found


# ---------------------------------------------------------------------------------------------------- ytan

def _bbox_of(e):
    from ezdxf import bbox
    try:
        b = bbox.extents([e], fast=True)
        if b.has_data:
            return (b.extmin.x, b.extmin.y, b.extmax.x, b.extmax.y)
    except Exception:                                            # noqa: BLE001
        pass
    return None


def drawing_area(msp, visible_layer) -> tuple[tuple[float, float, float, float] | None, list, int]:
    """Ritningens yta, de objekt som ligger på den, och hur många som inte gör det.

    Ett streck en kilometer bort - kvar från en gammal insättningspunkt - gör annars sidan hundra gånger större
    än ritningen. Kärnan är rutan som rymmer objektens mitter från tionde till nittionde percentilen; ytan är
    kärnan med två gånger dess storlek runt om, och det som ligger helt utanför tas inte med och räknas."""
    items = []
    for e in msp:
        if not visible_layer(e.dxf.get("layer", "0")):
            continue
        b = _bbox_of(e)
        if b and all(math.isfinite(v) for v in b):
            items.append((e, b))
    if not items:
        return None, [], 0
    xs = sorted((b[0] + b[2]) / 2 for _, b in items)
    ys = sorted((b[1] + b[3]) / 2 for _, b in items)

    def q(v, f):
        return v[min(len(v) - 1, max(0, int(round(f * (len(v) - 1)))))]
    lo_x, hi_x, lo_y, hi_y = q(xs, 0.1), q(xs, 0.9), q(ys, 0.1), q(ys, 0.9)
    pad = 2.0 * max(hi_x - lo_x, hi_y - lo_y, 1.0)
    core = (lo_x - pad, lo_y - pad, hi_x + pad, hi_y + pad)
    inside = [(e, b) for e, b in items if b[2] >= core[0] and b[0] <= core[2] and b[3] >= core[1] and b[1] <= core[3]]
    full = (min(b[0] for _, b in inside), min(b[1] for _, b in inside),
            max(b[2] for _, b in inside), max(b[3] for _, b in inside))
    return full, [e for e, _ in inside], len(items) - len(inside)


# ---------------------------------------------------------------------------------------------------- sidan

def _num(v: float) -> str:
    return f"{v:.3f}".rstrip("0").rstrip(".") or "0"


def _pdf_string(t: str) -> str:
    raw = t.encode("cp1252", errors="replace")
    return "(" + raw.decode("latin-1").replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") + ")"


class _PageWriter:
    """Skriver sidans innehåll direkt som PDF-operatorer, ett objekt i taget, och lämnar över allt i ett svep.

    Ett objekt i CAD blir en väg i sidan, inramad i sitt lager (/OC … BDC … EMC) - så som en CAD-plott skriver
    det, och så som mängningens läsare hittar lagret. PDF-bibliotekets egna ritverktyg letar igenom hela sidan
    för varje anrop; på en ritning med 40 000 objekt blev det tiotals minuter. Här byggs strömmen som text.

    Koordinaterna är sidans egna (origo nere till vänster, y uppåt) - samma riktning som modellens, så inget
    behöver vändas. Ger ezdxf:s rit-del (BackendInterface) det den frågar efter."""

    def __init__(self, T):
        self.T = T
        self.ops: list[str] = []
        self.layers: dict[str, str] = {}                         # CAD-lager → resursnamn
        self.n_paths = 0

    # ezdxf BackendInterface
    def configure(self, config):
        pass

    def enter_entity(self, entity, properties):
        pass

    def exit_entity(self, entity):
        pass

    def set_background(self, color):
        pass

    def clear(self):
        pass

    def finalize(self):
        pass

    def draw_image(self, image_data, properties):
        pass

    def oc(self, layer: str) -> str:
        name = self.layers.get(layer)
        if name is None:
            name = self.layers[layer] = f"L{len(self.layers)}"
        return name

    @staticmethod
    def _rgb(props) -> tuple[float, float, float]:
        c = props.color or "#000000"
        try:
            r, g, b = int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16)
        except ValueError:
            return (0.0, 0.0, 0.0)
        if r > 245 and g > 245 and b > 245:                     # vitt på vitt papper ritas svart, som en plott
            return (0.0, 0.0, 0.0)
        return (r / 255, g / 255, b / 255)

    def _emit(self, body: list[str], props, fill: bool) -> None:
        if not body:
            return
        r, g, b = self._rgb(props)
        lw = props.lineweight if props.lineweight and props.lineweight > 0 else 0.25
        col = f"{_num(r)} {_num(g)} {_num(b)}"
        head = f"/OC /{self.oc(props.layer)} BDC q " + (f"{col} rg" if fill else f"{col} RG {_num(max(0.05, lw) / MM_PER_PT)} w")
        self.ops.append(head + " " + " ".join(body) + (" f Q EMC" if fill else " S Q EMC"))
        self.n_paths += 1

    def _pt(self, v) -> str:
        x, y = self.T(v.x, v.y)
        return f"{_num(x)} {_num(y)}"

    def _path_ops(self, path, close: bool) -> list[str]:
        from ezdxf.path import Command
        out = [self._pt(path.start) + " m"]
        start = path.start
        for cmd in path.commands():
            end = cmd.end
            if cmd.type == Command.MOVE_TO:
                if close:
                    out.append("h")
                out.append(self._pt(end) + " m")
            elif cmd.type == Command.LINE_TO:
                out.append(self._pt(end) + " l")
            elif cmd.type == Command.CURVE3_TO:              # kvadratisk → kubisk
                c1 = start + (cmd.ctrl - start) * (2 / 3)
                c2 = end + (cmd.ctrl - end) * (2 / 3)
                out.append(f"{self._pt(c1)} {self._pt(c2)} {self._pt(end)} c")
            elif cmd.type == Command.CURVE4_TO:
                out.append(f"{self._pt(cmd.ctrl1)} {self._pt(cmd.ctrl2)} {self._pt(end)} c")
            start = end
        if close:
            out.append("h")
        return out

    def draw_point(self, pos, props):
        p = self._pt(pos)
        self._emit([f"{p} m {p} l"], props, False)

    def draw_line(self, start, end, props):
        self._emit([f"{self._pt(start)} m {self._pt(end)} l"], props, False)

    def draw_solid_lines(self, lines, props):
        self._emit([f"{self._pt(a)} m {self._pt(b)} l" for a, b in lines], props, False)

    def draw_path(self, path, props):
        if len(path):
            self._emit(self._path_ops(path, False), props, False)

    def draw_filled_paths(self, paths, props):
        body = [op for p in paths if len(p) for op in self._path_ops(p, True)]
        self._emit(body, props, True)

    def draw_filled_polygon(self, points, props):
        v = list(points.vertices()) if hasattr(points, "vertices") else list(points.to_list())
        if len(v) >= 3:
            self._emit([self._pt(v[0]) + " m"] + [self._pt(p) + " l" for p in v[1:]] + ["h"], props, True)

    def text(self, it: dict, k: float) -> bool:
        fs = it["h"] * k / CAP_HEIGHT
        if fs < 0.5:
            return False
        x, y = self.T(it["x"], it["y"])
        a = math.radians(it["rot"])
        c, s = math.cos(a) * fs, math.sin(a) * fs
        self.ops.append(f"/OC /{self.oc(it['layer'])} BDC BT 0 0 0 rg /F1 1 Tf {_num(c)} {_num(s)} {_num(-s)} {_num(c)} "
                        f"{_num(x)} {_num(y)} Tm {_pdf_string(it['text'])} Tj ET EMC")
        return True

    def write(self, pdf, page) -> None:
        """Lagren, typsnittet och innehållet in i sidan."""
        props = []
        for layer, name in self.layers.items():
            props.append(f"/{name} {pdf.add_ocg(layer or '0', on=True)} 0 R")
        from .font import add_font
        font = add_font(pdf)
        pdf.xref_set_key(page.xref, "Resources",
                         f"<< /Font << /F1 {font} 0 R >> /Properties << {' '.join(props)} >> >>")
        cx = pdf.get_new_xref()
        pdf.update_object(cx, "<< >>")
        pdf.update_stream(cx, "\n".join(self.ops).encode("latin-1"))
        pdf.xref_set_key(page.xref, "Contents", f"{cx} 0 R")


def _geom_length(e) -> float:
    t = e.dxftype()
    if t not in ("LINE", "LWPOLYLINE", "POLYLINE", "ARC", "SPLINE", "ELLIPSE"):
        return 0.0
    try:
        from ezdxf import path as ezpath
        pts = list(ezpath.make_path(e).flattening(distance=0.01))
    except Exception:                                            # noqa: BLE001
        return 0.0
    return sum(math.dist((a.x, a.y), (b.x, b.y)) for a, b in zip(pts, pts[1:]))


def _block_name(ins) -> str:
    """Blocknamnet ritaren valde. Ett dynamiskt block refereras som en anonym kopia ("*U12"); originalets namn
    står i kopians AcDbBlockRepBTag."""
    name = ins.dxf.get("name", "") or ""
    if not name.startswith("*U"):
        return name
    try:
        br = ins.doc.blocks.get(name).block_record
        if br.has_xdata("AcDbBlockRepBTag"):
            for code, val in br.get_xdata("AcDbBlockRepBTag"):
                if code == 1005:
                    orig = ins.doc.entitydb.get(val)
                    if orig is not None:
                        return orig.dxf.name
    except Exception:                                            # noqa: BLE001
        pass
    return name


def dxf_to_pdf(data: bytes, filename: str = "ritning.dxf", ratio: int | None = None,
               source: str = "dxf") -> tuple[bytes, dict[str, Any]]:
    """DXF-filen som en PDF-sida att mängda, och en förteckning över vad filen själv säger.

    Förteckningen: enhet och skala (och varifrån de kom), lagren med antal objekt och ritad linjelängd i meter,
    blocken med antal och attributvärden, och det som inte kom med."""
    import pymupdf
    ezdxf = _ezdxf()
    from ezdxf.addons.drawing.config import (BackgroundPolicy, ColorPolicy, Configuration, HatchPolicy,
                                             LineweightPolicy, TextPolicy)
    from ezdxf.addons.drawing.frontend import Frontend
    from ezdxf.addons.drawing.properties import RenderContext

    doc, auditor = read_dxf(data)
    msp = doc.modelspace()
    layer_state: dict[str, dict] = {}
    for lay in doc.layers:
        nm = lay.dxf.name
        layer_state[nm] = {"off": bool(lay.is_off()), "frozen": bool(lay.is_frozen()),
                           "color": int(lay.dxf.get("color", 7) or 7)}

    def visible(name: str) -> bool:
        st = layer_state.get(name)
        return not st or not (st["off"] or st["frozen"])

    area, kept, n_outside = drawing_area(msp, visible)
    kept_ids = {id(e) for e in kept}
    if area is None:
        raise CadReadError("Modellen i DXF-filen är tom: det finns inget synligt att mängda.")
    span = max(area[2] - area[0], area[3] - area[1])
    mm_per_unit, unit_name, unit_assumed = units(doc, span)

    # en vandring: text, block och längder per lager
    texts: list[dict] = []
    per_layer: dict[str, dict] = defaultdict(lambda: {"n": 0, "length_m": 0.0, "n_text": 0, "n_blocks": 0})
    blocks: dict[str, dict] = {}
    in_area = lambda x, y: area[0] <= x <= area[2] and area[1] <= y <= area[3]   # noqa: E731
    hidden_top = [e for e in msp if not visible(e.dxf.get("layer", "0"))]
    for kind, e, lay, top in walk(kept + hidden_top):
        st = per_layer[lay]
        if kind == "text":
            if not visible(lay):
                continue
            for it in text_items(e):
                if in_area(it["x"], it["y"]):
                    it["layer"] = lay
                    texts.append(it)
                    st["n_text"] += 1
        elif kind == "insert":
            name = _block_name(e)
            b = blocks.setdefault(name, {"name": name, "count": 0, "nested": 0, "layers": Counter(),
                                         "attribs": defaultdict(Counter)})
            if top:
                b["count"] += 1
            else:
                b["nested"] += 1
            b["layers"][lay] += 1
            st["n_blocks"] += 1
            for a in getattr(e, "attribs", []) or []:
                tag = (a.dxf.get("tag", "") or "").strip()
                val = (a.dxf.get("text", "") or "").strip()
                if tag and val:
                    b["attribs"][tag][val] += 1
        else:
            st["n"] += 1
            st["length_m"] += _geom_length(e) * mm_per_unit / 1000.0

    from_file = layout_ratio(doc, mm_per_unit) or header_ratio(doc, mm_per_unit)
    r, ratio_reason = choose_ratio(texts, mm_per_unit, span * mm_per_unit, ratio, from_file)
    # Bara en skala som filen själv säger, eller som någon angett, är säker. En uppskattning ur texthöjd eller
    # skaltext ska bekräftas: mängningen är inställd på en plott, och läggs sidan ut i fel skala blir rör och
    # ledare fel stora på papperet (en plan som läses rätt i 1:500 gav inga meter alls i 1:200).
    ratio_estimated = not (ratio or from_file)
    while (span * mm_per_unit / r) > MAX_PAGE_MM - 2 * MARGIN_MM:
        bigger = [s for s in STANDARD_RATIOS if s > r]
        if not bigger:
            break
        r = bigger[0]
        ratio_reason += f"; förstorad till 1:{r} för att rymmas på en sida"
    k = mm_per_unit / r / MM_PER_PT                              # punkter per ritningsenhet
    m = MARGIN_MM / MM_PER_PT
    w = (area[2] - area[0]) * k + 2 * m
    h = (area[3] - area[1]) * k + 2 * m
    x0, y1 = area[0], area[3]

    y0 = area[1]

    def T(x: float, y: float) -> tuple[float, float]:                # sidans koordinater, y uppåt som i modellen
        return ((x - x0) * k + m, (y - y0) * k + m)

    pdf = pymupdf.open()
    page = pdf.new_page(width=w, height=h)
    be = _PageWriter(T)
    cfg = Configuration(text_policy=TextPolicy.IGNORE, background_policy=BackgroundPolicy.WHITE,
                        color_policy=ColorPolicy.COLOR, lineweight_policy=LineweightPolicy.ABSOLUTE,
                        hatch_policy=HatchPolicy.NORMAL)
    ctx = RenderContext(doc)
    ctx.set_current_layout(msp)

    def keep(e) -> bool:
        return id(e) in kept_ids
    Frontend(ctx, be, config=cfg).draw_layout(msp, finalize=True, filter_func=keep)
    n_paths = be.n_paths
    # texten, som tecken, i sitt lager
    n_text = sum(1 for it in texts if be.text(it, k))
    be.write(pdf, page)

    pdf.set_metadata({"title": filename, "creator": "vvs-engine cad/dxf",
                      "keywords": f"{KEYWORD}; ratio={r}; units={unit_name}; source={source}"})
    out = pdf.tobytes(garbage=3, deflate=True)
    pdf.close()

    xrefs = []
    try:
        xrefs = [b.name for b in doc.blocks if b.block_record.is_xref]
    except Exception:                                            # noqa: BLE001
        xrefs = []
    hidden = sorted(n for n, s in layer_state.items() if s["off"] or s["frozen"])
    lay_rows = sorted(({"layer": n, "objects": v["n"], "length_m": round(v["length_m"], 2), "texts": v["n_text"],
                        "blocks": v["n_blocks"], "hidden": n in hidden}
                       for n, v in per_layer.items() if v["n"] or v["n_text"] or v["n_blocks"]),
                      key=lambda d: (-d["length_m"], d["layer"]))
    blk_rows = sorted(({"name": b["name"], "count": b["count"], "nested": b["nested"],
                        "layers": dict(b["layers"].most_common(5)),
                        "attribs": {t: dict(c.most_common(12)) for t, c in sorted(b["attribs"].items())}}
                       for b in blocks.values() if not b["name"].startswith("*") or b["count"]),
                      key=lambda d: (-d["count"], d["name"]))
    notes = []
    if ratio_estimated:
        notes.append(f"Plotskalan står inte i filen och är uppskattad till 1:{r} ({ratio_reason}). Metern blir rätt "
                     "ändå, men läsningen är inställd på en plott: stämmer inte skalan, ladda upp filen igen med "
                     "den skala ritningen plottas i.")
    if unit_assumed:
        notes.append(unit_assumed)
    if n_outside:
        notes.append(f"{n_outside} objekt låg långt utanför ritningens yta och togs inte med på sidan.")
    if hidden:
        notes.append(f"{len(hidden)} lager är avstängda eller frysta i filen och är inte med: "
                     + ", ".join(hidden[:12]) + (" …" if len(hidden) > 12 else ""))
    if xrefs:
        notes.append("Externa referenser (XREF) följer inte med en DXF och är inte med: " + ", ".join(xrefs[:8]))
    if auditor is not None and getattr(auditor, "has_errors", False):
        notes.append(f"Filen hade {len(auditor.errors)} fel som rättades vid inläsningen.")
    info = {
        "format": source, "filename": filename, "dxf_version": doc.dxfversion,
        "units": unit_name, "mm_per_unit": mm_per_unit, "unit_assumed": bool(unit_assumed),
        "ratio": r, "ratio_reason": ratio_reason, "ratio_estimated": ratio_estimated, "meters_per_pt": meters_per_pt(r),
        "page_mm": [round(w * MM_PER_PT), round(h * MM_PER_PT)],
        "n_paths": n_paths, "n_texts": n_text, "layers": lay_rows, "blocks": blk_rows, "notes": notes,
    }
    return out, info
