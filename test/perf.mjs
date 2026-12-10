/**
 * 性能采样：在真实扩展页面上测滚动 / 悬停时的帧间隔。
 * 用法: node test/perf.mjs [--no-blur]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PROFILE = path.join(process.env.TEMP, 'imt-perf');
const PORT = 9230;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EXE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
].find((p) => fs.existsSync(p));

const NO_BLUR = process.argv.includes('--no-blur');

fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
const child = spawn(EXE, [
  `--user-data-dir=${PROFILE}`,
  `--disable-extensions-except=${ROOT}`,
  `--load-extension=${ROOT}`,
  `--remote-debugging-port=${PORT}`,
  '--enable-unsafe-extension-debugging',
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  '--force-device-scale-factor=2',
  'about:blank'
], { stdio: 'ignore' });

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('ws')), { once: true }); });
    return new CDP(ws);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { if (this.pending.delete(id)) reject(new Error('timeout ' + method)); }, 30000);
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
}

let cdp;
for (let i = 0; i < 40; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); cdp = await CDP.connect((await r.json()).webSocketDebuggerUrl); break; } catch { await sleep(300); }
}
if (!cdp) { child.kill(); throw new Error('浏览器没起来'); }

let extId = null;
for (let i = 0; i < 40 && !extId; i++) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  for (const t of targetInfos) {
    const m = /^chrome-extension:\/\/([a-p]{32})\/src\/background\.js$/.exec(t.url || '');
    if (m) extId = m[1];
  }
  if (!extId) await sleep(300);
}

const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/src/options.html` });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
await cdp.send('Page.enable', {}, sessionId);
await cdp.send('Runtime.enable', {}, sessionId);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 2, mobile: false }, sessionId);
await sleep(1600);

const ev = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
};

if (NO_BLUR) {
  await ev(`(() => { const s = document.createElement('style'); s.textContent = '*{backdrop-filter:none !important;-webkit-backdrop-filter:none !important;}'; document.head.appendChild(s); return true; })()`);
}

const stats = (frames) => {
  const sorted = [...frames].sort((a, b) => a - b);
  const avg = frames.reduce((a, b) => a + b, 0) / frames.length;
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const long = frames.filter((f) => f > 25).length;
  return { frames: frames.length, avgMs: +avg.toFixed(2), p95Ms: +p95.toFixed(2), jank: long, fps: +(1000 / avg).toFixed(1) };
};

// 主线程耗时（比 rAF 间隔可靠：无头模式的 rAF 往往不受 vsync 限制）
await cdp.send('Performance.enable', {}, sessionId);
const metrics = async () => {
  const { metrics: list } = await cdp.send('Performance.getMetrics', {}, sessionId);
  const map = {};
  for (const m of list) map[m.name] = m.value;
  return map;
};

const scrollFor = (ms, step) => ev(`(async () => {
  window.scrollTo(0, 0);
  const frames = []; let last = performance.now(); const start = last;
  await new Promise((done) => {
    const tick = (t) => {
      frames.push(t - last); last = t;
      window.scrollBy(0, ${step});
      if (t - start < ${ms}) requestAnimationFrame(tick); else done();
    };
    requestAnimationFrame(tick);
  });
  return frames;
})()`);

const before = await metrics();
const idleFrames = await ev(`(async () => {
  const frames = []; let last = performance.now(); const start = last;
  await new Promise((done) => {
    const tick = (t) => { frames.push(t - last); last = t; if (t - start < 1200) requestAnimationFrame(tick); else done(); };
    requestAnimationFrame(tick);
  });
  return frames;
})()`);
const afterIdle = await metrics();

const scrollFrames = await scrollFor(2400, 9);
const afterScroll = await metrics();

const d = (a, b, k) => +(b[k] - a[k]).toFixed(3);
const idleTask = d(before, afterIdle, 'TaskDuration');
const scrollTask = d(afterIdle, afterScroll, 'TaskDuration');
const scrollFramesCount = afterScroll.Frames - afterIdle.Frames;

// 整屏光栅化近似成本：截图会强制合成一次，模糊/阴影越重越慢
const shots = [];
for (let i = 0; i < 6; i++) {
  const t0 = Date.now();
  await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  shots.push(Date.now() - t0);
}
shots.shift();
shots.sort((a, b) => a - b);
const shotMedian = shots[Math.floor(shots.length / 2)];

console.log(
  JSON.stringify(
    {
      blur: !NO_BLUR,
      idle: { ...stats(idleFrames), taskSec: idleTask },
      scroll: {
        ...stats(scrollFrames),
        taskSec: scrollTask,
        taskPerFrameMs: scrollFramesCount ? +((scrollTask * 1000) / scrollFramesCount).toFixed(2) : null,
        layoutCount: afterScroll.LayoutCount - afterIdle.LayoutCount,
        recalcStyleCount: afterScroll.RecalcStyleCount - afterIdle.RecalcStyleCount
      },
      raster: { screenshotMs: shotMedian, samples: shots.join(',') }
    },
    null,
    2
  )
);

child.kill();
process.exit(0);
