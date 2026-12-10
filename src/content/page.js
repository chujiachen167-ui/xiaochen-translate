/* 网页正文双语对照引擎：分段 → 批量翻译 → 原位插入译文。 */
(function (g) {
  'use strict';

  const NS = g.__IMT__;
  if (!NS) return;
  const U = NS.util;

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP', 'VAR',
    'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'SVG', 'CANVAS', 'IFRAME', 'VIDEO',
    'AUDIO', 'OBJECT', 'EMBED', 'MAP', 'AREA', 'MATH', 'PROGRESS', 'METER'
  ]);

  const CONTROL = 'button,[role="button"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="tab"],[role="switch"]';
  const EXCLUDED = '#imt-ui-host,#movie_player,.imt-yt,.imt-trans,[translate="no"],[data-imt-skip],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"]),[role="slider"],[role="textbox"]';
  // 这些标签本身是行内元素，只有被 flex 布局「块级化」后才成为独立块，译文应保持行内
  const INLINE_ORIGIN = new Set(['A', 'SPAN', 'BUTTON', 'LABEL', 'B', 'STRONG', 'EM', 'I', 'SMALL', 'TIME', 'CITE']);

  const STATE = {
    on: false,
    settings: null,
    generation: 0,
    scanning: false,
    rescan: false,
    total: 0,
    done: 0,
    counts: 0,
    observer: null,
    url: location.href,
    pending: []
  };

  let styleCache = new WeakMap();
  let scanTimer = 0;
  let urlTimer = 0;
  let emptyHintShown = false;

  /* ---------------- DOM 判定 ---------------- */

  function styleOf(el) {
    let s = styleCache.get(el);
    if (!s) {
      s = getComputedStyle(el);
      styleCache.set(el, s);
    }
    return s;
  }

  function isHiddenStyle(s) {
    if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || s.opacity === '0') return true;
    // 读屏专用文本（sr-only）：1px 绝对定位 / clip / clip-path: inset(50%)
    if (s.position === 'absolute') {
      const w = parseFloat(s.width);
      const h = parseFloat(s.height);
      if ((w <= 1 || h <= 1) && s.overflow === 'hidden') return true;
    }
    if (s.clip && s.clip !== 'auto') return true;
    if (s.clipPath && s.clipPath !== 'none' && /inset\(\s*50%/.test(s.clipPath)) return true;
    if (parseFloat(s.textIndent) <= -999) return true;
    return false;
  }

  function isBlockDisplay(display) {
    return display !== 'inline' && display !== 'contents' && display !== 'none' && !display.startsWith('ruby');
  }

  function shouldSkipEl(el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.hasAttribute('data-imt') || el.classList.contains('imt-trans')) return true;
    if (el.hasAttribute('data-imt-skip') || el.getAttribute('translate') === 'no') return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    if (el.isContentEditable) return true;
    if (el.id === 'imt-ui-host' || el.id === 'movie_player') return true;
    if (el.classList.contains('ytp-caption-window-container')) return true;
    if (el.matches(EXCLUDED)) return true;
    return false;
  }

  /* ---------------- 文本筛选 ---------------- */

  function isNoise(text) {
    if (/^[\s\p{P}\p{S}\d]+$/u.test(text)) return true;
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return true;
    if (/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(text)) return true;
    if (/^[\w-]+\.(png|jpe?g|gif|svg|webp|css|js|json|pdf)$/i.test(text)) return true;
    return false;
  }

  function alreadyInTarget(text, lang) {
    if (!lang) return false;
    const han = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
    const hangul = (text.match(/[\uac00-\ud7af]/g) || []).length;
    const latin = (text.match(/[A-Za-z\u00c0-\u024f\u0400-\u04ff]/g) || []).length;
    if (lang.startsWith('zh')) {
      return han >= 2 && hangul === 0 && han > kana * 2 && han >= latin;
    }
    if (lang === 'ja') return kana >= 2 || (han >= 4 && latin === 0);
    if (lang === 'ko') return hangul >= 2;
    if (lang === 'en') return latin >= 3 && han === 0 && kana === 0 && hangul === 0;
    return false;
  }

  /* ---------------- 扫描 ---------------- */

  function buildUnit(anchor, nodes) {
    if (anchor.hasAttribute('data-imt')) return null;
    if (anchor.closest('#imt-ui-host')) return null;

    const display = styleOf(anchor).display;
    // flex / grid 容器内直接挂文本时，插入块级译文会挤压布局，直接跳过
    if (/flex|grid/.test(display)) return null;

    let text = '';
    for (const n of nodes) text += n.textContent || '';
    text = U.collapse(text);
    if (text.length < 2 || text.length > 5000) return null;
    if (isNoise(text)) return null;
    if (!STATE.settings) return null;
    if (alreadyInTarget(text, STATE.settings.targetLang)) return null;

    const refNode = nodes[nodes.length - 1];
    if (!refNode || !refNode.parentNode) return null;

    // 导航条这类「flex 行 + 行内元素」的场景，译文跟在原文同一行，避免把导航撑成两行
    let inline = false;
    const parentEl = anchor.parentElement;
    if (parentEl && INLINE_ORIGIN.has(anchor.tagName)) {
      const isFlexRow = (el) => {
        if (!el) return false;
        const s = styleOf(el);
        return (s.display === 'flex' || s.display === 'inline-flex') && (s.flexDirection || 'row').startsWith('row');
      };
      // ul(flex) > li > a 这类多级结构也要覆盖，最多向上找三层
      let anc = parentEl;
      for (let i = 0; i < 3 && anc && !inline; i++) {
        inline = isFlexRow(anc);
        anc = anc.parentElement;
      }
    }

    return { anchor, nodes, refNode, text, inline };
  }

  function controlText(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      if (!parent.closest('svg,script,style,[hidden],[aria-hidden="true"],[data-imt-skip],[translate="no"]')) {
        parts.push(walker.currentNode.data);
      }
    }
    return U.collapse(parts.join(' '));
  }

  const labelSources = new WeakMap();
  function walkControl(el, units) {
    if (!STATE.settings.translateButtons) return;
    const text = controlText(el);
    if (el.hasAttribute('data-imt-label')) {
      if (labelSources.get(el) === text) return;
      el.removeAttribute('data-imt-label');
      el.removeAttribute('data-imt-label-before');
    }
    if (text.length >= 2 && text.length <= 500 && !isNoise(text) && !alreadyInTarget(text, STATE.settings.targetLang)) {
      units.push({ anchor: el, refNode: el, text, control: true });
    }
  }

  function walkBlock(el, units, inlineContainer = false) {
    if (shouldSkipEl(el)) return;
    const st = styleOf(el);
    if (isHiddenStyle(st)) return;
    if (el.matches(CONTROL)) return walkControl(el, units);
    const transparent = inlineContainer || st.display === 'contents';
    if (!transparent && !isBlockDisplay(st.display)) return;

    let run = [];
    const flush = () => {
      if (!run.length) return;
      const unit = buildUnit(el, run);
      if (unit) units.push(unit);
      run = [];
    };

    for (const node of el.childNodes) {
      if (node.nodeType === 3) {
        if (node.data && node.data.trim()) run.push(node);
        continue;
      }
      if (node.nodeType !== 1) continue;
      const child = node;
      if (child.tagName === 'BR') {
        flush();
        continue;
      }
      if (shouldSkipEl(child)) {
        flush();
        continue;
      }
      const cs = styleOf(child);
      if (isHiddenStyle(cs)) {
        flush();
        continue;
      }
      // display:contents 的元素不生成盒子，但子元素仍参与父级排版，必须继续下钻
      if (child.matches(CONTROL) || cs.display === 'contents' || isBlockDisplay(cs.display) || child.querySelector(CONTROL)) {
        flush();
        walkBlock(child, units, true);
        continue;
      }
      if (child.textContent && child.textContent.trim()) run.push(child);
    }
    flush();
  }

  function nearestBlock(el) {
    let node = el;
    let depth = 0;
    while (node && node.nodeType === 1 && depth < 6) {
      const d = styleOf(node).display;
      if (d === 'contents' || isBlockDisplay(d)) return node;
      node = node.parentElement;
      depth += 1;
    }
    return null;
  }

  function collectFrom(root) {
    const units = [];
    if (!root || !root.isConnected) return units;
    const element = root.nodeType === 3 ? root.parentElement : root;
    if (!element?.closest || element.closest(EXCLUDED)) return units;
    const control = element.closest(CONTROL);
    if (control) {
      walkBlock(control, units);
      return units;
    }
    if (root.nodeType === 3) {
      const parent = root.parentElement;
      const block = parent && nearestBlock(parent);
      if (block) walkBlock(block, units);
      return units;
    }
    if (root.nodeType !== 1) return units;
    if (root.id === 'imt-ui-host' || root.classList.contains('imt-trans')) return units;
    const rootDisplay = styleOf(root).display;
    if (isBlockDisplay(rootDisplay) || rootDisplay === 'contents') {
      walkBlock(root, units);
    } else {
      const block = nearestBlock(root.parentElement);
      if (block) walkBlock(block, units);
    }
    return units;
  }

  /* ---------------- 译文插入 ---------------- */

  function insertTranslation(unit, translation) {
    const text = String(translation || '').trim();
    if (!text || text === unit.text) return false;
    const span = document.createElement('span');
    span.className = 'imt-trans' + (unit.inline ? ' imt-trans-inline' : '');
    span.setAttribute('lang', STATE.settings.targetLang);
    span.setAttribute('dir', 'auto');
    span.textContent = text;
    if (unit.animateEntry && STATE.settings.style === 'gradual' && !unit.inline &&
        !g.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      span.classList.add('imt-arrive');
      // Keep long paragraphs and joining scripts as one native, selectable text run.
      const glyphs = Array.from(text);
      if (glyphs.length <= 32 && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(text)) {
        const fragment = document.createDocumentFragment();
        glyphs.forEach((glyph, index) => {
          const letter = document.createElement('span');
          letter.className = 'imt-arrive-letter';
          letter.style.setProperty('--imt-delay', Math.min(index * 16, 192) + 'ms');
          letter.textContent = glyph;
          fragment.append(letter);
        });
        span.replaceChildren(fragment);
      }
    }
    const ref = unit.refNode;
    const parent = ref.parentNode;
    if (!parent) return false;
    parent.insertBefore(span, ref.nextSibling);
    unit.anchor.setAttribute('data-imt', '1');
    STATE.counts += 1;
    return true;
  }

  /* ---------------- 翻译调度 ---------------- */

  function pill(text, count, state) {
    NS.ui.pill(text, count, state);
  }

  function applyResult(unit, translation) {
    if (!unit.refNode.isConnected || !unit.anchor.contains(unit.refNode)) return;
    if (unit.control) {
      if (!STATE.settings.translateButtons || controlText(unit.anchor) !== unit.text) return;
      if (translation && translation !== unit.text) {
        const hasContent = pseudo => {
          const content = getComputedStyle(unit.anchor, pseudo).content;
          return content && content !== 'none' && content !== 'normal';
        };
        if (hasContent('::after')) {
          if (hasContent('::before')) return;
          unit.anchor.setAttribute('data-imt-label-before', '');
        }
        unit.anchor.setAttribute('data-imt-label', translation);
        labelSources.set(unit.anchor, unit.text);
        STATE.counts++;
      }
      return;
    }
    if (U.collapse(unit.nodes.map(node => node.textContent).join('')) !== unit.text) {
      scheduleScan(unit.anchor);
      return;
    }
    insertTranslation(unit, translation);
    unit.anchor.setAttribute('data-imt', '1');
  }

  async function translateUnits(units, generation) {
    const settings = STATE.settings;
    const config = NS.configForRequest(settings);
    const message = (type, batch) => NS.bg({
      type, config, target: settings.targetLang, texts: batch.map(unit => unit.text)
    });
    const current = () => STATE.on && STATE.generation === generation;
    const pending = [];

    try {
      for (let i = 0; i < units.length; i += 128) {
        const batch = units.slice(i, i + 128);
        const cached = await message('imt:cache-lookup', batch);
        if (!current()) return;
        if (!cached?.ok) throw new Error(cached?.error || '无法读取翻译缓存');
        batch.forEach((unit, k) => {
          if (cached.results[k]) {
            applyResult(unit, cached.results[k]);
            STATE.done++;
          } else {
            pending.push(unit);
          }
        });
      }
      for (let i = 0; i < pending.length;) {
        // Bing translates individual paragraphs. Show the first reply immediately.
        const size = config.provider === 'bing' ? (i === 0 && STATE.counts === 0 ? 1 : 3) : 12;
        const batch = pending.slice(i, i + size);
        pill('翻译中', STATE.done + '/' + STATE.total, 'busy');
        const res = await message('imt:translate', batch);
        if (!current()) return;
        if (!res?.ok) throw new Error(res?.error || '翻译失败');
        batch.forEach((unit, k) => applyResult(unit, res.results[k]));
        STATE.done += batch.length;
        i += batch.length;
      }
    } catch (err) {
      if (current()) fail(err);
      return;
    }
    if (STATE.done >= STATE.total) {
      pill(STATE.counts > 0 ? '已翻译 ' + STATE.counts + ' 段' : '没有需要翻译的内容', '', 'ok');
      NS.ui.hidePill(2200);
    }
  }

  function fail(err) {
    const msg = String((err && err.message) || err);
    pill('翻译失败', '', 'err');
    NS.ui.hidePill(2600);
    NS.ui.toast('翻译失败', '可在设置中测试或切换翻译通道。' + msg.slice(0, 120), {
      tone: 'err',
      actionLabel: '打开设置',
      duration: 9000,
      onAction: () => NS.bg({ type: 'imt:open-options' }).catch(() => {})
    });
  }

  /* ---------------- 扫描循环 ---------------- */

  async function flushScan() {
    if (!STATE.on) return;
    if (STATE.scanning) {
      STATE.rescan = true;
      return;
    }
    const generation = STATE.generation;
    STATE.scanning = true;
    styleCache = new WeakMap();
    try {
      const roots = STATE.pending.splice(0);
      if (!roots.length) return;
      const seen = new Set();
      const units = [];
      for (const root of new Set(roots)) {
        for (const u of collectFrom(root)) {
          if (seen.has(u.refNode)) continue;
          seen.add(u.refNode);
          units.push(u);
        }
      }
      if (units.length) {
        // Read geometry together before inserting translations. Finish viewport work
        // before even looking up off-screen cache entries on a long article.
        const visible = [], rest = [], controls = [];
        for (const unit of units) {
          if (unit.control) { controls.push(unit); continue; }
          const rect = unit.anchor.getBoundingClientRect();
          unit.animateEntry = rect.bottom > 0 && rect.top < innerHeight &&
            rect.right > 0 && rect.left < innerWidth;
          (unit.animateEntry ? visible : rest).push(unit);
        }
        STATE.total += units.length;
        if (visible.length) await translateUnits(visible, generation);
        if (STATE.on && STATE.generation === generation && (rest.length || controls.length)) {
          await translateUnits(rest.concat(controls), generation);
        }
      }
      else if (!emptyHintShown && STATE.counts === 0 && STATE.total === 0) {
        emptyHintShown = true;
        NS.ui.toast('没有找到可翻译的内容', '', { duration: 4000 });
      }
    } finally {
      if (STATE.generation === generation) {
        STATE.scanning = false;
        if (STATE.rescan) {
          STATE.rescan = false;
          scheduleScan(document.body);
        }
      }
    }
  }

  function scheduleScan(root, delay = 60) {
    if (!STATE.on) return;
    if (Array.isArray(root)) STATE.pending.push(...root);
    else if (root) STATE.pending.push(root);
    if (!STATE.pending.length) STATE.pending.push(document.body);
    if (!scanTimer) scanTimer = setTimeout(() => {
      scanTimer = 0;
      flushScan();
    }, delay);
  }

  /* ---------------- 开关 ---------------- */

  async function enable() {
    if (STATE.on) return;
    STATE.on = true;
    const generation = ++STATE.generation;
    if (!STATE.settings) await NS.store.load();
    if (STATE.generation !== generation) return;
    STATE.settings = NS.store.value;
    STATE.total = 0;
    STATE.done = 0;
    STATE.counts = 0;
    STATE.pending = [];
    emptyHintShown = false;
    document.documentElement.classList.add('imt-on', 'imt-style-' + (STATE.settings.style || 'muted'));
    applyScale();
    pill('开始翻译', '', 'busy');

    STATE.observer = new MutationObserver(onMutations);
    STATE.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    startUrlWatch();
    scheduleScan(document.body, 0);
  }

  function disable() {
    if (!STATE.on) return;
    STATE.on = false;
    STATE.generation++;
    STATE.scanning = false;
    STATE.rescan = false;
    STATE.pending = [];
    clearTimeout(scanTimer);
    scanTimer = 0;
    if (STATE.observer) {
      STATE.observer.disconnect();
      STATE.observer = null;
    }
    stopUrlWatch();
    document.documentElement.classList.remove('imt-on', 'imt-style-muted', 'imt-style-plain', 'imt-style-dashed', 'imt-style-gradual');
    restoreDom();
    NS.ui.hidePill(0);
    STATE.total = 0;
    STATE.done = 0;
    STATE.counts = 0;
  }

  function restoreDom() {
    document.querySelectorAll('[data-imt-label]').forEach(n => {
      n.removeAttribute('data-imt-label');
      n.removeAttribute('data-imt-label-before');
    });
    document.querySelectorAll('span.imt-trans').forEach((n) => n.remove());
    document.querySelectorAll('[data-imt]').forEach((n) => n.removeAttribute('data-imt'));
  }

  function applyScale() {
    const scale = STATE.settings && STATE.settings.fontScale ? STATE.settings.fontScale : 1;
    document.documentElement.style.setProperty('--imt-scale', String(scale));
  }

  function onMutations(mutations) {
    if (!STATE.on) return;
    const roots = [];
    for (const m of mutations) {
      const parent = m.target.nodeType === 3 ? m.target.parentElement : m.target;
      if (parent?.closest(EXCLUDED)) continue;
      const control = parent?.closest(CONTROL);
      if (control) {
        if (STATE.settings.translateButtons) roots.push(control);
        continue;
      }
      if (!m.addedNodes || !m.addedNodes.length) continue;
      for (const n of m.addedNodes) {
        if (n.nodeType === 1) {
          if (n.id === 'imt-ui-host' || n.classList.contains('imt-trans')) continue;
          roots.push(n);
        } else if (n.nodeType === 3 && n.data && n.data.trim()) {
          roots.push(n);
        }
      }
    }
    if (roots.length) scheduleScan(roots.length === 1 ? roots[0] : roots);
  }

  function startUrlWatch() {
    if (urlTimer) return;
    urlTimer = setInterval(() => {
      if (!STATE.on) return;
      if (location.href !== STATE.url) {
        STATE.url = location.href;
        styleCache = new WeakMap();
        setTimeout(() => scheduleScan(document.body), 700);
      }
    }, 1200);
  }

  function stopUrlWatch() {
    if (urlTimer) {
      clearInterval(urlTimer);
      urlTimer = 0;
    }
  }

  /* ---------------- 对外接口 ---------------- */

  function getState() {
    return {
      ok: true,
      enabled: STATE.on,
      translated: STATE.counts,
      targetLang: STATE.settings ? STATE.settings.targetLang : '',
      provider: STATE.settings ? STATE.settings.provider : '',
      host: U.host(),
      videoPage: U.isYouTube() && (/^\/(watch|shorts)(\/|$)/.test(location.pathname)),
      isYouTube: U.isYouTube()
    };
  }

  NS.page = {
    enable,
    disable,
    toggle() {
      if (STATE.on) disable();
      else enable();
      return STATE.on;
    },
    getState,
    rescan() {
      if (STATE.on) scheduleScan(document.body);
    },
    onSettings(settings) {
      const controlsChanged = STATE.settings?.translateButtons !== settings.translateButtons;
      STATE.settings = settings;
      if (STATE.on && controlsChanged) {
        disable();
        enable();
      }
      applyScale();
      if (STATE.on) {
        document.documentElement.classList.remove('imt-style-muted', 'imt-style-plain', 'imt-style-dashed', 'imt-style-gradual');
        document.documentElement.classList.add('imt-style-' + (settings.style || 'muted'));
      }
    }
  };

  /* ---------------- 消息处理 ---------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('imt:')) return;
    switch (msg.type) {
      case 'imt:get-state': {
        const s = getState();
        if (NS.yt && NS.yt.getState) Object.assign(s, NS.yt.getState());
        sendResponse(s);
        break;
      }
      case 'imt:toggle-page':
        NS.page.toggle();
        sendResponse({ ok: true, enabled: STATE.on });
        break;
      case 'imt:set-page':
        if (msg.on) enable();
        else disable();
        sendResponse({ ok: true, enabled: STATE.on });
        break;
      case 'imt:set-yt':
        if (NS.yt) sendResponse({ ok: true, enabled: NS.yt.toggle(msg.on) });
        else sendResponse({ ok: false, error: '当前页面不支持字幕' });
        break;
      case 'imt:open-options':
        NS.bg({ type: 'imt:open-options' }).catch(() => {});
        sendResponse({ ok: true });
        break;
      default:
        break;
    }
  });

  /* ---------------- 启动 ---------------- */

  (async function boot() {
    const settings = await NS.store.load();
    STATE.settings = settings;
    NS.store.watch((next) => {
      NS.page.onSettings(next);
    });
    const host = U.host();
    const auto = settings.autoTranslateAll || (Array.isArray(settings.autoSites) && settings.autoSites.includes(host));
    if (auto && document.body) enable();
  })().catch(() => {});
})(window);
