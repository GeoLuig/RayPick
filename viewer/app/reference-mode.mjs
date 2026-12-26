// RayPick: which reference judges the points: the point cloud (E57), the mesh, both or none.
// Every loaded reference is measured and saved with the click; the tables, statistics and exports show the active one(s).
import {registerOptions} from './np1-ui.mjs';
export const MODES=[['auto','All loaded references'],['e57','Point cloud (E57)'],['mesh','Mesh'],['both','E57 and mesh'],['none','None']];
export function installReferenceMode(state,{refresh,save}){
  let choice='auto',recording=null;
  const combine=(a,b)=>a&&b?'both':a?'e57':b?'mesh':'none';
  const available=()=>combine(!!state.referenceVerified?.(),!!state.meshLoaded?.());
  const active=()=>{const c=recording??choice,has=available(),e=has==='e57'||has==='both',m=has==='mesh'||has==='both';
    return combine(e&&['auto','e57','both'].includes(c),m&&['auto','mesh','both'].includes(c));};
  state.useE57=()=>['e57','both'].includes(active());
  state.useMesh=()=>['mesh','both'].includes(active());
  // distances of one result of a click, only for the active references and only if they are those of the click
  state.distances=(o,q)=>{
    const out={e57:null,mesh:null};if(q?.status!=='VALID')return out;
    if(state.useE57()&&state.sameReference(o)&&Number.isFinite(q.reference?.distance))out.e57=q.reference.distance;
    if(state.useMesh()&&state.sameMesh?.(o)&&Number.isFinite(q.mesh?.distance))out.mesh=q.mesh;
    return out;
  };
  // one distance for the marker, its ring and the single class: E57 when it is active, otherwise the mesh
  state.mainDistance=(o,q)=>{const d=state.distances(o,q);return state.useE57()&&state.sameReference(o)?d.e57??undefined:d.mesh?.distance;};
  const changed=()=>{document.querySelectorAll('#rpReferenceMode').forEach(s=>{s.value=recording??choice;s.disabled=!!recording;});refresh?.();};
  registerOptions('referenceMode',{save:()=>choice,restore:v=>{if(MODES.some(m=>m[0]===v)){choice=v;changed();}}});
  return {active,available,get choice(){return choice;},set(v){if(!MODES.some(m=>m[0]===v)||recording)return;choice=v;changed();save?.();},record(v){recording=v;changed();}};
}
