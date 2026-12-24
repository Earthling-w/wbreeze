"""v2.0 Step 2：从零干净重训 FontDiffuser LoRA（中文 + 真实手写英文/数字联合微调）。

绝对不加载旧的 v129_ckpt/w4/lora_latest.pt（已被横格线污染且 0 英数样本）！
直接从官方预训练干净权重出发，使用 v20_clean_dataset 中零横线的【中文 + 真实英文 + 真实数字】
进行均衡过采样微调（让英文和数字获得充足梯度权重，真正学会本人怎么写英数）。

用法（在项目根目录执行）：
  python scripts/v20_clean_retrain/step2_retrain_clean_lora_cjk_latin.py --writer w4 --steps 2400
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image
from torch.utils.data import DataLoader, Dataset, WeightedRandomSampler

_HERE = Path(__file__).resolve()
ROOT = _HERE.parents[2] if (_HERE.parents[2] / "package.json").exists() else _HERE.parents[1]
CACHE = ROOT / "handing" / "_corpus_cache"
DATASET_BASE = CACHE / "v20_clean_dataset"
CKPT_OUT_BASE = CACHE / "v20_clean_ckpt"
FONTDIFFUSER_DIR = CACHE / "fontdiffuser" / "FontDiffuser"

# 复用已验证通过的 FontDiffuser 加载器与 LoRALinear
_V129_DIR = ROOT / "scripts" / "v129_real_train"
if _V129_DIR.exists() and str(_V129_DIR) not in sys.path:
    sys.path.insert(0, str(_V129_DIR))

from step2_finetune_fontdiffuser_lora import (  # noqa: E402
    _forward_model,
    inject_lora_into_module,
    load_fontdiffuser_components,
    load_tensor_96,
)


class CleanBilingualDataset(Dataset):
    def __init__(self, rows: list[dict]):
        self.rows = rows
        self.by_kind: dict[str, list[Path]] = {"cjk": [], "latin": [], "digit": []}
        for r in rows:
            p = Path(r["target_path"])
            if p.exists():
                self.by_kind.setdefault(r["kind"], []).append(p)
        self.all_targets = [Path(r["target_path"]) for r in rows if Path(r["target_path"]).exists()]

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, idx: int):
        r = self.rows[idx]
        content = load_tensor_96(Path(r["content_path"]))
        target = load_tensor_96(Path(r["target_path"]))
        # 风格参考优先从同类别（英数对英数，中文对中文）随机抽样，强化同类笔锋学习
        pool = self.by_kind.get(r["kind"]) or self.all_targets
        style_p = random.choice(pool)
        style = load_tensor_96(style_p)
        return content, style, target


def main():
    parser = argparse.ArgumentParser(description="v2.0 干净中英数联合 LoRA 微调")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--steps", type=int, default=2400)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--lr", type=float, default=1.5e-4)
    parser.add_argument("--style-lr", type=float, default=2.0e-5)
    parser.add_argument("--rank", type=int, default=16)
    parser.add_argument("--alpha", type=float, default=32.0)
    parser.add_argument("--latin-oversample", type=float, default=4.0, help="英文/数字相对中文的采样权重")
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()

    manifest = DATASET_BASE / args.writer / "manifest_v2.jsonl"
    if not manifest.exists():
        raise SystemExit(f"未找到纯净训练集: {manifest}，请先执行 step1_clean_deline_and_harvest_all.py")

    rows = [json.loads(line) for line in manifest.open("r", encoding="utf-8") if line.strip()]
    n_cjk = sum(1 for r in rows if r["kind"] == "cjk")
    n_lat = sum(1 for r in rows if r["kind"] == "latin")
    n_dig = sum(1 for r in rows if r["kind"] == "digit")
    print(f"[v2.0 Step2] 载入纯净样本 {len(rows)} 条（中文={n_cjk}, 英文={n_lat}, 数字={n_dig}）", flush=True)

    # 联合均衡采样器：让英文/数字拥有足够曝光度
    weights = [
        args.latin_oversample if r["kind"] in ("latin", "digit") else 1.0
        for r in rows
    ]
    sampler = WeightedRandomSampler(weights, num_samples=len(rows) * 4, replacement=True)
    ds = CleanBilingualDataset(rows)
    dl = DataLoader(ds, batch_size=args.batch_size, sampler=sampler, num_workers=0, drop_last=True)

    # 关键：从干净官方预训练 ckpt 起步，绝不加载被污染的 v129_ckpt！
    fd_args, unet, style_encoder, content_encoder, noise_scheduler = load_fontdiffuser_components(
        FONTDIFFUSER_DIR / "ckpt", args.device
    )
    content_encoder.requires_grad_(False).eval()
    style_encoder.requires_grad_(True).train()
    unet.requires_grad_(False)
    injected = inject_lora_into_module(unet, rank=args.rank, alpha=args.alpha)
    unet.to(args.device).train()
    style_encoder.to(args.device)
    content_encoder.to(args.device)
    print(f"[v2.0 Step2] 干净底座已注入 LoRA 层={injected} (rank={args.rank}, alpha={args.alpha})", flush=True)

    lora_params = [p for p in unet.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(
        [
            {"params": lora_params, "lr": args.lr},
            {"params": list(style_encoder.parameters()), "lr": args.style_lr},
        ],
        weight_decay=1e-2,
    )
    scaler = torch.amp.GradScaler("cuda")
    out_dir = CKPT_OUT_BASE / args.writer
    out_dir.mkdir(parents=True, exist_ok=True)

    started = time.time()
    step = 0
    recent: list[float] = []
    it = iter(dl)
    while step < args.steps:
        try:
            content, style, target = next(it)
        except StopIteration:
            it = iter(dl)
            content, style, target = next(it)
        content = content.to(args.device)
        style = style.to(args.device)
        target = target.to(args.device)

        noise = torch.randn_like(target)
        timesteps = torch.randint(
            0, noise_scheduler.config.num_train_timesteps, (target.shape[0],), device=args.device
        ).long()
        noisy = noise_scheduler.add_noise(target, noise, timesteps)

        optimizer.zero_grad(set_to_none=True)
        with torch.amp.autocast("cuda", dtype=torch.float16):
            pred = _forward_model(
                unet,
                style_encoder,
                content_encoder,
                noisy,
                timesteps,
                style,
                content,
                fd_args.content_encoder_downsample_size,
            )
            loss = F.mse_loss(pred, noise)
        scaler.scale(loss).backward()
        scaler.unscale_(optimizer)
        nn.utils.clip_grad_norm_(lora_params + list(style_encoder.parameters()), 1.0)
        scaler.step(optimizer)
        scaler.update()

        step += 1
        lv = float(loss.detach().item())
        recent.append(lv)
        if len(recent) > 50:
            recent.pop(0)

        if step % 100 == 0 or step == 1 or step == args.steps:
            avg50 = sum(recent) / len(recent)
            print(
                f"  step {step:4d}/{args.steps} | loss={lv:.4f} | avg50={avg50:.4f} | elapsed={time.time()-started:.1f}s",
                flush=True,
            )

        if step % 600 == 0 or step == args.steps:
            payload = {
                "version": "2.0",
                "writer": args.writer,
                "step": step,
                "rank": args.rank,
                "alpha": args.alpha,
                "loss_avg50": sum(recent) / max(1, len(recent)),
                "lora_state": {k: v.cpu() for k, v in unet.state_dict().items() if "lora_" in k},
                "style_encoder": {k: v.cpu() for k, v in style_encoder.state_dict().items()},
                "dataset_counts": {"cjk": n_cjk, "latin": n_lat, "digit": n_dig},
            }
            torch.save(payload, out_dir / f"lora_step_{step}.pt")
            torch.save(payload, out_dir / "lora_latest.pt")

    print(f"[v2.0 Step2] 完成！已保存纯净联合权重至 {out_dir / 'lora_latest.pt'}", flush=True)


if __name__ == "__main__":
    main()
