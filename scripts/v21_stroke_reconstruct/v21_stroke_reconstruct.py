"""v2.1 真·笔画中轴矢量重构引擎（中文 + 英文 + 数字统一重构为光滑钢笔/中性笔矢量字体）。

彻底区别于 v1.29~v2.0 的「位图外轮廓描边 / 截图照搬」：
1. 读取 v2.0 已经学会并去线后的单字图（v20_clean_baked/w4/full_png/ + v20_clean_dataset 中干净无粘连的英数）；
2. 对每个字提取 **1px 笔画中轴骨架（Medial-Axis Skeleton）** + **欧氏距离变换（真实笔压宽度场）**；
3. 自动剪除所有毛刺/短须/残余孤立横条（彻底根治“崎岖毛糙、多余短横、杂点”）；
4. 沿中轴线追踪平滑有序折线，执行 **三次/二次平滑样条重构**；
5. 按统一 0.5mm 中性笔动力学包络（入笔微顿 → 行笔细挺 → 收笔出锋）重新“写出”光滑矢量轮廓，
   编译为真正的 TrueType 矢量字库 `WBreeze-W4-Personal.woff` / `.woff2`。
6. 同时为前端输出「英数不再斜切 KaiTi，全部直绘本字库」的清晰度与统一笔粗保证。

用法（在项目根目录执行）：
  python scripts/v21_stroke_reconstruct/v21_stroke_reconstruct.py --writer w4
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw, ImageFont

_HERE = Path(__file__).resolve()
ROOT = _HERE.parents[2] if (_HERE.parents[2] / "package.json").exists() else _HERE.parents[1]
CACHE = ROOT / "handing" / "_corpus_cache"
BAKED_V20_DIR = CACHE / "v20_clean_baked"
DATASET_V20_DIR = CACHE / "v20_clean_dataset"
PREVIEW_DIR = CACHE / "_preview"
FONT_OUT_DIR = ROOT / "src" / "assets" / "fonts"

UPM = 1000
BASELINE_Y = 60
WORK_SIZE = 192
SIMPLE_HORIZ = set("一二三工王土正且立止上下亚五干平旦_-=")
DESCENDERS = set("gjpqy")
ASCENDERS = set("bdfhklt")


def load_clean_binary(png_path: Path, ch: str) -> tuple[np.ndarray, np.ndarray] | None:
    """读取单字图 -> 去噪、剥残余横线 -> 输出干净二值图 + 距离变换宽度场。"""
    raw = cv2.imdecode(np.fromfile(str(png_path), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if raw is None:
        return None
    up = cv2.resize(raw, (WORK_SIZE, WORK_SIZE), interpolation=cv2.INTER_CUBIC)
    up = cv2.GaussianBlur(up, (3, 3), 0.9)
    inv = 255 - up
    thr = max(92, int(cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[0]))
    binary = cv2.threshold(inv, thr, 255, cv2.THRESH_BINARY)[1]

    # 轻度闭运算填补 1px 微断裂，再剥离贴底/贴顶的扁平残余横线与孤立杂点
    k_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    binary = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, k_close)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    clean = np.zeros_like(binary)
    min_area = int(WORK_SIZE * WORK_SIZE * 0.00045)
    for i in range(1, num):
        x, y, cw, ch_b, area = stats[i]
        if area < min_area:
            continue
        if ch not in SIMPLE_HORIZ and (y >= int(WORK_SIZE * 0.80) or y + ch_b <= int(WORK_SIZE * 0.18)):
            if ch_b <= int(WORK_SIZE * 0.065) and cw >= int(WORK_SIZE * 0.28):
                continue
        clean[labels == i] = 255

    if int((clean > 0).sum()) < 40:
        return None
    dist = cv2.distanceTransform(clean, cv2.DIST_L2, 5)
    return clean, dist


def zhang_suen_thinning(binary: np.ndarray) -> np.ndarray:
    """纯 NumPy/向量化 Zhang-Suen 细化算法（零额外依赖），输出 1px 拓扑连通笔画中轴线。"""
    img = (binary > 0).astype(np.uint8)
    # 留 1px 白边防越界
    img[0, :] = 0
    img[-1, :] = 0
    img[:, 0] = 0
    img[:, -1] = 0

    for _ in range(48):
        changed = False
        for step in (0, 1):
            p2 = img[:-2, 1:-1]
            p3 = img[:-2, 2:]
            p4 = img[1:-1, 2:]
            p5 = img[2:, 2:]
            p6 = img[2:, 1:-1]
            p7 = img[2:, :-2]
            p8 = img[1:-1, :-2]
            p9 = img[:-2, :-2]
            center = img[1:-1, 1:-1]

            neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
            cond_n = (neighbors >= 2) & (neighbors <= 6)

            seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2]
            trans = np.zeros_like(center, dtype=np.uint8)
            for i in range(8):
                trans += ((seq[i] == 0) & (seq[i + 1] == 1)).astype(np.uint8)
            cond_t = trans == 1

            if step == 0:
                cond_p = ((p2 * p4 * p6) == 0) & ((p4 * p6 * p8) == 0)
            else:
                cond_p = ((p2 * p4 * p8) == 0) & ((p2 * p6 * p8) == 0)

            to_clear = (center == 1) & cond_n & cond_t & cond_p
            if np.any(to_clear):
                center[to_clear] = 0
                changed = True
        if not changed:
            break
    return img


def trace_skeleton_strokes(skel: np.ndarray) -> list[list[tuple[int, int]]]:
    """把 1px 骨架图追踪为有序笔画中心线集合（支持端点优先 + 闭环）。"""
    h, w = skel.shape
    ys, xs = np.where(skel > 0)
    if len(xs) == 0:
        return []

    pix_set = set(zip(xs.tolist(), ys.tolist()))
    nbr_offsets = [(-1, -1), (0, -1), (1, -1), (1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0)]

    def neighbors(x: int, y: int) -> list[tuple[int, int]]:
        return [(x + dx, y + dy) for dx, dy in nbr_offsets if (x + dx, y + dy) in pix_set]

    deg = {p: len(neighbors(*p)) for p in pix_set}
    visited_edges: set[tuple[tuple[int, int], tuple[int, int]]] = set()
    strokes: list[list[tuple[int, int]]] = []

    def edge_key(a, b):
        return (a, b) if a <= b else (b, a)

    # 先从端点 (deg==1) 和分叉点 (deg>=3) 出发追踪所有开曲线
    starts = [p for p, d in deg.items() if d == 1] + [p for p, d in deg.items() if d >= 3]
    for s in starts:
        for nb in neighbors(*s):
            ek = edge_key(s, nb)
            if ek in visited_edges:
                continue
            path = [s, nb]
            visited_edges.add(ek)
            prev, cur = s, nb
            while deg.get(cur, 0) == 2:
                nexts = [n for n in neighbors(*cur) if n != prev and edge_key(cur, n) not in visited_edges]
                if not nexts:
                    break
                nxt = nexts[0]
                visited_edges.add(edge_key(cur, nxt))
                path.append(nxt)
                prev, cur = cur, nxt
            strokes.append(path)

    # 再追踪剩余孤立闭环（如「口、日、O、0」）
    for s in sorted(pix_set):
        for nb in neighbors(*s):
            ek = edge_key(s, nb)
            if ek in visited_edges:
                continue
            path = [s, nb]
            visited_edges.add(ek)
            prev, cur = s, nb
            while True:
                nexts = [n for n in neighbors(*cur) if n != prev and edge_key(cur, n) not in visited_edges]
                if not nexts:
                    break
                nxt = nexts[0]
                visited_edges.add(edge_key(cur, nxt))
                path.append(nxt)
                prev, cur = cur, nxt
                if cur == s:
                    break
            strokes.append(path)

    # 剪除短毛刺（长度 < 6px 的分叉毛刺）
    pruned = []
    for st in strokes:
        if len(st) >= 6:
            pruned.append(st)
        elif len(st) >= 3 and deg.get(st[0], 0) <= 1 and deg.get(st[-1], 0) <= 1:
            # 保留孤立短点（如「点」画 / i 的点）
            pruned.append(st)
    return pruned


def smooth_polyline(pts: list[tuple[float, float]], iters: int = 2) -> list[tuple[float, float]]:
    """对笔画中心线做端点固定 Laplacian 平滑 + 降采样，重构出优雅流畅的数学曲线。"""
    if len(pts) < 3:
        return pts
    # 均匀步长抽稀，去掉像素阶梯
    simplified = [pts[0]]
    acc = 0.0
    for i in range(1, len(pts)):
        d = math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
        acc += d
        if acc >= 3.2 or i == len(pts) - 1:
            simplified.append(pts[i])
            acc = 0.0
    if len(simplified) < 3:
        return simplified
    is_closed = math.hypot(simplified[0][0] - simplified[-1][0], simplified[0][1] - simplified[-1][1]) < 4.5
    cur = simplified
    for _ in range(iters):
        nxt = list(cur)
        n = len(cur)
        start_i = 0 if is_closed else 1
        end_i = n if is_closed else n - 1
        for i in range(start_i, end_i):
            p0 = cur[(i - 1) % n]
            p1 = cur[i]
            p2 = cur[(i + 1) % n]
            nxt[i] = (0.25 * p0[0] + 0.50 * p1[0] + 0.25 * p2[0], 0.25 * p0[1] + 0.50 * p1[1] + 0.25 * p2[1])
        cur = nxt
    return cur


def synthesize_variable_width_glyph(
    strokes: list[list[tuple[int, int]]],
    dist: np.ndarray,
    ch: str,
    ink_bbox: tuple[int, int, int, int],
) -> tuple[object, int]:
    """用统一 0.5mm 中性笔动力学模型，沿光滑中轴曲线重新生成高质量矢量笔锋字形！"""
    x0, y0, x1, y1 = ink_bbox
    bw = max(1, x1 - x0 + 1)
    bh = max(1, y1 - y0 + 1)
    is_cjk = ord(ch) >= 0x2E80

    if is_cjk:
        target_h = float(np.clip((bh / WORK_SIZE) * 950.0, 580.0, 810.0))
        if ch in "一二三":
            target_h = float(np.clip((bh / WORK_SIZE) * 800.0, 160.0, 500.0))
        scale = min(target_h / bh, 830.0 / bw)
        lsb = int(np.clip((920.0 - bw * scale) * 0.25, 42, 108))
        adv = int(np.clip(bw * scale + lsb * 2, 710, 1010))
        base_y = BASELINE_Y + (260 if ch == "一" else 0)
        base_half_w = 22.0   # 0.5mm 细挺中性笔基准半宽 (UPM=1000 → ~44/1000)
    else:
        if ch.isdigit() or ch.isupper():
            target_h, base_y = 610.0, BASELINE_Y
        elif ch in DESCENDERS:
            target_h, base_y = 590.0, BASELINE_Y - 120
        elif ch in ASCENDERS:
            target_h, base_y = 605.0, BASELINE_Y
        elif ch.islower():
            target_h, base_y = 430.0, BASELINE_Y
        else:
            target_h, base_y = float(np.clip((bh / WORK_SIZE) * 600.0, 180.0, 580.0)), BASELINE_Y
        scale = min(target_h / bh, (590.0 if ch in "WMwm@" else 480.0) / bw)
        lsb = 52 if ch not in "1Iil|" else 74
        adv = int(np.clip(bw * scale + lsb * 2, 270, 650))
        base_half_w = 19.5   # 英数略细半拍，与汉字 0.5mm 笔锋视觉粗细完全统一

    # 生成高精干净位图用于统一渲染圆润笔锋并无锯齿转二次样条
    render_sz = 384
    canvas = np.zeros((render_sz, render_sz), dtype=np.uint8)
    s_render = render_sz / UPM

    for raw_st in strokes:
        pts_raw = [(float(x), float(y)) for x, y in raw_st]
        sm = smooth_polyline(pts_raw, iters=2)
        if len(sm) < 2:
            continue
        # 计算本笔从真实距离场读出的轻微笔压权重（夹紧在自然范围内，避免忽粗忽细）
        local_r = [float(dist[min(WORK_SIZE - 1, max(0, int(round(y)))), min(WORK_SIZE - 1, max(0, int(round(x))))]) for x, y in sm]
        med_r = float(np.median(local_r)) if local_r else 3.0
        n = len(sm)
        for i in range(n - 1):
            t = i / max(1, n - 1)
            # 0.5mm 真实钢笔/中性笔动力学包络：入笔 1.12× 微顿，中段 0.94× 细挺，收笔 0.72× 出锋
            taper = 1.12 - 0.18 * min(1.0, t / 0.25) if t < 0.25 else (0.94 if t < 0.78 else 0.94 - 0.22 * ((t - 0.78) / 0.22))
            pressure_mod = float(np.clip(local_r[i] / max(1.0, med_r), 0.85, 1.18))
            radius_upm = base_half_w * taper * pressure_mod
            r_px = max(1.2, radius_upm * s_render)

            ax = (lsb + (sm[i][0] - x0) * scale) * s_render
            ay = render_sz - (base_y + (float(y1) - sm[i][1]) * scale) * s_render
            bx = (lsb + (sm[i + 1][0] - x0) * scale) * s_render
            by = render_sz - (base_y + (float(y1) - sm[i + 1][1]) * scale) * s_render
            cv2.line(canvas, (int(round(ax)), int(round(ay))), (int(round(bx)), int(round(by))), 255, thickness=max(2, int(round(r_px * 2))), lineType=cv2.LINE_AA)

    # 将重构后的光滑笔画包络直接提取为精简二次 B 样条 TrueType 轮廓
    _, clean_mask = cv2.threshold(canvas, 120, 255, cv2.THRESH_BINARY)
    contours, hierarchy = cv2.findContours(clean_mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    pen = TTGlyphPen(None)
    if hierarchy is None or not contours:
        raise ValueError("无重构轮廓")

    inv_s = UPM / render_sz
    for idx, c in enumerate(contours):
        if cv2.contourArea(c) < 12.0:
            continue
        approx = cv2.approxPolyDP(c, 1.4, True)
        if len(approx) < 3:
            continue
        pts = []
        for x, y in approx[:, 0, :]:
            gx = int(round((float(x) * inv_s) / 4.0) * 4)
            gy = int(round(((render_sz - float(y)) * inv_s) / 4.0) * 4)
            if not pts or pts[-1] != (gx, gy):
                pts.append((gx, gy))
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts.pop()
        if len(pts) < 3:
            continue
        area = sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
        is_hole = hierarchy[0][idx][3] != -1
        if (area > 0) == is_hole:
            pts.reverse()

        def mid(a, b):
            return ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)

        pen.moveTo(mid(pts[-1], pts[0]))
        for i in range(len(pts)):
            pen.qCurveTo(pts[i], mid(pts[i], pts[(i + 1) % len(pts)]))
        pen.closePath()
    return pen.glyph(), adv


def pick_best_source_pngs(writer: str) -> dict[str, Path]:
    """整合 v2.0 烘焙结果；对英数优先选用 v2.0 去线后的真实干净样本（若有），否则用 v2.0 联合 LoRA 烘焙图。"""
    src_map: dict[str, Path] = {}
    baked_dir = BAKED_V20_DIR / writer / "full_png"
    if not baked_dir.exists():
        raise SystemExit(f"未找到 v2.0 烘焙目录: {baked_dir}")
    for p in sorted(baked_dir.glob("*.png")):
        try:
            cp = int(p.stem, 16)
        except ValueError:
            continue
        src_map[chr(cp)] = p

    # 若 v20_clean_dataset 有极品干净英数单字，优先取其最居中/高质量者作中轴重构种子
    manifest = DATASET_V20_DIR / writer / "manifest_v2.jsonl"
    if manifest.exists():
        best_lat: dict[str, tuple[float, Path]] = {}
        for line in manifest.open("r", encoding="utf-8"):
            if not line.strip():
                continue
            r = json.loads(line)
            if r.get("kind") not in ("latin", "digit"):
                continue
            ch = r.get("char", "")
            p = Path(r["target_path"])
            if len(ch) == 1 and p.exists() and float(r.get("single_score", 0.0)) >= 0.93:
                sc = float(r.get("quality", 0.0))
                if ch not in best_lat or sc > best_lat[ch][0]:
                    best_lat[ch] = (sc, p)
        for ch, (_, p) in best_lat.items():
            src_map[ch] = p
    return src_map


def main():
    parser = argparse.ArgumentParser(description="v2.1 真·笔画中轴矢量重构引擎")
    parser.add_argument("--writer", default="w4")
    args = parser.parse_args()

    src_map = pick_best_source_pngs(args.writer)
    print(f"[v2.1 重构] 开始对 {len(src_map)} 个中英数字形执行「中轴骨架抽取 → 剪毛刺 → 样条平滑 → 0.5mm 变宽重构」...", flush=True)

    order = [".notdef"]
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    advances = {".notdef": (1000, 0)}
    cmap: dict[int, str] = {}
    ok_count = 0

    for idx, (ch, png_path) in enumerate(sorted(src_map.items(), key=lambda kv: ord(kv[0])), 1):
        res = load_clean_binary(png_path, ch)
        if res is None:
            continue
        binary, dist = res
        ys, xs = np.where(binary > 0)
        ink_bbox = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
        skel = zhang_suen_thinning(binary)
        strokes = trace_skeleton_strokes(skel)
        if not strokes:
            continue
        try:
            g, adv = synthesize_variable_width_glyph(strokes, dist, ch, ink_bbox)
        except Exception:
            continue
        cp = ord(ch)
        gn = f"uni{cp:04X}"
        order.append(gn)
        glyphs[gn] = g
        advances[gn] = (adv, 0)
        cmap[cp] = gn
        ok_count += 1
        if idx % 500 == 0:
            print(f"  进度 {idx}/{len(src_map)} | 已重构={ok_count}", flush=True)

    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(advances)
    fb.setupHorizontalHeader(ascent=880, descent=-120)
    fb.setupNameTable({"familyName": "WBreeze-W4-Personal", "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=880, sTypoDescender=-120, usWinAscent=880, usWinDescent=120)
    fb.setupPost(keepGlyphNames=False)
    font = fb.font
    out_woff = FONT_OUT_DIR / "WBreeze-W4-Personal.woff"
    font.flavor = "woff"
    font.save(out_woff)
    font.flavor = "woff2"
    font.save(out_woff.with_suffix(".woff2"))

    # 生成直观的「重构前(上) vs 中轴样条重构后(下)」对比图
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    sample = "清晨的图书馆安静得能听见翻页声WBreeze21304"
    cell = 78
    cmp_img = Image.new("RGB", (len(sample) * cell, cell * 2 + 28), "white")
    draw = ImageDraw.Draw(cmp_img)
    gset = font.getGlyphSet()
    for i, ch in enumerate(sample):
        ox = i * cell
        p = src_map.get(ch)
        if p and p.exists():
            raw_im = Image.open(p).convert("RGB").resize((cell - 6, cell - 6))
            cmp_img.paste(raw_im, (ox + 3, 3))
        gn = cmap.get(ord(ch))
        if gn:
            from fontTools.pens.recordingPen import RecordingPen
            rp = RecordingPen()
            gset[gn].draw(rp)
            pts = []
            for op, a in rp.value:
                if op == "moveTo":
                    pts = [a[0]]
                elif op in ("lineTo",):
                    pts.append(a[0])
                elif op == "qCurveTo":
                    pts.extend([x for x in a if x is not None])
                elif op == "closePath" and len(pts) >= 2:
                    poly = [(ox + (x / UPM) * cell, cell + (1.0 - (y + 120) / UPM) * cell) for x, y in pts]
                    draw.polygon(poly, outline=(25, 25, 25))
                    pts = []
        draw.text((ox + cell // 2 - 4, cell * 2 + 6), ch, fill=(90, 90, 90))
    cmp_img.save(PREVIEW_DIR / "v21-before-after-reconstruction.png")

    print(json.dumps({
        "version": "2.1",
        "mode": "true_medial_axis_stroke_reconstruction",
        "glyphs_reconstructed": ok_count,
        "woff_bytes": out_woff.stat().st_size,
        "woff2_bytes": out_woff.with_suffix(".woff2").stat().st_size,
        "preview": "handing/_corpus_cache/_preview/v21-before-after-reconstruction.png",
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
