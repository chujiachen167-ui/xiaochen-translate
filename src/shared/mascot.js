// 作者：ChatGPT（Codex）；日期：2026-11-04（北京时间）。
// Settings-only companion. Local original-art frames; the card remains in front.
(() => {
  'use strict';
  const api = window.IMT_MASCOT = {};
  const directory = new URL('../chestnut/', document.currentScript.src);
  const allowsMotion = matchMedia('(min-width: 900px) and (prefers-reduced-motion: no-preference)');
  const lines = ['要我帮忙吗？', '这屏交给我', '慢慢看，不急', '翻到哪啦？', '记得点保存哦'];
  const clamp = (x, lo=0, hi=1) => Math.min(hi, Math.max(lo,x));
  const ease = x => { x=clamp(x); return x*x*(3-2*x); };
  const mix = (a,b,t) => a+(b-a)*t;
  const files = new Map();
  function asset(name) {
    if (!files.has(name)) {
      const im = new Image(); im.src = new URL(name,directory);
      files.set(name, im.decode().then(()=>im).catch(e=>{ files.delete(name); throw e; }));
    }
    return files.get(name);
  }
  let enabled=false, session=null;
  function mount() {
    if (!enabled || !allowsMotion.matches || document.hidden || session) return;
    const layer=document.createElement('div'), bird=document.createElement('div'), canvas=document.createElement('canvas');
    layer.id='imt-mascot'; layer.className='mascot-layer'; bird.className='mascot is-here';
    layer.setAttribute('aria-hidden','true'); canvas.width=252; canvas.height=312;
    const bubbleLayer=document.createElement('div'), bubble=document.createElement('div'), label=document.createElement('span');
    bubbleLayer.className='mascot-bubble-layer'; bubbleLayer.setAttribute('aria-hidden','true');
    bubble.className='mascot-bubble'; bubble.append(label); bubbleLayer.append(bubble);
    bird.append(canvas); layer.append(bird); document.body.append(layer,bubbleLayer);
    const ctx=canvas.getContext('2d');
    const s=session={layer,bird,canvas,bubbleLayer,bubble,raf:0,timer:0,side:'right',line:0,stage:'travel',
      x:innerWidth/2,y:innerHeight*.56,lean:0,last:performance.now(),frame:-2,ready:false};
    let card, edge, anchorY, elapsed=0, from=0, travel=0, tuckLean=0, tuckReveal=1;
    const behind=58, lean=21;
    const valid=()=>session===s;
    const sign=()=>s.side==='left'?-1:1;
    function measure(){
      // Keep a peeking character attached to an actual card, even in a gutter between cards.
      const focus=innerHeight*.56;
      const rects=Array.from(document.querySelectorAll('.section'),n=>n.getBoundingClientRect())
        .filter(r=>r.width && r.height>104 && r.bottom>70 && r.top<innerHeight-60);
      card=rects.sort((a,b)=>Math.abs(focus-clamp(focus,a.top+55,a.bottom-45))-Math.abs(focus-clamp(focus,b.top+55,b.bottom-45)))[0];
      if (!card) return false;
      anchorY=clamp(focus,Math.max(55,card.top+55),Math.min(innerHeight-45,card.bottom-45));
      edge=sign()<0?card.left:card.right;
      const p=clamp(scrollY/Math.max(1,document.documentElement.scrollHeight-innerHeight));
      travel=(card.left+card.right)/2+Math.cos(p*Math.PI*4.4)*Math.max(0,card.width/2-35);
      return true;
    }
    function paint(frame=-1) {
      if (!s.ready || frame===s.frame) return;
      s.frame=frame; ctx.clearRect(0,0,252,312);ctx.drawImage(s.idle,0,0);
      if(frame>=0) {
        const im=s[s.side]; if(!im)return;
        ctx.clearRect(0,89,252,118);
        ctx.drawImage(im,frame%6*252,Math.floor(frame/6)*118,252,118,0,89,252,118);
      }
    }
    function stage(next){s.stage=next;elapsed=0;bird.dataset.stage=next;}
    function showBubble(on) {
      if(on){label.textContent=lines[s.line++%lines.length];}
      bubble.classList.toggle('show',on);
    }
    function schedule(ms){
      clearTimeout(s.timer);
      s.timer=setTimeout(()=>{
        if(!valid()||!s.ready)return;
        s.side=s.side==='left'?'right':'left';bird.dataset.side=s.side;
        if(!measure())return;
        stage('approach');wake();
      },ms);
    }
    function draw(){
      const nearestLeft=s.x-card.left<card.right-s.x;
      const border=nearestLeft?card.left:card.right;
      const depth=nearestLeft?s.x-border:border-s.x;
      const t=clamp((depth+4)/51);
      const travelling=s.stage==='travel'||s.stage==='approach';
      const alpha=(1-ease(t))*(travelling ? .12 : 1);
      const blur=travelling?Math.max(3.5,5*t):5*t;
      bird.style.opacity=String(alpha);bird.style.filter=blur?'blur('+blur.toFixed(2)+'px)':'none';
      bird.style.transform='translate3d('+(s.x-42).toFixed(2)+'px,'+(s.y-56).toFixed(2)+'px,0)';
      // Opaque on the exposed side; 15px of translucent silhouette inside the real edge.
      // The mask wrapper has a 32px transparent gutter for the tilted hood.
      const local=border-s.x+42+32;
      bird.style.maskImage=nearestLeft
        ? 'linear-gradient(to right,#000 '+local+'px,transparent '+(local+15)+'px)'
        : 'linear-gradient(to right,transparent '+(local-15)+'px,#000 '+local+'px)';
      // At the start only the top of the hood peeks out; on retreat the feet vanish first.
      const reveal=s.stage==='peek'?ease(elapsed/375):s.stage==='retreat'?1-ease((elapsed-45)/435):s.stage==='tuck'?tuckReveal*(1-ease(elapsed/220)):1;
      canvas.style.maskImage=reveal>=1?'none':'linear-gradient(to bottom,#000 '+(reveal*110-6)+'px,transparent '+(reveal*110+9)+'px)';
      canvas.style.transform='rotate('+s.lean.toFixed(2)+'deg)';
      let bx=s.x+sign()*18,by=s.y-54;
      bubble.style.transform='translate3d('+bx.toFixed(1)+'px,'+by.toFixed(1)+'px,0) translate('+(sign()<0?'-100%':'0')+',-100%)';
    }
    function tick(now){
      s.raf=0;if(!valid()||!s.ready||!card)return;
      const dt=Math.min(70,Math.max(0,now-s.last));s.last=now;elapsed+=dt;
      let again=true;const k=1-Math.exp(-dt/72);
      s.y=mix(s.y,anchorY,k);
      switch(s.stage){
        case 'travel':
          s.x=mix(s.x,travel,k); s.lean=mix(s.lean,0,k);
          again=Math.abs(s.x-travel)>.25||Math.abs(s.lean)>.15||Math.abs(s.y-anchorY)>.25;break;
        case 'approach':{
          const hidden=edge-sign()*behind;
          s.x=mix(s.x,hidden,k);s.lean=mix(s.lean,0,k);
          if(Math.abs(s.x-hidden)<1){from=s.x;s.lean=sign()*lean;stage('peek');}break;
        }
        case 'peek':{
          const t=ease(elapsed/460);
          s.x=mix(from,edge-sign()*3,t);
          // The turn begins behind the card, not after a straight body is already visible.
          s.lean=sign()*(lean+2.4*Math.sin(Math.PI*t));
          if(elapsed>=460)stage('pause');break;
        }
        case 'pause':
          if(elapsed>=175){stage('wave');showBubble(true);}break;
        case 'wave':
          s.lean=sign()*(lean+1.1*Math.sin(Math.PI*2*clamp(elapsed/1400)));
          paint(Math.min(28,Math.floor(elapsed/50)));
          if(elapsed>=1400){paint();stage('hold');}break;
        case 'hold':
          if(elapsed>=250){showBubble(false);from=s.x;stage('retreat');}break;
        case 'retreat':{
          const t=ease(elapsed/550);s.x=mix(from,edge-sign()*behind,t);
          s.lean=sign()*lean*(1-ease((elapsed-240)/310));
          if(elapsed>=550){stage('hidden');again=false;}break;
        }
        case 'tuck':{
          const t=ease(elapsed/220);
          s.x=mix(from,edge-sign()*behind,t);s.lean=tuckLean*(1-.32*t);
          if(t>=1){paint();s.lean=0;stage('travel');}
          break;
        }
        default:again=false;
      }
      draw();if(again)s.raf=requestAnimationFrame(tick);
    }
    function wake(){if(!s.ready||s.raf)return;s.last=performance.now();s.raf=requestAnimationFrame(tick);}
    function move(){
      if(!valid()||!measure())return;
      showBubble(false);
      if(['peek','pause','wave','hold','retreat'].includes(s.stage)){
        tuckReveal=s.stage==='peek'?ease(elapsed/375):s.stage==='retreat'?1-ease((elapsed-45)/435):1;
        from=s.x;tuckLean=s.lean;s.hop?.cancel();stage('tuck');
      }else if(s.stage!=='tuck'){paint();stage('travel');}
      wake();schedule(540);
    }
    s.cheer=e=>{
      if(e.target.matches?.('input[type="range"]') && Number(bird.style.opacity)>.2){
        s.hop?.cancel();
        s.hop=canvas.animate([{translate:'0 0'},{translate:'0 -4px'},{translate:'0 0'}],{duration:240});
      }
    };
    document.addEventListener('input',s.cheer);
    s.move=move;
    window.addEventListener('scroll',move,{passive:true});window.addEventListener('resize',move);
    Promise.all(['idle.png','wave-left.webp','wave-right.webp'].map(asset)).then(([idle,left,right])=>{
      if(!valid())return;
      Object.assign(s,{idle,left,right,ready:true});paint();
      if(measure()){s.x=travel;s.y=anchorY;draw();}
      schedule(1200);
    }).catch(()=>{if(valid())unmount();});
  }
  function unmount(){
    const s=session;if(!s)return;session=null;
    cancelAnimationFrame(s.raf);clearTimeout(s.timer);s.hop?.cancel();document.removeEventListener('input',s.cheer);
    window.removeEventListener('scroll',s.move);window.removeEventListener('resize',s.move);
    s.layer.remove();s.bubbleLayer.remove();
  }
  const sync=()=>{if(enabled&&allowsMotion.matches&&!document.hidden)mount();else unmount();};
  allowsMotion.addEventListener('change',sync);document.addEventListener('visibilitychange',sync);
  api.start=()=>{enabled=true;sync();};api.stop=()=>{enabled=false;unmount();};api.isOn=()=>!!session;
})();

