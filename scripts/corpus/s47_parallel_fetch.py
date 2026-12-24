"""S4.7 离线资产多线程分段下载器（仅标准库）。

单连接被限速到约 50–80 KB/s，但服务器支持 Range；本脚本用多线程分段
把聚合带宽拉高到 MB/s 级，并在合并后校验总字节数。

用法：
  python scripts/corpus/s47_parallel_fetch.py URL OUT_PATH [--parts 12]
"""

from __future__ import annotations

import argparse
import os
import sys
import threading
import time
import urllib.request
from pathlib import Path


def head_length(url: str) -> int:
    request = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(request, timeout=60) as response:
        return int(response.headers["Content-Length"])


def fetch_range(url: str, start: int, end: int, target: Path, tries: int = 6) -> None:
    expected = end - start + 1
    for attempt in range(1, tries + 1):
        try:
            request = urllib.request.Request(
                url,
                headers={
                    "Range": f"bytes={start}-{end}",
                    "User-Agent": "Mozilla/5.0 WBreeze-S47/1.0",
                },
            )
            with urllib.request.urlopen(request, timeout=90) as response, target.open("wb") as handle:
                while True:
                    chunk = response.read(1 << 20)
                    if not chunk:
                        break
                    handle.write(chunk)
            if target.stat().st_size == expected:
                return
            target.unlink(missing_ok=True)
        except Exception as error:  # noqa: BLE001 - 网络重试需要吞掉具体异常
            print(f"  part {target.name} attempt {attempt} failed: {error}", flush=True)
            target.unlink(missing_ok=True)
            time.sleep(min(30, 2 * attempt))
    raise RuntimeError(f"分段下载失败: {target.name}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("url")
    parser.add_argument("out")
    parser.add_argument("--parts", type=int, default=12)
    args = parser.parse_args()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    total = head_length(args.url)
    print(f"total={total / 1024 / 1024:.1f} MB parts={args.parts}", flush=True)

    chunk = (total + args.parts - 1) // args.parts
    jobs: list[tuple[int, int, Path, threading.Thread]] = []
    for index in range(args.parts):
        start = index * chunk
        end = min(total - 1, start + chunk - 1)
        if start > end:
            break
        part = out.with_suffix(out.suffix + f".part{index:02d}")
        thread = threading.Thread(
            target=fetch_range, args=(args.url, start, end, part), daemon=True
        )
        thread.start()
        jobs.append((start, end, part, thread))

    for _, _, _, thread in jobs:
        thread.join()

    tmp = out.with_suffix(out.suffix + ".merging")
    with tmp.open("wb") as merged:
        for _, _, part, _ in jobs:
            with part.open("rb") as handle:
                while True:
                    block = handle.read(1 << 22)
                    if not block:
                        break
                    merged.write(block)
    size = tmp.stat().st_size
    if size != total:
        raise SystemExit(f"合并后大小不符: {size} != {total}")
    os.replace(tmp, out)
    for _, _, part, _ in jobs:
        part.unlink(missing_ok=True)
    print(f"done {out} {size / 1024 / 1024:.1f} MB", flush=True)


if __name__ == "__main__":
    sys.exit(main())
