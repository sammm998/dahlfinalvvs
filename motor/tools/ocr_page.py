"""OCR av ett ritningsblad för motorn: beteckningar som bara är ritade streck (SHX utan text) läses med tesseract.

Användning: python3 ocr_page.py <pdf> <sida 1-baserad> [dpi]
Skriver JSON: [{"str", "x", "y", "w", "size", "ocr"}] i PDF-punkter med y uppåt (samma som portalens OCR-knapp).
Två varv som i portalen: bladet som det är och ett där tunna streck förtjockats; unionen används.
"""
import json
import subprocess
import sys
import tempfile
import os

import pymupdf


def words(png: str):
    out = subprocess.run(["tesseract", png, "-", "--psm", "11", "-l", "eng", "tsv"], capture_output=True, text=True, timeout=600).stdout
    line = {}
    for r in out.splitlines()[1:]:
        c = r.split("\t")
        if len(c) < 12 or not c[11].strip():
            continue
        key = (c[2], c[3], c[4])
        line.setdefault(key, []).append((c[11].strip(), int(c[6]), int(c[7]), int(c[8]), int(c[9]), float(c[10])))
    # tesseract delar ofta "S161-75" i "S161-" och "75": ord på samma rad med litet mellanrum fogas också ihop
    for ws in line.values():
        ws.sort(key=lambda w: w[1])
        for w in ws:
            yield w
        i = 0
        while i < len(ws) - 1:
            a, b = ws[i], ws[i + 1]
            gap = b[1] - (a[1] + a[3])
            h = max(a[4], b[4])
            if gap < 0.7 * h and (a[0].endswith("-") or b[0].startswith("-") or a[0][-1:].isalpha() and b[0][:1].isdigit()):
                x0, y0 = min(a[1], b[1]), min(a[2], b[2])
                x1, y1 = max(a[1] + a[3], b[1] + b[3]), max(a[2] + a[4], b[2] + b[4])
                yield a[0] + b[0], x0, y0, x1 - x0, y1 - y0, min(a[5], b[5])
            i += 1


def thicken(src: str, dst: str) -> bool:
    """Andra varvet: svärta och förtjocka tunna streck (SHX-text). OpenCV finns i plattformens bild, Pillow som reserv."""
    try:
        import cv2
        import numpy as np
        im = cv2.imread(src, cv2.IMREAD_GRAYSCALE)
        _, b = cv2.threshold(im, 200, 255, cv2.THRESH_BINARY)
        cv2.imwrite(dst, cv2.erode(b, np.ones((3, 3), np.uint8)))
        return True
    except Exception:
        pass
    try:
        from PIL import Image, ImageFilter
        Image.open(src).point(lambda v: 0 if v < 200 else 255).filter(ImageFilter.MinFilter(3)).save(dst)
        return True
    except Exception:
        return False


def main():
    path, page_no = sys.argv[1], int(sys.argv[2])
    dpi = int(sys.argv[3]) if len(sys.argv) > 3 else 250
    doc = pymupdf.open(path)
    page = doc[page_no - 1]
    H = page.mediabox.height  # PDF-koordinater: y uppåt i den oroterade sidan
    sc = dpi / 72.0
    # Pixmappen följer sidans rotation; tillbaka till PDF-koordinater via sidans inversa transform
    inv = ~page.rotation_matrix if page.rotation else pymupdf.Identity
    found = []
    # Delas i rutor (~1800 px): tesseract läser små etiketter sämre i en hel A0/A1 än i bitar
    R = page.rect
    T = 1800 / sc
    ov = 120 / sc
    with tempfile.TemporaryDirectory() as td:
        y = R.y0
        while y < R.y1:
            x = R.x0
            while x < R.x1:
                clip = pymupdf.Rect(x, y, min(R.x1, x + T + ov), min(R.y1, y + T + ov))
                pm = page.get_pixmap(dpi=dpi, clip=clip, colorspace=pymupdf.csGRAY)
                variants = [os.path.join(td, "a.png")]
                pm.save(variants[0])
                variants.append(os.path.join(td, "b.png"))
                if not thicken(variants[0], variants[1]):
                    variants.pop()
                for v in variants:
                    for text, px, py, w, h, conf in words(v):
                        pipe_like = any(ch.isdigit() for ch in text) and "-" in text
                        if conf < (20 if pipe_like else 40) or not any(ch.isalpha() and ch.isupper() for ch in text) or len(text) < 2:
                            continue
                        # rutans pixlar → visad sida (clip) → oroterad PDF-sida
                        p0 = pymupdf.Point(clip.x0 + px / sc, clip.y0 + py / sc) * inv
                        p1 = pymupdf.Point(clip.x0 + (px + w) / sc, clip.y0 + (py + h) / sc) * inv
                        x0, x1 = min(p0.x, p1.x), max(p0.x, p1.x)
                        y0, y1 = min(p0.y, p1.y), max(p0.y, p1.y)
                        rec = {"str": text, "x": x0, "y": H - y1, "w": x1 - x0, "size": y1 - y0, "ocr": round(conf)}
                        if any(o["str"] == rec["str"] and abs(o["x"] - rec["x"]) < 3 and abs(o["y"] - rec["y"]) < 3 for o in found):
                            continue
                        found.append(rec)
                x += T
            y += T
    json.dump(found, sys.stdout)


if __name__ == "__main__":
    main()
