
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
 const extra='@location(2) @interpolate(flat) r4Order:u32, @location(3) @interpolate(flat) r4Z:f32, @location(4) @interpolate(flat) centerXY:vec2f,';
 vs=replace(vs,'struct VertexOutput {','struct VertexOutput { '+extra);
 vs=replace(vs,'let cornerUV =','output.r4Order=order; output.r4Z=proj.w; output.centerXY=proj.xy; let cornerUV =');
 fs=replace(fs,'struct FragmentInput {','@group(1) @binding(1) var<storage,read_write> hits:array<atomic<u32>>; struct FragmentInput { @builtin(position) batchPosition:vec4f, '+extra);
 const target='output.color = vec4f(fragColor.xyz * fragColor.a, fragColor.a);';
 fs=replace(fs,target,target+`
 let offset=vec2i(input.batchPosition.xy)-vec2i(probe.shift.zw);
 var pixel=5u;
 if(all(offset==vec2i(0,0))){pixel=0u;}
 if(all(offset==vec2i(-2,0))){pixel=1u;}
 if(all(offset==vec2i(2,0))){pixel=2u;}
 if(all(offset==vec2i(0,-2))){pixel=3u;}
 if(all(offset==vec2i(0,2))){pixel=4u;}
 if(pixel<5u){let i=atomicAdd(&hits[pixel],1u);let b=5u+(pixel*16384u+i)*8u;if(i<16384u && b+7u<arrayLength(&hits)){
 atomicStore(&hits[b],input.r4Order);atomicStore(&hits[b+1u],bitcast<u32>(input.r4Z));
 atomicStore(&hits[b+2u],bitcast<u32>(output.color.x));atomicStore(&hits[b+3u],bitcast<u32>(output.color.y));
 atomicStore(&hits[b+4u],bitcast<u32>(output.color.z));atomicStore(&hits[b+5u],bitcast<u32>(output.color.w));atomicStore(&hits[b+6u],bitcast<u32>(input.centerXY.x));atomicStore(&hits[b+7u],bitcast<u32>(input.centerXY.y));}}`);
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
 if(l.kind==='octree'&&(l.pending||l.fixedLevel==null||!l.files.length))throw Error('Wait for a resident fixed LOD');
 const r=m?.renderer;if(!r?.usesGpuSort)throw Error('GPU order unavailable');
 return {r,d,c,l,key:JSON.stringify([g.gsplat.resource.id,g.getWorldTransform().data,c.viewMatrix.data,c.projectionMatrix.data,c.nearClip,c.farClip,c.rect, d.width,d.height,l,mat.updateVersion,m.world.currentVersion,v.state.quality,v.app.scene.gsplat.alphaClipForward])};
}
export function signature(v){return state(v).key}
export class PersistentProbe{
 constructor(v){this.v=v;this.dev=v.app.graphicsDevice.wgpu;this.camera=v.metrology.global.camera.clone();this.camera.name='R4 diagnostic';this.camera.enabled=false;this.seq=0;this.dev.lost.then(()=>this.close())}
 close(){this.dead=true;this.seq++;this.camera?.destroy();this.camera=null;this.texture?.destroy();this.texture=null;this.hits?.destroy();this.hits=null;this.staging?.destroy();this.staging=null}
 prepare(){return this.ready(state(this.v))}
 async ready(s){
 const shader=sources(s.r);
 if(this.shader!==shader){this.shader=shader;this.pipes=Promise.all([pipeline(this.dev,shader,true),primeAtlas(this.dev)])}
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
 // All five lanes retain full capacity on the GPU. Read their counters and a small
 // prefix first; dense rays read the outstanding words from this same snapshot.
 const counters=20,stride=32,lanes=5,fastCap=256;
 const hits=this.hits??=dev.createBuffer({size:counters+lanes*cap*stride,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
 const read=this.staging??=dev.createBuffer({size:counters+lanes*fastCap*stride,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
 const perf={gpu_issue_ms:0,readback_wait_ms:0,unpack_ms:0,atlas_ms:0,capture_ms:0,readback_bytes:read.size,draws:1,mapped_reads:1,gpu_raster_ms:null};
 let query,queryResolve,queryRead;
 if(dev.features.has('timestamp-query')){query=dev.createQuerySet({type:'timestamp',count:2});res.push(query);
  queryResolve=buffer(256,GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC);
  queryRead=buffer(16,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);}
 const issueStart=performance.now();
 const enc=dev.createCommandEncoder(),bind=(pipe,index,buffers)=>dev.createBindGroup({layout:pipe.getBindGroupLayout(index),entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))});
 const flip=1; // Canonical NDC in the navigation projector, top-left WebGPU viewport.
 function draw(pipe,record,far){
  const param=buffer(48,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  dev.queue.writeBuffer(param,0,new Float32Array([w,h,1/w,1/h,v.app.scene.gsplat.alphaClipForward,flip,c.nearClip,far,2*((x+.5)/w-u),2*(vv-(y+.5)/h),x,y]));
  const pass=enc.beginRenderPass({...(query?{timestampWrites:{querySet:query,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}}:{}),colorAttachments:[{view:this.texture.createView(),clearValue:[0,0,0,0],loadOp:'clear',storeOp:'discard'}]});pass.setPipeline(pipe);
  pass.setBindGroup(0,bind(pipe,0,[]));pass.setBindGroup(1,bind(pipe,1,record?[param,hits]:[param]));pass.setBindGroup(2,bind(pipe,2,[sorted.impl.buffer,proj.impl.buffer,count.impl.buffer]));
  pass.setScissorRect(x-2,y-2,5,5);pass.setVertexBuffer(0,mesh.vertexBuffer.impl.buffer);pass.setIndexBuffer(mesh.indexBuffer[0].impl.buffer,mesh.indexBuffer[0].bytesPerIndex===4?'uint32':'uint16');
  pass.drawIndexedIndirect(d.indirectDrawBuffer.impl.buffer,20*r.indirectDrawSlot);pass.end();
 }
 enc.clearBuffer(hits,0,counters);draw.call(this,pipes[0],true,c.farClip);
 enc.copyBufferToBuffer(hits,0,read,0,counters);
 for(let p=0;p<lanes;p++)enc.copyBufferToBuffer(hits,counters+p*cap*stride,read,counters+p*fastCap*stride,fastCap*stride);
 if(query){enc.resolveQuerySet(query,0,2,queryResolve,0);enc.copyBufferToBuffer(queryResolve,0,queryRead,0,16);}
 dev.queue.submit([enc.finish()]);perf.gpu_issue_ms=performance.now()-issueStart;
 let waitStart=performance.now();
 await Promise.all([read.mapAsync(GPUMapMode.READ),...(query?[queryRead.mapAsync(GPUMapMode.READ)]:[])]);
 perf.readback_wait_ms=performance.now()-waitStart;
 if(query){const stamps=new BigUint64Array(queryRead.getMappedRange());perf.gpu_raster_ms=Number(stamps[1]-stamps[0])/1e6;}
 const words=new Uint32Array(read.getMappedRange()),floats=new Float32Array(words.buffer);
 const counts=Array.from(words.subarray(0,lanes));
 if(counts.some(n=>n>cap))throw Error('Fragment capacity exceeded');
 const overflow=counts.map(n=>Math.max(0,n-fastCap));
 let moreWords,moreFloats;
 if(overflow.some(Boolean)){
  const bytes=overflow.reduce((a,b)=>a+b,0)*stride,extra=buffer(bytes,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST),copy=dev.createCommandEncoder();
  let dest=0;for(let p=0;p<lanes;p++){const size=overflow[p]*stride;if(size){copy.copyBufferToBuffer(hits,counters+(p*cap+fastCap)*stride,extra,dest,size);dest+=size}}
  dev.queue.submit([copy.finish()]);waitStart=performance.now();await extra.mapAsync(GPUMapMode.READ);perf.readback_wait_ms+=performance.now()-waitStart;
  moreWords=new Uint32Array(extra.getMappedRange());moreFloats=new Float32Array(moreWords.buffer);perf.readback_bytes+=bytes;perf.mapped_reads++;
 }
 const unpackStart=performance.now();let overflowOffset=0;
 const offsets=[[0,0],[-2,0],[2,0],[0,-2],[0,2]],pixels=[];
 for(let p=0;p<5;p++){
  const events=Array.from({length:counts[p]},(_,i)=>{const extra=i>=fastCap,wi=extra?moreWords:words,fi=extra?moreFloats:floats;
   const b=extra?(overflowOffset+i-fastCap)*8:5+(p*fastCap+i)*8;
   return {xy:[fi[b+6],fi[b+7]],order:wi[b],z:fi[b+1],rgba:[fi[b+2],fi[b+3],fi[b+4],fi[b+5]]}});
  overflowOffset+=overflow[p];
  events.sort((a,b)=>a.order-b.order);if(events.some((e,i)=>i&&e.order===events[i-1].order))throw Error('Duplicate order');
  const [dx,dy]=offsets[p],rr=ray(v,u+dx/w,vv+dy/h);
  pixels.push({dx,dy,events,ray:rr,cos:dot(rr.direction,[forward.x,forward.y,forward.z])});
 }
 const events=pixels[0].events;
 const zs=[...new Set(events.map(e=>e.z))].sort((a,b)=>a-b);perf.unpack_ms=performance.now()-unpackStart;const atlasStart=performance.now(),bytes=await rasterPrefixes(dev,events,zs,{});perf.atlas_ms=performance.now()-atlasStart;
 const samples=[{depth:c.nearClip/cos,alpha:0,rgbPrefix:[0,0,0]},...zs.map((z,i)=>({depth:z/cos,alpha:bytes[4*i+3]/255,rgbPrefix:[...bytes.slice(4*i,4*i+3)]}))];
 samples.push({...samples.at(-1),depth:c.farClip/cos});
 if(cancel()||this.dead||state(v).key!==s.key)throw Error('View changed during capture');
 perf.capture_ms=performance.now()-start;perf.lane_counts=counts;
 return {samples,zs,bytes:[...bytes],events,pixels,cos,ray:mainRay,serial,fragments:events.length,reads:perf.mapped_reads+Number(events.length>0),ms:perf.capture_ms,perf};
 }finally{if(this.staging?.mapState==='mapped')this.staging.unmap();for(const b of res)b.destroy();this.locked=false}
 }
}

