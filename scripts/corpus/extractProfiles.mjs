/**
 * 写清风 · WBreeze — S2 真实四向笔锋与档案导出（只读 Train 集，零泄漏）
 *
 * 输入：S0 缓存中 split = train 且 tier = A 的页面（394 页 Train 中筛 A 档）
 * 流程：摆正 → 剥红笔/匀光 → 切片 → S1 洁净过滤 → 短碎伪笔过滤
 *      → extractVectorStrokes（内含 <35° 缝合、≥82° 切段、RDP 简化）
 *      → extractStrokeStyleProfile → 细笔 genes → serializeHwfont → .hwfont.json
 *
 * 诚实边界：36 偏旁与 gridWarpField 需要"字 → 切片"的真实转写对齐，
 * 无转写时 extractRadicalProfile / computeGridWarpField 无法产出真实结果，
 * 本脚本一律不生成假数据，只在 provenance 中标注 awaiting-labels。
 *
 * 用法：node scripts/corpus/extractProfiles.mjs [--writers=4] [--max-pages=20] [--slices-per-page=16]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { decodePng } from './png.mjs';
import { isCleanSlice, medianOfList } from './metrics.mjs';
import { prepareForSlices, readOrientConfig } from './pipeline.mjs';
import { autoDetectOrientation90, rotateImageData90 } from '../../src/engines/paperEngine.js';
import { classifyStrokeDirection, extractVectorStrokes } from '../../src/engines/brushEngine.js';
import { deserializeHwfont, extractStrokeStyleProfile, serializeHwfont } from '../../src/engines/handwritingEngine.js';

const CACHE_ROOT = path.join('handing', '_corpus_cache');
const OUT_DIR = path.join(CACHE_ROOT, 'profiles');
const ORIENT = readOrientConfig();

/* S1 校正后的细笔基准（实测相对笔宽 × 0.88） */
const FINE_TIP = {
  1: { strokeWidth: 0.18, fineTipScale: 0.8 },
  2: { strokeWidth: 0.135, fineTipScale: 0.86 },
  3: { strokeWidth: 0.19, fineTipScale: 0.78 },
  4: { strokeWidth: 0.175, fineTipScale: 0.8 }
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));

const stdOf = (list = []) => {
  if (list.length < 2) return 0;
  const mean = list.reduce((sum, value) => sum + value, 0) / list.length;
  return Math.sqrt(list.reduce((sum, value) => sum + (value - mean) ** 2, 0) / list.length);
};

const parseArgs = (argv) => {
  const args = { writers: [], maxPages: 0, slicesPerPage: 16 };
  argv.forEach((item) => {
    if (item.startsWith('--writers=')) args.writers = item.split('=')[1].split(',').filter(Boolean);
    else if (item.startsWith('--max-pages=')) args.maxPages = Number(item.split('=')[1]) || 0;
    else if (item.startsWith('--slices-per-page=')) args.slicesPerPage = Number(item.split('=')[1]) || 16;
  });
  return args;
};

/** 只允许 Train 集且非 Val/Blind，且必须是 A 档 —— 零泄漏闸门。 */
export function selectTrainPages(pages = []) {
  return pages
    .filter((page) => page.split === 'train' && page.tier === 'A' && !page.error)
    .sort((a, b) => `${a.writer}|${a.file}`.localeCompare(`${b.writer}|${b.file}`));
}

function orientImage(page, bytes) {
  const raw = decodePng(bytes);
  const orientation = autoDetectOrientation90(raw);
  const policy = ORIENT[page.writer] || { mode: 'auto', steps: 1, threshold: 0.25 };
  const applied =
    policy.mode === 'force' ? true : policy.mode === 'off' ? false : orientation.rotate && orientation.confidence >= policy.threshold;
  return applied ? rotateImageData90(raw, policy.steps) : raw;
}

/** 单条笔画长度（归一化坐标，0–1） */
const strokeLength = (stroke) => {
  const points = stroke?.points || stroke;
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return total;
};

function collectWriter(writer, pages, options) {
  const kept = [];
  const stats = {
    writer,
    pages: 0,
    slices: 0,
    cleanSlices: 0,
    droppedPseudo: 0,
    strokes: 0,
    pseudoStrokes: 0,
    widthRel: [],
    aspects: [],
    strokeCountPerSlice: [],
    entryPress: { horizontal: [], vertical: [], leftFalling: [], rightFalling: [] },
    rejected: { aspect: 0, size: 0, sparse: 0, blob: 0, empty: 0 }
  };

  pages.forEach((page) => {
    const pngPath = path.join(CACHE_ROOT, page.png.split('/').join(path.sep));
    if (!fs.existsSync(pngPath)) return;
    const prepared = prepareForSlices(orientImage(page, fs.readFileSync(pngPath)));
    stats.pages += 1;
    stats.slices += prepared.slices.length;
    const heights = prepared.slices.map((slice) => Number(slice.sourceHeight) || 0).filter(Boolean);
    const medianHeight = medianOfList(heights) || 1;

    const clean = [];
    prepared.slices.forEach((slice) => {
      const verdict = isCleanSlice(slice, medianHeight);
      if (verdict.ok) clean.push(slice);
      else stats.rejected[verdict.reason] = (stats.rejected[verdict.reason] || 0) + 1;
    });
    stats.cleanSlices += clean.length;
    clean.forEach((slice) => {
      if (slice.sourceHeight) stats.aspects.push(slice.sourceWidth / slice.sourceHeight);
    });

    clean.slice(0, options.slicesPerPage).forEach((slice) => {
      const size = Number(slice.width) || 96;
      if (!slice.alpha || slice.alpha.length !== size * size) return;
      const vector = extractVectorStrokes(slice.alpha, size, size, { minSpur: 4 });
      const strokes = vector.strokes || [];
      if (!strokes.length) return;
      const pseudo = strokes.filter((stroke) => strokeLength(stroke) < 0.04).length;
      const pseudoRate = pseudo / strokes.length;
      stats.strokes += strokes.length;
      stats.pseudoStrokes += pseudo;
      /* 短碎伪笔占比过高（W3 快写断笔）时整片丢弃，避免把 exitTaper 拉高 */
      if (pseudoRate > 0.5) {
        stats.droppedPseudo += 1;
        return;
      }
      strokes.forEach((stroke) => {
        const points = stroke.points || stroke;
        if (!Array.isArray(points) || !points.length) return;
        const widths = points.map((point) => Number(point.w)).filter((value) => Number.isFinite(value) && value > 0);
        if (!widths.length) return;
        const meanWidth = widths.reduce((sum, value) => sum + value, 0) / widths.length;
        /* 笔画宽度是 0–1 归一化值，需乘切片像素尺寸再除以中位字高，才与 strokeWidth 同口径 */
        stats.widthRel.push((meanWidth * size) / medianHeight);
        /* 同向 entryPress 分布：首 30% 笔画宽度 / 中段 30% 宽度，用于检验真实波动是否 > 0.04 */
        if (widths.length >= 3) {
          const band = Math.max(1, Math.round(widths.length * 0.3));
          const head = widths.slice(0, band).reduce((sum, value) => sum + value, 0) / band;
          const middleStart = Math.floor(widths.length / 2 - band / 2);
          const middle = widths.slice(middleStart, middleStart + band);
          const midMean = middle.reduce((sum, value) => sum + value, 0) / Math.max(1, middle.length);
          if (midMean > 0) {
            const direction = stroke.mainDirection || classifyStrokeDirection(stroke);
            const bucket = stats.entryPress[direction] ? direction : 'rightFalling';
            stats.entryPress[bucket].push(head / midMean);
          }
        }
      });
      stats.strokeCountPerSlice.push(strokes.length);
      kept.push(slice);
    });
  });

  return { kept, stats };
}

function buildArchive(writer, profile, stats) {
  const fine = FINE_TIP[writer] || { strokeWidth: 0.18, fineTipScale: 0.8 };
  const aspect = clamp(medianOfList(stats.aspects) || 1, 0.85, 1.3);
  return {
    version: '1.21.0',
    genes: {
      slantDeg: 4,
      strokeWidth: fine.strokeWidth,
      sizeVariance: 0.07,
      densityRatio: 0.7,
      ligatureTendency: clamp(
        1 - (stats.strokeCountPerSlice.length ? medianOfList(stats.strokeCountPerSlice) / 12 : 0.5),
        0.1,
        0.9
      ),
      aspectRatio: aspect,
      shoulderAngleDeg: 6,
      latinSlantDeg: 10,
      centerCompactness: 1.02,
      leftRightBias: 0.02
    },
    tier: 'few',
    granularity: [],
    wordbank: { script: 'simplified', domain: 'general', level: 'level-1' },
    quota: { tier: 'balanced', variants: 0, megabytes: 0, cpuMs: 0 },
    brushParams: {
      pressure: 0.78,
      tilt: 0.5,
      speed: 0.6,
      inkLoad: 0.74,
      springBack: 0.52,
      fineTipScale: fine.fineTipScale
    },
    humanParams: { jitter: 0.18, pause: 0.48, fatigue: 0.2, slant: 0.1, spacing: 0.26 },
    sampleSummary: { pageCount: stats.pages, coverage: 0, uniqueGlyphs: 0 },
    strokeStyleProfile: profile,
    hvWidthRatio: clamp(1 + (profile?.horizontal?.entryPress - profile?.vertical?.entryPress) * 0.2, 0.85, 1.25),
    edgeCrispness: 0.42
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const started = performance.now();
  const report = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 's0-report.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 'manifest.json'), 'utf8'));
  const pngMap = new Map(manifest.pages.map((page) => [`${page.writer}|${page.file}`, page.png]));

  let pages = selectTrainPages(report.pages_detail).map((page) => ({
    ...page,
    png: pngMap.get(`${page.writer}|${page.file}`)
  }));
  if (args.writers.length) pages = pages.filter((page) => args.writers.includes(page.writer));
  if (!pages.length) {
    console.error('未找到 Train A 档页面');
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const provenance = { generatedAt: new Date().toISOString(), zeroLeak: {}, writers: {} };
  const leak = report.pages_detail.filter(
    (page) => (page.split === 'val' || page.split === 'blind') && pages.some((item) => item.file === page.file && item.writer === page.writer)
  );
  provenance.zeroLeak = { selectedPages: pages.length, leakedPages: leak.length, ok: leak.length === 0 };
  if (leak.length) {
    console.error(`检测到 ${leak.length} 页 Val/Blind 混入，已中止`);
    process.exitCode = 2;
    return;
  }

  const writers = [...new Set(pages.map((page) => page.writer))].sort();
  writers.forEach((writer) => {
    const subset = pages.filter((page) => page.writer === writer);
    const limited = args.maxPages ? subset.slice(0, args.maxPages) : subset;
    const { kept, stats } = collectWriter(writer, limited, args);
    const profile = extractStrokeStyleProfile(kept, { maxSlices: Math.max(1, kept.length) });
    const bucketMin = 200;
    ['horizontal', 'vertical', 'leftFalling', 'rightFalling'].forEach((bucket) => {
      if ((profile[bucket]?.count || 0) < bucketMin) {
        profile[bucket] = { ...profile.horizontal, count: profile[bucket]?.count || 0, lowConfidence: true };
      }
    });
    const archive = buildArchive(writer, profile, stats);
    const json = serializeHwfont(archive);
    fs.writeFileSync(path.join(OUT_DIR, `w${writer}.hwfont.json`), json);
    /* 兼容性自检：序列化结果必须能被反序列化，且细笔字段往返一致 */
    const restored = deserializeHwfont(json);
    provenance.writers[writer] = {
      pages: stats.pages,
      slices: stats.slices,
      cleanSlices: stats.cleanSlices,
      usedSlices: kept.length,
      droppedPseudoSlices: stats.droppedPseudo,
      strokes: stats.strokes,
      pseudoStrokes: stats.pseudoStrokes,
      rejected: stats.rejected,
      profileCounts: {
        horizontal: profile.horizontal?.count || 0,
        vertical: profile.vertical?.count || 0,
        leftFalling: profile.leftFalling?.count || 0,
        rightFalling: profile.rightFalling?.count || 0
      },
      relativeVectorWidth: Number((medianOfList(stats.widthRel) || 0).toFixed(4)),
      entryPressStd: {
        horizontal: Number(stdOf(stats.entryPress.horizontal).toFixed(4)),
        vertical: Number(stdOf(stats.entryPress.vertical).toFixed(4)),
        leftFalling: Number(stdOf(stats.entryPress.leftFalling).toFixed(4)),
        rightFalling: Number(stdOf(stats.entryPress.rightFalling).toFixed(4))
      },
      fineTipScaleRoundTrip: restored.brushParams?.fineTipScale,
      bytes: Buffer.byteLength(json),
      radicalProfile: 'awaiting-labels',
      gridWarpField: 'awaiting-labels'
    };
    console.log(`W${writer}: ${stats.pages} 页 / 用 ${kept.length} 片 / 笔画 ${stats.strokes} / 桶 ${JSON.stringify(provenance.writers[writer].profileCounts)}`);
  });

  provenance.elapsedSeconds = Number(((performance.now() - started) / 1000).toFixed(1));
  fs.writeFileSync(path.join(OUT_DIR, 'provenance.json'), `${JSON.stringify(provenance, null, 1)}\n`);
  console.log(`\n档案输出 ${OUT_DIR}，零泄漏=${provenance.zeroLeak.ok}，耗时 ${provenance.elapsedSeconds}s`);
}

/* 仅在被直接执行时运行，便于单测 import 纯函数 */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
