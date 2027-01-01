"""Write the DocBlocks brand SVGs (and the OG card's paper) from hull_lettering.

Run from the repo root:  python packages/site/design/brand/make_brand.py
Then rasterize:          node packages/site/design/brand/render-brand.mjs
And the desktop icons:   python packages/desktop/scripts/generate-icons.py
"""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageOps

from hull_lettering import Paint, icon_svg, wordmark_svg

BRAND = Path(__file__).resolve().parent
REPO = BRAND.parents[3]
SITE_IMAGES = REPO / "packages/site/public/_res/siteimages"
DESKTOP_RENDERER = REPO / "packages/desktop/renderer"

ESPRESSO = "#231F18"
PAPER = "#F4F0E6"

# White faces on dark grounds take a tan shade. A real hull's black shade
# vanishes against espresso: the app's dark sidebar and the dark marketing
# pages are within a few shades of black, so a black shade leaves flat white
# blocks that read as a pixel font, most of all at the app menu's 11px.
SHADE_ON_DARK = "#8C7B57"

# The extended logo: Hull Paint. Ink faces with a tan shade on light grounds,
# white faces over a darker tan on dark grounds.
WORDMARK_LIGHT = Paint(face=ESPRESSO, shade="#B5A985")
WORDMARK_DARK = Paint(face=PAPER, shade=SHADE_ON_DARK)
# The app icon: a single D on the espresso plate, in the same paint as the
# dark wordmark.
ICON_D = Paint(face=PAPER, shade=SHADE_ON_DARK)
ICON_LAYOUT = json.loads((BRAND / "icon-layout.json").read_text())
ICON_OFFSET_Y = ICON_LAYOUT["verticalOffset"] / ICON_LAYOUT["referenceSize"]


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")
    print(f"  wrote {path.relative_to(REPO).as_posix()}")


def clean_paper(src: Path, dest: Path) -> None:
    """The OG card's paper, without the old wordmark painted into it.

    The bottom third of the original base art is clean paper; mirror it up the
    card so the texture stays continuous at every seam.
    """
    base = Image.open(src).convert("RGB")
    w, h = base.size
    band_h = h // 3
    band = base.crop((0, h - band_h, w, h))
    flipped = ImageOps.flip(band)
    paper = Image.new("RGB", (w, h))
    y, use_flipped = h - band_h, False
    paper.paste(band, (0, y))
    while y > 0:
        tile = flipped if not use_flipped else band
        y -= band_h
        paper.paste(tile, (0, y))
        use_flipped = not use_flipped
    paper.save(dest, "PNG", optimize=True)
    print(f"  wrote {dest.relative_to(REPO).as_posix()}")


def main() -> None:
    # One line, never stacked: the trademark is the single word DOCBLOCKS, and
    # the USPTO reads a two-line "DOC / BLOCKS" lockup as two words.
    write(SITE_IMAGES / "docblocks.svg", wordmark_svg(["DOCBLOCKS"], WORDMARK_LIGHT))
    write(SITE_IMAGES / "docblocks-dark.svg", wordmark_svg(["DOCBLOCKS"], WORDMARK_DARK))

    # The app menu and the site's boot splash show only the app icon's D, to
    # save width: transparent, trimmed like the glyph, in the wordmarks' paints.
    for folder in (SITE_IMAGES, DESKTOP_RENDERER):
        write(folder / "docblocks-mark.svg", icon_svg(["D"], WORDMARK_LIGHT, None, fill=0.98))
        write(folder / "docblocks-mark-dark.svg", icon_svg(["D"], WORDMARK_DARK, None, fill=0.98))

    # docb.lk keeps its own lockup; the period is part of the address.
    write(BRAND / "docblk.svg", wordmark_svg(["DOC", "B.LK"], WORDMARK_LIGHT, title="docb.lk"))

    write(BRAND / "app-icon.svg", icon_svg(["D"], ICON_D, ESPRESSO, offset_y=ICON_OFFSET_Y))
    write(
        BRAND / "app-icon-square.svg",
        icon_svg(["D"], ICON_D, ESPRESSO, radius=0, offset_y=ICON_OFFSET_Y),
    )
    # Maskable icons keep their content inside the central 80% circle.
    write(
        BRAND / "app-icon-maskable.svg",
        icon_svg(["D"], ICON_D, ESPRESSO, radius=0, fill=0.5, offset_y=ICON_OFFSET_Y),
    )
    # A transparent glyph, trimmed tight; generate-icons.py and the Android
    # adaptive icon add their own plate and padding.
    write(BRAND / "app-icon-glyph.svg", icon_svg(["D"], ICON_D, None, fill=0.98))

    clean_paper(REPO / "packages/site/design/ogbase.png", BRAND / "og-paper.png")


if __name__ == "__main__":
    main()
