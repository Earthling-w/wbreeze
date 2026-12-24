/**
 * 写清风 · WBreeze — 语料离线管线（S0/S1 共用）
 * 只复用 src/engines 的真实实现，不在这里重写任何像素算法。
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeIllumination, removeRedLines } from '../../src/engines/paperEngine.js';
import {
  clusterSlicesByLine,
  evaluateSliceQuality,
  extractGlyphSlices
} from '../../src/engines/handwritingEngine.js';

export const DEFAULT_WEAK_CONTRAST = 64;

/** 读取每位书写者的摆正策略（writer-orientation.json）。 */
export function readOrientConfig(configPath = path.join('scripts', 'corpus', 'writer-orientation.json')) {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const map = {};
    Object.keys(raw).forEach((key) => {
      if (key.startsWith('_')) return;
      const item = raw[key] || {};
      const steps = Number(item.steps);
      map[key] = {
        mode: ['auto', 'force', 'off'].includes(item.mode) ? item.mode : 'auto',
        steps: steps === 1 || steps === 3 ? steps : 1,
        threshold: Number.isFinite(Number(item.threshold)) ? Number(item.threshold) : 0.25
      };
    });
    return map;
  } catch {
    return {};
  }
}

/**
 * 摆正后的页面 → 单字切片（含行聚类与质量门控）。
 * 顺序：剥红/蓝批注（依赖色相）→ 灰度匀光 → 透字抑制（在 extractGlyphSlices 内部）→ 连通域切片。
 */
export function prepareForSlices(image, options = {}) {
  const weakContrast = options.weakContrast ?? DEFAULT_WEAK_CONTRAST;
  const inkOnly = removeRedLines(image);
  const normalized = normalizeIllumination(inkOnly, { strength: 0.85 });
  const cleaned = { data: normalized.data, width: image.width, height: image.height };
  const slices = extractGlyphSlices(cleaned, {
    size: options.size ?? 96,
    limit: options.limit ?? 360,
    weakContrast
  });
  return {
    cleaned,
    slices,
    rows: clusterSlicesByLine(slices),
    quality: evaluateSliceQuality(slices)
  };
}

export const median = (list) => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
