/* 后台：翻译调度、批量合并、缓存、通道降级。 */

import { PROVIDERS, FALLBACKS } from './providers.js';
import * as cacheStore from './cache.js';

const MAX_PARALLEL = 2;
const inflight = new Map();
let cacheGeneration = 0;
const failures = new Map();
const captionRetryAfter = new Map();
const CAPTION_FALLBACK_MS = 1600;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('imt:')) return;
  handle(msg, sender)
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  cacheStore.prune().catch(() => {});
});

chrome.commands.onCommand.addListener(async (command) => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) return;
    const type = command === 'toggle-subtitle' ? 'imt:set-yt' : 'imt:toggle-page';
    await chrome.tabs.sendMessage(tab.id, { type, toggle: true });
  } catch (e) {
    /* 页面可能不允许注入，忽略 */
  }
});

async function handle(msg) {
  switch (msg.type) {
    case 'imt:ping':
      return { ok: true };
    case 'imt:translate':
      {
        const result = await translateBatch(msg);
        console.info('[imt] provider=%s cached=%d fresh=%d ms=%d ok=%s', result.provider, result.cached, result.fresh, result.ms, result.ok);
        return result;
      }
    case 'imt:cache-lookup':
      return translateBatch(msg, true);
    case 'imt:caption-benchmark':
      return captionBenchmark(msg.config);
    case 'imt:test':
      return testProvider(msg.config);
    case 'imt:cache-stats': {
      const s = await cacheStore.stats();
      return { ok: true, ...s };
    }
    case 'imt:cache-clear':
      cacheGeneration++;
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

function normalizeConfig(config) {
  const c = config && typeof config === 'object' ? config : {};
  const openai = Object.assign(
    { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', temperature: 0.2 },
    c.openai || {}
  );
  return {
    provider: PROVIDERS[c.provider] ? c.provider : 'bing',
    targetLang: c.targetLang || 'zh-CN',
    openai
  };
}

async function translateBatch({ texts, target, config, purpose }, cacheOnly = false) {
  const started = Date.now();
  const generation = cacheGeneration;
  const cfg = normalizeConfig(config);
  const lang = target || cfg.targetLang;
  const list = (Array.isArray(texts) ? texts : []).map((t) => String(t == null ? '' : t));
  const provider = PROVIDERS[cfg.provider];
  const model = cfg.provider === 'openai' ? cfg.openai.model : '';

  const results = new Array(list.length).fill('');
  const keys = list.map((text) => cacheStore.cacheKey({ provider: provider.id, model, target: lang, text }));
  let cachedCount = 0;

  const hits = await cacheStore.getMany(keys);
  const byText = new Map();
  list.forEach((text, i) => {
    const hit = hits.get(keys[i]);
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

  try {
    const outs = await runPool(chunks, provider.id === 'bing' ? 3 : MAX_PARALLEL, async (chunk) => {
      const liveCaption = purpose === 'caption';
      const key = JSON.stringify([provider.id, model, lang, chunk, liveCaption, generation]);
      if (inflight.has(key)) return inflight.get(key);
      const request = translateChunk(provider, chunk, lang, cfg, liveCaption).then(async out => {
        const rows = [];
        chunk.forEach((text, index) => {
          const value = out.texts[index] || text;
          rows.push({ k: cacheStore.cacheKey({ provider: provider.id, model, target: lang, text }), v: value });
          if (out.provider !== provider.id) {
            rows.push({ k: cacheStore.cacheKey({ provider: out.provider, model, target: lang, text }), v: value });
          }
        });
        // Keep this request shareable until IndexedDB has committed its translations.
        if (generation === cacheGeneration) await cacheStore.setMany(rows).catch(() => console.warn('[imt] 译文缓存写入失败'));
        return out;
      }).finally(() => inflight.delete(key));
      inflight.set(key, request);
      return request;
    });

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

async function translateChunk(provider, texts, target, cfg, liveCaption) {
  const chain = [provider, ...(FALLBACKS[provider.id] || []).map((id) => PROVIDERS[id])].filter(Boolean);
  const errors = [];
  for (const candidate of chain) {
    const fastFallback = liveCaption && candidate !== chain[chain.length - 1];
    if (fastFallback && (captionRetryAfter.get(candidate.id) || 0) > Date.now()) continue;
    if (!liveCaption && (failures.get(candidate.id) || 0) >= 2) {
      errors.push(candidate.label + '：连续失败，本次会话已跳过');
      continue;
    }
    try {
      const normalTimeout = liveCaption && candidate.id === 'openai' ? 30000 : 7000;
      return await attempt(candidate, texts, target, cfg, fastFallback ? CAPTION_FALLBACK_MS : normalTimeout, liveCaption);
    } catch (err) {
      if (fastFallback) captionRetryAfter.set(candidate.id, Date.now() + 30000);
      errors.push(candidate.label + '：' + err.message);
    }
  }
  throw new Error(errors.join(' / '));
}

async function attempt(provider, texts, target, cfg, timeout = 7000, liveCaption = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const out = await provider.translate(texts, target, cfg.openai, controller.signal);
    if (!Array.isArray(out) || out.length !== texts.length) throw new Error('通道返回条数与请求不一致');
    failures.delete(provider.id);
    captionRetryAfter.delete(provider.id);
    return { texts: out, provider: provider.id };
  } catch (err) {
    if (!liveCaption) failures.set(provider.id, (failures.get(provider.id) || 0) + 1);
    if (controller.signal.aborted) throw new Error('请求超时（' + (timeout / 1000) + ' 秒）');
    throw err;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function testProvider(config) {
  const cfg = normalizeConfig(config);
  const provider = PROVIDERS[cfg.provider];
  const started = Date.now();
  try {
    const out = await attempt(provider, ['The quick brown fox jumps over the lazy dog.'], cfg.targetLang, cfg);
    return { ok: true, sample: out.texts[0], provider: out.provider, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), ms: Date.now() - started };
  }
}

async function captionBenchmark(config) {
  const cfg=normalizeConfig(config);
  if (!['transmart','bing','openai'].includes(cfg.provider)) throw new Error('不支持的测试通道');
  const samples=[
    ['Are you ready?',1],['We have reached the station.',2],['That sounds good.',1],
    ['The train will arrive in a moment.',3],['Look at the next example.',2],['Let us begin.',1]
  ];
  let success=0,onTime=0,failures=0,firstMs=null,maxMs=null;
  for (let i=0;i<samples.length;i++) {
    const [source,seconds]=samples[i];
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),cfg.provider==='openai'?30000:7000);
    const start=performance.now();
    try {
      const [text]=await PROVIDERS[cfg.provider].translate([source],'zh-CN',cfg.openai,controller.signal);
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
