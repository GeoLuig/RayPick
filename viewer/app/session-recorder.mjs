// Recording of click sessions.
// Every completed click (after the Inspector, if active) is sent to the local service and written to disk at once
// in sessioni/<date>/<time>_<id>/clicks.jsonl, with camera, pixel, ray, origin and the results of all methods.
import {saveOptions,registerOptions,projectT} from './np1-ui.mjs';
import {shortOf,shortOfTool} from './method-names.mjs';
import {fmtT,SOURCE_TEXT,sameT} from './np1-scene-t.mjs';
import {sendAgain} from './service-guard.mjs';
const $=id=>document.getElementById(id);
let base;
async function endpoint(){
  if(!base)base=fetch('/probe-endpoint.json').then(r=>r.json()).then(j=>j.url+'/session/').catch(e=>{base=null;throw e});
  return base;
}
// if the service stops, the session rows wait for its restart and are sent again (the service never writes them twice)
const KEPT=new Set(['append','discard','stop','close_statistics']);
const call=(route,body)=>KEPT.has(route)?sendAgain(again=>callOnce(route,again?{...body,retry:true}:body)):callOnce(route,body);
async function callOnce(route,body){
  const r=await fetch(await endpoint()+route,{method:'POST',body:JSON.stringify(body)});
  const data=await r.json();
  if(!r.ok||data.error)throw Error(data.error||'Session recording unavailable');
  return data;
}
// Heavy or not serializable fields: optical evidence, curves, previews.
const HEAVY=new Set(['samples','analysis','reads','attachOptics','preview_png','pixels','profile','fragments','events','opticalProbe','precisionCentre']);
function clean(record){
  // The viewer record is already serializable (the same object is saved in the project): no cycles.
  // Shared objects (e.g. the matrix M in the record and in the capture) must be repeated, not dropped.
  return JSON.parse(JSON.stringify(record,(key,value)=>{
    if(HEAVY.has(key))return undefined;
    if(typeof value==='function')return undefined;
    if(value&&typeof value==='object'){
      if(ArrayBuffer.isView(value))return value.length<=64?Array.from(value):undefined;
      if(Array.isArray(value)&&value.length>256)return undefined;
    }
    if(typeof value==='number'&&!Number.isFinite(value))return null;
    return value;
  }));
}
// Restores the camera of a recorded click. With camera.orbit (position, angles, orbit distance and field of view of the
// camera manager) the pose is exactly the recorded one, including the near/far planes, which depend on the orbit distance
// and change the depth read by the GPU methods. Old sessions without camera.orbit use the position and direction from the
// recorded ray and view matrix, with the current orbit distance.
// The recorded orbit state is in the world system, which depends on the vertical axis of the scene: before the camera,
// the axis of the click is restored (field camera.upAxis, or from the recorded model matrix)
let poseAxis=null;
export function setPoseAxis(fn){poseAxis=fn;}
export async function restorePose(v,rec,toWorld){
  if(poseAxis)await poseAxis(rec);
  const mgr=v.metrology.viewer.cameraManager;
  const E=toWorld(rec.C),W=toWorld(rec.C.map((c,i)=>c+rec.r[i]));
  const o=rec.camera?.orbit;
  const full=!!(o&&Array.isArray(o.position)&&o.position.length===3&&Array.isArray(o.angles)&&o.angles.length===3&&Number.isFinite(o.distance));
  if(full){
    // At the next frame the camera manager recomputes the position through the orbit target: rounding moves it by a few ulp,
    // and the near/far planes change in the last digit. The given value is corrected until the state read after rendering
    // is the recorded one (at most 4 steps).
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const read=()=>[...['x','y','z'].map(k=>mgr.camera.position[k]),...['x','y','z'].map(k=>mgr.camera.angles[k]),mgr.camera.distance];
    const goal=[...o.position,...o.angles,o.distance];
    const apply=q=>{mgr.camera.position.set(q[0],q[1],q[2]);mgr.camera.angles.set(q[3],q[4],q[5]);mgr.camera.distance=q[6];
      if(Number.isFinite(o.fov))mgr.camera.fov=o.fov;mgr.snap();v.app.renderNextFrame=true;};
    let q=[...goal],matched=false;apply(q);
    for(let k=0;k<5;k++){
      await sleep(160);v.app.renderNextFrame=true;await sleep(60);
      const d=goal.map((x,i)=>x-read()[i]);if(d.every(x=>x===0)){matched=true;break;}
      if(k<4){q=q.map((x,i)=>x+d[i]);apply(q);}
    }
    return {W,full,matched};
  }else{
    const f=W.map((x,i)=>x-E[i]),n=Math.hypot(...f);for(let i=0;i<3;i++)f[i]/=n;
    const V=rec.camera?.view;  // original view direction: third row of the view matrix (stored by columns)
    let fw=f;if(Array.isArray(V)&&V.length===16){const back=[V[2],V[6],V[10]],bn=Math.hypot(...back);fw=back.map(x=>-x/bn);}
    mgr.camera.position.set(...E);mgr.camera.angles.set(Math.asin(fw[1])*180/Math.PI,Math.atan2(-fw[0],-fw[2])*180/Math.PI,0);
  }
  mgr.snap();v.app.renderNextFrame=true;
  return {W,full,matched:false};
}
// After rendering: do view, projection, framebuffer and canvas match the recorded ones?
export function poseCheck(v,rec){
  const cam=v.metrology.global.camera.camera,g=v.app.graphicsDevice,rect=g.canvas.getBoundingClientRect(),c=rec.camera||{};
  const eq=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((x,i)=>x===b[i]);
  const view=eq(c.view,cam.viewMatrix.data),projection=eq(c.projection,cam.projectionMatrix.data);
  const framebuffer=(!c.deviceWidth||c.deviceWidth===g.width)&&(!c.deviceHeight||c.deviceHeight===g.height);
  const canvas=c.width===rect.width&&c.height===rect.height;
  return {view,projection,framebuffer,canvas,exact:view&&projection&&framebuffer&&canvas};
}
// Pixel to click: the recorded one for clicks with the recorded camera state (full) and an identical view;
// otherwise the pixel where the recorded ray crosses the image.
export function pixelFor(v,rec,W,check,full){
  if(full&&check.exact&&Array.isArray(rec.pixel)&&rec.pixel.every(Number.isFinite))return {x:rec.pixel[0],y:rec.pixel[1],recorded:true};
  const rect=v.app.graphicsDevice.canvas.getBoundingClientRect();  // same as personal.mjs: CSS pixels of the canvas
  const P=v.metrology.global.camera.camera.camera.worldToScreen(v.metrology.vec(W),rect.width,rect.height);
  return {x:P.x,y:P.y,recorded:false};
}
// Replay in the viewer: for every recorded click it restores the camera (position, and direction from the view matrix) and
// clicks the pixel where the recorded ray crosses the current image. The same scene is needed.
async function replay(m,text,{toWorld,measureAt,message,start,stop,idle=()=>true}){
  const rows=text.split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l)).filter(r=>(r.kind??'clic')==='clic');
  const v=m.viewer,mgr=v.metrology.viewer.cameraManager,cam=v.metrology.global.camera.camera;
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  let done=0,skipped=0,exact=0,full=0;
  await start(rows.length);
  m.atQueue?.hold(true);  // the AutoTriangulate queue does not move the camera during the Replay
  try{for(const row of rows){
    const rec=row.record;
    if(rec.dataset!==m.current?.id||!Array.isArray(rec.C)||!Array.isArray(rec.r)){skipped++;continue;}
    // camera: full recorded state (new sessions) or from the recorded center and ray (old sessions)
    const pose=await restorePose(v,rec,toWorld);await sleep(1200);
    const check=poseCheck(v,rec),P=pixelFor(v,rec,pose.W,check,pose.full);
    const rect=v.app.graphicsDevice.canvas.getBoundingClientRect();
    if(!(P.x>2&&P.y>2&&P.x<rect.width-2&&P.y<rect.height-2)){skipped++;continue;}
    // the ray is the same even if the window is different; the GPU methods, however, depend on the framebuffer
    const fb=[v.app.graphicsDevice.width,v.app.graphicsDevice.height],was=[rec.camera?.deviceWidth,rec.camera?.deviceHeight];
    if(was[0]&&(was[0]!==fb[0]||was[1]!==fb[1]))message('Replay '+rec.id+': window '+fb.join('×')+' differs from the recorded '+was.join('×')+' (same ray; GPU methods may differ)');
    if(pose.full)full++;if(pose.full&&check.exact)exact++;
    m.replayTag={of:rec.id,session:rec.session??null,camera:pose.full?'recorded state (orbit)':'rebuilt from the ray (older session)',state_matched:pose.matched,
      exact:check.exact,view:check.view,projection:check.projection,framebuffer:check.framebuffer,canvas:check.canvas,pixel:P.recorded?'recorded':'projected'};
    try{await measureAt(P.x,P.y);}catch(e){message('Replay '+rec.id+': '+e.message);}finally{m.replayTag=null;}
    // waits until the click is recorded (all methods and the Inspector), at most 30 s, instead of a fixed delay
    const until=performance.now()+30000;await sleep(300);while(!idle()&&performance.now()<until)await sleep(100);
    done++;message('Replay '+done+'/'+rows.length+' · '+rec.id);await sleep(500);
  }}finally{m.atQueue?.hold(false);await stop();}  // the session opened by the Replay is closed even if the Replay is interrupted
  message('Replay finished: '+done+' clicks repeated, '+skipped+' skipped (other scene or ray outside the view) · '+exact+' with the recorded camera restored exactly'+(full<done?' · '+(done-full)+' from an older session without the orbit distance (camera rebuilt from the ray)':'')+'.');
}
export function installSession(m,message,helpers={}){
  const group=$('toolbar').querySelector('[aria-label="Measurements"]')||$('toolbar');
  const button=document.createElement('button');button.type='button';button.id='sessionRecord';
  button.className='record';button.setAttribute('aria-pressed','false');button.textContent='Record';
  button.title='Record every click (camera pose, view direction, pixel, ray and all method results) for analysis and replay';
  const out=document.createElement('output');out.id='sessionStatus';out.setAttribute('aria-live','polite');
  const again=document.createElement('button');again.type='button';again.id='sessionReplay';again.textContent='Replay';
  again.title='Load a clicks.jsonl and repeat its clicks with the same camera and ray, recording a new session';
  const file=document.createElement('input');file.type='file';file.accept='.jsonl,application/json';file.hidden=true;
  const tBadge=document.createElement('output');tBadge.id='sessionT';tBadge.className='np-rec-tbadge';tBadge.hidden=true;
  group.append(button,tBadge,out,again,file);
  again.onclick=()=>{if(!m.busy)file.click();};
  file.onchange=async()=>{
    const f=file.files?.[0];file.value='';if(!f||!helpers.measureAt)return;
    try{
      await replay(m,await f.text(),{...helpers,message,idle:()=>!inflight.size,
        start:async n=>{if(!session&&!(await start('Replay of '+f.name+' ('+n+' clicks)',{ask:true})))throw Error('recording cancelled, the replay did not start');},
        stop:async()=>{if(session)await button.onclick();}});
    }catch(e){message('Replay: '+e.message);}
  };
  let session=null,count=0,pending=Promise.resolve(),note='';
  const inflight=new Set();  // clicks started in the session and not yet recorded
  // clicks of the current session (for the AutoTriangulate queue at closing), click row already sent for each record
  // (click number, for the "risultato_tardivo" rows, i.e. late results), closing in progress
  let sessionRecords=new Set(),closing=false;
  const rowOf=new WeakMap();
  addEventListener('beforeunload',e=>{if(closing){e.preventDefault();e.returnValue='';}});
  const sync=()=>{
    button.setAttribute('aria-pressed',String(!!session));
    button.textContent=session?'Stop':'Record';
    // neutral text; red is only for the dot of the active recording
    out.textContent=session?`${count} click${count===1?'':'s'} recorded`:'';
    // during the recording the T in use is always visible next to Record, with its units
    tBadge.hidden=!session;
    if(session){const T=projectT(),d=m.sceneTInfo?.T,diff=d&&T&&!sameT(T,d);
      tBadge.textContent='T '+fmtT(T)+' units';tBadge.classList.toggle('np-rec-tdiff',!!diff);
      tBadge.title='Target metric threshold ε used by this recording, in the units of the scene file'+(d?(diff?' · differs from the scene default '+fmtT(d):' · scene default'):' · this scene has no default T');}
  };
  window.addEventListener('np1-tolerance',()=>{if(session)sync();});
  // ------------------------------------------------------------ Record window
  // Record opens a window: folder chosen by the user (proposed: the last one used, then the one saved in the project, then
  // Manual_measurements), proposed name "<scene>_<YYYY-MM-DD>_<HHMM>" that can be edited, optional note.
  // Automatic tests (scripts) call start(note,{program:true}) and stay in the program folder.
  const dlg=document.createElement('dialog');dlg.id='np1RecordDialog';dlg.className='np-record';
  dlg.innerHTML=`<form method="dialog"><header><strong>Record a session</strong><button value="cancel" class="np-float-x" title="Close without recording">×</button></header>
<div class="np-rec-confirm" id="np1RecConfirm" aria-live="polite">
<div class="np-rec-line">Scene: <b id="np1RecScene"></b></div>
<div class="np-rec-tline">T = <b id="np1RecT" class="np-rec-tbig"></b> <span class="np-unit">units</span> <span id="np1RecTSource" class="np-muted"></span></div>
<div class="np-rec-methods" id="np1RecMethods" role="group" aria-label="Methods measured at every click"></div>
<div class="np-rec-warn" id="np1RecTWarn" role="alert" hidden><span id="np1RecTWarnText"></span><span class="np-rec-row"><button type="button" id="np1RecUseDefault"></button><button type="button" id="np1RecKeep"></button></span></div>
<div class="np-rec-methods" id="rpRecReference" role="radiogroup" aria-label="Reference of the session"></div>
<label class="np-check" id="np1RecRememberRow" hidden><input type="checkbox" id="np1RecRemember" checked> <span id="np1RecRememberText"></span></label>
</div>
<p class="np-muted">Every click is written to <em>folder\\name</em> as it happens (clicks.jsonl, session.json, clicks.csv at Stop).</p>
<label class="np-field">Folder<span class="np-rec-row"><input id="np1RecFolder" type="text" spellcheck="false" autocomplete="off"><button type="button" id="np1RecBrowse" title="Choose the folder">Browse…</button></span></label>
<label class="np-field">Session name<input id="np1RecName" type="text" spellcheck="false" autocomplete="off"></label>
<label class="np-field">Note (optional)<input id="np1RecNote" type="text" placeholder="e.g. operator 1, oblique faces" autocomplete="off"></label>
<p class="np-muted" id="np1RecHint">If a session with this name already exists in the folder, _2, _3… is added.</p>
<fieldset class="np-rec-mode"><legend>While recording</legend>
<label class="np-check" title="The points, the results and their charts are not shown until Stop. Every method still measures and is recorded as usual."><input type="checkbox" id="np1RecBlind"> Blind acquisition</label>
<label class="np-check" title="The LRP keeps the surface it chooses: Tab is off. The other surfaces are still computed and recorded, for a later review."><input type="checkbox" id="np1RecAuto"> First LRP surface only</label>
</fieldset>
<footer><button value="cancel">Cancel</button><button value="ok" class="np-primary" id="np1RecStart">Start recording</button></footer></form>`;
  document.body.append(dlg);
  // Enter in a field neither closes nor starts (the recording starts only with the Start recording button)
  dlg.querySelector('form').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT')e.preventDefault();});
  let projectFolder=null;  // sessions folder saved in the project (np1.options.recording)
  // Optional modes: blind acquisition and automatic LRP layer.
  // Blind: during the recording the points, the Inspector, the results panel with its graphs, the GC neighbors and the LRP
  // layers are hidden; every click is only confirmed. Automatic layer: the LRP keeps the layer it chooses, with no signal,
  // no Tab and no second click; the other layers are still computed and recorded (for a later review). Blind mode includes
  // the automatic layer. Only the interface changes: the methods measure the same points. The choices are kept in the
  // project; every click recorded in one of these modes has the extra field acquisition={blind,autoLayer}.
  const pref={blind:false,autoLayer:false};
  let mode=null;  // mode of the active session ({blind,autoLayer}) or null
  registerOptions('recording',{save:()=>({...(projectFolder?{folder:projectFolder}:{}),blind:pref.blind,autoLayer:pref.autoLayer}),
    restore:v=>{if(!v||typeof v!=='object')return;if(typeof v.folder==='string'&&v.folder)projectFolder=v.folder;
      if(typeof v.blind==='boolean')pref.blind=v.blind;if(typeof v.autoLayer==='boolean')pref.autoLayer=v.autoLayer;}});
  const blindNote=document.createElement('p');blindNote.id='np1BlindNote';blindNote.className='np-blind-note';
  blindNote.textContent='Blind · results at Stop';
  const placeNote=()=>{const dock=document.getElementById('depthDock');if(dock&&blindNote.parentElement!==dock)dock.append(blindNote);};
  const toast=document.createElement('div');toast.id='np1BlindToast';toast.className='np-blind-toast';toast.hidden=true;toast.setAttribute('role','status');document.body.append(toast);
  let toastTimer=0;
  // ------------------------------------------------------------ "Show clicks"
  // During a blind recording a button above the scene (not in the toolbar, so toolbar and scene do not change) shows
  // where the clicks are and how many: one neutral numbered ring per click, never the points of the methods, their colors
  // or the E57 distances. The ring is on the recorded ray of the click (C + t·r, so from the click camera it falls exactly on
  // the clicked pixel u, v), at the median depth along the ray of the valid points of all methods of the click (one rule
  // for every click, no method in particular). Clicks without any point (sky) are only counted.
  // A click made with the rings visible has acquisition.clicksShown = true (extra field).
  const blindClicks=[];let showClicks=false;
  const bar=document.createElement('div');bar.id='np1BlindBar';bar.className='np-blind-bar';bar.hidden=true;bar.setAttribute('role','group');bar.setAttribute('aria-label','Blind acquisition');
  bar.innerHTML='<div class="np-float-head"><strong>Blind acquisition</strong><span class="np-muted" id="np1BlindCount">0 clicks</span></div>'+
    '<button type="button" id="np1BlindShow" aria-pressed="false" title="Show where you clicked in this blind acquisition: one neutral numbered ring per click, on the clicked ray. No measured points, method colors or distances to the reference point cloud. Clicks without any point (sky) are only counted.">Show clicks</button>';
  document.body.append(bar);
  const showBtn=bar.querySelector('#np1BlindShow');
  const vec3=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
  function anchorOf(record){
    const C=record?.C,r=record?.r;if(!vec3(C)||!vec3(r))return null;
    const n=Math.hypot(...r),u=r.map(x=>x/n);
    const ts=Object.values(record.results||{}).filter(q=>q&&q.status==='VALID'&&vec3(q.xyz)).map(q=>q.xyz.reduce((s,x,i)=>s+(x-C[i])*u[i],0)).filter(t=>t>0).sort((a,b)=>a-b);
    if(!ts.length)return null;
    const k=ts.length>>1,t=ts.length%2?ts[k]:(ts[k-1]+ts[k])/2;
    return C.map((c,i)=>c+u[i]*t);
  }
  function syncBar(){
    const none=blindClicks.filter(c=>!c.anchor).length;
    bar.querySelector('#np1BlindCount').textContent=blindClicks.length+' click'+(blindClicks.length===1?'':'s')+(none?' · '+none+' without a point':'');
    showBtn.textContent=showClicks?'Hide clicks':'Show clicks';showBtn.setAttribute('aria-pressed',String(showClicks));
  }
  showBtn.onclick=()=>{showClicks=!showClicks;syncBar();if(m.viewer?.app)m.viewer.app.renderNextFrame=true;m.redraw?.();};
  function drawClicks(ctx,screen,cam){
    if(!m.blind||!showClicks)return;
    ctx.save();
    for(const c of blindClicks){
      if(!c.anchor||c.dataset!==m.current?.id)continue;
      const [x,y,z]=screen(c.anchor);if(z<=cam.near)continue;
      ctx.beginPath();ctx.arc(x,y,7,0,2*Math.PI);ctx.lineWidth=3.5;ctx.strokeStyle='#0b0e12';ctx.stroke();ctx.lineWidth=1.8;ctx.strokeStyle='#e6ebf0';ctx.stroke();
      ctx.font='600 11px "Segoe UI",system-ui,sans-serif';ctx.lineWidth=3;ctx.strokeStyle='#0b0e12';ctx.fillStyle='#e6ebf0';ctx.strokeText(String(c.n),x+10,y-7);ctx.fillText(String(c.n),x+10,y-7);
    }
    ctx.restore();
  }
  function applyMode(next){
    mode=next&&(next.blind||next.autoLayer)?{blind:!!next.blind,autoLayer:!!(next.autoLayer||next.blind)}:null;
    m.recordingMode=mode;m.blind=!!mode?.blind;
    placeNote();document.body.classList.toggle('np-blind',m.blind);
    if(!m.blind){toast.hidden=true;document.querySelectorAll('.np-blind-ring').forEach(n=>n.remove());}
    // "Show clicks": reset at every session; the small panel is in the top left area (np1-panels.mjs)
    blindClicks.length=0;showClicks=false;syncBar();
    if(m.blind)m.panels?.register(bar,{key:'blindClicks',zone:'top-left',handle:'.np-float-head'});
    bar.hidden=!m.blind;
    if(m.viewer?.app)m.viewer.app.renderNextFrame=true;
    try{m.records?.refresh();}catch(e){}
  }
  // confirmation of the recorded click (blind mode): short text and a neutral ring at the click, without the measured point
  function confirmClick(record,n){
    const failed=Object.entries(record?.results||{}).filter(([,q])=>q&&['FAILED','UNAVAILABLE'].includes(q.status)&&(!q.failure||q.failure==='no_point')).map(([k])=>shortOf(k)),broken=Object.entries(record?.results||{}).filter(([,q])=>q?.failure==='program').map(([k])=>shortOf(k));
    toast.textContent='✓ Click '+n+' recorded'+(failed.length?' · no point from '+failed.join(', '):'')+(broken.length?' · program error in '+broken.join(', '):'');toast.hidden=false;
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>{toast.hidden=true;},1600);
    const c=m.viewer?.app?.graphicsDevice?.canvas,r=c?.getBoundingClientRect?.();
    if(r&&Number.isFinite(record?.u)&&Number.isFinite(record?.v)){
      const ring=document.createElement('div');ring.className='np-blind-ring';ring.style.left=(r.left+record.u*r.width)+'px';ring.style.top=(r.top+record.v*r.height)+'px';
      document.body.append(ring);setTimeout(()=>ring.remove(),900);
    }
  }
  const two=n=>String(n).padStart(2,'0');
  function sceneLabel(){
    const entry=Number.isInteger(m.current?.catalogScene)?m.datasets?.[m.current.catalogScene]:null;
    return String(entry?.name||m.current?.name||'scene');
  }
  // T is part of the proposed session name (_T0.02), as well as of every click and of session.json
  function proposedName(T=projectT()){
    let base=sceneLabel();base=base.replace(/\s*\(.*\)\s*$/,'').replace(/\.[a-z0-9]+$/i,'');
    base=base.replace(/[^\w.-]+/g,'_').replace(/^_+|_+$/g,'')||'scene';
    const d=new Date();return `${base}_${d.getFullYear()}-${two(d.getMonth()+1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}`+(T>0?'_T'+fmtT(T):'');
  }
  const METHOD_NAMES=new Proxy({},{get:(_,k)=>shortOfTool(k)});  // abbreviations, single table
  // state of T for the session: T in use, default T of the scene, choice made in the Record window
  function toleranceState(choice){
    const T=projectT(),info=m.sceneTInfo||{},d=info.T||null;
    return {T,scene_default:d,source:d?info.source:null,choice:choice||(d?(sameT(T,d)?'scene default':'differs from the scene default'):'no scene default')};
  }
  async function askRecord(prefill=''){
    let defaults={};try{defaults=await call('defaults',{});}catch(e){}
    const f=dlg.querySelector('#np1RecFolder'),n=dlg.querySelector('#np1RecName'),t=dlg.querySelector('#np1RecNote');
    // first the last folder chosen (user profile, only if it still exists), then the one of the project,
    // then Manual_measurements
    f.value=defaults.last_folder||projectFolder||defaults.default_folder||'';n.value=proposedName();t.value=prefill||'';
    // confirmation of scene, T and methods, which cannot be skipped by mistake. If T differs from the default T of the scene,
    // "Start recording" stays disabled until "Use <T of the scene>" or "Keep <T>" is chosen;
    // Enter in the fields does not start the recording (only the button does)
    const info=m.sceneTInfo||{},start=dlg.querySelector('#np1RecStart');let tChoice=null,proposed=n.value;
    // all methods on at every click, chosen in the window; the LRP is always on
    const mbox=dlg.querySelector('#np1RecMethods');mbox.textContent='';
    const mlab=document.createElement('span');mlab.className='np-muted';mlab.textContent='Methods at every click:';mbox.append(mlab);
    for(const k of [...ALL_TOOLS.slice(0,2),...(m.editorSE?['SE']:[]),...ALL_TOOLS.slice(2)]){  // every method, SSE included, on by default
      const l=document.createElement('label');l.className='np-check np-rec-m';const c=document.createElement('input');c.type='checkbox';
      c.value=k;c.checked=true;if(k==='nuovo'){c.disabled=true;l.title='The Light-Return Picker is always measured';}
      l.append(c,' '+(METHOD_NAMES[k]||k));mbox.append(l);
    }
    // active reference of the session; only the loaded ones can be chosen
    const rbox=dlg.querySelector('#rpRecReference');rbox.textContent='';
    {const lab=document.createElement('span');lab.className='np-muted';lab.textContent='Reference:';rbox.append(lab);
      const has=m.modeUi?.available()||'none',now=m.modeUi?.active()||'none',ok={e57:has==='e57'||has==='both',mesh:has==='mesh'||has==='both',both:has==='both',none:true};
      for(const [v,t,why] of [['e57','E57','no point cloud in the project'],['mesh','Mesh','no mesh in the project'],['both','E57 and mesh','needs a point cloud and a mesh'],['none','None','']]){
        const l=document.createElement('label');l.className='np-check np-rec-m';const c=document.createElement('input');c.type='radio';c.name='rpRecReference';c.value=v;c.disabled=!ok[v];c.checked=v===now;
        l.title=ok[v]?(v==='none'?'No distances in the table and in the statistics':'Distances shown in the table and in the statistics'):'Not available: '+why;l.append(c,' '+t);rbox.append(l);}}
    const chosenReference=()=>rbox.querySelector('input:checked')?.value||'none';
    const chosenTools=()=>[...mbox.querySelectorAll('input:checked')].map(c=>c.value);
    const refreshT=()=>{
      const T=projectT(),d=info.T,diff=!!(d&&T&&!sameT(T,d));
      dlg.querySelector('#np1RecScene').textContent=sceneLabel();
      dlg.querySelector('#np1RecT').textContent=fmtT(T);
      dlg.querySelector('#np1RecTSource').textContent=!d?'(this scene has no default T yet)':!diff?'('+SOURCE_TEXT[info.source]+')':tChoice==='kept'?'(kept: the scene default is '+fmtT(d)+')':'';
      const warn=dlg.querySelector('#np1RecTWarn');warn.hidden=!diff||tChoice==='kept';
      if(diff){dlg.querySelector('#np1RecTWarnText').textContent='T differs from the scene default '+fmtT(d)+'. Choose: ';
        dlg.querySelector('#np1RecUseDefault').textContent='Use '+fmtT(d);dlg.querySelector('#np1RecKeep').textContent='Keep '+fmtT(T);}
      const rr=dlg.querySelector('#np1RecRememberRow');rr.hidden=!!d||!info.sha;
      dlg.querySelector('#np1RecRememberText').textContent='Remember T = '+fmtT(T)+' as the default for this scene';
      start.disabled=diff&&tChoice!=='kept';start.textContent='Start recording · T = '+fmtT(T);
      start.title=start.disabled?'Choose "Use '+fmtT(d)+'" or "Keep '+fmtT(T)+'" first':'Start recording with T = '+fmtT(T)+' project units';
    };
    dlg.querySelector('#np1RecUseDefault').onclick=()=>{m.sceneT?.setT(info.T);tChoice='default';if(n.value===proposed){n.value=proposed=proposedName();}refreshT();};
    dlg.querySelector('#np1RecKeep').onclick=()=>{tChoice='kept';refreshT();};
    refreshT();
    const bl=dlg.querySelector('#np1RecBlind'),au=dlg.querySelector('#np1RecAuto');
    const link=()=>{if(bl.checked)au.checked=true;au.disabled=bl.checked;};  // blind mode includes the automatic layer
    bl.checked=pref.blind;au.checked=pref.autoLayer;link();bl.onchange=link;
    dlg.querySelector('#np1RecBrowse').onclick=async()=>{
      try{const r=await fetch('/api/select-folder?initial='+encodeURIComponent(f.value)).then(x=>x.json());if(r.path)f.value=r.path;}
      catch(e){message('Recording: the folder window could not open · '+e.message);}
    };
    dlg.returnValue='';dlg.showModal();n.focus();n.select();
    await new Promise(res=>dlg.addEventListener('close',res,{once:true}));
    if(dlg.returnValue!=='ok')return null;
    if(start.disabled)return null;  // T not confirmed: no recording
    const folder=f.value.trim(),name=n.value.trim()||proposedName();
    if(!/^([a-zA-Z]:[\\/]|\\\\)/.test(folder)){message('Recording: choose a full folder path (for example D:\\Sessions).');return null;}
    projectFolder=folder;pref.blind=bl.checked;pref.autoLayer=au.checked;
    {const want=new Set(chosenTools());if(m.editorSE)m.editorSE.enabled=want.has('SE');want.delete('SE');const got=setTools(want);
     if(got.length!==want.size||!got.every(k=>want.has(k))){message('Recording: the methods could not be set ('+got.join(', ')+')');return null;}}
    let choiceT=tChoice==='kept'?'kept, differs from the scene default':tChoice==='default'?'scene default (chosen in the Record window)':null;
    if(!info.T&&info.sha&&dlg.querySelector('#np1RecRemember').checked){
      try{await m.sceneT?.remember(projectT());choiceT='no scene default: remembered now';}catch(e){message('Recording: T not remembered · '+e.message);}
    }
    return {folder,name,referenceMode:chosenReference(),note:t.value.trim(),blind:bl.checked,autoLayer:au.checked,tolerance:{...toleranceState(choiceT),confirmed:true}};
  }
  async function begin_session(choice={}){
    const scene=m.current?{id:m.current.id,name:m.current.name}:null;
    const reference=m.reference?{name:m.reference.name,sourceSHA256:m.reference.sourceSHA256,count:m.reference.count}:null;
    const tolerance=choice.tolerance||{...toleranceState('program (no Record window)'),confirmed:false};
    // target_list and statistics_at_stop only for the Replay from a target list
    const extra=choice.target_list?{target_list:choice.target_list,statistics_at_stop:!!choice.statistics_at_stop}:{};
    m.modeUi?.record(choice.referenceMode||m.modeUi.active());
    const mesh=m.meshLoaded?.()?{id:m.mesh.id,name:m.mesh.name,faces:m.mesh.faces,paths:m.mesh.paths,files:m.mesh.files??null}:null;
    let r;try{r=await call('start',{scene,reference,mesh,reference_mode:m.modeUi?.active()??null,note:choice.note??note,folder:choice.folder,name:choice.name,options:saveOptions(),methods:m.workbench?.selectedKeys?.()??null,tolerance,...extra,client:{userAgent:navigator.userAgent,dpr:devicePixelRatio,
      screen:[screen.width,screen.height],viewport:[innerWidth,innerHeight]}});}catch(e){m.modeUi?.record(null);throw e;}
    session=r.session;count=0;sessionRecords=new Set();applyMode(choice);sync();const cw=document.getElementById('np1Closing');if(cw)cw.hidden=true;
    message('Recording started · T = '+fmtT(tolerance.T)+' units · '+r.folder+(mode?.blind?' · blind acquisition':mode?.autoLayer?' · first LRP surface only':''));out.title='Recording to '+r.folder;
    return true;
  }
  button.onclick=async()=>{
    try{
      if(closing){message('The session is still closing: wait for the window "Closing the session" to finish.');return;}
      if(!session){
        const choice=await askRecord();if(!choice)return;
        await begin_session(choice);
      }else await closeSession();
    }catch(e){message('Recording: '+e.message);}
  };
  // ------------------------------------------------------------ closing the session
  // Order: click in progress -> queued AutoTriangulate (all clicks of the session) -> rows already sent -> Stop (session.json,
  // clicks.csv) -> statistics. The clicks are already saved before all this, and the window says so. If a step fails, the
  // clicks are kept and the window tells which step failed and why.
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  function closingWindow(){
    // a single window, reused: it is a panel like the others (np1-panels.mjs, area "closing"), so it and the statistics
    // opened at the end do not cover each other
    let w=document.getElementById('np1Closing');
    if(!w){w=document.createElement('div');w.className='np-closing';w.setAttribute('role','dialog');w.setAttribute('aria-live','polite');w.id='np1Closing';
      document.body.append(w);m.panels?.register(w,{key:'closing',zone:'closing',handle:'h3'});}
    w.classList.remove('np-closing-error');w.hidden=false;w.style.maxHeight='';
    w.innerHTML='<h3>Closing the session</h3><p class="np-closing-safe">Your clicks are already saved.</p><p class="np-closing-phase"></p>'+
      '<progress max="1" value="0"></progress><p class="np-closing-time np-muted"></p><p class="np-closing-end" hidden></p>'+
      '<div class="np-closing-buttons" hidden><button type="button" data-act="folder">Open folder</button><button type="button" data-act="stats">Statistics</button><button type="button" data-act="close">Close</button></div>';
    const q=s=>w.querySelector(s),t0=performance.now(),bar=q('progress');m.panels?.place?.();
    const tick=setInterval(()=>{q('.np-closing-time').textContent=((performance.now()-t0)/1000).toFixed(0)+' s';},250);
    const phases=[];
    return {
      phase(text){phases.push({phase:text,at_ms:Math.round(performance.now()-t0)});q('.np-closing-phase').textContent=text;bar.removeAttribute('value');},
      progress(k,n,text){if(text)q('.np-closing-phase').textContent=text;bar.max=Math.max(1,n);bar.value=k;},
      end(text,{folder=null,sid=null,stats=null,error=false}={}){
        clearInterval(tick);bar.max=1;bar.value=1;q('.np-closing-phase').textContent='';q('.np-closing-end').hidden=false;
        // short line ("Saved · 4 clicks · 11 s") and session name; the full path is in the title
        {const e=q('.np-closing-end');e.textContent=text+' · '+((performance.now()-t0)/1000).toFixed(0)+' s';e.title=folder||'';
         if(folder){const nm=document.createElement('div');nm.className='np-closing-name';nm.textContent=String(folder).split(/[\\/]/).filter(Boolean).pop()||'';nm.title=folder;e.append(nm);}}
        for(const s of ['.np-closing-safe','.np-closing-phase','progress','.np-closing-time'])q(s).hidden=true;  // finished: compact window
        w.classList.toggle('np-closing-error',!!error);q('.np-closing-buttons').hidden=false;
        q('[data-act="folder"]').hidden=!folder;q('[data-act="folder"]').title=folder||'';q('[data-act="stats"]').hidden=!stats;
        q('[data-act="folder"]').onclick=()=>call('open_folder',{session:sid}).catch(e=>message('Open folder: '+e.message));
        q('[data-act="stats"]').onclick=()=>m.stats?.show(stats);
        q('[data-act="close"]').onclick=()=>{w.hidden=true;};
      },
      get phases(){return phases;},close(){clearInterval(tick);w.hidden=true;}};
  }
  async function closeSession(){
    const id=session,records=sessionRecords;closing=true;button.disabled=true;
    const win=closingWindow();let r=null,stage='';
    try{
      stage='waiting for the clicks in progress';
      if(inflight.size){win.phase('Waiting for '+inflight.size+' click(s) in progress…');
        const until=performance.now()+20000;while(inflight.size&&performance.now()<until)await sleep(100);}
      for(const record of [...inflight])log(record,{session_state:'stopped_before_completion'});
      // AutoTriangulate of the queued clicks, with the camera of each click, before closing (no click is left waiting)
      stage='AT of the queued clicks';
      const nAT=m.atQueue?.pendingFor(records)||0;
      if(nAT){win.phase('AT 0 / '+nAT);
        await m.atQueue.drain((k,n)=>win.progress(k,n,'AT '+k+' / '+n),{records});}
      stage='writing the last lines';
      await pending;
      stage='writing session.json and clicks.csv';win.phase('Writing session.json and clicks.csv…');
      r=await call('stop',{session:id,statistics:false});
      session=null;applyMode(null);m.modeUi?.record(null);sync();
      if(r.empty){win.end('No clicks · nothing saved');message('Recording closed without clicks: no session folder was created.');out.textContent='Closed · 0 clicks';return;}
      out.textContent=`Saved · ${r.clicks} click${r.clicks===1?'':'s'}`;out.title='Session saved: '+r.folder;
      if(r.already_closed){win.end('Already saved · '+r.clicks+' click'+(r.clicks===1?'':'s'),{folder:r.folder,sid:id});message('Session already closed: '+r.clicks+' clicks saved in '+r.folder);return;}
      lastClosed={folder:r.folder,clicks:r.clicks,stats:false};
      // Replay from a target list with no statistics requested: no statistics (neither here nor in the service)
      if(r.statistics_skipped){win.end('Saved · '+r.clicks+' click'+(r.clicks===1?'':'s'),{folder:r.folder,sid:id});
        message('Recording closed · '+r.clicks+' clicks');return;}
      // statistics use only the nearest point of the reference and the T of the project table
      stage='computing statistics';win.phase('Computing statistics (nearest reference point)…');
      let st=null;
      try{st=(await call('close_statistics',{session:id})).statistics;}catch(e){st={error:e.message};}
      lastClosed.stats=!!(st&&!st.error);
      const stOk=st&&!st.error;
      win.end('Saved · '+r.clicks+' click'+(r.clicks===1?'':'s')+(stOk?'':' · no statistics'),{folder:r.folder,sid:id,stats:stOk?st:null,error:!stOk&&!!st});
      if(!stOk&&st?.error)message('Statistics not written: '+st.error+' (the clicks are saved)');
      message('Recording closed · '+r.clicks+' clicks'+(stOk?' · statistics ✓':''));
      // automatic statistics at the end of the recording (written by the service in the session folder)
      if(st)m.stats?.show(st);
    }catch(e){
      win.end('Closing stopped while '+stage+': '+e.message+'. Your clicks are saved in clicks.jsonl'+(r?.folder?' ('+r.folder+')':'')+'.',{error:true});
      message('Recording: closing stopped while '+stage+': '+e.message+' (clicks already saved)');
      if(!r&&session===id){session=null;applyMode(null);m.modeUi?.record(null);sync();}
    }finally{closing=false;button.disabled=false;m.sessionClosing=win.phases;}
  }
  function begin(record){if(session&&record){inflight.add(record);sessionRecords.add(record);if(mode){record.acquisition={...mode};if(mode.blind&&showClicks)record.acquisition.clicksShown=true;}}}
  function log(record,extra={}){
    if(!record)return;
    const started=inflight.delete(record);
    if(!session||!started)return;  // only the clicks started during this session, only once
    const id=session;
    let body;
    try{body={session:id,record:{...clean(record),...extra,app:'RayPick',app_version:'1.0'}};}
    catch(e){message('Recording: click could not be serialised · '+e.message);return;}
    const sent=pending.then(()=>call('append',body));
    rowOf.set(record,{session:id,row:sent.then(r=>r.after_stop?null:r.clicks,()=>null)});  // number of the click row
    pending=sent.then(r=>{if(afterStop(r))return;if(session===id){count=r.clicks;sync();if(mode?.blind){confirmClick(record,r.clicks);
      blindClicks.push({n:r.clicks,anchor:anchorOf(record),dataset:record.dataset});syncBar();if(showClicks&&m.viewer?.app)m.viewer.app.renderNextFrame=true;}}})
      .catch(e=>message('Recording: '+e.message));
  }
  // row that arrived after closing (click finished late, late result): the service keeps it apart; it is not an error,
  // because the session is already saved
  function afterStop(r){
    if(!r?.after_stop)return false;
    message(r.saved?'Session already closed ('+r.clicks+' clicks saved in '+r.folder+'): this late line is kept apart in clicks_after_stop.jsonl':
      'Session already closed: '+(r.reason||'nothing to save'));
    return true;
  }
  // Result that arrived after the click (queued AutoTriangulate). If the click row is not written yet, the result goes into
  // it (nothing to do); if it is written, a separate event row "risultato_tardivo" is added (written rows are never changed;
  // session_rows.py puts the result back in its place for statistics, table, Replay and scripts)
  async function late(record,method){
    if(!record)return null;
    if(inflight.has(record))return 'in_row';
    const w=rowOf.get(record);if(!w)return null;
    const n=await w.row;if(n==null)return null;
    const L=record.results?.['Nuovo picker'];
    let result;try{result=clean(record.results?.[method]??null);}catch(e){result={status:'FAILED',error:'not serialisable: '+e.message};}
    const ev={event:'risultato_tardivo',click_of:n,id:record.id,method,result,arrived_utc:new Date().toISOString(),app:'RayPick',app_version:'1.0'};
    if(L?.experimental?.lrp_at)ev.experimental={lrp_at:{...L.experimental.lrp_at}};
    if(record.timeline)ev.timeline={...record.timeline};
    const body={session:w.session,record:ev};
    const sent=pending.then(()=>call('append',body));
    pending=sent.then(r=>{afterStop(r);}).catch(e=>message('Recording: '+e.message));
    await pending;return 'event';
  }
  // Event after the click (e.g. choice of the second hypothesis): new row with the updated state of the record.
  function event(record,extra={}){
    if(!session||!record)return;
    const id=session;
    let body;
    try{body={session:id,record:{...clean(record),...extra,app:'RayPick',app_version:'1.0'}};}catch(e){return;}
    pending=pending.then(()=>call('append',body)).then(r=>{if(session===id){count=r.clicks;sync();}})
      .catch(e=>message('Recording: '+e.message));
  }
  // click rejected at once because the view was moving (not a failed measurement): one row in
  // clicks_discarded.jsonl of the session and the count in session.json
  function discard(info={}){
    if(!session)return;
    const id=session;
    pending=pending.then(()=>call('discard',{session:id,item:{...info,utc:new Date().toISOString(),app:'RayPick',app_version:'1.0'}}))
      .catch(e=>message('Recording: '+e.message));
  }
  // ------------------------------------------------------------ Replay from a target list
  // Replay from a target list: a JSON file (schema GSPickerTargetList) with the scene (SHA-256 of the PLY), the methods and,
  // for each target, the camera ("camera" block as in recorded clicks, with camera.orbit) and the pixel: "pixel" in CSS pixels
  // of the canvas (as record.pixel), "fb" in framebuffer pixels (as u·w, v·h of the LRP: the CSS pixel x with x / canvas
  // width · w equal bit by bit is searched; if there is none, this is reported) or "uv" as canvas fractions. C and r are
  // optional (ray check). For each target the camera is restored as in the Replay (restorePose, poseCheck), measureAt measures
  // (same click, AutoTriangulate inside the click with the exact camera) and the click is recorded in a normal session
  // (clicks.jsonl, session.json, clicks.csv), readable by session_rows.clicks. Every click has record.replay.target (id and
  // index of the target, pixel mode, exact camera). End-of-session statistics only on request (statistics:true).
  // The output folder is the given one; the service refuses Manual_measurements and keeps the user's last folder unchanged.
  const TARGET_KEYS={nuovo:'nuovo','Nuovo picker':'nuovo',LRP:'nuovo',Picker:'Picker',S:'Picker',SuperSplat:'Picker',Centres:'Centres','GS Centers':'Centres',
    Complete:'Complete',AT:'Complete',AutoTriangulate:'Complete',MedianDepth:'MedianDepth','Median depth':'MedianDepth',
    SPV:'Picker',SSV:'Picker',GC:'Centres',MED:'MedianDepth'};
  const ALL_TOOLS=['nuovo','Picker','Centres','Complete','MedianDepth',...(m.added||[]).map(a=>a.key)];
  for(const a of m.added||[])TARGET_KEYS[a.key]=TARGET_KEYS[a.abbreviation]=a.key;  // added methods
  // CSS pixel x (near x0) with (x / width) · n === p bit by bit, as records.begin and the LRP compute it; null if none
  function cssFor(p,width,n){
    const ok=x=>x/width*n===p;
    let x=p/n*width;if(ok(x))return x;
    const buf=new DataView(new ArrayBuffer(8)),step=(x,d)=>{buf.setFloat64(0,x);const b=buf.getBigUint64(0);buf.setBigUint64(0,x>=0?b+BigInt(d):b-BigInt(d));return buf.getFloat64(0);};
    for(let k=1;k<=4096;k++){for(const d of [k,-k]){const y=step(x,d);if(ok(y))return y;}}
    return null;
  }
  function setTools(want){
    const have=new Set(m.workbench?.selectedKeys?.()||[]);
    for(const k of ALL_TOOLS)if(want.has(k)!==have.has(k))document.getElementById('pick-'+k)?.click();
    return m.workbench?.selectedKeys?.()||[];
  }
  async function replayTargets(list,{folder=null,name=null,note='',statistics=false,file=null,sha256=null,program=false}={}){
    const {toWorld,measureAt}=helpers;
    if(!list||list.schema!=='GSPickerTargetList'||!Array.isArray(list.targets))throw Error('Not a target list (schema GSPickerTargetList with "targets")');
    if(session||closing)throw Error('A recording is open or closing: Stop it first');
    if(!m.current||!m.viewer?.state?.loaded)throw Error('Open the scene of the target list first');
    const sceneSha=list.scene?.sha256||list.scene?.id||null;
    if(sceneSha&&sceneSha!==m.current.id)throw Error('The target list is for another scene ('+(list.scene?.name||sceneSha)+')');
    if(!program&&!/^([a-zA-Z]:[\\/]|\\\\)/.test(String(folder||'')))throw Error('Choose a full output folder');
    let tools=m.workbench?.selectedKeys?.()||[];
    // "SE" (SuperSplat Editor) in the list turns on SSE for this run; it is handled apart from the other methods
    const SE_LIST=new Set(['SE','SPE','SSE','SuperSplat Editor','SupersplatEditor','SuperSplatEditor']);
    const seWanted=Array.isArray(list.methods)&&list.methods.some(k=>SE_LIST.has(k)),sePrev=!!m.editorSE?.enabled;
    if(seWanted&&!m.editorSE)throw Error('SSE is not available in this app');
    if(Array.isArray(list.methods))list={...list,methods:list.methods.filter(k=>!SE_LIST.has(k))};
    if(Array.isArray(list.methods)&&list.methods.length){
      const want=new Set(list.methods.map(k=>TARGET_KEYS[k]).filter(Boolean));
      if(want.size!==list.methods.length)throw Error('Unknown method in the target list: '+list.methods.filter(k=>!TARGET_KEYS[k]).join(', '));
      tools=setTools(want);
      if(tools.length!==want.size||!tools.every(k=>want.has(k)))throw Error('The methods of the target list could not be set ('+tools.join(', ')+')');
    }
    const v=m.viewer,sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const target_list={file:file||null,sha256:sha256||null,targets:list.targets.length,methods:seWanted?[...tools,'SE']:tools,name:list.name||null};
    const tolerance={...toleranceState('target list (project table T proposed at scene opening)'),confirmed:false};
    await begin_session({folder:program?undefined:folder,name:name||undefined,note:note||('Replay from target list'+(file?' '+file:'')),tolerance,target_list,statistics_at_stop:!!statistics});
    const out={folder:null,targets:list.targets.length,done:0,skipped:[],exact:0,not_exact:[],pixel_not_exact:[],per_target:[],statistics:!!statistics};
    const t0=performance.now();
    m.atQueue?.hold(true);  // as in the Replay: AutoTriangulate is computed inside the click, with the camera of the target
    if(seWanted)m.editorSE.enabled=true;
    try{
      for(let i=0;i<list.targets.length;i++){
        const t=list.targets[i]||{},id=String(t.id??('T'+String(i+1).padStart(4,'0'))),ts=performance.now();
        const cam=t.camera||list.camera;
        if(!cam?.orbit){out.skipped.push({id,reason:'no camera.orbit'});continue;}
        const hasRay=Array.isArray(t.C)&&t.C.length===3&&Array.isArray(t.r)&&t.r.length===3;
        const rec={id,camera:cam,C:hasRay?t.C:[0,0,0],r:hasRay?t.r:[0,0,1],pixel:t.pixel,dataset:m.current.id};
        const pose=await restorePose(v,rec,toWorld);await sleep(1200);
        const check=poseCheck(v,rec),rect=v.app.graphicsDevice.canvas.getBoundingClientRect(),g=v.app.graphicsDevice;
        let x=null,y=null,mode=null,pixelExact=true;
        if(Array.isArray(t.pixel)&&t.pixel.every(Number.isFinite)){x=t.pixel[0];y=t.pixel[1];mode='css';}
        else if(Array.isArray(t.fb)&&t.fb.every(Number.isFinite)){
          mode='framebuffer';x=cssFor(t.fb[0],rect.width,g.width);y=cssFor(t.fb[1],rect.height,g.height);
          if(x==null||y==null){pixelExact=false;x=x??t.fb[0]/g.width*rect.width;y=y??t.fb[1]/g.height*rect.height;}
        }else if(Array.isArray(t.uv)&&t.uv.every(Number.isFinite)){x=t.uv[0]*rect.width;y=t.uv[1]*rect.height;mode='uv';}
        if(!check.exact&&hasRay){const P=pixelFor(v,rec,pose.W,check,false);x=P.x;y=P.y;mode='projected (camera not exact)';pixelExact=false;}
        if(!(Number.isFinite(x)&&Number.isFinite(y)&&x>2&&y>2&&x<rect.width-2&&y<rect.height-2)){out.skipped.push({id,reason:'pixel outside the view or missing'});continue;}
        if(check.exact)out.exact++;else out.not_exact.push(id);
        if(!pixelExact)out.pixel_not_exact.push(id);
        m.replayTag={of:id,session:null,camera:'target list (recorded state, orbit)',state_matched:pose.matched,exact:check.exact,view:check.view,projection:check.projection,
          framebuffer:check.framebuffer,canvas:check.canvas,pixel:mode,target:{id,index:i,pixel_mode:mode,pixel_exact:pixelExact,css:[x,y],list:file||null}};
        try{await measureAt(x,y);}catch(e){message('Target '+id+': '+e.message);}finally{m.replayTag=null;}
        const until=performance.now()+30000;await sleep(300);while(inflight.size&&performance.now()<until)await sleep(100);
        out.done++;out.per_target.push({id,index:i,exact:check.exact,pixel_mode:mode,pixel_exact:pixelExact,css:[x,y],ms:Math.round(performance.now()-ts)});
        message('Target list '+out.done+'/'+list.targets.length+' · '+id);await sleep(300);
      }
    }finally{
      m.atQueue?.hold(false);
      if(m.editorSE)m.editorSE.enabled=sePrev;  // SSE goes back to its previous state
      out.ms=Math.round(performance.now()-t0);
      const before=lastClosed;
      if(session)await closeSession();
      out.folder=lastClosed?.folder||null;out.clicks=lastClosed?.clicks??null;out.statistics_written=!!lastClosed?.stats;
      if(lastClosed===before)out.closed=false;
    }
    message('Target list finished: '+out.done+' targets measured, '+out.skipped.length+' skipped · '+out.exact+' with the camera restored exactly'+(out.folder?' · '+out.folder:''));
    return out;
  }
  let lastClosed=null;
  // item of the Replay ▾ menu (np1-ui.mjs moves it into the menu): JSON file, output folder, optional statistics
  const targetsFile=document.createElement('input');targetsFile.type='file';targetsFile.accept='.json';targetsFile.hidden=true;targetsFile.id='np1TargetsFile';
  const targetsItem=document.createElement('button');targetsItem.type='button';targetsItem.id='np1TargetsOpen';targetsItem.textContent='Replay from target list…';
  targetsItem.title='Load a target list (JSON: scene, methods, and for each target the camera and the pixel), measure every target with the chosen methods and record the results as a session in the folder you choose. End-of-session statistics only on request';
  group.append(targetsItem,targetsFile);
  const tdlg=document.createElement('dialog');tdlg.className='np-record';tdlg.id='np1TargetsDialog';
  tdlg.innerHTML=`<form method="dialog"><header><strong>Replay from target list</strong></header>
<p class="np-muted" id="np1TargetsInfo"></p>
<label class="np-field">Output folder (not Manual_measurements)<input id="np1TargetsFolder" type="text" spellcheck="false" autocomplete="off"></label>
<label class="np-field">Session name<input id="np1TargetsName" type="text" spellcheck="false" autocomplete="off"></label>
<label class="np-check"><input type="checkbox" id="np1TargetsStats"> Compute the end-of-session statistics</label>
<footer><button type="button" id="np3TargetsOperator" title="Run the same targets as a target series: the camera goes to each target and you click">Operator series…</button><button value="cancel">Cancel</button><button value="ok" class="np-primary">Start</button></footer></form>`;
  document.body.append(tdlg);
  tdlg.querySelector('form').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT')e.preventDefault();});
  targetsItem.onclick=()=>{if(!m.busy&&!session)targetsFile.click();};
  targetsFile.onchange=async()=>{
    const f=targetsFile.files?.[0];targetsFile.value='';if(!f)return;
    try{
      const text=await f.text(),list=JSON.parse(text);
      // Run target list joins Replay from target list and Target series
      if(list?.schema!=='GSPickerTargetList'){m.campaign?.load(text,f.name);m.campaign?.open();return;}
      tdlg.querySelector('#np3TargetsOperator').onclick=()=>{tdlg.close('cancel');try{m.campaign?.load(text,f.name);m.campaign?.set?.({mode:'operator'});m.campaign?.open();}catch(e){message('Target series: '+e.message);}};
      const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))).map(b=>b.toString(16).padStart(2,'0')).join('');
      tdlg.querySelector('#np1TargetsInfo').textContent=f.name+' · '+(list.targets?.length??0)+' targets · '+((list.methods||[]).map(k=>shortOfTool(k)).join(', ')||'toolbar methods');
      tdlg.querySelector('#np1TargetsName').value=(list.name||f.name.replace(/\.json$/i,''))+'_targets';
      tdlg.returnValue='';tdlg.showModal();
      await new Promise(res=>tdlg.addEventListener('close',res,{once:true}));
      if(tdlg.returnValue!=='ok')return;
      await replayTargets(list,{folder:tdlg.querySelector('#np1TargetsFolder').value.trim(),name:tdlg.querySelector('#np1TargetsName').value.trim(),
        statistics:tdlg.querySelector('#np1TargetsStats').checked,file:f.name,sha256:sha});
    }catch(e){message('Replay from target list: '+e.message);}
  };
  sync();
  // the target series opens and closes the session with a note and waits until the clicks are recorded
  // start(note): from the target series or the Replay. {ask:true} = started by the user: same window as Record (folder,
  // name, proposed note); {program:true} = automatic tests, program folder. Returns false if the user cancels.
  // {blind, autoLayer}: recording modes for the automatic tests (off by default)
  async function start(n,{ask=false,program=false,blind=false,autoLayer=false}={}){
    if(session)return true;
    if(closing){message('The previous session is still closing.');return false;}
    try{
      if(ask&&!program){const choice=await askRecord(n);if(!choice)return false;return await begin_session(choice);}
      return await begin_session({note:n||'',blind,autoLayer});
    }catch(e){message('Recording: '+e.message);return false;}
  }
  async function stop(){if(session&&!closing)await button.onclick();}
  return {begin,log,event,discard,late,start,stop,drawClicks,replayTargets,cssFor,get active(){return !!session},get idle(){return !inflight.size},get closing(){return closing},
    get blindClicks(){return blindClicks.map(c=>({...c}));},setShowClicks(on){if(!!on!==showClicks)showBtn.click();}};
}
