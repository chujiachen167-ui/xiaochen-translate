import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Use the shipped scheduler, adapters and message handler. Replace IndexedDB and the network.
registerHooks({
  load(url, context, next) {
    if (!url.endsWith('/src/cache.js')) return next(url, context);
    return { format: 'module', shortCircuit: true, source:
      'export const getMany = async () => new Map(), setMany = async () => {}, cacheKey = x => JSON.stringify(x);' };
  }
});
let listener;
globalThis.chrome = {
  storage: { local: { get: async () => ({ transmartClientKey: 'fixture' }) } },
  runtime: { onMessage: { addListener(fn) { listener = fn; } }, onInstalled: { addListener() {} } },
  commands: { onCommand: { addListener() {} } }
};
await import('../src/background.js');
const send = msg => new Promise(resolve => listener(msg, {}, resolve));
if (process.argv.includes('--online')) {
  const networkFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    if (String(url).includes('transmart.qq.com')) throw new Error('腾讯测试断路');
    return networkFetch(url, options);
  };
  for (const id of ['transmart', 'bing', 'google', 'mock', 'openai']) {
    const result = await send({type: 'imt:test', config: {provider: id}});
    console.log(id, JSON.stringify(result));
  }
  const batch = await send({type: 'imt:translate', config: {provider: 'transmart'}, texts: ['The sky is blue.', 'The grass is green.']});
  console.log('Live fallback (Node, no browser DOM):', JSON.stringify(batch));
  assert.ok(batch.ok && batch.results.every(text => /[\u3400-\u9fff]/.test(text)), 'Live fallback produced no Chinese translation');
  process.exit(0);
}
let faults = true;
let hanging = false;
let calls = 0;
globalThis.fetch = async (url, options) => {
  if (String(url).includes('transmart.qq.com')) {
    calls++;
    if (hanging) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
    if (faults) throw new Error('simulated disconnect');
    return Response.json({ auto_translation: ['腾讯测试译文'] });
  }
  if (url === 'https://www.bing.com/translator') return new Response('params_AbusePreventionHelper = [1,"fixture",3600000]; IG:"fixture"');
  if (String(url).startsWith('https://www.bing.com/ttranslatev3')) return Response.json([{ translations: [{ text: '备用测试译文' }] }]);
  throw new Error('Unexpected fixture URL');
};
const selected = { provider: 'transmart', targetLang: 'zh-CN' };
const batch = text => send({ type: 'imt:translate', config: selected, texts: [text] });
const test = () => send({ type: 'imt:test', config: selected });
assert.equal((await batch('first')).provider, 'bing');
assert.equal(calls, 1);
assert.equal((await batch('second')).provider, 'bing');
assert.equal(calls, 2);
assert.equal((await batch('third')).provider, 'bing');
assert.equal(calls, 2);
console.log('PASS one try, immediate fallback, skip after two consecutive failures');
const failed = await test();
assert.equal(failed.ok, false);
assert.match(failed.error, /simulated disconnect/);
assert.equal(typeof failed.ms, 'number');
faults = false;
assert.equal((await test()).provider, 'transmart');
assert.equal((await batch('recovered')).provider, 'transmart');
console.log('PASS direct diagnostic reports error and elapsed time, successful retest restores selected provider');
hanging = true;
const start = performance.now();
assert.equal((await batch('deadline')).provider, 'bing');
const elapsed = Math.round(performance.now() - start);
assert.ok(elapsed >= 6900 && elapsed < 8100, String(elapsed));
console.log('PASS stalled provider aborted and next provider completed, elapsed ' + elapsed + ' ms (local fixtures)');

const caption = text => send({type:'imt:translate', purpose:'caption', config:selected, texts:[text]});
const firstCaption = await caption('live caption');
assert.equal(firstCaption.provider,'bing');
assert.ok(firstCaption.ms >= 1500 && firstCaption.ms < 2600);
const callsBeforeCooldown = calls;
assert.equal((await caption('next live caption')).provider,'bing');
assert.equal(calls,callsBeforeCooldown);
hanging=false;
assert.equal((await batch('page during subtitle cooldown')).provider,'transmart');
console.log('PASS subtitle fallback',firstCaption.ms,'ms; next cue skipped stalled provider; normal page still used selected provider');

const comparison=await send({type:'imt:caption-benchmark',config:selected});
assert.equal(comparison.success,6);
assert.equal(comparison.onTime,6);
assert.equal(comparison.stopped,false);
faults=true;
const unavailable=await send({type:'imt:caption-benchmark',config:selected});
assert.equal(unavailable.success,0);
assert.equal(unavailable.stopped,true);
console.log('PASS subtitle benchmark measures the selected adapter directly, without serving cached or fallback results');

