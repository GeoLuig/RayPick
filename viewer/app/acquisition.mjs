import {add,sub,mul,dot,unit,rotate,projection} from './math.mjs';

// Rendering adapter for the unchanged OpenCV tracker, branch planner and robust C# solver.
export async function acquire(host,method,pixel,pivot,options){
 const {camera:captureCamera,capture,setPose,api,track,progress,cancelled}=host;
 const native=captureCamera(),factor=options.contextFactor||1,original={...native,f:native.f/factor},w=original.w,h=original.h,observations=[],statuses=[],angles={},branchSteps={};
 const nativePixel=pixel.slice();pixel=pixel.map((v,i)=>((v+.5)-(i===0?w:h)/2)/factor+(i===0?w:h)/2-.5);
 const branchPoses={};
 let images=0,windows={};
 const timings={renderMs:0,readMs:0,grayMs:0,cpuSortWaitMs:0,copySubmitMs:0,mapWaitMs:0,pooledReadbacks:0,trackingMs:0,transportMs:0};
 const branches=async jobs=>{const results=await Promise.allSettled(jobs);const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;return results.map(r=>r.value);};
 const check=()=>{if(cancelled())throw Error('Acquisition cancelled.');const camera=captureCamera();if(camera.w!==w||camera.h!==h)throw Error('Viewport resized. Click again.');};
 const frame=async(pose,center)=>{
  check();setPose(pose);const f=await capture(center);images++;
  for(const key of ['renderMs','readMs','grayMs','cpuSortWaitMs','copySubmitMs','mapWaitMs'])timings[key]+=f.timing[key]??0;
  if(Number.isFinite(f.timing.mapWaitMs))timings.pooledReadbacks++;
  check();return f;
 };
 const obs=(branch,angle,p,pose)=>({branch,angle,u:p[0],v:p[1],projection:projection(pose),eye:pose.eye});
 const center=await frame(original,pixel);observations.push(obs('Center',0,pixel,original));
 const follow=async(previous,current,at)=>{
  check();const m=await track(previous,current,at);
  timings.trackingMs+=m.trackingMs;timings.transportMs+=m.roundTripMs-m.trackingMs;
  if(m.ok) windows[m.window]=(windows[m.window]||0)+1;
  return m.ok&&m.fb<=1.5&&m.pixel[0]>=10&&m.pixel[1]>=10&&m.pixel[0]<w-10&&m.pixel[1]<h-10?m:null;
 };
 if(method==='Translation'){
  // The camera target supplies a planning scale only. No picker point enters this plan or solver.
  const plan=options.translationPlan??await api('plan',{method,depth:original.distance,fx:original.f,fy:original.f});
  const pixelStep=options.translationStep||5;
  const translationBranches=await branches(['Right','Left','Up','Down'].map(async branch=>{
   let previous=center,at=pixel,reached=0;const accepted=[];
   for(const offset of plan.filter(p=>p.branch===branch&&p.pixels<=options.translationMaximum&&p.pixels%pixelStep===0)){
    const shift=add(mul(original.right,offset.right),mul(original.up,offset.up));
    const pose={...original,eye:add(original.eye,shift)};
    const dx=branch==='Right'?-pixelStep:branch==='Left'?pixelStep:0,dy=branch==='Up'?pixelStep:branch==='Down'?-pixelStep:0;
    const predicted=[at[0]+dx,at[1]+dy];
    if(predicted[0]<12||predicted[1]<12||predicted[0]>=w-12||predicted[1]>=h-12)break;
    progress(branch+' '+offset.pixels+' px');
    const next=await frame(pose,predicted),tracked=await follow(previous,next,at);
    if(!tracked){statuses.push({branch,offset:offset.pixels,reason:'Tracking rejected'});break;}
    accepted.push(obs(branch,offset.pixels,tracked.pixel,pose));previous=next;at=tracked.pixel;reached=offset.pixels;
   }angles[branch]=reached;branchSteps[branch]=pixelStep;
   return accepted;
  }));
  for(const accepted of translationBranches)observations.push(...accepted);
 }else{
  if(!pivot)throw Error('Orbit requires an original SuperSplat picker surface.');
  // maximum orbit width can be set (default 40 degrees)
  const maxDeg=Number.isFinite(options.orbitMax)?options.orbitMax:40;
  async function branch(name){
   const horizontal=name.endsWith('Right')?1:-1,vertical=name.startsWith('Upper')?1:-1;
   const axis=unit(name==='Right'?mul(original.up,-1):name==='Left'?original.up:name==='Up'?original.right:name==='Down'?mul(original.right,-1):sub(mul(original.right,vertical),mul(original.up,horizontal)));
   const poseAt=deg=>({...original,eye:add(pivot,rotate(sub(original.eye,pivot),axis,deg)),right:rotate(original.right,axis,deg),up:rotate(original.up,axis,deg),forward:rotate(original.forward,axis,deg)});
   branchPoses[name]=poseAt;
   // Orbit crop centers and poses are independent of flow. Queue their GPU copies together.
   // The original sequential tracker still decides acceptance and 4° -> 2° refinement.
   const ready=new Map();
   const nextFrame=(deg,pose)=>{
    if(!host.prefetchOrbit||deg%4)return frame(pose,pixel);
    if(!ready.has(deg)){
     for(let angle=deg;angle<=Math.min(maxDeg,deg+8);angle+=4){
      const pending=frame(poseAt(angle),pixel);
      pending.catch(()=>{});
      ready.set(angle,pending);
     }
    }
    return ready.get(deg);
   };
   let previous=center,at=pixel,step=4,lastGood=0;const candidates=[];
   const accept=(image,m,deg,pose)=>{previous=image;at=m.pixel;lastGood=deg;candidates.push(obs(name,deg,at,pose));};
   for(let deg=4;deg<=maxDeg;deg+=step){
    progress(name+' '+deg+'°');const pose=poseAt(deg);
    const current=await nextFrame(deg,pose);let tracked=await follow(previous,current,at);
    if(tracked){accept(current,tracked,deg,pose);continue;}
    const refinement=await api('refine',{step,angle:deg});
    if(refinement.refined){
     step=refinement.step;const middle=refinement.middle,midPose=poseAt(middle),mid=await frame(midPose,pixel),midTrack=await follow(previous,mid,at);
     if(midTrack){
      accept(mid,midTrack,middle,midPose);setPose(pose);tracked=await follow(previous,current,at);
      if(tracked){accept(current,tracked,deg,pose);continue;}
     }
    }
    statuses.push({branch:name,angle:deg,reason:'Tracking lost'});break;
   }
   await branches([...ready.values()]);angles[name]=lastGood;branchSteps[name]=step;
   return candidates.filter(o=>o.angle%8===0||o.angle===lastGood);
  }
  // Independent branches overlap GPU readback; each branch retains sequential LK and refinement.
  // Append in Rhino's original order so the robust solver receives a deterministic input sequence.
  for(const accepted of await branches(['UpperRight','UpperLeft','LowerRight','LowerLeft'].map(branch)))observations.push(...accepted);
  const cardinals=await api('plan',{method,angles,mode:options.orbitMode});
  for(const accepted of await branches(cardinals.map(branch)))observations.push(...accepted);
 }
 check();
 if(options.collectOnly)return {observations,images,angles,branchSteps,windows,statuses,timings};
 let solution=await api('solve',{origin:method==='Translation'?original.eye:pivot,observations,requireCenter:method==='Translation'||factor>1});
 if(!solution.success)throw Error(solution.message||'Triangulation rejected.');
 if(factor>1){
  // Wider context guides matching only. Reconfirm using native intrinsics before publishing XYZ.
  const precise={...native};
  const center=await frame(precise,nativePixel),refined=[obs('Center',0,nativePixel,precise)];
  for(const name of ['UpperRight','UpperLeft','LowerRight','LowerLeft','Right','Left','Up','Down']){
   let previous=center,at=nativePixel;
   for(const index of solution.inliers.filter(i=>i>0&&observations[i].branch===name).sort((a,b)=>observations[a].angle-observations[b].angle)){
    const coarse=observations[index],pose={...branchPoses[name](coarse.angle),f:native.f};
    const predicted=[coarse.u,coarse.v].map((v,i)=>((v+.5)-(i===0?w:h)/2)*factor+(i===0?w:h)/2-.5);
    progress(name+' '+coarse.angle+'° · native confirmation');
    const next=await frame(pose,predicted),tracked=await follow(previous,next,at);
    if(!tracked)break;
    refined.push(obs(name,coarse.angle,tracked.pixel,pose));previous=next;at=tracked.pixel;
   }
  }
  solution=await api('solve',{origin:pivot,observations:refined,requireCenter:true});
  if(!solution.success)throw Error('Wider context not confirmed at native resolution: '+solution.message);
  observations.splice(0,observations.length,...refined);
 }
 return {method,world:solution.xyz,sigma:solution.sigma,covariance:solution.covariance,rms:solution.rms,used:solution.used,
  images,angles,branchSteps,windows,observations,statuses,inliers:solution.inliers,sourcePixel:pixel,sourceCamera:original,
  contextFactor:factor,nativeConfirmed:factor>1,timings,accuracy:null,algorithm:'Rhino LK + robust photogrammetric solver'};
}

// Translation seeds the pivot; the final solver receives both families of rays, once each.
export async function acquireComplete(host,pixel,options){
 const translationPlan=host.prepareTranslation?await host.prepareTranslation():undefined;
 // maximum translation can be set (default 30 px). The relative depth error of the seed is about
 // tracking error / maximum translation: 60 px halves it compared with 30 px.
 const candidate=await acquire(host,'Translation',pixel,null,{...options,contextFactor:1,translationStep:10,translationMaximum:options.completeTranslationMax||30,translationPlan});
 host.prepareOrbit?.(candidate.world);
 const orbit=await acquire(host,'Orbit',pixel,candidate.world,{...options,contextFactor:1,collectOnly:true});
 const observations=[...candidate.observations.map(o=>({...o,family:'Translation'})),...orbit.observations.slice(1).map(o=>({...o,family:'Orbit'}))];
 const origin=host.camera().eye;
 const solution=await host.api('solve',{origin,observations,requireCenter:true});
 if(!solution.success)throw Error('Joint adjustment rejected: '+solution.message);
 const families=new Set(solution.inliers.filter(i=>i>0).map(i=>i<candidate.observations.length?'Translation':'Orbit'));
 if(!families.has('Translation')||!families.has('Orbit'))throw Error('Joint adjustment must retain Translation and Orbit observations.');
 const timings=Object.fromEntries(Object.keys(candidate.timings).map(k=>[k,candidate.timings[k]+orbit.timings[k]]));
 // same observations, point constrained to the click ray. The joint result stays in jointWorld.
 const ray=options.solutionMode==='joint'?null:onRay(observations,solution.xyz);
 return {method:'Complete',world:ray?ray.world:solution.xyz,jointWorld:solution.xyz,onRay:ray,sigma:solution.sigma,covariance:solution.covariance,rms:solution.rms,used:solution.used,
  images:candidate.images+orbit.images,observations,inliers:solution.inliers,statuses:[...candidate.statuses,...orbit.statuses],
  timings,accuracy:null,algorithm:'Rhino LK + joint Translation/Orbit robust adjustment',pickerUsed:false,
  candidate:{world:candidate.world,sigma:candidate.sigma,used:candidate.used,disparities:[10,20,30]},
  jointInliers:{Translation:solution.inliers.filter(i=>i>0&&observations[i].family==='Translation').length,Orbit:solution.inliers.filter(i=>observations[i].family==='Orbit').length,Center:1},
  angles:orbit.angles,branchSteps:orbit.branchSteps,translationAngles:candidate.angles,
  np1:{variant:ray?'AT-NP2':'AT-NP1',solution:ray?'on clicked ray (robust 1D)':'joint 3D',orbitMaxDeg:Number.isFinite(options.orbitMax)?options.orbitMax:40,translationMaxPx:options.completeTranslationMax||30,cameraRestore:'exact local TRS + render'},
  sourceCamera:candidate.sourceCamera,sourcePixel:pixel};
}

// Depth along the ray of the clicked pixel that minimizes the Cauchy loss (c = 2.385 times the robust scale, MAD
// of the residuals) on the reprojection residuals of all observations. Only one unknown: the point stays on the
// click ray. The projections are 3x4
// by rows in the "SuperSplat world" system; observation 0 is the original click.
export function onRay(observations,start){
 const o0=observations[0],M=o0.projection,E=o0.eye,K=2.385;
 const a=[[M[0],M[1],M[2]],[M[4],M[5],M[6]],[M[8],M[9],M[10]]],b=[o0.u,o0.v,1];
 const det=m=>m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1])-m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0])+m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0]);
 const D=det(a);let d=[0,1,2].map(c=>det(a.map((row,i)=>row.map((x,j)=>j===c?b[i]:x)))/D);
 const n=Math.hypot(...d);d=d.map(x=>x/n);if(M[8]*d[0]+M[9]*d[1]+M[10]*d[2]<0)d=d.map(x=>-x);
 const res=lam=>observations.map(o=>{const p=o.projection,X=[E[0]+lam*d[0],E[1]+lam*d[1],E[2]+lam*d[2]];
  const w=p[8]*X[0]+p[9]*X[1]+p[10]*X[2]+p[11];
  return Math.hypot((p[0]*X[0]+p[1]*X[1]+p[2]*X[2]+p[3])/w-o.u,(p[4]*X[0]+p[5]*X[1]+p[6]*X[2]+p[7])/w-o.v);});
 const median=v=>{const s=[...v].sort((x,y)=>x-y),k=s.length>>1;return s.length%2?s[k]:(s[k-1]+s[k])/2;};
 const lam0=(start[0]-E[0])*d[0]+(start[1]-E[1])*d[1]+(start[2]-E[2])*d[2];
 const span=Math.max(Math.abs(lam0)*.2,1e-3);
 let lam=lam0,best=Infinity;
 for(let i=0;i<=400;i++){const g=lam0-span+2*span*i/400,e=median(res(g));if(e<best){best=e;lam=g;}}
 const scale=Math.max(1.4826*median(res(lam)),.05),cost=l=>res(l).reduce((s,e)=>s+Math.log1p((e/(K*scale))**2),0);
 for(const w of [span/20,span/200,span/2000]){let bl=lam,bc=Infinity;for(let i=0;i<=80;i++){const g=lam-w+2*w*i/80,c=cost(g);if(c<bc){bc=c;bl=g;}}lam=bl;}
 // 1D uncertainty (indicative) from the curvature of the loss at the minimum: sigma ~ sqrt(2 / f'')
 const h=Math.max(Math.abs(lam)*1e-5,1e-6),curv=(cost(lam+h)-2*cost(lam)+cost(lam-h))/(h*h);
 const e=res(lam),inliers=e.filter(x=>x<=K*scale).length;
 return {world:[E[0]+lam*d[0],E[1]+lam*d[1],E[2]+lam*d[2]],depth:lam,direction:d,eye:E,scalePx:scale,
  medianResidualPx:median(e),inliers,observations:e.length,depthSigma:curv>0?Math.sqrt(2/curv):null};
}

