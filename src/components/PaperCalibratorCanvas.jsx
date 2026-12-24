import { useEffect, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH, drawPaperBase } from '../engines/paperEngine.js';

const W = CANVAS_WIDTH;
const H = CANVAS_HEIGHT;
const MIN_SIZE = 24;
const HANDLE_HIT = 18;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * S1 稿纸标定画布：
 * 底图渲染 + 淡青识别基线 + 禁写区拖拽 / 缩放 / 删除。
 */
export default function PaperCalibratorCanvas({
  paperType,
  baselines = [],
  zones = [],
  selectedId = null,
  onSelect,
  onChangeZones,
  photoCanvas = null,
  spacing = 36,
  marginX = 78
}) {
  const canvasRef = useRef(null);
  const dragRef = useRef(null);
  const [draft, setDraft] = useState(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, W, H);

    if (paperType === 'custom' && photoCanvas) {
      ctx.fillStyle = '#FCFBF7';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(photoCanvas, 0, 0, W, H);
    } else {
      drawPaperBase(ctx, paperType, W, H, { spacing, marginX });
    }

    // 识别基线
    if (baselines.length) {
      ctx.save();
      ctx.strokeStyle = 'rgba(88, 124, 131, 0.32)';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 7]);
      baselines.forEach((y) => {
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(W, Math.round(y) + 0.5);
        ctx.stroke();
      });
      ctx.restore();
    }

    // 禁写区
    zones.forEach((zone) => {
      const selected = zone.id === selectedId;
      ctx.save();
      ctx.fillStyle = selected ? 'rgba(31,29,26,0.07)' : 'rgba(122,116,107,0.06)';
      ctx.fillRect(zone.x, zone.y, zone.width, zone.height);
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = selected ? 2 : 1;
      ctx.strokeStyle = selected ? 'rgba(31,29,26,0.78)' : 'rgba(138,120,95,0.62)';
      ctx.strokeRect(zone.x + 0.5, zone.y + 0.5, zone.width - 1, zone.height - 1);

      ctx.setLineDash([]);
      ctx.fillStyle = selected ? 'rgba(31,29,26,0.86)' : 'rgba(31,29,26,0.55)';
      ctx.font = '11px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(zone.label, zone.x + 6, zone.y + 16);

      if (selected) {
        const handleX = zone.x + zone.width;
        const handleY = zone.y + zone.height;
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = 'rgba(31,29,26,0.8)';
        ctx.lineWidth = 1.2;
        ctx.fillRect(handleX - 5, handleY - 5, 10, 10);
        ctx.strokeRect(handleX - 5, handleY - 5, 10, 10);
      }
      ctx.restore();
    });

    // 正在拖拽新建
    if (draft) {
      ctx.save();
      ctx.fillStyle = 'rgba(31,29,26,0.04)';
      ctx.fillRect(draft.x, draft.y, draft.width, draft.height);
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(31,29,26,0.62)';
      ctx.strokeRect(draft.x + 0.5, draft.y + 0.5, Math.max(draft.width - 1, 1), Math.max(draft.height - 1, 1));
      ctx.restore();
    }
  }, [paperType, baselines, zones, selectedId, photoCanvas, spacing, marginX, draft]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target;
      const tag = target && target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (target && target.isContentEditable)) return;
      if (!selectedId) return;
      event.preventDefault();
      onChangeZones(zones.filter((zone) => zone.id !== selectedId));
      onSelect(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId, zones, onChangeZones, onSelect]);

  const toPoint = (event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: clamp(((event.clientX - rect.left) / rect.width) * W, 0, W),
      y: clamp(((event.clientY - rect.top) / rect.height) * H, 0, H)
    };
  };

  const handlePointerDown = (event) => {
    event.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch (error) {
      // 合成指针事件无捕获目标时忽略
    }
    const point = toPoint(event);

    const selected = zones.find((zone) => zone.id === selectedId);
    if (
      selected &&
      Math.abs(point.x - (selected.x + selected.width)) <= HANDLE_HIT &&
      Math.abs(point.y - (selected.y + selected.height)) <= HANDLE_HIT
    ) {
      dragRef.current = { mode: 'resize', zone: { ...selected }, start: point };
      return;
    }

    const hit = [...zones]
      .reverse()
      .find(
        (zone) =>
          point.x >= zone.x &&
          point.x <= zone.x + zone.width &&
          point.y >= zone.y &&
          point.y <= zone.y + zone.height
      );

    if (hit) {
      onSelect(hit.id);
      dragRef.current = { mode: 'move', zone: { ...hit }, start: point };
      return;
    }

    onSelect(null);
    dragRef.current = { mode: 'draft', start: point };
    setDraft({ x: point.x, y: point.y, width: 0, height: 0 });
  };

  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const point = toPoint(event);

    if (drag.mode === 'move') {
      const x = clamp(drag.zone.x + (point.x - drag.start.x), 0, W - drag.zone.width);
      const y = clamp(drag.zone.y + (point.y - drag.start.y), 0, H - drag.zone.height);
      onChangeZones(zones.map((zone) => (zone.id === drag.zone.id ? { ...zone, x, y } : zone)));
      return;
    }

    if (drag.mode === 'resize') {
      const width = clamp(drag.zone.width + (point.x - drag.start.x), MIN_SIZE, W - drag.zone.x);
      const height = clamp(drag.zone.height + (point.y - drag.start.y), MIN_SIZE, H - drag.zone.y);
      onChangeZones(
        zones.map((zone) => (zone.id === drag.zone.id ? { ...zone, width, height } : zone))
      );
      return;
    }

    const x = Math.min(drag.start.x, point.x);
    const y = Math.min(drag.start.y, point.y);
    setDraft({
      x,
      y,
      width: Math.abs(point.x - drag.start.x),
      height: Math.abs(point.y - drag.start.y)
    });
  };

  const handlePointerUp = (event) => {
    const drag = dragRef.current;
    dragRef.current = null;
    const canvas = canvasRef.current;
    if (canvas && canvas.hasPointerCapture(event.pointerId)) {
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch (error) {
        // 指针已被浏览器释放时忽略
      }
    }
    if (!drag) return;

    if (drag.mode === 'draft' && draft && draft.width >= 12 && draft.height >= 12) {
      const manualCount = zones.filter((zone) => zone.source === 'manual').length;
      const zone = {
        id: `manual-${Date.now()}`,
        label: `自定义区 ${manualCount + 1}`,
        x: Math.round(draft.x),
        y: Math.round(draft.y),
        width: Math.round(draft.width),
        height: Math.round(draft.height),
        source: 'manual'
      };
      onChangeZones([...zones, zone]);
      onSelect(zone.id);
    }
    setDraft(null);
  };

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <canvas
        ref={canvasRef}
        width={W}
        height={H}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        aria-label="稿纸标定画布"
        className="block max-h-full max-w-full touch-none rounded-sm bg-paper shadow-[0_12px_32px_rgba(31,29,26,0.08),0_2px_6px_rgba(31,29,26,0.04)]"
        style={{ width: 'auto', height: 'auto', cursor: 'crosshair' }}
      />
      {zones.length === 0 && !draft ? (
        <p className="pointer-events-none absolute left-1/2 top-5 -translate-x-1/2 text-[10.5px] tracking-[0.08em] text-ink-soft">
          在空白处拖拽即可框选禁写区
        </p>
      ) : null}
    </div>
  );
}
