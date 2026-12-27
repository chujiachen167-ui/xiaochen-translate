// node test/reader-epub.mjs [optional output folder for integration fixtures]
import {JSDOM} from 'jsdom';
import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {openEpub} from '../src/reader/epub.js';
import {readZip,writeZip} from '../src/reader/vendor/zip.js';

const {window}=new JSDOM('',{url:'https://example.test/'});
globalThis.DOMParser=window.DOMParser;
globalThis.XMLSerializer=window.XMLSerializer;
const MIME='application/epub+zip';
const cover=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
const xhtml = body => '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Reading test</title></head><body>'+body+'</body></html>';
function entries() {
  return new Map([
    ['mimetype',MIME],
    ['META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['OPS/book.opf','<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'+
      '<dc:title>山与海 · A Journey</dc:title><dc:identifier id="id">urn:uuid:3733b518-2494-4fc9-9050-4159bfa7cd11</dc:identifier><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest>'+
      '<item id="part2" href="text/two.xhtml" media-type="application/xhtml+xml"/><item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'+
      '<item id="part1" href="text/one%20A.xhtml" media-type="application/xhtml+xml" properties="scripted"/><item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>'+
      '</manifest><spine><itemref idref="part1"/><itemref idref="part2"/></spine></package>'],
    ['OPS/nav.xhtml',xhtml('<nav epub:type="toc"><ol><li><a href="text/one%20A.xhtml#start">海边</a><ol><li><a href="text/two.xhtml">星夜</a></li></ol></li></ol></nav>')],
    ['OPS/text/two.xhtml',xhtml('<h2>A starry night</h2><p>The sky is full of stars.</p><p>中文说明</p>')],
    ['OPS/text/one A.xhtml',xhtml('<section id="start"><h1>On the shore</h1><img src="../images/cover.png" alt="海边图"/>'+
      '<p>The <em>sea</em> is&nbsp;calm.</p><p hidden="hidden">private</p><p translate="no">no</p>'+
      '<ul><li>Outer text<ul><li>Nested entry</li></ul>Last line</li></ul>'+
      '<img src="https://example.invalid/not-for-fetch.png"/><a onclick="throw 1" href="javascript:alert(1)">Go</a>'+
      '<script>window.bad=true</script><iframe src="https://test.invalid/"/>'+
      '<p>Last line of the chapter.</p><style>body{background:url(https://example.invalid/track)}</style></section>')],
    ['OPS/images/cover.png',cover]
  ]);
}

const source=await writeZip(entries());
const book=await openEpub(source);
assert.equal(book.kind,'epub');
assert.equal(book.title,'山与海 · A Journey');
assert.deepEqual(book.sections.map(x=>x.label),['海边','星夜']);
const chapter=await book.sections[0].load();
assert.deepEqual(chapter.segments.map(s=>s.text),['On the shore','The sea is calm.','Outer text','Nested entry','Last line','Go','Last line of the chapter.']);
assert.equal(chapter.segments[0].role,'heading');
assert.equal(chapter.images.length,1);
assert.equal(chapter.images[0].before,1);
assert.match(chapter.images[0].src,/^blob:/);
assert.deepEqual(new Uint8Array(await (await fetch(chapter.images[0].src)).arrayBuffer()),cover);
const other=await book.sections[1].load();
assert.equal(other.segments[2].text,'中文说明');
await assert.rejects(book.exportEpub([null,null],'zh-CN'),/至少/);
chapter.segments[0].translation='海岸边';
chapter.segments[1].translation='海面平静。<script>不能执行</script> & …';
const output=await book.exportEpub([chapter,null],'zh-CN');
assert.equal(output.type,MIME);
const raw=Buffer.from(await output.arrayBuffer());
assert.equal(raw.readUInt16LE(8),0);
assert.equal(raw.subarray(30,38).toString(),'mimetype');
assert.equal(raw.subarray(38,58).toString(),MIME);
const zip=await readZip(output);
assert.deepEqual(await zip.get('OPS/images/cover.png').bytes(),cover);
const part=zip.get('OPS/text/one A.xhtml');
const html=inflateRawSync(part.data).toString();
assert.match(html,/海岸边/);
assert.match(html,/&lt;script&gt;/);
assert.doesNotMatch(html,/example\.invalid|<script|iframe|onclick|javascript:/);
assert.match(html,/<em[^>]*>sea<\/em>/);
assert.match(html,/xml:lang="zh-CN"/);
const part2=inflateRawSync(zip.get('OPS/text/two.xhtml').data).toString();
assert.doesNotMatch(part2,/imt-translation/);
const again=await openEpub(output);
assert.deepEqual(again.sections.map(s=>s.label),['海边','星夜']);
assert.deepEqual((await again.sections[0].load()).segments.map(s=>s.text),chapter.segments.map(s=>s.text));
assert.deepEqual((await again.sections[1].load()).segments,other.segments);
const restored=await again.sections[0].load();
assert.equal(restored.segments[1].translation,chapter.segments[1].translation);
assert.equal(restored.segments[1].translationLang,'zh-CN');
restored.segments[0].translation='校对后的海岸';
const updated=await readZip(await again.exportEpub([restored,null],'zh-CN'));
const changedHtml=inflateRawSync(updated.get('OPS/text/one A.xhtml').data).toString();
assert.equal(changedHtml.split('imt-translation').length-1,2);
assert.match(changedHtml,/校对后的海岸/);
assert.doesNotMatch(changedHtml,/海岸边/);
const changedOpf=inflateRawSync(updated.get('OPS/book.opf').data).toString();
assert.equal(changedOpf.split('zh-CN').length-1,1);
again.dispose();
other.segments[1].translation='夜空繁星点点。';
const full=await book.exportEpub([chapter,other],'zh-CN');
const fullZip=await readZip(full);
assert.match(inflateRawSync(fullZip.get('OPS/text/two.xhtml').data).toString(),/夜空繁星点点/);
book.dispose();
await assert.rejects(book.sections[0].load(),/关闭/);
await assert.rejects(fetch(chapter.images[0].src));
console.log('PASS EPUB 3 reading order, nested TOC, Unicode, inline structure, cover image, local-only assets, partial/full bilingual reimport');

const v2=entries();
v2.set('OPS/book.opf',v2.get('OPS/book.opf').replace('version="3.0"','version="2.0"')
  .replace('href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"','href="toc.ncx" media-type="application/x-dtbncx+xml"')
  .replace('<spine>','<spine toc="toc">'));
v2.delete('OPS/nav.xhtml');
v2.set('OPS/toc.ncx','<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text>旧版目录</text></navLabel><content src="text/one%20A.xhtml#section1"/></navPoint></navMap></ncx>');
const old=await openEpub(await writeZip(v2));
assert.equal(old.sections[0].label,'旧版目录');
await old.sections[1].load();
assert.equal(old.sections[1].label,'A starry night');
old.dispose();
console.log('PASS EPUB 2 NCX and chapter heading fallback');

const zipCase=async (p,content)=>openEpub(await writeZip(entries().set(p,content)));
await assert.rejects(openEpub(new Blob(['no'])) , /损坏/);
await assert.rejects(zipCase('mimetype','application/not-a-book'),/有效/);
await assert.rejects(zipCase('OPS/book.opf',entries().get('OPS/book.opf').replace('idref="part2"','idref="part1"')),/重复/);
await assert.rejects(zipCase('META-INF/encryption.xml','<encryption><EncryptionMethod Algorithm="drm"/></encryption>'), /DRM/);
await assert.rejects(zipCase('META-INF/container.xml','<!DOCTYPE container [<!ENTITY x "evil">]><container/>'),/实体/);
await assert.rejects(zipCase('OPS/book.opf',entries().get('OPS/book.opf').replace('text/two.xhtml','../../escape.xhtml')),/丢失/);
await assert.rejects(zipCase('OPS/book.opf',entries().get('OPS/book.opf').replace('text/two.xhtml','https://example.invalid/a.xhtml')),/外部/);
const malformed=await zipCase('OPS/text/two.xhtml','<html>');
await assert.rejects(malformed.sections[1].load(),/损坏/);
malformed.dispose();
const changed = async mutate=>{
  const data = Buffer.from(await source.arrayBuffer());
  mutate(data,data.readUInt32LE(data.length-6));
  return openEpub(new Blob([data]));
};
await assert.rejects(changed(b=>{b[38]^=1;}),/校验/);
await assert.rejects(changed((b,cd)=>{b.write('../evil!',cd+46);}),/不安全/);
await assert.rejects(changed((b,cd)=>{b.writeUInt16LE(1,cd+8);}),/加密/);
await assert.rejects(changed((b,cd)=>{b.writeUInt32LE(0x4000000,cd+24);}),/过大/);
await assert.rejects(changed((b,cd)=>{b.writeUInt32LE(0xffffffff,cd+42);}),/损坏/);
console.log('PASS malformed, CRC mismatch, encryption, oversize, archive traversal, external spine, XML declarations');
if (process.argv[2]) {
  await mkdir(process.argv[2],{recursive:true});
  for (const [name,file] of [['book',source],['book-bilingual',full]]) {
    await writeFile(path.join(process.argv[2],name+'.epub'),new Uint8Array(await file.arrayBuffer()));
  }
}
window.close();
