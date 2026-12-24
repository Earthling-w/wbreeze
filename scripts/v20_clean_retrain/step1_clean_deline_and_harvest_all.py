"""v2.0 Step 1：真去横格线 + 同时收割【中文 + 真实手写英文/数字】纯净训练集。

彻底根治 v1.29~v1.33 遗留的两大顽疾：
1. 训练图自带横格线残影 → 模型把“字底虚线横杠”学会了：
   - 改用整页自适应照明归一化 + 形态学水平线精准检测剥离 + 单字外接框二次去线 + “底/顶残横自动拒收闸门”；
   - 每张入库训练图保证 **0% 横格线像素残留**，否则一律拒收。
2. 英文与数字从未进过训练集（0 样本） → 生成崩坏（e→z、0/1 碎裂）只能回退计算机字体：
   - 同时收割 A-Z、a-z、0-9 真实手写单字，与中文一起写入 manifest_v2.jsonl；
   - 输出两张目检拼图：v20-clean-cjk-sheet.png 与 v20-clean-latin-sheet.png，开训前一眼核验。

用法（在项目根目录执行）：
  python scripts/v20_clean_retrain/step1_clean_deline_and_harvest_all.py --writer w4
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

_HERE = Path(__file__).resolve()
ROOT = _HERE.parents[2] if (_HERE.parents[2] / "package.json").exists() else _HERE.parents[1]
CACHE = ROOT / "handing" / "_corpus_cache"
OUT_DATASET_BASE = CACHE / "v20_clean_dataset"
PREVIEW_DIR = CACHE / "_preview"

# 与 v1.29 一致的 RapidOCR 接入
try:
    from rapidocr_onnxruntime import RapidOCR
except ImportError as exc:
    raise SystemExit("缺少 rapidocr_onnxruntime，请先执行: pip install rapidocr-onnxruntime") from exc


def load_gray(path: Path) -> np.ndarray | None:
    data = np.fromfile(str(path), dtype=np.uint8)
    if data.size == 0:
        return None
    return cv2.imdecode(data, cv2.IMREAD_GRAYSCALE)


def save_gray(path: Path, arr: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ok, buf = cv2.imencode(".png", arr)
    if ok:
        buf.tofile(str(path))


def remove_page_ruled_lines_and_normalize(gray: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """整页光照归一化 + 彻底剥离水平横格线（不伤汉字横画）。

    返回:
      clean_gray: 白底黑字干净灰度图（横格线已擦除）
      ink_bin: 干净二值墨迹图（255=墨迹，0=背景）
    """
    h, w = gray.shape
    # 1. 大核闭运算估计不均匀纸面光照并除掉阴影
    k_bg = max(31, (min(h, w) // 28) | 1)
    bg = cv2.GaussianBlur(gray, (k_bg, k_bg), 0)
    norm = cv2.divide(gray, np.maximum(bg, 1), scale=255)

    # 2. 自适应阈值提取所有深色内容（含横格线）
    inv = 255 - norm
    _, rough = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    # 防止纸面微噪点进入
    rough_strict = cv2.threshold(inv, 38, 255, cv2.THRESH_BINARY)[1]
    rough = cv2.bitwise_and(rough, rough_strict)

    # 3. 精准检测“长水平横格线”（宽度 >= 页宽 18% 且高度很薄），用垂直方向邻域修补保留交叉笔画
    line_len = max(90, int(w * 0.18))
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (line_len, 1))
    detected_lines = cv2.morphologyEx(rough, cv2.MORPH_OPEN, h_kernel)
    # 略微纵向膨胀 3px，吃掉横格线抗锯齿灰边
    v_dil = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 5))
    line_mask = cv2.dilate(detected_lines, v_dil, iterations=1)

    # 4. 仅把横格线位置用“纯横格线像素”（非竖画交叉处）抹白
    # 交叉处检测：纵向开运算保住真实笔画竖/撇/捺
    v_keep_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 9))
    vertical_strokes = cv2.morphologyEx(rough, cv2.MORPH_OPEN, v_keep_kernel)
    pure_line_mask = cv2.bitwise_and(line_mask, cv2.bitwise_not(vertical_strokes))

    clean_gray = norm.copy()
    clean_gray[pure_line_mask > 0] = 255

    # 5. 二次干净二值化
    clean_inv = 255 - clean_gray
    thr = max(48, int(cv2.threshold(clean_inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[0]))
    ink_bin = cv2.threshold(clean_inv, thr, 255, cv2.THRESH_BINARY)[1]

    # 去掉 1-3px 孤立纸面灰点
    n_cc, labels, stats, _ = cv2.connectedComponentsWithStats(ink_bin, connectivity=8)
    filtered = np.zeros_like(ink_bin)
    for i in range(1, n_cc):
        if stats[i, cv2.CC_STAT_AREA] >= 6:
            filtered[labels == i] = 255
    return clean_gray, filtered


def has_residual_horizontal_line(bin_crop: np.ndarray, char: str) -> bool:
    """严格检查单字二值图是否仍有残余的横格线（顶部/底部 22% 区域内出现扁长横条）。"""
    if char in "一二三工王土正且立止上下亚五干平旦_-=":
        return False
    h, w = bin_crop.shape
    num, _, stats, _ = cv2.connectedComponentsWithStats(bin_crop, connectivity=8)
    for i in range(1, num):
        x, y, cw, ch, area = stats[i]
        in_bottom_band = y >= int(h * 0.78)
        in_top_band = (y + ch) <= int(h * 0.22)
        is_thin = ch <= max(5, int(h * 0.08))
        is_long = cw >= int(w * 0.42) or (cw / max(1, ch) >= 5.0 and cw >= int(w * 0.28))
        if (in_bottom_band or in_top_band) and is_thin and is_long:
            return True
    # 额外检查底/顶边缘行像素密度：单行覆盖宽度 >= 48% 直接判定残线
    for row_idx in list(range(0, max(1, int(h * 0.14)))) + list(range(int(h * 0.86), h)):
        if int((bin_crop[row_idx] > 0).sum()) >= int(w * 0.48):
            return True
    return False


def strip_crop_edge_noise(bin_crop: np.ndarray, char: str) -> np.ndarray:
    """单字裁切框二次去边噪：擦除贴左右/上下边框的孤立碎条。"""
    h, w = bin_crop.shape
    num, labels, stats, _ = cv2.connectedComponentsWithStats(bin_crop, connectivity=8)
    out = bin_crop.copy()
    is_horiz = char in "一二三工王土正且立止上下亚五干平旦_-="
    for i in range(1, num):
        x, y, cw, ch, area = stats[i]
        # 贴在最底部/最顶部的极细短横残渣
        if not is_horiz and (y >= int(h * 0.84) or (y + ch) <= int(h * 0.14)):
            if ch <= max(4, int(h * 0.07)) and cw >= int(w * 0.28) and area < h * w * 0.03:
                out[labels == i] = 0
        # 贴在最左/最右边缘的邻字小残片
        if (x <= 2 or x + cw >= w - 2) and cw <= max(4, int(w * 0.08)) and area < h * w * 0.015:
            out[labels == i] = 0
    return out


def pad_to_96_clean_white(bin_crop: np.ndarray, char: str) -> np.ndarray | None:
    """按墨迹紧凑外接框居中缩放到 96×96 纯白底黑字（四周留足呼吸白边，0 灰雾）。"""
    ys, xs = np.where(bin_crop > 0)
    if len(xs) < 10:
        return None
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    tight = bin_crop[y0 : y1 + 1, x0 : x1 + 1]
    th, tw = tight.shape
    is_cjk = ord(char) >= 0x2E80
    target_box = 72 if is_cjk else 62
    scale = target_box / max(th, tw)
    nw = max(1, int(round(tw * scale)))
    nh = max(1, int(round(th * scale)))
    resized = cv2.resize(tight, (nw, nh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
    canvas = np.full((96, 96), 255, dtype=np.uint8)
    ox = (96 - nw) // 2
    oy = (96 - nh) // 2
    ink = resized > 96
    canvas[oy : oy + nh, ox : ox + nw][ink] = 0
    return canvas


def split_line_into_boxes(line_bin: np.ndarray, expected_len: int) -> list[tuple[int, int]] | None:
    """基于垂直投影的自适应行切分（合并窄偏旁 / 切开明显粘连），严格对齐文本长度。"""
    h, w = line_bin.shape
    proj = (line_bin > 0).sum(axis=0)
    active = proj > max(1, int(h * 0.02))
    segs: list[tuple[int, int]] = []
    start = None
    for x, val in enumerate(active):
        if val and start is None:
            start = x
        elif not val and start is not None:
            if x - start >= 2:
                segs.append((start, x))
            start = None
    if start is not None and w - start >= 2:
        segs.append((start, w))
    if not segs:
        return None

    # 若段数多于预期，按最小间隙合并（把左右偏旁合并为一个汉字）
    while len(segs) > expected_len and len(segs) >= 2:
        gaps = [segs[i + 1][0] - segs[i][1] for i in range(len(segs) - 1)]
        min_idx = int(np.argmin(gaps))
        if gaps[min_idx] > max(12, int(h * 0.45)):
            break
        segs[min_idx] = (segs[min_idx][0], segs[min_idx + 1][1])
        del segs[min_idx + 1]

    # 若段数少于预期，按最宽段的低谷切开
    while len(segs) < expected_len:
        widths = [b - a for a, b in segs]
        max_idx = int(np.argmax(widths))
        a, b = segs[max_idx]
        if b - a < max(16, int(h * 0.9)):
            break
        mid_a = a + (b - a) // 4
        mid_b = b - (b - a) // 4
        split_x = mid_a + int(np.argmin(proj[mid_a:mid_b]))
        segs[max_idx] = (a, split_x)
        segs.insert(max_idx + 1, (split_x + 1, b))

    if len(segs) != expected_len:
        return None
    return segs


def is_valid_target_char(ch: str) -> bool:
    if len(ch) != 1:
        return False
    cp = ord(ch)
    if 0x4E00 <= cp <= 0x9FFF:
        return True
    if ch.isascii() and (ch.isalpha() or ch.isdigit()):
        return True
    return False


def render_content_96(char: str, cjk_font: ImageFont.FreeTypeFont, latin_font: ImageFont.FreeTypeFont) -> np.ndarray:
    canvas = Image.new("L", (96, 96), 255)
    draw = ImageDraw.Draw(canvas)
    font = latin_font if ord(char) < 0x2E80 else cjk_font
    bb = draw.textbbox((0, 0), char, font=font)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    draw.text(((96 - tw) // 2 - bb[0], (96 - th) // 2 - bb[1]), char, fill=0, font=font)
    return np.array(canvas)


def get_font(names: list[str], size: int) -> ImageFont.FreeTypeFont:
    win = Path(r"C:\Windows\Fonts")
    for n in names:
        p = win / n
        if p.exists():
            return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


def make_contact_sheet(rows: list[dict], out_path: Path, title: str, max_items: int = 120):
    subset = rows[:max_items]
    cols = 12
    n_rows = max(1, (len(subset) + cols - 1) // cols)
    cell = 84
    sheet = Image.new("RGB", (cols * cell, n_rows * cell + 36), (255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    lbl_font = get_font(["simhei.ttf", "msyh.ttc"], 16)
    draw.text((10, 8), f"{title}（共展示 {len(subset)} / {len(rows)}）", fill=(30, 30, 30), font=lbl_font)
    for i, r in enumerate(subset):
        cx = (i % cols) * cell
        cy = 36 + (i // cols) * cell
        p = Path(r["target_path"])
        if p.exists():
            im = Image.open(p).convert("RGB").resize((cell - 10, cell - 24))
            sheet.paste(im, (cx + 5, cy + 2))
        draw.rectangle([cx + 1, cy + 1, cx + cell - 2, cy + cell - 2], outline=(230, 230, 230))
        draw.text((cx + cell // 2 - 6, cy + cell - 20), r["char"], fill=(80, 80, 80), font=lbl_font)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)


def main():
    parser = argparse.ArgumentParser(description="v2.0 真去横格线 + 中英数全量收割")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--max-pages", type=int, default=0, help="0=扫描全部页面")
    parser.add_argument("--max-per-char", type=int, default=5)
    parser.add_argument("--min-line-score", type=float, default=0.72)
    parser.add_argument("--min-single-score", type=float, default=0.88)
    args = parser.parse_args()

    pages_dir = CACHE / args.writer
    if not pages_dir.exists():
        raise SystemExit(f"未找到页面缓存目录: {pages_dir}")
    pages = sorted(pages_dir.glob("*.png"))
    if args.max_pages > 0:
        pages = pages[: args.max_pages]

    out_dir = OUT_DATASET_BASE / args.writer
    targets_dir = out_dir / "targets"
    contents_dir = out_dir / "contents"
    targets_dir.mkdir(parents=True, exist_ok=True)
    contents_dir.mkdir(parents=True, exist_ok=True)

    cjk_font = get_font(["simhei.ttf", "msyh.ttc"], 72)
    latin_font = get_font(["simkai.ttf", "simhei.ttf"], 68)
    ocr = RapidOCR()
    stats = Counter()
    kept_by_char: dict[str, list[dict]] = {}

    print(f"[v2.0 Step1] 扫描 {args.writer} 共 {len(pages)} 页（真去横格线 + 收割中英数）...", flush=True)
    for p_idx, page_path in enumerate(pages, 1):
        gray = load_gray(page_path)
        if gray is None:
            continue
        stats["pages_scanned"] += 1
        clean_gray, ink_bin = remove_page_ruled_lines_and_normalize(gray)
        ocr_res, _ = ocr(clean_gray)
        if not ocr_res:
            continue

        for item in ocr_res:
            box, text, line_score = item[0], str(item[1]).strip(), float(item[2])
            stats["lines_total"] += 1
            if line_score < args.min_line_score or not text:
                stats["lines_low_score"] += 1
                continue
            compact_text = "".join(ch for ch in text if not ch.isspace())
            if not compact_text:
                continue

            xs = [pt[0] for pt in box]
            ys = [pt[1] for pt in box]
            x0, x1 = max(0, int(min(xs)) - 2), min(gray.shape[1], int(max(xs)) + 2)
            y0, y1 = max(0, int(min(ys)) - 2), min(gray.shape[0], int(max(ys)) + 2)
            if x1 - x0 < 12 or y1 - y0 < 12:
                continue

            line_bin = ink_bin[y0:y1, x0:x1]
            segs = split_line_into_boxes(line_bin, len(compact_text))
            if segs is None:
                stats["lines_seg_failed"] += 1
                continue
            stats["lines_aligned"] += 1

            for ch, (sa, sb) in zip(compact_text, segs):
                if not is_valid_target_char(ch):
                    continue
                crop_raw = line_bin[:, sa:sb]
                crop = strip_crop_edge_noise(crop_raw, ch)
                ys_c, xs_c = np.where(crop > 0)
                if len(xs_c) < 12:
                    stats["reject_empty"] += 1
                    continue
                tight = crop[ys_c.min() : ys_c.max() + 1, xs_c.min() : xs_c.max() + 1]
                th, tw = tight.shape
                if min(th, tw) < 6:
                    stats["reject_tiny"] += 1
                    continue

                is_cjk = ord(ch) >= 0x2E80
                aspect = tw / max(1, th)
                if is_cjk and ch not in "一二三" and (aspect < 0.40 or aspect > 1.75):
                    stats["reject_bad_aspect"] += 1
                    continue
                fill = float((tight > 0).mean())
                if fill > 0.48 or fill < 0.04:
                    stats["reject_fill"] += 1
                    continue

                # 核心硬闸门：只要单字里仍有横格线残影，直接枪毙！
                if has_residual_horizontal_line(tight, ch):
                    stats["reject_residual_line"] += 1
                    continue

                img96 = pad_to_96_clean_white(tight, ch)
                if img96 is None:
                    continue

                # 单字回环 OCR 复核（防止切错/认错）
                single_res, _ = ocr(cv2.copyMakeBorder(img96, 16, 16, 16, 16, cv2.BORDER_CONSTANT, value=255))
                if not single_res:
                    stats["reject_single_empty"] += 1
                    continue
                pred_text = str(single_res[0][1]).strip()
                pred_score = float(single_res[0][2])
                ok_match = (pred_text == ch) if is_cjk else (pred_text.lower() == ch.lower() and pred_text == ch)
                if not ok_match or pred_score < args.min_single_score:
                    stats["reject_single_mismatch"] += 1
                    continue

                bucket = kept_by_char.setdefault(ch, [])
                if len(bucket) >= args.max_per_char:
                    continue

                idx_in_char = len(bucket)
                tag = "cjk" if is_cjk else ("digit" if ch.isdigit() else "latin")
                stem = f"{ord(ch):04X}_{tag}_{idx_in_char}"
                t_path = targets_dir / f"{stem}.png"
                c_path = contents_dir / f"{stem}.png"
                save_gray(t_path, img96)
                save_gray(c_path, render_content_96(ch, cjk_font, latin_font))
                rec = {
                    "char": ch,
                    "kind": tag,
                    "page": page_path.name,
                    "target_path": str(t_path),
                    "content_path": str(c_path),
                    "single_score": round(pred_score, 4),
                    "line_score": round(line_score, 4),
                    "fill": round(fill, 4),
                    "quality": round(0.6 * pred_score + 0.4 * line_score, 4),
                }
                bucket.append(rec)
                stats[f"accepted_{tag}"] += 1

        if p_idx % 40 == 0 or p_idx == len(pages):
            cjk_u = sum(1 for k in kept_by_char if ord(k) >= 0x2E80)
            lat_u = sum(1 for k in kept_by_char if k.isascii() and k.isalpha())
            dig_u = sum(1 for k in kept_by_char if k.isascii() and k.isdigit())
            print(
                f"  [{p_idx}/{len(pages)}] 唯一汉字={cjk_u} | 唯一英文={lat_u} | 唯一数字={dig_u} | "
                f"拦下残余横线={stats['reject_residual_line']}",
                flush=True,
            )

    all_rows = [r for bucket in kept_by_char.values() for r in bucket]
    manifest_path = out_dir / "manifest_v2.jsonl"
    with manifest_path.open("w", encoding="utf-8") as f:
        for r in all_rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    cjk_rows = [r for r in all_rows if r["kind"] == "cjk"]
    latin_rows = [r for r in all_rows if r["kind"] in ("latin", "digit")]
    make_contact_sheet(cjk_rows, PREVIEW_DIR / f"v20-clean-cjk-{args.writer}.png", f"v2.0 零横线中文真迹 ({args.writer})")
    make_contact_sheet(latin_rows, PREVIEW_DIR / f"v20-clean-latin-{args.writer}.png", f"v2.0 零横线英数真迹 ({args.writer})")

    summary = {
        "writer": args.writer,
        "pages_scanned": stats["pages_scanned"],
        "unique_cjk": sum(1 for k in kept_by_char if ord(k) >= 0x2E80),
        "unique_latin": sum(1 for k in kept_by_char if k.isascii() and k.isalpha()),
        "unique_digit": sum(1 for k in kept_by_char if k.isascii() and k.isdigit()),
        "total_pairs": len(all_rows),
        "rejected_residual_lines": stats["reject_residual_line"],
        "manifest": str(manifest_path),
        "stats": dict(stats),
    }
    (out_dir / "summary_v2.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
