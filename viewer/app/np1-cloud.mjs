// E57 cloud next to the Gaussian Splatting.
// The cloud is drawn in a separate WebGL2 canvas, above the GS canvas: nothing enters the PlayCanvas scene, so the
// synthetic views of AutoTriangulate, the SuperSplat picker and the "freeze" copy do not see it.
// Data: display structure built by the host together with the k-d index (octree; the points of each leaf are
// shuffled, so a prefix is a uniform sample). General view = prefixes of all the leaves; near the
// camera the leaves are loaded up to full density, within a budget of points.
import {registerOptions} from './np1-ui.mjs';
const $=id=>document.getElementById(id);
const STRIDE=16,OVERVIEW=1_500_000,BUDGET=8_000_000,MAX_REQUEST=2_000_000,PARALLEL=4;
// The Gaussian splat is switched on and off from the layer bar (layers-ui.mjs)

export function installCloud(state,{message}){
  const opt={show:false,compare:'none',color:'rgb',size:2,detail:'adaptive',swipe:0.5};
  const canvas=document.createElement('canvas');canvas.id='np1Cloud';canvas.hidden=true;
  const handle=document.createElement('div');handle.id='np1Swipe';handle.hidden=true;handle.title='Drag to move the divider between the Gaussian splat (left) and the reference point cloud (right)';
  const tag=document.createElement('div');tag.id='np1CloudTag';tag.hidden=true;
  document.body.append(canvas,handle,tag);
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,premultipliedAlpha:true,preserveDrawingBuffer:true});
  let meta=null,source=null,leaves=[],inflight=0,version=0,lastKey='',stats={drawn:0,loaded:0},planTimer=0,loadStarted=0,error=null;
  const sizeRange=gl?gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE):[1,1];

  // ------------------------------------------------------------------ GL
  let prog=null,uMvp,uSize,uMode,uTint,uRound,uLo,uHi;
  if(gl){
    const vs=`#version 300 es
layout(location=0) in vec3 pos;layout(location=1) in vec4 col;
uniform mat4 mvp;uniform float size;uniform int mode;uniform vec3 tint;out vec3 vcol;
void main(){gl_Position=mvp*vec4(pos,1.);gl_PointSize=size;vcol=mode==0?col.rgb:mode==1?vec3(col.a):tint;}`;
    const fs=`#version 300 es
precision mediump float;in vec3 vcol;uniform float round;out vec4 o;
void main(){if(round>.5){vec2 d=gl_PointCoord-.5;if(dot(d,d)>.25)discard;}o=vec4(vcol,1.);}`;
    const sh=(t,s)=>{const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);if(!gl.getShaderParameter(x,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(x));return x;};
    prog=gl.createProgram();gl.attachShader(prog,sh(gl.VERTEX_SHADER,vs));gl.attachShader(prog,sh(gl.FRAGMENT_SHADER,fs));gl.linkProgram(prog);
    if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(prog));
    uMvp=gl.getUniformLocation(prog,'mvp');uSize=gl.getUniformLocation(prog,'size');uMode=gl.getUniformLocation(prog,'mode');
    uTint=gl.getUniformLocation(prog,'tint');uRound=gl.getUniformLocation(prog,'round');
  }
  function leafBuffer(L,capacity){
    // leaf buffer with enough capacity: if more space is needed, the prefix already loaded is copied
    if(L.buf&&L.cap>=capacity)return;
    const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,capacity*STRIDE,gl.STATIC_DRAW);
    if(L.buf&&L.loaded){gl.bindBuffer(gl.COPY_READ_BUFFER,L.buf);gl.copyBufferSubData(gl.COPY_READ_BUFFER,gl.ARRAY_BUFFER,0,0,L.loaded*STRIDE);gl.deleteBuffer(L.buf);}
    const vao=L.vao||gl.createVertexArray();gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buf);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,STRIDE,0);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,true,STRIDE,12);
    gl.bindVertexArray(null);L.buf=buf;L.vao=vao;L.cap=capacity;
  }
  function release(){
    for(const L of leaves){if(L.buf)gl.deleteBuffer(L.buf);if(L.vao)gl.deleteVertexArray(L.vao);}
    leaves=[];meta=null;source=null;stats={drawn:0,loaded:0};version++;lastKey='';
  }

  // ------------------------------------------------------------------ geometry: structure → viewer world
  // toWorld (source → world) includes local origin, vertical axis and GS transformation: the model matrix is
  // derived from the images of the structure origin and of the three axes.
  function modelMatrix(){
    const O=meta.origin,w0=state.toWorld(O),c=k=>{const p=O.slice();p[k]+=1;const w=state.toWorld(p);return w.map((x,i)=>x-w0[i]);};
    const ex=c(0),ey=c(1),ez=c(2);
    return [ex[0],ex[1],ex[2],0, ey[0],ey[1],ey[2],0, ez[0],ez[1],ez[2],0, w0[0],w0[1],w0[2],1];
  }
  const mul=(a,b)=>{const o=new Array(16).fill(0);for(let c=0;c<4;c++)for(let r=0;r<4;r++){let s=0;for(let k=0;k<4;k++)s+=a[k*4+r]*b[c*4+k];o[c*4+r]=s;}return o;};
  function camera(){
    const v=state.viewer,c=v?.metrology.global.camera.camera;if(!c)return null;
    return {P:Array.from(c.projectionMatrix.data),V:Array.from(c.viewMatrix.data)};
  }
  function mvp(){const c=camera();if(!c||!meta)return null;return mul(mul(c.P,c.V),modelMatrix());}
  const project=(M,p)=>{const x=M[0]*p[0]+M[4]*p[1]+M[8]*p[2]+M[12],y=M[1]*p[0]+M[5]*p[1]+M[9]*p[2]+M[13],w=M[3]*p[0]+M[7]*p[1]+M[11]*p[2]+M[15];return [x/w,y/w,w];};

  // ------------------------------------------------------------------ data
  async function load(){
    const ref=state.reference,sha=ref?.sourceSHA256;
    if(!opt.show||!sha||!(state.referenceLoaded?.()??state.referenceVerified?.())){  /* the cloud is visible for every loaded E57, even when the check is uncertain or INCOMPATIBLE */
      if(meta&&meta.source!==sha)release();return;}
    if(source===sha||loadStarted)return;
    loadStarted=performance.now();error=null;
    try{
      const r=await fetch('/api/reference-display');const m=await r.json();
      if(!r.ok||m.error)throw Error(m.error||'No display structure');
      if(state.reference?.sourceSHA256!==sha)return;
      release();meta=m;source=sha;
      const share=Math.min(1,OVERVIEW/m.count);
      leaves=m.leaves.map(l=>({min:l.slice(0,3),max:l.slice(3,6),first:l[6],count:l[7],loaded:0,want:Math.max(1,Math.ceil(l[7]*share)),overview:Math.max(1,Math.ceil(l[7]*share)),buf:null,vao:null,cap:0}));
      meta.loadedAt=performance.now();plan();pump();
    }catch(e){error=e.message;}finally{loadStarted=0;status();}
  }
  function pump(){
    if(!meta)return;
    const todo=leaves.filter(L=>L.want>L.loaded&&!L.fetching).sort((a,b)=>(b.priority||0)-(a.priority||0));
    while(inflight<PARALLEL&&todo.length){
      const L=todo.shift(),from=L.loaded,n=Math.min(L.want-from,MAX_REQUEST),v=version,sha=source;
      L.fetching=true;inflight++;
      fetch(`/api/reference-display-data?source=${sha}&start=${L.first+from}&count=${n}`).then(r=>{if(!r.ok)throw Error('display data '+r.status);return r.arrayBuffer();}).then(data=>{
        if(v!==version||L.loaded!==from)return;
        leafBuffer(L,Math.max(L.want,from+n));
        gl.bindBuffer(gl.ARRAY_BUFFER,L.buf);gl.bufferSubData(gl.ARRAY_BUFFER,from*STRIDE,new Uint8Array(data));
        L.loaded=from+n;lastKey='';
        if(!meta.firstFrame&&leaves.every(x=>x.loaded>=Math.min(x.overview,x.count))){meta.firstFrame=performance.now();meta.overviewMs=meta.firstFrame-meta.loadedAt;}
      }).catch(e=>{error=e.message;}).finally(()=>{L.fetching=false;inflight--;status();pump();});
    }
  }
  // budget: all the leaves keep the general view; those near and large on the screen go up towards full
  // density (about one point per pixel of the projected leaf), within BUDGET points in total
  function plan(){
    if(!meta)return;
    const M=mvp(),c=state.viewer?.app.graphicsDevice;if(!M||!c)return;
    const W=c.width,H=c.height;
    let extra=0;
    for(const L of leaves){
      if(opt.detail!=='adaptive'){L.target=L.overview;L.priority=0;continue;}
      let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9,front=false;
      for(let k=0;k<8;k++){const p=[k&1?L.max[0]:L.min[0],k&2?L.max[1]:L.min[1],k&4?L.max[2]:L.min[2]];const [x,y,w]=project(M,p);if(w<=0)continue;front=true;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
      const visible=front&&x1>-1&&x0<1&&y1>-1&&y0<1;
      if(!visible){L.target=L.overview;L.priority=0;continue;}
      const area=Math.max(1,Math.min(x1,1)-Math.max(x0,-1))*W/2*Math.max(1,Math.min(y1,1)-Math.max(y0,-1))*H/2;
      L.target=Math.min(L.count,Math.max(L.overview,Math.round(area*1.0)));L.priority=L.target/L.count;extra+=L.target-L.overview;
    }
    const base=leaves.reduce((s,L)=>s+L.overview,0),room=Math.max(0,BUDGET-base),scale=extra>room?room/extra:1;
    for(const L of leaves)L.want=Math.min(L.count,L.overview+Math.round((L.target-L.overview)*scale));
    lastKey='';pump();
  }

  // ------------------------------------------------------------------ layout: overlay, swipe, split
  function layout(){
    const v=state.viewer,gs=v?.app.graphicsDevice.canvas;
    const active=opt.show&&!!meta&&!!gs;
    canvas.hidden=!active;
    handle.hidden=!(active&&opt.compare==='swipe');tag.hidden=!active||opt.compare==='none';
    if(!active)return null;
    const r=gs.getBoundingClientRect(),dpr=devicePixelRatio;
    Object.assign(canvas.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
    const w=Math.round(r.width*dpr),h=Math.round(r.height*dpr);
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;lastKey='';}
    if(opt.compare==='swipe'){Object.assign(handle.style,{left:(r.left+r.width*opt.swipe-7)+'px',top:r.top+'px',height:r.height+'px'});}
    if(opt.compare==='swipe'){tag.textContent='◂ Gaussian splat    Reference point cloud ▸';Object.assign(tag.style,{left:Math.max(r.left+4,r.left+r.width*opt.swipe-118)+'px',top:(r.top+10)+'px'});}
    return {r,w,h};
  }

  // ------------------------------------------------------------------ draw
  function draw(){
    requestAnimationFrame(draw);
    if(!gl)return;
    const L=layout();if(!L){return;}
    if(state.busy){return;}  // during a measurement (synthetic views) the last frame is kept
    const c=camera();if(!c)return;
    const key=[c.P.join(),c.V.join(),L.w,L.h,opt.color,opt.size,opt.compare,opt.swipe,stats.loaded,version,state.current?.id,state.upAxis,state.sceneUp].join('|');
    if(key===lastKey)return;lastKey=key;
    const M=mvp();
    gl.viewport(0,0,L.w,L.h);
    const opaque=opt.compare!=='none';  // opaque background only in the right part of the swipe
    gl.disable(gl.SCISSOR_TEST);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    if(opt.compare==='swipe'){const x=Math.round(L.w*opt.swipe);gl.enable(gl.SCISSOR_TEST);gl.scissor(x,0,L.w-x,L.h);}
    if(opaque){gl.clearColor(.07,.08,.09,1);gl.clear(gl.COLOR_BUFFER_BIT);}
    gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);
    gl.useProgram(prog);gl.uniformMatrix4fv(uMvp,false,new Float32Array(M));
    const size=Math.min(sizeRange[1],opt.size*devicePixelRatio);
    gl.uniform1f(uSize,size);gl.uniform1f(uRound,size>=3?1:0);
    gl.uniform1i(uMode,opt.color==='rgb'&&meta.rgb?0:opt.color==='intensity'&&meta.intensityVaries?1:2);gl.uniform3f(uTint,.85,.88,.9);
    let drawn=0,loaded=0;
    for(const leaf of leaves){loaded+=leaf.loaded;const n=Math.min(leaf.loaded,leaf.want);if(!n||!leaf.vao)continue;gl.bindVertexArray(leaf.vao);gl.drawArrays(gl.POINTS,0,n);drawn+=n;}
    gl.bindVertexArray(null);gl.disable(gl.SCISSOR_TEST);
    stats={drawn,loaded,ms:0};
  }
  requestAnimationFrame(draw);

  // ------------------------------------------------------------------ interaction
  handle.addEventListener('pointerdown',e=>{handle.setPointerCapture(e.pointerId);});
  handle.addEventListener('pointermove',e=>{if(!handle.hasPointerCapture(e.pointerId))return;const r=state.viewer.app.graphicsDevice.canvas.getBoundingClientRect();opt.swipe=Math.max(.02,Math.min(.98,(e.clientX-r.left)/r.width));lastKey='';});

  // ------------------------------------------------------------------ controls (Reference menu)
  function status(){
    const out=$('np1CloudStatus');if(!out)return;
    if(!state.reference){out.textContent='Open an E57 to display it.';return;}
    if(error){out.textContent='Display structure unavailable: '+error;return;}
    if(!meta){out.textContent=opt.show?'Loading…':'Hidden';return;}
    out.textContent=`${meta.count.toLocaleString('en-US')} points · ${meta.leaves.length} tiles · loaded ${stats.loaded.toLocaleString('en-US')}`+(meta.overviewMs?` · overview in ${(meta.overviewMs/1000).toFixed(1)} s`:'')+
      (meta.rgb?'':' · no RGB in this E57')+(meta.intensityVaries?'':meta.intensity?' · intensity constant in this E57':' · no intensity in this E57');
    // colours offered only if present (and, for intensity, if not constant)
    const sel=$('np1CloudColor');if(sel){for(const o of sel.options){o.disabled=(o.value==='rgb'&&!meta.rgb)||(o.value==='intensity'&&!meta.intensityVaries);}}
  }
  setInterval(()=>{status();if(opt.show&&state.reference&&source!==state.reference.sourceSHA256)load();if(!state.reference&&meta)release();},500);
  function apply(){
    if(!opt.show&&opt.compare!=='none')opt.compare='none';
    if(opt.compare==='split')opt.compare='none';  // projects saved by older versions
    if(opt.compare==='swipe'&&state.meshView&&!state.meshView.options.gs)state.meshView.set({gs:true});
    for(const [id,k] of [['np1CloudShow','show']]){const b=$(id);if(b)b.checked=!!opt[k];}
    for(const [id,k] of [['np1CloudCompare','compare'],['np1CloudColor','color'],['np1CloudDetail','detail']]){const s=$(id);if(s)s.value=opt[k];}
    const z=$('np1CloudSize');if(z)z.value=String(opt.size);
    lastKey='';if(opt.show)load();plan();status();layout();
    state.layersUi?.sync();
  }
  function controls(){
    const body=$('np1MenuReference')?.querySelector('.np-menu-body');if(!body||$('np1CloudShow'))return;
    const head=t=>{const d=document.createElement('div');d.className='np-menu-head';d.textContent=t;return d;};
    const check=(id,text,title)=>{const l=document.createElement('label');l.className='np-check';l.title=title;const i=document.createElement('input');i.type='checkbox';i.id=id;l.append(i,' '+text);return l;};
    const select=(id,label,items,title)=>{const l=document.createElement('label');l.className='np-field';l.title=title;l.append(label);const s=document.createElement('select');s.id=id;for(const [v,t] of items)s.add(new Option(t,v));l.append(s);return l;};
    const size=document.createElement('label');size.className='np-field';size.title='Point size on screen (pixels)';size.append('Point size');
    const range=document.createElement('input');range.type='range';range.id='np1CloudSize';range.min='1';range.max='8';range.step='1';size.append(range);
    const out=document.createElement('output');out.id='np1CloudStatus';out.className='np-muted';
    body.append(head('Display'),
      check('np1CloudShow','Show reference point cloud','Draw the reference point cloud with the Gaussian splat (no Potree conversion: the display structure is built with the KD-tree index and cached)'),
      select('np1CloudCompare','Compare',[['none','Overlay'],['swipe','Swipe (divider)']],'Swipe: divider between the Gaussian splat and the point cloud'),
      select('np1CloudColor','Color',[['rgb','RGB'],['intensity','Intensity'],['single','Single color']],'Color of the reference points (RGB or intensity when present in the E57 file)'),
      size,
      select('np1CloudDetail','Detail',[['adaptive','Full density near the view'],['overview','Overview only']],'Overview: a uniform sample of the whole cloud. Adaptive: tiles near the camera load up to full density'),
      out);
    $('np1CloudShow').onchange=e=>{opt.show=e.target.checked;apply();};
    $('np1CloudCompare').onchange=e=>{opt.compare=e.target.value;apply();};
    $('np1CloudColor').onchange=e=>{opt.color=e.target.value;apply();};
    $('np1CloudDetail').onchange=e=>{opt.detail=e.target.value;apply();};
    range.oninput=()=>{opt.size=Number(range.value);lastKey='';};
    apply();
  }
  // the detail plan is recomputed when the camera stops
  let lastView='';setInterval(()=>{const c=camera();if(!c||!meta||opt.detail!=='adaptive')return;const k=c.V.join()+c.P.join();if(k!==lastView){lastView=k;clearTimeout(planTimer);planTimer=setTimeout(plan,250);}},150);
  registerOptions('cloud',{save:()=>({...opt}),restore:v=>{if(!v||typeof v!=='object')return;for(const k of Object.keys(opt))if(typeof v[k]===typeof opt[k])opt[k]=v[k];apply();}});
  setTimeout(controls,0);
  return {get options(){return opt;},get meta(){return meta;},get stats(){return stats;},set(v){Object.assign(opt,v);apply();},plan,release,
    matrix:()=>meta?mvp():null,project:p=>{const M=mvp();if(!M||!meta)return null;return project(M,p.map((x,i)=>x-meta.origin[i]));}};
}
