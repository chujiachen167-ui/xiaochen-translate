// Deterministic request-count regression for the shipped IndexedDB callbacks.
// The fixture serializes transactions and supports rollback; timings belong in the browser test.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';

const root=path.resolve(process.argv[2]||'.');
let version=1, records=new Map([['tr',new Map()]]), tail=Promise.resolve();
let visits=0, reads=0, failKey;
const copy=structuredClone;
const seed=records.get('tr');
for(let i=0;i<2132;i++) seed.set('k'+i,{k:'k'+i,v:'cached line',t:i});

function transaction(setup) {
  const queue=[];
  let snapshot;
  const request=fn=>{
    const req={};
    queue.push(()=>{req.result=fn();req.onsuccess?.();});
    return req;
  };
  const store=(name,byTime=false)=>{
    const data=()=>snapshot.get(name);
    return {
      get:k=>request(()=>{reads++;return copy(data().get(k));}),
      put:(row,key)=>request(()=>{
        const k=key??row.k;
        if(k===failKey)throw Error('fixture aborted write');
        data().set(k,copy(row));
      }),
      clear:()=>request(()=>data().clear()),
      count:()=>request(()=>data().size),
      index:()=>store(name,true),
      openCursor(){
        let keys,i=0;
        const req={};
        const next=()=>{
          if(!keys) {
            keys=[...data().keys()];
            if(byTime)keys.sort((a,b)=>data().get(a).t-data().get(b).t);
          }
          const k=keys[i++];
          if(k!==undefined)visits++;
          req.result=k===undefined?null:{value:copy(data().get(k)),continue:()=>queue.push(next),delete:()=>request(()=>data().delete(k))};
          req.onsuccess?.();
        };
        queue.push(next);return req;
      }
    };
  };
  const tx={objectStore:store};
  tail=tail.then(()=>{
    snapshot=copy(records);
    try{
      setup?.(snapshot,tx);
      for(let i=0;i<queue.length;i++)queue[i]();
      records=snapshot;tx.oncomplete?.();
    }catch(error){tx.error=error;tx.onabort?.();}
  });
  return tx;
}
const db={transaction:()=>transaction(),objectStoreNames:{contains:name=>records.has(name)}};
globalThis.indexedDB={open(name,wanted){
  const req={result:db};
  queueMicrotask(()=>{
    if(wanted<=version){req.onsuccess();return;}
    const upgrade=transaction((snapshot,t)=>{
      db.createObjectStore=name=>{snapshot.set(name,new Map());return t.objectStore(name);};
      req.onupgradeneeded();
    });
    req.transaction=upgrade;
    upgrade.oncomplete=()=>{version=wanted;req.onsuccess();};
    upgrade.onabort=()=>{req.error=upgrade.error;req.onerror();};
  });
  return req;
}};
const api=await import(pathToFileURL(path.join(root,'src/cache.js')));
assert.deepEqual(await api.stats(),{count:2132,bytes:2132*62});
visits=reads=0;
assert.deepEqual(await api.stats(),{count:2132,bytes:2132*62});
const readCount=visits+reads;
assert.equal(readCount,process.argv.includes('--baseline')?2132:1);
const beforeRepeat = reads;
const repeated = await api.getMany(Array(100).fill('k0'));
assert.equal(repeated.get('k0'), 'cached line');
const repeatReads = reads - beforeRepeat;
console.log('IndexedDB reads for 100 identical keys:', repeatReads);
assert.equal(repeatReads, 1);
await Promise.all([api.setMany([{k:'k0',v:'a'},{k:'new',v:'discard'},{k:'new',v:'xyz'}]),api.setMany([{k:'other',v:'b'}])]);
const stats=await api.stats();
assert.deepEqual(stats,{count:2134,bytes:2132*62-20+46+42});
failKey='broken';
await assert.rejects(api.setMany([{k:'would-insert',v:'x'},{k:'broken',v:'x'}]));
failKey=undefined;
assert.deepEqual(await api.stats(),stats);
assert.equal((await api.getMany(['would-insert'])).size,0);
assert.equal(await api.prune(10),2126);
assert.deepEqual(await api.stats(),{count:8,bytes:5*62+42+46+42});
assert.deepEqual([...await api.getMany(['k0','other','new'])],[['k0','a'],['other','b'],['new','xyz']]);
await api.clearAll();
assert.deepEqual(await api.stats(),{count:0,bytes:0});
console.log(JSON.stringify({count:2132,reads:readCount,migration:true,overwrite:true,atomicAbort:true,prune:true,clear:true}));
