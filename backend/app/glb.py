"""GLB-export av rörsträckor (binärt glTF). Varje sträcka blir en låda längs sin riktning, med färg per system
(COLOR_0 per hörn) och metadata i extras. Ingen tredjepartsbibliotek: en GLB är en header, en JSON-del och en
binär del. Testerna läser tillbaka filen och kontrollerar hörn, index, färg och metadata."""
from __future__ import annotations

import json
import math
import struct

# Färg per system (RGB 0–1). Okänt system får en neutral grå.
SYSTEM_COLORS = {"Tappvatten": (0.20, 0.55, 0.95), "Avlopp": (0.45, 0.45, 0.45), "Radiator": (0.95, 0.45, 0.20),
                 "Värme": (0.95, 0.45, 0.20), "Ventilation": (0.30, 0.80, 0.55), "Sprinkler": (0.85, 0.20, 0.25)}
DEFAULT_COLOR = (0.7, 0.7, 0.7)
_IDX = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]


def _basis(d):
    ref = (1.0, 0.0, 0.0) if abs(d[0]) < 0.9 else (0.0, 1.0, 0.0)
    u = (d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0])
    n = math.sqrt(sum(c * c for c in u)) or 1.0
    u = tuple(c / n for c in u)
    v = (d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0])
    return u, v


def _box(p0, p1, radius):
    dd = [p1[i] - p0[i] for i in range(3)]
    length = math.sqrt(sum(c * c for c in dd))
    if length == 0:
        raise ValueError("noll längd")
    d = tuple(c / length for c in dd)
    u, v = _basis(d)
    corners = []
    for origin in (p0, p1):
        for su in (-1, 1):
            for sv in (-1, 1):
                corners.append(tuple(origin[i] + radius * (su * u[i] + sv * v[i]) for i in range(3)))
    return corners


def build_glb(segments: list[dict]) -> bytes:
    """segments: [{p0,p1,radius,extras:{system,material,dn,key}}] i meter.

    En nod och en mesh per sträcka, så att ett klick i 3D kan peka ut exakt en rörsträcka (mesh-extras = metadata).
    """
    if not segments:
        raise ValueError("inga sträckor att exportera")
    bin_data = bytearray()
    buffer_views: list[dict] = []
    accessors: list[dict] = []
    meshes: list[dict] = []
    nodes: list[dict] = []

    def add_view(data: bytes, target: int) -> int:
        while len(bin_data) % 4:
            bin_data.extend(b"\x00")
        offset = len(bin_data)
        bin_data.extend(data)
        buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(data), "target": target})
        return len(buffer_views) - 1

    for n, seg in enumerate(segments):
        corners = _box(seg["p0"], seg["p1"], float(seg.get("radius", 0.02)))
        rgb = SYSTEM_COLORS.get((seg.get("extras") or {}).get("system", ""), DEFAULT_COLOR)
        positions = [c for corner in corners for c in corner]
        colors = [v for _ in corners for v in rgb]
        indices = [i for i in _IDX]
        mins = [min(positions[i::3]) for i in range(3)]
        maxs = [max(positions[i::3]) for i in range(3)]
        bv_pos = add_view(struct.pack("<24f", *positions), 34962)
        bv_col = add_view(struct.pack("<24f", *colors), 34962)
        bv_idx = add_view(struct.pack("<36I", *indices), 34963)
        base = len(accessors)
        accessors += [
            {"bufferView": bv_idx, "componentType": 5125, "count": 36, "type": "SCALAR"},
            {"bufferView": bv_pos, "componentType": 5126, "count": 8, "type": "VEC3", "min": mins, "max": maxs},
            {"bufferView": bv_col, "componentType": 5126, "count": 8, "type": "VEC3"},
        ]
        meshes.append({"name": f"Sträcka {n + 1}", "primitives": [
            {"attributes": {"POSITION": base + 1, "COLOR_0": base + 2}, "indices": base, "mode": 4}]})
        extras = dict(seg.get("extras") or {})
        nodes.append({"mesh": n, "name": str(extras.get("key", f"Sträcka {n + 1}")), "extras": extras})

    gltf = {
        "asset": {"version": "2.0", "generator": "dahl-crm"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_data)}],
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_bytes += b" " * (-len(json_bytes) % 4)
    bin_bytes = bytes(bin_data) + b"\x00" * (-len(bin_data) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    out = struct.pack("<4sII", b"glTF", 2, total)
    out += struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes
    out += struct.pack("<I4s", len(bin_bytes), b"BIN\x00") + bin_bytes
    return out
