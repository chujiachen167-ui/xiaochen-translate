/* 翻译通道适配层：每个通道暴露 translate(texts, targetLang, config) -> string[] */

const LANG_NAMES = {
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  ru: 'Russian',
  pt: 'Portuguese',
  it: 'Italian',
  ar: 'Arabic',
  vi: 'Vietnamese',
  th: 'Thai'
};

const TRANSMART_LANG = {
  'zh-CN': 'zh',
  'zh-TW': 'zh-TW',
  en: 'en',
  ja: 'ja',
  ko: 'ko',
  fr: 'fr',
  de: 'de',
  es: 'es',
  ru: 'ru',
  pt: 'pt',
  it: 'it',
  ar: 'ar',
  vi: 'vi',
  th: 'th'
};

const BING_LANG = {
  'zh-CN': 'zh-Hans',
  'zh-TW': 'zh-Hant',
  en: 'en',
  ja: 'ja',
  ko: 'ko',
  fr: 'fr',
  de: 'de',
  es: 'es',
  ru: 'ru',
  pt: 'pt',
  it: 'it',
  ar: 'ar',
  vi: 'vi',
  th: 'th'
};

async function readError(res) {
  try {
    const t = await res.text();
    return `HTTP ${res.status} ${t.slice(0, 160)}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/* ---------------- 腾讯交互翻译（免费） ---------------- */

const TRANSMART_URL = 'https://transmart.qq.com/api/imt';

async function transmart(texts, target, cfg, signal) {
  const { transmartClientKey } = await chrome.storage.local.get('transmartClientKey');
  if (!transmartClientKey) throw new Error('请在设置页填写腾讯 Client Key');
  const res = await fetch(TRANSMART_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      header: { fn: 'auto_translation', client_key: transmartClientKey },
      type: 'plain',
      model_category: 'normal',
      source: { lang: 'auto', text_list: texts },
      target: { lang: TRANSMART_LANG[target] || 'zh' }
    }),
    signal
  });
  if (!res.ok) throw new Error(await readError(res));
  const data = await res.json();
  const out = data && data.auto_translation;
  if (!Array.isArray(out)) throw new Error('腾讯翻译返回格式异常');
  if (out.length !== texts.length || out.some(s => typeof s !== 'string' || !s.trim())) throw new Error('腾讯返回的字幕不完整');
  return out;
}

/* ---------------- Microsoft / Bing（免费） ---------------- */

let bingAuth = null;

let tokenRequest = null;

function bingToken(signal) {
  if (bingAuth && Date.now() < bingAuth.expire) return Promise.resolve(bingAuth);
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (!tokenRequest) {
    const controller = new AbortController();
    const entry = {controller,waiters:0};
    entry.promise = fetchBingToken(controller.signal).finally(() => {
      if (tokenRequest === entry) tokenRequest = null;
    });
    tokenRequest = entry;
  }
  const entry=tokenRequest;
  entry.waiters++;
  return new Promise((resolve,reject)=>{
    let settled=false;
    function finish(callback,value) {
      if (settled) return;
      settled=true;
      signal?.removeEventListener('abort',cancel);
      entry.waiters--;
      if (!entry.waiters && tokenRequest===entry) {
        tokenRequest=null;
        entry.controller.abort();
      }
      callback(value);
    }
    function cancel() {finish(reject,signal.reason);}
    signal?.addEventListener('abort',cancel,{once:true});
    entry.promise.then(auth=>finish(resolve,auth),err=>finish(reject,err));
  });
}

async function fetchBingToken(signal) {
  const res = await fetch('https://www.bing.com/translator', {
    headers: { 'accept-language': 'en-US,en;q=0.9' },
    credentials: 'include',
    signal
  });
  if (!res.ok) throw new Error(await readError(res));
  const html = await res.text();
  const helper = html.match(/params_AbusePreventionHelper\s*=\s*\[([^\]]+)\]/);
  const ig = html.match(/IG:"([^"]+)"/);
  if (!helper || !ig) throw new Error('无法获取 Bing 翻译令牌（页面结构变化）');
  const parts = helper[1].split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
  const key = parts[0];
  const token = parts[1];
  const ttl = Number(parts[2]) || 3600000;
  bingAuth = { key, token, ig: ig[1], expire: Date.now() + Math.min(ttl, 8 * 60 * 1000) };
  return bingAuth;
}

async function bingOne(text, target, auth, signal) {
  const body = new URLSearchParams({
    fromLang: 'auto-detect',
    to: BING_LANG[target] || 'zh-Hans',
    text,
    token: auth.token,
    key: auth.key
  });
  const res = await fetch(
    `https://www.bing.com/ttranslatev3?isVertical=1&&IG=${auth.ig}&IID=translator.5028.1`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      credentials: 'include',
      signal
    }
  );
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) bingAuth = null;
    throw new Error(await readError(res));
  }
  const data = await res.json();
  const text2 = data && data[0] && data[0].translations && data[0].translations[0] && data[0].translations[0].text;
  if (!text2) throw new Error('Bing 返回空结果');
  return text2;
}

async function bing(texts, target, cfg, signal) {
  const out = [];
  const auth = await bingToken(signal);
  for (let i = 0; i < texts.length; i += 3) {
    out.push(...await Promise.all(texts.slice(i, i + 3).map(text => bingOne(text, target, auth, signal))));
  }
  return out;
}

/* ---------------- Google 翻译（免费，部分网络不可达） ---------------- */

async function google(texts, target, cfg, signal) {
  const out = [];
  for (const text of texts) {
    const url =
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&dj=1&tl=' +
      encodeURIComponent(target) +
      '&q=' +
      encodeURIComponent(text);
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    const joined = (data.sentences || []).map((s) => s.trans || '').join('');
    if (!joined) throw new Error('Google 返回空译文');
    out.push(joined);
  }
  return out;
}

/* ---------------- OpenAI 兼容大模型 ---------------- */

function buildPrompt(texts, target) {
  const name = LANG_NAMES[target] || target;
  const system = [
    `You are a professional translation engine. Translate every segment into ${name}.`,
    'Output STRICT JSON only: {"t":["...","..."]} with exactly one string per input segment, in the same order.',
    'Rules:',
    '- Keep numbers, code, URLs, file paths, model names and product names accurate.',
    '- Never add explanations, notes, quotes or markdown fences.',
    '- Preserve the original tone and formatting; do not merge or split segments.',
    `- If a segment is already in ${name}, return it unchanged.`,
    '- Any surrounding HTML tags or placeholders in a segment must be kept as-is.'
  ].join('\n');
  return { system, user: JSON.stringify(texts) };
}

function extractJSON(raw) {
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  const tryParse = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  let obj = tryParse(body.trim());
  if (!obj) {
    const s = body.indexOf('{');
    const e = body.lastIndexOf('}');
    if (s >= 0 && e > s) obj = tryParse(body.slice(s, e + 1));
  }
  return obj;
}

function pickArray(obj) {
  if (!obj) return null;
  if (Array.isArray(obj)) return obj;
  for (const k of ['t', 'translations', 'result', 'results', 'data']) {
    if (Array.isArray(obj[k])) return obj[k];
  }
  return null;
}

async function openai(texts, target, cfg, signal) {
  const base = String(cfg.baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('未填写 API 地址');
  if (!cfg.apiKey && !/localhost|127\.0\.0\.1/.test(base)) throw new Error('未填写 API Key');
  const { system, user } = buildPrompt(texts, target);
  const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: cfg.model || 'deepseek-chat',
      temperature: typeof cfg.temperature === 'number' ? cfg.temperature : 0.2,
      stream: false,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    }),
    signal
  });
  if (!res.ok) throw new Error(await readError(res));
  const data = await res.json();

  const raw = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  const arr = pickArray(extractJSON(raw));
  if (arr) {
    if (arr.length !== texts.length || arr.some(value => typeof value !== 'string' || !value.trim())) {
      throw new Error('大模型没有逐条返回完整译文');
    }
    return arr;
  }
  // 最后兜底：按行拆分
  const lines = String(raw || '')
    .split('\n')
    .map((s) => s.replace(/^\s*\d+[.、)]\s*/, '').trim())
    .filter(Boolean);
  if (lines.length === texts.length) return lines;
  throw new Error('大模型返回内容无法解析为译文数组');
}

/* ---------------- 调试用 ---------------- */

async function mock(texts) {
  return texts.map((t) => '[译] ' + t);
}

export const PROVIDERS = {
  transmart: {
    id: 'transmart',
    label: '腾讯交互翻译',
    batch: 16,
    maxChars: 4000,
    free: true,
    translate: transmart
  },
  bing: {
    id: 'bing',
    label: 'Microsoft 翻译',
    batch: 1,
    maxChars: 1500,
    free: true,
    translate: bing
  },
  google: {
    id: 'google',
    label: 'Google 翻译',
    batch: 1,
    maxChars: 1500,
    free: true,
    translate: google
  },
  openai: {
    id: 'openai',
    label: '大模型 API',
    batch: 10,
    maxChars: 3200,
    free: false,
    translate: openai
  },
  mock: {
    id: 'mock',
    label: '本地假翻译',
    batch: 32,
    maxChars: 8000,
    free: true,
    translate: mock
  }
};

export const FALLBACKS = {
  transmart: ['bing', 'google'],
  bing: ['transmart', 'google'],
  google: ['transmart', 'bing'],
  openai: [],
  mock: []
};
