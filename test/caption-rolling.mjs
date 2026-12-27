// Replay the same DOM mutations and network timing against an unpacked extension.
// An optional old extension root + --baseline prints the comparison without asserting.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';
const root=path.resolve(process.argv[2] || '.');
const load=name=>readFile(path.join(root,name),'utf8');
const [defaults,resource,code,manifest]=await Promise.all([
  'src/shared/defaults.js','src/content/caption-track.js','src/content/youtube.js','manifest.json'
].map(load));
const baseline=process.argv.includes('--baseline');
const version=JSON.parse(manifest).version;
const tr=t=>'译 '+t;
const settle=()=>new Promise(r=>setImmediate(r));

async function fixture({rate=1, latency=120, native, autoEnableCC=false, provider='bing',error='', fail=()=>false}={}) {
  const html='<div id="movie_player"><video></video><button class="ytp-subtitles-button" aria-pressed="true"></button>'+
    '<div class="ytp-caption-window-container"></div></div>';
  const {window:w}=new JSDOM(html,{url:'https://www.youtube.com/watch?v=fixture',runScripts:'outside-only'});
  const d=w.document,v=d.querySelector('video'),box=d.querySelector('.ytp-caption-window-container');
  const timers=new Map(), requests=[], changes=[];
  let now=0,seq=0,animations=0,listener,body,peak=0,pending=0;
  Object.defineProperties(v,{
    currentTime:{get:()=>now*rate/1000},paused:{value:false},playbackRate:{value:rate}
  });
  if(native) Object.defineProperty(v,'textTracks',{value:[{kind:'captions',mode:'showing',cues:native,activeCues:[]}]});
  Object.defineProperty(w.HTMLElement.prototype,'offsetParent',{get(){return this.parentElement;}});
  w.matchMedia=()=>({matches:false});
  w.HTMLElement.prototype.animate=()=>{animations++;};
  w.performance.now=()=>now;
  w.setTimeout=(fn,ms=0)=>{timers.set(++seq,{fn,at:now+ms});return seq;};
  w.clearTimeout=id=>timers.delete(id);
  async function advance(ms) {
    await settle();
    const end=now+ms;
    for(let i=0;i<500;i++){
      const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next || next[1].at>end){now=end;return;}
      timers.delete(next[0]);now=next[1].at;next[1].fn();await settle();
    }
    throw Error('Unexpected timer loop');
  }
  w.PerformanceObserver=class {constructor(fn){listener=fn;}observe(){}disconnect(){}};
  w.fetch=async()=>({ok:true,text:async()=>body});
  w.eval(defaults);
  const settings=w.IMT_MERGE(w.IMT_DEFAULTS,{provider,youtube:{autoStart:false,autoEnableCC}});
  const ns=w.__IMT__={
    util:{isYouTube:()=>true,collapse:t=>String(t??'').replace(/\s+/g,' ').trim()},
    store:{value:settings,load:async()=>settings,watch(){}},configForRequest:()=>({provider}),
    async bg({texts}){
      requests.push(...texts);peak=Math.max(peak,++pending);
      await new Promise(r=>w.setTimeout(r,typeof latency==='function'?latency(texts[0]):latency));
      pending--;
      if(error)return {ok:false,error};
      return {ok:true,results:texts.map(t=>fail(t)?'':tr(t))};
    }
  };
  w.eval(resource);w.eval(code);await settle();ns.yt.toggle(true);
  const src=()=>d.querySelector('.imt-yt-src')?.textContent||'';
  const dst=()=>d.querySelector('.imt-yt-dst')?.textContent||'';
  const observer=new w.MutationObserver(()=>changes.push({at:now,src:src(),dst:dst()}));
  observer.observe(d.querySelector('.imt-yt-inner'),{subtree:true,childList:true,characterData:true});
  return {w,d,v,box,src,dst,requests,changes,advance,state:()=>ns.yt.getState(),
    get animations(){return animations;},get peak(){return peak;},
    async set(...lines){
      box.replaceChildren(...lines.map(t=>{
        const el=d.createElement('span');el.className='caption-visual-line';
        for(const word of [].concat(t)){
          const part=d.createElement('span');part.className='ytp-caption-segment';
          part.textContent=word;el.appendChild(part);
        }
        return el;
      }));await settle();
    },
    async track(data,lang='en'){
      body=typeof data==='string'?data:JSON.stringify(data);
      listener({getEntries:()=>[{name:'https://www.youtube.com/api/timedtext?v=fixture&lang='+lang,
        initiatorType:'xmlhttprequest'}]});await settle();
    },
    close(){observer.disconnect();ns.yt.disable();w.close();}
  };
}

const phrases=[
  'Language comes in waves','Today we start slowly','Each word arrives separately','Another sentence follows here',
  'Sometimes words arrive early','Then the screen scrolls','Finally we finish together','Thanks for listening today'
];
const cues=phrases.map((text,i)=>({text,startTime:i*1.2,endTime:(i+1)*1.2}));
const events=cues.map(c=>({tStartMs:Math.round(c.startTime*1000),dDurationMs:1800,segs:[{utf8:c.text}]}));
async function rolling(rate,mode='timedtext') {
  const f=await fixture({rate,latency:210,native:mode==='native'?cues:null});
  let exact=0,confirmed=0;
  try {
    await f.set(phrases[0]);
    if(mode==='timedtext')await f.track({events});
    for(const [i,text] of phrases.entries()){
      const words=text.split(' ');
      for(let n=1;n<=4;n++){
        if(i)await f.set(phrases[i-1],words.slice(0,n).join(' '));
        await f.advance(300/rate);
      }
      if(f.dst()===tr(text))exact++;
      if(f.state().ytTimeline===mode)confirmed++;
    }
    return {version,mode,rate,exact,confirmed,observed:f.state().ytCount,requests:f.requests.length};
  } finally {f.close();}
}
async function grow(interval,latency) {
  const f=await fixture({latency});
  const words='This short sentence will keep growing with every single word on screen.'.split(' ');
  let blanks=0,first=null;
  try {
    for(let n=1;n<=words.length;n++){
      await f.set(words.slice(0,n).join(' '));await f.advance(interval);
    }
    await f.advance(650);
    for(const c of f.changes){
      if(c.dst) first??=c.at;
      else if(first!==null) blanks++;
    }
    return {version,interval,latency,first,blanks,animations:f.animations,observed:f.state().ytCount,
      requests:f.requests.length,full:f.dst()===tr(words.join(' ')),peak:f.peak};
  } finally {f.close();}
}
const tests=await Promise.all([rolling(1),rolling(2),rolling(3),rolling(3,'native'),grow(145,90),grow(70,240)]);
console.log(JSON.stringify(tests));
if (baseline) process.exit(0);
for(const r of tests.slice(0,4)){
  assert.equal(r.exact,phrases.length);assert.equal(r.confirmed,phrases.length);
  assert.equal(r.observed,phrases.length);assert.equal(r.requests,phrases.length);
}
for(const r of tests.slice(4)){
  assert.equal(r.observed,1);assert.ok(r.peak<=2 && r.requests<=6);
  assert.ok(r.first!==null && r.first<600);assert.equal(r.blanks,0);assert.equal(r.animations,0);assert.ok(r.full);
}

// A late reply may provide a compatible prefix, but never undo a newer answer.
{
  const f=await fixture({latency:t=>t==='We can'?720:55});
  try {
    await f.set('We can');await f.advance(60);
    await f.set('We can hear');await f.advance(400);
    assert.equal(f.dst(),tr('We can hear'));
    await f.set();await f.advance(52);
    await f.set('We can hear this.');await f.advance(450);
    assert.equal(f.state().ytCount,1);assert.equal(f.state().ytShown,1);
    assert.equal(f.dst(),tr('We can hear this.'));
    assert.equal(f.changes.filter(c=>c.at>=445 && !c.dst).length,0);
    await f.set('Go');await f.advance(80);await f.set('Gone');
    assert.equal(f.dst(),'');await f.advance(80);
    assert.equal(f.dst(),tr('Gone'));
    await f.set('We can');await f.advance(60);await f.set('We cannot');
    assert.equal(f.dst(),'');await f.advance(80);
    assert.equal(f.dst(),tr('We cannot'));
    await f.set(['very','very','good','!']);await f.advance(70);
    assert.equal(f.dst(),tr('very very good!'));
    await f.set();await f.advance(260);
    assert.ok(!f.d.querySelector('.imt-yt-show'));assert.equal(f.dst(),'');
  } finally {f.close();}
}

// Avoid racing stale partial results, retry timers and SPA navigation.
{
  const f=await fixture({latency:90,fail:t=>t==='Try'});
  try {
    await f.set('Try');await f.advance(125);
    await f.set('Try this.');await f.advance(500);
    assert.equal(f.requests.filter(x=>x==='Try').length,1);
    assert.equal(f.dst(),tr('Try this.'));
    await f.set('Another');await f.advance(100);await f.set('Another sentence');
    assert.equal(f.state().ytStatus,'growing');
    await f.set('Next topic');await f.advance(100);
    assert.equal(f.state().ytPartial,1);assert.equal(f.state().ytMissed,0);
    assert.equal(f.state().ytShown,2);
    await f.set('Next topic here');await f.advance(40);
    f.v.dispatchEvent(new f.w.Event('seeking'));await f.advance(400);
    assert.equal(f.dst(),'');assert.ok(!f.requests.includes('Next topic here'));
    await f.set('Original');await f.advance(20);await f.set('Original language');
    f.w.history.pushState({},'', '/watch?v=other');
    f.d.dispatchEvent(new f.w.Event('yt-navigate-finish'));
    await f.advance(400);assert.equal(f.dst(),'');
    await f.set('New video');await f.advance(90);assert.equal(f.dst(),tr('New video'));
    f.d.querySelector('.imt-yt').remove();await f.advance(20);
    assert.equal(f.d.querySelectorAll('.imt-yt').length,1);
    assert.equal(f.dst(),tr('New video'));
  } finally {f.close();}
}

// Same time anchor growing in place and legitimately repeated cues with new timestamps.
{
  const native=[{startTime:0,endTime:0.6,text:'你好'}];
  const f=await fixture({latency:85,native});
  try {
    await f.set('你好');await f.advance(100);
    native[0].text='你好世界';await f.set(['你','好','世界']);
    assert.equal(f.dst(),tr('你好'));
    await f.advance(180);assert.equal(f.dst(),tr('你好世界'));
    assert.equal(f.state().ytCount,1);
    native.push({startTime:0.6,endTime:1.4,text:'你好世界'});
    await f.advance(420);
    assert.equal(f.state().ytCount,2);assert.equal(f.state().ytShown,2);
    assert.equal(f.requests.length,2);
  } finally {f.close();}
}

// Rolling tail, explicit appends, line breaks, changed language and VTT escaping.
{
  const f=await fixture({latency:65});
  try {
    const event=(tStartMs,utf8,aAppend=0)=>({tStartMs,dDurationMs:1200,segs:[{utf8}],wWinId:3,aAppend});
    await f.set('Some words');
    await f.track({events:[event(0,'Some words'),event(350,' are repeated',1),
      event(900,'\n',1),event(1000,'The next line')]});
    await f.advance(200);assert.equal(f.dst(),tr('Some words are repeated'));
    await f.advance(805);await f.set('are repeated','The');
    assert.equal(f.state().ytTimeline,'timedtext');
    assert.equal(f.dst(),tr('The next line'));
    await f.set('Une autre langue');await f.advance(100);
    assert.equal(f.state().ytTimeline,'dom');
    assert.equal(f.dst(),tr('Une autre langue'));
    await f.set('A & B');
    await f.track('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<c>A &amp; B</c> now\n','fr');
    await f.advance(100);assert.equal(f.dst(),tr('A & B now'));
  } finally {f.close();}
}

// CC may be disabled at insertion. Enable once when available and honor manual off.
{
  const f=await fixture({autoEnableCC:true});
  try {
    let clicks=0;
    const cc=f.d.createElement('button');cc.className='ytp-subtitles-button';cc.disabled=true;
    cc.setAttribute('aria-pressed','false');
    cc.onclick=()=>{clicks++;cc.setAttribute('aria-pressed','true');};
    f.d.querySelector('button').replaceWith(cc);await f.advance(0);assert.equal(clicks,0);
    cc.disabled=false;await f.advance(0);assert.equal(clicks,1);
    await f.set('Respond once');await f.advance(150);
    assert.equal(f.dst(),tr('Respond once'));
    cc.setAttribute('aria-pressed','false');await f.advance(0);
    assert.equal(f.dst(),'');assert.equal(clicks,1);
  } finally {f.close();}
}
console.log('PASS out-of-order delivery, gaps, corrections, partial counts, retry, seek, navigation, overlay recovery, CJK, append, VTT, CC');

// Late replies can be reviewed without sending again or inserting into the next line.
{
  const f=await fixture({latency:190});
  try {
    const yt=f.w.__IMT__.yt;
    for(let n=0;n<15;n++) {
      await f.set('Rapid line '+n);await f.advance(112);
    }
    await f.advance(430);
    assert.equal(f.dst(),tr('Rapid line 14'));
    assert.equal(f.state().ytMissed,14);
    assert.equal(f.state().ytReviewCount,12);
    assert.equal(f.state().ytReview,undefined);
    const rows=yt.getState(true).ytReview;
    assert.equal(rows.length,12);assert.equal(rows[0].source,'Rapid line 13');
    assert.ok(rows.every(row=>row.translation===tr(row.source) && !row.pending && !row.partial));
    assert.equal(f.requests.length,15);
    assert.equal(yt.seekCaption(rows[0].id),false);
    f.v.dispatchEvent(new f.w.Event('seeking'));
    assert.equal(f.state().ytReviewCount,0);
    assert.equal(yt.seekCaption(rows[0].id),false);
  } finally {f.close();}
}
console.log('PASS last 12 late replies, no review traffic, stale jump rejected');

// An unpunctuated last word often disappears before the coalescing timer runs.
{
  const f=await fixture({latency:90});
  try {
    await f.set('Our');await f.advance(110);
    await f.set('Our final words');await f.advance(55);
    await f.set('Different speaker');await f.advance(130);
    assert.equal(f.dst(),tr('Different speaker'));
    const yt=f.w.__IMT__.yt;
    const review=yt.getState(true).ytReview;
    assert.equal(f.state().ytPartial,1);assert.equal(f.state().ytMissed,0);
    assert.equal(review[0].translation,tr('Our final words'));
    assert.equal(review[0].partial,false);
    assert.equal(f.requests.filter(x=>x==='Our final words').length,1);
    assert.ok(f.requests.indexOf('Different speaker')<f.requests.indexOf('Our final words'));
    f.d.querySelector('button').setAttribute('aria-pressed','false');
    await f.advance(0);assert.equal(yt.getState(true).ytReview.length,0);
  } finally {f.close();}
}
console.log('PASS trailing word restored in review behind live captions, CC-off cleanup');

if(!baseline){
  const f=await fixture({provider:'openai'});
  try{
    const line='Stop, Jimmyyy!';
    await f.set(['\u200b',line,'\u200b'],['\u200b',line,'\u200b']);
    await f.advance(500);
    assert.equal(f.src(),line);
    assert.deepEqual(f.requests,[line]);
    await f.set(['\u200b','Go','Go','\u200b']);await f.advance(350);
    assert.equal(f.src(),'Go Go');
  }finally{f.close();}
  const blocked=await fixture({provider:'openai',error:'HTTP 402 private-text'});
  try{
    await blocked.set('One.');await blocked.advance(1800);
    await blocked.set('Two.');await blocked.advance(1800);
    assert.equal(blocked.requests.length,1);
    assert.equal(blocked.state().ytBlocked,true);
    assert.equal(blocked.state().ytIssue,'HTTP 402 · 检查账户余额');
  }finally{blocked.close();}
  console.log('PASS mirrored caption cleanup, real repeats, stopped billing errors');
}
