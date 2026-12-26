// Navigation and measurement kept separate.
//
// Only navigation and display: no measuring method changes. The vendor code (vendor/viewer.mjs) is not modified: the
// gestures are caught in the capture phase (window), before they reach the vendor camera controller.
//
// Two modes, always shown at the top left of the view; the M key or the Measure button switches between them
// (same state: Measure pressed = Measure mode).
// - NAVIGATION: the left click never measures. Left drag = orbit, right drag = pan (as in the vendor code),
//   wheel = zoom to the point under the cursor (Shift + wheel = move forward also through a surface or a veil of
//   floaters), left double click, middle click or F = rotation point on the point under the
//   cursor.
// - MEASURE: the camera is still (no wheel, drags or movement keys; inertia stops when the mode starts);
//   each left click measures with the camera of that instant. A drag does not measure and does not move the camera.
//
// Zoom. To avoid jumps and blocks, the step is computed from the depth under the cursor
// (surface of the vendor code, the same as the ring), not from the distance to the rotation point:
//   forward by k notches: step = d · (1 − 0.8^k), between a minimum (0.01 % of the scene diagonal) and a maximum (25 % of
//   the diagonal); without Shift the step never passes the surface: it stops at 2 % of d, but not closer than twice the
//   near plane of the camera, nor than 0.01 (minimum orbit distance of the vendor code);
//   backward: step = d · (1/0.8^k − 1), same maximum;
//   at most 3 notches per step: jumps of many notches in one frame are split into successive steps;
//   cursor on the background: the last valid depth is used if recent (2 s), then the orbit distance;
//   floater under the cursor: the depth is the median of three points (cursor and ±6 px horizontally), so a small
//   floater in front of the surface does not decide the step; Shift to pass through it.
// After the zoom the rotation point stays at the depth of the aimed point, on the view axis: the next rotations
// turn around what the user is looking at.

// Navigation is always on; while Ctrl or the space bar is held down the app measures (crosshair cursor, camera still)
// and the click measures; on release it navigates again. The M key
// is a fixed measuring mode for long sessions. The state is the Measure button (#picker, hidden): pressed =
// Measure, so the code that reads it does not change. Held (Ctrl/Space) and fixed (M) are two separate states.
const MODE_KEY='KeyM',FOCUS_KEY='KeyF';
const typing=t=>!!t?.closest?.('input,textarea,select,[contenteditable="true"],[contenteditable=""]');
const MOVE_CODES=new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','PageUp','PageDown']);
export const NAV={zoomPerNotch:0.2,thinJump:1.5,thinMemoryMs:1500,thinCursorPx:3,minStepOfDiagonal:0.0001,orbitMin:0.01,nearClipFactor:2,maxStepOfDiagonal:0.25,stopBeforeSurface:0.02,
  maxNotchesPerStep:3,floaterProbePx:6,backgroundMemoryMs:2000,smoothMs:90};

export function installNav(state,{message,$}){
  const badge=document.createElement('div');badge.id='np2ModeBadge';badge.setAttribute('role','status');badge.setAttribute('aria-live','polite');
  badge.title='M: switch between Navigate and Measure';
  badge.addEventListener('click',()=>toggle());
  document.body.append(badge);
  const picker=()=>$('picker');
  const measuring=()=>picker()?.getAttribute('aria-pressed')==='true'&&!state.selectMode&&!state.opacity?.enabled;
  // wanted mode = fixed (M) or held (Ctrl or Space down)
  let latched=false,internal=false;const held=new Set();
  const wanted=()=>latched||held.size>0;
  function setPressed(on){const b=picker();if(!b)return;if((b.getAttribute('aria-pressed')==='true')!==on){internal=true;b.setAttribute('aria-pressed',String(on));internal=false;}}
  // other parts of the code also change the Measure button (for example workbench.mjs presses it at every change of the
  // methods): the mode depends only on Ctrl, Space and M, so the button is set back to the wanted state (except for
  // selection, ray opacity and drawing, which are no longer in the interface but are still in the code)
  const free=()=>!state.selectMode&&!state.opacity?.enabled&&!state.drawing;
  function apply(){if(free())setPressed(wanted());render();}
  function render(){
    const m=measuring();badge.dataset.mode=m?'measure':'navigate';badge.dataset.latched=String(latched);
    badge.innerHTML=m?(latched?'<b>Measure · M</b><span>click to measure · M to navigate</span>':'<b>Measure</b><span>click to measure · release to navigate</span>')
      :'<b>Navigate</b><span>Hold Ctrl or Space and click to measure · release to navigate</span>';
    document.body.classList.toggle('np3-measure',m);
    state.navMode=m?'measure':'navigate';
  }
  new MutationObserver(()=>{if(!internal&&free()&&measuring()!==wanted()){queueMicrotask(apply);}render();if(measuring())freeze();}).observe(picker(),{attributes:true,attributeFilter:['aria-pressed']});
  function toggle(){latched=!latched;apply();}
  function setMode(mode){latched=mode==='measure';apply();}
  let v=null,trace=null;
  const mgr=()=>v.metrology.viewer.cameraManager;
  // inertia: when Measure mode starts, the camera stops at the pose of that instant (only if it is moving: a still
  // camera is not touched, so a click is bit-for-bit equal to a measurement called by the program at the same pixel)
  let camPrev=null,camLast=null;
  const camCopy=c=>[c.position.x,c.position.y,c.position.z,c.angles.x,c.angles.y,c.angles.z,c.distance,c.fov];
  const same=(a,b)=>!a||!b||a.every((x,i)=>x===b[i]);
  function moving(){return !same(camPrev,camLast)||!same(camLast,camCopy(mgr().camera));}
  function freeze(){if(!v)return;pending=0;animToken++;if(moving())mgr().snap();v.app.renderNextFrame=true;}
  // ---------------------------------------------------------------- camera geometry
  function sceneDiagonal(){const r=state.clipBound?.radius;return Number.isFinite(r)&&r>0?2*r:Math.max(1,2*mgr().camera.distance);}
  function cursorRay(x,y){
    const cam=v.metrology.global.camera,E=cam.getPosition().clone(),P=v.metrology.vec([0,0,0]);
    cam.camera.screenToWorld(x,y,1,P);const d=P.sub(E).normalize();
    return {eye:[E.x,E.y,E.z],dir:[d.x,d.y,d.z],fwd:(f=>[f.x,f.y,f.z])(cam.forward)};
  }
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  async function surfaceAt(x,y){
    const r=v.app.graphicsDevice.canvas.getBoundingClientRect();
    const s=await v.metrology.picker.pickSurface(x/r.width,y/r.height);
    return s?.position?[s.position.x,s.position.y,s.position.z]:null;
  }
  let lastDepth=null;
  async function depthUnder(x,y){
    const ray=cursorRay(x,y),xs=[x,x-NAV.floaterProbePx,x+NAV.floaterProbePx],ds=[];
    for(const xx of xs){const P=await surfaceAt(xx,y);if(P){const d=dot([P[0]-ray.eye[0],P[1]-ray.eye[1],P[2]-ray.eye[2]],ray.dir);if(d>0)ds.push(d);}}
    if(ds.length){ds.sort((a,b)=>a-b);const d=ds.length===2?Math.min(...ds):ds[Math.floor(ds.length/2)];lastDepth={d,t:performance.now()};return {d,hit:true,ray};}
    if(lastDepth&&performance.now()-lastDepth.t<NAV.backgroundMemoryMs)return {d:lastDepth.d,hit:false,ray};
    return {d:Math.max(mgr().camera.distance,sceneDiagonal()*NAV.minStepOfDiagonal*5),hit:false,ray};
  }
  // ---------------------------------------------------------------- zoom to the cursor
  let pending=0,pumping=false,cursor=null,shiftHeld=false,animToken=0,thinPrev=null;
  function notchesOf(e){const k=e.deltaMode===1?1/3:e.deltaMode===2?3:1/100;const dy=e.deltaY||(e.shiftKey?e.deltaX:0);/* with Shift, Chrome sends the wheel as deltaX */const n=-dy*k;return Math.max(-NAV.maxNotchesPerStep,Math.min(NAV.maxNotchesPerStep,n));}
  async function pump(){
    if(pumping)return;pumping=true;
    try{
      while(Math.abs(pending)>1e-9&&v){
        const n=Math.max(-NAV.maxNotchesPerStep,Math.min(NAV.maxNotchesPerStep,pending));pending-=n;
        await zoomStep(n,cursor[0],cursor[1],shiftHeld);
      }
    }finally{pumping=false;}
  }
  async function zoomStep(n,x,y,shift){
    const diag=sceneDiagonal(),minStep=NAV.minStepOfDiagonal*diag,maxStep=NAV.maxStepOfDiagonal*diag;
    const tok=animToken;
    const q=await depthUnder(x,y);
    if(!v||measuring()||tok!==animToken)return null;
    // when moving closer without Shift to a thin or ragged surface, the surface
    // read can jump to one behind it. If the wheel continues on the same point (cursor still, short time after the last notch)
    // and the depth read is more than 1.5 times that of the surface of the last notch, the old one is kept: to pass through,
    // use Shift. Navigation only: no method uses this depth.
    if(n>0&&!shift&&thinPrev&&performance.now()-thinPrev.t<NAV.thinMemoryMs&&Math.hypot(x-thinPrev.x,y-thinPrev.y)<=NAV.thinCursorPx){
      const dPrev=dot([thinPrev.P[0]-q.ray.eye[0],thinPrev.P[1]-q.ray.eye[1],thinPrev.P[2]-q.ray.eye[2]],q.ray.dir);
      if(dPrev>0&&q.d>NAV.thinJump*dPrev){q.held={read:q.d};q.d=dPrev;q.hit=true;}
    }
    if(n>0&&!shift&&q.hit)thinPrev={P:q.ray.eye.map((e,i)=>e+q.ray.dir[i]*q.d),x,y,t:performance.now()};else if(shift||n<0)thinPrev=null;  // Measure mode started (or zoom cancelled) while the depth was being read: the camera does not move
    const k=Math.abs(n),c=mgr().camera;
    let step;
    // Shift: step of 20 % of the depth per notch, but at least three times the minimum distance from the surface, so close to
    // a surface (or a veil of floaters) the camera passes through it instead of approaching it without end
    if(shift){const near=Number(v.metrology.global.camera.camera.nearClip)||0;step=Math.sign(n)*Math.max(minStep,NAV.zoomPerNotch*q.d,3*Math.max(NAV.nearClipFactor*near,NAV.orbitMin))*k;}
    else if(n>0){
      // distance to keep from the surface: 2 % of the depth, but never less than twice the near plane of the camera (closer than
      // that, the surface would be clipped and the depth read would be that of what is behind it)
      // nor less than the minimum orbit distance of the vendor code
      const near=Number(v.metrology.global.camera.camera.nearClip)||0,keep=Math.max(q.d*NAV.stopBeforeSurface,NAV.nearClipFactor*near,NAV.orbitMin);
      step=Math.min(maxStep,Math.max(minStep,q.d*(1-Math.pow(1-NAV.zoomPerNotch,k))));step=Math.min(step,q.d-keep);step=Math.max(step,0);}
    else step=-Math.min(maxStep,Math.max(minStep,q.d*(1/Math.pow(1-NAV.zoomPerNotch,k)-1)));
    const eye0=[c.position.x,c.position.y,c.position.z],dir=q.ray.dir,fwd=q.ray.fwd;
    const eye1=eye0.map((e,i)=>e+dir[i]*step);
    // rotation point: at the depth (along the view axis) of the aimed point, or moved with the camera
    const minD=NAV.orbitMin;  // minimum orbit distance in vendor/viewer.mjs (zoomRange): below it, the vendor code resets it to 0.01 and moves the camera
    let dist1;
    if(q.hit&&!shift){const P=q.ray.eye.map((e,i)=>e+q.ray.dir[i]*q.d);dist1=Math.max(minD,dot([P[0]-eye1[0],P[1]-eye1[1],P[2]-eye1[2]],fwd));}
    else dist1=Math.max(minD,c.distance-step*dot(dir,fwd));
    const t={n,step,depth:q.d,hit:q.hit,shift,dist0:c.distance,dist1,diag,held:q.held??null};
    if(trace)trace.push(t);
    await animate(eye0,eye1,c.distance,dist1);
    return t;
  }
  function animate(eye0,eye1,d0,d1){
    const c=mgr().camera,t0=performance.now(),T=NAV.smoothMs,token=++animToken;
    return new Promise(res=>{
      const step=()=>{
        if(!v||token!==animToken){res();return;}
        const a=T>0?Math.min(1,(performance.now()-t0)/T):1,s=1-Math.pow(1-a,3);
        c.position.set(eye0[0]+(eye1[0]-eye0[0])*s,eye0[1]+(eye1[1]-eye0[1])*s,eye0[2]+(eye1[2]-eye0[2])*s);c.distance=d0+(d1-d0)*s;
        mgr().snap();v.app.renderNextFrame=true;
        if(a<1)requestAnimationFrame(step);else res();
      };
      step();
    });
  }
  // ---------------------------------------------------------------- rotation point
  async function setPivot(x,y){
    const P=await surfaceAt(x,y);
    if(!P){message('No surface under the cursor: the rotation point did not change.');return false;}
    const ev=v.metrology.global.events,p=v.metrology.vec(P);
    ev.fire('pick',p);
    return true;
  }
  // ---------------------------------------------------------------- gestures
  const onCanvas=e=>v&&e.target===v.app.graphicsDevice.canvas;
  const local=e=>{const r=v.app.graphicsDevice.canvas.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top];};
  let midDown=null,lastLeft=null,leftDown=null;
  function onWheel(e){
    if(!onCanvas(e))return;
    e.preventDefault();e.stopPropagation();
    if(measuring()||state.busy)return;  // Measure: the camera is still
    cursor=local(e);shiftHeld=e.shiftKey;pending+=notchesOf(e);void pump();
  }
  function onDown(e){
    if(!onCanvas(e))return;
    if(measuring()){if(e.button!==0){e.preventDefault();e.stopPropagation();}return;}  // Measure: no orbit and no pan
    if(e.button===1)midDown={x:e.clientX,y:e.clientY,at:local(e)};
    if(e.button===0)leftDown={x:e.clientX,y:e.clientY};
  }
  function onMove(e){
    if(!onCanvas(e)&&!(measuring()&&e.buttons))return;
    if(measuring()&&e.buttons){e.stopPropagation();return;}  // the camera does not receive the drags (the other listeners of the window do)
  }
  function onUp(e){
    if(!onCanvas(e))return;
    if(measuring())return;
    if(e.button===1&&midDown&&Math.hypot(e.clientX-midDown.x,e.clientY-midDown.y)<4){const at=midDown.at;midDown=null;void setPivot(at[0],at[1]);return;}
    if(e.button===0){
      const still=leftDown&&Math.hypot(e.clientX-leftDown.x,e.clientY-leftDown.y)<4;leftDown=null;if(!still){lastLeft=null;return;}
      const now=performance.now(),at=local(e);
      if(lastLeft&&now-lastLeft.t<350&&Math.hypot(at[0]-lastLeft.at[0],at[1]-lastLeft.at[1])<6){lastLeft=null;void setPivot(at[0],at[1]);}
      else lastLeft={t:now,at};
    }
  }
  let hover=null;
  function onHover(e){if(onCanvas(e))hover=local(e);}
  const modal=()=>!!document.querySelector('dialog[open]:modal');
  function onKey(e){
    // page zoom with Ctrl + / Ctrl - / Ctrl 0 is blocked (it would change the screen scale and the framebuffer)
    if((e.ctrlKey||e.metaKey)&&['Equal','Minus','NumpadAdd','NumpadSubtract','Digit0','Numpad0'].includes(e.code)){e.preventDefault();return;}
    if(typing(e.target)||modal())return;
    if(e.key==='Control'){if(!held.has('ctrl')){held.add('ctrl');apply();}e.stopImmediatePropagation();return;}
    // Space: measures while it is held down; it does not scroll the page or press the focused button
    if(e.code==='Space'){e.preventDefault();e.stopImmediatePropagation();if(!held.has('space')){held.add('space');apply();}return;}
    if(e.code===MODE_KEY&&!e.ctrlKey&&!e.altKey&&!e.metaKey){e.preventDefault();e.stopImmediatePropagation();toggle();return;}
    if(!v)return;
    if(measuring()&&MOVE_CODES.has(e.code)){e.stopPropagation();return;}  // Measure: no movement keys
    if(!measuring()&&e.code===FOCUS_KEY&&hover&&!e.ctrlKey&&!e.altKey&&!e.metaKey){e.preventDefault();e.stopImmediatePropagation();void setPivot(hover[0],hover[1]);}
  }
  function onKeyUp(e){
    if(e.key==='Control'){if(held.delete('ctrl'))apply();if(!typing(e.target))e.stopImmediatePropagation();return;}
    if(e.code==='Space'&&(held.has('space')||!(typing(e.target)||modal()))){e.preventDefault();e.stopImmediatePropagation();if(held.delete('space'))apply();}
  }
  // a lost key release (Alt+Tab, window in the background) does not leave the measurement on
  const release=()=>{if(held.size){held.clear();apply();}};
  // state of Ctrl read again from the mouse events (also when Ctrl is pressed with the focus elsewhere)
  function syncCtrl(e){const c=!!e.ctrlKey;if(c!==held.has('ctrl')){if(c){if(onCanvas(e))held.add('ctrl');else return;}else held.delete('ctrl');apply();}}
  // Ctrl + wheel does not zoom the page anywhere in the window (on the view the wheel already belongs to the zoom)
  addEventListener('wheel',e=>{if(e.ctrlKey)e.preventDefault();},{capture:true,passive:false});
  addEventListener('keyup',onKeyUp,true);addEventListener('blur',release);document.addEventListener('visibilitychange',()=>{if(document.hidden)release();});
  addEventListener('pointerdown',syncCtrl,true);addEventListener('pointermove',syncCtrl,{capture:true,passive:true});
  addEventListener('wheel',onWheel,{capture:true,passive:false});
  addEventListener('pointerdown',onDown,true);addEventListener('pointermove',onMove,true);addEventListener('pointerup',onUp,true);
  addEventListener('pointermove',onHover,{capture:true,passive:true});addEventListener('keydown',onKey,true);
  function attach(viewer){
    v=viewer;camPrev=camLast=null;lastDepth=null;pending=0;thinPrev=null;
    v.app.on('update',()=>{if(v===viewer){camPrev=camLast;camLast=camCopy(mgr().camera);}});
    // the vendor code moves the rotation point with left click and double click: never here (the left button is for measuring;
    // the rotation point is chosen with a double click in Navigation, middle click or F)
    const g=v.metrology.global;Object.defineProperty(g,'metrologyMeasurement',{configurable:true,get:()=>true,set:()=>{}});
    const prev=v.rayPointerCleanup;v.rayPointerCleanup=()=>{prev?.();if(v===viewer)v=null;};
    apply();
  }
  apply();
  return {attach,setMode,toggle,get mode(){return measuring()?'measure':'navigate';},get held(){return [...held];},get latched(){return latched;},zoomStep:(n,x,y,shift=false)=>zoomStep(n,x,y,shift),setPivot,
    depthUnder,startTrace(){trace=[];},stopTrace(){const t=trace;trace=null;return t;},NAV};
}
