"""En vektor-PDF blir redigerbar CAD, som AutoCADs PDFIMPORT.

En ritning skapas här i testet (inga kundfiler): en vägg som linje, ett rum som rektangel, en brunn som cirkel,
en vit mask och en namnruta med "SKALA 1:50". Det som prövas är att skalan läses ur namnrutan och att varje
mått kommer ut i byggets millimeter, att cirkeln blir en cirkel och inte 33 korta linjer, att vit fyllning
(en mask) inte blir ritade ytor, och att texten följer med med sin höjd i pappersmillimeter.
"""
import os
import sys

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "backend"))

pymupdf = pytest.importorskip("pymupdf")
PT = 72 / 25.4          # pt per pappersmillimeter


def _pdf(scale_text: str | None = "SKALA 1:50") -> bytes:
    doc = pymupdf.open()
    pg = doc.new_page(width=420 * PT, height=297 * PT)          # A3 liggande
    # vägg: 100 mm på papperet = 5 000 mm i 1:50
    pg.draw_line((20 * PT, 50 * PT), (120 * PT, 50 * PT), color=(0, 0, 0), width=0.7)
    # rum 60 × 40 mm
    pg.draw_rect(pymupdf.Rect(20 * PT, 60 * PT, 80 * PT, 100 * PT), color=(0, 0, 1), width=0.35)
    # brunn: radie 4 mm = 200 mm
    pg.draw_circle((150 * PT, 80 * PT), 4 * PT, color=(1, 0, 0), width=0.35)
    # vit mask utan kontur
    pg.draw_rect(pymupdf.Rect(200 * PT, 200 * PT, 260 * PT, 240 * PT), color=None, fill=(1, 1, 1))
    pg.insert_text((300 * PT, 280 * PT), "S131-110", fontsize=10)
    if scale_text:
        pg.insert_text((300 * PT, 290 * PT), scale_text, fontsize=8)
    return doc.tobytes()


def test_scale_from_the_title_block_and_true_millimetres():
    from app import cad_import
    r = cad_import.from_pdf(_pdf(), page=0, scale_ratio=100)
    assert r["scale_ratio"] == 50
    assert any("namnruta" in a for a in r["assumptions"])
    lines = [e for e in r["entities"] if e["type"] == "line"]
    wall = max(lines, key=lambda e: abs(e["p"][1][0] - e["p"][0][0]))
    assert abs(abs(wall["p"][1][0] - wall["p"][0][0]) - 5000) < 1
    assert abs(wall["p"][0][0] - 1000) < 1 and abs(wall["p"][0][1] - 2500) < 1     # 20 mm, 50 mm på papperet
    room = [e for e in r["entities"] if e["type"] == "polyline" and e.get("closed") and len(e["p"]) == 4]
    assert room, "rektangeln ska bli en sluten polylinje"
    xs = [q[0] for q in room[0]["p"]]; ys = [q[1] for q in room[0]["p"]]
    assert abs((max(xs) - min(xs)) - 3000) < 1 and abs((max(ys) - min(ys)) - 2000) < 1


def test_a_circle_stays_a_circle_and_masks_are_not_drawn():
    from app import cad_import
    r = cad_import.from_pdf(_pdf(), page=0, scale_ratio=100)
    circles = [e for e in r["entities"] if e["type"] == "circle"]
    assert len(circles) == 1
    assert abs(circles[0]["r"] - 200) < 3
    assert abs(circles[0]["p"][0][0] - 7500) < 3 and abs(circles[0]["p"][0][1] - 4000) < 3
    # masken låg på 200–260 × 200–240 mm: inget objekt där
    inside = [e for e in r["entities"] if e["type"] != "text" and all(10000 <= q[0] <= 13000 and 10000 <= q[1] <= 12000 for q in e["p"])]
    assert not inside


def test_text_comes_along_and_layers_carry_colours():
    from app import cad_import
    r = cad_import.from_pdf(_pdf(), page=0, scale_ratio=100)
    texts = {e["text"]: e for e in r["entities"] if e["type"] == "text"}
    assert "S131-110" in texts
    assert 2.0 < texts["S131-110"]["h"] < 3.0                      # 10 pt ≈ 3,5 mm, versalhöjd ~2,5 mm
    assert r["layer_colors"], "varje lager ska ha sin färg"
    assert any(c.lower() in ("#ff0000",) for c in r["layer_colors"].values())


def test_without_a_scale_the_view_scale_is_used_and_said_so():
    from app import cad_import
    r = cad_import.from_pdf(_pdf(scale_text=None), page=0, scale_ratio=100)
    assert r["scale_ratio"] == 100
    assert any("antagen" in a for a in r["assumptions"])


def test_a_page_that_does_not_exist_is_an_answer():
    from app import cad_import
    with pytest.raises(ValueError):
        cad_import.from_pdf(_pdf(), page=3)
