/**
 * 通用截图工具：把本地 HTML 渲染成 PNG。
 * 用法: node test/shot.mjs <html路径> <输出png> [宽] [高] [缩放]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [file, out, w = '1200', h = '900', dsf = '2'] = process.argv.slice(2);
if (!file || !out) {
  console.error('用法: node test/shot.mjs <html> <out.png> [w] [h] [dsf]');
  process.exit(1);
}

const PORT = 9228;
const PROFILE = path.join(process.env.TEMP || '.', 'imt-shot-profile');
const EXE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
].find((p) => fs.existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(PROFILE, { recursive: true, force: true });
const child = spawn(
  EXE,
  [
    `--user-data-dir=${PROFILE}`,
    `--headless=new`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--hide-scrollbars',
    '--window-size=' + w + ',' + h,
    '--force-device-scale-factor=' + dsf,
    'about:blank'
  ],
  { stdio: 'ignore' }
);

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
      }, 30000);
      this.pending.set(id, {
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

let cdp;
for (let i = 0; i < 40; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    cdp = await CDP.connect((await r.json()).webSocketDebuggerUrl);
    break;
  } catch {
    await sleep(300);
  }
}
if (!cdp) {
  child.kill();
  throw new Error('浏览器没起来');
}

const url = pathToFileURL(path.resolve(file)).href;
const { targetId } = await cdp.send('Target.createTarget', { url });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
await cdp.send('Page.enable', {}, sessionId);
await cdp.send(
  'Emulation.setDeviceMetricsOverride',
  { width: Number(w), height: Number(h), deviceScaleFactor: Number(dsf), mobile: false },
  sessionId
);
await cdp.send('Page.navigate', { url }, sessionId);
await sleep(1400);
const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(path.resolve(out), Buffer.from(shot.data, 'base64'));
console.log('已保存', out);
child.kill();
process.exit(0);
