// Keep all parsing, rendering, fonts and image decoders inside the extension.
// The caller decides which extracted text (if any) is translated.
const assets = new URL('./vendor/pdfjs/', import.meta.url);
const asset = path => new URL(path, assets).href;
const clamp = n => Math.min(1, Math.max(0, n));
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function joinText(a, b, space) {
  if (a.endsWith('\u00ad')) return a.slice(0, -1) + b;
  if (!space || /[-‐‑/（(「【“]$/u.test(a) || /^[,.:;?!）)。，！？；：、」】”]/u.test(b) ||
      (cjk.test(a.at(-1)) && cjk.test(b[0])) || /[。！？、，：；]$/u.test(a)) return a + b;
  return a + ' ' + b;
}

function union(a, b) {
  return { x: Math.min(a.x, b.x), right: Math.max(a.right, b.right),
    y: Math.min(a.y, b.y), bottom: Math.max(a.bottom, b.bottom) };
}

// Project each glyph run through the real page transform, including rotation,
// crop offsets and user units. Keep the display box for hover / page mapping.
function project(item, style, viewport, Util) {
  const text = item.str.replace(/[\0-\x08\x0b-\x1f\u200b\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ').trim();
  if (!text) return;
  const [a,b,c,d,e,f] = Util.transform(viewport.transform, item.transform);
  const vertical = style?.vertical || item.dir === 'ttb';
  const height = Math.hypot(c,d) || Math.hypot(a,b);
  const width = Math.abs((vertical ? item.height : item.width) * viewport.scale);
  if (!(height > 0 && width > 0)) return;
  const angle = Math.atan2(b, a) + (vertical ? Math.PI / 2 : 0);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const top = height * (style?.ascent ?? 0.82);
  const x = e + sin * top, y = f - cos * top;
  const xx = [x, x + cos * width, x - sin * height, x + cos * width - sin * height];
  const yy = [y, y + sin * width, y + cos * height, y + sin * width + cos * height];
  const box = {x: Math.min(...xx), right: Math.max(...xx), y: Math.min(...yy), bottom: Math.max(...yy)};
  if (!(box.right > 0 && box.bottom > 0 && box.x < viewport.width && box.y < viewport.height)) return;
  return { text, box, e, f, height, rtl: item.dir === 'rtl', quarter: (Math.round(angle / (Math.PI / 2)) + 4) % 4,
    startsSpace: /^\s/.test(item.str), endsSpace: /\s$/.test(item.str) };
}

function readingCoordinates(runs) {
  // Use the dominant baseline direction for pages with /Rotate or vertical scripts.
  const counts = [0,0,0,0];
  for (const run of runs) counts[run.quarter] += run.text.length;
  const rotation = counts.indexOf(Math.max(...counts));
  const ux = [1,0,-1,0][rotation], uy = [0,1,0,-1][rotation];
  for (const run of runs) {
    const box = run.box;
    const xs = [ux * box.x + uy * box.y, ux * box.right + uy * box.bottom];
    const ys = [ux * box.y - uy * box.x, ux * box.bottom - uy * box.right];
    run.x = Math.min(...xs);
    run.right = Math.max(...xs);
    run.y = Math.min(...ys);
    run.bottom = Math.max(...ys);
    run.base = ux * run.f - uy * run.e;
  }
}

function buildLines(runs) {
  const rows = [];
  for (const run of runs.sort((a,b) => a.base - b.base || a.x - b.x)) {
    let row = rows.at(-1);
    if (!row || run.base - row.base > 0.3 * Math.min(row.height, run.height)) {
      row = {runs:[], base:run.base, height:run.height};
      rows.push(row);
    }
    row.runs.push(run);
  }
  const lines = [];
  for (const row of rows) {
    let line;
    for (const run of row.runs.sort((a,b) => a.x - b.x)) {
      const gap = line ? run.x - line.right : Infinity;
      if (!line || gap > Math.max(run.height, line.height) * 1.25 || line.quarter !== run.quarter) {
        line = {...run};
        lines.push(line);
        continue;
      }
      // Some producers print the same text twice to simulate a heavier weight.
      if (line.text === run.text && Math.abs(run.x - line.x) < 1.5) continue;
      const space = line.endsSpace || run.startsSpace || gap > Math.min(run.height, line.height) * 0.13;
      line.text = line.rtl && run.rtl ? joinText(run.text, line.text, space) : joinText(line.text, run.text, space);
      line.endsSpace = run.endsSpace;
      Object.assign(line, union(line, run));
      line.box = union(line.box, run.box);
    }
  }
  return lines;
}

// Find persistent gutters between columns. A full-width title, illustration
// caption or footer splits the columns into independent horizontal bands.
function readingBands(lines, depth = 0) {
  if (lines.length < 4 || depth >= 2) return [lines];
  const bounds = lines.reduce(union);
  let best = null;
  for (let i = 6; i <= 26; i++) {
    const cut = bounds.x + (bounds.right - bounds.x) * i / 32;
    let left = 0, right = 0, topL = Infinity, topR = Infinity, endL = -Infinity, endR = -Infinity;
    for (const line of lines) {
      if (line.right <= cut) { left++; topL = Math.min(topL, line.y); endL = Math.max(endL, line.bottom); }
      if (line.x >= cut) { right++; topR = Math.min(topR, line.y); endR = Math.max(endR, line.bottom); }
    }
    if (Math.min(left,right) < 2 || Math.max(topL,topR) >= Math.min(endL,endR)) continue;
    const score = 2 * Math.min(left,right) - (lines.length - left - right) - Math.abs(16 - i) / 32;
    if (score > 0 && (!best || score > best.score)) best = {cut,score};
  }
  if (!best) return [lines];
  const bands = [];
  const rtl = lines.filter(line => line.rtl).length > lines.length / 2;
  let left = [], right = [], across = [];
  function flushColumns() {
    for (const col of rtl ? [right,left] : [left,right]) if (col.length) bands.push(...readingBands(col, depth + 1));
    left = []; right = [];
  }
  for (const line of lines) {
    if (line.x < best.cut && line.right > best.cut) {
      if (left.length || right.length) flushColumns();
      across.push(line);
    } else {
      if (across.length) { bands.push(across); across = []; }
      (line.right <= best.cut ? left : right).push(line);
    }
  }
  if (across.length) bands.push(across);
  flushColumns();
  return bands;
}

function paragraphs(lines) {
  const blocks = [];
  let previous, block;
  for (const line of lines) {
    const delta = previous && (line.rtl ? previous.right - line.right : line.x - previous.x);
    const gap = previous && (line.base - previous.base) / previous.height;
    const merge = previous && previous.quarter === line.quarter && gap > 0.58 && gap <= 1.65 &&
      Math.abs(delta) < 1.25 * line.height && Math.abs(line.height / previous.height - 1) < 0.2 &&
      !/^(?:[•▪●◦]|[-–—]\s|\d+[.)、]\s)/u.test(line.text) && block.text.length < 2000;
    if (merge) {
      block.text = joinText(block.text, line.text, true);
      block.box = union(block.box, line.box);
    } else {
      block = {text:line.text, box:line.box};
      blocks.push(block);
    }
    previous = line;
  }
  return blocks;
}

function segmentsFor(content, viewport, Util) {
  const runs = [];
  for (const item of content.items) {
    if (!item.str) continue;
    const run = project(item, content.styles[item.fontName], viewport, Util);
    if (run) runs.push(run);
  }
  readingCoordinates(runs);
  const output = [];
  for (const band of readingBands(buildLines(runs))) {
    for (const {text,box} of paragraphs(band)) {
      if (!/[\p{L}\p{N}]/u.test(text)) continue;
      const x = clamp(box.x / viewport.width), y = clamp(box.y / viewport.height);
      const w = clamp(box.right / viewport.width) - x, h = clamp(box.bottom / viewport.height) - y;
      if (w <= 0 || h <= 0) continue;
      if (/^\d{1,5}$/.test(text) && (y < 0.06 || y > 0.9)) continue;
      output.push({text, box:{x,y,w,h}});
    }
  }
  return output;
}

async function paint(page, viewport, scale) {
  const {width, height} = viewport;
  const factor = Math.min(Number(scale) > 0 ? Number(scale) : 2,
    4096 / Math.max(width,height), Math.sqrt(6_000_000 / (width * height)));
  const scaled = page.getViewport({scale:factor});
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(scaled.width));
  canvas.height = Math.max(1, Math.ceil(scaled.height));
  const canvasContext = canvas.getContext('2d', {alpha:false});
  if (!canvasContext) throw new Error('当前浏览器无法创建 PDF 预览');
  await page.render({canvas, canvasContext, viewport:scaled, background:'#fff'}).promise;
  return canvas;
}

// Bookmarks are optional. Resolve internal document destinations only, never
// link actions, files, or URLs. Keep one short title per page and bound the
// number of worker messages and time spent awaiting navigation metadata.
async function addBookmarks(pdf, sections) {
  const max = 192;
  const seen = new Set();
  let timer, cancelled = false;
  async function destination(item) {
    if (item?.url || item?.unsafeUrl || item?.action || typeof item?.title !== 'string') return;
    const title = Array.from(item.title.slice(0,150).replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\s+/g, ' ').trim()).slice(0,54).join('');
    if (!title) return;
    let dest = item.dest;
    if (typeof dest === 'string' && dest.length <= 256) dest = await pdf.getDestination(dest);
    if (!Array.isArray(dest) || cancelled) return;
    const ref = dest[0];
    const index = Number.isInteger(ref) ? ref : Number.isInteger(ref?.num) ? await pdf.getPageIndex(ref) : null;
    if (Number.isInteger(index) && index >= 0 && index < sections.length) return {index,title};
  }
  async function collect() {
    const outline = await pdf.getOutline();
    if (!Array.isArray(outline) || cancelled) return;
    const queue = outline.slice(0,max);
    let offset = 0;
    while (offset < queue.length && !cancelled) {
      const batch = queue.slice(offset,offset+12);
      offset += batch.length;
      for (const item of batch) {
        if (Array.isArray(item?.items) && queue.length < max) queue.push(...item.items.slice(0,max-queue.length));
      }
      const bookmarks = await Promise.allSettled(batch.map(destination));
      if (cancelled) return;
      for (const result of bookmarks) {
        const target = result.value;
        if (!target || seen.has(target.index)) continue;
        seen.add(target.index);
        sections[target.index].label += ' · ' + target.title;
      }
    }
  }
  try {
    await Promise.race([collect(),new Promise(resolve => { timer = setTimeout(resolve,300); })]);
  } catch { /* Broken bookmarks must not prevent opening a readable PDF. */ }
  finally { cancelled = true; clearTimeout(timer); }
}

export async function openPdf(file) {
  if (!file?.size || typeof file.arrayBuffer !== 'function') throw new Error('请选择非空 PDF 文件。');
  if (file.size > 128 * 1024 * 1024) throw new Error('PDF 超过 128 MB，请拆分后打开。');
  const data = new Uint8Array(await file.arrayBuffer());
  if (!/%PDF-\d\.\d/.test(new TextDecoder().decode(data.subarray(0,1024)))) {
    throw new Error('未找到 PDF 文件头，请检查文件格式。');
  }
  const lib = await import('./vendor/pdfjs/pdf.min.mjs').catch(() => {
    throw new Error('PDF 组件无法加载，请检查扩展安装是否完整并更新浏览器。');
  });
  lib.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');
  const task = lib.getDocument({
    data, cMapUrl:asset('cmaps/'), cMapPacked:true, standardFontDataUrl:asset('standard_fonts/'),
    wasmUrl:asset('wasm/'), useWasm:false, useWorkerFetch:true, enableXfa:false,
    stopAtErrors:true, maxImageSize:32_000_000, canvasMaxAreaInBytes:64 * 1024 * 1024, verbosity:0
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => {});
    if (err?.name === 'PasswordException') throw new Error('此 PDF 已加密，请先在本机解除密码后打开。');
    throw new Error('无法打开 PDF，请检查文件是否完整或已损坏。');
  }
  let closed = false;
  async function dispose() {
    if (closed) return;
    closed = true;
    await task.destroy();
  }
  if (!pdf.numPages || pdf.numPages > 5000) {
    await dispose();
    throw new Error('请使用包含 1 至 5,000 页的 PDF，超长文档可先拆分。');
  }
  const sections = Array.from({length:pdf.numPages}, (_, index) => ({
    label: '第 ' + (index + 1) + ' 页',
    async load({preview = true, scale} = {}) {
      if (closed) throw new Error('当前 PDF 已关闭。');
      let page;
      try {
        page = await pdf.getPage(index + 1);
        const viewport = page.getViewport({scale:1});
        const {width,height} = viewport;
        if (!(width > 0 && height > 0 && Number.isFinite(width * height))) throw new Error();
        const content = await page.getTextContent();
        const segments = segmentsFor(content, viewport, lib.Util);
        const result = {segments, width, height};
        if (preview) result.preview = await paint(page, viewport, scale);
        return result;
      } catch {
        throw new Error('无法读取 PDF 第 ' + (index + 1) + ' 页，请检查文件是否损坏或含有过大的扫描图。可降低扫描分辨率后重试。');
      } finally {
        page?.cleanup();
      }
    }
  }));
  await addBookmarks(pdf, sections);
  return {kind:'pdf',title:file.name?.replace(/\.pdf$/i,'') || 'PDF 文档', sections, dispose};
}
