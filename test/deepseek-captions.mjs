import assert from 'node:assert/strict';
import {PROVIDERS} from '../src/providers.js';
const bodies=[];
globalThis.fetch=async(url,opts)=>{
  bodies.push(JSON.parse(opts.body));
  return new Response(JSON.stringify({choices:[{message:{content:'{"t":["明天见。"]}'}}]}));
};
const api='https://api.deepseek.com';
async function sample(baseUrl,model,caption=true){
  const res=await PROVIDERS.openai.translate(['See you tomorrow.'],'zh-CN',{baseUrl,model,apiKey:'fake'},undefined,false,caption);
  assert.deepEqual(res,['明天见。']);
  return bodies.at(-1);
}
const flash=await sample(api,'deepseek-flash');
assert.equal(flash.thinking.type,'disabled');
assert.equal(flash.model,'deepseek-flash');
assert.equal((await sample(api+'/v1','deepseek-v4-pro')).thinking.type,'disabled');
assert.equal((await sample(api,'deepseek-chat')).model,'deepseek-flash');
assert.equal((await sample(api,'deepseek-flash',false)).thinking,undefined);
assert.equal((await sample('https://api.deepseek.com.example.org','deepseek-flash')).thinking,undefined);
assert.equal((await sample('https://example.org','deepseek-chat')).model,'deepseek-chat');
assert.equal((await sample(api,'custom')).thinking,undefined);
console.log('PASS DeepSeek subtitle mode, ordinary translation, legacy model, independent gateways');
