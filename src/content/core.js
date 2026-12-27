/* 内容脚本公共层：设置读取、消息封装、页面内提示 UI。 */
(function (g) {
  'use strict';

  const NS = (g.__IMT__ = g.__IMT__ || {});
  const listeners = new Set();

  NS.util = {
    collapse(s) {
      return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    },
    host() {
      return location.hostname.replace(/^www\./, '');
    },
    isYouTube() {
      return /(^|\.)youtube\.com$/i.test(location.hostname) ||
        (/(^|\.)youtube-nocookie\.com$/i.test(location.hostname) && location.pathname.startsWith('/embed/'));
    },
    debounce(fn, ms) {
      let t = 0;
      const wrapped = (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
      };
      wrapped.cancel = () => clearTimeout(t);
      return wrapped;
    },
    sleep(ms) {
      return new Promise((r) => setTimeout(r, ms));
    },
    raf() {
      return new Promise((r) => requestAnimationFrame(() => r()));
    }
  };

  NS.store = {
    value: null,
    async load() {
      let raw = {};
      try {
        raw = await chrome.storage.sync.get(null);
      } catch (e) {
        raw = {};
      }
      this.value = g.IMT_MERGE(g.IMT_DEFAULTS, raw || {});
      return this.value;
    },
    async patch(partial) {
      const merged = g.IMT_MERGE(this.value || g.IMT_DEFAULTS, partial);
      await chrome.storage.sync.set(Object.fromEntries(Object.keys(partial).map(k => [k, merged[k]])));
      this.value = merged;
      return merged;
    },
    watch(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }
  };

  // Newer browsers restrict chrome.storage.local to extension pages and the worker.
  // Older browsers still deliver local events here. Never pass key values to watchers.
  function storageChanged(changes, area) {
    if (area === 'local' && changes.imtCacheGeneration) NS.yt?.clearCache();
    const next = {};
    if (area === 'local') {
      const current = NS.store.value;
      if (changes.transmartClientKey && current?.provider === 'transmart') next.transmartClientKeyChanged = true;
      if (changes.imtModelKeyGeneration && current?.provider === 'openai') {
        next.imtModelKeyGeneration = true;
        next.openai = current.openai;
      }
    } else if (area === 'sync') {
      for (const k of Object.keys(changes)) {
        if (Object.hasOwn(g.IMT_DEFAULTS, k)) next[k] = changes[k].newValue ?? g.IMT_DEFAULTS[k];
      }
      NS.store.value = g.IMT_MERGE(NS.store.value || g.IMT_DEFAULTS, next);
      if (next.openai) next.openai = NS.store.value.openai;
    }
    if (!Object.keys(next).length) return;
    for (const cb of listeners) {
      try {
        cb(NS.store.value, next);
      } catch (e) {
        /* noop */
      }
    }
  }
  chrome.storage.onChanged.addListener(storageChanged);
  chrome.runtime.onMessage.addListener(msg => {
    if (msg?.type === 'imt:local-changed' && Array.isArray(msg.keys)) {
      storageChanged(Object.fromEntries(msg.keys.map(k => [k, true])), 'local');
    }
  });

  NS.bg = (payload) =>
    new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(payload, (res) => {
          const err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!res) return reject(new Error('后台无响应'));
          resolve(res);
        });
      } catch (e) {
        reject(e);
      }
    });

  NS.configForRequest = (settings) => ({
    provider: settings.provider,
    targetLang: settings.targetLang,
    allowFallback: settings.allowFallback !== false,
    ...(settings.provider === 'openai' ? { openai: {
      baseUrl: settings.openai.baseUrl,
      model: settings.openai.model,
      temperature: settings.openai.temperature
    }} : {})
  });

  /* ---------------- 页面内 UI（Shadow DOM 隔离） ---------------- */

  const UI = (() => {
    let host = null;
    let shadow = null;
    let pillEl = null;
    let toastEl = null;
    let toastTimer = 0;
    let dismissTimer = 0;
    let pillTimer = 0;

    const CSS = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      .pill, .toast {
        position: fixed;
        right: 18px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
          "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        font-size: 13px;
        line-height: 1.4;
        color: #fdfcf7;
        background: rgba(20, 19, 15, .62);
        border: 1px solid rgba(255, 255, 255, .14);
        border-radius: 999px;
        padding: 8px 14px 8px 11px;
        display: flex;
        align-items: center;
        gap: 9px;
        box-shadow: 0 12px 32px rgba(20, 19, 15, .3);
        backdrop-filter: blur(16px) saturate(1.3);
        -webkit-backdrop-filter: blur(16px) saturate(1.3);
        pointer-events: auto;
        user-select: none;
        opacity: 0;
        transform: translateY(8px);
        transition: opacity .18s cubic-bezier(.22,1,.36,1), transform .18s cubic-bezier(.22,1,.36,1);
      }
      .pill { bottom: 18px; max-width: 340px; }
      .toast {
        bottom: 66px;
        border-radius: 16px;
        padding: 11px 14px;
        max-width: 420px;
        align-items: flex-start;
        gap: 10px;
        pointer-events: auto;
      }
      [hidden] { display: none !important; }
      .pill:not(.show), .toast:not(.show) { pointer-events: none; }
      .show { opacity: 1; transform: translateY(0); }
      .dot {
        width: 7px; height: 7px; border-radius: 50%;
        background: #c8e3b0; flex: none;
        box-shadow: 0 0 0 3px rgba(200, 227, 176, .18);
      }
      .dot.busy { background: #f2e45a; box-shadow: 0 0 0 3px rgba(242, 228, 90, .2); animation: pulse 1.2s ease-in-out infinite; }
      .dot.err { background: #f65b3c; box-shadow: 0 0 0 3px rgba(246, 91, 60, .22); }
      .pill.busy {padding-bottom:13px;background:rgba(20,19,15,.91);border-radius:16px;pointer-events:none}
      .rail {display:none;position:absolute;bottom:5px;left:14px;right:14px;height:3px;border-radius:4px;background:#ffffff30;overflow:hidden}
      .busy .rail {display:block}
      .rail i {display:block;height:100%;background:linear-gradient(90deg,#94dfbb,#ffec63);transform-origin:left;transition:transform .23s ease}
      .rail::after {content:"";position:absolute;inset:0;width:24%;background:linear-gradient(90deg,transparent,#fff9,transparent);animation:imt-glide 1.6s ease-in-out infinite}
      @keyframes imt-glide {from{transform:translateX(-100%)}to{transform:translateX(430%)}}
      @media(prefers-reduced-motion:reduce){.rail::after,.dot.busy{animation:none}.rail::after{display:none}.rail i{transition:none}}
      @keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
      .label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .count { color: rgba(253, 252, 247, .55); font-variant-numeric: tabular-nums; }
      .act {
        pointer-events: auto; cursor: pointer; border: 0;
        background: rgba(255, 255, 255, .12); color: #f2e45a;
        font: inherit; font-weight: 600; padding: 4px 10px; border-radius: 8px;
      }
      .act:hover { background: rgba(255, 255, 255, .2); }
      .msg { flex: 1; }
      .sub { color: rgba(242,244,248,.6); font-size: 12px; margin-top: 2px; }
    `;

    function ensure() {
      if (host && host.isConnected) return;
      host = document.createElement('div');
      host.id = 'imt-ui-host';
      host.style.cssText =
        'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
      shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = CSS;
      pillEl = document.createElement('div');
      pillEl.className = 'pill';
      pillEl.innerHTML = '<span class="dot"></span><span class="label"></span><span class="count"></span><span class="rail" role="progressbar"><i></i></span>';
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      toastEl.hidden = true;
      shadow.append(style, pillEl, toastEl);
      (document.body || document.documentElement).appendChild(host);
    }

    function pill(text, count, state) {
      ensure();
      const dot = pillEl.querySelector('.dot');
      dot.className = 'dot' + (state === 'busy' ? ' busy' : state === 'err' ? ' err' : '');
      pillEl.querySelector('.label').textContent = text;
      pillEl.querySelector('.count').textContent = count || '';
      pillEl.classList.toggle('busy',state==='busy');
      const rail=pillEl.querySelector('.rail');
      const fraction=/^(\d+)\/([1-9]\d*)$/.exec(count||'');
      const ratio=fraction?Math.min(1,+fraction[1]/+fraction[2]):0;
      rail.setAttribute('aria-label',text);
      if(fraction)rail.setAttribute('aria-valuenow',String(Math.round(ratio*100)));
      else rail.removeAttribute('aria-valuenow');
      rail.firstChild.style.transform='scaleX('+ratio+')';
      pillEl.classList.add('show');
      clearTimeout(pillTimer);
    }

    function cleanup() {
      if (host && !pillEl.classList.contains('show') && toastEl.hidden) {
        host.remove();
        host = shadow = pillEl = toastEl = null;
      }
    }

    function hidePill(delay) {
      if (!pillEl) return;
      clearTimeout(pillTimer);
      pillTimer = setTimeout(() => {
        pillEl?.classList.remove('show');
        setTimeout(cleanup, 250);
      }, delay == null ? 1200 : delay);
    }

    function toast(title, sub, opts) {
      ensure();
      const options = opts || {};
      clearTimeout(dismissTimer);
      toastEl.hidden = false;
      toastEl.innerHTML = '';
      const dot = document.createElement('span');
      dot.className = 'dot' + (options.tone === 'err' ? ' err' : '');
      const wrap = document.createElement('div');
      wrap.className = 'msg';
      const t = document.createElement('div');
      t.textContent = title;
      wrap.appendChild(t);
      if (sub) {
        const s = document.createElement('div');
        s.className = 'sub';
        s.textContent = sub;
        wrap.appendChild(s);
      }
      toastEl.append(dot, wrap);
      if (options.actionLabel) {
        const btn = document.createElement('button');
        btn.className = 'act';
        btn.textContent = options.actionLabel;
        btn.addEventListener('click', () => {
          try {
            options.onAction && options.onAction();
          } finally {
            dismiss();
          }
        });
        toastEl.appendChild(btn);
      }
      requestAnimationFrame(() => { if (toastEl && !toastEl.hidden) toastEl.classList.add('show'); });
      clearTimeout(toastTimer);
      toastTimer = setTimeout(dismiss, options.duration || 7000);
    }

    function dismiss() {
      if (!toastEl) return;
      toastEl.classList.remove('show');
      clearTimeout(toastTimer);
      clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => {
        if (toastEl) toastEl.hidden = true;
        cleanup();
      }, 220);
    }

    return { pill, hidePill, toast, dismiss };
  })();

  NS.ui = UI;
})(window);
