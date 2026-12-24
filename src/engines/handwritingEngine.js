/**
 * 写清风 · WBreeze — S2 手写样本分析与 S3 笔迹档案引擎
 * 纯前端像素统计：灰度 → Otsu 二值化 → 连通域 → 投影/矩特征。
 */

import {
  simplifyPath,
  thinBinary,
  traceSkeletonPaths,
  normalizePaths,
  alphaFromImageData,
  computeGridWarpField,
  measureGlyphInkMetrics,
  packGlyphAlpha,
  unpackGlyphAlpha,
  renderBaseGlyphAlpha,
  extractVectorStrokes,
  classifyStrokeDirection
} from './brushEngine.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/* v1.21 高频 36 偏旁家族（324 常用字）：左旁 / 右旁 / 上旁 / 下旁局部比例与重心迁移。 */
const radicalChars = (value) => value.split(' ');
export const RADICAL_MAP = {
  氵: { chars: radicalChars('清 河 湖 海 洋 江 流 洗 深'), position: 'left', label: '三点水' },
  讠: { chars: radicalChars('请 说 语 话 记 讲 论 读 谢'), position: 'left', label: '言字旁' },
  木: { chars: radicalChars('林 松 柏 树 枝 桥 根 楼 样'), position: 'left', label: '木字旁' },
  口: { chars: radicalChars('回 图 国 品 吃 唱 听 吗 员'), position: 'left', label: '口字旁' },
  亻: { chars: radicalChars('你 他 们 住 位 体 作 使 信'), position: 'left', label: '单人旁' },
  扌: { chars: radicalChars('打 找 把 持 拉 提 推 接 换'), position: 'left', label: '提手旁' },
  纟: { chars: radicalChars('红 绿 线 练 结 给 织 细 经'), position: 'left', label: '绞丝旁' },
  钅: { chars: radicalChars('铁 银 钟 错 钢 针 铺 链 锋'), position: 'left', label: '金字旁' },
  女: { chars: radicalChars('好 她 妈 姐 妹 姓 始 婚 娘'), position: 'left', label: '女字旁' },
  火: { chars: radicalChars('灯 烧 热 烟 炒 烤 烦 灿 烂'), position: 'left', label: '火字旁' },
  土: { chars: radicalChars('地 场 城 块 坐 坚 墙 塔 填'), position: 'left', label: '提土旁' },
  王: { chars: radicalChars('玩 球 理 现 环 珍 珠 班 望'), position: 'left', label: '王字旁' },
  石: { chars: radicalChars('硬 破 码 碗 研 碰 磁 磨 础'), position: 'left', label: '石字旁' },
  阝: { chars: radicalChars('阳 阴 陈 院 队 防 附 际 陆'), position: 'left', label: '双耳旁' },
  刂: { chars: radicalChars('到 别 刻 利 前 划 判 刷 剑'), position: 'right', label: '立刀旁' },
  力: { chars: radicalChars('加 动 努 助 势 勇 勤 劝 劣'), position: 'right', label: '力字旁' },
  心: { chars: radicalChars('思 想 念 意 感 愿 情 怎 急'), position: 'bottom', label: '心字底' },
  辶: { chars: radicalChars('远 近 道 遥 过 还 进 送 迎'), position: 'bottom', label: '走之底' },
  宀: { chars: radicalChars('家 安 定 字 宝 室 客 密 寒'), position: 'top', label: '宝盖头' },
  艹: { chars: radicalChars('花 草 茶 落 药 菜 蓝 艺 苦'), position: 'top', label: '草字头' },
  日: { chars: radicalChars('明 晴 时 春 昨 晚 暗 暖 更'), position: 'left', label: '日字旁' },
  月: { chars: radicalChars('朋 服 期 有 胜 脑 脚 脱 望'), position: 'left', label: '月字旁' },
  目: { chars: radicalChars('看 眼 睡 睛 瞧 盯 盲 相 省'), position: 'left', label: '目字旁' },
  禾: { chars: radicalChars('秋 种 科 香 秒 租 程 稳 稻'), position: 'left', label: '禾木旁' },
  忄: { chars: radicalChars('情 快 慢 怕 懂 怀 惊 惯 悔'), position: 'left', label: '竖心旁' },
  礻: { chars: radicalChars('神 社 视 礼 福 祖 祝 祸 祥'), position: 'left', label: '示字旁' },
  衤: { chars: radicalChars('补 初 衬 衫 被 裙 裤 袖 袜'), position: 'left', label: '衣字旁' },
  广: { chars: radicalChars('店 座 度 床 库 庭 康 应 庄'), position: 'top', label: '广字头' },
  厂: { chars: radicalChars('厅 历 厚 原 压 厌 厨 厦 厕'), position: 'top', label: '厂字头' },
  尸: { chars: radicalChars('层 局 居 展 属 尾 尺 尽 屋'), position: 'top', label: '尸字头' },
  户: { chars: radicalChars('房 所 扇 启 肩 扁 雇 扉 屏'), position: 'top', label: '户字头' },
  攵: { chars: radicalChars('收 放 改 政 故 效 教 敢 救'), position: 'right', label: '反文旁' },
  欠: { chars: radicalChars('欢 次 歌 欧 欲 欺 款 歇 欣'), position: 'right', label: '欠字旁' },
  页: { chars: radicalChars('顶 项 顺 须 预 领 颜 题 顾'), position: 'right', label: '页字旁' },
  虫: { chars: radicalChars('虹 虽 虾 蛇 蜂 蜜 蝶 蚁 蜡'), position: 'left', label: '虫字旁' },
  鱼: { chars: radicalChars('鱼 鲜 鲤 鲸 鲨 鳞 鲁 鲍 鳄'), position: 'left', label: '鱼字旁' }
};

const radicalCharIndex = (() => {
  const index = {};
  Object.entries(RADICAL_MAP).forEach(([radical, meta]) => {
    meta.chars.forEach((char) => {
      index[char] = radical;
    });
  });
  return index;
})();

const L_SHAPE_RADICALS = new Set(['辶', '广', '厂', '尸', '户']);

const measureRadicalMetrics = (alpha, width, height, position, radical = '') => {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;
  let mass = 0;
  const columns = new Float64Array(width);
  const rows = new Float64Array(height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alpha[y * width + x] < 48) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      sumX += x;
      sumY += y;
      columns[x] += 1;
      rows[y] += 1;
      mass += 1;
    }
  }
  if (mass < 8 || maxX < minX || maxY < minY) return null;
  const lShape = L_SHAPE_RADICALS.has(radical);
  const vertical = lShape || position === 'top' || position === 'bottom';
  const profile = lShape
    ? rows.map((row, index) => row + (columns[index] || 0) * 0.5)
    : vertical
      ? rows
      : columns;
  const span = vertical ? height : width;
  const lo = Math.max(1, Math.floor(span * 0.28));
  const hi = Math.min(span - 2, Math.ceil(span * 0.72));
  let split = Math.round(span * 0.5);
  let valley = Infinity;
  for (let i = lo; i <= hi; i += 1) {
    const density = profile[i] + profile[i - 1] * 0.5 + profile[i + 1] * 0.5;
    const score = density + Math.abs(i - span * 0.5) * 0.35;
    if (score < valley) {
      valley = score;
      split = i;
    }
  }
  let rMin = vertical ? height : width;
  let rMax = -1;
  let rSum = 0;
  let rSumY = 0;
  let rMass = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alpha[y * width + x] < 48) continue;
      const inRegion = lShape
        ? y >= split || x < split
        : position === 'left'
          ? x < split
          : position === 'right'
            ? x >= split
            : position === 'top'
              ? y < split
              : y >= split;
      if (!inRegion) continue;
      rMin = Math.min(rMin, vertical ? y : x);
      rMax = Math.max(rMax, vertical ? y : x);
      rSum += x;
      rSumY += y;
      rMass += 1;
    }
  }
  if (rMass < 4) return null;
  const globalSpan = Math.max(1, (vertical ? maxY - minY : maxX - minX) + 1);
  const regionSpan = Math.max(1, rMax - rMin + 1);
  const widthRatio = clamp(
    Math.round((((regionSpan / globalSpan) * 0.6 + (rMass / mass) * 0.4)) * 1000) / 1000,
    0.16,
    0.68
  );
  const biasRaw = vertical
    ? (rSumY / rMass - sumY / mass) / height
    : (rSum / rMass - sumX / mass) / width;
  return {
    widthRatio,
    centerBias: clamp(Math.round(biasRaw * 1000) / 1000, -0.28, 0.28)
  };
};

/** v1.21 从真迹字库聚类高频偏旁的局部宽度与重心，供未见字克制迁移。 */
export function extractRadicalProfile(realGlyphBank = {}) {
  const stats = {};
  let samples = 0;
  Object.entries(realGlyphBank || {}).forEach(([char, pool]) => {
    const radical = radicalCharIndex[char];
    if (!radical || !Array.isArray(pool) || !pool.length) return;
    const variant = pool[0];
    const width = Number(variant?.width) || 96;
    const height = Number(variant?.height) || 96;
    const alpha = variant?.data ? unpackGlyphAlpha(variant.data, width, height) : null;
    if (!alpha?.length) return;
    const metrics = measureRadicalMetrics(alpha, width, height, RADICAL_MAP[radical].position, radical);
    if (!metrics) return;
    if (!stats[radical]) stats[radical] = { widthSum: 0, biasSum: 0, count: 0 };
    stats[radical].widthSum += metrics.widthRatio;
    stats[radical].biasSum += metrics.centerBias;
    stats[radical].count += 1;
    samples += 1;
  });
  const radicals = {};
  Object.entries(stats).forEach(([radical, item]) => {
    radicals[radical] = {
      widthRatio: Math.round((item.widthSum / item.count) * 1000) / 1000,
      centerBias: Math.round((item.biasSum / item.count) * 1000) / 1000,
      count: item.count,
      position: RADICAL_MAP[radical].position,
      label: RADICAL_MAP[radical].label
    };
  });
  return {
    algorithm: 'v1.21-radical-36',
    totalRadicals: Object.keys(radicals).length,
    samples,
    radicals,
    charRadicals: radicalCharIndex
  };
}

export const GRANULARITY_LEVELS = [
  { id: 'stroke', label: '细节单笔画', short: '单笔画', unlockAt: 0.12, target: 3500 },
  { id: 'component', label: '部分连笔部件', short: '连笔部件', unlockAt: 0.3, target: 3500 },
  { id: 'character', label: '整字 PCA 流形', short: '整字流形', unlockAt: 0.5, target: 3500 },
  { id: 'block', label: '高频字块', short: '高频字块', unlockAt: 0.72, target: 1800 }
];

export const VARIANT_TIERS = {
  compact: { id: 'compact', label: '紧凑', variants: [8, 4, 1, 1] },
  balanced: { id: 'balanced', label: '均衡', variants: [12, 5, 2, 1] },
  authentic: { id: 'authentic', label: '极致真迹', variants: [16, 6, 2, 1] }
};

const BANDS = [
  { id: 'l1-top', label: '一级高频前 500', count: 500, range: '8–16 变体' },
  { id: 'l1-rest', label: '一级次常用', count: 3000, range: '4–6 变体' },
  { id: 'l2', label: '二级常用', count: 3000, range: '1–2 变体' },
  { id: 'l3', label: '三级生僻', count: 1605, range: '1 变体' }
];

export function getTierForPages(pageCount) {
  const count = Math.max(0, Number(pageCount) || 0);
  if (count <= 6) return { id: 'few', label: '少样本', range: '3–6 页', pageCount: count };
  if (count <= 15) return { id: 'medium', label: '中样本', range: '7–15 页', pageCount: count };
  return { id: 'many', label: '多样本', range: '16 页+', pageCount: count };
}

export function otsuThreshold(gray) {
  if (!gray || !gray.length) return 128;
  const histogram = new Uint32Array(256);
  for (let i = 0; i < gray.length; i += 1) histogram[gray[i]] += 1;

  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * histogram[i];

  let sumBackground = 0;
  let weightBackground = 0;
  let maxVariance = -1;
  let threshold = 128;

  for (let i = 0; i < 256; i += 1) {
    weightBackground += histogram[i];
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;

    sumBackground += i * histogram[i];
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance =
      weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;
    if (variance > maxVariance) {
      maxVariance = variance;
      threshold = i;
    }
  }
  return threshold;
}

function toGray(imageData) {
  const { data, width, height } = imageData;
  const gray = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < gray.length; i += 1, j += 4) {
    gray[i] = Math.round(data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114);
  }
  return gray;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * 连通域标记与单字几何/墨量统计。
 */
export function extractGlyphComponents(imageData, options = {}) {
  const width = imageData.width;
  const height = imageData.height;
  const gray = toGray(imageData);
  const threshold = options.threshold ?? Math.round(otsuThreshold(gray) * 1.02);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = gray[i] < threshold ? 1 : 0;

  const minArea = Math.max(10, Math.round(width * height * 0.000045));
  const maxWidth = width * 0.36;
  const maxHeight = height * 0.36;
  const labels = new Int32Array(width * height).fill(-1);
  const stack = new Int32Array(width * height);
  const components = [];
  let nextLabel = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const start = y * width + x;
      if (!mask[start] || labels[start] !== -1) continue;

      let top = 0;
      stack[top] = start;
      top += 1;
      labels[start] = nextLabel;
      let area = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumX = 0;
      let sumY = 0;

      while (top > 0) {
        top -= 1;
        const index = stack[top];
        const px = index % width;
        const py = (index - px) / width;
        area += 1;
        sumX += px;
        sumY += py;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (!dx && !dy) continue;
            const nx = px + dx;
            const ny = py + dy;
            if (nx <= 0 || ny <= 0 || nx >= width - 1 || ny >= height - 1) continue;
            const neighbor = ny * width + nx;
            if (!mask[neighbor] || labels[neighbor] !== -1) continue;
            labels[neighbor] = nextLabel;
            stack[top] = neighbor;
            top += 1;
          }
        }
      }

      const boxWidth = maxX - minX + 1;
      const boxHeight = maxY - minY + 1;
      const valid =
        area >= minArea &&
        boxWidth >= 8 &&
        boxHeight >= 10 &&
        boxWidth <= maxWidth &&
        boxHeight <= maxHeight &&
        boxWidth / boxHeight >= 0.15 &&
        boxWidth / boxHeight <= 6;

      if (valid) {
        components.push({
          label: nextLabel,
          area,
          x: minX,
          y: minY,
          width: boxWidth,
          height: boxHeight,
          centroidX: sumX / area,
          centroidY: sumY / area
        });
      }
      nextLabel += 1;
    }
  }

  components.sort((a, b) => b.area - a.area);
  return { gray, mask, threshold, components, width, height };
}

/**
 * 弱灰度透字抑制：局部背景对比不足的浅灰像素回填纸色，深色前景墨迹完整保留。
 */
export function suppressBleedThrough(imageData, options = {}) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return imageData;
  const width = imageData.width;
  const height = imageData.height;
  const source = imageData.data;
  const gray = toGray(imageData);
  const output = new Uint8ClampedArray(source);
  const radius = Math.max(6, Math.round(options.radius ?? 16));
  const strongLimit = clamp(Number(options.strongLimit) || 122, 60, 190);
  const weakContrast = clamp(Number(options.weakContrast) || 92, 30, 150);
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  const histogram = new Uint32Array(256);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = gray[y * width + x];
      histogram[value] += 1;
      integral[(y + 1) * stride + x + 1] =
        value +
        integral[y * stride + x + 1] +
        integral[(y + 1) * stride + x] -
        integral[y * stride + x];
    }
  }

  const target = Math.floor(width * height * 0.85);
  let cumulative = 0;
  let globalBackground = 245;
  for (let value = 0; value < 256; value += 1) {
    cumulative += histogram[value];
    if (cumulative >= target) {
      globalBackground = value;
      break;
    }
  }

  let suppressed = 0;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const value = gray[index];
      if (value <= strongLimit) continue;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[(y1 + 1) * stride + x1 + 1] -
        integral[y0 * stride + x1 + 1] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];
      const background = Math.max(globalBackground, sum / area);
      const contrast = background - value;
      if (contrast > 2 && contrast < weakContrast) {
        const offset = index * 4;
        const paper = clamp(background + 6, 0, 255);
        output[offset] = paper;
        output[offset + 1] = paper;
        output[offset + 2] = paper;
        output[offset + 3] = source[offset + 3];
        suppressed += 1;
      }
    }
  }

  return {
    data: output,
    width,
    height,
    suppressed,
    ratio: Math.round((suppressed / (width * height)) * 10000) / 10000
  };
}

/** 4% 暗边缘安全内缩：将四周边缘污染区回填为纸色。 */
export function insetDarkBorders(imageData, ratio = 0.04) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return imageData;
  const width = imageData.width;
  const height = imageData.height;
  const margin = Math.max(1, Math.round(Math.min(width, height) * clamp(ratio, 0.01, 0.12)));
  const output = new Uint8ClampedArray(imageData.data);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= margin && y >= margin && x < width - margin && y < height - margin) continue;
      const offset = (y * width + x) * 4;
      output[offset] = 250;
      output[offset + 1] = 248;
      output[offset + 2] = 243;
      output[offset + 3] = 255;
    }
  }
  return { data: output, width, height, margin };
}

/**
 * 按从上到下、从左到右的真实阅读顺序排列切字。
 */
export function sortComponentsReadingOrder(components) {
  const list = Array.isArray(components) ? [...components] : [];
  if (list.length < 2) return list;
  const heights = list.map((item) => item.height).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 24;
  const rows = [];
  [...list]
    .sort((a, b) => a.centroidY - b.centroidY || a.centroidX - b.centroidX)
    .forEach((component) => {
      const row = rows[rows.length - 1];
      const threshold = Math.max(8, medianHeight * 0.55);
      if (!row || Math.abs(component.centroidY - row.centerY) > threshold) {
        rows.push({ centerY: component.centroidY, items: [component] });
      } else {
        row.items.push(component);
        row.centerY =
          row.items.reduce((sum, item) => sum + item.centroidY, 0) / row.items.length;
      }
    });
  return rows.flatMap((row) => row.items.sort((a, b) => a.centroidX - b.centroidX));
}

/**
 * 同行偏旁合并：修复左右结构汉字被连通域切成两块的问题。
 */
export function mergeAdjacentRadicals(boxes, medianHeight) {
  const list = sortComponentsReadingOrder(boxes);
  const rowHeight = Math.max(8, Number(medianHeight) || 32);
  const rows = [];
  list.forEach((box) => {
    const row = rows[rows.length - 1];
    if (!row || Math.abs(box.centroidY - row.centerY) > rowHeight * 0.6) {
      rows.push({ centerY: box.centroidY, items: [box] });
    } else {
      row.items.push(box);
      row.centerY = row.items.reduce((sum, item) => sum + item.centroidY, 0) / row.items.length;
    }
  });

  const merged = [];
  rows.forEach((row) => {
    const items = row.items.sort((a, b) => a.x - b.x);
    let current = null;
    items.forEach((box) => {
      if (!current) {
        current = { ...box };
        return;
      }
      const gap = box.x - (current.x + current.width);
      const verticalOverlap =
        Math.min(current.y + current.height, box.y + box.height) - Math.max(current.y, box.y);
      const overlapRatio = verticalOverlap / Math.max(1, Math.min(current.height, box.height));
      const mergedWidth = Math.max(current.x + current.width, box.x + box.width) - current.x;
      const mergedHeight =
        Math.max(current.y + current.height, box.y + box.height) - Math.min(current.y, box.y);
      const aspect = mergedWidth / Math.max(1, mergedHeight);
      const radicalSized =
        Math.max(current.width, box.width) < rowHeight * 0.98 &&
        Math.min(current.width, box.width) < rowHeight * 0.72;
      const shouldMerge =
        gap < rowHeight * 0.34 &&
        gap > -rowHeight * 0.12 &&
        overlapRatio > 0.48 &&
        aspect >= 0.55 &&
        aspect <= 1.38 &&
        radicalSized;
      if (!shouldMerge) {
        merged.push(current);
        current = { ...box };
        return;
      }
      const area = (current.area || 1) + (box.area || 1);
      current = {
        ...current,
        x: Math.min(current.x, box.x),
        y: Math.min(current.y, box.y),
        width: mergedWidth,
        height: mergedHeight,
        area,
        centroidX:
          ((current.centroidX || 0) * (current.area || 1) + (box.centroidX || 0) * (box.area || 1)) /
          area,
        centroidY:
          ((current.centroidY || 0) * (current.area || 1) + (box.centroidY || 0) * (box.area || 1)) /
          area,
        mergedRadicals: (current.mergedRadicals || 1) + (box.mergedRadicals || 1)
      };
    });
    if (current) merged.push(current);
  });
  return sortComponentsReadingOrder(merged);
}

const smoothSliceAlpha = (alpha, size, passes = 2) => {
  let current = new Uint8ClampedArray(alpha);
  for (let pass = 0; pass < passes; pass += 1) {
    const next = new Uint8ClampedArray(current.length);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = Math.min(size - 1, Math.max(0, x + dx));
            const ny = Math.min(size - 1, Math.max(0, y + dy));
            const weight = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            sum += current[ny * size + nx] * weight;
          }
        }
        next[y * size + x] = sum / 16;
      }
    }
    current = next;
  }
  return current;
};

const normalizeSliceAlpha = (alpha, size, paddingRatio = 0.075) => {
  let minX = size;
  let minY = size;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (alpha[y * size + x] <= 10) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX || maxY < minY) return alpha;
  const padding = Math.round(size * paddingRatio);
  const target = size - padding * 2;
  const span = Math.max(maxX - minX + 1, maxY - minY + 1);
  const scale = target / span;
  const offsetX = (size - (maxX - minX + 1) * scale) / 2;
  const offsetY = (size - (maxY - minY + 1) * scale) / 2;
  const output = new Uint8ClampedArray(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sx = (x - offsetX) / scale + minX;
      const sy = (y - offsetY) / scale + minY;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < minX || y0 < minY || x0 > maxX || y0 > maxY) continue;
      const x1 = Math.min(maxX, x0 + 1);
      const y1 = Math.min(maxY, y0 + 1);
      const tx = sx - x0;
      const ty = sy - y0;
      output[y * size + x] =
        alpha[y0 * size + x0] * (1 - tx) * (1 - ty) +
        alpha[y0 * size + x1] * tx * (1 - ty) +
        alpha[y1 * size + x0] * (1 - tx) * ty +
        alpha[y1 * size + x1] * tx * ty;
    }
  }
  return output;
};

const alphaInkBox = (alpha, size) => {
  let minX = size;
  let minY = size;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (alpha[y * size + x] <= 12) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX || maxY < minY) return { left: 0.06, right: 0.94, top: 0.06, bottom: 0.94 };
  return {
    left: Math.round((minX / size) * 1000) / 1000,
    right: Math.round(((maxX + 1) / size) * 1000) / 1000,
    top: Math.round((minY / size) * 1000) / 1000,
    bottom: Math.round(((maxY + 1) / size) * 1000) / 1000
  };
};

const labelComponents = (binary, width, height) => {
  const labels = new Int32Array(width * height);
  const parts = [];
  let current = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!binary[index] || labels[index]) continue;
      current += 1;
      const stack = [[x, y]];
      labels[index] = current;
      let area = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumX = 0;
      let sumY = 0;
      while (stack.length) {
        const [cx, cy] = stack.pop();
        area += 1;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (!dx && !dy) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const next = ny * width + nx;
            if (!binary[next] || labels[next]) continue;
            labels[next] = current;
            stack.push([nx, ny]);
          }
        }
      }
      parts.push({
        label: current,
        area,
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
        centroidX: sumX / area,
        centroidY: sumY / area
      });
    }
  }
  return { labels, parts };
};

/**
 * 连通域掩码隔离：只保留质心落在汉字包围盒内的连通域，屏蔽邻字探入的墨迹。
 */
export function isolateGlyphComponents(extracted, component, options = {}) {
  const pad = Math.max(1, Math.round(options.pad ?? 3));
  const left = Math.max(0, Math.floor(component.x) - pad);
  const top = Math.max(0, Math.floor(component.y) - pad);
  const right = Math.min(extracted.width, Math.ceil(component.x + component.width) + pad);
  const bottom = Math.min(extracted.height, Math.ceil(component.y + component.height) + pad);
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);
  const binary = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sx = left + x;
      const sy = top + y;
      binary[y * width + x] = extracted.mask[sy * extracted.width + sx] ? 1 : 0;
    }
  }
  const { labels, parts } = labelComponents(binary, width, height);
  const boxLeft = component.x;
  const boxTop = component.y;
  const boxRight = component.x + component.width;
  const boxBottom = component.y + component.height;
  const total = parts.reduce((sum, part) => sum + part.area, 0);
  const minArea = Math.max(2, total * 0.008);
  const keep = new Set();
  parts.forEach((part) => {
    const cx = left + part.centroidX;
    const cy = top + part.centroidY;
    const inside =
      cx >= boxLeft - 0.5 && cx <= boxRight + 0.5 && cy >= boxTop - 0.5 && cy <= boxBottom + 0.5;
    const touchesEdge =
      part.x <= 1 || part.y <= 1 || part.x + part.width >= width - 1 || part.y + part.height >= height - 1;
    const fullyInside =
      part.x >= boxLeft - left - 1 &&
      part.y >= boxTop - top - 1 &&
      part.x + part.width <= boxRight - left + 1 &&
      part.y + part.height <= boxBottom - top + 1;
    if (inside && (fullyInside || (!touchesEdge && part.area >= minArea))) keep.add(part.label);
  });
  if (!keep.size) parts.forEach((part) => keep.add(part.label));

  const isolated = new Uint8Array(width * height);
  for (let i = 0; i < binary.length; i += 1) {
    if (binary[i] && keep.has(labels[i])) isolated[i] = 1;
  }
  return { left, top, width, height, mask: isolated, parts: parts.filter((part) => keep.has(part.label)) };
}

/**
 * 边缘外来残笔剪除：清除贴边且面积占比过小的孤立碎片。
 */
export function pruneBorderFragments(alpha, size, options = {}) {
  const source = alpha instanceof Uint8ClampedArray ? alpha : Uint8ClampedArray.from(alpha || []);
  if (source.length !== size * size) return { alpha: source, removed: 0 };
  const threshold = options.threshold ?? 18;
  const border = Math.max(1, Math.round(options.border ?? 2));
  const maxRatio = Number(options.maxRatio ?? 0.06);
  const binary = new Uint8Array(size * size);
  for (let i = 0; i < source.length; i += 1) binary[i] = source[i] > threshold ? 1 : 0;
  const { labels, parts } = labelComponents(binary, size, size);
  const total = parts.reduce((sum, part) => sum + part.area, 0);
  const output = new Uint8ClampedArray(source);
  let removed = 0;
  parts.forEach((part) => {
    const touches =
      part.x <= border ||
      part.y <= border ||
      part.x + part.width >= size - border ||
      part.y + part.height >= size - border;
    if (!touches) return;
    if (part.area / Math.max(1, total) >= maxRatio) return;
    removed += 1;
    for (let y = part.y; y < part.y + part.height; y += 1) {
      for (let x = part.x; x < part.x + part.width; x += 1) {
        const index = y * size + x;
        if (labels[index] === part.label) output[index] = 0;
      }
    }
  });
  return { alpha: output, removed };
}

const makeHighResSlice = (component, extracted, size, index) => {
  const padding = Math.max(4, Math.round(size * 0.06));
  const target = size - padding * 2;
  const scale = Math.min(
    target / Math.max(1, component.width),
    target / Math.max(1, component.height)
  );
  const drawWidth = Math.max(1, component.width * scale);
  const drawHeight = Math.max(1, component.height * scale);
  const offsetX = (size - drawWidth) / 2;
  const offsetY = (size - drawHeight) / 2;
  const raw = new Uint8ClampedArray(size * size);
  const isolated = isolateGlyphComponents(extracted, component);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const localX = (x - offsetX) / scale;
      const localY = (y - offsetY) / scale;
      if (localX < -0.5 || localY < -0.5 || localX > component.width || localY > component.height) {
        continue;
      }
      const sx = component.x + Math.min(component.width - 1, Math.max(0, localX));
      const sy = component.y + Math.min(component.height - 1, Math.max(0, localY));
      const mx = Math.round(sx) - isolated.left;
      const my = Math.round(sy) - isolated.top;
      if (mx < 0 || my < 0 || mx >= isolated.width || my >= isolated.height) continue;
      if (!isolated.mask[my * isolated.width + mx]) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(extracted.width - 1, x0 + 1);
      const y1 = Math.min(extracted.height - 1, y0 + 1);
      const tx = sx - x0;
      const ty = sy - y0;
      const gray =
        extracted.gray[y0 * extracted.width + x0] * (1 - tx) * (1 - ty) +
        extracted.gray[y0 * extracted.width + x1] * tx * (1 - ty) +
        extracted.gray[y1 * extracted.width + x0] * (1 - tx) * ty +
        extracted.gray[y1 * extracted.width + x1] * tx * ty;
      raw[y * size + x] = clamp(Math.round((248 - gray) * 2.45), 0, 255);
    }
  }

  const smoothed = normalizeSliceAlpha(smoothSliceAlpha(raw, size, 2), size);
  const pruned = pruneBorderFragments(smoothed, size);
  const alpha = pruned.alpha;
  const data = new Uint8ClampedArray(size * size * 4);
  let ink = 0;
  for (let i = 0; i < alpha.length; i += 1) {
    const offset = i * 4;
    const shade = 154 - Math.round(alpha[i] * 0.44);
    data[offset] = shade;
    data[offset + 1] = shade;
    data[offset + 2] = shade;
    data[offset + 3] = alpha[i];
    if (alpha[i] > 40) ink += 1;
  }

  return {
    id: `slice-${index + 1}`,
    width: size,
    height: size,
    data,
    alpha,
    sourceX: component.x,
    sourceY: component.y,
    sourceWidth: component.width,
    sourceHeight: component.height,
    inkRatio: Math.round((ink / alpha.length) * 1000) / 1000,
    inkBox: alphaInkBox(alpha, size),
    prunedFragments: pruned.removed,
    isolatedComponents: isolated.parts.length
  };
};

/**
 * 从真实样本中提取高清单字切片（96×96 抗锯齿灰度墨量图）。
 */
export function extractGlyphSlices(imageData, options = {}) {
  if (!imageData || !imageData.data) return [];
  const prepared = suppressBleedThrough(imageData, options);
  const bordered = insetDarkBorders(prepared, options.borderRatio ?? 0.04);
  const extracted = extractGlyphComponents(bordered, options);
  if (!extracted.components.length) return [];

  const limit = clamp(Math.round(options.limit ?? 12), 1, 360);
  const rawComponents = extracted.components;
  const rawHeights = rawComponents.map((component) => component.height).sort((a, b) => a - b);
  const rawMedian = rawHeights[Math.floor(rawHeights.length / 2)] || 32;
  const mergedComponents = mergeAdjacentRadicals(rawComponents, rawMedian);
  const heights = mergedComponents.map((component) => component.height).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 32;
  const candidates = mergedComponents.filter(
    (component) =>
      component.height >= medianHeight * 0.55 &&
      component.height <= medianHeight * 1.65 &&
      component.width >= 8 &&
      component.width <= medianHeight * 2.2
  );
  const ordered = sortComponentsReadingOrder(candidates.length ? candidates : mergedComponents);
  const pool = ordered.slice(0, limit);
  const size = clamp(Math.round(options.size ?? 96), 64, 128);
  const slices = pool.map((component, index) => makeHighResSlice(component, extracted, size, index));
  slices.rawComponentCount = rawComponents.length;
  slices.mergedComponentCount = mergedComponents.length;
  slices.validComponentCount = pool.length;
  slices.prunedFragments = slices.reduce((sum, slice) => sum + (slice.prunedFragments || 0), 0);
  return slices;
}

/**
 * 已知字形网格时直接按格子切片，避免连笔/漏检导致文本对齐错位。
 */
export function extractGlyphSlicesFromBoxes(imageData, boxes, options = {}) {
  if (!imageData || !imageData.data || !Array.isArray(boxes) || !boxes.length) return [];
  const extracted = extractGlyphComponents(imageData, options);
  const size = clamp(Math.round(options.size ?? 96), 64, 128);
  const limit = clamp(Math.round(options.limit ?? boxes.length), 1, 360);
  const slices = boxes.slice(0, limit).map((box, index) => {
    const component = {
      label: index,
      area: Math.max(1, box.width * box.height),
      x: clamp(Math.round(box.x), 0, extracted.width - 2),
      y: clamp(Math.round(box.y), 0, extracted.height - 2),
      width: clamp(Math.round(box.width), 4, extracted.width),
      height: clamp(Math.round(box.height), 4, extracted.height),
      centroidX: box.x + box.width / 2,
      centroidY: box.y + box.height / 2
    };
    return {
      ...makeHighResSlice(component, extracted, size, index),
      char: box.char || ''
    };
  });
  slices.rawComponentCount = extracted.components.length;
  slices.mergedComponentCount = boxes.length;
  slices.validComponentCount = slices.length;
  return slices;
}

/** 过滤空白；默认只保留汉字、字母与数字，可选保留常用标点。 */
export function normalizeLearningText(text, options = {}) {
  const allowPunctuation = options.includePunctuation === true;
  const pattern = allowPunctuation
    ? /[\p{Script=Han}A-Za-z0-9，。！？；：、“”‘’（）《》【】,.!?;:'"()\-①-⑳]/u
    : /[\p{Script=Han}A-Za-z0-9]/u;
  return Array.from(String(text ?? '')).filter((char) => pattern.test(char));
}

/**
 * 文本顺序对齐：切片按阅读顺序与去标点后的文字逐字绑定。
 */
export function alignSlicesToText(slices, text, options = {}) {
  const chars = normalizeLearningText(text, options);
  const manualPattern = options.includePunctuation
    ? /[^\s]/u
    : /[\p{Script=Han}A-Za-z0-9]/u;
  let cursor = 0;
  const bindings = [];
  const unmatchedSlices = [];
  (Array.isArray(slices) ? slices : []).forEach((slice, index) => {
    const manual = slice?.char && manualPattern.test(slice.char)
      ? Array.from(slice.char)[0]
      : '';
    if (manual) {
      bindings.push({ index, slice, char: manual, manual: true });
      if (chars[cursor] === manual) cursor += 1;
      return;
    }
    const char = chars[cursor];
    if (!char) {
      unmatchedSlices.push(slice);
      return;
    }
    bindings.push({ index, slice, char, manual: false });
    cursor += 1;
  });
  return {
    chars,
    bindings,
    unmatchedSlices,
    matched: bindings.length,
    total: chars.length,
    remaining: chars.slice(cursor)
  };
}

const sliceInkRatio = (slice) => {
  if (Number.isFinite(Number(slice?.inkRatio)) && Number(slice.inkRatio) > 0) {
    return Number(slice.inkRatio);
  }
  const alpha = slice?.alpha;
  if (!alpha || !alpha.length) return 0;
  let ink = 0;
  for (let i = 0; i < alpha.length; i += 1) if (alpha[i] > 40) ink += 1;
  return ink / alpha.length;
};

/** 切片按纵向坐标聚类为物理行，供分行独立对齐使用。 */
export function clusterSlicesByLine(slices) {
  const list = (Array.isArray(slices) ? slices : []).map((slice, index) => ({
    slice,
    index,
    x: Number(slice?.sourceX ?? slice?.x) || 0,
    y: Number(slice?.sourceY ?? slice?.y)
  }));
  const positioned = list.filter((item) => Number.isFinite(item.y));
  if (positioned.length < 2) {
    return [list.map((item) => item.slice)];
  }
  const heights = positioned
    .map((item) => Number(item.slice?.sourceHeight ?? item.slice?.height) || 24)
    .sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 24;
  const tolerance = Math.max(8, medianHeight * 0.55);
  const rows = [];
  positioned
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .forEach((item) => {
      const row = rows[rows.length - 1];
      if (!row || Math.abs(item.y - row.centerY) > tolerance) {
        rows.push({ centerY: item.y, items: [item] });
      } else {
        row.items.push(item);
        row.centerY = row.items.reduce((sum, entry) => sum + entry.y, 0) / row.items.length;
      }
    });
  return rows.map((row) =>
    row.items.sort((a, b) => a.x - b.x).map((item) => item.slice)
  );
}

/**
 * 按行独立对齐：第 r 行切片只与第 r 行原文逐字绑定，单行多切/漏切不会牵连整页。
 */
export function alignSlicesByLine(slices, text, options = {}) {
  const list = Array.isArray(slices) ? slices : [];
  const includePunctuation = options.includePunctuation === true;
  const manualPattern = includePunctuation
    ? /[^\s]/u
    : /[\p{Script=Han}A-Za-z0-9]/u;
  const originalLines = String(text ?? '')
    .split('\n')
    .map((line) => normalizeLearningText(line, { includePunctuation }));
  const sliceRows = clusterSlicesByLine(list);
  /* 用户未提供换行时，按物理行容量回填字符，避免第 2 行起整行漏学。 */
  if (originalLines.length === 1 && sliceRows.length > 1 && originalLines[0].length) {
    const flat = originalLines[0];
    const totalSlices = sliceRows.reduce((sum, row) => sum + row.length, 0) || 1;
    let cursor = 0;
    const redistributed = sliceRows.map((row, index) => {
      if (index === sliceRows.length - 1) return flat.slice(cursor);
      const take = Math.max(
        0,
        Math.min(flat.length - cursor, Math.round((flat.length * row.length) / totalSlices))
      );
      const chunk = flat.slice(cursor, cursor + take);
      cursor += take;
      return chunk;
    });
    originalLines.splice(0, 1, ...redistributed);
  }
  const bindings = [];
  const unmatchedSlices = [];
  const lines = [];
  let matchedChars = 0;
  let capacity = 0;

  sliceRows.forEach((rowSlices, rowIndex) => {
    const chars = originalLines[rowIndex] || [];
    let cursor = 0;
    const rowBindings = [];
    rowSlices.forEach((slice) => {
      const manual =
        slice?.char && manualPattern.test(slice.char) ? Array.from(slice.char)[0] : '';
      if (manual) {
        rowBindings.push({ slice, char: manual, manual: true, lineIndex: rowIndex });
        return;
      }
      const char = chars[cursor];
      if (!char) {
        unmatchedSlices.push(slice);
        return;
      }
      rowBindings.push({ slice, char, manual: false, lineIndex: rowIndex });
      cursor += 1;
    });
    bindings.push(...rowBindings);
    matchedChars += rowBindings.length;
    capacity += Math.max(rowSlices.length, chars.length);
    const sliceCount = rowSlices.length;
    const charCount = chars.length;
    const lineRate = Math.max(sliceCount, charCount)
      ? Math.round(
          (Math.min(sliceCount, charCount) / Math.max(sliceCount, charCount)) * 1000
        ) / 10
      : 100;
    lines.push({
      lineIndex: rowIndex + 1,
      sliceCount,
      charCount,
      matched: rowBindings.length,
      diff: sliceCount - charCount,
      alignmentRate: lineRate,
      status: sliceCount === charCount ? '精准对齐' : '待复核行',
      sliceChars: rowBindings.map((item) => item.char).join(''),
      text: chars.join('')
    });
  });

  const completeness = capacity
    ? Math.round((Math.min(matchedChars, capacity) / capacity) * 1000) / 10
    : 0;
  const reviewLines = lines
    .filter((line) => line.status !== '精准对齐')
    .map((line) => line.lineIndex);

  return {
    lines,
    bindings,
    unmatchedSlices,
    matched: bindings.length,
    total: originalLines.reduce((sum, line) => sum + line.length, 0),
    completeness,
    reviewLines,
    remaining: Math.max(0, originalLines.length - sliceRows.length)
  };
}

const QUALITY_GATE = {
  minInk: 0.014,
  reviewInk: 0.035,
  maxInk: 0.68,
  edgeAlpha: 40,
  edgeMargin: 2
};

/**
 * 入库质量门控：墨量有效占比、边缘截断与孤立噪点自动检测。
 */
export function evaluateSliceQuality(slices, options = {}) {
  const minInk = Number(options.minInk) || QUALITY_GATE.minInk;
  const reviewInk = Number(options.reviewInk) || QUALITY_GATE.reviewInk;
  const maxInk = Number(options.maxInk) || QUALITY_GATE.maxInk;
  const counts = { high: 0, review: 0, noise: 0 };
  const entries = (Array.isArray(slices) ? slices : []).map((slice) => {
    const width = Number(slice?.width) || 96;
    const height = Number(slice?.height) || 96;
    const alpha = slice?.alpha;
    const inkRatio = sliceInkRatio(slice);
    const sourceWidth = Number(slice?.sourceWidth ?? width);
    const sourceHeight = Number(slice?.sourceHeight ?? height);
    let edgeInk = 0;
    if (alpha && alpha.length === width * height) {
      const margin = QUALITY_GATE.edgeMargin;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const onEdge = x < margin || y < margin || x >= width - margin || y >= height - margin;
          if (onEdge && alpha[y * width + x] > QUALITY_GATE.edgeAlpha) edgeInk += 1;
        }
      }
    }
    const reasons = [];
    let status = 'high';
    if (!alpha || inkRatio < minInk || sourceWidth < 6 || sourceHeight < 6) {
      status = 'noise';
      reasons.push('墨量过稀 / 孤立噪点');
    } else if (inkRatio > maxInk) {
      status = 'review';
      reasons.push('墨量过满');
    } else if (edgeInk > Math.max(3, Math.round(width * 0.02))) {
      status = 'review';
      reasons.push('边缘截断');
    } else if (inkRatio < reviewInk) {
      status = 'review';
      reasons.push('墨量偏稀');
    }
    counts[status] += 1;
    return {
      id: slice?.id,
      status,
      inkRatio: Math.round(inkRatio * 1000) / 1000,
      edgeInk,
      reasons
    };
  });
  return {
    total: entries.length,
    high: counts.high,
    review: counts.review,
    noise: counts.noise,
    entries,
    label: '高质入库 / 待复核 / 已拦截杂点'
  };
}

/**
 * 双模式真迹标字学习：文本顺序绑定 + 同字多变体池 + 九宫格结构变形场。
 */
const round4 = (value) => Math.round((Number(value) || 0) * 10000) / 10000;

const analyzeVectorStroke = (stroke) => {
  const points = Array.isArray(stroke?.points) ? stroke.points : [];
  if (points.length < 2) return null;
  const widths = points.map((point) => Number(point.w) || 0);
  const averageWidth = widths.reduce((sum, value) => sum + value, 0) / widths.length || 0.02;
  const head = widths.slice(0, 2);
  const tail = widths.slice(-3);
  const startWidth = head.reduce((sum, value) => sum + value, 0) / Math.max(1, head.length);
  const endWidth = tail.reduce((sum, value) => sum + value, 0) / Math.max(1, tail.length);
  /* 笔身参考：中段 50% 的宽度中位数与全笔最小宽度。
     旧口径用 1 - 笔尾/全笔均值，真人笔尾通常只比笔身细 8%–15%，结果恒落在
     clamp 下界 0.2，四人无从区分（S2 实测极差仅 0.017）。
     新口径改为"笔尾把可用收细空间用掉了多少"：以中段为基准、以全笔最小宽度为终点，
     再线性映射到 [0.20, 0.90]，使真实差异能撑开在有效动态区间内。 */
  const bodyStart = Math.max(0, Math.floor(widths.length * 0.25));
  const bodyEnd = Math.min(widths.length, Math.ceil(widths.length * 0.75));
  const body = widths.slice(bodyStart, Math.max(bodyStart + 1, bodyEnd));
  const sortedBody = [...body].sort((a, b) => a - b);
  const bodyMedian = sortedBody[Math.floor(sortedBody.length / 2)] || averageWidth;
  const bodyMin = Math.min(...widths);
  const availableThinning = Math.max(1e-4, bodyMedian - bodyMin);
  const usedThinning = clamp((bodyMedian - endWidth) / availableThinning, 0, 1);
  const first = points[0];
  const last = points[points.length - 1];
  const middle = points[Math.floor(points.length / 2)];
  const chordX = (first.x + last.x) / 2;
  const chordY = (first.y + last.y) / 2;
  const length = Math.hypot(last.x - first.x, last.y - first.y) || 1;
  return {
    entryPress: clamp(startWidth / Math.max(1e-4, averageWidth), 0.85, 1.35),
    exitTaper: clamp(0.2 + 0.7 * usedThinning, 0.2, 0.9),
    archBias: clamp(((chordY - middle.y) / length) * 2, -0.08, 0.08),
    verticalTapering: clamp((startWidth - endWidth) / Math.max(1e-4, startWidth), 0, 1),
    centerX: chordX
  };
};

const PROFILE_FALLBACK = {
  horizontal: { archBias: 0.03, entryPress: 1, exitTaper: 0.5, verticalTapering: 0.5 },
  vertical: { archBias: 0, entryPress: 1, exitTaper: 0.52, verticalTapering: 0.55 },
  leftFalling: { archBias: 0, entryPress: 1, exitTaper: 0.62, verticalTapering: 0.5 },
  rightFalling: { archBias: 0, entryPress: 1, exitTaper: 0.58, verticalTapering: 0.5 }
};

/**
 * v1.21 四向个人笔锋签名：从真迹矢量笔画按主方向归类统计 archBias /
 * entryPress / exitTaper / verticalTapering，供未见字实时注入。
 */
export function extractStrokeStyleProfile(slices, options = {}) {
  const buckets = { horizontal: [], vertical: [], leftFalling: [], rightFalling: [] };
  const list = (Array.isArray(slices) ? slices : []).slice(
    0,
    Math.max(1, Math.round(options.maxSlices ?? 36))
  );
  let samples = 0;
  list.forEach((slice) => {
    const alpha = slice?.alpha || (slice?.data ? alphaFromImageData(slice) : null);
    if (!alpha || !alpha.length) return;
    const width = Number(slice.width) || 96;
    const height = Number(slice.height) || 96;
    const vector = extractVectorStrokes(alpha, width, height, { threshold: options.threshold ?? 20 });
    (vector.strokes || []).forEach((stroke) => {
      const metrics = analyzeVectorStroke(stroke);
      if (!metrics) return;
      const direction = classifyStrokeDirection(stroke);
      const bucket = buckets[direction] ? direction : 'rightFalling';
      buckets[bucket].push(metrics);
      samples += 1;
    });
  });

  const summarize = (name) => {
    const items = buckets[name];
    const fallback = PROFILE_FALLBACK[name];
    if (!items.length) return { count: 0, ...fallback };
    const mean = (key) => items.reduce((sum, item) => sum + item[key], 0) / items.length;
    return {
      count: items.length,
      archBias: round4(clamp(mean('archBias'), -0.08, 0.08)),
      entryPress: round4(clamp(mean('entryPress'), 0.85, 1.35)),
      exitTaper: round4(clamp(mean('exitTaper'), 0.2, 0.9)),
      verticalTapering: round4(clamp(mean('verticalTapering'), 0, 1))
    };
  };

  const groups = {
    horizontal: summarize('horizontal'),
    vertical: summarize('vertical'),
    leftFalling: summarize('leftFalling'),
    rightFalling: summarize('rightFalling')
  };
  return {
    algorithm: 'v1.21-four-direction',
    samples,
    ...groups,
    archBias: groups.horizontal.archBias,
    entryPress: round4(
      (groups.horizontal.entryPress +
        groups.vertical.entryPress +
        groups.leftFalling.entryPress +
        groups.rightFalling.entryPress) /
        4
    ),
    exitTaper: groups.horizontal.exitTaper,
    verticalTapering: groups.vertical.verticalTapering
  };
}

const sanitizeStrokeStyleProfile = (profile) => {
  if (!profile || typeof profile !== 'object') return undefined;
  const sanitizeGroup = (name) => {
    const source = profile[name] || {};
    const fallback = PROFILE_FALLBACK[name];
    return {
      count: Math.max(0, Math.round(Number(source.count) || 0)),
      archBias: round4(clamp(Number(source.archBias ?? fallback.archBias), -0.08, 0.08)),
      entryPress: round4(clamp(Number(source.entryPress ?? fallback.entryPress), 0.85, 1.35)),
      exitTaper: round4(clamp(Number(source.exitTaper ?? fallback.exitTaper), 0.2, 0.9)),
      verticalTapering: round4(
        clamp(Number(source.verticalTapering ?? fallback.verticalTapering), 0, 1)
      )
    };
  };
  return {
    algorithm: String(profile.algorithm || 'v1.21-four-direction'),
    samples: Math.max(0, Math.round(Number(profile.samples) || 0)),
    horizontal: sanitizeGroup('horizontal'),
    vertical: sanitizeGroup('vertical'),
    leftFalling: sanitizeGroup('leftFalling'),
    rightFalling: sanitizeGroup('rightFalling'),
    archBias: round4(clamp(Number(profile.archBias ?? 0.03), -0.08, 0.08)),
    entryPress: round4(clamp(Number(profile.entryPress ?? 1), 0.85, 1.35)),
    exitTaper: round4(clamp(Number(profile.exitTaper ?? 0.5), 0.2, 0.9)),
    verticalTapering: round4(clamp(Number(profile.verticalTapering ?? 0.5), 0, 1))
  };
};

export function learnRealGlyphBank(slices, text, options = {}) {
  const aligned = alignSlicesByLine(slices, text, options);
  const quality = evaluateSliceQuality(Array.isArray(slices) ? slices : []);
  const blocked = new Set(
    quality.entries.filter((entry) => entry.status === 'noise' && entry.id).map((entry) => entry.id)
  );
  const bank = {};
  const pairs = [];
  const ratios = [];
  const crispness = [];
  const maxWarpSamples = clamp(Math.round(options.maxWarpSamples ?? 80), 1, 240);

  aligned.bindings.forEach(({ slice, char }) => {
    if (blocked.has(slice.id)) return;
    const alpha = slice.alpha || alphaFromImageData(slice);
    if (!alpha || !alpha.length) return;
    const width = Number(slice.width) || 96;
    const height = Number(slice.height) || 96;
    if (!bank[char]) bank[char] = [];
    const index = bank[char].length;
    bank[char].push({
      id: `${char}-${index + 1}`,
      width,
      height,
      data: packGlyphAlpha(alpha),
      sourceWidth: Number(slice.sourceWidth) || width,
      sourceHeight: Number(slice.sourceHeight) || height,
      inkRatio: Number(slice.inkRatio) || 0,
      variant: index
    });
    const metrics = measureGlyphInkMetrics(alpha, width, height);
    ratios.push(metrics.hvWidthRatio);
    crispness.push(metrics.edgeCrispness);
    if (pairs.length < maxWarpSamples && index === 0) {
      const base =
        options.baseMasks?.[char] ||
        options.renderBaseMask?.(char) ||
        (typeof document !== 'undefined' ? renderBaseGlyphAlpha(char, { size: width }) : null);
      if (base) pairs.push({ user: alpha, base, width, height });
    }
  });

  const variantCount = Object.values(bank).reduce((sum, list) => sum + list.length, 0);
  const learnedKeys = Object.keys(bank);
  const characterBreakdown = {
    cjk: learnedKeys.filter((char) => /\p{Script=Han}/u.test(char)).length,
    latinDigit: learnedKeys.filter((char) => /[A-Za-z0-9]/.test(char)).length,
    punctuation: learnedKeys.filter(
      (char) => !/\p{Script=Han}/u.test(char) && !/[A-Za-z0-9]/.test(char)
    ).length
  };
  const average = (list) =>
    list.length ? Math.round((list.reduce((sum, value) => sum + value, 0) / list.length) * 100) / 100 : 1;
  const profileSlices = aligned.bindings
    .filter(({ slice }) => !blocked.has(slice.id))
    .map(({ slice }) => slice);
  const strokeStyleProfile = extractStrokeStyleProfile(profileSlices, {
    maxSlices: options.profileSamples ?? 36
  });
  return {
    realGlyphBank: bank,
    strokeStyleProfile,
    radicalProfile: extractRadicalProfile(bank),
    gridWarpField: computeGridWarpField(pairs, options),
    hvWidthRatio: average(ratios),
    edgeCrispness: average(crispness),
    learnedChars: learnedKeys.length,
    variantCount,
    characterBreakdown,
    alignment: {
      matched: aligned.matched,
      total: aligned.total,
      remaining: aligned.remaining,
      unmatchedSlices: aligned.unmatchedSlices.length,
      completeness: aligned.completeness,
      reviewLines: aligned.reviewLines,
      lines: aligned.lines
    },
    qualityGate: {
      total: quality.total,
      high: quality.high,
      review: quality.review,
      noise: quality.noise
    }
  };
}

function componentMoments(mask, width, component) {
  let mu20 = 0;
  let mu02 = 0;
  let mu11 = 0;
  let ink = 0;
  let runSum = 0;
  let runCount = 0;
  const topPoints = [];

  for (let y = component.y; y < component.y + component.height; y += 1) {
    let run = 0;
    for (let x = component.x; x < component.x + component.width; x += 1) {
      if (!mask[y * width + x]) {
        run = 0;
        continue;
      }
      if (!run && !topPoints.some((point) => point.x === x)) topPoints.push({ x, y });
      ink += 1;
      run += 1;
      const dx = x - component.centroidX;
      const dy = y - component.centroidY;
      mu20 += dx * dx;
      mu02 += dy * dy;
      mu11 += dx * dy;
      const nextInk = x + 1 < component.x + component.width && mask[y * width + x + 1];
      if (!nextInk && run > 0 && run <= component.width * 0.55) {
        runSum += run;
        runCount += 1;
      }
    }
  }

  let shoulderDeg = 0;
  if (topPoints.length >= 4) {
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumXY = 0;
    topPoints.forEach((point) => {
      sumX += point.x;
      sumY += point.y;
      sumXX += point.x * point.x;
      sumXY += point.x * point.y;
    });
    const count = topPoints.length;
    const denominator = count * sumXX - sumX * sumX;
    if (denominator) {
      const slope = (count * sumXY - sumX * sumY) / denominator;
      shoulderDeg = clamp((Math.atan(-slope) * 180) / Math.PI, 0, 10);
    }
  }

  return {
    ink,
    mu20,
    mu02,
    mu11,
    shoulderDeg,
    strokeWidth: runCount ? runSum / runCount : 0
  };
}

/**
 * 单页手写像素分析。
 */
export function analyzeHandwritingPage(imageData, options = {}) {
  const empty = {
    validGlyphs: 0,
    uniqueSignatures: 0,
    slantDeg: 0,
    strokeWidth: 0,
    sizeVariance: 0,
    densityRatio: 0,
    ligatureTendency: 0,
    aspectRatio: 1,
    shoulderAngleDeg: 0,
    latinSlantDeg: 0,
    signatures: []
  };
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return empty;

  const prepared =
    options.suppressBleedThrough === false
      ? imageData
      : suppressBleedThrough(imageData, options);
  const bordered = insetDarkBorders(prepared, options.borderRatio ?? 0.04);
  const extracted = extractGlyphComponents(bordered, options);
  const signatures = new Set();
  const slants = [];
  const widths = [];
  const heights = [];
  const densities = [];
  const aspects = [];
  const shoulders = [];
  const latinSlants = [];
  let wideCount = 0;

  extracted.components.forEach((component) => {
    const moments = componentMoments(extracted.mask, extracted.width, component);
    if (!moments.ink) return;

    const lean =
      moments.mu02 > 0
        ? clamp((Math.atan2(moments.mu11, moments.mu02) * 180) / Math.PI, -30, 30)
        : 0;
    if (Number.isFinite(lean)) slants.push(lean);

    const widthRatio = component.width / Math.max(1, component.height);
    aspects.push(component.height / Math.max(1, component.width));
    shoulders.push(moments.shoulderDeg);
    if (widthRatio < 0.9) latinSlants.push(lean);

    widths.push(moments.strokeWidth);
    heights.push(component.height);
    densities.push(moments.ink / (component.width * component.height));
    if (component.width > component.height * 1.35) wideCount += 1;

    const signature = `${Math.round(component.width / 4)}-${Math.round(
      component.height / 4
    )}-${Math.round((moments.ink / (component.width * component.height)) * 9)}`;
    signatures.add(signature);
  });

  if (!slants.length) return empty;
  const meanHeight = heights.reduce((sum, value) => sum + value, 0) / heights.length;
  const variance =
    heights.reduce((sum, value) => sum + (value - meanHeight) ** 2, 0) / heights.length;

  return {
    validGlyphs: slants.length,
    uniqueSignatures: signatures.size,
    slantDeg: Math.round(median(slants) * 10) / 10,
    strokeWidth: Math.round((median(widths) || 0) * 100) / 100,
    sizeVariance: Math.round(variance * 10) / 10,
    densityRatio: Math.round((densities.reduce((sum, value) => sum + value, 0) / densities.length) * 1000) / 1000,
    ligatureTendency: Math.round((wideCount / slants.length) * 1000) / 1000,
    aspectRatio: Math.round(clamp(median(aspects) || 1, 0.85, 1.3) * 100) / 100,
    shoulderAngleDeg: Math.round(clamp(median(shoulders) || 0, 0, 10) * 10) / 10,
    latinSlantDeg: Math.round(clamp(median(latinSlants) || 0, -24, 24) * 10) / 10,
    signatures: [...signatures]
  };
}

/**
 * 多样本汇总：三档自适应 + 双向四级粒度。
 */
export function analyzeHandwritingSample(samples, options = {}) {
  const list = Array.isArray(samples) ? samples : samples ? [samples] : [];
  const pageMetrics = [];
  const signatureSet = new Set();
  let totalGlyphs = 0;

  list.forEach((sample) => {
    const result = analyzeHandwritingPage(sample, options);
    pageMetrics.push(result);
    totalGlyphs += result.validGlyphs;
    result.signatures.forEach((signature) => signatureSet.add(signature));
  });

  const pageCount = options.pageCount ?? list.length;
  const tier = getTierForPages(pageCount);
  const usable = pageMetrics.filter((page) => page.validGlyphs > 0);
  const average = (key) =>
    usable.length
      ? usable.reduce((sum, page) => sum + page[key], 0) / usable.length
      : 0;

  const uniqueGlyphs = signatureSet.size;
  const coverage = clamp(
    0.15 + (pageCount / 22) * 0.45 + (uniqueGlyphs / 1200) * 0.4,
    0,
    0.98
  );

  const buildOrder = GRANULARITY_LEVELS.map((level) => level.id);
  const renderOrder = [...buildOrder].reverse();
  const effectiveChars = totalGlyphs;
  /* 四级阶梯：4 页细节 / 12 页细节+部件 / 20 页全解锁 */
  const unlocked = ['stroke'];
  if (coverage >= 0.3 || pageCount >= 7) unlocked.push('component');
  if (coverage >= 0.5) unlocked.push('character');
  if (pageCount >= 16 || effectiveChars >= 1500) unlocked.push('block');

  const genes = {
    slantDeg: Math.round(median(usable.map((page) => page.slantDeg)) * 10) / 10,
    strokeWidth: Math.round(average('strokeWidth') * 100) / 100,
    sizeVariance: Math.round(average('sizeVariance') * 10) / 10,
    densityRatio: Math.round(average('densityRatio') * 1000) / 1000,
    ligatureTendency: Math.round(average('ligatureTendency') * 1000) / 1000,
    aspectRatio: Math.round(clamp(median(usable.map((page) => page.aspectRatio)) || 1, 0.85, 1.3) * 100) / 100,
    shoulderAngleDeg: Math.round(clamp(median(usable.map((page) => page.shoulderAngleDeg)) || 0, 0, 10) * 10) / 10,
    latinSlantDeg: Math.round(clamp(median(usable.map((page) => page.latinSlantDeg)) || 0, -24, 24) * 10) / 10,
    uniqueGlyphs,
    validGlyphs: totalGlyphs
  };

  /* v1.14 四维骨架：中宫紧缩系数 + 左右结构比例偏置 */
  genes.centerCompactness =
    Math.round(
      clamp(1.02 + (genes.aspectRatio - 1) * 0.24 + (0.5 - genes.densityRatio) * 0.2, 0.82, 1.18) *
        100
    ) / 100;
  genes.leftRightBias =
    Math.round(
      clamp((genes.slantDeg / 15) * 0.05 + (genes.aspectRatio - 1) * 0.4, -0.1, 0.1) * 1000
    ) / 1000;

  const stats = {};
  GRANULARITY_LEVELS.forEach((level, index) => {
    const readyCap = [totalGlyphs, Math.round(uniqueGlyphs * 0.9), Math.round(uniqueGlyphs * coverage), Math.round(uniqueGlyphs * Math.max(0, coverage - 0.45) * 1.6)];
    stats[level.id] = {
      label: level.label,
      total: level.target,
      ready: clamp(readyCap[index] || 0, 0, level.target),
      unlocked: unlocked.includes(level.id)
    };
  });

  return {
    pageCount,
    tier,
    genes,
    coverage: Math.round(coverage * 1000) / 1000,
    granularity: {
      levels: GRANULARITY_LEVELS.map((level) => ({ ...level, unlocked: unlocked.includes(level.id) })),
      buildOrder,
      renderOrder,
      unlocked
    },
    stats,
    pageMetrics,
    analyzedAt: new Date().toISOString()
  };
}

/**
 * 从样本中取一个真实单字，生成原骨架与按个人基因重绘的拓扑路径。
 */
export function buildReconstruction(sample, genes = {}, options = {}) {
  const empty = {
    originalPaths: [],
    reconstructedPaths: [],
    metrics: { fit: 0, centroidOffset: 0 },
    glyph: { width: 0, height: 0 }
  };
  if (!sample || !sample.data) return empty;

  const extracted = extractGlyphComponents(sample, options);
  if (!extracted.components.length) return empty;

  const heights = extracted.components.map((component) => component.height).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 32;
  const candidates = extracted.components.filter(
    (component) =>
      component.height >= medianHeight * 0.7 &&
      component.height <= medianHeight * 1.5 &&
      component.width >= 14 &&
      component.width <= medianHeight * 2.2
  );
  const target = candidates[Math.floor(candidates.length / 2)] || extracted.components[0];

  const padding = 4;
  const cropWidth = Math.min(extracted.width, target.width + padding * 2);
  const cropHeight = Math.min(extracted.height, target.height + padding * 2);
  const cropMask = new Uint8Array(cropWidth * cropHeight);
  const startX = Math.max(0, target.x - padding);
  const startY = Math.max(0, target.y - padding);
  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < cropWidth; x += 1) {
      const sourceIndex = (startY + y) * extracted.width + (startX + x);
      if (extracted.mask[sourceIndex]) cropMask[y * cropWidth + x] = 1;
    }
  }

  const skeleton = thinBinary(cropMask, cropWidth, cropHeight, { maxIterations: 22 });
  const rawPaths = traceSkeletonPaths(skeleton, cropWidth, cropHeight, {
    minLength: 4,
    maxPaths: 24,
    epsilon: 1
  });
  const originalPaths = normalizePaths(rawPaths, cropWidth, cropHeight, { padding: 0.08 });
  if (!originalPaths.length) return empty;

  const slant = clamp(Number(genes.slantDeg) || 0, -18, 18);
  const shear = Math.tan((slant * Math.PI) / 180) * 0.9;
  const shearedPaths = originalPaths.map((path) =>
    simplifyPath(
      path.map((point) => ({ x: clamp(point.x + (0.5 - point.y) * shear, 0.02, 0.98), y: point.y })),
      0.8
    )
  );

  const originalPoints = originalPaths.flat();
  const shearedPoints = shearedPaths.flat();
  const originalCentroid = {
    x: originalPoints.reduce((sum, point) => sum + point.x, 0) / originalPoints.length,
    y: originalPoints.reduce((sum, point) => sum + point.y, 0) / originalPoints.length
  };
  const shearedCentroid = {
    x: shearedPoints.reduce((sum, point) => sum + point.x, 0) / shearedPoints.length,
    y: shearedPoints.reduce((sum, point) => sum + point.y, 0) / shearedPoints.length
  };

  /* 质心对齐补偿：把倾斜重绘后的重心平移回原始切字重心 */
  const shiftX = originalCentroid.x - shearedCentroid.x;
  const shiftY = originalCentroid.y - shearedCentroid.y;
  const reconstructedPaths = shearedPaths.map((path) =>
    path.map((point) => ({
      x: clamp(point.x + shiftX, 0.01, 0.99),
      y: clamp(point.y + shiftY, 0.01, 0.99)
    }))
  );

  const reconstructedPoints = reconstructedPaths.flat();
  const renderedCentroid = {
    x: reconstructedPoints.reduce((sum, point) => sum + point.x, 0) / reconstructedPoints.length,
    y: reconstructedPoints.reduce((sum, point) => sum + point.y, 0) / reconstructedPoints.length
  };

  let close = 0;
  const tolerance = 0.045;
  originalPoints.forEach((point) => {
    const hit = reconstructedPoints.some(
      (targetPoint) =>
        Math.abs(targetPoint.x - point.x) <= tolerance &&
        Math.abs(targetPoint.y - point.y) <= tolerance
    );
    if (hit) close += 1;
  });

  return {
    originalPaths,
    reconstructedPaths,
    metrics: {
      fit: Math.round((close / originalPoints.length) * 1000) / 10,
      centroidOffset:
        Math.round(Math.hypot(originalCentroid.x - renderedCentroid.x, originalCentroid.y - renderedCentroid.y) * 1200) / 10
    },
    glyph: { width: target.width, height: target.height }
  };
}

/** 生成带真实笔触的合成样张（浏览器环境）。 */
export function generateSyntheticSamplePages(pageCount = 4, options = {}) {
  if (typeof document === 'undefined') return [];
  const width = options.width ?? 520;
  const height = options.height ?? 700;
  const count = clamp(Number(pageCount) || 4, 1, 30);
  const pool =
    '春风又绿江南岸明月何时照我还落笔见自己一心一意写字读书清风云山水长天地人和宁静致远纸上得来终觉浅绝知此事要躬行'.split(
      ''
    );
  /** v1.14 全字符示例：保证每页前置区覆盖 中 / 英 / 数 / 标点 四类真迹。 */
  const focusChars = Array.from(
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRST0123456789，。！？：、'
  );
  let seed = options.seed ?? 20260418;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pages = [];

  for (let page = 0; page < count; page += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) continue;
    ctx.fillStyle = '#FCFBF7';
    ctx.fillRect(0, 0, width, height);

    const columns = 8;
    const rows = 11;
    const cellWidth = (width - 60) / columns;
    const cellHeight = (height - 70) / rows;
    let pageText = '';
    const cells = [];

    for (let row = 0; row < rows; row += 1) {
      let rowText = '';
      for (let column = 0; column < columns; column += 1) {
        const mixed = row < 8;
        const char = mixed
          ? focusChars[(row * columns + column) % focusChars.length]
          : pool[Math.floor(random() * pool.length)];
        rowText += char;
        const fontSize = cellHeight * (0.62 + random() * 0.12);
        const x = 34 + column * cellWidth + cellWidth / 2 + (random() - 0.5) * 3;
        const y = 44 + row * cellHeight + cellHeight / 2 + (random() - 0.5) * 3;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(((random() - 0.5) * 8 * Math.PI) / 180);
        ctx.fillStyle = '#1F1D1A';
        ctx.font = `600 ${fontSize.toFixed(1)}px "KaiTi", "STKaiti", serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(char, 0, 0);
        ctx.globalAlpha = 0.35;
        ctx.fillText(char, 0.5, -0.4);
        ctx.restore();
        const half = fontSize * 0.62;
        cells.push({
          char,
          x: Math.round(x - half),
          y: Math.round(y - half),
          width: Math.round(half * 2),
          height: Math.round(half * 2)
        });
      }
      pageText += `${rowText}${row < rows - 1 ? '\n' : ''}`;
    }

    pages.push({
      pageIndex: page,
      text: pageText,
      cells,
      imageData: ctx.getImageData(0, 0, width, height),
      dataUrl: canvas.toDataURL('image/jpeg', 0.66)
    });
  }

  return pages;
}

/** 图片对象 → 分析用 ImageData（浏览器环境）。 */
export function createSampleFromImage(image, options = {}) {
  if (typeof document === 'undefined' || !image) return null;
  const maxWidth = options.maxWidth ?? 2200;
  const ratio = Math.min(1, maxWidth / (image.naturalWidth || image.width));
  const width = Math.max(1, Math.round((image.naturalWidth || image.width) * ratio));
  const height = Math.max(1, Math.round((image.naturalHeight || image.height) * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, width, height);
  return {
    imageData: ctx.getImageData(0, 0, width, height),
    dataUrl: canvas.toDataURL('image/jpeg', 0.66)
  };
}

/** 字频变体配额与体积 / CPU 估算。 */
export function estimateHwfontArchive(options = {}) {
  const tier = VARIANT_TIERS[options.tier] ? options.tier : 'balanced';
  const quotas = VARIANT_TIERS[tier].variants;
  const domainFactor = clamp(Number(options.domainFactor) || 1, 0.8, 1.8);
  const bands = BANDS.map((band, index) => ({
    ...band,
    quota: quotas[index],
    glyphs: band.count * quotas[index]
  }));
  const variants = bands.reduce((sum, band) => sum + band.glyphs, 0);
  const bytes = Math.round(variants * (86 + 16 * domainFactor) + 140 * 1024);
  return {
    tier,
    label: VARIANT_TIERS[tier].label,
    bands,
    variants,
    bytes,
    megabytes: Math.round((bytes / 1024 / 1024) * 100) / 100,
    cpuMs: Math.round((0.18 + variants / 48000) * 100) / 100
  };
}

/** S4 页级拟人可选字段：仅在源档案显式提供时序列化，旧档案字节级零影响。 */
const OPTIONAL_HUMAN_KEYS = [
  'ligatureTendency',
  'microErrorRate',
  'latinSlantDeg',
  'fontSizeSigma',
  'strokeCorrelation',
  'spacingSkew',
  'extraTrackingEm',
  'sizeBias',
  'lineEndCompress',
  'baselineRho',
  'baselineSigma',
  'wristArcPx',
  'wristArcJitter',
  'lineEndLift',
  'fatigueDrift',
  'inkBreath',
  'variantDiversity',
  'interCharLigatureRate',
  'widthScale',
  'heightScale',
  'shoulderAngleDeg',
  'slantDeg',
  'centerCompactness',
  'rotationRho',
  'advanceBase',
  'spacingWave'
];

const pickOptionalHuman = (human = {}) => {
  const payload = {};
  OPTIONAL_HUMAN_KEYS.forEach((key) => {
    if (Number.isFinite(Number(human?.[key]))) payload[key] = Number(human[key]);
  });
  return payload;
};

const sanitizeGenes = (genes = {}) => {
  const payload = {
    slantDeg: Number(genes.slantDeg) || 0,
    strokeWidth: Number(genes.strokeWidth) || 0,
    sizeVariance: Number(genes.sizeVariance) || 0,
    densityRatio: Number(genes.densityRatio) || 0,
    ligatureTendency: Number(genes.ligatureTendency) || 0,
    uniqueGlyphs: Number(genes.uniqueGlyphs) || 0,
    validGlyphs: Number(genes.validGlyphs) || 0
  };
  if (Object.prototype.hasOwnProperty.call(genes, 'aspectRatio')) {
    payload.aspectRatio = clamp(Number(genes.aspectRatio) || 1, 0.85, 1.3);
  }
  if (Object.prototype.hasOwnProperty.call(genes, 'shoulderAngleDeg')) {
    payload.shoulderAngleDeg = clamp(Number(genes.shoulderAngleDeg) || 0, 0, 10);
  }
  if (Object.prototype.hasOwnProperty.call(genes, 'latinSlantDeg')) {
    payload.latinSlantDeg = clamp(Number(genes.latinSlantDeg) || 0, -24, 24);
  }
  if (Object.prototype.hasOwnProperty.call(genes, 'centerCompactness')) {
    payload.centerCompactness = clamp(Number(genes.centerCompactness) || 1, 0.82, 1.18);
  }
  if (Object.prototype.hasOwnProperty.call(genes, 'leftRightBias')) {
    payload.leftRightBias = clamp(Number(genes.leftRightBias) || 0, -0.1, 0.1);
  }
  return payload;
};

export function serializeHwfont(archive = {}) {
  const payload = {
    format: 'WBREEZE-HWFONT-V1',
    version: String(archive.version ?? '1.1.0'),
    appVersion: 'v1.21',
    exportedAt: archive.exportedAt || new Date().toISOString(),
    watermark: archive.watermark || 'WBREEZE-LOCAL-V1',
    genes: sanitizeGenes(archive.genes),
    tier: archive.tier || 'few',
    granularity: Array.isArray(archive.granularity) ? archive.granularity : [],
    wordbank: {
      script: archive.wordbank?.script || 'simplified',
      domain: archive.wordbank?.domain || 'general',
      level: archive.wordbank?.level || 'level-1'
    },
    quota: {
      tier: archive.quota?.tier || 'balanced',
      variants: Number(archive.quota?.variants) || 0,
      megabytes: Number(archive.quota?.megabytes) || 0,
      cpuMs: Number(archive.quota?.cpuMs) || 0
    },
    brushParams: (() => {
      const brush = {
        pressure: Number(archive.brushParams?.pressure) || 0,
        tilt: Number(archive.brushParams?.tilt) || 0,
        speed: Number(archive.brushParams?.speed) || 0,
        inkLoad: Number(archive.brushParams?.inkLoad) || 0,
        springBack: Number(archive.brushParams?.springBack) || 0
      };
      /* 细笔校准：仅在源档案显式提供时写出，旧档案保持字节级原样，避免破坏既有往返一致性 */
      if (Number.isFinite(Number(archive.brushParams?.fineTipScale))) {
        brush.fineTipScale = clamp(Number(archive.brushParams.fineTipScale), 0.5, 1.5);
      }
      return brush;
    })(),
    humanParams: {
      jitter: Number(archive.humanParams?.jitter) || 0,
      pause: Number(archive.humanParams?.pause) || 0,
      fatigue: Number(archive.humanParams?.fatigue) || 0,
      slant: Number(archive.humanParams?.slant) || 0,
      spacing: Number(archive.humanParams?.spacing) || 0,
      ...pickOptionalHuman(archive.humanParams)
    },
    sampleSummary: {
      pageCount: Number(archive.sampleSummary?.pageCount) || 0,
      coverage: Number(archive.sampleSummary?.coverage) || 0,
      uniqueGlyphs: Number(archive.sampleSummary?.uniqueGlyphs) || 0
    }
  };
  if (archive.realGlyphBank && typeof archive.realGlyphBank === 'object') {
    payload.realGlyphBank = archive.realGlyphBank;
  }
  if (Array.isArray(archive.gridWarpField)) payload.gridWarpField = archive.gridWarpField;
  if (Number.isFinite(Number(archive.hvWidthRatio))) {
    payload.hvWidthRatio = Number(archive.hvWidthRatio);
  }
  if (Number.isFinite(Number(archive.edgeCrispness))) {
    payload.edgeCrispness = Number(archive.edgeCrispness);
  }
  const styleProfile = sanitizeStrokeStyleProfile(archive.strokeStyleProfile);
  if (styleProfile) payload.strokeStyleProfile = styleProfile;
  if (archive.radicalProfile?.radicals && typeof archive.radicalProfile.radicals === 'object') {
    payload.radicalProfile = archive.radicalProfile;
  }
  return JSON.stringify(payload);
}

export function deserializeHwfont(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('笔迹档案解析失败');
  }
  if (!parsed || parsed.format !== 'WBREEZE-HWFONT-V1') {
    throw new Error('不是有效的 .hwfont 笔迹档案');
  }
  const result = {
    format: 'WBREEZE-HWFONT-V1',
    version: String(parsed.version ?? '1.1.0'),
    exportedAt: String(parsed.exportedAt ?? ''),
    watermark: String(parsed.watermark ?? 'WBREEZE-LOCAL-V1'),
    genes: sanitizeGenes(parsed.genes),
    tier: parsed.tier || 'few',
    granularity: Array.isArray(parsed.granularity) ? parsed.granularity : [],
    wordbank: {
      script: parsed.wordbank?.script || 'simplified',
      domain: parsed.wordbank?.domain || 'general',
      level: parsed.wordbank?.level || 'level-1'
    },
    quota: {
      tier: parsed.quota?.tier || 'balanced',
      variants: Number(parsed.quota?.variants) || 0,
      megabytes: Number(parsed.quota?.megabytes) || 0,
      cpuMs: Number(parsed.quota?.cpuMs) || 0
    },
    brushParams: {
      pressure: Number(parsed.brushParams?.pressure) || 0,
      tilt: Number(parsed.brushParams?.tilt) || 0,
      speed: Number(parsed.brushParams?.speed) || 0,
      inkLoad: Number(parsed.brushParams?.inkLoad) || 0,
      springBack: Number(parsed.brushParams?.springBack) || 0,
      /* 旧版档案无该字段时回退 1.0（不改变既有渲染行为） */
      fineTipScale: Number.isFinite(Number(parsed.brushParams?.fineTipScale))
        ? clamp(Number(parsed.brushParams.fineTipScale), 0.5, 1.5)
        : 1
    },
    humanParams: {
      jitter: Number(parsed.humanParams?.jitter) || 0,
      pause: Number(parsed.humanParams?.pause) || 0,
      fatigue: Number(parsed.humanParams?.fatigue) || 0,
      slant: Number(parsed.humanParams?.slant) || 0,
      spacing: Number(parsed.humanParams?.spacing) || 0,
      ...pickOptionalHuman(parsed.humanParams)
    },
    sampleSummary: {
      pageCount: Number(parsed.sampleSummary?.pageCount) || 0,
      coverage: Number(parsed.sampleSummary?.coverage) || 0,
      uniqueGlyphs: Number(parsed.sampleSummary?.uniqueGlyphs) || 0
    }
  };
  if (parsed.realGlyphBank && typeof parsed.realGlyphBank === 'object') {
    result.realGlyphBank = parsed.realGlyphBank;
  }
  if (Array.isArray(parsed.gridWarpField)) result.gridWarpField = parsed.gridWarpField;
  if (parsed.hvWidthRatio !== undefined) result.hvWidthRatio = Number(parsed.hvWidthRatio) || 1;
  if (parsed.edgeCrispness !== undefined) {
    result.edgeCrispness = Number(parsed.edgeCrispness) || 0;
  }
  const styleProfile = sanitizeStrokeStyleProfile(parsed.strokeStyleProfile);
  if (styleProfile) result.strokeStyleProfile = styleProfile;
  if (parsed.radicalProfile?.radicals && typeof parsed.radicalProfile.radicals === 'object') {
    result.radicalProfile = parsed.radicalProfile;
  }
  return result;
}
