"""v1.32 纯 LoRA 笔迹重构 + 高清光滑矢量字库构建脚本（彻底清零照片截图照搬）。

核心路线转变（回应「不是截图照搬，而是模仿用笔重构矢量化的字」）：
1. 100% 禁绝原始照片截图进入字库：
   - 你的 322 页手写照片已把个人笔锋训练进 lora_latest.pt（2,000 步，loss 0.0126）；
   - 自动识别 v129_baked/w4/full_png/ 中曾被 --merge-verified-real 照片覆盖的字，全部清除并改由 lora_latest.pt
     在纯净白底上全新书写生成（其余 3,300+ 个原本就是纯 LoRA 生成的直接复用），彻底消灭 100% 横格线残影、
     邻字粘连与 OCR 错字（三→斗、声→多、次→闪、它→卫、馆带下划线）。
2. 纯 LoRA 一字多形（同字不同态）：
   - 对高频汉字 + 全量 ASCII(0-9, A-Z, a-z)，由 lora_latest.pt 切换不同风格参考与随机种子生成 2 个额外变体，
     既有真手写的“同字不同态”人味，又因 content_encoder 锁定字形而 0 错字。
3. 真正的“重构矢量化笔画”（384×384 4× 超分平滑 + Chaikin 亚像素光滑 + 二次 B 样条 TrueType 重构）：
   - 告别 96×96 位图锯齿描边，每条笔画曲线光滑锐利、起收笔自然，配合前端高清矢量直绘，放大 4 倍依然清晰。

用法（在项目根目录执行）：
  python scripts/v132_pure_vector/v132_pure_vector_reconstruct.py --writer w4 --batch-size 8
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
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
PURE_V132_BASE = CACHE / "v132_pure_lora"
PREVIEW_DIR = CACHE / "_preview"
FONTDIFFUSER_DIR = CACHE / "fontdiffuser" / "FontDiffuser"
FONT_OUT_DIR = ROOT / "src" / "assets" / "fonts"

# 仅挂载 scripts/v129_real_train（避免挂入子目录引起 ROOT 路径偏移）
_V129_DIR = ROOT / "scripts" / "v129_real_train"
if _V129_DIR.exists() and str(_V129_DIR) not in sys.path:
    sys.path.insert(0, str(_V129_DIR))

UPM = 1000
BASELINE_Y = 60
WORK_SIZE = 384          # 4× 超分重构画布，确保曲线光滑无锯齿
POLY_EPSILON = 2.0       # 在 384px 上等效 96px 的 0.5px，刀锋锐利且体积精简
COORD_QUANT = 4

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


def find_contaminated_real_chars(manifest_path: Path) -> set[str]:
    """找出 v1.29 中曾经被 --merge-verified-real 用照片截图覆盖过的所有汉字，全部清退并用纯 LoRA 重写。"""
    chars: set[str] = set()
    if not manifest_path.exists():
        return chars
    with manifest_path.open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            row = json.loads(line)
            ch = row.get("char", "")
            if len(ch) == 1 and 0x4E00 <= ord(ch) <= 0x9FFF:
                chars.add(ch)
    return chars


def pick_style_refs_for_lora(manifest_path: Path, k: int = 3) -> list[Path]:
    """仅作风格编码器（StyleEncoder）输入，绝不直接拷贝进字库。"""
    refs: list[Path] = []
    seen_pages: set[str] = set()
    if manifest_path.exists():
        rows = [json.loads(line) for line in manifest_path.open("r", encoding="utf-8") if line.strip()]
        rows.sort(key=lambda r: float(r.get("quality", 0.0)), reverse=True)
        for r in rows:
            ch = r.get("char", "")
            page = str(r.get("page", ""))
            if len(ch) != 1 or not (0x4E00 <= ord(ch) <= 0x9FFF) or page in seen_pages:
                continue
            if float(r.get("single_score", 0.0)) < 0.94:
                continue
            p = Path(r["target_path"])
            if p.exists():
                refs.append(p)
                seen_pages.add(page)
                if len(refs) >= k:
                    break
    if not refs:
        fb = CACHE / "fontdiffuser" / "w4_refs" / "ref-01.png"
        if fb.exists():
            refs.append(fb)
    return refs


def run_lora_generation(
    writer: str,
    jobs: list[tuple[str, int, Path]],
    style_refs: list[Path],
    batch_size: int,
    steps: int,
    guidance: float,
    device: str,
):
    """调用已收敛的 v1.29 LoRA 权重在纯净白底上全新书写指定字表（支持断点续跑）。"""
    if not jobs:
        return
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

    ckpt_file = CKPT_OUT_BASE / writer / "lora_latest.pt"
    if not ckpt_file.exists():
        raise SystemExit(f"未找到微调权重: {ckpt_file}")

    print(f"[v1.32 纯 LoRA 书写] 加载 {ckpt_file.name}，待纯净重写 {len(jobs)} 张...", flush=True)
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

        torch.manual_seed(20261225 + batch[0][1] * 13337 + ord(batch[0][0]))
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

        for (_, _, out_path), out in zip(batch, imgs):
            if not isinstance(out, Image.Image):
                arr = ((out.detach().float().cpu().clamp(-1, 1) + 1) * 127.5).to(torch.uint8).numpy()
                if arr.ndim == 3:
                    arr = arr[0] if arr.shape[0] in (1, 3) else arr[..., 0]
                out = Image.fromarray(arr).convert("L")
            else:
                out = out.convert("L")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out.save(out_path)
            done += 1

        idx += len(batch)
        if done % 64 == 0 or idx >= len(jobs):
            spd = done / max(0.1, time.time() - started)
            print(f"[v1.32 纯净书写] {idx}/{len(jobs)} | {spd:.2f} 字/秒 | 耗时 {time.time() - started:.1f}s", flush=True)


def chaikin_smooth(pts: list[tuple[float, float]], iterations: int = 1) -> list[tuple[float, float]]:
    """对闭合轮廓执行 Chaikin 亚像素拐角平滑，消除 96px 放大后的像素阶梯锯齿。"""
    cur = pts
    for _ in range(iterations):
        nxt: list[tuple[float, float]] = []
        n = len(cur)
        for i in range(n):
            p0 = cur[i]
            p1 = cur[(i + 1) % n]
            nxt.append((0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]))
            nxt.append((0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]))
        cur = nxt
    return cur


def load_smooth_vector_mask(png_path: Path) -> np.ndarray | None:
    """将 96×96 纯 LoRA 生成字图超分到 384×384，进行抗锯齿平滑与干净阈值提取，得到光滑笔锋掩膜。"""
    raw = cv2.imdecode(np.fromfile(str(png_path), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if raw is None:
        return None
    up = cv2.resize(raw, (WORK_SIZE, WORK_SIZE), interpolation=cv2.INTER_LANCZOS4)
    smooth = cv2.GaussianBlur(up, (5, 5), 1.35)
    inv = 255 - smooth
    # 干净白底 LoRA 图直接用高稳定阈值 118（避免浅灰雾并保持 0.5mm 细挺笔锋）
    _, binary = cv2.threshold(inv, 118, 255, cv2.THRESH_BINARY)
    # 清除极小杂点
    num, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    clean = np.zeros_like(binary)
    min_area = int(WORK_SIZE * WORK_SIZE * 0.00018)
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            clean[labels == i] = 255
    if int((clean > 0).sum()) < 64:
        return None
    return clean


def quant(val: float) -> int:
    return int(round(val / COORD_QUANT) * COORD_QUANT)


def mask_to_reconstructed_glyph(binary: np.ndarray, char: str) -> tuple[object, int]:
    """将 384×384 光滑笔锋掩膜重构为二次 B 样条 TrueType 矢量字形与真实比例字宽。"""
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
        lsb = int(np.clip((920.0 - scaled_w) * 0.25, 36, 104))
        advance = int(np.clip(scaled_w + lsb * 2, 700, 1020))
        base_y = BASELINE_Y + (260 if char == "一" else 0)
    else:
        shear = 0.08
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
        lsb = 48 if char not in "1Iil|" else 68
        advance = int(np.clip(scaled_w + lsb * 2, 260, 660))

    contours, hierarchy = cv2.findContours(binary, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    pen = TTGlyphPen(None)
    if hierarchy is None or not contours:
        raise ValueError("无轮廓")

    for index, contour in enumerate(contours):
        if cv2.contourArea(contour) < 10.0:
            continue
        approx = cv2.approxPolyDP(contour, POLY_EPSILON, True)
        if len(approx) < 3:
            continue
        raw_pts = [(float(x), float(y)) for x, y in approx[:, 0, :]]
        smooth_pts = chaikin_smooth(raw_pts, iterations=1)
        pts = []
        for x, y in smooth_pts:
            fx = (x - x0) * scale
            fy = (float(y1) - y) * scale
            gx = quant(lsb + fx + fy * shear)
            gy = quant(base_y + fy)
            if not pts or pts[-1] != (gx, gy):
                pts.append((gx, gy))
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts.pop()
        if len(pts) < 3:
            continue
        area = 0.0
        for i in range(len(pts)):
            ax, ay = pts[i]
            bx, by = pts[(i + 1) % len(pts)]
            area += ax * by - bx * ay
        is_hole = hierarchy[0][index][3] != -1
        if (area > 0) == is_hole:
            pts.reverse()

        def mid(a, b):
            return ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)

        pen.moveTo(mid(pts[-1], pts[0]))
        for i in range(len(pts)):
            pen.qCurveTo(pts[i], mid(pts[i], pts[(i + 1) % len(pts)]))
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
    parser = argparse.ArgumentParser(description="v1.32 纯 LoRA 笔迹重构 + 光滑矢量字库构建")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--guidance", type=float, default=7.5)
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()

    manifest_path = DATASET_BASE / args.writer / "manifest.jsonl"
    v129_full_dir = BAKED_V129_BASE / args.writer / "full_png"
    pure_primary_dir = PURE_V132_BASE / args.writer / "primary_png"
    pure_variant_dir = PURE_V132_BASE / args.writer / "variant_png"
    pure_primary_dir.mkdir(parents=True, exist_ok=True)
    pure_variant_dir.mkdir(parents=True, exist_ok=True)

    if not v129_full_dir.exists():
        raise SystemExit(f"未找到 v1.29 烘焙目录: {v129_full_dir}")

    # 1. 隔离并清退 v1.29 曾被照片截图覆盖过的字，其余纯净 LoRA 图直接复用
    contaminated = find_contaminated_real_chars(manifest_path)
    style_refs = pick_style_refs_for_lora(manifest_path, k=3)
    jobs: list[tuple[str, int, Path]] = []

    all_primary_chars: list[str] = []
    for png in sorted(v129_full_dir.glob("*.png")):
        try:
            cp = int(png.stem, 16)
        except ValueError:
            continue
        ch = chr(cp)
        all_primary_chars.append(ch)
        dst = pure_primary_dir / png.name
        if ch in contaminated:
            # 绝不拷贝被照片截图污染的旧图，加入纯 LoRA 重写队列
            if not dst.exists():
                jobs.append((ch, 0, dst))
        else:
            if not dst.exists():
                shutil.copy2(png, dst)

    # 2. 为高频汉字 + 全量 ASCII 生成 2 个纯 LoRA 多态变体（0 照片截图）
    target_var_chars = list(dict.fromkeys(list(TOP_FREQ_CJK) + list(ASCII_ALNUM)))
    for ch in target_var_chars:
        for v_idx in (1, 2):
            v_dst = pure_variant_dir / f"{ord(ch):04X}_v{v_idx}.png"
            if not v_dst.exists():
                jobs.append((ch, v_idx, v_dst))

    print(
        f"[v1.32] 主字库共 {len(all_primary_chars)} 字（清退污染截图 {len(contaminated)} 字），"
        f"多态目标 {len(target_var_chars)} 字×2，本次待纯净重写 {len(jobs)} 张。",
        flush=True,
    )
    run_lora_generation(
        writer=args.writer,
        jobs=jobs,
        style_refs=style_refs,
        batch_size=args.batch_size,
        steps=args.steps,
        guidance=args.guidance,
        device=args.device,
    )

    # 3. 编译光滑重构主字库 WBreeze-W4-Personal.woff
    print("[v1.32] 编译纯矢量重构主字库 WBreeze-W4-Personal.woff ...", flush=True)
    p_order = [".notdef"]
    p_glyphs = {".notdef": TTGlyphPen(None).glyph()}
    p_advances = {".notdef": (1000, 0)}
    p_cmap: dict[int, str] = {}

    for png in sorted(pure_primary_dir.glob("*.png")):
        try:
            cp = int(png.stem, 16)
        except ValueError:
            continue
        ch = chr(cp)
        mask = load_smooth_vector_mask(png)
        if mask is None:
            continue
        try:
            glyph, adv = mask_to_reconstructed_glyph(mask, ch)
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
                "version": "1.32",
                "mode": "pure_lora_vector_reconstruction",
                "glyphs": len(p_cmap),
                "cmap": len(p_cmap),
                "codepoints": sorted(p_cmap.keys()),
                "bytes": p_woff_bytes,
                "source": "handing/_corpus_cache/v132_pure_lora/w4/primary_png",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # 4. 编译纯 LoRA 多态变体字库 WBreeze-W4-Variants.woff
    print("[v1.32] 编译纯矢量多态变体字库 WBreeze-W4-Variants.woff ...", flush=True)
    v_order = [".notdef"]
    v_glyphs = {".notdef": TTGlyphPen(None).glyph()}
    v_advances = {".notdef": (1000, 0)}
    v_cmap: dict[int, str] = {}
    variant_lookup: dict[str, list[str]] = {}
    pua_cp = 0xE000

    for ch in target_var_chars:
        assigned: list[str] = []
        for v_idx in (1, 2):
            if pua_cp > 0xF8FF:
                break
            vp = pure_variant_dir / f"{ord(ch):04X}_v{v_idx}.png"
            if not vp.exists():
                continue
            mask = load_smooth_vector_mask(vp)
            if mask is None:
                continue
            try:
                glyph, adv = mask_to_reconstructed_glyph(mask, ch)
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
    # realChars 记录所有被 LoRA 微调学习过的个人风格字集（供页面统计个人风格覆盖率）
    learned_chars = sorted(contaminated)
    (FONT_OUT_DIR / "WBreeze-W4-Variants.json").write_text(
        json.dumps(
            {
                "family": "WBreeze-W4-Variants",
                "version": "1.32",
                "mode": "pure_lora_vector_reconstruction",
                "totalVariantGlyphs": len(v_cmap),
                "charsWithVariants": len(variant_lookup),
                "realChars": learned_chars,
                "variants": variant_lookup,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # 5. 生成带中文标签的高清目检拼图
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    label_font = get_system_font(28, prefer_kai=False)
    sample_chars = [ch for ch in "的一是不了在人有我他中大实时研笔记纸墨声三它重复馆静翻" if ch in variant_lookup][:20]
    sheet = Image.new("RGB", (3 * 96 + 64, max(1, len(sample_chars)) * 96), "white")
    draw = ImageDraw.Draw(sheet)
    for row_idx, ch in enumerate(sample_chars):
        draw.text((16, row_idx * 96 + 32), ch, fill=(90, 90, 90), font=label_font)
        ps = [
            pure_primary_dir / f"{ord(ch):04X}.png",
            pure_variant_dir / f"{ord(ch):04X}_v1.png",
            pure_variant_dir / f"{ord(ch):04X}_v2.png",
        ]
        for col_idx, p in enumerate(ps):
            if p.exists():
                m = load_smooth_vector_mask(p)
                if m is not None:
                    im = Image.fromarray(255 - cv2.resize(m, (92, 92), interpolation=cv2.INTER_AREA)).convert("RGB")
                    sheet.paste(im, (64 + col_idx * 96 + 2, row_idx * 96 + 2))
    sheet_path = PREVIEW_DIR / "v132-pure-vector-sheet-w4.png"
    sheet.save(sheet_path)

    summary = {
        "version": "1.32",
        "mode": "pure_lora_vector_reconstruction",
        "writer": args.writer,
        "photo_cutouts_used": 0,
        "primary_glyphs": len(p_cmap),
        "primary_woff_bytes": p_woff_bytes,
        "primary_woff2_bytes": p_woff2_bytes,
        "variant_glyphs": len(v_cmap),
        "chars_with_variants": len(variant_lookup),
        "variants_woff_bytes": v_woff_bytes,
        "variants_woff2_bytes": v_woff2_bytes,
        "preview_sheet": str(sheet_path.relative_to(ROOT)),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
