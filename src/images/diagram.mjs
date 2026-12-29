// SPDX-License-Identifier: AGPL-3.0-only
function diagramCore(){
function level(rgba,width,height,lines,by=lines){
  let across=0,down=0;
  for(const {quad:[a,b,c,d]} of by){const x=(b[0]-a[0]+c[0]-d[0])*width,y=(b[1]-a[1]+c[1]-d[1])*height;if(x>Math.abs(y)*2){across+=x;down+=y;}}
  const turn=Math.atan2(down,across);if(Math.abs(turn)<.008)return {rgba,width,height,lines};
  const c=Math.cos(turn),s=Math.sin(turn),w=Math.ceil(width*c+height*Math.abs(s)),h=Math.ceil(height*c+width*Math.abs(s)),out=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const u=x-w/2,v=y-h/2,px=Math.max(0,Math.min(width-1.001,u*c-v*s+width/2)),py=Math.max(0,Math.min(height-1.001,u*s+v*c+height/2)),i=px|0,j=py|0,f=px-i,g=py-j,at=(j*width+i)*4,to=(y*w+x)*4;
    for(let k=0;k<4;k++)out[to+k]=(rgba[at+k]*(1-f)+rgba[at+4+k]*f)*(1-g)+(rgba[at+width*4+k]*(1-f)+rgba[at+width*4+4+k]*f)*g;
  }
  const place=([x,y])=>{const u=x*width-width/2,v=y*height-height/2;return [(u*c+v*s+w/2)/w,(v*c-u*s+h/2)/h];};
  return {rgba:out,width:w,height:h,lines:lines.map(line=>({...line,quad:line.quad.map(place)}))};
}
function stretches(line,width,height){
  const {text,quad:[a,b,c,d],spans}=line,chars=[...text];if(spans?.length!==text.length||chars.length!==text.length)return [line];
  const long=Math.hypot((b[0]-a[0])*width,(b[1]-a[1])*height),high=Math.hypot((d[0]-a[0])*width,(d[1]-a[1])*height),runs=[];
  chars.forEach((ch,n)=>{if(!/\S/.test(ch))return;const run=runs.at(-1);if(run&&(spans[n][0]-spans[run.at(-1)][1])*long<high*1.1)run.push(n);else runs.push([n]);});
  const letters=runs.map(run=>{const at=run.filter(n=>/[\p{L}\p{N}]/u.test(chars[n]));return at.length?[at[0],at.at(-1)]:null;}).filter(Boolean);
  const whole=letters.length===1&&spans[letters[0][0]][0]*long<high&&(1-spans[letters[0][1]][1])*long<high;if(!letters.length||whole)return [line];
  const at=(p,q,t)=>[p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t],room=high*.25/long;
  return letters.map(([from,to])=>{
    let end=to;while(end+1<chars.length&&/[^\s\p{L}\p{N}<>+×✕|]/u.test(chars[end+1])&&(spans[end+1][0]-spans[end][1])*long<high*.5)end++;
    const x0=Math.max(0,spans[from][0]-room),x1=Math.min(1,spans[end][1]+room);
    return {...line,text:text.slice(from,end+1),spans:spans.slice(from,end+1).map(([p,q])=>[(p-x0)/(x1-x0),(q-x0)/(x1-x0)]),quad:[at(a,b,x0),at(a,b,x1),at(d,c,x1),at(d,c,x0)]};
  });
}
function inkOf(rgba,width,height,words){
  const light=new Float32Array(width*height),sum=new Float64Array((width+1)*(height+1));
  for(let i=0;i<light.length;i++)light[i]=rgba[i*4]*.299+rgba[i*4+1]*.587+rgba[i*4+2]*.114;
  for(let y=0;y<height;y++)for(let x=0,row=0;x<width;x++){row+=light[y*width+x];sum[(y+1)*(width+1)+x+1]=sum[y*(width+1)+x+1]+row;}
  const reach=Math.max(8,Math.round(Math.max(width,height)/24)),dark=sum.at(-1)/light.length<100,ink=new Uint8Array(light.length),deep=new Float32Array(light.length);
  for(let y=0;y<height;y++){
    const y0=Math.max(0,y-reach),y1=Math.min(height,y+reach+1);
    for(let x=0;x<width;x++){
      const x0=Math.max(0,x-reach),x1=Math.min(width,x+reach+1);
      const mean=(sum[y1*(width+1)+x1]-sum[y0*(width+1)+x1]-sum[y1*(width+1)+x0]+sum[y0*(width+1)+x0])/((y1-y0)*(x1-x0)),value=light[y*width+x];
      ink[y*width+x]=+(dark?value>mean+28:value<mean-24&&value<mean*.86);deep[y*width+x]=dark?value/mean-1:1-value/mean;
    }
  }
  const wrote=[];for(const w of words)for(let y=Math.max(0,w.y-w.h/2|0);y<Math.min(height,w.y+w.h/2);y++)for(let x=Math.max(0,w.x-w.w/2|0);x<Math.min(width,w.x+w.w/2);x++)if(ink[y*width+x])wrote.push(deep[y*width+x]);
  const pen=wrote.sort((a,b)=>a-b)[wrote.length*.8|0]||0,sure=ink.map((on,at)=>+(on&&deep[at]>pen*.5));
  for(let at=width;at<ink.length-width;at++)if(ink[at]&&!sure[at]&&!(deep[at]>pen*.3&&(sure[at-1]||sure[at+1]||sure[at-width]||sure[at+width])))ink[at]=0;
  const tile=48,wide=Math.ceil(width/tile),papers=new Map();
  const paper=(at,c)=>{
    const tx=at%width/tile|0,ty=(at/width|0)/tile|0,key=ty*wide+tx;let own=papers.get(key);
    if(!own){
      const seen=[];for(let y=Math.max(0,(ty-1)*tile);y<Math.min(height,(ty+2)*tile);y+=4)for(let x=Math.max(0,(tx-1)*tile);x<Math.min(width,(tx+2)*tile);x+=4)seen.push(y*width+x);
      const mid=seen.sort((a,b)=>light[a]-light[b])[seen.length*.7|0];papers.set(key,own=[0,1,2].map(k=>Math.max(1,rgba[mid*4+k])));
    }
    return own[c];
  };
  return {ink,paper:dark?()=>255:paper};
}
function parts(width,height,inside,diagonal){
  const seen=new Uint8Array(width*height),stack=new Int32Array(width*height),found=[];
  for(let at=0;at<seen.length;at++)if(!inside(at))seen[at]=1;
  for(let start=0;start<seen.length;start++){
    if(seen[start])continue;
    let count=1,x0=width,y0=height,x1=0,y1=0;stack[0]=start;seen[start]=1;
    for(let n=0;n<count;n++){
      const at=stack[n],x=at%width,y=(at-x)/width;
      if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
      const l=x>0,r=x<width-1,u=y>0,d=y<height-1;
      if(l&&!seen[at-1]){seen[at-1]=1;stack[count++]=at-1;}if(r&&!seen[at+1]){seen[at+1]=1;stack[count++]=at+1;}
      if(u&&!seen[at-width]){seen[at-width]=1;stack[count++]=at-width;}if(d&&!seen[at+width]){seen[at+width]=1;stack[count++]=at+width;}
      if(diagonal){
        if(u&&l&&!seen[at-width-1]){seen[at-width-1]=1;stack[count++]=at-width-1;}if(u&&r&&!seen[at-width+1]){seen[at-width+1]=1;stack[count++]=at-width+1;}
        if(d&&l&&!seen[at+width-1]){seen[at+width-1]=1;stack[count++]=at+width-1;}if(d&&r&&!seen[at+width+1]){seen[at+width+1]=1;stack[count++]=at+width+1;}
      }
    }
    found.push({pixels:x0>0&&y0>0&&x1<width-1&&y1<height-1?Array.from(stack.subarray(0,count)):[],width,x0,y0,x1,y1,count});
  }
  return found;
}
function widen(marks,width,height,by){
  for(let y=0;y<height;y++){let from=-1e9;const row=y*width;for(let x=0;x<width;x++)if(marks[row+x]===1){for(let k=Math.max(from+by+1,x-by,0);k<x;k++)marks[row+k]=2;from=x;}else if(x-from<=by)marks[row+x]=2;}
  const last=new Int32Array(width).fill(-1e9);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const at=y*width+x,on=marks[at];if(on&&on<3){for(let k=Math.max(last[x]+by+1,y-by,0);k<y;k++)marks[k*width+x]=3;last[x]=y;}else if(y-last[x]<=by)marks[at]=3;}
}
function outline(part,height,tiny=0){
  const left=new Int32Array(height).fill(part.width),right=new Int32Array(height).fill(-1),{x0,y0,x1,y1}=part;
  for(const at of part.pixels){const x=at%part.width,y=at/part.width|0;if(x<left[y])left[y]=x;if(x>right[y])right[y]=x;}
  let area=0;const edge=[[],[]],w=x1-x0+1,h=y1-y0+1;
  for(let y=y0;y<=y1;y++)if(right[y]>=0){area+=right[y]-left[y]+1;edge[0].push([left[y],y],[left[y],y+1]);edge[1].push([right[y]+1,y],[right[y]+1,y+1]);}
  const cross=([a,b],[c,d],[e,f])=>(c-a)*(f-b)-(d-b)*(e-a),hull=edge.map((side,n)=>{const kept=[];for(const p of side){while(kept.length>1&&(n?1:-1)*cross(kept.at(-2),kept.at(-1),p)<=0)kept.pop();kept.push(p);}return kept;}),round=[...hull[1],...hull[0].reverse()];
  const size=points=>Math.abs(points.reduce((sum,[x,y],n)=>{const [u,v]=points[(n+1)%points.length];return sum+x*v-u*y;},0))/2,full=area/(w*h);
  const corner=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>round.reduce((best,p)=>a*p[0]/w+b*p[1]/h>a*best[0]/w+b*best[1]/h?p:best)),four=size(corner);
  const at=part=>{const y=Math.round(y0+(h-1)*part);return right[y]-left[y]+1;},points=at(.1)<at(.5)*.65&&at(.9)<at(.5)*.65;
  const kind=Math.max(w,h)<tiny&&w<h*1.65&&h<w*1.65&&(area>four*1.2||full<.62&&points)&&area>size(round)*(points?.79:.87)?full<.62?'diamond':'ellipse':area<size(round)*(full>.85&&area<four*1.05&&area>four*.9?.93:.955)?null:full>.86||full>.66&&area<four*1.25?'rect':Math.abs(full-Math.PI/4)<.06&&area>four*1.25?'ellipse':Math.abs(full-.5)<.09?'diamond':null;
  return {left,right,kind,full,firm:area>size(round)*.93,even:points&&w<h*1.25&&h<w*1.25&&area>size(round)*.8};
}
function mended(group,height,width,own){
  const left=new Int32Array(height).fill(width),right=new Int32Array(height).fill(-1),pixels=group.flatMap(g=>g.pixels),y0=Math.min(...group.map(g=>g.y0)),y1=Math.max(...group.map(g=>g.y1));
  for(const at of pixels){const x=at%width,y=at/width|0;if(x<left[y])left[y]=x;if(x>right[y])right[y]=x;}
  const cross=([a,b],[c,d],[e,f])=>(c-a)*(f-b)-(d-b)*(e-a),hull=[left,right].map((side,n)=>{const kept=[];for(let y=y0;y<=y1;y++){if(right[y]<0)continue;const p=[side[y],y];while(kept.length>1&&(n?1:-1)*cross(kept.at(-2),kept.at(-1),p)<=0)kept.pop();kept.push(p);}return kept;});
  const edge=(kept,y)=>{let k=1;while(k<kept.length-1&&kept[k][1]<y)k++;const [a,b]=kept[k-1],[c,d]=kept[k]||kept[k-1];return d===b?a:a+(c-a)*(y-b)/(d-b);},has=new Set(pixels);
  for(let y=y0;y<=y1;y++)for(let x=Math.ceil(edge(hull[0],y)),to=edge(hull[1],y);x<=to;x++){const at=y*width+x;if(!has.has(at)&&own(at))pixels.push(at);}
  return {width,x0:Math.min(...group.map(g=>g.x0)),y0,x1:Math.max(...group.map(g=>g.x1)),y1,pixels};
}
function diagramFigures(source,across0,down0,read){
  const {rgba,width,height,lines}=level(source,across0,down0,read);
  let words=lines.flatMap(line=>stretches(line,width,height)).map(line=>{const xs=line.quad.map(p=>p[0]*width),ys=line.quad.map(p=>p[1]*height);return {score:line.score,text:line.text.replace(/\s+/g,' ').trim(),x:(Math.min(...xs)+Math.max(...xs))/2,y:(Math.min(...ys)+Math.max(...ys))/2,h:Math.hypot(xs[3]-xs[0],ys[3]-ys[0]),w:Math.hypot(xs[1]-xs[0],ys[1]-ys[0])};}).filter(word=>/[\p{L}\p{N}]/u.test(word.text));
  if(!words.length)return null;
  const letter=words.map(w=>w.h).sort((a,b)=>a-b)[words.length>>1];
  const wild=words.filter(w=>(w.score??1)<=.75&&w.h>=letter*1.8);words=words.filter(w=>!wild.includes(w));
  const {ink,paper}=inkOf(rgba,width,height,words);
  const pens=[],pen=pixels=>{
    const strong=pixels.filter(at=>ink[at]).sort((a,b)=>rgba[a*4]+rgba[a*4+1]+rgba[a*4+2]-rgba[b*4]-rgba[b*4+1]-rgba[b*4+2]);strong.length=Math.ceil(strong.length*.5);
    const color=[0,1,2].map(c=>{let sum=0;for(const at of strong)sum+=rgba[at*4+c]/paper(at,c);return Math.round(Math.min(255,sum/strong.length*255));});
    if(!strong.length||Math.max(...color)-Math.min(...color)<34)return null;
    let same=pens.find(p=>p.every((v,c)=>Math.abs(v-color[c])<40));if(!same)pens.push(same=color);
    return '#'+same.map(v=>v.toString(16).padStart(2,'0')).join('');
  };
  const thick=ink.slice();for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++){const i=y*width+x;if(!ink[i]&&(ink[i-1]||ink[i+1]||ink[i-width]||ink[i+width]))thick[i]=1;}
  const grounds=parts(width,height,i=>!thick[i],false).filter(p=>p.x0>0&&p.y0>0&&p.x1<width-1&&p.y1<height-1&&(p.x1-p.x0)*(p.y1-p.y0)<width*height*.4);
  let boxes=grounds.filter(p=>Math.min(p.y1-p.y0,p.x1-p.x0)>Math.max(10,letter*.25));
  const ground=new Int32Array(width*height);grounds.forEach((g,n)=>{for(const at of g.pixels)ground[at]=n+1;});
  const own=at=>thick[at]||ground[at]&&grounds[ground[at]-1].count<letter*letter*.12;
  const bits=grounds.filter(p=>p.count>letter*letter*.01&&Math.max(p.x1-p.x0,p.y1-p.y0)<letter*2),gap=Math.max(5,letter*.2),joined=new Set();
  for(const bit of bits){
    if(joined.has(bit))continue;const group=[bit];
    for(const one of group){if(group.length>6)break;for(const other of bits)if(other.x0-one.x1<gap&&one.x0-other.x1<gap&&other.y0-one.y1<gap&&one.y0-other.y1<gap&&!group.includes(other)&&!joined.has(other))group.push(other);}
    if(group.length<2||group.length>6)continue;
    const whole=mended(group,height,width,own),w=whole.x1-whole.x0+1,h=whole.y1-whole.y0+1,{kind}=outline(whole,height,letter*2.5);
    if(kind&&kind!=='rect'&&w<h*1.65&&h<w*1.65&&Math.min(w,h)>letter*.5){whole.count=whole.pixels.length;whole.sure=group.length>2;boxes=boxes.filter(p=>!group.includes(p));boxes.push(whole);for(const one of group)joined.add(one);}
  }
  const under=w=>{const found=new Set();for(let y=Math.max(0,w.y-w.h/2|0);y<Math.min(height,w.y+w.h/2);y++)for(let x=Math.max(0,w.x-w.w/2|0);x<Math.min(width,w.x+w.w/2);x++)found.add(ground[y*width+x]);found.delete(0);return [...found].map(n=>grounds[n-1]);},beneath=new Map(words.map(w=>[w,under(w)]));
  const alone=g=>Math.min(g.x1-g.x0,g.y1-g.y0)>letter*.5&&['ellipse','diamond'].includes(outline(g,height,letter*2.5).kind);
  for(const word of words){
    const group=[],said=[word];
    for(const w of said)for(const g of beneath.get(w))if(!group.includes(g)){group.push(g);for(const o of words)if(!said.includes(o)&&o.x>g.x0&&o.x<g.x1&&o.y>g.y0&&o.y<g.y1)said.push(o);}
    if(group.length<2||group.some(g=>g.split||alone(g)))continue;
    const whole=mended(group,height,width,own);
    if(whole.x1-whole.x0<letter*1.5||whole.y1-whole.y0<letter||group.some(g=>outline(g,height).kind&&(g.count>whole.pixels.length*.8||g.y1-g.y0>letter*.5&&g.x1-g.x0>letter*.5&&g.count<whole.pixels.length*.7))||!outline(whole,height).kind||outline(whole,height).kind!=='rect'&&!group.some(g=>g.count>whole.pixels.length*.6))continue;
    whole.count=whole.pixels.length;boxes=boxes.filter(p=>!group.includes(p));boxes.push(whole);for(const g of group)g.split=true;
  }
  const gaps=[],bare=ink.slice(),crumbed=ink.slice(),worded=w=>[...w.text].length>2;
  for(const part of parts(width,height,i=>ink[i],true)){
    const w=part.x1-part.x0,h=part.y1-part.y0;
    const letters=words.some(o=>part.x0>o.x-o.w*.55&&part.x1<o.x+o.w*.55&&part.y0>o.y-o.h*.55&&part.y1<o.y+o.h*.55),small=Math.max(w,h)<letter*1.1;
    if(letters||small)for(const at of part.pixels)bare[at]=0;
    if(letters||small&&Math.min(w,h)>letter*.25)for(const at of part.pixels)crumbed[at]=0;
  }
  const step=v=>Math.max(1,Math.round(letter*v));
  const between=b=>b.x1-b.x0>letter*5&&b.y1-b.y0>letter*4&&boxes.some(o=>o!==b&&(o.x1-o.x0)*(o.y1-o.y0)<(b.x1-b.x0)*(b.y1-b.y0)&&Math.min(o.x1,b.x1)-Math.max(o.x0,b.x0)>letter*.3&&Math.min(o.y1,b.y1)-Math.max(o.y0,b.y0)>letter*.3&&words.some(w=>worded(w)&&w.x>o.x0&&w.x<o.x1&&w.y>o.y0&&w.y<o.y1)&&outline(o,height).kind);
  for(const [from,wide] of [[bare,1],[crumbed,1],[bare,step(.09)],[crumbed,step(.09)],[bare,step(.18)],[bare,step(.3)]]){
    const shut=from.slice();widen(shut,width,height,wide);
    const held=parts(width,height,i=>!shut[i],false).filter(g=>g.pixels.length),pieces=[];
    for(const word of words){
      if(!worded(word)||pieces.some(g=>word.x>g.x0&&word.x<g.x1&&word.y>g.y0&&word.y<g.y1)||boxes.some(b=>word.x>b.x0&&word.x<b.x1&&word.y>b.y0&&word.y<b.y1&&(b.opened||outline(b,height).kind)))continue;
      const group=[],near=[word];
      for(const w of near)for(const g of held)if(!group.includes(g)&&g.x0<w.x+w.w/2&&g.x1>w.x-w.w/2&&g.y0<w.y+w.h/2+letter*.2&&g.y1>w.y-w.h/2-letter*.2&&(g.x1-g.x0)*(g.y1-g.y0)<width*height*.1){group.push(g);for(const o of words)if(worded(o)&&!near.includes(o)&&o.x>g.x0&&o.x<g.x1&&o.y>g.y0-letter*.5&&o.y<g.y1+letter*.5)near.push(o);}
      if(group.length<2||group.length>12||group.some(alone))continue;
      const whole=mended(group,height,width,at=>shut[at]);
      if(whole.pixels.length>(whole.x1-whole.x0)*(whole.y1-whole.y0)*.4&&(outline(whole,height).kind==='rect'||group.some(g=>g.pixels.length>whole.pixels.length*.6)))pieces.push(whole);
    }
    for(const g of held.concat(pieces)){
      if(!g.pixels.length||g.x0<=wide+1||g.y0<=wide+1||g.x1>=width-wide-2||g.y1>=height-wide-2)continue;
      if(from===bare)gaps.push(g);
      const w=g.x1-g.x0+2*wide,h=g.y1-g.y0+2*wide,named=words.some(o=>worded(o)&&o.x-o.w/2>g.x0-wide-letter*.4&&o.x+o.w/2<g.x1+wide+letter*.4&&o.y>g.y0&&o.y<g.y1),tiny=!named&&Math.max(w,h)<letter*2.5&&Math.min(w,h)>letter*.5&&w<h*1.65&&h<w*1.65&&(Math.min(w,h)>letter*.85||!words.some(o=>worded(o)&&Math.abs(o.x-(g.x0+g.x1)/2)<o.w/2&&Math.abs(o.y-(g.y0+g.y1)/2)<o.h/2));
      if(!tiny&&(!named||w<letter||h<letter*.7||w*h>width*height*.15))continue;
      const form=outline(g,height,tiny?letter*2.5:0);if(!form.kind||tiny===(form.kind==='rect'))continue;
      const over=boxes.filter(b=>Math.max(0,Math.min(b.x1,g.x1+wide)-Math.max(b.x0,g.x0-wide))*Math.max(0,Math.min(b.y1,g.y1+wide)-Math.max(b.y0,g.y0-wide))>Math.min(w*h,(b.x1-b.x0)*(b.y1-b.y0))*.3),whole=b=>b.opened||outline(b,height,tiny?letter*2.5:0).kind;
      const same=over.filter(b=>whole(b)&&(b.x1-b.x0)*(b.y1-b.y0)>w*h*.6&&!(tiny&&between(b)));if(same.length){for(const b of same)if((b.x1-b.x0)*(b.y1-b.y0)<w*h*1.5)b.sure=true;continue;}
      if(named&&over.some(b=>whole(b)&&words.some(o=>worded(o)&&o.x>b.x0&&o.x<b.x1&&o.y>b.y0&&o.y<b.y1)))continue;
      const pixels=[];for(let y=g.y0-wide;y<=g.y1+wide;y++){const row=Math.max(g.y0,Math.min(g.y1,y)),in_=tiny?Math.max(0,g.y0-y,y-g.y1):0;if(form.right[row]>=0)for(let x=form.left[row]-wide+in_;x<=form.right[row]+wide-in_;x++)pixels.push(y*width+x);}
      boxes=boxes.filter(b=>!over.includes(b)||(b.x1-b.x0)*(b.y1-b.y0)>w*h*1.6);
      if(tiny&&form.kind==='diamond'&&g.x0>wide*2+1&&g.y0>wide*2+1&&g.x1<width-wide*2-2&&g.y1<height-wide*2-2){
        const cx=(g.x0+g.x1)/2,cy=(g.y0+g.y1)/2,a=(g.x1-g.x0)/2+wide*2,b=(g.y1-g.y0)/2+wide*2,whole=[];for(let y=Math.ceil(cy-b);y<=cy+b;y++){const half=a*(1-Math.abs(y-cy)/b);for(let x=Math.ceil(cx-half);x<=cx+half;x++)whole.push(y*width+x);}
        boxes.push({width,x0:Math.ceil(cx-a),y0:Math.ceil(cy-b),x1:Math.floor(cx+a),y1:Math.floor(cy+b),pixels:whole,count:whole.length,opened:true,sure:true,form:'diamond'});continue;
      }
      boxes.push({width,x0:g.x0-wide,y0:g.y0-wide,x1:g.x1+wide,y1:g.y1+wide,pixels,count:pixels.length,opened:true,sure:true,form:form.kind});
    }
  }
  for(const box of boxes){box.words=words.filter(w=>w.y>box.y0&&w.y<box.y1&&w.x>box.x0&&w.x<box.x1);Object.assign(box,outline(box,height,box.words.some(w=>[...w.text].length>2)?0:letter*2.5));if(box.form)box.kind=box.form;}
  const rays=box=>{const cx=(box.x0+box.x1)/2,cy=(box.y0+box.y1)/2;return Array.from({length:24},(_,n)=>{const a=n*Math.PI/12,ux=Math.cos(a),uy=Math.sin(a),on=r=>{const x=Math.round(cx+ux*r),y=Math.round(cy+uy*r);return x>=0&&y>=0&&x<width&&y<height&&ink[y*width+x];};let r=0;while(r<letter*2&&!on(r))r++;const from=r;while(r<letter*3&&(on(r)||on(r+1)))r++;return [from,r];});};
  const middle=list=>list.sort((a,b)=>a-b)[list.length>>1];
  for(const box of boxes)if(box.kind==='ellipse'&&box.words.every(w=>[...w.text].length<3)&&Math.max(box.x1-box.x0,box.y1-box.y0)<letter*1.5){
    const seen=rays(box),wall=middle(seen.map(([a,b])=>b-a));if(wall<Math.max(5,letter*.09)||seen.filter(([a,b])=>b-a>wall*.6).length<20)continue;
    box.heavy=true;const grow=Math.round(wall*.6);box.x0-=grow;box.x1+=grow;box.y0-=grow;box.y1+=grow;
    const left=new Int32Array(height).fill(width),right=new Int32Array(height).fill(-1),a=(box.x1-box.x0)/2,b=(box.y1-box.y0)/2,cx=(box.x0+box.x1)/2,cy=(box.y0+box.y1)/2;
    if(box.x0<1||box.y0<1||box.x1>=width-1||box.y1>=height-1){box.kind=null;continue;}
    for(let y=box.y0;y<=box.y1;y++){const half=a*Math.sqrt(Math.max(0,1-((y-cy)/b)**2));left[y]=Math.round(cx-half);right[y]=Math.round(cx+half);}
    box.left=left;box.right=right;
  }
  const small=b=>{if(b.heavy)return true;const w=b.x1-b.x0+1,h=b.y1-b.y0+1;return b.kind!=='rect'&&w<h*1.65&&h<w*1.65&&(Math.min(w,h)>letter*.85||!words.some(o=>[...o.text].length>(b.words.includes(o)?2:1)&&Math.abs((b.x0+b.x1)/2-o.x)<o.w/2&&Math.abs((b.y0+b.y1)/2-o.y)<o.h/2));};
  for(const b of boxes)if(b.words.every(w=>[...w.text].length<3)&&Math.min(b.x1-b.x0,b.y1-b.y0)<letter*2)b.sign=small(b);
  boxes=boxes.filter(b=>b.kind&&(b.sign||(b.words.length?b.y1-b.y0>letter*.8&&b.x1-b.x0>letter:Math.min(b.x1-b.x0,b.y1-b.y0)>=Math.max(27,letter*1.2)))).filter((b,_,all)=>!all.some(o=>o!==b&&o.x0>=b.x0&&o.x1<=b.x1&&o.y0>=b.y0&&o.y1<=b.y1));
  const halves=boxes.filter(b=>b.sign&&!b.heavy);boxes=boxes.filter(b=>!halves.includes(b)||!halves.some(o=>o!==b&&Math.max(o.x0-b.x1,b.x0-o.x1,o.y0-b.y1,b.y0-o.y1)<Math.max(letter*.35,Math.min(b.x1-b.x0,b.y1-b.y0)*.65)));
  for(const b of boxes)if(b.kind==='diamond'&&b.even)b.sure=true;
  const over=(a,b)=>Math.max(0,Math.min(a.x1,b.x1)-Math.max(a.x0,b.x0))*Math.max(0,Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0)),room=b=>(b.x1-b.x0)*(b.y1-b.y0);
  boxes=boxes.filter(b=>!boxes.some(o=>o!==b&&room(o)<room(b)&&over(o,b)>room(o)*.03));
  if(boxes.length<2||!boxes.some(b=>b.words.length))return null;
  const owner=new Int16Array(width*height).fill(-1);
  boxes.forEach((box,n)=>{
    for(let y=box.y0;y<=box.y1;y++)for(let x=box.left[y];x<=box.right[y];x++)owner[y*width+x]=n;
  });
  const run=(x,y,dx,dy)=>{let n=0;for(;x>=0&&y>=0&&x<width&&y<height&&ink[y*width+x];n++){x+=dx;y+=dy;}return n;};
  const across=boxes.flatMap(box=>[.3,.4,.6,.7].flatMap(part=>{
    const y=Math.round(box.y0+(box.y1-box.y0)*part);
    return [[box.left[y]-1,-1],[box.right[y]+1,1]].map(([x,way])=>{
      for(let gap=0;gap<3&&!ink[y*width+x];gap++)x+=way;
      const w=run(x,y,way,0),mid=x+way*(w>>1),h=w?run(mid,y,0,1)+run(mid,y,0,-1)-1:0;return w&&h>0?w*h/Math.hypot(w,h):0;
    });
  })).filter(Boolean).sort((a,b)=>a-b);
  const stroke=Math.max(2,Math.min(letter*.5,across[across.length>>1]||2));
  const reach=Math.ceil(stroke*1.6+2),near=owner.slice();
  let rim=[];for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++){const i=y*width+x;if(near[i]>=0&&(near[i-1]<0||near[i+1]<0||near[i-width]<0||near[i+width]<0))rim.push(i);}
  for(let step=0;step<reach;step++){
    const next=[];for(const i of rim)for(const to of [i-1,i+1,i-width,i+width]){const x=to%width;if(near[to]>=0||x<1||x>width-2||to<width||to>=near.length-width)continue;near[to]=near[i];next.push(to);}
    rim=next;
  }
  const hidden=grounds.filter(g=>Math.min(g.x1-g.x0,g.y1-g.y0)>Math.max(4,letter*.1)&&Math.max(g.x1-g.x0,g.y1-g.y0)<letter*2.5&&owner[g.pixels[g.pixels.length>>1]]<0&&!words.some(o=>[...o.text].length>(Math.min(g.x1-g.x0,g.y1-g.y0)>letter*.5?2:1)&&Math.abs((g.x0+g.x1)/2-o.x)<o.w/2&&Math.abs((g.y0+g.y1)/2-o.y)<o.h/2)).map(g=>{const [first]=g.pixels,side=Array.from({length:4},()=>[first%width,first/width|0]);for(const at of g.pixels){const x=at%width,y=at/width|0;if(x<side[0][0])side[0]=[x,y];if(x>side[1][0])side[1]=[x,y];if(y<side[2][1])side[2]=[x,y];if(y>side[3][1])side[3]=[x,y];}[[-3,0],[3,0],[0,-3],[0,3]].forEach(([u,v],n)=>{side[n][0]+=u;side[n][1]+=v;});return {g,side};});
  const filled=part=>{const d=Math.ceil(stroke);let n=0;for(const at of part.pixels)if(ink[at-d]&&ink[at+d]&&ink[at-d*width]&&ink[at+d*width]&&ink[at-d*width-d]&&ink[at-d*width+d]&&ink[at+d*width-d]&&ink[at+d*width+d]&&++n>letter*letter*.015)return true;return false;};
  const crowd=part=>{
    const r=letter*.6,cell=Math.max(2,Math.round(letter*.1)),cells=new Map();for(const at of part.pixels){const key=((at/width|0)/cell|0)*4096+(at%width/cell|0);cells.set(key,(cells.get(key)||0)+1);}
    const step=Math.ceil(r/cell);let most=0;
    for(const key of cells.keys()){let n=0;for(let v=-step;v<=step;v++)for(let u=-step;u<=step;u++)if(Math.hypot(u,v)*cell<=r)n+=cells.get(key+v*4096+u)||0;if(n>most)most=n;}
    return most/(r*stroke);
  };
  const bend=(part,p,q,clear)=>{
    const [x1,y1,x2,y2]=[p.x,p.y,q.x,q.y],mx=(x1+x2)/2,my=(y1+y2)/2,wide=Math.abs(x2-x1),high=Math.abs(y2-y1),bends=[[[x1,y1],[x2,y1],[x2,y2]],[[x1,y1],[x1,y2],[x2,y2]]],tight=Math.max(letter*.35,stroke*3);
    const over=new Map(),down=new Map();for(const at of part.pixels){const x=at%width,y=at/width|0;if(y>Math.min(y1,y2)&&y<Math.max(y1,y2)){const k=Math.round(x/stroke);over.set(k,(over.get(k)||0)+1);}if(x>Math.min(x1,x2)&&x<Math.max(x1,x2)){const k=Math.round(y/stroke);down.set(k,(down.get(k)||0)+1);}}
    const most=map=>[...map].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([k])=>k*stroke);
    if(high>stroke*3)for(const x of most(over))bends.push([[x1,y1],[x,y1],[x,y2],[x2,y2]]);
    if(wide>stroke*3)for(const y of most(down))bends.push([[x1,y1],[x1,y],[x2,y],[x2,y2]]);
    const off=(x,y,way)=>{let best=Infinity;for(let k=0;k+1<way.length;k++){const [ax,ay]=way[k],dx=way[k+1][0]-ax,dy=way[k+1][1]-ay,t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1)));best=Math.min(best,Math.hypot(x-ax-dx*t,y-ay-dy*t));}return best;};
    let best=null;
    for(const way of bends){
      const far=clear?part.pixels.map(at=>[at%width,at/width|0]).filter(([x,y])=>Math.hypot(x-p.x,y-p.y)>clear&&Math.hypot(x-q.x,y-q.y)>clear):[];
      if(clear&&(far.filter(([x,y])=>off(x,y,way)>tight).length>far.length*.06||part.pixels.some(at=>off(at%width,at/width|0,way)>letter*1.1)))continue;
      const points=way.slice(1).flatMap(([bx,by],k)=>{const [ax,ay]=way[k],n=Math.ceil(Math.hypot(bx-ax,by-ay)/tight);return Array.from({length:n},(_,m)=>[ax+(bx-ax)*m/n,ay+(by-ay)*m/n]);});
      const inked=points.filter(([x,y])=>part.pixels.some(at=>Math.hypot(at%width-x,(at/width|0)-y)<=tight)).length/(points.length||1),long=way.slice(1).reduce((sum,[x,y],k)=>sum+Math.hypot(x-way[k][0],y-way[k][1]),0);
      if(inked>.92&&(!best||long<best.long*.98))best={way,long};
    }
    const way=best?.way;if(way?.length>3){const small=k=>Math.hypot(way[k+1][0]-way[k][0],way[k+1][1]-way[k][1])<letter*.6;if(small(2))return [way[0],Math.abs(way[1][0]-way[0][0])>Math.abs(way[1][1]-way[0][1])?[x2,y1]:[x1,y2],way[3]];if(small(0))return [way[0],Math.abs(way[3][0]-way[2][0])>Math.abs(way[3][1]-way[2][1])?[x1,y2]:[x2,y1],way[3]];}
    return way||null;
  };
  const links=[],loose=[],drawn=[],close=Math.ceil(Math.max(letter*.6,stroke*2));
  const strokes=parts(width,height,i=>ink[i]&&near[i]<0,true),span=part=>Math.hypot(part.x1-part.x0,part.y1-part.y0),lies=part=>words.some(w=>[...w.text].length>2&&Math.abs((part.x0+part.x1)/2-w.x)<w.w/2&&Math.abs((part.y0+part.y1)/2-w.y)<w.h/2);
  const long=strokes.filter(part=>span(part)>letter*.8&&part.x0&&part.y0&&part.x1<width-1&&part.y1<height-1&&!lies(part));
  for(const tip of strokes){
    const size=span(tip);if(size<letter*.2||size>Math.max(letter*.9,stroke*8)||tip.count<size*stroke*.45||lies(tip))continue;
    const reachTo=letter*.4,close=long.filter(part=>part!==tip&&span(part)>size*1.5&&part.x0<tip.x1+reachTo&&part.x1>tip.x0-reachTo&&part.y0<tip.y1+reachTo&&part.y1>tip.y0-reachTo).map(part=>{let far=Infinity;for(let n=0;n<part.pixels.length;n+=2){const x=part.pixels[n]%width,y=part.pixels[n]/width|0;if(x<tip.x0-reachTo||x>tip.x1+reachTo||y<tip.y0-reachTo||y>tip.y1+reachTo)continue;for(let m=0;m<tip.pixels.length;m+=3)far=Math.min(far,Math.hypot(tip.pixels[m]%width-x,(tip.pixels[m]/width|0)-y));}return {part,far};}).filter(v=>v.far<reachTo);
    if(close.length!==1)continue;const [{part}]=close;
    part.pixels=part.pixels.concat(tip.pixels);part.count+=tip.count;part.x0=Math.min(part.x0,tip.x0);part.y0=Math.min(part.y0,tip.y0);part.x1=Math.max(part.x1,tip.x1);part.y1=Math.max(part.y1,tip.y1);tip.gone=true;
  }
  for(const part of strokes){
    part.away=true;
    if(part.gone||boxes.some(b=>part.x0>b.x0-letter*.35&&part.x1<b.x1+letter*.35&&part.y0>b.y0-letter*.35&&part.y1<b.y1+letter*.35))continue;
    const size=Math.hypot(part.x1-part.x0,part.y1-part.y0),said=words.some(w=>/[\p{L}\p{N}]{2}/u.test(w.text)&&part.x1-part.x0<w.w+letter&&part.y1-part.y0<w.h*1.6&&Math.abs((part.x0+part.x1)/2-w.x)<w.w/2+letter*.3&&Math.abs((part.y0+part.y1)/2-w.y)<w.h*.6);
    const rim=!part.x0||!part.y0||part.x1===width-1||part.y1===height-1,hole=part.count>.55*(part.x1-part.x0+1)*(part.y1-part.y0+1)&&Math.min(part.x1-part.x0,part.y1-part.y0)>stroke*3,faint=part.count<size*stroke*.45||Math.min(part.x1-part.x0,part.y1-part.y0)<size*.06&&(part.y1-part.y0>height*.6||part.x1-part.x0>width*.6)&&!boxes.some(b=>b.x0<part.x1+letter&&b.x1>part.x0-letter&&b.y0<part.y1+letter&&b.y1>part.y0-letter);
    part.away=rim||hole||faint;
    if(!said&&!rim&&!hole&&!faint&&size>Math.max(letter*.2,stroke*2))drawn.push(part);
    if(size<letter*.7||rim)continue;
    if(!said&&!hole&&!faint)loose.push(part);
    if(!said&&words.some(w=>{if([...w.text].length<3)return false;let n=0;for(const at of part.pixels)if(Math.abs(at%width-w.x)<w.w*.45&&Math.abs((at/width|0)-w.y)<w.h*.35)n++;return n>w.h*stroke*1.5;}))continue;
    const touch=new Map(),own=hidden.length?new Set(part.pixels):null;
    for(const at of part.pixels){const x=at%width,y=at/width|0;boxes.forEach((box,n)=>{const dx=Math.max(box.x0-x,0,x-box.x1),dy=Math.max(box.y0-y,0,y-box.y1),far=Math.hypot(dx,dy);if(far<=close+reach){const held=touch.get(n);if(!held||far<held.far)touch.set(n,{far,x,y});}});}
    for(const [n,held] of touch){
      const box=boxes[n];let sx=0,sy=0,count=0;for(const at of part.pixels){const x=at%width,y=at/width|0,far=Math.hypot(Math.max(box.x0-x,0,x-box.x1),Math.max(box.y0-y,0,y-box.y1));if(far<=held.far+stroke*1.5&&Math.hypot(x-held.x,y-held.y)<letter*.9){sx+=x;sy+=y;count++;}}
      held.x=Math.round(sx/count);held.y=Math.round(sy/count);
    }
    if(touch.size===1){
      const [[,p]]=touch;let far=0,end=null,word=null,gap=letter*.9;
      for(const at of part.pixels){const x=at%width,y=at/width|0,d=Math.hypot(x-p.x,y-p.y);if(d>far){far=d;end={x,y};}}
      if(far<letter*1.5)continue;
      for(const w of words){const d=Math.hypot(Math.max(Math.abs(end.x-w.x)-w.w/2,0),Math.max(Math.abs(end.y-w.y)-w.h/2,0));if(d<gap&&!boxes.some(b=>b.words.includes(w))){gap=d;word=w;}}
      if(word&&!/[\p{L}\p{N}]{2}/u.test(word.text))continue;
      touch.set(word||[end.x,end.y],end);
    }
    if(hidden.some(({g,side})=>g.x0>=part.x0&&g.x1<=part.x1&&g.y0>=part.y0&&g.y1<=part.y1&&side.every(([x,y])=>{for(let v=-4;v<=4;v++)for(let u=-4;u<=4;u++)if(own.has((y+v)*width+x+u))return true;})))continue;
    if(!filled(part)&&crowd(part)>5.5)continue;
    if(touch.size>2){
      const ends=[...touch],near=([,end])=>{let n=0;const r=Math.max(letter*.45,stroke*3);for(const at of part.pixels)if(Math.hypot(at%width-end.x,(at/width|0)-end.y)<=r)n++;return n/(r*stroke);},ink=ends.map(near),pointed=ink.map(v=>v>1.75),count=pointed.filter(Boolean).length,clear=ink.every(v=>v>1.75||v<1.4);
      const sides=ends.map(([n,{x,y}])=>{const b=boxes[n],off=[b.x0-x,x-b.x1,b.y0-y,y-b.y1];return off.indexOf(Math.max(...off));}),apart=sides.map((side,n)=>sides.every((other,m)=>m===n||other!==side)&&new Set(sides.filter((_,m)=>m!==n)).size===1),one=apart.indexOf(true);
      const into=pointed[one]&&count===1,from=one>=0&&!pointed[one]&&count>0;
      if(clear&&touch.size<6&&apart.filter(Boolean).length===1&&(into||from)){
        const single=ends[one];
        ends.forEach((end,n)=>{if(n!==one)links.push({a:into?end[0]:single[0],b:into?single[0]:end[0],ends:into?[end[1],single[1]]:[single[1],end[1]],open:false,part,short:false,heads:[1,2],bow:0,corner:true,way:bend(part,...(into?[end[1],single[1]]:[single[1],end[1]]),0)});});
      }
      continue;
    }
    if(touch.size!==2)continue;
    const [[a,p],[b,q]]=[...touch],open=typeof b!=='number',long=Math.hypot(p.x-q.x,p.y-q.y),wide=Math.max(letter*.45,stroke*3),r=Math.min(wide,long*.5);
    if(long<letter*.5)continue;
    if(!open){const [c,d]=[boxes[a],boxes[b]],gap=Math.hypot(Math.max(c.x0-d.x1,d.x0-c.x1,0),Math.max(c.y0-d.y1,d.y0-c.y1,0));if(long<gap*.7-stroke*2)continue;}
    const head=end=>{let n=0;for(const at of part.pixels)if(Math.hypot(at%width-end.x,(at/width|0)-end.y)<=r)n++;return n;};
    const ux=(q.x-p.x)/long,uy=(q.y-p.y)/long,middle=[],slices=new Array(12).fill(0);
    for(const at of part.pixels){const dx=at%width-p.x,dy=(at/width|0)-p.y,t=(dx*ux+dy*uy)/long;if(t>=0&&t<1)slices[t*12|0]++;if(t>.47&&t<.53)middle.push(dy*ux-dx*uy);}
    const usual=slices.sort((m,n)=>m-n)[4]/(long/12)*r||1,bow=middle.length?middle.sort((m,n)=>m-n)[middle.length>>1]:0;
    let near=0,stray=0;for(const at of part.pixels){const dx=at%width-p.x,dy=(at/width|0)-p.y,t=(dx*ux+dy*uy)/long;if(t>.25&&t<.75){near++;if(Math.abs(dy*ux-dx*uy-bow*4*t*(1-t))>Math.max(wide,Math.abs(bow)*.35))stray++;}}
    let corner=false,way=null;
    if(stray>near*.12||part.pixels.some(at=>{const dx=at%width-p.x,dy=(at/width|0)-p.y,t=(dx*ux+dy*uy)/long,u=Math.max(0,Math.min(1,t));return Math.hypot((t-u)*long,dy*ux-dx*uy-bow*4*u*(1-u))>Math.max(letter*1.1,Math.abs(bow)*.35);})){
      if(open)continue;
      way=bend(part,p,q,r);corner=!!way;
      if(!corner)continue;
    }
    const bent=Math.abs(bow)>Math.max(long*.07,stroke*2);if(bent&&!corner&&!open&&(way=bend(part,p,q,r)))corner=true;
    const thin=corner?r*stroke:usual,heads=[head(p)/thin,head(q)/thin];
    if(!open&&Math.max(...heads)<=1.6){
      const around=[p,q].map(end=>{let n=0;for(let v=-r|0;v<=r;v++)for(let u=-r|0;u<=r;u++){const x=end.x+u,y=end.y+v,at=y*width+x;if(Math.hypot(u,v)<=r&&x>=0&&y>=0&&x<width&&y<height&&ink[at]&&owner[at]<0)n++;}return n/(r*stroke);});
      const apart=around[0]-around[1];if(Math.abs(apart)>1){heads[+(apart<0)]=2;heads[+(apart>0)]=1;const end=[p,q][+(apart<0)];if(words.some(w=>[...w.text].length>2&&Math.abs(w.x-end.x)<w.w/2+letter*.3&&Math.abs(w.y-end.y)<w.h/2+letter*.3))heads.fill(1);}
    }
    if(open&&(Math.max(...heads)<=1.6||Math.abs(bow)>long*.25))continue;
    links.push({a,b,ends:[p,q],open,part,short:long<wide*3.5,heads,bow:bent&&!corner?bow:0,corner,way});
    if(b.text)b.reached=true;
  }
  if(!links.some(link=>!link.open))return null;
  {
    const ring=part=>boxes.some(b=>b.sign&&(b.x0+b.x1)/2>part.x0&&(b.x0+b.x1)/2<part.x1&&(b.y0+b.y1)/2>part.y0&&(b.y0+b.y1)/2<part.y1&&span(part)<Math.max(letter*3.2,Math.hypot(b.x1-b.x0,b.y1-b.y0)*1.6));
    const taken=new Set(links.map(link=>link.part)),odd=new Uint8Array(width*height),apart=Math.ceil(letter*.3);
    for(const part of drawn)if(!taken.has(part)&&span(part)>letter*.5&&!lies(part)&&!ring(part))for(const at of part.pixels){const x=at%width,y=at/width|0;if(!boxes.some(b=>!b.sign&&x>b.x0-close-reach&&x<b.x1+close+reach&&y>b.y0-close-reach&&y<b.y1+close+reach||b.sign&&b.sure&&x>b.x0-close-reach&&x<b.x1+close+reach&&y>b.y0-close-reach&&y<b.y1+close+reach))odd[at]=1;}
    widen(odd,width,height,apart);
    const walls=boxes.map(()=>false);near.forEach((n,at)=>{if(n>=0&&odd[at]&&ink[at])walls[n]=true;});
    const doubt=new Set(boxes.flatMap((b,n)=>b.sign&&!b.heavy&&!b.sure&&walls[n]?[n]:[]));
    for(let n=links.length-1;n>=0;n--){const link=links[n];if(doubt.has(link.a)||doubt.has(link.b)||link.part.pixels.some(at=>odd[at]))links.splice(n,1);}
    const kept=new Set(links.map(link=>link.part)),free=words.filter(w=>[...w.text].length>2&&!boxes.some(b=>b.words.includes(w)));
    const between=g=>{const beside=new Set();for(let k=0;k<g.pixels.length;k++){const at=g.pixels[k];for(const far of [reach+2,reach+2+Math.round(letter*.2)])for(const to of [at-far,at+far,at-far*width,at+far*width])if(near[to]>=0)beside.add(near[to]);}return beside.size>1;};
    const inside=g=>owner[g.pixels[g.pixels.length>>1]]>=0||boxes.some(b=>g.x0>=b.x0&&g.x1<=b.x1&&g.y0>=b.y0&&g.y1<=b.y1);
    const known=new Uint8Array(width*height);for(const link of links)for(const at of link.part.pixels)known[at]=1;
    const room=g=>{if(Math.max(g.x1-g.x0,g.y1-g.y0)<letter*2.2||words.some(w=>w.x>g.x0&&w.x<g.x1&&w.y>g.y0&&w.y<g.y1))return false;let all=0,ours=0;const d=Math.ceil(stroke+letter*.3)+2,here=new Set(g.pixels);
      for(const at of g.pixels)for(const step of [-1,1,-width,width])if(!here.has(at+step)){all++;for(let k=1;k<=d;k++){const to=at+step*k;if(known[to]||near[to]>=0){ours++;break;}}}return ours>all*.93;};
    const shy=(g,least)=>!room(g)&&Math.min(g.x1-g.x0,g.y1-g.y0)>letter*least&&!inside(g)&&(Math.min(g.x1-g.x0,g.y1-g.y0)>letter*.85||!words.some(w=>[...w.text].length>2&&g.x0>w.x-w.w/2-letter*.2&&g.x1<w.x+w.w/2+letter*.2&&g.y0>w.y-w.h/2-letter*.2&&g.y1<w.y+w.h/2+letter*.2))&&!between(g);
    const crumbs=grounds.filter(g=>g.pixels.length>letter*letter*.02&&shy(g,.15)),closed=g=>g.pixels.length>letter*letter*.08&&shy(g,.5)||crumbs.includes(g)&&crumbs.some(o=>o!==g&&o.x0-g.x1<apart&&g.x0-o.x1<apart&&o.y0-g.y1<apart&&g.y0-o.y1<apart);
    const around=part=>free.some(w=>{
      const hit=new Set();for(const at of part.pixels){const x=at%width-w.x,y=(at/width|0)-w.y;if(Math.abs(y)<w.h*.3&&Math.abs(x)>w.w*.35&&Math.abs(x)<w.w/2+letter*2)hit.add(x<0?0:1);if(Math.abs(x)<w.w*.3&&Math.abs(y)>w.h*.35&&Math.abs(y)<w.h/2+letter*2)hit.add(y<0?2:3);}
      return hit.size>3;
    });
    const shut=part=>{const has=new Set(part.pixels),cx=(part.x0+part.x1)/2,cy=(part.y0+part.y1)/2,far=span(part);let hit=0;for(let n=0;n<24;n++){const a=n*Math.PI/12;for(let r=0;r<far;r++){const x=Math.round(cx+Math.cos(a)*r),y=Math.round(cy+Math.sin(a)*r);if(has.has(y*width+x)||has.has(y*width+x+1)||has.has((y+1)*width+x)){hit++;break;}}}return hit>=15;};
    const lump=part=>{const w=part.x1-part.x0,h=part.y1-part.y0;return !ring(part)&&shut(part)&&!words.concat(wild).some(o=>[...o.text].length>2&&Math.abs((part.x0+part.x1)/2-o.x)<o.w*.55&&Math.abs((part.y0+part.y1)/2-o.y)<o.h*.8)&&Math.min(w,h)>letter*.7&&Math.max(w,h)<Math.min(letter*2.5,Math.min(w,h)*1.7);};
    const unread=boxes.some(b=>{if(b.sign||b.words.length||b.heavy)return false;let n=0,all=0;for(let y=Math.round(b.y0+(b.y1-b.y0)*.2);y<b.y0+(b.y1-b.y0)*.8;y++)for(let x=Math.round(b.x0+(b.x1-b.x0)*.2);x<b.x0+(b.x1-b.x0)*.8;x++){if(b.kind!=='rect'&&Math.abs(x-(b.x0+b.x1)/2)/(b.x1-b.x0)+Math.abs(y-(b.y0+b.y1)/2)/(b.y1-b.y0)>.36)continue;all++;n+=ink[y*width+x];}return n>all*.02;});
    const strange=new Uint8Array(width*height);for(const part of strokes)if(!part.gone&&!kept.has(part)&&!lies(part)&&span(part)>letter*.3)for(const at of part.pixels)strange[at]=1;
    const stacks=[];for(const w of words.filter(w=>[...w.text].length>2&&!boxes.some(b=>b.words.includes(w))).toSorted((a,b)=>a.y-b.y)){const on=stacks.find(g=>Math.abs(w.x-(g.x0+g.x1)/2)<Math.max(w.w,g.x1-g.x0)*.6&&w.y-w.h/2-g.y1<letter*.8);const [a,b,c,d]=[w.x-w.w/2,w.y-w.h/2,w.x+w.w/2,w.y+w.h/2];if(on){on.x0=Math.min(on.x0,a);on.x1=Math.max(on.x1,c);on.y1=Math.max(on.y1,d);}else stacks.push({x0:a,y0:b,x1:c,y1:d});}
    const framed=g=>{const cx=(g.x0+g.x1)/2,cy=(g.y0+g.y1)/2,a=(g.x1-g.x0)/2,b=(g.y1-g.y0)/2;let met=0;const quarter=new Set();
      for(let n=0;n<32;n++){const t=n*Math.PI/16,ux=Math.cos(t),uy=Math.sin(t),edge=Math.min(a/Math.abs(ux||1e-9),b/Math.abs(uy||1e-9));for(let r=Math.max(0,edge-letter*.3);r<edge+letter*1.6;r++){const x=Math.round(cx+ux*r),y=Math.round(cy+uy*r);if(x<1||y<1||x>=width-1||y>=height-1)break;if(strange[y*width+x]||strange[y*width+x+1]||strange[(y+1)*width+x]){met++;quarter.add(n>>3);break;}}}
      return met>=18&&quarter.size===4;};
    const tangled=boxes.some((b,n)=>{
      if(b.sign||!b.words.length)return false;
      const loose=parts(width,height,i=>ink[i]&&owner[i]===n,true).filter(part=>!b.words.concat(wild).some(w=>(w.h>letter*1.4||part.y1-part.y0<letter*1.6)&&Math.abs((part.x0+part.x1)/2-w.x)<w.w*.6&&Math.abs((part.y0+part.y1)/2-w.y)<w.h*.6));
      return loose.some(part=>part.y1-part.y0>letter*1.6&&(part.x1-part.x0>letter*2||part.y1-part.y0>(b.y1-b.y0)*.77))||loose.filter(part=>span(part)>letter*.8).reduce((sum,part)=>sum+part.count/stroke,0)>letter*8||b.words.some(w=>/^[xX+]$/.test(w.text))&&b.words.filter(w=>[...w.text].length>3).length>1;
    });
    const swallowed=words.some(w=>!boxes.some(b=>b.words.includes(w))&&/^[OoQ0〇○]\s+\p{L}{2}|\p{L}{2}\s+[OQ0〇○]$/u.test(w.text));
    const neither=boxes.some(b=>b.sign&&!b.heavy&&!b.form&&(b.kind==='ellipse'?b.full<.665:b.kind==='diamond'&&b.full>.63));
    const why=doubt.size?'doubt':neither?'neither':tangled?'walls':swallowed?'swallowed':stacks.some(framed)?'framed':grounds.concat(gaps).some(closed)?'closed':strokes.some(part=>!part.gone&&!part.away&&!kept.has(part)&&around(part))?'around':drawn.some(part=>!part.gone&&!kept.has(part)&&lump(part))?'lump':'';
    if(why)return {figures:null,why};
  }
  if(drawn.some(part=>boxes.filter(b=>b.x0>part.x0&&b.x1<part.x1&&b.y0>part.y0&&b.y1<part.y1).length>Math.max(2,boxes.length*.5)))return {figures:null};
  const all=words.map(w=>w.text).join(''),signs=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,strange=(all.match(signs)||[]).length*20<(all.match(/\p{Script=Latin}/gu)||[]).length;
  const tidy=w=>(strange?w.text.replace(signs,''):w.text).replace(/^[^\p{L}\p{N}("'“‘#$€£&@+-]+\s*|^[+-]\s*(?=\p{L})/u,'').replace(/\s*[<>|=~+-]+$/u,'');
  const said=w=>{const text=tidy(w);return /^\([^)]*$/.test(text)?text.slice(1).trimStart():text;};
  const clear=w=>(w.score??1)>=.7;
  const label=box=>{
    const rows=[];for(const w of box.words.filter(clear).toSorted((a,b)=>a.y-b.y)){const row=rows.find(r=>Math.abs(r[0].y-w.y)<Math.min(r[0].h,w.h)*.4&&!r.some(o=>Math.abs(o.x-w.x)<(o.w+w.w)*.35));if(row)row.push(w);else rows.push([w]);}
    const text=rows.map(row=>row.sort((a,b)=>a.x-b.x).map(said).filter(Boolean).join(' ')).filter(Boolean).join('\n');
    if(!box.sign||[...text].length>2)return text;
    if(box.kind!=='diamond')return '';
    const mx=(box.x0+box.x1)/2,my=(box.y0+box.y1)/2,rx=(box.x1-box.x0)*.3,ry=(box.y1-box.y0)*.3,own=[];
    for(let y=-ry|0;y<=ry;y++)for(let x=-rx|0;x<=rx;x++)if(Math.abs(x)/rx+Math.abs(y)/ry<=1.15&&ink[Math.round(my+y)*width+Math.round(mx+x)])own.push([mx+x,my+y]);
    if(own.length<rx*stroke*1.2)return '';
    const cx=own.reduce((n,p)=>n+p[0],0)/own.length,cy=own.reduce((n,p)=>n+p[1],0)/own.length;let turn=0,all=0;
    for(const [x,y] of own){const v=(y-cy)*Math.min(1.2,Math.max(.8,rx/ry)),r=(x-cx)**2+v**2;turn+=r*Math.cos(4*Math.atan2(v,x-cx));all+=r;}
    const lean=turn/(all||1);return lean>.25?'+':lean<-.25?'X':'';
  };
  const fits=boxes.filter(box=>!box.sign).map(box=>[box,label(box).split('\n')]).filter(([,lines])=>lines[0]).map(([box,lines])=>Math.min(((box.x1-box.x0)*22/letter-8)/(Math.max(...lines.map(line=>line.length))*.56),((box.y1-box.y0)*22/letter-4)/(lines.length*1.25)));
  const fit=Math.max(4,Math.min(14,...fits)),grown=Math.max(1,9/fit),type=Math.round(fit*grown*10)/10;
  let made=0;const figures=[],used=new Set(),seen=new Map(),scale=22/letter*grown,tint=(name,pixels)=>{const color=pen(pixels);return color?{[name]:color}:{};};
  for(const box of boxes)box.wall=[];
  near.forEach((n,at)=>{if(n>=0&&ink[at]&&owner[at]<0)boxes[n].wall.push(at);});
  boxes.forEach((box,n)=>{
    if(box.doubt)return;
    for(const w of box.words)used.add(w);
    const pad=box.kind==='diamond'?stroke*.75+1.5:stroke/2+1,x=box.x0-pad,y=box.y0-pad,w=box.x1-box.x0+2*pad,h=box.y1-box.y0+2*pad;
    figures.push({kind:box.kind,id:'box'+(n+1),...(label(box)?{label:label(box),size:type}:{}),x:Math.round(x),y:Math.round(y),w:Math.round(w),h:Math.round(h),...tint('stroke',box.wall)});
  });
  const port=(b,{x,y},to)=>{
    const u=(x-b.x0)/(b.x1-b.x0),v=(y-b.y0)/(b.y1-b.y0),sides=[[-u,[0,v]],[u-1,[1,v]],[-v,[u,0]],[v-1,[u,1]]].sort((a,b)=>b[0]-a[0]),keep=n=>Math.round(Math.max(0,Math.min(1,n))*100)/100;
    if(b.kind==='diamond')return [[0,.5],[1,.5],[.5,0],[.5,1]].sort((a,b)=>Math.hypot(a[0]-u,a[1]-v)-Math.hypot(b[0]-u,b[1]-v))[0];
    if(b.kind==='ellipse'){const s=(to.x-b.x0)/(b.x1-b.x0)-.5,t=(to.y-b.y0)/(b.y1-b.y0)-.5,far=Math.hypot(s,t)||1;return [keep(.5+s/far/2),keep(.5+t/far/2)];}
    return sides[0][1].map(keep);
  };
  const free=words.filter(w=>!used.has(w)),name=end=>typeof end==='number'?'box'+(end+1):end.text?end.id||=('text'+(++texts)):end.map(v=>Math.round(v*scale*10)/10);
  let texts=0;
  for(const w of free)if([...w.text].length===1&&links.some(link=>link.ends.some((end,n)=>link.heads[n]>1.1&&Math.hypot(w.x-end.x,w.y-end.y)<Math.max(w.w,w.h,letter*.8))))used.add(w);
  const covered=link=>{let n=0;for(const at of link.part.pixels){const x=at%width,y=at/width|0;if(words.some(w=>[...w.text].length>2&&Math.abs(x-w.x)<w.w*.55&&Math.abs(y-w.y)<w.h*.6))n++;}return n/link.part.pixels.length;},scrawl=new Set();
  for(const link of links)if(typeof link.a==='number'&&typeof link.b==='number')for(const other of links)if(other!==link&&!scrawl.has(other)&&other.part!==link.part&&(other.a===link.a&&other.b===link.b||other.a===link.b&&other.b===link.a)&&covered(link)>.3&&covered(link)>covered(other)+.2)scrawl.add(link);
  for(const link of links.toSorted((a,b)=>b.part.count-a.part.count)){
    const even=Math.max(...link.heads)<2.3&&Math.min(...link.heads)>1.35&&Math.min(...link.heads)>Math.max(...link.heads)*.7,pointed=link.heads.map((value,n)=>value>(value<link.heads[1-n]?1.85:1.6)&&value>link.heads[1-n]*(Math.hypot(link.ends[0].x-link.ends[1].x,link.ends[0].y-link.ends[1].y)<letter*2.4?1:.7)||link.short&&!boxes[link.a]?.heavy&&!boxes[link.b]?.heavy&&value>1.1&&value>link.heads[1-n]*1.5),[start,end]=(even||link.corner&&!link.short&&Math.max(...link.heads)<1.9&&!link.heads.includes(1))&&pointed[0]!==pointed[1]?[false,false]:pointed,turn=start&&!end,from=turn?link.b:link.a,to=turn?link.a:link.b,key=[name(from),name(to)].map(String).sort().join();
    if(seen.has(key)&&!link.way&&!link.bow&&typeof link.b==='number'||scrawl.has(link)){loose.push(link.part);links.splice(links.indexOf(link),1);continue;}
    if(link.part.count<(seen.get(key)||0)*.5)continue;seen.set(key,Math.max(link.part.count,seen.get(key)||0));
    const within=([x,y],end)=>{const b=boxes[end];return !!b&&x>=b.x0&&x<=b.x1&&y>=b.y0&&y<=b.y1;};
    const ends=turn?[link.ends[1],link.ends[0]]:link.ends,bends=link.way&&!within(link.way[1],link.a)&&!within(link.way.at(-2),link.b)&&Math.min(Math.abs(ends[0].x-ends[1].x),Math.abs(ends[0].y-ends[1].y))>letter*.35,way=bends&&(turn?link.way.toReversed():link.way),ports=[from,to].map((end,n)=>{
      if(typeof end!=='number')return null;const b=boxes[end];if(!way)return port(b,ends[n],ends[1-n]);
      const [at,next]=n?[way.at(-1),way.at(-2)]:way,keep=v=>b.kind!=='rect'?.5:Math.round(Math.max(.05,Math.min(.95,v))*100)/100;
      return Math.abs(at[0]-next[0])>=Math.abs(at[1]-next[1])?[+(next[0]>(b.x0+b.x1)/2),keep((at[1]-b.y0)/(b.y1-b.y0))]:[keep((at[0]-b.x0)/(b.x1-b.x0)),+(next[1]>(b.y0+b.y1)/2)];
    });
    let elbow=null;
    if(way){const [[x1,y1]]=way,[x2,y2]=way.at(-1),dx=x2-x1,dy=y2-y1,across=Math.abs(dx)>=Math.abs(dy),axis=across?0:1,cross=way.slice(1).findIndex((at,k)=>Math.abs(at[axis]-way[k][axis])<1&&Math.abs(at[1-axis]-way[k][1-axis])>1),t=(way[cross]?.[axis]-(across?x1:y1))/(across?dx:dy);if(cross>=0&&t>-.02&&t<1.02&&(way.length===3||cross===1))elbow=Math.round(Math.max(0,Math.min(1,t))*100)/100;}
    figures.push({kind:start||end?'arrow':'line',id:'line'+(++made),...(ports.some(Boolean)?{ports}:{}),...(elbow!==null?{elbow}:{}),from:name(from),to:name(to),...(start&&end?{headStart:'triangle',headEnd:'triangle'}:{}),...(link.corner&&(bends||!link.way)?{route:'auto'}:{}),...(link.bow?{route:'curved',bend:Math.round((turn?-link.bow:link.bow)*scale*10)/10}:{}),...tint('color',link.part.pixels),});
  }
  const [west,up,east,low]=[Math.min(...boxes.map(b=>b.x0)),Math.min(...boxes.map(b=>b.y0)),Math.max(...boxes.map(b=>b.x1)),Math.max(...boxes.map(b=>b.y1))];
  const written=w=>{
    if(Math.min(w.x-w.w/2,w.y-w.h/2,width-w.x-w.w/2,height-w.y-w.h/2)<letter*.8&&Math.max(west-w.x,w.x-east,up-w.y,w.y-low)>letter*2)return false;
    let n=0,all=0;for(let y=Math.max(0,w.y-w.h/2|0);y<Math.min(height,w.y+w.h/2);y++)for(let x=Math.max(0,w.x-w.w/2|0);x<Math.min(width,w.x+w.w/2);x++){all++;n+=ink[y*width+x];}return n>all*.03;};
  free.filter(w=>!used.has(w)&&(w.reached||clear(w))&&(w.reached||written(w))&&(/\p{L}/u.test(w.text)||(w.score??1)>.9)).forEach(w=>{
    const own=[];for(let y=Math.max(0,w.y-w.h/2|0);y<Math.min(height,w.y+w.h/2);y++)for(let x=Math.max(0,w.x-w.w/2|0);x<Math.min(width,w.x+w.w/2);x++)own.push(y*width+x);
    const high=w.h/letter;
    figures.push({kind:'text',id:name(w),text:said(w)||w.text,x:Math.round(w.x),y:Math.round(w.y),size:Math.round(Math.max(8,Math.min(42,Math.min(type*(high>.6&&high<1.7?1:high),Math.max(type*.7,w.w*scale/(said(w).length*.5||1)))))*10)/10,...tint('stroke',own)});
  });
  if(!links.some(link=>!link.open))return null;
  const much=list=>list.reduce((sum,part)=>sum+part.length,0),known=much(boxes.map(box=>box.wall))+much(links.map(link=>link.part.pixels)),missed=much(drawn.filter(part=>!links.some(link=>link.part===part)).map(part=>part.pixels));
  const spoke=boxes.flatMap(box=>box.words).map(word=>word.score??1).sort((a,b)=>a-b);
  if(missed>(known+missed)/5||spoke[spoke.length>>1]<.8)return {figures:null};
  const taken=new Set(links.map(link=>link.part)),left=loose.filter(part=>!taken.has(part));
  const covers=(part,list)=>list.some(w=>Math.abs((part.x0+part.x1)/2-w.x)<w.w*.55&&Math.abs((part.y0+part.y1)/2-w.y)<w.h*.6),hand=words.filter(w=>!clear(w)&&!w.reached);
  for(const part of parts(width,height,i=>ink[i]&&owner[i]>=0&&!boxes[owner[i]].sign,true)){const box=boxes[owner[part.pixels[0]]];if(box&&Math.min(part.x1-part.x0,part.y1-part.y0)>letter*.15&&Math.hypot(part.x1-part.x0,part.y1-part.y0)>letter*.4&&!covers(part,box.words.filter(clear)))left.push(part);}
  for(const part of strokes)if(!part.gone&&!taken.has(part)&&!left.includes(part)&&covers(part,hand))left.push(part);
  for(const figure of figures)for(const key of ['x','y','w','h'])if(key in figure)figure[key]=Math.round(figure[key]*scale*10)/10;
  let rest=null;
  if(left.length){rest=new Uint8ClampedArray(width*height*4).fill(255);for(const part of left)for(const at of part.pixels){const color=parseInt((part.color??=pen(part.pixels)||'#000000').slice(1),16);rest[at*4]=color>>16;rest[at*4+1]=color>>8&255;rest[at*4+2]=color&255;}}
  return {figures,scale,rest,width,height};
}
return {level,diagramFigures};
}
export const {level,diagramFigures}=diagramCore();
export function placed(shapes,figures){
  const own=new Map(figures.map(figure=>[figure.id,figure]));
  return shapes?.map(shape=>{
    const {size,ports,elbow}=own.get(shape.id)||{},next={...shape,...(size?{textSize:size}:{})};
    if(ports){
      next.geom={...shape.geom};next.bind={...shape.bind};
      ['start','end'].forEach((end,n)=>{const at=ports[n],box=at&&own.get(shape.bind?.[end]?.to);if(!box)return;next.bind[end]={...shape.bind[end],ax:at[0],ay:at[1]};next.geom['x'+(n+1)]=box.x+box.w*at[0];next.geom['y'+(n+1)]=box.y+box.h*at[1];});
      if(elbow!==undefined){
        const {x1,y1,x2,y2}=next.geom,across=Math.abs(x2-x1)>=Math.abs(y2-y1),[first,last]=ports.map(at=>at&&(at[0]===0||at[0]===1));
        next.route='elbow';next.elbow=elbow;delete next.bend;
        if(ports[0]&&ports[1]){if(first!==last)next.elbow=first===across?1:0;else if(first!==across){next.route='auto';delete next.elbow;}else if(elbow<.05||elbow>.95)next.elbow=.5;}
      }
    }
    return next;
  });
}
export async function figuresAside(rgba,width,height,lines){
  let worker=null,url='';
  try{
    url=URL.createObjectURL(new Blob(['"use strict";const core=('+diagramCore.toString()+')();onmessage=({data:[rgba,width,height,lines]})=>{const found=core.diagramFigures(rgba,width,height,lines);postMessage(found,found?.rest?[found.rest.buffer]:[]);};'],{type:'text/javascript'}));
    worker=new Worker(url,{name:'rapier-drawings'});
    return await new Promise((done,fail)=>{worker.onmessage=event=>done(event.data);worker.onerror=event=>{event.preventDefault?.();fail(new Error(event.message||'The drawing reader stopped'));};worker.postMessage([rgba,width,height,lines]);});
  }catch{return diagramFigures(rgba,width,height,lines);}
  finally{worker?.terminate();if(url)URL.revokeObjectURL(url);}
}
