"""S4.7 FontDiffuser 离线批量烘焙脚本（Pilot 50 字 / 全量 GB2312 一级字）。

- 模型与权重仅从 `handing/_corpus_cache/fontdiffuser/FontDiffuser/ckpt/` 读取；
- 风格参考仅使用 `w4_refs/`（W4 train-a 真迹裁切），不触碰 val/blind；
- 输出单字 PNG 到 `handing/_corpus_cache/fontdiffuser/{pilot_png|full_png}/`；
- 支持断点续跑：目标码位已存在且有效时直接跳过。

示例：
  python scripts/corpus/bakeFontDiffuser.py --mode pilot
  python scripts/corpus/bakeFontDiffuser.py --mode full --limit 3500
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
FONTDIFFUSER = ROOT / "handing" / "_corpus_cache" / "fontdiffuser" / "FontDiffuser"
CACHE = ROOT / "handing" / "_corpus_cache" / "fontdiffuser"
REF_DIR = CACHE / "w4_refs"
PREVIEW_DIR = ROOT / "handing" / "_corpus_cache" / "_preview"

PILOT_TEXT = (
    "科研记录 WBreeze v1.21 本次排版共 12,800 字，圆周率 3.14159，打印 150 DPI 与 300 DPI，完成度 100%。"
    "书写测试：清风徐来，水波不兴。离》线之间，笔墨自成。"
    "的了一是在不有人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严"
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
                char = bytes([high, low]).decode("gb2312")
            except UnicodeDecodeError:
                continue
            chars.append(char)
    return chars


def pilot_charset() -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    head = PILOT_TEXT.split("的了一是")[0]
    for char in head + ASCII_AND_PUNCT:
        if char in seen or char.isspace():
            continue
        seen.add(char)
        ordered.append(char)
    # Pilot 只取 60 字：测试句全部字符 + 高频字补齐，先做视觉确认再全量。
    for char in PILOT_TEXT[PILOT_TEXT.find("的了一是") :]:
        if len(ordered) >= 60:
            break
        if char in seen or char.isspace():
            continue
        seen.add(char)
        ordered.append(char)
    # 冷启动回归需要的高频字，确保测试句之外也有真实个人字形。
    for char in "的了一是在不有人这中大为上个国我以要他时来":
        if char not in seen:
            seen.add(char)
            ordered.append(char)
    return ordered


def full_charset(limit: int) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for char in gb2312_level1() + list(ASCII_AND_PUNCT):
        if char in seen:
            continue
        seen.add(char)
        ordered.append(char)
        if limit and len(ordered) >= limit:
            break
    return ordered


def ink_stats(image: Image.Image) -> tuple[float, float]:
    array = np.asarray(image.convert("L"), dtype=np.uint8)
    ink = array < 128
    ratio = float(ink.mean())
    if not ink.any():
        return ratio, 0.0
    from scipy import ndimage

    labels, count = ndimage.label(ink, structure=np.ones((3, 3)))
    if count == 0:
        return ratio, 0.0
    sizes = np.bincount(labels.ravel())[1:]
    return ratio, float(sizes.max() / max(1, ink.sum()))


def pick_refs(limit: int = 3) -> list[Path]:
    refs = sorted(REF_DIR.glob("ref-*.png"))
    if not refs:
        raise SystemExit(f"缺少 W4 风格参考: {REF_DIR}")
    ranked = sorted(refs, key=lambda path: abs(ink_stats(Image.open(path))[0] - 0.155))
    return ranked[:limit]


def pick_style_image() -> Path:
    refs = sorted(REF_DIR.glob("ref-*.png"))
    if not refs:
        raise SystemExit(f"缺少 W4 风格参考: {REF_DIR}")
    # 选最干净的一张：墨量适中、连通块集中。
    best = min(refs, key=lambda path: abs(ink_stats(Image.open(path))[0] - 0.16))
    return best


def build_pipeline(args):
    sys.path.insert(0, str(FONTDIFFUSER))
    os.chdir(FONTDIFFUSER)
    from configs.fontdiffuser import get_parser
    from sample import load_fontdiffuer_pipeline

    parser = get_parser()
    defaults = parser.parse_args([])
    for key, value in vars(defaults).items():
        if not hasattr(args, key) or getattr(args, key) is None:
            setattr(args, key, value)
    args.style_image_size = (args.style_image_size, args.style_image_size)
    args.content_image_size = (args.content_image_size, args.content_image_size)
    return load_fontdiffuer_pipeline(args)


def render_one(pipe, args, char: str, style_path: Path) -> Image.Image:
    from sample import image_process

    args.character_input = True
    args.content_character = char
    args.style_image_path = str(style_path)
    content_image, style_image, _ = image_process(args=args)
    if content_image is None:
        raise RuntimeError(f"content font missing char: {char}")

    import torch

    with torch.no_grad():
        images = pipe.generate(
            content_images=content_image.to(args.device),
            style_images=style_image.to(args.device),
            batch_size=1,
            order=args.order,
            num_inference_step=args.num_inference_steps,
            content_encoder_downsample_size=args.content_encoder_downsample_size,
            t_start=args.t_start,
            t_end=args.t_end,
            dm_size=args.content_image_size,
            algorithm_type=args.algorithm_type,
            skip_type=args.skip_type,
            method=args.method,
            correcting_x0_fn=args.correcting_x0_fn,
        )
    output = images[0]
    if isinstance(output, Image.Image):
        return output.convert("L")
    tensor = output.detach().float().cpu()
    array = ((tensor.clamp(-1, 1) + 1) * 127.5).to(torch.uint8).numpy()
    if array.ndim == 3:
        array = array[0] if array.shape[0] in (1, 3) else array[..., 0]
    return Image.fromarray(array).convert("L")


def compose_preview(folder: Path, chars: list[str], out: Path, columns: int = 10) -> None:
    cell = 96
    rows = (len(chars) + columns - 1) // columns
    sheet = Image.new("RGB", (cell * columns, cell * rows), "white")
    for index, char in enumerate(chars):
        path = folder / f"{ord(char):04X}.png"
        if not path.exists():
            continue
        image = Image.open(path).convert("L").resize((cell, cell), Image.LANCZOS)
        sheet.paste(image.convert("RGB"), ((index % columns) * cell, (index // columns) * cell))
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["pilot", "full"], default="pilot")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--device", default="cuda:0")
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--guidance", type=float, default=7.5)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--ttf", default=str(Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "simhei.ttf"))
    args = parser.parse_args()

    args.ckpt_dir = str(FONTDIFFUSER / "ckpt")
    args.demo = False
    args.controlnet = False
    args.device = args.device
    args.num_inference_steps = args.steps
    args.guidance_scale = args.guidance
    args.algorithm_type = "dpmsolver++"
    args.guidance_type = "classifier-free"
    args.method = "multistep"
    args.ttf_path = args.ttf

    chars = pilot_charset() if args.mode == "pilot" else full_charset(args.limit)
    out_dir = CACHE / ("pilot_png" if args.mode == "pilot" else "full_png")
    out_dir.mkdir(parents=True, exist_ok=True)
    style = pick_style_image()
    print(f"mode={args.mode} chars={len(chars)} style={style.name}", flush=True)

    pipe = build_pipeline(args)
    started = time.time()
    refs = pick_refs(3)
    print(f"refs={[r.name for r in refs]} batch={args.batch_size}", flush=True)
    done = 0
    retried = 0
    failed = 0

    import torch

    def is_valid(image: Image.Image) -> bool:
        ratio, largest = ink_stats(image)
        return 0.06 <= ratio <= 0.40 and largest >= 0.16

    def generate_batch(batch: list[str], style_path: Path) -> list[Image.Image]:
        from sample import image_process

        contents = []
        styles = []
        for char in batch:
            args.character_input = True
            args.content_character = char
            args.style_image_path = str(style_path)
            content, style_tensor, _ = image_process(args=args)
            if content is None:
                raise RuntimeError(f"content font missing: {char}")
            contents.append(content)
            styles.append(style_tensor)
        content = torch.cat(contents, dim=0)
        style_tensor = torch.cat(styles, dim=0)
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.float16):
            images = pipe.generate(
                content_images=content.to(args.device),
                style_images=style_tensor.to(args.device),
                batch_size=len(batch),
                order=args.order,
                num_inference_step=args.num_inference_steps,
                content_encoder_downsample_size=args.content_encoder_downsample_size,
                t_start=args.t_start,
                t_end=args.t_end,
                dm_size=args.content_image_size,
                algorithm_type=args.algorithm_type,
                skip_type=args.skip_type,
                method=args.method,
                correcting_x0_fn=args.correcting_x0_fn,
            )
        return [image.convert("L") if isinstance(image, Image.Image) else image for image in images]

    pending = []
    for char in chars:
        target = out_dir / f"{ord(char):04X}.png"
        if target.exists():
            ratio, largest = ink_stats(Image.open(target))
            if 0.06 <= ratio <= 0.40 and largest >= 0.16:
                continue
        pending.append(char)
    print(f"pending={len(pending)}/{len(chars)}", flush=True)

    cursor = 0
    size = max(1, args.batch_size)
    while cursor < len(pending):
        batch = pending[cursor : cursor + size]
        try:
            images = generate_batch(batch, refs[0])
        except RuntimeError as error:
            if "out of memory" in str(error).lower() and size > 1:
                size = max(1, size // 2)
                print(f"OOM -> batch_size {size}", flush=True)
                torch.cuda.empty_cache()
                continue
            print(f"batch failed: {error}", flush=True)
            cursor += len(batch)
            failed += len(batch)
            continue

        for char, image in zip(batch, images):
            target = out_dir / f"{ord(char):04X}.png"
            best = image if is_valid(image) else None
            if best is None and char in "与度之不为的了一是中":
                retried += 1
                for alt in refs[1:]:
                    try:
                        candidate = generate_batch([char], alt)
                        candidate = candidate[0]
                    except Exception:  # noqa: BLE001 - 备选参考失败继续下一个
                        continue
                    if is_valid(candidate):
                        best = candidate if best is None else best
                        if ink_stats(best)[0] < 0.12:
                            best = candidate
                if best is None:
                    best = image
                    failed += 1
            if best is None:
                best = image
                failed += 1
            best.save(target)
            done += 1
            ratio, largest = ink_stats(best)
            print(f"{char} U+{ord(char):04X} ink={ratio:.3f} main={largest:.2f}", flush=True)
        cursor += len(batch)

    elapsed = time.time() - started
    print(
        f"generated={done} retried={retried} failed={failed} elapsed={elapsed:.1f}s "
        f"throughput={done / max(1e-6, elapsed):.2f} chars/s",
        flush=True,
    )
    preview = PREVIEW_DIR / ("s47-pilot-50.png" if args.mode == "pilot" else "s48-full-sample-100.png")
    focus = [c for c in "与度之不为的了一是清风徐来水波不兴" if c in chars]
    sample = list(dict.fromkeys(focus + chars))[:100]
    compose_preview(out_dir, sample, preview)
    print(f"preview -> {preview}", flush=True)


if __name__ == "__main__":
    main()
