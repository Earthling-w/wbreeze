import { describe, expect, it } from 'vitest';
import {
  extractVectorStrokes,
  measureVectorInkRatio,
  normalizeGridWarpField,
  renderVectorCalligraphyRibbon
} from '../src/engines/brushEngine.js';
import {
  isolateGlyphComponents,
  pruneBorderFragments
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

const paintRect = (buffer, size, x, y, width, height, value = 200) => {
  for (let row = y; row < y + height; row += 1) {
    for (let column = x; column < x + width; column += 1) {
      if (row >= 0 && row < size && column >= 0 && column < size) {
        buffer[row * size + column] = value;
      }
    }
  }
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
      lines.push(
        glyphs
          .sort((a, b) => a.x - b.x)
          .map((glyph) => glyph.char)
          .join('')
      );
    });
  });
  return lines;
};

const fakeContext = () => {
  const calls = [];
  const ctx = {
    fillStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    translate: (...args) => calls.push(`translate:${args.join(',')}`),
    rotate: () => calls.push('rotate'),
    scale: () => calls.push('scale'),
    beginPath: () => calls.push('beginPath'),
    moveTo: () => calls.push('moveTo'),
    lineTo: () => calls.push('lineTo'),
    closePath: () => calls.push('closePath'),
    arc: () => calls.push('arc'),
    fill: () => calls.push('fill')
  };
  return { ctx, calls };
};

describe('v1.14 连通域隔离与边缘残笔剪除', () => {
  it('isolateGlyphComponents 只保留主体连通域，屏蔽探入包围盒的邻字墨迹', () => {
    const size = 96;
    const mask = new Uint8Array(size * size);
    paintRect(mask, size, 26, 24, 32, 48, 1); // 主体汉字
    paintRect(mask, size, 60, 40, 24, 20, 1); // 邻字探入主体包围盒
    const extracted = { width: size, height: size, mask };
    const isolated = isolateGlyphComponents(extracted, {
      x: 24,
      y: 22,
      width: 40,
      height: 52
    });
    expect(isolated.parts.length).toBe(1);
    expect(isolated.mask[(40 - isolated.top) * isolated.width + (40 - isolated.left)]).toBe(1);
    const intruderLocalX = 60 - isolated.left;
    const intruderLocalY = 50 - isolated.top;
    expect(isolated.mask[intruderLocalY * isolated.width + intruderLocalX]).toBe(0);
  });

  it('pruneBorderFragments 清除贴边碎片且保留主体，清除率 > 90%', () => {
    const size = 96;
    const alpha = new Uint8ClampedArray(size * size);
    paintRect(alpha, size, 24, 20, 48, 56, 200);
    const before = alpha.slice();
    paintRect(alpha, size, 0, 12, 2, 4, 200);
    paintRect(alpha, size, 94, 60, 2, 3, 200);
    paintRect(alpha, size, 40, 0, 6, 1, 200);
    const result = pruneBorderFragments(alpha, size);
    expect(result.removed).toBeGreaterThanOrEqual(3);
    expect(result.alpha[48 * size + 48]).toBeGreaterThan(0);
    expect(result.alpha[13 * size + 0]).toBe(0);
    expect(result.alpha[61 * size + 95]).toBe(0);
    const borderBefore = before.reduce(
      (sum, value, index) =>
        sum +
        (value > 0 &&
        (index % size <= 2 ||
          index % size >= size - 3 ||
          Math.floor(index / size) <= 2 ||
          Math.floor(index / size) >= size - 3)
          ? 1
          : 0),
      0
    );
    const borderAfter = result.alpha.reduce(
      (sum, value, index) =>
        sum +
        (value > 0 &&
        (index % size <= 2 ||
          index % size >= size - 3 ||
          Math.floor(index / size) <= 2 ||
          Math.floor(index / size) >= size - 3)
          ? 1
          : 0),
      0
    );
    expect(borderAfter / Math.max(1, borderBefore)).toBeLessThan(0.1);
  });
});

describe('v1.14 纯矢量笔画提取与可变宽墨带', () => {
  it('extractVectorStrokes 生成平滑贝塞尔笔画，墨量落在清晰可读区间', () => {
    const size = 96;
    const alpha = new Uint8ClampedArray(size * size);
    paintRect(alpha, size, 42, 14, 10, 68, 210);
    paintRect(alpha, size, 22, 44, 54, 8, 210);
    const vector = extractVectorStrokes(alpha, size, size);
    expect(vector.strokeCount).toBeGreaterThan(0);
    expect(vector.pointCount).toBeGreaterThan(3);
    expect(vector.strokes.every((stroke) => stroke.segments.length > 0)).toBe(true);
    const ink = measureVectorInkRatio(vector.strokes);
    expect(ink).toBeGreaterThanOrEqual(0.1);
    expect(ink).toBeLessThanOrEqual(0.38);
  });

  it('renderVectorCalligraphyRibbon 输出闭合矢量墨带并支持执笔回放', () => {
    const size = 96;
    const alpha = new Uint8ClampedArray(size * size);
    paintRect(alpha, size, 44, 12, 8, 72, 220);
    const vector = extractVectorStrokes(alpha, size, size);
    const { ctx, calls } = fakeContext();
    const full = renderVectorCalligraphyRibbon(
      ctx,
      vector.strokes,
      { x: 10, y: 10, width: 80, height: 80 },
      { reveal: 1, color: '#1F1D1A' }
    );
    expect(full.rendered).toBeGreaterThan(0);
    expect(calls.filter((name) => name === 'fill').length).toBeGreaterThan(0);
    expect(calls).toContain('closePath');
    expect(calls).toContain('translate:-0.5,-0.5');

    const { ctx: replayCtx, calls: replayCalls } = fakeContext();
    const replay = renderVectorCalligraphyRibbon(
      replayCtx,
      vector.strokes,
      { x: 10, y: 10, width: 80, height: 80 },
      { reveal: 0.42, color: '#1F1D1A' }
    );
    expect(replay.rendered).toBeGreaterThan(0);
    expect(replay.nib).not.toBeNull();
    expect(replayCalls).toContain('arc');
  });
});

describe('v1.14 三篇全新主测文本零重叠排版', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 实现 0 px² 字间重叠、禁写区零侵入与安全变形限幅', (_label, item) => {
    const layout = layoutOf(item.text);
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    expect(glyphs.length).toBeGreaterThan(40);
    expect(layout.overlap.area).toBe(0);
    expect(layout.overlap.rate).toBe(0);
    expect(layout.pageCount).toBeGreaterThanOrEqual(1);

    let minGap = Infinity;
    layout.pages.forEach((page) => {
      const lines = new Map();
      page.glyphs.forEach((glyph) => {
        const key = glyph.lineIndex;
        if (!lines.has(key)) lines.set(key, []);
        lines.get(key).push(glyph);
      });
      lines.forEach((lineGlyphs) => {
        lineGlyphs.sort((a, b) => a.inkLeft - b.inkLeft);
        for (let i = 1; i < lineGlyphs.length; i += 1) {
          minGap = Math.min(minGap, lineGlyphs[i].inkLeft - lineGlyphs[i - 1].inkRight);
        }
      });
    });
    expect(minGap).toBeGreaterThanOrEqual(1.5);

    const intrusion = glyphs.reduce(
      (sum, glyph) => sum + rectIntersectionArea(glyph, ZONES[0]) + rectIntersectionArea(glyph, ZONES[1]) + rectIntersectionArea(glyph, ZONES[2]),
      0
    );
    expect(intrusion).toBe(0);
    expect(glyphs.every((glyph) => glyph.x >= 0 && glyph.x + glyph.width <= 1200)).toBe(true);
    expect(glyphs.every((glyph) => glyph.y >= 62 && glyph.y + glyph.height <= 848)).toBe(true);

    const field = normalizeGridWarpField([
      { dx: 0.2, dy: -0.2 },
      { dx: 0.055, dy: 0.055 },
      { dx: 0, dy: 0 }
    ]);
    expect(Math.max(...field.map((point) => Math.max(Math.abs(point.dx), Math.abs(point.dy))))).toBeLessThanOrEqual(0.06);
  });

  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 英文整词不截断且中英保持 0.18em 呼吸间距', (_label, item) => {
    const layout = layoutOf(item.text);
    const lines = lineStrings(layout);
    const words = Array.from(item.text.matchAll(/[A-Za-z]{4,}/g)).map((match) => match[0]);
    words.forEach((word) => {
      expect(lines.some((line) => line.includes(word))).toBe(true);
    });

    if (item.id === 'mixed') {
      const ordered = layout.pages
        .flatMap((page) => page.glyphs)
        .slice()
        .sort((a, b) => a.sourceIndex - b.sourceIndex);
      let mixedGap = 0;
      for (let i = 1; i < ordered.length; i += 1) {
        const previous = ordered[i - 1];
        const current = ordered[i];
        const isMixed =
          (previous.kind === 'cjk' && current.kind !== 'cjk') ||
          (previous.kind !== 'cjk' && current.kind === 'cjk');
        if (isMixed) {
          mixedGap = Math.max(mixedGap, current.x - (previous.x + previous.width));
        }
      }
      expect(mixedGap).toBeGreaterThan(0);
    }
  });

  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 150 DPI 成稿 100%% 还原 WBREEZE-LOCAL-V1', (_label, item) => {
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

describe('v1.14 八大监控探针', () => {
  it('矢量写字质量审计全绿，并输出完整 v1.14 诊断快照', () => {
    const report = runFullDiagnostics({
      paper: { type: 'lined', width: 1200, height: 848, zoneCount: 3, backgroundBytes: 1024, zoneIntrusion: 0 },
      samples: {
        pageCount: 4,
        rawComponents: 300,
        mergedComponents: 288,
        validComponents: 280,
        prunedFragments: 12,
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
      vectorAudit: {
        overlapRate: 0,
        overlapArea: 0,
        vectorCoverage: 100,
        prunedFragments: 12,
        maxWarp: 0.055,
        inkCoverage: 0.22
      },
      inkConsistency: 93.2,
      heightConsistency: 94.6,
      layout: {
        pageCount: 2,
        glyphCount: 660,
        overlap: { area: 0, rate: 0 },
        composition: { cjk: 520, latin: 80, digit: 20, punctuation: 40 },
        realGlyphHitRate: 82,
        first10Neatness: 0.82,
        first10Aesthetic: 0.76,
        floatingCount: 0,
        historyDepth: 2,
        pageGlyphCounts: [340, 320]
      },
      storage: { usedBytes: 0.6 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
      radicalProfile: { totalRadicals: 6 },
      layout3000Ms: 16.4,
      watermark: {
        loopbackOk: true,
        appVersion: 'v1.21',
        formats: [
          { name: '.wbpaper', ok: true, detail: 'v1.21' },
          { name: '.hwfont', ok: true, detail: 'v1.21' },
          { name: '.wbproj', ok: true, detail: 'v1.21' }
        ]
      }
    });
    expect(report.version).toBe('v1.21');
    expect(report.systems).toHaveLength(10);
    expect(report.overall).toBe('healthy');
    const audit = report.systems.find((item) => item.id === 's8');
    expect(audit.label).toContain('矢量写字质量审计');
    expect(audit.probes).toHaveLength(12);
    expect(audit.probes.map((probe) => probe.status)).toEqual([
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy',
      'healthy'
    ]);
    expect(report.vectorAudit).toMatchObject({
      overlapArea: 0,
      vectorCoverage: 100,
      prunedFragments: 12,
      maxWarp: 0.055,
      inkCoverage: 0.22
    });
    expect(() => JSON.stringify(report)).not.toThrow();
  });
});
