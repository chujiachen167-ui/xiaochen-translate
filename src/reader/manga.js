// Segment pale speech balloons by their enclosed background, then separate the ink
// into columns. Values are relative to the decoded pixels, never the viewport.
export function detectColumns(canvas,horizontal,balloons,dialogue) {
  const scale=Math.min(1,Math.sqrt(4_200_000/(canvas.width*canvas.height)));
  const W=Math.round(canvas.width*scale),H=Math.round(canvas.height*scale);
  if (W<16 || H<24) return [];
  const tmp=document.createElement('canvas');
  tmp.width=W; tmp.height=H;
  const ctx=tmp.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='white'; ctx.fillRect(0,0,W,H);
  ctx.drawImage(canvas,0,0,W,H);
  const pixels=ctx.getImageData(0,0,W,H).data;
  tmp.width=tmp.height=0;
  const count=W*H, gray=new Uint8Array(count), visited=new Uint8Array(count);
  for (let i=0;i<count;i++) {
    const j=i*4;
    gray[i]=(77*pixels[j]+150*pixels[j+1]+29*pixels[j+2])>>8;
  }
  const queue=new Int32Array(count);
  if(dialogue)collectDialogue(gray,W,H,queue,visited,dialogue);
  if(balloons)collectBalloons(gray,W,H,queue,visited,balloons);
  const groups=[];
  const mark=i=>{ if (!visited[i] && gray[i]>224) {visited[i]=1;queue[end++]=i;} };
  let end=0;
  for (let first=0;first<count;first++) {
    if (visited[first] || gray[first]<=224) continue;
    end=0;mark(first);
    let l=W,r=-1,t=H,b=-1;
    for (let k=0;k<end;k++) {
      const i=queue[k],x=i%W,y=(i/W)|0;
      if (x<l) l=x;
      if (x>r) r=x;
      if (y<t) t=y;
      if (y>b) b=y;
      if (x>0) mark(i-1);
      if (x<W-1) mark(i+1);
      if (i>=W) mark(i-W);
      if (i<count-W) mark(i+W);
    }
    const w=r-l+1,h=b-t+1;
    if (w<17 || h<30 || (!horizontal && h<w*.7) || end<w*h*.44 || end<540) continue;
    const border=l===0 || t===0 || r===W-1 || b===H-1;
    if (border && (h<w*1.6 || end<count*.62) || !border && w*h>count*.65) continue;
    // Each accepted dark pixel must have this same light region on all four sides.
    const xl=new Int32Array(h).fill(w),xr=new Int32Array(h).fill(-1);
    const yt=new Int32Array(w).fill(h),yb=new Int32Array(w).fill(-1);
    for(let j=0;j<end;j++){
      const i=queue[j],x=i%W-l,y=((i/W)|0)-t;
      if (x<xl[y]) xl[y]=x;
      if (x>xr[y]) xr[y]=x;
      if (y<yt[x]) yt[x]=y;
      if (y>yb[x]) yb[x]=y;
    }
    const ink=new Uint8Array(w*h),hist=new Uint32Array(w);
    for(let y=0;y<h;y++) for(let x=xl[y]+1;x<xr[y];x++){
      if (y<=yt[x] || y>=yb[x] || gray[(y+t)*W+l+x]>=175) continue;
      ink[y*w+x]=1;
      hist[x]++;
    }
    if(horizontal && !border && horizontal.length<32 && w>=44 && w>=h*.8){
      const box=horizontalInk({l,t,w,h,W,H,xl,xr,ink,hist});
      if(box)horizontal.push(box);
    }
    if(h<w*.7)continue;
    const cols=[];
    for (const [a,z] of spans(hist,Math.max(2,Math.floor(w*.024)),Math.max(1,Math.floor(h*.006)))) {
      const width=z-a+1;
      if(width<7 || width>w*.76 || width>h*.48) continue;
      const rows=new Uint32Array(h);
      let n=0;
      for (let y=0;y<h;y++) for (let x=a;x<=z;x++) if (ink[y*w+x]) {rows[y]++;n++;}
      const lines=spans(rows,Math.max(1,Math.round(width*.085)),1);
      if(!lines.length)continue;
      const top=lines[0][0],bottom=lines.at(-1)[1],height=bottom-top+1;
      const density=n/(height*width);
      if (height<width*1.45 || height<h*.17 || density<.066 || density>.58)continue;
      if (top<1 || bottom>h-2 || a<1 || z>w-2) continue;
      const pad=Math.max(1,Math.round(width*.09));
      // Keep punctuation from being classified as letters at the end of a column.
      const runs=spans(rows,0,1),tail=runs.slice(-3);
      const bounds=([start,finish])=>{
        const proj=new Uint16Array(width);
        for (let y=start;y<=finish;y++) for(let x=a;x<=z;x++) proj[x-a]+=ink[y*w+x];
        return spans(proj,0,1);
      };
      let suffix='',endY=bottom;
      if (tail.length===3 && tail.every(([u,v])=>v-u+1<=width*.26) && bottom-tail[0][0]<1.2*width &&
          bounds([tail[0][0],bottom]).every(([u,v])=>v-u+1<=width*.36)) {
        suffix='…';endY=tail[0][0]-1;
      } else if (tail.length>=2) {
        const stem=tail.at(-2),dot=tail.at(-1),lines=bounds(stem),dots=bounds(dot);
        if (dot[1]-dot[0]<width*.24 && dot[0]-stem[1]<width*.23 &&
            stem[1]-stem[0]>width*.43 && stem[1]-stem[0]<width*.84 &&
            lines.length===dots.length && lines.length<=2 &&
            lines.every(([u,v],i)=>v-u<=width*.27 && Math.abs(u-dots[i][0])<width*.1)) {
          suffix='！'.repeat(lines.length);endY=stem[0]-1;
        }
      }
      while (endY>top && !rows[endY]) endY--;
      // Determine safe typesetting space inside the balloon independently of the erasure mask.
      let up=top,down=bottom;
      const clear=y=>y>=0 && y<h && xl[y]<a-pad && xr[y]>z+pad;
      while (up>0 && clear(up-1)) up--;
      while (down<h-1 && clear(down+1)) down++;
      cols.push({x:(l+a-pad)/W,y:(t+top-pad)/H,w:(width+2*pad)/W,h:(height+2*pad)/H,em:width/W,
        readH:(endY-top+1+pad*2)/H,suffix,up:(t+up+pad)/H,down:(t+down-pad)/H});
    }
    if (!cols.length || cols.length>8 || !cols.some(c=>c.h*H>=c.em*W*2.35))continue;
    cols.reverse();
    const x=Math.min(...cols.map(c=>c.x)),y=Math.min(...cols.map(c=>c.y));
    const right=Math.max(...cols.map(c=>c.x+c.w)),bottom=Math.max(...cols.map(c=>c.y+c.h));
    // Require breathing room inside the outline, including both ends of a column.
    // Panel frames and faces often enclose isolated fragments, but not this layout.
    if (x*W<l+.04*w || right*W>r-.04*w || y*H<t+.027*h || bottom*H>b-.027*h ||
        (right-x)*W<w*.14 || (bottom-y)*H<h*.38 ||
        Math.abs((x+right)*W/2-l-w/2)>w*.22) continue;
    if (cols.some(c=>c.em<cols[0].em*.55 || c.em>cols[0].em*1.8))continue;
    groups.push({box:{x,y,w:right-x,h:bottom-y},cols});
  }
  const order=groups.sort((a,b)=>a.box.y-b.box.y), result=[];
  while(order.length && result.length<48) {
    const first=order.shift(),row=[first];
    while (order.length && order[0].box.y<first.box.y+first.box.h*.66)row.push(order.shift());
    result.push(...row.sort((a,b)=>b.box.x-a.box.x));
  }
  return result.slice(0,48);
}

// Find rows of letters independently of a balloon's outline. Tall speech
// balloons, linked bubbles and speech cut by a panel border are all common.
// Use the bounded grayscale plane and reuse the flood-fill workspace.
function collectDialogue(gray,W,H,queue,visited,out) {
  const letters=[];
  let end;
  const push=i=>{
    if(!visited[i] && gray[i]<157){visited[i]=1;queue[end++]=i;}
  };
  for(let i=0;i<gray.length && letters.length<10000;i++){
    if(visited[i] || gray[i]>=157)continue;
    let l=W,r=0,t=H,b=0;
    end=0;push(i);
    for(let k=0;k<end;k++){
      const n=queue[k],x=n%W,y=(n/W)|0;
      l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
      if(x)push(n-1);
      if(x+1<W)push(n+1);
      if(y)push(n-W);
      if(y+1<H)push(n+W);
    }
    const w=r-l+1,h=b-t+1;
    if(w<=100 && h<=84)for(let k=0;k<end;k++)visited[queue[k]]=2;
    if(h>=4 && h<=84 && w<=h*3.5 && end>=Math.max(5,w*h*.13))
      letters.push({l,r,t,b,h,cy:(t+b)/2});
  }
  const lines=[];
  // Form baselines before joining rows. Two parallel text columns can have
  // the same baseline but different centres and line spacing.
  letters.sort((a,b)=>a.l-b.l);
  const active=new Set();
  for(const s of letters) {
    let line,nearest=Infinity;
    for(const v of active){
      const gap=s.l-v.r;
      if(gap>v.h*2.25+1){active.delete(v);continue;}
      const offset=Math.abs(s.cy-v.cy);
      if(offset<=.32*v.h && s.h>=.52*v.h && s.h<=1.78*v.h && offset<nearest) {
        // A run of punctuation between words may be much shorter than
        // the letters. A genuinely empty gutter separates adjacent bubbles.
        if(gap>v.h*1.17+1){
          let dots=0;
          for(let x=v.r+1;x<s.l;x++)for(let y=v.t;y<=v.b;y++)
            if(gray[y*W+x]<164)dots++;
          if(dots<3)continue;
        }
        line=v;nearest=offset;
      }
    }
    if(!line){
      line={...s,n:1};lines.push(line);active.add(line);
    }else{
      line.r=Math.max(line.r,s.r);line.t=Math.min(line.t,s.t);
      line.b=Math.max(line.b,s.b);line.n++;
      line.h=Math.max(line.h,s.h);line.cy=(line.t+line.b)/2;
    }
  }
  const blocks=[];
  for(const line of lines.sort((a,b)=>a.t-b.t)) {
    const {l,r,t,b,n}=line,em=b-t+1,cx=(l+r)/2;
    if(n<2 || r-l<em*1.06 || r-l>em*25 || em<5)continue;
    const group=blocks.findLast(g=>t>g.b && t-g.b<=em*1.18 &&
      em>=g.em*.62 && em<=g.em*1.6 && Math.abs(cx-g.cx)<em*1.55);
    if(!group)blocks.push({l,t,r,b,em,cx,count:1,n,last:t});
    else {
      group.l=Math.min(l,group.l);group.r=Math.max(r,group.r);group.b=b;
      group.cx=(group.cx*group.count+cx)/(group.count+1);
      group.em=(group.em*group.count+em)/(group.count+1);
      group.count++;group.n+=n;group.last=t;
    }
  }
  for(const group of blocks.sort((a,b)=>b.count-a.count)) {
    if(out.length>=28)break;
    let {l,t,r,b,em,count,n}=group;
    if(count===1 && (em<12 || n<2 || n>10) || count>20 || b-t>H*.42 || (r-l)*(b-t)>W*H*.14)continue;
    // Extend to nearby dots and apostrophes, never to a connected outline.
    const limit=Math.min(7,Math.max(2,Math.round(em*.4)));
    const col=x=>{
      for(let y=t;y<=b;y++)if(visited[y*W+x]===2)return true;
      return false;
    };
    const row=y=>{
      for(let x=l;x<=r;x++)if(visited[y*W+x]===2)return true;
      return false;
    };
    for(let x=l-1;x>=1 && l-x<=limit && x>=group.l-1.45*em;x--)if(col(x))l=x;
    for(let x=r+1;x<W-1 && x-r<=limit && x<=group.r+1.45*em;x++)if(col(x))r=x;
    for(let y=t-1;y>=1 && t-y<=em*.24 && y>=group.t-.4*em;y--)if(row(y))t=y;
    for(let y=b+1;y<H-1 && y-b<=em*.29 && y<=group.b+.48*em;y++)if(row(y))b=y;
    const pad=count===1?2:Math.min(4,Math.max(2,Math.round(em*.17)));
    if(l<=pad || t<=pad || r+pad>=W || b+pad>=H)continue;
    let ink=0,noise=0,light=0;
    for(let y=t-pad;y<=b+pad;y++)for(let x=l-pad;x<=r+pad;x++){
      const v=gray[y*W+x];
      if(v<164)ink++;
      if(v>=220)light++;
      if(v<178 && (x===l-pad || x===r+pad || y===t-pad || y===b+pad))noise++;
    }
    const w=r-l+1+pad*2,h=b-t+1+pad*2;
    if(noise>(w+h)*(count===1 ? .06 : .008) || ink<w*h*.048 || ink>w*h*.42 || light<w*h*.49)continue;
    const box={x:(l-pad)/W,y:(t-pad)/H,w:w/W,h:h/H};
    if(out.some(({box:a})=>Math.min(a.x+a.w,box.x+box.w)>Math.max(a.x,box.x) &&
      Math.min(a.y+a.h,box.y+box.h)>Math.max(a.y,box.y)))continue;
    // Raw-line OCR needs tight bearings on all sides, including any trailing dots.
    let x0=r,x1=l;
    for(let y=group.last;y<=b;y++)for(let x=l;x<=r;x++)if(visited[y*W+x]===2){
      x0=Math.min(x0,x);x1=Math.max(x1,x);
    }
    const last={x:(x0-1)/W,y:(group.last-1)/H,w:(x1-x0+3)/W,h:(b-group.last+3)/H};
    out.push({box,count,em:em/W,last});
  }
  visited.fill(0);
}

// A flat balloon is a connected background enclosing strokes. Follow the
// background, not its bounding rectangle: the tail often touches artwork.
// Work on the same bounded plane as the column detector.
function collectBalloons(gray,W,H,queue,visited,out) {
  const count=gray.length;
  let budget=1200000;
  for(const inverse of [false,true]) {
    const value=n=>inverse?255-gray[n]:gray[n];
    const threshold=inverse?214:190;
    let end=0;
    const push=n=>{
      if(!visited[n] && value(n)>threshold){visited[n]=1;queue[end++]=n;}
    };
    for(let start=0;start<count && out.length<16 && budget>0;start++){
      if(visited[start] || value(start)<=threshold)continue;
      end=0;push(start);
      let l=W,r=0,t=H,b=0,sum=0,sum2=0;
      for(let k=0;k<end;k++) {
        const n=queue[k],x=n%W,y=(n/W)|0,v=value(n);
        l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
        sum+=v;sum2+=v*v;
        if(x)push(n-1);
        if(x+1<W)push(n+1);
        if(y)push(n-W);
        if(y+1<H)push(n+W);
      }
      const w=r-l+1,h=b-t+1,area=w*h,mean=sum/end;
      if(w<40 || h<24 || l<2 || t<2 || r>=W-2 || b>=H-2 || w<h*.7 ||
         area>count*.18 || area>300000 || end<area*.46 || end>area*.94 ||
         sum2/end-mean*mean>36)continue;
      budget-=area;
      const inside=new Uint8Array(area);
      for(let k=0;k<end;k++){
        const n=queue[k];
        inside[(((n/W)|0)-t)*w+n%W-l]=1;
      }
      const lum=n=>value((t+((n/w)|0))*W+l+n%w);
      // A punctuation mark can nearly touch the outline. Include its dark
      // core only when even that core is disconnected from the outside.
      const outside=(cutoff)=>{
        const mask=inside.slice();
        let length=0;
        const mark=n=>{
          if(!mask[n] && lum(n)<cutoff){mask[n]=2;queue[length++]=n;}
        };
        for(let x=0;x<w;x++){mark(x);mark(area-w+x);}
        for(let y=0;y<h;y++){mark(y*w);mark(y*w+w-1);}
        for(let k=0;k<length;k++){
          const n=queue[k];
          if(n%w)mark(n-1);
          if(n%w<w-1)mark(n+1);
          if(n>=w)mark(n-w);
          if(n<area-w)mark(n+w);
        }
        return mask;
      };
      const open=outside(256),rim=outside(mean*.55);
      let x0=w,y0=h,x1=0,y1=0,ink=0;
      for(let y=0;y<h;y++){
        const line=inside.subarray(y*w,y*w+w);
        const left=line.indexOf(1),right=line.lastIndexOf(1);
        for(let x=left+1;x<right;x++){
          const n=y*w+x;
          if(rim[n] || mean-lum(n)<=(open[n]?mean*.45:60))continue;
          x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
          queue[ink++]=n;
        }
      }
      const width=x1-x0+1,height=y1-y0+1,density=ink/(width*height);
      if(ink<45 || width<30 || height<10 || width<height*.8 || width<w*.34 ||
         height<h*.17 || height>h*.86 || density<.07 || density>.46 ||
         Math.abs(x0+x1-w)>w*.48 || Math.abs(y0+y1-h)>h*.58)continue;
      const strokes=new Uint8Array(width*height);
      for(let k=0;k<ink;k++){
        const n=queue[k];
        strokes[(((n/w)|0)-y0)*width+n%w-x0]=Math.round(mean-lum(n));
      }
      const pad=2;
      const box={x:(l+x0-pad)/W,y:(t+y0-pad)/H,w:(width+2*pad)/W,h:(height+2*pad)/H};
      out.push({box,width,height,strokes,pad,level:inverse?255-mean:mean});
    }
    visited.fill(0);
  }
}

// English sparse-page OCR sometimes skips a short line surrounded by white.
// Collect only ink rectangles with an uninterrupted pale margin. These are
// local recognition crops, never a license to paint the entire balloon.
function horizontalInk({l,t,w,h,W,H,xl,xr,ink,hist}) {
  const x0=hist.findIndex(n=>n>0),x1=hist.findLastIndex(n=>n>0);
  if(x0<2 || x1>=w-2 || x1-x0<Math.max(21,w*.18))return;
  const projection=new Uint32Array(h);
  let total=0;
  for(let y=0;y<h;y++)for(let x=x0;x<=x1;x++){
    if(!ink[y*w+x])continue;
    projection[y]++;total++;
  }
  const lines=spans(projection,Math.max(1,Math.round(h*.012)),1);
  if(!lines.length || lines.length>9)return;
  const y0=lines[0][0],y1=lines.at(-1)[1];
  const width=x1-x0+1,height=y1-y0+1,em=height/lines.length;
  const ratio=total/(width*height);
  if(em<7 || width<em*1.8 || width*height>W*H*.13 || ratio<.062 || ratio>.58 ||
      Math.abs((x0+x1)/2-w/2)>.24*w || Math.abs((y0+y1)/2-h/2)>.28*h)return;
  const pad=Math.max(2,Math.round(em*.18));
  if(y0<=pad || y1+pad>=h-1)return;
  for(let y=y0-pad;y<=y1+pad;y++)if(xl[y]>=x0-pad || xr[y]<=x1+pad)return;
  return {x:(l+x0-pad)/W,y:(t+y0-pad)/H,w:(width+2*pad)/W,h:(height+2*pad)/H};
}

function spans(hist,gap,minimum) {
  const result=[];
  let a=-1,b=-1;
  for (let i=0;i<hist.length;i++) if (hist[i]>=minimum) {
    if(a>=0 && i-b>gap+1){ result.push([a,b]);a=-1; }
    if(a<0)a=i;
    b=i;
  }
  if(a>=0)result.push([a,b]);
  return result;
}

// Isolated lettering in the margins, on a sign or over a dark panel has no
// enclosing balloon. Group short strokes along both axes. Only the resulting
// narrow runs are enlarged for a second pass, never the whole comic page.
export function smallPrint(canvas,occupied) {
  const scale=Math.min(1,Math.sqrt(4200000/(canvas.width*canvas.height)));
  const W=Math.round(canvas.width*scale),H=Math.round(canvas.height*scale);
  if(W<50 || H<40)return [];
  const tmp=document.createElement('canvas');
  tmp.width=W;tmp.height=H;
  const ctx=tmp.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='white';ctx.fillRect(0,0,W,H);ctx.drawImage(canvas,0,0,W,H);
  const data=ctx.getImageData(0,0,W,H).data;
  tmp.width=tmp.height=0;
  const gray=new Uint8Array(W*H), edges=new Uint8Array(W*H);
  for(let i=0,j=0;i<gray.length;i++,j+=4)gray[i]=(77*data[j]+150*data[j+1]+29*data[j+2])>>8;
  for(let y=1;y<H-1;y++)for(let x=1,i=y*W+1;x<W-1;x++,i++){
    const v=gray[i];
    if(Math.abs(v-gray[i-1])>40 || Math.abs(v-gray[i+1])>40 ||
        Math.abs(v-gray[i-W])>40 || Math.abs(v-gray[i+W])>40)edges[i]=1;
  }
  const found=[];
  const overlaps=(r,b)=>r.x<b.x+b.w && r.x+r.w>b.x && r.y<b.y+b.h && r.y+r.h>b.y;
  function consider(l,t,r,b,vertical){
    const w=r-l+1,h=b-t+1,em=vertical?w:h,length=vertical?h:w;
    if(em<7 || em>39 || length<Math.max(19,em*2.1) || length>Math.min(720,em*35))return;
    const pad=Math.max(2,Math.round(em*.17));
    l-=pad;r+=pad;t-=pad;b+=pad;
    if(l<0 || t<0 || r>=W || b>=H)return;
    const box={x:l/W,y:t/H,w:(r-l+1)/W,h:(b-t+1)/H};
    if(occupied.some(s=>overlaps(box,s.box)) || found.some(s=>overlaps(box,s.box)))return;
    const rim=[];
    for(let x=l;x<=r;x+=2)rim.push(gray[t*W+x],gray[b*W+x]);
    for(let y=t;y<=b;y+=2)rim.push(gray[y*W+l],gray[y*W+r]);
    rim.sort((a,b)=>a-b);
    const bg=rim[rim.length>>1];
    const noise=rim.filter(n=>Math.abs(n-bg)>36).length/rim.length;
    if(noise>.23)return;
    let ink=0,light=0,strokes=0;
    for(let y=t+pad;y<=b-pad;y++)for(let x=l+pad;x<=r-pad;x++){
      const i=y*W+x,delta=gray[i]-bg;
      if(delta>57)light++;
      if(delta< -57)ink++;
      strokes+=edges[i];
    }
    const density=Math.max(ink,light)/(w*h);
    if(density<.062 || density>.54 || strokes<w*h*.13 || Math.min(ink,light)>Math.max(ink,light)*.2)return;
    found.push({box,vertical,invert:light>ink,em:em/scale,noise});
  }
  // Smear short gaps between letters, then flood-fill the resulting lines.
  const mask=new Uint8Array(W*H),queue=new Int32Array(W*H);
  for(const vertical of [false,true]){
    const rows=vertical?W:H, cols=vertical?H:W,step=vertical?W:1;
    mask.fill(0);
    for(let a=0;a<rows;a++){
      let last=-100;
      for(let b=0,i=vertical?a:a*W;b<cols;b++,i+=step){
        if(!edges[i])continue;
        mask[i]=1;
        if(b-last<=11)for(let k=1;k<b-last;k++)mask[i-step*k]=1;
        last=b;
      }
    }
    for(let i=0;i<mask.length && found.length<40;i++){
      if(!mask[i])continue;
      let end=1,l=W,t=H,r=0,b=0;
      mask[i]=0;queue[0]=i;
      for(let k=0;k<end;k++){
        const n=queue[k],x=n%W,y=(n/W)|0;
        l=Math.min(x,l);r=Math.max(x,r);t=Math.min(y,t);b=Math.max(y,b);
        if(mask[n-1]){mask[n-1]=0;queue[end++]=n-1;}
        if(mask[n+1]){mask[n+1]=0;queue[end++]=n+1;}
        if(mask[n-W]){mask[n-W]=0;queue[end++]=n-W;}
        if(mask[n+W]){mask[n+W]=0;queue[end++]=n+W;}
      }
      if(end>=48)consider(l,t,r,b,vertical);
    }
  }
  return found.sort((a,b)=>a.noise-b.noise).slice(0,20);
}
