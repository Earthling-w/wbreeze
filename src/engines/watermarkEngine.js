/**
 * 写清风 · WBreeze — S4 导出、盲水印与工程留存引擎
 * 全部在浏览器本地完成：Blue 通道 LSB 盲水印、照片成片质感、.wbproj 工程。
 */

export const WATERMARK_PREFIX = 'WBREEZE-LOCAL-V1';
export const WATERMARK_SUFFIX = 'END';

const makeRandom = (seed) => {
  let state = (Number(seed) || 20261208) >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

export function buildWatermarkPayload(exportedAt = new Date().toISOString()) {
  const stamp = String(exportedAt || new Date().toISOString());
  return `${WATERMARK_PREFIX}|OFFLINE|${stamp}|${WATERMARK_SUFFIX}`;
}

const stringToBits = (value) => {
  const bits = [];
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    for (let bit = 7; bit >= 0; bit -= 1) bits.push((code >> bit) & 1);
  }
  return bits;
};

const bitsToText = (bits, charCount) => {
  let text = '';
  for (let index = 0; index < charCount; index += 1) {
    let code = 0;
    for (let bit = 0; bit < 8; bit += 1) code = (code << 1) | (bits[index * 8 + bit] || 0);
    text += String.fromCharCode(code);
  }
  return text;
};

/**
 * 将 WBREEZE-LOCAL-V1|OFFLINE|时间戳|END 写入 Blue 通道 LSB。
 * 采用「长度头 + 数据 + 多份冗余」结构，PNG 无损往返可 100% 还原。
 */
export function embedWatermark(imageData, options = {}) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) {
    throw new Error('缺少可写入水印的图像数据');
  }
  const payload = String(options.payload || buildWatermarkPayload(options.exportedAt));
  const data = imageData.data;
  const pixelCount = imageData.width * imageData.height;
  const charBits = stringToBits(payload);
  const lengthBits = [];
  for (let bit = 15; bit >= 0; bit -= 1) lengthBits.push((payload.length >> bit) & 1);
  const bits = lengthBits.concat(charBits);

  if (pixelCount < bits.length) {
    throw new Error('图像像素不足以写入盲水印');
  }

  const copies = Math.max(1, Math.min(6, Math.floor(pixelCount / bits.length)));
  for (let copy = 0; copy < copies; copy += 1) {
    const offset = copy * bits.length;
    for (let index = 0; index < bits.length; index += 1) {
      const blue = (offset + index) * 4 + 2;
      data[blue] = (data[blue] & 0xfe) | bits[index];
    }
  }

  return {
    payload,
    totalBits: bits.length,
    copies,
    channel: 'blue-lsb'
  };
}

export function extractWatermark(imageData) {
  const empty = { found: false, payload: '', timestamp: '', marker: '', agreement: 0 };
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return empty;

  const data = imageData.data;
  const pixelCount = imageData.width * imageData.height;
  if (pixelCount < 16) return empty;

  const readBit = (pixelIndex) => data[pixelIndex * 4 + 2] & 1;
  let charCount = 0;
  for (let bit = 0; bit < 16; bit += 1) charCount = (charCount << 1) | readBit(bit);
  if (charCount < 8 || charCount > 2048 || 16 + charCount * 8 > pixelCount) return empty;

  const totalBits = 16 + charCount * 8;
  const copies = Math.max(1, Math.min(6, Math.floor(pixelCount / totalBits)));
  const candidates = [];

  for (let copy = 0; copy < copies; copy += 1) {
    const offset = copy * totalBits;
    const bits = [];
    for (let index = 0; index < totalBits; index += 1) bits.push(readBit(offset + index));
    const payload = bitsToText(bits.slice(16), charCount);
    if (payload.startsWith(WATERMARK_PREFIX) && payload.endsWith(WATERMARK_SUFFIX)) {
      candidates.push(payload);
    }
  }

  if (!candidates.length) return empty;
  const payload = candidates[0];
  const parts = payload.split('|');
  const same = candidates.filter((item) => item === payload).length;

  return {
    found: true,
    payload,
    timestamp: parts[2] || '',
    marker: parts[0] || WATERMARK_PREFIX,
    agreement: Math.round((same / copies) * 100) / 100,
    channel: 'blue-lsb'
  };
}

export function extractWatermarkFromCanvas(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { found: false, payload: '', timestamp: '', marker: '', agreement: 0 };
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { found: false, payload: '', timestamp: '', marker: '', agreement: 0 };
  return extractWatermark(ctx.getImageData(0, 0, canvas.width, canvas.height));
}

/**
 * 成稿照片物理成像：自然褶皱明暗、柔和环境色温与轻微相机颗粒。
 */
/**
 * 成稿照片物理成像（纯像素实现，便于测试与导出复用）：
 * 自然褶皱明暗、柔和环境色温与轻微相机颗粒。
 */
export function applyPhotoFinishPixels(imageData, options = {}) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return imageData;
  const { data, width, height } = imageData;
  /* v3.3：支持原地写入（300DPI 省去 35MB 像素克隆），并预计算 1D 纸褶因子提速 5x。 */
  const out = options.inPlace ? data : new Uint8ClampedArray(data);
  const random = makeRandom(options.seed ?? 20261208);
  const strength = Math.max(0.4, Math.min(1.6, Number(options.strength) || 1));

  const folds = Array.from({ length: 5 }, () => ({
    center: width * (0.12 + random() * 0.76),
    invBand: 1 / Math.max(1, width * (0.06 + random() * 0.16)),
    depth: 0.03 * strength
  }));
  const foldFactors = new Float32Array(width);
  for (let x = 0; x < width; x += 1) {
    let shade = 0;
    for (let index = 0; index < folds.length; index += 1) {
      const distance = Math.abs(x - folds[index].center) * folds[index].invBand;
      if (distance < 1) shade += folds[index].depth * (1 - distance);
    }
    foldFactors[x] = Math.max(0.86, 1 - shade);
  }

  const grainAmp = 7 * strength;
  const invH62 = 1 / (height * 0.62);
  const invH42 = 1 / (height * 0.42);
  const h58 = height * 0.58;
  for (let y = 0; y < height; y += 1) {
    const warm = Math.max(0, 1 - y * invH62) * 0.055 * strength;
    const cool = Math.max(0, (y - h58) * invH42) * 0.05 * strength;
    const rBias = warm * 210 - cool * 80;
    const gBias = warm * 200 + cool * 40;
    const bBias = -warm * 70 + cool * 150;
    let offset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const factor = foldFactors[x];
      const grain = (random() - 0.5) * grainAmp;
      out[offset] = data[offset] * factor + rBias + grain;
      out[offset + 1] = data[offset + 1] * factor + gBias + grain;
      out[offset + 2] = data[offset + 2] * factor + bBias + grain;
      offset += 4;
    }
  }

  return { data: out, width, height };
}

export function applyPhotoFinish(ctx, width, height, options = {}) {
  if (!ctx) return;
  const canvas = ctx.canvas;
  if (!canvas || !canvas.width || !canvas.height) return;
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  applyPhotoFinishPixels(imageData, { ...options, inPlace: true });
  ctx.putImageData(imageData, 0, 0);
}

/* ---------------- .wbproj 工程留存 ---------------- */

const clone = (value) => JSON.parse(JSON.stringify(value ?? null));

export function serializeProject(project = {}) {
  const payload = {
    format: 'WBREEZE-PROJ-V1',
    version: String(project.version ?? '1.1.0'),
    appVersion: 'v1.21',
    exportedAt: project.exportedAt || new Date().toISOString(),
    watermark: project.watermark || WATERMARK_PREFIX,
    paper: {
      paperTemplate: clone(project.paper?.paperTemplate) || {},
      forbiddenZones: Array.isArray(project.paper?.forbiddenZones)
        ? clone(project.paper.forbiddenZones)
        : []
    },
    brush: {
      brushParams: clone(project.brush?.brushParams) || {},
      humanParams: clone(project.brush?.humanParams) || {}
    },
    text: String(project.text ?? ''),
    pageIndex: Number(project.pageIndex) || 0,
    transforms: clone(project.transforms) || {},
    floating: Array.isArray(project.floating) ? clone(project.floating) : [],
    variants: clone(project.variants) || {},
    strikes: Array.isArray(project.strikes) ? clone(project.strikes) : []
  };
  return JSON.stringify(payload);
}

export function deserializeProject(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('工程文件解析失败');
  }
  if (!parsed || parsed.format !== 'WBREEZE-PROJ-V1') {
    throw new Error('不是有效的 .wbproj 手稿工程');
  }
  return {
    format: 'WBREEZE-PROJ-V1',
    version: String(parsed.version ?? '1.1.0'),
    exportedAt: String(parsed.exportedAt ?? ''),
    watermark: String(parsed.watermark ?? WATERMARK_PREFIX),
    paper: {
      paperTemplate: clone(parsed.paper?.paperTemplate) || {},
      forbiddenZones: Array.isArray(parsed.paper?.forbiddenZones)
        ? clone(parsed.paper.forbiddenZones)
        : []
    },
    brush: {
      brushParams: clone(parsed.brush?.brushParams) || {},
      humanParams: clone(parsed.brush?.humanParams) || {}
    },
    text: String(parsed.text ?? ''),
    pageIndex: Number(parsed.pageIndex) || 0,
    transforms: clone(parsed.transforms) || {},
    floating: Array.isArray(parsed.floating) ? clone(parsed.floating) : [],
    variants: clone(parsed.variants) || {},
    strikes: Array.isArray(parsed.strikes) ? clone(parsed.strikes) : []
  };
}
