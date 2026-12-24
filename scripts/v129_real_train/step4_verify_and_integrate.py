"""WBreeze v1.29 · Stage 4: 一键备份 v1.28、安全回滚与全量验收校验脚本。

用法：
  python scripts/v129_real_train/step4_verify_and_integrate.py --action backup
  python scripts/v129_real_train/step4_verify_and_integrate.py --action verify
  python scripts/v129_real_train/step4_verify_and_integrate.py --action rollback
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
BACKUP_DIR = ROOT / "handing" / "_corpus_cache" / "v128_safe_backup"
FONT_DIR = ROOT / "src" / "assets" / "fonts"
EVIDENCE_DIR = ROOT / "docs" / "competition_evidence"


def backup_v128() -> None:
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    copied = []
    for name in (
        "WBreeze-W4-Personal.woff",
        "WBreeze-W4-Personal.woff2",
        "WBreeze-W4-Personal.meta.json",
    ):
        src = FONT_DIR / name
        if src.exists():
            shutil.copy2(src, BACKUP_DIR / name)
            copied.append(name)
    html_v128 = EVIDENCE_DIR / "写清风-WBreeze-v1.28-离线体验版.html"
    if html_v128.exists():
        shutil.copy2(html_v128, BACKUP_DIR / html_v128.name)
        copied.append(html_v128.name)
    print(json.dumps({"action": "backup", "dir": str(BACKUP_DIR), "files": copied}, ensure_ascii=False, indent=2))


def rollback_v128() -> None:
    if not BACKUP_DIR.exists():
        raise SystemExit(f"未找到 v1.28 备份目录: {BACKUP_DIR}")
    restored = []
    for name in (
        "WBreeze-W4-Personal.woff",
        "WBreeze-W4-Personal.woff2",
        "WBreeze-W4-Personal.meta.json",
    ):
        src = BACKUP_DIR / name
        if src.exists():
            shutil.copy2(src, FONT_DIR / name)
            restored.append(name)
    print(json.dumps({"action": "rollback", "restored": restored}, ensure_ascii=False, indent=2))
    subprocess.run(["npm", "run", "build"], cwd=ROOT, shell=True, check=True)
    subprocess.run(["npm", "run", "build:single"], cwd=ROOT, shell=True, check=True)


def verify_v129() -> None:
    steps = [
        ["npx", "vitest", "run"],
        ["npm", "run", "build"],
        ["npm", "run", "build:single"],
    ]
    for cmd in steps:
        print("Running:", " ".join(cmd), flush=True)
        subprocess.run(cmd, cwd=ROOT, shell=True, check=True)

    # 复制单文件体验版
    dist_single = ROOT / "dist-single" / "index.html"
    target_html = EVIDENCE_DIR / "写清风-WBreeze-v1.29-离线体验版.html"
    if dist_single.exists():
        shutil.copy2(dist_single, target_html)
        size_kb = round(target_html.stat().st_size / 1024, 2)
        print(f"Synced {target_html} ({size_kb} kB)", flush=True)

    # 运行 20,902 字坏字扫描
    scan_script = ROOT / "scripts" / "qa" / "scanBadGlyphs.mjs"
    if scan_script.exists():
        subprocess.run(["node", str(scan_script)], cwd=ROOT, check=True)

    # 运行 v1.26/v1.28 像素贴线与截图验收
    ev_script = ROOT / "scripts" / "qa" / "v126Evidence.mjs"
    if ev_script.exists():
        env = dict(**__import__("os").environ)
        env["WB_OFFLINE"] = str(target_html)
        subprocess.run(["node", str(ev_script)], cwd=ROOT, env=env, check=True)

    print("v1.29 全链路验证通过！", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--action", choices=["backup", "verify", "rollback"], required=True)
    args = parser.parse_args()
    if args.action == "backup":
        backup_v128()
    elif args.action == "rollback":
        rollback_v128()
    else:
        verify_v129()


if __name__ == "__main__":
    main()
