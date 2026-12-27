// Optional browser integration regression. Run from the repository root with
// playwright-core available and IMT_BROWSER set to Chrome for Testing or Chrome.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';

const {chromium} = createRequire(import.meta.url)('playwright-core');
const root = path.resolve(process.env.IMT_EXT_ROOT || '.');

// Generate an ASCII-only fixture in memory. The Type0 font exercises the local
// Adobe GB1 character maps. No PDF authoring dependency or remote fixture needed.
function samplePdf() {
  const hex = s => Buffer.from(s,'utf16le').swap16().toString('hex');
  const stream = s => '<< /Length ' + s.length + ' >>\nstream\n' + s + '\nendstream';
  const page = (content, rotation = 0) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 620 820] /Rotate ' +
    rotation + ' /Resources << /Font << /F 3 0 R /ZH 4 0 R >> >> /Contents ' + content + ' 0 R >>';
  const lines = ['BT /F 24 Tf 36 770 Td (A wide headline bridging both columns) Tj ET'];
  for (let i=0; i<4; i++) {
    lines.push('BT /F 12 Tf 36 ' + (730 - i*16) + ' Td (Left column line ' + i + ') Tj ET');
    lines.push('BT /F 12 Tf 332 ' + (730 - i*16) + ' Td (Right column line ' + i + ') Tj ET');
  }
  lines.push('BT /F 10 Tf 36 25 Td (1) Tj ET');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 15 0 R >>',
    '<< /Type /Pages /Count 4 /Kids [7 0 R 9 0 R 11 0 R 13 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /Heiti /Encoding /UniGB-UTF16-H /DescendantFonts [5 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Heiti /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 5 >> /FontDescriptor 6 0 R >>',
    '<< /Type /FontDescriptor /FontName /Heiti /FontBBox [-200 -200 1200 1200] /Flags 4 /ItalicAngle 0 /Ascent 1000 /Descent -200 /StemV 80 >>',
    page(8), stream(lines.join('\n')),
    page(10), stream('BT /ZH 18 Tf 45 745 Td <' + hex('小辰翻译，阅读中文。') + '> Tj 0 -25 Td <' + hex('第二行没有多余空格。') + '> Tj ET'),
    page(12), stream('q 220 0 0 250 70 400 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /ASCIIHexDecode ID 2069AC> EI Q'),
    page(14,90), stream('BT /F 16 Tf 40 740 Td (A rotated page of text.) Tj ET'),
    '<< /Type /Outlines /Count 4 /First 16 0 R /Last 19 0 R >>',
    '<< /Title (Methods) /Parent 15 0 R /Dest [7 0 R /Fit] /Next 17 0 R >>',
    '<< /Title (Do not overwrite) /Parent 15 0 R /Dest [7 0 R /Fit] /Next 18 0 R >>',
    '<< /Title (External link) /Parent 15 0 R /A << /S /URI /URI (https://example.invalid/ignored) >> /Next 19 0 R >>',
    '<< /Title (Rotated) /Parent 15 0 R /Dest [13 0 R /Fit] >>'
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = [];
  objects.forEach((obj,i) => {
    offsets.push(String(pdf.length).padStart(10,'0') + ' 00000 n \n');
    pdf += (i+1) + ' 0 obj\n' + obj + '\nendobj\n';
  });
  const offset = pdf.length, count = offsets.length + 1;
  return pdf + 'xref\n0 ' + count + '\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Root 1 0 R /Size ' + count + ' >>\nstartxref\n' + offset + '\n%%EOF\n';
}

const ctx = await chromium.launchPersistentContext('',{
  executablePath:process.env.IMT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless:true, ignoreDefaultArgs:['--disable-extensions'],
  args:['--enable-unsafe-extension-debugging','--disable-sync','--no-first-run','--disable-background-networking']
});
try {
  const cdp = await ctx.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:root});
  const base = 'chrome-extension://' + id + '/src/';
  const remote = [], errors = [];
  ctx.on('request',r => { if (/^https?:/.test(r.url())) remote.push(r.url()); });
  const tab = await ctx.newPage();
  tab.on('pageerror',err => errors.push(err.message));
  await tab.goto(base + 'options.html');
  const result = await tab.evaluate(async ({base,fixture}) => {
    const {openPdf} = await import(base + 'reader/pdf.js');
    const file = raw => new File([raw],'Sample.pdf',{type:'application/pdf'});
    const bad = [];
    for (const raw of ['', 'Wrong format', '%PDF-1.7\nbroken\n%%EOF']) {
      try { const doc = await openPdf(file(raw)); await doc.dispose(); }
      catch (err) { bad.push(err.message); }
    }
    const doc = await openPdf(file(fixture));
    const [first, second, image, rotated] = doc.sections;
    const en = await first.load({preview:false});
    const zh = await second.load();
    const scan = await image.load({scale:1});
    const rgb = [...scan.preview.getContext('2d').getImageData(100,260,1,1).data];
    const turn = await rotated.load({scale:1});
    const rendered = await first.load({scale:1});
    rendered.preview.width = 0;
    const restored = await first.load({scale:2});
    const ink = zh.preview.getContext('2d').getImageData(80,100,500,140).data;
    const inkPixels = ink.filter((value,i) => i%4===0 && value<160).length;
    await doc.dispose();
    await doc.dispose();
    let closed = false;
    try {await first.load();} catch {closed=true;}
    return {title:doc.title, pages:doc.sections.length, labels:doc.sections.map(s=>s.label),
      textOnly:!en.preview, en:en.segments, zh:zh.segments, inkPixels, scan:scan.segments, rgb,
      rotated:turn.segments, dimensions:[turn.preview.width,turn.preview.height],
      redrawnWidth:restored.preview.width, closed, bad};
  }, {base,fixture:samplePdf()});
  assert.equal(result.title,'Sample');
  assert.equal(result.pages,4);
  assert.deepEqual(result.labels,['第 1 页 · Methods','第 2 页','第 3 页','第 4 页 · Rotated']);
  assert.ok(result.textOnly && result.closed);
  assert.equal(result.redrawnWidth,1240);
  assert.equal(result.bad.length,3);
  assert.deepEqual(result.en.map(s=>s.text),[
    'A wide headline bridging both columns',
    'Left column line 0 Left column line 1 Left column line 2 Left column line 3',
    'Right column line 0 Right column line 1 Right column line 2 Right column line 3'
  ]);
  assert.equal(result.zh.length,1);
  assert.equal(result.zh[0].text,'小辰翻译，阅读中文。第二行没有多余空格。');
  assert.ok(result.inkPixels > 500);
  assert.deepEqual(result.scan,[]);
  assert.ok(result.rgb[2] > result.rgb[0]);
  assert.deepEqual(result.dimensions,[820,620]);
  assert.equal(result.rotated[0].text,'A rotated page of text.');
  assert.ok(result.rotated[0].box.h > result.rotated[0].box.w);
  for (const {box} of [...result.en,...result.zh,...result.rotated]) {
    assert.ok(box.x >= 0 && box.w > 0 && box.y >= 0 && box.h > 0 && box.x+box.w <= 1 && box.y+box.h <= 1);
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(remote,[]);
  console.log('PASS packaged PDF — local bookmarks, English columns, local Chinese glyphs, image-only page, rotation, fresh canvas, invalid input, dispose, no remote requests');
} finally { await ctx.close(); }
