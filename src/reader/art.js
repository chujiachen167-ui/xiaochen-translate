import {drawTranslation} from './image.js';

const $ = id => document.getElementById(id);
const frame = $('frame');
const place = (node,box) => Object.assign(node.style,{
  left:100*box.x+'%',top:100*box.y+'%',width:100*box.w+'%',height:100*box.h+'%'
});
let anchor = null, tool = '', zoom = 100, rendered = true, page;
let onBox, onJump;

export function setArtHandlers(select,jump) {
  onBox = select;
  onJump = jump;
}
export function focusRegion(index,scroll=false) {
  const layer = $('regions');
  layer.querySelector('.on')?.classList.remove('on');
  const target = layer.querySelector('[data-line="'+index+'"]');
  if (target) {
    target.classList.add('on');
    if (scroll) target.scrollIntoView({block:'nearest',inline:'nearest'});
  }
}

function draw() {
  if (!page?.preview) return;
  const hasOverlay = page.segments.some(s=>s.box && s.translation);
  $('imageMode').hidden = !hasOverlay;
  $('imageMode').textContent = rendered ? '查看原图' : '查看译图';
  const output=hasOverlay && (rendered || page.placed===undefined) ? drawTranslation(page.preview,page.segments) : null;
  if (output) page.placed=output.placed.length;
  if (!hasOverlay) page.placed=0;
  const canvas=rendered && output ? output : page.preview;
  $('sheet').replaceChildren(canvas);
}
export function setArt(current,kind,reset=true) {
  const changed = page !== current;
  if (kind==='image') delete current.placed;
  page = current;
  setTool('');
  if (changed && reset) {
    setZoom(100);
    rendered = kind === 'image';
    $('viewport').scrollTo(0,0);
  }
  $('regions').replaceChildren();
  if (!page?.preview) {
    $('sheet').replaceChildren();
    return;
  }
  draw();
  const fragment = document.createDocumentFragment();
  page.segments.forEach((s,i)=>{
    if (!s.box) return;
    const b = document.createElement('button');
    b.className = 'region';
    place(b,s.box);
    b.dataset.line = i;
    b.setAttribute('aria-label','定位第 '+(i+1)+' 段');
    b.onclick = () => onJump(i);
    fragment.append(b);
  });
  $('regions').append(fragment);
}
export function paintImage(page) {
  const canvas = drawTranslation(page.preview,page.segments);
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('图片过大，请换用小一点的原图。')),'image/png'));
}
function setZoom(value) {
  zoom = Math.max(50,Math.min(350,value));
  frame.style.width = zoom+'%';
  $('zoom').textContent = zoom+'%';
  $('zoomOut').disabled = zoom<=50;
  $('zoomIn').disabled = zoom>=350;
}
$('zoomOut').onclick=()=>setZoom(zoom-25);
$('zoomIn').onclick=()=>setZoom(zoom+25);
$('zoom').onclick=()=>setZoom(100);
$('imageMode').onclick=()=>{ rendered=!rendered; draw(); };

function setTool(next) {
  tool = next;
  anchor = null;
  $('rect').hidden = true;
  frame.classList.toggle('drawing',!!tool);
  for (const id of ['crop','manual']) $(id).setAttribute('aria-pressed',String(tool===id));
}
export function cancelDrawing(){ setTool(''); }
for (const id of ['crop','manual']) $(id).onclick = () => setTool(tool===id?'':id);
function point(event) {
  const rect = frame.getBoundingClientRect();
  const at = n => Math.max(0,Math.min(1,n));
  return {x:at((event.clientX-rect.left)/rect.width), y:at((event.clientY-rect.top)/rect.height)};
}
function bounds(e) {
  const p = point(e);
  return {x:Math.min(anchor.x,p.x),y:Math.min(anchor.y,p.y),w:Math.abs(p.x-anchor.x),h:Math.abs(p.y-anchor.y)};
}
frame.addEventListener('pointerdown',e=>{
  if (!tool || !e.isPrimary || e.button!==0) return;
  e.preventDefault();
  frame.setPointerCapture(e.pointerId);
  anchor=point(e);
});
frame.addEventListener('pointermove',e=>{
  if (!anchor || !e.isPrimary) return;
  $('rect').hidden=false;
  place($('rect'),bounds(e));
});
frame.addEventListener('pointerup',e=>{
  if (!anchor || !e.isPrimary) return;
  const box=bounds(e), mode=tool;
  setTool('');
  if (box.w*frame.clientWidth>=6 && box.h*frame.clientHeight>=6) onBox(box,mode);
});
frame.addEventListener('pointercancel',cancelDrawing);
window.addEventListener('keydown',e=>{ if (e.key==='Escape') cancelDrawing(); });
