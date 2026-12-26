import {manager} from './lod.mjs';

// Conservative superset of the native quads. Keep both render-target Y conventions.
const shader=`
@group(0) @binding(0) var<storage,read> indices:array<u32>;
@group(0) @binding(1) var<storage,read> cache:array<u32>;
@group(0) @binding(2) var<storage,read> count:array<u32>;
struct Output { n:atomic<u32>, hits:array<vec3u> }
@group(0) @binding(3) var<storage,read_write> out:Output;
@group(0) @binding(4) var<uniform> pixel:vec4f;
@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) id:vec3u){
 let i=id.x+id.y*32768u*128u;
 if(i>=count[0] || i>=arrayLength(&indices)){return;}
 let idx=indices[i];let b=idx*8u;
 let w=bitcast<f32>(cache[b+3u]);
 if(w<=0){return;}
 let xy=vec2f(bitcast<f32>(cache[b]),bitcast<f32>(cache[b+1u]))/w*pixel.zw;
 let lim=abs(unpack2x16float(cache[b+4u]))+abs(unpack2x16float(cache[b+5u]))+vec2f(4);
 if(abs(xy.x-pixel.x)>lim.x || min(abs(xy.y-pixel.y),abs(xy.y+pixel.y))>lim.y){return;}
 let k=atomicAdd(&out.n,1u);
 if(k<arrayLength(&out.hits)){out.hits[k]=vec3u(i,idx,bitcast<u32>(w));}
}`;
const pipelines=new WeakMap();
export async function candidates(g){
 const v=g.v,d=v.app.graphicsDevice,dev=d.wgpu,r=manager(v,g.node)?.renderer;
 const sorted=r?._material?.getParameter('sortedIndices')?.data,proj=r?.projector?.projCache,count=r?.intervalCompaction?.numSplatsBuffer;
 if(!sorted?.impl?.buffer||!proj||!count||!g.projectionCache?.stats.active)return null;
 let pipe=pipelines.get(dev);
 if(!pipe){pipe=await dev.createComputePipelineAsync({layout:'auto',compute:{module:dev.createShaderModule({code:shader}),entryPoint:'main'}});pipelines.set(dev,pipe)}
 const size=16*(8192+1),buffers=[];
 function make(size,usage){const b=dev.createBuffer({size,usage});buffers.push(b);return b}
 try{
 const out=make(size,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),read=make(size,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST),param=make(16,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
 dev.queue.writeBuffer(param,0,new Float32Array([2*g.x+1-g.w,g.h-2*g.y-1,g.w,g.h]));
 const group=dev.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[sorted.impl.buffer,proj.impl.buffer,count.impl.buffer,out,param].map((buffer,binding)=>({binding,resource:{buffer}}))});
 const enc=dev.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(pipe);pass.setBindGroup(0,group);
 const n=Math.ceil(sorted.byteSize/512);pass.dispatchWorkgroups(Math.min(n,32768),Math.ceil(n/32768));pass.end();enc.copyBufferToBuffer(out,0,read,0,size);dev.queue.submit([enc.finish()]);await read.mapAsync(GPUMapMode.READ);
 const words=new Uint32Array(read.getMappedRange()),floats=new Float32Array(words.buffer);
 if(words[0]>8192)return null;
 const hits=Array.from({length:words[0]},(_,j)=>({order:words[4+j*4],idx:words[5+j*4],z:floats[6+j*4]}));
 const levels=hits.map(h=>h.z).sort((a,b)=>a-b);
 return {levels,rank(depth){let a=0,b=levels.length;while(a<b){const m=(a+b)>>>1;if(levels[m]<=Math.fround(depth))a=m+1;else b=m}return a}};
 }finally{for(const b of buffers)b.destroy()}
}


