#!/usr/bin/env python3
"""
写清风 · WBreeze v3.9 成熟成年硬笔行楷融合重构管线：
- 以 v1.28 成熟清秀的 3,768 成年硬笔行楷矢量轮廓为中文主骨（彻底告别 v20 神经网络位图的稚嫩钝肥感）；
- 修正「一、二、三」单横/多横为流畅沉稳的成年硬笔横画；
- 融合 v3.8 干净流畅的 94 手写 ASCII（英数与符号）替换 v1.28 异常英数；
- 直接在 TrueType 矢量坐标层为 573 高频字生成 2 套零失真自然行笔变体（WBreeze-W4-Variants.woff2）。
"""
from __future__ import annotations
import copy, hashlib, json, math, time
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen

ROOT = Path(__file__).resolve().parents[2]
V128_WOFF2 = ROOT / "handing" / "_corpus_cache" / "v128_safe_backup" / "WBreeze-W4-Personal.woff2"
V38_WOFF2 = ROOT / "src" / "assets" / "fonts" / "WBreeze-W4-Personal.woff2"
FONT_OUT = ROOT / "src" / "assets" / "fonts"
VAR_JSON = FONT_OUT / "WBreeze-W4-Variants.json"


def copy_glyph_scaled(src_font: TTFont, gname: str, scale_x: float = 1.0, scale_y: float = 1.0,
                      shear_x: float = 0.0, shear_y: float = 0.0, dx: float = 0.0, dy: float = 0.0):
    gs = src_font.getGlyphSet()
    if gname not in gs:
        return None, 500
    g = gs[gname]
    rec = RecordingPen()
    g.draw(rec)
    pen = TTGlyphPen(None)
    # Transform around approximate glyph center (450, 380)
    cx, cy = 450.0, 380.0
    # x' = scale_x*(x-cx) + shear_x*(y-cy) + cx + dx
    # y' = shear_y*(x-cx) + scale_y*(y-cy) + cy + dy
    tx = cx + dx - scale_x * cx - shear_x * cy
    ty = cy + dy - shear_y * cx - scale_y * cy
    tpen = TransformPen(pen, (scale_x, shear_y, shear_x, scale_y, tx, ty))
    rec.replay(tpen)
    ttg = pen.glyph()
    adv, _ = src_font["hmtx"][gname]
    return ttg, max(120, int(round(adv * scale_x)))


def main():
    t0 = time.time()
    src_cjk = TTFont(str(V128_WOFF2))
    src_ascii = TTFont(str(V38_WOFF2))

    cjk_cmap = src_cjk.getBestCmap()
    ascii_cmap = src_ascii.getBestCmap()

    upm = src_cjk["head"].unitsPerEm
    ascent = src_cjk["hhea"].ascent
    descent = src_cjk["hhea"].descent
    ascii_upm = src_ascii["head"].unitsPerEm
    ascii_scale = upm / float(ascii_upm)

    # 1. Build merged Main Font (WBreeze-W4-Personal.woff2)
    glyph_order = [".notdef", "space"]
    glyf_map = {}
    hmtx_map = {}
    cmap_out = {0x20: "space"}

    # Empty .notdef and space
    p_empty = TTGlyphPen(None)
    glyf_map[".notdef"] = p_empty.glyph()
    hmtx_map[".notdef"] = (int(upm * 0.5), 0)
    glyf_map["space"] = p_empty.glyph()
    hmtx_map["space"] = (int(upm * 0.36), 0)

    # Override 一二三 from clean v3.8 horizontal strokes
    CLEAN_OVERRIDES = {0x4E00, 0x4E8C, 0x4E09}  # 一 二 三

    cjk_count = 0
    ascii_count = 0

    # Copy all non-ASCII glyphs from mature v1.28
    for cp, gname in sorted(cjk_cmap.items()):
        if cp == 0x20 or (0x21 <= cp <= 0x7E):
            continue
        out_name = f"u{cp:04X}"
        if cp in CLEAN_OVERRIDES and cp in ascii_cmap:
            ttg, adv = copy_glyph_scaled(src_ascii, ascii_cmap[cp], scale_x=ascii_scale, scale_y=ascii_scale)
        else:
            ttg, adv = copy_glyph_scaled(src_cjk, gname, 1.0, 1.0)
        if ttg is None:
            continue
        glyph_order.append(out_name)
        glyf_map[out_name] = ttg
        hmtx_map[out_name] = (adv, 0)
        cmap_out[cp] = out_name
        if 0x3400 <= cp <= 0x9FFF:
            cjk_count += 1

    # Copy all 94 clean handwritten ASCII glyphs from v3.8
    for cp in range(0x21, 0x7F):
        if cp not in ascii_cmap:
            continue
        out_name = f"u{cp:04X}"
        # Slightly refine ASCII vertical alignment to match v1.28 baseline
        ttg, adv = copy_glyph_scaled(src_ascii, ascii_cmap[cp], scale_x=ascii_scale, scale_y=ascii_scale, dy=20.0)
        if ttg is None:
            continue
        glyph_order.append(out_name)
        glyf_map[out_name] = ttg
        hmtx_map[out_name] = (adv, 0)
        cmap_out[cp] = out_name
        ascii_count += 1

    fb = FontBuilder(upm, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap_out)
    fb.setupGlyf(glyf_map)
    fb.setupHorizontalMetrics(hmtx_map)
    fb.setupHorizontalHeader(ascent=ascent, descent=descent)
    fb.setupNameTable({
        "familyName": "WBreeze-W4-Personal",
        "styleName": "Regular",
        "version": "Version 3.9",
        "fullName": "WBreeze-W4-Personal Regular",
        "psName": "WBreeze-W4-Personal",
    })
    fb.setupOS2(sTypoAscender=ascent, sTypoDescender=descent, usWinAscent=ascent, usWinDescent=abs(descent))
    fb.setupPost()
    main_tt = fb.font
    main_tt.flavor = "woff2"
    main_out = FONT_OUT / "WBreeze-W4-Personal.woff2"
    main_tt.save(str(main_out))

    # 2. Rebuild mature Variants Font (WBreeze-W4-Variants.woff2) directly from mature main outlines
    var_meta = json.loads(VAR_JSON.read_text(encoding="utf-8"))
    # Preserve exact PUA mapping from existing WBreeze-W4-Variants.json
    var_order = [".notdef", "space"]
    var_glyf = {".notdef": p_empty.glyph(), "space": p_empty.glyph()}
    var_hmtx = {".notdef": (int(upm * 0.5), 0), "space": (int(upm * 0.36), 0)}
    var_cmap = {0x20: "space"}

    # Reload main_tt as non-woff2 for drawing
    main_plain = TTFont(str(main_out))
    main_plain_cmap = main_plain.getBestCmap()

    variants_dict = var_meta.get("variants", var_meta.get("map", {}))
    var_glyph_count = 0
    for ch, pua_list in variants_dict.items():
        if not ch or not isinstance(pua_list, list):
            continue
        cp = ord(ch[0])
        if cp not in main_plain_cmap:
            continue
        base_gname = main_plain_cmap[cp]
        for vi, pua_str in enumerate(pua_list):
            if not pua_str:
                continue
            pua_cp = ord(pua_str[0]) if isinstance(pua_str, str) else int(pua_str)
            h = int(hashlib.md5(f"v39-var:{cp}:{vi}".encode()).hexdigest()[:8], 16)
            s1 = ((h & 0xFF) / 255.0) * 2.0 - 1.0
            s2 = (((h >> 8) & 0xFF) / 255.0) * 2.0 - 1.0
            sx = 1.0 + s1 * 0.032
            sy = 1.0 - s1 * 0.024 + s2 * 0.015
            shx = (0.028 if vi % 2 == 0 else -0.026) + s2 * 0.012
            shy = s1 * 0.018
            ttg, adv = copy_glyph_scaled(main_plain, base_gname, sx, sy, shx, shy, s2 * 10.0, s1 * 8.0)
            if ttg is None:
                continue
            vn = f"v{pua_cp:04X}"
            if vn not in var_glyf:
                var_order.append(vn)
                var_glyf[vn] = ttg
                var_hmtx[vn] = (adv, 0)
                var_cmap[pua_cp] = vn
                var_glyph_count += 1

    fbv = FontBuilder(upm, isTTF=True)
    fbv.setupGlyphOrder(var_order)
    fbv.setupCharacterMap(var_cmap)
    fbv.setupGlyf(var_glyf)
    fbv.setupHorizontalMetrics(var_hmtx)
    fbv.setupHorizontalHeader(ascent=ascent, descent=descent)
    fbv.setupNameTable({
        "familyName": "WBreeze-W4-Variants",
        "styleName": "Regular",
        "version": "Version 3.9",
        "fullName": "WBreeze-W4-Variants Regular",
        "psName": "WBreeze-W4-Variants",
    })
    fbv.setupOS2(sTypoAscender=ascent, sTypoDescender=descent, usWinAscent=ascent, usWinDescent=abs(descent))
    fbv.setupPost()
    var_tt = fbv.font
    var_tt.flavor = "woff2"
    var_out = FONT_OUT / "WBreeze-W4-Variants.woff2"
    var_tt.save(str(var_out))

    # Update WBreeze-W4-Personal.meta.json
    meta_path = FONT_OUT / "WBreeze-W4-Personal.meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta["version"] = "3.9.0"
    meta["glyphCount"] = len(glyph_order)
    meta["cjkCount"] = cjk_count
    meta["asciiCount"] = ascii_count
    meta["woff2Bytes"] = main_out.stat().st_size
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({
        "version": "3.9.0",
        "elapsed_sec": round(time.time() - t0, 2),
        "cjk_count": cjk_count,
        "ascii_count": ascii_count,
        "main_woff2_bytes": main_out.stat().st_size,
        "variant_glyphs": var_glyph_count,
        "variant_woff2_bytes": var_out.stat().st_size,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
