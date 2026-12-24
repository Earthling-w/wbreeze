/**
 * 写清风 · WBreeze — S0 语料摄入（离线开发工具）
 *
 * 流程：HEIC →（Python 预处理为 PNG）→ 本脚本读取 PNG →
 *   摆正 → 剥红笔 → 匀光 → 抑透字 → 连通域切片 → 行聚类 → 质量门控 → 分档统计
 *
 * 设计要点：
 * 1. 只做「统计与分档」，不落盘单字位图（体积不可控）；单字库在 S2 用转写校正后构建。
 * 2. 每页统计结果落 page-stats 缓存，支持断点续跑（473 页可分多次跑完）。
 * 3. 全部复用 src/engines 的真实函数，不重写任何像素逻辑。
 *
 * 用法：
 *   node scripts/corpus/ingest.mjs --limit 2 --writers 4      # 冒烟
 *   node scripts/corpus/ingest.mjs                            # 全量
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { decodePng, encodePng } from './png.mjs';
import { planSplit, assignTrainBucket, classifySlice, pageTier, evaluateS0Gates } from './split.mjs';
import {
  autoDetectOrientation90,
  detectSkewAngleFromGray,
  normalizeIllumination,
  removeRedLines,
  rotateImageData90,
  toGrayscale
} from '../../src/engines/paperEngine.js';
import {
  extractGlyphComponents,
  extractGlyphSlices,
  clusterSlicesByLine,
  evaluateSliceQuality,
  mergeAdjacentRadicals
} from '../../src/engines/handwritingEngine.js';

const parseArgs = (argv) => {
  const args = { limit: 0, writers: [], force: false, cache: true, preview: 0, rotate: 0 };
  argv.forEach((item) => {
    if (item.startsWith('--limit=')) args.limit = Number(item.split('=')[1]) || 0;
    else if (item.startsWith('--writers=')) args.writers = item.split('=')[1].split(',').filter(Boolean);
    else if (item === '--force') args.force = true;
    else if (item === '--no-cache') args.cache = false;
    else if (item.startsWith('--preview=')) args.preview = Number(item.split('=')[1]) || 0;
    else if (item.startsWith('--rotate=')) args.rotate = Number(item.split('=')[1]) || 0;
    else if (item.startsWith('--files=')) args.files = item.split('=')[1].split(',').filter(Boolean);
  });
  return args;
};

/** 生成缩略预览（仅用于人工核对摆正方向与墨迹，不参与统计）。 */
const savePreview = (image, filePath, maxSide = 760) => {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(image.height - 1, Math.round(y / scale));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(image.width - 1, Math.round(x / scale));
      const source = (sy * image.width + sx) * 4;
      const target = (y * width + x) * 4;
      data[target] = image.data[source];
      data[target + 1] = image.data[source + 1];
      data[target + 2] = image.data[source + 2];
      data[target + 3] = 255;
    }
  }
  fs.writeFileSync(filePath, encodePng({ width, height, data }));
};

const median = (list) => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const percentile = (list, ratio) => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * ratio)));
  return sorted[index];
};

const round = (value, digits = 3) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};

/** 透字抑制的"弱对比"上限：数值越小越轻。手写墨迹偏淡时必须调轻，否则会连浅墨一起抹掉。 */
const WEAK_CONTRAST = (() => {
  const arg = process.argv.find((item) => item.startsWith('--weak='));
  const value = arg ? Number(arg.split('=')[1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : 64;
})();

/* 每位书写者的摆正策略：mode = auto/force/off，steps = 1（顺时针）/ 3（逆时针）。
   由预览图目视确认后固定，避免逐页误判。 */
const ORIENT_CONFIG_PATH = path.join('scripts', 'corpus', 'writer-orientation.json');const ORIENT_CONFIG = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(ORIENT_CONFIG_PATH, 'utf8'));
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
})();

/** 单页处理：全部使用引擎真实实现。 */
function processPage(page, bytes, previewPath = '', override = null) {
  const timings = {};
  let mark = performance.now();
  const lap = (key) => {
    const now = performance.now();
    timings[key] = Math.round(now - mark);
    mark = now;
  };

  let rawImage = decodePng(bytes);
  const originalWidth = rawImage.width;
  const originalHeight = rawImage.height;
  lap('decode');

  const orientation = autoDetectOrientation90(rawImage);
  const policy = ORIENT_CONFIG[page.writer] || { mode: 'auto', steps: 1, threshold: 0.25 };
  const overrideSteps = Number(override?.rotate) === 1 || Number(override?.rotate) === 3 ? Number(override.rotate) : 0;
  const applied = overrideSteps
    ? true
    : policy.mode === 'force'
      ? true
      : policy.mode === 'off'
        ? false
        : orientation.rotate && orientation.confidence >= policy.threshold;
  let steps = applied ? overrideSteps || policy.steps : 0;
  let image = applied ? rotateImageData90(rawImage, steps) : rawImage;
  lap('orient');

  const gray = toGrayscale(image);
  const skew = detectSkewAngleFromGray(gray, image.width, image.height);
  lap('skew');

  /* 顺序说明：先剥红/蓝批注（依赖色相），再进灰度域做匀光与透字抑制。
     若先 normalizeIllumination 会灰度化，红笔信息即丢失。 */
  const analyze = (input) => {
    const inkOnly = removeRedLines(input);
    const normalized = normalizeIllumination(inkOnly, { strength: 0.85 });
    const cleaned = { data: normalized.data, width: input.width, height: input.height };
    const sliced = extractGlyphSlices(cleaned, { size: 96, limit: 360, weakContrast: WEAK_CONTRAST });
    const clustered = clusterSlicesByLine(sliced);
    const scored = evaluateSliceQuality(sliced);
    /* 切片池按"字高下限"过滤，标点天然被丢弃；单独统计小尺寸连通域作为标点/符号覆盖量。 */
    const comps = extractGlyphComponents(cleaned);
    const mergedForPunct = mergeAdjacentRadicals(
      comps.components,
      median(comps.components.map((component) => component.height)) || 1
    );
    const compMedian = median(mergedForPunct.map((component) => component.height)) || 1;
    return {
      cleaned,
      slices: sliced,
      rows: clustered,
      quality: scored,
      punctComponents: mergedForPunct.filter((component) => component.height < compMedian * 0.42).length
    };
  };

  let result = analyze(image);
  lap('pipeline');

  /* 方向兜底：正常横排页"每行平均切片数"通常在 12–30；低于 6 说明方向判错（漏转或转反）。
     此时在 0°/顺时针/逆时针三者中重试，取每行切片数最高者，避免整页统计失真。 */
  let directionFixed = false;
  const densityOf = (value) => value.slices.length / Math.max(1, value.rows.length);
  if (policy.mode !== 'off' && densityOf(result) < 6) {
    const candidates = [0, 1, 3].filter((candidate) => candidate !== steps);
    candidates.forEach((candidate) => {
      const alt = analyze(candidate ? rotateImageData90(rawImage, candidate) : rawImage);
      if (densityOf(alt) > densityOf(result)) {
        result = alt;
        steps = candidate;
        image = candidate ? rotateImageData90(rawImage, candidate) : rawImage;
        directionFixed = true;
      }
    });
  }

  const slices = result.slices;
  const rows = result.rows;
  const quality = result.quality;
  const cleaned = result.cleaned;
  const punctComponents = result.punctComponents;
  if (previewPath) savePreview(cleaned, previewPath);

  const heights = slices.map((slice) => Number(slice.sourceHeight) || 0).filter(Boolean);
  const medianHeight = median(heights) || 1;
  const classes = { cjk: 0, latinDigit: 0, punct: 0 };
  slices.forEach((slice) => {
    const bucket = classifySlice(slice, medianHeight);
    classes[bucket] = (classes[bucket] || 0) + 1;
  });
  const inks = quality.entries.map((entry) => entry.inkRatio).filter((value) => Number.isFinite(value));

  return {
    writer: page.writer,
    file: page.file,
    width: originalWidth,
    height: originalHeight,
    sourceEdge: page.edgeScore,
    sourceLuma: page.meanLuma,
    orientation: {
      rotate: Boolean(orientation.rotate),
      confidence: round(orientation.confidence, 2),
      applied,
      steps,
      directionFixed,
      horizontalScore: round(orientation.horizontalScore, 2),
      verticalScore: round(orientation.verticalScore, 2)
    },
    skewDeg: round(skew?.angle ?? 0, 2),
    rawComponents: slices.rawComponentCount || 0,
    mergedComponents: slices.mergedComponentCount || 0,
    prunedFragments: slices.prunedFragments || 0,
    sliceCount: slices.length,
    high: quality.high,
    review: quality.review,
    noise: quality.noise,
    highRate: slices.length ? round(quality.high / slices.length) : 0,
    classes,
    medianSliceHeight: Math.round(medianHeight * 10) / 10,
    inkMedian: round(median(inks)),
    inkP90: round(percentile(inks, 0.9)),
    lineCount: rows.length,
    slicesPerLine: rows.length ? round(slices.length / rows.length, 2) : 0,
    punctComponents,
    timings
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = process.cwd();
  const cacheRoot = path.join(root, 'handing', '_corpus_cache');
  const manifestPath = path.join(cacheRoot, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error(`缺少 ${manifestPath}，请先运行 python scripts/corpus/prepare-heic.py`);
    process.exitCode = 1;
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  let pages = manifest.pages.filter((page) => !args.writers.length || args.writers.includes(page.writer));
  if (args.files?.length) pages = pages.filter((page) => args.files.includes(path.parse(page.file).name));
  if (args.limit) pages = pages.slice(0, args.limit);

  const statsDir = path.join(cacheRoot, 'page-stats');
  fs.mkdirSync(statsDir, { recursive: true });

  const started = performance.now();
  const stats = [];
  let processed = 0;
  let cached = 0;

  pages.forEach((page, index) => {
    const writerDir = path.join(statsDir, `w${page.writer}`);
    fs.mkdirSync(writerDir, { recursive: true });
    const statPath = path.join(writerDir, `${path.parse(page.file).name}.json`);
    if (args.cache && !args.force && fs.existsSync(statPath)) {
      stats.push(JSON.parse(fs.readFileSync(statPath, 'utf8')));
      cached += 1;
      return;
    }
    const pngPath = path.join(cacheRoot, page.png.split('/').join(path.sep));
    if (!fs.existsSync(pngPath)) {
      stats.push({ ...page, error: 'PNG 缺失' });
      return;
    }
    try {
      let previewPath = '';
      if (args.preview && processed < args.preview) {
        const previewDir = path.join(cacheRoot, '_preview');
        fs.mkdirSync(previewDir, { recursive: true });
        previewPath = path.join(previewDir, `w${page.writer}-${path.parse(page.file).name}.png`);
      }
      const record = processPage(page, fs.readFileSync(pngPath), previewPath, { rotate: args.rotate });
      record.tier = pageTier(record);
      fs.writeFileSync(statPath, JSON.stringify(record));
      stats.push(record);
      processed += 1;
    } catch (error) {
      stats.push({ ...page, error: String(error?.message || error) });
    }
    if ((index + 1) % 5 === 0 || index === pages.length - 1) {
      const elapsed = ((performance.now() - started) / 1000).toFixed(1);
      console.log(`[${index + 1}/${pages.length}] 新算 ${processed} 复用 ${cached} 用时 ${elapsed}s`);
    }
  });

  const valid = stats.filter((item) => !item.error);
  const split = planSplit(valid.map((item) => ({ writer: item.writer, file: item.file })));
  const splitIndex = new Map();
  split.blind.forEach((page) => splitIndex.set(`${page.writer}|${page.file}`, 'blind'));
  split.val.forEach((page) => {
    const key = `${page.writer}|${page.file}`;
    if (!splitIndex.has(key)) splitIndex.set(key, 'val');
  });
  split.train.forEach((page) => splitIndex.set(`${page.writer}|${page.file}`, 'train'));

  /* W4 的 A 档页按确定性页序取前 70% 进 Train-A。 */
  const w4TierA = split.ordered.filter((page) => {
    const record = valid.find((item) => item.writer === page.writer && item.file === page.file);
    return page.writer === '4' && record?.tier === 'A';
  });
  const w4TierACut = Math.ceil(w4TierA.length * 0.7);

  const enriched = valid.map((item) => {
    const bucket = splitIndex.get(`${item.writer}|${item.file}`) || 'train';
    const w4TierAIndex = w4TierA.findIndex((page) => page.file === item.file);
    return {
      ...item,
      split: bucket,
      bucket: bucket === 'train' ? assignTrainBucket(item, { w4TierAIndex, w4TierACut }) : bucket
    };
  });

  const gates = evaluateS0Gates(enriched);
  const bucketCount = enriched.reduce((acc, item) => {
    acc[item.bucket] = (acc[item.bucket] || 0) + 1;
    return acc;
  }, {});
  const errors = stats.filter((item) => item.error);
  const report = {
    generatedAt: new Date().toISOString(),
    maxSide: manifest.maxSide,
    pages: enriched.length,
    errors: errors.map((item) => ({ writer: item.writer, file: item.file, error: item.error })),
    elapsedSeconds: Math.round((performance.now() - started) / 100) / 10,
    split: {
      perWriter: split.perWriter,
      val: split.val.length,
      blind: split.blind.length,
      train: split.train.length,
      bucketCount
    },
    gates,
    avgPerPageMs: enriched.length
      ? Math.round(enriched.reduce((sum, item) => sum + (item.timings?.slices || 0), 0) / enriched.length)
      : 0,
    pages_detail: enriched
  };
  const reportPath = path.join(cacheRoot, 's0-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 1));

  console.log('\n=== S0 结果 ===');
  console.log(`页数 ${report.pages}，异常 ${report.errors.length}，耗时 ${report.elapsedSeconds}s`);
  console.log(`切分：Train ${report.split.train} / Val ${report.split.val} / Blind ${report.split.blind}`);
  console.log(`归属：${JSON.stringify(bucketCount)}`);
  console.log(`分档：A ${gates.tiers.A} / B ${gates.tiers.B} / C ${gates.tiers.C}`);
  console.log(
    `切片：总 ${gates.totals.slices}（汉字 ${gates.totals.cjk} / 数字字母 ${gates.totals.latinDigit} / 标点 ${gates.totals.punct}）`
  );
  console.log(`待复核+拦截率 ${gates.reviewRate}%`);
  gates.gates.forEach((gate) => {
    console.log(`${gate.pass ? '✅' : '❌'} ${gate.label} → 实测 ${gate.value}`);
  });
  console.log(`报告：${reportPath}`);
  if (!gates.pass) process.exitCode = 2;
}

main();
