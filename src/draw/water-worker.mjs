// SPDX-License-Identifier: AGPL-3.0-only
import {WaterSurface,WaterBrush,paintWaterBrushPreview,waterError,waterReady,waterUnfilteredTest,waterTiming,waterTimingOn} from './water.mjs';
import {sha256Yielding} from '../notes/integrity.mjs';
import {createWorkerClient} from './worker-client.mjs';
export {createWorkerClient};
import {paintAgentStrokes,replayAgentPainting,sampleAgentPainting,agentPaintReplayRun,restoreWaterReplay,replayWaterFrames} from './agent-paint.mjs';
const hash=data=>sha256Yielding(new Uint8Array(data.buffer,data.byteOffset,data.byteLength));
const integer=n=>Number.isSafeInteger(n)&&n>0;
const transferOf=value=>{const result=new Set();const walk=v=>{if(!v||typeof v!=='object')return;if(ArrayBuffer.isView(v)){if(v.buffer instanceof ArrayBuffer)result.add(v.buffer);return;}for(const item of Object.values(v))walk(item);};walk(value);return [...result];};
const brushState=b=>b.snapshot();
const restoreBrushes=(checkpoint,brushes)=>{for(const [id,state]of checkpoint.brushes||[])brushes.get(id)?.fromSnapshot(state);};
const yieldWork=()=>new Promise(resolve=>setTimeout(resolve,0));
export function createWaterWorker({postMessage}={}){
 const surfaces=new Map(),brushes=new Map(),checkpoints=new Map(),runs=new Map(),videos=new Map(),jobs=new Map(),queued=new Set(),displayed=new Map(),displays=new Map();let serial=0,videoSerial=0,chain=Promise.resolve(),completed=0,closed=false,device=null,slowTest=1;
 const watchDevice=next=>{if(device===next)return;device=next;next.lost.then(()=>{if(!closed&&device===next)postMessage({failure:{name:'Error',code:'WATER_DEVICE_LOST',message:'The GPU stopped. The last published painting is safe; reopen Water to continue.'}});});};
 const releaseDisplay=display=>{if(display){display.context.unconfigure();display.canvas.width=display.canvas.height=0;}};
 const dropDisplay=id=>{const display=displays.get(id);if(display){releaseDisplay(display.previous);releaseDisplay(display);displays.delete(id);}};
 const need=(map,id)=>{if(!integer(id)||!map.has(id))throw waterError('WATER_INPUT','The Water object is not live');return map.get(id);};
 const metadata=s=>{const stats=s.stats();return {width:s.width,height:s.height,revision:s.revision,bounds:s.bounds(),growBox:s.growBox,toothOX:s.toothOX,toothOY:s.toothOY,wetState:!!s.wetState,wet:s.wet,_wetWork:!!s._wetWork,wetPending:s.wetPending,opStats:stats,stats,tick:s.tick,mode:'water',...(waterTiming.on?{timing:{...waterTiming}}:{})};};
 const state=async(id,full=false,display=true)=>{
  const s=need(surfaces,id);await s._finishWetWork();watchDevice(s.gpu.device);
  const bound=displays.get(id);
  if(bound){
   if(!display)return {surfaceId:id,meta:metadata(s),patch:null};
   const changed=bound.material!==s||bound.width!==s.width||bound.height!==s.height||bound.toothOX!==s.toothOX||bound.toothOY!==s.toothOY;
   if(bound.submitted&&(bound.invalid||changed))return {surfaceId:id,meta:metadata(s),patch:null,display:{generation:bound.generation,canvasGeneration:bound.canvasGeneration,submitted:false,replace:!!bound.invalid||bound.adopted&&changed}};
  }
  let box=display?s.takeDirty():null;
  if(display&&full){
   const kept=s.bounds();if(kept)box=box?{x0:Math.min(box.x0,kept.x0),y0:Math.min(box.y0,kept.y0),x1:Math.max(box.x1,kept.x1),y1:Math.max(box.y1,kept.y1)}:kept;
  }
  if(box){const pad=(s.cell || 1)*2+2;box={x0:Math.max(0,box.x0-pad),y0:Math.max(0,box.y0-pad),x1:Math.min(s.width-1,box.x1+pad),y1:Math.min(s.height-1,box.y1+pad)};}
  if(bound){
   const first=!bound.submitted;
   if(!bound.submitted){bound.canvas.width=s.width;bound.canvas.height=s.height;bound.width=s.width;bound.height=s.height;bound.toothOX=s.toothOX;bound.toothOY=s.toothOY;bound.context.configure({device:s.gpu.device,format:'rgba8unorm',alphaMode:'premultiplied',colorSpace:'srgb'});bound.material=s;full=true;}
   if(box||full){await s.gpu.present(bound.context.getCurrentTexture(),full?null:[box.x0,box.y0,box.x1+1,box.y1+1]);displayed.set(id,performance.now());}
   if(first&&full)await s.gpu.device.queue.onSubmittedWorkDone();
   bound.submitted=true;
   return {surfaceId:id,meta:metadata(s),patch:null,display:{generation:bound.generation,canvasGeneration:bound.canvasGeneration,revision:s.revision,width:s.width,height:s.height,submitted:!!box||full}};
  }
  const patch=box?{...await s.toRGBA8(box,true,full?'final':'live'),box}:null;if(patch)displayed.set(id,performance.now());
  return {surfaceId:id,meta:metadata(s),patch};
 };
 const nextRedraws=id=>{const next=queued.values().next().value;return next?.operation==='batch'&&Array.isArray(next.commands)&&(next.include?.includes(id)||next.commands.some(c=>c?.target==='stroke'&&c.surfaceId===id||c?.target==='surface'&&c.id===id));};
 const methods=new Set(['clear','fromRGBA8','grow','tilt','settleWet','_finishWetWork','stepWet','composeWet','advanceWet','applyWater','takeWaterReplay','fromSnapshot']);
 const brushMethods=new Set(['seed','setColor','setPigment','setBaseValue','reset','newStroke','rebase','setHead']);
 async function command(c,changed,used,progress=null){
  if(!c||typeof c!=='object'||!Array.isArray(c.args))throw waterError('WATER_INPUT','The Water command is not valid');
  if(c.target==='brush'){if(!brushMethods.has(c.method))throw waterError('WATER_INPUT','The brush command is not valid');await need(brushes,c.id)[c.method](...c.args);return {surface:false};}
  if(c.target==='stroke'){const s=need(surfaces,c.surfaceId),b=need(brushes,c.brushId),cp=checkpoints.get(c.surfaceId);if(cp?.error)throw cp.error;if(cp&&!cp.brushes.has(c.brushId))cp.brushes.set(c.brushId,brushState(b));await b.strokeTo(s,...c.args);changed.add(c.surfaceId);used.add(c.brushId);return {surface:false};}
  if(c.target!=='surface')throw waterError('WATER_INPUT','The Water command target is not valid');
  const s=need(surfaces,c.id),checkpoint=checkpoints.get(c.id);let value;
  if(checkpoint?.error&&c.method!=='endStroke')throw checkpoint.error;
  if(c.method==='historyStart')return {surface:false,value:null};
  if(c.method==='fromHistory')throw waterError('WATER_INPUT','This Water engine keeps no painter history');
  if(c.method==='set'){
   const [name,v]=c.args;if(!['paper','scale','toothOX','toothOY','wetPending'].includes(name))throw waterError('WATER_INPUT','The Water property is not valid');
   if(name==='scale'&&(!(v>0)||!Number.isFinite(v)))throw waterError('WATER_INPUT','The Water scale is not valid');
   s[name]=v;
  }else if(c.method==='fromWaterMaterial'){
   const [replay,session,offset]=c.args;
   if(checkpoints.has(c.id)||!Array.isArray(offset)||offset.length!==2||!offset.every(Number.isSafeInteger)||replay?.session!==session||Math.abs(replay.scale-s.pixelScale)>1e-9)throw waterError('WATER_INPUT','The Water material does not match this sheet');
   let restored;
   try{restored=await restoreWaterReplay(replay,{waterSession:session,surface:true});const material=restored.surface;
    await material.reframe(s.width,s.height,offset[0]-restored.crop[0],offset[1]-restored.crop[1]);material.takeWaterReplay();
    material.revision=Math.max(material.revision,s.revision+1);material._dirty={x0:0,y0:0,x1:material.width-1,y1:material.height-1};
    value={width:material.width,height:material.height,toothOX:material.toothOX,toothOY:material.toothOY};surfaces.set(c.id,material);s.dispose();
   }catch(error){restored?.surface.dispose();throw error;}
  }else if(c.method==='beginStroke'){
   if(checkpoints.has(c.id))throw waterError('WATER_BUSY','A Water gesture is already open');checkpoints.set(c.id,{id:c.args[0],value:await s.beginStroke(),brushes:new Map()});
  }else if(c.method==='endStroke'){
   const cp=checkpoint,cancel=c.args[1]===true;
   if(!cp&&cancel)value=false;
   else {
    if(!cp||cp.id!==c.args[0])throw waterError('WATER_INPUT','The Water gesture does not match its checkpoint');
    if(cp.error){if(!cancel)throw cp.error;value=false;}
    else {value=await s.endStroke(cp.value,cancel);if(cancel)restoreBrushes(cp,brushes);}
    checkpoints.delete(c.id);
   }
   if(cancel)s._dirty={x0:0,y0:0,x1:s.width-1,y1:s.height-1};
  }else if(c.method==='applyWater'){for await(const step of s.applyWaterSteps(c.args[0])){await progress?.(c.id);await yieldWork();}value=true;}
  else if(c.method==='dryWet'){value=await s.dryWet(0,c.args[0]??8,c.args[1]??8);}
  else {if(!methods.has(c.method))throw waterError('WATER_INPUT','The Water surface command is not valid');value=await s[c.method](...c.args);if(value===s)value=true;}
  changed.add(c.id);return {surface:true,value};
 }
 async function execute(request){
  const op=request.operation;
  if(op==='configure'){if(request.preview===true)return {helpers:0,backend:'contact'};waterUnfilteredTest(request.unfilteredTest===true);slowTest=Number.isFinite(request.slowTest)&&request.slowTest>1?request.slowTest:1;waterTimingOn(request.stats===true);const ready=await waterReady();watchDevice(ready);return {helpers:0,backend:'webgpu',filterable:ready.features.has('float32-filterable')};}
  if(op==='preview'){
   if(!integer(request.width)||!integer(request.height))throw waterError('WATER_INPUT','The Water preview size is not valid');
   const canvas=typeof OffscreenCanvas==='function'?new OffscreenCanvas(request.width,request.height):globalThis.document?.createElement('canvas');
   if(!canvas)throw waterError('WATER_INPUT','This host cannot draw a brush preview');
   canvas.width=request.width;canvas.height=request.height;paintWaterBrushPreview(canvas,request.definition);
   return {pixels:{width:canvas.width,height:canvas.height,data:canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data}};
  }
  if(op==='bindDisplay'){
   const s=need(surfaces,request.surfaceId);await s.ready;
   if(!integer(request.generation)||typeof request.canvas?.getContext!=='function'||displays.has(request.surfaceId)&&request.generation<=displays.get(request.surfaceId).generation)throw waterError('WATER_INPUT','The Water display identity is not current');
   const context=request.canvas.getContext('webgpu');if(!context)throw waterError('water_webgpu_unavailable','Water could not create its GPU display.');
   const current=displays.get(request.surfaceId),previous=current?.adopted?current:current?.previous;
   if(current&&!current.adopted)releaseDisplay(current);
   const bound={canvas:request.canvas,context,generation:request.generation,canvasGeneration:request.generation,material:null,submitted:false,adopted:false,previous};
   displays.set(request.surfaceId,bound);
   try{return await state(request.surfaceId,true);}
   catch(error){releaseDisplay(bound);if(previous)displays.set(request.surfaceId,previous);else displays.delete(request.surfaceId);throw error;}
  }
  if(op==='display'){
   const bound=displays.get(request.surfaceId);
   if(!bound||!integer(request.generation)||request.generation<bound.generation)throw waterError('WATER_INPUT','The Water display identity is not current');
   bound.generation=request.generation;bound.invalid=true;return state(request.surfaceId,true);
  }
  if(op==='adoptDisplay'){
   const bound=displays.get(request.surfaceId);
   if(!bound||bound.canvasGeneration!==request.canvasGeneration||bound.adopted||request.accepted===false)return {};
   bound.adopted=true;releaseDisplay(bound.previous);bound.previous=null;
   return state(request.surfaceId);
  }
  if(op==='create'){
   if(!integer(request.surfaceId)||surfaces.has(request.surfaceId))throw waterError('WATER_INPUT','The Water surface identity is not valid');
   const options=request.options||{},initial=request.waterMaterial;
   if(initial==null){const surface=new WaterSurface(request.width,request.height,options);await surface.ready;surfaces.set(request.surfaceId,surface);return state(request.surfaceId);}
   const {replay,session,offset}=initial;
   if(options.state||options.pixels||!Array.isArray(offset)||offset.length!==2||!offset.every(Number.isSafeInteger)||replay?.session!==session||Math.abs(replay.scale-(options.pixelScale??3))>1e-9)throw waterError('WATER_INPUT','The Water material does not match this sheet');
   let restored;
   try{
    restored=await restoreWaterReplay(replay,{waterSession:session,surface:true,signal:jobs.get(request.id)?.signal,...(options.maxBytes==null?{}:{maxBytes:options.maxBytes})});const material=restored.surface;
    await material.reframe(request.width,request.height,offset[0]-restored.crop[0],offset[1]-restored.crop[1]);material.takeWaterReplay();
    material._dirty={x0:0,y0:0,x1:material.width-1,y1:material.height-1};await material.ready;surfaces.set(request.surfaceId,material);return state(request.surfaceId);
   }catch(error){restored?.surface.dispose();throw error;}
  }
  if(op==='brush'){
   if(!integer(request.brushId)||brushes.has(request.brushId))throw waterError('WATER_INPUT','The Water brush identity is not valid');brushes.set(request.brushId,new WaterBrush(request.definition));return {};
  }
  if(op==='historyKeep'||op==='historyStats')return {};
  if(op==='historyReplay')throw waterError('WATER_INPUT','This Water engine keeps no painter history');
  if(op==='capture')return {rows:[]};
  if(op==='batch'){
   if(!Array.isArray(request.commands))throw waterError('WATER_INPUT','The Water batch is not valid');
   const changed=new Set(request.include||[]),used=new Set(),values=[],replayWork=[];let done=0;
   for(const c of request.commands){const out=await command(c,changed,used,request.progress?async id=>{if(displayed.has(id)&&performance.now()-displayed.get(id)<32)return;const value={completed:0,surfaces:[await state(id)],values:[],replayWork:[],brushes:{}};postMessage({id:request.id,progress:true,value},transferOf(value));}:null);if(out.surface){values.push(out.value);replayWork.push(null);}done++;completed++;}
   for(const id of request.include||[])if(checkpoints.get(id)?.error)throw checkpoints.get(id).error;
   const structural=request.commands.some(c=>c.target==='surface'&&['grow','clear','fromRGBA8','fromSnapshot','fromWaterMaterial','endStroke'].includes(c.method));
   const liveStroke=request.final!==true&&!structural&&request.commands.some(c=>c.target==='stroke');
   if(liveStroke&&!queued.size)await yieldWork();
   const now=performance.now();
   const states=[];for(const id of changed)states.push(await state(id,request.final===true,!(liveStroke&&displayed.has(id)&&now-displayed.get(id)<32&&nextRedraws(id))));
   return {completed:done,surfaces:states,values,replayWork,brushes:Object.fromEntries([...used].map(id=>[id,{loadFuel:brushes.get(id).loadFuel}])),stats:{backend:'webgpu',commands:completed}};
  }
  if(op==='read'){
   const s=need(surfaces,request.surfaceId);
   if(checkpoints.get(request.surfaceId)?.error)throw checkpoints.get(request.surfaceId).error;
   if(request.observation===true){const result=await s.observe();return {...result,digest:result.pixels?await hash(result.pixels.data):null};}
   if(request.metadataOnly===true){await s._finishWetWork();const meta=metadata(s);return {box:meta.bounds,meta,stats:meta.stats,waterReplay:s.waterReplay()};}
   const box=request.bounds?s.bounds():request.box||null;
   if(request.sample)return {sample:await s.samplePigment(...request.sample),meta:metadata(s)};
   const pixels=request.bounds&&!box?null:await s.toRGBA8(box,true,request.quality==='live'?'live':'final'),meta=metadata(s);
   return {pixels,box,digest:pixels&&request.verify!==false?await hash(pixels.data):null,meta,stats:meta.stats,waterReplay:s.waterReplay(),...(request.snapshot||request.material?{waterState:await s.snapshot(box)}:{})};
  }
  if(op==='stats'){const s=need(surfaces,request.surfaceId),meta=metadata(s);return {...meta.stats,meta,commands:completed};}
  if(op==='footprint'){
   const b=new WaterBrush(request.definition);if(request.radius!=null)b.setBaseValue('radius_logarithmic',request.radius);b.setHead(request.held??null,false);const aspect=1;return {radius:b.radius*3,aspect,angle:request.held??0};
  }
  if(op==='sampleAgent')return sampleAgentPainting(request.shape,request.point,{...request.options,signal:jobs.get(request.id)?.signal});
  if(op==='agent')return paintAgentStrokes(request.strokes,request.seed,request.target,{...request.options,signal:jobs.get(request.id)?.signal,contribution:request.contribution,recipe:request.recipe,mode:'water',actions:request.actions,paper:request.paper,waterSession:request.waterSession,waterAuthorized:request.waterAuthorized===true,onProgress:request.progress?value=>postMessage({id:request.id,progress:true,value}):undefined});
  if(op==='replayAgent')return replayAgentPainting(request.shape,request.omitIds,{...request.options,signal:jobs.get(request.id)?.signal,requireEmptyBase:request.requireEmptyBase===true,waterSession:request.waterSession,waterAuthorized:request.waterAuthorized===true});
  if(op==='replayCreate'){
   const frame=request.frame;if(!frame||!integer(request.surfaceId)||surfaces.has(request.surfaceId))throw waterError('WATER_INPUT','The Water replay frame is not valid');
   const run=await agentPaintReplayRun({mode:'water',paper:request.paper,actions:request.actions,strokes:request.strokes,px:[frame.w,frame.h],scale:request.scale,seed:request.seed,replay:request.replay});
   if(!run)throw waterError('WATER_INPUT','The Water replay cannot be restored');surfaces.set(request.surfaceId,run.surface);runs.set(request.surfaceId,run);return state(request.surfaceId);
  }
  if(op==='replay'){const run=need(runs,request.surfaceId),count=await run.run((stroke,point)=>stroke>request.stroke||stroke===request.stroke&&point>=request.point);return {count,done:run.done,surface:await state(request.surfaceId)};}
  if(op==='waterVideoOpen'){
   const {replay,entries,total,view,first,last,frame}=request;
   if(!Array.isArray(entries)||!integer(total)||!view||![view.x,view.y,view.width,view.height,first,last,frame].every(Number.isSafeInteger)||view.width<1||view.height<1||first<0||last<first)throw waterError('WATER_INPUT','The Water video replay is not valid');
   const ready=await waterReady();watchDevice(ready);
   let currentFrame=frame,entryIndex=0,entryAnchor=null,readyFrame=null,finished=false,failure=null,resumeReplay=null,wakePull=null;
   const controller=new AbortController(),notify=()=>{const wake=wakePull;wakePull=null;wake?.();};
   const stop=()=>{if(!controller.signal.aborted)controller.abort();const resume=resumeReplay;resumeReplay=null;resume?.();notify();};
   const emit=async item=>{
    if(controller.signal.aborted)throw Object.assign(new Error('Water painting canceled'),{name:'AbortError',code:'WATER_CANCELLED'});
    readyFrame=item;notify();
    await new Promise(resolve=>{if(controller.signal.aborted){resolve();return;}resumeReplay=resolve;});
    if(controller.signal.aborted)throw Object.assign(new Error('Water painting canceled'),{name:'AbortError',code:'WATER_CANCELLED'});
   };
   const task=replayWaterFrames(replay,{signal:controller.signal,
    async onEntry({surface:live,index}){entryIndex=index;entryAnchor=live.origin.slice();},
    async onStep({surface:live,index,action,step:at,complete}){
     const laid=entries[index]?.actions?.[action];if(!laid?.units)return;
     const units=complete?laid.units:Number.isSafeInteger(at?.path)&&Number.isSafeInteger(at?.point)?laid.paths.slice(0,at.path).reduce((n,count)=>n+count,0)+at.point+1:0;
     const count=first+Math.floor((laid.start+units)/total*(last-first));
     if(count<=currentFrame)return;
     currentFrame=count;
     const placement=entries[entryIndex],x=placement.x+live.origin[0]-entryAnchor[0]-view.x,y=placement.y+live.origin[1]-entryAnchor[1]-view.y;
     const x0=Math.max(0,-x),y0=Math.max(0,-y),x1=Math.min(live.width,view.width-x),y1=Math.min(live.height,view.height-y);
     const pixels=x1>x0&&y1>y0?await live.gpu.read({box:[x0,y0,x1,y1]}):null;
     await emit({done:false,count,x:x+x0,y:y+y0,width:x1-x0,height:y1-y0,pixels});
    }}).then(()=>{finished=true;notify();},cause=>{failure=cause;finished=true;notify();});
   const videoId=++videoSerial;
   videos.set(videoId,{
    async next(signal){
     const onAbort=()=>stop();signal?.addEventListener('abort',onAbort,{once:true});
     try{
      while(!readyFrame&&!finished&&!signal?.aborted)await new Promise(resolve=>{wakePull=resolve;});
      if(signal?.aborted){await this.close();throw Object.assign(new Error('Water painting canceled'),{name:'AbortError',code:'WATER_CANCELLED'});}
      if(readyFrame){const item=readyFrame;readyFrame=null;const resume=resumeReplay;resumeReplay=null;resume?.();return item;}
      if(failure)throw failure;
      return {done:true};
     }finally{signal?.removeEventListener('abort',onAbort);}
    },
    async close(){stop();await task;}
   });
   return {videoId};
  }
  if(op==='waterVideoNext'){
   const video=need(videos,request.videoId);
   try{const item=await video.next(jobs.get(request.id)?.signal);if(item.done){videos.delete(request.videoId);await video.close();}return item;}
   catch(error){videos.delete(request.videoId);await video.close().catch(()=>{});throw error;}
  }
  if(op==='waterVideoClose'){const video=videos.get(request.videoId);videos.delete(request.videoId);await video?.close();return {};}
  if(op==='drop'){for(const id of request.surfaceIds||[]){dropDisplay(id);surfaces.get(id)?.dispose();surfaces.delete(id);checkpoints.delete(id);runs.delete(id);displayed.delete(id);}for(const id of request.brushIds||[])brushes.delete(id);return {};}
  throw waterError('WATER_INPUT','The Water operation is not valid');
 }
 const receive=request=>{
  if(request?.operation==='cancel'){jobs.get(request.requestId)?.abort();return Promise.resolve(true);}
  if(['agent','replayAgent','sampleAgent','waterVideoOpen','waterVideoNext'].includes(request?.operation)||request?.operation==='create'&&request.waterMaterial)jobs.set(request.id,new AbortController());
  queued.add(request);
  const run=async()=>{
   queued.delete(request);const id=request?.id;
   try{
    if(!integer(id)||id<=serial)throw waterError('WATER_INPUT','The Water request is out of order');serial=id;
    if(jobs.get(id)?.signal.aborted)throw Object.assign(new Error('Water painting canceled'),{name:'AbortError',code:'WATER_CANCELLED'});
    const started=performance.now(),value=await execute(request);
    if(waterTiming.on)waterTiming.busy=(waterTiming.busy||0)+performance.now()-started;
    if(slowTest>1)await new Promise(resolve=>setTimeout(resolve,(performance.now()-started)*(slowTest-1)));
    if(jobs.get(id)?.signal.aborted)throw Object.assign(new Error('Water painting canceled'),{name:'AbortError',code:'WATER_CANCELLED'});
    postMessage({id,value},transferOf(value));
   }catch(error){
    const strokeWork=request?.operation==='batch'||['WATER_GPU_MEMORY','WATER_GPU_FAILED','WATER_DEVICE_LOST'].includes(error.code);
    for(const [sid,cp]of checkpoints){
     if(cp.error||!strokeWork)continue;
     const s=surfaces.get(sid);try{if(s)await s.endStroke(cp.value,true);}catch(restoreError){if(['WATER_GPU_MEMORY','WATER_GPU_FAILED','WATER_DEVICE_LOST'].includes(restoreError.code)){restoreError.cause??=error;error=restoreError;}}restoreBrushes(cp,brushes);
     if(s)s._dirty={x0:0,y0:0,x1:s.width-1,y1:s.height-1};
     checkpoints.set(sid,{id:cp.id,error});
    }
    const reopen=['WATER_GPU_MEMORY','WATER_GPU_FAILED','WATER_DEVICE_LOST'].includes(error.code);
    if(reopen){for(const video of videos.values())void video.close().catch(()=>{});videos.clear();for(const id of displays.keys())dropDisplay(id);for(const surface of surfaces.values())surface.dispose();surfaces.clear();brushes.clear();checkpoints.clear();runs.clear();displayed.clear();}
    postMessage({id,error:{name:error.name||'Error',code:error.code||'WATER_INPUT',message:String(error.message||error)},recoverable:!reopen&&error.recoverable!==false});
   }finally{jobs.delete(id);}
  };
  chain=chain.then(run,run);return chain;
 };
 receive.close=async()=>{closed=true;await Promise.resolve();for(const job of jobs.values())job.abort();for(const video of videos.values())await video.close().catch(()=>{});videos.clear();await chain;for(const id of displays.keys())dropDisplay(id);for(const surface of surfaces.values())surface.dispose();surfaces.clear();brushes.clear();checkpoints.clear();runs.clear();displayed.clear();};
 return receive;
}
export function createWaterWorkerClient({postMessage,terminate=()=>{}}){
 let serial=0,closed=false,failure=null,failureListener=null;const pending=new Map();
 const fail=error=>{if(failure)return;failure=error;for(const job of pending.values()){job.cleanup?.();job.reject(error);}pending.clear();failureListener?.(error);};
 return {
  watchFailure(listener){failureListener=listener;if(failure)listener(failure);},
  request(operation,payload={},transfer=[],onProgress=null,{signal}={}){
   if(failure)return Promise.reject(failure);
   if(closed)return Promise.reject(new Error('Water is closed'));
   if(signal?.aborted)return Promise.reject(Object.assign(new Error('Water painting canceled'),{name:'AbortError'}));
   const id=++serial;return new Promise((resolve,reject)=>{
    const abort=()=>postMessage({operation:'cancel',requestId:id}),cleanup=()=>signal?.removeEventListener('abort',abort);
    pending.set(id,{resolve,reject,onProgress,cleanup,abort});signal?.addEventListener('abort',abort,{once:true});
    try{postMessage({...payload,id,operation,progress:typeof onProgress==='function'},transfer);}catch(error){pending.delete(id);cleanup();reject(error);}
   });
  },
  receive(message){if(closed)return false;if(message?.failure){fail(Object.assign(new Error(message.failure.message),message.failure));return true;}const job=pending.get(message?.id);if(!job)return false;if(message.progress){job.onProgress?.(message.value);return true;}pending.delete(message.id);job.cleanup?.();if(message.error)job.reject(Object.assign(new Error(message.error.message),message.error,{recoverable:message.recoverable===true}));else job.resolve(message.value);return true;},
  fail,async close(){closed=true;failureListener=null;for(const job of pending.values())job.abort?.();fail(new Error('Water is closed'));await terminate();}
 };
}
export function createLocalWaterClient(){
 let client;const deliver=(fn,message,transfer=[])=>{const value=structuredClone(message,transfer.length?{transfer}:undefined);queueMicrotask(()=>fn(value));};
 const receive=createWaterWorker({postMessage:(m,t)=>deliver(value=>client.receive(value),m,t)});
 client=createWaterWorkerClient({postMessage:(m,t)=>deliver(value=>receive(value),m,t),terminate:()=>receive.close()});return client;
}
export function installWaterWorker(scope=globalThis){if(typeof scope.document!=='undefined')throw new Error('Water needs a dedicated worker');const receive=createWaterWorker({postMessage:(m,t)=>scope.postMessage(m,t)});scope.onmessage=({data})=>receive(data);}
