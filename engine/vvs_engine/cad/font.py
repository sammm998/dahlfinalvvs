"""Ett CAD-typsnitt för sidor byggda ur DXF: Hersheys romerska enkellinje (samma ursprung som AutoCAD:s
romans.shx), smalnat som ISO 3098 och med de svenska tecknen satta ihop.

Varför inte Helvetica: mängningen är inställd på hur en CAD-plott skriver text, och där är typsnittet smalt
(ISOCPEUR, romans) och raden låg - en textrad tar en kägel, och nästa rad börjar strax under. Helvetica är en
femtedel bredare och dess rad en tredjedel högre, så en dimension under en beteckning hamnade i samma rad som beteckningen
och dimensionen lästes inte. Ett Type3-typsnitt sätter höjden själv: raden är exakt en kägel (0,8 över
baslinjen, 0,2 under), versalerna 0,718 kägel som i resten av cad/dxf.py.

Texten går att läsa ut som text: varje tecken har sin Unicode-punkt i typsnittets ToUnicode-tabell.
"""
from __future__ import annotations

import os
from functools import lru_cache

DATA = os.path.join(os.path.dirname(os.path.dirname(__file__)), "text", "data", "rowmans.jhf")
CAP_UNITS = 718.0                       # versalhöjd i glyfenheter (1000 per kägel)
HERSHEY_CAP = 21.0                      # versalhöjd i Hersheys enheter (från -12 till baslinjen 9)
SY = CAP_UNITS / HERSHEY_CAP
SX = SY * 0.68                          # ISO 3098 (ISOCPEUR) är smalare än Hersheys romerska
STROKE = 60                             # streckbredd i glyfenheter


def _parse(path: str) -> dict[str, tuple[int, int, list[list[tuple[int, int]]]]]:
    with open(path, "r", encoding="latin-1") as fh:
        lines = [ln.rstrip("\n") for ln in fh]
    records: list[str] = []
    for ln in lines:
        if len(ln) >= 8 and ln[:5].strip().isdigit() and ln[5:8].strip().isdigit():
            records.append(ln)
        elif records:
            records[-1] += ln
    out = {}
    for i, rec in enumerate(records):
        n = int(rec[5:8])
        body = rec[8:]
        pairs = [(body[k], body[k + 1]) for k in range(0, min(len(body), 2 * n), 2)]
        if not pairs:
            continue
        left, right = ord(pairs[0][0]) - 82, ord(pairs[0][1]) - 82
        polys, cur = [], []
        for a, b in pairs[1:]:
            if a == " " and b == "R":
                if cur:
                    polys.append(cur)
                cur = []
                continue
            cur.append((ord(a) - 82, ord(b) - 82))
        if cur:
            polys.append(cur)
        out[chr(32 + i)] = (left, right, polys)
    return out


def _ring(cx: float, cy: float, r: float, n: int = 10) -> list[tuple[float, float]]:
    import math
    return [(cx + r * math.cos(2 * math.pi * k / n), cy + r * math.sin(2 * math.pi * k / n)) for k in range(n + 1)]


def _compose(g: dict) -> dict:
    """De tecken en svensk ritning skriver och Hershey saknar: en bokstav och ett tecken över den."""
    out = dict(g)

    def mid(ch):
        left, right, _ = g[ch]
        return (left + right) / 2

    def add(new, base, extra):
        left, right, polys = g[base]
        out[new] = (left, right, polys + extra)

    def dots(base, y):
        c = mid(base)
        return [[(c - 3.5, y), (c - 2.5, y)], [(c + 2.5, y), (c + 3.5, y)]]
    add("Ä", "A", dots("A", -15)); add("Ö", "O", dots("O", -15)); add("Ü", "U", dots("U", -15))
    add("ä", "a", dots("a", -9)); add("ö", "o", dots("o", -9)); add("ü", "u", dots("u", -9))
    add("Å", "A", [_ring(mid("A"), -15, 2)])
    add("å", "a", [_ring(mid("a"), -10, 2)])
    add("é", "e", [[(mid("e") - 1, -8), (mid("e") + 2, -11)]])
    add("É", "E", [[(mid("E") - 1, -14), (mid("E") + 2, -17)]])
    lo, ro, po = g["O"]
    out["Ø"] = (lo, ro, po + [[(lo + 2, 11), (ro - 2, -14)]])
    lo, ro, po = g["o"]
    out["ø"] = (lo, ro, po + [[(lo + 2, 10), (ro - 2, -6)]])
    out["°"] = (-4, 4, [_ring(0, -9, 2.5)])
    out["±"] = (-8, 8, [[(0, -5), (0, 5)], [(-6, 0), (6, 0)], [(-6, 8), (6, 8)]])
    out["×"] = (-7, 7, [[(-5, -5), (5, 5)], [(5, -5), (-5, 5)]])
    for sup, base in (("²", "2"), ("³", "3")):
        left, right, polys = g[base]
        out[sup] = (left * 0.6, right * 0.6, [[(x * 0.6, (y - 9) * 0.6 - 4) for x, y in p] for p in polys])
    return out


@lru_cache(maxsize=1)
def glyphs() -> dict[int, tuple[float, bytes, str]]:
    """cp1252-kod → (bredd i glyfenheter, ritprocedur, Unicode-tecken)."""
    g = _compose(_parse(DATA))
    out: dict[int, tuple[float, bytes, str]] = {}
    for code in range(32, 256):
        try:
            ch = bytes([code]).decode("cp1252")
        except UnicodeDecodeError:
            continue
        if ch not in g:
            continue
        left, right, polys = g[ch]
        w = (right - left) * SX
        ops = [f"{w:.0f} 0 d0 {STROKE} w 1 J 1 j"]
        for poly in polys:
            pts = [((x - left) * SX, (HERSHEY_CAP - 12 - y) * SY) for x, y in poly]
            if len(pts) < 2:
                continue
            ops.append(f"{pts[0][0]:.0f} {pts[0][1]:.0f} m " + " ".join(f"{x:.0f} {y:.0f} l" for x, y in pts[1:]))
        if len(ops) > 1:
            ops.append("S")
        else:
            # Ett tomt tecken (mellanslaget) får ett osynligt streck: utan bläck alls bryter läsaren raden där,
            # och "VS1 25" blir två texter i stället för en.
            ops.append("0 w 0 0 m 0 0 l S")
        out[code] = (w, " ".join(ops).encode("ascii"), ch)
    return out


def add_font(pdf) -> int:
    """Lägger typsnittet i dokumentet och ger dess xref."""
    gl = glyphs()
    codes = sorted(gl)
    first, last = codes[0], codes[-1]
    procs = []
    for c in codes:
        x = pdf.get_new_xref()
        pdf.update_object(x, "<< >>")
        pdf.update_stream(x, gl[c][1])
        procs.append(f"/g{c} {x} 0 R")
    widths = " ".join(f"{gl[c][0]:.0f}" if c in gl else "0" for c in range(first, last + 1))
    diffs = " ".join(f"/g{c}" for c in range(first, last + 1) if c in gl)
    # Differences kräver sammanhängande följder; ett hål startar en ny följd med sin kod
    seq, prev = [], None
    for c in codes:
        if prev is None or c != prev + 1:
            seq.append(str(c))
        seq.append(f"/g{c}")
        prev = c
    del diffs
    cmap = ["/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
            "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
            "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
            "1 begincodespacerange <00> <FF> endcodespacerange"]
    items = [f"<{c:02X}> <{ord(gl[c][2]):04X}>" for c in codes]
    for i in range(0, len(items), 100):
        chunk = items[i:i + 100]
        cmap.append(f"{len(chunk)} beginbfchar")
        cmap.extend(chunk)
        cmap.append("endbfchar")
    cmap.append("endcmap CMapName currentdict /CMap defineresource pop end end")
    tu = pdf.get_new_xref()
    pdf.update_object(tu, "<< >>")
    pdf.update_stream(tu, "\n".join(cmap).encode("ascii"))
    f = pdf.get_new_xref()
    pdf.update_object(f, f"<< /Type /Font /Subtype /Type3 /Name /CADText /FontBBox [0 -200 1000 800] "
                         f"/FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << {' '.join(procs)} >> "
                         f"/Encoding << /Type /Encoding /Differences [{' '.join(seq)}] >> "
                         f"/FirstChar {first} /LastChar {last} /Widths [{widths}] /ToUnicode {tu} 0 R "
                         f"/Resources << >> >>")
    return f


def text_width(s: str, fontsize: float) -> float:
    gl = glyphs()
    w = 0.0
    for b in s.encode("cp1252", errors="replace"):
        w += gl.get(b, gl.get(63, (500, b"", "?")))[0]
    return w * fontsize / 1000.0
