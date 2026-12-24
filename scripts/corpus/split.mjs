/**
 * 写清风 · WBreeze — 语料切分与分档规则（纯函数，可单测、可复算）
 * S0 阶段：确定性按页切分（严禁按字切分）+ 页面分档 + 四类字符启发式归类。
 */

export const WRITER_IDS = ['1', '2', '3', '4'];

/** FNV-1a 32bit：只用于稳定排序，不用于任何加密语义。 */
export function stableHash(value) {
  const text = String(value ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

const pageKey = (page) => `${page.writer}|${page.file}`;

/**
 * 确定性页序：同一批输入无论文件系统枚举顺序如何，结果恒定。
 */
export function orderPages(entries = []) {
  return [...entries].sort((a, b) => {
    const ha = stableHash(pageKey(a));
    const hb = stableHash(pageKey(b));
    if (ha !== hb) return ha - hb;
    return pageKey(a).localeCompare(pageKey(b));
  });
}

/**
 * 按页切分 Train / Val / Blind。
 * - Val 下限取「每人 15%」，但不得少于 Blind 需求（每人 10 页盲测），否则盲测包凑不满 40 页。
 * - Blind 必须是 Val 的子集，且与训练集零交集。
 */
export function planSplit(entries = [], options = {}) {
  const valRatio = Number(options.valRatio ?? 0.15);
  const blindPerWriter = Math.max(1, Math.round(Number(options.blindPerWriter ?? 10)));
  const ordered = orderPages(entries);
  const byWriter = new Map();
  ordered.forEach((page) => {
    const list = byWriter.get(page.writer) || [];
    list.push(page);
    byWriter.set(page.writer, list);
  });

  const val = [];
  const blind = [];
  const train = [];
  const perWriter = {};

  [...byWriter.keys()].sort().forEach((writer) => {
    const list = byWriter.get(writer);
    const ratioCount = Math.ceil(list.length * valRatio);
    const valCount = Math.min(list.length, Math.max(ratioCount, Math.min(blindPerWriter, list.length)));
    const valPages = list.slice(0, valCount);
    const blindCount = Math.min(valPages.length, blindPerWriter);
    val.push(...valPages);
    blind.push(...valPages.slice(0, blindCount));
    train.push(...list.slice(valCount));
    perWriter[writer] = {
      pages: list.length,
      val: valPages.length,
      blind: blindCount,
      train: list.length - valCount,
      valRatio: Math.round((valPages.length / Math.max(1, list.length)) * 1000) / 1000
    };
  });

  return { val, blind, train, perWriter, ordered };
}

/**
 * 切片字符类启发式归类（无转写时的粗分，S2 阶段用真实转写校正）。
 * 依据：相对中位字高的高度、宽高比、墨量占比。
 */
export function classifySlice(slice, medianHeight) {
  const height = Number(slice?.sourceHeight) || Number(slice?.height) || 0;
  const width = Number(slice?.sourceWidth) || Number(slice?.width) || 0;
  const ink = Number(slice?.inkRatio) || 0;
  const reference = Math.max(1, Number(medianHeight) || 1);
  const relative = height / reference;
  const ratio = width / Math.max(1, height);
  if (relative < 0.42) return 'punct';
  if (relative < 0.75 && ink < 0.07 && ratio > 1.3) return 'punct';
  if (relative >= 0.55 && ratio >= 0.55) return 'cjk';
  if (relative >= 0.42 && ratio < 0.55) return 'latinDigit';
  return 'punct';
}

/**
 * 页面分档：影响后续是否进入单字切片主源。
 */
export function pageTier(stats, options = {}) {
  const aMinSlices = Number(options.aMinSlices ?? 40);
  const aMinHighRate = Number(options.aMinHighRate ?? 0.55);
  const bMinSlices = Number(options.bMinSlices ?? 12);
  const bMinHighRate = Number(options.bMinHighRate ?? 0.3);
  const slices = Number(stats?.sliceCount) || 0;
  const highRate = Number(stats?.highRate) || 0;
  if (slices >= aMinSlices && highRate >= aMinHighRate) return 'A';
  if (slices >= bMinSlices && highRate >= bMinHighRate) return 'B';
  return 'C';
}

/**
 * 训练集归属：W2 全部 + W3 A 档 + W4 前 70% A 档 → Train-A；W1 全部 + W4 其余 → Train-B。
 */
export function assignTrainBucket(page, context = {}) {
  const stats = page?.stats || page || {};
  const tier = stats.tier || 'C';
  if (page.writer === '1') return 'train-b';
  if (page.writer === '2') return tier === 'C' ? 'train-b' : 'train-a';
  if (page.writer === '3') return tier === 'A' ? 'train-a' : 'train-b';
  if (page.writer === '4') return tier === 'A' && context.w4TierAIndex < context.w4TierACut ? 'train-a' : 'train-b';
  return 'train-b';
}

const ratio = (part, total) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);

/**
 * S0 验收门槛计算（A 档页数、四类切片数、复核率）。
 */
export function evaluateS0Gates(pages = [], options = {}) {
  const aTierMin = Number(options.aTierMin ?? 300);
  const perClassMin = Number(options.perClassMin ?? 100);
  const reviewLimit = Number(options.reviewLimit ?? 15);
  const totals = { pages: pages.length, slices: 0, high: 0, review: 0, noise: 0, cjk: 0, latinDigit: 0, punct: 0 };
  const tiers = { A: 0, B: 0, C: 0 };
  const perWriter = {};
  pages.forEach((page) => {
    const stats = page.stats || page || {};
    tiers[stats.tier] = (tiers[stats.tier] || 0) + 1;
    totals.slices += Number(stats.sliceCount) || 0;
    totals.high += Number(stats.high) || 0;
    totals.review += Number(stats.review) || 0;
    totals.noise += Number(stats.noise) || 0;
    const classes = stats.classes || {};
    totals.cjk += Number(classes.cjk) || 0;
    totals.latinDigit += Number(classes.latinDigit) || 0;
    totals.punct += Math.max(Number(classes.punct) || 0, Number(stats.punctComponents) || 0);
    const writer = (perWriter[page.writer] = perWriter[page.writer] || {
      pages: 0,
      A: 0,
      B: 0,
      C: 0,
      slices: 0,
      cjk: 0,
      latinDigit: 0,
      punct: 0
    });
    writer.pages += 1;
    writer[stats.tier] = (writer[stats.tier] || 0) + 1;
    writer.slices += Number(stats.sliceCount) || 0;
    writer.cjk += Number(classes.cjk) || 0;
    writer.latinDigit += Number(classes.latinDigit) || 0;
    writer.punct += Math.max(Number(classes.punct) || 0, Number(stats.punctComponents) || 0);
  });
  const reviewRate = ratio(totals.review + totals.noise, totals.slices);
  const gates = [
    { id: 'a-tier', label: `A 档页 ≥ ${aTierMin}`, value: tiers.A || 0, limit: aTierMin, pass: (tiers.A || 0) >= aTierMin },
    {
      id: 'cjk-slices',
      label: `汉字切片 ≥ ${perClassMin}`,
      value: totals.cjk,
      limit: perClassMin,
      pass: totals.cjk >= perClassMin
    },
    {
      id: 'latin-slices',
      label: `数字/字母切片 ≥ ${perClassMin}`,
      value: totals.latinDigit,
      limit: perClassMin,
      pass: totals.latinDigit >= perClassMin
    },
    {
      id: 'punct-slices',
      label: `标点切片 ≥ ${perClassMin}`,
      value: totals.punct,
      limit: perClassMin,
      pass: totals.punct >= perClassMin
    },
    { id: 'review-rate', label: `待复核+拦截率 < ${reviewLimit}%`, value: reviewRate, limit: reviewLimit, pass: reviewRate < reviewLimit }
  ];
  return { totals, tiers, perWriter, reviewRate, gates, pass: gates.every((gate) => gate.pass) };
}
