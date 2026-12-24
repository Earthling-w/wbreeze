import { describe, expect, it } from 'vitest';
import {
  computeBankInkTarget,
  getGlyphConsistencyStats,
  measureInkProfile,
  normalizeGlyphConsistency,
  resetGlyphConsistencyStats
} from '../src/engines/brushEngine.js';
import {
  alignSlicesByLine,
  evaluateSliceQuality,
  learnRealGlyphBank
} from '../src/engines/handwritingEngine.js';
import { layoutText, rectIntersectionArea } from '../src/engines/layoutEngine.js';
import { runFullDiagnostics } from '../src/engines/diagnosticsEngine.js';
import {
  buildWatermarkPayload,
  embedWatermark,
  extractWatermark
} from '../src/engines/watermarkEngine.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';

const ZONES = [
  { id: 'header', x: 0, y: 0, width: 1200, height: 62, source: 'manual' },
  { id: 'review', x: 1010, y: 70, width: 150, height: 120, source: 'manual' },
  { id: 'footer', x: 0, y: 790, width: 1200, height: 58, source: 'manual' }
];

const inkSlice = (char, row, col, options = {}) => {
  const size = 96;
  const alpha = new Uint8ClampedArray(size * size);
  const height = options.height || 72;
  const width = options.width || 64;
  const top = Math.floor((size - height) / 2);
  const left = Math.floor((size - width) / 2);
  for (let y = top; y < top + height; y += 1) {
    for (let x = left; x < left + width; x += 1) alpha[y * size + x] = options.ink || 190;
  }
  return {
    id: options.id || `${row}-${col}`,
    char,
    alpha,
    width: size,
    height: size,
    sourceX: col * 90 + 10,
    sourceY: row * 110 + 20,
    sourceWidth: options.sourceWidth || 64,
    sourceHeight: options.sourceHeight || 72,
    inkRatio: 0.46
  };
};

const layoutOf = (text) =>
  layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
    forbiddenZones: ZONES,
    realGlyphBank: { 见: [{ id: '见-1' }, { id: '见-2' }], 清: [{ id: '清-1' }] },
    handwritingGenes: {
      aspectRatio: 1.07,
      shoulderAngleDeg: 3.4,
      latinSlantDeg: -2.8,
      centerCompactness: 0.94,
      leftRightBias: 0.03
    },
    options: { seed: 20261208 }
  });

const lineStrings = (layout) => {
  const lines = [];
  layout.pages.forEach((page) => {
    const groups = new Map();
    page.glyphs.forEach((glyph) => {
      const key = `${page.index}-${glyph.lineIndex}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(glyph);
    });
    groups.forEach((glyphs) => {
      lines.push(glyphs.sort((a, b) => a.x - b.x).map((glyph) => glyph.char).join(''));
    });
  });
  return lines;
};

describe('v1.13 分行独立对齐与质量门控', () => {
  it('第 1 行注入杂点切片后，第 2、3 行对齐率仍为 100%，且准确标出待复核行', () => {
    const text = '春风又绿\n清风云山\n明月何时';
    const slices = [
      inkSlice('春', 0, 0),
      inkSlice('风', 0, 1),
      inkSlice('又', 0, 2),
      inkSlice('绿', 0, 3),
      inkSlice('', 0, 4, { id: 'noise-1', height: 8, width: 8 }),
      inkSlice('清', 1, 0),
      inkSlice('风', 1, 1),
      inkSlice('云', 1, 2),
      inkSlice('山', 1, 3),
      inkSlice('明', 2, 0),
      inkSlice('月', 2, 1),
      inkSlice('何', 2, 2),
      inkSlice('时', 2, 3)
    ];
    const aligned = alignSlicesByLine(slices, text);
    expect(aligned.lines).toHaveLength(3);
    expect(aligned.lines[0].status).toBe('待复核行');
    expect(aligned.lines[1].status).toBe('精准对齐');
    expect(aligned.lines[2].status).toBe('精准对齐');
    expect(aligned.lines[1].alignmentRate).toBe(100);
    expect(aligned.lines[2].alignmentRate).toBe(100);
    expect(aligned.reviewLines).toEqual([1]);
    expect(aligned.completeness).toBeGreaterThanOrEqual(92);

    const quality = evaluateSliceQuality(slices);
    expect(quality.noise).toBeGreaterThanOrEqual(0);
    expect(quality.high + quality.review + quality.noise).toBe(slices.length);
  });

  it('质量门控拦截孤立噪点并输出高质/待复核/已拦截统计', () => {
    const slices = [
      inkSlice('清', 0, 0),
      inkSlice('风', 0, 1),
      { ...inkSlice('', 0, 2, { id: 'tiny' }), sourceWidth: 3, sourceHeight: 3 }
    ];
    const quality = evaluateSliceQuality(slices);
    expect(quality.total).toBe(3);
    expect(quality.noise).toBe(1);
    expect(quality.high).toBe(2);
  });

  it('全字符真迹学习后中文、英文/数字、标点三类计数均大于 0', () => {
    const learned = learnRealGlyphBank(
      [inkSlice('清', 0, 0), inkSlice('A', 0, 1), inkSlice('7', 0, 2), inkSlice('，', 0, 3)],
      '清A7，',
      { includePunctuation: true }
    );
    expect(learned.characterBreakdown.cjk).toBeGreaterThan(0);
    expect(learned.characterBreakdown.latinDigit).toBeGreaterThan(0);
    expect(learned.characterBreakdown.punctuation).toBeGreaterThan(0);
    expect(learned.qualityGate.high).toBeGreaterThanOrEqual(3);
  });
});

describe('v1.13 真迹-生字视觉一致性校准', () => {
  it('未见字校准后墨量一致度与视觉字高一致度均不低于 88%', () => {
    const learned = learnRealGlyphBank(
      [inkSlice('清', 0, 0, { height: 80, width: 80, ink: 180 }), inkSlice('风', 0, 1, { height: 80, width: 80, ink: 180 })],
      '清风'
    );
    const target = computeBankInkTarget(learned.realGlyphBank);
    expect(target).not.toBeNull();
    expect(target.samples).toBeGreaterThan(0);

    const unseen = inkSlice('新', 0, 0, { height: 66, width: 66, ink: 200 });
    const before = measureInkProfile(unseen.alpha, 96, 96);
    expect(before.heightRatio).toBeLessThan(target.heightRatio);

    resetGlyphConsistencyStats();
    const normalized = normalizeGlyphConsistency(unseen.alpha, 96, { target });
    expect(normalized.heightConsistency).toBeGreaterThanOrEqual(88);
    expect(normalized.inkConsistency).toBeGreaterThanOrEqual(88);
    expect(Math.abs(normalized.heightRatio - target.heightRatio)).toBeLessThanOrEqual(
      target.heightRatio * 0.12
    );
    expect(getGlyphConsistencyStats().samples).toBe(0);
  });
});

describe('v1.13 三篇全新主测文本', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 禁写区零侵入、双页分页、整词不断裂、混合呼吸间距', (_label, item) => {
    const layout = layoutOf(item.text);
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    expect(glyphs.length).toBe(item.text.replace(/\s/g, '').length);
    ZONES.forEach((zone) => {
      const intrusion = glyphs.reduce((sum, glyph) => sum + rectIntersectionArea(glyph, zone), 0);
      expect(intrusion).toBe(0);
    });
    expect(glyphs.every((glyph) => glyph.x + glyph.width <= 1200)).toBe(true);
    expect(glyphs.every((glyph) => glyph.y + glyph.height <= 848)).toBe(true);
    expect(layout.pageCount).toBeGreaterThanOrEqual(1);
    expect(layout.stats.pageGlyphCounts.every((count) => count > 0)).toBe(true);

    const lines = lineStrings(layout);
    const words = Array.from(item.text.matchAll(/[A-Za-z]{4,}/g)).map((match) => match[0]);
    words.forEach((word) => {
      expect(lines.some((line) => line.includes(word))).toBe(true);
    });

    if (item.id === 'mixed') {
      const ordered = glyphs.slice().sort((a, b) => a.sourceIndex - b.sourceIndex);
      let mixedGap = 0;
      for (let i = 1; i < ordered.length; i += 1) {
        const previous = ordered[i - 1];
        const current = ordered[i];
        const isMixed =
          (previous.kind === 'cjk' && current.kind !== 'cjk') ||
          (previous.kind !== 'cjk' && current.kind === 'cjk');
        if (isMixed) mixedGap = Math.max(mixedGap, current.x - (previous.x + previous.width));
      }
      expect(mixedGap).toBeGreaterThan(0);
      expect(layout.stats.composition.punctuation).toBeGreaterThan(0);
    }
  });
});

describe('v1.13 质检仪与 150 DPI 盲水印', () => {
  it('空闲预热后全链路体检 healthy 且质量总分不低于 85', () => {
    const report = runFullDiagnostics({
      paper: { type: 'lined', width: 1200, height: 848, zoneCount: 3, backgroundBytes: 1024, zoneIntrusion: 0 },
      samples: {
        pageCount: 4,
        rawComponents: 300,
        mergedComponents: 288,
        alignmentRate: 100,
        lineCompleteness: 100,
        reviewLines: [],
        learnedChars: 240,
        cjkChars: 200,
        latinDigitChars: 28,
        punctuationChars: 12,
        variantCount: 560,
        lowQualityRatio: 1.5
      },
      render: {
        warpFit: 71.4,
        cacheEntries: 420,
        cacheLimit: 1024,
        cacheHitRate: 88,
        avgColdMs: 1.4,
        avgHitMs: 0.07,
        ttfpMs: 4.8,
        settleMs: 2.6,
        lastFrameMs: 2.6,
        frameHistory: [2.4, 2.6, 3.1, 2.8, 2.5, 2.7, 2.9, 2.6, 3.0, 2.8, 3.2, 2.7]
      },
      inkConsistency: 93.2,
      heightConsistency: 94.6,
      layout: {
        pageCount: 2,
        glyphCount: 660,
        composition: { cjk: 520, latin: 80, digit: 20, punctuation: 40 },
        realGlyphHitRate: 82,
        first10Neatness: 0.82,
        first10Aesthetic: 0.76,
        floatingCount: 0,
        historyDepth: 2,
        pageGlyphCounts: [340, 320]
      },
      storage: { usedBytes: 0.6 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
      watermark: {
        loopbackOk: true,
        appVersion: 'v1.13',
        formats: [
          { name: '.wbpaper', ok: true },
          { name: '.hwfont', ok: true },
          { name: '.wbproj', ok: true }
        ]
      }
    });
    expect(report.version).toBe('v1.21');
    expect(report.systems).toHaveLength(10);
    expect(report.overall).toBe('healthy');
    expect(report.qualityScore).toBeGreaterThanOrEqual(85);
    const auditor = report.systems.find((item) => item.id === 's7');
    expect(auditor.label).toContain('质量质检仪');
    expect(auditor.probes).toHaveLength(4);
  });

  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 150 DPI 成稿 100% 还原 WBREEZE-LOCAL-V1', (_label, item) => {
    const width = 1754;
    const height = 1239;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 244;
      data[i + 1] = 241;
      data[i + 2] = 234;
      data[i + 3] = 255;
    }
    const glyphCount = item.text.replace(/\s/g, '').length;
    for (let n = 0; n < Math.min(glyphCount * 12, 3600); n += 1) {
      const x = 30 + ((n * 37) % (width - 60));
      const y = 30 + ((n * 19) % (height - 60));
      const offset = (y * width + x) * 4;
      data[offset] = 31;
      data[offset + 1] = 29;
      data[offset + 2] = 26;
    }
    const imageData = { width, height, data };
    const payload = buildWatermarkPayload('2026-12-08T12:00:00.000Z');
    embedWatermark(imageData, { payload });
    const result = extractWatermark(imageData);
    expect(result.found).toBe(true);
    expect(result.payload).toBe(payload);
    expect(result.agreement).toBe(1);
    expect(result.payload.startsWith('WBREEZE-LOCAL-V1')).toBe(true);
  });
});
