// Exercise the real message listener and adapters with local-only network and storage fixtures.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const src = pathToFileURL(path.resolve(process.argv[2] || '.', 'src') + path.sep);
const cache = await import(new URL('cache.js?keys', src));
const rows = new Map();
let storageError = false;
globalThis.testCache = {
  cacheKey: cache.cacheKey,
  getMany: async keys => {
    if (storageError) throw new Error('Temporary storage failure');
    return new Map(keys.filter(k => rows.has(k)).map(k => [k, rows.get(k)]));
  },
  setMany: async values => { for (const { k, v } of values) rows.set(k, v); },
  clearAll: async () => rows.clear()
};
registerHooks({
  load(url, context, next) {
    if (!url.endsWith('/src/cache.js')) return next(url, context);
    return { format: 'module', shortCircuit: true, source:
      'export const { cacheKey, getMany, setMany, clearAll } = globalThis.testCache;' };
  }
});

const baseUrl = 'https://first.test/v1';
const other = 'https://second.test/v1';
const sync = { openai: { baseUrl, model: 'same-model', apiKey: 'test-only-first' } };
const local = { transmartClientKey: 'test-only-tencent' };
let listener;
let onChange;
let accessLevel;
const notifications = [];
function area(data) {
  return {
    get: async key => key == null ? structuredClone(data) : { [key]: structuredClone(data[key]) },
    set: async patch => Object.assign(data, structuredClone(patch)),
    remove: async key => { delete data[key]; }
  };
}
const getURL = name => 'chrome-extension://fixture/' + name;
globalThis.chrome = {
  storage: {
    local: { ...area(local), setAccessLevel: async opts => { accessLevel = opts.accessLevel; } },
    sync: area(sync),
    onChanged: { addListener(fn) { onChange = fn; } }
  },
  tabs: {
    query: async () => [{ id: 1 }, {}],
    sendMessage: async (id, msg) => notifications.push({ id, msg })
  },
  runtime: { getURL, onMessage: { addListener(fn) { listener = fn; } }, onInstalled: { addListener() {} } },
  commands: { onCommand: { addListener() {} } }
};
await import(new URL('background.js', src));
const options = getURL('src/options.html');
const send = (msg, url = options) => new Promise(resolve => listener(msg, {url}, resolve));
const calls = [];
const received = [];
let tencentOutage = true;
globalThis.fetch = async (url, init) => {
  const host = new URL(url).hostname;
  calls.push(host);
  if (host === 'transmart.qq.com') {
    if (tencentOutage) throw Error('offline');
    return Response.json({auto_translation:['腾讯']});
  }
  if (url === 'https://www.bing.com/translator') return new Response('params_AbusePreventionHelper = [1,"fixture",3600000]; IG:"fixture"');
  if (host === 'www.bing.com') return Response.json([{ translations: [{text:'备用'}] }]);
  if (host === 'broken.test') return new Response('sensitive error fixture', { status: 401 });
  const texts = JSON.parse(JSON.parse(init.body).messages[1].content);
  received.push(...texts);
  if (texts[0] === 'broken structure') return Response.json({ choices: [{ message: { content:'{"error":"bad"}' } }] });
  if (texts[0] === 'decimal') return Response.json({ choices: [{ message: {content:'3.14 约等于圆周率'} }] });
  if (host === 'localhost') return Response.json({ choices: [{ message: {content: JSON.stringify({t:texts})} }] });
  const content = JSON.stringify({t: texts.map(text => host + '/' + text)});
  return Response.json({ choices: [{message:{content}}] });
};

const model = (address, texts, apiKey) => send({
  type: 'imt:translate', texts, config: { provider:'openai', openai:{baseUrl:address,model:'same-model',apiKey} }
});
const status = address => send({type:'imt:key-status',baseUrl:address});
const save = (address, apiKey) => send({type:'imt:key-save',baseUrl:address,apiKey});
const initial = await status(baseUrl);
await save(other, 'test-only-second');
const one = await model(baseUrl, ['warm'], 'test-only-first');
const two = await model(other, ['warm'], 'test-only-second');
const pair = await Promise.all([model(baseUrl, ['cold'], 'test-only-first'), model(other, ['cold'], 'test-only-second')]);
const tencent = (allowFallback, text) => send({type:'imt:translate',texts:[text],config:{provider:'transmart',allowFallback}});
assert.equal((await tencent(true, 'sample')).provider, 'bing');
tencentOutage = false;
const recovered = await tencent(true, 'sample');
tencentOutage = true;
const before = calls.length;
const strict = await tencent(false, 'strict');
const metrics = {
  separateCache: one.results?.[0] !== two.results?.[0],
  separateInFlight: pair[0].results?.[0] !== pair[1].results?.[0],
  primaryRestored: recovered.results?.[0] === '腾讯',
  strictExternalCalls: calls.slice(before).filter(host => host !== 'transmart.qq.com').length,
  migrated: !!initial.hasKey && !('apiKey' in sync.openai)
};
console.log(JSON.stringify(metrics));
assert.deepEqual(metrics, {separateCache:true,separateInFlight:true,primaryRestored:true,strictExternalCalls:0,migrated:true});
assert.equal(strict.ok, false);
assert.equal(accessLevel, 'TRUSTED_CONTEXTS');
onChange({ transmartClientKey: {newValue: 'private'}, unrelated: {newValue:'private'} }, 'local');
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(notifications, [{ id: 1, msg: { type: 'imt:local-changed', keys: ['transmartClientKey'] } }]);
assert.deepEqual(await send({type:'imt:key-status'},getURL('src/popup.html')), {ok:true,hasKey:true,local:false});
assert.equal(one.results[0], 'first.test/warm');
assert.equal(two.results[0], 'second.test/warm');
assert.equal((await status(baseUrl + '/chat/completions')).hasKey, true);
assert.equal((await status('https://first.test/another')).hasKey, false);
assert.equal((await status('http://localhost.example.test')).ok, false);
assert.equal((await status(baseUrl + '?api-version=2024-10')).ok, true);
for (const name of ['api_key', 'Key', 'access-token', 'client_secret', 'AUTHORIZATION', '%74oken']) {
  assert.equal((await status(baseUrl + '?' + name + '=fixture')).ok, false);
}
assert.equal((await status('http://localhost:11434/v1')).local, true);
assert.equal((await send({type:'imt:key-save',baseUrl,apiKey:''},'https://article.test/')).ok, false);
assert.equal((await status(baseUrl)).hasKey, true);
assert.equal((await save(other, '')).hasKey, false);
assert.equal((await status(baseUrl)).hasKey, true);
const n = calls.length;
assert.equal((await model(other,['new'],'test-only-second')).ok, false);
assert.equal((await send({type:'imt:caption-benchmark', config:{provider:'openai',openai:{baseUrl}}})).ok, false);
assert.equal(calls.length, n);
await save('https://broken.test/v1', 'test-only-error');
const failed = await model('https://broken.test/v1', ['private']);
assert.equal(failed.ok, false);
assert.equal(failed.error.includes('sensitive error fixture'), false);
assert.deepEqual(calls.slice(n), ['broken.test']);
const long = 'a'.repeat(3199) + '🌒' + ' x'.repeat(3100) + '。 End.';
const batch = [long, long, 'last'];
const localhost = 'http://localhost:11434/v1';
received.length = 0;
const reply = await model(localhost, batch);
assert.deepEqual(reply.results, batch);
assert.ok(received.length > 2);
assert.ok(received.every(text => text.length <= 3200 && text.isWellFormed()));
const longCalls = calls.length;
assert.equal((await model(localhost, batch)).cached, 3);
assert.equal(calls.length, longCalls);
assert.ok(!JSON.stringify([...rows]).includes('test-only-first'));
console.log('PASS long paragraph split, order, cache reuse:', received.map(text => text.length));
assert.equal((await model(localhost, ['broken structure'])).ok, false);
assert.deepEqual((await model(localhost, ['decimal'])).results, ['3.14 约等于圆周率']);
// The client-key change above cleared the previous provider failure.
assert.equal((await tencent(false, 'failed once')).ok, false);
assert.equal((await tencent(false, 'failed twice')).ok, false);
const sentBeforeCooldown = calls.length;
tencentOutage = false;
assert.equal((await tencent(false, 'cooldown')).ok, false);
assert.equal(calls.length, sentBeforeCooldown);
const clock = Date.now;
try {
  Date.now = () => clock() + 31000;
  assert.deepEqual((await tencent(false, 'retry')).results, ['腾讯']);
  assert.equal(calls.length, sentBeforeCooldown + 1);
} finally {
  Date.now = clock;
}
console.log('PASS endpoint keys, cache, in-flight isolation, explicit billing and provider recovery');

// Manual recovery bypasses cooldown for one primary text, never a whole page.
tencentOutage = true;
for (const text of ['failure one', 'failure two']) assert.equal((await tencent(false, text)).ok, false);
const retry = texts => send({ type: 'imt:translate', texts, manualRetry: true,
  config: { provider: 'transmart', allowFallback: false } });
const beforeProbe = calls.length;
assert.equal((await retry(['batch one', 'batch two'])).ok, false);
assert.equal(calls.length, beforeProbe);
assert.equal((await retry(['probe'])).ok, false);
assert.equal((await tencent(false, 'queued text')).ok, false);
assert.equal(calls.length, beforeProbe + 1);
tencentOutage = false;
assert.deepEqual((await retry(['probe'])).results, ['腾讯']);
assert.deepEqual((await tencent(false, 'queued text')).results, ['腾讯']);
assert.equal(calls.length, beforeProbe + 3);
console.log('PASS single-text manual recovery, failed probe stays throttled');

// A malformed legacy endpoint must neither lock its owner out nor inherit another endpoint's key.
sync.openai = { baseUrl:'http://old.example/v1?key=untrusted', apiKey:'legacy-fixture' };
await import(new URL('background.js?legacy', src));
const legacyStatus = await send({type:'imt:key-status'});
assert.equal(legacyStatus.ok, false);
assert.match(legacyStatus.error, /隔离/);
assert.deepEqual(sync.openai, {baseUrl:''});
assert.equal(local.imtLegacyModel.apiKey, 'legacy-fixture');
assert.equal((await status('https://old.example/v1')).hasKey, false);
console.log('PASS invalid legacy credentials isolated without sending them to a new endpoint');

storageError = true;
const offlineProbe={config:{provider:'mock',targetLang:'zh-CN',allowFallback:false},texts:['Storage unavailable']};
assert.deepEqual((await send({...offlineProbe,type:'imt:cache-lookup'})).results,['']);
assert.deepEqual((await send({...offlineProbe,type:'imt:translate'})).results,['[译] Storage unavailable']);
console.log('PASS cache failure does not block selected translation or turn a lookup into a request');

// A single unavailable line must not throw away an entire picture. Use
// fake adapters at the HTTP boundary, including errors returned with HTTP 200.
storageError=false;
const normalFetch=globalThis.fetch;
const imageCalls=[];
let imageMode='partial';
globalThis.fetch=async(url,init)=>{
  if (new URL(url).hostname!=='www.bing.com' || !init.body) return normalFetch(url,init);
  const text=new URLSearchParams(init.body).get('text');
  imageCalls.push(text);
  if(imageMode==='down')return new Response('private body',{status:503});
  if(imageMode==='partial' && text==='second')return Response.json({statusCode:400,errorMessage:'never show this'});
  if(imageMode==='limit')return new Response('private body',{status:429});
  return Response.json([{translations:[{text:'译'+text}]}]);
};
const imageJob=(texts,manualRetry=false)=>send({type:'imt:translate',purpose:'image',
  config:{provider:'bing',allowFallback:false},texts,manualRetry});
await imageJob(['cached']);
imageCalls.length=0;
const partial=await imageJob(['first','second','cached','third','second','fourth']);
console.log('image partial',JSON.stringify(partial));
assert.deepEqual(partial.results,['译first','','译cached','译third','','译fourth']);
assert.equal(partial.ok,true);
assert.equal(partial.fresh,3);
assert.equal(partial.cached,1);
assert.match(partial.issue,/400/);
assert.ok(!JSON.stringify(partial).includes('never show this'));
assert.deepEqual(imageCalls.sort(),['first','fourth','second','third']);
imageMode='down';
const absent=await imageJob(['red','blue','green','gold','black']);
assert.equal(absent.ok,false);
assert.match(absent.issue,/503/);
assert.ok(!JSON.stringify(absent).includes('private body'));
const beforeRetry=imageCalls.length;
const hitOnly=await imageJob(['cached','green']);
assert.deepEqual(hitOnly.results,['译cached','']);
assert.equal(imageCalls.length,beforeRetry);
assert.equal((await imageJob(['red','blue','green'],true)).ok,false);
assert.equal(imageCalls.length,beforeRetry+1,'a manual retry only probes one request during cooldown');
imageMode='ready';
const again=await imageJob(['red','blue','green'],true);
assert.deepEqual(again.results,['译red','译blue','译green']);
assert.equal(imageCalls.length,beforeRetry+4);
imageMode='limit';
const many=await imageJob(Array.from({length:30},(_,i)=>'caption '+i));
assert.equal(many.ok,false);
assert.match(many.issue,/429/);
assert.ok(imageCalls.length<=beforeRetry+7,'stop a burst on rate limit');
console.log('PASS picture keeps ordered partial and cached replies, manual recovery and bounded outage traffic');

const modelCalls=[];
globalThis.fetch=async(url,init)=>{
  assert.equal(new URL(url).hostname,'localhost');
  const lines=JSON.parse(JSON.parse(init.body).messages[1].content);
  modelCalls.push(lines);
  let t=lines.map(s=>'译'+s);
  if(lines[0]==='missing list item')t.pop();
  else if(lines.length>1)t[1]=null;
  return Response.json({choices:[{message:{content:JSON.stringify({t})}}]});
};
const localImage=texts=>send({type:'imt:translate',purpose:'image',texts,
  config:{provider:'openai',allowFallback:true,openai:{baseUrl:localhost,model:'picture-test'}}});
const picture=['model A','model B','model C'];
assert.deepEqual((await localImage(picture)).results,['译model A','','译model C']);
assert.equal(modelCalls.length,1,'no paid re-request for missing items');
assert.deepEqual((await localImage(picture)).results,picture.map(s=>'译'+s));
assert.deepEqual(modelCalls.at(-1),['model B']);
const unaligned=await localImage(['missing list item','extra']);
assert.equal(unaligned.ok,false);
assert.deepEqual(unaligned.results,['','']);
assert.equal((await model(localhost,['first non-picture','second non-picture'])).ok,false);
console.log('PASS aligned empty model slot retained for retry; shortened array and partial non-image output rejected');
