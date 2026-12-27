// Exercise the isolated content-script lifecycle with delayed replies in memory.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
const {window:w}=new JSDOM('<img src="/image.png">',{
  url:'https://reader.test/g/51/2/',pretendToBeVisual:true,runScripts:'outside-only'
});
try {
  const img=w.document.querySelector('img');
  w.document.elementFromPoint=()=>img;
  for(const [key,value] of Object.entries({complete:true,naturalWidth:800,naturalHeight:900,clientWidth:800,clientHeight:900})){
    Object.defineProperty(img,key,{value});
  }
  img.getBoundingClientRect=()=>({left:0,right:800,top:0,bottom:900,width:800,height:900});
  const attach=w.Element.prototype.attachShadow;
  let root,hover;
  w.Element.prototype.attachShadow=function(init){return root=attach.call(this,init);};
  const add=w.addEventListener.bind(w);
  w.addEventListener=(name,fn,...rest)=>{if(name==='pointerover')hover=fn;add(name,fn,...rest);};
  const paints=[],requests=[],scans=[],sessions=[];
  w.IntersectionObserver=class {observe(){}disconnect(){}};
  w.HTMLCanvasElement.prototype.getContext=()=>({drawImage(){},transferFromImageBitmap(){}});
  w.HTMLCanvasElement.prototype.toBlob=fn=>fn(new w.Blob(['image']));
  w.createImageBitmap=async()=>({width:800,height:900,close(){}});
  const texts=['A line','A second line','Last line'];
  w.chrome={runtime:{connect(){
    let receive;
    return {
      onMessage:{addListener(fn){receive=fn;queueMicrotask(()=>fn({ready:true}));}},
      onDisconnect:{addListener(){}},disconnect(){},
      postMessage(data){
        if(data.bytes){
          scans.push(data.language);
          return queueMicrotask(()=>receive({texts,details:[],review:[]}));
        }
        paints.push(data.translations);
        const placed=data.translations.flatMap((s,i)=>s?[i]:[]);
        queueMicrotask(()=>receive({placed,png:placed.length?'YQ==':''}));
      }
    };
  }}};
  const NS=w.__IMT__={
    store:{watch(){},value:{provider:'bing',targetLang:'zh-CN'}},
    configForRequest:s=>s,bg:async msg=>{
      if(msg.type==='imt:translate')return new Promise(resolve=>requests.push({msg,resolve}));
      if(msg.type==='imt:reading-session' && msg.action==='start'){
        sessions.push(msg.language);return {ok:true,on:true,book:true};
      }
      return {ok:true,book:true};
    }
  };
  const tick=()=>new Promise(ok=>w.requestAnimationFrame(()=>ok()));
  const until=async check=>{for(let i=0;i<100;i++){await tick();if(check())return;}throw Error(root.textContent.slice(-220));};
  w.eval(readFileSync(new URL('../src/content/comics.js',import.meta.url),'utf8'));
  hover({isTrusted:true,target:img});await tick();
  const button=pattern=>[...root.querySelectorAll('button')].find(b=>!b.hidden && pattern.test(b.textContent));
  const click=pattern=>button(pattern).onclick({isTrusted:true});
  click(/^翻译此图$/);
  await until(()=>requests.length===1);
  requests[0].resolve({ok:true,results:['第一句','','末句'],issue:'请求超时',provider:'bing'});
  await until(()=>button(/^补译/) && root.querySelector('canvas'));
  const oldLayer=root.querySelector('canvas');
  click(/^补译/);
  await until(()=>requests.length===2 && button(/翻译中/));
  assert.deepEqual(Array.from(requests[1].msg.texts),['A second line']);
  click(/翻译中/);
  requests[1].resolve({ok:true,results:['迟到的答复']});
  await until(()=>button(/^补译/));
  assert.equal(root.querySelector('canvas'),oldLayer);
  assert.equal(paints.length,1);
  click(/^补译/);
  await until(()=>requests.length===3);
  assert.equal(requests[2].msg.manualRetry,true);
  requests[2].resolve({ok:true,results:['第二句']});
  await until(()=>button(/^看原图$/) && !button(/^补译/) && root.querySelector('canvas'));
  assert.ok(!oldLayer.isConnected);
  assert.deepEqual(Array.from(paints.at(-1)),['第一句','第二句','末句']);
  assert.equal(NS.comics.state().imageIssue,'');
  assert.equal(root.querySelectorAll('canvas').length,1);
  console.log('PASS cancelling a repair preserves earlier translations, ignores late replies and allows another repair');
  await NS.comics.set({on:true,language:'auto'});
  const switchTo=async code=>{
    click(/^对照$/);await tick();
    const menu=root.querySelector('article header select');
    assert.equal(menu.value,'auto');
    assert.equal(button(/^重新识别/).disabled,true);
    menu.value=code;menu.onchange();
    assert.equal(button(/^重新识别/).disabled,false);
    click(/^重新识别/);
  };
  const good=root.querySelector('canvas');
  click(/^对照$/);await tick();
  assert.match(root.querySelector('article header').textContent,/图上 3 \/ 3/);
  click(/^靠左$/);await tick();
  assert.equal(root.querySelector('section').style.justifyItems,'start');
  click(/^收起$/);await tick();
  await switchTo('eng');
  await until(()=>requests.length===4);
  assert.equal(root.querySelector('canvas'),good);
  requests[3].resolve({ok:false,issue:'请求失败'});
  await until(()=>button(/^看原图$/) && root.querySelector('aside').textContent.includes('保留上次结果'));
  assert.equal(root.querySelector('canvas'),good);
  assert.equal(NS.comics.state().imageSource,'auto');
  await switchTo('eng');
  await until(()=>requests.length===5 && button(/^翻译中/));
  click(/^翻译中/);
  requests[4].resolve({ok:true,results:['迟到','不应','覆盖']});
  await until(()=>button(/^看原图$/));
  assert.equal(root.querySelector('canvas'),good);
  await switchTo('eng');
  await until(()=>requests.length===6);
  requests[5].resolve({ok:true,results:['新第一句','新第二句','新末句']});
  await until(()=>button(/^看原图$/) && root.querySelector('canvas')!==good && root.querySelector('canvas'));
  assert.equal(root.querySelectorAll('canvas').length,1);
  assert.equal(NS.comics.state().imageSource,'eng');
  assert.deepEqual(sessions,['auto','eng']);
  assert.deepEqual(scans.slice(-3),['eng','eng','eng']);
  console.log('PASS panel position, change language, preserve earlier layer on failure/cancel, remember only successful choice');
}finally{
  w.dispatchEvent(new w.Event('pagehide'));
  await new Promise(ok=>setImmediate(ok));
  w.close();
}
