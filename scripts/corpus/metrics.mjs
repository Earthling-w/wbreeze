/**
 * 写清风 · WBreeze — S1 基准分布统计（纯函数，可单测、逐字节可复算）
 *
 * 说明：这里的"法向笔宽"用横/竖游程长度估计（像素），再除以中位字高换算成相对笔宽，
 * 与 genes.strokeWidth 的可比口径一致；起收笔宽度比用切片左右 20% 列的游程均值估计，
 * 属于 S1 代理口径（S2 用矢量笔锋签名校正），报告中已标注。
 */

/** 单字洁净过滤：剔除粘连大块、极小噪点与异常宽高比。 */
export function isCleanSlice(slice, medianHeight, options = {}) {
  const minAspect = options.minAspect ?? 0.45;
  const maxAspect = options.maxAspect ?? 1.55;
  const minRel = options.minRel ?? 0.5;
  const maxRel = options.maxRel ?? 1.6;
  const minInk = options.minInk ?? 0.02;
  const maxInk = options.maxInk ?? 0.6;
  const height = Number(slice?.sourceHeight) || 0;
  const width = Number(slice?.sourceWidth) || 0;
  const ink = Number(slice?.inkRatio) || 0;
  if (!height || !width) return { ok: false, reason: 'empty' };
  const aspect = width / height;
  const rel = height / Math.max(1, Number(medianHeight) || 1);
  if (aspect < minAspect || aspect > maxAspect) return { ok: false, reason: 'aspect' };
  if (rel < minRel || rel > maxRel) return { ok: false, reason: 'size' };
  if (ink < minInk) return { ok: false, reason: 'sparse' };
  if (ink > maxInk) return { ok: false, reason: 'blob' };
  return { ok: true, reason: '' };
}

const medianOf = (list) => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * 洁净过滤汇总（修 S1 汇总字段 Bug：粘连块比例与墨量过满比例曾被混为同一字段）。
 * 每个输入为单页的 { sliceCount, cleanCount, rejected:{aspect,size,sparse,blob,empty} }。
 */
export function summarizeCleanFilter(records = []) {
  const usable = records.filter((record) => Number(record?.sliceCount) > 0);
  const share = (pick) => usable.map((record) => (Number(pick(record)) || 0) / Number(record.sliceCount));
  return {
    pages: usable.length,
    clumpRatioMedian: medianOfList(share((record) => record?.rejected?.aspect)),
    blobRatioMedian: medianOfList(share((record) => record?.rejected?.blob)),
    cleanRatioMedian: medianOfList(share((record) => record?.cleanCount))
  };
}

/** 列表中位数（导出给上层脚本复用）。 */
export const medianOfList = (list) => medianOf(list);

/** 横/竖游程厚度（法向笔宽代理），只统计 ≤12px 的细游程以排除整块粘连。 */
export function runThickness(alpha, width, height, threshold = 72) {
  const vertical = [];
  const horizontal = [];
  for (let x = 0; x < width; x += 1) {
    let run = 0;
    for (let y = 0; y <= height; y += 1) {
      const inked = y < height && alpha[y * width + x] > threshold;
      if (inked) run += 1;
      else if (run) {
        if (run <= 12) vertical.push(run);
        run = 0;
      }
    }
  }
  for (let y = 0; y < height; y += 1) {
    let run = 0;
    for (let x = 0; x <= width; x += 1) {
      const inked = x < width && alpha[y * width + x] > threshold;
      if (inked) run += 1;
      else if (run) {
        if (run <= 12) horizontal.push(run);
        run = 0;
      }
    }
  }
  return {
    horizontalThickness: medianOf(horizontal) || 0,
    verticalThickness: medianOf(vertical) || 0
  };
}

/** 起笔 / 收笔厚度比：切片左右各 20% 列带的竖向游程均值之比（代理口径）。 */
export function entryExitThickness(alpha, width, height, threshold = 72) {
  const band = Math.max(2, Math.round(width * 0.2));
  const measure = (start, end) => {
    const runs = [];
    for (let x = start; x < end; x += 1) {
      let run = 0;
      for (let y = 0; y <= height; y += 1) {
        const inked = y < height && alpha[y * width + x] > threshold;
        if (inked) run += 1;
        else if (run) {
          if (run <= 12) runs.push(run);
          run = 0;
        }
      }
    }
    return runs.length ? runs.reduce((sum, value) => sum + value, 0) / runs.length : 0;
  };
  const startThick = measure(0, band);
  const endThick = measure(width - band, width);
  if (!startThick || !endThick) return null;
  return { startThick, endThick, ratio: endThick / startThick };
}

/**
 * 单页指标：直接从切片与行聚类结果算出可复算的数组，供分位数统计。
 */
export function pageMetrics(prepared) {
  const slices = prepared.slices || [];
  const rows = prepared.rows || [];
  const heights = slices.map((slice) => Number(slice.sourceHeight) || 0).filter(Boolean);
  const medianHeight = medianOf(heights) || 1;

  const clean = [];
  const rejected = { aspect: 0, size: 0, sparse: 0, blob: 0, empty: 0 };
  slices.forEach((slice) => {
    const verdict = isCleanSlice(slice, medianHeight);
    if (verdict.ok) clean.push(slice);
    else rejected[verdict.reason] = (rejected[verdict.reason] || 0) + 1;
  });

  const glyphHeights = [];
  const glyphWidths = [];
  const inkRatios = [];
  const thickness = [];
  const hvRatios = [];
  const edgeRatios = [];

  clean.forEach((slice) => {
    const size = Number(slice.width) || 96;
    glyphHeights.push(Number(slice.sourceHeight) || 0);
    glyphWidths.push(Number(slice.sourceWidth) || 0);
    inkRatios.push(Number(slice.inkRatio) || 0);
    if (slice.alpha && slice.alpha.length === size * size) {
      const runs = runThickness(slice.alpha, size, size);
      const thicknessPx = (runs.horizontalThickness + runs.verticalThickness) / 2;
      if (thicknessPx > 0) thickness.push(thicknessPx);
      if (runs.horizontalThickness && runs.verticalThickness) {
        hvRatios.push(runs.horizontalThickness / runs.verticalThickness);
      }
      const edge = entryExitThickness(slice.alpha, size, size);
      if (edge) edgeRatios.push(edge.ratio);
    }
  });

  /* 相对笔宽（笔宽 / 中位字高），与 genes.strokeWidth 同口径可比 */
  const relativeThickness = thickness.map((value) => value / medianHeight);

  /* 相邻字距与粘连率 */
  const gaps = [];
  let ligaturePairs = 0;
  let pairCount = 0;
  rows.forEach((row) => {
    const ordered = [...row].sort((a, b) => a.sourceX - b.sourceX);
    for (let i = 1; i < ordered.length; i += 1) {
      const prev = ordered[i - 1];
      const next = ordered[i];
      const gap = next.sourceX - (prev.sourceX + prev.sourceWidth);
      gaps.push(gap / medianHeight);
      pairCount += 1;
      const overlapY = Math.abs(
        prev.sourceY + prev.sourceHeight / 2 - (next.sourceY + next.sourceHeight / 2)
      );
      if (gap < 0 && overlapY < 0.5 * medianHeight) ligaturePairs += 1;
    }
  });

  /* 行距与行基线残差（逐行一次线性拟合） */
  const lineGaps = [];
  const baselineRms = [];
  const rowCenters = rows
    .map((row) => {
      const centers = row.map((slice) => slice.sourceY + slice.sourceHeight / 2);
      return centers.length ? centers.reduce((sum, value) => sum + value, 0) / centers.length : 0;
    })
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  for (let i = 1; i < rowCenters.length; i += 1) lineGaps.push((rowCenters[i] - rowCenters[i - 1]) / medianHeight);

  rows.forEach((row) => {
    if (row.length < 3) return;
    const points = row.map((slice) => [slice.sourceX + slice.sourceWidth / 2, slice.sourceY + slice.sourceHeight / 2]);
    const meanX = points.reduce((sum, point) => sum + point[0], 0) / points.length;
    const meanY = points.reduce((sum, point) => sum + point[1], 0) / points.length;
    let sxy = 0;
    let sxx = 0;
    points.forEach(([x, y]) => {
      sxy += (x - meanX) * (y - meanY);
      sxx += (x - meanX) ** 2;
    });
    const slope = sxx ? sxy / sxx : 0;
    let sumSq = 0;
    points.forEach(([x, y]) => {
      const predicted = meanY + slope * (x - meanX);
      sumSq += (y - predicted) ** 2;
    });
    baselineRms.push(Math.sqrt(sumSq / points.length) / medianHeight);
  });

  /* 页内字号漂移：前 25% 行与后 25% 行的中位字高之比 */
  let drift = 1;
  if (rows.length >= 4) {
    const quarter = Math.max(1, Math.round(rows.length * 0.25));
    const head = rows.slice(0, quarter).flat().map((slice) => Number(slice.sourceHeight) || 0);
    const tail = rows.slice(-quarter).flat().map((slice) => Number(slice.sourceHeight) || 0);
    const headMedian = medianOf(head);
    const tailMedian = medianOf(tail);
    drift = headMedian ? tailMedian / headMedian : 1;
  }

  /* 涂改/重描代理：墨量过满的切片占比 */
  const smudge = slices.filter((slice) => (Number(slice.inkRatio) || 0) > 0.42).length;

  return {
    medianHeight,
    cleanCount: clean.length,
    sliceCount: slices.length,
    rejected,
    ligatureRate: pairCount ? ligaturePairs / pairCount : 0,
    smudgeRate: slices.length ? smudge / slices.length : 0,
    drift,
    glyphHeights,
    glyphWidths,
    inkRatios,
    thicknessPx: thickness,
    relativeThickness,
    hvRatios,
    edgeRatios,
    gaps,
    lineGaps,
    baselineRms,
    aspectRatios: glyphWidths.map((value, index) => value / Math.max(1, glyphHeights[index]))
  };
}

export const quantile = (list, ratio) => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * ratio)));
  return sorted[index];
};

export function describe(list) {
  if (!list.length) {
    return { n: 0, p5: 0, p50: 0, p95: 0, mean: 0, std: 0, skew: 0 };
  }
  const mean = list.reduce((sum, value) => sum + value, 0) / list.length;
  const variance = list.reduce((sum, value) => sum + (value - mean) ** 2, 0) / list.length;
  const std = Math.sqrt(variance);
  const skew = std
    ? list.reduce((sum, value) => sum + ((value - mean) / std) ** 3, 0) / list.length
    : 0;
  return {
    n: list.length,
    p5: quantile(list, 0.05),
    p50: quantile(list, 0.5),
    p95: quantile(list, 0.95),
    mean,
    std,
    skew
  };
}

/** 两样本 KS 统计量（同一 D 下用渐近式给出 p 值，仅供区间对照）。 */
export function ksStatistic(sampleA, sampleB) {
  const a = [...sampleA].sort((x, y) => x - y);
  const b = [...sampleB].sort((x, y) => x - y);
  if (!a.length || !b.length) return { d: 0, p: 1 };
  let i = 0;
  let j = 0;
  let d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] < b[j]) i += 1;
    else if (a[i] > b[j]) j += 1;
    else {
      i += 1;
      j += 1;
    }
    d = Math.max(d, Math.abs(i / a.length - j / b.length));
  }
  d = Math.max(d, Math.abs(1 - i / a.length), Math.abs(1 - j / b.length));
  const en = Math.sqrt((a.length * b.length) / (a.length + b.length));
  if (d === 0) return { d: 0, p: 1 };
  const lambda = (en + 0.12 + 0.11 / en) * d;
  let p = 0;
  for (let k = 1; k <= 100; k += 1) {
    p += 2 * (-1) ** (k - 1) * Math.exp(-2 * k * k * lambda * lambda);
  }
  return { d, p: Math.min(1, Math.max(0, p)) };
}

/** 固定小数位，保证重复运行逐字节一致。 */
export const fixed = (value, digits = 3) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0';
  return number.toFixed(digits);
};
