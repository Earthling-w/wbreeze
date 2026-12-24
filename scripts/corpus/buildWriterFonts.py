"""v1.26 四人真迹字库编译：W4 真迹优先合并全量字库 + W1/W2/W3 真迹直编。

用法：
  python scripts/corpus/buildWriterFonts.py --writer w4
  python scripts/corpus/buildWriterFonts.py --writer all
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from buildPersonalFont import build_font  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "handing" / "_corpus_cache"
FULL_PNG = CACHE / "fontdiffuser" / "full_png"
HARVEST = CACHE / "real_harvest"
FONT_DIR = ROOT / "src" / "assets" / "fonts"

FAMILY = {
    "w1": "WBreeze-W1-Real",
    "w2": "WBreeze-W2-Real",
    "w3": "WBreeze-W3-Real",
    "w4": "WBreeze-W4-Personal",
}


def build(writer: str) -> dict:
    family = FAMILY[writer]
    # v1.27：W4 只用干净的 FontDiffuser 全量字库，不再覆盖未经逐字核验的 OCR 噪声切片。
    source = FULL_PNG if writer == "w4" else HARVEST / writer
    if not source.exists():
        return {"writer": writer, "skipped": "missing-source"}
    out = FONT_DIR / f"{family}.woff"
    build_font(source, out, family=family)
    return {
        "writer": writer,
        "family": family,
        "bytes": out.stat().st_size,
        "kb": round(out.stat().st_size / 1024, 1),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--writer", default="all")
    args = parser.parse_args()
    writers = ["w1", "w2", "w3", "w4"] if args.writer == "all" else [args.writer]
    report = []
    for writer in writers:
        try:
            report.append(build(writer))
        except Exception as error:  # noqa: BLE001 - 单书写者失败不阻断其余
            report.append({"writer": writer, "error": str(error)[:200]})
        print(json.dumps(report[-1], ensure_ascii=False))
    (ROOT / "docs" / "v1.26-font-build.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
