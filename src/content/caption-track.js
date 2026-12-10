/* Read the timed caption resource the player has already selected for this video. */
(function (g) {
  'use strict';
  const NS = g.__IMT__;
  if (!NS?.util.isYouTube()) return;
  function parse(raw) {
    let cues = [];
    if (raw.trimStart().startsWith('{')) {
      for (const event of JSON.parse(raw).events || []) {
        const text = (event.segs || []).map(s => s.utf8 || '').join('');
        if (text.trim()) cues.push({startTime:event.tStartMs/1000, endTime:(event.tStartMs+event.dDurationMs)/1000, text});
      }
    } else if (raw.trimStart().startsWith('WEBVTT')) {
      const seconds = stamp => stamp.split(':').reduce((sum, n) => sum*60+Number(n), 0);
      for (const block of raw.trim().split(/\r?\n\s*\r?\n/)) {
        const match = block.match(/([\d:.]+) --> ([\d:.]+)[^\n]*\n([\s\S]+)/);
        if (match) cues.push({startTime:seconds(match[1]), endTime:seconds(match[2]), text:match[3].replace(/<[^>]*>/g,'')});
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

  NS.observeCaptionTrack = function (receive) {
    if (!g.PerformanceObserver) return () => {};
    let latest = '', controller;
    async function inspect(entry) {
      if (!entry.name.includes('/api/timedtext')) return;
      const url = new URL(entry.name,location.href);
      const id = new URL(location.href).searchParams.get('v');
      if (!id || url.origin!==location.origin || url.pathname!=='/api/timedtext' ||
          url.searchParams.get('v')!==id || url.href===latest) return;
      latest=url.href;
      controller?.abort();
      controller=new AbortController();
      const signal=controller.signal;
      receive([]);
      try {
        const response=await fetch(url.href,{cache:'force-cache',signal});
        if (!response.ok) return;
        const cues=parse(await response.text());
        if (!signal.aborted && new URL(location.href).searchParams.get('v')===id) receive(cues);
      } catch { /* DOM and native text tracks remain available. */ }
    }
    const observer=new PerformanceObserver(list=>{
      const entries=list.getEntries().filter(entry=>entry.initiatorType!=='fetch' || entry.name!==latest);
      for (const entry of entries) inspect(entry);
    });
    observer.observe({type:'resource',buffered:true});
    return ()=>{observer.disconnect();controller?.abort();};
  };
})(window);
