import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const root = path.resolve(process.argv[2] || '.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  const end = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > end) throw Error('Test condition timed out');
    await delay(5);
  }
}

// Use a delayed commit to expose races between a provider reply and a second click.
registerHooks({load(url, ctx, next) {
  if (!url.endsWith('/src/cache.js')) return next(url, ctx);
  return {format:'module', shortCircuit:true, source:
    "const rows = new Map(); export const cacheKey = x => JSON.stringify(x); export const getMany = async keys => new Map(keys.filter(k=>rows.has(k)).map(k=>[k,rows.get(k)])); export async function setMany(values) {await new Promise(r=>setTimeout(r,12));for(const {k,v} of values)rows.set(k,v);} export const clearAll=async()=>rows.clear();"};
}});
let background;
globalThis.chrome = {storage:{local:{set:async()=>{}}},runtime:{onMessage:{addListener(fn){background = fn;}},onInstalled:{addListener(){}}},commands:{onCommand:{addListener(){}}}};
await import(pathToFileURL(path.join(root, 'src/background.js')));
const {PROVIDERS} = await import(pathToFileURL(path.join(root, 'src/providers.js')));
const requests = [];
let gate;
PROVIDERS.bing.translate = async (texts, lang) => {
  requests.push(...texts);
  if (gate) await gate;
  await delay(65);
  return texts.map(t => lang + '译文 ' + t);
};
const call = msg => new Promise(resolve=>background(msg,{},resolve));
const paragraphs = Array.from({length:24},(_,i)=>'<p>English paragraph '+i+' about the weather.</p>').join('');
const dom = new JSDOM('<body>'+paragraphs+'</body>',{url:'https://example.test/article',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window, d=w.document;
let receive, settingsChange;
const settings={provider:'bing',targetLang:'zh-CN'};
w.chrome = {storage:{sync:{get:async()=>settings},onChanged:{addListener(fn){settingsChange=fn;}}},runtime:{onMessage:{addListener(fn){receive=fn;}},sendMessage(msg,cb){call(msg).then(cb);}}};
for(const name of ['shared/defaults','content/core','content/page']) w.eval(await readFile(path.join(root,'src',name+'.js'),'utf8'));
const toggle = on => receive({type:'imt:set-page',on},{},()=>{});
const count = () => d.querySelectorAll('span.imt-trans').length;
try {
  await delay(10);
  if (process.argv.includes('--benchmark')) {
    for (const phase of ['cold','warm']) {
      const before=requests.length;
      const start=performance.now();
      toggle(true);
      await until(()=>count()>0);
      const firstMs=Math.round(performance.now()-start);
      await until(()=>count()===24);
      console.log(JSON.stringify({phase,firstMs,completeMs:Math.round(performance.now()-start),providerCalls:requests.length-before}));
      toggle(false);
    }
    dom.window.close();
    process.exit(0);
  }
  let release;
  gate=new Promise(r=>{release=r;});
  toggle(true); await until(()=>requests.length>0); toggle(false); release(); gate=null;
  await delay(1100);
  assert.equal(count(),0,'a stopped run inserted stale translations');
  assert.equal(d.querySelectorAll('[data-imt]').length,0,'stale marks after restore');
  const coldStart=performance.now();
  toggle(true); await until(()=>count()>0); const firstMs=Math.round(performance.now()-coldStart);
  await until(()=>count()===24);
  toggle(false);
  for(let cycle=0;cycle<5;cycle++) {
    const before=requests.length; const started=performance.now();
    toggle(true); await until(()=>count()===24); toggle(false);
    assert.equal(requests.length,before);assert.equal(count(),0);
    console.log('warm cycle',cycle+1,'provider calls',requests.length-before,'ms',Math.round(performance.now()-started));
  }
  const changed=d.querySelector('p');changed.textContent='A completely new paragraph.';
  const before=requests.length; toggle(true);await until(()=>count()===24);assert.deepEqual(requests.slice(before),[changed.firstChild.textContent]);toggle(false);
  await call({type:'imt:cache-clear'});const cleared=requests.length;toggle(true);await until(()=>count()===24);assert.equal(requests.length-cleared,24);
  toggle(false);
  let unblock;
  gate=new Promise(r=>{unblock=r}); await call({type:'imt:cache-clear'});
  const n=requests.length; toggle(true);await until(()=>requests.length>n); toggle(false);toggle(true);await delay(30);unblock();gate=null;
  await until(()=>count()===24);await delay(150);assert.equal(count(),24);assert.equal(requests.length-n,24,'overlapping runs repeated provider work');toggle(false);
  settings.targetLang='ja';settingsChange({targetLang:{newValue:'ja',oldValue:'zh-CN'}},'sync');toggle(true);await until(()=>count()===24);assert.ok([...d.querySelectorAll('.imt-trans')].every(n=>n.lang==='ja'&&n.textContent.startsWith('ja')));
  console.log('PASS interrupted requests, overlapping cycles, edits, cache clear and language change; first insert after interrupted run (ms)',firstMs);
} finally {dom.window.close();}
