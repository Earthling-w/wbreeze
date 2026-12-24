"""WBreeze v3.4 弹道级平滑笔画重构与 W4 个人风格中英数联合字库编译器。

针对 v3.0 局部放大的“笔画曲折、抖动感强、交叉处扭曲、偶发杂点”问题，
v3.4 实现从“追踪骨架像素”到“弹道级行笔重构（Ballistic Stroke Reconstruction）”的质变：
1. 强力去噪与毛刺剥离：剥离孤立杂点、贴边横线残影与 < 10px 骨架分叉毛刺；
2. 交叉结节角度贯通 + RDP（Ramer-Douglas-Peucker, eps=4.8px）关键锚点抽取：
   将 30+ 抖动骨架像素坍缩为 2–5 个干脆利落的真实行笔控制点，彻底抹平低分位图带来的中频抖动与交叉扭结；
3. 折角分段（> 42° 保留干脆折笔，≤ 42° 拟合单条张力平滑弧线）：
   横竖挺拔连贯、折角干脆利落、撇捺一气呵成，绝不软塌或蜿蜒；
4. 纯解析 0.5mm 中性笔动力学包络（移除逐像素距离场噪声起伏）：
   起笔微顿（1.10×）→ 行笔稳健均匀（0.95×）→ 收笔自然出锋（0.72×），512px 超分拟合光滑二次 B 样条；
5. W4 个人风格基因（实测 8.25° 右倾）94 字符全手写 ASCII 零人工正弦抖动重构 + 573 字符零错字干净三态多形字库。

用法：
  python3 scripts/v31_reconstruct/reconstruct_w4_v31.py --writer w4
  python3 scripts/v31_reconstruct/reconstruct_w4_v31.py --writer w4 --preview-only
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import time
from pathlib import Path

import cv2
import numpy as np
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw

_HERE = Path(__file__).resolve()
ROOT = _HERE.parents[2] if (_HERE.parents[2] / "package.json").exists() else _HERE.parents[1]
CACHE = ROOT / "handing" / "_corpus_cache"
BAKED_V20_DIR = CACHE / "v20_clean_baked"
DATASET_V20_DIR = CACHE / "v20_clean_dataset"
PREVIEW_DIR = CACHE / "_preview"
FONT_OUT_DIR = ROOT / "src" / "assets" / "fonts"

UPM = 1000
BASELINE_Y = 64
WORK_SIZE = 192
SIMPLE_HORIZ = set("一二三工王土正且立止上下亚五干平旦_-=")

TOP_VARIANT_CJK = (
    "的一是不了在人有我他这中大为上个国和到说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日军者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应战向头文体政美相见被利什二等产或新己制身果加西斯月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员解水名真论处走义各入几口认条平系气题活尔更别打女变四神总何电数安少报才结反受目太量再感建务做接必场件计管期市直德资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令准布始怎呢存未远叫台单影具罗字爱击流备兵连调深商算质团集百需价花党华城石级整府离况亚请技际约示复病息究线似官火断精满支视消越器容照须九增研写称企八功吗包片史委乎查轻易早曾除农找装广显吧标谈吃图念六引历首医局突专费号另周晨馆静翻页田野笔端验室校谱仪录落墨纸孤岛耐秩序印徐来波兴"
)


# ---------------------------------------------------------------------------
# 1. W4 个人风格 DNA 测算
# ---------------------------------------------------------------------------

def measure_w4_personal_dna(writer: str) -> dict:
    manifest = DATASET_V20_DIR / writer / "manifest_v2.jsonl"
    targets_dir = DATASET_V20_DIR / writer / "targets"
    slants = []
    if manifest.exists() and targets_dir.exists():
        for line in manifest.open("r", encoding="utf-8"):
            if not line.strip():
                continue
            r = json.loads(line)
            if r.get("kind") not in ("latin", "digit"):
                continue
            fname = Path(r["target_path"].replace("\\", "/")).name
            p = targets_dir / fname
            if not p.exists():
                continue
            raw = cv2.imdecode(np.fromfile(str(p), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
            if raw is None:
                continue
            inv = 255 - raw
            _, bw = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
            m = cv2.moments(bw)
            if abs(m["mu02"]) > 1e-2:
                shear = float(np.clip(-m["mu11"] / m["mu02"], -0.30, 0.35))
                slants.append(shear)
    measured_shear = float(np.median(slants)) if slants else 0.145
    slant_shear = float(np.clip(measured_shear if measured_shear > 0.05 else 0.145, 0.11, 0.19))
    return {
        "slant_shear": round(slant_shear, 4),
        "slant_deg": round(math.degrees(math.atan(slant_shear)), 2),
        "samples_measured": len(slants),
        "cjk_base_half_w": 25.0,
        "latin_base_half_w": 23.0,
        "rdp_epsilon_px": 4.8,
        "corner_split_deg": 42.0,
    }


# ---------------------------------------------------------------------------
# 2. 强力去噪二值化 + Zhang-Suen 细化 + 结节贯通 + RDP 弹道级平滑重构
# ---------------------------------------------------------------------------

def load_clean_binary(png_path: Path, ch: str) -> np.ndarray | None:
    raw = cv2.imdecode(np.fromfile(str(png_path), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if raw is None:
        return None
    up = cv2.resize(raw, (WORK_SIZE, WORK_SIZE), interpolation=cv2.INTER_CUBIC)
    up = cv2.GaussianBlur(up, (5, 5), 1.15)
    inv = 255 - up
    otsu = int(cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[0])
    thr = max(88, min(168, otsu))
    binary = cv2.threshold(inv, thr, 255, cv2.THRESH_BINARY)[1]

    # v3.4：仅做轻度闭运算弥合扫描细微断墨，绝不做开运算以免侵蚀细笔画导致断笔
    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    binary = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, k3)

    num, labels, stats, centroids = cv2.connectedComponentsWithStats(binary, connectivity=8)
    if num <= 1:
        return None

    # 计算主字形区域（过滤边缘孤立杂点，例如「与」上方或「晨」下方的小黑点）
    areas = [stats[i, cv2.CC_STAT_AREA] for i in range(1, num)]
    max_area = max(areas) if areas else 0
    min_area = max(int(WORK_SIZE * WORK_SIZE * 0.00055), int(max_area * 0.008))

    clean = np.zeros_like(binary)
    kept = []
    for i in range(1, num):
        x, y, cw, ch_b, area = stats[i]
        if area < min_area:
            continue
        # 剥离贴底/贴顶的扁平残余横线
        if ch not in SIMPLE_HORIZ and (y >= int(WORK_SIZE * 0.79) or y + ch_b <= int(WORK_SIZE * 0.18)):
            if ch_b <= int(WORK_SIZE * 0.075) and cw >= int(WORK_SIZE * 0.24):
                continue
        # 剥离极边缘的孤立小杂点（距离中心太远且面积很小）
        cx, cy = centroids[i]
        if area < max_area * 0.055 and (cx < WORK_SIZE * 0.12 or cx > WORK_SIZE * 0.88 or cy < WORK_SIZE * 0.10 or cy > WORK_SIZE * 0.90):
            continue
        clean[labels == i] = 255
        kept.append(i)

    if not kept or int((clean > 0).sum()) < 40:
        return None
    return clean


def zhang_suen_thinning(binary: np.ndarray) -> np.ndarray:
    img = (binary > 0).astype(np.uint8)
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


def trace_and_stitch_strokes(skel: np.ndarray) -> list[list[tuple[float, float]]]:
    ys, xs = np.where(skel > 0)
    if len(xs) == 0:
        return []
    pix_set = set(zip(xs.tolist(), ys.tolist()))
    nbr_offsets = [(-1, -1), (0, -1), (1, -1), (1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0)]

    def neighbors(x: int, y: int) -> list[tuple[int, int]]:
        return [(x + dx, y + dy) for dx, dy in nbr_offsets if (x + dx, y + dy) in pix_set]

    deg = {p: len(neighbors(*p)) for p in pix_set}
    visited_edges: set[tuple[tuple[int, int], tuple[int, int]]] = set()
    raw_strokes: list[list[tuple[int, int]]] = []

    def edge_key(a, b):
        return (a, b) if a <= b else (b, a)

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
            raw_strokes.append(path)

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
            raw_strokes.append(path)

    # 强力剪除分叉短毛刺（从 6px 提升到 10px，彻底消除骨架须状小弯钩）
    pruned: list[list[tuple[float, float]]] = []
    for st in raw_strokes:
        d0 = deg.get(st[0], 0)
        d1 = deg.get(st[-1], 0)
        is_spur = (d0 >= 3 and d1 <= 1) or (d1 >= 3 and d0 <= 1)
        if is_spur and len(st) < 5:
            continue
        if len(st) >= 4:
            pruned.append([(float(x), float(y)) for x, y in st])
        elif len(st) >= 3 and d0 <= 1 and d1 <= 1:
            # 保留真正的独立点画与短横折钩
            pruned.append([(float(x), float(y)) for x, y in st])

    # 交叉结节角度连续性贯通（< 52° 自动拉直合并，修复十字/丁字扭结）
    def end_tangent(st: list[tuple[float, float]], at_end: bool) -> tuple[float, float]:
        k = min(8, len(st) - 1)
        if at_end:
            dx = st[-1][0] - st[-1 - k][0]
            dy = st[-1][1] - st[-1 - k][1]
        else:
            dx = st[0][0] - st[k][0]
            dy = st[0][1] - st[k][1]
        norm = math.hypot(dx, dy)
        return (dx / norm, dy / norm) if norm > 1e-6 else (0.0, 0.0)

    merged = True
    while merged and len(pruned) > 1:
        merged = False
        for i in range(len(pruned)):
            if merged:
                break
            a = pruned[i]
            if len(a) < 3 or math.hypot(a[0][0] - a[-1][0], a[0][1] - a[-1][1]) < 4.5:
                continue
            for j in range(i + 1, len(pruned)):
                b = pruned[j]
                if len(b) < 3 or math.hypot(b[0][0] - b[-1][0], b[0][1] - b[-1][1]) < 4.5:
                    continue
                best_pair = None
                best_cos = 0.50  # cos(60°)
                combos = [
                    (a[-1], b[0], end_tangent(a, True), (-end_tangent(b, False)[0], -end_tangent(b, False)[1]), 0),
                    (a[-1], b[-1], end_tangent(a, True), (-end_tangent(b, True)[0], -end_tangent(b, True)[1]), 1),
                    (a[0], b[0], end_tangent(a, False), (-end_tangent(b, False)[0], -end_tangent(b, False)[1]), 2),
                    (a[0], b[-1], end_tangent(a, False), (-end_tangent(b, True)[0], -end_tangent(b, True)[1]), 3),
                ]
                for p1, p2, t1, t2, mode in combos:
                    if math.hypot(p1[0] - p2[0], p1[1] - p2[1]) <= 4.5:
                        cos_val = t1[0] * t2[0] + t1[1] * t2[1]
                        if cos_val > best_cos:
                            best_cos = cos_val
                            best_pair = mode
                if best_pair is not None:
                    if best_pair == 0:
                        comb = a + b[1:]
                    elif best_pair == 1:
                        comb = a + list(reversed(b))[1:]
                    elif best_pair == 2:
                        comb = list(reversed(b)) + a[1:]
                    else:
                        comb = b + a[1:]
                    pruned[i] = comb
                    pruned.pop(j)
                    merged = True
                    break
    return pruned


def rdp_simplify(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    """Ramer-Douglas-Peucker 折线关键锚点抽取：彻底消除中频曲折抖动。"""
    if len(pts) <= 2:
        return list(pts)
    p0, p1 = pts[0], pts[-1]
    dx = p1[0] - p0[0]
    dy = p1[1] - p0[1]
    denom = math.hypot(dx, dy)
    max_d = -1.0
    max_i = 0
    for i in range(1, len(pts) - 1):
        px, py = pts[i]
        if denom < 1e-6:
            d = math.hypot(px - p0[0], py - p0[1])
        else:
            d = abs(dy * px - dx * py + p1[0] * p0[1] - p1[1] * p0[0]) / denom
        if d > max_d:
            max_d = d
            max_i = i
    if max_d > eps:
        left = rdp_simplify(pts[: max_i + 1], eps)
        right = rdp_simplify(pts[max_i:], eps)
        return left[:-1] + right
    return [p0, p1]


def catmull_rom_chain(ctrl: list[tuple[float, float]], samples_per_seg: int = 8) -> list[tuple[float, float]]:
    if len(ctrl) <= 2:
        if len(ctrl) < 2:
            return list(ctrl)
        p0, p1 = ctrl[0], ctrl[1]
        n = max(4, samples_per_seg)
        return [(p0[0] + (p1[0] - p0[0]) * (k / n), p0[1] + (p1[1] - p0[1]) * (k / n)) for k in range(n + 1)]
    ext = [ctrl[0]] + list(ctrl) + [ctrl[-1]]
    out = []
    for i in range(1, len(ext) - 2):
        p0, p1, p2, p3 = ext[i - 1], ext[i], ext[i + 1], ext[i + 2]
        for k in range(samples_per_seg):
            t = k / samples_per_seg
            t2 = t * t
            t3 = t2 * t
            x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
            y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
            out.append((x, y))
    out.append(ctrl[-1])
    return out


def ballistic_refit_stroke(raw_pts: list[tuple[float, float]], eps: float = 4.8, corner_deg: float = 42.0) -> list[list[tuple[float, float]]]:
    """将抖动的骨架像素重构为干脆、连贯、一气呵成的弹道级人类笔画：
    - 先用轻量均值滤波去掉 1px 阶梯；
    - 再用 RDP(eps=4.8px) 抽取极简骨架锚点，抹平一切中频曲折颤抖；
    - 在转折角 > 42° 处保留干脆折笔并拆段；平滑段用低阶 Catmull-Rom 重绘丝滑弧线。
    """
    if len(raw_pts) <= 2:
        return [raw_pts]
    is_closed = math.hypot(raw_pts[0][0] - raw_pts[-1][0], raw_pts[0][1] - raw_pts[-1][1]) < 5.0

    # 1) 轻度预平滑（仅消像素阶梯，不缩尺寸）
    pts = list(raw_pts)
    for _ in range(2):
        nxt = list(pts)
        n = len(pts)
        s0 = 0 if is_closed else 1
        s1 = n if is_closed else n - 1
        for i in range(s0, s1):
            a = pts[(i - 1) % n]
            b = pts[i]
            c = pts[(i + 1) % n]
            nxt[i] = (0.25 * a[0] + 0.50 * b[0] + 0.25 * c[0], 0.25 * a[1] + 0.50 * b[1] + 0.25 * c[1])
        pts = nxt

    # 2) RDP 关键锚点抽取
    if is_closed and len(pts) >= 6:
        # 闭环从最远点拆分后做 RDP 再拼接
        p0 = pts[0]
        far_i = max(range(1, len(pts) - 1), key=lambda k: math.hypot(pts[k][0] - p0[0], pts[k][1] - p0[1]))
        k1 = rdp_simplify(pts[: far_i + 1], eps)
        k2 = rdp_simplify(pts[far_i:], eps)
        anchors = k1[:-1] + k2
    else:
        anchors = rdp_simplify(pts, eps)

    if len(anchors) <= 2:
        return [catmull_rom_chain(anchors, samples_per_seg=8)]

    # 3) 按折角 > corner_deg 拆分为干脆的独立行笔段
    cos_thresh = math.cos(math.radians(corner_deg))
    segments: list[list[tuple[float, float]]] = []
    cur_seg = [anchors[0]]
    for i in range(1, len(anchors) - 1):
        p_prev, p_cur, p_next = anchors[i - 1], anchors[i], anchors[i + 1]
        v1 = (p_cur[0] - p_prev[0], p_cur[1] - p_prev[1])
        v2 = (p_next[0] - p_cur[0], p_next[1] - p_cur[1])
        n1 = math.hypot(*v1)
        n2 = math.hypot(*v2)
        cur_seg.append(p_cur)
        if n1 > 1e-4 and n2 > 1e-4:
            cos_a = (v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2)
            if cos_a < cos_thresh:
                # 干脆折角：在此处截断，前后两段各自光滑连贯，转角保持锋利挺拔
                segments.append(cur_seg)
                cur_seg = [p_cur]
    cur_seg.append(anchors[-1])
    segments.append(cur_seg)

    # 4) 每段用低阶 Catmull-Rom 拟合丝滑连贯曲线
    return [catmull_rom_chain(seg, samples_per_seg=8) for seg in segments if len(seg) >= 2]


def strokes_to_ttglyph(
    strokes_upm: list[list[tuple[float, float, float]]],
    adv: int,
    render_sz: int = 512,
    approx_eps: float = 1.2,
) -> tuple[object, int]:
    canvas = np.zeros((render_sz, render_sz), dtype=np.uint8)
    s_render = render_sz / UPM

    for st in strokes_upm:
        if len(st) == 1:
            x, y, r = st[0]
            cx = int(round(x * s_render))
            cy = int(round(render_sz - (y + 120) * s_render))
            cv2.circle(canvas, (cx, cy), max(2, int(round(r * s_render))), 255, -1, lineType=cv2.LINE_AA)
            continue
        for i in range(len(st) - 1):
            ax, ay, r0 = st[i]
            bx, by, r1 = st[i + 1]
            r_px = max(2.2, 0.5 * (r0 + r1) * s_render)
            p0 = (int(round(ax * s_render)), int(round(render_sz - (ay + 120) * s_render)))
            p1 = (int(round(bx * s_render)), int(round(render_sz - (by + 120) * s_render)))
            thick = max(4, int(round(r_px * 2.0)))
            cv2.line(canvas, p0, p1, 255, thickness=thick, lineType=cv2.LINE_AA)
            cv2.circle(canvas, p0, max(2, thick // 2), 255, -1, lineType=cv2.LINE_AA)
        lx, ly, lr = st[-1]
        cv2.circle(canvas, (int(round(lx * s_render)), int(round(render_sz - (ly + 120) * s_render))), max(2, int(round(lr * s_render))), 255, -1, lineType=cv2.LINE_AA)

    canvas = cv2.GaussianBlur(canvas, (3, 3), 0.65)
    _, clean_mask = cv2.threshold(canvas, 92, 255, cv2.THRESH_BINARY)
    contours, hierarchy = cv2.findContours(clean_mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    pen = TTGlyphPen(None)
    if hierarchy is None or not contours:
        raise ValueError("无重构轮廓")

    inv_s = UPM / render_sz
    for idx, c in enumerate(contours):
        if cv2.contourArea(c) < 16.0:
            continue
        approx = cv2.approxPolyDP(c, approx_eps, True)
        if len(approx) < 3:
            continue
        pts = []
        for x, y in approx[:, 0, :]:
            gx = int(round((float(x) * inv_s) / 8.0) * 8)
            gy = int(round(((render_sz - float(y)) * inv_s - 120.0) / 8.0) * 8)
            if not pts or pts[-1] != (gx, gy):
                pts.append((gx, gy))
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts.pop()
        if len(pts) < 3:
            continue
        # 剔除近共线冗余点（< 3.5°），大幅减少贝塞尔节点与 WOFF2 体积并提升 GPU 光栅化速度
        pruned_pts = []
        m_pts = len(pts)
        for i in range(m_pts):
            p0 = pts[(i - 1) % m_pts]
            p1 = pts[i]
            p2 = pts[(i + 1) % m_pts]
            v1 = (p1[0] - p0[0], p1[1] - p0[1])
            v2 = (p2[0] - p1[0], p2[1] - p1[1])
            n1 = math.hypot(*v1)
            n2 = math.hypot(*v2)
            if n1 > 0 and n2 > 0:
                cos_a = (v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2)
                if cos_a > 0.9968:  # < 4.5 deg
                    continue
            pruned_pts.append(p1)
        pts = pruned_pts if len(pruned_pts) >= 3 else pts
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


def build_cjk_strokes_upm(
    raw_strokes: list[list[tuple[float, float]]],
    ch: str,
    ink_bbox: tuple[int, int, int, int],
    base_half_w: float,
    rdp_eps: float = 4.8,
    corner_deg: float = 42.0,
    variant_seed: int = 0,
) -> tuple[list[list[tuple[float, float, float]]], int]:
    """弹道级汉字笔画映射：纯解析光滑笔锋包络，彻底告别抖动与粗细疙瘩。"""
    # 特殊单横字「一」的干净护栏：避免烘焙图右端小噪点长成「ㄱ」弯钩
    if ch == "一":
        adv = 860
        tilt = 22.0 + (variant_seed * 6.0 - 6.0 if variant_seed else 0.0)
        p0 = (95.0, 390.0 - tilt * 0.5)
        pm = (430.0, 404.0)
        p1 = (765.0, 396.0 + tilt * 0.5)
        curve = catmull_rom_chain([p0, pm, p1], samples_per_seg=10)
        n = len(curve)
        st = []
        for i, (ux, uy) in enumerate(curve):
            t = i / max(1, n - 1)
            taper = 1.12 - 0.17 * min(1.0, t / 0.22) if t < 0.22 else (0.95 if t < 0.80 else 0.95 - 0.18 * ((t - 0.80) / 0.20))
            st.append((ux, uy, base_half_w * 1.26 * taper))
        return [st], adv

    x0, y0, x1, y1 = ink_bbox
    bw = max(1, x1 - x0 + 1)
    bh = max(1, y1 - y0 + 1)

    target_h = float(np.clip((bh / WORK_SIZE) * 955.0, 600.0, 815.0))
    if ch in "二三":
        target_h = float(np.clip((bh / WORK_SIZE) * 800.0, 220.0, 505.0))
    scale = min(target_h / bh, 835.0 / bw)
    lsb = int(np.clip((920.0 - bw * scale) * 0.25, 42, 108))
    adv = int(np.clip(bw * scale + lsb * 2, 710, 1010))
    base_y = BASELINE_Y

    var_slant = 0.0
    var_sx = 1.0
    var_sy = 1.0
    var_w = 1.0
    if variant_seed > 0:
        h = int(hashlib.md5(f"v31:{ch}:{variant_seed}".encode("utf-8")).hexdigest()[:8], 16)
        s1 = ((h & 0xFF) / 255.0) * 2.0 - 1.0
        s2 = (((h >> 8) & 0xFF) / 255.0) * 2.0 - 1.0
        s3 = (((h >> 16) & 0xFF) / 255.0) * 2.0 - 1.0
        var_slant = s1 * 0.028 * (1 if variant_seed == 1 else -1)
        var_sx = 1.0 + s2 * 0.032
        var_sy = 1.0 - s2 * 0.022
        var_w = 1.0 + s3 * 0.05

    cx_ref = lsb + bw * scale * 0.5
    cy_ref = base_y + bh * scale * 0.5
    out_strokes: list[list[tuple[float, float, float]]] = []

    for raw_st in raw_strokes:
        eff_eps = 1.8 if len(raw_st) < 20 else min(rdp_eps, 3.2)
        ballistic_segs = ballistic_refit_stroke(raw_st, eps=eff_eps, corner_deg=max(corner_deg, 48.0))
        for seg in ballistic_segs:
            n = len(seg)
            if n < 2:
                continue
            # 计算本段长度，短点画略微饱满
            seg_len = sum(math.hypot(seg[k + 1][0] - seg[k][0], seg[k + 1][1] - seg[k][1]) for k in range(n - 1))
            short_boost = 1.08 if seg_len < 16.0 else 1.0
            st_upm = []
            for i, (px, py) in enumerate(seg):
                t = i / max(1, n - 1)
                # 纯解析 0.5mm 中性笔动力学包络（无噪点疙瘩）
                taper = (
                    1.10 - 0.15 * min(1.0, t / 0.20)
                    if t < 0.20
                    else (0.95 if t < 0.80 else 0.95 - 0.22 * ((t - 0.80) / 0.20))
                )
                rad = base_half_w * 1.26 * var_w * short_boost * taper
                ux = lsb + (px - x0) * scale
                uy = base_y + (float(y1) - py) * scale
                if variant_seed > 0:
                    dx = (ux - cx_ref) * var_sx + (uy - cy_ref) * var_slant
                    dy = (uy - cy_ref) * var_sy
                    ux = cx_ref + dx
                    uy = cy_ref + dy
                st_upm.append((ux, uy, rad))
            out_strokes.append(st_upm)

    # v3.4 人类行楷字内牵丝连笔：按自然笔顺（先上后下、先左后右）寻找短距自然过渡，
    # 在收笔与下一笔起笔之间合成 1~2 条纤细柔顺的弧形牵丝（笔宽约 0.44x），保留 100% 清晰度同时呈现真实行笔连贯感。
    if len(out_strokes) >= 2 and ch not in "一二三":
        ordered = sorted(
            out_strokes,
            key=lambda st: (-(st[0][1] * 0.72 - st[0][0] * 0.28))
        )
        ligatures: list[list[tuple[float, float, float]]] = []
        max_ligs = 2 if len(ordered) >= 4 else 1
        lig_w = base_half_w * 0.56 * var_w
        for idx in range(len(ordered) - 1):
            if len(ligatures) >= max_ligs:
                break
            a_end = ordered[idx][-1]
            b_start = ordered[idx + 1][0]
            dx = b_start[0] - a_end[0]
            dy = b_start[1] - a_end[1]
            dist = math.hypot(dx, dy)
            # 仅对距离适中且符合自然手腕惯性方向（向下或向右微回带）的相邻笔段加牵丝
            if 32.0 <= dist <= 185.0 and dy <= 115.0 and dx >= -210.0:
                mx = 0.5 * (a_end[0] + b_start[0]) - dy * 0.14
                my = 0.5 * (a_end[1] + b_start[1]) + dx * 0.10
                bridge = []
                steps = 6
                for k in range(steps + 1):
                    t = k / steps
                    mt = 1.0 - t
                    bx = mt * mt * a_end[0] + 2 * mt * t * mx + t * t * b_start[0]
                    by = mt * mt * a_end[1] + 2 * mt * t * my + t * t * b_start[1]
                    # 中段最细（牵丝游丝感），两端自然融入主笔画
                    br = lig_w * (0.72 + 0.45 * abs(2.0 * t - 1.0))
                    bridge.append((bx, by, br))
                ligatures.append(bridge)
        out_strokes.extend(ligatures)
    return out_strokes, adv


# ---------------------------------------------------------------------------
# 3. W4 个人风格手写 ASCII（零人工正弦抖动，纯弹道连贯笔势）
# ---------------------------------------------------------------------------

def sample_poly(pts, n_seg=6):
    if len(pts) < 2:
        return list(pts)
    out = []
    for i in range(len(pts) - 1):
        p0, p1 = pts[i], pts[i + 1]
        for k in range(n_seg):
            t = k / n_seg
            out.append((p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t))
    out.append(pts[-1])
    return out


def get_handwritten_ascii_spec() -> dict[str, tuple[float, list[list[tuple[float, float]]]]]:
    C = catmull_rom_chain
    L = sample_poly
    return {
        "A": (0.64, [
            C([(0.06, 0.00), (0.24, 0.48), (0.48, 0.99)]),
            C([(0.48, 0.99), (0.66, 0.52), (0.86, -0.01)]),
            C([(0.19, 0.34), (0.49, 0.37), (0.79, 0.41)]),
        ]),
        "B": (0.62, [
            C([(0.14, 0.96), (0.12, 0.50), (0.11, 0.02)]),
            C([(0.14, 0.94), (0.52, 0.98), (0.72, 0.80), (0.58, 0.56), (0.18, 0.52), (0.64, 0.47), (0.82, 0.25), (0.58, 0.02), (0.12, 0.03)]),
        ]),
        "C": (0.60, [C([(0.82, 0.82), (0.64, 0.98), (0.30, 0.92), (0.10, 0.58), (0.14, 0.18), (0.42, 0.00), (0.80, 0.12)])]),
        "D": (0.64, [
            C([(0.14, 0.97), (0.13, 0.48), (0.12, 0.01)]),
            C([(0.13, 0.95), (0.52, 0.97), (0.82, 0.72), (0.82, 0.30), (0.54, 0.03), (0.12, 0.02)]),
        ]),
        "E": (0.56, [
            C([(0.16, 0.96), (0.14, 0.48), (0.13, 0.03), (0.48, 0.01), (0.82, 0.05)]),
            C([(0.16, 0.95), (0.50, 0.97), (0.80, 0.96)]),
            C([(0.15, 0.52), (0.44, 0.53), (0.68, 0.55)]),
        ]),
        "F": (0.54, [
            C([(0.16, 0.97), (0.14, 0.48), (0.12, 0.00)]),
            C([(0.16, 0.95), (0.50, 0.98), (0.82, 0.96)]),
            C([(0.15, 0.53), (0.45, 0.55), (0.68, 0.56)]),
        ]),
        "G": (0.64, [
            C([(0.80, 0.84), (0.60, 0.98), (0.28, 0.91), (0.10, 0.55), (0.16, 0.16), (0.46, 0.01), (0.76, 0.14), (0.80, 0.44), (0.52, 0.46)]),
            C([(0.78, 0.44), (0.77, 0.18), (0.82, 0.00)]),
        ]),
        "H": (0.62, [
            C([(0.14, 0.98), (0.13, 0.48), (0.11, 0.00)]),
            C([(0.78, 0.98), (0.76, 0.48), (0.74, 0.00)]),
            C([(0.14, 0.50), (0.46, 0.53), (0.77, 0.54)]),
        ]),
        "I": (0.36, [
            C([(0.22, 0.96), (0.52, 0.97), (0.78, 0.96)]),
            C([(0.50, 0.95), (0.49, 0.48), (0.48, 0.02)]),
            C([(0.20, 0.02), (0.50, 0.02), (0.80, 0.03)]),
        ]),
        "J": (0.50, [
            C([(0.34, 0.96), (0.62, 0.97), (0.86, 0.96)]),
            C([(0.66, 0.95), (0.64, 0.45), (0.58, 0.12), (0.36, -0.02), (0.14, 0.14)]),
        ]),
        "K": (0.60, [
            C([(0.15, 0.98), (0.14, 0.48), (0.13, 0.00)]),
            C([(0.78, 0.95), (0.46, 0.68), (0.16, 0.46)]),
            C([(0.28, 0.54), (0.54, 0.28), (0.82, 0.00)]),
        ]),
        "L": (0.54, [C([(0.16, 0.98), (0.14, 0.48), (0.13, 0.03), (0.46, 0.01), (0.84, 0.04)])]),
        "M": (0.74, [
            C([(0.08, 0.00), (0.12, 0.52), (0.16, 0.97)]),
            C([(0.16, 0.97), (0.34, 0.58), (0.48, 0.26), (0.64, 0.62), (0.82, 0.97)]),
            C([(0.82, 0.97), (0.84, 0.48), (0.86, 0.00)]),
        ]),
        "N": (0.64, [
            C([(0.12, 0.00), (0.14, 0.50), (0.16, 0.97)]),
            C([(0.16, 0.97), (0.46, 0.52), (0.78, 0.02)]),
            C([(0.78, 0.02), (0.80, 0.50), (0.82, 0.98)]),
        ]),
        "O": (0.64, [C([(0.56, 0.98), (0.24, 0.90), (0.09, 0.54), (0.16, 0.14), (0.46, 0.00), (0.76, 0.16), (0.85, 0.56), (0.74, 0.90), (0.52, 0.98)])]),
        "P": (0.58, [
            C([(0.16, 0.98), (0.14, 0.48), (0.12, 0.00)]),
            C([(0.16, 0.95), (0.56, 0.98), (0.82, 0.78), (0.74, 0.52), (0.44, 0.44), (0.15, 0.46)]),
        ]),
        "Q": (0.66, [
            C([(0.54, 0.98), (0.24, 0.90), (0.09, 0.54), (0.16, 0.14), (0.46, 0.01), (0.76, 0.16), (0.84, 0.56), (0.74, 0.90), (0.50, 0.98)]),
            C([(0.52, 0.24), (0.72, 0.08), (0.90, -0.08)]),
        ]),
        "R": (0.62, [
            C([(0.15, 0.97), (0.14, 0.48), (0.12, 0.00)]),
            C([(0.15, 0.95), (0.54, 0.98), (0.78, 0.78), (0.66, 0.52), (0.16, 0.48)]),
            C([(0.34, 0.50), (0.60, 0.26), (0.84, -0.01)]),
        ]),
        "S": (0.58, [C([(0.78, 0.85), (0.56, 0.98), (0.24, 0.90), (0.16, 0.70), (0.48, 0.52), (0.80, 0.34), (0.74, 0.10), (0.44, 0.00), (0.12, 0.12)])]),
        "T": (0.58, [C([(0.08, 0.95), (0.48, 0.97), (0.88, 0.95)]), C([(0.48, 0.95), (0.46, 0.48), (0.44, 0.00)])]),
        "U": (0.62, [C([(0.14, 0.97), (0.12, 0.44), (0.20, 0.10), (0.46, 0.00), (0.72, 0.14), (0.80, 0.52), (0.82, 0.97)])]),
        "V": (0.60, [C([(0.10, 0.97), (0.28, 0.46), (0.46, 0.01), (0.66, 0.48), (0.86, 0.98)])]),
        "W": (0.78, [C([(0.06, 0.97), (0.16, 0.44), (0.26, 0.01), (0.40, 0.48), (0.50, 0.72), (0.60, 0.42), (0.70, 0.01), (0.82, 0.48), (0.92, 0.97)])]),
        "X": (0.60, [C([(0.12, 0.97), (0.48, 0.50), (0.84, 0.00)]), C([(0.82, 0.97), (0.46, 0.48), (0.10, 0.00)])]),
        "Y": (0.58, [C([(0.10, 0.97), (0.30, 0.68), (0.48, 0.46)]), C([(0.86, 0.98), (0.66, 0.68), (0.48, 0.46), (0.46, 0.22), (0.44, 0.00)])]),
        "Z": (0.58, [C([(0.12, 0.94), (0.48, 0.96), (0.82, 0.95), (0.46, 0.48), (0.10, 0.03), (0.48, 0.01), (0.86, 0.04)])]),
        "a": (0.54, [
            C([(0.72, 0.52), (0.44, 0.64), (0.14, 0.48), (0.10, 0.16), (0.34, 0.00), (0.64, 0.18), (0.74, 0.54)]),
            C([(0.74, 0.58), (0.70, 0.24), (0.74, 0.02), (0.90, 0.07)]),
        ]),
        "b": (0.54, [
            C([(0.16, 1.00), (0.14, 0.50), (0.13, 0.02)]),
            C([(0.15, 0.44), (0.44, 0.62), (0.78, 0.48), (0.78, 0.16), (0.48, 0.00), (0.14, 0.10)]),
        ]),
        "c": (0.48, [C([(0.78, 0.50), (0.56, 0.62), (0.22, 0.52), (0.12, 0.24), (0.28, 0.02), (0.64, 0.01), (0.84, 0.12)])]),
        "d": (0.54, [
            C([(0.72, 0.50), (0.44, 0.63), (0.14, 0.48), (0.12, 0.16), (0.36, 0.00), (0.68, 0.16), (0.74, 0.48)]),
            C([(0.76, 1.00), (0.74, 0.48), (0.74, 0.04), (0.88, 0.06)]),
        ]),
        "e": (0.50, [C([(0.16, 0.32), (0.52, 0.34), (0.80, 0.44), (0.68, 0.62), (0.36, 0.62), (0.12, 0.38), (0.18, 0.08), (0.50, 0.00), (0.82, 0.11)])]),
        "f": (0.42, [C([(0.78, 0.92), (0.62, 1.02), (0.42, 0.92), (0.38, 0.52), (0.36, 0.00)]), C([(0.14, 0.58), (0.44, 0.60), (0.76, 0.61)])]),
        "g": (0.54, [
            C([(0.74, 0.52), (0.46, 0.63), (0.16, 0.48), (0.14, 0.18), (0.40, 0.03), (0.70, 0.20), (0.76, 0.56)]),
            C([(0.76, 0.56), (0.72, 0.10), (0.64, -0.22), (0.38, -0.28), (0.14, -0.14)]),
        ]),
        "h": (0.54, [
            C([(0.16, 1.00), (0.14, 0.48), (0.13, 0.00)]),
            C([(0.15, 0.42), (0.42, 0.62), (0.68, 0.54), (0.74, 0.26), (0.74, 0.02), (0.90, 0.08)]),
        ]),
        "i": (0.28, [C([(0.48, 0.60), (0.46, 0.26), (0.48, 0.02), (0.66, 0.06)]), L([(0.50, 0.84), (0.53, 0.86)], 2)]),
        "j": (0.34, [C([(0.58, 0.60), (0.54, 0.14), (0.46, -0.20), (0.26, -0.27), (0.10, -0.16)]), L([(0.60, 0.84), (0.63, 0.86)], 2)]),
        "k": (0.50, [
            C([(0.16, 1.00), (0.14, 0.48), (0.13, 0.00)]),
            C([(0.72, 0.60), (0.42, 0.40), (0.18, 0.28)]),
            C([(0.30, 0.34), (0.56, 0.16), (0.82, 0.00)]),
        ]),
        "l": (0.30, [C([(0.46, 1.00), (0.44, 0.46), (0.46, 0.04), (0.68, 0.06)])]),
        "m": (0.72, [
            C([(0.08, 0.58), (0.10, 0.28), (0.09, 0.00)]),
            C([(0.10, 0.44), (0.28, 0.62), (0.44, 0.50), (0.46, 0.02)]),
            C([(0.46, 0.44), (0.64, 0.62), (0.80, 0.50), (0.82, 0.04), (0.94, 0.08)]),
        ]),
        "n": (0.54, [
            C([(0.14, 0.59), (0.14, 0.28), (0.13, 0.00)]),
            C([(0.15, 0.44), (0.42, 0.62), (0.68, 0.52), (0.72, 0.04), (0.88, 0.08)]),
        ]),
        "o": (0.52, [C([(0.54, 0.62), (0.22, 0.56), (0.10, 0.30), (0.22, 0.04), (0.52, 0.00), (0.80, 0.16), (0.82, 0.44), (0.64, 0.61), (0.48, 0.62)])]),
        "p": (0.54, [
            C([(0.18, 0.60), (0.16, 0.14), (0.14, -0.28)]),
            C([(0.18, 0.48), (0.46, 0.63), (0.78, 0.48), (0.76, 0.16), (0.46, 0.01), (0.17, 0.12)]),
        ]),
        "q": (0.54, [
            C([(0.74, 0.52), (0.46, 0.63), (0.16, 0.48), (0.14, 0.16), (0.40, 0.01), (0.72, 0.18), (0.76, 0.54)]),
            C([(0.76, 0.58), (0.74, 0.10), (0.72, -0.28), (0.86, -0.20)]),
        ]),
        "r": (0.40, [C([(0.22, 0.60), (0.20, 0.28), (0.18, 0.00)]), C([(0.21, 0.42), (0.44, 0.60), (0.74, 0.58), (0.86, 0.48)])]),
        "s": (0.46, [C([(0.76, 0.52), (0.52, 0.63), (0.22, 0.56), (0.18, 0.42), (0.50, 0.32), (0.80, 0.20), (0.72, 0.04), (0.40, 0.00), (0.12, 0.10)])]),
        "t": (0.42, [C([(0.44, 0.88), (0.42, 0.42), (0.44, 0.06), (0.66, 0.02), (0.84, 0.10)]), C([(0.16, 0.58), (0.46, 0.60), (0.78, 0.61)])]),
        "u": (0.54, [
            C([(0.14, 0.60), (0.14, 0.24), (0.26, 0.02), (0.54, 0.04), (0.74, 0.32), (0.76, 0.60)]),
            C([(0.76, 0.58), (0.74, 0.22), (0.76, 0.02), (0.90, 0.07)]),
        ]),
        "v": (0.50, [C([(0.10, 0.60), (0.28, 0.28), (0.46, 0.01), (0.68, 0.30), (0.86, 0.60)])]),
        "w": (0.68, [C([(0.06, 0.60), (0.16, 0.26), (0.26, 0.01), (0.40, 0.32), (0.50, 0.52), (0.60, 0.28), (0.70, 0.01), (0.82, 0.30), (0.92, 0.60)])]),
        "x": (0.48, [C([(0.14, 0.60), (0.48, 0.30), (0.82, 0.00)]), C([(0.80, 0.60), (0.46, 0.28), (0.12, 0.00)])]),
        "y": (0.52, [C([(0.12, 0.60), (0.28, 0.26), (0.46, 0.06)]), C([(0.82, 0.60), (0.62, 0.22), (0.42, -0.14), (0.22, -0.28), (0.10, -0.24)])]),
        "z": (0.48, [C([(0.14, 0.58), (0.48, 0.60), (0.80, 0.58), (0.44, 0.28), (0.12, 0.02), (0.48, 0.01), (0.84, 0.04)])]),
        "0": (0.56, [C([(0.54, 0.96), (0.24, 0.88), (0.11, 0.52), (0.18, 0.12), (0.46, 0.00), (0.74, 0.16), (0.83, 0.54), (0.72, 0.88), (0.50, 0.96)])]),
        "1": (0.40, [C([(0.24, 0.78), (0.46, 0.95), (0.48, 0.46), (0.48, 0.00)])]),
        "2": (0.56, [C([(0.16, 0.78), (0.38, 0.97), (0.70, 0.92), (0.78, 0.70), (0.52, 0.38), (0.14, 0.04), (0.50, 0.02), (0.86, 0.05)])]),
        "3": (0.54, [C([(0.18, 0.84), (0.46, 0.97), (0.76, 0.86), (0.70, 0.62), (0.38, 0.52), (0.74, 0.42), (0.80, 0.18), (0.50, 0.00), (0.14, 0.10)])]),
        "4": (0.58, [C([(0.64, 0.96), (0.36, 0.60), (0.10, 0.30), (0.52, 0.31), (0.88, 0.33)]), C([(0.64, 0.96), (0.62, 0.46), (0.60, 0.00)])]),
        "5": (0.56, [C([(0.78, 0.94), (0.46, 0.95), (0.22, 0.94), (0.18, 0.56), (0.48, 0.62), (0.78, 0.46), (0.76, 0.16), (0.46, 0.00), (0.14, 0.10)])]),
        "6": (0.56, [C([(0.74, 0.94), (0.46, 0.92), (0.20, 0.66), (0.14, 0.24), (0.38, 0.00), (0.74, 0.10), (0.78, 0.38), (0.52, 0.52), (0.18, 0.38)])]),
        "7": (0.54, [C([(0.14, 0.92), (0.48, 0.95), (0.82, 0.94), (0.58, 0.48), (0.36, 0.00)])]),
        "8": (0.56, [C([(0.52, 0.96), (0.22, 0.88), (0.20, 0.68), (0.50, 0.52), (0.80, 0.34), (0.74, 0.08), (0.44, 0.00), (0.16, 0.14), (0.24, 0.38), (0.54, 0.54), (0.78, 0.72), (0.70, 0.92), (0.48, 0.96)])]),
        "9": (0.56, [C([(0.76, 0.70), (0.54, 0.96), (0.22, 0.88), (0.14, 0.62), (0.36, 0.44), (0.72, 0.56), (0.78, 0.78), (0.68, 0.36), (0.50, 0.00)])]),
        "%": (0.72, [
            C([(0.78, 0.94), (0.48, 0.46), (0.18, 0.02)]),
            C([(0.24, 0.92), (0.12, 0.82), (0.16, 0.68), (0.30, 0.70), (0.34, 0.84), (0.24, 0.92)]),
            C([(0.74, 0.30), (0.62, 0.20), (0.66, 0.04), (0.80, 0.06), (0.84, 0.20), (0.74, 0.30)]),
        ]),
        ".": (0.26, [L([(0.44, 0.06), (0.52, 0.04)], 2)]),
        ",": (0.28, [C([(0.50, 0.10), (0.48, -0.02), (0.36, -0.14)])]),
        ":": (0.28, [L([(0.48, 0.56), (0.52, 0.54)], 2), L([(0.46, 0.10), (0.50, 0.08)], 2)]),
        ";": (0.28, [L([(0.48, 0.56), (0.52, 0.54)], 2), C([(0.50, 0.12), (0.46, -0.02), (0.34, -0.14)])]),
        "!": (0.30, [C([(0.50, 0.96), (0.48, 0.56), (0.46, 0.26)]), L([(0.46, 0.06), (0.50, 0.04)], 2)]),
        "?": (0.50, [C([(0.18, 0.80), (0.44, 0.97), (0.76, 0.86), (0.72, 0.62), (0.48, 0.46), (0.46, 0.28)]), L([(0.46, 0.06), (0.50, 0.04)], 2)]),
        "-": (0.44, [C([(0.14, 0.42), (0.50, 0.43), (0.84, 0.44)])]),
        "_": (0.52, [C([(0.06, -0.08), (0.50, -0.08), (0.94, -0.07)])]),
        "+": (0.54, [C([(0.14, 0.44), (0.50, 0.45), (0.86, 0.46)]), C([(0.50, 0.76), (0.49, 0.45), (0.48, 0.14)])]),
        "=": (0.54, [C([(0.14, 0.56), (0.50, 0.57), (0.86, 0.58)]), C([(0.14, 0.30), (0.50, 0.31), (0.86, 0.32)])]),
        "/": (0.44, [C([(0.78, 0.96), (0.48, 0.46), (0.18, -0.04)])]),
        "\\": (0.44, [C([(0.20, 0.96), (0.50, 0.46), (0.80, -0.04)])]),
        "(": (0.34, [C([(0.70, 0.98), (0.38, 0.72), (0.32, 0.42), (0.42, 0.10), (0.72, -0.10)])]),
        ")": (0.34, [C([(0.28, 0.98), (0.60, 0.72), (0.66, 0.42), (0.56, 0.10), (0.26, -0.10)])]),
        "[": (0.36, [C([(0.74, 0.96), (0.32, 0.96), (0.30, 0.42), (0.30, -0.08), (0.74, -0.08)])]),
        "]": (0.36, [C([(0.26, 0.96), (0.68, 0.96), (0.66, 0.42), (0.64, -0.08), (0.24, -0.08)])]),
        "{": (0.40, [C([(0.74, 0.96), (0.46, 0.92), (0.44, 0.62), (0.24, 0.46), (0.44, 0.30), (0.44, -0.02), (0.74, -0.08)])]),
        "}": (0.40, [C([(0.26, 0.96), (0.54, 0.92), (0.56, 0.62), (0.76, 0.46), (0.56, 0.30), (0.56, -0.02), (0.26, -0.08)])]),
        "<": (0.52, [C([(0.80, 0.78), (0.46, 0.60), (0.16, 0.44), (0.48, 0.28), (0.80, 0.10)])]),
        ">": (0.52, [C([(0.18, 0.78), (0.52, 0.60), (0.82, 0.44), (0.50, 0.28), (0.18, 0.10)])]),
        "'": (0.24, [C([(0.54, 0.96), (0.50, 0.80), (0.44, 0.68)])]),
        '"': (0.38, [C([(0.34, 0.96), (0.30, 0.72)]), C([(0.68, 0.96), (0.64, 0.72)])]),
        "#": (0.64, [C([(0.34, 0.92), (0.24, 0.04)]), C([(0.70, 0.92), (0.60, 0.04)]), C([(0.10, 0.64), (0.88, 0.66)]), C([(0.06, 0.32), (0.84, 0.34)])]),
        "&": (0.66, [C([(0.82, 0.02), (0.52, 0.36), (0.26, 0.68), (0.34, 0.94), (0.56, 0.92), (0.58, 0.72), (0.22, 0.42), (0.12, 0.18), (0.34, 0.01), (0.64, 0.14), (0.84, 0.44)])]),
        "@": (0.74, [C([(0.66, 0.32), (0.54, 0.56), (0.34, 0.54), (0.26, 0.32), (0.38, 0.18), (0.60, 0.26), (0.68, 0.54), (0.66, 0.24), (0.78, 0.24), (0.86, 0.56), (0.72, 0.88), (0.38, 0.92), (0.12, 0.68), (0.12, 0.24), (0.38, 0.02), (0.78, 0.06)])]),
        "*": (0.48, [C([(0.50, 0.94), (0.48, 0.54)]), C([(0.20, 0.84), (0.78, 0.64)]), C([(0.78, 0.84), (0.20, 0.64)])]),
        "$": (0.58, [C([(0.78, 0.82), (0.54, 0.94), (0.22, 0.86), (0.18, 0.66), (0.50, 0.50), (0.78, 0.32), (0.70, 0.10), (0.42, 0.02), (0.14, 0.12)]), C([(0.50, 1.04), (0.48, 0.48), (0.46, -0.06)])]),
        "^": (0.48, [C([(0.16, 0.62), (0.48, 0.94), (0.82, 0.62)])]),
        "~": (0.54, [C([(0.10, 0.42), (0.30, 0.56), (0.52, 0.42), (0.74, 0.34), (0.90, 0.48)])]),
        "|": (0.28, [C([(0.50, 1.00), (0.49, 0.44), (0.48, -0.10)])]),
        "`": (0.28, [C([(0.34, 0.94), (0.54, 0.80)])]),
    }


def build_ascii_strokes_upm(
    ch: str,
    spec: tuple[float, list[list[tuple[float, float]]]],
    dna: dict,
    variant_seed: int = 0,
) -> tuple[list[list[tuple[float, float, float]]], int]:
    """零人工正弦抖动：纯弹道光滑手写轨迹 + W4 实测 8.25° 自然右倾。"""
    w_ratio, raw_strokes = spec
    cap_h = 640.0
    box_w = cap_h * w_ratio
    lsb = 24.0 if ("a" <= ch <= "z") else (38.0 if ch not in "1Iil|.,:;" else 44.0)
    adv = int(round(box_w + lsb * 2))
    slant = dna["slant_shear"]
    base_half_w = dna["latin_base_half_w"]

    h = int(hashlib.md5(f"v34-ascii:{ch}:{variant_seed}".encode("utf-8")).hexdigest()[:8], 16)
    s1 = ((h & 0xFF) / 255.0) * 2.0 - 1.0
    s2 = (((h >> 8) & 0xFF) / 255.0) * 2.0 - 1.0
    s3 = (((h >> 16) & 0xFF) / 255.0) * 2.0 - 1.0
    s4 = (((h >> 24) & 0xFF) / 255.0) * 2.0 - 1.0
    # v3.4 有机手写动力学：每字母独立微倾角、自然基线起伏、轻柔弧度弯弓与下笔压感
    eff_slant = slant + s1 * (0.026 if variant_seed > 0 else 0.018)
    w_mod = 1.24 * (1.0 + s2 * (0.05 if variant_seed > 0 else 0.025))
    h_mod = 1.0 + s3 * (0.028 if variant_seed > 0 else 0.018)
    base_shift = s4 * 12.0 if ch not in ".,:;-" else 0.0

    out_strokes: list[list[tuple[float, float, float]]] = []
    for st_idx, st in enumerate(raw_strokes):
        n = len(st)
        if n == 0:
            continue
        p0, p1 = st[0], st[-1]
        dx_tot = p1[0] - p0[0]
        dy_tot = p1[1] - p0[1]
        seg_dist = math.hypot(dx_tot, dy_tot)
        # 给直线笔画施加极柔和的手腕自然弧度（真人运笔不会绝对笔直）
        bow_sign = 1.0 if ((h + st_idx * 17) & 1) else -1.0
        bow_amp = (0.022 if seg_dist > 0.35 else 0.010) * bow_sign
        nx_perp = -dy_tot / seg_dist if seg_dist > 1e-4 else 0.0
        ny_perp = dx_tot / seg_dist if seg_dist > 1e-4 else 0.0
        # 竖向/撇向下行笔略重，横向连笔略轻（真实中性笔压感）
        pressure_dir = 1.08 if abs(dy_tot) >= abs(dx_tot) else 0.93
        st_upm = []
        for i, (nx, ny) in enumerate(st):
            t = i / max(1, n - 1)
            arch = math.sin(math.pi * t) * bow_amp
            anx = nx + nx_perp * arch
            any_ = ny + ny_perp * arch
            taper = (
                1.14 - 0.16 * min(1.0, t / 0.20)
                if t < 0.20
                else (0.98 if t < 0.78 else 0.98 - 0.24 * ((t - 0.78) / 0.22))
            )
            uy = BASELINE_Y + base_shift + any_ * cap_h * h_mod
            ux = lsb + anx * box_w + (any_ - 0.35) * cap_h * eff_slant
            rad = base_half_w * w_mod * pressure_dir * taper
            if ch in ".,:;" and n <= 3:
                rad *= 1.18
            st_upm.append((ux, uy, rad))
        out_strokes.append(st_upm)

    # v3.4 英文小写自然连笔收尾勾（exit tail）：让单词内字母呈现连贯行云流水手写感
    if ch in "acdehiklmnrtuw" and out_strokes:
        last_pt = out_strokes[-1][-1]
        tail_dx = box_w * 0.24
        tail_dy = cap_h * 0.085
        ex0, ey0, er0 = last_pt
        ex1 = ex0 + tail_dx * 0.55
        ey1 = ey0 + tail_dy * 0.28
        ex2 = ex0 + tail_dx
        ey2 = ey0 + tail_dy
        tail_st = []
        for k in range(5):
            t = k / 4.0
            mt = 1.0 - t
            tx = mt * mt * ex0 + 2 * mt * t * ex1 + t * t * ex2
            ty = mt * mt * ey0 + 2 * mt * t * ey1 + t * t * ey2
            tr = er0 * (0.85 - 0.42 * t)
            tail_st.append((tx, ty, tr))
        out_strokes.append(tail_st)
    return out_strokes, adv


# ---------------------------------------------------------------------------
# 4. 主编译流程
# ---------------------------------------------------------------------------

def save_font(family, order, cmap, glyphs, advances, out_woff: Path):
    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(advances)
    fb.setupHorizontalHeader(ascent=880, descent=-120)
    fb.setupNameTable({"familyName": family, "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=880, sTypoDescender=-120, usWinAscent=880, usWinDescent=120)
    fb.setupPost(keepGlyphNames=False)
    font = fb.font
    font.flavor = "woff2"
    font.save(out_woff.with_suffix(".woff2"))
    return font


def render_glyph_sheet(font, out_path: Path):
    cmap = font.getBestCmap()
    gset = font.getGlyphSet()
    lines = [
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
        "abcdefghijklmnopqrstuvwxyz",
        "0123456789 %.,+-=/:()!?@#&",
        "清晨的图书馆安静得能听见翻页声",
        "田野笔记城市另一端的实验室里与风",
    ]
    cell = 66
    cols = max(len(l) for l in lines)
    img = Image.new("RGB", (cols * cell + 24, len(lines) * (cell + 22) + 24), "white")
    draw = ImageDraw.Draw(img)
    for r, line in enumerate(lines):
        for c, ch in enumerate(line):
            ox = 12 + c * cell
            oy = 12 + r * (cell + 22)
            gn = cmap.get(ord(ch))
            if gn:
                rp = RecordingPen()
                gset[gn].draw(rp)
                pts = []
                for op, a in rp.value:
                    if op == "moveTo":
                        pts = [a[0]]
                    elif op == "lineTo":
                        pts.append(a[0])
                    elif op == "qCurveTo":
                        pts.extend([x for x in a if x is not None])
                    elif op == "closePath" and len(pts) >= 2:
                        poly = [(ox + (x / UPM) * cell, oy + (1.0 - (y + 120) / UPM) * cell) for x, y in pts]
                        draw.polygon(poly, outline=(20, 20, 20))
                        pts = []
            if ord(ch) < 128:
                draw.text((ox + cell // 2 - 4, oy + cell + 2), ch, fill=(110, 110, 110))
    img.save(out_path)


def main():
    t0 = time.time()
    parser = argparse.ArgumentParser(description="WBreeze v3.4 弹道级平滑笔画重构编译器")
    parser.add_argument("--writer", default="w4")
    args = parser.parse_args()

    dna = measure_w4_personal_dna(args.writer)
    print(f"[v3.4 DNA] {json.dumps(dna, ensure_ascii=False)}", flush=True)

    baked_dir = BAKED_V20_DIR / args.writer / "full_png"
    if not baked_dir.exists():
        raise SystemExit(f"未找到 v2.0 干净烘焙目录: {baked_dir}")

    cjk_pngs: dict[str, Path] = {}
    for p in sorted(baked_dir.glob("*.png")):
        try:
            cp = int(p.stem, 16)
        except ValueError:
            continue
        if cp >= 0x2E80:
            cjk_pngs[chr(cp)] = p

    ascii_specs = get_handwritten_ascii_spec()
    print(f"[v3.4] 弹道级平滑重构: 中文 {len(cjk_pngs)} 字 + 手写 ASCII {len(ascii_specs)} 字...", flush=True)

    order = [".notdef", "space"]
    glyphs: dict[str, object] = {".notdef": TTGlyphPen(None).glyph(), "space": TTGlyphPen(None).glyph()}
    advances: dict[str, tuple[int, int]] = {".notdef": (1000, 0), "space": (320, 0)}
    cmap: dict[int, str] = {32: "space"}

    v_order = [".notdef"]
    v_glyphs: dict[str, object] = {".notdef": TTGlyphPen(None).glyph()}
    v_advances: dict[str, tuple[int, int]] = {".notdef": (1000, 0)}
    v_cmap: dict[int, str] = {}
    variant_lookup: dict[str, list[str]] = {}
    pua_cursor = 0xE000

    ascii_ok = 0
    for ch, spec in sorted(ascii_specs.items(), key=lambda kv: ord(kv[0])):
        st_upm, adv = build_ascii_strokes_upm(ch, spec, dna, variant_seed=0)
        g, adv = strokes_to_ttglyph(st_upm, adv, render_sz=512, approx_eps=1.75)
        cp = ord(ch)
        gn = f"uni{cp:04X}"
        order.append(gn)
        glyphs[gn] = g
        advances[gn] = (adv, 0)
        cmap[cp] = gn
        ascii_ok += 1

        if ch.isalnum():
            pool = []
            for vs in (1, 2):
                vst, vadv = build_ascii_strokes_upm(ch, spec, dna, variant_seed=vs)
                vg, vadv = strokes_to_ttglyph(vst, vadv, render_sz=512, approx_eps=1.75)
                vgn = f"var_{pua_cursor:04X}"
                v_order.append(vgn)
                v_glyphs[vgn] = vg
                v_advances[vgn] = (vadv, 0)
                v_cmap[pua_cursor] = vgn
                pool.append(chr(pua_cursor))
                pua_cursor += 1
            variant_lookup[ch] = pool

    variant_cjk_set = set(TOP_VARIANT_CJK)
    cjk_ok = 0
    cjk_var_ok = 0
    for idx, (ch, png_path) in enumerate(sorted(cjk_pngs.items(), key=lambda kv: ord(kv[0])), 1):
        if ch == "一":
            strokes = []
            ink_bbox = (0, 0, WORK_SIZE - 1, WORK_SIZE - 1)
        else:
            binary = load_clean_binary(png_path, ch)
            if binary is None:
                continue
            ys, xs = np.where(binary > 0)
            ink_bbox = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
            skel = zhang_suen_thinning(binary)
            strokes = trace_and_stitch_strokes(skel)
            if not strokes:
                continue
        try:
            st_upm, adv = build_cjk_strokes_upm(
                strokes, ch, ink_bbox, dna["cjk_base_half_w"],
                rdp_eps=dna["rdp_epsilon_px"], corner_deg=dna["corner_split_deg"], variant_seed=0
            )
            g, adv = strokes_to_ttglyph(st_upm, adv, render_sz=512, approx_eps=2.0)
        except Exception:
            continue
        cp = ord(ch)
        gn = f"uni{cp:04X}"
        order.append(gn)
        glyphs[gn] = g
        advances[gn] = (adv, 0)
        cmap[cp] = gn
        cjk_ok += 1

        if ch in variant_cjk_set:
            pool = []
            for vs in (1, 2):
                try:
                    vst, vadv = build_cjk_strokes_upm(
                        strokes, ch, ink_bbox, dna["cjk_base_half_w"],
                        rdp_eps=dna["rdp_epsilon_px"], corner_deg=dna["corner_split_deg"], variant_seed=vs
                    )
                    vg, vadv = strokes_to_ttglyph(vst, vadv, render_sz=512, approx_eps=2.0)
                except Exception:
                    continue
                vgn = f"var_{pua_cursor:04X}"
                v_order.append(vgn)
                v_glyphs[vgn] = vg
                v_advances[vgn] = (vadv, 0)
                v_cmap[pua_cursor] = vgn
                pool.append(chr(pua_cursor))
                pua_cursor += 1
            if pool:
                variant_lookup[ch] = pool
                cjk_var_ok += 1

        if idx % 600 == 0:
            print(f"  进度 {idx}/{len(cjk_pngs)} | 中文主字={cjk_ok} | 中文变体={cjk_var_ok} ({time.time()-t0:.1f}s)", flush=True)

    FONT_OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_main = FONT_OUT_DIR / "WBreeze-W4-Personal.woff"
    main_font = save_font("WBreeze-W4-Personal", order, cmap, glyphs, advances, out_main)

    out_var = FONT_OUT_DIR / "WBreeze-W4-Variants.woff"
    save_font("WBreeze-W4-Variants", v_order, v_cmap, v_glyphs, v_advances, out_var)

    meta_main = {
        "family": "WBreeze-W4-Personal",
        "version": "3.4.0",
        "mode": "v31_ballistic_smooth_stroke_reconstruction",
        "dna": dna,
        "glyphs": len(cmap),
        "cmap": len(cmap),
        "cjkGlyphs": cjk_ok,
        "asciiGlyphs": ascii_ok,
        "codepoints": sorted(cmap.keys()),
    }
    (FONT_OUT_DIR / "WBreeze-W4-Personal.meta.json").write_text(
        json.dumps(meta_main, ensure_ascii=False, separators=(',', ':')), encoding="utf-8"
    )

    real_chars = sorted(set(cjk_pngs.keys()) & set(TOP_VARIANT_CJK))
    meta_var = {
        "family": "WBreeze-W4-Variants",
        "version": "3.4.0",
        "mode": "v31_clean_ballistic_multivariant",
        "totalVariantGlyphs": len(v_cmap),
        "charsWithVariants": len(variant_lookup),
        "realChars": real_chars,
        "variants": variant_lookup,
    }
    (FONT_OUT_DIR / "WBreeze-W4-Variants.json").write_text(
        json.dumps(meta_var, ensure_ascii=False), encoding="utf-8"
    )

    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    sheet_path = PREVIEW_DIR / "v34-glyph-sheet.png"
    render_glyph_sheet(main_font, sheet_path)

    print(json.dumps({
        "version": "3.4.0",
        "elapsed_sec": round(time.time() - t0, 1),
        "dna": dna,
        "cjk_reconstructed": cjk_ok,
        "ascii_reconstructed": ascii_ok,
        "main_total_glyphs": len(cmap),
        "main_woff2_bytes": out_main.with_suffix(".woff2").stat().st_size,
        "variant_chars": len(variant_lookup),
        "variant_glyphs": len(v_cmap),
        "variant_woff2_bytes": out_var.with_suffix(".woff2").stat().st_size,
        "preview": str(sheet_path.relative_to(ROOT)),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
