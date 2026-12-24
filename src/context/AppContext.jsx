import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { setRadicalProfile } from '../engines/brushEngine.js';
import { DEFAULT_WRITER_ID, cloneWriterPreset } from '../data/writerPresets.js';

/**
 * S1–S4 跨阶段统一状态契约。
 * 本阶段仅定义数据结构与更新入口，具体算法在后续 Session 中挂载。
 */

const ETHICS_STORAGE_KEY = 'wbreeze.ethics.ack.v1';

const DEFAULT_WRITER = cloneWriterPreset(DEFAULT_WRITER_ID);

export const WATERMARK_ID = 'WBREEZE-LOCAL-V1';

export const STAGES = [
  { id: 'S1', label: '稿纸标定', title: '稿纸与禁写区标定' },
  { id: 'S2', label: '样本建模', title: '样本采集与四级粒度' },
  { id: 'S3', label: '字库基因', title: '分级字表与 .hwfont 基因库' },
  { id: 'S4', label: '创作画布', title: '横屏宽幅混合画布' }
];

export const PAPER_TEMPLATES = [
  { id: 'a4-landscape', label: 'A4 横向', width: 297, height: 210, grid: 20 },
  { id: 'b5-landscape', label: 'B5 横向', width: 257, height: 182, grid: 18 },
  { id: 'letter-16k', label: '信笺 16K', width: 260, height: 185, grid: 18 }
];

const readEthicsAck = () => {
  try {
    return window.localStorage.getItem(ETHICS_STORAGE_KEY) === 'acknowledged';
  } catch (error) {
    return false;
  }
};

const writeEthicsAck = () => {
  try {
    window.localStorage.setItem(ETHICS_STORAGE_KEY, 'acknowledged');
    return true;
  } catch (error) {
    return false;
  }
};

const AppContext = createContext(null);

export function AppProvider({ children }) {
  /* ---------- 全局导航与开屏 ---------- */
  const [activeStage, setActiveStage] = useState('S4');
  const [splashOpen, setSplashOpen] = useState(true);
  const [splashKey, setSplashKey] = useState(0);
  const [ethicsOpen, setEthicsOpen] = useState(false);
  const [ethicsAcked, setEthicsAcked] = useState(readEthicsAck);

  /* ---------- S1 稿纸标定 ---------- */
  const [paperTemplate, setPaperTemplate] = useState({
    templateId: 'a4-landscape',
    type: 'lined',
    typeLabel: '横线纸',
    label: 'A4 横向',
    width: 297,
    height: 210,
    grid: 20,
    lineSpacing: 36,
    marginX: 78,
    rotation: 0,
    crop: 0,
    enhanced: false,
    photoDataUrl: '',
    detectedLineCount: 0,
    perspectiveCorners: [],
    calibrated: false
  });

  /* ---------- S1 多禁写区 ---------- */
  const [forbiddenZones, setForbiddenZones] = useState([]);
  const [selectedZoneId, setSelectedZoneId] = useState(null);

  /* ---------- S2 样本画像 ---------- */
  const [sampleProfile, setSampleProfile] = useState({
    sampleCount: 0,
    coverage: 0,
    avgStrokeWidth: 0,
    inkDensity: 0,
    collectedAt: null,
    sessions: [],
    tier: 'few',
    tierLabel: '少样本'
  });

  /* ---------- S2 个人笔迹基因 ---------- */
  const [handwritingGenes, setHandwritingGenes] = useState(null);

  /* ---------- S2 真迹原字库与九宫格结构变形场 ---------- */
  const [realGlyphBank, setRealGlyphBank] = useState({});
  const [gridWarpField, setGridWarpField] = useState(null);
  const [hvWidthRatio, setHvWidthRatio] = useState(1);
  const [edgeCrispness, setEdgeCrispness] = useState(0.62);
  const [strokeStyleProfile, setStrokeStyleProfile] = useState(null);
  const [radicalProfile, setRadicalProfileState] = useState(null);

  useEffect(() => {
    setRadicalProfile(radicalProfile);
  }, [radicalProfile]);

  /* ---------- v1.14 全链路诊断快照 ---------- */
  const [s1Diagnostics, setS1Diagnostics] = useState({});
  const [s2Diagnostics, setS2Diagnostics] = useState({});
  const [s3Diagnostics, setS3Diagnostics] = useState({});
  const [layoutDiagnostics, setLayoutDiagnostics] = useState({});
  const [inspectMode, setInspectMode] = useState(false);
  const [inspectedGlyph, setInspectedGlyph] = useState(null);

  /* ---------- S2 四级粒度统计（建档从小到大，渲染从大到小） ---------- */
  const [granularityStats, setGranularityStats] = useState({
    stroke: { total: 3500, ready: 0, label: '细节单笔画' },
    component: { total: 3500, ready: 0, label: '部分连笔部件' },
    character: { total: 3500, ready: 0, label: '整字 PCA 流形' },
    block: { total: 1800, ready: 0, label: '高频字块' }
  });

  /* ---------- S3 物理笔刷参数（S4 新会话默认套用 W4 细笔预设） ---------- */
  const [brushParams, setBrushParams] = useState({ ...DEFAULT_WRITER.brush });

  /* ---------- S3 人类书写特征参数 ---------- */
  const [humanParams, setHumanParams] = useState({ ...DEFAULT_WRITER.human });
  const [writerPresetId, setWriterPresetId] = useState(DEFAULT_WRITER_ID);

  /* ---------- S3 字库基因描述 ---------- */
  const [hwfontMeta, setHwfontMeta] = useState({
    version: '1.1.8',
    glyphCount: 0,
    gradeCount: 0,
    exportedAt: null,
    watermark: WATERMARK_ID
  });

  const updateBrushParam = useCallback((key, value) => {
    setBrushParams((prev) => ({ ...prev, [key]: value }));
  }, []);

  const updateHumanParam = useCallback((key, value) => {
    setHumanParams((prev) => ({ ...prev, [key]: value }));
  }, []);

  const addForbiddenZone = useCallback((zone) => {
    setForbiddenZones((prev) => [...prev, zone]);
  }, []);

  const removeForbiddenZone = useCallback((zoneId) => {
    setForbiddenZones((prev) => prev.filter((zone) => zone.id !== zoneId));
  }, []);

  /* ---------- 开屏控制 ---------- */
  const replaySplash = useCallback(() => {
    setSplashKey((key) => key + 1);
    setSplashOpen(true);
  }, []);

  const closeSplash = useCallback(() => setSplashOpen(false), []);

  const openEthics = useCallback(() => setEthicsOpen(true), []);

  const acknowledgeEthics = useCallback(() => {
    writeEthicsAck();
    setEthicsAcked(true);
    setEthicsOpen(false);
  }, []);

  const value = useMemo(
    () => ({
      stages: STAGES,
      activeStage,
      setActiveStage,
      splashOpen,
      splashKey,
      replaySplash,
      closeSplash,
      ethicsOpen,
      ethicsAcked,
      openEthics,
      setEthicsOpen,
      acknowledgeEthics,
      watermarkId: WATERMARK_ID,
      paperTemplates: PAPER_TEMPLATES,
      paperTemplate,
      setPaperTemplate,
      forbiddenZones,
      setForbiddenZones,
      selectedZoneId,
      setSelectedZoneId,
      addForbiddenZone,
      removeForbiddenZone,
      sampleProfile,
      setSampleProfile,
      handwritingGenes,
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
      setRadicalProfile: setRadicalProfileState,
      s1Diagnostics,
      setS1Diagnostics,
      s2Diagnostics,
      setS2Diagnostics,
      s3Diagnostics,
      setS3Diagnostics,
      layoutDiagnostics,
      setLayoutDiagnostics,
      inspectMode,
      setInspectMode,
      inspectedGlyph,
      setInspectedGlyph,
      granularityStats,
      setGranularityStats,
      brushParams,
      setBrushParams,
      updateBrushParam,
      humanParams,
      setHumanParams,
      updateHumanParam,
      writerPresetId,
      setWriterPresetId,
      hwfontMeta,
      setHwfontMeta
    }),
    [
      activeStage,
      splashOpen,
      splashKey,
      replaySplash,
      closeSplash,
      ethicsOpen,
      ethicsAcked,
      openEthics,
      acknowledgeEthics,
      paperTemplate,
      forbiddenZones,
      selectedZoneId,
      addForbiddenZone,
      removeForbiddenZone,
      sampleProfile,
      handwritingGenes,
      realGlyphBank,
      gridWarpField,
      hvWidthRatio,
      edgeCrispness,
      strokeStyleProfile,
      s1Diagnostics,
      s2Diagnostics,
      s3Diagnostics,
      layoutDiagnostics,
      inspectMode,
      inspectedGlyph,
      granularityStats,
      brushParams,
      updateBrushParam,
      humanParams,
      updateHumanParam,
      writerPresetId,
      hwfontMeta
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp 必须在 AppProvider 内使用');
  }
  return context;
}
