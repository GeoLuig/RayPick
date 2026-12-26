// Picking methods added by the user (folder picking_methods, see ADD_A_PICKING_METHOD.md).
// The local service lists the methods of methods.json and computes them from the capture of the click, after all the others;
// here each one gets a toolbar button and its result goes into the record like any other method. The other methods do not change.
import {failureOf} from './service-guard.mjs';
import {post} from './precision-picker.mjs';
import {methodNames} from './geometry.mjs';
import {METHODS,registerMethod} from './np1-ui.mjs';
import {captureOfRecord} from './np1-baselines.mjs';
const isVec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);

// called once before the toolbar is built
export async function listAdded(state){
  let list=[];state.addedError=null;
  try{
    const base=(await fetch('/probe-endpoint.json').then(r=>r.json())).url,r=await fetch(base+'/precision/added-methods',{method:'POST',body:'{}'}),j=await r.json();
    if(!r.ok||j.error)throw Error(j.error||'service unavailable');list=j.methods||[];
  }catch(e){state.addedError='Added methods not available: '+e.message;console.warn(state.addedError);}
  for(const m of list){registerMethod(m);methodNames[m.key]=m.abbreviation;state.colors[m.key]=m.color;}
  return list;
}

export function installAddedMethods(state,{message}){
  const keys=(state.added||[]).map(m=>m.key),wanted=()=>(state.workbench?.selectedKeys?.()||[]).filter(k=>keys.includes(k));
  async function measure(record,publish){
    const want=wanted();if(!want.length||!record)return;
    for(const k of want)record.results[k]={status:'PENDING'};
    const t0=performance.now();let res=null,error=null,failure='no_point';
    try{
      const capture=captureOfRecord(record);if(!capture)throw Error('the camera of this click is not in the record');
      res=await post('added',{scene:record.dataset,T:record.settings?.T,capture,keys:want});
    }catch(e){error=e.message;failure=failureOf(e);}
    const requestMs=performance.now()-t0;
    if(!state.records?.owns(record))return;
    for(const k of want){
      const q=res?.[k],m=METHODS.find(x=>x.key===k),diagnostics=q?{version:q.version,...q.diagnostics}:null;
      if(q?.status==='VALID'&&isVec(q.xyz)){
        const point={id:'P'+String(state.nextId++).padStart(3,'0'),method:k,name:record.id+' · '+m.name,color:m.color,xyz:q.xyz,localXYZ:q.local_xyz,depth:q.depth,
          sigma:null,rms:null,accuracy:null,dataset:record.dataset,datasetName:record.name,datasetSHA256:record.dataset,referenceSHA256:record.referenceSHA256,durationMs:q.durationMs};
        state.points.push(point);record.results[k]={...point,status:'VALID',lateral:0,diagnostics,requestMs};
      }else{const reason=q?.reason||error||'not computed';record.results[k]={status:'FAILED',error:reason,reason,failure:q?.failure||failure,diagnostics,requestMs};}
    }
    publish?.();if(error)message?.('Added methods: '+error);
  }
  return {keys,wanted,measure};
}
