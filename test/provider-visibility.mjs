// Two real tabs and an unpacked extension. All responses, including provider
// failures, are produced in memory. No user profile, credentials or network.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import path from 'node:path';
const ctx=await chromium.launchPersistentContext('',{
  executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless:true,ignoreDefaultArgs:['--disable-extensions'],viewport:{width:1060,height:820},
  args:['--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking',
    '--disable-renderer-backgrounding','--disable-breakpad','--host-resolver-rules=MAP * ~NOTFOUND']
});
try{
  const errors=[];
  ctx.setDefaultTimeout(10500);
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await ctx.route(/^https?:/,r=>{
    const url=new URL(r.request().url());
    if(url.hostname==='www.youtube.com' && url.pathname==='/watch')return r.fulfill({
      contentType:'text/html; charset=utf-8',body:'<div id="movie_player" style="position:relative;height:480px"><video muted></video>'+
      '<button class="ytp-subtitles-button" aria-pressed="false" onclick="this.setAttribute(\'aria-pressed\',\'true\')">CC</button>'+
      '<div class="ytp-caption-window-container"><span class="ytp-caption-segment">Alpha caption.</span></div></div>'});
    if(url.hostname!=='example.test'){errors.push('unexpected external request');return r.abort();}
    return r.fulfill({contentType:'text/html; charset=utf-8',body:
      '<!doctype html><html lang="en"><body><p>Unique local sentence for this sample '+url.pathname.slice(1)+'.</p></body></html>'});
  });
  const dev=await ctx.browser().newBrowserCDPSession();
  const {id}=await dev.send('Extensions.loadUnpacked',{path:path.resolve(process.env.IMT_EXT_ROOT||'.')});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  await worker.evaluate(()=>{
    globalThis.log=[];
    globalThis.fetch=async (req,init)=>{
      const url=new URL(req);
      log.push(url.hostname);
      if(url.hostname==='translate.googleapis.com')return Response.json({sentences:[{trans:'备用译文'}]});
      if(url.hostname==='127.0.0.1'){
        const text=JSON.parse(JSON.parse(init.body).messages.find(m=>m.role==='user').content);
        const t=text.map(()=> '本地测试模型译文');
        return Response.json({choices:[{message:{content:JSON.stringify({t})}}]});
      }
      return new Response('simulated provider failure',{status:503});
    };
  });
  const a=await ctx.newPage(),b=await ctx.newPage(),panel=await ctx.newPage();
  await panel.setViewportSize({width:376,height:600});
  const open=async tab=>{
    await tab.bringToFront();
    await panel.goto('chrome-extension://'+id+'/src/popup.html');
    await panel.locator('#btnPage:enabled').waitFor();
    assert.ok(await panel.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  const log=()=>worker.evaluate(()=>globalThis.log.slice());
  await panel.goto('chrome-extension://'+id+'/src/reader/lens.html');
  await panel.waitForFunction(async()=>(await chrome.storage.sync.get('imtManualFirstVideo')).imtManualFirstVideo===true);
  await a.bringToFront();
  await a.goto('https://www.youtube.com/watch?v=QaExample01');
  await a.waitForTimeout(1250);
  const cc=a.locator('.ytp-subtitles-button');
  assert.equal(await cc.getAttribute('aria-pressed'),'false');
  assert.equal(await a.locator('.imt-yt').count(),0);
  assert.deepEqual(await log(),[]);
  await open(a);
  await panel.locator('#btnSubtitle').click();
  await a.locator('.imt-yt-dst').filter({hasText:'备用译文'}).waitFor();
  assert.equal(await cc.getAttribute('aria-pressed'),'true');
  assert.ok((await log()).includes('translate.googleapis.com'));
  await panel.locator('#btnSubtitle').click();
  await worker.evaluate(()=>{globalThis.log=[];});
  console.log('PASS fresh install does not enable CC or send caption text before the first manual start');
  await a.goto('https://example.test/alpha');
  await open(a);
  assert.equal(await panel.locator('#chkFallback').isChecked(),true);
  assert.match(await panel.locator('#fallbackChoice').innerText(),/腾讯、Google/);
  await panel.locator('#btnPage').click();
  await a.locator('.imt-trans').first().waitFor();
  await panel.locator('#pageSummary').filter({hasText:'Google'}).waitFor();
  assert.ok((await log()).includes('translate.googleapis.com'));
  if(process.env.IMT_REVIEW_OUT)await panel.screenshot({path:path.join(process.env.IMT_REVIEW_OUT,'fallback-checked.png')});
  await panel.locator('#btnPage').click();
  await panel.locator('#chkFallback').uncheck();
  await worker.evaluate(()=>{globalThis.log=[];});
  await a.goto('https://example.test/bravo');
  await open(a);
  assert.equal(await panel.locator('#chkFallback').isChecked(),false);
  await panel.locator('#btnPage').click();
  await panel.locator('#btnRetry').waitFor();
  assert.ok(!(await log()).includes('translate.googleapis.com'));
  console.log('PASS fallback named before use, actual fallback visible after failure, opt-out prevents backup');
  await panel.locator('#btnPage').click();
  await worker.evaluate(async()=>{
    await chrome.storage.sync.set({provider:'mock',openai:{baseUrl:'http://127.0.0.1:9995/v1',model:'local-qa'}});
    globalThis.log=[];
  });
  await a.goto('https://example.test/private');
  await open(a);
  await panel.locator('#btnPage').click();
  await a.locator('.imt-trans').first().waitFor();
  await b.goto('https://example.test/other');
  await open(b);
  await panel.locator('#selProvider').evaluate(el=>{
    el.value='openai';el.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await panel.locator('#status').filter({hasText:'可能计费'}).waitFor();
  await a.locator('.imt-trans').first().waitFor({state:'detached'});
  await a.waitForTimeout(750);
  assert.deepEqual(await log(),[]);
  await open(a);
  assert.equal(await panel.locator('#btnPageLabel').innerText(),'翻译此页面');
  await panel.locator('#btnPage').click();
  await a.locator('.imt-trans').filter({hasText:'本地测试模型译文'}).first().waitFor();
  assert.deepEqual(await log(),['127.0.0.1']);
  await worker.evaluate(()=>chrome.storage.sync.set({openai:{baseUrl:'http://127.0.0.1:9995/v1',model:'other-model'}}));
  await a.locator('.imt-trans').first().waitFor({state:'detached'});
  await a.waitForTimeout(400);
  assert.deepEqual(await log(),['127.0.0.1']);
  console.log('PASS changing provider in B stops translation on A, one explicit restart contacts the model, changing model pauses again');
  assert.deepEqual(errors,[]);
}finally{await ctx.close();}
