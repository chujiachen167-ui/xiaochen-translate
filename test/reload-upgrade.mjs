// Upgrade an unpacked *test copy*, leaving real browser profiles untouched.
// IMT_PREVIOUS_ROOT points to the old unpacked extension. IMT_EXT_ROOT is the new one.
import {chromium} from 'playwright-core';
import {readFile,mkdtemp,cp,rm,mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'node:http';
const previous=process.env.IMT_PREVIOUS_ROOT;
assert.ok(previous,'Specify IMT_PREVIOUS_ROOT');
const current=path.resolve(process.env.IMT_EXT_ROOT||'.');
const manifest=async dir=>JSON.parse(await readFile(path.join(dir,'manifest.json'),'utf8'));
const old=await manifest(previous),next=await manifest(current);
const temp=await mkdtemp(path.join(process.env.IMT_PROFILE_ROOT||os.tmpdir(),'imt-upgrade-'));
const folder=path.join(temp,'extension');
async function copy(dir){
  await mkdir(folder,{recursive:true});
  for(const part of ['icons','src','manifest.json'])
    await cp(path.join(dir,part),path.join(folder,part),{recursive:true});
}
let ctx;
const server=createServer((req,res)=>{
  res.writeHead(200,{'content-type':'text/html;charset=utf-8'});
  res.end('<html lang="en"><nav style="font:14px/24px Arial;width:250px"><button style="width:230px;height:32px;text-align:left">Moderation</button></nav><p>Test page.</p></html>');
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const site='http://127.0.0.1:'+server.address().port+'/';
  await copy(previous);
  ctx=await chromium.launchPersistentContext(path.join(temp,'profile'),{
    executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,viewport:{width:1280,height:890},ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-sync','--disable-background-networking','--disable-renderer-backgrounding',
      '--disable-breakpad','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  ctx.setDefaultTimeout(8000);
  const cdp=await ctx.browser().newBrowserCDPSession();
  const extensions=await ctx.newPage();
  await extensions.goto('chrome://extensions/');
  const dev=extensions.locator('#devMode');
  await dev.waitFor();
  console.log('initial',await dev.evaluate(el=>[el.checked,el.getAttribute('aria-checked'),el.tagName]));
  if(!await dev.evaluate(el=>el.checked))await dev.click();
  await extensions.waitForTimeout(500);
  assert.equal(await dev.evaluate(el=>el.checked),true);
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:folder});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const prefs={provider:'mock',targetLang:'zh-CN',translateButtons:true,style:'muted',fontScale:1.05,
    autoSites:['preferences.invalid'],youtube:{fontSize:30,autoStart:process.env.IMT_OLD_CAPTION_PREF==='on'}};
  const version=await worker.evaluate(async settings=>{
    await chrome.storage.sync.set({...settings,openai:{
      baseUrl:'https://example.invalid/v1', model:'fixture', apiKey:'upgrade-fixture-only'
    }});
    await chrome.storage.local.set({testMarker:'saved-locally'});
    return chrome.runtime.getManifest().version;
  },prefs);
  assert.equal(version,old.version);
  const page=await ctx.newPage();await page.goto(site);
  await extensions.bringToFront();
  const item=extensions.locator('extensions-item#'+id);
  await item.waitFor();
  await item.locator('#dev-reload-button').waitFor();
  await copy(current);
  await item.locator('#dev-reload-button').click();
  await item.locator('#version').filter({hasText:next.version}).waitFor({state:'attached'});
  assert.equal(await item.evaluate(el=>el.data.state),'ENABLED');
  const nextWorker=await ctx.newPage();
  await nextWorker.goto('chrome-extension://'+id+'/src/options.html');
  await nextWorker.waitForTimeout(250);
  const info=await nextWorker.evaluate(async keys=>({
    id:chrome.runtime.id,version:chrome.runtime.getManifest().version,prefs:await chrome.storage.sync.get(keys),
    marker:(await chrome.storage.local.get('testMarker')).testMarker
  }),Object.keys(prefs));
  assert.equal(info.id,id);
  assert.equal(info.version,next.version);
  assert.deepEqual(info.prefs,prefs);
  assert.equal(info.marker,'saved-locally');
  // This is a disposable test profile seeded with a dummy endpoint only.
  await nextWorker.waitForFunction(async()=>{
    const model=(await chrome.storage.sync.get('openai')).openai;
    const values=await chrome.storage.local.get(null);
    return model?.model==='fixture' && !Object.hasOwn(model,'apiKey') &&
      Object.entries(values).some(([k,v])=>k.startsWith('imtModel:https://example.invalid/') && v==='upgrade-fixture-only');
  });
  await page.bringToFront();
  const send=(type,data={})=>nextWorker.evaluate(async({site,type,data})=>{
    const tab=(await chrome.tabs.query({})).find(t=>t.url===site);
    return chrome.tabs.sendMessage(tab.id,{type,...data}).catch(()=>null);
  },{site,type,data});
  const beforeRefresh=!!(await send('imt:get-state'))?.ok;
  await page.reload();
  await page.waitForTimeout(400);
  assert.equal((await send('imt:set-page',{on:true}))?.enabled,true);
  await page.locator('button[data-imt-label="内容审核"]').waitFor();
  assert.equal((await send('imt:set-page',{on:false}))?.enabled,false);
  assert.equal(await page.locator('[data-imt-label]').count(),0);
  console.log(JSON.stringify({from:version,to:info.version,clickedReloadOnce:true,idStable:true,prefsPreserved:true,
    localPreserved:true,testKeyMigrated:true,captionAutoStart:info.prefs.youtube.autoStart,
    existingTabReady:beforeRefresh,translatedAfterRefresh:true}));
}finally{
  await ctx?.close();
  server.closeAllConnections();server.close();
  if(path.basename(temp).startsWith('imt-upgrade-'))await rm(temp,{recursive:true,force:true,maxRetries:4});
}
