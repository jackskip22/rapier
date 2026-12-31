// SPDX-License-Identifier: AGPL-3.0-only
const PDF_LIMITS = Object.freeze({bytes: 25 * 1024 * 1024, textPages: 4096,
  imagePages: 256, textItems: 1000000, pageTextCharacters: 4 * 1024 * 1024, pagePixels: 4 * 1024 * 1024,
  pageSide: 4096, sourceImagePixels: 16 * 1024 * 1024,
  temporaryCanvasPixels: 16 * 1024 * 1024, rasterBytes: 20 * 1024 * 1024, operationMs: 45000});
const escape = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const failure = (message, code) => Object.assign(new Error(message), {code});
const median = values => { const a = values.slice().sort((a, b) => a - b); return a[a.length >> 1] || 0; };
const multiply = (a, b) => [a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1],
  a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3], a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5]];
const identity = () => [1, 0, 0, 1, 0, 0];
const point = (m, x, y) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]];
function rectangle(m, x1, y1, x2, y2) {
  const p = [point(m,x1,y1),point(m,x1,y2),point(m,x2,y1),point(m,x2,y2)];
  const x = Math.min(...p.map(p=>p[0])), y = Math.min(...p.map(p=>p[1]));
  return {x, y, w: Math.max(...p.map(p=>p[0]))-x, h: Math.max(...p.map(p=>p[1]))-y};
}
const bounds = rows => rows.reduce((b, r) => ({x: Math.min(b.x,r.x), y: Math.min(b.y,r.y),
  right: Math.max(b.right,r.x+r.w), bottom: Math.max(b.bottom,r.y+r.h)}), {x:Infinity,y:Infinity,right:-Infinity,bottom:-Infinity});
const overlaps = (a, b) => Math.max(0, Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)) *
  Math.max(0, Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
const willLine = text => text === '<!-- /will -->' ||
  /^<!-- will\/1 [^:\s]+(?:: [^\r\n]+)? -->$/.test(text) && !text.slice(10, -4).includes('--');
const carried = line => line.runs.every(run => run.carrier) && willLine(inline(line).text);
function carrierEvidence(page, operators, api, wanted) {
  if (!wanted.size) return () => false;
  const fonts = new Map(), paths = new Map(), stack = [];
  let font = '', mode = 0;
  const noInk = glyph => {
    const key = font + ':' + glyph.fontChar;
    if (paths.has(key)) return paths.get(key);
    let empty = false;
    try {
      const face = page.commonObjs.get(font), data = page.commonObjs.get(face.loadedName + '_path_' + glyph.fontChar)?.path;
      if (data && data.length <= 1000000) {
        empty = true;
        let first = null, second = null;
        for (let at = 0; at < data.length && empty;) {
          const op = data[at++], points = [1, 1, 3, 2, 0][op];
          if (points == null || at + points * 2 > data.length) { empty = false; break; }
          if (op === 0 || op === 4) first = second = null;
          for (let n = 0; n < points; n++) {
            const x = data[at++], y = data[at++];
            if (!Number.isFinite(x) || !Number.isFinite(y)) { empty = false; break; }
            if (!first) first = [x, y];
            else if (!second && (x !== first[0] || y !== first[1])) second = [x, y];
            else if (second) {
              const left = (x - first[0]) * (second[1] - first[1]), right = (y - first[1]) * (second[0] - first[0]);
              if (!Number.isFinite(left) || !Number.isFinite(right) || left !== right) empty = false;
            }
          }
        }
      }
    } catch (_) {}
    paths.set(key, empty); return empty;
  };
  const ops = api.OPS;
  for (let at = 0; at < operators.fnArray.length; at++) {
    const op = operators.fnArray[at], args = operators.argsArray[at];
    if (op === ops.save || op === ops.paintFormXObjectBegin) stack.push({font, mode});
    else if (op === ops.restore || op === ops.paintFormXObjectEnd) ({font, mode} = stack.pop() || {font: '', mode: 0});
    else if (op === ops.setFont) font = args[0];
    else if (op === ops.setTextRenderingMode) mode = args[0];
    else if (op === ops.setGState) { for (const [key, value] of args[0] || []) if (key === 'Font') font = value[0]; }
    else if (op === ops.showText && wanted.has(font) && Array.isArray(args?.[0])) {
      const glyphs = args[0].filter(glyph => glyph && typeof glyph === 'object');
      if (!glyphs.length) continue;
      const invisible = mode === 3 || mode === 0 && glyphs.every(glyph => noInk(glyph) && (!glyph.accent || noInk(glyph.accent)));
      if (!fonts.has(font)) fonts.set(font, {all: true, parts: [], visible: [], length: 0, cache: new Map()});
      const entry = fonts.get(font), text = glyphs.map(glyph => glyph.unicode || '').join('');
      entry.all &&= invisible;
      entry.parts.push(text);
      if (!invisible) entry.visible.push([entry.length, entry.length + text.length]);
      entry.length += text.length;
    }
  }
  return run => {
    const entry = fonts.get(run.font), marker = run.str.trim();
    if (entry?.all) return true;
    if (!entry || !willLine(marker)) return false;
    if (entry.cache.has(marker)) return entry.cache.get(marker);
    const text = entry.text ??= entry.parts.join('');
    let found = false, invisible = true;
    for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker, at + 1)) {
      found = true;
      if (entry.visible.some(([start, end]) => start < at + marker.length && end > at)) { invisible = false; break; }
    }
    entry.cache.set(marker, found && invisible); return found && invisible;
  };
}
const sourceToken = text => '<span class="rapier-source-token" data-rapier-source="' + escape(encodeURIComponent(text)) +
  '" data-rapier-visible="' + escape(encodeURIComponent(text)) + '">' + escape(text) + '</span>';
const plain = lines => lines.map(l=>l.runs.map(r=>r.str).join('')).join(' ').trim();
const listMarker = text => /^(?:(\d{1,9})[.)]\s+|\[[ xX]\](?:\s+|$)|[☐☑](?:\s+|$)|[•◦▪●○‣](?:\s+|$)|[*+\-–]\s+)/.exec(text);
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
function separator(left, right, wrapped = false) {
  if (!left || !right || /\s$/.test(left) || /^\s/.test(right)) return '';
  if (wrapped && /[-\u2010\u00ad]$/.test(left) && /^\p{L}/u.test(right)) return '';
  if (cjk.test(left.at(-1)) && cjk.test(right[0])) return '';
  return ' ';
}

function linesFrom(runs) {
  const horizontal = runs.filter(r=>!r.vertical&&!r.sideways), vertical = runs.filter(r=>r.vertical), lines = [];
  for (const [items, isVertical] of [[horizontal,false],[vertical,true]]) {
    items.sort((a,b)=>a.order-b.order);
    const bands=[];
    for (const [i,r] of items.entries()) {
      const next=items[i+1];
      const label=next&&/^[*†‡]$/.test(r.str.trim())&&r.size<next.size*.8&&
        Math.abs(next.x-r.x-r.w)<1&&Math.abs(next.baseline-r.baseline)<next.size*.6;
      const axis = isVertical ? r.x : label?next.baseline:r.baseline;
      let band=bands.filter(b=>{
        const mixed=Math.abs(r.size-b.size)>Math.max(r.size,b.size)*.15;
        return Math.abs(axis-b.axis)<=(mixed?Math.max(r.size,b.size)*.6:1)&&
          (!mixed||isVertical||b.runs.some(t=>r.x<=t.x+t.w+Math.max(r.size,b.size)*2&&r.x+r.w>=t.x-Math.max(r.size,b.size)*2));
      }).sort((a,b)=>Math.abs(axis-a.axis)-Math.abs(axis-b.axis))[0];
      if (!band) {
        band = {axis, size:r.size, runs: [], vertical:isVertical}; bands.push(band);
      }
      if(r.size>band.size){band.axis=axis;band.size=r.size;}
      band.runs.push(r);
    }
    lines.push(...bands.sort(isVertical?(a,b)=>b.axis-a.axis:(a,b)=>a.axis-b.axis));
  }
  for (const run of runs.filter(r=>r.sideways)) {
    let line = lines.find(l=>l.sideways&&l.advance===run.advance&&Math.abs(l.axis-run.x)<=1);
    if (!line) { line={axis:run.x,size:run.size,runs:[],sideways:true,advance:run.advance}; lines.push(line); }
    line.runs.push(run);
  }
  for (const line of lines) {
    line.rtl = line.runs.reduce((n,r)=>n+(r.dir==='rtl'?r.str.length:-r.str.length),0)>0;
    line.runs.sort(line.sideways ? (a,b)=>line.advance*(a.baseline-b.baseline)||a.order-b.order : line.vertical ? (a,b)=>a.y-b.y : line.rtl ? (a,b)=>b.x-a.x || a.order-b.order : (a,b)=>a.x-b.x || a.order-b.order);
    if(!line.vertical&&!line.sideways&&!line.rtl)for(let i=0;i<line.runs.length;){
      let end=i+1,right=line.runs[i].x+line.runs[i].w;
      while(end<line.runs.length&&line.runs[end].x<right-.2){right=Math.max(right,line.runs[end].x+line.runs[end].w);end++;}
      line.runs.splice(i,end-i,...line.runs.slice(i,end).sort((a,b)=>a.order-b.order));i=end;
    }
    const b=bounds(line.runs);Object.assign(line,{x:b.x,y:b.y,w:b.right-b.x,h:b.bottom-b.y,
      size:line.runs.reduce((a,b)=>a.str.length>=b.str.length?a:b).size});
  }
  return lines;
}

function inline(line, {code = false, strip = 0, heading = false} = {}) {
  let html='', last=null, text='';
  for (const run of line.runs) {
    let value=run.str;
    if (strip) {const n=Math.min(strip,value.length);value=value.slice(n);strip-=n;}
    if (!value) continue;
    const gap=last && (line.sideways ? line.advance>0 ? run.y-last.y-last.h : last.y-run.y-run.h : line.vertical ? run.y-last.y-last.h : line.rtl ? last.x-run.x-run.w : run.x-last.x-last.w);
    const space=last && gap>run.size*.12 ? separator(text,value) : '';
    let part=escape(value.replace(/\u00ad$/u,''));
    if (!code && run.mono) part='<code>'+part+'</code>';
    else if (!code && !heading && /\p{L}/u.test(value)) {
      if (run.italic) part='<em>'+part+'</em>';
      if (run.bold) part='<strong>'+part+'</strong>';
    }
    if (!code && run.link) part='<a href="'+escape(run.link)+'">'+part+'</a>';
    if (!code && run.note) part='<sup class="footnote-ref"><a href="#fn'+run.note+'" id="fnref'+run.note+'">['+run.note+']</a></sup>';
    html+=space+part; text+=space+value;last=run;
  }
  return {html:html.trim(),text:text.trim()};
}

function lexicon(pages) {
  const whole=new Set(),hyphenated=new Set();
  for(const page of pages)for(const run of page.runs)for(const word of run.str.toLowerCase().match(/\p{L}+(?:-\p{L}+)*-?/gu)||[])
    if(!word.endsWith('-'))(word.includes('-')?hyphenated:whole).add(word);
  return {whole,hyphenated};
}

function paragraph(lines, strip = 0, heading = false, words = null) {
  let html='',text='';
  for (let i=0;i<lines.length;i++) {
    const part=inline(lines[i],{strip:i?0:strip,heading});
    const glue=separator(text,part.text,true);
    const stem=!glue&&words&&/(\p{L}+)-$/u.exec(text)?.[1].toLowerCase(),rest=stem&&/^\p{Ll}+/u.exec(part.text)?.[0];
    if(rest&&stem.length>1&&!words.hyphenated.has(stem+'-'+rest)&&(words.whole.has(stem+rest)||!(words.whole.has(stem)&&words.whole.has(rest)))){
      html=html.replace(/-((?:<\/[a-z]+>)*)$/,'$1');text=text.slice(0,-1);
    }
    html+=glue+part.html;text+=glue+part.text;
  }
  return html;
}

function glyphStops(operators, api, viewport) {
  const ops=api.OPS,stops=[],stack=[];
  let ctm=identity(),tm=identity(),tlm=identity(),size=0,scale=1,charSpace=0,wordSpace=0,leading=0;
  const shift=(m,x,y)=>multiply(m,[1,0,0,1,x,y]);
  for(let i=0;i<operators.fnArray.length;i++){
    const op=operators.fnArray[i],args=operators.argsArray[i]||[];
    if(op===ops.save)stack.push([ctm,size,scale,charSpace,wordSpace,leading]);
    else if(op===ops.restore){[ctm=identity(),size=0,scale=1,charSpace=0,wordSpace=0,leading=0]=stack.pop()||[];}
    else if(op===ops.transform)ctm=multiply(ctm,Array.from(ArrayBuffer.isView(args[0])||Array.isArray(args[0])?args[0]:args));
    else if(op===ops.paintFormXObjectBegin){stack.push([ctm,size,scale,charSpace,wordSpace,leading]);if(args[0])ctm=multiply(ctm,Array.from(args[0]));}
    else if(op===ops.paintFormXObjectEnd)[ctm=identity(),size=0,scale=1,charSpace=0,wordSpace=0,leading=0]=stack.pop()||[];
    else if(op===ops.beginText){tm=tlm=identity();}
    else if(op===ops.setFont)size=Number(args[1])||0;
    else if(op===ops.setHScale)scale=(Number(args[0])||100)/100;
    else if(op===ops.setCharSpacing)charSpace=Number(args[0])||0;
    else if(op===ops.setWordSpacing)wordSpace=Number(args[0])||0;
    else if(op===ops.setLeading)leading=Number(args[0])||0;
    else if(op===ops.setTextMatrix)tm=tlm=Array.from(ArrayBuffer.isView(args[0])||Array.isArray(args[0])?args[0]:args).slice(0,6);
    else if(op===ops.moveText){tlm=tm=shift(tlm,args[0],args[1]);}
    else if(op===ops.setLeadingMoveText){leading=-args[1];tlm=tm=shift(tlm,args[0],args[1]);}
    else if(op===ops.nextLine){tlm=tm=shift(tlm,0,-leading);}
    else if(op===ops.showText&&Array.isArray(args[0])){
      const page=multiply(multiply(viewport.transform,ctm),tm);
      let along=0;
      for(const glyph of args[0]){
        if(typeof glyph==='number'){along-=glyph/1000*size*scale;continue;}
        if(!glyph||typeof glyph!=='object')continue;
        const advance=((Number(glyph.width)||0)/1000*size+charSpace+(glyph.isSpace?wordSpace:0))*scale;
        const characters=[...String(glyph.unicode??'')];
        characters.forEach((text,at)=>stops.push({text,x0:page[4]+(along+advance*at/characters.length)*page[0],x1:page[4]+(along+advance*(at+1)/characters.length)*page[0],y:page[5]+along*page[1]}));
        along+=advance;
      }
      tm=shift(tm,along,0);
    }
  }
  return stops;
}

function characterEdges(run, stops) {
  if(run.vertical||run.sideways||run.dir==='rtl')return null;
  const along=stops.filter(stop=>Math.abs(stop.y-run.baseline)<run.size*.35&&stop.x1>run.x-1&&stop.x0<run.x+run.w+1);
  const edges=[];let at=0;
  for(const character of run.str){
    while(along[at]&&!along[at].text.trim()&&along[at].text!==character&&!edges.length)at++;
    const next=along[at];
    if(next&&next.text===character){edges.push([next.x0,next.x1]);at++;}
    else if(/\s/.test(character)){const before=edges.at(-1)?.[1]??next?.x0;if(before==null)return null;edges.push([before,before]);}
    else return null;
  }
  return along.slice(at).every(stop=>!stop.text.trim())?edges:null;
}

function linkRuns(runs, annotations, viewport, stops = []) {
  const links=[];
  for (const a of annotations) {
    if (a.subtype!=='Link' || !Array.isArray(a.rect)) continue;
    const url=a.url;
    if (typeof url!=='string' || /[\u0000-\u0020\u007f]/.test(url) || !/^(?:https?:|ftps?:|mailto:|tel:|callto:|sms:|xmpp:|matrix:)/i.test(url)) continue;
    links.push({...rectangle(viewport.transform,...a.rect),url});
  }
  return runs.flatMap(run=>{
    const link=links.find(a=>overlaps(run,a)>run.w*run.h*.12);
    if (!link) return [run];
    if (overlaps(run,link)>run.w*run.h*.65 || run.vertical || run.sideways || run.dir==='rtl') return [{...run,link:link.url}];
    const edges=stops.length?characterEdges(run,stops):null;
    if(edges&&edges.length===run.str.length){
      const middle=([a,b])=>(a+b)/2,first=edges.findIndex(edge=>middle(edge)>=link.x-.5),after=edges.findLastIndex(edge=>middle(edge)<=link.x+link.w+.5)+1;
      if(first>=0&&after>first){
        const cuts=[[0,first,null],[first,after,link.url],[after,run.str.length,null]].filter(([a,b])=>a<b);
        return cuts.map(([a,b,url])=>({...run,str:run.str.slice(a,b),x:edges[a][0],w:Math.max(0,edges[b-1][1]-edges[a][0]),link:url}));
      }
    }
    let start=Math.round((link.x-run.x)/run.w*run.str.length),end=Math.round((link.x+link.w-run.x)/run.w*run.str.length);
    start=Math.max(0,Math.min(run.str.length,start));end=Math.max(start,Math.min(run.str.length,end));
    const wordy=at=>/[\p{L}\p{N}\p{M}]/u.test(run.str[at]||''),joins=at=>wordy(at)||/['\u2019\-\u2010]/.test(run.str[at]||'')&&wordy(at-1)&&wordy(at+1);
    while(start>0 && joins(start-1) && joins(start))start--;
    while(end<run.str.length && joins(end) && joins(end-1))end++;
    return [[0,start,null],[start,end,link.url],[end,run.str.length,null]].filter(([a,b])=>a<b).map(([a,b,url])=>
      ({...run,str:run.str.slice(a,b),x:run.x+run.w*a/run.str.length,w:run.w*(b-a)/run.str.length,link:url}));
  });
}

function softHyphens(runs, operators, api) {
  let after=-1;
  for(let i=0;i<operators.fnArray.length;i++){
    if(operators.fnArray[i]!==api.OPS.showText)continue;
    const glyphs=operators.argsArray[i]?.[0];if(!Array.isArray(glyphs))continue;
    const text=glyphs.map(g=>typeof g==='object'?g?.unicode||'':'').join('');
    if(!text.endsWith('\u00ad'))continue;
    const stem=text.slice(0,-1).trim();if(!stem)continue;
    const run=runs.find(r=>r.order>after&&r.str.endsWith(stem));
    if(run){run.str+='\u00ad';after=run.order;}
  }
}

function footnotes(pages) {
  const notes=[], idCache=new WeakMap();
  let idRefs=0;
  const ids=(node,depth=0)=>{
    if(!node)return [];
    const hit=idCache.get(node);
    if(depth>64||hit===null||++idRefs>100000)throw failure('The PDF structure is too complex to import.','PDF_TEXT_LIMIT');
    if(hit)return hit;
    idCache.set(node,null);
    const out=node.type==='content'?[node.id]:[];
    if(node.type!=='content')for(const c of node.children||[]){const p=ids(c,depth+1);if((idRefs+=p.length)>100000)throw failure('The PDF structure is too complex to import.','PDF_TEXT_LIMIT');for(const x of p)out.push(x);}
    idCache.set(node,out);return out;
  };
  for(const page of pages){
    const seenVisit=new WeakSet();
    const visit=(node,depth=0)=>{
      if(!node||depth>64||seenVisit.has(node))return;
      seenVisit.add(node);
      if(node.role==='Note'||node.role==='FENote'){
        const label=node.children?.find(c=>c.role==='Lbl'), labelIds=label?ids(label):[];
        const labelRuns=page.runs.filter(r=>labelIds.includes(r.id));
        const mark=/^(\d{1,9})[.)]?$/.exec(plain(linesFrom(labelRuns)))?.[1]||'';
        if(mark){
          const content=new Set(ids(node)),runs=page.runs.filter(r=>content.has(r.id)),box=bounds(runs);
          notes.push({page,node,label,labelRuns,mark,runs,box});
        }
      }else for(const child of node.children||[])visit(child,depth+1);
    };visit(page.tree);
  }
  for(const page of pages)for(const a of page.annotations){
    if(a.subtype!=='Link'||!Array.isArray(a.dest)||a.dest[1]?.name!=='XYZ'||!Array.isArray(a.rect))continue;
    const note=notes.find(n=>{
      if(a.dest[0]?.num!==n.page.ref?.num||!Number.isFinite(a.dest[2])||!Number.isFinite(a.dest[3]))return false;
      const [x,y]=point(n.page.transform,a.dest[2],a.dest[3]),b=n.box,pad=n.runs[0]?.size||0;
      return x>=b.x-pad&&x<=b.right+pad&&y>=b.y-pad&&y<=b.bottom+pad;
    });
    if(!note)continue;
    const box=rectangle(page.transform,...a.rect);
    const run=page.runs.find(r=>[note.mark,'['+note.mark+']'].includes(r.str.trim())&&!note.labelRuns.includes(r)&&overlaps(r,box)>r.w*r.h*.5);
    if(run){note.node.note ||= String(notes.indexOf(note)+1);run.note=note.node.note;}
  }
}

function columnCut(free, width) {
  const candidates=free.filter(l=>!l.vertical&&l.w>width*.18&&l.w<width*.58), counts=new Map();
  for(const l of candidates){const x=Math.round(l.x/4);counts.set(x,(counts.get(x)||0)+1);}
  const starts=candidates.filter(l=>counts.get(Math.round(l.x/4))>=(candidates.length<12?2:3)).map(l=>l.x).sort((a,b)=>a-b);
  let cut=null,gap=width*.15;
  for(let i=2;i<starts.length-1;i++)if(starts[i]-starts[i-1]>gap){
    const left=free.filter(l=>l.x<starts[i] && l.x+l.w<starts[i]-l.size);
    if(left.length>=2){gap=starts[i]-starts[i-1];cut=(starts[i]+Math.max(...left.map(l=>l.x+l.w)))/2;}
  }
  return cut;
}

function blockFrame(b) {
  if(b.type==='image')return {x:b.x,y:b.y,w:b.w||0,h:b.h||0,anchor:b.y+(b.h||0)*.5};
  const box=bounds(b.lines||[]);
  return {x:box.x,y:b.lines?.[0]?.y??box.y,w:Math.max(0,box.right-box.x),h:Math.max(0,box.bottom-box.y),anchor:b.lines?.[0]?.y??box.y};
}

function spliceReadingOrder(blocks, item, cut, rtl = false) {
  const frame=blockFrame(item);
  const lane=box=>cut===null||box.x<cut-8&&box.x+box.w>cut+8?-1:(box.x+box.w*.5<cut?rtl?1:0:rtl?0:1);
  const col=lane(frame);
  if(col>=0){
    let lastSame=-1,firstAfter=-1;
    for(let i=0;i<blocks.length;i++){
      const other=blockFrame(blocks[i]),otherCol=lane(other);
      if(otherCol===col){
        if(other.y>=frame.anchor){blocks.splice(i,0,item);return;}
        lastSame=i;
      } else if(otherCol>col&&firstAfter<0)firstAfter=i;
    }
    if(lastSame>=0){blocks.splice(lastSame+1,0,item);return;}
    if(firstAfter>=0){blocks.splice(firstAfter,0,item);return;}
  }
  let at=blocks.findIndex(c=>blockFrame(c).y>=frame.anchor);
  if(at<0)at=blocks.length;
  blocks.splice(at,0,item);
}

function tagBlocks(tree, runs, pictures, markOrders = new Map(), width = 0) {
  const groups=new Map(), used=new Set(), usedPictures=new Set();
  for(const run of runs)if(run.id){if(!groups.has(run.id))groups.set(run.id,[]);groups.get(run.id).push(run);}
  const contents=new WeakMap();
  let contentReferences=0;
  const content=(node,depth=0)=>{
    const cached=contents.get(node);
    if(depth>64 || cached===null || ++contentReferences>100000)
      throw failure('The PDF structure is too complex to import.','PDF_TEXT_LIMIT');
    if(cached)return cached;
    contents.set(node,null);
    const ids=node.type==='content'?[node.id]:[];
    if(node.type!=='content')for(const child of node.children||[]){
      const part=content(child,depth+1);
      if((contentReferences+=part.length)>100000)
        throw failure('The PDF structure is too complex to import.','PDF_TEXT_LIMIT');
      for(const id of part)ids.push(id);
    }
    contents.set(node,ids);
    return ids;
  };
  const items=node=>content(node).flatMap(id=>groups.get(id)||[]);
  const block=(type,node,extra={})=>{
    const values=items(node);for(const r of values)used.add(r);
    const lines=[];let group=[];
    for(const r of values){
      const last=group.at(-1);
      if(last&&(last.eol||Math.abs(r.baseline-last.baseline)>Math.max(r.size,last.size)*.6)){
        lines.push(...linesFrom(group));group=[];
      }
      group.push(r);
    }
    lines.push(...linesFrom(group));
    return {type,lines,tagged:true,...extra};
  };
  let visited=0;
  function visit(node,depth=0,level=0) {
    if(++visited>100000 || depth>64)throw failure('The PDF structure is too complex to import.','PDF_TEXT_LIMIT');
    const children=node.children||[], role=node.role||'';
    if(/^H[1-6]$/.test(role))return [block(role.toLowerCase(),node)];
    if(role==='Table'){
      const rows=[], captions=[], seenRows=new Set();
      const find=(n,d=0)=>{if(!n)return;if(d>64||seenRows.has(n))throw failure('The PDF structure is too complex to import.','PDF_TEXT_LIMIT');seenRows.add(n);if(n.role==='TR')rows.push(n);else if(n.role==='Caption')captions.push(n);else for(const c of n.children||[])find(c,d+1);seenRows.delete(n);};find(node);
      const cells=rows.map(r=>(r.children||[]).filter(c=>c.role==='TD'||c.role==='TH'));
      const captionBlocks=captions.map(c=>block('caption',c)).filter(c=>c.lines.length);
      if(cells.length>=2 && cells[0].length>=1 && cells[0].length<=24 && cells.every(r=>r.length===cells[0].length && r.every(c=>!(c.colSpan>1||c.rowSpan>1)))) {
        const table=cells.map(row=>row.map(c=>block('p',c)));
        return [{type:'table',cells:table,lines:table.flatMap(r=>r.flatMap(c=>c.lines))},...captionBlocks];
      }
      return [...rows.flatMap(r=>(r.children||[]).flatMap(c=>visit(c,depth+1,level))),...captionBlocks];
    }
    if(role==='L')return children.flatMap(c=>visit(c,depth+1,level+1));
    if(role==='LI'){
      const label=children.find(c=>c.role==='Lbl');
      const nested=[], wlCache=new WeakMap();
      const withoutLists=(n,d=0)=>{
        const hit=wlCache.get(n);
        if(d>64||hit===null)throw failure('The PDF structure is too complex to import.','PDF_TEXT_LIMIT');
        if(hit)return hit;
        wlCache.set(n,null);
        const res={...n,children:(n.children||[]).filter(c=>{if(c.role==='L'){nested.push(c);return false;}return true;}).map(c=>withoutLists(c,d+1))};
        wlCache.set(n,res);return res;
      };
      const body=withoutLists({children:children.filter(c=>c.role!=='Lbl')});
      const marker=label?plain(linesFrom(items(label))):'';
      if(label)for(const r of items(label))used.add(r);
      const result=block('li',body,{marker,level});
      const parts=body.children.flatMap(c=>c.role==='LBody'?c.children||[]:[c]).filter(c=>['P','Caption','Code'].includes(c.role));
      if(parts.length>1){
        const paragraphs=parts.map(part=>block('p',part,{}).lines).filter(lines=>lines.length);
        if(paragraphs.length>1)result.paragraphs=paragraphs;
      }
      return [result,...nested.flatMap(c=>visit(c,depth+1,level))];
    }
    if(role==='Figure'){
      const captions=children.filter(c=>c.role==='Caption');
      const ids=new Set(content({...node,children:children.filter(c=>c.role!=='Caption')}));
      const matched=pictures.filter(p=>(p.ids||[p.id]).some(id=>ids.has(id))).map(p=>{
        usedPictures.add(p);
        const orders=[...(p.ids||[p.id]),...ids].map(id=>markOrders.get(id)).filter(Number.isFinite);
        return {...p,alt:node.alt||p.alt,markOrder:orders.length?Math.min(...orders):null};
      });
      return [...matched,...captions.flatMap(c=>visit(c,depth+1,level))];
    }
    if(node.note){
      const label=children.find(c=>c.role==='Lbl');
      if(label)for(const r of items(label))used.add(r);
      return [block('footnote',{children:children.filter(c=>c!==label)},{note:node.note})];
    }
    if(['P','H','Caption','Note','FENote','TD','TH','Code','BlockQuote'].includes(role)){
      const type=role==='Code'?'code':role==='BlockQuote'?'quote':role==='Caption'?'caption':role==='H'?'heading':'p';
      if(children.some(c=>c.role==='Figure')){
        const result=[];let part=[];
        const flush=()=>{if(part.length){result.push(block(type,{children:part}));part=[];}};
        for(const child of children){
          const nested=visit(child,depth+1,level);
          if(nested.length){flush();result.push(...nested);}else part.push(child);
        }
        flush();return result;
      }
      return [block(type,node)];
    }
    return children.flatMap(c=>visit(c,depth+1,level));
  }
  const raw=visit(tree).filter(b=>b.type==='image'||b.lines?.length);
  const orderOf=b=>b.type==='image'?b.markOrder:Math.min(...b.lines.flatMap(l=>l.runs.map(r=>r.order)));
  const blocks=raw.filter(b=>Number.isFinite(orderOf(b))).sort((a,b)=>orderOf(a)-orderOf(b));
  const cut=width?columnCut(raw.flatMap(b=>b.lines||[]),width):null,rtl=runs.reduce((n,r)=>n+(r.dir==='rtl'?1:-1),0)>0;
  for(const b of raw)if(!Number.isFinite(orderOf(b)))spliceReadingOrder(blocks,b,cut,rtl);
  for(let i=1;i<blocks.length;i++){
    const a=blocks[i-1],b=blocks[i],left=a.lines?.[0],right=b.lines?.[0];
    if(a.type==='p'&&b.type==='p'&&a.lines.length===1&&b.lines.length===1&&
        /^\d{1,3}$/.test(plain(a.lines))&&/^[a-z]$/.test(plain(b.lines))&&
        Math.abs(left.axis-right.axis)<1&&Math.abs(right.x-left.x-left.w)<left.size*.25){
      a.lines=linesFrom([...left.runs,...right.runs]);blocks.splice(i--,1);
    }
  }
  return {blocks,remaining:runs.filter(r=>!used.has(r)),pictures:pictures.filter(p=>!usedPictures.has(p))};
}

const amountText = text => /^[-−+(]?[$€£¥]?\s?\d[\d,. ]*%?\)?(?: ?(?:%|[\p{Ll}µ]{1,3}))?$/u.test(text);

function geometricBlocks(runs, pictures, width, height) {
  const sideways = linesFrom(runs.filter(run=>run.sideways));
  runs = runs.filter(run=>!run.sideways);
  const segmentRows=(source,limit)=>{
    const lines=[];
    for(const row of linesFrom(source)){
      if(row.vertical){lines.push(row);continue;}
      let segment=[];
      const flush=()=>{if(segment.length)lines.push(...linesFrom(segment));segment=[];};
      for(const run of row.runs){
        const prior=segment.at(-1);
        const gap=prior && (row.rtl?prior.x-run.x-run.w:run.x-prior.x-prior.w);
        if(gap>Math.max(row.size*limit,6) && !/^(?:\d{1,9}[.)]|\[[ xX]\]|[☐☑•◦▪●○‣*+\-–])$/.test(plain([{runs:segment}])))flush();
        segment.push(run);
      }
      flush();
    }
    return lines.sort((a,b)=>a.y-b.y||a.x-b.x);
  };
  let lines=segmentRows(runs,.55);
  const blocks=[],tables=[],taken=new Set();
  for(let i=0;i<lines.length;i++){
    if(taken.has(lines[i])||lines[i].vertical)continue;
    const first=lines.filter(l=>!taken.has(l)&&Math.abs(l.y-lines[i].y)<l.size*.4);
    if(first.length<2 || first.length>12 || first.some(l=>listMarker(inline(l).text)))continue;
    first.sort((a,b)=>a.x-b.x);
    if(first.some((l,c)=>c&&l.x-(first[c-1].x+first[c-1].w)<Math.max(l.size*.55,6)))continue;
    const grid=[first.map(l=>[l])];let y=first[0].y,lastY=y;
    const column=(l,from)=>{
      let best=-1,distance=Infinity;
      for(let c=from;c<first.length;c++){
        const h=first[c],left=c?first[c-1].x+Math.min(first[c-1].w,h.x-first[c-1].x-h.size*.5):-Infinity,right=first[c+1]?.x??Infinity;
        if(l.x<left-h.size*.5||l.x+l.w>right+h.size*.5)continue;
        const d=Math.min(Math.abs(l.x-h.x),Math.abs(l.x+l.w-h.x-h.w),Math.abs(l.x+l.w/2-h.x-h.w/2));
        if(d<distance){best=c;distance=d;}
      }
      return best;
    };
    let pitch=0;
    for(const candidate of lines){
      if(candidate.y<=lastY+first[0].size*.6 || candidate.y>lastY+first[0].size*3.2)continue;
      const row=lines.filter(l=>!taken.has(l)&&Math.abs(l.y-candidate.y)<l.size*.4).sort((a,b)=>a.x-b.x);
      if(!row.length || row.length>first.length || row.some(l=>listMarker(inline(l).text)))break;
      const cells=Array(first.length).fill(null);let from=0;
      for(const l of row){const c=column(l,from);if(c<0)break;cells[c]=l;from=c+1;}
      if(cells.filter(Boolean).length!==row.length)break;
      if(row.length<(first.length>2?2:first.length)){
        if(candidate.y-lastY<=first[0].size*1.55 && !/^(?:Table:|Figure:|:)\s/.test(plain(row)) &&
            cells.every((l,c)=>!l||grid.at(-1)[c]?.length&&Math.abs(l.x-grid.at(-1)[c][0].x)<=l.size*1.5)){
          cells.forEach((l,c)=>{if(l)grid.at(-1)[c].push(l);});
          lastY=row[0].y;continue;
        }
        break;
      }
      if(pitch&&Math.abs(candidate.y-y-pitch)>Math.max(pitch*.45,first[0].size*1.6))break;
      pitch||=row[0].y-y;
      grid.push(cells.map(l=>l?[l]:[]));y=lastY=row[0].y;
    }
    if(grid.length<2)continue;
    const header=first.every(l=>l.runs.every(r=>!r.str.trim()||r.bold))&&
      grid.slice(1).some(r=>r.some(cell=>cell.some(l=>l.runs.some(run=>run.str.trim()&&!run.bold))));
    const amounts=grid.slice(1).some(r=>r.some((cell,c)=>cell.length&&amountText(plain(cell))&&/\p{L}/u.test(plain(grid[0][c]))&&!amountText(plain(grid[0][c]))));
    if(grid.length===2&&!header&&!amounts)continue;
    let flowing=0;
    for(let r=1;r<grid.length;r++)for(let c=0;c<first.length;c++)if(grid[r-1][c].length&&grid[r][c].length&&/[\p{Ll},;-]$/u.test(plain(grid[r-1][c]))&&/^\p{Ll}/u.test(plain(grid[r][c])))flowing++;
    if(flowing*2>=(grid.length-1)*first.length)continue;
    if(!header&&!amounts&&first.length===2&&flowing>0&&[0,1].every(c=>median(grid.map(r=>r[c][0]?.w||0))>width*.26))continue;
    const cellLines=grid.flat(2);
    cellLines.forEach(l=>taken.add(l));
    tables.push({type:'table',cells:grid.map(row=>row.map(ls=>({lines:ls}))),lines:cellLines,y:grid[0][0][0].y,h:0});
  }
  const tabled=new Set(tables.flatMap(t=>t.lines.flatMap(l=>l.runs)));
  lines=segmentRows(runs.filter(r=>!tabled.has(r)),1.1);
  const free=lines;
  const cut=columnCut(free,width);
  const rtl=free.reduce((n,l)=>n+(l.rtl?1:-1),0)>0;
  const ordered=[];
  if(cut!==null){
    const body=documentStyles([{runs}]).body;
    const notes=free.filter(l=>l.y>height*.82&&l.size<body*.95);
    const columns=free.filter(l=>!notes.includes(l));
    const left=columns.filter(l=>l.x+l.w<=cut+l.size),right=columns.filter(l=>l.x>=cut-l.size);
    if(left.length>=2&&right.length>=2){
      const spans=columns.filter(l=>!left.includes(l)&&!right.includes(l)).sort((a,b)=>a.y-b.y);
      let floor=-Infinity;
      for(const span of [...spans,{y:Infinity}]){
        for(const column of rtl?[right,left]:[left,right])ordered.push(...column.filter(l=>l.y>=floor&&l.y<span.y).sort((a,b)=>a.y-b.y));
        if(span.y!==Infinity)ordered.push(span);floor=span.y;
      }
      ordered.push(...notes.sort((a,b)=>a.y-b.y||a.x-b.x));
    }
  }
  if(!ordered.length)ordered.push(...free.sort((a,b)=>a.vertical&&b.vertical?b.x-a.x||a.y-b.y:a.y-b.y||a.x-b.x));
  const continuingLine=(a,b)=>a&&b&&!a.vertical&&!b.vertical&&Math.abs(a.size-b.size)<=b.size*.1&&b.y>a.y&&b.y-a.y<=b.size*1.65;
  const authorLine=text=>{
    if(!text.endsWith('.'))return false;
    const names=text.slice(0,-1).split(/,\s*(?:and\s+)?|\s+and\s+/u);
    return names.length>1&&names.every(name=>/^\p{Lu}[\p{L}\p{M}'.’\-]*(?:\s+\p{Lu}[\p{L}\p{M}'.’\-]*)+$/u.test(name.trim()));
  };
  const laterYearItem=(at,line)=>{
    let previous=line;
    for(const next of ordered.slice(at+1)){
      if(!continuingLine(previous,next)||next.x<line.x-line.size*.6||Math.abs(next.x-line.x)>line.size*4)break;
      const marker=listMarker(inline(next).text);
      if(marker?.[1]?.length===4&&marker[0].includes('.')&&Math.abs(next.x-line.x)<=line.size*.3)return true;
      if(marker)break;
      previous=next;
    }
    return false;
  };
  let current=null,parentheses=0;
  for(const [at,line] of ordered.entries()){
    const text=inline(line).text,previous=current?.lines.at(-1);
    let marker=listMarker(text);
    const next=ordered[at+1],referenceYear=current?.type==='p'&&marker?.[1]?.length===4&&marker[0].includes('.')&&
      continuingLine(previous,line)&&line.x>previous.x+line.size*.6&&line.x<=previous.x+line.size*2&&
      authorLine(inline(previous).text)&&continuingLine(line,next)&&Math.abs(next.x-line.x)<=line.size*.3&&
      !listMarker(inline(next).text)&&!laterYearItem(at,line);
    const boldLead=current?.type==='p'&&current.isolated&&current.lines.length===1&&previous&&
      previous.runs.every(r=>!r.str.trim()||r.bold)&&plain([previous]).length<=90&&!/[.!?]$/.test(plain([previous]))&&
      line.runs.some(r=>r.str.trim()&&!r.bold);
    const separate=!previous || boldLead || current.type==='li' && Math.abs(line.x-previous.x)>line.size*2 ||
      Math.abs(line.size-previous.size)>line.size*.1 || line.vertical!==previous.vertical ||
      (!line.vertical&&(line.y-previous.y>line.size*1.65 || line.y<previous.y-line.size || Math.abs(line.x-previous.x)>line.size*2 || current.type!=='li'&&!referenceYear&&line.x>previous.x+line.size*.6)) ||
      (line.vertical&&Math.abs(line.x-previous.x)>line.size*1.65);
    if(referenceYear)marker=null;
    if(!separate&&parentheses>0&&marker?.[1]&&marker[0].includes(')'))marker=null;
    const isolated=!previous||line.y-previous.y>line.size*1.5;
    if((separate||marker)&&!marker&&isolated&&!line.vertical){
      let cutAt=0;
      while(cutAt<line.runs.length&&(!line.runs[cutAt].str.trim()||line.runs[cutAt].bold))cutAt++;
      const leadRuns=line.runs.slice(0,cutAt),restRuns=line.runs.slice(cutAt);
      const leadText=plain([{runs:leadRuns}]),restText=plain([{runs:restRuns}]);
      if(leadRuns.length&&restRuns.some(r=>r.str.trim()&&!r.bold)&&leadText.length>=3&&leadText.length<=64&&
          leadText.split(/\s+/).length<=7&&/^(?:\d+(?:\.\d+)*\.?\s+)?\p{Lu}/u.test(leadText)&&
          /[.:—–-]$/.test(leadText)&&/^\p{Lu}/u.test(restText)){
        const trimmed=leadRuns.map((r,idx)=>idx===leadRuns.length-1?{...r,str:r.str.replace(/\s*[.:—–-]\s*$/,'')}:r).filter(r=>r.str.trim());
        if(trimmed.length){
          blocks.push({type:'p',marker:'',strip:0,isolated:true,runIn:true,lines:linesFrom(trimmed)});
          current={type:'p',marker:'',strip:0,isolated:false,lines:linesFrom(restRuns).map((l,idx)=>idx?l:{...l,x:line.x,w:l.x+l.w-line.x})};
          blocks.push(current);parentheses=0;
          for(const bracket of text.match(/[()]/g)||[])parentheses=Math.max(0,parentheses+(bracket==='('?1:-1));
          continue;
        }
      }
    }
    if(separate||marker){current={type:marker?'li':'p',marker:marker?.[0]||'',strip:marker?.[0].length||0,isolated,lines:[]};blocks.push(current);parentheses=0;}
    current.lines.push(line);
    for(const bracket of text.match(/[()]/g)||[])parentheses=Math.max(0,parentheses+(bracket==='('?1:-1));
  }
  for(const picture of [...tables,...pictures])spliceReadingOrder(blocks,picture,cut,rtl);
  blocks.push(...sideways.map(line=>({type:'p',lines:[line]})));
  return blocks;
}

function documentStyles(pages) {
  const counts=new Map(),sizes=new Set(),bold=new Set();
  let plainBody=0;
  for(const page of pages)for(const run of page.runs){const size=Math.round(run.size*2)/2;counts.set(size,(counts.get(size)||0)+run.str.length);sizes.add(size);if(run.bold&&/\p{L}{3}/u.test(run.str))bold.add(size);}
  const body=[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]||12;
  for(const page of pages)for(const run of page.runs)if(!run.bold&&Math.abs(Math.round(run.size*2)/2-body)<.6&&/\p{L}{3}/u.test(run.str))plainBody+=run.str.length;
  const headings=[...sizes].filter(n=>n>=body*1.08&&n>body+.3).sort((a,b)=>b-a);
  return {body,headings,boldHeadings:headings.filter(n=>bold.has(n)),bodyBold:plainBody>0&&bold.has(body)};
}

function dropCaps(runs) {
  const body=documentStyles([{runs}]).body;
  for(const cap of runs.filter(r=>!r.vertical&&/^\p{L}$/u.test(r.str)&&r.size>=body*1.8)){
    const beside=runs.filter(r=>r.str&&!r.vertical&&r.size<cap.size*.6&&r.x>=cap.x+cap.w-1&&r.x-cap.x-cap.w<cap.size&&
      r.baseline>cap.y&&r.baseline<=cap.baseline+1).sort((a,b)=>a.baseline-b.baseline||a.x-b.x);
    const indent=beside[0]&&beside[0].x;
    if(!beside.length)continue;
    for(const r of beside)if(r.x===indent)Object.assign(r,{w:r.x+r.w-cap.x,x:cap.x});
    beside[0].str=cap.str+beside[0].str;cap.str='';
  }
  return runs.filter(r=>r.str);
}

function runningMatter(pages) {
  const seen=new Map();
  for(const [index,page] of pages.entries())for(const line of [...linesFrom(page.runs),...page.runs.filter(r=>r.str.length>=6).map(r=>({...r,runs:[r]}))]){
    if(line.y>page.height*.08 && line.y+line.h<page.height*.93)continue;
    let text=inline(line).text;
    if(willLine(text))continue;
    const number=/^(?:(?:page\s*)?\d+(?:\s*(?:of|\/|-)\s*\d+)?|[ivxlcdm]+)$/i.test(text);
    if(number)text='#page';
    const key=(line.y<page.height/2?'top:':'bottom:')+text;
    if(!seen.has(key))seen.set(key,[]);seen.get(key).push({index,line});
  }
  const removed=new Set();
  for(const rows of seen.values())if(new Set(rows.map(r=>r.index)).size>=Math.max(2,Math.ceil(pages.length*.6)))
    for(const {line} of rows)for(const run of line.runs)removed.add(run);
  return removed;
}

function renderBlocks(blocks, styles) {
  const output=[],notes=[];let lists=[],code=null,listBase=0;
  const closeLists=()=>{while(lists.length)output.push('</li></'+lists.pop().tag+'>');listBase=0;};
  const flushCode=()=>{if(code){output.push('<pre><code>'+escape(code.lines.join('\n'))+'\n</code></pre>');code=null;}};
  const listIndents=[];
  for(const b of blocks)if(b.type==='li'&&b.lines.length){const x=b.lines[0].x;if(!listIndents.some(n=>Math.abs(n-x)<b.lines[0].size*.6))listIndents.push(x);}
  listIndents.sort((a,b)=>a-b);
  blocks=blocks.flatMap(b=>{
    if(!b.lines?.some(carried))return [b];
    if(b.type==='table'||b.type==='footnote')return [b];
    const out=[];
    for(const line of b.lines){
      if(carried(line))out.push({type:'will',lines:[line]});
      else if(out.at(-1)?.type===b.type&&out.at(-1)!==b)out.at(-1).lines.push(line);
      else out.push({...b,lines:[line],...(out.length?{strip:0}:{})});
    }
    return out;
  });
  for(let i=0;i<blocks.length-1;i++){
    if(blocks[i].type==='caption'&&(!i||!['table','image'].includes(blocks[i-1].type))&&['table','image'].includes(blocks[i+1].type)&&blocks[i+2]?.type!=='caption'){
      const held=blocks[i];blocks[i]=blocks[i+1];blocks[i+1]=held;i++;
    }
  }
  let leading=true,priorType='';
  for(const b of blocks){
    if(b.type==='will'){closeLists();flushCode();output.push('<p>'+sourceToken(inline(b.lines[0]).text)+'</p>');continue;}
    if(b.type==='image'){closeLists();flushCode();priorType='image';output.push('<p'+(b.rotate?' data-md-layout="'+encodeURIComponent('<!--md-layout:v1 rotate='+b.rotate+'deg-->')+'"':'')+'><img data-rapier-asset="'+b.reference+'" alt="'+escape(b.alt)+'"></p>');continue;}
    if(!b.lines.length)continue;
    if(b.type==='footnote'){
      notes.push('<li id="fn'+b.note+'"><p>'+paragraph(b.lines,0,false,styles.words).replace(/\s*\u21a9\ufe0e?\s*$/u,'')+' <a class="footnote-backref" href="#fnref'+b.note+'">↩︎</a></p></li>');continue;
    }
    const text=plain(b.lines),size=median(b.lines.map(l=>l.size)),first=leading;leading=false;
    const mono=b.lines.every(l=>l.runs.every(r=>r.mono));
    if(b.type==='code'||mono&&!/^h[1-6]$/.test(b.type)){
      closeLists();
      if(!code)code={x:b.lines[0].x,unit:Math.max(1,median(b.lines.flatMap(l=>l.runs.map(r=>r.w/Math.max(1,r.str.length))))),lines:[]};
      for(const line of b.lines)code.lines.push(' '.repeat(Math.max(0,Math.min(120,Math.round((line.x-code.x)/code.unit))))+inline(line,{code:true}).text);
      continue;
    }
    flushCode();
    if(b.type==='li'){
      const match=/^\s*(\d{1,9})[.)]?/.exec(b.marker),tag=match?'ol':'ul';
      const indent=listIndents.findIndex(n=>Math.abs(n-b.lines[0].x)<b.lines[0].size*.6);
      if(!lists.length)listBase=indent;
      const depth=Math.min(16,b.level||Math.max(1,indent-listBase+1));
      while(lists.length>depth)output.push('</li></'+lists.pop().tag+'>');
      if(lists.length===depth&&lists.at(-1).tag!==tag){output.push('</li></'+lists.pop().tag+'>');}
      if(lists.length===depth)output.push('</li><li>');
      else {output.push('<'+tag+(match&&+match[1]!==1?' start="'+Number(match[1])+'"':'')+'><li>');lists.push({tag});}
      const task=/^\s*(?:\[([ xX])\]|([☐☑]))\s*$/.exec(b.marker);
      if(task)output.push('<input type="checkbox" disabled'+(task[1]?.toLowerCase()==='x'||task[2]==='☑'?' checked':'')+'> ');
      output.push(b.paragraphs?b.paragraphs.map(lines=>'<p>'+paragraph(lines,0,false,styles.words)+'</p>').join(''):paragraph(b.lines,b.strip||0,false,styles.words));continue;
    }
    closeLists();
    if(b.type==='table'){
      priorType='table';
      const amount=c=>b.cells.slice(1).every(r=>!r[c]?.lines.length||amountText(plain(r[c].lines)))&&b.cells.slice(1).some(r=>r[c]?.lines.length);
      output.push('<table><thead><tr>'+b.cells[0].map((c,i)=>'<th'+(amount(i)?' align="right"':'')+'>'+paragraph(c.lines,0,true,styles.words)+'</th>').join('')+'</tr></thead><tbody>'+b.cells.slice(1).map(r=>'<tr>'+r.map(c=>'<td>'+paragraph(c.lines,0,false,styles.words)+'</td>').join('')+'</tr>').join('')+'</tbody></table>');continue;
    }
    if(b.type==='caption'){
      const allItalic=b.lines.every(l=>l.runs.every(r=>!/\p{L}/u.test(r.str)||r.italic));
      const captionLines=allItalic?b.lines.map(l=>({...l,runs:l.runs.map(r=>({...r,italic:false}))})):b.lines;
      const forTable=priorType==='table'||priorType!=='image'&&/^(?:Table\b|:)/i.test(text);
      const prefix=forTable?(/^(?:Table:|:)\s/.test(text)?'':'Table: '):(/^Figure:\s/.test(text)?'':'Figure: ');
      const cls=forTable?'rapier-table-caption':'rapier-figure-caption';
      priorType='caption';
      output.push('<p class="'+cls+'"'+(b.lines[0].rtl?' dir="rtl"':'')+'>'+prefix+paragraph(captionLines,0,false,styles.words)+'</p>');continue;
    }
    let tag=b.type;
    if(tag==='p'&&!b.tagged || tag==='heading'){
      const short=text.length<180&&b.lines.length<=2,bold=b.lines.every(l=>l.runs.every(r=>!r.str.trim()||r.bold));
      const ranks=tag==='heading'?styles.headings:styles.boldHeadings,rank=ranks.findIndex(n=>Math.abs(n-size)<.6);
      const depth=bold&&/^(\d{1,3}(?:\.\d{1,3}){0,4})\.?\s+\p{Lu}/u.exec(text)?.[1].split('.').length;
      if(short&&rank>=0&&(tag==='heading'||bold))tag='h'+Math.min(6,depth?depth+1:rank+1);
      else if(short&&(bold||b.isolated&&/^[A-Z\s.IVX]+$/.test(text)&&/\p{L}{4}/u.test(text))&&/^(?:[IVX]+\.|\d+(?:\.\d+)*\.?\s|[A-Z][A-Z\s]+$)/.test(text))
        tag='h'+Math.min(6,depth?depth+1:styles.boldHeadings.length+1);
      else if(short&&bold&&b.isolated&&styles.bodyBold&&Math.abs(size-styles.body)<.6&&text.length<120&&(b.runIn||!/[.!?]$/.test(text)))
        tag='h'+Math.min(6,Math.max(styles.boldHeadings.length+1,styles.headings.length+1,2));
      else tag='p';
    }
    if(tag==='p'&&first&&b.lines.length<=2&&text.length<180&&size>=styles.body*1.4&&Math.abs(size-styles.headings[0])<.6)tag='h1';
    if(tag==='quote')tag='blockquote';
    if(!/^(?:p|h[1-6]|blockquote)$/.test(tag))tag='p';
    priorType=tag;
    output.push('<'+tag+(b.lines[0].rtl?' dir="rtl"':'')+'>'+paragraph(b.lines,0,tag[0]==='h',styles.words)+'</'+tag+'>');
  }
  closeLists();flushCode();
  if(notes.length)output.push('<section class="footnotes"><ol>'+notes.join('')+'</ol></section>');
  return output.join('\n');
}

const pdfIndexes = new WeakMap();
const latin = bytes => { let out = ''; for (let at = 0; at < bytes.length; at += 32768) out += String.fromCharCode(...bytes.subarray(at, at + 32768)); return out; };
function pdfDictionary(pdf, at) {
  while (at < pdf.length && /\s/.test(String.fromCharCode(pdf[at]))) at++;
  if (pdf[at] !== 60 || pdf[at + 1] !== 60) return null;
  let depth = 0;
  for (let p = at; p < Math.min(pdf.length, at + 65536); p++) {
    if (pdf[p] === 60 && pdf[p + 1] === 60) { depth++; p++; }
    else if (pdf[p] === 62 && pdf[p + 1] === 62) { depth--; p++; if (!depth) return {text: latin(pdf.subarray(at, p + 1)), end: p + 1}; }
    else if (pdf[p] === 40) return null;
  }
  return null;
}
function streamStart(pdf, at) {
  while (at < pdf.length && /[ \t\r\n\f\0]/.test(String.fromCharCode(pdf[at]))) at++;
  if (latin(pdf.subarray(at, at + 6)) !== 'stream') return -1;
  at += 6;
  if (pdf[at] === 13) at++;
  if (pdf[at] !== 10 && pdf[at - 1] !== 13) return -1;
  return pdf[at] === 10 ? at + 1 : at;
}
const keyOf = (num, gen) => num + 'R' + (gen ? gen : '');
async function inflate(bytes, maxBytes = 8 * 1024 * 1024) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const parts = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) return null;
      parts.push(value);
    }
  } catch (_) {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
async function pdfCrossReference(pdf) {
  const tail = latin(pdf.subarray(Math.max(0, pdf.length - 1024)));
  const start = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
  if (!start) return null;
  const offsets = new Map(), seen = new Set();
  let encrypted = false;
  for (let at = Number(start[1]), rounds = 0; Number.isSafeInteger(at) && at >= 0 && at < pdf.length && rounds < 64; rounds++) {
    if (seen.has(at)) return null;
    seen.add(at);
    let next = null;
    const head = latin(pdf.subarray(at, at + 64));
    if (/^\s*xref\b/.test(head)) {
      const end = latin(pdf.subarray(at, pdf.length)).indexOf('trailer');
      if (end < 0) return null;
      const lines = latin(pdf.subarray(at, at + end)).trim().split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean).slice(1);
      for (let line = 0; line < lines.length;) {
        const section = /^(\d+)\s+(\d+)$/.exec(lines[line++]);
        if (!section) return null;
        for (let n = 0; n < Number(section[2]); n++) {
          const entry = /^(\d{10})\s(\d{5})\s([nf])$/.exec(lines[line++] || '');
          if (!entry) return null;
          const key = keyOf(Number(section[1]) + n, Number(entry[2]));
          if (!offsets.has(key)) offsets.set(key, entry[3] === 'n' ? Number(entry[1]) : null);
        }
      }
      const trailer = pdfDictionary(pdf, at + end + 7);
      if (!trailer) return null;
      if (/\/Encrypt\b/.test(trailer.text)) encrypted = true;
      const stream = /\/XRefStm\s+(\d+)/.exec(trailer.text), prev = /\/Prev\s+(\d+)/.exec(trailer.text);
      if (stream) { const own = await xrefStream(pdf, Number(stream[1]), offsets); if (!own) return null; encrypted ||= own.encrypted; }
      next = prev ? Number(prev[1]) : null;
    } else {
      const own = await xrefStream(pdf, at, offsets);
      if (!own) return null;
      encrypted ||= own.encrypted; next = own.prev;
    }
    if (next === null) return {offsets, encrypted};
    at = next;
  }
  return null;
}
async function xrefStream(pdf, at, offsets) {
  const head = /^\s*(\d+)\s+(\d+)\s+obj\b/.exec(latin(pdf.subarray(at, at + 64)));
  if (!head) return null;
  const dict = pdfDictionary(pdf, at + head[0].length);
  if (!dict || !/\/Type\s*\/XRef\b/.test(dict.text)) return null;
  const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict.text), widths = /\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(dict.text);
  const size = /\/Size\s+(\d+)/.exec(dict.text), index = /\/Index\s*\[([\d\s]+)\]/.exec(dict.text);
  const filter = /\/Filter\s*\[?\s*\/(\w+)\s*\]?/.exec(dict.text), predictor = /\/Predictor\s+(\d+)/.exec(dict.text), columns = /\/Columns\s+(\d+)/.exec(dict.text);
  const first = streamStart(pdf, dict.end);
  if (!length || !widths || !size || first < 0 || first + Number(length[1]) > pdf.length || filter && filter[1] !== 'FlateDecode') return null;
  let data = pdf.subarray(first, first + Number(length[1]));
  try { if (filter) data = await inflate(data); } catch (_) { return null; }
  const w = widths.slice(1).map(Number), row = w[0] + w[1] + w[2];
  if (!row || w.some(value => value > 8)) return null;
  if (predictor && Number(predictor[1]) >= 10) {
    const width = Number(columns?.[1] || 1), out = new Uint8Array(Math.floor(data.length / (width + 1)) * width);
    for (let r = 0; r * (width + 1) < data.length - width; r++) {
      const kind = data[r * (width + 1)];
      for (let c = 0; c < width; c++) {
        const raw = data[r * (width + 1) + 1 + c], up = r ? out[(r - 1) * width + c] : 0, left = c ? out[r * width + c - 1] : 0, corner = r && c ? out[(r - 1) * width + c - 1] : 0;
        const p = left + up - corner, paeth = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner) ? left : Math.abs(p - up) <= Math.abs(p - corner) ? up : corner;
        out[r * width + c] = (raw + [0, left, up, (left + up) >> 1, paeth][kind]) & 255;
        if (kind > 4) return null;
      }
    }
    data = out;
  } else if (predictor && Number(predictor[1]) !== 1) return null;
  const ranges = (index ? index[1].trim().split(/\s+/).map(Number) : [0, Number(size[1])]);
  const number = (at, width) => { let value = 0; for (let n = 0; n < width; n++) value = value * 256 + data[at + n]; return value; };
  let cursor = 0;
  for (let r = 0; r + 1 < ranges.length; r += 2) for (let n = 0; n < ranges[r + 1]; n++, cursor += row) {
    if (cursor + row > data.length) return null;
    const type = w[0] ? number(cursor, w[0]) : 1, second = number(cursor + w[0], w[1]), third = number(cursor + w[0] + w[1], w[2]);
    const key = type === 1 ? keyOf(ranges[r] + n, third) : keyOf(ranges[r] + n, 0);
    if (!offsets.has(key)) offsets.set(key, type === 1 ? second : null);
  }
  const prev = /\/Prev\s+(\d+)/.exec(dict.text);
  return {prev: prev ? Number(prev[1]) : null, encrypted: /\/Encrypt\b/.test(dict.text)};
}
export async function pdfJpeg(pdf, ref, width, height) {
  const at = /^(\d+)R(\d*)$/.exec(String(ref || ''));
  if (!at || !(pdf instanceof Uint8Array)) return null;
  if (!pdfIndexes.has(pdf)) pdfIndexes.set(pdf, pdfCrossReference(pdf).catch(() => null));
  const index = await pdfIndexes.get(pdf);
  if (!index || index.encrypted) return null;
  const num = Number(at[1]), gen = Number(at[2] || 0), offset = index.offsets.get(keyOf(num, gen));
  if (!Number.isSafeInteger(offset)) return null;
  const head = /^\s*(\d+)\s+(\d+)\s+obj\b/.exec(latin(pdf.subarray(offset, offset + 64)));
  if (!head || Number(head[1]) !== num || Number(head[2]) !== gen) return null;
  const dict = pdfDictionary(pdf, offset + head[0].length);
  if (!dict) return null;
  const text = dict.text, number = key => { const m = new RegExp('/' + key + '\\s+(\\d+)(?!\\s+\\d+\\s+R)').exec(text); return m ? Number(m[1]) : null; };
  if (!/\/Subtype\s*\/Image\b/.test(text) || !/\/Filter\s*(?:\/DCTDecode|\[\s*\/DCTDecode\s*\])/.test(text) ||
      /\/(?:SMask|Mask|Decode|ImageMask|ColorTransform|SMaskInData)\b/.test(text) || /\/DeviceCMYK|\/Indexed|\/Separation|\/DeviceN|\/Lab\b/.test(text) ||
      number('Width') !== width || number('Height') !== height || number('BitsPerComponent') !== 8) return null;
  let length = number('Length');
  const indirect = /\/Length\s+(\d+)\s+(\d+)\s+R/.exec(text);
  if (length === null && indirect) {
    const where = index.offsets.get(keyOf(Number(indirect[1]), Number(indirect[2])));
    const value = Number.isSafeInteger(where) && /^\s*(\d+)\s+(\d+)\s+obj\s+(\d+)\s+endobj/.exec(latin(pdf.subarray(where, where + 64)));
    if (value && value[1] === indirect[1] && value[2] === indirect[2]) length = Number(value[3]);
  }
  const first = streamStart(pdf, dict.end);
  if (!Number.isSafeInteger(length) || first < 0 || first + length > pdf.length) return null;
  let last = first + length;
  while (last > first + 2 && [10, 13, 32, 0].includes(pdf[last - 1])) last--;
  const jpeg = pdf.subarray(first, last);
  if (jpeg.length < 4 || jpeg[0] !== 0xFF || jpeg[1] !== 0xD8 || jpeg[jpeg.length - 2] !== 0xFF || jpeg[jpeg.length - 1] !== 0xD9) return null;
  for (let p = 2; p + 9 < jpeg.length;) {
    if (jpeg[p] !== 0xFF) return null;
    const marker = jpeg[p + 1], segment = (jpeg[p + 2] << 8) | jpeg[p + 3];
    if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)) {
      const h = (jpeg[p + 5] << 8) | jpeg[p + 6], w = (jpeg[p + 7] << 8) | jpeg[p + 8], components = jpeg[p + 9];
      return w === width && h === height && (components === 1 || components === 3) ? jpeg.slice() : null;
    }
    if (marker === 0xD8 || marker >= 0xD0 && marker <= 0xD7) { p += 2; continue; }
    if (segment < 2) return null;
    p += 2 + segment;
  }
  return null;
}
async function pictureDigest(image){
  let data=image?.data;
  if(!data&&image?.bitmap&&typeof OffscreenCanvas==='function'){
    const w=image.bitmap.width,h=image.bitmap.height;
    if(!(w>0&&h>0))return null;
    const canvas=new OffscreenCanvas(w,h),context=canvas.getContext('2d');
    try{if(context){context.drawImage(image.bitmap,0,0);data=context.getImageData(0,0,w,h).data;}}
    finally{canvas.width=canvas.height=0;}
  }
  if(!data?.length||!globalThis.crypto?.subtle)return null;
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
  return Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join('')+'.'+data.length;
}
async function pagePictures(page, viewport, api, operators, ids, {embedImage, step, checkpoint, limits, stats, setRender, runs = [], seen = new Set(), source = null}) {
  const pictures=[],paths=[],stack=[],marks=[],ops=api.OPS;let matrix=identity(), invisible=false;
  for(let i=0;i<operators.fnArray.length;i++){
    await checkpoint();
    const op=operators.fnArray[i],args=operators.argsArray[i]||[];
    if(op===ops.save){stack.push(matrix);continue;}
    if(op===ops.restore){matrix=stack.pop()||identity();continue;}
    if(op===ops.transform){matrix=multiply(matrix,args);continue;}
    if(op===ops.paintFormXObjectBegin){stack.push(matrix);if(args[0])matrix=multiply(matrix,args[0]);continue;}
    if(op===ops.paintFormXObjectEnd){matrix=stack.pop()||identity();continue;}
    if(op===ops.beginMarkedContent||op===ops.beginMarkedContentProps){marks.push({id:ids.get(args[1]),artifact:(args[0]?.name||args[0])==='Artifact'});continue;}
    if(op===ops.endMarkedContent){marks.pop();continue;}
    if(op===ops.setTextRenderingMode && args[0]===3)invisible=true;
    if(op===ops.constructPath){
      const minMax=args[2];
      if(args[0]!==ops.endPath&&minMax&&!marks.some(m=>m.artifact)&&minMax.every(Number.isFinite))
        paths.push(rectangle(multiply(viewport.transform,matrix),minMax[0],minMax[1],minMax[2],minMax[3]));
      continue;
    }
    const ref=op===ops.paintImageXObject||op===ops.paintImageXObjectRepeat;
    if(!ref && op!==ops.paintInlineImageXObject)continue;
    const artifact=marks.some(m=>m.artifact);
    const image=ref?await step(new Promise(resolve=>(String(args[0]).startsWith('g_')?page.commonObjs:page.objs).get(args[0],resolve)),'decode a picture'):args[0];
    const transforms=op===ops.paintImageXObjectRepeat?Array.from({length:args[3].length/2},(_,n)=>multiply(matrix,[args[1],0,0,args[2],args[3][n*2],args[3][n*2+1]])):[matrix];
    for(const transform of transforms){
      const placed=multiply(viewport.transform,transform);
      if(artifact){
        const box=rectangle(placed,0,0,1,1);
        if(box.w*box.h>=viewport.width*viewport.height*.25)continue;
        const digest=await step(pictureDigest(image),'read a picture'),key=digest&&image.width+'x'+image.height+'@'+Math.round(box.w)+'x'+Math.round(box.h)+':'+digest;
        if(key&&seen.has(key))continue;
        if(key)seen.add(key);
      }
      pictures.push({image,matrix:placed,id:marks.findLast(m=>m.id)?.id,artifact});
    }
  }
  const groups=[];
  for(const picture of pictures){
    const box=rectangle(picture.matrix,0,0,1,1);
    if(invisible && box.w*box.h>=viewport.width*viewport.height*.8)continue;
    let group={...box,members:[picture],id:picture.id,ids:picture.id?[picture.id]:[],artifact:picture.artifact};
    for(let i=groups.length-1;i>=0;i--){
      const other=groups[i];
      if(group.artifact||other.artifact)continue;
      if(group.id&&group.id===other.id || overlaps({...group,x:group.x-3,y:group.y-3,w:group.w+6,h:group.h+6},other)){
        const b=bounds([group,other]);group={x:b.x,y:b.y,w:b.right-b.x,h:b.bottom-b.y,members:[...other.members,...group.members],id:group.id===other.id?group.id:null,ids:[...new Set([...(other.ids||[]),...(group.ids||[])])]};groups.splice(i,1);
      }
    }
    groups.push(group);
  }
  const area=viewport.width*viewport.height,near=(a,b,d=2)=>overlaps({x:a.x-d,y:a.y-d,w:a.w+2*d,h:a.h+2*d},b)>0||
    a.x-d<=b.x+b.w&&b.x<=a.x+a.w+d&&a.y-d<=b.y+b.h&&b.y<=a.y+a.h+d;
  const pieces=[];
  for(const run of runs.filter(r=>String(r.str||'').trim()).sort((a,b)=>(a.baseline??a.y)-(b.baseline??b.y)||a.x-b.x)){
    const last=pieces.at(-1),h=Math.max(run.h||0,4);
    if(last&&Math.abs((last.baseline??last.y)-(run.baseline??run.y))<h*.5&&run.x-(last.x+last.w)<h*1.5&&run.x>=last.x){
      const b=bounds([last,run]);Object.assign(last,{x:b.x,y:b.y,w:b.right-b.x,h:b.bottom-b.y,text:last.text+' '+String(run.str).trim()});
    } else pieces.push({x:run.x,y:run.y,w:run.w,h:run.h,baseline:run.baseline,text:String(run.str).trim()});
  }
  const words=pieces.filter(p=>p.text.length>30);
  const covers=box=>words.some(r=>overlaps(box,r)>r.w*r.h*.5),union=rows=>{const b=bounds(rows);return {x:b.x,y:b.y,w:b.right-b.x,h:b.bottom-b.y};};
  const drawn=paths.length>8000||groups.length>256?[]:paths.filter(p=>p.w>=2&&p.h>=2&&p.w*p.h<area*.5&&!covers(p));
  const used=new Set();
  for(const group of groups){
    group.picture={x:group.x,y:group.y,w:group.w,h:group.h};
    for(let grew=!group.artifact,pass=0;grew&&pass<64;pass++){
      grew=false;
      for(let i=0;i<drawn.length;i++){
        if(used.has(i)||!near(group,drawn[i]))continue;
        const grown=union([group,drawn[i]]);if(covers(grown)&&!covers(group))continue;
        used.add(i);grew=group.grown=true;Object.assign(group,grown);
      }
      await checkpoint();
    }
  }
  for(let merged=true;merged;){
    merged=false;
    for(let i=0;i<groups.length&&!merged;i++)for(let j=i+1;j<groups.length&&!merged;j++){
      const a=groups[i],b=groups[j];
      if(!(a.grown||b.grown)||a.artifact||b.artifact||!near(a,b))continue;
      if(covers(union([a,b]))&&!covers(a)&&!covers(b))continue;
      const box=bounds([a,b]),picture=bounds([a.picture,b.picture]);
      groups[i]={x:box.x,y:box.y,w:box.right-box.x,h:box.bottom-box.y,members:[...a.members,...b.members],id:a.id===b.id?a.id:null,ids:[...new Set([...(a.ids||[]),...(b.ids||[])])],grown:true,
        picture:{x:picture.x,y:picture.y,w:picture.right-picture.x,h:picture.bottom-picture.y}};
      groups.splice(j,1);merged=true;
    }
  }
  const labels=pieces.filter(p=>p.text.length<=8);
  for(const group of groups)if(group.grown)for(const run of labels)if(near(group,run,Math.max(6,run.h||0))){
    const b=bounds([group,run]);Object.assign(group,{x:b.x,y:b.y,w:b.right-b.x,h:b.bottom-b.y});
  }
  for(const group of groups)group.drawn=!!group.grown&&group.w*group.h>group.picture.w*group.picture.h*1.1;
  const result=[];
  for(const group of groups){
    await checkpoint();
    if(!embedImage)continue;
    const picture=group.members[0],image=picture.image,composite=group.members.length>1||group.drawn,box=composite?group:group.picture;
    const scale=Math.min(2,(limits.pageSide-1)/Math.max(box.w,box.h),Math.sqrt((limits.pagePixels-limits.pageSide*2)/(box.w*box.h)));
    const width=composite?Math.ceil(box.w*scale):image?.width,height=composite?Math.ceil(box.h*scale):image?.height;
    if(!Number.isSafeInteger(width*height)||width<1||height<1||width*height>limits.sourceImagePixels)
      throw failure('A picture in this PDF exceeds the 16 megapixel decoding limit. The import was stopped.','PDF_IMAGE_SIZE');
    const canvas=new OffscreenCanvas(width,height);
    try{
      const context=canvas.getContext('2d');if(!context)throw new Error('PDF import needs a 2D canvas.');
      if(composite){
        const task=page.render({canvas,canvasContext:context,viewport:page.getViewport({scale}),
          transform:[1,0,0,1,-box.x*scale,-box.y*scale],background:'rgba(0,0,0,0)',annotationMode:api.AnnotationMode.DISABLE});
        setRender(task);await step(task.promise,'draw a picture');setRender(null);
      }
      else if(image.bitmap)context.drawImage(image.bitmap,0,0);
      else {
        const rgba=context.createImageData(width,height),data=image.data;
        if(!data)throw new Error('The PDF picture has no decoded pixels.');
        if(image.kind===3)rgba.data.set(data);
        else for(let p=0;p<width*height;p++){
          if(!(p%65536))await checkpoint();
          const at=p*4;
          if(image.kind===2){rgba.data[at]=data[p*3];rgba.data[at+1]=data[p*3+1];rgba.data[at+2]=data[p*3+2];}
          else if(image.kind===1){const row=Math.floor(p/width),col=p%width;rgba.data[at]=rgba.data[at+1]=rgba.data[at+2]=(data[row*Math.ceil(width/8)+(col>>3)]>>(7-col%8)&1)*255;}
          else throw new Error('The PDF picture has an unsupported pixel format.');
          rgba.data[at+3]=255;
        }
        context.putImageData(rgba,0,0);
      }
      const pixels=new Uint32Array(context.getImageData(0,0,width,height).data.buffer);
      let uniform=true;for(let p=1;p<pixels.length&&uniform;p++){uniform=pixels[p]===pixels[0];if(!(p%1048576))await checkpoint();}
      if(uniform&&box.w*box.h>=viewport.width*viewport.height*.5)continue;
      const m=multiply(picture.matrix,[1,0,0,-1,0,1]);
      const turned=composite?0:Math.round(Math.atan2(m[1],m[0])*1800/Math.PI)/10,rotate=turned===-180?180:turned,flipV=!composite&&m[0]*m[3]-m[1]*m[2]<0;
      const jpeg=!composite&&!flipV&&image?.ref&&source?await step(pdfJpeg(source,image.ref,width,height),'read a picture'):null;
      const bytes=jpeg||await step(canvas.convertToBlob({type:'image/png'}),'encode a picture').then(async blob=>new Uint8Array(await blob.arrayBuffer()));
      if(!bytes.length||bytes.length>limits.rasterBytes)throw failure('The PDF picture exceeds its image memory limit.','PDF_RASTER_SIZE');
      const reference=await step(embedImage({bytes,name:'picture-'+(stats.images+1)+(jpeg?'.jpg':'.png'),mime:jpeg?'image/jpeg':'image/png',
        alt:'',displayWidth:box.w,displayHeight:box.h,transform:flipV?{flipV}:null}),'embed a picture');
      if(typeof reference!=='string'||!/^[a-z0-9-]+$/i.test(reference))throw new Error('The PDF picture did not return an image reference.');
      result.push({x:box.x,y:box.y,w:box.w,h:box.h,type:'image',id:group.id,ids:group.ids||[],reference,alt:'',composite,...(rotate?{rotate}:{})});stats.images++;stats.pixels+=width*height;
    }finally{canvas.width=canvas.height=0;}
  }
  return result;
}

export async function readPdf(blob, {mode = 'text', embedImage, checkCurrent = () => {},
  onProgress = () => {}, signal} = {}, plugin) {
  if (!(blob instanceof Blob) || !blob.size || blob.size > PDF_LIMITS.bytes)
    throw failure('Choose a PDF smaller than 25 MiB.', 'PDF_SIZE');
  if (mode !== 'text' && mode !== 'pages') throw new Error('Choose editable text or page images.');
  if (mode === 'pages' && typeof embedImage !== 'function') throw new Error('PDF page import needs image embedding.');
  const encoder = new TextEncoder();
  const html = [], warnings = new Set(), pages = [];
  let yielded = performance.now();
  const checkpoint = async () => {
    check();
    if (performance.now() - yielded > 12) {
      await new Promise(resolve => setTimeout(resolve, 0));
      yielded = performance.now(); check();
    }
  };
  const furniture = new Set();
  const stats = {pages: 0, pagesWithText: 0, images: 0, pixels: 0, reducedPages: 0,
    textItems: 0, inputBytes: blob.size, outputBytes: 0};
  let session = null, loading = null, pdf = null, render = null, textReader = null, page = null, finished = false, destroying = null;
  let abortReject;
  const aborted = new Promise((_, reject) => { abortReject = reject; });
  aborted.catch(() => {});
  const abortError = () => new DOMException('PDF import canceled.', 'AbortError');
  const check = () => { if (signal?.aborted) throw abortError(); checkCurrent(); };
  const destroy = () => {
    if (!destroying && loading) {
      try { destroying = loading.destroy().catch(() => {}); } catch (_) {}
    }
  };
  const cancel = () => {
    abortReject(abortError());
    try { render?.cancel(); } catch (_) {}
    try { textReader?.cancel().catch(() => {}); } catch (_) {}
    destroy();
  };
  signal?.addEventListener('abort', cancel, {once: true});
  if (signal?.aborted) cancel();
  const step = async (work, label) => {
    work = Promise.resolve(work);
    work.catch(() => {});
    check();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(failure('The PDF took too long to ' + label + '.', 'PDF_TIMEOUT')), PDF_LIMITS.operationMs);
    });
    try {
      const result = await Promise.race([work, aborted, timeout, ...(session ? [session.failure] : [])]);
      check(); return result;
    } finally { clearTimeout(timer); }
  };
  const append = value => {
    if (html.length) value = '\n' + value;
    if (value.length > PDF_LIMITS.bytes - stats.outputBytes) throw failure('The imported PDF exceeds 25 MiB.', 'PDF_OUTPUT_SIZE');
    stats.outputBytes += encoder.encode(value).length;
    if (stats.outputBytes > PDF_LIMITS.bytes) throw failure('The imported PDF exceeds 25 MiB.', 'PDF_OUTPUT_SIZE');
    html.push(value);
  };

  const canvases = new Map();
  let canvasPixels = 0;
  class BoundedCanvasFactory {
    create(width, height) {
      const canvas = document.createElement('canvas');
      this.reset({canvas}, width, height);
      const context = canvas.getContext('2d', {willReadFrequently: true});
      if (!context) { this.destroy({canvas}); throw new Error('PDF import needs a 2D canvas.'); }
      return {canvas, context};
    }
    reset(target, width, height) {
      width = Math.ceil(width); height = Math.ceil(height);
      const pixels = width * height;
      if (!Number.isSafeInteger(pixels) || width < 1 || height < 1 ||
          width > 16384 || height > 16384 ||
          canvasPixels - (canvases.get(target.canvas) || 0) + pixels > PDF_LIMITS.temporaryCanvasPixels)
        throw failure('A PDF drawing exceeds the image memory limit.', 'PDF_CANVAS_SIZE');
      canvasPixels += pixels - (canvases.get(target.canvas) || 0);
      canvases.set(target.canvas, pixels);
      target.canvas.width = width; target.canvas.height = height;
    }
    destroy(target) {
      if (!target.canvas) return;
      canvasPixels -= canvases.get(target.canvas) || 0;
      canvases.delete(target.canvas);
      target.canvas.width = target.canvas.height = 0;
      target.canvas = target.context = null;
    }
  }

  try {
    check();
    const starting = plugin.createSession().then(value => {
      try {
        if (finished) throw abortError();
        check(); session = value; return value;
      } catch (error) { value.close(); throw error; }
    });
    session = await step(starting, 'start the reader');
    const data = new Uint8Array(await step(blob.arrayBuffer(), 'read the file'));
    let sourceBytes = mode === 'text' ? data.slice() : null;
    loading = session.api.getDocument({data, worker: session.worker, ...session.options,
      stopAtErrors: true, disableFontFace: true, useSystemFonts: false, enableXfa: false,
      disableAutoFetch: true, disableRange: true, disableStream: true,
      maxImageSize: PDF_LIMITS.sourceImagePixels, canvasMaxAreaInBytes: PDF_LIMITS.temporaryCanvasPixels * 4,
      CanvasFactory: BoundedCanvasFactory, verbosity: 0});
    pdf = await step(loading.promise, 'open');
    const documentInfo = (await step(pdf.getMetadata(), 'read the file')).info || {};
    if (sourceBytes && documentInfo.EncryptFilterName) sourceBytes = null;
    const rapierMade = documentInfo.Producer === 'Rapier' && documentInfo.Creator === 'Rapier';
    stats.pages = pdf.numPages;
    const pageLimit = mode === 'text' ? PDF_LIMITS.textPages : PDF_LIMITS.imagePages;
    if (!Number.isSafeInteger(stats.pages) || stats.pages < 1 || stats.pages > pageLimit)
      throw failure('This import supports up to ' + pageLimit + ' PDF pages.', 'PDF_PAGE_LIMIT');
    for (let index = 1; index <= stats.pages; index++) {
      check(); onProgress({page: index, pages: stats.pages});
      page = await step(pdf.getPage(index), 'read page ' + index);
      if (mode === 'text') {
        const viewport = page.getViewport({scale: 1});
        const runs = [], styles = {}, marks = [], ids = new Map(), markOrders = new Map();
        let characters = 0, order = 0;
        textReader = page.streamTextContent({includeMarkedContent: true}).getReader();
        while (true) {
          const {done, value} = await step(textReader.read(), 'read text on page ' + index);
          if (done) break;
          Object.assign(styles, value.styles);
          for (const item of value.items || []) {
            if (!(order++ % 256)) await checkpoint();
            if (item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps') {
              marks.push(item);
              const id = /_mc(\d+)$/.exec(item.id || ''); if (id) { ids.set(Number(id[1]), item.id); if (!markOrders.has(item.id)) markOrders.set(item.id, order); }
              continue;
            }
            if (item.type === 'endMarkedContent') { marks.pop(); continue; }
            if (typeof item.str !== 'string') continue;
            if (++stats.textItems > PDF_LIMITS.textItems) throw failure('The PDF text layer is too complex to import.', 'PDF_TEXT_LIMIT');
            characters += item.str.length + (item.hasEOL ? 1 : 0);
            if (characters > PDF_LIMITS.pageTextCharacters) throw failure('A PDF page has too much text to import.', 'PDF_TEXT_LIMIT');
            if (marks.some(m => m.tag === 'Artifact')) continue;
            if (!item.str.trim()) {
              if (item.str && runs.at(-1)?.dir==='ltr') runs.at(-1).str += ' ';
              if(item.hasEOL&&runs.length)runs.at(-1).eol=true;
              continue;
            }
            if (!Array.isArray(item.transform) || !item.transform.every(Number.isFinite))
              throw failure('The PDF text has invalid positions.', 'PDF_TEXT_LIMIT');
            const t = multiply(viewport.transform, item.transform), size = Math.hypot(t[2], t[3]) || item.height || 12;
            const vertical = !!styles[item.fontName]?.vertical || item.dir === 'ttb';
            const sideways = !vertical && Math.abs(t[1]) > Math.abs(t[0]);
            const [a, b, c, d] = item.transform, lean = !vertical && !sideways && Math.abs(b) < Math.abs(a) * .05 && d ? Math.abs(c / d) : 0, slanted = lean >= .12 && lean <= .45;
            const box = sideways ? rectangle(t, 0, -.2, Math.abs(item.width) / Math.hypot(t[0], t[1]), .8) : null;
            runs.push({str: item.str.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '\ufffd'), dir: item.dir, order, eol:item.hasEOL, font: item.fontName, size, vertical,
              sideways, slanted, advance: Math.sign(t[1]),
              x: box?.x ?? t[4], y: box?.y ?? (vertical ? t[5] : t[5] - size * .8), baseline: t[5],
              w: box?.w ?? (vertical ? size : Math.abs(item.width)), h: box?.h ?? (vertical ? Math.abs(item.height) : size),
              id: marks.findLast(m => m.id)?.id});
          }
        }
        textReader.releaseLock(); textReader = null;
        const tree = await step(page.getStructTree(), 'read page structure');
        const annotations = await step(page.getAnnotations({intent: 'display'}), 'read links');
        const operators = await step(page.getOperatorList(), 'read pictures');
        const markerFonts = new Set(runs.some(run => run.str.includes('<!--')) ?
          linesFrom(runs).filter(line => willLine(inline(line).text)).flatMap(line => line.runs.map(run => run.font)) : []);
        const isCarrier = rapierMade ? carrierEvidence(page, operators, session.api, markerFonts) : () => false;
        softHyphens(runs, operators, session.api);
        for (const run of runs) {
          let font; try { font = page.commonObjs.get(run.font); } catch (_) {}
          run.mono = /Mono|Courier|Consolas|CMTT|SFTT|NimbusMon/i.test(font?.name || '') || !font?.name && styles[run.font]?.fontFamily === 'monospace';
          run.bold = /Bold|Black|Heavy|Demi|Semibold|CMBX|(?:^|[.+-])(?:B|Bd|Blk)(?:[.+-]|$)|-Medi(?:Ital)?$/i.test(font?.name || '');
          run.italic = run.slanted || /Italic|Oblique|CMTI|(?:^|[.+-])(?:It|Obl)(?:[.+-]|$)|-(?:Regu|Medi)Ital$/i.test(font?.name || '');
          run.carrier = isCarrier(run);
        }
        const pictures = await pagePictures(page, viewport, session.api, operators, ids,
          {embedImage, step, checkpoint, limits: PDF_LIMITS, stats, setRender:value=>{render=value;}, runs, seen: furniture, source: sourceBytes});
        const words=runs.filter(r=>!pictures.some(p=>p.composite&&overlaps(p,r)>r.w*r.h*.8));
        pages.push({runs: linkRuns(words, annotations, viewport, annotations.some(a=>a.subtype==='Link')?glyphStops(operators, session.api, viewport):[]), tree, pictures, markOrders, annotations, ref:page.ref,
          transform:viewport.transform, width: viewport.width, height: viewport.height});
        if (runs.length) stats.pagesWithText++;
      } else {
        const natural = page.getViewport({scale: 1});
        if (![natural.width, natural.height].every(value => Number.isFinite(value) && value > 0))
          throw failure('The PDF page has invalid dimensions.', 'PDF_PAGE_SIZE');
        const scale = Math.min(2, (PDF_LIMITS.pageSide - 1) / natural.width, (PDF_LIMITS.pageSide - 1) / natural.height,
          Math.sqrt((PDF_LIMITS.pagePixels - PDF_LIMITS.pageSide * 2) / (natural.width * natural.height)));
        const viewport = page.getViewport({scale});
        const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
        if (width < 1 || height < 1 || width > PDF_LIMITS.pageSide || height > PDF_LIMITS.pageSide || width * height > PDF_LIMITS.pagePixels)
          throw failure('The PDF page cannot fit the image limit.', 'PDF_PAGE_SIZE');
        if (scale < 2) stats.reducedPages++;
        let carriedWill = false;
        if (!stats.willLost) {
          const items = (await step(page.getTextContent(), 'read text on page ' + index)).items
            .filter(item => typeof item.str === 'string' && willLine(item.str.trim()));
          if (items.length) {
            const operators = await step(page.getOperatorList(), 'read carriers on page ' + index);
            const isCarrier = rapierMade ? carrierEvidence(page, operators, session.api, new Set(items.map(item => item.fontName))) : () => false;
            carriedWill = items.some(item => isCarrier({font: item.fontName, str: item.str}));
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        try {
          const context = canvas.getContext('2d', {alpha: false});
          if (!context) throw new Error('PDF import needs a 2D canvas.');
          render = page.render({canvas, canvasContext: context, viewport, background: '#ffffff',
            annotationMode: session.api.AnnotationMode.ENABLE});
          await step(render.promise, 'draw page ' + index);
          render = null;
          if (carriedWill) {
            stats.willLost = true;
            warnings.add('WILL LOST — this PDF has Will markers, and page images keep no text. Import it as editable text to keep them.');
          }
          const raster = await step(new Promise((resolve, reject) => canvas.toBlob(value =>
            value ? resolve(value) : reject(new Error('The PDF page could not be encoded as an image.')), 'image/png')), 'encode page ' + index);
          if (!raster.size || raster.size > PDF_LIMITS.rasterBytes)
            throw failure('The PDF page image exceeds its memory limit.', 'PDF_RASTER_SIZE');
          canvas.width = canvas.height = 0;
          page.cleanup();
          const bytes = new Uint8Array(await step(raster.arrayBuffer(), 'prepare page ' + index));
          const name = 'page-' + index + '.png';
          const alt = 'Page ' + index + (blob.name ? ' of ' + String(blob.name).replace(/\.pdf$/i, '') : ' of imported PDF');
          const reference = await step(embedImage({bytes, name, mime: 'image/png', alt, displayWidth: width, displayHeight: height}), 'embed page ' + index);
          if (typeof reference !== 'string' || !/^[a-z0-9-]+$/i.test(reference))
            throw new Error('The PDF page did not return an image reference.');
          if (stats.images) append('<hr>');
          append('<p><img data-rapier-asset="' + reference + '" alt="' + escape(alt) + '"></p>');
          stats.images++; stats.pixels += width * height;
        } finally { canvas.width = canvas.height = 0; }
      }
      page.cleanup(); page = null;
    }
    if (mode === 'text') {
      if (!stats.pagesWithText) throw failure('This PDF has no selectable text. Import it as page images.', 'PDF_NO_TEXT');
      const markers = pages.reduce((count, data) => count + linesFrom(data.runs).filter(carried).length, 0);
      const removed = runningMatter(pages);
      for (const data of pages) data.runs = data.runs.filter(r => !removed.has(r));
      footnotes(pages);
      for (const data of pages) data.runs = dropCaps(data.runs);
      const styles = {...documentStyles(pages), words: lexicon(pages)};
      for (const data of pages) {
        await checkpoint();
        let blocks;
        if (data.tree) {
          const tagged = tagBlocks(data.tree, data.runs, data.pictures, data.markOrders, data.width);
          blocks = tagged.blocks;
          const extra = geometricBlocks(tagged.remaining, tagged.pictures, data.width, data.height);
          const cut = columnCut([...blocks, ...extra].flatMap(b => b.lines || []), data.width), rtl = data.runs.reduce((n, r) => n + (r.dir === 'rtl' ? 1 : -1), 0) > 0;
          for (const b of extra) spliceReadingOrder(blocks, b, cut, rtl);
        } else blocks = geometricBlocks(data.runs, data.pictures, data.width, data.height);
        append(renderBlocks(blocks, styles));
      }
      if (html.join('').split('class="rapier-source-token"').length - 1 < markers)
        warnings.add('WILL LOST — a Will marker in this PDF sits inside a table or a note, where the import cannot keep it. Check the protected passages.');
      warnings.add('PDF structure is reconstructed from tags and page positions. Check reading order and tables; vector artwork and page styling may differ.');
      if (stats.pagesWithText < stats.pages)
        warnings.add((stats.pages - stats.pagesWithText) + ' page(s) had no selectable text and were left out.');
    } else {
      warnings.add('Each PDF page is an image; its text is not editable. Some fonts, colors and annotations can differ from the original.');
      if (stats.reducedPages) warnings.add(stats.reducedPages + ' large page(s) were reduced to fit the 4 megapixel page limit.');
    }
    check();
    return {html: html.join(''), warnings: [...warnings], stats};
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (error?.name === 'PasswordException')
      throw failure('Unlock this PDF in its original app, save an unlocked copy, then import that copy.', 'PDF_PASSWORD');
    if (/Image exceeded maximum allowed size/.test(String(error?.message)))
      throw failure('A picture in this PDF exceeds the 16 megapixel decoding limit. The import was stopped.', 'PDF_IMAGE_SIZE');
    throw error;
  } finally {
    finished = true;
    signal?.removeEventListener('abort', cancel);
    try { render?.cancel(); } catch (_) {}
    try { textReader?.cancel().catch(() => {}); } catch (_) {}
    try { page?.cleanup(); } catch (_) {}
    destroy();
    if (destroying) {
      let timer;
      try { await Promise.race([destroying, new Promise(resolve => { timer = setTimeout(resolve, 500); })]); }
      finally { clearTimeout(timer); }
    }
    session?.close();
    try { pdf?.filterFactory?.destroy(); } catch (_) {}
    for (const canvas of canvases.keys()) canvas.width = canvas.height = 0;
    canvases.clear();
  }
}
