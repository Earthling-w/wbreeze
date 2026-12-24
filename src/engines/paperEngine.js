/**
 * 写清风 · WBreeze — S1 稿纸处理引擎
 * 纯前端 Canvas 像素计算，全部函数不依赖网络与后端。
 */

export const CANVAS_WIDTH = 1200;
export const CANVAS_HEIGHT = 848;

const PAPER_META = {
  lined: { name: '横线纸', spacing: 36 },
  grid: { name: '方格纸', spacing: 32 },
  report: { name: '实验报告单', spacing: 34 },
  blank: { name: '纯白信笺', spacing: 36 },
  custom: { name: '照片稿纸', spacing: 36 }
};

export const PAPER_TYPES = Object.keys(PAPER_META).map((id) => ({ id, ...PAPER_META[id] }));

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const sanitizeZone = (zone, index) => ({
  id: String(zone && zone.id ? zone.id : `zone-${index + 1}`),
  label: String(zone && zone.label ? zone.label : `禁写区 ${index + 1}`),
  x: Math.max(0, Number(zone && zone.x) || 0),
  y: Math.max(0, Number(zone && zone.y) || 0),
  width: Math.max(1, Number(zone && zone.width) || 1),
  height: Math.max(1, Number(zone && zone.height) || 1),
  source: zone && zone.source === 'auto' ? 'auto' : 'manual'
});

/**
 * 按纸型自动生成合理禁写区，坐标单位与画布逻辑像素一致。
 */
export function autoGenerateForbiddenZones(
  paperType = 'lined',
  width = CANVAS_WIDTH,
  height = CANVAS_HEIGHT,
  options = {}
) {
  const w = Number(width) > 0 ? Number(width) : CANVAS_WIDTH;
  const h = Number(height) > 0 ? Number(height) : CANVAS_HEIGHT;
  const zones = [];

  const add = (label, x, y, zw, zh) => {
    const nx = clamp(x, 0, w - 1);
    const ny = clamp(y, 0, h - 1);
    zones.push({
      id: `auto-${paperType}-${zones.length + 1}`,
      label,
      x: Math.round(nx),
      y: Math.round(ny),
      width: Math.round(clamp(zw, 1, w - nx)),
      height: Math.round(clamp(zh, 1, h - ny)),
      source: 'auto'
    });
  };

  if (paperType === 'report') {
    add('表头信息区', 0, 0, w, h * 0.235);
    add('批阅 / 得分框', w * 0.76, 0, w * 0.24, h * 0.12);
    add('页脚区', 0, h * 0.94, w, h * 0.06);
  } else if (paperType === 'lined') {
    add('页眉区', 0, 0, w, h * 0.085);
    add('左侧装订线', 0, 0, w * 0.065, h);
  } else if (paperType === 'grid') {
    add('左侧装订线', 0, 0, w * 0.06, h);
    add('页脚区', 0, h * 0.945, w, h * 0.055);
  } else if (paperType === 'blank') {
    add('页眉区', 0, 0, w, h * 0.08);
    add('落款区', w * 0.72, h * 0.86, w * 0.26, h * 0.12);
  } else {
    const ratio = clamp(options.contentTopRatio ?? 0.16, 0.06, 0.4);
    add('表头 / 高墨量区', 0, 0, w, h * ratio);
    add('右上批注区', w * 0.76, 0, w * 0.24, h * 0.1);
    add('页脚区', 0, h * 0.95, w, h * 0.05);
  }

  return zones;
}

/**
 * 水平投影基线检测：按行均值找出深色行带，并推算平均行距。
 * excludeTopRatio 用于剔除顶部表头等高墨量区域；行距取相邻间距的中位数抗干扰。
 */
export function detectHorizontalLines(gray, width, height, options = {}) {
  if (!gray || !width || !height || gray.length < width * height) {
    return { lines: [], spacing: 0, count: 0 };
  }

  const contrast = options.contrast ?? 18;
  const darkLimit = options.darkLimit ?? 210;
  const minRun = Math.max(1, options.minRun ?? 1);
  const minInkRatio = clamp(Number(options.minInkRatio) || 0.07, 0.01, 0.5);
  const excludeTopRatio = clamp(Number(options.excludeTopRatio) || 0, 0, 0.5);
  const topLimit = height * excludeTopRatio;
  const rowMeans = new Float32Array(height);
  const rowInk = new Float32Array(height);

  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    const offset = y * width;
    for (let x = 0; x < width; x += 1) {
      sum += gray[offset + x];
    }
    rowMeans[y] = sum / width;
  }

  const sorted = Array.from(rowMeans).sort((a, b) => a - b);
  const background = sorted[Math.min(height - 1, Math.floor(height * 0.85))];
  const cut = Math.min(darkLimit, background - contrast);
  const inkLimit = Math.min(darkLimit, background - Math.max(24, contrast + 8));

  for (let y = 0; y < height; y += 1) {
    let dark = 0;
    const offset = y * width;
    for (let x = 0; x < width; x += 1) {
      if (gray[offset + x] <= inkLimit) dark += 1;
    }
    rowInk[y] = dark / width;
  }

  const bands = [];
  let start = -1;
  for (let y = 0; y < height; y += 1) {
    const isLine = rowMeans[y] <= cut || rowInk[y] >= minInkRatio;
    if (isLine && start < 0) {
      start = y;
    } else if (!isLine && start >= 0) {
      if (y - start >= minRun) bands.push([start, y - 1]);
      start = -1;
    }
  }
  if (start >= 0 && height - start >= minRun) bands.push([start, height - 1]);

  const lines = bands
    .map(([top, bottom]) => Math.round((top + bottom) / 2))
    .filter((center) => center >= topLimit);
  const gaps = [];
  for (let i = 1; i < lines.length; i += 1) {
    const gap = lines[i] - lines[i - 1];
    if (gap > 0) gaps.push(gap);
  }

  let spacing = 0;
  if (gaps.length) {
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const middle = Math.floor(sortedGaps.length / 2);
    const median =
      sortedGaps.length % 2 === 0
        ? (sortedGaps[middle - 1] + sortedGaps[middle]) / 2
        : sortedGaps[middle];
    spacing = Math.round(median * 10) / 10;
  }

  return { lines, spacing, count: lines.length };
}

/**
 * 自动倾斜检测（纯灰度矩阵）：在 -range ~ +range 内搜索水平投影峰值方差最大的角度。
 * 返回需叠加到画布上的纠偏角（度），正值表示顺时针。
 */
export function detectSkewAngleFromGray(gray, width, height, options = {}) {
  if (!gray || !width || !height || width < 8 || height < 8 || gray.length < width * height) {
    return { angle: 0, projectionAngle: 0, score: 0, confidence: 0, inkCount: 0 };
  }

  const range = clamp(Number(options.range) || 6, 1, 12);
  const step = clamp(Number(options.step) || 1, 0.25, 3);

  let sampleSum = 0;
  let sampleCount = 0;
  for (let i = 0; i < gray.length; i += 13) {
    sampleSum += gray[i];
    sampleCount += 1;
  }
  const background = sampleSum / Math.max(1, sampleCount);
  const inkThreshold = clamp(options.inkThreshold ?? background - 14, 40, 235);

  const stride = Math.max(1, Math.floor(Math.sqrt((width * height) / 90000)));
  const edgeThreshold = Number(options.edgeThreshold) || 8;
  const xs = [];
  const ys = [];
  let cx = 0;
  let cy = 0;
  for (let y = 1; y < height - 1; y += stride) {
    const offset = y * width;
    for (let x = 1; x < width - 1; x += stride) {
      const index = offset + x;
      if (gray[index] >= inkThreshold) continue;
      const gradient = Math.abs(gray[index - width] - gray[index + width]);
      if (gradient < edgeThreshold) continue;
      xs.push(x);
      ys.push(y);
      cx += x;
      cy += y;
    }
  }

  const count = xs.length;
  if (count < 40) {
    return { angle: 0, projectionAngle: 0, score: 0, confidence: 0, inkCount: count };
  }
  cx /= count;
  cy /= count;

  const diagonal = Math.hypot(width, height);
  const binSize = 1.5;
  const binCount = Math.ceil(diagonal / binSize) + 2;
  const bins = new Float32Array(binCount);
  const scores = [];

  for (let angle = -range; angle <= range + 1e-6; angle += step) {
    bins.fill(0);
    const rad = (angle * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    for (let i = 0; i < count; i += 1) {
      const projected = (-sin * (xs[i] - cx) + cos * (ys[i] - cy)) / binSize + binCount / 2;
      const bin = clamp(Math.round(projected), 0, binCount - 1);
      bins[bin] += 1;
    }
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < binCount; i += 1) {
      sum += bins[i];
      sumSq += bins[i] * bins[i];
    }
    const mean = sum / binCount;
    scores.push({ angle: Math.round(angle * 10) / 10, score: sumSq / binCount - mean * mean });
  }

  let best = scores[0];
  for (let i = 1; i < scores.length; i += 1) {
    if (scores[i].score > best.score) best = scores[i];
  }
  const sortedScores = scores.map((item) => item.score).sort((a, b) => a - b);
  const medianScore = sortedScores[Math.floor(sortedScores.length / 2)];
  const confidence = best.score > 0 ? clamp((best.score - medianScore) / best.score, 0, 1) : 0;

  return {
    angle: Math.round(-best.angle * 10) / 10,
    projectionAngle: best.angle,
    score: Math.round(best.score * 10) / 10,
    confidence: Math.round(confidence * 100) / 100,
    inkCount: count
  };
}

/**
 * 浏览器侧纠偏检测：将画布缩采样为灰度矩阵后调用纯函数。
 */
export function autoDetectSkewAngle(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { angle: 0, projectionAngle: 0, score: 0, confidence: 0, inkCount: 0 };
  }
  const sourceWidth = canvas.width;
  const sourceHeight = canvas.height;
  if (!sourceWidth || !sourceHeight) {
    return { angle: 0, projectionAngle: 0, score: 0, confidence: 0, inkCount: 0 };
  }

  const maxWidth = Math.min(720, sourceWidth);
  const scale = maxWidth / sourceWidth;
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const sample = document.createElement('canvas');
  sample.width = width;
  sample.height = height;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { angle: 0, projectionAngle: 0, score: 0, confidence: 0, inkCount: 0 };
  }
  ctx.drawImage(canvas, 0, 0, width, height);
  const gray = toGrayscale(ctx.getImageData(0, 0, width, height));
  return detectSkewAngleFromGray(gray, width, height, options);
}

/**
 * 检测顶部高墨量区域占比，用于照片稿纸的自动表头禁写区。
 */
export function detectHeaderZone(gray, width, height, options = {}) {
  const fallback = options.fallbackRatio ?? 0.16;
  if (!gray || !width || !height || gray.length < width * height) {
    return { detected: false, ratio: fallback };
  }

  const scanLimit = Math.floor(height * 0.4);
  const threshold = options.inkThreshold ?? 0.012;
  const inkLimit = options.inkValue ?? 168;
  let first = -1;
  let last = -1;

  for (let y = 0; y < scanLimit; y += 1) {
    let ink = 0;
    const offset = y * width;
    for (let x = 0; x < width; x += 1) {
      if (gray[offset + x] < inkLimit) ink += 1;
    }
    if (ink / width > threshold) {
      if (first < 0) first = y;
      last = y;
    }
  }

  if (first < 0) return { detected: false, ratio: fallback };

  const pad = Math.round(height * 0.02);
  return { detected: true, ratio: clamp((last + pad) / height, 0.06, 0.4) };
}

/** 从 ImageData 提取灰度矩阵。 */
export function toGrayscale(imageData) {
  const width = imageData.width;
  const height = imageData.height;
  const data = imageData.data;
  const gray = new Uint8Array(width * height);

  for (let i = 0, j = 0; i < gray.length; i += 1, j += 4) {
    gray[i] = Math.round(data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114);
  }
  return gray;
}

/** 纯像素 90° 旋转；steps 为 1/2/3，正值为顺时针。 */
export function rotateImageData90(imageData, steps = 1) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return imageData;
  const normalized = ((Math.round(steps) % 4) + 4) % 4;
  if (!normalized) return imageData;
  const source = imageData.data;
  const width = imageData.width;
  const height = imageData.height;
  const swap = normalized % 2 === 1;
  const outWidth = swap ? height : width;
  const outHeight = swap ? width : height;
  const output = new Uint8ClampedArray(outWidth * outHeight * 4);

  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      let sx = x;
      let sy = y;
      if (normalized === 1) {
        sx = y;
        sy = height - 1 - x;
      } else if (normalized === 2) {
        sx = width - 1 - x;
        sy = height - 1 - y;
      } else {
        sx = width - 1 - y;
        sy = x;
      }
      const sourceIndex = (sy * width + sx) * 4;
      const targetIndex = (y * outWidth + x) * 4;
      output[targetIndex] = source[sourceIndex];
      output[targetIndex + 1] = source[sourceIndex + 1];
      output[targetIndex + 2] = source[sourceIndex + 2];
      output[targetIndex + 3] = source[sourceIndex + 3];
    }
  }

  return { data: output, width: outWidth, height: outHeight };
}

/**
 * 画布 90° 旋转。浏览器返回新 canvas；无 DOM 环境返回纯像素对象，便于测试。
 */
export function rotateCanvas90(canvas, steps = 1) {
  if (!canvas) return null;
  const normalized = ((Math.round(steps) % 4) + 4) % 4;
  if (!normalized) return canvas;

  let source = null;
  if (canvas.data && canvas.width && canvas.height) {
    source = canvas;
  } else if (typeof canvas.getContext === 'function') {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) source = ctx.getImageData(0, 0, canvas.width, canvas.height);
  }
  if (!source) return canvas;

  const rotated = rotateImageData90(source, normalized);
  if (typeof document === 'undefined') return rotated;

  const output = document.createElement('canvas');
  output.width = rotated.width;
  output.height = rotated.height;
  const outputCtx = output.getContext('2d', { willReadFrequently: true });
  if (!outputCtx) return output;
  if (typeof ImageData !== 'undefined') {
    outputCtx.putImageData(new ImageData(rotated.data, rotated.width, rotated.height), 0, 0);
  }
  return output;
}

const profileRoughness = (values) => {
  if (!values || values.length < 4) return 0;
  const diffs = [];
  for (let i = 1; i < values.length; i += 1) diffs.push(Math.abs(values[i] - values[i - 1]));
  const mean = diffs.reduce((sum, value) => sum + value, 0) / diffs.length;
  return diffs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / diffs.length;
};

/** 通过水平 / 垂直投影边缘梯度方差判断是否横拍 90°。 */
export function detectOrientation90FromGray(gray, width, height) {
  if (!gray || !width || !height || gray.length < width * height) {
    return { rotate: false, steps: 0, orientation: 'portrait', horizontalScore: 0, verticalScore: 0, confidence: 0 };
  }
  const rowMeans = new Float32Array(height);
  const colMeans = new Float32Array(width);
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    const offset = y * width;
    for (let x = 0; x < width; x += 1) {
      sum += gray[offset + x];
      colMeans[x] += gray[offset + x];
    }
    rowMeans[y] = sum / width;
  }
  for (let x = 0; x < width; x += 1) colMeans[x] /= height;

  const horizontalScore = profileRoughness(Array.from(rowMeans));
  const verticalScore = profileRoughness(Array.from(colMeans));
  const strongest = Math.max(horizontalScore, verticalScore);
  const confidence = strongest > 0 ? Math.abs(horizontalScore - verticalScore) / strongest : 0;
  const rotate = verticalScore > horizontalScore * 1.12 && confidence > 0.08;

  return {
    rotate,
    steps: rotate ? 1 : 0,
    orientation: rotate ? 'landscape-content' : 'portrait-content',
    horizontalScore: Math.round(horizontalScore * 100) / 100,
    verticalScore: Math.round(verticalScore * 100) / 100,
    confidence: Math.round(confidence * 100) / 100
  };
}

/** 自动检测 90° 横拍方向，支持 canvas 或 ImageData。 */
export function autoDetectOrientation90(canvas) {
  if (!canvas) {
    return { rotate: false, steps: 0, orientation: 'portrait-content', horizontalScore: 0, verticalScore: 0, confidence: 0 };
  }
  let imageData = null;
  if (canvas.data && canvas.width && canvas.height) {
    imageData = canvas;
  } else if (typeof canvas.getContext === 'function') {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  }
  if (!imageData) {
    return { rotate: false, steps: 0, orientation: 'portrait-content', horizontalScore: 0, verticalScore: 0, confidence: 0 };
  }
  const gray = toGrayscale(imageData);
  return detectOrientation90FromGray(gray, imageData.width, imageData.height);
}

/** 红线 / 红字批注无损滤除：仅替换高红度像素，保留黑 / 蓝黑墨迹。 */
export function removeRedLines(imageData, options = {}) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return imageData;
  const width = imageData.width;
  const height = imageData.height;
  const source = imageData.data;
  const output = new Uint8ClampedArray(source);
  const radius = Math.max(2, Math.round(options.radius ?? 5));

  let paperR = 0;
  let paperG = 0;
  let paperB = 0;
  let paperCount = 0;
  for (let i = 0; i < source.length; i += 4) {
    const r = source[i];
    const g = source[i + 1];
    const b = source[i + 2];
    if (r > 170 && g > 165 && b > 155 && r - Math.max(g, b) <= 24) {
      paperR += r;
      paperG += g;
      paperB += b;
      paperCount += 1;
    }
  }
  const fallback = paperCount
    ? { r: paperR / paperCount, g: paperG / paperCount, b: paperB / paperCount }
    : { r: 246, g: 243, b: 236 };

  const isRed = (index) => {
    const r = source[index];
    const g = source[index + 1];
    const b = source[index + 2];
    return r > 135 && r - Math.max(g, b) > 28;
  };

  let removed = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      if (!isRed(index)) continue;
      removed += 1;

      let localR = 0;
      let localG = 0;
      let localB = 0;
      let localCount = 0;
      for (let step = 1; step <= 2; step += 1) {
        const distance = radius * step;
        const probes = [
          [x - distance, y],
          [x + distance, y],
          [x, y - distance],
          [x, y + distance],
          [x - distance, y - distance],
          [x + distance, y - distance],
          [x - distance, y + distance],
          [x + distance, y + distance]
        ];
        probes.forEach(([nx, ny]) => {
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
          const probe = (ny * width + nx) * 4;
          if (isRed(probe)) return;
          const r = source[probe];
          const g = source[probe + 1];
          const b = source[probe + 2];
          if (r + g + b < 480) return;
          localR += r;
          localG += g;
          localB += b;
          localCount += 1;
        });
        if (localCount >= 4) break;
      }

      const paper = localCount
        ? { r: localR / localCount, g: localG / localCount, b: localB / localCount }
        : fallback;
      output[index] = paper.r;
      output[index + 1] = paper.g;
      output[index + 2] = paper.b;
      output[index + 3] = source[index + 3];
    }
  }

  return {
    data: output,
    width,
    height,
    removed,
    ratio: Math.round((removed / (width * height)) * 10000) / 10000,
    paper: {
      r: Math.round(fallback.r),
      g: Math.round(fallback.g),
      b: Math.round(fallback.b)
    }
  };
}


function blur3(values, width, height) {
  const output = new Uint8Array(values.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = clamp(y + dy, 0, height - 1);
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = clamp(x + dx, 0, width - 1);
          sum += values[ny * width + nx];
          count += 1;
        }
      }
      output[y * width + x] = Math.round(sum / count);
    }
  }
  return output;
}

/**
 * 光照归一化 + 阴影去噪：局部背景均值除法，提亮暗角与折痕。
 */
export function normalizeIllumination(imageData, options = {}) {
  const width = imageData.width;
  const height = imageData.height;
  const gray = toGrayscale(imageData);
  const strength = clamp(options.strength ?? 1, 0, 1);
  const radius = Math.max(4, Math.floor(options.radius ?? 26));

  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      integral[(y + 1) * stride + x + 1] =
        gray[y * width + x] +
        integral[y * stride + x + 1] +
        integral[(y + 1) * stride + x] -
        integral[y * stride + x];
    }
  }

  const normalized = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[(y1 + 1) * stride + x1 + 1] -
        integral[y0 * stride + x1 + 1] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];
      const background = Math.max(24, sum / area);
      const target = clamp((gray[y * width + x] / background) * 236, 0, 255);
      normalized[y * width + x] = Math.round(gray[y * width + x] * (1 - strength) + target * strength);
    }
  }

  const finalGray = options.denoise ? blur3(normalized, width, height) : normalized;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < finalGray.length; i += 1, j += 4) {
    data[j] = finalGray[i];
    data[j + 1] = finalGray[i];
    data[j + 2] = finalGray[i];
    data[j + 3] = 255;
  }

  return { data, gray: finalGray, width, height };
}

/** 依据纸型与行距计算识别基线（画布逻辑坐标）。 */
export function computeBaselines(paperType, width = CANVAS_WIDTH, height = CANVAS_HEIGHT, spacing = 36) {
  const gap = Math.max(12, Math.round(spacing || PAPER_META[paperType]?.spacing || 36));
  const lines = [];

  if (paperType === 'lined') {
    for (let y = Math.round(height * 0.1); y <= Math.round(height * 0.96); y += gap) lines.push(y);
  } else if (paperType === 'grid') {
    for (let y = Math.round(height * 0.08); y <= Math.round(height * 0.96); y += gap) lines.push(y);
  } else if (paperType === 'report') {
    for (let y = Math.round(height * 0.29); y <= Math.round(height * 0.95); y += gap) lines.push(y);
  }

  return lines;
}

let textureCache = null;

function getPaperTexture() {
  if (typeof document === 'undefined') return null;
  if (textureCache) return textureCache;

  const canvas = document.createElement('canvas');
  canvas.width = 220;
  canvas.height = 220;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FCFBF7';
  ctx.fillRect(0, 0, 220, 220);

  let seed = 20260418;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 900; i += 1) {
    const x = random() * 220;
    const y = random() * 220;
    ctx.fillStyle = `rgba(31,29,26,${0.012 + random() * 0.02})`;
    ctx.fillRect(x, y, 1, 1);
  }

  textureCache = canvas;
  return canvas;
}

/**
 * 绘制 4 种内置标准稿纸；custom 纸型由照片渲染层负责。
 */
export function drawPaperBase(ctx, paperType, width = CANVAS_WIDTH, height = CANVAS_HEIGHT, options = {}) {
  if (!ctx) return;

  const paperColor = '#FCFBF7';
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = paperColor;
  ctx.fillRect(0, 0, width, height);

  const texture = getPaperTexture();
  if (texture && typeof ctx.createPattern === 'function') {
    const pattern = ctx.createPattern(texture, 'repeat');
    if (pattern) {
      ctx.globalAlpha = 0.7;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = 1;
    }
  }

  if (paperType === 'custom') {
    ctx.restore();
    return;
  }

  const spacing = Math.max(12, Math.round(options.spacing || PAPER_META[paperType]?.spacing || 36));
  const marginX = Math.round(options.marginX ?? width * 0.085);
  const lineColor = 'rgba(83, 101, 106, 0.2)';

  if (paperType === 'lined') {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    /* v1.26：优先使用排版引擎给出的 lineStep / 首条横线位置，实现逐行 1:1 贴线。 */
    const step = Math.max(12, Math.round(Number(options.ruleStep) || spacing));
    const top =
      Number(options.ruleTop) > 0 ? Math.round(Number(options.ruleTop)) : Math.round(height * 0.1);
    const bottom = Math.round(height * 0.96);
    for (let y = top; y <= bottom; y += step) {
      ctx.beginPath();
      ctx.moveTo(marginX - 24, y + 0.5);
      ctx.lineTo(width - Math.round(width * 0.05), y + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(83, 101, 106, 0.3)';
    ctx.beginPath();
    ctx.moveTo(marginX, Math.round(height * 0.06));
    ctx.lineTo(marginX, Math.round(height * 0.97));
    ctx.stroke();
  } else if (paperType === 'grid') {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    const left = marginX;
    const right = width - Math.round(width * 0.06);
    const top = Math.round(height * 0.08);
    const bottom = Math.round(height * 0.96);
    for (let x = left; x <= right; x += spacing) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, top);
      ctx.lineTo(x + 0.5, bottom);
      ctx.stroke();
    }
    for (let y = top; y <= bottom; y += spacing) {
      ctx.beginPath();
      ctx.moveTo(left, y + 0.5);
      ctx.lineTo(right, y + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(83, 101, 106, 0.3)';
    ctx.beginPath();
    ctx.moveTo(marginX, Math.round(height * 0.06));
    ctx.lineTo(marginX, Math.round(height * 0.97));
    ctx.stroke();
  } else if (paperType === 'report') {
    const left = Math.round(width * 0.08);
    const right = Math.round(width * 0.92);
    const top = Math.round(height * 0.06);

    ctx.fillStyle = '#1F1D1A';
    ctx.font = '600 22px KaiTi, STKaiti, serif';
    ctx.textAlign = 'center';
    ctx.fillText('实 验 报 告', width / 2, top + 24);

    const boxTop = top + 44;
    const boxHeight = Math.round(height * 0.115);
    ctx.strokeStyle = 'rgba(31,29,26,0.32)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(left, boxTop, right - left, boxHeight);

    ctx.beginPath();
    ctx.moveTo(left, boxTop + boxHeight / 2);
    ctx.lineTo(right, boxTop + boxHeight / 2);
    ctx.moveTo(left + (right - left) * 0.62, boxTop);
    ctx.lineTo(left + (right - left) * 0.62, boxTop + boxHeight);
    ctx.stroke();

    ctx.fillStyle = 'rgba(31,29,26,0.58)';
    ctx.font = '13px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    const cellPadding = 14;
    const cellHeight = boxHeight / 2;
    ctx.fillText('姓名：', left + cellPadding, boxTop + cellHeight / 2 + 5);
    ctx.fillText('学号：', left + (right - left) * 0.62 + cellPadding, boxTop + cellHeight / 2 + 5);
    ctx.fillText('课程：', left + cellPadding, boxTop + cellHeight + cellHeight / 2 + 5);
    ctx.fillText('日期：', left + (right - left) * 0.62 + cellPadding, boxTop + cellHeight + cellHeight / 2 + 5);

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    const lineTop = boxTop + boxHeight + Math.round(height * 0.04);
    const lineBottom = Math.round(height * 0.95);
    const lineStep = Math.max(12, Math.round(Number(options.ruleStep) || spacing));
    for (let y = lineTop; y <= lineBottom; y += lineStep) {
      ctx.beginPath();
      ctx.moveTo(left, y + 0.5);
      ctx.lineTo(right, y + 0.5);
      ctx.stroke();
    }
  }

  ctx.restore();
}

export function serializeTemplate(template = {}) {
  const payload = {
    version: 1,
    appVersion: 'v1.21',
    name: String(template.name ?? '未命名模板'),
    paperType: PAPER_META[template.paperType] ? template.paperType : 'lined',
    lineSpacing: Number(template.lineSpacing ?? 36),
    marginX: Number(template.marginX ?? 78),
    rotation: Number(template.rotation ?? 0),
    crop: Number(template.crop ?? 0),
    enhanced: Boolean(template.enhanced),
    photoDataUrl: typeof template.photoDataUrl === 'string' ? template.photoDataUrl : '',
    zones: Array.isArray(template.zones) ? template.zones.map(sanitizeZone) : []
  };
  return JSON.stringify(payload);
}

export function deserializeTemplate(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('模板数据解析失败');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('模板数据格式无效');
  }

  return {
    name: String(parsed.name ?? '未命名模板'),
    paperType: PAPER_META[parsed.paperType] ? parsed.paperType : 'lined',
    lineSpacing: Number(parsed.lineSpacing) || 36,
    marginX: Number(parsed.marginX) || 78,
    rotation: Number(parsed.rotation) || 0,
    crop: Number(parsed.crop) || 0,
    enhanced: Boolean(parsed.enhanced),
    photoDataUrl: typeof parsed.photoDataUrl === 'string' ? parsed.photoDataUrl : '',
    zones: Array.isArray(parsed.zones) ? parsed.zones.map(sanitizeZone) : []
  };
}
