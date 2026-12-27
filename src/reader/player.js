// Local video preview for an imported, pretranslated timeline. Nothing is fetched here.
const icon = {
  play:'<path d="M7 4 20 12 7 20Z" fill="currentColor"/>',
  pause:'<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  prev:'<path d="M5 5v14M19 5 8 12l11 7Z"/>',
  next:'<path d="M19 5v14M5 5l11 7-11 7Z"/>',
  sound:'<path d="M3 9h4l5-4v14l-5-4H3Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  silent:'<path d="M3 9h4l5-4v14l-5-4H3Zm13 0 6 6m0-6-6 6"/>',
  expand:'<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
  collapse:'<path d="M4 9h5V4m6 0v5h5m0 6h-5v5m-6 0v-5H4"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  file:'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3Z"/>'
};
function svg(key) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon[key]}</svg>`;
}
function button(action, label, key = action) {
  return `<button type="button" data-p="${action}" title="${label}" aria-label="${label}">${svg(key)}</button>`;
}
function clock(t) {
  const total = Number.isFinite(t) ? Math.max(0, Math.floor(t)) : 0;
  const digits = n => String(n).padStart(2, '0');
  return (total >= 3600 ? Math.floor(total / 3600) + ':' : '') +
    digits(Math.floor(total / 60) % 60) + ':' + digits(total % 60);
}

// Cues may overlap or arrive out of order. Keep their original document indices.
function indexCues(timeline) {
  const cues = timeline.map((cue, i) => ({
    index: Number.isInteger(cue.index) ? cue.index : i,
    start: cue.start, end: cue.end, text: String(cue.text || ''),
    translation: String(cue.translation || '').trim()
  })).filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start);
  cues.sort((a, b) => a.start - b.start);
  let maxEnd = 0;
  for (const c of cues) c.maxEnd = maxEnd = Math.max(maxEnd, c.end);
  return cues;
}

export function mountPlayer(host, {onCue, onSeekSegment} = {}) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const controller = new win.AbortController();
  const {signal} = controller;
  const root = doc.createElement('section');
  root.className = 'imt-local-player';
  root.setAttribute('aria-label', '本机视频与字幕');
  root.innerHTML = `
    <div class="lp-source">
      <input data-p="file" type="file" accept=".mp4,.m4v,.webm,.mov,.ogv" hidden>
      <button type="button" data-p="pick">${svg('file')}<span>选择本机视频</span></button>
      <span data-p="name" dir="auto">视频仅在本机播放</span>
      ${button('close','移除视频')}
    </div>
    <div class="lp-screen" hidden>
      <div class="lp-stage">
        <video playsinline preload="metadata" aria-label="本机视频"></video>
        <div class="lp-lines"></div>
      </div>
      <div class="lp-controls">
        <input data-p="position" type="range" min="0" max="1" step="0.01" value="0" aria-label="视频进度">
        <div class="lp-row">
          ${button('prev','上一句')}${button('play','播放')}${button('next','下一句')}
          <span class="lp-time" dir="ltr">00:00 / 00:00</span>
          <select data-p="sub" aria-label="字幕显示" title="字幕显示">
            <option value="both">双语</option><option value="translation">译文</option><option value="original">原文</option>
          </select>
          <select data-p="rate" aria-label="播放速度" title="播放速度">
            ${[0.5,0.75,1,1.25,1.5,1.75,2,2.5,3].map(n => `<option value="${n}"${n === 1 ? ' selected' : ''}>${n}×</option>`).join('')}
          </select>
          ${button('sound','静音')}${button('expand','全屏')}
        </div>
      </div>
    </div>
    <p class="lp-status" role="status"></p>`;
  host.replaceChildren(root);
  const get = name => root.querySelector('[data-p="' + name + '"]');
  const screen = root.querySelector('.lp-screen');
  const video = root.querySelector('video');
  const lines = root.querySelector('.lp-lines');
  const note = root.querySelector('.lp-status');
  const time = root.querySelector('.lp-time');
  const slider = get('position');
  const prevButton = get('prev'), nextButton = get('next');
  let url = '', ready = false, frame = 0, pending = -1, error = '';
  let cues = [], byIndex = new Map(), missing = 0;
  let active = -1, visible = '', prev = -1, next = -1, preferred = -1;
  const listen = (element, event, handler) => element.addEventListener(event, handler, {signal});

  function control(name, key, label) {
    const el = get(name);
    el.title = label;
    el.setAttribute('aria-label', label);
    el.innerHTML = svg(key);
  }
  function status() {
    get('close').hidden = !url;
    screen.hidden = !ready;
    get('pick').querySelector('span').textContent = url ? '更换视频' : '选择本机视频';
    note.classList.toggle('lp-error', !!error);
    note.textContent = error || (url && !ready ? '正在读取视频…' :
      !url && pending >= 0 ? '选入对应视频后，将从所选句开始。' :
      missing ? `还有 ${missing} 句未译。建议先点「翻译全部」，再播放双语字幕。` : '');
    note.hidden = !note.textContent;
  }
  function renderLines(positions) {
    const signature = positions.join(',');
    if (signature === visible) return;
    visible = signature;
    const blocks = [];
    for (const position of positions) {
      const cue = cues[position];
      const block = doc.createElement('div');
      const mode = get('sub').value;
      function line(text, css) {
        const el = doc.createElement('span');
        el.dir = 'auto';
        el.className = css;
        el.textContent = text;
        block.append(el);
      }
      if (mode !== 'translation' || !cue.translation) line(cue.text, 'lp-original');
      if (mode !== 'original' && cue.translation && (mode === 'translation' || cue.translation !== cue.text)) {
        line(cue.translation, 'lp-translated');
      }
      blocks.push(block);
    }
    lines.replaceChildren(...blocks);
  }
  function highlight(index) {
    if (active === index) return;
    active = index;
    onCue?.(index);
  }
  function sync() {
    if (!ready || signal.aborted) return;
    // Use the media clock at every paint, including while seeking or changing rate.
    const t = Math.round(video.currentTime * 1000) / 1000;
    const stamp = clock(t) + ' / ' + clock(video.duration);
    if (time.textContent !== stamp) {
      time.textContent = stamp;
      slider.setAttribute('aria-valuetext', stamp);
    }
    if (Math.abs(Number(slider.value) - t) >= 0.005) slider.value = t;
    let lo = 0, hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cues[mid].start <= t) lo = mid + 1;
      else hi = mid;
    }
    const positions = [];
    if (!video.ended) {
      for (let i = lo - 1; i >= 0 && cues[i].maxEnd > t; i--) {
        if (cues[i].end > t) positions.push(i);
      }
    }
    if (!positions.includes(preferred) || t > cues[preferred].start + 0.001) preferred = -1;
    const focus = preferred >= 0 ? preferred : (positions[0] ?? -1);
    // After a short overlapping cue ends, the underlying cue is visible again.
    // Do not let “next” jump backwards to the short cue that just disappeared.
    prev = preferred >= 0 ? preferred - 1 : lo - (focus >= 0 && focus === lo - 1 ? 2 : 1);
    next = preferred >= 0 ? preferred + 1 : lo;
    const first = prev < 0, last = next >= cues.length || cues[next].start >= video.duration;
    if (prevButton.disabled !== first) prevButton.disabled = first;
    if (nextButton.disabled !== last) nextButton.disabled = last;
    renderLines(positions.reverse());
    highlight(focus < 0 ? -1 : cues[focus].index);
  }
  function seek(index) {
    const pos = byIndex.get(index);
    if (signal.aborted || pos === undefined) return false;
    if (!ready) {
      pending = index;
      status();
      return true;
    }
    if (cues[pos].start >= video.duration) {
      error = '这一句超出了视频时长，请核对字幕和视频。';
      status();
      return false;
    }
    error = '';
    status();
    preferred = pos;
    video.currentTime = cues[pos].start;
    sync();
    return true;
  }
  function step(position) {
    const cue = cues[position];
    if (cue && seek(cue.index)) onSeekSegment?.(cue.index);
  }
  function stopFrame() {
    win.cancelAnimationFrame(frame);
    frame = 0;
  }
  function ticking() {
    frame = 0;
    sync();
    if (!signal.aborted && ready && !video.paused && !video.ended) frame = win.requestAnimationFrame(ticking);
  }
  function playState() {
    stopFrame();
    if (video.paused || video.ended || !ready) {
      control('play','play',video.ended ? '重播' : '播放');
      sync();
    } else {
      control('play','pause','暂停');
      ticking();
    }
  }
  async function togglePlay() {
    if (!ready) return;
    if (!video.paused) return video.pause();
    const source = url;
    if (video.ended) video.currentTime = 0;
    error = '';
    status();
    try { await video.play(); }
    catch (e) {
      if (signal.aborted || source !== url || e.name === 'AbortError') return;
      error = '无法播放，请检查本机视频格式。';
      status();
    }
  }
  function release() {
    ready = false;
    if (doc.fullscreenElement === screen) doc.exitFullscreen().catch(() => {});
    pending = preferred = -1;
    stopFrame();
    if (url) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      win.URL.revokeObjectURL(url);
      url = '';
    }
    renderLines([]);
    get('name').textContent = '视频仅在本机播放';
    get('name').title = '';
    error = '';
    status();
    if (!signal.aborted) highlight(-1);
  }
  function fail() {
    release();
    error = '视频无法读取，请换用浏览器支持的 MP4 或 WebM 文件。';
    status();
  }
  listen(get('pick'), 'click', () => get('file').click());
  listen(get('file'), 'change', e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.size || !/\.(mp4|m4v|mov|webm|ogv)$/i.test(file.name)) {
      error = '请选择有效的 MP4、WebM、MOV 或 OGV 本机视频。';
      status();
      return;
    }
    const requested = pending;
    release();
    pending = requested;
    get('name').textContent = get('name').title = file.name;
    url = win.URL.createObjectURL(file);
    video.src = url;
    status();
  });
  listen(get('close'), 'click', release);
  listen(video, 'error', () => { if (url && video.error) fail(); });
  listen(video, 'loadedmetadata', () => {
    if (!url || video.currentSrc !== url) return;
    if (!video.videoWidth || !video.videoHeight) return fail();
    ready = true;
    slider.max = Number.isFinite(video.duration) ? video.duration : cues.at(-1)?.end || 1;
    slider.value = 0;
    video.playbackRate = Number(get('rate').value);
    status();
    const target = pending;
    pending = -1;
    if (target >= 0) seek(target);
    playState();
  });
  listen(video, 'durationchange', () => {
    if (Number.isFinite(video.duration)) slider.max = video.duration;
  });
  for (const event of ['play','pause','ended']) listen(video, event, playState);
  for (const event of ['seeking','seeked','timeupdate','ratechange','loadeddata']) listen(video, event, sync);
  listen(doc, 'visibilitychange', sync);
  listen(get('play'), 'click', togglePlay);
  listen(video, 'click', togglePlay);
  listen(prevButton, 'click', () => step(prev));
  listen(nextButton, 'click', () => step(next));
  listen(get('rate'), 'change', e => { video.playbackRate = Number(e.target.value); });
  listen(get('sub'), 'change', () => { visible = null; sync(); });
  listen(slider, 'input', () => {
    if (!ready) return;
    error = '';
    status();
    preferred = -1;
    video.currentTime = Number(slider.value);
    sync();
  });
  listen(get('sound'), 'click', () => {
    video.muted = !video.muted;
    control('sound',video.muted ? 'silent' : 'sound', video.muted ? '取消静音' : '静音');
  });
  get('expand').hidden = !doc.fullscreenEnabled;
  listen(get('expand'), 'click', async () => {
    try {
      if (doc.fullscreenElement === screen) await doc.exitFullscreen();
      else await screen.requestFullscreen();
    } catch {
      error = '无法进入全屏，可在当前窗口继续播放。';
      status();
    }
  });
  listen(doc, 'fullscreenchange', () => {
    const expanded = doc.fullscreenElement === screen;
    control('expand',expanded ? 'collapse' : 'expand', expanded ? '退出全屏' : '全屏');
  });
  status();
  return {
    update(timeline) {
      if (signal.aborted) return;
      cues = indexCues(timeline);
      byIndex = new Map(cues.map((cue,i) => [cue.index,i]));
      missing = cues.filter(c => !c.translation).length;
      if (!byIndex.has(pending)) pending = -1;
      preferred = -1;
      visible = null;
      sync();
      status();
    },
    seek,
    dispose() {
      if (signal.aborted) return;
      controller.abort();
      release();
      root.remove();
      cues = [];
      byIndex.clear();
    }
  };
}
