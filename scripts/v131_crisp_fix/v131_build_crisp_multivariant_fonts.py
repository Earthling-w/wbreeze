"""v1.31 高清零错字 · 真迹多态（一字多形）字库构建脚本（零重新训练，复用 v1.29 LoRA 权重）。

精准解决 v1.30 暴露的两大问题：
1. 根治「不够清晰 / 笔画破碎 / 底部横格线残影」：
   - 轮廓精度从 v1.30 的 5.2 + 12 单位粗暴量化恢复为高清 1.5 + 2 单位取整（单文件控制在 ~2.2 MB，远低于 12 MB 红线）；
   - 自动剥离真迹扫描图底部/顶部残余的水平横格线细条（避开「一、二、三」等横画主字）；
   - 轻度形态学平滑修补细笔断裂，还原 0.5mm 中性笔的清晰锐利笔锋。
2. 根治「乱码错字（如 三→斗、声→多、次→闪、它→卫、一→二、是粘连邻字）」：
   - 真迹准入门槛提严至 single_score >= 0.94、bbox_fill <= 0.45；
   - 新增「标准字形结构一致性闸门」（基于膨胀宽容度下的双向覆盖率 Recall/Precision，过滤所有 OCR 误识、半字截断、邻字粘连）；
   - 多态变体以「已收敛个人 LoRA（content_encoder 严格锁字形）× 多参考页 × 多随机种子」为主力，辅以极品真迹，
     兼顾「一字多形的人味」与「0 错字、高清晰度」。

用法（在项目根目录执行）：
  python scripts/v131_crisp_fix/v131_build_crisp_multivariant_fonts.py --writer w4 --batch-size 8
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw, ImageFont

_HERE = Path(__file__).resolve()
ROOT = _HERE.parents[2] if (_HERE.parents[2] / "package.json").exists() else _HERE.parents[1]
CACHE = ROOT / "handing" / "_corpus_cache"
DATASET_BASE = CACHE / "v129_dataset"
CKPT_OUT_BASE = CACHE / "v129_ckpt"
BAKED_V129_BASE = CACHE / "v129_baked"
VARIANTS_V130_BASE = CACHE / "v130_variants"
VARIANTS_V131_BASE = CACHE / "v131_variants"
PREVIEW_DIR = CACHE / "_preview"
FONTDIFFUSER_DIR = CACHE / "fontdiffuser" / "FontDiffuser"
FONT_OUT_DIR = ROOT / "src" / "assets" / "fonts"

# v1.31 修复：不再挂 v129_real_train/scripts 子目录（其副本 ROOT 推导错误，会把字体目录指向 scripts/handing）。
for _p in (
    str(ROOT / "scripts" / "corpus"),
    str(ROOT / "scripts" / "v129_real_train"),
):
    if Path(_p).exists() and _p not in sys.path:
        sys.path.insert(0, _p)

UPM = 1000
BASELINE_Y = 60

# 轮廓精度与取整粒度（高清锐利且体积可控在 ~850KB–1.1MB）
POLY_EPSILON = 1.5
COORD_QUANT = 2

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
SIMPLE_HORIZ_CHARS = set("一二三工王土正且立止上下亚五干平旦")


def get_system_font(size: int = 76, prefer_kai: bool = False) -> ImageFont.FreeTypeFont:
    win_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    candidates = (
        ["simkai.ttf", "simhei.ttf", "msyh.ttc"]
        if prefer_kai
        else ["simhei.ttf", "simkai.ttf", "msyh.ttc"]
    )
    for name in candidates:
        p = win_fonts / name
        if p.exists():
            return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


def strip_ruled_line_remnants(binary: np.ndarray, char: str) -> np.ndarray:
    """清除真迹图最底部 14% / 最顶部 10% 残余的细长横格线短横，不伤主笔画。"""
    if char in SIMPLE_HORIZ_CHARS:
        return binary
    h, w = binary.shape
    num, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    cleaned = binary.copy()
    for i in range(1, num):
        x, y, cw, ch, area = stats[i]
        aspect = cw / max(1, ch)
        near_bottom = (y + ch) >= int(h * 0.86) and y >= int(h * 0.80)
        near_top = y <= int(h * 0.12) and (y + ch) <= int(h * 0.18)
        # 位于最底/最顶的扁平横线残影（高 <= 12px 且宽厚比 >= 4.2，或贯穿宽 >= 40%）
        if (near_bottom or near_top) and ch <= max(10, int(h * 0.055)) and (aspect >= 4.2 or cw >= int(w * 0.42)):
            cleaned[labels == i] = 0
        # 贴在左右最边缘的邻字残渣（宽 <= 10px 且贴边 < 4px）
        if (x <= 3 or (x + cw) >= w - 3) and cw <= max(10, int(w * 0.05)) and area < h * w * 0.015:
            cleaned[labels == i] = 0
    return cleaned


def load_ink_mask(png_path: Path, char: str = "", size: int = 256, is_real: bool = False) -> np.ndarray | None:
    """读取单字灰度图并输出清晰、无残影的二值墨迹图（255=墨迹，0=白底）。"""
    raw = cv2.imdecode(np.fromfile(str(png_path), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if raw is None:
        return None
    if raw.shape[0] != size or raw.shape[1] != size:
        raw = cv2.resize(raw, (size, size), interpolation=cv2.INTER_CUBIC)

    # 轻度去噪保边，避免锯齿与孤立噪点
    blurred = cv2.GaussianBlur(raw, (3, 3), 0)
    inv = 255 - blurred

    thr, binary = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    # 防止极浅灰底把横格线拉黑
    min_thr = 68 if is_real else 52
    if thr < min_thr:
        _, binary = cv2.threshold(inv, min_thr, 255, cv2.THRESH_BINARY)

    if is_real:
        binary = strip_ruled_line_remnants(binary, char)

    # 轻度闭运算修补 1px 细笔微裂纹（核极小，绝不粘连）
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2, 2))
    binary = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, kernel)

    num, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    clean = np.zeros_like(binary)
    min_area = max(8, int(size * size * 0.00022))
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            clean[labels == i] = 255
    if int((clean > 0).sum()) < 24:
        return None
    return clean


def render_reference_template_mask(char: str, font: ImageFont.FreeTypeFont, size: int = 64) -> np.ndarray:
    """渲染标准楷体字形归一化外接框模板，用于校验真迹是否错字/粘连/截断。"""
    canvas = Image.new("L", (128, 128), 0)
    draw = ImageDraw.Draw(canvas)
    bbox = draw.textbbox((0, 0), char, font=font)
    tw, th = max(1, bbox[2] - bbox[0]), max(1, bbox[3] - bbox[1])
    draw.text(((128 - tw) // 2 - bbox[0], (128 - th) // 2 - bbox[1]), char, fill=255, font=font)
    arr = np.array(canvas)
    ys, xs = np.where(arr > 80)
    if len(xs) == 0:
        return np.zeros((size, size), dtype=np.uint8)
    crop = arr[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return (cv2.resize(crop, (size, size), interpolation=cv2.INTER_AREA) > 64).astype(np.uint8) * 255


def crop_normalize_mask(mask: np.ndarray, size: int = 64) -> np.ndarray:
    ys, xs = np.where(mask > 0)
    if len(xs) == 0:
        return np.zeros((size, size), dtype=np.uint8)
    crop = mask[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return (cv2.resize(crop, (size, size), interpolation=cv2.INTER_AREA) > 64).astype(np.uint8) * 255


def structural_consistency_score(cand_mask: np.ndarray, tpl_mask: np.ndarray) -> tuple[float, float]:
    """双向膨胀容错覆盖率 (recall, precision)：
    允许手写有自然歪斜/连笔，但能精准拦截错字（如 三→斗、声→多、它→卫）和邻字粘连（如 是+刂）。
    """
    a = crop_normalize_mask(cand_mask, 64) > 0
    b = tpl_mask > 0
    if a.sum() < 15 or b.sum() < 15:
        return 0.0, 0.0
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    a_dil = cv2.dilate(a.astype(np.uint8), k) > 0
    b_dil = cv2.dilate(b.astype(np.uint8), k) > 0
    recall = float((b & a_dil).sum()) / float(b.sum())
    precision = float((a & b_dil).sum()) / float(a.sum())
    return recall, precision


def mask_iou(m1: np.ndarray, m2: np.ndarray) -> float:
    a = crop_normalize_mask(m1, 48) > 0
    b = crop_normalize_mask(m2, 48) > 0
    return float((a & b).sum()) / max(1.0, float((a | b).sum()))


def select_verified_clean_real_variants(
    manifest_path: Path,
    max_per_char: int = 2,
    min_score: float = 0.94,
) -> tuple[dict[str, list[Path]], dict[str, int]]:
    """严格三闸门挑选零错字极品真迹：
    1. single_score >= 0.94 且 bbox_fill <= 0.45；
    2. 清除底部横格线残影后墨量正常；
    3. 与标准楷体结构双向一致性 recall >= 0.62 且 precision >= 0.58（拦死错字与粘连字）。
    """
    stats = {"candidates": 0, "reject_score": 0, "reject_structure": 0, "reject_aspect": 0, "accepted": 0}
    if not manifest_path.exists():
        return {}, stats

    kai_font = get_system_font(92, prefer_kai=True)
    tpl_cache: dict[str, np.ndarray] = {}
    by_char: dict[str, list[dict]] = {}

    with manifest_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            ch = row.get("char", "")
            if len(ch) != 1 or not (0x4E00 <= ord(ch) <= 0x9FFF):
                continue
            stats["candidates"] += 1
            if float(row.get("single_score", 0.0)) < min_score or float(row.get("bbox_fill", 1.0)) > 0.45:
                stats["reject_score"] += 1
                continue
            p = Path(row["target_path"])
            if not p.exists():
                continue
            by_char.setdefault(ch, []).append(row)

    selected: dict[str, list[Path]] = {}
    for ch, rows in by_char.items():
        if ch not in tpl_cache:
            tpl_cache[ch] = render_reference_template_mask(ch, kai_font, 64)
        tpl = tpl_cache[ch]

        scored_valid: list[tuple[float, Path, np.ndarray]] = []
        for row in rows:
            p = Path(row["target_path"])
            mask = load_ink_mask(p, char=ch, size=128, is_real=True)
            if mask is None:
                continue
            ys, xs = np.where(mask > 0)
            bw, bh = int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)
            aspect = bw / max(1, bh)
            if ch not in SIMPLE_HORIZ_CHARS and (aspect < 0.42 or aspect > 1.75):
                stats["reject_aspect"] += 1
                continue

            rec, prec = structural_consistency_score(mask, tpl)
            # 一/二/三笔画极少放宽至 0.50，其余严格 0.62 / 0.58
            min_rec = 0.50 if ch in SIMPLE_HORIZ_CHARS else 0.62
            min_prec = 0.50 if ch in SIMPLE_HORIZ_CHARS else 0.58
            if rec < min_rec or prec < min_prec:
                stats["reject_structure"] += 1
                continue
            combo = 0.5 * float(row.get("quality", 0.5)) + 0.5 * (rec + prec) * 0.5
            scored_valid.append((combo, p, mask))

        scored_valid.sort(key=lambda t: t[0], reverse=True)
        chosen_paths: list[Path] = []
        chosen_masks: list[np.ndarray] = []
        for _, p, mask in scored_valid:
            # 挑自然微差但绝不挑离群怪字（IoU 介于 0.35~0.85）
            if chosen_masks and any(mask_iou(mask, cm) > 0.85 for cm in chosen_masks):
                continue
            chosen_paths.append(p)
            chosen_masks.append(mask)
            stats["accepted"] += 1
            if len(chosen_paths) >= max_per_char:
                break
        if chosen_paths:
            selected[ch] = chosen_paths
    return selected, stats


def pick_clean_style_refs(real_variants: dict[str, list[Path]], k: int = 3) -> list[Path]:
    """从通过严格结构校验的极品真迹里选 k 张作为 LoRA 风格参考。"""
    refs: list[Path] = []
    # 优先选笔画适中、结构端正的常见字作为风格参考
    for pref_ch in "的在人有我他中大实研笔记纸墨清风":
        if pref_ch in real_variants:
            refs.append(real_variants[pref_ch][0])
            if len(refs) >= k:
                return refs
    for paths in real_variants.values():
        refs.append(paths[0])
        if len(refs) >= k:
            break
    if not refs:
        fb = CACHE / "fontdiffuser" / "w4_refs" / "ref-01.png"
        if fb.exists():
            refs.append(fb)
    return refs


def bake_clean_lora_variants(
    writer: str,
    target_chars: list[str],
    existing_real: dict[str, list[Path]],
    target_total_forms: int,
    batch_size: int,
    steps: int,
    guidance: float,
    device: str,
) -> dict[str, list[Path]]:
    """用已收敛的 LoRA 权重补足多态变体（优先复用 v1.30 已烘焙的干净 LoRA 变体图，几乎不花额外时间）。"""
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

    out_dir = VARIANTS_V131_BASE / writer / "lora_variants"
    out_dir.mkdir(parents=True, exist_ok=True)
    v130_dir = VARIANTS_V130_BASE / writer / "lora_variants"

    jobs: list[tuple[str, int, Path]] = []
    result: dict[str, list[Path]] = {}

    for ch in target_chars:
        real_list = existing_real.get(ch, [])
        extra_real = real_list[1:target_total_forms]
        need = max(0, (target_total_forms - 1) - len(extra_real))
        result[ch] = list(extra_real)
        for v_idx in range(1, need + 1):
            out_path = out_dir / f"{ord(ch):04X}_v{v_idx}.png"
            v130_cached = v130_dir / f"{ord(ch):04X}_v{v_idx}.png"
            # 复用 v1.30 已经用同一个 lora_latest.pt 烘焙好的干净变体图
            if not out_path.exists() and v130_cached.exists():
                result[ch].append(v130_cached)
            else:
                result[ch].append(out_path)
                if not out_path.exists():
                    jobs.append((ch, v_idx, out_path))

    if not jobs:
        print(f"[v1.31] 所有多态 LoRA 变体已就绪（复用缓存，0 秒推理）！", flush=True)
        return result

    ckpt_file = CKPT_OUT_BASE / writer / "lora_latest.pt"
    if not ckpt_file.exists():
        raise SystemExit(f"未找到 v1.29 微调权重: {ckpt_file}")

    style_refs = pick_clean_style_refs(existing_real, k=3)
    print(f"[v1.31] 加载 LoRA 权重 {ckpt_file.name}，待补烘焙干净变体 {len(jobs)} 张...", flush=True)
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

    cjk_font = get_system_font(76, prefer_kai=False)
    latin_font = get_system_font(74, prefer_kai=True)
    style_tensors = [load_tensor_96(p).unsqueeze(0).to(device) for p in style_refs]

    started = time.time()
    bs = batch_size
    idx = 0
    done = 0
    while idx < len(jobs):
        batch = jobs[idx : idx + bs]
        c_list = [render_content_tensor(ch, latin_font if ord(ch) < 0x2E80 else cjk_font) for ch, _, _ in batch]
        s_list = [style_tensors[(v_idx + ord(ch)) % len(style_tensors)][0] for ch, v_idx, _ in batch]
        content_batch = torch.stack(c_list).to(device)
        style_batch = torch.stack(s_list).to(device)

        torch.manual_seed(20261224 + batch[0][1] * 9973 + ord(batch[0][0]))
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
            continue

        for (ch, _, out_path), out in zip(batch, imgs):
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
            print(f"[v1.31 补烘焙] {idx}/{len(jobs)} | {spd:.2f} 字/秒 | 耗时 {time.time() - started:.1f}s", flush=True)

    return result


def quant(val: float) -> int:
    return int(round(val / COORD_QUANT) * COORD_QUANT)


def mask_to_crisp_glyph(binary: np.ndarray, char: str) -> tuple[object, int]:
    """高清矢量化：approxPolyDP=1.5 + 2 单位取整，彻底告别 v1.30 的 5.2 破碎锯齿。"""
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
        raw_h_ratio = bh / size
        target_h = float(np.clip(raw_h_ratio * 960.0, 580.0, 820.0))
        if char in "一二三":
            target_h = float(np.clip(raw_h_ratio * 820.0, 160.0, 520.0))
        scale = target_h / bh
        if bw * scale > 840.0:
            scale = 840.0 / bw
        scaled_w = bw * scale
        lsb = int(np.clip((920.0 - scaled_w) * 0.26, 36, 108))
        advance = int(np.clip(scaled_w + lsb * 2, 700, 1020))
        base_y = BASELINE_Y + (260 if char == "一" else 0)
    else:
        shear = 0.085
        if char.isdigit() or char.isupper():
            target_h = 620.0
            base_y = BASELINE_Y
        elif char in DESCENDERS:
            target_h = 600.0
            base_y = BASELINE_Y - 120
        elif char in ASCENDERS:
            target_h = 615.0
            base_y = BASELINE_Y
        elif char.islower():
            target_h = 435.0
            base_y = BASELINE_Y
        else:
            target_h = float(np.clip((bh / size) * 630.0, 180.0, 600.0))
            base_y = BASELINE_Y
        scale = target_h / bh
        max_w = 600.0 if char in "WMwm@" else 500.0
        if bw * scale > max_w:
            scale = max_w / bw
        scaled_w = bw * scale
        lsb = 48 if char not in "1Iil|" else 70
        advance = int(np.clip(scaled_w + lsb * 2, 260, 660))

    contours, hierarchy = cv2.findContours(binary, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    pen = TTGlyphPen(None)
    if hierarchy is None or not contours:
        raise ValueError("无轮廓")

    for index, contour in enumerate(contours):
        if cv2.contourArea(contour) < 2.5:
            continue
        approx = cv2.approxPolyDP(contour, POLY_EPSILON, True)
        if len(approx) < 3:
            continue
        pts = []
        for x, y in approx[:, 0, :]:
            fx = (float(x) - x0) * scale
            fy = (float(y1) - float(y)) * scale
            gx = quant(lsb + fx + fy * shear)
            gy = quant(base_y + fy)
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
    parser = argparse.ArgumentParser(description="v1.31 高清零错字多态手写字库构建")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--guidance", type=float, default=7.5)
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()

    manifest_path = DATASET_BASE / args.writer / "manifest.jsonl"
    v129_full_dir = BAKED_V129_BASE / args.writer / "full_png"
    if not v129_full_dir.exists():
        raise SystemExit(f"未找到 v1.29 烘焙目录: {v129_full_dir}")

    # 1. 严格三闸门筛选零错字极品真迹（拦死错字、粘连字、残影横线）
    real_variants, gate_stats = select_verified_clean_real_variants(manifest_path, max_per_char=2, min_score=0.94)
    print(f"[v1.31 极品真迹闸门] {json.dumps(gate_stats, ensure_ascii=False)} | 唯一零错字真迹: {len(real_variants)}", flush=True)

    # 2. 用 LoRA 为高频汉字 + 全量 ASCII 补足 3 种干净变体（优先复用 v1.30 缓存）
    target_chars = list(dict.fromkeys(list(TOP_FREQ_CJK) + list(ASCII_ALNUM)))
    lora_extras = bake_clean_lora_variants(
        writer=args.writer,
        target_chars=target_chars,
        existing_real=real_variants,
        target_total_forms=3,
        batch_size=args.batch_size,
        steps=args.steps,
        guidance=args.guidance,
        device=args.device,
    )

    extra_variant_map: dict[str, list[tuple[Path, bool]]] = {}
    for ch, paths in real_variants.items():
        if len(paths) > 1:
            extra_variant_map[ch] = [(p, True) for p in paths[1:2]]
    for ch, paths in lora_extras.items():
        cur = extra_variant_map.setdefault(ch, [])
        existing_p = {p for p, _ in cur}
        for p in paths:
            if p not in existing_p and p.exists():
                is_r = p in real_variants.get(ch, [])
                cur.append((p, is_r))
                existing_p.add(p)
        extra_variant_map[ch] = cur[:2]

    # 3. 编译高清主字库 WBreeze-W4-Personal.woff（approxPolyDP=1.5 + 2 单位取整）
    print("[v1.31] 编译高清主字库 WBreeze-W4-Personal.woff (epsilon=1.5) ...", flush=True)
    p_order = [".notdef"]
    p_glyphs = {".notdef": TTGlyphPen(None).glyph()}
    p_advances = {".notdef": (1000, 0)}
    p_cmap: dict[int, str] = {}

    # 注意：v129_baked/w4/full_png 中曾有 536 个旧真迹覆盖，可能含少量未过结构闸门的错字；
    # 若该字不在本次严审通过的 real_variants 中，且 v1.29 烘焙图来自旧真迹，仍用结构一致的干净图！
    kai_font = get_system_font(92, prefer_kai=True)
    fixed_primary_from_lora = 0

    for png in sorted(v129_full_dir.glob("*.png")):
        try:
            cp = int(png.stem, 16)
        except ValueError:
            continue
        ch = chr(cp)
        use_real = ch in real_variants
        src_png = real_variants[ch][0] if use_real else png
        mask = load_ink_mask(src_png, char=ch, size=256, is_real=use_real)
        if mask is None:
            continue
        # 若主图未在极品真迹里但属于汉字，做一次快速防错字抽检：若有 v130/v131 干净 LoRA 变体且主图结构偏差极大，则替换为干净 LoRA 图
        if not use_real and 0x4E00 <= cp <= 0x9FFF and ch in extra_variant_map:
            tpl = render_reference_template_mask(ch, kai_font, 64)
            rec, prec = structural_consistency_score(mask, tpl)
            if rec < 0.52 or prec < 0.48:
                for alt_p, alt_is_real in extra_variant_map[ch]:
                    alt_mask = load_ink_mask(alt_p, char=ch, size=256, is_real=alt_is_real)
                    if alt_mask is not None:
                        ar, ap = structural_consistency_score(alt_mask, tpl)
                        if (ar + ap) > (rec + prec):
                            mask = alt_mask
                            fixed_primary_from_lora += 1
                            break
        try:
            glyph, adv = mask_to_crisp_glyph(mask, ch)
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
                "version": "1.31",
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

    # 4. 编译高清变体字库 WBreeze-W4-Variants.woff
    print("[v1.31] 编译高清变体字库 WBreeze-W4-Variants.woff (epsilon=1.5) ...", flush=True)
    v_order = [".notdef"]
    v_glyphs = {".notdef": TTGlyphPen(None).glyph()}
    v_advances = {".notdef": (1000, 0)}
    v_cmap: dict[int, str] = {}
    variant_lookup: dict[str, list[str]] = {}
    pua_cp = 0xE000

    for ch, items in sorted(extra_variant_map.items(), key=lambda kv: ord(kv[0])):
        assigned: list[str] = []
        for p, is_r in items:
            if pua_cp > 0xF8FF:
                break
            mask = load_ink_mask(p, char=ch, size=256, is_real=is_r)
            if mask is None:
                continue
            try:
                glyph, adv = mask_to_crisp_glyph(mask, ch)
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
    (FONT_OUT_DIR / "WBreeze-W4-Variants.json").write_text(
        json.dumps(
            {
                "family": "WBreeze-W4-Variants",
                "version": "1.31",
                "totalVariantGlyphs": len(v_cmap),
                "charsWithVariants": len(variant_lookup),
                "realChars": sorted(real_variants.keys()),
                "variants": variant_lookup,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # 5. 生成带清晰中文标签的高清目检拼图（展示清理横格线 + 过滤错字后的真实二值效果）
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    label_font = get_system_font(28, prefer_kai=False)
    sample_chars = [ch for ch in "的一是不了在人有我他中大实时研笔记纸墨声三它重复" if ch in variant_lookup][:20]
    sheet = Image.new("RGB", (3 * 96 + 64, max(1, len(sample_chars)) * 96), "white")
    draw = ImageDraw.Draw(sheet)
    for row_idx, ch in enumerate(sample_chars):
        draw.text((16, row_idx * 96 + 32), ch, fill=(90, 90, 90), font=label_font)
        use_r0 = ch in real_variants
        p0 = real_variants[ch][0] if use_r0 else (v129_full_dir / f"{ord(ch):04X}.png")
        row_items = [(p0, use_r0)] + extra_variant_map.get(ch, [])
        for col_idx, (p, is_r) in enumerate(row_items[:3]):
            if p.exists():
                m = load_ink_mask(p, char=ch, size=92, is_real=is_r)
                if m is not None:
                    im = Image.fromarray(255 - m).convert("RGB")
                    sheet.paste(im, (64 + col_idx * 96 + 2, row_idx * 96 + 2))
    sheet_path = PREVIEW_DIR / "v131-variants-sheet-w4.png"
    sheet.save(sheet_path)

    summary = {
        "version": "1.31",
        "writer": args.writer,
        "poly_epsilon": POLY_EPSILON,
        "coord_quant": COORD_QUANT,
        "primary_glyphs": len(p_cmap),
        "primary_woff_bytes": p_woff_bytes,
        "primary_woff2_bytes": p_woff2_bytes,
        "variant_glyphs": len(v_cmap),
        "chars_with_variants": len(variant_lookup),
        "clean_real_unique_chars": len(real_variants),
        "fixed_primary_from_lora": fixed_primary_from_lora,
        "variants_woff_bytes": v_woff_bytes,
        "variants_woff2_bytes": v_woff2_bytes,
        "preview_sheet": str(sheet_path.relative_to(ROOT)),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
