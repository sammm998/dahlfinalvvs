"""Ritningen blir CAD först, och mängdningen ritas in på egna lager i samma fil.

Dahl bad om ordningen: en uppladdad PDF konverteras till DWG, och sedan mängdas, markeras och kategoriseras
varje rör. Proven här håller det som gör filen användbar i CAD: originalets lager följer med (xref-lagret
"A-40|VÄGG" binds som AutoCAD gör det, "A-40$0$VÄGG"), det som var bortklippt i PDF:en kommer inte tillbaka,
AutoCAD SHX-text blir text, ett vridet blad hamnar upprätt, skalan är verklig - och ett rör läsningen mätt
står på lagret MÄNGD_<kategori>_<beteckning> med sin längd, och mängdtabellen bär läsningens egna meter.
"""
from types import SimpleNamespace

import ezdxf
import pymupdf
import pytest

from vvs_engine.output.cad import PT2MM, CadWriter, SheetCad, category, layer_name


def _pdf(tmp_path, rotate=0):
    doc = pymupdf.open()
    page = doc.new_page(width=600, height=400)
    wall = doc.add_ocg("A-40|VÄGG")
    pipe = doc.add_ocg("VS-RÖR")
    page.draw_line((100, 100), (300, 100), color=(0, 0, 0), width=0.5, oc=wall)
    page.draw_line((100, 200), (400, 200), color=(1, 0, 0), width=0.7, oc=pipe)
    # ett klipp som skär bort högra halvan av en linje: den delen ska inte finnas i CAD
    page.insert_text((50, 380), "SKALA 1:50", fontsize=8)
    page.add_freetext_annot(pymupdf.Rect(400, 300, 460, 310), "TS101").set_info(title="AutoCAD SHX Text")
    if rotate:
        page.set_rotation(rotate)
    p = tmp_path / "blad.pdf"
    doc.save(p)
    # klipp: skrivs direkt i innehållet, en rektangel (0,0)-(250,400) runt en linje till x=500
    doc = pymupdf.open(p)
    page = doc[0]
    xref = page.get_contents()[0]
    stream = doc.xref_stream(xref)
    h = 400
    clip = f"q 0 0 250 {h} re W n 0 0 1 RG 1 w 50 {h - 300} m 500 {h - 300} l S Q\n".encode()
    doc.update_stream(xref, stream + b"\n" + clip)
    p2 = tmp_path / "blad2.pdf"
    doc.save(p2)
    return str(p2)


def _lines(path):
    d = ezdxf.readfile(path)
    return d, list(d.modelspace())


def test_the_layers_text_and_scale_come_along(tmp_path):
    pdf = _pdf(tmp_path)
    page = pymupdf.open(pdf)[0]
    sc = SheetCad(page)
    sc.convert()
    out = str(tmp_path / "a.dxf")
    sc.save(out, PT2MM * 50)
    d, ents = _lines(out)
    names = {l.dxf.name for l in d.layers}
    assert "A-40$0$VÄGG" in names and "VS-RÖR" in names
    wall = [e for e in ents if e.dxf.layer == "A-40$0$VÄGG" and e.dxftype() == "LINE"]
    assert len(wall) == 1
    # 200 pt på papperet i 1:50 är 200 * 25,4/72 * 50 mm
    assert wall[0].dxf.start.distance(wall[0].dxf.end) == pytest.approx(200 * PT2MM * 50, rel=1e-6)
    texts = {e.dxf.text for e in ents if e.dxftype() == "TEXT"}
    assert "TS101" in texts                  # SHX-texten, ur sin kommentar
    assert any("1:50" in t for t in texts)


def test_what_the_pdf_clipped_away_does_not_come_back(tmp_path):
    page = pymupdf.open(_pdf(tmp_path))[0]
    sc = SheetCad(page)
    sc.convert()
    out = str(tmp_path / "c.dxf")
    sc.save(out, 1.0)
    _, ents = _lines(out)
    blue = [e for e in ents if e.dxftype() in ("LINE", "LWPOLYLINE") and e.dxf.get("true_color") == 0x0000FF]
    assert blue, "den klippta linjen ska finnas, avkortad"
    xs = [p[0] for e in blue for p in ([e.dxf.start, e.dxf.end] if e.dxftype() == "LINE" else e.get_points())]
    assert max(xs) == pytest.approx(250, abs=1e-6)      # sparad i pappersskala: 1 pt = 1 enhet


def test_a_turned_sheet_is_written_upright(tmp_path):
    page = pymupdf.open(_pdf(tmp_path, rotate=90))[0]
    assert page.rect.width == 400 and page.rect.height == 600
    sc = SheetCad(page)
    sc.convert()
    out = str(tmp_path / "r.dxf")
    sc.save(out, 1.0)
    _, ents = _lines(out)
    wall = [e for e in ents if e.dxf.layer == "A-40$0$VÄGG" and e.dxftype() == "LINE"][0]
    # vågrät på det ovridna bladet, lodrät på det visade
    assert abs(wall.dxf.start.x - wall.dxf.end.x) < 1e-6
    assert all(0 <= v <= 400 + 1e-6 for v in (wall.dxf.start.x, wall.dxf.end.x))


def test_categories_follow_the_system_designation():
    assert category("VS1") == "Värme"
    assert category("VV1") == "Tappvatten"
    assert category("VVC2") == "Tappvatten"
    assert category("KV") == "Tappvatten"
    assert category("S1") == "Spillvatten"
    assert category("D2") == "Dagvatten"
    assert category("SPR") == "Sprinkler"
    assert category("KB1") == "Kyla"
    assert category("XYZ") == "Övrigt"
    assert layer_name("MÄNGD_Värme_VS1-X7-25/M40") == "MÄNGD_Värme_VS1-X7-25_M40"


def _pa(page):
    ident = SimpleNamespace(key="VS1-X7|DN25", system="VS1", display="VS1-X7-25", dn=25)
    pipe = SimpleNamespace(identity=ident, points=[[(100.0, 200.0), (400.0, 200.0)]], needs_review=False)
    m = SimpleNamespace(pipe=pipe, total_m=10.58, horizontal_m=10.58, twin_of=None, state="CONFIRMED")
    q = {"designation": "VS1-X7-25", "system": "VS1", "dn": 25, "confirmed_total_m": 10.58, "physical_pipe_count": 1, "state": "CONFIRMED"}
    scale = SimpleNamespace(meters_per_pt=50 * PT2MM / 1000, state="VERIFIED", reason="test")
    return SimpleNamespace(page=SimpleNamespace(info=SimpleNamespace(index=0)), measures=[m], quantities=[q], graphs={},
                           ownership=None, register={"entries": [{"kind": "komponent", "name": "TS101", "quantity": 1, "unit": "st",
                                                                  "places": [{"bbox": [400, 300, 460, 310]}]}]}, scale=scale)


def test_a_measured_pipe_lands_on_its_own_layer_with_its_metres(tmp_path):
    pdf = _pdf(tmp_path)
    w = CadWriter(pdf, str(tmp_path / "ut"))
    w.convert_first()
    w.add(_pa(None))
    files = w.close()
    assert "dxf" in files and "rapport" in files
    d, ents = _lines(str(tmp_path / "ut" / "cad" / "blad-01-mangd.dxf"))
    lay = "MÄNGD_Värme_VS1-X7-25"
    run = [e for e in ents if e.dxf.layer == lay and e.dxftype() == "LWPOLYLINE"]
    assert len(run) == 1
    pts = list(run[0].get_points())
    assert abs(pts[1][0] - pts[0][0]) == pytest.approx(300 * PT2MM * 50, rel=1e-6)
    labels = [e.dxf.text for e in ents if e.dxf.layer == lay and e.dxftype() == "TEXT"]
    assert any("10.6 m" in t for t in labels)
    table = " ".join(e.dxf.text for e in ents if e.dxf.layer == "MÄNGD_TABELL")
    assert "VS1-X7-25" in table and "10.6 m" in table
    assert "MÄNGD_KOMPONENT_TS101" in {l.dxf.name for l in d.layers}
    # den rena konverteringen står i samma skala som mängdfilen
    _, base = _lines(str(tmp_path / "ut" / "cad" / "blad-01-konverterad.dxf"))
    assert not any(e.dxf.layer.startswith("MÄNGD") for e in base)


@pytest.mark.skipif(not __import__("vvs_engine.output.cad", fromlist=["x"]).dxf2dwg_tool(), reason="LibreDWG saknas här")
def test_where_libredwg_is_installed_a_dwg_is_delivered_too(tmp_path):
    w = CadWriter(_pdf(tmp_path), str(tmp_path / "ut"))
    w.convert_first()
    files = w.close()
    assert "dwg" in files
    assert (tmp_path / "ut" / "cad" / "blad-01-konverterad.dwg").stat().st_size > 1000
