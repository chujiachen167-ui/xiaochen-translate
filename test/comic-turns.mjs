// Offline cross-document reading regression. Every document and picture is
// fulfilled locally, even when using the address shape of a specific reader.
import {chromium} from 'playwright-core';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';

const base=new URL(process.env.IMT_TEST_ORIGIN || 'https://reader.test').origin;
const sample=process.env.IMT_MANGA_SAMPLE;
const previous=!!process.env.IMT_EXPECT_PREVIOUS;
const requests=[],calls=[],errors=[];
const textServer=createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Headers','*');
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
  const data=[];
  for await(const chunk of req)data.push(chunk);
  const job=JSON.parse(Buffer.concat(data).toString());
  const lines=JSON.parse(job.messages.find(m=>m.role==='user').content);
  calls.push(...lines);
  res.setHeader('content-type','application/json');
  const t=lines.map((line,i)=>['好的','明天','开始','等等','这里','不要','走吧'][i%7]);
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({t})}}]}));
});
await new Promise(ok=>textServer.listen(0,'127.0.0.1',ok));
const endpoint='http://127.0.0.1:'+textServer.address().port;
let ctx;
try{
  ctx=await chromium.launchPersistentContext('',{
    executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,ignoreDefaultArgs:['--disable-extensions'],viewport:{width:1130,height:940},
    args:['--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking',
      '--disable-renderer-backgrounding','--disable-breakpad','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  ctx.setDefaultTimeout(17000);
  const images=new Map();
  const story='/g/601001/';
  const sheet=n=>base+story+n+'/';
  const image=n=>'/assets/sheet-'+n+'.png';
  const html=n=>'<!doctype html><meta charset=utf-8><style>body{margin:0;background:#edeafb;text-align:center}'+
    'main img{width:565px;display:block;margin:auto} aside img{width:335px;position:fixed;left:2px;top:100px;max-width:24vw}</style>'+
    '<main id="image-container"><a id="next" href="'+story+(n+1)+'/"><img id="page" src="'+image(n)+'"></a></main>'+
    (n===1?'':'<aside><img src="'+image(9)+'"></aside>')+
    '<script>onpopstate=()=>document.querySelector("#page").src="/assets/sheet-"+location.pathname.split("/")[3]+".png"</script>';
  await ctx.route(/^https?:\/\//,async r=>{
    const url=new URL(r.request().url());
    if(url.origin===endpoint)return r.continue();
    if(url.origin!==base && url.origin!=='https://outside.test'){
      requests.push(url.origin);return r.abort();
    }
    if(r.request().resourceType()==='document'){
      const n=Number(url.pathname.split('/')[3])||1;
      return r.fulfill({contentType:'text/html; charset=utf-8',headers:{'Content-Security-Policy':"frame-src 'none'"},body:html(n)});
    }
    if(images.has(url.pathname))return r.fulfill(images.get(url.pathname));
    return r.fulfill({status:204,body:''});
  });
  const dev=await ctx.browser().newBrowserCDPSession();
  const {id}=await dev.send('Extensions.loadUnpacked',{path:path.resolve(process.env.IMT_EXT_ROOT||'.')});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  if(process.env.IMT_DEBUG_TURNS)worker.on('console',m=>console.log('worker',m.text().slice(0,200)));
  const version=await worker.evaluate(async baseUrl=>{
    await chrome.storage.sync.set({provider:'openai',targetLang:'zh-CN',allowFallback:false,
      openai:{baseUrl,model:'local-turn-fixture',temperature:.1}});
    return chrome.runtime.getManifest().version;
  },endpoint+'/v1');
  console.log('Chrome, unpacked extension',version,'offline page-turn fixture');
  const control=await ctx.newPage();
  await control.goto('chrome-extension://'+id+'/src/reader/lens.html');
  const original=await control.evaluate(()=>{
    const c=document.createElement('canvas');c.width=1200;c.height=740;
    const b=c.getContext('2d');
    return ['HELLO WORLD','GOOD MORNING','FIRST TRAIN','NEW STORY','SHOULD SKIP','SECOND TRAIN',
      'MORE BOOKS','OTHER PAGE','SIDE ADVERT','LAST PAGE'].map(line=>{
      b.fillStyle='#dfcda8';b.fillRect(0,0,1200,740);
      b.fillStyle='white';b.beginPath();b.ellipse(590,315,280,122,0,0,Math.PI*2);b.fill();
      b.strokeStyle='black';b.lineWidth=4;b.stroke();
      b.fillStyle='black';b.font='bold 44px Arial';b.textAlign='center';b.fillText(line,590,327);
      return c.toDataURL().split(',')[1];
    });
  });
  original.forEach((raw,i)=>images.set(image(i+1),{contentType:'image/png',body:Buffer.from(raw,'base64')}));
  if(sample)images.set(image(2),{contentType:'image/webp',body:readFileSync(sample)});
  const tab=await ctx.newPage();
  tab.on('pageerror',e=>errors.push(e.message));
  const cd=await ctx.newCDPSession(tab);
  await cd.send('DOM.enable');
  const canvases=async()=>{
    const {nodes}=await cd.send('DOM.getFlattenedDocument',{depth:-1,pierce:true});
    return nodes.filter(n=>n.nodeName==='CANVAS').length;
  };
  await tab.goto(sheet(1));
  const tabId=await control.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,tab.url());
  const message=(type='imt:get-state',extra={},dest=tabId)=>control.evaluate(async ({type,extra,dest})=>{
    try{return await chrome.tabs.sendMessage(dest,{type,...extra},{frameId:0});}catch{return null;}
  },{type,extra,dest});
  const until=async(fn,label,timeout=19500)=>{
    const end=Date.now()+timeout;
    let s;
    while(Date.now()<end){
      s=await message();
      if(s && await fn(s))return s;
      if(s?.imagesFailed){
        await tab.locator('#page').hover();
        await tab.waitForTimeout(240);
        const {nodes}=await cd.send('DOM.getFlattenedDocument',{depth:-1,pierce:true});
        console.log('notice',nodes.filter(n=>n.nodeName==='#text' && n.nodeValue.length<100).map(n=>n.nodeValue),tab.url());
        break;
      }
      await tab.waitForTimeout(90);
    }
    throw Error(label+': '+JSON.stringify(s).slice(-840)+' OCR '+JSON.stringify(calls));
  };
  const ready=async label=>{
    const s=await until(async s=>s.imagesOn && s.imagesReady===1 && !s.imagesBusy && await canvases()===1,label);
    assert.equal(s.imagesFailed,0);
    assert.equal(s.enabled,false);
    console.log('PASS',label,s.imageSource,s.imagesReady,calls.length);
    if(process.env.IMT_DEBUG_TURNS)console.log('cache',await control.evaluate(async()=>{
      const cache=await import('./../cache.js');
      try{return await cache.stats();}catch(e){return e.message;}
    }));
  };
  const off=async label=>{
    await until(s=>!s.imagesOn && !s.imagesBusy,label);
    await tab.waitForTimeout(540);
    const s=await message();
    assert.equal(s.imagesOn,false,label);assert.equal(s.imagesReady,0,label);
    assert.equal(await canvases(),0,label);
    console.log('PASS',label);
  };
  let startClicks=0;
  const toolbar=async on=>{
    await tab.bringToFront();
    await worker.evaluate(()=>chrome.action.openPopup());
    await control.waitForFunction(on=>{
      const el=chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('#btnImages');
      return el && !el.disabled && el.getBoundingClientRect().width && el.getAttribute('aria-pressed')===String(!on);
    },on,{polling:75});
    const note=await control.evaluate(()=>{
      const doc=chrome.extension.getViews({type:'popup'})[0].document;
      const el=doc.querySelector('#btnImages');
      const options={label:el.textContent,detail:doc.querySelector('#pictureStatus').textContent,
        fits:doc.documentElement.scrollWidth<=doc.defaultView.innerWidth};
      el.click();
      return options;
    });
    console.log('Toolbar',note);
    assert.ok(note.fits);
    await until(s=>s.imagesOn===on,'toggle');
    if(on)startClicks++;
    await control.evaluate(()=>chrome.extension.getViews({type:'popup'})[0]?.close());
    await control.waitForFunction(()=>!chrome.extension.getViews({type:'popup'}).length);
  };
  await until(s=>s.imagePage,'image entry');
  assert.equal(calls.length,0);
  await toolbar(true);
  await ready('open once, first English page');
  if(!previous){
    const processors=await worker.evaluate(async()=>(await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length);
    assert.equal(processors,1);
    assert.equal(tab.frames().length,1);
    console.log('PASS private OCR processor, no website frame');
  }
  assert.ok(calls.some(line=>/HELLO WORLD/i.test(line)));
  await Promise.all([tab.waitForURL(sheet(2)),tab.locator('#next').click()]);
  if(previous){
    await off('baseline loses switch on full navigation');
    assert.equal(calls.length,1);
  } else {
    await ready('new document, no second click');
    assert.ok(calls.some(line=>sample?line.includes('買い物'):/GOOD MORNING/i.test(line)));
    const translated=calls.length;
    await tab.reload();
    await ready('ordinary refresh');
    await tab.goBack();await ready('browser back');
    await tab.goForward();await ready('browser forward');
    assert.equal(calls.length,translated,'unchanged pages should reuse translations');
    const turn=async (n,newNode=false,delay=0)=>tab.evaluate(async ({n,newNode,delay,story})=>{
      history.pushState({},'',story+n+'/');
      if(delay)await new Promise(r=>setTimeout(r,delay));
      const img=document.querySelector('#page');
      if(newNode){
        const next=img.cloneNode(false);next.src='/assets/sheet-'+n+'.png';img.replaceWith(next);
      }else img.src='/assets/sheet-'+n+'.png';
    },{n,newNode,delay,story});
    await turn(3);
    await until(()=>calls.some(line=>/FIRST TRAIN/i.test(line)),'new text, reused img node');
    await ready('history.pushState plus reused image');
    await turn(4,true,340);
    await until(()=>calls.some(line=>/NEW STORY/i.test(line)),'new text, delayed replacement');
    await ready('delayed replacement of whole image');
    await turn(5);await tab.waitForTimeout(60);await turn(6);
    await until(()=>calls.some(line=>/SECOND TRAIN/i.test(line)),'fast turn to page six');
    await ready('rapid page turns, latest page only');
    assert.ok(!calls.some(line=>/SIDE ADVERT|SHOULD SKIP/i.test(line)));
    assert.equal(startClicks,1);
    console.log('PASS six pages, start clicks',startClicks,'additional clicks',startClicks-1);
    await toolbar(false);
    await off('stop removes layer');
    await tab.goto(sheet(7));await off('stay stopped on next page');
    await tab.goBack();await off('stay stopped after back');
    assert.ok(!calls.some(line=>/MORE BOOKS/i.test(line)));
    const set=(on,language='eng')=>message('imt:set-images',{on,language});
    await tab.goto(sheet(3));
    await until(s=>s.imagePage,'reader');
    assert.ok((await set(true)).ok);
    await ready('explicit English source');
    await tab.goto(sheet(4));
    await ready('explicit source survives full navigation');
    assert.equal((await message()).imageSource,'eng');

    const twin=await ctx.newPage();
    await twin.goto(sheet(4));
    const twinState=await control.evaluate(async tid=>{
      const other=(await chrome.tabs.query({})).find(t=>t.id!==tid && t.url?.startsWith('https://'));
      return chrome.tabs.sendMessage(other.id,{type:'imt:get-state'},{frameId:0});
    },tabId);
    assert.equal(twinState.imagesOn,false,'other tab unexpectedly opted in');
    await twin.close();await tab.bringToFront();
    const details=await control.evaluate(async()=>Object.entries(await chrome.storage.session.get(null))
      .filter(([k])=>k.startsWith('imt:comic-reader:')).map(([,v])=>v));
    assert.equal(details.length,1);
    assert.deepEqual(Object.keys(details[0]).sort(),['language','scope']);
    assert.match(details[0].scope,/^[a-f\d]{64}$/);
    console.log('PASS same URL in a fresh tab starts off, ephemeral scope contains no raw URL or page text');

    await tab.evaluate(()=>history.pushState({},'','/g/601002/4/'));
    await off('unrelated gallery ends reading even in the same document');
    await tab.goto(sheet(3));await off('old gallery stays off after leaving');
    await set(true);
    await until(s=>s.imagesBusy,'busy before stop');
    await set(false);
    await off('stop mid-OCR');
    await tab.reload();await off('cancel survives refresh');
    await set(true);
    await tab.goto('https://outside.test'+story+'6/');
    await off('same path on another origin stays off');
    await tab.goto(sheet(3));await off('original site stays off after leaving');
    await set(true);
    await control.evaluate(()=>chrome.storage.sync.set({targetLang:'zh-TW'}));
    await off('language change clears running session');
    await tab.goto(sheet(4));await off('language change stays off after navigation');
    await tab.goto(base+'/reader/novel?page=1');
    await until(s=>s.imagePage,'query reader');
    await set(true);
    await tab.goto(base+'/reader/novel?page=2');
    await ready('pagination by page parameter');
    await tab.goto(base+'/settings');
    await off('ordinary site page ends reading');
    await tab.goto(sheet(3));
    await until(s=>s.imageBook,'book ready for inline control');
    const pageImage=tab.locator('#page');
    await pageImage.hover();
    await tab.waitForTimeout(280);
    const box=await pageImage.boundingBox();
    await tab.mouse.click(box.x+box.width-220,29);
    await ready('inline continuous translation switch');
    await Promise.all([tab.waitForURL(sheet(4)),tab.locator('#next').click()]);
    await ready('inline switch survives click-through page navigation');
    await pageImage.hover();await tab.waitForTimeout(250);
    await tab.mouse.click(box.x+box.width-195,29);
    await off('inline stop restores original');
    await set(true);
    await tab.close();
    await control.waitForFunction(async()=>!Object.keys(await chrome.storage.session.get(null))
      .some(k=>k.startsWith('imt:comic-reader:')));
    console.log('PASS closing the tab forgets the reading choice');

  }
  assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
  console.log('PASS no external requests, no browser exceptions');
}finally{
  await ctx?.close();textServer.close();
}
