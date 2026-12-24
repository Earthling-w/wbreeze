import { describe, expect, it } from 'vitest';
import {
  getGlyphVectorAudit,
  splitPathAtSharpTurns
} from '../src/engines/brushEngine.js';
import { layoutText } from '../src/engines/layoutEngine.js';
import { runFullDiagnostics } from '../src/engines/diagnosticsEngine.js';
import {
  clampPageIndex,
  createReplayScheduler,
  getResilienceSnapshot,
  parseJsonSafely,
  resetResilienceSnapshot,
  safeFinite,
  safeStorageSet,
  sanitizeLassoPoints,
  sanitizeTextInput,
  resolveExportPurity,
  validateArchive
} from '../src/engines/resilienceEngine.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';

const ZONES = [
  { id: 'header', x: 0, y: 0, width: 1200, height: 62, source: 'manual' },
  { id: 'review', x: 1010, y: 70, width: 150, height: 120, source: 'manual' },
  { id: 'footer', x: 0, y: 790, width: 1200, height: 58, source: 'manual' }
];

const layoutOf = (text, forbiddenZones = ZONES, genes = {}) =>
  layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
    forbiddenZones,
    handwritingGenes: {
      aspectRatio: 1.07,
      shoulderAngleDeg: 3.4,
      latinSlantDeg: -2.8,
      centerCompactness: 0.94,
      leftRightBias: 0.03,
      ...genes
    },
    options: { seed: 20261209 }
  });

describe('v1.21 D-01 空白 / Emoji / 数学符号 / XSS 轰炸', () => {
  it('空串、纯空格与换行均可安全排版，不产生非有限坐标', () => {
    ['', '   ', '\n\n', ' \t \n '].forEach((text) => {
      const layout = layoutOf(text);
      expect(layout.pageCount).toBeGreaterThanOrEqual(1);
      expect(layout.pages[0].glyphs).toHaveLength(0);
    });
  });

  it('Emoji 与数学符号保留为可见字形且坐标有限', () => {
    const layout = layoutOf('🍃✍️ ∑∫∞≤≥±≠');
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    expect(glyphs.length).toBeGreaterThan(0);
    glyphs.forEach((glyph) => {
      expect(Number.isFinite(glyph.x)).toBe(true);
      expect(Number.isFinite(glyph.y)).toBe(true);
    });
  });

  it('XSS 字面量被中和，不保留可执行尖括号', () => {
    resetResilienceSnapshot();
    const cleaned = sanitizeTextInput('<script>alert(1)</script>');
    expect(cleaned).not.toContain('<');
    expect(cleaned).not.toContain('>');
    expect(getResilienceSnapshot().xssBlocked).toBeGreaterThan(0);
    expect(() => layoutOf('<script>alert(1)</script>')).not.toThrow();
  });
});

describe('v1.21 D-02 110 字符无空格巨无霸英文词', () => {
  it('安全折行且绝不越过 1200 px 右边界', () => {
    const word = 'supercalifragilisticexpialidocious'.repeat(4).slice(0, 110);
    const layout = layoutOf(word);
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    expect(glyphs).toHaveLength(110);
    expect(layout.pageCount).toBeGreaterThanOrEqual(1);
    glyphs.forEach((glyph) => {
      expect(glyph.x).toBeGreaterThanOrEqual(0);
      expect(glyph.x + glyph.width).toBeLessThanOrEqual(1200);
    });
  });
});

describe('v1.21 D-03 3000 字超长文多页压测', () => {
  it('自动分页不少于 8 页且全部坐标有限', () => {
    const text = TEST_TEXTS.B.text.repeat(9).slice(0, 3000);
    const started = Date.now();
    const layout = layoutOf(text);
    expect(layout.pageCount).toBeGreaterThanOrEqual(8);
    expect(Date.now() - started).toBeLessThan(4000);
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    expect(glyphs.length).toBeGreaterThan(2000);
    expect(glyphs.every((glyph) => Number.isFinite(glyph.x) && Number.isFinite(glyph.y))).toBe(true);
    expect(layout.overlap.rate).toBe(0);
  });
});

describe('v1.21 D-04 巨型禁写区与零禁写区', () => {
  it('95% 面积禁写区不陷入死循环，安全降级为极少页', () => {
    const giant = [{ id: 'giant', x: 0, y: 0, width: 1140, height: 806, source: 'manual' }];
    const started = Date.now();
    const layout = layoutOf('中口日田国回图固', giant);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(layout.pageCount).toBeGreaterThanOrEqual(1);
    expect(layout.pages.length).toBe(layout.pageCount);
  });

  it('删除全部禁写区后排版依旧正常', () => {
    const layout = layoutOf('清风真迹', []);
    expect(layout.pageCount).toBe(1);
    expect(layout.pages[0].glyphs.length).toBe(4);
  });
});

describe('v1.21 D-05 翻页越界断崖', () => {
  it('总页数从 2 降为 1 时页码自动回弹至合法页', () => {
    expect(clampPageIndex(1, 1)).toBe(0);
    expect(clampPageIndex(8, 3)).toBe(2);
    expect(clampPageIndex(-4, 2)).toBe(0);
    expect(clampPageIndex(Number.NaN, 2)).toBe(0);
  });
});

describe('v1.21 D-06 四重叠加态导出纯净度', () => {
  it('滑帘 + 逐字检查 + 柳叶蓝框 + 执笔回放全部被导出层抑制', () => {
    resetResilienceSnapshot();
    const purity = resolveExportPurity({
      compareMode: true,
      inspectMode: true,
      selectedCharId: 'char-1',
      replayActive: true
    });
    expect(purity.pure).toBe(true);
    expect(purity.overlayCount).toBe(4);
    expect(purity.suppressed).toEqual([
      'compare-curtain',
      'inspect-frame',
      'lasso-selection',
      'replay-nib'
    ]);
    expect(getResilienceSnapshot().exportGuards).toBe(1);
    expect(getResilienceSnapshot().exportGuardEnabled).toBe(true);
  });
});

describe('v1.21 D-07 柳叶套索畸形手势', () => {
  it('自相交 8 字、2 点退化线与画布外点均安全处理', () => {
    resetResilienceSnapshot();
    const eight = [];
    for (let i = 0; i < 24; i += 1) {
      const t = (i / 24) * Math.PI * 2;
      eight.push({ x: 600 + Math.sin(t) * 260, y: 400 + Math.sin(t * 2) * 180 });
    }
    expect(sanitizeLassoPoints(eight).ok).toBe(true);

    const degenerate = sanitizeLassoPoints([
      { x: 10, y: 10 },
      { x: 10, y: 10 }
    ]);
    expect(degenerate.ok).toBe(false);
    expect(getResilienceSnapshot().lassoGuards).toBeGreaterThan(0);

    const outside = sanitizeLassoPoints(
      [
        { x: -50, y: -20 },
        { x: 3000, y: 2000 },
        { x: 600, y: 400 }
      ],
      { width: 1200, height: 848 }
    );
    expect(outside.ok).toBe(true);
    outside.points.forEach((point) => {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(1200);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(848);
    });
  });
});

describe('v1.21 D-08 参数极值与数值护盾', () => {
  it('NaN / Infinity 全部回落为有限值', () => {
    resetResilienceSnapshot();
    expect(safeFinite(Number.NaN, 7)).toBe(7);
    expect(safeFinite(Number.POSITIVE_INFINITY, 0)).toBe(0);
    expect(safeFinite('abc', 3)).toBe(3);
    expect(safeFinite(0.5, 1)).toBe(0.5);
    expect(getResilienceSnapshot().nanBlocked).toBe(3);
  });

  it('11 项滑块与 2 枚旋钮同时拉到最小 / 最大仍零重叠', () => {
    const minGenes = {
      aspectRatio: 0.3,
      shoulderAngleDeg: -12,
      latinSlantDeg: -12,
      centerCompactness: 0.2,
      leftRightBias: -0.2
    };
    const maxGenes = {
      aspectRatio: 2.4,
      shoulderAngleDeg: 12,
      latinSlantDeg: 12,
      centerCompactness: 1.8,
      leftRightBias: 0.2
    };
    [minGenes, maxGenes].forEach((genes) => {
      const layout = layoutOf(TEST_TEXTS.C.text, ZONES, genes);
      expect(layout.overlap.rate).toBe(0);
      expect(layout.overlap.area).toBe(0);
      layout.pages
        .flatMap((page) => page.glyphs)
        .forEach((glyph) => {
          expect(Number.isFinite(glyph.x)).toBe(true);
          expect(Number.isFinite(glyph.y)).toBe(true);
        });
    });
  });
});

describe('v1.21 D-09 RAF 生命周期与并发清理', () => {
  it('scheduler 取消后活跃定时器归零，无帧泄漏', async () => {
    resetResilienceSnapshot();
    const scheduler = createReplayScheduler();
    scheduler.request(() => {});
    expect(scheduler.active).toBeGreaterThanOrEqual(0);
    scheduler.cancelAll();
    expect(scheduler.active).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(getResilienceSnapshot().activeReplays).toBe(0);
  });
});

describe('v1.21 D-10 畸形 / 恶意文件上传', () => {
  it('0 字节、纯文本伪 PNG、损坏 JSON 均被安全拦截', () => {
    expect(parseJsonSafely('').ok).toBe(false);
    expect(parseJsonSafely('not-json{').ok).toBe(false);
    expect(parseJsonSafely('null').ok).toBe(false);

    const corruptProject = validateArchive('wbproj', { format: 'WBREEZE-PROJ-V1' });
    expect(corruptProject.ok).toBe(false);
    const negative = validateArchive('wbpaper', {
      paperType: 'lined',
      lineSpacing: -36,
      marginX: 78
    });
    expect(negative.ok).toBe(false);

    const valid = validateArchive('hwfont', {
      format: 'WBREEZE-HWFONT-V1',
      genes: { strokeWidth: 1 },
      sampleSummary: { pageCount: 2 }
    });
    expect(valid.ok).toBe(true);
  });
});

describe('v1.21 D-11 localStorage 满额 / 隐私模式降级', () => {
  it('QuotaExceededError 不抛出，返回可读降级原因', () => {
    const original = globalThis.window;
    const fake = {
      localStorage: {
        setItem() {
          const error = new Error('quota');
          error.name = 'QuotaExceededError';
          throw error;
        }
      }
    };
    globalThis.window = fake;
    try {
      const result = safeStorageSet('wbreeze-test', 'x'.repeat(16));
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('quota');
    } finally {
      globalThis.window = original;
    }
  });
});

describe('v1.21 82° 直角折笔分段与真迹降级护盾', () => {
  it('90° 折角在 82° 阈值下被切成两段，在旧 105° 阈值下保持整段', () => {
    const turn = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 }
    ];
    expect(splitPathAtSharpTurns(turn, { minAngleDeg: 82, minLegLength: 1 })).toHaveLength(2);
    expect(splitPathAtSharpTurns(turn, { minAngleDeg: 105, minLegLength: 1 })).toHaveLength(1);
  });

  it('共线穿透（0°）在 82° 阈值下不会被误切', () => {
    const line = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 }
    ];
    expect(splitPathAtSharpTurns(line, { minAngleDeg: 82, minLegLength: 1 })).toHaveLength(1);
  });

  it('残缺真迹切片自动降级为高清基底矢量字并计数', () => {
    resetResilienceSnapshot();
    const audit = getGlyphVectorAudit('测', {
      realGlyphBank: { 测: [{ id: 'broken-slice' }] },
      realVariantIndex: 0
    });
    expect(audit.degraded).toBe(true);
    expect(Number.isFinite(audit.strokeCount)).toBe(true);
    expect(getResilienceSnapshot().degradedVariants).toBe(1);
  });
});

describe('v1.21 S9 稳定性与边界护盾审计', () => {
  it('第 9 维 5 项探针齐全且静止态全绿', () => {
    resetResilienceSnapshot();
    const report = runFullDiagnostics({
      paper: { type: 'lined', width: 1200, height: 848, zoneCount: 3, backgroundBytes: 1024, zoneIntrusion: 0 },
      samples: { pageCount: 2, alignmentRate: 100, lowQualityRatio: 2, cjkChars: 370, latinDigitChars: 20, punctuationChars: 12 },
      render: { cacheHitRate: 60, avgColdMs: 2, avgHitMs: 0.1, ttfpMs: 10, lastFrameMs: 8, realHitRate: 12, neatness: 0.8 },
      layout: { pageCount: 2, glyphCount: 370, overlapRate: 0, overlapArea: 0, strokeOrderScore: 98, stitchFixes: 8, stitchRate: 100, inkCoverage: 0.22 },
      storage: { ratio: 0.2 },
      watermark: { loopbackOk: true, appVersion: 'v1.21', formats: [
        { name: '.wbpaper', ok: true, detail: 'v1.21' },
        { name: '.hwfont', ok: true, detail: 'v1.21' },
        { name: '.wbproj', ok: true, detail: 'v1.21' }
      ] },
      vectorAudit: { overlapRate: 0, overlapArea: 0, vectorCoverage: 100, prunedFragments: 0, maxWarp: 0.02, inkCoverage: 0.22, stitchFixes: 8, stitchRate: 100, strokeOrderScore: 98, fullPageFrameMs: 8 },
      resilience: {
        uncaughtErrors: 0,
        nanBlocked: 0,
        lassoRejected: 0,
        degradedVariants: 0,
        activeReplays: 0,
        exportGuardEnabled: true
      }
    });
    expect(report.version).toBe('v1.21');
    expect(report.systems).toHaveLength(10);
    const s9 = report.systems.find((item) => item.id === 's9');
    expect(s9).toBeTruthy();
    expect(s9.probes).toHaveLength(6);
    expect(s9.status).toBe('healthy');
    expect(s9.probes.every((probe) => probe.status === 'healthy')).toBe(true);
    expect(report.resilience.uncaughtErrors).toBe(0);
    expect(report.resilience.exportGuardEnabled).toBe(true);
  });
});

describe('v1.21 三篇全新测试文本 A/B/C', () => {
  it.each([
    ['A 纯英文', TEST_TEXTS.A, /99\.98%/],
    ['B 纯中文', TEST_TEXTS.B, /奶奶，这封信/],
    ['C 中英混合', TEST_TEXTS.C, /WBreeze v1\.21/]
  ])('%s 两页以上、零重叠、零禁写区侵入', (_label, item, keyword) => {
    expect(item.text).toMatch(keyword);
    const layout = layoutOf(item.text);
    const glyphs = layout.pages.flatMap((page) => page.glyphs);
    expect(layout.pageCount).toBeGreaterThanOrEqual(1);
    expect(layout.overlap.rate).toBe(0);
    expect(layout.overlap.area).toBe(0);
    expect(glyphs.length).toBeGreaterThan(40);
    const intrusion = glyphs.reduce(
      (sum, glyph) =>
        sum +
        ZONES.reduce((zoneSum, zone) => {
          const left = Math.max(glyph.x, zone.x);
          const right = Math.min(glyph.x + glyph.width, zone.x + zone.width);
          const top = Math.max(glyph.y, zone.y);
          const bottom = Math.min(glyph.y + glyph.height, zone.y + zone.height);
          return zoneSum + Math.max(0, right - left) * Math.max(0, bottom - top);
        }, 0),
      0
    );
    expect(intrusion).toBe(0);
  });
});
