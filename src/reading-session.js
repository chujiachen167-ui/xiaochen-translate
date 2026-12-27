// Keep an explicit reading choice in this tab for this book only. Extension
// storage.session survives MV3 worker restarts, not a browser/extension restart.
const prefix='imt:comic-reader:';
const languages=new Set(['auto','jpn_vert','eng','jpn','chi_sim']);
const bookRoot=/^\/(?:g|gallery|read|reader|book|comic|manga|chapter)\/[^/]+$/i;

export function readingScope(address) {
  const url=new URL(address);
  if(!/^https?:$/.test(url.protocol))return null;
  const path=url.pathname.replace(/\/+$/,'')||'/';
  const params=new URLSearchParams(url.search);
  let root=path, book=bookRoot.test(path);
  // Never collapse /g/123 and /g/456, or arbitrary numeric profile IDs.
  const paged=path.match(/^(.+?)\/(?:(?:page|p)[-_/]?)?(\d+)(?:\.html?)?$/i);
  if(!book && paged && (bookRoot.test(paged[1]) ||
     /^\/(?:read|reader|book|comic|manga|gallery|chapter)\//i.test(paged[1]) ||
     /\/(?:page|p)[-_/]?\d+(?:\.html?)?$/i.test(path))){
    root=paged[1];
    book=true;
  }
  for(const name of ['p','page','pageNumber']){
    if(params.getAll(name).length===1 && /^\d+$/.test(params.get(name)) &&
       (book || /(?:^|\/)(read|reader|comic|book|manga|chapter|gallery)(?:\/|$)/i.test(path) ||
        ['id','book','chapter','gallery','comic'].some(k=>params.has(k)))){
      params.delete(name);
      book=true;
    }
  }
  // Ordinary fragment anchors don't turn a page. Hash-router paths may
  // identify a different work in the same document.
  let hash='';
  if(/^#!?\//.test(url.hash)){
    hash=url.hash.replace(/^#!/,'#');
    const next=hash.match(/^#(\/(?:g|read|reader|book|comic|manga|gallery|chapter)\/[^/?#]+)\/\d+\/?$/i);
    if(next){hash='#'+next[1];book=true;}
  }
  params.sort();
  return {book,key:JSON.stringify([url.origin,root,params.toString(),hash])};
}

async function fingerprint(scope) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope.key));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}

// Serialize navigation, user actions and cleanup. A late storage write must
// not re-enable translation after Stop or a change of translation provider.
let pending=Promise.resolve();
function serial(task){
  const result=pending.then(task);
  pending=result.catch(()=>{});
  return result;
}

export function readingSession(msg,sender){
  const tab=sender.tab?.id;
  if(sender.id!==chrome.runtime.id || !Number.isInteger(tab) || tab<0 || sender.frameId!==0 ||
     !sender.url || !['start','stop','check'].includes(msg.action))return {ok:false};
  const url=new URL(sender.url);
  if(!/^https?:$/.test(url.protocol))return {ok:false};
  const scope=readingScope(url);
  const key=prefix+tab;
  return serial(async()=>{
    const storage=chrome.storage.session;
    const off={ok:true,on:false,book:scope.book};
    if(msg.action==='stop'){
      await storage.remove(key);
      return off;
    }
    if(msg.action==='start'){
      if(!languages.has(msg.language))return {ok:false};
      await storage.set({[key]:{scope:await fingerprint(scope),language:msg.language}});
      return {...off,on:true,language:msg.language};
    }
    const entry=(await storage.get(key))[key];
    if(!entry || entry.scope!==await fingerprint(scope))return off;
    return {...off,on:true,language:entry.language};
  });
}

export function installReadingCleanup(){
  const storage=chrome.storage?.session;
  if(!storage)return;
  chrome.tabs.onRemoved.addListener(tab=>{serial(()=>storage.remove(prefix+tab));});
  chrome.tabs.onUpdated.addListener((tab,change)=>{
    if(!change.url)return;
    serial(async()=>{
      const key=prefix+tab;
      const entry=(await storage.get(key))[key];
      if(!entry)return;
      const scope=readingScope(change.url);
      if(!scope || entry.scope!==await fingerprint(scope))await storage.remove(key);
    });
  });
  chrome.storage.onChanged.addListener((changes,area)=>{
    const reset=area==='sync' && ['openai','targetLang','provider','allowFallback'].some(k=>k in changes) ||
      area==='local' && ['transmartClientKey','imtModelKeyGeneration'].some(k=>k in changes);
    if(!reset)return;
    serial(async()=>{
      const keys=Object.keys(await storage.get(null)).filter(k=>k.startsWith(prefix));
      if(keys.length)await storage.remove(keys);
    });
  });
}
