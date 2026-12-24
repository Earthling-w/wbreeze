import { describe, expect, it } from 'vitest';
import {
  removeRedLines,
  rotateCanvas90
} from '../src/engines/paperEngine.js';
import {
  analyzeHandwritingSample,
  deserializeHwfont,
  serializeHwfont,
  suppressBleedThrough
} from '../src/engines/handwritingEngine.js';
import { layoutText } from '../src/engines/layoutEngine.js';
import {
  buildWatermarkPayload,
  embedWatermark,
  extractWatermark
} from '../src/engines/watermarkEngine.js';

const makeImage = (width, height, color = [246, 243, 236]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color[0];
    data[i + 1] = color[1];
    data[i + 2] = color[2];
    data[i + 3] = 255;
  }
  return { data, width, height };
};

const paintRect = (image, x0, y0, width, height, color) => {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
      const index = (y * image.width + x) * 4;
      image.data[index] = color[0];
      image.data[index + 1] = color[1];
      image.data[index + 2] = color[2];
      image.data[index + 3] = 255;
    }
  }
};

const isRed = (data, index) => data[index] > 135 && data[index] - Math.max(data[index + 1], data[index + 2]) > 28;
const isDarkInk = (data, index) => data[index] < 100 && data[index + 1] < 100 && data[index + 2] < 100;

describe('S6 真实翻拍预处理', () => {
  it('rotateCanvas90 宽高互换且像素顺序正确', () => {
    const source = makeImage(2, 1);
    paintRect(source, 0, 0, 1, 1, [10, 20, 30]);
    paintRect(source, 1, 0, 1, 1, [200, 210, 220]);

    const clockwise = rotateCanvas90(source, 1);
    expect(clockwise.width).toBe(1);
    expect(clockwise.height).toBe(2);
    expect([...clockwise.data.slice(0, 4)]).toEqual([10, 20, 30, 255]);
    expect([...clockwise.data.slice(4, 8)]).toEqual([200, 210, 220, 255]);

    const counterclockwise = rotateCanvas90(source, 3);
    expect(counterclockwise.width).toBe(1);
    expect(counterclockwise.height).toBe(2);
    expect([...counterclockwise.data.slice(0, 4)]).toEqual([200, 210, 220, 255]);
    expect([...counterclockwise.data.slice(4, 8)]).toEqual([10, 20, 30, 255]);
  });

  it('removeRedLines 红线清除率 > 90% 且黑字墨量保留率 > 95%', () => {
    const image = makeImage(180, 100);
    paintRect(image, 30, 20, 40, 60, [32, 30, 28]);
    paintRect(image, 110, 20, 40, 60, [196, 62, 52]);

    const beforeRed = [];
    const beforeInk = [];
    for (let i = 0; i < image.data.length; i += 4) {
      if (isRed(image.data, i)) beforeRed.push(i);
      if (isDarkInk(image.data, i)) beforeInk.push(i);
    }
    expect(beforeRed.length).toBeGreaterThan(1000);
    expect(beforeInk.length).toBeGreaterThan(1000);

    const cleaned = removeRedLines(image);
    const afterRed = [];
    let inkKept = 0;
    beforeInk.forEach((index) => {
      if (isDarkInk(cleaned.data, index)) inkKept += 1;
    });
    for (let i = 0; i < cleaned.data.length; i += 4) {
      if (isRed(cleaned.data, i)) afterRed.push(i);
    }

    const redRemoval = 1 - afterRed.length / beforeRed.length;
    const inkRetention = inkKept / beforeInk.length;
    expect(redRemoval).toBeGreaterThan(0.9);
    expect(inkRetention).toBeGreaterThan(0.95);
  });

  it('透字抑制过滤弱灰幽灵字并完整保留深色前景', () => {
    const image = makeImage(180, 100, [248, 246, 241]);
    paintRect(image, 24, 24, 34, 52, [42, 40, 38]);
    paintRect(image, 110, 24, 34, 52, [176, 174, 170]);

    const darkBefore = [];
    const ghostBefore = [];
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i] < 70) darkBefore.push(i);
      if (image.data[i] > 160 && image.data[i] < 200) ghostBefore.push(i);
    }
    expect(darkBefore.length).toBeGreaterThan(500);
    expect(ghostBefore.length).toBeGreaterThan(500);

    const suppressed = suppressBleedThrough(image);
    let darkKept = 0;
    let ghostRemoved = 0;
    darkBefore.forEach((index) => {
      if (suppressed.data[index] < 70) darkKept += 1;
    });
    ghostBefore.forEach((index) => {
      if (suppressed.data[index] > 225) ghostRemoved += 1;
    });

    expect(darkKept / darkBefore.length).toBeGreaterThan(0.99);
    expect(ghostRemoved / ghostBefore.length).toBeGreaterThan(0.9);
    expect(suppressed.suppressed).toBeGreaterThan(500);
  });
});

describe('S6 个人真迹基因与 .hwfont', () => {
  it('新增基因字段在序列化往返中 100% 一致且范围合法', () => {
    const archive = {
      version: '1.0.0',
      exportedAt: '2026-12-08T00:00:00.000Z',
      watermark: 'WBREEZE-LOCAL-V1',
      genes: {
        slantDeg: 4.2,
        strokeWidth: 2.14,
        sizeVariance: 18.6,
        densityRatio: 0.312,
        ligatureTendency: 0.28,
        aspectRatio: 1.18,
        shoulderAngleDeg: 6.2,
        latinSlantDeg: 8.4,
        uniqueGlyphs: 186,
        validGlyphs: 421
      },
      tier: 'many',
      granularity: [],
      wordbank: { script: 'simplified', domain: 'general', level: 'level-1' },
      quota: { tier: 'balanced', variants: 1024, megabytes: 1.2, cpuMs: 0.4 },
      brushParams: { pressure: 0.72, tilt: 0.5, speed: 0.62, inkLoad: 0.78, springBack: 0.44 },
      humanParams: { jitter: 0.35, pause: 0.42, fatigue: 0.28, slant: 0.18, spacing: 0.36 },
      sampleSummary: { pageCount: 20, coverage: 0.82, uniqueGlyphs: 186 }
    };

    const restored = deserializeHwfont(serializeHwfont(archive));
    expect(restored.genes).toEqual(archive.genes);
    expect(restored.genes.aspectRatio).toBeGreaterThanOrEqual(0.85);
    expect(restored.genes.aspectRatio).toBeLessThanOrEqual(1.3);
    expect(restored.genes.shoulderAngleDeg).toBeGreaterThanOrEqual(0);
    expect(restored.genes.shoulderAngleDeg).toBeLessThanOrEqual(10);
  });

  it('真实像素分析产出三项新基因且落在合法范围', () => {
    const image = makeImage(300, 220, [250, 248, 244]);
    paintRect(image, 30, 30, 22, 52, [30, 30, 30]);
    paintRect(image, 80, 34, 20, 48, [34, 32, 30]);
    paintRect(image, 130, 28, 24, 54, [40, 38, 36]);
    paintRect(image, 190, 42, 12, 34, [26, 26, 26]);
    const analysis = analyzeHandwritingSample([image], { pageCount: 20 });
    expect(analysis.genes.aspectRatio).toBeGreaterThanOrEqual(0.85);
    expect(analysis.genes.aspectRatio).toBeLessThanOrEqual(1.3);
    expect(analysis.genes.shoulderAngleDeg).toBeGreaterThanOrEqual(0);
    expect(analysis.genes.shoulderAngleDeg).toBeLessThanOrEqual(10);
    expect(Number.isFinite(analysis.genes.latinSlantDeg)).toBe(true);
  });

  it('三项新基因真实参与 S4 字形宽高与微倾计算', () => {
    const base = layoutText({
      text: '永A1',
      paperTemplate: { type: 'lined', lineSpacing: 40, marginX: 78 },
      forbiddenZones: [],
      handwritingGenes: { aspectRatio: 1, shoulderAngleDeg: 0, latinSlantDeg: 0 }
    });
    const styled = layoutText({
      text: '永A1',
      paperTemplate: { type: 'lined', lineSpacing: 40, marginX: 78 },
      forbiddenZones: [],
      handwritingGenes: { aspectRatio: 1.25, shoulderAngleDeg: 9, latinSlantDeg: 18 }
    });
    const baseCjk = base.pages[0].glyphs[0];
    const styledCjk = styled.pages[0].glyphs[0];
    const baseLatin = base.pages[0].glyphs.find((glyph) => glyph.kind === 'latin');
    const styledLatin = styled.pages[0].glyphs.find((glyph) => glyph.kind === 'latin');

    expect(styledCjk.width).not.toBe(baseCjk.width);
    expect(styledCjk.height).not.toBe(baseCjk.height);
    expect(styledCjk.rotation).not.toBe(baseCjk.rotation);
    expect(styledLatin.rotation).not.toBe(baseLatin.rotation);
    expect(styledCjk.geneAspect).toBe(1.25);
    expect(styledCjk.geneShoulder).toBe(9);
    expect(styledLatin.geneLatinSlant).toBe(18);
  });
});

describe('S6 150 DPI 轻量分享档盲水印', () => {
  it('1754×1239 照片成片仍 100% 保留并可解码盲水印', () => {
    const width = 1754;
    const height = 1239;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 246;
      data[i + 1] = 242;
      data[i + 2] = 236;
      data[i + 3] = 255;
    }
    const payload = buildWatermarkPayload('2026-12-08T10:30:00.000Z');
    embedWatermark({ data, width, height }, { payload });
    const extracted = extractWatermark({ data, width, height });
    expect(extracted.found).toBe(true);
    expect(extracted.payload).toBe(payload);
    expect(extracted.timestamp).toBe('2026-12-08T10:30:00.000Z');
  });
});
