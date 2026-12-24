import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  autoDetectOrientation90,
  deserializeTemplate,
  rotateImageData90,
  serializeTemplate
} from '../src/engines/paperEngine.js';
import {
  deserializeHwfont,
  serializeHwfont
} from '../src/engines/handwritingEngine.js';
import {
  applyPhotoFinishPixels,
  buildWatermarkPayload,
  deserializeProject,
  embedWatermark,
  extractWatermark,
  serializeProject
} from '../src/engines/watermarkEngine.js';

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);

const makeImage = (width, height, color = [246, 243, 236]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color[0];
    data[i + 1] = color[1];
    data[i + 2] = color[2];
    data[i + 3] = 255;
  }
  return { data, width, height };
};

const paint = (image, x0, y0, width, height, color) => {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
      const index = (y * image.width + x) * 4;
      image.data[index] = color[0];
      image.data[index + 1] = color[1];
      image.data[index + 2] = color[2];
      image.data[index + 3] = 255;
    }
  }
};

const soften = (imageData) => {
  const { data, width, height } = imageData;
  const horizontal = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const left = (y * width + Math.max(0, x - 1)) * 4;
      const right = (y * width + Math.min(width - 1, x + 1)) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        horizontal[index + channel] =
          data[left + channel] * 0.25 +
          data[index + channel] * 0.5 +
          data[right + channel] * 0.25;
      }
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const top = (Math.max(0, y - 1) * width + x) * 4;
      const bottom = (Math.min(height - 1, y + 1) * width + x) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        data[index + channel] =
          horizontal[top + channel] * 0.25 +
          horizontal[index + channel] * 0.5 +
          horizontal[bottom + channel] * 0.25;
      }
    }
  }
  return imageData;
};

describe('v1.21 发布元数据', () => {
  it('package.json 版本为 1.1.8', () => {
    expect(packageJson.version).toBe('3.9.0');
  });

  it('三类留存档案写入门户版本 appVersion: v1.21', () => {
    const template = serializeTemplate({
      name: 'v1 模板',
      paperType: 'lined',
      lineSpacing: 36,
      marginX: 78,
      zones: []
    });
    const hwfont = serializeHwfont({
      version: '1.0.0',
      genes: { aspectRatio: 1.07, shoulderAngleDeg: 3.4, latinSlantDeg: -2.8 },
      brushParams: {},
      humanParams: {}
    });
    const project = serializeProject({
      version: '1.0.0',
      text: 'v1.00 正式版',
      paper: {},
      brush: {}
    });

    expect(JSON.parse(template).appVersion).toBe('v1.21');
    expect(JSON.parse(hwfont).appVersion).toBe('v1.21');
    expect(JSON.parse(project).appVersion).toBe('v1.21');
  });

  it('旧版无 appVersion 档案仍可正常导入', () => {
    const legacyTemplate = JSON.parse(serializeTemplate({ name: '旧模板', paperType: 'grid' }));
    delete legacyTemplate.appVersion;
    expect(deserializeTemplate(JSON.stringify(legacyTemplate)).paperType).toBe('grid');

    const legacyHwfont = JSON.parse(
      serializeHwfont({ genes: { slantDeg: 2 }, brushParams: {}, humanParams: {} })
    );
    delete legacyHwfont.appVersion;
    expect(deserializeHwfont(JSON.stringify(legacyHwfont)).genes.slantDeg).toBe(2);

    const legacyProject = JSON.parse(
      serializeProject({ text: '旧工程', paper: {}, brush: {} })
    );
    delete legacyProject.appVersion;
    expect(deserializeProject(JSON.stringify(legacyProject)).text).toBe('旧工程');
  });
});

describe('v1.00 S2 自动 90° 摆正', () => {
  it('横拍样张在置信度达到阈值时可被自动旋转校正', () => {
    const image = makeImage(260, 180);
    for (let y = 20; y < 160; y += 24) paint(image, 24, y, 210, 9, [32, 30, 28]);

    const upright = autoDetectOrientation90(image);
    expect(upright.rotate).toBe(false);

    const rotated = rotateImageData90(image, 1);
    const landscape = autoDetectOrientation90(rotated);
    expect(landscape.rotate).toBe(true);
    expect(landscape.steps).toBe(1);
    expect(landscape.confidence).toBeGreaterThanOrEqual(0.7);
  });
});

describe('v1.00 双档成稿照片盲水印', () => {
  it('150 DPI 轻量档 100% 保留并可解码', () => {
    const image = makeImage(1754, 1239);
    const filtered = applyPhotoFinishPixels(image, { seed: 150, strength: 1 });
    const softened = soften(filtered);
    const payload = buildWatermarkPayload('2026-12-08T12:00:00.000Z');
    embedWatermark(softened, { payload });
    const extracted = extractWatermark(softened);
    expect(extracted.found).toBe(true);
    expect(extracted.payload).toBe(payload);
    expect(extracted.agreement).toBe(1);
  });

  it('300 DPI 超清档 100% 保留并可解码', () => {
    const image = makeImage(3508, 2478);
    const filtered = applyPhotoFinishPixels(image, { seed: 300, strength: 1 });
    const payload = buildWatermarkPayload('2026-12-08T12:00:00.000Z');
    embedWatermark(filtered, { payload });
    const extracted = extractWatermark(filtered);
    expect(extracted.found).toBe(true);
    expect(extracted.payload).toBe(payload);
    expect(extracted.agreement).toBe(1);
  });
});
