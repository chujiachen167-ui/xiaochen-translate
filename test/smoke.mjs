/**
 * 真实站点冒烟测试：在真实页面上验证「不破坏布局」与翻译覆盖率。
 * 用法: node test/smoke.mjs https://en.wikipedia.org/wiki/Sleep ...
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(import.meta.dirname, 'shots');
const PROFILE = path.join(process.env.TEMP || '.', 'imt-smoke-profile');
const PORT = 9226;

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
    this.handlers = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(`${m.error.message} [${p.method}]`)) : p.resolve(m.result);
      } else if (m.method) {
        for (const fn of this.handlers) fn(m);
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

const urls = process.argv.slice(2);
if (!urls.length) {
  console.error('用法: node test/smoke.mjs <url> [url...]');
  process.exit(1);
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
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,940',
    'about:blank'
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

let extId = null;
for (let i = 0; i < 50 && !extId; i++) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  for (const t of targetInfos) {
    const m = /^chrome-extension:\/\/([a-p]{32})\/src\/background\.js$/.exec(t.url || '');
    if (m) extId = m[1];
  }
  if (!extId) await sleep(300);
}
if (!extId) throw new Error('扩展未加载');

const { targetId: ctrlTarget } = await cdp.send('Target.createTarget', {
  url: `chrome-extension://${extId}/src/options.html`
});
const { sessionId: ctrl } = await cdp.send('Target.attachToTarget', { targetId: ctrlTarget, flatten: true });
await cdp.send('Page.enable', {}, ctrl);
await sleep(2000);
const extEval = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, ctrl);
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
};
await extEval(`chrome.storage.sync.set({ targetLang: 'zh-CN', provider: 'transmart', autoSites: [], autoTranslateAll: false })`);

const rows = [];
for (const url of urls) {
  const name = url.replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '_').slice(0, 60);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false }, sessionId);

  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };

  await cdp.send('Page.navigate', { url }, sessionId);
  await sleep(5000);

  const before = await ev(`({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    textLen: (document.body.innerText || '').length,
    title: document.title
  })`);

  const tabId = await extEval(`(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find(x => x.id && x.url && x.url.startsWith(${JSON.stringify(url.split('#')[0].split('?')[0])}));
    return t ? t.id : null;
  })()`);

  let after = null;
  let count = 0;
  if (tabId) {
    await extEval(`chrome.tabs.sendMessage(${tabId}, { type: 'imt:set-page', on: true })`).catch(() => {});
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 50; i++) {
      await sleep(800);
      count = await ev(`document.querySelectorAll('span.imt-trans').length`);
      if (count === last && count > 0) {
        stable += 1;
        if (stable >= 2) break;
      } else {
        stable = 0;
      }
      last = count;
    }
    after = await ev(`({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      trans: document.querySelectorAll('span.imt-trans').length,
      empty: [...document.querySelectorAll('span.imt-trans')].filter(n => !n.textContent.trim()).length
    })`);
  }

  const diag = await ev(`(() => {
    const p = document.querySelector('article p') || document.querySelector('main p');
    if (!p) return { none: true };
    const cs = getComputedStyle(p);
    return {
      hasImt: p.hasAttribute('data-imt'),
      trans: p.querySelectorAll('.imt-trans').length,
      display: cs.display,
      html: p.outerHTML.slice(0, 200),
      parentClass: p.parentElement ? String(p.parentElement.className).slice(0, 60) : '',
      chain: (() => {
        const out = [];
        let n = p;
        while (n && n !== document.body && out.length < 12) {
          const cs = getComputedStyle(n);
          out.push([n.tagName, String(n.className).slice(0, 26), cs.display, cs.visibility, cs.opacity, n.getAttribute('role') || '', n.hasAttribute('data-imt') ? 'IMT' : ''].join('|'));
          n = n.parentElement;
        }
        return out;
      })()
    };
  })()`);
  console.log('     diag=' + JSON.stringify(diag));

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(path.join(SHOTS, `smoke-${name}.png`), Buffer.from(shot.data, 'base64'));

  rows.push({ url, tabId: !!tabId, count, before, after, name });
  console.log(
    `${tabId ? 'OK  ' : 'SKIP'} ${url}\n     title=${String(before && before.title).slice(0, 60)}\n     trans=${count} overflowBefore=${before && before.overflow} overflowAfter=${after && after.overflow} empty=${after && after.empty}`
  );
  await cdp.send('Target.closeTarget', { targetId });
}

console.log('\n截图:', SHOTS);
child.kill();
process.exit(0);
