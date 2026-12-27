/* Layout policy for translated UI. Text never becomes a new grid/flex item.
   A normal label must fit, without moving its original or resizing the slot.
   Everything else stays available on demand, outside the page's layout. */
(function (g) {
  'use strict';
  const NS = g.__IMT__;
  if (!NS || !g.Range?.prototype.getClientRects) return;
  const round = v => Math.round(v * 4) / 4;
  const px = value => parseFloat(value) || 0;
  const clips = value => /^(hidden|clip)$/.test(value);
  const isRow = display => /flex|grid/.test(display);
  const UI = 'button,summary,label,legend,nav,th,td,dt,[role="navigation"],[role="toolbar"],[role="tablist"],[role="tab"],[role="menu"],[role="menubar"],[role="treeitem"],[role="gridcell"],[role="columnheader"],[role="rowheader"],[role="option"],[role="button"],[role="switch"],[role="link"],[role="checkbox"],[role="radio"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"]';
  const INTERACTIVE = 'a,button,summary,label,[tabindex],[role="menuitem"],[role="button"],[role="tab"],[role="treeitem"],[role="option"]';
  const eol = /[^\s]/;
  const targets = new Set(), folded = new Set(), direct = new Set(), byOwner = new Map(), bySize = new Map();
  const dimensions = new WeakMap();
  let revision=0;
  let observer, proseObserver, raf = 0, hovered, shown, timer = 0, hintHost;
  const prose = new WeakMap();
  const pending = new Set();
  const canvas = document.createElement('canvas').getContext('2d');

  // Collect glyphs, not the rectangles of nested markup (which can span whole rows).
  function textNodes(unit) {
    const all = [];
    for (const n of unit.nodes) {
      if (n.nodeType === 3) { if (eol.test(n.data)) all.push(n); continue; }
      const walk = document.createTreeWalker(n,NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) if (eol.test(walk.currentNode.data)) all.push(walk.currentNode);
    }
    return all;
  }

  function ink(node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].filter(r=>r.width>1 && r.height>1);
  }

  // Compare against a clipping parent, not the viewport. Scrolled-out paragraphs
  // still need translation. Never submit zero-size text or clipped assistive text.
  function hasInk(node) {
    const el = node.parentElement;
    if (!el || !el.isConnected) return false;
    const textStyle=getComputedStyle(el);
    if (px(textStyle.fontSize)===0 || !el.hasAttribute('data-imt-narrow') && /^(transparent|rgba\(.+,\s*0\))$/.test(textStyle.webkitTextFillColor || textStyle.color || '')) return false;
    let rects = ink(node);
    if (!rects.length) return false;
    for (let p=el; p && p!==document.body; p=p.parentElement) {
      const s=getComputedStyle(p);
      if (+s.opacity<0.01 || s.visibility!=='visible' || s.contentVisibility==='hidden' ||
          s.clip && s.clip!=='auto' || /inset\(\s*50%/.test(s.clipPath) || px(s.textIndent)<=-999) return false;
      if (s.display==='contents' || s.display==='inline') continue;
      if ((p.hasAttribute('aria-live') || p.getAttribute('role')==='status') &&
          (px(s.width)<px(textStyle.fontSize)*1.5 || px(s.height)<2)) return false;
      const x=clips(s.overflowX), y=clips(s.overflowY);
      if (!x && !y) continue;
      const b=p.getBoundingClientRect();
      rects=rects.filter(r=>(!x || Math.min(b.right,r.right)-Math.max(b.left,r.left)>1) &&
        (!y || Math.min(b.bottom,r.bottom)-Math.max(b.top,r.top)>1));
      if (!rects.length) return false;
    }
    return true;
  }

  function readable(unit) {
    const nodes=textNodes(unit);
    // A visually hidden word inside a visible parent must not hitch a ride in
    // its textContent. Ignore whitespace-only nodes.
    return nodes.length>0 && nodes.every(hasInk);
  }

  // A grid used to lay out a whole article is not a reason to compact its prose.
  function needsCompact(unit,style) {
    const el=unit.anchor, s=style(el);
    if (unit.control || isRow(s.display) || el.closest(UI)) return true;
    if (el.matches('h1,h2,h3,h4,h5,h6') &&
      (el.closest('form,dialog,aside,[role="dialog"]') || el.parentElement?.querySelector(':scope > form,:scope > fieldset,:scope > [role="form"]'))) return true;
    if (px(s.width)>0 && px(s.width)<px(s.fontSize)*4) return true;
    // A used height in pixels alone cannot distinguish an auto-sized paragraph
    // from a fixed line. Read the computed (pre-layout) size where available.
    const height=el.computedStyleMap?.().get('height');
    if (height && String(height)!=='auto' && px(s.height)>0 && px(s.height)<px(s.fontSize)*6) return true;
    if (el.closest('a') && unit.text.length<180) return true;
    if (s.whiteSpace==='nowrap' || s.textOverflow==='ellipsis' || /^vertical/.test(s.writingMode) ||
        clips(s.overflowX) || clips(s.overflowY) || s.webkitLineClamp!=='none' && px(s.webkitLineClamp)>0 ||
        /^(absolute|fixed|sticky)$/.test(s.position)) return true;
    if (unit.text.length>180 || el.matches('p,blockquote,figcaption,article,main')) return false;
    const parent=el.parentElement;
    if (!parent) return false;
    const ps=style(parent);
    if (s.display==='contents' || isRow(ps.display) && (ps.display.includes('grid') || ps.flexDirection.startsWith('row'))) return true;
    return !!el.closest('header,footer,aside') && !el.closest('article p');
  }

  function register(map,key,unit) {
    if (!key) return;
    if (!map.has(key)) map.set(key,new Set());
    map.get(key).add(unit);
  }
  function unregister(map,key,unit) {
    const list=map.get(key);
    if (!list) return;
    list.delete(unit);
    if (!list.size) map.delete(key);
  }

  function track(unit,node) {
    if (!node || unit.watches.has(node)) return;
    unit.watches.add(node);
    if (!bySize.has(node)) observer?.observe(node);
    register(bySize,node,unit);
  }
  function clearLabel(unit) {
    const sink=unit.sink;
    if (sink && sink.getAttribute('data-imt-label')===unit.label) {
      sink.removeAttribute('data-imt-label');
      sink.removeAttribute('data-imt-compact');
      sink.removeAttribute('data-imt-narrow');
    }
    unit.sink=null;
    unit.narrow=false;
  }

  function hasPseudo(el) {
    const val=getComputedStyle(el,'::after').content;
    return val && val!=='none' && val!=='normal';
  }

  function bounds(el) {
    const r=el.getBoundingClientRect();
    return [r.left,r.top,r.width,r.height].map(round).join(',');
  }

  function textBounds(node) {
    const rects=ink(node);
    if (rects.length!==1) return null;
    const r=rects[0];
    return {rect:r,key:[r.x,r.y,r.width,r.height].map(round).join(',')};
  }

  // A translated label may occupy the original ink only for short, reviewed
  // navigation phrases. No provider output, submit buttons or complex markup.
  function narrowPlan(unit) {
    const {owner,glyphs,label}=unit;
    if (!unit.localLabel || NS.store.value?.narrowFirst===false || glyphs.length!==1 ||
        label.length>26 || !owner.matches('a[href],button,summary,[role="link"],[role="tab"],[role="treeitem"],[role="menuitem"]') ||
        owner.closest('form,[contenteditable="true"],[aria-disabled="true"],[aria-pressed],[aria-checked],:disabled,[download]') ||
        owner.form || !owner.closest('nav,aside,header,[role="navigation"],[role="menu"],[role="menubar"],[role="toolbar"],[role="tablist"],[role="tree"]')) return null;
    const last=glyphs[0], sink=last.parentElement;
    if (!sink || !sink.isConnected || !owner.contains(sink) || sink.childElementCount ||
        sink.hasAttribute('data-imt-label') || sink.hasAttribute('data-imt-narrow') ||
        hasPseudo(sink) || !hasInk(last) || sink.textContent.trim().replace(/\s+/g,' ')!==unit.text) return null;
    const before=getComputedStyle(sink,'::before');
    if (before.content && !['normal','none'].includes(before.content) && before.visibility!=='hidden' &&
        before.display!=='none' && before.opacity!=='0') return null;
    const s=getComputedStyle(sink), tail=textBounds(last);
    if (!tail || !['static','relative'].includes(s.position) || s.display==='contents' ||
        s.writingMode!=='horizontal-tb' || s.direction!=='ltr' || s.transform!=='none' ||
        s.backgroundImage!=='none' || px(s.textIndent) || s.textShadow!=='none' ||
        sink.getClientRects().length!==1) return null;
    const b=sink.getBoundingClientRect();
    const inner=b.width-px(s.paddingLeft)-px(s.paddingRight)-px(s.borderLeftWidth)-px(s.borderRightWidth);
    const h=b.height-px(s.paddingTop)-px(s.paddingBottom)-px(s.borderTopWidth)-px(s.borderBottomWidth);
    const size=Math.max(12,px(s.fontSize)*0.96*unit.scale);
    canvas.font=s.fontStyle+' '+s.fontWeight+' '+size+'px '+s.fontFamily;
    const required=canvas.measureText(label).width;
    if (!required || required>Math.min(inner,tail.rect.width)+.1 || size>h+.1 ||
        b.height>54 || tail.rect.left<b.left-1 || tail.rect.right>b.right+1) return null;
    const start=b.left+px(s.borderLeftWidth)+px(s.paddingLeft);
    const center=Math.abs(start+inner/2-(tail.rect.left+tail.rect.width/2))<3;
    if (!center && Math.abs(start-tail.rect.left)>2) return null;
    // Only fill space already occupied by the original. Keep adjacent icons
    // and badges, the DOM text node, keyboard behavior and accessible name.
    return {sink,slot:sink,last,tail:tail.key,slotBox:bounds(sink),ownerBox:bounds(owner),
      w:sink.scrollWidth,h:sink.scrollHeight,narrow:center?'center':'start'};
  }

  // Find a real text slot. In a menu row the text column may be much narrower
  // than the button. Never spend icon, shortcut, badge or disclosure space.
  function plan(unit) {
    const el=unit.anchor, nodes=unit.glyphs;
    if (!el.isConnected || !nodes.length || unit.label.length>160 || /[\r\n]/.test(unit.label)) return null;
    const last=nodes.at(-1);
    const sink=last.parentElement;
    if (!sink || !el.contains(sink) || sink.hasAttribute('data-imt-label') || hasPseudo(sink)) return null;
    const style=getComputedStyle(sink);
    const row=style.display.endsWith('flex') && style.flexDirection==='row' && style.flexWrap==='nowrap' &&
      /^(normal|start|flex-start|flow-start|left)$/.test(style.justifyContent);
    if ((!row && isRow(style.display)) || style.display==='contents' || !style.writingMode.startsWith('horizontal')) return null;
    let slot=sink;
    // Inline labels may use the remainder of a block only if nothing follows
    // them on that line. Measure the block rather than an unconstrained ancestor.
    for (let node=last; node; node=node.parentElement) {
      for (let next=node.nextSibling;next;next=next.nextSibling) {
        if (next.nodeType===3 && eol.test(next.data)) return null;
        if (next.nodeType===1 && getComputedStyle(next).display!=='none') return null;
      }
      slot=node.parentElement;
      if (!slot || slot===document.body) return null;
      const st=getComputedStyle(slot);
      if (st.display!=='inline' && st.display!=='contents') break;
      if (slot!==sink && slot!==el) return null;
    }
    track(unit,slot);
    const ss=getComputedStyle(slot);
    if ((!row && isRow(ss.display)) || ss.position==='fixed' || ss.transform!=='none' ||
        !/^(start|left|right|end|-webkit-auto)$/.test(ss.textAlign)) return null;
    const rtl=ss.direction==='rtl';
    if ((rtl && ss.textAlign==='left') || (!rtl && ss.textAlign==='right') || ss.textAlign==='end') return null;
    if (sink!==slot && hasPseudo(slot)) return null;
    const box=slot.getBoundingClientRect();
    const tail=textBounds(last);
    if (!tail || box.width<10 || box.height<8 || !hasInk(last)) return null;
    const r=tail.rect;
    if (nodes.length>1) {
      const first=textBounds(nodes[0]);
      if (!first || Math.abs(first.rect.top-r.top)>3) return null;
    }
    const space=rtl ? r.left-box.left-px(ss.paddingLeft)-px(ss.borderLeftWidth)
      : box.right-r.right-px(ss.paddingRight)-px(ss.borderRightWidth);
    // Leave spare pixels for font rounding and never compensate by shrinking text.
    const size=Math.max(12,px(style.fontSize)*0.92*unit.scale);
    canvas.font=style.fontStyle+' '+style.fontWeight+' '+size+'px '+style.fontFamily;
    const needed=canvas.measureText(unit.label).width+size*0.5+3+(row ? px(ss.columnGap) : 0);
    if (needed>space || size>box.height+1) return null;
    const left=rtl?r.left-needed:r.right;
    const right=rtl?r.left:r.right+needed;
    // Children positioned over the text column (e.g. a trailing count) may
    // occupy space that clientWidth advertises as free.
    for (const child of slot.children) {
      if (child.contains(last) || child.matches('.imt-trans')) continue;
      const c=child.getBoundingClientRect();
      if (c.width && c.height && c.bottom>r.top && c.top<r.bottom && c.left<right && c.right>left) return null;
    }
    const owner=unit.owner;
    if (owner!==slot && owner!==sink) {
      for (const child of owner.children) {
        if (child.contains(last)) continue;
        const c=child.getBoundingClientRect();
        if (c.width && c.height && c.bottom>r.top && c.top<r.bottom && c.left<right && c.right>left) return null;
      }
    }
    return {sink,slot,last,tail:tail.key,slotBox:bounds(slot),ownerBox:bounds(owner),
      siblings:row ? [...slot.children].map(child=>[child,bounds(child)]) : null,
      w:slot.scrollWidth,h:slot.scrollHeight};
  }

  function safeAfter(unit,p) {
    if (bounds(p.slot)!==p.slotBox || bounds(unit.owner)!==p.ownerBox || textBounds(p.last)?.key!==p.tail) return false;
    if (p.slot.scrollWidth>Math.max(p.w,p.slot.clientWidth)+1 || p.slot.scrollHeight>Math.max(p.h,p.slot.clientHeight)+1) return false;
    if (p.siblings?.some(([child,box])=>bounds(child)!==box)) return false;
    const s=getComputedStyle(p.sink,'::after');
    if (p.narrow && (s.position!=='absolute' || s.display!=='flex' ||
        s.webkitTextFillColor==='rgba(0, 0, 0, 0)' || getComputedStyle(p.sink).webkitTextFillColor!=='rgba(0, 0, 0, 0)')) return false;
    return !!s.content && s.content!=='none' && s.content!=='normal' && s.display!=='none' && s.visibility==='visible';
  }

  function render(units) {
    if (shown && units.includes(shown)) hide();
    const plans=new Map();
    for (const unit of units) clearLabel(unit);
    for (const unit of units) {
      const p=plan(unit) || narrowPlan(unit);
      if (p) plans.set(unit,p);
    }
    // Group reads and writes. Unsafe trials are rolled back before the next paint.
    for (const [unit,p] of plans) {
      if (p.sink.hasAttribute('data-imt-label')) continue;
      unit.sink=p.sink;
      if (p.narrow) {
        unit.narrow=true;
        p.sink.setAttribute('data-imt-narrow',p.narrow);
      }
      p.sink.setAttribute('data-imt-compact',unit.scale>1.06?'large':'');
      p.sink.setAttribute('data-imt-label',unit.label);
    }
    const remove=[];
    for (const [unit,p] of plans) if (unit.sink && !safeAfter(unit,p)) remove.push(unit);
    for (const unit of remove) clearLabel(unit);
    for (const unit of units) {
      if (unit.narrow && !direct.has(unit)) { direct.add(unit); revision++; }
      if (!unit.narrow && direct.delete(unit)) revision++;
      if (unit.sink) {
        if (folded.delete(unit)) revision++;
      } else if (!folded.has(unit)) {
        folded.add(unit);
        revision++;
      }
    }
    if (shown?.sink) hide();
  }
  function refresh(list=targets.keys()) {
    for (const unit of list) pending.add(unit);
    if (!raf && pending.size) raf=requestAnimationFrame(()=>{
      raf=0;
      const units=[...pending].filter(unit=>targets.has(unit));
      pending.clear();
      render(units);
    });
  }

  // Some input layouts use ordinary <p> or <div> elements inside a fixed row.
  // Verify the box that the browser actually drew, including after a resize.
  function unsafeBlock(span) {
    if (!span.isConnected) return false;
    const r=span.getBoundingClientRect();
    if (!r.height) return false;
    const size=px(getComputedStyle(span).fontSize);
    if (r.width<Math.min(4,span.textContent.length)*size) return true;
    let node=span.parentElement;
    for(let i=0;i<4 && node && node!==document.body;i++,node=node.parentElement) {
      const s=getComputedStyle(node);
      if (s.display==='contents' || s.display==='inline') continue;
      if (!i && isRow(s.display)) return true;
      if (i && /auto|scroll/.test(s.overflowY)) break;
      const b=node.getBoundingClientRect();
      if (b.height && (r.bottom>b.bottom+1 || r.top<b.top-1)) return true;
      if (b.width && (r.left<b.left-1 || r.right>b.right+1)) return true;
      if (s.position==='fixed' || s.position==='absolute') break;
    }
    return false;
  }
  function watchBlock(unit) {
    if (!unit.span || !proseObserver) return;
    // Changing a fixed row's height need not change its child's size. Observe
    // those boxes too, without invalidating a long article for each new line.
    unit.blockWatches=[];
    let el=unit.span;
    for (let i=0;el && el!==document.body && i<=4;i++,el=el.parentElement) {
      if (i>1 && el.childElementCount>12) break;
      if (!prose.has(el)) proseObserver.observe(el);
      register(prose,el,unit);
      unit.blockWatches.push(el);
    }
  }
  function unwatchBlock(unit) {
    for (const el of unit.blockWatches||[]) {
      unregister(prose,el,unit);
      if (!prose.has(el)) proseObserver?.unobserve(el);
    }
    unit.blockWatches=null;
  }
  function checkBlocks(entries) {
    const changed=new Set();
    for (const {target} of entries) {
      for (const unit of prose.get(target)||[]) changed.add(unit);
    }
    const unsafe=[...changed].filter(unit=>unit.span && unsafeBlock(unit.span));
    for (const unit of unsafe) {
      const text=unit.span.textContent;
      unwatchBlock(unit);
      unit.span.remove();
      unit.span=null;
      add(unit,text,NS.store.value?.fontScale);
    }
    if (unsafe.length) flush();
  }
  function flush() {
    if (!pending.size) return;
    const list=Array.from(pending);
    pending.clear();
    render(list);
  }
  function add(unit,label,scale) {
    unit.owner=unit.anchor.closest(INTERACTIVE) || unit.anchor;
    unit.glyphs=textNodes(unit);
    unit.watches=new Set();
    unit.label=label;
    unit.scale=scale||1;
    targets.add(unit);
    register(byOwner,unit.owner,unit);
    track(unit,unit.anchor);
    track(unit,unit.owner);
    track(unit,unit.anchor.parentElement);
    track(unit,unit.glyphs.at(-1)?.parentElement);
    pending.add(unit);
  }
  function forget(unit) {
    if (unit.span) unwatchBlock(unit);
    if (!targets.has(unit)) return;
    if (unit===shown || unit===hovered) hide();
    clearLabel(unit);
    for (const el of unit.watches) {
      unregister(bySize,el,unit);
      if (!bySize.has(el)) {observer?.unobserve(el);dimensions.delete(el);}
    }
    unregister(byOwner,unit.owner,unit);
    pending.delete(unit);
    targets.delete(unit);
    if (direct.delete(unit)) revision++;
    if (folded.delete(unit)) revision++;
  }
  function hiddenCount() { return folded.size; }
  function directCount() { return direct.size; }
  function pairedCount() { return targets.size-folded.size-direct.size; }
  function listRevision() { return revision; }
  function list(offset=0,query='') {
    const filter=String(query).trim().toLowerCase().slice(0,120);
    const rows=[], visible=[], rest=[];
    // Give the user what they can see first, including non-focusable table cells.
    for (const unit of [...folded,...direct]) {
      if (!unit.owner.isConnected) continue;
      if (filter && !unit.text.toLowerCase().includes(filter) && !unit.label.toLowerCase().includes(filter)) continue;
      const r=unit.owner.getBoundingClientRect();
      const here=r.width && r.height && r.bottom>0 && r.top<innerHeight && r.right>0 && r.left<innerWidth;
      if (here) visible.push({unit,x:r.left,y:r.top});
      else rest.push(unit);
    }
    visible.sort((a,b)=>a.y-b.y || a.x-b.x);
    const all=visible.map(item=>item.unit).concat(rest);
    let index=0;
    // Keep the list in the current tab. Only answer the popup on explicit open.
    for (const unit of all) {
      if (index++<offset) continue;
      if (!unit.owner.isConnected || !unit.glyphs.some(hasInk)) continue;
      rows.push([unit.text,unit.label]);
      if (rows.length===30) break;
    }
    return {rows,next:index<all.length?index:0};
  }

  function hide() {
    clearTimeout(timer);
    hovered=shown=null;
    hintHost?.remove();
    hintHost=null;
  }
  function show(unit) {
    if ((unit.sink && !unit.narrow) || !targets.has(unit) || !unit.owner.isConnected || !unit.glyphs.some(hasInk)) return;
    let box=unit.owner.getBoundingClientRect();
    if (!box.width || !box.height) box=ink(unit.glyphs[0])[0];
    if (!box || box.bottom<=0 || box.top>=innerHeight || box.left>=innerWidth || box.right<=0) return;
    const host=document.createElement('div');
    host.id='imt-compact-host';
    host.setAttribute('data-imt-skip','');
    host.setAttribute('aria-hidden','true');
    host.style.cssText='all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;pointer-events:none!important;z-index:2147483647!important';
    const root=host.attachShadow({mode:'open'});
    const el=document.createElement('div');
    el.dir='auto';
    el.lang=NS.store.value?.targetLang||'';
    el.textContent=unit.narrow ? unit.text : unit.label;
    if (unit.narrow) el.lang=unit.anchor.closest('[lang]')?.lang || 'en';
    el.style.cssText='position:fixed;inset:auto;left:0;top:0;box-sizing:border-box;width:max-content;max-width:min(400px,calc(100vw - 24px));padding:8px 12px;border:1px solid #ffffff38;background:#1e2631;color:white;border-radius:10px;box-shadow:0 4px 16px #1720342e;pointer-events:none;white-space:normal;overflow-wrap:anywhere;writing-mode:horizontal-tb;font:500 '+Math.max(14,14*unit.scale)+'px/1.55 system-ui,"Microsoft YaHei",sans-serif';
    root.append(el);
    document.body.append(host);
    const tip=el.getBoundingClientRect();
    const gap=8;
    const left=Math.max(gap,Math.min(box.left,innerWidth-tip.width-gap));
    const y=box.bottom+tip.height+gap*2<=innerHeight ? box.bottom+gap : box.top-tip.height-gap;
    if (y<gap || tip.width>innerWidth-gap*2) { host.remove(); return; }
    el.style.left=left+'px';
    el.style.top=y+'px';
    hintHost=host;
    shown=unit;
  }
  function enter(event) {
    if (event.type==='pointerover' && (event.pointerType==='touch' || event.buttons || event.altKey)) return;
    let node=event.target;
    if (node?.labels?.length && event.type==='focusin') node=node.labels[0];
    while (node && !byOwner.has(node)) node=node.parentElement;
    const choices=byOwner.get(node);
    if (!choices) { hide(); return; }
    const unit=Array.from(choices).find(u=>!u.sink || u.narrow);
    if (!unit || hovered===unit) return;
    hide();
    hovered=unit;
    if (event.type==='focusin') show(unit);
    else timer=setTimeout(()=>show(unit),230);
  }
  function leave(event) {
    if (hovered?.owner.contains(event.relatedTarget instanceof Node?event.relatedTarget:null)) return;
    hide();
  }
  function onKey(e){if(e.key==='Escape'||e.key==='Alt') hide();}
  function onResize(){hide();refresh();}
  const actions={pointerover:enter,pointerout:leave,focusin:enter,focusout:leave,scroll:hide,
    keydown:onKey,pointerdown:hide,visibilitychange:hide};
  function start() {
    if (g.ResizeObserver) proseObserver=new ResizeObserver(checkBlocks);
    if (g.ResizeObserver) observer=new ResizeObserver(entries=>{
      for(const {target,contentRect:r} of entries) {
        const key=round(r.width)+'/'+round(r.height);
        const old=dimensions.get(target);
        dimensions.set(target,key);
        if(old!==undefined && key!==old) refresh(bySize.get(target)||[]);
      }
    });
    for (const [event,fn] of Object.entries(actions)) document.addEventListener(event,fn,true);
    g.addEventListener('resize',onResize);
    g.addEventListener('blur',hide);
    document.fonts?.addEventListener('loadingdone',onResize);
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf=0;
    pending.clear();
    hide();
    observer?.disconnect();
    proseObserver?.disconnect();
    observer=proseObserver=null;
    for (const [event,fn] of Object.entries(actions)) document.removeEventListener(event,fn,true);
    g.removeEventListener('resize',onResize);
    g.removeEventListener('blur',hide);
    document.fonts?.removeEventListener('loadingdone',onResize);
  }
  function resize(scale) {
    for(const unit of targets.keys()) unit.scale=scale||1;
    onResize();
  }
  function refreshNode(node) {
    const relevant=bySize.get(node);
    if (relevant) refresh(relevant);
  }
  NS.compact={needsCompact,hasInk,readable,refreshNode,add,flush,forget,start,stop,resize,hiddenCount,directCount,pairedCount,listRevision,list,watchBlock};
})(window);
