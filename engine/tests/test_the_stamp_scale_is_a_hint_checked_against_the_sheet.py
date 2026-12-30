"""Skalan i stämpeln är en ledtråd: den gäller det papper som står i FORMAT, och bladet kan vara ett annat.

Det som hände: en plan vars stämpel har cellerna SKALA och FORMAT med värdena 1:50 och A0 under rubrikerna kom
som en PDF i A1. Läsningen tog inte stämpelns format med i beräkningen, skalstocken på bladet mätte något helt
annat, och sidan sade bara att skalan "inte står på bladet". En A0 i 1:50 utskriven på A1 är 1:71 på det
bladet - och det ska stå i klartext, tillsammans med att skalan ska kontrollmätas mot skalstocken eller ett
känt mått. Säger skalstocken något annat ska båda värdena nämnas.

Allt här är påhittat: blad ritade med pymupdf, inga kundritningar.
"""
from types import SimpleNamespace

import pymupdf

from vvs_engine.measure.scale import (MM_PER_PT, ScaleEvidence, ScaleResult, discover_scale, ratio_of,
                                      ratio_to_meters_per_pt, read_stamp, scale_given_by_hand)
from vvs_engine.pdf.extract import extract_document
from vvs_engine.pipeline import prepare_page
from vvs_engine.text.model import Glyph, TextRow

A1 = (2384.0, 1684.0)
A2 = (1684.0, 1191.0)


def _stamp(page, x: float, y: float, ratio: str = "1:50", fmt: str | None = "A0", fmt_dx: float = 17.0) -> None:
    """En stämpelrad i svensk stil: små rubriker överst i cellerna, värdena under dem."""
    page.insert_text((x, y), "RITNINGSKATEGORI", fontsize=2.2)
    page.insert_text((x, y + 6), "PLANRITNING", fontsize=5)
    page.insert_text((x + 80, y), "SKALA", fontsize=2.2)
    page.insert_text((x + 80, y + 6), ratio, fontsize=5)
    if fmt is not None:
        page.insert_text((x + 80 + fmt_dx, y), "FORMAT", fontsize=2.2)
        page.insert_text((x + 80 + fmt_dx, y + 6), fmt, fontsize=5)
    page.draw_rect(pymupdf.Rect(x - 2, y - 4, x + 120, y + 8), width=0.5)


def _bar(page, ratio: float, x0: float = 1100.0, y: float = 1600.0) -> None:
    """En skalstock 0 1 2 5 METER, ritad i 1:ratio på det här bladet."""
    pt_per_m = (1000.0 / ratio) / MM_PER_PT
    page.draw_line((x0, y), (x0 + 5 * pt_per_m, y), width=0.6)
    for v in (0, 1, 2, 5):
        x = x0 + v * pt_per_m
        page.draw_line((x, y - 3), (x, y + 3), width=0.5)
        page.insert_text((x - 1.4, y - 5), str(v), fontsize=5)
    page.insert_text((x0 + 5 * pt_per_m + 8, y - 5), "METER", fontsize=5)


def _sheet(tmp_path, name: str, size=A1, ratio: str = "1:50", fmt: str | None = "A0", bar: float | None = None,
           fmt_dx: float = 17.0):
    doc = pymupdf.open()
    page = doc.new_page(width=size[0], height=size[1])
    for i in range(30):          # något ritat, så bladet är en ritning
        page.draw_line((100 + i * 25, 200), (100 + i * 25, 900), width=0.3)
    _stamp(page, size[0] - 200, size[1] - 30, ratio, fmt, fmt_dx)
    if bar is not None:
        _bar(page, bar)
    p = tmp_path / name
    doc.save(p)
    doc.close()
    page = extract_document(str(p)).pages[0]
    return page, prepare_page(page).lines


def test_the_stamp_cells_are_read_under_their_headings(tmp_path):
    _, lines = _sheet(tmp_path, "stampel.pdf")
    st = read_stamp(lines)
    assert st is not None and st.ratio == 50 and st.fmt == "A0", st


def test_the_format_cell_is_read_on_its_own_when_its_value_stands_apart(tmp_path):
    # FORMAT-cellen långt från SKALA-cellen: värdena blir två rader, och "1:50" säger inget om formatet själv
    page, lines = _sheet(tmp_path, "isar.pdf", fmt_dx=60.0)
    assert any(ln.text.strip() == "1:50" for ln in lines), [ln.text for ln in lines]
    st = read_stamp(lines)
    assert st is not None and st.ratio == 50 and st.fmt == "A0", st
    s = discover_scale(page, lines)
    assert s.state == "TEXT_ONLY" and abs(ratio_of(s.meters_per_pt) - 50 * 2 ** 0.5) < 0.1, (s.state, s.reason)
    assert "stamp_format" in s.reason, s.reason


def test_an_a0_stamp_on_an_a1_sheet_is_rescaled_and_asks_for_a_check(tmp_path):
    page, lines = _sheet(tmp_path, "a0_pa_a1.pdf")
    s = discover_scale(page, lines)
    assert s.state == "TEXT_ONLY", (s.state, s.reason)
    assert abs(ratio_of(s.meters_per_pt) - 50 * 2 ** 0.5) < 0.1, ratio_of(s.meters_per_pt)
    assert "Stämpeln anger 1:50 på A0; bladet är A1, så skalan på det här bladet är 1:71." in s.note, s.note
    assert "Kontrollmät" in s.note, s.note
    assert s.as_dict()["note"] == s.note


def test_a_stamp_in_the_sheets_own_format_is_not_rescaled(tmp_path):
    page, lines = _sheet(tmp_path, "a1_pa_a1.pdf", fmt="A1")
    s = discover_scale(page, lines)
    assert s.state == "TEXT_ONLY" and abs(ratio_of(s.meters_per_pt) - 50) < 0.01, (s.state, s.reason)
    assert "bladet är A1" in s.note and "Kontrollmät" in s.note, s.note


def test_a_stamp_without_a_format_is_taken_as_written_and_still_asks_for_a_check(tmp_path):
    page, lines = _sheet(tmp_path, "utan_format.pdf", size=A2, fmt=None)
    s = discover_scale(page, lines)
    assert s.state == "TEXT_ONLY" and abs(ratio_of(s.meters_per_pt) - 50) < 0.01, (s.state, s.reason)
    assert "Kontrollmät" in s.note, s.note


def test_a_scale_bar_that_agrees_with_the_rescaled_stamp_settles_it(tmp_path):
    page, lines = _sheet(tmp_path, "stock_71.pdf", bar=50 * 2 ** 0.5)
    s = discover_scale(page, lines)
    assert s.state == "VERIFIED", (s.state, s.reason)
    assert abs(ratio_of(s.meters_per_pt) - 50 * 2 ** 0.5) < 0.1
    assert "rescaled" in s.reason and "bladet är A1" in s.note and "bekräftar" in s.note, (s.reason, s.note)


def test_a_scale_bar_that_disagrees_with_the_stamp_is_a_conflict_naming_both(tmp_path):
    page, lines = _sheet(tmp_path, "stock_139.pdf", bar=139.0)
    s = discover_scale(page, lines)
    assert s.state == "CONFLICT", (s.state, s.reason)
    assert abs(ratio_of(s.meters_per_pt) / 139.0 - 1) < 0.02, ratio_of(s.meters_per_pt)
    assert "1:139" in s.note and "1:71" in s.note and "1:50 på A0" in s.note, s.note


def _conflict() -> ScaleResult:
    bar = ScaleEvidence(kind="scale_bar", text="0 1 2 5", bbox=[], value=ratio_to_meters_per_pt(139.0),
                        detail={"implied_ratio": 139.0})
    txt = ScaleEvidence(kind="scale_text", text="1:50 A0", bbox=[], value=ratio_to_meters_per_pt(50),
                        detail={"ratio": 50, "stamp": True, "stamp_format": "A0"})
    return ScaleResult(bar.value, "page", "CONFLICT", [txt, bar], "scale_bar_disagrees_with_scale_text",
                       "Skalstocken på bladet mäter 1:139.")


def test_a_hand_given_scale_says_it_must_be_checked():
    s = scale_given_by_hand(ratio_to_meters_per_pt(50), "no_scale_evidence_found")
    assert s.state == "GIVEN_BY_HAND"
    assert s.note == ("Skalan 1:50 är angiven för hand. Kontrollmät en känd sträcka (skalstocken eller ett mått "
                      "på ritningen) innan mängderna används."), s.note
    assert not any(e.detail.get("deviates_from") for e in s.evidence)


def test_a_hand_given_scale_that_the_scale_bar_contradicts_is_warned_about():
    sheet = _conflict()
    s = scale_given_by_hand(ratio_to_meters_per_pt(50), sheet.reason, sheet=sheet)
    assert s.state == "GIVEN_BY_HAND" and abs(ratio_of(s.meters_per_pt) - 50) < 1e-9
    assert "angiven för hand" in s.note and "skalstocken på bladet mäter 1:139" in s.note, s.note
    dev = s.evidence[0].detail.get("deviates_from")
    assert dev and dev["by"] == "scale_bar" and abs(dev["ratio"] - 139.0) < 0.1, s.evidence[0].detail
    # samma skala som stocken: ingen varning
    ok = scale_given_by_hand(ratio_to_meters_per_pt(139.0), sheet.reason, sheet=sheet)
    assert not ok.evidence[0].detail.get("deviates_from") and "mäter samma skala" in ok.note, ok.note


def _row(text: str, x0: float, y0: float, h: float, source: str) -> TextRow:
    w = 0.6 * h
    glyphs = [Glyph(gid=f"g{i}", char=ch, bbox=(x0 + i * w, y0, x0 + (i + 1) * w, y0 + h), source=source)
              for i, ch in enumerate(text)]
    return TextRow(rid=f"r{x0}", page=0, text=text, glyphs=glyphs, bbox=(x0, y0, x0 + len(text) * w, y0 + h),
                   angle=0.0, height=h, source=source)


def test_a_scale_text_read_from_strokes_takes_its_words_from_the_shx_comment():
    # "SKALA 1:50" i SHX-text bredvid skalstockens nolla läses ur strecken som "SKALA 1:50 0" - 1:500.
    # Kommentaren AutoCAD lägger över texten skriver den som den skrevs.
    row = _row("SKALA 1:50 0", 100.0, 100.0, 3.3, "stroke")
    info = SimpleNamespace(index=0, width=A1[0], height=A1[1], rotation=0,
                           annots=[{"author": "AutoCAD SHX Text", "content": "SKALA 1:50", "rect": [95, 96, 130, 108]},
                                   {"author": "AutoCAD SHX Text", "content": "0", "rect": [124, 96, 140, 108]}])
    page = SimpleNamespace(info=info, paths=[])
    s = discover_scale(page, [row])
    ratios = sorted(e.detail["ratio"] for e in s.evidence if e.kind == "scale_text")
    assert ratios == [50], ratios


def test_the_coverage_carries_the_ratio_the_note_and_a_deviation_from_the_scale_bar(tmp_path):
    from vvs_engine.pipeline import analyze_page, reading_coverage
    page, _ = _sheet(tmp_path, "tackning.pdf", bar=139.0)
    cov = reading_coverage(analyze_page(page))
    assert cov["scale_state"] == "CONFLICT" and abs(cov["scale_ratio"] - 139.0) < 3, cov["scale_ratio"]
    assert "1:71" in cov["scale_note"] and cov["scale_deviates"] is False, cov
    page, _ = _sheet(tmp_path, "tackning_hand.pdf", bar=139.0)
    cov = reading_coverage(analyze_page(page, given_scale=ratio_to_meters_per_pt(50)))
    assert cov["scale_state"] == "GIVEN_BY_HAND" and cov["scale_ratio"] == 50.0, cov
    assert cov["scale_deviates"] is True and "angiven för hand" in cov["scale_note"], cov
