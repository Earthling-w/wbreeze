import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { punctuationMarkGeometry } from '../src/engines/brushEngine.js';
import {
  PERSONAL_FONT_FAMILY,
  hasPersonalFontAsset,
  isPersonalFontReady
} from '../src/engines/personalFont.js';

const root = resolve(process.cwd());
const fontPath = resolve(root, 'src/assets/fonts/WBreeze-W4-Personal.woff2');
const metaPath = resolve(root, 'src/assets/fonts/WBreeze-W4-Personal.meta.json');

const TEST_TEXT = '科研记录 WBreeze v1.21 本次排版共 12,800 字，圆周率 3.14159，打印 150 DPI 与 300 DPI，完成度 100%。书写测试：清风徐来，水波不兴。离》线之间，笔墨自成。';
const ARTICLES = '的了一是在不有人这中大为上个国我以要他时来';

describe('S4.7 · 个人字库资产', () => {
  it('woff2 存在且体积 ≤ 3.5 MB', () => {
    const size = statSync(fontPath).size;
    expect(size).toBeGreaterThan(10_000);
    expect(size).toBeLessThanOrEqual(3.5 * 1024 * 1024);
    const magic = readFileSync(fontPath).subarray(0, 4).toString('ascii');
    expect(magic).toBe('wOF2');
  });

  it('测试句与高频字 100% 命中 cmap，无 .notdef', () => {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    const covered = new Set(meta.codepoints || []);
    const missing = [...new Set(TEST_TEXT + ARTICLES)]
      .filter((char) => !/\s/.test(char))
      .filter((char) => !covered.has(char.codePointAt(0)));
    expect(missing).toEqual([]);
    expect(meta.glyphs).toBeGreaterThanOrEqual(100);
  });

  it('字体族名与加载器导出稳定', () => {
    expect(PERSONAL_FONT_FAMILY).toBe('WBreeze-W4-Personal');
    expect(typeof hasPersonalFontAsset).toBe('function');
    expect(isPersonalFontReady()).toBe(false);
  });
});

describe('S4.7 · 小数点与逗号精修', () => {
  it('小数点直径 0.09–0.11em 且核心实墨', () => {
    const dot = punctuationMarkGeometry('.', 40);
    expect(dot.shape).toBe('dot');
    expect(dot.diameterEm).toBeGreaterThanOrEqual(0.09);
    expect(dot.diameterEm).toBeLessThanOrEqual(0.11);
    expect(dot.radiusPx).toBeCloseTo(0.0525 * 40, 5);
  });

  it('逗号短撇尾长 0.24em、线宽 ≥2.1px', () => {
    const comma = punctuationMarkGeometry(',', 40);
    expect(comma.shape).toBe('comma');
    expect(comma.tail[2].y / 40).toBeCloseTo(0.24, 2);
    expect(comma.lineWidthPx).toBeGreaterThanOrEqual(2.1);
  });
});
