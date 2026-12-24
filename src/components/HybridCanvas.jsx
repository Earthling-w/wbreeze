import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH, drawPaperBase } from '../engines/paperEngine.js';
import {
  getGlyphCorners,
  lassoSelectGlyphs,
  pointInPolygon,
  polygonDirection,
  polygonSignedArea,
  drawHumanLigatures,
  renderGlyph
} from '../engines/layoutEngine.js';
import { sanitizeLassoPoints } from '../engines/resilienceEngine.js';

const W = CANVAS_WIDTH;
const H = CANVAS_HEIGHT;
const HANDLE_HIT = 14;
const DETACH_DX = 56;
const DETACH_DY = 36;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const MOUSE_MENU = [
  { id: 'strike', label: '添加 / 取消自然涂改' },
  { id: 'variant', label: '切换同字手写变体' },
  { id: 'detach', label: '分离 / 还原浮动层' },
  { id: 'reset', label: '重置选中字变换' }
];

function buildLeafOutline(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const count = points.length;
  const left = [];
  const right = [];
  for (let i = 0; i < count; i += 1) {
    const previous = points[Math.max(0, i - 1)];
    const next = points[Math.min(count - 1, i + 1)];
    let dx = next.x - previous.x;
    let dy = next.y - previous.y;
    const magnitude = Math.hypot(dx, dy) || 1;
    dx /= magnitude;
    dy /= magnitude;
    const t = count === 1 ? 0.5 : i / (count - 1);
    const width = Math.pow(Math.sin(Math.PI * clamp(t, 0.02, 0.98)), 0.8) * 9 + 2.2;
    left.push({ x: points[i].x - dy * width, y: points[i].y + dx * width });
    right.push({ x: points[i].x + dy * width, y: points[i].y - dx * width });
  }
  return { left, right };
}

/**
 * 左键 Word 文本流 / 右键柳叶套索混合画布。
 */
export default function HybridCanvas({
  layout,
  pageIndex,
  paperTemplate,
  spacing,
  marginX,
  brushParams,
  mode,
  inkColor,
  showZones,
  overrides,
  floating,
  variants,
  strikes,
  selectedIds,
  onSelect,
  onTextSelect,
  onLassoDirection,
  onApplyTransforms,
  onBeforeChange,
  onDetach,
  onContextAction,
  watermarkPayload,
  canvasRef,
  realGlyphBank,
  gridWarpField,
  hvWidthRatio,
  edgeCrispness,
  strokeStyleProfile,
  writerPresetId,
  compareMode,
  compareRatio,
  inspectMode,
  onGlyphInspect,
  onRenderStats,
  renderTick,
  revealIndex = Infinity,
  revealFraction = 1
}) {
  const localRef = useRef(null);
  const dragRef = useRef(null);
  const pendingRightRef = useRef(null);
  const lassoRef = useRef(null);
  const menuRef = useRef(null);
  const readoutTimerRef = useRef(0);
  const [lasso, setLasso] = useState(null);
  const [menu, setMenu] = useState(null);
  const [readout, setReadout] = useState(null);
  const [readoutVisible, setReadoutVisible] = useState(false);

  const applyLasso = useCallback((value) => {
    lassoRef.current = value;
    setLasso(value);
  }, []);

  const showReadout = (event, text) => {
    setReadout({ x: event.clientX, y: event.clientY, text });
    setReadoutVisible(true);
  };

  const hideReadout = () => {
    setReadoutVisible(false);
    window.clearTimeout(readoutTimerRef.current);
    readoutTimerRef.current = window.setTimeout(() => setReadout(null), 260);
  };

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      applyLasso(null);
      setMenu(null);
      hideReadout();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyLasso]);

  const setCanvas = useCallback(
    (node) => {
      localRef.current = node;
      if (typeof canvasRef === 'function') canvasRef(node);
      else if (canvasRef) canvasRef.current = node;
    },
    [canvasRef]
  );

  const page = layout?.pages?.[Math.min(pageIndex, layout.pageCount - 1)] || {
    index: 0,
    glyphs: []
  };

  const detachedIds = useMemo(() => new Set(floating.map((item) => item.id)), [floating]);

  const entries = useMemo(() => {
    const list = page.glyphs.filter((glyph) => !detachedIds.has(glyph.id));
    floating.forEach((item) => {
      if (item.pageIndex === page.index) list.push(item);
    });
    return list;
  }, [page, floating, detachedIds]);

  const selectedEntries = useMemo(
    () => entries.filter((entry) => selectedIds.includes(entry.id)),
    [entries, selectedIds]
  );

  const selectionBox = useMemo(() => {
    if (!selectedEntries.length) return null;
    const corners = selectedEntries.flatMap((entry) =>
      getGlyphCorners(entry, detachedIds.has(entry.id) ? {} : overrides?.[entry.id] || {})
    );
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const width = Math.max(2, Math.max(...xs) - x);
    const height = Math.max(2, Math.max(...ys) - y);
    return {
      x,
      y,
      width,
      height,
      center: { x: x + width / 2, y: y + height / 2 },
      rotate: { x: x + width / 2, y: y - 24 },
      scale: { x: x + width, y: y + height }
    };
  }, [selectedEntries, overrides, detachedIds]);

  /* ---------------- 绘制：纸底瞬时响应 + 10ms 时间切片 ---------------- */
  useEffect(() => {
    let frame = 0;
    let cancelled = false;
    let cursor = 0;
    let started = 0;
    let ttfp = 0;
    let firstReported = false;
    const visibleEntries = entries;
    const glyphOptions = {
      brushParams,
      inkColor,
      overrides,
      variants,
      strikes,
      realGlyphBank,
      gridWarpField,
      hvWidthRatio,
      edgeCrispness,
      strokeStyleProfile,
      writerPresetId
    };

    const paintBase = (ctx) => {
      ctx.clearRect(0, 0, W, H);
      const type = paperTemplate?.type === 'custom' ? 'blank' : paperTemplate?.type || 'lined';
      drawPaperBase(ctx, type, W, H, {
        spacing,
        marginX,
        /* v1.26：横线由排版结果反推，保证第 k 行墨底正好压在第 k 条线上。 */
        ruleStep: layout?.config?.ruleStep,
        ruleTop: layout?.config?.ruleTop
      });
      if (showZones) {
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.lineWidth = 1;
        (layout?.zones || []).forEach((zone) => {
          ctx.fillStyle = 'rgba(122, 116, 107, 0.05)';
          ctx.fillRect(zone.x, zone.y, zone.width, zone.height);
          ctx.strokeStyle = 'rgba(122, 116, 107, 0.28)';
          ctx.strokeRect(zone.x + 0.5, zone.y + 0.5, zone.width - 1, zone.height - 1);
        });
        ctx.restore();
      }
    };

    const paintOverlays = (ctx) => {
      if (lasso && lasso.points.length > 1) {
        const clockwise = (lasso.direction || polygonDirection(lasso.points)) === 'clockwise';
        const outline = buildLeafOutline(lasso.points);
        if (outline) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(outline.left[0].x, outline.left[0].y);
          outline.left.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
          for (let i = outline.right.length - 1; i >= 0; i -= 1) {
            ctx.lineTo(outline.right[i].x, outline.right[i].y);
          }
          ctx.closePath();
          ctx.fillStyle = clockwise ? 'rgba(86,108,146,0.10)' : 'rgba(86,128,103,0.10)';
          ctx.fill();
          ctx.strokeStyle = clockwise ? 'rgba(70,90,124,0.92)' : 'rgba(70,110,90,0.86)';
          ctx.lineWidth = 1.3;
          ctx.setLineDash(clockwise ? [] : [6, 4]);
          ctx.stroke();
          ctx.restore();
        }
      }

      if (selectionBox) {
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = 'rgba(31,29,26,0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(selectionBox.x, selectionBox.y, selectionBox.width, selectionBox.height);
        ctx.setLineDash([]);
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = 'rgba(31,29,26,0.7)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(selectionBox.rotate.x, selectionBox.rotate.y, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(selectionBox.rotate.x, selectionBox.rotate.y + 4);
        ctx.lineTo(selectionBox.rotate.x, selectionBox.y);
        ctx.strokeStyle = 'rgba(31,29,26,0.35)';
        ctx.lineWidth = 0.9;
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = 'rgba(31,29,26,0.7)';
        ctx.lineWidth = 1.1;
        ctx.fillRect(selectionBox.scale.x - 4, selectionBox.scale.y - 4, 8, 8);
        ctx.strokeRect(selectionBox.scale.x - 4, selectionBox.scale.y - 4, 8, 8);
        ctx.restore();
      }
    };

    const paintPrint = (ctx) => {
      const glyphs = page?.glyphs || [];
      ctx.save();
      ctx.fillStyle = '#3A3631';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      glyphs.forEach((glyph) => {
        if (detachedIds.has(glyph.id)) return;
        const size = Math.max(8, Number(glyph.fontSize) || 28);
        ctx.font = `500 ${size}px "Helvetica Neue", Arial, "PingFang SC", sans-serif`;
        ctx.fillText(glyph.char, glyph.x + glyph.width / 2, glyph.y + glyph.height * 0.54);
      });
      ctx.restore();
    };

    const step = () => {
      if (cancelled) return;
      const canvas = localRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      if (cursor === 0) {
        started = performance.now();
        paintBase(ctx);
        if (compareMode) {
          const split = W * clamp(Number(compareRatio) || 0.5, 0.05, 0.95);
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, split, H);
          ctx.clip();
          paintPrint(ctx);
          ctx.restore();
          ctx.save();
          ctx.beginPath();
          ctx.rect(split, 0, W, H);
          ctx.clip();
        }
        ttfp = performance.now() - started;
      }
      const batchStarted = performance.now();
      const deadline = batchStarted + 10;
      /* v3.6：彻底移除旧版字间悬浮横线（airStroke），仅在字形渲染完成后统一调用 drawHumanLigatures。 */
      while (cursor < visibleEntries.length && performance.now() < deadline) {
        if (cursor > revealIndex) break;
        const entryOptions =
          cursor === revealIndex && revealFraction < 1
            ? { ...glyphOptions, reveal: revealFraction }
            : glyphOptions;
        renderGlyph(ctx, visibleEntries[cursor], entryOptions);
        cursor += 1;
      }
      if (cursor < visibleEntries.length && cursor <= revealIndex) {
        if (!firstReported) {
          firstReported = true;
          const partialMs = Math.round((performance.now() - batchStarted) * 100) / 100;
          onRenderStats?.({
            frameMs: partialMs,
            paintMs: Math.round((performance.now() - batchStarted) * 100) / 100,
            ttfpMs: Math.round(ttfp * 100) / 100,
            settleMs: partialMs,
            progressive: true,
            partial: true,
            glyphs: visibleEntries.length,
            at: Date.now()
          });
        }
        frame = requestAnimationFrame(step);
        return;
      }
      drawHumanLigatures(ctx, page, glyphOptions, detachedIds);
      if (compareMode) {
        ctx.restore();
        const split = W * clamp(Number(compareRatio) || 0.5, 0.05, 0.95);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, split, H);
        ctx.clip();
        paintPrint(ctx);
        ctx.restore();
      }
      paintOverlays(ctx);
      const settle = performance.now() - started;
      onRenderStats?.({
        frameMs: Math.round(settle * 100) / 100,
        paintMs: Math.round((performance.now() - batchStarted) * 100) / 100,
        ttfpMs: Math.round(ttfp * 100) / 100,
        settleMs: Math.round(settle * 100) / 100,
        progressive: visibleEntries.length > 40,
        glyphs: visibleEntries.length,
        at: Date.now()
      });
    };

    frame = requestAnimationFrame(step);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [
    entries,
    detachedIds,
    paperTemplate,
    spacing,
    marginX,
    brushParams,
    inkColor,
    showZones,
    overrides,
    variants,
    strikes,
    lasso,
    selectionBox,
    layout,
    realGlyphBank,
    gridWarpField,
    hvWidthRatio,
    edgeCrispness,
    strokeStyleProfile,
    writerPresetId,
    compareMode,
    compareRatio,
    onRenderStats,
    renderTick,
    revealIndex,
    revealFraction
  ]);

  const toPoint = useCallback((event) => {
    const canvas = localRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: clamp(((event.clientX - rect.left) / Math.max(1, rect.width)) * W, 0, W),
      y: clamp(((event.clientY - rect.top) / Math.max(1, rect.height)) * H, 0, H)
    };
  }, []);

  const hitEntry = useCallback(
    (point) => {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i];
        const corners = getGlyphCorners(
          entry,
          detachedIds.has(entry.id) ? {} : overrides?.[entry.id] || {}
        );
        if (pointInPolygon(point, corners)) return entry;
      }
      return null;
    },
    [entries, overrides, detachedIds]
  );

  const startTransform = (event, point, dragMode) => {
    const canvas = localRef.current;
    if (!canvas) return false;
    if (onBeforeChange) onBeforeChange();
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch (error) {
      // 合成事件忽略
    }
    dragRef.current = {
      mode: dragMode,
      start: point,
      center: selectionBox?.center || point,
      startAngle: Math.atan2(point.y - (selectionBox?.center?.y ?? point.y), point.x - (selectionBox?.center?.x ?? point.x)),
      startDistance: Math.max(1, Math.hypot(point.x - (selectionBox?.center?.x ?? point.x), point.y - (selectionBox?.center?.y ?? point.y))),
      delta: { dx: 0, dy: 0 },
      states: selectedEntries.map((entry) => ({
        id: entry.id,
        floating: detachedIds.has(entry.id),
        override: { ...(overrides?.[entry.id] || {}) },
        item: { ...entry }
      }))
    };
    return true;
  };

  const handlePointerDown = (event) => {
    const point = toPoint(event);
    setMenu(null);

    if (event.button === 2) {
      event.preventDefault();
      pendingRightRef.current = { start: point, at: Date.now(), moved: false };
      try {
        localRef.current?.setPointerCapture(event.pointerId);
      } catch (error) {
        // 忽略
      }
      return;
    }

    if (event.button !== 0) return;
    event.preventDefault();

    if (inspectMode) {
      const hit = hitEntry(point);
      if (hit) onGlyphInspect?.(hit);
      return;
    }

    if (mode === 'leaf' || event.altKey) {
      try {
        localRef.current?.setPointerCapture(event.pointerId);
      } catch (error) {
        // 忽略
      }
      dragRef.current = { mode: 'lasso' };
      applyLasso({ points: [point], direction: 'clockwise', settled: false });
      return;
    }

    if (selectionBox) {
      if (
        Math.hypot(point.x - selectionBox.rotate.x, point.y - selectionBox.rotate.y) <= HANDLE_HIT &&
        startTransform(event, point, 'rotate')
      ) {
        return;
      }
      if (
        Math.abs(point.x - selectionBox.scale.x) <= HANDLE_HIT &&
        Math.abs(point.y - selectionBox.scale.y) <= HANDLE_HIT &&
        startTransform(event, point, 'scale')
      ) {
        return;
      }
      const inside =
        point.x >= selectionBox.x &&
        point.x <= selectionBox.x + selectionBox.width &&
        point.y >= selectionBox.y &&
        point.y <= selectionBox.y + selectionBox.height;
      if (inside && startTransform(event, point, 'move')) return;
    }

    const hit = hitEntry(point);
    if (hit) {
      if (hit.sourceIndex !== undefined && onTextSelect) onTextSelect(hit.sourceIndex, hit);
      onSelect([]);
      applyLasso(null);
      return;
    }
    onSelect([]);
    applyLasso(null);
  };

  const handlePointerMove = (event) => {
    const point = toPoint(event);
    const drag = dragRef.current;

    if (drag?.mode === 'lasso') {
      const previous = lassoRef.current;
      if (!previous) return;
      const last = previous.points[previous.points.length - 1];
      if (Math.hypot(point.x - last.x, point.y - last.y) < 2) return;
      const points = [...previous.points, point];
      applyLasso({
        ...previous,
        points,
        direction: points.length >= 3 ? polygonDirection(points) : previous.direction
      });
      return;
    }

    if (pendingRightRef.current && !drag) {
      const pending = pendingRightRef.current;
      if (Math.hypot(point.x - pending.start.x, point.y - pending.start.y) > 6) {
        pending.moved = true;
        try {
          localRef.current?.setPointerCapture(event.pointerId);
        } catch (error) {
          // 忽略
        }
        dragRef.current = { mode: 'lasso' };
        applyLasso({ points: [pending.start, point], direction: 'clockwise', settled: false });
      }
      return;
    }

    if (!drag || drag.mode === 'lasso' || !drag.states) return;

    if (drag.mode === 'move') {
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      drag.delta = { dx, dy };
      onApplyTransforms(
        drag.states.map((state) =>
          state.floating
            ? {
                id: state.id,
                floatingPatch: { x: state.item.x + dx, y: state.item.y + dy }
              }
            : {
                id: state.id,
                override: {
                  ...state.override,
                  dx: (Number(state.override.dx) || 0) + dx,
                  dy: (Number(state.override.dy) || 0) + dy
                }
              }
        )
      );
      return;
    }

    if (drag.mode === 'rotate') {
      const angle = Math.atan2(point.y - drag.center.y, point.x - drag.center.x);
      const delta = ((angle - drag.startAngle) * 180) / Math.PI;
      showReadout(event, `${delta >= 0 ? '+' : ''}${Math.round(delta)}°`);
      onApplyTransforms(
        drag.states.map((state) =>
          state.floating
            ? {
                id: state.id,
                floatingPatch: { rotation: state.item.rotation + delta }
              }
            : {
                id: state.id,
                override: {
                  ...state.override,
                  angle: (Number(state.override.angle) || 0) + delta
                }
              }
        )
      );
      return;
    }

    const distance = Math.max(1, Math.hypot(point.x - drag.center.x, point.y - drag.center.y));
    const factor = clamp(distance / drag.startDistance, 0.4, 2.6);
    showReadout(event, `${Math.round(factor * 100)}%`);
    onApplyTransforms(
      drag.states.map((state) =>
        state.floating
          ? {
              id: state.id,
              floatingPatch: {
                width: Math.max(8, state.item.width * factor),
                height: Math.max(8, state.item.height * factor)
              }
            }
          : {
              id: state.id,
              override: {
                ...state.override,
                scaleX: Math.max(0.3, (Number(state.override.scaleX) || 1) * factor),
                scaleY: Math.max(0.3, (Number(state.override.scaleY) || 1) * factor)
              }
            }
      )
    );
  };

  const handlePointerUp = (event) => {
    const drag = dragRef.current;
    const pending = pendingRightRef.current;
    pendingRightRef.current = null;
    dragRef.current = null;
    if (drag && drag.mode !== 'lasso') hideReadout();
    try {
      if (localRef.current?.hasPointerCapture(event.pointerId)) {
        localRef.current.releasePointerCapture(event.pointerId);
      }
    } catch (error) {
      // 忽略
    }

    if (drag?.mode === 'lasso') {
      const previous = lassoRef.current;
      if (!previous || previous.points.length < 3) {
        applyLasso(null);
        return;
      }
      const safeLasso = sanitizeLassoPoints(previous.points, { width: 1200, height: 848 });
      if (!safeLasso.ok) {
        applyLasso(null);
        return;
      }
      const area = Math.abs(polygonSignedArea(safeLasso.points));
      if (area < 180) {
        applyLasso(null);
        return;
      }
      const direction = polygonDirection(safeLasso.points);
      const lassoEntries = entries.map((entry) => {
        if (detachedIds.has(entry.id)) return entry;
        const override = overrides?.[entry.id];
        if (!override) return entry;
        return {
          ...entry,
          x: entry.x + (Number(override.dx) || 0),
          y: entry.y + (Number(override.dy) || 0),
          width: entry.width * (Number(override.scaleX) || 1),
          height: entry.height * (Number(override.scaleY) || 1),
          rotation: entry.rotation + (Number(override.angle) || 0)
        };
      });
      const ids = lassoSelectGlyphs(safeLasso.points, lassoEntries, direction);
      onSelect(ids);
      if (onLassoDirection) onLassoDirection(direction);
      applyLasso({ ...previous, points: safeLasso.points, settled: true, direction });
      return;
    }

    if (drag?.mode === 'move') {
      const baseIds = drag.states.filter((state) => !state.floating).map((state) => state.id);
      if (
        baseIds.length &&
        (Math.abs(drag.delta.dx) > DETACH_DX || Math.abs(drag.delta.dy) > DETACH_DY)
      ) {
        onDetach(baseIds);
      }
      return;
    }

    if (pending && !pending.moved) {
      const point = toPoint(event);
      const hit = hitEntry(point);
      if (hit) onSelect([hit.id]);
      setMenu({
        x: event.clientX,
        y: event.clientY,
        id: hit?.id || null,
        floating: hit ? detachedIds.has(hit.id) : false
      });
    }
  };

  const handleContextMenu = (event) => event.preventDefault();

  const runMenuAction = (action) => {
    if (menu?.id) onContextAction(action, menu.id, entries.find((entry) => entry.id === menu.id));
    setMenu(null);
  };

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <canvas
        ref={setCanvas}
        width={W}
        height={H}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onContextMenu={handleContextMenu}
        aria-label="写清风创作画布"
        className="block max-h-full max-w-full touch-none rounded-[3px] bg-paper shadow-[0_12px_32px_rgba(31,29,26,0.08),0_2px_6px_rgba(31,29,26,0.04)]"
        style={{ width: 'auto', height: 'auto', cursor: mode === 'leaf' ? 'crosshair' : 'text' }}
      />

      {menu ? (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenu(null)} aria-hidden="true" />
          <div
            ref={menuRef}
            className="glass-panel fixed z-50 w-[176px] overflow-hidden rounded-[12px] p-1"
            style={{
              left: Math.min(menu.x, window.innerWidth - 190),
              top: Math.min(menu.y, window.innerHeight - 190)
            }}
          >
            {MOUSE_MENU.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={!menu.id}
                onClick={() => runMenuAction(item.id)}
                className="focus-ring block w-full rounded-[8px] px-2.5 py-1.5 text-left text-[11px] text-ink-soft transition-colors hover:bg-white/70 hover:text-ink disabled:opacity-40"
              >
                {item.id === 'detach' && menu.floating ? '还原浮动层' : item.label}
              </button>
            ))}
          </div>
        </>
      ) : null}
      {readout ? (
        <div
          className="pointer-events-none fixed z-50 rounded-full border border-[rgba(31,29,26,0.08)] bg-white/75 px-2 py-0.5 font-mono text-[10px] text-ink shadow-[0_6px_18px_rgba(31,29,26,0.10)] backdrop-blur-sm transition-opacity duration-200"
          style={{
            left: Math.min(readout.x + 14, window.innerWidth - 70),
            top: Math.max(8, readout.y - 26),
            opacity: readoutVisible ? 1 : 0
          }}
        >
          {readout.text}
        </div>
      ) : null}
    </div>
  );
}
