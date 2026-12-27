// Real unpacked extension, fresh Chrome profile, deterministic local translation.
// Set IMT_EXT_ROOT to an unpacked build. --baseline only records regressions.
import assert from 'node:assert/strict';
import {readFile, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {chromium} from 'playwright-core';
const root=path.resolve(process.env.IMT_EXT_ROOT||'.');
const {version}=JSON.parse(await readFile(path.join(root,'manifest.json'),'utf8'));
const before=process.argv.includes('--baseline');
const shots=process.env.IMT_DENSE_SHOTS;
const profile=await mkdtemp(path.join(process.env.IMT_PROFILE_ROOT||os.tmpdir(),'reader-'));
const fixture=await readFile(new URL('./fixtures/dense-ui.html',import.meta.url));
const termsFixture=await readFile(new URL('./fixtures/nav-terms.html',import.meta.url));
const dict={
  'A note about moderation.':'关于适度的说明。','Delete repository':'删除仓库',Copilot:'副驾驶',
  General:'常规',Access:'访问权限',Collaborators:'协作者',Moderation:'内容管理',Rulesets:'规则集',Branches:'分支',Actions:'工作流',
  'Code and automation':'代码和自动化',Planning:'规划','Secrets and variables':'机密与变量',Applications:'应用程序',Pages:'页面',Integrations:'集成',
  Save:'保存更改并通知所有协作者', Tools:'工具',Rename:'重命名','Template repository':'模板仓库',
  'Repository name':'仓库名称',Features:'功能',Wikis:'维基文档','Restrict editing to collaborators only':'仅允许协作者编辑',
  Loading:'加载中',Environments:'环境',Name:'名称','Access level':'访问级别',Region:'区域',Production:'生产环境',Restricted:'受限',
  East:'东部数据中心',Owner:'所有者',Invite:'邀请',Go:'前往','Download updates':'下载更新','Fixed height help text':'固定高度的帮助文字',
  'Keep documentation for your project in one place.':'将项目文档集中存放，便于团队查阅。',
  'Everyone can read public pages. Only members can edit them.':'所有人均可阅读公开页面，只有成员可以编辑。',
  'Other teams can start a project from this template. Learn more about templates.':'其他团队可以使用此模板创建项目。了解更多模板信息。',
  'Loading data in small batches can improve performance.':'分批加载数据可以提升性能。',
  'Closed detail body':'已展开的说明',Editor:'编辑者', 'Wait please':'请稍候', 'Billing':'账单'
};
const calls=[],errors=[],external=[];
let hold;
const server=createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Headers','*');
  if(req.method==='OPTIONS')return res.end();
  if (req.method!=='POST') {res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(req.url==='/terms'?termsFixture:fixture);}
  let body='';
  for await(const data of req)body+=data;
  const texts=JSON.parse(JSON.parse(body).messages[1].content);
  calls.push(...texts);
  if(texts.includes('Wait please')&&hold)await hold;
  res.setHeader('Content-Type','application/json');
  const t=texts.map(text=>dict[text]||'译文 '+text);
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({t})}}]}));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let ctx;
try{
  if(shots)await mkdir(shots,{recursive:true});
  ctx=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,viewport:{width:1280,height:930},ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-sync','--disable-background-networking','--disable-renderer-backgrounding']
  });
  ctx.setDefaultTimeout(7000);
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await ctx.route(/^https?:/,r=>{
    if(new URL(r.request().url()).origin===origin)return r.continue();
    external.push(r.request().url());return r.abort();
  });
  const cdp=await ctx.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:root});
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  await worker.evaluate(base=>chrome.storage.sync.set({provider:'openai',targetLang:'zh-CN',translateButtons:true,
    openai:{baseUrl:base+'/v1',model:'dense-layout'},style:'muted',allowFallback:false,narrowFirst:false,uiTerms:false}),origin);
  const options=await ctx.newPage();
  await options.goto('chrome-extension://'+id+'/src/options.html');
  const p=await ctx.newPage();
  await p.goto(origin+'/my-workspace');
  await p.waitForTimeout(200);
  const send=(type,extra={})=>options.evaluate(async({origin,type,extra})=>{
    const tab=(await chrome.tabs.query({})).find(t=>t.url?.startsWith(origin+'/'));
    return chrome.tabs.sendMessage(tab.id,{type,...extra});
  },{origin,type,extra});
  const change=values=>options.evaluate(values=>chrome.storage.sync.set(values),values);
  const toggle=on=>send('imt:set-page',{on});
  const settle=async()=>{
    await p.waitForTimeout(260);
    for(let i=0;i<60;i++){
      const state=await send('imt:get-state');
      if(!state.pageProgress?.busy)return state;
      await p.waitForTimeout(90);
    }
    throw Error('Page translation did not settle');
  };
  const shot=async name=>{
    if(!shots)return;
    await p.mouse.move(1,1);
    await p.waitForTimeout(240);
    await p.screenshot({path:path.join(shots,name+'-'+version+'.png'),animations:'disabled'});
  };
  const original=()=>p.evaluate(()=>[...document.querySelectorAll('[data-check]')].map(el=>{
    const rect=el.getBoundingClientRect();
    return [el.id,rect.x,rect.y,rect.width,rect.height];
  }));
  const snapshot=()=>p.evaluate(()=>{
    const selectors='[data-imt-label],.imt-trans';
    const labels=el=>[...el.querySelectorAll(selectors)].map(n=>n.getAttribute('data-imt-label')||n.textContent);
    const result={};
    for(const id of ['general','moderate','team','secrets','save','tools','policy','east','pinned','flatParent','explain','prose','live']) {
      const el=document.getElementById(id);
      result[id]=[...(el.matches('[data-imt-label]')?[el.dataset.imtLabel]:[]),...labels(el)];
    }
    result.loading=labels(document.querySelector('article')).filter(t=>t.includes('加载中')).length;
    result.overflows=[...document.querySelectorAll('[data-check],th,td,#pinned')].filter(n=>n.scrollWidth>n.clientWidth+1||n.scrollHeight>n.clientHeight+1).map(n=>n.id);
    result.pageOverflow=document.documentElement.scrollWidth-innerWidth;
    result.collisions=[...document.querySelectorAll('.spinner .imt-trans')].filter(n=>{
      const r=n.getBoundingClientRect(),b=n.closest('.spinner').nextElementSibling.getBoundingClientRect();
      return r.top<b.bottom&&r.bottom>b.top;
    }).length;
    return result;
  });
  const boxes=await original();
  await shot('source');
  await toggle(true);
  const initial=await settle();
  await p.waitForTimeout(2250);
  await shot('settings');
  const after=await original();
  const summary={version,original:boxes,after,changed:after.filter((r,i)=>JSON.stringify(r)!==JSON.stringify(boxes[i])).length,
    labels:await snapshot(),calls,initial:initial.pageProgress};
  console.log(JSON.stringify({version,labels:summary.labels,changed:summary.changed,initial:summary.initial,requests:calls.length}));
  if(shots)await writeFile(path.join(shots,'test-'+version+'.json'),JSON.stringify(summary,null,2));
  if(!before){
    assert.deepEqual(after,boxes);
    assert.equal(summary.labels.loading,0);
    assert.equal(summary.labels.collisions,0);
    assert.equal(summary.labels.pageOverflow,0);
    assert.deepEqual(summary.labels.overflows,[]);
    assert.ok(!calls.some(t=>/Invisible clipped|Hidden pixel|Do not send|Screen reader|Private detail|Editable text|Closed detail|^Loading$/.test(t)));
    assert.deepEqual(summary.labels.moderate,['内容管理']);
    assert.deepEqual(summary.labels.general,['常规']);
    assert.deepEqual(summary.labels.prose,[dict['Loading data in small batches can improve performance.']]);
    assert.equal(await p.locator('#explain .imt-trans').count(),1);
    assert.deepEqual(summary.labels.save,[]);
    assert.deepEqual(summary.labels.east,[]);
    assert.deepEqual(summary.labels.pinned,['固定高度的帮助文字']);
    assert.equal(await p.locator('#pinned .imt-trans').count(),0);
    assert.ok(initial.pageProgress.compactHint>0);
    const pairs=()=>send('imt:get-compact');
    const findPair=async source=>(await pairs()).rows.some(([a,b])=>a===source && b===dict[source]);
    assert.ok(await findPair('Save') && await findPair('East') && await findPair('Secrets and variables'));
    assert.equal(await p.getByRole('button',{name:'Moderation',exact:true}).count(),1);
    assert.equal(await p.locator('#moderate .title').evaluate(n=>getComputedStyle(n,'::after').whiteSpace),'nowrap');
    const tip=async (selector,text)=>{
      await p.locator('#imt-compact-host').waitFor({state:'attached'});
      const actual=await p.evaluate(selector=>{
        const trigger=document.querySelector(selector).getBoundingClientRect();
        const hint=document.querySelector('#imt-compact-host').shadowRoot.firstElementChild;
        const rect=hint.getBoundingClientRect();
        return {text:hint.textContent,intercepts:getComputedStyle(hint).pointerEvents!=='none',
          inside:rect.x>=0&&rect.right<=innerWidth&&rect.y>=0&&rect.bottom<=innerHeight,
          covers:rect.bottom>trigger.y&&rect.y<trigger.bottom};
      },selector);
      assert.deepEqual(actual,{text,intercepts:false,inside:true,covers:false});
    };
    await p.locator('#save').hover();
    await tip('#save',dict.Save);
    if(shots)await p.screenshot({path:path.join(shots,'hover-'+version+'.png'),animations:'disabled'});
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#imt-compact-host').count(),0);
    await p.mouse.move(0,0);
    await p.locator('#tools').focus();
    await p.keyboard.press('Tab');
    await tip('#save',dict.Save);
    await p.evaluate(()=>{window.numClicks=0;document.querySelector('#save').onclick=()=>window.numClicks++});
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(()=>window.numClicks),1);
    await p.locator('#template').check();
    assert.ok(await p.locator('#template').isChecked());
    await p.locator('#template').uncheck();
    await p.locator('#secrets').hover();
    await tip('#secrets',dict['Secrets and variables']);
    await p.mouse.move(0,0);
    assert.equal(await p.locator('#imt-compact-host').count(),0);
    await p.bringToFront();
    await options.evaluate(()=>chrome.action.openPopup());
    await options.waitForFunction(()=>!!chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('#compactDetails:not([hidden])'));
    await options.evaluate(()=>{chrome.extension.getViews({type:'popup'})[0].document.querySelector('#compactDetails').open=true;});
    await options.waitForFunction(text=>chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('#compactList')?.textContent.includes(text),dict.Save);
    // Recycled nodes can change text without changing the number of folded items.
    await p.evaluate(()=>document.querySelector('#save').textContent='Save all');
    await options.waitForFunction(()=>chrome.extension.getViews({type:'popup'})[0]?.document.getElementById('compactList')?.textContent.includes('Save all'));
    await p.evaluate(()=>document.querySelector('#save').textContent='Save');
    await options.waitForFunction(text=>chrome.extension.getViews({type:'popup'})[0]?.document.getElementById('compactList')?.textContent.includes(text),dict.Save);
    await options.evaluate(()=>chrome.extension.getViews({type:'popup'})[0].close());
    await p.bringToFront();
    console.log('PASS hover/keyboard, clamping, accessible name, button action, checkbox, popup list');
    const count=calls.length;
    const setRail=async width=>{
      await p.evaluate(width=>document.documentElement.style.setProperty('--rail',width?width+'px':''),width);
      await p.waitForTimeout(240);
    };
    await setRail(160);
    assert.deepEqual((await snapshot()).moderate,[]);
    assert.ok(await findPair('Moderation'));
    await setRail(330);
    assert.deepEqual((await snapshot()).secrets,['机密与变量']);
    await setRail(0);
    for(const width of [1440,820,390,1280]){
      await p.setViewportSize({width,height:930});
      await change({fontScale:1.4});
      await p.waitForTimeout(320);
      const layout=await snapshot();
      assert.deepEqual(layout.overflows,[],JSON.stringify({width,layout}));
      assert.equal(layout.pageOverflow,0);
      assert.equal(layout.collisions,0);
      if(width===390){
        assert.deepEqual(layout.moderate,['内容管理']);
        await shot('narrow');
      }
      await change({fontScale:1});
      await p.waitForTimeout(225);
    }
    assert.deepEqual(await original(),boxes);
    assert.deepEqual((await snapshot()).moderate,['内容管理']);
    assert.equal(calls.length,count);
    console.log('PASS rail collapse and expansion, 390/820/1280/1440 px and 140% font with zero new requests');
    await p.evaluate(()=>document.querySelector('#live').textContent='Editor');
    await p.waitForFunction(()=>document.querySelector('#live').dataset.imtLabel==='编辑者');
    await p.evaluate(()=>document.querySelector('details').open=true);
    await settle();
    assert.ok(calls.includes('Closed detail body'));
    await p.evaluate(()=>document.querySelector('details').open=false);
    await settle();
    assert.equal(await p.locator('details p[data-imt-label],details p .imt-trans').count(),0);
    let release;
    hold=new Promise(r=>release=r);
    await p.evaluate(()=>{
      const n=document.createElement('p');n.id='late';n.textContent='Wait please';document.querySelector('article').append(n);
    });
    for(let i=0;i<50&&!calls.includes('Wait please');i++)await p.waitForTimeout(60);
    await p.evaluate(()=>document.getElementById('late').hidden=true);
    release();
    assert.ok(calls.includes('Wait please'));
    await settle();
    assert.equal(await p.locator('#late .imt-trans,#late[data-imt-label]').count(),0);
    console.log('PASS dynamic label, native details expand/collapse, stale answer after hide');
    await p.evaluate(()=>{
      const n=document.createElement('section');
      n.id='cases';
      n.innerHTML='<div id="opacity" style="opacity:0"><p>Billing</p></div>'+
        '<div class="sr-only" id="sr">Archive</div><div hidden><p>Hidden panel</p></div>'+
        '<div style="width:16px" id="slot">Status</div>'+
        '<div id="links"><nav><a href="#one">One link</a> <a href="#two">Two links</a></nav></div>'+
        '<div id="squeeze"><p style="margin:0">Layout changes</p></div>'+
        '<div role="status" style="width:14px;height:0;line-height:0">Syncing</div>'+
        '<div id="row" style="height:24px"><p style="margin:0">Long explanation</p></div>';
      document.querySelector('article').append(n);
    });
    await settle();
    assert.ok(!calls.includes('Billing') && !calls.includes('Archive') && !calls.includes('Hidden panel'));
    assert.ok(!calls.includes('Syncing'));
    assert.equal(await p.locator('#squeeze p .imt-trans').count(),1);
    const beforeSqueeze=calls.length;
    await p.evaluate(()=>document.querySelector('#squeeze').style.height='24px');
    await p.locator('#squeeze .imt-trans').waitFor({state:'detached'});
    assert.equal(calls.length,beforeSqueeze);
    assert.ok(calls.includes('One link') && calls.includes('Two links'));
    assert.equal(await p.locator('#row .imt-trans,#slot .imt-trans,#slot[data-imt-label]').count(),0);
    await p.evaluate(()=>{
      document.getElementById('opacity').style.opacity='1';
      document.getElementById('sr').className='';
    });
    await settle();
    assert.ok(calls.includes('Billing') && calls.includes('Archive'));
    assert.equal(await p.locator('#opacity .imt-trans').count(),1);
    await p.evaluate(()=>{
      document.getElementById('opacity').style.opacity='0';
      document.getElementById('sr').className='sr-only';
    });
    await settle();
    assert.equal(await p.locator('#opacity .imt-trans,#sr .imt-trans').count(),0);
    await p.evaluate(()=>{
      const group=document.createElement('div');
      for(let i=0;i<38;i++){
        const button=document.createElement('button');
        button.style.width='52px';
        button.textContent='Test '+i;
        group.append(button);
      }
      document.querySelector('#cases').append(group);
    });
    await settle();
    const page1=await pairs();
    const page2=await send('imt:get-compact',{offset:page1.next});
    assert.equal(page1.rows.length,30);
    assert.ok(page1.next>0 && page2.next===0);
    const tests=[...page1.rows,...page2.rows].filter(([source])=>source.startsWith('Test '));
    assert.equal(new Set(tests.map(([source])=>source)).size,38);
    await p.evaluate(()=>document.querySelector('#cases').remove());
    await settle();
    console.log('PASS opacity, assistive class, independent links, tiny slot, fixed ancestor');
    await toggle(false);
    await p.waitForTimeout(150);
    assert.equal(await p.locator('.imt-trans,[data-imt-label],#imt-compact-host').count(),0);
    assert.deepEqual(await original(),boxes);
    assert.deepEqual(await pairs(),{rows:[],next:0});
    await change({translateButtons:false});
    await toggle(true);
    await settle();
    assert.equal(await p.locator('#moderate [data-imt-label],#tools[data-imt-label]').count(),0);
    assert.equal(await findPair('Save'),false);
    assert.equal(await p.locator('#explain .imt-trans').count(),1);
    await toggle(false);
    assert.equal(await p.locator('[data-imt-compact],.imt-trans,[data-imt-label],#imt-compact-host').count(),0);
    console.log('PASS controls disabled, hidden text, original geometry, prose and cleanup');
    // Re-run the original page with 1.24 defaults. A cached, wrong provider
    // label must not override a reviewed, local navigation term.
    await change({translateButtons:true,narrowFirst:true,uiTerms:true});
    await toggle(true);
    const current=await settle();
    assert.ok(current.pageProgress.localLabels>0);
    assert.deepEqual((await snapshot()).moderate,['内容审核']);
    assert.deepEqual((await snapshot()).secrets,['机密与变量']);
    assert.deepEqual(await original(),boxes);
    assert.equal(await p.locator('#secrets [data-imt-narrow]').count(),1);
    const alignment=await p.locator('#secrets [data-imt-narrow]').evaluate(el=>[
      el.dataset.imtNarrow,getComputedStyle(el,'::after').justifyContent
    ]);
    assert.equal(alignment[0],'start');
    assert.match(alignment[1],/^(?:flex-start|flow-start|start)$/);
    await p.waitForTimeout(2210);
    await shot('smart');
    const callCount=calls.length;
    await p.locator('#secrets').hover();
    await tip('#secrets','Secrets and variables');
    assert.equal(await p.getByRole('button',{name:'Secrets and variables',exact:true}).count(),1);
    await p.keyboard.press('Escape');
    await p.mouse.move(0,0);
    await p.locator('#secrets').focus();
    await tip('#secrets','Secrets and variables');
    await p.keyboard.press('Escape');
    await setRail(330);
    assert.equal(await p.locator('#secrets [data-imt-narrow]').count(),0);
    assert.deepEqual((await snapshot()).secrets,['机密与变量']);
    await setRail(0);
    await p.bringToFront();
    await options.evaluate(()=>chrome.action.openPopup());
    await options.waitForFunction(()=>!!chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('#compactDetails:not([hidden])'));
    await options.evaluate(()=>{
      const doc=chrome.extension.getViews({type:'popup'})[0].document;
      doc.querySelector('#compactDetails').open=true;
      doc.querySelector('#compactSearch').value='机密';
      doc.querySelector('#compactSearch').dispatchEvent(new Event('input'));
    });
    await options.waitForFunction(()=>{
      const list=chrome.extension.getViews({type:'popup'})[0]?.document.getElementById('compactList');
      return list?.childElementCount===1 && list.textContent.includes('Secrets and variables');
    });
    const switchNarrow=()=>options.evaluate(()=>chrome.extension.getViews({type:'popup'})[0].document.getElementById('menuFirst').click());
    await switchNarrow();
    await p.locator('#secrets [data-imt-label]').waitFor({state:'detached'});
    assert.ok(await findPair('Secrets and variables'));
    await switchNarrow();
    await p.locator('#secrets [data-imt-narrow]').waitFor({state:'attached'});
    await options.evaluate(()=>chrome.extension.getViews({type:'popup'})[0].close());
    assert.equal(calls.length,callCount);
    await p.bringToFront();
    await toggle(false);
    assert.deepEqual(await original(),boxes);
    assert.equal(await p.locator('[data-imt-narrow],.imt-trans,[data-imt-label],#imt-compact-host').count(),0);
    console.log('PASS 1.24 reviewed terms before cache, direct labels, original on hover/focus, popup filter and instant toggle without requests');
    await p.goto(origin+'/terms');
    await p.waitForTimeout(260);
    const navBoxes=await original();
    const start=calls.length;
    await toggle(true);
    const navState=await settle();
    const label=id=>p.locator('#'+id).evaluate(el=>el.dataset.imtLabel||el.querySelector('[data-imt-label]')?.dataset.imtLabel||null);
    assert.equal(await label('repoActions'),'工作流');
    assert.equal(await label('businessActions'),'操作');
    assert.equal(await label('repoIssues'),'议题');
    assert.equal(await label('mod'),'内容审核');
    assert.equal(await label('product'),null);
    assert.equal(await label('slug'),null);
    assert.equal(await label('productSettings'),'Copilot 设置');
    assert.equal(await label('flex'),'工具');
    assert.equal(await p.locator('#flex[data-imt-narrow]').count(),0);
    assert.ok(navState.pageProgress.protectedNames>=1 && navState.pageProgress.compactDirect>=2);
    assert.deepEqual(navBoxes,await original());
    assert.ok(!calls.slice(start).some(t=>['Copilot','Copilot settings','Pull requests','Issues','1.1k','read-yourself'].includes(t)));
    assert.equal(await p.locator('#danger[data-imt-narrow],#submit[data-imt-narrow],#mix[data-imt-narrow],#badge[data-imt-narrow]').count(),0);
    assert.equal(await p.locator('#article .imt-trans').textContent(),'关于适度的说明。');
    assert.equal(await p.locator('#code [data-imt-label],#code .imt-trans').count(),0);
    await p.waitForTimeout(2150);
    await shot('terms');
    await p.evaluate(()=>document.querySelector('#business').insertAdjacentHTML('beforeend','<a id="latePull" href="#merge">Merge requests</a>'));
    await settle();
    assert.equal(await label('businessActions'),'工作流');
    await p.evaluate(()=>document.querySelector('#latePull').remove());
    await settle();
    assert.equal(await label('businessActions'),'操作');
    await change({fontScale:1.4});
    await settle();
    assert.deepEqual(navBoxes,await original());
    assert.equal(await p.locator('#repoActions [data-imt-narrow]').count(),0);
    await change({fontScale:1,targetLang:'zh-TW'});
    await settle();
    assert.equal(await label('mod'),'內容審核');
    await change({targetLang:'fr'});
    await settle();
    assert.equal(await p.locator('[data-imt-narrow]').count(),0);
    assert.notEqual(await label('repoActions'),'工作流');
    await change({targetLang:'zh-CN',uiTerms:false});
    await settle();
    assert.equal(await p.locator('[data-imt-narrow]').count(),0);
    assert.equal(await label('mod'),'内容管理');
    await toggle(false);
    assert.deepEqual(navBoxes,await original());
    assert.equal(await p.locator('[data-imt-narrow],.imt-trans,[data-imt-label],#imt-compact-host').count(),0);
    console.log('PASS two simultaneous contexts, badges, incremental menu changes, protected names, separate prose, form actions, 140%, traditional Chinese, other target and clean restoration');

  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[]);
}finally{
  await ctx?.close();
  server.closeAllConnections();server.close();
  if(path.basename(profile).startsWith('reader-'))await rm(profile,{recursive:true,force:true,maxRetries:4});
}
