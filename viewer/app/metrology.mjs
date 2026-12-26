import {ServiceDown,failureOf,failureText,isDown,show as showGuard,onRestored,configure as configureGuard} from './service-guard.mjs';  // kept as the first import
import {installWorkbench} from './workbench.mjs';
import {installView,ask,REMEMBERED} from './raypick-view.mjs';
import {installExport115} from './raypick-export.mjs';
import {shortOf} from './method-names.mjs';
import {installMeshView} from './mesh-view.mjs';  // reference mesh, choice of the reference, layer bar, added methods
import {installReferenceMode} from './reference-mode.mjs';
import {installLayersUi} from './layers-ui.mjs';
import {listAdded,installAddedMethods} from './added-methods.mjs';
import {fitConcentratedScene} from './camera-framing.mjs';
import {installCentreInspector} from './centre-inspector.mjs';
import {installPrecision,post,prepareFrame,indexProgress} from './precision-picker.mjs';
import {precisionMethods,sourceXYZ,localXYZ,drawPrecisionMarker} from './precision-data.mjs';
const precisionColors=Object.fromEntries(Object.values(precisionMethods).map(q=>[q.label,q.color]));
import {installRecords} from './records.mjs';
import {installSession,setPoseAxis} from './session-recorder.mjs';
import {UP_AXES,normalUp,axisFromModel,axisOfRecord,prettyUp,installAxisUi} from './np1-axis.mjs';
import {installCloud} from './np1-cloud.mjs';
import {installDraw,DRAW_TYPES,DRAW_MIN} from './np1-draw.mjs';
import {installLrp} from './np1-lrp.mjs';
import {installCampaign} from './np1-campaign.mjs';
import {installReview} from './np1-review.mjs';
import {installBaselines} from './np1-baselines.mjs';
import {installEditorSE,SE_KEY,SE_NAME} from './np3e-editor.mjs';  // sixth method, SuperSplat Editor 3.10.1 (off by default)
import {installStats} from './np1-stats.mjs';
import {installSceneT} from './np1-scene-t.mjs';  // default T of each scene
import {installOptions} from './np1-options.mjs';
import {installNp1Ui,METHODS,shortName,displayLabel,displayText,distanceClass,projectT,tDigits,saveOptions,restoreOptions,autosaveStatus,cloudJob,isBuildPhase,registerOptions} from './np1-ui.mjs';
import {localViews} from './fast-local.mjs';
import {createViewer} from './vendor/viewer.mjs';
import {observeSceneLoad} from './scene-load.mjs';
import {acquire,acquireComplete} from './acquisition.mjs';
import {cubicThrough,evaluateCurve,exportDxf,defaultColors,methodNames} from './geometry.mjs';
import {hitTest} from './selection.mjs';
import {installOpacityPanel} from './opacity-panel.mjs';
import {installPanels} from './np1-panels.mjs';
// there is no orthophoto in this app: state.ortho stays undefined
import {isLod,setLod,prepareLod} from './lod.mjs';
import {bytesBase64} from './science.mjs';
import {RoiCapture} from './roi-capture.mjs';
import {lrpAt} from './np1-experimental.mjs';  // LRP–AutoTriangulate agreement, not displayed
import {installATQueue} from './np1-atqueue.mjs';  // AutoTriangulate queued after the click
import {TrackerSocket,TrackingPool} from './tracker-socket.mjs';
import {installNav} from './np2-nav.mjs';  // separate Navigation and Measure modes, zoom towards the cursor
import {installAxes} from './np2-axes.mjs';  // axis triad of the file
import {installNp2Ui} from './np2-ui.mjs';
import {installNp3Ui} from './np3-ui.mjs';import {installNp4Ui} from './np4-ui.mjs';  // minimal interface (display only): one bar, menus Project / Sessions / View
import {installResults} from './np2-results.mjs';  // Review results
import {installExport} from './np2-export.mjs';  // image of the view without the interface
import {add,sub,mul,dot,unit,cross,project} from './math.mjs';
const $=id=>document.getElementById(id);
export const state={viewer:null,datasets:[],current:null,reference:null,points:[],nextId:1,busy:false,hover:null,pair:[],cancel:false,lastError:null,poseRevision:0,
 methods:[],colors:{...defaultColors,...precisionColors,Precision:'#c58cff','GS Centres · snap':'#7dffd4'},shapes:[],nextShapeId:1,drawing:null,upAxis:'Z',sceneUp:'+Z',upActual:null,selection:new Set(),selectMode:false,undoEdit:null,editHistory:[]};
window.metrology=state;
const message=s=>{
  const text=displayText(s),box=$('readout'),url=/https:\/\/[^\s)]*[^\s).,]/.exec(text)?.[0];box.textContent=text;
  if(url){const a=document.createElement('a');a.href=a.textContent=url;a.target='_blank';a.rel='noreferrer';const [before,after]=text.split(url);box.replaceChildren(before,a,after);}  // a link that can be opened
};
// failed start -> readable error box (np4-boot.js), details in the host log
const bootFail=(text,detail)=>{if(globalThis.np4BootFail)globalThis.np4BootFail(text,detail);else{document.body.classList.add('np4-boot-failed');const t=document.getElementById('np4BootText');if(t)t.textContent=text;}};
// short note when the scene is read from a cleaned copy (details in the title and in the session)
const cleanNote=c=>!c?'':(c.opacity_restored?' · '+c.opacity_restored.toLocaleString('en-US')+' Gaussians with full opacity restored · '+(c.removed||0).toLocaleString('en-US')+' removed':(c.removed?' · '+c.removed.toLocaleString('en-US')+' Gaussians with non-finite values removed':''))+(c.opacity_linear?' · opacity_linear read':'');/* +inf = full opacity */
// The check of the reference system does not block the analysis. An E57 with an uncertain check (UNVERIFIED)
// stays loaded and usable (distances, cloud, Inspector), with the state written in the record
// (record.reference.validation); only INCOMPATIBLE (different systems) excludes the distances, but the cloud is visible.
state.referenceLoaded=()=>!!state.reference && state.referenceDatasetId===state.current?.id;
state.referenceCompatible=()=>state.referenceLoaded() && state.reference.validation?.status==='COMPATIBLE';
state.referenceVerified=()=>state.referenceLoaded() && ['COMPATIBLE','UNVERIFIED'].includes(state.reference.validation?.status);
state.referenceUsable=state.referenceVerified;
state.sameReference=(p)=>state.referenceVerified() && p?.dataset===state.current.id &&
 (p.referenceSHA256??p.reference?.referenceSHA256??p.fixedInspector?.reference_sha256)===state.reference.sourceSHA256;
async function api(route,value){
 if(route==='reference'&&!state.referenceVerified())throw Error('Metric reference comparison unavailable.');
 if(route==='reference'&&state.clickQueries){
  const key=JSON.stringify([state.current.id,state.reference.sourceSHA256,value.xyz]);
  if(!state.clickQueries.has(key))state.clickQueries.set(key,request(route,value));
  return state.clickQueries.get(key);
 }
 return request(route,value);
}
async function request(route,value){
 const r=await fetch('/api/'+route,value===undefined?undefined:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
 const j=await r.json();if(!r.ok||j.error)throw Error(j.error||r.statusText);return j;
}
const arr=v=>[v.x,v.y,v.z];
// displayed decimals = decimals of T + 1 (display only; exports keep full precision)
const optDigits=()=>Math.max(0,Math.min(12,Math.trunc(Number($('digits').value)||0)));  // value of the option (saved in the project)
const digits=()=>{const T=Number($('projectT')?.value);return T>0?tDigits(T):optDigits();};
const selectedMethods=()=>state.methods.filter(m=>m==='Picker'||m==='Complete');
const visibleResults=()=>state.pair.filter(p=>String(p.method).startsWith('added:')||p.method==='MedianDepth'||p.method===SE_KEY||state.methods.includes(p.method)||(p.precisionKey||p.method==='Precision')&&state.precision?.enabled||p.method.startsWith('GS Centres')&&state.centreInspector?.enabled);
const curveSamples=new WeakMap();
function shapeVertices(shape){if(shape.curve){if(!curveSamples.has(shape.curve))curveSamples.set(shape.curve,Array.from({length:129},(_,i)=>evaluateCurve(shape.curve,i/128)));return curveSamples.get(shape.curve);}return shape.vertices;}
function setSelectMode(on){
 if(state.busy||state.drawing)return;
 if(on&&state.ortho?.enabled)state.ortho.enable(false);
 if(on&&state.opacity?.enabled)state.opacity.enable(false);
 if(on&&!state.selectMode)state.measureBeforeSelect=$('picker').getAttribute('aria-pressed')==='true';
 if(!on&&state.selectMode)$('picker').setAttribute('aria-pressed',String(state.measureBeforeSelect));
 state.selectMode=on;if(on)$('picker').setAttribute('aria-pressed','false');else state.selection.clear();
 $('select').setAttribute('aria-pressed',String(on));$('viewer').classList.toggle('select-mode',on);
 if(state.viewer)state.viewer.metrology.global.metrologyMeasurement=on||$('picker').getAttribute('aria-pressed')==='true';
 state.hover=null;state.viewer?.metrology.navCursor?.hoverRing.hide();table();
}
function selectKey(key,additive=false){
 if(state.busy||state.drawing)return;
 if(!state.selectMode)setSelectMode(true);
 if(!additive)state.selection.clear();
 if(key){if(additive&&state.selection.has(key))state.selection.delete(key);else state.selection.add(key);}
 if(key)state.records?.selectMarker(key);table();message(state.selection.size+' object(s) selected · Shift-click adds/removes · Delete removes the selection');
}
function selectAt(x,y,additive=false,preferGeometry=false){
 if(state.busy||state.drawing||!state.viewer?.state.loaded)return;
 const c=camera(),rect=state.viewer.app.graphicsDevice.canvas.getBoundingClientRect();
 const screen=p=>{const v=project(c,toWorld(p));return [rect.left+(v[0]+.5)*rect.width/c.w,rect.top+(v[1]+.5)*rect.height/c.h,v[2]-c.near];};
 const points=state.points.filter(p=>p.dataset===state.current.id).map(p=>({id:p.id,screen:screen(p.xyz)}));
 const shapes=state.shapes.filter(s=>s.dataset===state.current.id&&s.type!=='Multipoint').map(s=>({id:s.id,screen:shapeVertices(s).map(screen)}));
 selectKey(hitTest([x,y],preferGeometry?[]:points,shapes),additive);
}
function resetInspection(){state.pair=[];state.hover=null;pointer=null;++previewStamp;$('inspection').hidden=true;state.viewer?.metrology.navCursor?.hoverRing.hide();}
function deleteKeys(keys){
 if(state.busy||state.drawing)return;
 keys=new Set(keys);for(const key of [...keys]){const o=state.records?.linked(key);if(o){keys.add('record:'+o.id);for(const id of state.records.ids(o))keys.add('point:'+id)}}
 const removedPoints=state.points.filter(p=>keys.has('point:'+p.id)),removedShapes=state.shapes.filter(s=>keys.has('shape:'+s.id));
 if(!removedPoints.length&&!removedShapes.length&&![...keys].some(k=>k.startsWith('record:')))return;
 rememberEdit(editSnapshot(),'delete selection');
 state.records?.removeRecords(keys);const ids=new Set(removedPoints.map(p=>p.id));
 state.points=state.points.filter(p=>!ids.has(p.id));state.shapes=state.shapes.filter(s=>!keys.has('shape:'+s.id)).map(s=>{
  if(s.type!=='Multipoint'||!s.pointIds)return s;const keep=s.pointIds.map((id,i)=>ids.has(id)?-1:i).filter(i=>i>=0);return {...s,pointIds:keep.map(i=>s.pointIds[i]),vertices:keep.map(i=>s.vertices[i])};
 }).filter(s=>s.type!=='Multipoint'||s.vertices.length);
 state.selection.clear();resetInspection();controls();table();saveRecovery();message(removedPoints.length+' point'+(removedPoints.length===1?'':'s')+' deleted · Undo with Ctrl+Z.');
}
function clearMeasurements(){
 if(state.busy||state.drawing)return;
 state.centreInspector?.clear();
 if(state.points.length||state.shapes.length)rememberEdit(editSnapshot(),'clear measurements');
 state.records?.restore({...state.records.save(),records:[]});state.opacity?.clearGraphs();state.points=[];state.shapes=[];state.selection.clear();resetInspection();controls();table();saveRecovery();message('Measured points cleared · Undo with Ctrl+Z.');
}
function editSnapshot(){return {records:state.records?.save(),points:state.points.slice(),shapes:state.shapes.slice(),drawing:state.drawing?structuredClone(state.drawing):null};}
function rememberEdit(snapshot,label){state.editHistory.push({...snapshot,label});if(state.editHistory.length>100)state.editHistory.shift();state.undoEdit=state.editHistory.at(-1);}
function refreshDrawingTools(){for(const tool of DRAW_TYPES)$('draw-'+tool)?.setAttribute('aria-pressed',String(state.drawing?.type===tool));}
function undoEdit(){
 if(state.busy||!state.editHistory.length)return;
 const previous=state.editHistory.pop();if(previous.records)state.records.restore(previous.records);state.points=previous.points;state.shapes=previous.shapes;state.drawing=previous.drawing;
 state.undoEdit=state.editHistory.at(-1)||null;state.selection.clear();resetInspection();refreshDrawingTools();controls();table();saveRecovery();state.viewer&&(state.viewer.app.renderNextFrame=true);message('Undone: '+previous.label);
}
Object.assign(state,{deleteKeys,refreshSelection:table,selectAt,setSelectMode,clearMeasurements,undoLastEdit:undoEdit});
function setMethods(methods){
 if(state.busy||state.drawing)return;
 state.methods=Object.keys(defaultColors).filter(m=>methods.includes(m));
 for(const m of Object.keys(defaultColors))$('method-'+m).setAttribute('aria-pressed',String(state.methods.includes(m)));
 if(!state.methods.includes('Picker')){state.hover=null;state.viewer?.metrology.navCursor?.hoverRing.hide();}
 display(visibleResults());drawMarkers();saveRecovery();
}
state.setMethods=setMethods;
function entity(){return state.viewer.app.root.findOne(node=>!!node.gsplat);}
state.projectFromLocal=p=>sourceXYZ(p,state.frame?.origin);
state.localFromProject=p=>localXYZ(p,state.frame?.origin);
function toSource(p){return state.projectFromLocal(arr(entity().getWorldTransform().clone().invert().transformPoint(state.viewer.metrology.vec(p))));}
// AutoTriangulate result that arrives after the click: E57 distance of its point (as in the click, if the verified
// E57 is still the one of the click), LRP–AutoTriangulate agreement, late row of the session
async function atDone(record,job){
 const A=record.results?.AT;
 (record.timeline??={}).at_ms=job?.queuedAt!=null?performance.now()-job.queuedAt+(job.queuedMs??0):null;
 if(A?.status==='VALID'&&state.meshLoaded?.()&&record.dataset===state.current?.id)await state.meshView.measure(record,{only:['AT']});
 if(A?.status==='VALID'&&Array.isArray(A.xyz)&&state.referenceVerified?.()&&state.sameReferenceLoad(state.reference,record.reference)&&state.sameReference(record)){
  try{const nearest=await request('reference',{xyz:A.xyz});A.reference={...nearest,referenceSHA256:record.referenceSHA256};
   const p=state.points.find(q=>q.id===A.id);if(p)p.reference=A.reference;}
  catch(e){A.referenceError=e.message;}
 }
 lrpAt(record);
 await state.session?.late(record,'AT');
 if(state.records.owns(record)){if(state.records.current()===record&&!state.busy){table();state.records.refresh();
  // the Inspector showing this click goes from "queued" to the AutoTriangulate point (same box, same position)
  const ids=new Set(Object.values(record.results||{}).map(q=>q?.id).filter(Boolean));
  if(state.pair.some(p=>ids.has(p.id))){state.pair=state.points.filter(p=>ids.has(p.id));display(state.pair);}}
  saveRecovery();}
}
function toWorld(p){return arr(entity().getWorldTransform().transformPoint(state.viewer.metrology.vec(state.localFromProject(p))));}
function sourceUncertainty(result){
 const m=entity().getWorldTransform().clone().invert().data;
 const a=[[m[0],m[4],m[8]],[m[1],m[5],m[9]],[m[2],m[6],m[10]]],world=result.covariance;
 const covariance=[];
 for(let i=0;i<3;i++)for(let j=0;j<3;j++){
  let value=0;for(let k=0;k<3;k++)for(let l=0;l<3;l++)value+=a[i][k]*world[k*3+l]*a[j][l];
  covariance.push(value);
 }
 return {covariance,sigma:[0,4,8].map(i=>Math.sqrt(Math.max(0,covariance[i]))),worldCovariance:world,coordinateFrame:'source file',observationFrame:'SuperSplat world'};
}
function camera(){
 const v=state.viewer,c=v.metrology.global.camera,canvas=v.app.graphicsDevice.canvas;
 const eye=arr(c.getPosition()),forward=unit(arr(c.forward)),r=arr(c.right),right=unit(sub(r,mul(forward,dot(r,forward)))),up=cross(right,forward);
 return {eye,forward,up,right,w:canvas.width,h:canvas.height,f:Math.abs(c.camera.projectionMatrix.data[5])*canvas.height/2,
  distance:v.metrology.viewer.cameraManager.camera.distance,near:c.camera.nearClip,far:c.camera.farClip};
}
function pose(p){const v=state.viewer,c=v.metrology.global.camera;c.setPosition(...p.eye);c.lookAt(v.metrology.vec(add(p.eye,p.forward)),v.metrology.vec(p.up));
 c.camera.horizontalFov=p.w>=p.h;c.camera.fov=2*Math.atan((c.camera.horizontalFov?p.w:p.h)/(2*p.f))*180/Math.PI;v.app.renderNextFrame=true;}
async function trackFrames(previous,current,at){
 return state.viewer.tracker.track(previous,current,at);
}
function controls(){
 const busy=state.busy||state.rayPreparing;
 for(const e of $('toolbar').querySelectorAll('button,select,input'))if(e.id!=='cancel')e.disabled=busy;
 if(state.drawing)for(const id of ['method-Picker','method-Orbit','method-Translation','method-Complete','method-Precision','precisionMode','open','axis','restore','save','drawingOptions','select','clear'])$(id).disabled=true;
 {const u=$('undoEdit'),n=state.editHistory.length;u.hidden=false;u.disabled=busy||!n;u.title=n?'Undo: '+(state.editHistory.at(-1)?.label||'last clear or deletion')+' (Ctrl+Z)':'Nothing to undo (Undo restores cleared or deleted points)';}
 $('finishDrawing').hidden=!state.drawing;$('finishDrawing').disabled=false;
 $('cancel').hidden=!busy;
 if(state.opacity?.locked)for(const e of $('toolbar').querySelectorAll('button,select,input'))if(!['opacityButton','cancel'].includes(e.id))e.disabled=true;
 state.opacity?.sync();
}
async function operation(fn){
 if(state.busy)return;
 state.busy=true;state.cancel=false;controls();state.lastError=null;
 try{return await fn();}catch(e){state.lastError=e.message;message(e.message);console.warn(e);}
 finally{state.busy=false;controls();if(state.finishPending){state.finishPending=false;finishDrawing();}}
}
// If the recovery copy cannot be saved (usually "Request too large"), a fixed warning suggests saving to a file;
// it disappears at the first successful save.
let dirty=false,writing=false;async function saveRecovery(){dirty=true;if(writing)return;writing=true;try{while(dirty){dirty=false;await api('recovery',projectData());}autosaveStatus(true);}catch(e){autosaveStatus(false,e);message(e instanceof ServiceDown?'Autosave is waiting for the restart of the viewer service.':'Autosave unavailable ('+e.message+'). Use Project → Save project… to keep your work in a file.')}finally{writing=false}}
// The project also saves the options registered by the modules (np1.options: T, methods, AutoTriangulate, labels,
// Inspector, GS Centers and others) and where the E57 was opened from (catalogue or file).
function projectData(){return {format:'SuperSplatMetrology',version:3,workbench:state.workbench?.save(),precision:state.precision?.save(),records:state.records?.save(),points:state.points,nextId:state.nextId,shapes:state.shapes,nextShapeId:state.nextShapeId,methods:state.methods,colors:state.colors,digits:optDigits(),upAxis:state.upAxis,sceneUp:state.sceneUp,datasets:state.datasets.filter(d=>!Number.isInteger(d.catalogIndex)),current:state.current,reference:state.reference,referenceDatasetId:state.referenceDatasetId,threshold:Number($('threshold').value),orbitMode:$('branches').value,translationMaximum:Number($('translation').value),widerContext:$('wider').checked,
 np1:{version:1,saved:new Date().toISOString(),T:projectT(),sceneT:state.sceneTInfo?{T:state.sceneTInfo.T,source:state.sceneTInfo.source}:null,scene:state.current?{name:state.current.name,sha256:state.current.sha256||state.current.id}:null,
  reference:state.reference?{name:state.reference.name,sourceSHA256:state.reference.sourceSHA256,origin:state.referenceOrigin??null}:null,mesh:state.meshLoaded?.()?{id:state.mesh.id,name:state.mesh.name,paths:state.mesh.paths}:state.meshFailure?.saved??null,options:saveOptions()}};}
state.projectData=projectData;
function download(text,name,type='application/json'){
 const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function table(appendFrom){
 $('pointCount').textContent=state.points.length;
 const previous=$('pointRows').firstElementChild;
 const appendOnly=Number.isInteger(appendFrom)&&appendFrom>=0&&previous?.rows.length===appendFrom+1;
 const meshIndex=resultIndex(),meshOf=p=>{const e=meshIndex.get(p.id),d=e&&state.distances?.(e.o,e.q)?.mesh;return d?d.along_ray:'-';};
 const t=appendOnly?previous:document.createElement('table'),head=document.createElement('tr');
 if(!appendOnly)for(const h of ['ID','Dataset','Method','X','Y','Z','σX internal','σY internal','σZ internal','RMS px','Nearest E57 distance','Signed mesh distance','Actions']){const th=document.createElement('th');th.textContent=h;head.append(th);}if(!appendOnly)t.append(head);
 for(const p of appendOnly?state.points.slice(appendFrom):state.points){
  const row=document.createElement('tr');
  for(const v of [p.id,p.datasetName,displayLabel(methodNames[p.method]||p.method),...p.xyz,...(p.sigma||['—','—','—']),p.rms??'—',state.useE57?.()!==false&&state.sameReference(p)?p.reference?.distance??'-':'-',meshOf(p)]){
   const td=document.createElement('td');td.textContent=typeof v==='number'?v.toFixed(digits()):v;row.append(td);
  }
  const key='point:'+p.id;row.classList.toggle('selected-row',state.selection.has(key));row.onclick=e=>{if(!e.target.closest('button'))selectKey(key,e.shiftKey);};
  const td=document.createElement('td'),button=document.createElement('button');button.textContent='Delete';button.onclick=()=>deleteKeys(new Set([key]));td.append(button);row.append(td);t.append(row);
 }if(!appendOnly)$('pointRows').replaceChildren(t);drawMarkers();
 const drawings=document.createElement('table'),heading=document.createElement('caption');heading.textContent='Drawings ('+state.shapes.length+')';drawings.append(heading);
 for(const shape of state.shapes){
  const row=document.createElement('tr');for(const value of [displayText(shape.id),shape.datasetName,displayLabel(methodNames[shape.method]||shape.method),shape.type,shape.vertices.length+' points']){const cell=document.createElement('td');cell.textContent=value;row.append(cell);}
  const key='shape:'+shape.id;row.classList.toggle('selected-row',state.selection.has(key));row.onclick=e=>{if(!e.target.closest('button'))selectKey(key,e.shiftKey);};
  const cell=document.createElement('td'),button=document.createElement('button');button.textContent='Delete drawing';button.onclick=()=>deleteKeys(new Set([key]));cell.append(button);row.append(cell);drawings.append(row);
 }$('shapeRows').replaceChildren(drawings);
}
// The Inspector has no box of its own: its values are in the table of the methods.
function display(){$('inspection').hidden=true;}
// 3D labels only for the selected measurement (or all / none, from the View menu), so the scene is not covered
function labelVisible(p){
 const mode=state.labelMode||'selected';
 if(mode==='all')return true;if(mode==='none')return false;
 if(state.selection.has('point:'+p.id))return true;
 const cur=state.records?.current();
 return !!cur&&Object.values(cur.results||{}).some(q=>q?.id===p.id);
}
// Colour of the measured point in the scene = class of its distance from the closest point of the reference
// (green ≤ T, yellow T–2.5 T, red 2.5 T–5 T, purple > 5 T, with the T of the bar), only if the reference is the one
// of the click; without a reference, the colour of the method. Same class as statistiche_sessione.py (d / T).
function resultIndex(){
 const map=new Map();
 for(const o of state.records?.all?.()||[]){if(o.dataset!==state.current?.id)continue;
  for(const [key,q] of Object.entries(o.results||{}))if(q?.id)map.set(q.id,{q,o,key});}
 return map;
}
function markerClass(p,index,T=projectT()){
 const e=index.get(p.id);
 if(e){if(e.q.status!=='VALID')return null;return distanceClass(state.mainDistance?.(e.o,e.q),T);}
 const ok=state.useE57?.()!==false&&p.reference&&state.referenceVerified()&&(p.referenceSHA256??p.reference.referenceSHA256??p.fixedInspector?.reference_sha256)===state.reference.sourceSHA256;
 return ok?distanceClass(p.reference.distance,T):null;
}
state.markerClass=p=>markerClass(p,resultIndex());
function drawMarkers(){
 if(state.viewer?.roiCapture?.active)return;
 const canvas=$('markers');if(canvas.width!==innerWidth)canvas.width=innerWidth;if(canvas.height!==innerHeight)canvas.height=innerHeight;canvas.getContext("2d").clearRect(0,0,canvas.width,canvas.height);const ctx=canvas.getContext('2d');if(!state.viewer?.state.loaded)return;
 const c=camera(),r=state.viewer.app.graphicsDevice.canvas.getBoundingClientRect(),sx=r.width/c.w,sy=r.height/c.h;
 // markers and labels only over the scene, not over the side panel
 ctx.save();ctx.beginPath();ctx.rect(r.left,r.top,r.width,r.height);ctx.clip();
 const screen=p=>{const [x,y,z]=project(c,toWorld(p));return [r.left+(x+.5)*sx,r.top+(y+.5)*sy,z];};
 // blind acquisition (Record option): no marker, label, E57 point, layer or neighbour while recording;
 // only, if the user asks for it (Show clicks), numbered neutral rings at the clicked positions
 if(state.blind){state.markerTally=null;state.session?.drawClicks?.(ctx,screen,c);ctx.restore();return;}
 // while a click is reviewed (Review LRP layers) the scene shows only its layers and its ray
 if(state.review?.showing){state.markerTally=null;state.review.draw(ctx,screen,c);ctx.restore();return;}
 if(state.resultsReview?.showing){state.markerTally=null;state.resultsReview.draw(ctx,screen,c);ctx.restore();return;}  // Review results
 const draft=state.drawing?Object.entries(state.drawing.series).map(([method,points])=>({type:state.drawing.type,method,color:state.colors[method],vertices:points.map(p=>p.xyz),curve:state.drawing.curves[method],dataset:state.current.id})):[];
 // recomputed shapes first (dashed), then the drawn shapes on top, so the LRP reference stays visible
 for(const shape of [...state.shapes.filter(s=>s.derivedFrom),...state.shapes.filter(s=>!s.derivedFrom),...draft].filter(s=>s.dataset===state.current?.id)){
  if(shape.type==='Multipoint'||shape.vertices.length<2)continue;
  // the polygon is closed; the shapes recomputed for the other methods are dashed
  const vertices=shape.type==='Polygon'&&shape.vertices.length>2?[...shapeVertices(shape),shape.vertices[0]]:shapeVertices(shape);
  ctx.strokeStyle=shape.color;ctx.lineWidth=2;ctx.setLineDash(shape.derivedFrom?[7,4]:[]);ctx.beginPath();let started=false;
  for(const p of vertices){const [x,y,z]=screen(p);if(z<=c.near){started=false;continue;}if(started)ctx.lineTo(x,y);else ctx.moveTo(x,y);started=true;}if(state.selection.has('shape:'+shape.id)){ctx.strokeStyle='#ffffff';ctx.lineWidth=6;ctx.stroke();ctx.strokeStyle=shape.color;ctx.lineWidth=2;}ctx.stroke();ctx.setLineDash([]);
  // LRP vertices with the ambiguity warning (low support or strong second surface): orange triangle
  if(shape.method==='Nuovo picker'&&shape.id&&state.draw)shape.vertices.forEach((p,i)=>{if(!state.draw.vertexInfo(shape,i).warning)return;const [x,y,z]=screen(p);if(z<=c.near)return;
   // above the vertex, not on it: the point markers are drawn later and would cover it
   ctx.beginPath();ctx.moveTo(x,y-30);ctx.lineTo(x+9,y-14);ctx.lineTo(x-9,y-14);ctx.closePath();ctx.lineWidth=2;ctx.strokeStyle='#0b0e12';ctx.stroke();ctx.fillStyle='#ffb648';ctx.fill();
   ctx.fillStyle='#0b0e12';ctx.fillRect(x-1,y-26,2,6);ctx.fillRect(x-1,y-18,2,2);});
 }
 // count of the drawn markers by method and colour (state.markerTally), from the same class used to draw them
 const index=resultIndex(),Tbar=projectT(),tally={},labels=[];
 state.view3d?.drawRay(ctx,c,r,state.records?.current());
 for(const p of new Set([...state.points.filter(p=>p.dataset===state.current?.id),...state.pair.filter(p=>!p.dataset||p.dataset===state.current?.id)])){
  const [x,y,z]=project(c,toWorld(p.xyz));if(z<=0)continue;
  const cls=markerClass(p,index,Tbar),mk=index.get(p.id)?.key||p.method;
  (tally[mk]??={c1:0,c2:0,c3:0,c4:0,method:0})[cls?'c'+cls.n:'method']++;
  ctx.fillStyle=cls?.color||p.color||state.colors[p.method]||'#ffffff';
  const px=r.left+(x+.5)*sx,py=r.top+(y+.5)*sy;
  if(!drawPrecisionMarker(ctx,p,px,py,false,cls?.color)){
   // same symbol for the measured point of every method:
   // filled circle, radius 5 px, in the colour of the method (of the class, if there is a reference), with a dark edge
   ctx.beginPath();const rad=5;ctx.arc(px,py,rad,0,7);
   ctx.strokeStyle='#25282a';ctx.lineWidth=2;ctx.stroke();ctx.fill();
  }
  // the ring of the main result uses the class of the E57 distance (same T and same colours); grey without E57
  const current=state.records?.current();if(current?.results[current.primary]?.id===p.id){
   const q=current.results[current.primary],c=distanceClass(state.mainDistance?.(current,q));
   ctx.strokeStyle=c?.color||'#b9c1c5';
   ctx.lineWidth=c?.key==='beyond'?3:2;ctx.beginPath();ctx.arc(px,py,14,0,2*Math.PI);ctx.stroke();
  }
  if(state.selection.has('point:'+p.id)){ctx.strokeStyle='#ffffff';ctx.lineWidth=2;ctx.beginPath();ctx.arc(px,py,8,0,7);ctx.stroke();}
  if(p.method==='Precision'||p.method==='R18'){ctx.strokeStyle='#c58cff';ctx.lineWidth=2;ctx.beginPath();ctx.arc(px,py,7,0,7);ctx.stroke();}
  if(p.id&&labelVisible(p)){const e=index.get(p.id),label=displayLabel(p.name||p.id+'-'+p.method,{short:true}),k=label.indexOf(' · ');
   labels.push({id:e?.o.id||(k>0?label.slice(0,k):p.id),key:e?.key,text:e?shortOf(e.key):k>0?label.slice(k+3):label,color:state.view3d?.inkOf(e?.key,p)||'#ffffff',x:px,y:py});}
 }
 state.markerTally=tally;state.view3d?.drawLabels(ctx,labels);state.view3d?.refresh();
 // for the selected measurement, the closest E57 point of each method (diamond in the class colour, joined to the point)
 const chosen=state.records?.current();
 // M0, first face of the mesh hit by the ray of the chosen click (white square)
 const M0=chosen&&state.useMesh?.()&&state.sameMesh?.(chosen)&&chosen.mesh.M0?.xyz;
 if(M0){const m=screen(M0);if(m[2]>c.near){ctx.lineWidth=3.5;ctx.strokeStyle='#0b0e12';ctx.strokeRect(m[0]-5,m[1]-5,10,10);ctx.lineWidth=1.6;ctx.strokeStyle='#ffffff';ctx.strokeRect(m[0]-5,m[1]-5,10,10);}}
 if(chosen&&chosen.dataset===state.current?.id&&state.useE57?.()!==false&&state.sameReference(chosen))for(const q of Object.values(chosen.results||{})){
  const ref=q?.reference?.reference;if(q?.status!=='VALID'||!Array.isArray(q.xyz)||!Array.isArray(ref))continue;
  const a=screen(q.xyz),b=screen(ref);if(a[2]<=c.near||b[2]<=c.near)continue;
  const tone=distanceClass(q.reference.distance)?.color||'#c9d4df';
  ctx.strokeStyle=tone;ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke();
  ctx.fillStyle=tone;ctx.strokeStyle='#0b0e12';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(b[0],b[1]-4);ctx.lineTo(b[0]+4,b[1]);ctx.lineTo(b[0],b[1]+4);ctx.lineTo(b[0]-4,b[1]);ctx.closePath();ctx.stroke();ctx.fill();  // small diamond: secondary element
 }
 if(state.drawing&&pointer&&!state.busy&&state.drawing.type!=='Multipoint'){
  for(const [method,series] of Object.entries(state.drawing.series)){if(!series.length)continue;const p=screen(series.at(-1).xyz);if(p[2]<=c.near)continue;ctx.save();ctx.setLineDash([5,5]);ctx.strokeStyle=state.colors[method];ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(p[0],p[1]);ctx.lineTo(r.left+pointer[0],r.top+pointer[1]);ctx.stroke();ctx.restore();}
 }
 state.lrp?.draw(ctx,screen,c);  // candidates along the ray of the pending click
 ctx.restore();
 state.opacity?.renderIndicators();
 state.ortho?.draw();
 state.centreInspector?.draw();
}
async function compared(method,world,extra={}){
 const xyz=toSource(world);let reference=null,referenceError=null,referenceMs=null;
 if(state.referenceVerified()&&$('inspector').getAttribute('aria-pressed')==='true')try{const t=performance.now();reference=await api('reference',{xyz});reference.referenceSHA256=state.reference.sourceSHA256;referenceMs=performance.now()-t;}catch(e){referenceError=e.message;}
 return {method,xyz,reference,referenceError,referenceMs,...extra};
}
let pointer=null,lastHover=0,hoverBusy=false,previewStamp=0;
async function preview(){
 if(state.workbench?.lensOn||!pointer||state.busy||state.rayPreparing||!state.viewer?.state.loaded||hoverBusy||performance.now()-lastHover<67)return;
 if(state.pair.length)return;
 if((!state.opacity?.enabled&&$('picker').getAttribute('aria-pressed')!=='true')||(!selectedMethods().includes('Picker')&&!state.precision?.enabled)||$('inspector').getAttribute('aria-pressed')!=='true'||state.opacity?.locked)return;
 const stamp=++previewStamp,v=state.viewer,at=pointer.slice();lastHover=performance.now();hoverBusy=true;
 try{
  const r=v.app.graphicsDevice.canvas.getBoundingClientRect();
  const surface=await v.metrology.picker.pickSurface(at[0]/r.width,at[1]/r.height);
  if(stamp!==previewStamp||state.busy||v!==state.viewer)return;
  if(!surface){state.hover=null;display(visibleResults(),at);v.metrology.navCursor?.hoverRing.hide();return;}
  const p=await compared('Picker',arr(surface.position));
  if(stamp!==previewStamp||state.busy)return;
  state.hover={...p,previewPixel:at.slice(),previewUtc:new Date().toISOString()};display([...visibleResults().filter(p=>p.method!=='Picker'),p],at);
  drawMarkers();
 }catch(e){message('Preview: '+e.message);}finally{hoverBusy=false;}
}
// No live preview when the mouse moves: it would show only the SuperSplat depth and guide the user with a method
// other than the LRP. preview() has no callers.
function startDrawing(type){
 if(state.busy)return;if(state.drawing&&!finishDrawing())return;
 if(state.ortho?.enabled)state.ortho.enable(false);
 if(state.opacity?.enabled)state.opacity.enable(false);
 if(state.selectMode)setSelectMode(false);
 // default: one method only (vertices from the Light-Return Picker); alternatively one shape for each active method
 const methods=state.draw?state.draw.drawingMethods():[...selectedMethods(),...(state.precision?.enabled?state.precision.drawingMethods:[])];
 if(!methods.length){message('Enable at least one measurement method.');return;}
 state.drawing={type,series:Object.fromEntries(methods.map(m=>[m,[]])),curves:{},records:[]};
 $('picker').setAttribute('aria-pressed','true');if(state.viewer)state.viewer.metrology.global.metrologyMeasurement=true;
 for(const tool of DRAW_TYPES)$('draw-'+tool)?.setAttribute('aria-pressed',String(tool===type));
 controls();message((state.draw?.fellBack?'Light-Return Picker is off, so each active method gives its own shape · ':'')+type+' · vertices from '+methods.map(m=>displayLabel(methodNames[m]||m)).join(', ')+' · click points · '+(type==='Distance'?'the second click finishes':'Enter or right-click to finish')+' · Escape discards the draft');
}
function appendDrawing(points,methods,record){
 if(!state.drawing)return true;
 if(points.length!==methods.length)return false;
 for(const p of points)state.drawing.series[p.method].push(p);
 state.drawing.records.push(record?.id??null);  // each vertex stays linked to its recorded click
 if(state.drawing.type==='Curve')for(const [method,series] of Object.entries(state.drawing.series)){try{state.drawing.curves[method]=cubicThrough(series.map(p=>p.xyz));}catch{state.drawing.curves[method]=null;}}
 if(state.drawing.type==='Distance'&&Object.values(state.drawing.series).every(s=>s.length>=2))state.finishPending=true;  // a distance ends at the second vertex
 return true;
}
function finishDrawing(){
 if(!state.drawing)return true;
 if(state.busy){state.finishPending=true;return false;}
 const draft=state.drawing,min=DRAW_MIN[draft.type];
 const empty=Object.values(draft.series).every(points=>!points.length);
 if(!empty&&Object.values(draft.series).some(points=>points.length<min)){message(draft.type+' requires '+min+' successful clicks per method. Continue or press Escape to discard the draft.');return false;}
 const shapes=[];
 try{
  if(!empty)for(const [method,points] of Object.entries(draft.series)){
   const vertices=points.map(p=>p.xyz.slice()),curve=draft.type==='Curve'?cubicThrough(vertices):null;
   shapes.push({id:'S'+String(state.nextShapeId+shapes.length).padStart(3,'0'),type:draft.type,method,color:state.colors[method],vertices,pointIds:points.map(p=>p.id),
    recordIds:(draft.records||[]).slice(0,points.length),closed:draft.type==='Polygon',curve,dataset:state.current.id,datasetName:state.current.name});
  }
 }catch(e){message(e.message);return false;}
 if(shapes.length)rememberEdit(editSnapshot(),'finish drawing');state.shapes.push(...shapes);state.nextShapeId+=shapes.length;state.drawing=null;
 for(const tool of DRAW_TYPES)$('draw-'+tool)?.setAttribute('aria-pressed','false');
 controls();table();saveRecovery();state.draw?.render();message(shapes.length+' '+draft.type+' drawing(s) finished. Lengths and areas in the Drawings section; DXF has one layer per method and entity type.');return true;
}
state.startDrawing=startDrawing;state.finishDrawing=finishDrawing;
// Vertical axis (np1-axis.mjs). axis: '+Z' '+Y' '-Y' '-Z', or the old values 'Z' (= +Z) and 'Y' (= -Y).
// +Z and -Y use setLocalEulerAngles(-90,0,0) and (0,0,0): matrices bit-for-bit identical to those of old sessions.
// retarget=true (scene opening): same view direction in the world, same target point in the file.
// retarget='level' (change made by the user): same eye and target point in the file system, level horizon.
function applyUpAxis(axis,retarget=true){
 const up=normalUp(axis);if(!up||!UP_AXES[up])return;
 const v=state.viewer,view=v?.state.loaded&&retarget?camera():null,level=retarget==='level';
 const target=view?toSource(add(view.eye,mul(view.forward,view.distance))):null,eyeSource=view&&level?toSource(view.eye):null;
 const defaults=[...new Set(v?.metrology.viewer.cameraManager.metrologyFrames||[])].map(p=>{const focus=v.metrology.vec([0,0,0]);p.calcFocusPoint(focus);return {p,focus:arr(focus),source:toSource(arr(focus))};});
 state.sceneUp=up;state.upAxis=UP_AXES[up].legacy;
 if(v?.displayRoot){
  v.displayRoot.setLocalEulerAngles(...UP_AXES[up].euler);
  for(const saved of defaults)saved.p.position.add(v.metrology.vec(sub(toWorld(saved.source),saved.focus)));
  if(target&&level){const manager=v.metrology.viewer.cameraManager,E=toWorld(eyeSource);manager.camera.look(v.metrology.vec(E),v.metrology.vec(toWorld(target)));manager.snap();v.metrology.global.camera.setPosition(...E);}
  else if(target){const manager=v.metrology.viewer.cameraManager,newEye=sub(toWorld(target),mul(view.forward,view.distance));manager.camera.position.set(...newEye);manager.snap();v.metrology.global.camera.setPosition(...newEye);}
  v.app.renderNextFrame=true;
 }
 state.clipPerm=v?.displayRoot?axisPermFromZ(up):null;
 state.upActual=v?.displayRoot?axisFromModel([...entity().getWorldTransform().data]):null;
 state.axisUi?.sync();
 state.hover=null;drawMarkers();
}
// Same near/far planes for all axes. At every frame the vendor fits them to the scene box (sceneBound), computed once
// at loading, before the scene is moved under displayRoot: the box does not follow the rotation of the axis, and with
// another axis near/far change (and with them the quantized depth of the SuperSplat Picker, up to a few cm). With +Z
// the values of the vendor are kept; with another axis the same vendor calculation is repeated after its own,
// with the box placed relative to the scene as with +Z (exact permutation of the coordinates).
function clipBoundAtLoad(splat){
 const b=splat?.gsplat?.customAabb;if(!b)return null;const d=splat.getWorldTransform().data,ac=b.center,ar=b.halfExtents;
 const h=[Math.abs(d[0])*ar.x+Math.abs(d[4])*ar.y+Math.abs(d[8])*ar.z,Math.abs(d[1])*ar.x+Math.abs(d[5])*ar.y+Math.abs(d[9])*ar.z,Math.abs(d[2])*ar.x+Math.abs(d[6])*ar.y+Math.abs(d[10])*ar.z];
 return {center:[d[12]+d[0]*ac.x+d[4]*ac.y+d[8]*ac.z,d[13]+d[1]*ac.x+d[5]*ac.y+d[9]*ac.z,d[14]+d[2]*ac.x+d[6]*ac.y+d[10]*ac.z],radius:Math.sqrt(h[0]*h[0]+h[1]*h[1]+h[2]*h[2])};
}
function axisPermFromZ(up){
 const M=state.viewer.metrology.engine.Mat4,a=new M().setFromEulerAngles(...UP_AXES[up].euler),z=new M().setFromEulerAngles(...UP_AXES['+Z'].euler).invert(),p=new M().mul2(a,z).data;
 return [0,1,2].map(r=>[0,1,2].map(c=>Math.round(p[c*4+r])+0));
}
function clipPlanesAsZ(apply=true){
 const v=state.viewer,b=state.clipBound,P=state.clipPerm,manager=v?.metrology.viewer.cameraManager;
 if(!b||!P||!manager||v.app.xr?.active)return null;
 const c=b.center,C=P.map(r=>r[0]*c[0]+r[1]*c[1]+r[2]*c[2]),cam=v.metrology.global.camera,pos=manager.camera.position,f=cam.forward;
 const dist=(C[0]-pos.x)*f.x+(C[1]-pos.y)*f.y+(C[2]-pos.z)*f.z,far=Math.max(dist+b.radius,1e-2),near=Math.min(1.0,Math.max(dist-b.radius,far/(1024*16)));
 if(apply){cam.camera.farClip=far;cam.camera.nearClip=near;}
 return {near,far};
}
// change made by the user (Scene menu, badge): remembered for the open scene (project); a message says that the
// coordinates do not change. Not allowed during a measurement or a drawing.
function changeUpAxis(axis){
 const up=normalUp(axis);if(!up||!UP_AXES[up])return false;
 if(state.busy||state.drawing){message('Finish the current measurement or drawing before changing the up axis.');return false;}
 if(up===state.sceneUp)return true;
 applyUpAxis(up,'level');if(state.current)state.current.sceneUp=up;saveRecovery();
 // catalogue scene: the chosen axis is also written in viewer/datasets.json (host service /api/catalog-up)
 const index=state.current?.catalogScene,catalog=Number.isInteger(index);
 message('Up axis '+prettyUp(up)+' (display only): navigation turns around the file '+prettyUp(up)+' axis. Coordinates, records and exports stay in the file frame. Saved in the project'+(catalog?' and in the catalog.':'.'));
 if(catalog)api('catalog-up?index='+index+'&axis='+encodeURIComponent(up)).then(()=>{for(const d of state.datasets)if(d.catalogIndex===index)d.upAxis=up;},e=>message('Up axis not saved in the catalog: '+e.message));
 return true;
}
state.changeUpAxis=changeUpAxis;
// the axis is recorded with the options of every click and of the session (session.json); in a project it is restored
// from the field sceneUp (restoreSettings), not from here
registerOptions('sceneUp',{save:()=>state.sceneUp,restore:()=>{}});
// axis used to open a scene: the one chosen for this scene (project) > the one of the catalogue (datasets.json,
// field upAxis) > +Z. Never the axis in use, which would carry the axis of one project into the next
const upAxisFor=dataset=>normalUp(dataset?.sceneUp)||normalUp(dataset?.upAxis)||'+Z';
// Starting settings, read at start before any restore. When the scene changes (not while a project is being
// restored) the app returns to them: T, methods, options, origin of the reference. Only the user preferences
// that do not belong to the project are kept: position of the panels and folder of the recordings.
const KEEP_OPTIONS=new Set(['panels','recording',...REMEMBERED]),STARTUP={nuovo:true,Picker:true,SE:false,Centres:true,Complete:false,MedianDepth:true};/* methods on at start, with New project and for each new scene; AT (Complete) and SuperSplat Editor off by default */
registerOptions('startup',{save:()=>({...STARTUP}),restore:v=>{if(v&&typeof v==='object')for(const k of Object.keys(STARTUP))if(typeof v[k]==='boolean')STARTUP[k]=v[k];}});
// the methods chosen in Options → Methods (SSE is not in the list of the toolbar: it has its own switch); added methods are always on
function startMethods(graphs){
 const on=['nuovo','Picker','Centres','Complete','MedianDepth'].filter(k=>STARTUP[k]);
 state.workbench?.restore({workbench:{tools:[...(on.length||STARTUP.SE?on:['nuovo']),...(state.added||[]).map(a=>a.key)],baselines:1,...(graphs===undefined?{}:{graphs})}});
 if(state.editorSE)state.editorSE.enabled=STARTUP.SE;
}
// rendering quality of the SuperSplat Viewer. Not remembered: it can change SSV, SSE and AT
registerOptions('quality',{save:()=>({level:state.viewer?.state?.quality??'max'}),restore:v=>{const q=v?.level,s=state.viewer?.state;if(!s||!['performance','default','high','max'].includes(q)||s.quality===q)return;s.quality=q;state.viewer.app.renderNextFrame=true;}});
function captureFresh(){state.fresh={options:saveOptions(),threshold:$('threshold').value,precision:state.precision?.save(),graphs:state.workbench?.save()?.graphs};}
function resetSceneSettings(){
 const f=state.fresh;if(!f)return;
 restoreOptions(Object.fromEntries(Object.entries(f.options).filter(([k])=>!KEEP_OPTIONS.has(k))));
 $('threshold').value=f.threshold;state.precision?.restore(f.precision);
 startMethods(f.graphs);
 state.referenceOrigin=null;state.referenceFailure=null;
}
state.resetSceneSettings=resetSceneSettings;
// Replay, Redraw and layer review: the vertical axis of a click is restored before its camera
// (the recorded orbit state is in the world system, which depends on the axis)
setPoseAxis(async rec=>{
 const up=axisOfRecord(rec);if(!up||!UP_AXES[up]||up===state.sceneUp)return;
 applyUpAxis(up,false);if(state.current)state.current.sceneUp=up;
 message('Up axis set to '+prettyUp(up)+' as recorded for '+(rec.id||'this click')+'.');
 await afterPaint();
});
state.applyUpAxis=applyUpAxis;state.toSource=toSource;state.toWorld=toWorld;state.projectSource=p=>project(camera(),toWorld(p));
const afterPaint=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
// click/drag threshold (CSS pixels from the press point) and tolerance on the shift of the target point
// between the view shown at the press and the view of the measurement (framebuffer pixels). Set in Options,
// saved in the project and recorded in every click (record.pointer).
const CLICK={dragPx:4,tolerancePx:1};
registerOptions('click',{save:()=>({...CLICK}),restore:o=>{
 if(Number.isFinite(Number(o?.dragPx))&&Number(o.dragPx)>=1)CLICK.dragPx=Number(o.dragPx);
 if(Number.isFinite(Number(o?.tolerancePx))&&Number(o.tolerancePx)>0)CLICK.tolerancePx=Number(o.tolerancePx);}});
// Shift on the screen (framebuffer pixels) of the target point: the point on the pixel ray in view a, at the
// distance of the orbit focus, reprojected with view b. View and projection matrices by columns (PlayCanvas).
function aimShift(a,b,css,dist){
 if(a.w!==b.w||a.h!==b.h)return Infinity;
 const rect=state.viewer.app.graphicsDevice.canvas.getBoundingClientRect();
 const px=css[0]*a.w/rect.width,py=css[1]*a.h/rect.height,P=a.projection,V=a.view;
 const nx=2*px/a.w-1,ny=1-2*py/a.h;
 let d=[(nx+P[8])/P[0],(ny+P[9])/P[5],-1];const n=Math.hypot(...d);d=d.map(x=>x/n*dist);
 const X=[0,1,2].map(j=>[0,1,2].reduce((s,i)=>s+V[j*4+i]*(d[i]-V[12+i]),0));  // world = R^T (eye - t)
 const B=b.view,Q=b.projection,e=[0,1,2].map(i=>B[i]*X[0]+B[4+i]*X[1]+B[8+i]*X[2]+B[12+i]);
 const cx=Q[0]*e[0]+Q[4]*e[1]+Q[8]*e[2]+Q[12],cy=Q[1]*e[0]+Q[5]*e[1]+Q[9]*e[2]+Q[13],cw=Q[3]*e[0]+Q[7]*e[1]+Q[11]*e[2]+Q[15];
 return Math.hypot((cx/cw+1)/2*b.w-px,(1-cy/cw)/2*b.h-py);
}
async function measureAt(x,y){
 // if AutoTriangulate of an earlier click is running (with the camera of that click), the new click waits only for that
 // calculation; the view of the user is already restored when it ends
 if(!state.busy&&state.atQueue?.running){message('AT of a previous click is finishing…');await state.atQueue.waitRunning();}
 if(state.busy)return;
 if(isDown()){showGuard();message('Restart the stopped service before the next click.');return;}  // no half-finished clicks
 if(![$('projectT'),$('greenQ'),$('yellowQ'),$('threshold')].every(e=>e.reportValidity()&&Number.isFinite(Number(e.value))&&Number(e.value)>=0.0001)){message('Enter a valid tolerance. Minimum 0.0001.');return;}
 const started=performance.now();
 state.lrp?.beginClick();  // a new measurement click closes the pending choice of the candidate
 if($('precisionStatus'))$('precisionStatus').textContent='';  // the LRP status line must not keep the text of an earlier click
 let followUp,clicked;
 await operation(async()=>{
  const v=state.viewer;if(!v?.state.loaded)throw Error('Wait until the scene is ready.');
  const oldInput=v.state.inputEnabled,oldCapture=v.metrology.viewer.metrologyCapture;
  const before=editSnapshot(),historyLength=state.editHistory.length;
  const queryCache=new Map(),reference=state.reference;
  state.clickQueries=queryCache;
  v.state.inputEnabled=false;
  state.atQueue?.hold(true);  // the queue does not start during a click
  let record;
  try{
   ++previewStamp;pointer=null;
   record=state.records.begin(x,y);clicked=record;record.reference_mode=state.modeUi?.active()??null;  // reference active at the click
   if(state.clickInfo)record.pointer={...state.clickInfo};  // press, release, threshold, tolerance, shift
   state.session?.begin(record);
   record.visibleMethods={};
   const methods=selectedMethods().slice();
   const valid=()=>state.records.owns(record)&&state.viewer===v&&state.records.sameView(record)&&!state.cancel;
   let appended=before.points.length;
   const publish=()=>{
    if(!valid())throw Error('View changed. Repeat the click.');
    const order=Object.entries(record.results).filter(([k,p])=>p.status==='VALID'&&!record.visibleMethods[k]);
    if(!order.length)return;
    const uiStart=performance.now();
    state.pair=state.points.slice(before.points.length);
    // the Inspector is not filled method by method: it appears once, at the end of the click, with all the methods
    $('inspection').hidden=true;
    table(appended);appended=state.points.length;
    state.records.refresh();
    message(state.blind?record.id+' · measuring (blind acquisition)':record.id+' measured');  // coordinates only in their own box, on request
    const uiMs=performance.now()-uiStart;
    for(const [key] of order)record.visibleMethods[key]={resultMs:performance.now()-started,uiMs};
    void afterPaint().then(()=>{if(state.records.owns(record)){
     for(const [key] of order)record.visibleMethods[key].presentedMs=performance.now()-started;
    }});
   };
   const collect=methods=>collectMeasurements(x,y,{methodsOverride:methods,skipDrawing:true,record,onPoint:publish});
   if(methods.includes('Picker'))await collect(['Picker']);
   if(!valid())throw Error('View changed. Repeat the click.');
   v.metrology.viewer.metrologyCapture=true;
   const precision=state.precision.enabled||state.precision.recording
     ?await state.precision.measure(record,x,y,publish)
     :null;
   if(state.centreInspector.enabled)await state.centreInspector.inspect(x,y,state.centreInspector.config.mode==='Measure',record);
   publish();
   // AutoTriangulate does not hold the click: it is queued with the record of the click and runs later, with the
   // camera recorded at the click (np1-atqueue.mjs). It runs inside the click only for Replay and Redraw (they repeat a
   // recorded click to compare the methods) and when there is no queue (state.atInline, for tests)
   if(methods.includes('Complete')){
    if(state.atQueue&&!state.atInline&&!record.replay&&!record.redraw)state.atQueue.add(record,x,y,{clickStarted:started});
    else await collect(['Complete']);
   }
   // Median depth and Max-contribution (baseline pickers on the ray) after all the other methods, from the click record
   if(state.baselines)await state.baselines.measure(record,publish);
   if(state.editorSE?.enabled)await state.editorSE.measure(record,publish);  // SuperSplat Editor, last, from the click record
   if(state.addedMethods)await state.addedMethods.measure(record,publish);  // added methods (picking_methods), after all the others
   if(!valid()){const diff=state.records.viewDiff?.(record)??[];record.viewDiff=diff;throw Error('View changed. Repeat the click.'+(diff.length?' ['+diff.join('; ')+']':''));}
   const points=state.points.slice(before.points.length);
   if(state.drawing){
    const drawingMethods=Object.keys(state.drawing.series);
    if(!appendDrawing(points.filter(p=>drawingMethods.includes(p.method)),drawingMethods,record))message('Drawing click skipped because a selected method failed.');
   }
   const resultMs=performance.now()-started;
   record.visibleTiming={resultMs};
   void afterPaint().then(()=>{if(state.records.owns(record))record.visibleTiming.presentedMs=performance.now()-started;});
   followUp=async()=>{
    // LRP layers requested after the click (same result as the picker, same Gaussians); the row of the session waits
    // for the layers, the next click does not
    const layersDone=precision?.layers?precision.layers(started).catch(e=>console.warn('LRP layers:',e)):null;
    const live=()=>state.records.owns(record)&&state.viewer===v&&state.records.sameView(record);
    const inspectLive=()=>live()&&!state.busy&&state.sameReferenceLoad(state.reference,reference)&&state.sameReference(record);
    // the E57 distances depend only on the measured point and on the E57, not on the view: they are written even if the
    // view changed after the measurement or another click has already started
    const refLive=()=>state.records.owns(record)&&state.sameReferenceLoad(state.reference,reference)&&state.sameReference(record);
    const query=xyz=>{
     const key=JSON.stringify(xyz);
     if(!queryCache.has(key))queryCache.set(key,request('reference',{xyz}));
     return queryCache.get(key);
    };
    const evaluations=async(referenceOnly=false)=>{
     // the E57 distances are computed at every click with the verified E57, even with the Inspector off.
     // The field cloud remains the state of the Inspector.
     if(!refLive()||!state.referenceVerified?.())return;
     const t=performance.now();
     await Promise.all([
      precision?.evaluate(inspectLive,query,{keep:refLive,referenceOnly}),
      ...points.filter(p=>['Picker','Complete','MedianDepth',SE_KEY].includes(p.method)||String(p.method).startsWith('added:')).map(async p=>{
       const result=record.results[p.method==='Picker'?'S':p.method==='Complete'?'AT':p.method];  // baseline pickers too
       try{
        const nearest=await query(p.xyz);
        if(refLive()&&result?.id===p.id&&state.points.includes(p)){
         const stamped={...nearest,referenceSHA256:record.referenceSHA256};
         Object.assign(p,{reference:stamped});Object.assign(result,{reference:stamped});
        }
       }catch(e){if(refLive()&&result?.id===p.id)result.referenceError=e.message;}
      })
     ]);
     record.inspectorMs=performance.now()-t;
     if(inspectLive()&&state.records.current()===record&&!state.busy){table();state.records.refresh();}
    };
    // Avoid drawing diagnostic SVG or reading a new depth frame before the
    // measurement has had an opportunity to appear in the viewport.
    await afterPaint();
    if(!state.records.owns(record)){state.session?.log(record,{inspector_state:'record_removed_before_evaluation'});return;}
    record.attachOptics?.();
    // M0 and distances from the mesh (they depend only on the ray and on the points of the click, not on the view)
    if(state.meshLoaded?.()&&record.dataset===state.current?.id)await state.meshView.measure(record);
    if(!live()||state.busy){
     if(record.profileStatus==='PENDING')record.profileStatus='UNAVAILABLE';
     // Inspector and profile no (they depend on the view), E57 distances yes
     let refState='not_available';
     try{if(refLive()&&state.referenceVerified?.()){await evaluations(true);refState='evaluated_after_view_change';}}catch(e){refState='error: '+e.message;}
     await layersDone;
     lrpAt(record);  // if AutoTriangulate is queued, this is written when it arrives
     await state.precision.commit(record);
     state.session?.log(record,{inspector_state:'not_evaluated_view_changed',reference_state:refState});
     saveRecovery();return;
    }
    await Promise.all([state.records.profile(record),evaluations(),layersDone]);
    // Inspector only after the click, all methods together and in the same format (failed ones too)
    if(state.records.owns(record)&&state.records.current()===record&&!state.busy&&state.viewer===v)display(points,[x,y]);
    if(state.records.owns(record)){
     if(state.records.current()===record&&!state.busy)state.records.refresh();
     lrpAt(record);  // if AutoTriangulate is queued, this is written when it arrives
     await state.precision.commit(record);
     state.session?.log(record,{inspector_state:record.cloud?'evaluated':'off'});
     saveRecovery();
    }
   };
  }catch(e){
   if(record&&(state.cancel||state.viewer!==v||!state.records.sameView(record)||record.invalidated)){
    record.invalidated=true;
    const previous=new Set(before.points.map(p=>p.id));
    state.points=state.points.filter(p=>p.dataset!==record.dataset||previous.has(p.id));
    state.pair=state.pair.filter(p=>p.dataset!==record.dataset||previous.has(p.id));
    for(const [key,p] of Object.entries(record.results))if(p.status==='VALID')record.results[key]={status:'INVALIDATED',reason:e.message};
    table();
   }
   state.session?.log(record,{click_error:e.message});
   throw e;
  }finally{
   state.atQueue?.hold(false);state.atQueue?.measured();
   state.clickQueries=null;
   v.state.inputEnabled=oldInput;v.metrology.viewer.metrologyCapture=oldCapture;v.app.renderNextFrame=true;
   if(record){delete record.precisionCentre;state.records.finish(record);}
   if(state.points.length!==before.points.length){state.editHistory.length=historyLength;rememberEdit(before,'insert measured point(s)')}
   saveRecovery();
  }
 });
 // the choice of the candidate (and the second click) open only after the "clic" row has been written
 if(followUp)void followUp().catch(error=>console.warn('Measurement diagnostics:',error)).finally(()=>state.lrp?.clickDone(clicked));
 else if(clicked)state.lrp?.clickDone(clicked);
}
async function collectMeasurements(clientX,clientY,{diagnostic=false,pickerWorld=undefined,comparison=false,skipDrawing=false,methodsOverride,record,onPoint}={}){
  const clickStarted=performance.now(),beforeEdit=diagnostic||skipDrawing?null:editSnapshot();
  const v=state.viewer;if(!v?.state.loaded)throw Error('Wait until the scene is ready.');
  const previousInput=v.state.inputEnabled,previousCapture=v.metrology.viewer.metrologyCapture;
  ++previewStamp;pointer=null;v.state.inputEnabled=false;
  const cam=v.metrology.global.camera,localPosition=cam.getLocalPosition().clone(),localRotation=cam.getLocalRotation().clone(),original=camera();
  const cameraSettings={fov:cam.camera.fov,horizontalFov:cam.camera.horizontalFov,aspectRatio:cam.camera.aspectRatio,aspectRatioMode:cam.camera.aspectRatioMode};
  const restoreOriginalPose=()=>{cam.setLocalPosition(localPosition);cam.setLocalRotation(localRotation);Object.assign(cam.camera,cameraSettings);};
  const rect=v.app.graphicsDevice.canvas.getBoundingClientRect(),xy=[clientX*original.w/rect.width-.5,clientY*original.h/rect.height-.5];
  const methods=methodsOverride??(comparison?['Picker','Complete']:selectedMethods().slice());
  if(!methods.length){v.state.inputEnabled=previousInput;throw Error('Enable at least one measurement method.');}
  let pivot=null,pickerMs=0;
  const paired=[],failures=[],frameCache=new Map();let physicalFrames=0,lastProgress=-Infinity;
  const progressMessage=text=>{const t=performance.now();if(t-lastProgress>=100){lastProgress=t;message(text);}};
  try{
   const picked=methods.some(m=>m==='Picker'||m==='Orbit')?(pickerWorld!==undefined?(pickerWorld?{x:pickerWorld[0],y:pickerWorld[1],z:pickerWorld[2]}:null):await v.metrology.picker.pick(clientX/rect.width,clientY/rect.height)):null;
   pivot=picked&&arr(picked);pickerMs=performance.now()-clickStarted;
   for(const method of methods){
    const methodStarted=performance.now();
    const physicalBefore=physicalFrames;
    const raw={trackSummary:[],solveSummary:[],views:[],tracking:[],calls:[],recording:diagnostic?'ENABLED':'DISABLED',normalImagesDefinition:'parallel camera orientations; 10/20/30 px translations'};
    restoreOriginalPose();
    try{
     let p;
     if(method==='Picker'){
      if(!pivot)throw Error('No Gaussian surface under the click.');
      const details={world:pivot.slice(),sigma:null,rms:null,used:1,images:1,accuracy:null};
      p=record?{method,xyz:toSource(pivot),...details}:await compared(method,pivot,details);
     }else{
      v.metrology.viewer.metrologyCapture=true;
      // Copy the displayed scene once, directly between rendering and presentation.
      v.app.render();
      const frozen=$('freeze');frozen.width=original.w;frozen.height=original.h;
      frozen.getContext('2d').drawImage(v.app.graphicsDevice.canvas,0,0);Object.assign(frozen.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});frozen.hidden=false;
      v.metrology.navCursor?.hoverRing.hide();v.metrology.navCursor?.targetRing.hide();
      const roi=v.roiCapture;
      const fast=method==='Complete'&&$('fastLocal')?.checked===true;
      // Fast GPU reading (reused buffers), if active, also without the FAST local subset.
      roi.begin(fast||(state.atFastReadback===true&&v.app.graphicsDevice.isWebGPU));
      let result,lastFailure,subset;
      try{
       for(const contextFactor of method==='Orbit'&&$('wider').checked?[1,2,4]:[1]){
        let syntheticPose=original;
        try{
         const adaptiveOrbit=method==='Complete'&&$('adaptiveOrbit')?.checked===true;
         const tracker=v.app.graphicsDevice.isWebGPU?(v.adaptiveTracker??=new TrackingPool()):v.tracker;
         raw.orbitScheduling=adaptiveOrbit?'adaptive parallel arms':'baseline';
         let translationSubset=false;
         const host={prepareTranslation:fast?async()=>{
          const plan=await api('plan',{method:'Translation',depth:original.distance,fx:original.f,fy:original.f});
          subset=localViews(v,original,null,xy,plan.filter(p=>p.pixels<=30&&p.pixels%10===0));
          raw.fastTranslation=subset.stats;translationSubset=true;return plan;
         }:undefined,prepareOrbit:pivot=>{
          if(!fast)return;
          subset.close();subset=null;translationSubset=false;
          subset=localViews(v,original,pivot,xy);raw.fastLocal=subset.stats;
         },prefetchOrbit:!adaptiveOrbit&&v.app.graphicsDevice.isWebGPU,camera:()=>({...original,w:v.app.graphicsDevice.canvas.width,h:v.app.graphicsDevice.canvas.height}),
          capture:center=>{
           if(translationSubset&&center.some((value,i)=>Math.abs(value-xy[i])>100))throw Error('Tracked window outside FAST translation selection.');
           const key=[...syntheticPose.eye,...syntheticPose.forward,...syntheticPose.up,syntheticPose.f,syntheticPose.w,syntheticPose.h,...center].join('/');
           if(frameCache.has(key))return frameCache.get(key).then(f=>({...f,timing:{renderMs:0,readMs:0,grayMs:0}}));
           physicalFrames++;const requestedPose=diagnostic?structuredClone(syntheticPose):null,requestedCenter=diagnostic?center.slice():null,rawId='V'+physicalFrames;
           const captured=roi.capture(syntheticPose,center).then(f=>{const gray=f.gray;if(diagnostic)raw.views.push({id:rawId,pose:requestedPose,center:requestedCenter,origin:f.origin,width:f.width,height:f.height,grayBase64:bytesBase64(gray),encoding:'base64 uint8 grayscale, row-major',timing:f.timing});return {...f,gray,rawId};});frameCache.set(key,captured);return captured;
          },setPose:p=>{syntheticPose=p;},track:async(a,b,at)=>{const result=await tracker.track(a,b,at);raw.trackSummary.push({...result,at:at.slice()});if(diagnostic)raw.tracking.push({previous:a.rawId,current:b.rawId,startPixel:at.slice(),result:structuredClone(result)});return result;},api:async(route,body)=>{try{const result=await api(route,body);if(route==='solve')raw.solveSummary.push({observations:body.observations?.length,success:result.success,message:result.message});if(diagnostic)raw.calls.push({route,request:structuredClone(body),response:structuredClone(result)});return result;}catch(e){if(diagnostic)raw.calls.push({route,request:structuredClone(body),error:e.message});throw e;}},
          progress:()=>progressMessage(method==='Complete'?'AT running…':method+'…'),cancelled:()=>state.cancel};
         const options={orbitMode:$('branches').value,translationMaximum:Number($('translation').value),contextFactor,orbitMax:state.atOrbitMax??Number($('atOrbitMax')?.value||24),completeTranslationMax:state.atTranslationMax??Number($('atTranslationMax')?.value||30),solutionMode:state.atSolution??($('atSolution')?.value||'ray')};
         result=method==='Complete'?await acquireComplete(host,xy,options):await acquire(host,method,xy,pivot,options);break;
        }catch(e){lastFailure=e;if(state.cancel)throw e;}
       }
      }finally{try{subset?.close();}finally{roi.end();}}
      if(!result)throw lastFailure;
      const details={...result,...sourceUncertainty(result)};
      // AT uncertainty in both modes, in the file system (the point does not change).
      // joint = joint 3D solution (sigma and covariance); onRay = point constrained to the click ray (sigma along the
      // ray from the curvature of the loss, indicative), in file units
      if(result.jointWorld||result.onRay){const Mw=entity().getWorldTransform().data,sc=Math.hypot(Mw[0],Mw[1],Mw[2])||1;
       details.np2Uncertainty={frame:'source file',point:result.onRay?'on the clicked ray':'joint 3D',
        joint:{xyz:result.jointWorld?toSource(result.jointWorld):null,sigma:details.sigma??null,covariance:details.covariance??null},
        onRay:result.onRay?{depthSigma:Number.isFinite(result.onRay.depthSigma)?result.onRay.depthSigma/sc:null,depth:Number.isFinite(result.onRay.depth)?result.onRay.depth/sc:null,
         scalePx:result.onRay.scalePx,medianResidualPx:result.onRay.medianResidualPx,inliers:result.onRay.inliers,observations:result.onRay.observations}:null};}
      if(fast)details.fastSelection={translation:raw.fastTranslation,orbit:raw.fastLocal};
      p=record?{...details,method,xyz:toSource(result.world)}:await compared(method,result.world,details);p.xyz=toSource(result.world);
     if(result.candidate?.world)p.candidateSourceXYZ=toSource(result.candidate.world);
     if(diagnostic)p.rawAcquisition=raw;
     }
     p.id=diagnostic?'diagnostic-'+method:'P'+String(state.nextId++).padStart(3,'0');p.name=p.id+'-'+(methodNames[method]||method);p.color=defaultColors[method];p.dataset=state.current.id;p.datasetName=state.current.name;p.datasetSHA256=state.current.sha256;
     if(record)p.referenceSHA256=record.referenceSHA256;
     p.residentSplats=v.app.stats.frame.gsplats;p.quality=v.state.quality;
     p.durationMs=performance.now()-methodStarted+(['Picker','Orbit'].includes(method)?pickerMs:0);
     p.pickerUsed=method==='Picker'||method==='Orbit';p.newRoiFrames=physicalFrames-physicalBefore;p.physicalFramesInClick=physicalFrames;
     paired.push(p);if(!diagnostic){state.points.push(p);state.records.results([p],[],record);if(onPoint)onPoint();else if(methods.length>1)state.records.refresh();}
    }catch(e){state.lastError=method+': '+e.message;failures.push({method,status:'FAIL',error:e.message,failure:failureOf(e,{method:true}),tracking:raw.trackSummary,solves:raw.solveSummary,rawAcquisition:diagnostic?raw:null});message(state.lastError);if(state.cancel)throw e;}
    finally{restoreOriginalPose();}
   }
   if(diagnostic)return {points:paired,failures,methods};
   if(!skipDrawing){state.pair=paired;display(paired,[clientX,clientY]);}
   for(const failure of failures){
    if($('inspector').getAttribute('aria-pressed')!=='true'||record)continue;  // in the complete click the failed methods are rows of the final Inspector
    const row=document.createElement('div');
    row.textContent=methodNames[failure.method]+' · '+failureText(failure)+' · '+failure.error;
    $('inspection').append(row);$('inspection').hidden=false;
   }
   state.records.results(onPoint?[]:paired,failures,record);if(skipDrawing){if($('readout').textContent==='AT running…'){message('AT done');setTimeout(()=>{if($('readout').textContent==='AT done')message('');},2500);}return paired;}const drawingAdded=skipDrawing||appendDrawing(paired,methods);table();saveRecovery();
   state.lastDurationMs=performance.now()-clickStarted;
   // at most «AT done», and only for a short time; an error takes one line
   {const s=state.lastError?displayText(state.lastError).replace(/\s+/g,' ').slice(0,90):paired.some(p=>p.method==='Complete')?'AT done':'';message(s);if(s==='AT done')setTimeout(()=>{if($('readout').textContent==='AT done')message('');},2500);}
   return paired;
  }finally{
   v.roiCapture?.end();
   restoreOriginalPose();
   v.metrology.viewer.metrologyCapture=previousCapture;v.state.inputEnabled=previousInput;v.app.renderNextFrame=true;$('freeze').hidden=true;
   if(!diagnostic&&!skipDrawing&&state.points.length!==beforeEdit.points.length){rememberEdit(beforeEdit,'insert measured point(s)');saveRecovery();}drawMarkers();requestAnimationFrame(drawMarkers);if(diagnostic){cam.getWorldTransform?.();v.app.render();}
  }
}
state.measureAt=measureAt;state.api=api;
async function openDataset(dataset){
 if(Number.isInteger(dataset.catalogIndex)){Object.assign(dataset,await api('catalog-scene?index='+dataset.catalogIndex));delete dataset.catalogIndex;}
 state.opacity?.beforeSceneChange();state.ortho?.beforeSceneChange();if(state.current&&state.current.id!==dataset.id){state.editorSE?.destroy();await detachReference(false);await state.meshView?.close({notify:false});state.editHistory=[];state.undoEdit=null;if(!state.restoringProject)resetSceneSettings();}
 // default T of the scene (catalogue or remembered PLY), set before loading; a reopened project
 // keeps its own T (the Record window warns if it differs from the T of the scene)
 await state.sceneT?.onOpen(dataset,{restoring:!!state.restoringProject});
 let prepared;
 try{prepared=await prepareFrame(dataset);state.precisionPreparationError=null;}
 catch(e){state.precisionPreparationError=e.message;prepared={frame:{origin:[0,0,0],convention:'Original scene as supplied to the renderer'},render_url:null};}
 const old=state.viewer;
 let savedCamera=null;
 if(old?.state.loaded&&state.current?.id===dataset.id){
  const c=old.metrology.viewer.cameraManager.camera;
  savedCamera={position:arr(c.position),angles:arr(c.angles),distance:c.distance,fov:c.fov};
 }
 if(old){state.precision?.releaseScene();state.records?.releaseScene();state.centreInspector?.releaseScene();old.rayPointerCleanup?.();old.roiCapture?.destroy();old.tracker?.close();old.adaptiveTracker?.close();old.destroy();}state.viewer=null;state.frame=prepared.frame;state.current=dataset;state.hover=null;state.pair=[];state.selection.clear();$('inspection').hidden=true;
 const observation=observeSceneLoad(dataset,state,message);
 observation.stage('Creating Gaussian renderer');
 // the format is read from the extension: a catalogue name such as "Name (share.ply)" does not end with it, so the file is used
 const contentUrl=prepared.render_url||dataset.url;
 const contentFilename=/\.(ply|splat|sog|spz|json)$/i.test(dataset.name||'')?dataset.name:decodeURIComponent(String(contentUrl).split(/[?#]/)[0].split('/').pop()||dataset.name);
 const v=await createViewer({container:$('viewer'),contentUrl,contentFilename,
  settings:{version:2,background:{color:[.12,.12,.12]},tonemapping:'none',cameras:[],animTracks:[],annotations:[],startMode:'default',
   postEffectSettings:{sharpness:{enabled:false,amount:0},bloom:{enabled:false,intensity:.1,blurLevel:2},grading:{enabled:false,brightness:1,contrast:1,saturation:1,tint:[1,1,1]},vignette:{enabled:false,intensity:.5,inner:.3,outer:.75,curvature:1},fringing:{enabled:false,intensity:.5}}},
  renderer:new URLSearchParams(location.search).get('renderer')||'webgpu',lang:'en',ui:true,nofx:true,noanim:true,hpr:true,onLoadStage:observation.stage});
 state.viewer=v;
 api('scene-opened',{sha256:dataset.sha256||dataset.id}).catch(()=>{});  // folder of the E57 dialog = folder of the PLY
 await observation.ready(v);
 v.state.quality='max';
 const splat=entity(),parent=splat.parent;
 v.displayRoot=new v.metrology.engine.Entity('Metrology display basis',v.app);parent.addChild(v.displayRoot);splat.reparent(v.displayRoot);
 state.clipBound=clipBoundAtLoad(splat);state.clipPlanesAsZ=clipPlanesAsZ;v.app.on('update',()=>{if(state.viewer===v&&state.sceneUp!=='+Z')clipPlanesAsZ();});
 // catalogue scene without an axis (upAxis missing, null or invalid) -> +Z, stated clearly
 const upMissing=Number.isInteger(dataset.catalogScene)&&!normalUp(dataset.sceneUp)&&!normalUp(dataset.upAxis)&&!state.restoringProject;
 applyUpAxis(upAxisFor(dataset),true);dataset.sceneUp=state.sceneUp;
 await state.meshView?.attach();  // mesh layer on the new renderer
 state.concentratedSceneFraming=savedCamera?null:fitConcentratedScene(v,splat);
 const levels=splat.gsplat.resource.octree?.lodLevels||1;$('lodLevel').replaceChildren();for(let i=0;i<levels;i++){const option=document.createElement('option');option.value=i;option.textContent='LOD '+i+(i===0?' (finest)':'');$('lodLevel').append(option);}$('lodLevel').value=levels-1;$('lodControls').hidden=levels===1;if(levels>1){const opt=new Option('Dynamic', '-1');$('lodLevel').prepend(opt);$('lodLevel').value='-1';}
 v.roiCapture=new RoiCapture(v);
 v.tracker=new TrackerSocket();
 v.metrology.global.metrologyMeasurement=state.selectMode||$('picker').getAttribute('aria-pressed')==='true';
 state.nav?.attach(v);  // navigation gestures and camera lock in Measure mode (np2-nav.mjs)
 if(savedCamera){
  v.state.cameraMode='orbit';const manager=v.metrology.viewer.cameraManager,c=manager.camera;
  c.position.set(...savedCamera.position);c.angles.set(...savedCamera.angles);c.distance=savedCamera.distance;c.fov=savedCamera.fov;manager.snap();v.app.renderNextFrame=true;
 }
 const canvas=v.app.graphicsDevice.canvas;let down=null,lastDrawingRight=-Infinity;
 let rayDownPoint=null;
 const rayTarget=e=>{
  if(state.viewer!==v||!state.opacity?.enabled||e.button!==0)return false;
  if(e.target.closest?.('button,input,select,textarea,a,dialog,[role="button"],[role="dialog"],#toolbar,#opacityPanel'))return false;
  const r=canvas.getBoundingClientRect();return $('viewer').contains(e.target)&&e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;
 };
 const rayDown=e=>{rayDownPoint=rayTarget(e)?[e.clientX,e.clientY]:null;};
 const rayUp=e=>{const start=rayDownPoint;rayDownPoint=null;if(!start||!rayTarget(e))return;if(Math.hypot(e.clientX-start[0],e.clientY-start[1])>6){message('Ray opacity · camera drag detected; click without dragging to capture a curve.');return;}e.preventDefault();e.stopImmediatePropagation();down=null;const r=canvas.getBoundingClientRect();state.opacity.click(e.clientX-r.left,e.clientY-r.top);};
 const rayCancel=()=>{rayDownPoint=null;};
 document.addEventListener('pointerdown',rayDown,true);document.addEventListener('pointerup',rayUp,true);document.addEventListener('pointercancel',rayCancel,true);
 v.rayPointerCleanup=()=>{document.removeEventListener('pointerdown',rayDown,true);document.removeEventListener('pointerup',rayUp,true);document.removeEventListener('pointercancel',rayCancel,true);};
 canvas.tabIndex=0;
 // Click separated from drag, and measurement with the pose and the pixel of the press.
 // Cause of "View changed": the vendor orbit is damped and the vendor redraws only if the camera moves by at least
 // 1e-4; at the end of a movement the camera keeps sliding without a redraw, and an exact check of the matrices
 // would refuse the click. So, with a click tool active:
 // - at the press the inertia is stopped (the controller snaps to the current pose) and pixel and view are stored;
 // - while the mouse stays within CLICK.dragPx of the press point, movements do not reach the camera (it is a click);
 //   beyond that, it is a normal drag of the view;
 // - at the release the measurement starts from the pixel of the press; if the target point has moved on the screen by
 //   more than CLICK.tolerancePx (wheel, keyboard), the shift is recorded with the click.
 let press=null;
 const manager=()=>v.metrology.viewer.cameraManager;
 // state of the orbit camera in the last two updates of the app (even without a redraw): if it changes, it is moving
 const camCopy=c=>[c.position.x,c.position.y,c.position.z,c.angles.x,c.angles.y,c.angles.z,c.distance,c.fov];
 const sameCam=(a,b)=>!a||!b||a.every((x,i)=>x===b[i]);
 let camPrev=null,camLast=null;
 v.app.on('update',()=>{if(state.viewer===v){camPrev=camLast;camLast=camCopy(manager().camera);}});
 const clickTool=()=>state.selectMode||state.ortho?.collectingPlane||$('picker').getAttribute('aria-pressed')==='true';
 const shownView=()=>{const c=v.metrology.global.camera.camera;return {view:Array.from(c.viewMatrix.data),projection:Array.from(c.projectionMatrix.data),
   w:v.app.graphicsDevice.width,h:v.app.graphicsDevice.height};};
 const pressDown=e=>{
  if(e.button!==0||state.viewer!==v||state.opacity?.enabled||e.target!==canvas)return;
  if(press&&press.id!==e.pointerId)return;
  const r=canvas.getBoundingClientRect(),tool=clickTool();
  // press while AutoTriangulate of an earlier click runs with the camera of that click (the screen shows a still image
  // of the user's view): the camera is not touched; the view is read after the calculation (clickMeasure)
  const duringAT=!!state.atQueue?.running;
  const moving=!duringAT&&(!sameCam(camPrev,camLast)||!sameCam(camLast,camCopy(manager().camera)));
  press={id:e.pointerId,x:e.clientX,y:e.clientY,cx:e.clientX-r.left,cy:e.clientY-r.top,t:performance.now(),max:0,drag:false,tool,
   shown:shownView(),distance:manager().camera.distance,moving,stopped:false,wheel:0,duringAT,mode:state.nav?.mode??null};  // mode at the press (Ctrl or Space can be released before the measurement)
  // inertia stopped at the press, only if the camera is still moving (a still camera is not touched: the click stays
  // bit-for-bit identical to a measurement called by the program at the same pixel). A redraw is always requested: the
  // displayed matrix can be that of the last redraw, left behind after the end of the movement below the redraw
  // threshold of the vendor (main cause of "View changed")
  if(tool&&!state.busy&&!duringAT){if(moving){manager().snap();press.stopped=true;}v.app.renderNextFrame=true;}
 };
 const pressMove=e=>{
  if(!press||e.pointerId!==press.id||press.drag)return;
  const d=Math.hypot(e.clientX-press.x,e.clientY-press.y);press.max=Math.max(press.max,d);
  if(d<CLICK.dragPx){if(press.tool)e.stopImmediatePropagation();return;}  // below the threshold: it is a click, the camera does not move
  press.drag=true;  // above the threshold: drag of the view (the vendor gets the movement from the press point)
 };
 const pressWheel=e=>{if(press&&e.target===canvas)press.wheel++;};
 window.addEventListener('pointerdown',pressDown,true);window.addEventListener('pointermove',pressMove,true);window.addEventListener('wheel',pressWheel,true);
 const prevCleanup=v.rayPointerCleanup;
 v.rayPointerCleanup=()=>{prevCleanup?.();window.removeEventListener('pointerdown',pressDown,true);window.removeEventListener('pointermove',pressMove,true);window.removeEventListener('wheel',pressWheel,true);};
 canvas.addEventListener('pointerdown',e=>{if(e.button===0){down=[e.clientX,e.clientY];canvas.focus({preventScroll:true});}});
 canvas.addEventListener('pointercancel',e=>{if(press?.id===e.pointerId)press=null;});
 canvas.addEventListener('pointerup',e=>{
  const p=press&&press.id===e.pointerId?press:null;if(p)press=null;
  if(state.opacity?.enabled){down=null;return;}
  if(down&&e.button===0&&p&&!p.drag&&Math.hypot(e.clientX-p.x,e.clientY-p.y)<CLICK.dragPx){
   const info={version:'click-1',press_css:[p.cx,p.cy],release_css:[e.clientX-p.x+p.cx,e.clientY-p.y+p.cy],max_move_css:p.max,
    drag_threshold_css:CLICK.dragPx,tolerance_px:CLICK.tolerancePx,press_ms:performance.now()-p.t,camera_moving_at_press:p.moving,
    inertia_stopped:p.stopped,wheel_events:p.wheel};
   if(state.selectMode)selectAt(p.x,p.y,e.shiftKey,e.altKey);
   else if(state.ortho?.collectingPlane)state.ortho.planeClick(p.cx,p.cy);
   else if($('picker').getAttribute('aria-pressed')==='true'){if(state.workbench?.lensOn&&!state.drawing)state.workbench.pinLens(p.x,p.y);
    // the second click from another view is not a measurement (user clicks only: measureAt is always a new click)
    else if(!state.lrp?.pointerClick(p.cx,p.cy))void clickMeasure(p,info);}
  }down=null;
 });
 // Measurement of a user click: waits until the still pose is drawn, checks the shift of the target point between the
 // view shown at the press and the view of the measurement, then measures from the pixel of the press (like Replay).
 async function clickMeasure(p,info){
  // a click during the measurement of the previous one is not measured; a message says so
  if(state.busy){message('Still measuring the previous click: this click was not taken. Click again when it is done.');return;}
  // AutoTriangulate of an earlier click is running: wait only for that calculation; then the displayed view is again
  // the user's one (the same as the still image used to aim) and the press is compared with it
  if(p.duringAT||state.atQueue?.running){message('AT of a previous click is finishing…');await state.atQueue.waitRunning();
   if(state.viewer!==v)return;v.app.renderNextFrame=true;await afterPaint();p.shown=shownView();p.distance=manager().camera.distance;info.waited_for_at=true;}
  // the measurement starts only with drawn and stable matrices (two equal redraws in a row)
  let now=null,frames=0;
  for(;frames<12;frames++){
   v.app.renderNextFrame=true;await afterPaint();if(state.viewer!==v)return;
   const a=shownView();if(now&&a.w===now.w&&a.h===now.h&&a.view.every((x,k)=>x===now.view[k])&&a.projection.every((x,k)=>x===now.projection[k]))break;now=a;
  }
  info.refresh_frames=frames;info.view_refreshed=!p.shown.view.every((x,k)=>x===now.view[k]);
  const shift=aimShift(p.shown,now,[p.cx,p.cy],p.distance);
  info.view_shift_px=shift;info.focus_distance=p.distance;
  // The click is never refused because the view was moving. In Measure mode the camera is still (np2-nav.mjs) and the
  // view does not change; if it changes (outside Measure mode), the measurement uses the camera of this moment
  // and the shift is recorded (view_shift_px, view_moving)
  info.view_moving=!(shift<=CLICK.tolerancePx);info.nav_mode=p.mode??state.nav?.mode??null;
  state.clickInfo=info;
  try{await measureAt(p.cx,p.cy);}finally{state.clickInfo=null;}
 }
 canvas.addEventListener('pointermove',e=>{if(!e.buttons&&!state.busy){++previewStamp;const r=canvas.getBoundingClientRect();pointer=[e.clientX-r.left,e.clientY-r.top];if(state.drawing)drawMarkers();}});
 canvas.addEventListener('pointermove',e=>{if(state.opacity?.enabled){const r=canvas.getBoundingClientRect();state.opacity.pointerMove(e.clientX-r.left,e.clientY-r.top);}});
 canvas.addEventListener('pointerleave',()=>{pointer=null;++previewStamp;if(state.drawing)drawMarkers();if(!state.pair.length&&!state.opacity?.enabled)$('inspection').hidden=true;});
 canvas.addEventListener('contextmenu',e=>{if(state.drawing||performance.now()-lastDrawingRight<500){e.preventDefault();if(state.drawing)finishDrawing();}});
 canvas.addEventListener('pointerdown',e=>{if(e.button===2&&state.drawing){e.preventDefault();e.stopImmediatePropagation();}},true);
 canvas.addEventListener('pointerup',e=>{if(e.button===2&&state.drawing){e.preventDefault();e.stopImmediatePropagation();lastDrawingRight=performance.now();finishDrawing();}},true);
 v.app.on('postrender',drawMarkers);
 v.events.on('inputEvent',()=>{++previewStamp;});
 // at opening, a message says which axis is up and where to change it
 message((upMissing?'Ready · Up axis not set for this model, using +Z':'Ready · up '+prettyUp(state.sceneUp))+cleanNote(state.frame?.clean));
 table();
 state.opacity?.viewerReady();
 if(state.precisionPreparationError)message('Scene opened. Precision fitting unavailable. '+state.precisionPreparationError);
 void state.sceneT?.askIfNew({restoring:!!state.restoringProject});  // a PLY never seen before -> T is asked once
}
const validationPanel=document.createElement('div'),referenceBadge=document.createElement('span');
validationPanel.id='referenceValidation';validationPanel.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0';
referenceBadge.setAttribute('role','status');referenceBadge.id='referenceBadge';$('reference').after(referenceBadge);
// a click on the badge shows the full text in the message line; "Retry check" repeats the check at once
referenceBadge.addEventListener('click',()=>{if(referenceBadge.title)message(referenceBadge.title);});
const retryButton=document.createElement('button');retryButton.type='button';retryButton.id='referenceRetry';retryButton.hidden=true;retryButton.textContent='Retry check';
retryButton.title='Run the coordinate check of the E57 again now (it also retries by itself: after 5, 15, 30, 60 s, then every 2 min)';
retryButton.onclick=()=>{if(state.reference)void retryReference(state.reference.sourceSHA256,{manual:true});};
function setReferenceStatus(summary,details='',full=''){
 referenceBadge.textContent='E57 '+String(summary).split(' · ')[0].toLowerCase().slice(0,24);referenceBadge.title=full||summary;  // one word; full text when the mouse is over it
 referenceBadge.hidden=!summary||/^COMPATIBLE\b/.test(summary);
 validationPanel.textContent=details;
 // the details of the check (limits, centers, overlap) are in a collapsible section of the panel
 const settings=$('np1RefBody')||$('precisionSettings');
 if(settings && validationPanel.parentNode!==settings)settings.prepend(validationPanel);
 if(validationPanel.parentNode && retryButton.parentNode!==validationPanel.parentNode)validationPanel.after(retryButton);
 window.dispatchEvent(new CustomEvent('np1-reference',{detail:{summary}}));
}
// the reference job ALWAYS ends with a clear state on the badge (COMPATIBLE, UNVERIFIED but usable, INCOMPATIBLE
// with the reason, NO REFERENCE with the reason), even if the host job fails (for example, disk full while the
// index is saved): it must not stay on "Checking reference coordinates" forever.
const oneLine=s=>String(s||'').replace(/\s+/g,' ').trim().slice(0,220);
async function setReference(id){
 state.reference=null;state.referenceDatasetId=null;state.hover=null;state.centreInspector?.releaseScene();state.records?.refresh();table();$('inspection').hidden=true;setReferenceStatus('CHECKING · Opening the E57…');
 message('Opening the E57 reference…');
 const started=performance.now();
 let r,firstTime=false;
 try{
  const job=await api('reference-start',{id});state.referenceJob=job.id;indexProgress('Checking reference index');
  let lastPhase='';
  while(true){
   const current=await api('reference-job?id='+encodeURIComponent(job.id));
   indexProgress(current.phase+(current.points?' · '+current.points.toString()+' points':''),current.points,current.total);
   if(current.phase&&current.phase!==lastPhase){lastPhase=current.phase;setReferenceStatus('CHECKING · '+current.phase);}
   // index not in the cache → panel "Point cloud loaded for the first time" with a progress bar
   if(current.status==='running'&&(current.firstTime===true||isBuildPhase(current.phase)))firstTime=true;
   if(firstTime&&current.status==='running')cloudJob.show(current);
   if(current.status==='complete'){r=current.result;break;}
   if(current.status==='cancelled')throw Error('E57 opening cancelled. Nothing was kept: the next opening starts again.');
   if(current.status==='failed')throw Error(current.error||'E57 opening failed.');
   if(state.cancel)await api('reference-cancel',{id:job.id});
   await new Promise(resolve=>setTimeout(resolve,80));
  }
 }catch(e){
  state.referenceFailure={id:String(id),reason:e.message,at:new Date().toISOString()};
  setReferenceStatus('NO REFERENCE · '+oneLine(e.message),'E57 not loaded.\n'+e.message);
  saveRecovery();
  throw Error('E57 not loaded: '+e.message);
 }finally{state.referenceJob=null;indexProgress(null);cloudJob.hide();}
 state.referenceFailure=null;
 state.referenceOrigin=String(id).startsWith('catalog-reference:')||id==='monument-reference'?id:'file';
 state.referenceFirstBuild=firstTime;
 setReferenceStatus('CHECKING · Comparing the E57 with the Gaussian scene (file coordinates)…');
 // the check works in the file system (GS centers and E57 points as they are in the files), whatever the Up axis is
 const validation=await checkReference(r.metadata.sourceSHA256);
 showReferenceCheck(validation);
 // the E57 is not detached if the check does not give COMPATIBLE
 state.reference={validation,...r.metadata,cacheAction:r.loaded?'LOADED FROM DISK':'BUILT AND SAVED',openMs:Math.round(performance.now()-started),loadId:Date.now()+'-'+(++referenceLoads)};state.referenceDatasetId=state.current?.id;$('inspector').setAttribute('aria-pressed',String(state.referenceVerified()));state.records?.refresh();table();saveRecovery();
 const status=validation.status||'UNVERIFIED';
 // the message says where the cache is (next to the data or next to the app) and why it is not next to the data
 message(r.metadata.name+' · '+r.metadata.count.toString()+' points · '+(r.loaded?'loaded from the cache':'first opening: index built and saved in the cache')+(r.cacheWhere?' '+r.cacheWhere:'')+(!r.loaded&&r.cacheNote?' ('+oneLine(r.cacheNote)+')':'')+' · '+status+(status==='COMPATIBLE'?'':' · '+oneLine(validation.reason)));
 retryCount=0;clearTimeout(retryTimer);
 if(validation.check_ran===false)scheduleReferenceRetry(r.metadata.sourceSHA256);
 else void referenceRegistration(r.metadata.sourceSHA256);
}
// ---------------------------------------------------------------- repeated check and GS–laser offset
// If the coordinate check could not run, it restarts by itself (5, 15, 30, 60 s, then every 2 min, while the same E57
// and the same scene stay open) and there is "Retry check"; the full reason is shown with the mouse over the badge and
// with a click on it; clicks made in the meantime record check_ran:false and the reason (reference.validation).
// After the check, the GS–laser offset (information only: it does not block, detach or transform anything), in units
// and in T, in the panel, in the message, in the state of the reference (project) and in the next clicks.
// The reference is updated with a new object (existing clicks keep the state of their own moment); running clicks
// recognize the same E57 from loadId (state.sameReferenceLoad), not from the identity of the object.
let referenceLoads=0,retryTimer=null,retryCount=0;
const RETRY_S=[5,15,30,60,120];
state.sameReferenceLoad=(a,b)=>a===b||(!!a&&!!b&&a.loadId!=null&&a.loadId===b.loadId);
async function checkReference(sha){
 try{return {...await post('reference-frame',{scene:state.current.id,reference:sha,tolerance:Number($('projectT').value)||0}),check_ran:true,checked_at:new Date().toISOString()};}
 catch(e){
  const down=e instanceof TypeError;  // the request does not reach the service (failed fetch): service stopped or blocked
  return {status:'UNVERIFIED',check_ran:false,service:down?'not responding':'responding',error:e.message,checked_at:new Date().toISOString(),
   reason:'Coordinate check could not run: '+(down?'the measurement service stopped':e.message)+'. Measurements and E57 distances are still computed; the check retries automatically (or Retry check).'};
 }
}
const unitsText=v=>Number.isFinite(v)?v.toFixed(Math.max(4,digits()))+' units':'—';
function registrationLine(reg){
 if(!reg)return '';
 if(reg.pending)return 'GS–laser offset: computing (information only)…';
 if(reg.error)return 'GS–laser offset not computed: '+reg.error;
 const T=Number($('projectT').value)||reg.T||0,r=T>0?reg.shift_norm/T:null;
 return 'GS–laser offset '+unitsText(reg.shift_norm)+(r!=null?' = '+r.toFixed(2)+' T: verdicts within '+r.toFixed(2)+' T of the limit may depend on the registration':'')+
  ' (95% interval '+unitsText(reg.shift_norm_ci95?.[0])+' – '+unitsText(reg.shift_norm_ci95?.[1])+'; point-to-plane gap '+unitsText(reg.point_plane_gap_before)+' → '+unitsText(reg.point_plane_gap_after)+
  ' after the shift; '+reg.samples+' opaque small Gaussian centers against the E57; information only, nothing is moved)';
}
function showReferenceCheck(validation){
 const status=validation.status||'UNVERIFIED';
 const summary=status==='COMPATIBLE'?'COMPATIBLE'
  :status==='INCOMPATIBLE'?'INCOMPATIBLE · '+oneLine(validation.reason)+' · E57 shown, distances off'
  :'UNVERIFIED · E57 loaded and usable · '+oneLine(validation.reason);
 // details on request, one line per item, at most 3 significant digits, no matrices;
 // the full text is in the title of the badge and in the session file (reference.validation)
 const sig=v=>Number.isFinite(v)?String(Number(Number(v).toPrecision(3))):'—',reg=validation.registration,Tn=Number($('projectT').value)||reg?.T||0;
 const lines=[status.toLowerCase()+(status!=='COMPATIBLE'&&validation.reason?' · '+oneLine(validation.reason).slice(0,90):'')];
 if(reg?.pending)lines.push('offset · computing…');else if(reg?.error)lines.push('offset · not computed');
 else if(reg&&Number.isFinite(reg.shift_norm)){lines.push('offset '+sig(reg.shift_norm)+(Tn>0?' · '+(reg.shift_norm/Tn).toFixed(2)+' T':''));
  if(reg.shift_norm_ci95)lines.push('95% '+sig(reg.shift_norm_ci95[0])+' – '+sig(reg.shift_norm_ci95[1]));
  if(Number.isFinite(reg.point_plane_gap_before))lines.push('gap '+sig(reg.point_plane_gap_before)+' → '+sig(reg.point_plane_gap_after));
  if(reg.samples)lines.push('centres '+reg.samples);}
 if(validation.overlap_lengths)lines.push('overlap '+validation.overlap_lengths.map(sig).join(' / '));
 if(validation.supported_region_fraction!=null)lines.push('supported '+Number(validation.supported_region_fraction).toFixed(2));
 setReferenceStatus(summary,lines.join('\n'),[summary==='COMPATIBLE'?'COMPATIBLE':status,validation.reason,registrationLine(validation.registration)].filter(Boolean).join(' · '));
 retryButton.hidden=validation.check_ran!==false;
}
function updateReference(sha,patch){
 // new object: existing clicks keep the reference state of their own moment
 if(!state.reference||state.reference.sourceSHA256!==sha)return false;
 state.reference={...state.reference,validation:{...state.reference.validation,...patch}};
 showReferenceCheck(state.reference.validation);$('inspector').setAttribute('aria-pressed',String(state.referenceVerified()));state.records?.refresh();table();saveRecovery();
 return true;
}
function scheduleReferenceRetry(sha){
 clearTimeout(retryTimer);
 const wait=RETRY_S[Math.min(retryCount,RETRY_S.length-1)];retryCount++;
 retryTimer=setTimeout(()=>void retryReference(sha),wait*1000);
}
async function retryReference(sha,{manual=false}={}){
 clearTimeout(retryTimer);retryTimer=null;
 if(!state.reference||state.reference.sourceSHA256!==sha||state.referenceDatasetId!==state.current?.id)return;  // E57 or scene changed
 const previous=state.reference.validation;
 setReferenceStatus('CHECKING · '+(manual?'Retrying the coordinate check…':'Retrying the coordinate check automatically (attempt '+retryCount+')…'),validationPanel.textContent,referenceBadge.title);
 const v=await checkReference(sha);
 if(!state.reference||state.reference.sourceSHA256!==sha)return;
 state.reference={...state.reference,validation:v};
 showReferenceCheck(v);$('inspector').setAttribute('aria-pressed',String(state.referenceVerified()));state.records?.refresh();table();saveRecovery();
 if(v.check_ran===false){scheduleReferenceRetry(sha);message('Coordinate check still could not run ('+oneLine(v.error)+'); next automatic attempt in '+RETRY_S[Math.min(retryCount-1,RETRY_S.length-1)]+' s.');return;}
 retryCount=0;
 message('Coordinate check done: '+v.status+(v.status==='COMPATIBLE'?'':' · '+oneLine(v.reason))+(previous?.check_ran===false?' (it could not run before: '+oneLine(previous.error)+')':''));
 void referenceRegistration(sha);
}
async function referenceRegistration(sha){
 if(!updateReference(sha,{registration:{pending:true}}))return;
 let reg;
 try{reg=await post('reference-registration',{scene:state.current.id,reference:sha,tolerance:Number($('projectT').value)||0});}
 catch(e){reg={error:e.message};}
 if(!updateReference(sha,{registration:reg}))return;
 if(!reg.error){const T=Number($('projectT').value)||reg.T||0;message('E57 offset '+(T>0?(reg.shift_norm/T).toFixed(2)+' T':String(Number(Number(reg.shift_norm).toPrecision(3)))));}
}
async function detachReference(notify=true){setReferenceStatus('');state.centreInspector?.releaseScene();await api('reference-clear',{});state.reference=null;state.referenceDatasetId=null;state.hover=null;state.referenceJob=null;$('inspection').hidden=true;state.records?.refresh();table();saveRecovery();if(notify)message('Reference cloud removed; serialized KD-tree cache retained.');}
state.detachReference=detachReference;
// Scenes and E57 reference declared in viewer/datasets.json, opened without the Windows dialog.
function installCatalogControls(data){
 const scenes=state.datasets.filter(d=>Number.isInteger(d.catalogIndex));
 if(scenes.length>1){
  const sel=document.createElement('select');sel.id='catalogScenes';sel.title='Scenes listed in viewer/datasets.json';
  sel.add(new Option('Catalog scene…',''));
  scenes.forEach((d,i)=>sel.add(new Option(d.name,String(i))));
  // a catalogue scene brings its own E57 (datasets.json, field "reference"), without restarting the host
  sel.onchange=()=>{const d=scenes[Number(sel.value)];sel.value='';if(d)operation(async()=>{const refId=d.referenceId;await openDataset(d);if(d.referenceId||refId)await setReference(d.referenceId||refId);});};
  $('open').after(sel);
 }
 if(data.referenceSource||scenes.some(d=>d.referenceId)){
  const b=document.createElement('button');b.type='button';b.id='catalogReference';
  b.textContent='Catalog E57';b.title='E57 of the current catalog scene (viewer/datasets.json)';
  b.onclick=()=>operation(()=>setReference(state.current?.referenceId||'monument-reference'));
  $('reference').after(b);
 }
}
state.setReference=setReference;state.openDataset=openDataset;
// after a service restarts, what was only in its memory is restored (E57 index and AT channel in the host, mesh in
// the measuring service); the points are kept, the missing distances are computed now
configureGuard({message,points:()=>state.points.length,save:()=>$('save').click()});
onRestored(kinds=>operation(async()=>{
 const v=state.viewer;
 if(kinds.includes('host')){
  if(v){v.tracker?.close();v.tracker=new TrackerSocket();v.adaptiveTracker?.close();v.adaptiveTracker=null;}
  const sha=state.reference?.sourceSHA256;
  if(sha){
   message('Loading the E57 again…');
   const job=await api('reference-start',{id:state.referenceOrigin&&state.referenceOrigin!=='file'?state.referenceOrigin:sha});let r;
   for(;;){r=await api('reference-job?id='+encodeURIComponent(job.id));if(r.status!=='running')break;await new Promise(q=>setTimeout(q,80));}
   if(r.status!=='complete'||r.result.metadata.sourceSHA256!==sha)throw Error('E57 not loaded again: '+(r.error||r.status)+'. Open it from the Project menu.');
  }
 }
 if(kinds.includes('service')){
  if(state.mesh?.paths){message('Loading the mesh again…');await state.meshView.reload();}
  if(state.reference?.validation?.check_ran===false)void retryReference(state.reference.sourceSHA256);
 }
 await fillDistances();saveRecovery();message('Service restarted · '+state.points.length+' measured point(s) kept.');
}));
async function fillDistances(){
 for(const o of state.records?.all?.()||[]){
  if(state.sameReference(o))for(const q of Object.values(o.results||{}))if(q?.status==='VALID'&&Array.isArray(q.xyz)&&!Number.isFinite(q.reference?.distance)){
   const stamped={...await request('reference',{xyz:q.xyz}),referenceSHA256:o.referenceSHA256},p=state.points.find(p=>p.id===q.id);
   q.reference=stamped;delete q.referenceError;if(p)p.reference=stamped;}
  if(o.mesh?.status==='FAILED'&&o.dataset===state.current?.id)await state.meshView.measure(o);
 }
 table();state.records?.refresh();drawMarkers();
}
// closest E57 point to a point of the source (used for the second surface chosen by the user)
state.nearestReference=xyz=>request('reference',{xyz});state.fillDistances=fillDistances;
$('lodLevel').onchange=()=>operation(async()=>{state.opacity?.release();const lv=Number($('lodLevel').value);if(lv<0){const g=entity().gsplat;g.lodRangeMin=0;g.lodRangeMax=g.resource.octree.lodLevels-1;state.viewer.app.renderNextFrame=true;message('Dynamic LOD');return}setLod(state.viewer,lv);await prepareLod(state.viewer,{progress:message,cancelled:()=>state.cancel});message('Fixed LOD '+$('lodLevel').value+' ready.');});
async function chooseFile(kind){if(document.pointerLockElement)document.exitPointerLock();document.activeElement?.blur?.();try{return await api('select?kind='+kind)}finally{state.viewer?.app.graphicsDevice.canvas.focus({preventScroll:true});}}
$('open').onclick=()=>operation(async()=>{const d=await chooseFile('scene');if(d.cancelled)return;if(!/\.ply$/i.test(d.name||''))throw Error('Open Gaussian Splatting reads PLY files.');if(!state.datasets.some(s=>s.id===d.id))state.datasets.push(d);await openDataset(d);});
$('reference').onclick=()=>operation(async()=>{const selected=await chooseFile('reference');if(!selected.cancelled)await setReference(selected.id);});
$('referenceFile').onchange=()=>operation(async()=>{
 const file=$('referenceFile').files[0];if(!file)return;if(!/\.e57$/i.test(file.name))throw Error('Choose an E57 reference cloud.');
 message('Reading reference file locally…');
 const controller=new AbortController();state.referenceUpload=controller;
 try{
  const response=await fetch('/api/upload?name='+encodeURIComponent(file.name),{method:'POST',body:file,signal:controller.signal});
  const selected=await response.json();if(!response.ok)throw Error(selected.error||'Reference file could not be read.');
  if(state.cancel)throw Error('Reference operation cancelled. Previous reference retained.');
  await setReference(selected.id);
 }finally{state.referenceUpload=null;}
});
for(const id of ['picker','inspector','ring'])$(id).onclick=()=>{const b=$(id);b.setAttribute('aria-pressed',String(b.getAttribute('aria-pressed')!=='true'));if(id==='picker'&&state.viewer)state.viewer.metrology.global.metrologyMeasurement=b.getAttribute('aria-pressed')==='true';if(id==='inspector')$('inspection').hidden=b.getAttribute('aria-pressed')!=='true';if(id==='ring')state.viewer?.metrology.navCursor?.hoverRing.hide();};
$('picker').onclick=()=>{if(state.opacity?.enabled){state.opacity.enable(false);$('picker').setAttribute('aria-pressed','true');if(state.viewer)state.viewer.metrology.global.metrologyMeasurement=true;return;}if(state.selectMode){setSelectMode(false);$('picker').setAttribute('aria-pressed','true');}else $('picker').setAttribute('aria-pressed',String($('picker').getAttribute('aria-pressed')!=='true'));if(state.viewer)state.viewer.metrology.global.metrologyMeasurement=$('picker').getAttribute('aria-pressed')==='true';};
$('select').onclick=()=>setSelectMode(!state.selectMode);$('clear').onclick=async()=>{
 const n=state.points.length;if(state.busy||state.drawing||!n&&!state.shapes.length&&!state.records?.all().length)return;
 const left=state.export115?.unsaved()||0;
 if(await ask('Clear '+n+' measured point'+(n===1?'':'s')+'?',{ok:'Clear',danger:true,detail:['You can undo it with Ctrl+Z.',left?left+(left===1?' point is':' points are')+' not exported yet (Export → Export points).':'']}))clearMeasurements();
};$('undoEdit').onclick=undoEdit;
for(const [button,dialog] of [['autoOptions','orbitDialog'],['generalOptions','generalDialog'],['orbitOptions','orbitDialog'],['translationOptions','translationDialog'],['drawingOptions','drawingDialog']])$(button).onclick=()=>$(dialog).showModal();
for(const method of Object.keys(defaultColors)){
 $('method-'+method).style.setProperty('--method-color',state.colors[method]);
 $('method-'+method).onclick=()=>setMethods(state.methods.includes(method)?state.methods.filter(m=>m!==method):[...state.methods,method]);
 $('color-'+method).oninput=()=>{state.colors[method]=$('color-'+method).value;$('method-'+method).style.setProperty('--method-color',state.colors[method]);drawMarkers();saveRecovery();};
}
$('digits').onchange=()=>{$('digits').value=optDigits();table();display(visibleResults());state.opacity?.render();saveRecovery();};
for(const id of ['branches','wider','translation'])$(id).onchange=saveRecovery;
for(const type of DRAW_TYPES)if($('draw-'+type))$('draw-'+type).onclick=()=>startDrawing(type);
$('finishDrawing').onclick=finishDrawing;
// the old "Source up" button stays (hidden) for compatibility and switches between +Z and -Y
$('axis').addEventListener('click',()=>changeUpAxis(state.sceneUp==='+Z'?'-Y':'+Z'));
window.addEventListener('keydown',e=>{
 // Tab / Enter / Esc on the pending candidates have priority (preventDefault only if they are used)
 if(state.lrp?.key(e)){e.preventDefault();e.stopImmediatePropagation();return;}
 if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='z'&&!e.target.closest?.('input,select,textarea,dialog,[contenteditable=true]')){e.preventDefault();e.stopImmediatePropagation();undoEdit();return;}
 if(e.key==='Delete'&&!state.busy&&!state.drawing&&!e.target.closest?.('input,select,textarea')&&state.selection.size){e.preventDefault();e.stopImmediatePropagation();deleteKeys(new Set(state.selection));return;}
 if(!state.drawing||e.target.closest?.('input,select,textarea,dialog'))return;
 if(e.key==='Enter'){e.preventDefault();e.stopImmediatePropagation();finishDrawing();}
 if(e.key==='Escape'&&!state.busy){e.preventDefault();e.stopImmediatePropagation();state.drawing=null;for(const tool of DRAW_TYPES)$('draw-'+tool)?.setAttribute('aria-pressed','false');controls();drawMarkers();message('Draft discarded. Measured points remain in Points.');}
},true);
// DXF with one layer per method and entity type (LRP_points, LRP_lines, LRP_polygons, LRP_curves, SuperSplat_points…)
$('dxf').onclick=()=>{if(state.drawing){message('Finish the drawing before exporting DXF.');return;}const name=String(state.current?.name||'scene').replace(/\.[a-z0-9]+\)?$/i,'').replace(/[^\w.-]+/g,'_').replace(/_+$/,'');
 const text=state.draw?state.draw.exportDxf(state.points.filter(p=>p.dataset===state.current?.id),state.shapes.filter(s=>s.dataset===state.current?.id)):exportDxf(state.points,state.shapes,state.colors,{...defaultColors,...precisionColors,Precision:'#c58cff'});
 state.lastDxf=text;download(text,'RayPick-'+name+'-drawings.dxf','application/dxf');message('DXF exported: one layer per method and entity type, coloured like the methods.');};
// when T changes, the Inspector box is redrawn too
window.addEventListener('np1-tolerance',()=>{if(state.pair.length)display(visibleResults());else if(state.hover)display([state.hover],pointer);drawMarkers();});
$('threshold').oninput=()=>{if(Number.isFinite(Number($('threshold').value))&&Number($('threshold').value)>=0){if(state.pair.length)display(visibleResults());else if(state.hover)display([state.hover],pointer);saveRecovery();}};
$('cancel').onclick=()=>{state.cancel=true;state.referenceUpload?.abort();if(state.referenceJob)api('reference-cancel',{id:state.referenceJob}).catch(e=>message(e.message));message('Cancelling operation…');};
$('points').onclick=()=>{table();$('ledger').showModal();};$('closeLedger').onclick=()=>$('ledger').close();
$('save').onclick=()=>{const name=String(state.current?.name||'project').replace(/\.[a-z0-9]+\)?$/i,'').replace(/[^\w.-]+/g,'_').replace(/_+$/,'');download(JSON.stringify(projectData(),null,2),'RayPick-'+name+'.ssmet');message('Project saved: scene, reference, T, methods, options and '+state.points.length+' point(s).');};
$('restore').onclick=()=>{$('projectFile').value='';$('projectFile').click();};
function restoreSettings(p){
 state.precision?.restore(p.precision);
 state.selection.clear();state.undoEdit=null;state.editHistory=[];if(state.selectMode)$('picker').setAttribute('aria-pressed',String(state.measureBeforeSelect));state.selectMode=false;$('select').setAttribute('aria-pressed','false');$('viewer').classList.remove('select-mode');
 const shapes=(p.shapes||[]).map(shape=>{
  if(![...Object.keys(defaultColors),...Object.keys(precisionColors),'Precision','GS Centres · snap'].includes(shape.method)||!DRAW_TYPES.includes(shape.type)||!Array.isArray(shape.vertices)||shape.vertices.some(v=>!Array.isArray(v)||v.length!==3||v.some(x=>!Number.isFinite(x))))throw Error('Invalid drawing in project.');
  const min=DRAW_MIN[shape.type];if(shape.vertices.length<min)throw Error('Incomplete drawing in project.');
  return {...shape,color:/^#[0-9a-f]{6}$/i.test(shape.color)?shape.color:defaultColors[shape.method],curve:shape.type==='Curve'?cubicThrough(shape.vertices):null};
 });
 state.shapes=shapes;state.nextShapeId=Number.isSafeInteger(p.nextShapeId)&&p.nextShapeId>0?p.nextShapeId:shapes.length+1;
 const old=p.method==='Compare all'?['Picker','Orbit','Translation']:[p.method||'Picker'];
 state.methods=Object.keys(defaultColors).filter(m=>(p.methods||old).includes(m));
 for(const m of Object.keys(defaultColors)){
  state.colors[m]=/^#[0-9a-f]{6}$/i.test(p.colors?.[m])?p.colors[m]:defaultColors[m];
  $('color-'+m).value=state.colors[m];$('method-'+m).style.setProperty('--method-color',state.colors[m]);
  $('method-'+m).setAttribute('aria-pressed',String(state.methods.includes(m)));
 }
 $('digits').value=Number.isInteger(p.digits)&&p.digits>=0&&p.digits<=12?p.digits:4;
 // field sceneUp; old projects have only upAxis ('Z' = +Z, otherwise -Y)
 state.sceneUp=UP_AXES[normalUp(p.sceneUp)]?normalUp(p.sceneUp):(p.upAxis==='Z'?'+Z':'-Y');state.upAxis=UP_AXES[state.sceneUp].legacy;state.axisUi?.sync();
 if(Number.isFinite(p.threshold)&&p.threshold>=0)$('threshold').value=p.threshold;
 if(['Adaptive','Full8Directions','OnlyDiagonal'].includes(p.orbitMode))$('branches').value=p.orbitMode;
 if([30,60].includes(p.translationMaximum))$('translation').value=p.translationMaximum;
 if(typeof p.widerContext==='boolean')$('wider').checked=p.widerContext;
}
$('projectFile').onchange=e=>operation(async()=>{
 let p=JSON.parse(await e.target.files[0].text());
 if(p.format==='SuperSplatMetrology'&&p.version===1&&p.scene&&Array.isArray(p.points)){
  const d={id:p.scene.sha256,sha256:p.scene.sha256,name:p.scene.name};
  p={format:p.format,version:2,nextId:p.nextId,datasets:[d],current:d,points:p.points.map(q=>({
   id:q.id,method:'Legacy '+q.method+' 0.1',xyz:q.xyz,sigma:null,rms:q.rmsPx,used:q.views,images:q.views,
   dataset:d.id,datasetSHA256:d.sha256,datasetName:d.name,reference:null,accuracy:null,legacy:q
  }))};
 }
 if(p.format!=='SuperSplatMetrology'||![2,3].includes(p.version)||!Array.isArray(p.points))throw Error('Unsupported project.');
 for(const q of p.points)if(!Array.isArray(q.xyz)||q.xyz.length!==3||q.xyz.some(v=>!Number.isFinite(v)))throw Error('Invalid XYZ in project.');
 if(!Number.isSafeInteger(p.nextId)||p.nextId<1)throw Error('Invalid project point counter.');
 await applyProject(p,'Project restored');
});
// A project (.ssmet file or recovery copy) is restored completely and only from itself: nothing in use passes into the
// opened project (first the starting settings are restored, then those of the project are applied)
async function applyProject(p,label){
 state.restoringProject=true;
 try{
  resetSceneSettings();
  // AutoTriangulate still queued when the project was saved will never arrive (the queue is not saved)
  for(const o of p.records?.records||[])if(o?.results?.AT?.status==='QUEUED')o.results.AT={status:'UNAVAILABLE',reason:'AT was still queued when the project was saved (it runs after the click)'};
  state.records?.restore(p.records);restoreSettings(p);state.points=p.points||[];state.nextId=p.nextId||1;state.workbench.restore(p);restoreOptions(p.np1?.options);
  let needsRelink=false;
  for(const saved of p.datasets||[])if(!await relinkDataset(saved))needsRelink=true;
  const current=p.current?await relinkDataset(p.current):null;if(p.current&&!current)needsRelink=true;
  if(current)current.sceneUp=state.sceneUp;  // the axis of the project applies to its scene (catalogue scenes too)
  if(current)await openDataset(current);
  if(current&&p.np1?.mesh&&!await restoreMesh(p.np1.mesh))needsRelink=true;  // the mesh of the project
  if(current&&p.reference?.sourceSHA256&&p.referenceDatasetId===(p.current?.sha256||p.current?.id)&&!await restoreReference(p))needsRelink=true;
  restoreOptions(p.np1?.options);
  table();saveRecovery();message(needsRelink?'Points restored. Select the original Gaussian scene, reference cloud or mesh to relink missing files.'+(state.meshFailure?' Mesh: '+state.meshFailure.reason:''):label+': scene, reference, T, methods, options and '+state.points.length+' point(s).');
 }finally{state.restoringProject=false;}
}
// Scene > Resume last project: the recovery copy as it was when the app started (or before New project)
async function resumeLastProject(){
 if(state.session?.active){message('Stop the recording first: Resume last project would leave it.');return;}
 const p=await api('recovery?slot=previous');
 if(![2,3].includes(p?.version)||!p.current){message('No previous project to resume.');return;}
 await operation(()=>applyProject(p,'Last project resumed'));
}
// Scene > New project: the project left goes to the history (and becomes the one of Resume last project), then the app
// restarts clean: no scene, no E57, starting T, options and methods
async function newProject(){
 if(state.busy){message('Wait for the current operation to finish, or cancel it.');return;}
 if(state.session?.active){message('Stop the recording first: New project would leave it.');return;}
 await api('recovery-archive',{});
 try{await api('reference-clear',{});}catch{}
 location.reload();
}
state.newProject=newProject;state.resumeLastProject=resumeLastProject;
// A catalogue scene not yet resolved by the host (for example after a restart) is found again from the catalogue:
// first by name, then the other entries, always comparing the SHA-256 of the file.
async function relinkDataset(saved){
 const sha=saved?.sha256||saved?.id;if(!sha)return null;
 const known=state.datasets.find(d=>(d.sha256===sha||d.id===sha)&&!Number.isInteger(d.catalogIndex));if(known)return known;
 const catalog=state.datasets.filter(d=>Number.isInteger(d.catalogIndex));
 const tryCatalog=async d=>{try{const resolved=await api('catalog-scene?index='+d.catalogIndex);if(resolved.sha256===sha){Object.assign(d,resolved);delete d.catalogIndex;return d;}}catch{}return null;};
 for(const d of catalog.filter(d=>d.name===saved.name)){const hit=await tryCatalog(d);if(hit)return hit;}
 try{const d=await api('relink',{sha256:sha});const old=state.datasets.find(s=>s.id===d.id);if(old)return old;state.datasets.push(d);return d;}catch{}
 for(const d of catalog.filter(d=>d.name!==saved.name&&Number.isInteger(d.catalogIndex))){const hit=await tryCatalog(d);if(hit)return hit;}
 return null;
}
// the mesh of the project is reopened from the saved paths; if files are missing the project still opens and says so
async function restoreMesh(saved){
 try{await state.meshView.open(saved.paths,{quiet:true,shown:false});return true;}
 catch(e){state.meshFailure={saved,reason:e.message};console.warn('mesh of the project:',e);return false;}
}
// The E57 is reopened from its hash (files already used); if the host does not know it, the saved catalogue entry is tried.
async function restoreReference(p){
 const sha=p.reference?.sourceSHA256;if(!sha)return true;
 const keep=()=>{const o=p.np1?.reference?.origin;if(o&&state.reference?.sourceSHA256===sha)state.referenceOrigin=o;};
 try{await setReference(sha);keep();return state.reference?.sourceSHA256===sha;}catch(e){
  const origin=p.np1?.reference?.origin;
  if(origin&&origin!=='file'){try{await setReference(origin);return state.reference?.sourceSHA256===sha;}catch{}}
  return false;
 }
}
state.centreInspector=installCentreInspector({state,run:operation,message,save:saveRecovery,refresh:()=>{table();drawMarkers();}});

state.opacity=installOpacityPanel({state,resetInspection(){
 ++previewStamp;
 pointer=null;
 state.hover=null;
 $('inspection').hidden=true;
 state.viewer?.metrology.navCursor?.hoverRing.hide();
},showRayInspection(trace){
 const pixel=trace.lock?.clickedPixel?.css;
 const points=(trace.measurements?.points||[]).map(point=>({...point,id:"Ray acquisition "+trace.id.slice(2,10)}));
 display(points,pixel);
 if($('inspector').getAttribute('aria-pressed')==='true'){
  for(const failure of trace.measurements?.failures||[]){
   const row=document.createElement('div');
   row.textContent=(methodNames[failure.method]||failure.method)+' · '+failure.error;
   $('inspection').append(row);
   $('inspection').hidden=false;
  }
 }
},toSource,toWorld,camera,digits,api,controls,run:operation,message,waitPreview:async()=>{while(hoverBusy)await new Promise(resolve=>setTimeout(resolve,10));},measureClick:(x,y,trace)=>collectMeasurements(x,y,{diagnostic:true,pickerWorld:trace?.baselineBefore})});
(async()=>{
 try{
  state.added=await listAdded(state);  // added methods on, like the others
  state.modeUi=installReferenceMode(state,{save:()=>saveRecovery(),refresh:()=>{if(!state.records)return;table();state.records.refresh();if(state.pair.length)display(visibleResults());if(state.viewer)state.viewer.app.renderNextFrame=true;}});
  state.records=installRecords(state,saveRecovery);state.precision=installPrecision({state,message,save:saveRecovery,refresh:table});state.workbench=installWorkbench(state,{setMethods,setSelectMode,measureAt});state.session=installSession(state,message,{toWorld,measureAt});const token=await api('window-token');document.title="RayPick";/* window title = NativeDialogs.AppTitle */let data;try{data=await api('catalog?lazy=1');}catch(e){data={scenes:[],catalogNotes:['Scene catalog unavailable ('+e.message+'). You can still open a scene with Open Dataset.']};console.warn('catalog',e);}state.datasets=data.scenes;
  if(document.querySelector('meta[name="rc4-native-campaign"]')){state.nativeCampaignReady=true;document.body.classList.add('np4-ready');return;}
  installCatalogControls(data);
  {const after=$('restore'),mk=(id,text,title,click)=>{const b=document.createElement('button');b.id=id;b.type='button';b.textContent=text;b.title=title;b.onclick=click;return b;};
   after.after(mk('newProject','New project','Start from scratch: no scene, no E57, no mesh, default T, options and methods (AT and SSE off). The project you leave stays available in Resume last project.',()=>newProject().catch(e=>message(e.message))),
    mk('resumeProject','Resume last project','Reopen the project of the previous session',()=>resumeLastProject().catch(e=>message(e.message))));}
  // reference mesh (before installNp1Ui, which puts its commands in the Project menu)
  state.meshView=installMeshView(state,{message,save:saveRecovery,refresh:()=>{table();state.records.refresh();if(state.pair.length)display(visibleResults());}});state.runOperation=operation;
  state.addedMethods=installAddedMethods(state,{message});
  state.redraw=()=>drawMarkers();installNp1Ui(state,{message});
  state.saveRecovery=saveRecovery;state.panels=installPanels(state);  // zones of the panels over the scene
  state.panels.register($('inspection'),{key:'inspector',zone:'bottom-left',handle:'.title'});
  state.cloud=installCloud(state,{message});   // E57 cloud, swipe and split screen
  state.layersUi=installLayersUi(state,{});  // three layer icons
  state.campaign=installCampaign(state,{message,measureAt,operation});
  state.panels.register($('np1Campaign'),{key:'targets',zone:'right-2',handle:'header'});  // series of targets
  state.draw=installDraw(state,{message,measureAt,save:saveRecovery,redraw:drawMarkers});  // drawings and comparison between methods
  state.lrp=installLrp(state,{message,save:saveRecovery,redraw:drawMarkers,refresh:()=>{table();if(state.pair.length)display(visibleResults());}});  /* the Inspector follows the chosen layer */  // candidates, second click, VB
  state.view3d=installView(state,{message,toWorld,api,digits});state.panels.register(state.view3d.panel,{key:'coords',zone:'bottom-left',handle:'.rp-coords-head'});
  state.options=installOptions(state,{message});  // Options panel (View → Options…)
  state.review=installReview(state,{message,redraw:drawMarkers});  // later review of the LRP layers
  state.baselines=installBaselines(state,{message});  // Median depth and Max-contribution Gaussian
  state.editorSE=installEditorSE(state,{message});methodNames[SE_KEY]=SE_NAME;
  state.stats=installStats(state,{message});  // session statistics (at Stop and from the Replay menu)
  state.sceneT=installSceneT(state,{message});  // default T of each scene
  // AutoTriangulate queued, with the camera of the click; result in the record and, if the row of the click
  // is already written, an event row "risultato_tardivo" (late result)
  state.atQueue=installATQueue(state,{toWorld,message,done:atDone,
   collect:(x,y,record)=>collectMeasurements(x,y,{methodsOverride:['Complete'],skipDrawing:true,record,onPoint:()=>{}})});
  // Automation for tests and replay (only with ?debug in the address): camera, coordinate conversions, clicks.
  state.axisUi=installAxisUi(state,{change:changeUpAxis});  // Up axis in the Scene menu and badge over the scene
  state.nav=installNav(state,{message,$});  // Navigation / Measure modes (M key), zoom towards the cursor, rotation point
  state.axes=installAxes(state,{entity,camera:()=>state.viewer?.metrology?.global?.camera?.camera});  // axis triad of the file (bottom right, np2-ui.css)
  state.export115=installExport115(state,{download:(text,name,type)=>download(text,name,type),resultIndex,message});
  const bootFailures=[];  // an interface module that cannot be installed -> explicit error, never the base page
  try{state.np2ui=installNp2Ui(state,{message});}catch(e){console.warn('np2-ui',e);message('Interface (np2-ui): '+e.message);bootFailures.push(['np2-ui',e]);}  // an error here does not stop the app
  try{state.resultsReview=installResults(state,{message,redraw:drawMarkers});state.np2export=installExport(state,{message});}catch(e){console.warn('np2 fase 5',e);message('Review results / export: '+e.message);}
  try{state.np3ui=installNp3Ui(state,{message});try{state.np4ui=installNp4Ui(state,{message});}catch(e){console.warn('np4-ui',e);message('Interface (np4-ui): '+e.message);bootFailures.push(['np4-ui',e]);}}catch(e){console.warn('np3-ui',e);message('Interface (np3-ui): '+e.message);bootFailures.push(['np3-ui',e]);}
  if(new URLSearchParams(location.search).has('debug'))globalThis.np1={state,toWorld,toSource,camera,pose,measureAt,openDataset,setReference};
  // Clean start. The app does not reopen by itself the last project or the first scene of the catalogue,
  // and takes nothing from them (axis, T, methods, reference, options): use Scene > Resume last project.
  // The user preferences (position of the panels, folder of the recordings) are kept, read from the recovery copy.
  startMethods();captureFresh();await state.view3d?.load();startMethods();  // remembered display choices, after the starting values
  const cached=await api('recovery?slot=previous').catch(()=>null);
  const kept=cached?.np1?.options||{};restoreOptions({...(kept.panels?{panels:kept.panels}:{}),...(kept.recording?.folder?{recording:{folder:kept.recording.folder}}:{})});
  try{await api('reference-clear',{});}catch{}
  state.lastProject=[2,3].includes(cached?.version)&&cached.current?{name:cached.current.name,points:cached.points?.length||0,saved:cached.np1?.saved||null}:null;
  const resume=$('resumeProject');if(resume){resume.disabled=!state.lastProject;resume.title=state.lastProject?'Reopen '+state.lastProject.name+' with its E57, T, methods, options and '+state.lastProject.points+' point(s)':'No previous project';}
  message('Open a Gaussian scene to begin'+(state.lastProject?', or Project → Resume last project ('+state.lastProject.name+').':'.')+(data.catalogNotes?.length?' · '+data.catalogNotes.join(' · '):''));
  if(bootFailures.length)bootFail('The RayPick interface could not start ('+bootFailures.map(f=>f[0]).join(', ')+'): '+bootFailures.map(f=>f[1]?.message||String(f[1])).join(' · '),bootFailures.map(f=>f[0]+': '+(f[1]?.stack||f[1])).join('\n'));
  else document.body.classList.add('np4-ready');  // from here on the page is visible
 }catch(e){message(e.message);state.lastError=e.message;console.error(e);bootFail('RayPick could not start: '+e.message,e?.stack||e);}
})();
// the two services are checked in service-guard.mjs (every 30 s)


