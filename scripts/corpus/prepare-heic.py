# 写清风 · WBreeze — 语料离线预处理（S0）
# 作用：把 handing/1..4 的 HEIC 解码为固定长边的 PNG，并产出 manifest。
# 说明：仅本地离线开发工具，不参与前端构建；删除 _corpus_cache 目录即可完全回滚。
import argparse
import json
import os
import sys
import time

from PIL import Image, ImageFilter, ImageOps, ImageStat
import pillow_heif

pillow_heif.register_heif_opener()

EDGE_FILTER = ImageFilter.FIND_EDGES


def scan(src, writers):
    entries = []
    for writer in sorted(os.listdir(src)):
        pdir = os.path.join(src, writer)
        if not os.path.isdir(pdir) or (writers and writer not in writers):
            continue
        for name in sorted(os.listdir(pdir)):
            if not name.lower().endswith(('.heic', '.heif')):
                continue
            entries.append((writer, name, os.path.join(pdir, name)))
    return entries


def convert(entry, out_root, max_side):
    writer, name, path = entry
    out_dir = os.path.join(out_root, f'w{writer}')
    os.makedirs(out_dir, exist_ok=True)
    stem = os.path.splitext(name)[0]
    png_path = os.path.join(out_dir, f'{stem}.png')

    with Image.open(path) as raw:
        exif = raw.getexif()
        exif_date = exif.get(306) or exif.get(36867) or ''
        image = ImageOps.exif_transpose(raw).convert('RGB')
        source_width, source_height = image.size
        scale = max_side / float(max(source_width, source_height))
        if scale < 1.0:
            image = image.resize(
                (max(1, round(source_width * scale)), max(1, round(source_height * scale))),
                Image.LANCZOS
            )
        width, height = image.size
        gray = image.convert('L')
        thumb = gray.copy()
        thumb.thumbnail((600, 600))
        edge_score = round(ImageStat.Stat(thumb.filter(EDGE_FILTER)).var[0], 1)
        mean_luma = round(ImageStat.Stat(thumb).mean[0], 1)
        image.save(png_path, format='PNG', compress_level=3)

    return {
        'writer': writer,
        'file': name,
        'png': os.path.relpath(png_path, out_root).replace('\\', '/'),
        'width': width,
        'height': height,
        'sourceWidth': source_width,
        'sourceHeight': source_height,
        'exifDate': str(exif_date),
        'edgeScore': edge_score,
        'meanLuma': mean_luma,
        'bytes': os.path.getsize(png_path),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--src', default='handing')
    parser.add_argument('--out', default=os.path.join('handing', '_corpus_cache'))
    parser.add_argument('--max-side', type=int, default=2200)
    parser.add_argument('--writers', default='')
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--force', action='store_true')
    args = parser.parse_args()

    writers = {item.strip() for item in args.writers.split(',') if item.strip()}
    entries = scan(args.src, writers)
    if args.limit:
        entries = entries[: args.limit]
    if not entries:
        print('未找到可处理的 HEIC 文件')
        return 1

    os.makedirs(args.out, exist_ok=True)
    manifest_path = os.path.join(args.out, 'manifest.json')
    manifest = {'generatedAt': '', 'maxSide': args.max_side, 'pages': []}
    if os.path.exists(manifest_path):
        try:
            with open(manifest_path, 'r', encoding='utf-8') as handle:
                manifest = json.load(handle)
        except (OSError, ValueError):
            manifest = {'generatedAt': '', 'maxSide': args.max_side, 'pages': []}

    known = {f"{page['writer']}|{page['file']}": page for page in manifest.get('pages', [])}
    started = time.time()
    done = 0
    skipped = 0
    for index, entry in enumerate(entries, start=1):
        writer, name, path = entry
        key = f'{writer}|{name}'
        cached = known.get(key)
        if cached and not args.force:
            png_path = os.path.join(args.out, cached['png'].replace('/', os.sep))
            if os.path.exists(png_path) and cached.get('maxSide', args.max_side) == args.max_side:
                skipped += 1
                continue
        page = convert(entry, args.out, args.max_side)
        page['maxSide'] = args.max_side
        known[key] = page
        done += 1
        if index % 10 == 0 or index == len(entries):
            elapsed = time.time() - started
            print(f'[{index}/{len(entries)}] 新增 {done} 跳过 {skipped} 用时 {elapsed:.1f}s', flush=True)

    manifest['pages'] = [known[key] for key in sorted(known.keys())]
    manifest['generatedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S')
    manifest['maxSide'] = args.max_side
    manifest['count'] = len(manifest['pages'])
    with open(manifest_path, 'w', encoding='utf-8') as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=1)
    print(f'manifest 写入 {manifest_path}，共 {manifest["count"]} 页')
    return 0


if __name__ == '__main__':
    sys.exit(main())
