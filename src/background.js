/* 后台：翻译调度、批量合并、缓存、通道降级。 */

import { PROVIDERS, FALLBACKS, modelEndpoint, modelOptions } from './providers.js';
import * as cacheStore from './cache.js';
import {readingSession,installReadingCleanup} from './reading-session.js';

installReadingCleanup();

const MAX_PARALLEL = 2;
const inflight = new Map();
// IndexedDB can be unavailable in temporary or restricted profiles. Keep
// only a bounded number of failed image cache writes in worker memory.
const imageFallback = new Map();
function rememberImages(rows){
  for(const {k,v} of rows){
    if(v?.length<=1200)imageFallback.set(k,v);
    if(imageFallback.size>256)imageFallback.delete(imageFallback.keys().next().value);
  }
}
let cacheGeneration = 0;
const failures = new Map();
const captionRetryAfter = new Map();
const CAPTION_FALLBACK_MS = 1600;
const RETRY_DELAY_MS = 30000;
const providerTimeout = id => id === 'openai' ? 30000 : 7000;
let migration;

// Only trusted extension pages can access local credentials. Other tabs get
// invalidation names, never storage values. Older browsers retain onChanged.
const privateLocal = restrictLocalAccess();
async function restrictLocalAccess() {
  if (!chrome.storage?.local?.setAccessLevel) return false;
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    return true;
  } catch {
    console.warn('[imt] 当前浏览器不支持限制本地存储访问');
    return false;
  }
}

async function broadcastChanges(keys) {
  if (!(await privateLocal)) return;
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id == null) continue;
    // Browser pages and tabs opened before an update may lack a listener.
    chrome.tabs.sendMessage(tab.id, { type: 'imt:local-changed', keys }).catch(() => {});
  }
}

function modelKey(endpoint) {
  return 'imtModel:' + endpoint.url;
}

// Move v1.20.0 credentials once. A failed local write leaves the original intact.
async function migrateKey() {
  await privateLocal;
  const { openai } = await chrome.storage.sync.get('openai');
  if (!openai || (!openai.baseUrl && !Object.hasOwn(openai, 'apiKey'))) return;
  let endpoint;
  try {
    endpoint = modelEndpoint(openai.baseUrl);
  } catch {
    // Never attach a secret to a replacement address. Keep an inaccessible
    // local backup of invalid legacy settings until the user can reconfigure.
    await chrome.storage.local.set({ imtLegacyModel: openai });
  }
  if (endpoint && !Object.hasOwn(openai, 'apiKey')) return;
  if (endpoint && openai.apiKey) {
    const key = modelKey(endpoint);
    const stored = await chrome.storage.local.get(key);
    if (!stored[key]) await chrome.storage.local.set({ [key]: openai.apiKey });
  }
  const current = await chrome.storage.sync.get('openai');
  if (current.openai && current.openai.baseUrl === openai.baseUrl && current.openai.apiKey === openai.apiKey) {
    delete current.openai.apiKey;
    if (!endpoint) current.openai.baseUrl = '';
    await chrome.storage.sync.set({ openai: current.openai });
  }
}

function ensureMigration() {
  migration ??= migrateKey().catch(error => {
    migration = null;
    throw error;
  });
  return migration;
}

async function keySettings(msg, sender) {
  const page = sender.url?.split(/[?#]/)[0];
  const options = page === chrome.runtime.getURL('src/options.html');
  if (!options && (msg.type !== 'imt:key-status' || page !== chrome.runtime.getURL('src/popup.html'))) {
    throw new Error('请在扩展设置中管理密钥');
  }
  await ensureMigration();
  const address = msg.baseUrl === undefined
    ? (await chrome.storage.sync.get('openai')).openai?.baseUrl ?? 'https://api.deepseek.com/v1'
    : msg.baseUrl;
  if (!address && (await chrome.storage.local.get('imtLegacyModel')).imtLegacyModel) {
    throw new Error('旧地址或密钥已隔离在本机，请重新填写合法接口和密钥');
  }
  const endpoint = modelEndpoint(address);
  const key = modelKey(endpoint);
  if (msg.type === 'imt:key-save') {
    if (typeof msg.apiKey !== 'string') throw new Error('请检查密钥');
    const value = msg.apiKey.trim();
    if (value) await chrome.storage.local.set({ [key]: value });
    else await chrome.storage.local.remove(key);
    failures.delete(endpoint.url);
    await chrome.storage.local.set({ imtModelKeyGeneration: crypto.randomUUID() });
  }
  const stored = await chrome.storage.local.get(key);
  return { ok: true, hasKey: Boolean(stored[key]), local: endpoint.local };
}

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local') {
    const keys = ['imtCacheGeneration', 'transmartClientKey', 'imtModelKeyGeneration'].filter(key => changes[key]);
    if (keys.length) broadcastChanges(keys).catch(() => {});
  }
  if (area === 'local' && changes.transmartClientKey) {
    failures.delete('transmart');
    captionRetryAfter.delete('transmart');
  }
  if (area === 'sync' && changes.openai?.newValue?.apiKey) {
    migration = null;
    ensureMigration().catch(() => console.warn('[imt] 密钥迁移待重试'));
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('imt:')) return;
  handle(msg, sender)
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

chrome.runtime.onInstalled.addListener(details => {
  // Give first-time users a chance to see the destination and backup choices
  // before captions are sent. Do not change upgrades or synced preferences.
  if(details?.reason==='install'){
    chrome.storage.sync.get(null).then(prefs=>{
      // Use a separate default marker so a concurrent explicit choice cannot
      // be overwritten by the asynchronous install handler.
      if(!Object.keys(prefs).length)return chrome.storage.sync.set({imtManualFirstVideo:true});
    }).catch(()=>console.warn('[imt] 无法初始化首次使用的字幕偏好'));
  }
  ensureMigration().catch(() => console.warn('[imt] 密钥迁移待重试'));
  cacheStore.prune().catch(() => {});
});

chrome.commands.onCommand.addListener(async (command) => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) return;
    const type = command === 'toggle-subtitle' ? 'imt:set-yt' : 'imt:toggle-page';
    await chrome.tabs.sendMessage(tab.id, { type, toggle: true }, {frameId:0});
  } catch (e) {
    /* 页面可能不允许注入，忽略 */
  }
});

// The browser supplies the sender's tab and document identity. The frame may
// only register itself, and only this tab's top document may send player commands.
async function embedMessage(msg,sender) {
  const tab=sender.tab?.id;
  if (tab==null || sender.id!==chrome.runtime.id) return {ok:false};
  if (msg.type==='imt:embed-register') {
    if (!(sender.frameId>0) || !sender.documentId || !sender.url) return {ok:false};
    const url=new URL(sender.url);
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)youtube(?:-nocookie)?\.com$/i.test(url.hostname) ||
        !url.pathname.startsWith('/embed/')) return {ok:false};
    return chrome.tabs.sendMessage(tab,{type:'imt:embed-known',frame:sender.frameId,
      doc:sender.documentId,remove:!!msg.remove},{frameId:0});
  }
  if (sender.frameId!==0 || typeof msg.doc!=='string' ||
      !['imt:get-state','imt:set-yt','imt:seek-caption'].includes(msg.action)) return {ok:false};
  const payload={type:'imt:embed-request',action:msg.action,review:msg.review===true,
    on:typeof msg.on==='boolean'?msg.on:undefined,id:msg.id};
  return chrome.tabs.sendMessage(tab,payload,{documentId:msg.doc}).catch(()=>({missing:true}));
}

// A cross-origin CDN image may display in the tab but taint its canvas.
// Only accept a request from this extension's top-frame content script.
// Read a bounded public raster, never send cookies or follow redirects.
async function readPageImage({url},sender) {
  if(sender.id!==chrome.runtime.id || sender.tab?.id==null || sender.frameId!==0 ||
      !/^https?:/.test(sender.url||'') || typeof url!=='string' || url.length>8192) return {ok:false};
  const source=new URL(url);
  if (!/^https?:$/.test(source.protocol) || source.username || source.password) return {ok:false};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),14000);
  const limit=14*1024*1024;
  try {
    const res=await fetch(source.href,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
      cache:'force-cache',signal:controller.signal});
    const mime=res.headers.get('content-type')?.split(';')[0]?.toLowerCase().trim();
    if(!res.ok || !['image/png','image/jpeg','image/webp','image/bmp'].includes(mime) ||
        Number(res.headers.get('content-length'))>limit || !res.body) return {ok:false};
    const reader=res.body.getReader();
    let size=0;
    const parts=[];
    while(true) {
      const {value,done}=await reader.read();
      if(done)break;
      if((size+=value.length)>limit) return {ok:false};
      for(let i=0;i<value.length;i+=24576)
        parts.push(String.fromCharCode(...value.subarray(i,i+24576)));
    }
    return {ok:true,mime,bytes:btoa(parts.join(''))};
  } catch { return {ok:false}; }
  finally {clearTimeout(timer);controller.abort();}
}

// The worker only starts the extension's private OCR document. Each top frame
// then owns a separate runtime port, so changing pages also cancels its OCR.
let startingLens;
async function prepareLens(sender) {
  if (sender.id!==chrome.runtime.id || sender.frameId!==0 || sender.tab?.id==null ||
      !/^https?:/.test(sender.url||'')) return {ok:false};
  if (!chrome.offscreen?.createDocument || !chrome.runtime.getContexts)
    return {ok:false,error:'浏览器未提供后台识别，请更新浏览器并重新加载扩展。'};
  if (!startingLens) {
    startingLens=(async()=>{
      const url=chrome.runtime.getURL('src/reader/lens.html');
      const docs=await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[url]});
      if (!docs.length) await chrome.offscreen.createDocument({
        url,reasons:['WORKERS','BLOBS'],
        justification:'在本机读取漫画气泡并生成可移除的译文层。'
      });
    })().finally(()=>{startingLens=null;});
  }
  try { await startingLens;return {ok:true}; }
  catch { return {ok:false,error:'后台识别组件启动失败，请重新加载扩展后刷新网页。'}; }
}

async function handle(msg, sender) {
  switch (msg.type) {
    case 'imt:prepare-ocr':
      return prepareLens(sender);
    case 'imt:reading-session':
      return readingSession(msg,sender);
    case 'imt:read-page-image':
      return readPageImage(msg,sender);
    case 'imt:embed-register':
    case 'imt:embed-relay':
      return embedMessage(msg,sender);
    case 'imt:key-save':
    case 'imt:key-status':
      return keySettings(msg, sender);
    case 'imt:ping':
      return { ok: true };
    case 'imt:translate':
      {
        let result;
        try { result = await translateBatch(msg); }
        catch (err) {
          if (msg.purpose!=='image') throw err;
          return {ok:false,issue:imageIssue(err),error:'图片翻译未完成'};
        }
        console.info('[imt] provider=%s cached=%d fresh=%d ms=%d ok=%s', result.provider, result.cached, result.fresh, result.ms, result.ok);
        return result;
      }
    case 'imt:cache-lookup':
      return translateBatch(msg, true);
    case 'imt:caption-benchmark':
      if (msg.config?.provider === 'openai' && msg.allowPaid !== true) throw new Error('请确认参与大模型测试');
      return captionBenchmark(msg.config);
    case 'imt:test':
      return testProvider(msg.config);
    case 'imt:cache-stats': {
      const s = await cacheStore.stats();
      return { ok: true, ...s };
    }
    case 'imt:cache-clear':
      cacheGeneration++;
      imageFallback.clear();
      await cacheStore.clearAll();
      await chrome.storage.local.set({imtCacheGeneration: crypto.randomUUID()});
      return { ok: true };
    case 'imt:open-options':
      chrome.runtime.openOptionsPage();
      return { ok: true };
    default:
      return { ok: false, error: '未知消息类型: ' + msg.type };
  }
}

async function normalizeConfig(config) {
  const c = config && typeof config === 'object' ? config : {};
  const openai = { model: 'deepseek-chat', temperature: 0.2, ...c.openai, apiKey: '' };
  if (c.provider === 'openai') {
    await ensureMigration();
    const endpoint = modelEndpoint(openai.baseUrl);
    const key = modelKey(endpoint);
    const stored = await chrome.storage.local.get(key);
    openai.apiKey = stored[key] || '';
    openai.baseUrl = endpoint.url;
  }
  return {
    provider: Object.hasOwn(PROVIDERS, c.provider) ? c.provider : 'bing',
    allowFallback: c.allowFallback !== false,
    targetLang: c.targetLang || 'zh-CN',
    openai
  };
}

// Only fixed labels and numeric status codes may reach an image's on-page UI.
// Provider errors may include the source, a private endpoint or a credential.
function imageIssue(err) {
  const message=String(err?.message||'').split(' / ')[0];
  const code=message.match(/\bHTTP ([45]\d\d)\b/)?.[1];
  if(code) {
    const hint={400:'请求未被接受',401:'认证失败',403:'拒绝访问',404:'接口不存在',
      408:'请求超时',413:'请求过长',429:'请求过频或额度不足'}[code];
    return (hint || (code[0]==='5'?'服务暂不可用':'请求失败'))+'（'+code+'）';
  }
  if(/连续失败/.test(message))return '通道暂时暂停，稍后重试';
  if(/超时|AbortError/.test(message))return '请求超时';
  if(/Client Key/.test(message))return '请在设置中检查腾讯 Client Key';
  if(/API Key/.test(message))return '请在设置中检查 API Key';
  if(/HTTPS|地址/.test(message))return '请在设置中检查接口地址';
  if(/令牌/.test(message))return '无法取得翻译凭据';
  if(/返回|格式|解析|JSON/.test(message))return '没有返回完整译文';
  if(/fetch|network|offline/i.test(message))return '无法连接翻译服务';
  return '翻译请求未完成';
}

async function translateBatch({ texts, target, config, purpose, manualRetry }, cacheOnly = false) {
  const started = Date.now();
  const generation = cacheGeneration;
  const cfg = await normalizeConfig(config);
  cfg.image=purpose==='image';
  const lang = target || cfg.targetLang;
  const list = (Array.isArray(texts) ? texts : []).map((t) => String(t == null ? '' : t));
  const provider = PROVIDERS[cfg.provider];
  let model = '';
  if (cfg.provider === 'openai') {
    const opts=modelOptions(cfg.openai.baseUrl,cfg.openai.model,purpose==='caption');
    const scope = JSON.stringify([cfg.openai.baseUrl, opts.model, cfg.openai.temperature, ...(opts.thinking?[opts.thinking.type]:[])]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
    model = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  }

  const results = new Array(list.length).fill('');
  const keys = list.map((text) => cacheStore.cacheKey({ provider: provider.id, model, target: lang, text }));
  let cachedCount = 0;

  // Storage failures must not prevent an explicitly requested translation.
  // Cache-only lookups still return misses without contacting any service.
  const hits = await cacheStore.getMany(keys).catch(() => new Map());
  const byText = new Map();
  list.forEach((text, i) => {
    const hit = hits.get(keys[i]) || (purpose==='image' && imageFallback.get(keys[i]));
    if (hit) {
      results[i] = hit;
      cachedCount += 1;
    } else if (text.trim()) {
      if (!byText.has(text)) byText.set(text, []);
      byText.get(text).push(i);
    } else {
      results[i] = text;
    }
  });

  if (cacheOnly || !byText.size) {
    return { ok: true, results, cached: cachedCount, fresh: 0, provider: provider.id, ms: Date.now() - started };
  }

  const unique = [...byText.keys()];
  const chunks = chunkTexts(unique, provider.batch, provider.maxChars);
  const sendChunk = async (chunk, probe=false) => {
    const liveCaption = purpose === 'caption';
    const key = JSON.stringify([provider.id, model, lang, chunk, liveCaption, cfg.image, probe, cfg.allowFallback, generation]);
    if (inflight.has(key)) return inflight.get(key);
    const request = translateChunk(provider, chunk, lang, cfg, liveCaption, probe).then(async out => {
      // A fallback translation must never be attributed to the original provider.
      const rows = chunk.map((text, index) => ({
        k: cacheStore.cacheKey({ provider: out.provider, model, target: lang, text }),
        v: out.texts[index]
      })).filter(row=>row.v);
      // Keep this request shareable until IndexedDB has committed its translations.
      if (generation === cacheGeneration) await cacheStore.setMany(rows).catch(() => {
        if (cfg.image && generation===cacheGeneration)rememberImages(rows);
        console.warn('[imt] 译文缓存写入失败');
      });
      return out;
    }).finally(() => inflight.delete(key));
    inflight.set(key, request);
    return request;
  };

  if(cfg.image) {
    // Retain the original indexes even when one request fails. A sparse
    // result is usable for an overlay; never fill a gap with source text.
    const used=new Set();
    let issue='',fresh=0;
    const run=async (chunk,probe=false)=>{
      // Reserve one full provider chain inside the content script's 90s timer.
      if(Date.now()-started>55000){issue||='翻译超时';return;}
      try {
        const out=await sendChunk(chunk,probe);
        used.add(out.provider);
        chunk.forEach((text,i)=>{
          if(!out.texts[i]){issue||='没有返回完整译文';return;}
          fresh++;
          for(const index of byText.get(text))results[index]=out.texts[i];
        });
      } catch(err) {
        issue||=imageIssue(err);
      }
    };
    const failureKey=provider.id==='openai'?cfg.openai.baseUrl:provider.id;
    // With a paused provider a user retry probes a single line first. A
    // failed probe leaves the ordinary backoff in force for the rest.
    if(manualRetry===true && failures.get(failureKey)?.retryAfter>Date.now()){
      const first=chunks[0].shift();
      if(!chunks[0].length)chunks.shift();
      await run([first],true);
    }
    await runPool(chunks,MAX_PARALLEL,chunk=>run(chunk));
    const ok=!!(cachedCount || fresh);
    return {ok,results,cached:cachedCount,fresh,issue,
      provider:[...used].join(',')||provider.id,ms:Date.now()-started};
  }

  try {
    const probe=manualRetry===true && purpose!=='caption' && unique.length===1;
    const outs = await runPool(chunks, provider.id === 'bing' ? 3 : MAX_PARALLEL, chunk=>sendChunk(chunk,probe));

    outs.forEach((out, ci) => {
      chunks[ci].forEach((text, i) => {
        for (const index of byText.get(text)) results[index] = out.texts[i] || text;
      });
    });
    return {
      ok: true,
      results,
      cached: cachedCount,
      fresh: unique.length,
      provider: [...new Set(outs.map(out => out.provider))].join(','),
      ms: Date.now() - started
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), cached: cachedCount, fresh: 0, provider: provider.id, ms: Date.now() - started };
  }
}

function chunkTexts(texts, size, maxChars) {
  const chunks = [];
  let cur = [];
  let chars = 0;
  for (const t of texts) {
    if (cur.length >= size || (chars + t.length > maxChars && cur.length)) {
      chunks.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(t);
    chars += t.length;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

async function runPool(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function translateChunk(provider, texts, target, cfg, liveCaption, probe) {
  const alternatives = cfg.allowFallback ? FALLBACKS[provider.id] || [] : [];
  const chain = [provider, ...alternatives.map(id => PROVIDERS[id])];
  const errors = [];
  for (const candidate of chain) {
    const fastFallback = liveCaption && candidate !== chain[chain.length - 1];
    if (fastFallback && (captionRetryAfter.get(candidate.id) || 0) > Date.now()) continue;
    const failure = failures.get(candidate.id === 'openai' ? cfg.openai.baseUrl : candidate.id);
    if (!liveCaption && failure?.retryAfter > Date.now() && !(probe && candidate === provider)) {
      errors.push(candidate.label + '：连续失败，请稍后重试或在设置中测试通道');
      continue;
    }
    try {
      const normalTimeout = providerTimeout(candidate.id);
      return await translateWithinLimit(candidate, texts, target, cfg, fastFallback ? CAPTION_FALLBACK_MS : normalTimeout, liveCaption);
    } catch (err) {
      if (fastFallback) captionRetryAfter.set(candidate.id, Date.now() + RETRY_DELAY_MS);
      errors.push(candidate.label + '：' + err.message);
    }
  }
  throw new Error(errors.join(' / '));
}

// Keep a long paragraph as one UI/cache entry. Split on sentence boundaries or
// whitespace when possible and never split a UTF-16 pair at the provider limit.
function splitParagraph(text, limit) {
  const parts = [];
  let start = 0;
  while (text.length - start > limit) {
    let end = start + limit;
    const tail = text.slice(start + Math.floor(limit / 2), end);
    const stops = [...tail.matchAll(/[。！？!?]|\.(?=\s)|\n/g)];
    const boundary = stops.at(-1) || [...tail.matchAll(/\s/g)].at(-1);
    if (boundary) end = end - tail.length + boundary.index + 1;
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    parts.push(text.slice(start, end));
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

async function translateWithinLimit(provider, texts, target, cfg, timeout, liveCaption) {
  if (!texts.some(text => text.length > provider.maxChars)) {
    return attempt(provider, texts, target, cfg, timeout, liveCaption);
  }
  const translated = [];
  for (const text of texts) {
    const parts = [];
    for (const part of splitParagraph(text, provider.maxChars)) {
      const source = part.trim();
      if (!source) {
        parts.push(part);
        continue;
      }
      const out = await attempt(provider, [source], target, cfg, timeout, liveCaption);
      const offset = part.indexOf(source);
      parts.push(part.slice(0, offset), out.texts[0], part.slice(offset + source.length));
    }
    translated.push(parts.join(''));
  }
  return { provider: provider.id, texts: translated };
}

async function attempt(provider, texts, target, cfg, timeout = providerTimeout(provider.id), liveCaption = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const failureKey = provider.id === 'openai' ? cfg.openai.baseUrl : provider.id;
  try {
    let out = await provider.translate(texts, target, cfg.openai, controller.signal, cfg.image, liveCaption);
    // Only an exactly aligned response can be partially salvaged. Never
    // shift the next balloon into a missing slot or cache a blank string.
    if (!Array.isArray(out) || out.length !== texts.length) {
      throw new Error('通道未逐条返回有效译文');
    }
    out=out.map(s=>typeof s==='string' && s.trim()?s:'');
    if (cfg.image ? !out.some(Boolean) : !out.every(Boolean)) throw new Error('通道未逐条返回有效译文');
    failures.delete(failureKey);
    captionRetryAfter.delete(provider.id);
    return { texts: out, provider: provider.id };
  } catch (err) {
    if (!liveCaption) {
      const count = (failures.get(failureKey)?.count || 0) + 1;
      const pause=count>=2 || (cfg.image && /\bHTTP 429\b/.test(err.message));
      failures.set(failureKey, { count, retryAfter: pause ? Date.now() + RETRY_DELAY_MS : 0 });
    }
    if (controller.signal.aborted) throw new Error('请求超时（' + (timeout / 1000) + ' 秒）');
    throw err;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function testProvider(config) {
  const cfg = await normalizeConfig(config);
  const provider = PROVIDERS[cfg.provider];
  const started = Date.now();
  try {
    const caption = cfg.provider==='openai' &&
      modelOptions(cfg.openai.baseUrl,cfg.openai.model,true).thinking?.type==='disabled';
    const out = await attempt(provider, ['The quick brown fox jumps over the lazy dog.'], cfg.targetLang, cfg, providerTimeout(provider.id),caption);
    return { ok: true, sample: out.texts[0], caption, provider: out.provider, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), ms: Date.now() - started };
  }
}

async function captionBenchmark(config) {
  const cfg=await normalizeConfig(config);
  if (!['transmart','bing','openai'].includes(cfg.provider)) throw new Error('不支持的测试通道');
  const samples=[
    ['Are you ready?',1],['We have reached the station.',2],['That sounds good.',1],
    ['The train will arrive in a moment.',3],['Look at the next example.',2],['Let us begin.',1]
  ];
  let success=0,onTime=0,failures=0,firstMs=null,maxMs=null;
  for (let i=0;i<samples.length;i++) {
    const [source,seconds]=samples[i];
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),providerTimeout(cfg.provider));
    const start=performance.now();
    try {
      const [text]=await PROVIDERS[cfg.provider].translate([source],'zh-CN',cfg.openai,controller.signal,false,true);
      const ms=Math.round(performance.now()-start);
      if (!text?.trim() || text.trim()===source) throw new Error('未返回译文');
      if (i===0) firstMs=ms;
      maxMs=Math.max(maxMs||0,ms);
      success++;
      if (ms<seconds*1000/3) onTime++;
      failures=0;
    } catch { if (++failures>=2) break; }
    finally { clearTimeout(timeout); }
  }
  return {ok:true,success,onTime,firstMs,maxMs,stopped:failures>=2};
}
