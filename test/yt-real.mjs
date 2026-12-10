/**
 * 真实 YouTube 冒烟：验证自动开启 CC、读取原生字幕、生成双语覆盖层。
 * 用法: node test/yt-real.mjs [视频URL]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(import.meta.dirname, 'shots');
const PROFILE = path.join(process.env.TEMP || '.', 'imt-yt-profile');
const PORT = 9227;
const URL_ = process.argv[2] || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EXE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
].find((p) => fs.existsSync(p));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('ws fail')), { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('timeout ' + method));
      }, 60000);
      this.pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
}

fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });
const child = spawn(
  EXE,
  [
    `--user-data-dir=${PROFILE}`,
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    `--remote-debugging-port=${PORT}`,
    '--enable-unsafe-extension-debugging',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,860'
  ],
  { stdio: 'ignore' }
);

let cdp;
for (let i = 0; i < 50; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    cdp = await CDP.connect((await r.json()).webSocketDebuggerUrl);
    break;
  } catch {
    await sleep(300);
  }
}
if (!cdp) throw new Error('浏览器没起来');

const { targetId } = await cdp.send('Target.createTarget', { url: URL_ });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
await cdp.send('Page.enable', {}, sessionId);
await cdp.send('Runtime.enable', {}, sessionId);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false }, sessionId);

const ev = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  return r.exceptionDetails ? { __err: r.exceptionDetails.text } : r.result.value;
};

await sleep(9000);
const boot = await ev(`({ title: document.title, video: !!document.querySelector('video'), cc: !!document.querySelector('.ytp-subtitles-button'), yt: !!document.querySelector('#movie_player') })`);
console.log('boot', JSON.stringify(boot));

// 播放 + 打开 CC
await ev(`(() => { const v = document.querySelector('video'); if (v && v.paused) v.play().catch(()=>{}); const b = document.querySelector('.ytp-subtitles-button'); if (b && b.getAttribute('aria-pressed') === 'false') b.click(); return true; })()`);
await sleep(7000);

const state = await ev(`({
  cc: (document.querySelector('.ytp-subtitles-button')||{}).getAttribute ? document.querySelector('.ytp-subtitles-button').getAttribute('aria-pressed') : null,
  native: [...document.querySelectorAll('.ytp-caption-segment')].map(n => n.textContent.trim()).join(' | ').slice(0, 120),
  overlay: !!document.querySelector('#imt-yt-overlay'),
  src: ((document.querySelector('.imt-yt-src')||{}).textContent || '').slice(0, 80),
  dst: ((document.querySelector('.imt-yt-dst')||{}).textContent || '').slice(0, 80),
  time: (document.querySelector('video')||{}).currentTime || 0,
  tracks: [...((document.querySelector('video')||{}).textTracks || [])].map(t => t.kind + ':' + t.language + ':' + t.mode),
  captionNodes: document.querySelectorAll('.ytp-caption-window-container, .caption-window, .ytp-caption-segment').length
})`);
console.log('state', JSON.stringify(state, null, 1));

await sleep(8000);
const state2 = await ev(`({
  native: [...document.querySelectorAll('.ytp-caption-segment')].map(n => n.textContent.trim()).join(' | ').slice(0, 120),
  src: ((document.querySelector('.imt-yt-src')||{}).textContent || '').slice(0, 80),
  dst: ((document.querySelector('.imt-yt-dst')||{}).textContent || '').slice(0, 80),
  time: (document.querySelector('video')||{}).currentTime || 0
})`);
console.log('state+8s', JSON.stringify(state2, null, 1));

const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync(path.join(SHOTS, 'youtube-real.png'), Buffer.from(shot.data, 'base64'));
console.log('截图已保存 youtube-real.png');
child.kill();
process.exit(0);
