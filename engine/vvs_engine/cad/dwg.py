"""DWG in: AutoCAD:s eget format görs om till DXF av ett fristående program, och läses sedan som en DXF.

DWG är ett slutet format och ingen läsare här låtsas klara det. Två program gör det på riktigt, och båda körs
som egna processer (inget länkas in i tjänsten):

* LibreDWG:s `dwg2dxf` - på sökvägen, eller där VVS_DWG2DXF pekar.
* ODA File Converter - där VVS_ODA_CONVERTER pekar (eller `ODAFileConverter` på sökvägen).

Finns inget av dem säger svaret vad som går i stället: spara ritningen som DXF i CAD-programmet.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile

from .dxf import CadReadError

NO_CONVERTER = ("DWG-filer kan inte läsas på servern ännu (ingen omvandlare för DWG är installerad). Spara ritningen "
                "som DXF i CAD-programmet - kommandot DXFOUT, eller Spara som → DXF - och ladda upp den i stället.")
TIMEOUT_S = 600


def converter() -> tuple[str, str] | None:
    """("libredwg" | "oda", sökväg) för den omvandlare som finns, eller None."""
    p = os.environ.get("VVS_DWG2DXF") or shutil.which("dwg2dxf")
    if p and os.path.exists(p):
        return ("libredwg", p)
    p = os.environ.get("VVS_ODA_CONVERTER") or shutil.which("ODAFileConverter")
    if p and os.path.exists(p):
        return ("oda", p)
    return None


def is_dwg(data: bytes) -> bool:
    return data[:4] == b"AC10" or data[:2] == b"AC" and data[2:6].isdigit()


def dwg_to_dxf(data: bytes) -> tuple[bytes, str]:
    """DXF-innehållet och vilket program som gjorde om det."""
    if not is_dwg(data):
        raise CadReadError("Filen är ingen DWG.")
    conv = converter()
    if conv is None:
        raise CadReadError(NO_CONVERTER)
    kind, exe = conv
    with tempfile.TemporaryDirectory(prefix="dwg-") as tmp:
        src_dir, out_dir = os.path.join(tmp, "in"), os.path.join(tmp, "out")
        os.makedirs(src_dir)
        os.makedirs(out_dir)
        src = os.path.join(src_dir, "ritning.dwg")
        with open(src, "wb") as fh:
            fh.write(data)
        out = os.path.join(out_dir, "ritning.dxf")
        if kind == "libredwg":
            cmd = [exe, "-y", "-o", out, src]
        else:
            # ODAFileConverter <in> <out> <version> <typ> <rekursivt> <granska> <filter>
            cmd = [exe, src_dir, out_dir, "ACAD2018", "DXF", "0", "1", "*.DWG"]
        try:
            run = subprocess.run(cmd, capture_output=True, timeout=TIMEOUT_S, check=False,
                                 env={**os.environ, "QT_QPA_PLATFORM": "offscreen"})
        except subprocess.TimeoutExpired as e:
            raise CadReadError(f"Omvandlingen av DWG tog mer än {TIMEOUT_S // 60} minuter och avbröts.") from e
        if not os.path.exists(out) or os.path.getsize(out) == 0:
            why = (run.stderr or run.stdout or b"").decode("utf-8", "replace").strip().splitlines()[-1:] or [""]
            raise CadReadError(f"DWG-filen gick inte att göra om till DXF ({why[0][:200]}). Spara den som DXF i "
                               "CAD-programmet och ladda upp den i stället.")
        with open(out, "rb") as fh:
            return fh.read(), kind
