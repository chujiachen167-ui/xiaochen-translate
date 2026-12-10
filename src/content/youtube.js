/* YouTube 双语字幕：读取原生字幕文本 → 翻译 → 自绘双语覆盖层。 */
(function (g) {
  'use strict';

  const NS = g.__IMT__;
  if (!NS) return;
  const U = NS.util;
  if (!U.isYouTube()) return;

  const STATE = {
    on: false,
    want: false,
    settings: null,
    player: null,
    overlay: null,
    srcEl: null,
    dstEl: null,
    video: null, url: '', captionNode: null, captionObserver: null, playerObserver: null,
    resizeObserver: null, ccTried: false, lastDelivery: null, track: null,
    resourceCues: [], resourceConfirmed: false, stopResources: null, session: null,
    hideTimer: 0, clockTimer: 0, classObserver: null, ccButton: null, wasAd: false
  };

  function settings() {
    return STATE.settings || NS.store.value || g.IMT_DEFAULTS;
  }

  function ytCfg() {
    return settings().youtube || g.IMT_DEFAULTS.youtube;
  }

  /* ---------------- 覆盖层 ---------------- */

  function ensureOverlay() {
    const player = document.querySelector('#movie_player');
    if (!player) return null;
    STATE.player = player;

    if (STATE.overlay && STATE.overlay.isConnected && player.contains(STATE.overlay)) {
      return STATE.overlay;
    }

    const cs = getComputedStyle(player);
    if (cs.position === 'static') player.style.position = 'relative';

    const overlay = document.createElement('div');
    overlay.className = 'imt-yt';
    overlay.id = 'imt-yt-overlay';
    overlay.innerHTML =
      '<div class="imt-yt-inner"><div class="imt-yt-src"></div><div class="imt-yt-dst"></div></div>';
    player.appendChild(overlay);

    STATE.overlay = overlay;
    STATE.srcEl = overlay.querySelector('.imt-yt-src');
    STATE.dstEl = overlay.querySelector('.imt-yt-dst');
    applyLayout();
    return overlay;
  }

  function applyLayout() {
    if (!STATE.overlay || !STATE.player) return;
    const cfg = ytCfg();
    const rect = STATE.player.getBoundingClientRect();
    const height = rect.height || 480;
    const scale = (Number(cfg.fontSize) || 26) / 26;
    const size = Math.max(14, Math.min(50, height * 0.042 * scale));
    STATE.overlay.style.setProperty('--imt-yt-size', size.toFixed(1) + 'px');
    STATE.overlay.style.setProperty('--imt-yt-bottom', (Number(cfg.bottom) || 13) + '%');
    if (STATE.player) {
      STATE.player.classList.toggle('imt-yt-hide-native', !!cfg.hideNative);
    }
  }

  /* ---------------- 读取字幕 ---------------- */

  function readCaption() {
    const container = STATE.captionNode;
    if (!container) return '';
    const segs = container.querySelectorAll('.ytp-caption-segment');
    const lines = [];
    for (const seg of segs) {
      if (seg.offsetParent === null) continue;
      const t = U.collapse(seg.textContent);
      if (!t) continue;
      if (lines[lines.length - 1] !== t) lines.push(t);
    }
    return lines.join(' ');
  }

  function swapText(el, text) {
    if (!el || el.textContent === text) return;
    el.textContent = text;
    if (text && el.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.animate([{opacity: 0.7}, {opacity: 1}], {duration: 90, easing: 'ease-out'});
    }
  }

  function freshSession() {
    return {cache:new Map(), speculativeFailures:new Set(), jobs:new Map(), urgent:new Set(), ahead:new Set(), running:0, speculating:false,
      observed:0, shown:0, missed:0, translated:0, failed:0, active:null, timers:new Set()};
  }

  function reset() {
    for (const timer of STATE.session?.timers || []) clearTimeout(timer);
    STATE.session=freshSession();
    STATE.lastDelivery=null;
    clearTimeout(STATE.hideTimer);
    clearTimeout(STATE.clockTimer);
    STATE.overlay?.classList.remove('imt-yt-show','imt-yt-empty');
    if (STATE.srcEl) STATE.srcEl.textContent='';
    if (STATE.dstEl) STATE.dstEl.textContent='';
  }

  function show(row,result,cached) {
    const session=STATE.session;
    if (row!==session.active || row.shown || (Number.isFinite(row.end) && STATE.video?.currentTime>=row.end)) return;
    row.shown=true;
    session.shown++;
    swapText(STATE.srcEl,row.text);
    swapText(STATE.dstEl,result.text);
    STATE.overlay.classList.toggle('imt-yt-empty',row.text===result.text);
    STATE.overlay.classList.add('imt-yt-show');
    STATE.lastDelivery={provider:result.provider,cached,delayMs:Math.round(performance.now()-row.at)};

  }

  function finishRow(row,result,cached) {
    row.translation=result.text;
    STATE.session.translated++;

    show(row,result,cached);
  }

  function enqueue(text,row) {
    const s=STATE.session;
    const hit=s.cache.get(text);
    if (hit) {
      if (row) finishRow(row,hit,true);
      return;
    }
    if (!row && s.speculativeFailures.has(text)) return;
    let job=s.jobs.get(text);
    if (!job) {
      job={text,rows:[],attempt:0,pending:false};
      s.jobs.set(text,job);
      (row?s.urgent:s.ahead).add(job);
    }
    if (row) {
      job.rows.push(row);
      if (!job.pending) { s.ahead.delete(job); s.urgent.add(job); }
    }
  }

  async function run(s,batch,speculative) {
    if (speculative) s.speculating=true;
    s.running++;
    for (const job of batch) job.pending=true;
    let response;
    try {
      response=await NS.bg({type:'imt:translate',purpose:'caption',texts:batch.map(j=>j.text),
        target:settings().targetLang,config:NS.configForRequest(settings())});
    } catch { /* Handle transport failure using the same bounded retry as a provider failure. */ }
    if (s!==STATE.session || !STATE.on) return;
    s.running--;
    if (speculative) s.speculating=false;
    batch.forEach((job,index)=>{
      const text=response?.ok && response.results?.[index]?.trim();
      if (text) {
        const result={text,provider:response.provider||settings().provider};
        s.cache.set(job.text,result);
        s.jobs.delete(job.text);
        for (const row of job.rows) finishRow(row,result,response.cached===batch.length);
        return;
      }
      if (!job.rows.length) { s.speculativeFailures.add(job.text);s.jobs.delete(job.text); return; }
      if (++job.attempt < 3) {
        const timer=setTimeout(()=>{
          s.timers.delete(timer);
          if (s!==STATE.session) return;
          job.pending=false;
          s.urgent.add(job);
          pump();
        },400*job.attempt);
        s.timers.add(timer);
        return;
      }
      s.jobs.delete(job.text);
      for (const row of job.rows) { row.error=true; s.failed++; }

      if (job.rows.includes(s.active)) {
        swapText(STATE.srcEl,s.active.text);
        swapText(STATE.dstEl,'');
        STATE.overlay.classList.remove('imt-yt-empty');
      }
    });
    pump();
  }

  function pump() {
    const s=STATE.session;
    while (s.running<2 && (s.urgent.size || s.ahead.size)) {
      const current=s.active && s.jobs.get(s.active.text);
      if (current && s.urgent.delete(current)) {
        run(s,[current],false);
        continue;
      }
      const urgent=s.urgent.size>0 && (!s.ahead.size || s.speculating);
      // Reserve the second slot for playback when only speculative work remains.
      if (!urgent && s.speculating) return;
      const from=urgent?s.urgent:s.ahead;
      const first=from.values().next().value;
      const sendAlone=first.attempt>0 || (!s.active && !s.cache.size && !s.running);
      const count=sendAlone?1:6;
      const batch=[];
      for (const job of from) {
        batch.push(job); from.delete(job);
        if (batch.length===count) break;
      }
      run(s,batch,!urgent);
    }
  }

  function cueText(cue) {
    return U.collapse(cue?.getCueAsHTML ? cue.getCueAsHTML().textContent : cue?.text);
  }

  function selectedTrack() {
    return Array.from(STATE.video?.textTracks || []).find(t=>t.mode==='showing' && ['captions','subtitles'].includes(t.kind)) || null;
  }

  function setTrack(track) {
    if (STATE.track===track) return;
    STATE.track?.removeEventListener?.('cuechange',read);
    STATE.track=track;
    track?.addEventListener?.('cuechange',read);
  }

  function firstAfter(cues,time) {
    let lo=0,hi=cues.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (cues[mid].startTime<=time) lo=mid+1;
      else hi=mid;
    }
    return lo;
  }

  function prefetch(cues,index,time) {
    if (!cues) return;
    const horizon=time+12*Math.max(1,STATE.video?.playbackRate||1);
    for (let i=index;i<Math.min(cues.length,index+32) && cues[i].startTime<=horizon;i++) {
      const text=cueText(cues[i]);
      if (text) enqueue(text,null);
    }
    pump();
  }

  function clock(cue,next,time) {
    clearTimeout(STATE.clockTimer);
    const video=STATE.video;
    if (!video || video.paused || video.seeking || video.ended || video.playbackRate<=0) return;
    const end=Math.min(cue?.endTime>time?cue.endTime:Infinity,next?.startTime??Infinity);
    if (Number.isFinite(end)) STATE.clockTimer=setTimeout(read,Math.max(12,(end-time)*1000/video.playbackRate+2));
  }

  function addRow(text,key,time) {
    const s=STATE.session;
    s.observed++;
    const row={key,text,time,at:performance.now(),translation:'',error:false,shown:false};
    return row;
  }

  function recoverSkipped(cues,index,time) {
    const s=STATE.session;
    if (!cues?.length) return;
    // A background tab or a very short cue can cross multiple boundaries in one turn.
    // Only recover the interval actually traversed; seeking starts a new session.
    const cursor=s.cursor;
    const begin=cursor?.cues===cues ? cursor.next : (time<=3 ? 0 : index);
    for (let i=begin;i<index;i++) {
      const cue=cues[i], text=cueText(cue);
      if (!text || !(cue.endTime<=time) || s.active?.key===cue.startTime+'|'+text) continue;
      s.missed++;
      const row=addRow(text,cue.startTime+'|'+text,cue.startTime);
      enqueue(text,row);
    }
    s.cursor={cues,next:index};
    pump();
  }

  function read() {
    if (!STATE.on || !STATE.overlay) return;
    if (STATE.player.classList.contains('ad-showing')) {
      if (!STATE.wasAd) reset();
      STATE.wasAd=true;
      return;
    }
    STATE.wasAd=false;
    if (STATE.ccButton?.getAttribute('aria-pressed')==='false') {
      clearTimeout(STATE.clockTimer);
      if (STATE.session.active && !STATE.session.active.shown) STATE.session.missed++;
      STATE.session.active=null;
      STATE.resourceConfirmed=false;
      STATE.overlay.classList.remove('imt-yt-show');

      return;
    }
    const video=STATE.video, time=video?.currentTime||0;
    const track=selectedTrack();
    setTrack(track);
    const active=Array.from(track?.activeCues || []);
    const dom=readCaption();
    // Some players keep a previous activeCues object during a DOM caption change.
    let text=dom || active.map(cueText).filter(Boolean).join(' ');
    let key=text;
    if (active.length && (!dom || dom===active.map(cueText).join(' '))) key=active.map(c=>c.startTime).join('/')+'|'+text;
    let hints=null, hintIndex=0;
    let cues=track?.cues;
    let index=cues?firstAfter(cues,time):0;
    if (cues?.length && !dom && !active.length) {
      const item=cues[index-1];
      if (item && time<item.endTime) {text=cueText(item);key=item.startTime+'|'+text;}
    }
    if (cues?.length) clock(cues[index-1],cues[index],time);
    if (!cues?.length && STATE.resourceCues.length) {
      const resource=STATE.resourceCues;
      const next=firstAfter(resource,time);
      const current=resource[next-1];
      if (current && time<current.endTime && dom && (dom===current.text || (dom.length>=4 && current.text.startsWith(dom)))) {
        STATE.resourceConfirmed=true;
        text=current.text;
        key=current.startTime+'|'+text;
      }
      if (!STATE.resourceConfirmed) {
        hints=resource;hintIndex=Math.max(0,next-1);
      }
      if (STATE.resourceConfirmed) {
        cues=resource;index=next;
        if (current && time<current.endTime) {
          text=current.text;
          key=current.startTime+'|'+text;
        } else {text='';key='';}
        clock(current,resource[next],time);
      }
    }
    const s=STATE.session;
    recoverSkipped(cues,index,time);
    if (!text) {
      if (s.active) {
        if (!s.active.shown) s.missed++;
        s.active=null;
        clearTimeout(STATE.hideTimer);
        STATE.hideTimer=setTimeout(()=>{if (!s.active && s===STATE.session) STATE.overlay?.classList.remove('imt-yt-show');},240);
  
      }
      prefetch(cues || hints,cues ? index : hintIndex,time);
      return;
    }
    clearTimeout(STATE.hideTimer);
    if (s.active?.text===text && s.active.key===text) s.active.key=key;
    if (key!==s.active?.key) {
      if (s.active && !s.active.shown) s.missed++;
      const row=addRow(text,key,time);
      const item=cues?.[index-1];
      if (item && cueText(item)===text) row.end=item.endTime;
      s.active=row;
      if (!s.cache.has(text)) {
        swapText(STATE.srcEl,text);
        STATE.dstEl.textContent='';
        STATE.overlay.classList.remove('imt-yt-empty');

      }
      STATE.overlay.classList.add('imt-yt-show');
      enqueue(text,row);
      pump();
    }
    prefetch(cues || hints,cues ? index : hintIndex,time);
  }

  function onSeek() {
    reset();
    STATE.resourceConfirmed=false;
  }
  function onPlay() { read(); }
  function onPause() { clearTimeout(STATE.clockTimer); }
  function mediaEvents(video,add) {
    const method=add?'addEventListener':'removeEventListener';
    video?.[method]('seeking',onSeek);
    video?.[method]('seeked',read);
    video?.[method]('ratechange',read);
    video?.[method]('loadedmetadata',read);
    video?.[method]('play',onPlay);
    video?.[method]('pause',onPause);
    video?.textTracks?.[method]?.('change',read);
    video?.textTracks?.[method]?.('addtrack',read);
  }

  const containerSelector='.ytp-caption-window-container, .caption-window-container';
  function videoKey() {
    const url=new URL(location.href);
    return url.pathname+'|'+(url.searchParams.get('v')||'');
  }
  function bind() {
    if (!g.document || !STATE.want) return;
    const player=document.querySelector('#movie_player');
    if (!player) {
      if (STATE.player) {
        mediaEvents(STATE.video,false); setTrack(null); reset();
        STATE.captionObserver?.disconnect();
        STATE.classObserver?.disconnect();
        STATE.resizeObserver?.disconnect();
        STATE.player=STATE.video=STATE.captionNode=STATE.ccButton=null;
        STATE.on=false;
      }
      return;
    }
    const playerChanged=player!==STATE.player || !STATE.overlay?.isConnected;
    if (playerChanged) {
      STATE.player?.classList.remove('imt-yt-hide-native');
      STATE.resizeObserver?.disconnect();
      ensureOverlay();
      STATE.resizeObserver?.observe(player);
      STATE.ccTried=false;
    }
    const video=player.querySelector('video');
    const key=videoKey();
    const newRoute=STATE.url!==key;
    if (video!==STATE.video || newRoute) {
      mediaEvents(STATE.video,false); setTrack(null); reset();
      STATE.video=video; STATE.url=key; STATE.resourceConfirmed=false;
      if (newRoute) resources();
      mediaEvents(video,true);
    }
    const node=player.querySelector(containerSelector);
    if (node!==STATE.captionNode) {
      STATE.captionObserver?.disconnect();
      STATE.captionNode=node;
      if (node) {
        STATE.captionObserver=new MutationObserver(read);
        STATE.captionObserver.observe(node,{childList:true,subtree:true,characterData:true});
      }
    }
    STATE.on=true;
    const button=player.querySelector('.ytp-subtitles-button');
    if (playerChanged || button!==STATE.ccButton) {
      STATE.ccButton=button;
      STATE.classObserver?.disconnect();
      STATE.classObserver=new MutationObserver(read);
      STATE.classObserver.observe(player,{attributes:true,attributeFilter:['class']});
      if (button) STATE.classObserver.observe(button,{attributes:true,attributeFilter:['aria-pressed']});
    }
    if (ytCfg().autoEnableCC && !STATE.ccTried) {
      if (button) {
        STATE.ccTried=true;
        if (button.getAttribute('aria-pressed')==='false') button.click();
      }
    }
    read();
  }

  const relevant='#movie_player, video, '+containerSelector+', .ytp-subtitles-button';
  function structure(records) {
    for (const m of records) {
      if (STATE.captionNode?.contains(m.target) || STATE.overlay?.contains(m.target)) continue;
      if (STATE.player?.isConnected && !STATE.player.contains(m.target)) continue;
      for (const n of [...m.addedNodes,...m.removedNodes]) {
        if (n.nodeType===1 && (n.matches(relevant) || n.querySelector(relevant))) {bind();return;}
      }
    }
  }

  function resources() {
    STATE.stopResources?.();
    STATE.resourceCues=[];
    STATE.resourceConfirmed=false;
    STATE.stopResources=NS.observeCaptionTrack?.(cues=>{
      STATE.resourceCues=cues;
      STATE.resourceConfirmed=false;
      read();
    });
  }
  function enable() {
    if (STATE.want) return;
    STATE.want=true;
    STATE.session=freshSession();
    if (g.ResizeObserver) STATE.resizeObserver=new ResizeObserver(applyLayout);
    STATE.playerObserver=new MutationObserver(structure);
    STATE.playerObserver.observe(document,{childList:true,subtree:true});
    bind();
  }
  function disable() {
    STATE.want=false;
    STATE.on=false;
    reset();
    STATE.stopResources?.(); STATE.stopResources=null;
    STATE.resourceCues=[];
    STATE.url='';
    STATE.playerObserver?.disconnect();
    STATE.classObserver?.disconnect();
    STATE.captionObserver?.disconnect();
    STATE.resizeObserver?.disconnect();
    mediaEvents(STATE.video,false); setTrack(null);
    STATE.player?.classList.remove('imt-yt-hide-native');
    STATE.overlay?.remove();
    STATE.video=STATE.player=STATE.overlay=STATE.srcEl=STATE.dstEl=STATE.captionNode=null;
  }

  let userToggled=false;
  function toggle(force) {
    userToggled=true;
    if (typeof force==='boolean'?force:!STATE.want) enable();
    else disable();
    return STATE.on;
  }
  NS.yt={
    toggle,enable,disable,
    clearCache(){ reset();read(); },
    getState(){
      const s=STATE.session;
      return {ytWanted:STATE.want,ytEnabled:STATE.on,ytAvailable:!!STATE.player,
        ytDelivery:STATE.lastDelivery,ytCount:s?.observed||0,ytShown:s?.shown||0,ytMissed:s?.missed||0,
        ytTranslated:s?.translated||0,ytFailed:s?.failed||0};
    },
    refresh(){STATE.settings=NS.store.value;applyLayout();}
  };
  NS.store.watch(next=>{
    const changed=JSON.stringify(NS.configForRequest(settings()))!==JSON.stringify(NS.configForRequest(next));
    STATE.settings=next;
    if (STATE.on) {
      if (changed) reset();

      applyLayout();read();
    }
  });
  function navigate() {
    const watch=location.pathname==='/watch' || location.pathname.startsWith('/shorts/');
    if (STATE.url!==videoKey() && STATE.want) {disable();if (watch) enable();}
    else if (watch && !userToggled && ytCfg().autoStart!==false) enable();
  }
  document.addEventListener('yt-navigate-finish',navigate);
  NS.store.load().then(s=>{STATE.settings=s;navigate();}).catch(()=>{});
})(window);
