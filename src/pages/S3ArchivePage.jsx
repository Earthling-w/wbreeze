import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import GlassKnob from '../components/GlassKnob.jsx';
import { useApp } from '../context/AppContext.jsx';
import {
  CHAR_LEVELS,
  CHAR_SCRIPTS,
  DOMAINS,
  getDomain,
  getPreviewChars
} from '../data/charTables.js';
import {
  VARIANT_TIERS,
  deserializeHwfont,
  estimateHwfontArchive,
  serializeHwfont
} from '../engines/handwritingEngine.js';
import { drawHighResGlyph, getGlyphCacheStats, gridWarpFieldStrength } from '../engines/brushEngine.js';
import { notifyUser } from '../engines/resilienceEngine.js';

const DEMO_CHARS = ['写清风', '永', '的'];

/**
 * S3 分级字表、字频变体配额、物理笔刷试写台与 .hwfont 档案留存。
 */
export default function S3ArchivePage() {
  const {
    brushParams,
    setBrushParams,
    updateBrushParam,
    humanParams,
    setHumanParams,
    handwritingGenes,
    setHandwritingGenes,
    sampleProfile,
    setSampleProfile,
    granularityStats,
    setGranularityStats,
    hwfontMeta,
    setHwfontMeta,
    watermarkId,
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
    setS3Diagnostics
  } = useApp();

  const [level, setLevel] = useState('level-1');
  const [script, setScript] = useState('simplified');
  const [domain, setDomain] = useState('general');
  const [quotaTier, setQuotaTier] = useState('balanced');
  const [char, setChar] = useState('写清风');
  const [renderMs, setRenderMs] = useState(0);
  const [status, setStatus] = useState('物理笔刷已就绪，调节旋钮或滑块即可实时重绘');
  const canvasRef = useRef(null);
  const importRef = useRef(null);

  const previewChars = useMemo(() => getPreviewChars(script, level), [script, level]);
  const levelMeta = CHAR_LEVELS.find((item) => item.id === level) || CHAR_LEVELS[0];
  const domainMeta = getDomain(domain);
  const estimate = useMemo(
    () => estimateHwfontArchive({ tier: quotaTier, domainFactor: domainMeta.factor }),
    [quotaTier, domainMeta.factor]
  );

  useEffect(() => {
    setHwfontMeta((prev) => ({
      ...prev,
      glyphCount: estimate.variants,
      gradeCount: CHAR_LEVELS.length,
      estimatedMegabytes: estimate.megabytes,
      cpuMs: estimate.cpuMs
    }));
  }, [estimate, setHwfontMeta]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const started = performance.now();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const characters = Array.from(String(char || '')).slice(0, 4);
    if (!characters.length) {
      setRenderMs(0);
      return;
    }

    const width = canvas.width;
    const height = canvas.height;
    const side = Math.min(width * 0.94, height * 0.84);
    const offsetY = (height - side) / 2;
    const cellWidth = side / characters.length;
    const offsetX = (width - side) / 2;

    characters.forEach((item, index) => {
      drawHighResGlyph(
        ctx,
        item,
        {
          x: offsetX + index * cellWidth + cellWidth * 0.04,
          y: offsetY,
          width: cellWidth * 0.92,
          height: side
        },
        {
          brushParams,
          inkColor: '#1F1D1A',
          inkAlpha: 0.94,
          realGlyphBank,
          gridWarpField,
          hvWidthRatio,
          edgeCrispness
        }
      );
    });

    setRenderMs(Math.round((performance.now() - started) * 100) / 100);
    const cacheStats = getGlyphCacheStats();
    setS3Diagnostics({
      warpFit: gridWarpField ? gridWarpFieldStrength(gridWarpField) : 0,
      ...cacheStats,
      lastFrameMs: Math.round((performance.now() - started) * 100) / 100,
      updatedAt: new Date().toISOString()
    });
  }, [char, brushParams, realGlyphBank, gridWarpField, hvWidthRatio, edgeCrispness, setS3Diagnostics]);

  const buildArchive = () => {
    const genes =
      handwritingGenes ||
      {
        slantDeg: 0,
        strokeWidth: 2.4,
        sizeVariance: 8,
        densityRatio: 0.22,
        ligatureTendency: 0.12,
        uniqueGlyphs: 0,
        validGlyphs: 0
      };
    return {
      format: 'WBREEZE-HWFONT-V1',
      version: '1.2.3',
      exportedAt: new Date().toISOString(),
      genes,
      tier: sampleProfile.tier || 'few',
      granularity: Object.entries(granularityStats).map(([id, stat]) => ({
        id,
        label: stat.label,
        ready: stat.ready,
        total: stat.total
      })),
      wordbank: { script, domain, level },
      quota: {
        tier: estimate.tier,
        variants: estimate.variants,
        megabytes: estimate.megabytes,
        cpuMs: estimate.cpuMs
      },
      brushParams,
      humanParams,
      sampleSummary: {
        pageCount: sampleProfile.sampleCount,
        coverage: sampleProfile.coverage,
        uniqueGlyphs: genes.uniqueGlyphs
      },
      realGlyphBank,
      gridWarpField,
      hvWidthRatio,
      edgeCrispness,
      strokeStyleProfile,
      radicalProfile,
      watermark: watermarkId
    };
  };

  const exportHwfont = () => {
    try {
      const raw = serializeHwfont(buildArchive());
      const parsed = JSON.parse(raw);
      const blob = new Blob([raw], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = '写清风-个人笔迹.hwfont.json';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setHwfontMeta((prev) => ({ ...prev, exportedAt: parsed.exportedAt }));
      setStatus(`已导出 .hwfont.json · ${estimate.variants} 个字形变体 · ${estimate.megabytes} MB`);
    } catch (error) {
      notifyUser('导出失败：当前环境不支持文件下载', 'alert');
      setStatus('导出失败：当前环境不支持文件下载');
    }
  };

  const importHwfont = (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (!file.size) {
      notifyUser('文件为空，请选择有效的 .hwfont.json 档案', 'alert');
      setStatus('导入失败：文件为空');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const archive = deserializeHwfont(String(reader.result));
        setBrushParams(archive.brushParams);
        setHumanParams(archive.humanParams);
        setHandwritingGenes({
          ...archive.genes,
          tier: archive.tier,
          coverage: archive.sampleSummary.coverage
        });
        if (archive.realGlyphBank) setRealGlyphBank(archive.realGlyphBank);
        if (archive.gridWarpField) setGridWarpField(archive.gridWarpField);
        if (archive.hvWidthRatio) setHvWidthRatio(archive.hvWidthRatio);
        if (archive.edgeCrispness) setEdgeCrispness(archive.edgeCrispness);
        if (archive.strokeStyleProfile) setStrokeStyleProfile(archive.strokeStyleProfile);
        if (archive.radicalProfile) setRadicalProfile(archive.radicalProfile);
        setSampleProfile((prev) => ({
          ...prev,
          sampleCount: archive.sampleSummary.pageCount,
          coverage: archive.sampleSummary.coverage,
          avgStrokeWidth: archive.genes.strokeWidth,
          inkDensity: archive.genes.densityRatio,
          tier: archive.tier,
          tierLabel:
            archive.tier === 'many' ? '多样本' : archive.tier === 'medium' ? '中样本' : '少样本'
        }));
        if (archive.granularity.length) {
          const nextStats = {};
          archive.granularity.forEach((item) => {
            nextStats[item.id] = {
              label: item.label,
              ready: item.ready,
              total: item.total
            };
          });
          setGranularityStats((prev) => ({ ...prev, ...nextStats }));
        }
        if (VARIANT_TIERS[archive.quota.tier]) setQuotaTier(archive.quota.tier);
        if (archive.wordbank.domain) setDomain(archive.wordbank.domain);
        if (archive.wordbank.level) setLevel(archive.wordbank.level);
        if (archive.wordbank.script) setScript(archive.wordbank.script);
        setHwfontMeta((prev) => ({
          ...prev,
          glyphCount: archive.quota.variants || prev.glyphCount,
          exportedAt: archive.exportedAt,
          watermark: archive.watermark
        }));
        setStatus(`已恢复笔迹档案 · ${archive.exportedAt || '本地文件'}`);
      } catch (error) {
        notifyUser('档案格式无效，已安全拦截', 'alert');
        setStatus(`导入失败：${error.message || '文件格式无效'}`);
      }
    };
    reader.onerror = () => setStatus('文件读取失败，请重新选择');
    reader.readAsText(file);
  };

  return (
    <div className="flex h-[calc(100vh-88px)] min-h-[560px] flex-col">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow mb-1">SESSION 3 · FONT GENOME</p>
          <h1 className="font-display text-[22px] leading-tight tracking-[0.05em] text-ink">
            字库基因与物理笔刷
          </h1>
          <p className="mt-1 max-w-[700px] text-[11.5px] leading-relaxed text-ink-soft">
            按国标三级字表与字频配额组织变体，在本机实时试写并打包为可复用的 .hwfont.json 笔迹基因档案。
          </p>
        </div>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => importRef.current?.click()}
            className="focus-ring flex items-center gap-1.5 text-[11px] text-ink-soft transition-colors hover:text-ink"
          >
            <Upload size={11} strokeWidth={1.9} />
            导入档案
          </button>
          <button
            type="button"
            onClick={exportHwfont}
            className="btn-ink px-4 py-2 text-[12px] font-medium"
          >
            <Download size={12} strokeWidth={2} />
            导出 .hwfont
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-12 gap-4">
        <section className="glass-panel col-span-7 flex min-h-0 flex-col p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-4">
              {CHAR_LEVELS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setLevel(item.id)}
                  aria-pressed={level === item.id}
                  className={`focus-ring border-b pb-1 text-[11.5px] transition-colors ${
                    level === item.id
                      ? 'border-ink font-semibold text-ink'
                      : 'border-transparent text-ink-soft hover:text-ink'
                  }`}
                >
                  {item.label}
                  <span className="ml-1 font-mono text-[9px] font-normal text-ink-soft">
                    {item.total}
                  </span>
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                {CHAR_SCRIPTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setScript(item.id)}
                    aria-pressed={script === item.id}
                    className={`focus-ring text-[10.5px] transition-colors ${
                      script === item.id ? 'font-semibold text-ink' : 'text-ink-soft hover:text-ink'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <select
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                aria-label="专业词库"
                className="focus-ring appearance-none bg-transparent text-[10.5px] text-ink outline-none"
              >
                {DOMAINS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between text-[9.5px] text-ink-soft">
            <span>
              本地预览 {previewChars.length} 字 · 全表 {levelMeta.total} 字 · {levelMeta.hint}
            </span>
            <span className="truncate pl-4">{domainMeta.words}</span>
          </div>

          <div className="scroll-soft mt-2 min-h-0 flex-1 overflow-y-auto rounded-lg border border-[rgba(31,29,26,0.05)] bg-[rgba(255,255,255,0.26)] p-2">
            <div className="grid grid-cols-11 gap-px">
              {previewChars.map((item, index) => (
                <div
                  key={`${item}-${index}`}
                  className="grid aspect-square place-items-center border border-[rgba(31,29,26,0.05)] bg-white/25 transition-colors hover:bg-white/70"
                  title={item}
                >
                  <span className="font-display text-[15px] text-ink">{item}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-3 border-t border-[rgba(31,29,26,0.06)] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[11px] font-semibold tracking-[0.1em] text-ink">字频变体配额</h2>
              <div className="flex items-center gap-3">
                {Object.values(VARIANT_TIERS).map((tier) => (
                  <button
                    key={tier.id}
                    type="button"
                    onClick={() => setQuotaTier(tier.id)}
                    aria-pressed={quotaTier === tier.id}
                    className={`focus-ring text-[10.5px] transition-colors ${
                      quotaTier === tier.id
                        ? 'font-semibold text-ink underline decoration-ink/40 underline-offset-4'
                        : 'text-ink-soft hover:text-ink'
                    }`}
                  >
                    {tier.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-2 space-y-1">
              {estimate.bands.map((band) => (
                <div key={band.id} className="flex items-center justify-between text-[10px]">
                  <span className="text-ink-soft">{band.label}</span>
                  <span className="font-mono text-[9.5px] text-ink">
                    ×{band.quota}
                    <span className="ml-2 text-ink-soft">{band.glyphs.toLocaleString()}</span>
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(31,29,26,0.05)] pt-2 text-[10px] text-ink-soft">
              <span>
                变体总量
                <span className="ml-1 font-mono text-ink">{estimate.variants.toLocaleString()}</span>
              </span>
              <span>
                基因库体积
                <span className="ml-1 font-mono text-ink">{estimate.megabytes.toFixed(2)} MB</span>
              </span>
              <span>
                单字 CPU
                <span className="ml-1 font-mono text-ink">{estimate.cpuMs.toFixed(2)} ms</span>
              </span>
            </div>
          </div>
        </section>

        <aside className="scroll-soft col-span-5 flex min-h-0 flex-col gap-2.5 overflow-y-auto pr-0.5">
          <section className="glass-panel flex flex-col p-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[12.5px] font-semibold tracking-[0.04em] text-ink">物理笔刷试写台</h2>
              <span className="font-mono text-[10px] text-ink-soft">渲染 {renderMs.toFixed(2)} ms</span>
            </div>

            <div className="mt-1.5 flex items-center gap-3">
              {DEMO_CHARS.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setChar(item)}
                  aria-pressed={char === item}
                  className={`focus-ring text-[10.5px] transition-colors ${
                    char === item ? 'font-semibold text-ink' : 'text-ink-soft hover:text-ink'
                  }`}
                >
                  {item}
                </button>
              ))}
              <span className="ml-auto text-[9.5px] text-ink-soft">矢量骨架 · 实时重绘</span>
            </div>

            <div className="mt-1.5 rounded-lg border border-[rgba(31,29,26,0.06)] bg-[rgba(255,255,255,0.34)] p-1">
              <canvas
                ref={canvasRef}
                width={520}
                height={180}
                aria-label="物理笔刷试写画布"
                className="block h-auto w-full"
              />
            </div>

            <div className="mt-2 flex items-start justify-around">
              <GlassKnob
                label="压力敏感度"
                value={brushParams.pressure}
                onChange={(value) => updateBrushParam('pressure', value)}
                size={74}
              />
              <GlassKnob
                label="笔尖倾角"
                value={brushParams.tilt}
                onChange={(value) => updateBrushParam('tilt', value)}
                size={74}
              />
            </div>

            <div className="mt-2 grid grid-cols-3 gap-x-4">
              {[
                { key: 'speed', label: '行笔速度' },
                { key: 'inkLoad', label: '墨量浓度' },
                { key: 'springBack', label: '稳定阻尼' }
              ].map((item) => (
                <label key={item.key} className="block">
                  <span className="flex items-baseline justify-between text-[9.5px] text-ink-soft">
                    {item.label}
                    <span className="font-mono text-[9px] text-ink">
                      {Math.round(brushParams[item.key] * 100)}
                    </span>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={brushParams[item.key]}
                    onChange={(event) => updateBrushParam(item.key, Number(event.target.value))}
                    aria-label={item.label}
                    className="wb-range mt-1.5"
                  />
                </label>
              ))}
            </div>
          </section>

          <section className="glass-panel flex flex-col p-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold tracking-[0.04em] text-ink">.hwfont 基因档案</h2>
              <span className="font-mono text-[10px] text-ink-soft">v1.21</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[9.5px] text-ink-soft">
              <span>
                基因
                <span className="ml-1 font-mono text-ink">{handwritingGenes ? '已提取' : '默认基线'}</span>
              </span>
              <span>
                变体
                <span className="ml-1 font-mono text-ink">
                  {hwfontMeta.glyphCount?.toLocaleString?.() ?? hwfontMeta.glyphCount}
                </span>
              </span>
              <span>
                真迹库
                <span className="ml-1 font-mono text-ink">
                  {Object.keys(realGlyphBank || {}).length} 字
                </span>
              </span>
              <span>
                粒度
                <span className="ml-1 font-mono text-ink">{Object.keys(granularityStats).length} 级</span>
              </span>
              <span className="truncate">
                水印
                <span className="ml-1 font-mono text-[9px] text-ink">{watermarkId}</span>
              </span>
            </div>
            <p className="mt-1.5 truncate border-t border-[rgba(31,29,26,0.06)] pt-1.5 text-[9.5px] text-ink-soft">
              {status}
            </p>
          </section>
        </aside>
      </div>

      <input
        ref={importRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={importHwfont}
        aria-label="导入 .hwfont 笔迹档案"
      />
    </div>
  );
}
