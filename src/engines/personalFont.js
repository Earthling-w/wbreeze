/**
 * 写清风 · WBreeze v3.2 个人矢量字库与真迹多态加载器
 *
 * - 主字库 WBreeze-W4-Personal.woff2：3,768 中文（中轴骨架 + 结节贯通 + Chaikin 样条 +
 *   0.5mm 变宽笔锋）+ 94 W4 个人风格手写 ASCII（中英数笔锋完全统一）。
 * - 多态字库 WBreeze-W4-Variants.woff2：573 高频中英数字符 × 2 套干净零错字自然行笔变体
 *   （PUA 码位确定性轮换，绝无横格线残影与 OCR 错字）。
 */

import variantData from '../assets/fonts/WBreeze-W4-Variants.json';

const fontModules = import.meta.glob('../assets/fonts/WBreeze-W4-Personal.woff2', {
  query: '?url',
  import: 'default'
});
const variantFontModules = import.meta.glob('../assets/fonts/WBreeze-W4-Variants.woff2', {
  query: '?url',
  import: 'default'
});

const variantLookup = variantData?.variants || {};
const realCharSet = new Set(variantData?.realChars || []);

export const PERSONAL_FONT_FAMILY = 'WBreeze-W4-Personal';
export const VARIANT_FONT_FAMILY = 'WBreeze-W4-Variants';
export const WRITER_FONT_FAMILY = {
  w1: 'WBreeze-W1-Real',
  w2: 'WBreeze-W2-Real',
  w3: 'WBreeze-W3-Real',
  w4: 'WBreeze-W4-Personal'
};

const fontModuleKeys = Object.keys(fontModules);
const familyKey = (family) => {
  const suffixWoff2 = `${family}.woff2`;
  return fontModuleKeys.find((key) => key.endsWith(suffixWoff2)) || null;
};

const loadedFamilies = new Set();
const pending = new Map();
let activeWriter = 'w4';
let cachedPersonalStack = '';
let cachedVariantStack = '';
const invalidateStackCache = () => {
  cachedPersonalStack = '';
  cachedVariantStack = '';
};

export function hasPersonalFontAsset(writerId = 'w4') {
  return Boolean(familyKey(WRITER_FONT_FAMILY[writerId] || ''));
}

export function getActivePersonalWriter() {
  return activeWriter;
}

export function getActivePersonalFamily() {
  const family = WRITER_FONT_FAMILY[activeWriter];
  return family && loadedFamilies.has(family) ? family : PERSONAL_FONT_FAMILY;
}

export function isPersonalFontReady(writerId) {
  if (writerId) {
    const family = WRITER_FONT_FAMILY[writerId];
    return Boolean(family && loadedFamilies.has(family));
  }
  return loadedFamilies.has(getActivePersonalFamily());
}

/**
 * 字体回退链：当前书写者个人字库 → W4 v3.0 全量矢量字库 → 楷体兜底。
 */
export function getActivePersonalFontStack() {
  if (cachedPersonalStack) return cachedPersonalStack;
  const family = WRITER_FONT_FAMILY[activeWriter];
  const chain = [];
  if (family && loadedFamilies.has(family)) chain.push(`"${family}"`);
  if (loadedFamilies.has(PERSONAL_FONT_FAMILY) && family !== PERSONAL_FONT_FAMILY) {
    chain.push(`"${PERSONAL_FONT_FAMILY}"`);
  }
  chain.push('"KaiTi"', '"STKaiti"', 'serif');
  cachedPersonalStack = chain.join(', ');
  return cachedPersonalStack;
}

async function loadWriterFont(writerId) {
  const family = WRITER_FONT_FAMILY[writerId] || '';
  const key = familyKey(family);
  if (!key) return false;
  if (loadedFamilies.has(family)) return true;
  if (pending.has(family)) return pending.get(family);
  if (typeof document === 'undefined' || !document.fonts) return false;
  const task = (async () => {
    try {
      const url = await fontModules[key]();
      const face = new FontFace(family, `url(${url})`, {
        style: 'normal',
        weight: '400',
        display: 'block'
      });
      await face.load();
      document.fonts.add(face);
      loadedFamilies.add(family);
      invalidateStackCache();
      return true;
    } catch (error) {
      console.warn(`[WBreeze] ${family} 加载失败，回退 W4 字库`, error);
      return false;
    } finally {
      pending.delete(family);
    }
  })();
  pending.set(family, task);
  return task;
}

/**
 * 切换书写者并加载其个人矢量字库与多态变体字库，缺失时平滑回退 W4。
 */
export async function ensurePersonalFont(writerId = 'w4') {
  activeWriter = WRITER_FONT_FAMILY[writerId] ? writerId : 'w4';
  invalidateStackCache();
  const [own] = await Promise.all([
    loadWriterFont(activeWriter),
    loadWriterFont('w4'),
    ensureVariantFont()
  ]);
  return own || loadWriterFont('w4');
}

/* ---------------- v3.0 干净零错字一字多形（中英数通用） ---------------- */

let variantFontReady = false;
let variantPending = null;

export function hasVariantFont() {
  return Object.keys(variantFontModules).length > 0 && Boolean(variantData);
}

export function isVariantFontReady() {
  return variantFontReady;
}

export function getVariantFontStack() {
  if (!variantFontReady) return getActivePersonalFontStack();
  if (!cachedVariantStack) {
    cachedVariantStack = `"${VARIANT_FONT_FAMILY}", ${getActivePersonalFontStack()}`;
  }
  return cachedVariantStack;
}

/** 该字是否拥有真迹学习记录（用于 realGlyphHitRate 实测）。 */
export function hasRealGlyph(char) {
  return realCharSet.has(String(char)[0]);
}

/** 真迹命中率：返回 0–1，按非空白字符统计。 */
export function computeRealGlyphHitRate(text) {
  const chars = Array.from(String(text || '')).filter((ch) => !/\s/.test(ch));
  if (!chars.length || !realCharSet.size) return 0;
  const hit = chars.filter((ch) => realCharSet.has(ch)).length;
  return hit / chars.length;
}

export function getVariantMeta() {
  return {
    ready: variantFontReady,
    version: variantData?.version || '3.0.0',
    chars: Object.keys(variantLookup).length,
    realChars: realCharSet.size,
    glyphs: variantData?.totalVariantGlyphs || 0
  };
}

export async function ensureVariantFont() {
  if (variantFontReady) return true;
  if (!hasVariantFont()) return false;
  if (variantPending) return variantPending;
  if (typeof document === 'undefined' || !document.fonts) return false;
  const key = Object.keys(variantFontModules)[0];
  variantPending = (async () => {
    try {
      const url = await variantFontModules[key]();
      const face = new FontFace(VARIANT_FONT_FAMILY, `url(${url})`, {
        style: 'normal',
        weight: '400',
        display: 'block'
      });
      await face.load();
      document.fonts.add(face);
      variantFontReady = true;
      invalidateStackCache();
      return true;
    } catch (error) {
      console.warn('[WBreeze] 变体字库加载失败，保持单字形渲染', error);
      return false;
    } finally {
      variantPending = null;
    }
  })();
  return variantPending;
}

/** 同一字符最近一次选中的变体，保证连续出现时绝不重复同一字形。 */
const lastVariantPick = new Map();

/**
 * 为字符挑选一个干净自然变体（PUA 码位）。返回空串表示使用主字库原字形。
 * 3 态轮换（主字形 + 2 套自然行笔变体），覆盖高频汉字及 A-Z / a-z / 0-9。
 */
export function pickVariantChar(char, seed = 0) {
  if (!variantFontReady) return '';
  const base = String(char)[0];
  const pool = variantLookup[base];
  if (!pool || !pool.length) return '';
  const candidates = ['', ...pool];
  const last = lastVariantPick.get(base);
  let index = Math.abs((Math.imul(Number(seed) || 0, 2654435761) ^ base.codePointAt(0)) % candidates.length);
  if (candidates.length > 1 && candidates[index] === last) {
    index = (index + 1) % candidates.length;
  }
  const picked = candidates[index];
  lastVariantPick.set(base, picked);
  return picked;
}

/** 重置轮换状态（新页面/新文档时调用，保证起点稳定）。 */
export function resetVariantCycle() {
  lastVariantPick.clear();
}
