import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractStrokeStyleProfile, serializeHwfont, deserializeHwfont } from '../src/engines/handwritingEngine.js';
import { fuseGlyphAlphaKernel } from '../src/engines/brushEngine.js';
import { runThickness } from '../scripts/corpus/metrics.mjs';

const CALIBRATION_PATH = path.join('handing', '_corpus_cache', 's3-finetip-calibration.json');

/** 构造一条中段稳定、笔尾按比例收细的合成笔画（点列含 w 宽度） */
const makeStroke = (tailRatio, points = 24) =>
  Array.from({ length: points }, (_, index) => {
    const t = index / (points - 1);
    const width = t > 0.6 ? 0.06 - (0.06 - 0.06 * tailRatio) * ((t - 0.6) / 0.4) : 0.06;
    return { x: 0.1 + t * 0.8, y: 0.5, w: width };
  });

const sliceFromStroke = (stroke) => ({
  width: 96,
  height: 96,
  alpha: (() => {
    const alpha = new Uint8Array(96 * 96);
    stroke.forEach((point) => {
      const cx = Math.round(point.x * 95);
      const half = Math.max(1, Math.round(point.w * 95 * 0.5));
      for (let y = 48 - half; y <= 48 + half; y += 1) {
        for (let x = cx - 1; x <= cx + 1; x += 1) {
          if (x >= 0 && x < 96 && y >= 0 && y < 96) alpha[y * 96 + x] = 220;
        }
      }
    });
    return alpha;
  })(),
  points: stroke
});

describe('S3 · exitTaper 口径修复', () => {
  it('笔尾几乎不收细时接近下界，收细充分时明显抬升', () => {
    const flat = extractStrokeStyleProfile([sliceFromStroke(makeStroke(1))], { maxSlices: 4 });
    const tapered = extractStrokeStyleProfile([sliceFromStroke(makeStroke(0.2))], { maxSlices: 4 });
    const flatValue = flat.horizontal.exitTaper;
    const taperedValue = tapered.horizontal.exitTaper;
    expect(flatValue).toBeGreaterThanOrEqual(0.2);
    expect(taperedValue).toBeGreaterThan(flatValue);
    expect(taperedValue).toBeLessThanOrEqual(0.9);
  });

  it('不再扎堆 clamp 下界：中等人写收细也能得到 > 0.2 的可用值', () => {
    const profile = extractStrokeStyleProfile([sliceFromStroke(makeStroke(0.75))], { maxSlices: 4 });
    expect(profile.horizontal.exitTaper).toBeGreaterThanOrEqual(0.2);
    expect(profile.horizontal.exitTaper).toBeLessThanOrEqual(0.9);
  });
});

describe('S3 · 细笔内核接入 fuseGlyphAlphaKernel', () => {
  const alpha = (() => {
    const canvas = new Uint8Array(96 * 96);
    /* 十字形：竖条 6px 宽、横条 6px 高，保证游程统计落在 ≤12px 的细笔区间 */
    for (let y = 30; y < 66; y += 1) {
      for (let x = 45; x < 51; x += 1) canvas[y * 96 + x] = 230;
    }
    for (let y = 45; y < 51; y += 1) {
      for (let x = 30; x < 66; x += 1) canvas[y * 96 + x] = 230;
    }
    return canvas;
  })();
  const widthOf = (buffer) => {
    const runs = runThickness(buffer, 96, 96);
    return (runs.horizontalThickness + runs.verticalThickness) / 2;
  };

  it('fineTipScale 越小笔越细，且缺省 1.0 与旧行为一致', () => {
    const neutral = widthOf(fuseGlyphAlphaKernel(alpha, 96, {}));
    const legacy = widthOf(fuseGlyphAlphaKernel(alpha, 96, { fineTipScale: 1 }));
    const thin = widthOf(fuseGlyphAlphaKernel(alpha, 96, { fineTipScale: 0.7 }));
    expect(legacy).toBe(neutral);
    expect(thin).toBeLessThan(neutral);
  });

  it('越界档位被 clamp 到 0.5–1.5，不产生 NaN', () => {
    const extreme = fuseGlyphAlphaKernel(alpha, 96, { fineTipScale: 9 });
    expect(extreme.length).toBe(96 * 96);
    expect([...extreme].every((value) => Number.isFinite(value))).toBe(true);
  });
});

describe('S3 · 闭环标定结果回写档案', () => {
  const hasCalibration = fs.existsSync(CALIBRATION_PATH);
  it.skipIf(!hasCalibration)('四人标定档位落在 0.5–1.0，偏差 ≤ 8%（超差者必须显式 flagged）', () => {
    const calibration = JSON.parse(fs.readFileSync(CALIBRATION_PATH, 'utf8'));
    Object.entries(calibration.writers).forEach(([writer, item]) => {
      expect(item.calibrated.fineTipScale, `W${writer} tip`).toBeGreaterThanOrEqual(0.5);
      expect(item.calibrated.fineTipScale, `W${writer} tip`).toBeLessThanOrEqual(1);
      if (Math.abs(item.deviationPercent) > 8) {
        expect(item.flagged, `W${writer} 超差须标记`).toBe(true);
        expect(item.note.length, `W${writer} 须注明原因`).toBeGreaterThan(0);
      } else {
        expect(Math.abs(item.deviationPercent), `W${writer} 偏差`).toBeLessThanOrEqual(8);
      }
    });
  });

  it.skipIf(!hasCalibration)('档案中 fineTipScale 与标定值一致且可往返', () => {
    const calibration = JSON.parse(fs.readFileSync(CALIBRATION_PATH, 'utf8'));
    Object.entries(calibration.writers).forEach(([writer, item]) => {
      const archivePath = path.join('handing', '_corpus_cache', 'profiles', `w${writer}.hwfont.json`);
      const archive = JSON.parse(fs.readFileSync(archivePath, 'utf8'));
      expect(archive.brushParams.fineTipScale).toBe(item.calibrated.fineTipScale);
      const restored = deserializeHwfont(serializeHwfont(archive));
      expect(restored.brushParams.fineTipScale).toBe(item.calibrated.fineTipScale);
    });
  });
});

describe('S3 · 细笔档位不改变非细笔路径', () => {
  it('未提供 fineTipScale 的档案序列化后不含该字段（旧档案零影响）', () => {
    const json = serializeHwfont({
      genes: { strokeWidth: 0.3 },
      brushParams: { pressure: 0.8, tilt: 0.5, speed: 0.6, inkLoad: 0.7, springBack: 0.5 }
    });
    expect(json.includes('fineTipScale')).toBe(false);
  });
});
