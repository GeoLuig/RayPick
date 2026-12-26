import {manager} from './lod.mjs';
// Per-diagnostic-camera adapter for pinned PlayCanvas 2.23.3. Original renderer file,
// main camera, Picker and acquisition algorithms are never patched.
export function reuseFrozenProjection(viewer,node){
 const r=manager(viewer,node)?.renderer,main=manager(viewer,viewer.metrology.global.camera)?.renderer,stats={active:false,hits:0,nativePasses:0};
 if(!r||r===main||!r.usesGpuSort||!r.projector?.writeIndirectArgs||!r.device?.getIndirectDispatchSlot){stats.reason='Native independent GPU renderer unavailable';return {stats,release(){}};}
 const own=Object.hasOwn(r,'sortAndProjectForCamera'),original=r.sortAndProjectForCamera,zero=new Uint32Array(4);let cache;
 r.sortAndProjectForCamera=function(...args){const [world,state,camera,width,height,alpha,picking,stereo,params]=args;
  const key=JSON.stringify([world.currentVersion,state.totalActiveSplats,state.totalIntervals,state.textureSize,Array.from(camera.camera.camera.viewMatrix.data),Array.from(camera.camera.camera.projectionMatrix.data),width,height,alpha,stereo,params.radialSorting,params.stochastic,params.minPixelSize,params.minContribution,params.foveationStrength,params.foveationCenter,params.antiAlias]);
  if(!picking&&!stereo&&cache?.world===world&&cache.state===state&&cache.key===key){
   this.indirectDrawSlot=this.device.getIndirectDrawSlot(1);this.indirectDispatchSlot=this.device.getIndirectDispatchSlot(1);this.projector.writeIndirectArgs(this.indirectDrawSlot,this.indirectDispatchSlot,this.intervalCompaction.numSplatsBuffer,this.intervalCompaction.sortElementCountBuffer,zero);stats.hits++;return cache.sorted;
  }
  const sorted=original.apply(this,args);stats.nativePasses++;if(sorted&&!picking&&!stereo)cache={world,state,key,sorted};return sorted;
 };stats.active=true;return {stats,release(){if(own)r.sortAndProjectForCamera=original;else delete r.sortAndProjectForCamera;cache=null;}};
}
