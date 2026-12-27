// Optional public-page check. No account, only mock translations. Sites may change.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const root=path.resolve(process.env.IMT_EXT_ROOT||'.');
const temp=await mkdtemp(path.join(process.env.IMT_PROFILE_ROOT||os.tmpdir(),'public-layout-'));
const ctx=await chromium.launchPersistentContext(temp,{
  executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless:true,viewport:{width:1440,height:960},ignoreDefaultArgs:['--disable-extensions'],
  args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-sync','--disable-background-networking','--disable-renderer-backgrounding']
});
try{
  const cdp=await ctx.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:root});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  await worker.evaluate(()=>chrome.storage.sync.set({provider:'mock',autoTranslateAll:false,translateButtons:true,allowFallback:false,style:'muted',targetLang:'zh-CN'}));
  const modern=await worker.evaluate(()=>chrome.runtime.getManifest().content_scripts.some(c=>c.js.includes('src/content/terms.js')));
  const opt=await ctx.newPage();
  await opt.goto('chrome-extension://'+id+'/src/options.html');
  for (const [site,url] of [['github','https://github.com/cli/cli'],['mdn','https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/grid']]){
    const p=await ctx.newPage();
    try{
      const r=await p.goto(url,{waitUntil:'domcontentloaded',timeout:25000});
      console.log(site, r.status(),await p.title());
      if(!r.ok())throw Error('Page unavailable, status '+r.status());
      await p.waitForTimeout(3500);
      const send=(type,extra={})=>opt.evaluate(async({url,type,extra})=>{
        const tab=(await chrome.tabs.query({})).find(t=>t.url===url);
        return chrome.tabs.sendMessage(tab.id,{type,...extra});
      },{url:p.url(),type,extra});
      const read=()=>p.evaluate(()=>{
        const visible=e=>{
          const r=e.getBoundingClientRect();
          const x=r.left+r.width/2,y=r.top+r.height/2;
          return r.width>1&&r.height>1&&x>0&&x<innerWidth&&y>0&&y<innerHeight&&
            e.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})&&e.contains(document.elementFromPoint(x,y));
        };
        const raw=[...document.querySelectorAll('header button, header a,nav button,nav a, [role="navigation"] a, [role="navigation"] button')].filter(visible);
        const rect=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(n=>Math.round(n));};
        const labels=[...document.querySelectorAll('[data-imt-compact]')];
        const blocks=[...document.querySelectorAll('.imt-trans')];
        const over=e=>[e,...[e.parentElement,e.parentElement?.parentElement].filter(Boolean)].some(x=>x.clientWidth>1&&x.scrollWidth-x.clientWidth>2);
        const narrow=blocks.filter(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().width<=parseFloat(getComputedStyle(e).fontSize)*1.5);
        return {nav:raw.length,slots:labels.length,blocks:blocks.length,
          translatedNav:raw.filter(e=>e.matches('[data-imt-narrow]')||e.querySelector('[data-imt-narrow]')).length,
          pairs:raw.flatMap(e=>[e,...e.querySelectorAll('[data-imt-label]')].filter(s=>s.hasAttribute('data-imt-label')).map(s=>[s.textContent.trim().slice(0,35),s.dataset.imtLabel.slice(0,35)])),pageOverflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth),
          loading:[...blocks,...labels].filter(e=>/^\[译\]\s+Loading\b/i.test(e.dataset.imtLabel||e.textContent)).length,
          narrow:narrow.length,navOverflow:raw.filter(over).length,inlineNav:raw.filter(e=>e.closest('[data-imt-compact]')||e.querySelector('[data-imt-compact]')).length,navBlocks:raw.filter(e=>e.querySelector('.imt-trans')).length,
          boxes:raw.map(rect)};
      });
      const initial=await read();
      await send('imt:set-page',{on:true});
      await p.waitForTimeout(2000);
      for(let i=0;i<35&&(await send('imt:get-state')).pageProgress.busy;i++)await p.waitForTimeout(320);
      const result=await read(), progress=(await send('imt:get-state')).pageProgress;
      if(process.env.IMT_PROFILE_ROOT) await p.screenshot({path:path.join(process.env.IMT_PROFILE_ROOT,site+'-test.png'),animations:'disabled',timeout:6000}).catch(()=>{});
      const diff=(a,b)=>Math.max(a.length,b.length)-a.filter((box,index)=>JSON.stringify(box)===JSON.stringify(b[index])).length;
      const changed=diff(initial.boxes,result.boxes);
      let hover=null;
      if (site==='github') {
        const target=p.locator('nav a[href="/cli/cli/issues"]').first();
        if(await target.isVisible()) {
          await target.hover({timeout:4000});
          await p.waitForTimeout(480);
          hover=await target.evaluate(a=>{
            const direct=a.matches('[data-imt-narrow]')||a.querySelector('[data-imt-narrow]');
            const text=document.querySelector('#imt-compact-host')?.shadowRoot.textContent;
            return direct?text==='Issues':!!text && (text.includes('[译] Issues')||text==='议题');
          });
          await p.mouse.move(0,0);
        }
      }
      await send('imt:set-page',{on:false});
      await p.waitForTimeout(350);
      const restored=await read(),after=diff(initial.boxes,restored.boxes);
      if(process.env.IMT_PROFILE_ROOT)await writeFile(path.join(process.env.IMT_PROFILE_ROOT,site+'-layout.json'),JSON.stringify({url,progress,initial,result,restored,changed,after,hover}));
      console.log(JSON.stringify({site,progress,initial,result,restored,changed,after,hover},(k,v)=>k==='boxes'?undefined:v));
      assert.ok(progress.done>0 && !progress.busy && !progress.failed,'Translation did not finish');
      assert.ok(initial.nav>0,'No navigation matched');
      assert.equal(changed,0,'Navigation moved');
      assert.equal(after,0,'Restoring the page left navigation shifted');
      assert.equal(result.narrow,0,'Found a single-character translation column');
      assert.ok(result.pageOverflow<=initial.pageOverflow,'New horizontal overflow');
      assert.ok(result.navOverflow<=initial.navOverflow,'New navigation overflow');
      assert.equal(restored.slots+restored.blocks,0,'Labels left after restoration');
      if (modern) {
        assert.ok(result.translatedNav>0,'No translated navigation labels were directly visible');
        if(site==='github') {
          assert.ok(result.pairs.some(([s,t])=>s==='Actions' && t==='工作流'));
          assert.ok(result.pairs.some(([s,t])=>s==='Issues' && t==='议题'));
        }
      }
      if (site==='github') assert.equal(hover,true,'Issues hover was not verified');
    }catch(e){console.error(site,e.message.slice(0,300));process.exitCode=1;}
    finally{await p.close()}
  }
}finally{
  await ctx.close();
  if(path.basename(temp).startsWith('public-layout-'))await rm(temp,{recursive:true,force:true,maxRetries:3});
}
