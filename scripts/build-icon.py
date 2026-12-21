#!/usr/bin/env python3
"""Build favicon, touch icons and Windows .ico assets from docs/media/icon.png.

Usage: python scripts/build-icon.py
Requirements: Pillow (pip install pillow)
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "docs" / "media" / "icon.png"
PUBLIC = ROOT / "public"
SERVER_ASSETS = ROOT / "server" / "assets"
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]


def resize(img: Image.Image, size: int) -> Image.Image:
    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f"master icon not found: {SRC}")
    PUBLIC.mkdir(exist_ok=True)
    SERVER_ASSETS.mkdir(parents=True, exist_ok=True)

    master = Image.open(SRC).convert("RGBA")
    if master.size != (1024, 1024):
        raise SystemExit(f"expected a 1024x1024 master icon, got {master.size}")

    resize(master, 512).save(PUBLIC / "icon-512.png", optimize=True)
    resize(master, 192).save(PUBLIC / "icon-192.png", optimize=True)
    resize(master, 32).save(PUBLIC / "favicon-32x32.png", optimize=True)
    resize(master, 16).save(PUBLIC / "favicon-16x16.png", optimize=True)

    # Apple touch icons are flattened onto a solid deep-space backdrop.
    touch = Image.new("RGBA", (180, 180), (4, 7, 20, 255))
    touch.alpha_composite(resize(master, 172), (4, 4))
    touch.convert("RGB").save(PUBLIC / "apple-touch-icon.png", optimize=True)

    ico_base = resize(master, 256)
    sizes = [(size, size) for size in ICO_SIZES]
    ico_base.save(PUBLIC / "favicon.ico", format="ICO", sizes=sizes)
    ico_base.save(SERVER_ASSETS / "icon.ico", format="ICO", sizes=sizes)

    print("built:")
    for path in [
        PUBLIC / "icon-512.png",
        PUBLIC / "icon-192.png",
        PUBLIC / "favicon-32x32.png",
        PUBLIC / "favicon-16x16.png",
        PUBLIC / "apple-touch-icon.png",
        PUBLIC / "favicon.ico",
        SERVER_ASSETS / "icon.ico",
    ]:
        print(f"  {path.relative_to(ROOT)}  ({path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()