#!/usr/bin/env python3
"""
Optimize 4K travel photos for GitHub Pages using macOS built-in `sips`.

Generates:
  - 4K display images (max 3840px wide, AVIF quality 62) in travel/photos/<slug>/
  - Fast preview thumbnails (max 640px wide, AVIF quality 58) in travel/photos/<slug>/thumbs/

Usage:
  python3 scripts/optimize_photos.py --input "~/Downloads/Travel Photos" --output "travel/photos"
"""

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path


def slugify(name: str) -> str:
    s = name.lower().strip()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return s.strip("-")


def optimize_image(src: Path, dst_full: Path, dst_thumb: Path, max_dim: int, full_q: int, thumb_dim: int, thumb_q: int, fmt: str):
    dst_full.parent.mkdir(parents=True, exist_ok=True)
    dst_thumb.parent.mkdir(parents=True, exist_ok=True)

    # 4K display image
    subprocess.run(
        [
            "sips",
            "-Z", str(max_dim),
            "-s", "format", fmt,
            "-s", "formatOptions", str(full_q),
            str(src),
            "--out", str(dst_full),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    # Fast thumbnail
    subprocess.run(
        [
            "sips",
            "-Z", str(thumb_dim),
            "-s", "format", fmt,
            "-s", "formatOptions", str(thumb_q),
            str(src),
            "--out", str(dst_thumb),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


# Custom grouping map for the initial collection; any unmapped photo falls back to its folder name.
LOCATION_GROUPS = {
    "12 Apostles 1.jpg": ("twelve-apostles", "12-apostles-1"),
    "12 Apostles 2.jpg": ("twelve-apostles", "12-apostles-2"),
    "12 Apostles 3.jpg": ("twelve-apostles", "12-apostles-3"),
    "Wineglass Bay 1.jpg": ("freycinet-tasmania", "wineglass-bay-1"),
    "Cape Tourville Lighthouse 1.jpg": ("freycinet-tasmania", "cape-tourville-lighthouse-1"),
    "Cradle Mountain 1.jpg": ("cradle-mountain", "cradle-mountain-1"),
    "Cradle Mountain 2.jpg": ("cradle-mountain", "cradle-mountain-2"),
    "Cradle Mountain 3.jpg": ("cradle-mountain", "cradle-mountain-3"),
    "Cradle Mountain 4.jpg": ("cradle-mountain", "cradle-mountain-4"),
    "Sydney Harbour Bridge 1.jpg": ("sydney-harbour", "sydney-harbour-bridge-1"),
    "Upper Pierce Reservior.jpg": ("singapore", "upper-peirce-reservoir"),
    "Marina Lighthouse.jpg": ("singapore", "raffles-marina-lighthouse"),
    "MacRitchie Reservior.jpg": ("singapore", "macritchie-reservoir"),
}


def main():
    parser = argparse.ArgumentParser(description="Optimize 4K travel photos into AVIF + thumbnails.")
    parser.add_argument("--input", default=os.path.expanduser("~/Downloads/Travel Photos"))
    parser.add_argument("--output", default="travel/photos")
    parser.add_argument("--max-dim", type=int, default=3840, help="Max pixel dimension for 4K photo")
    parser.add_argument("--quality", type=int, default=78, help="Quality (1-100) for 4K photo")
    parser.add_argument("--thumb-dim", type=int, default=640, help="Max pixel dimension for thumbnail")
    parser.add_argument("--thumb-quality", type=int, default=58, help="Quality (1-100) for thumbnail")
    parser.add_argument("--format", default="avif", choices=["avif", "jpeg"])
    args = parser.parse_args()

    in_root = Path(os.path.expanduser(args.input))
    out_root = Path(args.output)
    ext = "avif" if args.format == "avif" else "jpg"

    if not in_root.exists():
        print(f"Input directory not found: {in_root}", file=sys.stderr)
        sys.exit(1)

    exts = {".jpg", ".jpeg", ".png", ".heic", ".webp"}
    sources = sorted(p for p in in_root.rglob("*") if p.is_file() and p.suffix.lower() in exts)

    total_orig = 0
    total_opt = 0
    total_thumb = 0

    for src in sources:
        if src.name in LOCATION_GROUPS:
            loc_slug, file_slug = LOCATION_GROUPS[src.name]
        else:
            loc_slug = slugify(src.parent.name)
            file_slug = slugify(src.stem)

        dst_full = out_root / loc_slug / f"{file_slug}.{ext}"
        dst_thumb = out_root / loc_slug / "thumbs" / f"{file_slug}.{ext}"

        optimize_image(
            src, dst_full, dst_thumb,
            max_dim=args.max_dim, full_q=args.quality,
            thumb_dim=args.thumb_dim, thumb_q=args.thumb_quality,
            fmt=args.format,
        )

        orig_sz = src.stat().st_size
        opt_sz = dst_full.stat().st_size
        th_sz = dst_thumb.stat().st_size
        total_orig += orig_sz
        total_opt += opt_sz
        total_thumb += th_sz

        print(
            f"{loc_slug}/{file_slug}.{ext}: "
            f"{orig_sz/1e6:.2f} MB -> {opt_sz/1e3:.0f} KB (4K) + {th_sz/1e3:.0f} KB (thumb)"
        )

    saved_pct = (1 - (total_opt + total_thumb) / total_orig) * 100 if total_orig else 0
    print("-" * 72)
    print(
        f"Total ({len(sources)} photos): {total_orig/1e6:.2f} MB -> "
        f"{total_opt/1e6:.2f} MB (4K) + {total_thumb/1e6:.2f} MB (thumbs) "
        f"= {(total_opt+total_thumb)/1e6:.2f} MB ({saved_pct:.1f}% smaller)"
    )


if __name__ == "__main__":
    main()
