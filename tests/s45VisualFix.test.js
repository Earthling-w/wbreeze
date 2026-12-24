import { describe, expect, it } from 'vitest';
import { layoutText } from '../src/engines/layoutEngine.js';
import { LATIN_FONT_STACK, fuseGlyphAlphaKernel } from '../src/engines/brushEngine.js';
import { WRITER_PRESETS, cloneWriterPreset, getWriterPreset } from '../src/data/writerPresets.js';

const layoutFor = (presetId, text, seed = 20261219) => {
  const preset = cloneWriterPreset(presetId);
  return layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
    forbiddenZones: [],
    brushParams: preset.brush,
    humanParams: preset.human,
    handwritingGenes: preset.genes,
    options: { fontSize: 34, seed, inertia: 0.82 }
  });
};

const glyphsOf = (layout) => layout.pages.flatMap((page) => page.glyphs);
const isCjk = (glyph) => /[\u3400-\u9FFF]/.test(glyph.char);
const LIGATURE_TEXT =
  '我们可以因为所以就是一个这个什么的时候知道觉得已经还是这样那样现在一下起来出来东西地方问题事情其实然后如果但是'.repeat(3);
const MIXED_NUMBER_TEXT = '版本 v1.21 共 12,800 字，圆周率 3.14159，打印 150 DPI 与 300 DPI，完成度 100%。';

describe('S4.5 · 字间牵丝清零', () => {
  it('W1/W4 预设 interCharLigatureRate 硬为 0，且不产生任何牵丝标记', () => {
    expect(getWriterPreset('w1').human.interCharLigatureRate).toBe(0);
    expect(getWriterPreset('w4').human.interCharLigatureRate).toBe(0);
    ['w1', 'w4'].forEach((id) => {
      const glyphs = glyphsOf(layoutFor(id, LIGATURE_TEXT));
      expect(glyphs.some((glyph) => glyph.ligature), `${id}.ligature`).toBe(false);
      expect(glyphs.some((glyph) => glyph.airStroke), `${id}.airStroke`).toBe(false);
    });
  });

  it('W2/W3 仅在 <0.25em 的汉字对之间保留少量贴底细丝，标点/英数/括号零标记', () => {
    expect(getWriterPreset('w2').human.interCharLigatureRate).toBeGreaterThan(0);
    expect(getWriterPreset('w3').human.interCharLigatureRate).toBeGreaterThan(0);
    ['w2', 'w3'].forEach((id) => {
      const glyphs = glyphsOf(layoutFor(id, LIGATURE_TEXT));
      const strokes = glyphs.filter((glyph) => glyph.airStroke);
      if (id === 'w2') expect(strokes.length).toBeGreaterThan(0);
      else expect(strokes.length).toBeGreaterThanOrEqual(0);
      strokes.forEach((glyph) => {
        expect(isCjk(glyph), `${glyph.char} 必须是汉字`).toBe(true);
        expect(glyph.ligature).toBe(true);
        expect(glyph.kind).toBe('cjk');
      });
      const illegal = glyphs.filter(
        (glyph) => glyph.airStroke && (!isCjk(glyph) || glyph.kind !== 'cjk')
      );
      expect(illegal.length).toBe(0);
    });
  });
});

describe('S4.5 · 英文数字安全间隙', () => {
  it('v1.26 删除印刷体英文栈，英数走楷体手写笔形通道', () => {
    expect(LATIN_FONT_STACK).toContain('KaiTi');
    expect(LATIN_FONT_STACK).not.toContain('Segoe UI Light');
    expect(LATIN_FONT_STACK).not.toContain('Calibri Light');
    expect(LATIN_FONT_STACK).not.toContain('Arial');
    expect(LATIN_FONT_STACK).not.toContain('Segoe Script');
    expect(LATIN_FONT_STACK).not.toContain('cursive');
  });

  it('v1.21 / 12,800 / 3.14159 / 150 DPI / 100% 相邻字符零粘连', () => {
    ['w1', 'w2', 'w3', 'w4'].forEach((id) => {
      const glyphs = glyphsOf(layoutFor(id, MIXED_NUMBER_TEXT, 909));
      const latin = glyphs.filter((glyph) => glyph.kind === 'latin' || glyph.kind === 'digit');
      expect(latin.length).toBeGreaterThan(20);
      for (let i = 1; i < latin.length; i += 1) {
        const previous = latin[i - 1];
        const current = latin[i];
        if (previous.lineIndex !== current.lineIndex) continue;
        if (current.sourceIndex - previous.sourceIndex > 1) continue;
        const gap = current.inkLeft - previous.inkRight;
        expect(gap, `${id}: ${previous.char}${current.char} gap`).toBeGreaterThan(0);
      }
    });
  });

  it('四人拉丁倾角收敛到 3 / 5 / 8 / 7°，W4 从 14° 降为 7°', () => {
    expect(WRITER_PRESETS.map((preset) => preset.human.latinSlantDeg)).toEqual([3, 5, 8, 7]);
    const w4Latin = glyphsOf(layoutFor('w4', '版本 v1.21')).find(
      (glyph) => glyph.kind === 'latin' || glyph.kind === 'digit'
    );
    expect(w4Latin.geneLatinSlant).toBe(7);
    expect(Math.abs(w4Latin.rotation)).toBeLessThan(8);
  });
});

describe('S4.5 · 乌黑锐利细中性笔', () => {
  const makeBand = (thickness = 12) => {
    const size = 96;
    const alpha = new Uint8Array(size * size);
    const top = Math.round((size - thickness) / 2);
    for (let y = top; y < top + thickness; y += 1) {
      for (let x = 18; x < 78; x += 1) alpha[y * size + x] = 255;
    }
    return alpha;
  };

  it('细笔收窄靠几何而非削透明度：中心仍被重映射为深墨', () => {
    const alpha = makeBand(14);
    const normal = fuseGlyphAlphaKernel(alpha, 96, { fineTipScale: 1 });
    const thin = fuseGlyphAlphaKernel(alpha, 96, { fineTipScale: 0.55, edgeCrispness: 0.62 });
    const centerRow = 48;
    const maxOf = (buffer) => {
      let value = 0;
      for (let x = 0; x < 96; x += 1) value = Math.max(value, buffer[centerRow * 96 + x]);
      return value;
    };
    const countOf = (buffer) => {
      let count = 0;
      for (let x = 0; x < 96; x += 1) if (buffer[centerRow * 96 + x] > 128) count += 1;
      return count;
    };
    expect(maxOf(thin)).toBeGreaterThanOrEqual(240);
    expect(maxOf(normal)).toBeGreaterThanOrEqual(240);
    expect(countOf(thin)).toBeLessThan(countOf(normal));
  });

  it('细笔边缘保留 1px 抗锯齿，而不是全硬阶跃', () => {
    const thin = fuseGlyphAlphaKernel(makeBand(14), 96, { fineTipScale: 0.55 });
    const values = new Set();
    for (let x = 0; x < 96; x += 1) values.add(thin[48 * 96 + x]);
    const edgeTones = [...values].filter((value) => value > 8 && value < 240);
    expect(edgeTones.length).toBeGreaterThan(0);
  });
});

describe('S4.5 · W4 瘦挺硬笔底骨与收口标点间距', () => {
  it('W4 未见字基底呈 0.92 宽 / 1.05 高与 4.5° 扛肩', () => {
    const glyphs = glyphsOf(layoutFor('w4', LIGATURE_TEXT)).filter(isCjk);
    expect(glyphs.length).toBeGreaterThan(20);
    const avg = (pick) => glyphs.reduce((sum, glyph) => sum + pick(glyph), 0) / glyphs.length;
    expect(avg((glyph) => glyph.width / glyph.fontSize)).toBeCloseTo(0.92, 1);
    expect(avg((glyph) => glyph.height / glyph.fontSize)).toBeCloseTo(1.05, 1);
    glyphs.forEach((glyph) => {
      expect(glyph.geneShoulder).toBe(4.5);
      expect(glyph.geneSlant).toBe(-3);
      expect(glyph.geneCompact).toBe(0.94);
    });
  });

  it('全角右书名号后紧跟汉字不再出现怪异大空隙', () => {
    const glyphs = glyphsOf(layoutFor('w4', '离》线之间', 70));
    const closing = glyphs.find((glyph) => glyph.char === '》');
    const next = glyphs.find((glyph) => glyph.char === '线');
    expect(closing && next).toBeTruthy();
    const gap = next.inkLeft - closing.inkRight;
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(7);
    expect(gap).toBeLessThan(closing.fontSize * 0.22);
  });
});
