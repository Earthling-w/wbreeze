"""v1.30 真迹多变体（一字多形）+ 自然比例字库构建脚本（零重新训练，直接复用 v1.29 成果）。

核心解决「像电脑字体加抖动」的三大根因：
1. 盘活 v1.29 已收割的 3,383 个真实手写单字：按视觉差异度筛选，为高频真迹字保留 2~4 个真正不同的本人真迹变体；
2. 复用已收敛的 v1.29 LoRA 权重（lora_latest.pt），切换不同真实参考页 + 不同随机种子，为高频汉字与全量 ASCII(0-9, A-Z, a-z) 烘焙额外变体；
3. 根治「等宽方块感」与「英数瘦高拉长」：在字库编译阶段按真实墨迹外接框做比例归一化与真实字宽（proportional advance），
   输出主字库 WBreeze-W4-Personal.woff + 变体字库 WBreeze-W4-Variants.woff + 变体映射表 WBreeze-W4-Variants.json。

用法（在项目根目录执行）：
  python scripts/v130_real_upgrade/v130_build_multivariant_fonts.py --writer w4 --batch-size 8
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw, ImageFont

# 兼容脚本位于 scripts/v130_real_upgrade/ 或 scripts/ 下
_HERE = Path(__file__).resolve()
ROOT = _HERE.parents[2] if (_HERE.parents[2] / "package.json").exists() else _HERE.parents[1]
CACHE = ROOT / "handing" / "_corpus_cache"
DATASET_BASE = CACHE / "v129_dataset"
CKPT_OUT_BASE = CACHE / "v129_ckpt"
BAKED_V129_BASE = CACHE / "v129_baked"
VARIANTS_CACHE_BASE = CACHE / "v130_variants"
PREVIEW_DIR = CACHE / "_preview"
FONTDIFFUSER_DIR = CACHE / "fontdiffuser" / "FontDiffuser"
FONT_OUT_DIR = ROOT / "src" / "assets" / "fonts"

# 引入 v1.29 已跑通的 LoRA 注入与 FontDiffuser 加载逻辑
# 注：只挂 v129_real_train 父目录，避免导入其中 scripts/ 子目录的同名副本（那份副本的 ROOT 推导会落到 scripts/）。
_V129_DIR = ROOT / "scripts" / "v129_real_train"
for _p in (str(ROOT / "scripts" / "corpus"), str(_V129_DIR)):
    if Path(_p).exists() and _p not in sys.path:
        sys.path.insert(0, _p)

UPM = 1000
BASELINE_Y = 60

# 高频汉字（覆盖日常中文 70%+ 出现频次 + 比赛演示句高频字）
TOP_FREQ_CJK = (
    "的一是不了在人有我他这中大为上个国和到说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行"
    "所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日军"
    "者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应战向头文体政美"
    "相见被利什二等产或新己制身果加西斯月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员"
    "解水名真论处走义各入几口认条平系气题活尔更别打女变四神总何电数安少报才结反受目太量再感建务做接必场"
    "件计管期市直德资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思"
    "王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞"
    "风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令准布始怎呢存未远叫台单影具罗字爱击流"
    "备兵连调深商算质团集百需价花党华城石级整府离况亚请技际约示复病息究线似官火断精满支视消越器容照须九"
    "增研写称企八功吗包片史委乎查轻易早曾除农找装广显吧阿李标谈吃图念六引历首医局突专费号另周扎"
    "清晨馆静翻页田野笔端验室校谱仪录落墨纸孤岛耐秩序打印完成徐来波兴离"
)

ASCII_ALNUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
DESCENDERS = set("gjpqy")
ASCENDERS = set("bdfhklt")


def load_ink_mask(png_path: Path, size: int = 256) -> np.ndarray | None:
    """读取单字灰度图并输出干净二值墨迹图（255=墨迹，0=白底）。"""
    raw = cv2.imdecode(np.fromfile(str(png_path), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if raw is None:
        return None
    if raw.shape[0] != size or raw.shape[1] != size:
        raw = cv2.resize(raw, (size, size), interpolation=cv2.INTER_CUBIC)
    inv = 255 - raw
    # Otsu + 最低阈值防灰雾
    thr, binary = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    if thr < 40:
        _, binary = cv2.threshold(inv, 65, 255, cv2.THRESH_BINARY)
    # 去掉极小噪点
    num, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    clean = np.zeros_like(binary)
    min_area = max(6, int(size * size * 0.00018))
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            clean[labels == i] = 255
    if int((clean > 0).sum()) < 16:
        return None
    return clean


def mask_similarity(m1: np.ndarray, m2: np.ndarray) -> float:
    """计算两张二值墨迹图的归一化 IoU，用于挑出视觉差异最大的真实变体。"""
    a = cv2.resize(m1, (48, 48), interpolation=cv2.INTER_AREA) > 64
    b = cv2.resize(m2, (48, 48), interpolation=cv2.INTER_AREA) > 64
    inter = int((a & b).sum())
    union = int((a | b).sum())
    return inter / max(1, union)


def select_diverse_real_variants(manifest_path: Path, max_per_char: int = 4, min_score: float = 0.85) -> dict[str, list[Path]]:
    """从 v1.29 已收割的 manifest.jsonl 中，为每个字选出最多 max_per_char 个视觉差异最大的真迹样本。"""
    if not manifest_path.exists():
        return {}
    by_char: dict[str, list[dict]] = {}
    with manifest_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            ch = row.get("char", "")
            if len(ch) != 1:
                continue
            if float(row.get("single_score", 0.0)) < min_score:
                continue
            if float(row.get("bbox_fill", 1.0)) > 0.50:
                continue
            p = Path(row["target_path"])
            if not p.exists():
                continue
            by_char.setdefault(ch, []).append(row)

    selected: dict[str, list[Path]] = {}
    for ch, rows in by_char.items():
        rows.sort(key=lambda r: float(r.get("quality", 0.0)), reverse=True)
        chosen_paths: list[Path] = []
        chosen_masks: list[np.ndarray] = []
        for row in rows:
            p = Path(row["target_path"])
            mask = load_ink_mask(p, size=128)
            if mask is None:
                continue
            # 跳过与已选样本几乎重合的重复图，保留真正有笔形差异的变体
            if any(mask_similarity(mask, cm) > 0.82 for cm in chosen_masks):
                continue
            chosen_paths.append(p)
            chosen_masks.append(mask)
            if len(chosen_paths) >= max_per_char:
                break
        if chosen_paths:
            selected[ch] = chosen_paths
    return selected


def pick_diverse_style_refs(manifest_path: Path, k: int = 3) -> list[Path]:
    """从真迹语料里挑出 k 张来自不同页、质量高且风格自然稳定的参考字图，用于生成多态 LoRA 变体。"""
    refs: list[Path] = []
    seen_pages: set[str] = set()
    if manifest_path.exists():
        rows = []
        with manifest_path.open("r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    rows.append(json.loads(line))
        rows.sort(key=lambda r: float(r.get("quality", 0.0)), reverse=True)
        for r in rows:
            ch = r.get("char", "")
            if len(ch) != 1 or not (0x4E00 <= ord(ch) <= 0x9FFF):
                continue
            page = str(r.get("page", ""))
            if page in seen_pages:
                continue
            p = Path(r["target_path"])
            if p.exists():
                refs.append(p)
                seen_pages.add(page)
                if len(refs) >= k:
                    break
    if not refs:
        fallback = CACHE / "fontdiffuser" / "w4_refs" / "ref-01.png"
        if fallback.exists():
            refs.append(fallback)
    return refs


def bake_extra_lora_variants(
    writer: str,
    target_chars: list[str],
    existing_real: dict[str, list[Path]],
    target_variants: int,
    batch_size: int,
    steps: int,
    guidance: float,
    device: str,
) -> dict[str, list[Path]]:
    """复用 v1.29 已收敛的 lora_latest.pt，为高频汉字与全量 ASCII 补足多态手写变体（支持断点续跑）。"""
    import torch
    from step2_finetune_fontdiffuser_lora import (
        _forward_model,
        inject_lora_into_module,
        load_fontdiffuser_components,
        load_tensor_96,
    )
    from step3_bake_finetuned_font import render_content_tensor

    if str(FONTDIFFUSER_DIR) not in sys.path:
        sys.path.insert(0, str(FONTDIFFUSER_DIR))
    from src import FontDiffuserDPMPipeline

    out_dir = VARIANTS_CACHE_BASE / writer / "lora_variants"
    out_dir.mkdir(parents=True, exist_ok=True)

    # 统计每个字还需要补几个 LoRA 变体
    jobs: list[tuple[str, int, Path]] = []
    manifest = DATASET_BASE / writer / "manifest.jsonl"
    style_refs = pick_diverse_style_refs(manifest, k=max(3, target_variants))
    if not style_refs:
        raise SystemExit("未找到参考字图片，请先完成 v1.29 Step 1。")

    result: dict[str, list[Path]] = {}
    for ch in target_chars:
        real_list = existing_real.get(ch, [])
        # 主字库已经占了第 0 个，这里记录额外变体（1..target_variants-1）
        extra_real = real_list[1:target_variants]
        need = max(0, (target_variants - 1) - len(extra_real))
        result[ch] = list(extra_real)
        for v_idx in range(need):
            out_path = out_dir / f"{ord(ch):04X}_v{v_idx + 1}.png"
            result[ch].append(out_path)
            if not out_path.exists():
                jobs.append((ch, v_idx + 1, out_path))

    if not jobs:
        print(f"[v1.30] 所有高频字与英数变体已缓存完成（共 {len(target_chars)} 字），跳过推理。", flush=True)
        return result

    ckpt_file = CKPT_OUT_BASE / writer / "lora_latest.pt"
    if not ckpt_file.exists():
        raise SystemExit(f"未找到 v1.29 微调权重: {ckpt_file}")

    print(f"[v1.30] 加载已训练 LoRA 权重 {ckpt_file.name}，待补烘焙变体 {len(jobs)} 张...", flush=True)
    fd_args, unet, style_encoder, content_encoder, noise_scheduler = load_fontdiffuser_components(
        FONTDIFFUSER_DIR / "ckpt", device
    )
    payload = torch.load(ckpt_file, map_location="cpu", weights_only=False)
    inject_lora_into_module(unet, rank=int(payload["rank"]), alpha=float(payload["alpha"]))
    unet.load_state_dict(payload["lora_state"], strict=False)
    style_encoder.load_state_dict(payload["style_encoder"], strict=True)
    unet.to(device).eval()
    style_encoder.to(device).eval()
    content_encoder.to(device).eval()

    pipe = FontDiffuserDPMPipeline(
        model=type(
            "ModelWrap",
            (),
            {
                "unet": unet,
                "style_encoder": style_encoder,
                "content_encoder": content_encoder,
                "__call__": lambda self, x_t, t, cond=None, **kw: _forward_model(
                    unet,
                    style_encoder,
                    content_encoder,
                    x_t,
                    t,
                    cond[1],
                    cond[0],
                    kw.get("content_encoder_downsample_size", 2),
                ),
            },
        )(),
        ddpm_train_scheduler=noise_scheduler,
        model_type="noise",
        guidance_type="classifier-free",
        guidance_scale=guidance,
    )
    if not hasattr(pipe.model, "device"):
        pipe.model.device = torch.device(device)

    win_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    cjk_font = ImageFont.truetype(str(win_fonts / "simhei.ttf"), 76)
    # 英数使用偏细手写风格底稿（如 KaiTi），避免黑体英数过于粗硬
    latin_font_path = win_fonts / "simkai.ttf"
    latin_font = ImageFont.truetype(str(latin_font_path if latin_font_path.exists() else win_fonts / "simhei.ttf"), 74)

    style_tensors = [load_tensor_96(p).unsqueeze(0).to(device) for p in style_refs]

    started = time.time()
    bs = batch_size
    idx = 0
    done = 0
    while idx < len(jobs):
        batch = jobs[idx : idx + bs]
        c_list = []
        s_list = []
        for ch, v_idx, _ in batch:
            font = latin_font if ord(ch) < 0x2E80 else cjk_font
            c_list.append(render_content_tensor(ch, font))
            s_list.append(style_tensors[(v_idx + ord(ch)) % len(style_tensors)][0])
        content_batch = torch.stack(c_list).to(device)
        style_batch = torch.stack(s_list).to(device)

        # 不同变体使用不同确定性随机种子，确保笔画起收笔和字架自然不同
        torch.manual_seed(20261223 + batch[0][1] * 9973 + ord(batch[0][0]))
        try:
            with torch.inference_mode(), torch.amp.autocast("cuda", dtype=torch.float16):
                imgs = pipe.generate(
                    content_images=content_batch,
                    style_images=style_batch,
                    batch_size=len(batch),
                    order=2,
                    num_inference_step=steps,
                    content_encoder_downsample_size=fd_args.content_encoder_downsample_size,
                    t_start=None,
                    t_end=None,
                    dm_size=fd_args.content_image_size,
                    algorithm_type="dpmsolver++",
                    skip_type="time_uniform",
                    method="multistep",
                    correcting_x0_fn=None,
                )
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            bs = max(1, bs // 2)
            print(f"OOM，自动降批为 batch_size={bs}", flush=True)
            continue

        for (ch, v_idx, out_path), out in zip(batch, imgs):
            if not isinstance(out, Image.Image):
                arr = ((out.detach().float().cpu().clamp(-1, 1) + 1) * 127.5).to(torch.uint8).numpy()
                if arr.ndim == 3:
                    arr = arr[0] if arr.shape[0] in (1, 3) else arr[..., 0]
                out = Image.fromarray(arr).convert("L")
            else:
                out = out.convert("L")
            out.save(out_path)
            done += 1

        idx += len(batch)
        if done % 64 == 0 or idx >= len(jobs):
            spd = done / max(0.1, time.time() - started)
            print(f"[v1.30 变体烘焙] {idx}/{len(jobs)} | {spd:.2f} 字/秒 | 已耗时 {time.time() - started:.1f}s", flush=True)

    return result


def mask_to_proportional_glyph(binary: np.ndarray, char: str) -> tuple[object, int]:
    """把二值墨迹图转为真实比例 TrueType 字形，并返回自然比例字宽 advance。

    关键改进：
    - 汉字不再强制塞满 880×880 方框，保留笔画繁简带来的自然体量差，并根据真实墨宽计算 proportional advance；
    - 英数按手写比例归一化（大写/数字高 ~640 UPM，小写 x-height ~450 UPM，降部自然下探 -80 UPM，微斜 5°），
      彻底根治 v1.29 中英混排时英数瘦高拉长的问题。
    """
    ys, xs = np.where(binary > 0)
    if len(xs) == 0:
        raise ValueError("空墨迹")
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bw = max(1, x1 - x0 + 1)
    bh = max(1, y1 - y0 + 1)
    size = binary.shape[0]

    is_cjk = ord(char) >= 0x2E80
    shear = 0.0

    if is_cjk:
        # 按原图墨迹占比保留适度繁简差异（如「一、十、人」自然略扁略窄，「翻、谱」自然舒展）
        raw_h_ratio = bh / size
        raw_w_ratio = bw / size
        target_h = float(np.clip(raw_h_ratio * 960.0, 560.0, 820.0))
        if char in "一二三":
            target_h = float(np.clip(raw_h_ratio * 820.0, 180.0, 540.0))
        scale = target_h / bh
        if bw * scale > 840.0:
            scale = 840.0 / bw
        scaled_w = bw * scale
        scaled_h = bh * scale
        lsb = int(np.clip((920.0 - scaled_w) * 0.28, 35, 110))
        advance = int(np.clip(scaled_w + lsb * 2, 680, 1020))
        base_y = BASELINE_Y
        if char in "一":
            base_y = BASELINE_Y + 260
    else:
        # ASCII 字母与数字：自然手写高度与比例字宽（不再等宽 500，不再被前端强拉 1.30）
        shear = 0.085  # ~4.8° 自然手写右倾
        if char.isdigit() or char.isupper():
            target_h = 635.0
            base_y = BASELINE_Y
        elif char in DESCENDERS:
            target_h = 620.0
            base_y = BASELINE_Y - 125
        elif char in ASCENDERS:
            target_h = 630.0
            base_y = BASELINE_Y
        elif char.islower():
            target_h = 445.0
            base_y = BASELINE_Y
        else:
            target_h = float(np.clip((bh / size) * 650.0, 180.0, 620.0))
            base_y = BASELINE_Y

        scale = target_h / bh
        # 防止过宽字母失真
        max_w = 620.0 if char in "WMwm@" else 520.0
        if bw * scale > max_w:
            scale = max_w / bw
        scaled_w = bw * scale
        lsb = 48 if char not in "1Iil|" else 72
        advance = int(np.clip(scaled_w + lsb * 2, 260, 680))

    contours, hierarchy = cv2.findContours(binary, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    pen = TTGlyphPen(None)
    if hierarchy is None or not contours:
        raise ValueError("无轮廓")

    for index, contour in enumerate(contours):
        if cv2.contourArea(contour) < 2.0:
            continue
        # v1.30 体积收敛：0.85 精度会让主字库涨到 2.27MB，改 5.2 + 12 单位取整压回 ~600KB。
        approx = cv2.approxPolyDP(contour, 5.2, True)
        if len(approx) < 3:
            continue
        pts = []
        for x, y in approx[:, 0, :]:
            fx = (float(x) - x0) * scale
            fy = (float(y1) - float(y)) * scale  # y 向上，墨底对齐 base_y
            gx = round((lsb + fx + fy * shear) / 12) * 12
            gy = round((base_y + fy) / 12) * 12
            pts.append((gx, gy))
        deduped = []
        for p in pts:
            if not deduped or deduped[-1] != p:
                deduped.append(p)
        if len(deduped) > 1 and deduped[0] == deduped[-1]:
            deduped.pop()
        if len(deduped) < 3:
            continue
        area = 0.0
        for i in range(len(deduped)):
            ax, ay = deduped[i]
            bx, by = deduped[(i + 1) % len(deduped)]
            area += ax * by - bx * ay
        is_hole = hierarchy[0][index][3] != -1
        if (area > 0) == is_hole:
            deduped.reverse()

        def mid(a, b):
            return ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)

        pen.moveTo(mid(deduped[-1], deduped[0]))
        for i in range(len(deduped)):
            pen.qCurveTo(deduped[i], mid(deduped[i], deduped[(i + 1) % len(deduped)]))
        pen.closePath()

    return pen.glyph(), advance


def save_ttf_woff_pair(
    family: str,
    order: list[str],
    glyphs: dict,
    cmap: dict[int, str],
    advances: dict[str, tuple[int, int]],
    out_woff: Path,
):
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
    out_woff.parent.mkdir(parents=True, exist_ok=True)
    font.flavor = "woff"
    font.save(out_woff)
    woff2_path = out_woff.with_suffix(".woff2")
    font.flavor = "woff2"
    font.save(woff2_path)
    return out_woff.stat().st_size, woff2_path.stat().st_size


def main():
    parser = argparse.ArgumentParser(description="v1.30 真迹多变体与自然比例字库构建")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--guidance", type=float, default=7.5)
    parser.add_argument("--max-variants", type=int, default=4, help="单字总形态数（含主字库 1 个 + 变体库 3 个）")
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--skip-lora-bake", action="store_true", help="仅使用已收割真迹多变体，跳过 LoRA 补烘焙")
    args = parser.parse_args()

    manifest_path = DATASET_BASE / args.writer / "manifest.jsonl"
    v129_full_dir = BAKED_V129_BASE / args.writer / "full_png"
    if not v129_full_dir.exists():
        raise SystemExit(f"未找到 v1.29 烘焙目录: {v129_full_dir}")

    # 1. 盘活 v1.29 已收割的 3,383 个真实单字，挑选视觉差异最大的真迹变体
    real_variants = select_diverse_real_variants(manifest_path, max_per_char=args.max_variants)
    multi_real_count = sum(1 for v in real_variants.values() if len(v) >= 2)
    total_real_used = sum(len(v) for v in real_variants.values())
    print(f"[v1.30] 已从真迹池选出 {len(real_variants)} 个唯一字、共 {total_real_used} 张差异真迹（其中 {multi_real_count} 字拥有 >=2 个真迹变体）", flush=True)

    # 2. 为高频汉字 + 全量 ASCII 补足至少 3 个形态（主字 + 2 个变体）
    target_chars = list(dict.fromkeys(list(TOP_FREQ_CJK) + list(ASCII_ALNUM)))
    if args.skip_lora_bake:
        extra_variant_map = {ch: paths[1:] for ch, paths in real_variants.items() if len(paths) > 1}
    else:
        lora_extras = bake_extra_lora_variants(
            writer=args.writer,
            target_chars=target_chars,
            existing_real=real_variants,
            target_variants=3,
            batch_size=args.batch_size,
            steps=args.steps,
            guidance=args.guidance,
            device=args.device,
        )
        # 合并所有真迹多变体 + 高频/ASCII LoRA 多变体
        extra_variant_map: dict[str, list[Path]] = {}
        for ch, paths in real_variants.items():
            if len(paths) > 1:
                extra_variant_map[ch] = list(paths[1 : args.max_variants])
        for ch, paths in lora_extras.items():
            cur = extra_variant_map.setdefault(ch, [])
            for p in paths:
                if p not in cur and p.exists():
                    cur.append(p)
            extra_variant_map[ch] = cur[: args.max_variants - 1]

    # 3. 编译主字库 WBreeze-W4-Personal.woff（自然比例字宽 + ASCII 归一化）
    print("[v1.30] 编译自然比例主字库 WBreeze-W4-Personal.woff ...", flush=True)
    p_order = [".notdef"]
    p_glyphs = {".notdef": TTGlyphPen(None).glyph()}
    p_advances = {".notdef": (1000, 0)}
    p_cmap: dict[int, str] = {}

    for png in sorted(v129_full_dir.glob("*.png")):
        try:
            cp = int(png.stem, 16)
        except ValueError:
            continue
        ch = chr(cp)
        # 若该字有高质量真迹，优先用真迹第 0 张
        src_png = real_variants[ch][0] if ch in real_variants else png
        mask = load_ink_mask(src_png, size=256)
        if mask is None:
            continue
        try:
            glyph, adv = mask_to_proportional_glyph(mask, ch)
        except Exception:
            continue
        gname = f"uni{cp:04X}"
        p_order.append(gname)
        p_glyphs[gname] = glyph
        p_advances[gname] = (adv, 0)
        p_cmap[cp] = gname

    primary_woff = FONT_OUT_DIR / "WBreeze-W4-Personal.woff"
    p_woff_bytes, p_woff2_bytes = save_ttf_woff_pair(
        "WBreeze-W4-Personal", p_order, p_glyphs, p_cmap, p_advances, primary_woff
    )
    (FONT_OUT_DIR / "WBreeze-W4-Personal.meta.json").write_text(
        json.dumps(
            {
                "family": "WBreeze-W4-Personal",
                "version": "1.30",
                "glyphs": len(p_cmap),
                "cmap": len(p_cmap),
                "codepoints": sorted(p_cmap.keys()),
                "bytes": p_woff_bytes,
                "source": "handing/_corpus_cache/v129_baked/w4/full_png",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # 4. 编译变体字库 WBreeze-W4-Variants.woff（映射至 PUA U+E000 起）
    print("[v1.30] 编译多态变体字库 WBreeze-W4-Variants.woff ...", flush=True)
    v_order = [".notdef"]
    v_glyphs = {".notdef": TTGlyphPen(None).glyph()}
    v_advances = {".notdef": (1000, 0)}
    v_cmap: dict[int, str] = {}
    variant_lookup: dict[str, list[str]] = {}
    pua_cp = 0xE000

    for ch, paths in sorted(extra_variant_map.items(), key=lambda kv: ord(kv[0])):
        assigned: list[str] = []
        for p in paths:
            if pua_cp > 0xF8FF:
                break
            mask = load_ink_mask(p, size=256)
            if mask is None:
                continue
            try:
                glyph, adv = mask_to_proportional_glyph(mask, ch)
            except Exception:
                continue
            gname = f"uni{pua_cp:04X}"
            v_order.append(gname)
            v_glyphs[gname] = glyph
            v_advances[gname] = (adv, 0)
            v_cmap[pua_cp] = gname
            assigned.append(chr(pua_cp))
            pua_cp += 1
        if assigned:
            variant_lookup[ch] = assigned

    variants_woff = FONT_OUT_DIR / "WBreeze-W4-Variants.woff"
    v_woff_bytes, v_woff2_bytes = save_ttf_woff_pair(
        "WBreeze-W4-Variants", v_order, v_glyphs, v_cmap, v_advances, variants_woff
    )
    variants_json = FONT_OUT_DIR / "WBreeze-W4-Variants.json"
    variants_json.write_text(
        json.dumps(
            {
                "family": "WBreeze-W4-Variants",
                "version": "1.30",
                "totalVariantGlyphs": len(v_cmap),
                "charsWithVariants": len(variant_lookup),
                "realChars": sorted(real_variants.keys()),
                "variants": variant_lookup,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # 5. 生成多态目检拼图（展示 20 个高频字各自的 3~4 种真实/微调形态）
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    sample_chars = [ch for ch in "的一是不了在人有我他中大实时研笔记录纸墨WBreeze1230" if ch in variant_lookup][:20]
    sheet = Image.new("RGB", (4 * 96 + 60, max(1, len(sample_chars)) * 96), "white")
    draw = ImageDraw.Draw(sheet)
    for row_idx, ch in enumerate(sample_chars):
        draw.text((16, row_idx * 96 + 34), ch, fill=(120, 120, 120))
        all_p = []
        p0 = real_variants[ch][0] if ch in real_variants else (v129_full_dir / f"{ord(ch):04X}.png")
        if p0.exists():
            all_p.append(p0)
        all_p.extend(extra_variant_map.get(ch, []))
        for col_idx, p in enumerate(all_p[:4]):
            if p.exists():
                im = Image.open(p).convert("RGB").resize((92, 92))
                sheet.paste(im, (60 + col_idx * 96 + 2, row_idx * 96 + 2))
    sheet_path = PREVIEW_DIR / "v130-variants-sheet-w4.png"
    sheet.save(sheet_path)

    summary = {
        "version": "1.30",
        "writer": args.writer,
        "primary_glyphs": len(p_cmap),
        "primary_woff_bytes": p_woff_bytes,
        "primary_woff2_bytes": p_woff2_bytes,
        "variant_glyphs": len(v_cmap),
        "chars_with_variants": len(variant_lookup),
        "real_unique_chars": len(real_variants),
        "variants_woff_bytes": v_woff_bytes,
        "variants_woff2_bytes": v_woff2_bytes,
        "preview_sheet": str(sheet_path.relative_to(ROOT)),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
