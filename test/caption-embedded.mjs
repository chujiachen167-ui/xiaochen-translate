// A real unpacked extension and a course page with cross-origin YouTube frames.
// All HTTP content and translations are synthetic. No login, API key or external requests.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const root=path.resolve(process.env.IMT_EXT_ROOT||'.');
const baseline=process.argv.includes('--baseline');
const profile=await mkdtemp(path.join(process.env.IMT_PROFILE_ROOT||os.tmpdir(),'imt-course-'));
const course='https://www.animationmentor.com/blog/free-workshop-your-first-animation/';
const standard='https://www.youtube.com/embed/a1234567890?rel=0';
const privateUrl='https://www.youtube-nocookie.com/embed/b1234567890?playsinline=1';
const frame=(src,key='lesson',width=790)=>'<iframe id="'+key+'" width="'+width+'" height="440" allowfullscreen src="'+src+'"></iframe>';
const shell=video=>'<!doctype html><meta charset=utf-8><title>Sample animation workshop</title><main><h1>Free workshop</h1>'+
  video+'<p>First, open the animation editor to begin creating your very first project.</p></main>';
const player=(name,cc=true)=>'<!doctype html><meta charset=utf-8><title>'+name+' - YouTube</title>'+
  '<div id="movie_player" style="position:relative;background:#171725;height:340px">'+
  '<video muted></video><button class="ytp-subtitles-button" aria-pressed="false" '+(cc?'':'disabled')+
  ' onclick="this.setAttribute(\'aria-pressed\',\'true\')">CC</button><div class="ytp-caption-window-container">'+
  '<span class="ytp-caption-segment">'+(cc?name:'')+'</span></div></div>';
const events=[{tStartMs:0,dDurationMs:3500,segs:[{utf8:'First steps'}]},
  {tStartMs:3500,dDurationMs:3100,segs:[{utf8:'Next movement'}]}];
let ctx,tab,popup;
const errors=[];
try {
  ctx=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,viewport:{width:1200,height:850},ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-background-networking',
      '--mute-audio','--disable-sync','--disable-breakpad','--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND','--disable-renderer-backgrounding','--autoplay-policy=no-user-gesture-required']
  });
  ctx.setDefaultTimeout(6500);
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await ctx.route(/^https?:/,r=>{
    const u=new URL(r.request().url());
    const html=body=>r.fulfill({contentType:'text/html; charset=utf-8',body});
    if(u.hostname==='www.animationmentor.com')return html(shell(frame(standard)));
    if(u.hostname==='course.test')return html(shell(''));
    if(u.hostname==='wrapper.test')return html(frame(privateUrl,'inner',430));
    if(u.hostname==='youtube.com.example.test')return html(player('Unrelated player'));
    if(u.hostname==='www.youtube.com' || u.hostname==='www.youtube-nocookie.com'){
      if(u.pathname==='/api/timedtext')return r.fulfill({json:{events}});
      if(u.pathname.startsWith('/embed/c'))return html(player('No captions',false));
      if(u.pathname.startsWith('/embed/b'))return html(player('Second lesson'));
      return html(player('First steps'));
    }
    return r.abort();
  });
  const session=await ctx.browser().newBrowserCDPSession();
  const {id}=await session.send('Extensions.loadUnpacked',{path:root});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const version=await worker.evaluate(async()=>{
    await chrome.storage.sync.set({provider:'mock',allowFallback:false,youtube:{autoStart:true,autoEnableCC:true,hideNative:true}});
    return chrome.runtime.getManifest().version;
  });
  tab=await ctx.newPage();await tab.goto(course);
  const message=msg=>worker.evaluate(async msg=>{
    const t=(await chrome.tabs.query({})).find(t=>/^https?:/.test(t.url||''));
    return chrome.tabs.sendMessage(t.id,msg);
  },msg);
  const state=()=>message({type:'imt:get-state'});
  const open=async()=>{
    popup=await ctx.newPage();await popup.setViewportSize({width:376,height:600});
    await tab.bringToFront();
    await popup.goto('chrome-extension://'+id+'/src/popup.html');
    await popup.waitForFunction(()=>!document.querySelector('#btnPage').disabled);
  };
  const shot=async name=>{
    if(process.env.IMT_EMBED_SHOTS)await popup.screenshot({path:path.join(process.env.IMT_EMBED_SHOTS,name+'.png'),fullPage:true});
    assert.ok(await popup.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  await open();
  const found=await popup.locator('#btnSubtitle').isVisible();
  console.log({version,id,found,main:await popup.locator('#mainAction button').first().getAttribute('id')});
  await shot('course-'+version);
  if(baseline){
    assert.equal(found,false);console.log('Old popup lacks the subtitle button.');
  }else{
    assert.equal(found,true);
    assert.equal(await popup.locator('#mainAction button').getAttribute('id'),'btnPage');
    const first=tab.frameLocator('#lesson');
    assert.equal(await first.locator('.imt-yt').count(),0);
    assert.equal(await first.locator('button').getAttribute('aria-pressed'),'false');
    assert.equal(await first.locator('.imt-trans').count(),0);
    const initial=await state();
    assert.ok(initial.ytEmbedded && !initial.ytWanted && !initial.isYouTube && !initial.videoPage);
    assert.equal(initial.ytFrames.length,1);
    await popup.locator('#btnSubtitle').click();
    await first.getByText('[译] First steps',{exact:true}).waitFor();
    assert.equal(await first.locator('button').getAttribute('aria-pressed'),'true');
    assert.equal(await tab.locator('.imt-yt').count(),0);
    assert.equal((await state()).enabled,false);
    await tab.frames().find(f=>f.url()===standard).evaluate(async()=>{
      await (await fetch('/api/timedtext?v=a1234567890&lang=en')).text();
    });
    await popup.locator('#ytState').filter({hasText:'字幕时间轴'}).waitFor();
    await shot('course-enabled');
    await popup.locator('#btnPage').click();
    await tab.locator('p .imt-trans').waitFor();
    await popup.locator('#btnPage').click();
    await tab.locator('p .imt-trans').waitFor({state:'detached'});
    assert.equal(await first.locator('.imt-yt-dst').textContent(),'[译] First steps');
    await popup.locator('#btnSubtitle').click();
    await first.locator('.imt-yt').waitFor({state:'detached'});
    assert.equal(await first.locator('#movie_player.imt-yt-hide-native').count(),0);
    console.log('PASS course popup, CC, overlay, timedtext, independent article toggle and disable');
    // Use Chrome's actual toolbar surface too. Close and reopen it mid-session.
    const toolbar=async label=>{
      await tab.bringToFront();
      await worker.evaluate(()=>chrome.action.openPopup());
      await popup.waitForFunction(label=>{
        const view=chrome.extension.getViews({type:'popup'})[0];
        const el=view?.document.querySelector('#ytCard.embedded:not([hidden]) #btnSubtitle');
        return el && !el.disabled && el.getBoundingClientRect().width && el.innerText.trim()===label;
      },label,{polling:80});
      return popup.evaluate(()=>{
        const doc=chrome.extension.getViews({type:'popup'})[0].document;
        const entry=doc.querySelector('#ytCard');
        const details={title:doc.querySelector('#secondaryLabel').textContent,
          justBelow:doc.querySelector('#mainAction').nextElementSibling===entry,
          noOverflow:doc.documentElement.scrollWidth<=doc.defaultView.innerWidth};
        doc.querySelector('#btnSubtitle').click();
        return details;
      });
    };
    const closeToolbar=async()=>{
      await popup.evaluate(()=>chrome.extension.getViews({type:'popup'})[0]?.close());
      await popup.waitForFunction(()=>!chrome.extension.getViews({type:'popup'}).length,null,{polling:80});
    };
    assert.deepEqual(await toolbar('开启双语字幕'),{title:'内嵌 YouTube',justBelow:true,noOverflow:true});
    await first.getByText('[译] First steps',{exact:true}).waitFor();
    await closeToolbar();
    assert.equal((await state()).ytEnabled,true);
    await toolbar('关闭双语字幕');
    await first.locator('.imt-yt').waitFor({state:'detached'});
    await closeToolbar();
    console.log('PASS actual Chrome toolbar, start, close, reopen and disable in the embedded player');
    const insert=async markup=>tab.locator('main').evaluate((m,html)=>m.insertAdjacentHTML('beforeend',html),markup);
    await insert(frame(privateUrl,'extra',480));
    const second=tab.frameLocator('#extra');
    await second.locator('video').waitFor({state:'attached'});
    await popup.locator('#embedPicker').waitFor();
    // A smaller, actively playing embed must beat the idle, larger video.
    await second.locator('video').evaluate(async v=>{
      const canvas=document.createElement('canvas');
      const surface=canvas.getContext('2d');
      v.srcObject=canvas.captureStream(8);
      surface.fillRect(0,0,60,60);
      v.muted=true;
      await v.play();
    });
    const playing=await state();
    assert.equal(playing.ytVideoId,'b1234567890');
    assert.equal(playing.ytWanted,false);
    await second.locator('video').evaluate(v=>{
      v.pause();v.srcObject.getTracks().forEach(t=>t.stop());v.srcObject=null;
    });
    await popup.locator('#embedPicker').selectOption({index:1});
    await popup.waitForFunction(()=>document.querySelector('#embedPicker').title.includes('Second lesson'));
    await popup.locator('#btnSubtitle').click();
    await second.getByText('[译] Second lesson',{exact:true}).waitFor();
    assert.equal(await first.locator('.imt-yt').count(),0);
    await shot('course-multiple');
    const oldDoc=(await state()).ytEmbedId;
    assert.notEqual(oldDoc,initial.ytEmbedId);
    await tab.locator('#extra').evaluate(el=>el.remove());
    await popup.locator('#embedPicker').waitFor({state:'hidden'});
    assert.equal((await message({type:'imt:set-yt',embedId:oldDoc,on:true})).ok,false);
    assert.equal(await first.locator('.imt-yt').count(),0);
    await message({type:'imt:set-yt',toggle:true});
    await first.locator('.imt-yt-show').waitFor();
    await message({type:'imt:set-yt',toggle:true});
    await first.locator('.imt-yt').waitFor({state:'detached'});
    console.log('PASS late second iframe, playing priority, privacy domain, chooser, stale target and shortcut routing');
    await tab.locator('#lesson').evaluate(el=>el.remove());
    await insert(frame('https://youtube.com.example.test/embed/d1234567890','wrong'));
    await popup.locator('#ytCard').waitFor({state:'hidden'});
    assert.equal(await tab.frameLocator('#wrong').locator('.imt-yt').count(),0);
    await insert('<iframe id="lazy" data-src="'+privateUrl+'"></iframe>');
    await popup.locator('#ytOpenSource').waitFor();
    assert.equal(await popup.locator('#btnSubtitle').isVisible(),false);
    assert.match(await popup.locator('#ytState').textContent(),/请先在网页中播放视频/);
    assert.equal(await popup.locator('#ytOpenSource').getAttribute('href'),'https://www.youtube.com/watch?v=b1234567890');
    await tab.locator('#lazy').evaluate(el=>{el.src=el.dataset.src;});
    await popup.locator('#btnSubtitle').waitFor();
    await popup.locator('#btnSubtitle').click();
    await tab.frameLocator('#lazy').getByText('[译] Second lesson',{exact:true}).waitFor();
    await tab.locator('#lazy').evaluate(el=>el.remove());
    await insert(frame('https://wrapper.test/child','wrapper',640));
    const nested=tab.frameLocator('#wrapper').frameLocator('#inner');
    await nested.locator('video').waitFor({state:'attached'});
    await popup.locator('#subtitleLabel').filter({hasText:'开启双语字幕'}).waitFor();
    await popup.locator('#btnSubtitle').click();
    await nested.getByText('[译] Second lesson',{exact:true}).waitFor();
    console.log('PASS lookalike host ignored, lazy load, source link and nested cross-origin frame');
    await tab.locator('#wrapper').evaluate(el=>el.remove());
    await insert(frame('https://www.youtube.com/embed/c1234567890','silent'));
    await tab.frameLocator('#silent').locator('video').evaluate(v=>{v.currentTime=2;});
    await popup.locator('#subtitleLabel').filter({hasText:'开启双语字幕'}).waitFor();
    await popup.locator('#btnSubtitle').click();
    await popup.locator('#ytState').filter({hasText:'可用的 CC 字幕'}).waitFor();
    await shot('course-no-cc');
    assert.equal(await popup.locator('#ytOpenSource').getAttribute('href'),'https://www.youtube.com/watch?v=c1234567890');
    const [reader]=await Promise.all([ctx.waitForEvent('page'),popup.locator('#btnReader').click()]);
    await reader.getByText('图片与漫画',{exact:true}).waitFor();
    assert.ok(await reader.getByText('PDF',{exact:true}).isVisible());
    await tab.goto(privateUrl);
    await tab.locator('.imt-yt-show').waitFor();
    assert.equal(await tab.locator('.imt-yt').count(),1);
    assert.ok((await state()).videoPage);
    assert.deepEqual(errors,[]);
    console.log('PASS missing CC, popup to file reader, direct /embed/ playback');
  }
} finally {
  await ctx?.close();
  if(path.basename(profile).startsWith('imt-course-'))await rm(profile,{recursive:true,force:true,maxRetries:4});
}
