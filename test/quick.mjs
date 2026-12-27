// The browser suite verifies genuine user events. Here direct listener invocation
// simulates selected states without a network, extension ID or user profile.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const {window:w}=new JSDOM('<!doctype html><p>Hold here</p><textarea>前 打开窗户 后</textarea><input id="plain" type="text">',
  {url:'https://example.test/',runScripts:'outside-only',pretendToBeVisual:true});
const d=w.document, area=d.querySelector('textarea'), input=d.querySelector('input'), p=d.querySelector('p');
let root,host,onChange,clip;
const calls=[],handlers={};
const attach=w.Element.prototype.attachShadow;
w.Element.prototype.attachShadow=function(cfg){
  assert.equal(cfg.mode,'closed');
  root=attach.call(this,cfg);host=this;
  return root;
};
const add=w.addEventListener.bind(w);
w.addEventListener=(type,fn,...opts)=>{handlers[type]=fn;add(type,fn,...opts);};
w.Element.prototype.getClientRects=()=>[{left:20,right:160,top:130,bottom:170}];
d.elementFromPoint=()=>p;
p.innerText='Hold here';
w.navigator.clipboard={async writeText(value){clip=value;}};
w.chrome={
  storage:{sync:{get:async()=>({})},onChanged:{addListener(fn){onChange=fn;}}},
  runtime:{onMessage:{addListener(){}},sendMessage(msg,resolve){calls.push({msg,resolve});}}
};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const $=id=>root.getElementById(id);
const key=(target=area,code='KeyJ',trusted=true)=>{
  target.focus();
  handlers.keydown({target,code,isTrusted:trusted,altKey:true,preventDefault(){},stopPropagation(){}});
};
const set=(k,v)=>onChange({[k]:{newValue:v}},'sync');
const ok=translated=>({ok:true,results:[translated],provider:'bing'});
try {
  for (const file of ['shared/defaults.js','content/core.js','content/quick.js']) {
    w.eval(readFileSync(new URL('../src/'+file,import.meta.url),'utf8'));
  }
  const ns=w.__IMT__;
  await ns.store.load();
  ns.ui.toast=()=>{};
  assert.equal(ns.store.value.inputTranslate,false);
  assert.equal(ns.store.value.hoverTranslate,false);
  key();
  assert.ok(!host);
  set('inputTranslate',true);
  key(area,'KeyJ',false);
  assert.ok(!host);
  for(const attrs of [
    {type:'password'},{type:'email'},{autocomplete:'cc-number'},{name:'payment_card'},
    {'aria-label':'验证码'},{type:'tel'},{autocomplete:'one-time-code'},{name:'passcode'},
    {inputmode:'numeric'},{name:'api_key'},{readonly:''},{'data-imt-skip':''},
    {name:'ccNumber'},{name:'cc-exp'},{type:'payment'}
  ]) {
    for (const [k,v] of Object.entries(attrs)) input.setAttribute(k,v);
    input.value='No requests please';
    key(input);
    assert.ok(!host,'must skip '+JSON.stringify(attrs));
    for (const k of Object.keys(attrs)) input.removeAttribute(k);
  }
  area.value='sk-abcdefgh12345678';
  key();
  assert.ok(!host);
  area.value='前 打开窗户 后';
  area.setSelectionRange(2,6);
  key();
  assert.ok(host.isConnected);
  assert.equal($('source').textContent,'打开窗户');
  assert.equal(calls.length,0);
  $('translate').click();
  assert.deepEqual([...calls[0].msg.texts],['打开窗户']);
  assert.equal(calls[0].msg.config.allowFallback,false);
  assert.equal(calls[0].msg.target,'en');
  $('language').value='fr';
  $('language').dispatchEvent(new w.Event('change'));
  assert.equal(calls.length,1);
  $('translate').click();
  assert.equal(calls[1].msg.target,'fr');
  calls[1].resolve(ok('Ouvrir'));
  await wait(1);
  calls[0].resolve(ok('Open'));
  await wait(1);
  assert.equal($('result').textContent,'Ouvrir');
  $('copy').click();
  await wait(1);
  assert.equal(clip,'Ouvrir');
  assert.equal(area.value,'前 打开窗户 后');
  $('apply').click();
  assert.equal(area.value,'前 Ouvrir 后');
  $('undo').click();
  assert.equal(area.value,'前 打开窗户 后');
  assert.equal(area.selectionStart,2);
  assert.equal(area.selectionEnd,6);
  key(); $('translate').click();
  area.setAttribute('autocomplete','one-time-code');
  calls.at(-1).resolve(ok('Not visible')); await wait(1);
  assert.equal(host.isConnected,false);
  area.removeAttribute('autocomplete');
  key(); $('translate').click();
  calls.at(-1).resolve({ok:false});
  await wait(1);
  $('translate').click();
  assert.equal(calls.at(-1).msg.manualRetry,true);
  set('provider','mock');
  calls.at(-1).resolve(ok('Not visible')); await wait(1);
  assert.equal(host.isConnected,false);
  area.value='  Write this draft  ';
  key(); $('translate').click();
  calls.at(-1).resolve(ok('Écrire'));await wait(1);
  $('apply').click();
  assert.equal(area.value,'  Écrire  ');
  area.value='Do not undo this new version';
  $('undo').click();
  assert.equal(area.value,'Do not undo this new version');
  const count=calls.length;
  area.blur();
  set('hoverTranslate',true);
  set('excludeSelectors','.no-translate');
  p.innerHTML = 'Hold <span class="no-translate">here</span>';
  handlers.pointermove({target:p,isTrusted:true,clientX:55,clientY:155});
  key(d.body,'AltLeft');
  await wait(500);
  assert.equal(calls.length,count);
  set('excludeSelectors','');
  handlers.pointermove({target:p,isTrusted:true,clientX:55,clientY:155});
  key(d.body,'AltLeft');
  await wait(500);
  assert.equal(calls.length,count+1);
  set('hoverTranslate',false);
  calls.at(-1).resolve(ok('Not visible'));await wait(1);
  assert.equal(host.isConnected,false);
  console.log('PASS quick opt-in, trusted actions, field guards, preview, fallback policy, copy/undo, stale replies, retries and cancellation');
} finally {w.close();}
