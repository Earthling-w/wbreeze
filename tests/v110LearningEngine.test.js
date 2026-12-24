import { describe, expect, it } from 'vitest';
import {
  alignSlicesToText,
  deserializeHwfont,
  learnRealGlyphBank,
  normalizeLearningText,
  serializeHwfont
} from '../src/engines/handwritingEngine.js';
import {
  applyGridWarpToAlpha,
  computeGridWarpField,
  gridWarpFieldStrength,
  packGlyphAlpha,
  unpackGlyphAlpha
} from '../src/engines/brushEngine.js';
import { layoutText } from '../src/engines/layoutEngine.js';

const SIZE = 96;

const makeAlpha = (paint) => {
  const alpha = new Uint8ClampedArray(SIZE * SIZE);
  paint(alpha);
  return alpha;
};

const paintRect = (alpha, x0, y0, width, height, value = 220) => {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
      alpha[y * SIZE + x] = value;
    }
  }
};

const slice = (id, alpha, char = '') => ({
  id,
  char,
  width: SIZE,
  height: SIZE,
  alpha,
  data: new Uint8ClampedArray(SIZE * SIZE * 4),
  sourceWidth: 24,
  sourceHeight: 24,
  inkRatio: 0.1
});

describe('v1.10 真迹原字库对齐学习', () => {
  it('按阅读顺序将切片与去标点文字逐字绑定，同字自动归入多变体池', () => {
    expect(normalizeLearningText('春， 风。又绿！江2')).toEqual(['春', '风', '又', '绿', '江', '2']);
    const slices = ['春', '春', '又', '绿'].map((char, index) =>
      slice(`s-${index}`, makeAlpha((alpha) => paintRect(alpha, 28, 28, 40, 40, 200 + index)), char)
    );
    const aligned = alignSlicesToText(
      slices.map((item) => ({ ...item, char: '' })),
      '春，春。又绿'
    );
    expect(aligned.bindings.map((item) => item.char)).toEqual(['春', '春', '又', '绿']);
    expect(aligned.matched).toBe(4);

    const learned = learnRealGlyphBank(
      slices.map((item) => ({ ...item, char: '' })),
      '春，春。又绿',
      {
        baseMasks: {
          春: makeAlpha((alpha) => paintRect(alpha, 30, 30, 36, 36)),
          又: makeAlpha((alpha) => paintRect(alpha, 30, 30, 36, 36)),
          绿: makeAlpha((alpha) => paintRect(alpha, 30, 30, 36, 36))
        }
      }
    );
    expect(learned.realGlyphBank['春']).toHaveLength(2);
    expect(learned.realGlyphBank['又']).toHaveLength(1);
    expect(learned.variantCount).toBe(4);
    expect(learned.alignment.matched).toBe(4);
  });

  it('RLE 墨量压缩可无损还原 96×96 真迹切片', () => {
    const alpha = makeAlpha((bitmap) => {
      paintRect(bitmap, 14, 20, 8, 56);
      paintRect(bitmap, 14, 20, 58, 8);
      paintRect(bitmap, 14, 68, 58, 8);
    });
    const packed = packGlyphAlpha(alpha);
    const restored = unpackGlyphAlpha(packed, SIZE, SIZE);
    expect(packed.startsWith('R1:')).toBe(true);
    expect([...restored]).toEqual([...alpha]);
  });
});

describe('v1.10 九宫格结构变形场', () => {
  it('从样本质心差拟合 3×3 变形场，并把基底笔画迁移到用户扛肩方向', () => {
    const base = makeAlpha((alpha) => {
      paintRect(alpha, 18, 6, 16, 16);
      paintRect(alpha, 18, 64, 16, 16);
    });
    const user = makeAlpha((alpha) => {
      paintRect(alpha, 38, 6, 16, 16);
      paintRect(alpha, 18, 64, 16, 16);
    });
    const field = computeGridWarpField([{ user, base, width: SIZE, height: SIZE }]);
    expect(field).toHaveLength(9);
    expect(gridWarpFieldStrength(field)).toBeGreaterThan(0);

    const warped = applyGridWarpToAlpha(base, SIZE, SIZE, field);
    const topCentroid = (bitmap) => {
      let mass = 0;
      let sum = 0;
      for (let y = 0; y < 40; y += 1) {
        for (let x = 0; x < SIZE; x += 1) {
          const value = bitmap[y * SIZE + x];
          mass += value;
          sum += x * value;
        }
      }
      return mass ? sum / mass : 0;
    };
    expect(topCentroid(warped)).toBeGreaterThan(topCentroid(base) + 4);
    expect(warped).toHaveLength(SIZE * SIZE);
  });
});

describe('v1.10 S4 真迹优先渲染', () => {
  it('命中真迹库时优先使用真实变体，且相邻同字不复用同一变体', () => {
    const realGlyphBank = {
      春: [{ id: '春-1' }, { id: '春-2' }, { id: '春-3' }]
    };
    const layout = layoutText({
      text: '春春春风',
      paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
      realGlyphBank,
      handwritingGenes: { aspectRatio: 1.07, shoulderAngleDeg: 3.4 },
      options: { seed: 20261208 }
    });
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    const springs = glyphs.filter((glyph) => glyph.char === '春');
    expect(springs).toHaveLength(3);
    expect(springs.every((glyph) => glyph.hasRealGlyph)).toBe(true);
    expect(springs[0].realVariant).not.toBe(springs[1].realVariant);
    expect(springs[1].realVariant).not.toBe(springs[2].realVariant);
    expect(glyphs.find((glyph) => glyph.char === '风').hasRealGlyph).toBe(false);
    expect(layout.stats.realGlyphHits).toBe(3);
  });
});

describe('v1.10 .hwfont 真迹档案兼容', () => {
  const archive = {
    format: 'WBREEZE-HWFONT-V1',
    version: '1.1.0',
    exportedAt: '2026-12-08T00:00:00.000Z',
    watermark: 'WBREEZE-LOCAL-V1',
    genes: {
      slantDeg: 5.2,
      strokeWidth: 2.8,
      sizeVariance: 9.1,
      densityRatio: 0.24,
      ligatureTendency: 0.18,
      uniqueGlyphs: 186,
      validGlyphs: 420
    },
    tier: 'medium',
    granularity: [],
    wordbank: { script: 'simplified', domain: 'general', level: 'level-1' },
    quota: { tier: 'balanced', variants: 28605, megabytes: 2.91, cpuMs: 0.78 },
    brushParams: { pressure: 0.72, tilt: 0.5, speed: 0.62, inkLoad: 0.78, springBack: 0.44 },
    humanParams: { jitter: 0.35, pause: 0.42, fatigue: 0.28, slant: 0.18, spacing: 0.36 },
    sampleSummary: { pageCount: 12, coverage: 0.66, uniqueGlyphs: 186 }
  };

  it('新版真迹字库与变形场可序列化、反序列化一致', () => {
    const alpha = makeAlpha((bitmap) => paintRect(bitmap, 26, 26, 44, 44));
    const realGlyphBank = {
      春: [
        {
          id: '春-1',
          width: SIZE,
          height: SIZE,
          data: packGlyphAlpha(alpha),
          sourceWidth: 24,
          sourceHeight: 24,
          inkRatio: 0.2,
          variant: 0
        }
      ]
    };
    const gridWarpField = Array.from({ length: 9 }, (_, index) => ({
      dx: (index % 3) * 0.002,
      dy: 0.001
    }));
    const restored = deserializeHwfont(
      serializeHwfont({ ...archive, realGlyphBank, gridWarpField, hvWidthRatio: 1.12, edgeCrispness: 0.68 })
    );
    expect(restored.realGlyphBank).toEqual(realGlyphBank);
    expect(restored.gridWarpField).toEqual(gridWarpField);
    expect(restored.hvWidthRatio).toBe(1.12);
    expect(restored.edgeCrispness).toBe(0.68);
  });

  it('旧版无真迹字段的 .hwfont 仍可导入且不产生空字段', () => {
    const restored = deserializeHwfont(serializeHwfont(archive));
    expect(restored.genes.slantDeg).toBe(5.2);
    expect(restored.realGlyphBank).toBeUndefined();
    expect(restored.gridWarpField).toBeUndefined();
  });
});
