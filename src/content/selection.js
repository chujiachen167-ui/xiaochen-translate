/* Translate a deliberate selection without editing the page or moving its scroll position. */
(() => {
  'use strict';
  const NS = globalThis.__IMT__;
  const excluded = 'input,textarea,select,[role="textbox"],[role="searchbox"],[role="combobox"],[contenteditable]:not([contenteditable="false"]),#movie_player,#imt-ui-host,[data-imt-skip]';
  let host, root, button, card, output, retry, language, copy, manual, fallback, current, repositionFrame;
  let request = 0;
  let copyTimer = 0;
  const inkName = 'imt-selection-sweep';
  let inkFrame = 0;
  let inkFinish = 0;

  function clearInk() {
    clearTimeout(inkFinish);
    if (inkFrame) cancelAnimationFrame(inkFrame);
    inkFrame = 0;
    gHighlights()?.delete(inkName);
    document.documentElement.removeAttribute('data-imt-selection');
  }

  function gHighlights() {
    return globalThis.CSS?.highlights;
  }

  function applySelectionPalette() {
    const palette = IMT_PALETTES[NS.store.value?.selectionPalette] || IMT_PALETTES.gold;
    const el = document.documentElement;
    el.style.setProperty('--imt-selection-paper', palette.paper + 'CA');
    el.style.setProperty('--imt-selection-text', palette.text);
    el.style.setProperty('--imt-selection-sweep', palette.sweep);
    el.setAttribute('data-imt-selection', '');
  }

  function beginInk(range) {
    applySelectionPalette();
    const registry = gHighlights();
    if (!registry || !globalThis.Highlight || matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) return;
    const nodes = [];
    let length = 0;
    function include(node) {
      if (!range.intersectsNode(node)) return;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.length;
      if (to > from) {
        nodes.push({node, from, start:length});
        length += to - from;
      }
    }
    const ancestor = range.commonAncestorContainer;
    if (ancestor.nodeType === Node.TEXT_NODE) include(ancestor);
    else {
      const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_ALL, {
        acceptNode(node) {
          if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
          return node.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
      });
      while (walker.nextNode()) include(walker.currentNode);
    }
    if (!length) return;
    const ink = range.cloneRange();
    ink.collapse(true);
    registry.set(inkName, new Highlight(ink));
    const started = performance.now();
    let i = 0;
    function draw(now) {
      inkFrame = 0;
      const progress = Math.max(0, Math.min(1, (now - started) / 360));
      const offset = Math.round((1 - (1 - progress) ** 2) * length);
      while (i + 1 < nodes.length && nodes[i + 1].start <= offset) i++;
      const {node, from, start} = nodes[i];
      if (!node.isConnected) return clearInk();
      ink.setEnd(node, Math.min(node.length, from + offset - start));
      if (progress < 1) inkFrame = requestAnimationFrame(draw);
    }
    inkFrame = requestAnimationFrame(draw);
    // Background tabs can skip animation frames entirely.
    inkFinish = setTimeout(() => {
      if (inkFrame) cancelAnimationFrame(inkFrame);
      inkFrame = 0;
      if (range.endContainer.isConnected) ink.setEnd(range.endContainer, range.endOffset);
    }, 370);
  }

  function dismiss() {
    clearInk();
    clearTimeout(copyTimer);
    request++;
    current = null;
    host?.remove();
    if (repositionFrame) cancelAnimationFrame(repositionFrame);
    repositionFrame = 0;
  }

  function closeCard() {
    const previous = document.activeElement === host && current?.previousFocus;
    dismiss();
    if (previous?.isConnected) previous.focus({preventScroll:true});
  }

  // Collapse a clone at the moving edge. The union of every selected line
  // can be several screens high, especially when the user drags upwards.
  function focusRect({range, backwards}) {
    const edge = range.cloneRange();
    edge.collapse(backwards);
    const rect = edge.getBoundingClientRect();
    if (rect.height) return rect;
    // A boundary between elements need not have a caret box.
    const lines = range.getClientRects();
    return lines[backwards ? 0 : lines.length - 1];
  }

  function place() {
    if (!current || !host?.isConnected) return;
    const range = current.range;
    if (range.collapsed || !range.commonAncestorContainer.isConnected || current.url !== location.href) return dismiss();
    const anchor = focusRect(current);
    if (!anchor || anchor.bottom < 0 || anchor.top > innerHeight || anchor.left > innerWidth || anchor.right < 0) return dismiss();
    const gap = 7;
    const below = innerHeight - anchor.bottom - 2 * gap;
    const above = anchor.top - 2 * gap;
    const height = host.offsetHeight;
    const useBelow = above < height ? below >= above : !current.backwards && below >= height;
    const y = useBelow ? anchor.bottom + gap : anchor.top - height - gap;
    const width = host.offsetWidth;
    const x = current.backwards ? anchor.left - width : anchor.right;
    host.style.top = Math.max(gap, Math.min(innerHeight - height - gap, y)) + 'px';
    host.style.left = Math.max(gap, Math.min(innerWidth - width - gap, x)) + 'px';
  }

  function queuePlace() {
    if (!current || repositionFrame) return;
    repositionFrame = requestAnimationFrame(() => { repositionFrame = 0; place(); });
  }

  function ensure() {
    if (host) return;
    host = document.createElement('div');
    host.setAttribute('data-imt-skip', '');
    host.setAttribute('translate', 'no');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;width:max-content;max-width:calc(100vw - 14px);';
    root = host.attachShadow({mode:'closed'});
    root.innerHTML = `<style>
      *{box-sizing:border-box} [hidden]{display:none!important}
      button,section,select{font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#211f1a;letter-spacing:normal}
      button,select{cursor:pointer} :focus-visible{outline:3px solid #886913;outline-offset:1px}
      #translate{border:1px solid #d7c75e;background:#fff098;padding:4px 12px;border-radius:16px;font-weight:650;box-shadow:0 2px 9px #25201525}
      section{display:flex;flex-direction:column;width:min(330px,calc(100vw - 14px));max-height:min(55vh,360px);overflow:auto;
        border:1px solid #d7d0bf;border-radius:14px;background:#fffdf6;box-shadow:0 5px 20px #29231229;padding:10px 14px 13px;text-align:start}
      header{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:#665f50}
      label{display:flex;align-items:center;gap:6px;margin-inline-end:auto}
      select,#copy,#retry,#close{border:0;background:transparent;border-radius:7px;padding:4px 6px;font-size:13px}
      select{background:#f3eedf;max-width:120px}
      #copy,#retry{background:#fff098;font-weight:600;min-width:68px} #retry{align-self:start;margin-top:8px}
      #close{font-size:20px;line-height:1}
      #close:hover,select:hover{background:#eee5d2} #copy:hover,#retry:hover,#translate:hover{background:#ffe76b}
      #manual,#fallback{font-size:12px;color:#794016;margin-top:5px}
      #fallback{color:#665f50}
      .loading{display:inline-flex;align-items:center;gap:6px;min-height:24px;color:#473b2c}
      .thinking{width:42px;height:42px;flex:none;overflow:visible}
      .thinking .face,.thinking .gaze,.thinking .hand,.thinking .question{transform-box:fill-box;transform-origin:center}
      @media (prefers-reduced-motion:no-preference){
        .thinking .face{animation:imt-ponder 1.9s ease-in-out infinite}
        .thinking .gaze{animation:imt-glance 1.9s ease-in-out infinite}
        .thinking .hand{animation:imt-chin 1.9s ease-in-out infinite}
        .thinking .question{animation:imt-question 1.9s ease-in-out infinite backwards}
        .thinking .q2{animation-delay:-.65s}.thinking .q3{animation-delay:-1.2s}
      }
      @keyframes imt-ponder{0%,100%{transform:rotate(-6deg)}48%,65%{transform:rotate(5deg)}}
      @keyframes imt-glance{0%,100%{transform:translateX(-1px)}45%,65%{transform:translateX(2px)}}
      @keyframes imt-chin{0%,100%{transform:rotate(-6deg) translateY(0)}54%{transform:rotate(6deg) translateY(-1px)}}
      @keyframes imt-question{0%,100%{opacity:.45;transform:translateY(1px) scale(.85)}48%{opacity:1;transform:translateY(-2px) scale(1.06)}}
      .loading-letters{display:inline-flex;align-items:baseline}
      .loading-letters i{display:inline-block;font-style:normal;text-decoration:none}
      @media (prefers-reduced-motion:no-preference){
        .loading-letters i{animation:imt-fall .34s cubic-bezier(.2,.8,.25,1) var(--delay) backwards}
        .loading-letters i.dot{animation:imt-bounce 1.15s ease-in-out var(--delay) infinite}
      }
      @keyframes imt-fall{from{opacity:0;transform:translateY(-8px)}75%{transform:translateY(1px)}to{opacity:1;transform:none}}
      @keyframes imt-bounce{0%,35%{transform:translateY(-5px);opacity:.45}53%{transform:translateY(1px);opacity:1}67%{transform:translateY(-1px)}80%,100%{transform:none;opacity:1}}
      p{margin:8px 0 0;overflow:auto;min-height:1.5em;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;line-height:1.65}
    </style><button id="translate" type="button" title="译选文（Tab 聚焦，Enter 翻译）">译选文</button>
    <template id="thinking-sticker">
      <svg class="thinking" viewBox="0 0 68 64" aria-hidden="true" focusable="false">
        <g class="face" stroke-linejoin="round" stroke-linecap="round">
          <path d="M10 30C11 16 22 8 36 9c13 1 22 9 22 22 0 15-11 25-25 25C19 55 8 46 10 30Z" fill="#ffdc4e" stroke="#8c4e24" stroke-width="2"/>
          <path d="m13 26 8-11m24 35 9-12M24 13l8-2" fill="none" stroke="#ffb82c" stroke-width="2"/>
          <path d="M18 24q4-7 10-3m10 0q6-1 10 5" stroke="#623219" stroke-width="3" fill="none"/>
          <g class="gaze" fill="#47251c">
            <ellipse cx="24" cy="28.5" rx="3.2" ry="3.5"/><ellipse cx="41" cy="29" rx="3.4" ry="3.5"/>
            <g fill="#fff9da"><circle cx="24.7" cy="27.5" r="1.1"/><circle cx="41.8" cy="28" r="1.1"/></g>
          </g>
          <g fill="none" stroke="#e78585" stroke-width="1.9">
            <path d="M17 33c-6-3-8 6-2 7 5 2 7-5 3-6-3-1-4 3-1 3"/>
            <path d="M49 33c-6-2-8 7-2 8 6 1 8-6 4-7-4-2-5 3-2 3"/>
          </g>
          <path d="M28 39q5-4 10-1" fill="none" stroke="#704020" stroke-width="2.3"/>
          <path class="hand" d="M24 56c-3-3-4-9-5-13-.8-3.5 2-5 4-1l3 5c3-2 8-5 12-9 3-2 5 .6 3 3l-7 7 3-1c3-.8 4.1 2.4 1.4 4.2 1.3 1.2.4 3.6-1.5 4.1-.1 2.3-2.3 3.5-5 3.6-3 .3-5.7-.3-7.9-2.9Z" fill="#ffcf3f" stroke="#8d4822" stroke-width="2.1"/>
        </g>
        <g fill="none" stroke="#3269cf" stroke-width="3" stroke-linecap="round">
          <path class="question" d="M4 14c0-5 8-6 8-.6 0 3-4 3-4 6m0 3v.2"/>
          <path class="question q2" d="M52 8c-.5-6 10-7 10-.8 0 4-5.4 4.4-5.4 8m0 3v.4"/>
          <path class="question q3" d="M5 47c0-4 6.5-5 6.5-.3 0 2.5-3.5 3-3.5 5.5m0 2.8v.2"/>
        </g>
      </svg>
    </template>
    <section hidden aria-label="选文翻译"><header>
      <label>仅本句<select id="language" aria-label="仅更改本次选文的目标语言" title="切换语言后仅重译本次选文"></select></label>
      <button id="copy" aria-live="polite" hidden>复制译文</button>
      <button id="close" aria-label="收起译文" title="收起（Esc）">×</button>
    </header>
    <span id="manual" role="status" hidden>请手动选中译文，按 Ctrl+C 或 ⌘C 复制。</span>
    <p id="result" role="status" dir="auto"></p>
    <span id="fallback" role="status" hidden></span>
    <button id="retry" hidden>重试</button></section>`;
    button = root.querySelector('#translate');
    card = root.querySelector('section');
    output = root.querySelector('#result');
    retry = root.querySelector('#retry');
    copy = root.querySelector('#copy');
    manual = root.querySelector('#manual');
    fallback = root.querySelector('#fallback');
    language = root.querySelector('#language');
    for (const {code, label} of IMT_LANGUAGES) language.add(new Option(label, code));
    for (const control of root.querySelectorAll('button')) {
      control.addEventListener('mousedown', event => event.preventDefault());
    }
    button.addEventListener('click', translate);
    retry.addEventListener('click', translate);
    copy.addEventListener('click', copyTranslation);
    language.addEventListener('change', translate);
    root.querySelector('#close').addEventListener('click', closeCard);
  }

  async function copyTranslation() {
    if (!current || copy.hidden) return;
    const ticket = request;
    try {
      await navigator.clipboard.writeText(output.textContent);
      if (ticket !== request) return;
      manual.hidden = true;
      copy.textContent = '已复制';
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copy.textContent = '复制译文'; }, 1600);
    } catch {
      if (ticket !== request) return;
      copy.textContent = '复制译文';
      manual.hidden = false;
    }
    place();
  }

  function showLoading() {
    const row = document.createElement('span');
    row.className = 'loading';
    row.setAttribute('aria-label', '翻译中');
    row.setAttribute('role', 'img');
    const label = document.createElement('span');
    label.className = 'loading-letters';
    label.setAttribute('aria-hidden', 'true');
    Array.from('翻译中...').forEach((character, i) => {
      const glyph = document.createElement('i');
      glyph.textContent = character;
      if (i >= 3) glyph.className = 'dot';
      glyph.style.setProperty('--delay', (i * 70) + 'ms');
      label.append(glyph);
    });
    row.append(root.querySelector('#thinking-sticker').content.cloneNode(true), label);
    output.replaceChildren(row);
  }

  async function translate(event) {
    if (!current || !isAllowed(current.range)) return dismiss();
    const ticket = ++request;
    const manualRetry = event?.currentTarget === retry;
    const {text} = current;
    const keyboard = root.activeElement === button || root.activeElement === retry;
    if (card.hidden) language.value = NS.store.value?.targetLang || '';
    button.hidden = true;
    card.hidden = false;
    retry.hidden = true;
    clearTimeout(copyTimer);
    copy.textContent = '复制译文';
    copy.hidden = manual.hidden = fallback.hidden = true;
    output.removeAttribute('lang');
    showLoading();
    place();
    if (keyboard && current) language.focus({preventScroll:true});
    try {
      const settings = NS.store.value || await NS.store.load();
      if (ticket !== request) return;
      if (settings.selectionTranslate === false || current.url !== location.href) return dismiss();
      if (!language.value) language.value = settings.targetLang;
      const target = language.value || settings.targetLang;
      const config = NS.configForRequest({...settings, targetLang:target});
      const result = await NS.bg({type:'imt:translate', texts:[text], target, config,
        ...(manualRetry && {manualRetry:true})});
      if (ticket !== request) return;
      if (!result?.ok || !result.results?.[0]?.trim()) throw new Error('empty');
      output.lang = target;
      output.textContent = result.results[0];
      copy.hidden = false;
      if (result.provider && result.provider !== settings.provider) {
        const provider = IMT_PROVIDERS.find(item => item.id === result.provider);
        if (provider || result.provider === 'google') {
          fallback.textContent = '本次使用备用通道 · ' + (provider?.label || 'Google 翻译');
          fallback.hidden = false;
        }
      }
    } catch {
      if (ticket !== request) return;
      output.textContent = '暂时没有收到译文。可重试，或在插件面板切换翻译通道。';
      retry.hidden = false;
    }
    place();
  }

  function isAllowed(range) {
    if (range.collapsed || !range.commonAncestorContainer.isConnected || document.designMode === 'on') return false;
    const parent = node => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (parent(range.startContainer)?.closest(excluded) || parent(range.endContainer)?.closest(excluded)) return false;
    // Both ends may be ordinary text even when the selection spans an editor.
    // Prune unselected subtrees before inspecting their contents.
    const ancestor = range.commonAncestorContainer;
    if (ancestor.nodeType === Node.TEXT_NODE) return true;
    const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
        return node.matches(excluded) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });
    return !walker.nextNode();
  }

  function selectionFinished(event) {
    if (event.composedPath().includes(host)) return;
    if (event.type === 'keyup' && !event.shiftKey && event.key !== 'Shift' &&
        !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) return;
    if (event.type === 'pointerup' && event.button !== 0) return;
    const selection = getSelection();
    if (NS.store.value?.selectionTranslate === false || selection?.rangeCount !== 1 || selection.isCollapsed) return dismiss();
    const range = selection.getRangeAt(0);
    if (document.activeElement?.closest(excluded) || !isAllowed(range)) return dismiss();
    const text = NS.util.collapse(selection.toString());
    if (!text || text.length > 5000) return dismiss();
    dismiss();
    ensure();
    const backwards = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
    current = {range:range.cloneRange(), text, backwards, url:location.href, previousFocus:document.activeElement};
    beginInk(current.range);
    button.hidden = false;
    card.hidden = true;
    document.documentElement.append(host);
    place();
  }

  document.addEventListener('selectstart', event => {
    if (NS.store.value?.selectionTranslate === false || event.composedPath().includes(host)) return;
    const target = event.target.nodeType === Node.ELEMENT_NODE ? event.target : event.target.parentElement;
    if (target && !target.closest(excluded)) applySelectionPalette();
  });
  document.addEventListener('selectionchange', () => {
    if (!document.documentElement.hasAttribute('data-imt-selection')) return;
    if (!getSelection()?.isCollapsed) return;
    if (current && card?.hidden && document.activeElement !== host) dismiss();
    else clearInk();
  });
  document.addEventListener('pointerup', selectionFinished);
  document.addEventListener('keyup', selectionFinished);
  document.addEventListener('pointerdown', event => {
    if ((current || document.documentElement.hasAttribute('data-imt-selection')) && !event.composedPath().includes(host)) dismiss();
  }, true);
  document.addEventListener('keydown', event => {
    if (!current || event.isComposing || event.defaultPrevented) return;
    if (event.key === 'Escape') return closeCard();
    if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
        event.composedPath().includes(host) || document.activeElement !== current.previousFocus) return;
    // Focus only. Native Enter/Space on the button remains the explicit opt-in.
    event.preventDefault();
    (card.hidden ? button : language).focus({preventScroll:true});
  });
  window.addEventListener('scroll', queuePlace, {passive:true, capture:true});
  window.addEventListener('resize', queuePlace, {passive:true});
  window.addEventListener('pagehide', dismiss);
  NS.store.watch((_settings, changes) => {
    if ('selectionPalette' in changes && document.documentElement.hasAttribute('data-imt-selection')) applySelectionPalette();
    if (['selectionTranslate','targetLang','provider','openai','allowFallback','transmartClientKeyChanged']
        .some(key => key in changes)) dismiss();
  });
})();
