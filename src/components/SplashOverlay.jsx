import { useCallback, useEffect, useRef, useState } from 'react';

const GRID = 24;
const GATHER_DURATION = 0.74;
const AUTO_EXIT_MS = 3500;

const easeOutQuart = (value) => 1 - Math.pow(1 - value, 4);
const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

/** 默认暖色海天山峦：绘制到离屏方形画布，作为瓷砖取样源 */
function paintLandscape(ctx, size, dpr) {
  ctx.save();
  ctx.scale(dpr, dpr);
  const s = size;

  const sky = ctx.createLinearGradient(0, 0, 0, s * 0.74);
  sky.addColorStop(0, '#FBF2DE');
  sky.addColorStop(0.5, '#F7DEBD');
  sky.addColorStop(1, '#EDC094');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, s, s);

  const glow = ctx.createRadialGradient(s * 0.66, s * 0.3, s * 0.01, s * 0.66, s * 0.3, s * 0.24);
  glow.addColorStop(0, 'rgba(255,248,226,0.98)');
  glow.addColorStop(0.42, 'rgba(250,226,178,0.55)');
  glow.addColorStop(1, 'rgba(250,226,178,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, s, s);

  ctx.beginPath();
  ctx.arc(s * 0.66, s * 0.3, s * 0.055, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,246,224,0.92)';
  ctx.fill();

  // 远山
  ctx.beginPath();
  ctx.moveTo(0, s * 0.6);
  ctx.bezierCurveTo(s * 0.14, s * 0.49, s * 0.27, s * 0.55, s * 0.4, s * 0.47);
  ctx.bezierCurveTo(s * 0.52, s * 0.4, s * 0.62, s * 0.53, s * 0.75, s * 0.49);
  ctx.bezierCurveTo(s * 0.86, s * 0.46, s * 0.94, s * 0.53, s, s * 0.57);
  ctx.lineTo(s, s * 0.78);
  ctx.lineTo(0, s * 0.78);
  ctx.closePath();
  ctx.fillStyle = 'rgba(199,142,107,0.72)';
  ctx.fill();

  // 中山
  ctx.beginPath();
  ctx.moveTo(0, s * 0.68);
  ctx.bezierCurveTo(s * 0.12, s * 0.57, s * 0.22, s * 0.65, s * 0.34, s * 0.585);
  ctx.bezierCurveTo(s * 0.46, s * 0.52, s * 0.56, s * 0.63, s * 0.67, s * 0.66);
  ctx.bezierCurveTo(s * 0.79, s * 0.69, s * 0.9, s * 0.62, s, s * 0.66);
  ctx.lineTo(s, s * 0.8);
  ctx.lineTo(0, s * 0.8);
  ctx.closePath();
  ctx.fillStyle = 'rgba(168,107,74,0.9)';
  ctx.fill();

  // 海面
  const sea = ctx.createLinearGradient(0, s * 0.74, 0, s);
  sea.addColorStop(0, '#E6C59E');
  sea.addColorStop(0.45, '#D3A87A');
  sea.addColorStop(1, '#C08E62');
  ctx.fillStyle = sea;
  ctx.fillRect(0, s * 0.74, s, s * 0.26);

  // 倒影光带
  for (let i = 0; i < 13; i += 1) {
    const y = s * 0.765 + i * s * 0.017;
    const half = s * (0.15 - i * 0.009);
    ctx.beginPath();
    ctx.moveTo(s * 0.66 - half, y);
    ctx.lineTo(s * 0.66 + half, y);
    ctx.strokeStyle = `rgba(255,247,228,${Math.max(0.04, 0.32 - i * 0.022)})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 近岸
  ctx.beginPath();
  ctx.moveTo(0, s * 0.86);
  ctx.bezierCurveTo(s * 0.1, s * 0.79, s * 0.2, s * 0.855, s * 0.3, s * 0.9);
  ctx.bezierCurveTo(s * 0.36, s * 0.93, s * 0.4, s, s * 0.34, s);
  ctx.lineTo(0, s);
  ctx.closePath();
  ctx.fillStyle = 'rgba(140,91,60,0.92)';
  ctx.fill();

  // 飞鸟
  ctx.strokeStyle = 'rgba(92,70,52,0.34)';
  ctx.lineWidth = 1;
  [
    [0.3, 0.28, 0.03],
    [0.37, 0.235, 0.022],
    [0.44, 0.3, 0.024]
  ].forEach(([bx, by, br]) => {
    ctx.beginPath();
    ctx.moveTo(s * bx - s * br, s * by);
    ctx.quadraticCurveTo(s * bx - s * br * 0.4, s * by - s * br * 0.5, s * bx, s * by);
    ctx.quadraticCurveTo(s * bx + s * br * 0.4, s * by - s * br * 0.5, s * bx + s * br, s * by);
    ctx.stroke();
  });

  // 暖色调色
  const grade = ctx.createLinearGradient(0, 0, s, s);
  grade.addColorStop(0, 'rgba(255,238,206,0.16)');
  grade.addColorStop(0.55, 'rgba(255,244,222,0.05)');
  grade.addColorStop(1, 'rgba(184,118,84,0.1)');
  ctx.fillStyle = grade;
  ctx.fillRect(0, 0, s, s);

  ctx.restore();
}

/**
 * 马赛克瓷砖聚拢 + 朱红「风」印开屏动画
 * 支持上传本地照片即时切分为 24×24 瓷砖并重播。
 */
export default function SplashOverlay({ onClose, onLeaving }) {
  const canvasRef = useRef(null);
  const fileRef = useRef(null);
  const rafRef = useRef(0);
  const closeTimerRef = useRef(0);
  const leavingRef = useRef(false);
  const imageUrlRef = useRef(null);

  const [customImage, setCustomImage] = useState(null);
  const [replayKey, setReplayKey] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight
  }));

  const handleClose = useCallback(() => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    if (onLeaving) onLeaving();
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => onClose(), 600);
  }, [onClose, onLeaving]);

  /* 自动淡出：3.5s；重播会重置计时 */
  useEffect(() => {
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(handleClose, AUTO_EXIT_MS);
    return () => window.clearTimeout(closeTimerRef.current);
  }, [replayKey, handleClose]);

  /* Esc 跳过 */
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  /* 视口变化 */
  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setViewport({ w: window.innerWidth, h: window.innerHeight });
      });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      cancelAnimationFrame(frame);
    };
  }, []);

  /* 卸载清理 */
  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      window.clearTimeout(closeTimerRef.current);
      if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current);
    },
    []
  );

  /* 瓷砖绘制与聚拢时间轴 */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { w: W, h: H } = viewport;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const side = Math.max(240, Math.min(W * 0.42, H * 0.6));
    const centerX = W * 0.715;
    const centerY = H * 0.47;
    const left = centerX - side / 2;
    const top = centerY - side / 2;
    const tileSize = side / GRID;

    const source = document.createElement('canvas');
    source.width = Math.floor(side * dpr);
    source.height = Math.floor(side * dpr);
    const sourceCtx = source.getContext('2d');
    if (!sourceCtx) return undefined;

    if (customImage) {
      const iw = customImage.naturalWidth || customImage.width;
      const ih = customImage.naturalHeight || customImage.height;
      const cover = Math.max(source.width / iw, source.height / ih);
      const dw = iw * cover;
      const dh = ih * cover;
      sourceCtx.drawImage(customImage, (source.width - dw) / 2, (source.height - dh) / 2, dw, dh);
    } else {
      paintLandscape(sourceCtx, side, dpr);
    }

    const tiles = [];
    for (let row = 0; row < GRID; row += 1) {
      for (let col = 0; col < GRID; col += 1) {
        const tx = left + col * tileSize;
        const ty = top + row * tileSize;
        const angle = Math.random() * Math.PI * 2;
        const distance = side * (0.38 + Math.random() * 0.72);
        tiles.push({
          tx,
          ty,
          sx: tx + Math.cos(angle) * distance,
          sy: ty + Math.sin(angle) * distance,
          rot: (Math.random() - 0.5) * 1.4,
          delay: ((row + col) / (GRID * 2)) * 0.3 + Math.random() * 0.1,
          lift: 0.62 + Math.random() * 0.2,
          row,
          col
        });
      }
    }

    const specks = [];
    for (let i = 0; i < 26; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const radius = side * 0.56 + Math.random() * side * 0.3;
      specks.push({
        x: Math.min(W - 14, Math.max(14, centerX + Math.cos(angle) * radius)),
        y: Math.min(H - 14, Math.max(14, centerY + Math.sin(angle) * radius * 0.8)),
        size: 6 + Math.random() * 10,
        phase: Math.random() * Math.PI * 2,
        rot: (Math.random() - 0.5) * 0.8,
        alpha: 0.26 + Math.random() * 0.24,
        row: Math.floor(Math.random() * GRID),
        col: Math.floor(Math.random() * GRID)
      });
    }

    const sourceTile = source.width / GRID;
    const startedAt = performance.now();

    const draw = (now) => {
      const elapsed = (now - startedAt) / 1000;
      ctx.clearRect(0, 0, W, H);

      const halo = ctx.createRadialGradient(centerX, centerY, side * 0.2, centerX, centerY, side * 0.8);
      halo.addColorStop(0, 'rgba(255,250,238,0.55)');
      halo.addColorStop(1, 'rgba(255,250,238,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(centerX - side * 0.8, centerY - side * 0.8, side * 1.6, side * 1.6);

      // 外圈呼吸感散落小块
      specks.forEach((speck) => {
        const bob = Math.sin(elapsed * 0.9 + speck.phase) * 3.5;
        const appear = clamp01((elapsed - 0.08) / 0.6);
        if (appear <= 0) return;
        ctx.save();
        ctx.globalAlpha = speck.alpha * appear;
        ctx.translate(speck.x, speck.y + bob);
        ctx.rotate(speck.rot);
        ctx.drawImage(
          source,
          speck.col * sourceTile,
          speck.row * sourceTile,
          sourceTile,
          sourceTile,
          -speck.size / 2,
          -speck.size / 2,
          speck.size,
          speck.size
        );
        ctx.restore();
      });

      // 主画面瓷砖聚拢
      tiles.forEach((tileItem) => {
        const progress = clamp01((elapsed - tileItem.delay) / GATHER_DURATION);
        if (progress <= 0) return;
        const eased = easeOutQuart(progress);
        const x = tileItem.sx + (tileItem.tx - tileItem.sx) * eased;
        const y = tileItem.sy + (tileItem.ty - tileItem.sy) * eased;
        const scale = tileItem.lift + (1 - tileItem.lift) * eased;
        const body = tileSize * scale;
        const alpha = clamp01(progress * 2.4);

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(x + tileSize / 2, y + tileSize / 2);
        ctx.rotate(tileItem.rot * (1 - eased));
        ctx.shadowColor = 'rgba(58,44,30,0.18)';
        ctx.shadowBlur = 5;
        ctx.shadowOffsetY = 2.5;
        ctx.drawImage(
          source,
          tileItem.col * sourceTile,
          tileItem.row * sourceTile,
          sourceTile,
          sourceTile,
          -body / 2,
          -body / 2,
          body - 1,
          body - 1
        );
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.strokeStyle = 'rgba(255,255,255,0.32)';
        ctx.lineWidth = 0.7;
        ctx.strokeRect(-body / 2 + 0.4, -body / 2 + 0.4, body - 1.8, body - 1.8);
        ctx.restore();
      });

      rafRef.current = requestAnimationFrame(draw);
    };

    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [replayKey, customImage, viewport]);

  const handlePickImage = () => fileRef.current?.click();

  const handleFileChange = (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file || !file.type.startsWith('image/')) return;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current);
      imageUrlRef.current = url;
      setCustomImage(image);
      setReplayKey((key) => key + 1);
      window.setTimeout(() => {
        if (imageUrlRef.current === url) {
          URL.revokeObjectURL(url);
          imageUrlRef.current = null;
        }
      }, 60000);
    };
    image.onerror = () => URL.revokeObjectURL(url);
    image.src = url;
    event.target.value = '';
  };

  const handleReplay = () => {
    setReplayKey((key) => key + 1);
  };

  return (
    <div
      className={`paper-grain fixed inset-0 z-[60] overflow-hidden bg-[#F4F1EA] transition-opacity duration-500 ${
        leaving ? 'splash-leaving' : 'opacity-100'
      }`}
    >
      <canvas ref={canvasRef} className="absolute inset-0" aria-hidden="true" />
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(120% 90% at 50% -10%, rgba(255,255,255,0.34), rgba(247,245,238,0) 55%)'
        }}
      />

      <div key={replayKey} className="relative z-10 flex h-full flex-col">
        <div className="flex flex-1 items-center">
          <div className="w-full pl-[5.5%] pr-4">
            <div className="max-w-[46%]">
              <p className="eyebrow mb-3.5">写清风 · WBREEZE</p>
              <h1 className="splash-title font-display text-[clamp(40px,4.8vw,68px)] leading-[1.15] tracking-[0.05em] text-ink">
                落笔，见自己。
              </h1>
              <p className="splash-subtitle mt-5 text-[10.5px] font-medium tracking-[0.32em] text-ink-soft sm:text-[11.5px]">
                EVERY STROKE, TRULY YOURS · W B R E E Z E
              </p>
              <div className="splash-seal mt-6 inline-flex h-[52px] w-[52px] items-center justify-center rounded-[7px] bg-seal shadow-[inset_0_0_0_1px_rgba(255,246,235,0.4),0_8px_18px_rgba(122,42,34,0.3)]">
                <span className="font-display text-[28px] leading-none text-[#FDF3EA]">风</span>
              </div>
            </div>
          </div>
        </div>

        <div className="splash-actions absolute inset-x-0 bottom-7 flex items-center justify-end gap-5 px-8 text-[12px] tracking-[0.12em] text-ink-soft">
          <button
            type="button"
            onClick={handlePickImage}
            className="focus-ring rounded-sm transition-colors hover:text-ink"
          >
            换图
          </button>
          <span className="h-3 w-px bg-[rgba(31,29,26,0.12)]" />
          <button
            type="button"
            onClick={handleReplay}
            className="focus-ring rounded-sm transition-colors hover:text-ink"
          >
            重播
          </button>
          <span className="h-3 w-px bg-[rgba(31,29,26,0.12)]" />
          <button
            type="button"
            onClick={handleClose}
            className="focus-ring rounded-sm font-medium text-ink transition-colors hover:text-ink-soft"
          >
            进入 →
          </button>
          <span className="ml-1 font-mono text-[9px] tracking-[0.2em] text-ink-soft/60">v3.9</span>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />
    </div>
  );
}
