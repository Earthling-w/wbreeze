/**
 * 写清风 · WBreeze — 20 步变换历史栈
 * 纯函数、不可变快照，供 S4 撤销 / 重做使用。
 */

export const HISTORY_LIMIT = 20;

export function createHistory(limit = HISTORY_LIMIT) {
  return { past: [], future: [], limit: Math.max(1, Number(limit) || HISTORY_LIMIT) };
}

export function pushHistory(history, snapshot, limit = history?.limit || HISTORY_LIMIT) {
  const safeLimit = Math.max(1, Number(limit) || HISTORY_LIMIT);
  const past = [...(history?.past || []), snapshot];
  while (past.length > safeLimit) past.shift();
  return { past, future: [], limit: safeLimit };
}

export function undoHistory(history, currentSnapshot) {
  const past = history?.past || [];
  if (!past.length) return { history, state: null };
  const previous = past[past.length - 1];
  const future = [currentSnapshot, ...(history?.future || [])];
  const safeLimit = history?.limit || HISTORY_LIMIT;
  return {
    history: {
      past: past.slice(0, -1),
      future: future.slice(0, safeLimit),
      limit: safeLimit
    },
    state: previous
  };
}

export function redoHistory(history, currentSnapshot) {
  const future = history?.future || [];
  if (!future.length) return { history, state: null };
  const next = future[0];
  const past = [...(history?.past || []), currentSnapshot];
  const safeLimit = history?.limit || HISTORY_LIMIT;
  while (past.length > safeLimit) past.shift();
  return {
    history: { past, future: future.slice(1), limit: safeLimit },
    state: next
  };
}

export const canUndo = (history) => Boolean(history?.past?.length);
export const canRedo = (history) => Boolean(history?.future?.length);
