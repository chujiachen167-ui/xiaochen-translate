// Extension-owned document. No website frame, URLs, credentials or provider
// settings. runtime.Port is JSON on Chromium, so transfer bounded raster bytes.
import {openImage,recognize,drawTranslation} from './image.js';

const languages=new Set(['auto','eng','jpn','jpn_vert','chi_sim']);
// Keep only recent failed layouts, never the original bitmaps or translations.
// An immediate retry of the same pixels in the same document can skip OCR.
const retryLayouts=new Map();
function keepLayout(key,rows) {
  if(!key)return;
  if(retryLayouts.size>=3)retryLayouts.delete(retryLayouts.keys().next().value);
  const saved=rows.map(row=>({...row}));
  retryLayouts.set(key,saved);
  setTimeout(()=>{if(retryLayouts.get(key)===saved)retryLayouts.delete(key);},60000);
}
let clients=0, idle;
function releaseWhenIdle(){
  clearTimeout(idle);
  if (!clients) idle=setTimeout(()=>window.close(),60000);
}

function connect(port) {
  const from=port.sender;
  if (port.name!=='imt:local-ocr' || from?.id!==chrome.runtime.id ||
      from.frameId!==0 || from.tab?.id==null || !/^https?:/.test(from.url||''))return;
  clients++;
  clearTimeout(idle);
  const ctrl=new AbortController();
  const {signal}=ctrl;
  let file,preview,rows,layoutKey,step=0;
  const deadline=setTimeout(()=>{port.disconnect();dispose();},180000);
  function dispose(){
    if(signal.aborted)return;
    clearTimeout(deadline);
    ctrl.abort();
    file?.dispose();
    file=preview=rows=null;
    clients--;
    releaseWhenIdle();
  }
  port.onDisconnect.addListener(dispose);
  port.onMessage.addListener(async data=>{
    if(signal.aborted)return;
    try{
      if(step===0 && typeof data?.bytes==='string' && data.bytes.length<=56*1024*1024 &&
          languages.has(data.language) && Number.isFinite(data.ratio) && data.ratio>0){
        step=1;
        const bytes=typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(data.bytes):
          Uint8Array.from(atob(data.bytes),c=>c.charCodeAt(0));
        if(from.documentId){
          const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
          layoutKey=[from.tab.id,from.documentId,data.language,digest.join('.')].join('/');
        }
        const image=await openImage(new Blob([bytes]));
        if(signal.aborted){image.dispose();return;}
        file=image;
        ({preview}=await file.sections[0].load());
        if(Math.abs((preview.width/preview.height)/data.ratio-1)>.025)
          throw new Error('原图尺寸已变化，已停止排版。');
        const saved=retryLayouts.get(layoutKey);
        const result=saved || await recognize(preview,{language:data.language,signal});
        if(signal.aborted)return;
        rows=result.filter(s=>s.text?.length<=400).slice(0,80).map(row=>({...row}));
        step=2;
        port.postMessage({texts:rows.map(r=>r.text),review:rows.map(r=>!!r.uncertain),details:rows.map(r=>!!r.detail)});
      }else if(step===2 && Array.isArray(data?.translations) && data.translations.length===rows.length){
        step=3;
        if(data.translations.some(s=>!s))keepLayout(layoutKey,rows);
        else retryLayouts.delete(layoutKey);
        rows.forEach((s,i)=>s.translation=String(data.translations[i]||'').slice(0,601));
        const layer=drawTranslation(preview,rows,true);
        try{
          const png=layer.placed.length?layer.toDataURL('image/png').split(',')[1]:'';
          if(layer.placed.length && !png)throw new Error('无法生成译文层。');
          port.postMessage({png,placed:layer.placed});
        }finally{layer.width=layer.height=0;dispose();}
      }else throw new Error('图片识别参数无效，请刷新后重试。');
    }catch(e){
      if(!signal.aborted)port.postMessage({error:e.message||'无法识别图片。'});
      dispose();
    }
  });
  port.postMessage({ready:true});
}

// A test/control tab opened at the same URL has tabs access. Only the
// offscreen instance (runtime only) may consume a pixel stream.
if(!chrome.tabs){
  chrome.runtime.onConnect.addListener(connect);
  releaseWhenIdle();
}
