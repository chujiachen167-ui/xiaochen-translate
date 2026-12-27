// Isolated synthetic captions, real bundled OCR. No internet or user profile.
import {chromium} from 'playwright-core';
import path from 'node:path';
import assert from 'node:assert/strict';

const context=await chromium.launchPersistentContext('',{
  executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless:true,offline:true,ignoreDefaultArgs:['--disable-extensions'],
  args:['--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking',
    '--disable-renderer-backgrounding','--disable-breakpad','--host-resolver-rules=MAP * ~NOTFOUND']
});
try {
  await context.route(/^https?:/,route=>route.abort());
  const dev=await context.browser().newBrowserCDPSession();
  const {id}=await dev.send('Extensions.loadUnpacked',{path:path.resolve(process.env.IMT_EXT_ROOT||'.')});
  const control=await context.newPage();
  await control.goto('chrome-extension://'+id+'/src/reader/lens.html');
  const results=await control.evaluate(async()=>{
    const {recognize,drawTranslation}=await import('./image.js');
    const data={};
    for(const mode of ['mixed','english','japanese','texture']){
      const canvas=document.createElement('canvas');
      canvas.width=1240;canvas.height=1600;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.fillStyle='#faf9f7';ctx.fillRect(0,0,1240,1600);
      ctx.strokeStyle='#373534';ctx.lineWidth=4;
      ctx.strokeRect(45,85,1150,710);
      ctx.fillStyle='#223044';ctx.fillRect(45,862,1150,605);
      const text=(s,x,y,font,color)=>{
        ctx.fillStyle=color;ctx.font=font;ctx.fillText(s,x,y);
      };
      if(mode==='mixed'||mode==='japanese'){
        ctx.fillStyle='white';ctx.beginPath();ctx.ellipse(710,423,130,315,0,0,Math.PI*2);ctx.fill();ctx.stroke();
        [...'明日はいい天気'].forEach((s,i)=>text(s,684,260+i*62,'50px "Yu Gothic"','#161516'));
        text('小さな声が聞こえた',115,640,'16px "Yu Gothic"','#444');
        [...'ここは静かだ'].forEach((s,i)=>text(s,955,332+i*20,'17px "Yu Gothic"','#333'));
      }
      if(mode==='mixed'||mode==='english'){
        text('THREE DAYS LATER',95,62,'12px Arial','#696460');
        text('BEFORE SUNRISE',211,1114,'bold 13px Arial','#fdfdfd');
        text('Open the gate',485,1420,'14px Arial','#ebeced');
        if(mode==='english')text('TIME TO GO',420,410,'bold 42px Arial','#272727');
      }
      for(let k=0;k<75;k++) {
        ctx.beginPath();ctx.moveTo(1180,198+k*6);ctx.lineTo(1040,300+k*2);ctx.stroke();
      }
      const rows=await recognize(canvas,{language:mode==='japanese'?'jpn_vert':'auto'});
      rows.forEach((r,i)=>r.translation=['到了','好','天亮','开门','听见了','明天'][i%6]);
      const layer=drawTranslation(canvas,rows,true);
      data[mode]=rows.map((v,i)=>[v.text,v.detail||'',layer.placed.includes(i),
        ...['x','y','w','h'].map(k=>Math.round(v.box[k]*(k==='x'||k==='w'?1240:1600)))]);
    }
    // Tilted lettering and reversed colours, including a short emphatic word.
    // Check the actual bundled OCR and transparent overlay together.
    const panel=document.createElement('canvas');
    panel.width=800;panel.height=1000;
    const g=panel.getContext('2d',{willReadFrequently:true});
    g.fillStyle='#36536d';g.fillRect(0,0,800,1000);
    function balloon(x,y,tilt,lines,size,reverse=false) {
      g.save();g.translate(x,y);
      g.fillStyle=reverse?'#161733':'#cbece4';
      g.beginPath();g.ellipse(0,0,180,86,0,0,Math.PI*2);g.fill();
      g.rotate(tilt);g.textBaseline='middle';g.textAlign='center';
      g.fillStyle=reverse?'#fefefe':'#151536';
      g.font='bold '+size+'px Arial';
      lines.forEach((s,i)=>g.fillText(s,0,(i-(lines.length-1)/2)*size*1.25));
      g.restore();
    }
    balloon(305,250,-.12,['COME BACK','LATER'],25);
    balloon(475,550,.12,['LET US GO'],30);
    balloon(240,785,0,['YOU!'],54,true);
    const words=await recognize(panel,{language:'auto'});
    const layer=drawTranslation(panel,words.map(r=>({...r,translation:'好了！'})),true);
    data.balloons=words.map((r,i)=>[r.text,layer.placed.includes(i)]);
    // A single Japanese column must not take over two narrow English
    // conversations. Both English runs share an open background.
    const mixed=document.createElement('canvas');
    mixed.width=1100;mixed.height=940;
    const m=mixed.getContext('2d',{willReadFrequently:true});
    m.fillStyle='#aaa';m.fillRect(0,0,1100,940);
    m.fillStyle='white';m.beginPath();m.ellipse(840,437,130,315,0,0,Math.PI*2);m.fill();
    m.fillRect(40,116,565,595);
    m.fillStyle='#111';m.font='50px "Yu Gothic"';
    [...'明日はいい天気'].forEach((s,i)=>m.fillText(s,814,274+i*62));
    m.textAlign='center';
    m.font='bold 20px Arial';
    ['THE LAST','TRAIN LEFT','THE CITY','THIS MORNING','WE NEED','TO WAIT','FOR THE','NEXT ONE','AT THE','STATION'].forEach((s,i)=>m.fillText(s,194,265+i*26));
    m.font='bold 17px Arial';
    ['THE TRIP','WILL TAKE','ANOTHER','36 HOURS.'].forEach((s,i)=>m.fillText(s,397,246+i*23));
    const paragraphs=await recognize(mixed,{language:'auto'});
    const overlay=drawTranslation(mixed,paragraphs.map(r=>({...r,translation:r.vertical?'明天是好天气':'还要再等三十六个小时。'})),true);
    data.paragraphs=paragraphs.map((r,i)=>[r.text,overlay.placed.includes(i),!!r.detail]);
    return data;
  });
  console.log(JSON.stringify(results,null,0));
  if(!process.env.IMT_DETAIL_BASELINE){
    for(const p of ['mixed','english']){
      const text=results[p].map(r=>r[0].toLowerCase()).join(' ');
      for(const part of ['three days later','before sunrise','open the gate']){
        assert.ok(text.includes(part),p+': '+part);
        assert.equal(text.split(part).length,2,'no duplicate '+part);
      }
    }
    for(const p of ['mixed','japanese']) {
      const text=results[p].map(r=>r[0]).join(' ');
      assert.match(text,/明日はいい天気/);
      assert.match(text,/小さな声/);
      assert.match(text,/ここは静か/);
    }
    assert.equal(results.texture.length,0);
    assert.deepEqual(results.balloons,[['COME BACK LATER',true],['LET US GO',true],['YOU!',true]]);
    assert.ok(results.mixed.some(r=>r[1]&&r[2]));
    assert.equal(results.paragraphs.length,3);
    assert.ok(results.paragraphs.every(([,placed,detail])=>placed && !detail));
    assert.ok(results.paragraphs.some(([s])=>s.includes('明日はいい天気')));
    assert.ok(results.paragraphs.some(([s])=>s.startsWith('THE LAST TRAIN') && s.endsWith('AT THE STATION')));
    assert.ok(results.paragraphs.some(([s])=>s.includes('THE TRIP WILL TAKE ANOTHER 36 HOURS')));
    console.log('PASS real local OCR: small captions, inverse text, mixed Japanese, no duplicate or texture overlays');
  }
}finally{await context.close();}
