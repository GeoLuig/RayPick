import {reuseFrozenProjection} from './projection-cache.mjs';
import {GpuProfile} from './gpu-inspect.mjs';
import {collect,primeAtlas} from './single.mjs';
import {ray,dot} from './ray-math.mjs';
import {settleLod,lodSnapshot,prepareLod} from './lod.mjs';

// Batch experiment only: one immutable scene, camera and resident fixed LOD.
export async function warm(v,pixels){
 const shader=await(await fetch('/diagnostic-gsplat.wgsl')).text(),hybrid=await(await fetch('/diagnostic-hybrid.wgsl')).text();
 const out=[],beg=performance.now(),g=new GpuProfile(v,pixels[0].u,pixels[0].v,shader,hybrid);
 try{
 if(globalThis.r3Prime){
  g.material.setParameter('experimentFar',g.saved.far);g.material.setParameter('experimentNear',g.saved.near);g.material.update();
  await primeAtlas(v.app.graphicsDevice.wgpu);
 }
 await settleLod(v,g.node);const stable=JSON.stringify(lodSnapshot(v,g.node));
 const dev=v.app.graphicsDevice;dev.submit();await dev.wgpu.queue.onSubmittedWorkDone();
 const setup=performance.now()-beg;
 for(const p of pixels){
  const start=performance.now(),{u,v:vv}=p;g.x=Math.floor(u*g.w);g.y=Math.floor(vv*g.h);
  const off=g.saved.offset.clone();off.x+=2*(u-(g.x+.5)/g.w);off.y-=2*(vv-(g.y+.5)/g.h);
  g.c.projectionOffset=off;g.c.scissorRect.set(g.x/g.w,g.y/g.h,1/g.w,1/g.h);
  const source=ray(v,u,vv),sample=ray(v,(g.x+.5)/g.w,(g.y+.5)/g.h,g.node);
  const project=dir=>{const m=g.node.getWorldTransform().data,P=g.c.projectionMatrix.data,X=dot(dir,[m[0],m[1],m[2]]),Y=dot(dir,[m[4],m[5],m[6]]),Z=dot(dir,[m[8],m[9],m[10]]);return [X/-Z*P[0]*g.w/2,Y/-Z*P[5]*g.h/2]};
  const a=project(source.direction),b=project(sample.direction),err=Math.hypot(a[0]-b[0],a[1]-b[1]);if(err>.001)throw Error('Ray mismatch '+err);
    if(p.validation&&!g.projectionCache)g.projectionCache=reuseFrozenProjection(v,g.node);
  g.times={renderIssue:0,readUnion:0};await collect(g);
  if(JSON.stringify(lodSnapshot(v,g.node))!==stable)throw Error('Resident LOD changed');
    const ms=performance.now()-start;let frozenControl;
  if(p.validation){
   const storage=g.fragments;g.material.setParameter('r3Pixel',new Float32Array([1e6,1e6]));g.fragments=null;
   try{const values=await g.nativeMany(p.validation.depths,p.validation.cos);
    frozenControl={values,cache:{...g.projectionCache.stats}};
   }finally{g.fragments=storage}
  }
  out.push({id:p.id,ms,frozenControl,timing:{...g.times},events:g.events,ray:source,pixelError:err});
 }
 return {setup,runs:out};
 }finally{g.destroy();v.app.render();await prepareLod(v)}
}


