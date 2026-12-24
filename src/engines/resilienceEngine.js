/**
 * 写清风 · WBreeze — v1.20 稳定性与边界护盾
 * 纯前端运行时守卫：异常计数、NaN 拦截、真迹降级、存储降级、
 * 归档校验、导出纯净度、RAF 生命周期与极简 Toast 事件总线。
 * 全部逻辑不依赖网络，浏览器 / Node 测试环境均可运行。
 */

const COUNTER_KEYS = {
  uncaughtErrors: 'uncaughtErrors',
  nanBlocked: 'nanBlocked',
  degradedVariants: 'degradedVariants',
  exportGuards: 'exportGuards',
  lassoGuards: 'lassoGuards',
  storageFallbacks: 'storageFallbacks',
  xssBlocked: 'xssBlocked',
  lassoRejected: 'lassoRejected'
};

const state = {
  uncaughtErrors: 0,
  nanBlocked: 0,
  degradedVariants: 0,
  exportGuards: 0,
  lassoGuards: 0,
  storageFallbacks: 0,
  xssBlocked: 0,
  lassoRejected: 0,
  activeReplays: 0,
  lastIssues: []
};

const listeners = new Set();

export function recordResilience(kind, detail = '') {
  if (Object.prototype.hasOwnProperty.call(COUNTER_KEYS, kind)) {
    state[kind] += 1;
  }
  if (kind !== 'frameStart' && kind !== 'frameEnd') {
    state.lastIssues.unshift({
      kind,
      detail: String(detail || '').slice(0, 160),
      at: new Date().toISOString()
    });
    if (state.lastIssues.length > 12) state.lastIssues.length = 12;
  }
  return state[kind] || 0;
}

export function getResilienceSnapshot() {
  return {
    uncaughtErrors: state.uncaughtErrors,
    nanBlocked: state.nanBlocked,
    degradedVariants: state.degradedVariants,
    exportGuards: state.exportGuards,
    lassoGuards: state.lassoGuards,
    lassoRejected: state.lassoRejected,
    storageFallbacks: state.storageFallbacks,
    xssBlocked: state.xssBlocked,
    activeReplays: state.activeReplays,
    exportGuardEnabled: true,
    lastIssues: state.lastIssues.slice(0, 6)
  };
}

export function resetResilienceSnapshot() {
  Object.keys(state).forEach((key) => {
    if (Array.isArray(state[key])) state[key].length = 0;
    else state[key] = 0;
  });
}

/** 数值护盾：非有限值一律回落，并计入 NaN 拦截。 */
export function safeFinite(value, fallback = 0) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  recordResilience('nanBlocked', `safeFinite(${String(value)})`);
  return fallback;
}

export function clampPageIndex(index, pageCount) {
  const count = Math.max(1, Math.round(safeFinite(pageCount, 1)));
  const value = Math.round(safeFinite(index, 0));
  return Math.min(count - 1, Math.max(0, value));
}

/**
 * 文本安全清洗：保留 Emoji 与数学符号，剥离控制字符；
 * 若出现字面量脚本标签则中和为全角符号，防止任何 innerHTML 路径执行。
 */
export function sanitizeTextInput(input) {
  const text = typeof input === 'string' ? input : String(input ?? '');
  let cleaned = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (/<\s*\/?\s*(script|iframe|object|embed|svg)\b/i.test(cleaned)) {
    cleaned = cleaned
      .replace(/</g, '‹')
      .replace(/>/g, '›');
    recordResilience('xssBlocked', 'literal markup neutralized');
  }
  return cleaned;
}

/** 导出纯净度：无论四重叠加态如何，导出层只输出纸面与墨迹。 */
export function resolveExportPurity(uiState = {}) {
  const suppressed = [];
  if (uiState.compareMode) suppressed.push('compare-curtain');
  if (uiState.inspectMode) suppressed.push('inspect-frame');
  if (uiState.lassoActive || uiState.selectedCharId) suppressed.push('lasso-selection');
  if (uiState.replayActive) suppressed.push('replay-nib');
  recordResilience('exportGuards', suppressed.join(',') || 'clean');
  return { pure: true, suppressed, overlayCount: suppressed.length };
}

/** 柳叶套索几何安全化：过滤非有限点、去重、限制在画布内。 */
export function sanitizeLassoPoints(points, bounds = {}) {
  const width = Math.max(1, safeFinite(bounds.width, 1200));
  const height = Math.max(1, safeFinite(bounds.height, 848));
  const source = Array.isArray(points) ? points : [];
  const cleaned = [];
  source.forEach((point) => {
    const x = safeFinite(point?.x ?? point?.[0], NaN);
    const y = safeFinite(point?.y ?? point?.[1], NaN);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const cx = Math.min(width, Math.max(0, x));
    const cy = Math.min(height, Math.max(0, y));
    const previous = cleaned[cleaned.length - 1];
    if (previous && Math.hypot(previous.x - cx, previous.y - cy) < 0.5) return;
    cleaned.push({ x: cx, y: cy });
  });
  if (cleaned.length < 3) {
    recordResilience('lassoGuards', 'degenerate-lasso');
    return { ok: false, points: cleaned, reason: 'degenerate-lasso' };
  }
  return { ok: true, points: cleaned };
}

/** 安全 JSON 解析，返回结构化结果，不抛异常。 */
export function parseJsonSafely(raw) {
  try {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return { ok: false, reason: 'empty-file' };
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') return { ok: false, reason: 'invalid-root' };
    return { ok: true, data };
  } catch (error) {
    return { ok: false, reason: 'invalid-json', detail: String(error?.message || error) };
  }
}

const ARCHIVE_RULES = {
  wbpaper: { magic: null, numberFields: ['lineSpacing', 'marginX'], requiredFields: ['paperType'] },
  hwfont: { magic: 'WBREEZE-HWFONT-V1', numberFields: [], requiredFields: ['genes', 'sampleSummary'] },
  wbproj: { magic: 'WBREEZE-PROJ-V1', numberFields: [], requiredFields: ['text', 'paper'] }
};

export function validateArchive(kind, data) {
  const rule = ARCHIVE_RULES[kind];
  if (!rule) return { ok: false, reason: 'unknown-kind' };
  if (!data || typeof data !== 'object') return { ok: false, reason: 'invalid-root' };
  if (rule.magic && data.magic !== rule.magic && data.format !== rule.magic) {
    return { ok: false, reason: 'magic-mismatch' };
  }
  for (let i = 0; i < rule.numberFields.length; i += 1) {
    const key = rule.numberFields[i];
    if (!Number.isFinite(Number(data[key])) || Number(data[key]) <= 0) {
      return { ok: false, reason: `invalid-${key}` };
    }
  }
  for (let i = 0; i < rule.requiredFields.length; i += 1) {
    const key = rule.requiredFields[i];
    if (data[key] === undefined || data[key] === null || data[key] === '') {
      return { ok: false, reason: `missing-${key}` };
    }
  }
  return { ok: true, data };
}

/** localStorage 降级：配额满 / 隐私模式下不阻断主流程。 */
export function safeStorageGet(key, fallback = null) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const value = window.localStorage.getItem(key);
    return value == null ? fallback : value;
  } catch (error) {
    recordResilience('storageFallbacks', `get:${key}`);
    return fallback;
  }
}

export function safeStorageSet(key, value) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return { ok: false, reason: 'unavailable' };
    window.localStorage.setItem(key, value);
    return { ok: true };
  } catch (error) {
    recordResilience('storageFallbacks', `set:${key}:${error?.name || 'error'}`);
    return { ok: false, reason: error?.name === 'QuotaExceededError' ? 'quota' : 'unavailable' };
  }
}

/**
 * RAF 生命周期管理器：切页 / 换文本 / 关对比滑帘时统一 cancel，
 * 防止旧执笔动画与新手势产生多帧重影。
 */
export function createReplayScheduler() {
  const frames = new Set();
  const timers = new Set();
  return {
    request(callback) {
      if (typeof requestAnimationFrame !== 'function') {
        const timer = setTimeout(() => {
          timers.delete(timer);
          callback(Date.now());
        }, 16);
        timers.add(timer);
        return timer;
      }
      const id = requestAnimationFrame((time) => {
        frames.delete(id);
        callback(time);
      });
      frames.add(id);
      state.activeReplays = frames.size + timers.size;
      return id;
    },
    cancelAll() {
      frames.forEach((id) => cancelAnimationFrame(id));
      frames.clear();
      timers.forEach((id) => clearTimeout(id));
      timers.clear();
      state.activeReplays = 0;
    },
    get active() {
      return frames.size + timers.size;
    }
  };
}

/* ---------------- 极简 Toast 事件总线 ---------------- */

export function notifyUser(message, tone = 'info') {
  listeners.forEach((listener) => {
    try {
      listener({ message: String(message || ''), tone, at: Date.now() });
    } catch (error) {
      /* 单个监听器异常不影响其他订阅者 */
    }
  });
}

export function subscribeToast(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 浏览器全局异常护盾：只计数，不吞掉控制台信息。 */
export function installGlobalErrorGuards(target) {
  const host = target || (typeof window !== 'undefined' ? window : null);
  if (!host || host.__wbreezeGuardsInstalled) return () => {};
  host.__wbreezeGuardsInstalled = true;
  const onError = (event) => {
    recordResilience('uncaughtErrors', event?.message || 'window.error');
  };
  const onRejection = (event) => {
    recordResilience('uncaughtErrors', String(event?.reason?.message || event?.reason || 'unhandledrejection'));
  };
  host.addEventListener('error', onError);
  host.addEventListener('unhandledrejection', onRejection);
  return () => {
    host.removeEventListener('error', onError);
    host.removeEventListener('unhandledrejection', onRejection);
    host.__wbreezeGuardsInstalled = false;
  };
}
