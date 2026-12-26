// Experimental fields recorded silently in every click.
// They are not shown (not in the Inspector, not on the screen) and do not change any point. They are in the LRP result,
// record.results['Nuovo picker'].experimental:
//  - size_px: size on the screen of the Gaussians of the chosen layer (lrp_layers.py);
//  - lrp_at: agreement between the LRP point and the AutoTriangulate point, 3D distance (project units) and verdict with
//    the T of the click: agree (≤ T), disagree (> T), at_failed (AutoTriangulate without a valid point), at_not_run (off),
//    lrp_failed (the LRP has no valid point). It is written when the AutoTriangulate result is available (also
//    after the click, from the queue); while AutoTriangulate is in the queue it is not written.
export const LRP_AT_VERSION='lrp-at-1';
const LRP='Nuovo picker';
const vec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);

export function lrpAt(record){
  const L=record?.results?.[LRP],A=record?.results?.AT;
  if(!L||typeof L!=='object')return null;            // LRP off: there is no place for the field
  if(A&&['QUEUED','RUNNING','PENDING'].includes(A.status))return null;  // AutoTriangulate ancora in coda
  const T=Number(record?.settings?.T);
  const out={version:LRP_AT_VERSION,T:Number.isFinite(T)?T:null,at_status:A?.status??'NOT_RUN',distance:null,verdict:null};
  if(!A||A.status==='NOT_RUN')out.verdict='at_not_run';
  else if(A.status!=='VALID'||!vec(A.xyz))out.verdict='at_failed';
  else if(L.status!=='VALID'||!vec(L.xyz))out.verdict='lrp_failed';
  else{
    out.distance=Math.hypot(L.xyz[0]-A.xyz[0],L.xyz[1]-A.xyz[1],L.xyz[2]-A.xyz[2]);
    out.verdict=Number.isFinite(T)&&out.distance<=T?'agree':'disagree';
  }
  (L.experimental??={}).lrp_at=out;
  return out;
}

// size_px from the LRP layers (precision.lrp_layers.experimental, computed with the same light returns)
export function attachSize(record,layers){
  const L=record?.results?.[LRP],e=layers?.experimental;
  if(!L||!e||!('size_px' in e))return;
  Object.assign(L.experimental??={},{size_px:e.size_px,size_px_definition:e.size_px_definition});
}
