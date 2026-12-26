
import {manager,lodSnapshot} from './lod.mjs';
import {ray,dot} from './ray-math.mjs';
import {rasterPrefixes,primeAtlas} from './single.mjs';
const cap=16384;
function replace(src,from,to){if(!src.includes(from))throw Error('Unsupported native forward shader');return src.replace(from,to)}
function sources(r){
 const shaders=[...r.meshInstance._shaderCache.values()].map(i=>i.shader.impl);
 const shader=shaders.find(s=>s._vertexCode?.includes('cacheIdx = sortedIndices[order]')&&s._fragmentCode?.includes('fragColor.xyz * fragColor.a'));
 if(!shader)throw Error('Sorted forward shader unavailable');
 return shader;
}
function modules(dev,s,record){
 const uni='struct R4 { view:vec4f, clip:vec4f, shift:vec4f }; @group(1) @binding(0) var<uniform> probe:R4;\n';
 const start=(src)=>replace(src,'struct struct_ub_view {',uni+'struct struct_ub_view {').replaceAll('ub_mesh_ub.alphaClipForward','probe.clip.x').replaceAll('ub_view.viewport_size.zw','probe.view.zw').replaceAll('ub_view.projectionFlipY','probe.clip.y');
 let vs=start(s._vertexCode),fs=start(s._fragmentCode);
 // Only the identity output transform is qualified. SH and AA are already in the projected cache.
 if(!/fn prepareOutputFromGamma[^}]+var color = gammaColor;\s*return color;/.test(vs)||!vs.includes('cacheIdx * 8u'))throw Error('Unsupported forward color transform or cache layout');
 vs=vs.replace('dot(ub_mesh_ub.clipToViewZ, proj)','proj.w');
 vs=replace(vs,'let cornerUV =','if(proj.w<probe.clip.z || proj.w>probe.clip.w){output.position=discardVec;return output;}\n let cornerUV =');
 vs=replace(vs,'output.position = vec4f(pos.x, pos.y * probe.clip.y, pos.z, pos.w);','output.position = vec4f(pos.x+probe.shift.x*pos.w, pos.y*probe.clip.y+probe.shift.y*pos.w,pos.z,pos.w);');
 if(record){
 const extra='@location(2) @interpolate(flat) r4Order:u32, @location(3) @interpolate(flat) r4Z:f32,';
 vs=replace(vs,'struct VertexOutput {','struct VertexOutput { '+extra);
 vs=replace(vs,'let cornerUV =','output.r4Order=order; output.r4Z=proj.w; let cornerUV =');
 fs=replace(fs,'struct FragmentInput {','@group(1) @binding(1) var<storage,read_write> hits:array<atomic<u32>>; struct FragmentInput { '+extra);
 const target='output.color = vec4f(fragColor.xyz * fragColor.a, fragColor.a);';
 fs=replace(fs,target,target+`
 let i=atomicAdd(&hits[0],1u);let b=1u+i*6u;if(b+5u<arrayLength(&hits)){
 atomicStore(&hits[b],input.r4Order);atomicStore(&hits[b+1u],bitcast<u32>(input.r4Z));
 atomicStore(&hits[b+2u],bitcast<u32>(output.color.x));atomicStore(&hits[b+3u],bitcast<u32>(output.color.y));
 atomicStore(&hits[b+4u],bitcast<u32>(output.color.z));atomicStore(&hits[b+5u],bitcast<u32>(output.color.w));}`);
 }
 return {vs:dev.createShaderModule({code:vs}),fs:dev.createShaderModule({code:fs})};
}
async function pipeline(dev,s,record){
 const {vs,fs}=modules(dev,s,record),blend={operation:'add',srcFactor:'one',dstFactor:'one-minus-src-alpha'};
 return dev.createRenderPipelineAsync({layout:'auto',vertex:{module:vs,entryPoint:'vertexMain',buffers:[{arrayStride:12,attributes:[{shaderLocation:0,offset:0,format:'float32x3'}]}]},fragment:{module:fs,entryPoint:'fragmentMain',targets:[{format:'rgba8unorm',blend:{color:blend,alpha:blend}}]},primitive:{topology:'triangle-list',cullMode:'none'}});
}
function state(v){
 const d=v.app.graphicsDevice,m=manager(v),g=v.app.root.findOne(n=>!!n.gsplat),c=v.metrology.global.camera.camera,mat=v.app.scene.gsplat.material,l=lodSnapshot(v);
 if(!d.isWebGPU||c.projection!==0||v.app.xr?.active||v.metrology.global.quality.stochastic||v.app.scene.gsplat.fisheye>0)throw Error('Requires sorted WebGPU perspective');
 if(l.kind==='octree'&&(l.pending||!l.files.length))throw Error('LOD is streaming; click again when resident');
 const r=m?.renderer;if(!r?.usesGpuSort)throw Error('GPU order unavailable');
 return {r,d,c,l,key:JSON.stringify([g.gsplat.resource.id,g.getWorldTransform().data,c.viewMatrix.data,c.projectionMatrix.data,c.nearClip,c.farClip,c.rect, d.width,d.height,l,mat.updateVersion,m.world.currentVersion,v.state.quality,v.app.scene.gsplat.alphaClipForward])};
}
export function signature(v){return state(v).key}
export class PersistentProbe{
 constructor(v){this.v=v;this.dev=v.app.graphicsDevice.wgpu;this.camera=v.metrology.global.camera.clone();this.camera.name='R4 diagnostic';this.camera.enabled=false;this.seq=0;this.dev.lost.then(()=>this.close())}
 close(){this.dead=true;this.seq++;this.camera?.destroy();this.camera=null;this.texture?.destroy();this.texture=null}
 prepare(){return this.ready(state(this.v))}
 async ready(s){
 const shader=sources(s.r);
 if(this.shader!==shader){this.shader=shader;this.pipes=Promise.all([pipeline(this.dev,shader,true),pipeline(this.dev,shader,false),primeAtlas(this.dev)])}
 await this.pipes;
 }
 async capture(u,vv,control=[],cancel=()=>false){
 if(control.length)throw Error('Bulk threshold draws disabled. Use the serial snapshot verifier.');
 if(this.locked)throw Error('Capture in progress');this.locked=true;
 const start=performance.now(),res=[],v=this.v,dev=this.dev;
 const buffer=(size,usage)=>{const b=dev.createBuffer({size,usage});res.push(b);return b};
 try{
 if(this.dead||u<0||u>=1||vv<0||vv>=1)throw Error('Invalid diagnostic state');
 const before=state(v);await this.ready(before);
 if(cancel()||state(v).key!==before.key)throw Error('View changed during preparation');
 // Submit the navigation frame before encoding the dependent read-only draw. No camera or scene material is swapped.
 v.app.fire('framerender');v.app.render();before.d.submit();
 const s=state(v),{r,c,d}=s;const serial=++this.seq;
 const cam=this.camera;cam.setPosition(v.metrology.global.camera.getPosition());cam.setRotation(v.metrology.global.camera.getRotation());
 const cc=cam.camera;cc.horizontalFov=c.horizontalFov;cc.fov=c.fov;cc.nearClip=c.nearClip;cc.farClip=c.farClip;cc.aspectRatioMode=v.metrology.engine.ASPECT_MANUAL;cc.aspectRatio=c.aspectRatio;cc.projectionOffset=c.projectionOffset.clone();
 const mainRay=ray(v,u,vv),probeRay=ray(v,u,vv,cam);
 if(Math.hypot(...mainRay.direction.map((k,i)=>k-probeRay.direction[i]))>1e-6)throw Error('Diagnostic ray mismatch');
 const forward=v.metrology.global.camera.forward,cos=dot(mainRay.direction,[forward.x,forward.y,forward.z]);
 const w=d.width,h=d.height,x=Math.floor(u*w),y=Math.floor(vv*h);
 if(!this.texture||this.w!==w||this.h!==h){this.texture?.destroy();this.texture=dev.createTexture({size:[w,h],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});this.w=w;this.h=h}
 const pipes=await this.pipes;
 if(cancel()||this.dead||state(v).key!==s.key)throw Error('Invalidated before submit');
 const mesh=r.meshInstance.mesh,sorted=r._material.getParameter('sortedIndices').data,proj=r.projector.projCache,count=r.intervalCompaction.numSplatsBuffer;
 const hits=buffer((1+cap*6)*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),read=buffer(hits.size,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
 const enc=dev.createCommandEncoder(),bind=(pipe,index,buffers)=>dev.createBindGroup({layout:pipe.getBindGroupLayout(index),entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))});
 const flip=1; // Canonical NDC in the navigation projector, top-left WebGPU viewport.
 function draw(pipe,record,far){
  const param=buffer(48,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  dev.queue.writeBuffer(param,0,new Float32Array([w,h,1/w,1/h,v.app.scene.gsplat.alphaClipForward,flip,c.nearClip,far,2*((x+.5)/w-u),2*(vv-(y+.5)/h),0,0]));
  const pass=enc.beginRenderPass({colorAttachments:[{view:this.texture.createView(),clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}]});pass.setPipeline(pipe);
  pass.setBindGroup(0,bind(pipe,0,[]));pass.setBindGroup(1,bind(pipe,1,record?[param,hits]:[param]));pass.setBindGroup(2,bind(pipe,2,[sorted.impl.buffer,proj.impl.buffer,count.impl.buffer]));
  pass.setScissorRect(x,y,1,1);pass.setVertexBuffer(0,mesh.vertexBuffer.impl.buffer);pass.setIndexBuffer(mesh.indexBuffer[0].impl.buffer,mesh.indexBuffer[0].bytesPerIndex===4?'uint32':'uint16');
  pass.drawIndexedIndirect(d.indirectDrawBuffer.impl.buffer,20*r.indirectDrawSlot);pass.end();
 }
 draw.call(this,pipes[0],true,c.farClip);enc.copyBufferToBuffer(hits,0,read,0,hits.size);
 dev.queue.submit([enc.finish()]);await dev.queue.onSubmittedWorkDone();await read.mapAsync(GPUMapMode.READ);
 const words=new Uint32Array(read.getMappedRange()),floats=new Float32Array(words.buffer);
 if(words[0]>cap)throw Error('Fragment capacity exceeded');
 const events=Array.from({length:words[0]},(_,i)=>{const b=1+i*6;return {order:words[b],z:floats[b+1],rgba:[...floats.slice(b+2,b+6)]}});
 events.sort((a,b)=>a.order-b.order);if(events.some((e,i)=>i&&e.order===events[i-1].order))throw Error('Duplicate order');
 const zs=[...new Set(events.map(e=>e.z))].sort((a,b)=>a-b),bytes=await rasterPrefixes(dev,events,zs,{});
 const samples=[{depth:c.nearClip/cos,alpha:0,rgbPrefix:[0,0,0]},...zs.map((z,i)=>({depth:z/cos,alpha:bytes[4*i+3]/255,rgbPrefix:[...bytes.slice(4*i,4*i+3)]}))];
 samples.push({...samples.at(-1),depth:c.farClip/cos});
 if(cancel()||this.dead||state(v).key!==s.key)throw Error('View changed during capture');
 return {samples,zs,bytes:[...bytes],events,cos,ray:mainRay,serial,lod:{kind:s.l.kind,level:s.l.fixedLevel,resident:s.l.residentSplats},fragments:events.length,reads:1+Number(events.length>0),ms:performance.now()-start};
 }finally{for(const b of res)b.destroy();this.locked=false}
 }
}

