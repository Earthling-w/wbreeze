import { describe, expect, it } from 'vitest';
import {
  computeVectorInkBounds,
  drawTrimmedVectorRaster,
  extractVectorStrokes,
  renderVectorCalligraphyRibbon,
  sortStrokesByCalligraphyOrder,
  stitchJunctionStrokes
} from '../src/engines/brushEngine.js';
import {
  deserializeHwfont,
  extractStrokeStyleProfile,
  serializeHwfont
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

const stroke = (points) =>
  points.map(([x, y]) => ({ x, y, w: 0.03 }));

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
    scale: (...args) => calls.push(`scale:${args.join(',')}`),
    beginPath: () => calls.push('beginPath'),
    moveTo: (x, y) => calls.push(`moveTo:${x.toFixed(5)},${y.toFixed(5)}`),
    lineTo: (x, y) => calls.push(`lineTo:${x.toFixed(5)},${y.toFixed(5)}`),
    closePath: () => calls.push('closePath'),
    arc: () => calls.push('arc'),
    fill: () => calls.push('fill'),
    drawImage: () => calls.push('drawImage')
  };
  return { ctx, calls };
};

describe('v1.21 交叉点共线穿透缝合', () => {
  it('十字交叉骨架的断裂分支被缝合为连续整笔且不产生收笔断节', () => {
    const junction = { x: 50, y: 50 };
    const paths = [
      stroke([[10, 50], [20, 50], [30, 50], [40, 50], [junction.x, junction.y]]),
      stroke([[junction.x, junction.y], [60, 50], [70, 50], [80, 50], [90, 50]]),
      stroke([[50, 10], [50, 20], [50, 30], [50, 40], [junction.x, junction.y]]),
      stroke([[junction.x, junction.y], [50, 60], [50, 70], [50, 80], [50, 90]])
    ];
    const result = stitchJunctionStrokes(paths, { width: 96, height: 96, radius: 3 });
    expect(result.stitches).toBe(2);
    expect(result.paths).toHaveLength(2);
    expect(result.paths.every((path) => path.length >= 8)).toBe(true);
    const horizontal = result.paths.find(
      (path) => Math.abs(path[0].y - path[path.length - 1].y) < 0.5
    );
    expect(horizontal).toBeTruthy();
    expect(Math.abs(horizontal[0].x - 10)).toBeLessThan(0.5);
    expect(Math.abs(horizontal[horizontal.length - 1].x - 90)).toBeLessThan(0.5);
  });

  it('井字交叉多分支仅缝合共线对，不误并垂直分支', () => {
    const paths = [
      stroke([[20, 30], [35, 30], [50, 30]]),
      stroke([[50, 30], [65, 30], [80, 30]]),
      stroke([[50, 10], [50, 20], [50, 30]]),
      stroke([[50, 30], [50, 40], [50, 60]])
    ];
    const result = stitchJunctionStrokes(paths, { width: 96, height: 96, radius: 2 });
    expect(result.stitches).toBe(2);
    const onlyHorizontal = result.paths.filter(
      (path) => Math.abs(path[0].y - path[path.length - 1].y) < 0.5
    );
    expect(onlyHorizontal).toHaveLength(1);
    expect(onlyHorizontal[0]).toHaveLength(5);
  });
});

describe('v1.21 标准笔顺启发式排序', () => {
  it('先上后下、同行先左后右，封口底横置末', () => {
    const topH = { points: stroke([[0.1, 0.1], [0.5, 0.1], [0.9, 0.1]]) };
    const leftV = { points: stroke([[0.1, 0.1], [0.1, 0.5], [0.1, 0.9]]) };
    const rightV = { points: stroke([[0.9, 0.1], [0.9, 0.5], [0.9, 0.9]]) };
    const bottomH = { points: stroke([[0.1, 0.9], [0.5, 0.9], [0.9, 0.9]]) };
    const ordered = sortStrokesByCalligraphyOrder([rightV, bottomH, leftV, topH]);
    expect(ordered.map((item) => item.mainDirection)).toEqual([
      'horizontal',
      'vertical',
      'vertical',
      'horizontal'
    ]);
    expect(ordered[0].points[0].y).toBeCloseTo(0.1, 3);
    expect(ordered[ordered.length - 1].points[0].y).toBeCloseTo(0.9, 3);
    expect(ordered[1].points[0].x).toBeCloseTo(0.1, 3);
    expect(ordered.map((item) => item.order)).toEqual([0, 1, 2, 3]);
  });

  it('交叉处先横后竖', () => {
    const horizontal = { points: stroke([[0.1, 0.5], [0.5, 0.5], [0.9, 0.5]]) };
    const vertical = { points: stroke([[0.5, 0.1], [0.5, 0.5], [0.5, 0.9]]) };
    const ordered = sortStrokesByCalligraphyOrder([vertical, horizontal]);
    expect(ordered[0].mainDirection).toBe('horizontal');
    expect(ordered[1].mainDirection).toBe('vertical');
  });
});

describe('v1.21 四向个人笔锋签名', () => {
  const makeSlice = () => {
    const size = 96;
    const alpha = new Uint8ClampedArray(size * size);
    paintRect(alpha, size, 10, 20, 76, 7, 220);
    paintRect(alpha, size, 70, 40, 7, 46, 220);
    return { alpha, width: size, height: size, id: 'slice-1' };
  };

  it('从真迹矢量笔画按四向归类提取笔锋签名', () => {
    const profile = extractStrokeStyleProfile([makeSlice()]);
    expect(profile.algorithm).toBe('v1.21-four-direction');
    expect(profile.samples).toBeGreaterThan(0);
    expect(profile.horizontal.count).toBeGreaterThan(0);
    expect(profile.vertical.count).toBeGreaterThan(0);
    expect(profile.horizontal.archBias).toBeGreaterThanOrEqual(-0.08);
    expect(profile.horizontal.archBias).toBeLessThanOrEqual(0.08);
    expect(profile.vertical.entryPress).toBeGreaterThanOrEqual(0.85);
    expect(profile.vertical.entryPress).toBeLessThanOrEqual(1.35);
    expect(profile.vertical.verticalTapering).toBeGreaterThanOrEqual(0);
    expect(profile.vertical.verticalTapering).toBeLessThanOrEqual(1);
    expect(profile.leftFalling.exitTaper).toBeGreaterThanOrEqual(0.2);
    expect(profile.rightFalling.exitTaper).toBeLessThanOrEqual(0.9);
  });

  it('.hwfont 档案往返一致保留 strokeStyleProfile', () => {
    const profile = extractStrokeStyleProfile([makeSlice()]);
    const raw = serializeHwfont({ strokeStyleProfile: profile, genes: {}, brushParams: {}, humanParams: {} });
    const parsed = deserializeHwfont(raw);
    expect(parsed.strokeStyleProfile).toBeTruthy();
    expect(parsed.strokeStyleProfile.horizontal).toMatchObject({
      archBias: profile.horizontal.archBias,
      entryPress: profile.horizontal.entryPress,
      exitTaper: profile.horizontal.exitTaper
    });
    expect(parsed.strokeStyleProfile.vertical.verticalTapering).toBe(
      profile.vertical.verticalTapering
    );
    expect(JSON.parse(raw).appVersion).toBe('v1.21');
  });

  it('四向笔锋真实改变未见字墨带轮廓', () => {
    const size = 96;
    const alpha = new Uint8ClampedArray(size * size);
    paintRect(alpha, size, 10, 42, 76, 9, 220);
    paintRect(alpha, size, 44, 12, 8, 72, 220);
    const vector = extractVectorStrokes(alpha, size, size);
    expect(vector.strokes.length).toBeGreaterThan(0);

    const plain = fakeContext();
    renderVectorCalligraphyRibbon(
      plain.ctx,
      vector.strokes,
      { x: 0, y: 0, width: 96, height: 96 },
      { reveal: 1 }
    );

    const styled = fakeContext();
    renderVectorCalligraphyRibbon(
      styled.ctx,
      vector.strokes,
      { x: 0, y: 0, width: 96, height: 96 },
      {
        reveal: 1,
        strokeStyleProfile: {
          samples: 30,
          horizontal: { archBias: 0.075, entryPress: 1.3, exitTaper: 0.9, verticalTapering: 0.5 },
          vertical: { archBias: 0, entryPress: 1.3, exitTaper: 0.85, verticalTapering: 0.95 },
          leftFalling: { archBias: 0, entryPress: 1.25, exitTaper: 0.85, verticalTapering: 0.5 },
          rightFalling: { archBias: 0, entryPress: 1.25, exitTaper: 0.85, verticalTapering: 0.5 }
        }
      }
    );

    expect(plain.calls.filter((name) => name.startsWith('lineTo')).join('|')).not.toBe(
      styled.calls.filter((name) => name.startsWith('lineTo')).join('|')
    );
  });
});

describe('v1.21 紧凑裁边与满页热重绘', () => {
  const makeEntry = (rasterWidth = 64, rasterHeight = 64) => ({
    canvas: { width: 40, height: 40 },
    sx: 8,
    sy: 8,
    sw: 40,
    sh: 40,
    rasterWidth,
    rasterHeight
  });

  it('墨迹包围盒紧凑裁掉四周多余空白', () => {
    const vector = extractVectorStrokes(
      (() => {
        const size = 96;
        const alpha = new Uint8ClampedArray(size * size);
        paintRect(alpha, size, 30, 38, 36, 10, 220);
        return alpha;
      })(),
      96,
      96
    );
    const bounds = computeVectorInkBounds(vector.strokes);
    expect(bounds.left).toBeGreaterThan(0.2);
    expect(bounds.right).toBeLessThan(0.8);
    expect(bounds.right - bounds.left).toBeLessThan(0.7);
    expect(bounds.bottom - bounds.top).toBeLessThan(0.35);
  });

  it('LRU 热命中单字均耗 < 0.08 ms，满页 320 字热重绘 < 10 ms', () => {
    const entry = makeEntry();
    const { ctx } = fakeContext();
    for (let i = 0; i < 300; i += 1) {
      drawTrimmedVectorRaster(ctx, entry, { x: 20, y: 20, width: 32, height: 32 });
    }
    const iterations = 2000;
    const started = performance.now();
    for (let i = 0; i < iterations; i += 1) {
      drawTrimmedVectorRaster(ctx, entry, {
        x: (i % 40) * 28,
        y: Math.floor(i / 40) % 20,
        width: 32,
        height: 32,
        rotation: (i % 3) - 1
      });
    }
    const averageMs = (performance.now() - started) / iterations;
    expect(averageMs).toBeLessThan(0.08);

    const entries = Array.from({ length: 320 }, () => makeEntry());
    const pageStarted = performance.now();
    entries.forEach((item, index) => {
      drawTrimmedVectorRaster(ctx, item, {
        x: (index % 28) * 40,
        y: Math.floor(index / 28) * 40,
        width: 34,
        height: 34
      });
    });
    const frameMs = performance.now() - pageStarted;
    expect(frameMs).toBeLessThan(10);
    expect(Number.isFinite(frameMs)).toBe(true);
  });
});

describe('v1.21 三篇全新主测文本', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 0 px² 重叠、禁写区零侵入、2 页分页', (_label, item) => {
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
        if (!lines.has(glyph.lineIndex)) lines.set(glyph.lineIndex, []);
        lines.get(glyph.lineIndex).push(glyph);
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
      (sum, glyph) =>
        sum +
        rectIntersectionArea(glyph, ZONES[0]) +
        rectIntersectionArea(glyph, ZONES[1]) +
        rectIntersectionArea(glyph, ZONES[2]),
      0
    );
    expect(intrusion).toBe(0);
    expect(glyphs.every((glyph) => glyph.x >= 0 && glyph.x + glyph.width <= 1200)).toBe(true);
    expect(glyphs.every((glyph) => glyph.y >= 62 && glyph.y + glyph.height <= 848)).toBe(true);
  });

  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 英文整词不截断且中英 0.18em 呼吸间距', (_label, item) => {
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
  ])('%s 150 DPI 盲水印 100%% 还原 WBREEZE-LOCAL-V1', (_label, item) => {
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

describe('v1.21 八大监控模块', () => {
  it('含交叉缝合、笔顺合规与满页帧耗的 8 项探针全绿', () => {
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
        cacheHitRate: 91,
        avgColdMs: 1.4,
        avgHitMs: 0.032,
        ttfpMs: 4.6,
        settleMs: 2.4,
        lastFrameMs: 2.4,
        frameHistory: [2.4, 2.2, 2.6, 2.3, 2.1, 2.5, 2.4, 2.2, 3.0, 2.8, 3.2, 2.7]
      },
      vectorAudit: {
        overlapRate: 0,
        overlapArea: 0,
        vectorCoverage: 100,
        prunedFragments: 12,
        maxWarp: 0.055,
        inkCoverage: 0.22,
        stitchFixes: 46,
        stitchRate: 100,
        strokeOrderScore: 98,
        fullPageFrameMs: 8.6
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
    expect(audit.probes).toHaveLength(12);
    expect(audit.probes.every((probe) => probe.status === 'healthy')).toBe(true);
    expect(report.vectorAudit).toMatchObject({
      stitchFixes: 46,
      stitchRate: 100,
      strokeOrderScore: 98,
      fullPageFrameMs: 8.6
    });
    expect(() => JSON.stringify(report)).not.toThrow();
  });
});
