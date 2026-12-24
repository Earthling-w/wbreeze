/**
 * v1.26 证据采集：离线单文件版真实浏览器截图 + 像素级量化（贴线 / 标点 / 英文笔画）。
 * 用法：node scripts/qa/v126Evidence.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9351;
const OFFLINE =
  process.env.WB_OFFLINE ||
  pathToFileURL(
    path.resolve('docs/competition_evidence/写清风-WBreeze-v1.30-离线体验版.html')
  ).href;
const OUT = 'docs/SCREENSHOTS';
/* WB_TAG 控制截图与指标文件名；WB_SHOTS=final 只产出 v1.27 封箱所需的 3 张。 */
const TAG = process.env.WB_TAG || 'v1.26';
const MODE = process.env.WB_SHOTS || 'full';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

fs.mkdirSync(OUT, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wbreeze-ev-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

let ws;
let seq = 0;
const pending = new Map();
const send = (method, params = {}) => {
  seq += 1;
  ws.send(JSON.stringify({ id: seq, method, params }));
  return new Promise((resolve, reject) => pending.set(seq, { resolve, reject }));
};

const connect = async () => {
  for (let i = 0; i < 60; i += 1) {
    try {
      const version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      return version.webSocketDebuggerUrl;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('chrome 未就绪');
};

const wsUrl = await connect();
ws = new WebSocket(wsUrl);
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const task = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) task.reject(new Error(message.error.message));
    else task.resolve(message.result);
  }
});
await new Promise((resolve) => ws.addEventListener('open', resolve));

const targets = await send('Target.getTargets');
const pageTarget = targets.targetInfos.find((item) => item.type === 'page');
const attached = await send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
const sessionId = attached.sessionId;

const sendSession = (method, params = {}) => {
  seq += 1;
  ws.send(JSON.stringify({ id: seq, sessionId, method, params }));
  return new Promise((resolve, reject) => pending.set(seq, { resolve, reject }));
};

const evaluate = async (expression) => {
  const result = await sendSession('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'eval failed');
  return result.result?.value;
};

const dismissModal = async () => {
  await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button,[role="button"]')];
    const target = buttons.find((node) => /我已了解|已阅|同意|继续|我知道了|开始|进入/.test(node.textContent || ''));
    if (!target) return false;
    target.click();
    return true;
  })()`);
};

const shot = async (name, clip) => {
  /* 合规弹层可能在懒加载后再次出现，取图前连点两次并等待遮罩消失。 */
  await dismissModal();
  await sleep(320);
  await dismissModal();
  await sleep(320);
  /* 强制两帧重绘后再取图，避免 headless 合成器复用上一帧。 */
  await evaluate(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`
  );
  await sleep(420);
  const params = { format: 'png', captureBeyondViewport: false };
  if (clip) params.clip = { ...clip, scale: 1 };
  await sendSession('Page.captureScreenshot', params);
  await sleep(160);
  const result = await sendSession('Page.captureScreenshot', params);
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(result.data, 'base64'));
  console.log('shot', name);
};

await sendSession('Runtime.enable');
await sendSession('Page.enable');
await sendSession('Network.enable');
await sendSession('Emulation.setDeviceMetricsOverride', {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false
});
await sendSession('Page.navigate', { url: `${OFFLINE}?v=${Date.now()}` });
await sleep(3500);

/* 关闭首屏合规弹层，否则截图会被遮罩覆盖。 */
for (let attempt = 0; attempt < 4; attempt += 1) {
  const closed = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button,[role="button"]')];
    const target = buttons.find((node) => /我已了解|已阅|同意|继续|我知道了|开始|进入/.test(node.textContent || ''));
    if (!target) return false;
    target.click();
    return true;
  })()`);
  await sleep(600);
  if (!closed) break;
}
await sleep(400);

const ZH = '清晨的图书馆安静得能听见翻页声，他正在整理三十年的田野笔记。城市另一端的实验室里，团队反复校准光谱仪，记录每一次落笔的墨迹边界；纸面之上，笔墨自成。科研不是孤岛，它需要耐心的重复、克制的表达与可复现的秩序。'.repeat(2);
const EN =
  'The morning library was quiet enough to hear pages turn. He sorted thirty years of field notes, while the lab across the city recalibrated the spectrometer again and again. Research is not an island: it asks for patient repetition, restrained writing, and reproducible order. 2026.';
const MIXED = '科研记录 WBreeze v2.1 共 12,800 字，圆周率 3.14159，打印 150 DPI 与 300 DPI，完成度 100%。清风徐来，水波不兴；离线条之间，笔墨自成。';

const canvasRect = await evaluate(`(() => {
  const c = document.querySelector('canvas');
  const r = c.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
})()`);

const setText = async (text, writer = 'w4') => {
  await evaluate(`(async () => {
    const probe = window.__WBREEZE_S4_PROBE__;
    probe.selectWriter('${writer}');
    probe.setTextValue(${JSON.stringify(text)});
    await new Promise((r) => setTimeout(r, 900));
    return true;
  })()`);
  await sleep(500);
};

const CHECK_TEXT =
  '安听一笔自要现序打与墨成，科研记录 WBreeze 终版共 12,800 字；圆周率 3.14159，打印 150 DPI。' +
  '清晨的图书馆安静得能听见翻页声，他正在整理三十年的田野笔记。纸面之上，笔墨自成。';

await setText(ZH, 'w4');
await shot(`${TAG}-zh`, canvasRect);

if (MODE !== 'final') {
  await setText(EN, 'w4');
  await shot(`${TAG}-en`, canvasRect);

  await setText(MIXED, 'w4');
  await shot(`${TAG}-mixed`, canvasRect);

  for (const writer of ['w1', 'w2', 'w3', 'w4']) {
    await setText(ZH, writer);
    await shot(`${TAG}-writer-${writer}`, canvasRect);
  }
} else {
  await setText(MIXED, 'w4');
  await shot(`${TAG}-mixed`, canvasRect);
}

await setText(CHECK_TEXT, 'w4');
const metrics = await evaluate(`(async () => {
  const probe = window.__WBREEZE_S4_PROBE__;
  const canvas = document.querySelector('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const ratio = canvas.width / 1200;
  const layout = probe.layout;
  const cfg = layout.config;
  const glyphs = layout.pages.flatMap((page) => page.glyphs);
  /* 像素检测只能落在画布当前页，避免跨页同坐标误读。 */
  const pageGlyphs = layout.pages[0]?.glyphs || glyphs;
  const cjk = glyphs.filter((glyph) => glyph.kind === 'cjk');
  const gaps = cjk.map((glyph) => {
    const ruleY = cfg.contentTop + glyph.lineIndex * cfg.lineStep + cfg.ruleInset;
    return ruleY - glyph.inkBottom;
  });
  const mean = gaps.reduce((sum, value) => sum + value, 0) / (gaps.length || 1);
  const std = Math.sqrt(gaps.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (gaps.length || 1));
  const darkBox = (box) => {
    const left = Math.max(0, Math.round(box.x * ratio));
    const top = Math.max(0, Math.round(box.y * ratio));
    const width = Math.max(1, Math.round(box.width * ratio));
    const height = Math.max(1, Math.round(box.height * ratio));
    const data = ctx.getImageData(left, top, width, height).data;
    let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1, count = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = (y * width + x) * 4;
        const alpha = data[index + 3];
        const gray = data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
        if (alpha > 24 && gray < 150) {
          count += 1;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (!count) return { count: 0 };
    return { count, w: (maxX - minX + 1) / ratio, h: (maxY - minY + 1) / ratio };
  };
  /* v1.27 坏字零容忍：离屏以 W4 字库逐字渲染，检测实心黑块（fill>0.62）与崩坏竖条（宽高比<0.22）。 */
  const scratch = document.createElement('canvas');
  scratch.width = 280;
  scratch.height = 280;
  const sctx = scratch.getContext('2d', { willReadFrequently: true });
  const measureChar = (char) => {
    sctx.clearRect(0, 0, 280, 280);
    sctx.font = '400 200px "WBreeze-W4-Personal"';
    sctx.fillStyle = '#000000';
    sctx.textAlign = 'center';
    sctx.textBaseline = 'middle';
    sctx.fillText(char, 140, 140);
    const data = sctx.getImageData(0, 0, 280, 280).data;
    const ink = new Uint8Array(280 * 280);
    let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1, count = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] <= 60) continue;
      const point = index / 4;
      const px = point % 280;
      const py = (point / 280) | 0;
      ink[point] = 1;
      count += 1;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    if (!count) return { count: 0 };
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    /* v1.27 字腔检测：从 bbox 边界 4 连通泛洪，触达不到的空白像素即字腔（被填实的字为 0）。 */
    const seen = new Uint8Array(280 * 280);
    const stack = [];
    const push = (px, py) => {
      if (px < minX || px > maxX || py < minY || py > maxY) return;
      const point = py * 280 + px;
      if (seen[point] || ink[point]) return;
      seen[point] = 1;
      stack.push(point);
    };
    for (let px = minX; px <= maxX; px += 1) {
      push(px, minY);
      push(px, maxY);
    }
    for (let py = minY; py <= maxY; py += 1) {
      push(minX, py);
      push(maxX, py);
    }
    while (stack.length) {
      const point = stack.pop();
      const px = point % 280;
      const py = (point / 280) | 0;
      push(px - 1, py);
      push(px + 1, py);
      push(px, py - 1);
      push(px, py + 1);
    }
    let hollow = 0;
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const point = py * 280 + px;
        if (!ink[point] && !seen[point]) hollow += 1;
      }
    }
    return {
      count,
      w: boxW,
      h: boxH,
      fill: count / (boxW * boxH),
      shape: boxW / boxH,
      hollow,
      hollowRatio: hollow / (boxW * boxH)
    };
  };
  const badGlyphs = [];
  '安听一笔自要现序打与墨成'.split('').forEach((char) => {
    const probeBox = measureChar(char);
    if (!probeBox.count) {
      badGlyphs.push({ char, reason: 'blank' });
      return;
    }
    if (char === '一') {
      if (probeBox.shape < 1.5) {
        badGlyphs.push({ char, reason: 'collapsed', shape: Number(probeBox.shape.toFixed(2)) });
      }
      return;
    }
    if (probeBox.fill > 0.62 && probeBox.hollowRatio < 0.02 && probeBox.shape < 1.6) {
      badGlyphs.push({
        char,
        reason: 'solid',
        fill: Number(probeBox.fill.toFixed(2)),
        hollow: Number(probeBox.hollowRatio.toFixed(3))
      });
      return;
    }
    if (probeBox.shape < 0.22) {
      badGlyphs.push({
        char,
        reason: 'collapsed',
        shape: Number(probeBox.shape.toFixed(2)),
        w: probeBox.w,
        h: probeBox.h
      });
    }
  });
  const punct = {};
  ['。', '，', '、', '：', '；', '！', '？', '×', '—'].forEach((mark) => {
    const glyph = pageGlyphs.find((item) => item.char === mark);
    if (!glyph) return;
    const box = darkBox({ x: glyph.x, y: glyph.y, width: glyph.width, height: glyph.height });
    if (box.count) punct[mark] = { diameterPx: Number(Math.max(box.w, box.h).toFixed(2)), ink: box.count };
  });
  const strokeWidths = [];
  ['I', 'l', 'i', '1', 'T'].forEach((mark) => {
    const glyph = pageGlyphs.find((item) => item.char === mark);
    if (!glyph) return;
    const left = Math.round(glyph.inkLeft * ratio);
    const right = Math.round(glyph.inkRight * ratio);
    const y = Math.round(((glyph.inkTop + glyph.inkBottom) / 2) * ratio);
    const width = Math.max(1, right - left);
    const data = ctx.getImageData(left, y, width, 1).data;
    let run = 0;
    let best = 0;
    for (let x = 0; x < width; x += 1) {
      const index = x * 4;
      const gray = data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
      const alpha = data[index + 3];
      if (alpha > 24 && gray < 150) {
        run += 1;
        if (run > best) best = run;
      } else {
        run = 0;
      }
    }
    if (best > 0) strokeWidths.push(Number((best / ratio).toFixed(2)));
  });
  const fonts = [...document.fonts].map((face) => ({ family: face.family, status: face.status }));
  return {
    lineStep: cfg.lineStep,
    ruleStep: cfg.ruleStep,
    ruleInset: cfg.ruleInset,
    alignedLines: cfg.lineStep === cfg.ruleStep,
    inkGapMeanPx: Number(mean.toFixed(2)),
    inkGapStdPx: Number(std.toFixed(2)),
    cjkCount: cjk.length,
    inkHeightPx: Number((cjk.reduce((sum, glyph) => sum + (glyph.inkBottom - glyph.inkTop), 0) / (cjk.length || 1)).toFixed(2)),
    inkHeightRatio: Number(((cjk.reduce((sum, glyph) => sum + (glyph.inkBottom - glyph.inkTop), 0) / (cjk.length || 1)) / cfg.lineStep).toFixed(3)),
    punct,
    badGlyphs,
    badGlyphCount: badGlyphs.length,
    latinStrokePx: strokeWidths,
    latinStrokeMeanPx: strokeWidths.length ? Number((strokeWidths.reduce((a, b) => a + b, 0) / strokeWidths.length).toFixed(2)) : 0,
    fonts: fonts.filter((face) => /WBreeze|KaiTi|Kaiti/i.test(face.family)),
    canvas: { width: canvas.width, height: canvas.height, ratio },
    /* v1.31：直接调用页面导出的 realGlyphHitRate，输出真实非零命中率。 */
    realGlyphHitRate: (() => {
      const api = window.__WBREEZE_S4_PROBE__;
      if (!api || typeof api.realGlyphHitRate !== 'function') return 0;
      const source = api.text || (api.layout && api.layout.text) || document.body.innerText || '';
      return Number(api.realGlyphHitRate(source).toFixed(3));
    })(),
    writer: probe.writerPresetId
  };
})()`);

/* 桌面头图在自然中英混排页面上采集。 */
await setText(MIXED, 'w4');
/* v1.28 新增实测：英数与 `，`/`；`/`。` 的实际墨底到本行下横线距离。 */
const alignMetrics = await evaluate(`(() => {
  const probe = window.__WBREEZE_S4_PROBE__;
  const canvas = document.querySelector('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const ratio = canvas.width / 1200;
  const cfg = probe.layout.config;
  const glyphs = probe.layout.pages[0]?.glyphs || [];
  const ruleYFor = (g) => cfg.contentTop + g.lineIndex * cfg.lineStep + cfg.ruleInset;
  const inkBottomOf = (g) => {
    const left = Math.max(0, Math.round(g.x * ratio));
    const top = Math.max(0, Math.round(g.y * ratio));
    const w = Math.max(1, Math.round(g.width * ratio));
    const h = Math.max(1, Math.round(g.height * ratio));
    const data = ctx.getImageData(left, top, w, h).data;
    let maxY = -1;
    let count = 0;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const index = (y * w + x) * 4;
        const alpha = data[index + 3];
        const gray = data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
        if (alpha > 24 && gray < 150) { count += 1; if (y > maxY) maxY = y; }
      }
    }
    return count ? g.y + (maxY + 1) / ratio : null;
  };
  const stat = (list) => {
    const gaps = list
      .map((g) => {
        const bottom = inkBottomOf(g);
        return bottom === null ? null : ruleYFor(g) - bottom;
      })
      .filter((value) => value !== null && Math.abs(value) < 30);
    if (!gaps.length) return { mean: 0, std: 0, count: 0 };
    const mean = gaps.reduce((sum, value) => sum + value, 0) / gaps.length;
    const std = Math.sqrt(gaps.reduce((sum, value) => sum + (value - mean) ** 2, 0) / gaps.length);
    return { mean: Number(mean.toFixed(2)), std: Number(std.toFixed(2)), count: gaps.length };
  };
  const latin = glyphs.filter((g) => g.kind === 'latin' || g.kind === 'digit');
  const marks = glyphs.filter((g) => ['，', '；', '。'].includes(g.char));
  return { latinAlign: stat(latin), punctAlign: stat(marks) };
})()`);
Object.assign(metrics, alignMetrics);
await shot(`${TAG}-ui-desktop-1440`);

fs.writeFileSync(`docs/${TAG}-pixel-metrics.json`, JSON.stringify(metrics, null, 2), 'utf8');
console.log(JSON.stringify(metrics, null, 2));
chrome.kill();
process.exit(0);
