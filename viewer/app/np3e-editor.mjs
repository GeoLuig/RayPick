import {onRestored,failureOf} from './service-guard.mjs';
// Method «SuperSplat Editor» (abbreviation SSE, result key "SE"):
// the measure tool of SuperSplat Editor 3.10.1 run with ITS OWN code. The Editor (vendor/supersplat-editor-3.10.1/
// dist, built from tag v3.10.1 without changes, see PROVENIENZA.md) runs in an iframe of the same origin, with the
// original PLY of the scene. This module only makes the connection:
//   1. brings the click camera (matrices V, P, M of the record, PLY system) into the Editor world (transform of the
//      splat read from the Editor);
//   2. with the Editor code: startOffscreenMode(w, h) (render target = click framebuffer), fitClippingPlanes (near/far
//      as the Editor chooses them), setPoseOverride, captureFrame (check), intersect(u, v) — the same path as the
//      measure tool (camera.intersect → pickDepths → Picker.prepareDepth / readDepths);
//   3. brings the point back to the PLY and viewer system.
// No Editor function is rewritten. Off by default; turned on with ?se=1 or by a replay (target list with the
// method "SE"). Computed after all the other methods, from the click record (like Median depth): no other point changes.
export const SE_KEY='SE';
export const SE_NAME='SSE';  // abbreviation shown (SuperSplat Editor)
export const SE_COLOR='#ff7f24';  // same as in np1-ui.mjs and workbench.mjs (SSE)
export const SE_NAMES=new Set(['SE','SuperSplat Editor','SupersplatEditor','SuperSplatEditor']);
const EDITOR_URL='vendor/supersplat-editor-3.10.1/dist/index.html';
const isVec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// 4×4 matrices by columns (like Mat4.data of PlayCanvas), in float64
function mul(a,b){const o=new Array(16).fill(0);for(let c=0;c<4;c++)for(let r=0;r<4;r++){let s=0;for(let k=0;k<4;k++)s+=a[k*4+r]*b[c*4+k];o[c*4+r]=s;}return o;}
function inv(m){
  const a=m,o=new Array(16);
  const b00=a[0]*a[5]-a[1]*a[4],b01=a[0]*a[6]-a[2]*a[4],b02=a[0]*a[7]-a[3]*a[4],b03=a[1]*a[6]-a[2]*a[5],b04=a[1]*a[7]-a[3]*a[5],b05=a[2]*a[7]-a[3]*a[6],
        b06=a[8]*a[13]-a[9]*a[12],b07=a[8]*a[14]-a[10]*a[12],b08=a[8]*a[15]-a[11]*a[12],b09=a[9]*a[14]-a[10]*a[13],b10=a[9]*a[15]-a[11]*a[13],b11=a[10]*a[15]-a[11]*a[14];
  const det=b00*b11-b01*b10+b02*b09+b03*b08-b04*b07+b05*b06;if(!det)throw Error('singular matrix');const d=1/det;
  o[0]=(a[5]*b11-a[6]*b10+a[7]*b09)*d;o[1]=(-a[1]*b11+a[2]*b10-a[3]*b09)*d;o[2]=(a[13]*b05-a[14]*b04+a[15]*b03)*d;o[3]=(-a[9]*b05+a[10]*b04-a[11]*b03)*d;
  o[4]=(-a[4]*b11+a[6]*b08-a[7]*b07)*d;o[5]=(a[0]*b11-a[2]*b08+a[3]*b07)*d;o[6]=(-a[12]*b05+a[14]*b02-a[15]*b01)*d;o[7]=(a[8]*b05-a[10]*b02+a[11]*b01)*d;
  o[8]=(a[4]*b10-a[5]*b08+a[7]*b06)*d;o[9]=(-a[0]*b10+a[1]*b08-a[3]*b06)*d;o[10]=(a[12]*b04-a[13]*b02+a[15]*b00)*d;o[11]=(-a[8]*b04+a[9]*b02-a[11]*b00)*d;
  o[12]=(-a[4]*b09+a[5]*b07-a[6]*b06)*d;o[13]=(a[0]*b09-a[1]*b07+a[2]*b06)*d;o[14]=(-a[12]*b03+a[13]*b01-a[14]*b00)*d;o[15]=(a[8]*b03-a[9]*b01+a[10]*b00)*d;
  return o;
}
const tr=t=>[1,0,0,0,0,1,0,0,0,0,1,0,t[0],t[1],t[2],1];
const apply=(m,p)=>[0,1,2].map(i=>m[i]*p[0]+m[4+i]*p[1]+m[8+i]*p[2]+m[12+i]);
const maxAbs=(a,b)=>Math.max(...a.map((x,i)=>Math.abs(x-b[i])));

export function installEditorSE(state,{message}={}){
  const q=new URLSearchParams(location.search);
  const se={frame:null,sceneId:null,loading:null,last:null,log:[]};
  // on/off: the SSE button of the toolbar (pick-SE) follows the state even when the replay of a list changes it
  let on=q.get('se')==='1';
  Object.defineProperty(se,'enabled',{enumerable:true,get:()=>on,set:v=>{on=!!v;document.getElementById('pick-SE')?.setAttribute('aria-pressed',String(on));}});
  state.colors&&(state.colors[SE_KEY]=SE_COLOR);
  // the Editor iframe: real size (not display:none), under the viewer scene, without pointer events
  function destroy(){if(se.frame){se.frame.remove();se.frame=null;}se.sceneId=null;se.loading=null;}
  onRestored(kinds=>{if([...kinds].includes('host')&&se.loading)destroy();});
  async function load(){
    const cur=state.current;if(!cur?.id)throw Error('no scene open');
    if(se.sceneId===cur.id&&se.frame&&!se.loading)return se.frame.contentWindow;
    if(se.loading&&se.sceneId===cur.id)return await se.loading;
    destroy();
    const url=cur.url||cur.path_url;if(!url)throw Error('the URL of the original PLY is not known');
    const name=/\.(ply)$/i.test(cur.name||'')?cur.name:decodeURIComponent(String(url).split(/[?#]/)[0].split('/').pop()||'scene.ply');
    const f=document.createElement('iframe');
    const c=state.viewer?.app?.graphicsDevice?.canvas?.getBoundingClientRect?.();
    f.style.cssText=`position:fixed;left:0;top:0;width:${Math.max(64,Math.round(c?.width||800))}px;height:${Math.max(64,Math.round(c?.height||600))}px;border:0;z-index:-1;pointer-events:none;`;
    f.setAttribute('aria-hidden','true');f.tabIndex=-1;f.id='np3eEditorSE';
    f.src=EDITOR_URL+'?load='+encodeURIComponent(new URL(url,location.href).href)+'&filename='+encodeURIComponent(name);
    se.frame=f;se.sceneId=cur.id;
    se.loading=(async()=>{
      document.body.appendChild(f);
      const t0=performance.now();
      for(;;){
        await sleep(250);
        if(se.frame!==f)throw Error('SSE loading cancelled');
        if(performance.now()-t0>15*60e3)throw Error('SSE: scene not loaded after 15 minutes');
        const w=f.contentWindow,S=w?.scene;
        const sp=S?.getElementsByType?.('splat')||[];
        if(sp.length===1&&sp[0].numSplats>0&&S.projectedSplatRenderer){await sleep(1000);se.loadMs=performance.now()-t0;return w;}
        if(sp.length>1)throw Error('SSE: more than one splat loaded');
      }
    })();
    // a frame that could not be loaded (service stopped) is thrown away, so that the next click loads it again
    try{return await se.loading;}
    catch(e){if(se.frame===f)destroy();throw e.name==='SecurityError'?Object.assign(Error('SSE could not be loaded: the viewer service does not answer'),{kind:'program_error'}):e;}
    finally{se.loading=null;}
  }
  // SSE measurement for a click record (live, Replay, target list)
  async function compute(record){
    const cam=record?.camera,org=record?.frame?.origin||[0,0,0];
    if(!Array.isArray(cam?.view)||!Array.isArray(cam?.projection)||!Array.isArray(cam?.model)||!isVec(record.C)||!isVec(record.r)||!Number.isFinite(record.u)||!Number.isFinite(record.v))
      throw Error('the camera of this click is not in the record');
    const w=await load(),S=w.scene,E=S.camera,splat=S.getElementsByType('splat')[0];
    const W=cam.deviceWidth,H=cam.deviceHeight;
    // Editor render target = click framebuffer (Editor code: offscreen mode)
    const ts=E.targetSize;if(ts.width!==W||ts.height!==H)E.startOffscreenMode(W,H);
    // click camera in the Editor world: E_splat · T(+origin) · M⁻¹ · V⁻¹
    const Es=Array.from(splat.entity.getWorldTransform().data);
    const camE=mul(mul(mul(Es,tr(org)),inv(cam.model)),inv(cam.view));
    const Mat4=splat.entity.getWorldTransform().constructor,Vec3=E.position.constructor,Quat=E.mainCamera.getRotation().constructor;
    const m4=new Mat4();m4.set(camE);
    const rot=new Quat().setFromMat4(m4),pos=new Vec3(camE[12],camE[13],camE[14]),fwd=new Vec3(-camE[8],-camE[9],-camE[10]).normalize();
    // fov in the Editor convention (longest axis of the render target)
    const P=cam.projection,hor=W>H,clip=cam.clip||{};
    const fov=(clip.horizontalFov===hor&&Number.isFinite(clip.fov))?clip.fov:2*Math.atan(1/(hor?P[0]:P[5]))*180/Math.PI;
    E.fitClippingPlanes(pos,fwd);   // near/far as the Editor chooses them (scene.bound, camera position and direction)
    const near=E.near,far=E.far;
    E.setPoseOverride({position:pos,rotation:rot,fov,near,far});
    const frame=E.captureFrame();
    // camera checks: Editor view = V brought into its world; projection (terms without near/far) = P
    const Vexp=inv(camE),Vgot=Array.from(frame.view.data),Pgot=Array.from(frame.projection.data);
    const check={view_maxabs:maxAbs(Vgot,Vexp),proj00:Pgot[0]-P[0],proj11:Pgot[5]-P[5],target:[frame.target.width,frame.target.height],
      target_ok:frame.target.width===W&&frame.target.height===H,horizontalFov:frame.horizontalFov,fov,fov_source:(clip.horizontalFov===hor&&Number.isFinite(clip.fov))?'clip.fov':'P'};
    const t0=performance.now();
    const hit=await E.intersect(record.u,record.v);   // the Editor measure tool (measure-tool.ts) calls this function
    const ms=performance.now()-t0;
    const Einv=inv(Es);
    const common={near,far,sortMode:S.events?.invoke?.('view.sortMode')??null,splats:splat.numSplats,editor_world:Es,
      pixel:[Math.min(Math.floor(record.u*W),W-1),Math.min(Math.floor(record.v*H),H-1)],check,durationMs:ms,loadMs:se.loadMs??null};
    if(!hit)return {status:'FAILED',reason:'SSE: nothing hit at the pixel (accumulated alpha < 1e-6)',...common};
    const pE=[hit.position.x,hit.position.y,hit.position.z];
    const xyz=apply(Einv,pE);   // PLY system (= xyz of the other methods)
    const local=xyz.map((x,i)=>x-org[i]),world=apply(cam.model,local);
    const d=xyz.map((x,i)=>x-record.C[i]),t=d[0]*record.r[0]+d[1]*record.r[1]+d[2]*record.r[2];
    const lateral=Math.hypot(...d.map((x,i)=>x-t*record.r[i]));
    return {status:'VALID',xyz,localXYZ:local,world,depth:t,lateral,editor:{position:pE,view_depth:hit.depth,distance:hit.distance,
      depth_normalized:(hit.depth-near)/(far-near)},...common};
  }
  async function measure(record,publish){
    if(!se.enabled||!record)return;
    record.results[SE_KEY]={status:'PENDING'};
    let q=null,error=null,failure='no_point';const t0=performance.now();
    try{q=await compute(record);}catch(e){error=e.message||String(e);failure=failureOf(e);}
    const requestMs=performance.now()-t0;
    if(!state.records?.owns(record))return;
    if(q?.status==='VALID'){
      const {xyz,localXYZ,world,depth,lateral,...diagnostics}=q;delete diagnostics.status;
      const point={id:'P'+String(state.nextId++).padStart(3,'0'),method:SE_KEY,name:record.id+' · '+SE_NAME,color:SE_COLOR,xyz,localXYZ,world,depth,
        sigma:null,rms:null,accuracy:null,dataset:record.dataset,datasetName:record.name,datasetSHA256:record.dataset,referenceSHA256:record.referenceSHA256,durationMs:q.durationMs};
      state.points.push(point);
      record.results[SE_KEY]={...point,status:'VALID',lateral,diagnostics:{version:'supersplat-editor-3.10.1 (5b654c6f)',...diagnostics},requestMs};
    }else{
      const reason=q?.reason||error||'not computed';
      const diagnostics=q?{version:'supersplat-editor-3.10.1 (5b654c6f)',...q}:null;if(diagnostics){delete diagnostics.status;delete diagnostics.reason;}
      record.results[SE_KEY]={status:'FAILED',error:reason,reason,failure,diagnostics,requestMs};
    }
    se.last=record.results[SE_KEY];
    try{publish?.();}catch(e){}
    if(error)message?.('SSE: '+error);
  }
  se.load=load;se.compute=compute;se.measure=measure;se.destroy=destroy;
  se.enable=v=>{se.enabled=v!==false;return se.enabled;};
  return se;
}
