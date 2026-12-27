// Run from the project root. Optionally supply a synthetic multipage sample as argv[2].
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';

const root = path.resolve(process.env.IMT_EXT_ROOT || '.');
const ctx = await chromium.launchPersistentContext('', {
  executablePath:process.env.IMT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless:true, ignoreDefaultArgs:['--disable-extensions'],
  args:['--enable-unsafe-extension-debugging','--no-first-run','--disable-sync','--disable-background-networking']
});
try {
  const cdp = await ctx.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path:root});
  const base = 'chrome-extension://' + id + '/src/';
  const remote = [];
  await ctx.route(/^https?:/, route => { remote.push(route.request().method()); route.abort(); });
  const tab = await ctx.newPage();
  const errors = [];
  tab.on('pageerror', error => errors.push(error.message));
  const fixture = process.argv[2] ? fs.readFileSync(process.argv[2]) : await (async () => {
    await tab.setContent('<h1>A short introduction</h1><p>Some text for the partial translation check.</p>' +
      '<div style="break-before:page">An untranslated page.</div>' +
      '<div style="break-before:page;background:#28639e;width:260px;height:180px"></div>');
    return tab.pdf({format:'A4',printBackground:true});
  })();
  await tab.goto(base + 'options.html');
  const result = await tab.evaluate(async ({base, bytes}) => {
    const {openPdf} = await import(base + 'reader/pdf.js');
    const {exportPdf} = await import(base + 'reader/pdf-export.js');
    const assert = (pass, message) => { if (!pass) throw Error(message); };
    const doc = await openPdf(new File([new Uint8Array(bytes)], '对照阅读 · Intro.pdf'));
    const first = await doc.sections[0].load();
    const oldSize = first.preview.width;
    const total = doc.sections.length;
    const data = [first];
    first.segments[0].translation = '这是人工校正的译文。';
    const progress = [], seen = [];
    const nativeText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, x, y, limit) {
      if (this.canvas.width === 1190 && (x === 60 || x === 156 || x === 1122)) {
        seen.push(text);
        assert(y > 0 && y < this.canvas.height, 'Text clipped at page boundary');
        if (this.font.startsWith('24px')) {
          assert(this.measureText(text).width <= limit + 0.1, 'Text exceeds column width');
          assert(!/^[。！？】》、，]/.test(text), 'Hanging closing punctuation ' + text);
        }
      }
      return nativeText.call(this, text, x, y, limit);
    };
    const blob = await exportPdf(doc, data, {lang:'zh-CN',onProgress:(done, count) => progress.push([done,count])});
    assert(blob.type === 'application/pdf' && blob.size > 10000, 'Expected a real PDF');
    assert(first.preview.width === oldSize && first.preview.height > 0, 'Reader preview was modified');
    assert(seen.includes('这是人工校正的译文。') && seen.includes('原文'), 'Manual corrections or untranslated text missing');
    assert(progress.length === total && progress.every(([n,t], i) => n === i + 1 && t === total), 'Incorrect progress');
    const raw = new TextDecoder('latin1').decode(await blob.arrayBuffer());
    const start = Number(raw.match(/startxref\n(\d+)\n%%EOF/)[1]);
    const xref = raw.slice(start).split('\n');
    assert(xref[0] === 'xref', 'Invalid xref');
    for (let n = 1; n < Number(xref[1].split(' ')[1]); n++) {
      const offset = Number(xref[n+2].slice(0,10));
      assert(raw.startsWith(n + ' 0 obj\n', offset), 'Bad object index ' + n);
    }
    const check = await openPdf(new File([blob], 'checked.pdf'));
    assert(check.sections.length === total, 'Unexpected spread count');
    document.body.replaceChildren();
    const show = async section => {
      const {preview, segments} = await section.load({scale:0.58});
      assert(!segments.length, 'Unexpected native text layer');
      preview.style.width = '48%';
      preview.style.verticalAlign = 'top';
      document.body.appendChild(preview);
      return preview;
    };
    const cover = await show(check.sections[0]);
    const scan = await show(check.sections[2]);
    assert(cover.width > cover.height && scan.width < scan.height, 'Scan should not have a duplicate panel');
    const pixels = scan.getContext('2d').getImageData(0,0,scan.width,scan.height).data;
    assert(pixels.some((value,i) => i%4===0 && pixels[i+2]-value>45), 'Scan lost its blue figure');
    await check.dispose();
    await doc.dispose();

    const canvases = [];
    const synthetic = {title:'长文续页测试', sections:[{async load() {
      const preview = document.createElement('canvas');
      preview.width = 600;
      preview.height = 1200;
      const ctx = preview.getContext('2d');
      ctx.fillStyle = '#172236';
      ctx.fillRect(0, 0, 600, 1200);
      ctx.fillStyle = 'white';
      ctx.font = '28px Arial';
      ctx.fillText('Dark page', 40, 80);
      canvases.push(preview);
      return {preview, segments:[{text:'A'}, {text:'B'}]};
    }}]};
    seen.length = 0;
    await exportPdf(synthetic, [{segments:[]}]);
    assert(seen.length === 0, 'Removed OCR rows were reintroduced into the output');
    await exportPdf(synthetic, [{segments:[{translation:'手动保留一段。'}]}]);
    assert(seen.includes('手动保留一段。') && !seen.includes('B'), 'Source paragraph reappeared after OCR replacement');
    const paragraph = '这里是测试长段落的正文，包含多种标点、术语和数字。读者应在换页后继续阅读，不应有内容被截断。'.repeat(100);
    const mixed = 'A text with ' + 'x'.repeat(300) + ' and a final word. 🐦';
    seen.length = 0;
    const more = await exportPdf(synthetic, [{segments:[{translation:paragraph},{translation:mixed}]}]);
    const morePages = await openPdf(new File([more], 'long.pdf'));
    const count = morePages.sections.length;
    assert(count >= 3, 'Expected continuation pages');
    assert(seen.join('').includes(paragraph.slice(-200)), 'Text missing near end');
    assert(seen.includes('🐦') || seen.some(t => t.endsWith('🐦')), 'Final emoji lost');
    await show(morePages.sections.at(-1));
    await morePages.dispose();
    const controller = new AbortController();
    const stopped = [];
    try {
      await exportPdf({...synthetic,sections:synthetic.sections.concat(synthetic.sections)}, [], {
        signal:controller.signal, onProgress:done => {stopped.push(done);controller.abort();}
      });
      throw Error('Expected cancellation');
    } catch (error) { assert(error.name === 'AbortError' && stopped.join() === '1', 'Cancellation failed'); }
    try { await exportPdf({sections:Array(601)}, []); throw Error('Expected size limit'); }
    catch (error) { assert(error.message.includes('过大'), 'Missing size cap'); }
    assert(canvases.every(c => !c.width && !c.height), 'Source raster retained');
    CanvasRenderingContext2D.prototype.fillText = nativeText;
    return {sourcePages:total,bytes:blob.size,longTextPages:count,progress};
  }, {base, bytes:[...fixture]});
  assert.deepEqual(errors, []);
  assert.deepEqual(remote, []);
  console.log('PASS PDF export: xref, reimport, manual text, untouched preview, scan, long text, cancel, no network', result);
  if (process.env.IMT_PDF_INSPECT) console.log((await tab.screenshot({fullPage:true})).toString('base64'));
} finally { await ctx.close(); }
