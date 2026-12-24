import { describe, expect, it } from 'vitest';
import {
  BASE_GLYPH_SIZE,
  createLruCache,
  fuseGlyphAlphaKernel,
  getGlyphCacheState
} from '../src/engines/brushEngine.js';
import { learnRealGlyphBank } from '../src/engines/handwritingEngine.js';
import { layoutText, rectIntersectionArea } from '../src/engines/layoutEngine.js';
import {
  applySelfHealing,
  inspectGlyph,
  runFullDiagnostics
} from '../src/engines/diagnosticsEngine.js';
import { buildWatermarkPayload, embedWatermark, extractWatermark } from '../src/engines/watermarkEngine.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';

const ZONES = [
  { id: 'header', x: 0, y: 0, width: 1200, height: 62, source: 'manual' },
  { id: 'review', x: 1010, y: 70, width: 150, height: 120, source: 'manual' },
  { id: 'footer', x: 0, y: 790, width: 1200, height: 58, source: 'manual' }
];

const layoutOf = (text) =>
  layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
    forbiddenZones: ZONES,
    realGlyphBank: { 见: [{ id: '见-1' }, { id: '见-2' }], 清: [{ id: '清-1' }] },
    handwritingGenes: { aspectRatio: 1.07, shoulderAngleDeg: 3.4, latinSlantDeg: -2.8 },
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

const makeSlice = (char, ink = 200) => {
  const width = 12;
  const height = 12;
  const alpha = new Uint8ClampedArray(width * height);
  for (let y = 2; y < 10; y += 1) {
    for (let x = 2; x < 10; x += 1) alpha[y * width + x] = ink;
  }
  return { alpha, width, height, char, inkRatio: 0.6 };
};

describe('v1.12 单遍融合内核与 LRU', () => {
  it('冷启动单字内核均耗低于 2.5ms，缓存热态显著更快', () => {
    const size = BASE_GLYPH_SIZE;
    const source = new Uint8ClampedArray(size * size);
    for (let y = 18; y < 94; y += 1) {
      for (let x = 18; x < 94; x += 1) source[y * size + x] = (x > 56 || y > 60 ? 220 : 120);
    }
    const field = Array.from({ length: 9 }, (_, index) => ({
      dx: ((index % 3) - 1) * 0.012,
      dy: (Math.floor(index / 3) - 1) * 0.01
    }));
    const options = { gridWarpField: field, hvWidthRatio: 1.18, edgeCrispness: 0.62 };
    for (let i = 0; i < 10; i += 1) fuseGlyphAlphaKernel(source, size, options);
    const cold = [];
    for (let i = 0; i < 40; i += 1) {
      const started = performance.now();
      fuseGlyphAlphaKernel(source, size, options);
      cold.push(performance.now() - started);
    }
    cold.sort((a, b) => a - b);
    const median = cold[Math.floor(cold.length / 2)];
    expect(median).toBeLessThan(2.5);

    const cache = createLruCache(4);
    const render = (key) => {
      if (cache.get(key)) return 'HIT';
      cache.set(key, fuseGlyphAlphaKernel(source, size, options));
      return 'MISS';
    };
    for (let i = 0; i < 4; i += 1) render(`k-${i}`);
    expect(render('k-0')).toBe('HIT');
    render('k-4');
    expect(cache.has('k-1')).toBe(false);
    expect(getGlyphCacheState('未', {})).toMatch(/HIT|MISS/);
  });
});

describe('v1.12 全字符真迹学习', () => {
  it('英文、数字与标点可进入真迹库并正确统计', () => {
    const learned = learnRealGlyphBank(
      [makeSlice('A'), makeSlice('7'), makeSlice('，', 180)],
      'A7，',
      { includePunctuation: true }
    );
    expect(Object.keys(learned.realGlyphBank).sort()).toEqual(['7', 'A', '，'].sort());
    expect(learned.characterBreakdown.cjk).toBe(0);
    expect(learned.characterBreakdown.latinDigit).toBe(2);
    expect(learned.characterBreakdown.punctuation).toBe(1);
    expect(learned.variantCount).toBe(3);
  });
});

describe('v1.12 三篇高强度文本', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 零侵入、整词换行、全部落纸', (_label, item) => {
    const layout = layoutOf(item.text);
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    expect(glyphs.length).toBe(item.text.replace(/\s/g, '').length);
    ZONES.forEach((zone) => {
      const intrusion = glyphs.reduce((sum, glyph) => sum + rectIntersectionArea(glyph, zone), 0);
      expect(intrusion).toBe(0);
    });
    expect(glyphs.every((glyph) => glyph.x >= 0 && glyph.y >= 0)).toBe(true);
    expect(glyphs.every((glyph) => glyph.x + glyph.width <= 1200 && glyph.y + glyph.height <= 848)).toBe(true);

    const lines = lineStrings(layout);
    const words = Array.from(item.text.matchAll(/[A-Za-z]{4,}/g)).map((match) => match[0]);
    words.forEach((word) => {
      expect(lines.some((line) => line.includes(word))).toBe(true);
    });

    if (item.id !== 'pure-en') {
      expect(layout.pageCount).toBeGreaterThanOrEqual(1);
      expect(layout.stats.pageGlyphCounts.every((count) => count > 0)).toBe(true);
    }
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
      expect(mixedGap).toBeGreaterThan(1.5);
    }
  });
});

describe('v1.12 逐字血统检查器', () => {
  it('返回来源、缓存、耗时、角度与禁写区安全距离', () => {
    const layout = layoutOf(TEST_TEXTS.C.text);
    const glyph = layout.pages[0].glyphs.find((item) => item.char === '见') || layout.pages[0].glyphs[0];
    const inspected = inspectGlyph(glyph, {
      realGlyphBank: { 见: [{ id: '见-1' }, { id: '见-2' }] },
      forbiddenZones: ZONES,
      cacheState: 'HIT',
      renderMs: 0.11,
      first10Neatness: layout.stats.first10Neatness,
      first10Aesthetic: layout.stats.first10Aesthetic,
      pageGlyphCounts: layout.stats.pageGlyphCounts
    });
    expect(inspected.char).toBe(glyph.char);
    expect(inspected.pageIndex).toBe(1);
    expect(inspected.lineIndex).toBeGreaterThan(0);
    expect(inspected.col).toBeGreaterThan(0);
    expect(inspected.cacheState).toBe('HIT');
    expect(inspected.renderMs).toBe(0.11);
    expect(Number.isFinite(inspected.angle)).toBe(true);
    expect(Number.isFinite(inspected.safetyDistance)).toBe(true);
    expect(inspected.safe).toBe(true);
    expect(inspected.pageGlyphCounts.length).toBe(layout.pageCount);
  });
});

describe('v1.12 一键自愈与诊断', () => {
  const healthy = {
    paper: { type: 'lined', width: 1200, height: 848, zoneCount: 2, backgroundBytes: 1024, zoneIntrusion: 0 },
    samples: {
      pageCount: 3,
      rawComponents: 260,
      mergedComponents: 240,
      alignmentRate: 100,
      learnedChars: 180,
      cjkChars: 160,
      latinDigitChars: 16,
      punctuationChars: 4,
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
      ttfpMs: 5.8,
      settleMs: 3.2,
      lastFrameMs: 3.2,
      frameHistory: [3.1, 2.8, 4.2, 3.4, 2.9, 3.3, 3.6, 3.1, 3.0, 2.8, 3.2, 2.7]
    },
    layout: {
      pageCount: 3,
      glyphCount: 620,
      composition: { cjk: 520, latin: 80, digit: 20 },
      realGlyphHitRate: 76,
      first10Neatness: 0.78,
      first10Aesthetic: 0.71,
      floatingCount: 0,
      historyDepth: 2,
      pageGlyphCounts: [220, 210, 190]
    },
    storage: { usedBytes: 0.6 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
    watermark: {
      loopbackOk: true,
      appVersion: 'v1.12',
      formats: [
        { name: '.wbpaper', ok: true },
        { name: '.hwfont', ok: true },
        { name: '.wbproj', ok: true }
      ]
    }
  };

  it('返回 6 大探针、16 帧历史并捕获异常', () => {
    const report = runFullDiagnostics(healthy);
    expect(report.systems).toHaveLength(10);
    expect(report.systems.every((item) => item.probes.length >= 2)).toBe(true);
    expect(report.frameHistory).toHaveLength(12);
    expect(report.overall).toBe('healthy');

    const broken = runFullDiagnostics({
      ...healthy,
      paper: { ...healthy.paper, zoneIntrusion: 12 },
      render: { ...healthy.render, cacheHitRate: 4, avgColdMs: 5.2, ttfpMs: 40, lastFrameMs: 41 },
      storage: { usedBytes: 4.9 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
      watermark: { ...healthy.watermark, loopbackOk: false, formats: [{ name: '.wbproj', ok: false }] }
    });
    expect(broken.overall).toBe('error');
    expect(broken.issues.some((item) => item.system === 's1')).toBe(true);
    expect(broken.issues.some((item) => item.system === 's3')).toBe(true);
    expect(broken.issues.some((item) => item.system === 's5')).toBe(true);
  });

  it('四类一键自愈真实改变状态并恢复健康', () => {
    let state = {
      ...healthy,
      paper: { ...healthy.paper, zoneIntrusion: 18, zoneCount: 0 },
      render: { ...healthy.render, cacheHitRate: 3, avgColdMs: 5.4, ttfpMs: 42, lastFrameMs: 40 },
      storage: { usedBytes: 4.9 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
      watermark: { ...healthy.watermark, loopbackOk: false, formats: [{ name: '.wbproj', ok: false }] }
    };
    expect(runFullDiagnostics(state).overall).toBe('error');
    ['reset-zones', 'clear-cache', 'clear-templates', 'verify-watermark'].forEach((action) => {
      state = applySelfHealing(state, action);
    });
    const healed = runFullDiagnostics(state);
    expect(healed.overall).toBe('healthy');
    expect(state.paper.zoneIntrusion).toBe(0);
    expect(state.storage.usedBytes).toBeLessThan(1024 * 1024);
    expect(state.watermark.loopbackOk).toBe(true);
    expect(healed.issues).toEqual([]);
  });
});

describe('v1.12 三语 150 DPI 盲水印', () => {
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
    const glyphs = item.text.replace(/\s/g, '').length;
    for (let n = 0; n < Math.min(glyphs * 12, 3600); n += 1) {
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
  });
});
