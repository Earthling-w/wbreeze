import { describe, expect, it } from 'vitest';
import { detectHorizontalLines, detectSkewAngleFromGray } from '../src/engines/paperEngine.js';
import {
  analyzeHandwritingSample,
  deserializeHwfont,
  estimateHwfontArchive,
  serializeHwfont
} from '../src/engines/handwritingEngine.js';
import { renderBrushStroke } from '../src/engines/brushEngine.js';

const makeGray = (width, height, value = 250) => new Uint8Array(width * height).fill(value);

const drawLine = (gray, width, x0, x1, y, thickness = 1, value = 24) => {
  for (let x = x0; x <= x1; x += 1) {
    for (let dy = 0; dy < thickness; dy += 1) {
      const index = (y + dy) * width + x;
      if (index >= 0 && index < gray.length) gray[index] = value;
    }
  }
};

const makeHandwritingImage = (width = 360, height = 420, glyphColumns = 6, glyphRows = 8) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 252;
    data[i + 1] = 252;
    data[i + 2] = 250;
    data[i + 3] = 255;
  }

  const paint = (x, y, color = 28) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const index = (y * width + x) * 4;
    data[index] = color;
    data[index + 1] = color;
    data[index + 2] = color;
    data[index + 3] = 255;
  };
  const rect = (x, y, w, h, color = 28) => {
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) paint(x + dx, y + dy, color);
    }
  };

  const cellWidth = width / glyphColumns;
  const cellHeight = height / glyphRows;
  for (let row = 0; row < glyphRows; row += 1) {
    for (let column = 0; column < glyphColumns; column += 1) {
      const x = Math.round(column * cellWidth + cellWidth * 0.25);
      const y = Math.round(row * cellHeight + cellHeight * 0.25);
      const size = Math.round(Math.min(cellWidth, cellHeight) * 0.52);
      rect(x + Math.round(size * 0.45), y, 3, size);
      rect(x, y + Math.round(size * 0.22), size, 3);
      rect(x, y + Math.round(size * 0.66), size, 3);
      if (row === 0 && column === 1) {
        const wideWidth = Math.round(size * 1.5);
        const wideHeight = Math.round(size * 0.7);
        rect(x, y + size + 2, wideWidth, 3);
        rect(x, y + size + 2, 3, wideHeight);
        rect(x, y + size + wideHeight, wideWidth, 3);
      }
    }
  }

  return { data, width, height };
};

describe('S1 自动纠偏与中位数行距', () => {
  it('能识别 +5° 倾斜样张并返回反向纠偏角', () => {
    const width = 420;
    const height = 320;
    const gray = makeGray(width, height);
    const slope = Math.tan((5 * Math.PI) / 180);
    for (let base = 50; base <= 270; base += 30) {
      for (let x = 20; x < width - 20; x += 1) {
        const y = Math.round(base + (x - width / 2) * slope);
        for (let dy = 0; dy < 2; dy += 1) {
          const index = (y + dy) * width + x;
          if (index >= 0 && index < gray.length) gray[index] = 26;
        }
      }
    }

    const result = detectSkewAngleFromGray(gray, width, height, { range: 6, step: 1 });
    expect(Math.abs(result.angle + 5)).toBeLessThanOrEqual(1.5);
    expect(result.inkCount).toBeGreaterThan(1000);
  });

  it('水平样张的纠偏角接近 0', () => {
    const width = 300;
    const height = 240;
    const gray = makeGray(width, height);
    for (let base = 40; base <= 200; base += 32) {
      drawLine(gray, width, 20, 280, base, 2, 30);
    }
    const result = detectSkewAngleFromGray(gray, width, height, { range: 6, step: 1 });
    expect(Math.abs(result.angle)).toBeLessThanOrEqual(1);
  });

  it('排除顶部表头后中位数行距误差 ≤ 2px', () => {
    const width = 600;
    const height = 500;
    const gray = makeGray(width, height);
    for (let y = 0; y < 70; y += 1) {
      drawLine(gray, width, 40, 560, y, 1, 20);
    }
    [120, 160, 200, 260, 300, 340].forEach((y) => {
      drawLine(gray, width, 80, 540, y, 2, 30);
    });

    const result = detectHorizontalLines(gray, width, height, { excludeTopRatio: 0.16 });
    expect(result.spacing).toBeGreaterThan(0);
    expect(Math.abs(result.spacing - 40)).toBeLessThanOrEqual(2);
    expect(result.lines.every((line) => line >= height * 0.16)).toBe(true);
  });
});

describe('S2 手写基因与三档路由', () => {
  const image = makeHandwritingImage();

  it('对合成手写像素矩阵输出有效基因参数', () => {
    const result = analyzeHandwritingSample([image], { pageCount: 1 });
    expect(result.genes.validGlyphs).toBeGreaterThan(20);
    expect(result.genes.uniqueGlyphs).toBeGreaterThan(0);
    expect(Math.abs(result.genes.slantDeg)).toBeLessThan(12);
    expect(result.genes.strokeWidth).toBeGreaterThan(1);
    expect(result.genes.strokeWidth).toBeLessThan(8);
    expect(result.genes.sizeVariance).toBeGreaterThanOrEqual(0);
    expect(result.genes.densityRatio).toBeGreaterThan(0.05);
    expect(result.genes.densityRatio).toBeLessThan(0.95);
    expect(result.genes.ligatureTendency).toBeGreaterThan(0);
  });

  it('4 / 12 / 20 页分别路由到少 / 中 / 多样本', () => {
    const few = analyzeHandwritingSample(Array.from({ length: 4 }, () => image), { pageCount: 4 });
    const medium = analyzeHandwritingSample(Array.from({ length: 12 }, () => image), {
      pageCount: 12
    });
    const many = analyzeHandwritingSample(Array.from({ length: 20 }, () => image), {
      pageCount: 20
    });
    expect(few.tier.id).toBe('few');
    expect(medium.tier.id).toBe('medium');
    expect(many.tier.id).toBe('many');
  });

  it('四级粒度建档顺序与渲染优先级相反且随覆盖度解锁', () => {
    const few = analyzeHandwritingSample(Array.from({ length: 4 }, () => image), { pageCount: 4 });
    const many = analyzeHandwritingSample(Array.from({ length: 20 }, () => image), {
      pageCount: 20
    });
    expect(few.granularity.buildOrder).toEqual(['stroke', 'component', 'character', 'block']);
    expect(few.granularity.renderOrder).toEqual(['block', 'character', 'component', 'stroke']);
    expect(many.granularity.unlocked.length).toBeGreaterThanOrEqual(
      few.granularity.unlocked.length
    );
    expect(few.granularity.unlocked).toContain('stroke');
  });
});

describe('S3 .hwfont 档案与虚拟物理笔刷', () => {
  const archive = {
    format: 'WBREEZE-HWFONT-V1',
    version: '1.0.0',
    exportedAt: '2026-12-08T00:00:00.000Z',
    watermark: 'WBREEZE-LOCAL-V1',
    genes: {
      slantDeg: 6.4,
      strokeWidth: 3.21,
      sizeVariance: 12.5,
      densityRatio: 0.281,
      ligatureTendency: 0.34,
      uniqueGlyphs: 186,
      validGlyphs: 420
    },
    tier: 'medium',
    granularity: [
      { id: 'stroke', label: '细节单笔画', ready: 420, total: 3500 },
      { id: 'character', label: '整字 PCA 流形', ready: 120, total: 3500 }
    ],
    wordbank: { script: 'simplified', domain: 'medical', level: 'level-2' },
    quota: { tier: 'balanced', variants: 28605, megabytes: 2.91, cpuMs: 0.78 },
    brushParams: { pressure: 0.72, tilt: 0.5, speed: 0.62, inkLoad: 0.78, springBack: 0.44 },
    humanParams: { jitter: 0.35, pause: 0.42, fatigue: 0.28, slant: 0.18, spacing: 0.36 },
    sampleSummary: { pageCount: 12, coverage: 0.66, uniqueGlyphs: 186 }
  };

  it('序列化 / 反序列化 100% 往返一致', () => {
    const restored = deserializeHwfont(serializeHwfont(archive));
    /* v1.21 新增可选字段 brushParams.fineTipScale（细笔校准），旧档案缺省回退 1.0；
       其余字段仍要求 100% 往返一致。 */
    const { fineTipScale, ...restoredBrush } = restored.brushParams;
    expect(fineTipScale).toBe(1);
    expect({ ...restored, brushParams: restoredBrush }).toEqual(archive);
  });

  it('损坏或错误格式的档案抛出中文错误', () => {
    expect(() => deserializeHwfont('not-json')).toThrow('笔迹档案解析失败');
    expect(() => deserializeHwfont('{"format":"OTHER"}')).toThrow('不是有效的 .hwfont 笔迹档案');
  });

  it('字频配额体积落在 1–5 MB 且单字 CPU < 2ms', () => {
    ['compact', 'balanced', 'authentic'].forEach((tier) => {
      const estimate = estimateHwfontArchive({ tier });
      expect(estimate.megabytes).toBeGreaterThanOrEqual(1);
      expect(estimate.megabytes).toBeLessThanOrEqual(5);
      expect(estimate.cpuMs).toBeLessThan(2);
      expect(estimate.variants).toBeGreaterThan(0);
    });
  });

  it('物理笔刷单字渲染耗时 < 5ms 且产出有效路径', () => {
    const points = Array.from({ length: 48 }, (_, index) => ({
      x: 20 + index * 4.2,
      y: 70 + Math.sin(index / 4.5) * 26,
      pressure: 0.55 + (index % 7) * 0.05,
      z: index > 40 ? 0.4 : 0.05
    }));

    const calls = [];
    const ctx = {
      save() {},
      restore() {},
      beginPath() {},
      moveTo(...args) {
        calls.push(args);
      },
      lineTo(...args) {
        calls.push(args);
      },
      closePath() {},
      fill() {},
      stroke() {},
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1
    };

    let fastest = Infinity;
    let result = null;
    for (let run = 0; run < 6; run += 1) {
      const started = performance.now();
      result = renderBrushStroke(ctx, points, {
        pressure: 0.82,
        tilt: 0.55,
        speed: 0.6,
        inkLoad: 0.8,
        springBack: 0.5
      });
      fastest = Math.min(fastest, performance.now() - started);
    }

    expect(fastest).toBeLessThan(5);
    expect(result.pointCount).toBeGreaterThan(10);
    expect(result.length).toBeGreaterThan(20);
    expect(result.path.every((point) => Number.isFinite(point.width))).toBe(true);
    expect(calls.length).toBeGreaterThan(10);
    expect(renderBrushStroke(null, points, {})).toHaveProperty('pointCount');
  });
});
