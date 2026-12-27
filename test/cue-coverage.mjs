// Use the real adapters with local HTTP responses; never access a user's API credentials.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {PROVIDERS} from '../src/providers.js';
const {JSDOM}=createRequire(import.meta.url)('jsdom');
globalThis.chrome = {storage:{local:{get:async()=>({transmartClientKey:'fixture'})}}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const root=path.resolve('.');
const baseline=process.argv[2] ? path.resolve(process.argv[2]) : null;
const files=['shared/defaults.js','content/youtube.js'];
async function code(dir) {return Promise.all(files.map(f=>readFile(path.join(dir,'src',f),'utf8')));}
const [current,previous]=await Promise.all([code(root),baseline?code(baseline):null]);
const translated=text=>'译 '+text;
globalThis.fetch=async (url,init)=>{
  const u=String(url);
  if (u.includes('bing.com/translator')) return new Response('params_AbusePreventionHelper = [1,"fixture",3600000]; IG:"fixture"');
  if (u.includes('/ttranslatev3')) {await sleep(92);return Response.json([{translations:[{text:translated(new URLSearchParams(init.body).get('text'))}]}]);}
  if (u.includes('transmart.qq.com')) {await sleep(68);return Response.json({auto_translation:JSON.parse(init.body).source.text_list.map(translated)});}
  if (u.endsWith('/chat/completions')) {
    await sleep(140);
    const texts=JSON.parse(JSON.parse(init.body).messages[1].content);
    return Response.json({choices:[{message:{content:JSON.stringify({t:texts.map(translated)})}}]});
  }
  throw Error('Unexpected URL');
};

function fixture(src,{provider='bing',rate=1,autoStart=true}={}) {
  const dom=new JSDOM('<div id="movie_player"><video></video><div class="ytp-caption-window-container"><span class="ytp-caption-segment"></span></div></div>',
    {url:'https://www.youtube.com/watch?v=fixture',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document,v=d.querySelector('video'),seg=d.querySelector('span');
  w.matchMedia=()=>({matches:true});
  Object.defineProperty(seg,'offsetParent',{value:seg.parentElement});
  w.eval(src[0]);
  const settings=w.IMT_MERGE(w.IMT_DEFAULTS,{provider,youtube:{autoStart,autoEnableCC:false}});
  let paused=false,holds=0,mediaTime=0,requests=0;
  Object.defineProperties(v,{currentTime:{get:()=>mediaTime},playbackRate:{get:()=>rate},paused:{get:()=>paused}});
  v.pause=()=>{if(!paused){holds++;paused=true;v.dispatchEvent(new w.Event('pause'));}};
  v.play=async()=>{paused=false;v.dispatchEvent(new w.Event('play'));};
  w.__IMT__={
    util:{isYouTube:()=>true,collapse:x=>String(x??'').replace(/\s+/g,' ').trim()},
    store:{value:settings,load:async()=>settings,watch(){}},configForRequest:()=>({provider}),
    async bg({texts}) {
      requests++;
      const results=await PROVIDERS[provider].translate(texts,'zh-CN',{apiKey:'fixture',baseUrl:'https://adapter.test/v1',model:'fixture'},new AbortController().signal);
      return {ok:true,results,provider,cached:0};
    }
  };
  return {w,d,v,seg,boot:()=>w.eval(src[1]),setTime:t=>{mediaTime=t;},
    get paused(){return paused;},get holds(){return holds;},get requests(){return requests;},
    close(){w.__IMT__?.yt?.disable();dom.window.close();}};
}

async function playback(provider,rate,withTimeline,lead=0) {
  const f=fixture(current,{provider,rate});
  const {w,d,v,seg}=f;
  const cues=Array.from({length:10},(_,i)=>({text:'Sentence '+(i+1),startTime:lead*rate/1000+i*0.36,endTime:lead*rate/1000+(i+1)*0.36}));
  const track=new w.EventTarget();
  Object.assign(track,{cues,activeCues:[cues[0]],mode:'showing',kind:'captions'});
  if (withTimeline) Object.defineProperty(v,'textTracks',{value:[track]});
  const seen=new Set(), observed=new Set();
  // Construct all parallel jsdom fixtures before starting the playback clocks.
  await Promise.resolve();
  let media=0,index=lead?-1:0,previousWall=performance.now();
  seg.textContent=lead?'':cues[0].text;
  if (lead) track.activeCues=[];
  const started=previousWall;
  f.boot();
  const limit=started+20000;
  try {
    while (media<cues.at(-1).endTime) {
      await sleep(8);
      const now=performance.now();
      if (now>limit) throw Error('Unexpected permanent hold '+JSON.stringify(w.__IMT__.yt.getState()));
      const dst=d.querySelector('.imt-yt-dst')?.textContent;
      if (index>=0 && dst===translated(cues[index].text)) seen.add(index);
      if (!f.paused) media+=(now-previousWall)/1000*rate;
      previousWall=now;f.setTime(media);
      const next=Math.max(-1,Math.min(cues.length-1,Math.floor((media-cues[0].startTime)/0.36)));
      if (next!==index) {
        index=next;track.activeCues=[cues[index]];
        seg.textContent=cues[index].text;
        if (withTimeline) track.dispatchEvent(new w.Event('cuechange'));
      }
      if (dst) observed.add(dst);
    }
    for(let retry=0;retry<200 && w.__IMT__.yt.getState().ytTranslated<10;retry++) await sleep(10);
    const stats=w.__IMT__.yt.getState();
    assert.equal(stats.ytCount,10);assert.equal(stats.ytTranslated,10);
    assert.equal(f.holds,0,'plugin paused the video');
    if (lead && withTimeline) assert.equal(seen.size,10);
    assert.ok(stats.ytShown>=seen.size);
    return {provider,rate,mode:withTimeline?'track':'DOM',lead,translated:stats.ytTranslated,onTime:seen.size,first:seen.has(0),holds:f.holds};
  } finally {f.close();}
}

// Virtual elapsed time, real shipped observer and real selector calls.
async function idle(src) {
  const f=fixture(src,{autoStart:false}),{w,seg}=f;
  let now=0,id=0,reads=0;const timers=new Map();
  function add(fn,ms,repeat){const n=++id;timers.set(n,{fn,at:now+ms,ms,repeat});return n;}
  w.setTimeout=(fn,ms=0)=>add(fn,ms,false);w.setInterval=(fn,ms)=>add(fn,ms,true);
  w.clearInterval=w.clearTimeout=n=>timers.delete(n);
  const box=seg.parentElement,query=box.querySelectorAll.bind(box);
  box.querySelectorAll=s=>{if(s==='.ytp-caption-segment')reads++;return query(s);};
  seg.textContent='Paused subtitle';
  f.v.pause();
  f.boot();await Promise.resolve();w.__IMT__.yt.toggle(true);
  await Promise.resolve();
  for(;;){
    const next=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next || next[1].at>1800000)break;
    const [key,t]=next;now=t.at;
    if(t.repeat)t.at+=t.ms;else timers.delete(key);
    t.fn();
  }
  f.close();return reads;
}
const oldReads=previous?await idle(previous):null,newReads=await idle(current);
console.log('Paused for 30 minutes, source DOM reads:',{oldReads,newReads});
assert.ok((oldReads===null || oldReads>=1800) && newReads===1);
for (const provider of ['transmart','bing','openai']) {
  const reports=await Promise.all([0.5,1,1.5,2,3].map(rate=>playback(provider,rate,true,350)));
  console.log(JSON.stringify(reports));
}
const domReports=await Promise.all(['transmart','bing','openai'].map(provider=>playback(provider,3,false)));
console.log('DOM-only cold path',JSON.stringify(domReports));

async function resourceRoute() {
  const f=fixture(current,{provider:'bing',autoStart:false});
  const {w,seg}=f;
  let listen;let count=0;
  const cues=Array.from({length:5},(_,i)=>({tStartMs:i*1000,dDurationMs:1000,segs:[{utf8:'Track cue '+i}]}));
  w.PerformanceObserver=class {constructor(fn){listen=fn;}observe(){}disconnect(){}};
  w.fetch=async()=>{count++;return Response.json({events:cues});};
  w.eval(await readFile(path.join(root,'src/content/caption-track.js'),'utf8'));
  f.v.pause();
  seg.textContent='Track cue 0';
  f.boot();w.__IMT__.yt.toggle(true);
  const entry=v=>({name:'https://www.youtube.com/api/timedtext?v='+v,initiatorType:'xmlhttprequest'});
  listen({getEntries:()=>[entry('other'),entry('fixture'),entry('fixture')]});
  await sleep(500);
  assert.equal(count,1);
  f.setTime(3.2);
  seg.textContent='Track cue 3';await sleep(50);
  const stats=w.__IMT__.yt.getState();
  assert.equal(stats.ytCount,4);assert.equal(stats.ytTranslated,4);assert.equal(stats.ytMissed,2);
  f.close();
}
await resourceRoute();
console.log('Cold track at 3x',JSON.stringify(await Promise.all(['transmart','bing','openai'].map(p=>playback(p,3,true)))));

async function overload() {
  const f=fixture(current,{autoStart:false,strict:false});
  const {w,seg}=f;
  let rejectOne=true;
  w.__IMT__.bg=async msg=>{
    await sleep(msg.texts.includes('cue 0')?180:80);
    return {ok:true,results:msg.texts.map(t=>rejectOne && t==='cue 3'?'':translated(t))};
  };
  try {
    f.boot();w.__IMT__.yt.toggle(true);
    for(let i=0;i<12;i++){seg.textContent='cue '+i;await sleep(12);}
    await sleep(2000);
    let s=w.__IMT__.yt.getState();
    assert.equal(s.ytCount,12);assert.equal(s.ytTranslated,11);assert.equal(s.ytFailed,1);
    assert.ok(s.ytShown<12 && s.ytMissed>0);
    console.log('PASS timed resource selection, missed-boundary accounting, failures and continuous playback');
  }finally{f.close();}
}
await overload();

