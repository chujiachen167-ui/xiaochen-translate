/**
 * 无头浏览器端到端测试：
 *  1. 启动 Edge，加载未打包扩展
 *  2. 打开测试文章页，触发翻译，断言译文数量 / 代码块未翻译 / 动态内容也被翻译
 *  3. 恢复原文，断言 DOM 干净
 *  4. 通过 Fetch 拦截伪造 https://www.youtube.com，验证双语字幕覆盖层
 *  5. 截图输出到 test/shots
 *
 * 运行：node test/run-tests.mjs [--headful]，用 IMT_BROWSER 指定 Chrome for Testing。
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 默认加载本仓库；可用 IMT_EXT_ROOT 指向任意安装副本
const ROOT = process.env.IMT_EXT_ROOT ? path.resolve(process.env.IMT_EXT_ROOT) : path.resolve(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures');
// Installed Chrome may require loading a development extension over its own
// debugging pipe. This opt-in path never attaches to an existing browser.
const USE_PLAYWRIGHT = process.env.IMT_USE_PLAYWRIGHT === '1';
const OFFLINE = process.env.IMT_OFFLINE === '1';
const MODE = OFFLINE ? 'offline' : 'online';
const SHOTS = path.join(__dirname, 'shots', MODE);

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ACTIVE = { server: null, child: null };
function cleanup() {
  try {
    ACTIVE.child && ACTIVE.child.kill();
  } catch (e) {
    /* noop */
  }
  try {
    ACTIVE.server && ACTIVE.server.close();
  } catch (e) {
    /* noop */
  }
}
// The menu is portalled to its own layer, and advertises its state through
// aria-expanded/aria-controls. Verify that the actual listbox fits and is visible.
function openMenuCheck(buttonId) {
  return `(() => {
    const button=document.getElementById(${JSON.stringify(buttonId)});
    const panel=document.getElementById(button?.getAttribute('aria-controls'));
    if (!panel || button.getAttribute('aria-expanded')!=='true') return false;
    const rect=panel.getBoundingClientRect();
    return panel.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
      rect.width>0 && rect.height>0 && rect.top>=-1 && rect.bottom<=innerHeight+1 &&
      rect.left>=-1 && rect.right<=innerWidth+1 && panel.querySelectorAll('[role=option]').length>5;
  })()`;
}
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

/* ---------------- 极简 CDP 客户端 ---------------- */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('close', () => {
      for (const request of this.pending.values()) request.reject(new Error('浏览器调试连接已关闭：' + request.method));
      this.pending.clear();
    });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code}) [${p.method}]`));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method) {
        const list = this.handlers.get(msg.method) || [];
        for (const fn of list) {
          try {
            fn(msg.params, msg.sessionId);
          } catch (e) {
            /* noop */
          }
        }
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP 连接失败')), { once: true });
    });
    return new CDP(ws);
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  send(method, params = {}, sessionId) {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('浏览器调试连接已关闭：' + method));
    }
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('CDP 超时: ' + method + ' ' + (params.expression || '').slice(0, 120)));
      }, 45000);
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
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }
}

/* ---------------- 静态服务器 ---------------- */

function startServer() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    // 假的 OpenAI 兼容接口，用于验证「大模型通道」适配层
    if (url.pathname === '/v1/chat/completions') {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders()).end();
        return;
      }
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        let arr = [];
        try {
          const payload = JSON.parse(body || '{}');
          const user = (payload.messages || []).find((m) => m.role === 'user');
          arr = JSON.parse(user ? user.content : '[]');
        } catch (e) {
          arr = [];
        }
        const content = JSON.stringify({ t: arr.map((t) => '【LLM】' + t) });
        res.writeHead(200, Object.assign({ 'content-type': 'application/json' }, corsHeaders()));
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
      });
      return;
    }

    let file = path.join(FIXTURES, decodeURIComponent(url.pathname));
    if (!file.startsWith(FIXTURES)) {
      res.writeHead(403).end();
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'POST, OPTIONS'
  };
}

/* ---------------- 启动浏览器 ---------------- */

async function launchBrowser(headful) {
  const exe = process.env.IMT_BROWSER || EDGE_CANDIDATES.find((p) => fs.existsSync(p));
  console.log('浏览器:', exe, '测试模式:', MODE);
  if (!exe || !fs.existsSync(exe)) throw new Error('请用 IMT_BROWSER 指定 Edge 或 Chrome for Testing 的可执行文件');
  // 每个进程单独使用临时配置和端口，避免连到其他测试或正在使用的浏览器。
  const profile = fs.mkdtempSync(path.join(process.env.IMT_PROFILE_ROOT || os.tmpdir(), 'imt-test-'));
  const portFile = path.join(profile, 'DevToolsActivePort');
  const args = [
    '--remote-debugging-port=0',
    '--disable-gpu',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-component-update',
    '--no-first-run',
    '--host-resolver-rules=MAP transmart.qq.com 127.0.0.1',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=1280,940',
    '--window-position=40,40',
    'about:blank'
  ];
  if (USE_PLAYWRIGHT) {
    const {chromium}=await import('playwright-core');
    const context=await chromium.launchPersistentContext(profile,{
      executablePath:exe,headless:!headful,ignoreDefaultArgs:['--disable-extensions'],
      args:[...args.slice(0,-1),'--enable-unsafe-extension-debugging','--disable-sync']
    });
    const child = {kill:()=>context.close().catch(()=>{})};
    ACTIVE.child=child;
    context.once('close',()=>fs.rm(profile,{recursive:true,force:true,maxRetries:5},error=>{
      if(error) console.warn('测试配置目录仍在使用：'+profile);
    }));
    const setup=await context.browser().newBrowserCDPSession();
    await setup.send('Extensions.loadUnpacked',{path:ROOT});
    await setup.detach();
    const [port,endpoint]=fs.readFileSync(portFile,'utf8').split(/\r?\n/);
    if(!/^\d+$/.test(port) || !endpoint?.startsWith('/devtools/browser/')) throw new Error('未取得测试浏览器调试端口');
    return {child,wsUrl:`ws://127.0.0.1:${port}${endpoint}`,exe};
  }
  args.unshift(`--user-data-dir=${profile}`,`--disable-extensions-except=${ROOT}`,`--load-extension=${ROOT}`);
  if (!headful) args.unshift('--headless=new');
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  ACTIVE.child = child;
  let launchError;
  let diagnostics = '';
  child.once('error', error => { launchError = error; });
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1800); });
  child.once('exit', (code, signal) => {
    if (code && !child.killed) {
      console.error('浏览器进程退出：', '0x' + (code >>> 0).toString(16), signal || '', diagnostics);
    }
    fs.rm(profile, {recursive:true, force:true, maxRetries:5}, error => {
      if (error) console.warn('测试配置目录仍在使用：' + profile);
    });
  });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    if (child.exitCode !== null) throw new Error('浏览器提前退出，退出码 ' + child.exitCode);
    if (fs.existsSync(portFile)) {
      const [port, endpoint] = fs.readFileSync(portFile, 'utf8').split(/\r?\n/);
      if (/^\d+$/.test(port) && endpoint?.startsWith('/devtools/browser/')) {
        return { child, wsUrl: `ws://127.0.0.1:${port}${endpoint}`, exe };
      }
    }
    await sleep(100);
  }
  child.kill();
  throw new Error('浏览器调试端口未就绪');
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const watchdog = setTimeout(() => {
    console.error('测试超时，强制退出');
    cleanup();
    process.exit(1);
  }, 180000);

  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await startServer();
  const WEB_PORT = server.address().port;
  ACTIVE.server = server;
  console.log(`静态站点: http://127.0.0.1:${WEB_PORT}`);

  let headful = process.argv.includes('--headful');
  let browser = await launchBrowser(headful);
  ACTIVE.child = browser.child;
  let cdp = await CDP.connect(browser.wsUrl);

  // 找扩展 ID（只认本扩展的 service worker，Edge 自带若干内置扩展）
  const isOurs = (url) => /^chrome-extension:\/\/[a-p]{32}\/src\/background\.js$/.test(url || '');
  let extId = null;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && !extId) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    for (const t of targetInfos) {
      if (isOurs(t.url)) {
        extId = new URL(t.url).host;
        break;
      }
    }
    if (!extId) await sleep(300);
  }

  if (!extId && !headful && !USE_PLAYWRIGHT) {
    console.log('无头模式未加载扩展，改为有头模式重试…');
    browser.child.kill();
    await sleep(800);
    headful = true;
    browser = await launchBrowser(true);
    ACTIVE.child = browser.child;
    cdp = await CDP.connect(browser.wsUrl);
    const dl = Date.now() + 20000;
    while (Date.now() < dl && !extId) {
      const { targetInfos } = await cdp.send('Target.getTargets');
      for (const t of targetInfos) {
        if (isOurs(t.url)) {
          extId = new URL(t.url).host;
          break;
        }
      }
      if (!extId) await sleep(300);
    }
  }

  check('扩展已加载', !!extId, extId || '未发现 chrome-extension 目标');
  if (!extId) throw new Error('扩展未加载，测试终止');

  await cdp.send('Target.setDiscoverTargets', { discover: true });

  const batches = [];

  /* 控制器：扩展页面 */
  const { targetId: controller } = await cdp.send('Target.createTarget', {url: `chrome-extension://${extId}/src/options.html`});
  const { sessionId: ctrl } = await cdp.send('Target.attachToTarget', { targetId: controller, flatten: true });
  await cdp.send('Runtime.enable', {}, ctrl);
  await cdp.send('Page.enable', {}, ctrl);
  await cdp.send('Page.bringToFront', {}, ctrl);
  await sleep(900);

  const extEval = async (expr) => {
    const r = await cdp.send(
      'Runtime.evaluate',
      { expression: expr, awaitPromise: true, returnByValue: true },
      ctrl
    );
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception || {}));
    return r.result.value;
  };

  // 固定设置为中文 + 免费通道（先清空，避免上一次跑残留 targetLang）
  check('全新配置默认选中 Bing', await extEval("document.querySelector('.provider.on')?.dataset.id") === 'bing');
  await extEval(`chrome.storage.sync.clear()`);
  await extEval(`chrome.storage.sync.set({ targetLang: 'zh-CN', provider: '${OFFLINE ? 'mock' : 'transmart'}', autoTranslateAll: false })`);
  await sleep(400);
  const startLang = await extEval(`(async () => (await chrome.storage.sync.get('targetLang')).targetLang)()`);
  check('测试初始语言为中文', startLang === 'zh-CN', String(startLang));

  /* ---------- 文章页 ---------- */
  const { targetId: pageTarget } = await cdp.send('Target.createTarget', { url: `http://127.0.0.1:${WEB_PORT}/article.html` });
  const { sessionId: page } = await cdp.send('Target.attachToTarget', { targetId: pageTarget, flatten: true });
  await cdp.send('Page.enable', {}, page);
  await cdp.send('Runtime.enable', {}, page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 940, deviceScaleFactor: 1, mobile: false }, page);

  cdp.on('Runtime.exceptionThrown', (p, sid) => {
    if (sid === page || sid === ctrl) console.log('页面异常:', JSON.stringify(p.exceptionDetails.text || p).slice(0, 300));
  });

  const pageEval = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, page);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };

  const waitFor = async (fn, ms, label) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await sleep(300);
    }
    throw new Error('等待超时: ' + label);
  };

  await sleep(1200);
  const before = await pageEval(`document.querySelectorAll('span.imt-trans').length`);
  check('翻译前没有译文节点', before === 0, `found=${before}`);

  if (!OFFLINE) {
    const workerTarget = (await cdp.send('Target.getTargets')).targetInfos.find(t => isOurs(t.url));
    const {sessionId: worker} = await cdp.send('Target.attachToTarget', {targetId: workerTarget.targetId, flatten: true});
    await cdp.send('Runtime.enable', {}, worker);
    await cdp.send('Network.enable', {}, worker);
    await cdp.send('Network.setBlockedURLs', {urls: ['*://transmart.qq.com/*']}, worker);
    cdp.on('Runtime.consoleAPICalled', (event, sid) => {
      if (sid !== worker || !event.args[0]?.value?.startsWith?.('[imt]')) return;
      const [, provider, cached, fresh, ms, ok] = event.args.map(a => a.value);
      batches.push({provider, cached, fresh, ms, ok});
      console.log('batch', JSON.stringify(batches.at(-1)));
    });
  }
  const started = performance.now();
  const shortcut = await extEval("(async () => (await chrome.commands.getAll()).find(c => c.name === 'toggle-page')?.shortcut)()");
  await cdp.send('Page.bringToFront', {}, page);
  const pageKey = {key: 'P', code: 'KeyP', windowsVirtualKeyCode: 80, modifiers: 9};
  await cdp.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...pageKey}, page);
  await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', ...pageKey}, page);
  await sleep(160);
  const keyWorked = await extEval(`(async () => {
    const tab = (await chrome.tabs.query({})).find(t => t.url?.includes('article.html'));
    return (await chrome.tabs.sendMessage(tab.id, {type: 'imt:get-state'})).enabled;
  })()`);
  console.log('Shortcut:', shortcut, 'activated:', !!keyWorked);
  if (!keyWorked) {
    await extEval(`(async () => {
      const tabs = await chrome.tabs.query({});
      const t = tabs.find(x => x.url && x.url.includes('article.html'));
      if (!t) throw new Error('找不到文章标签页');
      return await chrome.tabs.sendMessage(t.id, { type: 'imt:set-page', on: true });
    })()`);

  }

  if (!OFFLINE) {
    let first;
    while (performance.now() - started < 10000) {
      first = await pageEval("Array.from(document.querySelectorAll('span.imt-trans')).find(n => n.getBoundingClientRect().top < innerHeight && /[\\u3400-\\u9fff]/.test(n.textContent))?.textContent");
      if (first) break;
      await sleep(50);
    }
    const elapsed = Math.round(performance.now() - started);
    const fromBing = batches.some(b => b.provider === 'bing' && b.ok && b.fresh > 0);
    check('腾讯被屏蔽后 10 秒内首屏出现 Bing 中文译文', !!first && elapsed <= 10000 && fromBing,
      JSON.stringify({elapsed, first, batches}));
    if (first && elapsed <= 10000 && fromBing) {
      const frame = await cdp.send('Page.captureScreenshot', {format: 'png'}, page);
      fs.writeFileSync(path.join(SHOTS, 'fallback-first-screen.png'), Buffer.from(frame.data, 'base64'));
    }
  }

  let transCount = 0;
  try {
    await waitFor(async () => {
      transCount = await pageEval(`document.querySelectorAll('span.imt-trans').length`);
      return transCount >= 10;
    }, 30000, '文章译文出现');
  } catch (e) {
    /* 下面统一断言 */
  }

  // 等动态注入段落也被翻译
  await sleep(3500);
  const stats = await pageEval(`(() => {
    const all = [...document.querySelectorAll('span.imt-trans')];
    const first = all[0] ? all[0].textContent : '';
    return {
      count: all.length,
      sample: first.slice(0, 60),
      h1: document.querySelector('h1') ? document.querySelector('h1').textContent.slice(0, 40) : '',
      late: document.querySelectorAll('#late span.imt-trans').length,
      lateText: (document.querySelector('#late span.imt-trans') || {}).textContent || '',
      preTrans: document.querySelectorAll('pre span.imt-trans, code span.imt-trans').length,
      dup: (() => { const s = new Set(); let d = 0; all.forEach(n => { const k = n.parentElement; if (s.has(k)) d++; s.add(k); }); return d; })(),
      hasCJK: /[\\u4e00-\\u9fff]/.test(all.map(n => n.textContent).join(''))
    };
  })()`);

  check('文章出现译文', stats.count >= 10, `count=${stats.count}`);
  check('译文是中文', !!stats.hasCJK, stats.sample);
  check('原文仍然保留（双语）', /Why We Sleep/i.test(stats.h1), stats.h1);
  check('代码块未被翻译', stats.preTrans === 0, `preTrans=${stats.preTrans}`);
  check('动态插入段落被增量翻译', stats.late >= 1, `late=${stats.late} ${String(stats.lateText).slice(0, 40)}`);

  // 截图
  const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' }, page);
  fs.writeFileSync(path.join(SHOTS, 'article-bilingual.png'), Buffer.from(shot1.data, 'base64'));

  // 滚动到中部再截一张
  await pageEval(`window.scrollTo(0, 900)`);
  await sleep(500);
  const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' }, page);
  fs.writeFileSync(path.join(SHOTS, 'article-bilingual-2.png'), Buffer.from(shot2.data, 'base64'));

  // 恢复原文
  await extEval(`(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find(x => x.url && x.url.includes('article.html'));
    return await chrome.tabs.sendMessage(t.id, { type: 'imt:set-page', on: false });
  })()`);
  await sleep(600);
  const after = await pageEval(`({ trans: document.querySelectorAll('span.imt-trans').length, marks: document.querySelectorAll('[data-imt]').length })`);
  check('点击恢复后译文全部移除', after.trans === 0 && after.marks === 0, JSON.stringify(after));

  /* ---------- 通道自检 ---------- */
  const llm = await extEval(
    `chrome.runtime.sendMessage({type:'imt:test', config:{provider:'openai', targetLang:'zh-CN', openai:{baseUrl:'http://127.0.0.1:${WEB_PORT}/v1', model:'mock-llm', apiKey:'', temperature:0.2}}})`
  );
  check(
    '大模型通道（OpenAI 兼容）可用',
    !!(llm && llm.ok) && /【LLM】/.test(llm.sample || ''),
    llm && llm.ok ? llm.sample.slice(0, 40) : llm && llm.error
  );

  if (!OFFLINE) {
    const bingTest = await extEval(
      `chrome.runtime.sendMessage({type:'imt:test', config:{provider:'bing', targetLang:'zh-CN'}})`
    );
    check(
      'Bing 免费通道可用',
      !!(bingTest && bingTest.ok) && /[\u4e00-\u9fff]/.test(bingTest.sample || ''),
      bingTest && bingTest.ok ? bingTest.sample.slice(0, 40) : bingTest && bingTest.error
    );

  }

  const mockTest = await extEval(
    `chrome.runtime.sendMessage({type:'imt:test', config:{provider:'mock', targetLang:'zh-CN'}})`
  );
  check('本地假翻译通道可用', !!(mockTest && mockTest.ok) && /\[译\]/.test((mockTest && mockTest.sample) || ''), mockTest && mockTest.sample);

  /* ---------- 站点自动翻译 ---------- */
  await extEval(`chrome.storage.sync.set({ autoSites: ['127.0.0.1'] })`);
  await cdp.send('Page.reload', {}, page);
  await sleep(5200);
  const autoCount = await pageEval(`document.querySelectorAll('span.imt-trans').length`);
  if (autoCount === 0) {
    const diag = await pageEval(`(() => {
      const h = document.querySelector('#imt-ui-host');
      const msg = h && h.shadowRoot ? h.shadowRoot.querySelector('.toast .msg') : null;
      return { url: location.href, toast: msg ? msg.textContent : '', title: document.title };
    })()`);
    console.log('自动翻译诊断:', JSON.stringify(diag).slice(0, 300));
    const stored = await extEval(`chrome.storage.sync.get(['provider', 'targetLang', 'autoSites'])`);
    console.log('storage 诊断:', JSON.stringify(stored).slice(0, 300));
    const stateDiag = await extEval(`(async () => {
      const tabs = await chrome.tabs.query({});
      const t = tabs.find(x => (x.url || '').includes('article.html'));
      return t ? await chrome.tabs.sendMessage(t.id, { type: 'imt:get-state' }) : 'no tab';
    })()`);
    console.log('内容脚本诊断:', JSON.stringify(stateDiag).slice(0, 300));
  }
  check('自动翻译站点生效（无需按键）', autoCount > 0, `count=${autoCount}`);
  await extEval(`chrome.storage.sync.set({ autoSites: [] })`);

  /* ---------- YouTube 页（Fetch 拦截伪造域名） ---------- */
  const ytHtml = fs.readFileSync(path.join(FIXTURES, 'youtube.html'), 'utf8');
  const { targetId: ytTarget } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: yt } = await cdp.send('Target.attachToTarget', { targetId: ytTarget, flatten: true });
  await cdp.send('Page.enable', {}, yt);
  await cdp.send('Runtime.enable', {}, yt);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, yt);

  cdp.on('Fetch.requestPaused', async (p, sid) => {
    if (sid !== yt) return;
    try {
      if (p.resourceType === 'Document') {
        await cdp.send(
          'Fetch.fulfillRequest',
          {
            requestId: p.requestId,
            responseCode: 200,
            responseHeaders: [
              { name: 'content-type', value: 'text/html; charset=utf-8' },
              { name: 'cache-control', value: 'no-store' }
            ],
            body: Buffer.from(ytHtml, 'utf8').toString('base64')
          },
          yt
        );
      } else {
        await cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Aborted' }, yt);
      }
    } catch (e) {
      /* ignore */
    }
  });

  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://www.youtube.com/*', requestStage: 'Request' }] }, yt);
  await cdp.send('Page.navigate', { url: 'https://www.youtube.com/watch?v=demo' }, yt);
  await sleep(2500);

  const ytEval = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, yt);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };

  const hostInfo = await ytEval(`({ host: location.hostname, player: !!document.querySelector('#movie_player') })`);
  check('YouTube 伪造页面就绪', hostInfo.host === 'www.youtube.com' && hostInfo.player, JSON.stringify(hostInfo));

  await extEval(`(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find(x => x.url && x.url.includes('youtube.com/watch'));
    if (!t) throw new Error('找不到 YouTube 标签页');
    return await chrome.tabs.sendMessage(t.id, { type: 'imt:set-yt', on: true });
  })()`);

  let ytText = '';
  try {
    await waitFor(async () => {
      ytText = await ytEval(`(document.querySelector('.imt-yt-dst') || {}).textContent || ''`);
      return ytText.trim().length > 0;
    }, 25000, '字幕译文出现');
  } catch (e) {
    /* 统一断言 */
  }

  const ytStats = await ytEval(`(() => {
    const ov = document.querySelector('#imt-yt-overlay');
    return {
      overlay: !!ov,
      show: !!(ov && ov.classList.contains('imt-yt-show')),
      src: (document.querySelector('.imt-yt-src') || {}).textContent || '',
      dst: (document.querySelector('.imt-yt-dst') || {}).textContent || '',
      nativeHidden: !!document.querySelector('#movie_player.imt-yt-hide-native')
    };
  })()`);

  check('字幕覆盖层已创建', ytStats.overlay, JSON.stringify({ show: ytStats.show }));
  check('字幕译文是中文', /[\u4e00-\u9fff]/.test(ytStats.dst), ytStats.dst.slice(0, 50));
  check('原文行同时显示', ytStats.src.length > 0, ytStats.src.slice(0, 50));
  check('原生字幕已隐藏', ytStats.nativeHidden);

  const shot3 = await cdp.send('Page.captureScreenshot', { format: 'png' }, yt);
  fs.writeFileSync(path.join(SHOTS, 'youtube-bilingual.png'), Buffer.from(shot3.data, 'base64'));

  // 字幕随时间更新
  const firstLine = ytStats.src;
  await sleep(4200);
  const secondLine = await ytEval(`(document.querySelector('.imt-yt-src') || {}).textContent || ''`);
  check('字幕随播放更新', secondLine && secondLine !== firstLine, (secondLine || '').slice(0, 40));

  /* ---------- 弹窗截图 ---------- */
  try {
    const { targetId: popupTarget } = await cdp.send('Target.createTarget', {
      url: `chrome-extension://${extId}/src/popup.html`
    });
    const { sessionId: popup } = await cdp.send('Target.attachToTarget', { targetId: popupTarget, flatten: true });
    await cdp.send('Page.enable', {}, popup);
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 376, height: 596, deviceScaleFactor: 2, mobile: false },
      popup
    );
    // 让 YouTube 标签页成为活动页，再重载弹窗，模拟点击扩展图标
    await cdp.send('Target.activateTarget', { targetId: ytTarget });
    await cdp.send('Page.reload', {}, popup);
    await sleep(1600);
    const shot5 = await cdp.send('Page.captureScreenshot', { format: 'png' }, popup);
    fs.writeFileSync(path.join(SHOTS, 'popup.png'), Buffer.from(shot5.data, 'base64'));

    // 展开语言下拉，检查弹窗里不会被裁切
    await cdp.send('Runtime.evaluate', { expression: `document.querySelector('#selLang-btn').click()` }, popup);
    await sleep(420);
    const selOpen = await cdp.send(
      'Runtime.evaluate',
      { expression: openMenuCheck('selLang-btn'), returnByValue: true },
      popup
    );
    const shot5b = await cdp.send('Page.captureScreenshot', { format: 'png' }, popup);
    fs.writeFileSync(path.join(SHOTS, 'popup-select.png'), Buffer.from(shot5b.data, 'base64'));
    check('弹窗下拉可展开', selOpen.result && selOpen.result.value === true, String(selOpen.result && selOpen.result.value));
  } catch (e) {
    check('弹窗与语言菜单可交互', false, String(e.message).slice(0, 120));
  }

  /* ---------- 设置页截图 ---------- */
  // 把设置页切到前台，否则栗亥鸟会以为页面不可见而不探头
  await cdp.send('Target.activateTarget', { targetId: controller });
  await sleep(300);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1540, deviceScaleFactor: 1, mobile: false }, ctrl);
  await sleep(600);
  const shot4 = await cdp.send('Page.captureScreenshot', { format: 'png' }, ctrl);
  fs.writeFileSync(path.join(SHOTS, 'options.png'), Buffer.from(shot4.data, 'base64'));

  /* ---------- 交互细节 ---------- */
  const ctrlEval = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, ctrl);
    return r.exceptionDetails ? null : r.result.value;
  };

  /* ---------- 栗亥鸟 ---------- */
  // Exercise the real scrollable layout; wave starts after the bird reaches the edge and pauses.
  await cdp.send('Emulation.setDeviceMetricsOverride', {width:1280,height:820,deviceScaleFactor:1,mobile:false}, ctrl);
  const startY = await ctrlEval('window.scrollY');
  await ctrlEval('window.scrollTo(0, window.scrollY > 200 ? 0 : 398)');
  const greeted = await ctrlEval(`new Promise(resolve => {
    const deadline = performance.now() + 5000;
    function observe() {
      const bird = document.querySelector('#imt-mascot .mascot');
      const canvas = bird?.querySelector('canvas');
      if (bird?.dataset.stage === 'wave' && canvas?.width === 252 &&
          bird.dataset.side && document.querySelector('.mascot-bubble.show') &&
          getComputedStyle(bird).opacity > 0.9) return resolve(true);
      if (performance.now() >= deadline) return resolve(false);
      requestAnimationFrame(observe);
    } observe();
  })`);
  check('实际滚动后栗亥鸟探到卡边并挥爪', !!greeted && await ctrlEval('window.scrollY') !== startY);
  const shotMascot = await cdp.send('Page.captureScreenshot', { format: 'png' }, ctrl);
  fs.writeFileSync(path.join(SHOTS, 'options-mascot.png'), Buffer.from(shotMascot.data, 'base64'));
  await cdp.send('Emulation.setDeviceMetricsOverride', {width:1000,height:1540,deviceScaleFactor:1,mobile:false}, ctrl);
  await ctrlEval(`window.scrollTo(0, 0)`);
  await sleep(400);

  const noSelect = await ctrlEval(`getComputedStyle(document.body).userSelect`);
  check('界面文字不可选中', noSelect === 'none', String(noSelect));

  const inputSelect = await ctrlEval(`getComputedStyle(document.querySelector('textarea')).userSelect`);
  check('输入框仍可选中文本', inputSelect === 'text', String(inputSelect));

  const rangeSelect = await ctrlEval(`getComputedStyle(document.querySelector('input[type=range]')).userSelect`);
  check('滑杆不触发文字选中', rangeSelect === 'none', String(rangeSelect));

  const anchor = await ctrlEval(`(() => {
    const s = document.querySelector('.section');
    const r = s.getBoundingClientRect();
    return { x: r.left + r.width * 0.5, y: r.top + 40 };
  })()`);
  if (anchor) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: anchor.x, y: anchor.y }, ctrl);
    await sleep(350);
  }
  const tilt = await ctrlEval(`getComputedStyle(document.querySelector('.section')).transform`);
  check('卡片 3D 倾斜生效', !!tilt && tilt !== 'none', String(tilt).slice(0, 40));

  /* ---------- 自定义下拉 ---------- */
  await ctrlEval(`document.querySelector('#targetLang-btn').click()`);
  await sleep(320);
  const open1 = await ctrlEval(openMenuCheck('targetLang-btn'));
  const optCount = await ctrlEval(`document.querySelectorAll('#targetLang-btn-panel .cselect-option').length`);
  check('自定义下拉可展开', !!open1 && optCount > 5, `open=${open1} options=${optCount}`);

  const shotSel = await cdp.send('Page.captureScreenshot', { format: 'png' }, ctrl);
  fs.writeFileSync(path.join(SHOTS, 'options-select.png'), Buffer.from(shotSel.data, 'base64'));

  await ctrlEval(`document.querySelectorAll('.cselect-option')[2].click()`);
  await sleep(350);
  const picked = await ctrlEval(`document.querySelector('#targetLang').value`);
  const saved = await ctrlEval(`(async () => (await chrome.storage.sync.get('targetLang')).targetLang)()`);
  check('下拉切换写入原生 select 与设置', picked === 'en' && saved === 'en', `${picked} / ${saved}`);

  // 切回简体中文，避免污染后续状态
  await ctrlEval(`document.querySelector('#targetLang-btn').click()`);
  await sleep(260);
  await ctrlEval(`document.querySelectorAll('.cselect-option')[0].click()`);
  await sleep(300);
  const back = await ctrlEval(`document.querySelector('#targetLang').value`);
  check('下拉可切回简体中文', back === 'zh-CN', String(back));
  // 等这次写回落盘，避免把 'en' 留给下一次运行
  await sleep(700);
  const finalLang = await extEval(`(async () => (await chrome.storage.sync.get('targetLang')).targetLang)()`);
  check('结束时语言已复位', finalLang === 'zh-CN', String(finalLang));

  check('设置页开关显示栗亥鸟', await extEval("document.getElementById('mascotOn').closest('label').textContent.trim()") === '显示栗亥鸟');
  await extEval("document.getElementById('mascotOn').click()");
  check('关闭栗亥鸟后设置页移除角色', await extEval("!document.getElementById('mascotOn').checked && !document.getElementById('imt-mascot')"));
  for (const id of OFFLINE ? ['mock', 'openai'] : ['transmart', 'bing', 'mock', 'openai']) {
    await extEval(`document.querySelector('.provider[data-id="${id}"]').click(); document.getElementById('btnTest').click()`);
    await waitFor(() => extEval("!document.getElementById('btnTest').disabled && / ms · /.test(document.getElementById('testResult').textContent)"), 10000, id);
    const outcome = await extEval("({ text: document.getElementById('testResult').textContent, success: document.getElementById('testResult').classList.contains('ok') })");
    check('设置页当前通道 ' + id, outcome.success === ['bing', 'mock'].includes(id), outcome.text);
  }

  /* ---------- 汇总 ---------- */
  const failed = results.filter((r) => !r.ok);
  console.log('\n================ 结果 ================');
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}`);
  console.log(`通过 ${results.length - failed.length}/${results.length}`);
  console.log('截图目录: ' + SHOTS);

  clearTimeout(watchdog);
  cleanup();
  await sleep(400);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('测试异常:', e);
  cleanup();
  process.exit(1);
});

