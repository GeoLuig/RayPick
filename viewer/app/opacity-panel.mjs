import {captureOpacity as captureInspect} from './capture-inspect.mjs';
import {classifySurface} from './surface-pick.mjs';
import {compareCaptureState} from './capture-state.mjs';
import {rayDerivativeSvg} from './derivative-chart.mjs';
import {installRayLayout} from './ray-layout.mjs';
import {prepareLod,lodSnapshot,isLod} from './lod.mjs';
import {freezeRay,captureOpacity} from './opacity-capture.mjs';
import {OpacityChart,chartSvg} from './opacity-chart.mjs';
import {acquisitionPoints,sourcePoints,pointsCsv,samplesCsv,pointColors} from './opacity-data.mjs';
import {exportDxf} from './geometry.mjs';
import {project} from './math.mjs';
import {signature} from './gpu-profile.mjs';
import {clickBundleFiles,zipFiles} from './click-bundle.mjs';
import {newDataset,appendExperiment,deriveProfile,depthMarkers,summarizeMeasurements,pointDepth} from './science.mjs';
import {sceneEvidence} from './scene-evidence.mjs';
const $=id=>document.getElementById(id),colors=['#50d2ff','#ffa27a','#8ee58c','#dca8ff'];
function download(text,name,type){const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
async function sha(path){const data=await(await fetch(path)).arrayBuffer();return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');}
export function installOpacityPanel(ctx){
 const op={enabled:false,locked:null,traces:[],activeId:null,nextId:1,nextGroup:1,pointer:null,previousMeasure:true,logs:[],excluded:new Set(),compare:false,preparing:false};
 const active=()=>op.traces.find(t=>t.id===op.activeId)||op.traces.at(-1),selected=()=>op.compare?op.traces.filter(t=>t.visible!==false):(active()?[active()]:[]);
 const chart=new OpacityChart(selected);op.chart=chart;
 op.dataset=newDataset(crypto.randomUUID());
 const storeReady=ctx.api?ctx.api('recorder').then(saved=>{op.dataset.experiments=saved.experiments||[];$('opStoreStatus').textContent='Persistent records: '+op.dataset.experiments.length+' · Clear graphs keeps the archive.';}).catch(e=>{$('opStoreStatus').textContent='Persistence unavailable: '+e.message;op.persistenceError=e.message;}):Promise.resolve();
 const ready=Promise.all([fetch('/diagnostic-gsplat.wgsl').then(r=>r.text()),fetch('/diagnostic-hybrid.wgsl').then(r=>r.text()),fetch('/baseline-reference.json').then(r=>r.json()),sha('/vendor/viewer.mjs'),sha('/vendor/viewer-original.mjs')]).then(([shader,hybrid,ref,a,b])=>({shader,hybrid,identical:a===ref.viewerSha256&&b===ref.originalViewerSha256,viewerSha256:a,originalSha256:b}));ready.catch(e=>status(e.message));
 op.inspectPixel=async(u,v,cancelled)=>{
    const assets=await ready, ctx2={...ctx,state:Object.create(ctx.state),progress:()=>{}};
    Object.defineProperty(ctx2.state,'cancel',{get:cancelled});
    const lock=freezeRay(ctx2,u,v,'RayInspector',1,24);
    Object.assign(lock,{profileStep:Number($('opProfileStep').value)||.01,profileBudget:1024,activeMethods:['Picker'],activeFunctions:{inspector:false}});
    return captureInspect(ctx2,lock,assets,'RayInspector','#fff');
 };
 function status(message){$('opStatus').textContent=message;ctx.message?.('Ray opacity · '+message);}
 function sync(){
  const busy=ctx.state.busy||op.preparing;
  $('opacityButton').setAttribute('aria-pressed',String(op.enabled));
  for(const id of ['opRepeat','opNew','opClear','opScale','opSamples','opSvg','opPng','opSamplesCsv','opPointsCsv','opPointsDxf','opEvidence','opBundle','opSaveDataset','opNewDataset','opRestoreDataset','opProfileStep','opDerivativeStep','opProfileMode','opBudget','opLimitMode','opFullRange'])$(id).disabled=busy;
  $('opBundle').disabled=busy||!active();$('opEvidence').disabled=busy||!active();
  $('opRepeat').disabled=busy||!op.locked;$('opFullRange').disabled=busy||!op.locked;for(const id of ['opScale','opSamples','opProfileStep','opDerivativeStep','opProfileMode','opBudget','opLimitMode'])$(id).disabled=busy||!!op.locked;$('opCancel').hidden=!busy;
 }
 function release(){const v=ctx.state.viewer;if(op.locked&&v){v.state.inputEnabled=op.locked.inputEnabled;v.metrology.viewer.metrologyCapture=op.locked.capture;v.app.renderNextFrame=true;}op.locked=null;ctx.resetInspection?.();$('viewer').classList.remove('opacity-locked');ctx.controls();sync();}
 function enable(on){
  if(ctx.state.busy||op.preparing)return;if(on&&ctx.state.drawing){ctx.message('Finish the drawing before enabling Ray opacity.');return;}
  if(on){ctx.state.ortho?.enable(false);if(ctx.state.selectMode)ctx.state.setSelectMode(false);op.previousMeasure=$('picker').getAttribute('aria-pressed')==='true';$('picker').setAttribute('aria-pressed','false');$('opacityPanel').hidden=false;}
  else{release();$('picker').setAttribute('aria-pressed',String(op.previousMeasure));op.pointer=null;}
  op.enabled=on;if(ctx.state.viewer)ctx.state.viewer.metrology.global.metrologyMeasurement=on||ctx.state.selectMode||$('picker').getAttribute('aria-pressed')==='true';sync();indicators();status(on?'Ray opacity ACTIVE. Click the model to start a curve. Each new click creates a new ray.':'Ray opacity OFF.');
 }
 function clearGraphs(){if(ctx.state.busy)return;op.compare=false;$('opCompare').setAttribute('aria-pressed','false');release();op.traces=[];op.activeId=null;op.logs=[];op.pointer=null;op.excluded.clear();chart.range=[0,1];chart.limit=2;render();status('Graphs and diagnostic points cleared. Click a new pixel. Metrology points are retained.');}
 async function click(x,y){
  if(!op.enabled)return;if(ctx.state.busy||op.preparing){status('Capture in progress. Wait or use Cancel scan.');return;}if(op.locked)release();
  ctx.resetInspection?.();
  const v=ctx.state.viewer,c=v.metrology.global.camera,prior={input:v.state.inputEnabled,capture:!!v.metrology.viewer.metrologyCapture},position=c.getLocalPosition().clone(),rotation=c.getLocalRotation().clone(),rect=v.app.graphicsDevice.canvas.getBoundingClientRect(),width=v.app.graphicsDevice.width,height=v.app.graphicsDevice.height,clickedUtc=new Date().toISOString();
  v.state.inputEnabled=false;v.metrology.viewer.metrologyCapture=true;op.preparing=true;ctx.state.rayPreparing=true;ctx.state.cancel=false;ctx.controls();
  try{await ctx.waitPreview?.();if(v!==ctx.state.viewer)throw Error('Scene changed while preparing capture.');c.setLocalPosition(position);c.setLocalRotation(rotation);await prepareLod(v,{progress:status,cancelled:()=>ctx.state.cancel});if(ctx.state.cancel)throw Error('Capture cancelled.');if(width!==v.app.graphicsDevice.width||height!==v.app.graphicsDevice.height)throw Error('Viewport resized while preparing capture. Click again.');
   const profileStep=Number($('opProfileStep').value),derivativeStep=Number($('opDerivativeStep').value);if(!(profileStep>0&&derivativeStep>0))throw Error('Sampling and derivative steps must be positive.');op.locked=freezeRay(ctx,x/rect.width,y/rect.height,'G'+op.nextGroup++,Number($('opScale').value),Number($('opSamples').value));const q=c.getRotation();Object.assign(op.locked,{inputEnabled:prior.input,capture:prior.capture,clickedUtc,cameraFrozenUtc:new Date().toISOString(),activeMethods:ctx.state.methods.filter(m=>m==='Picker'||m==='Complete'),activeFunctions:{inspector:$('inspector').getAttribute('aria-pressed')==='true',ring:$('ring').getAttribute('aria-pressed')==='true'},cameraAxes:{forward:[c.forward.x,c.forward.y,c.forward.z],up:[c.up.x,c.up.y,c.up.z],right:[c.right.x,c.right.y,c.right.z]},cameraOrientation:{quaternion:[q.x,q.y,q.z,q.w],convention:'PlayCanvas world quaternion xyzw'},clickedPixel:{css:[x,y],normalised:[x/rect.width,y/rect.height],deviceContinuous:[x/rect.width*width,y/rect.height*height],pickerQuantization:'native picker unchanged'},profileMode:$('opProfileMode').value,limitMode:$('opLimitMode').value,profileStep,profileBudget:Number($('opBudget').value)||1024,derivativeStep,upAxis:ctx.state.upAxis});$('viewer').classList.add('opacity-locked');
  }catch(e){release();v.state.inputEnabled=prior.input;v.metrology.viewer.metrologyCapture=prior.capture;status(e.message);return;}
  finally{op.preparing=false;ctx.state.rayPreparing=false;ctx.controls();}
  await capture();
 }

 async function capture(){if(!op.locked||ctx.state.busy)return;return ctx.run(async()=>{let trace;try{
  status('Click accepted. Preparing opacity scan…');await storeReady;await ctx.waitPreview?.();const started=performance.now(),assets=await ready,id='E-'+crypto.randomUUID(),seed={id,capturedUtc:new Date().toISOString(),scene:{...ctx.state.current},lock:op.locked,checks:{}},screenshots={};
  try{screenshots.originalClick=sceneEvidence(ctx,seed);}catch(e){screenshots.originalClick={status:'FAIL',error:e.message};}
  op.compare=false;$('opCompare').setAttribute('aria-pressed','false');
  trace={...seed,color:colors[op.traces.length%colors.length],visible:true,samples:[],scale:op.locked.scale,cameraWorld:op.locked.cameraWorld,cameraSource:op.locked.cameraSource,mouseRay:op.locked.ray,cameraAxes:op.locked.cameraAxes,activeMethods:op.locked.activeMethods.slice(),activeFunctions:op.locked.activeFunctions,methodColors:{Picker:ctx.state.colors.Picker,Complete:ctx.state.colors.Complete},measurements:{points:[],failures:[],status:op.locked.activeMethods.length?'CALCULATING':'DISABLED'},capturePhase:'ACTIVE_METHODS',status:'IN PROGRESS'};
  trace.inspectorPreviewAtClick=ctx.state.hover?structuredClone(ctx.state.hover):null;trace.referenceCloud=ctx.state.reference?structuredClone(ctx.state.reference):null;op.traces.push(trace);op.activeId=id;render();
  const before=signature(ctx.state.viewer);status('Acquiring active methods: '+(trace.activeMethods.join(', ')||'none'));
  if(trace.activeMethods.length&&ctx.measureClick)try{trace.measurements=await ctx.measureClick(op.locked.u*ctx.state.viewer.app.graphicsDevice.canvas.getBoundingClientRect().width,op.locked.v*ctx.state.viewer.app.graphicsDevice.canvas.getBoundingClientRect().height,{});trace.measurements.status=trace.measurements.failures.length?'FAIL':'PASS';}catch(e){trace.measurements={points:[],failures:[{method:'active methods',status:'FAIL',error:e.message}],status:'FAIL'};}
  await prepareLod(ctx.state.viewer,{progress:status,cancelled:()=>ctx.state.cancel});const after=signature(ctx.state.viewer),picker=trace.measurements.points.find(p=>p.method==='Picker'),auto=trace.measurements.points.find(p=>p.method==='Complete');
  if(picker){trace.pickerSourceXYZ=picker.xyz;trace.referenceAtPick=picker.reference;}
  let anchor=picker?pointDepth(trace,picker.xyz):auto?pointDepth(trace,auto.xyz):null;render();
  const profile=await captureOpacity({...ctx,progress:status},op.locked,assets,id,trace.color,{prePickerWorld:picker?(picker.world||ctx.toWorld(picker.xyz)):null,limitDepth:op.locked.limitMode==='full'?null:anchor?.depth,limitMethod:picker?'Picker':auto?'AutoTriangulate':null});
  Object.assign(trace,profile);trace.cameraBeforeMethods=before;trace.cameraAfterMethods=after;trace.cameraChecks=trace.cameraChecks||{};trace.cameraChecks.afterMethods=compareCaptureState(before,after);trace.checks.activeMethodsRestore=trace.cameraChecks.afterMethods.status;trace.capturePhase='OPACITY_COMPLETED';
  trace.lod=lodSnapshot(ctx.state.viewer);trace.datasetId=op.dataset.id;trace.provenance={recorder:'0.5.5',viewerSha256:assets.viewerSha256,originalViewerSha256:assets.originalSha256,autoTriangulate:'unchanged Normal images 10/20/30 -> Orbit -> joint final',independenceGate:'Algorithms isolated; see local qualification report'};trace.provenance.autoTriangulateSourceSha256=await sha('/acquisition.mjs');trace.screenshots=screenshots;trace.opacityStatus=profile.status;
  trace.durationWithMethodsMs=performance.now()-started;trace.checks.activeMethodsResults=trace.measurements.status;trace.status=Object.values(trace.checks).includes('FAIL')?'FAIL':trace.opacityStatus;trace.capturePhase='COMPLETED';
  trace.contributionAvailability={cpu:trace.cpu?.status||'NOT AVAILABLE',gpuIndividual:'NOT AVAILABLE - cumulative GPU raster measurement only',definition:trace.cpu?.definition||trace.error};trace.analysis=deriveProfile(trace.samples,op.locked.derivativeStep);trace.surfacePick=classifySurface(trace);
  if(trace.surfacePick.status==='CANDIDATE'){
   const d=trace.surfacePick.depth;
   const world=trace.mouseRay.origin.map((v,i)=>v+d*trace.mouseRay.direction[i]);
   trace.surfacePick.xyz=ctx.toSource(world);
   if(ctx.state.referenceVerified()&&trace.activeFunctions?.inspector){
    try{trace.surfacePick.nearest=await ctx.api('reference',{xyz:trace.surfacePick.xyz});}
    catch(error){trace.surfacePick.referenceError=error.message;}
   }
  }
  trace.markers=depthMarkers(trace);trace.methodResults=summarizeMeasurements(trace);trace.referenceSurfaceIntersection={status:'NOT ESTIMATED / NOT VALIDATED',reason:'Only NN available; no certified reference surface'};
  try{trace.screenshots.identifiedPoints=sceneEvidence(ctx,trace,true);}catch(e){trace.screenshots.identifiedPoints={status:'FAIL',error:e.message};}
  trace.lock=structuredClone(trace.lock);trace.derivativeSvgs={first:rayDerivativeSvg([trace],chart.range,1),second:rayDerivativeSvg([trace],chart.range,2)};trace.graphSvg=chartSvg([trace],[0,Math.max(1,...trace.samples.map(s=>s.depth*trace.scale))]);appendExperiment(op.dataset,trace);
  try{const saved=await ctx.api('recorder',trace);$('opStoreStatus').textContent='Saved automatically: '+trace.id+' · archive '+op.dataset.experiments.length+' records';trace.persistence={status:'SAVED',path:saved.path};}catch(e){trace.persistence={status:'FAIL',error:e.message};$('opStoreStatus').textContent='NOT SAVED TO DISK: '+e.message+' · export the dataset now.';}
  op.logs.push({utc:new Date().toISOString(),type:'CAPTURE',id:trace.id,status:trace.status,activeMethods:trace.measurements.status});chart.focusSurface();render();const empty=trace.samples.length&&trace.samples.every(s=>s.alpha===0);status(trace.error||(empty?'No opacity detected on this ray (A=0). Click another model pixel.':trace.id+(trace.scanRange?.truncated?' · range ends at 2×'+trace.scanRange.limitMethod+'; beyond NOT ANALYSED':'')+' · opacity '+trace.opacityStatus+' · active methods '+trace.measurements.status+' · click a new pixel for a new curve, or Capture same ray to repeat.'));return trace;
 }catch(e){if(trace){trace.status='FAIL';trace.error=e.message;trace.capturePhase='FAILED';render();}status(e.message);throw e;}finally{$('opacityPanel').hidden=false;}});}
 function render(){
  const trace=active(),digits=ctx.digits(),f=v=>Number.isFinite(v)?v.toFixed(digits):'n/a',xyz=p=>p?p.map(f).join('  '):'not available';
  $('opCoordinates').textContent=trace?'Scene '+trace.scene.name+'\nAcquisition '+trace.id+' · '+trace.status+'\n'+(trace.scanRange?.truncated?'Range ends at 2×'+trace.scanRange.limitMethod+'; beyond NOT ANALYSED. Use Rescan full scene range.':'Scene bounds / camera range'):'Click a viewport pixel to create a new acquisition.';
  $('opNumbers').textContent=trace?'A(Dpick) '+f(trace.Apick)+' · Dpick '+f(trace.Dpick)+'\nD30 '+f(trace.D30)+' · ΔD '+f(trace.deltaD)+' · ΔA '+f(trace.deltaA)+'\nRaster diagnostic only · scale '+trace.scale+' m/unit is unverified.':'';
  const pick=trace?.surfacePick;
  if(pick)$('opNumbers').textContent+='\nSurface picker · '+pick.status+' · '+(pick.shape||'')+
   (pick.xyz?' · D '+f(pick.depth)+' · XYZ '+xyz(pick.xyz):'')+
   (pick.bracket?' · sampling ±'+f(pick.halfBracket)+' · transition width '+f(pick.transitionWidth):'');
  $('opBounds').textContent=trace?.sourceBounds?'Source GS bounds (renderer):\nmin '+xyz(trace.sourceBounds.min)+'\nmax '+xyz(trace.sourceBounds.max)+'\nCamera/source conversion uses the current import transform, including Y/Z-up.':'';
  $('opTraceList').replaceChildren();for(const t of op.traces){const row=document.createElement('div');row.className='op-trace'+(t===trace?' active':'');const include=document.createElement('input');include.type='checkbox';include.checked=t.visible;include.title='Include this capture in graph and point exports';include.onchange=()=>{t.visible=include.checked;chart.draw();renderPoints();};const button=document.createElement('button');button.textContent='Acquisition '+(op.traces.indexOf(t)+1)+' · '+t.status+' · Ray '+(t.opacityStatus||'n/a')+' / Methods '+(t.measurements?.status||'n/a');button.title=t.id+' · '+(t.error||Object.entries(t.checks||{}).filter(([k,v])=>v==='FAIL').map(([k])=>k).join(', ')||t.scene.name);button.style.color=t.color;button.onclick=()=>{op.activeId=t.id;if(op.locked&&op.locked.group!==t.lock.group)release();chart.focusSurface();render();};row.append(include,button);$('opTraceList').append(row);}
  if(op.enabled&&trace)ctx.showRayInspection?.(trace);
  renderPoints();chart.draw();indicators();sync();
 }
 function renderPoints(){const table=document.createElement('table'),head=document.createElement('tr');for(const label of ['Point type','Status','X source','Y source','Z source','Ray depth','Nearest E57 distance']){const cell=document.createElement('th');cell.textContent=label;head.append(cell);}table.append(head);for(const t of selected())for(const p of acquisitionPoints(t)){const row=document.createElement('tr');row.dataset.kind=p.kind;row.style.color=p.color;const d=p.xyz?pointDepth(t,p.xyz):null;for(const value of [(op.compare?t.id+' · ':'')+p.label,p.status,...(p.xyz||[null,null,null]),d?.depth,({OPACITY_PICKER_RAW:t.referenceAtPick?.distance,MEASURE_COMPLETE:t.measurements?.points?.find(point=>point.method==="Complete")?.reference?.distance})[p.kind]]){const cell=document.createElement('td');cell.textContent=typeof value==='number'?value.toFixed(ctx.digits()):value??'—';row.append(cell);}table.append(row);}$('opPointRows').replaceChildren(table);}
 function indicators(){
  const canvas=$('opacityMarkers');canvas.width=innerWidth;canvas.height=innerHeight;const draw=canvas.getContext('2d');if(!ctx.state.viewer?.state.loaded)return;
  const camera=ctx.camera(),r=ctx.state.viewer.app.graphicsDevice.canvas.getBoundingClientRect();
  const screen=source=>{const q=project(camera,ctx.toWorld(source));return [r.left+(q[0]+.5)*r.width/camera.w,r.top+(q[1]+.5)*r.height/camera.h,q[2]];};
  for(const trace of selected().filter(t=>t.scene.id===ctx.state.current?.id))for(const [index,p] of sourcePoints(trace).filter(p=>['OPACITY_PICKER_RAW','MEASURE_COMPLETE','OPACITY_REFERENCE','REFERENCE_COMPLETE','OPACITY_D30','OPACITY_SURFACE'].includes(p.method)).entries()){const [x,y,z]=screen(p.xyz);if(z<=0)continue;draw.strokeStyle=p.color;draw.lineWidth=2;draw.setLineDash(p.markerKind==='nearest-neighbour'?[4,3]:[]);draw.beginPath();draw.arc(x,y,6+index*1.5,0,Math.PI*2);draw.stroke();draw.setLineDash([]);draw.font='12px Arial';draw.fillStyle=p.color;draw.fillText(p.label.replace('Point cloud Reference for ','Ref. '),x+12,y-9-index*15);}
  const p=op.locked?[r.left+op.locked.u*r.width,r.top+op.locked.v*r.height]:op.enabled&&op.pointer?[r.left+op.pointer[0],r.top+op.pointer[1]]:null;
  if(p){draw.strokeStyle='#fff';draw.lineWidth=2;draw.beginPath();draw.moveTo(p[0]-12,p[1]);draw.lineTo(p[0]+12,p[1]);draw.moveTo(p[0],p[1]-12);draw.lineTo(p[0],p[1]+12);draw.stroke();draw.beginPath();draw.arc(p[0],p[1],8,0,Math.PI*2);draw.stroke();draw.fillStyle='#fff';draw.font='11px Arial';draw.fillText(op.locked?'clicked pixel':'click to sample XYZ',p[0]+15,p[1]+4);}
 }
 $('opFullRange').onclick=()=>{if(op.locked&&!ctx.state.busy){op.locked.limitMode='full';capture();}};
 $('opCompare').onclick=()=>{op.compare=!op.compare;$('opCompare').setAttribute('aria-pressed',String(op.compare));chart.focusSurface();render();};
 $('opacityButton').onclick=()=>enable(!op.enabled);$('opHide').onclick=()=>{$('opacityPanel').hidden=true;};$('opRepeat').onclick=capture;$('opClear').onclick=clearGraphs;$('opNew').onclick=()=>{if(!ctx.state.busy){release();status('Unlocked. Click a new pixel; previous curves remain until Clear graphs.');}};$('opCancel').onclick=()=>{ctx.state.cancel=true;};
 $('opSvg').onclick=()=>download(chart.svg(),'SPLATWORKS-opacity-graph.svg','image/svg+xml');
 $('opSaveDataset').onclick=()=>download(JSON.stringify(op.dataset,null,2),'GS-experiments-'+op.dataset.id+'.gsexp','application/json');
 $('opOpenDataset').onclick=()=>window.open('/offline.html','_blank');
 $('opRestoreDataset').onclick=()=>{release();op.traces=op.dataset.experiments.slice();op.activeId=op.traces.at(-1)?.id;chart.focusSurface();render();};
 $('opNewDataset').onclick=()=>{if(ctx.state.busy)return;clearGraphs();op.dataset=newDataset(crypto.randomUUID());$('opStoreStatus').textContent='New dataset; earlier experiments remain in the local archive and exported files.';};
 $('opEvidence').onclick=()=>{const t=active();if(!t)return;const dataset=newDataset(t.id);appendExperiment(dataset,t);download(JSON.stringify(dataset,null,2),t.id+'.gsexp','application/json');};
 $('opBundle').onclick=()=>{try{const trace=active();if(!trace)return;download(zipFiles(clickBundleFiles(trace,chart.range)),'SPLATWORKS-'+trace.id+'-click.zip','application/zip');status('Saved '+trace.id+' bundle: graph + camera + active method points + available nearest reference points.');}catch(e){status('Save click bundle: '+e.message);}};
 $('opPng').onclick=async()=>{try{const text=chart.svg(),url=URL.createObjectURL(new Blob([text],{type:'image/svg+xml'})),image=new Image();try{image.src=url;await image.decode();const canvas=document.createElement('canvas');canvas.width=1360;canvas.height=700;canvas.getContext('2d').drawImage(image,0,0,1360,700);const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='SPLATWORKS-opacity-graph.png';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);}finally{URL.revokeObjectURL(url);}}catch(e){status('PNG export: '+e.message);}};
 $('opPointsCsv').onclick=()=>download(pointsCsv(selected(),op.excluded),'SPLATWORKS-opacity-points.csv','text/csv');$('opSamplesCsv').onclick=()=>download(samplesCsv(selected()),'SPLATWORKS-opacity-samples.csv','text/csv');$('opPointsDxf').onclick=()=>download(exportDxf(selected().flatMap(sourcePoints).filter(p=>!op.excluded.has(p.id)),[],pointColors,pointColors),'SPLATWORKS-opacity-points.dxf','application/dxf');
 installRayLayout(()=>chart.draw());for(const id of ['opShowCumulative','opShowFirst','opShowSecond'])$(id).onchange=()=>chart.draw();
 Object.assign(op,{sync,enable,click,capture,clearGraphs,release,render,renderIndicators:indicators,pointerMove:(x,y)=>{op.pointer=[x,y];indicators();},beforeSceneChange:()=>{release();op.pointer=null;const canvas=$('opacityMarkers');canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);},viewerReady:()=>{if(op.enabled)ctx.state.viewer.metrology.global.metrologyMeasurement=true;indicators();}});chart.draw();sync();return op;
}
