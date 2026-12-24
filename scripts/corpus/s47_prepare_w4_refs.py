"""S4.7 阶段 1：从 W4 真迹页裁切 16 张干净单字作为 FontDiffuser 风格参考。

严格只读 `handing/_corpus_cache/w4/` 下已缓存的页面 PNG（对应 writer=4 / train-a），
不读取 val/blind 桶，不修改任何原始照片。输出：
  handing/_corpus_cache/fontdiffuser/w4_refs/ref-01.png … ref-16.png
  handing/_corpus_cache/_preview/s47-w4-refs.png
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps
from scipy import ndimage


ROOT = Path(__file__).resolve().parents[2]
PAGE_DIR = ROOT / "handing" / "_corpus_cache" / "w4"
REF_DIR = ROOT / "handing" / "_corpus_cache" / "fontdiffuser" / "w4_refs"
PREVIEW_DIR = ROOT / "handing" / "_corpus_cache" / "_preview"
PAGE_NAMES = [
    "IMG_20261219_163615.png",
    "IMG_20261219_163619.png",
    "IMG_20261219_163622.png",
    "IMG_20261219_163626.png",
]

TARGET = 96
MARGIN = 0.12


def load_binary(page: Path, rotate: int = 90) -> tuple[np.ndarray, np.ndarray]:
    image = Image.open(page).convert("L")
    if rotate:
        image = image.rotate(rotate, expand=True)
    image = ImageOps.autocontrast(image)
    gray = np.asarray(image, dtype=np.float32)
    # 纸张为亮底、墨为暗字；局部均值自适应阈值，适配手机翻拍的亮度不均。
    background = ndimage.uniform_filter(gray, size=41)
    binary = (gray < background - 18) & (gray < 175)
    binary = ndimage.binary_opening(binary, structure=np.ones((2, 2)))
    binary = ndimage.binary_closing(binary, structure=np.ones((2, 2)))
    # 去掉横线/竖线：连续长游程属于纸张格线，不参与单字裁切。
    rows, cols = binary.shape
    for y in range(rows):
        row = binary[y]
        if row.sum() < cols * 0.25:
            continue
        padded = np.concatenate(([False], row, [False]))
        edges = np.flatnonzero(padded[1:] != padded[:-1])
        for start, end in zip(edges[::2], edges[1::2]):
            if end - start > cols * 0.25:
                binary[y, start:end] = False
    return gray, binary


def pick_components(binary: np.ndarray) -> list[dict]:
    labels, count = ndimage.label(binary, structure=np.ones((3, 3)))
    slices = ndimage.find_objects(labels)
    items: list[dict] = []
    height, width = binary.shape
    for index, box in enumerate(slices, start=1):
        if box is None:
            continue
        top, bottom = box[0].start, box[0].stop
        left, right = box[1].start, box[1].stop
        box_h = bottom - top
        box_w = right - left
        if not (16 <= box_h <= 96 and 16 <= box_w <= 96):
            continue
        aspect = box_w / max(1, box_h)
        if not (0.62 <= aspect <= 1.55):
            continue
        area = int((labels[box] == index).sum())
        fill = area / max(1, box_h * box_w)
        if not (0.10 <= fill <= 0.52):
            continue
        if top < 8 or left < 8 or bottom > height - 8 or right > width - 8:
            continue
        items.append(
            {
                "box": (left, top, right, bottom),
                "area": area,
                "fill": fill,
                "aspect": aspect,
                "score": area * fill / (1.0 + abs(aspect - 1.0)),
            }
        )
    items.sort(key=lambda item: item["score"], reverse=True)
    return items


def crop_char(gray: np.ndarray, binary: np.ndarray, box: tuple[int, int, int, int]) -> Image.Image:
    left, top, right, bottom = box
    pad = int(max(right - left, bottom - top) * 0.18)
    left = max(0, left - pad)
    top = max(0, top - pad)
    right = min(gray.shape[1], right + pad)
    bottom = min(gray.shape[0], bottom + pad)
    patch = gray[top:bottom, left:right].copy()
    patch[~binary[top:bottom, left:right]] = 255
    patch = np.clip((patch - 60) / 150.0, 0.0, 1.0)
    patch = (patch * 255).astype(np.uint8)
    image = Image.fromarray(patch, mode="L")
    side = int(max(image.size) / (1 - 2 * MARGIN))
    canvas = Image.new("L", (side, side), 255)
    canvas.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
    return canvas.resize((TARGET, TARGET), Image.LANCZOS)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rotate", type=int, default=90)
    parser.add_argument("--limit", type=int, default=16)
    args = parser.parse_args()

    REF_DIR.mkdir(parents=True, exist_ok=True)
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)

    picked: list[Image.Image] = []
    for page_name in PAGE_NAMES:
        page = PAGE_DIR / page_name
        if not page.exists():
            continue
        gray, binary = load_binary(page, rotate=args.rotate)
        for item in pick_components(binary):
            if len(picked) >= args.limit:
                break
            picked.append(crop_char(gray, binary, item["box"]))
        if len(picked) >= args.limit:
            break

    if len(picked) < args.limit:
        raise SystemExit(f"仅裁出 {len(picked)} 张，请调整阈值或换页")

    for index, image in enumerate(picked, start=1):
        image.save(REF_DIR / f"ref-{index:02d}.png")

    sheet = Image.new("L", (TARGET * 4 + 20 * 5, TARGET * 4 + 20 * 5), 255)
    for index, image in enumerate(picked):
        row, col = divmod(index, 4)
        sheet.paste(image, (20 + col * (TARGET + 20), 20 + row * (TARGET + 20)))
    sheet.convert("RGB").save(PREVIEW_DIR / "s47-w4-refs.png")
    print(f"refs={len(picked)} -> {REF_DIR}")
    print(f"preview -> {PREVIEW_DIR / 's47-w4-refs.png'}")


if __name__ == "__main__":
    main()
