// Real Chrome extension with a fresh temporary profile and only synthetic samples.
// npm install --no-save playwright-core   then run node test/reader-image.mjs
// Set IMT_BROWSER and IMT_EXT_ROOT to test a specific browser / unpacked ZIP.
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
const {chromium} = await import(process.env.IMT_PLAYWRIGHT_PATH
  ? pathToFileURL(process.env.IMT_PLAYWRIGHT_PATH).href : 'playwright-core');
const context = await chromium.launchPersistentContext('', {
  executablePath:process.env.IMT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless:true, ignoreDefaultArgs:['--disable-extensions'],
  args:['--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking']
});
const root=path.resolve(process.env.IMT_EXT_ROOT || '.');
const remote = [];
const errors = [];
try {
  await context.route(/^https?:\/\//, route => {
    remote.push(new URL(route.request().url()).hostname);
    return route.abort();
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:root});
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console',msg=>{if (['error','warning'].includes(msg.type())) console.error(msg.text().slice(0,280));});
  await page.goto('chrome-extension://'+id+'/src/options.html');
  await context.setOffline(true);
  const result=await page.evaluate(async out=>{
    const {openImage,recognize,drawTranslation}=await import('./reader/image.js');
    function sheet(width=1200,height=740) {
      const c=document.createElement('canvas'); c.width=width; c.height=height;
      const b=c.getContext('2d',{willReadFrequently:true});
      b.fillStyle='#fff';b.fillRect(0,0,width,height);
      b.fillStyle='#000';b.font='bold 44px Arial';
      return [c,b];
    }
    const [c,b]=sheet();
    b.fillStyle='#decfa7';
    b.fillRect(0,0,c.width,c.height);
    function bubble(cx,cy,label) {
      b.fillStyle='#fff';
      b.beginPath(); b.ellipse(cx,cy,262,120,0,0,Math.PI*2); b.fill();
      b.lineWidth=4;b.stroke();
      b.fillStyle='#000'; b.textAlign='center'; b.fillText(label,cx,cy+12);
    }
    bubble(330,206,'HELLO WORLD');
    bubble(835,522,'OPEN THE DOOR');
    async function toFile(source,type='image/png') {
      const data=await new Promise(resolve=>source.toBlob(resolve,type));
      return new File([data],'comic.'+type.split('/')[1],{type});
    }
    const source=await openImage(await toFile(c));
    const {preview}=await source.sections[0].load();
    const progress=[];
    const items=await recognize(preview,{onProgress:p=>progress.push(p)});
    const box={x:0.5,y:0.63,w:0.4,h:0.15};
    const crop=await recognize(preview,{box});
    const base=preview.toDataURL();
    const translated=drawTranslation(preview,items.map((s,i)=>({...s,translation:i?'':'你好，世界'})));
    const target=translated.toDataURL();
    const src=preview.getContext('2d');
    const orig=src.getImageData(0,0,1200,740).data;
    const dst=translated.getContext('2d').getImageData(0,0,1200,740).data;
    let edited=0,spill=0;
    for (let i=0;i<dst.length;i+=4) {
      if (orig[i]===dst[i] && orig[i+1]===dst[i+1] && orig[i+2]===dst[i+2]) continue;
      if (i/4%1200<620 && i/4/1200<390) edited++; else spill++;
    }
    const unchanged=preview.toDataURL()===base;
    source.dispose();
    const languages={};
    for(const [language,value] of [['jpn','こんにちは世界'],['jpn_vert','こんにちは世界'],['chi_sim','欢迎来到上海']]) {
      const vertical=language==='jpn_vert';
      const [canvas,ctx]=vertical?sheet(200,610):sheet(900,200);
      ctx.font=language==='chi_sim'?'70px "Microsoft YaHei"':'65px "Yu Gothic", "MS Gothic", sans-serif';
      if (vertical) [...value].forEach((letter,i)=>ctx.fillText(letter,60,90+76*i));
      else ctx.fillText(value,80,116);
      languages[language]=await recognize(canvas,{language});
    }
    const formats=[];
    for(const mime of ['image/jpeg','image/webp']) {
      const f=await openImage(await toFile(c,mime));formats.push((await f.sections[0].load()).preview.width);f.dispose();
    }
    const [blank]=sheet(100,100);
    const empty=await recognize(blank);
    const ac=new AbortController();
    const cancel=recognize(c,{signal:ac.signal});
    ac.abort();
    const cancelled=await cancel.then(()=>false,e=>e.name==='AbortError');
    const oversized=new DataView(new ArrayBuffer(40));
    oversized.setUint32(0,0x89504e47);oversized.setUint32(16,32000);oversized.setUint32(20,4800);
    const guard=await Promise.all([
      openImage(new File(['<svg onload="alert(1)"/>'],'bad.png')),
      openImage(new File([oversized],'huge.png')),
      recognize(c,{language:'../eng'}),
      recognize(c,{box:{x:-1,y:0,w:0.1,h:0.1}}),
      source.sections[0].load()
    ].map(op=>op.then(()=>false,()=>true)));
    return {items,crop,progress,edited,spill,unchanged,formats,guard,languages,empty,cancelled,
      original:out?base:null,output:out?target:null};
  },Boolean(process.env.IMT_OCR_FIXTURE_DIR));
  const {original,output,...summary}=result;
  console.log(JSON.stringify(summary));
  if (original) for (const [name,data] of Object.entries({original,output})) {
    fs.writeFileSync(path.join(process.env.IMT_OCR_FIXTURE_DIR,name+'.png'),Buffer.from(data.split(',')[1],'base64'));
  }
  assert.deepEqual(remote,[]);
  assert.deepEqual(errors,[]);
  assert.equal(summary.items.length,2);
  assert.match(summary.items[0].text,/hello world/i);
  assert.match(summary.items[1].text,/open the door/i);
  assert.equal(summary.crop.length,1);
  assert.equal(summary.crop[0].text,'OPEN THE DOOR');
  assert.ok(summary.crop[0].box.x>=0.5);
  assert.ok(summary.progress[0]===0 && summary.progress.at(-1)===1 && summary.progress.every((p,i,a)=>!i||p>=a[i-1]));
  assert.ok(summary.edited>3000 && summary.spill===0 && summary.unchanged);
  assert.ok(summary.guard.every(Boolean));
  assert.deepEqual(summary.formats,[1200,1200]);
  assert.deepEqual(summary.empty,[]);
  assert.ok(summary.cancelled);
  assert.equal(summary.languages.jpn[0].text,'こんにちは世界');
  assert.equal(summary.languages.jpn_vert[0].text,'こんにちは世界');
  assert.equal(summary.languages.chi_sim[0].text,'欢迎来到上海');
  console.log('PASS offline OCR, four language packs, speech balloons, crop, lettering, guards and abort');
  const layouts=await page.evaluate(async()=>{
    const {drawTranslation}=await import('./reader/image.js');
    const results=[];
    for(const [dark,w,h,text] of [[false,130,49,'嘿！回去工作！'],[true,134,54,'可能不够强。'],
      [false,92,72,'“回去工作！别发呆。”'],[true,100,80,'一起走吧？！']]){
      const src=document.createElement('canvas');
      src.width=480;src.height=400;
      const ctx=src.getContext('2d',{willReadFrequently:true});
      const grad=ctx.createLinearGradient(60,0,60+w,0);
      grad.addColorStop(0,dark?'#132037':'#d1faca');
      grad.addColorStop(1,dark?'#333f58':'#b6d8bc');
      ctx.fillStyle=grad;ctx.fillRect(0,0,480,400);
      ctx.fillStyle=dark?'#fff':'#111';
      // An outline crosses the top-left corner. The interior strokes are
      // the source letters, far enough from the translated baseline to probe.
      ctx.fillRect(56,63,10,2);
      const sample=(c,x,y)=>[...c.getContext('2d').getImageData(x,y,1,1).data];
      const blank=sample(src,83,69);
      for(let x=82;x<50+w;x+=9)ctx.fillRect(x,68,3,8);
      for(let x=82;x<50+w;x+=9)ctx.fillRect(x,60+h-16,3,8);
      const segments=[{translation:text,box:{x:60/480,y:60/400,w:w/480,h:h/400}}];
      const proto=CanvasRenderingContext2D.prototype,original=proto.fillText;
      const lines=[];
      let layer;
      try{
        proto.fillText=function(value,...args){lines.push(value);return original.call(this,value,...args);};
        layer=drawTranslation(src,segments,true);
      }finally{proto.fillText=original;}
      const flat=drawTranslation(src,segments);
      ctx.drawImage(layer,0,0);
      results.push({lines,text,blank,clean:sample(flat,83,69),edge:sample(layer,62,64)[3],
        untouched:sample(layer,68,63)[3],identical:src.toDataURL()===flat.toDataURL()});
    }
    return results;
  });
  for(const [idx,r] of layouts.entries()){
    assert.equal(r.lines.join(''),r.text);
    assert.ok(!r.lines.some(l=>/^[。！？”，、]/u.test(l)||/[“（]$/u.test(l)));
    assert.equal(r.edge,0,'do not paint over the balloon border');
    assert.equal(r.untouched,0,'keep unlettered gradients transparent');
    assert.ok(r.identical,'layer and exported image must agree');
    if(idx<2){
      assert.equal(r.lines.length,1);
      assert.ok(r.blank.every((c,k)=>Math.abs(c-r.clean[k])<=4),'ink should blend into the local colour');
    }
  }
  console.log('PASS punctuation, colour gradients, reversed captions, outlines and transparent overlay vs export');
} finally {
  await context.close();
}
