"""En skalstock vars siffror är AutoCAD SHX-text läses ur de dolda kommentarerna.

SHX-text plottas som streck, och en etta är ett enda streck: läsningen av strecken tappar den. På ett blad med
stocken "0 1 2 5 METER" bredvid "SKALA 1:50" läste strecken bara 0 och 2, stocken hittades inte, och bladet
mättes i en skala ingen skrivit - varje meter 3,6 gånger för lång. AutoCAD lägger texten i en dold kommentar
över varje SHX-text; därifrån läses siffrorna, och stocken mäts mot det som är ritat.
"""
import pymupdf

from vvs_engine.measure.scale import _find_scale_bar, _shx_rows
from vvs_engine.pdf.extract import extract_document


def _sheet(tmp_path, ratio=139.0):
    doc = pymupdf.open()
    page = doc.new_page(width=1190, height=842)
    # något ritat, så bladet är en ritning
    for i in range(40):
        page.draw_line((100 + i * 20, 100), (100 + i * 20, 600), width=0.3)
    # stocken: 5 m i skala 1:ratio, en linje med streck vid 0, 1, 2 och 5 m
    mm_per_m = 1000.0 / ratio
    pt_per_m = mm_per_m * 72 / 25.4
    x0, y = 500.0, 760.0
    page.draw_line((x0, y), (x0 + 5 * pt_per_m, y), width=1.0)
    for v in (0, 1, 2, 5):
        x = x0 + v * pt_per_m
        page.draw_line((x, y - 3), (x, y + 3), width=0.5)
        a = page.add_freetext_annot(pymupdf.Rect(x - 3.5, y - 14, x + 3.5, y - 5), str(v), fontsize=6)
        a.set_info(title="AutoCAD SHX Text")
        a.set_opacity(0)
        a.update()
    p = tmp_path / "stock.pdf"
    doc.save(p)
    return str(p), pt_per_m


def test_the_digits_come_from_the_comments(tmp_path):
    path, _ = _sheet(tmp_path)
    page = extract_document(path).pages[0]
    rows = _shx_rows(page)
    assert sorted(r.text for r in rows) == ["0", "1", "2", "5"]


def test_the_bar_is_measured_against_what_is_drawn(tmp_path):
    path, pt_per_m = _sheet(tmp_path, ratio=139.0)
    page = extract_document(path).pages[0]
    bar = _find_scale_bar(page, _shx_rows(page))
    assert bar is not None
    ratio = bar.value * 1000.0 / (25.4 / 72.0)
    assert abs(ratio / 139.0 - 1) < 0.02
