(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let settings = null;
  let saveTimer = 0;
  let savedTimer = 0;

  const PRESETS = [
    { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    { label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
    { label: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' }
  ];

  function toastSaved() {
    const el = $('saveState');
    el.classList.add('show');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => el.classList.remove('show'), 1400);
  }

  let initialized = false;

  function persist(immediate) {
    // 初始化阶段（页面刚加载、控件值还在同步）不写回，避免把旧值当成用户改动
    if (!initialized) return Promise.resolve();
    clearTimeout(saveTimer);
    const run = async () => {
      await chrome.storage.sync.set(settings);
      toastSaved();
    };
    if (immediate) return run();
    saveTimer = setTimeout(run, 320);
  }

  /* ---------------- 渲染 ---------------- */

  function renderProviders() {
    const wrap = $('providerList');
    wrap.innerHTML = '';
    const indicator = document.createElement('div');
    indicator.className = 'provider-indicator';
    wrap.appendChild(indicator);

    for (const p of IMT_PROVIDERS) {
      const el = document.createElement('div');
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
    });
    syncProviderIndicator(true);
    $('openaiPanel').hidden = id !== 'openai';
    $('transmartPanel').hidden = id !== 'transmart';
    persist(true);
    $('testResult').textContent = '';
  }

  function renderOpenai() {
    const o = settings.openai || {};
    $('openaiBase').value = o.baseUrl || '';
    $('openaiModel').value = o.model || '';
    $('openaiKey').value = o.apiKey || '';
    $('openaiTemp').value = String(typeof o.temperature === 'number' ? o.temperature : 0.2);
    $('openaiTempOut').textContent = Number($('openaiTemp').value).toFixed(2);
    $('openaiPanel').hidden = settings.provider !== 'openai';
    $('transmartPanel').hidden = settings.provider !== 'transmart';

    const wrap = $('presets');
    wrap.innerHTML = '';
    for (const preset of PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'preset';
      btn.type = 'button';
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        $('openaiBase').value = preset.baseUrl;
        $('openaiModel').value = preset.model;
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
    $('translateButtons').checked = !!settings.translateButtons;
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
    settings.openai = {
      baseUrl: $('openaiBase').value.trim(),
      model: $('openaiModel').value.trim(),
      apiKey: $('openaiKey').value.trim(),
      temperature: Number($('openaiTemp').value)
    };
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
      if (p < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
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
    $('transmartKey').addEventListener('change', async (event) => {
      await chrome.storage.local.set({ transmartClientKey: event.target.value.trim() });
      toastSaved();
    });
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

    $('selectionTranslate').addEventListener('change', (e) => {
      settings.selectionTranslate = e.target.checked;
      persist(true);
    });
    $('translateButtons').addEventListener('change', (e) => {
      settings.translateButtons = e.target.checked;
      persist(true);
    });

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
        .map((s) => s.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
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

    ['openaiBase', 'openaiModel', 'openaiKey'].forEach((id) => {
      $(id).addEventListener('input', () => {
        readOpenai();
        persist();
      });
    });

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
      readOpenai();
      await persist(true);
      btn.disabled = true;
      out.className = 'test-result';
      out.textContent = '测试中…';
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'imt:test',
          config: { provider: settings.provider, targetLang: settings.targetLang, openai: settings.openai }
        });
        if (settings.provider !== selected) return;
        if (res && res.ok) {
          out.className = 'test-result ok';
          out.textContent = `${res.ms} ms · ${res.sample}`;
        } else {
          out.className = 'test-result err';
          out.textContent = `${res?.ms ?? Math.round(performance.now() - started)} ms · ${res?.error || '测试失败'}`;
        }
      } catch (e) {
        out.className = 'test-result err';
        if (settings.provider === selected) out.textContent = `${Math.round(performance.now() - started)} ms · ${e.message || e}`;
      } finally {
        btn.disabled = false;
      }
    });

    $('btnCaptionBenchmark').addEventListener('click', async () => {
      const button=$('btnCaptionBenchmark'), out=$('captionBenchmarkResult');
      const config=settings.openai || {};
      const modelReady=!!config.apiKey || /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(config.baseUrl || '');
      button.disabled=true;
      out.replaceChildren();
      try {
        await Promise.all(['transmart','bing','openai'].map(async provider=>{
          const line=document.createElement('p');
          const label=IMT_PROVIDERS.find(p=>p.id===provider).label;
          out.append(line);
          if (provider==='openai' && !modelReady) {line.textContent=label+' · 尚未配置';return;}
          line.textContent=label+' · 测量中';
          try {
            const report=await chrome.runtime.sendMessage({type:'imt:caption-benchmark',config:{provider,openai:config}});
            line.textContent=report?.ok
              ? label+' · 按时 '+report.onTime+'/6 · 成功 '+report.success+'/6'+
                (report.firstMs===null?'':' · 首句 '+report.firstMs+' ms')+
                (report.maxMs===null?'':' · 最慢 '+report.maxMs+' ms')+
                (report.stopped?' · 连续失败，已停止':'')
              : label+' · 测量失败';
          } catch {line.textContent=label+' · 测量中断';}
        }));
      } finally {button.disabled=false;}
    });

    $('btnClearCache').addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'imt:cache-clear' });
      tickNumber($('cacheCount'), 0);
      $('cacheInfo').textContent = '条译文 · 0 B';
    });
  }

  (async function init() {
    settings = IMT_MERGE(IMT_DEFAULTS, await chrome.storage.sync.get(null));
    const { transmartClientKey } = await chrome.storage.local.get('transmartClientKey');
    $('transmartKey').value = transmartClientKey || '';
    renderAll();
    if (window.IMT_SELECT) window.IMT_SELECT.enhance($('targetLang'));
    bind();
    loadCache();
    if (window.IMT_TILT) window.IMT_TILT.scan(document, 1.8);
    if (window.IMT_MASCOT && settings.mascot !== false) window.IMT_MASCOT.start();
    window.addEventListener('resize', () => {
      renderStyle();
      syncProviderIndicator(false);
    });
    initialized = true;
  })().catch((e) => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<pre style="color:#ff6b6b;padding:20px">初始化失败: ' + String(e && e.message) + '</pre>'
    );
  });
})();
