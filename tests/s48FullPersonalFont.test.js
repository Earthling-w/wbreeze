import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { punctuationMarkGeometry } from '../src/engines/brushEngine.js';

const root = resolve(process.cwd());
const fontPath = resolve(root, 'src/assets/fonts/WBreeze-W4-Personal.woff2');
const metaPath = resolve(root, 'src/assets/fonts/WBreeze-W4-Personal.meta.json');

describe('S4.8 · 全量个人字库封版', () => {
  it('woff2 体积 ≤ 2.5 MB 且为 wOF2', () => {
    const size = statSync(fontPath).size;
    expect(size).toBeLessThanOrEqual(2.5 * 1024 * 1024);
    expect(readFileSync(fontPath).subarray(0, 4).toString('ascii')).toBe('wOF2');
  });

  it('覆盖 GB2312 一级字 ≥ 3,750 且含重点复核字', () => {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    expect(meta.glyphs).toBeGreaterThanOrEqual(3750);
    const covered = new Set(meta.codepoints || []);
    for (const char of '与度之不为的了一是清风徐来水波不兴') {
      expect(covered.has(char.codePointAt(0)), `缺少 ${char}`).toBe(true);
    }
  });

  it('词内小数点加黑到 0.10–0.11em', () => {
    const dot = punctuationMarkGeometry('.', 40);
    expect(dot.diameterEm).toBeGreaterThanOrEqual(0.1);
    expect(dot.diameterEm).toBeLessThanOrEqual(0.11);
  });
});
