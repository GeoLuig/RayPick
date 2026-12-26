// Standard baseline picker on the ray: Median depth (Max-contribution Gaussian only in old data).
// Comparison methods common in 3DGS renderers, computed by the service NEXT TO the Light-Return Picker
// (ray_baselines.py: same Gaussians as the picker, same DLL, kernel `events` on the clicked pixel only). They do not change
// the point of any other method: they are computed after all the others, from the click record (matrices, pixel, ray), so
// the same calculation is valid live, in Replay and offline (metodi_raggio_sessione.py).
//  - Median depth (key MedianDepth): depth along the ray of the clicked pixel where the accumulated transmittance,
//    composited front to back as in the rendering, falls to 0.5 (no point if it never does).
//  - Max-contribution Gaussian (key MaxContribution): the Gaussian with the largest contribution (opacity × transmittance)
//    to the clicked pixel, at its depth of maximum density along the ray.
// On by default (also for older saved projects that did not know them: workbench.mjs). No ⚙: they have no options.
// In the record the number of fragments of the pixel is pixel_fragments: the recorder drops the "fragments" keys (HEAVY).
import {post} from './precision-picker.mjs';
import {failureOf} from './service-guard.mjs';
import {methodNames} from './geometry.mjs';
import {METHODS,LEGACY_METHODS} from './np1-ui.mjs';

// only Median depth: Max-contribution is not computed (it can still be read in old data)
export const BASELINE_KEYS=['MedianDepth'];
const isVec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);

// capture of the click from the record (same fields as captureOf in np1-ray.mjs and ray_baselines.capture_from_record)
export function captureOfRecord(o){
  const cam=o?.camera,org=o?.frame?.origin||[0,0,0];
  if(!Array.isArray(cam?.view)||!Array.isArray(cam?.projection)||!Array.isArray(cam?.model)||!isVec(o.C)||!isVec(o.r)||!Number.isFinite(o.u)||!Number.isFinite(o.v))return null;
  return {job:{id:o.id,dataset:o.name,anchor:'baselines'},record:{C:o.C.map((x,i)=>x-org[i]),r:o.r},V:cam.view,P:cam.projection,M:cam.model,
    w:cam.deviceWidth,h:cam.deviceHeight,u:o.u,v:o.v,frame:o.frame};
}

export function installBaselines(state,{message}={}){
  for(const k of BASELINE_KEYS){const m=METHODS.find(x=>x.key===k);if(m){methodNames[k]=m.name;state.colors[k]=m.color;}}
  for(const m of LEGACY_METHODS){methodNames[m.key]??=m.name;state.colors[m.key]??=m.color;}  // points of old sessions and projects
  const wanted=()=>(state.workbench?.selectedKeys?.()||[]).filter(k=>BASELINE_KEYS.includes(k));
  // at the end of the click, after all the other methods: a single request
  async function measure(record,publish){
    const keys=wanted();if(!keys.length||!record)return;
    for(const k of keys)if(!record.results[k]||record.results[k].status==='NOT_RUN')record.results[k]={status:'PENDING'};
    const t0=performance.now();let res=null,error=null,failure='no_point';
    try{
      const cap=captureOfRecord(record);
      if(!cap)throw Error('the camera of this click is not in the record');
      res=await post('baselines',{scene:record.dataset,T:record.settings?.T,capture:cap});
    }catch(e){error=e.message;failure=failureOf(e);}
    const requestMs=performance.now()-t0;
    if(!state.records?.owns(record))return;
    for(const k of keys){
      const q=res?.[k],m=METHODS.find(x=>x.key===k);
      const diagnostics=q?{version:res.common?.version,level:q.status==='VALID'&&k==='MedianDepth'?res.common?.level:undefined,view_depth:q.view_depth,
        fragment_index:q.fragment_index,pixel_fragments:q.fragments,gaussian_index:q.gaussian_index,contribution:q.contribution,alpha:q.alpha,
        transmittance_before:q.transmittance_before,transmittance_after:q.transmittance_after,opacity_total:q.opacity_total,
        centre_depth:q.centre_depth,share_of_light:q.share_of_light,selected_gaussians:res.common?.selected_gaussians,pixel:res.common?.pixel}:null;
      if(q?.status==='VALID'&&isVec(q.xyz)){
        const point={id:'P'+String(state.nextId++).padStart(3,'0'),method:k,name:record.id+' · '+(m?.name||k),color:m?.color,
          xyz:q.xyz,localXYZ:q.local_xyz,depth:q.depth,sigma:null,rms:null,accuracy:null,dataset:record.dataset,datasetName:record.name,
          datasetSHA256:record.dataset,referenceSHA256:record.referenceSHA256,durationMs:q.durationMs};
        state.points.push(point);
        record.results[k]={...point,status:'VALID',lateral:0,diagnostics,requestMs};
      }else{
        const reason=q?.reason||error||'not computed';
        record.results[k]={status:'FAILED',error:reason,reason,failure,diagnostics,requestMs};
      }
    }
    publish?.();
    if(error)message?.('MED: '+error);
  }
  return {wanted,measure,keys:BASELINE_KEYS};
}
