// Reader data never enters sync. File bytes stay in the extension page.
export async function openFile(file) {
  if (!file?.size) throw new Error('这个文件是空的。');
  const ext = file.name.split('.').pop().toLowerCase();
  switch (ext) {
    case 'pdf': return (await import('./pdf.js')).openPdf(file);
    case 'epub': return (await import('./epub.js')).openEpub(file);
    case 'srt': case 'vtt': return (await import('./subtitles.js')).openSubtitles(file);
    case 'png': case 'webp': case 'jpg': case 'jpeg': case 'bmp':
      return (await import('./image.js')).openImage(file);
    case 'md': case 'txt': {
      if (file.size > 8 * 1024 * 1024) throw new Error('纯文本文件最多 8 MB，请分卷打开。');
      const raw = await file.text();
      if (raw.includes('\u0000') || raw.includes('\ufffd')) throw new Error('请先把文本另存为 UTF-8 编码。');
      return textBook(raw, file.name.replace(/\.[^.]+$/, ''));
    }
    default: throw new Error('请选 PDF、EPUB、图片、SRT、VTT、TXT 或 Markdown 文件。');
  }
}

export function textBook(raw, title = '粘贴的文字') {
  const paragraphs = raw.split(/\r?\n|\r/).map(t => t.trim()).filter(Boolean);
  if (!paragraphs.length) throw new Error('未找到可阅读的文字。');
  const sections = [];
  let lines = [], count = 0;
  const flush = () => {
    if (!lines.length) return;
    const rows = lines;
    const label = rows[0].text.replace(/^#+\s*/, '').slice(0, 40);
    sections.push({ label, async load(){return {segments:rows.map(s => ({...s}))};} });
    lines = [];
    count = 0;
  };
  for (const text of paragraphs) {
    const heading = /^#{1,6}\s/.test(text);
    if ((heading && lines.length > 1) || lines.length >= 80 || count + text.length > 18000) flush();
    lines.push({text, role:heading ? 'heading' : 'paragraph'});
    count += text.length;
  }
  flush();
  return {kind:'text', title, sections};
}

export class Reader {
  constructor(doc, lang) {
    this.doc = doc;
    this.lang = lang;
    this.data = doc.sections.map(() => null);
    this.pending = new Map();
    this.index = 0;
    this.closed = false;
    this.dirty = false;
  }
  get page() { return this.data[this.index]; }
  get visual() { return this.doc.kind === 'pdf' || this.doc.kind === 'image'; }

  async load(i, display = false) {
    if (this.closed) throw new Error('文件已关闭');
    const visual = display && this.visual;
    if (this.pending.has(i)) await this.pending.get(i);
    if (this.data[i] && (!visual || this.data[i].preview)) return this.data[i];
    const task = this.doc.sections[i].load({preview:visual}).then(result => {
      if (this.closed) throw new Error('文件已关闭');
      const saved = this.data[i];
      if (saved) {
        if (result.preview) saved.preview = result.preview;
        return saved;
      }
      for (const s of result.segments) {
        if (s.translationLang && s.translationLang !== this.lang) {
          s.embedded = {lang:s.translationLang, text:s.translation};
          delete s.translation;
        }
      }
      this.data[i] = result;
      return result;
    });
    this.pending.set(i, task);
    try { return await task; }
    finally { if (this.pending.get(i) === task) this.pending.delete(i); }
  }

  releasePreviews(keep) {
    if (this.doc.kind !== 'pdf') return;
    for (const [i,item] of this.data.entries()) {
      if (i !== keep && item?.preview) {
        item.preview.width = item.preview.height = 0;
        delete item.preview;
      }
    }
  }

  clearTranslations(lang) {
    this.lang = lang;
    for (const page of this.data) for (const s of page?.segments || []) {
      if (s.translationLang && !s.embedded && s.translation) s.embedded = {lang:s.translationLang, text:s.translation};
      s.translation = s.embedded?.lang === lang ? s.embedded.text : '';
      delete s.error;
    }
  }

  async close() {
    this.closed = true;
    this.releasePreviews(-1);
    await this.doc.dispose?.();
  }
}

export function counts(page) {
  let done=0, failed=0;
  for (const item of page?.segments || []) {
    if (item.error) failed++;
    if (item.translation) done++;
  }
  return {done,failed,total:page?.segments.length || 0};
}

export function tally(reader) {
  let done=0, total=0, empty=0, loaded=0, failed=0;
  for (const page of reader.data) {
    if (!page) continue;
    ++loaded;
    const c = counts(page);
    done += c.done;
    total += c.total;
    failed += c.failed;
    if (!c.total) empty++;
  }
  return {done,total,loaded,empty,failed};
}

// Only selected, untranslated text enters the request. Stopping discards late responses.
export async function translateRows(rows, {config, signal, send, changed}) {
  const groups = new Map();
  for (const item of rows) {
    if (!item.text.trim() || item.translation) continue;
    if (!groups.has(item.text)) groups.set(item.text, []);
    groups.get(item.text).push(item);
  }
  const todo = [...groups.keys()];
  const limit = config.provider === 'bing' ? 3 : 10;
  let handled = 0;
  for (let from = 0; from < todo.length;) {
    signal.throwIfAborted();
    const retry = groups.get(todo[from]).some(item => item.error);
    const texts = todo.slice(from, from + (retry ? 1 : limit));
    from += texts.length;
    const response = await send({
      type:'imt:translate', target:config.targetLang, config:{...config, allowFallback:false},
      texts, manualRetry:retry, purpose:'document'
    });
    signal.throwIfAborted();
    const valid = response?.ok && response.results?.length === texts.length &&
      response.results.every(t => typeof t === 'string' && t.trim());
    for (const [idx,text] of texts.entries()) {
      for (const item of groups.get(text)) {
        item.error = !valid;
        if (valid) { item.translation = response.results[idx]; handled++; }
      }
    }
    changed?.(texts.flatMap(text=>groups.get(text)));
    if (!valid) throw new Error(response?.error || '有段落未返回完整译文。请检查当前通道，再继续翻译。');
  }
  return handled;
}

export async function exportText(reader,html,signal) {
  const output = [];
  const esc = str => String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  if (html) {
    output.push('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>',
      esc(reader.doc.title),'</title><style>body{margin:40px auto;padding:0 6%;max-width:760px;color:#342f25;font:18px/1.75 Georgia,"Microsoft YaHei",serif;overflow-wrap:anywhere}h1,h2{font-family:system-ui}section{margin:35px 0}article{break-inside:avoid;margin-bottom:26px}p{white-space:pre-wrap;margin:0}p+p{color:#205845;padding-left:14px;border-left:3px solid #c4ddac;margin-top:6px}small{color:#6f6a5e}</style><body><h1>',
      esc(reader.doc.title),'</h1>');
  } else output.push('\uFEFF',reader.doc.title,'\n\n');
  for (let i=0; i<reader.data.length; i++) {
    signal.throwIfAborted();
    const section = await reader.load(i);
    const title = reader.doc.sections[i].label;
    if (reader.data.length>1) output.push(html ? '<section><h2>'+esc(title)+'</h2>' : title+'\n\n');
    if (!section.segments.length) output.push(html?'<small>此节没有可导出的文字</small>':'此节没有可导出的文字\n');
    for (const {text,translation,time} of section.segments) {
      if (html) output.push('<article>',time?'<small>'+esc(time)+'</small>':'','<p dir="auto">'+esc(text)+'</p>',
        translation?'<p lang="'+esc(reader.lang)+'" dir="auto">'+esc(translation)+'</p>':'','</article>');
      else output.push(time ? time+'\n':'',text,'\n',translation ? translation+'\n':'','\n');
    }
    if (html && reader.data.length>1) output.push('</section>');
  }
  if (html) output.push('</body></html>');
  return new Blob(output,{type:(html?'text/html':'text/plain')+';charset=utf-8'});
}

export function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_');
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href), 60000);
}
