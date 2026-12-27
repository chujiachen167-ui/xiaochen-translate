import {Reader, counts, tally, openFile, textBook, translateRows, exportText, download} from './document.js';
import {mountPlayer} from './player.js';
import {recognize} from './image.js';
import {setArt, setArtHandlers, focusRegion, paintImage, cancelDrawing} from './art.js';

const $ = id => document.getElementById(id);
const labels = {pdf:'PDF',epub:'EPUB',image:'图片',text:'文字',subtitles:'字幕'};
const units = {pdf:'页',epub:'章',text:'节',image:'图',subtitles:'节'};
let reader, player, cue = -1, cueMap, busy, task, editing, size=17;
let settings, provider, pendingModel, confirmingTranslation=false, noticeTimer, tip='', currentNodes = new Map(), playerTimer;
const send = msg => chrome.runtime.sendMessage(msg);
const ui = (tag,cls,text) => {
  const el=document.createElement(tag);
  if (cls) el.className=cls;
  if (text!=null) el.textContent=text;
  return el;
};
const button=(label,cls,action)=>{
  const b = ui('button',cls,label);
  b.type='button';
  b.onclick=action;
  return b;
};
function notice(text,error=false,ms=3800) {
  clearTimeout(noticeTimer);
  $('notice').textContent=text;
  $('notice').classList.toggle('error',error);
  $('notice').hidden=!text;
  if (ms && text) noticeTimer=setTimeout(()=>$('notice').hidden=true,ms);
}
function failed(e) {
  notice(e?.message || '操作未完成，请重试。',true,7000);
}
function ask(title,body,ok) {
  const d=$('askDialog');
  $('askTitle').textContent=title;
  $('askText').textContent=body;
  $('confirm').textContent=ok;
  d.returnValue='cancel';
  return new Promise(resolve=>{
    d.addEventListener('close',()=>resolve(d.returnValue==='ok'),{once:true});
    d.showModal();
  });
}
document.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$('settings').onclick=()=>chrome.runtime.openOptionsPage();
const getSettings=async()=>IMT_MERGE(IMT_DEFAULTS,await chrome.storage.sync.get(['targetLang','provider','openai']));
const modelKey=m=>JSON.stringify([m.baseUrl,m.model,m.temperature]);
function modelLabel(model) {
  let host='未配置地址';
  try { host=new URL(model.baseUrl).host; } catch {}
  return (model.model || '大模型 API')+' · '+host+' · 可能计费';
}
function setDestination() {
  const model = settings.openai;
  const label = IMT_PROVIDERS.find(p=>p.id===provider)?.label;
  let info = label + ' · 仅向这一家发送待译文字';
  if (provider==='mock') info='本地演示模式 · 仅在原文前加「[译]」，不产生真实翻译';
  if (provider==='openai') info=modelLabel(model);
  $('adoptModel').hidden=!(provider==='openai' && pendingModel);
  $('destination').textContent=info+' · 译文缓存留在本机';
  $('destination').title=$('destination').textContent;
}
function config() {
  return {provider,targetLang:reader.lang,allowFallback:false,
    ...(provider==='openai'?{openai:{...settings.openai}}:{})};
}

function updateBar() {
  if (!reader) return;
  const {doc,page,index}=reader;
  const c=counts(page);
  const multi=doc.sections.length>1;
  $('pages').textContent=(index+1)+' / '+doc.sections.length;
  $('prev').disabled=!!busy || !index;
  $('next').disabled=!!busy || index+1===doc.sections.length;
  $('count').textContent=tip || '本'+units[doc.kind]+'已译 '+c.done+' / '+c.total+' 段'+(c.failed?' · '+c.failed+' 段失败':'');
  if (doc.kind==='image' && !tip && c.done) {
    const n=page.placed ?? 0;
    $('count').textContent='已识别 '+c.total+' 处 · 已译 '+c.done+' 处 · 已排入 '+n+' 处'+
      (n<c.done?'，其余见右侧':'')+(c.failed?' · 失败 '+c.failed+' 处':'');
  }
  $('all').hidden=!multi || !!task;
  $('translate').hidden=!!task;
  $('translate').textContent=c.failed?'重试并继续':(c.total && c.total===c.done ? '本'+units[doc.kind]+'已译完' : multi?'翻译本'+units[doc.kind]:'翻译全部');
  if (doc.kind==='image' && !c.failed) $('translate').textContent=c.total && c.total===c.done?'已处理识别文字':'翻译本图';
  $('stop').hidden=!task;
  $('stop').disabled=!!task?.signal.aborted;
  $('translate').disabled=!!busy || !c.total || c.done===c.total;
  $('download').disabled=!!busy;
  for (const id of ['all','adoptModel','provider','language','changeFile','ocr','scanBook','manual','crop','script','browse','paste']) $(id).disabled=!!busy;
  $('chapters').inert=!!busy;
  const nav=$('chapters').children[index];
  if (nav) markSection(nav,c);
  $('lines').querySelectorAll('.edit,.translateOne').forEach(b=>b.disabled=!!busy);
}
function markSection(nav,c) {
  nav.classList.toggle('complete',c.total>0 && c.total===c.done);
  nav.classList.toggle('partial',c.done>0 && c.done<c.total);
}
function progress(msg){tip=msg;$('count').textContent=msg;}
async function perform(kind,fn) {
  if (busy) return;
  cancelDrawing();
  busy=kind;
  notice('');
  const cancellable=['翻译','识别','导出'].includes(kind);
  task=cancellable?new AbortController():null;
  const signal=task?.signal;
  tip=kind+'中…';
  $('browse').disabled=$('paste').disabled=true;
  updateBar();
  try { await fn(signal); }
  catch(e) {
    if (signal?.aborted) notice(kind==='导出'?'已取消导出，文档和校对仍在。':
      '已停止，完成的部分已保留。'+(kind==='翻译'?'当前批次可能继续发送并计费，不会提交下一批。':''));
    else failed(e);
  } finally {
    busy=task=null;
    tip='';
    $('browse').disabled=$('paste').disabled=false;
    updateBar();
  }
}
$('stop').onclick=()=>{
  task?.abort();
  $('stop').disabled=true;
  progress('正在停止，等待当前操作结束…');
};

function nav() {
  const {doc}=reader;
  $('navTitle').textContent=doc.kind==='pdf'?'页码':'目录';
  $('navigation').hidden=doc.sections.length<2;
  $('space').classList.toggle('single',$('navigation').hidden);
  $('search').value='';
  $('search').hidden=doc.sections.length<7;
  const fragment=document.createDocumentFragment();
  doc.sections.forEach((section,i)=>{
    const b=button(section.label,'',()=>showSection(i));
    b.title=section.label;
    b.setAttribute('aria-current',String(reader.index===i));
    markSection(b,counts(reader.data[i]));
    fragment.append(b);
  });
  $('chapters').replaceChildren(fragment);
}
$('search').oninput=()=>{
  const value=$('search').value.toLowerCase().trim();
  for (const [i,b] of Array.from($('chapters').children).entries()) {
    b.hidden=!!value && !b.title.toLowerCase().includes(value) && String(i+1)!==value;
  }
};
$('prev').onclick=()=>showSection(reader.index-1);
$('next').onclick=()=>showSection(reader.index+1);
function syncPlayer() {
  clearTimeout(playerTimer);
  playerTimer=null;
  if (!player) return;
  const rows=reader.doc.timeline(reader.data);
  cueMap=new Map(rows.map(row=>[row.index,row]));
  player.update(rows);
}
function onCue(index) {
  cue=index;
  $('lines').querySelector('.active')?.classList.remove('active');
  if (cue>=0) $('lines').querySelector('[data-cue="'+cue+'"]')?.classList.add('active');
  $('follow').hidden=cue<0;
}
async function locateCue(index) {
  const row=cueMap?.get(index);
  if (!row || !reader || busy) return;
  if (row.sectionIndex!==reader.index) await showSection(row.sectionIndex);
  jump(row.segmentIndex);
}
$('follow').onclick=()=>locateCue(cue);
function jump(i) {
  const row=currentNodes.get(reader.page?.segments[i]);
  if (!row) return;
  $('lines').querySelector('.marked')?.classList.remove('marked');
  row.classList.add('marked');
  row.scrollIntoView({block:'nearest'});
  focusRegion(i,true);
}
function showSection(i) {
  return perform('读取',async()=>{
    if (i<0 || i>=reader.data.length) return;
    await reader.load(i,true);
    $('chapters').children[reader.index]?.setAttribute('aria-current','false');
    reader.index=i;
    const active=$('chapters').children[i];
    active.setAttribute('aria-current','true');
    if (!$('navigation').hidden) active.scrollIntoView({block:'nearest',inline:'nearest'});
    reader.releasePreviews(i);
    renderPage();
  });
}

async function reset() {
  const old=reader;
  clearTimeout(playerTimer);
  player?.dispose();
  player=cueMap=editing=null;
  cue=-1;
  currentNodes.clear();
  setArt(null);
  reader=null;
  $('follow').hidden=true;
  $('desk').hidden=$('changeFile').hidden=true;
  $('start').hidden=false;
  $('lines').replaceChildren();
  $('chapters').replaceChildren();
  document.title='文件翻译 · 小辰翻译';
  if (old) await old.close();
}
$('changeFile').onclick=async()=>{
  if (!busy && (!reader.dirty || await ask('换一份文件？','本页的校对和翻译进度会关闭。请先导出需要保存的内容。','换文件'))) {
    await reset();
    notice('');
  }
};
async function open(getDoc) {
  if (busy) return;
  await perform('读取',async()=>{
    notice('正在本机解析…',false,0);
    const doc=await getDoc();
    let next;
    try {
      settings=await getSettings();
      pendingModel=null;
      provider=IMT_PROVIDERS.some(p=>p.id===settings.provider)?settings.provider:'bing';
      next=new Reader(doc,settings.targetLang);
      await next.load(0,true);
    } catch(e) {
      await doc.dispose?.();
      throw e;
    }
    reader=next;
    $('script').querySelector('[value="auto"]').hidden=doc.kind!=='image';
    $('script').value=doc.kind==='image'?'auto':'eng';
    $('title').textContent=$('title').title=doc.title;
    document.title=doc.title+' · 小辰翻译';
    $('kind').textContent=doc.extension?.toUpperCase() || labels[doc.kind];
    $('kind').className=({epub:'book',pdf:'pdf',subtitles:'video',image:'pic'})[doc.kind] || '';
    $('language').value=reader.lang;
    $('provider').value=provider;
    setDestination();
    $('start').hidden=true;
    $('desk').hidden=$('changeFile').hidden=false;
    const video=doc.kind==='subtitles';
    $('art').hidden=!reader.visual;
    $('scanBook').hidden=doc.kind!=='pdf' || doc.sections.length<2;
    $('videoHost').hidden=!video;
    $('visual').hidden=!(video || reader.visual);
    $('space').classList.toggle('visual',!$('visual').hidden);
    $('mode').value=$('lines').dataset.mode='both';
    if (video) {
      player=mountPlayer($('videoHost'),{onCue,onSeekSegment:locateCue});
      syncPlayer();
    }
    nav();
    renderPage();
    notice('');
  });
}
const accept=$('file').accept;
function choose(formats) {
  if (busy || reader) return;
  $('file').accept=formats||accept;
  $('file').value='';
  $('file').click();
}
$('browse').onclick=()=>choose();
document.querySelectorAll('[data-format]').forEach(b=>b.onclick=()=>choose(b.dataset.format));
$('file').onchange=()=>{
  const file=$('file').files?.[0];
  if (file && !reader) open(()=>openFile(file));
};
window.addEventListener('dragover',e=>{
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  if (!reader) document.body.classList.add('drag');
});
window.addEventListener('dragleave',e=>{if (!e.relatedTarget) document.body.classList.remove('drag');});
window.addEventListener('drop',e=>{
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.remove('drag');
  if (reader) { notice('先点右上角「换文件」，以免丢失进度。'); return; }
  const files=e.dataTransfer.files;
  if (files.length!==1) { notice('请一次拖入一份文件。',true); return; }
  open(()=>openFile(files[0]));
});
$('paste').onclick=()=>$('pasteDialog').showModal();
$('pasteForm').onsubmit=e=>{
  e.preventDefault();
  const raw=$('raw').value.trim();
  if (!raw) return;
  $('pasteDialog').close();
  $('raw').value='';
  open(()=>textBook(raw));
};
document.addEventListener('paste',e=>{
  if (busy || reader || document.querySelector('dialog[open]')) return;
  const image=Array.from(e.clipboardData.files).find(f=>f.type.startsWith('image/'));
  if (image) { e.preventDefault(); open(()=>openFile(image)); return; }
  const raw=e.clipboardData.getData('text/plain');
  if (raw.trim()) {
    e.preventDefault();
    if (raw.length>500000) return notice('文本太长，请分段粘贴或导入 TXT。',true);
    $('raw').value=raw;
    $('pasteDialog').showModal();
  }
});
window.addEventListener('beforeunload',e=>{
  if (reader?.dirty || task) { e.preventDefault(); e.returnValue=true; }
});

function updateLine(segment) {
  const node=currentNodes.get(segment);
  if (!node) return;
  const translated=node.querySelector('.translation');
  translated.textContent=segment.translation || (segment.error?'此段翻译未完成，可点击重试。':'');
  translated.classList.toggle('err',!!segment.error);
  translated.lang=reader.lang;
  node.querySelector('.original').textContent=segment.text;
  node.querySelector('.copy').hidden=!segment.translation;
  const translate=node.querySelector('.translateOne');
  translate.hidden=!!segment.translation;
  translate.textContent=segment.error?'重试':'翻译';
}
function renderPage(keepScroll=false) {
  const {page,doc,index}=reader;
  const lines=$('lines');
  const y=keepScroll ? lines.scrollTop : 0;
  const fragment=document.createDocumentFragment();
  currentNodes.clear();
  $('sectionTitle').textContent=doc.sections[index].label;
  $('sectionTitle').title=doc.sections[index].label;
  const illustrations=new Map();
  for (const image of page.images || []) {
    if (!image.src?.startsWith('blob:')) continue;
    const list=illustrations.get(image.before)||[];
    const img=ui('img','illustration');
    img.alt=image.alt || '书中插图';
    img.loading='lazy';
    img.src=image.src;
    list.push(img);
    illustrations.set(image.before,list);
  }
  page.segments.forEach((s,i)=>{
    if (illustrations.has(i)) fragment.append(...illustrations.get(i));
    const el=ui('div','line');
    const top=ui('div','lineTop row');
    currentNodes.set(s,el);
    el.classList.toggle('heading',s.role==='heading');
    if (player) {
      el.dataset.cue=String(s.index);
      el.classList.toggle('active',s.index===cue);
      const time=button('▷ '+s.time,'time',()=>{
        player.seek(s.index);
        jump(i);
      });
      time.title='定位到这一句';
      top.append(time);
    } else top.append(ui('span','idx',String(i+1).padStart(2,'0')));
    if (s.uncertain) top.append(ui('span','reviewFlag','识别待核对'));
    const tools=ui('div','tools');
    const copy=button('复制译文','copy',async()=>{
      try { await navigator.clipboard.writeText(s.translation); notice('已复制译文'); }
      catch { notice('无法使用剪贴板，请选中译文后按 Ctrl+C。',true); }
    });
    const edit=button('校对','edit',()=>editSegment(s));
    const translate=button('翻译','translateOne',()=>translateScope('one',s));
    edit.disabled=translate.disabled=!!busy;
    tools.append(copy,edit,translate);
    top.append(tools);
    const original=ui('p','original');
    const target=ui('p','translation');
    target.dir=original.dir='auto';
    el.append(top,original,target);
    el.addEventListener('pointerenter',()=>focusRegion(i));
    el.addEventListener('pointerleave',()=>focusRegion(-1));
    el.addEventListener('click',event=>{
      if (!event.target.closest('button') && !window.getSelection()?.toString()) jump(i);
    });
    updateLine(s);
    fragment.append(el);
  });
  if (illustrations.has(page.segments.length)) fragment.append(...illustrations.get(page.segments.length));
  if (!page.segments.length) {
    const hint = doc.kind==='pdf'?'这一页没有可提取的文字。选择原文语种后点「识别整页」，或框选需要识别的区域。':
      doc.kind==='image'?'选择图片中的文字语种，点「识别整页」或拖框识别对白。可以逐条校对，也可以手动框选并输入原文。':
      '本节没有可翻译的文字。可从目录切换章节。';
    fragment.append(ui('div','empty',hint));
  }
  lines.replaceChildren(fragment);
  lines.scrollTop=y;
  if (reader.visual) setArt(page,doc.kind,!keepScroll);
  updateBar();
}
$('mode').onchange=()=>{ $('lines').dataset.mode=$('mode').value; };
function resize(by) {
  size=Math.max(13,Math.min(30,size+by));
  $('lines').style.setProperty('--size',size+'px');
  $('smaller').disabled=size<=13;
  $('bigger').disabled=size>=30;
}
$('smaller').onclick=()=>resize(-1);
$('bigger').onclick=()=>resize(1);
function showNeighbours(id,rows,label) {
  const el=$(id);
  el.hidden=!rows.length;
  el.replaceChildren();
  for (const row of rows) {
    const line=ui('div','neighbour');
    const text=ui('div','',row.text);
    text.dir='auto';
    if (row.translation) {
      const hint=ui('span','hint',row.translation);
      hint.dir='auto';
      text.append(hint);
    }
    line.append(ui('small','',label),text);
    el.append(line);
  }
}
function editSegment(item,add=false) {
  if (!reader || busy) return;
  const subtitle=reader.doc.kind==='subtitles';
  editing={item,add,matches:[]};
  $('editDialog').classList.toggle('captions',subtitle);
  $('editTitle').textContent=subtitle?'校对字幕 · '+item.time:'校对文字';
  $('applyMatch').checked=false;
  $('applyLine').hidden=true;
  $('contextBefore').hidden=$('contextAfter').hidden=true;
  if (subtitle) {
    const cues=Array.from(cueMap.values());
    const idx=cues.findIndex(row=>row.index===item.index);
    showNeighbours('contextBefore',cues.slice(Math.max(0,idx-2),idx),'前文');
    showNeighbours('contextAfter',cues.slice(idx+1,idx+3),'后文');
    // Never overwrite an alternate rendition of the same phrase in another context.
    editing.matches=cues.filter(row=>row.index!==item.index && row.text===item.text &&
      (!row.translation || row.translation===cues[idx].translation));
    if (editing.matches.length) {
      $('matchInfo').textContent='同步修改另外 '+editing.matches.length+' 处相同原文（跳过不同译文）';
      $('applyLine').hidden=false;
    }
  }
  $('sourceText').value=item.text;
  $('sourceText').readOnly=['epub','subtitles'].includes(reader.doc.kind);
  $('targetText').value=item.translation||'';
  $('removeLine').hidden=add || !(item.ocr || reader.doc.kind==='image');
  $('editDialog').showModal();
  ($('sourceText').readOnly || item.text && !item.ocr ? $('targetText') : $('sourceText')).focus();
}
$('sourceText').oninput=()=>{
  if (editing?.item.translation && $('targetText').value===editing.item.translation) $('targetText').value='';
};
$('editForm').onsubmit=async e=>{
  e.preventDefault();
  const {item,add,matches}=editing;
  const value=$('sourceText').value.trim();
  if (!value) return;
  const replacement=$('targetText').value.trim();
  const batch=$('applyMatch').checked && matches.length && replacement;
  if (batch) {
    const sections=new Set(matches.map(row=>row.sectionIndex));
    await Promise.all([...sections].map(i=>reader.load(i)));
    if (!$('editDialog').open || editing?.item!==item) return;
    for (const row of matches) {
      const other=reader.data[row.sectionIndex].segments[row.segmentIndex];
      other.translation=replacement;
      delete other.error;
    }
    for (const i of sections) markSection($('chapters').children[i],counts(reader.data[i]));
    notice('已更新 '+(matches.length+1)+' 条字幕，时间轴不变。');
  }
  if (item.text!==value) delete item.uncertain;
  item.text=value;
  item.translation=replacement;
  delete item.translationLang;
  delete item.error;
  if (add) reader.page.segments.push(item);
  reader.dirty=true;
  $('editDialog').close();
  renderPage(true);
  syncPlayer();
  jump(reader.page.segments.indexOf(item));
};
$('removeLine').onclick=()=>{
  const segments=reader.page.segments;
  const pos=segments.indexOf(editing.item);
  if (pos>=0) segments.splice(pos,1);
  reader.dirty=true;
  $('editDialog').close();
  renderPage(true);
};

async function recognizeRegion(box) {
  if (!reader?.page?.preview || busy) return;
  if (!box && reader.page.segments.length && !await ask('重新识别本页？','识别成功后，会替换本页原文、译文和已有校对。仅添加一个区域请用「框选识别」。','重新识别')) return;
  await perform('识别',async signal=>{
    const page=reader.page;
    const result=await recognize(page.preview,{language:$('script').value,box,signal,details:reader.doc.kind==='image',
      onProgress:value=>progress('本机识别 · '+Math.round(value*100)+'%')});
    signal.throwIfAborted();
    if (!result.length) {
      notice('未识别到文字，试试缩小选区、换语种或手动框选。',true);
      return;
    }
    const rows=result.map(s=>({...s,ocr:true}));
    if (box) page.segments.push(...rows);
    else page.segments=rows;
    reader.dirty=true;
    renderPage(!!box);
    jump(page.segments.length-rows.length);
    notice('已识别 '+rows.length+' 个区域，校对后再翻译。');
  });
}
$('ocr').onclick=()=>recognizeRegion();
$('scanBook').onclick=async()=>{
  if (!reader || busy || reader.doc.kind!=='pdf') return;
  const language=$('script').value;
  const name=$('script').selectedOptions[0].textContent;
  const total=reader.data.length;
  const detail='共 '+total+' 页，将用「'+name+'」逐页检查，只识别没有文字的页面。已有原文、校对和译文都将保留。本次只在电脑上识别，不会发送文字。';
  if (!await ask('批量识别扫描页？',detail,'开始识别')) return;
  await perform('识别',async signal=>{
    let found=0,empty=0,first=-1;
    for (let i=0;i<total;i++) {
      signal.throwIfAborted();
      const step='检查第 '+(i+1)+' / '+total+' 页';
      progress(step);
      const page=await reader.load(i);
      if (page.segments.length) continue;
      try {
        signal.throwIfAborted();
        await reader.load(i,true);
        const rows=await recognize(page.preview,{language,signal,details:false,
          onProgress:value=>progress(step+' · 识别 '+Math.round(value*100)+'%')});
        signal.throwIfAborted();
        if (!rows.length) { empty++; continue; }
        page.segments=rows.map(row=>({...row,ocr:true}));
        reader.dirty=true;
        if (first<0) first=i;
        found++;
        markSection($('chapters').children[i],counts(page));
        if (i===reader.index) renderPage();
      } finally {
        reader.releasePreviews(reader.index);
      }
    }
    signal.throwIfAborted();
    const hint=found?'，可从第 '+(first+1)+' 页开始校对。':'。';
    notice('新识别 '+found+' 页'+hint+(empty?'另有 '+empty+' 页未识别到文字。':''),false,6500);
  });
};
setArtHandlers((box,mode)=>{
  if (mode==='manual') editSegment({text:'',box,ocr:true},true);
  else recognizeRegion(box);
},jump);
for (const id of ['crop','manual']) $(id).addEventListener('click',()=>{
  if ($(id).getAttribute('aria-pressed')==='true') notice('在原图上拖出文字范围，按 Esc 可退出。');
});
$('language').onchange=$('provider').onchange=async()=>{
  const lang=$('language').value, service=$('provider').value;
  if (!reader || busy) return;
  if (tally(reader).done && !await ask('切换翻译设置？','当前文件的已有译文和手动校对的译文会被清空。原文和识别结果会保留，全局设置不受影响。','切换')) {
    $('language').value=reader.lang;
    $('provider').value=provider;
    return;
  }
  if (pendingModel && service!=='openai') {
    settings.openai=pendingModel;
    pendingModel=null;
  }
  provider=service;
  reader.clearTranslations(lang);
  setDestination();
  nav();
  renderPage(true);
  syncPlayer();
};
function refreshRows(items) {
  for (const row of items) updateLine(row);
  if (reader.doc.kind==='image' || (reader.doc.kind==='pdf' && reader.page.segments.some(s=>s.ocr))) {
    setArt(reader.page,reader.doc.kind,false);
  }
  if (player && !playerTimer) playerTimer=setTimeout(()=>{playerTimer=null;syncPlayer();},400);
}
async function translateScope(scope,single) {
  if (busy || !reader) return;
  if (provider==='openai' && pendingModel) return adoptModel();
  const state=reader, cfg=config();
  const count=state.doc.sections.length;
  const multi=scope==='all';
  if (multi || provider==='openai' && scope!=='one') {
    const detail=multi?'共 '+count+' '+units[state.doc.kind]+'，跳过已完成的段落。':'只处理当前内容。';
    const scan=multi && state.doc.kind==='pdf'?'没有文字的页会跳过。可先用「识别扫描页」批量提取。':'';
    confirmingTranslation=true;
    try {
      if (!await ask(multi?'翻译整份文件？':'使用你配置的大模型？',detail+scan+' '+$('destination').textContent+'。','开始翻译')) return;
    } finally { confirmingTranslation=false; }
  }
  if (state!==reader || (provider==='openai' && pendingModel)) return;
  await perform('翻译',async signal=>{
    const order=multi?state.data.map((_,i)=>i):[state.index];
    let changed=0,empty=0;
    if ($('mode').value==='source') $('mode').value=$('lines').dataset.mode='both';
    try {
      for (const i of order) {
        signal.throwIfAborted();
        const page=await state.load(i);
        if (!page.segments.length) { empty++; continue; }
        const step=()=>{
          const c=counts(page);
          progress((multi?(i+1)+' / '+count+' '+units[state.doc.kind]+' · ':'')+c.done+' / '+c.total+' 段已译');
          markSection($('chapters').children[i],c);
        };
        step();
        const rows=single?[single]:page.segments;
        changed+=await translateRows(rows,{config:cfg,signal,send,changed:items=>{
          state.dirty=true;
          if (i===state.index) refreshRows(items);
          step();
        }});
      }
      signal.throwIfAborted();
      notice((changed?'完成 '+changed+' 段翻译。':'没有新的待译段落。')+(empty?'跳过 '+empty+' 个无文字部分。':''));
    } finally {
      if (state.doc.kind==='pdf') setArt(state.page,state.doc.kind,false);
      syncPlayer();
    }
  });
}
$('translate').onclick=()=>translateScope('page');
$('all').onclick=()=>translateScope('all');

function exportChoices() {
  const {doc}=reader;
  const choices=[];
  if (doc.kind==='pdf') choices.push(['pdf','对照 PDF · 原页与译文并排']);
  if (doc.kind==='epub') choices.push(['epub','双语 EPUB · 保留章节与插图']);
  if (doc.kind==='image') choices.push(['png','译文图片 · PNG']);
  if (doc.kind==='subtitles') {
    const ext=doc.extension.toUpperCase();
    choices.push(['bilingual','双语字幕 · '+ext],['translated','仅译文字幕 · '+ext]);
  }
  return [...choices,['html','双语网页 · HTML 纯文字'],['txt','双语文本 · TXT']];
}
$('download').onclick=()=>{
  const {done,total,loaded,empty}=tally(reader);
  const {doc}=reader;
  let info='当前已译 '+done+' 段。';
  if (done<total || loaded<doc.sections.length || empty) info+='未译部分保留原文，导出不会调用翻译服务。';
  if (doc.kind==='pdf') info+='对照 PDF 为图像版，需要复制文字时请选择 HTML。';
  if (doc.kind==='image') info+='译图排入 '+(reader.page.placed||0)+' 处，未排入的区域保留原画。';
  $('exportInfo').textContent=info;
  const buttons=exportChoices().map(([format,label])=>{
    const b=button(label,'',()=>exportFile(format));
    b.dataset.format=format;
    if (format==='epub' || format==='png' || ['bilingual','translated'].includes(format)) b.disabled=!done;
    if (format==='png' && !reader.page.placed) b.disabled=true;
    return b;
  });
  $('choices').replaceChildren(...buttons);
  $('exportDialog').showModal();
};
async function exportFile(format) {
  $('exportDialog').close();
  await perform('导出',async signal=>{
    const {doc,data,lang}=reader;
    let blob, ext=format;
    switch(format) {
      case 'pdf': {
        const {exportPdf}=await import('./pdf-export.js');
        blob=await exportPdf(doc,data,{signal,lang,onProgress:(n,total)=>progress('正在导出 '+n+' / '+total+' 页')});
        break;
      }
      case 'epub': blob=await doc.exportEpub(data,lang);break;
      case 'png': blob=await paintImage(reader.page);break;
      case 'bilingual':case 'translated':
        ext=doc.extension;
        blob=doc.exportSubtitles(data,lang,format);
        break;
      default: blob=await exportText(reader,format==='html',signal);
    }
    signal.throwIfAborted();
    if (!blob?.size) throw new Error('导出文件为空。');
    const name=doc.title.slice(0,100)+(format==='translated'||format==='png'?' · 译文':' · 双语')+' ('+lang+').'+ext;
    download(blob,name);
    reader.dirty=false;
    notice('文件已交给浏览器下载。');
  });
}
for (const item of IMT_LANGUAGES) $('language').add(new Option(item.label,item.code));
for (const item of IMT_PROVIDERS) $('provider').add(new Option(item.id==='mock'?'本地演示':item.label,item.id));
// A settings change in a different tab must never silently redirect a pending document request.
async function adoptModel() {
  const next=pendingModel;
  if (busy || !next) return;
  const have=tally(reader).done;
  const detail='新通道为 '+modelLabel(next)+'。'+(have?'切换会清空当前文件的译文和手动校对的译文，请先导出。':'')+'确认后请再次点击翻译。';
  if (!await ask('切换到新模型？',detail,'切换模型') || next!==pendingModel) return;
  settings.openai=next;
  pendingModel=null;
  reader.clearTranslations(reader.lang);
  setDestination();
  nav();
  renderPage(true);
  syncPlayer();
}
$('adoptModel').onclick=adoptModel;
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area!=='sync' || !changes.openai || !reader) return;
  const next=IMT_MERGE(IMT_DEFAULTS,{openai:changes.openai.newValue}).openai;
  if (modelKey(settings.openai)===modelKey(next)) pendingModel=null;
  else if (provider!=='openai') settings.openai=next;
  else {
    pendingModel=next;
    if (confirmingTranslation && $('askDialog').open) $('askDialog').close('cancel');
    if (busy==='翻译') task?.abort();
    notice('模型配置已变更。请先确认新通道，已有译文会保留到切换前。',true,7000);
  }
  setDestination();
});
