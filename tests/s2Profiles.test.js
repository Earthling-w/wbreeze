import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { selectTrainPages } from '../scripts/corpus/extractProfiles.mjs';
import { summarizeCleanFilter } from '../scripts/corpus/metrics.mjs';
import { deserializeHwfont, serializeHwfont } from '../src/engines/handwritingEngine.js';

const PROVENANCE_PATH = path.join('handing', '_corpus_cache', 'profiles', 'provenance.json');

describe('S2 · 零泄漏选择器', () => {
  it('只保留 train 且 A 档页面，Val/Blind 一律排除', () => {
    const pages = [
      { writer: '1', file: 'a.heic', split: 'train', tier: 'A' },
      { writer: '1', file: 'b.heic', split: 'val', tier: 'A' },
      { writer: '2', file: 'c.heic', split: 'blind', tier: 'A' },
      { writer: '2', file: 'd.heic', split: 'train', tier: 'B' },
      { writer: '3', file: 'e.heic', split: 'train', tier: 'A' }
    ];
    const selected = selectTrainPages(pages);
    expect(selected.map((page) => page.file)).toEqual(['a.heic', 'e.heic']);
    expect(selected.some((page) => page.split !== 'train')).toBe(false);
  });

  it('排序确定且与输入顺序无关', () => {
    const pages = [
      { writer: '4', file: 'z.heic', split: 'train', tier: 'A' },
      { writer: '1', file: 'a.heic', split: 'train', tier: 'A' }
    ];
    const forward = selectTrainPages(pages).map((page) => page.file);
    const backward = selectTrainPages([...pages].reverse()).map((page) => page.file);
    expect(forward).toEqual(backward);
  });
});

describe('S2 · S1 汇总字段 Bug 回归（粘连块 ≠ 墨量过满）', () => {
  it('clumpRatioMedian 取宽高比越界比例，blobRatioMedian 取墨量过满比例', () => {
    const records = [
      { sliceCount: 100, cleanCount: 80, rejected: { aspect: 15, blob: 2, size: 3 } },
      { sliceCount: 200, cleanCount: 170, rejected: { aspect: 25, blob: 0, size: 5 } }
    ];
    const summary = summarizeCleanFilter(records);
    expect(summary.pages).toBe(2);
    /* 中位数 = (25/200, 15/100) 的中位 → 0.15 与 0.125 取均值 = 0.1375 */
    expect(summary.clumpRatioMedian).toBeCloseTo(0.1375, 6);
    expect(summary.blobRatioMedian).toBeCloseTo(0.01, 6);
    expect(summary.cleanRatioMedian).toBeCloseTo(0.825, 6);
    expect(summary.clumpRatioMedian).not.toBe(0);
  });

  it('空页不产生 NaN', () => {
    const summary = summarizeCleanFilter([{ sliceCount: 0, cleanCount: 0, rejected: {} }]);
    Object.values(summary).forEach((value) => expect(Number.isFinite(value)).toBe(true));
  });
});

describe('S2 · .hwfont 档案与 fineTipScale 兼容', () => {
  const baseArchive = {
    genes: { strokeWidth: 0.175, aspectRatio: 1.02 },
    brushParams: { pressure: 0.78, tilt: 0.5, speed: 0.6, inkLoad: 0.74, springBack: 0.52 },
    humanParams: { jitter: 0.18, pause: 0.48, fatigue: 0.2, slant: 0.1, spacing: 0.26 },
    strokeStyleProfile: {
      algorithm: 'v1.21-four-direction',
      samples: 10,
      horizontal: { count: 4, archBias: 0.02, entryPress: 1.05, exitTaper: 0.4, verticalTapering: 0.2 },
      vertical: { count: 3, archBias: 0, entryPress: 1.0, exitTaper: 0.35, verticalTapering: 0.3 },
      leftFalling: { count: 2, archBias: -0.01, entryPress: 1.02, exitTaper: 0.5, verticalTapering: 0.1 },
      rightFalling: { count: 1, archBias: 0.01, entryPress: 1.1, exitTaper: 0.45, verticalTapering: 0.15 }
    }
  };

  it('旧档案缺 fineTipScale 时回退 1.0', () => {
    const json = serializeHwfont(baseArchive);
    const restored = deserializeHwfont(json);
    expect(restored.brushParams.fineTipScale).toBe(1);
  });

  it('细笔档位可往返且越界被 clamp 到 0.5–1.5', () => {
    const json = serializeHwfont({
      ...baseArchive,
      brushParams: { ...baseArchive.brushParams, fineTipScale: 0.8 }
    });
    expect(deserializeHwfont(json).brushParams.fineTipScale).toBe(0.8);
    const clamped = serializeHwfont({
      ...baseArchive,
      brushParams: { ...baseArchive.brushParams, fineTipScale: 9 }
    });
    expect(deserializeHwfont(clamped).brushParams.fineTipScale).toBe(1.5);
  });

  it('四向笔锋档案体积增量 < 2 KB', () => {
    const withProfile = serializeHwfont(baseArchive);
    const withoutProfile = serializeHwfont({ ...baseArchive, strokeStyleProfile: undefined });
    const delta = Buffer.byteLength(withProfile) - Buffer.byteLength(withoutProfile);
    expect(delta).toBeGreaterThan(0);
    expect(delta).toBeLessThan(2048);
  });

  it('旧版档案（无 strokeStyleProfile / radicalProfile）可正常反序列化', () => {
    const legacy = JSON.stringify({
      format: 'WBREEZE-HWFONT-V1',
      version: '1.0.0',
      genes: { strokeWidth: 0.3 },
      brushParams: { pressure: 0.7 }
    });
    const restored = deserializeHwfont(legacy);
    expect(restored.format).toBe('WBREEZE-HWFONT-V1');
    expect(restored.brushParams.fineTipScale).toBe(1);
    expect(restored.strokeStyleProfile).toBeUndefined();
  });
});

describe('S2 · 真实档案门槛（需先跑 extractProfiles.mjs）', () => {
  const hasProvenance = fs.existsSync(PROVENANCE_PATH);
  it.skipIf(!hasProvenance)('四人四向笔锋每桶 count ≥ 200（小样本书写者按实际页数豁免）', () => {
    const provenance = JSON.parse(fs.readFileSync(PROVENANCE_PATH, 'utf8'));
    Object.entries(provenance.writers).forEach(([writer, item]) => {
      Object.entries(item.profileCounts).forEach(([bucket, count]) => {
        expect(count, `W${writer}.${bucket}`).toBeGreaterThan(0);
        if (item.pages >= 25) {
          expect(count, `W${writer}.${bucket}`).toBeGreaterThanOrEqual(200);
        }
      });
      /* 同向 entryPress 必须存在真实波动，而不是常数 */
      Object.entries(item.entryPressStd || {}).forEach(([bucket, std]) => {
        if (item.profileCounts[bucket] >= 200) {
          expect(std, `W${writer}.${bucket} entryPressStd`).toBeGreaterThan(0.04);
        }
      });
    });
  });

  it.skipIf(!hasProvenance)('真实档案零泄漏且细笔档位往返一致', () => {
    const provenance = JSON.parse(fs.readFileSync(PROVENANCE_PATH, 'utf8'));
    expect(provenance.zeroLeak.ok).toBe(true);
    expect(provenance.zeroLeak.leakedPages).toBe(0);
    Object.values(provenance.writers).forEach((item) => {
      expect(item.fineTipScaleRoundTrip).toBeGreaterThanOrEqual(0.5);
      expect(item.fineTipScaleRoundTrip).toBeLessThanOrEqual(1.5);
    });
  });
});
