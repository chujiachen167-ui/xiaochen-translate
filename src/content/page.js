/* 网页正文双语对照引擎：分段 → 批量翻译 → 原位插入译文。 */
(function (g) {
  'use strict';

  const NS = g.__IMT__;
  if (!NS) return;
  const U = NS.util;
  const compact = NS.compact;

  const CONTROL = 'button,[role="button"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="tab"],[role="switch"]';
  const ASSISTIVE = '.sr-only,.screen-reader-only,.screen-reader-text,.visually-hidden,.visuallyHidden';
  const EXCLUDED = [
    '#imt-ui-host,#movie_player,#shorts-player,.ytp-caption-window-container,.imt-yt,.imt-trans',
    '[inert],[role="progressbar"],[role="timer"]', ASSISTIVE,
    'script,style,noscript,template,code,pre,kbd,samp,var,textarea,input,select,option,svg,canvas',
    'iframe,video,audio,object,embed,map,area,math,progress,meter',
    '[translate="no"],[data-imt-skip],[hidden],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"])',
    '[role="slider"],[role="textbox"],[role="searchbox"],[role="combobox"]'
  ].join(',');
  const STATE = {
    on: false,
    settings: null,
    generation: 0,
    running: false,
    wake: null,
    reprioritize: false,
    units: new Map(),
    anchors: new Map(),
    queue: new Map(),
    failed: new Set(),
    usedFallbacks: new Set(),
    pendingCount: 0,
    counts: 0,
    termGroups: new WeakMap(),
    changedMenus: new Set(),
    localLabels: 0,
    protectedNames: 0,
    observer: null,
    url: location.href,
    pending: new Set()
  };

  let styleCache = new WeakMap();
  let concealed = new WeakSet();
  let inspected = new WeakSet();
  let scanTimer = 0;
  let urlTimer = 0;
  let emptyHintShown = false;
  let extraExclusions = '';
  let oldScale = '';
  let oldPriority = '';

  /* ---------------- DOM 判定 ---------------- */

  function styleOf(el) {
    let s = styleCache.get(el);
    if (!s) {
      s = getComputedStyle(el);
      styleCache.set(el, s);
      if (compact) {
        inspected.add(el);
        if (isHiddenStyle(s) || noTextInk(s,el)) concealed.add(el);
      }
    }
    return s;
  }

  function isHiddenStyle(s) {
    if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || s.opacity === '0') return true;
    if (s.contentVisibility==='hidden' || s.opacity && +s.opacity<0.01) return true;
    // Tiny clipped labels are not necessarily absolutely positioned.
    if (s.display!=='inline' && s.display!=='contents') {
      const tiny=(n,v)=>parseFloat(n)<=1 && /^(hidden|clip)$/.test(v);
      if (tiny(s.width,s.overflowX||s.overflow) || tiny(s.height,s.overflowY||s.overflow)) return true;
    }
    if (s.clip && s.clip !== 'auto') return true;
    if (s.clipPath && s.clipPath !== 'none' && /inset\(\s*50%/.test(s.clipPath)) return true;
    if (parseFloat(s.textIndent) <= -999) return true;
    return false;
  }

  function noTextInk(s,el) {
    return parseFloat(s.fontSize)===0 || !el?.hasAttribute('data-imt-narrow') && /^(transparent|rgba\(.+,\s*0\))$/.test(s.webkitTextFillColor || s.color || '');
  }

  function excludedByTree(el) {
    const details=el.closest('details:not([open])');
    if (details && el!==details && !details.querySelector(':scope > summary')?.contains(el)) return true;
    return el.closest(EXCLUDED) || (extraExclusions && el.closest(extraExclusions));
  }

  function isBlockDisplay(display) {
    return !!display && display !== 'inline' && display !== 'contents' && display !== 'none' && !display.startsWith('ruby');
  }

  function shouldSkipEl(el) {
    if (compact && el.matches(ASSISTIVE)) concealed.add(el);
    return el.isContentEditable || el.matches(EXCLUDED) || (extraExclusions && el.matches(extraExclusions));
  }

  /* ---------------- 文本筛选 ---------------- */

  function isNoise(text) {
    if (/^\(?\d[\d.,]*\s?[kKmMbB]\+?\)?$/.test(text)) return true;
    if (/^[\s\p{P}\p{S}\d]+$/u.test(text)) return true;
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return true;
    if (/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(text)) return true;
    if (/^[\w-]+\.(png|jpe?g|gif|svg|webp|css|js|json|pdf)$/i.test(text)) return true;
    return false;
  }

  function alreadyInTarget(text, lang, anchor) {
    if (!lang) return false;
    const han = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
    const hangul = (text.match(/[\uac00-\ud7af]/g) || []).length;
    const latin = (text.match(/[A-Za-z\u00c0-\u024f]/g) || []).length;
    const declared = anchor.closest('[lang]')?.lang?.toLowerCase() || '';
    if (lang.startsWith('zh')) {
      // A shared Han alphabet does not make Japanese, Simplified and Traditional equivalent.
      if (/^ja(?:-|$)/.test(declared)) return false;
      if (lang === 'zh-CN' && /^zh-(?:hant|tw|hk|mo)(?:-|$)/.test(declared)) return false;
      if (lang === 'zh-TW' && /^zh-(?:hans|cn|sg)(?:-|$)/.test(declared)) return false;
      return han >= 2 && hangul === 0 && kana === 0 && han >= latin;
    }
    if (lang === 'ja') return kana >= 2 || (han >= 2 && latin === 0 && /^ja(?:-|$)/.test(declared));
    if (lang === 'ko') return hangul >= 2;
    if (lang === 'en') return latin >= 3 && !/[^\p{ASCII}]/u.test(text.replace(/[\p{P}\p{S}]/gu, '')) &&
      /^en(?:-|$)/.test(declared);
    return false;
  }

  /* ---------------- 扫描 ---------------- */

  function buildUnit(anchor, nodes) {
    const refNode = nodes[nodes.length - 1];
    if (!refNode?.parentNode || STATE.units.has(refNode)) return null;

    let text = '';
    for (const n of nodes) text += n.textContent || '';
    text = U.collapse(text);
    if (text.length < 2) return null;
    if (isNoise(text)) return null;
    if (!STATE.settings) return null;
    if (alreadyInTarget(text, STATE.settings.targetLang, anchor)) return null;

    const unit={anchor,nodes,refNode,text};
    if (compact && !compact.readable(unit)) return null;
    unit.compact=compact?.needsCompact(unit,styleOf);
    return unit;
  }

  function controlText(el,nodes) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      if (excludedByTree(parent) || noTextInk(styleOf(parent),parent)) continue;
      let ancestor = parent;
      while (ancestor !== el && !isHiddenStyle(styleOf(ancestor))) ancestor = ancestor.parentElement;
      if (ancestor===el && (!compact || compact.hasInk(walker.currentNode))) {
        parts.push(walker.currentNode.data);
        nodes?.push(walker.currentNode);
      }
    }
    return U.collapse(parts.join(' '));
  }

  function walkControl(el, units) {
    if (!compact || !STATE.settings.translateButtons || STATE.units.has(el) || el.hasAttribute('data-imt-label')) return;
    const nodes=[];
    const text = controlText(el,nodes);
    if (text.length >= 2 && text.length <= 500 && !isNoise(text) && !alreadyInTarget(text, STATE.settings.targetLang, el)) {
      units.push({ anchor: el, refNode: el, nodes, text, control: true, compact:true });
    }
  }

  function hasSkippedDescendants(child) {
    if (!child.childElementCount) return false;
    if (child.querySelector(CONTROL + ',' + EXCLUDED)) return true;
    if (extraExclusions && child.querySelector(extraExclusions)) return true;
    for (const descendant of child.querySelectorAll('*')) {
      if (isHiddenStyle(styleOf(descendant)) || noTextInk(styleOf(descendant),descendant)) return true;
    }
    return false;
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
        if (!noTextInk(st,el) && (node.data.trim() || run.length)) run.push(node);
        continue;
      }
      if (node.nodeType !== 1) continue;
      const child = node;
      if (child.tagName === 'BR') {
        flush();
        continue;
      }
      if ((el.tagName==='DETAILS' && !el.open && child.tagName!=='SUMMARY') || shouldSkipEl(child)) {
        flush();
        continue;
      }
      const cs = styleOf(child);
      if (isHiddenStyle(cs)) {
        flush();
        continue;
      }
      // display:contents 的元素不生成盒子，但子元素仍参与父级排版，必须继续下钻
      const navLink=child.tagName==='A' && child.closest('nav,[role="navigation"],[role="menu"],[role="toolbar"]');
      if (navLink || noTextInk(cs,child) || child.matches(CONTROL+',label,summary') || cs.display === 'contents' || isBlockDisplay(cs.display) || hasSkippedDescendants(child)) {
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
    if (!element?.closest || excludedByTree(element)) return units;
    // A change inside a hidden panel can enter the scanner below the hidden ancestor.
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (isHiddenStyle(styleOf(parent))) return units;
    }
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
    span.className = 'imt-trans';
    span.setAttribute('lang', STATE.settings.targetLang);
    span.setAttribute('dir', 'auto');
    span.textContent = text;
    if (unit.animateEntry && STATE.settings.style === 'gradual' &&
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
    unit.span = span;
    compact?.watchBlock(unit);
    STATE.counts += 1;
    return true;
  }

  /* ---------------- 翻译调度 ---------------- */

  function pill(text, count, state) {
    NS.ui.pill(text, count, state);
  }

  function applyResult(unit, translation) {
    if (!unit.refNode.isConnected || !unit.anchor.contains(unit.refNode)) return;
    if (excludedByTree(unit.anchor) || compact && !compact.readable(unit)) return;
    if (compact && unit.compact) {
      const value=String(translation||'').trim();
      if (!value || value===unit.text) return;
      const source=unit.control ? controlText(unit.anchor) : U.collapse(unit.nodes.map(node=>node.textContent).join(''));
      if (source!==unit.text || unit.control && !STATE.settings.translateButtons) return;
      compact.add(unit,value,STATE.settings.fontScale);
      STATE.counts++;
      return;
    }
    if (U.collapse(unit.nodes.map(node => node.textContent).join('')) !== unit.text) {
      scheduleScan(unit.anchor);
      return;
    }
    insertTranslation(unit, translation);
  }

  function pageProgress() {
    return {
      done: STATE.units.size - STATE.pendingCount - STATE.failed.size,
      failed: STATE.failed.size,
      ...(STATE.usedFallbacks.size && {fallbacks:[...STATE.usedFallbacks]}),
      compactHint: compact?.hiddenCount() || 0,
      compactDirect: compact?.directCount() || 0,
      compactPaired: compact?.pairedCount() || 0,
      localLabels: STATE.localLabels,
      protectedNames: STATE.protectedNames,
      compactRevision: compact?.listRevision() || 0,
      pending: STATE.pendingCount,
      busy: STATE.on && (STATE.running || STATE.pending.size > 0)
    };
  }

  function enqueue(unit, retry) {
    let group = STATE.queue.get(unit.text);
    if (!group) {
      group = { checked: false, units: new Set() };
      STATE.queue.set(unit.text, group);
    }
    if (retry) group.retry = retry;
    group.units.add(unit);
    STATE.pendingCount++;
  }

  function forget(unit) {
    const { refNode, text, anchor } = unit;
    STATE.units.delete(refNode);
    STATE.failed.delete(unit);
    const group = STATE.queue.get(text);
    if (group?.units.delete(unit)) {
      STATE.pendingCount--;
      if (!group.units.size) STATE.queue.delete(text);
    }
    const siblings = STATE.anchors.get(anchor);
    siblings.delete(unit);
    if (!siblings.size) STATE.anchors.delete(anchor);
    if (unit.termRoot) STATE.termGroups.get(unit.termRoot)?.delete(unit);
    if (unit.localLabel) STATE.localLabels--;
    if (unit.protectedName) STATE.protectedNames--;
    if (unit.span || unit.label) STATE.counts--;
    compact?.forget(unit);
    unit.span?.remove();
  }

  function finishGroup(text, group, value) {
    // A paragraph may have been removed and replaced while waiting for a reply.
    if (STATE.queue.get(text) !== group) return;
    STATE.queue.delete(text);
    STATE.pendingCount -= group.units.size;
    for (const unit of group.units) {
      if (!unit.refNode.isConnected || !unit.anchor.contains(unit.refNode)) {
        forget(unit);
      } else if (!value) {
        STATE.failed.add(unit);
      } else {
        applyResult(unit, value);
      }
    }
  }

  function prioritize() {
    STATE.reprioritize = false;
    const visible = [], rest = [], controls = [];
    for (const entry of STATE.queue) {
      let inViewport = false;
      let controlOnly = true;
      for (const unit of entry[1].units) {
        if (unit.control) continue;
        controlOnly = false;
        const rect = unit.anchor.getBoundingClientRect();
        unit.animateEntry = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
        if (unit.animateEntry) inViewport = true;
      }
      (controlOnly ? controls : inViewport ? visible : rest).push(entry);
    }
    STATE.queue = new Map(visible.concat(rest, controls));
  }

  async function drainQueue() {
    if (STATE.running) {STATE.wake?.();return;}
    if (!STATE.on || !STATE.queue.size) return;
    STATE.running = true;
    const generation = STATE.generation;
    const settings = STATE.settings;
    const config = NS.configForRequest(settings);
    const current = () => STATE.on && STATE.generation === generation;
    // Bing accepts one text per request. Keep three independent slots busy
    // and release a slot immediately when its own translation arrives.
    const active=new Set();
    async function translateOne(text,group){
        active.add(group);
        const progress=()=>pageProgress().done+'/'+STATE.units.size;
        pill('翻译中',progress(),'busy');
        const waiting=setTimeout(()=>{
          if(current())pill('正在等待 Microsoft 翻译',progress(),'busy');
        },1800);
        let reply;
        try{
          reply=await NS.bg({type:'imt:translate',config,target:settings.targetLang,texts:[text]});
        }catch{/* Only this paragraph failed. */}
        finally{clearTimeout(waiting);}
        if(!current())return;
        if(reply?.ok && reply.provider && reply.provider!==config.provider)STATE.usedFallbacks.add(reply.provider);
        finishGroup(text,group,reply?.ok && reply.results?.[0]);
        compact?.flush();
        pill('翻译中',progress(),'busy');
    }
    try {
      while (current() && (STATE.queue.size || active.size)) {
        if (STATE.reprioritize) prioritize();
        let next;
        for(const entry of STATE.queue)if(!active.has(entry[1])){next=entry;break;}
        if(!next || active.size===3 || (active.size && next[1].retry?.pending)){
          // A delayed full-page scan may add work while only one viewport
          // request is in flight. Wake on either event, without polling.
          await new Promise(resolve=>{STATE.wake=resolve;});
          if(current())STATE.wake=null;
          continue;
        }
        const first=next[1];
        const lookup = !first.checked;
        // A single uncached text probes recovery. Keep other retries behind the cooldown until it succeeds.
        const probe = !lookup && first.retry?.pending === true;
        if(!lookup && !probe && config.provider==='bing'){
          const [text,group]=next;
          translateOne(text,group).catch(()=>{
            if(current())finishGroup(text,group,null);
          }).finally(()=>{
            active.delete(group);
            if(current())STATE.wake?.();
          });
          continue;
        }
        const size = lookup ? 128 : probe ? 1 : 12;
        const batch = [];
        for (const entry of STATE.queue) {
          if(active.has(entry[1]))continue;
          if (entry[1].checked !== first.checked || batch.length === size) break;
          if (!lookup && batch.length && entry[1].retry?.pending) break;
          batch.push(entry);
        }
        const progress = pageProgress();
        pill('翻译中', progress.done + '/' + STATE.units.size, 'busy');
        let reply;
        const waiting = lookup ? null : setTimeout(() => {
          if (current()) {
            const service = g.IMT_PROVIDERS.find(p => p.id === config.provider)?.label || '翻译服务';
            pill('正在等待' + service, pageProgress().done + '/' + STATE.units.size, 'busy');
          }
        }, 1800);
        try {
          if (probe) first.retry.pending = false;
          reply = await NS.bg({
            type: lookup ? 'imt:cache-lookup' : 'imt:translate', config, target: settings.targetLang,
            ...(probe && { manualRetry: true }),
            texts: batch.map(([text]) => text)
          });
        } catch {
          // A cache read failure can still be served by the normal translation path.
          reply = null;
        } finally {
          clearTimeout(waiting);
        }
        if (!current()) return;
        if (!lookup && reply?.ok && reply.provider) {
          for(const id of reply.provider.split(','))if(id!==config.provider)STATE.usedFallbacks.add(id);
        }
        batch.forEach(([text, group], index) => {
          const result = reply?.ok && reply.results?.[index];
          if (!result && lookup) group.checked = true;
          else finishGroup(text, group, result);
        });
        compact?.flush();
      }
    } finally {
      if (current()) {
        STATE.running = false;
        if (STATE.failed.size) {
          pill('网页文字 · ' + STATE.failed.size + ' 段翻译失败', '', 'err');
          const reading=NS.comics?.state().imageBook;
          NS.ui.toast('部分网页文字翻译失败', reading?'重试仅处理网页文字。翻译漫画请在图上开启「本书连译」。':'可重试失败段落，或在设置中检查翻译通道。', {
            tone: 'err', actionLabel: '重试', duration: 9000, onAction: retryFailed
          });
          NS.ui.hidePill(9000);
        } else {
          const hint=compact?.hiddenCount() || compact?.directCount() ? ' · 窄处悬停查看对照' : '';
          pill(STATE.counts > 0 ? '已翻译 ' + STATE.counts + ' 段'+hint : '没有需要翻译的内容', '', 'ok');
          NS.ui.hidePill(2200);
        }
      }
    }
  }

  function retryFailed() {
    const count = STATE.failed.size;
    NS.ui.dismiss?.();
    const retry = { pending: true };
    for (const unit of STATE.failed) enqueue(unit, retry);
    STATE.failed.clear();
    STATE.reprioritize = true;
    drainQueue();
    return count;
  }

  /* ---------------- 扫描循环 ---------------- */

  function flushScan(preview = false) {
    if (!STATE.on) return;
    styleCache = new WeakMap();
    const scopes = new WeakMap();
    const roots = STATE.pending;
    for (const menu of STATE.changedMenus) {
      const group=STATE.termGroups.get(menu);
      if (!group?.size || !menu.isConnected) continue;
      for (const unit of group) {
        const value=NS.uiTerms.resolve(unit,STATE.settings,scopes);
        if (unit.termValue!==value?.label) {
          roots.add(unit.anchor);
          forget(unit);
        }
      }
    }
    STATE.changedMenus.clear();
    STATE.pending = new Set();
    for (const root of roots) {
      for (const unit of collectFrom(root)) {
        if (STATE.units.has(unit.refNode)) continue;
        STATE.units.set(unit.refNode, unit);
        if (!STATE.anchors.has(unit.anchor)) STATE.anchors.set(unit.anchor, new Set());
        STATE.anchors.get(unit.anchor).add(unit);
        // Resolve local UI text per occurrence, not per source string. The same
        // word in an article or a different menu may have a different meaning.
        const term=NS.uiTerms?.resolve(unit,STATE.settings,scopes);
        if (unit.termRoot) {
          unit.termValue=term?.label;
          if (!STATE.termGroups.has(unit.termRoot)) STATE.termGroups.set(unit.termRoot,new Set());
          STATE.termGroups.get(unit.termRoot).add(unit);
        }
        if (term?.keep) {
          unit.protectedName=true;
          STATE.protectedNames++;
        } else if (term) {
          unit.localLabel=true;
          STATE.localLabels++;
          applyResult(unit,term.label);
        } else enqueue(unit);
      }
    }
    compact?.flush();
    if (STATE.queue.size) {
      STATE.reprioritize = true;
      drainQueue();
    } else if (!preview && STATE.units.size && !STATE.running) {
      NS.ui.hidePill(0);
    } else if (!preview && !emptyHintShown && !STATE.units.size) {
      emptyHintShown = true;
      NS.ui.hidePill(0);
      NS.ui.toast('没有找到可翻译的内容', '', { duration: 4000 });
    }
  }

  function scheduleScan(root, delay = 60) {
    if (!STATE.on) return;
    if (root) STATE.pending.add(root);
    if (!scanTimer && STATE.pending.size) scanTimer = setTimeout(() => {
      scanTimer = 0;
      flushScan();
    }, delay);
  }

  function onScroll() {
    if (STATE.queue.size) STATE.reprioritize = true;
  }

  // Issue the first request from the reader's viewport before walking a long document.
  function startScan() {
    if (document.elementFromPoint) {
      const roots = new Set();
      for (let y = 20; y < innerHeight; y += 80) {
        const el = document.elementFromPoint(innerWidth / 2, y);
        const block = el && nearestBlock(el);
        if (block?.matches('p,h1,h2,h3,h4,h5,h6,li,td,th,figcaption') && block.childElementCount < 32) {
          roots.add(block);
        }
      }
      if (roots.size) {
        STATE.pending = roots;
        flushScan(true);
      }
    }
    scheduleScan(document.body, STATE.units.size ? 32 : 0);
  }

  /* ---------------- 开关 ---------------- */

  async function enable() {
    if (STATE.on) return;
    STATE.on = true;
    const generation = ++STATE.generation;
    if (!STATE.settings) await NS.store.load();
    if (STATE.generation !== generation) return;
    STATE.settings = NS.store.value;
    emptyHintShown = false;
    extraExclusions = STATE.settings.excludeSelectors?.trim() || '';
    if (extraExclusions) {
      try { document.body.matches(extraExclusions); } catch { extraExclusions = ''; }
    }
    const html = document.documentElement;
    oldScale = html.style.getPropertyValue('--imt-scale');
    oldPriority = html.style.getPropertyPriority('--imt-scale');
    html.classList.add('imt-on', 'imt-style-' + (STATE.settings.style || 'muted'));
    applyScale();
    pill('开始翻译', '', 'busy');

    compact?.start();
    STATE.observer = new MutationObserver(onMutations);
    STATE.observer.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributeFilter: ['contenteditable', 'translate', 'data-imt-skip', 'hidden', 'aria-hidden', 'role','open','inert',
        ...(compact ? ['class','style'] : [])]
    });
    startUrlWatch();
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    startScan();
  }

  function disable() {
    if (!STATE.on) return;
    STATE.on = false;
    STATE.wake?.();STATE.wake=null;
    STATE.usedFallbacks.clear();
    STATE.generation++;
    STATE.running = false;
    STATE.pending.clear();
    STATE.changedMenus.clear();
    clearTimeout(scanTimer);
    scanTimer = 0;
    document.removeEventListener('scroll', onScroll, true);
    if (STATE.observer) {
      STATE.observer.disconnect();
      STATE.observer = null;
    }
    stopUrlWatch();
    compact?.stop();
    concealed=new WeakSet();
    inspected=new WeakSet();
    const html = document.documentElement;
    html.classList.remove('imt-on', 'imt-style-muted', 'imt-style-plain', 'imt-style-dashed', 'imt-style-gradual');
    html.style.setProperty('--imt-scale', oldScale, oldPriority);
    for (const unit of STATE.units.values()) forget(unit);
    NS.ui.dismiss?.();
    NS.ui.hidePill(0);
  }

  function applyScale() {
    const scale = STATE.settings && STATE.settings.fontScale ? STATE.settings.fontScale : 1;
    document.documentElement.style.setProperty('--imt-scale', String(scale));
  }

  function changedMenu(node) {
    if (!NS.uiTerms) return;
    const menu=node.closest(NS.uiTerms.region);
    if (!menu || !STATE.termGroups.get(menu)?.size) return;
    STATE.changedMenus.add(menu);
    // A pure removal may have no added nodes, but can change the meaning of a sibling.
    if (!scanTimer) scanTimer=setTimeout(()=>{scanTimer=0;flushScan();},60);
  }

  function onMutations(mutations) {
    if (!STATE.on) return;
    let removed = false;
    const styled = new Set();
    for (const m of mutations) {
      const parent = m.target.nodeType === 3 ? m.target.parentElement : m.target;
      if (m.type === 'attributes' && parent.isConnected) {
        // Refresh layout only for nodes the scanner already knows. Do not
        // requeue translations for animation frames, focus or theme changes.
        let hiding=false;
        if (m.attributeName==='class' || m.attributeName==='style') {
          if (styled.has(parent) || !inspected.has(parent) && !concealed.has(parent)) continue;
          styled.add(parent);
          const st=getComputedStyle(parent);
          const wasHidden=concealed.has(parent);
          hiding=parent.matches(ASSISTIVE) || isHiddenStyle(st) || noTextInk(st,parent);
          if (hiding===wasHidden) {
            if (!hiding) compact?.refreshNode(parent);
            continue;
          }
          if (hiding) concealed.add(parent);
          else concealed.delete(parent);
        }
        changedMenu(parent);
        // Web apps can switch a previously readable subtree into editor mode.
        if (hiding || parent.matches(EXCLUDED) || m.attributeName==='open' && parent.tagName==='DETAILS' && !parent.open) {
          for (const [anchor, units] of STATE.anchors) {
            if (parent.contains(anchor) || anchor.contains(parent)) {
              for (const unit of units) forget(unit);
            }
          }
          if (m.attributeName==='open') scheduleScan(parent);
        } else {
          scheduleScan(parent);
        }
        continue;
      }
      if (!parent?.isConnected || parent.closest(EXCLUDED)) continue;
      const added = [...m.addedNodes].filter(n => n.nodeType === 3 || (n.nodeType === 1 && !n.matches(EXCLUDED)));
      const removedSource = [...m.removedNodes].some(n => n.nodeType === 3 || (n.nodeType === 1 && !n.matches(EXCLUDED)));
      if (m.type !== 'characterData' && !added.length && !removedSource) continue;
      changedMenu(parent);
      if (removedSource) removed = true;
      let owner = parent;
      while (owner && !STATE.anchors.has(owner)) owner = owner.parentElement;
      if (owner) {
        for (const unit of STATE.anchors.get(owner)) forget(unit);
        scheduleScan(owner);
      } else if (m.type === 'characterData') {
        scheduleScan(m.target);
      } else {
        for (const node of added) scheduleScan(node);
      }
    }
    if (removed) {
      for (const unit of STATE.units.values()) {
        if (!unit.anchor.isConnected || !unit.anchor.contains(unit.refNode)) forget(unit);
      }
    }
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
      pageProgress: pageProgress(),
      ...(NS.comics?.state()||{}),
      targetLang: STATE.settings ? STATE.settings.targetLang : '',
      provider: STATE.settings ? STATE.settings.provider : '',
      host: U.host(),
      videoPage: U.isYouTube() && (/^\/(watch|shorts|embed)(\/|$)/.test(location.pathname)),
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
    onSettings(settings, changes = {}) {
      const previous = STATE.settings;
      const restart = ['translateButtons', 'uiTerms', 'provider', 'allowFallback', 'targetLang', 'excludeSelectors']
        .some(key => previous?.[key] !== settings[key]) ||
        (settings.provider === 'openai' &&
          (changes.imtModelKeyGeneration || changes.openaiKeyChanged ||
            JSON.stringify(previous?.openai) !== JSON.stringify(settings.openai))) ||
        (settings.provider === 'transmart' && changes.transmartClientKeyChanged);
      STATE.settings = settings;
      if (STATE.on && g.IMT_PAUSE_TRANSLATION?.(previous,settings,changes)) {
        disable();
        NS.ui.toast?.('翻译通道已变更','原任务已停止。需要时请重新开启翻译。',{duration:4200});
        return;
      }
      if (STATE.on && restart) {
        disable();
        enable();
        return;
      }
      if (STATE.on) {
        applyScale();
        compact?.resize(settings.fontScale);
        document.documentElement.classList.remove('imt-style-muted', 'imt-style-plain', 'imt-style-dashed', 'imt-style-gradual');
        document.documentElement.classList.add('imt-style-' + (settings.style || 'muted'));
      }
    }
  };

  /* ---------------- 消息处理 ---------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('imt:')) return;
    if (NS.embeds && ['imt:get-state','imt:set-yt','imt:seek-caption'].includes(msg.type)) {
      const routed=NS.embeds.route(msg,getState());
      if (routed) {
        routed.then(sendResponse,()=>sendResponse({ok:false,error:'无法连接内嵌播放器，请刷新网页。'}));
        return true;
      }
    }
    switch (msg.type) {
      case 'imt:set-images':
        if(!NS.comics){sendResponse({ok:false});break;}
        NS.comics.set(msg).then(sendResponse,()=>sendResponse({ok:false}));
        return true;
      case 'imt:get-compact': {
        sendResponse(STATE.on && compact ? compact.list(Math.max(0,Number(msg.offset)||0),msg.query) : {rows:[],next:0});
        break;
      }
      case 'imt:get-state': {
        const s = getState();
        if (NS.yt && NS.yt.getState) Object.assign(s, NS.yt.getState(msg.review===true));
        sendResponse(s);
        break;
      }
      case 'imt:toggle-page':
        NS.page.toggle();
        sendResponse({ ok: true, enabled: STATE.on });
        break;
      case 'imt:retry-page':
        sendResponse({ ok: true, retried: retryFailed() });
        break;
      case 'imt:set-page':
        if (msg.on) enable();
        else disable();
        sendResponse({ ok: true, enabled: STATE.on });
        break;
      case 'imt:seek-caption':
        sendResponse({ok:!!NS.yt?.seekCaption(msg.id)});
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
    NS.store.watch((next, changes) => {
      NS.page.onSettings(next, changes);
    });
    const host = U.host();
    const auto = settings.autoTranslateAll || (Array.isArray(settings.autoSites) && settings.autoSites.includes(host));
    if (auto && document.body) enable();
  })().catch(() => {});
})(window);
