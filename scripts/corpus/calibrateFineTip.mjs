/**
 * 写清风 · WBreeze — S3 细笔闭环标定（离线，零泄漏）
 *
 * 闭环定义：真实 Train 切片 alpha → fuseGlyphAlphaKernel(细笔档) → 用与 S1 完全相同的
 * 游程函数测回笔宽 → 搜索 fineTipScale，使渲染笔宽 = 真人笔宽 × 0.88。
 *
 * 单位说明：S1 的 relativeStrokeWidth 曾把 96 网格游程除以源像素字高，存在 96/字高 的
 * 量纲放大；本脚本改用"字盒占比"（游程 / 96），量纲自洽，可直接与渲染结果对比。
 *
 * 用法：node scripts/corpus/calibrateFineTip.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { decodePng } from './png.mjs';
import { isCleanSlice, medianOfList, runThickness } from './metrics.mjs';
import { prepareForSlices, readOrientConfig } from './pipeline.mjs';
import { autoDetectOrientation90, rotateImageData90 } from '../../src/engines/paperEngine.js';
import { fuseGlyphAlphaKernel } from '../../src/engines/brushEngine.js';

const CACHE_ROOT = path.join('handing', '_corpus_cache');
const PROFILE_DIR = path.join(CACHE_ROOT, 'profiles');
const ORIENT = readOrientConfig();
const TARGET_RATIO = 0.88;
const SLICES_PER_WRITER = 40;
const PAGES_PER_WRITER = 8;

const thicknessOf = (alpha, size = 96) => {
  const runs = runThickness(alpha, size, size);
  const values = [runs.horizontalThickness, runs.verticalThickness].filter((value) => value > 0);
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length / size;
};

function main() {
  const started = performance.now();
  const report = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 's0-report.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(CACHE_ROOT, 'manifest.json'), 'utf8'));
  const pngMap = new Map(manifest.pages.map((page) => [`${page.writer}|${page.file}`, page.png]));

  const trainPages = report.pages_detail
    .filter((page) => page.split === 'train' && page.tier === 'A' && !page.error)
    .sort((a, b) => `${a.writer}|${a.file}`.localeCompare(`${b.writer}|${b.file}`));

  const summary = { generatedAt: new Date().toISOString(), targetRatio: TARGET_RATIO, writers: {} };

  ['1', '2', '3', '4'].forEach((writer) => {
    const pages = trainPages.filter((page) => page.writer === writer).slice(0, PAGES_PER_WRITER);
    const slices = [];
    pages.forEach((page) => {
      const png = pngMap.get(`${page.writer}|${page.file}`);
      if (!png) return;
      const pngPath = path.join(CACHE_ROOT, png.split('/').join(path.sep));
      if (!fs.existsSync(pngPath)) return;
      const raw = decodePng(fs.readFileSync(pngPath));
      const orientation = autoDetectOrientation90(raw);
      const policy = ORIENT[writer] || { mode: 'auto', steps: 1, threshold: 0.25 };
      const applied =
        policy.mode === 'force' ? true : policy.mode === 'off' ? false : orientation.rotate && orientation.confidence >= policy.threshold;
      const prepared = prepareForSlices(applied ? rotateImageData90(raw, policy.steps) : raw);
      const medianHeight = medianOfList(prepared.slices.map((slice) => slice.sourceHeight)) || 1;
      prepared.slices.forEach((slice) => {
        if (slices.length >= SLICES_PER_WRITER) return;
        if (!isCleanSlice(slice, medianHeight).ok) return;
        if (!slice.alpha || slice.alpha.length !== 96 * 96) return;
        slices.push(slice.alpha);
      });
    });

    const human = slices.map((alpha) => thicknessOf(alpha)).filter((value) => value > 0);
    const humanWidth = medianOfList(human);
    const target = humanWidth * TARGET_RATIO;
    const candidates = [];
    for (let step = 0; step <= 25; step += 1) {
      const tip = Number((0.5 + step * 0.02).toFixed(2));
      const rendered = slices.map((alpha) => thicknessOf(fuseGlyphAlphaKernel(alpha, 96, { fineTipScale: tip })));
      const widthValue = medianOfList(rendered.filter((value) => value > 0));
      candidates.push({ fineTipScale: tip, renderedWidth: Number(widthValue.toFixed(4)) });
    }
    const baseline = candidates.find((item) => item.fineTipScale === 1) || candidates[candidates.length - 1];
    const best = candidates.reduce((winner, item) =>
      Math.abs(item.renderedWidth - target) < Math.abs(winner.renderedWidth - target) ? item : winner
    );

    /* 回写档案：只改 fineTipScale，保留 S1/S2 已定的 strokeWidth 与笔锋签名 */
    const archivePath = path.join(PROFILE_DIR, `w${writer}.hwfont.json`);
    let archiveBefore = {};
    if (fs.existsSync(archivePath)) {
      archiveBefore = JSON.parse(fs.readFileSync(archivePath, 'utf8'));
      archiveBefore.brushParams = { ...(archiveBefore.brushParams || {}), fineTipScale: best.fineTipScale };
      fs.writeFileSync(archivePath, `${JSON.stringify(archiveBefore)}\n`);
    }

    const deviation = Number((((best.renderedWidth - target) / (target || 1)) * 100).toFixed(1));
    summary.writers[writer] = {
      pages: pages.length,
      slices: slices.length,
      humanWidthGlyphBox: Number(humanWidth.toFixed(4)),
      targetWidth: Number(target.toFixed(4)),
      atNeutral: baseline.renderedWidth,
      calibrated: best,
      deviationPercent: deviation,
      /* 偏差超过 ±8% 的书写者如实标记，不靠调参掩盖 */
      flagged: Math.abs(deviation) > 8,
      note: Math.abs(deviation) > 8 ? '腐蚀上限不足，需扩展 thinMix 或下调 strokeWidth' : '',
      originalFineTipScale: archiveBefore?.brushParams?.fineTipScale
    };
    console.log(
      `W${writer}: 真人 ${humanWidth.toFixed(4)} → 目标 ${target.toFixed(4)}；中性1.0=${baseline.renderedWidth}；标定 tip=${best.fineTipScale} → ${best.renderedWidth}（偏差 ${summary.writers[writer].deviationPercent}%）`
    );
  });

  summary.elapsedSeconds = Number(((performance.now() - started) / 1000).toFixed(1));
  fs.writeFileSync(path.join(CACHE_ROOT, 's3-finetip-calibration.json'), `${JSON.stringify(summary, null, 1)}\n`);
  console.log(`标定完成，耗时 ${summary.elapsedSeconds}s`);
}

main();
