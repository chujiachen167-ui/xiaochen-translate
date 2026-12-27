// Fresh Chrome profile and loopback fixtures. No real credentials or live APIs.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,rm} from 'node:fs/promises';
const pw = createRequire(import.meta.url)(process.env.IMT_PLAYWRIGHT_ROOT || 'playwright-core');
const root = path.resolve(process.argv[2] || process.env.IMT_EXT_ROOT || '.');
const calls = [];
const server = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Headers','*');
  if (req.method === 'OPTIONS') return res.end();
  if (req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const {messages} = JSON.parse(body);
    const texts = JSON.parse(messages[1].content);
    calls.push(texts);
    const drafts = {'打开窗户':'Open the window','合上书':'Close the book'};
    const t = texts.map(text => drafts[text] || '多看一眼，便会发现更多。');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({t})}}]}));
    return;
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><html lang=en><title>A blank page</title>
    <style>body{width:680px;margin:90px auto;font:20px/1.6 Georgia} textarea,input{font:17px sans-serif;display:block;margin:10px 0;width:440px;padding:10px}</style>
    <h1>Practice makes perfect</h1>
    <p>Take a second look, and you will see more.</p>
    <p id="private">Should not translate <span contenteditable>an editable draft</span></p>
    <form><textarea rows="3">记得 打开窗户 啊</textarea><input id="plain" value="合上书"></form>
    <input id="pin" value="not for translation"><form><input autocomplete="one-time-code" value="do not send"></form>
    <script>window.counts={input:0,submit:0};
    document.oninput=()=>counts.input++;
    document.onsubmit=e=>{e.preventDefault();counts.submit++}</script>`);
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(path.join(process.env.IMT_PROFILE_ROOT || os.tmpdir(),'imt-quick-'));
let ctx;
try {
  ctx = await pw.chromium.launchPersistentContext(profile, {
    executablePath:process.env.IMT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true, ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--disable-sync','--disable-background-networking']
  });
  const errors = [];
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  const connection = await ctx.browser().newBrowserCDPSession();
  const {id} = await connection.send('Extensions.loadUnpacked', {path:root});
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  await worker.evaluate(async base => {
    await chrome.storage.sync.set({provider:'openai', openai:{baseUrl:base+'/v1',model:'test'}, autoTranslateAll:false});
  }, base);
  const options = await ctx.newPage();
  await options.goto('chrome-extension://' + id + '/src/options.html');
  await options.waitForSelector('.provider.on');
  for (const key of ['hoverTranslate','inputTranslate']) {
    assert.equal(await options.isChecked('#'+key),false);
    await options.check('#'+key);
  }
  await options.waitForFunction(async () => {
    const s = await chrome.storage.sync.get(null);
    return !!s.inputTranslate && !!s.hoverTranslate;
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await page.goto(base+'/write');
  await page.waitForTimeout(300);
  // The public webpage cannot inspect the closed shadow. The test asks the browser for geometry.
  async function lookup(id) {
    const {root} = await cdp.send('DOM.getDocument',{depth:-1,pierce:true});
    const nodes = [root];
    for (const node of nodes) {
      const attr = node.attributes || [];
      if (attr[attr.indexOf('id')+1] === id && attr.includes('id')) return node;
      nodes.push(...(node.children||[]), ...(node.shadowRoots||[]));
    }
    return null;
  }
  async function click(id) {
    const node = await lookup(id);
    assert.ok(node,'button missing '+id);
    const {model:{content:b}} = await cdp.send('DOM.getBoxModel',{nodeId:node.nodeId});
    await page.mouse.click((b[0]+b[4])/2,(b[1]+b[5])/2);
  }
  const text = async id => (await lookup(id))?.children?.[0]?.nodeValue;
  async function translated(expected) {
    const until = Date.now()+12000;
    while ((await text('result')) !== expected && Date.now() < until) {
      if ((await text('notice'))?.includes('没有收到')) break;
      await page.waitForTimeout(80);
    }
    assert.equal(await text('result'), expected, await text('notice'));
  }
  const shot = async name => {
    if (!process.env.IMT_QUICK_SHOTS) return;
    await page.waitForTimeout(200); // Finish the entrance animation inside the closed shadow.
    await page.screenshot({path:path.join(process.env.IMT_QUICK_SHOTS,name+'.png')});
  };
  const hover = async (sel,ms) => {
    await page.hover(sel);
    await page.keyboard.down('Alt');
    await page.waitForTimeout(ms);
    await page.keyboard.up('Alt');
  };
  await hover('#private',600);
  await hover('p:first-of-type',120);
  await page.waitForTimeout(500);
  assert.equal(calls.length,0);
  await hover('p:first-of-type',950);
  await translated('多看一眼，便会发现更多。');
  assert.deepEqual(calls,[['Take a second look, and you will see more.']]);
  await shot('hover');
  await page.keyboard.press('Escape');
  const area = page.locator('textarea');
  await area.focus();
  await area.evaluate(n => n.setSelectionRange(3,7));
  await page.keyboard.press('Alt+j');
  assert.equal(await text('source'),'打开窗户');
  assert.equal(calls.length,1);
  await click('translate');
  await translated('Open the window');
  assert.equal(await area.inputValue(),'记得 打开窗户 啊');
  await shot('input');
  await click('apply');
  assert.equal(await area.inputValue(),'记得 Open the window 啊');
  await page.keyboard.press('Control+z');
  assert.equal(await area.inputValue(),'记得 打开窗户 啊');
  assert.deepEqual(await page.evaluate(()=>window.counts),{input:2,submit:0});
  await page.locator('#plain').focus();
  await page.keyboard.press('Alt+j');
  await click('translate');
  await translated('Close the book');
  await page.evaluate(() => document.querySelector('#plain').value='A different draft');
  await click('apply');
  assert.equal(await page.inputValue('#plain'),'A different draft');
  for (const selector of ['#pin','[autocomplete]']) {
    await page.locator(selector).focus();
    await page.keyboard.press('Alt+j');
    assert.equal(await lookup('source'),null);
  }
  assert.deepEqual(calls,[['Take a second look, and you will see more.'],['打开窗户'],['合上书']]);
  assert.deepEqual(errors,[]);
  console.log('PASS real extension settings, delayed hover, preview, scoped replace, Ctrl+Z, no submit, stale/sensitive input');
} finally {
  await ctx?.close();
  server.closeAllConnections(); server.close();
  const expected = path.resolve(process.env.IMT_PROFILE_ROOT || os.tmpdir());
  if (path.dirname(path.resolve(profile)) === expected && /^imt-quick-[a-z0-9]{6}$/i.test(path.basename(profile))) {
    await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  }
}
