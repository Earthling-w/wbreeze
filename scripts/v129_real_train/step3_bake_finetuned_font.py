"""WBreeze v1.29 · Stage 3: 使用微调后的个人 LoRA 权重全量烘焙 3,755+ 汉字并安全融合真迹。

核心能力：
1. 加载 Stage 2 训练好的 lora_latest.pt（LoRA 权重直接合并进 UNet + 微调后的 StyleEncoder）；
2. 从 Stage 1 挑选该书写者最清晰、墨量最均衡的真实真迹参考图，批量（batch_size=8, float16）
   生成 GB2312 一级汉字全量 3,755 字 + ASCII + 常用标点，支持断点续跑；
3. 可选安全真迹融合（--merge-verified-real）：把经过 Stage 1 五重防坏字闸 + 单字 OCR 回环核验
   （score >= 0.90）的本人亲手写原字直接覆盖写入，常用字 100% 呈现本人真迹，生僻字由 LoRA 微调权重无缝补齐；
4. 完成后自动调用现有 scripts/corpus/buildPersonalFont.py 编译为 WBreeze-W4-Personal.woff / .woff2。

用法示例：
  python scripts/v129_real_train/step3_bake_finetuned_font.py --writer w4 --batch-size 8 --merge-verified-real
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from step2_finetune_fontdiffuser_lora import (  # noqa: E402
    CACHE,
    CKPT_OUT_BASE,
    DATASET_BASE,
    FONTDIFFUSER_DIR,
    PREVIEW_DIR,
    ROOT,
    _forward_model,
    inject_lora_into_module,
    load_fontdiffuser_components,
    load_tensor_96,
)


ASCII_AND_PUNCT = (
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    ".,;:!?()[]{}<>+-*/=%#@&\"'“”‘’《》，。、；：！？（）【】—…·"
)


def gb2312_level1() -> list[str]:
    chars: list[str] = []
    for high in range(0xB0, 0xD8):
        for low in range(0xA1, 0xFF):
            try:
                chars.append(bytes([high, low]).decode("gb2312"))
            except UnicodeDecodeError:
                continue
    return chars


def full_charset() -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for ch in gb2312_level1() + list(ASCII_AND_PUNCT):
        if ch not in seen:
            seen.add(ch)
            ordered.append(ch)
    return ordered


def render_content_tensor(char: str, font: ImageFont.FreeTypeFont) -> torch.Tensor:
    img = Image.new("RGB", (96, 96), "white")
    draw = ImageDraw.Draw(img)
    draw.text((48, 48), char, font=font, fill=(0, 0, 0), anchor="mm")
    arr = np.asarray(img, dtype=np.float32) / 127.5 - 1.0
    return torch.from_numpy(arr).permute(2, 0, 1)


def pick_best_real_ref(writer: str) -> Path:
    manifest = DATASET_BASE / writer / "manifest.jsonl"
    if manifest.exists():
        rows = [json.loads(line) for line in manifest.open("r", encoding="utf-8")]
        cjk_rows = [r for r in rows if len(r["char"]) == 1 and 0x4E00 <= ord(r["char"]) <= 0x9FFF]
        if cjk_rows:
            best = max(cjk_rows, key=lambda r: float(r.get("quality", 0.0)))
            return Path(best["target_path"])
    fallback = CACHE / "fontdiffuser" / "w4_refs" / "ref-01.png"
    if fallback.exists():
        return fallback
    raise SystemExit("找不到可用的风格参考图")


def main() -> None:
    parser = argparse.ArgumentParser(description="WBreeze v1.29 微调后全量 3,755 字烘焙与字库编译")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--guidance", type=float, default=7.5)
    parser.add_argument("--merge-verified-real", action="store_true", help="用高置信度单字回环核验真迹覆盖常用字")
    parser.add_argument("--min-merge-score", type=float, default=0.90)
    parser.add_argument("--device", default="cuda:0")
    parser.add_argument("--skip-compile", action="store_true")
    args = parser.parse_args()

    ckpt_file = CKPT_OUT_BASE / args.writer / "lora_latest.pt"
    if not ckpt_file.exists():
        raise SystemExit(f"未找到微调权重: {ckpt_file}，请先运行 step2_finetune_fontdiffuser_lora.py")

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

    from src import FontDiffuserDPMPipeline

    pipe = FontDiffuserDPMPipeline(
        model=type(
            "ModelWrap",
            (),
            {
                "unet": unet,
                "style_encoder": style_encoder,
                "content_encoder": content_encoder,
                # v1.29 补丁：上游 DPM 求解器以 (x_t, t, cond, **model_kwargs) 调用模型，
                # cond = [content_images, style_images]，kwargs 含 version / downsample 尺寸。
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
        guidance_scale=args.guidance,
    )

    # v1.29 补丁：上游 DPM 管线直接读 self.model.device，匿名 ModelWrap 未定义该属性。
    if not hasattr(pipe.model, "device"):
        pipe.model.device = torch.device(args.device)

    win_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    content_font = ImageFont.truetype(str(win_fonts / "simhei.ttf"), 76)
    style_ref = pick_best_real_ref(args.writer)
    style_tensor_1 = load_tensor_96(style_ref).unsqueeze(0).to(args.device)

    out_png_dir = CACHE / "v129_baked" / args.writer / "full_png"
    out_png_dir.mkdir(parents=True, exist_ok=True)

    chars = full_charset()
    pending = [ch for ch in chars if not (out_png_dir / f"{ord(ch):04X}.png").exists()]
    print(f"writer={args.writer} total={len(chars)} pending={len(pending)} style_ref={style_ref.name}", flush=True)

    started = time.time()
    bs = args.batch_size
    idx = 0
    done = 0
    while idx < len(pending):
        batch_chars = pending[idx : idx + bs]
        content_batch = torch.stack([render_content_tensor(ch, content_font) for ch in batch_chars]).to(args.device)
        style_batch = style_tensor_1.repeat(len(batch_chars), 1, 1, 1)
        try:
            with torch.inference_mode(), torch.amp.autocast("cuda", dtype=torch.float16):
                imgs = pipe.generate(
                    content_images=content_batch,
                    style_images=style_batch,
                    batch_size=len(batch_chars),
                    order=2,
                    num_inference_step=args.steps,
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

        for ch, out in zip(batch_chars, imgs):
            if not isinstance(out, Image.Image):
                arr = ((out.detach().float().cpu().clamp(-1, 1) + 1) * 127.5).to(torch.uint8).numpy()
                if arr.ndim == 3:
                    arr = arr[0] if arr.shape[0] in (1, 3) else arr[..., 0]
                out = Image.fromarray(arr).convert("L")
            else:
                out = out.convert("L")
            out.save(out_png_dir / f"{ord(ch):04X}.png")
            done += 1

        idx += len(batch_chars)
        if done % 80 == 0 or idx >= len(pending):
            speed = done / max(0.1, time.time() - started)
            print(f"[{idx}/{len(pending)}] speed={speed:.2f} chars/s elapsed={time.time()-started:.1f}s", flush=True)

    # 可选：安全融合高置信度单字回环核验真迹（仅覆盖 CJK 且通过五重闸门）
    merged_real = 0
    if args.merge_verified_real:
        manifest = DATASET_BASE / args.writer / "manifest.jsonl"
        if manifest.exists():
            best_by_char: dict[str, dict] = {}
            for line in manifest.open("r", encoding="utf-8"):
                row = json.loads(line)
                ch = row["char"]
                if len(ch) != 1 or not (0x4E00 <= ord(ch) <= 0x9FFF):
                    continue
                if float(row.get("single_score", 0.0)) < args.min_merge_score:
                    continue
                if float(row.get("bbox_fill", 1.0)) > 0.50:
                    continue
                if ch not in best_by_char or row["quality"] > best_by_char[ch]["quality"]:
                    best_by_char[ch] = row
            for ch, row in best_by_char.items():
                src = Path(row["target_path"])
                if src.exists():
                    shutil.copy2(src, out_png_dir / f"{ord(ch):04X}.png")
                    merged_real += 1
        print(f"已安全融合高置信度本人真迹单字: {merged_real} 个", flush=True)

    # 输出 100 字抽检拼图
    sample_chars = chars[:100]
    sheet = Image.new("RGB", (960, 960), "white")
    for i, ch in enumerate(sample_chars):
        p = out_png_dir / f"{ord(ch):04X}.png"
        if p.exists():
            sheet.paste(Image.open(p).convert("RGB").resize((96, 96)), ((i % 10) * 96, (i // 10) * 96))
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    sheet.save(PREVIEW_DIR / f"v129-baked-sample-{args.writer}.png")

    # 编译为个人字体 .woff2 / .woff
    if not args.skip_compile:
        out_font = ROOT / "src" / "assets" / "fonts" / (
            "WBreeze-W4-Personal.woff2" if args.writer == "w4" else f"WBreeze-{args.writer.upper()}-Real.woff2"
        )
        cmd = [
            sys.executable,
            str(ROOT / "scripts" / "corpus" / "buildPersonalFont.py"),
            "--input",
            str(out_png_dir),
            "--out",
            str(out_font),
        ]
        print("Running:", " ".join(cmd), flush=True)
        subprocess.run(cmd, check=True)

    summary = {
        "writer": args.writer,
        "baked_dir": str(out_png_dir),
        "generated_now": done,
        "merged_verified_real": merged_real,
        "elapsed_sec": round(time.time() - started, 1),
    }
    (CACHE / "v129_baked" / args.writer / "bake_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
