import {add,mul} from './ray-math.mjs';
export const pointColors={OPACITY_CAMERA:'#ffffff',OPACITY_PICKER_RAW:'#ff3333',OPACITY_PICK_RAY:'#67db91',OPACITY_D30:'#ffcf57',OPACITY_REFERENCE:'#ff3333',OPACITY_REFERENCE_D30:'#c3b7ff'};
for(const [method,color] of Object.entries({Picker:'#ff3333',Orbit:'#22cc55',Translation:'#3388ff',Complete:'#45cfff'})){pointColors['MEASURE_'+method.toUpperCase()]=color;pointColors['REFERENCE_'+method.toUpperCase()]=color;}
export function validateRange(lo,hi){if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo<0||hi<=lo)throw Error('X range must have 0 ≤ start < end.');return [lo,hi];}
export function acquisitionPoints(trace){
 const auto=trace.measurements?.points?.find(p=>p.method==='Complete'),colors={Picker:/^#[0-9a-f]{6}$/i.test(trace.methodColors?.Picker)?trace.methodColors.Picker:'#ff3333',Complete:/^#[0-9a-f]{6}$/i.test(trace.methodColors?.Complete)?trace.methodColors.Complete:'#45cfff'},active=trace.activeMethods||(trace.pickerSourceXYZ?['Picker']:[]),inspector=trace.activeFunctions?.inspector??!!(trace.referenceAtPick||auto?.reference);
 const failure=method=>trace.measurements?.failures?.find(f=>f.method===method)?.error;
 const pending=trace.capturePhase==='ACTIVE_METHODS';
 const definitions=[['OPACITY_PICKER_RAW','Picker',active.includes('Picker')?trace.pickerSourceXYZ:null,colors.Picker,active.includes('Picker')?(failure('Picker')||'NO HIT'):'DISABLED','method'],['OPACITY_REFERENCE','Point cloud Reference for Picker',inspector&&active.includes('Picker')?trace.referenceAtPick?.reference:null,colors.Picker,inspector?'NOT AVAILABLE':'INSPECTOR DISABLED','nearest-neighbour'],['MEASURE_COMPLETE','AutoTriangulate',active.includes('Complete')?auto?.xyz:null,colors.Complete,active.includes('Complete')?(pending?'CALCULATING':failure('Complete')||'FAILED / NO RESULT'):'DISABLED','method'],['REFERENCE_COMPLETE','Point cloud Reference for AutoTriangulate',inspector&&active.includes('Complete')?auto?.reference?.reference:null,colors.Complete,inspector?'NOT AVAILABLE':'INSPECTOR DISABLED','nearest-neighbour'],['OPACITY_D30','D30',Number.isFinite(trace.D30)?trace.d30Source:null,'#ffcf57',pending?'PENDING':'THRESHOLD NOT REACHED / NOT COMPUTED','threshold'],['OPACITY_CAMERA','Camera location',trace.cameraSource,'#ffffff','NOT AVAILABLE','camera']];
 return definitions.map(([kind,label,xyz,color,missing,statusKind])=>{const valid=Array.isArray(xyz)&&xyz.length===3&&xyz.every(Number.isFinite);return {id:trace.id+'-'+kind,kind,method:kind,label,name:label,xyz:valid?xyz.slice():null,color,markerKind:statusKind,status:valid?'AVAILABLE':missing,capture:trace.id,group:trace.lock?.group,datasetName:trace.scene?.name};});
}
export function sourcePoints(trace){const points=acquisitionPoints(trace).filter(p=>p.xyz),pick=trace.surfacePick;
 if(pick?.status==='CANDIDATE'&&pick.xyz){
  const kind='OPACITY_SURFACE';
  points.push({id:trace.id+'-'+kind,kind,method:kind,label:'Opacity surface',name:'Opacity surface',xyz:pick.xyz.slice(),color:'#71f59c',markerKind:'surface-estimate',status:'AVAILABLE',capture:trace.id,group:trace.lock?.group,datasetName:trace.scene?.name});
 }
 return points;}
export function rayPoint(ray,distance){return Number.isFinite(distance)?add(ray.origin,mul(ray.direction,distance)):null;}
export function pointsCsv(traces,excluded=new Set()){const rows=[['capture','group','dataset','point_type','x_source','y_source','z_source','distance_scale_m_per_unit','validated_accuracy']];for(const trace of traces)for(const p of sourcePoints(trace))if(!excluded.has(p.id))rows.push([p.capture,p.group,p.datasetName,p.method,...p.xyz,trace.scale,null]);return rows.map(row=>row.map(v=>v==null?'':'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n');}
export function samplesCsv(traces){const rows=[['capture','group','dataset','distance_source','distance_m_configured','cumulative_alpha','conditional_slab_alpha','metric_scale_status']];for(const t of traces)for(const s of t.samples||[])rows.push([t.id,t.lock.group,t.scene.name,s.depth,s.depth*t.scale,s.alpha,s.slab,t.metricScaleStatus]);return rows.map(row=>row.map(v=>v==null?'':'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n');}

pointColors.REFERENCE_COMPLETE='#45cfff';
