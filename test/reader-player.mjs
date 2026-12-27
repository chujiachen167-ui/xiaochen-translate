import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountPlayer} from '../src/reader/player.js';

const {window:w} = new JSDOM('<main></main>', {pretendToBeVisual:true});
const host = w.document.querySelector('main');
const active = [], jumped = [], revoked = [];
let generated = 0;
w.URL.createObjectURL = () => 'blob:fixture-' + (++generated);
w.URL.revokeObjectURL = url => revoked.push(url);
const player = mountPlayer(host,{onCue:i=>active.push(i), onSeekSegment:i=>jumped.push(i)});
const get = s => host.querySelector(s);
const ctrl = s => get('[data-p="'+s+'"]');
const video = get('video');
const notify = (name,target=video)=>target.dispatchEvent(new w.Event(name));
const text = () => get('.lp-lines').textContent;
const step = t => {video.currentTime = t;notify('timeupdate');};
const select = (name='fixture.mp4') => {
  Object.defineProperty(ctrl('file'),'files',{configurable:true,value:[new w.File(['clip'],name)]});
  notify('change',ctrl('file'));
};
let ended = false;
Object.defineProperties(video,{
  currentSrc:{get:()=>video.src},
  videoWidth:{value:640}, videoHeight:{value:360},
  duration:{value:8}, ended:{get:()=>ended}
});
video.load = video.pause = ()=>{};
const cues=[
  {start:0,end:1,index:3,text:'Hello',translation:'你好'},
  {start:1,end:4,index:1,text:'This is a long line.'},
  {start:2,end:3,index:2,text:'Overlap',translation:'重叠'},
  {start:4.5,end:6,index:0,text:'<img onerror=alert(1)>',translation:'<script>document.body</script>'},
  {start:9,end:10,index:4,text:'Past end'}
];
try {
  player.update(cues);
  assert.match(get('.lp-status').textContent,/翻译全部/);
  assert.equal(player.seek(3), true);
  assert.equal(player.seek(42),false);
  select('fake.m3u8');
  assert.equal(generated,0);
  select();
  notify('loadedmetadata');
  assert.equal(text(),'Hello你好');
  assert.equal(active.at(-1),3);
  assert.equal(ctrl('prev').disabled,true);
  step(1);
  assert.equal(text(),cues[1].text);
  step(2.2);
  assert.equal(text(),cues[1].text+'Overlap重叠');
  assert.equal(active.at(-1),2);
  step(3);
  assert.equal(text(),cues[1].text);
  assert.equal(active.at(-1),1);
  ctrl('next').click();
  assert.equal(video.currentTime,4.5);
  assert.deepEqual(jumped,[0]);
  jumped.length=0;
  step(4);
  assert.equal(text(),'');
  assert.equal(active.at(-1),-1);
  ctrl('next').click();
  assert.deepEqual(jumped,[0]);
  assert.equal(video.currentTime,4.5);
  assert.equal(get('.lp-lines img,.lp-lines script'),null);
  assert.equal(ctrl('next').disabled,true);
  assert.equal(player.seek(4),false);
  assert.equal(video.currentTime,4.5);
  ctrl('prev').click();
  assert.deepEqual(jumped,[0,2]);
  player.seek(1);
  assert.deepEqual(jumped,[0,2]);
  assert.equal(active.at(-1),1);
  cues[1].translation='这是一行长字幕。';
  player.update(cues);
  assert.ok(text().includes(cues[1].translation));
  ctrl('sub').value='translation';notify('change',ctrl('sub'));
  assert.equal(text(),cues[1].translation);
  ctrl('sub').value='original';notify('change',ctrl('sub'));
  assert.equal(text(),cues[1].text);
  ctrl('position').value='0.12';notify('input',ctrl('position'));
  assert.equal(text(),'Hello');
  ctrl('rate').value='3'; notify('change',ctrl('rate'));
  assert.equal(video.playbackRate,3);
  ctrl('sound').click();
  assert.equal(video.muted,true);
  ended=true;notify('ended');
  assert.equal(text(),'');
  ended=false;
  select('replacement.mp4');
  assert.deepEqual(revoked,['blob:fixture-1']);
  notify('loadedmetadata');
  ctrl('close').click();
  assert.equal(get('.lp-screen').hidden,true);
  assert.deepEqual(revoked,['blob:fixture-1','blob:fixture-2']);
  select();notify('loadedmetadata');
  player.dispose();player.dispose();
  assert.equal(host.childElementCount,0);
  assert.equal(player.seek(1),false);
  assert.deepEqual(revoked,['blob:fixture-1','blob:fixture-2','blob:fixture-3']);
  console.log('PASS local subtitle player: anticipation, exact boundaries, overlaps, gaps, seek, source order, update, untrusted text and cleanup');
} finally {player.dispose();w.close();}
