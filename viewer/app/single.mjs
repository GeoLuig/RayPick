import {manager} from './lod.mjs';
export function configure(g,hybrid){
 const renderer=manager(g.v)?.renderer,storage=renderer?.projector?.projCache;
 if(!storage)throw Error('Projected hybrid cache unavailable');
 const device=g.v.app.graphicsDevice,make=device.createBindGroupFormatImpl;
 device.createBindGroupFormatImpl=function(format){
  for(const b of format.storageBufferFormats)if(b.name==='r3Hits')b.visibility=2;
  return make.call(this,format)
 };
 g.restoreBinding=()=>{device.createBindGroupFormatImpl=make};
 const cap=16384;g.fragments=new storage.constructor(g.v.app.graphicsDevice,(1+cap*6)*4,12);
 const vary='varying @interpolate(flat, either) r3Order: u32;\nvarying @interpolate(flat, either) r3Z: f32;\n';
 g.material.shaderChunks.wgsl.set('gsplatHybridVS',vary+hybrid.replace('let cornerUV =','output.r3Order = order; output.r3Z = proj.w;\n let cornerUV ='));
 const source=globalThis.r3FragmentSource;
 if(!source)throw Error('Missing native fragment source');
 const target='output.color = vec4f(fragColor.xyz * fragColor.a, fragColor.a);';
 if(!source.includes(target))throw Error('Unrecognized native forward output');
 g.material.shaderChunks.wgsl.set('gsplatPS',vary+'var<storage, read_write> r3Hits: array<atomic<u32>>;\nuniform r3Pixel: vec2f;\n'+source.replace(target,target+`
 if(all(vec2u(pcPosition.xy)==vec2u(uniform.r3Pixel))){
 let idx=atomicAdd(&r3Hits[0],1u);let b=1u+6u*idx;
 if(b+5u<arrayLength(&r3Hits)){
 atomicStore(&r3Hits[b],r3Order);atomicStore(&r3Hits[b+1u],bitcast<u32>(r3Z));
 atomicStore(&r3Hits[b+2u],bitcast<u32>(output.color.x));atomicStore(&r3Hits[b+3u],bitcast<u32>(output.color.y));
 atomicStore(&r3Hits[b+4u],bitcast<u32>(output.color.z));atomicStore(&r3Hits[b+5u],bitcast<u32>(output.color.w));
 }}`));
 g.material.setParameter('r3Hits',g.fragments);
 g.material.setParameter('r3Pixel',new Float32Array([1e6,1e6]));
}
const pipes=new WeakMap();
export async function rasterPrefixes(dev,events,zs,times){
 if(!events.length)return new Uint8Array(4);
 if(zs.length>dev.limits.maxTextureDimension2D)throw Error('Atlas too wide');
 const encStart=performance.now();const ranks=new Map(zs.map((z,i)=>[z,i]));const inputs=new Float32Array(events.length*8);
 for(const [i,e] of events.entries()){inputs.set(e.rgba,i*8);inputs[i*8+4]=ranks.get(e.z);inputs[i*8+5]=zs.length}
 const shader=`
 struct E {color:vec4f, span:vec4f}
 @group(0) @binding(0) var<storage,read> events:array<E>;
 struct V {@builtin(position) p:vec4f,@location(0) @interpolate(flat) c:vec4f}
 @vertex fn vs(@builtin(instance_index) i:u32,@builtin(vertex_index) j:u32)->V{
 let e=events[i];let left=2.*e.span.x/e.span.y-1.;
 let x=select(left,1.,j==1u || j==3u);let y=select(-1.,1.,j>=2u);
 return V(vec4f(x,y,0.,1.),e.color);}
 @fragment fn fs(v:V)->@location(0) vec4f{return v.c;}`;
 let pipe=pipes.get(dev);if(!pipe){const module=dev.createShaderModule({code:shader}),blend={operation:'add',srcFactor:'one',dstFactor:'one-minus-src-alpha'};
 pipe=await dev.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format:'rgba8unorm',blend:{color:blend,alpha:blend}}]},primitive:{topology:'triangle-strip'}});pipes.set(dev,pipe)}
 const buf=dev.createBuffer({size:inputs.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),tex=dev.createTexture({size:[zs.length,1],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC}),size=Math.ceil(zs.length/64)*256,read=dev.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
 try{dev.queue.writeBuffer(buf,0,inputs);
 const enc=dev.createCommandEncoder(),pass=enc.beginRenderPass({colorAttachments:[{view:tex.createView(),clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}]});pass.setPipeline(pipe);pass.setBindGroup(0,dev.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:buf}}]}));pass.draw(4,events.length);pass.end();enc.copyTextureToBuffer({texture:tex},{buffer:read,bytesPerRow:size},[zs.length,1]);dev.queue.submit([enc.finish()]);times.atlasIssue=performance.now()-encStart;const readStart=performance.now();await read.mapAsync(GPUMapMode.READ);times.atlasRead=performance.now()-readStart;return new Uint8Array(read.getMappedRange()).slice(0,zs.length*4);
 }finally{buf.destroy();tex.destroy();read.destroy()}
}
export async function collect(g){
 const d=g.v.app.graphicsDevice;g.fragments.clear();g.material.setParameter('r3Pixel',new Float32Array([g.x,g.y]));g.material.setParameter('experimentFar',g.saved.far);g.material.setParameter('experimentNear',g.saved.near);g.material.update();
 const t=performance.now();g.v.app.fire('framerender');g.v.app.render();g.v.app.renderNextFrame=false;g.times.renderIssue+=performance.now()-t;
 const rr=manager(g.v,g.node)?.renderer;
 const mat=rr?._material;
 const diag={params:Object.keys(mat?.parameters||{}),chunk:mat?.shaderChunks?.wgsl?.get('gsplatPS')?.includes('r3Hits'),pixel:[g.x,g.y]};
 const vars=mat?.variants;
 globalThis.r3Diag=diag;
 if(globalThis.r3Fence){const ts=performance.now();d.submit();await d.wgpu.queue.onSubmittedWorkDone();g.times.renderDrain=performance.now()-ts}
 const stamp=performance.now(),bytes=await g.fragments.read(0,g.fragments.byteSize,null,true);
 g.times.fragmentRead=performance.now()-stamp;const u=new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4),f=new Float32Array(u.buffer,u.byteOffset,u.length);
 if(u[0]>16384)throw Error('Fragment overflow: '+u[0]);const events=[];
 for(let i=0;i<u[0];i++){const b=1+i*6;events.push({order:u[b],z:f[b+1],rgba:[...f.slice(b+2,b+6)]})}
 events.sort((a,b)=>a.order-b.order);if(new Set(events.map(e=>e.order)).size!==events.length)throw Error('Duplicate fragment order');
 const zs=[...new Set(events.map(e=>e.z))].sort((a,b)=>a-b),start=performance.now(),prefix=await rasterPrefixes(d.wgpu,events,zs,g.times);g.times.replayAndRead=performance.now()-start;
 g.frames=1;g.events={events,zs,bytes:[...prefix]};
 return (depth,cosine)=>{const cutoffViewDepth=depth*cosine;let l=0,h=zs.length;while(l<h){const m=(l+h)>>>1;if(zs[m]<=Math.fround(cutoffViewDepth))l=m+1;else h=m}
 const rgba=l?prefix.subarray((l-1)*4,l*4):[0,0,0,0];return {depth,cutoffViewDepth,alpha:rgba[3]/255,rgbPrefix:[...rgba.slice(0,3)]}};
}







// Compile the independent replay pipeline on a transparent dummy primitive only.
export async function primeAtlas(device){
 return rasterPrefixes(device,[{z:1,rgba:[0,0,0,0]}],[1],{});
}

