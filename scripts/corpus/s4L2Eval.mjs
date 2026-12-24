/**
 * 写清风 · WBreeze — S4 按书写者分层的 L2 页面评测
 *
 * 口径：
 * - 生成侧：三篇内置基准文本拼接至 ≥10 页，每位书写者取前 10 页，跑真实 layoutText。
 * - 目标侧：S0 缓存中的 Val/Blind 79 页（与训练零重叠），用与 S1 相同的 pageMetrics 复算页级中位数。
 * - KS 门槛 = S1「人 vs 人」D 中位数 × 0.6（baseline-summary.json）。
 * - 行距按每人 S1 实测 lineGapEm 铺纸（纸面属性，非引擎参数），故 lineGap 仅作纸面一致性核验。
 *
 * 用法：
 *   node scripts/corpus/s4L2Eval.mjs
 *   node scripts/corpus/s4L2Eval.mjs --quick   # 只复用缓存的目标分布，快速出表
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { decodePng } from './png.mjs';
import { classifySlice } from './split.mjs';
import { fixed, ksStatistic, medianOfList, pageMetrics, quantile } from './metrics.mjs';
import { readOrientConfig, prepareForSlices } from './pipeline.mjs';
import { autoDetectOrientation90, rotateImageData90 } from '../../src/engines/paperEngine.js';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../../src/engines/paperEngine.js';
import { layoutText } from '../../src/engines/layoutEngine.js';
import { TEST_TEXTS } from '../../src/data/testTexts.js';
import { WRITER_PRESETS } from '../../src/data/writerPresets.js';

const CACHE_ROOT = path.join('handing', '_corpus_cache');
const VAL_CACHE = path.join(CACHE_ROOT, 's4-val-page-metrics.json');
const OUT_CSV = path.join(CACHE_ROOT, 's4-l2-metrics.csv');
const BROWSER_JSON = path.join(CACHE_ROOT, '_preview', 's4-browser-metrics.json');
const TARGET_PAGES = 10;
const FONT_SIZE = 34;

const args = new Set(process.argv.slice(2));
const QUICK = args.has('--quick');

const median = (list) => medianOfList(list);
const p50 = (list) => quantile(list, 0.5);
const mean = (list) => (list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : 0);

const readBaselineRows = () => {
  const csv = fs.readFileSync(path.join(CACHE_ROOT, 'baseline-distribution.csv'), 'utf8');
  const lines = csv.trim().split(/\r?\n/);
  const header = lines[0].split(',');
  return lines.slice(1).map((line) => {
    const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((cell) => cell.replace(/,$/, ''));
    const row = {};
    header.forEach((key, index) => {
      row[key] = String(cells[index] ?? '').replace(/^"|"$/g, '');
    });
    ['n', 'p5', 'p50', 'p95', 'mean', 'std', 'skew'].forEach((key) => {
      row[key] = Number(row[key]) || 0;
    });
    return row;
  });
};

const findRow = (rows, writer, metric, cohort = 'primary', klass = 'all') =>
  rows.find(
    (row) =>
      row.writer === String(writer) &&
      row.metric === metric &&
      row.cohort === cohort &&
      row.class === klass
  ) || null;

/* ---------------- 目标侧：Val 页级样本（真实复算，零训练泄漏） ---------------- */
function loadValPageSamples() {
  if (fs.existsSync(VAL_CACHE)) {
    const cached = JSON.parse(fs.readFileSync(VAL_CACHE, 'utf8'));
    if (cached?.pages?.length) return cached;
  }
  if (QUICK) {
    console.warn('未找到 s4-val-page-metrics.json，--quick 无法复算目标侧，改为读取 baseline CSV 分位带。');
    return null;
  }
  const report = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 's0-report.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 'manifest.json'), 'utf8'));
  const pngMap = new Map(manifest.pages.map((page) => [`${page.writer}|${page.file}`, page.png]));
  const val = report.pages_detail
    .filter((page) => (page.split === 'val' || page.split === 'blind') && !page.error)
    .map((page) => ({ ...page, png: pngMap.get(`${page.writer}|${page.file}`) }))
    .filter((page) => page.png);
  const orient = readOrientConfig();
  const pages = [];
  val.forEach((page, index) => {
    const pngPath = path.join(CACHE_ROOT, page.png.split('/').join(path.sep));
    if (!fs.existsSync(pngPath)) return;
    const raw = decodePng(fs.readFileSync(pngPath));
    const orientation = autoDetectOrientation90(raw);
    const policy = orient[page.writer] || { mode: 'auto', steps: 1, threshold: 0.25 };
    const applied =
      policy.mode === 'force'
        ? true
        : policy.mode === 'off'
          ? false
          : orientation.rotate && orientation.confidence >= policy.threshold;
    const image = applied ? rotateImageData90(raw, policy.steps) : raw;
    const prepared = prepareForSlices(image);
    const metrics = pageMetrics(prepared);
    const classes = { cjk: [], latinDigit: [], punct: [] };
    prepared.slices.forEach((slice) => {
      if (!slice.sourceWidth || !slice.sourceHeight) return;
      classes[classifySlice(slice, metrics.medianHeight)].push(slice);
    });
    const lineGapEm = median(metrics.lineGaps);
    pages.push({
      writer: String(page.writer),
      file: page.file,
      tier: page.tier,
      slicesPerLine: Number(page.slicesPerLine) || 0,
      heightToLine:
        lineGapEm > 0 ? median(metrics.glyphHeights) / (lineGapEm * metrics.medianHeight) : 0,
      charGap: median(metrics.gaps),
      lineGap: lineGapEm,
      baselineRms: median(metrics.baselineRms),
      fontDrift: metrics.drift,
      ligatureRate: metrics.ligatureRate,
      inkCoverage: median(metrics.inkRatios),
      lowSample: metrics.cleanCount < 30,
      /* 原始样本：供字形级 / 字对级 / 行级 KS 使用，避免页级中位数的方差失真。 */
      samples: {
        heightToLine: lineGapEm
          ? classes.cjk.map(
              (slice) => slice.sourceHeight / (lineGapEm * metrics.medianHeight)
            )
          : [],
        charGap: metrics.gaps,
        lineGap: metrics.lineGaps,
        baselineRms: metrics.baselineRms,
        relativeStrokeWidth: metrics.relativeThickness
      }
    });
    if ((index + 1) % 10 === 0 || index === val.length - 1) {
      console.log(`[目标侧 ${index + 1}/${val.length}] 已复算 ${pages.length} 页`);
    }
  });
  const payload = {
    generatedAt: new Date().toISOString(),
    cohort: 'val+blind (79 pages, zero train leakage)',
    pages
  };
  fs.writeFileSync(VAL_CACHE, `${JSON.stringify(payload, null, 1)}\n`);
  return payload;
}

/* ---------------- 生成侧 ---------------- */
function buildBenchmarkText() {
  const block = [TEST_TEXTS.A.text, TEST_TEXTS.B.text, TEST_TEXTS.C.text].join('\n\n');
  return Array.from({ length: 4 }, () => block).join('\n\n');
}

function pageLevelMetrics(page, layout) {
  const glyphs = page.glyphs || [];
  const cjkGlyphs = glyphs.filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char));
  const lines = new Map();
  glyphs.forEach((glyph) => {
    if (!lines.has(glyph.lineIndex)) lines.set(glyph.lineIndex, []);
    lines.get(glyph.lineIndex).push(glyph);
  });
  const orderedLines = [...lines.entries()].sort((a, b) => a[0] - b[0]);
  const fonts = cjkGlyphs.map((glyph) => glyph.fontSize).filter(Boolean);
  const medianFont = median(fonts) || FONT_SIZE;

  const gaps = [];
  let ligaturePairs = 0;
  let pairCount = 0;
  orderedLines.forEach(([, list]) => {
    const ordered = list.slice().sort((a, b) => a.x - b.x);
    for (let i = 1; i < ordered.length; i += 1) {
      if (!/[\u3400-\u9FFF]/.test(ordered[i].char) || !/[\u3400-\u9FFF]/.test(ordered[i - 1].char)) {
        continue;
      }
      gaps.push((ordered[i].inkLeft - ordered[i - 1].inkRight) / medianFont);
      pairCount += 1;
      if (ordered[i].ligature) ligaturePairs += 1;
    }
  });

  const lineTops = orderedLines.map(([, list]) => median(list.map((glyph) => glyph.y)));
  const lineGapsPx = [];
  for (let i = 1; i < lineTops.length; i += 1) lineGapsPx.push(lineTops[i] - lineTops[i - 1]);

  const baselineRms = [];
  orderedLines.forEach(([, list]) => {
    const cjkList = list.filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char));
    if (cjkList.length < 3) return;
    const points = cjkList.map((glyph) => [
      glyph.x + glyph.width / 2,
      (glyph.inkTop + glyph.inkBottom) / 2
    ]);
    const meanX = mean(points.map((point) => point[0]));
    const meanY = mean(points.map((point) => point[1]));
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
    baselineRms.push(Math.sqrt(sumSq / points.length) / medianFont);
  });

  const quarter = Math.max(1, Math.round(orderedLines.length * 0.25));
  const driftOf = (pick) => {
    const head = mean(
      orderedLines
        .slice(0, quarter)
        .flatMap(([, list]) => list.filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char)).map(pick))
    );
    const tail = mean(
      orderedLines
        .slice(-quarter)
        .flatMap(([, list]) => list.filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char)).map(pick))
    );
    return head ? tail / head : 1;
  };

  /* 同字多样性：同页重复字的三元指纹差异率（variant / rotation / fontSize）。 */
  const byChar = new Map();
  glyphs.forEach((glyph) => {
    if (!/[\u3400-\u9FFF]/.test(glyph.char)) return;
    if (!byChar.has(glyph.char)) byChar.set(glyph.char, []);
    byChar.get(glyph.char).push(glyph);
  });
  let diversityPairs = 0;
  let diversityDifferent = 0;
  byChar.forEach((list) => {
    if (list.length < 2) return;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        diversityPairs += 1;
        const a = `${list[i].variant}|${list[i].rotation.toFixed(1)}|${list[i].fontSize.toFixed(1)}`;
        const b = `${list[j].variant}|${list[j].rotation.toFixed(1)}|${list[j].fontSize.toFixed(1)}`;
        if (a !== b) diversityDifferent += 1;
      }
    }
  });

  return {
    pageIndex: page.index,
    lineCount: orderedLines.length,
    glyphCount: glyphs.length,
    heightToLine: layout.config.lineStep
      ? median(cjkGlyphs.map((glyph) => glyph.height)) / layout.config.lineStep
      : 0,
    charGap: median(gaps),
    lineGap: medianFont ? layout.config.lineStep / medianFont : 0,
    baselineRms: median(baselineRms),
    fontDrift: driftOf((glyph) => glyph.fontSize),
    inkDrift: driftOf((glyph) => glyph.inkAlpha),
    ligatureRate: pairCount ? ligaturePairs / pairCount : 0,
    sameCharDiversity: diversityPairs ? diversityDifferent / diversityPairs : 1,
    inlinePunctuationViolations: 0,
    samples: {
      heightToLine: cjkGlyphs.map((glyph) => glyph.fontSize / Math.max(1, layout.config.lineStep)),
      charGap: gaps,
      lineGap: lineGapsPx.map((value) => value / medianFont),
      baselineRms
    }
  };
}

function generateWriterPages(preset) {
  const text = buildBenchmarkText();
  const lineSpacing = Math.round(FONT_SIZE * preset.lineGapEm);
  const layout = layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing, marginX: 78 },
    forbiddenZones: [],
    brushParams: preset.brush,
    humanParams: preset.human,
    handwritingGenes: {
      ...preset.genes,
      slantDeg: 4,
      shoulderAngleDeg: 6,
      centerCompactness: 1.02,
      leftRightBias: 0.02,
      aspectRatio: 1
    },
    options: {
      fontSize: FONT_SIZE,
      lineStep: lineSpacing,
      seed: 20261208 + Number(preset.id.slice(1)),
      inertia: 0.82
    }
  });
  const pages = layout.pages.slice(0, TARGET_PAGES).map((page) => pageLevelMetrics(page, layout));
  const integrity = layout.typography.textIntegrity;
  return {
    layout,
    pages,
    hard: {
      overlapArea: layout.overlap.area,
      overlapRate: layout.overlap.rate,
      illegalLineStarts: layout.typography.illegalLineStarts,
      illegalLineEnds: layout.typography.illegalLineEnds,
      textIntegrityRate: integrity?.rate ?? 0
    }
  };
}

/* ---------------- 评测 ---------------- */
const METRIC_DEFS = [
  { id: 'heightToLine', label: '归一化字高（字高/行距）', kind: 'ks-sample', cross: 'glyphHeightRel', digits: 3 },
  { id: 'charGap', label: '相邻字距（em）', kind: 'ks-sample', cross: 'charGap', digits: 3 },
  { id: 'lineGap', label: '行距（em）', kind: 'band-row', rowMetric: 'lineGap', digits: 3 },
  { id: 'baselineRms', label: '基线残差 RMS（em）', kind: 'ks-sample', cross: 'baselineRms', digits: 3 },
  { id: 'relativeStrokeWidth', label: '相对笔宽', kind: 'band-row', rowMetric: 'relativeStrokeWidth', digits: 3 },
  { id: 'fontDrift', label: '页内字号漂移（页末/页首）', kind: 'band-row', rowMetric: 'fontDriftRatio', digits: 3 },
  { id: 'inkDrift', label: '墨色曲线（末/首 25% 行）', kind: 'band-fixed', digits: 3 },
  { id: 'sameCharDiversity', label: '同字多样性（指纹差异率）', kind: 'band-fixed', digits: 3 }
];

function evalWriter(preset, generated, targetPages, summary, baselineRows, browser) {
  const writer = preset.id.slice(1);
  const targets = (targetPages || []).filter(
    (page) => page.writer === writer && page.tier === 'A' && page.slicesPerLine >= 6
  );
  const rows = [];
  let pass = 0;
  const browserWriter = browser?.[writer] || {};
  METRIC_DEFS.forEach((def) => {
    let generatedValue;
    let d = null;
    let threshold = null;
    let status = 'pass';
    let targetP50 = null;
    let note = '';

    if (def.kind === 'ks-sample') {
      const cross = summary?.crossWriter?.[def.cross];
      threshold = cross?.dMedian ? Number((cross.dMedian * 0.6).toFixed(3)) : null;
      const targetSeries = targets
        .flatMap((page) => (def.id === 'charGap' ? page.samples?.charGap : page.samples?.[def.id]) || [])
        .filter((value) => Number.isFinite(value))
        /* 字距离群裁剪：剔除跨行/跨栏误配对（|gap| > 2em），S1 的 W3 1.161 即此类伪值。 */
        .filter((value) => def.id !== 'charGap' || (value >= -0.5 && value <= 2));
      const generatedSeries = generated.pages
        .flatMap((page) => page.samples?.[def.id] || [])
        .filter(
          (value) =>
            Number.isFinite(value) && (def.id !== 'charGap' || (value >= -0.5 && value <= 2))
        );
      generatedValue = median(generatedSeries);
      targetP50 = median(targetSeries);
      if (def.id === 'charGap') {
        note = '模型墨盒口径；浏览器真实游程见 browser* 行';
      }
      if (targetSeries.length >= 10 && threshold !== null) {
        d = Number(ksStatistic(generatedSeries, targetSeries).d.toFixed(3));
        status = d <= threshold ? 'pass' : 'fail';
      } else {
        status = 'awaiting-target';
        note = '目标样本不足';
      }
    } else if (def.kind === 'band-row') {
      if (def.id === 'relativeStrokeWidth') generatedValue = preset.genes.strokeWidth;
      else generatedValue = median(generated.pages.map((page) => page[def.id]));
      const row = findRow(baselineRows, writer, def.rowMetric, 'primary', 'all');
      targetP50 = row?.p50 ?? null;
      if (row) {
        status = generatedValue >= row.p5 && generatedValue <= row.p95 ? 'pass' : 'fail';
        note =
          def.id === 'lineGap'
            ? `纸面驱动；目标带 P5–P95 ${fixed(row.p5)}–${fixed(row.p95)}`
            : `目标带 P5–P95 ${fixed(row.p5)}–${fixed(row.p95)}`;
      }
    } else if (def.id === 'inkDrift') {
      generatedValue = median(generated.pages.map((page) => page.inkDrift));
      targetP50 = 1;
      status = Math.abs(generatedValue - 1) <= 0.06 + preset.human.inkBreath ? 'pass' : 'fail';
      note = '目标：|末/首 − 1| ≤ 0.06 + inkBreath';
    } else {
      generatedValue = median(generated.pages.map((page) => page.sameCharDiversity));
      targetP50 = 1;
      status = generatedValue >= 0.95 ? 'pass' : 'fail';
      note = '目标 ≥ 0.95';
    }

    if (status === 'pass') pass += 1;
    rows.push({
      writer,
      metric: def.id,
      label: def.label,
      generated: Number(Number(generatedValue).toFixed(def.digits)),
      targetP50: targetP50 === null ? '' : Number(Number(targetP50).toFixed(def.digits)),
      d: d === null ? '' : d,
      threshold: threshold === null ? '' : threshold,
      status,
      note
    });
  });

  const hardChecks = [
    { id: 'zero-overlap', pass: generated.hard.overlapArea === 0 && generated.hard.overlapRate === 0 },
    {
      id: 'order-and-kinjsoku',
      pass:
        generated.hard.textIntegrityRate === 100 &&
        generated.hard.illegalLineStarts === 0 &&
        generated.hard.illegalLineEnds === 0
    }
  ];
  hardChecks.forEach((item) => {
    if (item.pass) pass += 1;
    rows.push({
      writer,
      metric: item.id,
      label: item.id === 'zero-overlap' ? '墨迹重叠 = 0 px²' : '字序 100% + 双禁则 0',
      generated: item.pass ? 1 : 0,
      targetP50: 1,
      d: '',
      threshold: '',
      status: item.pass ? 'pass' : 'fail',
      note: '硬红线'
    });
  });

  if (browser?.[writer]) {
    rows.push({
      writer,
      metric: 'browserStrokeWidthCv',
      label: '笔宽 CV（浏览器游程实测）',
      generated: browser[writer].strokeWidthCv ?? '',
      targetP50: '',
      d: '',
      threshold: '',
      status: browser[writer].strokeWidthCv == null ? 'awaiting' : 'info',
      note: '真实画布像素游程'
    });
    rows.push({
      writer,
      metric: 'browserSameCharIou',
      label: '同页同字 IoU 中位数（浏览器实测）',
      generated: browser[writer].sameCharIou ?? '',
      targetP50: 0.85,
      d: '',
      threshold: 0.85,
      status:
        browser[writer].sameCharIou == null
          ? 'awaiting'
          : browser[writer].sameCharIou < 0.85
            ? 'pass'
            : 'fail',
      note: '目标 < 0.85'
    });
  }

  return { writer, rows, pass, total: METRIC_DEFS.length + hardChecks.length };
}

function writeCsv(allRows) {
  const lines = [
    'writer,metric,label,generated,targetP50,ks_d,threshold,status,note'
  ];
  allRows.forEach((row) => {
    lines.push(
      [
        row.writer,
        row.metric,
        `"${row.label}"`,
        row.generated === '' ? '' : fixed(row.generated, 3),
        row.targetP50 === '' ? '' : fixed(row.targetP50, 3),
        row.d === '' ? '' : fixed(row.d, 3),
        row.threshold === '' ? '' : fixed(row.threshold, 3),
        row.status,
        `"${String(row.note || '').replace(/"/g, "'")}"`
      ].join(',')
    );
  });
  fs.writeFileSync(OUT_CSV, `${lines.join('\n')}\n`);
}

function main() {
  const started = performance.now();
  const baselineRows = readBaselineRows();
  const summaryPath = path.join(CACHE_ROOT, 'baseline-summary.json');
  const summary = fs.existsSync(summaryPath)
    ? JSON.parse(fs.readFileSync(summaryPath, 'utf8'))
    : null;
  const val = loadValPageSamples();
  const targetPages = val?.pages || [];
  const browser = fs.existsSync(BROWSER_JSON)
    ? JSON.parse(fs.readFileSync(BROWSER_JSON, 'utf8'))
    : null;

  const results = [];
  const allRows = [];
  WRITER_PRESETS.forEach((preset) => {
    const generated = generateWriterPages(preset);
    const result = evalWriter(preset, generated, targetPages, summary, baselineRows, browser);
    results.push(result);
    allRows.push(...result.rows);
    console.log(`\n=== ${preset.label} ${preset.name} ===`);
    result.rows
      .filter((row) => !row.metric.startsWith('browser'))
      .forEach((row) => {
        console.log(
          `${row.metric.padEnd(22)} 生成 ${String(row.generated).padEnd(8)} 目标 ${String(row.targetP50).padEnd(8)} D ${String(row.d).padEnd(6)} 门槛 ${String(row.threshold).padEnd(6)} ${row.status}`
        );
      });
    console.log(`门槛 ${result.pass}/${result.total}`);
  });

  writeCsv(allRows);
  const totalPass = results.reduce((sum, item) => sum + item.pass, 0);
  const totalItems = results.reduce((sum, item) => sum + item.total, 0);
  console.log(`\nCSV → ${OUT_CSV}`);
  console.log(`总达标 ${totalPass}/${totalItems}，耗时 ${((performance.now() - started) / 1000).toFixed(1)}s`);
}

main();
