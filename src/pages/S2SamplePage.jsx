import { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Sparkles, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import {
  analyzeHandwritingSample,
  createSampleFromImage,
  evaluateSliceQuality,
  extractGlyphSlices,
  extractGlyphSlicesFromBoxes,
  generateSyntheticSamplePages,
  learnRealGlyphBank
} from '../engines/handwritingEngine.js';
import { notifyUser } from '../engines/resilienceEngine.js';
import { autoDetectOrientation90, removeRedLines, rotateImageData90 } from '../engines/paperEngine.js';
import {
  drawHighResGlyph,
  gridWarpFieldStrength,
  renderBaseGlyphAlpha
} from '../engines/brushEngine.js';

const BUILTIN_OPTIONS = [
  { count: 4, label: '4 页 · 少样本' },
  { count: 12, label: '12 页 · 中样本' },
  { count: 20, label: '20 页 · 多样本' }
];

const loadImage = (file) =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片读取失败'));
    };
    image.src = url;
  });

const imageDataToDataUrl = (imageData, type = 'image/jpeg', quality = 0.66) => {
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '';
  ctx.putImageData(new ImageData(imageData.data, imageData.width, imageData.height), 0, 0);
  return type === 'image/png' ? canvas.toDataURL(type) : canvas.toDataURL(type, quality);
};

/**
 * S2 真实手写样本采集、个人笔迹基因与四级粒度建模。
 */
export default function S2SamplePage() {
  const {
    brushParams,
    sampleProfile,
    setSampleProfile,
    setGranularityStats,
    setHandwritingGenes,
    realGlyphBank,
    setRealGlyphBank,
    gridWarpField,
    setGridWarpField,
    hvWidthRatio,
    setHvWidthRatio,
    edgeCrispness,
    setEdgeCrispness,
    strokeStyleProfile,
    setStrokeStyleProfile,
    radicalProfile,
    setRadicalProfile,
    setS2Diagnostics
  } = useApp();

  const [samples, setSamples] = useState([]);
  const [analysis, setAnalysis] = useState(null);
  const [slices, setSlices] = useState([]);
  const [processedThumbs, setProcessedThumbs] = useState({});
  const [removeRed, setRemoveRed] = useState(false);
  const [compareId, setCompareId] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('等待样本：可上传手写照片，或直接载入内置示例样张');
  const [learnText, setLearnText] = useState('');
  const [activeSliceId, setActiveSliceId] = useState('');
  const [learnSummary, setLearnSummary] = useState(null);
  const fileRef = useRef(null);
  const maskRef = useRef(null);
  const learnedRef = useRef(null);

  const applyLearned = (sliceList, text) => {
    if (
      !sliceList.length ||
      (!String(text || '').trim() && !sliceList.some((slice) => slice.char))
    ) {
      setRealGlyphBank({});
      setGridWarpField(null);
      setLearnSummary(null);
      setStrokeStyleProfile(null);
      setRadicalProfile(null);
      return null;
    }
    const learned = learnRealGlyphBank(sliceList, text, {
      includePunctuation: true,
      renderBaseMask: (char) => renderBaseGlyphAlpha(char, { size: 96 })
    });
    setRealGlyphBank(learned.realGlyphBank);
    setGridWarpField(learned.gridWarpField);
    setHvWidthRatio(learned.hvWidthRatio);
    setEdgeCrispness(learned.edgeCrispness);
    setStrokeStyleProfile(learned.strokeStyleProfile || null);
    setRadicalProfile(learned.radicalProfile || null);
    setLearnSummary({
      ...learned.alignment,
      ...learned.characterBreakdown,
      qualityGate: learned.qualityGate
    });
    setS2Diagnostics((previous) => ({
      ...previous,
      learnedChars: learned.learnedChars,
      variantCount: learned.variantCount,
      cjkChars: learned.characterBreakdown.cjk,
      latinDigitChars: learned.characterBreakdown.latinDigit,
      punctuationChars: learned.characterBreakdown.punctuation,
      alignmentRate: learned.alignment.total
        ? Math.round((learned.alignment.matched / learned.alignment.total) * 1000) / 10
        : 0,
      lineCompleteness: learned.alignment.completeness || 0,
      reviewLines: learned.alignment.reviewLines || [],
      highQualitySlices: learned.qualityGate.high,
      reviewSlices: learned.qualityGate.review,
      noiseSlices: learned.qualityGate.noise,
      prunedFragments: sliceList.reduce((sum, slice) => sum + (slice.prunedFragments || 0), 0),
      lowQualityRatio: sliceList.length
        ? Math.round(
            (sliceList.filter((slice) => (slice.inkRatio || 0) < 0.025).length / sliceList.length) *
              1000
          ) / 10
        : 0,
      updatedAt: new Date().toISOString()
    }));
    setStatus(
      `已学习个人真迹 · ${learned.learnedChars} 字 / ${learned.variantCount} 变体 · 对齐 ${
        learned.alignment.matched
      } 个切片`
    );
    return learned;
  };

  const runAnalysis = (list, redMode = removeRed, note = '', autoLearnText = '') => {
    if (!list.length) {
      setAnalysis(null);
      setSlices([]);
      setProcessedThumbs({});
      setRealGlyphBank({});
      setGridWarpField(null);
      setLearnSummary(null);
      setStrokeStyleProfile(null);
      setRadicalProfile(null);
      setS2Diagnostics({
        rawComponents: 0,
        mergedComponents: 0,
        validComponents: 0,
        pages: 0,
        pageCount: 0,
        learnedChars: 0,
        variantCount: 0,
        alignmentRate: 0,
        lowQualityRatio: 0,
        updatedAt: new Date().toISOString()
      });
      return;
    }
    setBusy(true);
    window.setTimeout(() => {
      const prepared = list.map((sample) => {
        if (!redMode) return { ...sample, working: sample.imageData };
        const cleaned = removeRedLines(sample.imageData);
        return {
          ...sample,
          working: { data: cleaned.data, width: cleaned.width, height: cleaned.height }
        };
      });
      const result = analyzeHandwritingSample(
        prepared.map((sample) => sample.working),
        { pageCount: prepared.length }
      );
      const rawSliceList = prepared[0].cells
        ? extractGlyphSlicesFromBoxes(prepared[0].working, prepared[0].cells, { limit: 320 })
        : extractGlyphSlices(prepared[0].working, { limit: 320 });
      const mergeStats = {
        rawComponents: rawSliceList.rawComponentCount || 0,
        mergedComponents: rawSliceList.mergedComponentCount || 0,
        validComponents: rawSliceList.validComponentCount || 0,
        prunedFragments: rawSliceList.prunedFragments || 0,
        pages: prepared.length,
        pageCount: prepared.length,
        analyzedAt: new Date().toISOString()
      };
      const sliceList = rawSliceList.map((slice) => ({
        ...slice,
        thumb: imageDataToDataUrl(slice, 'image/png')
      }));
      setS2Diagnostics(mergeStats);
      setAnalysis(result);
      setSlices(sliceList);
      setActiveSliceId(sliceList[0]?.id || '');
      setProcessedThumbs(
        Object.fromEntries(
          prepared.map((sample) => [sample.id, imageDataToDataUrl(sample.working)])
        )
      );

      setSampleProfile({
        sampleCount: list.length,
        coverage: result.coverage,
        avgStrokeWidth: result.genes.strokeWidth,
        inkDensity: result.genes.densityRatio,
        collectedAt: result.analyzedAt,
        sessions: list.map((sample, index) => ({
          id: sample.id,
          page: index + 1,
          glyphs: result.pageMetrics[index]?.validGlyphs || 0
        })),
        tier: result.tier.id,
        tierLabel: result.tier.label
      });
      setHandwritingGenes({ ...result.genes, tier: result.tier.id, coverage: result.coverage });
      setGranularityStats(result.stats);
      setStatus(
        `${result.tier.label} · ${result.pageCount} 页 · 有效单字 ${result.genes.validGlyphs} 个 · 去重约 ${result.genes.uniqueGlyphs} 字${
          redMode ? ' · 已滤除红线' : ''
        }${note ? ` · ${note}` : ''}`
      );
      if (autoLearnText) {
        setLearnText(autoLearnText);
        applyLearned(sliceList, autoLearnText);
      } else {
        setRealGlyphBank({});
        setGridWarpField(null);
        setLearnSummary(null);
        setLearnText('');
      }
      setBusy(false);
    }, 30);
  };

  const loadBuiltin = (count) => {
    const resolution =
      count <= 4
        ? { width: 900, height: 1200 }
        : count <= 12
          ? { width: 660, height: 920 }
          : { width: 560, height: 780 };
    const pages = generateSyntheticSamplePages(count, {
      seed: 20260418 + count,
      ...resolution
    });
    const list = pages.map((page, index) => ({
      id: `builtin-${Date.now()}-${index}`,
      thumb: page.dataUrl,
      text: page.text,
      cells: page.cells,
      imageData: page.imageData
    }));
    setSamples(list);
    setLearnText(pages[0]?.text || '');
    runAnalysis(list, removeRed, '内置示例已附带学习字库', pages[0]?.text || '');
  };

  const handleFiles = async (event) => {
    const files = Array.from(event.target.files || [])
      .filter(
        (file) =>
          file &&
          file.size > 0 &&
          (String(file.type || '').startsWith('image/') ||
            /\.(png|jpe?g|webp|bmp)$/i.test(String(file.name || '')))
      )
      .slice(0, 30);
    event.target.value = '';
    if (!files.length) {
      notifyUser('请选择有效的图片文件（PNG / JPG / WEBP）', 'alert');
      setStatus('已拦截：非图片或空文件');
      return;
    }

    setBusy(true);
    const next = [];
    let autoFixed = false;
    for (const file of files) {
      try {
        const image = await loadImage(file);
        const sample = createSampleFromImage(image, { maxWidth: 2200 });
        if (sample) {
          const orientation = autoDetectOrientation90(sample.imageData);
          let imageData = sample.imageData;
          if (orientation.rotate && orientation.confidence >= 0.7) {
            imageData = rotateImageData90(imageData, 1);
            autoFixed = true;
          }
          next.push({
            id: `upload-${Date.now()}-${next.length}`,
            thumb: imageDataToDataUrl(imageData),
            imageData
          });
        }
      } catch (error) {
        setStatus('部分图片读取失败，已跳过');
      }
    }

    const merged = [...samples, ...next].slice(0, 30);
    setSamples(merged);
    runAnalysis(merged, removeRed, autoFixed ? '已自动摆正横拍方向' : '');
  };

  const rotateSample = (id, steps) => {
    const next = samples.map((sample) => {
      if (sample.id !== id) return sample;
      const imageData = rotateImageData90(sample.imageData, steps);
      return { ...sample, imageData, thumb: imageDataToDataUrl(imageData) };
    });
    setSamples(next);
    runAnalysis(next);
  };

  const toggleRedLines = () => {
    const next = !removeRed;
    setRemoveRed(next);
    if (samples.length) runAnalysis(samples, next);
  };

  const clearSamples = () => {
    setSamples([]);
    setAnalysis(null);
    setSlices([]);
    setProcessedThumbs({});
    setRealGlyphBank({});
    setGridWarpField(null);
    setLearnSummary(null);
    setLearnText('');
    setActiveSliceId('');
    setSampleProfile((prev) => ({
      ...prev,
      sampleCount: 0,
      coverage: 0,
      avgStrokeWidth: 0,
      inkDensity: 0,
      tier: 'few',
      tierLabel: '少样本',
      sessions: []
    }));
    setHandwritingGenes(null);
    setStatus('已清空样本，可重新上传或载入内置示例');
  };

  const startLearning = () => {
    if (!slices.length || !learnText.trim()) {
      setStatus('请先载入样本，并粘贴本页对应文字');
      return;
    }
    applyLearned(slices, learnText);
  };

  const updateSliceChar = (sliceId, rawValue) => {
    const char = Array.from(String(rawValue || '').trim())[0] || '';
    const next = slices.map((slice) => (slice.id === sliceId ? { ...slice, char } : slice));
    setSlices(next);
    setActiveSliceId(sliceId);
    applyLearned(next, learnText);
  };

  const removeSlice = (sliceId) => {
    const next = slices.filter((slice) => slice.id !== sliceId);
    setSlices(next);
    setActiveSliceId(next[0]?.id || '');
    applyLearned(next, learnText);
  };

  const alphaThumb = (alpha, size = 96) => {
    if (typeof document === 'undefined') return '';
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    const imageData = ctx.createImageData(size, size);
    for (let i = 0; i < alpha.length; i += 1) {
      const offset = i * 4;
      imageData.data[offset] = 31;
      imageData.data[offset + 1] = 29;
      imageData.data[offset + 2] = 26;
      imageData.data[offset + 3] = alpha[i];
    }
    ctx.putImageData(imageData, 0, 0);
    return canvas.toDataURL('image/png');
  };

  const inkRatioOf = (alpha) => {
    let ink = 0;
    for (let i = 0; i < alpha.length; i += 1) if (alpha[i] > 40) ink += 1;
    return Math.round((ink / Math.max(1, alpha.length)) * 1000) / 1000;
  };

  const replaceSlices = (next) => {
    setSlices(next);
    setActiveSliceId(next.find((slice) => slice.id === activeSliceId)?.id || next[0]?.id || '');
    applyLearned(next, learnText);
  };

  const mergeActiveWithNext = () => {
    const index = slices.findIndex((slice) => slice.id === activeSliceId);
    if (index < 0 || index >= slices.length - 1) {
      setStatus('请选择非末尾的切片，再合并其右侧相邻片');
      return;
    }
    const first = slices[index];
    const second = slices[index + 1];
    const size = Math.max(first.width || 96, second.width || 96);
    const alpha = new Uint8ClampedArray(size * size);
    const firstAlpha = first.alpha || new Uint8ClampedArray(size * size);
    const secondAlpha = second.alpha || new Uint8ClampedArray(size * size);
    for (let i = 0; i < alpha.length; i += 1) {
      alpha[i] = Math.max(firstAlpha[i] || 0, secondAlpha[i] || 0);
    }
    const merged = {
      ...first,
      id: `merged-${Date.now()}`,
      char: '',
      alpha,
      thumb: alphaThumb(alpha, size),
      sourceX: Math.min(first.sourceX ?? 0, second.sourceX ?? 0),
      sourceWidth: (first.sourceWidth || size) + (second.sourceWidth || size),
      inkRatio: inkRatioOf(alpha)
    };
    const next = [...slices.slice(0, index), merged, ...slices.slice(index + 2)];
    replaceSlices(next);
    setStatus('已合并相邻两片，可重新学习核对分行对齐');
  };

  const splitActiveSlice = () => {
    const index = slices.findIndex((slice) => slice.id === activeSliceId);
    if (index < 0) return;
    const source = slices[index].alpha;
    if (!source) {
      setStatus('当前切片缺少墨量数据，无法拆分');
      return;
    }
    const size = slices[index].width || 96;
    const half = Math.floor(size / 2);
    const left = new Uint8ClampedArray(size * size);
    const right = new Uint8ClampedArray(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (x < size / 2) {
          left[y * size + x] = source[y * size + Math.min(size - 1, x * 2)];
        } else {
          right[y * size + x] =
            source[y * size + Math.min(size - 1, half + (x - size / 2) * 2)];
        }
      }
    }
    const base = slices[index];
    const first = {
      ...base,
      id: `${base.id}-a`,
      char: '',
      alpha: left,
      thumb: alphaThumb(left, size),
      sourceWidth: Math.max(4, Math.round((base.sourceWidth || size) / 2)),
      inkRatio: inkRatioOf(left)
    };
    const secondSlice = {
      ...base,
      id: `${base.id}-b`,
      char: '',
      alpha: right,
      thumb: alphaThumb(right, size),
      sourceWidth: Math.max(4, Math.round((base.sourceWidth || size) / 2)),
      inkRatio: inkRatioOf(right)
    };
    replaceSlices([...slices.slice(0, index), first, secondSlice, ...slices.slice(index + 1)]);
    setStatus('已把宽连笔片拆分为两片，请核对分行对齐');
  };

  const pruneNoiseSlices = () => {
    const quality = evaluateSliceQuality(slices);
    const noiseIds = new Set(
      quality.entries.filter((entry) => entry.status === 'noise' && entry.id).map((entry) => entry.id)
    );
    if (!noiseIds.size) {
      setStatus('质量门控未发现孤立噪点');
      return;
    }
    const next = slices.filter((slice) => !noiseIds.has(slice.id));
    replaceSlices(next);
    setStatus(`已剔除 ${noiseIds.size} 个孤立噪点切片`);
  };

  const qualityGate = useMemo(
    () =>
      slices.length
        ? evaluateSliceQuality(slices)
        : { total: 0, high: 0, review: 0, noise: 0, entries: [] },
    [slices]
  );
  const qualityMap = useMemo(
    () => Object.fromEntries(qualityGate.entries.map((entry) => [entry.id, entry.status])),
    [qualityGate]
  );

  const selectedSlice =
    slices.find((slice) => slice.id === activeSliceId) || slices[0] || null;
  const selectedChar = selectedSlice?.char || '';
  const learnedVariantCount = Object.values(realGlyphBank).reduce(
    (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
    0
  );
  const learnedCharCount = Object.keys(realGlyphBank).length;
  const warpFit = gridWarpField ? gridWarpFieldStrength(gridWarpField) : 0;

  useEffect(() => {
    const learnedCanvas = learnedRef.current;
    if (!learnedCanvas || !selectedChar) return;
    const ctx = learnedCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, learnedCanvas.width, learnedCanvas.height);
    drawHighResGlyph(
      ctx,
      selectedChar,
      { x: 8, y: 8, width: learnedCanvas.width - 16, height: learnedCanvas.height - 16 },
      {
        inkColor: '#1F1D1A',
        inkAlpha: 0.92,
        ignoreRealBank: true,
        ...(learnedCharCount
          ? { gridWarpField, hvWidthRatio, edgeCrispness, brushParams }
          : {})
      }
    );
  }, [selectedChar, gridWarpField, hvWidthRatio, edgeCrispness, brushParams, learnedCharCount]);

  useEffect(() => {
    const canvas = maskRef.current;
    const slice = selectedSlice;
    if (!canvas || !slice?.alpha) return;
    const size = Math.round(Math.sqrt(slice.alpha.length)) || 96;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(size, size);
    for (let i = 0; i < slice.alpha.length; i += 1) {
      const ink = slice.alpha[i] || 0;
      image.data[i * 4] = 31;
      image.data[i * 4 + 1] = 29;
      image.data[i * 4 + 2] = 26;
      image.data[i * 4 + 3] = ink;
    }
    ctx.putImageData(image, 0, 0);
  }, [selectedSlice]);

  const genes = analysis ? analysis.genes : null;
  const levels = analysis ? analysis.granularity.levels : [];

  return (
    <div className="flex h-[calc(100vh-88px)] min-h-[560px] flex-col">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow mb-1">SESSION 2 · SAMPLE MODELING</p>
          <h1 className="font-display text-[24px] leading-tight tracking-[0.05em] text-ink">
            样本建模与笔迹基因
          </h1>
          <p className="mt-1.5 max-w-[680px] text-[12px] leading-relaxed text-ink-soft">
            上传 1–30+ 张手写照片，本地完成灰度、二值化、连通域切片与矩特征统计，提取属于你的笔迹基因。
          </p>
        </div>
        <div className="text-right text-[10.5px] text-ink-soft">
          {analysis
            ? `${analysis.tier.label} · 覆盖 ${Math.round(analysis.coverage * 100)}%`
            : sampleProfile.tierLabel}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-12 gap-4">
        <section className="glass-panel col-span-7 flex min-h-0 flex-col p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-semibold tracking-[0.04em] text-ink">样本采集台</h2>
            <span className="font-mono text-[10.5px] text-ink-soft">
              {samples.length} / 30 页
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="focus-ring flex items-center gap-1.5 text-[11px] font-medium text-ink"
            >
              <ImagePlus size={12} strokeWidth={1.9} />
              上传手写照片
            </button>
            <span className="h-3 w-px bg-[rgba(31,29,26,0.1)]" />
            <button
              type="button"
              onClick={toggleRedLines}
              aria-pressed={removeRed}
              className={`focus-ring text-[11px] transition-colors ${
                removeRed ? 'font-medium text-ink' : 'text-ink-soft hover:text-ink'
              }`}
            >
              {removeRed ? '已滤除红线' : '滤除红线 / 红字批注'}
            </button>
            <span className="h-3 w-px bg-[rgba(31,29,26,0.1)]" />
            <button
              type="button"
              onClick={() => loadBuiltin(4)}
              className="focus-ring flex items-center gap-1.5 text-[11px] text-ink-soft transition-colors hover:text-ink"
            >
              <Sparkles size={11} strokeWidth={1.8} />
              一键载入 4 页少样本
            </button>
            <button
              type="button"
              onClick={() => loadBuiltin(12)}
              className="focus-ring text-[11px] text-ink-soft transition-colors hover:text-ink"
            >
              12 页中样本
            </button>
            <button
              type="button"
              onClick={() => loadBuiltin(20)}
              className="focus-ring text-[11px] text-ink-soft transition-colors hover:text-ink"
            >
              20 页多样本
            </button>
            {samples.length ? (
              <button
                type="button"
                onClick={clearSamples}
                className="focus-ring ml-auto flex items-center gap-1 text-[10.5px] text-ink-soft transition-colors hover:text-ink"
              >
                <Trash2 size={10} strokeWidth={1.8} />
                清空
              </button>
            ) : null}
          </div>

          <div className="mt-3 border-t border-[rgba(31,29,26,0.06)] pt-2.5">
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="learn-text"
                className="text-[10.5px] font-medium tracking-[0.02em] text-ink"
              >
                粘贴本页对应文字（自动按行序绑定真迹字库）
              </label>
              <span className="shrink-0 font-mono text-[9px] text-ink-soft">
                {learnedCharCount} 字 / {learnedVariantCount} 变体
              </span>
            </div>
            <div className="mt-1.5 flex items-start gap-2">
              <textarea
                id="learn-text"
                value={learnText}
                onChange={(event) => setLearnText(event.target.value)}
                rows={2}
                placeholder="例如：春风又绿江南岸，明月何时照我还。"
                className="scroll-soft min-h-[42px] flex-1 resize-none rounded-lg border border-[rgba(31,29,26,0.09)] bg-[rgba(255,255,255,0.36)] px-2.5 py-1.5 text-[11px] leading-relaxed text-ink outline-none placeholder:text-ink-soft/50"
              />
              <button
                type="button"
                onClick={startLearning}
                className="btn-ink shrink-0 px-3 py-2 text-[11px] font-medium"
              >
                开始学习我的字迹
              </button>
            </div>
            <p className="mt-1.5 text-[9px] leading-relaxed text-ink-soft">
              {learnSummary
                ? `中文 ${learnSummary.cjk || 0} · 英文/数字 ${learnSummary.latinDigit || 0} · 标点 ${
                    learnSummary.punctuation || 0
                  } · 对齐 ${learnSummary.matched} / ${learnSummary.total} 字 · 未匹配切片 ${
                    learnSummary.unmatchedSlices
                  }`
                : '分行独立对齐：第 r 行切片只绑定第 r 行原文；单行多切/漏切不会牵连整页。无需任何外部 OCR。'}
            </p>
            {learnSummary?.lines?.length ? (
              <div className="mt-2 border-t border-[rgba(31,29,26,0.06)] pt-2">
                <div className="flex items-center justify-between text-[9px] text-ink-soft">
                  <span>分行独立对齐校验</span>
                  <span className="font-mono tabular-nums">
                    完整度 {learnSummary.completeness ?? 0}%
                  </span>
                </div>
                <div className="scroll-soft mt-1 flex gap-1 overflow-x-auto pb-0.5">
                  {learnSummary.lines.map((line) => (
                    <span
                      key={line.lineIndex}
                      title={`切片 ${line.sliceCount} / 原文 ${line.charCount}`}
                      className={`shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[8px] tabular-nums ${
                        line.status === '精准对齐'
                          ? 'border-[rgba(31,29,26,0.16)] text-ink-soft'
                          : 'border-[rgba(184,59,50,0.42)] text-[#B83B32]'
                      }`}
                    >
                      L{line.lineIndex} {line.sliceCount}/{line.charCount} {line.status}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="mt-1.5 flex items-center justify-between text-[9px]">
              <span className="text-ink-soft">质量门控</span>
              <span className="font-mono tabular-nums text-ink-soft">
                高质入库 <span className="text-ink">{qualityGate.high}</span> · 待复核{' '}
                {qualityGate.review} · 已拦截杂点 {qualityGate.noise}
              </span>
            </div>
          </div>

          <div className="scroll-soft mt-3 min-h-0 flex-1 overflow-y-auto rounded-lg border border-[rgba(31,29,26,0.05)] bg-[rgba(255,255,255,0.28)] p-3">
            {samples.length ? (
              <>
              <div className="grid grid-cols-8 gap-2">
                {samples.map((sample, index) => (
                  <figure key={sample.id} className="group relative">
                    <img
                      src={
                        compareId === sample.id
                          ? sample.thumb
                          : processedThumbs[sample.id] || sample.thumb
                      }
                      alt={`手写样本第 ${index + 1} 页`}
                      className="aspect-[3/4] w-full rounded-[8px] border border-[rgba(31,29,26,0.07)] object-cover transition-transform duration-150 group-hover:-translate-y-px"
                      onPointerDown={() => setCompareId(sample.id)}
                      onPointerUp={() => setCompareId('')}
                      onPointerLeave={() => setCompareId('')}
                      title="按住对比原图"
                    />
                    <div className="absolute inset-x-1 bottom-5 flex justify-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => rotateSample(sample.id, 3)}
                        aria-label={`第 ${index + 1} 页逆时针旋转 90°`}
                        className="rounded-full border border-[rgba(31,29,26,0.08)] bg-white/85 px-1.5 py-0.5 font-mono text-[8px] text-ink-soft backdrop-blur-sm hover:text-ink"
                      >
                        ↺ 90
                      </button>
                      <button
                        type="button"
                        onClick={() => rotateSample(sample.id, 1)}
                        aria-label={`第 ${index + 1} 页顺时针旋转 90°`}
                        className="rounded-full border border-[rgba(31,29,26,0.08)] bg-white/85 px-1.5 py-0.5 font-mono text-[8px] text-ink-soft backdrop-blur-sm hover:text-ink"
                      >
                        ↻ 90
                      </button>
                    </div>
                    <figcaption className="mt-1 text-center font-mono text-[8.5px] text-ink-soft">
                      {String(index + 1).padStart(2, '0')}
                    </figcaption>
                  </figure>
                ))}
              </div>
              <p className="mt-2 text-center text-[9px] text-ink-soft">
                长按缩略图对比原图 · 悬停可用 ↺ / ↻ 修正横拍方向
              </p>
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <p className="font-display text-[15px] tracking-[0.04em] text-ink">
                  还没有样本，也能一键深度体验
                </p>
                <p className="max-w-[340px] text-[10.5px] leading-relaxed text-ink-soft">
                  内置示例会生成带真实手写笔触的合成样张，并走完全相同的像素分析链路；也可以上传你自己的手写照片。
                </p>
              </div>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-[rgba(31,29,26,0.06)] pt-3 text-[10.5px] text-ink-soft">
            <span className="truncate pr-4">{busy ? '正在本地分析像素…' : status}</span>
            <span className="shrink-0">零上传 · 纯 Canvas</span>
          </div>
        </section>

        <aside className="scroll-soft col-span-5 flex min-h-0 flex-col gap-4 overflow-y-auto pr-0.5">
          <section className="glass-panel flex flex-col p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-semibold tracking-[0.04em] text-ink">个人笔迹基因</h2>
              <span className="text-[10px] text-ink-soft">
                {analysis ? `${analysis.tier.label} · ${analysis.pageCount} 页` : '等待分析'}
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-3 gap-x-4 gap-y-2.5">
              {[
                { label: '倾斜角', value: genes ? `${genes.slantDeg.toFixed(1)}°` : '—' },
                { label: '笔画粗细', value: genes ? `${genes.strokeWidth.toFixed(2)}px` : '—' },
                { label: '字号波动', value: genes ? `${genes.sizeVariance.toFixed(1)}` : '—' },
                {
                  label: '墨量占比',
                  value: genes ? `${(genes.densityRatio * 100).toFixed(1)}%` : '—'
                },
                {
                  label: '连笔倾向',
                  value: genes ? `${Math.round(genes.ligatureTendency * 100)}%` : '—'
                },
                {
                  label: '字形比例',
                  value: genes ? `${(genes.aspectRatio ?? 1).toFixed(2)}` : '—'
                },
                {
                  label: '扛肩倾角',
                  value: genes ? `+${(genes.shoulderAngleDeg ?? 0).toFixed(1)}°` : '—'
                },
                {
                  label: '拉丁前倾',
                  value: genes ? `${(genes.latinSlantDeg ?? 0) >= 0 ? '+' : ''}${(genes.latinSlantDeg ?? 0).toFixed(1)}°` : '—'
                },
                { label: '去重汉字', value: genes ? `${genes.uniqueGlyphs}` : '—' }
              ].map((item) => (
                <div key={item.label}>
                  <p className="text-[9.5px] text-ink-soft">{item.label}</p>
                  <p className="mt-0.5 font-mono text-[12px] text-ink">{item.value}</p>
                </div>
              ))}
            </div>

            <div className="mt-3 border-t border-[rgba(31,29,26,0.06)] pt-2.5">
              <div className="flex items-center justify-between text-[9.5px] text-ink-soft">
                <span>建档：单笔画 → 连笔部件 → 整字流形 → 高频字块</span>
                <span>{analysis ? `${Math.round(analysis.coverage * 100)}%` : '0%'}</span>
              </div>
              <div className="mt-2 space-y-1.5">
                {levels.map((level) => {
                  const stat = analysis.stats[level.id];
                  const percent = stat.total ? Math.round((stat.ready / stat.total) * 100) : 0;
                  return (
                    <div key={level.id}>
                      <div className="flex items-center justify-between text-[10px]">
                        <span className={level.unlocked ? 'text-ink' : 'text-ink-soft/60'}>
                          {level.label}
                        </span>
                        <span className="font-mono text-[9px] text-ink-soft">
                          {level.unlocked ? `${stat.ready} / ${stat.total}` : '待解锁'}
                        </span>
                      </div>
                      <div className="mt-1 h-px w-full bg-[rgba(31,29,26,0.08)]">
                        <div
                          className={`h-px ${level.unlocked ? 'bg-ink/40' : 'bg-ink/10'}`}
                          style={{ width: `${level.unlocked ? Math.max(percent, 2) : 0}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="mt-2 text-[9px] text-ink-soft">
                渲染优先：高频字块 → 整字流形 → 连笔部件 → 单笔画
              </p>
            </div>
          </section>

          <section className="glass-panel flex flex-col p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-semibold tracking-[0.04em] text-ink">已提取真迹样本池</h2>
              <span className="font-mono text-[10px] text-ink-soft">
                {slices.length} 切片 · 96×96
              </span>
            </div>
            {slices.length ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[rgba(31,29,26,0.06)] pt-2 text-[9.5px]">
                <span className="text-ink-soft/70">单片微工具</span>
                <button
                  type="button"
                  onClick={mergeActiveWithNext}
                  className="focus-ring text-ink-soft transition-colors hover:text-ink"
                >
                  合并相邻两片
                </button>
                <button
                  type="button"
                  onClick={splitActiveSlice}
                  className="focus-ring text-ink-soft transition-colors hover:text-ink"
                >
                  拆分宽连笔片
                </button>
                <button
                  type="button"
                  onClick={pruneNoiseSlices}
                  className="focus-ring text-ink-soft transition-colors hover:text-ink"
                >
                  剔除杂点
                </button>
                <span className="ml-auto font-mono tabular-nums text-ink-soft/70">
                  {activeSliceId ? '已选 1 片' : '先点选切片'}
                </span>
              </div>
            ) : null}
            {slices.length ? (
              <div className="scroll-soft mt-3 grid max-h-[192px] grid-cols-6 gap-2 overflow-y-auto pr-0.5">
                {slices.map((slice) => (
                  <figure
                    key={slice.id}
                    onClick={() => setActiveSliceId(slice.id)}
                    className={`group relative cursor-pointer rounded-[8px] border bg-[rgba(255,255,255,0.3)] p-1 transition-colors duration-150 ${
                      activeSliceId === slice.id
                        ? 'border-ink/45'
                        : 'border-[rgba(31,29,26,0.07)] hover:border-ink/25'
                    }`}
                  >
                    <img
                      src={slice.thumb}
                      alt={`真迹切片 ${slice.id}`}
                      className="block aspect-square w-full object-contain"
                    />
                    <span
                      title={
                        qualityMap[slice.id] === 'high'
                          ? '高质入库'
                          : qualityMap[slice.id] === 'review'
                            ? '待复核'
                            : '已拦截杂点'
                      }
                      className={`absolute left-0.5 top-0.5 h-1.5 w-1.5 rounded-full ${
                        qualityMap[slice.id] === 'high'
                          ? 'bg-[#1F1D1A]'
                          : qualityMap[slice.id] === 'review'
                            ? 'border border-[#7A746B] bg-transparent'
                            : 'bg-[#B83B32]'
                      }`}
                    />
                    {activeSliceId === slice.id ? (
                      <input
                        autoFocus
                        maxLength={1}
                        defaultValue={slice.char || ''}
                        aria-label={`为切片 ${slice.id} 标注汉字`}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                        }}
                        onBlur={(event) => updateSliceChar(slice.id, event.target.value)}
                        className="mt-1 w-full rounded border border-ink/20 bg-white/70 px-0.5 py-0.5 text-center font-mono text-[10px] text-ink outline-none"
                      />
                    ) : (
                      <figcaption className="mt-0.5 text-center font-mono text-[8px] text-ink-soft">
                        {slice.char || slice.sourceWidth} · 96
                      </figcaption>
                    )}
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        removeSlice(slice.id);
                      }}
                      aria-label={`剔除切片 ${slice.id}`}
                      className="absolute right-0.5 top-0.5 hidden rounded-full border border-[rgba(31,29,26,0.1)] bg-white/85 p-0.5 text-ink-soft group-hover:block hover:text-ink"
                    >
                      <Trash2 size={8} strokeWidth={1.8} />
                    </button>
                  </figure>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[10px] leading-relaxed text-ink-soft">
                上传真实手写照片后，这里会展示 96×96 抗锯齿透明背景灰度墨量切片，可直接点选标注或剔除。
              </p>
            )}
            <p className="mt-2 text-[9px] text-ink-soft">
              4% 暗边缘内缩 · 透字抑制 · 红线滤除 · 轻度高斯平滑 · 自动居中留白
            </p>
          </section>

          <section className="glass-panel flex flex-col p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-semibold tracking-[0.04em] text-ink">
                原始裁剪 → 去残笔掩码 → 纯矢量重绘
              </h2>
              <span className="font-mono text-[10px] text-ink-soft">
                {selectedChar ? `当前字「${selectedChar}」` : '点选切片查看'}
              </span>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2.5">
              <div>
                <div className="flex aspect-square items-center justify-center rounded-lg border border-[rgba(31,29,26,0.06)] bg-[rgba(255,255,255,0.32)] p-1.5">
                  {selectedSlice ? (
                    <img
                      src={selectedSlice.thumb}
                      alt="原始裁剪真迹"
                      className="block h-full w-full object-contain"
                    />
                  ) : (
                    <span className="font-mono text-[9px] text-ink-soft/50">—</span>
                  )}
                </div>
                <p className="mt-1.5 text-center text-[9px] text-ink-soft">原始裁剪</p>
              </div>
              <div>
                <div className="flex aspect-square items-center justify-center rounded-lg border border-[rgba(31,29,26,0.06)] bg-[rgba(255,255,255,0.32)] p-1.5">
                  {selectedSlice ? (
                    <canvas
                      ref={maskRef}
                      width={96}
                      height={96}
                      aria-label="去残笔掩码"
                      className="block h-full w-full object-contain"
                    />
                  ) : (
                    <span className="font-mono text-[9px] text-ink-soft/50">—</span>
                  )}
                </div>
                <p className="mt-1.5 text-center text-[9px] text-ink-soft">
                  去残笔掩码
                  {selectedSlice?.prunedFragments ? (
                    <span className="ml-1 font-mono text-[8px] tabular-nums">
                      −{selectedSlice.prunedFragments}
                    </span>
                  ) : null}
                </p>
              </div>
              <div>
                <div className="rounded-lg border border-[rgba(31,29,26,0.06)] bg-[rgba(255,255,255,0.32)] p-1.5">
                  <canvas
                    ref={learnedRef}
                    width={112}
                    height={112}
                    aria-label="学习后重写效果"
                    className="block h-auto w-full"
                  />
                </div>
                <p className="mt-1.5 text-center text-[9px] text-ink-soft">纯矢量重绘笔锋</p>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[rgba(31,29,26,0.06)] pt-2.5 text-[9.5px]">
              <span className="text-ink-soft">
                九宫格拟合
                <span className="ml-1 font-mono text-ink">{warpFit.toFixed(1)}%</span>
              </span>
              <span className="text-ink-soft">
                横竖笔宽比
                <span className="ml-1 font-mono text-ink">{hvWidthRatio.toFixed(2)}</span>
              </span>
              <span className="text-ink-soft">
                真迹字库
                <span className="ml-1 font-mono text-ink">{learnedCharCount} 字</span>
              </span>
            </div>
            <div className="mt-3 border-t border-[rgba(31,29,26,0.06)] pt-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[9px] tracking-[0.12em] text-ink-soft/70">四向笔锋基因</span>
                <span className="font-mono text-[8px] tabular-nums text-ink-soft/60">
                  {strokeStyleProfile?.samples ? `${strokeStyleProfile.samples} 笔样本` : '待学习'}
                </span>
              </div>
              <div className="mt-1.5 grid grid-cols-4 gap-2">
                {[
                  ['横', strokeStyleProfile?.horizontal, 'archBias'],
                  ['竖', strokeStyleProfile?.vertical, 'verticalTapering'],
                  ['撇', strokeStyleProfile?.leftFalling, 'exitTaper'],
                  ['捺', strokeStyleProfile?.rightFalling, 'exitTaper']
                ].map(([label, group, key]) => (
                  <div
                    key={label}
                    className="rounded-md border border-[rgba(31,29,26,0.06)] bg-[rgba(255,255,255,0.28)] px-1.5 py-1"
                  >
                    <p className="text-[8.5px] text-ink-soft">{label}</p>
                    <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ink">
                      {group ? Number(group[key] || 0).toFixed(2) : '—'}
                    </p>
                    <p className="font-mono text-[7.5px] tabular-nums text-ink-soft/60">
                      起 {group ? Number(group.entryPress || 1).toFixed(2) : '—'}
                    </p>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-[8px] leading-relaxed text-ink-soft/60">
                横画微拱值为负代表自然上拱扛肩；竖画数值越小收笔越挺括。
              </p>
              {radicalProfile?.totalRadicals ? (
                <p className="mt-1 truncate font-mono text-[8px] tabular-nums text-ink-soft/60">
                  {Object.entries(radicalProfile.radicals)
                    .slice(0, 5)
                    .map(([key, item]) => `${key} ${Number(item.widthRatio).toFixed(2)}`)
                    .join(' · ')}
                </p>
              ) : null}
            </div>
            {!learnedCharCount ? (
              <p className="mt-2 text-[10px] leading-relaxed text-ink-soft">
                粘贴本页文字并点击「开始学习我的字迹」，第三栏会即时呈现九宫格结构变形场重写后的清秀效果。
              </p>
            ) : null}
          </section>
        </aside>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleFiles}
        aria-label="上传手写样本照片"
      />
    </div>
  );
}
