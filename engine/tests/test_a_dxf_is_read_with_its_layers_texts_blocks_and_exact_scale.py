"""En DXF läses med sina egna lager, texter, block och exakt skala - och laddas upp som vilken ritning som helst.

Det här håller fast:

* lagren heter som i CAD-filen, även med å, ä och ö, och avstängda lager tas inte med;
* texten är text, i rätt läge och vinkel, och en rad med mellanslag är en text (inte en per ord);
* raderna är en kägel höga, så en dimension under en beteckning hamnar på en egen rad (med Helvetica flöt
  "110" ihop med "S1-P20" ovanför och dimensionen lästes inte);
* metern är exakt: 20 m rör i filen är 20 m på sidan, och mängningen tar skalan ur sidan som VERIFIED;
* plotskalan tas ur filen när den står där (ritningsbladets fönster, mått- och linjetypsskala), och en
  uppskattad skala sägs vara uppskattad - en plan som lästes rätt i 1:500 gav inga meter alls i 1:200;
* blocken räknas med sina attribut, och objekt långt utanför ritningen tas inte med;
* uppladdningen tar emot DXF, sparar förteckningen, ger den som Excel, och lägger ut samma fil i en annan
  skala som en ny ritning. En DWG utan omvandlare på servern får ett besked om vad som går i stället.
"""
import io
import os
import sys

import pytest

ezdxf = pytest.importorskip("ezdxf")


def _dxf(layout_scale: int | None = None, dimscale: float | None = None, stamp: bool = True) -> bytes:
    doc = ezdxf.new("R2018", setup=True)
    doc.header["$INSUNITS"] = 4
    if dimscale:
        doc.header["$DIMSCALE"] = dimscale
        doc.header["$LTSCALE"] = dimscale
    msp = doc.modelspace()
    doc.layers.add("VS-RÖR", color=1)
    doc.layers.add("VS-TEXT", color=3)
    doc.layers.add("A-VÄGG", color=8)
    doc.layers.add("GAMMALT", color=2).off()
    msp.add_lwpolyline([(0, 0), (20000, 0), (20000, 12000), (0, 12000)], close=True, dxfattribs={"layer": "A-VÄGG"})
    msp.add_lwpolyline([(1000, 1000), (15000, 1000)], dxfattribs={"layer": "VS-RÖR", "lineweight": 50})
    msp.add_line((15000, 1000), (15000, 7000), dxfattribs={"layer": "VS-RÖR", "lineweight": 50})
    msp.add_line((5000, 5000), (6000, 5000), dxfattribs={"layer": "GAMMALT"})
    msp.add_text("VS1 25", height=125, dxfattribs={"layer": "VS-TEXT"}).set_placement((7000, 1150))
    msp.add_text("VS2 20", height=125, rotation=90, dxfattribs={"layer": "VS-TEXT"}).set_placement((14850, 3000))
    msp.add_text("S1-P20", height=100, dxfattribs={"layer": "VS-TEXT"}).set_placement((3000, 3200))
    msp.add_text("110", height=100, dxfattribs={"layer": "VS-TEXT"}).set_placement((3100, 3000))
    msp.add_mtext("Rad ett\\PRad två åäö Ø20", dxfattribs={"layer": "VS-TEXT", "char_height": 125, "insert": (2000, 10000)})
    if stamp:
        msp.add_text("SKALA 1:50", height=125).set_placement((17000, 500))
    blk = doc.blocks.new("RADIATOR")
    blk.add_lwpolyline([(0, 0), (1200, 0), (1200, 100), (0, 100)], close=True)
    blk.add_attdef("TYP", (0, -200), dxfattribs={"height": 100})
    blk.add_attdef("EFFEKT", (0, -400), dxfattribs={"height": 100})
    for x, ef in [(2000, 850), (6000, 850), (10000, 1200)]:
        msp.add_blockref("RADIATOR", (x, 11500), dxfattribs={"layer": "VS-RAD"}).add_auto_attribs(
            {"TYP": "22-600-1200", "EFFEKT": str(ef)})
    msp.add_line((900000, 900000), (900100, 900000), dxfattribs={"layer": "VS-RÖR"})      # långt bort
    if layout_scale:
        lay = doc.layouts.new("A1-PLAN")
        lay.add_viewport(center=(420, 297), size=(400, 240), view_center_point=(10000, 6000),
                         view_height=240 * layout_scale)
    buf = io.StringIO()
    doc.write(buf)
    return buf.getvalue().encode("utf-8")


def _read(pdf: bytes, tmp_path):
    from vvs_engine.pdf.extract import extract_document
    path = str(tmp_path / "cad.pdf")
    with open(path, "wb") as fh:
        fh.write(pdf)
    return path, extract_document(path)


def test_layers_texts_scale_and_blocks_come_through(tmp_path):
    from vvs_engine.cad.dxf import cad_scale_of_pdf, dxf_to_pdf
    pdf, info = dxf_to_pdf(_dxf(), "plan.dxf")
    path, rd = _read(pdf, tmp_path)
    page = rd.pages[0]
    layers = {p.layer for p in page.paths}
    assert {"VS-RÖR", "A-VÄGG", "VS-RAD"} <= layers and "GAMMALT" not in layers
    texts = {s.text: s for s in page.spans}
    assert "VS1 25" in texts and "Rad två åäö Ø20" in texts
    assert texts["VS2 20"].dir == pytest.approx((0.0, -1.0), abs=1e-6)        # 90° moturs: uppåt på sidan
    # beteckningen och dimensionen under den är två rader som inte går in i varandra
    assert texts["S1-P20"].bbox[3] <= texts["110"].bbox[1] + 0.05
    scale = cad_scale_of_pdf(path)
    assert scale and scale["ratio"] == info["ratio"] == 50
    metres = sum(p.length for p in page.paths if p.layer == "VS-RÖR") * scale["meters_per_pt"]
    assert metres == pytest.approx(20.0, abs=0.01)
    rad = next(b for b in info["blocks"] if b["name"] == "RADIATOR")
    assert rad["count"] == 3 and rad["attribs"]["EFFEKT"] == {"850": 2, "1200": 1}
    vs = next(r for r in info["layers"] if r["layer"] == "VS-RÖR")
    assert vs["length_m"] == pytest.approx(20.0, abs=0.01)                    # den långt bort räknas inte
    assert any("utanför" in n for n in info["notes"]) and any("GAMMALT" in n for n in info["notes"])


def test_the_plot_scale_comes_from_the_file_and_a_guess_says_so():
    from vvs_engine.cad.dxf import dxf_to_pdf
    _, by_layout = dxf_to_pdf(_dxf(layout_scale=100), "a.dxf")
    assert by_layout["ratio"] == 100 and not by_layout["ratio_estimated"]
    _, by_header = dxf_to_pdf(_dxf(dimscale=200.0, stamp=False), "b.dxf")
    assert by_header["ratio"] == 200 and not by_header["ratio_estimated"]
    _, guessed = dxf_to_pdf(_dxf(stamp=False), "c.dxf")
    assert guessed["ratio_estimated"] and any("uppskattad" in n for n in guessed["notes"])
    _, given = dxf_to_pdf(_dxf(layout_scale=100), "d.dxf", ratio=75)
    assert given["ratio"] == 75 and not given["ratio_estimated"]


def test_the_takeoff_takes_the_scale_from_the_cad_page(tmp_path):
    from vvs_engine.cad.dxf import dxf_to_pdf
    from vvs_engine.pipeline import analyze_page
    pdf, info = dxf_to_pdf(_dxf(), "plan.dxf")
    _, rd = _read(pdf, tmp_path)
    pa = analyze_page(rd.pages[0])
    assert pa.scale.state == "VERIFIED" and pa.scale.evidence[0].kind == "cad_units"
    assert pa.scale.meters_per_pt == pytest.approx(info["meters_per_pt"])


def test_a_dwg_without_a_converter_says_what_to_do(monkeypatch):
    from vvs_engine.cad import dwg
    from vvs_engine.cad.dxf import CadReadError
    monkeypatch.delenv("VVS_DWG2DXF", raising=False)
    monkeypatch.delenv("VVS_ODA_CONVERTER", raising=False)
    monkeypatch.setattr(dwg.shutil, "which", lambda name: None)
    with pytest.raises(CadReadError, match="DXFOUT"):
        dwg.dwg_to_dxf(b"AC1032" + b"\0" * 100)


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("cadup")
    os.environ["VVS_DATABASE_URL"] = f"sqlite:///{tmp}/test.db"
    os.environ["VVS_STORAGE_ROOT"] = str(tmp / "storage")
    os.environ["VVS_SECRET_KEY"] = "test"
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "backend")))
    for m in list(sys.modules):
        if m.startswith("app"):
            del sys.modules[m]
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as c:
        yield c


def test_a_dxf_is_uploaded_listed_exported_and_laid_out_again(client):
    client.post("/api/auth/register", json={"email": "first@example.com", "password": "hemligt1"})
    tok = client.post("/api/auth/register", json={"email": "cad@example.com", "password": "hemligt1"}).json()["access_token"]
    H = {"Authorization": f"Bearer {tok}"}
    p = client.post("/api/projects", json={"name": "Kv CAD", "contract_form": "ABT06"}, headers=H).json()
    data = _dxf(layout_scale=50)
    r = client.post(f"/api/projects/{p['id']}/drawings", files={"file": ("plan.dxf", data, "application/dxf")}, headers=H)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["filename"] == "plan.pdf" and d["cad"]["ratio"] == 50 and d["cad"]["format"] == "dxf"
    again = client.post(f"/api/projects/{p['id']}/drawings", files={"file": ("plan.dxf", data, "application/dxf")},
                        headers=H).json()
    assert again.get("duplicate") and again["id"] == d["id"]
    full = client.get(f"/api/drawings/{d['id']}/cad", headers=H).json()
    assert any(b["name"] == "RADIATOR" and b["count"] == 3 for b in full["blocks"])
    x = client.get(f"/api/drawings/{d['id']}/cad.xlsx", headers=H)
    assert x.status_code == 200 and x.content[:2] == b"PK"
    pdf = client.get(f"/api/drawings/{d['id']}/file", headers=H)
    assert pdf.content.startswith(b"%PDF")
    n = client.post(f"/api/drawings/{d['id']}/cad/relayout?scale=100", headers=H).json()
    assert n["id"] != d["id"] and n["cad"]["ratio"] == 100 and "(1-100)" in n["filename"]
    dwg = client.post(f"/api/projects/{p['id']}/drawings", files={"file": ("plan.dwg", b"AC1032" + b"\0" * 200, "application/acad")},
                      headers=H)
    assert dwg.status_code in (200, 400)
    if dwg.status_code == 400:
        assert "DXF" in dwg.json()["detail"]
    plain = client.post(f"/api/projects/{p['id']}/drawings", files={"file": ("x.txt", b"hej", "text/plain")}, headers=H)
    assert plain.status_code == 400 and "DXF" in plain.json()["detail"]
