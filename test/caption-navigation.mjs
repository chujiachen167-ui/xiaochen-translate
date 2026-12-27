import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const load = file => readFile(new URL('../src/' + file, import.meta.url), 'utf8');
const [defaults, resources, captions] = await Promise.all([
  load('shared/defaults.js'), load('content/caption-track.js'), load('content/youtube.js')
]);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const line = i => 'Line ' + i;
const translate = (text, lang = 'zh-CN') => lang + ' ' + text;

async function player({ shorts = false, native = false, count = 6 } = {}) {
  const route = shorts ? '/shorts/fixture' : '/watch?v=fixture';
  const { window } = new JSDOM(
    '<div id="' + (shorts ? 'shorts-player' : 'movie_player') + '"><video></video>' +
    '<div class="ytp-caption-window-container"><span class="ytp-caption-segment">Line 0</span></div></div>',
    { url: 'https://www.youtube.com' + route, runScripts: 'outside-only' }
  );
  const { document } = window;
  const video = document.querySelector('video');
  const seg = document.querySelector('span');
  Object.defineProperty(seg, 'offsetParent', { value: seg.parentNode });
  const cues = Array.from({ length: count }, (_, i) => ({
    startTime: i, endTime: i + 1, text: line(i)
  }));
  const track = Object.assign(new window.EventTarget(), {
    kind: 'captions', mode: 'showing', cues, activeCues: [cues[0]]
  });
  if (native) Object.defineProperty(video, 'textTracks', { value: [track] });
  let observe, onSettings;
  const requests = [], fetched = [];
  window.PerformanceObserver = class {
    constructor(fn) { observe = fn; }
    observe() {}
    disconnect() {}
  };
  window.fetch = async url => {
    fetched.push(url);
    return Response.json({
      events: cues.map(c => ({ tStartMs: c.startTime * 1000, dDurationMs: 1000, segs: [{ utf8: c.text }] }))
    });
  };
  window.matchMedia = () => ({ matches: true });
  window.eval(defaults);
  const settings = window.IMT_MERGE(window.IMT_DEFAULTS, {youtube: {autoStart: false}});
  const ns = window.__IMT__ = {
    util: { isYouTube: () => true, collapse: t => String(t ?? '').trim() },
    store: { value: settings, load: async () => settings, watch(fn) { onSettings = fn; } },
    configForRequest: ({targetLang, provider, openai}) => ({targetLang, provider, openai}),
    async bg({ texts, target }) {
      requests.push(...texts);
      return { ok: true, results: texts.map(text => translate(text, target)) };
    }
  };
  window.eval(resources);
  window.eval(captions);
  await tick();
  ns.yt.toggle(true);
  await tick();
  return {
    seg, video, track, ns, window, requests, fetched,
    output: () => document.querySelector('.imt-yt-dst')?.textContent || '',
    async resource(...langs) {
      const entries = langs.map(lang => ({
        name: 'https://www.youtube.com/api/timedtext?v=fixture&lang=' + lang,
        initiatorType: 'xmlhttprequest'
      }));
      observe?.({getEntries: () => entries});
      await tick();
    },
    async seek(time) {
      video.currentTime = time;
      video.dispatchEvent(new window.Event('seeking'));
      video.dispatchEvent(new window.Event('seeked'));
      await tick();
    },
    async update(changes, flags = changes) {
      ns.store.value = window.IMT_MERGE(ns.store.value, changes);
      onSettings(ns.store.value, flags);
      await tick();
    },
    close() { ns.yt.disable(); window.close(); }
  };
}

const results = {};
const timeline = await player({ native: true });
try {
  // YouTube can leave both the native cue object and caption DOM on the old line after a seek.
  const before = timeline.requests.length;
  await timeline.seek(4.1);
  results.seek = timeline.output();
  timeline.seg.textContent = line(4);
  await tick();
  await timeline.seek(0.2);
  results.replay = timeline.output();
  results.extraRequests = timeline.requests.length - before;
  timeline.seg.textContent = line(0);
  await tick();
  await timeline.update({ targetLang: 'fr' });
  results.language = timeline.output();
  const beforeSwitch=timeline.requests.length;
  await timeline.update({ provider: 'transmart' });
  assert.equal(timeline.requests.length,beforeSwitch);
  assert.equal(timeline.ns.yt.getState().ytWanted,false);
  timeline.ns.yt.toggle(true);
  await tick();
  const prior = timeline.requests.length;
  await timeline.update({}, { transmartClientKeyChanged: true });
  results.keyRefreshed = timeline.requests.length > prior;
  for (const [changes, flags] of [
    [{provider:'openai'}],
    [{allowFallback: false}],
    [{openai: {model: 'model-b'}}],
    [{}, {imtModelKeyGeneration: true}],
    [{}, {openaiKeyChanged: true}]
  ]) {
    const previous = timeline.requests.length;
    await timeline.update(changes, flags);
    if(!Object.hasOwn(changes,'allowFallback')){
      assert.equal(timeline.requests.length,previous,'No automatic request to a changed model or account');
      assert.equal(timeline.ns.yt.getState().ytWanted,false);
      timeline.ns.yt.toggle(true);
      await tick();
    }
    assert.ok(timeline.requests.length > previous);
  }
  assert.equal(timeline.ns.yt.getState().ytTimeline, 'native');
  assert.equal(timeline.ns.yt.getState().ytStatus, 'ready');
  timeline.window.history.pushState({}, '', '/watch?v=another');
  timeline.window.document.dispatchEvent(new timeline.window.Event('yt-navigate-finish'));
  await tick();
  assert.equal(timeline.output(), '');
  assert.equal(timeline.ns.yt.getState().ytStatus, 'waiting-caption');
} finally { timeline.close(); }

const timed = await player();
try {
  await timed.resource('es', 'fr', 'en');
  results.trackFetches = timed.fetched.length;
  assert.equal(timed.ns.yt.getState().ytTimeline, 'timedtext');
  await timed.seek(3.25);
  results.resourceSeek = timed.output();
  timed.seg.textContent = line(3);
  await tick();
  timed.seg.textContent = 'Nouvelle langue';
  await tick();
  results.changedTrack = timed.output();
  assert.equal(timed.ns.yt.getState().ytTimeline, 'dom');
} finally { timed.close(); }

const dom = await player();
try {
  await dom.seek(2.25);
  results.staleDom = dom.output();
  dom.seg.textContent = line(0);
  await tick();
  assert.equal(dom.output(), translate(line(0)), 'a newly rendered repeated line must be visible');
  dom.seg.textContent = 'New line';
  await tick();
  results.freshDom = dom.output();
  dom.window.history.pushState({}, '', '/watch?v=next');
  dom.window.document.dispatchEvent(new dom.window.Event('yt-navigate-finish'));
  await tick();
  results.staleRoute = dom.output();
} finally { dom.close(); }

const race = await player();
try {
  const { ns, window, seg } = race;
  let resolveOld;
  ns.bg = ({texts, target}) => new Promise(resolve => {
    const finish = () => resolve({ok: true, results: texts.map(text => translate(text, target))});
    if (target === 'zh-CN') resolveOld = finish;
    else finish();
  });
  seg.textContent = 'A sentence';
  await tick();
  assert.equal(ns.yt.getState().ytStatus, 'translating');
  await race.update({ targetLang: 'ja' });
  resolveOld();
  await tick();
  assert.equal(race.output(), 'ja A sentence', 'old-language result arrived after the new translation');
  const container = window.document.querySelector('#movie_player');
  const cc = window.document.createElement('button');
  cc.className = 'ytp-subtitles-button';
  cc.setAttribute('aria-pressed', 'true');
  container.appendChild(cc);
  await tick();
  cc.setAttribute('aria-pressed', 'false');
  await tick();
  assert.equal(ns.yt.getState().ytStatus, 'cc-off');
  assert.equal(race.output(), '');
  cc.setAttribute('aria-pressed', 'true');
  await tick();
  assert.equal(race.output(), 'ja A sentence');
  container.classList.add('ad-showing');
  await tick();
  assert.equal(ns.yt.getState().ytStatus, 'ad');
  assert.equal(race.output(), '');
  container.remove();
  await tick();
  assert.equal(ns.yt.getState().ytStatus, 'waiting-player');
  ns.yt.toggle(false);
  assert.equal(ns.yt.getState().ytStatus, 'off');
} finally { race.close(); }

const shorts = await player({shorts: true});
try {
  await shorts.resource('en');
  results.shorts = shorts.output();
  results.shortsFetches = shorts.fetched.length;
} finally { shorts.close(); }

const delayed = await player({native: true, count: 1020});
try {
  const before = delayed.requests.length;
  delayed.video.currentTime = 1000.2;
  delayed.track.activeCues = [delayed.track.cues[1000]];
  delayed.seg.textContent = line(1000);
  await tick();
  results.catchUpRequests = delayed.requests.length - before;
  results.catchUp = delayed.output();
  results.missed = delayed.ns.yt.getState().ytMissed;
} finally { delayed.close(); }

console.log(JSON.stringify(results));
assert.equal(results.seek, translate(line(4)));
assert.equal(results.replay, translate(line(0)));
assert.equal(results.extraRequests, 0);
assert.equal(results.language, translate(line(0), 'fr'));
assert.equal(results.keyRefreshed, true);
assert.equal(results.trackFetches, 1);
assert.equal(results.resourceSeek, translate(line(3)));
assert.equal(results.changedTrack, translate('Nouvelle langue'));
assert.equal(results.staleDom, '');
assert.equal(results.freshDom, translate('New line'));
assert.equal(results.staleRoute, '');
assert.equal(results.shorts, translate(line(0)));
assert.equal(results.shortsFetches, 1);
assert.ok(results.catchUpRequests <= 19);
assert.equal(results.catchUp, translate(line(1000)));
assert.equal(results.missed, 999);
