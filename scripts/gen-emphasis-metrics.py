"""Generates src/lib/ai-edition/captions/emphasis/fontMetrics.data.json: the advance widths the
emphasis layout measures with, read from the shipped fonts and from the system Baskerville."""
import json
import os
import sys

from fontTools.ttLib import TTCollection, TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "src/lib/ai-edition/captions/emphasis/fontMetrics.data.json")
BASKERVILLE = "/System/Library/Fonts/Supplemental/Baskerville.ttc"

RANGES = [(0x20, 0x7E), (0xA0, 0xFF), (0x370, 0x3FF), (0x2010, 0x2027), (0x2190, 0x2193), (0x20AC, 0x20AC)]


def full_name(font):
    return font["name"].getDebugName(4)


def describe(font):
    cmap = font.getBestCmap()
    hmtx = font["hmtx"]
    advances = {}
    for lo, hi in RANGES:
        for cp in range(lo, hi + 1):
            glyph = cmap.get(cp)
            if glyph is not None:
                advances[chr(cp)] = hmtx[glyph][0]
    return {
        "unitsPerEm": font["head"].unitsPerEm,
        "ascent": font["hhea"].ascent,
        "descent": -font["hhea"].descent,
        "capHeight": getattr(font["OS/2"], "sCapHeight", 0),
        "advances": advances,
    }


def main():
    fonts = {}
    for family, rel in [
        ("Geologica Black", "public/fonts/GeologicaBlack-Regular.ttf"),
        ("Syne ExtraBold", "public/fonts/SyneExtraBold-Regular.ttf"),
        ("LT Remark Black Italic", "public/fonts/LTRemarkBlackItalic-Regular.otf"),
        # The weight graphics draw (Editorial and Tutorial titleFont).
        ("Inter", "public/fonts/Inter-Bold.ttf"),
    ]:
        fonts[family] = describe(TTFont(os.path.join(ROOT, rel), lazy=True))
    found = None
    for face in TTCollection(BASKERVILLE, lazy=True).fonts:
        if full_name(face) == "Baskerville Bold Italic":
            found = face
    if found is None:
        sys.exit("Baskerville Bold Italic not found in " + BASKERVILLE)
    fonts["Baskerville Bold Italic"] = describe(found)
    data = {"version": 1, "generatedBy": "scripts/gen-emphasis-metrics.py", "fonts": fonts}
    with open(OUT, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(data, ensure_ascii=False, sort_keys=True, indent=1) + "\n")
    for family, font in sorted(fonts.items()):
        print(family, font["unitsPerEm"], font["ascent"], font["descent"], font["capHeight"], len(font["advances"]))


main()
