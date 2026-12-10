(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let settings = null;
  let tab = null;
  let state = null;

  function send(msg) {
    return new Promise((resolve) => {
      if (!tab || !tab.id) return resolve(null);
      try {
        chrome.tabs.sendMessage(tab.id, msg, (res) => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(res || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function bg(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) return resolve(null);
        resolve(res || null);
      });
    });
  }

  function setStatus(text, isError) {
    const el = $('status');
    el.textContent = text || '';
    el.classList.toggle('error', !!isError);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (e) {
      return '';
    }
  }

  function providerLabel(id) {
    if (id === 'google') return 'Google 翻译';
    const p = IMT_PROVIDERS.find((x) => x.id === id);
    return p ? p.label : id;
  }

  function fillLangs() {
    const sel = $('selLang');
    sel.innerHTML = '';
    for (const l of IMT_LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.label;
      sel.appendChild(opt);
    }
    sel.value = settings.targetLang;
  }

  function renderSettings() {
    $('providerLabel').textContent = providerLabel(settings.provider);
    const host = state?.host || hostOf(tab?.url);
    const on = !!host && Array.isArray(settings.autoSites) && settings.autoSites.includes(host);
    $('chkAutoSite').checked = on;
    $('chkAutoSite').disabled = !host;
  }

  function renderState() {
    const btn = $('btnPage');
    const enabled = !!(state && state.enabled);
    $('btnPageLabel').textContent = enabled ? '恢复原文' : '翻译此页面';
    btn.classList.toggle('active', enabled);
    const subtitlesOn = !!(state && (state.ytWanted || state.ytEnabled));
    $('subtitleLabel').textContent = subtitlesOn ? '关闭双语字幕' : '开启双语字幕';
    const video = !!state?.videoPage;
    $('selectionHint').hidden = video || settings.selectionTranslate === false;
    const main = video ? $('btnSubtitle') : btn;
    const secondary = video ? btn : $('btnSubtitle');
    if (main.parentNode !== $('mainAction')) {
      $('mainAction').append(main);
      $('secondaryLabel').parentNode.append(secondary);
    }
    main.className = 'primary';
    main.classList.toggle('active', video ? subtitlesOn : enabled);
    secondary.className = 'row-action';
    $('secondaryLabel').textContent = video ? '网页正文' : 'YouTube 双语字幕';
    $('ytCard').hidden = !(state && state.isYouTube);
    renderDelivery(state, subtitlesOn);
  }

  function renderDelivery(snapshot, subtitlesOn) {
    const info=snapshot?.ytDelivery;
    const detail = $('ytDelivery');
    detail.hidden = !subtitlesOn || (!info && !snapshot?.ytCount);
    const coverage = snapshot?.ytCount ? '按时上屏 '+snapshot.ytShown+' / '+snapshot.ytCount+' 句 · 已错过 '+snapshot.ytMissed+' 句' : '';
    if (info) {
      const from = info.cached ? '缓存' : providerLabel(info.provider);
      detail.textContent = coverage + (coverage ? ' · ' : '') + from + ' · 最近上屏 ' + info.delayMs + ' 毫秒';
    } else detail.textContent=coverage;
  }

  function humanBytes(n) {
    if (!n) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  async function loadCache() {
    const res = await bg({ type: 'imt:cache-stats' });
    if (res && res.ok) {
      $('cacheInfo').textContent = `缓存 ${res.count.toLocaleString('zh-CN')} 条 · ${humanBytes(res.bytes)}`;
    } else {
      $('cacheInfo').textContent = '缓存不可用';
    }
  }

  async function init() {
    settings = IMT_MERGE(IMT_DEFAULTS, await chrome.storage.sync.get(null));
    fillLangs();
    if (window.IMT_SELECT) window.IMT_SELECT.enhance($('selLang'));
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = t;
    renderSettings();

    if (!tab) {
      setStatus('无法获取当前标签页');
      $('btnPage').disabled = true;
      return;
    }

    state = await send({ type: 'imt:get-state' });
    if (!state) {
      $('chkAutoSite').disabled = true;
      $('btnPage').disabled = true;
      $('btnSubtitle').disabled = true;
      const url = tab.url || '';
      const internal = /^(chrome|edge|about|devtools|chrome-extension|extension):/i.test(url);
      setStatus(
        internal
          ? '浏览器内置页面无法运行扩展，请切换到普通网页。'
          : '请打开普通网页。如果已经打开，刷新该页后再点插件。'
      );
    } else {
      $('btnPage').disabled = false;
      renderSettings();
      renderState();
    }
    loadCache();
    if (state?.isYouTube) {
      let reading = false;
      const timer = setInterval(async () => {
        if (reading || !(state.ytEnabled || state.ytWanted)) return;
        reading = true;
        try {
          const latest = await send({type: 'imt:get-state'});
          if (latest && (state.ytEnabled || state.ytWanted)) {
            state.ytDelivery = latest.ytDelivery;
            renderDelivery(latest, latest.ytEnabled);
          }
        } finally { reading = false; }
      }, 1000);
      window.addEventListener('pagehide', () => clearInterval(timer), {once:true});
    }
    if (window.IMT_TILT) window.IMT_TILT.scan(document, 1.2);
  }

  $('btnPage').addEventListener('click', async () => {
    if (!state) return;
    const next = !state.enabled;
    $('btnPage').disabled = true;
    const res = await send({ type: 'imt:set-page', on: next });
    $('btnPage').disabled = false;
    if (res && res.ok) {
      state.enabled = !!res.enabled;
      renderState();
      setStatus('');
    } else {
      setStatus('操作失败，请刷新页面后重试。', true);
    }
  });

  $('selLang').addEventListener('change', async (e) => {
    const value = e.target.value;
    settings.targetLang = value;
    await chrome.storage.sync.set({ targetLang: value });
    if (state && state.enabled) {
      await send({ type: 'imt:set-page', on: false });
      await send({ type: 'imt:set-page', on: true });
    }
    setStatus('目标语言已切换为 ' + IMT_LANG_LABEL(value));
  });

  $('chkAutoSite').addEventListener('change', async (e) => {
    const host = state?.host || hostOf(tab?.url);
    if (!host) return;
    const set = new Set(settings.autoSites || []);
    if (e.target.checked) set.add(host);
    else set.delete(host);
    settings.autoSites = [...set];
    await chrome.storage.sync.set({ autoSites: settings.autoSites });
    setStatus(settings.autoSites.includes(host) ? `已加入自动翻译：${host}` : `已取消自动翻译：${host}`);
  });

  $('btnSubtitle').addEventListener('click', async () => {
    if (!state || !state.isYouTube) return;
    const want = !(state.ytWanted || state.ytEnabled);
    const button = $('btnSubtitle');
    button.disabled = true;
    const res = await send({ type: 'imt:set-yt', on: want });
    button.disabled = false;
    if (!res || !res.ok) {
      setStatus(res?.error || '字幕操作失败，请刷新视频页后重试。', true);
      return;
    }
    state.ytEnabled = !!res.enabled;
    state.ytWanted = want;
    renderState();
    if (!want) setStatus('双语字幕已关闭');
    else setStatus(res.enabled ? '双语字幕已开启（如无字幕请先在播放器里打开 CC）' : '等待视频播放器就绪');
  });

  $('btnSettings').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('btnProvider').addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('btnClear').addEventListener('click', async () => {
    await bg({ type: 'imt:cache-clear' });
    setStatus('缓存已清除');
    loadCache();
  });

  init().catch((e) => setStatus('初始化失败：' + (e && e.message), true));
})();
