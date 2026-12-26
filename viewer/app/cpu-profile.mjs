import {compositing,kernelOpacity} from './ray-math.mjs';
// Independent analytic projection of source PLY Gaussians. No picker/depth output is read here.
export async function cpuProfile(v,u,vv,cosine,cancelled=()=>false){
 const node=v.app.root.findOne(n=>!!n.gsplat),data=node.gsplat.resource.gsplatData;
 if(data?.constructor.name!=='GSplatData')return {status:'NOT TESTED',reason:'CPU individual-alpha adapter is qualified only for uncompressed PLY. GPU profiles still operate on this format.'};
 const names=['x','y','z','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'],a=Object.fromEntries(names.map(n=>[n,data.getProp(n)]));
 if(names.some(n=>!a[n]))return {status:'NOT TESTED',reason:'Gaussian PLY attributes unavailable.'};
 const camera=v.metrology.global.camera.camera,m=new v.metrology.engine.Mat4().mul2(camera.viewMatrix,node.getWorldTransform()).data,P=camera.projectionMatrix.data,w=v.app.graphicsDevice.width,h=v.app.graphicsDevice.height,fx=P[0]*w/2,fy=P[5]*h/2;
 const pixel=[u*w,vv*h],events=[],aa=v.app.scene.gsplat.antiAlias,clip=v.app.scene.gsplat.alphaClipForward,minSize=v.app.scene.gsplat.minPixelSize,cap=Math.min(1024,w,h),model=node.getWorldTransform().data,modelNorm=Math.hypot(model[0],model[1],model[2],model[4],model[5],model[6],model[8],model[9],model[10]);
 const started=performance.now();let invalid=0;
 for(let i=0;i<data.numSplats;i++){
  if(i%32768===0){if(cancelled())throw Error('CPU profile cancelled.');await new Promise(r=>setTimeout(r,0));}
  const x=a.x[i],y=a.y[i],z=a.z[i],vx=m[0]*x+m[4]*y+m[8]*z+m[12],vy=m[1]*x+m[5]*y+m[9]*z+m[13],d=-(m[2]*x+m[6]*y+m[10]*z+m[14]);
  if(!(d>=camera.nearClip&&d<=camera.farClip))continue;
  const sx=data.activated?a.scale_0[i]:Math.exp(a.scale_0[i]),sy=data.activated?a.scale_1[i]:Math.exp(a.scale_1[i]),sz=data.activated?a.scale_2[i]:Math.exp(a.scale_2[i]);
  const dx=pixel[0]-w/2*(1+P[0]*vx/d-P[8]),dy=pixel[1]-h/2*(1-P[5]*vy/d+P[9]);
  const jnorm=Math.hypot(fx/d,fy/d,fx*vx/(d*d),fy*vy/(d*d)),bound=Math.SQRT2*2*Math.max(sx,sy,sz)*modelNorm*jnorm+1;
  if(Math.hypot(dx,dy)>bound)continue;
  let qx=a.rot_1[i],qy=a.rot_2[i],qz=a.rot_3[i],qw=a.rot_0[i],norm=Math.hypot(qx,qy,qz,qw);if(!(norm>0&&Number.isFinite(norm+sx+sy+sz))){invalid++;continue;}qx/=norm;qy/=norm;qz/=norm;qw/=norm;
  const columns=[[1-2*(qy*qy+qz*qz),2*(qx*qy+qz*qw),2*(qx*qz-qy*qw)],[2*(qx*qy-qz*qw),1-2*(qx*qx+qz*qz),2*(qy*qz+qx*qw)],[2*(qx*qz+qy*qw),2*(qy*qz-qx*qw),1-2*(qx*qx+qy*qy)]],scales=[sx,sy,sz];
  let ca=0,cb=0,cc=0;
  for(let k=0;k<3;k++){const p=columns[k].map(t=>t*scales[k]),ax=m[0]*p[0]+m[4]*p[1]+m[8]*p[2],ay=m[1]*p[0]+m[5]*p[1]+m[9]*p[2],az=m[2]*p[0]+m[6]*p[1]+m[10]*p[2],jx=fx/d*ax+fx*vx/(d*d)*az,jy=-fy/d*ay-fy*vy/(d*d)*az;ca+=jx*jx;cb+=jx*jy;cc+=jy*jy;}
  const determinant=ca*cc-cb*cb;ca+=.075;cc+=.075;const detBlur=ca*cc-cb*cb,mid=(ca+cc)/2,radius=Math.hypot((ca-cc)/2,cb),lambda1=mid+radius,lambda2=Math.max(mid-radius,.025),r1=Math.min(Math.sqrt(8*lambda1),cap),r2=Math.min(Math.sqrt(8*lambda2),cap);
  if(2*Math.max(r1,r2)<minSize)continue;
  const theta=.5*Math.atan2(2*cb,ca-cc),cx=Math.cos(theta),cy=Math.sin(theta),q=((dx*cx+dy*cy)/r1)**2+((-dx*cy+dy*cx)/r2)**2;
  if(q>=1)continue;
  const opacity=data.activated?a.opacity[i]:1/(1+Math.exp(-a.opacity[i])),alpha=kernelOpacity(q,opacity)*(aa?Math.sqrt(Math.max(0,determinant/detBlur)):1);
  if(alpha>=clip&&Number.isFinite(alpha))events.push({id:i,depth:d/cosine,alpha});
 }
 const result=compositing(events);return {status:invalid?'FAIL':'PASS',definition:'CPU projected footprint, independent source PLY; GPU work-buffer quantisation is not replicated',events:result,total:result.at(-1)?.cumulative||0,invalid,scanned:data.numSplats,durationMs:performance.now()-started,antiAlias:aa,alphaClipForward:clip};
}
