// Isolated Chrome only. Exercise real OCR -> provider adapter -> bitmap -> retry.
// All documents and all provider responses are local fixtures, no site access.
import {chromium} from 'playwright-core';
import path from 'node:path';
import assert from 'node:assert/strict';

const ctx=await chromium.launchPersistentContext('',{
  executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless:true,ignoreDefaultArgs:['--disable-extensions'],viewport:{width:1100,height:1000},
  args:['--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking',
    '--disable-renderer-backgrounding','--disable-breakpad','--host-resolver-rules=MAP * ~NOTFOUND']
});
try{
  const dev=await ctx.browser().newBrowserCDPSession();
  const {id}=await dev.send('Extensions.loadUnpacked',{path:path.resolve(process.env.IMT_EXT_ROOT||'.')});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  await worker.evaluate(async()=>{
    await chrome.storage.sync.set({provider:'bing',targetLang:'zh-CN',allowFallback:false});
    globalThis.calls=[];globalThis.mode='partial';globalThis.unexpected=[];
    globalThis.fetch=async (url,init)=>{
      const {hostname,pathname}=new URL(url);
      if(hostname==='www.bing.com' && pathname==='/translator')
        return new Response('params_AbusePreventionHelper = [1,"fixture",3600000]; IG:"fake"');
      if(hostname!=='www.bing.com' || pathname!=='/ttranslatev3'){
        unexpected.push(hostname);throw Error('Unexpected provider');
      }
      const text=new URLSearchParams(init.body).get('text');
      calls.push(text);
      if(mode==='down')return new Response('must not be disclosed',{status:503});
      if(mode==='partial' && /USEFUL/.test(text))return Response.json({statusCode:400,errorMessage:'private'});
      return Response.json([{translations:[{text:'好的！'}]}]);
    };
  });
  const calls=()=>worker.evaluate(()=>calls.slice());
  const mode=(value)=>worker.evaluate(v=>{globalThis.mode=v;globalThis.calls=[];},value);
  const control=await ctx.newPage();
  await control.goto('chrome-extension://'+id+'/src/reader/lens.html');
  const picture=await control.evaluate(()=>{
    const c=document.createElement('canvas');c.width=1200;c.height=1300;
    const g=c.getContext('2d');
    g.fillStyle='#aaa';g.fillRect(0,0,c.width,c.height);
    const labels=[['SIR!!'],['TO THE','VENUE.'],['BUT I WANT TO','BE USEFUL','TO THE CLAN TOO!!'],
      ["THAT'S WHY","I TOLD YOU","WE'D CARRY","THE HEAVY STUFF."],['YEAH,','YEAH.'],['I GET IT...',"I'M COMING...","RIGHT NOW..."]];
    for(const [i,lines] of labels.entries()){
      const x=300+i%2*600,y=225+Math.floor(i/2)*420;
      g.beginPath();g.ellipse(x,y,248,167,0,0,Math.PI*2);
      g.fillStyle='#fff';g.fill();g.strokeStyle='#161616';g.lineWidth=4;g.stroke();
      g.fillStyle='#111';g.textAlign='center';g.font='bold 32px Arial';
      lines.forEach((line,j)=>g.fillText(line,x,y+10+(j-(lines.length-1)/2)*42));
    }
    return c.toDataURL().split(',')[1];
  });
  await ctx.route(/^https?:/,r=>{
    const url=new URL(r.request().url());
    if(url.hostname!=='reader.test')return r.abort();
    return url.pathname==='/picture.png'?r.fulfill({contentType:'image/png',body:Buffer.from(picture,'base64')}):
      r.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:0}img{display:block;margin:auto;width:840px}</style><img src="/picture.png">'});
  });
  const page=await ctx.newPage();
  const cd=await ctx.newCDPSession(page);await cd.send('DOM.enable');
  const nodes=async()=>(await cd.send('DOM.getFlattenedDocument',{depth:-1,pierce:true})).nodes;
  const labels=async()=> (await nodes()).filter(n=>n.nodeName==='#text' && n.nodeValue.length<200).map(n=>n.nodeValue);
  const until=async condition=>{
    const end=Date.now()+18000;
    while(Date.now()<end){const v=await condition();if(v)return v;await page.waitForTimeout(85);}
    throw Error('Unexpected controls '+JSON.stringify(await labels()));
  };
  const click=async pattern=>{
    const button=await until(async()=>{
      const all=await nodes();
      const text=all.find(n=>n.nodeName==='#text' && pattern.test(n.nodeValue));
      return text && all.find(n=>n.nodeId===text.parentId && n.nodeName==='BUTTON' && !n.attributes.includes('hidden'));
    });
    const {model}=await cd.send('DOM.getBoxModel',{nodeId:button.nodeId});
    const [x,y,,,x2,y2]=model.border;
    await page.mouse.click((x+x2)/2,(y+y2)/2);
  };
  const first=async()=>{
    await page.goto('https://reader.test/g/511/2/');
    const setting=await control.evaluate(async url=>{
      const tab=(await chrome.tabs.query({})).find(t=>t.url===url);
      return chrome.tabs.sendMessage(tab.id,{type:'imt:set-images',on:false,language:'eng'},{frameId:0});
    },page.url());
    assert.equal(setting.imageSource,'eng');
    await page.locator('img').hover();
    await click(/^翻译此图$/);
    await until(async()=> (await labels()).some(t=>/看原图|重试|补译/.test(t)) && (await calls()).length);
  };
  await first();
  console.log('first pass',await calls(),await labels());
  if(process.env.IMT_RETRY_SHOTS)await page.screenshot({path:path.join(process.env.IMT_RETRY_SHOTS,'partial.png')});
  assert.ok((await labels()).some(t=>t.includes('400')));
  assert.ok((await nodes()).some(n=>n.nodeName==='CANVAS'));
  const sent=await calls();
  assert.equal(sent.length,6);
  assert.ok(sent.some(s=>s.includes('I TOLD YOU')));
  assert.ok(sent.some(s=>s.includes('COMING') && s.includes('RIGHT NOW')));
  assert.ok(!sent.some(s=>s.includes('|')));
  assert.ok(!(await labels()).join('').includes('仅在对照'));
  const missing=sent.find(t=>/USEFUL/.test(t));
  assert.ok(missing);
  await mode('ready');
  await click(/^补译/);
  await until(async()=> (await calls()).length && (await labels()).includes('看原图'));
  assert.deepEqual(await calls(),[missing]);
  assert.ok(!(await labels()).some(t=>t.includes('400')));
  console.log('PASS one rejected line keeps other balloons; only the missing line is retried');
  await control.evaluate(()=>chrome.runtime.sendMessage({type:'imt:cache-clear'}));
  await mode('down');
  await first();
  console.log('outage',await calls(),await labels());
  assert.ok((await labels()).some(t=>t.includes('503')));
  assert.ok(!(await nodes()).some(n=>n.nodeName==='CANVAS'));
  await click(/^对照$/);
  await until(async()=> (await labels()).some(t=>t.includes('USEFUL')));
  assert.ok(!(await labels()).join().includes('must not be disclosed'));
  if(process.env.IMT_RETRY_SHOTS)await page.screenshot({path:path.join(process.env.IMT_RETRY_SHOTS,'outage.png')});
  await mode('ready');
  await click(/^重试/);
  await until(async()=> (await labels()).includes('看原图') && (await nodes()).some(n=>n.nodeName==='CANVAS'));
  assert.deepEqual((await calls()).sort(),sent.sort());
  assert.deepEqual(await worker.evaluate(()=>unexpected),[]);
  console.log('PASS full outage leaves original source readable; manual retry recovers during cooldown');
}finally{await ctx.close();}
