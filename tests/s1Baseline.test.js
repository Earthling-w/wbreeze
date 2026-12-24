import { describe, expect, it } from 'vitest';
import {
  describe as summarize,
  entryExitThickness,
  isCleanSlice,
  ksStatistic,
  pageMetrics,
  quantile,
  runThickness
} from '../scripts/corpus/metrics.mjs';

const makeAlpha = (size, painter) => {
  const alpha = new Uint8Array(size * size);
  painter(alpha, size);
  return alpha;
};

const makeSlice = (overrides = {}) => ({
  width: 96,
  height: 96,
  sourceX: 0,
  sourceY: 0,
  sourceWidth: 40,
  sourceHeight: 40,
  inkRatio: 0.18,
  alpha: makeAlpha(96, (alpha, size) => {
    for (let y = 20; y < 70; y += 1) {
      for (let x = 20; x < 70; x += 1) alpha[y * size + x] = 200;
    }
  }),
  ...overrides
});

describe('S1 · 单字洁净二次过滤', () => {
  it('正常单字通过，粘连大块与极小噪点被剔除', () => {
    const median = 40;
    expect(isCleanSlice(makeSlice(), median).ok).toBe(true);
    expect(isCleanSlice(makeSlice({ sourceWidth: 120, sourceHeight: 40 }), median).reason).toBe('aspect');
    expect(isCleanSlice(makeSlice({ sourceHeight: 80 }), median).reason).toBe('size');
    expect(isCleanSlice(makeSlice({ inkRatio: 0.005 }), median).reason).toBe('sparse');
    expect(isCleanSlice(makeSlice({ inkRatio: 0.85 }), median).reason).toBe('blob');
    expect(isCleanSlice({ sourceWidth: 0, sourceHeight: 0 }, median).reason).toBe('empty');
  });

  it('过滤阈值可覆盖且边界闭合', () => {
    const median = 40;
    expect(isCleanSlice(makeSlice({ sourceWidth: 18, sourceHeight: 40 }), median).ok).toBe(true); // 0.45
    expect(isCleanSlice(makeSlice({ sourceWidth: 16, sourceHeight: 19 }), median).reason).toBe('size');
    expect(isCleanSlice(makeSlice({ inkRatio: 0.6 }), median).ok).toBe(true); // 上界含
  });
});

describe('S1 · 法向笔宽与起收笔代理', () => {
  it('3px 竖线得到稳定游程厚度且长游程被排除', () => {
    const size = 96;
    const alpha = makeAlpha(size, (canvas, s) => {
      for (let y = 20; y < 80; y += 1) {
        for (let x = 30; x < 33; x += 1) canvas[y * s + x] = 220;
      }
    });
    const runs = runThickness(alpha, size, size);
    /* 行向游程 = 竖笔画宽度（3px）；列向游程 = 长竖线 60px，超过 12px 上限被排除 */
    expect(runs.horizontalThickness).toBeGreaterThanOrEqual(2);
    expect(runs.horizontalThickness).toBeLessThanOrEqual(4);
    expect(runs.verticalThickness).toBe(0);
  });

  it('左粗右细的横笔画得到 <1 的收笔比', () => {
    const size = 96;
    const alpha = makeAlpha(size, (canvas, s) => {
      for (let y = 40; y < 50; y += 1) {
        for (let x = 10; x < 60; x += 1) canvas[y * s + x] = 220;
      }
      for (let y = 46; y < 50; y += 1) {
        for (let x = 60; x < 86; x += 1) canvas[y * s + x] = 220;
      }
    });
    const ratio = entryExitThickness(alpha, size, size);
    expect(ratio).not.toBeNull();
    expect(ratio.ratio).toBeLessThan(1);
    expect(ratio.startThick).toBeGreaterThan(ratio.endThick);
  });
});

describe('S1 · 分位数与 KS 统计', () => {
  it('quantile 与 describe 在小样本上闭合', () => {
    const list = [1, 2, 3, 4, 5];
    expect(quantile(list, 0.5)).toBe(3);
    expect(quantile(list, 0.05)).toBe(1);
    expect(quantile(list, 0.95)).toBe(5);
    const stat = summarize(list);
    expect(stat.n).toBe(5);
    expect(stat.mean).toBe(3);
    expect(stat.std).toBeCloseTo(Math.sqrt(2), 6);
    expect(stat.skew).toBeCloseTo(0, 6);
  });

  it('空样本不产生 NaN', () => {
    const stat = summarize([]);
    Object.values(stat).forEach((value) => expect(Number.isFinite(value)).toBe(true));
  });

  it('KS 对完全分离与完全重合给出两端结果', () => {
    const separated = ksStatistic([1, 2, 3], [10, 11, 12]);
    expect(separated.d).toBe(1);
    expect(separated.p).toBeLessThan(0.05);
    const same = ksStatistic([1, 2, 3], [1, 2, 3]);
    expect(same.d).toBe(0);
    expect(same.p).toBeCloseTo(1, 6);
  });
});

describe('S1 · 页级指标与确定性复算', () => {
  const buildPage = () => {
    const slices = [];
    const rows = [];
    for (let row = 0; row < 4; row += 1) {
      const line = [];
      for (let col = 0; col < 5; col += 1) {
        const slice = makeSlice({
          sourceX: 60 + col * 60,
          sourceY: 100 + row * 70,
          sourceWidth: 44,
          sourceHeight: 46 + (row === 3 ? -4 : 0),
          inkRatio: 0.16 + col * 0.01
        });
        line.push(slice);
        slices.push(slice);
      }
      rows.push(line);
    }
    return { slices, rows };
  };

  it('同一输入两次计算逐字段一致（可复算）', () => {
    const first = pageMetrics(buildPage());
    const second = pageMetrics(buildPage());
    expect(first.medianHeight).toBe(second.medianHeight);
    expect(first.cleanCount).toBe(second.cleanCount);
    expect([...first.gaps]).toEqual([...second.gaps]);
    expect([...first.lineGaps]).toEqual([...second.lineGaps]);
    expect([...first.baselineRms]).toEqual([...second.baselineRms]);
    expect(first.drift).toBe(second.drift);
  });

  it('相邻字距与行距按中位字高归一', () => {
    const metrics = pageMetrics(buildPage());
    expect(metrics.gaps.length).toBe(16); // 4 行 × 4 个相邻对
    metrics.gaps.forEach((value) => expect(value).toBeCloseTo(16 / metrics.medianHeight, 5));
    expect(metrics.lineGaps.length).toBe(3);
    expect(metrics.baselineRms.length).toBe(4);
    metrics.baselineRms.forEach((value) => expect(value).toBeLessThan(0.05)); // 同行齐平
  });

  it('洁净过滤会记录被剔除的粘连块与墨量过满块', () => {
    const page = buildPage();
    page.slices.push(makeSlice({ sourceX: 0, sourceY: 400, sourceWidth: 200, sourceHeight: 40 }));
    page.slices.push(makeSlice({ sourceX: 0, sourceY: 460, sourceWidth: 40, sourceHeight: 40, inkRatio: 0.9 }));
    const metrics = pageMetrics(page);
    expect(metrics.rejected.aspect).toBe(1);
    expect(metrics.rejected.blob).toBe(1);
    expect(metrics.cleanCount).toBe(20);
    expect(metrics.smudgeRate).toBeGreaterThan(0);
  });
});
