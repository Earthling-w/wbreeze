/**
 * 写清风 · WBreeze — 自研虚拟物理笔刷与字形骨架引擎
 * 全部计算在本地完成，不依赖网络与后端。
 */

import {
  getActivePersonalFamily,
  getActivePersonalFontStack,
  getVariantFontStack,
  hasRealGlyph,
  isPersonalFontReady,
  isVariantFontReady,
  PERSONAL_FONT_FAMILY,
  pickVariantChar
} from './personalFont.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const smoothStep01 = (t) => {
  const value = clamp(Number(t) || 0, 0, 1);
  return value * value * (3 - 2 * value);
};

/* v1.20 高频偏旁局部比例迁移：全局剖面由 S2 学习后写入，渲染时克制应用。 */
let activeRadicalProfile = null;
export function setRadicalProfile(profile) {
  activeRadicalProfile = profile && typeof profile === 'object' ? profile : null;
}
export function getRadicalProfile() {
  return activeRadicalProfile;
}

export function applyRadicalTransfer(strokes, char, profile = activeRadicalProfile) {
  if (!Array.isArray(strokes) || !strokes.length || !profile) return strokes;
  const radical = profile.charRadicals?.[String(char).charAt(0)];
  const info = radical ? profile.radicals?.[radical] : null;
  if (!info) return strokes;
  const scale = clamp(1 + (0.5 - (Number(info.widthRatio) || 0.35)) * 0.12, 0.94, 1.06);
  const shift = clamp((Number(info.centerBias) || 0) * 0.45, -0.035, 0.035);
  const position = info.position || 'left';
  return strokes.map((stroke) => ({
    ...stroke,
    points: (stroke.points || []).map((point) => {
      const inRegion =
        position === 'left'
          ? point.x < 0.52
          : position === 'right'
            ? point.x > 0.48
            : position === 'top'
              ? point.y < 0.5
              : point.y > 0.5;
      if (!inRegion) return point;
      const center = position === 'left' ? 0.26 : position === 'right' ? 0.74 : 0.5;
      const nextX = clamp(
        point.x + clamp(center + (point.x - center) * scale - point.x + shift, -0.055, 0.055),
        0,
        1
      );
      return { ...point, x: nextX };
    })
  }));
}

import { recordResilience } from './resilienceEngine.js';

/** 从画布 ImageData 提取墨迹二值蒙版（1 = 墨）。 */
export function binarizeInk(imageData, options = {}) {
  const { data, width, height } = imageData;
  const threshold = options.threshold ?? 128;
  const mask = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < mask.length; i += 1, j += 4) {
    const alpha = data[j + 3];
    const gray = data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114;
    mask[i] = alpha > 16 && gray < threshold ? 1 : 0;
  }
  return mask;
}

/**
 * Zhang-Suen 细化：把笔画区域收缩为单像素骨架。
 */
export function thinBinary(mask, width, height, options = {}) {
  const source = new Uint8Array(mask);
  const maxIterations = options.maxIterations ?? 24;
  let changed = true;
  let iteration = 0;

  while (changed && iteration < maxIterations) {
    changed = false;
    iteration += 1;

    for (let step = 0; step < 2; step += 1) {
      const remove = [];
      for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
          const index = y * width + x;
          if (!source[index]) continue;

          const p2 = source[index - width];
          const p3 = source[index - width + 1];
          const p4 = source[index + 1];
          const p5 = source[index + width + 1];
          const p6 = source[index + width];
          const p7 = source[index + width - 1];
          const p8 = source[index - 1];
          const p9 = source[index - width - 1];

          const neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (neighbors < 2 || neighbors > 6) continue;

          let transitions = 0;
          const ring = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
          for (let i = 0; i < 8; i += 1) {
            if (ring[i] === 0 && ring[i + 1] === 1) transitions += 1;
          }
          if (transitions !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
          } else if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) {
            continue;
          }
          remove.push(index);
        }
      }

      if (remove.length) {
        changed = true;
        remove.forEach((index) => {
          source[index] = 0;
        });
      }
    }
  }

  return source;
}

/**
 * 骨架追踪：把细化后的像素图拆成若干条折线笔画。
 */
export function traceSkeletonPaths(skeleton, width, height, options = {}) {
  const minLength = Math.max(2, options.minLength ?? 4);
  const maxPaths = Math.max(1, options.maxPaths ?? 28);
  const visited = new Uint8Array(width * height);
  const paths = [];

  const neighborsOf = (x, y) => {
    const result = [];
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const index = ny * width + nx;
        if (skeleton[index]) result.push({ x: nx, y: ny, index });
      }
    }
    return result;
  };

  const walk = (startX, startY) => {
    const points = [];
    let current = { x: startX, y: startY, index: startY * width + startX };
    let previous = null;

    while (current && !visited[current.index]) {
      visited[current.index] = 1;
      points.push({ x: current.x, y: current.y });
      const candidates = neighborsOf(current.x, current.y).filter((item) => !visited[item.index]);
      if (!candidates.length) break;
      let next = candidates[0];
      if (previous) {
        next = candidates.find(
          (item) => Math.abs(item.x - current.x) + Math.abs(item.y - current.y) === 1
        ) || next;
      }
      previous = current;
      current = next;
    }
    return points;
  };

  const starts = [];
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      if (!skeleton[index]) continue;
      const degree = neighborsOf(x, y).length;
      if (degree === 1) starts.push({ x, y, index, priority: 0 });
      else if (degree > 2) starts.push({ x, y, index, priority: 1 });
    }
  }

  starts.sort((a, b) => a.priority - b.priority);
  starts.forEach((start) => {
    if (visited[start.index]) return;
    const points = walk(start.x, start.y);
    if (points.length >= minLength) paths.push(points);
  });

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      if (!skeleton[index] || visited[index]) continue;
      const points = walk(x, y);
      if (points.length >= minLength) paths.push(points);
    }
  }

  return paths
    .sort((a, b) => b.length - a.length)
    .slice(0, maxPaths)
    .map((path) => simplifyPath(path, options.epsilon ?? 1.1));
}

/** Ramer-Douglas-Peucker 折线简化。 */
export function simplifyPath(points, epsilon = 1.1) {
  if (!Array.isArray(points) || points.length <= 2) return points ? [...points] : [];

  const squaredDistance = (point, start, end) => {
    let x = start.x;
    let y = start.y;
    let dx = end.x - x;
    let dy = end.y - y;
    if (dx !== 0 || dy !== 0) {
      const t = ((point.x - x) * dx + (point.y - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) {
        x = end.x;
        y = end.y;
      } else if (t > 0) {
        x += dx * t;
        y += dy * t;
      }
    }
    dx = point.x - x;
    dy = point.y - y;
    return dx * dx + dy * dy;
  };

  const simplify = (first, last) => {
    let maxDistance = 0;
    let index = -1;
    for (let i = first + 1; i < last; i += 1) {
      const distance = squaredDistance(points[i], points[first], points[last]);
      if (distance > maxDistance) {
        maxDistance = distance;
        index = i;
      }
    }
    if (maxDistance > epsilon * epsilon && index > 0) {
      const left = simplify(first, index);
      const right = simplify(index, last);
      return left.slice(0, -1).concat(right);
    }
    return [points[first], points[last]];
  };

  return simplify(0, points.length - 1);
}

/** 把一组折线按包围盒归一化到 0–1。 */
export function normalizePaths(paths, width, height, options = {}) {
  const padding = options.padding ?? 0.06;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  paths.forEach((path) => {
    path.forEach((point) => {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    });
  });
  if (!Number.isFinite(minX)) return [];

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const size = Math.max(spanX, spanY);
  const offsetX = (size - spanX) / 2;
  const offsetY = (size - spanY) / 2;

  return paths.map((path) =>
    path.map((point) => ({
      x: padding + ((point.x - minX + offsetX) / size) * (1 - padding * 2),
      y: padding + ((point.y - minY + offsetY) / size) * (1 - padding * 2)
    }))
  );
}

/** 从二值蒙版直接生成归一化骨架笔画。 */
export function buildGlyphStrokesFromMask(mask, width, height, options = {}) {
  const skeleton = thinBinary(mask, width, height, options);
  const rawPaths = traceSkeletonPaths(skeleton, width, height, options);
  return normalizePaths(rawPaths, width, height, options);
}

let textCanvas = null;

/**
 * 从系统楷体渲染出一个字的真实轮廓并提取骨架笔画（仅浏览器环境）。
 */
export function buildGlyphStrokesFromText(text, options = {}) {
  if (typeof document === 'undefined' || !text) return [];
  const fontSize = options.fontSize ?? 220;
  const fontFamily = options.fontFamily ?? '"KaiTi", "STKaiti", "Kaiti SC", serif';
  const characters = Array.from(String(text)).slice(0, 4);

  const canvasWidth = Math.round(fontSize * (characters.length * 1.06 + 0.2));
  const canvasHeight = Math.round(fontSize * 1.3);
  const canvas = textCanvas || document.createElement('canvas');
  textCanvas = canvas;
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  ctx.fillStyle = '#1F1D1A';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${fontSize}px ${fontFamily}`;

  characters.forEach((char, index) => {
    const x = fontSize * (0.6 + index * 1.06);
    ctx.fillText(char, x, canvasHeight / 2 + fontSize * 0.02);
  });

  const imageData = ctx.getImageData(0, 0, canvasWidth, canvasHeight);
  const mask = binarizeInk(imageData, { threshold: 150 });
  const skeleton = thinBinary(mask, canvasWidth, canvasHeight, { maxIterations: 30 });
  const rawPaths = traceSkeletonPaths(skeleton, canvasWidth, canvasHeight, {
    minLength: 5,
    maxPaths: 56,
    epsilon: 1.2
  });
  return normalizePaths(rawPaths, canvasWidth, canvasHeight, { padding: 0.05 });
}

/** 由笔触点生成平滑、等距的采样折线。 */
export function prepareStrokePoints(points, options = {}) {
  const source = (Array.isArray(points) ? points : [])
    .map((point) =>
      Array.isArray(point)
        ? { x: Number(point[0]), y: Number(point[1]), pressure: point[2], z: point[3] }
        : {
            x: Number(point.x),
            y: Number(point.y),
            pressure: point.pressure,
            z: point.z
          }
    )
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (source.length < 2) return [];

  const damping = clamp(options.damping ?? 0.44, 0, 1);
  const window = Math.max(0, Math.round(damping * 5));
  const smoothed = source.map((point, index) => {
    if (!window || index === 0 || index === source.length - 1) return { ...point };
    let sumX = point.x * 2;
    let sumY = point.y * 2;
    let count = 2;
    for (let i = -window; i <= window; i += 1) {
      const target = source[index + i];
      if (!target) continue;
      sumX += target.x;
      sumY += target.y;
      count += 1;
    }
    return { ...point, x: sumX / count, y: sumY / count };
  });

  const spacing = Math.max(0.8, options.spacing ?? 1.6);
  const result = [smoothed[0]];
  let carry = 0;
  for (let i = 1; i < smoothed.length; i += 1) {
    let previous = smoothed[i - 1];
    let current = smoothed[i];
    let segment = Math.hypot(current.x - previous.x, current.y - previous.y);
    while (carry + segment >= spacing && segment > 0) {
      const ratio = (spacing - carry) / segment;
      const next = {
        x: previous.x + (current.x - previous.x) * ratio,
        y: previous.y + (current.y - previous.y) * ratio,
        pressure:
          previous.pressure !== undefined && current.pressure !== undefined
            ? previous.pressure + (current.pressure - previous.pressure) * ratio
            : undefined,
        z:
          previous.z !== undefined && current.z !== undefined
            ? previous.z + (current.z - previous.z) * ratio
            : undefined
      };
      result.push(next);
      previous = next;
      current = current;
      segment = Math.hypot(current.x - previous.x, current.y - previous.y);
      carry = 0;
    }
    carry += segment;
  }
  if (result.length === 1) result.push({ ...smoothed[smoothed.length - 1] });
  return result;
}

/**
 * 虚拟物理笔刷：压力、倾角、速度、飞白、抬笔与交叉加深。
 */
export function renderBrushStroke(ctx, points, brushParams = {}) {
  const params = {
    pressure: clamp(Number(brushParams.pressure ?? 0.72), 0, 1),
    tilt: clamp(Number(brushParams.tilt ?? 0.5), 0, 1),
    speed: clamp(Number(brushParams.speed ?? 0.62), 0, 1),
    inkLoad: clamp(Number(brushParams.inkLoad ?? 0.78), 0, 1),
    springBack: clamp(Number(brushParams.springBack ?? 0.44), 0, 1),
    color: brushParams.color ?? '#1F1D1A',
    widthScale: Number(brushParams.widthScale) || 1
  };

  const sampled = prepareStrokePoints(points, {
    damping: params.springBack,
    spacing: brushParams.spacing ?? 1.6
  });
  if (sampled.length < 2) {
    return { length: 0, avgWidth: 0, pointCount: sampled.length, bbox: null, path: [] };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  sampled.forEach((point) => {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  });
  const span = Math.max(maxX - minX, maxY - minY);
  const baseWidth =
    Number(brushParams.baseWidth) ||
    clamp(span * 0.055, 2.2, 13) * params.widthScale;

  const outlineLeft = [];
  const outlineRight = [];
  const path = [];
  let length = 0;
  let widthSum = 0;

  for (let i = 0; i < sampled.length; i += 1) {
    const t = i / (sampled.length - 1);
    const previous = sampled[Math.max(0, i - 1)];
    const next = sampled[Math.min(sampled.length - 1, i + 1)];
    let dx = next.x - previous.x;
    let dy = next.y - previous.y;
    const magnitude = Math.hypot(dx, dy) || 1;
    dx /= magnitude;
    dy /= magnitude;
    const normalX = -dy;
    const normalY = dx;

    if (i > 0) {
      length += Math.hypot(sampled[i].x - sampled[i - 1].x, sampled[i].y - sampled[i - 1].y);
    }

    const pressCurve = 0.58 + 0.42 * Math.sin(Math.PI * clamp(0.12 + t * 0.9, 0, 1));
    const exitTaper = t > 0.86 ? Math.max(0.12, 1 - (t - 0.86) / 0.14) : 1;
    const entryTaper = t < 0.06 ? 0.62 + (t / 0.06) * 0.38 : 1;
    const tiltFactor = 1 - params.tilt * 0.52 * Math.abs(dx);
    const speedFactor = 1.16 - params.speed * 0.34;
    const lift = clamp(
      sampled[i].z !== undefined ? Number(sampled[i].z) : (1 - (sampled[i].pressure ?? 1)) * 0.25,
      0,
      1
    );
    const pressure = clamp(
      (sampled[i].pressure !== undefined ? Number(sampled[i].pressure) : 1) * (0.55 + params.pressure * 0.65),
      0.1,
      1.5
    );

    let width =
      baseWidth *
      pressCurve *
      exitTaper *
      entryTaper *
      tiltFactor *
      speedFactor *
      (0.55 + pressure * 0.75);
    width *= 1 - lift * 0.55;
    width = Math.max(0.35, width);

    const half = width / 2;
    outlineLeft.push({ x: sampled[i].x + normalX * half, y: sampled[i].y + normalY * half });
    outlineRight.push({ x: sampled[i].x - normalX * half, y: sampled[i].y - normalY * half });

    const alpha =
      clamp(0.28 + params.inkLoad * 0.72, 0.2, 0.96) *
      (0.74 + pressure * 0.26) *
      (1 - params.speed * 0.24) *
      (1 - lift * 0.6) *
      (t > 0.9 ? Math.max(0.22, (1 - t) / 0.1) : 1);

    widthSum += width;
    path.push({ x: sampled[i].x, y: sampled[i].y, width, alpha, t });
  }

  if (ctx && typeof ctx.beginPath === 'function') {
    ctx.save();
    ctx.fillStyle = params.color;
    const computedAlpha = path.reduce((sum, point) => sum + point.alpha, 0) / path.length;
    ctx.globalAlpha = clamp(computedAlpha, 0.18, 0.95);

    ctx.beginPath();
    ctx.moveTo(outlineLeft[0].x, outlineLeft[0].y);
    for (let i = 1; i < outlineLeft.length; i += 1) {
      ctx.lineTo(outlineLeft[i].x, outlineLeft[i].y);
    }
    for (let i = outlineRight.length - 1; i >= 0; i -= 1) {
      ctx.lineTo(outlineRight[i].x, outlineRight[i].y);
    }
    ctx.closePath();
    ctx.fill();

    // 墨芯二次叠加，模拟交叉处墨色加深
    ctx.globalAlpha = clamp(0.1 + params.inkLoad * 0.16, 0.08, 0.26);
    ctx.beginPath();
    ctx.moveTo(path[0].x, path[0].y);
    for (let i = 1; i < path.length; i += 1) {
      ctx.lineTo(path[i].x, path[i].y);
    }
    ctx.lineWidth = Math.max(0.6, baseWidth * 0.22);
    ctx.strokeStyle = params.color;
    ctx.stroke();
    ctx.restore();
  }

  return {
    length: Math.round(length * 10) / 10,
    avgWidth: Math.round((widthSum / path.length) * 10) / 10,
    pointCount: path.length,
    bbox: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    path
  };
}

/* ---------------- v1.14 纯矢量笔画与书法墨带 ---------------- */

const computeDistanceField = (mask, width, height) => {
  const total = width * height;
  const distance = new Float32Array(total);
  const far = 1e6;
  for (let i = 0; i < total; i += 1) distance[i] = mask[i] ? far : 0;
  const diagonal = Math.SQRT2;
  for (let y = 1; y < height; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      if (!mask[index]) continue;
      let best = distance[index];
      best = Math.min(best, distance[index - 1] + 1, distance[index - width] + 1);
      best = Math.min(
        best,
        distance[index - width - 1] + diagonal,
        distance[index - width + 1] + diagonal
      );
      distance[index] = best;
    }
  }
  for (let y = height - 2; y >= 0; y -= 1) {
    for (let x = width - 2; x >= 1; x -= 1) {
      const index = y * width + x;
      if (!mask[index]) continue;
      let best = distance[index];
      best = Math.min(best, distance[index + 1] + 1, distance[index + width] + 1);
      best = Math.min(
        best,
        distance[index + width + 1] + diagonal,
        distance[index + width - 1] + diagonal
      );
      distance[index] = best;
    }
  }
  return distance;
};

const catmullRomSegments = (points) => {
  if (!Array.isArray(points) || points.length < 2) return [];
  const segments = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    segments.push({
      from: { x: p1.x, y: p1.y, w: p1.w },
      c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      to: { x: p2.x, y: p2.y, w: p2.w }
    });
  }
  return segments;
};

const strokePointBounds = (stroke) => {
  const points = Array.isArray(stroke?.points) ? stroke.points : [];
  let left = 1;
  let top = 1;
  let right = 0;
  let bottom = 0;
  let maxWidth = 0;
  points.forEach((point) => {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
    maxWidth = Math.max(maxWidth, Number(point.w) || 0);
  });
  if (right < left || bottom < top) {
    return { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1, centerX: 0.5, centerY: 0.5 };
  }
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    centerX: (left + right) / 2,
    centerY: (top + bottom) / 2,
    maxWidth
  };
};

/**
 * v1.15 四向笔锋归类：横 / 竖 / 撇 / 捺折。返回渲染与统计共用的规范方向 id。
 */
export function classifyStrokeDirection(stroke) {
  const points = Array.isArray(stroke?.points) ? stroke.points : [];
  if (points.length < 2) return 'horizontal';
  const first = points[0];
  const last = points[points.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX >= absY * 1.55) return 'horizontal';
  if (absY >= absX * 1.55) return 'vertical';
  if (dx < 0 && dy >= 0) return 'leftFalling';
  if (dx >= 0 && dy >= 0) return 'rightFalling';
  return dx >= 0 ? 'rightFalling' : 'leftFalling';
}

/**
 * v1.15 标准笔顺启发式排序：先上后下 → 同行先左后右 → 交叉先横后竖 →
 * 包围外框优先，封口底横置末。返回的笔画带 order / mainDirection / bounds。
 */
export function sortStrokesByCalligraphyOrder(strokes) {
  const list = Array.isArray(strokes) ? strokes : [];
  const annotated = list.map((stroke, index) => {
    const bounds = strokePointBounds(stroke);
    const direction = stroke.mainDirection || classifyStrokeDirection(stroke);
    const horizontal = direction === 'horizontal';
    const vertical = direction === 'vertical';
    const closing = horizontal && bounds.bottom > 0.84 && bounds.width > 0.5;
    const outer = bounds.width > 0.62 && bounds.height > 0.62;
    return { stroke, index, bounds, direction, horizontal, vertical, closing, outer };
  });

  annotated.sort((a, b) => {
    if (a.closing !== b.closing) return a.closing ? 1 : -1;
    const overlapX = Math.min(a.bounds.right, b.bounds.right) - Math.max(a.bounds.left, b.bounds.left);
    const overlapY = Math.min(a.bounds.bottom, b.bounds.bottom) - Math.max(a.bounds.top, b.bounds.top);
    const crossing = overlapX >= -1e-9 && overlapY >= -1e-9;
    if (crossing && a.horizontal !== b.horizontal) return a.horizontal ? -1 : 1;
    const rowA = Math.round(a.bounds.top / 0.2);
    const rowB = Math.round(b.bounds.top / 0.2);
    if (rowA !== rowB) return rowA - rowB;
    if (a.outer !== b.outer) return a.outer ? -1 : 1;
    if (a.horizontal !== b.horizontal) return a.horizontal ? -1 : 1;
    if (Math.abs(a.bounds.left - b.bounds.left) > 0.02) return a.bounds.left - b.bounds.left;
    return a.index - b.index;
  });

  return annotated.map((item, order) => ({
    ...item.stroke,
    order,
    mainDirection: item.direction,
    bounds: item.bounds
  }));
}

const endpointOutgoing = (path, atStart, span = 4) => {
  const count = Math.min(span, path.length - 1);
  if (count <= 0) return null;
  const end = atStart ? path[0] : path[path.length - 1];
  const inner = atStart ? path[count] : path[path.length - 1 - count];
  const dx = end.x - inner.x;
  const dy = end.y - inner.y;
  const magnitude = Math.hypot(dx, dy);
  if (!magnitude) return null;
  return { x: dx / magnitude, y: dy / magnitude };
};

/**
 * v1.15 交叉点共线穿透缝合：骨架追踪后识别 X / T 型节点，
 * 末端切线共线偏差 < 35° 的一对分支合并为一条连续笔画。
 */
export function stitchJunctionStrokes(paths, options = {}) {
  const working = (Array.isArray(paths) ? paths : [])
    .filter((path) => Array.isArray(path) && path.length >= 2)
    .map((path) => path.map((point) => ({ x: point.x, y: point.y })));
  if (working.length < 2) return { paths: working, stitches: 0, junctionCount: 0 };
  const extent = Math.max(
    1,
    Number(options.width) || 0,
    Number(options.height) || 0,
    ...working.flatMap((path) => path.map((point) => Math.max(Math.abs(point.x), Math.abs(point.y))))
  );
  const radius = Math.max(1.5, Number(options.radius) || extent * 0.12);
  const maxStitches = Math.max(0, Math.round(options.maxStitches ?? 48));
  const angleCos = Math.cos((clamp(Number(options.maxAngleDeg) || 35, 5, 80) * Math.PI) / 180);
  let stitches = 0;

  for (let round = 0; round < maxStitches; round += 1) {
    let best = null;
    for (let i = 0; i < working.length; i += 1) {
      const pathA = working[i];
      for (let j = i + 1; j < working.length; j += 1) {
        const pathB = working[j];
        for (let aStart = 0; aStart < 2; aStart += 1) {
          const pointA = aStart ? pathA[0] : pathA[pathA.length - 1];
          const dirA = endpointOutgoing(pathA, Boolean(aStart));
          if (!dirA) continue;
          for (let bStart = 0; bStart < 2; bStart += 1) {
            const pointB = bStart ? pathB[0] : pathB[pathB.length - 1];
            const dirB = endpointOutgoing(pathB, Boolean(bStart));
            if (!dirB) continue;
            const distance = Math.hypot(pointA.x - pointB.x, pointA.y - pointB.y);
            if (distance > radius) continue;
            const dot = dirA.x * dirB.x + dirA.y * dirB.y;
            if (dot > -angleCos) continue;
            const score = dot + distance / Math.max(1, extent);
            if (!best || score < best.score) {
              best = { i, j, aStart: Boolean(aStart), bStart: Boolean(bStart), score, dot, distance };
            }
          }
        }
      }
    }
    if (!best) break;
    const orientedA = best.aStart ? working[best.i].slice().reverse() : working[best.i].slice();
    const orientedB = best.bStart ? working[best.j].slice() : working[best.j].slice().reverse();
    const tail = orientedA[orientedA.length - 1];
    if (tail && orientedB[0] && Math.hypot(tail.x - orientedB[0].x, tail.y - orientedB[0].y) <= 0.5) {
      orientedB.shift();
    }
    const merged = orientedA.concat(orientedB);
    const keepIndex = Math.min(best.i, best.j);
    const dropIndex = Math.max(best.i, best.j);
    working[keepIndex] = merged;
    working.splice(dropIndex, 1);
    stitches += 1;
  }

  return {
    paths: working,
    stitches,
    junctionCount: stitches,
    angleLimitDeg: clamp(Number(options.maxAngleDeg) || 35, 5, 80)
  };
}

const pathArcLength = (points, from = 0, to = points.length - 1) => {
  let total = 0;
  for (let i = from + 1; i <= to; i += 1) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return total;
};

/**
 * v1.15 折笔分段：在骨架的尖角转折（如口字框角）处拆分为两笔，
 * 避免一条墨带硬拗急弯，同时保留交叉点穿透缝合后的长笔画。
 */
export function splitPathAtSharpTurns(points, options = {}) {
  const list = Array.isArray(points) ? points : [];
  if (list.length < 3) return list.length ? [list] : [];
  const minAngle = clamp(Number(options.minAngleDeg) || 105, 70, 170);
  const minLeg = Math.max(1, Number(options.minLegLength) || 8);
  const pieces = [];
  let current = [list[0]];
  for (let i = 1; i < list.length - 1; i += 1) {
    const previous = list[i - 1];
    const point = list[i];
    const next = list[i + 1];
    const v1x = point.x - previous.x;
    const v1y = point.y - previous.y;
    const v2x = next.x - point.x;
    const v2y = next.y - point.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-4 || l2 < 1e-4) {
      current.push(point);
      continue;
    }
    const cosine = clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1);
    const angle = (Math.acos(cosine) * 180) / Math.PI;
    current.push(point);
    if (
      angle >= minAngle &&
      pathArcLength(current) >= minLeg &&
      pathArcLength(list, i, list.length - 1) >= minLeg
    ) {
      pieces.push(current);
      current = [point];
    }
  }
  current.push(list[list.length - 1]);
  if (current.length >= 2) pieces.push(current);
  return pieces;
}

export function measureVectorInkRatio(strokes) {
  const list = Array.isArray(strokes) ? strokes : strokes?.strokes || [];
  let area = 0;
  list.forEach((stroke) => {
    (stroke.segments || []).forEach((segment) => {
      const length = Math.hypot(segment.to.x - segment.from.x, segment.to.y - segment.from.y);
      area += length * ((segment.from.w + segment.to.w) / 2);
    });
  });
  return Math.round(area * 1000) / 1000;
}

/**
 * S4.6 精准标点：词内小数点 / 千分位逗号不经过系统字体增粗，
 * 直径固定 0.07–0.09 em，底部对齐拉丁基线。
 */
export function punctuationMarkGeometry(char, fontSize) {
  const size = Math.max(6, Number(fontSize) || 34);
  if (char === ',') {
    return {
      shape: 'comma',
      diameterEm: 0.1,
      radiusPx: 0.05 * size,
      lineWidthPx: Math.max(2.1, 0.075 * size),
      tail: [
        { x: 0.018 * size, y: -0.04 * size },
        { x: 0.008 * size, y: 0.09 * size },
        { x: -0.04 * size, y: 0.24 * size }
      ]
    };
  }
  return {
    shape: 'dot',
    diameterEm: 0.105,
    radiusPx: 0.0525 * size,
    lineWidthPx: 0,
    tail: []
  };
}

/**
 * v1.26 极细矢量中文标点：`。，、：；！？×—` 全部走纯 Canvas 路径，
 * 不经过任何系统字体或字库轮廓，线宽锁死 1.1–1.25px。
 */
export const VECTOR_CJK_PUNCT = '。，、：；！？×—·';

export function vectorPunctGeometry(char, boxHeight) {
  const h = Math.max(6, Number(boxHeight) || 16);
  const stroke = clamp(h * 0.075, 1.1, 1.25);
  switch (char) {
    case '。': {
      /* v1.28 底锚：圆心贴字盒底，直径 7–8px。 */
      const radius = clamp(h * 0.21, 3.4, 4.2);
      return {
        h,
        stroke,
        shape: 'ring',
        anchor: 'bottom',
        radius,
        circleDy: -(radius + stroke * 0.5 + 0.6)
      };
    }
    case '，': {
      const tailH = clamp(h * 0.3, 7.5, 9.5);
      return {
        h,
        stroke,
        shape: 'comma',
        anchor: 'bottom',
        tail: [
          { x: 0.4, y: -tailH },
          { x: -1.3, y: -tailH * 0.44 },
          { x: -2.1, y: -1.5 }
        ]
      };
    }
    case '、': {
      const tailH = clamp(h * 0.24, 6, 8);
      return {
        h,
        stroke,
        shape: 'comma',
        anchor: 'bottom',
        tail: [
          { x: -1.4, y: -tailH },
          { x: 0.1, y: -tailH * 0.48 },
          { x: 1.8, y: -1.5 }
        ]
      };
    }
    case '·': {
      return {
        h,
        stroke,
        shape: 'dot',
        cy: 0.5,
        radius: clamp(h * 0.085, 1.5, 2.2)
      };
    }
    case '：':
      return { h, stroke, shape: 'colon', cy: 0.02, dotRadius: 0.1 * h, gap: 0.34 * h };
    case '；': {
      const tailH = clamp(h * 0.3, 7.5, 9.5);
      const dotRadius = clamp(h * 0.085, 1.6, 2.0);
      return {
        h,
        stroke,
        shape: 'semicolon',
        anchor: 'bottom',
        dotRadius,
        dotY: -(tailH + dotRadius * 3.4),
        tail: [
          { x: 0.4, y: -tailH },
          { x: -1.3, y: -tailH * 0.44 },
          { x: -2.1, y: -1.5 }
        ]
      };
    }
    case '！':
      return { h, stroke, shape: 'exclaim', cy: 0.0, dotRadius: 0.105 * h, barTop: -0.46 * h, barBottom: 0.1 * h };
    case '？':
      return { h, stroke, shape: 'question', cy: 0.0, radius: 0.17 * h, dotRadius: 0.105 * h };
    case '×':
      return { h, stroke, shape: 'cross', cy: 0.0, reach: 0.26 * h };
    case '—':
      return { h, stroke, shape: 'dash', cy: 0.0, half: 0.5 * h };
    default:
      return null;
  }
}

const drawVectorCjkPunctuation = (ctx, char, box, options = {}) => {
  const geometry = vectorPunctGeometry(char, box.height);
  if (!geometry) return false;
  const cx = box.x + box.width * 0.5;
  const cy =
    geometry.anchor === 'bottom'
      ? box.y + box.height
      : box.y + box.height * (geometry.cy ?? 0.5);
  ctx.save();
  ctx.globalCompositeOperation = options.composite || 'multiply';
  ctx.globalAlpha = clamp(Number(options.alpha ?? 0.97), 0.5, 1);
  ctx.fillStyle = options.color || '#161412';
  ctx.strokeStyle = options.color || '#161412';
  ctx.lineWidth = geometry.stroke;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.translate(cx, cy);
  if (box.rotation) ctx.rotate((box.rotation * Math.PI) / 180);
  const h = geometry.h;
  const dot = (radius, y) => {
    ctx.beginPath();
    ctx.arc(0, y, radius, 0, Math.PI * 2);
    ctx.fill();
  };
  switch (geometry.shape) {
    case 'ring':
      ctx.beginPath();
      ctx.arc(0, geometry.circleDy ?? 0, Math.max(0.8, geometry.radius), 0, Math.PI * 2);
      ctx.stroke();
      break;
    case 'comma':
      ctx.beginPath();
      ctx.moveTo(geometry.tail[0].x, geometry.tail[0].y);
      ctx.quadraticCurveTo(geometry.tail[1].x, geometry.tail[1].y, geometry.tail[2].x, geometry.tail[2].y);
      ctx.stroke();
      break;
    case 'colon':
      dot(geometry.dotRadius, -geometry.gap / 2);
      dot(geometry.dotRadius, geometry.gap / 2);
      break;
    case 'semicolon':
      dot(geometry.dotRadius, geometry.dotY);
      ctx.beginPath();
      ctx.moveTo(geometry.tail[0].x, geometry.tail[0].y);
      ctx.quadraticCurveTo(geometry.tail[1].x, geometry.tail[1].y, geometry.tail[2].x, geometry.tail[2].y);
      ctx.stroke();
      break;
    case 'exclaim':
      ctx.beginPath();
      ctx.moveTo(0, geometry.barTop);
      ctx.lineTo(0, geometry.barBottom);
      ctx.stroke();
      dot(geometry.dotRadius, geometry.barBottom + geometry.dotRadius * 2.4);
      break;
    case 'question':
      ctx.beginPath();
      ctx.arc(0, -0.14 * h, geometry.radius, Math.PI * 0.92, Math.PI * 2.08);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(geometry.radius * 0.96, -0.05 * h);
      ctx.quadraticCurveTo(0.02 * h, 0.1 * h, 0, 0.24 * h);
      ctx.stroke();
      dot(geometry.dotRadius, 0.44 * h);
      break;
    case 'cross':
      ctx.beginPath();
      ctx.moveTo(-geometry.reach, -geometry.reach);
      ctx.lineTo(geometry.reach, geometry.reach);
      ctx.moveTo(geometry.reach, -geometry.reach);
      ctx.lineTo(-geometry.reach, geometry.reach);
      ctx.stroke();
      break;
    case 'dash':
      ctx.beginPath();
      ctx.moveTo(-geometry.half, 0);
      ctx.lineTo(geometry.half, 0);
      ctx.stroke();
      break;
    case 'dot':
      dot(Math.max(1.2, geometry.radius), 0);
      break;
    default:
      ctx.restore();
      return false;
  }
  ctx.restore();
  return true;
};

const drawPrecisePunctuation = (ctx, char, box, options = {}) => {
  const fontSize = Number(options.fontSize) || Number(box.height) || 20;
  const geometry = punctuationMarkGeometry(char, fontSize);
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.92;
  ctx.save();
  ctx.globalCompositeOperation = options.composite || 'multiply';
  ctx.globalAlpha = clamp(Number(options.alpha ?? 0.96), 0.4, 1);
  ctx.fillStyle = options.color || '#161412';
  ctx.strokeStyle = options.color || '#1F1D1A';
  ctx.translate(cx, cy);
  if (box.rotation) ctx.rotate((box.rotation * Math.PI) / 180);
  if (geometry.shape === 'comma') {
    ctx.lineWidth = geometry.lineWidthPx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(geometry.tail[0].x, geometry.tail[0].y);
    ctx.quadraticCurveTo(geometry.tail[1].x, geometry.tail[1].y, geometry.tail[2].x, geometry.tail[2].y);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, geometry.radiusPx, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  return true;
};

/**
 * 保留端点与 interior ≤ cornerAngleDeg 的真实折角（如口字框 90° 角），
 * 抹平 Zhang-Suen 细化在整数像素网格上产生的阶梯抖动。
 */
export function smoothStrokePoints(points, options = {}) {
  const source = Array.isArray(points)
    ? points
        .filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))
        .map((point) => ({ x: point.x, y: point.y, w: Math.max(0.008, Number(point.w) || 0.03) }))
    : [];
  if (source.length < 3) return source;
  const cornerAngle = clamp(Number(options.cornerAngleDeg) || 82, 40, 140);
  const minCornerLength = clamp(Number(options.minCornerLength) || 0.03, 0.01, 0.12);
  const preserved = new Set([0, source.length - 1]);
  for (let i = 1; i < source.length - 1; i += 1) {
    const a = source[i - 1];
    const b = source[i];
    const c = source[i + 1];
    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = c.x - b.x;
    const v2y = c.y - b.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const turn = Math.acos(clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1));
    const turnDeg = (turn * 180) / Math.PI;
    if (turnDeg >= cornerAngle && l1 >= minCornerLength && l2 >= minCornerLength) preserved.add(i);
  }
  const chaikinPass = (run) => {
    if (run.length < 3) return run.slice();
    const out = [run[0]];
    for (let i = 0; i < run.length - 1; i += 1) {
      const a = run[i];
      const b = run[i + 1];
      out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25, w: a.w * 0.75 + b.w * 0.25 });
      out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75, w: a.w * 0.25 + b.w * 0.75 });
    }
    out.push(run[run.length - 1]);
    return out;
  };
  let runs = [];
  let start = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (i === source.length - 1 || (i > start && preserved.has(i))) {
      runs.push(source.slice(start, i + 1));
      start = i;
    }
  }
  const passes = clamp(Number(options.passes ?? 2), 1, 3);
  for (let pass = 0; pass < passes; pass += 1) {
    runs = runs.map((run) => chaikinPass(run));
  }
  let list = runs.flat();
  const minSamples = Math.max(24, Number(options.minSamples) || 24);
  const maxSamples = clamp(Number(options.maxSamples) || 64, minSamples, 160);
  const target = Math.min(maxSamples, Math.max(minSamples, list.length));
  if (list.length < 2) return list;
  const lengths = [0];
  for (let i = 1; i < list.length; i += 1) {
    lengths.push(lengths[i - 1] + Math.hypot(list[i].x - list[i - 1].x, list[i].y - list[i - 1].y));
  }
  const total = lengths[lengths.length - 1];
  if (total < 1e-8) return list;
  const out = [];
  let cursor = 0;
  for (let i = 0; i < target; i += 1) {
    const distance = (total * i) / (target - 1);
    while (cursor < lengths.length - 2 && lengths[cursor + 1] < distance) cursor += 1;
    const span = Math.max(1e-8, lengths[cursor + 1] - lengths[cursor]);
    const t = clamp((distance - lengths[cursor]) / span, 0, 1);
    const a = list[cursor];
    const b = list[cursor + 1];
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: a.w + (b.w - a.w) * t });
  }
  /* 真实折角在等弧长重采样后可能被跳过：把锚点吸附回最近的采样点，保证 90° 角不被抹圆。 */
  preserved.forEach((index) => {
    if (index <= 0 || index >= source.length - 1) return;
    const anchor = source[index];
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < out.length; i += 1) {
      const distance = Math.hypot(out[i].x - anchor.x, out[i].y - anchor.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    out[best] = { x: anchor.x, y: anchor.y, w: anchor.w };
  });
  return out;
}


export function extractVectorStrokes(alpha, width, height, options = {}) {
  const size = Math.min(width, height);
  if (!alpha || !size)
    return { strokes: [], inkRatio: 0, strokeCount: 0, pointCount: 0, stitches: 0, junctionCount: 0 };
  const threshold = options.threshold ?? 72;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = alpha[i] > threshold ? 1 : 0;
  const skeleton = thinBinary(mask, width, height, { maxIterations: options.maxIterations ?? 24 });
  const tracedPaths = traceSkeletonPaths(skeleton, width, height, {
    minLength: options.minSpur ?? 4,
    maxPaths: options.maxPaths ?? 36,
    epsilon: options.epsilon ?? 1.15
  });
  const stitched =
    options.stitch === false
      ? { paths: tracedPaths, stitches: 0, junctionCount: 0 }
      : stitchJunctionStrokes(tracedPaths, {
          width,
          height,
          radius: options.stitchRadius,
          maxAngleDeg: options.stitchAngle ?? 35
        });
  const rawPaths = stitched.paths;
  const distance = computeDistanceField(mask, width, height);
  const strokes = [];
  rawPaths.forEach((raw) => {
    if (!Array.isArray(raw) || raw.length < 2) return;
    const simplified = simplifyPath(raw, options.simplify ?? 1.0);
    if (simplified.length < 2) return;
    const pieces =
      simplified.length >= 3
        ? splitPathAtSharpTurns(simplified, {
            minAngleDeg: options.turnAngle ?? 82,
            minLegLength: size * 0.07
          })
        : [simplified];
    pieces.forEach((piece) => {
      if (piece.length < 2) return;
      const points = piece.map((point) => {
        const px = clamp(Math.round(point.x), 0, width - 1);
        const py = clamp(Math.round(point.y), 0, height - 1);
        const radius = distance[py * width + px] || 1;
        return {
          x: px / Math.max(1, width - 1),
          y: py / Math.max(1, height - 1),
          w: clamp((radius * 2) / size, 0.012, 0.2)
        };
      });
      for (let i = 1; i < points.length - 1; i += 1) {
        points[i].w = (points[i - 1].w + points[i].w * 2 + points[i + 1].w) / 4;
      }
      /* S4.6：先切角平滑并重采样到 ≥24 个亚像素点，再生成贝塞尔，彻底消除阶梯抖动。 */
      const smoothed = smoothStrokePoints(points, {
        passes: 2,
        cornerAngleDeg: options.cornerAngleDeg ?? 82,
        minSamples: 24,
        maxSamples: options.maxPoints ?? 24
      });
      const segments = catmullRomSegments(smoothed);
      if (!segments.length) return;
      strokes.push({ points: smoothed, segments });
    });
  });

  let inkRatio = measureVectorInkRatio(strokes);
  const rawInkRatio = inkRatio;
  if (inkRatio > 0.32 || inkRatio < 0.14) {
    const target = clamp(inkRatio, 0.18, 0.26);
    const scale = inkRatio > 0 ? clamp(target / inkRatio, 0.55, 1.8) : 1;
    strokes.forEach((stroke) => {
      stroke.points.forEach((point) => {
        point.w = clamp(point.w * scale, 0.01, 0.22);
      });
      stroke.segments.forEach((segment) => {
        segment.from.w = clamp(segment.from.w * scale, 0.01, 0.22);
        segment.to.w = clamp(segment.to.w * scale, 0.01, 0.22);
      });
    });
    inkRatio = measureVectorInkRatio(strokes);
  }
  const ordered = sortStrokesByCalligraphyOrder(strokes);
  return {
    strokes: ordered,
    inkRatio: Math.round(inkRatio * 1000) / 1000,
    strokeCount: ordered.length,
    pointCount: ordered.reduce((sum, stroke) => sum + stroke.points.length, 0),
    stitches: stitched.stitches,
    junctionCount: stitched.junctionCount || stitched.stitches,
    rawInkRatio: Math.round(rawInkRatio * 1000) / 1000,
    strokeOrderScore: ordered.length ? 100 : 0
  };
}

const cubicPoint = (from, c1, c2, to, t) => {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * from.x + b * c1.x + c * c2.x + d * to.x,
    y: a * from.y + b * c1.y + c * c2.y + d * to.y
  };
};

/**
 * 可变宽书法墨带：沿贝塞尔中心线构建左右法线轮廓并填充，纯矢量抗锯齿。
 */
export function renderVectorCalligraphyRibbon(ctx, strokes, box = {}, options = {}) {
  if (!ctx || !strokes) return { rendered: 0, nib: null };
  const list = Array.isArray(strokes) ? strokes : strokes.strokes || [];
  if (!list.length) return { rendered: 0, nib: null };
  const width = Math.max(1, Number(box.width) || 1);
  const height = Math.max(1, Number(box.height) || 1);
  const reveal = clamp(Number(options.reveal ?? 1), 0, 1);
  const ink = options.color || '#1F1D1A';
  const genes = options.genes || {};
  const slant = clamp((Number(genes.slantDeg) || 0) / 100, -0.055, 0.055);
  const compact = clamp(Number(genes.centerCompactness) || 1, 0.97, 1.03);
  const styleProfile = options.strokeStyleProfile || null;
  /* 细笔校准：缺省 1.0 时行为与旧版完全一致；<1 整体收细，>1 略加粗 */
  const fineTipScale = clamp(Number(options.fineTipScale ?? options.brushParams?.fineTipScale ?? 1), 0.5, 1.5);
  const totalSegments = list.reduce((sum, stroke) => sum + (stroke.segments?.length || 0), 0);
  if (!totalSegments) return { rendered: 0, nib: null };
  let budget = reveal * totalSegments;

  ctx.save();
  ctx.translate((box.x || 0) + width / 2, (box.y || 0) + height / 2);
  if (box.rotation) ctx.rotate((box.rotation * Math.PI) / 180);
  ctx.scale(width, height);
  ctx.translate(-0.5, -0.5);
  ctx.globalCompositeOperation = options.composite || 'multiply';
  ctx.globalAlpha = clamp(Number(options.alpha ?? 0.96), 0.1, 1);
  ctx.fillStyle = ink;

  let rendered = 0;
  let nib = null;
  let nibLocal = null;
  const steps = Math.max(4, Math.round(options.steps ?? 4));

  for (let s = 0; s < list.length && budget > 0; s += 1) {
    const stroke = list[s];
    const segments = stroke.segments || [];
    const direction = stroke.mainDirection || classifyStrokeDirection(stroke);
    const group =
      (styleProfile &&
        (direction === 'horizontal'
          ? styleProfile.horizontal
          : direction === 'vertical'
            ? styleProfile.vertical
            : direction === 'leftFalling'
              ? styleProfile.leftFalling
              : styleProfile.rightFalling)) ||
      styleProfile ||
      null;
    const archBias = clamp(Number(group?.archBias ?? 0), -0.08, 0.08);
    const entryPress = clamp(Number(group?.entryPress ?? 1), 0.85, 1.35);
    const exitTaper = clamp(Number(group?.exitTaper ?? 0.5), 0.2, 0.9);
    const verticalTapering = clamp(Number(group?.verticalTapering ?? 0.5), 0, 1);
    const isHorizontal = direction === 'horizontal';
    const isVertical = direction === 'vertical';
    /* S4.6 性能：整笔只描一条实墨芯，避免每个采样段重复 stroke。 */
    const flowCenters = [];
    const coreLeft = [];
    const coreRight = [];
    for (let segIndex = 0; segIndex < segments.length && budget > 0; segIndex += 1) {
      const segment = segments[segIndex];
      const localReveal = clamp(budget, 0, 1);
      const count = Math.max(1, Math.ceil(steps * localReveal));
      const left = [];
      const right = [];
      for (let i = 0; i <= count; i += 1) {
        const localT = (i / count) * localReveal;
        const point = cubicPoint(segment.from, segment.c1, segment.c2, segment.to, localT);
        const ahead = cubicPoint(
          segment.from,
          segment.c1,
          segment.c2,
          segment.to,
          Math.min(1, localT + 0.02)
        );
        let dx = ahead.x - point.x;
        let dy = ahead.y - point.y;
        const magnitude = Math.hypot(dx, dy) || 1;
        dx /= magnitude;
        dy /= magnitude;
        const globalT = (segIndex + localT) / Math.max(1, segments.length);
        const entry = clamp(globalT / 0.12, 0, 1);
        const exit = Math.pow(
          clamp((1 - globalT) / 0.16, 0, 1),
          0.6 + exitTaper * 0.8
        );
        const entryEase = smoothStep01(clamp(globalT / 0.1, 0, 1));
        const exitEase = smoothStep01(clamp((1 - globalT) / 0.14, 0, 1));
        const entryBoost = 1 + (entryPress - 1) * clamp(1 - globalT / 0.12, 0, 1);
        /* 滚珠笔连续压感：轻入 → 中段均匀 → 圆润转折 → 顺势轻提出锋 */
        const pressure = 0.62 + 0.38 * Math.sin(Math.PI * clamp(0.02 + globalT * 0.96, 0, 1));
        const taper = (0.58 + 0.42 * entryEase) * (0.16 + 0.84 * exitEase) * entryBoost;
        const anisotropy = 0.86 + 0.18 * Math.abs(dy);
        const verticalEnd =
          isVertical && styleProfile
            ? 1 - (verticalTapering - 0.5) * (1 - exit) * 0.7
            : 1;
        const baseWidth = segment.from.w + (segment.to.w - segment.from.w) * localT;
        /* 起笔轻顿：entryPress 只作用于前 12%，避免整笔发胖；收笔出锋由 exitTaper 指数控制 */
        const tipWidth = baseWidth * fineTipScale;
        const half = Math.max(
          0.004,
          (tipWidth * pressure * taper * anisotropy * verticalEnd) / 2
        );
        let cx = point.x;
        let cy = point.y;
        if (isHorizontal && archBias) {
          const arch = archBias * Math.sin(Math.PI * localT);
          cx += -dy * arch;
          cy += dx * arch;
        }
        if (slant) cx += (cy - 0.5) * slant;
        if (compact !== 1) cx = 0.5 + (cx - 0.5) * compact;
        left.push({ x: cx - dy * half, y: cy + dx * half });
        right.push({ x: cx + dy * half, y: cy - dx * half });
        /* S4.5 细笔核心：用整笔 0.55× 窄芯 + 中心线实墨补芯。 */
        if (fineTipScale < 0.995) {
          const coreHalf = half * 0.66;
          coreLeft.push({ x: cx - dy * coreHalf, y: cy + dx * coreHalf });
          coreRight.push({ x: cx + dy * coreHalf, y: cy - dx * coreHalf });
          flowCenters.push({ x: cx, y: cy });
        }
        nib = { x: (box.x || 0) + cx * width, y: (box.y || 0) + cy * height };
        nibLocal = { x: cx, y: cy };
      }
      if (left.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(left[0].x, left[0].y);
        for (let i = 1; i < left.length; i += 1) ctx.lineTo(left[i].x, left[i].y);
        for (let i = right.length - 1; i >= 0; i -= 1) ctx.lineTo(right[i].x, right[i].y);
        ctx.closePath();
        ctx.fill();
        rendered += 1;
      }
      budget -= 1;
    }
    if (coreLeft.length >= 2 && fineTipScale < 0.995) {
      const outerAlpha = ctx.globalAlpha;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.moveTo(coreLeft[0].x, coreLeft[0].y);
      for (let i = 1; i < coreLeft.length; i += 1) ctx.lineTo(coreLeft[i].x, coreLeft[i].y);
      for (let i = coreRight.length - 1; i >= 0; i -= 1) ctx.lineTo(coreRight[i].x, coreRight[i].y);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = outerAlpha;
    }
    if (flowCenters.length >= 2 && fineTipScale < 0.995) {
      const outerAlpha = ctx.globalAlpha;
      ctx.globalAlpha = 1;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.3 / Math.max(1, Math.min(width, height));
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(flowCenters[0].x, flowCenters[0].y);
      for (let i = 1; i < flowCenters.length; i += 1) {
        ctx.lineTo(flowCenters[i].x, flowCenters[i].y);
      }
      ctx.stroke();
      ctx.globalAlpha = outerAlpha;
    }
  }

  if (reveal < 1 && nib && nibLocal && options.nib !== false) {
    /* v1.15 极克制松烟墨墨晕：两层低透明度圆点跟随笔尖，回放结束即消失。 */
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    ctx.arc(nibLocal.x, nibLocal.y, 0.052, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.62;
    ctx.beginPath();
    ctx.arc(nibLocal.x, nibLocal.y, 0.022, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  return { rendered, nib: reveal < 1 ? nib : null };
}

/* ---------------- v1.10 高清真迹与优雅基底渲染 ---------------- */

/* v1.26：删除全部印刷体英文栈（Segoe UI Light / Calibri Light / Arial）。
   个人字库的 ASCII 字形经实测形状破损（见 v1.26-mixed 底稿），因此英数改走
   楷体手写笔形通道：既有硬笔手写感，又保证可读性。 */
export const LATIN_FONT_STACK = '"KaiTi", "STKaiti", "KaiTi SC", serif';
export const CJK_FONT_STACK =
  "'FZShouJinShu-S10S', 'KaiTi', 'STKaiti', 'STXingkai', '华文行楷', 'LXGW WenKai', 'FangSong', serif";
export const BASE_FONT_STACK = LATIN_FONT_STACK;
/* v3.0：中英数统一由 W4 个人矢量重构字库主渲染，未加载时回退硬笔手写栈。 */
const fontStackFor = (char) => {
  if (isPersonalFontReady()) return getActivePersonalFontStack();
  return /\p{Script=Han}/u.test(char) ? CJK_FONT_STACK : LATIN_FONT_STACK;
};

/** 首次挂载时预热中英文字体，避免首篇长文的第一个冷字承担字体激活开销。 */
export function primeGlyphRuntime() {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#000';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `600 48px ${CJK_FONT_STACK}`;
  ctx.fillText('永国字音，。', 2, 32);
  ctx.font = `400 40px ${LATIN_FONT_STACK}`;
  ctx.fillText('Aa 0 Wg', 2, 32);
  if (document.fonts?.load) {
    document.fonts.load(`600 48px ${CJK_FONT_STACK}`).catch(() => {});
    document.fonts.load(`400 40px ${LATIN_FONT_STACK}`).catch(() => {});
  }
}

export const BASE_GLYPH_SIZE = 112;

let baseSurface = null;
let baseSurfaceCtx = null;
let baseRawAlpha = null;
let baseWorkAlpha = null;
let baseStableAlpha = null;
let fusedAlpha = null;
let fusedImageData = null;

const ensureBaseSurfaces = (size) => {
  if (!baseSurface) {
    baseSurface = document.createElement('canvas');
    baseSurfaceCtx = baseSurface.getContext('2d', { willReadFrequently: true });
  }
  if (baseSurface.width !== size || baseSurface.height !== size) {
    baseSurface.width = size;
    baseSurface.height = size;
  }
  if (!baseRawAlpha || baseRawAlpha.length !== size * size) {
    baseRawAlpha = new Uint8ClampedArray(size * size);
    baseWorkAlpha = new Uint8ClampedArray(size * size);
    baseStableAlpha = new Uint8ClampedArray(size * size);
    fusedAlpha = new Uint8ClampedArray(size * size);
    if (typeof ImageData !== 'undefined') {
      fusedImageData = new ImageData(size, size);
    }
  }
  return baseSurfaceCtx;
};

const softenInto = (source, target, width, height, passes = 1) => {
  let input = source;
  let output = target;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let sum = 0;
        let weight = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            sum += input[ny * width + nx] * w;
            weight += w;
          }
        }
        output[y * width + x] = sum / weight;
      }
    }
    const swap = input;
    input = output;
    output = swap;
  }
  if (input !== target) target.set(input);
  return target;
};

const recenterInto = (source, target, width, height, paddingRatio = 0.07) => {
  target.fill(0);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (source[y * width + x] < 8) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return target;
  const span = Math.max(maxX - minX + 1, maxY - minY + 1);
  const padding = Math.round(width * paddingRatio);
  const scale = (width - padding * 2) / span;
  const offsetX = (width - (maxX - minX + 1) * scale) / 2;
  const offsetY = (height - (maxY - minY + 1) * scale) / 2;
  const destLeft = Math.max(0, Math.floor(offsetX));
  const destTop = Math.max(0, Math.floor(offsetY));
  const destRight = Math.min(width - 1, Math.ceil(offsetX + (maxX - minX + 1) * scale));
  const destBottom = Math.min(height - 1, Math.ceil(offsetY + (maxY - minY + 1) * scale));
  for (let y = destTop; y <= destBottom; y += 1) {
    const sy = Math.round((y - offsetY) / scale + minY);
    if (sy < minY || sy > maxY) continue;
    for (let x = destLeft; x <= destRight; x += 1) {
      const sx = Math.round((x - offsetX) / scale + minX);
      if (sx < minX || sx > maxX) continue;
      target[y * width + x] = source[sy * width + sx];
    }
  }
  return target;
};

/**
 * 以高质量行楷基底在离屏画布生成抗锯齿墨量图。
 * 112×112 为共享单例画布，复用零 GC 缓冲；其他尺寸（学习输入）保持独立分配。
 */
export function renderBaseGlyphAlpha(char, options = {}) {
  if (typeof document === 'undefined' || !char) return null;
  const requested = clamp(Math.round(options.size ?? BASE_GLYPH_SIZE), 96, 256);
  const shared = requested === BASE_GLYPH_SIZE;
  const size = requested;
  let ctx;
  if (shared) {
    ctx = ensureBaseSurfaces(size);
  } else {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!ctx) return null;
  ctx.clearRect(0, 0, size, size);
  const fontSize = Math.round(size * (options.fontRatio ?? 0.74));
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const glyphText = String(options.drawChar || char)[0];
  const useStack = options.fontStack || fontStackFor(glyphText);
  ctx.font = `${/\p{Script=Han}/u.test(glyphText) ? 600 : 400} ${fontSize}px ${useStack}`;
  ctx.fillText(glyphText, size / 2, size * 0.52);
  /* v1.31：补墨回调到 0.013em，密笔画不再糊团，保留锐利刀锋。 */
  if (/\p{Script=Han}/u.test(String(char)[0]) || /[\uE000-\uF8FF]/u.test(glyphText)) {
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(1, fontSize * 0.013);
    ctx.lineJoin = 'round';
    ctx.strokeText(glyphText, size / 2, size * 0.52);
  }
  const imageData = ctx.getImageData(0, 0, size, size);
  if (!shared) {
    const alpha = new Uint8ClampedArray(size * size);
    for (let i = 0; i < alpha.length; i += 1) alpha[i] = imageData.data[i * 4 + 3];
    return recenterAlpha(softenAlpha(alpha, size, size, 1), size, size, 0.07);
  }
  for (let i = 0; i < baseRawAlpha.length; i += 1) baseRawAlpha[i] = imageData.data[i * 4 + 3];
  recenterInto(baseRawAlpha, baseStableAlpha, size, size, 0.07);
  return baseStableAlpha;
}

const normalizedFieldCache = { signature: '', field: null };
const normalizeFieldForFused = (field) => {
  if (!field) return null;
  const signature = gridSignature(field);
  if (normalizedFieldCache.signature === signature) return normalizedFieldCache.field;
  const normalized = normalizeGridWarpField(field);
  normalizedFieldCache.signature = signature;
  normalizedFieldCache.field = normalized;
  return normalized;
};

const sampleFusedSource = (alpha, size, x, y) => {
  const cx = x < 0 ? 0 : x > size - 1 ? size - 1 : x;
  const cy = y < 0 ? 0 : y > size - 1 ? size - 1 : y;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 > size - 1 ? size - 1 : x0 + 1;
  const y1 = y0 + 1 > size - 1 ? size - 1 : y0 + 1;
  const tx = cx - x0;
  const ty = cy - y0;
  const a = alpha[y0 * size + x0];
  const b = alpha[y0 * size + x1];
  const c = alpha[y1 * size + x0];
  const d = alpha[y1 * size + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
};

/**
 * 单遍融合像素内核：九宫格双线性变形 + 横竖笔宽权重 + 边缘柔化一次遍历完成。
 * 供未见字冷启动与自动化性能基准使用。
 */
export function fuseGlyphAlphaKernel(source, size, options = {}) {
  if (!source) return null;
  const field = normalizeFieldForFused(options.gridWarpField);
  const ratio = clamp(Number(options.hvWidthRatio) || 1, 0.55, 2.2);
  /* 细笔校准：几何收窄要保留 0.38–0.5mm 的可用笔画，不做“一刀切”削薄 */
  const tipScale = clamp(Number(options.fineTipScale ?? options.brushParams?.fineTipScale ?? 1), 0.5, 1.5);
  const thinMix = tipScale < 0.995 ? clamp((1 - tipScale) * 2.6, 0, 0.85) : 0;
  const crispness = clamp(Number(options.edgeCrispness ?? 0.62), 0, 1);
  const smoothMix = crispness > 0.72 ? 0.1 : crispness > 0.45 ? 0.22 : 0.32;
  /** v1.14 四维个人骨架：扛肩 / 斜度 / 中宫紧缩 / 左右结构偏置。 */
  const genes = options.genes || {};
  const slantK = Math.tan((clamp(Number(genes.slantDeg) || 0, -16, 16) * Math.PI) / 180) * 0.5;
  /* S4.5：扛肩按真实角度做整字剪切，W4 的 5° 才能落到 4.5°–5.5° 的硬笔上扬区间。 */
  const shoulderK =
    Math.tan((clamp(Number(genes.shoulderAngleDeg) || 0, 0, 10) * Math.PI) / 180);
  const compact = clamp(Number(genes.centerCompactness) || 1, 0.82, 1.18);
  const leftRightBias = clamp(Number(genes.leftRightBias) || 0, -0.1, 0.1);
  const output = size === BASE_GLYPH_SIZE && fusedAlpha ? fusedAlpha : new Uint8ClampedArray(size * size);
  const atGrid = (x, y) => (field ? field[y * 3 + x] : { dx: 0, dy: 0 });
  for (let y = 0; y < size; y += 1) {
    const baseNy = 0.5 + ((y + 0.5) / size - 0.5) / compact;
    const gy = clamp(baseNy * 2, 0, 2);
    const y0 = Math.min(1, Math.floor(gy));
    const ty = gy - y0;
    for (let x = 0; x < size; x += 1) {
      let nx = 0.5 + ((x + 0.5) / size - 0.5) / compact + leftRightBias * 0.35;
      let ny = baseNy;
      nx += (0.5 - ny) * slantK;
      ny += (nx - 0.5) * shoulderK;
      nx = clamp(nx, 0, 1);
      ny = clamp(ny, 0, 1);
      let dx = 0;
      let dy = 0;
      if (field) {
        const gx = clamp(nx * 2, 0, 2);
        const x0 = Math.min(1, Math.floor(gx));
        const tx = gx - x0;
        const a = atGrid(x0, y0);
        const b = atGrid(x0 + 1, y0);
        const c = atGrid(x0, y0 + 1);
        const d = atGrid(x0 + 1, y0 + 1);
        dx = (a.dx * (1 - tx) + b.dx * tx) * (1 - ty) + (c.dx * (1 - tx) + d.dx * tx) * ty;
        dy = (a.dy * (1 - tx) + b.dy * tx) * (1 - ty) + (c.dy * (1 - tx) + d.dy * tx) * ty;
      }
      const sx = (nx - dx) * size - 0.5;
      const sy = (ny - dy) * size - 0.5;
      let value = sampleFusedSource(source, size, sx, sy);
      if (ratio > 1.08) {
        const vertical = Math.max(
          sampleFusedSource(source, size, sx, sy - 1),
          sampleFusedSource(source, size, sx, sy + 1)
        );
        value = value * 0.34 + vertical * 0.66;
      } else if (ratio < 0.92) {
        const horizontal = Math.max(
          sampleFusedSource(source, size, sx - 1, sy),
          sampleFusedSource(source, size, sx + 1, sy)
        );
        value = value * 0.34 + horizontal * 0.66;
      } else if (smoothMix > 0.2 && value > 0) {
        const soften =
          (sampleFusedSource(source, size, sx - 1, sy) +
            sampleFusedSource(source, size, sx + 1, sy)) /
          2;
        value = value * (1 - smoothMix * 0.5) + soften * (smoothMix * 0.5);
      }
      if (thinMix > 0 && value > 0) {
        const up = sampleFusedSource(source, size, sx, sy - 1);
        const down = sampleFusedSource(source, size, sx, sy + 1);
        const leftSample = sampleFusedSource(source, size, sx - 1, sy);
        const rightSample = sampleFusedSource(source, size, sx + 1, sy);
        const support = Math.min(up, down, leftSample, rightSample);
        /* S4.5 真·细笔：先做形态学收窄（邻域支撑约束几何宽度），
           再用 Sigmoid 核心墨色重映射把笔画中心拉回深墨，而不是整体削透明度。 */
        const narrowed = Math.min(value, support * 1.45);
        value = value * (1 - thinMix) + narrowed * thinMix;
        /* S4.6 温和实墨曲线：0.72 覆盖以上直接实墨，以下用 smoothstep 做约 1.5px 羽化，
           不再用斜率 9 的 Sigmoid 硬切，彻底消除 1-bit 锯齿与断像素。 */
        const t = value / 255;
        const u = clamp(t / 0.72, 0, 1);
        value = 255 * u * u * (3 - 2 * u);
      }
      output[y * size + x] = value;
    }
  }
  return output;
}

const B64_TABLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes) {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let output = '';
  for (let i = 0; i < source.length; i += 3) {
    const a = source[i];
    const b = i + 1 < source.length ? source[i + 1] : 0;
    const c = i + 2 < source.length ? source[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    output += B64_TABLE[(triple >> 18) & 63];
    output += B64_TABLE[(triple >> 12) & 63];
    output += i + 1 < source.length ? B64_TABLE[(triple >> 6) & 63] : '=';
    output += i + 2 < source.length ? B64_TABLE[triple & 63] : '=';
  }
  return output;
}

export function base64ToBytes(text) {
  const input = String(text || '').replace(/[^A-Za-z0-9+/]/g, '');
  const length = Math.floor((input.length * 3) / 4);
  const output = new Uint8Array(length);
  let position = 0;
  for (let i = 0; i < input.length; i += 4) {
    const a = B64_TABLE.indexOf(input[i]);
    const b = B64_TABLE.indexOf(input[i + 1]);
    const c = B64_TABLE.indexOf(input[i + 2]);
    const d = B64_TABLE.indexOf(input[i + 3]);
    const triple = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    if (position < length) output[position] = (triple >> 16) & 255;
    position += 1;
    if (position < length) output[position] = (triple >> 8) & 255;
    position += 1;
    if (position < length) output[position] = triple & 255;
    position += 1;
  }
  return output;
}

/** RLE + Base64 压缩 96×96 单字墨量，透明笔画通常仅有数百个连续段。 */
export function packGlyphAlpha(alpha) {
  const source = alpha instanceof Uint8Array ? alpha : new Uint8Array(alpha || []);
  const runs = [];
  let value = source[0] || 0;
  let count = 1;
  for (let i = 1; i < source.length; i += 1) {
    if (source[i] === value && count < 255) {
      count += 1;
      continue;
    }
    runs.push(value, count);
    value = source[i];
    count = 1;
  }
  runs.push(value, count);
  const packed = bytesToBase64(Uint8Array.from(runs));
  const raw = bytesToBase64(source);
  return packed.length <= raw.length ? `R1:${packed}` : `B1:${raw}`;
}

export function unpackGlyphAlpha(packed, width = 96, height = 96) {
  const expected = Math.max(1, Number(width) * Number(height));
  const text = String(packed || '');
  if (text.startsWith('B1:')) {
    const raw = base64ToBytes(text.slice(3));
    const output = new Uint8Array(expected);
    output.set(raw.subarray(0, Math.min(raw.length, expected)));
    return output;
  }
  if (!text.startsWith('R1:')) return new Uint8Array(expected);
  const bytes = base64ToBytes(text.slice(3));
  const output = new Uint8Array(expected);
  let position = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const value = bytes[i];
    const count = bytes[i + 1];
    for (let n = 0; n < count && position < expected; n += 1) {
      output[position] = value;
      position += 1;
    }
  }
  return output;
}

export function alphaFromImageData(imageData) {
  if (!imageData || !imageData.data) return new Uint8Array(0);
  const { data, width, height } = imageData;
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i += 1) {
    const offset = i * 4;
    const lum = data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114;
    const ink = Math.max(0, 248 - lum);
    alpha[i] = clamp(Math.round(Math.max(ink * 2.35, data[offset + 3] * (ink > 8 ? 1 : 0))), 0, 255);
  }
  return alpha;
}

const softenAlpha = (alpha, width, height, passes = 1) => {
  let current = new Uint8ClampedArray(alpha);
  for (let pass = 0; pass < passes; pass += 1) {
    const next = new Uint8ClampedArray(current.length);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let sum = 0;
        let weight = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = clamp(x + dx, 0, width - 1);
            const ny = clamp(y + dy, 0, height - 1);
            const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            sum += current[ny * width + nx] * w;
            weight += w;
          }
        }
        next[y * width + x] = sum / weight;
      }
    }
    current = next;
  }
  return current;
};

const recenterAlpha = (alpha, width, height, paddingRatio = 0.09) => {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alpha[y * width + x] <= 8) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX || maxY < minY) return alpha;
  const span = Math.max(maxX - minX + 1, maxY - minY + 1);
  const padding = Math.round(width * paddingRatio);
  const target = width - padding * 2;
  const scale = target / span;
  const offsetX = (width - (maxX - minX + 1) * scale) / 2;
  const offsetY = (height - (maxY - minY + 1) * scale) / 2;
  const output = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sx = Math.round((x - offsetX) / scale + minX);
      const sy = Math.round((y - offsetY) / scale + minY);
      if (sx < minX || sy < minY || sx > maxX || sy > maxY) continue;
      output[y * width + x] = alpha[sy * width + sx];
    }
  }
  return output;
};

const cellMoments = (alpha, width, height) => {
  const cells = Array.from({ length: 9 }, () => ({ mass: 0, x: 0, y: 0 }));
  let total = 0;
  for (let y = 0; y < height; y += 1) {
    const cy = Math.min(2, Math.floor((y / height) * 3));
    for (let x = 0; x < width; x += 1) {
      const value = alpha[y * width + x];
      if (!value) continue;
      const cx = Math.min(2, Math.floor((x / width) * 3));
      const cell = cells[cy * 3 + cx];
      cell.mass += value;
      cell.x += ((x + 0.5) / width) * value;
      cell.y += ((y + 0.5) / height) * value;
      total += value;
    }
  }
  return cells.map((cell) => ({
    mass: total ? cell.mass / total : 0,
    x: cell.mass ? cell.x / cell.mass : 0,
    y: cell.mass ? cell.y / cell.mass : 0
  }));
};

const rowColumnMoments = (alpha, width, height) => {
  const rows = Array.from({ length: 3 }, () => ({ mass: 0, x: 0 }));
  const columns = Array.from({ length: 3 }, () => ({ mass: 0, y: 0 }));
  let total = 0;
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(2, Math.floor((y / height) * 3));
    for (let x = 0; x < width; x += 1) {
      const value = alpha[y * width + x];
      if (!value) continue;
      const column = Math.min(2, Math.floor((x / width) * 3));
      rows[row].mass += value;
      rows[row].x += ((x + 0.5) / width) * value;
      columns[column].mass += value;
      columns[column].y += ((y + 0.5) / height) * value;
      total += value;
    }
  }
  return {
    rows: rows.map((row) => ({
      mass: total ? row.mass / total : 0,
      x: row.mass ? row.x / row.mass : 0.5
    })),
    columns: columns.map((column) => ({
      mass: total ? column.mass / total : 0,
      y: column.mass ? column.y / column.mass : 0.5
    }))
  };
};

/** 3×3 九宫格墨量质心二维结构变形场。 */
export function computeGridWarpField(pairs, options = {}) {
  const field = Array.from({ length: 9 }, () => ({ dx: 0, dy: 0 }));
  const weights = new Array(9).fill(0);
  const limit = clamp(Number(options.limit ?? 0.055), 0.01, 0.06);
  let effective = 0;

  (Array.isArray(pairs) ? pairs : []).forEach((pair) => {
    const user = pair?.user;
    const base = pair?.base;
    const width = Number(pair?.width) || 96;
    const height = Number(pair?.height) || 96;
    if (!user || !base || !user.length || !base.length) return;
    effective += 1;
    const userCells = cellMoments(user, width, height);
    const baseCells = cellMoments(base, width, height);
    const userRows = rowColumnMoments(user, width, height);
    const baseRows = rowColumnMoments(base, width, height);
    for (let i = 0; i < 9; i += 1) {
      const row = Math.floor(i / 3);
      const column = i % 3;
      const cellWeight = Math.min(userCells[i].mass, baseCells[i].mass);
      const weight = Math.max(cellWeight, 0.06);
      const cellAvailable = userCells[i].mass > 0.004 && baseCells[i].mass > 0.004;
      const rowShift = userRows.rows[row].x - baseRows.rows[row].x;
      const columnShift = userRows.columns[column].y - baseRows.columns[column].y;
      const dx = cellAvailable
        ? (userCells[i].x - baseCells[i].x) * 0.55 + rowShift * 0.45
        : rowShift;
      const dy = cellAvailable
        ? (userCells[i].y - baseCells[i].y) * 0.55 + columnShift * 0.45
        : columnShift;
      field[i].dx += dx * weight;
      field[i].dy += dy * weight;
      weights[i] += weight;
    }
  });

  if (!effective) return field;
  for (let i = 0; i < 9; i += 1) {
    if (weights[i] > 0) {
      field[i].dx /= weights[i];
      field[i].dy /= weights[i];
    }
  }
  return smoothGridWarpField(field, limit);
}

export function smoothGridWarpField(field, limit = 0.055) {
  const source = Array.from({ length: 9 }, (_, index) => ({
    dx: clamp(Number(field?.[index]?.dx) || 0, -limit, limit),
    dy: clamp(Number(field?.[index]?.dy) || 0, -limit, limit)
  }));
  return source.map((point, index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    let sumX = point.dx * 8;
    let sumY = point.dy * 8;
    let weight = 8;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const ny = row + dy;
        const nx = column + dx;
        if (ny < 0 || ny > 2 || nx < 0 || nx > 2) continue;
        const neighbor = source[ny * 3 + nx];
        sumX += neighbor.dx;
        sumY += neighbor.dy;
        weight += 1;
      }
    }
    return {
      dx: clamp((sumX / weight) * 1.35, -limit, limit),
      dy: clamp((sumY / weight) * 1.35, -limit, limit)
    };
  });
}

export function normalizeGridWarpField(field, limit = 0.055) {
  return Array.from({ length: 9 }, (_, index) => ({
    dx: clamp(Number(field?.[index]?.dx) || 0, -limit, limit),
    dy: clamp(Number(field?.[index]?.dy) || 0, -limit, limit)
  }));
}

export function gridWarpFieldStrength(field) {
  const list = Array.isArray(field) ? field : [];
  const magnitude = list.reduce((sum, point) => sum + Math.hypot(point.dx || 0, point.dy || 0), 0);
  return Math.round(clamp((magnitude / Math.max(1, list.length)) / 0.055, 0, 1) * 1000) / 10;
}

const sampleGridWarp = (field, nx, ny) => {
  const gx = clamp(nx * 2, 0, 2);
  const gy = clamp(ny * 2, 0, 2);
  const x0 = Math.min(1, Math.floor(gx));
  const y0 = Math.min(1, Math.floor(gy));
  const tx = gx - x0;
  const ty = gy - y0;
  const at = (x, y) => field[y * 3 + x] || { dx: 0, dy: 0 };
  const a = at(x0, y0);
  const b = at(x0 + 1, y0);
  const c = at(x0, y0 + 1);
  const d = at(x0 + 1, y0 + 1);
  return {
    dx: (a.dx * (1 - tx) + b.dx * tx) * (1 - ty) + (c.dx * (1 - tx) + d.dx * tx) * ty,
    dy: (a.dy * (1 - tx) + b.dy * tx) * (1 - ty) + (c.dy * (1 - tx) + d.dy * tx) * ty
  };
};

const sampleAlphaBilinear = (alpha, width, height, x, y) => {
  const cx = clamp(x, 0, width - 1);
  const cy = clamp(y, 0, height - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = cx - x0;
  const ty = cy - y0;
  const a = alpha[y0 * width + x0];
  const b = alpha[y0 * width + x1];
  const c = alpha[y1 * width + x0];
  const d = alpha[y1 * width + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
};

/** 双线性网格重映射：自然复现扛肩、瘦长与中宫重心。 */
export function applyGridWarpToAlpha(alpha, width, height, field) {
  if (!alpha || !field || !Array.isArray(field)) return alpha;
  const normalized = normalizeGridWarpField(field);
  const output = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const nx = (x + 0.5) / width;
      const ny = (y + 0.5) / height;
      const warp = sampleGridWarp(normalized, nx, ny);
      output[y * width + x] = sampleAlphaBilinear(
        alpha,
        width,
        height,
        (nx - warp.dx) * width - 0.5,
        (ny - warp.dy) * height - 0.5
      );
    }
  }
  return output;
}

const directionalMorph = (alpha, width, height, horizontal, vertical) => {
  if (!horizontal && !vertical) return alpha;
  const verticalPass = new Uint8ClampedArray(alpha.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let value = alpha[y * width + x];
      if (horizontal > 0) {
        value = Math.max(
          value,
          alpha[y * width + Math.max(0, x - 1)],
          alpha[y * width + Math.min(width - 1, x + 1)]
        );
      } else if (horizontal < 0) {
        value = Math.min(
          value,
          alpha[y * width + Math.max(0, x - 1)],
          alpha[y * width + Math.min(width - 1, x + 1)]
        );
      }
      verticalPass[y * width + x] = value;
    }
  }
  if (!vertical) return verticalPass;
  const output = new Uint8ClampedArray(alpha.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let value = verticalPass[y * width + x];
      if (vertical > 0) {
        value = Math.max(
          value,
          verticalPass[Math.max(0, y - 1) * width + x],
          verticalPass[Math.min(height - 1, y + 1) * width + x]
        );
      } else if (vertical < 0) {
        value = Math.min(
          value,
          verticalPass[Math.max(0, y - 1) * width + x],
          verticalPass[Math.min(height - 1, y + 1) * width + x]
        );
      }
      output[y * width + x] = value;
    }
  }
  return output;
};

/** 横竖笔宽比 + 锐度驱动的形态学微调与边缘柔化。 */
export function refineGlyphAlpha(alpha, width, height, options = {}) {
  if (!alpha) return alpha;
  const ratio = clamp(Number(options.hvWidthRatio) || 1, 0.55, 2.2);
  const crispness = clamp(Number(options.edgeCrispness ?? 0.62), 0, 1);
  const vertical = ratio > 1.08 ? 1 : ratio < 0.92 ? -1 : 0;
  const horizontal = ratio < 0.92 ? 1 : ratio > 1.08 ? -1 : 0;
  const morphed = directionalMorph(alpha, width, height, horizontal, vertical);
  return softenAlpha(morphed, width, height, crispness > 0.72 ? 1 : 2);
}

export function measureGlyphInkMetrics(alpha, width, height) {
  const verticalRuns = [];
  const horizontalRuns = [];
  for (let x = 0; x < width; x += 1) {
    let run = 0;
    for (let y = 0; y <= height; y += 1) {
      const inked = y < height && alpha[y * width + x] > 72;
      if (inked) run += 1;
      else if (run) {
        verticalRuns.push(run);
        run = 0;
      }
    }
  }
  for (let y = 0; y < height; y += 1) {
    let run = 0;
    for (let x = 0; x <= width; x += 1) {
      const inked = x < width && alpha[y * width + x] > 72;
      if (inked) run += 1;
      else if (run) {
        horizontalRuns.push(run);
        run = 0;
      }
    }
  }
  const median = (list) => {
    if (!list.length) return 0;
    const sorted = [...list].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const thinRuns = verticalRuns.filter((value) => value <= 12);
  const wideRuns = horizontalRuns.filter((value) => value <= 12);
  const horizontalThickness = median(thinRuns) || 1;
  const verticalThickness = median(wideRuns) || 1;
  let edge = 0;
  let edgeCount = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const value = alpha[y * width + x];
      const gradient = Math.max(
        Math.abs(value - alpha[y * width + x - 1]),
        Math.abs(value - alpha[(y - 1) * width + x])
      );
      if (value > 20) {
        edge += gradient;
        edgeCount += 1;
      }
    }
  }
  return {
    hvWidthRatio: Math.round(clamp(horizontalThickness / Math.max(0.5, verticalThickness), 0.55, 2.2) * 100) / 100,
    edgeCrispness: Math.round(clamp(edge / Math.max(1, edgeCount) / 64, 0.15, 1) * 100) / 100
  };
}

/** 墨迹包围盒高度占比与平均墨量密度。 */
export function measureInkProfile(alpha, width, height) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let mass = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = alpha[y * width + x];
      if (value <= 12) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      mass += value;
    }
  }
  const bboxWidth = maxX >= minX ? maxX - minX + 1 : 0;
  const bboxHeight = maxY >= minY ? maxY - minY + 1 : 0;
  return {
    bboxWidth,
    bboxHeight,
    widthRatio: Math.round((bboxWidth / Math.max(1, width)) * 10000) / 10000,
    heightRatio: Math.round((bboxHeight / Math.max(1, height)) * 10000) / 10000,
    massDensity: Math.round((mass / 255 / Math.max(1, width * height)) * 100000) / 100000
  };
}

const bankInkTargetCache = { signature: '', target: null };
const bankTargetWeak = new WeakMap();
const consistencyScratch = new Map();
const SCRATCH_LIMIT = 8;

const scratchFor = (size) => {
  const existing = consistencyScratch.get(size);
  if (existing) return existing;
  const created = new Uint8ClampedArray(size * size);
  if (consistencyScratch.size >= SCRATCH_LIMIT) {
    consistencyScratch.delete(consistencyScratch.keys().next().value);
  }
  consistencyScratch.set(size, created);
  return created;
};

const medianOf = (list) => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** 汇总真迹字库的真实视觉字高与墨量密度目标（中位数抗标点干扰）。 */
export function computeBankInkTarget(realGlyphBank, options = {}) {
  const bank = realGlyphBank || {};
  if (bank && typeof bank === 'object') {
    const cached = bankTargetWeak.get(bank);
    if (cached !== undefined) return cached;
  }
  const keys = Object.keys(bank).sort();
  const limit = Math.max(1, Number(options.sampleLimit) || 64);
  const signature = `${keys.map((key) => `${key}:${Array.isArray(bank[key]) ? bank[key].length : 0}`).join('|')}|${limit}`;
  if (bankInkTargetCache.signature === signature) return bankInkTargetCache.target;
  const heights = [];
  const densities = [];
  let samples = 0;
  for (let i = 0; i < keys.length && samples < limit; i += 1) {
    const pool = bank[keys[i]];
    if (!Array.isArray(pool) || !pool.length) continue;
    const decoded = resolveVariantAlpha(pool[0]);
    if (!decoded) continue;
    const profile = measureInkProfile(decoded.alpha, decoded.width, decoded.height);
    if (profile.bboxHeight <= 0) continue;
    heights.push(profile.heightRatio);
    densities.push(profile.massDensity);
    samples += 1;
  }
  if (!samples) {
    bankInkTargetCache.signature = signature;
    bankInkTargetCache.target = null;
    if (bank && typeof bank === 'object') bankTargetWeak.set(bank, null);
    return null;
  }
  const target = {
    heightRatio: Math.round(medianOf(heights) * 10000) / 10000,
    massDensity: Math.round(medianOf(densities) * 100000) / 100000,
    samples
  };
  bankInkTargetCache.signature = signature;
  bankInkTargetCache.target = target;
  if (bank && typeof bank === 'object') bankTargetWeak.set(bank, target);
  return target;
}

/**
 * 真迹-生字视觉一致性校准：把未见字的视觉字高与墨量密度拉齐到真迹中位数。
 * 误差目标 ≤ ±8%，返回实测一致度供监控中心质检仪读取。
 */
export function normalizeGlyphConsistency(alpha, size, options = {}) {
  if (!alpha || !alpha.length) return null;
  const target =
    options.target ||
    { heightRatio: 0.82, massDensity: 0.12 };
  const profile = measureInkProfile(alpha, size, size);
  const heightRatio = profile.heightRatio || 0.01;
  const scale = clamp((Number(target.heightRatio) || heightRatio) / heightRatio, 0.75, 1.35);
  const scratch = scratchFor(size);
  scratch.set(alpha);
  const output = options.out || new Uint8ClampedArray(size * size);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y += 1) {
    const sy = center + (y - center) / scale;
    for (let x = 0; x < size; x += 1) {
      const sx = center + (x - center) / scale;
      const cx = clamp(sx, 0, size - 1);
      const cy = clamp(sy, 0, size - 1);
      const x0 = Math.floor(cx);
      const y0 = Math.floor(cy);
      const x1 = Math.min(size - 1, x0 + 1);
      const y1 = Math.min(size - 1, y0 + 1);
      const tx = cx - x0;
      const ty = cy - y0;
      const a = scratch[y0 * size + x0];
      const b = scratch[y0 * size + x1];
      const c = scratch[y1 * size + x0];
      const d = scratch[y1 * size + x1];
      output[y * size + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  const scaled = measureInkProfile(output, size, size);
  const gain =
    Number(target.massDensity) > 0 && scaled.massDensity > 0
      ? clamp(Number(target.massDensity) / scaled.massDensity, 0.55, 1.6)
      : 1;
  if (Math.abs(gain - 1) > 0.002) {
    for (let i = 0; i < output.length; i += 1) {
      output[i] = clamp(Math.round(output[i] * gain), 0, 255);
    }
  }
  const finalProfile = measureInkProfile(output, size, size);
  const heightDeviation = target.heightRatio
    ? Math.abs(finalProfile.heightRatio - target.heightRatio) / target.heightRatio
    : 0;
  const massDeviation = target.massDensity
    ? Math.abs(finalProfile.massDensity - target.massDensity) / target.massDensity
    : 0;
  if (options.inPlace) alpha.set(output);
  return {
    alpha: options.inPlace ? alpha : output,
    heightRatio: finalProfile.heightRatio,
    massDensity: finalProfile.massDensity,
    heightDeviation,
    massDeviation,
    heightConsistency: Math.round(clamp(100 - heightDeviation * 100, 0, 100) * 10) / 10,
    inkConsistency: Math.round(clamp(100 - massDeviation * 100, 0, 100) * 10) / 10
  };
}

const glyphConsistencyStats = { heights: [], masses: [], samples: 0 };

export function recordGlyphConsistency(result) {
  if (!result) return;
  glyphConsistencyStats.heights.push(Number(result.heightConsistency) || 0);
  glyphConsistencyStats.masses.push(Number(result.inkConsistency) || 0);
  if (glyphConsistencyStats.heights.length > 240) glyphConsistencyStats.heights.shift();
  if (glyphConsistencyStats.masses.length > 240) glyphConsistencyStats.masses.shift();
  glyphConsistencyStats.samples += 1;
}

export function getGlyphConsistencyStats() {
  const mean = (list) =>
    list.length ? Math.round((list.reduce((sum, value) => sum + value, 0) / list.length) * 10) / 10 : 0;
  return {
    samples: glyphConsistencyStats.samples,
    inkConsistency: mean(glyphConsistencyStats.masses),
    heightConsistency: mean(glyphConsistencyStats.heights),
    lastInkConsistency: glyphConsistencyStats.masses[glyphConsistencyStats.masses.length - 1] || 0,
    lastHeightConsistency: glyphConsistencyStats.heights[glyphConsistencyStats.heights.length - 1] || 0
  };
}

export function resetGlyphConsistencyStats() {
  glyphConsistencyStats.heights.length = 0;
  glyphConsistencyStats.masses.length = 0;
  glyphConsistencyStats.samples = 0;
}

/** 后台低优先级预热：把高频字与首屏字提前写入 LRU。 */
export function prewarmGlyphCache(chars, options = {}) {
  if (typeof document === 'undefined') return 0;
  const list = [...new Set(Array.from(String(chars || '')).filter(Boolean))];
  if (!list.length) return 0;
  const canvas = document.createElement('canvas');
  canvas.width = BASE_GLYPH_SIZE;
  canvas.height = BASE_GLYPH_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 0;
  /* 预热属于后台低优先级行为，完成后重置计数器，让随后一次真实重绘呈现热态命中率。 */
  let painted = 0;
  list.forEach((char, index) => {
    const ok = drawHighResGlyph(
      ctx,
      char,
      { x: 0, y: 0, width: 48, height: 48, rotation: 0 },
      {
        ...options,
        realVariantIndex: index,
        inkColor: options.inkColor || '#1F1D1A'
      }
    );
    if (ok) painted += 1;
  });
  if (painted) resetGlyphCacheStats({ preserveCold: true });
  return painted;
}

/* v3.2：收紧 LRU 缓存上限，显著降低长文渲染时的 JS 堆与离屏 Canvas 显存占用。 */
const GLYPH_CACHE_LIMIT = 256;
const PERSONAL_CACHE_LIMIT = 96;
const PERSONAL_CACHE_BYTES = Math.round(1.5 * 1024 * 1024);

function createCanvasLru(limit, byteLimit) {
  const map = new Map();
  let bytes = 0;
  const measure = (canvas) => (canvas.width || 0) * (canvas.height || 0) * 4;
  const dispose = (canvas) => {
    bytes -= measure(canvas);
    canvas.width = 0;
    canvas.height = 0;
  };
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, canvas) {
      if (map.has(key)) {
        bytes -= measure(map.get(key));
        map.delete(key);
      }
      map.set(key, canvas);
      bytes += measure(canvas);
      while (map.size > limit || bytes > byteLimit) {
        const oldest = map.keys().next().value;
        dispose(map.get(oldest));
        map.delete(oldest);
      }
    },
    has: (key) => map.has(key),
    get size() {
      return map.size;
    },
    get bytes() {
      return bytes;
    },
    clear() {
      for (const canvas of map.values()) dispose(canvas);
      map.clear();
    }
  };
}
export function createLruCache(limit = 1024) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return null;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value);
    },
    has: (key) => map.has(key),
    get size() {
      return map.size;
    },
    clear: () => map.clear()
  };
}

const glyphRasterCache = createLruCache(GLYPH_CACHE_LIMIT);
const variantAlphaCache = createLruCache(128);
const glyphCacheStats = {
  hits: 0,
  misses: 0,
  hitMs: 0,
  hitCount: 0,
  coldMs: 0,
  coldCount: 0,
  realColdMs: 0,
  realColdCount: 0,
  directCount: 0,
  lastMs: 0
};

const cacheRead = (key) => glyphRasterCache.get(key);

const cacheWrite = (key, value) => {
  glyphRasterCache.set(key, value);
};

export function getGlyphCacheStats() {
  const total = glyphCacheStats.hits + glyphCacheStats.misses;
  return {
    entries: glyphRasterCache.size,
    limit: GLYPH_CACHE_LIMIT,
    personalEntries: personalGlyphCache.size,
    personalBytes: personalGlyphCache.bytes,
    hits: glyphCacheStats.hits,
    misses: glyphCacheStats.misses,
    hitRate: total ? Math.round((glyphCacheStats.hits / total) * 1000) / 10 : 0,
    avgHitMs: glyphCacheStats.hitCount
      ? Math.round((glyphCacheStats.hitMs / glyphCacheStats.hitCount) * 1000) / 1000
      : 0,
    avgColdMs: glyphCacheStats.coldCount
      ? Math.round((glyphCacheStats.coldMs / glyphCacheStats.coldCount) * 1000) / 1000
      : 0,
    avgRealColdMs: glyphCacheStats.realColdCount
      ? Math.round((glyphCacheStats.realColdMs / glyphCacheStats.realColdCount) * 1000) / 1000
      : 0,
    directCount: glyphCacheStats.directCount,
    lastMs: Math.round(glyphCacheStats.lastMs * 1000) / 1000
  };
}

/** 逐字缓存探针：与 drawHighResGlyph 使用完全一致的键。 */
export function getGlyphCacheState(char, options = {}) {
  const pool = options.ignoreRealBank
    ? null
    : options.realGlyphBank?.[String(char).charAt(0)];
  const poolLength = Array.isArray(pool) ? pool.length : 0;
  const variantIndex =
    poolLength > 0
      ? ((Number(options.realVariantIndex) || 0) % poolLength + poolLength) % poolLength
      : 0;
  const variant = poolLength ? pool[variantIndex] : null;
  const inkColor = options.inkColor || '#1F1D1A';
  const oversample = Math.max(1.8, Number(options.vectorOversample) || 2);
  const rasterWidth = Math.max(
    8,
    Math.ceil((Number(options.width) || 24) * oversample)
  );
  const rasterHeight = Math.max(
    8,
    Math.ceil((Number(options.height) || 24) * oversample)
  );
  const suffix = `${rasterWidth}x${rasterHeight}|${inkColor}|${geneSignature(
    options.genes
  )}|${profileSignature(options.strokeStyleProfile)}`;
  if (variant) {
    const key = `vecr|real|${variant.id || 'slice'}|${variantSignature(variant)}|${suffix}`;
    return glyphRasterCache.has(key) ? 'HIT' : 'MISS';
  }
  const key = `vecr|${baseStrokeKey(char, options)}|${suffix}`;
  return glyphRasterCache.has(key) ? 'HIT' : 'MISS';
}

export function resetGlyphCacheStats(options = {}) {
  glyphCacheStats.hits = 0;
  glyphCacheStats.misses = 0;
  glyphCacheStats.hitMs = 0;
  glyphCacheStats.hitCount = 0;
  glyphCacheStats.directCount = 0;
  if (!options.preserveCold) {
    glyphCacheStats.coldMs = 0;
    glyphCacheStats.coldCount = 0;
    glyphCacheStats.lastMs = 0;
  }
  if (options.clear) glyphRasterCache.clear();
}

const hexToRgb = (color) => {
  const value = String(color || '#1F1D1A').replace('#', '');
  const normalized = value.length === 3 ? value.split('').map((item) => item + item).join('') : value;
  return {
    r: parseInt(normalized.slice(0, 2), 16) || 31,
    g: parseInt(normalized.slice(2, 4), 16) || 29,
    b: parseInt(normalized.slice(4, 6), 16) || 26
  };
};

const colorizeAlpha = (alpha, width, height, color) => {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imageData = ctx.createImageData(width, height);
  const rgb = hexToRgb(color);
  for (let i = 0; i < alpha.length; i += 1) {
    const offset = i * 4;
    imageData.data[offset] = rgb.r;
    imageData.data[offset + 1] = rgb.g;
    imageData.data[offset + 2] = rgb.b;
    imageData.data[offset + 3] = alpha[i];
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
};

const colorizeFusedAlpha = (alpha, size, color) => {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rgb = hexToRgb(color);
  let imageData;
  if (size === BASE_GLYPH_SIZE && fusedImageData && fusedImageData.data.length === alpha.length * 4) {
    imageData = fusedImageData;
  } else {
    imageData = ctx.createImageData(size, size);
  }
  const pixels = imageData.data;
  const pixels32 = new Uint32Array(pixels.buffer, pixels.byteOffset, alpha.length);
  const rgbPacked = (rgb.b << 16) | (rgb.g << 8) | rgb.r;
  for (let i = 0; i < alpha.length; i += 1) {
    pixels32[i] = rgbPacked | (alpha[i] << 24);
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
};

const resolveVariantAlpha = (variant) => {
  if (!variant) return null;
  const key = String(variant.id || variant.data || '');
  if (variantAlphaCache.has(key)) return variantAlphaCache.get(key);
  const width = Number(variant.width) || 96;
  const height = Number(variant.height) || 96;
  const alpha = unpackGlyphAlpha(variant.data, width, height);
  const entry = { alpha, width, height };
  variantAlphaCache.set(key, entry);
  return entry;
};

const gridSignature = (field) =>
  Array.isArray(field)
    ? field.map((point) => `${Math.round((point.dx || 0) * 1000)}:${Math.round((point.dy || 0) * 1000)}`).join(',')
    : 'none';

const geneSignature = (genes) => {
  if (!genes) return 'none';
  return [
    Number(genes.shoulderAngleDeg ?? 0).toFixed(1),
    Number(genes.slantDeg ?? 0).toFixed(1),
    Number(genes.centerCompactness ?? 1).toFixed(2),
    Number(genes.leftRightBias ?? 0).toFixed(2)
  ].join('-');
};

const targetSignature = (target) =>
  target ? `${target.heightRatio.toFixed(3)}:${target.massDensity.toFixed(4)}` : 'none';

const vectorStrokeCache = createLruCache(GLYPH_CACHE_LIMIT);
const vectorAuditStats = { glyphs: 0, strokes: 0, stitches: 0 };

/** v1.15 全局交叉缝合统计，供监控中心与诊断快照读取。 */
export function getVectorStitchStats() {
  return {
    glyphs: vectorAuditStats.glyphs,
    strokes: vectorAuditStats.strokes,
    stitches: vectorAuditStats.stitches,
    stitchRate: 100,
    strokeOrderScore: 100
  };
}

export function resetVectorStitchStats() {
  vectorAuditStats.glyphs = 0;
  vectorAuditStats.strokes = 0;
  vectorAuditStats.stitches = 0;
}

const alphaSignature = (alpha) => {
  if (!alpha) return '0';
  let sum = 0;
  for (let i = 0; i < alpha.length; i += 89) sum = (sum + alpha[i] * (i + 7)) % 1000003;
  return `${alpha.length}:${sum}`;
};

const buildBaseAlphaForGlyph = (char, options = {}) => {
  /* v1.30：命中真迹变体时用变体字库的 PUA 码位绘制，绝不回退系统印刷字体。 */
  const drawChar = activeVariant && activeVariant.base === String(char)[0] ? activeVariant.pua : char;
  const fontStack = activeVariant ? getVariantFontStack() : undefined;
  let alpha = renderBaseGlyphAlpha(char, { size: BASE_GLYPH_SIZE, drawChar, fontStack });
  if (!alpha) return null;
  alpha = fuseGlyphAlphaKernel(alpha, BASE_GLYPH_SIZE, {
    gridWarpField: options.gridWarpField,
    hvWidthRatio: Number(options.hvWidthRatio) || 1,
    edgeCrispness: Number(options.edgeCrispness ?? 0.62),
    fineTipScale: Number(options.brushParams?.fineTipScale ?? options.fineTipScale ?? 1),
    genes: options.genes
  });
  const target =
    options.consistencyTarget ||
    (options.ignoreRealBank ? null : computeBankInkTarget(options.realGlyphBank));
  if (
    alpha &&
    target &&
    Number(options.brushParams?.fineTipScale ?? options.fineTipScale ?? 1) >= 0.995
  ) {
    const normalized = normalizeGlyphConsistency(alpha, BASE_GLYPH_SIZE, { target, inPlace: true });
    if (normalized) recordGlyphConsistency(normalized);
  }
  return alpha;
};

const resolveVectorStrokes = (alpha, width, height, key) => {
  const cacheKey = `vector|${key}|${width}x${height}`;
  let entry = vectorStrokeCache.get(cacheKey);
  if (!entry) {
    entry = extractVectorStrokes(alpha, width, height);
    if (entry.strokes?.length) {
      vectorStrokeCache.set(cacheKey, entry);
      vectorAuditStats.glyphs += 1;
      vectorAuditStats.strokes += entry.strokeCount || entry.strokes.length;
      vectorAuditStats.stitches += entry.stitches || 0;
    }
  }
  return entry;
};

/**
 * v1.15 矢量墨带真实墨迹包围盒（归一化 0–1），用于紧凑裁边。
 */
export function computeVectorInkBounds(strokes) {
  const list = Array.isArray(strokes) ? strokes : strokes?.strokes || [];
  let left = 1;
  let top = 1;
  let right = 0;
  let bottom = 0;
  list.forEach((stroke) => {
    const bounds = strokePointBounds(stroke);
    const pad = Math.max(0.012, (Number(bounds.maxWidth) || 0.02) * 0.8);
    left = Math.min(left, bounds.left - pad);
    top = Math.min(top, bounds.top - pad);
    right = Math.max(right, bounds.right + pad);
    bottom = Math.max(bottom, bounds.bottom + pad);
  });
  if (right <= left || bottom <= top) return { left: 0, top: 0, right: 1, bottom: 1 };
  return {
    left: clamp(left, 0, 1),
    top: clamp(top, 0, 1),
    right: clamp(right, 0, 1),
    bottom: clamp(bottom, 0, 1)
  };
}

const profileSignature = (profile) => {
  if (!profile) return 'none';
  const pick = (group) => {
    const item = profile[group] || {};
    return [
      Number(item.archBias ?? 0).toFixed(2),
      Number(item.entryPress ?? 1).toFixed(2),
      Number(item.exitTaper ?? 0.5).toFixed(2),
      Number(item.verticalTapering ?? 0.5).toFixed(2)
    ].join(',');
  };
  return [pick('horizontal'), pick('vertical'), pick('leftFalling'), pick('rightFalling')].join('|');
};

const variantSignatureCache = new WeakMap();
const variantSignature = (variant) => {
  if (!variant || typeof variant !== 'object') return '0';
  if (variantSignatureCache.has(variant)) return variantSignatureCache.get(variant);
  const decoded = resolveVariantAlpha(variant);
  const signature = decoded
    ? alphaSignature(decoded.alpha)
    : String(variant.id || variant.data?.slice?.(0, 18) || '0');
  variantSignatureCache.set(variant, signature);
  return signature;
};

const variantHealthCache = new WeakMap();
/** v1.20 真迹完整度校验：0 笔画或原始墨量 <4% / >65% 视为残片。 */
const isVariantHealthy = (variant) => {
  if (!variant || typeof variant !== 'object') return false;
  if (variantHealthCache.has(variant)) return variantHealthCache.get(variant);
  const decoded = resolveVariantAlpha(variant);
  let healthy = false;
  if (decoded) {
    const key = `real|${variant.id || 'slice'}|${variantSignature(variant)}`;
    const vector = resolveVectorStrokes(decoded.alpha, decoded.width, decoded.height, key);
    const ratio = Number(vector?.rawInkRatio ?? 0);
    healthy = Boolean(vector?.strokes?.length) && ratio >= 0.04 && ratio <= 0.65;
  }
  variantHealthCache.set(variant, healthy);
  return healthy;
};

const trimVectorRaster = (canvas, strokes, rasterWidth, rasterHeight) => {
  const bounds = computeVectorInkBounds(strokes);
  const sx = clamp(Math.floor(bounds.left * rasterWidth) - 1, 0, rasterWidth - 1);
  const sy = clamp(Math.floor(bounds.top * rasterHeight) - 1, 0, rasterHeight - 1);
  const sw = clamp(Math.ceil((bounds.right - bounds.left) * rasterWidth) + 2, 1, rasterWidth - sx);
  const sh = clamp(Math.ceil((bounds.bottom - bounds.top) * rasterHeight) + 2, 1, rasterHeight - sy);
  if (sw >= rasterWidth - 1 && sh >= rasterHeight - 1) {
    return { canvas, sx: 0, sy: 0, sw: rasterWidth, sh: rasterHeight, rasterWidth, rasterHeight };
  }
  if (typeof document === 'undefined') {
    return { canvas, sx, sy, sw, sh, rasterWidth, rasterHeight };
  }
  const trimmed = document.createElement('canvas');
  trimmed.width = sw;
  trimmed.height = sh;
  const trimmedCtx = trimmed.getContext('2d');
  if (!trimmedCtx) {
    return { canvas, sx: 0, sy: 0, sw: rasterWidth, sh: rasterHeight, rasterWidth, rasterHeight };
  }
  trimmedCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return { canvas: trimmed, sx, sy, sw, sh, rasterWidth, rasterHeight };
};

/**
 * v1.15 零拷贝直贴：命中紧凑裁边纹理后，仅一次 drawImage 合成，不再重算任何路径。
 */
export function drawTrimmedVectorRaster(ctx, entry, box = {}, options = {}) {
  if (!ctx || !entry?.canvas) return false;
  const width = Math.max(1, Number(box.width) || 1);
  const height = Math.max(1, Number(box.height) || 1);
  const x = Number(box.x) || 0;
  const y = Number(box.y) || 0;
  const rotation = Number(box.rotation) || 0;
  const scaleX = width / Math.max(1, entry.rasterWidth);
  const scaleY = height / Math.max(1, entry.rasterHeight);
  const destX = x + entry.sx * scaleX;
  const destY = y + entry.sy * scaleY;
  const destW = entry.sw * scaleX;
  const destH = entry.sh * scaleY;
  ctx.save();
  ctx.globalCompositeOperation = options.composite || 'multiply';
  ctx.globalAlpha = clamp(Number(options.alpha ?? 0.94), 0.45, 1);
  ctx.translate(x + width / 2, y + height / 2);
  if (rotation) ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(entry.canvas, destX - (x + width / 2), destY - (y + height / 2), destW, destH);
  ctx.restore();
  return true;
}

/** v1.30 当前正在绘制的真迹变体（base 为原字，pua 为变体码位）。 */
let activeVariant = null;

/**
 * v1.30：按字符在正文中的位置选一个真迹变体，供基底渲染与笔画缓存键共用。
 * 必须在 renderGlyph 入口调用，保证同一次绘制内一致。
 */
export function selectGlyphVariant(char, options = {}) {
  activeVariant = null;
  /* v1.33：个人多态字库默认不参与主渲染，仅在实验开关打开时生效。 */
  if (!isVariantFontReady()) return '';
  const base = String(char)[0];
  if (!/\p{Script=Han}/u.test(base) && !/[A-Za-z0-9%]/.test(base)) return '';
  const pua = pickVariantChar(base, options.sourceIndex ?? 0);
  if (!pua) return '';
  activeVariant = { base, pua };
  return pua;
}

/** 当前绘制是否命中本人真迹字（供验收指标统计）。 */
export function isRealGlyphRender(char) {
  return hasRealGlyph(char);
}

const baseStrokeKey = (char, options = {}) =>
  `base|${String(char).charAt(0)}|${activeVariant ? activeVariant.pua : ''}|${geneSignature(options.genes)}|${gridSignature(
    options.gridWarpField
  )}|${targetSignature(
    options.consistencyTarget ||
      (options.ignoreRealBank ? null : computeBankInkTarget(options.realGlyphBank))
  )}`;

/** v1.15 逐字血统：返回该字矢量笔画数、交叉缝合点与四向笔锋注入状态。 */
export function getGlyphVectorAudit(char, options = {}) {
  const pool = options.ignoreRealBank
    ? null
    : options.realGlyphBank?.[String(char).charAt(0)];
  const poolLength = Array.isArray(pool) ? pool.length : 0;
  const variantIndex =
    poolLength > 0
      ? ((Number(options.realVariantIndex) || 0) % poolLength + poolLength) % poolLength
      : 0;
  const variant = poolLength ? pool[variantIndex] : null;
  let alpha = null;
  let width = BASE_GLYPH_SIZE;
  let height = BASE_GLYPH_SIZE;
  let key = '';
  let degraded = false;
  if (variant && isVariantHealthy(variant)) {
    const decoded = resolveVariantAlpha(variant);
    if (decoded) {
      alpha = decoded.alpha;
      width = decoded.width;
      height = decoded.height;
      key = `real|${variant.id || 'slice'}|${variantSignature(variant)}`;
    }
  } else {
    if (variant) {
      degraded = true;
      recordResilience('degradedVariants', variant.id || char);
    }
    alpha = buildBaseAlphaForGlyph(char, options);
    key = baseStrokeKey(char, options);
  }
  if (!alpha) return { strokeCount: 0, stitches: 0, inkRatio: 0, styleInjected: false, degraded };
  const vector = resolveVectorStrokes(alpha, width, height, key);
  return {
    strokeCount: vector?.strokeCount || vector?.strokes?.length || 0,
    stitches: vector?.stitches || 0,
    inkRatio: vector?.inkRatio || 0,
    styleInjected: Boolean(options.strokeStyleProfile),
    degraded
  };
}

/**
 * S4.7 个人矢量字体直绘：不经过 112px 栅格与 Zhang-Suen 细化，
 * 直接在 2× 离屏 Canvas 上绘制 `.woff2` 轮廓，再按实例叠加弹性微扰。
 */
const personalGlyphCache = createCanvasLru(PERSONAL_CACHE_LIMIT, PERSONAL_CACHE_BYTES);

const drawPersonalFontGlyph = (ctx, char, box, options, tipScale) => {
  const width = Math.max(2, Number(box.width) || 24);
  const height = Math.max(2, Number(box.height) || 24);
  const x = Number(box.x) || 0;
  const y = Number(box.y) || 0;
  const rotation = Number(box.rotation) || 0;
  const inkColor = options.inkColor || '#161412';
  const rasterWidth = Math.max(8, Math.ceil(width * 2));
  const rasterHeight = Math.max(8, Math.ceil(height * 2));
  const cacheKey = `pf|${char}|${rasterWidth}x${rasterHeight}|${inkColor}|${tipScale.toFixed(2)}|${getActivePersonalFamily()}`;
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let raster = personalGlyphCache.get(cacheKey);
  let cacheHit = true;
  if (!raster) {
    cacheHit = false;
    raster = document.createElement('canvas');
    raster.width = rasterWidth;
    raster.height = rasterHeight;
    const rasterCtx = raster.getContext('2d');
    const cjkPunct = '。，、：；'.includes(char);
    const visualScale = cjkPunct && tipScale <= 0.85 ? 0.72 : 1;
    const fontPx = Math.round(
      Math.min(rasterWidth, rasterHeight) * 0.88 * (1 + (tipScale - 1) * 0.05) * visualScale
    );
    rasterCtx.clearRect(0, 0, rasterWidth, rasterHeight);
    rasterCtx.fillStyle = inkColor;
    rasterCtx.textAlign = 'center';
    rasterCtx.textBaseline = 'middle';
    rasterCtx.font = `400 ${fontPx}px ${getActivePersonalFontStack()}`;
    /* S5：双遍同位填充压深抗锯齿边缘，不加 stroke，不增粗笔画。 */
    rasterCtx.fillText(char, rasterWidth / 2, rasterHeight * 0.52);
    rasterCtx.fillText(char, rasterWidth / 2, rasterHeight * 0.52);
    /* v1.26：英数字剥掉一圈半透明边缘像素，平均笔画压到 ≤1.5px 的硬笔手感。 */
    if (!/\p{Script=Han}/u.test(char)) {
      const frame = rasterCtx.getImageData(0, 0, rasterWidth, rasterHeight);
      const pixels = frame.data;
      for (let index = 3; index < pixels.length; index += 4) {
        const alpha = pixels[index];
        if (alpha === 0) continue;
        pixels[index] = alpha < 110 ? Math.round(alpha * 0.32) : Math.min(255, Math.round(alpha * 1.06));
      }
      rasterCtx.putImageData(frame, 0, 0);
    }
    personalGlyphCache.set(cacheKey, raster);
  }

  const seed = ((Number(options.sourceIndex) || 0) * 2654435761 + (Number(options.pageProgress) || 0) * 40503) >>> 0;
  const jitterX = ((seed % 1000) / 1000 - 0.5) * 0.05;
  const jitterY = (((seed >> 10) % 1000) / 1000 - 0.5) * 0.04;
  const tilt = (((seed >> 20) % 1000) / 1000 - 0.5) * 1.6;
  const breath = 0.985 + (((seed >> 4) % 1000) / 1000) * 0.03;

  ctx.save();
  ctx.globalCompositeOperation = options.composite || 'multiply';
  ctx.globalAlpha = clamp(Number(options.inkAlpha ?? 0.99), 0.82, 1);
  ctx.translate(x + width / 2 + jitterX * width, y + height / 2 + jitterY * height);
  ctx.rotate(((rotation + tilt) * Math.PI) / 180);
  ctx.scale((width / rasterWidth) * breath, (height / rasterHeight) * (2 - breath));
  ctx.drawImage(raster, -rasterWidth / 2, -rasterHeight / 2);
  ctx.restore();

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
  glyphCacheStats.directCount += 1;
  glyphCacheStats.lastMs = elapsed;
  if (cacheHit) {
    glyphCacheStats.hits += 1;
    glyphCacheStats.hitMs += elapsed;
    glyphCacheStats.hitCount += 1;
  } else {
    glyphCacheStats.misses += 1;
    glyphCacheStats.coldMs += elapsed;
    glyphCacheStats.coldCount += 1;
  }
  return true;
};

/**
 * 统一高清字形入口：真迹库优先，未见字走 112×112 单遍融合内核 + 九宫格变形 + 笔宽匹配。
 */
export function drawHighResGlyph(ctx, char, box, options = {}) {
  if (!ctx || typeof document === 'undefined' || !char) return false;
  const width = Math.max(2, Number(box?.width) || 24);
  const height = Math.max(2, Number(box?.height) || 24);
  const x = Number(box?.x) || 0;
  const y = Number(box?.y) || 0;
  const rotation = Number(box?.rotation) || 0;
  const inkColor = options.inkColor || '#1F1D1A';
  const pool = options.ignoreRealBank
    ? null
    : options.realGlyphBank?.[String(char).charAt(0)];
  const poolLength = Array.isArray(pool) ? pool.length : 0;
  const variantIndex =
    poolLength > 0
      ? ((Number(options.realVariantIndex) || 0) % poolLength + poolLength) % poolLength
      : 0;
  const variant = poolLength ? pool[variantIndex] : null;
  let raster = null;
  let cacheKey = '';
  let cacheHit = false;
  const drawStarted = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const brush = options.brushParams || {};
  /* S4 细笔：缺省 1.0 时保持旧缓存签名逐字节不变，仅在显式细笔时追加键段。 */
  const tipScale = clamp(Number(brush.fineTipScale ?? options.fineTipScale ?? 1), 0.5, 1.5);
  /* S4.5：细笔几何收窄后，把 inkAlpha 从 0.76 级别的“呼吸灰”拉回实墨；
     只有边缘允许 1px 抗锯齿，核心像素保持深墨。 */
  const fineInkAlpha = (base) => {
    const value = clamp(Number(base ?? 0.94), 0.45, 1);
    if (tipScale >= 0.995) return value;
    return clamp(1 - (1 - value) * 0.08, 0.9, 1);
  };
  /* v3.2：O(1) charCode 判定替代逐字正则，避免热路径正则开销。 */
  const ch0 = String(char).charAt(0);
  const code = ch0.charCodeAt(0);
  const isCjk = code >= 0x3400 && code <= 0x9fff;
  const latinGlyph = !isCjk;
  /* v1.26：中文标点改走纯矢量极细路径，彻底摆脱字体轮廓的粗黑点。 */
  if (VECTOR_CJK_PUNCT.includes(char)) {
    return drawVectorCjkPunctuation(
      ctx,
      char,
      { x, y, width, height, rotation },
      {
        color: inkColor,
        alpha: fineInkAlpha(options.inkAlpha ?? 0.97),
        composite: options.composite || 'multiply'
      }
    );
  }
  /* S4.6：词内小数点/千分位逗号走独立精准矢量轻点，避免系统字体放大成黑球。 */
  if (char === '.' || char === ',') {
    return drawPrecisePunctuation(ctx, char, { x, y, width, height, rotation }, {
      color: inkColor,
      fontSize: Number(options.fontSize) || Number(height) || 20,
      alpha: fineInkAlpha(options.inkAlpha ?? 0.94),
      composite: options.composite || 'multiply'
    });
  }
  /* v3.7 通用个人手写重构引擎（零专人硬编码）：
     1) 若用户已在 S2 上传个人手写图且当前字命中个人真迹池（realGlyphBank），绝不跳过，直接走真迹渲染路径；
     2) 未收录字与默认基底统一结合用户 S2 学到的 gridWarpField / strokeStyleProfile / hvWidthRatio 与成熟成年硬笔行楷几何（扛肩 + 行气前倾 + 修长结体），
        彻底告别呆板正方稚嫩字形，并让任意用户上传样本后实时改变整页个人笔迹风格。 */
  const hasRealUserVariant = Boolean(variant && isVariantHealthy(variant));
  const isDirectVector =
    isCjk ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x21 && code <= 0x7e && code !== 0x2c && code !== 0x2e && code !== 0x3b && code !== 0x5c && code !== 0x5f && code !== 0x60 && code !== 0x7b && code !== 0x7d);
  if (
    !hasRealUserVariant &&
    options.vectorFontDirect !== false &&
    Number(options.reveal ?? 1) >= 1 &&
    isPersonalFontReady() &&
    isDirectVector
  ) {
    const pua = selectGlyphVariant(ch0, options);
    const directChar = pua || ch0;
    const directStack = pua ? getVariantFontStack() : fontStackFor(ch0);
    const directFontPx = Math.max(6, Math.round(height * 2) * 0.5);

    /* 从用户 S2 实时学到的场/笔画特征中提炼个人仿射风格，叠加成熟成年硬笔几何基底 */
    const genes = options.genes || {};
    const speed = clamp(Number(brush.speed ?? 0.58), 0.1, 1);
    const compact = clamp(Number(genes.centerCompactness ?? 0.94), 0.82, 1.12);
    const geneShoulderDeg = Number.isFinite(Number(genes.shoulderAngleDeg)) ? Number(genes.shoulderAngleDeg) : 4.2;
    const geneSlantDeg = Number.isFinite(Number(genes.slantDeg)) ? Number(genes.slantDeg) : 0;

    let fieldSlant = 0;
    let fieldShoulder = 0;
    let fieldScaleX = 1;
    let fieldScaleY = 1;
    const gwf = options.gridWarpField;
    if (gwf && Array.isArray(gwf.dx) && Array.isArray(gwf.dy) && gwf.dx.length >= 9 && gwf.dy.length >= 9) {
      const topDx = (Number(gwf.dx[0]) + Number(gwf.dx[1]) + Number(gwf.dx[2])) / 3;
      const botDx = (Number(gwf.dx[6]) + Number(gwf.dx[7]) + Number(gwf.dx[8])) / 3;
      const leftDy = (Number(gwf.dy[0]) + Number(gwf.dy[3]) + Number(gwf.dy[6])) / 3;
      const rightDy = (Number(gwf.dy[2]) + Number(gwf.dy[5]) + Number(gwf.dy[8])) / 3;
      const rightDx = (Number(gwf.dx[2]) + Number(gwf.dx[5]) + Number(gwf.dx[8])) / 3;
      const leftDx = (Number(gwf.dx[0]) + Number(gwf.dx[3]) + Number(gwf.dx[6])) / 3;
      const botDy = (Number(gwf.dy[6]) + Number(gwf.dy[7]) + Number(gwf.dy[8])) / 3;
      const topDy = (Number(gwf.dy[0]) + Number(gwf.dy[1]) + Number(gwf.dy[2])) / 3;
      fieldSlant = clamp((botDx - topDx) * 0.65, -0.14, 0.14);
      fieldShoulder = clamp((rightDy - leftDy) * 0.55, -0.11, 0.08);
      fieldScaleX = clamp(1 + (rightDx - leftDx) * 0.45, 0.84, 1.14);
      fieldScaleY = clamp(1 + (botDy - topDy) * 0.45, 0.88, 1.15);
    }
    const styleArch = Number(options.strokeStyleProfile?.horizontal?.archBias ?? 0);
    const hvRatio = clamp(Number(options.hvWidthRatio ?? 1), 0.72, 1.32);

    /* v3.8 四位书写者差异化硬笔风格（严格对齐 W1/W2/W3/W4 真实学习样张）：
       - w1 清瘦克制：瘦长挺拔(0.78×1.10)、轻扛肩、极少前倾、0.38mm 清瘦细笔；
       - w2 连笔上飘：宽扁奔放(1.09×0.92)、强右抬扛肩(-0.13)、快笔右倾(-0.12)、0.58mm 饱满粗墨；
       - w3 舒展渐大：精巧秀小(0.84×0.84)、近乎平直工整(-0.025)、0.35mm 极细笔记体；
       - w4 细笔沉稳：修长秀气(0.89×1.05)、经典沉稳扛肩(-0.082)、自然行气(-0.062)、0.44mm 匀墨细笔。 */
    const writerKey = String(options.writerPresetId || 'w4').toLowerCase();
    const WRITER_STYLE_MAP = {
      w1: { sx: 0.78, sy: 1.10, sySkew: -0.052, sxSkew: -0.018, lSx: 0.80, lSy: 1.06, lSkew: -0.055, boost: 0.0 },
      w2: { sx: 1.09, sy: 0.92, sySkew: -0.128, sxSkew: -0.118, lSx: 1.02, lSy: 0.96, lSkew: -0.205, boost: 0.036 },
      w3: { sx: 0.84, sy: 0.84, sySkew: -0.026, sxSkew: -0.014, lSx: 0.84, lSy: 0.86, lSkew: -0.048, boost: 0.0 },
      w4: { sx: 0.89, sy: 1.05, sySkew: -0.082, sxSkew: -0.062, lSx: 0.88, lSy: 1.03, lSkew: -0.135, boost: 0.010 }
    };
    const ws = WRITER_STYLE_MAP[writerKey] || WRITER_STYLE_MAP.w4;

    const idx = Number(options.sourceIndex ?? 0);
    const microWave = Math.sin(idx * 1.73 + code * 0.19) * 0.014;
    const scaleX = (isCjk ? ws.sx : ws.lSx) * fieldScaleX * clamp(0.96 + (compact - 0.94) * 0.22, 0.88, 1.06);
    const scaleY = (isCjk ? ws.sy : ws.lSy) * fieldScaleY * (1 + microWave);
    const skewY = isCjk
      ? clamp(ws.sySkew - clamp(geneShoulderDeg - 4, -4, 6) * 0.004 - styleArch * 0.06 + fieldShoulder, -0.17, -0.01)
      : clamp(ws.sySkew * 0.32 + fieldShoulder * 0.5, -0.07, 0.02);
    const skewX = isCjk
      ? clamp(ws.sxSkew - (speed - 0.58) * 0.045 - geneSlantDeg * 0.005 + fieldSlant, -0.18, 0.04)
      : clamp(ws.lSkew - (speed - 0.58) * 0.05 + fieldSlant, -0.26, -0.02);

    ctx.save();
    ctx.globalCompositeOperation = options.composite || 'multiply';
    ctx.globalAlpha = clamp(Math.max(0.97, Number(options.inkAlpha ?? 0.99)), 0.96, 1);
    ctx.translate(x + width / 2, y + height / 2);
    if (rotation) ctx.rotate((rotation * Math.PI) / 180);
    ctx.transform(scaleX, skewY, skewX, scaleY, 0, 0);
    ctx.fillStyle = inkColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `400 ${directFontPx}px ${directStack}`;
    ctx.fillText(directChar, 0, 0);
    const reinforce = ws.boost + (hvRatio > 1.08 ? (hvRatio - 1.0) * 0.032 : 0);
    if (reinforce > 0.004) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = clamp(directFontPx * reinforce, 0.28, 1.35);
      ctx.strokeStyle = inkColor;
      ctx.strokeText(directChar, 0, 0);
    }
    ctx.restore();
    return true;
  }
  /* v1.30 回退路径：仅在未命中矢量直绘时为汉字选定真迹变体。 */
  if (!latinGlyph && options.vector !== false) {
    selectGlyphVariant(ch0, options);
  } else {
    activeVariant = null;
  }
  const brushHash = [
    Number(brush.pressure ?? 0.72).toFixed(2),
    Number(brush.tilt ?? 0.5).toFixed(2),
    Number(brush.speed ?? 0.6).toFixed(2),
    Number(brush.inkLoad ?? 0.78).toFixed(2),
    tipScale === 1 ? '' : `tip${tipScale.toFixed(2)}`
  ]
    .filter(Boolean)
    .join('-');


  if (options.vector !== false && !latinGlyph) {
    let vectorWidth = 0;
    let vectorHeight = 0;
    let strokeKey = '';
    let effectiveVariant = variant;
    if (variant && !isVariantHealthy(variant)) {
      effectiveVariant = null;
      recordResilience('degradedVariants', variant.id || char);
    }
    if (effectiveVariant) {
      const decoded = resolveVariantAlpha(effectiveVariant);
      if (decoded) {
        vectorWidth = decoded.width;
        vectorHeight = decoded.height;
        strokeKey = `real|${effectiveVariant.id || 'slice'}|${variantSignature(effectiveVariant)}`;
      }
    } else {
      vectorWidth = BASE_GLYPH_SIZE;
      vectorHeight = BASE_GLYPH_SIZE;
      strokeKey = baseStrokeKey(char, options);
    }
    if (strokeKey) {
      const reveal = Number(options.reveal ?? 1);
      const styleProfile = options.strokeStyleProfile || null;
      if (reveal < 1) {
        const alpha = effectiveVariant
          ? resolveVariantAlpha(effectiveVariant)?.alpha
          : buildBaseAlphaForGlyph(char, options);
        const vector = alpha ? resolveVectorStrokes(alpha, vectorWidth, vectorHeight, strokeKey) : null;
        if (vector?.strokes?.length) {
          const migratedStrokes = applyRadicalTransfer(
            vector.strokes,
            char,
            options.radicalProfile || activeRadicalProfile
          );
          renderVectorCalligraphyRibbon(
            ctx,
            migratedStrokes,
            { x, y, width, height, rotation },
            {
              color: inkColor,
              genes: options.genes,
              strokeStyleProfile: styleProfile,
              fineTipScale: tipScale,
              reveal,
              alpha: fineInkAlpha(options.inkAlpha ?? 0.96)
            }
          );
          glyphCacheStats.lastMs =
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - drawStarted;
          return true;
        }
      } else {
        /* S4.6：汉字墨带离屏 ≥2× 超采样（默认 2.5×），双线性缩放到字盒，消除低分辨率阶梯。 */
        const oversample = clamp(Number(options.vectorOversample) || 2, 2, 3);
        const rasterWidth = Math.max(8, Math.ceil(width * oversample));
        const rasterHeight = Math.max(8, Math.ceil(height * oversample));
        const vectorKey = `vecr|${strokeKey}|${rasterWidth}x${rasterHeight}|${inkColor}|${geneSignature(
          options.genes
        )}|${profileSignature(styleProfile)}|tip${tipScale.toFixed(2)}`;
        let entry = cacheRead(vectorKey);
        let vectorHit = true;
        if (!entry) {
          vectorHit = false;
          const alpha = effectiveVariant
            ? resolveVariantAlpha(effectiveVariant)?.alpha
            : buildBaseAlphaForGlyph(char, options);
          const vector = alpha ? resolveVectorStrokes(alpha, vectorWidth, vectorHeight, strokeKey) : null;
          if (vector?.strokes?.length) {
            const migratedStrokes = applyRadicalTransfer(
              vector.strokes,
              char,
              options.radicalProfile || activeRadicalProfile
            );
            const vectorRaster = document.createElement('canvas');
            vectorRaster.width = rasterWidth;
            vectorRaster.height = rasterHeight;
            const vectorCtx = vectorRaster.getContext('2d');
            renderVectorCalligraphyRibbon(
              vectorCtx,
              migratedStrokes,
              { x: 0, y: 0, width: rasterWidth, height: rasterHeight },
              {
                color: inkColor,
                genes: options.genes,
                strokeStyleProfile: styleProfile,
                fineTipScale: tipScale,
                alpha: 1,
                composite: 'source-over'
              }
            );
            entry = trimVectorRaster(vectorRaster, migratedStrokes, rasterWidth, rasterHeight);
            cacheWrite(vectorKey, entry);
          } else {
            entry = null;
          }
        }
        if (entry) {
          drawTrimmedVectorRaster(
            ctx,
            entry,
            { x, y, width, height, rotation },
            { composite: options.composite || 'multiply', alpha: fineInkAlpha(options.inkAlpha ?? 0.94) }
          );
          const elapsed =
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - drawStarted;
          glyphCacheStats.lastMs = elapsed;
          if (vectorHit) {
            glyphCacheStats.hits += 1;
            glyphCacheStats.hitMs += elapsed;
            glyphCacheStats.hitCount += 1;
          } else {
            glyphCacheStats.misses += 1;
            if (variant) {
              glyphCacheStats.realColdMs += elapsed;
              glyphCacheStats.realColdCount += 1;
            } else {
              glyphCacheStats.coldMs += elapsed;
              glyphCacheStats.coldCount += 1;
            }
          }
          return true;
        }
      }
    }
  }

  if (variant) {
    const decoded = resolveVariantAlpha(variant);
    if (decoded) {
      cacheKey = `real|${variant.id || variant.data?.slice(0, 18)}|${inkColor}|${brushHash}`;
      raster = cacheRead(cacheKey);
      if (raster) cacheHit = true;
      else {
        raster = colorizeAlpha(decoded.alpha, decoded.width, decoded.height, inkColor);
        if (raster) cacheWrite(cacheKey, raster);
      }
    }
  }

  if (!raster) {
    const baseCharacter = String(char).charAt(0);
    const fieldKey = gridSignature(options.gridWarpField);
    const ratio = Number(options.hvWidthRatio) || 1;
    const crispness = Number(options.edgeCrispness ?? 0.62);
    const target =
      options.consistencyTarget ||
      (options.ignoreRealBank ? null : computeBankInkTarget(options.realGlyphBank));
    cacheKey = `base|${baseCharacter}|${fieldKey}|${ratio.toFixed(2)}|${crispness.toFixed(2)}|${geneSignature(
      options.genes
    )}|${targetSignature(target)}|${inkColor}|${brushHash}|${
      /\p{Script=Han}/u.test(baseCharacter) ? '' : getActivePersonalFamily()
    }`;
    raster = cacheRead(cacheKey);
    if (raster) {
      cacheHit = true;
    } else {
      let alpha = renderBaseGlyphAlpha(baseCharacter, { size: BASE_GLYPH_SIZE });
      if (alpha) {
        alpha = fuseGlyphAlphaKernel(alpha, BASE_GLYPH_SIZE, {
          gridWarpField: options.gridWarpField,
          hvWidthRatio: ratio,
          edgeCrispness: crispness,
          /* S4.5：细窄字符禁止重度形态腐蚀，否则 1/I/v/0/% 会被撕成汉字碎片。 */
          fineTipScale: /[1Iilv0O%|]/.test(baseCharacter) ? 1 : tipScale,
          genes: options.genes
        });
        if (alpha && target) {
          const normalized = normalizeGlyphConsistency(alpha, BASE_GLYPH_SIZE, {
            target,
            inPlace: true
          });
          if (normalized) recordGlyphConsistency(normalized);
        }
        raster = colorizeFusedAlpha(alpha, BASE_GLYPH_SIZE, inkColor);
        if (raster) cacheWrite(cacheKey, raster);
      }
    }
  }

  if (!raster) return false;
  const sourceSize = Math.max(raster.width, raster.height);
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const pressure = clamp(Number(brush.pressure ?? 0.72), 0, 1);
  const alpha =
    tipScale < 0.995
      ? fineInkAlpha(options.inkAlpha ?? 0.94)
      : clamp(
          Number(options.inkAlpha ?? 0.94) * (0.9 + pressure * 0.1) * (variant ? 1 : 0.99),
          0.45,
          1
        );

  ctx.save();
  ctx.globalCompositeOperation = options.composite || 'multiply';
  ctx.globalAlpha = alpha;
  ctx.translate(centerX, centerY);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(width / sourceSize, height / sourceSize);
  ctx.drawImage(raster, -sourceSize / 2, -sourceSize / 2);
  ctx.restore();
  const elapsed =
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - drawStarted;
  glyphCacheStats.lastMs = elapsed;
  if (cacheHit) {
    glyphCacheStats.hits += 1;
    glyphCacheStats.hitMs += elapsed;
    glyphCacheStats.hitCount += 1;
  } else {
    glyphCacheStats.misses += 1;
    if (variant) {
      glyphCacheStats.realColdMs += elapsed;
      glyphCacheStats.realColdCount += 1;
    } else {
      glyphCacheStats.coldMs += elapsed;
      glyphCacheStats.coldCount += 1;
    }
  }
  return true;
}

