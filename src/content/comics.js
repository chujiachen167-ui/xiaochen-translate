// Only text goes to a translation service. A private extension document
// runs local OCR and typesets a transparent, disposable layer.
(function(g) {
  'use strict';
  const NS=g.__IMT__;
  if(!NS || NS.comics || g!==g.top || !/^https?:$/.test(location.protocol))return;
  const sources=['auto','jpn_vert','eng','jpn','chi_sim'];
  const entries=new Map(),queue=[];
  let active=null,hovered=null,host,root,bar,select,main,continuous,compare,repair,panel,summary,live;
  const missing=rec=>rec?.rows?.filter(r=>!r.translation).length||0;
  const serviceName=id=>({bing:'Microsoft',google:'Google',transmart:'腾讯',openai:'大模型 API'})[id]||'翻译服务';
  function resultNote(rec) {
    const left=missing(rec),total=rec.rows.length,done=total-left;
    const notes=[];
    if(left) {
      notes.push('已识别 '+total+' 处，已译 '+done+' 处');
      if(rec.issue)notes.push(rec.issue);
    }
    if(done>rec.placed)notes.push((done-rec.placed)+' 处译文仅在对照中显示');
    return notes.join(' · ');
  }
  function retryMissing(rec) {
    if(rec?.phase!=='ready' || !valid(rec) || !missing(rec))return;
    // Do not drop earlier successful translations or user corrections.
    rec.phase='queued';rec.manual=true;rec.note='';panel.hidden=true;
    queue.unshift(rec);refresh();pump();
  }
  // Keep the previous bitmap and corrections until a replacement has
  // actually arrived. An aborted port must not be able to change either.
  function reread(rec,next) {
    if(rec.phase!=='ready' || !valid(rec) || !sources.includes(next) || next===rec.language)return;
    const replacement={img:rec.img,url:rec.url,language:next,phase:'queued',manual:true,
      ctrl:new AbortController(),previous:rec,backups:[],placed:0,original:rec.original,
      layer:rec.layer,png:rec.png};
    rec.layer=null;
    panel.hidden=true;
    entries.set(rec.img,replacement);queue.unshift(replacement);refresh();pump();
  }
  function restorePrevious(rec,note) {
    const saved=rec.previous;
    rec.ctrl.abort();
    saved.layer=rec.layer;saved.loading=false;saved.note=note;
    entries.set(saved.img,saved);refresh();
  }
  function rememberSource(rec) {
    language=rec.language;
    if(!auto)return;
    for(const item of queue)if(!item.manual && !item.rows)item.language=language;
    const token=epoch;
    NS.bg({type:'imt:reading-session',action:'start',language}).then(res=>{
      if(!res?.ok || !res.on)throw new Error();
    }).catch(()=>{
      if(token!==epoch || !valid(rec) || rec.language!==language)return;
      rec.note='本页已切换，未能保存后续页面的原文语种。';refresh();
    });
  }
  let panelLeft=false;
  function panelTools(rec) {
    const tools=document.createElement('header'),info=document.createElement('div');
    const choice=select.cloneNode(true);
    choice.hidden=false;choice.value=rec.language;
    choice.setAttribute('aria-label','重新识别的原文语种');
    const scan=document.createElement('button'),move=document.createElement('button');
    scan.type=move.type='button';
    scan.textContent=NS.store.value?.provider==='openai'?'重识别 · 可能计费':'重新识别';
    scan.disabled=true;
    choice.onchange=()=>{scan.disabled=choice.value===rec.language;};
    scan.onclick=e=>{if(e.isTrusted)reread(rec,choice.value);};
    move.textContent=panelLeft?'靠右':'靠左';
    move.onclick=e=>{
      if(!e.isTrusted)return;
      panelLeft=!panelLeft;move.textContent=panelLeft?'靠右':'靠左';refresh();
    };
    info.textContent='图上 '+rec.placed+' / '+rec.rows.length+' 处 · '+(auto?'切换语种后连译也会沿用':'换个原文语种重新识别');
    tools.append(info,choice,scan,move);
    panel.append(tools);
    panel.scrollTop=0;
  }
  let auto=false,language='auto',raf=0,timer=0,hoverTimer=0,route='';
  const src=img=>img.currentSrc||img.src;
  const key=()=>location.origin+location.pathname+location.search+(/^#!?\//.test(location.hash)?location.hash:'');
  let book=false,epoch=0,checking=false,lastUrl=key(),dwell=0;
  const waiting=new Map();
  const readerSelector='#image-container,#page-container,#readerarea,#comic-reader,.manga-reader,.comic-reader,[data-comic-reader]';
  function autoTarget(img,reader){
    if(reader && !reader.contains(img))return false;
    if(/^(header|banner|logo|selected comics)$/i.test(img.alt.trim()))return false;
    return !img.closest('aside,footer,[role="banner"],[role="complementary"],[data-ad],.ad,.ads,.advertisement,.thumbnails,#thumbnail-container,#related-container,.related,.recommendations');
  }
  function begin(){
    auto=true;watch();follow();refresh();
  }
  async function resume(){
    const token=++epoch;
    lastUrl=key();checking=true;
    try{
      const state=await NS.bg({type:'imt:reading-session',action:'check'});
      if(token!==epoch || !state?.ok)return;
      if(lastUrl!==key())return resume();
      book=state.book;
      if(state.on && sources.includes(state.language)){
        language=state.language;
        begin();
      }
    }catch{/* A manual translation still works when session storage is unavailable. */}
    finally{if(token===epoch)checking=false;}
  }
  function navigate(){
    if(lastUrl===key())return;
    const followTurn=auto || checking || book;
    stop();
    book=false;lastUrl=key();
    if(followTurn)resume();
  }
  async function setImages(msg){
    const change=sources.includes(msg.language) && language!==msg.language;
    if(change || msg.on===false)stop();
    if(change)language=msg.language;
    if(typeof msg.on==='boolean'){
      const token=++epoch, url=key();
      checking=false;
      const result=await NS.bg({type:'imt:reading-session',action:msg.on?'start':'stop',language});
      if(token!==epoch || url!==key() || !result?.ok)return {ok:false};
      book=result.book;
      if(msg.on && result.on)begin();
    }
    return {ok:true,...NS.comics.state()};
  }

  function eligible(img) {
    if (!(img instanceof HTMLImageElement) || !img.isConnected || !img.complete ||
        !img.naturalWidth || img.naturalWidth<170 || img.naturalHeight<95 ||
        img.closest('[data-imt-skip],header,nav,[aria-hidden="true"]'))return false;
    if(img.clientWidth<120 || img.clientHeight<70)return false;
    const r=img.getBoundingClientRect();
    return r.width>=160 && r.height>=95 && r.width*r.height>=48000;
  }
  function visible(img) {
    const b=img.getBoundingClientRect();
    return b.bottom>0 && b.top<innerHeight && b.left<innerWidth && b.right>0 && img.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
  }
  const targets=new Set();
  let observer;
  function follow(){
    if(observer)return;
    observer=new IntersectionObserver(changes=>{
      for(const {target,isIntersecting} of changes){
        if(isIntersecting)targets.add(target);
        else {targets.delete(target);waiting.delete(target);}
      }
      refresh();
    });
    for(const im of document.images) observer.observe(im);
  }
  function ui(){
    if(host?.isConnected)return;
    host=document.createElement('div');
    host.setAttribute('data-imt-skip','');
    host.setAttribute('data-imt-images','');
    host.style.cssText='all:initial!important;display:block!important;position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;pointer-events:none!important;z-index:2147483600!important';
    root=host.attachShadow({mode:'closed'});
    const css=document.createElement('style');
    css.textContent=[
      ':host{color-scheme:light} *{box-sizing:border-box} [hidden]{display:none!important}',
      'canvas{position:fixed;display:block;pointer-events:none;border:0;margin:0;padding:0}',
      'section{position:fixed;z-index:2;max-width:calc(100vw - 16px);pointer-events:auto;display:grid;justify-items:end;gap:6px;font:13px/1.55 "Microsoft YaHei",system-ui,sans-serif;direction:ltr;color:#26212e}',
      'nav{display:flex;flex-wrap:wrap;max-width:calc(100vw - 16px);align-items:center;gap:3px;background:#fffcf7;border:1px solid #dfd9e5;padding:3px;border-radius:14px;box-shadow:0 3px 14px #170c2d24}',
      'button,select{font:600 13px/1.25 "Microsoft YaHei",system-ui,sans-serif;letter-spacing:0;cursor:pointer;height:31px;border:0;background:transparent;color:#34294e;border-radius:10px;padding:0 9px;white-space:nowrap}',
      'select{max-width:107px;font-weight:500}button:hover,select:hover{background:#ece5fa} button:focus-visible,select:focus-visible{outline:2px solid #8163ae}',
      'nav .main{background:#352951;color:white;padding:0 13px}nav .main:hover{background:#514276}',
      'nav .main[aria-busy=true]{position:relative;overflow:hidden;padding-left:31px;font-variant-numeric:tabular-nums}',
      '.main[aria-busy=true]::before{content:"";position:absolute;left:12px;top:10px;width:3px;height:11px;border-radius:3px;background:#ffe879;box-shadow:5px 0 #fff,10px 0 #98e1bd;animation:imt-pages 1.05s ease-in-out infinite}',
      '@keyframes imt-pages{0%,100%{transform:scaleY(.5);box-shadow:5px -5px #fff,10px 0 #98e1bd}50%{transform:scaleY(1);box-shadow:5px 3px #fff,10px 0 #98e1bd}}',
      '@media(prefers-reduced-motion:reduce){.main[aria-busy=true]::before{animation:none}}',
      'button[aria-pressed=true]{background:#d8f1e3;color:#125940}button[aria-pressed=true]:hover{background:#c7e8d5}',
      'article,aside{max-width:min(324px,calc(100vw - 20px));background:#fffdfa;padding:9px 13px;border-radius:13px;box-shadow:0 3px 14px #170c2d24;border:1px solid #dfd9e5;overflow-wrap:anywhere}',
      'article{width:min(324px,calc(100vw - 20px));max-height:min(54vh,450px);overflow:auto;overscroll-behavior:contain}',
      'header{position:sticky;top:-9px;margin:-9px -3px 2px;padding:8px 0;display:flex;align-items:center;flex-wrap:wrap;gap:4px;background:#fffdfa;border-bottom:1px solid #e5dfef}header div{width:100%;font-size:12px;color:#62576c}header select,header button{background:#f1eafa;height:28px;padding:0 6px;font-size:12px}header button:last-child{margin-left:auto}header button:disabled{opacity:.55;cursor:default}',
      'p button{float:right;font-size:12px;padding:3px 6px;height:auto;background:#f1eafa;margin:1px 0 0 5px}textarea{display:block;width:100%;font:15px/1.5 "Microsoft YaHei",system-ui,sans-serif;min-height:58px;margin:4px 0;color:#26212e;background:white;border:1px solid #786996;border-radius:6px}',
      'p{display:flow-root;margin:0;padding:7px 0;border-bottom:1px solid #e5dfef}p:last-child{border:0}span{color:#675f71}b{display:block;font-size:15px}'
    ].join('');
    bar=document.createElement('section');bar.hidden=true;
    const nav=document.createElement('nav');
    main=document.createElement('button');main.type='button';main.className='main';
    continuous=document.createElement('button');continuous.type='button';
    select=document.createElement('select');select.setAttribute('aria-label','图片原文');
    ['自动','日文竖排','英文','日文横排','简体中文'].forEach((name,i)=>select.add(new Option(name,sources[i])));
    compare=document.createElement('button');compare.type='button';compare.textContent='对照';
    repair=document.createElement('button');repair.type='button';repair.hidden=true;
    repair.onclick=e=>{if(e.isTrusted)retryMissing(entries.get(hovered));};
    nav.append(continuous,main,select,repair,compare);
    panel=document.createElement('article');summary=document.createElement('aside');
    panel.hidden=summary.hidden=true;
    summary.setAttribute('role','status');
    bar.append(nav,summary,panel);
    root.append(css,bar);
    document.documentElement.append(host);
    continuous.onclick=async e=>{
      if(!e.isTrusted || !hovered || continuous.disabled)return;
      const img=hovered, on=!auto;
      continuous.disabled=true;
      try{
        const result=await setImages({on,language});
        if(!result?.ok)throw new Error();
        if(on && entries.get(img)?.phase==='error')drop(entries.get(img));
        refresh();
      }catch{
        if(hovered===img) {
          summary.textContent='切换失败，请刷新网页后再试。';
          summary.hidden=false;
        }
      }finally{continuous.disabled=false;}
    };
    main.onclick=e=>{
      if(!e.isTrusted || !hovered)return;
      const img=hovered,rec=entries.get(img);
      if(rec?.phase==='ready' && rec.placed){rec.original=!rec.original;panel.hidden=true;refresh();return;}
      if(rec?.phase==='ready' && missing(rec)){retryMissing(rec);return;}
      if(rec && ['queued','ocr','translating','painting'].includes(rec.phase)) {
        if(rec.previous){restorePrevious(rec,'已取消重新识别，保留上次结果。');return;}
        if(rec.rows) {
          // Detach the old job so late replies cannot erase the existing layer.
          rec.ctrl.abort();
          const saved={...rec,ctrl:new AbortController(),loading:false,phase:'ready',correction:null};
          saved.note=resultNote(saved)||'已取消';
          entries.set(img,saved);
          refresh();return;
        }
        cancel(rec);rec.phase='stopped';rec.note='已取消';refresh();return;
      }
      enqueue(img,true);
    };
    compare.onclick=e=>{
      if(!e.isTrusted)return;
      const rec=entries.get(hovered);
      if (!rec?.rows)return;
      panel.hidden=!panel.hidden;
      panel.replaceChildren();
      if(!panel.hidden)panelTools(rec);
      if(!panel.hidden)for(const [i,row] of rec.rows.entries()){
        const p=document.createElement('p'),s=document.createElement('span'),b=document.createElement('b');
        s.textContent=(i+1)+(row.detail?' · 小字':'')+(row.uncertain?' · 识别待核对 · ':' · ')+row.text;
        b.textContent=row.translation||'暂未译出';
        const revise=document.createElement('button'),source=document.createElement('button');
        source.type='button';source.textContent='改原文';
        revise.type='button';revise.textContent='改译文';
        revise.onclick=source.onclick=ev=>{
          if(!ev.isTrusted || rec.phase!=='ready' || !valid(rec))return;
          const reread=ev.currentTarget===source;
          const field=document.createElement('textarea');
          field.setAttribute('aria-label','修改第 '+(i+1)+(reread?' 处原文':' 处译文'));
          field.maxLength=400;field.value=reread?row.text:row.translation;
          const save=document.createElement('button');
          save.textContent=reread?'仅重译这一处'+(NS.store.value?.provider==='openai'?' · 可能计费':''):'应用到图上';
          save.type='button';
          p.replaceChildren(s,field,save);
          field.focus();field.select();
          save.onclick=event=>{
            if(!event.isTrusted || !field.value.trim() || !valid(rec) || rec.phase!=='ready')return;
            rec.correction=reread?{index:i,source:field.value.trim()}:{index:i,text:field.value.trim()};
            rec.phase='queued';rec.note='';panel.hidden=true;
            queue.unshift(rec);refresh();pump();
          };
        };
        p.append(revise,source,s,b);panel.append(p);
      }
      refresh();
    };
    select.onchange=e=>{
      if(!e.isTrusted)return;
      if(auto){
        setImages({on:true,language:select.value}).catch(()=>stop());
        return;
      }
      language=select.value;
      const rec=entries.get(hovered);
      if(rec)drop(rec);
      refresh();
    };
    bar.onpointerenter=()=>clearTimeout(hoverTimer);
    bar.onpointerleave=e=>{if (panel.hidden && e.relatedTarget!==hovered)unfocus();};
  }
  function setHover(img){
    clearTimeout(hoverTimer);
    if (hovered===img)return;
    ui();hovered=img;panel.hidden=true;panel.replaceChildren();refresh();
  }
  function unfocus(){
    clearTimeout(hoverTimer);
    hoverTimer=setTimeout(()=>{
      if(!panel?.hidden)return;
      hovered=null;if(bar)bar.hidden=true;
    },170);
  }
  function controls() {
    if(!bar)return;
    const rec=entries.get(hovered);
    bar.hidden=!hovered || !eligible(hovered) || !visible(hovered);
    if(bar.hidden)return;
    if(hovered.getBoundingClientRect().bottom<52){bar.hidden=true;return;}
    const busy=rec && ['queued','ocr','translating','painting'].includes(rec.phase);
    const left=missing(rec);
    const retryLabel=NS.store.value?.provider==='openai'?'重试 · 可能计费':'重试';
    const label=rec?.phase==='ready' && rec.placed?(rec.original?'看译图':'看原图'):busy ?
      ({queued:'排队中 ×',ocr:'识别中 ×',translating:'翻译中'+(left?' · '+left+' 处':'')+' ×',painting:'排版中 ×'})[rec.phase] : (rec?.phase==='error' || left)?retryLabel:'翻译此图';
    main.setAttribute('aria-busy',String(!!busy));
    if(main.textContent!==label)main.textContent=label;
    main.title=busy?'取消这张图片的翻译':label;
    const action=auto?'停止并还原':book?'本书连译':'连续翻译';
    const toggle=action+(!auto && NS.store.value?.provider==='openai'?' · 可能计费':'');
    if(continuous.textContent!==toggle)continuous.textContent=toggle;
    continuous.setAttribute('aria-pressed',String(auto));
    continuous.title=auto?'停止连续翻译，恢复本页原图':book?'在此标签页自动翻译本书后续图片':'自动翻译本页滚动后出现的大图';
    compare.hidden=!!busy || !rec?.rows;
    compare.setAttribute('aria-expanded',String(!panel.hidden));
    const compareLabel=panel.hidden?'对照':'收起';
    if(compare.textContent!==compareLabel)compare.textContent=compareLabel;
    repair.hidden=rec?.phase!=='ready' || !rec.placed || !left;
    if(!repair.hidden) {
      const title='补译 '+left+' 处'+(NS.store.value?.provider==='openai'?' · 可能计费':'');
      if(repair.textContent!==title)repair.textContent=title;
    }
    select.hidden=!!busy || rec?.phase==='ready' && !!rec.placed;
    select.value=language;
    if(!rec?.rows) panel.hidden=true;
    summary.hidden=!rec?.note || !panel.hidden;
    if(summary.textContent!==(rec?.note||''))summary.textContent=rec?.note||'';
    const r=hovered.getBoundingClientRect();
    // Keep the site’s page-turn links above a strip clickable.
    const above=r.top>bar.offsetHeight+16 && r.top<innerHeight &&
      ![0.1,0.5,0.9].some(k=>document.elementFromPoint(Math.min(innerWidth,r.right)-10-k*bar.offsetWidth,r.top-23)
        ?.closest('a,button,nav,[role="button"],[role="navigation"]'));
    const dockLeft=!panel.hidden && panelLeft;
    bar.style.justifyItems=dockLeft?'start':'end';
    const edge=dockLeft?Math.max(0,r.left)+10:Math.min(innerWidth,r.right)-bar.offsetWidth-10;
    bar.style.left=Math.max(8,Math.min(edge,innerWidth-bar.offsetWidth-8))+'px';
    bar.style.top=Math.max(8,Math.min(above?r.top-bar.offsetHeight-5:Math.max(0,r.top)+10,innerHeight-bar.offsetHeight-8))+'px';
  }
  function position(rec) {
    const {img,layer}=rec;
    if (!layer)return;
    const r=img.getBoundingClientRect();
    if(rec.original || !visible(img)){layer.hidden=true;return;}
    const cs=getComputedStyle(img);
    const px=k=>parseFloat(cs[k])||0;
    const sx=r.width/(img.offsetWidth||1),sy=r.height/(img.offsetHeight||1);
    const x=r.left+(px('borderLeftWidth')+px('paddingLeft'))*sx;
    const y=r.top+(px('borderTopWidth')+px('paddingTop'))*sy;
    const w=(img.clientWidth-px('paddingLeft')-px('paddingRight'))*sx;
    const h=(img.clientHeight-px('paddingTop')-px('paddingBottom'))*sy;
    let l=x,t=y,b=y+h,right=x+w;
    for(let el=img.parentElement;el && el!==document.body;el=el.parentElement){
      const style=getComputedStyle(el);
      if(style.overflowX==='visible' && style.overflowY==='visible')continue;
      const rect=el.getBoundingClientRect();
      if(style.overflowX!=='visible'){ l=Math.max(l,rect.left);right=Math.min(right,rect.right); }
      if(style.overflowY!=='visible'){ t=Math.max(t,rect.top);b=Math.min(b,rect.bottom); }
    }
    // Clip against sticky page chrome as well as scroll containers. A dialog
    // or lightbox in front of the image must not have translated text on top.
    const sampleX=(Math.max(l,0)+Math.min(right,innerWidth))/2;
    for(const py of [Math.max(t,0)+2,Math.min(b,innerHeight)-2,(Math.max(t,0)+Math.min(b,innerHeight))/2]){
      const el=document.elementFromPoint(sampleX,py);
      if(!el || el===host || el===img || el.contains(img))continue;
      const above=el.closest('dialog,[aria-modal="true"],[role="dialog"]');
      if(above){layer.hidden=true;return;}
      for(let n=el;n && n!==document.body;n=n.parentElement) {
        if(!['fixed','sticky'].includes(getComputedStyle(n).position))continue;
        const box=n.getBoundingClientRect();
        if (box.top<=Math.max(t,0)+3)t=Math.max(t,box.bottom);
        else if (box.bottom>=Math.min(b,innerHeight)-3)b=Math.min(b,box.top);
        else {layer.hidden=true;return;}
        break;
      }
    }
    layer.hidden=right<=l || b<=t;
    Object.assign(layer.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px',
      objectFit:cs.objectFit,objectPosition:cs.objectPosition,borderRadius:cs.borderRadius,
      clipPath:'inset('+[t-y,x+w-right,y+h-b,l-x].map(v=>Math.max(0,v)+'px').join(' ')+')'});
  }
  function cancel(rec) {
    rec.ctrl.abort();
    rec.layer?.remove();
    rec.layer=null;
    rec.png=null;
  }
  function drop(rec) { cancel(rec);entries.delete(rec.img); }
  function stop(){
    epoch++;checking=false;auto=false;
    clearTimeout(dwell);waiting.clear();
    cancelAnimationFrame(raf);raf=0;
    for(const rec of entries.values()) drop(rec);
    queue.length=0;
    hovered=null;
    clearInterval(timer);timer=0;
    if (bar){bar.hidden=panel.hidden=true;panel.replaceChildren();}
    live?.disconnect();
    live=null;
    observer?.disconnect();observer=null;targets.clear();
  }
  function valid(rec) {
    return !rec.ctrl.signal.aborted && rec.img.isConnected && rec.img.complete && entries.get(rec.img)===rec &&
      src(rec.img)===rec.url && route===key();
  }
  function watch(){
    if(timer)return;
    route=key();
    live=new MutationObserver(records=>{
      if(observer)for(const record of records)for(const el of record.addedNodes){
        if(el.nodeType!==1)continue;
        if(el instanceof HTMLImageElement)observer.observe(el);
        else for(const im of el.querySelectorAll('img'))observer.observe(im);
      }
      refresh();
    });
    live.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src','srcset','sizes']});
    timer=setInterval(refresh,500);
  }
  async function show(rec) {
    if(!rec.png || rec.loading || rec.layer || rec.original)return;
    const png=rec.png;
    rec.loading=true;
    try {
      const bitmap=await createImageBitmap(rec.png);
      if(!valid(rec) || rec.png!==png){bitmap.close();return;}
      const layer=document.createElement('canvas');
      layer.width=bitmap.width;layer.height=bitmap.height;
      layer.setAttribute('aria-hidden','true');
      layer.getContext('bitmaprenderer').transferFromImageBitmap(bitmap);
      rec.layer=layer;
      root.prepend(layer);
      position(rec);
    } catch {rec.note='无法排版，请看对照。';rec.png=null;}
    finally {rec.loading=false;}
  }
  function refresh(){
    if(raf)return;
    raf=requestAnimationFrame(()=>{
      raf=0;
      if(key()!==lastUrl){navigate();return;}
      for(const rec of entries.values()){
        if(!valid(rec)){drop(rec);continue;}
        if(!visible(rec.img)){
          rec.layer?.remove();
          rec.layer=null;
          if(rec.phase==='queued')drop(rec);
        } else if(rec.layer)position(rec);
        else if(rec.png)show(rec);
      }
      if (auto && !document.hidden) {
        const reader=document.querySelector(readerSelector);
        const now=performance.now();
        let delay=Infinity;
        for(const img of targets) {
          if(!img.isConnected){targets.delete(img);waiting.delete(img);continue;}
          if(entries.has(img) || !eligible(img) || !visible(img) || !autoTarget(img,reader)){
            waiting.delete(img);continue;
          }
          // A reader may change the URL first and replace its image in a later
          // frame. Ignore placeholders and pages swept past during a fast turn.
          let wait=waiting.get(img);
          if(!wait || wait.src!==src(img)){
            wait={src:src(img),at:now+180};
            waiting.set(img,wait);
          }
          if(wait.at>now){delay=Math.min(delay,wait.at-now);continue;}
          waiting.delete(img);
          enqueue(img,false);
        }
        clearTimeout(dwell);
        if(Number.isFinite(delay))dwell=setTimeout(refresh,Math.ceil(delay));
      }
      if(entries.size>30)for(const rec of entries.values()){
        if(entries.size<=24)break;
        if(rec!==active && !visible(rec.img))drop(rec);
      }
      if(!auto && !entries.size && timer){clearInterval(timer);timer=0;live?.disconnect();live=null;}
      controls();
    });
  }
  function encode(blob){
    if(blob.size>40*1024*1024)throw new Error('图片超过 40 MB，已保留原图。');
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onerror=()=>reject(new Error('无法读取图片。'));
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(blob);
    });
  }
  async function imageBytes(img) {
    const w=img.naturalWidth,h=img.naturalHeight;
    if(!w || !h || w*h>24e6 || Math.max(w,h)>16384)throw new Error('图片过大或未载入，已保留原图。');
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    try {
      canvas.getContext('2d').drawImage(img,0,0);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (blob) return encode(blob);
    } catch(e) { if(e.name!=='SecurityError')throw e; }
    finally {canvas.width=canvas.height=0;}
    const file=await NS.bg({type:'imt:read-page-image',url:src(img)});
    if (!file?.ok)throw new Error('网站限制读取这张图，已保留原图。');
    return file.bytes;
  }
  async function run(rec,bytes,config) {
    const prepared=await NS.bg({type:'imt:prepare-ocr'});
    if(!valid(rec))return;
    if(!prepared?.ok)throw new Error(prepared?.error||'请重新加载扩展后刷新网页。');
    const port=chrome.runtime.connect({name:'imt:local-ocr'});
    let deadline;
    let abort;
    return new Promise((resolve,reject)=>{
      abort=()=>reject(new DOMException('已取消','AbortError'));
      rec.ctrl.signal.addEventListener('abort',abort,{once:true});
      const timeout=(ms,message)=>{
        clearTimeout(deadline);deadline=setTimeout(()=>reject(new Error(message)),ms);
      };
      timeout(8500,'本机识别组件未响应，请重新加载扩展后刷新网页。');
      port.onDisconnect.addListener(()=>{
        void chrome.runtime.lastError;
        reject(new Error('本机识别已断开，请重试或重新加载扩展。'));
      });
      let step=0;
      port.onMessage.addListener(async data=>{
        try {
          if(!valid(rec))return abort();
          if(data.error)throw new Error(data.error);
          if(data.ready && step===0) {
            step=1;
            timeout(68000,'识别超时，已保留原图。');
            port.postMessage({bytes,language:rec.language,ratio:rec.img.naturalWidth/rec.img.naturalHeight});
            bytes=null;
          } else if(Array.isArray(data.texts) && step===1) {
            step=2;
            if(!data.texts.length) throw new Error('没有找到可靠的文字，试试切换原文语种。');
            if(rec.rows && (data.texts.length!==rec.rows.length || data.texts.some((t,i)=>t!==rec.rows[i].detected)))
              throw new Error('图片内容有变化，请刷新网页。');
            if(rec.correction) {
              if(rec.correction.source){
                rec.phase='translating';refresh();
                timeout(90000,'重译超时，保留上次译文。');
                const res=await NS.bg({type:'imt:translate',texts:[rec.correction.source],config,
                  target:config.targetLang,purpose:'image',manualRetry:true});
                if(!valid(rec))return abort();
                if(!res?.ok || !res.results?.[0])throw new Error((res?.issue||'重译失败')+'，保留上次结果。');
                rec.correction.text=res.results[0];
                const used=(res.provider||'').split(',').filter(id=>id && id!==config.provider);
                rec.backups=[...new Set([...rec.backups,...used])];
              }
              port.postMessage({translations:rec.rows.map((r,i)=>rec.correction.index===i?rec.correction.text:r.translation)});
              return;
            }
            if(!rec.manual && (!visible(rec.img) || document.hidden)){
              drop(rec);return abort();
            }
            const retry=!!rec.rows;
            rec.rows??=data.texts.map((text,i)=>({text,detected:text,translation:'',uncertain:data.review[i],detail:data.details[i]}));
            const pending=rec.rows.filter(row=>!row.translation);
            rec.phase='translating';refresh();
            timeout(90000,'翻译超时，可在对照中查看已识别的文字。');
            const res=await NS.bg({type:'imt:translate',texts:pending.map(r=>r.text),config,
              target:config.targetLang,purpose:'image',manualRetry:retry});
            if(!valid(rec))return abort();
            const used=(res?.provider||'').split(',').filter(id=>id && id!==config.provider);
            rec.backups=[...new Set([...(rec.backups||[]),...used])];
            if(Array.isArray(res?.results) && res.results.length===pending.length){
              pending.forEach((row,i)=>{
                if(typeof res.results[i]==='string' && res.results[i].trim())row.translation=res.results[i];
              });
            }
            rec.issue=missing(rec)?serviceName(config.provider)+' '+(res?.issue||'没有返回完整译文'):'';
            rec.phase='painting';refresh();
            port.postMessage({translations:rec.rows.map(r=>r.translation)});
          } else if(typeof data.png==='string' && step===2) {
            step=3;
            if(rec.previous && (missing(rec)===rec.rows.length || rec.previous.placed && !data.placed.length)){
              throw new Error(rec.issue||'新识别的译文无法放回图上。');
            }
            const pixels=data.png && (typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(data.png):
              Uint8Array.from(atob(data.png),c=>c.charCodeAt(0)));
            if (rec.correction) {
              const row=rec.rows[rec.correction.index];
              row.translation=rec.correction.text;
              if(rec.correction.source){row.text=rec.correction.source;row.uncertain=false;}
              rec.correction=null;
            }
            rec.layer?.remove();rec.layer=null;
            rec.png=data.placed.length?new Blob([pixels],{type:'image/png'}):null;
            rec.placed=data.placed.length;
            rec.note=resultNote(rec);
            rec.phase='ready';
            rec.original=!rec.png;
            if(rec.previous){rec.previous=null;rememberSource(rec);}
            resolve();
          }
        }catch(e){reject(e);}
      });
    }).finally(()=>{
      rec.ctrl.signal.removeEventListener('abort',abort);
      clearTimeout(deadline);port.disconnect();
    });
  }
  async function pump(){
    if(active || document.hidden)return;
    while(queue.length) {
      const rec=queue.shift();
      if (!valid(rec))continue;
      active=rec;
      try {
        const config=NS.configForRequest(NS.store.value || await NS.store.load());
        if(!valid(rec))continue;
        if(document.hidden || !visible(rec.img)){drop(rec);continue;}
        rec.phase='ocr';refresh();
        const bytes=await imageBytes(rec.img);
        if(valid(rec))await run(rec,bytes,config);
      } catch(e){
        if(valid(rec)){
          if(rec.previous)restorePrevious(rec,'重新识别未完成，保留上次结果。'+(e.message||''));
          else {
            rec.phase=rec.rows?'ready':'error';
            rec.correction=null;rec.note=e.message||'没有译出文字。';
          }
        }
      } finally {active=null;refresh();}
      if(document.hidden)break;
    }
  }
  function enqueue(img,manual){
    if(!eligible(img))return;
    ui();watch();
    const prev=entries.get(img);
    if(prev)drop(prev);
    const rec={img,url:src(img),manual,phase:'queued',language,placed:0,backups:[],ctrl:new AbortController()};
    entries.set(img,rec);
    if(manual)queue.unshift(rec);else queue.push(rec);
    refresh();pump();
  }
  g.addEventListener('pointerover',e=>{
    if(!e.isTrusted || e.pointerType==='touch' || e.target===host)return;
    if(eligible(e.target))setHover(e.target);
    else if(hovered && panel?.hidden)unfocus();
  },true);
  g.addEventListener('pointerdown',e=>{
    if(e.target!==host && panel){panel.hidden=true;if(e.target!==hovered)unfocus();}
  },true);
  g.addEventListener('keydown',e=>{if(e.key==='Escape' && bar){panel.hidden=true;hovered=null;bar.hidden=true;}},true);
  const reposition=()=>{if(timer || hovered)refresh();};
  g.addEventListener('scroll',reposition,{capture:true,passive:true});
  g.addEventListener('resize',reposition,{passive:true});
  g.addEventListener('load',e=>{if(e.target instanceof HTMLImageElement)reposition();},true);
  g.addEventListener('pagehide',stop);
  g.addEventListener('pageshow',e=>{if(e.persisted)resume();});
  g.addEventListener('popstate',navigate);
  g.addEventListener('hashchange',navigate);
  g.navigation?.addEventListener('currententrychange',navigate);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){reposition();pump();}});
  NS.store.watch((next,changes)=>{
    if((timer || checking) && ['targetLang','provider','openai','allowFallback','imtModelKeyGeneration','transmartClientKeyChanged'].some(k=>k in changes))stop();
  });
  NS.comics={
    state(){
      const list=[...entries.values()];
      const missed=list.find(r=>(r.phase==='error' || r.phase==='ready' && missing(r)) && visible(r.img));
      return {imagePage:!!(book || auto || entries.size || Array.prototype.some.call(document.images,im=>eligible(im)&&visible(im))),
        imageBook:book,imagesOn:auto,imageSource:language,
        imageIssue:missed?.note||'',
        imageFallbacks:[...new Set(list.flatMap(r=>r.backups||[]))],
        imagesReady:list.filter(r=>r.phase==='ready' && r.placed).length,
        imagesFailed:list.filter(r=>r.phase==='error' || r.phase==='ready' && !r.placed).length,
        imagesBusy:list.some(r=>['queued','translating','ocr','painting'].includes(r.phase))};
    },
    set:setImages
  };
  resume();
})(window);
