// Runs in the top document and in matching YouTube /embed/ documents only.
// Exchange document IDs over extension messaging, never page scripts or postMessage.
(function (g) {
  'use strict';
  const ns=g.__IMT__=(g.__IMT__ || {});
  function idOf(path) {
    const id=path.match(/^\/embed\/([A-Za-z0-9_-]{11})(?:\/|$)/)?.[1];
    return id && id!=='videoseries' ? id : '';
  }
  const isEmbed=url=>/(^|\.)youtube(?:-nocookie)?\.com$/i.test(url.hostname) && url.pathname.startsWith('/embed/');
  const actions=['imt:get-state','imt:seek-caption','imt:set-yt'];
  if (g!==g.top) {
    if (!isEmbed(location) || !ns.yt) return;
    let visible=false;
    const observer=new IntersectionObserver(entries=>{visible=entries.at(-1).isIntersecting;});
    function announce() {
      if (document.documentElement) observer.observe(document.documentElement);
      ns.bg({type:'imt:embed-register'}).catch(()=>{});
    }
    chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
      if (msg?.type!=='imt:embed-request' || !actions.includes(msg.action) || !isEmbed(location)) return;
      if (msg.action==='imt:set-yt') {
        const enabled=ns.yt.toggle(msg.on);
        reply({ok:true,enabled,wanted:ns.yt.getState().ytWanted});
      } else if (msg.action==='imt:seek-caption') {
        reply({ok:ns.yt.seekCaption(msg.id)});
      } else {
        const player=document.querySelector('#movie_player');
        const video=player?.querySelector('video');
        const playing=!!video && !video.paused && !video.ended;
        const title=player?.querySelector('.ytp-title-link')?.textContent || document.title;
        const name=ns.util.collapse(title).replace(/\s*[-–|]\s*YouTube$/i,'').slice(0,90);
        const state=ns.yt.getState(msg.review===true);
        const cc=player?.querySelector('.ytp-subtitles-button');
        const unavailable=cc && (cc.disabled || cc.hidden || cc.getAttribute('aria-disabled')==='true' || cc.style.display==='none');
        if (state.ytWanted && (!player || ['cc-off','waiting-caption'].includes(state.ytStatus))) {
          if (document.querySelector('.ytp-error-content-wrap')?.textContent.trim()) state.ytStatus='player-error';
          else if (!video || (!video.currentTime && !playing)) state.ytStatus='start-embed';
          else if (unavailable || (!cc && !video.textTracks?.length && !state.ytShown)) state.ytStatus='no-cc';
        }
        reply({state,playing,visible:visible && innerWidth>1 && innerHeight>1,area:innerWidth*innerHeight,
          name:name && name!=='YouTube'?name:'',videoId:idOf(location.pathname)});
      }
    });
    announce();
    g.addEventListener('pageshow',announce);
    g.addEventListener('pagehide',()=>{
      observer.disconnect();
      ns.bg({type:'imt:embed-register',remove:true}).catch(()=>{});
    });
    return;
  }

  if (ns.embeds) return;
  // The parent owns the registry so worker suspension does not lose the routing table.
  // Replacement frames cannot inherit commands meant for a previous document.
  const frames=new Map();
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
    if (msg?.type!=='imt:embed-known') return;
    if (!msg.remove) frames.set(msg.frame,msg.doc);
    else if (frames.get(msg.frame)===msg.doc) frames.delete(msg.frame);
    reply({ok:true});
  });
  function placeholder() {
    for (const el of document.querySelectorAll('iframe[src*="/embed/"],iframe[data-src*="/embed/"],lite-youtube[videoid]')) {
      if (el.matches('lite-youtube')) {
        const id=el.getAttribute('videoid');
        if (id && idOf('/embed/'+id)===id) return id;
      }
      for (const attr of ['src','data-src']) {
        const raw=el.getAttribute(attr);
        if (!raw) continue;
        try {
          const url=new URL(raw,document.baseURI);
          if (/^https?:$/.test(url.protocol) && isEmbed(url) && idOf(url.pathname)) return idOf(url.pathname);
        } catch { /* incomplete lazy-load URL */ }
      }
    }
    return '';
  }
  async function request(frame,doc,msg) {
    const value=await ns.bg({type:'imt:embed-relay',doc,action:msg.type,on:msg.on,id:msg.id,review:msg.review}).catch(()=>null);
    if (frames.get(frame)!==doc) return null;
    if (!value) return null;
    if (value.missing) {
      frames.delete(frame);
      return null;
    }
    return value;
  }
  async function dispatch(msg,base,fallback) {
    const isRead=msg.type==='imt:get-state';
    const expired={ok:false,error:'播放器已切换，请重新选择视频。'};
    const list=[...frames];
    if (!isRead && msg.embedId) {
      const pair=list.find(([,doc])=>doc===msg.embedId);
      return pair && await request(...pair,msg) || expired;
    }
    const results=await Promise.all(list.map(async ([frame,doc])=>{
      const value=await request(frame,doc,{type:'imt:get-state',review:msg.review && doc===msg.embedId});
      if (!value?.state) return null;
      return {...value,frame,doc};
    }));
    const players=results.filter(Boolean);
    if (!players.length) {
      if (!isRead) return expired;
      const id=fallback || placeholder();
      return id ? {...base,ytEmbedded:true,ytPending:true,ytVideoId:id} : base;
    }
    const rank=p=>(p.playing?8:0)+(p.state.ytWanted?4:0)+(p.visible?2:0);
    const best=players.find(p=>p.doc===msg.embedId) ||
      players.slice().sort((a,b)=>rank(b)-rank(a) || b.area-a.area)[0];
    if (!isRead) return await request(best.frame,best.doc,msg) || expired;
    return {...base,...best.state,ytEmbedded:true,ytEmbedId:best.doc,ytVideoId:best.videoId,
      ytFrames:players.map((p,i)=>({id:p.doc,title:p.name || '视频 '+(i+1),playing:p.playing,on:p.state.ytWanted}))};
  }
  ns.embeds={
    route(msg,base) {
      if (base.videoPage || !actions.includes(msg.type)) return null;
      const fallback=!frames.size && msg.type==='imt:get-state' && placeholder();
      if (!frames.size && !fallback && !msg.embedId) return null;
      return dispatch(msg,base,fallback);
    }
  };
})(window);
