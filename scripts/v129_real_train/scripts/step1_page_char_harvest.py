"""WBreeze v1.29 · Stage 1: 全页逐字高精度识别与干净真迹数据集构建。

相比 v1.26 的 4 项关键升级：
1. 纸面去阴影 + 去横线预处理，消除横线粘连与页边黑块；
2. 支持 RapidOCR 行检测 + 粘连字按中位字宽智能切分 + 左右偏旁误拆自动合并（不再因切分数 != 文本长度丢弃 97% 的行）；
3. 五重防坏字硬闸（宽高比、墨量、包围盒填充率、四边贴边检测、单字 OCR 回环二次核验），彻底杜绝 ▮ 黑块与 | 竖条；
4. 输出完整可追溯 manifest.jsonl + 20×20 [标准字 | 真迹字] 目检拼图 + FontDiffuser 微调标准数据目录。

用法示例：
  python scripts/v129_real_train/step1_page_char_harvest.py --writer w4 --all-pages --verify-single
  python scripts/v129_real_train/step1_page_char_harvest.py --writer w4 --limit 30 --verify-single
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

try:
    from rapidocr_onnxruntime import RapidOCR
except ImportError:
    print("缺少依赖 rapidocr-onnxruntime，请先执行: pip install rapidocr-onnxruntime", file=sys.stderr)
    sys.exit(2)


ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "handing" / "_corpus_cache"
OUT_BASE = CACHE / "v129_dataset"
CANVAS_SIZE = 96
SAFE_MARGIN = 10  # 96x96 留边，保留真实字身比例


def is_cjk(char: str) -> bool:
    code = ord(char)
    return 0x4E00 <= code <= 0x9FFF


def is_valid_target_char(char: str, include_ascii: bool = True) -> bool:
    if len(char) != 1 or char.isspace():
        return False
    if is_cjk(char):
        return True
    if include_ascii and (char.isdigit() or ("A" <= char <= "Z") or ("a" <= char <= "z")):
        return True
    return False


def normalize_page_remove_lines(gray: np.ndarray) -> np.ndarray:
    """去除光照不均与横线本浅色横线，返回干净的白底黑字灰度图。"""
    # 1. 背景估计与除法匀光
    bg = cv2.GaussianBlur(gray, (0, 0), sigmaX=25, sigmaY=25)
    norm = np.clip(gray.astype(np.float32) * 255.0 / np.maximum(bg.astype(np.float32), 1.0), 0, 255).astype(np.uint8)

    # 2. 识别并温和擦除长横线（横线宽度远大于单个汉字横画）
    inv = 255 - norm
    _, bw = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    horiz_len = max(45, gray.shape[1] // 18)
    horiz_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (horiz_len, 1))
    detected_lines = cv2.morphologyEx(bw, cv2.MORPH_OPEN, horiz_kernel)
    # 仅擦除纯横线像素，保留与竖画交叉的像素（避免把汉字横画抹断）
    vert_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 5))
    vert_strokes = cv2.morphologyEx(bw, cv2.MORPH_OPEN, vert_kernel)
    pure_lines = cv2.bitwise_and(detected_lines, cv2.bitwise_not(cv2.dilate(vert_strokes, np.ones((3, 3), np.uint8))))
    cleaned = norm.copy()
    cleaned[pure_lines > 0] = 255
    return cleaned


def binarize_crop(crop_gray: np.ndarray) -> np.ndarray:
    """返回 bool 掩码：True 表示墨迹。"""
    blur = cv2.GaussianBlur(crop_gray, (3, 3), 0)
    otsu, _ = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    thresh = min(210, max(45, int(otsu)))
    return crop_gray < thresh


def smart_segment_line(line_gray: np.ndarray, expected_len: int) -> list[tuple[int, int]]:
    """结合竖直投影、左右偏旁合并与粘连字比例切分，输出与 expected_len 对齐的区间列表。"""
    h, w = line_gray.shape
    if h < 10 or w < 10 or expected_len <= 0:
        return []
    mask = binarize_crop(line_gray)
    if mask.sum() < 20:
        return []

    proj = mask.sum(axis=0)
    active = proj > max(1, int(h * 0.025))
    raw: list[list[int]] = []
    start = None
    for x, on in enumerate(active):
        if on and start is None:
            start = x
        elif not on and start is not None:
            raw.append([start, x])
            start = None
    if start is not None:
        raw.append([start, len(active)])

    # 合并极窄缝隙（≤ 2px）
    segs: list[list[int]] = []
    for seg in raw:
        if seg[1] - seg[0] < 3:
            continue
        if segs and seg[0] - segs[-1][1] <= 2:
            segs[-1][1] = seg[1]
        else:
            segs.append(seg)

    if not segs:
        return []

    est_char_w = max(12.0, min(h * 1.15, w / max(1, expected_len)))

    # 1. 若段数多于目标字数：优先合并总宽接近单字宽且间隙最小的左右偏旁对
    while len(segs) > expected_len and len(segs) >= 2:
        best_idx = -1
        best_cost = 1e9
        for i in range(len(segs) - 1):
            gap = segs[i + 1][0] - segs[i][1]
            merged_w = segs[i + 1][1] - segs[i][0]
            if merged_w > est_char_w * 1.45:
                continue
            cost = gap + abs(merged_w - est_char_w) * 0.4
            if cost < best_cost:
                best_cost = cost
                best_idx = i
        if best_idx < 0:
            break
        segs[best_idx][1] = segs[best_idx + 1][1]
        segs.pop(best_idx + 1)

    # 2. 若段数少于目标字数：寻找最宽的粘连块，在其内部投影谷底切开
    while len(segs) < expected_len:
        widest_idx = max(range(len(segs)), key=lambda i: segs[i][1] - segs[i][0])
        x0, x1 = segs[widest_idx]
        width = x1 - x0
        if width < est_char_w * 1.35:
            break
        # 在 [30%, 70%] 区间找最小投影列作为切分点
        lo = x0 + int(width * 0.30)
        hi = x0 + int(width * 0.70)
        if hi <= lo:
            break
        split_x = lo + int(np.argmin(proj[lo:hi]))
        segs[widest_idx : widest_idx + 1] = [[x0, split_x], [split_x, x1]]

    if len(segs) != expected_len:
        return []
    return [(int(a), int(b)) for a, b in segs]


def passes_five_anti_noise_gates(crop_gray: np.ndarray, char: str) -> tuple[bool, str, dict]:
    """五重防坏字闸门：彻底杜绝 ▮ 实心黑块、| 页边竖条与残缺碎片。"""
    h, w = crop_gray.shape
    if h < 18 or w < 10:
        return False, "too_small", {}

    mask = binarize_crop(crop_gray)
    ink_pixels = int(mask.sum())
    if ink_pixels < 25:
        return False, "empty_ink", {}

    ys, xs = np.nonzero(mask)
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    bw = x1 - x0
    bh = y1 - y0

    ink_ratio = ink_pixels / float(h * w)
    bbox_fill = ink_pixels / float(max(1, bw * bh))
    aspect = bw / float(max(1, bh))

    # 闸门 1：墨量区间（排除全白与糊成黑团）
    if not (0.05 <= ink_ratio <= 0.35):
        return False, f"ink_ratio={ink_ratio:.3f}", {}

    # 闸门 2：包围盒填充率（排除 ▮ 实心黑胶囊）
    if bbox_fill > 0.56 and char not in ("一", "丨", "1", "I", "l"):
        return False, f"solid_pill_fill={bbox_fill:.3f}", {}

    # 闸门 3：宽高比（排除页边竖线 | 与长横线）
    if is_cjk(char) and char not in ("一", "二", "三", "丨", "川"):
        if not (0.48 <= aspect <= 1.75):
            return False, f"bad_cjk_aspect={aspect:.2f}", {}
        if bw < 14 or bh < 14:
            return False, "tiny_cjk_bbox", {}

    # 闸门 4：四边贴边连续黑条检测（排除笔记本装订线/阴影边）
    edge_ratio_top = mask[0, :].mean()
    edge_ratio_bottom = mask[-1, :].mean()
    edge_ratio_left = mask[:, 0].mean()
    edge_ratio_right = mask[:, -1].mean()
    if max(edge_ratio_top, edge_ratio_bottom, edge_ratio_left, edge_ratio_right) > 0.55:
        return False, "border_bar_artifact", {}

    # 闸门 5：清晰度（拉普拉斯方差）
    sharp = float(cv2.Laplacian(crop_gray, cv2.CV_64F).var())
    if sharp < 35.0:
        return False, f"blurry={sharp:.1f}", {}

    meta = {
        "ink_ratio": round(ink_ratio, 4),
        "bbox_fill": round(bbox_fill, 4),
        "aspect": round(aspect, 3),
        "sharpness": round(sharp, 1),
        "bbox": [x0, y0, bw, bh],
    }
    return True, "ok", meta


def normalize_to_96(crop_gray: np.ndarray) -> np.ndarray:
    """转为干净的 96×96 白底黑字单字图（保留真实宽高比，四周安全留边）。"""
    mask = binarize_crop(crop_gray)
    ys, xs = np.nonzero(mask)
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    tight = crop_gray[y0:y1, x0:x1]

    # 拉伸对比度使纸底纯白、墨迹纯黑
    p5, p95 = np.percentile(tight, [5, 95])
    if p95 > p5 + 15:
        stretched = np.clip((tight.astype(np.float32) - p5) * 255.0 / (p95 - p5), 0, 255).astype(np.uint8)
    else:
        stretched = tight.copy()
    # 纸底浅灰压白
    stretched[stretched > 215] = 255

    th, tw = stretched.shape
    inner = CANVAS_SIZE - 2 * SAFE_MARGIN
    scale = min(inner / float(max(1, tw)), inner / float(max(1, th)))
    new_w = max(1, int(round(tw * scale)))
    new_h = max(1, int(round(th * scale)))
    resized = np.array(Image.fromarray(stretched).resize((new_w, new_h), Image.LANCZOS), dtype=np.uint8)

    canvas = np.full((CANVAS_SIZE, CANVAS_SIZE), 255, dtype=np.uint8)
    oy = (CANVAS_SIZE - new_h) // 2
    ox = (CANVAS_SIZE - new_w) // 2
    canvas[oy : oy + new_h, ox : ox + new_w] = resized
    return canvas


def verify_single_char_ocr(engine: RapidOCR, img96: np.ndarray, expected_char: str) -> tuple[bool, float]:
    """把 96×96 单字贴到 160×160 白底再送入 RapidOCR 回环核验，彻底过滤错位标签。"""
    padded = np.full((160, 160), 255, dtype=np.uint8)
    padded[32:128, 32:128] = img96
    rgb = cv2.cvtColor(padded, cv2.COLOR_GRAY2BGR)
    result, _ = engine(rgb, use_det=False, use_cls=False, use_rec=True)
    if not result:
        return False, 0.0
    # rapidocr rec-only 返回 [(text, score)] 或 [[text, score]]
    first = result[0]
    if isinstance(first, (list, tuple)) and len(first) >= 2:
        pred_text = str(first[0]).strip()
        pred_score = float(first[1])
        return pred_text == expected_char, pred_score
    return False, 0.0


def render_content_char(char: str, font: ImageFont.FreeTypeFont) -> np.ndarray:
    """渲染对应标准黑体 96×96 content 图供 FontDiffuser 微调配对。"""
    img = Image.new("L", (CANVAS_SIZE, CANVAS_SIZE), 255)
    draw = ImageDraw.Draw(img)
    draw.text((CANVAS_SIZE / 2, CANVAS_SIZE / 2), char, font=font, fill=0, anchor="mm")
    return np.asarray(img, dtype=np.uint8)


def load_content_font() -> ImageFont.FreeTypeFont:
    win_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    for name in ("simhei.ttf", "simkai.ttf", "msyh.ttc", "simsun.ttc"):
        p = win_fonts / name
        if p.exists():
            return ImageFont.truetype(str(p), 76)
    raise FileNotFoundError("未在系统字体目录找到 simhei.ttf / simkai.ttf")


def save_contact_sheet(pairs: list[tuple[str, Path, Path]], out_path: Path, max_pairs: int = 120) -> None:
    """生成 [标准字 | 你亲手写的真字] 目检拼图，训练前一眼验真。"""
    sample = pairs[:max_pairs]
    if not sample:
        return
    cols = 10  # 每行 10 对 = 20 格
    rows = math.ceil(len(sample) / cols)
    cell = 96
    sheet = Image.new("RGB", (cols * cell * 2, rows * cell), (245, 245, 245))
    draw = ImageDraw.Draw(sheet)
    for idx, (char, content_p, target_p) in enumerate(sample):
        r, c = divmod(idx, cols)
        x = c * cell * 2
        y = r * cell
        c_img = Image.open(content_p).convert("RGB").resize((cell, cell))
        t_img = Image.open(target_p).convert("RGB").resize((cell, cell))
        sheet.paste(c_img, (x, y))
        sheet.paste(t_img, (x + cell, y))
        draw.rectangle([x, y, x + cell * 2 - 1, y + cell - 1], outline=(200, 200, 200))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)


def main() -> None:
    parser = argparse.ArgumentParser(description="WBreeze v1.29 全页逐字高精度收割器")
    parser.add_argument("--writer", default="w4", choices=["w1", "w2", "w3", "w4"])
    parser.add_argument("--all-pages", action="store_true", help="扫描该书写者全部页面")
    parser.add_argument("--limit", type=int, default=40, help="未指定 --all-pages 时的最大页数")
    parser.add_argument("--min-line-score", type=float, default=0.86, help="整行 OCR 最低置信度")
    parser.add_argument("--verify-single", action="store_true", help="开启单字 OCR 回环二次核验（强烈推荐）")
    parser.add_argument("--min-single-score", type=float, default=0.78, help="单字回环核验最低置信度")
    parser.add_argument("--max-per-char", type=int, default=4, help="同一汉字最多保留几张不同真迹样本用于微调")
    args = parser.parse_args()

    src_dir = CACHE / args.writer
    pages = sorted(src_dir.glob("*.png"))
    if not pages:
        raise SystemExit(f"未找到缓存页图: {src_dir}")
    if not args.all_pages:
        pages = pages[: args.limit]

    out_dir = OUT_BASE / args.writer
    target_dir = out_dir / "target_real"
    content_dir = out_dir / "content_std"
    target_dir.mkdir(parents=True, exist_ok=True)
    content_dir.mkdir(parents=True, exist_ok=True)

    engine = RapidOCR()
    content_font = load_content_font()

    stats = defaultdict(int)
    stats["pages_scanned"] = len(pages)
    best_per_char: dict[str, list[tuple[float, np.ndarray, dict]]] = defaultdict(list)

    for p_idx, page_path in enumerate(pages, start=1):
        raw_gray = np.array(Image.open(page_path).convert("L"))
        clean_gray = normalize_page_remove_lines(raw_gray)
        result, _ = engine(str(page_path))
        rows = result or []

        for box, text, score in rows:
            stats["lines_total"] += 1
            text = (text or "").strip().replace(" ", "")
            line_score = float(score or 0.0)
            if not text or line_score < args.min_line_score:
                stats["lines_low_score"] += 1
                continue

            xs = [pt[0] for pt in box]
            ys = [pt[1] for pt in box]
            x0, x1 = int(max(0, min(xs))), int(min(clean_gray.shape[1], max(xs)))
            y0, y1 = int(max(0, min(ys))), int(min(clean_gray.shape[0], max(ys)))
            if x1 - x0 < 12 or y1 - y0 < 12:
                continue

            line_crop = clean_gray[y0:y1, x0:x1]
            segs = smart_segment_line(line_crop, len(text))
            if not segs:
                stats["lines_seg_failed"] += 1
                continue
            stats["lines_aligned"] += 1

            for char, (sx0, sx1) in zip(text, segs):
                if not is_valid_target_char(char):
                    continue
                pad = max(2, int((sx1 - sx0) * 0.08))
                char_crop = line_crop[:, max(0, sx0 - pad) : min(line_crop.shape[1], sx1 + pad)]
                ok, reason, meta = passes_five_anti_noise_gates(char_crop, char)
                if not ok:
                    stats[f"reject_{reason.split('=')[0]}"] += 1
                    continue

                img96 = normalize_to_96(char_crop)
                single_score = line_score
                if args.verify_single:
                    matched, rec_score = verify_single_char_ocr(engine, img96, char)
                    if not matched or rec_score < args.min_single_score:
                        stats["reject_single_ocr_mismatch"] += 1
                        continue
                    single_score = rec_score

                quality = meta["sharpness"] + single_score * 500.0 - abs(meta["ink_ratio"] - 0.16) * 800.0
                record = {
                    "char": char,
                    "codepoint": f"U+{ord(char):04X}",
                    "page": page_path.name,
                    "line_score": round(line_score, 4),
                    "single_score": round(single_score, 4),
                    **meta,
                }
                bucket = best_per_char[char]
                bucket.append((quality, img96, record))
                bucket.sort(key=lambda item: item[0], reverse=True)
                if len(bucket) > args.max_per_char:
                    bucket.pop()
                stats["chars_accepted"] += 1

        if p_idx % 20 == 0 or p_idx == len(pages):
            print(
                f"[{p_idx}/{len(pages)}] aligned_lines={stats['lines_aligned']} "
                f"unique_chars={len(best_per_char)} accepted={stats['chars_accepted']}",
                flush=True,
            )

    manifest_rows = []
    contact_pairs: list[tuple[str, Path, Path]] = []
    for char, items in sorted(best_per_char.items(), key=lambda kv: ord(kv[0])):
        cp = f"{ord(char):04X}"
        content_path = content_dir / f"{cp}.png"
        if not content_path.exists():
            cv2.imwrite(str(content_path), render_content_char(char, content_font))
        for sample_idx, (quality, img96, rec) in enumerate(items):
            target_path = target_dir / f"{cp}_{sample_idx:02d}.png"
            cv2.imwrite(str(target_path), img96)
            rec["sample_idx"] = sample_idx
            rec["quality"] = round(quality, 2)
            rec["target_path"] = str(target_path)
            rec["content_path"] = str(content_path)
            manifest_rows.append(rec)
            if sample_idx == 0 and is_cjk(char):
                contact_pairs.append((char, content_path, target_path))

    manifest_path = out_dir / "manifest.jsonl"
    with manifest_path.open("w", encoding="utf-8") as fh:
        for row in manifest_rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    contact_path = CACHE / "_preview" / f"v129-contact-sheet-{args.writer}.png"
    save_contact_sheet(contact_pairs, contact_path, max_pairs=120)

    summary = {
        "writer": args.writer,
        "unique_chars": len(best_per_char),
        "total_pairs": len(manifest_rows),
        "manifest": str(manifest_path),
        "contact_sheet": str(contact_path),
        "stats": dict(stats),
    }
    (out_dir / "harvest_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
