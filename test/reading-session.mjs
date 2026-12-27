import assert from 'node:assert/strict';
import {readingScope,readingSession,installReadingCleanup} from '../src/reading-session.js';

const base='https://reader.test';
const key=url=>readingScope(new URL(url,base))?.key;
for(const [a,b] of [
  ['/g/45/1/','/g/45/7'],['/g/45/','/g/45/16/'],['/read/book-a/3','/read/book-a/12'],
  ['/manga/book/chapter7/page/1','/manga/book/chapter7/page/5'],
  ['/reader/novel?id=45&page=1','/reader/novel?page=2&id=45'],
  ['/comic/vol-2/p1.html','/comic/vol-2/p2.html'],
  ['/#/reader/book-a/2','/#/reader/book-a/3'],['/abc#one','/abc#two']
])assert.equal(key(a),key(b),a);
for(const [a,b] of [
  ['/g/1/1','/g/2/1'],['/g/1','/g/11'],['/g/1/7','/g/1/comments'],
  ['/g/1/7','https://outside.test/g/1/7'],['/g/1/7','http://reader.test/g/1/7'],
  ['/g/1/7','https://reader.test:444/g/1/7'],['/g/1/7','https://reader.test.example.org/g/1/7'],
  ['/users/1','/users/2'],['/search?page=1','/search?page=2'],
  ['/read?id=1&page=1','/read?id=2&page=2'],['/#/reader/novel/1','/#/reader/other/1'],
  ['/reader/novel?a=1','/reader/novel?a=2'],['/reader/one/1','/reader/one/1?other=1']
])assert.notEqual(key(a),key(b),a);
assert.equal(readingScope('file:///comic/1'),null);
const data={other:'untouched'};
let update,remove,change;
globalThis.chrome={
  runtime:{id:'extension'},
  storage:{session:{
    get:async k=>k==null?{...data}:{[k]:data[k]},
    set:async values=>{await new Promise(r=>setTimeout(r,15));Object.assign(data,values);},
    remove:async keys=>{for(const k of [keys].flat())delete data[k];}
  },onChanged:{addListener(fn){change=fn;}}},
  tabs:{onUpdated:{addListener(fn){update=fn;}},onRemoved:{addListener(fn){remove=fn;}}}
};
installReadingCleanup();
const sender={id:'extension',frameId:0,url:base+'/g/45/1/',tab:{id:123}};
const send=(action,over={},language='jpn_vert')=>readingSession({action,language},{...sender,...over});
for(const from of [{tab:null},{id:'not-us'},{frameId:1},{url:'file:///book'}]){
  assert.equal((await send('start',from)).ok,false);
}
assert.equal((await send('start',{},'xyz')).ok,false);
assert.equal((await send('check')).on,false);
await Promise.all([send('start'),send('stop')]);
assert.equal((await send('check')).on,false);
await send('start');
const cold=await import('../src/reading-session.js?new_worker');
assert.equal((await cold.readingSession({action:'check'},{...sender,url:base+'/g/45/7/'})).language,'jpn_vert');
assert.equal((await send('check',{tab:{id:456}})).on,false);
assert.equal((await send('check',{url:base+'/g/45/42/'})).language,'jpn_vert');
assert.equal((await send('check',{url:base+'/g/99/1/'})).on,false);
update(123,{url:base+'/g/45/2/'});
assert.equal((await send('check')).on,true);
update(123,{url:base+'/users/1'});
assert.equal((await send('check')).on,false);
await send('start');
change({provider:{}},'sync');
assert.equal((await send('check')).on,false);
await send('start');
remove(123);
assert.equal((await send('check')).on,false);
assert.deepEqual(data,{other:'untouched'});
console.log('PASS pagination and scope boundaries, top frame and tab, delayed write, stop, navigation, provider, tab closed');
