import { describe, expect, it } from 'vitest';
import {
  applyRadicalTransfer,
  packGlyphAlpha,
  setRadicalProfile
} from '../src/engines/brushEngine.js';
import {
  deserializeHwfont,
  extractRadicalProfile,
  serializeHwfont
} from '../src/engines/handwritingEngine.js';
import { layoutText, auditLineStarts, NO_LINE_START } from '../src/engines/layoutEngine.js';
import { createHistory, pushHistory, undoHistory } from '../src/engines/historyEngine.js';
import { clampPageIndex, createReplayScheduler } from '../src/engines/resilienceEngine.js';
import { deserializeProject, serializeProject, buildWatermarkPayload, embedWatermark, extractWatermark } from '../src/engines/watermarkEngine.js';
import { deserializeTemplate, serializeTemplate } from '../src/engines/paperEngine.js';
import { runFullDiagnostics } from '../src/engines/diagnosticsEngine.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';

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
    handwritingGenes: { aspectRatio: 1.07, shoulderAngleDeg: 3.4, latinSlantDeg: -2.8, centerCompactness: 0.94, leftRightBias: 0.03 },
    options: { seed: 20261209, ...extra }
  });

const glyphsOf = (layout) => layout.pages.flatMap((page) => page.glyphs);

describe('v1.21 C2-01 行首避头点极限卡位', () => {
  it('15 行密集标点文本 0 个行首非法标点、无越界、无重叠', () => {
    const line = '这一行文字特意写得很长很长用来逼近右边界，';
    const text = Array.from({ length: 15 }, () => `${line}。`).join('');
    const layout = layoutOf(text);
    expect(layout.pageCount).toBeGreaterThanOrEqual(1);
    expect(layout.typography.illegalLineStarts).toBe(0);
    expect(layout.typography.punctuationRhythm).toEqual({ beforeEm: 0.1, afterEm: 0.36 });
    expect(layout.overlap.rate).toBe(0);
    glyphsOf(layout).forEach((glyph) => {
      expect(glyph.x + glyph.width).toBeLessThanOrEqual(1200.5);
      expect(Number.isFinite(glyph.x)).toBe(true);
    });
    expect(auditLineStarts(layout.pages).illegalLineStarts).toBe(0);
  });

  it('禁则标点集覆盖中文与英文常用收尾标点', () => {
    ['，', '。', '！', '？', '、', '；', '：', '）', '》', '”', ',', '.', '!', '?', ';', ':', ')', ']'].forEach(
      (char) => expect(NO_LINE_START.test(char)).toBe(true)
    );
  });
});

describe('v1.21 C2-02 跨页浮动 + 删字坍缩 + 撤销连环', () => {
  it('浮动层工程往返一致，页数坍缩后页码合法回弹，撤销栈稳定', () => {
    const project = {
      version: '1.2.1',
      text: TEST_TEXTS.B.text,
      pageIndex: 1,
      paper: { paperTemplate: { type: 'lined' }, forbiddenZones: ZONES },
      brush: { brushParams: { pressure: 0.6 }, humanParams: { jitter: 0.3 } },
      transforms: { 'char-1': { dx: 20, dy: 10 } },
      floating: [{ id: 'float-1', patch: { x: 420, y: 260 }, chars: ['清', '河', '湖', '海', '语'] }],
      variants: { 'char-1': 1 },
      strikes: ['char-2']
    };
    const restored = deserializeProject(serializeProject(project));
    expect(restored.floating).toHaveLength(1);
    expect(restored.transforms['char-1'].dx).toBe(20);
    const shortLayout = layoutOf('清风真迹');
    expect(shortLayout.pageCount).toBe(1);
    expect(clampPageIndex(restored.pageIndex, shortLayout.pageCount)).toBe(0);
    expect(restored.floating[0].patch.x).toBeLessThan(1200);
    expect(restored.floating[0].patch.y).toBeLessThan(848);

    let history = createHistory(20);
    let current = { text: '初始' };
    for (let i = 0; i < 5; i += 1) {
      history = pushHistory(history, current);
      current = { text: `第 ${i} 次` };
    }
    for (let i = 0; i < 5; i += 1) {
      const undone = undoHistory(history, current);
      history = undone.history;
      if (undone.state) current = undone.state;
    }
    expect(current.text).toBe('初始');
  });
});

describe('v1.21 C2-03 三类档案 5 轮连环导出/导入', () => {
  it('字段、版本号与体量零漂移', () => {
    let templateRaw = serializeTemplate({ name: '压力模板', paperType: 'report', lineSpacing: 36, marginX: 78, zones: ZONES });
    let hwfontRaw = serializeHwfont({
      brushParams: { pressure: 0.6 },
      humanParams: { jitter: 0.3 },
      sampleSummary: { pageCount: 2, coverage: 81, uniqueGlyphs: 76 },
      radicalProfile: { algorithm: 'v1.21-radical-36', totalRadicals: 1, radicals: { 氵: { widthRatio: 0.31, centerBias: 0.01 } } }
    });
    let projectRaw = serializeProject({
      text: TEST_TEXTS.A.text,
      paper: { paperTemplate: { type: 'report' }, forbiddenZones: ZONES },
      brush: { brushParams: { pressure: 0.6 }, humanParams: { jitter: 0.3 } }
    });
    const sizes = [];
    for (let round = 0; round < 5; round += 1) {
      const template = deserializeTemplate(templateRaw);
      templateRaw = serializeTemplate(template);
      const hwfont = deserializeHwfont(hwfontRaw);
      hwfontRaw = serializeHwfont(hwfont);
      const project = deserializeProject(projectRaw);
      projectRaw = serializeProject(project);
      sizes.push([templateRaw.length, hwfontRaw.length, projectRaw.length]);
    }
    sizes.forEach((row) => {
      expect(Math.abs(row[0] - sizes[0][0])).toBeLessThanOrEqual(2);
      expect(Math.abs(row[1] - sizes[0][1])).toBeLessThanOrEqual(2);
      expect(Math.abs(row[2] - sizes[0][2])).toBeLessThanOrEqual(2);
    });
    expect(JSON.parse(templateRaw).appVersion).toBe('v1.21');
    expect(JSON.parse(hwfontRaw).appVersion).toBe('v1.21');
    expect(JSON.parse(projectRaw).appVersion).toBe('v1.21');
    expect(JSON.parse(hwfontRaw).radicalProfile.radicals['氵'].widthRatio).toBe(0.31);
  });
});

describe('v1.21 C2-04 高频视口缩放与坐标映射', () => {
  it('900×600 / 1280×676 / 1920×1080 三档均无越界与 NaN', () => {
    [900, 1280, 1920].forEach((width) => {
      const height = width === 900 ? 600 : width === 1280 ? 676 : 1080;
      const layout = layoutOf(TEST_TEXTS.C.text, 'lined', { width, height });
      glyphsOf(layout).forEach((glyph) => {
        expect(Number.isFinite(glyph.x)).toBe(true);
        expect(Number.isFinite(glyph.y)).toBe(true);
        expect(glyph.x + glyph.width).toBeLessThanOrEqual(width + 0.5);
      });
      expect(layout.typography.illegalLineStarts).toBe(0);
    });
  });
});

describe('v1.21 C2-05 高频改字 + 监控常开压测', () => {
  it('连续 30 次文本切换不丢字、无 RAF 泄漏', () => {
    const scheduler = createReplayScheduler();
    for (let i = 0; i < 30; i += 1) {
      const layout = layoutOf(`${TEST_TEXTS.B.text.slice(0, 60)}第${i}次`);
      expect(layout.glyphCount).toBeGreaterThan(50);
      scheduler.request(() => {});
      scheduler.cancelAll();
    }
    expect(scheduler.active).toBe(0);
  });
});

describe('v1.21 C2-06 盲水印篡改拦截', () => {
  it('LSB 通道被整体破坏后不再误报通过', () => {
    const width = 320;
    const height = 220;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 244;
      data[i + 1] = 241;
      data[i + 2] = 234;
      data[i + 3] = 255;
    }
    const imageData = { width, height, data };
    const payload = buildWatermarkPayload('2026-12-09T00:00:00.000Z');
    embedWatermark(imageData, { payload });
    expect(extractWatermark(imageData).found).toBe(true);

    const damaged = imageData.data.slice();
    for (let i = 0; i < damaged.length; i += 4) {
      damaged[i] = 244;
      damaged[i + 1] = 241;
      damaged[i + 2] = 234;
      damaged[i + 3] = 255;
    }
    const result = extractWatermark({ width, height, data: damaged });
    expect(result.found).toBe(false);
    expect(result.payload).not.toBe(payload);
  });
});

describe('v1.21 C2-07 3000 字长文计时与切纸型', () => {
  it('横线 / 方格 / 报告单三纸型排版均 < 100 ms 且 ≥ 8 页', () => {
    const text = TEST_TEXTS.B.text.repeat(9).slice(0, 3000);
    ['lined', 'grid', 'report'].forEach((type) => {
      const started = performance.now();
      const layout = layoutOf(text, type);
      const elapsed = performance.now() - started;
      expect(elapsed).toBeLessThan(100);
      expect(layout.pageCount).toBeGreaterThanOrEqual(8);
      expect(layout.typography.illegalLineStarts).toBe(0);
      expect(layout.overlap.rate).toBe(0);
    });
  });
});

describe('v1.21 36 偏旁学习与未见字迁移', () => {
  const makeVariant = (char) => {
    const size = 96;
    const alpha = new Uint8Array(size * size);
    for (let y = 22; y < 76; y += 1) {
      for (let x = 10; x < 36; x += 1) alpha[y * size + x] = 220;
    }
    for (let y = 18; y < 82; y += 1) {
      for (let x = 52; x < 82; x += 1) alpha[y * size + x] = 160;
    }
    return { id: `${char}-1`, width: size, height: size, data: packGlyphAlpha(alpha) };
  };

  it('同类偏旁聚类出局部宽度比与重心偏移', () => {
    const profile = extractRadicalProfile({ 清: [makeVariant('清')], 请: [makeVariant('请')] });
    expect(profile.algorithm).toBe('v1.21-radical-36');
    expect(profile.totalRadicals).toBe(2);
    expect(profile.radicals['氵'].widthRatio).toBeGreaterThan(0.2);
    expect(profile.radicals['讠'].count).toBe(1);
    expect(profile.samples).toBe(2);
  });

  it('已学偏旁对未见字施加 ±0.055 限幅内的局部迁移', () => {
    const profile = extractRadicalProfile({ 清: [makeVariant('清')] });
    setRadicalProfile(profile);
    const strokes = [
      { points: [{ x: 0.2, y: 0.5, w: 0.03 }, { x: 0.6, y: 0.5, w: 0.03 }] }
    ];
    const migrated = applyRadicalTransfer(strokes, '河', profile);
    expect(migrated[0].points[0].x).not.toBe(strokes[0].points[0].x);
    expect(Math.abs(migrated[0].points[0].x - strokes[0].points[0].x)).toBeLessThanOrEqual(0.055);
    expect(migrated[0].points[1].x).toBe(strokes[0].points[1].x);
  });
});

describe('v1.21 三篇全新文本与监控探针', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A],
    ['B 纯中文', TEST_TEXTS.B],
    ['C 中英混合', TEST_TEXTS.C]
  ])('%s 两页、0 行首非法标点、0 重叠', (_label, item) => {
    const layout = layoutOf(item.text);
    expect(layout.pageCount).toBeGreaterThanOrEqual(1);
    expect(layout.typography.illegalLineStarts).toBe(0);
    expect(layout.overlap.area).toBe(0);
    expect(glyphsOf(layout).length).toBeGreaterThan(100);
  });

  it('S8 新增 2 项硬探针 + S3 3000 字耗时探针全绿', () => {
    const report = runFullDiagnostics({
      paper: { type: 'lined', width: 1200, height: 848, zoneCount: 3, backgroundBytes: 1024, zoneIntrusion: 0 },
      samples: { pageCount: 2, alignmentRate: 100, lowQualityRatio: 1.5, cjkChars: 330, latinDigitChars: 30, punctuationChars: 20, learnedChars: 34, reviewLines: [] },
      render: { cacheHitRate: 62, avgColdMs: 1.9, avgHitMs: 0.01, ttfpMs: 8, lastFrameMs: 7, realHitRate: 15, neatness: 0.82 },
      layout: { pageCount: 2, glyphCount: 380, overlapRate: 0, overlapArea: 0, strokeOrderScore: 98, stitchFixes: 20, stitchRate: 100, inkCoverage: 0.22, realGlyphHitRate: 15, first10Neatness: 0.82 },
      storage: { ratio: 0.2 },
      watermark: { loopbackOk: true, appVersion: 'v1.21', formats: [
        { name: '.wbpaper', ok: true, detail: 'v1.21' },
        { name: '.hwfont', ok: true, detail: 'v1.21' },
        { name: '.wbproj', ok: true, detail: 'v1.21' }
      ] },
      vectorAudit: { overlapRate: 0, overlapArea: 0, vectorCoverage: 100, prunedFragments: 0, maxWarp: 0.02, inkCoverage: 0.22, stitchFixes: 20, stitchRate: 100, strokeOrderScore: 98, fullPageFrameMs: 7 },
      typography: { illegalLineStarts: 0, punctuationRhythm: { beforeEm: 0.1, afterEm: 0.36 } },
      radicalProfile: { totalRadicals: 6 },
      layout3000Ms: 16.4,
      resilience: { uncaughtErrors: 0, nanBlocked: 0, lassoRejected: 0, degradedVariants: 0, activeReplays: 0, exportGuardEnabled: true }
    });
    expect(report.systems).toHaveLength(10);
    const s8 = report.systems.find((item) => item.id === 's8');
    expect(s8.probes).toHaveLength(12);
    const titles = s8.probes.map((probe) => probe.label);
    expect(titles).toContain('行首非法标点数');
    expect(titles).toContain('已学习偏旁覆盖数');
    expect(s8.probes.every((probe) => probe.status === 'healthy')).toBe(true);
    const s3 = report.systems.find((item) => item.id === 's3');
    expect(s3.probes.some((probe) => probe.label.includes('3000 字长文排版'))).toBe(true);
    expect(report.typography.illegalLineStarts).toBe(0);
    expect(report.radicalCoverage).toBe(6);
  });
});
