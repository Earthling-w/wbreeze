"""v2.0 Step 3：纯净重烘全字库（中文 + 真实学到的英数）+ 彻底去线光滑矢量重构编译。

产出：
- src/assets/fonts/WBreeze-W4-Personal.woff / .woff2（3,755 汉字 + 全量 ASCII/常用标点）
- src/assets/fonts/WBreeze-W4-Personal.meta.json
- handing/_corpus_cache/_preview/v20-audit-cjk.png & v20-audit-latin.png（自动化肉眼检验拼图）
- 自动执行「残余横格线零容忍审计」，统计有残横字数（目标 = 0）。

用法（在项目根目录执行）：
  python scripts/v20_clean_retrain/step3_bake_and_vector_reconstruct.py --writer w4 --batch-size 8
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
import torch
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw, ImageFont

_HERE = Path(__file__).resolve()
ROOT = _HERE.parents[2] if (_HERE.parents[2] / "package.json").exists() else _HERE.parents[1]
CACHE = ROOT / "handing" / "_corpus_cache"
DATASET_BASE = CACHE / "v20_clean_dataset"
CKPT_OUT_BASE = CACHE / "v20_clean_ckpt"
BAKED_V20_BASE = CACHE / "v20_clean_baked"
PREVIEW_DIR = CACHE / "_preview"
FONTDIFFUSER_DIR = CACHE / "fontdiffuser" / "FontDiffuser"
FONT_OUT_DIR = ROOT / "src" / "assets" / "fonts"

_V129_DIR = ROOT / "scripts" / "v129_real_train"
if _V129_DIR.exists() and str(_V129_DIR) not in sys.path:
    sys.path.insert(0, str(_V129_DIR))

from step2_finetune_fontdiffuser_lora import (  # noqa: E402
    _forward_model,
    inject_lora_into_module,
    load_fontdiffuser_components,
    load_tensor_96,
)
from step3_bake_finetuned_font import full_charset, render_content_tensor  # noqa: E402

UPM = 1000
BASELINE_Y = 60
WORK_SIZE = 384
POLY_EPSILON = 2.0
COORD_QUANT = 4
DESCENDERS = set("gjpqy")
ASCENDERS = set("bdfhklt")
SIMPLE_HORIZ = set("一二三工王土正且立止上下亚五干平旦_-=")


def get_font(names: list[str], size: int) -> ImageFont.FreeTypeFont:
    win = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    for n in names:
        p = win / n
        if p.exists():
            return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


def pick_refs_by_kind(manifest_path: Path) -> tuple[Path, Path]:
    cjk_ref, lat_ref = None, None
    if manifest_path.exists():
        rows = [json.loads(line) for line in manifest_path.open("r", encoding="utf-8") if line.strip()]
        rows.sort(key=lambda r: float(r.get("quality", 0.0)), reverse=True)
        for r in rows:
            p = Path(r["target_path"])
            if not p.exists():
                continue
            if r["kind"] == "cjk" and cjk_ref is None:
                cjk_ref = p
            elif r["kind"] in ("latin", "digit") and lat_ref is None:
                lat_ref = p
            if cjk_ref and lat_ref:
                break
    fallback = CACHE / "fontdiffuser" / "w4_refs" / "ref-01.png"
    return (cjk_ref or fallback), (lat_ref or cjk_ref or fallback)


def chaikin_smooth(pts: list[tuple[float, float]], iters: int = 1) -> list[tuple[float, float]]:
    cur = pts
    for _ in range(iters):
        nxt: list[tuple[float, float]] = []
        n = len(cur)
        for i in range(n):
            p0, p1 = cur[i], cur[(i + 1) % n]
            nxt.append((0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]))
            nxt.append((0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]))
        cur = nxt
    return cur


def count_horizontal_line_residue(binary: np.ndarray, ch: str) -> bool:
    if ch in SIMPLE_HORIZ:
        return False
    h, w = binary.shape
    num, _, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    for i in range(1, num):
        x, y, cw, ch_b, _ = stats[i]
        if (y >= int(h * 0.80) or y + ch_b <= int(h * 0.18)) and ch_b <= int(h * 0.06) and cw >= int(w * 0.36):
            return True
    return False


def png_to_clean_vector_mask(png_path: Path, ch: str) -> np.ndarray | None:
    raw = cv2.imdecode(np.fromfile(str(png_path), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if raw is None:
        return None
    up = cv2.resize(raw, (WORK_SIZE, WORK_SIZE), interpolation=cv2.INTER_LANCZOS4)
    smooth = cv2.GaussianBlur(up, (5, 5), 1.3)
    inv = 255 - smooth
    _, binary = cv2.threshold(inv, 122, 255, cv2.THRESH_BINARY)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    clean = np.zeros_like(binary)
    min_area = int(WORK_SIZE * WORK_SIZE * 0.00022)
    for i in range(1, num):
        x, y, cw, ch_b, area = stats[i]
        if area < min_area:
            continue
        # 最终防线：再剥掉任何贴底/贴顶的极细横线碎片
        if ch not in SIMPLE_HORIZ and (y >= int(WORK_SIZE * 0.82) or y + ch_b <= int(WORK_SIZE * 0.16)):
            if ch_b <= int(WORK_SIZE * 0.055) and cw >= int(WORK_SIZE * 0.34):
                continue
        clean[labels == i] = 255
    if int((clean > 0).sum()) < 64:
        return None
    return clean


def mask_to_glyph(binary: np.ndarray, ch: str) -> tuple[object, int]:
    ys, xs = np.where(binary > 0)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bw, bh = max(1, x1 - x0 + 1), max(1, y1 - y0 + 1)
    size = binary.shape[0]
    is_cjk = ord(ch) >= 0x2E80

    if is_cjk:
        target_h = float(np.clip((bh / size) * 960.0, 580.0, 820.0))
        if ch in "一二三":
            target_h = float(np.clip((bh / size) * 820.0, 160.0, 520.0))
        scale = min(target_h / bh, 840.0 / bw)
        lsb = int(np.clip((920.0 - bw * scale) * 0.25, 36, 104))
        adv = int(np.clip(bw * scale + lsb * 2, 700, 1020))
        base_y = BASELINE_Y + (260 if ch == "一" else 0)
    else:
        if ch.isdigit() or ch.isupper():
            target_h, base_y = 620.0, BASELINE_Y
        elif ch in DESCENDERS:
            target_h, base_y = 600.0, BASELINE_Y - 120
        elif ch in ASCENDERS:
            target_h, base_y = 615.0, BASELINE_Y
        elif ch.islower():
            target_h, base_y = 435.0, BASELINE_Y
        else:
            target_h, base_y = float(np.clip((bh / size) * 620.0, 180.0, 600.0)), BASELINE_Y
        scale = min(target_h / bh, (600.0 if ch in "WMwm@" else 500.0) / bw)
        lsb = 48 if ch not in "1Iil|" else 68
        adv = int(np.clip(bw * scale + lsb * 2, 260, 660))

    contours, hierarchy = cv2.findContours(binary, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    pen = TTGlyphPen(None)
    if hierarchy is None:
        raise ValueError("无轮廓")
    for idx, c in enumerate(contours):
        if cv2.contourArea(c) < 10.0:
            continue
        approx = cv2.approxPolyDP(c, POLY_EPSILON, True)
        if len(approx) < 3:
            continue
        sm = chaikin_smooth([(float(x), float(y)) for x, y in approx[:, 0, :]], iters=1)
        pts = []
        for x, y in sm:
            gx = int(round((lsb + (x - x0) * scale) / COORD_QUANT) * COORD_QUANT)
            gy = int(round((base_y + (float(y1) - y) * scale) / COORD_QUANT) * COORD_QUANT)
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


def main():
    parser = argparse.ArgumentParser(description="v2.0 纯净重烘与矢量重构")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--guidance", type=float, default=7.5)
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()

    ckpt_file = CKPT_OUT_BASE / args.writer / "lora_latest.pt"
    if not ckpt_file.exists():
        raise SystemExit(f"未找到 v2.0 纯净联合权重: {ckpt_file}，请先运行 step2。")

    out_png_dir = BAKED_V20_BASE / args.writer / "full_png"
    out_png_dir.mkdir(parents=True, exist_ok=True)
    chars = full_charset()
    pending = [ch for ch in chars if not (out_png_dir / f"{ord(ch):04X}.png").exists()]

    if pending:
        fd_args, unet, style_encoder, content_encoder, noise_scheduler = load_fontdiffuser_components(
            FONTDIFFUSER_DIR / "ckpt", args.device
        )
        payload = torch.load(ckpt_file, map_location="cpu", weights_only=False)
        inject_lora_into_module(unet, rank=int(payload["rank"]), alpha=float(payload["alpha"]))
        unet.load_state_dict(payload["lora_state"], strict=False)
        style_encoder.load_state_dict(payload["style_encoder"], strict=True)
        unet.to(args.device).eval()
        style_encoder.to(args.device).eval()
        content_encoder.to(args.device).eval()

        if str(FONTDIFFUSER_DIR) not in sys.path:
            sys.path.insert(0, str(FONTDIFFUSER_DIR))
        from src import FontDiffuserDPMPipeline

        pipe = FontDiffuserDPMPipeline(
            model=type(
                "ModelWrap",
                (),
                {
                    "unet": unet,
                    "style_encoder": style_encoder,
                    "content_encoder": content_encoder,
                    "__call__": lambda self, x_t, t, cond=None, **kw: _forward_model(
                        unet, style_encoder, content_encoder, x_t, t, cond[1], cond[0],
                        kw.get("content_encoder_downsample_size", 2),
                    ),
                },
            )(),
            ddpm_train_scheduler=noise_scheduler,
            model_type="noise",
            guidance_type="classifier-free",
            guidance_scale=args.guidance,
        )
        if not hasattr(pipe.model, "device"):
            pipe.model.device = torch.device(args.device)

        cjk_ref, lat_ref = pick_refs_by_kind(DATASET_BASE / args.writer / "manifest_v2.jsonl")
        cjk_st = load_tensor_96(cjk_ref).unsqueeze(0).to(args.device)
        lat_st = load_tensor_96(lat_ref).unsqueeze(0).to(args.device)
        cjk_font = get_font(["simhei.ttf", "msyh.ttc"], 76)
        lat_font = get_font(["simkai.ttf", "simhei.ttf"], 72)

        started = time.time()
        bs = args.batch_size
        idx = 0
        done = 0
        while idx < len(pending):
            batch_ch = pending[idx : idx + bs]
            c_t = torch.stack([render_content_tensor(ch, lat_font if ord(ch) < 0x2E80 else cjk_font) for ch in batch_ch]).to(args.device)
            s_t = torch.stack([(lat_st[0] if ord(ch) < 0x2E80 else cjk_st[0]) for ch in batch_ch]).to(args.device)
            try:
                with torch.inference_mode(), torch.amp.autocast("cuda", dtype=torch.float16):
                    imgs = pipe.generate(
                        content_images=c_t, style_images=s_t, batch_size=len(batch_ch), order=2,
                        num_inference_step=args.steps,
                        content_encoder_downsample_size=fd_args.content_encoder_downsample_size,
                        t_start=None, t_end=None, dm_size=fd_args.content_image_size,
                        algorithm_type="dpmsolver++", skip_type="time_uniform", method="multistep",
                        correcting_x0_fn=None,
                    )
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                bs = max(1, bs // 2)
                continue
            for ch, out in zip(batch_ch, imgs):
                if not isinstance(out, Image.Image):
                    arr = ((out.detach().float().cpu().clamp(-1, 1) + 1) * 127.5).to(torch.uint8).numpy()
                    arr = arr[0] if (arr.ndim == 3 and arr.shape[0] in (1, 3)) else (arr[..., 0] if arr.ndim == 3 else arr)
                    out = Image.fromarray(arr).convert("L")
                else:
                    out = out.convert("L")
                out.save(out_png_dir / f"{ord(ch):04X}.png")
                done += 1
            idx += len(batch_ch)
            if done % 80 == 0 or idx >= len(pending):
                print(f"[v2.0 烘焙] {idx}/{len(pending)} | {done / max(0.1, time.time() - started):.2f} 字/秒", flush=True)

    # 编译光滑重构矢量字库 + 统计残余横格线字数
    order = [".notdef"]
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    advances = {".notdef": (1000, 0)}
    cmap: dict[int, str] = {}
    residual_flagged = 0

    for png in sorted(out_png_dir.glob("*.png")):
        try:
            cp = int(png.stem, 16)
        except ValueError:
            continue
        ch = chr(cp)
        mask = png_to_clean_vector_mask(png, ch)
        if mask is None:
            continue
        if count_horizontal_line_residue(mask, ch):
            residual_flagged += 1
        try:
            g, adv = mask_to_glyph(mask, ch)
        except Exception:
            continue
        gn = f"uni{cp:04X}"
        order.append(gn)
        glyphs[gn] = g
        advances[gn] = (adv, 0)
        cmap[cp] = gn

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

    # 生成中英数矢量验收拼图
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    for label, sample_str, fname in [
        ("v2.0 中文重构验收", "清晨的图书馆安静得能听见翻页声他正在整理三十年田野笔记", "v20-audit-cjk.png"),
        ("v2.0 英数重构验收", "WBreezeV201234567890abcdefgDPI%", "v20-audit-latin.png"),
    ]:
        sh = Image.new("RGB", (len(sample_str) * 72, 92), "white")
        dr = ImageDraw.Draw(sh)
        lf = get_font(["simhei.ttf"], 14)
        for i, ch in enumerate(sample_str):
            p = out_png_dir / f"{ord(ch):04X}.png"
            if p.exists():
                m = png_to_clean_vector_mask(p, ch)
                if m is not None:
                    sh.paste(Image.fromarray(255 - cv2.resize(m, (68, 68), interpolation=cv2.INTER_AREA)).convert("RGB"), (i * 72 + 2, 2))
            dr.text((i * 72 + 28, 73), ch, fill=(80, 80, 80), font=lf)
        sh.save(PREVIEW_DIR / fname)

    print(json.dumps({
        "version": "2.0",
        "glyphs": len(cmap),
        "residual_horizontal_line_glyphs": residual_flagged,
        "woff_bytes": out_woff.stat().st_size,
        "woff2_bytes": out_woff.with_suffix(".woff2").stat().st_size,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
