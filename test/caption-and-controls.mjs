import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const root = path.resolve(process.argv[2] || '.');
const baseline = process.argv.includes('--baseline');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const source = name => readFile(path.join(root, 'src', name), 'utf8');
async function fixture(html, url) {
  const dom = new JSDOM(html, {url, runScripts:'outside-only', pretendToBeVisual:true});
  const w = dom.window;
  w.matchMedia = () => ({matches:true});
  w.eval(await source('shared/defaults.js'));
  return {w, d:w.document, close:() => w.close()};
}

async function captions() {
  const f = await fixture('<div id="movie_player"><video></video><div class="ytp-caption-window-container"><span class="ytp-caption-segment"></span></div></div>', 'https://www.youtube.com/watch?v=fixture');
  const {w,d} = f;
  const el = d.querySelector('span');
  Object.defineProperty(el, 'offsetParent', {value:el.parentElement});
  const settings = w.IMT_MERGE(w.IMT_DEFAULTS,{youtube:{autoStart:false,autoEnableCC:false}});
  const calls = [];
  let pending = 0, peak = 0;
  w.__IMT__ = {
    util:{collapse:t=>String(t || '').trim(), isYouTube:()=>true},
    store:{value:settings,load:async()=>settings,watch(){}},configForRequest:()=>({provider:'bing'}),
    async bg({texts:[text]}) {
      calls.push(text); peak=Math.max(peak,++pending);
      await delay(270); pending--;
      return {ok:true,results:['译 '+text],provider:'bing',cached:0};
    }
  };
  try {
    w.eval(await source('content/youtube.js'));
    w.__IMT__.yt.toggle(true);
    const src = d.querySelector('.imt-yt-src'), dst = d.querySelector('.imt-yt-dst');
    const pairs = new Set(), mismatches = [];
    const monitor = new w.MutationObserver(() => {
      if (!dst.textContent) return;
      if (dst.textContent !== '译 '+src.textContent) mismatches.push(src.textContent);
      else pairs.add(src.textContent);
    });
    monitor.observe(src.parentElement,{childList:true,subtree:true});
    for(let i=0;i<10;i++) {
      el.textContent='Line '+i;
      await delay(180);
    }
    console.log(JSON.stringify({duringPlayback:pairs.size, cues:10, simulatedProviderMs:270, intervalMs:180, requests:calls.length, peak, mismatches:mismatches.length}));
    if (baseline) return;
    // Each of the first nine DOM cues expires before the 270 ms reply.
    // A late pair must not flash on top of a different spoken line.
    assert.equal(pairs.size,0); assert.equal(mismatches.length,0); assert.ok(peak<=2);
    await delay(350);
    assert.equal(dst.textContent,'译 Line 9');
    const count=calls.length;
    el.textContent='Line 2'; await delay(35);
    assert.equal(dst.textContent,'译 Line 2'); assert.equal(calls.length,count);

    const video=d.querySelector('video');
    const track={mode:'showing',kind:'captions',activeCues:[{text:'Visible track cue'}],
      cues:[{text:'Visible track cue',startTime:0},{text:'Future track cue',startTime:2}]};
    Object.defineProperty(video,'textTracks',{value:[track]});
    el.textContent='Visible track cue'; await delay(350);
    assert.ok(calls.includes('Future track cue'));
    const before=calls.length;
    el.textContent='Future track cue'; await delay(35);
    assert.equal(dst.textContent,'译 Future track cue');
    assert.equal(calls.length,before);
    w.__IMT__.yt.clearCache();
    await delay(350);
    assert.equal(calls.length,before+1);

    el.textContent='Old before seek'; await delay(40);
    video.dispatchEvent(new w.Event('seeking')); el.textContent='After seek'; await delay(350);
    assert.equal(dst.textContent,'译 After seek');
    w.__IMT__.yt.toggle(false);
    assert.equal(d.querySelector('.imt-yt'),null);
    monitor.disconnect();
  } finally {f.close();}
}

async function controls() {
  const f=await fixture('<body><p>Article text</p><nav><button><span>Open menu</span></button><div role="menuitem">Save draft</div></nav></body>', 'https://example.test/');
  const {w,d}=f;
  // Give jsdom a wide text slot and a second site-owned arrow. Exercise the
  // actual policy and cleanup here. Real geometry is tested in Chrome.
  const style = w.getComputedStyle.bind(w);
  const rect = width=>({x:0,y:0,left:0,top:0,right:width,bottom:24,width,height:24});
  w.Range.prototype.getClientRects=()=>[rect(80)];
  w.HTMLElement.prototype.getBoundingClientRect=()=>rect(320);
  w.HTMLCanvasElement.prototype.getContext=()=>({measureText:()=>({width:100})});
  w.getComputedStyle=(el,pseudo)=>{
    if (pseudo) return {content:el.matches('[role=menuitem]') ? '"▾"' : (el.dataset.imtLabel ? '"译"' : 'none'),
      display:'inline-block', visibility:'visible'};
    const s=style(el);
    return {display:s.display||'inline',fontSize:'14px',textAlign:'start',writingMode:'horizontal-tb',
      opacity:'1',transform:'none',visibility:'visible',position:'static',width:'320px'};
  };
  const settings={translateButtons:true,style:'dashed'};
  let handler, watch, clicks=0, mutations=0;
  const requests=[];
  w.chrome={storage:{sync:{get:async()=>settings},onChanged:{addListener(fn){watch=fn;}}},
    runtime:{onMessage:{addListener(fn){handler=fn;}},sendMessage(msg,cb){
      if(msg.type==='imt:translate') requests.push(...msg.texts);
      setTimeout(()=>cb({ok:true,results:msg.texts.map(x=>msg.type==='imt:translate'?'译 '+x:'')}),2);
    }}};
  w.eval(await source('content/core.js'));
  if (!baseline) w.eval(await source('content/compact.js'));
  w.eval(await source('content/page.js'));
  const toggle = on => handler({type:'imt:set-page',on},{},r=>assert.equal(r.enabled,on));
  const button=d.querySelector('nav button'), label=button.firstElementChild;
  button.onclick=()=>clicks++;
  const observer=new w.MutationObserver(records=>mutations+=records.length);
  observer.observe(button,{subtree:true,childList:true});
  const popup = await fixture(await source('popup.html'), 'https://example.test/popup');
  const pw = popup.w, pd = popup.d;
  pw.chrome = {
    storage:w.chrome.storage,
    tabs:{query:async()=>[{id:1,url:'https://example.test/'}],
      sendMessage(id,msg,options,callback){
        if (!baseline) assert.equal(options.frameId,0);
        handler(msg,{},callback || options);
      }},
    runtime:{sendMessage(msg,cb){cb({ok:true,count:0,bytes:0});}}
  };
  pw.eval(await source('popup.js'));
  const popupClick = async expected => {
    const action=pd.getElementById('btnPage');
    assert.equal(action.disabled,false);
    action.click();
    await delay(5);
    assert.equal(action.disabled,false);
    assert.equal(pd.getElementById('btnPageLabel').textContent,expected);
  };
  try {
    await delay(10);
    for(let i=0;i<5;i++) {
      await popupClick('恢复原文'); await delay(150); button.click();
      if(!baseline) {
        assert.equal(label.dataset.imtLabel,'译 Open menu');
        const menu=d.querySelector('[role=menuitem]');
        assert.equal(menu.dataset.imtLabel,undefined);
        assert.equal(menu.hasAttribute('data-imt-label-before'),false);
        assert.equal(w.__IMT__.compact.list().rows[0][1],'译 Save draft');
        assert.equal(d.querySelectorAll('p .imt-trans').length,1);
      }
      await popupClick('翻译此页面'); await delay(10);
      assert.equal(label.dataset.imtLabel,undefined);
    }
    console.log(JSON.stringify({cycles:5,buttonClicks:clicks,controlChildMutations:mutations}));
    if(baseline) return;
    assert.equal(mutations,0); assert.equal(clicks,5); assert.equal(button.firstElementChild,label);
    assert.equal(w.__IMT__.store.value.style,'muted');
    toggle(true); await delay(150); label.firstChild.data='Close menu'; await delay(160);
    assert.equal(label.dataset.imtLabel,'译 Close menu');
    watch({translateButtons:{newValue:false}},'sync'); await delay(130);
    assert.equal(label.dataset.imtLabel,undefined); assert.equal(w.__IMT__.page.getState().enabled,true);
  } finally {observer.disconnect(); popup.close(); f.close();}
}
await captions();
await controls();
