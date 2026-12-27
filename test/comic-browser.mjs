// Run with an optional IMT_MANGA_SAMPLE (private reference page, outside repo).
// Real unpacked extension and local OCR. Translation responses are test data.
import {chromium} from 'playwright-core';
import {PNG} from 'playwright-core/lib/utilsBundle';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import path from 'node:path';
const asset=process.env.IMT_MANGA_SAMPLE;
let data=asset?readFileSync(asset):null;
const shots=process.env.IMT_COMIC_SHOTS;
const calls=[],requests=[],errors=[];
const testLines=['还得买东西、洗衣服……','能赶上吗……','还有煎蛋的事……','得重新赢得安洁的信任……','既然这样……','来吧！！黑暗的眷属啊！','回应我的呼唤吧！！','鸡蛋……'];
let idx=0;
async function handle(req,res){
  if(req.method==='OPTIONS'){
    res.writeHead(204,{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'});return res.end();
  }
  if(req.method==='POST'){
    const buffers=[];
    for await(const b of req)buffers.push(b);
    const input=JSON.parse(Buffer.concat(buffers).toString());
    const texts=JSON.parse(input.messages.find(m=>m.role==='user').content);
    calls.push(...texts);
    const result=texts.map(()=>testLines[idx++%testLines.length]);
    res.writeHead(200,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*'});
    return res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({t:result})}}]}));
  }
  if(req.url.startsWith('/img')){
    requests.push({url:req.url,auth:!!req.headers.cookie});
    res.writeHead(200,{'Content-Type':asset?'image/webp':'image/png','Cache-Control':'no-store'});
    return res.end(data);
  }
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
  res.end('<!doctype html><meta charset=utf-8><style>body{margin:0;background:#bdbbb8} img{display:block;width:min(800px,90vw);height:auto;margin:auto}#gap{height:1300px}</style>'+
    '<img id="chapter" src="/img-first"><div id="gap"></div><main></main>');
}
const launch=async()=>{
  const svr=createServer(handle);await new Promise(r=>svr.listen(0,'127.0.0.1',r));
  return [svr,'http://127.0.0.1:'+svr.address().port];
};
const [server,origin]=await launch(),[cdn,foreign]=await launch();
let ctx,tab,tool;
const shot=async(name,page=tab,clip)=>{
  if(shots)await page.screenshot({path:path.join(shots,'test-'+name+'.png'),clip,animations:'disabled'});
};
try {
  ctx=await chromium.launchPersistentContext('',{
    executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,ignoreDefaultArgs:['--disable-extensions'],viewport:{width:1040,height:1190},
    args:['--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking','--disable-breakpad',
      '--disable-renderer-backgrounding','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  ctx.setDefaultTimeout(18000);
  await ctx.route(/^https?:/,r=>r.request().url().startsWith(origin+'/')||r.request().url().startsWith(foreign+'/')?r.continue():r.abort());
  ctx.on('page',p=>{
    p.on('pageerror',e=>errors.push(e.message));
    p.on('console',m=>{if(m.type()==='error')console.log('Browser',m.text().slice(0,180));});
  });
  const dev=await ctx.browser().newBrowserCDPSession();
  const {id}=await dev.send('Extensions.loadUnpacked',{path:path.resolve(process.env.IMT_EXT_ROOT||'.')});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const version=await worker.evaluate(async baseUrl=>{
    await chrome.storage.sync.set({provider:'openai',targetLang:'zh-CN',allowFallback:false,
      openai:{baseUrl,model:'comic-fixture',temperature:.2}});
    return chrome.runtime.getManifest().version;
  },origin+'/v1');
  console.log('Extension',id,version);
  tab=await ctx.newPage();
  if(!data) {
    const url=await tab.evaluate(()=>{
      const c=document.createElement('canvas');c.width=960;c.height=1260;
      const ctx=c.getContext('2d');ctx.fillStyle='#999';ctx.fillRect(0,0,c.width,c.height);
      for(const x of [260,690]){
        ctx.fillStyle='white';ctx.beginPath();ctx.ellipse(x,420,125,360,0,0,Math.PI*2);ctx.fill();
        ctx.fillStyle='black';ctx.font='52px "Yu Gothic",sans-serif';ctx.textAlign='center';
        [...(x===260?'こんにちは世界':'明日はいい天気')].forEach((s,i)=>ctx.fillText(s,x,230+i*69));
      }
      return c.toDataURL();
    });
    data=Buffer.from(url.split(',')[1],'base64');
  }
  await tab.goto(origin+'/');
  const message=msg=>worker.evaluate(async({msg,origin})=>{
    const t=(await chrome.tabs.query({})).find(t=>t.url===origin+'/');
    return chrome.tabs.sendMessage(t.id,msg,{frameId:0});
  },{msg,origin});
  const state=()=>message({type:'imt:get-state'});
  const until=async fn=>{
    const end=Date.now()+24000;
    let s;
    while(Date.now()<end){s=await state();if(fn(s))return s;await tab.waitForTimeout(180);}
    await shot('timeout');throw Error('Timed out '+JSON.stringify(s).slice(-500));
  };
  const corner=async()=>{
    const r=await tab.locator('#chapter').boundingBox();
    await tab.mouse.move(r.x+r.width*.56,Math.max(20,r.y+180));
    await tab.waitForTimeout(240);
    return {x:r.x+r.width,y:Math.max(0,r.y)};
  };
  const first=await until(s=>s?.imagePage);
  assert.equal(first.imagesOn,false);
  const bounds=await tab.locator('#chapter').boundingBox();
  const rawChapter=()=>tab.locator('#chapter').evaluate(im=>{
    const c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight;
    c.getContext('2d',{willReadFrequently:true}).drawImage(im,0,0);
    return c.toDataURL().split(',')[1];
  });
  const baselinePixels=await rawChapter();
  const before=await tab.locator('#chapter').screenshot();
  const r=await corner();
  assert.equal(calls.length,0);
  await shot('button',tab,{x:r.x-300,y:0,width:300,height:110});
  await tab.mouse.click(r.x-154,28);
  await tab.waitForTimeout(330);
  await shot('clicked',tab,{x:r.x-320,y:0,width:320,height:112});
  const ready=await until(s=>s.imagesReady || s.imagesFailed);
  console.log('After click',ready.imagesReady,ready.imagesFailed,calls.length);
  await tab.waitForTimeout(230);
  await shot('translated');
  assert.equal(ready.imagesReady,1);
  assert.equal(ready.enabled,false);
  assert.equal(calls.length,asset?8:2);
  if(asset){
    const anchors=['買い物と洗濯','間に合う','目玉焼き','信頼を取り戻','こうなったら','闇の','声に応え'];
    assert.ok(anchors.every((phrase,i)=>calls[i].includes(phrase)), 'unexpected OCR or reading order');
    assert.ok(calls[7].includes('たまご'),'missing handwritten aside');
    console.log('OCR',JSON.stringify(calls));
  }
  const cd=await ctx.newCDPSession(tab);
  await cd.send('DOM.enable');
  const layers=async()=>{
    const {nodes}=await cd.send('DOM.getFlattenedDocument',{depth:-1,pierce:true});
    return nodes.filter(n=>n.nodeName==='CANVAS' || n.nodeName==='IFRAME').map(n=>n.nodeName);
  };
  assert.deepEqual(await layers(),['CANVAS']);
  assert.deepEqual(await tab.locator('#chapter').boundingBox(),bounds);
  assert.equal(await tab.locator('#chapter').getAttribute('src'),'/img-first');
  console.log('PASS hover, one click, original vs translated, layout and source unchanged');
  const changed=async (before,after)=>{
    // Decode both screenshot PNGs outside the browser being measured.
    const known=!!asset;
    const read=buf=>PNG.sync.read(buf);
    const left=read(before),right=read(after);
    assert.equal(left.width,right.width);
    assert.equal(left.height,right.height);
    const boxes=known?[[1097,117,1195,367],[750,212,853,465],[410,125,515,380],[92,315,219,584],[1044,794,1142,1028],[887,1170,1105,1520],[90,1150,306,1540],[559,142,680,180]]:[];
    const per=boxes.map(()=>0);
    let changed=0,spill=0,peak=0;
    for(let j=0;j<left.data.length;j+=4){
      if (left.data[j]===right.data[j] && left.data[j+1]===right.data[j+1] && left.data[j+2]===right.data[j+2] && left.data[j+3]===right.data[j+3]) continue;
      const x=(j/4%left.width)/left.width*1280,y=Math.floor(j/4/left.width)/left.height*1809;

      peak=Math.max(peak,...[0,1,2,3].map(k=>Math.abs(left.data[j+k]-right.data[j+k])));
      changed++;
      if(!known)continue;
      const index=boxes.findIndex(([l,t,r,b])=>l<x && x<r && t<y && y<b);
      if(index<0)spill++;else per[index]++;
    }
    return {changed,spill,per,peak};
  };
  const chapter=tab.locator('#chapter');
  const snap=async()=>{await tab.mouse.move(30,100);await tab.waitForTimeout(340);return chapter.screenshot();};
  await tab.mouse.move(30,100);
  await tab.waitForTimeout(320);
  const after=await snap();
  await corner();
  const diff=await changed(before,after);
  console.log('Changed pixels',JSON.stringify(diff));
  assert.ok(diff.changed>1000 && diff.per.every(n=>n>250) && diff.spill===0);
  await tab.mouse.click(r.x-85,27);
  assert.equal((await changed(before,await snap())).changed,0);
  await corner();await tab.mouse.click(r.x-85,27);
  assert.equal((await changed(after,await snap())).changed,0);
  await corner();await tab.mouse.click(r.x-32,27);
  await tab.waitForTimeout(240);
  await shot('compare',tab,{x:575,y:0,width:355,height:435});
  await tab.keyboard.press('Escape');
  assert.equal((await changed(after,await snap())).changed,0);
  console.log('PASS complete restore and reapply, disclosure, Escape');
  const paidBefore=calls.length;
  await corner();await tab.mouse.click(r.x-32,27);
  await tab.waitForTimeout(160);
  await tab.mouse.click(r.x-44,84);
  await tab.waitForTimeout(130);
  await shot('edit',tab,{x:575,y:0,width:355,height:280});
  await tab.keyboard.press('Control+a');
  await tab.keyboard.insertText('明天去散步吧');
  await tab.keyboard.press('Tab');
  await tab.keyboard.press('Enter');
  await until(s=>s.imagesBusy);
  await until(s=>s.imagesReady===1);
  await tab.waitForTimeout(350);
  const edits=await changed(after,await snap());
  assert.ok(edits.changed>200 && edits.spill===0);
  assert.equal(calls.length,paidBefore);
  console.log('PASS revised a translation on the page without a provider call');
  await corner();await tab.mouse.click(r.x-32,27);
  await tab.waitForTimeout(180);
  await tab.mouse.click(r.x-106,84);
  await tab.keyboard.press('Control+a');
  await tab.keyboard.insertText('New text for just this balloon');
  await tab.keyboard.press('Tab');
  await tab.keyboard.press('Enter');
  await until(s=>s.imagesBusy);
  await until(s=>s.imagesReady===1 && !s.imagesBusy);
  assert.deepEqual(calls.slice(paidBefore),['New text for just this balloon']);
  console.log('PASS source correction sends exactly one line');
  await tab.setViewportSize({width:650,height:930});
  const resized=await snap();
  await tab.setViewportSize({width:1040,height:1190});
  assert.ok(resized.length>1000);
  await tab.mouse.move(20,100);
  tool=await ctx.newPage();await tool.setViewportSize({width:376,height:600});
  await tab.bringToFront();
  await tool.goto('chrome-extension://'+id+'/src/popup.html');
  await tool.locator('#btnImages').waitFor();
  await shot('popup',tool);
  assert.ok(await tool.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await tool.locator('#btnImages').click();
  await until(s=>s.imagesOn);
  const add=src=>tab.evaluate(src=>{
    const im=new Image();im.id='next';im.src=src;
    document.querySelector('main').append(im);
    return im.decode();
  },src);
  await add(foreign+'/img-next');
  await tab.waitForTimeout(320);
  assert.equal((await state()).imagesReady,1);
  await tab.locator('#next').scrollIntoViewIfNeeded();
  const more=await until(s=>s.imagesReady===2 || s.imagesFailed);
  console.log('after cross-origin',more.imagesReady,more.imagesFailed,requests);
  assert.equal(more.imagesReady,2);
  assert.ok(requests.filter(r=>r.url==='/img-next').length>=2);
  await tab.waitForTimeout(270);
  await shot('second',tab,{x:116,y:68,width:816,height:392});
  console.log('PASS lazy cross-origin image while scrolling, not preloaded');
  await tab.locator('#next').evaluate(im=>{im.src='/img-new';return im.decode()});
  await until(s=>s.imagesBusy);
  await tab.locator('#next').evaluate(im=>im.remove());
  await until(s=>!s.imagesBusy);
  await tab.evaluate(()=>scrollTo(0,0));
  await tab.waitForTimeout(330);
  await tool.locator('#btnImages').click();
  await until(s=>!s.imagesOn && !s.imagesReady);
  const stopped=await snap();
  const restored=await changed(before,stopped);
  console.log('Restored',JSON.stringify(restored));
  // Require pixel identity at native resolution. Viewport resizing and scrolling
  // can change the sampled RGB values slightly. Check for residual overlays by
  // removing the entire extension host and comparing at the same viewport.
  assert.ok(await rawChapter()===baselinePixels,'Natural image pixels changed');
  assert.equal(await chapter.getAttribute('src'),'/img-first');
  assert.deepEqual(await chapter.boundingBox(),bounds);
  assert.deepEqual(await layers(),[]);
  await cd.detach();
  await tab.locator('[data-imt-images]').evaluate(host=>host.remove());
  const control=await snap();
  const residual=await changed(stopped,control);
  const reference=await changed(before,control);
  const repeat=await changed(control,await snap());
  console.log('Baseline without host',JSON.stringify({reference,repeat}));
  console.log('Residual after host removal',JSON.stringify(residual));
  // Even consecutive screenshots of the plain page can differ slightly here.
  // Constrain both count and amplitude, in addition to the strict no-layer,
  // source-pixel, ordinary toggle and export checks above and below.
  for (const d of [restored,reference,residual,repeat]){
    assert.ok(d.peak<=2 && d.changed<bounds.width*bounds.height*.005, JSON.stringify(d));
  }
  console.log('PASS source change, detach during recognition, scrolling back, global restore');
  // The file reader must also produce a usable PNG rather than just a list of OCR rows.
  const reader=await ctx.newPage();
  await reader.goto('chrome-extension://'+id+'/src/reader/index.html');
  await reader.locator('#file').setInputFiles({name:asset?'fixture.webp':'fixture.png',mimeType:asset?'image/webp':'image/png',buffer:data});
  await reader.locator('#ocr').waitFor();
  assert.equal(await reader.locator('#script').inputValue(),'auto');
  const filePixels=await reader.locator('#sheet canvas').evaluate(c=>c.toDataURL().split(',')[1]);
  await reader.locator('#ocr').click();
  await reader.locator('#lines .line').first().waitFor();
  assert.equal(await reader.locator('#lines .line').count(),asset?8:2);
  await reader.locator('#translate').click();
  await reader.locator('#confirm').click();
  await reader.locator('#count').filter({hasText:'已排入 '+(asset?8:2)+' 处'}).waitFor();
  await reader.locator('#download').click();
  const [dl]=await Promise.all([reader.waitForEvent('download'),reader.locator('#choices [data-format=png]').click()]);
  const exported=readFileSync(await dl.path());
  const fileDiff=await changed(Buffer.from(filePixels,'base64'),exported);
  console.log('PNG pixel delta',JSON.stringify(fileDiff));
  assert.ok(fileDiff.changed>1000 && fileDiff.per.every(n=>n>250) && fileDiff.spill===0);
  const guards=await reader.evaluate(async()=>{
    const {drawTranslation}=await import('./image.js');
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=1809;
    const a={text:'X',translation:'你好',box:{x:.1,y:.1,w:.12,h:.04}};
    const huge={...a,box:{x:.04,y:.14,w:.56,h:.83}};
    const out=drawTranslation(canvas,[huge,{...a,translation:'字'.repeat(430)},a,{...a,translation:'重复'}]);
    return out.placed;
  });
  assert.deepEqual(guards,[2]);
  console.log('PASS file reader, PNG export and oversized, overlapping and excessively long text rejected');
  assert.deepEqual(errors,[]);
} finally {
  await ctx?.close();server.close();cdn.close();
}
