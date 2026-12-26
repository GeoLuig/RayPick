// Compare immutable renderer state exactly; only view-matrix roundoff is evaluated
// in screen pixels, at near/mid/far planes and nine viewport positions.
export function compareCaptureState(before,after,{pixelTolerance=.001}={}){
 const fields=[...new Set([...Object.keys(before||{}),...Object.keys(after||{})])],changed=fields.filter(k=>JSON.stringify(before?.[k])!==JSON.stringify(after?.[k]));
 const result={status:'PASS',exact:changed.length===0,changedFields:changed,pixelTolerance,maxViewShiftPx:0,samples:0};if(!changed.length)return result;
 const strict=changed.filter(k=>k!=='view');if(strict.length)return {...result,status:'FAIL',reason:'Renderer state changed: '+strict.join(', ')};
 const a=before.view,b=after.view,p=before.projection,w=before.width,h=before.height,near=before.near,far=before.far;
 if(![a,b,p].every(m=>Array.isArray(m)&&m.length===16&&m.every(Number.isFinite))||!(w>0&&h>0&&near>0&&far>near))return {...result,status:'FAIL',reason:'Camera comparison unavailable'};
 const row=(m,r,v)=>m[r]*v[0]+m[r+4]*v[1]+m[r+8]*v[2]+m[r+12],eye=[0,1,2].map(i=>-(a[i*4]*a[12]+a[i*4+1]*a[13]+a[i*4+2]*a[14]));
 const project=(m,world)=>{const v=[row(m,0,world),row(m,1,world),row(m,2,world)],cw=p[3]*v[0]+p[7]*v[1]+p[11]*v[2]+p[15];if(!(cw>0))return null;return [(row(p,0,v)/cw+1)*w/2,(1-row(p,1,v)/cw)*h/2];};
 for(const d of [near*1.01,Math.min(far,near*10),far])for(const u of [0,.5,1])for(const v of [0,.5,1]){const local=[(2*u-1+p[8])*d/p[0],(1-2*v+p[9])*d/p[5],-d],world=eye.map((x,i)=>x+a[i*4]*local[0]+a[i*4+1]*local[1]+a[i*4+2]*local[2]),x=project(a,world),y=project(b,world);if(!x||!y)return {...result,status:'FAIL',reason:'Camera moved outside comparison frustum',maxViewShiftPx:null};const delta=Math.hypot(x[0]-y[0],x[1]-y[1]);if(!Number.isFinite(delta))return {...result,status:'FAIL',reason:'Non-finite camera comparison'};result.maxViewShiftPx=Math.max(result.maxViewShiftPx,delta);result.samples++;}
 result.status=result.maxViewShiftPx<=pixelTolerance?'PASS':'FAIL';result.reason=result.status==='PASS'?'View-matrix roundoff below pixel tolerance':'Camera changed: '+result.maxViewShiftPx.toExponential(3)+' px';return result;
}
