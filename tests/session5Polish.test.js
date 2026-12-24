import { describe, expect, it } from 'vitest';
import {
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory
} from '../src/engines/historyEngine.js';
import { SCENARIOS, validateScenario } from '../src/data/scenarios.js';
import {
  applyPhotoFinishPixels,
  buildWatermarkPayload,
  embedWatermark,
  extractWatermark
} from '../src/engines/watermarkEngine.js';

describe('S5 变换历史栈', () => {
  it('push / undo / redo 正确回放快照', () => {
    let history = createHistory(20);
    history = pushHistory(history, { value: 1 });
    history = pushHistory(history, { value: 2 });

    const undone = undoHistory(history, { value: 3 });
    expect(undone.state).toEqual({ value: 2 });
    expect(undone.history.past).toHaveLength(1);
    expect(undone.history.future[0]).toEqual({ value: 3 });

    const redone = redoHistory(undone.history, { value: 3 });
    expect(redone.state).toEqual({ value: 3 });
  });

  it('20 步上限边界只保留最近 20 个快照', () => {
    let history = createHistory(20);
    for (let index = 1; index <= 25; index += 1) {
      history = pushHistory(history, { value: index });
    }
    expect(history.past).toHaveLength(20);
    expect(history.past[0]).toEqual({ value: 6 });
    expect(history.past[19]).toEqual({ value: 25 });

    let cursor = history;
    let last = null;
    for (let step = 0; step < 20; step += 1) {
      const result = undoHistory(cursor, last || { value: 26 });
      cursor = result.history;
      last = result.state;
    }
    expect(last).toEqual({ value: 6 });
    expect(cursor.past).toHaveLength(0);
    expect(undoHistory(cursor, { value: 6 }).state).toBeNull();
  });
});

describe('S5 三大场景预设', () => {
  it('场景数据结构完整且纸型 / 参数联动合法', () => {
    expect(SCENARIOS).toHaveLength(3);
    const ids = SCENARIOS.map((scenario) => scenario.id);
    expect(ids).toEqual(['family', 'access', 'science']);
    SCENARIOS.forEach((scenario) => {
      expect(validateScenario(scenario)).toBe(true);
      expect(scenario.text.length).toBeGreaterThan(30);
      expect(['blank', 'lined', 'report']).toContain(scenario.paper.type);
      expect(scenario.inertia).toBeGreaterThanOrEqual(0);
      expect(scenario.inertia).toBeLessThanOrEqual(1);
    });

    const family = SCENARIOS.find((item) => item.id === 'family');
    const access = SCENARIOS.find((item) => item.id === 'access');
    const science = SCENARIOS.find((item) => item.id === 'science');
    expect(family.brush.pressure).toBeGreaterThan(access.brush.pressure);
    expect(family.inertia).toBeGreaterThan(access.inertia);
    expect(science.paper.type).toBe('report');
    expect(science.human.ligature).toBeGreaterThanOrEqual(0.8);
  });
});

describe('S5 成稿照片滤镜与盲水印兼容', () => {
  it('滤镜输出像素有效，随后写入的盲水印可 100% 解码', () => {
    const width = 140;
    const height = 90;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 246;
      data[i + 1] = 242;
      data[i + 2] = 236;
      data[i + 3] = 255;
    }
    const source = { data, width, height };
    const filtered = applyPhotoFinishPixels(source, { seed: 20261208, strength: 1 });

    expect(filtered.data).toHaveLength(source.data.length);
    expect(filtered.width).toBe(width);
    expect(filtered.height).toBe(height);
    let changed = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (filtered.data[i] !== data[i] || filtered.data[i + 2] !== data[i + 2]) changed += 1;
      expect(filtered.data[i + 3]).toBe(255);
    }
    expect(changed).toBeGreaterThan(0);

    const payload = buildWatermarkPayload('2026-12-08T09:00:00.000Z');
    embedWatermark(filtered, { payload });
    const extracted = extractWatermark(filtered);
    expect(extracted.found).toBe(true);
    expect(extracted.payload).toBe(payload);
    expect(extracted.timestamp).toBe('2026-12-08T09:00:00.000Z');
  });
});
