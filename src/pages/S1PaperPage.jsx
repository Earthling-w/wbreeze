import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, Download, Trash2, Upload } from 'lucide-react';
import PaperCalibratorCanvas from '../components/PaperCalibratorCanvas.jsx';
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  PAPER_TYPES,
  autoDetectOrientation90,
  autoDetectSkewAngle,
  autoGenerateForbiddenZones,
  computeBaselines,
  deserializeTemplate,
  detectHeaderZone,
  detectHorizontalLines,
  normalizeIllumination,
  removeRedLines,
  rotateCanvas90,
  serializeTemplate,
  toGrayscale
} from '../engines/paperEngine.js';
import { notifyUser, safeStorageSet } from '../engines/resilienceEngine.js';
import { useApp } from '../context/AppContext.jsx';

const STORAGE_KEY = 'wbreeze.s1.templates.v1';
const BUILTIN_TYPES = PAPER_TYPES.filter((type) => type.id !== 'custom');
const W = CANVAS_WIDTH;
const H = CANVAS_HEIGHT;

const readTemplateStore = () => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list.filter((item) => item && typeof item.raw === 'string' && typeof item.name === 'string');
  } catch (error) {
    return [];
  }
};

/**
 * S1 稿纸矫正与多禁写区标定。
 * 左 4 列极简控制面板 / 右 8 列大留白标定画布。
 */
export default function S1PaperPage() {
  const {
    paperTemplate,
    setPaperTemplate,
    forbiddenZones,
    setForbiddenZones,
    selectedZoneId,
    setSelectedZoneId,
    setActiveStage,
    setS1Diagnostics
  } = useApp();

  const [paperType, setPaperType] = useState(paperTemplate.type || 'lined');
  const [spacing, setSpacing] = useState(paperTemplate.lineSpacing || 36);
  const [marginX, setMarginX] = useState(paperTemplate.marginX || 78);
  const [rotation, setRotation] = useState(paperTemplate.rotation || 0);
  const [crop, setCrop] = useState(paperTemplate.crop || 0);
  const [enhanced, setEnhanced] = useState(Boolean(paperTemplate.enhanced));
  const [removeRed, setRemoveRed] = useState(false);
  const [orientation, setOrientation] = useState(null);
  const [photoSource, setPhotoSource] = useState(null);
  const [photoDataUrl, setPhotoDataUrl] = useState(paperTemplate.photoDataUrl || '');
  const [photoCanvas, setPhotoCanvas] = useState(null);
  const [detected, setDetected] = useState({ lines: [], spacing: 0, headerRatio: 0.16 });
  const [templates, setTemplates] = useState(readTemplateStore);
  const [templateName, setTemplateName] = useState('');
  const [status, setStatus] = useState('');
  const [photoOpen, setPhotoOpen] = useState(Boolean(paperTemplate.photoDataUrl));
  const [templatesOpen, setTemplatesOpen] = useState(false);

  const fileRef = useRef(null);
  const importRef = useRef(null);
  const autoPendingRef = useRef(false);

  const currentMeta = PAPER_TYPES.find((type) => type.id === paperType) || PAPER_TYPES[0];

  /* 首次进入：为当前纸型生成自动禁写区 */
  useEffect(() => {
    if (forbiddenZones.length === 0) {
      setForbiddenZones(autoGenerateForbiddenZones(paperType, W, H));
    }
    // 仅在首次挂载时补齐初始禁写区
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setS1Diagnostics({
      type: paperType,
      width: W,
      height: H,
      zoneCount: forbiddenZones.length,
      backgroundBytes: photoDataUrl ? Math.round(photoDataUrl.length * 0.75) : 0,
      zoneIntrusion: 0,
      updatedAt: new Date().toISOString()
    });
  }, [paperType, forbiddenZones.length, photoDataUrl, setS1Diagnostics]);

  /* 恢复上次保存的照片稿纸 */
  useEffect(() => {
    if (!paperTemplate.photoDataUrl) return;
    const image = new Image();
    image.onload = () => {
      setPhotoSource(image);
      setPhotoDataUrl(paperTemplate.photoDataUrl);
      setPaperType('custom');
    };
    image.src = paperTemplate.photoDataUrl;
    // 仅在挂载时恢复
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 纯前端图像处理：旋转裁切 → 光照归一化 → 投影识线 */
  useEffect(() => {
    if (!photoSource) {
      setPhotoCanvas(null);
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.fillStyle = '#FCFBF7';
    ctx.fillRect(0, 0, W, H);
    const imageWidth = photoSource.naturalWidth || photoSource.width;
    const imageHeight = photoSource.naturalHeight || photoSource.height;
    const zoom = Math.max(1.06, 1 + crop / 100 + Math.abs(rotation) / 180);
    const scale = Math.max(W / imageWidth, H / imageHeight) * zoom;

    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(
      photoSource,
      (-imageWidth * scale) / 2,
      (-imageHeight * scale) / 2,
      imageWidth * scale,
      imageHeight * scale
    );
    ctx.restore();

    let workingData = ctx.getImageData(0, 0, W, H);
    let redRemoved = 0;
    if (removeRed) {
      const cleaned = removeRedLines(workingData);
      workingData = { data: cleaned.data, width: W, height: H };
      redRemoved = cleaned.removed;
    }
    let outputCanvas = canvas;
    let gray;

    if (enhanced) {
      const normalized = normalizeIllumination(workingData, { radius: 28, strength: 1, denoise: true });
      outputCanvas = document.createElement('canvas');
      outputCanvas.width = W;
      outputCanvas.height = H;
      const outputCtx = outputCanvas.getContext('2d');
      if (outputCtx) {
        outputCtx.putImageData(new ImageData(normalized.data, W, H), 0, 0);
      }
      gray = normalized.gray;
    } else {
      if (removeRed) {
        const cleanedCtx = canvas.getContext('2d', { willReadFrequently: true });
        if (cleanedCtx) {
          cleanedCtx.putImageData(new ImageData(workingData.data, W, H), 0, 0);
        }
      }
      gray = toGrayscale(workingData);
    }

    const headerResult = detectHeaderZone(gray, W, H);
    const lineResult = detectHorizontalLines(gray, W, H, {
      excludeTopRatio: headerResult.detected ? headerResult.ratio : 0.01
    });

    setPhotoCanvas(outputCanvas);
    setDetected({
      lines: lineResult.lines,
      spacing: lineResult.spacing,
      headerRatio: headerResult.ratio
    });
    if (redRemoved) setStatus(`已滤除 ${redRemoved} 个红线 / 红字批注像素，黑色墨迹保持不变`);

    if (lineResult.spacing > 8) {
      setSpacing(Math.round(lineResult.spacing));
    }

    if (autoPendingRef.current) {
      autoPendingRef.current = false;
      setForbiddenZones(
        autoGenerateForbiddenZones('custom', W, H, { contentTopRatio: headerResult.ratio })
      );
    }
  }, [photoSource, rotation, crop, enhanced, removeRed, setForbiddenZones]);

  /* 实时写入全局契约，供 S4 读取 */
  useEffect(() => {
    setPaperTemplate((prev) => ({
      ...prev,
      type: paperType,
      typeLabel: currentMeta.name,
      lineSpacing: spacing,
      marginX,
      rotation,
      crop,
      enhanced,
      photoDataUrl,
      detectedLineCount: detected.lines.length,
      calibrated: forbiddenZones.length > 0
    }));
  }, [
    paperType,
    spacing,
    marginX,
    rotation,
    crop,
    enhanced,
    photoDataUrl,
    detected,
    forbiddenZones,
    currentMeta.name,
    setPaperTemplate
  ]);

  const baselines = useMemo(() => {
    if (paperType === 'custom') return detected.lines;
    return computeBaselines(paperType, W, H, spacing);
  }, [paperType, spacing, detected.lines]);

  const selectPaperType = (nextType) => {
    setPaperType(nextType);
    setSelectedZoneId(null);
    if (nextType !== 'custom') {
      setForbiddenZones(autoGenerateForbiddenZones(nextType, W, H));
      setStatus(`已切换为${PAPER_TYPES.find((type) => type.id === nextType)?.name}并自动识别禁写区`);
    } else if (photoSource) {
      setForbiddenZones(
        autoGenerateForbiddenZones('custom', W, H, { contentTopRatio: detected.headerRatio })
      );
    }
  };

  const rotatePhoto = (steps) => {
    if (!photoSource) {
      setStatus('请先上传一张稿纸照片，再旋转 90°');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = photoSource.naturalWidth || photoSource.width;
    canvas.height = photoSource.naturalHeight || photoSource.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(photoSource, 0, 0, canvas.width, canvas.height);
    const rotated = rotateCanvas90(canvas, steps);
    setPhotoSource(rotated);
    try {
      setPhotoDataUrl(rotated.toDataURL('image/jpeg', 0.72));
    } catch (error) {
      setPhotoDataUrl('');
    }
    setStatus(`照片已${steps > 0 ? '顺时针' : '逆时针'}旋转 90°，正在重新识线`);
  };

  const detectOrientation = () => {
    if (!photoSource) {
      setStatus('请先上传一张稿纸照片，再自动识别方向');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = photoSource.naturalWidth || photoSource.width;
    canvas.height = photoSource.naturalHeight || photoSource.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(photoSource, 0, 0, canvas.width, canvas.height);
    const result = autoDetectOrientation90(canvas);
    setOrientation(result);
    if (result.rotate) {
      rotatePhoto(1);
      setStatus(`检测为横拍样张，已自动顺时针旋转 90°（置信度 ${Math.round(result.confidence * 100)}%）`);
    } else {
      setStatus(`方向已正确，无需旋转（置信度 ${Math.round(result.confidence * 100)}%）`);
    }
  };

  const handleFile = (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file || !file.type.startsWith('image/')) {
      setStatus('请选择 JPG / PNG 格式的稿纸照片');
      return;
    }

    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const maxSide = 1000;
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      const compressed = document.createElement('canvas');
      compressed.width = Math.round(image.naturalWidth * scale);
      compressed.height = Math.round(image.naturalHeight * scale);
      const compressedCtx = compressed.getContext('2d', { willReadFrequently: true });
      if (compressedCtx) {
        compressedCtx.drawImage(image, 0, 0, compressed.width, compressed.height);
      }
      const orientationResult = autoDetectOrientation90(compressed);
      const finalCanvas = orientationResult.rotate ? rotateCanvas90(compressed, 1) : compressed;
      let dataUrl = '';
      try {
        dataUrl = finalCanvas.toDataURL('image/jpeg', 0.72);
      } catch (error) {
        dataUrl = '';
      }

      setPhotoDataUrl(dataUrl);
      setPhotoSource(finalCanvas);
      setPaperType('custom');
      setPhotoOpen(true);
      setOrientation(orientationResult);
      autoPendingRef.current = true;
      setStatus(
        orientationResult.rotate
          ? '照片已在本地载入，检测为横拍并自动旋转 90°，正在识线'
          : '照片已在本地载入，方向正常，正在自动去噪识线并生成禁写区'
      );
      URL.revokeObjectURL(url);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      setStatus('照片读取失败，请重新选择');
    };
    image.src = url;
  };

  const autoDeskew = () => {
    if (!photoCanvas) {
      setStatus('请先上传一张稿纸照片，再进行自动纠偏');
      return;
    }
    const result = autoDetectSkewAngle(photoCanvas, { range: 6, step: 1 });
    if (!result.inkCount || Math.abs(result.angle) < 0.2) {
      setStatus(
        `画面已接近水平（检测 ${result.angle.toFixed(1)}°，置信度 ${Math.round(
          result.confidence * 100
        )}%，边缘点 ${result.inkCount}）`
      );
      return;
    }
    const next = Math.max(-10, Math.min(10, Math.round((rotation + result.angle) * 10) / 10));
    setRotation(next);
    setStatus(
      `自动纠偏 ${result.angle.toFixed(1)}°，当前旋转 ${next.toFixed(1)}°（置信度 ${Math.round(
        result.confidence * 100
      )}%）`
    );
  };

  const buildPaperConfig = (name) => ({
    name: name || templateName.trim() || `${currentMeta.name} ${new Date().toLocaleDateString('zh-CN')}`,
    paperType,
    lineSpacing: spacing,
    marginX,
    rotation,
    crop,
    enhanced,
    photoDataUrl,
    zones: forbiddenZones
  });

  const exportPaperFile = () => {
    try {
      const config = buildPaperConfig();
      const raw = serializeTemplate(config);
      const blob = new Blob([raw], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const safeName = config.name.replace(/[\\/:*?"<>|]/g, '-');
      anchor.href = url;
      anchor.download = `${safeName || '稿纸标定'}.wbpaper.json`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setStatus(`已导出「${config.name}.wbpaper.json」`);
    } catch (error) {
      setStatus('导出失败：当前环境不支持文件下载');
    }
  };

  const applyConfig = (config) => {
    setPaperType(config.paperType);
    setSpacing(config.lineSpacing);
    setMarginX(config.marginX);
    setRotation(config.rotation);
    setCrop(config.crop);
    setEnhanced(config.enhanced);
    setForbiddenZones(config.zones);
    setSelectedZoneId(null);
    setTemplateName(config.name);
    setPhotoDataUrl(config.photoDataUrl);
    setPhotoOpen(Boolean(config.photoDataUrl));

    if (config.photoDataUrl) {
      const image = new Image();
      image.onload = () => setPhotoSource(image);
      image.src = config.photoDataUrl;
    } else {
      setPhotoSource(null);
    }
  };

  const importPaperFile = (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (!file.size) {
      notifyUser('文件为空，请选择有效的稿纸标定档案', 'alert');
      setStatus('导入失败：文件为空');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const config = deserializeTemplate(String(reader.result));
        applyConfig(config);
        setStatus(`已从文件恢复模板「${config.name}」`);
      } catch (error) {
        notifyUser('稿纸档案格式无效，已安全拦截', 'alert');
        setStatus('导入失败：不是有效的 .wbpaper.json 文件');
      }
    };
    reader.onerror = () => {
      notifyUser('文件读取失败，请重新选择', 'alert');
      setStatus('文件读取失败，请重新选择');
    };
    reader.readAsText(file);
  };

  const regenerateZones = () => {
    const next = autoGenerateForbiddenZones(paperType, W, H, {
      contentTopRatio: detected.headerRatio
    });
    setForbiddenZones(next);
    setSelectedZoneId(null);
    setStatus(`自动识别完成，共 ${next.length} 个禁写区`);
  };

  const addZone = () => {
    const manualCount = forbiddenZones.filter((zone) => zone.source === 'manual').length;
    const zone = {
      id: `manual-${Date.now()}`,
      label: `自定义区 ${manualCount + 1}`,
      x: Math.round(W * 0.18),
      y: Math.round(H * 0.3),
      width: Math.round(W * 0.36),
      height: Math.round(H * 0.14),
      source: 'manual'
    };
    setForbiddenZones([...forbiddenZones, zone]);
    setSelectedZoneId(zone.id);
    setStatus('已新增禁写区，可在画布上拖动与缩放');
  };

  const removeZone = (zoneId) => {
    setForbiddenZones(forbiddenZones.filter((zone) => zone.id !== zoneId));
    if (selectedZoneId === zoneId) setSelectedZoneId(null);
  };

  const saveTemplate = () => {
    const name = templateName.trim() || `${currentMeta.name} ${new Date().toLocaleDateString('zh-CN')}`;
    try {
      const raw = serializeTemplate({
        name,
        paperType,
        lineSpacing: spacing,
        marginX,
        rotation,
        crop,
        enhanced,
        photoDataUrl,
        zones: forbiddenZones
      });
      const next = [{ name, raw }, ...templates.filter((item) => item.name !== name)].slice(0, 12);
      const saved = safeStorageSet(STORAGE_KEY, JSON.stringify(next));
      if (!saved.ok) {
        notifyUser(
          saved.reason === 'quota'
            ? '本地存储已满，模板仅保留在当前会话'
            : '隐私模式受限，模板未能持久保存',
          'alert'
        );
      }
      setTemplates(next);
      setTemplateName(name);
      setStatus(`模板「${name}」已保存到本地`);
    } catch (error) {
      setStatus('本地存储不可用，模板未能保存');
    }
  };

  const loadTemplate = (item) => {
    try {
      const config = deserializeTemplate(item.raw);
      applyConfig(config);
      setStatus(`已加载模板「${config.name}」`);
    } catch (error) {
      setStatus('模板加载失败：数据已损坏');
    }
  };

  const applyToCanvas = () => {
    setPaperTemplate((prev) => ({
      ...prev,
      type: paperType,
      typeLabel: currentMeta.name,
      lineSpacing: spacing,
      marginX,
      rotation,
      crop,
      enhanced,
      photoDataUrl,
      calibrated: forbiddenZones.length > 0
    }));
    setActiveStage('S4');
  };

  return (
    <div className="flex h-[calc(100vh-88px)] min-h-[560px] flex-col">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow mb-1">SESSION 1 · PAPER CALIBRATION</p>
          <h1 className="font-display text-[24px] leading-tight tracking-[0.05em] text-ink">
            稿纸标定
          </h1>
        </div>
        <button
          type="button"
          onClick={applyToCanvas}
          className="btn-ink px-4 py-2 text-[12px] font-medium"
        >
          应用到创作画布
          <ArrowRight size={13} strokeWidth={2} />
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-12 gap-4">
        {/* 左 4 列控制面板 */}
        <aside className="glass-panel scroll-soft col-span-4 flex min-h-0 flex-col gap-3 overflow-y-auto p-5">
          <section>
            <h2 className="text-[11px] font-semibold tracking-[0.12em] text-ink">纸型</h2>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
              {BUILTIN_TYPES.map((type) => {
                const active = paperType === type.id;
                return (
                  <button
                    key={type.id}
                    type="button"
                    onClick={() => selectPaperType(type.id)}
                    className={`focus-ring border-b py-1 text-left text-[11.5px] transition-colors ${
                      active
                        ? 'border-ink font-semibold text-ink'
                        : 'border-transparent text-ink-soft hover:text-ink'
                    }`}
                  >
                    {type.name}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="border-t border-[rgba(31,29,26,0.06)] pt-3.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setPhotoOpen((open) => !open)}
                aria-expanded={photoOpen}
                className="focus-ring flex items-center gap-1 text-[11px] font-semibold tracking-[0.12em] text-ink"
              >
                自定义照片
                <ChevronDown
                  size={11}
                  strokeWidth={2}
                  className={`transition-transform ${photoOpen ? '' : '-rotate-90'}`}
                />
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="focus-ring text-[10.5px] font-medium text-ink underline decoration-[rgba(31,29,26,0.2)] underline-offset-4"
              >
                上传
              </button>
            </div>

            {photoOpen ? (
              <>
                <p className="mt-1 truncate text-[10px] text-ink-soft">
                  {photoDataUrl ? '照片已载入，全程本地处理' : '支持 JPG / PNG，照片不会离开设备'}
                </p>

                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEnhanced(false)}
                    disabled={!photoSource}
                    className={`focus-ring rounded-full border px-3 py-1.5 text-[10.5px] transition-colors ${
                      !enhanced
                        ? 'border-[rgba(31,29,26,0.16)] bg-white/70 font-medium text-ink'
                        : 'border-[rgba(31,29,26,0.08)] text-ink-soft'
                    } disabled:opacity-40`}
                  >
                    原图
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnhanced(true)}
                    disabled={!photoSource}
                    className={`focus-ring rounded-full border px-3 py-1.5 text-[10.5px] transition-colors ${
                      enhanced
                        ? 'border-[rgba(31,29,26,0.16)] bg-white/70 font-medium text-ink'
                        : 'border-[rgba(31,29,26,0.08)] text-ink-soft'
                    } disabled:opacity-40`}
                  >
                    去噪增强
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setRemoveRed((value) => !value)}
                  disabled={!photoSource}
                  aria-pressed={removeRed}
                  className={`focus-ring mt-2.5 flex w-full items-center justify-between rounded-full border px-3 py-1.5 text-[10.5px] transition-colors ${
                    removeRed
                      ? 'border-[rgba(31,29,26,0.16)] bg-white/70 font-medium text-ink'
                      : 'border-[rgba(31,29,26,0.08)] text-ink-soft'
                  } disabled:opacity-40`}
                >
                  <span>滤除红线 / 红字批注</span>
                  <span className="font-mono text-[9px]">{removeRed ? '已开启' : '关闭'}</span>
                </button>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10.5px] text-ink-soft">方向与旋转</span>
                  <div className="flex items-center gap-3 text-[10px]">
                    <button
                      type="button"
                      onClick={() => rotatePhoto(3)}
                      disabled={!photoSource}
                      className="focus-ring font-medium text-ink-soft hover:text-ink disabled:opacity-40"
                    >
                      ↺ 90°
                    </button>
                    <button
                      type="button"
                      onClick={() => rotatePhoto(1)}
                      disabled={!photoSource}
                      className="focus-ring font-medium text-ink-soft hover:text-ink disabled:opacity-40"
                    >
                      ↻ 90°
                    </button>
                    <button
                      type="button"
                      onClick={detectOrientation}
                      disabled={!photoSource}
                      className="focus-ring text-ink-soft underline decoration-[rgba(31,29,26,0.2)] underline-offset-4 hover:text-ink disabled:opacity-40"
                    >
                      自动方向
                    </button>
                  </div>
                </div>
                {orientation ? (
                  <p className="mt-1 text-[9px] text-ink-soft">
                    投影梯度：水平 {orientation.horizontalScore} / 垂直 {orientation.verticalScore} · 置信度{' '}
                    <span className="numeric">{Math.round(orientation.confidence * 100)}%</span>
                  </p>
                ) : null}
                <div className="mt-3 flex items-center justify-between">
                  <span className="text-[10.5px] text-ink-soft">旋转微调</span>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-[10.5px] text-ink">{rotation.toFixed(1)}°</span>
                    <button
                      type="button"
                      onClick={autoDeskew}
                      disabled={!photoCanvas}
                      className="focus-ring text-[10px] font-medium text-ink underline decoration-[rgba(31,29,26,0.2)] underline-offset-4 disabled:opacity-40"
                    >
                      自动纠偏
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min="-10"
                  max="10"
                  step="0.5"
                  value={rotation}
                  onChange={(event) => setRotation(Number(event.target.value))}
                  className="wb-range mt-1.5"
                  aria-label="旋转微调"
                />

                <label className="mt-2.5 block">
                  <span className="flex items-center justify-between text-[10.5px] text-ink-soft">
                    四角裁切留白
                    <span className="font-mono text-ink">{crop}%</span>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="10"
                    step="1"
                    value={crop}
                    onChange={(event) => setCrop(Number(event.target.value))}
                    className="wb-range mt-1.5"
                    aria-label="裁切留白"
                  />
                </label>
              </>
            ) : (
              <p className="mt-1 text-[10px] text-ink-soft">
                {photoDataUrl ? '照片已载入，展开可微调旋转与裁切' : '展开后可上传照片并做光照/斜拍校正'}
              </p>
            )}
          </section>

          <section className="border-t border-[rgba(31,29,26,0.06)] pt-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] font-semibold tracking-[0.12em] text-ink">识别与行距</h2>
              <span className="text-[10px] text-ink-soft">
                {paperType === 'custom' ? `${detected.lines.length} 条基线` : '按纸型预设'}
              </span>
            </div>
            <label className="mt-2 block">
              <span className="flex items-center justify-between text-[10.5px] text-ink-soft">
                行距
                <span className="font-mono text-ink">{spacing}px</span>
              </span>
              <input
                type="range"
                min="20"
                max="60"
                step="1"
                value={spacing}
                onChange={(event) => setSpacing(Number(event.target.value))}
                className="wb-range mt-1.5"
                aria-label="行距微调"
              />
            </label>
            <label className="mt-2.5 block">
              <span className="flex items-center justify-between text-[10.5px] text-ink-soft">
                左边距
                <span className="font-mono text-ink">{marginX}px</span>
              </span>
              <input
                type="range"
                min="60"
                max="140"
                step="1"
                value={marginX}
                onChange={(event) => setMarginX(Number(event.target.value))}
                className="wb-range mt-1.5"
                aria-label="左边距微调"
              />
            </label>
          </section>

          <section className="border-t border-[rgba(31,29,26,0.06)] pt-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] font-semibold tracking-[0.12em] text-ink">
                禁写区（{forbiddenZones.length}）
              </h2>
              <div className="flex items-center gap-3 text-[10.5px]">
                <button
                  type="button"
                  onClick={regenerateZones}
                  className="focus-ring font-medium text-ink-soft underline decoration-[rgba(31,29,26,0.2)] underline-offset-4 hover:text-ink"
                >
                  自动识别
                </button>
                <button
                  type="button"
                  onClick={addZone}
                  className="focus-ring font-medium text-ink-soft underline decoration-[rgba(31,29,26,0.2)] underline-offset-4 hover:text-ink"
                >
                  + 新增
                </button>
              </div>
            </div>

            <ul className="mt-1">
              {forbiddenZones.map((zone) => {
                const active = zone.id === selectedZoneId;
                return (
                  <li
                    key={zone.id}
                    onClick={() => setSelectedZoneId(zone.id)}
                    className={`group flex cursor-pointer items-center gap-2 border-b border-[rgba(31,29,26,0.05)] py-1.5 ${
                      active ? 'text-ink' : 'text-ink-soft'
                    }`}
                  >
                    <span className={`truncate text-[11px] ${active ? 'font-medium' : ''}`}>
                      {zone.label}
                    </span>
                    <span className="ml-auto shrink-0 font-mono text-[9px] text-ink-soft">
                      {Math.round(zone.x)},{Math.round(zone.y)} · {Math.round(zone.width)}×
                      {Math.round(zone.height)}
                    </span>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        removeZone(zone.id);
                      }}
                      aria-label={`删除${zone.label}`}
                      className="focus-ring shrink-0 text-ink-soft transition-colors hover:text-ink"
                    >
                      <Trash2 size={11} strokeWidth={1.8} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="border-t border-[rgba(31,29,26,0.06)] pt-3.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setTemplatesOpen((open) => !open)}
                aria-expanded={templatesOpen}
                className="focus-ring flex items-center gap-1 text-[11px] font-semibold tracking-[0.12em] text-ink"
              >
                本地模板库
                <span className="font-mono text-[9px] font-normal tracking-normal text-ink-soft">
                  {templates.length}
                </span>
                <ChevronDown
                  size={11}
                  strokeWidth={2}
                  className={`transition-transform ${templatesOpen ? '' : '-rotate-90'}`}
                />
              </button>
              <div className="flex items-center gap-3 text-[10.5px]">
                <button
                  type="button"
                  onClick={exportPaperFile}
                  className="focus-ring flex items-center gap-1 font-medium text-ink"
                >
                  <Download size={10} strokeWidth={2} />
                  导出
                </button>
                <button
                  type="button"
                  onClick={() => importRef.current?.click()}
                  className="focus-ring flex items-center gap-1 font-medium text-ink-soft hover:text-ink"
                >
                  <Upload size={10} strokeWidth={2} />
                  导入
                </button>
              </div>
            </div>

            {templatesOpen ? (
              <>
                <div className="mt-2 flex items-center gap-3">
                  <input
                    value={templateName}
                    onChange={(event) => setTemplateName(event.target.value)}
                    placeholder="模板名称"
                    className="focus-ring min-w-0 flex-1 border-b border-[rgba(31,29,26,0.1)] bg-transparent pb-1 text-[11px] text-ink outline-none placeholder:text-ink-soft/60"
                  />
                  <button
                    type="button"
                    onClick={saveTemplate}
                    className="focus-ring text-[10.5px] font-medium text-ink underline decoration-[rgba(31,29,26,0.2)] underline-offset-4"
                  >
                    保存
                  </button>
                </div>

                {templates.length > 0 ? (
                  <ul className="scroll-soft mt-2 max-h-[88px] overflow-y-auto">
                    {templates.map((item) => (
                      <li
                        key={item.name}
                        className="flex items-center justify-between gap-2 border-b border-[rgba(31,29,26,0.05)] py-1.5"
                      >
                        <span className="truncate text-[10.5px] text-ink-soft">{item.name}</span>
                        <button
                          type="button"
                          onClick={() => loadTemplate(item)}
                          className="focus-ring shrink-0 text-[10px] font-medium text-ink"
                        >
                          加载
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-[10px] text-ink-soft">保存后可随时一键加载复用。</p>
                )}

                <p className="mt-2 text-[10px] text-ink-soft">
                  模板可导出为 .wbpaper.json，跨设备导入恢复。
                </p>
              </>
            ) : (
              <p className="mt-1 text-[10px] text-ink-soft">
                已存 {templates.length} 个模板 · 可导出 .wbpaper.json 留存
              </p>
            )}
          </section>

          {status ? (
            <p className="mt-auto border-t border-[rgba(31,29,26,0.06)] pt-3 text-[10px] leading-relaxed text-ink-soft">
              {status}
            </p>
          ) : null}
        </aside>

        {/* 右 8 列标定画布 */}
        <section className="glass-panel col-span-8 flex min-h-0 flex-col p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
            <span className="text-[11px] text-ink-soft">
              {currentMeta.name} · 识别基线 {baselines.length} 条 · 平均行距 {spacing}px
            </span>
            <span className="text-[10px] text-ink-soft">
              空白处拖拽框选 · 拖动内部平移 · 右下角缩放 · Delete 删除
            </span>
          </div>
          <div className="paper-tray min-h-0 flex-1 rounded-[12px] p-3">
            <PaperCalibratorCanvas
              paperType={paperType}
              baselines={baselines}
              zones={forbiddenZones}
              selectedId={selectedZoneId}
              onSelect={setSelectedZoneId}
              onChangeZones={setForbiddenZones}
              photoCanvas={photoCanvas}
              spacing={spacing}
              marginX={marginX}
            />
          </div>
        </section>
      </div>

      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFile} />
      <input
        ref={importRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={importPaperFile}
        aria-label="导入稿纸模板文件"
      />
    </div>
  );
}
