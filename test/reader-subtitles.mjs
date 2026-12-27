import assert from 'node:assert/strict';
import {openSubtitles, timeline} from '../src/reader/subtitles.js';

// No browser, network, user files or translation accounts needed.
globalThis.fetch = () => { throw Error('Subtitle handling must stay local'); };
const open = (source, name = 'lesson.srt') => openSubtitles(new File([source], name));
const times = rows => rows.map(({start, end}) => [start, end]);
const first = '00:00:00,000 --> 00:00:01,200';
const raw = [
  '1', first, '<i>Welcome &amp; thanks!</i>', '',
  '2', '00:00:01,200 --> 00:00:01,560', '{\\an8}Look up.\\NSee the stars!', '',
  '3', '00:00:01,560 --> 00:00:03,000', 'One &#x1F31F; &lt; 2', ''
].join('\r\n');
const srt = await open(raw, 'intro.en.SRT');
assert.equal(srt.kind, 'subtitles');
assert.equal(srt.title, 'intro.en');
assert.equal(srt.extension, 'srt');
const section = await srt.sections[0].load();
assert.deepEqual(section.segments.map(s => s.text), ['Welcome & thanks!', 'Look up.\nSee the stars!', 'One 🌟 < 2']);
const srtData = [section];
const translation = ['欢迎！', '抬头看。\n看那些星星！', '一颗星 < 两颗星'];
section.segments.forEach((row, i) => { row.translation = translation[i]; });
const rows = timeline(srtData);
assert.deepEqual(rows, srt.timeline(srtData));
assert.deepEqual(times(rows), [[0, 1.2], [1.2, 1.56], [1.56, 3]]);
assert.deepEqual(rows.map(row => row.translation), translation);
assert.equal(rows[0].start, 0);
// A pretranslated local file must contain every cue at the original boundary
// even when projected into a 3x player clock, including the very first frame.
for (const rate of [1, 3]) {
  const observed = new Set();
  for (let wallMs = 0; wallMs < 3000 / rate; wallMs += 10) {
    const t = wallMs * rate / 1000;
    const active = rows.filter(cue => cue.start <= t && t < cue.end);
    assert.equal(active.length, 1);
    assert.equal(active[0].translation, translation[active[0].index]);
    observed.add(active[0].index);
  }
  assert.deepEqual([...observed], [0, 1, 2]);
}
const bilingual = srt.exportSubtitles(srtData, 'zh-CN', 'bilingual');
assert.ok(bilingual instanceof Blob);
assert.equal(bilingual.type, 'application/x-subrip;charset=utf-8');
assert.deepEqual([...new Uint8Array(await bilingual.slice(0,3).arrayBuffer())], [239,187,191]);
const mixed = await bilingual.text();
assert.ok(mixed.includes('<i>Welcome &amp; thanks!</i>\r\n欢迎！'));
assert.ok(mixed.includes('一颗星 &lt; 两颗星'));
assert.ok(!mixed.replaceAll('\r\n','').includes('\n'));
assert.deepEqual(times((await open(mixed)).timeline()), times(rows));
const only = await srt.exportSubtitles(srtData, 'zh-CN', 'translated').text();
assert.ok(only.includes('<i>欢迎！</i>') && only.includes('{\\an8}抬头看。'));
assert.ok(!only.includes('Welcome'));
assert.deepEqual((await open(only)).timeline().map(s => s.text), translation);
assert.equal(await srt.exportSubtitles([], 'zh-CN').text(), raw);

const vttInput = [
  'WEBVTT - Sample', 'Kind: captions', 'Language: en', '',
  'STYLE', '::cue(.red) { color: red; }', '',
  'REGION', 'id:room', '',
  'NOTE preserve this', '00:10.000 --> 00:99.000', '',
  'speaker-1', '00:02.345 --> 00:04.000 line:60% position:25% align:start',
  '<v Anna><c.red>Tomorrow</c> <00:02.700>comes.', '',
  'speaker-0', '00:00.000 --> 00:02.500', '<ruby>東京<rt>とうきょう</rt></ruby>', '',
  '00:04.000 --> 00:04.400', '<c></c>', '',
  'speaker-2', '00:04.401 --> 00:08.999', 'Last line.'
].join('\n');
const vtt = await open(vttInput, 'film.vtt');
assert.equal(vtt.extension,'vtt');
const part = await vtt.sections[0].load();
assert.deepEqual(part.segments.map(s => s.text), ['Tomorrow comes.', '東京', 'Last line.']);
assert.deepEqual(vtt.timeline().map(s => s.index), [1,0,2]);
assert.deepEqual(times(vtt.timeline()), [[0, 2.5], [2.345, 4], [4.401, 8.999]]);
part.segments[0].translation = '明天会来。';
part.segments[1].translation = '東京'; // Identical translations must not duplicate the line.
part.segments[2].translation = '<img src="x">\n\n00:08.000 --> 00:09.000\n{\u005can8}fake';
const vttBlob = vtt.exportSubtitles([part], 'zh-CN', 'bilingual');
assert.equal(vttBlob.type,'text/vtt;charset=utf-8');
const vttResult = await vttBlob.text();
assert.ok(vttResult.startsWith(vttInput.slice(0, vttInput.indexOf('comes.')+6)));
assert.ok(vttResult.includes('comes.\n明天会来。'));
assert.ok(vttResult.includes('<ruby>東京<rt>とうきょう</rt></ruby>\n\n'));
assert.ok(vttResult.includes('00:04.000 --> 00:04.400\n<c></c>'));
assert.ok(!vttResult.includes('<img') && !vttResult.includes('00:08.000 -->') && !vttResult.includes('{\\an8}'));
const reopened = await open(vttResult, 'film.zh.vtt');
assert.deepEqual(times(reopened.timeline()), times(vtt.timeline()));
assert.equal((await open(await vtt.exportSubtitles([part], 'zh-CN', 'translated').text(), 'film.zh.vtt')).timeline()[1].text, '明天会来。');

const stamp = i => '00:' + String(Math.floor(i / 60)).padStart(2,'0') + ':' + String(i % 60).padStart(2,'0') + ',000';
const large = await open(Array.from({length:161}, (_, i) =>
  [i+1, stamp(i)+' --> '+stamp(i+1), 'Line '+i].join('\n')).join('\n\n'));
assert.equal(large.sections.length, 3);
const middle = await large.sections[1].load();
assert.equal(middle.segments.length, 80);
middle.segments[0].translation = '中间一行。';
const subsets = [null, middle, null];
assert.equal(timeline(subsets).length,80);
assert.equal(large.timeline(subsets).length,161);
assert.equal(large.timeline(subsets)[80].translation, '中间一行。');
const sparse = large.timeline([null, {segments:[{translation:'只存译文。', start:0, end:2}]}]);
assert.equal(sparse.length,161);
assert.deepEqual([sparse[80].start,sparse[80].end,sparse[80].text,sparse[80].translation],[80,81,'Line 80','只存译文。']);
const partial = await open(await large.exportSubtitles(subsets, 'zh-CN', 'translated').text());
assert.equal(partial.timeline()[0].text, 'Line 0');
assert.equal(partial.timeline()[80].text, '中间一行。');
assert.equal(partial.timeline()[160].text, 'Line 160');
assert.deepEqual(times(partial.timeline()), times(large.timeline()));

const prefix = '1\n' + first + '\n';
for (const buffer of [
  Buffer.from('\uFEFF' + prefix + '你好','utf8'),
  Buffer.from('\uFEFF' + prefix + '你好','utf16le'),
  Buffer.from('\uFEFF' + prefix + '你好','utf16le').swap16(),
  Buffer.from(prefix + '你好','utf16le'),
  Buffer.concat([Buffer.from(prefix), Buffer.from([196,227,186,195])])
]) assert.equal((await open(buffer)).timeline()[0].text, '你好');
assert.equal((await open(Buffer.from(prefix+'Café','latin1'))).timeline()[0].text, 'Café');

await assert.rejects(open(''), /为空/);
await assert.rejects(open('bad text'), /时间轴/);
await assert.rejects(open('WEBVTT\n\nNOTE empty\n\n', 'no.vtt'), /没有找到/);
await assert.rejects(open(raw, 'bad.vtt'), /WEBVTT/);
await assert.rejects(open('00:00:00,999 --> 00:00:00,100\nbad'), /结束时间/);
await assert.rejects(open('00:00:00,000 --> 00:00:60,100\nbad'), /时间轴/);
await assert.rejects(open(raw + '\n4\n00:06.000 --> bad\ntext'), /时间轴/);
await assert.rejects(open(prefix+'one\n2\n'+first+'\ntwo'), /空行/);
await assert.rejects(openSubtitles({size:9*1024*1024}), /8 MB/);
await assert.rejects(open(prefix+'A'.repeat(32769)), /单条字幕/);
assert.throws(() => srt.exportSubtitles(srtData,'en','invalid'));
console.log('PASS local SRT/VTT: UTF-8, UTF-16 LE/BE, GB18030, styles, metadata, overlaps, 161 cues, partial export, 1×/3× first frame, timing roundtrip and invalid files');
