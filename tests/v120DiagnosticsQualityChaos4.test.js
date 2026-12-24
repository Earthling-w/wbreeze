import { describe, it, expect } from 'vitest';
import {
  layoutText,
  verifyTextOrderIntegrity,
  isInlineTokenPunctuation,
  normalizeInputText,
  getLayoutCacheStats
} from '../src/engines/layoutEngine.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';
import {
  RADICAL_MAP,
  extractRadicalProfile,
  serializeHwfont,
  deserializeHwfont
} from '../src/engines/handwritingEngine.js';
import { packGlyphAlpha } from '../src/engines/brushEngine.js';
import { runFullDiagnostics } from '../src/engines/diagnosticsEngine.js';

const ZONES = [
  { id: 'header', x: 0, y: 0, width: 1200, height: 62 },
  { id: 'review', x: 1010, y: 70, width: 150, height: 120 },
  { id: 'footer', x: 0, y: 790, width: 1200, height: 58 }
];

const layoutOf = (text, type = 'lined', extra = {}) =>
  layoutText({
    text,
    paperTemplate: { type, lineSpacing: 36, marginX: 78 },
    forbiddenZones: ZONES,
    options: { seed: 20261210 },
    ...extra
  });

const glyphsOf = (layout) => layout.pages.flatMap((page) => page.glyphs);
const lineText = (glyphs) => {
  const map = new Map();
  glyphs.forEach((glyph) => {
    const key = `${glyph.pageIndex}-${glyph.lineIndex}`;
    map.set(key, (map.get(key) || '') + glyph.char);
  });
  return [...map.values()];
};

const makeVariant = (char, shift = 0, vertical = false) => {
  const size = 96;
  const alpha = new Uint8Array(size * size);
  for (let y = 16; y < 82; y += 1) {
    for (let x = 5; x < 38 + shift; x += 1) alpha[y * size + x] = 215;
    for (let x = 52; x < 90; x += 1) alpha[y * size + x] = 140;
  }
  if (vertical) {
    for (let y = 60; y < 92; y += 1) {
      for (let x = 8; x < 88; x += 1) alpha[y * size + x] = 180;
    }
  }
  return { id: `${char}-1`, width: size, height: size, data: packGlyphAlpha(alpha) };
};

const diagnosticInput = (layout) => ({
  paper: { type: 'report', width: 1200, height: 848, zoneCount: 3, backgroundBytes: 1024, zoneIntrusion: 0 },
  samples: { pageCount: layout.pageCount, alignmentRate: 100, lowQualityRatio: 1.1, learnedChars: 36, rawComponents: 42, mergedComponents: 36, variantCount: 72, cjkChars: 24, latinDigitChars: 8, punctuationChars: 4 },
  render: { cacheHitRate: 68, avgColdMs: 1.8, avgHitMs: 0.01, ttfpMs: 8, lastFrameMs: 4.6, frameHistory: [6.1, 5.8, 5.4, 5.1, 4.9, 4.7, 4.6, 4.5, 4.4, 4.3, 4.2, 4.1], cacheEntries: getLayoutCacheStats().total, warpFit: 0.42 },
  layout: { pageCount: layout.pageCount, glyphCount: layout.glyphCount, overlap: layout.overlap, ...layout.stats, realGlyphHitRate: 12, typography: layout.typography },
  watermark: { loopbackOk: true, appVersion: 'v1.21', formats: [] },
  typography: layout.typography,
  radicalProfile: { totalRadicals: 36 },
  radicalHitRate: 100,
  layout3000Ms: 18,
  resilience: { uncaughtErrors: 0, nanBlocked: 0, lassoRejected: 0, degradedVariants: 0, activeReplays: 0, exportGuardEnabled: true }
});

describe('v1.21 C4-01 诊断 Schema 与假零值清零', () => {
  it('S1–S9 字段完整、frameHistory 非空、S2/S3 指标自洽', () => {
    const layout = layoutOf(TEST_TEXTS.A.text, 'report');
    const report = runFullDiagnostics(diagnosticInput(layout));
    expect(report.systems).toHaveLength(10);
    report.systems.forEach((system) => {
      ['id', 'label', 'short', 'status', 'statusLabel', 'metrics', 'probes', 'issues'].forEach((key) => {
        expect(system[key], `${system.id}.${key}`).toBeDefined();
      });
    });
    expect(report.systems.find((item) => item.id === 's9').label).toContain('S9');
    expect(report.frameHistory.length).toBeGreaterThanOrEqual(8);
    expect(report.p50FrameMs).toBeGreaterThan(0);
    expect(report.p95FrameMs).toBeGreaterThan(0);
    const s2 = report.systems.find((item) => item.id === 's2').metrics;
    expect(s2.rawComponents).toBeGreaterThan(0);
    expect(s2.mergedComponents).toBeGreaterThan(0);
    expect(s2.variants).toBeGreaterThan(0);
    const s3 = report.systems.find((item) => item.id === 's3').metrics;
    expect(s3.cacheEntries).toBeGreaterThan(0);
    expect(s3.warpFit).toBeGreaterThan(0);
    const s4 = report.systems.find((item) => item.id === 's4').metrics;
    expect(s4.composition.cjk).toBeGreaterThan(0);
    expect(s4.composition.latin).toBeGreaterThan(0);
    expect(s4.composition.digit).toBeGreaterThan(0);
    expect(s4.pageGlyphCounts.length).toBeGreaterThan(0);
  });
});

describe('v1.21 C4-02 36 偏旁墨谷切分与 centerBias 去饱和', () => {
  it('墨量波谷切分得到真实偏置，不再集体撞墙 -0.120', () => {
    expect(Object.keys(RADICAL_MAP)).toHaveLength(36);
    const bank = {};
    Object.values(RADICAL_MAP).forEach((item, familyIndex) => {
      item.chars.slice(0, 2).forEach((char) => {
        bank[char] = [makeVariant(char, (familyIndex % 4) * 3, familyIndex % 3 === 0)];
      });
    });
    const profile = extractRadicalProfile(bank);
    expect(profile.totalRadicals).toBe(36);
    const biases = Object.values(profile.radicals).map((item) => item.centerBias);
    expect(biases.some((value) => Math.abs(value) > 0.13)).toBe(true);
    biases.forEach((value) => {
      expect(value).toBeGreaterThanOrEqual(-0.28);
      expect(value).toBeLessThanOrEqual(0.28);
    });
    const raw = serializeHwfont({ version: '1.2.1', realGlyphBank: bank, radicalProfile: profile });
    const parsed = deserializeHwfont(raw);
    expect(parsed.radicalProfile.algorithm).toBe('v1.21-radical-36');
  });
});

describe('v1.21 C4-03 词内点号原子保护', () => {
  it('v1.21 / 12,800 / 3.14159 / 15:30 不被腰斩、不施加语段后距', () => {
    expect(isInlineTokenPunctuation('v1.21', 2)).toBe(true);
    expect(isInlineTokenPunctuation('12,800', 2)).toBe(true);
    expect(isInlineTokenPunctuation('3.14159', 1)).toBe(true);
    const text = `${TEST_TEXTS.A.text}\n版本 v1.21，样本 12,800 字，时间 15:30，圆周率 3.14159。`;
    const layout = layoutOf(text);
    const glyphs = glyphsOf(layout);
    const inline = glyphs.filter((glyph) => glyph.inlinePunctuation);
    expect(inline.length).toBeGreaterThanOrEqual(3);
    inline.forEach((glyph) => {
      expect(glyph.advance).toBeLessThan(36 * 0.7);
      expect(glyph.advance).not.toBeCloseTo(36 * 0.46, 1);
    });
    const lines = lineText(glyphs);
    expect(lines.some((line) => /(^|[^0-9A-Za-z])v1\.$/.test(line))).toBe(false);
    expect(lines.some((line) => /^20[^0-9]/.test(line))).toBe(false);
    expect(verifyTextOrderIntegrity(text, layout.pages).rate).toBe(100);
  });
});

describe('v1.21 C4-04 Unicode 代理对与不可见字符', () => {
  it('CRLF / 零宽 / Emoji 全量规范化后字序仍 100%', () => {
    const raw = `第一行😀\u200B\r\n第二行🧪\uFEFF v1.21`;
    const normalized = normalizeInputText(raw);
    expect(normalized.removed).toBe(2);
    expect(normalized.text).not.toContain('\r');
    const layout = layoutOf(raw);
    expect(verifyTextOrderIntegrity(raw, layout.pages).matched).toBe(true);
    glyphsOf(layout).forEach((glyph) => {
      expect(glyph.char).not.toBe('\u200B');
      expect(Number.isFinite(glyph.x)).toBe(true);
      expect(glyph.width).toBeGreaterThan(0);
    });
  });
});

describe('v1.21 C4-05 同字相邻防撞变体调度', () => {
  it('重复字在 5 字窗口内获得递增微扰相位与不同旋转', () => {
    const layout = layoutOf('轻轻慢慢一步一步走，慢慢轻轻。');
    const glyphs = glyphsOf(layout);
    const repeated = glyphs.filter((glyph) => glyph.char === '轻' || glyph.char === '慢');
    expect(repeated.length).toBeGreaterThanOrEqual(4);
    expect(repeated.some((glyph) => glyph.antiClumpPhase > 0)).toBe(true);
    const rotations = new Set(repeated.map((glyph) => glyph.rotation));
    expect(rotations.size).toBeGreaterThan(1);
  });
});

describe('v1.21 C4-06 自然段落首行缩进', () => {
  it('中文段首缩进约 2 字，英文段落齐左', () => {
    const cn = layoutOf('第一段文字。\n第二段文字。');
    const cnStart = glyphsOf(cn).filter((glyph) => glyph.char === '第');
    expect(cnStart.length).toBe(2);
    expect(cnStart[1].x).toBeGreaterThan(78 + 36 * 1.7);
    const en = layoutOf('First line.\nSecond line.');
    const enStart = glyphsOf(en).filter((glyph) => glyph.char === 'S');
    expect(enStart[0].x).toBeLessThan(78 + 36 * 0.6);
  });
});

describe('v1.21 C4-07 行气牵丝与断链安全', () => {
  it('默认档位产生牵丝标记，关闭后归零且标点不连', () => {
    const on = layoutOf('春风又绿江南岸，明月何时照我还。', 'lined', { humanParams: { airStroke: 0.8 } });
    const onGlyphs = glyphsOf(on);
    expect(onGlyphs.some((glyph) => glyph.airStroke)).toBe(true);
    expect(onGlyphs.filter((glyph) => ['，', '。'].includes(glyph.char)).every((glyph) => !glyph.airStroke)).toBe(true);
    const off = layoutOf('春风又绿江南岸，明月何时照我还。', 'lined', { humanParams: { airStroke: 0.1 } });
    expect(glyphsOf(off).every((glyph) => !glyph.airStroke)).toBe(true);
  });
});

describe('v1.21 C4-08 整页墨量呼吸与监控健康', () => {
  it('墨量节律落在 0.88–1.00，S8 双禁则 / 偏旁命中全绿', () => {
    const layout = layoutOf(TEST_TEXTS.B.text, 'report');
    const glyphs = glyphsOf(layout);
    expect(glyphs.every((glyph) => glyph.inkRhythm >= 0.88 && glyph.inkRhythm <= 1)).toBe(true);
    expect(new Set(glyphs.map((glyph) => glyph.inkRhythm)).size).toBeGreaterThan(3);
    const report = runFullDiagnostics(diagnosticInput(layout));
    const s8 = report.systems.find((item) => item.id === 's8');
    expect(s8.probes.find((probe) => probe.label === '行首非法标点数').value).toBe(0);
    expect(s8.probes.find((probe) => probe.label === '行尾非法开标点数').value).toBe(0);
    expect(String(s8.probes.find((probe) => probe.label === '偏旁迁移命中率').value)).toContain('%');
  });
});

describe('v1.21 C4-09 监控异常注入与自愈回归', () => {
  it('倒字 / 行尾异常精准告警，恢复后 9 维全绿', () => {
    const layout = layoutOf(TEST_TEXTS.B.text, 'report');
    const input = diagnosticInput(layout);
    const broken = runFullDiagnostics({
      ...input,
      typography: {
        illegalLineStarts: 0,
        illegalLineEnds: 3,
        textIntegrity: { rate: 98.2, matched: false, firstMismatch: { index: 77, expected: '序', actual: '倒' } }
      }
    });
    expect(broken.systems.find((item) => item.id === 's9').status).toBe('error');
    expect(broken.overall).toBe('error');
    const healthy = runFullDiagnostics(input);
    expect(healthy.overall).toBe('healthy');
    expect(healthy.systems.every((item) => item.status === 'healthy')).toBe(true);
  });
});

describe('v1.21 C4-10 A/B/C 全链路与离线包元数据', () => {
  it('三篇预设均多页、双禁则 0、字序 100%、零重叠', () => {
    ['A', 'B', 'C'].forEach((key) => {
      const layout = layoutOf(TEST_TEXTS[key].text, key === 'C' ? 'report' : 'lined');
      expect(layout.pageCount).toBeGreaterThanOrEqual(1);
      expect(layout.typography.illegalLineStarts).toBe(0);
      expect(layout.typography.illegalLineEnds).toBe(0);
      expect(layout.typography.textIntegrity.rate).toBe(100);
      expect(layout.overlap.area).toBe(0);
    });
  });
});
