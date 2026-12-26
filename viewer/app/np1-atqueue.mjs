// AutoTriangulate in a queue, after the click, with the camera of the click.
//
// AutoTriangulate needs 0.5–1 s for its views (up to 2 s), so it does not run inside the click: the click
// ends with SuperSplat, LRP and GS Centers; AutoTriangulate enters the queue with the record of the click and runs:
//  - by itself, when the user is idle (no mouse button pressed, no wheel or key for IDLE_MS ms) and no click, Replay
//    or target series is running: it restores the camera recorded at the click (restorePose, the same as Replay), measures
//    on the click pixel, then restores the user view; the screen keeps the image of the user view (no jump);
//  - all together when the recording is closed (drain), with the bar of the "Closing the session" window.
// A click that arrives during a computation waits only for that one (at most one). IDLE_MS decides only WHEN
// AutoTriangulate runs, not what it computes. The result is written in the record (project) and, if the "clic" row of the
// session is already written, as a separate event row "risultato_tardivo" (session_rows.py puts it back in its place).
import {restorePose,poseCheck,pixelFor} from './session-recorder.mjs';
import {isLod,prepareLod} from './lod.mjs';
import {failureOf,isDown} from './service-guard.mjs';

export const IDLE_MS=1500;

export function installATQueue(state,{collect,toWorld,message,done}){
  const jobs=[];let running=null,holds=0,timer=0,lastInput=performance.now(),buttons=0,lastMeasure=0;
  const mark=()=>{lastInput=performance.now();};
  addEventListener('pointerdown',e=>{buttons=e.buttons;mark();},{capture:true,passive:true});
  addEventListener('pointerup',e=>{buttons=e.buttons;mark();},{capture:true,passive:true});
  addEventListener('pointercancel',()=>{buttons=0;mark();},{capture:true,passive:true});
  addEventListener('wheel',mark,{capture:true,passive:true});
  addEventListener('pointermove',mark,{capture:true,passive:true});  // a user who moves the mouse is aiming: the queue waits
  addEventListener('keydown',mark,{capture:true,passive:true});
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  function schedule(ms=IDLE_MS){clearTimeout(timer);timer=setTimeout(pump,ms);}
  function idle(){const t=performance.now();return !isDown('host')&&!holds&&!state.busy&&!buttons&&t-lastInput>=IDLE_MS&&t-lastMeasure>=IDLE_MS&&!state.session?.closing&&document.visibilityState==='visible';}
  function pump(){
    if(running||!jobs.length)return;
    if(!idle()){schedule(400);return;}
    running=run(jobs.shift()).finally(()=>{running=null;if(jobs.length)schedule(200);});
  }
  // user view: still image on the screen during the computation, and camera state, restored afterwards
  function freezeUserView(v){
    const shown=Array.from(v.metrology.global.camera.camera.viewMatrix.data);  // view shown before anything is touched
    const canvas=v.app.graphicsDevice.canvas,rect=canvas.getBoundingClientRect(),frozen=document.getElementById('freeze');
    v.app.render();frozen.width=canvas.width;frozen.height=canvas.height;frozen.getContext('2d').drawImage(canvas,0,0);
    Object.assign(frozen.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});frozen.hidden=false;
    const c=v.metrology.viewer.cameraManager.camera;
    return {position:[c.position.x,c.position.y,c.position.z],angles:[c.angles.x,c.angles.y,c.angles.z],distance:c.distance,fov:c.fov,
      view:Array.from(v.metrology.global.camera.camera.viewMatrix.data),shown};
  }
  // the user view returns identical bit by bit: like restorePose, the given state is corrected until the one read after
  // rendering is the saved one (the camera manager computes it again through the aim point, with a few ulp of difference)
  const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  async function restoreUserView(v,s){
    const mgr=v.metrology.viewer.cameraManager,c=mgr.camera;
    const read=()=>[c.position.x,c.position.y,c.position.z,c.angles.x,c.angles.y,c.angles.z,c.distance];
    const goal=[...s.position,...s.angles,s.distance];
    const apply=q=>{c.position.set(q[0],q[1],q[2]);c.angles.set(q[3],q[4],q[5]);c.distance=q[6];if(Number.isFinite(s.fov))c.fov=s.fov;mgr.snap();v.app.renderNextFrame=true;};
    // same timing as restorePose (the manager computes the state again in the next frames); the right state must be read
    // twice in a row before the view is considered restored
    let q=[...goal],steps=0,ok=0;apply(q);
    for(;steps<8&&ok<2;steps++){
      await sleep(160);v.app.renderNextFrame=true;await sleep(60);
      const d=goal.map((x,i)=>x-read()[i]);
      if(d.every(x=>x===0)){ok++;continue;}
      ok=0;q=q.map((x,i)=>x+d[i]);apply(q);
    }
    await frame();v.app.render();
    const now=Array.from(v.metrology.global.camera.camera.viewMatrix.data);
    const same=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
    window.__np1LastUserView={shown:s.shown,saved:s.view,after:now};  // diagnostics for tests only
    return {steps,state_identical:ok>=2,view_identical:same(now,s.view),shown_identical:same(now,s.shown)};
  }
  async function run(job){
    const {record}=job,v=state.viewer,t0=performance.now();
    const info={version:'at-queue-1',queued_ms_after_click:job.queuedMs,waited_ms:t0-job.queuedAt,via:job.via||'idle'};
    const fail=(reason,failure='interrupted')=>{state.records.results([],[{method:'Complete',error:reason,failure}],record);};
    if(!state.records.owns(record))return;  // click removed (Undo, Clear): nothing to compute
    if(state.current?.id!==record.dataset||!v?.state.loaded){
      fail('AT could not run: the scene of this click is no longer open (it runs after the click)');
      Object.assign(record.results.AT,{deferred:{...info,run_ms:0}});return done(record,job);
    }
    let saved=null,oldInput=v.state.inputEnabled,pose=null,check=null,P=null,back=null;
    try{
      saved=freezeUserView(v);v.state.inputEnabled=false;
      pose=await restorePose(v,record,toWorld);
      if(isLod(v))await prepareLod(v);
      v.app.render();
      check=poseCheck(v,record);P=pixelFor(v,record,pose.W,check,pose.full);
      const rect=v.app.graphicsDevice.canvas.getBoundingClientRect();
      if(!(P.x>2&&P.y>2&&P.x<rect.width-2&&P.y<rect.height-2))throw Error('AT could not run: the clicked ray is outside the window (window resized after the click?)');
      await collect(P.x,P.y,record);
    }catch(e){fail(e.message,failureOf(e,{method:true}));}
    finally{
      if(saved)try{back=await restoreUserView(v,saved);}catch(e){back={error:e.message};}
      v.state.inputEnabled=oldInput;
      await sleep(0);v.app.render();document.getElementById('freeze').hidden=true;v.app.renderNextFrame=true;
    }
    const at=record.results.AT;
    if(at)at.deferred={...info,run_ms:performance.now()-t0,camera:pose?.full?'recorded state (orbit)':'rebuilt from the ray (older click)',
      state_matched:pose?.matched??null,exact:check?.exact??null,view:check?.view??null,projection:check?.projection??null,
      framebuffer:check?.framebuffer??null,pixel:P?(P.recorded?'recorded':'projected'):null,user_view_restored:back};
    await done(record,job);
  }
  function add(record,x,y,{clickStarted}={}){
    const now=performance.now();
    record.results.AT={status:'QUEUED',reason:'AT runs after the click with the camera of the click; its result is added as a separate line'};
    jobs.push({record,x,y,queuedAt:now,queuedMs:clickStarted!=null?now-clickStarted:null});
    schedule();
  }
  // closing of the recording: all queued computations, one after the other, without waiting for the user to be idle
  async function drain(progress=()=>{},{records=null}={}){
    const total=()=>jobs.filter(j=>!records||records.has(j.record)).length;
    const n=total()+(running?1:0);let k=0;
    progress(0,n);
    if(running){await running.catch(()=>{});progress(++k,n);}
    while(true){
      const i=jobs.findIndex(j=>!records||records.has(j.record));
      if(i<0)break;
      const job=jobs.splice(i,1)[0];job.via='drain';
      running=run(job);try{await running;}finally{running=null;}
      progress(++k,n);
    }
    if(jobs.length)schedule();
    return k;
  }
  function forget(record){const i=jobs.findIndex(j=>j.record===record);if(i>=0)jobs.splice(i,1);}
  return {add,drain,forget,
    hold(on){holds=Math.max(0,holds+(on?1:-1));if(!holds&&jobs.length)schedule();},
    measured(){lastMeasure=performance.now();},
    async waitRunning(){if(running)await running.catch(()=>{});},
    get pending(){return jobs.length+(running?1:0);},get running(){return !!running;},
    pendingFor(records){return jobs.filter(j=>records.has(j.record)).length+(running?1:0);}};
}
