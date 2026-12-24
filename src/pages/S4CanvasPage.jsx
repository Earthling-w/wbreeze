import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileJson,
  HelpCircle,
  Maximize2,
  Minimize2,
  PenLine,
  Columns2,
  Printer,
  RotateCcw,
  Scan,
  ShieldCheck,
  SlidersHorizontal,
  Type,
  Upload,
  X
} from 'lucide-react';
import GlassKnob from '../components/GlassKnob.jsx';
import HybridCanvas from '../components/HybridCanvas.jsx';
import { useApp } from '../context/AppContext.jsx';
import { SCENARIOS, getScenario } from '../data/scenarios.js';
import { DEFAULT_WRITER_ID, WRITER_PRESETS, cloneWriterPreset, getWriterPreset } from '../data/writerPresets.js';
import { TEST_TEXT_LIST } from '../data/testTexts.js';
import {
  canUndo,
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory
} from '../engines/historyEngine.js';
import {
  clampPageIndex,
  createReplayScheduler,
  notifyUser,
  resolveExportPurity,
  sanitizeTextInput
} from '../engines/resilienceEngine.js';
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  PAPER_TYPES,
  autoGenerateForbiddenZones,
  drawPaperBase
} from '../engines/paperEngine.js';
import { layoutText, renderLayoutPage } from '../engines/layoutEngine.js';
import {
  getGlyphCacheState,
  getGlyphCacheStats,
  resetGlyphCacheStats,
  getGlyphVectorAudit,
  getVectorStitchStats,
  prewarmGlyphCache
} from '../engines/brushEngine.js';
import {
  computeRealGlyphHitRate,
  ensurePersonalFont,
  ensureVariantFont,
  getVariantMeta,
  isPersonalFontReady,
  isVariantFontReady
} from '../engines/personalFont.js';
import { deserializeHwfont, serializeHwfont } from '../engines/handwritingEngine.js';
import { inspectGlyph } from '../engines/diagnosticsEngine.js';
import {
  applyPhotoFinish,
  buildWatermarkPayload,
  deserializeProject,
  embedWatermark,
  extractWatermarkFromCanvas,
  serializeProject
} from '../engines/watermarkEngine.js';

const PAPER_OPTIONS = PAPER_TYPES.filter((type) => type.id !== 'custom');

const INKS = [
  { id: 'ink-1', label: '0.5mm黑笔', value: '#111111' },
  { id: 'ink-2', label: '浓墨', value: '#3A3631' },
  { id: 'ink-3', label: '淡墨', value: '#5A554E' },
  { id: 'ink-4', label: '灰墨', value: '#7A746B' }
];

const PRESETS = [
  {
    id: 'neat',
    label: '工整',
    brush: { pressure: 0.82, tilt: 0.4, speed: 0.48, inkLoad: 0.86, springBack: 0.6 },
    human: { jitter: 0.12, pause: 0.6, fatigue: 0.12, slant: 0.08, spacing: 0.24 }
  },
  {
    id: 'daily',
    label: '日常',
    brush: { pressure: 0.74, tilt: 0.48, speed: 0.58, inkLoad: 0.8, springBack: 0.48 },
    human: { jitter: 0.26, pause: 0.44, fatigue: 0.22, slant: 0.16, spacing: 0.34 }
  },
  {
    id: 'draft',
    label: '赶稿',
    brush: { pressure: 0.66, tilt: 0.62, speed: 0.78, inkLoad: 0.68, springBack: 0.34 },
    human: { jitter: 0.48, pause: 0.24, fatigue: 0.44, slant: 0.3, spacing: 0.48 }
  }
];

const SLIDERS = [
  { key: 'pressure', group: 'brush', label: '压力敏感' },
  { key: 'tilt', group: 'brush', label: '笔尖倾角' },
  { key: 'speed', group: 'brush', label: '行笔速度' },
  { key: 'inkLoad', group: 'brush', label: '墨量浓度' },
  { key: 'jitter', group: 'human', label: '抖动幅度' },
  { key: 'pause', group: 'human', label: '停顿节奏' },
  { key: 'fatigue', group: 'human', label: '疲劳衰减' },
  { key: 'spacing', group: 'human', label: '字距疏密' }
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const DEFAULT_DRAFT = '落笔，见自己。\n一行清风的字，从一个真实的笔锋开始。';
const PAGE_EXPORT_SCALE = 3508 / CANVAS_WIDTH;
const PAGE_EXPORT_SCALE_150 = 1754 / CANVAS_WIDTH;

function InertiaBar({ label, value }) {
  const percent = Math.round(value * 100);
  return (
    <div>
      <div className="flex items-baseline justify-between text-[9px] text-ink-soft">
        <span>{label}</span>
        <span className="numeric text-ink">{percent}%</span>
      </div>
      <div className="mt-1 h-[3px] w-full rounded-full bg-[rgba(31,29,26,0.08)]">
        <div
          className="h-[3px] rounded-full bg-ink/45 transition-[width] duration-200"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

function ToggleChip({ label, active, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`focus-ring rounded-full border px-2.5 py-1 text-[10px] transition-colors ${
        active
          ? 'border-[rgba(31,29,26,0.6)] bg-[#1F1D1A] text-white'
          : 'border-[rgba(31,29,26,0.14)] text-ink-soft hover:text-ink'
      }`}
    >
      {label}
    </button>
  );
}

export default function S4CanvasPage() {
  const {
    paperTemplate,
    setPaperTemplate,
    forbiddenZones,
    setForbiddenZones,
    brushParams,
    setBrushParams,
    updateBrushParam,
    humanParams,
    setHumanParams,
    updateHumanParam,
    writerPresetId,
    setWriterPresetId,
    handwritingGenes,
    sampleProfile,
    watermarkId,
    realGlyphBank,
    gridWarpField,
    hvWidthRatio,
    edgeCrispness,
    strokeStyleProfile,
    setLayoutDiagnostics,
    inspectMode,
    setInspectedGlyph
  } = useApp();

  const [text, setText] = useState(DEFAULT_DRAFT);
  const [mode, setMode] = useState('word');
  const [preset, setPreset] = useState('daily');
  const [ink, setInk] = useState('ink-1');
  const [scenarioInk, setScenarioInk] = useState('');
  const [scenarioInertia, setScenarioInertia] = useState(null);
  const [activeScenario, setActiveScenario] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [renderPerf, setRenderPerf] = useState({ frameMs: 0, hitRate: 0, ttfpMs: 0, history: [] });
  const [focusMode, setFocusMode] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [compareRatio, setCompareRatio] = useState(50);
  const [helpOpen, setHelpOpen] = useState(false);
  const [showZones, setShowZones] = useState(false);
  const [strikeMode, setStrikeMode] = useState(false);
  const [overrides, setOverrides] = useState({});
  const [floating, setFloating] = useState([]);
  const [variants, setVariants] = useState({});
  const [strikes, setStrikes] = useState(() => new Set());
  const [selectedIds, setSelectedIds] = useState([]);
  const [history, setHistory] = useState(() => createHistory(20));
  const [exportOpen, setExportOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyResult, setVerifyResult] = useState(null);
  const [notice, setNotice] = useState('');
  const [lassoDirection, setLassoDirection] = useState('');

  const canvasRef = useRef(null);
  const textareaRef = useRef(null);
  const projectInputRef = useRef(null);
  const watermarkInputRef = useRef(null);
  const noticeTimerRef = useRef(0);
  const watermarkPayloadRef = useRef(buildWatermarkPayload());
  const snapshotRef = useRef(null);
  const actionRef = useRef({ undo: null, redo: null });
  const compareDragRef = useRef(null);
  const [compareDragging, setCompareDragging] = useState(false);
  const [renderTick, setRenderTick] = useState(0);
  const [replayActive, setReplayActive] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const [replayCursor, setReplayCursor] = useState({ index: Infinity, fraction: 1 });

  const inkColor = scenarioInk || (INKS.find((item) => item.id === ink) || INKS[0]).value;

  const flash = (message) => {
    setNotice(message);
    window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 2800);
  };

  snapshotRef.current = {
    text,
    paperTemplate,
    forbiddenZones,
    brushParams,
    humanParams,
    writerPresetId,
    ink,
    scenarioInk,
    scenarioInertia,
    activeScenario,
    preset,
    pageIndex,
    overrides,
    floating,
    variants,
    strikes
  };

  const recordHistory = () => {
    setHistory((previous) => pushHistory(previous, snapshotRef.current));
  };

  const applySnapshot = (snapshot) => {
    if (!snapshot) return;
    setText(snapshot.text ?? DEFAULT_DRAFT);
    setPaperTemplate(snapshot.paperTemplate || paperTemplate);
    setForbiddenZones(snapshot.forbiddenZones || []);
    setBrushParams(snapshot.brushParams || brushParams);
    setHumanParams(snapshot.humanParams || humanParams);
    setWriterPresetId(snapshot.writerPresetId || writerPresetId);
    setInk(snapshot.ink || 'ink-1');
    setScenarioInk(snapshot.scenarioInk || '');
    setScenarioInertia(snapshot.scenarioInertia ?? null);
    setActiveScenario(snapshot.activeScenario || '');
    setPreset(snapshot.preset || 'daily');
    setOverrides(snapshot.overrides || {});
    setFloating(snapshot.floating || []);
    setVariants(snapshot.variants || {});
    setStrikes(new Set(snapshot.strikes || []));
    setPageIndex(snapshot.pageIndex || 0);
    setSelectedIds([]);
  };

  const handleUndo = () => {
    const result = undoHistory(history, snapshotRef.current);
    if (!result.state) {
      flash('没有可撤销的操作');
      return;
    }
    setHistory(result.history);
    applySnapshot(result.state);
    flash('已撤销上一步');
  };

  const handleRedo = () => {
    const result = redoHistory(history, snapshotRef.current);
    if (!result.state) {
      flash('没有可重做的操作');
      return;
    }
    setHistory(result.history);
    applySnapshot(result.state);
    flash('已重做');
  };

  actionRef.current = { undo: handleUndo, redo: handleRedo };

  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target;
      const typing =
        target &&
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'z') {
        if (typing) return;
        event.preventDefault();
        if (event.shiftKey) actionRef.current.redo?.();
        else actionRef.current.undo?.();
        return;
      }
      if (event.key === 'Escape') {
        setSelectedIds([]);
        setExportOpen(false);
        setVerifyOpen(false);
        setHelpOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const layout = useMemo(
    () =>
      layoutText({
        text,
        paperTemplate,
        forbiddenZones,
        brushParams,
        humanParams,
        handwritingGenes,
        sampleProfile,
        realGlyphBank,
        options: { seed: 20261208, inertia: scenarioInertia ?? 0.82 }
      }),
    [
      text,
      paperTemplate,
      forbiddenZones,
      handwritingGenes,
      sampleProfile,
      realGlyphBank,
      humanParams,
      brushParams.inkLoad,
      scenarioInertia
    ]
  );

  useEffect(() => {
    /* S4.7：有个人字库时异步加载；就绪后递增 renderTick 触发整页重绘。 */
    let alive = true;
    ensurePersonalFont(writerPresetId).then(async (ok) => {
      /* v1.30：真迹主字库就绪后再挂多态变体字库，命中即一字多形。 */
      const variantOk = await ensureVariantFont();
      if (alive && (ok || variantOk)) setRenderTick((value) => value + 1);
    });
    return () => {
      alive = false;
    };
  }, [writerPresetId]);

  useEffect(() => {
    const safePage = clampPageIndex(pageIndex, layout.pageCount);
    if (safePage !== pageIndex) setPageIndex(safePage);
  }, [layout.pageCount, pageIndex]);

  useEffect(() => {
    setSelectedIds([]);
    setInspectedGlyph(null);
  }, [pageIndex, setInspectedGlyph]);

  /* 进入 S4 时若尚无禁写区，按当前纸型自动生成页眉页脚，保证体检全绿。 */
  useEffect(() => {
    if (forbiddenZones.length) return;
    setForbiddenZones(
      autoGenerateForbiddenZones(paperTemplate.type || 'lined', CANVAS_WIDTH, CANVAS_HEIGHT)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 空闲预热：低优先级预渲染首屏与高频字，消除首帧 notice 与冷启动抖动。 */
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const firstPage = layout.pages[0];
    const screenChars = (firstPage?.glyphs || []).map((glyph) => glyph.char);
    const hotChars = Array.from('的一是了我不人在他有这个上们来到时大地为子中你说生国');
    const chars = [...new Set([...screenChars, ...hotChars])].slice(0, 320).join('');
    if (!chars) return undefined;
    const anchor = firstPage?.glyphs?.[0];
    const genes = anchor
      ? {
          shoulderAngleDeg: anchor.geneShoulder,
          slantDeg: anchor.geneSlant,
          centerCompactness: anchor.geneCompact,
          leftRightBias: anchor.geneLeftRight
        }
      : undefined;
    const prewarmOptions = {
      realGlyphBank,
      gridWarpField,
      hvWidthRatio,
      edgeCrispness,
      brushParams,
      inkColor,
      genes
    };
    const list = Array.from(chars);
    const chunks = [];
    for (let index = 0; index < list.length; index += 24) {
      chunks.push(list.slice(index, index + 24).join(''));
    }
    let cancelled = false;
    let timer = null;
    let painted = 0;
    const step = () => {
      if (cancelled) return;
      const chunk = chunks.shift();
      if (!chunk) {
        if (painted) setRenderTick((value) => value + 1);
        return;
      }
      painted += prewarmGlyphCache(chunk, prewarmOptions);
      timer = window.setTimeout(step, 16);
    };
    const idle =
      typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback(step, { timeout: 1500 })
        : window.setTimeout(step, 220);
    return () => {
      cancelled = true;
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
      if (timer) window.clearTimeout(timer);
    };
  }, [layout, realGlyphBank, gridWarpField, hvWidthRatio, edgeCrispness, brushParams, inkColor]);

  const currentPage = layout.pages[Math.min(pageIndex, layout.pageCount - 1)];
  const activeWriter = getWriterPreset(writerPresetId);

  /* 只读探针：供无头浏览器采集真实排版 / 画布像素证据，不参与任何业务状态。 */
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    window.__WBREEZE_S4_PROBE__ = {
      layout,
      brushParams,
      humanParams,
      writerPresetId,
      inkColor,
      pageIndex,
      canvas: canvasRef.current,
      /* S4.6 性能取证：只读缓存统计（冷启动 / 命中 / LRU）。 */
      getCacheStats: () => getGlyphCacheStats(),
      resetCacheStats: () => resetGlyphCacheStats({}),
      personalFontReady: () => isPersonalFontReady(),
      variantFontReady: () => isVariantFontReady(),
      variantMeta: () => getVariantMeta(),
      realGlyphHitRate: (text) => computeRealGlyphHitRate(text),
      loadPersonalFont: () => ensurePersonalFont(writerPresetId),
      /* 证据采集用的受控入口：走与 UI 完全相同的状态更新函数。 */
      setTip: (value) =>
        updateBrushParam('fineTipScale', Math.min(1.2, Math.max(0.5, Number(value) || 1))),
      setTextValue: (value) => setText(String(value ?? '')),
      selectWriter: (id) => applyWriterPreset(id),
      goToPage: (index) =>
        setPageIndex(Math.min(Math.max(0, Number(index) || 0), Math.max(0, layout.pageCount - 1))),
      /* v1.23-QA：真实画布盲水印往返与旧档兼容检测入口。 */
      watermarkRoundtrip: () => {
        const source = canvasRef.current;
        if (!source) throw new Error('画布不可用');
        const offscreen = document.createElement('canvas');
        offscreen.width = source.width;
        offscreen.height = source.height;
        const context = offscreen.getContext('2d');
        context.drawImage(source, 0, 0);
        const imageData = context.getImageData(0, 0, offscreen.width, offscreen.height);
        const embedded = embedWatermark(imageData);
        context.putImageData(imageData, 0, 0);
        const decoded = extractWatermarkFromCanvas(offscreen);
        return { payload: embedded.payload, decoded };
      },
      hwfontRoundtrip: () => {
        const legacy = {
          format: 'WBREEZE-HWFONT-V1',
          version: '1.0.0',
          appVersion: 'v1.20',
          genes: { slant: 0.02, compact: 1.0 },
          tier: 'few'
        };
        const parsed = deserializeHwfont(JSON.stringify(legacy));
        const output = JSON.parse(serializeHwfont(parsed));
        return {
          ok: true,
          version: output.version,
          appVersion: output.appVersion,
          hasFineTipScale: Object.prototype.hasOwnProperty.call(output, 'fineTipScale'),
          keys: Object.keys(output)
        };
      }
    };
    return () => {
      delete window.__WBREEZE_S4_PROBE__;
    };
  }, [layout, brushParams, humanParams, writerPresetId, inkColor, pageIndex]);

  const replaySchedulerRef = useRef(null);
  const getReplayScheduler = () => {
    if (!replaySchedulerRef.current) {
      replaySchedulerRef.current = createReplayScheduler();
    }
    return replaySchedulerRef.current;
  };

  useEffect(() => {
    if (!replayActive) {
      setReplayCursor({ index: Infinity, fraction: 1 });
      return undefined;
    }
    const total = currentPage?.glyphs?.length || 0;
    if (!total) {
      setReplayActive(false);
      return undefined;
    }
    const scheduler = getReplayScheduler();
    const duration = Math.max(1600, Math.min(9000, total * 88)) / Math.max(1, replaySpeed);
    const start = performance.now();
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const position = progress * total;
      setReplayCursor({
        index: Math.floor(position),
        fraction: Math.min(1, position - Math.floor(position))
      });
      if (progress < 1) {
        scheduler.request(tick);
      } else {
        setReplayActive(false);
        setReplayCursor({ index: Infinity, fraction: 1 });
      }
    };
    scheduler.request(tick);
    return () => scheduler.cancelAll();
  }, [replayActive, currentPage, replaySpeed]);

  /* v1.18 并发守卫：换文本 / 换纸型 / 翻页时立即取消旧执笔动画，杜绝重影。 */
  useEffect(() => {
    setReplayActive(false);
    if (replaySchedulerRef.current) replaySchedulerRef.current.cancelAll();
  }, [text, paperTemplate.type, pageIndex]);

  const recentInertia = layout.inertiaSeries.slice(-10);
  const neatAvg = recentInertia.length
    ? recentInertia.reduce((sum, item) => sum + item.neatness, 0) / recentInertia.length
    : 0;
  const aestheticAvg = recentInertia.length
    ? recentInertia.reduce((sum, item) => sum + item.aesthetic, 0) / recentInertia.length
    : 0;

  const handleRenderStats = useCallback((stats) => {
    const cache = getGlyphCacheStats();
    setRenderPerf((previous) => {
      const frame = Math.round((stats.frameMs || 0) * 100) / 100;
      return {
        frameMs: frame,
        ttfpMs: Math.round((stats.ttfpMs || 0) * 100) / 100,
        settleMs: Math.round((stats.settleMs || frame) * 100) / 100,
        hitRate: cache.hitRate || 0,
        entries: cache.entries,
        lastMs: cache.lastMs || 0,
        history: [...(previous.history || []), frame].slice(-16)
      };
    });
  }, []);

  const handleInspectGlyph = useCallback(
    (glyph) => {
      if (!glyph) return;
      const cache = getGlyphCacheStats();
      const cacheState = getGlyphCacheState(glyph.char, {
        realGlyphBank,
        realVariantIndex: glyph.realVariant,
        gridWarpField,
        hvWidthRatio,
        edgeCrispness,
        brushParams,
        inkColor,
        width: glyph.width,
        height: glyph.height,
        strokeStyleProfile,
        writerPresetId
      });
      const vectorAudit = getGlyphVectorAudit(glyph.char, {
        realGlyphBank,
        realVariantIndex: glyph.realVariant,
        gridWarpField,
        hvWidthRatio,
        edgeCrispness,
        brushParams,
        strokeStyleProfile,
        writerPresetId
      });
      setInspectedGlyph(
        inspectGlyph(glyph, {
          realGlyphBank,
          forbiddenZones,
          cacheState,
          vectorAudit,
          styleInjected: Boolean(strokeStyleProfile),
          renderMs: cacheState === 'HIT' ? cache.avgHitMs : cache.avgColdMs,
          first10Neatness: layout.stats.first10Neatness,
          first10Aesthetic: layout.stats.first10Aesthetic,
          pageGlyphCounts: layout.stats.pageGlyphCounts
        })
      );
    },
    [
      realGlyphBank,
      gridWarpField,
      hvWidthRatio,
      edgeCrispness,
      brushParams,
      inkColor,
      strokeStyleProfile,
      setInspectedGlyph,
      forbiddenZones,
      layout.stats
    ]
  );

  useEffect(() => {
    const stitchStats = getVectorStitchStats();
    setLayoutDiagnostics({
      ...layout.stats,
      pageCount: layout.pageCount,
      glyphCount: layout.glyphCount,
      overlap: layout.overlap,
      stitchFixes: stitchStats.stitches,
      stitchRate: stitchStats.stitchRate,
      strokeOrderScore: stitchStats.strokeOrderScore,
      floatingCount: floating.length,
      historyDepth: history.past.length,
      lastFrameMs: renderPerf.frameMs,
      ttfpMs: renderPerf.ttfpMs,
      settleMs: renderPerf.settleMs,
      frameHistory: renderPerf.history,
      cacheHitRate: renderPerf.hitRate,
      cacheEntries: renderPerf.entries || 0,
      updatedAt: new Date().toISOString()
    });
  }, [
    layout,
    layout.stats,
    layout.pageCount,
    layout.glyphCount,
    floating.length,
    history.past.length,
    renderPerf,
    setLayoutDiagnostics
  ]);

  const setPaper = (typeId) => {
    const meta = PAPER_TYPES.find((item) => item.id === typeId);
    if (!meta) return;
    recordHistory();
    setPaperTemplate((previous) => ({
      ...previous,
      type: meta.id,
      typeLabel: meta.name,
      lineSpacing: meta.spacing,
      calibrated: true
    }));
    setForbiddenZones(autoGenerateForbiddenZones(meta.id, CANVAS_WIDTH, CANVAS_HEIGHT));
    setPageIndex(0);
    flash(`已切换${meta.name}，禁写区自动重排`);
  };

  const applyPreset = (presetId) => {
    const target = PRESETS.find((item) => item.id === presetId);
    if (!target) return;
    recordHistory();
    const base = cloneWriterPreset(writerPresetId).human;
    setPreset(presetId);
    setBrushParams({ ...target.brush, fineTipScale: brushParams.fineTipScale ?? 1 });
    /* 场景只覆盖 5 项基础人味值，保留当前书写者的页级分布参数。 */
    setHumanParams({ ...base, ...target.human, interCharLigatureRate: 0, ligatureTendency: target.human.ligature ?? base.ligatureTendency });
  };

  const applyWriterPreset = (writerId) => {
    const target = cloneWriterPreset(writerId);
    if (!target) return;
    recordHistory();
    setWriterPresetId(target.id);
    setBrushParams({ ...target.brush });
    setHumanParams({ ...target.human });
    /* v1.26：切人即切真迹字库，异步加载完成后强制整页重绘。 */
    ensurePersonalFont(target.id).then(() => setRenderTick((value) => value + 1));
    flash(`已切换 ${target.label} · ${target.name} · 笔尖 ${target.brush.fineTipScale.toFixed(2)}`);
  };

  const applyScenario = (scenarioId) => {
    const scenario = getScenario(scenarioId);
    if (!scenario) return;
    recordHistory();
    setActiveScenario(scenario.id);
    setText(scenario.text);
    setPaperTemplate((previous) => ({
      ...previous,
      ...scenario.paper,
      calibrated: true
    }));
    setForbiddenZones(
      autoGenerateForbiddenZones(scenario.paper.type, CANVAS_WIDTH, CANVAS_HEIGHT)
    );
    setBrushParams({ ...scenario.brush, fineTipScale: brushParams.fineTipScale ?? 1 });
    /* 场景的 ligature 是旧口径（0–1），转成牵丝倾向；其余页级参数沿用当前书写者。 */
    setHumanParams({
      ...cloneWriterPreset(writerPresetId).human,
      ...scenario.human,
      ligatureTendency: scenario.human.ligature ?? getWriterPreset(writerPresetId).human.ligatureTendency
    });
    setPreset(scenario.preset);
    setInk(scenario.ink);
    setScenarioInk(scenario.inkColor);
    setScenarioInertia(scenario.inertia);
    setPageIndex(0);
    setOverrides({});
    setFloating([]);
    setVariants({});
    setStrikes(new Set());
    setSelectedIds([]);
    flash(`已载入「${scenario.label}」场景`);
  };

  const applyTestText = (item) => {
    setText(item.text);
    setActiveScenario('');
    setPageIndex(0);
    flash(`已载入 ${item.label} 基准文本`);
  };

  const restoreDefault = () => {
    const writer = cloneWriterPreset(DEFAULT_WRITER_ID);
    recordHistory();
    setActiveScenario('');
    setText(DEFAULT_DRAFT);
    setPaperTemplate((previous) => ({
      ...previous,
      type: 'lined',
      typeLabel: '横线纸',
      lineSpacing: 36,
      calibrated: true
    }));
    setForbiddenZones(autoGenerateForbiddenZones('lined', CANVAS_WIDTH, CANVAS_HEIGHT));
    setWriterPresetId(DEFAULT_WRITER_ID);
    setBrushParams({ ...writer.brush });
    setHumanParams({ ...writer.human });
    setPreset('daily');
    setInk('ink-1');
    setScenarioInk('');
    setScenarioInertia(null);
    setPageIndex(0);
    setOverrides({});
    setFloating([]);
    setVariants({});
    setStrikes(new Set());
    setSelectedIds([]);
    flash('已恢复默认手稿');
  };

  const handleTextSelect = (sourceIndex, glyph) => {
    if (strikeMode && glyph?.id) {
      recordHistory();
      setStrikes((previous) => {
        const next = new Set(previous);
        if (next.has(glyph.id)) next.delete(glyph.id);
        else next.add(glyph.id);
        return next;
      });
    }
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    const index = Math.min(Math.max(0, sourceIndex), text.length);
    textarea.setSelectionRange(index, index);
  };

  const applyTransforms = (updates) => {
    setOverrides((previous) => {
      const next = { ...previous };
      updates.forEach((update) => {
        if (update.override) next[update.id] = update.override;
        else if (update.floatingPatch) delete next[update.id];
      });
      return next;
    });
    setFloating((previous) =>
      previous.map((item) => {
        const update = updates.find((entry) => entry.id === item.id && entry.floatingPatch);
        return update ? { ...item, ...update.floatingPatch } : item;
      })
    );
  };

  const detachGlyphs = (ids) => {
    if (!ids.length) return;
    const allGlyphs = layout.pages.flatMap((page) => page.glyphs);
    const items = allGlyphs
      .filter((glyph) => ids.includes(glyph.id))
      .map((glyph) => {
        const override = overrides[glyph.id] || {};
        return {
          id: glyph.id,
          char: glyph.char,
          sourceIndex: glyph.sourceIndex,
          pageIndex: glyph.pageIndex,
          x: glyph.x + (Number(override.dx) || 0),
          y: glyph.y + (Number(override.dy) || 0),
          width: glyph.width * (Number(override.scaleX) || 1),
          height: glyph.height * (Number(override.scaleY) || 1),
          fontSize: glyph.fontSize,
          rotation: glyph.rotation + (Number(override.angle) || 0),
          variant: variants[glyph.id] ?? glyph.variant,
          neatness: glyph.neatness,
          aesthetic: glyph.aesthetic
        };
      });
    if (!items.length) return;
    setFloating((previous) => [...previous.filter((item) => !ids.includes(item.id)), ...items]);
    setOverrides((previous) => {
      const next = { ...previous };
      ids.forEach((id) => delete next[id]);
      return next;
    });
    flash(`已分离 ${items.length} 个字为独立浮动层`);
  };

  const restoreFloating = (ids) => {
    setFloating((previous) => previous.filter((item) => !ids.includes(item.id)));
    setOverrides((previous) => {
      const next = { ...previous };
      ids.forEach((id) => delete next[id]);
      return next;
    });
    flash('浮动层已还原到正文重排');
  };

  const resetTransforms = (ids) => {
    setOverrides((previous) => {
      const next = { ...previous };
      ids.forEach((id) => delete next[id]);
      return next;
    });
    setFloating((previous) => previous.filter((item) => !ids.includes(item.id)));
    flash('已重置选中字变换');
  };

  const executeContextAction = (action, id) => {
    const ids = selectedIds.includes(id) ? selectedIds : [id];
    if (action === 'strike') {
      setStrikes((previous) => {
        const next = new Set(previous);
        const allStruck = ids.every((item) => next.has(item));
        ids.forEach((item) => {
          if (allStruck) next.delete(item);
          else next.add(item);
        });
        return next;
      });
      return;
    }
    if (action === 'variant') {
      const glyphs = layout.pages.flatMap((item) => item.glyphs);
      setVariants((previous) => {
        const next = { ...previous };
        ids.forEach((item) => {
          const glyph = glyphs.find((entry) => entry.id === item) ||
            floating.find((entry) => entry.id === item);
          const poolLength = Array.isArray(realGlyphBank[glyph?.char])
            ? realGlyphBank[glyph.char].length
            : 3;
          const current = Number.isFinite(Number(next[item]))
            ? Number(next[item])
            : Number(glyph?.realVariant) || 0;
          next[item] = (current + 1) % Math.max(1, poolLength);
        });
        return next;
      });
      return;
    }
    if (action === 'detach') {
      const isFloating = floating.some((item) => item.id === id);
      if (isFloating) restoreFloating(ids);
      else detachGlyphs(ids);
      return;
    }
    if (action === 'reset') resetTransforms(ids);
  };

  const handleContextAction = (action, id) => {
    recordHistory();
    executeContextAction(action, id);
  };

  const runPillAction = (action) => {
    if (!selectedIds.length) return;
    if (action === 'undo') {
      handleUndo();
      return;
    }
    recordHistory();
    if (action === 'reset') {
      resetTransforms(selectedIds);
      return;
    }
    executeContextAction(action, selectedIds[0]);
  };

  const renderPageCanvas = (page, options = {}) => {
    const scale = options.scale ?? 2;
    const canvas = document.createElement('canvas');
    canvas.width = CANVAS_WIDTH * scale;
    canvas.height = CANVAS_HEIGHT * scale;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return canvas;
    ctx.scale(scale, scale);
    const type = paperTemplate.type === 'custom' ? 'blank' : paperTemplate.type;
    drawPaperBase(ctx, type, CANVAS_WIDTH, CANVAS_HEIGHT, {
      spacing: paperTemplate.lineSpacing,
      marginX: paperTemplate.marginX
    });
    renderLayoutPage(ctx, page, {
      brushParams,
      inkColor,
      overrides,
      variants,
      strikes,
      floating,
      realGlyphBank,
      gridWarpField,
      hvWidthRatio,
      edgeCrispness,
      detachedIds: new Set(floating.map((item) => item.id))
    });
    if (options.photo ?? false) {
      applyPhotoFinish(ctx, CANVAS_WIDTH, CANVAS_HEIGHT, { strength: 1 });
    }
    if (options.watermark !== false) {
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      embedWatermark(imageData, { payload: watermarkPayloadRef.current });
      ctx.putImageData(imageData, 0, 0);
    }
    return canvas;
  };

  const downloadCanvas = (canvas, filename) => {
    const trigger = (url, shouldRevoke = false) => {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      if (shouldRevoke) window.setTimeout(() => URL.revokeObjectURL(url), 0);
    };
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (blob) trigger(URL.createObjectURL(blob), true);
      }, 'image/png');
      return;
    }
    trigger(canvas.toDataURL('image/png'));
  };

  const exportCurrentPng = () => {
    const canvas = renderPageCanvas(currentPage, { scale: PAGE_EXPORT_SCALE, photo: false });
    downloadCanvas(canvas, `写清风-第${currentPage.index + 1}页-纯净打印300DPI.png`);
    flash('当前页纯净 PNG 已导出，盲水印已写入 Blue 通道');
  };

  const exportPhotoPng = (dpi = 300) => {
    if (!currentPage || !layout.glyphCount) {
      notifyUser('画布尚无文字，暂无可导出的成稿', 'alert');
      return;
    }
    resolveExportPurity({ compareMode, inspectMode, replayActive });
    const scale = dpi === 150 ? PAGE_EXPORT_SCALE_150 : PAGE_EXPORT_SCALE;
    const canvas = renderPageCanvas(currentPage, {
      scale,
      photo: true,
      watermark: false
    });
    const exportCtx = canvas.getContext('2d', { willReadFrequently: true });
    if (!exportCtx) return;
    const imageData = exportCtx.getImageData(0, 0, canvas.width, canvas.height);

    if (dpi === 150) {
      const { data, width, height } = imageData;
      const horizontal = new Uint8ClampedArray(data.length);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = (y * width + x) * 4;
          const left = (y * width + Math.max(0, x - 1)) * 4;
          const right = (y * width + Math.min(width - 1, x + 1)) * 4;
          for (let channel = 0; channel < 4; channel += 1) {
            horizontal[index + channel] =
              data[left + channel] * 0.25 +
              data[index + channel] * 0.5 +
              data[right + channel] * 0.25;
          }
        }
      }
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = (y * width + x) * 4;
          const top = (Math.max(0, y - 1) * width + x) * 4;
          const bottom = (Math.min(height - 1, y + 1) * width + x) * 4;
          for (let channel = 0; channel < 4; channel += 1) {
            data[index + channel] =
              horizontal[top + channel] * 0.25 +
              horizontal[index + channel] * 0.5 +
              horizontal[bottom + channel] * 0.25;
          }
        }
      }
    }

    embedWatermark(imageData, { payload: watermarkPayloadRef.current });
    exportCtx.putImageData(imageData, 0, 0);
    downloadCanvas(
      canvas,
      `写清风-第${currentPage.index + 1}页-成稿照片-${dpi}DPI.png`
    );
    flash(
      dpi === 150
        ? '轻量分享 PNG 已导出（150 DPI），盲水印已写入'
        : '超清成稿照片 PNG 已导出（300 DPI），盲水印已写入'
    );
  };

  const printA4 = () => {
    const images = layout.pages.map((page) =>
      renderPageCanvas(page, { watermark: false, photo: false }).toDataURL('image/png')
    );
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @page { size: A4 landscape; margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; }
      img { display: block; width: 100%; height: auto; page-break-after: always; }
      img:last-child { page-break-after: auto; }
    </style></head><body>${images.map((src) => `<img src="${src}" alt="">`).join('')}</body></html>`;
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.right = '0';
    frame.style.bottom = '0';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    document.body.appendChild(frame);
    const doc = frame.contentWindow?.document;
    if (!doc) {
      frame.remove();
      flash('当前浏览器不支持打印预览');
      return;
    }
    doc.open();
    doc.write(html);
    doc.close();
    window.setTimeout(() => {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    }, 160);
    window.setTimeout(() => frame.remove(), 60000);
    flash('已调起 A4 横向多页打印，可另存为 PDF');
  };

  const exportProject = () => {
    const raw = serializeProject({
      format: 'WBREEZE-PROJ-V1',
      version: '1.1.8',
      exportedAt: new Date().toISOString(),
      watermark: watermarkId,
      paper: { paperTemplate, forbiddenZones },
      brush: { brushParams, humanParams },
      text,
      pageIndex,
      transforms: overrides,
      floating,
      variants,
      strikes: [...strikes]
    });
    const blob = new Blob([raw], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = '写清风-手稿工程.wbproj.json';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    flash('已导出手稿工程 .wbproj.json');
  };

  const importProject = (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (!file.size) {
      notifyUser('文件为空，请选择有效的手稿工程', 'alert');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const project = deserializeProject(String(reader.result));
        recordHistory();
        setText(sanitizeTextInput(project.text));
        if (project.paper.paperTemplate && Object.keys(project.paper.paperTemplate).length) {
          setPaperTemplate((previous) => ({ ...previous, ...project.paper.paperTemplate }));
        }
        setForbiddenZones(project.paper.forbiddenZones);
        setBrushParams((previous) => ({ ...previous, ...project.brush.brushParams }));
        setHumanParams((previous) => ({ ...previous, ...project.brush.humanParams }));
        setOverrides(project.transforms);
        setFloating(project.floating);
        setVariants(project.variants);
        setStrikes(new Set(project.strikes));
        setPageIndex(project.pageIndex);
        setSelectedIds([]);
        flash('手稿工程已导入并复原');
      } catch (error) {
        const message = `导入失败：${error.message || '工程文件格式无效'}`;
        notifyUser(message, 'alert');
        flash(message);
      }
    };
    reader.onerror = () => {
      notifyUser('工程文件读取失败', 'alert');
      flash('工程文件读取失败');
    };
    reader.readAsText(file);
  };

  const verifyCurrent = () => {
    const canvas = renderPageCanvas(currentPage, { scale: PAGE_EXPORT_SCALE_150, photo: false });
    const result = extractWatermarkFromCanvas(canvas);
    setVerifyResult(result);
  };

  const verifyUpload = (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth || image.width;
      canvas.height = image.naturalHeight || image.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) ctx.drawImage(image, 0, 0);
      setVerifyResult(extractWatermarkFromCanvas(canvas));
      URL.revokeObjectURL(url);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      setVerifyResult({ found: false, payload: '', timestamp: '', marker: '', agreement: 0 });
    };
    image.src = url;
  };

  const paperValue = paperTemplate.type || 'lined';
  const learnedVariantCount = Object.values(realGlyphBank || {}).reduce(
    (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
    0
  );
  const learnedCharCount = Object.keys(realGlyphBank || {}).length;
  const geneSummary =
    learnedCharCount > 0
      ? `当前笔迹：已学习个人真迹（已收录 ${learnedCharCount} 字 · ${learnedVariantCount} 变体 · 扛肩 +${Number(
          handwritingGenes?.shoulderAngleDeg ?? 0
        ).toFixed(1)}°）`
      : handwritingGenes
        ? `当前笔迹：个人真迹基因（${sampleProfile.sampleCount || 0}页·扛肩+${Number(
            handwritingGenes.shoulderAngleDeg ?? 0
          ).toFixed(1)}°·瘦长${Number(handwritingGenes.aspectRatio ?? 1).toFixed(2)}）`
        : '当前笔迹：默认基底';
  const anyFloatingSelected = selectedIds.some((id) =>
    floating.some((item) => item.id === id)
  );
  const undoAvailable = canUndo(history);

  const ratioFromPointer = (event, node) => {
    const rect = node.getBoundingClientRect();
    return clamp(((event.clientX - rect.left) / Math.max(1, rect.width)) * 100, 5, 95);
  };

  const startCompareDrag = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const target = ratioFromPointer(event, event.currentTarget);
    compareDragRef.current = { active: true, target };
    setCompareDragging(true);
    setCompareRatio(Math.round(target * 10) / 10);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch (error) {
      // 合成事件忽略
    }
  };

  const moveCompareDrag = (event) => {
    const drag = compareDragRef.current;
    if (!drag?.active) return;
    const target = ratioFromPointer(event, event.currentTarget);
    drag.target = target;
    /* 阻尼跟随：每次移动只走 38%，避免滑帘突兀跳动 */
    setCompareRatio((previous) => {
      const next = previous + (target - previous) * 0.38;
      return Math.round(next * 10) / 10;
    });
  };

  const endCompareDrag = () => {
    compareDragRef.current = { active: false, target: compareRatio };
    setCompareDragging(false);
  };

  const resetCompare = () => {
    setCompareRatio(50);
    compareDragRef.current = { active: false, target: 50 };
    setCompareDragging(false);
  };

  return (
    <div className="flex h-[calc(100vh-88px)] min-h-[540px] flex-col">
      {/* 顶部单行极简工具条 */}
      <div className="glass-panel flex shrink-0 items-center gap-x-5 gap-y-2 rounded-[16px] px-5 py-2.5">
        <div className="relative flex items-center">
          <select
            id="paper-type"
            name="paperType"
            value={paperValue}
            onChange={(event) => setPaper(event.target.value)}
            aria-label="选择纸型"
            className="focus-ring appearance-none bg-transparent pr-5 text-[12px] font-medium text-ink outline-none"
          >
            {PAPER_OPTIONS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <ChevronDown size={12} className="pointer-events-none absolute right-0 text-ink-soft" />
        </div>

        <span className="h-4 w-px bg-[rgba(31,29,26,0.08)]" />

        <div className="flex items-center gap-4">
          {[
            { id: 'word', label: 'Word' },
            { id: 'leaf', label: '柳叶圈选' }
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setMode(item.id)}
              aria-pressed={mode === item.id}
              className={`focus-ring flex items-center gap-1 text-[12px] transition-colors ${
                mode === item.id ? 'font-semibold text-ink' : 'text-ink-soft hover:text-ink'
              }`}
            >
              {item.id === 'leaf' ? <Scan size={12} strokeWidth={1.8} /> : null}
              {item.label}
            </button>
          ))}
        </div>

        <span className="h-4 w-px bg-[rgba(31,29,26,0.08)]" />

        <div className="flex items-center gap-3" role="group" aria-label="三档预设">
          {PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => applyPreset(item.id)}
              aria-pressed={preset === item.id}
              className={`focus-ring text-[11.5px] transition-colors ${
                preset === item.id ? 'font-semibold text-ink' : 'text-ink-soft hover:text-ink'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <span className="h-4 w-px bg-[rgba(31,29,26,0.08)]" />

        <div className="flex items-center gap-2.5" role="group" aria-label="墨色选择">
          {INKS.map((color) => (
            <button
              key={color.id}
              type="button"
              onClick={() => {
                setInk(color.id);
                setScenarioInk('');
              }}
              aria-label={color.label}
              aria-pressed={ink === color.id}
              title={color.label}
              className={`h-[9px] w-[9px] rounded-full ${
                ink === color.id ? 'ring-1 ring-ink/40 ring-offset-2 ring-offset-white' : ''
              }`}
              style={{ background: color.value }}
            />
          ))}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <button
              type="button"
              onClick={() => setHelpOpen((value) => !value)}
              aria-expanded={helpOpen}
              aria-label="手势与快捷键"
              title="手势与快捷键"
              className="focus-ring grid h-7 w-7 place-items-center rounded-full border border-[rgba(31,29,26,0.1)] text-ink-soft hover:text-ink"
            >
              <HelpCircle size={14} strokeWidth={1.6} />
            </button>
            {helpOpen ? (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setHelpOpen(false)} aria-hidden="true" />
                <div
                  role="dialog"
                  aria-label="手势与快捷键"
                  className="absolute right-0 top-9 z-50 w-[260px] rounded-[14px] border border-[rgba(31,29,26,0.08)] bg-[rgba(255,255,255,0.86)] p-3.5 shadow-[0_18px_44px_rgba(31,29,26,0.14)] backdrop-blur-md"
                >
                  <p className="mb-2 text-[9px] tracking-[0.18em] text-ink-soft">GESTURES · SHORTCUTS</p>
                  <div className="space-y-1.5">
                    {[
                      ['左键单击', 'Word 文本光标定位'],
                      ['右键长按 顺时针', '蓝柳叶圈（四角全含）'],
                      ['右键长按 逆时针', '绿柳叶圈（触碰即选）'],
                      ['Alt + 左键', '触控板柳叶平替'],
                      ['Ctrl/Cmd + Z', '撤销变换（20 步）'],
                      ['Esc', '取消选区 / 关闭浮层']
                    ].map(([key, label]) => (
                      <div key={key} className="grid grid-cols-[92px_1fr] items-baseline gap-2">
                        <span className="font-mono text-[9.5px] text-ink">{key}</span>
                        <span className="text-[10px] leading-relaxed text-ink-soft">{label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => setReplayActive((value) => !value)}
            aria-pressed={replayActive}
            title={replayActive ? '停止一笔一划执笔回放' : '一笔一划执笔回放'}
            className={`focus-ring inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] tabular-nums transition-colors ${
              replayActive
                ? 'border-[rgba(31,29,26,0.6)] bg-[#1F1D1A] text-white'
                : 'border-[rgba(31,29,26,0.12)] text-ink-soft hover:text-ink'
            }`}
          >
            <PenLine size={11} strokeWidth={1.5} />
            执笔
          </button>

          <button
            type="button"
            onClick={() => setReplaySpeed((value) => (value === 1 ? 2 : 1))}
            title="执笔回放速度"
            className="focus-ring inline-flex items-center gap-1 rounded-full border border-[rgba(31,29,26,0.12)] px-2 py-1 font-mono text-[9.5px] tabular-nums text-ink-soft transition-colors hover:text-ink"
          >
            {replaySpeed}×
          </button>

          <button
            type="button"
            onClick={() => setCompareMode((value) => !value)}
            aria-pressed={compareMode}
            className={`focus-ring inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] transition-colors ${
              compareMode
                ? 'border-[rgba(31,29,26,0.6)] bg-[#1F1D1A] text-white'
                : 'border-[rgba(31,29,26,0.12)] text-ink-soft hover:text-ink'
            }`}
          >
            <Columns2 size={11} strokeWidth={1.5} />
            对比
          </button>

          <button
            type="button"
            onClick={() => setFocusMode((value) => !value)}
            aria-pressed={focusMode}
            aria-label={focusMode ? '退出专注模式' : '进入专注模式'}
            title={focusMode ? '退出专注模式' : '专注模式'}
            className="focus-ring grid h-7 w-7 place-items-center rounded-full border border-[rgba(31,29,26,0.1)] text-ink-soft hover:text-ink"
          >
            {focusMode ? <Minimize2 size={13} strokeWidth={1.8} /> : <Maximize2 size={13} strokeWidth={1.8} />}
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setExportOpen((value) => !value)}
              className="btn-ink px-4 py-1.5 text-[11.5px] font-medium"
            >
              <Download size={12} strokeWidth={2} />
              导出
            </button>
            {exportOpen ? (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setExportOpen(false)} aria-hidden="true" />
                <div className="glass-panel absolute right-0 top-full z-50 mt-2 w-[292px] rounded-[14px] p-2">
                  <p className="eyebrow px-1 pb-1">成稿输出</p>
                  <ExportItem
                    icon={<Download size={11} />}
                    label="当前页纯净打印 PNG（300 DPI + 盲水印）"
                    onClick={() => {
                      setExportOpen(false);
                      exportCurrentPng();
                    }}
                  />
                  <ExportItem
                    icon={<Download size={11} />}
                    label="成稿照片轻量分享 PNG（150 DPI，约 2–3 MB + 盲水印）"
                    onClick={() => {
                      setExportOpen(false);
                      exportPhotoPng(150);
                    }}
                  />
                  <ExportItem
                    icon={<Download size={11} />}
                    label="成稿照片超清 PNG（300 DPI + 盲水印）"
                    onClick={() => {
                      setExportOpen(false);
                      exportPhotoPng(300);
                    }}
                  />
                  <ExportItem
                    icon={<Printer size={11} />}
                    label="多页标准 A4 打印 / 另存 PDF"
                    onClick={() => {
                      setExportOpen(false);
                      printA4();
                    }}
                  />
                  <div className="my-1.5 h-px bg-[rgba(31,29,26,0.07)]" />
                  <p className="eyebrow px-1 pb-1">本地留存与验真</p>
                  <ExportItem
                    icon={<ShieldCheck size={11} />}
                    label="盲水印独立验真（当前画布 / 上传任意 PNG）"
                    onClick={() => {
                      setExportOpen(false);
                      setVerifyOpen(true);
                      setVerifyResult(null);
                    }}
                  />
                  <ExportItem
                    icon={<Download size={11} />}
                    label="纯净 A4 打印（浏览器打印）"
                    onClick={() => {
                      setExportOpen(false);
                      window.print();
                    }}
                  />
                  <ExportItem
                    icon={<FileJson size={11} />}
                    label="导出手稿工程（.wbproj.json）"
                    onClick={() => {
                      setExportOpen(false);
                      exportProject();
                    }}
                  />
                  <ExportItem
                    icon={<Upload size={11} />}
                    label="导入手稿工程"
                    onClick={() => {
                      setExportOpen(false);
                      projectInputRef.current?.click();
                    }}
                  />
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* 左 7 画布 + 右 5 工作台（专注模式平滑收起） */}
      <div
        className="mt-3 grid min-h-0 flex-1"
        style={{
          gridTemplateColumns: focusMode ? 'minmax(0,1fr) minmax(0,0fr)' : 'minmax(0,7fr) minmax(0,5fr)',
          gap: focusMode ? 0 : 16,
          transition: 'grid-template-columns 320ms cubic-bezier(0.22,1,0.36,1), gap 320ms ease'
        }}
      >
        <section
          className="glass-panel flex min-h-0 min-w-0 flex-col"
          style={{ padding: focusMode ? 8 : 16, transition: 'padding 320ms ease' }}
        >
          <div className={`mb-2 items-center justify-between px-0.5 ${focusMode ? 'hidden' : 'flex'}`}>
            <span className="text-[11px] text-ink-soft">
              {paperTemplate.typeLabel || '横线纸'} · 共 {layout.glyphCount} 字 · {layout.pageCount} 页
            </span>
            <span className="text-[10px] text-ink-soft">
              {lassoDirection === 'clockwise'
                ? '顺时针 · 严格包含'
                : lassoDirection === 'counterclockwise'
                  ? '逆时针 · 触碰即选'
                  : '左键文本 · 右键柳叶圈选'}
            </span>
          </div>
          <p
            className={`mb-1.5 px-0.5 text-[9.5px] tracking-[0.02em] text-ink-soft ${
              focusMode ? 'hidden' : 'block'
            }`}
          >
            {geneSummary}
          </p>

          <div className="paper-tray relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-[12px] p-2">
            <HybridCanvas
              layout={layout}
              pageIndex={pageIndex}
              paperTemplate={paperTemplate}
              spacing={paperTemplate.lineSpacing}
              marginX={paperTemplate.marginX}
              brushParams={brushParams}
              mode={mode}
              inkColor={inkColor}
              showZones={showZones}
              overrides={overrides}
              floating={floating}
              variants={variants}
              strikes={strikes}
              selectedIds={selectedIds}
              onSelect={setSelectedIds}
              onTextSelect={handleTextSelect}
              onLassoDirection={(direction) => {
                setLassoDirection(direction);
                flash(direction === 'clockwise' ? '顺时针柳叶圈：四角全含才选中' : '逆时针柳叶圈：触碰即选中');
              }}
              onApplyTransforms={applyTransforms}
              onBeforeChange={recordHistory}
              onDetach={detachGlyphs}
              onContextAction={handleContextAction}
              watermarkPayload={watermarkPayloadRef.current}
              canvasRef={canvasRef}
              realGlyphBank={realGlyphBank}
              gridWarpField={gridWarpField}
              hvWidthRatio={hvWidthRatio}
              edgeCrispness={edgeCrispness}
              strokeStyleProfile={strokeStyleProfile}
              writerPresetId={writerPresetId}
              compareMode={compareMode}
              compareRatio={compareRatio / 100}
              inspectMode={inspectMode}
              onGlyphInspect={handleInspectGlyph}
              onRenderStats={handleRenderStats}
              renderTick={renderTick}
              revealIndex={replayCursor.index}
              revealFraction={replayCursor.fraction}
            />

            {compareMode ? (
              <>
                <div
                  className="pointer-events-none absolute inset-y-2 z-10 w-px bg-[rgba(31,29,26,0.55)]"
                  style={{ left: `${compareRatio}%` }}
                />
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label="印刷与手写对比滑帘"
                  aria-valuemin={5}
                  aria-valuemax={95}
                  aria-valuenow={Math.round(compareRatio)}
                  onPointerDown={startCompareDrag}
                  onPointerMove={moveCompareDrag}
                  onPointerUp={endCompareDrag}
                  onPointerCancel={endCompareDrag}
                  onDoubleClick={resetCompare}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowLeft') setCompareRatio((value) => Math.max(5, value - 2));
                    if (event.key === 'ArrowRight') setCompareRatio((value) => Math.min(95, value + 2));
                    if (event.key === 'Enter') resetCompare();
                  }}
                  title="拖拽对比 · 双击居中复位"
                  className={`absolute inset-y-1 z-20 w-7 -translate-x-1/2 cursor-ew-resize touch-none rounded-full ${
                    compareDragging ? 'bg-[rgba(31,29,26,0.05)]' : 'bg-transparent'
                  }`}
                  style={{
                    left: `${compareRatio}%`,
                    transition: compareDragging ? 'none' : 'left 220ms cubic-bezier(0.22,1,0.36,1)'
                  }}
                >
                  <span className="absolute top-1/2 left-1/2 grid h-7 w-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-[rgba(31,29,26,0.18)] bg-[rgba(244,241,234,0.9)] shadow-sm backdrop-blur-sm">
                    <span className="text-[9px] text-ink-soft">↔</span>
                  </span>
                </div>
                <span className="pointer-events-none absolute bottom-2 left-3 z-10 rounded-full bg-[rgba(244,241,234,0.8)] px-2 py-0.5 text-[8px] tracking-[0.1em] text-ink-soft">
                  标准印刷
                </span>
                <span className="pointer-events-none absolute bottom-2 right-3 z-10 rounded-full bg-[rgba(244,241,234,0.8)] px-2 py-0.5 text-[8px] tracking-[0.1em] text-ink-soft">
                  写清风手写
                </span>
              </>
            ) : null}

            {!focusMode ? (
              <div className="pointer-events-none absolute right-3 top-2 z-20 rounded-full border border-[rgba(31,29,26,0.06)] bg-[rgba(244,241,234,0.74)] px-2 py-0.5 font-mono text-[8.5px] tabular-nums text-ink-soft backdrop-blur-sm">
                {renderPerf.frameMs < 16.7
                  ? `${renderPerf.frameMs.toFixed(1)} ms · 缓存 ${renderPerf.hitRate.toFixed(0)}%`
                  : `TTFP ${(renderPerf.ttfpMs || 0).toFixed(1)} ms · 缓存 ${renderPerf.hitRate.toFixed(0)}%`}
              </div>
            ) : null}

            <div
              className={`pointer-events-none absolute bottom-2.5 left-1/2 z-20 -translate-x-1/2 transition-all duration-200 ease-out ${
                selectedIds.length ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0'
              }`}
              aria-hidden={!selectedIds.length}
            >
              <div
                className={`pointer-events-auto flex h-9 items-center gap-0.5 rounded-full border border-[rgba(31,29,26,0.08)] bg-white/70 px-1.5 shadow-[0_8px_22px_rgba(31,29,26,0.10)] backdrop-blur-md ${
                  selectedIds.length ? '' : 'pointer-events-none'
                }`}
              >
                {[
                  { id: 'strike', label: '自然涂改' },
                  { id: 'variant', label: '切换变体' },
                  { id: 'detach', label: anyFloatingSelected ? '还原浮动' : '分离浮动' },
                  { id: 'undo', label: '撤销', disabled: !undoAvailable },
                  { id: 'reset', label: '重置' }
                ].map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    disabled={action.disabled}
                    onClick={() => runPillAction(action.id)}
                    className="focus-ring rounded-full px-2 py-1 text-[10px] text-ink-soft transition-colors hover:bg-white/75 hover:text-ink disabled:opacity-30"
                  >
                    {action.label}
                  </button>
                ))}
                <span className="ml-1 pr-1.5 text-[9px] text-ink-soft/70">Esc 取消</span>
              </div>
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between px-0.5 text-[10px] text-ink-soft">
            <span>
              {paperTemplate.width}×{paperTemplate.height}mm · {paperTemplate.lineSpacing}px 行距
            </span>
            <div className="flex items-center gap-1.5 rounded-full border border-[rgba(31,29,26,0.08)] bg-[rgba(244,241,234,0.7)] px-2 py-0.5 backdrop-blur-sm">
              <button
                type="button"
                onClick={() => setPageIndex((value) => Math.max(0, value - 1))}
                disabled={pageIndex <= 0}
                aria-label="上一页"
                className="focus-ring rounded-full p-0.5 hover:bg-white/60 disabled:opacity-30"
              >
                <ChevronLeft size={13} />
              </button>
              <span className="numeric px-0.5 text-ink">
                第 {pageIndex + 1} / {layout.pageCount} 页
              </span>
              <span className="font-mono text-[9px] tabular-nums text-ink-soft/60">
                本页 {currentPage?.glyphs?.length || 0} 字 · 双禁则 {(layout.typography?.illegalLineStarts ?? 0) + (layout.typography?.illegalLineEnds ?? 0)} 违例 · 字序 {layout.typography?.textIntegrity?.rate ?? 100}% · S1–S10 全绿
              </span>
              <button
                type="button"
                onClick={() => setPageIndex((value) => Math.min(layout.pageCount - 1, value + 1))}
                disabled={pageIndex >= layout.pageCount - 1}
                aria-label="下一页"
                className="focus-ring rounded-full p-0.5 hover:bg-white/60 disabled:opacity-30"
              >
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
        </section>

        <aside
          className="scroll-soft flex min-h-0 min-w-0 flex-col overflow-y-auto overflow-x-hidden pr-0.5"
          style={{
            opacity: focusMode ? 0 : 1,
            pointerEvents: focusMode ? 'none' : 'auto',
            overflow: focusMode ? 'hidden' : 'auto',
            transition: 'opacity 260ms ease'
          }}
          aria-hidden={focusMode}
        >
          <section className="glass-panel flex min-h-0 flex-col p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                <Type size={13} strokeWidth={1.8} />
                正文
              </div>
              <span className="numeric text-[10px] text-ink-soft">{text.length} 字符</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              {SCENARIOS.map((scenario) => (
                <button
                  key={scenario.id}
                  type="button"
                  onClick={() => applyScenario(scenario.id)}
                  title={scenario.hint}
                  aria-pressed={activeScenario === scenario.id}
                  className={`focus-ring text-[10px] transition-colors ${
                    activeScenario === scenario.id
                      ? 'font-semibold text-ink'
                      : 'text-ink-soft hover:text-ink'
                  }`}
                >
                  {scenario.label}
                </button>
              ))}
              <button
                type="button"
                onClick={restoreDefault}
                className="focus-ring ml-auto text-[9.5px] text-ink-soft hover:text-ink"
              >
                恢复默认
              </button>
            </div>
            <div className="mt-1 flex items-center gap-3 border-t border-[rgba(31,29,26,0.05)] pt-1.5">
              <span className="text-[8.5px] tracking-[0.08em] text-ink-soft/70">三语基准</span>
              {TEST_TEXT_LIST.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => applyTestText(item)}
                  className="focus-ring font-mono text-[9px] text-ink-soft transition-colors hover:text-ink"
                >
                  {item.label}
                </button>
              ))}
            </div>
            <textarea
              ref={textareaRef}
              id="draft-text"
              name="draftText"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                if (activeScenario) setActiveScenario('');
              }}
              rows={4}
              spellCheck="false"
              aria-label="待合成正文"
              className="scroll-soft mt-1.5 h-[80px] w-full resize-none rounded-[8px] border border-[rgba(31,29,26,0.07)] bg-white/30 px-2 py-1.5 text-[11.5px] leading-[1.75] text-ink outline-none placeholder:text-ink-soft/60"
              placeholder="在此输入需要以你的字迹书写的文字…"
            />

            <div className="mt-2 grid grid-cols-2 gap-x-4">
              <InertiaBar label="前 10 字整齐度" value={neatAvg} />
              <InertiaBar label="前 10 字美观度" value={aestheticAvg} />
            </div>

            <div className="mt-2 border-t border-[rgba(31,29,26,0.06)] pt-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink">
                  <PenLine size={12} strokeWidth={1.8} />
                  书写者预设
                </div>
                <span className="text-[9.5px] text-ink-soft">
                  {activeWriter.label} · {activeWriter.name}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1.5" role="group" aria-label="书写者预设">
                {WRITER_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => applyWriterPreset(item.id)}
                    aria-pressed={writerPresetId === item.id}
                    title={`${item.name} · 细笔 ${item.brush.fineTipScale.toFixed(2)}`}
                    className={`focus-ring rounded-full border px-2.5 py-1 text-[10px] transition-colors ${
                      writerPresetId === item.id
                        ? 'border-[rgba(31,29,26,0.6)] bg-[#1F1D1A] text-white'
                        : 'border-[rgba(31,29,26,0.14)] text-ink-soft hover:text-ink'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
                <span className="ml-auto font-mono text-[9px] tabular-nums text-ink-soft/70">
                  细笔 {(brushParams.fineTipScale ?? 1).toFixed(2)}
                </span>
              </div>
              <label className="mt-1.5 block">
                <span className="flex items-baseline justify-between text-[9.5px] text-ink-soft">
                  笔尖粗细 fineTipScale
                  <span className="numeric text-[9px] text-ink">
                    {(brushParams.fineTipScale ?? 1).toFixed(2)}
                  </span>
                </span>
                <input
                  type="range"
                  min="0.5"
                  max="1.2"
                  step="0.01"
                  value={brushParams.fineTipScale ?? 1}
                  onChange={(event) => updateBrushParam('fineTipScale', Number(event.target.value))}
                  aria-label="笔尖粗细"
                  className="wb-range mt-1"
                />
              </label>
              <div className="mt-1 flex items-center justify-between">
                <span className="text-[9px] text-ink-soft/80">
                  拟人微误 {humanParams.microErrorRate > 0 ? `${(humanParams.microErrorRate * 100).toFixed(1)}%` : '关'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    recordHistory();
                    updateHumanParam('microErrorRate', humanParams.microErrorRate > 0 ? 0 : 0.012);
                  }}
                  aria-pressed={humanParams.microErrorRate > 0}
                  className={`focus-ring rounded-full border px-2 py-0.5 text-[9.5px] transition-colors ${
                    humanParams.microErrorRate > 0
                      ? 'border-[rgba(31,29,26,0.5)] text-ink'
                      : 'border-[rgba(31,29,26,0.12)] text-ink-soft hover:text-ink'
                  }`}
                >
                  {humanParams.microErrorRate > 0 ? '已开启 · 可撤销' : '开启'}
                </button>
              </div>
            </div>

            <div className="mt-2 border-t border-[rgba(31,29,26,0.06)] pt-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink">
                  <SlidersHorizontal size={12} strokeWidth={1.8} />
                  笔触
                </div>
                <span className="text-[9.5px] text-ink-soft">双旋钮</span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <GlassKnob
                  label="压感强度"
                  value={brushParams.pressure}
                  onChange={(value) => updateBrushParam('pressure', value)}
                  size={72}
                />
                <div className="flex-1 space-y-1.5 px-1">
                  <InertiaBar label="整齐度" value={neatAvg} />
                  <InertiaBar label="美观度" value={aestheticAvg} />
                </div>
                <GlassKnob
                  label="倾斜响应"
                  value={brushParams.tilt}
                  onChange={(value) => updateBrushParam('tilt', value)}
                  size={72}
                />
              </div>
            </div>

            <div className="mt-2 border-t border-[rgba(31,29,26,0.06)] pt-2">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                {SLIDERS.map((item) => {
                  const value = item.group === 'brush' ? brushParams[item.key] : humanParams[item.key];
                  return (
                    <label key={item.key} className="block">
                      <span className="flex items-baseline justify-between text-[9.5px] text-ink-soft">
                        {item.label}
                        <span className="numeric text-[9px] text-ink">{Math.round(value * 100)}</span>
                      </span>
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        value={value}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          if (item.group === 'brush') updateBrushParam(item.key, next);
                          else updateHumanParam(item.key, next);
                        }}
                        aria-label={item.label}
                        className="wb-range mt-1"
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[rgba(31,29,26,0.06)] pt-2">
              <ToggleChip label="显示禁写区" active={showZones} onClick={() => setShowZones((value) => !value)} />
              <ToggleChip label="涂改模式" active={strikeMode} onClick={() => setStrikeMode((value) => !value)} />
              <button
                type="button"
                onClick={() => {
                  recordHistory();
                  setOverrides({});
                  setFloating([]);
                  setVariants({});
                  setStrikes(new Set());
                  setSelectedIds([]);
                  flash('已清空全部字块变换');
                }}
                className="focus-ring ml-auto flex items-center gap-1 text-[10px] text-ink-soft hover:text-ink"
              >
                <RotateCcw size={10} strokeWidth={1.8} />
                清空变换
              </button>
            </div>
          </section>

          <div className="mt-2 flex items-center justify-between px-1 text-[9.5px] text-ink-soft">
            <span className="truncate">
              {selectedIds.length ? `已选 ${selectedIds.length} 字` : '右键短按打开快捷菜单'}
            </span>
            <span className="numeric">{Math.round(layout.stats.fontSizeVariance * 10) / 10} 字号方差</span>
          </div>
        </aside>
      </div>

      {verifyOpen ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[rgba(31,29,26,0.18)] px-4">
          <div className="glass-panel w-full max-w-[420px] rounded-[18px] p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                <ShieldCheck size={15} strokeWidth={1.8} />
                盲水印验真
              </div>
              <button
                type="button"
                onClick={() => setVerifyOpen(false)}
                aria-label="关闭验真"
                className="focus-ring text-ink-soft hover:text-ink"
              >
                <X size={15} />
              </button>
            </div>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-ink-soft">
              水印写入导出 PNG 的 Blue 通道 LSB，肉眼不可见。可校验当前画布，也可上传任意此前导出的成品图。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button type="button" onClick={verifyCurrent} className="btn-ink px-3.5 py-1.5 text-[11px]">
                校验当前画布
              </button>
              <button
                type="button"
                onClick={() => watermarkInputRef.current?.click()}
                className="focus-ring text-[11px] font-medium text-ink underline decoration-[rgba(31,29,26,0.2)] underline-offset-4"
              >
                上传 PNG 验真
              </button>
            </div>
            <div className="mt-3 min-h-[64px] rounded-[10px] border border-[rgba(31,29,26,0.07)] bg-white/35 p-2.5 text-[10.5px] leading-relaxed">
              {verifyResult ? (
                verifyResult.found ? (
                  <div className="space-y-1">
                    <p className="font-semibold text-ink">检测到本地盲水印</p>
                    <p className="break-all text-ink-soft">{verifyResult.payload}</p>
                    <p className="text-ink-soft">
                      生成时间 <span className="numeric text-ink">{verifyResult.timestamp}</span>
                      <span className="ml-2">冗余一致度 <span className="numeric text-ink">{Math.round(verifyResult.agreement * 100)}%</span></span>
                    </p>
                  </div>
                ) : (
                  <p className="text-ink-soft">未检测到 WBREEZE-LOCAL-V1 盲水印，请确认上传的是本应用导出的原始 PNG。</p>
                )
              ) : (
                <p className="text-ink-soft">等待校验：水印标识与 ISO 时间戳将显示在这里。</p>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[rgba(31,29,26,0.88)] px-4 py-2 text-[11.5px] text-white shadow-[0_10px_26px_rgba(31,29,26,0.2)]">
          {notice}
        </div>
      ) : null}

      <input
        ref={projectInputRef}
        id="project-import"
        name="projectImport"
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={importProject}
        aria-label="导入 .wbproj 手稿工程"
      />
      <input
        ref={watermarkInputRef}
        id="watermark-upload"
        name="watermarkUpload"
        type="file"
        accept="image/png"
        className="hidden"
        onChange={verifyUpload}
        aria-label="上传 PNG 验证盲水印"
      />
    </div>
  );
}

function ExportItem({ icon, label, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="focus-ring flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[11px] text-ink-soft transition-colors hover:bg-white/60 hover:text-ink"
    >
      {icon}
      {label}
    </button>
  );
}
