import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getGlyphCacheStats } from '../src/engines/brushEngine.js';
import {
  getVariantMeta,
  hasPersonalFontAsset,
  hasVariantFont
} from '../src/engines/personalFont.js';

const root = resolve(process.cwd());
const fontsDir = resolve(root, 'src/assets/fonts');
const mainWoff2 = resolve(fontsDir, 'WBreeze-W4-Personal.woff2');
const mainMetaPath = resolve(fontsDir, 'WBreeze-W4-Personal.meta.json');
const varWoff2 = resolve(fontsDir, 'WBreeze-W4-Variants.woff2');
const varJsonPath = resolve(fontsDir, 'WBreeze-W4-Variants.json');

describe('v3.5 · 真笔画中轴重构与极致瘦身/性能守门', () => {
  it('W4-Personal v3.5 为合法精简 WOFF2（<=900KB），覆盖全 62 英数 + ≥3,700 中文且无路径泄漏', () => {
    const size = statSync(mainWoff2).size;
    expect(size).toBeGreaterThan(200_000);
    expect(size).toBeLessThanOrEqual(700 * 1024);
    expect(readFileSync(mainWoff2).subarray(0, 4).toString('ascii')).toBe('wOF2');

    const raw = readFileSync(mainMetaPath, 'utf8');
    expect(raw).not.toMatch(/C:\\Users\\/i);
    const meta = JSON.parse(raw);
    expect(meta.version).toBe('3.9.0');
    expect(meta.cjkGlyphs).toBeGreaterThanOrEqual(3700);
    expect(meta.asciiGlyphs).toBeGreaterThanOrEqual(90);
    expect(meta.dna?.slant_deg).toBeGreaterThanOrEqual(5);
    expect(meta.dna?.slant_deg).toBeLessThanOrEqual(14);

    const covered = new Set(meta.codepoints || []);
    const allAlnum = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789%.,+-=/:()!?@#&';
    const missing = Array.from(allAlnum).filter((ch) => !covered.has(ch.codePointAt(0)));
    expect(missing).toEqual([]);
  });

  it('W4-Variants v3.5 零错字干净多态字库（<=220KB）覆盖 62 英数与高频汉字', () => {
    const size = statSync(varWoff2).size;
    expect(size).toBeGreaterThan(50_000);
    expect(size).toBeLessThanOrEqual(180 * 1024);
    expect(readFileSync(varWoff2).subarray(0, 4).toString('ascii')).toBe('wOF2');

    const raw = readFileSync(varJsonPath, 'utf8');
    expect(raw).not.toMatch(/C:\\Users\\/i);
    const data = JSON.parse(raw);
    expect(data.version).toBe('3.9.0');
    expect(data.charsWithVariants).toBeGreaterThanOrEqual(500);
    expect(data.totalVariantGlyphs).toBeGreaterThanOrEqual(1000);

    for (const ch of ['的', '三', '声', '它', '次', 'W', 'B', 'e', '0', '3', '9']) {
      expect(Array.isArray(data.variants[ch]), `缺少变体: ${ch}`).toBe(true);
      expect(data.variants[ch].length).toBeGreaterThanOrEqual(2);
    }
  });

  it('v3.5 彻底清除冗余 .woff 副本且有界缓存上限 <= 256', () => {
    const legacyWoff = readdirSync(fontsDir).filter((f) => f.endsWith('.woff'));
    expect(legacyWoff).toEqual([]);
    expect(getGlyphCacheStats().limit).toBeLessThanOrEqual(256);
    expect(hasPersonalFontAsset('w4')).toBe(true);
    expect(hasVariantFont()).toBe(true);
    const meta = getVariantMeta();
    expect(meta.version).toBe('3.9.0');
    expect(meta.chars).toBeGreaterThanOrEqual(500);
  });
});
