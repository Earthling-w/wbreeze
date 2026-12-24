/**
 * 写清风 · WBreeze — S4 纸型耦合排版引擎
 * 纯前端毫秒级排版：禁写区避让、自动分页、纸型失真、前 10 字惯性、手腕弧线、标点习惯、连写词块与柳叶套索几何判定。 */

import { drawHighResGlyph } from './brushEngine.js';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from './paperEngine.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const PAPER_TYPE_SET = new Set(['lined', 'grid', 'report', 'blank', 'custom']);

const PUNCTUATION = {
  '。': 'period',
  '.': 'period',
  '，': 'comma',
  ',': 'comma',
  '、': 'comma',
  '；': 'semicolon',
  ';': 'semicolon',
  '：': 'colon',
  ':': 'colon',
  '！': 'exclaim',
  '!': 'exclaim',
  '？': 'question',
  '?': 'question',
  '“': 'quote',
  '”': 'quote',
  '（': 'bracket',
  '）': 'bracket',
  '《': 'bracket',
  '》': 'bracket'
};

const LIGATURE_WORDS = [
  '我们', '你们', '他们', '可以', '因为', '所以', '就是', '没有', '一个', '这个',
  '什么', '时候', '知道', '觉得', '已经', '还是', '这样', '那样', '现在', '一下',
  '起来', '出来', '东西', '地方', '问题', '事情', '其实', '然后', '如果', '但是'
];

const STROKE_HINTS = {
  一: 1, 二: 2, 三: 3, 十: 2, 人: 2, 八: 2, 大: 3, 小: 3, 上: 3, 下: 3, 口: 3, 山: 3,
  土: 3, 工: 3, 干: 3, 于: 3, 中: 4, 日: 4, 月: 4, 水: 4, 火: 4, 木: 4, 天: 4, 心: 4,
  手: 4, 见: 4, 风: 4, 云: 4, 田: 5, 目: 5, 白: 5, 生: 5, 用: 5, 立: 5, 半: 5,
  年: 6, 好: 6, 写: 6, 字: 6, 自: 6, 全: 6, 会: 6, 同: 6, 竹: 6, 米: 6,
  清: 11, 绿: 11, 落: 12, 笔: 10, 读: 10, 书: 4, 春: 9,
  醒: 16, 繁: 17, 鬱: 29, 龘: 48
};

const makeRandom = (seed) => {
  let state = (Number(seed) || 20261208) >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

/** Box–Muller 高斯扰动：用于对数正态字号与 AR(1) 行气基线。 */
const gaussian = (rng) => {
  let u = 0;
  let v = 0;
  while (u <= 1e-9) u = rng();
  while (v <= 1e-9) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

/** 公式/数学符号保护：不倾斜、不旋转、不抖动、不参与连写与字号微扰。 */
const FORMULA_SYMBOLS = /[=+\-*/<>≤≥≈≠±×÷√∞∑∏‰°π∂∆]/;


const mean = (list) => (list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : 0);
const variance = (list) => {
  if (list.length < 2) return 0;
  const avg = mean(list);
  return mean(list.map((value) => (value - avg) ** 2));
};

/* v1.21 行首禁则标点与标点呼吸节奏。 */
export const NO_LINE_START = /[，。！？、；：）》」』”’.,!?;:)\]]/;
/* S4.5：收口标点（右书名号/右括号/右引号）后不应再叠加整段“后呼吸”，否则会出现怪异大空隙。 */
const CLOSING_PUNCT = /[）》」』】”’\]}]/;
export const NO_LINE_END = /[（《「『“‘(\[]/;

const INVISIBLE_CHARS = /[\u200B-\u200D\uFEFF]/g;

export function normalizeInputText(value) {
  let removed = 0;
  const text = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE_CHARS, () => {
      removed += 1;
      return '';
    });
  return { text, removed };
}
export function isInlineTokenPunctuation(chars, index) {
  const list = Array.from(String(chars));
  const cursor = Number.isInteger(index) ? index : list.length - 1;
  const current = list[cursor] || '';
  const previous = list[cursor - 1] || '';
  const next = list[cursor + 1] || '';
  if (!/[.,:\-]/.test(current)) return false;
  if (!/[A-Za-z0-9]/.test(previous)) return false;
  return /[A-Za-z0-9]/.test(next);
}
export const PUNCTUATION_RHYTHM = { beforeEm: 0.1, afterEm: 0.36 };

const strokeCountCache = new Map();
const advanceCache = new Map();
const wordWidthCache = new Map();

export function getLayoutCacheStats() {
  return {
    strokeCount: strokeCountCache.size,
    advance: advanceCache.size,
    wordWidth: wordWidthCache.size,
    total: strokeCountCache.size + advanceCache.size + wordWidthCache.size
  };
}
let lastLongLayoutMs = 0;
export const getLastLongLayoutMs = () => lastLongLayoutMs;

const estimateStrokeCount = (char) => {
  if (strokeCountCache.has(char)) return strokeCountCache.get(char);
  let value;
  if (/[0-9A-Za-z]/.test(char)) value = 4;
  else if (STROKE_HINTS[char]) value = STROKE_HINTS[char];
  else value = 6 + (char.codePointAt(0) % 9);
  if (strokeCountCache.size < 4096) strokeCountCache.set(char, value);
  return value;
};

const sanitizeZones = (zones) =>
  (Array.isArray(zones) ? zones : [])
    .map((zone, index) => ({
      id: String(zone?.id || `zone-${index + 1}`),
      x: Number(zone?.x) || 0,
      y: Number(zone?.y) || 0,
      width: Math.max(1, Number(zone?.width) || 1),
      height: Math.max(1, Number(zone?.height) || 1)
    }))
    .filter((zone) => zone.width > 0 && zone.height > 0);

export function rectIntersectionArea(a, b) {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return 0;
  return (right - left) * (bottom - top);
}

/**
 * v1.14 实时字间重叠检测：按页、按行扫描真实墨迹包围盒。 */
export function measureGlyphOverlaps(pages = []) {
  let area = 0;
  let count = 0;
  let totalInkArea = 0;
  const pairs = [];
  (Array.isArray(pages) ? pages : []).forEach((page) => {
    const byLine = new Map();
    (page.glyphs || []).forEach((glyph) => {
      const key = glyph.lineIndex ?? 0;
      if (!byLine.has(key)) byLine.set(key, []);
      byLine.get(key).push(glyph);
    });
    byLine.forEach((list) => {
      const sorted = list
        .map((glyph) => ({
          glyph,
          rect: {
            x: glyph.inkLeft ?? glyph.x,
            y: glyph.inkTop ?? glyph.y,
            width: Math.max(0.1, (glyph.inkRight ?? glyph.x + glyph.width) - (glyph.inkLeft ?? glyph.x)),
            height: Math.max(0.1, (glyph.inkBottom ?? glyph.y + glyph.height) - (glyph.inkTop ?? glyph.y))
          }
        }))
        .sort((a, b) => a.rect.x - b.rect.x);
      sorted.forEach((item) => {
        totalInkArea += item.rect.width * item.rect.height;
      });
      for (let i = 1; i < sorted.length; i += 1) {
        const overlap = rectIntersectionArea(sorted[i - 1].rect, sorted[i].rect);
        if (overlap > 0.0001) {
          area += overlap;
          count += 1;
          pairs.push({
            page: page.index,
            line: sorted[i].glyph.lineIndex,
            left: sorted[i - 1].glyph.char,
            right: sorted[i].glyph.char,
            area: Math.round(overlap * 100) / 100
          });
        }
      }
    });
  });
  return {
    area: Math.round(area * 100) / 100,
    pairs: count,
    rate: totalInkArea ? Math.round((area / totalInkArea) * 100000) / 100000 : 0,
    totalInkArea: Math.round(totalInkArea * 100) / 100,
    details: pairs.slice(0, 12)
  };
}

/* ---------------- 柳叶套索几何 ---------------- */

export function polygonSignedArea(points) {
  const list = Array.isArray(points) ? points : [];
  if (list.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < list.length; i += 1) {
    const current = list[i];
    const next = list[(i + 1) % list.length];
    area += current.x * next.y - next.x * current.y;
  }
  return area / 2;
}

/** 画布坐标（y 向下）中：正面积 = 视觉顺时针，负面积 = 逆时针。 */
export function polygonDirection(points) {
  return polygonSignedArea(points) >= 0 ? 'clockwise' : 'counterclockwise';
}

export function pointInPolygon(point, polygon) {
  const list = Array.isArray(polygon) ? polygon : [];
  if (list.length < 3) return false;
  let inside = false;
  for (let i = 0, j = list.length - 1; i < list.length; j = i, i += 1) {
    const xi = list[i].x;
    const yi = list[i].y;
    const xj = list[j].x;
    const yj = list[j].y;
    const intersect =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

const segmentIntersect = (a, b, c, d) => {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  return false;
};

export function resolveGlyphTransform(glyph, override = {}) {
  const dx = Number(override?.dx) || 0;
  const dy = Number(override?.dy) || 0;
  const angle = Number(override?.angle) || 0;
  const scaleX = Number.isFinite(override?.scaleX) ? override.scaleX : 1;
  const scaleY = Number.isFinite(override?.scaleY) ? override.scaleY : 1;
  return {
    x: (Number(glyph?.x) || 0) + dx,
    y: (Number(glyph?.y) || 0) + dy,
    width: Math.max(2, (Number(glyph?.width) || 2) * scaleX),
    height: Math.max(2, (Number(glyph?.height) || 2) * scaleY),
    rotation: (Number(glyph?.rotation) || 0) + angle,
    fontSize: Number(glyph?.fontSize) || 32
  };
}

export function getGlyphCorners(glyph, override = {}) {
  const t = resolveGlyphTransform(glyph, override);
  const cx = t.x + t.width / 2;
  const cy = t.y + t.height / 2;
  const rad = (t.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const halfW = t.width / 2;
  const halfH = t.height / 2;
  return [
    { x: -halfW, y: -halfH },
    { x: halfW, y: -halfH },
    { x: halfW, y: halfH },
    { x: -halfW, y: halfH }
  ].map((point) => ({
    x: cx + point.x * cos - point.y * sin,
    y: cy + point.x * sin + point.y * cos
  }));
}

const pointInGlyph = (point, glyph) => {
  const t = resolveGlyphTransform(glyph);
  const cx = t.x + t.width / 2;
  const cy = t.y + t.height / 2;
  const rad = (-t.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const localX = (point.x - cx) * cos - (point.y - cy) * sin;
  const localY = (point.x - cx) * sin + (point.y - cy) * cos;
  return Math.abs(localX) <= t.width / 2 && Math.abs(localY) <= t.height / 2;
};

/**
 * 顺指针严格包含（四角全在圈内）；逆时针触碰即选。 */
export function lassoSelectGlyphs(polygon, glyphs, direction) {
  const list = Array.isArray(polygon) ? polygon : [];
  if (list.length < 3) return [];
  const mode = direction || polygonDirection(list);
  const clockwise = mode === 'clockwise';
  const selected = [];

  (Array.isArray(glyphs) ? glyphs : []).forEach((glyph) => {
    const corners = getGlyphCorners(glyph);
    if (clockwise) {
      if (corners.every((corner) => pointInPolygon(corner, list))) selected.push(glyph.id);
      return;
    }

    const touched =
      corners.some((corner) => pointInPolygon(corner, list)) ||
      list.some((point) => pointInGlyph(point, glyph)) ||
      corners.some((corner, index) => {
        const next = corners[(index + 1) % corners.length];
        return list.some((point, i) => {
          const nextPoint = list[(i + 1) % list.length];
          return segmentIntersect(corner, next, point, nextPoint);
        });
      });
    if (touched) selected.push(glyph.id);
  });

  return selected;
}

/* ---------------- 布局 ---------------- */

const computeContentTop = (zones, width, height, fontSize) => {
  let top = Math.round(height * 0.085) + 6;
  zones.forEach((zone) => {
    const wide = zone.width >= width * 0.55;
    const touchesTop = zone.y <= 2;
    const touchesLeft = zone.x <= 2 && zone.height > height * 0.5;
    if (wide && touchesTop) top = Math.max(top, zone.y + zone.height + 8);
    if (touchesLeft) top = Math.max(top, Math.round(fontSize * 1.2));
  });
  return top;
};

const latinCharAdvance = (char, fontSize) => {
  const key = `${char}|${fontSize}`;
  const cached = advanceCache.get(key);
  if (cached !== undefined) return cached;
  let value;
  if (char === ' ') value = fontSize * 0.42;
  else if (/[ilI1.,'’]/.test(char)) value = fontSize * 0.26;
  else if (/[mwMW]/.test(char)) value = fontSize * 0.6;
  else if (/[A-Z0-9]/.test(char)) value = fontSize * 0.52;
  else value = fontSize * 0.46;
  if (advanceCache.size < 4096) advanceCache.set(key, value);
  return value;
};

/* v1.31 英数收口：回归 1.00，英数高度自然落于汉字 0.72–0.80×，粗细与汉字统一。 */
const LATIN_SCALE = 1;

const estimateWordWidth = (word, fontSize, scale = 1) => {
  const key = `${word}|${fontSize}|${scale}`;
  const cached = wordWidthCache.get(key);
  if (cached !== undefined) return cached;
  const body = fontSize * scale;
  /* 词宽要把逐字安全间隙（minSafeGap = 0.1em）一并计入，否则行尾会挤掉最后一个字母。 */
  const value = Array.from(word).reduce(
    (sum, char) => sum + latinCharAdvance(char, body) + 2 + fontSize * 0.1,
    0
  );
  if (wordWidthCache.size < 2048) wordWidthCache.set(key, value);
  return value;
};

const tokenizeParagraph = (paragraph) => {
  const tokens = [];
  let word = '';
  Array.from(String(paragraph)).forEach((char) => {
    if (/[A-Za-z0-9'’.,:\-]/.test(char)) {
      word += char;
      return;
    }
    if (word) {
      tokens.push({ type: 'word', value: word });
      word = '';
    }
    if (char === ' ' || char === '\t') tokens.push({ type: 'space', value: char });
    else tokens.push({ type: 'char', value: char });
  });
  if (word) tokens.push({ type: 'word', value: word });
  return tokens;
};

export function layoutText(input = {}) {
  const benchStart =
    typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  const options = input.options || {};
  const normalized = normalizeInputText(input.text);
  const text = normalized.text;
  const template = input.paperTemplate || {};
  const type = PAPER_TYPE_SET.has(template.type) ? template.type : 'lined';
  const width = Number(options.width) || CANVAS_WIDTH;
  const height = Number(options.height) || CANVAS_HEIGHT;
  const zones = sanitizeZones(input.forbiddenZones);
  const spacing = Number(template.lineSpacing) || (type === 'grid' ? 32 : 36);
  const fontSize = clamp(Number(options.fontSize) || spacing * 1.16, 26, 56);
  const marginX = clamp(Number(options.marginX) || Number(template.marginX) || 78, 26, 150);
  const rightLimit = width - Math.max(24, Math.round(fontSize * 0.7));
  const contentTop = Number(options.contentTop) || computeContentTop(zones, width, height, fontSize);
  const bottomLimit = height - Math.max(22, Math.round(fontSize * 0.55));
  const lineStep = Math.round(
    Number(options.lineStep) || fontSize * (type === 'grid' ? 1.4 : 1.62)
  );
  /* v1.26 逐行贴线：横线纸的每一条下横线由本行真实墨高反推，
     使第 k 行墨迹底边正好落在第 k 条横线上方 2px，行距与横线距 1:1 相等。 */
  const inkBodyEm = 0.95;
  /* 横线纸汉字墨高目标 0.62–0.70 × 行距，据此反推字身 em。 */
  const bodyEm = Math.min(fontSize * 1.09, lineStep * 0.8);
  const ruleInset =
    type === 'lined' || type === 'report' ? Math.round(inkBodyEm * bodyEm + 5.2) : 0;
  const inertia = clamp(Number(options.inertia ?? 0.82), 0, 0.95);
  const jitterGene = clamp(Number(input.humanParams?.jitter ?? 0.35), 0, 1);
  const spacingGene = clamp(Number(input.humanParams?.spacing ?? 0.36), 0, 1);
  /* S4 页级拟人：全部可选字段，缺省为 0 时排版与 v1.21 逐字一致。 */
  const ligatureTendency = clamp(
    Number(input.humanParams?.ligatureTendency ?? input.humanParams?.ligature ?? 0.6),
    0,
    1
  );
  const fontSizeSigma = clamp(Number(input.humanParams?.fontSizeSigma ?? 0), 0, 0.14);
  const strokeCorrelation = clamp(Number(input.humanParams?.strokeCorrelation ?? 0), -0.3, 0.3);
  const spacingSkew = clamp(Number(input.humanParams?.spacingSkew ?? 0), 0, 0.8);
  const extraTrackingEm = clamp(Number(input.humanParams?.extraTrackingEm ?? 0), 0, 0.6);
  const sizeBias = clamp(Number(input.humanParams?.sizeBias ?? 1), 0.8, 1.2);
  const lineEndCompress = clamp(Number(input.humanParams?.lineEndCompress ?? 0), 0, 0.12);
  const baselineRho = clamp(Number(input.humanParams?.baselineRho ?? 0), 0, 0.95);
  const baselineSigmaEm = clamp(Number(input.humanParams?.baselineSigma ?? 0), 0, 0.12);
  const wristArcPx = clamp(Number(input.humanParams?.wristArcPx ?? 1.5), 0.5, 5);
  const wristArcJitter = clamp(Number(input.humanParams?.wristArcJitter ?? 0), 0, 0.8);
  const lineEndLift = clamp(Number(input.humanParams?.lineEndLift ?? 0), -0.05, 0.05);
  const fatigueDriftRate = clamp(Number(input.humanParams?.fatigueDrift ?? 0), -0.15, 0.15);
  const inkBreath = clamp(Number(input.humanParams?.inkBreath ?? 0.05), 0, 0.08);
  const microErrorRate = clamp(Number(input.humanParams?.microErrorRate ?? 0), 0, 0.03);
  /* S4.6 行气低通：相邻 3–5 字的随机倾角走 AR(1)，rho ≥0.78 时不再忽高忽低。 */
  const rotationRho = clamp(Number(input.humanParams?.rotationRho ?? 0), 0, 0.95);
  /* v1.30 手腕行气：一阶自回归系数与漂移状态，ρ=0.86 时相邻字竖摆强相关。 */
  const wristRho = clamp(Number(input.humanParams?.wristRho ?? 0.86), 0, 0.95);
  let wristDrift = 0;
  /* S4.6 紧凑行气：W4 收窄基础步进与字距波动，常规墨隙稳定在 0.06–0.12em。 */
  const advanceBase = clamp(Number(input.humanParams?.advanceBase ?? 0.9), 0.78, 1.05);
  const spacingWave = clamp(Number(input.humanParams?.spacingWave ?? 0.15), 0, 0.2);
  const variantDiversity = clamp(Number(input.humanParams?.variantDiversity ?? 0), 0, 1);
  /* S4.5 字间牵丝总闸：显式 0 时任何相邻字都不再画悬浮横线；缺省则沿用旧行为。 */
  const ligatureRateRaw = input.humanParams?.interCharLigatureRate;
  const strictLigature = ligatureRateRaw !== undefined && ligatureRateRaw !== null;
  const interCharLigatureRate = clamp(Number(ligatureRateRaw ?? 0), 0, 1);
  const widthScale = clamp(Number(input.humanParams?.widthScale ?? 1), 0.8, 1.2);
  const heightScale = clamp(Number(input.humanParams?.heightScale ?? 1), 0.8, 1.2);
  const inkLoad = clamp(Number(input.brushParams?.inkLoad ?? 0.78), 0, 1);
  const profileDensity = clamp(Number(input.sampleProfile?.inkDensity ?? 0.5), 0, 1);
  const slantGene = clamp(
    Number(input.handwritingGenes?.slantDeg ?? input.humanParams?.slantDeg) || 0,
    -15,
    15
  );
  const aspectGene = clamp(Number(input.handwritingGenes?.aspectRatio) || 1, 0.85, 1.3);
  const shoulderGene = clamp(
    Number(input.handwritingGenes?.shoulderAngleDeg ?? input.humanParams?.shoulderAngleDeg) || 0,
    0,
    10
  );
  const latinSlantGene = clamp(
    Number(input.handwritingGenes?.latinSlantDeg ?? input.humanParams?.latinSlantDeg) || 0,
    -24,
    24
  );
  const compactGene = clamp(
    Number(input.handwritingGenes?.centerCompactness ?? input.humanParams?.centerCompactness) || 1,
    0.82,
    1.18
  );
  const leftRightGene = clamp(Number(input.handwritingGenes?.leftRightBias) || 0, -0.1, 0.1);
  const realGlyphBank = input.realGlyphBank || {};
  const recentVariants = new Map();
  const recentChars = [];
  const airStrokeEnabled = clamp(Number(input.humanParams?.airStroke ?? 0.6), 0, 1) >= 0.5;
  const rng = makeRandom(options.seed ?? 20261208);

  let slopeWalk = type === 'blank' ? 0.35 : 0;
  let rotationWalk = 0;
  /* AR(1) 行气基线：逐行一阶平滑游走，模拟真实手写“缓坡式”行基线。 */
  let baselineWalk = 0;
  const linesPerPage = Math.max(1, Math.floor((bottomLimit - contentTop) / lineStep));
  const createLineState = (index, paragraphStart) => {
    if (paragraphStart) slopeWalk *= 0.32;
    else slopeWalk = clamp(slopeWalk + (rng() - 0.5) * 1.5, -2.4, 2.4);
    if (baselineSigmaEm > 0) {
      if (paragraphStart) baselineWalk *= 0.45;
      /* v1.26 横线纸：行气基线游走幅度收到 ±0.02em，墨底才能稳定贴线。 */
      const walkLimit = fontSize * (type === 'lined' ? 0.008 : 0.055);
      baselineWalk = clamp(
        baselineRho * baselineWalk +
          gaussian(rng) * baselineSigmaEm * fontSize * (type === 'lined' ? 0.45 : 1),
        -walkLimit,
        walkLimit
      );
    }
    return {
      index,
      slope: type === 'blank' ? slopeWalk : 0,
      baseline: type === 'blank' ? 0 : (rng() - 0.5) * 2.2 + baselineWalk,
      breathing: type === 'blank' ? (rng() - 0.5) * 2.6 : (rng() - 0.5) * (type === 'lined' ? 0.12 : 1.2),
      marginShift: type === 'blank' ? (rng() - 0.5) * 7 : (rng() - 0.5) * 2,
      phase: rng() * Math.PI * 2,
      wristCycle: 4 + Math.floor(rng() * 3),
      /* 逐行手腕弧度强度抖动：让行内基线残差呈真实分布而非固定正弦。 */
      arcScale:
        wristArcJitter > 0
          ? clamp(1 + gaussian(rng) * wristArcJitter, 0.05, 1.9)
          : 1
    };
  };

  const pages = [{ index: 0, glyphs: [], lines: [] }];
  let page = pages[0];
  let lineIndex = 0;
  let col = 0;
  let lineState = createLineState(0, true);
  let x = marginX + lineState.marginShift;
  let lineInkRight = marginX;
  const minSafeGap = fontSize * 0.1;
  let previousNeat = 0.76;
  let previousAesthetic = 0.7;
  let previousChar = '';
  let previousKind = '';
  const inertiaSeries = [];

  const currentLineTop = () => contentTop + lineIndex * lineStep + lineState.breathing;
  const currentRuleY = () => contentTop + lineIndex * lineStep + ruleInset;

  const newPage = () => {
    page = { index: pages.length, glyphs: [], lines: [] };
    pages.push(page);
    lineIndex = 0;
    col = 0;
    lineState = createLineState(0, false);
    x = marginX + lineState.marginShift;
    lineInkRight = marginX;
    rotationWalk = 0;
  };

  const newLine = (paragraphStart) => {
    lineIndex += 1;
    col = 0;
    lineState = createLineState(lineIndex, paragraphStart);
    x = marginX + lineState.marginShift;
    lineInkRight = marginX;
    rotationWalk = 0;
    if (currentLineTop() + fontSize * 1.4 > bottomLimit) newPage();
  };

  const collides = (box) =>
    zones.some((zone) => {
      const padded = {
        x: zone.x - 1.5,
        y: zone.y - 1.5,
        width: zone.width + 3,
        height: zone.height + 3
      };
      return rectIntersectionArea(box, padded) > 0.01;
    });

  const currentLineLimit = () => {
    const top = currentLineTop();
    const bottom = top + lineStep;
    let limit = rightLimit;
    zones.forEach((zone) => {
      const verticalOverlap = zone.y < bottom && zone.y + zone.height > top;
      if (verticalOverlap && zone.x > marginX + fontSize * 2) {
        limit = Math.min(limit, zone.x - Math.max(6, fontSize * 0.18));
      }
    });
    return limit;
  };

  const placeChar = (char, sourceIndex, tokenChars = null, tokenIndex = -1) => {
    const kind =
      PUNCTUATION[char] ||
      (/[0-9]/.test(char) ? 'digit' : /[A-Za-z]/.test(char) ? 'latin' : 'cjk');
    const isNoStart = NO_LINE_START.test(char);
    const isPunct = ['period', 'comma', 'semicolon', 'colon', 'exclaim', 'question', 'quote', 'bracket'].includes(kind);
    const inlinePunct =
      isPunct &&
      /[.,:\-]/.test(char) &&
      (tokenChars
        ? isInlineTokenPunctuation(tokenChars, tokenIndex)
        : (previousKind === 'latin' || previousKind === 'digit') && isInlineTokenPunctuation(`${previousChar}${char}X`, 1));
    const formulaProtected = FORMULA_SYMBOLS.test(char) && char !== '-';
    const pageProgress = clamp(lineIndex / linesPerPage, 0, 1);

    let sizeScale;
    if (type === 'grid') {
      const strokes = estimateStrokeCount(char);
      const base = strokes <= 5 ? 0.8 : strokes >= 12 ? 1.16 : 1;
      sizeScale = clamp(base + (rng() - 0.5) * 0.14, 0.7, 1.26);
    } else if (isPunct) {
      sizeScale = kind === 'period' ? 0.46 : 0.56;
    } else if (kind === 'digit' || kind === 'latin') {
      /* v1.28 英数放大：墨高抬到汉字墨高的 0.82–0.86，不再比汉字矮一截。 */
      sizeScale = LATIN_SCALE;
    } else {
      sizeScale = clamp(1 + (rng() - 0.5) * 0.14 + (1 - previousNeat) * 0.06, 0.88, 1.12);
      /* v1.26 横线纸：字身抬到 0.62–0.70 × 行距，字高离散收紧到 ±5%，保证墨底贴线。 */
      if (type === 'lined' || type === 'report') {
        sizeScale = clamp(1.13 + (rng() - 0.5) * 0.02, 1.09, 1.18);
      }
    }

    /* 对数正态字号微扰：与笔画数弱正相关；疲劳漂移按页内低频衰减/增长。 */
    if (fontSizeSigma > 0 && !formulaProtected && kind === 'cjk') {
      const strokeTerm = (estimateStrokeCount(char) - 8) * strokeCorrelation * 0.004;
      sizeScale *= clamp(Math.exp(gaussian(rng) * fontSizeSigma + strokeTerm), 0.97, 1.03);
    }
    if (fatigueDriftRate !== 0 && kind === 'cjk' && !formulaProtected) {
      sizeScale *= 1 - fatigueDriftRate * pageProgress;
    }
    if (sizeBias !== 1 && kind === 'cjk' && !formulaProtected) {
      sizeScale *= sizeBias;
    }

    let glyphFont = fontSize * sizeScale;
    const latinLike = kind === 'digit' || kind === 'latin';
    if (type === 'lined' && !formulaProtected) {
      const cap = lineStep * 0.8;
      if (glyphFont > cap) glyphFont = cap;
    }
    const aspectRoot = Math.sqrt(aspectGene);
    const nearLineEnd =
      kind === 'cjk' && !formulaProtected && x + fontSize * 2.8 > currentLineLimit();
    /* 同字多样性：三种正交几何变体，配合变体轮换显著降低同页同字墨迹 IoU。 */
    let variantSlot = 0;
    let shapeScaleX = 1;
    let shapeScaleY = 1;
    let variantRotation = 0;
    if (variantDiversity > 0 && kind === 'cjk' && !formulaProtected) {
      variantSlot = Math.floor(rng() * 3);
      shapeScaleX = [0.965, 1, 1.04][variantSlot];
      shapeScaleY = [1.035, 1, 0.96][variantSlot];
      variantRotation = [-1.9, 0.3, 2.3][variantSlot] * variantDiversity;
    }
    if (nearLineEnd) {
      shapeScaleX *= 1 - lineEndCompress * 0.5;
      shapeScaleY *= 1 - lineEndCompress * 0.35;
    }
    const boxW =
      (kind === 'cjk'
        ? (glyphFont / aspectRoot) * widthScale
        : inlinePunct
          ? Math.max(latinCharAdvance(char, fontSize) * 0.34, glyphFont * 0.08)
          : latinLike
            ? Math.max(latinCharAdvance(char, glyphFont), glyphFont * 0.32)
            : glyphFont) * shapeScaleX;
    const boxH =
      (kind === 'cjk'
        ? glyphFont * aspectRoot * heightScale
        : latinLike
          ? glyphFont * 1.04
          : glyphFont) * shapeScaleY;
    if (kind === 'cjk' && x + boxW > currentLineLimit() && x > marginX + fontSize * 0.6) {
      newLine(false);
    }

    const targetNeat = 0.62 + profileDensity * 0.1 + (rng() - 0.5) * 0.5;
    const targetAesthetic = 0.6 + profileDensity * 0.08 + (rng() - 0.5) * 0.54;
    let neat = inertia * previousNeat + (1 - inertia) * targetNeat;
    let aesthetic = inertia * previousAesthetic + (1 - inertia) * targetAesthetic;
    if (['。', '！', '？', '\n', '；'].includes(previousChar)) {
      neat = neat * 0.55 + 0.76 * 0.45;
      aesthetic = aesthetic * 0.55 + 0.72 * 0.45;
    }
    previousNeat = clamp(neat, 0, 1);
    previousAesthetic = clamp(aesthetic, 0, 1);

    let advance;
    if (type === 'grid') {
      advance = fontSize * 1.16;
    } else if (isPunct && !inlinePunct) {
      /* v1.21 标点呼吸：前距 0.10em + 后距 0.36em；收口标点后距减半，避免“》”后出现怪异大空隙。 */
      const afterEm = CLOSING_PUNCT.test(char)
        ? PUNCTUATION_RHYTHM.afterEm * 0.42
        : PUNCTUATION_RHYTHM.afterEm;
      advance = fontSize * (PUNCTUATION_RHYTHM.beforeEm + afterEm);
    } else if (inlinePunct) {
      /* 词内小数点/千分位逗号：随英数字身同步放大，仍保持紧凑。 */
      advance = latinCharAdvance(char, glyphFont) * 0.42;
    } else if (latinLike) {
      /* v1.30：直接采用字库真实比例宽度，仅做 0.96 轻收，消除 v1.29 的硬挤压。 */
      advance = latinCharAdvance(char, glyphFont) * 0.96;
    } else if (type === 'blank') {
      advance = fontSize * (1.02 + (rng() - 0.5) * 0.1 + spacingGene * 0.05);
    } else {
      advance =
        fontSize *
        (advanceBase +
          spacingWave * Math.sin(col * 0.62 + lineState.phase) +
          (rng() - 0.5) * 0.05 +
          spacingGene * 0.05);
    }
    /* 右偏字距弹性：多数紧凑、少量自然拉宽，形成真实长尾。 */
    if (spacingSkew > 0 && !isPunct && !latinLike && !formulaProtected) {
      advance += fontSize * spacingSkew * Math.pow(rng(), 2.2) * 0.16;
    }
    if (extraTrackingEm > 0 && kind === 'cjk' && !formulaProtected && !isPunct) {
      advance += fontSize * extraTrackingEm;
    }
    if (nearLineEnd) advance *= 1 - lineEndCompress;
    if (x + advance * 1.22 > currentLineLimit()) advance *= 0.86;

    const ligatureCandidate =
      !strictLigature || interCharLigatureRate > 0
        ? ligatureTendency > 0 &&
          col > 0 &&
          kind === 'cjk' &&
          previousKind === 'cjk' &&
          LIGATURE_WORDS.some((word) => word.endsWith(previousChar + char))
        : false;
    const ligature = ligatureCandidate && rng() < ligatureTendency;
    const isComplex = ['cjk'].includes(kind) && estimateStrokeCount(char) >= 11;
    const probeBelow = type !== 'grid' && ['lined', 'report'].includes(type) && isComplex ? 5 : 0;

    let offsetY = 0;
    if (kind === 'period') offsetY = fontSize * 0.3;
    if (kind === 'comma') offsetY = fontSize * 0.34;
    if (formulaProtected) offsetY = 0;

    const realPool = Array.isArray(realGlyphBank[char]) ? realGlyphBank[char] : null;
    let realVariant = 0;
    if (realPool?.length) {
      const recent = recentVariants.get(char) || [];
      let candidate = Math.floor(rng() * realPool.length);
      if (realPool.length > 1) {
        const blocked = new Set(recent.slice(-4));
        if (char === previousChar) blocked.add(recent[recent.length - 1]);
        let guard = 0;
        while (blocked.has(candidate) && guard < realPool.length) {
          candidate = (candidate + 1) % realPool.length;
          guard += 1;
        }
      }
      realVariant = candidate;
      recentVariants.set(char, [...recent.slice(-4), candidate]);
    }
    const inkBox =
      realPool?.[realVariant]?.inkBox ||
      (isPunct && !inlinePunct
        ? { left: 0.1, right: 0.62, top: 0.2, bottom: 0.8 }
        : inlinePunct
          ? { left: 0.42, right: 0.58, top: 0.2, bottom: 0.8 }
          : latinLike
          ? {
              left: 0,
              right: clamp(
                (advance - minSafeGap - (ligature ? advance * 0.12 : 0)) / Math.max(1, boxW),
                0.05,
                1
              ),
              top: 0.08,
              bottom: 0.92
            }
          : { left: 0.06, right: 0.94, top: 0.06, bottom: 0.94 });
    const strictInkGap = !(previousKind === 'latin' && kind === 'latin');

    let placed = false;
    let guard = 0;
    let finalX = x;
    let finalY = currentLineTop() + offsetY;
    let finalW = boxW;
    let finalH = boxH + probeBelow;

    while (!placed && guard < 200) {
      guard += 1;
      const y = currentLineTop() + offsetY + clamp(lineState.baseline, -1, 1);
      if (y + finalH > bottomLimit) {
        newPage();
        finalX = x;
        continue;
      }
      const inkLeft = finalX + inkBox.left * finalW;
      const inkRight = finalX + inkBox.right * finalW;
      const requiredGap = strictInkGap ? minSafeGap : 0;
      if (inkLeft < lineInkRight + requiredGap) {
        finalX += lineInkRight + requiredGap - inkLeft;
        continue;
      }
      if (inkRight > currentLineLimit()) {
        /* v1.21 行首避头点：标点优先悬挂在本行右缘留白，绝不落到下一行行首。 */
        const canHang =
          isNoStart &&
          col > 0 &&
          finalX + finalW <= width - 0.5 &&
          inkRight <= width - 1 &&
          !collides({ x: finalX, y, width: finalW, height: finalH });
        if (!canHang) {
          newLine(false);
          finalX = x;
          continue;
        }
      }
      const slopeOffset =
        (finalX + finalW / 2 - marginX) * Math.tan((lineState.slope * Math.PI) / 180);
      const arc =
        Math.sin(((col % lineState.wristCycle) / lineState.wristCycle) * Math.PI * 2) *
        wristArcPx *
        lineState.arcScale *
        /* v1.26 横线纸收紧手腕竖摆，墨底残差才能压进 ±1.2px。 */
        (type === 'lined' ? 0.12 : 1);
      /* 行末上飘 / 微沉：随行内水平进度线性累积，W2 上飘、W4 微沉。 */
      const progress = clamp(
        (finalX - marginX) / Math.max(1, currentLineLimit() - marginX),
        0,
        1
      );
      const liftY = formulaProtected ? 0 : lineEndLift * fontSize * progress;
      /* v1.30 连续手腕行气：字形级竖摆改为一阶自回归漂移（rho 0.86），
         沿横线向右形成连贯走势，取代逐字独立乱抖。 */
      const microAmp =
        (1.2 + jitterGene * 4) * (1 - previousNeat * 0.6) * (type === 'lined' ? 0.06 : 1);
      wristDrift = wristRho * wristDrift + (rng() - 0.5) * microAmp * (1 - wristRho);
      const micro = formulaProtected ? 0 : wristDrift;
      const candidate = {
        x: finalX,
        y: y + slopeOffset + arc + liftY + micro,
        width: finalW,
        height: finalH
      };
      if (!collides(candidate)) {
        finalY = candidate.y;
        lineInkRight = inkRight;
        placed = true;
        break;
      }
      finalX += Math.max(7, Math.round(fontSize * 0.26));
      if (finalX + finalW > currentLineLimit()) {
        newLine(false);
        finalX = x;
      }
    }

    if (!placed) {
      newPage();
      finalX = marginX;
      finalY = currentLineTop() + offsetY;
    }

    const geneTilt = formulaProtected
      ? 0
      : kind === 'cjk'
        ? -shoulderGene * 0.22
        : latinLike
          ? latinSlantGene * 0.42
          : 0;
    const rotationRandom = formulaProtected
      ? 0
      : clamp((rng() - 0.5) * (1 - previousNeat) * 3.6, -1.8, 1.8);
    let clumpCount = 0;
    for (let index = recentChars.length - 1; index >= 0; index -= 1) {
      if (recentChars[index] === char) clumpCount += 1;
    }
    const clumpScale = 1 + Math.min(0.022, clumpCount * 0.011);
    const clumpPressure = 1 + Math.min(0.06, clumpCount * 0.03);
    const clumpCenter = Math.min(0.8, clumpCount * 0.4);
    /* 可选拟人微误：硬上限 3%，只做极小角度/基线偏移，可通过滑杆归零撤销。 */
    const microError =
      microErrorRate > 0 && !formulaProtected && !isPunct && rng() < microErrorRate;
    let rotation =
      lineState.slope * 0.7 +
      slantGene * 0.35 +
      geneTilt +
      rotationRandom +
      clumpCount * 0.9 +
      variantRotation +
      (ligature ? 1.2 : 0) +
      (microError ? (rng() - 0.5) * 3.2 : 0);
    if (rotationRho > 0 && !formulaProtected) {
      rotationWalk = rotationRho * rotationWalk + (1 - rotationRho) * rotation;
      rotation = rotationWalk;
    }
    if (formulaProtected) rotation = 0;
    rotation = clamp(rotation, -1.2, 1.2);
    if (microError) {
      finalY = clamp(finalY + (rng() - 0.5) * 1.6, contentTop, bottomLimit - finalH);
    }
    /* v1.28 英数左缘保险：行首数字绝不压到纸张左边距之外。 */
    if (latinLike && finalX < marginX) finalX = marginX;
    /* v1.28 统一贴线：汉字与英数同锚 lineBottomY - 2px，限幅放宽到 ±3.2px 收敛标准差；
       标点按字盒底边贴线，杜绝逗号、分号悬在行中上部。 */
    if (ruleInset > 0 && !formulaProtected) {
      if (kind === 'cjk' || latinLike) {
        const descender = /[gjpqy]/.test(char) ? 0.16 : 0;
        /* 英数墨底比 inkBox.bottom 略低，补 0.09em 的系统性偏移后与汉字同线。 */
        const bottomFrac = inkBox.bottom - (kind === 'cjk' ? 0 : 0.02);
        const inkBottomNow = finalY + (bottomFrac - descender) * boxH;
        /* 汉字只修正 75% 保留呼吸感；英数按实测偏移完全贴线。 */
        const limit = kind === 'cjk' ? 3.2 : 9;
        finalY += clamp(currentRuleY() - 2 - inkBottomNow, -limit, limit) * (kind === 'cjk' ? 0.75 : 1);
      } else if (isPunct && !inlinePunct) {
        /* 标点按字盒底边完全贴线（不再限幅到 6px），逗号、分号稳稳坐在下横线左下角。 */
        finalY += clamp(currentRuleY() - 0.2 - (finalY + finalH), -14, 14);
      }
    }
    const inkRhythm = clamp(
      0.94 +
        Math.sin((inertiaSeries.length + 1) * 0.41) * inkBreath -
        fatigueDriftRate * 0.35 * pageProgress +
        (inertiaSeries.length % 21 === 0 ? -0.035 : 0),
      0.88,
      1
    );
    const previousGlyph = page.glyphs[page.glyphs.length - 1];
    const pairGap = previousGlyph ? finalX - (Number(previousGlyph.inkRight) || finalX) : Infinity;
    /* S4.5：显式牵丝闸门下，只有“真实高频双字词 + 极近间距 + 汉字对汉字”才允许贴底细丝；标点、数字、英文、括号、普通字距一律不再产生悬浮横杠。 */
    const airStroke = strictLigature
      ? interCharLigatureRate > 0 &&
        ligature &&
        kind === 'cjk' &&
        previousKind === 'cjk' &&
        !isPunct &&
        Boolean(previousGlyph) &&
        previousGlyph.lineIndex === lineIndex &&
        !NO_LINE_START.test(previousGlyph.char) &&
        pairGap > 0 &&
        pairGap < fontSize * 0.25
      : airStrokeEnabled &&
        Boolean(previousGlyph) &&
        previousGlyph.lineIndex === lineIndex &&
        !isPunct &&
        !NO_LINE_START.test(previousGlyph.char) &&
        Math.abs(finalX - previousGlyph.inkRight) < fontSize * 0.82;
    const glyph = {
      id: `g-${page.index}-${page.glyphs.length}`,
      char,
      sourceIndex,
      kind,
      pageIndex: page.index,
      x: Math.round(finalX * 10) / 10,
      y: Math.round(finalY * 10) / 10,
      width: Math.round(finalW * 10) / 10,
      height: Math.round(finalH * 10) / 10,
      inkLeft: Math.round((finalX + inkBox.left * finalW) * 10) / 10,
      inkRight: Math.round((finalX + inkBox.right * finalW) * 10) / 10,
      inkTop: Math.round((finalY + inkBox.top * finalH) * 10) / 10,
      inkBottom: Math.round((finalY + inkBox.bottom * boxH) * 10) / 10,
      fontSize: Math.round(glyphFont * 10) / 10,
      advance: Math.round(advance * 10) / 10,
      rotation: Math.round(rotation * 10) / 10,
      scaleX: 1,
      scaleY: 1,
      variant: variantDiversity > 0 && kind === 'cjk' ? variantSlot : Math.floor(rng() * 3),
      realVariant,
      hasRealGlyph: Boolean(realPool?.length),
      neatness: Math.round(previousNeat * 1000) / 1000,
      aesthetic: Math.round(previousAesthetic * 1000) / 1000,
      ligature,
      geneAspect: Math.round(aspectGene * 100) / 100,
      geneShoulder: Math.round(shoulderGene * 10) / 10,
      geneLatinSlant: Math.round(latinSlantGene * 10) / 10,
      geneCompact: Math.round(compactGene * 100) / 100,
      geneLeftRight: Math.round(leftRightGene * 1000) / 1000,
      geneSlant: Math.round(slantGene * 10) / 10,
      lineIndex,
      col,
      probeBelow,
      inkAlpha: Math.round(clamp((0.66 + inkLoad * 0.2 + (1 - previousNeat) * 0.08 + rng() * 0.04) * inkRhythm * clumpPressure, 0.66, 0.98) * 1000) / 1000,
      inkRhythm: Math.round(inkRhythm * 1000) / 1000,
      antiClumpPhase: clumpCount,
      clumpScale: Math.round(clumpScale * 1000) / 1000,
      clumpCenter: Math.round(clumpCenter * 100) / 100,
      inlinePunctuation: inlinePunct,
      baselineShift: kind === 'latin' || kind === 'digit' ? Math.round(fontSize * 0.06 * 100) / 100 : 0,
      airStroke,
      microError,
      formulaProtected,
      pageProgress: Math.round(pageProgress * 1000) / 1000,
      slopeDeg: lineState.slope
    };

    page.glyphs.push(glyph);
    recentChars.push(char);
    if (recentChars.length > 5) recentChars.shift();
    page.lines[lineIndex] = page.lines[lineIndex] || [];
    page.lines[lineIndex].push(glyph.id);

    inertiaSeries.push({
      index: inertiaSeries.length,
      char,
      neatness: glyph.neatness,
      aesthetic: glyph.aesthetic
    });

    x = finalX + advance - (ligature ? advance * 0.12 : 0);
    col += 1;
    previousChar = char;
    previousKind = kind;
    return glyph;
  };

  const paragraphs = text.split('\n');
  let sourceIndex = 0;
  paragraphs.forEach((paragraph, paragraphIndex) => {
    if (paragraphIndex > 0) {
      newLine(true);
      previousChar = '\n';
      previousKind = 'cjk';
      sourceIndex += 1;
    }
    const paragraphText = String(paragraph);
    const firstVisible = Array.from(paragraphText).find((char) => !/\s/.test(char)) || '';
    const cjkParagraph = /[\u3400-\u9FFF]/.test(firstVisible);
    if (input.options?.paragraphIndent !== false && cjkParagraph) {
      const indentChars = type === 'grid' ? 2 : 1.85 + rng() * 0.3;
      x = marginX + lineState.marginShift + fontSize * indentChars;
      lineInkRight = x;
    }
    let lastKind = '';
    tokenizeParagraph(paragraph).forEach((token) => {
      if (token.type === 'space') {
        x += fontSize * 0.34;
        col += 1;
        previousChar = ' ';
        previousKind = 'space';
        lastKind = 'space';
        sourceIndex += token.value.length;
        return;
      }
      if (token.type === 'word') {
        const word = token.value;
        const wordChars = Array.from(word);
        const wordWidth = estimateWordWidth(word, fontSize, LATIN_SCALE);
        const lineCapacity = Math.max(fontSize, currentLineLimit() - marginX);
        /* v1.21 连字符智能折行：仅当整词明显超出行宽时才断，短词一律整词下移。 */
        if (
          x + wordWidth > currentLineLimit() &&
          wordChars.includes('-') &&
          wordWidth > lineCapacity * 0.6
        ) {
          let breakAt = -1;
          for (let i = 1; i < wordChars.length - 1; i += 1) {
            if (wordChars[i] === '-') {
              const prefixWidth = estimateWordWidth(
                wordChars.slice(0, i + 1).join(''),
                fontSize,
                LATIN_SCALE
              );
              if (x + prefixWidth <= currentLineLimit()) breakAt = i;
            }
          }
          if (breakAt > 1) {
            for (let i = 0; i <= breakAt; i += 1) {
              placeChar(wordChars[i], sourceIndex + i, wordChars, i);
            }
            sourceIndex += breakAt + 1;
            newLine(false);
            for (let i = breakAt + 1; i < wordChars.length; i += 1) {
              const advance = latinCharAdvance(wordChars[i], fontSize * LATIN_SCALE);
              if (x + advance > currentLineLimit() && x > marginX + fontSize * 0.6) newLine(false);
              placeChar(wordChars[i], sourceIndex, wordChars, i);
              sourceIndex += 1;
            }
            lastKind = 'latin';
            return;
          }
        }
        const forcePerCharWrap = wordWidth > lineCapacity;
        if (!forcePerCharWrap && x + wordWidth > currentLineLimit() && x > marginX + fontSize * 0.6) {
          newLine(false);
        }
        if (lastKind === 'cjk') x += fontSize * 0.14;
        else if (lastKind === 'digit') x += fontSize * 0.14;
        wordChars.forEach((char, index) => {
          if (forcePerCharWrap) {
            const advance = latinCharAdvance(char, fontSize * LATIN_SCALE);
            if (x + advance > currentLineLimit() && x > marginX + fontSize * 0.6) {
              newLine(false);
            }
          }
          placeChar(char, sourceIndex, wordChars, index);
          sourceIndex += 1;
          lastKind = 'latin';
        });
        return;
      }
      const char = token.value;
      const kind = /[0-9]/.test(char)
        ? 'digit'
        : /[A-Za-z]/.test(char)
          ? 'latin'
          : 'cjk';
      if (kind === 'cjk' && (lastKind === 'latin' || lastKind === 'digit')) {
        x += fontSize * 0.14;
      }
      placeChar(char, sourceIndex);
      sourceIndex += char.length;
      lastKind = kind;
    });
  });

  /* v1.21 字序保真：避头避尾只做整字整体携行，绝不交换正字与标点顺序。 */
  const lineRefs = [];
  pages.forEach((page) => {
    const map = new Map();
    page.glyphs.forEach((glyph) => {
      if (!map.has(glyph.lineIndex)) map.set(glyph.lineIndex, []);
      map.get(glyph.lineIndex).push(glyph);
    });
    [...map.keys()]
      .sort((a, b) => a - b)
      .forEach((lineIndex) => lineRefs.push({ page, lineIndex, glyphs: map.get(lineIndex) }));
  });

  const insertAtLineStart = (lineIndex, glyphs) => {
    const target = lineRefs[lineIndex];
    if (!target || !glyphs.length) return;
    target.glyphs.sort((a, b) => a.sourceIndex - b.sourceIndex);
    const shiftBy = glyphs.reduce(
      (sum, glyph) => sum + Math.max(glyph.width, fontSize * 0.5) + fontSize * 0.04,
      0
    ) + Math.max(0, glyphs.length - 1) * 4;
    const lineY = target.glyphs[0]?.y ?? glyphs[0].y;
    target.glyphs.forEach((glyph) => {
      glyph.x += shiftBy;
      glyph.inkLeft += shiftBy;
      glyph.inkRight += shiftBy;
    });
    let cursor = marginX;
    let lastInkRight = -Infinity;
    glyphs.forEach((glyph) => {
      const inkLeftOffset = glyph.inkLeft - glyph.x;
      const inkRightOffset = glyph.inkRight - glyph.x;
      if (lastInkRight > -Infinity) cursor = Math.max(cursor, lastInkRight + 4);
      glyph.x = cursor;
      glyph.inkLeft = cursor + inkLeftOffset;
      glyph.inkRight = cursor + inkRightOffset;
      glyph.y = lineY;
      glyph.pageIndex = target.page.index;
      glyph.lineIndex = target.lineIndex;
      cursor = Math.max(glyph.x + glyph.width, glyph.inkRight) + fontSize * 0.04;
      lastInkRight = glyph.inkRight;
    });
    target.glyphs.push(...glyphs);

    let overflow = target.glyphs
      .filter((glyph) => {
        if (glyph.x + glyph.width > width - 0.5) return true;
        return zones.some(
          (zone) =>
            zone.x < glyph.x + glyph.width &&
            zone.x + zone.width > glyph.x &&
            zone.y < glyph.y + glyph.height &&
            zone.y + zone.height > glyph.y
        );
      })
      .sort((a, b) => a.sourceIndex - b.sourceIndex);
    while (overflow.length && NO_LINE_START.test(overflow[0].char)) {
      const before = target.glyphs
        .filter((glyph) => glyph.sourceIndex < overflow[0].sourceIndex)
        .sort((a, b) => a.sourceIndex - b.sourceIndex)
        .pop();
      if (!before) break;
      overflow = [before, ...overflow];
    }
    if (!overflow.length) return;
    overflow.forEach((glyph) => {
      target.glyphs = target.glyphs.filter((item) => item !== glyph);
    });
    const nextIndex = lineIndex + 1;
    if (lineRefs[nextIndex]) {
      insertAtLineStart(nextIndex, overflow);
    } else {
      target.glyphs.push(...overflow);
    }
  };

  lineRefs.forEach((line, index) => {
    if (index === 0) return;
    let guard = 0;
    while (guard < 6) {
      guard += 1;
      line.glyphs.sort((a, b) => a.sourceIndex - b.sourceIndex);
      const first = line.glyphs[0];
      if (!first || !NO_LINE_START.test(first.char)) break;
      const prev = lineRefs[index - 1];
      prev.glyphs.sort((a, b) => a.sourceIndex - b.sourceIndex);
      const last = prev.glyphs[prev.glyphs.length - 1];
      if (!last) break;

      /* 优先把标点压入上一行右缘留白（不改变任何字序）。 */
      let allowedRight = width - 0.5;
      zones.forEach((zone) => {
        const verticalHit = zone.y < last.y + first.height && zone.y + zone.height > last.y;
        if (verticalHit && zone.x > last.inkRight && zone.x - 1.5 < allowedRight) {
          allowedRight = zone.x - 1.5;
        }
      });
      const available = allowedRight - last.inkRight - fontSize * 0.04;
      if (available >= 4) {
        const scale = Math.min(1, available / Math.max(1, first.width));
        const newWidth = first.width * scale;
        const newHeight = first.height * scale;
        const newX = last.inkRight + fontSize * 0.04;
        const candidate = { x: newX, y: last.y, width: newWidth, height: newHeight };
        if (!collides(candidate) && newX + newWidth <= width - 0.5) {
          const inkWidthSafe = Math.max(2, (first.inkRight - first.inkLeft) * scale);
          first.width = newWidth;
          first.height = newHeight;
          first.x = newX;
          first.y = last.y;
          first.inkLeft = newX + newWidth * 0.1;
          first.inkRight = first.inkLeft + inkWidthSafe;
          first.pageIndex = prev.page.index;
          first.lineIndex = prev.lineIndex;
          prev.glyphs.push(first);
          line.glyphs = line.glyphs.filter((glyph) => glyph !== first);
          if (!line.glyphs.length) break;
          continue;
        }
      }

      /* 无法悬挂：上一行末正字 + 标点按原序整体携行到当前行。 */
      let carryIndex = prev.glyphs.length - 1;
      while (carryIndex >= 0 && NO_LINE_START.test(prev.glyphs[carryIndex].char)) {
        carryIndex -= 1;
      }
      const carry = prev.glyphs[carryIndex];
      if (!carry) break;
      prev.glyphs = prev.glyphs.filter((glyph) => glyph !== carry);
      line.glyphs = line.glyphs.filter((glyph) => glyph !== first);
      insertAtLineStart(index, [carry, first]);
      break;
    }
  });

  /* v1.21 避尾点：左书名号 / 左引号不得孤零零留在行尾，随下一行首字同行。 */
  for (let round = 0; round < 4; round += 1) {
    let moved = 0;
    for (let index = 0; index < lineRefs.length - 1; index += 1) {
      const line = lineRefs[index];
      line.glyphs.sort((a, b) => a.sourceIndex - b.sourceIndex);
      const last = line.glyphs[line.glyphs.length - 1];
      if (last && last.char.length === 1 && NO_LINE_END.test(last.char)) {
        line.glyphs = line.glyphs.filter((glyph) => glyph !== last);
        insertAtLineStart(index + 1, [last]);
        moved += 1;
      }
    }
    if (!moved) break;
  }

  /* 以引用为零真源重建页面字形，彻底消除跨页搬移产生的幽灵字。 */
  pages.forEach((page) => {
    page.glyphs = [];
  });
  const seenGlyphs = new Set();
  lineRefs.forEach((line) => {
    line.glyphs.sort((a, b) => a.sourceIndex - b.sourceIndex);
    line.glyphs.forEach((glyph) => {
      if (seenGlyphs.has(glyph)) return;
      seenGlyphs.add(glyph);
      glyph.pageIndex = line.page.index;
      glyph.lineIndex = line.lineIndex;
      line.page.glyphs.push(glyph);
    });
  });

  const allGlyphs = pages.flatMap((item) => item.glyphs);
  if (text.length >= 2500) {
    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    lastLongLayoutMs = Math.round((now - benchStart) * 10) / 10;
  }
  const gaps = [];
  pages.forEach((item) => {
    const byLine = new Map();
    item.glyphs.forEach((glyph) => {
      if (!byLine.has(glyph.lineIndex)) byLine.set(glyph.lineIndex, []);
      byLine.get(glyph.lineIndex).push(glyph);
    });
    byLine.forEach((list) => {
      list.sort((a, b) => a.x - b.x);
      for (let i = 1; i < list.length; i += 1) gaps.push(list[i].advance);
    });
  });

  return {
    pages,
    pageCount: pages.length,
    glyphCount: allGlyphs.length,
    overlap: measureGlyphOverlaps(pages),
    typography: { ...auditLineStarts(pages), ...auditLineEnds(pages), textIntegrity: verifyTextOrderIntegrity(text, pages) },
    zones,
    inertiaSeries,
    config: {
      type,
      fontSize,
      marginX,
      lineStep,
      ruleStep: lineStep,
      ruleInset,
      ruleTop: contentTop + ruleInset,
      contentTop,
      bottomLimit,
      inertia
    },
    stats: {
      lineSlopeAbsMean: Math.round(mean(allGlyphs.map((glyph) => Math.abs(glyph.slopeDeg))) * 1000) / 1000,
      charGapVariance: Math.round(variance(gaps) * 1000) / 1000,
      fontSizeVariance: Math.round(variance(allGlyphs.map((glyph) => glyph.fontSize)) * 1000) / 1000,
      glyphCount: allGlyphs.length,
      realGlyphHits: allGlyphs.filter((glyph) => glyph.hasRealGlyph).length,
      realGlyphHitRate: allGlyphs.length
        ? Math.round((allGlyphs.filter((glyph) => glyph.hasRealGlyph).length / allGlyphs.length) * 1000) / 10
        : 0,
      composition: {
        cjk: allGlyphs.filter((glyph) => glyph.kind === 'cjk').length,
        latin: allGlyphs.filter((glyph) => glyph.kind === 'latin').length,
        digit: allGlyphs.filter((glyph) => glyph.kind === 'digit').length,
        punctuation: allGlyphs.filter(
          (glyph) => !['cjk', 'latin', 'digit'].includes(glyph.kind)
        ).length
      },
      first10Neatness: Math.round(
        mean(allGlyphs.slice(0, 10).map((glyph) => glyph.neatness)) * 1000
      ) / 1000,
      first10Aesthetic: Math.round(
        mean(allGlyphs.slice(0, 10).map((glyph) => glyph.aesthetic)) * 1000
      ) / 1000,
      pageGlyphCounts: pages.map((item) => item.glyphs.length)
    }
  };
}

/* ---------------- v1.21 行尾避尾点与字序保真审计 ---------------- */

export function auditLineEnds(pages = []) {
  let illegal = 0;
  const samples = [];
  (Array.isArray(pages) ? pages : []).forEach((page) => {
    const lines = new Map();
    (page?.glyphs || []).forEach((glyph) => {
      if (!lines.has(glyph.lineIndex)) lines.set(glyph.lineIndex, []);
      lines.get(glyph.lineIndex).push(glyph);
    });
    lines.forEach((glyphs, lineIndex) => {
      const last = glyphs.slice().sort((a, b) => a.x - b.x).pop();
      if (last && last.char.length === 1 && NO_LINE_END.test(last.char)) {
        illegal += 1;
        if (samples.length < 8) samples.push({ page: page.index, line: lineIndex, char: last.char });
      }
    });
  });
  return { illegalLineEnds: illegal, lineEndSamples: samples };
}

export function verifyTextOrderIntegrity(inputText = '', pages = []) {
  const original = Array.from(normalizeInputText(inputText).text).filter((char) => !/\s/.test(char));
  const glyphs = (Array.isArray(pages) ? pages : [])
    .flatMap((page) => (page?.glyphs || []))
    .filter((glyph) => Number.isFinite(glyph.sourceIndex))
    .sort((a, b) => a.sourceIndex - b.sourceIndex);
  const rendered = glyphs.map((glyph) => glyph.char);
  const length = Math.max(original.length, rendered.length);
  let firstMismatch = null;
  for (let i = 0; i < length; i += 1) {
    if (original[i] !== rendered[i]) {
      firstMismatch = { index: i, expected: original[i] ?? null, actual: rendered[i] ?? null };
      break;
    }
  }
  const matched = original.length === rendered.length && !firstMismatch;
  return {
    rate: matched ? 100 : Math.round((Math.max(0, length - 1) / Math.max(1, length)) * 1000) / 10,
    matched,
    originalCount: original.length,
    renderedCount: rendered.length,
    firstMismatch
  };
}

export function auditLineStarts(pages = []) {
  let illegal = 0;
  const samples = [];
  (Array.isArray(pages) ? pages : []).forEach((page) => {
    const lines = new Map();
    (page?.glyphs || []).forEach((glyph) => {
      if (!lines.has(glyph.lineIndex)) lines.set(glyph.lineIndex, []);
      lines.get(glyph.lineIndex).push(glyph);
    });
    lines.forEach((glyphs, lineIndex) => {
      const first = glyphs.slice().sort((a, b) => a.x - b.x)[0];
      if (first && NO_LINE_START.test(first.char)) {
        illegal += 1;
        if (samples.length < 8) samples.push({ page: page.index, line: lineIndex, char: first.char });
      }
    });
  });
  return {
    illegalLineStarts: illegal,
    checkedPages: Array.isArray(pages) ? pages.length : 0,
    punctuationRhythm: { ...PUNCTUATION_RHYTHM },
    samples
  };
}

/* ---------------- 渲染 ---------------- */

export function renderGlyph(ctx, glyph, options = {}) {
  if (!ctx || !glyph) return;
  const override = options.overrides?.[glyph.id] || {};
  const t = resolveGlyphTransform(glyph, override);
  const ink = options.inkColor || '#26231F';
  const variantOverride = options.variants?.[glyph.id];
  const realVariantIndex =
    variantOverride === undefined ? glyph.realVariant : Number(variantOverride) || 0;

  drawHighResGlyph(
    ctx,
    glyph.char,
    {
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
      rotation: t.rotation
    },
    {
      ...options,
      inkColor: ink,
      inkAlpha: glyph.inkAlpha,
      fontSize: glyph.fontSize,
      sourceIndex: glyph.sourceIndex,
      pageProgress: glyph.pageProgress,
      realVariantIndex,
      genes: {
        shoulderAngleDeg: glyph.geneShoulder,
        slantDeg: glyph.geneSlant,
        centerCompactness: glyph.geneCompact,
        leftRightBias: glyph.geneLeftRight
      }
    }
  );

  if (options.strikes?.has?.(glyph.id)) {
    const centerY = t.y + t.height / 2;
    const rad = (t.rotation * Math.PI) / 180;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = 'rgba(122, 86, 64, 0.4)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(t.x + t.width * 0.12, centerY + Math.sin(rad) * 2);
    ctx.lineTo(t.x + t.width * 0.88, centerY - Math.sin(rad) * 2);
    ctx.stroke();
    ctx.restore();
  }
}

const isCjkCode = (code) => code >= 0x3400 && code <= 0x9fff;
const isLowerLatin = (code) => code >= 0x61 && code <= 0x7a;
const HIGH_EXIT_LATIN = new Set(['o', 'v', 'w', 'r', 'f', 't', 'b']);
const LIFT_AFTER_LATIN = new Set(['g', 'j', 'p', 'q', 's', 'x', 'z']);
const CJK_FLOW_TRIGGERS = new Set(Array.from('的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严'));

/**
 * v3.4 人类连笔习惯引擎（零额外字库体积、预览与 300DPI 完全一致）：
 * - 英文词内小写自然连写牵丝（含高/低出笔锚点与下沉字母自然抬笔）；
 * - 中文同行自然笔势轻牵丝（笔断意连，随行笔速度/工整-日常-赶稿自适应强弱）。
 */
export function drawHumanLigatures(ctx, page, options, detachedIds) {
  if (options.disableLigatures || !Array.isArray(page.glyphs) || page.glyphs.length < 2) return;
  const speed = Number(options.brushParams?.speed ?? 0.6);
  const ligStrength = Math.max(0.24, Math.min(1, (speed - 0.22) / 0.62));
  const ink = options.inkColor || '#26231F';
  const overrides = options.overrides || {};
  const glyphs = page.glyphs;

  ctx.save();
  ctx.globalCompositeOperation = options.composite || 'multiply';
  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < glyphs.length - 1; i += 1) {
    const g1 = glyphs[i];
    const g2 = glyphs[i + 1];
    if (!g1 || !g2 || detachedIds.has(g1.id) || detachedIds.has(g2.id)) continue;
    if (g1.lineIndex !== undefined && g2.lineIndex !== undefined && g1.lineIndex !== g2.lineIndex) continue;
    /* 严格校验原文索引连续：绝不跨空格或标点错误连笔！ */
    if (g1.sourceIndex !== undefined && g2.sourceIndex !== undefined && g2.sourceIndex !== g1.sourceIndex + 1) continue;

    const c1 = String(g1.char || '').charAt(0);
    const c2 = String(g2.char || '').charAt(0);
    if (!c1 || !c2) continue;
    const code1 = c1.charCodeAt(0);
    const code2 = c2.charCodeAt(0);

    const t1 = resolveGlyphTransform(g1, overrides[g1.id] || {});
    const t2 = resolveGlyphTransform(g2, overrides[g2.id] || {});
    const dyLine = Math.abs((t2.y + t2.height * 0.5) - (t1.y + t1.height * 0.5));
    const dxGap = t2.x - (t1.x + t1.width);
    if (dyLine > t1.height * 0.34 || dxGap < -t1.width * 0.35 || dxGap > t1.width * 0.45) continue;

    const hash = Math.abs(Math.imul((g1.sourceIndex || i) + 17, 2654435761) ^ (code1 * 31 + code2));

    // 1) 英文词内小写自然连写（严格同词内、跳过下沉抬笔字母与少量自然换气）
    if (isLowerLatin(code1) && isLowerLatin(code2)) {
      if (LIFT_AFTER_LATIN.has(c1) && (hash % 100) < 76) continue;
      if ((hash % 100) > Math.round(74 + ligStrength * 20)) continue;

      const highExit = HIGH_EXIT_LATIN.has(c1);
      const x1 = t1.x + t1.width * (highExit ? 0.76 : 0.78);
      const y1 = t1.y + t1.height * (highExit ? 0.50 : 0.70);
      const x2 = t2.x + t2.width * 0.22;
      const y2 = t2.y + t2.height * (HIGH_EXIT_LATIN.has(c2) ? 0.54 : 0.64);
      const cx = (x1 + x2) * 0.5;
      const cy = Math.max(y1, y2) + t1.height * (highExit ? 0.035 : 0.08);

      ctx.globalAlpha = Math.max(0.72, Math.min(0.95, (g1.inkAlpha ?? 0.98) * (0.76 + ligStrength * 0.18)));
      ctx.lineWidth = Math.max(0.72, t1.height * 0.034);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(cx, cy, x2, y2);
      ctx.stroke();
      continue;
    }

    /* v3.5：中文笔画已通过连续墨迹直接重构保持 100% 真实连贯笔势，不再叠加人工字间斜线。 */
  }
  ctx.restore();
}

export function renderLayoutPage(ctx, page, options = {}) {
  if (!ctx || !page) return;
  const detachedIds = options.detachedIds || new Set();
  page.glyphs.forEach((glyph) => {
    if (detachedIds.has(glyph.id)) return;
    renderGlyph(ctx, glyph, options);
  });
  drawHumanLigatures(ctx, page, options, detachedIds);
  (options.floating || []).forEach((item) => {
    if (item.pageIndex !== page.index) return;
    renderGlyph(ctx, item, options);
  });
}
