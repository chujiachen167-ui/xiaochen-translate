// Real content scripts with a deterministic viewport, clipboard and delayed provider.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {JSDOM} from 'jsdom';

const src = path.resolve(process.argv[2] || '.', 'src');
const {window} = new JSDOM(`<button>上一个焦点</button><p>Several lines of text.</p>
  <article><span>Before</span><div></div><span>After</span></article>`,
  {url:'https://example.test/article', runScripts:'outside-only', pretendToBeVisual:true});
const {document} = window;
const previous = document.querySelector('button');
const text = document.querySelector('p').firstChild;
const [left, right] = Array.from(document.querySelectorAll('span'), el => el.firstChild);
const middle = document.querySelector('div');
let root, host, onChange, clipboard;
const calls = [];
window.chrome = {
  storage:{
    onChanged:{addListener(fn) { onChange = fn; }},
    sync:{async get() { return {provider:'mock', targetLang:'zh-CN'}; }}
  },
  runtime:{onMessage:{addListener() {}}, sendMessage(msg, resolve) { calls.push({msg, resolve}); }}
};
window.navigator.clipboard = {async writeText(value) { clipboard = value; }};
const attach = window.Element.prototype.attachShadow;
window.Element.prototype.attachShadow = function(options) {
  assert.equal(options.mode, 'closed');
  host = this;
  root = attach.call(this, options);
  Object.defineProperties(host, {offsetWidth:{value:80}, offsetHeight:{value:32}});
  return root;
};
const first = {top:100, bottom:120, left:180, right:180, height:20};
const last = {top:510, bottom:530, left:690, right:690, height:20};
window.Range.prototype.getBoundingClientRect = function() {
  if (!this.collapsed) return {...first, width:700, bottom:530};
  return this.startOffset === 0 ? first : last;
};
const $ = id => root.getElementById(id);
function key(node, name, type = 'keydown') {
  return node.dispatchEvent(new window.KeyboardEvent(type, {
    key:name, bubbles:true, composed:true, cancelable:true
  }));
}
function select(from = text, to = text, backwards = false, keyboard = false) {
  const edges = backwards ? [to, to.length, from, 0] : [from, 0, to, to.length];
  window.getSelection().setBaseAndExtent(...edges);
  if (keyboard) key(previous, 'Shift', 'keyup');
  else document.dispatchEvent(new window.MouseEvent('pointerup', {button:0}));
}
function switchTo(code) {
  $('language').value = code;
  $('language').dispatchEvent(new window.Event('change'));
}
const settle = () => new Promise(resolve => setImmediate(resolve));
try {
  for (const script of ['shared/defaults.js','content/core.js','content/selection.js']) {
    window.eval(readFileSync(path.join(src, script), 'utf8'));
  }
  const settings = await window.__IMT__.store.load();
  for (const control of ['<input>', '<textarea>draft</textarea>', '<select></select>',
    '<div contenteditable>draft</div>', '<div role="textbox">draft</div>', '<div data-imt-skip>draft</div>']) {
    middle.innerHTML = control;
    select(left, right);
    assert.ok(!host?.isConnected, 'must skip selections crossing ' + control);
  }
  middle.textContent = 'ordinary text';
  select(left, right);
  assert.ok(host.isConnected);
  middle.setAttribute('contenteditable', 'true');
  $('translate').click();
  assert.equal(host.isConnected, false, 'recheck before sending');
  assert.equal(calls.length, 0);

  previous.focus();
  select(text, text, false, true);
  assert.equal(host.style.top, '537px');
  assert.equal(host.style.left, '690px');
  assert.equal($('translate').textContent, '译选文');
  for (const [name, palette] of Object.entries(window.IMT_PALETTES)) {
    onChange({selectionPalette:{newValue:name}}, 'sync');
    assert.equal(document.documentElement.style.getPropertyValue('--imt-selection-text'), palette.text);
  }
  assert.equal(key(previous, 'Tab'), false);
  assert.equal(root.activeElement, $('translate'));
  assert.equal(calls.length, 0, 'selection and focus must not send');
  $('translate').click();
  assert.ok($('result').querySelector('.thinking'));
  assert.equal(root.activeElement, $('language'));
  assert.equal(calls[0].msg.texts[0], text.data);
  assert.equal(calls[0].msg.target, 'zh-CN');
  switchTo('ja');
  assert.equal(calls[1].msg.target, 'ja');
  assert.equal(calls[1].msg.config.targetLang, 'ja');
  assert.equal(settings.targetLang, 'zh-CN');
  calls[1].resolve({ok:true, results:['日本語の訳文'], provider:'bing'});
  calls[0].resolve({ok:true, results:['旧回复']});
  await settle();
  assert.equal($('result').textContent, '日本語の訳文');
  assert.equal($('result').lang, 'ja');
  assert.equal($('fallback').hidden, false);
  assert.match($('fallback').textContent, /Microsoft/);
  $('copy').click();
  await settle();
  assert.equal(clipboard, '日本語の訳文');
  assert.equal($('copy').textContent, '已复制');
  window.navigator.clipboard = undefined;
  $('copy').click();
  await settle();
  assert.equal($('manual').hidden, false);
  assert.equal($('result').textContent, '日本語の訳文');
  key($('language'), 'Escape');
  assert.equal(host.isConnected, false);
  assert.equal(document.activeElement, previous);
  assert.equal(document.documentElement.hasAttribute('data-imt-selection'), false);

  select(text, text, true);
  assert.equal(host.style.top, '61px');
  assert.equal(host.style.left, '100px');
  $('translate').click();
  assert.equal($('fallback').hidden, true);
  assert.equal(calls[2].msg.target, 'zh-CN', 'new selection uses the saved language');
  calls[2].resolve({ok:false});
  await settle();
  assert.equal($('retry').hidden, false);
  assert.equal($('copy').hidden, true);
  $('retry').click();
  onChange({selectionTranslate:{newValue:false}}, 'sync');
  calls[3].resolve({ok:true, results:['late reply']});
  await settle();
  select();
  assert.equal(host.isConnected, false);
  assert.equal(calls.length, 4);
  console.log('PASS selection guards, keyboard focus, endpoint geometry, palettes, local language, stale replies, copy and retry');
} finally {
  window.close();
}
