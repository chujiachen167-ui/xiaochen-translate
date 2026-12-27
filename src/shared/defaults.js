/* 全局默认配置与常量。以普通脚本形式加载，content script / popup / options 共用。 */
(function (g) {
  'use strict';

  const LANGUAGES = [
    { code: 'zh-CN', label: '简体中文', en: 'Simplified Chinese' },
    { code: 'zh-TW', label: '繁體中文', en: 'Traditional Chinese' },
    { code: 'en', label: 'English', en: 'English' },
    { code: 'ja', label: '日本語', en: 'Japanese' },
    { code: 'ko', label: '한국어', en: 'Korean' },
    { code: 'fr', label: 'Français', en: 'French' },
    { code: 'de', label: 'Deutsch', en: 'German' },
    { code: 'es', label: 'Español', en: 'Spanish' },
    { code: 'ru', label: 'Русский', en: 'Russian' },
    { code: 'pt', label: 'Português', en: 'Portuguese' },
    { code: 'it', label: 'Italiano', en: 'Italian' },
    { code: 'ar', label: 'العربية', en: 'Arabic' },
    { code: 'vi', label: 'Tiếng Việt', en: 'Vietnamese' },
    { code: 'th', label: 'ไทย', en: 'Thai' }
  ];

  const PROVIDERS = [
    {
      id: 'transmart',
      label: '腾讯交互翻译',
      tag: '需自备 Client Key',
      needsKey: true
    },
    {
      id: 'bing',
      label: 'Microsoft 翻译',
      tag: '免费 · 免密钥',
      needsKey: false
    },
    {
      id: 'openai',
      label: '大模型 API',
      tag: '云端或本地模型',
      needsKey: true
    },
    {
      id: 'mock',
      label: '本地假翻译',
      tag: '调试用',
      needsKey: false
    }
  ];

  const PALETTES = {
    gold:    { name: '暖金',   paper: '#FFE69D', text: '#241C12', sweep: '#EEA23E' },
    sakura:  { name: '樱花粉', paper: '#FFC9DF', text: '#49152E', sweep: '#F174A9' },
    apricot: { name: '杏橙',   paper: '#FFCFAB', text: '#432317', sweep: '#F49C61' },
    mint:    { name: '薄荷绿', paper: '#AFEBC9', text: '#12382B', sweep: '#56C797' },
    aqua:    { name: '海盐青', paper: '#A4E9EB', text: '#10373B', sweep: '#48C2C7' },
    sky:     { name: '晴空蓝', paper: '#BDD9FF', text: '#162E54', sweep: '#77ACF2' },
    iris:    { name: '鸢尾紫', paper: '#DCCBFF', text: '#33204A', sweep: '#AC8CE7' }
  };

  const DEFAULTS = {
    schema: 1,
    targetLang: 'zh-CN',
    provider: 'bing',
    allowFallback: true,
    openai: {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-flash',
      temperature: 0.2
    },
    autoSites: [],
    autoTranslateAll: false,
    style: 'muted',
    fontScale: 1,
    translateButtons: false,
    uiTerms: true,
    narrowFirst: true,
    selectionTranslate: true,
    hoverTranslate: false,
    inputTranslate: false,
    selectionPalette: 'gold',
    mascot: true,
    excludeSelectors: '',
    youtube: {
      autoStart: true,
      hideNative: true,
      autoEnableCC: true,
      fontSize: 26,
      bottom: 13
    }
  };

  function isPlainObject(v) {
    return v && typeof v === 'object' && !Array.isArray(v);
  }

  function deepMerge(base, patch) {
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    if (!isPlainObject(patch)) return out;
    for (const k of Object.keys(patch)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const pv = patch[k];
      if (pv === undefined) continue;
      out[k] = isPlainObject(pv) && isPlainObject(out[k]) ? deepMerge(out[k], pv) : pv;
    }
    if (base===DEFAULTS && patch.imtManualFirstVideo===true && typeof patch.youtube?.autoStart!=='boolean') {
      out.youtube={...out.youtube,autoStart:false};
    }
    if (out.openai && Object.hasOwn(out.openai, 'apiKey')) {
      out.openai = { ...out.openai };
      delete out.openai.apiKey;
    }
    if (Object.hasOwn(base, 'style') && out.style !== 'gradual') out.style = 'muted';
    if (Object.hasOwn(base, 'selectionPalette') && !Object.hasOwn(PALETTES, out.selectionPalette)) out.selectionPalette = 'gold';
    return out;
  }

  function langLabel(code) {
    const hit = LANGUAGES.find((l) => l.code === code);
    return hit ? hit.label : code;
  }

  function langEnglish(code) {
    const hit = LANGUAGES.find((l) => l.code === code);
    return hit ? hit.en : code;
  }

  // A settings write in another tab is not a request to send the current
  // document to a model or to move local data to another provider.
  g.IMT_PAUSE_TRANSLATION = (previous,next,changes={}) => {
    if (!previous || !next) return false;
    if (previous.provider !== next.provider) return true;
    return next.provider==='openai' && !!(changes.imtModelKeyGeneration || changes.openaiKeyChanged ||
      previous.openai?.baseUrl!==next.openai?.baseUrl || previous.openai?.model!==next.openai?.model);
  };

  g.IMT_PALETTES = PALETTES;
  g.IMT_DEFAULTS = DEFAULTS;
  g.IMT_LANGUAGES = LANGUAGES;
  g.IMT_PROVIDERS = PROVIDERS;
  g.IMT_LANG_LABEL = langLabel;
  g.IMT_LANG_EN = langEnglish;
  g.IMT_MERGE = deepMerge;
})(globalThis);
