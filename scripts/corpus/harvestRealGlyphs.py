"""v1.26 真迹收割：离线 OCR + 行内字符切分，输出真实手写单字切片。

仅读取 handing/_corpus_cache/w*/ 下的原始照片，写入 handing/_corpus_cache/real_harvest/。
不进入发布目录，不读取 val/blind（当前语料也无该划分）。
"""
import argparse
import json
import sys
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

try:
    from rapidocr_onnxruntime import RapidOCR
except ImportError:
    print("MISSING rapidocr_onnxruntime", file=sys.stderr)
    sys.exit(2)

CACHE = Path("handing/_corpus_cache")
HARVEST = CACHE / "real_harvest"


def line_segments(crop_gray):
    """按竖直投影切分行内单字，返回等宽合理的字符框。"""
    mask = (crop_gray < 128).astype(np.uint8)
    if mask.sum() < 20:
        return []
    projection = mask.sum(axis=0)
    active = projection > max(1, int(crop_gray.shape[0] * 0.02))
    segments = []
    start = None
    for x, on in enumerate(active):
        if on and start is None:
            start = x
        elif not on and start is not None:
            segments.append((start, x))
            start = None
    if start is not None:
        segments.append((start, len(active)))
    merged = []
    for seg in segments:
        if merged and seg[0] - merged[-1][1] < 3:
            merged[-1] = (merged[-1][0], seg[1])
        else:
            merged.append(list(seg))
    return [tuple(seg) for seg in merged if seg[1] - seg[0] >= 6]


def sharpness(image):
    return float(cv2.Laplacian(image, cv2.CV_64F).var())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--min-score", type=float, default=0.94)
    parser.add_argument("--offset", type=int, default=0)
    args = parser.parse_args()

    engine = RapidOCR()
    pages = sorted((CACHE / args.writer).glob("*.png"))[args.offset : args.offset + args.limit]
    out_dir = HARVEST / args.writer
    out_dir.mkdir(parents=True, exist_ok=True)
    stats = {
        "writer": args.writer,
        "pages": len(pages),
        "lines": 0,
        "lines_labeled": 0,
        "chars_saved": 0,
        "unique": 0,
        "rejected_count_mismatch": 0,
        "rejected_ink": 0,
    }
    chosen = {}
    for page in pages:
        result, _ = engine(str(page))
        rows = result or []
        gray = np.array(Image.open(page).convert("L"))
        for box, text, score in rows:
            text = (text or "").strip()
            stats["lines"] += 1
            if not text or float(score) < args.min_score:
                continue
            xs = [point[0] for point in box]
            ys = [point[1] for point in box]
            left, right = int(max(0, min(xs))), int(min(gray.shape[1], max(xs)))
            top, bottom = int(max(0, min(ys))), int(min(gray.shape[0], max(ys)))
            if right - left < 8 or bottom - top < 8:
                continue
            line = gray[top:bottom, left:right]
            segments = line_segments(line)
            if len(segments) != len(text):
                stats["rejected_count_mismatch"] += 1
                continue
            stats["lines_labeled"] += 1
            for char, (x0, x1) in zip(text, segments):
                if not char.strip() or char in "\n\r":
                    continue
                pad = max(2, int((x1 - x0) * 0.08))
                crop = line[:, max(0, x0 - pad) : min(line.shape[1], x1 + pad)]
                if crop.size == 0:
                    continue
                ink = float((crop < 128).mean())
                if not 0.08 <= ink <= 0.36:
                    stats["rejected_ink"] += 1
                    continue
                quality = sharpness(crop) - abs(ink - 0.18) * 1000
                key = char
                if key not in chosen or quality > chosen[key][0]:
                    chosen[key] = (quality, crop.copy(), ink)
    for char, (_, crop, _) in chosen.items():
        height, width = crop.shape
        side = max(height, width)
        canvas = np.full((side, side), 255, dtype=np.uint8)
        canvas[(side - height) // 2 : (side - height) // 2 + height, (side - width) // 2 : (side - width) // 2 + width] = crop
        cv2.imwrite(str(out_dir / f"{ord(char):04X}.png"), canvas)
    stats["chars_saved"] = len(chosen)
    stats["unique"] = len(chosen)
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
