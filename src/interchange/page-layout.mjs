// SPDX-License-Identifier: AGPL-3.0-only
export const escapeMarkup = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const median = values => { const a = values.slice().sort((a, b) => a - b); return a[a.length >> 1] || 0; };
export const bounds = rows => rows.reduce((b, r) => ({x: Math.min(b.x,r.x), y: Math.min(b.y,r.y),
  right: Math.max(b.right,r.x+r.w), bottom: Math.max(b.bottom,r.y+r.h)}), {x:Infinity,y:Infinity,right:-Infinity,bottom:-Infinity});
export const willLine = text => text === '<!-- /will -->' ||
  /^<!-- will\/1 [^:\s]+(?:: [^\r\n]+)? -->$/.test(text) && !text.slice(10, -4).includes('--');
export const carried = line => line.runs.every(run => run.carrier) && willLine(inline(line).text);
const sourceToken = text => '<span class="rapier-source-token" data-rapier-source="' + escapeMarkup(encodeURIComponent(text)) +
  '" data-rapier-visible="' + escapeMarkup(encodeURIComponent(text)) + '">' + escapeMarkup(text) + '</span>';
export const plain = lines => lines.map(l=>l.runs.map(r=>r.str).join('')).join(' ').trim();
const listMarker = text => /^(?:(\d{1,9})[.)]\s+|\[[ xX]\](?:\s+|$)|[☐☑](?:\s+|$)|[•◦▪●○‣](?:\s+|$)|[*+\-–]\s+)/.exec(text);
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
function separator(left, right, wrapped = false) {
  if (!left || !right || /\s$/.test(left) || /^\s/.test(right)) return '';
  if (wrapped && /[-\u2010\u00ad]$/.test(left) && /^\p{L}/u.test(right)) return '';
  if (cjk.test(left.at(-1)) && cjk.test(right[0])) return '';
  return ' ';
}
export function linesFrom(runs) {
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
export function inline(line, {code = false, strip = 0, heading = false} = {}) {
  let html='', last=null, text='';
  for (const run of line.runs) {
    let value=run.str;
    if (strip) {const n=Math.min(strip,value.length);value=value.slice(n);strip-=n;}
    if (!value) continue;
    const gap=last && (line.sideways ? line.advance>0 ? run.y-last.y-last.h : last.y-run.y-run.h : line.vertical ? run.y-last.y-last.h : line.rtl ? last.x-run.x-run.w : run.x-last.x-last.w);
    const space=last && (run.piece || gap>run.size*.12) ? separator(text,value) : '';
    let part=escapeMarkup(value.replace(/\u00ad$/u,''));
    if (!code && run.mono) part='<code>'+part+'</code>';
    else if (!code && !heading && /\p{L}/u.test(value)) {
      if (run.italic) part='<em>'+part+'</em>';
      if (run.bold) part='<strong>'+part+'</strong>';
    }
    if (!code && run.link) part='<a href="'+escapeMarkup(run.link)+'">'+part+'</a>';
    if (!code && run.note) part='<sup class="footnote-ref"><a href="#fn'+run.note+'" id="fnref'+run.note+'">['+run.note+']</a></sup>';
    html+=space+part; text+=space+value;last=run;
  }
  return {html:html.trim(),text:text.trim()};
}
export function lexicon(pages) {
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
export function columnCut(free, width) {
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
const blockLane = (box, cut, rtl) => cut===null||box.x<cut-8&&box.x+box.w>cut+8?-1:(box.x+box.w*.5<cut?rtl?1:0:rtl?0:1);
export function orderColumns(blocks, cut, rtl = false) {
  if(cut===null)return blocks;
  const col=b=>blockLane(blockFrame(b),cut,rtl), out=[];let run=[];
  const flush=()=>{if(run.length){out.push(...run.sort((a,b)=>col(a)-col(b)));run=[];}};
  for(const b of blocks)if(col(b)<0){flush();out.push(b);}else run.push(b);
  flush();return out;
}
export function spliceReadingOrder(blocks, item, cut, rtl = false) {
  const frame=blockFrame(item), lane=box=>blockLane(box,cut,rtl);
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
export function drawnBullets(runs, marks) {
  const written=runs.filter(r=>r.str.trim()&&!r.sideways&&r.dir!=='rtl'),found=[];
  for(const m of marks){
    if(m.w<m.h*.7||m.h<m.w*.7)continue;
    const middle=m.y+m.h/2,row=written.filter(r=>r.h>0&&middle>r.baseline-r.h*.75&&middle<r.baseline),first=row.filter(r=>r.x>=m.x+m.w).sort((a,b)=>a.x-b.x)[0];
    if(!first||m.h>first.h*.6||m.h<first.h*.12)continue;
    const gap=first.x-m.x-m.w;
    if(gap<first.h*.15||gap>first.h*2.5||row.some(r=>r.x<m.x+m.w&&r.x+r.w>m.x-first.h*3)||listMarker(first.str+' '))continue;
    if(!found.some(f=>f.first===first))found.push({m,first});
  }
  const sure=new Map(found.filter(f=>found.some(o=>o!==f&&Math.abs(o.m.x+o.m.w/2-f.m.x-f.m.w/2)<f.first.h*.2)).map(f=>[f.first,f.m]));
  return sure.size?runs.flatMap(r=>sure.has(r)?[{...r,str:'• ',x:sure.get(r).x,w:sure.get(r).w,bold:false,italic:false,mono:false,link:undefined},r]:[r]):runs;
}
const priceText = text => amountText(text) && /[\d?][.,]\d{2,3}\)?$/.test(text);
const amountText = text => /^[-−+(]?(?:[$€£¥]|(?:Rp|RM|Rs|[Kk]r|CHF|EUR|USD|GBP)\.?|\p{L}{1,3}\.?(?=\s?\d[\d?.,]*[.,]\d{2,3}$))?\s?\d[\d?,. ]*%?\)?(?: ?(?:%|[\p{Ll}µ]{1,3}))?$/u.test(text);
const amountsUnder = (top, cells) => { const said = cells.map(plain).filter(Boolean); return said.filter(amountText).length >= said.length * (priceText(plain(top)) ? 2 / 3 : 1); };
const PRICE_END=/(?:^|[\s:.@-]|(?<=\p{L}))((?:(?:\p{L}{1,3}\.?)?\s?)?[-−]?(?:\d{1,3}(?: \d{3})+(?=,\d{2}$)|\d)[\d?.,;]*)$/u;
function billRows(runs){
  const size=median(runs.map(r=>r.size)),ends=runs.map(run=>{const said=PRICE_END.exec(run.str.trim())?.[1];return said&&{run,said:said.trim(),right:run.x+run.w,whole:said.trim().length===run.str.trim().length,sure:/[\d?][.,]\d{2,3}$/.test(said)||/^\d{4,7}$/.test(said)};}).filter(Boolean);
  let column=[];
  for(const a of ends.filter(e=>e.sure)){const mine=ends.filter(b=>Math.abs(b.right-a.right)<size*1.3);if(mine.filter(e=>e.sure).length>column.filter(e=>e.sure).length)column=mine;}
  column=column.filter(e=>e.sure||e.whole).sort((a,b)=>a.run.baseline-b.run.baseline);
  if(column.filter(e=>e.sure).length<3)return null;
  const prices=column.filter((e,n)=>!n||e.run.baseline-column[n-1].run.baseline>size*.5),steps=prices.slice(1).map((e,n)=>e.run.baseline-prices[n].run.baseline),pitch=Math.min(size*2.2,median(steps.filter(step=>step<size*3))||size*1.6);
  const edge=median(prices.filter(e=>e.whole).map(e=>e.run.x))||Infinity,own=new Set(prices.map(e=>e.run)),top=prices[0].run.baseline-pitch*2.3,end=prices.at(-1).run.baseline+pitch*.6;
  const words=runs.filter(r=>!own.has(r)&&r.baseline>top&&r.baseline<end&&r.x<edge&&r.x+r.w<edge+size*2),lines=[];
  for(const run of words.sort((a,b)=>a.baseline-b.baseline)){const line=lines.findLast(l=>Math.abs(l.at-run.baseline)<Math.min(size,run.size)*.5&&!l.runs.some(r=>r.x<run.x+run.w-size*.4&&r.x+r.w>run.x+size*.4));if(line){line.runs.push(run);line.at=median(line.runs.map(r=>r.baseline));}else lines.push({at:run.baseline,runs:[run]});}
  for(const e of prices)if(!e.whole)lines.push({at:e.run.baseline,runs:[],price:e});
  lines.sort((a,b)=>a.at-b.at);
  const open=prices.filter(e=>e.whole),off=shift=>open.reduce((sum,e)=>sum+Math.min(pitch*.5,...lines.map(l=>Math.abs(l.at-e.run.baseline-shift))),0);
  let shift=0,least=off(0);for(let k=-9;k<=9;k++){const now=off(k*pitch*.1)+Math.abs(k)*pitch*.004*open.length;if(now<least){least=now;shift=k*pitch*.1;}}
  for(const e of open){
    const near=lines.filter(l=>!l.price&&Math.abs(l.at-e.run.baseline-shift)<pitch*.55).sort((a,b)=>Math.abs(a.at-e.run.baseline-shift)-Math.abs(b.at-e.run.baseline-shift))[0];
    if(near)near.price=e;else lines.push({at:e.run.baseline+shift,runs:[],price:e});
  }
  lines.sort((a,b)=>a.at-b.at);
  const say=l=>l.runs.sort((a,b)=>a.x-b.x).map(r=>r.str.trim()).concat(l.price&&!l.price.whole?[l.price.run.str.trim().slice(0,-l.price.said.length).trim()]:[]).filter(Boolean).join(' '),named=text=>/\p{L}{3}/u.test(text.replace(/\b(?:pcs|qty|Rp)\b/gi,'')),rows=[];
  lines.forEach((l,n)=>{
    const text=say(l),price=l.price?.said||'',last=rows.at(-1),close=last&&l.at-last.at<pitch*1.75,mine=[...l.runs,...(l.price?[l.price.run]:[])],next=lines[n+1];
    if(!mine.length)return;
    if(price&&!named(text)&&last&&!last.price&&named(last.text)&&close){Object.assign(last,{text:(last.text+' '+text).trim(),price,at:l.at});last.runs.push(...mine);}
    else if(!price&&last?.price&&l.at-last.at<size*2.1&&!last.grown&&named(text)&&!/\d|:$/.test(text)&&!(next?.price&&!named(say(next))&&next.at-l.at<pitch*1.75)){Object.assign(last,{text:last.text.replace(/(?=(?: x?\d{1,3}x?)?$)/,' '+text),at:l.at,grown:true});last.runs.push(...mine);}
    else rows.push({text,price,at:l.at,runs:mine});
  });
  while(rows.length&&!rows[0].price)rows.shift();
  while(rows.length&&!rows.at(-1).price)rows.pop();
  const paid=rows.filter(r=>r.price);if(paid.length<3||paid.filter(r=>named(r.text)).length<paid.length*.6)return null;
  return {rows,runs:new Set(rows.flatMap(r=>r.runs)),y:Math.min(...prices.map(e=>e.run.y))};
}
export function tableGoesOn(table,runs){
  if(!table||table.data)return runs;
  const size=median(table.cells.flat().flatMap(cell=>cell.lines.flatMap(l=>l.runs.map(r=>r.size)))),own=table.cells[0].map((_,c)=>table.cells.map(row=>row[c]).filter(cell=>cell?.lines.length).map(cell=>bounds(cell.lines.flatMap(l=>l.runs)))),columns=own.map(all=>all.length?{x:Math.min(...all.map(b=>b.x)),right:Math.max(...all.map(b=>b.right))}:null);
  if(columns.length<3||columns.some(c=>!c))return runs;
  const bands=[];for(const run of runs.filter(r=>r.str.trim()&&!r.vertical&&!r.sideways).sort((a,b)=>a.baseline-b.baseline||a.x-b.x)){const band=bands.at(-1);if(band&&run.baseline-band.at<size*.42)band.runs.push(run);else bands.push({at:run.baseline,runs:[run]});}
  const place=run=>{let most=0,at=-1,over=0;columns.forEach((c,n)=>{const both=Math.min(c.right,run.x+run.w)-Math.max(c.x,run.x);if(both>most){most=both;at=n;}if(both>size)over++;});return over>1&&most<run.w*.9?-1:at;};
  const words=run=>{const each=run.w/Math.max(1,run.str.length);return [...run.str.matchAll(/\S+/g)].map(word=>({...run,str:word[0],x:run.x+word.index*each,w:word[0].length*each}));};
  const GROUPS=/^(?:[-−–+]\s?)?(?:[$€£¥]\s?)?\d{1,3}(?: \d{3})*(?:[.,]\d\d(?:\s?[-−–])?)?$/u;
  const read=band=>{
    const units=[],cells=columns.map(()=>[]);
    for(const run of band.runs.toSorted((a,b)=>a.x-b.x)){const last=units.at(-1),str=run.str.trim(),both=last&&last.str+' '+str;if(last&&run.x-last.x-last.w<size*.9&&(GROUPS.test(both)||MONEY.test(both)))Object.assign(last,{str:both,w:run.x+run.w-last.x,runs:[...last.runs,run]});else units.push({x:run.x,w:run.w,str,runs:[run]});}
    for(const unit of units)for(const part of place(unit)<0?unit.runs.flatMap(words):[unit]){const at=place(part);if(at<0)return null;cells[at].push(...(part.runs||[part]));}
    return cells;
  },say=cells=>cells.map(cell=>cell.sort((a,b)=>a.x-b.x).map(r=>r.str.trim()).join(' ').replace(/\s+/g,' ').trim());
  const names=table.cells[0].map(cell=>plain(cell.lines).replace(/\s+/g,' ').trim()),from=bands.slice(0,2).findIndex(band=>{const cells=read(band);return cells&&say(cells).join('|')===names.join('|');});
  const stands=band=>{const cells=read(band);const filled=cells?.filter(cell=>cell.length).length;return cells&&(filled>=Math.max(3,columns.length-1)||filled>2&&DAY.test(say(cells)[0]))&&cells.some(cell=>cell.some(run=>/\d/.test(run.str)&&figure(run.str)))&&cells.every((cell,n)=>cell.length!==1||cell.every(run=>{const c=columns[n],end=run.x+run.w*run.str.trimEnd().length/run.str.length;return !figure(run.str)||Math.min(Math.abs(c.right-end),Math.abs(c.right-run.x-run.w))<size*.7||Math.abs(c.x-run.x)<size*.4;}));};
  if(from<0&&!(bands.length&&stands(bands[0])))return runs;
  if(from>=0&&table.cells[0].some((cell,c)=>cell.lines.length&&Math.abs(bounds(read(bands[from])[c]).x-bounds(cell.lines.flatMap(l=>l.runs)).x)>size))return runs;
  const used=new Set(bands[from]?.runs),rows=[];
  const amounts=table.cells[0].map((_,c)=>{const said=table.cells.slice(1).map(row=>plain(row[c].lines).trim()).filter(Boolean);return said.length>1&&said.every(text=>MONEY.test(text));});
  for(let i=from+1;i<bands.length;i++){
    const cells=read(bands[i]);if(!cells||i&&bands[i].at-bands[i-1].at>size*4)break;
    if(cells.some((cell,c)=>amounts[c]&&cell.length&&!cell.some(run=>/^[\s\d.,'’+−–$€£¥()*%-]*$/.test(run.str))))break;
    const filled=cells.filter(cell=>cell.length).length;
    if(filled<2){if(!rows.length||bands[i].at-bands[i-1].at>size*1.6)break;rows.at(-1)[cells.findIndex(cell=>cell.length)].push(...cells.find(cell=>cell.length));}
    else rows.push(cells);
    for(const run of bands[i].runs)used.add(run);
  }
  if(!rows.length)return runs;
  table.cells.push(...rows.map(row=>row.map(cell=>({lines:cell.length?linesFrom(cell):[]}))));
  return runs.filter(run=>!used.has(run));
}
const MONEY=/^(?:[-−–+(]\s?)?(?:[$€£¥]\s?)?(?:\d{1,3}(?:([.,'’\u00a0\u202f ])\d{3})(?:\1\d{3})*|\d+)[.,]\d\d(?:\s?(?:[-−–)]|CR|DR|[SH]))?$/u;
const DAY=/^(?:\d{1,2}[./-]\s?\d{1,2}(?![\d.,]*\d{3})|\d{1,2}\.?\s\p{L}{3}|\p{L}{3,9}\.?\s\d{1,2}\b|\d{4}[./-]\d)/u;
function statementRows(runs){
  const size=median(runs.map(r=>r.size)),money=p=>MONEY.test(p.str),bands=[];
  for(const run of runs.filter(r=>r.str.trim()&&!r.vertical&&r.dir!=='rtl').sort((a,b)=>a.baseline-b.baseline||a.x-b.x)){
    const each=run.w/Math.max(1,run.str.trimEnd().length),band=bands.at(-1),mine=[...run.str.matchAll(/\S+(?:\s\S+)*/g)].map(w=>({run,runs:[run],str:w[0],x:run.x+w.index*each,right:run.x+(w.index+w[0].length)*each}));
    if(band&&run.baseline-band.at<size*.42)band.pieces.push(...mine);else bands.push({at:run.baseline,pieces:mine});
  }
  for(const band of bands)band.pieces=band.pieces.sort((a,b)=>a.x-b.x).reduce((all,p)=>{
    const last=all.at(-1),gap=last&&p.x-last.right,both=last&&last.str+(gap>size*.12?' ':'')+p.str;
    if(last&&gap<size*.8&&(!money(last)||MONEY.test(both)))all[all.length-1]={...last,str:both,right:p.right,runs:[...last.runs,...p.runs]};else all.push(p);return all;
  },[]);
  for(let i=0;i<bands.length;i++){
    if(!bands[i].pieces.some(money))continue;
    const found=statementAt(bands,i,size,money);if(found?.cells)return found;if(found)i=found.end;
  }
  return null;
}
function statementAt(bands,from,size,money){
  let end=from;const rows=[];
  const left=()=>Math.min(...rows.flatMap(row=>row.amounts.map(p=>p.x)));
  for(let i=from;i<bands.length;i++){
    const band=bands[i],step=i>from?band.at-bands[i-1].at:0,amounts=band.pieces.filter(money),names=band.pieces.filter(p=>!money(p));
    if(step>size*4||amounts.length&&names.some(p=>p.right>amounts[0].x))break;
    if(amounts.length)rows.push({at:band.at,amounts,names});
    else if(step<size*2.2&&names.every(p=>p.right<left()&&Math.abs(p.run.size-rows.at(-1).names[0]?.run.size)<size*.05&&rows.at(-1).names.some(q=>Math.abs(q.x-p.x)<size*.3)))rows.at(-1).names.push(...names);
    else break;
    end=i;
  }
  const [columns,edge]=[p=>p.right,p=>p.x].map(edge=>{
    const columns=[];
    for(const p of rows.flatMap(row=>row.amounts).sort((a,b)=>edge(a)-edge(b))){const last=columns.at(-1);if(last&&edge(p)-last.to<size*.9){last.to=edge(p);last.end=Math.max(last.end,p.right);last.x=Math.min(last.x,p.x);last.count++;}else columns.push({from:edge(p),to:edge(p),end:p.right,x:p.x,count:1});}
    return [columns,edge];
  }).reduce((a,b)=>b[0].length<a[0].length?b:a);
  const none={end},at=p=>columns.findIndex(c=>edge(p)>c.from-size*.1&&edge(p)<c.to+size*.1),off=(p,c)=>Math.max(c.from-edge(p),edge(p)-c.to,0);
  const over=bands[from-1],head=over&&rows.length&&rows[0].at-over.at<size*3.2&&over.pieces.length>2&&!over.pieces.some(p=>/\d[.,]\d/.test(p.str))?over.pieces:null;
  const first=left();
  if(head)for(const p of head)if(p.x>first-size*8&&!columns.some(c=>off(p,c)<size*1.2||Math.min(p.right,c.end)>Math.max(p.x,c.x))&&p.x>Math.max(...rows.flatMap(row=>row.names.map(q=>q.right)),-Infinity))columns.push({from:edge(p),to:edge(p),end:p.right,x:p.x,count:0});
  columns.sort((a,b)=>a.from-b.from);
  if(rows.length<(head?2:4)||columns.length<2||columns.length>4||columns.filter(c=>c.count>1).length<(head?1:2))return none;
  if(rows.filter(row=>DAY.test(row.names[0]?.str)).length<rows.length*.25||rows.some(row=>new Set(row.amounts.map(at)).size<row.amounts.length)||rows.filter(row=>row.names.length).length<rows.length*.8)return none;
  const among=p=>columns.findIndex(c=>Math.min(p.right,c.end)-Math.max(p.x,c.x)>(p.right-p.x)*.5);
  const names=[];for(const p of [...rows.flatMap(row=>row.names.filter(p=>among(p)<0)),...(head||[]).filter(p=>p.right<=first)].sort((a,b)=>a.x-b.x)){const last=names.at(-1);if(last&&p.x<last.right+size*.4)last.right=Math.max(last.right,p.right);else names.push({x:p.x,right:p.right});}
  if(!names.length||names.length>5||median(rows.map(row=>row.names[0]?.str.length||0))>40)return none;
  const all=names.length+columns.length,place=p=>{const n=names.findIndex(c=>p.x<c.right&&p.right>c.x);return n<0?0:n;},cells=rows.map(row=>{const cells=Array.from({length:all},()=>[]);for(const p of row.names)cells[among(p)<0?place(p):names.length+among(p)].push(p);for(const p of row.amounts)cells[names.length+at(p)].push(p);return cells;});
  if(head){
    const top=Array.from({length:all},()=>[]);
    for(const p of head){const c=columns.reduce((b,c,n)=>{const d=c=>Math.min(off(p,c),Math.abs(p.x-c.x));return b<0||d(c)<d(columns[b])?n:b;},-1);top[p.right>first&&p.x>names.at(-1).right-size?names.length+c:place(p)].push(p);}
    cells.unshift(top);
  }
  const used=new Set(cells.flat(2).flatMap(p=>p.runs));
  return {cells:cells.map(row=>row.map(cell=>cell.map(p=>({...p.run,str:p.str,x:p.x,w:p.right-p.x,mono:false})))),data:!head,runs:used};
}
const FIGURE=/^(?:[-−–+(]\s*)?(?:[$€£¥]\s*)?(?:\d{1,3}(?:[,.'’\u00a0\u202f]\d{3})+|\d{1,3}(?: \d{3})+(?=,\d\d\s?\)?$)|\d+)?(?:[.,]\d+)?\s?%?\)?[*†‡]?$|^(?:n\.?a\.?|\.{2,}|…|[-−–—]{1,2}|\*+)$/iu;
const figure=text=>{const t=text.trim();return !!t&&(FIGURE.test(t)||MONEY.test(t))&&/[\p{L}\p{N}.…*−–—-]/u.test(t);};
function numberTable(runs){
  const size=median(runs.map(r=>r.size)),pieces=[];
  for(const run of runs){
    const words=[...run.str.matchAll(/(?:[-−–+$]\s+)?(?:[-−]?\d{1,3}(?:(?:[\u00a0\u202f]\d{3})+(?:,\d+)?|(?: \d{3})+,\d\d)(?!\d)|\S+)/g)];
    if(run.vertical||run.dir==='rtl'||words.length<2||!words.every(w=>figure(w[0]))||/^\s*[-−–+$(]*\s*[\d.,]+\s*[%)]*\s*$/.test(run.str)){const each=run.w/Math.max(1,run.str.length);pieces.push({run,str:run.str,x:run.x+(run.str.length-run.str.trimStart().length)*each,right:run.x+run.str.trimEnd().length*each,at:run.baseline});continue;}
    const each=run.w/run.str.length;for(const w of words)pieces.push({run,str:w[0],x:run.x+w.index*each,right:run.x+(w.index+w[0].length)*each,at:run.baseline});
  }
  const bands=[];
  for(const p of pieces.filter(p=>p.str.trim()&&!p.run.vertical).sort((a,b)=>a.at-b.at||a.x-b.x)){const band=bands.at(-1);if(band&&p.at-band.at<size*.42)band.pieces.push(p);else bands.push({at:p.at,pieces:[p]});}
  const digits=pieces.filter(p=>/\d/.test(p.str)&&figure(p.str)),signs=pieces.filter(p=>/^\s*[-−–+$]\s*$/.test(p.str)),over=(list,sign)=>list.filter(p=>p.x<sign.right&&p.right>sign.x).length,alone=sign=>over(digits,sign)>over(signs,sign);
  for(const band of bands){
    band.pieces.sort((a,b)=>a.x-b.x);
    for(let i=band.pieces.length-1;i-->0;){const [a,b]=[band.pieces[i],band.pieces[i+1]];if(/^\s*[-−–+$]\s*$/.test(a.str)&&/^\s*[\d.]/.test(b.str)&&b.x-a.right<size*6&&(b.x-a.right<size*.8||!alone(a)))band.pieces.splice(i,2,{...b,str:a.str.trim()+' '+b.str.trim(),x:a.x,held:[a.run]});}
    const goesOn=(last,p)=>p.x-last.right<size*.45&&/^\s*[-−]?\d{1,3}(?:\s\d{3})*\s*$/.test(last.str)&&/^\s*\d{3}(?:,\d\d)?\s*$/.test(p.str);
    band.pieces=band.pieces.reduce((all,p)=>{const last=all.at(-1);if(last&&(goesOn(last,p)||p.x-last.right<size*.2||p.x-last.right<size*.6&&!(figure(p.str)&&figure(last.str))))all[all.length-1]={...last,str:last.str+(p.x-last.right>size*.12&&p.run.size>size*.8&&!/\s$/.test(last.str)?' ':'')+p.str,right:Math.max(last.right,p.right),held:[...(last.held||[]),...(p.held||[]),p.run]};else all.push(p);return all;},[]);
    band.numbers=band.pieces.filter(p=>figure(p.str));
  }
  const body=band=>{const said=band.numbers.filter(p=>/\d|^\s*n\.?a/i.test(p.str));return said.length>1&&!said.every(p=>/^(?:19|20)\d\d$/.test(p.str.trim()))&&!band.pieces.some(p=>p.x>said[1].x&&!figure(p.str));};
  const groups=[];
  for(let i=0;i<bands.length;i++){
    if(!body(bands[i]))continue;
    let end=i,count=1;const second=bands[i].numbers[1].x;
    for(let j=i+1;j<bands.length&&bands[j].at-bands[j-1].at<size*3.2&&j-end<4;j++)if(body(bands[j])){end=j;count++;}else if(bands[j].pieces.some(p=>p.right>second&&!figure(p.str)))break;
    if(count>3)groups.push({from:i,end});
    i=end;
  }
  for(const group of groups){const table=numberRows(bands,group,body,size);if(table)return table;}
  return null;
}
function numberRows(bands,best,body,size){
  const rows=bands.slice(best.from,best.end+1),full=rows.filter(body),columns=[];
  for(const p of full.flatMap(band=>band.numbers).sort((a,b)=>a.x-b.x)){const last=columns.at(-1);if(last&&p.x<last.right-size*.05)last.right=Math.max(last.right,p.right);else columns.push({x:p.x,right:p.right});}
  const alike=Object.values(Object.groupBy(full,band=>band.numbers.length)),fullest=alike.reduce((best,some)=>some.length*some[0].numbers.length>best.length*best[0].numbers.length?some:best);
  const agree=fullest.every(band=>band.numbers.every((p,n)=>{const q=fullest[0].numbers[n];return Math.min(Math.abs(p.right-q.right),Math.abs(p.x-q.x),Math.abs(p.x+p.right-q.x-q.right)/2)<size*.6;}));
  const often=agree&&fullest.length>=Math.max(3,full.length*.25)?fullest[0].numbers.map((_,n)=>({x:median(fullest.map(band=>band.numbers[n].x)),right:median(fullest.map(band=>band.numbers[n].right))})):
    columns.filter(c=>full.filter(band=>band.numbers.some(p=>p.x<c.right&&p.right>c.x)).length>=Math.max(2,full.length*.25));
  const lead=band=>band.numbers.find(p=>p.x<often[0].right&&p.right>often[0].x);
  if(often.length>2&&full.filter(band=>{const n=lead(band);return n&&/^\d{1,3}$/.test(n.str.trim())&&band.pieces.some(p=>p.x>n.right&&p.x<often[1].x&&/\p{L}{2}/u.test(p.str));}).length>full.length*.6)often.shift();
  if(often.length<2||often.some(c=>c.right-c.x>size*14))return null;
  const left=often[0].x,right=often.at(-1).right,inside=(p,c)=>Math.min(p.right,c.right)-Math.max(p.x,c.x)>0;
  let names=0,apart=0,after=0;
  for(const band of full){const mine=band.pieces.filter(p=>!often.some(c=>inside(p,c))),before=mine.filter(p=>p.right<=left+size*.3);if(before.length)names++;if(before.some((p,n)=>n&&p.x-before[n-1].right>size*3.5&&!/^\d{1,3}$/.test(before[n-1].str.trim())))apart++;if(mine.some(p=>p.x>=right&&/\p{L}{3}/u.test(p.str)))after++;if(before.reduce((n,p)=>n+p.str.length,0)>90)apart++;}
  if(apart>full.length*.3||after>full.length*.3)return null;
  const long=rows.map(band=>band.pieces.filter(p=>p.right<=left+size*.3).at(-1)).filter(p=>p&&p.right-p.x>size*16&&!/(?:\.\s?){4}\s*$/.test(p.str)),edge=median(long.map(p=>p.right));
  const flush=long.filter(p=>Math.abs(p.right-edge)<size*.3).length;
  if(flush>2&&flush>long.length*.6&&long.length>rows.length*.3)return null;
  if(rows.filter(band=>band.numbers.length<3&&/(?:\.\s?){5}/.test(band.pieces.map(p=>p.str).join(' '))||band.pieces.some(p=>p.x>=(names?left:often[1].x)-size*.3&&!figure(p.str))).length>rows.length*.05)return null;
  const all=[...(names?[{x:-Infinity,right:left}]:[]),...often],away=(p,c)=>Math.min(Math.abs(p.right-c.right),Math.abs(p.x-c.x),Math.abs(p.x+p.right-c.x-c.right)/2),place=p=>{if(names&&!figure(p.str)&&(p.x<left-size*3||p.right<=left+size*.5))return 0;if(figure(p.str)&&p.right>left-size*.3)return all.reduce((b,c,n)=>n>b&&away(p,c)<away(p,all[b])?n:b,names?1:0);const at=all.findIndex((c,n)=>(n||!names)&&inside(p,c));if(at>=0)return at;return p.right<=left+size?0:all.reduce((b,c,n)=>{const d=q=>Math.abs((Math.max(all[q].x,0)+all[q].right)/2-(p.x+p.right)/2);return (n||!names)&&d(n)<d(b)?n:b;},names?1:0);};
  const line=band=>{const cells=all.map(()=>[]);for(const p of band.pieces)cells[place(p)].push(p);return cells;};
  const used=new Set(),head=[],words=[];
  for(let i=best.from-1;i>=0;i--){
    const band=bands[i],step=bands[i+1].at-band.at;if(step>size*3||band.pieces.some(p=>p.str.length>60||p.right-p.x>(right-Math.min(...rows.flatMap(b=>b.pieces.map(p=>p.x))))*.6)||head.length>4)break;
    if(band.pieces.length<2&&band.pieces[0].right<=left){if(head.length||words.length)break;words.push(band);continue;}
    head.unshift(band);
  }
  if(head.length)rows.unshift(...words);
  for(const band of rows)for(const p of band.pieces)for(const run of [p.run,...(p.held||[])])used.add(run);
  const cells=[];
  rows.forEach((band,n)=>{
    const above=rows[n-1],below=rows[n+1],lone=names&&above&&below&&!body(band)&&band.pieces.every(p=>p.right<=left+size*.5);
    if(lone&&band.at-above.at<(below.at-band.at)*.85&&cells.length)cells.at(-1)[0].push(...line(band)[0]);else cells.push(line(band));
  });
  if(cells.filter(row=>row.some((cell,n)=>(n||!names)&&cell.filter(p=>figure(p.str)).length>1)).length>rows.length*.05)return null;
  if(head.length){const top=all.map(()=>[]);for(const band of head){line(band).forEach((cell,n)=>top[n].push(...cell));band.pieces.forEach(p=>{used.add(p.run);p.held?.forEach(run=>used.add(run));});}if(top.filter(cell=>cell.length).length*2>=all.length)cells.unshift(top);else{for(const band of head)for(const p of band.pieces){used.delete(p.run);p.held?.forEach(run=>used.delete(run));}head.length=0;if(words.length){cells.shift();for(const p of words[0].pieces)for(const run of [p.run,...(p.held||[])])used.delete(run);}}}
  return {cells:cells.map(row=>row.map(cell=>cell.map(p=>({...p.run,str:p.str.replace(/\s+/g,' ').trim(),x:p.x,w:p.right-p.x,mono:false})))),data:!head.length,runs:used};
}
const tableOf=(cells,data,frame=bounds(cells.flat(2)))=>({type:'table',data,cells:cells.map(row=>row.map(runs=>({lines:runs.length?linesFrom(runs.map(r=>({...r,bold:false}))):[]}))),
  lines:[{runs:cells.flat(2),x:frame.x,y:frame.y,w:frame.right-frame.x,h:frame.bottom-frame.y,size:median(cells.flat(2).map(r=>r.size))}],y:frame.y,h:0});
function amountRows(runs){
  const size=median(runs.map(r=>r.size)),amounts=runs.filter(r=>/\d/.test(r.str)&&amountText(r.str.trim())&&!/^\d{1,2}\.?$/.test(r.str.trim()));
  let column=[];const beside=[];
  for(const a of amounts){const mine=amounts.filter(b=>Math.abs(b.x+b.w-a.x-a.w)<size*1.2).sort((a,b)=>a.baseline-b.baseline);if(mine.length>2&&!beside.some(c=>c.includes(a))){beside.push(mine);if(mine.length>column.length)column=mine;}}
  if(beside.length<2)return null;
  const steps=column.slice(1).map((e,n)=>e.baseline-column[n].baseline),pitch=median(steps);
  let from=0,best=[0,0];steps.concat(Infinity).forEach((step,n)=>{if(step>pitch*1.7||step<size*.8){if(n+1-from>best[1]-best[0])best=[from,n+1];from=n+1;}});
  const rows=column.slice(...best);if(rows.length<3)return null;
  const top=rows[0].baseline-size*.6,end=rows.at(-1).baseline+Math.min(pitch-size*.6,size*4),inside=runs.filter(r=>r.baseline>top&&r.baseline<end);
  if(beside.filter(c=>c.filter(a=>rows.some(e=>Math.abs(e.baseline-a.baseline)<size*.5)).length>rows.length*.6).length<2)return null;
  const columns=[];for(const run of inside.toSorted((a,b)=>a.x-b.x)){const last=columns.at(-1);if(last&&run.x<last.right+size*.25)last.right=Math.max(last.right,run.x+run.w);else columns.push({x:run.x,right:run.x+run.w});}
  if(columns.length<3)return null;
  const place=run=>{let most=0,at=0,over=0;columns.forEach((c,n)=>{const both=Math.min(c.right,run.x+run.w)-Math.max(c.x,run.x);if(both>0)over++;if(both>most){most=both;at=n;}});if(!over)at=columns.reduce((b,c,n)=>Math.abs(c.x+c.right-2*run.x-run.w)<Math.abs(columns[b].x+columns[b].right-2*run.x-run.w)?n:b,0);return [at,over];};
  const head=[];let edge=rows[0].baseline;
  for(const run of runs.filter(r=>r.baseline<=top).sort((a,b)=>b.baseline-a.baseline)){if(edge-run.baseline>size*(head.length?1.7:3.4)||place(run)[1]>1||amounts.includes(run))break;head.push(run);edge=Math.min(edge,run.baseline);}
  const named=new Set(head.map(run=>place(run)[0])).size*2>=columns.length,cells=Array.from({length:rows.length+named},()=>columns.map(()=>[]));
  for(const run of inside)cells[rows.findLastIndex(e=>e.baseline<=run.baseline+size*.6)+named][place(run)[0]].push(run);
  if(cells.some(row=>row.some(cell=>cell.filter(run=>amounts.includes(run)).length>1)))return null;
  if(named)for(const run of head)cells[0][place(run)[0]].push(run);
  return {cells,data:!named,runs:new Set([...inside,...(named?head:[])])};
}
export function geometricBlocks(runs, pictures, width, height) {
  const parts=Math.max(0,...[...runs,...pictures].map(r=>r.part||0));
  if(parts)return Array.from({length:parts+1},(_,n)=>geometricBlocks(...[runs,pictures].map(all=>all.filter(r=>(r.part||0)===n).map(r=>({...r,part:0}))),width,height)).flat();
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
        if(gap>Math.max(row.size*limit,6,prior?.mono&&run.mono?row.size:0) && !/^(?:\d{1,9}[.)]|\[[ xX]\]|[☐☑•◦▪●○‣*+\-–])$/.test(plain([{runs:segment}])))flush();
        segment.push(run);
      }
      flush();
    }
    return lines.sort((a,b)=>a.y-b.y||a.x-b.x);
  };
  const blocks=[],tables=[],taken=new Set();
  for(let found;runs.some(r=>r.piece)&&(found=amountRows(runs));runs=runs.filter(r=>!found.runs.has(r)))tables.push(tableOf(found.cells,found.data));
  let lines=segmentRows(runs,.55);
  for(let i=0;i<lines.length;i++){
    if(taken.has(lines[i])||lines[i].vertical)continue;
    const first=lines.filter(l=>!taken.has(l)&&Math.abs(l.y-lines[i].y)<l.size*.4);
    if(first.length<2 || first.length>12 || first.some(l=>listMarker(inline(l).text)))continue;
    first.sort((a,b)=>a.x-b.x);
    if(first.some((l,c)=>c&&l.x-(first[c-1].x+first[c-1].w)<Math.max(l.size*.55,6)))continue;
    const grid=[first.map(l=>[l])],held=new Set(first);let y=first[0].y,lastY=y;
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
      if(held.has(candidate) || candidate.y<=lastY+first[0].size*.6 || candidate.y>lastY+first[0].size*3.2)continue;
      const row=lines.filter(l=>!taken.has(l)&&!held.has(l)&&Math.abs(l.y-candidate.y)<l.size*.4).sort((a,b)=>a.x-b.x);
      if(!row.length || row.length>first.length || row.some(l=>listMarker(inline(l).text)))break;
      const cells=Array(first.length).fill(null);let from=0;
      for(const l of row){const c=column(l,from);if(c<0)break;cells[c]=l;from=c+1;}
      if(cells.filter(Boolean).length!==row.length)break;
      row.forEach(l=>held.add(l));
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
    const bill=grid.every(r=>/\p{L}{2}/u.test(plain(r[0]))&&priceText(plain(r.at(-1))));
    if(grid.length===2&&!header&&!amounts&&!bill)continue;
    let flowing=0;
    for(let r=1;r<grid.length;r++)for(let c=0;c<first.length;c++)if(grid[r-1][c].length&&grid[r][c].length&&/[\p{Ll},;-]$/u.test(plain(grid[r-1][c]))&&/^\p{Ll}/u.test(plain(grid[r][c])))flowing++;
    if(flowing*2>=(grid.length-1)*first.length)continue;
    if(!header&&!amounts&&first.length===2&&flowing>0&&[0,1].every(c=>median(grid.map(r=>r[c][0]?.w||0))>width*.26))continue;
    const cellLines=grid.flat(2);
    cellLines.forEach(l=>taken.add(l));
    const data=!header&&grid[0].some((cell,c)=>cell.length&&amountText(plain(cell))&&!/^(?:19|20)\d\d$/.test(plain(cell).trim())&&amountsUnder(cell,grid.slice(1).map(r=>r[c])));
    tables.push({type:'table',data,cells:grid.map(row=>row.map(ls=>({lines:ls}))),lines:cellLines,y:grid[0][0][0].y,h:0});
  }
  if(!runs.some(r=>r.piece))for(let found;runs.length&&(found=statementRows(runs));runs=runs.filter(r=>!found.runs.has(r))){
    for(const t of tables.filter(t=>t.lines.some(l=>l.runs.some(run=>found.runs.has(run)))))tables.splice(tables.indexOf(t),1);
    tables.push(tableOf(found.cells,found.data));
  }
  if(!runs.some(r=>r.piece))for(let rest=runs,found;rest.length&&(found=numberTable(rest));rest=rest.filter(r=>!found.runs.has(r))){
    const mine=tables.filter(t=>t.lines.some(l=>l.runs.some(run=>found.runs.has(run)))),held=mine.flatMap(t=>t.cells.flat()).filter(cell=>figure(plain(cell.lines))).length;
    if(held>=found.cells.flat().filter(cell=>cell.length===1&&figure(cell[0].str)).length*.6)continue;
    for(const t of mine)tables.splice(tables.indexOf(t),1);
    tables.push(tableOf(found.cells,found.data));runs=runs.filter(r=>!found.runs.has(r));
  }
  const bill=runs.some(r=>r.piece)&&runs.length&&billRows(runs);
  if(bill){
    const held=tables.flatMap(t=>t.cells.length>2?t.cells.filter(row=>/\p{L}{3}/u.test(plain(row[0].lines))&&priceText(plain(row.at(-1).lines))):[]).length;
    if(held<bill.rows.filter(row=>row.price&&/\p{L}{3}/u.test(row.text)).length){
      for(let n=tables.length;n--;)if(tables[n].lines.some(l=>l.runs.some(r=>bill.runs.has(r))))tables.splice(n,1);
      const model=runs.find(r=>bill.runs.has(r)),cell=str=>({lines:str?linesFrom([{...model,str,bold:false,wraps:true}]):[]});
      tables.push({type:'table',data:true,cells:bill.rows.map(({text,price})=>[cell(text),cell(price)]),lines:[{...bounds([...bill.runs].map(r=>({...r,runs:[r]}))),runs:[...bill.runs],y:bill.y}],y:bill.y,h:0});
    }
  }
  const tabled=new Set(tables.flatMap(t=>t.lines.flatMap(l=>l.runs)));
  if(runs.every(r=>r.mono)&&tables.some(t=>t.cells.length>(t.data?1:2)&&amountsUnder(t.cells[t.data?0:1].at(-1).lines,t.cells.slice(1).map(row=>row.at(-1).lines))&&t.cells.slice(1).some(row=>amountText(plain(row.at(-1).lines)))))for(const run of runs)run.mono=run.wraps=false;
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
    const wraps=previous?.runs.at(-1).wraps;
    const separate=!previous || wraps===false || wraps!==true&&(boldLead || current.type==='li' && Math.abs(line.x-previous.x)>line.size*2 ||
      Math.abs(line.size-previous.size)>line.size*.1 || line.vertical!==previous.vertical ||
      (!line.vertical&&(line.y-previous.y>line.size*1.65 || line.y<previous.y-line.size || Math.abs(line.x-previous.x)>line.size*2 || current.type!=='li'&&!referenceYear&&line.x>previous.x+line.size*.6)) ||
      (line.vertical&&Math.abs(line.x-previous.x)>line.size*1.65));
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
export function documentStyles(pages) {
  const counts=new Map(),sizes=new Set(),bold=new Set();
  let plainBody=0;
  for(const page of pages)for(const run of page.runs){const size=Math.round(run.size*2)/2;counts.set(size,(counts.get(size)||0)+run.str.length);sizes.add(size);if(run.bold&&/\p{L}{3}/u.test(run.str))bold.add(size);}
  const body=[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]||12;
  for(const page of pages)for(const run of page.runs)if(!run.bold&&Math.abs(Math.round(run.size*2)/2-body)<.6&&/\p{L}{3}/u.test(run.str))plainBody+=run.str.length;
  const headings=[...sizes].filter(n=>n>=body*1.08&&n>body+.3).sort((a,b)=>b-a);
  return {body,headings,boldHeadings:headings.filter(n=>bold.has(n)),bodyBold:plainBody>0&&bold.has(body)};
}
export function dropCaps(runs) {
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
export function runningMatter(pages) {
  const seen=new Map();
  for(const [index,page] of pages.entries())for(const line of [...linesFrom(page.runs),...page.runs.filter(r=>r.str.length>=6).map(r=>({...r,runs:[r]}))]){
    if(line.y>page.height*.08 && line.y+line.h<page.height*.93)continue;
    let text=inline(line).text;
    if(willLine(text))continue;
    const number=/^(?:(?:page\s*)?\d+(?:\s*(?:of|\/|-)\s*\d+)?|(?=[ivxlcdm])m{0,4}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))$/i.test(text);
    if(number)text='#page';
    const key=(line.y<page.height/2?'top:':'bottom:')+text;
    if(!seen.has(key))seen.set(key,[]);seen.get(key).push({index,line});
  }
  const kept=new Set();
  for(const page of pages){
    const mine=[],amounts=page.runs.filter(r=>MONEY.test(r.str.trim())),beside=(a,b)=>Math.abs(a.baseline-b.baseline)<b.size*.42;
    if(amounts.length)for(const run of page.runs.toSorted((a,b)=>a.baseline-b.baseline))if(amounts.some(a=>beside(a,run)||a.baseline>run.baseline&&a.baseline-run.baseline<run.size*3.2&&page.runs.filter(r=>beside(r,run)&&r.str.trim()).length>2)||
      run.y<page.height/2&&mine.some(k=>run.baseline>k.baseline&&run.baseline-k.baseline<run.size*1.7&&Math.abs(k.x-run.x)<run.size*.3)){kept.add(run);mine.push(run);}
  }
  const removed=new Set();
  for(const rows of seen.values())if(new Set(rows.map(r=>r.index)).size>=Math.max(2,Math.ceil(pages.length*.6)))
    for(const {line} of rows)for(const run of line.runs)if(!kept.has(run))removed.add(run);
  return removed;
}
export function renderBlocks(blocks, styles) {
  const output=[],notes=[];let lists=[],code=null,listBase=0;
  const closeLists=()=>{while(lists.length)output.push('</li></'+lists.pop().tag+'>');listBase=0;};
  const flushCode=()=>{if(code){output.push('<pre><code>'+escapeMarkup(code.lines.join('\n'))+'\n</code></pre>');code=null;}};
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
    if(b.type==='image'){closeLists();flushCode();priorType='image';output.push('<p'+(b.rotate?' data-md-layout="'+encodeURIComponent('<!--md-layout:v1 rotate='+b.rotate+'deg-->')+'"':'')+'><img data-rapier-asset="'+b.reference+'" alt="'+escapeMarkup(b.alt)+'"></p>');continue;}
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
      const row=(cells,tag,sided)=>'<tr>'+cells.map((c,i)=>'<'+tag+(sided&&amount(i)?' align="right"':'')+'>'+paragraph(c.lines,0,tag==='th',styles.words)+'</'+tag+'>').join('')+'</tr>';
      output.push('<table>'+(b.data?'':'<thead>'+row(b.cells[0],'th',true)+'</thead>')+'<tbody>'+b.cells.slice(b.data?0:1).map((r,i)=>row(r,'td',b.data&&!i)).join('')+'</tbody></table>');continue;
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

const middle=(values,weights)=>{
  const rows=values.map((v,i)=>[v,weights[i]]).sort((a,b)=>a[0]-b[0]);let left=weights.reduce((a,b)=>a+b,0)/2;
  for(const [v,w] of rows)if((left-=w)<=0)return v;
  return 0;
};
const letterWidth=text=>[...text].reduce((n,c)=>n+(/[iljtfrI.,:;'’|!()[\] ]/.test(c)?.55:/[mwMW@%]/.test(c)?1.55:cjk.test(c)?2:/[A-Z0-9]/.test(c)?1.2:1),0);
function columnsOf(rows,body){
  const prose=side=>{const long=side.filter(r=>r.str&&letterWidth(r.str)>16),letters=list=>list.reduce((n,r)=>n+r.str.length,0);return long.length>3&&letters(long)>letters(side)*.6&&median(long.map(r=>r.w))>Math.max(...long.map(r=>r.w))*.7?letters(long):0;};
  let best=null;
  for(const x of new Set(rows.map(r=>Math.round((r.x+r.w)/body*4)/4*body))){
    const across=rows.filter(r=>r.x<x-body*.6&&r.x+r.w>x+body*.6).map(r=>r.y).sort((a,b)=>a-b);
    [-Infinity,...across].forEach((from,n)=>{
      const to=across[n]??Infinity,own=rows.filter(r=>r.y>from&&r.y<to),left=own.filter(r=>r.x+r.w/2<=x),right=own.filter(r=>r.x+r.w/2>x);
      const score=Math.min(prose(left),prose(right));if(score>(best?.score||0))best={score,left,right,from,to};
    });
  }
  if(!best)return [rows];
  const {left,right,from,to}=best;
  return [rows.filter(r=>r.y<=from),left,right,rows.filter(r=>r.y>=to)].filter(part=>part.length).flatMap(part=>columnsOf(part,body));
}
export function readingPage({lines,width,height},boxes=[],ruled=[]){
  const held=new Set(ruled.flatMap(table=>table.lines));
  let rows=lines.map((line,i)=>{
    const [a,b,c,d]=line.quad.map(([x,y])=>[x*width,y*height]);
    return {str:held.has(i)?'':line.text.replace(/\s{2,}/g,' '),box:boxes[i]??null,n:line.text.length,left:[(a[0]+d[0])/2,(a[1]+d[1])/2],right:[(b[0]+c[0])/2,(b[1]+c[1])/2],
      w:Math.hypot(b[0]-a[0],b[1]-a[1]),h:Math.hypot(d[0]-a[0],d[1]-a[1])};
  }).filter(r=>r.str.trim()&&r.w>0&&r.h>0);
  const tables=ruled.map(({cells,x,y,w})=>({table:cells,left:[x,y],right:[x+w,y],w,h:1,str:'',n:0}));
  if(!rows.length)return {runs:[],pictures:tables.map(t=>({...tableOf(t.table.map(row=>row.map(strs=>strs.map((str,n)=>({str,piece:true,wraps:true,dir:'ltr',order:n,size:12,x:0,w:1,y:n*15,h:12,baseline:n*15+12})))),!0),y:t.left[1]})),annotations:[],tree:null,width,height};
  const weights=rows.map(r=>r.n),body=middle(rows.map(r=>r.h),weights),long=rows.filter(r=>r.w>r.h*5&&Math.abs(r.right[1]-r.left[1])<r.w*.5);
  const slopes=long.map(r=>({y:(r.left[1]+r.right[1])/2/height,k:(r.right[1]-r.left[1])/(r.right[0]-r.left[0]),w:r.w})),sum=f=>slopes.reduce((n,s)=>n+s.w*f(s),0);
  const all=sum(()=>1)||1,y0=sum(s=>s.y)/all,k0=sum(s=>s.k)/all,spread=sum(s=>(s.y-y0)**2),k1=slopes.length>3&&spread>1e-9?sum(s=>(s.y-y0)*(s.k-k0))/spread:0;
  let lean=0,best=-1;
  for(let i=-60;i<=60;i++){
    const starts=rows.map(r=>r.left[0]-i/300*r.left[1]).sort((a,b)=>a-b);let near=-Math.abs(i)*.02;
    for(let a=0,b=0;a<starts.length;a++){while(starts[a]-starts[b]>body*.25)b++;near+=a-b;}
    if(near>best){best=near;lean=i/300;}
  }
  const edge=r=>r.box.at[0]-lean*r.box.at[1],ticks=rows.filter(r=>r.box);
  for(const r of ticks.filter(r=>!ticks.some(o=>o!==r&&Math.abs(edge(o)-edge(r))<body*.8)&&(ticks.length>1||rows.some(o=>o!==r&&o.left[0]<r.left[0]&&Math.abs((o.left[1]+o.right[1])/2-(r.left[1]+r.right[1])/2)<body*.5))))r.box=null;
  const wide=rows.map(r=>r.w/letterWidth(r.str)),usual=middle(wide,weights);
  rows.forEach((r,i)=>{
    const x=(r.left[0]+r.right[0])/2,y=(r.left[1]+r.right[1])/2;
    r.y=y-(k0+k1*(y/height-y0))*(x-width/2);r.x=r.left[0]-lean*r.left[1];
    if(r.box){const x=r.box.at[0]-lean*r.box.at[1];if(x<r.x){r.w+=r.x-x;r.x=x;}}
    r.size=r.n>3?Math.sqrt(r.h*body*wide[i]/usual):Math.abs(r.h/body-1)<.3?body:r.h;
  });
  const mean=middle(rows.map(r=>r.size),weights),apart=1.12+3*middle(rows.map(r=>Math.abs(r.size/mean-1)),weights);
  let group=[];const one=()=>{const size=middle(group.map(r=>r.size),group.map(r=>r.n));for(const r of group)r.size=size;group=[];};
  for(const r of rows.toSorted((a,b)=>a.size-b.size)){if(group.length&&r.size>middle(group.map(g=>g.size),group.map(g=>g.n))*1.1)one();group.push(r);}
  one();
  const usualSize=middle(rows.map(r=>r.size),weights),unit=15/usualSize,bands=[];
  for(const t of tables){t.x=t.left[0]-lean*t.left[1];t.y=t.left[1]-(k0+k1*(t.left[1]/height-y0))*(t.left[0]+t.w/2-width/2);t.size=usualSize;}
  const parts=columnsOf([...rows,...tables],usualSize);parts.forEach((part,n)=>{for(const r of part)r.part=n;});
  for(const r of rows.sort((a,b)=>a.y-b.y)){
    const band=bands.find(b=>b.part===r.part&&Math.abs(b.y-r.y)<Math.min(b.size,r.size)*.45);
    if(band)band.rows.push(r);else bands.push({part:r.part,y:r.y,size:r.size,rows:[r]});
  }
  const small=text=>/^[\p{Ll}\p{Lo}\p{Nd}(]/u.test(text),ended=text=>/[.!?:。！？：]["'”’)]?$/u.test(text);
  const under=(a,b)=>a!==b&&a.part===b.part&&Math.max(a.size,b.size)<Math.min(a.size,b.size)*1.25&&b.y>a.y+a.size*.6&&b.y<a.y+a.size*2.4&&(Math.abs(a.x-b.x)<usualSize*.7||Math.abs(a.x+a.w/2-b.x-b.w/2)<usualSize*.7);
  for(const r of rows.sort((a,b)=>a.y-b.y)){
    r.mates||=[r];r.next=rows.filter(m=>!m.mates&&under(r,m)).sort((a,b)=>a.y-b.y)[0];
    if(r.next)(r.next.mates=r.mates).push(r.next);
  }
  for(const chain of new Set(rows.map(r=>r.mates))){
    const steps=chain.slice(1).map((r,i)=>r.y-chain[i].y),step=steps.toSorted((a,b)=>a-b)[steps.length-1>>1];
    if(steps.length<3)continue;
    let part=[];chain.forEach((r,i)=>{if(i&&steps[i-1]>step*1.4){delete chain[i-1].next;chain[i-1].wraps=false;part=[];}part.push(r);r.mates=part;});
  }
  for(const r of rows)if(r.next)r.room=(Math.max(...r.mates.map(m=>m.x+m.w))-r.x-r.w)/(letterWidth(r.next.str.split(/\s/)[0])*usual*r.size/usualSize);
  for(const r of rows)if(r.next&&r.mates.length>2){
    const pairs=r.mates.filter(m=>m.next),edge=Math.max(...r.mates.map(m=>m.x+m.w)),near=m=>m.x+m.w>edge-(edge-m.x)*.1,full=pairs.filter(m=>m.room<1||near(m)).length,going=pairs.some(m=>small(m.next.str))?pairs.filter(m=>small(m.next.str)||ended(m.str)).length:0;
    r.wraps=middle(r.mates.map(m=>m.n),r.mates.map(()=>1))>23&&full>1&&full*3>=pairs.length*2&&going*2>=pairs.length&&(r.room<.9||small(r.next.str)&&!ended(r.str)&&(r.room<2.5||near(r)));
  }
  for(const r of rows)if(r.next&&r.mates.length===2){
    const like=rows.find(m=>m.wraps&&Math.abs(m.x-r.x)<usualSize*.7&&Math.max(m.size,r.size)<Math.min(m.size,r.size)*1.25);if(!like)continue;
    const edge=Math.max(...like.mates.map(m=>m.x+m.w));r.wraps=r.x+r.w>edge-(edge-r.x)*.1&&small(r.next.str)&&!ended(r.str);
  }
  const left=Math.min(...rows.map(r=>r.x))*unit-40,top=Math.min(...rows.map(r=>r.y-r.size))*unit-40,runs=[];
  for(const {rows:band} of bands)for(const r of band.sort((a,b)=>a.x-b.x)){
    const size=r.size*.8*unit,baseline=middle(band.map(b=>b.y),band.map(()=>1))*unit-top+size*.35;
    const str=r.box===null?r.str:(r.box.ticked?'☑ ':'☐ ')+r.str.replace(/^(?:[□■▢☐☑✓✔✗✘口√]|[vVxXoODLC0](?= ))\s*/u,'');
    runs.push({str,piece:true,part:r.part,dir:/^[^\p{L}]*[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(str)?'rtl':'ltr',order:runs.length,size,x:r.x*unit-left,w:r.w*unit,y:baseline-size*.8,h:size,baseline,
      ...(r.wraps===undefined?{}:{wraps:r.wraps}),bold:r.box===null&&r.size>usualSize*apart&&r.n<90&&!ended(r.str)&&!band.some(b=>b!==r&&b.n<25)});
  }
  const pictures=tables.map(t=>{const x=t.x*unit-left,y=t.y*unit-top,cell=(str,order)=>({str,piece:true,wraps:true,dir:'ltr',order,size:12,x,w:1,y:y+order*15,h:12,baseline:y+order*15+12});return {...tableOf(t.table.map(row=>row.map(strs=>strs.map(cell))),!t.table[0].some((strs,c)=>strs.length&&!/\d/.test(strs[0])&&t.table.slice(1).some(row=>/^[-−(]?\d/.test(row[c][0]||'')))),part:t.part,y};});
  return {runs,pictures,annotations:[],tree:null,width:Math.max(...runs.map(r=>r.x+r.w))+40,height:Math.max(...runs.map(r=>r.baseline))+40};
}
export function tickBoxes(pixels,width,height,lines){
  const light=(x,y)=>{const i=(Math.max(0,Math.min(height-1,Math.round(y)))*width+Math.max(0,Math.min(width-1,Math.round(x))))*4;return pixels[i]*.299+pixels[i+1]*.587+pixels[i+2]*.114;};
  return lines.map(line=>{
    const [a,b,,d]=line.quad.map(([x,y])=>[x*width,y*height]),long=Math.hypot(b[0]-a[0],b[1]-a[1]),h=Math.hypot(d[0]-a[0],d[1]-a[1]);
    const first=line.text.search(/[\p{L}\p{N}]/u);if(h<10||long<=h||first<0||first>3)return null;
    const u=[(b[0]-a[0])/long,(b[1]-a[1])/long],v=[(d[0]-a[0])/h,(d[1]-a[1])/h],N=48,scale=h/N,from=Math.round(-1.7*N),to=Math.round((line.spans[first]?.[0]??0)*long/scale+N*.15),W=to-from,top=Math.round(-N*.25),H=Math.round(N*1.5);
    if(W<N*.5)return null;
    const map=new Float32Array(W*H);let low=255,high=0;
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){const s=(x+from)*scale,t=(y+top)*scale,value=light(a[0]+u[0]*s+v[0]*t,a[1]+u[1]*s+v[1]*t);map[y*W+x]=value;if(value<low)low=value;if(value>high)high=value;}
    if(high-low<50)return null;
    let ground=0;for(const value of map)ground+=value;ground/=map.length;
    const cut=(low+high)/2,dark=ground>cut,ink=map.map(value=>+(dark?value<cut:value>cut)),seen=new Uint8Array(W*H);
    const open=new Uint8Array(W*H),edge=[];for(let i=0;i<ink.length;i++)if(!ink[i]&&(i<W||i>=ink.length-W||i%W===0||i%W===W-1)){open[i]=1;edge.push(i);}
    while(edge.length){const at=edge.pop(),x=at%W;for(const n of [at-W,at+W,x?at-1:-1,x<W-1?at+1:-1])if(n>=0&&n<ink.length&&!ink[n]&&!open[n]){open[n]=1;edge.push(n);}}
    for(let start=0;start<ink.length;start++){
      if(!ink[start]||seen[start])continue;
      let x0=W,x1=0,y0=H,y1=0;const stack=[start],own=[];seen[start]=1;
      while(stack.length){
        const at=stack.pop(),x=at%W,y=at/W|0;own.push(at);x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const p=x+dx,q=y+dy,n=q*W+p;if(p>=0&&q>=0&&p<W&&q<H&&ink[n]&&!seen[n]){seen[n]=1;stack.push(n);}}
      }
      if(x1===W-1)continue;
      let l=W,t=H,right=-1,bottom=-1;
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)if(!ink[y*W+x]&&!open[y*W+x]){l=Math.min(l,x);right=Math.max(right,x);t=Math.min(t,y);bottom=Math.max(bottom,y);}
      if(right<0)continue;
      const pen=[l,right].map((x,side)=>{const y=(t+bottom)>>1;let n=0;for(let at=x+(side?1:-1);at>=0&&at<W&&ink[y*W+at]&&n<N*.2;at+=side?1:-1)n++;return n;}),line=Math.max(1,Math.min(...pen));
      x0=Math.max(x0,l-line);x1=Math.min(x1,right+line);y0=Math.max(y0,t-line);y1=Math.min(y1,bottom+line);
      const w=x1-x0+1,tall=y1-y0+1;if(tall<N*.3||tall>N*1.1||w<tall*.75||w>tall*1.4)continue;
      const mine=new Set(own),deep=Math.max(2,Math.round(tall*.16)),side=(n,at)=>{let hit=0;for(let i=0;i<n;i++)for(let k=0;k<deep;k++)if(mine.has(at(i,k))){hit++;break;}return hit/n;};
      const sides=[side(w,(i,k)=>(y0+k)*W+x0+i),side(w,(i,k)=>(y1-k)*W+x0+i),side(tall,(i,k)=>(y0+i)*W+x0+k),side(tall,(i,k)=>(y0+i)*W+x1-k)];
      if(Math.min(...sides)<.75)continue;
      const inset=Math.round(tall*.26);let inside=0,area=0;
      for(let y=y0+inset;y<=y1-inset;y++)for(let x=x0+inset;x<=x1-inset;x++){area++;inside+=ink[y*W+x];}
      const s=(x0+from)*scale,v2=((y0+y1)/2+top)*scale;
      if(inside>area*.7)continue;
      return area?{ticked:inside/area>.08,at:[a[0]+u[0]*s+v[0]*v2,a[1]+u[1]*s+v[1]*v2]}:null;
    }
    return null;
  });
}
export function ruledTables(pixels,width,height,lines){
  const light=new Uint8Array(width*height);for(let i=0;i<light.length;i++)light[i]=pixels[i*4]*.299+pixels[i*4+1]*.587+pixels[i*4+2]*.114;
  const at=lines.map(({quad})=>quad.map(([x,y])=>[x*width,y*height])),tall=median(at.map(([a,,,d])=>Math.hypot(d[0]-a[0],d[1]-a[1])))||0;
  if(tall<8)return [];
  const level=at.filter(([a,b])=>b[0]-a[0]>tall*4),slope=median(level.map(([a,b])=>(b[1]-a[1])/(b[0]-a[0])));
  if(Math.abs(slope)>.1)return [];
  const step=Math.max(3,Math.round(tall*.15));
  const drawn=(long,wide,tilt,least,pixel)=>{
    const found=[];
    for(let k=step;k<wide-step;k++){
      let from=-1,miss=0,hit=0;
      const close=end=>{if(from>=0&&end-from>=least&&hit>(end-from)*.85)found.push({at:k,from,to:end});from=-1;miss=hit=0;};
      for(let i=0;i<long;i++){
        const row=Math.round(k+tilt*(i-long/2)),here=row>=step&&row<wide-step?pixel(i,row):255;
        if(here<232&&(pixel(i,row-step)-here>18||pixel(i,row-step+1)-here>18)&&(pixel(i,row+step)-here>18||pixel(i,row+step-1)-here>18)){if(from<0)from=i;hit++;miss=0;}else if(from>=0&&++miss>4)close(i-miss);
      }
      close(long-1);
    }
    const joined=[];
    for(const f of found){const near=joined.find(j=>f.at-j.last<=step&&f.from<=j.to+tall&&f.to>=j.from-tall);if(near){near.last=f.at;near.sum+=f.at;near.n++;near.from=Math.min(near.from,f.from);near.to=Math.max(near.to,f.to);}else joined.push({...f,last:f.at,sum:f.at,n:1});}
    return joined.map(j=>({at:j.sum/j.n,from:j.from,to:j.to}));
  };
  const across=drawn(width,height,slope,tall*2.5,(x,y)=>light[y*width+x]),down=drawn(height,width,-slope,tall*1.4,(y,x)=>light[y*width+x]);
  const near=tall*.6,meets=(h,v)=>v.at>h.from-near&&v.at<h.to+near&&h.at>v.from-near&&h.at<v.to+near,groups=[];
  for(const h of across){
    const verticals=down.filter(v=>meets(h,v));if(!verticals.length)continue;
    const mine=groups.filter(g=>verticals.some(v=>g.down.has(v))),group={across:[h,...mine.flatMap(g=>g.across)],down:new Set([...verticals,...mine.flatMap(g=>[...g.down])])};
    for(const g of mine)groups.splice(groups.indexOf(g),1);groups.push(group);
  }
  const places=values=>{const out=[];for(const v of values.sort((a,b)=>a-b))if(!out.length||v-out.at(-1)>near)out.push(v);return out;},tables=[];
  for(const group of groups){
    const ys=places(group.across.map(h=>h.at)),xs=places([...[...group.down].map(v=>v.at),Math.min(...group.across.map(h=>h.from)),Math.max(...group.across.map(h=>h.to))]);
    if(ys.length<3||xs.length<3)continue;
    const cells=Array.from({length:ys.length-1},()=>xs.slice(1).map(()=>[])),held=[],split=(r,x)=>[...group.down].some(v=>Math.abs(v.at-x)<=near&&v.from<(ys[r]+ys[r+1])/2&&v.to>(ys[r]+ys[r+1])/2);
    at.forEach(([a,b,c,d],n)=>{
      const left=[(a[0]+d[0])/2,(a[1]+d[1])/2],right=[(b[0]+c[0])/2,(b[1]+c[1])/2],y=(left[1]+right[1])/2-slope*((left[0]+right[0])/2-width/2),r=ys.findLastIndex(v=>v<=y);
      if(r<0||r>=ys.length-1||right[0]<xs[0]||left[0]>xs.at(-1)||Math.abs(right[1]-left[1])>right[0]-left[0])return;
      const cell=x=>{x+=slope*(y-height/2);let col=Math.max(0,Math.min(xs.length-2,xs.findLastIndex(v=>v<=x)));while(col&&!split(r,xs[col]))col--;return col;};
      const {text,spans}=lines[n];let part='',col=-1;const put=()=>{if(part.trim())cells[r][col].push({x:left[0],y,str:part.trim()});part='';};
      for(let i=0;i<text.length;i++){const s=spans[i]||[0,0],now=/\s/.test(text[i])&&col>=0?col:cell(left[0]+(right[0]-left[0])*(s[0]+s[1])/2);if(now!==col)put();col=now;part+=text[i];}
      put();held.push(n);
    });
    const all=cells.flat(),filled=all.filter(cell=>cell.length),usedRows=cells.filter(row=>row.some(cell=>cell.length)),used=xs.slice(1).map((_,c)=>c).filter(c=>cells.some(row=>row[c].length));
    if(usedRows.length<2||used.length<2||filled.length<usedRows.length*used.length*.4||filled.some(cell=>cell.length>8)||usedRows.filter(row=>row.filter(cell=>cell.length).length>1).length<usedRows.length*.5)continue;
    const said=cell=>{const rows=[];for(const p of cell.sort((a,b)=>a.y-b.y)){const row=rows.at(-1);if(row&&p.y-row[0].y<tall*.5)row.push(p);else rows.push([p]);}return rows.map(row=>row.sort((a,b)=>a.x-b.x).map(p=>p.str).join(' '));};
    tables.push({cells:usedRows.map(row=>used.map(c=>said(row[c]))),lines:held,x:xs[0],y:ys[0],w:xs.at(-1)-xs[0]});
  }
  return tables;
}
export function pagesHtml(pages){
  const removed=runningMatter(pages);
  for(const page of pages)page.runs=dropCaps(page.runs.filter(run=>!removed.has(run)));
  const styles={...documentStyles(pages),words:lexicon(pages)};
  return pages.map(page=>renderBlocks(geometricBlocks(page.runs,page.pictures,page.width,page.height),styles)).filter(Boolean).join('\n');
}
