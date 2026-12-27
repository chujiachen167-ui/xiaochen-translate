/* Read the timed caption resource the player has already selected for this video. */
(function (g) {
  'use strict';
  const NS = g.__IMT__;
  if (!NS?.util.isYouTube()) return;
  function parse(raw) {
    let cues = [];
    if (raw.trimStart().startsWith('{')) {
      let appendTo=null;
      for (const event of JSON.parse(raw).events || []) {
        const text = (event.segs || []).map(s => s.utf8 || '').join('');
        const startTime = Number(event.tStartMs) / 1000;
        if (!Number.isFinite(startTime)) continue;
        const endTime=startTime+(Number(event.dDurationMs)||0)/1000;
        // An append event can carry real words or just advance the rolling window.
        // Never join across a line break, a silent gap or two different speakers.
        if (text.includes('\n')) appendTo=null;
        if (!text.trim()) continue;
        if (event.aAppend && appendTo && event.wWinId===appendTo.window &&
            startTime>=appendTo.cue.startTime && startTime<=appendTo.cue.endTime+0.08) {
          appendTo.cue.text+=text;
          appendTo.cue.endTime=Math.max(appendTo.cue.endTime,endTime);
        } else {
          const cue={startTime,endTime,text};
          cues.push(cue);
          appendTo={window:event.wWinId,cue};
        }
      }
    } else if (raw.trimStart().startsWith('WEBVTT')) {
      const seconds = stamp => stamp.split(':').reduce((sum, n) => sum*60+Number(n), 0);
      for (const block of raw.trim().split(/\r?\n\s*\r?\n/)) {
        const match = block.match(/([\d:.]+) --> ([\d:.]+)[^\n]*\n([\s\S]+)/);
        if (!match) continue;
        const text=match[3].replace(/<[^>]*>/g,'').replace(/&(amp|lt|gt|nbsp|quot|#39);/g,
          (_,k)=>({amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"', '#39':"'"}[k]));
        cues.push({startTime:seconds(match[1]),endTime:seconds(match[2]),text});
      }
    } else {
      const xml = new DOMParser().parseFromString(raw, 'application/xml');
      for (const item of xml.querySelectorAll('p[t],text[start]')) {
        const ms = item.hasAttribute('t');
        const startTime = Number(item.getAttribute(ms?'t':'start'))/(ms?1000:1);
        const duration = Number(item.getAttribute(ms?'d':'dur'))/(ms?1000:1);
        cues.push({startTime,endTime:startTime+duration,text:item.textContent});
      }
    }
    cues = cues.filter(c=>Number.isFinite(c.startTime) && c.text.trim()).sort((a,b)=>a.startTime-b.startTime);
    cues.forEach((cue,i)=>{
      cue.text=NS.util.collapse(cue.text);
      if (!(cue.endTime>cue.startTime)) cue.endTime=cues[i+1]?.startTime ?? cue.startTime+2;
    });
    return cues;
  }

  function videoId() {
    const page = new URL(location.href);
    return page.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1] || page.searchParams.get('v');
  }

  NS.observeCaptionTrack = function (receive) {
    if (!g.PerformanceObserver) return () => {};
    const id = videoId();
    if (!id) return () => {};
    let latest = '', controller;
    // Ignore our own cache reads even if the player selected another language in the meantime.
    const reads = new Map();
    async function inspect(url) {
      if (url.href===latest) return;
      const prior=latest && new URL(latest);
      const sameTrack=prior && ['lang','tlang','kind','name'].every(k=>prior.searchParams.get(k)===url.searchParams.get(k));
      latest=url.href;
      controller?.abort();
      controller=new AbortController();
      const signal=controller.signal;
      const read = { start: performance.now(), end: Infinity };
      reads.set(url.href, read);
      let loaded=false;
      if (!sameTrack) receive([]);
      try {
        const response=await fetch(url.href,{cache:'force-cache',signal});
        if (!response.ok) return;
        const cues=parse(await response.text());
        if (!signal.aborted && videoId()===id && cues.length) {
          loaded=true;
          receive(cues);
        }
      } catch { /* DOM and native text tracks remain available. */ }
      finally {
        read.end=performance.now();
        // Allow a later player request to recover from a transient empty response.
        if (!signal.aborted && !loaded) latest='';
        if (reads.size>24) reads.delete(reads.keys().next().value);
      }
    }
    const observer=new PerformanceObserver(list=>{
      if (videoId()!==id) return;
      // A buffered list may contain every previously selected subtitle language.
      for (const entry of list.getEntries().reverse()) {
        if (!entry.name.includes('/api/timedtext')) continue;
        const url = new URL(entry.name,location.href);
        if (url.origin!==location.origin || url.pathname!=='/api/timedtext' ||
            url.searchParams.get('v')!==id) continue;
        const read = reads.get(url.href);
        if (entry.initiatorType==='fetch' && read && entry.startTime>=read.start && entry.startTime<=read.end) continue;
        inspect(url);
        break;
      }
    });
    observer.observe({type:'resource',buffered:true});
    return ()=>{observer.disconnect();controller?.abort();};
  };
})(window);
