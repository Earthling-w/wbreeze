/**
 * v1.27 全量坏字扫描：在真实 Chromium 中用 W4 字库逐字渲染，找出被 Skia 填成实心块/竖条的字。
 * 用法：node scripts/qa/scanBadGlyphs.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9355;
const OFFLINE =
  process.env.WB_OFFLINE ||
  pathToFileURL(
    path.resolve('docs/competition_evidence/写清风-WBreeze-v1.30-离线体验版.html')
  ).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wbreeze-scan-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--disable-gpu',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

let ws;
let seq = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) => {
  seq += 1;
  ws.send(JSON.stringify({ id: seq, sessionId, method, params }));
  return new Promise((resolve, reject) => pending.set(seq, { resolve, reject }));
};

let wsUrl = null;
for (let i = 0; i < 80; i += 1) {
  try {
    wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl;
    break;
  } catch {
    await sleep(250);
  }
}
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
const page = targets.targetInfos.find((item) => item.type === 'page');
const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
const sendS = (method, params) => send(method, params, sessionId);

await sendS('Runtime.enable');
await sendS('Page.enable');
await sendS('Page.navigate', { url: OFFLINE });
await sleep(3500);

const evaluate = async (expression) => {
  const result = await sendS('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'eval failed');
  return result.result?.value;
};

await evaluate(`(async () => {
  const probe = window.__WBREEZE_S4_PROBE__;
  probe.selectWriter('w4');
  await new Promise((r) => setTimeout(r, 900));
  return true;
})()`);

const result = await evaluate(`(() => {
  const SIZE = 64;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.font = '400 56px "WBreeze-W4-Personal"';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const bad = [];
  let total = 0;
  const measure = (char) => {
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = '#000';
    ctx.fillText(char, SIZE / 2, SIZE / 2);
    const data = ctx.getImageData(0, 0, SIZE, SIZE).data;
    const ink = new Uint8Array(SIZE * SIZE);
    let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] <= 60) continue;
      const point = i / 4;
      const px = point % SIZE;
      const py = (point / SIZE) | 0;
      ink[point] = 1;
      count += 1;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    if (!count) return null;
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const seen = new Uint8Array(SIZE * SIZE);
    const stack = [];
    const push = (px, py) => {
      if (px < minX || px > maxX || py < minY || py > maxY) return;
      const point = py * SIZE + px;
      if (seen[point] || ink[point]) return;
      seen[point] = 1;
      stack.push(point);
    };
    for (let px = minX; px <= maxX; px += 1) { push(px, minY); push(px, maxY); }
    for (let py = minY; py <= maxY; py += 1) { push(minX, py); push(maxX, py); }
    while (stack.length) {
      const point = stack.pop();
      const px = point % SIZE;
      const py = (point / SIZE) | 0;
      push(px - 1, py); push(px + 1, py); push(px, py - 1); push(px, py + 1);
    }
    let hollow = 0;
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const point = py * SIZE + px;
        if (!ink[point] && !seen[point]) hollow += 1;
      }
    }
    return { count, w, h, fill: count / (w * h), shape: w / h, hollow: hollow / (w * h) };
  };
  for (let code = 0x4e00; code <= 0x9fa5; code += 1) {
    const char = String.fromCharCode(code);
    const info = measure(char);
    total += 1;
    if (!info) { bad.push({ char, code, reason: 'blank' }); continue; }
    if (info.fill > 0.62 && info.hollow < 0.02 && info.shape < 1.6) {
      bad.push({ char, code, reason: 'solid', fill: Number(info.fill.toFixed(2)) });
      continue;
    }
    if (info.shape < 0.22 && char !== '一') {
      bad.push({ char, code, reason: 'collapsed', shape: Number(info.shape.toFixed(2)) });
    }
  }
  return { total, bad };
})()`);

fs.writeFileSync('docs/v1.27-bad-glyphs.json', JSON.stringify(result.bad, null, 2), 'utf8');
console.log(JSON.stringify({ scanned: result.total, bad: result.bad.length }));
console.log(JSON.stringify(result.bad.slice(0, 12), null, 0));
chrome.kill();
process.exit(0);
