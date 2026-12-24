import { describe, expect, it } from 'vitest';
import { layoutText } from '../src/engines/layoutEngine.js';
import {
  fuseGlyphAlphaKernel,
  punctuationMarkGeometry,
  smoothStrokePoints
} from '../src/engines/brushEngine.js';
import { cloneWriterPreset, getWriterPreset } from '../src/data/writerPresets.js';

const layoutFor = (presetId, text, seed = 20261219) => {
  const preset = cloneWriterPreset(presetId);
  return layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
    forbiddenZones: [],
    brushParams: preset.brush,
    humanParams: preset.human,
    handwritingGenes: preset.genes,
    options: { fontSize: 34, seed, inertia: 0.82 }
  });
};

const cjkGlyphsOf = (layout) =>
  layout.pages.flatMap((page) => page.glyphs).filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char));

const turnAt = (a, b, c) => {
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-9 || l2 < 1e-9) return 0;
  return (Math.acos(Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y) / (l1 * l2)))) * 180) / Math.PI;
};

describe('S4.6 · 丝滑运笔曲线', () => {
  it('两轮 Chaikin + 亚像素重采样把阶梯抖动抹平，端点保持不动', () => {
    const staircase = [];
    for (let i = 0; i < 18; i += 1) {
      staircase.push({ x: i * 0.01, y: Math.round((i % 4) / 3) * 0.02 + (i % 2) * 0.008, w: 0.04 });
    }
    const smoothed = smoothStrokePoints(staircase, { passes: 2, minSamples: 24, maxSamples: 64 });
    expect(smoothed.length).toBeGreaterThanOrEqual(24);
    expect(smoothed[0].x).toBeCloseTo(staircase[0].x, 5);
    expect(smoothed[0].y).toBeCloseTo(staircase[0].y, 5);
    expect(smoothed[smoothed.length - 1].x).toBeCloseTo(staircase[staircase.length - 1].x, 5);
    expect(smoothed[smoothed.length - 1].y).toBeCloseTo(staircase[staircase.length - 1].y, 5);
    const maxTurn = (points) => {
      let value = 0;
      for (let i = 1; i < points.length - 1; i += 1) {
        value = Math.max(value, turnAt(points[i - 1], points[i], points[i + 1]));
      }
      return value;
    };
    expect(maxTurn(smoothed)).toBeLessThan(maxTurn(staircase));
  });

  it('≥82° 真实折角端点保留，不被切角抹圆', () => {
    const corner = [
      { x: 0.1, y: 0.5, w: 0.04 },
      { x: 0.3, y: 0.5, w: 0.04 },
      { x: 0.5, y: 0.5, w: 0.04 },
      { x: 0.5, y: 0.7, w: 0.04 },
      { x: 0.5, y: 0.9, w: 0.04 }
    ];
    const smoothed = smoothStrokePoints(corner, { passes: 2, cornerAngleDeg: 82, minSamples: 24 });
    const nearCorner = smoothed.some(
      (point) => Math.hypot(point.x - 0.5, point.y - 0.5) < 0.008
    );
    expect(nearCorner).toBe(true);
  });

  it('细笔融合使用温和实墨曲线：核心仍乌黑，边缘保留 1.5px 羽化', () => {
    const size = 96;
    const alpha = new Uint8Array(size * size);
    const top = 40;
    for (let y = top; y < top + 16; y += 1) {
      for (let x = 20; x < 76; x += 1) {
        alpha[y * size + x] = x <= 21 || x >= 74 ? (x === 20 || x === 75 ? 110 : 200) : 255;
      }
    }
    const thin = fuseGlyphAlphaKernel(alpha, size, { fineTipScale: 0.7, edgeCrispness: 0.62 });
    let max = 0;
    const tones = new Set();
    for (let x = 0; x < size; x += 1) {
      const value = thin[48 * size + x];
      max = Math.max(max, value);
      if (value > 4 && value < 252) tones.add(value);
    }
    expect(max).toBeGreaterThanOrEqual(245);
    expect(tones.size).toBeGreaterThanOrEqual(2);
  });
});

describe('S4.6 · 紧凑行气与硬笔基底', () => {
  it('W4 常规汉字墨隙中位数落在 0.06–0.12em，且零重叠', () => {
    const text =
      '清风徐来水波不兴离线的之间笔墨自成我们可以因为所以就是一个这个什么的时候知道觉得已经还是这样那样现在一下起来出来东西地方问题事情其实然后如果但是'.repeat(2);
    const glyphs = cjkGlyphsOf(layoutFor('w4', text));
    const gaps = [];
    for (let i = 1; i < glyphs.length; i += 1) {
      if (
        glyphs[i].lineIndex === glyphs[i - 1].lineIndex &&
        glyphs[i].sourceIndex - glyphs[i - 1].sourceIndex === 1
      ) {
        gaps.push((glyphs[i].inkLeft - glyphs[i - 1].inkRight) / glyphs[i].fontSize);
      }
    }
    gaps.sort((a, b) => a - b);
    const median = gaps[Math.floor((gaps.length - 1) * 0.5)];
    expect(gaps[0]).toBeGreaterThan(0);
    expect(median).toBeGreaterThanOrEqual(0.06);
    expect(median).toBeLessThanOrEqual(0.12);
  });

  it('W4 行气低通与瘦挺比例写入预设', () => {
    const human = getWriterPreset('w4').human;
    expect(human.widthScale).toBe(0.92);
    expect(human.heightScale).toBe(1.05);
    expect(human.shoulderAngleDeg).toBe(4.5);
    expect(human.baselineRho).toBeGreaterThanOrEqual(0.78);
    expect(human.rotationRho).toBeGreaterThanOrEqual(0.78);
    expect(human.advanceBase).toBeLessThan(0.92);
  });

  it('相邻汉字倾角变化被 AR(1) 平滑，不再各自乱晃', () => {
    const text =
      '清风徐来水波不兴离线的之间笔墨自成我们可以因为所以就是一个这个什么的时候知道觉得已经还是这样那样'.repeat(2);
    const glyphs = cjkGlyphsOf(layoutFor('w4', text));
    const deltas = [];
    for (let i = 1; i < glyphs.length; i += 1) {
      if (glyphs[i].lineIndex === glyphs[i - 1].lineIndex) {
        deltas.push(Math.abs(glyphs[i].rotation - glyphs[i - 1].rotation));
      }
    }
    const mean = deltas.reduce((sum, value) => sum + value, 0) / deltas.length;
    expect(mean).toBeLessThan(1.6);
    const sameSign = deltas.filter((value) => value < 0.9).length / deltas.length;
    expect(sameSign).toBeGreaterThan(0.6);
  });
});

describe('S4.6 / S4.7 · 小数点与千分位逗号', () => {
  it('小数点直径 0.09–0.11em，逗号为三节点长短撇', () => {
    const dot = punctuationMarkGeometry('.', 34);
    expect(dot.shape).toBe('dot');
    expect(dot.diameterEm).toBeGreaterThanOrEqual(0.09);
    expect(dot.diameterEm).toBeLessThanOrEqual(0.11);
    expect(dot.radiusPx).toBeCloseTo(0.0525 * 34, 5);
    const comma = punctuationMarkGeometry(',', 34);
    expect(comma.shape).toBe('comma');
    expect(comma.tail.length).toBe(3);
    expect(comma.tail[2].y / 34).toBeCloseTo(0.24, 2);
    expect(comma.lineWidthPx).toBeLessThan(2.8);
  });
});
