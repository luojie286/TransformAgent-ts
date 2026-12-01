"""Render the OCR test fixtures. Requires Pillow; fonts come from Windows.

The expected OCR output in tests/ocr.test.ts was recorded from these images,
so regenerating them requires re-validating those expectations.

Usage: python scripts/render_fixtures.py [output-directory]
"""

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FONT_DIR = "C:/Windows/Fonts/"


def render(path, lines, font_name, background, foreground, size=(840, 142)):
    image = Image.new("RGB", size, background)
    draw = ImageDraw.Draw(image)
    for row, line in enumerate(lines):
        face = ImageFont.truetype(FONT_DIR + font_name, 22)
        draw.text((18, 14 + row * 34), line, fill=foreground, font=face)
    image.save(path)


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "tests/fixtures")
    out.mkdir(parents=True, exist_ok=True)
    render(
        out / "english_dark.png",
        [
            "This pull request fixes a race condition in React.",
            "Run GitHub Actions to verify the fix.",
        ],
        "segoeui.ttf",
        "#0d1117",
        "#e6edf3",
    )
    render(
        out / "japanese_light.png",
        [
            "この pull request は React の race condition を修正します。",
            "テストを再実行してください。",
        ],
        "YuGothM.ttc",
        "white",
        "black",
    )
    render(
        out / "wrapped_english.png",
        [
            "The release adds a search panel for browsing",
            "large collections without leaving the current view.",
            "",
            "Keyboard shortcuts work across the entire window.",
        ],
        "segoeui.ttf",
        "white",
        "black",
        size=(840, 180),
    )
    Image.new("RGB", (300, 100), "white").save(out / "blank_white.png")

    warm = Image.new("RGB", (270, 76), "white")
    draw = ImageDraw.Draw(warm)
    face = ImageFont.truetype(FONT_DIR + "segoeui.ttf", 24)
    draw.text((12, 40), "Local OCR", fill="black", font=face)
    warm.save(out / "warm.png")


if __name__ == "__main__":
    main()
