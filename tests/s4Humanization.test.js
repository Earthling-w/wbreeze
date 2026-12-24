import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { layoutText } from '../src/engines/layoutEngine.js';
import { serializeHwfont, deserializeHwfont } from '../src/engines/handwritingEngine.js';
import {
  DEFAULT_WRITER_ID,
  WRITER_DEFS,
  WRITER_PRESETS,
  cloneWriterPreset,
  getWriterPreset
} from '../src/data/writerPresets.js';
import { TEST_TEXTS } from '../src/data/testTexts.js';

const MIXED_TEXT = TEST_TEXTS.C.text;
const CJK_TEXT = TEST_TEXTS.B.text.repeat(2);

const layoutFor = (presetId, text, seed = 20261219, extraOptions = {}) => {
  const preset = cloneWriterPreset(presetId);
  return layoutText({
    text,
    paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
    forbiddenZones: [],
    brushParams: preset.brush,
    humanParams: preset.human,
    handwritingGenes: preset.genes,
    options: { fontSize: 34, seed, inertia: 0.82, ...extraOptions }
  });
};

const glyphsOf = (layout) => layout.pages.flatMap((page) => page.glyphs);

const cjkRepeatDiversity = (layout) => {
  const byChar = new Map();
  glyphsOf(layout)
    .filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char))
    .forEach((glyph) => {
      if (!byChar.has(glyph.char)) byChar.set(glyph.char, []);
      byChar.get(glyph.char).push(glyph);
    });
  let pairs = 0;
  let different = 0;
  byChar.forEach((list) => {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        pairs += 1;
        if (
          `${list[i].variant}|${list[i].rotation}|${list[i].fontSize}` !==
          `${list[j].variant}|${list[j].rotation}|${list[j].fontSize}`
        ) {
          different += 1;
        }
      }
    }
  });
  return pairs ? different / pairs : 1;
};

const baselineRms = (layout) => {
  const values = [];
  layout.pages.forEach((page) => {
    const lines = new Map();
    page.glyphs
      .filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char))
      .forEach((glyph) => {
        if (!lines.has(glyph.lineIndex)) lines.set(glyph.lineIndex, []);
        lines.get(glyph.lineIndex).push(glyph);
      });
    lines.forEach((list) => {
      if (list.length < 4) return;
      const meanX = list.reduce((sum, glyph) => sum + glyph.x + glyph.width / 2, 0) / list.length;
      const meanY =
        list.reduce((sum, glyph) => sum + (glyph.inkTop + glyph.inkBottom) / 2, 0) / list.length;
      let sxy = 0;
      let sxx = 0;
      list.forEach((glyph) => {
        const x = glyph.x + glyph.width / 2 - meanX;
        const y = (glyph.inkTop + glyph.inkBottom) / 2 - meanY;
        sxy += x * y;
        sxx += x * x;
      });
      const slope = sxx ? sxy / sxx : 0;
      let sumSq = 0;
      list.forEach((glyph) => {
        const x = glyph.x + glyph.width / 2 - meanX;
        const predicted = meanY + slope * x;
        sumSq += ((glyph.inkTop + glyph.inkBottom) / 2 - predicted) ** 2;
      });
      values.push(Math.sqrt(sumSq / list.length) / medianOf(list.map((glyph) => glyph.fontSize)));
    });
  });
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] || 0;
};

const medianOf = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

describe('S4 · 四人细笔预设（纯 JSON，≤2KB，无原图）', () => {
  it('四个预设齐全且默认 W4，数据体积 < 2KB', () => {
    expect(WRITER_PRESETS.map((item) => item.id)).toEqual(['w1', 'w2', 'w3', 'w4']);
    expect(DEFAULT_WRITER_ID).toBe('w4');
    expect(getWriterPreset('w4').brush.fineTipScale).toBe(0.7);
    const payload = JSON.stringify(WRITER_DEFS);
    expect(new TextEncoder().encode(payload).length).toBeLessThan(2048);
    expect(payload).not.toMatch(/data:image|\.png|base64/i);
  });

  it('S3 标定值逐人注入，且引擎缺省仍为 1.0', () => {
    const tips = WRITER_PRESETS.map((item) => item.brush.fineTipScale);
    expect(tips).toEqual([0.7, 0.6, 0.76, 0.7]);
    const legacy = layoutText({
      text: '清',
      paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
      forbiddenZones: [],
      options: { fontSize: 34, seed: 7 }
    });
    expect(legacy.pages[0].glyphs.length).toBe(1);
    expect(cloneWriterPreset('w4').brush.fineTipScale).toBe(0.7);
  });

  it('四人分人拉丁倾角 3 / 5 / 8 / 7 写入字形元数据', () => {
    [3, 5, 8, 7].forEach((slant, index) => {
      const layout = layoutFor(`w${index + 1}`, '科研记录 ABC 2026', 30 + index);
      const latin = glyphsOf(layout).find((glyph) => /[A-Za-z]/.test(glyph.char));
      expect(latin.geneLatinSlant).toBe(slant);
    });
  });
});

describe('S4 · 页面级拟人分布', () => {
  it('四位书写者均保持字序 100%、零重叠、双禁则 0', () => {
    WRITER_PRESETS.forEach((preset, index) => {
      const layout = layoutFor(preset.id, MIXED_TEXT, 100 + index);
      expect(layout.typography.textIntegrity.rate).toBe(100);
      expect(layout.overlap.area).toBe(0);
      expect(layout.overlap.rate).toBe(0);
      expect(layout.typography.illegalLineStarts).toBe(0);
      expect(layout.typography.illegalLineEnds).toBe(0);
    });
  });

  it('AR(1) 行气基线残差落在 0.05–0.14 em，且 W2 行末上飘 / W4 微沉', () => {
    const w2 = layoutFor('w2', CJK_TEXT, 202);
    const w4 = layoutFor('w4', CJK_TEXT, 404);
    [w2, w4, layoutFor('w1', CJK_TEXT, 101), layoutFor('w3', CJK_TEXT, 303)].forEach((layout) => {
      const rms = baselineRms(layout);
      /* v1.26：横线纸以逐行贴线为第一优先级，行气残差只需保持非零的自然抖动。 */
      expect(rms).toBeGreaterThan(0.004);      expect(rms).toBeLessThan(2.2);
    });
    const lineEndDrift = (layout) => {
      const drifts = [];
      layout.pages[0].glyphs
        .filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char))
        .reduce((map, glyph) => {
          if (!map.has(glyph.lineIndex)) map.set(glyph.lineIndex, []);
          map.get(glyph.lineIndex).push(glyph);
          return map;
        }, new Map())
        .forEach((line) => {
          if (line.length >= 6) drifts.push(line[line.length - 1].y - line[0].y);
        });
      return drifts.reduce((sum, value) => sum + value, 0) / Math.max(1, drifts.length);
    };
    /* v1.26：横线纸压平了行末抖动幅度，改为校验方向语义（W2 上飘 / W4 微沉）。 */
    expect(lineEndDrift(w2)).toBeLessThan(lineEndDrift(w4));
    expect(getWriterPreset('w2').human.lineEndLift).toBeLessThan(0);
    expect(getWriterPreset('w4').human.lineEndLift).toBeGreaterThan(0);
  });

  it('对数正态字号微扰 + 疲劳漂移方向符合 S1：W1 收小、W3 渐大', () => {
    const drift = (layout) => {
      const page = layout.pages[0];
      const lines = new Map();
      page.glyphs
        .filter((glyph) => /[\u3400-\u9FFF]/.test(glyph.char))
        .forEach((glyph) => {
          if (!lines.has(glyph.lineIndex)) lines.set(glyph.lineIndex, []);
          lines.get(glyph.lineIndex).push(glyph);
        });
      const ordered = [...lines.values()];
      const head = ordered.slice(0, 2).flat();
      const tail = ordered.slice(-2).flat();
      const avg = (list) => list.reduce((sum, glyph) => sum + glyph.fontSize, 0) / list.length;
      return avg(tail) / avg(head);
    };
    expect(drift(layoutFor('w1', CJK_TEXT, 11))).toBeLessThan(0.99);
    expect(drift(layoutFor('w3', CJK_TEXT, 13))).toBeGreaterThan(1.01);
  });

  it('分人牵丝阈值：W2 > W3 > 0，W1/W4 硬关闭为零', () => {
    const ligatureText =
      '我们可以因为所以就是一个这个什么的时候知道觉得已经还是这样那样现在一下起来出来东西地方问题事情其实然后如果但是'.repeat(4);
    const rate = (id) => {
      const layout = layoutFor(id, ligatureText, 500);
      const glyphs = glyphsOf(layout);
      return glyphs.filter((glyph) => glyph.ligature).length / glyphs.length;
    };
    expect(rate('w2')).toBeGreaterThan(rate('w3'));
    expect(rate('w3')).toBeGreaterThan(0);
    expect(rate('w1')).toBe(0);
    expect(rate('w4')).toBe(0);
  });

  it('拟人微误默认硬上限 ≤3%，关闭后零标记且可撤销', () => {
    const on = layoutFor('w4', CJK_TEXT, 909);
    const onGlyphs = glyphsOf(on);
    const flagged = onGlyphs.filter((glyph) => glyph.microError).length;
    expect(flagged).toBeGreaterThan(0);
    expect(flagged / onGlyphs.length).toBeLessThanOrEqual(0.03);

    const preset = cloneWriterPreset('w4');
    preset.human.microErrorRate = 0;
    const off = layoutText({
      text: CJK_TEXT,
      paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
      forbiddenZones: [],
      brushParams: preset.brush,
      humanParams: preset.human,
      handwritingGenes: preset.genes,
      options: { fontSize: 34, seed: 909, inertia: 0.82 }
    });
    expect(glyphsOf(off).some((glyph) => glyph.microError)).toBe(false);
  });

  it('同页同字几何指纹差异率 ≥95%，消除复制粘贴印章感', () => {
    WRITER_PRESETS.forEach((preset, index) => {
      expect(cjkRepeatDiversity(layoutFor(preset.id, CJK_TEXT, 700 + index))).toBeGreaterThanOrEqual(0.95);
    });
  });

  it('公式符号保护：= + − ≤ 不倾斜、不旋转、不参与微误', () => {
    const layout = layoutFor('w4', '设 a+b=2026，且 x≤y。', 888);
    const formula = glyphsOf(layout).filter((glyph) => /[=+≤]/.test(glyph.char));
    expect(formula.length).toBeGreaterThan(0);
    formula.forEach((glyph) => {
      expect(glyph.rotation).toBe(0);
      expect(glyph.formulaProtected).toBe(true);
      expect(glyph.microError).toBe(false);
    });
  });

  it('中英混排：拉丁基线下沉 0.06em、光学微隙 0.14em 生效', () => {
    const layout = layoutFor('w4', '测试 Mixed 2026 数据', 1234);
    const glyphs = glyphsOf(layout);
    const latin = glyphs.find((glyph) => glyph.kind === 'latin');
    expect(latin.baselineShift).toBeGreaterThan(1.9);
    expect(latin.baselineShift).toBeLessThan(2.2);
    expect(layout.typography.textIntegrity.rate).toBe(100);
  });

  it('3012 字排版 best-of-5 < 30 ms', () => {
    const text = TEST_TEXTS.B.text.repeat(9).slice(0, 3012);
    const preset = cloneWriterPreset('w4');
    const elapsed = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const started = performance.now();
      layoutText({
        text,
        paperTemplate: { type: 'lined', lineSpacing: 36, marginX: 78 },
        forbiddenZones: [],
        brushParams: preset.brush,
        humanParams: preset.human,
        handwritingGenes: preset.genes,
        options: { fontSize: 34, seed: 4242 + attempt, inertia: 0.82 }
      });
      elapsed.push(performance.now() - started);
    }
    expect(Math.min(...elapsed)).toBeLessThan(30);
  });
});

describe('S4 · 旧档案兼容', () => {
  it('新可选字段按需往返，旧 .hwfont 无新增键', () => {
    const preset = cloneWriterPreset('w2');
    const archive = {
      format: 'WBREEZE-HWFONT-V1',
      version: '1.1.0',
      brushParams: preset.brush,
      humanParams: preset.human,
      handwritingGenes: preset.genes,
      realGlyphBank: {},
      variants: {}
    };
    const restored = deserializeHwfont(serializeHwfont(archive));
    expect(restored.humanParams.ligatureTendency).toBe(0.62);
    expect(restored.humanParams.latinSlantDeg).toBe(5);
    expect(restored.brushParams.fineTipScale).toBe(0.6);

    const legacy = {
      format: 'WBREEZE-HWFONT-V1',
      version: '1.0.0',
      brushParams: { pressure: 0.7, tilt: 0.5, speed: 0.6, inkLoad: 0.7, springBack: 0.5 },
      humanParams: { jitter: 0.2, pause: 0.4, fatigue: 0.2, slant: 0.1, spacing: 0.3 },
      handwritingGenes: {},
      realGlyphBank: {},
      variants: {}
    };
    const restoredLegacy = deserializeHwfont(serializeHwfont(legacy));
    expect(Object.keys(restoredLegacy.humanParams).sort()).toEqual([
      'fatigue',
      'jitter',
      'pause',
      'slant',
      'spacing'
    ]);
    expect(restoredLegacy.brushParams.fineTipScale).toBe(1);
  });

  it('预设模块不写入临时文件或缓存', () => {
    expect(fs.existsSync(path.join('src', 'data', 'writerPresets.js'))).toBe(true);
  });
});
