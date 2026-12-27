// Optional online test. Only the synthetic English lines below are sent to Microsoft.
// node test/reader-live.mjs --live        (Chrome, ffmpeg and playwright-core)
import {chromium} from 'playwright-core';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {writeZip} from '../src/reader/vendor/zip.js';

if(!process.argv.includes('--live')) throw Error('Use --live to send synthetic text to Microsoft.');
const shots=process.env.IMT_READER_SHOTS;
const dir=path.resolve(process.env.IMT_PROFILE_ROOT || os.tmpdir());
const profile=await mkdtemp(path.join(dir,'imt-live-'));
const outputs=process.env.IMT_DEMO_OUTPUT;
const file=(name,bytes,mimeType)=>({name,buffer:Buffer.from(bytes),mimeType});
const fixtures=['Look up.','There it is.','A bright star.','I see it.','It is moving.','So fast!','Is it a comet?','Maybe.','It is gone.','Good night.'];
const stamp=n=>'00:00:0'+Math.floor(n/1000)+','+String(n%1000).padStart(3,'0');
const srt=fixtures.map((s,i)=>[i+1,stamp(i*360)+' --> '+stamp((i+1)*360),s].join('\n')).join('\n\n');
let context;
try{
  if(shots)await mkdir(shots,{recursive:true});
  if(outputs)await mkdir(outputs,{recursive:true});
  context=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.IMT_BROWSER||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,viewport:{width:1366,height:900},acceptDownloads:true,
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--no-first-run','--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:path.resolve(process.env.IMT_EXT_ROOT||'.')});
  const tab=await context.newPage();
  const requests=[],errors=[];
  context.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(new URL(r.url()).hostname)});
  tab.on('pageerror',e=>errors.push(e.message));
  await tab.goto('chrome-extension://'+id+'/src/reader/index.html');
  const click=s=>tab.locator(s).click();
  const lines=s=>tab.locator('#lines '+s).allInnerTexts();
  const wait=()=>tab.locator('#stop').waitFor({state:'hidden',timeout:45000});
  async function load(input,ocr=false){
    const start=requests.length;
    await tab.locator('#file').setInputFiles(input);
    await tab.waitForSelector('#desk');
    assert.equal(await tab.inputValue('#provider'),'bing');
    await tab.selectOption('#language','zh-CN');
    if(ocr){await click('#ocr');await wait();}
    await tab.waitForSelector('.original',{timeout:5000});
    assert.equal(requests.length,start,'Sent data without clicking translate');
  }
  async function translate(){
    await click('#translate');
    await wait();
    const results=await lines('.translation');
    console.log(JSON.stringify({results,notice:await tab.innerText('#notice')}));
    assert.ok(results.length && !await tab.locator('.err').count() && results.every(t=>/[\u4e00-\u9fff]/.test(t)));
    return results;
  }
  async function save(tag,format,ext=format){
    await tab.mouse.move(10,10);
    if(shots)await tab.screenshot({path:path.join(shots,'live-'+tag+'.png')});
    const count=requests.length;
    await click('#download');
    const [d]=await Promise.all([tab.waitForEvent('download'),click('#choices [data-format="'+format+'"]')]);
    assert.equal(await d.failure(),null);
    if(outputs)await d.saveAs(path.join(outputs,tag+'.'+ext));
    await click('#changeFile');
    await tab.waitForSelector('#start');
    assert.equal(requests.length,count);
  }

  await load(file('Night.srt',srt,'application/x-subrip'));
  assert.deepEqual(await lines('.original'),fixtures);
  const result=await translate();
  const preplay=requests.length;
  const video=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',
    'gradients=s=640x360:r=30:c0=0x14263f:c1=0x497392:c2=0xf9a870:n=3:x0=50:y0=10:x1=550:y1=350',
    '-t','4','-pix_fmt','yuv420p','-c:v','libx264','-g','15','-preset','ultrafast','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true});
  await tab.locator('[data-p="file"]').setInputFiles(file('Night.mp4',video,'video/mp4'));
  await tab.locator('.lp-translated').filter({hasText:result[0]}).waitFor();
  await tab.selectOption('[data-p="rate"]','3');
  await tab.evaluate(()=>{
    const v=document.querySelector('video');
    const report=window.liveReport={seen:[],pauses:0,firstMs:Math.round(v.currentTime*1000),rate:v.playbackRate};
    const loop=()=>{
      const caption=document.querySelector('.lp-translated');
      if(caption && caption.getBoundingClientRect().height>0 && report.seen.at(-1)!==caption.textContent)
        report.seen.push(caption.textContent);
      if(!v.ended)requestAnimationFrame(loop);
    };
    v.addEventListener('pause',()=>{if(!v.ended)report.pauses++;});
    v.addEventListener('play',loop,{once:true});
  });
  await click('[data-p="play"]');
  await tab.waitForFunction(()=>document.querySelector('video').ended);
  const report=await tab.evaluate(()=>window.liveReport);
  console.log('Live 3x',JSON.stringify(report),'playback HTTP requests',requests.length-preplay);
  assert.equal(requests.length,preplay);
  assert.deepEqual(report,{seen:result,pauses:0,firstMs:0,rate:3});
  await tab.locator('.time').first().click();
  await tab.waitForSelector('.lp-translated');
  // A demonstration of a human edit, explicitly kept out of the 3x measurement.
  const ambiguous=tab.locator('#lines .line').nth(4);
  await ambiguous.hover();
  await ambiguous.locator('.edit').click();
  assert.match(await tab.innerText('#contextBefore'),/A bright star/);
  assert.match(await tab.innerText('#contextAfter'),/comet/);
  await tab.fill('#targetText','它在移动。');
  if(shots)await tab.screenshot({path:path.join(shots,'live-review.png')});
  await click('#editForm button.primary');
  assert.equal((await lines('.translation'))[4],'它在移动。');
  assert.equal(requests.length,preplay);
  await tab.locator('.time').first().click();
  await save('night','bilingual','srt');

  const png=await tab.evaluate(()=>{
    const c=document.createElement('canvas');c.width=1200;c.height=740;
    const g=c.getContext('2d');g.fillStyle='#decfa7';g.fillRect(0,0,c.width,c.height);
    g.font='bold 44px Arial';g.textAlign='center';g.lineWidth=4;
    for(const [x,y,label] of [[330,206,'HELLO WORLD'],[835,522,'OPEN THE DOOR']]){
      g.fillStyle='#fff';g.beginPath();g.ellipse(x,y,262,120,0,0,Math.PI*2);g.fill();g.stroke();
      g.fillStyle='#000';g.fillText(label,x,y+12);
    }
    return c.toDataURL().split(',')[1];
  });
  await load(file('Dialogue.png',Buffer.from(png,'base64'),'image/png'),true);
  assert.deepEqual(await lines('.original'),['HELLO WORLD','OPEN THE DOOR']);
  await translate();
  await save('dialogue','png');

  const body='<h1>Reading by the sea</h1><p>Every wave brings a new story.</p><p>The first stars appear over the water.</p>';
  const fixture=await context.newPage();
  await fixture.setContent('<style>body{padding:54px;color:#203a4e;font:20px Georgia}h1{margin:20px 0 48px}p{margin:32px 0}</style>'+body);
  const pdf=await fixture.pdf({format:'A4',printBackground:true});
  await fixture.close();
  await tab.bringToFront();
  await load(file('Coast.pdf',pdf,'application/pdf'));
  assert.equal((await translate()).length,3);
  await save('coast','pdf');
  const epub=await writeZip(new Map([
    ['mimetype','application/epub+zip'],
    ['META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['book.opf','<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Evening Walks</dc:title><dc:identifier id="id">urn:uuid:d932e631-1964-4103-bf6c-cb58b7381f65</dc:identifier><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="c" href="coast.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'],
    ['nav.xhtml','<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="coast.xhtml">Evening</a></li></ol></nav></body></html>'],
    ['coast.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Evening</title></head><body>'+body+'<p>We turn around and walk home.</p></body></html>']
  ]));
  await load(file('Evening.epub',await epub.arrayBuffer(),'application/epub+zip'));
  assert.equal((await translate()).length,4);
  await save('evening','epub');
  assert.deepEqual([...new Set(requests)],['www.bing.com']);
  assert.deepEqual(errors,[]);
  console.log('PASS live Microsoft SRT, local playback, OCR to PNG, PDF, EPUB. Observed HTTP requests',requests.length);
}finally{
  await context?.close();
  if(path.dirname(profile)===dir && path.basename(profile).startsWith('imt-live-'))await rm(profile,{recursive:true,force:true,maxRetries:3});
}
