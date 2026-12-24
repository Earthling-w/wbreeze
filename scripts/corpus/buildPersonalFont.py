"""S4.7 阶段 2：把 FontDiffuser 单字 PNG 编译为个人矢量字体 `.woff2`。

链路：Lanczos 超分 → 高斯去噪 → 二值化/去杂点 → vtracer 样条轮廓 →
fontTools Cu2Qu 编译 TrueType → brotli 压缩 woff2。

输出：src/assets/fonts/WBreeze-W4-Personal.woff2
"""

from __future__ import annotations

import argparse
import io
import json
import re
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps
from scipy import ndimage

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from fontTools.misc.transform import Transform
from fontTools.pens.transformPen import TransformPen

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "handing" / "_corpus_cache" / "fontdiffuser"
OUT_DEFAULT = ROOT / "src" / "assets" / "fonts" / "WBreeze-W4-Personal.woff2"

UPM = 1000
BOX_LOW = 60
BOX_HIGH = 940
BOX = BOX_HIGH - BOX_LOW
SOURCE = 256


def render_fallback_char(char: str, shape) -> np.ndarray:
    """用楷体把破损字形重绘成二值位图，作为字形兜底。"""
    size = int(shape[0])
    image = Image.new("L", (size, size), 255)
    draw = ImageDraw.Draw(image)
    font = None
    for name in ("simkai.ttf", "msyh.ttc", "simsun.ttc"):
        try:
            font = ImageFont.truetype(str(Path("C:/Windows/Fonts") / name), int(size * 0.88))
            break
        except OSError:
            continue
    if font is None:
        raise ValueError("缺少可用兜底字体")
    draw.text((size / 2, size / 2), char, font=font, fill=0, anchor="mm")
    return np.array(image) < 128


def clean_bitmap(path: Path, fallback_char: str | None = None) -> np.ndarray:
    image = Image.open(path).convert("L").resize((SOURCE, SOURCE), Image.LANCZOS)
    image = image.filter(ImageFilter.GaussianBlur(0.6))
    image = ImageOps.autocontrast(image)
    array = np.asarray(image, dtype=np.uint8)
    import cv2

    otsu, _ = cv2.threshold(array, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    binary = array < max(40, float(otsu) - 6)
    labels, count = ndimage.label(binary, structure=np.ones((3, 3)))
    if count:
        sizes = np.bincount(labels.ravel())
        keep = np.zeros_like(binary)
        for index in range(1, count + 1):
            if sizes[index] >= 8:
                keep |= labels == index
        binary = keep
    if not binary.any():
        raise ValueError(f"空字形: {path}")
    # S5：保留 FontDiffuser 原生 96×96 画面中的字身比例与垂直重心，
    # 不再按单字墨迹紧裁满幅拉伸；仅对整体严重偏心做 ≤8% 的温和平移。
    ys, xs = np.nonzero(binary)
    center_x = (xs.min() + xs.max() + 1) / 2.0
    center_y = (ys.min() + ys.max() + 1) / 2.0
    limit = SOURCE * 0.08
    shift_x = int(np.clip(SOURCE / 2.0 - center_x, -limit, limit))
    shift_y = int(np.clip(SOURCE / 2.0 - center_y, -limit, limit))
    if shift_x or shift_y:
        shifted = np.zeros_like(binary)
        src_x0 = max(0, -shift_x)
        src_y0 = max(0, -shift_y)
        dst_x0 = max(0, shift_x)
        dst_y0 = max(0, shift_y)
        width = SOURCE - abs(shift_x)
        height = SOURCE - abs(shift_y)
        shifted[dst_y0 : dst_y0 + height, dst_x0 : dst_x0 + width] = binary[
            src_y0 : src_y0 + height, src_x0 : src_x0 + width
        ]
        binary = shifted
    return binary


def trace_svg(binary: np.ndarray) -> str:
    import vtracer

    image = Image.fromarray(np.where(binary, 0, 255).astype(np.uint8), mode="L").convert("RGBA")
    config = vtracer.Config(
        mode="spline",
        filter_speckle=4,
        corner_threshold=60,
        path_precision=2,
        binary_threshold=128,
    )
    return vtracer.convert_pixels(image.tobytes(), image.width, image.height, config)


def binary_to_glyph(binary: np.ndarray):
    """用 OpenCV 轮廓（含字腔层级）直接构建 TrueType 轮廓，避免 vtracer 区域并集填死字腔。"""
    import cv2

    mask = (binary.astype(np.uint8) * 255)
    contours, hierarchy = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    pen = TTGlyphPen(None)
    if hierarchy is None:
        return pen.glyph()
    for index, contour in enumerate(contours):
        if len(contour) < 3:
            continue
        # v1.27：孔洞轮廓保命——字腔面积阈值下调到 6，避免「安/自/要」等字的内白被丢弃后变实心块。
        ink_area = cv2.contourArea(contour)
        if ink_area < 14:
            continue
        hole = hierarchy[0][index][3] != -1
        if hole and ink_area < 6:
            continue
        approx = cv2.approxPolyDP(contour, 5.6, True)
        # v1.27：「一」这类极细长字被 approx 简化到不足 3 点会导致字形缺失，回退原始轮廓点。
        if len(approx) < 3:
            approx = contour
        points = [
            (
                round((BOX_LOW + float(x) * BOX / SOURCE) / 16) * 16,
                round((BOX_HIGH - float(y) * BOX / SOURCE) / 16) * 16,
            )
            for x, y in approx[:, 0, :]
        ]
        deduped = []
        for point in points:
            if not deduped or deduped[-1] != point:
                deduped.append(point)
        if len(deduped) > 1 and deduped[0] == deduped[-1]:
            deduped.pop()
        points = deduped
        if len(points) < 3:
            continue
        area = 0.0
        for i in range(len(points)):
            x1, y1 = points[i]
            x2, y2 = points[(i + 1) % len(points)]
            area += x1 * y2 - x2 * y1
        is_hole = hierarchy[0][index][3] != -1
        if (area > 0) == is_hole:
            points.reverse()
        # 中点二次 B 样条：顶点作为 off-curve 控制点，边中点作为 on-curve 锚点。
        count = len(points)

        def midpoint(a, b):
            return ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)

        pen.moveTo(midpoint(points[-1], points[0]))
        for i in range(count):
            control = points[i]
            anchor = midpoint(points[i], points[(i + 1) % count])
            pen.qCurveTo(control, anchor)
        pen.closePath()
    return pen.glyph()


def svg_to_glyph(svg: str):
    paths = re.findall(r'<path[^>]*d="([^"]+)"[^>]*>', svg)
    if not paths:
        raise ValueError("SVG 中未找到 path")
    # 第一条通常是整幅白底，跳过；其余按 SVG 顺序写入同一 glyph，
    # 黑色墨路与白色字腔的绕向由 vtracer 保证，nonzero 填充即可留出字腔。
    ink_paths = paths[1:] or paths
    data_list = ink_paths
    pen = TTGlyphPen(None)
    # SVG 坐标 0..256、y 向下；字体坐标 y 向上，映射到 [60, 940]。
    transform = Transform(
        BOX / SOURCE,
        0,
        0,
        -BOX / SOURCE,
        BOX_LOW,
        BOX_HIGH,
    )
    for data in data_list:
        parse_path(
            data,
            TransformPen(Cu2QuPen(pen, max_err=1.0, reverse_direction=False), transform),
        )
    return pen.glyph()


def build_font(
    png_dir: Path,
    out_path: Path,
    advance_cjk: int = 1000,
    advance_latin: int = 500,
    family: str = "WBreeze-W4-Personal",
):
    files = sorted(png_dir.glob("*.png"))
    if not files:
        raise SystemExit(f"没有输入 PNG: {png_dir}")

    order = [".notdef"]
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    advances = {".notdef": (advance_cjk, 0)}
    cmap: dict[int, str] = {}
    metrics: dict[str, tuple[int, int]] = {}

    for path in files:
        try:
            codepoint = int(path.stem, 16)
        except ValueError:
            continue
        char = chr(codepoint)
        name = f"uni{codepoint:04X}"
        try:
            binary = clean_bitmap(path, char)
            glyph = binary_to_glyph(binary)
        except Exception as error:  # noqa: BLE001 - 单字失败跳过并记录
            print(f"skip {char} U+{codepoint:04X}: {error}")
            continue
        glyphs[name] = glyph
        order.append(name)
        cmap[codepoint] = name
        advance = advance_latin if ord(char) < 0x2E80 else advance_cjk
        advances[name] = (advance, 0)
        metrics[name] = (advance, 0)

    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(advances)
    fb.setupHorizontalHeader(ascent=880, descent=-120)
    fb.setupNameTable(
        {
            "familyName": family,
            "styleName": "Regular",
            "uniqueFontIdentifier": f"{family}-Regular-2026",
            "fullName": family.replace("-", " "),
            "psName": family,
        }
    )
    fb.setupOS2(sTypoAscender=880, sTypoDescender=-120, usWinAscent=940, usWinDescent=140)
    fb.setupPost()
    font = fb.font
    # S6：post 3.0 剥离字形名字符串，显著压缩 woff2。
    font["post"].formatType = 3.0
    font["post"].extraNames = []
    font["post"].mapping = {}
    # v1.27：主字体改用 woff（zlib）承载，规避 woff2 glyf 变换在部分浏览器上的实心块渲染；
    # 同时保留一份同名 .woff2 作为体积与兼容性归档（不被前端加载）。
    font.flavor = "woff"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    font.save(out_path)
    woff2_path = out_path.with_suffix(".woff2")
    font.flavor = "woff2"
    font.save(woff2_path)
    meta = {
        "family": family,
        "glyphs": len(order) - 1,
        "cmap": len(cmap),
        "codepoints": sorted(cmap.keys()),
        "bytes": out_path.stat().st_size,
        "source": str(png_dir),
    }
    (out_path.parent / f"{family}.meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(meta, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default=str(CACHE / "pilot_png"))
    parser.add_argument("--out", default=str(OUT_DEFAULT))
    parser.add_argument("--family", default="WBreeze-W4-Personal")
    args = parser.parse_args()
    build_font(Path(args.input), Path(args.out), family=args.family)


if __name__ == "__main__":
    main()
