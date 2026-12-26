import {add,sub,mul,rotate,unit} from './math.mjs';

// Spatial index for rigid model transforms. Each leaf encloses centres and a
// conservative 4-sigma sphere. A plane test keeps near-plane crossings.
const indices=new WeakMap();
function buildIndex(data,m){
 const n=data.numSplats, x=data.getProp('x'),y=data.getProp('y'),z=data.getProp('z');
 const scales=[0,1,2].map(k=>data.getProp('scale_'+k));
 const world=new Float64Array(n*4),lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
 for(let i=0;i<n;i++){
  for(let k=0;k<3;k++){
   const v=m[k]*x[i]+m[k+4]*y[i]+m[k+8]*z[i]+m[k+12];
   world[4*i+k]=v;lo[k]=Math.min(lo[k],v);hi[k]=Math.max(hi[k],v);
  }
  const a=Math.max(scales[0][i],scales[1][i],scales[2][i]);
  world[4*i+3]=4*(data.activated?a:Math.exp(a));
 }
 const spread=v=>{v=(v|(v<<16))&0x030000ff;v=(v|(v<<8))&0x0300f00f;v=(v|(v<<4))&0x030c30c3;return (v|(v<<2))&0x09249249;};
 const keys=new Uint32Array(n),rows=new Uint32Array(n);
 for(let i=0;i<n;i++){rows[i]=i;for(let k=0;k<3;k++)keys[i]|=spread(Math.floor(1023*(world[4*i+k]-lo[k])/Math.max(1e-20,hi[k]-lo[k])))<<k;}
 rows.sort((a,b)=>keys[a]-keys[b]||a-b);
 const blocks=[];
 for(let i=0;i<n;i+=64){
  const a=[Infinity,Infinity,Infinity],b=[-Infinity,-Infinity,-Infinity];
  for(let j=i;j<Math.min(n,i+64);j++){const p=4*rows[j];for(let k=0;k<3;k++){a[k]=Math.min(a[k],world[p+k]-world[p+3]);b[k]=Math.max(b[k],world[p+k]+world[p+3]);}}
  blocks.push([...a.map((v,k)=>(v+b[k])/2),...a.map((v,k)=>(b[k]-v)/2)]);
 }
 const coarse=[];
 for(let i=0;i<blocks.length;i+=64){
  const low=[Infinity,Infinity,Infinity],high=[-Infinity,-Infinity,-Infinity];
  for(let j=i;j<Math.min(i+64,blocks.length);j++)for(let k=0;k<3;k++){
   low[k]=Math.min(low[k],blocks[j][k]-blocks[j][k+3]);
   high[k]=Math.max(high[k],blocks[j][k]+blocks[j][k+3]);
  }
  coarse.push([...low.map((v,k)=>(v+high[k])/2),...low.map((v,k)=>(high[k]-v)/2)]);
 }
 return {rows,blocks,coarse};
}
function planes(p,pixel,guard=0){
 const ox=Math.max(0,Math.min(p.w-200,Math.round(pixel[0]-100))),oy=Math.max(0,Math.min(p.h-200,Math.round(pixel[1]-100)));
 const normals=[add(p.right,mul(p.forward,(p.w/2-ox+3+guard)/p.f)),add(mul(p.right,-1),mul(p.forward,(ox+203+guard-p.w/2)/p.f)),add(mul(p.up,-1),mul(p.forward,(p.h/2-oy+3+guard)/p.f)),add(p.up,mul(p.forward,(oy+203+guard-p.h/2)/p.f)),p.forward];
 return normals.map(n=>[...n,-n.reduce((s,v,k)=>s+v*p.eye[k],0),...n.map(Math.abs)]);
}
export function localViews(viewer,pose,pivot,pixel,translationPlan){
 if(!viewer.app.graphicsDevice.isWebGPU)throw Error('FAST local Complete requires WebGPU.');
 const start=performance.now(),entity=viewer.app.root.findOne(n=>!!n.gsplat),resource=entity.gsplat.resource,data=resource.gsplatData;
 if(data?.constructor.name!=='GSplatData')throw Error('FAST experiment requires an uncompressed Gaussian PLY.');
 const m=Array.from(entity.getWorldTransform().data),key=m.join(',');
 if([0,4,8].some(i=>Math.abs(Math.hypot(m[i],m[i+1],m[i+2])-1)>1e-5))throw Error('FAST requires rigid import axes.');
 let cached=indices.get(resource);
 if(cached?.key!==key){cached={key,...buildIndex(data,m)};indices.set(resource,cached);}
 const indexed=performance.now(),views=[planes(pose,pixel)];
 if(translationPlan){
  for(const offset of translationPlan){
   const eye=add(pose.eye,add(mul(pose.right,offset.right),mul(pose.up,offset.up)));
   views.push(planes({...pose,eye},pixel,100));
  }
 }else
 for(const [h,v] of [[1,1],[-1,1],[1,-1],[-1,-1],[1,0],[-1,0],[0,1],[0,-1]]){
  const axis=unit(sub(mul(pose.right,v),mul(pose.up,h)));
  for(let deg=2;deg<=40;deg+=2)views.push(planes({...pose,eye:add(pivot,rotate(sub(pose.eye,pivot),axis,deg)),right:rotate(pose.right,axis,deg),up:rotate(pose.up,axis,deg),forward:rotate(pose.forward,axis,deg)},pixel));
 }
 const mask=new Uint8Array(data.numSplats);let count=0;
 function intersects(box,view){
  for(const plane of view){
   const upper=plane[0]*box[0]+plane[1]*box[1]+plane[2]*box[2]+plane[3]+plane[4]*box[3]+plane[5]*box[4]+plane[6]*box[5];
   if(upper<0)return false;
  }
  return true;
 }
 for(let page=0;page<cached.coarse.length;page++){
  const active=views.filter(view=>intersects(cached.coarse[page],view));
  if(!active.length)continue;
  for(let i=page*64;i<Math.min((page+1)*64,cached.blocks.length);i++){
   if(!active.some(view=>intersects(cached.blocks[i],view)))continue;
   for(let j=i*64;j<Math.min(i*64+64,mask.length);j++){mask[cached.rows[j]]=1;count++;}
  }
 }
 if(!count)throw Error('FAST selection empty.');
 const selected=new Uint32Array(count);for(let i=0,j=0;i<mask.length;i++)if(mask[i])selected[j++]=i;
 // Gather the viewer's already encoded GPU texels in source-row order.
 // Use the original bounds as a conservative bound for the local resource.
 const subset={numSplats:count,shBands:data.shBands,
  calcAabb:box=>box.copy(resource.aabb),
  getCenters:()=>{
   const centers=new Float32Array(count*3),source=["x","y","z"].map(k=>data.getProp(k));
   for(let i=0;i<count;i++)for(let k=0;k<3;k++)centers[i*3+k]=source[k][selected[i]];
   return centers;
  }};
 class PackedLocalResource extends resource.constructor {
  copyStream(name){
   const src=resource.streams.getTexture(name),dst=this.streams.getTexture(name);
   if(!src||!dst)return;
   const input=src._levels[0],output=dst.lock(),stride=input.length/(src.width*src.height);
   if(!Number.isInteger(stride)||stride<1)throw Error('Unsupported packed Gaussian texture layout.');
   for(let i=0;i<count;i++){
    const from=selected[i]*stride,to=i*stride;
    for(let k=0;k<stride;k++)output[to+k]=input[from+k];
   }
   dst.unlock();
  }
  updateColorData(){this.copyStream('splatColor');}
  updateTransformData(){this.copyStream('transformA');this.copyStream('transformB');}
  updateSHData(){for(const name of ['splatSH_1to3','splatSH_4to7','splatSH_8to11','splatSH_12to15'])this.copyStream(name);}
 }
 const local=new PackedLocalResource(viewer.app.graphicsDevice,subset);
 const node=new viewer.metrology.engine.Entity('FAST local orbit');entity.addChild(node);
 try{node.addComponent('gsplat',{unified:true,resource:local});entity.gsplat.enabled=false;}
 catch(e){node.destroy();local.destroy();throw e;}
 return {stats:{count,total:data.numSplats,indexMs:indexed-start,selectionAndUploadMs:performance.now()-indexed},close(){node.destroy();entity.gsplat.enabled=true;local.destroy();}};
}

