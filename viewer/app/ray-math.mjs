export const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
export const sub=(a,b)=>a.map((v,i)=>v-b[i]);
export const add=(a,b)=>a.map((v,i)=>v+b[i]);
export const mul=(a,s)=>a.map(v=>v*s);
export const unit=a=>mul(a,1/Math.hypot(...a));
export function transform(m,p,w=1){return [0,1,2].map(i=>m[i]*p[0]+m[i+4]*p[1]+m[i+8]*p[2]+m[i+12]*w);}
export function ray(viewer,u,v,c=viewer.metrology.global.camera){
 // Standard perspective camera only: avoid a float32 inverse near/far cancellation.
 const p=c.camera.projectionMatrix.data,m=c.getWorldTransform().data,local=[(2*u-1+p[8])/p[0],(1-2*v+p[9])/p[5],-1];
 const direction=unit(transform(m,local,0)),origin=[c.getPosition().x,c.getPosition().y,c.getPosition().z],forward=[c.forward.x,c.forward.y,c.forward.z];
 return {origin,direction,nearPoint:add(origin,mul(direction,c.camera.nearClip/dot(direction,forward)))};
}
export function compositing(events){let a=0;return events.slice().sort((a,b)=>a.depth-b.depth).map(e=>{const before=a;a=before+(1-before)*e.alpha;return {...e,cumulative:a,weight:(1-before)*e.alpha};});}
export function atDepth(events,z){let a=0;for(const e of events){if(e.depth>z)break;a=e.cumulative;}return a;}
export function slabOpacity(a,b){return a>=1?null:Math.max(0,Math.min(1,(b-a)/(1-a)));}
export function kernelOpacity(q,alpha){return q>=1?0:alpha*(Math.exp(-4*q)-Math.exp(-4))/(1-Math.exp(-4));}
