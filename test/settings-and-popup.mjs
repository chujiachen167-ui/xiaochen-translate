// Real UI scripts with a deterministic fake worker. No network or real API keys.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const source = name => readFile(new URL('../src/' + name, import.meta.url), 'utf8');
const delay = ms => new Promise(r => setTimeout(r, ms));
const sync = {provider:'openai', openai:{baseUrl:'https://first.example/v1', model:'small', temperature:0.2}};
const calls = [], writes = [], listeners = [], keys = new Map();
const page = {ok:true, host:'example.org', enabled:true, pageProgress:{done:3, failed:1, pending:0, busy:false}};
const storage = {
  onChanged:{addListener:fn => listeners.push(fn)},
  sync:{get:async () => structuredClone(sync), set:async patch => {
    writes.push(structuredClone(patch));
    Object.assign(sync,structuredClone(patch));
    const changes = Object.fromEntries(Object.keys(patch).map(k => [k,{newValue:sync[k]}]));
    for (const listener of listeners) listener(changes,'sync');
  }},
  local:{get:async()=>({})}
};
function reply(msg) {
  calls.push(msg.type);
  if (msg.type === 'imt:key-save') keys.set(msg.baseUrl,msg.apiKey);
  if (msg.type.startsWith('imt:key-')) {
    const address = msg.baseUrl ?? sync.openai.baseUrl;
    if (address.includes('token=')) return {ok:false,error:'请移除凭证'};
    return {ok:true, hasKey:!!keys.get(address), local:address.includes('localhost')};
  }
  if (msg.type === 'imt:caption-benchmark' && msg.config.provider === 'openai') {
    assert.equal(msg.allowPaid, true);
    calls.push('model-test');
  }
  if (msg.type === 'imt:cache-clear') return {ok:false};
  return {ok:true, count:1, bytes:20, success:6, onTime:6};
}
async function open(name) {
  const dom = new JSDOM(await source(name+'.html'), {runScripts:'outside-only',pretendToBeVisual:true,url:'https://extension.test/'+name+'.html'});
  const w = dom.window;
  w.matchMedia = () => ({matches:true});
  w.chrome = {storage, runtime:{sendMessage(msg,cb){ const result = reply(msg); if(cb) cb(result); else return Promise.resolve(result); }},
    tabs:{query:async()=>[{id:9,url:'https://example.org'}], sendMessage(id,msg,options,cb){
      assert.equal(options.frameId,0);
      calls.push(msg.type);
      if(msg.type==='imt:retry-page') {
        page.pageProgress={done:4, failed:0, pending:0, busy:false};
        return cb({ok:true,retried:1});
      }
      cb(structuredClone(page));
    }}};
  for (const file of ['shared/defaults.js','shared/cselect.js',...(name==='options'?['shared/preview.js']:[]),name+'.js']) w.eval(await source(file));
  await delay(25);
  const el = id=>w.document.getElementById(id);
  const set = (id,value,event='change') => {
    el(id).value = value;
    el(id).dispatchEvent(new w.Event(event,{bubbles:true}));
  };
  return {w,el,set};
}

const opts=await open('options'), pop=await open('popup');
try {
  const {el,set}=opts;
  assert.equal(calls[0],'imt:key-status');
  assert.equal(el('openaiKey').value,'');
  set('openaiKey','fixture-key','input');
  assert.equal(el('saveModel').disabled,false);
  el('saveModel').click();
  await delay(5);
  assert.equal(keys.get(sync.openai.baseUrl),'fixture-key');
  assert.equal(el('openaiKey').value,'');
  set('openaiKey','unsaved-fixture','input');
  opts.w.document.querySelectorAll('.preset')[1].click();
  await delay(10);
  assert.equal(el('openaiKey').value,'');
  assert.match(sync.openai.baseUrl,/moonshot/);
  assert.equal(el('removeModel').hidden,true);
  set('openaiBase','https://example.test/v1?token=fixture-secret','input');
  set('openaiBase',el('openaiBase').value);
  await delay(15);
  assert.match(sync.openai.baseUrl,/moonshot/);
  assert.ok(!JSON.stringify(writes).includes('fixture'));
  opts.w.document.querySelectorAll('.preset')[4].click();
  await delay(10);
  el('btnCaptionBenchmark').click();
  await delay(10);
  assert.equal(calls.includes('model-test'),false);
  el('includeModel').checked=true;
  el('btnCaptionBenchmark').click();
  await delay(10);
  assert.equal(calls.filter(c=>c==='model-test').length,1);
  assert.equal(el('includeModel').checked,false);
  assert.equal(pop.el('btnRetry').hidden,false);
  pop.el('btnRetry').click();
  await delay(10);
  assert.equal(pop.el('btnRetry').hidden,true);
  assert.match(pop.el('pageSummary').textContent,/4/);
  pop.set('selLang','ja');
  pop.el('sizeUp').click();
  await delay(10);
  assert.equal(el('targetLang').value,'ja');
  assert.equal(el('fontScale').value,'1.05');
  assert.equal(calls.includes('imt:set-page'),false);
  pop.set('selProvider','transmart');
  await delay(10);
  assert.equal(pop.el('configure').hidden,false);
  assert.equal(sync.provider,'openai');
  pop.set('selProvider','bing');
  await delay(10);
  el('allowFallback').click();
  await delay(10);
  assert.deepEqual(writes.at(-1),{allowFallback:false});
  assert.equal(sync.targetLang,'ja');
  assert.equal(sync.provider,'bing');
  pop.el('btnClear').click();
  await delay(10);
  assert.match(pop.el('status').textContent,/失败/);
  assert.equal(calls.includes('imt:translate'),false);
  console.log('PASS settings + popup: endpoint switch, credential rejection, billing opt-in, retry, storage, no extra translations');
} finally {opts.w.close(); pop.w.close();}
