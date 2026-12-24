/**
 * 写清风 · WBreeze — S1 四人基准分布与细笔基线（离线统计）
 *
 * 只读 S0 缓存：Val 集 79 页（严禁混入 Train 或合成样本），重新提取切片后统计 11 项真实书写分布。
 * 双口径：primary = Val 中 A 档且每行均切片 ≥ 6；reference = 全量 Val。
 *
 * 用法：
 *   node scripts/corpus/baseline.mjs
 *   node scripts/corpus/baseline.mjs --limit=8 --writers=3
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { decodePng } from './png.mjs';
import { classifySlice } from './split.mjs';
import { describe, fixed, ksStatistic, medianOfList, pageMetrics, summarizeCleanFilter } from './metrics.mjs';
import { readOrientConfig, prepareForSlices, median } from './pipeline.mjs';
import { autoDetectOrientation90, rotateImageData90 } from '../../src/engines/paperEngine.js';

const parseArgs = (argv) => {
  const args = { limit: 0, writers: [], cohortMinPerLine: 6 };
  argv.forEach((item) => {
    if (item.startsWith('--limit=')) args.limit = Number(item.split('=')[1]) || 0;
    else if (item.startsWith('--writers=')) args.writers = item.split('=')[1].split(',').filter(Boolean);
  });
  return args;
};

const ORIENT = readOrientConfig();
const CACHE_ROOT = path.join('handing', '_corpus_cache');

const columns = [
  'writer',
  'cohort',
  'metric',
  'unit',
  'class',
  'n',
  'p5',
  'p50',
  'p95',
  'mean',
  'std',
  'skew',
  'lowSample',
  'note'
];

const METRIC_META = {
  glyphHeightPx: { unit: 'px', note: '单字外接框高（2200 长边口径）' },
  glyphAspect: { unit: 'ratio', note: '宽/高' },
  inkCoverage: { unit: 'ratio', note: '字内墨量覆盖率' },
  strokeThicknessPx: { unit: 'px', note: '横竖游程中位厚度（法向笔宽代理）' },
  relativeStrokeWidth: { unit: 'ratio', note: '笔宽/中位字高（与 strokeWidth 同口径）' },
  hvWidthRatio: { unit: 'ratio', note: '横/竖笔宽比' },
  entryExitRatio: { unit: 'ratio', note: '收笔/起笔厚度（代理）' },
  charGap: { unit: 'em', note: '相邻字间距/中位字高' },
  glyphHeightRel: { unit: 'ratio', note: '单字高/整页高（消除拍摄距离差异）' },
  lineGap: { unit: 'em', note: '行距/中位字高' },
  baselineRms: { unit: 'em', note: '行基线线性拟合残差 RMS/中位字高' },
  ligatureRate: { unit: 'ratio', note: '相邻字框重叠且同行视为粘连/连写' },
  smudgeRate: { unit: 'ratio', note: '墨量 >0.42 的切片占比（涂改/重描代理）' },
  fontDriftRatio: { unit: 'ratio', note: '页末/页首中位字高比' },
  cleanRatio: { unit: 'ratio', note: '通过洁净过滤的切片占比' },
  rejectedAspect: { unit: 'ratio', note: '宽高比越界被剔除的占比（粘连/碎片代理）' },
  rejectedBlob: { unit: 'ratio', note: '墨量过满被剔除的占比（涂黑块代理）' }
};

const CLASS_LABEL = { cjk: '汉字', latinDigit: '数字字母', punct: '标点', all: '全部' };

function loadValPages() {
  const report = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 's0-report.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 'manifest.json'), 'utf8'));
  const pngMap = new Map(manifest.pages.map((page) => [`${page.writer}|${page.file}`, page.png]));
  /* Val 集 = 非训练集（val ∪ blind，共 79 页）。blind 是 val 的子集，二者都未参与训练。 */
  const val = report.pages_detail
    .filter((page) => (page.split === 'val' || page.split === 'blind') && !page.error)
    .map((page) => ({ ...page, png: pngMap.get(`${page.writer}|${page.file}`) }))
    .filter((page) => page.png);
  return val;
}

function orientImage(page, bytes) {
  const raw = decodePng(bytes);
  const orientation = autoDetectOrientation90(raw);
  const policy = ORIENT[page.writer] || { mode: 'auto', steps: 1, threshold: 0.25 };
  const applied =
    policy.mode === 'force' ? true : policy.mode === 'off' ? false : orientation.rotate && orientation.confidence >= policy.threshold;
  return applied ? rotateImageData90(raw, policy.steps) : raw;
}

function collectPages(pages) {
  const records = [];
  pages.forEach((page, index) => {
    const pngPath = path.join(CACHE_ROOT, page.png.split('/').join(path.sep));
    if (!fs.existsSync(pngPath)) return;
    const image = orientImage(page, fs.readFileSync(pngPath));
    const prepared = prepareForSlices(image);
    const metrics = pageMetrics(prepared);
    const classes = { cjk: [], latinDigit: [], punct: [] };
    prepared.slices.forEach((slice) => {
      const clean = slice.sourceWidth && slice.sourceHeight;
      if (!clean) return;
      const bucket = classifySlice(slice, metrics.medianHeight);
      classes[bucket].push(slice);
    });
    records.push({
      writer: page.writer,
      file: page.file,
      tier: page.tier,
      pageHeight: Number(page.height) || 0,
      slicesPerLine: Number(page.slicesPerLine) || 0,
      lineCount: Number(page.lineCount) || 0,
      metrics,
      classInk: {
        cjk: classes.cjk.map((slice) => slice.inkRatio),
        latinDigit: classes.latinDigit.map((slice) => slice.inkRatio),
        punct: classes.punct.map((slice) => slice.inkRatio)
      },
      classAspect: {
        cjk: classes.cjk.map((slice) => slice.sourceWidth / Math.max(1, slice.sourceHeight)),
        latinDigit: classes.latinDigit.map((slice) => slice.sourceWidth / Math.max(1, slice.sourceHeight)),
        punct: classes.punct.map((slice) => slice.sourceWidth / Math.max(1, slice.sourceHeight))
      }
    });
    if ((index + 1) % 10 === 0 || index === pages.length - 1) {
      console.log(`[${index + 1}/${pages.length}] 已统计 ${records.length} 页`);
    }
  });
  return records;
}

const flatten = (records, pick) => records.flatMap((record) => pick(record) || []);

function buildRows(records, cohortName) {
  const rows = [];
  const writers = [...new Set(records.map((record) => record.writer))].sort();
  const push = (writer, metric, list, extra = {}) => {
    const stat = describe(list);
    const meta = METRIC_META[metric] || { unit: '', note: '' };
    rows.push({
      writer,
      cohort: cohortName,
      metric,
      unit: meta.unit,
      class: extra.class || 'all',
      n: stat.n,
      p5: stat.p5,
      p50: stat.p50,
      p95: stat.p95,
      mean: stat.mean,
      std: stat.std,
      skew: stat.skew,
      lowSample: stat.n < 30 ? 'true' : 'false',
      note: extra.note || meta.note
    });
  };

  writers.forEach((writer) => {
    const subset = records.filter((record) => record.writer === writer);
    push(writer, 'glyphHeightPx', flatten(subset, (record) => record.metrics.glyphHeights));
    push(
      writer,
      'glyphHeightRel',
      flatten(subset, (record) =>
        record.pageHeight ? record.metrics.glyphHeights.map((value) => value / record.pageHeight) : []
      )
    );
    push(writer, 'glyphAspect', flatten(subset, (record) => record.metrics.aspectRatios));
    push(writer, 'inkCoverage', flatten(subset, (record) => record.metrics.inkRatios));
    push(writer, 'strokeThicknessPx', flatten(subset, (record) => record.metrics.thicknessPx));
    push(writer, 'relativeStrokeWidth', flatten(subset, (record) => record.metrics.relativeThickness));
    push(writer, 'hvWidthRatio', flatten(subset, (record) => record.metrics.hvRatios));
    push(writer, 'entryExitRatio', flatten(subset, (record) => record.metrics.edgeRatios));
    push(writer, 'charGap', flatten(subset, (record) => record.metrics.gaps));
    push(writer, 'lineGap', flatten(subset, (record) => record.metrics.lineGaps));
    push(writer, 'baselineRms', flatten(subset, (record) => record.metrics.baselineRms));
    push(writer, 'ligatureRate', subset.map((record) => record.metrics.ligatureRate));
    push(writer, 'smudgeRate', subset.map((record) => record.metrics.smudgeRate));
    push(writer, 'fontDriftRatio', subset.map((record) => record.metrics.drift));
    push(
      writer,
      'cleanRatio',
      subset.map((record) =>
        record.metrics.sliceCount ? record.metrics.cleanCount / record.metrics.sliceCount : 0
      )
    );
    push(
      writer,
      'rejectedAspect',
      subset.map((record) =>
        record.metrics.sliceCount ? (record.metrics.rejected.aspect || 0) / record.metrics.sliceCount : 0
      )
    );
    push(
      writer,
      'rejectedBlob',
      subset.map((record) =>
        record.metrics.sliceCount ? (record.metrics.rejected.blob || 0) / record.metrics.sliceCount : 0
      )
    );

    ['cjk', 'latinDigit', 'punct'].forEach((bucket) => {
      push(writer, 'inkCoverage', flatten(subset, (record) => record.classInk[bucket]), { class: bucket });
      push(writer, 'glyphAspect', flatten(subset, (record) => record.classAspect[bucket]), { class: bucket });
    });
  });

  return rows;
}

/** 人 vs 人：同一页级指标在两两书写者之间的 KS 统计量与 RMS 差。 */
function crossWriterKs(records) {
  const writers = [...new Set(records.map((record) => record.writer))].sort();
  const series = (writer, pick) => records.filter((record) => record.writer === writer).map(pick);
  const defs = [
    {
      id: 'glyphHeightRel',
      pick: (record) => {
        const list = record.metrics.glyphHeights.map((value) => value / Math.max(1, record.pageHeight));
        return medianOfList(list);
      }
    },
    { id: 'charGap', pick: (record) => medianOfList(record.metrics.gaps) },
    { id: 'lineGap', pick: (record) => medianOfList(record.metrics.lineGaps) },
    { id: 'baselineRms', pick: (record) => medianOfList(record.metrics.baselineRms) }
  ];
  const pairs = [];
  defs.forEach((def) => {
    for (let i = 0; i < writers.length; i += 1) {
      for (let j = i + 1; j < writers.length; j += 1) {
        const a = series(writers[i], def.pick).filter((value) => Number.isFinite(value) && value !== 0);
        const b = series(writers[j], def.pick).filter((value) => Number.isFinite(value) && value !== 0);
        if (a.length < 3 || b.length < 3) continue;
        const { d, p } = ksStatistic(a, b);
        const meanA = a.reduce((sum, value) => sum + value, 0) / a.length;
        const meanB = b.reduce((sum, value) => sum + value, 0) / b.length;
        pairs.push({
          metric: def.id,
          a: writers[i],
          b: writers[j],
          d: Number(fixed(d)),
          p: Number(fixed(p)),
          rmsDiff: Number(fixed(Math.abs(meanA - meanB)))
        });
      }
    }
  });
  const byMetric = {};
  defs.forEach((def) => {
    const list = pairs.filter((pair) => pair.metric === def.id);
    if (!list.length) return;
    const ds = list.map((pair) => pair.d);
    const rms = list.map((pair) => pair.rmsDiff);
    byMetric[def.id] = {
      pairs: list.length,
      dMedian: Number(fixed(median(ds))),
      dMax: Number(fixed(Math.max(...ds))),
      dMin: Number(fixed(Math.min(...ds))),
      rmsMedian: Number(fixed(median(rms)))
    };
  });
  return { pairs, byMetric };
}

function toCsv(rows) {
  const lines = [columns.join(',')];
  rows.forEach((row) => {
    lines.push(
      [
        row.writer,
        row.cohort,
        row.metric,
        row.unit,
        row.class,
        String(row.n),
        fixed(row.p5),
        fixed(row.p50),
        fixed(row.p95),
        fixed(row.mean),
        fixed(row.std),
        fixed(row.skew),
        row.lowSample,
        `"${String(row.note || '').replace(/"/g, "'")}"`
      ].join(',')
    );
  });
  return `${lines.join('\n')}\n`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const started = performance.now();
  let valPages = loadValPages();
  if (args.writers.length) valPages = valPages.filter((page) => args.writers.includes(page.writer));
  valPages.sort((a, b) => `${a.writer}|${a.file}`.localeCompare(`${b.writer}|${b.file}`));
  if (args.limit) valPages = valPages.slice(0, args.limit);
  if (!valPages.length) {
    console.error('未找到 Val 页面，请先执行 S0 摄入');
    process.exitCode = 1;
    return;
  }

  const records = collectPages(valPages);
  const primary = records.filter(
    (record) => record.tier === 'A' && record.slicesPerLine >= args.cohortMinPerLine
  );
  const rows = [...buildRows(primary, 'primary'), ...buildRows(records, 'reference')];
  const cross = crossWriterKs(primary.length >= 8 ? primary : records);
  const cleanFilter = summarizeCleanFilter(
    records.map((record) => ({
      sliceCount: record.metrics.sliceCount,
      cleanCount: record.metrics.cleanCount,
      rejected: record.metrics.rejected
    }))
  );

  const summary = {
    generatedAt: new Date().toISOString(),
    pages: { val: valPages.length, primary: primary.length, reference: records.length },
    csvRows: rows.length,
    cleanFilter,
    crossWriter: cross.byMetric,
    writers: Object.fromEntries(
      [...new Set(records.map((record) => record.writer))].sort().map((writer) => [
        writer,
        {
          primaryPages: primary.filter((record) => record.writer === writer).length,
          referencePages: records.filter((record) => record.writer === writer).length
        }
      ])
    ),
    elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(1))
  };

  fs.writeFileSync(path.join(CACHE_ROOT, 'baseline-distribution.csv'), toCsv(rows));
  fs.writeFileSync(path.join(CACHE_ROOT, 'baseline-summary.json'), `${JSON.stringify(summary, null, 1)}\n`);

  console.log('\n=== S1 基准 ===');
  console.log(`Val ${valPages.length} 页 → 主口径 ${primary.length} 页 / 对照 ${records.length} 页`);
  console.log(`CSV 行数 ${rows.length}，洁净过滤中位通过率 ${summary.cleanFilter.cleanRatioMedian}`);
  console.log('人 vs 人 KS：', JSON.stringify(summary.crossWriter));
  console.log(`耗时 ${summary.elapsedSeconds}s`);
}

main();
