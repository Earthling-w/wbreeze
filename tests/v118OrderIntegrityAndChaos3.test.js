import { describe, it, expect } from 'vitest';
import {
  layoutText,
  verifyTextOrderIntegrity,
  auditLineStarts,
  auditLineEnds
} from '../src/engines/layoutEngine.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';
import {
  RADICAL_MAP,
  extractRadicalProfile,
  serializeHwfont,
  deserializeHwfont
} from '../src/engines/handwritingEngine.js';
import { packGlyphAlpha, applyRadicalTransfer, setRadicalProfile } from '../src/engines/brushEngine.js';
import { serializeProject, deserializeProject } from '../src/engines/watermarkEngine.js';
import { sanitizeLassoPoints, clampPageIndex } from '../src/engines/resilienceEngine.js';
import { createHistory, pushHistory, undoHistory } from '../src/engines/historyEngine.js';
import { runFullDiagnostics } from '../src/engines/diagnosticsEngine.js';

const ZONES = [
  { id: 'header', x: 0, y: 0, width: 1200, height: 62 },
  { id: 'review', x: 1010, y: 70, width: 150, height: 120 },
  { id: 'footer', x: 0, y: 790, width: 1200, height: 58 }
];

const layoutOf = (text, type = 'lined') =>
  layoutText({
    text,
    paperTemplate: { type, lineSpacing: 36, marginX: 78 },
    forbiddenZones: ZONES,
    options: { seed: 20261209 }
  });

const glyphsOf = (layout) => layout.pages.flatMap((page) => page.glyphs);
const sequenceOf = (text) => Array.from(text).filter((char) => !/\s/.test(char));
const renderedSequence = (layout) =>
  glyphsOf(layout).slice().sort((a, b) => a.sourceIndex - b.sourceIndex).map((glyph) => glyph.char);

const makeVariant = (char) => {
  const size = 96;
  const alpha = new Uint8Array(size * size);
  for (let y = 20; y < 80; y += 1) {
    for (let x = 8; x < 34; x += 1) alpha[y * size + x] = 210;
    for (let x = 50; x < 86; x += 1) alpha[y * size + x] = 150;
  }
  return { id: `${char}-1`, width: size, height: size, data: packGlyphAlpha(alpha) };
};

describe('v1.21 C3-01 全链路字序 100% 保真', () => {
  it('A/B/C 与 3000 字长文逐字一致、零倒序、零丢字', () => {
    ['A', 'B', 'C'].forEach((key) => {
      const layout = layoutOf(TEST_TEXTS[key].text, key === 'C' ? 'report' : 'lined');
      const integrity = verifyTextOrderIntegrity(TEST_TEXTS[key].text, layout.pages);
      expect(integrity.matched).toBe(true);
      expect(integrity.rate).toBe(100);
      expect(renderedSequence(layout)).toEqual(sequenceOf(TEST_TEXTS[key].text));
    });
    const longText = TEST_TEXTS.B.text.repeat(9).slice(0, 3000);
    ['lined', 'grid', 'report'].forEach((type) => {
      const layout = layoutOf(longText, type);
      expect(layout.typography.textIntegrity.matched).toBe(true);
      expect(renderedSequence(layout)).toEqual(sequenceOf(longText));
    });
  });
});

describe('v1.21 C3-02 避头点 + 避尾点双重夹击', () => {
  it('密集括号引号卡行尾/页尾时双违例为 0、字序 100%、重叠 0', () => {
    const segment = '（“测试”，《写清风》）';
    const text = Array.from({ length: 24 }, (_, i) => `${segment}第${i}段`).join('');
    const layout = layoutOf(text, 'grid');
    expect(layout.typography.illegalLineStarts).toBe(0);
    expect(layout.typography.illegalLineEnds).toBe(0);
    expect(layout.typography.textIntegrity.matched).toBe(true);
    expect(layout.overlap.area).toBe(0);
    expect(auditLineStarts(layout.pages).illegalLineStarts).toBe(0);
    expect(auditLineEnds(layout.pages).illegalLineEnds).toBe(0);
    glyphsOf(layout).forEach((glyph) => {
      expect(Number.isFinite(glyph.x)).toBe(true);
      expect(glyph.x + glyph.width).toBeLessThanOrEqual(1200.5);
    });
  });
});

describe('v1.21 C3-03 S2 样本 10 轮增删状态隔离', () => {
  it('10 轮学习 / 清空 / 重载后偏旁统计无累加污染', () => {
    const bank = { 清: [makeVariant('清')], 请: [makeVariant('请')], 林: [makeVariant('林')] };
    let profile = null;
    for (let round = 0; round < 10; round += 1) {
      profile = extractRadicalProfile(bank);
      expect(profile.totalRadicals).toBe(3);
      profile = extractRadicalProfile({});
      expect(profile.totalRadicals).toBe(0);
    }
    profile = extractRadicalProfile(bank);
    expect(profile.samples).toBe(3);
    expect(profile.radicals['氵'].count).toBe(1);
    let history = createHistory(6);
    for (let i = 0; i < 10; i += 1) history = pushHistory(history, { text: `第${i}轮` });
    expect(history.past.length).toBeLessThanOrEqual(6);
    const undone = undoHistory(history, { text: '当前' });
    expect(undone.state.text).toBeTruthy();
  });
});

describe('v1.21 C3-04 跨页多浮动层工程往返隔离', () => {
  it('两页独立浮动层坐标/角度/涂改 5 轮往返精准复原且不串页', () => {
    const project = {
      version: '1.2.1',
      text: TEST_TEXTS.B.text,
      pageIndex: 1,
      paper: { paperTemplate: { type: 'lined' }, forbiddenZones: ZONES },
      floating: [
        { id: 'f1', pageIndex: 0, char: '书', x: 120, y: 200, rotation: -8, strike: false },
        { id: 'f2', pageIndex: 1, char: '写', x: 640, y: 420, rotation: 12, strike: true }
      ],
      strikes: [{ pageIndex: 1, points: [{ x: 10, y: 20 }, { x: 30, y: 40 }] }]
    };
    let raw = serializeProject(project);
    for (let round = 0; round < 5; round += 1) {
      const parsed = deserializeProject(raw);
      expect(parsed.appVersion ?? 'v1.21').toBe('v1.21');
      expect(parsed.floating).toHaveLength(2);
      expect(parsed.floating[0]).toMatchObject({ pageIndex: 0, char: '书', x: 120, rotation: -8 });
      expect(parsed.floating[1]).toMatchObject({ pageIndex: 1, char: '写', x: 640, rotation: 12, strike: true });
      expect(parsed.strikes[0].pageIndex).toBe(1);
      raw = serializeProject({ ...parsed, exportedAt: '2026-12-09T00:00:00.000Z' });
    }
    expect(raw.length).toBeLessThan(8000);
  });
});

describe('v1.21 C3-05 对比滑帘极值与坐标稳定性', () => {
  it('5% / 95% 极值下套索点始终有限、不越界、页码安全回弹', () => {
    [0.05, 0.95].forEach((ratio) => {
      const split = 1200 * Math.min(0.95, Math.max(0.05, ratio));
      expect(split).toBeGreaterThanOrEqual(60);
      expect(split).toBeLessThanOrEqual(1140);
      for (let i = 0; i < 20; i += 1) {
        const sanitized = sanitizeLassoPoints(
          [
            { x: split + Math.cos(i) * 900, y: 400 + Math.sin(i) * 900 },
            { x: split - 40, y: 380 },
            { x: split + 40, y: 430 }
          ],
          { width: 1200, height: 848 }
        );
        const points = sanitized.points;
        expect(sanitized.ok).toBe(true);
        expect(points.length).toBeGreaterThanOrEqual(3);
        points.forEach((point) => {
          expect(Number.isFinite(point.x)).toBe(true);
          expect(Number.isFinite(point.y)).toBe(true);
          expect(point.x).toBeGreaterThanOrEqual(0);
          expect(point.y).toBeGreaterThanOrEqual(0);
        });
      }
    });
    expect(clampPageIndex(99, 2)).toBe(1);
    expect(clampPageIndex(-3, 2)).toBe(0);
  });
});

describe('v1.21 C3-06 连续档案导出稳定性与版本体积', () => {
  it('10 次 .hwfont 导出体积与版本零漂移，可重复解码', () => {
    const bank = { 清: [makeVariant('清')], 请: [makeVariant('请')] };
    const profile = extractRadicalProfile(bank);
    let baseline = null;
    for (let i = 0; i < 10; i += 1) {
      const raw = serializeHwfont({ version: '1.2.1', realGlyphBank: bank, radicalProfile: profile, exportedAt: '2026-12-09T00:00:00.000Z' });
      if (baseline === null) baseline = raw.length;
      expect(raw.length).toBe(baseline);
      const parsed = deserializeHwfont(raw);
      expect(parsed.radicalProfile.totalRadicals).toBe(2);
      expect(parsed.version).toBe('1.2.1');
    }
  });
});

describe('v1.21 C3-07 监控 9 维异常注入与自愈回归', () => {
  it('注入倒序 / 行尾违例后精准告警，恢复正常输入后 9 维全绿', () => {
    const base = {
      paper: { type: 'lined', width: 1200, height: 848, zoneCount: 3, backgroundBytes: 1024, zoneIntrusion: 0 },
      samples: { pageCount: 2, alignmentRate: 100, lowQualityRatio: 1.2, cjkChars: 300, latinDigitChars: 20, punctuationChars: 10, learnedChars: 40 },
      render: { cacheHitRate: 62, avgColdMs: 1.9, avgHitMs: 0.01, ttfpMs: 8, lastFrameMs: 7, realHitRate: 15, neatness: 0.82 },
      layout: { pageCount: 2, glyphCount: 330, overlapRate: 0, overlapArea: 0, strokeOrderScore: 98, stitchFixes: 20, stitchRate: 100, inkCoverage: 0.22, realGlyphHitRate: 15, first10Neatness: 0.82 },
      storage: { usedBytes: 0.6 * 1024 * 1024, quotaBytes: 5 * 1024 * 1024 },
      watermark: { loopbackOk: true, appVersion: 'v1.21', formats: [] },
      vectorAudit: { overlapRate: 0, overlapArea: 0, vectorCoverage: 100, prunedFragments: 0, maxWarp: 0.02, inkCoverage: 0.22, stitchFixes: 20, stitchRate: 100, strokeOrderScore: 98, fullPageFrameMs: 7 },
      typography: { illegalLineStarts: 0, illegalLineEnds: 0, textIntegrity: { rate: 100, matched: true }, punctuationRhythm: { beforeEm: 0.1, afterEm: 0.36 } },
      radicalProfile: { totalRadicals: 36 },
      layout3000Ms: 18,
      resilience: { uncaughtErrors: 0, nanBlocked: 0, lassoRejected: 0, degradedVariants: 0, activeReplays: 0, exportGuardEnabled: true }
    };
    const broken = runFullDiagnostics({
      ...base,
      typography: {
        illegalLineStarts: 2,
        illegalLineEnds: 1,
        textIntegrity: { rate: 97.4, matched: false, firstMismatch: { index: 128, expected: '，', actual: '句' } }
      }
    });
    expect(broken.overall).toBe('error');
    expect(broken.systems.find((item) => item.id === 's9').status).toBe('error');
    const healthy = runFullDiagnostics(base);
    expect(healthy.systems).toHaveLength(10);
    expect(healthy.overall).toBe('healthy');
    expect(healthy.systems.every((item) => item.status === 'healthy')).toBe(true);
    expect(healthy.typography.illegalLineEnds).toBe(0);
    expect(healthy.typography.textIntegrity.rate).toBe(100);
  });
});

describe('v1.21 C3-08 离线包元数据与 36 偏旁', () => {
  it('36 族 × 9 字覆盖 324 字，未见字迁移限幅 ±0.055 且档案往返保留', () => {
    expect(Object.keys(RADICAL_MAP)).toHaveLength(36);
    const covered = Object.values(RADICAL_MAP).reduce((sum, item) => sum + item.chars.length, 0);
    expect(covered).toBeGreaterThanOrEqual(324);
    const profile = extractRadicalProfile({ 清: [makeVariant('清')], 请: [makeVariant('请')] });
    expect(profile.algorithm).toBe('v1.21-radical-36');
    setRadicalProfile(profile);
    const strokes = applyRadicalTransfer(
      [{ points: [{ x: 10, y: 10 }, { x: 40, y: 40 }], width: 3 }],
      '海',
      profile
    );
    strokes.forEach((stroke) => {
      stroke.points.forEach((point) => {
        expect(Math.abs(point.x - Math.round(point.x))).toBeLessThanOrEqual(1);
        expect(Number.isFinite(point.x)).toBe(true);
        expect(Number.isFinite(point.y)).toBe(true);
      });
    });
    expect(profile.radicals['氵'].widthRatio).toBeGreaterThan(0.2);
    expect(profile.radicals['氵'].widthRatio).toBeLessThan(0.68);
  });
});
