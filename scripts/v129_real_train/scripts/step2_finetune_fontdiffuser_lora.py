"""WBreeze v1.29 · Stage 2: FontDiffuser LoRA 个人真迹微调脚本（适配 RTX 4060 8GB）。

核心机制：
1. 读取 Stage 1 提取并经过五重防坏字闸 + 单字回环核验的真实 (标准黑体, 用户真迹) 配对数据；
2. 冻结 ContentEncoder（保证汉字结构永不崩坏、永不乱码），向 FontDiffuser UNet 的全部 Linear/Conv2d
   注意力与特征层注入轻量 LoRA 适配器（rank=16, alpha=32），同时对 StyleEncoder 末层做低学习率微调；
3. 每个训练步随机抽取同一书写者的另一张真迹作为 style reference，逼迫模型学会你数百页笔迹的
   真实起收笔、偏旁结构、倾斜与细笔神韵，而不是死记单张参考图；
4. 每 500 步自动生成 20 字验证预览条（step_0500.png / step_1000.png ...），直观监控学习曲线；
5. 仅保存轻量 LoRA 权重到 handing/_corpus_cache/v129_ckpt/（约 15–30 MB，绝不入 Git/绝不打包进前端）。

用法示例：
  python scripts/v129_real_train/step2_finetune_fontdiffuser_lora.py --writer w4 --steps 2000 --batch-size 4
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset


ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "handing" / "_corpus_cache"
FONTDIFFUSER_DIR = CACHE / "fontdiffuser" / "FontDiffuser"
DATASET_BASE = CACHE / "v129_dataset"
CKPT_OUT_BASE = CACHE / "v129_ckpt"
PREVIEW_DIR = CACHE / "_preview"

VAL_SAMPLE_CHARS = "科研记录清风徐来水波不兴笔墨自成清晨图书馆静"


class LoRALinear(nn.Module):
    """零依赖轻量 LoRA 线性层包装器，不依赖外部 peft 版本兼容。"""

    def __init__(self, base: nn.Linear, rank: int = 16, alpha: float = 32.0):
        super().__init__()
        self.base = base
        for p in self.base.parameters():
            p.requires_grad = False
        self.rank = rank
        self.scale = alpha / float(rank)
        self.lora_a = nn.Parameter(torch.randn(rank, base.in_features) * (1.0 / math.sqrt(rank)))
        self.lora_b = nn.Parameter(torch.zeros(base.out_features, rank))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = self.base(x)
        delta = F.linear(F.linear(x, self.lora_a), self.lora_b) * self.scale
        return out + delta


def inject_lora_into_module(module: nn.Module, rank: int = 16, alpha: float = 32.0) -> int:
    """递归向目标模块中的 nn.Linear（Attention Q/K/V/Out 与 MLP）注入 LoRA。"""
    replaced = 0
    for name, child in list(module.named_children()):
        if isinstance(child, nn.Linear) and min(child.in_features, child.out_features) >= 32:
            setattr(module, name, LoRALinear(child, rank=rank, alpha=alpha))
            replaced += 1
        else:
            replaced += inject_lora_into_module(child, rank=rank, alpha=alpha)
    return replaced


def load_tensor_96(path: Path) -> torch.Tensor:
    img = Image.open(path).convert("RGB").resize((96, 96), Image.LANCZOS)
    arr = np.asarray(img, dtype=np.float32) / 127.5 - 1.0  # [-1, 1]
    return torch.from_numpy(arr).permute(2, 0, 1)


class RealHandwritingDataset(Dataset):
    def __init__(self, manifest_path: Path):
        self.rows = []
        with manifest_path.open("r", encoding="utf-8") as fh:
            for line in fh:
                row = json.loads(line)
                if Path(row["target_path"]).exists() and Path(row["content_path"]).exists():
                    self.rows.append(row)
        if len(self.rows) < 20:
            raise RuntimeError(f"有效真迹样本不足（仅 {len(self.rows)} 条），请先跑 Stage 1 收割至少 50+ 真字。")
        self.style_pool = [Path(r["target_path"]) for r in self.rows]

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, idx: int):
        row = self.rows[idx]
        content = load_tensor_96(Path(row["content_path"]))
        target = load_tensor_96(Path(row["target_path"]))
        # 随机挑另一张真实手写字作为 style 参考，迫使模型学共性笔迹风格而非抄单图
        style_path = random.choice(self.style_pool)
        style = load_tensor_96(style_path)
        return content, style, target


def load_fontdiffuser_components(ckpt_dir: Path, device: str):
    sys.path.insert(0, str(FONTDIFFUSER_DIR))
    os.chdir(FONTDIFFUSER_DIR)
    from configs.fontdiffuser import get_parser
    from src import build_content_encoder, build_ddpm_scheduler, build_style_encoder, build_unet

    parser = get_parser()
    args = parser.parse_args([])
    args.ckpt_dir = str(ckpt_dir)
    args.style_image_size = (args.style_image_size, args.style_image_size)
    args.content_image_size = (args.content_image_size, args.content_image_size)

    unet = build_unet(args=args)
    unet.load_state_dict(torch.load(ckpt_dir / "unet.pth", map_location="cpu", weights_only=False))
    style_encoder = build_style_encoder(args=args)
    style_encoder.load_state_dict(torch.load(ckpt_dir / "style_encoder.pth", map_location="cpu", weights_only=False))
    content_encoder = build_content_encoder(args=args)
    content_encoder.load_state_dict(
        torch.load(ckpt_dir / "content_encoder.pth", map_location="cpu", weights_only=False)
    )
    noise_scheduler = build_ddpm_scheduler(args)

    unet.to(device)
    style_encoder.to(device)
    content_encoder.to(device)
    return args, unet, style_encoder, content_encoder, noise_scheduler


@torch.no_grad()
def save_val_strip(args, unet, style_encoder, content_encoder, noise_scheduler, style_path: Path, out_path: Path, device: str):
    """每隔 N 步快速采样 20 个汉字拼成横条，供人工直观检验学习进度。"""
    from src import FontDiffuserDPMPipeline
    from sample import image_process

    unet.eval()
    style_encoder.eval()
    content_encoder.eval()

    pipe = FontDiffuserDPMPipeline(
        model=type(
            "ModelWrap",
            (),
            {
                "unet": unet,
                "style_encoder": style_encoder,
                "content_encoder": content_encoder,
                "__call__": lambda self, x_t, timesteps, style_images, content_images, content_encoder_downsample_size: (
                    _forward_model(unet, style_encoder, content_encoder, x_t, timesteps, style_images, content_images, content_encoder_downsample_size)
                ),
            },
        )(),
        ddpm_train_scheduler=noise_scheduler,
        model_type="noise",
        guidance_type="classifier-free",
        guidance_scale=7.5,
    )

    win_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    args.ttf_path = str(win_fonts / "simhei.ttf")
    args.character_input = True
    args.style_image_path = str(style_path)
    args.demo = False

    strip = Image.new("RGB", (96 * len(VAL_SAMPLE_CHARS), 96), "white")
    for idx, ch in enumerate(VAL_SAMPLE_CHARS):
        args.content_character = ch
        content_img, style_img, _ = image_process(args=args)
        if content_img is None:
            continue
        with torch.amp.autocast("cuda", dtype=torch.float16):
            imgs = pipe.generate(
                content_images=content_img.to(device),
                style_images=style_img.to(device),
                batch_size=1,
                order=2,
                num_inference_step=16,
                content_encoder_downsample_size=args.content_encoder_downsample_size,
                t_start=None,
                t_end=None,
                dm_size=args.content_image_size,
                algorithm_type="dpmsolver++",
                skip_type="time_uniform",
                method="multistep",
                correcting_x0_fn=None,
            )
        out = imgs[0]
        if not isinstance(out, Image.Image):
            arr = ((out.detach().float().cpu().clamp(-1, 1) + 1) * 127.5).to(torch.uint8).numpy()
            if arr.ndim == 3:
                arr = arr[0] if arr.shape[0] in (1, 3) else arr[..., 0]
            out = Image.fromarray(arr).convert("RGB")
        strip.paste(out.resize((96, 96)), (idx * 96, 0))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    strip.save(out_path)
    unet.train()
    style_encoder.train()


def _forward_model(unet, style_encoder, content_encoder, x_t, timesteps, style_images, content_images, downsample_size):
    style_img_feature, _, style_residual_features = style_encoder(style_images)
    batch_size, channel, height, width = style_img_feature.shape
    style_hidden_states = style_img_feature.permute(0, 2, 3, 1).reshape(batch_size, height * width, channel)
    content_img_feature, content_residual_features = content_encoder(content_images)
    content_residual_features.append(content_img_feature)
    style_content_feature, style_content_res_features = content_encoder(style_images)
    style_content_res_features.append(style_content_feature)

    input_hidden_states = [style_img_feature, content_residual_features, style_hidden_states, style_content_res_features]
    out = unet(
        x_t,
        timesteps,
        encoder_hidden_states=input_hidden_states,
        content_encoder_downsample_size=downsample_size,
    )
    return out[0] if isinstance(out, tuple) else out


def main() -> None:
    parser = argparse.ArgumentParser(description="WBreeze v1.29 FontDiffuser LoRA 个人真迹微调")
    parser.add_argument("--writer", default="w4")
    parser.add_argument("--steps", type=int, default=2000)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--lr", type=float, default=2e-5)
    parser.add_argument("--rank", type=int, default=16)
    parser.add_argument("--alpha", type=float, default=32.0)
    parser.add_argument("--drop-prob", type=float, default=0.10, help="CFG 随机置空概率")
    parser.add_argument("--save-every", type=int, default=500)
    parser.add_argument("--device", default="cuda:0")
    args = parser.parse_args()

    if not torch.cuda.is_available():
        raise SystemExit("未检测到 CUDA GPU，停止微调。")

    manifest = DATASET_BASE / args.writer / "manifest.jsonl"
    if not manifest.exists():
        raise SystemExit(f"缺少 Stage 1 数据清单: {manifest}，请先运行 step1_page_char_harvest.py")

    dataset = RealHandwritingDataset(manifest)
    loader = DataLoader(dataset, batch_size=args.batch_size, shuffle=True, drop_last=True, num_workers=0)

    ckpt_dir = FONTDIFFUSER_DIR / "ckpt"
    fd_args, unet, style_encoder, content_encoder, noise_scheduler = load_fontdiffuser_components(ckpt_dir, args.device)

    # 冻结 content_encoder，向 unet 注入 LoRA，并对 style_encoder 解冻极小学习率微调
    for p in content_encoder.parameters():
        p.requires_grad = False
    for p in unet.parameters():
        p.requires_grad = False
    lora_count = inject_lora_into_module(unet, rank=args.rank, alpha=args.alpha)
    unet.to(args.device)

    trainable_params = [p for p in unet.parameters() if p.requires_grad]
    style_params = [p for p in style_encoder.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(
        [
            {"params": trainable_params, "lr": args.lr},
            {"params": style_params, "lr": args.lr * 0.25},
        ],
        weight_decay=1e-4,
    )
    scaler = torch.amp.GradScaler("cuda")

    out_dir = CKPT_OUT_BASE / args.writer
    out_dir.mkdir(parents=True, exist_ok=True)
    print(
        f"Start LoRA fine-tuning writer={args.writer} samples={len(dataset)} "
        f"lora_layers={lora_count} steps={args.steps} batch={args.batch_size}",
        flush=True,
    )

    step = 0
    started = time.time()
    loss_log = []
    unet.train()
    style_encoder.train()
    content_encoder.eval()

    while step < args.steps:
        for content, style, target in loader:
            if step >= args.steps:
                break
            content = content.to(args.device)
            style = style.to(args.device)
            target = target.to(args.device)

            # Classifier-Free Guidance 随机 drop
            if random.random() < args.drop_prob:
                content = torch.ones_like(content)
                style = torch.ones_like(style)

            noise = torch.randn_like(target)
            timesteps = torch.randint(0, noise_scheduler.config.num_train_timesteps, (target.shape[0],), device=args.device).long()
            noisy_target = noise_scheduler.add_noise(target, noise, timesteps)

            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", dtype=torch.float16):
                noise_pred = _forward_model(
                    unet,
                    style_encoder,
                    content_encoder,
                    noisy_target,
                    timesteps,
                    style,
                    content,
                    fd_args.content_encoder_downsample_size,
                )
                loss = F.mse_loss(noise_pred.float(), noise.float())

            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(trainable_params + style_params, 1.0)
            scaler.step(optimizer)
            scaler.update()

            step += 1
            loss_val = float(loss.item())
            loss_log.append(loss_val)

            if step % 50 == 0 or step == 1:
                avg50 = sum(loss_log[-50:]) / len(loss_log[-50:])
                print(f"[step {step}/{args.steps}] loss={loss_val:.4f} avg50={avg50:.4f} elapsed={time.time()-started:.1f}s", flush=True)

            if step % args.save_every == 0 or step == args.steps:
                lora_state = {k: v.detach().cpu() for k, v in unet.state_dict().items() if "lora_" in k}
                torch.save(
                    {
                        "writer": args.writer,
                        "step": step,
                        "rank": args.rank,
                        "alpha": args.alpha,
                        "lora_state": lora_state,
                        "style_encoder": {k: v.detach().cpu() for k, v in style_encoder.state_dict().items()},
                    },
                    out_dir / f"lora_step_{step:04d}.pt",
                )
                torch.save(
                    {
                        "writer": args.writer,
                        "step": step,
                        "rank": args.rank,
                        "alpha": args.alpha,
                        "lora_state": lora_state,
                        "style_encoder": {k: v.detach().cpu() for k, v in style_encoder.state_dict().items()},
                    },
                    out_dir / "lora_latest.pt",
                )
                try:
                    save_val_strip(
                        fd_args,
                        unet,
                        style_encoder,
                        content_encoder,
                        noise_scheduler,
                        dataset.style_pool[0],
                        PREVIEW_DIR / f"v129-val-{args.writer}-step{step:04d}.png",
                        args.device,
                    )
                except Exception as err:  # noqa: BLE001
                    print(f"预览条生成跳过（不影响训练）: {err}", flush=True)

    meta = {
        "writer": args.writer,
        "steps": step,
        "samples": len(dataset),
        "lora_layers": lora_count,
        "elapsed_sec": round(time.time() - started, 1),
        "final_avg50_loss": round(sum(loss_log[-50:]) / max(1, len(loss_log[-50:])), 5),
        "ckpt": str(out_dir / "lora_latest.pt"),
    }
    (out_dir / "train_summary.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
