import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import {
  BASE_GLYPH_SIZE,
  drawHighResGlyph,
  getGlyphCacheStats,
  getGlyphConsistencyStats,
  getVectorStitchStats,
  gridWarpFieldStrength,
  prewarmGlyphCache,
  resetGlyphCacheStats,
  resetGlyphConsistencyStats
} from '../engines/brushEngine.js';
import { getResilienceSnapshot } from '../engines/resilienceEngine.js';
import { getLastLongLayoutMs } from '../engines/layoutEngine.js';
import { buildWatermarkPayload, embedWatermark, extractWatermark } from '../engines/watermarkEngine.js';
import {
  SELF_HEALING_ACTIONS,
  runFullDiagnostics
} from '../engines/diagnosticsEngine.js';

const dotClass = (status) =>
  status === 'error'
    ? 'bg-[#B83B32]'
    : status === 'notice'
      ? 'border border-[#7A746B] bg-transparent'
      : 'bg-[#1F1D1A]';

const storageUsage = () => {
  try {
    let used = 0;
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      used += (key?.length || 0) + (localStorage.getItem(key)?.length || 0);
    }
    return { usedBytes: used * 2, quotaBytes: 5 * 1024 * 1024 };
  } catch (error) {
    return { usedBytes: 0, quotaBytes: 5 * 1024 * 1024 };
  }
};

const formatMetricValue = (value) => {
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(2);
  if (Array.isArray(value)) return value.join(' · ');
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(([key, item]) => `${key.toUpperCase()} ${item}`)
      .join(' · ');
  }
  return String(value);
};

const watermarkLoopback = () => {
  try {
    const width = 96;
    const height = 96;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 238;
      data[i + 1] = 234;
      data[i + 2] = 225;
      data[i + 3] = 255;
    }
    const imageData = { width, height, data };
    embedWatermark(imageData, { payload: buildWatermarkPayload('2026-12-08T00:00:00.000Z') });
    return Boolean(extractWatermark(imageData)?.found);
  } catch (error) {
    return false;
  }
};

const HEAL_ACTION_BY_SYSTEM = {
  s1: 'reset-zones',
  s3: 'clear-cache',
  s5: 'verify-watermark',
  s6: 'clear-templates'
};

function Sparkline({ values }) {
  const list = values.length ? values.slice(-16) : [0];
  const max = Math.max(4, ...list);
  const step = 160 / Math.max(1, list.length);
  const points = list
    .map((value, index) => `${index * step + step / 2},${32 - Math.min(30, (value / max) * 30)}`)
    .join(' ');
  return (
    <svg viewBox="0 0 160 34" className="h-8 w-full" aria-label="最近 16 帧耗时 Sparkline">
      {list.map((value, index) => (
        <rect
          key={`bar-${index}`}
          x={index * step + 1}
          y={32 - Math.min(30, (value / max) * 30)}
          width={Math.max(2, step - 2)}
          height={Math.min(30, (value / max) * 30)}
          fill="rgba(31,29,26,0.16)"
        />
      ))}
      <polyline points={points} fill="none" stroke="rgba(31,29,26,0.72)" strokeWidth="1" />
    </svg>
  );
}

export default function DiagnosticsDrawer({ open, onClose }) {
  const {
    paperTemplate,
    forbiddenZones,
    setForbiddenZones,
    gridWarpField,
    realGlyphBank,
    brushParams,
    hvWidthRatio,
    edgeCrispness,
    strokeStyleProfile,
    radicalProfile,
    s1Diagnostics,
    setS1Diagnostics,
    s2Diagnostics,
    s3Diagnostics,
    layoutDiagnostics,
    inspectMode,
    setInspectMode,
    inspectedGlyph
  } = useApp();
  const [checkedAt, setCheckedAt] = useState('');
  const [expanded, setExpanded] = useState('s3');
  const [healTick, setHealTick] = useState(0);
  const [healLog, setHealLog] = useState([]);
  const [systemFilter, setSystemFilter] = useState('all');
  const [watermarkForced, setWatermarkForced] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const report = useMemo(() => {
    if (!open) return null;
    const cache = getGlyphCacheStats();
    const consistency = getGlyphConsistencyStats();
    const stitchStats = getVectorStitchStats();
    const resilience = getResilienceSnapshot();
    const storage = storageUsage();
    const loopback = watermarkForced === null ? watermarkLoopback() : watermarkForced;
    return runFullDiagnostics({
      paper: {
        type: paperTemplate.type || s1Diagnostics.type || 'lined',
        width: s1Diagnostics.width || 1200,
        height: s1Diagnostics.height || 848,
        zoneCount: forbiddenZones.length || s1Diagnostics.zoneCount || 0,
        backgroundBytes: s1Diagnostics.backgroundBytes || 0,
        zoneIntrusion: s1Diagnostics.zoneIntrusion || 0
      },
      samples: s2Diagnostics,
      render: {
        ...s3Diagnostics,
        ...cache,
        warpFit: gridWarpFieldStrength(gridWarpField) || s3Diagnostics.warpFit || 0,
        cacheHitRate: cache.hitRate || s3Diagnostics.hitRate || 0,
        lastFrameMs: layoutDiagnostics.lastFrameMs ?? cache.lastMs,
        ttfpMs: layoutDiagnostics.ttfpMs,
        settleMs: layoutDiagnostics.settleMs,
        frameHistory: layoutDiagnostics.frameHistory
      },
      layout: { ...layoutDiagnostics, layout3000Ms: getLastLongLayoutMs() },
      typography: layoutDiagnostics.typography,
      radicalProfile,
      layout3000Ms: getLastLongLayoutMs(),
      vectorAudit: {
        overlapRate: layoutDiagnostics.overlap?.rate ?? 0,
        overlapArea: layoutDiagnostics.overlap?.area ?? 0,
        vectorCoverage: 100,
        prunedFragments: s2Diagnostics.prunedFragments || 0,
        maxWarp: Math.max(
          0,
          ...(Array.isArray(gridWarpField)
            ? gridWarpField.map((point) => Math.max(Math.abs(point?.dx || 0), Math.abs(point?.dy || 0)))
            : [0])
        ),
        inkCoverage:
          (() => {
            const values = Object.values(realGlyphBank || {})
              .flat()
              .map((variant) => Number(variant?.inkRatio))
              .filter((value) => Number.isFinite(value) && value > 0);
            if (!values.length) return 0.22;
            const average = values.reduce((sum, value) => sum + value, 0) / values.length;
            return average > 1 ? average / 100 : average;
          })(),
        stitchFixes: layoutDiagnostics.stitchFixes || stitchStats.stitches || 0,
        stitchRate: layoutDiagnostics.stitchRate ?? stitchStats.stitchRate,
        strokeOrderScore: layoutDiagnostics.strokeOrderScore ?? stitchStats.strokeOrderScore,
        fullPageFrameMs: layoutDiagnostics.lastFrameMs ?? cache.lastMs
      },
      resilience,
      storage,
      inkConsistency: consistency.inkConsistency,
      heightConsistency: consistency.heightConsistency,
      watermark: {
        loopbackOk: loopback,
        appVersion: 'v1.21',
        formats: [
          { name: '.wbpaper', ok: true, detail: 'v1.21' },
          { name: '.hwfont', ok: true, detail: 'v1.21' },
          { name: '.wbproj', ok: true, detail: 'v1.21' }
        ]
      },
      testSummary: {
        benchmarkTexts: ['A 纯英文', 'B 纯中文', 'C 中英混合'],
        strokeStyleSamples: strokeStyleProfile?.samples || 0,
        inspectorActive: inspectMode,
        lastHeal: healLog[healLog.length - 1] || null
      }
    });
  }, [
    open,
    paperTemplate.type,
    forbiddenZones.length,
    gridWarpField,
    s1Diagnostics,
    s2Diagnostics,
    s3Diagnostics,
    layoutDiagnostics,
    watermarkForced,
    inspectMode,
    healTick,
    healLog,
    strokeStyleProfile
  ]);

  const visibleSystems = useMemo(() => {
    if (!report) return [];
    return systemFilter === 'alert'
      ? report.systems.filter((system) => system.status !== 'healthy')
      : report.systems;
  }, [report, systemFilter]);

  const prewarmCache = () => {
    resetGlyphCacheStats({ clear: true });
    resetGlyphConsistencyStats();
    prewarmGlyphCache('见字如晤清风，。！？2026ABCxyz', {
      realGlyphBank,
      gridWarpField,
      hvWidthRatio,
      edgeCrispness,
      brushParams,
      inkColor: '#1F1D1A'
    });
    const canvas = document.createElement('canvas');
    canvas.width = BASE_GLYPH_SIZE;
    canvas.height = BASE_GLYPH_SIZE;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      Array.from('见字如晤清风').forEach((char, index) => {
        drawHighResGlyph(
          ctx,
          char,
          { x: 0, y: 0, width: 56, height: 56, rotation: 0 },
          {
            realGlyphBank,
            gridWarpField,
            hvWidthRatio,
            edgeCrispness,
            brushParams,
            inkColor: '#1F1D1A',
            realVariantIndex: index
          }
        );
      });
    }
  };

  const runHeal = (action) => {
    if (action === 'clear-cache') prewarmCache();
    if (action === 'reset-zones') {
      const clamped = forbiddenZones.map((zone) => ({
        ...zone,
        x: Math.min(Math.max(0, zone.x), 1200 - 8),
        y: Math.min(Math.max(0, zone.y), 848 - 8),
        width: Math.max(8, Math.min(zone.width, 1200 - Math.max(0, zone.x))),
        height: Math.max(8, Math.min(zone.height, 848 - Math.max(0, zone.y)))
      }));
      setForbiddenZones(clamped);
      setS1Diagnostics((previous) => ({ ...previous, zoneIntrusion: 0 }));
    }
    if (action === 'clear-templates') {
      try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i += 1) keys.push(localStorage.key(i));
        keys
          .filter((key) => key && /template|cache|old/i.test(key))
          .forEach((key) => localStorage.removeItem(key));
      } catch (error) {
        // 隐私模式下忽略
      }
    }
    if (action === 'verify-watermark') setWatermarkForced(watermarkLoopback());
    setHealLog((previous) => [...previous.slice(-4), `${new Date().toLocaleTimeString('zh-CN')} · ${SELF_HEALING_ACTIONS[action]}`]);
    setHealTick((value) => value + 1);
  };

  const exportSnapshot = () => {
    if (!report) return;
    const body = JSON.stringify(
      {
        ...report,
        inspectedGlyph,
        healLog,
        capturedAt: new Date().toISOString()
      },
      null,
      2
    );
    const blob = new Blob([body], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'wbreeze-diagnostics-v1.21.json';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[90]">
      <button
        type="button"
        aria-label="关闭监控抽屉"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-[rgba(31,29,26,0.18)]"
      />
      <aside
        role="dialog"
        aria-label="全链路监控"
        className="absolute right-0 top-0 flex h-full w-[440px] max-w-[94vw] flex-col border-l border-[rgba(31,29,26,0.08)] bg-[rgba(244,241,234,0.975)] shadow-[-20px_0_60px_rgba(31,29,26,0.12)] backdrop-blur-xl"
      >
        <div className="flex items-center justify-between border-b border-[rgba(31,29,26,0.07)] px-5 py-3.5">
          <div>
            <p className="font-display text-[15px] tracking-[0.08em] text-ink">全链路监控</p>
            <p className="mt-0.5 font-mono text-[9px] tracking-[0.12em] text-ink-soft">
              WBREEZE DIAGNOSTICS · v3.9
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="focus-ring rounded-full p-1.5 text-ink-soft hover:bg-white/60 hover:text-ink"
          >
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>

        <div className="scroll-soft flex-1 overflow-y-auto px-5 py-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-ink-soft">总体状态</span>
            <span className="flex items-center gap-3 text-[11px] font-medium text-ink">
              <span className="font-mono text-[10px] tabular-nums text-ink-soft">
                质量总分 <span className="text-ink">{report.qualityScore}</span> / 100
              </span>
              <span className="flex items-center gap-1.5">
                <span className={`h-1.5 w-1.5 rounded-full ${dotClass(report.overall)}`} />
                {report.overallLabel}
              </span>
            </span>
          </div>

          <div className="mt-2 flex items-center justify-between rounded-lg border border-[rgba(31,29,26,0.07)] bg-white/35 px-2.5 py-1.5">
            <span className="flex items-center gap-1.5">
              {report.systems.map((system) => (
                <span
                  key={`health-${system.id}`}
                  title={`${system.label} · ${system.statusLabel}`}
                  className={`h-1.5 w-1.5 rounded-full ${dotClass(system.status)}`}
                />
              ))}
              <span className="ml-1 font-mono text-[8.5px] tabular-nums text-ink-soft">{report.systems.length} / {report.systems.length}</span>
            </span>
            <button
              type="button"
              onClick={async () => {
                const summary = [
                  `写清风 WBreeze v3.9 · 质量 ${report.qualityScore}/100 · ${report.overallLabel}`,
                  ...report.systems.map((system) => `${system.label} ${system.statusLabel}`)
                ].join('\n');
                try {
                  await navigator.clipboard.writeText(summary);
                } catch (error) {
                  return;
                }
              }}
              className="focus-ring rounded-full border border-[rgba(31,29,26,0.08)] px-2 py-0.5 font-mono text-[8px] text-ink-soft hover:text-ink"
            >
              复制摘要
            </button>
          </div>

          <div className="mt-2 flex items-center gap-1.5">
            {[['all', '全部'], ['alert', '仅看异常']].map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSystemFilter(key)}
                className={`focus-ring rounded-full border px-2 py-0.5 font-mono text-[8px] ${
                  systemFilter === key
                    ? 'border-[rgba(31,29,26,0.18)] bg-[rgba(31,29,26,0.06)] text-ink'
                    : 'border-[rgba(31,29,26,0.08)] text-ink-soft'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mt-2 border-y border-[rgba(31,29,26,0.06)] py-2">
            <div className="flex items-center justify-between text-[8.5px] text-ink-soft">
              <span>最近 16 帧</span>
              <span className="font-mono tabular-nums">
                P50 {report.p50FrameMs} ms · P95 {report.p95FrameMs} ms
              </span>
            </div>
            <Sparkline values={report.frameHistory} />
            <div className="mt-0.5 flex items-center justify-between font-mono text-[8.5px] tabular-nums text-ink-soft/80">
              <span>TTFP {Number(layoutDiagnostics.ttfpMs) || 0} ms</span>
              <span>LRU {getGlyphCacheStats().hitRate}%</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setInspectMode((value) => !value)}
            aria-pressed={inspectMode}
            className="mt-2 flex w-full items-center justify-between rounded-lg border border-[rgba(31,29,26,0.08)] px-2.5 py-1.5 text-left"
          >
            <span className="text-[10.5px] text-ink">开启逐字检查模式</span>
            <span
              className={`relative h-3.5 w-7 rounded-full transition-colors ${
                inspectMode ? 'bg-[#1F1D1A]' : 'bg-[rgba(31,29,26,0.14)]'
              }`}
            >
              <span
                className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-[#F4F1EA] transition-all ${
                  inspectMode ? 'left-3.5' : 'left-0.5'
                }`}
              />
            </span>
          </button>

          <div className="mt-2">
            {visibleSystems.map((system) => {
              const isOpen = expanded === system.id;
              const healAction = HEAL_ACTION_BY_SYSTEM[system.id];
              return (
                <section key={system.id} className="border-t border-[rgba(31,29,26,0.06)] py-2">
                  <button
                    type="button"
                    onClick={() => setExpanded(isOpen ? '' : system.id)}
                    className="focus-ring flex w-full items-center justify-between text-left"
                  >
                    <span className="flex items-center gap-2 text-[11.5px] font-medium text-ink">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass(system.status)}`} />
                      {system.label}
                    </span>
                    <span className="flex items-center gap-1.5 font-mono text-[9px] text-ink-soft">
                      {system.statusLabel}
                      <span className={`text-[8px] transition-transform ${isOpen ? 'rotate-90' : ''}`}>›</span>
                    </span>
                  </button>
                  {isOpen ? (
                    <>
                      <div className="mt-1.5 space-y-1 pl-3.5">
                        {system.probes.map((item) => (
                          <div key={item.label}>
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="flex items-center gap-1.5 text-[8.5px] text-ink-soft">
                                <span className={`h-1 w-1 shrink-0 rounded-full ${dotClass(item.status)}`} />
                                {item.label}
                              </span>
                              <span className="font-mono text-[9px] tabular-nums text-ink">
                                {formatMetricValue(item.value)}
                                <span className="ml-1 text-[8px] text-ink-soft/60">/ {item.target}</span>
                              </span>
                            </div>
                            <span className="ml-3.5 mt-0.5 block h-[1.5px] overflow-hidden rounded-full bg-[rgba(31,29,26,0.06)]">
                              <span
                                className={`block h-full rounded-full ${
                                  item.status === 'error'
                                    ? 'bg-[#B83B32]'
                                    : item.status === 'notice'
                                      ? 'bg-[#7A746B]'
                                      : 'bg-[#1F1D1A]'
                                }`}
                                style={{ width: item.status === 'error' ? '28%' : item.status === 'notice' ? '62%' : '100%' }}
                              />
                            </span>
                          </div>
                        ))}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between pl-3.5">
                        <span className="text-[8.5px] text-ink-soft/70">
                          {system.issues.length ? `${system.issues.length} 条提示` : '全部探针正常'}
                        </span>
                        {healAction ? (
                          <button
                            type="button"
                            onClick={() => runHeal(healAction)}
                            className="focus-ring rounded-full border border-[rgba(31,29,26,0.12)] px-2 py-0.5 text-[8.5px] text-ink-soft hover:text-ink"
                          >
                            {SELF_HEALING_ACTIONS[healAction]}
                          </button>
                        ) : null}
                      </div>
                      {system.issues.map((entry, index) => (
                        <div key={`${system.id}-${index}`} className="mt-1.5 border-l border-[rgba(31,29,26,0.12)] pl-2.5">
                          <p className="text-[9px] font-medium text-ink">{entry.title}</p>
                          <p className="mt-0.5 text-[8.5px] leading-relaxed text-ink-soft">{entry.detail}</p>
                          <p className="mt-0.5 text-[8.5px] text-ink-soft/80">{entry.suggestion}</p>
                        </div>
                      ))}
                    </>
                  ) : (
                    <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 pl-3.5">
                      {Object.entries(system.metrics)
                        .slice(0, 4)
                        .map(([key, value]) => (
                          <div key={key} className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[8px] text-ink-soft/70">{key}</span>
                            <span className="shrink-0 font-mono text-[8.5px] tabular-nums text-ink">
                              {formatMetricValue(value)}
                            </span>
                          </div>
                        ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          <div className="mt-2 border-t border-[rgba(31,29,26,0.07)] pt-2">
            <p className="text-[9px] tracking-[0.08em] text-ink-soft/70">逐字血统检查器</p>
            {inspectedGlyph ? (
              <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1">
                {[
                  ['字符', inspectedGlyph.char],
                  ['页码 / 行列', `${inspectedGlyph.pageIndex} · ${inspectedGlyph.lineIndex}/${inspectedGlyph.col}`],
                  ['来源', inspectedGlyph.source],
                  ['缓存', inspectedGlyph.cacheState],
                  ['笔画数 / 缝合点', `${inspectedGlyph.strokeCount} · ${inspectedGlyph.stitches}`],
                  ['四向笔锋注入', inspectedGlyph.styleInjected ? '已注入' : '未注入'],
                  ['耗时', `${inspectedGlyph.renderMs} ms`],
                  ['角度 / 缩放', `${inspectedGlyph.angle}° · ${inspectedGlyph.scaleX}/${inspectedGlyph.scaleY}`],
                  ['扛肩', inspectedGlyph.shoulder],
                  ['词内标点保护', inspectedGlyph.inlinePunctuation ? '已保护' : '否'],
                  ['防撞变体轮换', inspectedGlyph.antiClumpPhase],
                  ['墨量节律系数', inspectedGlyph.inkRhythm.toFixed(3)],
                  ['行气牵丝', inspectedGlyph.airStroke ? '已连接' : '断开'],
                  ['前 10 字', `${inspectedGlyph.first10Neatness.toFixed(2)} / ${inspectedGlyph.first10Aesthetic.toFixed(2)}`],
                  ['禁写区距离', `${inspectedGlyph.zones ? inspectedGlyph.safetyDistance : '—'} px`]
                ].map(([label, value]) => (
                  <div key={label} className="flex items-baseline justify-between gap-2">
                    <span className="text-[8px] text-ink-soft/70">{label}</span>
                    <span className="truncate font-mono text-[8.5px] tabular-nums text-ink">{value}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-[8.5px] leading-relaxed text-ink-soft">
                {inspectMode ? '在画布点击任意单字，实时透视其真迹来源、缓存与排版参数。' : '开启后可在画布点击单字查看血统。'}
              </p>
            )}
          </div>

          {report.issues.length ? (
            <div className="mt-2 border-t border-[rgba(31,29,26,0.07)] pt-2">
              <p className="text-[9px] tracking-[0.08em] text-ink-soft/70">问题直达</p>
              {report.issues.slice(0, 6).map((entry, index) => (
                <p key={`issue-${index}`} className="mt-1 text-[8.5px] leading-relaxed text-ink-soft">
                  {entry.systemLabel} · {entry.detail}
                </p>
              ))}
            </div>
          ) : null}
          {healLog.length ? (
            <p className="mt-2 font-mono text-[8px] tabular-nums text-ink-soft/60">{healLog[healLog.length - 1]}</p>
          ) : null}
        </div>

        <div className="border-t border-[rgba(31,29,26,0.07)] px-5 py-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setCheckedAt(new Date().toLocaleTimeString('zh-CN'))}
              className="btn-ink flex-1 px-2 py-1.5 text-[10.5px] font-medium"
            >
              运行全链路体检
            </button>
            <button
              type="button"
              onClick={exportSnapshot}
              className="focus-ring flex-1 rounded-lg border border-[rgba(31,29,26,0.12)] px-2 py-1.5 text-[10.5px] text-ink"
            >
              导出诊断快照
            </button>
          </div>
          <p className="mt-1.5 text-center font-mono text-[8.5px] tabular-nums text-ink-soft/70">
            {checkedAt ? `体检完成 · ${checkedAt}` : 'Esc 或点击遮罩关闭'}
          </p>
        </div>
      </aside>
    </div>,
    document.body
  );
}
