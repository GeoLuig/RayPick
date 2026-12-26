import {compareCaptureState} from './capture-state.mjs';
import {scanProfile} from './profile-scan.mjs';
import {ray,dot,sub,mul,slabOpacity,atDepth} from './ray-math.mjs';
import {GpuProfile,signature,sceneDepth,sceneDepthRange} from './gpu-inspect.mjs';
import {cpuProfile} from './cpu-profile.mjs';
import {rayPoint} from './opacity-data.mjs';
import {isLod,settleLod,prepareLod,lodSnapshot} from './lod.mjs';
const arr=v=>[v.x,v.y,v.z];
export function freezeRay(ctx,u,v,group,scale,coarse){
 const viewer=ctx.state.viewer,c=viewer.metrology.global.camera.camera;
 if(!viewer.app.graphicsDevice.isWebGPU||c.projection!==0||viewer.app.xr?.active||viewer.app.scene.gsplat.fisheye>0||viewer.metrology.global.quality.stochastic)throw Error('This opacity experiment requires sorted WebGPU perspective rendering. Other paths are NOT TESTED.');
 const entity=viewer.app.root.findOne(n=>!!n.gsplat),data=entity.gsplat.resource?.gsplatData;
 if(!['GSplatData','GSplatCompressedData','GSplatSogData'].includes(data?.constructor.name)&&!entity.gsplat.resource?.octree)throw Error('Unsupported Gaussian resource.');
 if(!(scale>0&&Number.isFinite(scale)))throw Error('Enter a positive metres-per-source-unit scale.');
 const r=ray(viewer,u,v),b=entity.gsplat.resource.aabb;
 return {group,u,v,frame:ctx.state.frame??null,clickedUtc:new Date().toISOString(),ray:r,cameraWorld:r.origin.slice(),cameraSource:ctx.toSource(r.origin),sourceBounds:b?{min:arr(b.center).map((x,i)=>x-arr(b.halfExtents)[i]+(ctx.state.frame?.origin[i]??0)),max:arr(b.center).map((x,i)=>x+arr(b.halfExtents)[i]+(ctx.state.frame?.origin[i]??0))}:null,snapshot:signature(viewer),scale,coarse,inputEnabled:viewer.state.inputEnabled,capture:!!viewer.metrology.viewer.metrologyCapture,resourceType:data?.constructor.name||'GSplatOctreeResource'};
}
export async function captureOpacity(ctx,lock,assets,id,color,{prePickerWorld,limitDepth=null,limitMethod=null,reuseProjection=true}={}){
 const started=performance.now(),v=ctx.state.viewer,L=lock,trace={id,color,scene:{...ctx.state.current},scale:L.scale,metricScaleStatus:'ASSUMED - not validated',lock:L,cameraWorld:L.cameraWorld.slice(),cameraSource:L.cameraSource.slice(),sourceBounds:L.sourceBounds,samples:[],checks:{},visible:true};let gpu;
 const T=trace.timing={};const timed=async(k,fn)=>{const t=performance.now();try{return await fn()}finally{T[k]=(T[k]||0)+performance.now()-t}};
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),check=()=>{if(ctx.state.cancel)throw Error('Opacity capture cancelled.');};
 try{
  trace.checks.baselineCode=assets.identical?'PASS':'FAIL';trace.cameraChecks={beforeProfile:compareCaptureState(L.snapshot,signature(v))};trace.checks.fixedCameraLodPixel=trace.cameraChecks.beforeProfile.status;if(Object.values(trace.checks).includes('FAIL'))throw Error(trace.checks.baselineCode==='FAIL'?'Viewer baseline checksum mismatch.':trace.cameraChecks.beforeProfile.reason);
  const picked=L.activeMethods?.includes('Picker')?(prePickerWorld!==undefined?(prePickerWorld?{x:prePickerWorld[0],y:prePickerWorld[1],z:prePickerWorld[2]}:null):await timed('picker',()=>v.metrology.picker.pick(L.u,L.v))):null;trace.baselineBefore=picked?arr(picked):null;
  const forward=arr(v.metrology.global.camera.forward),cos=dot(L.ray.direction,forward);
  trace.mouseRay=L.ray;trace.cameraAxes=L.cameraAxes;trace.cameraOrientation=L.cameraOrientation;trace.activeMethods=L.activeMethods;trace.activeFunctions=L.activeFunctions;trace.lod={quality:L.snapshot.quality,residentSplats:L.snapshot.resident,resource:L.snapshot.resource,resourceType:L.resourceType,dynamicLod:'NOT SUPPORTED'};trace.cpu=await timed('cpuProfile',()=>cpuProfile(v,L.u,L.v,cos,()=>ctx.state.cancel));check();
  if(trace.baselineBefore){const delta=sub(trace.baselineBefore,L.ray.origin);trace.Dpick=dot(delta,forward)/cos;trace.pickerRadialDistance=Math.hypot(...delta);trace.pickerOffRayDistance=Math.hypot(...sub(delta,mul(L.ray.direction,dot(delta,L.ray.direction))));trace.pickerSourceXYZ=ctx.toSource(trace.baselineBefore);trace.pickRaySource=ctx.toSource(rayPoint(L.ray,trace.Dpick));}
  const bounds=sceneDepthRange(v,L.ray,forward),legacy=L.profileMode==='legacy',near=legacy?L.snapshot.near/cos:bounds.near,far=legacy?L.snapshot.far/cos:Math.min(bounds.far,Number.isFinite(limitDepth)&&limitDepth>0&&2*limitDepth>near?2*limitDepth:bounds.far),last=legacy?Math.min(far,Math.max(near*2,sceneDepth(v,L.ray)*1.1,trace.Dpick||0)):far;trace.domain=[near,far];trace.scanRange={limitMethod,anchorDepth:limitDepth,multiplier:2,boundsDomain:[bounds.near,bounds.far],scannedDomain:[near,far],truncated:far<bounds.far,unanalysedInterval:far<bounds.far?[far,bounds.far]:null};trace.cameraDomain=[L.snapshot.near/cos,L.snapshot.far/cos];trace.sceneDepthBounds=bounds;
  gpu=new GpuProfile(v,L.u,L.v,assets.shader,assets.hybrid,{scissor:!legacy,reuseProjection:!legacy&&reuseProjection});trace.rayDirectionError=Math.hypot(...sub(gpu.sampleRay.direction,L.ray.direction));trace.rayPixelError=gpu.pixelRayError;trace.rayPixelTolerance=.001;trace.checks.sameRay=Number.isFinite(gpu.pixelRayError)&&gpu.pixelRayError<=trace.rayPixelTolerance?'PASS':'FAIL';if(trace.checks.sameRay==='FAIL')throw Error('Diagnostic pixel/ray alignment failed: '+gpu.pixelRayError.toExponential(3)+' px (limit 0.001 px). Capture rejected.');
  const sample=async depth=>{check();ctx.progress(id+' · opacity sample '+(gpu.frames+1));const s=await gpu.sample(depth,cos);trace.samples.push(s);return s;};
  if(isLod(v))trace.diagnosticLod=await timed('lodDiagnostic',()=>settleLod(v,gpu.node,{cancelled:()=>ctx.state.cancel,progress:ctx.progress}));
  const batchSample=legacy?null:async depths=>{check();ctx.progress(id+' · opacity batch '+depths.length+' samples');return gpu.sampleMany(depths,cos);};
  const grid=Array.from({length:L.coarse},(_,i)=>near+(last-near)*i/(L.coarse-1));grid.push(far);if(Number.isFinite(trace.Dpick))grid.push(Math.max(near,Math.min(far,trace.Dpick)));
  if(trace.cpu.events){const e=trace.cpu.events,n=Math.min(L.profileMode==='legacy'?96:24,e.length);for(let i=0;i<n;i++)grid.push(e[Math.floor(i*(e.length-1)/Math.max(1,n-1))].depth);}
  const scanStart=performance.now();const scan=await scanProfile({sample,batchSample,near,far,last,coarse:L.coarse,extra:grid.slice(L.coarse+1),step:L.profileStep||.01,budget:L.profileBudget||1024,adaptive:L.profileMode!=='legacy',dense:L.profileMode==='dense',check});
  T.scanWall=performance.now()-scanStart;trace.samples=scan.samples;trace.D30=scan.D30;trace.D30Bracket=scan.D30Bracket;trace.sampling=scan.sampling;trace.checks.samplingResolution=scan.sampling.unresolvedIntervals.length?'FAIL':'PASS';
  trace.numericBracketWidth=scan.D30Bracket?(scan.D30Bracket[1]-scan.D30Bracket[0])*L.scale:null;
  if(Number.isFinite(trace.D30))trace.d30Source=ctx.toSource(rayPoint(L.ray,trace.D30));  trace.samples.sort((a,b)=>a.depth-b.depth);let previous=0,min=0;for(const s of trace.samples){s.increment=s.alpha-previous;min=Math.min(min,s.increment);s.slab=s.increment < -1e-12?null:slabOpacity(previous,s.alpha);previous=s.alpha;}
  trace.Apick=Number.isFinite(trace.Dpick)?trace.samples.find(s=>Math.abs(s.depth-trace.Dpick)<1e-10)?.alpha??null:null;trace.deltaD=Number.isFinite(trace.Dpick)&&Number.isFinite(trace.D30)?trace.Dpick-trace.D30:null;trace.deltaA=Number.isFinite(trace.Apick)?trace.Apick-.3:null;
  trace.checks.monotone=min>=-1e-12?'PASS':'FAIL';trace.checks.cpuIndividualAlpha=trace.cpu.status;
  if(trace.cpu.events){trace.cpu.Apick=Number.isFinite(trace.Dpick)?atDepth(trace.cpu.events,trace.Dpick):null;trace.cpu.D30=trace.cpu.events.find(e=>e.cumulative>=.3)?.depth??null;trace.cpuGpuTotalDifference=atDepth(trace.cpu.events,trace.samples.at(-1).depth)-trace.samples.at(-1).alpha;trace.checks.cpuVsGpuTotal=Math.abs(trace.cpuGpuTotalDifference)<=.03?'PASS':'FAIL';}
  trace.guardSamples=[];if(!legacy){trace.guardSamples.push(await gpu.sample(trace.cameraDomain[0],cos),await gpu.sample(trace.cameraDomain[1],cos));trace.checks.boundsPreserveOpacity=trace.scanRange.truncated?'NOT TESTED - range intentionally truncated at 2×'+limitMethod:Math.abs(trace.guardSamples[1].alpha-trace.samples.at(-1).alpha)<=1/255&&trace.samples[0].alpha<=1/255?'PASS':'FAIL';}trace.gpuFrames=gpu.frames;Object.assign(T,gpu.times);trace.events=gpu.events;trace.projectionCache=gpu.projectionCache?.stats||{active:false};gpu.destroy();gpu=null;v.app.render();
  if(isLod(v))await timed('lodRestore',()=>prepareLod(v,{progress:ctx.progress}));
  const after=L.activeMethods?.includes('Picker')?await timed('picker',()=>v.metrology.picker.pick(L.u,L.v)):null;trace.baselineAfter=after?arr(after):null;trace.checks.pickerUnchanged=same(trace.baselineBefore,trace.baselineAfter)?'PASS':'FAIL';
  if(ctx.state.referenceVerified()&&L.activeFunctions?.inspector){if(trace.pickerSourceXYZ)trace.referenceAtPick=await ctx.api('reference',{xyz:trace.pickerSourceXYZ});if(trace.d30Source)trace.referenceAtD30=await ctx.api('reference',{xyz:trace.d30Source});}
  trace.checks.validatedAccuracy='NOT TESTED';trace.alphaResolution=1/255;trace.threshold=.3;trace.definition='raster alpha filtered by Gaussian-centre depth; not volumetric integration';
 }catch(error){trace.error=error.message;trace.checks.completed='FAIL';}
 finally{trace.projectionCache=trace.projectionCache||gpu?.projectionCache?.stats||{active:false};gpu?.destroy();trace.cameraChecks=trace.cameraChecks||{};trace.cameraChecks.afterProfile=compareCaptureState(L.snapshot,signature(v));trace.checks.cameraRestored=trace.cameraChecks.afterProfile.status;trace.durationMs=performance.now()-started;trace.status=Object.values(trace.checks).includes('FAIL')?'FAIL':'PASS';}
 return trace;
}
