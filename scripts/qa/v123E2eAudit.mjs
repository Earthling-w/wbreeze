import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9339;
const APP = 'http://localhost:4173/?v=qa';
const OFFLINE = process.env.WB_OFFLINE
  || pathToFileURL(path.resolve('docs/competition_evidence/写清风-WBreeze-v3.9-离线体验版.html')).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wbreeze-qa-'));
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
    'about:blank'
  ],
  { stdio: 'ignore' }
);

let ws;
let seq = 0;
const pending = new Map();
function send(method, params = {}) {
  seq += 1;
  ws.send(JSON.stringify({ id: seq, method, params }));
  return new Promise((resolve, reject) => pending.set(seq, { resolve, reject }));
}

async function connect() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      if (version.webSocketDebuggerUrl) return version.webSocketDebuggerUrl;
    } catch (error) {
      /* 等待调试端口就绪 */
    }
    await sleep(250);
  }
  throw new Error('Chrome 调试端口未就绪');
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result?.value;
}

async function openTarget(url) {
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?url=about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const errors = { console: [], page: [], reject: [], external: [] };
  const listeners = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id) && socket === ws) {
      const task = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) task.reject(new Error(message.error.message));
      else task.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.console.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
    if (message.method === 'Runtime.exceptionThrown') {
      errors.page.push(message.params.exceptionDetails.text || 'exception');
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      errors.console.push(message.params.entry.text);
    }
    if (message.method === 'Network.requestWillBeSent') {
      const requestUrl = message.params.request.url;
      if (/^https?:/i.test(requestUrl) && !/localhost|127\.0\.0\.1/.test(requestUrl)) {
        errors.external.push(requestUrl);
      }
    }
    const handler = listeners.get(message.method);
    if (handler) handler(message.params);
  });
  await new Promise((resolve) => socket.addEventListener('open', resolve));
  return { socket, errors, target, listeners };
}

async function main() {
  const wsUrl = await connect();
  ws = new WebSocket(wsUrl);
  const rootListeners = new Map();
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
  await send('Target.setDiscoverTargets', { discover: true });

  const session = await openTarget(APP);
  ws = session.socket;
  pending.clear();
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: APP });
  await sleep(3000);

  const report = {};
  report.nav = await evaluate(`(async () => {
    const click = (label) => {
      const nodes = [...document.querySelectorAll('button,a,[role="button"],[role="tab"]')];
      const node = nodes.find((el) => el.textContent.trim() === label) || nodes.find((el) => el.textContent.includes(label));
      if (!node) return false;
      node.click();
      return true;
    };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const navs = ['稿纸标定', '样本建模', '字库基因', '创作画布', '开屏', '合规', '监控', '创作画布'];
    const navResult = [];
    for (const name of navs) {
      navResult.push([name, click(name)]);
      await wait(450);
    }
    const controls = ['Word', '柳叶圈选', '工整', '日常', '赶稿', '导出', '对比', '1×', 'W1', 'W2', 'W3', 'W4', '显示禁写区', '涂改模式', '清空变换', '恢复默认', 'A 纯英文', 'B 纯中文', 'C 中英混合'];
    const controlResult = [];
    for (const name of controls) {
      controlResult.push([name, click(name)]);
      await wait(160);
    }
    const slider = document.querySelector('input[type="range"]');
    if (slider) {
      for (const value of [0.5, 1, 0.7]) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(slider, String(value));
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(140);
      }
    }
    const canvas = document.querySelector('canvas');
    if (canvas) {
      canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 320, clientY: 420 }));
      await wait(200);
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await wait(160);
    }
    return {
      navMissing: navResult.filter(([, ok]) => !ok).map(([name]) => name),
      controlMissing: controlResult.filter(([, ok]) => !ok).map(([name]) => name),
      host: location.host,
      pages: document.querySelectorAll('canvas').length
    };
  })()`);

  report.stress = await evaluate(`(async () => {
    const probe = window.__WBREEZE_S4_PROBE__;
    if (!probe) return { error: 'probe missing' };
    const base = '清晨的图书馆安静得能听见翻页声，他正在整理三十年的田野笔记。城市另一端的实验室里，团队反复校准光谱仪。与度之不为的了一是清风徐来水波不兴。龘靐䶮✍️🚀👨‍👩‍👧‍👦\\u200B\\uFEFF∑√∞ ';
    const text = (base + '连续标点，，。。！！？？ mixed 3.14159 v1.21\\n\\n').repeat(40).slice(0, 3000);
    probe.resetCacheStats && probe.resetCacheStats();
    probe.setTextValue(text);
    const started = performance.now();
    await new Promise((r) => setTimeout(r, 900));
    const warm = performance.now() - started;
    const before = performance.memory ? performance.memory.usedJSHeapSize : 0;
    for (let i = 0; i < 20; i += 1) {
      probe.selectWriter(['W1', 'W2', 'W3', 'W4'][i % 4]);
      await new Promise((r) => setTimeout(r, 50));
    }
    probe.selectWriter('W4');
    await new Promise((r) => setTimeout(r, 500));
    if (window.gc) window.gc();
    const after = performance.memory ? performance.memory.usedJSHeapSize : 0;
    const pages = window.__WBREEZE_S4_PROBE__.layout?.pages?.length || 0;
    const glyphs = window.__WBREEZE_S4_PROBE__.layout?.pages?.reduce((sum, page) => sum + page.glyphs.length, 0) || 0;
    const empty = text.trim().length === 0;
    window.__WBREEZE_S4_PROBE__.setTextValue('');
    await new Promise((r) => setTimeout(r, 500));
    const emptyGlyphs = window.__WBREEZE_S4_PROBE__.layout?.pages?.reduce((sum, page) => sum + page.glyphs.length, 0) || 0;
    window.__WBREEZE_S4_PROBE__.setTextValue(text);
    await new Promise((r) => setTimeout(r, 700));
    return {
      chars: text.length,
      warmMs: Math.round(warm),
      heapBeforeMB: Number((before / 1048576).toFixed(2)),
      heapAfterMB: Number((after / 1048576).toFixed(2)),
      pages,
      glyphs,
      empty,
      emptyGlyphs,
      cache: probe.getCacheStats ? probe.getCacheStats() : null
    };
  })()`);

  report.watermark = await evaluate(`(async () => {
    const probe = window.__WBREEZE_S4_PROBE__;
    const result = probe.watermarkRoundtrip();
    return { payload: result.payload, found: result.decoded.found, marker: result.decoded.marker, agreement: result.decoded.agreement };
  })()`);

  report.hwfont = await evaluate(`window.__WBREEZE_S4_PROBE__.hwfontRoundtrip()`);

  report.viewports = [];
  for (const size of [[1280, 676], [1440, 900], [1920, 1080]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    const metrics = await evaluate(`({
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      canvasVisible: (() => { const c = document.querySelector('canvas'); if (!c) return false; const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1; })(),
      panelVisible: (() => { const el = [...document.querySelectorAll('aside,section')].find((n) => n.textContent.includes('书写者预设')); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.right <= window.innerWidth + 1; })()
    })`);
    report.viewports.push({ size, ...metrics });
  }

  report.nav = report.nav || { error: 'empty' };
  report.stress = report.stress || { error: 'empty' };
  report.watermark = report.watermark || { error: 'empty' };
  report.hwfont = report.hwfont || { error: 'empty' };
  report.consoleErrors = session.errors.console;
  report.pageErrors = session.errors.page;
  report.externalRequests = session.errors.external;

  const offlineSession = await openTarget('about:blank');
  ws = offlineSession.socket;
  pending.clear();
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: OFFLINE });
  await sleep(3500);
  try {
    report.offline = await evaluate(`(async () => {
      await document.fonts.ready;
      const faces = [...document.fonts].map((face) => ({ family: face.family, status: face.status }));
      const probe = window.__WBREEZE_S4_PROBE__;
      let inkPixels = 0;
      const canvas = document.querySelector('canvas');
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const data = ctx.getImageData(0, 0, Math.min(canvas.width, 900), Math.min(canvas.height, 600)).data;
        for (let i = 0; i < data.length; i += 16) {
          if (data[i] < 160) inkPixels += 1;
        }
      }
      return {
        protocol: location.protocol,
        fonts: faces.filter((face) => /Personal/i.test(face.family)),
        personalReady: probe ? probe.personalFontReady() : null,
        inkPixels,
        glyphs: probe?.layout?.pages?.[0]?.glyphs?.length || 0
      };
    })()`);
  } catch (error) {
    report.offline = { error: error.message };
  }
  report.offline = report.offline || { error: 'empty' };
  report.offline.consoleErrors = offlineSession.errors.console;
  report.offline.pageErrors = offlineSession.errors.page;
  report.offline.externalRequests = offlineSession.errors.external;

  fs.writeFileSync('docs/v1.23-qa-raw.json', JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((error) => {
    console.error('AUDIT FAILED', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      chrome.kill();
    } catch (error) {
      /* 忽略退出异常 */
    }
  });
