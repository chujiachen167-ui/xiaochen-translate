// Chrome runs the unpacked extension, a real 3x media clock, local subtitle
// resources and a delayed loopback translator. No credentials or network services.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'node:http';
const root=path.resolve(process.env.IMT_EXT_ROOT||'.');
const profile=await mkdtemp(path.join(process.env.IMT_PROFILE_ROOT||os.tmpdir(),'imt-yt-'));
const calls=[],errors=[];
const server=createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Headers','*');
  if(req.method==='OPTIONS')return res.end();
  if(req.method!=='POST')return res.writeHead(404).end();
  let body='';
  for await(const data of req)body+=data;
  const lines=JSON.parse(JSON.parse(body).messages[1].content);
  calls.push(...lines);
  await new Promise(r=>setTimeout(r,155));
  res.setHeader('Content-Type','application/json');
  const t=lines.map(line=>'译 '+line);
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({t})}}]}));
});
const words='This is a long example where the words arrive one by one.'.split(' ');
const lines=['Welcome to the lesson','Every word grows slowly','English captions roll up','One new line appears',
  'Some words are repeated','Others disappear completely','The clock keeps moving','That was our test'];
const events=lines.map((t,i)=>({tStartMs:1200*i,dDurationMs:1800,segs:[{utf8:t}]}));
const html='<!doctype html><meta charset="utf-8"><title>Local rolling CC</title>'+
  '<div id="movie_player" style="position:relative;background:#101010;width:900px;height:510px">'+
  '<video muted></video><button class="ytp-subtitles-button" aria-pressed="true"></button>'+
  '<div class="ytp-caption-window-container"></div></div>';
const url='https://www.youtube.com/watch?v=';
let ctx;
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  ctx=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,viewport:{width:1140,height:780},ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-background-networking',
      '--mute-audio','--disable-sync','--disable-renderer-backgrounding','--autoplay-policy=no-user-gesture-required']
  });
  ctx.setDefaultTimeout(8000);
  await ctx.route(/^https?:/,r=>{
    const u=new URL(r.request().url());
    if(u.origin===origin)return r.continue();
    if(u.hostname==='www.youtube.com' && u.pathname==='/api/timedtext')return r.fulfill({json:{events}});
    if(u.hostname==='www.youtube.com' && u.pathname==='/watch')return r.fulfill({contentType:'text/html',body:html});
    return r.abort();
  });
  const cd=await ctx.browser().newBrowserCDPSession();
  const {id}=await cd.send('Extensions.loadUnpacked',{path:root});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const version=await worker.evaluate(async base=>{
    await chrome.storage.sync.set({provider:'openai',targetLang:'zh-CN',allowFallback:false,
      openai:{model:'fixture',baseUrl:base+'/v1'},youtube:{autoStart:true,autoEnableCC:true,hideNative:true}});
    return chrome.runtime.getManifest().version;
  },origin);
  const state=()=>worker.evaluate(async()=>{
    const tab=(await chrome.tabs.query({})).find(t=>t.url?.startsWith('https://www.youtube.com/'));
    const s=await chrome.tabs.sendMessage(tab.id,{type:'imt:get-state'});
    return {timeline:s.ytTimeline,observed:s.ytCount,shown:s.ytShown,missed:s.ytMissed,status:s.ytStatus};
  });
  const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{
    window.loadMedia=async()=>{
      const wav=new Uint8Array(44+8000*12);
      const header=new DataView(wav.buffer);
      for(const [i,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])wav.set(new TextEncoder().encode(s),i);
      for(const [i,n] of [[4,wav.length-8],[16,16],[24,8000],[28,8000],[40,wav.length-44]])header.setUint32(i,n,true);
      for(const [i,n] of [[20,1],[22,1],[32,1],[34,8]])header.setUint16(i,n,true);
      wav.fill(128,44);
      const v=document.querySelector('video');v.muted=true;
      v.src=URL.createObjectURL(new Blob([wav],{type:'audio/wav'}));
      await new Promise((r,j)=>{v.onloadedmetadata=r;v.onerror=j;});
    };
    window.caption=(...lines)=>{
      const box=document.querySelector('.ytp-caption-window-container');
      box.replaceChildren(...lines.map(t=>{
        const row=document.createElement('div');row.className='caption-visual-line';
        for (const word of t.split(' ')) {
          const el=document.createElement('span');el.className='ytp-caption-segment';
          el.textContent=word+' ';row.appendChild(el);
        }
        return row;
      }));
    };
  });
  await p.goto(url+'dom');
  await p.waitForSelector('.imt-yt-dst',{state:'attached'});
  const dom=await p.evaluate(async words=>{
    const src=document.querySelector('.imt-yt-src'),dst=document.querySelector('.imt-yt-dst');
    const box=document.querySelector('.ytp-caption-window-container');
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const bad=[],heights=new Set();let started=false,frames=0,done=false;
    const sample=()=>{
      frames++;
      if(dst.textContent)started=true;
      if(started && (!dst.textContent || getComputedStyle(dst).opacity!=='1' ||
        !src.closest('.imt-yt-show') || src.getAnimations().length || dst.getAnimations().length))bad.push(frames);
      if(src.textContent)heights.add(src.getBoundingClientRect().top.toFixed(1));
      if(!done)requestAnimationFrame(sample);
    };
    sample();
    for(let n=1;n<=words.length;n++){
      if(n===6){window.caption();await sleep(42);}
      window.caption(words.slice(0,n).join(' '));await sleep(112);
    }
    await sleep(450);done=true;
    return {frames,bad:bad.length,sourcePositions:[...heights],finished:dst.textContent==='译 '+words.join(' '),
      nativeHidden:getComputedStyle(box).visibility==='hidden'};
  },words);
  const domState=await state();
  console.log(JSON.stringify({version,id,dom,domState,requests:calls.length}));
  assert.equal(dom.bad,0);assert.equal(dom.sourcePositions.length,1);assert.ok(dom.finished && dom.nativeHidden);
  assert.equal(domState.observed,1);assert.equal(domState.shown,1);assert.ok(calls.length<=6);
  // Make the real media element advance using 12 seconds of silent PCM.
  await p.goto(url+'roll');
  await p.waitForSelector('.imt-yt-dst',{state:'attached'});
  await p.evaluate(async first=>{
    await window.loadMedia();
    const v=document.querySelector('video');
    v.playbackRate=3;
    window.caption(first);
    await (await fetch('/api/timedtext?v=roll&lang=en')).text();
  },lines[0]);
  await p.waitForFunction(()=>document.querySelector('.imt-yt-dst').textContent.includes('Welcome'));
  const track=await state();assert.equal(track.timeline,'timedtext');
  const play=await p.evaluate(async lines=>{
    const seen=new Set(),v=document.querySelector('video'),dst=document.querySelector('.imt-yt-dst');
    let prev='',frames=0,blanks=0;
    await v.play();
    const start=performance.now();
    while(v.currentTime<9.53){
      if(performance.now()-start>7500)throw Error('unexpected media stall');
      const i=Math.floor(v.currentTime/1.2);
      const n=Math.floor((v.currentTime-i*1.2)/0.3)+1;
      if(i && prev!==i+'-'+n){
        window.caption(lines[i-1],lines[i].split(' ').slice(0,n).join(' '));
        prev=i+'-'+n;
      }
      if(dst.textContent==='译 '+lines[i])seen.add(i);
      if(!dst.textContent)blanks++;
      frames++;
      await new Promise(r=>requestAnimationFrame(r));
    }
    v.pause();
    return {frames,blanks,exact:seen.size,first:seen.has(0),rate:v.playbackRate,ms:Math.round(performance.now()-start)};
  },lines);
  const trackState=await state();
  console.log(JSON.stringify({play,trackState}));
  assert.equal(play.exact,lines.length);assert.equal(play.blanks,0);
  assert.equal(trackState.observed,lines.length);assert.equal(trackState.shown,lines.length);
  assert.equal(trackState.timeline,'timedtext');
  await p.evaluate(()=>{document.querySelector('video').currentTime=2.7;});
  await p.waitForFunction(t=>document.querySelector('.imt-yt-dst').textContent==='译 '+t,lines[2]);
  await p.locator('.ytp-subtitles-button').evaluate(el=>el.setAttribute('aria-pressed','false'));
  await p.waitForFunction(()=>!document.querySelector('.imt-yt-show'));
  assert.equal((await state()).status,'cc-off');
  assert.equal(await p.locator('.ytp-caption-window-container').evaluate(el=>getComputedStyle(el).visibility),'visible');
  assert.deepEqual(errors,[]);
  console.log('PASS real 3x media clock, DOM revisions, seek, native CC restoration, extension '+version);
  // No timeline. The sentence expires before the local translator can finish.
  await p.goto(url+'review');
  await p.waitForSelector('.imt-yt-dst',{state:'attached'});
  await p.evaluate(async()=>{
    const v=document.querySelector('video');
    await window.loadMedia();
    v.currentTime=4.25;
    await new Promise(r=>v.addEventListener('seeked',r,{once:true}));
    await v.play();
    window.caption('This one arrives too late');
    await new Promise(r=>setTimeout(r,65));
    window.caption('We are already here');
  });
  await p.waitForFunction(()=>document.querySelector('.imt-yt-dst')?.textContent==='译 We are already here');
  await p.evaluate(()=>document.querySelector('video').pause());
  const requestCount=calls.length;
  const summary=await state();assert.equal(summary.missed,1);
  const review=await worker.evaluate(async()=>{
    const tab=(await chrome.tabs.query({})).find(t=>t.url?.startsWith('https://www.youtube.com/'));
    return (await chrome.tabs.sendMessage(tab.id,{type:'imt:get-state',review:true})).ytReview;
  });
  assert.equal(review.length,1);
  assert.equal(review[0].translation,'译 This one arrives too late');
  assert.equal(review[0].seekable,true);
  const popup=await ctx.newPage();
  await popup.setViewportSize({width:376,height:600});
  await p.bringToFront();
  await popup.goto('chrome-extension://'+id+'/src/popup.html');
  await popup.locator('#ytReviewTitle').click();
  await popup.getByText('译 This one arrives too late',{exact:true}).waitFor();
  assert.equal(calls.length,requestCount);
  assert.equal(await popup.locator('#ytReviewList').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  assert.equal(await popup.locator('#ytReviewList button').textContent(),'0:04');
  if (process.env.IMT_CAPTION_SHOT) await popup.screenshot({path:process.env.IMT_CAPTION_SHOT,fullPage:true});
  await popup.locator('#ytReviewList button').click();
  await popup.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('已回到'));
  assert.equal(await p.evaluate(()=>document.querySelector('video').paused),true);
  const actual=await p.evaluate(()=>document.querySelector('video').currentTime);
  assert.ok(Math.abs(actual-review[0].time)<0.08);
  assert.deepEqual(errors,[]);
  console.log('PASS missed subtitle review, popup and seek without forced playback');
} finally {
  await ctx?.close();
  server.closeAllConnections();server.close();
  if(path.basename(profile).startsWith('imt-yt-'))await rm(profile,{recursive:true,force:true,maxRetries:4});
}
