import { describe, expect, it } from 'vitest';
import { decodePng, encodePng } from '../scripts/corpus/png.mjs';
import {
  assignTrainBucket,
  classifySlice,
  evaluateS0Gates,
  orderPages,
  pageTier,
  planSplit,
  stableHash
} from '../scripts/corpus/split.mjs';
import { clusterSlicesByLine, evaluateSliceQuality, extractGlyphSlices } from '../src/engines/handwritingEngine.js';

const makeImage = (width, height, color = [248, 245, 238]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color[0];
    data[i + 1] = color[1];
    data[i + 2] = color[2];
    data[i + 3] = 255;
  }
  return { data, width, height };
};

const paintRect = (image, x0, y0, width, height, color) => {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
      const index = (y * image.width + x) * 4;
      image.data[index] = color[0];
      image.data[index + 1] = color[1];
      image.data[index + 2] = color[2];
      image.data[index + 3] = 255;
    }
  }
};

const buildSyntheticPage = () => {
  const image = makeImage(420, 300);
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 6; col += 1) {
      paintRect(image, 24 + col * 64, 30 + row * 84, 40, 46, [32, 30, 28]);
    }
  }
  return image;
};

describe('S0 · PNG 编解码（离线语料工具）', () => {
  it('RGBA 往返逐字节一致', () => {
    const image = makeImage(9, 7);
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = i % 251;
      image.data[i + 1] = (i * 3) % 241;
      image.data[i + 2] = (i * 7) % 233;
    }
    const restored = decodePng(encodePng(image));
    expect(restored.width).toBe(9);
    expect(restored.height).toBe(7);
    expect([...restored.data]).toEqual([...image.data]);
  });

  it('拒绝非 PNG 输入与非 8bit 数据', () => {
    expect(() => decodePng(Buffer.from('not a png'))).toThrow();
    const image = makeImage(4, 4);
    const png = encodePng(image);
    const corrupted = Buffer.from(png);
    corrupted[8 + 8 + 8] = 16; // bitDepth 改成 16
    expect(() => decodePng(corrupted)).toThrow();
  });
});

describe('S0 · 确定性切分（严禁按字切分）', () => {
  const buildEntries = () => {
    const sizes = { 1: 28, 2: 60, 3: 63, 4: 322 };
    const entries = [];
    Object.entries(sizes).forEach(([writer, count]) => {
      for (let i = 1; i <= count; i += 1) {
        entries.push({ writer, file: `IMG_${String(i).padStart(6, '0')}.heic` });
      }
    });
    return entries;
  };

  it('stableHash 稳定且页序与输入顺序无关', () => {
    expect(stableHash('4|a.heic')).toBe(stableHash('4|a.heic'));
    const entries = buildEntries();
    const shuffled = [...entries].reverse();
    const a = orderPages(entries).map((page) => `${page.writer}|${page.file}`);
    const b = orderPages(shuffled).map((page) => `${page.writer}|${page.file}`);
    expect(a).toEqual(b);
    expect(a).toHaveLength(entries.length);
  });

  it('每人 Blind 10 页、Blind 属于 Val、Val 与 Train 零交集', () => {
    const plan = planSplit(buildEntries());
    expect(plan.blind).toHaveLength(40);
    Object.values(plan.perWriter).forEach((item) => {
      expect(item.blind).toBe(10);
      expect(item.val).toBeGreaterThanOrEqual(10);
    });
    const key = (page) => `${page.writer}|${page.file}`;
    const valKeys = new Set(plan.val.map(key));
    plan.blind.forEach((page) => expect(valKeys.has(key(page))).toBe(true));
    const trainKeys = new Set(plan.train.map(key));
    plan.val.forEach((page) => expect(trainKeys.has(key(page))).toBe(false));
    expect(plan.val.length + plan.train.length).toBe(473);
  });

  it('重复执行两次结果完全一致', () => {
    const first = planSplit(buildEntries());
    const second = planSplit(buildEntries());
    expect(first.blind.map((page) => page.file)).toEqual(second.blind.map((page) => page.file));
    expect(first.val.map((page) => page.file)).toEqual(second.val.map((page) => page.file));
  });
});

describe('S0 · 分档与四类字符归类', () => {
  it('classifySlice 按相对高度与宽高比归类', () => {
    expect(classifySlice({ sourceHeight: 70, sourceWidth: 66, inkRatio: 0.2 }, 100)).toBe('cjk');
    expect(classifySlice({ sourceHeight: 60, sourceWidth: 22, inkRatio: 0.2 }, 100)).toBe('latinDigit');
    expect(classifySlice({ sourceHeight: 30, sourceWidth: 12, inkRatio: 0.1 }, 100)).toBe('punct');
    expect(classifySlice({ sourceHeight: 72, sourceWidth: 120, inkRatio: 0.03 }, 100)).toBe('punct');
  });

  it('pageTier 阈值边界正确', () => {
    expect(pageTier({ sliceCount: 40, highRate: 0.55 })).toBe('A');
    expect(pageTier({ sliceCount: 39, highRate: 0.9 })).toBe('B');
    expect(pageTier({ sliceCount: 12, highRate: 0.3 })).toBe('B');
    expect(pageTier({ sliceCount: 11, highRate: 0.9 })).toBe('C');
    expect(pageTier({ sliceCount: 200, highRate: 0.2 })).toBe('C');
  });

  it('assignTrainBucket 遵循 W1/W2/W3/W4 归属规则', () => {
    expect(assignTrainBucket({ writer: '1', stats: { tier: 'A' } })).toBe('train-b');
    expect(assignTrainBucket({ writer: '2', stats: { tier: 'A' } })).toBe('train-a');
    expect(assignTrainBucket({ writer: '2', stats: { tier: 'C' } })).toBe('train-b');
    expect(assignTrainBucket({ writer: '3', stats: { tier: 'A' } })).toBe('train-a');
    expect(assignTrainBucket({ writer: '3', stats: { tier: 'B' } })).toBe('train-b');
    expect(assignTrainBucket({ writer: '4', stats: { tier: 'A' } }, { w4TierAIndex: 10, w4TierACut: 20 })).toBe('train-a');
    expect(assignTrainBucket({ writer: '4', stats: { tier: 'A' } }, { w4TierAIndex: 25, w4TierACut: 20 })).toBe('train-b');
    expect(assignTrainBucket({ writer: '4', stats: { tier: 'B' } }, { w4TierAIndex: 0, w4TierACut: 20 })).toBe('train-b');
  });

  it('evaluateS0Gates 汇总分档、四类切片与复核率', () => {
    const pages = [
      { writer: '4', tier: 'A', sliceCount: 200, high: 180, review: 20, noise: 0, classes: { cjk: 180, latinDigit: 10, punct: 10 } },
      { writer: '3', tier: 'B', sliceCount: 100, high: 80, review: 20, noise: 0, classes: { cjk: 80, latinDigit: 10, punct: 10 } }
    ];
    const result = evaluateS0Gates(pages);
    expect(result.totals.slices).toBe(300);
    expect(result.totals.cjk).toBe(260);
    expect(result.tiers).toEqual({ A: 1, B: 1, C: 0 });
    expect(result.reviewRate).toBeCloseTo(13.3, 1);
    const aGate = result.gates.find((gate) => gate.id === 'a-tier');
    expect(aGate.pass).toBe(false); // A 档仅 1 页，未达 300
    const reviewGate = result.gates.find((gate) => gate.id === 'review-rate');
    expect(reviewGate.pass).toBe(true);
  });
});

describe('S0 · 引擎链路（真实像素 → 切片 → 质量门控）', () => {
  it('合成页可切出字块并给出质量分档', () => {
    const image = buildSyntheticPage();
    const slices = extractGlyphSlices(image, { size: 96, limit: 360 });
    expect(slices.length).toBeGreaterThan(10);
    const quality = evaluateSliceQuality(slices);
    expect(quality.total).toBe(slices.length);
    expect(quality.high + quality.review + quality.noise).toBe(quality.total);
    const rows = clusterSlicesByLine(slices);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(slices.rawComponentCount).toBeGreaterThanOrEqual(slices.length);
  });
});
