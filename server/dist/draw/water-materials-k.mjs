// SPDX-License-Identifier: AGPL-3.0-only

const immutable = value => {
 if (value && typeof value === 'object') { for (const item of Object.values(value)) immutable(item); Object.freeze(value); }
 return value;
};
import {PAPER_KINDS, WATER_PAPER_PERIOD, WATER_PAPER_BAND} from './water-paper-field.mjs';
export {PAPER_KINDS};

const brushDefaults = {
 aspect:1,rotation:'fixed',angle:0,angleJitter:0,size:[.011,.05],pressureSize:1,speedThin:0,
 spacing:.3,scatter:0,dabs:1,sizeJitter:0,water:1,load:1,flow:1,capacity:1,grain:0,wetRound:.6
};
const profiles = [
 ['round','Round',{}],
 ['detail','Detail',{size:[.0025,.014],pressureSize:.9,water:.7,load:1.15,capacity:.6,spacing:.28,wetRound:.8}],
 ['rigger','Rigger',{size:[.0015,.0065],pressureSize:.7,speedThin:.08,water:.55,load:1.3,capacity:1.8,spacing:.25,wetRound:.9}],
 ['flat','Flat',{}],
 ['hake','Hake',{}],
 ['filbert','Filbert',{aspect:.55,angle:25,angleJitter:2,size:[.012,.036],spacing:.18,wetRound:.5}],
 ['mop','Mop',{size:[.03,.075],pressureSize:.8,spacing:.25,water:1.8,load:.8,flow:1.3,capacity:2.6,wetRound:.7}],
 ['dry','Dry Brush',{}],
 ['fan','Fan',{}],
 ['sponge','Sponge',{}],
 ['spatter','Spatter',{rotation:'random',size:[.003,.008],pressureSize:.8,spacing:4.5,scatter:10,dabs:5,sizeJitter:.75,water:1.3,load:1.1,capacity:1.5,wetRound:0}],
 ['sumi','Sumi',{}],
 ['dagger','Dagger',{}],
 ['stipple','Stipple',{}]
];
export const BRUSHES = immutable(profiles.map(([shape,name,changes])=>({id:`water/${shape}`,name,shape,params:{...brushDefaults,...changes}})));
export const CUSTOM_PARAMS = immutable({...brushDefaults,rotation:'follow',angleJitter:4,spacing:.2,wetRound:.4});
export const getPaper = id => PAPER_KINDS.find(p=>p.id===id)||null;
export const getBrush = id => BRUSHES.find(b=>b.id===id)||null;
const unit = x => Math.max(0,Math.min(1,x));
const ramp = (x,low,high) => {const t=unit((x-low)/(high-low));return t*t*(3-2*t);};
const disc = (distance,core) => 1-ramp(distance,core,1);

function materialNoise(shape,seed) {
 let identity=2166136261;
 for(let i=0;i<shape.length;i++)identity=Math.imul(identity^shape.charCodeAt(i),16777619);
 const salt=seed+(identity>>>0);
 let state=(salt|0)||1;
 const next=()=>{
  state=(state+0x6d2b79f5)|0;
  let bits=Math.imul(state^(state>>>15),state|1);
  bits^=bits+Math.imul(bits^(bits>>>7),bits|61);
  return ((bits^(bits>>>14))>>>0)/4294967296;
 };
 const hash=(x,y)=>{
  let bits=(Math.imul(x,374761393)+Math.imul(y,668265263)+Math.imul(salt,982451653))|0;
  bits=Math.imul(bits^(bits>>>13),1274126177);
  return ((bits^(bits>>>16))>>>0)/4294967296;
 };
 const lattice=(x,y)=>{
  const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy;
  const u=fx*fx*(3-2*fx),v=fy*fy*(3-2*fy);
  const a=hash(ix,iy),b=hash(ix+1,iy),c=hash(ix,iy+1),d=hash(ix+1,iy+1);
  return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v;
 };
 const grain=(x,y,count=4)=>{
  let sum=0,total=0,gain=.5;
  for(let octave=0;octave<count;octave++) {
   sum+=gain*lattice(x,y);total+=gain;
   x=x*2.03+17.1;y=y*2.01+9.7;gain*=.5;
  }
  return sum/total;
 };
 const pore=(x,y)=>{
  const ix=Math.floor(x),iy=Math.floor(y);let first=9,second=9;
  for(let j=iy-1;j<=iy+1;j++)for(let i=ix-1;i<=ix+1;i++){
   const distance=Math.hypot(i+hash(i,j)-x,j+hash(i+71,j+13)-y);
   if(distance<first){second=first;first=distance;}else second=Math.min(second,distance);
  }
  return second-first;
 };
 return {next,grain,pore};
}

function footprint(shape,noise) {
 const g=noise.grain;
 const cores={detail:.55,rigger:.65,spatter:.72};
 if(shape in cores)return (x,y,r)=>disc(r,cores[shape]);
 const circles=[];
 const segments=[];
 if(shape==='stipple')while(circles.length<46){
  const x=2*noise.next()-1,y=2*noise.next()-1;
  if(Math.hypot(x,y)<.86)circles.push([x,y,.06+.08*noise.next()]);
 }
 if(shape==='fan')for(let i=0;i<13;i++){
  const x=-.95+1.9*i/12+(noise.next()-.5)*.08;
  segments.push([x*.25,-1.3,x,.75+noise.next()*.25]);
 }
 return (x,y,r,angle)=>{
  if(shape==='stipple')return circles.reduce((a,[cx,cy,cr])=>Math.max(a,disc(Math.hypot(x-cx,y-cy)/cr,.6)),0);
  if(shape==='fan'){
   let density=0;
   for(const [ax,ay,bx,by] of segments){
    const vx=bx-ax,vy=by-ay,t=unit(((x-ax)*vx+(y-ay)*vy)/(vx*vx+vy*vy));
    const d=Math.hypot(x-ax-vx*t,y-ay-vy*t);
    density+=Math.exp(-(d*d)/(.045*.045));
   }
   return Math.min(1,density)*(1-ramp(Math.abs(y),.85,1));
  }
  if(shape==='dagger'){
   const t=(x+1)*.5,width=Math.sqrt(Math.max(0,4*t*(1-t)))*(1-.5*t);
   return 1-ramp(Math.abs(y),.8*width,width);
  }
  if(shape==='sponge')return disc(r,.55)*ramp(noise.pore(4.5*x,4.5*y),.03,.14)*(.55+.45*g(7*x,7*y,3));
  if(shape==='dry')return disc(r,.2)*ramp(g(5.5*x,5.5*y,5),.42,.62)*(1-.3*g(14*x,1.2*y,3));
  if(shape==='filbert')return disc(r,.45)*(1-.25*g(8*x,.7,3));
  if(shape==='flat'||shape==='hake'){
   const wash=shape==='hake';
   const wobble=wash?.1*(2*g(2*y+4,1,3)-1):.06*(2*g(3*y+9,2,3)-1);
   const along=1-ramp(Math.abs(x)+wobble,wash?.72:.8,wash?1:.98);
   const across=1-ramp(Math.abs(y),wash?.55:.8,1);
   const strands=wash?1-.65*ramp(g(16*x,.9*y,3),.35,.7):1-.4*ramp(g(10*x,.7*y,3),.4,.75);
   return along*across*strands*(wash?.4+.6*ramp(g(7*x+20,.4*y,2),.25,.45):1);
  }
  const sumi=shape==='sumi',mop=shape==='mop';
  const wobble=sumi?g(2.5*angle+2*r,1,3):mop?g(1.2*angle,1.7,3):g(.8*angle+3,2.5*r);
  const outline=r*(1+(sumi?.35:mop?.22:.08)*(2*wobble-1));
  const contact=disc(outline,sumi?.25:mop?.1:.3);
  const texture=sumi?1-.3*g(8*r,3*angle,3):mop?1-.25*g(3*x,3*y):1-.12*g(5*x,5*y);
  return Math.pow(contact,sumi?1.5:mop?1.3:1)*texture;
 };
}

export const WATER_TIP_SIZE=192;
export function makeTip(brush,size=WATER_TIP_SIZE,seed=7) {
 const material=typeof brush==='string'?getBrush(brush):brush;
 if(!material||!Number.isSafeInteger(size)||size<1)throw new RangeError('Invalid watercolor footprint');
 const shape=material.shape||material.id?.slice(6);
 if(!BRUSHES.some(item=>item.shape===shape))throw new RangeError('Unknown watercolor footprint');
 const sample=footprint(shape,materialNoise(shape,seed));
 const rgba=new Uint8Array(size*size*4);let sum=0;
 for(let pixel=0;pixel<size*size;pixel++){
  const x=2*((pixel%size+.5)/size)-1,y=2*((Math.floor(pixel/size)+.5)/size)-1;
  const value=Math.round(255*unit(Math.fround(unit(sample(x,y,Math.hypot(x,y),Math.atan2(y,x))))));
  rgba[pixel*4]=rgba[pixel*4+1]=rgba[pixel*4+2]=value;rgba[pixel*4+3]=255;sum+=value;
 }
 return {width:size,height:size,rgba,mean:Math.max(.01,sum/(255*size*size))};
}

export const PAPER_WGSL = `fn waterPaperTile(point:vec2<f32>,seedValue:f32,kind:u32)->vec3<f32> { return vec3<f32>(0.5, 0.5, 0.5); }`;
