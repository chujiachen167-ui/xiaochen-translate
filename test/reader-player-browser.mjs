// Optional integration check. Requires Chrome, ffmpeg, and playwright-core.
// IMT_PW_DIR may point at an existing directory with node_modules/playwright-core.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, unlinkSync, rmdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';

const {chromium}=createRequire(path.resolve(process.env.IMT_PW_DIR || '.', 'package.json'))('playwright-core');
const extPath=path.resolve(process.env.IMT_EXT_ROOT || '.');
const dir=mkdtempSync(path.join(os.tmpdir(),'imt-player-'));
const video=path.join(dir,'sample.mp4');
let context;
try {
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=duration=4:size=640x360:rate=30',
    '-pix_fmt','yuv420p','-c:v','libx264','-g','15','-preset','ultrafast','-movflags','+faststart',video],{windowsHide:true});
  context=await chromium.launchPersistentContext('',{
    executablePath:process.env.IMT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true, ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-sync','--disable-background-networking']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extPath});
  const page=await context.newPage();
  const requests=[];
  page.on('request',r=>{if(/^https?:/.test(r.url())) requests.push(r.url());});
  page.setDefaultTimeout(8000);
  await page.goto('chrome-extension://'+id+'/src/reader/index.html');
  await page.evaluate(async()=>{
    const {mountPlayer}=await import('./player.js');
    const {openSubtitles}=await import('./subtitles.js');
    const format = n => '00:00:0'+Math.floor(n/1000)+','+String(n%1000).padStart(3,'0');
    const srt=Array.from({length:10},(_,i)=>[i+1,format(i*360)+' --> '+format((i+1)*360),'Line '+(i+1)].join('\n')).join('\n\n');
    const parsed=await openSubtitles(new File([srt],'fixture.srt'));
    const section=await parsed.sections[0].load();
    section.segments.forEach((s,i)=>s.translation='第 '+(i+1)+' 句');
    const host=document.createElement('div');
    document.body.replaceChildren(host);
    host.style.cssText='padding:20px;width:600px;background:white;border-radius:25px;';
    host.id='player-fixture';
    globalThis.testRun={seen:[],trips:[],mismatch:[],entry:[],timeline:parsed.timeline([section])};
    const media=testRun;
    media.player=mountPlayer(host,{
      onCue(i){
        const v=host.querySelector('video');
        if (i<0) return;
        const text=host.querySelector('.lp-translated')?.textContent;
        if(text!==media.timeline[i].translation) media.mismatch.push({i,text});
        media.entry.push([i, Math.round(v.currentTime*1000)]);
      }, onSeekSegment:i=>media.trips.push(i)
    });
    media.player.update(media.timeline);
  });
  const ctrl = key=>page.locator('[data-p="'+key+'"]');
  await ctrl('file').setInputFiles(video);
  await page.waitForSelector('.lp-translated');
  assert.equal(await page.innerText('.lp-translated'),'第 1 句');
  await ctrl('rate').selectOption('3');
  assert.equal(await page.locator('video').evaluate(v=>v.playbackRate),3);
  await page.evaluate(()=>{
    const v=document.querySelector('video');
    testRun.pauses=0;
    v.addEventListener('pause',()=>{if(!v.ended)testRun.pauses++;});
    const observe=()=>{
      const caption=document.querySelector('.lp-translated');
      if(caption && caption.getBoundingClientRect().height>0) {
        if(testRun.seen.at(-1)!==caption.textContent)testRun.seen.push(caption.textContent);
      }
      if(!v.ended)requestAnimationFrame(observe);
    };
    v.addEventListener('play',()=>requestAnimationFrame(observe),{once:true});
  });
  await ctrl('play').click();
  await page.waitForFunction(()=>document.querySelector('video').ended);
  const result=await page.evaluate(()=>({
    seen:testRun.seen,entry:testRun.entry,pauses:testRun.pauses,mismatch:testRun.mismatch,
    rate:document.querySelector('video').playbackRate, finalText:document.querySelector('.lp-lines').textContent
  }));
  console.log(JSON.stringify(result));
  assert.deepEqual(result.seen,Array.from({length:10},(_,i)=>'第 '+(i+1)+' 句'));
  assert.deepEqual(result.mismatch,[]);
  assert.equal(result.pauses,0);
  assert.equal(result.finalText,'');
  await page.evaluate(()=>testRun.player.seek(4));
  await page.waitForFunction(()=>!document.querySelector('video').seeking);
  assert.equal(await page.innerText('.lp-translated'),'第 5 句');
  await ctrl('next').click();
  await page.waitForFunction(()=>!document.querySelector('video').seeking);
  assert.equal(await page.innerText('.lp-translated'),'第 6 句');
  await ctrl('prev').click();
  await page.waitForFunction(()=>!document.querySelector('video').seeking);
  assert.equal(await page.innerText('.lp-translated'),'第 5 句');
  assert.deepEqual(await page.evaluate(()=>testRun.trips),[5,4]);
  await ctrl('play').click();
  await page.waitForFunction(()=>document.querySelector('video').currentTime>1.83);
  await ctrl('play').click();
  const paused=await page.evaluate(()=>document.querySelector('video').currentTime);
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(()=>document.querySelector('video').currentTime),paused);
  if(process.env.IMT_PLAYER_SHOT) {
    await page.locator('#player-fixture').screenshot({path:process.env.IMT_PLAYER_SHOT});
  }
  for (const width of [320,460,490,720]) {
    const overflow=await page.evaluate(width=>{
      document.querySelector('#player-fixture').style.width=width+'px';
      const row=document.querySelector('.lp-row');
      return row.scrollWidth-row.clientWidth;
    },width);
    assert.equal(overflow,0,'Controls overflow at '+width+'px');
  }
  await ctrl('close').click();
  assert.equal(await page.locator('video').getAttribute('src'),null);
  await page.evaluate(()=>testRun.player.dispose());
  assert.equal(await page.locator('.imt-local-player').count(),0);
  assert.deepEqual(requests,[]);
  console.log('PASS real Chrome local 3x playback, visible first frame, 10/10 captions, seek, pause, 4 control widths, cleanup and zero HTTP(S) requests.');
} finally {
  await context?.close();
  try { unlinkSync(video); } catch(e) { if (e.code!=='ENOENT') throw e; }
  rmdirSync(dir);
}
