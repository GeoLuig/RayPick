import {configure,collect} from './single.mjs';
import {reuseFrozenProjection} from './projection-cache.mjs';
import {ray,dot,sub} from './ray-math.mjs';
import {lodSnapshot} from './lod.mjs';
const arr=v=>[v.x,v.y,v.z];
export function signature(v){const c=v.metrology.global.camera.camera,s=v.app.root.findOne(n=>!!n.gsplat),g=v.app.scene.gsplat;return {view:Array.from(c.viewMatrix.data),projection:Array.from(c.projectionMatrix.data),near:c.nearClip,far:c.farClip,layers:c.layers.slice(),clearColor:[c.clearColor.r,c.clearColor.g,c.clearColor.b,c.clearColor.a],enabled:c.enabled,model:Array.from(s.getWorldTransform().data),quality:v.state.quality,resident:s.gsplat.resource?.gsplatData?.numSplats,resource:s.gsplat.resource?.id,lod:s.gsplat.resource?.octree?stableLod(v):null,width:v.app.graphicsDevice.width,height:v.app.graphicsDevice.height,stochastic:v.metrology.global.quality.stochastic,alphaClip:g.alphaClip,alphaClipForward:g.alphaClipForward,minPixelSize:g.minPixelSize,minContribution:g.minContribution,antiAlias:g.antiAlias,materialVersion:g.material.updateVersion,chunks:g.material.hasShaderChunks?g.material.shaderChunks.key:null};}
export function sceneDepth(v,r){
 const entity=v.app.root.findOne(n=>!!n.gsplat),b=entity.gsplat.customAabb||entity.gsplat.resource?.aabb;
 if(!b)throw Error('Scene bounds unavailable: no automatic depth range.');
 const m=entity.getWorldTransform(),p=v.metrology.vec([0,0,0]);let upper=0;
 for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1]){p.set(b.center.x+x*b.halfExtents.x,b.center.y+y*b.halfExtents.y,b.center.z+z*b.halfExtents.z);m.transformPoint(p,p);upper=Math.max(upper,dot(sub(arr(p),r.origin),r.direction));}
 return upper;
}
export function sceneDepthRange(v,r,forward){
 const node=v.app.root.findOne(n=>!!n.gsplat),b=node.gsplat.resource.aabb,m=node.getWorldTransform(),p=v.metrology.vec([0,0,0]),cos=dot(r.direction,forward),values=[];
 for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1]){p.set(b.center.x+x*b.halfExtents.x,b.center.y+y*b.halfExtents.y,b.center.z+z*b.halfExtents.z);m.transformPoint(p,p);values.push(dot(sub(arr(p),r.origin),forward)/cos);}
 const camera=v.metrology.global.camera.camera,pad=Math.max(.0001,(Math.max(...values)-Math.min(...values))*1e-5),near=Math.max(camera.nearClip/cos,Math.min(...values)-pad),far=Math.min(camera.farClip/cos,Math.max(...values)+pad);if(!(far>near))throw Error('Scene bounds are outside the camera depth range.');return {near,far,pad,definition:'all scene bounding-box corners in camera view-depth planes; includes off-ray Gaussian centres; not a ray-box intersection'};
}
import {candidates} from './fast-depth.mjs';
export class GpuProfile {
 constructor(v,u,vv,shader,hybridShader,{scissor=true,reuseProjection=scissor}={}){
  this.times={renderIssue:0,readUnion:0};this.reads=0;this.v=v;this.reuseProjection=reuseProjection;this.main=v.metrology.global.camera;this.u=u;this.vv=vv;
  try{
  this.originalMaterial=v.app.scene.gsplat.material;this.material=this.originalMaterial.clone();this.material.shaderChunks.wgsl.set('gsplatVS',shader);this.material.shaderChunks.wgsl.set('gsplatHybridVS',hybridShader);if(globalThis.r3Enabled)configure(this,hybridShader);this.material.update();
  this.mainEnabled=this.main.camera.enabled;this.node=this.main.clone();this.node.name='EXPERIMENT independent opacity camera';v.app.root.addChild(this.node);this.node.setPosition(this.main.getPosition());this.node.setRotation(this.main.getRotation());this.c=this.node.camera;
  this.main.camera.enabled=false;v.app.scene.gsplat._material=this.material;
  const d=v.app.graphicsDevice,e=v.metrology.engine;this.w=d.width;this.h=d.height;
  this.x=Math.min(this.w-1,Math.floor(u*this.w));this.y=Math.min(this.h-1,Math.floor(vv*this.h));
  this.texture=new e.Texture(d,{name:'EXPERIMENT-alpha-profile',width:this.w,height:this.h,format:e.PIXELFORMAT_RGBA8,mipmaps:false,minFilter:e.FILTER_NEAREST,magFilter:e.FILTER_NEAREST});
  this.target=new e.RenderTarget({colorBuffer:this.texture,depth:true});
  const c=this.c;this.saved={renderTarget:c.renderTarget,clearColor:c.clearColor.clone(),clearColorBuffer:c.clearColorBuffer,layers:c.layers.slice(),near:c.nearClip,far:c.farClip,offset:c.projectionOffset.clone(),aspectMode:c.aspectRatioMode,aspect:c.aspectRatio};
  c.layers=[v.app.scene.layers.getLayerByName('World').id];
  c.renderTarget=this.target;c.clearColor=c.clearColor.clone().set(0,0,0,0);c.clearColorBuffer=true;c.aspectRatioMode=e.ASPECT_MANUAL;c.aspectRatio=this.saved.aspect;
  // Shift only the diagnostic projection so this fragment centre samples the exact mouse ray.
  const offset=this.saved.offset.clone();offset.x+=2*(u-(this.x+.5)/this.w);offset.y-=2*(vv-(this.y+.5)/this.h);c.projectionOffset=offset;
  if(scissor){c.scissorRect.set(this.x/this.w,(d.isWebGL2?this.h-1-this.y:this.y)/this.h,1/this.w,1/this.h);c.scissorRectClear=false;}
  this.sampleRay=ray(v,(this.x+.5)/this.w,(this.y+.5)/this.h,this.node);
  const target=ray(v,u,vv,this.main).direction,p=c.projectionMatrix.data,m=this.node.getWorldTransform().data,local=d=>[dot(d,[m[0],m[1],m[2]]),dot(d,[m[4],m[5],m[6]]),dot(d,[m[8],m[9],m[10]])],a=local(target),b=local(this.sampleRay.direction);
  this.pixelRayError=Math.hypot((a[0]/-a[2]-b[0]/-b[2])*p[0]*this.w/2,(a[1]/-a[2]-b[1]/-b[2])*p[5]*this.h/2);this.frames=0;
  }catch(error){this.destroy();throw error;}
 }
 async sample(distance,cosine,{immediate=true}={}){
  if(this.fragments){this.scanOnce??=collect(this);return (await this.scanOnce)(distance,cosine)}
  const c=this.c,v=this.v;this.material.setParameter('experimentFar',distance*cosine);this.material.setParameter('experimentNear',this.saved.near);this.material.update();
  const tick=performance.now();v.app.fire('framerender');v.app.render();v.app.renderNextFrame=false;this.times.renderIssue+=performance.now()-tick;
  const world=v.app.scene.layers.getLayerByName('World'),manager=v.app.renderer.gsplatDirector.camerasMap.get(c.camera)?.layersMap.get(world)?.gsplatManager;
  if(this.reuseProjection&&!this.projectionCache)this.projectionCache=reuseFrozenProjection(v,this.node);
  if(manager?.cpuSorter)throw Error('WebGL CPU-sort path is not qualified for depth scans. Use WebGPU.');
  const y=v.app.graphicsDevice.isWebGL2?this.h-1-this.y:this.y;
  if(globalThis.r3Fence){const ts=performance.now();v.app.graphicsDevice.submit();await v.app.graphicsDevice.wgpu.queue.onSubmittedWorkDone();this.times.renderDrain=(this.times.renderDrain||0)+performance.now()-ts}
  if(this.reads++===0)this.readStart=performance.now();const rgba=await this.texture.read(this.x,y,1,1,{renderTarget:this.target,immediate});this.frames++;if(--this.reads===0)this.times.readUnion+=performance.now()-this.readStart;
  return {depth:distance,alpha:rgba[3]/255,rgbPrefix:[rgba[0],rgba[1],rgba[2]],cutoffViewDepth:distance*cosine};
 }
 async sampleMany(depths,cosine){
  if(!depths.length||globalThis.rayInspectorBaseline)return this.nativeMany(depths,cosine);
  if(!this.tested){
   await this.sample(depths[0],cosine);
   this.bins=await candidates(this);this.tested=true;this.prefix=new Map();
  }
  if(!this.bins)return this.nativeMany(depths,cosine);
  const key=d=>this.bins.rank(d*cosine),needed=new Map();
  for(const d of depths)if(!this.prefix.has(key(d)))needed.set(key(d),d);
  for(const row of await this.nativeMany([...needed.values()],cosine))this.prefix.set(key(row.depth),row);
  return depths.map(depth=>({...this.prefix.get(key(depth)),depth,cutoffViewDepth:depth*cosine}));
 }
 async nativeMany(depths,cosine){const output=[];if(globalThis.r3Fence){for(const z of depths)output.push(await this.sample(z,cosine));return output}for(let i=0;i<depths.length;i+=8){const batch=depths.slice(i,i+8).map(d=>this.sample(d,cosine,{immediate:false}));this.v.app.graphicsDevice.submit();output.push(...await Promise.all(batch));}return output;}
 destroy(){if(this.destroyed)return;this.destroyed=true;this.fragments?.destroy();this.restoreBinding?.();this.releaseSubset?.();this.projectionCache?.release();if(this.originalMaterial)this.v.app.scene.gsplat._material=this.originalMaterial;if(typeof this.mainEnabled==='boolean')this.main.camera.enabled=this.mainEnabled;this.node?.destroy();this.material?.destroy();this.target?.destroy();this.texture?.destroy();this.v.app.renderNextFrame=true;}
}

function stableLod(v){const s=lodSnapshot(v);return {...s,files:s.files.map(({resource,...data})=>data)};} 



