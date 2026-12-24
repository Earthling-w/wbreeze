import { describe, expect, it } from 'vitest';
import {
  autoGenerateForbiddenZones,
  deserializeTemplate,
  detectHorizontalLines,
  serializeTemplate
} from '../src/engines/paperEngine.js';

const WIDTH = 1200;
const HEIGHT = 848;

describe('autoGenerateForbiddenZones', () => {
  const types = ['lined', 'grid', 'report', 'blank', 'custom'];

  it.each(types)('为 %s 纸型生成合法且不越界的禁写区', (paperType) => {
    const zones = autoGenerateForbiddenZones(paperType, WIDTH, HEIGHT);

    expect(Array.isArray(zones)).toBe(true);
    expect(zones.length).toBeGreaterThan(0);

    zones.forEach((zone) => {
      expect(zone.width).toBeGreaterThan(0);
      expect(zone.height).toBeGreaterThan(0);
      expect(zone.x).toBeGreaterThanOrEqual(0);
      expect(zone.y).toBeGreaterThanOrEqual(0);
      expect(zone.x + zone.width).toBeLessThanOrEqual(WIDTH);
      expect(zone.y + zone.height).toBeLessThanOrEqual(HEIGHT);
      expect(typeof zone.label).toBe('string');
      expect(zone.label.length).toBeGreaterThan(0);
    });
  });

  it('报告单自动生成表头、批阅框与页脚三个区域', () => {
    const zones = autoGenerateForbiddenZones('report', WIDTH, HEIGHT);
    expect(zones.length).toBe(3);
    expect(zones.map((zone) => zone.label)).toEqual(['表头信息区', '批阅 / 得分框', '页脚区']);
  });
});

describe('detectHorizontalLines', () => {
  it('在模拟横线灰度矩阵上准确检出 40px 行距', () => {
    const width = 600;
    const height = 400;
    const gray = new Uint8Array(width * height).fill(250);
    const expectedLines = [];

    for (let y = 40; y < height; y += 40) {
      expectedLines.push(y);
      for (let x = 60; x < width - 60; x += 1) {
        gray[y * width + x] = 20;
      }
    }

    const result = detectHorizontalLines(gray, width, height);

    expect(result.count).toBeGreaterThanOrEqual(8);
    expect(Math.abs(result.spacing - 40)).toBeLessThanOrEqual(2);
    expectedLines.forEach((expected) => {
      const hit = result.lines.some((line) => Math.abs(line - expected) <= 1);
      expect(hit).toBe(true);
    });
  });

  it('空输入返回安全的空结果', () => {
    expect(detectHorizontalLines(null, 0, 0)).toEqual({ lines: [], spacing: 0, count: 0 });
  });
});

describe('template serialization', () => {
  it('序列化与反序列化后禁写区与参数完全一致', () => {
    const template = {
      name: '横线纸模板 A',
      paperType: 'lined',
      lineSpacing: 36,
      marginX: 78,
      rotation: -3.5,
      crop: 4,
      enhanced: true,
      photoDataUrl: 'data:image/jpeg;base64,AAAA',
      zones: [
        { id: 'auto-lined-1', label: '页眉区', x: 0, y: 0, width: 1200, height: 72, source: 'auto' },
        { id: 'manual-1', label: '自定义区 1', x: 160, y: 220, width: 320, height: 120, source: 'manual' }
      ]
    };

    const restored = deserializeTemplate(serializeTemplate(template));
    expect(restored).toEqual(template);
  });

  it('损坏的模板数据抛出明确错误', () => {
    expect(() => deserializeTemplate('not-json')).toThrow('模板数据解析失败');
  });
});
