(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let settings = null;
  let tab = null;
  let state = null;
  let action = 0;
  let reading = false;
  let providerSelection = 0;
  let cacheRequest = 0;
  let refreshCacheTimer = 0;
  let lastCompleted = 0;

  function send(msg) {
    return new Promise((resolve) => {
      if (!tab || !tab.id) return resolve(null);
      try {
        chrome.tabs.sendMessage(tab.id, msg, {frameId:0}, (res) => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(res || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function bg(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) return resolve(null);
        resolve(res || null);
      });
    });
  }

  function setStatus(text, isError) {
    const el = $('status');
    el.textContent = text || '';
    el.classList.toggle('error', !!isError);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (e) {
      return '';
    }
  }

  function providerLabel(id) {
    if (id === 'google') return 'Google 翻译';
    const p = IMT_PROVIDERS.find((x) => x.id === id);
    return p ? p.label : id;
  }

  function renderFallback(){
    const id=settings.provider;
    $('fallbackChoice').hidden=!['bing','transmart'].includes(id);
    $('chkFallback').checked=settings.allowFallback!==false;
    $('fallbackLabel').textContent=id==='bing'?'失败时允许把原文发给腾讯、Google':'失败时允许把原文发给 Microsoft、Google';
  }
  $('chkFallback').onchange=async e=>{
    const field=e.target;
    field.disabled=true;
    await save({allowFallback:field.checked});
    field.disabled=false;
    renderFallback();
    refreshState();
  };
  function fallbackNote(ids){
    const names={bing:'Microsoft',transmart:'腾讯',google:'Google'};
    return '备用通道已用 '+ids.map(id=>names[id]||id).join('、');
  }

  function fillLangs() {
    const sel = $('selLang');
    sel.innerHTML = '';
    for (const l of IMT_LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.label;
      sel.appendChild(opt);
    }
    sel.value = settings.targetLang;
    const providers = $('selProvider');
    for (const p of IMT_PROVIDERS) providers.add(new Option(p.label, p.id));
    providers.value = settings.provider;
    renderFallback();
  }

  function renderSettings() {
    const host = state?.host || hostOf(tab?.url);
    const on = !!host && settings.autoSites.includes(host);
    $('chkAutoSite').checked = !!settings.autoTranslateAll || on;
    $('chkAutoSite').disabled = !host || !state || !!settings.autoTranslateAll;
    $('autoLabel').textContent = settings.autoTranslateAll ? '已开启全站自动翻译' : '自动翻译此站';
    $('siteHost').textContent = state ? host : '';
    $('siteHost').title = $('siteHost').textContent;
    $('menuLabels').checked=!!settings.translateButtons;
    $('menuFirst').checked=settings.narrowFirst!==false;
    $('menuFirst').disabled=settings.uiTerms===false;
    renderSize();
  }

  function renderSize() {
    const video = state?.videoPage || (state?.ytEmbedded && state.ytWanted);
    const size = video ? settings.youtube.fontSize : Math.round(settings.fontScale * 100);
    $('scaleLabel').textContent = video ? '字幕字号' : '译文字号';
    $('sizeReset').textContent = size + (video ? ' px' : '%');
    $('sizeDown').disabled = size <= (video ? 16 : 80);
    $('sizeUp').disabled = size >= (video ? 44 : 140);
  }

  async function save(patch) {
    try {
      await chrome.storage.sync.set(patch);
      Object.assign(settings, patch);
      return true;
    } catch {
      setStatus('未能保存，请重试。', true);
      return false;
    }
  }

  async function changeSize(direction) {
    const video = state?.videoPage || (state?.ytEmbedded && state.ytWanted);
    const size = video ? settings.youtube.fontSize : Math.round(settings.fontScale * 100);
    const next = direction ? size + (video ? 2 : 5) * direction : (video ? 26 : 100);
    const patch = video
      ? {youtube:{...settings.youtube, fontSize: Math.max(16, Math.min(44, next))}}
      : {fontScale:Math.max(80, Math.min(140, next)) / 100};
    if (await save(patch)) renderSize();
  }
  $('sizeUp').onclick = () => changeSize(1);
  $('sizeDown').onclick = () => changeSize(-1);
  $('sizeReset').onclick = () => changeSize(0);

  for (const [id,key] of [['menuLabels','translateButtons'],['menuFirst','narrowFirst']]) {
    $(id).onchange=async e=>{
      const node=e.target;
      node.disabled=true;
      if (!await save({[key]:node.checked})) node.checked=!node.checked;
      node.disabled=false;
      refreshState();
    };
  }
  let listVersion=0, listOffset=0, lastHint=0, lastRevision=0, lastDirect=0;
  let searchTimer;
  $('compactSearch').oninput=()=>{
    clearTimeout(searchTimer);
    clearCompact();
    searchTimer=setTimeout(loadCompact,110);
  };
  function clearCompact() {
    listVersion++;
    listOffset=0;
    $('compactList').replaceChildren();
    $('compactMore').hidden=true;
  }
  async function loadCompact() {
    const v=++listVersion;
    $('compactMore').disabled=true;
    const result=await send({type:'imt:get-compact',offset:listOffset,query:$('compactSearch').value});
    if (v!==listVersion || !$('compactDetails').open) return;
    const rows=document.createDocumentFragment();
    for (const [original,translated] of result?.rows || []) {
      const row=document.createElement('div');
      const from=document.createElement('span');
      const to=document.createElement('b');
      from.dir=to.dir='auto';
      from.textContent=original;
      to.textContent=translated;
      row.append(from,to);
      rows.append(row);
    }
    $('compactList').append(rows);
    if (!$('compactList').childElementCount) $('compactList').textContent=$('compactSearch').value?'没有找到匹配项。':'当前没有可显示的译文。';
    listOffset=result?.next||0;
    $('compactMore').disabled=false;
    $('compactMore').hidden=!listOffset;
  }
  $('compactDetails').ontoggle=()=>{
    clearCompact();
    if ($('compactDetails').open) loadCompact();
    else {clearTimeout(searchTimer);$('compactSearch').value='';}
  };
  $('compactMore').onclick=loadCompact;
  let chosenFrame='', frameSignature='';
  const embedPicker=$('embedPicker');
  embedPicker.onchange=()=>{
    chosenFrame=embedPicker.value;
    ++action;
    $('ytReview').open=false;
    setStatus('');
    refreshState();
  };

  function renderPlayers(video,subtitlesOn) {
    const card=$('ytCard'), embedded=!!state.ytEmbedded;
    const selection=state.ytFrames || [];
    if (!selection.some(item=>item.id===chosenFrame)) chosenFrame='';
    card.hidden=!(state.isYouTube || embedded);
    if (embedded!==card.classList.contains('embedded')) {
      card.classList.toggle('embedded',embedded);
      if (embedded) $('mainAction').after(card);
      else $('btnReader').before(card);
    }
    $('secondaryLabel').textContent=video?'网页正文':embedded?'内嵌 YouTube':'YouTube 双语字幕';
    $('btnSubtitle').hidden=!!state.ytPending;
    $('btnSubtitle').setAttribute('aria-pressed',String(subtitlesOn));
    const fallback=!!state.ytPending || (subtitlesOn && ['no-cc','player-error','waiting-player'].includes(state.ytStatus));
    const link=$('ytOpenSource');
    link.hidden=!(embedded && fallback && /^[\w-]{11}$/.test(state.ytVideoId || ''));
    if (link.hidden) link.removeAttribute('href');
    else link.href='https://www.youtube.com/watch?v='+state.ytVideoId;
    embedPicker.hidden=selection.length<2;
    const signature=JSON.stringify(selection);
    if (signature!==frameSignature) {
      frameSignature=signature;
      embedPicker.replaceChildren(...selection.map((item,i)=>{
        const label=(i+1)+' · '+(item.playing?'播放中 · ':'')+(item.on?'字幕已开 · ':'')+item.title;
        return new Option(label,item.id);
      }));
    }
    if (state.ytEmbedId && embedPicker.value!==state.ytEmbedId) embedPicker.value=state.ytEmbedId;
    if (embedded) embedPicker.title=embedPicker.selectedOptions[0]?.text || '';
  }

  function renderImages(){
    const show=state.imagePage && (!state.videoPage || state.imagesOn || state.imageBook);
    $('pictureCard').hidden=!show;
    if(!show)return;
    const on=!!state.imagesOn, button=$('btnImages');
    button.textContent=on?'停止并还原':'连续翻译图片';
    button.setAttribute('aria-pressed',String(on));
    $('pictureSource').value=state.imageSource||'auto';
    const detail=$('pictureStatus');
    const paid=settings?.provider==='openai';
    const used=state.imageFallbacks;
    detail.hidden=!on && !state.imageBook && !paid && !used?.length && !state.imageIssue;
    const parts=[];
    if(state.imageBook)parts.push(on?'本书翻页自动译已开启':'开启后本书翻页自动译');
    else if(on)parts.push('本页连续翻译');
    if(on){
      if(state.imagesBusy)parts.push('翻译中');
      else if(state.imagesReady)parts.push(state.imagesReady+' 张已显示译文');
      else if(!state.imagesFailed)parts.push('等待图片');
      if(state.imagesFailed)parts.push(state.imagesFailed+' 张保留原图');
    }else if(paid)parts.push('接口可能计费');
    if(state.imageIssue)parts.push(state.imageIssue);
    if(used?.length)parts.push(fallbackNote(used));
    detail.textContent=parts.join(' · ');
  }
  async function setImages(on){
    ++action;
    $('btnImages').disabled=$('pictureSource').disabled=true;
    const result=await send({type:'imt:set-images',on,language:$('pictureSource').value});
    $('btnImages').disabled=$('pictureSource').disabled=false;
    if(result?.ok){
      Object.assign(state,result);
      renderImages();
      setStatus('');
    } else setStatus('请刷新网页再试。',true);
  }
  $('btnImages').onclick=()=>setImages(!state.imagesOn);
  $('pictureSource').onchange=()=>setImages(state.imagesOn?true:undefined);

  function renderState() {
    const btn = $('btnPage');
    const enabled = !!(state && state.enabled);
    $('btnPageLabel').textContent = enabled ? '恢复原文' : state?.imageBook ? '翻译网页文字' : '翻译此页面';
    btn.classList.toggle('active', enabled);
    const subtitlesOn = !!(state && (state.ytWanted || state.ytEnabled));
    $('subtitleLabel').textContent = subtitlesOn ? '关闭双语字幕' : '开启双语字幕';
    const video = !!state?.videoPage;
    $('selectionHint').hidden = video || settings.selectionTranslate === false;
    const main = video ? $('btnSubtitle') : btn;
    const secondary = video ? btn : $('btnSubtitle');
    if (main.parentNode !== $('mainAction')) {
      $('mainAction').append(main);
      $('secondaryLabel').parentNode.append(secondary);
    }
    main.className = 'primary';
    main.classList.toggle('active', video ? subtitlesOn : enabled);
    secondary.className = 'row-action';
    renderPlayers(video,subtitlesOn);
    renderImages();
    const p = state.pageProgress;
    $('pageProgress').hidden = !enabled || !p;
    $('menuPrefs').hidden=video;
    const direct=enabled && p?.compactDirect || 0;
    const hint=(enabled && p?.compactHint || 0)+direct;
    $('compactDetails').hidden=!hint;
    if (!hint) $('compactDetails').open=false;
    const revision=enabled && p?.compactRevision || 0;
    if (hint!==lastHint || revision!==lastRevision || direct!==lastDirect) {
      lastDirect=direct;
      lastHint=hint;
      lastRevision=revision;
      $('compactTitle').textContent=direct?'窄处 '+hint+' 项 · 悬停切换语言':hint+' 处已收起 · 悬停查看译文';
      clearCompact();
      if (hint && $('compactDetails').open) loadCompact();
    }
    if (enabled && p) {
      $('pageProgress').dataset.tone = p.failed ? 'error' : p.busy ? 'busy' : 'ready';
      const details = ['已处理 ' + p.done + ' 段'];
      if (p.pending) details.push(p.pending + ' 段待译');
      if (p.failed) details.push(p.failed + ' 段失败');
      if (p.fallbacks?.length) details.push(fallbackNote(p.fallbacks));
      const summary = !p.done && !p.failed && !p.pending ?
        (p.busy ? '正在查找正文…' : '暂未找到需要翻译的正文') : details.join(' · ');
      if ($('pageSummary').textContent !== summary) $('pageSummary').textContent = summary;
      $('btnRetry').hidden = !p.failed;
    }
    const completed = (enabled ? p?.done || 0 : 0) + (subtitlesOn ? state.ytShown || 0 : 0);
    if (completed !== lastCompleted && !refreshCacheTimer) {
      refreshCacheTimer = setTimeout(() => {
        refreshCacheTimer = 0;
        loadCache();
      }, 300);
    }
    lastCompleted = completed;
    renderSize();
    renderDelivery(state, subtitlesOn);
  }

  function renderDelivery(snapshot, subtitlesOn) {
    const info = snapshot.ytDelivery;
    $('ytReadout').hidden = !subtitlesOn && !snapshot.ytPending;
    renderReview(snapshot,subtitlesOn);
    const status = snapshot.ytPending ? 'waiting-embed' : snapshot.ytStatus;
    const source = {native:'原生时间轴', timedtext:'字幕时间轴', dom:'逐句读取'}[snapshot.ytTimeline];
    const states = { 'waiting-embed':'请先在网页中播放视频', 'start-embed':'播放视频后自动翻译字幕',
      'no-cc':'未检测到可用的 CC 字幕', 'player-error':'内嵌播放器暂时无法播放', 'waiting-player':'等待播放器就绪', 'cc-off':'请在播放器打开 CC 字幕',
      'waiting-caption':'正在等下一句字幕', translating:'正在翻译当前句…', ready:'双语字幕已上屏', growing:'字幕还在增长，已显示部分译文',
      error:'当前句翻译失败，请检查通道', ad:'广告结束后继续' };
    $('ytState').dataset.tone = status === 'ready' ? 'ready' : status === 'error' ? 'error' : 'wait';
    $('ytState').textContent = [states[status] || '等待字幕', source].filter(Boolean).join(' · ');
    const coverage = snapshot.ytCount ? '按时上屏 ' + snapshot.ytShown + '/' + snapshot.ytCount +
      ' 句' + (snapshot.ytPartial ? ' · 仅部分 ' + snapshot.ytPartial + ' 句' : '') + ' · 错过 ' + snapshot.ytMissed + ' 句' : '';
    const latest = info ? (info.cached ? '缓存' : providerLabel(info.provider)) + ' · 最近上屏 ' + info.delayMs + ' 毫秒' : '';
    const issue=snapshot.ytIssue ? snapshot.ytIssue+(snapshot.ytBlocked?'，修正后重新开启双语字幕':'') : '';
    $('ytDelivery').textContent = [issue,coverage,latest].filter(Boolean).join('\n');
    $('ytDelivery').hidden = !issue && !coverage && !latest;
  }

  let reviewSignature='';
  function renderReview(snapshot,enabled) {
    const details=$('ytReview'),list=$('ytReviewList');
    const count=enabled && snapshot.ytReviewCount || 0;
    details.hidden=!count;
    if (!count) details.open=false;
    $('ytReviewTitle').textContent='回看漏句 · 最近 '+count+' 句';
    if (!details.open) {
      list.replaceChildren();
      reviewSignature='';
      return;
    }
    if (!snapshot.ytReview) return;
    const signature=JSON.stringify(snapshot.ytReview);
    if (reviewSignature===signature) return;
    reviewSignature=signature;
    const nodes=snapshot.ytReview.map(row=>{
      const item=document.createElement('li');
      const stamp=document.createElement(row.seekable?'button':'span');
      stamp.className='yt-time';
      const sec=Math.max(0,Math.floor(row.time));
      stamp.textContent=Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
      if (row.seekable) {
        stamp.type='button';
        stamp.title='跳回这一句';
        stamp.setAttribute('aria-label',stamp.title+' '+stamp.textContent);
        stamp.onclick=async()=>{
          const result=await send({type:'imt:seek-caption',id:row.id,embedId:snapshot.ytEmbedId});
          if (!result?.ok) setStatus('这句已不在可回放范围内。',true);
          else setStatus('已回到 '+stamp.textContent);
          refreshState();
        };
      }
      const text=document.createElement('div');
      const src=document.createElement('span'),dst=document.createElement('strong');
      src.textContent=row.source;
      dst.textContent=row.translation ? row.translation+(row.partial?'…（部分）':'') :
        row.pending?'正在翻译…':row.failed?'翻译失败':'仅有原文';
      text.append(src,dst);
      item.append(stamp,text);
      return item;
    });
    list.replaceChildren(...nodes);
  }
  $('ytReview').ontoggle=()=>{
    if ($('ytReview').open) refreshState();
    else {
      $('ytReviewList').replaceChildren();
      reviewSignature='';
      if (state) delete state.ytReview;
    }
  };

  async function refreshState() {
    if (reading || $('btnPage').disabled || $('btnSubtitle').disabled || $('btnImages').disabled) return;
    const token = action;
    reading = true;
    try {
      const latest = await send({type:'imt:get-state',review:$('ytReview').open,embedId:chosenFrame || ($('ytReview').open ? state?.ytEmbedId : undefined)});
      if (!latest || token !== action) return;
      state = latest;
      renderState();
    } finally { reading = false; }
  }

  function humanBytes(n) {
    if (!n) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  async function loadCache() {
    const request = ++cacheRequest;
    const res = await bg({ type: 'imt:cache-stats' });
    if (request !== cacheRequest) return;
    if (res && res.ok) {
      $('cacheInfo').textContent = `缓存 ${res.count.toLocaleString('zh-CN')} 条 · ${humanBytes(res.bytes)}`;
    } else {
      $('cacheInfo').textContent = '缓存不可用';
    }
  }

  async function init() {
    $('buildNumber').textContent=chrome.runtime.getManifest?.().version||'';
    settings = IMT_MERGE(IMT_DEFAULTS, await chrome.storage.sync.get(null));
    fillLangs();
    window.IMT_SELECT?.enhance($('selLang'));
    window.IMT_SELECT?.enhance($('selProvider'));
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = t;
    renderSettings();

    if (!tab) {
      setStatus('无法获取当前标签页');
      $('btnPage').disabled = true;
      return;
    }

    state = await send({ type: 'imt:get-state' });
    if (!state) {
      $('chkAutoSite').disabled = true;
      $('btnPage').disabled = true;
      $('btnSubtitle').disabled = true;
      const url = tab.url || '';
      const internal = /^(chrome|edge|about|devtools|chrome-extension|extension):/i.test(url);
      setStatus(
        internal
          ? '当前页不支持网页翻译，仍可点「文件翻译」。'
          : '请刷新网页后重试。翻译本地文件请点「文件翻译」。'
      );
    } else {
      $('btnPage').disabled = false;
      renderSettings();
      renderState();
    }
    loadCache();
    if (state) {
      const timer = setInterval(refreshState, 850);
      window.addEventListener('pagehide', () => clearInterval(timer), {once:true});
    }
    if (window.IMT_TILT) window.IMT_TILT.scan(document, 1.2);
  }

  $('btnPage').addEventListener('click', async () => {
    if (!state) return;
    ++action;
    const next = !state.enabled;
    $('btnPage').disabled = true;
    const res = await send({ type: 'imt:set-page', on: next });
    $('btnPage').disabled = false;
    if (res && res.ok) {
      state.enabled = !!res.enabled;
      state.pageProgress = null;
      refreshState();
      renderState();
      setStatus('');
    } else {
      setStatus('操作失败，请刷新页面后重试。', true);
    }
  });

  $('selLang').addEventListener('change', async (e) => {
    const value = e.target.value;
    if (await save({targetLang:value})) setStatus('已切换到 ' + IMT_LANG_LABEL(value));
    else {
      $('selLang').value = settings.targetLang;
      window.IMT_SELECT?.syncAll();
    }
  });

  $('selProvider').addEventListener('change', async (e) => {
    const id = e.target.value;
    const current = ++providerSelection;
    let ready = true;
    if (id === 'openai') {
      const result = await bg({type:'imt:key-status'});
      ready = result?.ok && (result.hasKey || result.local);
    } else if (id === 'transmart') {
      ready = !!(await chrome.storage.local.get('transmartClientKey').catch(() => ({}))).transmartClientKey;
    }
    if (current !== providerSelection) return;
    $('configure').hidden = !!ready;
    if (!ready) setStatus('请先配置' + providerLabel(id) + '。仍使用' + providerLabel(settings.provider) + '。');
    if (!ready || !await save({provider:id})) {
      $('selProvider').value = settings.provider;
      window.IMT_SELECT?.syncAll();
      return;
    }
    renderFallback();
    setStatus(id === 'mock' ? '演示模式仅生成示例译文。' :
      id === 'openai' ? '原任务需重新开启。新页面自动翻译可能计费。' : '已切换到 ' + providerLabel(id) + '，原任务需重新开启。');
    refreshState();
  });

  $('btnRetry').onclick = async () => {
    $('btnRetry').disabled = true;
    ++action;
    const result = await send({type:'imt:retry-page'});
    $('btnRetry').disabled = false;
    setStatus(result?.ok ? '' : '重试失败，请刷新页面。', !result?.ok);
    refreshState();
  };

  $('chkAutoSite').addEventListener('change', async (e) => {
    const host = state?.host || hostOf(tab?.url);
    if (!host) return;
    const set = new Set(settings.autoSites || []);
    if (e.target.checked) set.add(host);
    else set.delete(host);
    if (!await save({autoSites:[...set]})) { renderSettings(); return; }
    setStatus(settings.autoSites.includes(host) ? `已加入自动翻译：${host}` : `已取消自动翻译：${host}`);
  });

  $('btnSubtitle').addEventListener('click', async () => {
    if (!state || (!state.isYouTube && !state.ytEmbedded) || state.ytPending) return;
    if (chosenFrame && chosenFrame!==state.ytEmbedId) return refreshState();
    ++action;
    const want = !(state.ytWanted || state.ytEnabled);
    const button = $('btnSubtitle');
    button.disabled = embedPicker.disabled = true;
    const res = await send({ type: 'imt:set-yt', on: want, embedId:state.ytEmbedId });
    button.disabled = embedPicker.disabled = false;
    if (!res || !res.ok) {
      setStatus(res?.error || '字幕操作失败，请刷新视频页后重试。', true);
      refreshState();
      return;
    }
    if (state.ytEmbedded) chosenFrame=state.ytEmbedId;
    state.ytEnabled = !!res.enabled;
    state.ytWanted = want;
    renderState();
    setStatus(want ? '' : '双语字幕已关闭');
    refreshState();
  });

  $('btnReader').addEventListener('click', async () => {
    try {
      await chrome.tabs.create({url:chrome.runtime.getURL('src/reader/index.html')});
      window.close();
    } catch { setStatus('文件翻译页未能打开，请重新加载扩展。', true); }
  });
  $('btnSettings').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('configure').addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('btnClear').addEventListener('click', async () => {
    $('btnClear').disabled = true;
    const result = await bg({ type: 'imt:cache-clear' });
    $('btnClear').disabled = false;
    setStatus(result?.ok ? '已清除，后续译文仍会缓存。' : '清除缓存失败，请重试。', !result?.ok);
    loadCache();
  });

  init().catch((e) => setStatus('初始化失败：' + (e && e.message), true));
})();
