// Exercise the shipped popup and IndexedDB implementation in a fresh local browser profile.
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {readFile, mkdtemp} from 'node:fs/promises';
const root=path.resolve(process.argv[2]||'.');
const baseline=process.argv.includes('--baseline');
const edge=process.env.IMT_TEST_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const stub = `window.subtitleClicks=0;
Object.assign(window.chrome||=( {} ), {
 storage:{sync:{get:async()=>({}),set:async()=>{}},local:{get:async()=>({}),set:async()=>{}}},
 tabs:{query:async()=>[{id:1,url:'https://www.youtube.com/watch?v=fixture'}],
 sendMessage:(id,msg,options,cb)=>{cb=cb||options;if(msg.type==='imt:set-yt')subtitleClicks++;
 cb({ok:true,isYouTube:true,ytEnabled:true,ytWanted:true,ytDelivery:{delayMs:147,provider:'bing'}})}},
 commands:{getAll:async()=>[]},runtime:{sendMessage:(msg,cb)=>cb({ok:true,count:2132,bytes:313344})}
});`;
const server=http.createServer(async(req,res)=>{
  try {
    const name=new URL(req.url,'http://localhost').pathname;
    if(!name.startsWith('/src/') || name.includes('..')) throw Error();
    let data=await readFile(path.join(root,name.slice(1)));
    if(name==='/src/popup.html') data=String(data).replace('<head>','<head><script>'+stub+'</script>');
    const type={'.html':'text/html','.js':'text/javascript','.css':'text/css'}[path.extname(name)]||'application/octet-stream';
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});res.end(data);
  }catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port+'/src/popup.html';
const profile=await mkdtemp(path.join(process.env.IMT_PROFILE_ROOT || os.tmpdir(),'imt-menu-'));
const browser=spawn(edge,['--headless=new','--disable-gpu','--disable-crashpad-for-testing','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,url],{stdio:['ignore','ignore','pipe'],windowsHide:true});
let devtoolsPort;
browser.stderr.on('data', data=>{
  const port = String(data).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
  if (port) devtoolsPort = port[1];
  if (process.env.IMT_DEBUG) process.stderr.write(data);
});
let ws;
try {
  let page;
  for(let i=0;i<100&&!page;i++){
    try{
      const port=devtoolsPort||(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\s/)[0];
      page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.url===url);
    }catch{}
    if(!page)await sleep(100);
  }
  assert.ok(page,'isolated browser page did not start');
  ws=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
  let id=0;
  const pending=new Map();
  ws.onclose=()=>{for(const done of pending.values())done({error:{message:'Browser closed debug socket'}});pending.clear();};
  ws.onmessage=e=>{
    const m=JSON.parse(e.data);
    if(pending.has(m.id)){const done=pending.get(m.id);pending.delete(m.id);done(m);}
  };
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const n=++id;
    const t=setTimeout(()=>reject(Error('Timed out '+method)),15000);
    pending.set(n,m=>{clearTimeout(t);if(m.error)reject(Error(m.error.message));else resolve(m.result);});
    ws.send(JSON.stringify({id:n,method,params}));
  });
  const evaluate=async expression=>{
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  };
  const mouse=async(type,x,y)=>send('Input.dispatchMouseEvent',{type,x,y,...(type==='mouseMoved'?{}:{button:'left',clickCount:1})});
  const click=async(x,y)=>{await mouse('mouseMoved',x,y);await mouse('mousePressed',x,y);await mouse('mouseReleased',x,y);};
  const rect=sel=>evaluate("document.querySelector("+JSON.stringify(sel)+").getBoundingClientRect().toJSON()");
  const key=async k=>{for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key:k,code:k===' '?'Space':k});};
  await send('Emulation.setDeviceMetricsOverride',{width:376,height:390,deviceScaleFactor:1,mobile:false});
  for(let i=0;i<50 && !await evaluate("!!document.querySelector('.cselect-btn')");i++)await sleep(50);
  const btn=await rect('.cselect-btn'), sub=await rect('#btnSubtitle');
  const open=()=>click(btn.x+btn.width/2,btn.y+btn.height/2);
  await open();await sleep(300);
  const bounds=await rect('.cselect-panel');
  const getLayout=()=>evaluate(`(()=>{const p=document.querySelector('.cselect-panel');return {horizontalOverflow:p.scrollWidth-p.clientWidth,background:getComputedStyle(p).backgroundColor,topLayer:!!p.closest(':popover-open'),rowsWrap:[...p.querySelectorAll('.cselect-option>span')].some(s=>s.offsetHeight>26)}})()`);
  const layout=await getLayout();
  const left=Math.max(bounds.left+4,sub.left+2), right=Math.min(bounds.right-12,sub.right-2);
  const top=Math.max(bounds.top+4,sub.top+2), bottom=Math.min(bounds.bottom-4,sub.bottom-2);
  assert.ok(right>left&&bottom>top,'test needs actual overlap');
  let wrongHits=0;
  for(let i=0;i<30;i++){
    const x=left+(right-left)*((i%6)+0.5)/6,y=top+(bottom-top)*(Math.floor(i/6)+0.5)/5;
    await mouse('mouseMoved',x,y);await sleep(10);
    if(!await evaluate("!!document.elementFromPoint("+x+","+y+")?.closest('.cselect-panel')"))wrongHits++;
  }
  await click((left+right)/2,(top+bottom)/2);
  const subtitleClicks=await evaluate('window.subtitleClicks');
  console.log(JSON.stringify({layout,overlapPoints:30,wrongHits,subtitleClicks}));
  if(!baseline){
    assert.equal(wrongHits,0);assert.equal(subtitleClicks,0);assert.equal(layout.topLayer,true);assert.equal(layout.horizontalOverflow,0);assert.equal(layout.rowsWrap,false);
    assert.equal(layout.background,'rgb(255, 253, 247)');
    assert.equal(await evaluate("document.querySelector('.cselect-btn').getAttribute('aria-expanded')"),'false');
    await open();await mouse('mouseMoved',30,15);await sleep(200);
    assert.equal((await getLayout()).topLayer,true);
    await click(30,15);
    assert.equal(await evaluate("document.querySelector('.cselect-btn').getAttribute('aria-expanded')"),'false');
    await open();await key('End');await key('Enter');
    assert.ok(await evaluate("selLang.selectedIndex===selLang.options.length-1"));
    await open();await key('j');await key('a');await key('Enter');
    assert.equal(await evaluate('selLang.value'),'ja');
    await open();await key('Escape');
    assert.equal(await evaluate("document.activeElement.className"),'cselect-btn');
    await open();await key('Tab');
    assert.equal(await evaluate("document.querySelector('.cselect-btn').getAttribute('aria-expanded')"),'false');
    console.log('PASS focus, dismissal, vertical keyboard navigation, type-ahead and commit');
  }
  const result=await evaluate(`(async()=>{
    const seed = await new Promise((resolve,reject)=>{
      const r=indexedDB.open('imt-cache',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('tr',{keyPath:'k'}).createIndex('t','t');
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    await new Promise((resolve,reject)=>{
      const t=seed.transaction('tr','readwrite');
      for(let i=0;i<2132;i++)t.objectStore('tr').put({k:'k'+i,v:'cached line',t:i});
      t.oncomplete=resolve;t.onabort=()=>reject(t.error);
    });
    seed.close();
    const api=await import('/src/cache.js');
    const migrated=await api.stats();
    let visits=0,gets=0;
    const advance=IDBCursor.prototype.continue,get=IDBObjectStore.prototype.get;
    IDBCursor.prototype.continue=function(...args){visits++;return advance.apply(this,args);};
    IDBObjectStore.prototype.get=function(...args){gets++;return get.apply(this,args);};
    const start=performance.now();const stats=await api.stats();
    const ms=performance.now()-start;
    IDBCursor.prototype.continue=advance;IDBObjectStore.prototype.get=get;
    await Promise.all([api.setMany([{k:'k0',v:'a'},{k:'new',v:'discard'},{k:'new',v:'xyz'}]),api.setMany([{k:'other',v:'b'}])]);
    const changed=await api.stats(), removed=await api.prune(10), pruned=await api.stats();
    const surviving=await api.getMany(['k0','new','other']);
    await api.clearAll();const cleared=await api.stats();
    return {migrated,stats,visits,gets,ms,changed,removed,pruned,surviving:[...surviving],cleared};
  })()`);
  assert.deepEqual(result.stats,{count:2132,bytes:2132*62});
  assert.deepEqual(result.migrated,result.stats);
  assert.deepEqual(result.changed,{count:2134,bytes:2132*62-20+46+42});
  assert.deepEqual(result.pruned,{count:8,bytes:5*62+42+46+42});
  assert.deepEqual(result.cleared,{count:0,bytes:0});assert.equal(result.surviving.length,3);
  assert.equal(result.visits+result.gets,baseline?2132:1);
  console.log(JSON.stringify({cacheRecords:2132,reads:result.visits+result.gets,latencyMs:result.ms,pruned:result.removed}));
}finally{ws?.close();browser.kill();server.closeAllConnections();server.close();}
