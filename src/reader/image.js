// Shared by file reading and the in-page image translator.
import {detectColumns,smallPrint} from './manga.js';
const LANGUAGES = new Set(['eng','jpn','jpn_vert','chi_sim']);
// Retain local stroke data across row spreads, never in JSON or message payloads.
const balloonMask=Symbol('balloonMask');
const MAX_IMAGE = 24_000_000;
const MAX_EDGE = 16384;
const MAX_SCAN = 7_900_000;

function checkSize(width, height) {
  if (!width || !height) throw new Error('无法读取图片尺寸。');
  if (width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_IMAGE) {
    throw new Error('图片过大，请裁成不超过 2400 万像素、单边不超过 16384 像素的小图。');
  }
}

// Reject unsupported input (especially SVG) and excessive dimensions before allocating a canvas.
async function checkImage(file) {
  if (!file?.size || file.size > 40 * 1024 * 1024) throw new Error('请选择不超过 40 MB 的非空图片。');
  const h = new DataView(await file.slice(0, 1024 * 1024).arrayBuffer());
  if (h.byteLength >= 30) {
    const type = h.getUint32(0);
    if (type === 0x89504e47) return checkSize(h.getUint32(16), h.getUint32(20));
    if (h.getUint16(0) === 0x424d) {
      if (h.getUint32(14,true) === 12) return checkSize(h.getUint16(18,true), h.getUint16(20,true));
      return checkSize(h.getUint32(18,true), Math.abs(h.getInt32(22,true)));
    }
    if (type === 0x52494646 && h.getUint32(8) === 0x57454250) {
      const vp = h.getUint32(12);
      if (vp === 0x56503858) return checkSize(1 + (h.getUint32(23,true) >>> 8), 1 + (h.getUint32(26,true) >>> 8));
      if (vp === 0x56503820) return checkSize(h.getUint16(26,true) & 16383, h.getUint16(28,true) & 16383);
      const dimensions = h.getUint32(21, true);
      if (vp === 0x5650384c) return checkSize(1 + (dimensions & 16383), 1 + ((dimensions >>> 14) & 16383));
    }
    if (h.getUint16(0) === 0xffd8) {
      let p = 2;
      while (p + 8 < h.byteLength && h.getUint8(p++) === 255) {
        const marker = h.getUint8(p++);
        if (marker === 255) { p--; continue; }
        if (marker >= 192 && marker <= 207 && ![196,200,204].includes(marker)) {
          return checkSize(h.getUint16(p+5), h.getUint16(p+3));
        }
        const byteCount = h.getUint16(p);
        if (byteCount < 2) break;
        p += byteCount;
      }
    }
  }
  throw new Error('无法读取图片，请使用 PNG、JPEG、WebP 或 BMP 格式。');
}

function canvasOf(width,height) {
  checkSize(width,height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export async function openImage(file) {
  await checkImage(file);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('图片内容损坏或格式不受支持，请换一张图片。');
  }
  let canvas;
  try {
    canvas = canvasOf(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  return {
    kind:'image',
    title: file.name || '图片',
    sections: [{
      label:'原图',
      async load() {
        if (!canvas) throw new Error('图片已关闭，请重新导入。');
        return {segments:[],preview:canvas};
      }
    }],
    dispose() {
      if (canvas) canvas.width = canvas.height = 0;
      canvas = null;
    }
  };
}

function pixelsOf(canvas, box) {
  const {x,y,w,h} = box || {x:0,y:0,w:1,h:1};
  if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  const left = Math.max(0,Math.round(x*canvas.width));
  const top = Math.max(0,Math.round(y*canvas.height));
  const right = Math.min(canvas.width,Math.round((x+w)*canvas.width));
  const bottom = Math.min(canvas.height,Math.round((y+h)*canvas.height));
  if (left >= right || top >= bottom) return null;
  return {left,top,width:right-left,height:bottom-top};
}

function localScan(job, onProgress, signal) {
  const worker = new Worker(new URL('./vendor/ocr-worker.js', import.meta.url));
  let timer;
  let cancel;
  return new Promise((resolve,reject) => {
    cancel = () => reject(new DOMException('已取消识别','AbortError'));
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort',cancel,{once:true});
    timer = setTimeout(() => reject(new Error('识别超时，请缩小识别范围。')),60000);
    worker.onerror = () => reject(new Error('本地识别组件无法加载，请检查插件安装是否完整。'));
    worker.onmessage = ({data}) => {
      if (data.error) reject(new Error(data.error));
      else if (typeof data.tsv === 'string' || Array.isArray(data.tsv)) resolve(data.tsv);
      else if (Number.isFinite(data.progress)) onProgress(data.progress);
    };
    worker.postMessage(job,(job.jobs || [job]).map(j=>j.rgba.buffer));
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
    worker.terminate();
  });
}

// Tesseract TSV level 5 holds a word, its line id, confidence and rectangle.
// Join adjacent lines within a bubble, never across a wide gutter.
function rows(tsv, language, selected, width, height) {
  const lines = new Map();
  for (const row of tsv.split('\n')) {
    if (!row.startsWith('5\t')) continue;
    const cells = row.split('\t');
    const [x,y,w,h,confidence] = cells.slice(6,11).map(Number);
    const text = cells.slice(11).join(' ').trim();
    if (!text || w <= 0 || h <= 0 || !Number.isFinite(confidence)) continue;
    // Curved speech-bubble borders enter a crop through its corners. Do not
    // turn these clipped fragments into low-confidence letters or slashes.
    if (selected && confidence < 75 && (x < 2 || x+w > width-2) && (y < 2 || y+h > height-2)) continue;
    const id = cells.slice(1,5).join('-');
    if (!lines.has(id)) lines.set(id,{left:x,top:y,right:x+w,bottom:y+h,confidence:0,words:[],scores:[]});
    const line = lines.get(id);
    line.left = Math.min(line.left,x);
    line.top = Math.min(line.top,y);
    line.right = Math.max(line.right,x+w);
    line.bottom = Math.max(line.bottom,y+h);
    line.confidence = Math.max(line.confidence,confidence);
    line.words.push(text);
    if(/[a-z]/i.test(text)) {
      line.scores.push(confidence);
      if(confidence>=75){
        line.strongTop=Math.min(line.strongTop??y,y);
        line.strongBottom=Math.max(line.strongBottom??y+h,y+h);
      }
    }
  }
  const joiner = language === 'eng' ? ' ' : '';
  return [...lines.values()].map(line => ({
    ...line, text:line.words.join(joiner)
  })).filter(line => /[\p{L}\p{N}]/u.test(line.text) && (selected || line.confidence >= 25));
}

function bubbles(lines, language, pageArea=0) {
  if (language === 'jpn_vert') return lines.sort((a,b) => b.right-a.right || a.top-b.top);
  const groups = [];
  for (const line of lines.sort((a,b) => a.top-b.top || a.left-b.left)) {
    const height = line.bottom - line.top;
    const center = (line.left + line.right)/2;
    const group = groups.findLast(g => {
      const gap = line.top - g.bottom;
      const overlap = Math.min(g.right,line.right)-Math.max(g.left,line.left);
      const align = Math.min(Math.abs(g.left-line.left),Math.abs((g.left+g.right)/2-center));
      const area=(Math.max(g.right,line.right)-Math.min(g.left,line.left))*(Math.max(g.bottom,line.bottom)-g.top);
      if(pageArea && area>pageArea*.145)return false;
      const space=pageArea?Math.min(height,g.lastHeight)*.69:height;
      return gap >= -height*0.18 && gap < space && overlap > 0 && align < height*1.5 &&
        g.lastHeight > height*0.52 && g.lastHeight < height*1.9;
    });
    if (!group) groups.push({...line,lastHeight:height});
    else {
      group.text += (language === 'eng' ? ' ' : '') + line.text;
      group.left = Math.min(group.left,line.left);
      group.right = Math.max(group.right,line.right);
      group.bottom = line.bottom;
      group.lastHeight = height;
    }
  }
  return groups;
}

async function readColumns(canvas,groups,onProgress,signal,auto=false) {
  const jobs=[],prepared=[];
  let pixels=0;
  scan:for(const group of groups) {
    const start=jobs.length;
    for(const col of group.cols) {
      const rect=pixelsOf(canvas,{...col,h:col.suffix==='…'?col.h:col.readH});
      const side=Math.min(128,Math.max(40,Math.round(rect.width*1.8)));
      const scale=Math.min(3,side/rect.width,1800/rect.height);
      const w=Math.round(rect.width*scale),h=Math.round(rect.height*scale);
      const border=Math.round(w*.28);
      const width=w+2*border,height=h+2*border;
      if (w<5 || h<8 || jobs.length>=80 || (pixels+=width*height)>MAX_SCAN){
        // A page of spurious columns must not exhaust the English pass.
        if(auto){jobs.length=start;break scan;}
        throw new Error('这一页的对白太多，请框选一部分识别。');
      }
      const strip=canvasOf(width,height);
      const ctx=strip.getContext('2d',{willReadFrequently:true});
      ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);
      ctx.imageSmoothingQuality='high';
      ctx.drawImage(canvas,rect.left,rect.top,rect.width,rect.height,border,border,w,h);
      const rgba=ctx.getImageData(0,0,width,height).data;
      strip.width=strip.height=0;
      jobs.push({width,height,rgba});
    }
    prepared.push(group);
  }
  if(!jobs.length)return [];
  onProgress?.(0);
  const data=await localScan({language:'jpn_vert',jobs},p=>onProgress?.(p),signal);
  let i=0;
  const result=[];
  for (const group of prepared) {
    const columns=group.cols.map(col=>{
      const j=i++, job=jobs[j];
      const lines=rows(data[j],'jpn_vert',true,job.width,job.height);
      const text=lines.map(l=>l.text).join('').replace(/\s+/g,'');
      const uncertain=data[j].split('\n').some(line=>{
        const part=line.split('\t');
        return part[0]==='5' && +part[10]<30 && /\p{Script=Han}/u.test(part[11]);
      });
      return {uncertain,text:col.suffix==='…'?text.replace(/[.…:：⋮]+$/u,'')+'…':text+col.suffix,score:Math.max(0,...lines.map(l=>l.confidence))};
    });
    const text=columns.map(c=>c.text).join('');
    const kana=/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu;
    if (!columns.every(c=>c.text) || (text.match(kana)||[]).length<Math.max(2,Array.from(text).length*.4) ||
        Math.max(...columns.map(c=>c.score))<24) continue;
    // A column of horizontal words can look like a single enormous kanji.
    // Its decoded character count cannot physically fit the measured em.
    if(auto && columns.some((c,i)=>{
      const col=group.cols[i],cells=col.h*canvas.height/(col.em*canvas.width);
      return (c.text.match(kana)||[]).length>cells*1.85+1;
    }))continue;
    result.push({text,...group,vertical:true,uncertain:columns.some(c=>c.uncertain)});
  }
  onProgress?.(1);
  return result;
}

async function missingEnglish(canvas,areas,items,signal) {
  const jobs=[],boxes=[];
  let pixels=0;
  for(const box of areas) {
    if(items.some(({box:b})=>b.x<box.x+box.w && b.x+b.w>box.x && b.y<box.y+box.h && b.y+b.h>box.y))continue;
    const rect=pixelsOf(canvas,box);
    if(!rect)continue;
    const scale=Math.min(2,950/rect.width,640/rect.height);
    const w=Math.round(rect.width*scale),h=Math.round(rect.height*scale);
    if(w<18 || h<8)continue;
    const margin=Math.min(48,Math.max(12,Math.ceil(h*.4)));
    const width=w+2*margin,height=h+2*margin;
    if((pixels+=width*height)>MAX_SCAN)break;
    const crop=canvasOf(width,height);
    const ctx=crop.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='white';ctx.fillRect(0,0,width,height);
    ctx.drawImage(canvas,rect.left,rect.top,rect.width,rect.height,margin,margin,w,h);
    jobs.push({width,height,rgba:ctx.getImageData(0,0,width,height).data});
    boxes.push(box);
    crop.width=crop.height=0;
  }
  if(!jobs.length)return items;
  signal?.throwIfAborted();
  const data=await localScan({language:'eng',jobs,selected:true},()=>{},signal);
  for(const [i,tsv] of data.entries()){
    const lines=rows(tsv,'eng',true,jobs[i].width,jobs[i].height);
    const text=lines.map(line=>line.text).join(' ').trim();
    if(!lines.length || lines.some(line=>line.confidence<60) ||
       (text.match(/[a-z]/gi)||[]).length<Math.max(3,text.length*.48))continue;
    items.push({text,box:boxes[i]});
  }
  return items.sort((a,b)=>a.box.y-b.box.y || a.box.x-b.box.x);
}

// Maximise concentration along text baselines. This rotates the OCR crop
// only. The erasure mask and the translated lines stay in image coordinates.
function analyseBalloon({width:w,height:h,strokes}) {
  const points=[],xs=new Uint16Array(w);
  for(let n=0;n<strokes.length;n++)if(strokes[n]){
    points.push(n);xs[n%w]++;
  }
  const hist=new Uint16Array(h+w+4);
  let best=-1,slope=0;
  for(let k=-13;k<=13;k++){
    const tilt=k/50;
    hist.fill(0);
    for(const n of points)hist[Math.round(((n/w)|0)+w/2-(n%w-w/2)*tilt)]++;
    let score=0;
    for(let j=1;j<hist.length;j++)score+=hist[j]*(hist[j]+hist[j-1]);
    if(score>best){best=score;slope=tilt;}
  }
  // A separate final stem and dot are often dropped by single-word OCR.
  // Only peel them off when they occupy a distinct column on a single line.
  let split=w-1;
  while(split>0 && xs[split-1])split--;
  if(split>w*.64 && split<w-1 && w>h*1.6){
    const bands=new Uint16Array(h+w+3);
    for(const n of points)if(n%w>=split)bands[Math.round(((n/w)|0)+w/2-(n%w)*slope)]++;
    let first=bands.findIndex(v=>v),last=bands.findLastIndex(v=>v),dot=last;
    while(dot>first && bands[dot-1])dot--;
    let end=dot-1;
    while(end>first && !bands[end])end--;
    const em=last-first+1;
    if(em>=h*.5 && last-dot<em*.24 && dot-end>=2 && end-first>em*.54 && dot-end<em*.35) {
      if(w-split<em*.23)return {slope,split,suffix:'!'};
      const upper=bands.slice(first,first+Math.floor(em*.46));
      if(w-split>em*.32 && w-split<em*.95 && Math.max(...upper)>em*.32)
        return {slope,split,suffix:'?'};
    }
  }
  return {slope,split:w,suffix:''};
}

async function readBalloons(items,areas,signal) {
  const jobs=[],variants=[];
  let pixels=0;
  for(const area of areas) {
    const {width:w,height:h,strokes}=area;
    const {slope,split,suffix}=analyseBalloon(area);
    const strip=canvasOf(w,h),ctx=strip.getContext('2d');
    const pic=ctx.createImageData(w,h);
    pic.data.fill(255);
    for(let n=0;n<strokes.length;n++)if(strokes[n] && n%w<split){
      const j=n*4;
      pic.data[j]=pic.data[j+1]=pic.data[j+2]=255-strokes[n]*1.28;
    }
    ctx.putImageData(pic,0,0);
    const variantsForArea=Math.abs(slope)>=.04?[[1.5,0],[1.45,-.2],[1.45,.2]]:[[1.5,0],[1,0]];
    for(const [scale,shear] of variantsForArea){
      const pad=Math.max(28,Math.ceil(scale*(Math.abs(shear)*h+.04*w)));
      const width=Math.round(w*scale)+pad*2,height=Math.round((h+Math.abs(slope)*w)*scale)+pad*2;
      if(pixels+width*height>3200000)break;
      pixels+=width*height;
      const crop=canvasOf(width,height),g=crop.getContext('2d');
      g.fillStyle='white';g.fillRect(0,0,width,height);
      g.imageSmoothingQuality='high';
      g.translate(width/2,height/2);g.rotate(-Math.atan(slope));
      if(shear)g.transform(1.08,0,shear,1,0,0);
      g.drawImage(strip,-w*scale/2,-h*scale/2,w*scale,h*scale);
      jobs.push({width,height,rgba:g.getImageData(0,0,width,height).data});
      variants.push({area,suffix});
      crop.width=crop.height=0;
    }
    strip.width=strip.height=0;
  }
  if(!jobs.length)return items;
  signal?.throwIfAborted();
  const data=await localScan({language:'eng',jobs,selected:true},()=>{},signal);
  const best=new Map(),agreements=new Map();
  for(const [i,tsv] of data.entries()){
    const {area,suffix}=variants[i];
    const lines=rows(tsv,'eng',true,jobs[i].width,jobs[i].height);
    let text=lines.map(l=>l.text).join(' ').trim();
    const scores=lines.flatMap(l=>l.scores);
    const letters=(text.match(/[a-z]/ig)||[]).length;
    if(!scores.length || letters<Math.max(2,text.length*.53) || text.length>260)continue;
    const weakest=Math.min(...scores),mean=scores.reduce((a,b)=>a+b,0)/scores.length;
    // A lone vertical stroke in otherwise uppercase English dialogue often
    // represents the pronoun I. Prefer a variant which actually read it.
    const stem=/(?:^|\s)\|(?=\s[A-Z])/.test(text) && !/[a-z0-9]/.test(text);
    const score=mean*.8+weakest*.2-(stem?3:0);
    if(stem)text=text.replace(/(^|\s)\|(?=\s[A-Z])/g,'$1I');
    if(suffix)text=text.replace(/[.!?]+$/,'')+suffix;
    if(weakest>=35 && score>=(letters<4?80:71)){
      const prior=best.get(area);
      const variant={text,score,weakest,stem};
      // A second scan can mistake the very same isolated stroke for "1".
      // Keep numbers intact unless the complete alternate reading agrees.
      if(prior && stem!==prior.stem) {
        const bar=stem?variant:prior,other=stem?prior:variant;
        if(other.text!==bar.text && other.text.replace(/(^|\s)1(?=\s[A-Z])/g,'$1I')===bar.text){
          best.set(area,bar);
          continue;
        }
      }
      if(score>(prior?.score||0))best.set(area,variant);
    }else if(lines.length>=2 && letters>=10 && weakest>=30 && score>=58 && mean>=60){
      // Two crop variants can agree on all the letters while disagreeing
      // about word breaks. Require the same line boundaries and punctuation.
      const key=lines.map(l=>l.text.replace(/\s/g,'')).join('\n');
      const prior=agreements.get(area);
      if(prior?.key===key && !best.has(area))
        best.set(area,{text:text.length>=prior.text.length?text:prior.text,score,weakest});
      agreements.set(area,{key,text});
    }
  }
  const result=items.slice();
  for(const area of new Set(variants.map(v=>v.area))){
    const a=area.box,choice=best.get(area);
    const matches=result.filter(({box:b})=>sameRegion(a,b));
    if(!choice){
      for(const row of matches)if(row.box.w*row.box.h<a.w*a.h*.61)row.compareOnly=row.uncertain=true;
      continue;
    }
    if(matches.length===1 && matches[0].text.length>choice.text.length*1.45 &&
       matches[0].box.w*matches[0].box.h>a.w*a.h*.76)continue;
    for(const row of matches)result.splice(result.indexOf(row),1);
    result.push({text:choice.text,box:a,[balloonMask]:area,uncertain:!!choice.stem || choice.score<80 || choice.weakest<55});
  }
  return result.sort((a,b)=>a.box.y-b.box.y || a.box.x-b.box.x);
}

function sameRegion(a,b) {
  const overlap=Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
    Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
  return overlap>.42*Math.min(a.w*a.h,b.w*b.h);
}

// OCR centred dialogue as paragraphs. The sparse pass can split a sentence
// into individual words, drop a short final line, or join two adjacent bubbles.
async function readDialogue(canvas,areas,items,signal) {
  const jobs=[],sources=[],choices=new Map();
  let pixels=0;
  for(let pass=0;pass<3;pass++)for(const area of areas) {
    const aim=(area.count===1?[30,25,46]:[30,21])[pass];
    if(!aim || jobs.length>=80)continue;
    const job=detailCrop(canvas,{box:area.box,em:area.em*canvas.width,plain:true,aim});
    if(!job || pixels+job.width*job.height>MAX_SCAN)continue;
    pixels+=job.width*job.height;
    jobs.push(job);sources.push(area);
  }
  if(!jobs.length)return items;
  signal?.throwIfAborted();
  const batch=await localScan({language:'eng',selected:true,jobs},()=>{},signal);
  for(const [i,tsv] of batch.entries()) {
    const area=sources[i],job=jobs[i];
    const lines=rows(tsv,'eng',true,job.width,job.height);
    if(!lines.length || lines.length>area.count || lines.length<area.count-1)continue;
    const text=lines.map(l=>l.text).join(' ').trim();
    const letters=(text.match(/[a-z]/ig)||[]).length;
    const scores=lines.flatMap(l=>l.scores);
    const mean=scores.reduce((a,b)=>a+b,0)/scores.length;
    if(!scores.length || letters<Math.max(2,text.length*.48,lines.length*1.7) ||
        text.length>400 || mean<48 || /([\p{L}\p{N}])\1{5}/u.test(text))continue;
    const weakest=Math.min(...scores);
    const tail=(area.last.y-area.box.y)/area.box.h;
    const lost=lines.length<area.count && lines.at(-1).bottom<job.height*tail;
    if(lines.length<area.count && !lost)continue;
    if(!choices.has(area))choices.set(area,[]);
    choices.get(area).push({text,mean,weakest,lost,score:mean-.12*(mean-weakest)});
  }
  const candidates=[],tails=[],retry=[];
  for(const [area,variants] of choices){
    const best=variants.sort((a,b)=>Number(a.lost)-Number(b.lost) || b.score-a.score)[0];
    if(area.count===1) {
      // Short exclamations near a sloped outline need independent agreement.
      const key=best.text.replace(/!+$/,'!');
      const same=variants.filter(v=>v.text.replace(/!+$/,'!')===key);
      if(best.score<83 && !(best.score>=60 && same.length>=2 && /^[A-Z]{2,8}!+$/.test(best.text)))continue;
      if(same.length>1)best.text=same.sort((a,b)=>b.text.length-a.text.length)[0].text;
    }else if(best.mean<75 || best.score<68 || best.text.length<6)continue;
    if(best.lost) {
      if(tails.length>=20)continue;
      const start=tails.length;
      for(const aim of [24,32]){
        const job=detailCrop(canvas,{box:area.last,em:area.em*canvas.width,plain:true,aim,tight:true});
        if(!job || pixels+job.width*job.height>MAX_SCAN)continue;
        pixels+=job.width*job.height;
        tails.push(job);
      }
      if(tails.length>start)retry.push({best,area,start,end:tails.length});
    }else candidates.push({best,area});
  }
  if(tails.length){
    const again=await localScan({language:'eng',selected:true,singleLine:true,jobs:tails},()=>{},signal);
    for(const {best,area,start,end} of retry){
      const lines=again.slice(start,end).map((tsv,i)=>{
        const job=tails[start+i];
        return rows(tsv,'eng',true,job.width,job.height)[0];
      }).filter(Boolean).sort((a,b)=>b.confidence-a.confidence);
      const line=lines[0];
      if(!line || line.confidence<50 || (line.confidence<70 && line.text!==lines[1]?.text) ||
         !/[a-z0-9]/i.test(line.text))continue;
      best.text+=' '+line.text;
      best.weakest=Math.min(best.weakest,line.confidence);
      candidates.push({best,area});
    }
  }
  const result=items.slice();
  for(const {best,area} of candidates) {
    const matches=result.filter(r=>sameRegion(area.box,r.box));
    if(matches.some(r=>r.vertical && !r.uncertain && (area.count<3 || best.mean<87)))continue;
    if(matches.some(r=>!r.vertical && r.text.length>best.text.length*1.32 &&
        r.box.w*r.box.h>area.box.w*area.box.h*.8))continue;
    const prior=matches.find(r=>!r.vertical && r.text.replace(/['’]/g,'')===best.text.replace(/['’]/g,''));
    if(prior && prior.text.length>best.text.length)best.text=prior.text;
    // A lone stem before a first-person auxiliary in uppercase dialogue is
    // often read as a digit. Leave quantities, serial numbers and dates alone.
    if(area.count>1 && !/[a-z]/.test(best.text)){
      best.text=best.text.replace(/(^|[,.!?]\s)[1|](?=\s(?:AM|WAS|HAVE|HAD|WILL|WOULD|CAN|COULD|SHOULD|DID|DO|WON'T|DON'T|CAN'T)\b)/g,'$1I')
        .replace(/\b(DON|DIDN|DOESN|ISN|AREN|WASN|WEREN|HASN|HAVEN|HADN|COULDN|WOULDN|SHOULDN|MUSTN)T\b/g,"$1'T")
        .replace(/\b(I|YOU|WE|THEY|HE|SHE|IT) (CAN|WON)T\b/g,"$1 $2'T");
    }
    for(const row of matches)result.splice(result.indexOf(row),1);
    result.push({box:area.box,text:best.text,uncertain:best.mean<80 || best.weakest<48});
  }
  return result.sort((a,b)=>a.box.y-b.box.y || a.box.x-b.box.x);
}

async function recognizeMain(canvas, {language='eng',box,onProgress,signal,details}) {
  signal?.throwIfAborted();
  const areas=[],flat=details && !box?[]:null,dialogue=flat?[]:null;
  let vertical=[];
  if (language==='jpn_vert' || language==='auto') {
    const groups=detectColumns(canvas,language==='auto' && !box?areas:null,language==='auto'?flat:null,
      language==='auto'?dialogue:null).filter(({box:b})=>{
      if (!box) return true;
      const x=b.x+b.w/2,y=b.y+b.h/2;
      return x>=box.x && x<=box.x+box.w && y>=box.y && y<=box.y+box.h;
    });
    if (groups.length) {
      vertical=await readColumns(canvas,groups,onProgress,signal,language==='auto' && !!dialogue);
      if(language==='jpn_vert' || vertical.length && !dialogue)return vertical;
      // For an auto-scanned image, a vertical reading is local evidence.
      // Continue looking for horizontal dialogue in the rest of the page.
    }
    if (!box && language==='jpn_vert') return [];
  }
  const auto=language==='auto';
  if (auto) language=box && box.h*canvas.height>box.w*canvas.width*1.9?'jpn_vert':'eng';
  if (!LANGUAGES.has(language)) throw new Error('暂不支持该识别语言。');
  signal?.throwIfAborted();
  const crop = pixelsOf(canvas,box);
  if (!crop || crop.width < 8 || crop.height < 8) throw new Error('选区太小，请框住完整的文字。');
  const {left,top,width,height} = crop;
  // Enlarging already detailed CJK glyphs blurs small strokes. Latin text
  // benefits more from upscaling, especially in a cropped speech bubble.
  const targetEdge = language === 'eng' ? 1800 : 840;
  const english=details && !box && language==='eng';
  const scale = Math.min(english && Math.max(width,height)<620?1.5:2.5,Math.max(1,targetEdge/Math.max(width,height)),
    Math.sqrt(MAX_SCAN/(width*height)),MAX_EDGE/Math.max(width,height));
  const scan = canvasOf(Math.round(width*scale),Math.round(height*scale));
  const ctx = scan.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle = 'white';
  ctx.fillRect(0,0,scan.width,scan.height);
  ctx.drawImage(canvas,left,top,width,height,0,0,scan.width,scan.height);
  const rgba = ctx.getImageData(0,0,scan.width,scan.height).data;
  const sw = scan.width, sh = scan.height;
  scan.width = scan.height = 0;
  let last = 0;
  onProgress?.(0);
  const tsv = await localScan({language,width:sw,height:sh,rgba,selected:!!box}, p => {
    const next = Math.min(0.99,p);
    if (next > last) onProgress?.(last=next);
  }, signal);
  let lines = rows(tsv,language,!!box,sw,sh);
  onProgress?.(1);
  if (box) {
    if (!lines.length) return [];
    const text = lines.map(line=>line.text).join(language==='eng' ? ' ' : '');
    return [{text,box:{x:left/canvas.width,y:top/canvas.height,w:width/canvas.width,h:height/canvas.height}}];
  }
  if(english) {
    // Reject isolated drawing fragments before they can merge into and
    // invalidate a real speech balloon. Never loosen this for explicit English.
    lines=lines.filter(l=>{
      const count=(l.text.match(/[a-z]/ig)||[]).length;
      const mean=l.scores.reduce((a,b)=>a+b,0)/l.scores.length;
      if(vertical.length && (mean<76 || /[=|<>{}~\\]/.test(l.text) || count<4 && mean<91))return false;
      // Two or three strokes on a face can look like capital letters to
      // sparse page OCR. Short words need a strong read or a verified crop.
      return count>=2 && count>=l.text.length*.45 && l.confidence>=(count<=3?83:55) &&
        (mean>=50 || l.confidence>=90 && count>5) && l.bottom-l.top<sh*.32;
    });
    await retryWeakLines(canvas,lines,sw,sh,signal);
  }
  const items=bubbles(lines,language,english?sw*sh:0).filter(line=>{
    if(!auto && !english)return true;
    const fraction=(line.right-line.left)*(line.bottom-line.top)/(sw*sh);
    return line.confidence>=56 && fraction<.15 && (line.text.match(/[a-z]/gi)||[]).length>=(line.confidence>=85?2:3);
  }).map(line => {
    const thin=details && (line.bottom-line.top)/scale<=18 && line.right-line.left>=2*(line.bottom-line.top);
    const pad = Math.max(thin?Math.ceil(3.5*scale):2,Math.min(line.right-line.left,line.bottom-line.top)*0.09);
    const x = Math.max(0,(line.left-pad)/sw);
    const y = Math.max(0,(line.top-pad)/sh);
    return {text:line.text,detail:thin,box:{x,y,w:Math.min(1,(line.right+pad)/sw)-x,h:Math.min(1,(line.bottom+pad)/sh)-y}};
  });
  if(language==='eng' && !box){
    if(!auto && (details || !items.length))detectColumns(canvas,areas,flat,dialogue);
    if(vertical.length){
      for(let i=items.length-1;i>=0;i--)
        if(vertical.some(r=>sameRegion(r.box,items[i].box)))items.splice(i,1);
      items.unshift(...vertical);
    }
    if(areas.length)await missingEnglish(canvas,areas,items,signal);
    let result=items;
    if(flat?.length) {
      try {result=await readBalloons(items,flat.filter(a=>!vertical.some(r=>sameRegion(a.box,r.box))),signal);}
      catch(e){if(signal?.aborted || !items.length)throw e;}
    }
    if(dialogue?.length){
      try {return await readDialogue(canvas,dialogue,result,signal);}
      catch(e){if(signal?.aborted || !result.length)throw e;}
    }
    return result;
  }
  return items;
}

// A missed word may be surrounded by high-confidence words on the same line.
// Re-read just that line with clear margins and require a stronger result.
async function retryWeakLines(canvas,lines,sw,sh,signal) {
  const candidates=[],jobs=[];
  let pixels=0;
  for(const l of lines){
    if(!l.scores.some(v=>v<55) || l.scores.length<2)continue;
    const top=l.strongTop??l.top, bottom=l.strongBottom??l.bottom;
    const em=(bottom-top)*canvas.height/sh;
    if(em<7 || em>48)continue;
    const pad=Math.round((bottom-top)*.24);
    const box={x:(l.left-pad)/sw,y:(top-pad)/sh,w:(l.right-l.left+2*pad)/sw,h:(bottom-top+2*pad)/sh};
    const job=detailCrop(canvas,{box,em,plain:true});
    if(!job || (pixels+=job.width*job.height)>1400000 || jobs.length===10)break;
    candidates.push(l);jobs.push(job);
  }
  if(!jobs.length)return;
  const batch=await localScan({language:'eng',jobs,selected:true},()=>{},signal);
  batch.forEach((tsv,i)=>{
    const l=candidates[i],result=rows(tsv,'eng',true,jobs[i].width,jobs[i].height);
    const fresh=result[0];
    if(result.length!==1 || fresh.scores.length!==l.scores.length ||
        Math.min(...fresh.scores)<55 || fresh.scores.reduce((a,b)=>a+b,0)<l.scores.reduce((a,b)=>a+b,0)+12)return;
    if(fresh.words.some((w,k)=>w.toLowerCase()===l.words[k]?.toLowerCase())){
      l.text=fresh.text;
      l.top=l.strongTop??l.top;l.bottom=l.strongBottom??l.bottom;
    }
  });
}

function detailCrop(canvas,area) {
  const rect=pixelsOf(canvas,area.box);
  if(!rect)return null;
  // Strong sharpening merges the thin interior strokes of small kanji.
  const factor=Math.min(4,(area.aim || (area.vertical||area.plain?24:42))/area.em,1650/Math.max(rect.width,rect.height));
  const w=Math.round(rect.width*factor),h=Math.round(rect.height*factor),pad=area.tight?3:area.aim?20:18;
  const width=w+pad*2,height=h+pad*2;
  const crop=canvasOf(width,height);
  const ctx=crop.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='white';ctx.fillRect(0,0,width,height);
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(canvas,rect.left,rect.top,rect.width,rect.height,pad,pad,w,h);
  const rgba=ctx.getImageData(0,0,width,height).data;
  crop.width=crop.height=0;
  for(let y=pad;y<pad+h;y++)for(let x=pad;x<pad+w;x++){
    const n=4*(y*width+x);
    const gray=(77*rgba[n]+150*rgba[n+1]+29*rgba[n+2])>>8;
    rgba[n]=rgba[n+1]=rgba[n+2]=((area.invert?255-gray:gray)-128)*(area.vertical||area.plain?1:1.42)+128;
  }
  return {width,height,rgba};
}

// For a slanted handwritten Japanese aside, try the independent vertical
// recognizer on upright, separated cells. Never move their display positions.
function stackKana(canvas,a,slant=0){
  if(a.invert || a.noise>.05 || a.em>36)return null;
  const r=pixelsOf(canvas,a.box);
  if(!r || r.width>520 || r.height>65)return null;
  const {width:w,height:h}=r;
  const pixels=canvas.getContext('2d').getImageData(r.left,r.top,w,h).data;
  const bands=[];
  let run=null;
  for(let x=0;x<w;x++){
    let top=h,bottom=-1;
    for(let y=0;y<h;y++)if(pixels[(y*w+x)*4]<155){top=Math.min(y,top);bottom=y;}
    if(bottom<0){run=null;continue;}
    if(!run)bands.push(run={l:x,t:h,b:0});
    run.r=x;run.t=Math.min(run.t,top);run.b=Math.max(run.b,bottom);
  }
  const cells=bands.filter(g=>g.b-g.t>h*.3);
  if(cells.length<3 || cells.length>16 || cells.some(c=>{
    const aspect=(c.r-c.l+1)/(c.b-c.t+1);
    return aspect<.55 || aspect>1.45;
  }))return null;
  const first=cells[0],last=cells.at(-1);
  const tilt=(first.b+first.t-last.b-last.t)/(2*(last.l-first.l));
  if(Math.abs(tilt)>.23)return null;
  const tail=bands.filter(g=>g.l>last.r && g.b-g.t<h*.2);
  const suffix=tail.length===3?'…':'';
  const factor=Math.min(3,37.5/a.em),step=1.16*a.em*factor;
  const width=Math.round(a.em*factor*1.2)+42,height=Math.ceil(step*cells.length)+57;
  const c=canvasOf(width,height),ctx=c.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='white';ctx.fillRect(0,0,width,height);ctx.imageSmoothingQuality='high';
  cells.forEach((s,i)=>{
    const width=s.r-s.l+3,height=s.b-s.t+3;
    ctx.save();ctx.translate(c.width/2,21+.6*a.em*factor+i*step);
    ctx.transform(1,Math.round(tilt*20)/20,slant,1,0,0);
    ctx.drawImage(canvas,r.left+s.l-1,r.top+s.t-1,width,height,-width*factor/2,-height*factor/2,width*factor,height*factor);
    ctx.restore();
  });
  const job={width,height,rgba:ctx.getImageData(0,0,width,height).data};
  c.width=c.height=0;
  return {...a,job,count:cells.length,suffix};
}

async function supplement(canvas,items,language,signal){
  const isJapanese=language==='jpn' || language==='jpn_vert' || items.some(r=>r.vertical);
  const areas=smallPrint(canvas,items);
  const horizontal=areas.filter(a=>!a.vertical);
  const vertical=areas.filter(a=>a.vertical);
  const additions=[];
  async function scan(candidates,code){
    if(!candidates.length)return [];
    signal?.throwIfAborted();
    const jobs=[],sources=[],unread=[];
    let pixels=0;
    for(const a of candidates){
      const job=a.job||detailCrop(canvas,a);
      if(!job || (pixels+=job.width*job.height)>2400000)break;
      jobs.push(job);sources.push(a);
    }
    if(!jobs.length)return [];
    const batch=await localScan({language:code,jobs,selected:true},()=>{},signal);
    for(const [i,tsv] of batch.entries()){
      const a=sources[i],latin=code==='eng';
      const lines=rows(tsv,code,true,jobs[i].width,jobs[i].height);
      const text=lines.map(r=>r.text).join(latin?' ':'').trim();
      const good=latin?(text.match(/[a-z]/gi)||[]).length:(text.match(/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/gu)||[]).length;
      const scores=tsv.split('\n').filter(l=>l.startsWith('5\t')).map(l=>l.split('\t'))
        .filter(c=>/[\p{L}\p{N}]/u.test(c[11])).map(c=>+c[10]);
      const confidence=scores.reduce((s,n)=>s+n,0)/(scores.length||1);
      if(!Number.isFinite(confidence) || good<Math.max(latin?3:2,text.length*(latin ? .58 : .67)) || confidence<(latin?72:65) ||
          text.length>100 || /([\p{L}\p{N}])\1{4}/u.test(text)){
        unread.push(a);continue;
      }
      if(a.job && (good!==a.count || confidence<76 || !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ||
          additions.some(s=>s.box===a.box)))continue;
      const row={box:a.box,text:text+(a.suffix||''),detail:true,uncertain:!!a.job || confidence<80 || scores.some(n=>n<55),
        compareOnly:a.noise>.09 || scores.some(n=>n<35)};
      if(a.vertical) {
        row.vertical=true;
        row.cols=[{...a.box,em:a.em/canvas.width,up:a.box.y,down:a.box.y+a.box.h}];
      }
      additions.push(row);
    }
    return unread;
  }
  const code=language==='chi_sim'?'chi_sim':isJapanese?'jpn':'eng';
  let missed=await scan(horizontal,code);
  if(isJapanese && language==='auto')missed=await scan(missed,'eng');
  if(language==='auto' || isJapanese){
    // Permit a slight lean either way without relaxing confidence or
    // expected glyph count. Identical positions can only be placed once.
    const stacked=missed.flatMap(a=>[0,-.1,.1].map(slant=>stackKana(canvas,a,slant))).filter(Boolean);
    await scan([...vertical,...stacked],'jpn_vert');
  }
  return items.concat(additions.sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x));
}

export async function recognize(canvas,{language='eng',box,onProgress,signal,details=true}={}) {
  let progress=0;
  const advance=p=>{
    if(p<progress)return;
    progress=p;onProgress?.(p*.8);
  };
  const items=await recognizeMain(canvas,{language,box,onProgress:advance,signal,details});
  if(box || !details){onProgress?.(1);return items;}
  signal?.throwIfAborted();
  let result=items;
  try{result=await supplement(canvas,items,language,signal);}
  catch(e){if(signal?.aborted || !items.length)throw e;}
  onProgress?.(1);
  return result;
}

const ideographic=/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u;

// Keep opening marks with the next character and trailing marks with the
// preceding one. Consider a line break before a whole group, never inside it.
function dialogueUnits(text) {
  if(!ideographic.test(text))return null;
  const parts=[];
  for(const ch of text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|./gu)) {
    if(parts.length && (/^[，。、；：？！…）》】」』”’％,.!?;:%)\]}\p{M}]$/u.test(ch) ||
        /[（《【「『“‘(\[{]$/u.test(parts.at(-1))))parts[parts.length-1]+=ch;
    else parts.push(ch);
  }
  return parts;
}

function wrapped(ctx, text, width, units) {
  const lines = [];
  let line = '';
  const add = part => {
    if (line && ctx.measureText(line+part).width > width) { lines.push(line.trim()); line=''; }
    line += line ? part : part.trimStart();
  };
  if(units && ctx.measureText(text).width>width) {
    for(const part of units) {
      if(ctx.measureText(part).width<=width)add(part);
      else if(/^[A-Za-z0-9'’-]+$/.test(part))for(const ch of part)add(ch);
      else return null;
    }
  } else for (const word of text.split(/(\s+)/)) {
    if (ctx.measureText(word).width > width) {
      for (const letter of word) add(letter);
    } else add(word);
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

// Reflow the same number of lines after the font-size search. Favour even
// line lengths and clause boundaries, without separating punctuation or
// compressing a line horizontally. Keep work bounded on long annotations.
function balanceDialogue(ctx,units,lines,width,size) {
  if(!units || units.length>140 || lines.length<2 || lines.length>20)return lines;
  const sentence=units.join('');
  const target=ctx.measureText(sentence).width/lines.length;
  const boundaries=new Set([sentence.length]);
  if(typeof Intl.Segmenter==='function'){
    const locale=/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sentence)?'ja':'zh';
    for(const part of new Intl.Segmenter(locale,{granularity:'word'}).segment(sentence))boundaries.add(part.index);
  }
  const ends=units.reduce((a,s)=>{a.push(a.at(-1)+s.length);return a;},[0]);
  const costs=Array.from({length:units.length+1},()=>new Float64Array(lines.length+1).fill(Infinity));
  const next=costs.map(()=>new Uint16Array(lines.length+1));
  costs[units.length][0]=0;
  for(let i=units.length-1;i>=0;i--){
    let text='';
    for(let j=i+1;j<=units.length;j++){
      text+=units[j-1];
      const w=ctx.measureText(text).width;
      if(w>width)break;
      const pause=/[，、。；？！…,.!?]$/u.test(text);
      const splitNumber=/[0-9]$/.test(text) && /^[年月日天时分秒个次岁]/u.test(units[j]||'');
      const splitWord=boundaries.size>1 && !boundaries.has(ends[j]);
      const cost=((w-target)/size)**2+(w<size*1.8?6:0)+(splitNumber || splitWord?3:0)-(pause?1.3:0);
      for(let k=1;k<=lines.length;k++){
        const total=cost+costs[j][k-1];
        if(total<costs[i][k]){costs[i][k]=total;next[i][k]=j;}
      }
    }
  }
  if(!Number.isFinite(costs[0][lines.length]))return lines;
  let start=0;
  return lines.map((_,i)=>{
    const end=next[start][lines.length-i];
    const line=units.slice(start,end).join('').trim();
    start=end;
    return line;
  });
}

const face='"Microsoft YaHei","Yu Gothic",sans-serif';
function outline(canvas,rect,keepPixels=false,balloon=null) {
  const {left,top,width,height}=rect;
  const pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(left,top,width,height);
  const data=pixels.data;
  const colors=[];
  const sample=(x,y)=>{
    const k=4*(x+width*y);
    colors.push(data[k+3]<125?[255,255,255]:[data[k],data[k+1],data[k+2]]);
  };
  const lum=c=>(77*c[0]+150*c[1]+29*c[2])>>8;
  if(balloon) {
    // The outline may cut through all four corners. Sample the measured
    // balloon background inside the text instead of averaging the corners.
    const step=Math.max(1,Math.round(Math.sqrt(width*height/300)));
    for(let y=0;y<height;y+=step)for(let x=0;x<width;x+=step) {
      sample(x,y);
      if(Math.abs(lum(colors.at(-1))-balloon.level)>10)colors.pop();
    }
    if(colors.length<20)return null;
  } else for(let j=0;j<21;j++) {
    const x=Math.floor((width-1)*j/20),y=Math.floor((height-1)*j/20);
    sample(x,0);sample(x,height-1);
    sample(0,y);sample(width-1,y);
  }
  colors.sort((a,b)=>lum(a)-lum(b));
  const color=colors[Math.floor(colors.length/2)];
  const v=lum(color);
  if (colors.filter(c=>Math.abs(lum(c)-v)>48).length>colors.length*.26) return null;
  return {bg:'rgb('+color.join(',')+')',fg:v>145?'#171615':'#fff',color,v,pixels:keepPixels?pixels:null,balloon};
}

// The corners of an OCR rectangle can cross a balloon outline. Protect
// edge-connected strokes and repair only the ink, using the local colours
// on both sides. The transparent overlay must leave all other pixels alone.
function inkPatch({pixels,color,v,balloon},overlayOnly) {
  const {width:w,height:h,data}=pixels, count=w*h;
  if(w<8 || h<8 || count>450000)return null;
  const light=v>145, threshold=Math.max(32,Math.round((light?v:255-v)*.23));
  const mask=new Uint8Array(count), queue=new Int32Array(count);
  let size=0;
  const protect=i=>{
    if(mask[i]===1){mask[i]=2;queue[size++]=i;}
  };
  for(let i=0;i<count;i++) {
    const k=i*4;
    if(data[k+3]<240)return null;
    const lum=(77*data[k]+150*data[k+1]+29*data[k+2])>>8;
    if(balloon) {
      const {width,height,pad,strokes}=balloon;
      const x=Math.floor((i%w+.5)*(width+pad*2)/w)-pad;
      const y=Math.floor((Math.floor(i/w)+.5)*(height+pad*2)/h)-pad;
      if(x>=0 && x<width && y>=0 && y<height && strokes[y*width+x])mask[i]=1;
      // Reserve dark outline cores, allow the one-pixel repair below to
      // absorb the antialiased edge of a recognised stroke.
      else if(Math.abs(lum-v)>Math.max(v,255-v)*.45)mask[i]=2;
    } else if((light?v-lum:lum-v)>threshold)mask[i]=1;
  }
  for(let x=0;x<w;x++){protect(x);protect(count-w+x);}
  for(let y=0;y<h;y++){protect(y*w);protect(y*w+w-1);}
  for(let p=0;p<size;p++) {
    const i=queue[p],x=i%w;
    for(let j=i-w;j<=i+w;j+=w)if(j>=0 && j<count) {
      protect(j);
      if(x>0)protect(j-1);
      if(x<w-1)protect(j+1);
    }
  }
  let top=h,bottom=-1,ink=0;
  // If lettering itself ran into a crop edge, do not leave a protected
  // fragment under the translation. Fall back to the uniform fill.
  for(let p=0;p<size;p++) {
    const i=queue[p],x=i%w,y=(i/w)|0;
    if(x>w*.18 && x<w*.82 && y>h*.23 && y<h*.77)return null;
  }
  for(let i=0;i<count;i++)if(mask[i]===1) {
    const y=(i/w)|0;
    top=Math.min(top,y);bottom=Math.max(bottom,y);ink++;
    // One pixel around the high-contrast core removes antialiasing fringes.
    for(let j=i-w;j<=i+w;j+=w)for(let k=j-1;k<=j+1;k++)if(!mask[k])mask[k]=3;
  }
  if(ink<3 || ink>count*.56)return null;
  const patch=new ImageData(w,h);
  const out=patch.data;
  if(!overlayOnly)out.set(data);
  for(let i=0;i<count;i++)if(mask[i]===1 || mask[i]===3) {
    const x=i%w,y=(i/w)|0;
    let weight=0,r=0,g=0,b=0;
    if(!balloon)for(const step of [-1,1,-w,w]) {
      const limit=Math.min(12,step===-1?x:step===1?w-1-x:step===-w?y:h-1-y);
      for(let d=1;d<=limit;d++) {
        const n=i+d*step;
        if(mask[n]===2)break;
        if(mask[n])continue;
        const f=1/d;
        weight+=f;r+=data[n*4]*f;g+=data[n*4+1]*f;b+=data[n*4+2]*f;
        break;
      }
    }
    out[i*4]=weight?r/weight:color[0];
    out[i*4+1]=weight?g/weight:color[1];
    out[i*4+2]=weight?b/weight:color[2];
    out[i*4+3]=255;
  }
  return {patch,center:(top+bottom+1)/2};
}

function letter(ctx,text,rect,palette,cap,overlayOnly) {
  const {left,top,width,height}=rect;
  const maxWidth=width*(palette.balloon?.width>100 ? .86 : .96);
  const font=size=>'600 '+size+'px '+face;
  const units=dialogueUnits(text);
  let low=1,high=Math.min(cap,Math.floor(height/1.18));
  while (low<high) {
    const mid=Math.ceil((low+high)/2);
    ctx.font=font(mid);
    const lines=wrapped(ctx,text,maxWidth,units);
    if (lines && lines.length*mid*1.18<=height) low=mid;
    else high=mid-1;
  }
  if(low<11) return false;
  ctx.font=font(low);
  let lines=wrapped(ctx,text,maxWidth,units);
  if(!lines?.length)return false;
  // A slightly smaller single line reads better than wrapping the last word.
  if(units && lines.length===2) {
    const size=Math.floor(low*maxWidth/ctx.measureText(text).width);
    if(size>=Math.max(11,low*.8) || (units.length<=6 && size>=Math.max(16,low*.68))){
      ctx.font=font(size);
      if(ctx.measureText(text).width<=maxWidth){low=size;lines=[text];}
    }
  }
  if(units && lines.length>2){
    // Trade a small fraction of the size for a full line of breathing room.
    for(let size=low-1;size>=Math.max(11,low*.9);size--){
      ctx.font=font(size);
      const shorter=wrapped(ctx,text,maxWidth,units);
      if(shorter?.length && shorter.length<lines.length){low=size;lines=shorter;break;}
    }
    ctx.font=font(low);
  }
  lines=balanceDialogue(ctx,units,lines,maxWidth,low);
  const repair=inkPatch(palette,overlayOnly);
  if(palette.balloon && !repair)return false;
  ctx.save();
  ctx.beginPath();ctx.rect(left,top,width,height);ctx.clip();
  if(repair)ctx.putImageData(repair.patch,left,top);
  else {ctx.fillStyle=palette.bg;ctx.fillRect(left,top,width,height);}
  ctx.fillStyle=palette.fg;
  ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.direction=/^[\s\p{P}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text)?'rtl':'ltr';
  ctx.font=font(low);
  const lineHeight=Math.min(height/lines.length,low*(units?1.32:1.18));
  const half=lines.length*lineHeight/2;
  const center=Math.max(half,Math.min(height-half,repair?.center??height/2));
  const first=top+center-(lines.length-1)*lineHeight/2;
  lines.forEach((line,i)=>ctx.fillText(line,left+width/2,first+i*lineHeight,maxWidth));
  ctx.restore();
  return true;
}

function typeset(canvas,ctx,group,text) {
  const W=canvas.width,H=canvas.height;
  const columns=group.cols.map(col=>{
    const rect=pixelsOf(canvas,col);
    if(!rect)return null;
    const palette=outline(canvas,rect);
    if(!palette || palette.fg==='#fff')return null;
    return {rect,palette,cx:rect.left+rect.width/2,up:col.up*H,down:col.down*H};
  });
  if (columns.some(c=>!c))return false;
  const units=text.replace(/\s+/g,'').match(/…+|\.{2,}|[！!？?]{2}|./gu) || [];
  const max=Math.min(82,Math.floor(Math.min(...group.cols.map(c=>c.em))*W*1.06));
  const preferred=Math.min(columns.length,Math.ceil(units.length/2));
  let size=max,layout;
  for (;size>=Math.max(11,Math.floor(max*.52));size--){
    const step=size*1.09;
    const capacity=columns.map(c=>Math.floor((c.down-c.up)/step));
    if (capacity.reduce((a,b)=>a+b,0)<units.length) continue;
    let index=0;
    layout=columns.map((c,i)=>{
      const remaining=units.length-index;
      const needed=remaining-capacity.slice(i+1).reduce((a,b)=>a+b,0);
      let take=Math.min(capacity[i],Math.max(needed,Math.ceil(remaining/Math.max(1,preferred-i))));
      if (/^[，、。…！？]/u.test(units[index+take]||'')) {
        if (take<capacity[i]) take++;
        else if (take>1 && take>needed) take--;
      }
      const start=(c.up+c.down-step*(take-1))/2;
      return Array.from({length:take},(_,j)=>({x:c.cx,y:start+j*step,unit:units[index++]}));
    });
    break;
  }
  if(!layout)return false;
  // Erase only the original ink strips after the complete dialogue fits.
  ctx.save();
  for(const {rect,palette} of columns){
    ctx.fillStyle=palette.bg;
    ctx.fillRect(rect.left,rect.top,rect.width,rect.height);
  }
  ctx.fillStyle='#1b1920';ctx.font='600 '+size+'px '+face;
  ctx.textAlign='center';ctx.textBaseline='middle';
  for (const {unit,x,y} of layout.flat()){
    if (/^[.…]+$/.test(unit)) {
      for(const j of [-1,0,1]){ctx.beginPath();ctx.arc(x,y+j*size*.27,size*.069,0,Math.PI*2);ctx.fill();}
    } else if (/^[，、。,.]$/.test(unit)) {
      ctx.fillText(unit,x+size*.15,y-size*.23,size*.68);
    } else ctx.fillText(unit,x,y,size);
  }
  ctx.restore();
  return true;
}

export function drawTranslation(canvas,segments,overlayOnly=false) {
  const output=canvasOf(canvas.width,canvas.height);
  const ctx=output.getContext('2d',{willReadFrequently:true});
  if (!overlayOnly) ctx.drawImage(canvas,0,0);
  const placed=[],boxes=[];
  const W=canvas.width,H=canvas.height;
  let used=0;
  for (const [index,s] of segments.entries()) {
    const text=s.translation?.trim().replace(/\s+/g,' ');
    const box=s.box;
    if(!text || text.length>600 || !box || s.compareOnly)continue;
    const {x,y,w,h}=box;
    if (![x,y,w,h].every(Number.isFinite) || w<=0 || h<=0 || x<0 || y<0 || x+w>1.00001 || y+h>1.00001 ||
        w*h>(s.vertical ? .35 : .16) || used+w*h>.41 || (!s.vertical && h>.42)) continue;
    if (boxes.some(b=>Math.min(x+w,b.x+b.w)>Math.max(x,b.x) && Math.min(y+h,b.y+b.h)>Math.max(y,b.y)))continue;
    const rect=pixelsOf(canvas,box);
    if(!rect)continue;
    let ok;
    if(s.vertical && s.cols && ideographic.test(text)) {
      ok=typeset(canvas,ctx,s,text);
    } else {
      const palette=outline(canvas,rect,true,s[balloonMask]);
      ok=palette && letter(ctx,text,rect,palette,Math.floor(Math.min(84,Math.max(20,Math.min(W,H)*.07))),overlayOnly);
    }
    if(ok){placed.push(index);boxes.push(box);used+=w*h;}
  }
  output.placed=placed;
  return output;
}
