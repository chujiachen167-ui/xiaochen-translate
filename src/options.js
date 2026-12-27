(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let settings = null;
  let saveTimer = 0;
  let savedTimer = 0;

  const PRESETS = [
    { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
    { label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    { label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
    { label: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' }
  ];

  let initialized = false;
  let saved = {};
  let saving = Promise.resolve();
  let legacyKey = false;
  let keySequence = 0;
  let keyBusy = false;
  let hasTencent = false;
  let modelStatus = null;

  function toastSaved(error = '') {
    const el = $('saveState');
    el.textContent = error || '已保存';
    el.classList.toggle('error', !!error);
    el.classList.add('show');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => el.classList.remove('show'), error ? 6000 : 1400);
  }

  // Save only edited preferences. Leaving an old options tab open must not undo popup edits.
  function persist(immediate) {
    if (!initialized) return Promise.resolve();
    window.IMT_PREVIEW?.(settings);
    clearTimeout(saveTimer);
    if (!immediate) {
      saveTimer = setTimeout(() => persist(true), 320);
      return;
    }
    saving = saving.then(async () => {
      const patch = {};
      for (const key of Object.keys(IMT_DEFAULTS)) {
        if (JSON.stringify(settings[key]) === JSON.stringify(saved[key])) continue;
        if (key === 'openai' && legacyKey) continue;
        patch[key] = settings[key];
      }
      if (!Object.keys(patch).length) return;
      await chrome.storage.sync.set(patch);
      Object.assign(saved, patch);
      toastSaved();
    }).catch(() => toastSaved('未能保存，请重试'));
    return saving;
  }

  function showChannel() {
    const id = settings.provider;
    $('openaiPanel').hidden = id !== 'openai';
    $('transmartPanel').hidden = id !== 'transmart';
    $('fallbackRow').hidden = !['bing', 'transmart'].includes(id);
    $('allowFallback').checked = settings.allowFallback !== false;
    $('fallbackHint').textContent = id === 'bing' ? '依次尝试腾讯（需配置）和 Google。' : '依次尝试 Microsoft 和 Google。';
    $('providerNote').textContent = id === 'openai' ? '只向上方地址发送待译文本。翻译和通道测试可能计费。' :
      id === 'mock' ? '此通道只生成演示文本，不联网。' : '在线翻译会把待译文本发给服务商。通道测试只使用示例句。';
    $('testResult').textContent = '';
  }

  function keyUI() {
    const status = modelStatus;
    const pending = !!$('openaiKey').value.trim();
    $('saveModel').disabled = keyBusy || !pending || !status?.ok || legacyKey;
    $('removeModel').hidden = !status?.hasKey;
    $('removeModel').disabled = keyBusy || legacyKey;
    $('keyState').classList.toggle('error', legacyKey || status?.ok === false);
    $('keyState').textContent = legacyKey ? '旧密钥尚未迁移，原配置已保留。请重新打开设置再试。' :
      !status ? '正在检查地址…' : !status.ok ? status.error || '无法读取密钥状态' :
      pending ? '尚未保存新密钥' : status.hasKey ? '此地址已保存密钥' :
      status.local ? '本机地址，可不填密钥' : '此地址还没有密钥';
    const tencentPending = !!$('transmartKey').value.trim();
    $('saveTencent').disabled = keyBusy || !tencentPending;
    $('removeTencent').hidden = !hasTencent;
    $('removeTencent').disabled = keyBusy;
    $('tencentState').textContent = tencentPending ? '尚未保存新密钥' : hasTencent ? '已保存在本机' : '尚未配置';
  }

  async function refreshKey() {
    const sequence = ++keySequence;
    const baseUrl = $('openaiBase').value.trim();
    modelStatus = null;
    keyUI();
    const status = await chrome.runtime.sendMessage({ type:'imt:key-status', baseUrl })
      .catch(() => ({ ok:false, error:'无法读取密钥状态' }));
    if (sequence !== keySequence || baseUrl !== $('openaiBase').value.trim()) return;
    modelStatus = status;
    keyUI();
  }

  async function saveKey(isModel, remove) {
    const field = $(isModel ? 'openaiKey' : 'transmartKey');
    const apiKey = remove ? '' : field.value.trim();
    const baseUrl = $('openaiBase').value.trim();
    if (keyBusy || (!apiKey && !remove) || (isModel && (legacyKey || !modelStatus?.ok))) return;
    keyBusy = true;
    keyUI();
    field.disabled = true;
    try {
      if (isModel) {
        const res = await chrome.runtime.sendMessage({type:'imt:key-save', baseUrl, apiKey});
        if (!res?.ok) throw new Error();
        if (baseUrl !== $('openaiBase').value.trim()) return;
        ++keySequence;
        modelStatus = res;
      } else {
        if (remove) await chrome.storage.local.remove('transmartClientKey');
        else await chrome.storage.local.set({transmartClientKey: apiKey});
        hasTencent = !!apiKey;
      }
      field.value = '';
      $('testResult').textContent = '';
      toastSaved();
    } catch {
      toastSaved('密钥未能更新，请重试');
    } finally {
      field.disabled = keyBusy = false;
      keyUI();
    }
  }

  /* ---------------- 渲染 ---------------- */

  function renderProviders() {
    const wrap = $('providerList');
    wrap.innerHTML = '';
    const indicator = document.createElement('div');
    indicator.className = 'provider-indicator';
    wrap.appendChild(indicator);

    for (const p of IMT_PROVIDERS) {
      const el = document.createElement('button');
      el.type = 'button';
      el.setAttribute('aria-pressed', String(settings.provider === p.id));
      el.className = 'provider' + (settings.provider === p.id ? ' on' : '');
      el.dataset.id = p.id;

      const radio = document.createElement('span');
      radio.className = 'radio';

      const main = document.createElement('div');
      main.className = 'provider-main';
      const title = document.createElement('div');
      title.className = 'provider-title';
      title.textContent = p.label;
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = p.tag;
      title.appendChild(tag);
      main.append(title);
      el.append(radio, main);

      el.addEventListener('click', () => selectProvider(p.id));
      wrap.appendChild(el);
    }
    requestAnimationFrame(() => syncProviderIndicator(false));
  }

  // 选中块滑动：只在 transform 上做动画，避免 backgroundColor 反复重绘造成的卡顿
  function syncProviderIndicator(animate) {
    const list = $('providerList');
    const indicator = list.querySelector('.provider-indicator');
    const on = list.querySelector('.provider.on');
    if (!indicator || !on) return;
    if (!animate) indicator.style.transition = 'none';
    indicator.style.height = on.offsetHeight + 'px';
    indicator.style.transform = 'translateY(' + on.offsetTop + 'px)';
    if (!animate) {
      requestAnimationFrame(() => {
        indicator.style.transition = '';
      });
    }
  }

  function selectProvider(id) {
    settings.provider = id;
    document.querySelectorAll('.provider').forEach((el) => {
      el.classList.toggle('on', el.dataset.id === id);
      el.setAttribute('aria-pressed', String(el.dataset.id === id));
    });
    syncProviderIndicator(true);
    showChannel();
    persist(true);
  }

  function renderOpenai() {
    const o = settings.openai || {};
    $('openaiBase').value = o.baseUrl || '';
    $('openaiModel').value = o.model || '';
    $('openaiKey').value = '';
    $('openaiTemp').value = String(typeof o.temperature === 'number' ? o.temperature : 0.2);
    $('openaiTempOut').textContent = Number($('openaiTemp').value).toFixed(2);
    showChannel();

    const wrap = $('presets');
    wrap.innerHTML = '';
    for (const preset of PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'preset';
      btn.type = 'button';
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        $('openaiKey').value = '';
        $('openaiBase').value = preset.baseUrl;
        $('openaiModel').value = preset.model;
        refreshKey();
        readOpenai();
        persist(true);
      });
      wrap.appendChild(btn);
    }
  }

  function renderPalettes() {
    const choices = $('paletteChoices');
    choices.replaceChildren();
    for (const [key, palette] of Object.entries(IMT_PALETTES)) {
      const label = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'selectionPalette';
      radio.value = key;
      radio.checked = settings.selectionPalette === key;
      const sample = document.createElement('span');
      sample.textContent = palette.name;
      sample.style.backgroundColor = palette.paper;
      sample.style.color = palette.text;
      label.append(radio, sample);
      choices.append(label);
    }
  }

  function renderAll() {
    renderPalettes();
    const sel = $('targetLang');
    sel.innerHTML = '';
    for (const l of IMT_LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.label;
      sel.appendChild(opt);
    }
    sel.value = settings.targetLang;

    $('fontScale').value = String(settings.fontScale || 1);
    $('fontScaleOut').textContent = Number(settings.fontScale || 1).toFixed(2) + '×';
    $('selectionTranslate').checked = settings.selectionTranslate !== false;
    $('hoverTranslate').checked = settings.hoverTranslate === true;
    $('inputTranslate').checked = settings.inputTranslate === true;
    $('translateButtons').checked = !!settings.translateButtons;
    $('uiTerms').checked = settings.uiTerms!==false;
    $('narrowFirst').checked = settings.narrowFirst!==false;
    $('mascotOn').checked = settings.mascot !== false;
    $('autoAll').checked = !!settings.autoTranslateAll;
    $('autoSites').value = (settings.autoSites || []).join('\n');

    const yt = settings.youtube || {};
    $('ytAutoStart').checked = yt.autoStart !== false;
    $('ytHideNative').checked = yt.hideNative !== false;
    $('ytAutoCC').checked = yt.autoEnableCC !== false;
    $('ytFontSize').value = String(yt.fontSize || 26);
    $('ytFontSizeOut').textContent = String(yt.fontSize || 26);
    $('ytBottom').value = String(yt.bottom || 13);
    $('ytBottomOut').textContent = (yt.bottom || 13) + '%';

    renderProviders();
    renderOpenai();
    renderStyle();
  }

  function renderStyle() {
    const seg = $('styleSeg');
    let thumb = seg.querySelector('.seg-thumb');
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = 'seg-thumb';
      seg.prepend(thumb);
    }
    document.querySelectorAll('#styleSeg button[data-style]').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.style === settings.style);
      btn.setAttribute('aria-pressed', String(btn.dataset.style === settings.style));
    });
    const active = seg.querySelector('button.on');
    if (active) {
      thumb.style.width = active.offsetWidth + 'px';
      thumb.style.transform = 'translateX(' + (active.offsetLeft - 4) + 'px)';
    }
  }

  function readOpenai() {
    // A rejected address must not end up in browser sync, even for a single write.
    const baseUrl = $('openaiBase').value.trim();
    try {
      const url = new URL(baseUrl);
      const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
      const hasCredential = [...url.searchParams.keys()].some(key =>
        /(?:key|token|secret|password|signature|auth|authorization|credential|sig)$/.test(key.toLowerCase().replace(/[^a-z0-9]/g, ''))
      );
      if (legacyKey || hasCredential || url.username || url.password || url.hash ||
          (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) throw new Error();
    } catch {
      toastSaved('地址未更新，仍使用上一次保存的配置');
      return false;
    }
    $('testResult').textContent = '';
    settings.openai = {
      baseUrl,
      model: $('openaiModel').value.trim(),
      temperature: Number($('openaiTemp').value)
    };
    return true;
  }

  /* ---------------- 统计 ---------------- */

  function humanBytes(n) {
    if (!n) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  // 数字滚动：从当前值滚到目标值
  function tickNumber(el, to) {
    cancelAnimationFrame(el._tick);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      el.textContent = to.toLocaleString('zh-CN');
      return;
    }
    const from = Number(String(el.textContent).replace(/[^\d]/g, '')) || 0;
    const duration = 650;
    const t0 = performance.now();
    const frame = (t) => {
      const p = Math.min(1, (t - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(from + (to - from) * eased).toLocaleString('zh-CN');
      if (p < 1) el._tick = requestAnimationFrame(frame);
    };
    el._tick = requestAnimationFrame(frame);
  }

  async function loadCache() {
    const res = await chrome.runtime.sendMessage({ type: 'imt:cache-stats' });
    if (res && res.ok) {
      tickNumber($('cacheCount'), res.count);
      $('cacheInfo').textContent = `条译文 · 约 ${humanBytes(res.bytes)}`;
    } else {
      $('cacheInfo').textContent = '统计不可用';
    }
  }

  /* ---------------- 事件 ---------------- */

  function bind() {
    $('transmartKey').addEventListener('input', keyUI);
    $('openaiKey').addEventListener('input', keyUI);
    $('saveModel').onclick = () => saveKey(true, false);
    $('removeModel').onclick = () => saveKey(true, true);
    $('saveTencent').onclick = () => saveKey(false, false);
    $('removeTencent').onclick = () => saveKey(false, true);
    $('allowFallback').onchange = e => {
      settings.allowFallback = e.target.checked;
      persist(true);
    };
    $('paletteChoices').addEventListener('change', (event) => {
      settings.selectionPalette = event.target.value;
      persist(true);
    });
    $('targetLang').addEventListener('change', (e) => {
      settings.targetLang = e.target.value;
      persist(true);
    });

    $('fontScale').addEventListener('input', (e) => {
      settings.fontScale = Number(e.target.value);
      $('fontScaleOut').textContent = settings.fontScale.toFixed(2) + '×';
      persist();
    });

    for (const key of ['selectionTranslate', 'hoverTranslate', 'inputTranslate', 'translateButtons', 'uiTerms', 'narrowFirst']) {
      $(key).addEventListener('change', (e) => {
        settings[key] = e.target.checked;
        persist(true);
      });
    }

    $('mascotOn').addEventListener('change', (e) => {
      settings.mascot = e.target.checked;
      persist(true);
      if (window.IMT_MASCOT) {
        if (e.target.checked) window.IMT_MASCOT.start();
        else window.IMT_MASCOT.stop();
      }
    });

    $('autoAll').addEventListener('change', (e) => {
      settings.autoTranslateAll = e.target.checked;
      persist(true);
    });

    $('autoSites').addEventListener('input', (e) => {
      settings.autoSites = e.target.value
        .split('\n')
        .map(s => {
          try {
            const site = s.trim();
            return new URL(site.includes('://') ? site : 'https://' + site).hostname.replace(/^www\./, '');
          } catch { return ''; }
        })
        .filter(Boolean);
      persist();
    });

    ['ytAutoStart', 'ytHideNative', 'ytAutoCC'].forEach((id) => {
      $(id).addEventListener('change', () => {
        settings.youtube = Object.assign({}, settings.youtube, {
          autoStart: $('ytAutoStart').checked,
          hideNative: $('ytHideNative').checked,
          autoEnableCC: $('ytAutoCC').checked
        });
        persist(true);
      });
    });

    $('ytFontSize').addEventListener('input', (e) => {
      settings.youtube = Object.assign({}, settings.youtube, { fontSize: Number(e.target.value) });
      $('ytFontSizeOut').textContent = e.target.value;
      persist();
    });

    $('ytBottom').addEventListener('input', (e) => {
      settings.youtube = Object.assign({}, settings.youtube, { bottom: Number(e.target.value) });
      $('ytBottomOut').textContent = e.target.value + '%';
      persist();
    });

    document.querySelectorAll('#styleSeg button[data-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.style = btn.dataset.style;
        renderStyle();
        persist(true);
      });
    });

    $('openaiBase').addEventListener('input', () => {
      $('openaiKey').value = '';
      $('testResult').textContent = '';
      refreshKey();
    });
    for (const id of ['openaiBase', 'openaiModel']) {
      $(id).addEventListener('change', () => {
        readOpenai();
        persist(true);
      });
    }

    $('openaiTemp').addEventListener('input', (e) => {
      $('openaiTempOut').textContent = Number(e.target.value).toFixed(2);
      readOpenai();
      persist();
    });

    $('btnTest').addEventListener('click', async () => {
      const btn = $('btnTest');
      const out = $('testResult');
      const started = performance.now();
      const selected = settings.provider;
      if (selected === 'openai' && $('openaiBase').value.trim() !== settings.openai.baseUrl && !readOpenai()) {
        out.textContent = '请先修正接口地址';
        return;
      }
      if ((selected === 'openai' && $('openaiKey').value.trim()) ||
          (selected === 'transmart' && $('transmartKey').value.trim())) {
        out.className = 'test-result err';
        out.textContent = '请先保存新密钥';
        return;
      }
      const config = { provider: selected, targetLang: settings.targetLang, openai: settings.openai };
      const isCurrent = () => settings.provider === selected && settings.targetLang === config.targetLang &&
        (selected !== 'openai' || (config.openai === settings.openai && config.openai.baseUrl === $('openaiBase').value.trim()));
      btn.disabled = true;
      await persist(true);
      if (!isCurrent()) { btn.disabled = false; return; }
      out.className = 'test-result';
      out.textContent = '测试中…';
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'imt:test',
          config
        });
        if (!isCurrent()) { out.textContent = ''; return; }
        if (res && res.ok) {
          out.className = 'test-result ok';
          out.textContent = (res.caption ? '字幕模式 · ' : '') + res.ms+' ms · '+res.sample
            + (res.caption && res.ms>1800 ? ' · 响应偏慢，逐句字幕可能迟到' : '');
        } else {
          out.className = 'test-result err';
          out.textContent = `${res?.ms ?? Math.round(performance.now() - started)} ms · ${res?.error || '测试失败'}`;
        }
      } catch (e) {
        out.className = 'test-result err';
        if (!isCurrent()) { out.textContent = ''; return; }
        out.textContent = `${Math.round(performance.now() - started)} ms · ${e.message || e}`;
      } finally {
        btn.disabled = false;
      }
    });

    $('btnCaptionBenchmark').addEventListener('click', async () => {
      const button=$('btnCaptionBenchmark'), out=$('captionBenchmarkResult');
      const config=settings.openai;
      const allowPaid = $('includeModel').checked;
      const modelReady = modelStatus?.ok && (modelStatus.hasKey || modelStatus.local)
        && $('openaiBase').value.trim() === config.baseUrl && !$('openaiKey').value.trim();
      $('includeModel').checked = false;
      $('includeModel').disabled = true;
      button.disabled=true;
      out.replaceChildren();
      try {
        await Promise.all(['transmart','bing','openai'].map(async provider=>{
          const line=document.createElement('p');
          const label=IMT_PROVIDERS.find(p=>p.id===provider).label;
          out.append(line);
          if (provider==='openai' && !allowPaid) {line.textContent=label+' · 本次未勾选';return;}
          if ((provider==='openai' && !modelReady) || (provider==='transmart' && !hasTencent)) {line.textContent=label+' · 尚未配置';return;}
          line.textContent=label+' · 测量中';
          try {
            const report=await chrome.runtime.sendMessage({type:'imt:caption-benchmark',allowPaid,config:{provider,openai:config}});
            line.textContent=report?.ok
              ? label+' · 按时 '+report.onTime+'/6 · 成功 '+report.success+'/6'+
                (report.firstMs===null?'':' · 首句 '+report.firstMs+' ms')+
                (report.maxMs===null?'':' · 最慢 '+report.maxMs+' ms')+
                (report.stopped?' · 连续失败，已停止':'')
              : label+' · 测量失败';
          } catch {line.textContent=label+' · 测量中断';}
        }));
      } finally {button.disabled=false; $('includeModel').disabled=false;}
    });

    $('btnClearCache').addEventListener('click', async () => {
      $('btnClearCache').disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({type:'imt:cache-clear'});
        if (!result?.ok) throw new Error();
        await loadCache();
      } catch {
        $('cacheInfo').textContent = '清理未确认，请重试';
      } finally {
        $('btnClearCache').disabled = false;
      }
    });
  }

  (async function init() {
    modelStatus = await chrome.runtime.sendMessage({type:'imt:key-status'}).catch(() => null);
    const raw = await chrome.storage.sync.get(null);
    legacyKey = !!raw.openai?.apiKey;
    settings = IMT_MERGE(IMT_DEFAULTS, raw);
    saved = {...settings};
    hasTencent = !!(await chrome.storage.local.get('transmartClientKey')).transmartClientKey;
    renderAll();
    keyUI();
    window.IMT_PREVIEW?.(settings);
    if (window.IMT_SELECT) window.IMT_SELECT.enhance($('targetLang'));
    bind();
    loadCache().catch(() => { $('cacheInfo').textContent = '统计不可用'; });
    if (window.IMT_TILT) window.IMT_TILT.scan(document, 1.8);
    if (window.IMT_MASCOT && settings.mascot !== false) window.IMT_MASCOT.start();
    window.addEventListener('resize', () => {
      renderStyle();
      syncProviderIndicator(false);
    });
    initialized = true;
    window.addEventListener('pagehide', () => persist(true));
    // Reflect popup edits without refreshing the tab or resetting text being edited.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      for (const k of ['targetLang','provider','fontScale','youtube','autoSites','allowFallback','hoverTranslate','inputTranslate','translateButtons','uiTerms','narrowFirst']) {
        if (!changes[k] || JSON.stringify(settings[k]) !== JSON.stringify(saved[k])) continue;
        const value = changes[k].newValue ?? IMT_DEFAULTS[k];
        saved[k] = settings[k] = k === 'youtube' ? {...IMT_DEFAULTS.youtube, ...value} : value;
        if (k === 'targetLang') { $('targetLang').value = value; window.IMT_SELECT?.syncAll(); }
        if (k === 'provider') { renderProviders(); showChannel(); }
        if (['allowFallback','hoverTranslate','inputTranslate','translateButtons','uiTerms','narrowFirst'].includes(k)) $(k).checked = value;
        if (k === 'autoSites') $('autoSites').value = value.join('\n');
        if (k === 'fontScale') {
          $('fontScale').value = value;
          $('fontScaleOut').textContent = Number(value).toFixed(2) + '×';
        }
        if (k === 'youtube') {
          $('ytFontSize').value = $('ytFontSizeOut').textContent = settings.youtube.fontSize;
          $('ytBottom').value = settings.youtube.bottom;
          $('ytBottomOut').textContent = settings.youtube.bottom + '%';
          $('ytAutoStart').checked = settings.youtube.autoStart;
          $('ytHideNative').checked = settings.youtube.hideNative;
          $('ytAutoCC').checked = settings.youtube.autoEnableCC;
        }
      }
      window.IMT_PREVIEW?.(settings);
    });
  })().catch((e) => {
    const error = document.createElement('p');
    error.textContent = '初始化失败，请重新加载设置页。' + (e?.message || '');
    document.body.prepend(error);
  });
})();
