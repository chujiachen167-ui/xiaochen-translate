// Raster spreads use browser font shaping for the translation. No page text,
// filenames or third-party PDF actions are interpolated into the PDF syntax.
const WIDTH = 1190;
const FONT = '"Microsoft YaHei","PingFang SC","Segoe UI",sans-serif';
const BODY = '24px ' + FONT;
const STEP = 40;
const TEXT_X = 156;
const MEASURE = WIDTH - TEXT_X - 68;
const tooLarge = () => new Error('对照 PDF 过大，请拆分文档后再导出。');

function check(signal) {
  if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');
}

// Store JPEG blobs directly, including a single shared image for all the
// continuation sheets of a page. Offsets are byte positions, not JS lengths.
function pdfWriter() {
  const parts = [], offsets = [0, 0, 0], pages = [];
  const encoder = new TextEncoder();
  let size = 0;
  function append(value) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    size += bytes.size ?? bytes.byteLength;
    if (size > 160 * 1024 * 1024) throw tooLarge();
    parts.push(bytes);
  }
  append('%PDF-1.4\n%âãÏÓ\n');
  function object(dict, stream, id = offsets.length) {
    offsets[id] = size;
    append(id + ' 0 obj\n<< ' + dict);
    if (stream) {
      append(' /Length ' + (stream.size ?? stream.byteLength) + ' >>\nstream\n');
      append(stream);
      append('\nendstream');
    } else append(' >>');
    append('\nendobj\n');
    return id;
  }
  async function image(canvas, quality, signal) {
    check(signal);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    check(signal);
    if (blob?.type !== 'image/jpeg' || !blob.size) throw new Error('页面图像编码失败，请缩小文件后重试。');
    return object('/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8' +
      ' /Width ' + canvas.width + ' /Height ' + canvas.height + ' /Filter /DCTDecode', blob);
  }
  function page(width, height, source, translation, commands) {
    if (pages.length >= 600) throw tooLarge();
    const stream = object('', encoder.encode(commands));
    const images = '/Original ' + source + ' 0 R' + (translation ? ' /Translation ' + translation + ' 0 R' : '');
    pages.push(object('/Type /Page /Parent 2 0 R /MediaBox [0 0 ' + width + ' ' + height + ']' +
      ' /Resources << /XObject << ' + images + ' >> >> /Contents ' + stream + ' 0 R'));
  }
  function finish() {
    object('/Type /Catalog /Pages 2 0 R /PageLayout /SinglePage', null, 1);
    object('/Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map(n => n + ' 0 R').join(' ') + ']', null, 2);
    const start = size;
    append('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
    for (const offset of offsets.slice(1)) append(String(offset).padStart(10, '0') + ' 00000 n \n');
    append('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
    return new Blob(parts, {type:'application/pdf'});
  }
  return {image, page, finish};
}

const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});
const word = /[a-zA-Z0-9À-ž\u0370-\u052f\u0590-\u06ff]/;
const closing = /^[.,:;!?%）\]}，。！？：；、】》」』〉’”％…)]/u;
const opening = /^[（(【《「『〈“‘\[{]$/u;
function linesFor(ctx, text) {
  const lines = [];
  ctx.font = BODY;
  for (const paragraph of text.split(/\r\n?|\n/)) {
    const letters = Array.from(graphemes.segment(paragraph.trim()), s => s.segment);
    for (let pos = 0; pos < letters.length;) {
      while (pos < letters.length && !letters[pos].trim()) pos++;
      if (pos === letters.length) break;
      // Measure the actual shaped run. Never split a grapheme, even in a
      // paragraph containing a long URL, combining marks or emoji.
      let lo = pos + 1, hi = Math.min(pos + 256, letters.length);
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (ctx.measureText(letters.slice(pos, mid).join('')).width <= MEASURE) lo = mid;
        else hi = mid - 1;
      }
      let end = lo;
      while (end > pos && end < letters.length && (closing.test(letters[end]) ||
          opening.test(letters[end - 1]) || (word.test(letters[end]) && word.test(letters[end - 1])))) end--;
      if (end === pos) end = lo;
      lines.push(letters.slice(pos, end).join('').trimEnd());
      pos = end;
    }
  }
  return lines;
}

function heading(ctx, title, label, lang, sheet) {
  const h = ctx.canvas.height;
  ctx.fillStyle = '#fcfaf3';
  ctx.fillRect(0, 0, WIDTH, h);
  ctx.fillStyle = '#ddd8c9';
  ctx.fillRect(0, 0, 2, h);
  ctx.fillRect(60, 124, WIDTH - 120, 2);
  ctx.fillRect(60, h - 89, WIDTH - 120, 2);
  ctx.fillStyle = '#f5df65';
  ctx.beginPath();
  ctx.arc(86, 74, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#242119';
  ctx.font = 'bold 26px ' + FONT;
  ctx.textAlign = 'center';
  ctx.fillText('译', 86, 83);
  ctx.textAlign = 'left';
  const name = Array.from(title.slice(0, 150));
  let clipped = title.length > 150;
  while (name.length && ctx.measureText(name.join('')).width > 640) {
    name.pop();
    clipped = true;
  }
  ctx.fillText(name.join('') + (clipped ? '…' : ''), 134, 83);
  ctx.textAlign = 'right';
  ctx.font = '22px ' + FONT;
  ctx.fillText(label + (sheet > 1 ? '   /   续 ' + (sheet - 1) : ''), WIDTH - 60, 82, 300);
  ctx.fillStyle = '#666153';
  ctx.font = '20px ' + FONT;
  ctx.fillText('按段对照   ·   ' + lang, WIDTH - 60, h - 42, 440);
  ctx.textAlign = 'left';
  ctx.fillText('小辰翻译', 60, h - 42);
}

async function writeSpreads(writer, source, ratio, rows, {title, label, lang, signal}) {
  const height = Math.round(Math.max(1260, Math.min(2640, 1120 / ratio + 72)));
  const srcH = Math.min(height - 72, 2240 / ratio);
  const srcW = srcH * ratio;
  const left = Math.max(820, Math.round(srcW + 72));
  // Layout coordinates are at 144 dpi. Scale everything down by 2 for PDF points.
  const x = ((left - srcW) / 2).toFixed(2), top = ((height - srcH) / 2).toFixed(2);
  const pageStream = 'q 0.5 0 0 0.5 0 0 cm\n' +
    '0.947 0.939 0.916 rg 0 0 ' + left + ' ' + height + ' re f\n' +
    'q ' + srcW.toFixed(2) + ' 0 0 ' + srcH.toFixed(2) + ' ' + x + ' ' + top + ' cm /Original Do Q\n' +
    'q ' + WIDTH + ' 0 0 ' + height + ' ' + left + ' 0 cm /Translation Do Q\nQ\n';
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext('2d', {alpha:false});
  let sheet = 0, y;
  function start() {
    heading(ctx, title, label, lang, ++sheet);
    y = 185;
  }
  async function end() {
    const right = await writer.image(canvas, 0.95, signal);
    writer.page((left + WIDTH) / 2, height / 2, source, right, pageStream);
  }
  try {
    if (!ctx) throw new Error('无法创建 PDF 对照页，请关闭其他文档后重试。');
    start();
    let chars = 0;
    for (let i = 0; i < rows.length; i++) {
      check(signal);
      const {text, translated} = rows[i];
      chars += text.length;
      if (chars > 200000) throw tooLarge();
      const lines = linesFor(ctx, text);
      const rtl = /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text);
      let offset = 0;
      while (offset < lines.length) {
        let room = Math.floor((height - 127 - y) / STEP) + 1;
        const remaining = lines.length - offset;
        if (room < Math.min(remaining, 2)) {
          await end();
          start();
          continue;
        }
        if (room > 2 && remaining === room + 1) room--;
        const count = Math.min(room, remaining);
        ctx.font = 'bold 19px ' + FONT;
        ctx.fillStyle = translated ? '#7c7359' : '#90502f';
        ctx.fillText(String(i + 1).padStart(2, '0') + (offset ? ' 续' : ''), 60, y - 1, 80);
        if (!translated) ctx.fillText('原文', 60, y + 25);
        ctx.direction = rtl ? 'rtl' : 'ltr';
        ctx.textAlign = rtl ? 'right' : 'left';
        ctx.font = BODY;
        ctx.fillStyle = translated ? '#24221c' : '#665641';
        for (let n = 0; n < count; n++, y += STEP) {
          ctx.fillText(lines[offset++], rtl ? TEXT_X + MEASURE : TEXT_X, y, MEASURE);
        }
        ctx.direction = 'ltr';
        ctx.textAlign = 'left';
        y += 20;
      }
    }
    await end();
  } finally { canvas.width = canvas.height = 0; }
}

export async function exportPdf(doc, data, {signal, onProgress, lang = 'zh-CN'} = {}) {
  check(signal);
  const total = doc?.sections?.length;
  if (!total) throw new Error('没有可导出的 PDF 页面。');
  if (total > 600) throw tooLarge();
  const writer = pdfWriter();
  const title = doc.title || 'PDF 文档';
  const language = globalThis.IMT_LANG_LABEL?.(lang) || lang;
  for (let i = 0; i < total; i++) {
    check(signal);
    const loaded = await doc.sections[i].load({preview:true, scale:2});
    const canvas = loaded.preview;
    const w = canvas?.width, h = canvas?.height;
    let source;
    try {
      check(signal);
      if (!w || !h) throw new Error('无法绘制第 ' + (i + 1) + ' 页。');
      source = await writer.image(canvas, 0.94, signal);
    } finally {
      // Only release the freshly rendered page, never a reader-owned preview.
      if (canvas && canvas !== data?.[i]?.preview) canvas.width = canvas.height = 0;
    }
    // An edited page may have fewer regions than the original, including zero.
    const sourceRows = data?.[i]?.segments ?? loaded.segments ?? [];
    const rows = sourceRows.map(item => {
      const translated = item.translation?.trim();
      return {text:translated || item.text?.trim() || '', translated:!!translated};
    }).filter(row => row.text);
    if (!rows.length) {
      const width = Math.round(loaded.width || w / 2) || 1;
      const height = Math.round(loaded.height || h / 2) || 1;
      writer.page(width, height, source, null, 'q ' + width + ' 0 0 ' + height + ' 0 0 cm /Original Do Q\n');
    } else {
      await writeSpreads(writer, source, w / h, rows, {title, label:'第 ' + (i + 1) + ' 页  /  ' + total, lang:language, signal});
    }
    onProgress?.(i + 1, total);
  }
  check(signal);
  return writer.finish();
}
