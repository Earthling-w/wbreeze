import { describe, expect, it } from 'vitest';
import { autoGenerateForbiddenZones } from '../src/engines/paperEngine.js';
import {
  layoutText,
  lassoSelectGlyphs,
  pointInPolygon,
  polygonDirection,
  polygonSignedArea,
  rectIntersectionArea
} from '../src/engines/layoutEngine.js';
import {
  analyzeHandwritingSample,
  buildReconstruction
} from '../src/engines/handwritingEngine.js';
import {
  buildWatermarkPayload,
  deserializeProject,
  embedWatermark,
  extractWatermark,
  serializeProject
} from '../src/engines/watermarkEngine.js';

const WIDTH = 1200;
const HEIGHT = 848;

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
    }
  }
  return { data, width, height };
};

const autocorrelation = (values) => {
  if (values.length < 3) return 0;
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < values.length - 1; i += 1) {
    numerator += (values[i] - average) * (values[i + 1] - average);
  }
  values.forEach((value) => {
    denominator += (value - average) ** 2;
  });
  return denominator ? numerator / denominator : 0;
};

const SAMPLE_TEXT =
  '春风又绿江南岸明月何时照我还落笔见自己一心一意写字读书清风山水长天地人和宁静致远纸上得来终觉浅绝知此事要躬行';

describe('S2 四级粒度阶梯与质心对齐', () => {
  const image = makeHandwritingImage();

  it('20 页示例解锁全部四级粒度，4 / 12 页保持清晰阶梯', () => {
    const few = analyzeHandwritingSample(Array.from({ length: 4 }, () => image), { pageCount: 4 });
    const medium = analyzeHandwritingSample(Array.from({ length: 12 }, () => image), { pageCount: 12 });
    const many = analyzeHandwritingSample(Array.from({ length: 20 }, () => image), { pageCount: 20 });

    expect(few.granularity.unlocked).toEqual(['stroke']);
    expect(medium.granularity.unlocked).toEqual(['stroke', 'component']);
    expect(many.granularity.unlocked).toEqual(['stroke', 'component', 'character', 'block']);
  });

  it('自重建质心偏差 < 3.0px', () => {
    const analysis = analyzeHandwritingSample([image], { pageCount: 20 });
    const preview = buildReconstruction(image, analysis.genes);
    expect(preview.originalPaths.length).toBeGreaterThan(0);
    expect(preview.metrics.centroidOffset).toBeLessThan(3);
  });
});

describe('S4 纸型耦合排版与禁写区避让', () => {
  it('报告单 3 处禁写区上排 250 字，所有字块与禁写区交集面积为 0', () => {
    const zones = autoGenerateForbiddenZones('report', WIDTH, HEIGHT);
    expect(zones).toHaveLength(3);
    const text = SAMPLE_TEXT.repeat(6).slice(0, 250);
    const layout = layoutText({
      text,
      paperTemplate: { type: 'report', lineSpacing: 34, marginX: 78 },
      forbiddenZones: zones
    });

    expect(layout.glyphCount).toBe(250);
    layout.pages.forEach((page) => {
      page.glyphs.forEach((glyph) => {
        zones.forEach((zone) => {
          expect(rectIntersectionArea(glyph, zone)).toBe(0);
        });
      });
    });
  });

  it('纸型统计可区分空白 / 横线 / 方格', () => {
    const text = SAMPLE_TEXT.repeat(3).slice(0, 160);
    const base = { text, forbiddenZones: [], options: { fontSize: 40 } };
    const blank = layoutText({ ...base, paperTemplate: { type: 'blank', lineSpacing: 38, marginX: 78 } });
    const lined = layoutText({ ...base, paperTemplate: { type: 'lined', lineSpacing: 38, marginX: 78 } });
    const grid = layoutText({ ...base, paperTemplate: { type: 'grid', lineSpacing: 38, marginX: 78 } });

    expect(blank.stats.lineSlopeAbsMean).toBeGreaterThan(lined.stats.lineSlopeAbsMean);
    expect(lined.stats.charGapVariance).toBeGreaterThan(grid.stats.charGapVariance);
    expect(grid.stats.fontSizeVariance).toBeGreaterThan(lined.stats.fontSizeVariance);
  });

  it('前 10 字高惯性下整齐度一阶自相关显著高于低惯性', () => {
    const text = '写'.repeat(140);
    const high = layoutText({
      text,
      paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
      forbiddenZones: [],
      options: { inertia: 0.85 }
    });
    const low = layoutText({
      text,
      paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
      forbiddenZones: [],
      options: { inertia: 0 }
    });
    const highCorrelation = autocorrelation(high.inertiaSeries.map((item) => item.neatness));
    const lowCorrelation = autocorrelation(low.inertiaSeries.map((item) => item.neatness));
    expect(highCorrelation).toBeGreaterThan(lowCorrelation + 0.2);
  });
});

describe('柳叶套索几何判定', () => {
  const clockwise = [
    { x: 20, y: 20 },
    { x: 220, y: 20 },
    { x: 220, y: 220 },
    { x: 20, y: 220 }
  ];
  const counterclockwise = [...clockwise].reverse();

  it('有向面积符号与视觉方向一致', () => {
    expect(polygonSignedArea(clockwise)).toBeGreaterThan(0);
    expect(polygonDirection(clockwise)).toBe('clockwise');
    expect(polygonSignedArea(counterclockwise)).toBeLessThan(0);
    expect(polygonDirection(counterclockwise)).toBe('counterclockwise');
  });

  it('点在多边形内判定准确', () => {
    expect(pointInPolygon({ x: 110, y: 110 }, clockwise)).toBe(true);
    expect(pointInPolygon({ x: 300, y: 110 }, clockwise)).toBe(false);
  });

  it('顺时针四角全含才选中，逆时针触碰即选中', () => {
    const glyph = { id: 'g1', x: 90, y: 90, width: 40, height: 40, rotation: 0 };
    const outside = [{ x: 80, y: 80 }, { x: 170, y: 80 }, { x: 170, y: 170 }, { x: 80, y: 170 }];
    const strictInner = [{ x: 100, y: 100 }, { x: 110, y: 100 }, { x: 110, y: 110 }, { x: 100, y: 110 }];

    expect(lassoSelectGlyphs(outside, [glyph], 'clockwise')).toContain('g1');
    expect(lassoSelectGlyphs(strictInner, [glyph], 'clockwise')).not.toContain('g1');
    expect(lassoSelectGlyphs(strictInner, [glyph], 'counterclockwise')).toContain('g1');
  });
});

describe('盲水印与 .wbproj 工程', () => {
  it('RGBA 像素写入后 100% 还原标识与 ISO 时间戳', () => {
    const width = 160;
    const height = 100;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 210;
      data[i + 1] = 205;
      data[i + 2] = 198;
      data[i + 3] = 255;
    }
    const imageData = { data, width, height };
    const payload = buildWatermarkPayload('2026-12-08T12:34:56.000Z');
    const embedded = embedWatermark(imageData, { payload });
    const extracted = extractWatermark(imageData);

    expect(embedded.copies).toBeGreaterThan(0);
    expect(extracted.found).toBe(true);
    expect(extracted.payload).toBe(payload);
    expect(extracted.timestamp).toBe('2026-12-08T12:34:56.000Z');
  });

  it('普通无水印图像明确返回未检测到水印', () => {
    const width = 160;
    const height = 100;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 220;
      data[i + 1] = 220;
      data[i + 2] = 220;
      data[i + 3] = 255;
    }
    expect(extractWatermark({ data, width, height }).found).toBe(false);
  });

  it('.wbproj 序列化往返 100% 一致且损坏文件抛出中文错误', () => {
    const project = {
      format: 'WBREEZE-PROJ-V1',
      version: '1.0.0',
      exportedAt: '2026-12-08T00:00:00.000Z',
      watermark: 'WBREEZE-LOCAL-V1',
      paper: {
        paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
        forbiddenZones: [{ id: 'z1', label: '页眉', x: 0, y: 0, width: 1200, height: 72 }]
      },
      brush: {
        brushParams: { pressure: 0.72, tilt: 0.5, speed: 0.62, inkLoad: 0.78, springBack: 0.44 },
        humanParams: { jitter: 0.35, pause: 0.42, fatigue: 0.28, slant: 0.18, spacing: 0.36 }
      },
      text: '落笔，见自己。',
      pageIndex: 0,
      transforms: { 'g-0-0': { dx: 3, dy: -2, angle: 4, scaleX: 1.02, scaleY: 0.98 } },
      floating: [{ id: 'g-0-1', char: '笔', x: 220, y: 180, width: 32, height: 32, rotation: 6 }],
      variants: { 'g-0-0': 2 },
      strikes: ['g-0-2']
    };

    expect(deserializeProject(serializeProject(project))).toEqual(project);
    expect(() => deserializeProject('not-json')).toThrow('工程文件解析失败');
    expect(() => deserializeProject('{"format":"OTHER"}')).toThrow('不是有效的 .wbproj 手稿工程');
  });
});
