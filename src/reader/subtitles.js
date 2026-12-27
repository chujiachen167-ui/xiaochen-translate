// Preserve the original line ranges. Translation never needs identifiers,
// timestamps, speaker tags, cue settings or other file metadata.
const GROUP = 80;
const MAX_BYTES = 8 * 1024 * 1024;
const TIMING = /^((?:\d{1,5}:)?[0-5]?\d:[0-5]?\d(?:[.,]\d{1,3})?)[ \t]*-->[ \t]*((?:\d{1,5}:)?[0-5]?\d:[0-5]?\d(?:[.,]\d{1,3})?)(?:[ \t]+.*)?$/;

function decode(bytes, encoding) {
  if (encoding) return new TextDecoder(encoding, {fatal:true}).decode(bytes);
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes);
  // Even a UTF-16 file without a BOM starts with ASCII timestamps or WEBVTT.
  let even = 0, odd = 0;
  for (let i = 0; i < Math.min(64, bytes.length); i++) {
    if (bytes[i] !== 0) continue;
    if (i % 2) odd++;
    else even++;
  }
  if (odd > 6 && !even) return new TextDecoder('utf-16le').decode(bytes);
  if (even > 6 && !odd) return new TextDecoder('utf-16be').decode(bytes);
  for (const label of ['utf-8', 'gb18030', 'windows-1252']) {
    try { return new TextDecoder(label, {fatal:true}).decode(bytes); }
    catch { /* Try the next common legacy subtitle encoding. */ }
  }
  throw new Error('请将字幕另存为 UTF-8 后再打开。');
}

const entities = {amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', lrm:'\u200e', rlm:'\u200f'};
function plainText(source) {
  return source
    .replace(/<br\s*\/?>|\\N/gi, '\n')
    .replace(/<rt\b[^<>]*>[^<>]*<\/rt>/gi, '')
    .replace(/<\/?[a-z][^<>]*>|<[\d:.]+>|\{\\[^{}]*\}/gi, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|lrm|rlm|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, key) => {
      if (key[0] !== '#') return entities[key.toLowerCase()];
      const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    })
    .split('\n').map(line => line.trim()).filter(Boolean).join('\n');
}

function seconds(stamp) {
  const [clock, fraction = ''] = stamp.split(/[.,]/);
  const time = clock.split(':').reduce((sum, n) => sum * 60 + Number(n), 0);
  return (time * 1000 + Number(fraction.padEnd(3, '0'))) / 1000;
}

function parse(lines, vtt) {
  const cues = [];
  let cursor = 0;
  while (cursor < lines.length) {
    if (!lines[cursor].trim()) { cursor++; continue; }
    const first = cursor;
    while (cursor < lines.length && lines[cursor].trim()) cursor++;
    const head = lines[first].trim();
    if (vtt && (/^NOTE(?:[ \t]|$)/.test(head) || head === 'STYLE' || head === 'REGION')) continue;
    let at = first;
    if (vtt && !first) {
      // Tolerate missing blank lines between the header and first cue.
      while (at < cursor && !lines[at].includes('-->')) at++;
      if (at === cursor) continue;
    } else if (!head.includes('-->')) at++; // Optional cue identifier.
    const match = at < cursor && TIMING.exec(lines[at].trim());
    if (!match) throw new Error('第 ' + (first + 1) + ' 行附近缺少有效的字幕时间轴。');
    const start = seconds(match[1]), end = seconds(match[2]);
    if (end <= start) throw new Error('第 ' + (at + 1) + ' 行的结束时间应晚于开始时间。');
    const from = at + 1;
    for (let i = from; i < cursor; i++) {
      if (TIMING.test(lines[i].trim())) throw new Error('第 ' + (i + 1) + ' 行前的两条字幕之间需要空行。');
    }
    const source = lines.slice(from, cursor).join('\n');
    if (source.length > 32768) throw new Error('单条字幕过长，请检查空行和时间轴。');
    const text = plainText(source);
    if (!text) continue; // Leave empty and formatting-only cues untouched in the file.
    if (cues.length >= 100000) throw new Error('字幕超过 10 万条，请分开导入。');
    const index = cues.length;
    cues.push({from, to:cursor, segment:{
      text, start, end, time:match[1] + ' – ' + match[2],
      index, sectionIndex:Math.floor(index / GROUP), segmentIndex:index % GROUP
    }});
  }
  if (!cues.length) throw new Error('没有找到可翻译的字幕，请检查文件内容。');
  return cues;
}

function clean(value) {
  if (typeof value !== 'string') return '';
  // A model response cannot create a second cue or insert a blank record.
  return value.replace(/\0/g, '').split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean).join('\n');
}

function encode(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\{\\/g, '&#123;\\');
}

function translatedOnly(raw, translation) {
  // Keep a whole-cue style or speaker when there is one. Mixed inline styles
  // cannot be aligned to another language without word-level timing data.
  const lead = raw.match(/^(?:\{\\an[1-9]\}|<v(?:\.[^ <>]+)* [^<>]+>)/i)?.[0] || '';
  const rest = raw.slice(lead.length);
  const wrap = rest.match(/^(<(i|b|u|c|font|lang)\b[^<>]*>)([^<>]*)(<\/\2>)$/i);
  if (wrap) return lead + wrap[1] + translation + wrap[4];
  return lead + translation + (lead.startsWith('<') && /<\/v>$/i.test(raw) ? '</v>' : '');
}

function timelineRow(segment, edited) {
  const {start, end, text, index, sectionIndex, segmentIndex} = segment;
  return {start, end, index, sectionIndex, segmentIndex,
    text:edited?.text ?? text, translation:clean(edited?.translation)};
}

// Use document.timeline(data) to include all untranslated sections. This
// standalone helper also works on a subset of loaded sections.
export function timeline(data) {
  const rows = [];
  for (const section of data || []) {
    for (const segment of section?.segments || []) {
      if (Number.isFinite(segment?.start) && Number.isFinite(segment.end) && segment.end > segment.start) {
        rows.push(timelineRow(segment, segment));
      }
    }
  }
  return rows.sort((a, b) => a.start - b.start);
}

export async function openSubtitles(file, {encoding} = {}) {
  if (file.size > MAX_BYTES) throw new Error('字幕文件不能超过 8 MB，请分开导入。');
  const content = file.arrayBuffer ? decode(new Uint8Array(await file.arrayBuffer()), encoding) : await file.text();
  if (!content.trim() || content.includes('\0')) throw new Error('文件为空或不是有效的字幕文本。');
  const raw = content.replace(/^\uFEFF/, '').trimStart();
  const newline = raw.match(/\r\n?|\n/)?.[0] || '\n';
  const lines = raw.split(/\r\n?|\n/, 500001);
  if (lines.length > 500000) throw new Error('字幕行数过多，请分开导入。');
  const vtt = /^WEBVTT(?:[ \t]|$)/.test(lines[0]);
  if (!vtt && /\.vtt$/i.test(file.name)) throw new Error('VTT 字幕开头缺少 WEBVTT 标识。');
  const cues = parse(lines, vtt);
  const sections = [];
  for (let at = 0; at < cues.length; at += GROUP) {
    const segments = cues.slice(at, at + GROUP).map(cue => cue.segment);
    sections.push({
      label: '第 ' + (at + 1) + (segments.length === 1 ? '' : '–' + (at + segments.length)) + ' 句',
      async load() { return {segments:segments.map(s => ({...s}))}; }
    });
  }
  return {
    kind:'subtitles', extension:vtt ? 'vtt' : 'srt', title:file.name?.replace(/\.(srt|vtt)$/i, '') || '字幕',
    sections,
    timeline(data) {
      // A partially loaded or edited chapter must not shift the following
      // timecodes. Keep identifiers and both timestamps from the source file.
      return cues.map(({segment}) => {
        const current = data?.[segment.sectionIndex]?.segments?.[segment.segmentIndex];
        return timelineRow(segment, current);
      }).sort((a, b) => a.start - b.start);
    },
    exportSubtitles(data, lang, mode = 'bilingual') {
      if (!['bilingual', 'translated'].includes(mode)) throw new Error('请选择双语或仅译文字幕。');
      const output = [];
      let cursor = 0;
      for (const {from, to, segment} of cues) {
        const {sectionIndex, segmentIndex} = segment;
        const translation = clean(data?.[sectionIndex]?.segments?.[segmentIndex]?.translation);
        if (!translation || translation === segment.text) continue;
        while (cursor < from) output.push(lines[cursor++]);
        const source = lines.slice(from, to).join('\n');
        const text = encode(translation);
        const replacement = mode === 'translated' ? translatedOnly(source, text) : source + '\n' + text;
        output.push(replacement.replace(/\n/g, newline));
        cursor = to;
      }
      while (cursor < lines.length) output.push(lines[cursor++]);
      return new Blob([vtt ? '' : '\uFEFF', output.join(newline)],
        {type:(vtt ? 'text/vtt' : 'application/x-subrip') + ';charset=utf-8'});
    }
  };
}
