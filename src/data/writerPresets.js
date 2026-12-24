/**
 * 写清风 · WBreeze — S4 四人细笔风格预设（纯 JSON，无任何原图/位图）。
 *
 * 数据来源：
 * - `fineTipScale` 与 `strokeWidth`：S3 渲染-测量闭环标定（W1 0.70 / W2 0.62 / W3 0.76 / W4 0.50）。
 * - `ligatureTendency`：S4 指定值（W3 仅借用方差分布，不迁移其省笔草写形态）。
 * - `latinSlantDeg`：S4 指定值（W1 4 / W2 8 / W3 12 / W4 14）。
 * - `lineGapEm`：S1 Val 实测的每人行距中位数（仅供 L2 分层评测铺设基准纸面）。
 *
 * 引擎缺省 `fineTipScale = 1.0` 不变；本文件只是 UI 层可选预设，旧 `.hwfont.json` 零影响。
 * `WRITER_DEFS` 为实际内置数据（< 2 KB），`WRITER_PRESETS` 由代码合并公共缺省后导出。
 */

const SHARED_BRUSH = {
  pressure: 0.78,
  tilt: 0.5,
  speed: 0.6,
  inkLoad: 0.74,
  springBack: 0.52
};

const SHARED_HUMAN = {
  jitter: 0.18,
  pause: 0.48,
  fatigue: 0.2,
  slant: 0.1,
  spacing: 0.26,
  lineEndCompress: 0.04,
  baselineRho: 0.72,
  baselineSigma: 0.056,
  wristArcPx: 3.8,
  wristArcJitter: 0.4,
  lineEndLift: 0,
  fatigueDrift: 0.03,
  inkBreath: 0.055,
  variantDiversity: 1,
  microErrorRate: 0.012,
  sizeBias: 1,
  widthScale: 1,
  heightScale: 1,
  shoulderAngleDeg: 0,
  slantDeg: 0,
  centerCompactness: 1,
  interCharLigatureRate: 0,
  rotationRho: 0
};

export const WRITER_DEFS = [
  {
    id: 'w1',
    label: 'W1',
    name: '清瘦克制',
    lineGapEm: 1.402,
    strokeWidth: 0.18,
    brush: { fineTipScale: 0.7 },
    human: {
      spacing: 0.3,
      ligatureTendency: 0.15,
      interCharLigatureRate: 0,
      latinSlantDeg: 3,
      fontSizeSigma: 0.06,
      strokeCorrelation: 0.1,
      spacingSkew: 0.3,
      extraTrackingEm: 0.24,
      lineEndCompress: 0.035,
      baselineSigma: 0.052,
      wristArcPx: 3,
      wristArcJitter: 0.55,
      lineEndLift: -0.006,
      fatigueDrift: 0.08,
      microErrorRate: 0.008
    }
  },
  {
    id: 'w2',
    label: 'W2',
    name: '连笔上飘',
    lineGapEm: 1.554,
    strokeWidth: 0.122,
    brush: { pressure: 0.7, fineTipScale: 0.6 },
    human: {
      spacing: 0.2,
      ligatureTendency: 0.62,
      interCharLigatureRate: 0.16,
      latinSlantDeg: 5,
      fontSizeSigma: 0.065,
      strokeCorrelation: 0.14,
      spacingSkew: 0.8,
      extraTrackingEm: 0.02,
      lineEndCompress: 0.05,
      baselineRho: 0.74,
      baselineSigma: 0.06,
      wristArcPx: 3.2,
      wristArcJitter: 0.5,
      lineEndLift: -0.028,
      fatigueDrift: 0.01,
      microErrorRate: 0.014
    }
  },
  {
    id: 'w3',
    label: 'W3',
    name: '舒展渐大',
    lineGapEm: 1.259,
    strokeWidth: 0.19,
    brush: { fineTipScale: 0.76 },
    human: {
      spacing: 0.34,
      ligatureTendency: 0.2,
      interCharLigatureRate: 0.08,
      latinSlantDeg: 8,
      fontSizeSigma: 0.12,
      strokeCorrelation: 0.26,
      spacingSkew: 0.42,
      extraTrackingEm: 0.42,
      sizeBias: 0.82,
      baselineRho: 0.7,
      baselineSigma: 0.068,
      wristArcPx: 3.5,
      wristArcJitter: 0.55,
      lineEndLift: 0.006,
      fatigueDrift: -0.15,
      inkBreath: 0.06
    }
  },
  {
    id: 'w4',
    label: 'W4',
    name: '细笔沉稳',
    lineGapEm: 1.654,
    strokeWidth: 0.185,
    brush: { fineTipScale: 0.7 },
    human: {
      ligatureTendency: 0.42,
      interCharLigatureRate: 0,
      latinSlantDeg: 7,
      widthScale: 0.92,
      heightScale: 1.05,
      shoulderAngleDeg: 4.5,
      slantDeg: -3,
      centerCompactness: 0.94,
      rotationRho: 0.84,
      baselineRho: 0.82,
      spacing: 0.22,
      spacingSkew: 0.06,
      extraTrackingEm: 0,
      advanceBase: 0.68,
      spacingWave: 0.04,
      fontSizeSigma: 0.07,
      strokeCorrelation: 0.13,
      lineEndCompress: 0.045,
      lineEndLift: 0.014,
      fatigueDrift: 0.03
    }
  }
];

export const WRITER_PRESETS = WRITER_DEFS.map((def) => ({
  ...def,
  brush: { ...SHARED_BRUSH, ...def.brush },
  human: { ...SHARED_HUMAN, ...def.human },
  genes: {
    strokeWidth: def.strokeWidth,
    latinSlantDeg: def.human.latinSlantDeg,
    ligatureTendency: def.human.ligatureTendency
  }
}));

export const DEFAULT_WRITER_ID = 'w4';

export const getWriterPreset = (id) =>
  WRITER_PRESETS.find((item) => item.id === id) ||
  WRITER_PRESETS.find((item) => item.id === DEFAULT_WRITER_ID);

/** 深拷贝，避免 UI 直接改到模块常量。 */
export const cloneWriterPreset = (id) => {
  const preset = getWriterPreset(id);
  return {
    ...preset,
    brush: { ...preset.brush },
    human: { ...preset.human },
    genes: { ...preset.genes }
  };
};
