import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  const end = Date.now() + 6000;
  while (!check()) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + check);
    await delay(8);
  }
}

async function fixture(html, { baseline = false, respond } = {}) {
  const { window: w } = new JSDOM('<body>' + html + '</body>', {
    url: 'https://example.test/article', runScripts: 'outside-only', pretendToBeVisual: true
  });
  let receive, changed;
  const requests = [];
  const settings = { provider: 'bing', targetLang: 'zh-CN', excludeSelectors: '.private' };
  w.chrome = {
    storage: {
      sync: { get: async () => settings },
      onChanged: { addListener(fn) { changed = fn; } }
    },
    runtime: {
      onMessage: { addListener(fn) { receive = fn; } },
      sendMessage(msg, cb) {
        if (msg.type === 'imt:cache-lookup') return cb({ ok: true, results: msg.texts.map(() => '') });
        requests.push(...msg.texts);
        const ok = () => cb({ ok: true, results: msg.texts.map(text => msg.target + ' 译 ' + text) });
        if (respond) respond(msg, cb, ok);
        else ok();
      }
    }
  };
  for (const name of ['shared/defaults', 'content/core', 'content/page']) {
    const file = 'src/' + name + '.js';
    w.eval(baseline ? execFileSync('git', ['show', 'c941cedde3cd092ce25ab1829a6eb171b8ec20ef:' + file], { encoding: 'utf8' })
      : await readFile(file, 'utf8'));
  }
  await delay(0);
  function call(type, args = {}) {
    let result;
    receive({ type, ...args }, {}, response => { result = response; });
    return result;
  }
  return {
    w, d: w.document, requests, call, toggle: on => call('imt:set-page', { on }),
    progress: () => call('imt:get-state').pageProgress,
    change: (key, value) => changed({ [key]: { newValue: value } }, 'sync')
  };
}

async function compareReading(baseline) {
  const paragraphs = Array.from({ length: 360 }, (_, i) => '<p id="p' + i + '">Passage ' + i + '.</p>');
  const waiting=[];
  const slots=baseline?1:3;
  const f = await fixture(paragraphs.join(''), {
    baseline,
    respond(msg, cb, ok) {
      if (waiting.length<slots) waiting.push(ok);
      else ok();
    }
  });
  const { w, d, toggle, requests } = f;
  let viewport = 0;
  let reads = 0;
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    reads++;
    const top = Number(this.id.slice(1)) === viewport ? 0 : 1000;
    return { top, bottom: top + 100, left: 0, right: 100 };
  };
  d.elementFromPoint = () => d.getElementById('p' + viewport);
  try {
    toggle(true);
    await until(() => waiting.length>0);
    const firstReads = reads;
    await until(() => waiting.length===slots);
    viewport = 359;
    d.dispatchEvent(new w.Event('scroll'));
    waiting.forEach(ok=>ok());
    await until(() => d.querySelectorAll('p .imt-trans').length === 360);
    const nextPosition = requests.indexOf('Passage 359.') + 1;
    if (!baseline) {
      assert.equal(firstReads, 1);
      assert.equal(nextPosition, slots+1);
    }
    console.log(JSON.stringify({ baseline, firstReads, nextPosition }));
  } finally { w.close(); }
}

async function dynamic() {
  const f = await fixture(`
    <p id="live">The <b>old</b> line.</p><p id="long">${'Long article. '.repeat(400)}</p>
    <p><span>Visible <b translate="no">never publish</b></span></p>
    <div hidden><span id="hidden">never publish</span></div>
    <div class="private">never publish</div>
    <p><span>Public <i style="display:none">never publish</i></span></p>
    <div contenteditable>never publish</div>
    <pre><span id="code">never publish</span></pre>
    <div data-imt="site"><span class="imt-trans">site content</span></div>
  `);
  const { d, requests, toggle, progress, w } = f;
  const live = d.getElementById('live');
  const text = () => live.querySelector('.imt-trans')?.textContent;
  try {
    toggle(true);
    await until(() => text() && !progress().busy);
    assert.equal(text(), 'zh-CN 译 The old line.');
    assert.ok(d.querySelector('#long .imt-trans')?.textContent.length > 5000);
    live.querySelector('b').firstChild.data = 'new';
    d.getElementById('hidden').textContent = 'never publish again';
    d.getElementById('code').textContent = 'never publish again';
    await until(() => text() === 'zh-CN 译 The new line.');
    live.textContent = 'Replaced the whole paragraph.';
    await until(() => text() === 'zh-CN 译 Replaced the whole paragraph.');
    live.append(' More content.');
    await until(() => text() === 'zh-CN 译 Replaced the whole paragraph. More content.');
    assert.equal(live.querySelectorAll('.imt-trans').length, 1);
    assert.equal(requests.some(s => s.includes('never publish')), false);
    live.setAttribute('contenteditable', 'true');
    live.textContent = 'never publish private edits';
    await delay(120);
    assert.equal(requests.some(s => s.includes('never publish')), false);
    live.textContent = 'Replaced the whole paragraph. More content.';
    live.removeAttribute('contenteditable');
    await until(() => text()?.startsWith('zh-CN '));
    f.change('targetLang', 'ja');
    await until(() => text()?.startsWith('ja '));
    toggle(false);
    assert.equal(live.textContent, 'Replaced the whole paragraph. More content.');
    assert.equal(d.querySelector('[data-imt="site"] .imt-trans')?.textContent, 'site content');
    assert.equal(d.documentElement.style.getPropertyValue('--imt-scale'), '');
    assert.equal(progress().pending, 0);
    console.log('PASS live changes, long paragraphs, exclusions, language and restoration');
  } finally { w.close(); }
}

async function retry() {
  let fail = true;
  const f = await fixture('<p>Failed first.</p><p>Already done.</p>'.repeat(100), {
    respond(msg, cb, ok) {
      if (fail && msg.texts.includes('Failed first.')) cb({ ok: false, error: 'Offline' });
      else ok();
    }
  });
  try {
    f.toggle(true);
    await until(() => f.progress().failed && !f.progress().busy);
    assert.equal(f.progress().done, 100);
    assert.equal(f.progress().failed, 100);
    assert.deepEqual(f.requests, ['Failed first.', 'Already done.']);
    fail = false;
    assert.equal(f.call('imt:retry-page').retried, 100);
    await until(() => f.progress().done === 200);
    assert.equal(f.progress().failed, 0);
    assert.equal(f.progress().pending, 0);
    assert.deepEqual(f.requests.slice(2), ['Failed first.']);
    console.log('PASS repeated texts and targeted retry');
  } finally { f.w.close(); }
}

async function retryProbe() {
  let recovered = false;
  const messages = [];
  const f = await fixture(Array.from({ length: 25 }, (_, i) => '<p>Paragraph ' + i + '.</p>').join(''), {
    respond(msg, cb, ok) {
      messages.push(msg);
      if (recovered) ok();
      else cb({ ok: false, error: 'Offline' });
    }
  });
  try {
    f.toggle(true);
    await until(() => f.progress().failed === 25 && !f.progress().busy);
    assert.equal(messages.some(m => m.manualRetry), false);
    for (const online of [false, true]) {
      recovered = online;
      messages.length = 0;
      assert.equal(f.call('imt:retry-page').retried, 25);
      await until(() => !f.progress().busy);
      assert.equal(messages.filter(m => m.manualRetry).length, 1);
      assert.equal(messages[0].manualRetry, true);
      assert.equal(messages[0].texts.length, 1);
      assert.equal(f.progress().done, online ? 25 : 0);
    }
    console.log('PASS one single-text probe per manual retry');
  } finally { f.w.close(); }
}

async function rollingBing(){
  const jobs=[];
  const f=await fixture('<p>Slow paragraph first.</p><p>Quick second.</p><p>Quick third.</p><p>New slot.</p>',{
    respond(msg,cb,ok){jobs.push(ok);}
  });
  try{
    f.toggle(true);
    await until(()=>jobs.length===3);
    assert.equal(f.requests.length,3);
    jobs[1]();
    await until(()=>jobs.length===4);
    assert.equal(f.progress().done,1);
    const rail=f.d.getElementById('imt-ui-host').shadowRoot.querySelector('[role=progressbar]');
    assert.equal(rail.getAttribute('aria-valuenow'),'25');
    jobs[2]();jobs[3]();
    await until(()=>f.progress().done===3);
    assert.equal(f.d.querySelector('p .imt-trans').parentElement.textContent.includes('Slow paragraph'),false);
    jobs[0]();
    await until(()=>f.progress().done===4 && !f.progress().busy);
    assert.equal(f.requests.length,4);
    console.log('PASS Bing renders out of order and refills the first free slot, progress 1/4');
  }finally{f.w.close();}
}
await rollingBing();
if (process.argv.includes('--compare')) await compareReading(true);
await compareReading(false);
await dynamic();
await retry();
await retryProbe();

async function checkSharedScripts() {
  const f = await fixture('<p lang="zh-Hans">今天读书的计划</p><p lang="zh-Hant">閱讀體驗</p><p lang="ja">国際関係</p>');
  try {
    f.toggle(true);
    await until(() => f.requests.length >= 2);
    assert.deepEqual(f.requests.sort(), ['閱讀體驗','国際関係'].sort());
    f.requests.length = 0;
    f.change('targetLang','ja');
    await until(() => f.requests.length >= 2);
    assert.deepEqual(f.requests.sort(), ['今天读书的计划','閱讀體驗'].sort());
    f.requests.length = 0;
    f.change('targetLang','zh-TW');
    await until(() => f.requests.length >= 2);
    assert.deepEqual(f.requests.sort(), ['今天读书的计划','国際関係'].sort());
    console.log('PASS language tags distinguish Han-only Japanese, Simplified and Traditional Chinese');
  } finally { f.w.close(); }
}
await checkSharedScripts();
