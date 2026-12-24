import { describe, expect, it } from 'vitest';
import { mergeAdjacentRadicals } from '../src/engines/handwritingEngine.js';
import { createLruCache } from '../src/engines/brushEngine.js';
import { layoutText } from '../src/engines/layoutEngine.js';
import { runFullDiagnostics } from '../src/engines/diagnosticsEngine.js';
import { buildWatermarkPayload, embedWatermark, extractWatermark } from '../src/engines/watermarkEngine.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';

const box = (x, y, width, height) => ({
  x,
  y,
  width,
  height,
  area: width * height,
  centroidX: x + width / 2,
  centroidY: y + height / 2
});

const overlapArea = (a, b) => {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
};

const layoutOf = (text) =>
  layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
    forbiddenZones: [{ id: 'header', x: 0, y: 0, width: 1200, height: 62, source: 'manual' }],
    realGlyphBank: {
      见: [{ id: '见-1' }],
      清: [{ id: '清-1' }, { id: '清-2' }]
    },
    handwritingGenes: { aspectRatio: 1.07, shoulderAngleDeg: 3.4, latinSlantDeg: -2.8 },
    options: { seed: 20261111 }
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

describe('v1.11 偏旁合并', () => {
  it('将同行左右分裂的双连通域合并为一个汉字框，不误合并独立相邻两字', () => {
    const radicals = mergeAdjacentRadicals(
      [box(10, 20, 12, 32), box(26, 20, 12, 32)],
      40
    );
    expect(radicals).toHaveLength(1);
    expect(radicals[0].width).toBe(28);
    expect(radicals[0].mergedRadicals).toBe(2);

    const independent = mergeAdjacentRadicals(
      [box(10, 20, 34, 34), box(50, 20, 34, 34)],
      40
    );
    expect(independent).toHaveLength(2);
  });
});

describe('v1.11 LRU 字形缓存', () => {
  it('容量受限时淘汰最久未使用项，第二次整页渲染全部命中缓存', () => {
    const cache = createLruCache(3);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.get('a')).toBe(1);
    cache.set('d', 4);
    expect(cache.has('b')).toBe(false);
    expect(cache.size).toBe(3);

    let coldCalls = 0;
    let warmCalls = 0;
    const pageCache = createLruCache(64);
    const renderPage = (rounds) => {
      for (let i = 0; i < 64; i += 1) {
        const key = `glyph-${i % 32}`;
        const hit = pageCache.get(key);
        if (hit !== null) {
          if (rounds === 1) warmCalls += 1;
          continue;
        }
        if (rounds === 0) {
          coldCalls += 1;
          pageCache.set(key, { raster: i });
        }
      }
    };
    renderPage(0);
    renderPage(1);
    expect(coldCalls).toBeGreaterThan(0);
    expect(warmCalls).toBe(64);
  });
});

describe('v1.11 三语排版', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 实现禁写区零侵入、英文整词不截断、全部字符落纸', (_label, item) => {
    const layout = layoutOf(item.text);
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    const zone = { x: 0, y: 0, width: 1200, height: 62 };
    const intrusion = glyphs.reduce(
      (sum, glyph) => sum + overlapArea(glyph, zone),
      0
    );
    expect(intrusion).toBe(0);
    expect(glyphs.length).toBeGreaterThan(40);
    expect(glyphs.every((glyph) => glyph.x >= 0 && glyph.x + glyph.width <= 1200)).toBe(true);
    expect(glyphs.every((glyph) => glyph.y >= 62 && glyph.y + glyph.height <= 848)).toBe(true);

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
        if (isMixed) {
          mixedGap = Math.max(mixedGap, current.x - (previous.x + previous.width));
        }
      }
      expect(mixedGap).toBeGreaterThan(1.5);
      expect(layout.stats.composition.latin).toBeGreaterThan(0);
      expect(layout.stats.composition.cjk).toBeGreaterThan(0);
    }
  });
});

describe('v1.11 全链路诊断', () => {
  const healthy = {
    paper: { type: 'lined', width: 1200, height: 848, zoneCount: 2, backgroundBytes: 1024, zoneIntrusion: 0 },
    samples: {
      pageCount: 3,
      rawComponents: 260,
      mergedComponents: 240,
      alignmentRate: 100,
      learnedChars: 180,
      variantCount: 420,
      lowQualityRatio: 2
    },
    render: {
      warpFit: 61.2,
      cacheEntries: 320,
      cacheLimit: 1024,
      cacheHitRate: 92,
      avgColdMs: 1.6,
      avgHitMs: 0.08,
      ttfpMs: 6.2,
      settleMs: 3.1,
      lastFrameMs: 3.1
    },
    layout: {
      pageCount: 2,
      glyphCount: 360,
      composition: { cjk: 300, latin: 50, digit: 10 },
      realGlyphHitRate: 76,
      first10Neatness: 0.78,
      first10Aesthetic: 0.71,
      floatingCount: 0,
      historyDepth: 2
    },
    storage: { usedBytes: 0.6 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
    watermark: {
      loopbackOk: true,
      appVersion: 'v1.11',
      formats: [
        { name: '.wbpaper', ok: true },
        { name: '.hwfont', ok: true },
        { name: '.wbproj', ok: true }
      ]
    }
  };

  it('六大子系统返回完整结构化 JSON，健康状态可判定', () => {
    const report = runFullDiagnostics(healthy);
    expect(report.version).toBe('v1.21');
    expect(report.systems).toHaveLength(10);
    expect(report.systems.map((item) => item.id)).toEqual([
      's1',
      's2',
      's3',
      's4',
      's5',
      's6',
      's7',
      's8',
      's9',
      's10'
    ]);
    expect(report.overall).toBe('healthy');
    expect(report.issues).toEqual([]);
  });

  it('可准确捕获空样本、禁写区侵入、水印回环失败与存储超限', () => {
    const report = runFullDiagnostics({
      ...healthy,
      paper: { ...healthy.paper, zoneIntrusion: 12 },
      samples: { ...healthy.samples, pageCount: 0, alignmentRate: 0 },
      render: { ...healthy.render, cacheHitRate: 4, lastFrameMs: 41 },
      storage: { usedBytes: 4.9 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
      watermark: { ...healthy.watermark, loopbackOk: false, formats: [{ name: '.wbproj', ok: false }] }
    });
    expect(report.overall).toBe('error');
    expect(report.issues.some((item) => item.system === 's1')).toBe(true);
    expect(report.issues.some((item) => item.system === 's2')).toBe(true);
    expect(report.issues.some((item) => item.system === 's5')).toBe(true);
    expect(report.issues.some((item) => item.title.includes('盲水印'))).toBe(true);
    expect(report.issues.some((item) => item.system === 's3' && item.title.includes('帧耗'))).toBe(true);
  });
});

describe('v1.11 三语 150 DPI 盲水印', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 150 DPI 成稿均 100% 还原盲水印', (_label, item) => {
    const width = 1754;
    const height = 1239;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 244;
      data[i + 1] = 241;
      data[i + 2] = 234;
      data[i + 3] = 255;
    }
    const imageData = { width, height, data };
    const glyphs = Array.from(item.text.replace(/\s/g, '')).length;
    for (let n = 0; n < Math.min(glyphs * 12, 2400); n += 1) {
      const x = 30 + ((n * 37) % (width - 60));
      const y = 30 + ((n * 19) % (height - 60));
      const offset = (y * width + x) * 4;
      data[offset] = 31;
      data[offset + 1] = 29;
      data[offset + 2] = 26;
    }
    const payload = buildWatermarkPayload('2026-12-08T12:00:00.000Z');
    embedWatermark(imageData, { payload });
    const result = extractWatermark(imageData);
    expect(result.found).toBe(true);
    expect(result.payload).toBe(payload);
    expect(result.agreement).toBe(1);
  });
});
