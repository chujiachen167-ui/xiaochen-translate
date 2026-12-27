/* Deliberate paragraph lookup and composition preview. No page mutations on hover. */
(() => {
  'use strict';
  const NS = globalThis.__IMT__;
  const skip = '[hidden],[inert],[aria-hidden="true"],[data-imt-skip],[translate="no"],[contenteditable]:not([contenteditable="false"]),.imt-trans,.imt-yt,#movie_player,#imt-ui-host';
  const editing = 'input,textarea,select,[role="textbox"],[role="searchbox"],[role="combobox"],[contenteditable]';
  const noHover = skip + ',' + editing + ',form,pre,code,button,nav,script,style,[role="button"],[role="menu"]';
  const secretName = /pass(word|code|phrase)|passwd|pwd|\bpin\b|token|secret|api.?key|auth|verification|one.?time|\botp\b|2fa|captcha|cvv|cvc|\bcc\s*(?:num|no|exp|name|code|id|csc)|card|credit|debit|bank|billing|payment|security|ssn|passport|social.?security|identity|e.?mail|phone|\btel\b|wallet|recovery|seed.?phrase|密码|口令|密钥|秘钥|授权码|验证|校验码|信用卡|卡号|银行卡|支付|安全码|助记词|身份证|手机号|邮箱/i;
  const secretText = /(?:\d[ -]?){12,}|^\s*\d{3,10}\s*$|\b(?:sk-|gh[pousr]_|eyJ)[A-Za-z0-9_\-]{12,}|-----BEGIN .*PRIVATE KEY|\b(?:password|passwd|secret|token|api.?key|verification code|otp|pin)\s*[:=]|(?:密码|验证码|密钥|口令)\s*[：:=]?\s*\S+/i;
  const modifiers = e => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.getModifierState?.('AltGraph');
  const hostName = id => IMT_PROVIDERS.find(p => p.id === id)?.label || (id === 'google' ? 'Google 翻译' : '翻译服务');
  let active, pointer, timer, leaveTimer, pressed = false;

  function visible(node) {
    if (!node?.isConnected || !node.getClientRects().length) return false;
    const style = getComputedStyle(node);
    if (style.visibility !== 'visible' || (style.webkitTextSecurity && style.webkitTextSecurity !== 'none')) return false;
    for (let el = node; el; el = el.parentElement) {
      if (getComputedStyle(el).opacity === '0') return false;
    }
    const extra = NS.store.value?.excludeSelectors?.trim();
    if (extra) {
      try { if (node.closest(extra) || node.querySelector(extra)) return false; } catch { return false; }
    }
    return true;
  }

  function isField(el) {
    return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text' &&
      /^(?:text)?$/i.test(el.getAttribute('type') || ''));
  }

  function safeField(el) {
    if (!isField(el) || !el.isConnected || el.matches(':disabled,[readonly]') ||
        el.closest(skip + ',[aria-readonly="true"],[role="combobox"]') || !visible(el)) return false;
    if (el.autocomplete && !/^(on|off)$/i.test(el.autocomplete)) return false;
    if (el.inputMode && !/^(text|search)$/i.test(el.inputMode)) return false;
    if (el.list || el.form?.querySelector('input[type="password"],[autocomplete^="cc-"],[autocomplete="one-time-code"]')) return false;
    const refs = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent);
    const hints = [el.id, el.name, el.placeholder, el.title, el.getAttribute('aria-label'), el.autocomplete,
      ...refs, ...Array.from(el.labels || [], label => label.textContent), el.form?.id, el.form?.name];
    return !secretName.test(hints.join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '));
  }

  function cancelHover() {
    clearTimeout(timer);
    pressed = false;
  }

  function close(restore = false, cancelPending = true) {
    if (cancelPending) clearTimeout(timer);
    clearTimeout(leaveTimer);
    const old = active;
    active = null;
    old?.host.remove();
    if (restore && old?.field?.isConnected) old.field.focus({preventScroll:true});
  }

  function live(card) {
    return active === card && card.host.isConnected && location.href === card.url;
  }

  function place(card) {
    if (!live(card)) return;
    const anchor = card.field?.getBoundingClientRect() || {left:card.x, top:card.y, bottom:card.y};
    const gap = 10, w = card.host.offsetWidth, h = card.host.offsetHeight;
    const below = innerHeight - anchor.bottom - gap;
    const y = below >= h || below >= anchor.top ? anchor.bottom + gap : anchor.top - h - gap;
    card.host.style.top = Math.max(gap, Math.min(innerHeight - h - gap, y)) + 'px';
    card.host.style.left = Math.max(gap, Math.min(innerWidth - w - gap, anchor.left)) + 'px';
  }

  const css = `
    * { box-sizing:border-box }
    [hidden] { display:none!important }
    section { display:flex; flex-direction:column; gap:10px; width:min(350px,calc(100vw - 20px));
      max-height:min(450px,calc(100vh - 20px)); overflow:auto; padding:12px 14px;
      border-radius:16px; border:1px solid #d7d0bf; background:#fffdf6; color:#272315;
      box-shadow:0 10px 32px #46351d30; font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;
      direction:ltr; letter-spacing:normal; text-align:start; text-transform:none }
    header,footer,label { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
    header { font-weight:650 } header::before { content:'译'; font-weight:750; font-size:12px; border-radius:50%;
      width:24px; height:24px; background:#fff098; display:grid; place-items:center }
    footer { justify-content:flex-end }
    button,select { border:0; border-radius:9px; padding:5px 10px; cursor:pointer; font:600 13px/1.5 system-ui,"Microsoft YaHei",sans-serif; color:inherit; background:#f3eedf }
    label { font-size:12px; font-weight:500; margin-inline-start:auto; gap:4px }
    #close { padding:0 6px; background:none; font-size:20px; line-height:1.35; margin-inline-start:auto }
    #translate,#apply,#undo { background:#fff098 }
    button:hover,select:hover { background:#ffe573!important }
    :focus-visible { outline:2px solid #906f16; outline-offset:2px }
    p { margin:0; overflow-wrap:anywhere; white-space:pre-wrap; user-select:text; text-align:start }
    #source { font-size:13px; max-height:96px; overflow:auto; background:#f5f0e3; padding:8px 10px; border-radius:9px; color:#5f5644 }
    #result { font-size:15px; max-height:180px; overflow:auto }
    #source,#result { flex-shrink:0 }
    #notice { font-size:12px; color:#605744 }
    #notice.error { color:#983718 }
    footer:empty,footer:not(:has(button:not([hidden]))) { display:none }
    @media (prefers-reduced-motion:no-preference) {
      section { animation:enter .14s ease-out }
      @keyframes enter { from { opacity:.3; transform:translateY(4px) } }
    }
  `;

  function makeCard(card) {
    close();
    const host = document.createElement('div');
    host.setAttribute('data-imt-skip', '');
    host.setAttribute('translate', 'no');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;width:max-content;max-width:calc(100vw - 20px)';
    const shadow = host.attachShadow({mode:'closed'});
    const add = (parent, tag, text = '', id = '') => {
      const el = document.createElement(tag);
      if (id) el.id = id;
      el.textContent = text;
      parent.append(el);
      return el;
    };
    const button = (parent, id, text, handler) => {
      const el = add(parent, 'button', text, id);
      el.type = 'button';
      el.addEventListener('click', handler);
      return el;
    };
    add(shadow, 'style', css);
    const panel = add(shadow, 'section');
    panel.lang = 'zh-CN';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', card.field ? '输入框翻译' : '悬停翻译');
    const head = add(panel, 'header');
    const name = card.field ? (card.partial ? '翻译选中部分' : '翻译全文') : '悬停翻译';
    add(head, 'span', name);
    const label = add(head, 'label', '译为');
    const lang = add(label, 'select', '', 'language');
    for (const l of IMT_LANGUAGES) lang.add(new Option(l.label, l.code));
    lang.value = card.field ? 'en' : NS.store.value.targetLang;
    button(head, 'close', '×', () => close(true)).setAttribute('aria-label', '关闭翻译');
    if (card.field) {
      const source = add(panel, 'p', card.text, 'source');
      source.dir = 'auto';
    }
    const output = add(panel, 'p', '', 'result');
    output.dir = 'auto';
    output.hidden = true;
    const info = add(panel, 'p', '', 'notice');
    info.setAttribute('role', 'status');
    output.setAttribute('aria-live', 'polite');
    const actions = add(panel, 'footer');
    const copy = button(actions, 'copy', '复制译文', () => copyResult(card));
    const apply = button(actions, 'apply', card.partial ? '替换选中部分' : '替换全文', () => writeResult(card, false));
    const undo = button(actions, 'undo', '撤销替换', () => writeResult(card, true));
    const run = button(actions, 'translate', '翻译预览', () => translate(card, run.textContent === '重试'));
    copy.hidden = apply.hidden = undo.hidden = true;
    Object.assign(card, {host, lang, output, info, copy, apply, undo, run, sequence:0, url:location.href});
    active = card;
    lang.onchange = () => {
      card.sequence++;
      output.hidden = copy.hidden = apply.hidden = true;
      if (card.field) prompt(card);
      else translate(card);
    };
    for (const type of ['pointerup','selectstart','keydown','keyup']) {
      shadow.addEventListener(type, event => event.stopPropagation());
    }
    document.documentElement.append(host);
    place(card);
  }

  function notice(card, message, error = false) {
    card.info.textContent = message;
    card.info.classList.toggle('error', error);
    place(card);
  }

  function prompt(card) {
    const {provider} = NS.store.value;
    card.run.hidden = false;
    card.run.textContent = '翻译预览';
    const destination = provider === 'mock' ? '本地演示，不联网。' :
      '点击后将上方文字交给' + hostName(provider) + '，仅用这一通道。';
    notice(card, destination + '译文在本机缓存，请勿翻译敏感内容。');
  }

  function unchanged(card, original = true) {
    if (!live(card) || !safeField(card.field) || card.field.value !== (original ? card.original : card.applied)) {
      if (active === card) {
        close();
        NS.ui.toast('输入框已变化', '未写入任何内容。请重新按 Alt + J。');
      }
      return false;
    }
    return true;
  }

  async function translate(card, manualRetry = false) {
    if (!live(card) || (card.field && !unchanged(card))) return;
    const sourceStillVisible = () => hoveredBlock(card.block) === card.block &&
      visible(card.block) && NS.util.collapse(card.block.innerText) === card.text;
    if (card.block && !sourceStillVisible()) return close();
    const seq = ++card.sequence;
    const current = () => live(card) && card.sequence === seq;
    const target = card.lang.value;
    const keyboard = card.field && document.activeElement === card.host;
    const config = NS.configForRequest({...NS.store.value, targetLang:target});
    if (card.field) config.allowFallback = false;
    card.output.hidden = card.copy.hidden = card.apply.hidden = card.run.hidden = true;
    notice(card, '正在翻译…');
    try {
      const result = await NS.bg({type:'imt:translate', texts:[card.text], target, config, manualRetry});
      if (!current() || (card.field && !unchanged(card))) return;
      if (card.block && !sourceStillVisible()) return close();
      const text = result?.results?.[0]?.trim();
      if (!result?.ok || !text) throw new Error('empty');
      card.output.textContent = text;
      card.output.lang = target;
      card.copy.textContent = '复制译文';
      card.output.hidden = card.copy.hidden = false;
      card.apply.hidden = !card.field;
      const from = result.cached ? '本机缓存' : hostName(result.provider || config.provider);
      notice(card, from + (card.field ? ' · 仅替换文本，不提交表单' : ' · Esc 收起'));
      if (keyboard && document.activeElement === document.body) card.copy.focus({preventScroll:true});
    } catch {
      if (!current()) return;
      card.run.textContent = '重试';
      card.run.hidden = false;
      notice(card, '没有收到译文，请检查当前通道。', true);
      if (keyboard && document.activeElement === document.body) card.run.focus({preventScroll:true});
    }
  }

  async function copyResult(card) {
    if (!live(card)) return;
    try {
      await navigator.clipboard.writeText(card.output.textContent);
      if (live(card)) card.copy.textContent = '已复制';
    } catch {
      if (live(card)) notice(card, '请选中译文后按 Ctrl+C 或 ⌘C 复制。', true);
    }
  }

  function writeResult(card, undo) {
    if (!unchanged(card, !undo)) return;
    const {field, start} = card;
    const replacement = undo ? card.text : card.output.textContent.replace(/\r\n?/g, '\n');
    const end = undo ? start + card.inserted.length : card.end;
    const value = field.value.slice(0, start) + replacement + field.value.slice(end);
    if (field.maxLength >= 0 && value.length > field.maxLength ||
        (field instanceof HTMLInputElement && replacement.includes('\n'))) {
      return notice(card, '译文超过输入限制，可改用复制。', true);
    }
    field.focus({preventScroll:true});
    if (!unchanged(card, !undo)) return;
    field.setRangeText(replacement, start, end, 'end');
    if (undo) field.setSelectionRange(card.oldStart, card.oldEnd);
    field.dispatchEvent(new InputEvent('input', {bubbles:true, composed:true, data:replacement,
      inputType:undo ? 'historyUndo' : 'insertReplacementText'}));
    if (!live(card)) return;
    if (field.value !== value) {
      close();
      NS.ui.toast('网站调整了输入内容', '请检查文本。');
      return;
    }
    if (undo) return close();
    card.inserted = replacement;
    card.applied = value;
    card.undo.hidden = false;
    card.apply.hidden = true;
    card.lang.disabled = true;
    notice(card, '已替换，可按 Ctrl+Z 撤销。');
    card.undo.focus({preventScroll:true});
  }

  function startInput(field) {
    cancelHover();
    close();
    if (!safeField(field)) {
      NS.ui.toast('此处不支持输入翻译', '请使用普通文本框，避开敏感表单。');
      return;
    }
    const original = field.value;
    const oldStart = field.selectionStart, oldEnd = field.selectionEnd;
    const partial = oldStart !== oldEnd;
    const raw = partial ? original.slice(oldStart, oldEnd) : original;
    const text = raw.trim();
    if (!text) return NS.ui.toast('请先输入或选中文字');
    if (text.length > 4000) return NS.ui.toast('请选中不超过 4,000 个字符');
    if (secretText.test(text)) return NS.ui.toast('可能包含敏感信息，未翻译');
    // Keep surrounding spaces and preserve the entire value for a compare-before-write check.
    const start = (partial ? oldStart : 0) + raw.indexOf(text);
    const card = {field, original, text, partial, oldStart, oldEnd, start, end:start + text.length};
    makeCard(card);
    prompt(card);
    card.run.focus({preventScroll:true});
  }

  // Only accept visible prose. Never read a container's descendants across an editor.
  function hoveredBlock(node) {
    if (!node?.closest || node.closest(noHover) || document.designMode === 'on') return null;
    const prose = 'p,li,dd,dt,h1,h2,h3,h4,h5,h6,figcaption,blockquote,td,th';
    const el = node.closest(prose) || node;
    if (el.querySelector(prose)) return null;
    if (el.matches('body,html,main,article,section') || el.querySelector(noHover)) return null;
    return el;
  }

  function startHover() {
    if (!pressed || !pointer || active?.field || !NS.store.value?.hoverTranslate) return;
    const {x,y} = pointer;
    const block = hoveredBlock(document.elementFromPoint(x,y));
    if (!block || !visible(block) || !getSelection()?.isCollapsed || document.documentElement.hasAttribute('data-imt-selection')) return;
    if (document.activeElement?.closest(editing)) return;
    const text = NS.util.collapse(block.innerText);
    if (!text || text.length > 2000 || secretText.test(text) || !/\p{L}/u.test(text)) return;
    if (block === active?.block && text === active.text) return;
    const card = {block, text, x, y};
    makeCard(card);
    translate(card);
  }

  function move(event) {
    if (!event.isTrusted || !NS.store.value?.hoverTranslate || active?.field || event.pointerType === 'touch') return;
    if (event.buttons) return cancelHover();
    if (active && event.target === active.host) {
      clearTimeout(leaveTimer);
      clearTimeout(timer);
      return;
    }
    const {clientX:x, clientY:y} = event;
    if (active) {
      clearTimeout(leaveTimer);
      if (!active.block.contains(event.target)) {
        const previous = active;
        leaveTimer = setTimeout(() => {
          // Preserve the next paragraph's independent dwell timer while Alt stays down.
          if (active === previous && document.activeElement !== active.host) close(false, false);
        }, 420);
      }
    }
    if (pointer && pointer.node === event.target && Math.abs(pointer.x-x) < 4 && Math.abs(pointer.y-y) < 4) return;
    pointer = {x,y,node:event.target};
    clearTimeout(timer);
    if (pressed && modifiers(event)) timer = setTimeout(startHover, 450);
  }

  function onKey(event) {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing) return;
    if (active && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelHover();
      close(true);
      return;
    }
    if (active?.applied && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
        event.code === 'KeyZ' && (event.target === active.host || event.target === active.field)) {
      event.preventDefault();
      event.stopPropagation();
      writeResult(active, true);
      return;
    }
    if (event.repeat) return;
    if (event.code !== 'AltLeft') cancelHover();
    if (!modifiers(event)) return;
    if (event.code === 'KeyJ' && NS.store.value?.inputTranslate && isField(event.target) && document.activeElement === event.target) {
      event.preventDefault();
      event.stopPropagation();
      startInput(event.target);
    } else if (event.code === 'AltLeft' && NS.store.value?.hoverTranslate && !event.target.closest?.(editing) && !active?.field) {
      pressed = true;
      if (pointer) timer = setTimeout(startHover, 450);
    }
  }

  function reset() {
    if (!active && !pointer && !pressed) return;
    cancelHover();
    pointer = null;
    close();
  }

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', event => { if (event.key === 'Alt') cancelHover(); }, true);
  window.addEventListener('pointermove', move, {capture:true, passive:true});
  window.addEventListener('pointerdown', event => {
    if (!active || event.target !== active.host) reset();
  }, true);
  window.addEventListener('scroll', event => {
    if (event.target !== active?.host && (!active?.field || event.target !== active.field)) reset();
  }, {capture:true, passive:true});
  window.addEventListener('resize', () => { if (active) place(active); });
  window.addEventListener('blur', reset);
  window.addEventListener('pagehide', reset);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
  NS.store.watch((_settings, changes) => {
    if (['hoverTranslate','inputTranslate','targetLang','provider','openai','allowFallback','transmartClientKeyChanged','excludeSelectors']
        .some(key => key in changes)) reset();
  });
})();
