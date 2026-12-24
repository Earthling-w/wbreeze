import { describe, expect, it } from 'vitest';
import variantData from '../src/assets/fonts/WBreeze-W4-Variants.json';
import {
  computeRealGlyphHitRate,
  getVariantMeta,
  hasRealGlyph,
  pickVariantChar
} from '../src/engines/personalFont.js';

describe('v1.30 真迹多态字库', () => {
  it('变体映射表覆盖足量汉字与 ASCII', () => {
    const chars = Object.keys(variantData.variants);
    expect(variantData.version).toBe('3.9.0');
    expect(chars.length).toBeGreaterThan(200);
    /* 高频汉字与英数都必须有变体，否则同字不同态无从谈起。 */
    expect(chars.some((ch) => /[\u4e00-\u9fff]/.test(ch))).toBe(true);
    expect(chars.some((ch) => /[A-Za-z0-9]/.test(ch))).toBe(true);
    chars.slice(0, 50).forEach((ch) => {
      expect(Array.isArray(variantData.variants[ch])).toBe(true);
      expect(variantData.variants[ch].length).toBeGreaterThan(0);
    });
  });

  it('真迹字符表非空（数据层完整，运行时按开关加载）', () => {
    expect(variantData.realChars.length).toBeGreaterThan(100);
    expect(variantData.realChars.includes('的')).toBe(true);
    /* v1.33：字库默认不内联，命中率在字库缺省时安全返回 0，不抛错。 */
    const rate = computeRealGlyphHitRate('的一是在不了有和人这中大为上个国我以要他时来用们');
    expect(rate).toBeGreaterThanOrEqual(0);
    expect(rate).toBeLessThanOrEqual(1);
  });

  it('变体字库未加载时安全返回空串，不抛错', () => {
    expect(pickVariantChar('的', 3)).toBe('');
    const meta = getVariantMeta();
    expect(meta.chars).toBeGreaterThanOrEqual(0);
    expect(variantData.variants['的'].length).toBeGreaterThan(0);
  });
});
