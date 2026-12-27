import { readZip, writeZip } from './vendor/zip.js';

const MIME = 'application/epub+zip';
const XHTML = 'http://www.w3.org/1999/xhtml';
const XML = 'http://www.w3.org/XML/1998/namespace';
const EP = 'http://www.idpf.org/2007/ops';
const XLINK = 'http://www.w3.org/1999/xlink';
const MAX_XML = 6 * 1024 * 1024;
const collapse = value => (value || '').replace(/\s+/g,' ').trim();
const tag = el => el.localName?.toLowerCase();
const all = (el,name) => [...el.getElementsByTagNameNS('*',name)];
const first = (el,name) => el.getElementsByTagNameNS('*',name)[0];
const classes = el => (el.getAttribute('class') || '').split(/\s+/);
const hasProp = (el,p) => (el.getAttribute('properties') || '').split(/\s+/).includes(p);
const heading = /^h[1-6]$/;
const blocks = new Set(('body main article section header footer nav aside address h1 h2 h3 h4 h5 h6 p div figure figcaption ' +
  'blockquote ol ul li dl dt dd table thead tbody tfoot tr th td caption details summary hr br').split(' '));
const skip = new Set('script style noscript template iframe object embed form input button select textarea video audio pre code kbd samp rt rp math'.split(' '));
const imageTypes = new Set(['image/jpeg','image/png','image/webp','image/gif','image/avif']);
const entities = {
  nbsp:160,copy:169,reg:174,laquo:171,raquo:187,shy:173,mdash:8212,ndash:8211,
  hellip:8230,lsquo:8216,rsquo:8217,ldquo:8220,rdquo:8221,thinsp:8201,emsp:8195,ensp:8194
};

// Resolve archive members only. No host filesystem paths or network fetches.
function local(base,href) {
  if (!href) return null;
  const raw=href.trim().split(/[?#]/,1)[0];
  if (!raw) return base || null;
  let relative;
  try { relative = decodeURIComponent(raw); } catch { return null; }
  if (/^[\\/]|[:\\\x00-\x1f\x7f]/.test(relative)) return null;
  const parts=base.split('/').slice(0,-1);
  for (const part of relative.split('/')) {
    if (part==='.' || !part) continue;
    if (part==='..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/') || null;
}

function decode(bytes) {
  const encoding=bytes[0]===255 && bytes[1]===254 ? 'utf-16le'
    : bytes[0]===254 && bytes[1]===255 ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding,{fatal:true}).decode(bytes); }
  catch { throw new Error('EPUB 文本编码异常，需使用 UTF-8 或 UTF-16。'); }
}

async function textOf(archive,path) {
  const entry=archive.get(path);
  if (!entry) throw new Error('电子书内缺少文件 ' + (path || '，请检查目录结构。'));
  if (entry.size > MAX_XML) throw new Error('单个章节或目录超过 6 MB，请拆分后再试。');
  return decode(await entry.bytes());
}

async function xmlOf(archive,path) {
  const raw=await textOf(archive,path);
  if (/<!ENTITY\b|<!DOCTYPE[^>]*\[/i.test(raw)) throw new Error('电子书含自定义 XML 实体，无法安全读取。');
  // EPUB 2 may declare an XHTML public DTD. Do not resolve external declarations.
  const text=raw.replace(/<!DOCTYPE[^>]*>/gi,'').replace(/<\?[\s\S]*?\?>/g,'')
    .replace(/&([a-z]+);/g,(s,name)=>Object.hasOwn(entities,name)?'&#'+entities[name]+';':s);
  const doc=new DOMParser().parseFromString(text,'application/xml');
  if (!doc.documentElement || first(doc,'parsererror')) throw new Error('电子书 XML 或章节格式损坏，无法解析 ' + path);
  return doc;
}

async function readToc(archive,manifest,spine) {
  const labels = new Map();
  function add(path,href,name) {
    const link = local(path,href), label = collapse(name);
    if (link && label && !labels.has(link)) labels.set(link,label.slice(0,180));
  }
  const nav=[...manifest.values()].find(it => hasProp(it.node,'nav'));
  const ncx=manifest.get(spine.getAttribute('toc')) ||
    [...manifest.values()].find(it=>it.format==='application/x-dtbncx+xml');
  if (nav && archive.has(nav.path)) {
    const doc=await xmlOf(archive,nav.path);
    const navs=all(doc,'nav');
    const toc=navs.find(n=>n.getAttribute('role')==='doc-toc' ||
      (n.getAttributeNS(EP,'type')||'').split(/\s+/).includes('toc')) || navs[0];
    if (toc) for (const a of all(toc,'a')) add(nav.path,a.getAttribute('href'),a.textContent);
  }
  if (ncx && archive.has(ncx.path)) {
    const doc=await xmlOf(archive,ncx.path);
    for (const point of all(doc,'navPoint')) {
      add(ncx.path,first(point,'content')?.getAttribute('src'),first(point,'navLabel')?.textContent);
    }
  }
  return labels;
}

function isHidden(el) {
  return el.hasAttribute('hidden') || el.getAttribute('aria-hidden')==='true' ||
    el.getAttribute('translate')==='no' || classes(el).includes('imt-translation') ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(el.getAttribute('style') || '');
}

// Walk once in book order. Bind each plain-text run to its original node rather than
// replacing chapter HTML. This preserves emphasis, links, tables and nested lists.
function extract(doc) {
  const body=first(doc,'body');
  if (!body) throw new Error('章节缺少正文。');
  const runs=[], images=[];
  let visited=0;
  function walk(node,depth,current) {
    if (++visited>160000 || depth>150) throw new Error('章节结构过于复杂，请先拆分。');
    if (node.nodeType===3 || node.nodeType===4) {
      current.text+=node.nodeValue;
      return;
    }
    if (node.nodeType!==1 || isHidden(node)) return;
    const name=tag(node);
    if (skip.has(name)) return;
    if (name==='img' || name==='image') {
      images.push({before:runs.length,href:node.getAttribute('src') || node.getAttribute('href') ||
        node.getAttributeNS(XLINK,'href'),alt:node.getAttribute('alt') || ''});
      return;
    }
    const block=blocks.has(name);
    const run=block ? {text:''} : current;
    function emit() {
      const text=collapse(run.text);
      if (text && run.anchor) {
        if (runs.length>=12000) throw new Error('单章段落过多，请先拆分。');
        runs.push({text,anchor:run.anchor,role:heading.test(name)?'heading':'paragraph'});
      }
      run.text='';
      run.anchor=null;
    }
    for (const child of node.childNodes) {
      const nested=child.nodeType===1 && blocks.has(tag(child));
      if (nested && block) emit();
      const length=run.text.length;
      walk(child,depth+1,run);
      if (block && run.text.length!==length) run.anchor=child;
    }
    if (block) emit();
  }
  walk(body,0,null);
  return {runs,images};
}

// Never inject source book markup into the extension document. Scrub active
// elements and outbound references in exported chapters as an additional precaution.
function safeCss(value,path) {
  if (/@import|expression\s*\(|javascript\s*:|(^|[^\w-])(?:image-set|src)\s*\(/i.test(value)) return '';
  return value.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/ig,(original,q,ref)=>
    local(path,ref) ? original : 'none');
}

function cleanDocument(doc,path) {
  for (const node of [...doc.getElementsByTagName('*')]) {
    const name=tag(node);
    if (['script','iframe','object','embed','base','foreignobject','form'].includes(name) ||
        (name==='meta' && node.hasAttribute('http-equiv'))) {
      node.remove();
      continue;
    }
    if (name==='style') node.textContent=safeCss(node.textContent,path);
    for (const attr of [...node.attributes]) {
      const key=attr.localName.toLowerCase();
      if (/^on/.test(key) || ['srcset','srcdoc','ping','action','formaction','base'].includes(key) ||
          (['href','src','poster','data','background'].includes(key) && !local(path,attr.value))) {
        node.removeAttributeNode(attr);
      } else if (key==='style') attr.value=safeCss(attr.value,path);
    }
  }
}

// Only restore explicit, adjacent annotations produced by this exporter. Ordinary
// foreign-language paragraphs remain source text even if they happen to follow a heading.
function restoredSegment({text,role,anchor}) {
  const result={text,role};
  let annotation=anchor.nextSibling;
  while (annotation?.nodeType===3 && !annotation.nodeValue.trim()) annotation=annotation.nextSibling;
  if (annotation?.nodeType===1 && tag(annotation)==='span' && classes(annotation).includes('imt-translation')) {
    const lang=annotation.getAttributeNS(XML,'lang') || annotation.getAttribute('lang') || '';
    const saved=annotation.textContent.trim();
    if (saved && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(lang)) {
      result.translation=saved;
      result.translationLang=lang;
    }
  }
  return result;
}

function addTranslations(doc,chapter,lang) {
  const {runs}=extract(doc);
  const incoming=chapter.segments || [];
  if (incoming.length!==runs.length || runs.some((r,i)=>r.text!==incoming[i]?.text)) {
    throw new Error('译文与原章节不匹配，请重新打开电子书。');
  }
  for (const old of [...doc.getElementsByTagName('*')]) {
    if (classes(old).includes('imt-translation')) old.remove();
  }
  runs.forEach(({anchor},i)=>{
    const translation=String(incoming[i].translation || '').trim();
    if (!translation) return;
    const span=doc.createElementNS(XHTML,'span');
    span.setAttribute('class','imt-translation');
    span.setAttributeNS(XML,'xml:lang',lang);
    span.setAttribute('lang',lang);
    span.setAttribute('dir',/^ar(?:-|$)/.test(lang)?'rtl':'ltr');
    span.setAttribute('style','display:block;margin:0.28em 0 0.68em;line-height:1.6;font-weight:normal;opacity:.85;');
    span.textContent=translation.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'');
    anchor.parentNode.insertBefore(span,anchor.nextSibling);
  });
}

export async function openEpub(file) {
  const archive=await readZip(file);
  if (!archive.has('mimetype') || (await textOf(archive,'mimetype')).trim()!==MIME) {
    throw new Error('文件不是有效的 EPUB 电子书。');
  }
  if (archive.has('META-INF/encryption.xml')) {
    const encryption=await xmlOf(archive,'META-INF/encryption.xml');
    const methods=all(encryption,'EncryptionMethod');
    if (!methods.length || methods.some(m=>!['http://www.idpf.org/2008/embedding',
      'http://ns.adobe.com/pdf/enc#RC'].includes(m.getAttribute('Algorithm')))) {
      throw new Error('暂不支持受 DRM 保护或加密的电子书。');
    }
  }
  const container=await xmlOf(archive,'META-INF/container.xml');
  const roots=all(container,'rootfile');
  const root=roots.find(r=>r.getAttribute('media-type')==='application/oebps-package+xml') || roots[0];
  const packagePath=local('',root?.getAttribute('full-path'));
  if (!packagePath || !archive.has(packagePath)) throw new Error('电子书缺少有效的 OPF 书目文件。');
  const opf=await xmlOf(archive,packagePath);
  const metadata=first(opf,'metadata');
  const title=collapse(metadata && first(metadata,'title')?.textContent) || file.name?.replace(/\.epub$/i,'') || '未命名电子书';
  const manifest=new Map(), types=new Map();
  const items=first(opf,'manifest'), spine=first(opf,'spine');
  if (!items || !spine) throw new Error('电子书缺少资源清单或阅读顺序。');
  for (const item of all(items,'item')) {
    const path=local(packagePath,item.getAttribute('href'));
    const id=item.getAttribute('id'), format=item.getAttribute('media-type') || '';
    if (!id || !path || !archive.has(path)) {
      item.remove();
      continue;
    }
    if (manifest.has(id)) throw new Error('电子书包含重复的章节编号。');
    manifest.set(id,{path,node:item,format});
    types.set(path,format);
  }
  const labels=await readToc(archive,manifest,spine);
  const imageUrls=new Map();
  let closed=false;
  function checkOpen() { if (closed) throw new Error('电子书已关闭。'); }

  async function loadImage(path) {
    const entry=archive.get(path), type=types.get(path);
    if (!entry || !imageTypes.has(type) || entry.size>16*1024*1024) return null;
    if (!imageUrls.has(path)) {
      const bytes=await entry.bytes();
      checkOpen();
      if (!imageUrls.has(path)) imageUrls.set(path,URL.createObjectURL(new Blob([bytes],{type})));
    }
    return imageUrls.get(path);
  }

  const paths=[],sections=[],seen=new Set();
  for (const ref of all(spine,'itemref')) {
    const item=manifest.get(ref.getAttribute('idref'));
    if (!item) throw new Error('电子书包含丢失或外部引用的章节。');
    if (!['application/xhtml+xml','text/html'].includes(item.format)) continue;
    const {path}=item;
    if (paths.length>=2000) throw new Error('电子书超过 2000 章，请先拆分。');
    if (seen.has(path)) throw new Error('电子书阅读顺序含有重复的章节引用。');
    seen.add(path);
    paths.push(path);
    const section={
      label:labels.get(path) || '第 ' + paths.length + ' 章',
      async load() {
        checkOpen();
        const doc=await xmlOf(archive,path);
        const {runs,images:refs}=extract(doc);
        if (!labels.has(path)) {
          const name=runs.find(r=>r.role==='heading')?.text || collapse(first(doc,'title')?.textContent);
          if (name) section.label=name.slice(0,180);
        }
        const images=[];
        for (const ref of refs) {
          const src=await loadImage(local(path,ref.href));
          if (src) images.push({before:ref.before,src,alt:ref.alt});
        }
        checkOpen();
        return {segments:runs.map(restoredSegment),images};
      }
    };
    sections.push(section);
  }
  if (!sections.length) throw new Error('电子书内没有可读取的 XHTML 章节。');

  async function exportEpub(data,lang) {
    checkOpen();
    if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(lang || '')) throw new Error('请选择有效的目标语言。');
    const result=new Map([['mimetype',MIME]]);
    const translated=new Map();
    for (let i=0;i<paths.length;i++) {
      const chapter=data[i];
      if (chapter?.segments?.some(s=>String(s.translation || '').trim())) translated.set(paths[i],chapter);
    }
    if (!translated.size) throw new Error('请先翻译至少一个段落。');
    const serializer=new XMLSerializer();
    for (const [path,entry] of archive) {
      checkOpen();
      if (path==='mimetype' || path==='META-INF/signatures.xml') continue;
      const format=types.get(path);
      if (path===packagePath) {
        const copy=opf.cloneNode(true);
        const copyMetadata=first(copy,'metadata');
        if (copyMetadata && !all(copyMetadata,'language').some(node=>node.textContent.trim().toLowerCase()===lang.toLowerCase())) {
          const language=copy.createElementNS('http://purl.org/dc/elements/1.1/','dc:language');
          language.textContent=lang;
          copyMetadata.appendChild(language);
        }
        for (const node of all(copy,'item')) {
          if (hasProp(node,'scripted')) {
            const remaining=node.getAttribute('properties').split(/\s+/).filter(s=>s!=='scripted');
            if (remaining.length) node.setAttribute('properties',remaining.join(' '));
            else node.removeAttribute('properties');
          }
        }
        const modified=all(copy,'meta').find(el=>el.getAttribute('property')==='dcterms:modified');
        if (modified) modified.textContent=new Date().toISOString().replace(/\.\d+Z$/,'Z');
        result.set(path,serializer.serializeToString(copy));
      } else if (['application/xhtml+xml','text/html','image/svg+xml','application/x-dtbncx+xml'].includes(format) ||
          /\.(?:x?html?|svg|ncx)$/i.test(path)) {
        const doc=await xmlOf(archive,path);
        if (translated.has(path)) addTranslations(doc,translated.get(path),lang);
        cleanDocument(doc,path);
        result.set(path,serializer.serializeToString(doc));
      } else if (format==='text/css' || /\.css$/i.test(path)) {
        result.set(path,safeCss(await textOf(archive,path),path));
      } else {
        result.set(path,entry);
      }
    }
    return writeZip(result,MIME);
  }

  return {kind:'epub',title,sections,exportEpub,dispose(){
    closed=true;
    for (const src of imageUrls.values()) URL.revokeObjectURL(src);
    imageUrls.clear();
    archive.clear();
  }};
}
