// Real Chrome extension, fresh disposable profile, local model fixture. No account or API key.
// Run: node test/reader-journey.mjs. Optional IMT_EXT_ROOT, IMT_BROWSER, IMT_READER_SHOTS.
// IMT_READER_SAMPLES saves the two original input fixtures in a new directory.
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {JSDOM} from 'jsdom';
import {writeZip,readZip} from '../src/reader/vendor/zip.js';

const root=path.resolve(process.env.IMT_EXT_ROOT || fileURLToPath(new URL('..',import.meta.url)));
const browser=process.env.IMT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const shots=process.env.IMT_READER_SHOTS;
const asFile=(name,text,mimeType='text/plain')=>({name,mimeType,buffer:Buffer.from(text)});
const dictionary=new Map([
  ['A sky full of stars','繁星点点的夜空'],
  ['The stars above the lake shine like lanterns.','湖面上方，群星如灯。'],
  ['Along the coastline','沿着海岸线'],
  ['At sunrise we walked along the beach.','日出时，我们在海滩漫步。'],
  ['Are you ready?','你准备好了吗？'],
  ['We are almost there.','我们就快到了。'],
  ['A field note about birds.','一则关于鸟类的野外笔记。'],
  ['The little bird returns in spring.','这只小鸟会在春天归来。'],
  ['A second note.','第二条笔记。'],
  ['Reading by the sea','在海边读书'],
  ['Every wave brings a new story.','每一朵浪花都带来一个新故事。'],
  ['HELLO WORLD','你好，世界！'],
  ['OPEN THE DOOR','请开门！']
]);

async function makeBook() {
  const xhtml=body=>'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Reader</title></head><body>'+body+'</body></html>';
  const book=await writeZip(new Map([
    ['mimetype','application/epub+zip'],
    ['META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['book.opf','<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'+
      '<dc:title>Under the Stars</dc:title><dc:identifier id="id">urn:uuid:e499c51b-1afc-4037-bcd4-e956a9f33366</dc:identifier><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>'+
      '<manifest><item id="second" href="ch2.xhtml" media-type="application/xhtml+xml"/><item id="first" href="ch1.xhtml" media-type="application/xhtml+xml"/>'+
      '<item id="navigation" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="first"/><itemref idref="second"/></spine></package>'],
    ['nav.xhtml',xhtml('<nav epub:type="toc"><ol><li><a href="ch1.xhtml">01 · Nightfall</a></li><li><a href="ch2.xhtml">02 · Sunrise</a></li></ol></nav>')],
    ['ch2.xhtml',xhtml('<h1>Along the coastline</h1><p>At sunrise we walked along the beach.</p>')],
    ['ch1.xhtml',xhtml('<h1>A sky full of stars</h1><p>The <em>stars</em> above the lake shine like lanterns.</p><p hidden="hidden">Do not translate this.</p>')]
  ]));
  return asFile('stars.epub',await book.arrayBuffer(),'application/epub+zip');
}

const calls=[],unexpected=[],errors=[];
const server=createServer(async(req,res)=>{
  if (req.method==='GET') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end('<!doctype html><html lang="en"><title>Sample article</title><p>Open the reader.</p></html>');
  }
  if (req.method==='OPTIONS') {
    res.writeHead(204,{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'});
    return res.end();
  }
  try {
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/v1/chat/completions');
    assert.equal(req.headers.authorization,undefined);
    const parts=[];
    for await (const chunk of req) parts.push(chunk);
    const body=JSON.parse(Buffer.concat(parts).toString());
    const texts=JSON.parse(body.messages.find(m=>m.role==='user').content);
    assert.ok(Array.isArray(texts));
    calls.push(texts);
    const translations=texts.map(text=>dictionary.get(text) || ('试译 · '+text));
    res.writeHead(200,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*'});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({t:translations})}}]}));
  } catch (error) {
    errors.push(error.message);
    res.writeHead(400);
    res.end();
  }
});
await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let context,reader;
try {
  context=await chromium.launchPersistentContext('',{
    executablePath:browser,headless:true,viewport:{width:1366,height:900},acceptDownloads:true,
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-sync','--disable-background-networking',
      '--disable-renderer-backgrounding','--disable-background-timer-throttling']
  });
  context.setDefaultTimeout(12000);
  context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
  await context.route(/^https?:/,route=>{
    const url=new URL(route.request().url());
    if (url.origin===origin) return route.continue();
    unexpected.push(url.origin);
    return route.abort();
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:root});
  const sw=context.serviceWorkers().find(w=>w.url().startsWith('chrome-extension://'+id+'/')) ||
    await context.waitForEvent('serviceworker',{predicate:w=>w.url().startsWith('chrome-extension://'+id+'/')});
  const version=await sw.evaluate(async baseUrl=>{
    await chrome.storage.sync.set({provider:'openai',targetLang:'zh-CN',allowFallback:false,
      openai:{baseUrl,model:'reader-fixture',temperature:0.2}});
    return chrome.runtime.getManifest().version;
  },origin+'/v1');
  const src='chrome-extension://'+id+'/src/';
  const options=await context.newPage();
  await options.goto(src+'options.html');
  await options.locator('.provider.on').waitFor();
  const article=await context.newPage();
  await article.goto(origin+'/article');
  await article.bringToFront();
  await sw.evaluate(()=>chrome.action.openPopup());
  await options.waitForFunction(()=>!!chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('#btnReader'),null,{polling:100});
  const opened=context.waitForEvent('page');
  await options.evaluate(()=>chrome.extension.getViews({type:'popup'})[0].document.querySelector('#btnReader').click());
  reader=await opened;
  await reader.waitForURL(src+'reader/index.html');
  await reader.bringToFront();
  const find=selector=>reader.locator(selector);
  const row=index=>find('#lines .line').nth(index);
  const click=selector=>find(selector).click();
  const count=()=>calls.flat().length;
  const shot=async name=>{
    if (!shots) return;
    await mkdir(shots,{recursive:true});
    await reader.screenshot({path:path.join(shots,'reader-'+name+'.png'),animations:'disabled',caret:'initial'});
  };
  const returnHome=async()=>{
    await click('#changeFile');
    await reader.waitForFunction(()=>!document.querySelector('#start').hidden || document.querySelector('#askDialog').open);
    if (await find('#askDialog').isVisible()) await click('#confirm');
    await find('#start').waitFor();
    await find('#desk').waitFor({state:'hidden'});
  };
  const open=async file=>{
    const before=count();
    const chooser=reader.waitForEvent('filechooser');
    await click('#browse');
    await (await chooser).setFiles(file);
    await row(0).waitFor();
    await reader.waitForTimeout(180);
    assert.equal(count(),before,'Opening a file unexpectedly requested a translation');
    assert.equal(await find('#provider').inputValue(),'openai');
    assert.equal(await find('#language').inputValue(),'zh-CN');
  };
  const translatePage=async()=>{
    const before=count();
    await click('#translate');
    await find('#askDialog').waitFor();
    assert.equal(count(),before,'Model was called before current-page consent');
    await click('#confirm');
  };
  const translated=async (index,expected)=>{
    const target=row(index).locator('.translation');
    await target.filter({hasText:expected}).or(target.and(find('.err'))).first().waitFor();
    assert.equal(await target.evaluate(el=>el.classList.contains('err')),false,await find('#notice').textContent());
    await find('#stop').waitFor({state:'hidden'});
  };
  const revise=async (index,text)=>{
    const before=count();
    await row(index).hover();
    await row(index).locator('.edit').click();
    await find('#targetText').fill(text);
    await click('#editForm button.primary');
    await translated(index,text);
    assert.equal(count(),before,'Editing should not send the file again');
  };
  const exportFile=async (format,extension)=>{
    const before=count();
    await click('#download');
    const option=find('#choices button[data-format="'+format+'"]');
    await option.waitFor();
    const [download]=await Promise.all([reader.waitForEvent('download'),option.click()]);
    assert.equal(await download.failure(),null);
    assert.ok(download.suggestedFilename().toLowerCase().endsWith('.'+extension),download.suggestedFilename());
    const contents=await readFile(await download.path());
    assert.ok(contents.length>0,'Received empty export');
    if (await find('#exportDialog').isVisible()) await reader.keyboard.press('Escape');
    assert.equal(count(),before,'Export must not call the model');
    return contents;
  };

  await find('#start').waitFor();
  await shot('start');
  console.log('PASS real toolbar popup → reader',version);
  await find('#file').setInputFiles(asFile('bad.epub','not an ebook','application/epub+zip'));
  await find('#notice').waitFor();
  assert.match(await find('#notice').innerText(),/EPUB|文件|损坏|解析|格式/);
  assert.equal(await find('#start').isVisible(),true);
  assert.equal(count(),0);
  console.log('PASS invalid EPUB stays local and reader remains usable');

  await open(await makeBook());
  assert.equal(await find('#chapters button').count(),2);
  assert.match(await row(0).innerText(),/A sky full of stars/);
  await click('#all');
  await find('#askDialog').waitFor();
  assert.equal(count(),0,'Whole-book confirmation must precede any translation');
  await click('#confirm');
  await find('#stop').waitFor({state:'hidden'});
  await translated(1,'湖面上方');
  await find('#chapters button.complete').nth(1).waitFor();
  assert.deepEqual(calls.flat().sort(),[...dictionary.keys()].slice(0,4).sort());
  await revise(1,'湖面之上，星星宛如明灯。');
  await shot('epub');
  await find('#chapters button').nth(1).click();
  await translated(1,'日出时');
  const epub=await exportFile('epub','epub');
  const archive=await readZip(new Blob([epub]));
  const xml=new TextDecoder().decode(await archive.get('ch1.xhtml').bytes());
  assert.match(xml,/湖面之上，星星宛如明灯。/);
  assert.match(xml,/<em[^>]*>stars<\/em>/);
  await returnHome();
  await open(asFile('again.epub',epub,'application/epub+zip'));
  await translated(1,'湖面之上，星星宛如明灯。');
  await find('#chapters button').nth(1).click();
  await translated(1,'日出时');
  assert.equal(count(),4,'Reopening a translated EPUB sent extra requests');
  await returnHome();
  console.log('PASS EPUB order, consent, whole book, revision, export and reopen');

  const srt='1\r\n00:00:00,500 --> 00:00:02,000\r\nAre you ready?\r\n\r\n2\r\n00:00:03,100 --> 00:00:05,850\r\nWe are almost there.\r\n';
  await open(asFile('walk.srt',srt,'application/x-subrip'));
  await translatePage();
  await translated(0,'你准备好了吗');
  await translated(1,'就快到了');
  await revise(1,'我们马上就到了。');
  await shot('subtitles');
  const subtitles=(await exportFile('bilingual','srt')).toString().replace(/\r\n/g,'\n');
  assert.match(subtitles,/00:00:00,500 --> 00:00:02,000\nAre you ready\?\n你准备好了吗？/);
  assert.match(subtitles,/00:00:03,100 --> 00:00:05,850\nWe are almost there\.\n我们马上就到了。/);
  assert.equal(count(),6);
  await returnHome();
  console.log('PASS SRT translation, edit, download and exact timing preservation');

  await open(asFile('field.txt','A field note about birds.\n\nThe little bird returns in spring.'));
  await row(0).hover();
  await row(0).locator('.translateOne').click();
  await translated(0,'鸟类的野外笔记');
  assert.equal(count(),7,'Single-paragraph action sent more than one paragraph');
  await translatePage();
  await translated(1,'春天归来');
  await revise(0,'手记 <img src=x> & 翻译');
  await shot('text');
  const html=(await exportFile('html','html')).toString();
  const dom=new JSDOM(html);
  const body=dom.window.document.body;
  assert.match(body.textContent,/A field note about birds\./);
  assert.match(body.textContent,/手记 <img src=x> & 翻译/);
  assert.equal(body.querySelector('img[src="x"]'),null);
  assert.match(body.textContent,/春天归来/);
  dom.window.close();
  await returnHome();
  assert.equal(count(),8);
  console.log('PASS TXT single paragraph, remaining text, revision, safe HTML readback');

  const fixture=await context.newPage();
  const image=await fixture.evaluate(()=>{
    const c=document.createElement('canvas');
    c.width=1200; c.height=740;
    const g=c.getContext('2d');
    g.fillStyle='#decfa7'; g.fillRect(0,0,c.width,c.height);
    g.font='bold 44px Arial'; g.textAlign='center'; g.lineWidth=4;
    for (const [x,y,label] of [[330,206,'HELLO WORLD'],[835,522,'OPEN THE DOOR']]) {
      g.fillStyle='#fff'; g.beginPath(); g.ellipse(x,y,262,120,0,0,Math.PI*2); g.fill(); g.stroke();
      g.fillStyle='#000'; g.fillText(label,x,y+12);
    }
    return c.toDataURL('image/png');
  });
  await fixture.setContent('<style>body{padding:48px;font:20px Georgia}img{width:100%;display:block;break-before:page}</style>'+
    '<h1>Reading by the sea</h1><p>Every wave brings a new story.</p><img src="'+image+'">');
  await fixture.locator('img').evaluate(e=>e.decode());
  const pdf=await fixture.pdf({format:'A4',printBackground:true});
  await fixture.close();
  await reader.bringToFront();
  await open(asFile('Coast.pdf',pdf,'application/pdf'));
  assert.equal(await find('#chapters button').count(),2);
  await revise(0,'在海边读书');
  await click('#all');
  await find('#askDialog').waitFor();
  await sw.evaluate(async()=>{
    const {openai}=await chrome.storage.sync.get('openai');
    await chrome.storage.sync.set({openai:{...openai,model:'reader-fixture-2'}});
  });
  await find('#askDialog').waitFor({state:'hidden'});
  await click('#adoptModel');
  assert.match(await find('#askText').textContent(),/reader-fixture-2/);
  await reader.keyboard.press('Escape');
  await translated(0,'在海边读书');
  assert.equal(count(),8,'A stale confirmation redirected the document');
  await sw.evaluate(async()=>{
    const {openai}=await chrome.storage.sync.get('openai');
    await chrome.storage.sync.set({openai:{...openai,model:'reader-fixture'}});
  });
  await find('#adoptModel').waitFor({state:'hidden'});
  console.log('PASS changed model cancels old confirmation, no silent redirection or lost edits');
  await click('#scanBook');
  await click('#confirm');
  await find('#stop').waitFor({state:'hidden',timeout:25000});
  assert.equal(count(),8,'OCR sent text to the model');
  await translated(0,'在海边读书');
  await find('#chapters button').nth(1).click();
  await row(0).locator('.original').filter({hasText:'HELLO WORLD'}).waitFor();
  await click('#all');
  await click('#confirm');
  await translated(0,'你好，世界');
  await translated(1,'请开门');
  assert.ok(!calls.flat().includes('Reading by the sea'),'Overwrote an edit');
  await find('#chapters button').first().click();
  await translated(1,'每一朵浪花');
  await shot('pdf');
  const out=await exportFile('pdf','pdf');
  assert.equal(out.subarray(0,5).toString(),'%PDF-');
  await returnHome();
  console.log('PASS PDF page navigation, batch local scan, preserved edits and exported PDF');
  const before=count();
  const png=Buffer.from(image.split(',')[1],'base64');
  await find('#file').setInputFiles(asFile('Dialogue.png',png,'image/png'));
  await click('#ocr');
  await row(1).locator('.original').filter({hasText:'OPEN THE DOOR'}).waitFor({timeout:25000});
  assert.equal(count(),before,'Photo sent automatically');
  await translatePage();
  await translated(0,'你好，世界');
  await translated(1,'请开门');
  await click('#imageMode');
  await click('#imageMode');
  await revise(1,'请把门打开！');
  await reader.mouse.move(20,40);
  await shot('picture');
  const translatedPng=await exportFile('png','png');
  assert.equal(translatedPng.readUInt32BE(0),0x89504e47);
  assert.equal(translatedPng.readUInt32BE(16),1200);
  assert.equal(translatedPng.readUInt32BE(20),740);
  assert.notDeepEqual(translatedPng,png);
  await returnHome();
  console.log('PASS picture recognition, preview, edit and PNG download');
  if (process.env.IMT_READER_SAMPLES) {
    const dest=path.resolve(process.env.IMT_READER_SAMPLES);
    await mkdir(dest);
    for (const [name,bytes] of [['Coast.pdf',pdf],['Dialogue.png',png]]) {
      const file=path.join(dest,name);
      await writeFile(file,bytes,{flag:'wx'});
      assert.deepEqual(await readFile(file),bytes);
    }
    console.log('Verified original PDF and dialogue fixtures:',dest);
  }
  // Go through the actual file picker, service worker and player together at 3x.
  const captions=['Look up.','There.','A star.','I see it.','It moves.','So fast!','A comet?','Maybe.','It is gone.','Good night.'];
  const cn=['抬头看。','那里。','一颗星。','看到了。','它在动。','真快！','彗星吗？','可能吧。','看不见了。','晚安。'];
  captions.forEach((s,i)=>dictionary.set(s,cn[i]));
  const stamp=n=>'00:00:0'+Math.floor(n/1000)+','+String(n%1000).padStart(3,'0');
  const text=captions.map((s,i)=>[i+1,stamp(i*360)+' --> '+stamp((i+1)*360),s].join('\n')).join('\n\n');
  await open(asFile('Night.srt',text,'application/x-subrip'));
  await translatePage();
  await translated(9,'晚安');
  const afterTranslation=count();
  const video=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=duration=4:size=640x360:rate=30',
    '-pix_fmt','yuv420p','-c:v','libx264','-g','15','-preset','ultrafast','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true});
  await find('[data-p="file"]').setInputFiles(asFile('Night.mp4',video,'video/mp4'));
  await find('.lp-translated').filter({hasText:cn[0]}).waitFor();
  await find('[data-p="rate"]').selectOption('3');
  await reader.evaluate(()=>{
    const v=document.querySelector('video');
    window.report={seen:[],pauses:0,firstMs:Math.round(v.currentTime*1000),rate:v.playbackRate};
    const loop=()=>{
      const caption=document.querySelector('.lp-translated');
      if (caption && caption.getBoundingClientRect().height>0 && report.seen.at(-1)!==caption.textContent)
        report.seen.push(caption.textContent);
      if (!v.ended) requestAnimationFrame(loop);
    };
    v.addEventListener('pause',()=>{if(!v.ended) report.pauses++;});
    v.addEventListener('play',loop,{once:true});
  });
  await shot('video');
  await click('[data-p="play"]');
  await reader.waitForFunction(()=>document.querySelector('video').ended);
  const report=await reader.evaluate(()=>window.report);
  console.log('Actual reader 3x',JSON.stringify(report));
  assert.deepEqual(report,{seen:cn,pauses:0,firstMs:0,rate:3});
  assert.equal(count(),afterTranslation,'Playback sent more text');
  await returnHome();
  const from=i=>'00:0'+Math.floor(i/60)+':'+String(i%60).padStart(2,'0')+',000';
  const repeat=Array.from({length:81},(_,i)=>[i+1,from(i)+' --> '+from(i+1),
    [0,2,80].includes(i)?'It is moving.':'Look at the star '+i+'.'].join('\n')).join('\n\n');
  await open(asFile('Repeat.srt',repeat,'application/x-subrip'));
  await revise(2,'它很感人。');
  await row(0).hover();
  await row(0).locator('.edit').click();
  assert.match(await find('#contextAfter').innerText(),/Look at the star 1/);
  assert.match(await find('#matchInfo').innerText(),/另外 1 处/);
  assert.equal(await find('#applyMatch').isChecked(),false);
  await find('#targetText').fill('它在移动。');
  await find('#applyMatch').check();
  await shot('proofread');
  await click('#editForm button.primary');
  await translated(0,'它在移动。');
  await translated(2,'它很感人。');
  await find('#chapters button').nth(1).click();
  await translated(0,'它在移动。');
  const saved=(await exportFile('bilingual','srt')).toString();
  assert.equal(saved.split('它在移动。').length,3);
  assert.equal(saved.split('它很感人。').length,2);
  assert.equal(count(),afterTranslation,'Review should stay local');
  console.log('PASS cross-section subtitle corrections with context, exact matches and alternate translations preserved');
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS local-only receipt',JSON.stringify({requests:calls.length,segments:count(),external:unexpected.length}));
} catch (error) {
  console.error('Reader test diagnostics',{calls,unexpected,errors});
  if (reader && !reader.isClosed()) {
    console.error((await reader.locator('body').innerText({timeout:2000}).catch(()=>'' )).slice(0,900));
  }
  throw error;
} finally {
  await context?.close();
  server.closeAllConnections();
  server.close();
}
