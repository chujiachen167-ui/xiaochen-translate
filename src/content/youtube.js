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
    lastDom: '', staleDom: '', staleTrackCue: null, timeline: null,
    hideTimer: 0, clockTimer: 0, classObserver: null, ccButton: null, wasAd: false
  };

  function settings() {
    return STATE.settings || NS.store.value || g.IMT_DEFAULTS;
  }

  function ytCfg() {
    return settings().youtube || g.IMT_DEFAULTS.youtube;
  }

  /* ---------------- 覆盖层 ---------------- */

  function ensureOverlay(player) {
    STATE.player = player;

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

  function cleanCue(raw) {
    return U.collapse(String(raw??'').replace(/[\u200B\uFEFF]/gu,''));
  }

  function readCaption() {
    const container = STATE.captionNode;
    if (!container) return '';
    const parts=[],segments=[];
    for (const seg of container.querySelectorAll('.ytp-caption-segment')) {
      if (seg.offsetParent===null) continue;
      const t=cleanCue(seg.textContent);
      // Consecutive identical words are valid speech. Preserve punctuation and CJK joins.
      if (t) {parts.push(t);segments.push(seg);}
    }
    // YouTube can render a second copy surrounded by zero-width spacers.
    // Only collapse exact mirrors with those markers, never repeated speech.
    const half=parts.length/2;
    if (Number.isInteger(half) && half && container.textContent.includes('\u200B') &&
        parts.slice(0,half).every((part,i)=>part===parts[i+half]) &&
        segments.slice(0,half).every((seg,i)=>{
          const mirror=segments[i+half];
          if (seg.parentElement===mirror.parentElement) return false;
          const a=seg.getBoundingClientRect(), b=mirror.getBoundingClientRect();
          return Math.abs(a.x-b.x)<1 && Math.abs(a.y-b.y)<1;
        })) parts.length=half;
    return U.collapse(parts.join(' ')).replace(/\s+([,.;:!?'’。，、！？：；])/gu,'$1')
      .replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu,'');
  }

  function swapText(el,text) {
    if (el && el.textContent!==text) el.textContent=text;
  }

  // Only keep a partial translation across a real boundary. "can" → "cannot"
  // and "Line 1" → "Line 10" must not reuse the shorter translation.
  const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  function extendsLine(short,long) {
    if (!short || long.length<=short.length || !long.startsWith(short)) return false;
    const boundary=long[short.length];
    return /[\s,.;:!?，。！？、：；…]/u.test(boundary) || cjk.test(boundary) || cjk.test(short.at(-1));
  }

  // Captions can contain the previous line (sometimes just its tail) followed by
  // the first words of the current cue. Both pieces must match this same timeline.
  function comparable(text) {
    return text.normalize('NFKC').toLowerCase().replace(/[’‘]/g,"'")
      .replace(/[,.;:!?…。，、！？：；]/gu,'').replace(/\s+/g,' ').trim();
  }

  function matchesCue(dom,cues,index,confirmed) {
    if (!dom || !cues[index]) return false;
    const full=comparable(cueText(cues[index]));
    const visible=comparable(dom);
    if (!full || !visible) return dom===cueText(cues[index]);
    const fits=t=>t===full || ((confirmed || t.length>=4 || (cjk.test(t) && t.length>=2)) && extendsLine(t,full));
    if (fits(visible)) return true;
    if (!index) return false;
    const previous=comparable(cueText(cues[index-1]));
    for (let i=0;i<visible.length;i++) {
      if (visible[i]!==' ' && !cjk.test(visible[i])) continue;
      const left=visible.slice(0,i).trimEnd();
      if (!left || !(previous===left || previous.endsWith(' '+left) ||
            (cjk.test(left[0]) && previous.endsWith(left)))) continue;
      const tail=visible.slice(i).trimStart();
      if (tail && (tail===full || extendsLine(tail,full))) return true;
    }
    return false;
  }

  function channelIssue(error='') {
    const code=String(error).match(/\bHTTP (\d{3})\b/)?.[1];
    if (code) return 'HTTP '+code+' · '+({
      400:'检查模型和请求参数',401:'检查密钥',402:'检查账户余额',403:'服务拒绝访问',
      404:'检查接口地址和模型名',429:'请求过于频繁或额度不足'
    }[code]||'服务暂时不可用');
    if (/API Key/.test(error)) return '当前接口未配置密钥';
    if (/超时/.test(error)) return '翻译请求超时';
    if (/JSON|译文|完整/.test(error)) return '模型返回的字幕格式不完整';
    return '翻译请求失败，请测试当前通道';
  }

  let rowId=0;
  function freshSession() {
    return {cache:new Map(), speculativeFailures:new Set(), jobs:new Map(), urgent:new Set(), ahead:new Set(), running:0, speculating:false,
      observed:0, shown:0, partial:0, missed:0, translated:0, failed:0, active:null, review:[], timers:new Set()};
  }

  function reset(keepCache = false) {
    for (const timer of STATE.session?.timers || []) clearTimeout(timer);
    const cache = keepCache && STATE.session?.cache;
    STATE.session=freshSession();
    if (cache) STATE.session.cache = cache;
    STATE.lastDelivery=null;
    STATE.timeline=null;
    clearTimeout(STATE.hideTimer);
    STATE.hideTimer=0;
    clearTimeout(STATE.clockTimer);
    STATE.overlay?.classList.remove('imt-yt-show','imt-yt-empty','imt-yt-partial');
    if (STATE.srcEl) STATE.srcEl.textContent='';
    if (STATE.dstEl) STATE.dstEl.textContent='';
  }

  function show(row,source,result,cached) {
    const s=STATE.session;
    if (row!==s.active || row.shown || (Number.isFinite(row.end) && STATE.video?.currentTime>=row.end)) return;
    const complete=source===row.text;
    // A reply to a shorter prefix is useful while speech continues. Never regress
    // to fewer words, replace a correction or paint over a different sentence.
    if (!complete && (!row.growing || !extendsLine(source,row.text) || source.length<=row.painted.length)) return;
    if (complete) { row.shown=true; s.shown++; }
    row.painted=source;
    row.preview=result.text;
    swapText(STATE.srcEl,row.text);
    swapText(STATE.dstEl,result.text);
    STATE.overlay.classList.toggle('imt-yt-empty',row.text===result.text);
    STATE.overlay.classList.toggle('imt-yt-partial',!complete);
    STATE.overlay.classList.add('imt-yt-show');
    STATE.lastDelivery={provider:result.provider,cached,delayMs:Math.round(performance.now()-row.at)};
  }

  function finishRow(row,source,result,cached) {
    if (row.text===source && !row.translated) {
      row.translated=true;
      STATE.session.translated++;
    }
    show(row,source,result,cached);
  }

  function enqueue(text,row,behindPlayback=false) {
    const s=STATE.session;
    const hit=s.cache.get(text);
    if (hit) {
      if (row) finishRow(row,text,hit,true);
      return;
    }
    if (s.blocked) { if (row) row.error=true; return; }
    if (!row && s.speculativeFailures.has(text)) return;
    let job=s.jobs.get(text);
    if (!job) {
      job={text,rows:[],attempt:0,pending:false};
      s.jobs.set(text,job);
      (row && !behindPlayback?s.urgent:s.ahead).add(job);
    }
    if (row) {
      job.rows.push(row);
      if (!behindPlayback && !job.pending) { s.ahead.delete(job); s.urgent.add(job); }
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
    if (!response?.ok) {
      s.issue=channelIssue(response?.error);
      if (settings().provider==='openai' && /\bHTTP (400|401|402|403|404)\b|API Key/.test(response?.error||'')) {
        s.blocked=true;
        for (const job of s.jobs.values()) for (const row of job.rows) row.error=true;
        s.urgent.clear();s.ahead.clear();s.jobs.clear();
        for (const id of s.timers) clearTimeout(id);
        s.timers.clear();
      }
    } else if (!s.blocked) s.issue='';
    if (speculative) s.speculating=false;
    batch.forEach((job,index)=>{
      const text=response?.ok && response.results?.[index]?.trim();
      if (text) {
        const result={text,provider:response.provider||settings().provider};
        s.cache.set(job.text,result);
        s.jobs.delete(job.text);
        for (const row of job.rows) finishRow(row,job.text,result,response.cached===batch.length);
        return;
      }
      if (!job.rows.length) { s.speculativeFailures.add(job.text);s.jobs.delete(job.text); return; }
      // Preserve the live slot on failure of a delayed, already expired revision.
      const expired=speculative && !job.rows.includes(s.active);
      job.rows=job.rows.filter(row=>row.text===job.text);
      if (!job.rows.length) { s.jobs.delete(job.text); return; }
      if (!s.blocked && !expired && ++job.attempt < 3) {
        const timer=setTimeout(()=>{
          s.timers.delete(timer);
          if (s!==STATE.session) return;
          job.rows=job.rows.filter(row=>row.text===job.text);
          if (!job.rows.length) { s.jobs.delete(job.text); return; }
          job.pending=false;
          s.urgent.add(job);
          pump();
        },400*job.attempt);
        s.timers.add(timer);
        return;
      }
      s.jobs.delete(job.text);
      for (const row of job.rows) { row.error=true; s.failed++; }

      if (job.rows.includes(s.active) && !s.active.painted) {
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
      // Single-text services process 2–3 parallel requests. Avoid delaying a
      // ready cue behind a second or third round of unrelated prefetches.
      const width={bing:3,google:2,openai:!urgent && s.cache.size?8:3}[settings().provider] || 6;
      const count=sendAlone?1:width;
      const batch=[];
      for (const job of from) {
        batch.push(job); from.delete(job);
        if (batch.length===count) break;
      }
      run(s,batch,!urgent);
    }
  }

  function cueText(cue) {
    return cleanCue(cue?.getCueAsHTML ? cue.getCueAsHTML().textContent : cue?.text);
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
    // Increase lead only on a confirmed, running timeline.
    const lead=settings().provider==='openai' && STATE.timeline!=='dom' && !STATE.video?.paused ? 20 : 12;
    const horizon=time+lead*Math.max(1,STATE.video?.playbackRate||1);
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
    const row={id:++rowId,key,text,time,at:performance.now(),painted:'',translated:false,error:false,shown:false};
    return row;
  }

  function cancelUpdate(row) {
    if (!row?.timer) return;
    clearTimeout(row.timer);
    STATE.session.timers.delete(row.timer);
    row.timer=0;
  }

  function remember(s,row) {
    // The session cache will receive late results. Looking back never sends a
    // new translation request, and only the most recent incomplete lines remain.
    s.review.push(row);
    if (s.review.length>12) s.review.shift();
  }

  function canJump(row) {
    const v=STATE.video;
    if (!row || !v?.seekable || videoKey()!==STATE.url || STATE.wasAd) return false;
    for (let i=0;i<v.seekable.length;i++) {
      if (v.seekable.start(i)<=row.time && row.time<v.seekable.end(i)) return true;
    }
    return false;
  }

  function reviewRows(s) {
    return s.review.slice().sort((a,b)=>b.time-a.time || b.id-a.id).map(row=>{
      const full=s.cache.get(row.text)?.text;
      return {id:row.id,time:row.time,seekable:canJump(row),source:row.text,
        translation:full || row.preview || '',partial:!full && !!row.preview,
        pending:!full && s.jobs.has(row.text),failed:!full && row.error};
    });
  }

  function endRow(s) {
    const row=s.active;
    if (!row) return;
    const trailing=!!row.timer;
    cancelUpdate(row);
    if (!row.shown) {
      remember(s,row);
      // An unpunctuated final word can disappear before the debounce fires.
      // Finish that one pending translation behind playback. A seek, CC-off or
      // navigation resets the session directly and discards the pending revision.
      if (trailing && s.ahead.size<12) {
        enqueue(row.text,row,true);
        queueMicrotask(()=>{ if (STATE.on && s===STATE.session) pump(); });
      }
      if (row.painted) s.partial++;
      else s.missed++;
    }
    s.active=null;
  }

  function submit(s,row) {
    cancelUpdate(row);
    if (s!==STATE.session || s.active!==row) return;
    row.sent=performance.now();
    enqueue(row.text,row);
    pump();
  }

  function grow(s,row,text,key,end) {
    cancelUpdate(row);
    // Replace queued revisions rather than spending translation slots on every word.
    const old=s.jobs.get(row.text);
    if (old && !old.pending) {
      old.rows=old.rows.filter(r=>r!==row);
      if (!old.rows.length) { s.urgent.delete(old); s.jobs.delete(old.text); }
    }
    if (row.shown) s.shown--;
    if (row.translated) s.translated--;
    if (row.error) s.failed--;
    Object.assign(row,{text,key,end,growing:true,shown:false,translated:false,error:false,at:performance.now()});
    swapText(STATE.srcEl,text);
    STATE.overlay.classList.remove('imt-yt-empty');
    STATE.overlay.classList.toggle('imt-yt-partial',!!row.painted);
    // Coalesce rapid revisions, flush at a pause or sentence end, and cap the
    // wait during continuous speech. The first word is always submitted immediately.
    const elapsed=performance.now()-row.sent;
    const wait=Math.min(440-elapsed,Math.max(185,390-elapsed));
    if (end!=null || s.cache.has(text) || s.jobs.has(text) || /[.?!。？！…]["”’)]?$/u.test(text) || wait<=0) {
      submit(s,row);
    } else {
      row.timer=setTimeout(()=>submit(s,row),wait);
      s.timers.add(row.timer);
    }
  }

  function recoverSkipped(cues,index,time) {
    const s=STATE.session;
    if (!cues?.length) return;
    // A background tab or a very short cue can cross multiple boundaries in one turn.
    // Only recover the interval actually traversed; seeking starts a new session.
    const cursor=s.cursor;
    let begin=cursor?.cues===cues ? cursor.next : (time<=3 && !s.seeked ? 0 : index);
    // After a long suspension, count the gap without spending quota translating old dialogue.
    // A short scheduling hiccup can still be recovered within a single batch.
    if (index - begin > 7) {
      const skipped = index - begin - 1;
      s.missed += skipped;
      s.observed += skipped;
      for (const job of s.ahead) s.jobs.delete(job.text);
      s.ahead.clear();
      begin=index-1;
    }
    for (let i=begin;i<index;i++) {
      const cue=cues[i], text=cueText(cue);
      if (!text || !(cue.endTime<=time) || s.active?.key===cue.startTime+'|'+text) continue;
      s.missed++;
      const row=addRow(text,cue.startTime+'|'+text,cue.startTime);
      remember(s,row);
      enqueue(text,row);
    }
    s.cursor={cues,next:index};
  }

  function read() {
    if (!STATE.on || !STATE.overlay) return;
    if (STATE.player.classList.contains('ad-showing')) {
      if (!STATE.wasAd) reset(true);
      STATE.wasAd=true;
      return;
    }
    STATE.wasAd=false;
    const button=STATE.ccButton;
    if (button && !STATE.ccTried && ytCfg().autoEnableCC) {
      const pressed=button.getAttribute('aria-pressed');
      if (pressed==='true') STATE.ccTried=true;
      // YouTube sometimes inserts an unavailable control before the CC track loads.
      if (pressed==='false' && !button.disabled && button.getAttribute('aria-disabled')!=='true' &&
          !button.hidden && button.style.display!=='none') {
        STATE.ccTried=true;
        button.click();
      }
    }
    if (STATE.ccButton?.getAttribute('aria-pressed')==='false') {
      if (STATE.session.active || STATE.session.jobs.size || STATE.session.review.length) reset(true);
      clearTimeout(STATE.clockTimer);
      STATE.timeline=null;
      STATE.resourceConfirmed=false;
      STATE.overlay.classList.remove('imt-yt-show');

      return;
    }
    const video=STATE.video, time=video?.currentTime||0;
    if (video?.ended) {
      endRow(STATE.session);
      STATE.overlay.classList.remove('imt-yt-show');
      swapText(STATE.srcEl,'');
      swapText(STATE.dstEl,'');
      clearTimeout(STATE.clockTimer);
      return;
    }
    if (video?.seeking) return;
    let track=selectedTrack();
    // The same video element can outlive a watch-page navigation.
    if (STATE.staleTrackCue && track?.cues?.[0]===STATE.staleTrackCue) track=null;
    else STATE.staleTrackCue=null;
    setTrack(track);
    const active=Array.from(track?.activeCues || []).filter(cue =>
      !(cue.startTime > time || cue.endTime <= time));
    const raw=readCaption();
    const changedDom=raw!==STATE.lastDom;
    STATE.lastDom=raw;
    if (raw!==STATE.staleDom) STATE.staleDom='';
    const dom=STATE.staleDom?'':raw;
    const activeText=active.map(cueText).filter(Boolean).join(' ');
    let text=dom || activeText;
    let key=text, end, start;
    if (active.length && (!dom || dom===activeText)) {
      key=active.map(c=>c.startTime).join('/')+'|'+text;
      end=Math.min(...active.map(c=>c.endTime));
      if (active.length===1) start=active[0].startTime;
    }
    let hints=null, hintIndex=0;
    let cues=track?.cues;
    let index=cues?firstAfter(cues,time):0;
    STATE.timeline=cues?.length?'native':'dom';
    if (cues?.length) {
      const item=cues[index-1];
      if (item && time<item.endTime && (matchesCue(dom,cues,index-1,true) ||
          (active.length<=1 && (!dom || (!changedDom && STATE.session.active?.end<=time && STATE.session.active.text===dom))))) {
        text=cueText(item);
        key=item.startTime+'|'+text;
        start=item.startTime;end=item.endTime;
      }
      clock(item,cues[index],time);
    } else if (STATE.resourceCues.length) {
      const resource=STATE.resourceCues;
      const next=firstAfter(resource,time);
      const current=resource[next-1];
      if (current && time<current.endTime && matchesCue(dom,resource,next-1,STATE.resourceConfirmed)) {
        STATE.resourceConfirmed=true;
      } else if (changedDom && dom && STATE.resourceConfirmed) {
        // The player's text and the media clock can cross a boundary a frame apart.
        // An unrelated line must still take over immediately on a language switch.
        const justBehind=current && time-current.startTime<0.32 && matchesCue(dom,resource,next-2,true);
        const justAhead=resource[next] && resource[next].startTime-time<0.32 && matchesCue(dom,resource,next,true);
        if (!justBehind && !justAhead) {
          STATE.resourceConfirmed=false;
          clearTimeout(STATE.clockTimer);
        }
      }
      if (STATE.resourceConfirmed) {
        STATE.timeline='timedtext';
        cues=resource;index=next;
        if (current && time<current.endTime) {
          text=cueText(current);
          key=current.startTime+'|'+text;
          start=current.startTime;end=current.endTime;
        } else {text='';key='';}
        clock(current,resource[next],time);
      } else {
        hints=resource;hintIndex=Math.max(0,next-1);
      }
    }
    const s=STATE.session;
    recoverSkipped(cues,index,time);
    if (!text) {
      if (s.active && !STATE.hideTimer) {
        // A rolling caption window is often cleared and rebuilt in separate frames.
        // Preserve one live row only through that short gap.
        const delay=s.active.end==null?145:0;
        STATE.hideTimer=setTimeout(()=>{
          STATE.hideTimer=0;
          if (s!==STATE.session) return;
          endRow(s);
          STATE.overlay?.classList.remove('imt-yt-show','imt-yt-partial');
          swapText(STATE.srcEl,'');
          swapText(STATE.dstEl,'');
        },delay);
      }
      prefetch(cues?.length?cues:hints,cues?.length?index:hintIndex,time);
      return;
    }
    clearTimeout(STATE.hideTimer);
    STATE.hideTimer=0;
    const old=s.active;
    if (old?.text===text && (old.key===key || old.key===text || key===text)) {
      old.start=start;
      old.key=key;
      old.end=end;
    }
    if (key!==old?.key) {
      if (old && (old.key===old.text || (start!=null && start===old.start)) && extendsLine(old.text,text)) {
        old.start=start;
        grow(s,old,text,key,end);
      } else {
        endRow(s);
        const row=addRow(text,key,time);
        if (Number.isFinite(start)) row.time=start;
        row.start=start;
        row.end=end;
        s.active=row;
        if (!s.cache.has(text)) {
          swapText(STATE.srcEl,text);
          swapText(STATE.dstEl,'');
          STATE.overlay.classList.remove('imt-yt-empty','imt-yt-partial');
        }
        STATE.overlay.classList.add('imt-yt-show');
        submit(s,row);
      }
    }
    prefetch(cues?.length?cues:hints,cues?.length?index:hintIndex,time);
  }

  function onSeek() {
    // Discard pending deliveries but reuse translations already completed for this video.
    STATE.staleDom=STATE.lastDom;
    reset(true);
    STATE.session.seeked=true;
  }
  function onPlay() { read(); }
  function onPause() { clearTimeout(STATE.clockTimer); }
  function mediaEvents(video,add) {
    const method=add?'addEventListener':'removeEventListener';
    video?.[method]('seeking',onSeek);
    video?.[method]('seeked',read);
    video?.[method]('ratechange',read);
    video?.[method]('loadedmetadata',read);
    video?.[method]('ended',read);
    video?.[method]('play',onPlay);
    video?.[method]('pause',onPause);
    video?.textTracks?.[method]?.('change',read);
    video?.textTracks?.[method]?.('addtrack',read);
  }

  const containerSelector='.ytp-caption-window-container, .caption-window-container';
  function findPlayer() {
    if (location.pathname.startsWith('/shorts/')) {
      const active = document.querySelector('ytd-reel-video-renderer[is-active]');
      return active?.querySelector('#shorts-player, #movie_player') ||
        document.querySelector('#shorts-player') || document.querySelector('#movie_player');
    }
    return document.querySelector('#movie_player');
  }
  function videoKey() {
    const url=new URL(location.href);
    return url.pathname+'|'+(url.searchParams.get('v')||'');
  }
  function bind() {
    if (!g.document || !STATE.want) return;
    const player=findPlayer();
    if (!player) {
      if (STATE.player) {
        mediaEvents(STATE.video,false); setTrack(null); reset();
        STATE.player.classList.remove('imt-yt-hide-native');
        STATE.overlay?.remove();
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
      STATE.overlay?.remove();
      STATE.resizeObserver?.disconnect();
      ensureOverlay(player);
      STATE.resizeObserver?.observe(player);
      if (STATE.on) reset(true);
      STATE.ccTried=false;
    }
    const video=player.querySelector('video');
    const key=videoKey();
    const newRoute=STATE.url!==key;
    if (video!==STATE.video || newRoute) {
      STATE.staleDom=STATE.captionNode && player.contains(STATE.captionNode) ? STATE.lastDom : '';
      STATE.staleTrackCue=newRoute && video===STATE.video ? STATE.track?.cues?.[0] : null;
      STATE.ccTried=false;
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
        STATE.captionObserver=new MutationObserver(()=>{
          // A repeated phrase may genuinely be the first caption after the seek.
          STATE.staleDom='';
          read();
        });
        STATE.captionObserver.observe(node,{childList:true,subtree:true,characterData:true});
      }
    }
    STATE.on=true;
    const button=player.querySelector('.ytp-subtitles-button');
    if (playerChanged || button!==STATE.ccButton) {
      STATE.ccTried=false;
      STATE.ccButton=button;
      STATE.classObserver?.disconnect();
      STATE.classObserver=new MutationObserver(read);
      STATE.classObserver.observe(player,{attributes:true,attributeFilter:['class']});
      if (button) STATE.classObserver.observe(button,{attributes:true,
        attributeFilter:['aria-pressed','aria-disabled','disabled','hidden','style']});
    }
    read();
  }

  const relevant='#movie_player, #shorts-player, video, '+containerSelector+', .ytp-subtitles-button';
  function structure(records) {
    if (STATE.on && !STATE.overlay?.isConnected) {bind();return;}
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
    STATE.lastDom=STATE.staleDom='';
    STATE.staleTrackCue=null;
    STATE.playerObserver?.disconnect();
    STATE.classObserver?.disconnect();
    STATE.captionObserver?.disconnect();
    STATE.resizeObserver?.disconnect();
    mediaEvents(STATE.video,false); setTrack(null);
    STATE.player?.classList.remove('imt-yt-hide-native');
    STATE.overlay?.remove();
    STATE.video=STATE.player=STATE.overlay=STATE.srcEl=STATE.dstEl=STATE.captionNode=STATE.ccButton=null;
    STATE.wasAd=false;
  }

  let userToggled=false;
  function status() {
    if (!STATE.want) return 'off';
    if (!STATE.on) return 'waiting-player';
    if (STATE.wasAd) return 'ad';
    if (STATE.ccButton?.getAttribute('aria-pressed')==='false') return 'cc-off';
    const active=STATE.session.active;
    if (!active) return 'waiting-caption';
    if (active.error) return 'error';
    return active.shown?'ready':active.painted?'growing':'translating';
  }
  function toggle(force) {
    userToggled=true;
    if (typeof force==='boolean'?force:!STATE.want) enable();
    else disable();
    return STATE.on;
  }
  NS.yt={
    toggle,enable,disable,
    clearCache(){ reset();read(); },
    seekCaption(id){
      const row=STATE.session?.review.find(r=>r.id===id);
      if (!canJump(row)) return false;
      try { STATE.video.currentTime=row.time; return true; }
      catch { return false; }
    },
    getState(includeReview=false){
      const s=STATE.session;
      return {ytWanted:STATE.want,ytEnabled:STATE.on,ytAvailable:!!STATE.player,
        ytIssue:s?.issue||'',ytBlocked:!!s?.blocked,ytStatus:status(),ytTimeline:STATE.timeline,ytReviewCount:s?.review.length||0,
        ...(includeReview && s ? {ytReview:reviewRows(s)} : {}),
        ytDelivery:STATE.lastDelivery,ytCount:s?.observed||0,ytShown:s?.shown||0,ytPartial:s?.partial||0,ytMissed:s?.missed||0,
        ytTranslated:s?.translated||0,ytFailed:s?.failed||0};
    },
    refresh(){STATE.settings=NS.store.value;applyLayout();}
  };
  NS.store.watch((next,changes={})=>{
    const changed=settings().allowFallback!==next.allowFallback ||
      JSON.stringify(NS.configForRequest(settings()))!==JSON.stringify(NS.configForRequest(next)) ||
      (next.provider==='openai' && (changes.imtModelKeyGeneration || changes.openaiKeyChanged)) ||
      (next.provider==='transmart' && changes.transmartClientKeyChanged);
    const pause=STATE.want && g.IMT_PAUSE_TRANSLATION?.(STATE.settings,next,changes);
    STATE.settings=next;
    if (pause) {
      toggle(false);
      return;
    }
    if (STATE.on) {
      if (changed) reset();

      applyLayout();read();
    }
  });
  function navigate() {
    const embed=location.pathname.startsWith('/embed/');
    const watch=location.pathname==='/watch' || location.pathname.startsWith('/shorts/') || embed;
    if (STATE.url!==videoKey() && STATE.want) {
      if (watch) bind();
      else disable();
    }
    else if (watch && g===g.top && !userToggled && ytCfg().autoStart!==false) enable();
  }
  document.addEventListener('yt-navigate-finish',navigate);
  NS.store.load().then(s=>{STATE.settings=s;navigate();}).catch(()=>{});
})(window);
