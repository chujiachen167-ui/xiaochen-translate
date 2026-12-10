import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const {JSDOM}=createRequire(import.meta.url)('jsdom');
const root=path.resolve(process.argv[2]||'.');
const baseline=process.argv.includes('--baseline');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function run(reduce=false){
 const dom=new JSDOM('<body>'+Array.from({length:1002},(_,i)=>'<p id="p'+i+'">Reading passage '+i+'.</p>').join('')+'</body>',{url:'https://example.test/article',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document,requests=[];
 const raw={style:'gradual',provider:'bing',targetLang:'zh-CN'};
 w.matchMedia=()=>({matches:reduce});
 const long='一段较长的译文。'.repeat(45);
 w.HTMLElement.prototype.getBoundingClientRect=function(){
  const idx=Number(this.id.replace('p',''));
  const top=(idx-1000)*430;
  return {top,bottom:top+400,left:5,right:300,width:295,height:400};
 };
 let listener;
 w.chrome={storage:{sync:{get:async()=>raw},onChanged:{addListener(){}}},runtime:{onMessage:{addListener(fn){listener=fn;}},sendMessage(msg,cb){
  if(msg.type==='imt:translate')requests.push(...msg.texts);
  cb({ok:true,results:msg.texts.map(t=>msg.type==='imt:cache-lookup'?'':t.includes('1001')?long:'渐次舒展')});
 }}};
 try{
  for(const f of ['shared/defaults','content/core','content/page'])w.eval(await readFile(path.join(root,'src',f+'.js'),'utf8'));
  listener({type:'imt:set-page',on:true},{},()=>{});
  const deadline=Date.now()+20000;
  while(d.querySelectorAll('span.imt-trans').length!==1002&&Date.now()<deadline)await delay(15);
  assert.equal(d.querySelectorAll('span.imt-trans').length,1002);
  const position=requests.indexOf('Reading passage 1000.')+1;
  assert.equal(position,baseline?1001:1);
  if(!baseline){
   assert.equal(w.IMT_MERGE(w.IMT_DEFAULTS,{style:'dashed'}).style,'muted');
   assert.equal(w.IMT_MERGE(w.IMT_DEFAULTS,raw).style,'gradual');
   assert.equal(d.querySelector('#p1000 .imt-trans').textContent,'渐次舒展');
   assert.equal(d.querySelectorAll('#p1000 .imt-arrive-letter').length,reduce?0:4);
   assert.equal(d.querySelector('#p1001 .imt-trans').textContent,long);
   assert.equal(d.querySelector('#p1001 .imt-trans').childNodes.length,1);
   assert.equal(d.querySelector('#p20 .imt-arrive'),null);
  }
  listener({type:'imt:set-page',on:false},{},()=>{});
  assert.equal(d.querySelectorAll('.imt-trans,.imt-arrive-letter').length,0);
  console.log(JSON.stringify({position,translated:1002,reduce,baseline}));
 }finally{w.close()}
}
await run();
if(!baseline)await run(true);
