// Small, local ZIP reader/writer for EPUB containers. No filesystem extraction.
// Supports stored and raw DEFLATE entries. Reject unsafe paths and unsupported layouts.
const MiB = 1024 * 1024;
const MAX_ARCHIVE = 128 * MiB;
const MAX_ENTRY = 32 * MiB;
const MAX_TOTAL = 256 * MiB;
const MAX_COUNT = 4096;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const crcTable = Uint32Array.from({length:256}, (_, i) => {
  let c = i;
  for (let j=0; j<8; j++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  return c;
});
function crc32(data) {
  let crc = 0xffffffff;
  for (let i=0; i<data.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function check(valid, message = 'EPUB 压缩包结构损坏，请重新选择完整的电子书。') {
  if (!valid) throw new Error(message);
}

function pathName(bytes) {
  let path;
  try { path = decoder.decode(bytes); }
  catch { throw new Error('电子书包含非 UTF-8 文件名。'); }
  const parts = path.replace(/\/$/, '').split('/');
  check(path.length <= 1024 && !/[\\:\x00-\x1f\x7f]/.test(path) &&
    parts.every(p => p && p !== '..' && p !== '.'), '电子书包含不安全的路径。');
  return path;
}

async function inflate(entry) {
  let stream;
  try { stream = new DecompressionStream('deflate-raw'); }
  catch { throw new Error('请更新浏览器以支持电子书解压。'); }
  const reader = new Blob([entry.data]).stream().pipeThrough(stream).getReader();
  const output = new Uint8Array(entry.size);
  let offset = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      if (offset + value.length > entry.size) {
        await reader.cancel();
        throw new Error();
      }
      output.set(value,offset);
      offset += value.length;
    }
    check(offset === entry.size);
  } catch { throw new Error('电子书内文件解压失败，大小异常或内容损坏。'); }
  return output;
}

async function unpack(entry) {
  const bytes = entry.method ? await inflate(entry) : entry.data;
  check(bytes.length === entry.size && crc32(bytes) === entry.crc, '电子书内文件校验失败，内容可能损坏。');
  return bytes;
}

export async function readZip(file) {
  check(file.size <= MAX_ARCHIVE, 'EPUB 文件不能超过 128 MB。');
  check(file.size >= 22);
  const bytes = new Uint8Array(await file.arrayBuffer());
  check(bytes.length === file.size);
  const view = new DataView(bytes.buffer);
  const u16 = n => view.getUint16(n,true);
  const u32 = n => view.getUint32(n,true);
  let end = bytes.length - 22;
  const min = Math.max(0,end - 65535);
  for (;end>=min;end--) {
    if (u32(end) === 0x06054b50 && end+22+u16(end+20) === bytes.length) break;
  }
  check(end>=min);
  const count = u16(end+10);
  check(!u16(end+4) && !u16(end+6) && count === u16(end+8), '暂不支持分卷 EPUB。');
  check(count > 0 && count <= MAX_COUNT, 'EPUB 内文件过多或压缩包为空。');
  let offset = u32(end+16);
  const directory = offset;
  check(directory + u32(end+12) === end);
  let total = 0;
  const entries = new Map(), ranges = [];
  for (let i=0;i<count;i++) {
    check(offset+46 <= end && u32(offset) === 0x02014b50);
    const flags = u16(offset+8), method = u16(offset+10);
    check(!(flags & 0x41), '暂不支持加密 EPUB。');
    check(method === 0 || method === 8, '电子书采用了不支持的压缩方式。');
    const crc = u32(offset+16), packed = u32(offset+20), size = u32(offset+24);
    const length = u16(offset+28), header = u32(offset+42);
    const next = offset + 46 + length + u16(offset+30) + u16(offset+32);
    check(next<=end && !u16(offset+34) && length>0 && length<=4096);
    const name = pathName(bytes.subarray(offset+46,offset+46+length));
    check(!entries.has(name), 'EPUB 内存在重复文件名。');
    total += size;
    check(size <= MAX_ENTRY && total <= MAX_TOTAL, 'EPUB 解压后过大，请拆分后重试。');
    check(header+30 <= directory && u32(header) === 0x04034b50 &&
      u16(header+6) === flags && u16(header+8) === method && u16(header+26) === length);
    const start = header + 30 + length + u16(header+28);
    check(start+packed <= directory && (method || packed === size));
    check(pathName(bytes.subarray(header+30,header+30+length)) === name);
    if (!(flags & 8)) {
      check(u32(header+14) === crc && u32(header+18) === packed && u32(header+22) === size);
    }
    ranges.push([header,start+packed]);
    const entry = {method, crc, size, data:bytes.subarray(start,start+packed)};
    entry.bytes = () => unpack(entry);
    entries.set(name,entry);
    offset=next;
  }
  check(offset === end);
  ranges.sort((a,b)=>a[0]-b[0]);
  for (let i=1;i<ranges.length;i++) check(ranges[i][0] >= ranges[i-1][1]);
  return entries;
}

// Untouched assets keep their compressed bytes, so cover images and embedded fonts
// do not need to be expanded into memory during a partial-book export.
async function pack(value, store) {
  if (typeof value !== 'string' && !(value instanceof Uint8Array)) return value;
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  let data = bytes;
  if (!store && bytes.length > 96) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    if (compressed.length < bytes.length) data = compressed;
  }
  return {size:bytes.length,method:data === bytes ? 0 : 8,crc:crc32(bytes),data};
}

export async function writeZip(files, type = 'application/epub+zip') {
  check(files.size && files.size <= MAX_COUNT);
  const parts = [], directory = [];
  let offset=0, centralSize=0, total=0;
  for (const [name,value] of files) {
    const path=encoder.encode(name);
    check(pathName(path) === name);
    const {size,method,crc,data}=await pack(value, name === 'mimetype');
    total+=size;
    check(size <= MAX_ENTRY && total <= MAX_TOTAL, '双语电子书过大，请减少翻译章节后重试。');
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0,0x04034b50,true);
    local.setUint16(4,20,true);
    local.setUint16(6,0x800,true);
    local.setUint16(8,method,true);
    local.setUint16(12,0x21,true); // 1980-01-01
    local.setUint32(14,crc,true);
    local.setUint32(18,data.length,true);
    local.setUint32(22,size,true);
    local.setUint16(26,path.length,true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0,0x02014b50,true);
    central.setUint16(4,20,true);
    new Uint8Array(central.buffer,6,26).set(new Uint8Array(local.buffer,4));
    central.setUint32(42,offset,true);
    parts.push(local,path,data);
    directory.push(central,path);
    offset+=30+path.length+data.length;
    centralSize+=46+path.length;
  }
  check(offset+centralSize+22<=MAX_ARCHIVE, '导出文件超过 128 MB，请减少翻译章节。');
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,files.size,true);
  end.setUint16(10,files.size,true);
  end.setUint32(12,centralSize,true);
  end.setUint32(16,offset,true);
  return new Blob([...parts,...directory,end],{type});
}
